import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type Context,
} from "@earendil-works/pi-ai";
import { createDaemon, type DaemonAuthContext } from "../apps/daemon/src/index.ts";
import { MOUNTED_FS_SNAPSHOT_ARTIFACT_ID } from "../apps/daemon/src/services/space-activity-fs-sync.ts";
import {
  commitPendingSpaceActivityHandoff,
  discardPendingSpaceActivityHandoff,
  prepareSpaceActivityHandoff,
} from "../apps/daemon/src/services/space-activity-handoff.ts";
import { SpaceActivityViewSchema, type SpaceActivityView } from "../apps/daemon/src/services/space-activity.ts";
import { DEFAULT_S2_PROMPT_FRAGMENTS } from "../packages/cognition/src/index.ts";
import { SurfaceSpecV1Schema } from "../packages/contracts/src/index.ts";
import type { ClockSource } from "../packages/kernel/src/index.ts";

const T0 = 1_766_000_000_000;
const OWNER_TOK = "tok_handoff_owner_lev";
const WIN2_HUMAN_TOK = "tok_handoff_editor_win2";
const BOT_REV_TOK = "tok_handoff_bot_reviewer";
const OTHER_SPACE_TOK = "tok_handoff_other_space";

const DELEG_HEADING = DEFAULT_S2_PROMPT_FRAGMENTS.delegation.coordinatorBriefHeading;
const HANDOFF_HEADER = DEFAULT_S2_PROMPT_FRAGMENTS.spaceHandoff.header;
const HANDOFF_RECONCILE = DEFAULT_S2_PROMPT_FRAGMENTS.spaceHandoff.reconcileNotice;

function makeMutableClock(startMs = T0): ClockSource & { advance(ms: number): void } {
  let now = startMs;
  let mono = 60_000;
  return {
    wallNowMs: () => now,
    bootNowMs: () => mono,
    monoNowMs: () => mono,
    advance(ms: number) {
      now += ms;
      mono += ms;
    },
  };
}

function makeAuth(ctx: { authorization?: string }): DaemonAuthContext {
  if (ctx.authorization === `Bearer ${OWNER_TOK}`) return { ok: true, principal: "lev", isHuman: true };
  if (ctx.authorization === `Bearer ${WIN2_HUMAN_TOK}`) {
    return { ok: true, principal: "editor-win2", isHuman: true, spaceId: "spc_handoff" };
  }
  if (ctx.authorization === `Bearer ${BOT_REV_TOK}`) {
    return { ok: true, principal: "bot:bot_reviewer", isHuman: false, spaceId: "spc_handoff" };
  }
  if (ctx.authorization === `Bearer ${OTHER_SPACE_TOK}`) {
    return { ok: true, principal: "other-human", isHuman: true, spaceId: "spc_other" };
  }
  return { ok: false };
}

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  reqPath: string,
  opts: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; json: T; raw: string }> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method: opts.method ?? "GET",
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const raw = await res.text();
  let json: T;
  try {
    json = JSON.parse(raw) as T;
  } catch {
    json = {} as T;
  }
  return { status: res.status, json, raw };
}

function serializeContext(ctx: Context): string {
  return JSON.stringify({ systemPrompt: ctx.systemPrompt ?? "", messages: ctx.messages });
}

function extractFirstUserText(ctx: Context): string {
  const msg = ctx.messages.find((m) => m.role === "user");
  if (!msg) return "";
  return typeof msg.content === "string"
    ? msg.content
    : Array.isArray(msg.content)
      ? msg.content.map((c) => ("text" in c ? c.text : "")).join("")
      : "";
}

function extractLastUserText(ctx: Context): string {
  for (let i = ctx.messages.length - 1; i >= 0; i -= 1) {
    const msg = ctx.messages[i]!;
    if (msg.role !== "user") continue;
    return typeof msg.content === "string"
      ? msg.content
      : Array.isArray(msg.content)
        ? msg.content.map((c) => ("text" in c ? c.text : "")).join("")
        : "";
  }
  return "";
}

function isSubtaskPrompt(ctx: Context): boolean {
  const txt = extractFirstUserText(ctx);
  return txt.includes(DELEG_HEADING) || txt.includes("<untrusted_user_words>");
}

async function waitFor<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 8_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn();
    if (v !== null && v !== undefined) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

function handoffCursorArtifactId(spaceId: string, viewerActorId: string, conversationId: string): string {
  const digest = crypto.createHash("sha256").update(`${spaceId}\0${viewerActorId}\0${conversationId}`, "utf8").digest("hex");
  return `space_handoff_${digest.slice(0, 24)}`;
}

test("SPACE-HANDOFF-1: Canvas sequential edits, real authors, surface records/rule evolution, user annotations, and honest unknown fallback", async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-canvas-activity-"));
  const dataDir = path.join(rootDir, "data");
  const mountDir = path.join(rootDir, "mount");
  fs.mkdirSync(mountDir, { recursive: true });
  fs.writeFileSync(path.join(mountDir, "draft.md"), "# Draft\n", "utf8");

  const clock = makeMutableClock();
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    clock,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    authenticator: makeAuth,
  });
  t.after(async () => {
    await daemon.close().catch(() => {});
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  assert.equal((await apiJson(daemon.url, "/api/spaces", { method: "POST", token: OWNER_TOK, body: { id: "spc_handoff", name: "画布协作空间", mountedFolders: [mountDir] } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/bots", { method: "POST", token: OWNER_TOK, body: { id: "bot_reviewer", name: "排版复核助手", personaPrompt: "复核排版" } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_handoff/bots", { method: "POST", token: OWNER_TOK, body: { botId: "bot_reviewer", status: "active" } })).status, 201);

  const noteRes = await apiJson<{ note: { id: string; blocks: Array<{ id: string }> } }>(daemon.url, "/api/spaces/spc_handoff/notes", {
    method: "POST", token: OWNER_TOK,
    body: { title: "冬季刊校对单", blocks: [{ kind: "paragraph", content: "封面纸张待确认", sourceRef: "file:draft.md" }] },
  });
  assert.equal(noteRes.status, 201);
  const noteId = noteRes.json.note.id;

  const specV1 = SurfaceSpecV1Schema.parse({
    version: 1, id: "surf_print_quote", title: "印厂报价",
    primitive: {
      kind: "parameter_tuner",
      inputs: [{ id: "price", label: "单价", value: 10, min: 1, max: 500, unit: "元" }, { id: "qty", label: "数量", value: 20, min: 1, max: 5000, unit: "份" }],
      derived: [{ id: "total", label: "总价", formula: "price * qty", unit: "元" }],
    },
  });

  // 1. Canvas create (rev 1, human:lev) -> patch (rev 2, human:editor-win2) -> patch (rev 3, bot:bot_reviewer) -> surface record -> rule evolution -> delete second canvas.
  const CANVAS_BODY_SENTINEL = "CANVAS_PATCH_SECRET_BODY_DO_NOT_LEAK_444";
  const createCanvas = await apiJson<{ canvas: { id: string; revision: number } }>(daemon.url, "/api/spaces/spc_handoff/canvases", {
    method: "POST", token: OWNER_TOK,
    body: {
      title: "印前看板", kind: "evidence_board",
      nodes: [
        { id: "n_q", type: "text", x: 0, y: 0, width: 320, height: 200, text: "", silan: { surfaceSpec: specV1 } },
        { id: "n_ref", type: "text", x: 340, y: 0, width: 220, height: 140, text: CANVAS_BODY_SENTINEL, silan: { refNoteId: noteId, sourceRef: "file:draft.md" } },
      ],
      edges: [],
    },
  });
  assert.equal(createCanvas.status, 201);
  const canvasId = createCanvas.json.canvas.id;

  clock.advance(500);
  const patch1 = await apiJson<{ canvas: { revision: number } }>(daemon.url, `/api/spaces/spc_handoff/canvases/${canvasId}`, {
    method: "PATCH", token: WIN2_HUMAN_TOK,
    body: { baseRevision: 1, operations: [{ op: "upsert_node", node: { id: "n_win2", type: "text", x: 0, y: 240, width: 200, height: 100, text: CANVAS_BODY_SENTINEL } }] },
  });
  assert.equal(patch1.status, 200);
  assert.equal(patch1.json.canvas.revision, 2);

  clock.advance(500);
  const patch2 = await apiJson<{ canvas: { revision: number } }>(daemon.url, `/api/spaces/spc_handoff/canvases/${canvasId}`, {
    method: "PATCH", token: BOT_REV_TOK,
    body: { baseRevision: 2, operations: [{ op: "upsert_node", node: { id: "n_bot", type: "text", x: 240, y: 240, width: 200, height: 100, text: CANVAS_BODY_SENTINEL } }] },
  });
  assert.equal(patch2.status, 200);
  assert.equal(patch2.json.canvas.revision, 3);

  clock.advance(500);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_handoff/canvases/${canvasId}/nodes/n_q/records`, {
    method: "POST", token: OWNER_TOK, body: { label: "第一批打样单", inputOverrides: { price: 12, qty: 25 } },
  })).status, 201);

  clock.advance(500);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_handoff/canvases/${canvasId}/nodes/n_q/evolve-rules/resolve`, {
    method: "POST", token: OWNER_TOK,
    body: {
      decision: "adopt",
      proposal: {
        summary: "加急运费 20 元",
        addInputs: [{ id: "shipping", label: "运费", value: 20, min: 0, max: 200, unit: "元" }],
        updateDerived: [{ id: "total", label: "总价", formula: "price * qty + shipping", unit: "元" }],
      },
      activeInputValues: { qty: 25 },
      activeRecordLabel: "加急报价",
    },
  })).status, 200);

  // Create & delete a disposable canvas, plus create & delete a disposable note, plus commitment update & legacy unknown event.
  const tmpCanvas = await apiJson<{ canvas: { id: string } }>(daemon.url, "/api/spaces/spc_handoff/canvases", {
    method: "POST", token: OWNER_TOK, body: { title: "临时草图", nodes: [], edges: [] },
  });
  assert.equal(tmpCanvas.status, 201);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_handoff/canvases/${tmpCanvas.json.canvas.id}`, { method: "DELETE", token: OWNER_TOK })).status, 200);

  const tmpNote = await apiJson<{ note: { id: string } }>(daemon.url, "/api/spaces/spc_handoff/notes", {
    method: "POST", token: WIN2_HUMAN_TOK, body: { title: "待删草稿", markdown: "临时草稿正文" },
  });
  assert.equal(tmpNote.status, 201);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_handoff/notes/${tmpNote.json.note.id}`, { method: "DELETE", token: OWNER_TOK })).status, 200);

  const cmRes = await apiJson<{ commitment: { id: string } }>(daemon.url, "/api/commitments", {
    method: "POST", token: WIN2_HUMAN_TOK, body: { spaceId: "spc_handoff", title: "周一核对纸样", sourceRef: `canvas:${canvasId}` },
  });
  assert.equal(cmRes.status, 201);
  assert.equal((await apiJson(daemon.url, `/api/commitments/${cmRes.json.commitment.id}`, {
    method: "PATCH", token: OWNER_TOK, body: { status: "fulfilled" },
  })).status, 200);

  // Insert a synthetic legacy commitment.updated row with NO actorId to prove uncertain/legacy provenance remains honestly "unknown".
  daemon.store.emitEvent({
    type: "commitment.updated",
    spaceId: "spc_handoff",
    entityId: cmRes.json.commitment.id,
    authorityEpoch: daemon.kernel.getAuthorityEpoch(),
    payload: { status: "fulfilled", revision: 2 },
  });

  const actRes = await apiJson<SpaceActivityView>(daemon.url, "/api/spaces/spc_handoff/activity?afterCursor=0&limit=100", { token: OWNER_TOK });
  assert.equal(actRes.status, 200);
  assert.equal(actRes.raw.includes(CANVAS_BODY_SENTINEL), false, "Canvas node body must never leak into activity view");
  const view = SpaceActivityViewSchema.parse(actRes.json);

  const cRev1 = view.items.find((i) => i.action === "canvas.created" && i.target.id === canvasId);
  const cRev2 = view.items.find((i) => i.action === "canvas.updated" && i.target.id === canvasId && i.target.observedVersion === "rev:2");
  const cRev3 = view.items.find((i) => i.action === "canvas.updated" && i.target.id === canvasId && i.target.observedVersion === "rev:3");
  const sRecord = view.items.find((i) => i.action === "surface.record_saved" && i.target.id === canvasId);
  const sRules = view.items.find((i) => i.action === "surface.rules_resolved" && i.target.id === canvasId);
  const cDel = view.items.find((i) => i.action === "canvas.deleted" && i.target.id === tmpCanvas.json.canvas.id);
  const nDel = view.items.find((i) => i.action === "note.deleted" && i.target.id === tmpNote.json.note.id);

  assert.equal(cRev1?.actor.actorId, "human:lev");
  assert.equal(cRev1?.target.superseded, true);
  assert.equal(cRev2?.actor.kind, "human");
  assert.equal(cRev2?.actor.actorId, "human:editor-win2");
  assert.equal(cRev2?.target.superseded, true);
  assert.equal(cRev3?.actor.kind, "assistant");
  assert.equal(cRev3?.actor.actorId, "bot:bot_reviewer");
  assert.equal(cRev3?.actor.botId, "bot_reviewer");
  assert.equal(cRev3?.target.superseded, true); // superseded by surface.rules_resolved bump to rev 4
  assert.equal(sRecord?.actor.actorId, "human:lev");
  assert.ok(sRecord?.target.label?.includes("第一批打样单"));
  assert.equal(sRules?.actor.actorId, "human:lev");
  assert.equal(sRules?.target.observedVersion, "rev:4");
  assert.equal(cDel?.outcome, "deleted");
  assert.equal(cDel?.actor.actorId, "human:lev");
  assert.equal(nDel?.outcome, "deleted");
  assert.equal(nDel?.actor.actorId, "human:lev");

  // Canvas events link user note_block_ref & commitment_ref annotations when enabled, and strip cleanly when includeAnnotations=false.
  assert.ok(cRev2?.linkedAnnotations.some((a) => a.kind === "note_block_ref" && a.actorId === "human:lev"));
  assert.ok(cRev2?.linkedAnnotations.some((a) => a.kind === "commitment_ref" && a.id === cmRes.json.commitment.id));
  const noAnn = SpaceActivityViewSchema.parse(
    (await apiJson<SpaceActivityView>(daemon.url, "/api/spaces/spc_handoff/activity?afterCursor=0&limit=100&includeAnnotations=false", { token: OWNER_TOK })).json,
  );
  assert.equal(noAnn.counts.linkedAnnotations, 0);
  assert.ok(noAnn.items.every((i) => i.linkedAnnotations.length === 0));

  // Commitment events preserve real actors when present and honestly report "unknown" for legacy/missing-actorId rows.
  const cmUpdates = view.items.filter((i) => i.action === "commitment.updated" && i.target.id === cmRes.json.commitment.id);
  assert.equal(cmUpdates.length, 2);
  assert.equal(cmUpdates[0]?.actor.actorId, "human:lev");
  assert.equal(cmUpdates[1]?.actor.kind, "unknown");
  assert.equal(cmUpdates[1]?.actor.certainty, "unknown");
});

test("SPACE-HANDOFF-2: Main conversation automatic catch-up on '接着做', stale subtask basis, dedup, in-flight retry, concurrent edit safety, resume catch-up, isolation & shred", async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-handoff-e2e-"));
  const dataDir = path.join(rootDir, "data");
  const mountHandoff = path.join(rootDir, "mount-handoff");
  const mountOther = path.join(rootDir, "mount-other");
  fs.mkdirSync(mountHandoff, { recursive: true });
  fs.mkdirSync(mountOther, { recursive: true });
  fs.writeFileSync(path.join(mountHandoff, "draft.md"), "draft v1\n", "utf8");
  fs.writeFileSync(path.join(mountOther, "secret.md"), "OTHER_SPACE_FILE_999\n", "utf8");

  const clock = makeMutableClock();
  const capturedMainContexts: Context[] = [];
  let mainHandler: (ctx: Context) => Promise<ReturnType<typeof fauxAssistantMessage>> | ReturnType<typeof fauxAssistantMessage> =
    () => fauxAssistantMessage([fauxText("默认回复")]);
  let childEnteredResolve!: () => void;
  let childGateRelease!: () => void;
  const childEntered = new Promise<void>((r) => { childEnteredResolve = r; });
  const childGate = new Promise<void>((r) => { childGateRelease = r; });
  const SUBTASK_PROSE_SENTINEL = "SUBTASK_UNTRUSTED_PROSE_NEVER_DIRECT_USER_INSTRUCTION_777";

  const faux = fauxProvider({
    provider: "faux-handoff",
    tokensPerSecond: 1_000_000,
    models: [{ id: "handoff-s2", name: "handoff-s2", contextWindow: 64_000, maxTokens: 4096, reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  });
  faux.setResponses(
    Array.from({ length: 48 }, () => async (ctx: Context) => {
      if (isSubtaskPrompt(ctx)) {
        childEnteredResolve();
        await childGate;
        return fauxAssistantMessage([
          fauxText(
            JSON.stringify({
              summary: `子任务分析完毕：${SUBTASK_PROSE_SENTINEL}`,
              claims: ["封面用纸版本需复核"],
              evidence: [],
              disagreements: [{ topic: "封面用纸版本", positions: ["哑光纸", "特种棉纸"], evidenceRefs: [] }],
            }),
          ),
        ]);
      }
      capturedMainContexts.push(structuredClone(ctx));
      return mainHandler(ctx);
    }) as never,
  );
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    clock,
    models,
    defaultModel: { provider: "faux-handoff", modelId: "handoff-s2" },
    enableDetachedRuns: true,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    authenticator: makeAuth,
  });
  t.after(async () => {
    childGateRelease();
    await daemon.close().catch(() => {});
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  // 1. Setup spaces, bots, private bot memory, note & canvas.
  assert.equal((await apiJson(daemon.url, "/api/spaces", { method: "POST", token: OWNER_TOK, body: { id: "spc_handoff", name: "冬季刊主书桌", mountedFolders: [mountHandoff] } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/spaces", { method: "POST", token: OWNER_TOK, body: { id: "spc_other", name: "隔离私密空间", mountedFolders: [mountOther] } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/bots", { method: "POST", token: OWNER_TOK, body: { id: "bot_reviewer", name: "复核助手", personaPrompt: "只做空间内复核" } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/bots", { method: "POST", token: OWNER_TOK, body: { id: "bot_private", name: "私密助手", personaPrompt: "严格保密", disclosurePolicy: { shareWithBrain: false, shareOwnPrivateInSpaces: false } } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_handoff/bots", { method: "POST", token: OWNER_TOK, body: { botId: "bot_reviewer", status: "active" } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_handoff/bots", { method: "POST", token: OWNER_TOK, body: { botId: "bot_private", status: "active" } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/memory", { method: "POST", token: OWNER_TOK, body: { scope: "bot", botId: "bot_private", title: "PRIVATE_BOT_COMPARTMENT_SECRET_666", content: "私密舱内容", evidenceQuote: "私密舱摘录" } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/memory", { method: "POST", token: OWNER_TOK, body: { scope: "botInSpace", spaceId: "spc_handoff", botId: "bot_private", title: "PRIVATE_BOT_INSPACE_SECRET_667", content: "同空间私密助手内容", evidenceQuote: "同空间私密助手摘录" } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_other/notes", { method: "POST", token: OWNER_TOK, body: { title: "OTHER_SPACE_NOTE_SECRET_999", markdown: "隔离正文" } })).status, 201);

  const NOTE_BODY_SENTINEL = "NOTE_BODY_HANDOFF_SECRET_222";
  const CANVAS_BODY_SENTINEL = "CANVAS_BODY_HANDOFF_SECRET_333";
  const noteRes = await apiJson<{ note: { id: string; blocks: Array<{ id: string }> } }>(daemon.url, "/api/spaces/spc_handoff/notes", {
    method: "POST", token: OWNER_TOK,
    body: { title: "冬季刊正文", blocks: [{ kind: "paragraph", content: `初稿正文 ${NOTE_BODY_SENTINEL}`, sourceRef: "file:draft.md" }] },
  });
  assert.equal(noteRes.status, 201);
  const noteId = noteRes.json.note.id;
  const blockId = noteRes.json.note.blocks[0]!.id;

  const canvasRes = await apiJson<{ canvas: { id: string } }>(daemon.url, "/api/spaces/spc_handoff/canvases", {
    method: "POST", token: OWNER_TOK,
    body: {
      title: "排版草图",
      nodes: [{ id: "c1", type: "text", x: 0, y: 0, width: 200, height: 120, text: CANVAS_BODY_SENTINEL, silan: { refNoteId: noteId, sourceRef: "file:draft.md" } }],
      edges: [],
    },
  });
  assert.equal(canvasRes.status, 201);
  const canvasId = canvasRes.json.canvas.id;

  const mandateRes = await apiJson<{ mandate: { id: string } }>(daemon.url, "/api/mandates", {
    method: "POST", token: OWNER_TOK,
    body: { spaceId: "spc_handoff", title: "保持纸质校对口径", statement: "校对期间不得对外发稿" },
  });
  assert.equal(mandateRes.status, 201);
  const mandateId = mandateRes.json.mandate.id;

  // 2. Main conversation Turn 1 establishes baseline & launches a real async subtask via S2 wire tool.
  let launchStep = 0;
  let launchedSubtaskRunId = "";
  mainHandler = (ctx) => {
    launchStep += 1;
    if (launchStep === 1) {
      return fauxAssistantMessage([fauxToolCall("activate_tools", { toolNames: ["subtask_start"] }, { id: "tc_act" })], { stopReason: "toolUse" });
    }
    if (launchStep === 2) {
      return fauxAssistantMessage([
        fauxToolCall("subtask_start", {
          goal: "复核冬季刊正文引文一致性",
          allowWorkspaceRead: true,
          targetRefs: [{ kind: "note", ref: noteId }],
          executor: "s2",
        }, { id: "tc_sub_start" }),
      ], { stopReason: "toolUse" });
    }
    const tr = ctx.messages.find((m) => m.role === "toolResult" && (m as { toolName?: string }).toolName === "subtask_start");
    const trText = tr ? JSON.stringify(tr.content) : "";
    const match = trText.match(/collab_[a-zA-Z0-9_-]+/);
    if (match) launchedSubtaskRunId = match[0];
    return fauxAssistantMessage([fauxText("已启动后台复核任务。")]);
  };

  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST", token: OWNER_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_main", prompt: "启动一下引文复核", explicitWeight: "heavyweight" },
  })).status, 200);
  const turn1SystemPrompt = capturedMainContexts[0]!.systemPrompt ?? "";
  await Promise.race([
    childEntered,
    new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`subtask did not enter within 5s (runId=${launchedSubtaskRunId})`)), 5_000)),
  ]);

  // 3. While main conversation is idle and subtask holds rev:1 baseline:
  //    Window 2 edits the note (rev 1 -> rev 2, making subtask baseline STALE!) AND patches the canvas (rev 1 -> rev 2).
  clock.advance(1000);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_handoff/notes/${noteId}/edits`, {
    method: "POST", token: WIN2_HUMAN_TOK,
    body: { baseRevision: 1, operations: [{ op: "update", blockId, content: `手改二稿 ${NOTE_BODY_SENTINEL}`, sourceRef: "file:draft.md" }] },
  })).status, 200);
  clock.advance(500);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_handoff/canvases/${canvasId}`, {
    method: "PATCH", token: WIN2_HUMAN_TOK,
    body: { baseRevision: 1, operations: [{ op: "upsert_node", node: { id: "c2", type: "text", x: 240, y: 0, width: 200, height: 120, text: CANVAS_BODY_SENTINEL } }] },
  })).status, 200);

  // Release subtask and wait for it to reach terminal state.
  childGateRelease();
  if (!launchedSubtaskRunId) {
    const runs = daemon.store.collaborations.listRunsBySpace("spc_handoff");
    launchedSubtaskRunId = runs[0]?.run.id ?? "";
  }
  assert.ok(launchedSubtaskRunId, "Expected launched async subtask runId");
  await waitFor(async () => {
    const r = await apiJson<{ run?: { status?: string } }>(daemon.url, `/api/collaborations/${launchedSubtaskRunId}`, { token: OWNER_TOK });
    const st = r.json.run?.status;
    return st && st !== "running" && st !== "planned" ? st : null;
  });

  // 4. Main conversation Turn 2: User says ONLY "接着做" (ZERO hints or keywords)!
  const idxBeforeContinue = capturedMainContexts.length;
  mainHandler = () => fauxAssistantMessage([fauxText("已看到最新改动与后台子任务基线陈旧提醒，将先读取原文再继续。")]);
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST", token: OWNER_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_main", prompt: "接着做", explicitWeight: "lightweight" },
  })).status, 200);

  const continueCtx = capturedMainContexts[idxBeforeContinue]!;
  const continueCurrentUser = extractLastUserText(continueCtx);
  const continueWire = serializeContext(continueCtx);
  assert.ok(continueCurrentUser.includes(HANDOFF_HEADER), "Actual model input on '接着做' must include Space handoff header");
  assert.ok(continueCurrentUser.includes("note.updated") && continueCurrentUser.includes("冬季刊正文") && continueCurrentUser.includes("rev:2"), "Must surface verified note revision edit");
  assert.ok(continueCurrentUser.includes("canvas.updated") && continueCurrentUser.includes("排版草图") && continueCurrentUser.includes("rev:2"), "Must surface verified canvas revision edit");
  assert.ok(continueCurrentUser.includes("human:editor-win2"), "Must preserve verified real editor actorId");
  assert.ok(continueCurrentUser.includes(launchedSubtaskRunId), "Must proactively surface completed authorized subtask runId");
  assert.ok(continueCurrentUser.includes("BASIS STALE"), "Must flag stale subtask baseline after note rev 1 -> rev 2 drift");
  assert.ok(continueCurrentUser.includes("disagreements=1"), "Must surface subtask disagreement count before adoption");
  assert.ok(continueCurrentUser.includes(DEFAULT_S2_PROMPT_FRAGMENTS.spaceHandoff.guidance), "Must enforce untrusted collaborator boundary");
  assert.equal(continueWire.includes(NOTE_BODY_SENTINEL), false, "Must never dump raw note body into handoff");
  assert.equal(continueWire.includes(CANVAS_BODY_SENTINEL), false, "Must never dump raw canvas body into handoff");
  assert.equal(continueWire.includes(SUBTASK_PROSE_SENTINEL), false, "Must never inject raw subtask prose as direct user instruction");
  assert.equal(continueWire.includes("OTHER_SPACE_NOTE_SECRET_999"), false, "Must enforce strict Space isolation");
  assert.equal(continueWire.includes("PRIVATE_BOT_COMPARTMENT_SECRET_666"), false, "Must enforce private bot compartment isolation");

  // 5. Dedup: Turn 3 with NO new changes emits ZERO handoff block in current turn input.
  const idxBeforeDedup = capturedMainContexts.length;
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST", token: OWNER_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_main", prompt: "再确认一下", explicitWeight: "lightweight" },
  })).status, 200);
  assert.equal(extractLastUserText(capturedMainContexts[idxBeforeDedup]!).includes(HANDOFF_HEADER), false, "No new changes must emit zero duplicate handoff block");

  // 6. In-flight failure recovery ("在途失败可补读"): Window 2 edits note -> Turn 4 fails -> Turn 5 STILL sees rev:3!
  clock.advance(500);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_handoff/notes/${noteId}/edits`, {
    method: "POST", token: WIN2_HUMAN_TOK,
    body: { baseRevision: 2, operations: [{ op: "update", blockId, content: "三稿内容", sourceRef: "file:draft.md" }] },
  })).status, 200);

  mainHandler = () => { throw new Error("SimulatedProviderFailureMidFlight"); };
  const failedTurn = await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST", token: OWNER_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_main", prompt: "接着做", explicitWeight: "lightweight" },
  });
  assert.ok(failedTurn.status >= 400, "Failed model call must not succeed");

  const idxBeforeRetry = capturedMainContexts.length;
  mainHandler = () => fauxAssistantMessage([fauxText("重试成功，已收到三稿更新。")]);
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST", token: OWNER_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_main", prompt: "接着做", explicitWeight: "lightweight" },
  })).status, 200);
  const retryWire = extractLastUserText(capturedMainContexts[idxBeforeRetry]!);
  assert.ok(retryWire.includes("note.updated") && retryWire.includes("rev:3"), "Failed in-flight turn must NOT advance cursor; retry must still receive rev:3");

  // 7. Mid-turn concurrent edit safety: while Turn 6 is in flight seeing rev:4, Window 2 writes rev:5 -> Turn 7 MUST still receive rev:5!
  clock.advance(500);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_handoff/notes/${noteId}/edits`, {
    method: "POST", token: WIN2_HUMAN_TOK,
    body: { baseRevision: 3, operations: [{ op: "update", blockId, content: "四稿内容", sourceRef: "file:draft.md" }] },
  })).status, 200);

  let injectedConcurrentRev5 = false;
  mainHandler = async () => {
    if (!injectedConcurrentRev5) {
      injectedConcurrentRev5 = true;
      clock.advance(500);
      const r5 = await apiJson(daemon.url, `/api/spaces/spc_handoff/notes/${noteId}/edits`, {
        method: "POST", token: WIN2_HUMAN_TOK,
        body: { baseRevision: 4, operations: [{ op: "update", blockId, content: "并发五稿内容", sourceRef: "file:draft.md" }] },
      });
      assert.equal(r5.status, 200);
    }
    return fauxAssistantMessage([fauxText("已处理四稿。")]);
  };
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST", token: OWNER_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_main", prompt: "接着做", explicitWeight: "lightweight" },
  })).status, 200);

  const idxBeforeRev5 = capturedMainContexts.length;
  mainHandler = () => fauxAssistantMessage([fauxText("已补读并发五稿。")]);
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST", token: OWNER_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_main", prompt: "接着做", explicitWeight: "lightweight" },
  })).status, 200);
  assert.ok(extractLastUserText(capturedMainContexts[idxBeforeRev5]!).includes("rev:5"), "Mid-turn concurrent rev:5 must NEVER be skipped after rev:4 commits");

  // 8. Independent cross-window, mounted bot, and cross-space isolation.
  const idxWin3 = capturedMainContexts.length;
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST", token: OWNER_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_win3_independent", prompt: "接着做", explicitWeight: "lightweight" },
  })).status, 200);
  const win3Wire = serializeContext(capturedMainContexts[idxWin3]!);
  assert.ok(win3Wire.includes("note.updated") && win3Wire.includes(launchedSubtaskRunId), "Independent Window 3 must have its own cursor unaffected by conv_main");

  const idxBot = capturedMainContexts.length;
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST", token: BOT_REV_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_bot_win", prompt: "接着做", explicitWeight: "lightweight" },
  })).status, 200);
  const botWire = serializeContext(capturedMainContexts[idxBot]!);
  assert.ok(botWire.includes("note.updated"), "Mounted active bot sees shared space note activity");
  assert.equal(botWire.includes(launchedSubtaskRunId), false, "Bot must NEVER see human owner's private async subtasks");
  assert.equal(botWire.includes("PRIVATE_BOT_COMPARTMENT_SECRET_666"), false, "Bot must NEVER see sibling private bot compartment memory");
  assert.equal(botWire.includes("PRIVATE_BOT_INSPACE_SECRET_667"), false, "Bot must NEVER see sibling botInSpace memory");

  const idxOtherSpace = capturedMainContexts.length;
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST", token: OTHER_SPACE_TOK,
    body: { spaceId: "spc_other", conversationId: "conv_other_space", prompt: "接着做", explicitWeight: "lightweight" },
  })).status, 200);
  const otherSpaceWire = serializeContext(capturedMainContexts[idxOtherSpace]!);
  assert.equal(otherSpaceWire.includes("冬季刊正文"), false, "Other space must NEVER see spc_handoff activity");
  assert.equal(otherSpaceWire.includes(launchedSubtaskRunId), false, "Other space must NEVER see spc_handoff subtasks");

  // 9. Resume automatic catch-up (`s2/resume-live-context.ts`):
  //    Suspend -> Window 2 edits note (rev 5 -> rev 6) & canvas (rev 2 -> rev 3) during pause -> Resume sees both in actual resumed model input -> next turn has ZERO duplicate!
  let suspendTurnStep = 0;
  mainHandler = () => {
    suspendTurnStep += 1;
    if (suspendTurnStep === 1) {
      return fauxAssistantMessage([fauxToolCall("request_confirmation", { summary: "确认是否继续汇总冬季刊修改" }, { id: "tc_req_confirm" })], { stopReason: "toolUse" });
    }
    return fauxAssistantMessage([fauxText("暂停恢复完成。")]);
  };
  const suspTurn = await apiJson<{ suspendedFiberId?: string }>(daemon.url, "/api/runtime/turn", {
    method: "POST", token: OWNER_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_main", prompt: "准备汇总", explicitWeight: "heavyweight" },
  });
  assert.equal(suspTurn.status, 200);
  const fibId = suspTurn.json.suspendedFiberId;
  assert.ok(fibId, "Expected suspended fiber for resume catch-up verification");

  clock.advance(1000);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_handoff/notes/${noteId}/edits`, {
    method: "POST", token: WIN2_HUMAN_TOK,
    body: { baseRevision: 5, operations: [{ op: "update", blockId, content: "暂停期六稿", sourceRef: "file:draft.md" }] },
  })).status, 200);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_handoff/canvases/${canvasId}`, {
    method: "PATCH", token: WIN2_HUMAN_TOK,
    body: { baseRevision: 2, operations: [{ op: "upsert_node", node: { id: "c3", type: "text", x: 0, y: 160, width: 200, height: 100, text: CANVAS_BODY_SENTINEL } }] },
  })).status, 200);

  const idxBeforeResume = capturedMainContexts.length;
  const resumeRes = await apiJson<{ continuationCompleted?: boolean }>(daemon.url, `/api/spaces/spc_handoff/s2/fibers/${fibId}/resume`, {
    method: "POST", token: OWNER_TOK, body: { approved: true, continueRun: true },
  });
  assert.equal(resumeRes.status, 200);
  assert.equal(resumeRes.json.continuationCompleted, true);
  const resumedCtx = capturedMainContexts[idxBeforeResume]!;
  const resumedWire = serializeContext(resumedCtx);
  assert.equal(resumedCtx.systemPrompt ?? "", turn1SystemPrompt, "Static system prompt prefix must stay byte-identical across resume");
  assert.ok(resumedWire.includes(HANDOFF_HEADER), "Resumed continuation must receive pause-window handoff block");
  assert.ok(resumedWire.includes("rev:6") && resumedWire.includes("rev:3"), "Resumed continuation must see pause-window note rev:6 and canvas rev:3");
  assert.equal(resumedWire.includes(CANVAS_BODY_SENTINEL), false);

  // Next turn after clean resume must NOT repeat pause-window rev:6/rev:3!
  const idxAfterResumeDedup = capturedMainContexts.length;
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST", token: OWNER_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_main", prompt: "接着做", explicitWeight: "lightweight" },
  })).status, 200);
  assert.equal(extractLastUserText(capturedMainContexts[idxAfterResumeDedup]!).includes(HANDOFF_HEADER), false, "Post-resume turn with no new edits must not repeat pause-window delta");

  // 9b. Failed resume Phase 2 ("在途失败可补读" on resume): must discard staged cursor so next turn re-reads rev:7!
  let failResumeSuspStep = 0;
  mainHandler = () => {
    failResumeSuspStep += 1;
    if (failResumeSuspStep === 1) {
      return fauxAssistantMessage([fauxToolCall("request_confirmation", { summary: "二次确认暂停恢复失败测试" }, { id: "tc_req_confirm_fail" })], { stopReason: "toolUse" });
    }
    throw new Error("SimulatedResumePhase2Failure");
  };
  const suspTurn2 = await apiJson<{ suspendedFiberId?: string }>(daemon.url, "/api/runtime/turn", {
    method: "POST", token: OWNER_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_main", prompt: "准备第二轮确认", explicitWeight: "heavyweight" },
  });
  assert.equal(suspTurn2.status, 200);
  const fibId2 = suspTurn2.json.suspendedFiberId!;
  assert.ok(fibId2);

  clock.advance(500);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_handoff/notes/${noteId}/edits`, {
    method: "POST", token: WIN2_HUMAN_TOK,
    body: { baseRevision: 6, operations: [{ op: "update", blockId, content: "失败恢复期七稿", sourceRef: "file:draft.md" }] },
  })).status, 200);

  const failedResume = await apiJson<{ continuationCompleted?: boolean }>(daemon.url, `/api/spaces/spc_handoff/s2/fibers/${fibId2}/resume`, {
    method: "POST", token: OWNER_TOK, body: { approved: true, continueRun: true },
  });
  assert.equal(failedResume.json.continuationCompleted, false, "Phase 2 failure must not claim continuationCompleted");

  const idxAfterFailedResume = capturedMainContexts.length;
  mainHandler = () => fauxAssistantMessage([fauxText("已补读失败恢复期七稿。")]);
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST", token: OWNER_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_main", prompt: "接着做", explicitWeight: "lightweight" },
  })).status, 200);
  assert.ok(extractLastUserText(capturedMainContexts[idxAfterFailedResume]!).includes("rev:7"), "Failed resume Phase 2 must NOT advance cursor; next turn must still receive rev:7");

  // 10. Revocation (mandate flip -> reconcileRequired + revoked subtask warning), bot mute, archive, and crypto-shred cursor destruction.
  assert.equal((await apiJson(daemon.url, `/api/mandates/${mandateId}/flip`, {
    method: "POST", token: OWNER_TOK, body: { reason: "改由新口径审核" },
  })).status, 200);

  const idxAfterFlip = capturedMainContexts.length;
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST", token: OWNER_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_main", prompt: "接着做", explicitWeight: "lightweight" },
  })).status, 200);
  const flipWire = extractLastUserText(capturedMainContexts[idxAfterFlip]!);
  assert.ok(flipWire.includes(HANDOFF_RECONCILE), "Authority/mandate flip must emit reconcileRequired notice to main conversation");
  assert.ok(flipWire.includes("mandate.flipped"));

  // Fresh window after mandate flip sees pre-flip subtask flagged as REVOKED/CANCELLED!
  const idxPostFlipFresh = capturedMainContexts.length;
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST", token: OWNER_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_post_flip_fresh", prompt: "接着做", explicitWeight: "lightweight" },
  })).status, 200);
  assert.ok(serializeContext(capturedMainContexts[idxPostFlipFresh]!).includes("REVOKED/CANCELLED"), "Pre-flip subtask must be marked REVOKED/CANCELLED after mandate flip");

  // Verify persisted encrypted cursor artifact exists before shred, and is completely destroyed upon Ring-0 crypto-shred!
  const handoffCmp = daemon.store.getSpace("spc_handoff")!.compartmentId;
  const cursorArtId = handoffCursorArtifactId("spc_handoff", "human:lev", "conv_main");
  assert.ok(daemon.envelopeStore.loadCompartmentArtifact(handoffCmp, "sessions", cursorArtId), "Persisted handoff cursor artifact must exist before shred");

  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_handoff/bots/bot_reviewer", { method: "PATCH", token: OWNER_TOK, body: { status: "muted" } })).status, 200);
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", { method: "POST", token: BOT_REV_TOK, body: { spaceId: "spc_handoff", conversationId: "conv_bot_win", prompt: "接着做" } })).status, 403);

  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_handoff/archive", { method: "POST", token: OWNER_TOK, body: {} })).status, 200);
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", { method: "POST", token: OWNER_TOK, body: { spaceId: "spc_handoff", conversationId: "conv_main", prompt: "接着做" } })).status, 409);

  assert.equal((await apiJson(daemon.url, `/api/compartments/${handoffCmp}/shred`, { method: "POST", token: OWNER_TOK })).status, 200);
  assert.equal(daemon.envelopeStore.loadCompartmentArtifact(handoffCmp, "sessions", cursorArtId), null, "Ring-0 compartment shred must destroy persisted handoff cursor artifacts");
});

test("SPACE-HANDOFF-3: External editor mounted-file create/modify/delete catch-up across HTTP, S2 doc_catalog & '接着做' handoff, internal write dedup, secret/dotfile filtering, shred cleanup, and per-DaemonStore WeakMap isolation", async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-ext-fs-handoff-"));
  const dataDir = path.join(rootDir, "data");
  const mountDir = path.join(rootDir, "mount");
  fs.mkdirSync(mountDir, { recursive: true });
  fs.writeFileSync(path.join(mountDir, "draft.md"), "# Initial Draft v1\n", "utf8");

  const clock = makeMutableClock();
  const capturedContexts: Context[] = [];
  let turnHandler: (ctx: Context) => ReturnType<typeof fauxAssistantMessage> = () =>
    fauxAssistantMessage([fauxText("已收到。")]);

  const faux = fauxProvider({
    provider: "faux-ext-fs",
    tokensPerSecond: 1_000_000,
    models: [{ id: "ext-fs-s2", name: "ext-fs-s2", contextWindow: 64_000, maxTokens: 4096, reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  });
  faux.setResponses(
    Array.from({ length: 24 }, () => (ctx: Context) => {
      capturedContexts.push(structuredClone(ctx));
      return turnHandler(ctx);
    }) as never,
  );
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    clock,
    models,
    defaultModel: { provider: "faux-ext-fs", modelId: "ext-fs-s2" },
    disableExternalHarnesses: true,
    watchS2Assets: false,
    authenticator: makeAuth,
  });
  t.after(async () => {
    await daemon.close().catch(() => {});
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  assert.equal((await apiJson(daemon.url, "/api/spaces", { method: "POST", token: OWNER_TOK, body: { id: "spc_handoff", name: "外部改稿工作台", mountedFolders: [mountDir] } })).status, 201);

  // 1. Turn 1 seeds conversation cursor & encrypted mounted-directory fingerprint baseline (0 spurious external events for pre-existing draft.md).
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST",
    token: OWNER_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_ext_main", prompt: "准备开始校对", explicitWeight: "lightweight" },
  })).status, 200);

  const initialView = SpaceActivityViewSchema.parse(
    (await apiJson<SpaceActivityView>(daemon.url, "/api/spaces/spc_handoff/activity?afterCursor=0&limit=50", { token: OWNER_TOK })).json,
  );
  assert.equal(initialView.items.filter((i) => i.action.startsWith("file.external_")).length, 0);

  // 2. Internal Silan writes via PlainFolderPort (/files/write) and S2 co-edit batch commit + undo MUST deduplicate cleanly (0 false external events!).
  clock.advance(500);
  const internalWrite = await apiJson<{ effectId: string; state: string }>(daemon.url, "/api/spaces/spc_handoff/files/write", {
    method: "POST",
    token: OWNER_TOK,
    body: { path: "managed.md", content: "# Managed by Silan v1\n", confirm: true },
  });
  assert.equal(internalWrite.status, 200);
  assert.equal(internalWrite.json.state, "Confirmed");

  const draftV1Sha = crypto.createHash("sha256").update("# Initial Draft v1\n", "utf8").digest("hex");
  const stagedBatch = await apiJson<{ batchId: string; fiberId: string }>(daemon.url, "/api/spaces/spc_handoff/s2/batches", {
    method: "POST",
    token: OWNER_TOK,
    body: {
      summary: "Silan 内部批次更新 draft.md",
      files: [{ path: "draft.md", newContent: "# Silan Batch v2\n", expectedPreState: { existed: true, sha256: draftV1Sha }, createParents: true }],
      notes: [],
      forceAsk: true,
    },
  });
  assert.equal(stagedBatch.status, 202);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_handoff/s2/fibers/${stagedBatch.json.fiberId}/resume`, {
    method: "POST",
    token: OWNER_TOK,
    body: { approved: true },
  })).status, 200);

  const afterInternalView = SpaceActivityViewSchema.parse(
    (await apiJson<SpaceActivityView>(daemon.url, "/api/spaces/spc_handoff/activity?afterCursor=0&limit=50", { token: OWNER_TOK })).json,
  );
  assert.equal(
    afterInternalView.items.filter((i) => i.action.startsWith("file.external_")).length,
    0,
    "Internal PlainFolderPort and S2 batch file writes must NEVER produce duplicate external disk entries",
  );
  const cursorBeforeExternalEdits = afterInternalView.cursor.nextCursor;

  // Advance main conversation watermark past internal writes first.
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST",
    token: OWNER_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_ext_main", prompt: "已知悉内部改动", explicitWeight: "lightweight" },
  })).status, 200);

  // 3. External editor (VS Code / Obsidian / Finder) directly creates, modifies, and writes ignored/secret paths on disk!
  const EXT_FILE_BODY_SENTINEL = "EXTERNAL_EDITOR_BODY_DO_NOT_LEAK_901";
  const SECRET_FILENAME_TOKEN = "sk-proj-filenameSecretToken9876543210abcdef";
  fs.mkdirSync(path.join(mountDir, "notes"), { recursive: true });
  fs.writeFileSync(path.join(mountDir, "notes", "obsidian-edit.md"), `# Obsidian Note\n${EXT_FILE_BODY_SENTINEL}\n`, "utf8");
  // Externally modify managed.md AND externally revert draft.md back to Initial Draft v1 (must STILL detect revert against latest Ring-0 post_hash!).
  fs.writeFileSync(path.join(mountDir, "managed.md"), `# Managed externally edited\n${EXT_FILE_BODY_SENTINEL}\n`, "utf8");
  fs.writeFileSync(path.join(mountDir, "draft.md"), "# Initial Draft v1\n", "utf8");

  // Ignored/sensitive paths that MUST be skipped by PathGuard + dotfile/key exclusions + OutboundLeakFirewall:
  fs.mkdirSync(path.join(mountDir, ".git"), { recursive: true });
  fs.writeFileSync(path.join(mountDir, ".git", "config"), "[core]\n", "utf8");
  fs.mkdirSync(path.join(mountDir, "node_modules", "pkg"), { recursive: true });
  fs.writeFileSync(path.join(mountDir, "node_modules", "pkg", "index.js"), "module.exports = 1;\n", "utf8");
  fs.writeFileSync(path.join(mountDir, ".env"), "API_KEY=topsecret\n", "utf8");
  fs.writeFileSync(path.join(mountDir, "deploy.key"), "PRIVATE_KEY_MATERIAL\n", "utf8");
  fs.mkdirSync(path.join(mountDir, "deep"), { recursive: true });
  fs.writeFileSync(path.join(mountDir, "deep", `${SECRET_FILENAME_TOKEN}.md`), "secret filename\n", "utf8");

  // Verify OutboundLeakFirewall blocks secret-bearing filenames on reconcileExternalMountedFileChanges BEFORE unlinking it for turn snapshot:
  const preTurnSecretCheck = await apiJson<SpaceActivityView>(
    daemon.url,
    `/api/spaces/spc_handoff/activity?afterCursor=${cursorBeforeExternalEdits}&limit=50`,
    { token: WIN2_HUMAN_TOK },
  );
  assert.equal(preTurnSecretCheck.status, 200);
  assert.equal(preTurnSecretCheck.raw.includes(SECRET_FILENAME_TOKEN), false, "OutboundLeakFirewall must skip secret-bearing filenames");
  fs.unlinkSync(path.join(mountDir, "deep", `${SECRET_FILENAME_TOKEN}.md`));

  // 4. Main conversation says ONLY "接着做" -> [Space Handoff] immediately catches external create + external modify + external revert!
  const idxExtCatchup = capturedContexts.length;
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST",
    token: OWNER_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_ext_main", prompt: "接着做", explicitWeight: "lightweight" },
  })).status, 200);
  const extHandoffPrompt = extractLastUserText(capturedContexts[idxExtCatchup]!);
  const extHandoffWire = serializeContext(capturedContexts[idxExtCatchup]!);
  const handoffStart = extHandoffPrompt.indexOf(HANDOFF_HEADER);
  assert.ok(handoffStart >= 0, "Main conversation '接着做' must inject Space Handoff for external disk edits");
  const handoffSectionOnly = extHandoffPrompt.slice(handoffStart);
  assert.ok(handoffSectionOnly.includes("file.external_created") && handoffSectionOnly.includes("notes/obsidian-edit.md"));
  assert.ok(handoffSectionOnly.includes("file.external_modified") && handoffSectionOnly.includes("managed.md"));
  assert.ok(handoffSectionOnly.includes("file.external_modified") && handoffSectionOnly.includes("draft.md"));
  assert.ok(handoffSectionOnly.includes("actor=unknown"));
  assert.equal(extHandoffWire.includes(EXT_FILE_BODY_SENTINEL), false, "Full wire context must NEVER leak file body");
  assert.equal(extHandoffWire.includes(SECRET_FILENAME_TOKEN), false, "Full wire context must NEVER leak secret filename");
  for (const forbidden of [EXT_FILE_BODY_SENTINEL, SECRET_FILENAME_TOKEN, ".env", "deploy.key", "node_modules", ".git"]) {
    assert.equal(handoffSectionOnly.includes(forbidden), false, `External FS handoff block must NEVER include '${forbidden}'`);
  }

  // HTTP GET /api/spaces/:id/activity AND S2 doc_catalog(includeActivity: true) both see the exact same external disk entries!
  const httpExtRes = await apiJson<SpaceActivityView>(
    daemon.url,
    `/api/spaces/spc_handoff/activity?afterCursor=${cursorBeforeExternalEdits}&limit=50`,
    { token: WIN2_HUMAN_TOK },
  );
  assert.equal(httpExtRes.status, 200);
  const httpExtView = SpaceActivityViewSchema.parse(httpExtRes.json);
  const extCreated = httpExtView.items.find((i) => i.action === "file.external_created" && i.target.id === "notes/obsidian-edit.md");
  const extModified = httpExtView.items.find((i) => i.action === "file.external_modified" && i.target.id === "managed.md");
  assert.ok(extCreated && extCreated.target.label?.includes("external disk created"));
  assert.deepEqual(extCreated.actor, { kind: "unknown", actorId: null, botId: null, initiatedByActorId: null, certainty: "unknown" });
  assert.ok(extModified && extModified.target.label?.includes("external disk modified"));
  assert.deepEqual(extModified.actor, { kind: "unknown", actorId: null, botId: null, initiatedByActorId: null, certainty: "unknown" });
  for (const forbidden of [EXT_FILE_BODY_SENTINEL, SECRET_FILENAME_TOKEN, ".env", "deploy.key", "node_modules", ".git"]) {
    assert.equal(httpExtRes.raw.includes(forbidden), false, `HTTP activity must NEVER leak '${forbidden}'`);
  }

  let s2DocCatalogExtJson = "";
  let stepIdx = 0;
  turnHandler = (ctx) => {
    stepIdx += 1;
    if (stepIdx === 1) {
      return fauxAssistantMessage(
        [fauxToolCall("doc_catalog", { subdir: "notes", includeNotes: false, includeConnectors: false, includeActivity: true, activityAfterCursor: cursorBeforeExternalEdits, activityLimit: 15 }, { id: "tc_ext_cat" })],
        { stopReason: "toolUse" },
      );
    }
    s2DocCatalogExtJson = JSON.stringify(ctx.messages.filter((m) => m.role === "toolResult"));
    return fauxAssistantMessage([fauxText("已通过 doc_catalog 查看外部磁盘变更。")]);
  };
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST",
    token: WIN2_HUMAN_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_win2_ext_cat", prompt: "用工具查空间外部改稿活动", explicitWeight: "heavyweight" },
  })).status, 200);
  assert.ok(s2DocCatalogExtJson.includes("file.external_created") && s2DocCatalogExtJson.includes("notes/obsidian-edit.md"));
  assert.ok(s2DocCatalogExtJson.includes("passive_view"));

  // 5. External file deletion in Finder/shell -> surfaced as file.external_deleted, superseding prior file.external_created!
  turnHandler = () => fauxAssistantMessage([fauxText("已收到删除变更。")]);
  fs.unlinkSync(path.join(mountDir, "notes", "obsidian-edit.md"));
  const idxExtDelete = capturedContexts.length;
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST",
    token: OWNER_TOK,
    body: { spaceId: "spc_handoff", conversationId: "conv_ext_main", prompt: "接着做", explicitWeight: "lightweight" },
  })).status, 200);
  const delPrompt = extractLastUserText(capturedContexts[idxExtDelete]!);
  assert.ok(delPrompt.includes("file.external_deleted") && delPrompt.includes("notes/obsidian-edit.md") && delPrompt.includes("outcome=deleted"));

  const postDelView = SpaceActivityViewSchema.parse(
    (await apiJson<SpaceActivityView>(daemon.url, `/api/spaces/spc_handoff/activity?afterCursor=${cursorBeforeExternalEdits}&limit=50`, { token: OWNER_TOK })).json,
  );
  assert.equal(postDelView.items.find((i) => i.action === "file.external_created" && i.target.id === "notes/obsidian-edit.md")?.target.superseded, true);
  const delItem = postDelView.items.find((i) => i.action === "file.external_deleted" && i.target.id === "notes/obsidian-edit.md");
  assert.equal(delItem?.outcome, "deleted");
  assert.equal(delItem?.actor.kind, "unknown");

  // Encryption & Forget destruction check: mounted FS fingerprint snapshot exists before shred and is wiped on shred!
  const spaceCmp = daemon.store.getSpace("spc_handoff")!.compartmentId;
  assert.ok(
    daemon.envelopeStore.loadCompartmentArtifact(spaceCmp, "sessions", MOUNTED_FS_SNAPSHOT_ARTIFACT_ID),
    "Encrypted mounted FS fingerprint snapshot must exist in space compartment before shred",
  );
  assert.equal((await apiJson(daemon.url, `/api/compartments/${spaceCmp}/shred`, { method: "POST", token: OWNER_TOK })).status, 200);
  assert.equal(
    daemon.envelopeStore.loadCompartmentArtifact(spaceCmp, "sessions", MOUNTED_FS_SNAPSHOT_ARTIFACT_ID),
    null,
    "Space crypto-shred must destroy the mounted FS fingerprint snapshot artifact",
  );

  // 6. Minor-4: Per-DaemonStore WeakMap isolation for pendingResumeHandoffs when two live daemons share identical (spaceId, turnId).
  const dirA = path.join(rootDir, "iso-a");
  const dirB = path.join(rootDir, "iso-b");
  const daemonA = await createDaemon({ dataDir: dirA, port: 0, clock, disableExternalHarnesses: true, watchS2Assets: false, authenticator: makeAuth });
  const daemonB = await createDaemon({ dataDir: dirB, port: 0, clock, disableExternalHarnesses: true, watchS2Assets: false, authenticator: makeAuth });
  try {
    assert.equal((await apiJson(daemonA.url, "/api/spaces", { method: "POST", token: OWNER_TOK, body: { id: "spc_handoff", name: "Iso A" } })).status, 201);
    assert.equal((await apiJson(daemonB.url, "/api/spaces", { method: "POST", token: OWNER_TOK, body: { id: "spc_handoff", name: "Iso B" } })).status, 201);
    assert.equal((await apiJson(daemonA.url, "/api/spaces/spc_handoff/notes", { method: "POST", token: OWNER_TOK, body: { title: "Note A", markdown: "A" } })).status, 201);
    assert.equal((await apiJson(daemonB.url, "/api/spaces/spc_handoff/notes", { method: "POST", token: OWNER_TOK, body: { title: "Note B", markdown: "B" } })).status, 201);

    const spaceA = daemonA.store.getSpace("spc_handoff")!;
    const spaceB = daemonB.store.getSpace("spc_handoff")!;
    const ownerAuth: DaemonAuthContext = { ok: true, principal: "lev", isHuman: true };

    prepareSpaceActivityHandoff({
      deps: { ...daemonA, dataDir: dirA, nowMs: () => clock.wallNowMs() },
      auth: ownerAuth,
      space: spaceA,
      conversationId: "conv_iso",
      pendingTurnKey: "turn_collision_same",
    });
    prepareSpaceActivityHandoff({
      deps: { ...daemonB, dataDir: dirB, nowMs: () => clock.wallNowMs() },
      auth: ownerAuth,
      space: spaceB,
      conversationId: "conv_iso",
      pendingTurnKey: "turn_collision_same",
    });

    // Discarding on daemonA.store MUST NOT discard daemonB.store's staged entry, and ambiguous 2-arg call without store must not cross-commit!
    const cursorArtIso = handoffCursorArtifactId("spc_handoff", "human:lev", "conv_iso");
    discardPendingSpaceActivityHandoff("spc_handoff", "turn_collision_same", daemonA.store);
    commitPendingSpaceActivityHandoff("spc_handoff", "turn_collision_same", daemonA.store);
    assert.equal(daemonA.envelopeStore.loadCompartmentArtifact(spaceA.compartmentId, "sessions", cursorArtIso), null);
    assert.equal(daemonB.envelopeStore.loadCompartmentArtifact(spaceB.compartmentId, "sessions", cursorArtIso), null);

    commitPendingSpaceActivityHandoff("spc_handoff", "turn_collision_same", daemonB.store);
    assert.equal(daemonA.envelopeStore.loadCompartmentArtifact(spaceA.compartmentId, "sessions", cursorArtIso), null, "Daemon A must stay uncommitted");
    assert.ok(daemonB.envelopeStore.loadCompartmentArtifact(spaceB.compartmentId, "sessions", cursorArtIso), "Daemon B must commit cleanly via its own WeakMap bucket");
  } finally {
    await daemonA.close().catch(() => {});
    await daemonB.close().catch(() => {});
  }
});
