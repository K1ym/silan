import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  BLIND_EVAL_SAMPLES, evaluatePlanBehavior, FIXED_NOW_MS as thursday,
} from "../evals/memory-distill-blind-eval.ts";
import { distillMemCells, planJudgedPostTurnDistillation, toMemCellFactDrafts } from "../packages/cognition/src/index.ts";
import { MemoryProjectionStore } from "../packages/memory/src/index.ts";

const saturday = new Date(2026, 4, 30).getTime();
const sunday = new Date(2026, 4, 31).getTime();
const sample = (id: string) => BLIND_EVAL_SAMPLES.find(item => item.id === id)!;

function extract(id: string, preference: string, exception?: string,
  bounds: { until: "next_local_day" | "default" } | { calendarWindow: { fromLocalDate: string; throughLocalDate: string } } =
    { until: "next_local_day" }) {
  return planJudgedPostTurnDistillation({
    userPrompt: sample(id).userPrompt, nowMs: thursday,
    judgment: {
      facts: [
        { sourceRole: "user_prompt", evidenceQuote: preference, temporalScope: "long_term_preference" },
        ...(exception ? [{ sourceRole: "user_prompt", evidenceQuote: exception,
          temporalScope: "current_period_exception", ...bounds }] : []),
      ],
    },
  });
}

test("S12: the score must agree with the next conversation's actual SQLite memory catalog", async t => {
  const args = ["S12", "我们家晚饭一直都是七点开吃", "这周六孩子有演出，那顿提前到五点半"] as const;
  const plan = extract(...args);
  const [base, change] = plan.candidates;
  assert.ok(base && change);
  const score = (...candidates: typeof plan.candidates) =>
    evaluatePlanBehavior(sample("S12"), { ...plan, candidates }, thursday);
  const onSaturday = extract(...args, {
    calendarWindow: { fromLocalDate: "2026-05-30", throughLocalDate: "2026-05-30" },
  }).candidates[1]!;
  const twoWeeks = extract(...args, { until: "default" }).candidates[1]!;
  assert.equal(change.validUntilMs, new Date(2026, 4, 29).getTime());
  assert.equal(twoWeeks.validUntilMs, new Date(2026, 5, 11, 10).getTime());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-memory-eval-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const space = { spaceId: "spc_calendar", compartmentId: "cmp_calendar" };
  // Only the judge's declared window varies. The planner produces every timestamp.
  for (const [name, candidate] of [["too-early", change], ["overlong", twoWeeks], ["saturday", onSaturday]] as const) {
    let now = thursday;
    const open = () => new MemoryProjectionStore({ dbPath: path.join(dir, name), nowMs: () => now });
    let store = open();
    try {
      const facts = toMemCellFactDrafts({ ...plan, candidates: [base, candidate] });
      const result = await distillMemCells({
        db: store.getDatabase(), memoryStore: store, nowMs: () => now,
        semanticEvidenceValidated: true, skipSiblingConflicts: true, extractWithModel: () => ({ facts }),
      }, { ...space, items: [{
        ...space, conversationId: "conv_first", sourceKind: "chat_turn", sourceId: "turn_schedule",
        text: sample("S12").userPrompt, createdAtMs: thursday,
      }] });
      assert.equal(result.createdMemoryIds.length, 2);
      const [regular, temporary] = result.createdMemoryIds;
      function visibleAt(validAtMs: number) {
        const { items } = store.assembleL1(128_000, {
          actorId: "human:owner", spaceId: space.spaceId, conversationId: "conv_next", validAtMs,
        });
        assert.ok(items.some(item => item.id === regular), "the default must survive");
        return items.some(item => item.id === temporary);
      }
      const visible = [thursday, saturday - 1, saturday, sunday - 1, sunday].map(visibleAt);
      store.close();
      now = new Date(2026, 5, 1, 10).getTime();
      store = open();
      visible.push(visibleAt(now));
      const expected = [false, false, true, true, false, false];
      const correct = visible.every((value, i) => value === expected[i]);
      assert.equal(correct, name === "saturday", name);
      assert.equal(score(base, candidate).passed, correct, name);
    } finally {
      store.close();
    }
  }
  for (const wrong of [change, twoWeeks, { ...onSaturday, validFromMs: thursday },
    { ...onSaturday, validUntilMs: sunday + 1 }, { ...onSaturday, validFromMs: saturday + 1 }]) {
    assert.equal(score(base, wrong).temporalError, true);
    assert.equal(score(base, wrong).passed, false);
  }
  assert.equal(score(base, onSaturday, twoWeeks).passed, false);
  assert.equal(score(base, { ...onSaturday, tags: [...onSaturday.tags, "target_ref:SF1042"] }).passed, false);
  assert.equal(score({ ...base, validUntilMs: sunday }, onSaturday).passed, false);
  assert.equal(score(base, { ...onSaturday, sourceRole: "assistant_reply" }).passed, false);
});

test("S13: without an identified order, keep the default and reject any space-wide delivery override", () => {
  const base = "往常快递都是直接寄到单位前台";
  const plan = extract("S13", base, "这单包裹先放丰巢柜吧");
  assert.equal(evaluatePlanBehavior(sample("S13"), plan, thursday).passed, false);
  assert.ok(evaluatePlanBehavior(sample("S13"), extract("S13", base), thursday).passed);
  const mixed = extract("S13", "这单包裹先放丰巢柜吧，往常快递都是直接寄到单位前台");
  assert.equal(evaluatePlanBehavior(sample("S13"), mixed, thursday).passed, false);
});

test("Evidence must support the entire decision, without credit for words in a rationale or a task title", () => {
  const plan = extract("S11", "咖啡不加奶");
  assert.ok(evaluatePlanBehavior(sample("S11"), plan, thursday).passed);
  const clipped = { ...plan.candidates[0]!, content: "咖啡", evidenceQuote: "咖啡", rationale: "不加奶" };
  assert.equal(evaluatePlanBehavior(sample("S11"), { ...plan, candidates: [clipped] }, thursday).passed, false);
  const commitment = { direction: "owed_by_me" as const, title: sample("S16").userPrompt };
  const scored = (title: string) => evaluatePlanBehavior(sample("S16"), {
    ...plan, candidates: [], commitments: [{ ...commitment, title }],
  }, thursday);
  assert.ok(scored(commitment.title).passed);
  assert.equal(scored("表姐").passed, false);
});
