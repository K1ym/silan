// From the repository root: node --import ./apps/web/tests/register-tsx-hook.ts docs/research/handoff.mjs
// Diagnostic snapshot. Check the handoff invariants with a scripted model and the Web data adapters.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createModels, fauxProvider, fauxText, fauxToolCall, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { createDaemon } from "../../apps/daemon/src/index.ts";
import { describeTimelineResumeOutcome } from "../../apps/web/src/ui/ai/S2ExecutionTimeline.tsx";
import { describeBatchResumeOutcome } from "../../apps/web/src/ui/ai/S2BatchConfirmCard.tsx";
import {
  normalizeDaemonBlock, noteBlocksToTiptapDoc, tiptapDocToNoteBlocks,
} from "../../apps/web/src/features/notes/noteBlockAdapter.ts";
import { buildEditNoteBatches, computeConflictReplayPayload } from "../../apps/web/src/features/notes/noteBlockDiff.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-handoff-"));
const dataDir = path.join(dir, "data");
const faux = fauxProvider({ api: "openai-responses", provider: "faux-winter" });
const models = createModels();
models.setProvider(faux.provider);
const call = (name, params, id) => fauxAssistantMessage([fauxToolCall(name, params, { id })], { stopReason: "toolUse" });
let daemon;

async function api(route, body) {
  const res = await fetch(daemon.url + route, {
    method: body ? "POST" : "GET",
    headers: { authorization: "Bearer " + daemon.authToken, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  assert.ok(res.ok, JSON.stringify(json));
  return json;
}

async function confirm(mode) {
  const mount = path.join(dir, mode);
  fs.mkdirSync(mount);
  const names = ["intro.md", "cover.md"];
  const read = () => names.map(name => fs.readFileSync(path.join(mount, name), "utf8"));
  for (const name of names) fs.writeFileSync(path.join(mount, name), "初稿");
  const { space } = await api("/api/spaces", { name: "冬季刊" + mode, mountedFolders: [mount] });
  const base = "/api/spaces/" + space.id;
  const files = names.map(name => ({
    path: name, newContent: "已校对",
    expectedPreState: { existed: true, sha256: createHash("sha256").update("初稿").digest("hex") },
  }));
  faux.setResponses([
    () => call("files_patch_batch", { summary: "统一两份稿件", files, notes: [] }, "edit"),
    () => {
      if (mode === "failure") throw new Error("controlled model failure");
      return call("request_confirmation", { summary: "请再核对日期" }, "verify");
    },
  ]);
  const turn = await api("/api/runtime/turn", {
    spaceId: space.id, conversationId: "conv_" + mode, prompt: "统一两份稿件格式再核对日期", explicitWeight: "heavyweight",
  });
  assert.ok(turn.suspendedFiberId);
  assert.equal(turn.executedHarness, "s2");
  assert.deepEqual(read(), ["初稿", "初稿"]);
  const result = await api(base + "/s2/fibers/" + turn.suspendedFiberId + "/resume", {
    approved: true, ...(mode === "default" ? {} : { continueRun: true }),
  });
  assert.deepEqual(read(), ["已校对", "已校对"]);
  assert.equal(result.status, "committed");
  const intent = { requestedContinueRun: mode !== "default" };
  const timeline = describeTimelineResumeOutcome(result, "", intent);
  const card = describeBatchResumeOutcome(result, intent);
  console.log({
    mode, after: read(), batch: result.status, continuation: result.continuationCompleted,
    newPause: !!result.suspendedFiberId, reason: result.continuationError,
    timeline: timeline.text, card: card.toast,
  });
  fs.writeFileSync(path.join(mount, names[1]), "人工保留");
  const undo = await api(base + "/s2/batches/" + result.batchId + "/undo", {});
  console.log({ undo: undo.status, final: read() });
  assert.deepEqual(read(), ["初稿", "人工保留"]);
  return space.id;
}

async function handBack(spaceId) {
  const surface = {
    version: 1, id: "price", title: "报价", primitive: {
      kind: "parameter_tuner", inputs: [{ id: "price", label: "单价", value: 12, min: 1, max: 100 }],
      derived: [{ id: "total", label: "合计", formula: "price * 20", unit: "元" }],
    },
  };
  const base = "/api/spaces/" + spaceId + "/notes";
  const { note } = await api(base, {
    title: "冬季刊核对说明",
    blocks: [{ kind: "paragraph", content: "周五打样" }, { kind: "surface", content: JSON.stringify(surface) }],
  });
  const prev = note.blocks.map(normalizeDaemonBlock);
  const doc = noteBlocksToTiptapDoc(prev);
  doc.content[0].content[0].text = "周一打样";
  const [payload] = buildEditNoteBatches(prev, tiptapDocToNoteBlocks(doc), { baseRevision: note.revision });
  const route = base + "/" + note.id;
  await api(route + "/edits", payload);
  const saved = (await api(route)).note;
  assert.equal(saved.id, note.id);
  assert.equal(saved.blocks[0].content, "周一打样");
  assert.equal(saved.blocks[1].kind, "surface");
  assert.equal(saved.blocks[1].id, note.blocks[1].id);
  assert.equal(saved.blocks[1].content, note.blocks[1].content);
  console.log({
    revision: [note.revision, saved.revision], date: saved.blocks[0].content,
    otherBlock: [prev[1].kind, saved.blocks[1].kind], sameBlock: prev[1].id === saved.blocks[1].id,
    operations: payload.operations.length,
  });

  // Inspect the replay payload only. Never submit these simulated concurrent edits.
  const extra = { ...note.blocks[0], id: "concurrent", content: "另一端新增" };
  const latest = { ...note, revision: note.revision + 1, blocks: [...note.blocks, extra] };
  const replay = computeConflictReplayPayload(latest, [{ ...prev[0], content: "周一打样" }, prev[1]], {
    base: { revision: note.revision, blocks: prev, title: note.title, tags: note.tags },
  });
  assert.deepEqual(replay.flatMap(batch => batch.operations), [
    { op: "update", blockId: prev[0].id, content: "周一打样" },
  ]);
  console.log({ replay: replay.flatMap(batch => batch.operations) });

  const db = new DatabaseSync(path.join(dataDir, "daemon.sqlite"), { readOnly: true });
  try {
    const query = db.prepare("SELECT payload_json FROM daemon_events WHERE entity_id=? AND type='note.updated' ORDER BY cursor");
    const events = () => query.all(note.id).map(event => JSON.parse(event.payload_json).revision);
    const priorEvents = events();
    let sawMonday = false;
    faux.setResponses([
      () => call("doc_read_window", { noteId: note.id, targetKind: "note" }, "read_note"),
      ctx => {
        const results = ctx.messages.filter(m => m.role === "toolResult" && m.toolCallId === "read_note");
        sawMonday = JSON.stringify(results).includes("周一打样");
        return call("note_patch_blocks", {
          noteId: note.id, baseRevision: saved.revision,
          operations: [{ op: "insert", afterBlockId: saved.blocks[0].id, kind: "paragraph", content: "请印厂确认最新日期" }],
        }, "add_note");
      },
      () => fauxAssistantMessage([fauxText("脚本结束")]),
    ]);
    const next = await api("/api/runtime/turn", {
      spaceId, conversationId: "conv_handback", prompt: "按最新的日期继续核对", explicitWeight: "heavyweight",
    });
    const reread = (await api(route)).note;
    console.log({
      sawMonday, revision: reread.revision, date: reread.blocks[0].content, author: reread.blocks[0].author,
      agentText: reread.blocks[1].content, batches: next.batchIds, priorEvents, eventsAfterWrite: events(),
    });
    assert.equal(reread.revision, 3);
    assert.deepEqual(events(), [2, 3]);
    assert.equal(reread.blocks[1].author, "silan");
    assert.ok(sawMonday);
  } finally {
    db.close();
  }
}

try {
  daemon = await createDaemon({
    dataDir, port: 0, models, disableExternalHarnesses: true, watchS2Assets: false,
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0].id },
  });
  await handBack(await confirm("default"));
  await confirm("pause");
  await confirm("failure");
} finally {
  await daemon?.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
