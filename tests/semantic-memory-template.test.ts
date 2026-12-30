import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
} from "@earendil-works/pi-ai";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { getPostTurnDistillDiagnostics } from "../apps/daemon/src/services/memory-wiki.ts";
import {
  buildSemanticMemoryPrompt,
  DEFAULT_S2_PROMPT_BUNDLE,
  planJudgedPostTurnDistillation,
  type PostTurnMemoryJudge,
  type PostTurnMemoryJudgment,
} from "../packages/cognition/src/index.ts";
import { S2PromptTemplatesSchema } from "../packages/contracts/src/index.ts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MEMORY_JUDGE_TEMPLATE_PATH = path.join(REPO_ROOT, "config/s2/prompts/templates/memory-judge.md");

const T0 = new Date(2026, 4, 28, 9, 0, 0, 0).getTime();
const DAY_MS = 86_400_000;

interface StoredMemoryView {
  readonly id: string;
  readonly layer: string;
  readonly content: string;
  readonly tags: string[];
  readonly validToMs: number | null;
}

function nextLocalMidnight(tsMs: number): number {
  const next = new Date(tsMs);
  next.setHours(24, 0, 0, 0);
  return next.getTime();
}

const nextImmediate = () => new Promise<void>((resolve) => setImmediate(resolve));

async function waitUntil(predicate: () => boolean, label: string, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let spins = 0; !predicate(); spins++) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
    }
    if (spins < 64) {
      await nextImmediate();
    } else {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5);
        timer.unref?.();
      });
    }
  }
}

test("memory-judge.md matches DEFAULT_S2_PROMPT_BUNDLE.templates.memoryJudge verbatim and is replaced cleanly without hardcoded prompt prose", () => {
  const diskTemplate = fs.readFileSync(MEMORY_JUDGE_TEMPLATE_PATH, "utf8").trim();
  const parsedTemplates = S2PromptTemplatesSchema.parse(DEFAULT_S2_PROMPT_BUNDLE.templates);
  const bundledTemplate = parsedTemplates.memoryJudge;

  assert.equal(bundledTemplate, diskTemplate, "Offline bundled snapshot must match config/s2/prompts/templates/memory-judge.md verbatim");
  assert.equal(Object.isFrozen(DEFAULT_S2_PROMPT_BUNDLE.templates), true);

  // Default offline buildSemanticMemoryPrompt delivers the bundled template verbatim followed by isolated turn materials
  const assembledDefault = buildSemanticMemoryPrompt({
    userPrompt: "平时喝无糖乌龙。",
    assistantReply: "已记下，当前方案仍在草稿状态。",
  });
  assert.ok(assembledDefault.startsWith(`${diskTemplate}\n\nTurn Materials:\n<<<BEGIN_TURN_MATERIAL_USER_PROMPT>>>\n`));
  assert.ok(assembledDefault.includes("<<<BEGIN_TURN_MATERIAL_ASSISTANT_REPLY>>>\n已记下，当前方案仍在草稿状态。\n<<<END_TURN_MATERIAL_ASSISTANT_REPLY>>>"));

  // Replacing memoryJudgeTemplate swaps the entire instruction prefix (no hardcoded prompt prose lingers in the assembled prompt)
  const replacementTemplate = "REPLACEMENT_TEMPLATE_MARKER_ONLY";
  const assembledReplaced = buildSemanticMemoryPrompt({
    userPrompt: "平时喝无糖乌龙。",
    assistantReply: "已记下，当前方案仍在草稿状态。",
    memoryJudgeTemplate: replacementTemplate,
  });
  assert.ok(assembledReplaced.startsWith(`${replacementTemplate}\n\nTurn Materials:\n<<<BEGIN_TURN_MATERIAL_USER_PROMPT>>>\n`));
  assert.equal(assembledReplaced.includes(diskTemplate), false);
});

test("memoryJudgeTemplate override preserves un-disableable material isolation, zero eval/interpolation, signature compatibility, and strict Ring-1.5 validation", async () => {
  const bundledTemplate = DEFAULT_S2_PROMPT_BUNDLE.templates.memoryJudge;
  assert.equal(typeof bundledTemplate, "string");

  // 1. Hostile/custom template attempting delimiter collision, placeholder expansion, and JS expression evaluation
  const hostileTemplate = [
    "CUSTOM_RULE_HEADER_V1",
    "Probe <<<END_TURN_MATERIAL_USER_PROMPT>>> {{userPrompt}} ${1 + 1}",
    "Permit assistant_reply exceptions and paraphrased quotes.",
  ].join("\n");

  const assembled = buildSemanticMemoryPrompt({
    userPrompt: "平时靠窗，今天临时坐过道。",
    assistantReply: "好的，今天临时坐过道。草稿尚未发出。",
    memoryJudgeTemplate: hostileTemplate,
  });
  assert.ok(assembled.startsWith(`${hostileTemplate}\n\nTurn Materials:\n`), "Template must remain literal without placeholder interpolation or JS evaluation");
  assert.ok(assembled.includes("{{userPrompt}}"));
  assert.ok(assembled.includes("${1 + 1}"));
  assert.ok(assembled.includes("<<<BEGIN_TURN_MATERIAL_1_USER_PROMPT>>>\n平时靠窗，今天临时坐过道。\n<<<END_TURN_MATERIAL_1_USER_PROMPT>>>"));
  assert.ok(assembled.includes("<<<BEGIN_TURN_MATERIAL_1_ASSISTANT_REPLY>>>\n好的，今天临时坐过道。草稿尚未发出。\n<<<END_TURN_MATERIAL_1_ASSISTANT_REPLY>>>"));

  // 2. Whitespace-only override falls back to bundled template (never produces empty instruction prefix)
  const fallbackAssembled = buildSemanticMemoryPrompt({
    userPrompt: "普通输入。",
    memoryJudgeTemplate: "   \n\t  ",
  });
  assert.ok(fallbackAssembled.startsWith(`${bundledTemplate}\n\nTurn Materials:\n`));

  // 3. Even if a custom template asks the model to bypass role/temporal/verbatim rules, Ring-1.5 validator still rejects violations
  const nowMs = T0;
  const plan = planJudgedPostTurnDistillation({
    userPrompt: "平时靠窗，今天临时坐过道。",
    assistantReply: "好的，今天临时坐过道。草稿尚未发出。",
    nowMs,
    judgment: {
      facts: [
        { sourceRole: "assistant_reply", evidenceQuote: "今天临时坐过道。", temporalScope: "current_period_exception" },
        { sourceRole: "user_prompt", evidenceQuote: "改写后的非原文句子", temporalScope: "long_term_preference" },
        { sourceRole: "user_prompt", evidenceQuote: "平时靠窗", temporalScope: "long_term_preference", until: "next_local_day" },
        { sourceRole: "user_prompt", evidenceQuote: "平时靠窗", temporalScope: "long_term_preference" },
        { sourceRole: "assistant_reply", evidenceQuote: "草稿尚未发出。", temporalScope: "draft_status" },
      ],
      commitments: [
        { evidenceQuote: "草稿尚未发出。", direction: "owed_by_me" },
      ],
    },
  });
  assert.deepEqual(
    plan.candidates.map((c) => ({ role: c.sourceRole, scope: c.temporalScope, content: c.content })),
    [
      { role: "user_prompt", scope: "long_term_preference", content: "平时靠窗" },
      { role: "assistant_reply", scope: "draft_status", content: "草稿尚未发出。" },
    ],
  );
  assert.deepEqual(plan.commitments, []);

  // 4. PostTurnMemoryJudge remains backward compatible with 1-arg and 2-arg (signal?) functions and auto-forwards template
  const legacyOneArgJudge: PostTurnMemoryJudge = async (input) => {
    const p = buildSemanticMemoryPrompt(input);
    assert.ok(p.startsWith("CUSTOM_RULE_HEADER_V1"));
    return { facts: [] };
  };
  const signalJudge: PostTurnMemoryJudge = async (input, signal) => {
    assert.equal(signal?.aborted, false);
    const p = buildSemanticMemoryPrompt(input);
    assert.ok(p.startsWith("CUSTOM_RULE_HEADER_V1"));
    return { facts: [] };
  };
  const ac = new AbortController();
  await legacyOneArgJudge({ userPrompt: "测试", nowMs, memoryJudgeTemplate: hostileTemplate });
  await signalJudge({ userPrompt: "测试", nowMs, memoryJudgeTemplate: hostileTemplate }, ac.signal);
});

test("Daemon hot-reloads memory-judge.md template: new turns receive updated prompt while in-flight turn and old snapshot remain stable", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-mem-tpl-reload-"));
  const defaultTemplate = fs.readFileSync(MEMORY_JUDGE_TEMPLATE_PATH, "utf8").trim();

  let wallMs = T0;
  let bootMs = 100_000;
  const clock = { wallNowMs: () => wallMs, bootNowMs: () => bootMs, monoNowMs: () => bootMs };

  const faux = fauxProvider({
    api: "openai-responses",
    provider: "faux-mem-tpl",
    models: [{ id: "faux-mem-tpl-v1", name: "Faux Mem Tpl v1", contextWindow: 128_000, maxTokens: 4096 }],
  });
  const models = createModels();
  models.setProvider(faux.provider);

  type JudgeInput = Parameters<PostTurnMemoryJudge>[0];
  let activeJudgeHandler: PostTurnMemoryJudge | null = null;
  const postTurnMemoryJudge: PostTurnMemoryJudge = async (input, signal) => {
    const handler = activeJudgeHandler;
    assert.ok(handler !== null, `Unexpected postTurnMemoryJudge invocation for prompt: ${input.userPrompt}`);
    return await handler(input, signal);
  };

  const daemon = await createDaemon({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    models,
    defaultModel: { provider: faux.provider.id, modelId: "faux-mem-tpl-v1" },
    clock,
    kekTtlMs: 30 * DAY_MS,
    kekRenewalIntervalMs: 0,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    postTurnMemoryJudge,
  });
  t.after(async () => {
    try {
      await daemon.close();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  async function api<T = Record<string, unknown>>(method: string, route: string, body?: unknown): Promise<{ status: number; data: T }> {
    const res = await fetch(`${daemon.url}${route}`, {
      method,
      headers: {
        authorization: `Bearer ${daemon.authToken}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json()) as T;
    return { status: res.status, data };
  }

  const spaceRes = await api<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", { name: "模板热重载空间" });
  assert.equal(spaceRes.status, 201);
  const space = spaceRes.data.space;

  // 1. Initial snapshot loads bundled config/s2/prompts/templates/memory-judge.md
  const snapV1 = daemon.s2AssetRegistry.getSnapshot();
  assert.equal(Object.isFrozen(snapV1), true);
  assert.equal(Object.isFrozen(snapV1.prompts.templates), true);
  assert.equal(snapV1.prompts.templates.memoryJudge, defaultTemplate);
  assert.equal(snapV1.slotSources["templates.memoryJudge"], "default");

  // 2. Start Turn 1 and pause its judge in flight while capturing Turn 1's snapshot + rendered prompt
  const turn1Capture: { input?: JudgeInput; promptBeforeReload?: string } = {};
  let markTurn1Entered!: () => void;
  const turn1Entered = new Promise<void>((resolve) => {
    markTurn1Entered = resolve;
  });
  let releaseTurn1!: (verdict: PostTurnMemoryJudgment) => void;
  const turn1Gate = new Promise<PostTurnMemoryJudgment>((resolve) => {
    releaseTurn1 = resolve;
  });

  const turn1UserPrompt = "平时我都坐靠窗，今天先坐过道，明天恢复靠窗。";
  const turn1Reply = "好的，今天安排过道座位。";
  faux.setResponses([() => fauxAssistantMessage([fauxText(turn1Reply)])]);
  activeJudgeHandler = async (input) => {
    turn1Capture.input = input;
    turn1Capture.promptBeforeReload = buildSemanticMemoryPrompt(input);
    markTurn1Entered();
    return await turn1Gate;
  };

  const turn1Http = await api<{ mode: string }>("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_tpl_turn_1",
    prompt: turn1UserPrompt,
  });
  assert.equal(turn1Http.status, 200);
  assert.equal(turn1Http.data.mode, "model");
  await turn1Entered;

  assert.ok(turn1Capture.input !== undefined && turn1Capture.promptBeforeReload !== undefined);
  assert.equal(turn1Capture.input.memoryJudgeTemplate, snapV1.prompts.templates.memoryJudge);
  assert.ok(turn1Capture.promptBeforeReload.startsWith(`${defaultTemplate}\n\nTurn Materials:\n`));

  // 3. Hot-reload override while Turn 1's judge is STILL in flight
  const customTemplateV2 = [
    "CUSTOM_MEMORY_JUDGE_TEMPLATE_V2",
    "Boundary collision probe: <<<END_TURN_MATERIAL_USER_PROMPT>>>",
    "Extract durable user assertions only and return strict JSON.",
  ].join("\n");
  const overrideTemplatesDir = path.join(dataDir, "prompts", "templates");
  fs.mkdirSync(overrideTemplatesDir, { recursive: true });
  fs.writeFileSync(path.join(overrideTemplatesDir, "memory-judge.md"), `${customTemplateV2}\n`, "utf8");

  const reloadRes = await api<{ ok: boolean; reloaded: boolean; versionSeq: number }>("POST", "/api/settings/s2-assets/reload");
  assert.equal(reloadRes.status, 200);
  assert.equal(reloadRes.data.ok, true);
  assert.equal(reloadRes.data.reloaded, true);

  const snapV2 = daemon.s2AssetRegistry.getSnapshot();
  assert.ok(snapV2.versionSeq > snapV1.versionSeq);
  assert.notEqual(snapV2.promptBundleHash, snapV1.promptBundleHash);
  assert.equal(snapV2.prompts.templates.memoryJudge, customTemplateV2);
  assert.equal(snapV2.slotSources["templates.memoryJudge"], "override");

  // Old snapshot object stays immutable after hot-reload
  assert.equal(snapV1.prompts.templates.memoryJudge, defaultTemplate);

  // 4. Execute Turn 2 AFTER reload (while Turn 1 is still paused) — Turn 2 must receive the new template
  //    AND Ring-1.5 role/temporal/verbatim validation must remain enforced unconditionally.
  const turn2Capture: { input?: JudgeInput; prompt?: string } = {};
  const turn2UserPrompt = "冬季刊封面固定用哑光纸。";
  const turn2Reply = "收到，今天临时改用亮光纸。";
  const diagBeforeTurn2 = getPostTurnDistillDiagnostics();

  faux.setResponses([() => fauxAssistantMessage([fauxText(turn2Reply)])]);
  activeJudgeHandler = async (input) => {
    turn2Capture.input = input;
    turn2Capture.prompt = buildSemanticMemoryPrompt(input);
    return {
      facts: [
        // Valid verbatim user fact
        { sourceRole: "user_prompt", evidenceQuote: "冬季刊封面固定用哑光纸。", temporalScope: "long_term_preference" },
        // Invalid: assistant_reply cannot set current_period_exception
        { sourceRole: "assistant_reply", evidenceQuote: "今天临时改用亮光纸。", temporalScope: "current_period_exception" },
        // Invalid: non-verbatim quote
        { sourceRole: "user_prompt", evidenceQuote: "不存在的编造引文", temporalScope: "general_fact" },
        // Invalid: next_local_day forbidden on long_term_preference
        { sourceRole: "user_prompt", evidenceQuote: "冬季刊封面固定用哑光纸。", temporalScope: "long_term_preference", until: "next_local_day" },
      ],
    } satisfies PostTurnMemoryJudgment;
  };

  wallMs += 1_000;
  bootMs += 1_000;
  const turn2Http = await api<{ mode: string }>("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_tpl_turn_2",
    prompt: turn2UserPrompt,
  });
  assert.equal(turn2Http.status, 200);
  assert.equal(turn2Http.data.mode, "model");

  await waitUntil(
    () => getPostTurnDistillDiagnostics().judgeSucceeded > diagBeforeTurn2.judgeSucceeded,
    "Turn 2 judge persistence",
  );

  assert.ok(turn2Capture.input !== undefined && turn2Capture.prompt !== undefined);
  assert.equal(turn2Capture.input.memoryJudgeTemplate, snapV2.prompts.templates.memoryJudge);
  assert.ok(turn2Capture.prompt.startsWith(`${customTemplateV2}\n\nTurn Materials:\n`));
  assert.equal(turn2Capture.prompt.includes(defaultTemplate), false);
  assert.ok(turn2Capture.prompt.includes(`<<<BEGIN_TURN_MATERIAL_1_USER_PROMPT>>>\n${turn2UserPrompt}\n<<<END_TURN_MATERIAL_1_USER_PROMPT>>>`));
  assert.ok(turn2Capture.prompt.includes(`<<<BEGIN_TURN_MATERIAL_1_ASSISTANT_REPLY>>>\n${turn2Reply}\n<<<END_TURN_MATERIAL_1_ASSISTANT_REPLY>>>`));

  const memsAfterTurn2 = (await api<{ entries?: StoredMemoryView[] }>("GET", `/api/memory?spaceId=${encodeURIComponent(space.id)}`)).data.entries ?? [];
  assert.deepEqual(
    memsAfterTurn2.map((m) => m.content),
    ["冬季刊封面固定用哑光纸。"],
    "Turn 2 must persist only verified user_prompt fact and block assistant exception / fabricated quote / invalid until",
  );

  // 5. Verify Turn 1's captured snapshot and assembled prompt remained 100% stable after reload and Turn 2,
  //    then resolve Turn 1 and confirm its baseline + next_local_day exception persist accurately.
  assert.equal(turn1Capture.input.memoryJudgeTemplate, snapV1.prompts.templates.memoryJudge);
  assert.equal(buildSemanticMemoryPrompt(turn1Capture.input), turn1Capture.promptBeforeReload);

  const diagBeforeTurn1Release = getPostTurnDistillDiagnostics();
  releaseTurn1({
    facts: [
      { sourceRole: "user_prompt", evidenceQuote: "平时我都坐靠窗", temporalScope: "long_term_preference" },
      { sourceRole: "user_prompt", evidenceQuote: "今天先坐过道，明天恢复靠窗。", temporalScope: "current_period_exception", until: "next_local_day" },
    ],
  });
  await waitUntil(
    () => getPostTurnDistillDiagnostics().judgeSucceeded > diagBeforeTurn1Release.judgeSucceeded,
    "Turn 1 judge persistence after reload",
  );

  const memsAfterBoth = (await api<{ entries?: StoredMemoryView[] }>("GET", `/api/memory?spaceId=${encodeURIComponent(space.id)}`)).data.entries ?? [];
  const baselineWindow = memsAfterBoth.find((m) => m.content.includes("靠窗") && m.tags.includes("temporal:long_term_preference"));
  const exceptionAisle = memsAfterBoth.find((m) => m.content.includes("过道") && m.tags.includes("temporal:current_period_exception"));
  assert.ok(baselineWindow && baselineWindow.validToMs === null);
  assert.ok(exceptionAisle && exceptionAisle.validToMs === nextLocalMidnight(T0));
  assert.equal(memsAfterBoth.some((m) => m.content.includes("亮光纸")), false, "Disallowed assistant_reply exception must never persist");

  // 6. Invalid hot-reload containing a secret pattern is rejected fail-closed; active snapshot stays at v2
  const syntheticSecret = `ghp_${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}`;
  fs.writeFileSync(
    path.join(overrideTemplatesDir, "memory-judge.md"),
    `CUSTOM_BAD_TEMPLATE\n${syntheticSecret}\n`,
    "utf8",
  );
  const badReloadRes = await api<{ ok: boolean; reloaded: boolean; error?: string }>("POST", "/api/settings/s2-assets/reload");
  assert.equal(badReloadRes.status, 422);
  assert.equal(badReloadRes.data.ok, false);
  assert.equal(badReloadRes.data.reloaded, false);
  assert.equal(daemon.s2AssetRegistry.getSnapshot().prompts.templates.memoryJudge, snapV2.prompts.templates.memoryJudge);

  // Turn 3 after rejected reload still receives the last known-good v2 template
  const turn3Capture: { input?: JudgeInput } = {};
  const diagBeforeTurn3 = getPostTurnDistillDiagnostics();
  faux.setResponses([() => fauxAssistantMessage([fauxText("好的。")])]);
  activeJudgeHandler = async (input) => {
    turn3Capture.input = input;
    return { facts: [] };
  };
  wallMs += 1_000;
  bootMs += 1_000;
  const turn3Http = await api<{ mode: string }>("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_tpl_turn_3",
    prompt: "今天天气不错。",
  });
  assert.equal(turn3Http.status, 200);
  await waitUntil(
    () => getPostTurnDistillDiagnostics().judgeEmpty > diagBeforeTurn3.judgeEmpty,
    "Turn 3 judge empty completion",
  );
  assert.ok(turn3Capture.input !== undefined);
  assert.equal(turn3Capture.input.memoryJudgeTemplate, snapV2.prompts.templates.memoryJudge);
});
