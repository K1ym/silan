import assert from "node:assert/strict";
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
  getCurrentTools,
  validateToolArguments,
  type Api,
  type Model,
  type ToolCall,
} from "@earendil-works/pi-ai";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { createMinimalDisclosureSubtaskBackend } from "../apps/daemon/src/runtime/collaboration-baseline.ts";
import { selectStandaloneTurnTools } from "../apps/daemon/src/runtime/executor-turn-bridge.ts";
import { createS2ToolBackend, mintSpaceS2Cap } from "../apps/daemon/src/s2/tool-backend.ts";
import {
  SpaceActivityViewSchema,
  type SpaceActivityView,
} from "../apps/daemon/src/services/space-activity.ts";
import { validateS2ToolArgs, type S2ToolInvocationContext } from "../packages/cognition/src/index.ts";
import {
  PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
  PERSONAL_KNOWLEDGE_SPACE_ID,
  WORKSPACE_GRANT_EFFECT_CLASS,
  WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
  WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
} from "../packages/contracts/src/index.ts";
import type { CapToken, ClockSource } from "../packages/kernel/src/index.ts";
import { buildTranscriptPiContext } from "../packages/ports/src/model/index.ts";

const T0 = 1_765_000_000_000;

const DUMMY_WIRE_MODEL: Model<Api> = {
  id: "wire-check",
  name: "wire-check",
  api: "openai-responses",
  provider: "openai",
  baseUrl: "https://example.invalid/v1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 64_000,
  maxTokens: 4096,
};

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

function makeToolCtx(cap: CapToken): S2ToolInvocationContext {
  return { signal: new AbortController().signal, stepIndex: 1, callId: "tc_space_activity", cap };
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

test("SPACE-ACTIVITY-CONTRACT: doc_catalog real wire schema exposes discoverable opt-in activity parameters", () => {
  for (const turnWeight of ["lightweight", "heavyweight"] as const) {
    const sel = selectStandaloneTurnTools({
      executedHarness: "s2",
      turnWeight,
      spaceId: "spc_winter",
      isHuman: true,
      enableExplicitDirectoryGrants: false,
    });
    const ctx = buildTranscriptPiContext({
      model: DUMMY_WIRE_MODEL,
      promptSlots: { systemPrompt: "", staticSystemSections: { preamble: "Silan wire test" } },
      userText: "Check space activity",
      toolSelection: sel.toolSelection,
      nowMs: T0,
    });
    const wireCatalog = getCurrentTools(ctx.messages).find((t) => t.name === "doc_catalog");
    assert.ok(wireCatalog, `Expected doc_catalog on ${turnWeight} wire`);
    const validOptIn = { includeActivity: true, activityAfterCursor: 12, activityLimit: 8, includeAnnotations: true };
    assert.doesNotThrow(() =>
      validateToolArguments(wireCatalog, { type: "toolCall", id: "c_ok", name: "doc_catalog", arguments: validOptIn }),
    );
    assert.equal(validateS2ToolArgs("doc_catalog", validOptIn).ok, true);
    const badCases: ToolCall["arguments"][] = [
      { includeActivity: true, activityAfterCursor: -1 },
      { includeActivity: true, activityLimit: 99 },
      { includeActivity: true, unknownField: true },
    ];
    for (const bad of badCases) {
      assert.throws(() =>
        validateToolArguments(wireCatalog, { type: "toolCall", id: "c_bad", name: "doc_catalog", arguments: bad }),
      );
      assert.equal(validateS2ToolArgs("doc_catalog", bad).ok, false);
    }
  }
});

test("SPACE-ACTIVITY-JOURNEY: Real daemon multi-window cursors, tail-bounded >10k cross-space stream, opt-in S2 doc_catalog, and live permission changes", async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-space-activity-"));
  const dataDir = path.join(rootDir, "daemon-data");
  const mountWinter = path.join(rootDir, "host_secret_winter_parent", "winter-docs");
  const mountSecret = path.join(rootDir, "host_secret_other_parent", "secret-docs");
  fs.mkdirSync(mountWinter, { recursive: true });
  fs.mkdirSync(mountSecret, { recursive: true });

  const FILE_BODY_SENTINEL = "MOUNTED_FILE_BODY_SENTINEL_DO_NOT_LEAK_111";
  fs.writeFileSync(path.join(mountWinter, "draft.md"), `# Winter Cover Draft\n\n${FILE_BODY_SENTINEL}\n`, "utf8");
  fs.writeFileSync(path.join(mountSecret, "private.md"), "OTHER_SPACE_FILE_BODY_999\n", "utf8");

  const faux = fauxProvider({ api: "openai-responses", provider: "faux-activity" });
  const models = createModels();
  models.setProvider(faux.provider);
  const clock = makeMutableClock();

  const OWNER_TOK = "tok_human_owner_lev_activity";
  const WIN2_HUMAN_TOK = "tok_human_win2_winter_activity";
  const BOT_REV_TOK = "tok_bot_reviewer_winter_activity";
  const OTHER_SPACE_TOK = "tok_human_secret_space_activity";
  const AGENT_UNBOUND_TOK = "tok_agent_unbound_activity";

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    clock,
    models,
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
    authorizationMode: "explicit_default_b",
    enableDetachedRuns: true,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    authenticator: (ctx) => {
      if (ctx.authorization === `Bearer ${OWNER_TOK}`) return { ok: true, principal: "lev", isHuman: true };
      if (ctx.authorization === `Bearer ${WIN2_HUMAN_TOK}`) {
        return { ok: true, principal: "editor-win2", isHuman: true, spaceId: "spc_winter" };
      }
      if (ctx.authorization === `Bearer ${BOT_REV_TOK}`) {
        return { ok: true, principal: "bot:bot_reviewer", isHuman: false, spaceId: "spc_winter" };
      }
      if (ctx.authorization === `Bearer ${OTHER_SPACE_TOK}`) {
        return { ok: true, principal: "other-user", isHuman: true, spaceId: "spc_secret" };
      }
      if (ctx.authorization === `Bearer ${AGENT_UNBOUND_TOK}`) {
        return { ok: true, principal: "agent-unbound", isHuman: false };
      }
      return { ok: false };
    },
  });
  t.after(async () => {
    await daemon.close().catch(() => {});
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  // 1. Setup spaces, bots, secret, isolated run, cross-space & cross-compartment fixtures.
  assert.equal((await apiJson(daemon.url, "/api/spaces", { method: "POST", token: OWNER_TOK, body: { id: "spc_winter", name: "Winter Issue", mountedFolders: [mountWinter] } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/spaces", { method: "POST", token: OWNER_TOK, body: { id: "spc_secret", name: "Secret Project", mountedFolders: [mountSecret] } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/bots", { method: "POST", token: OWNER_TOK, body: { id: "bot_reviewer", name: "Source Reviewer", personaPrompt: "Verify citations" } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/bots", { method: "POST", token: OWNER_TOK, body: { id: "bot_private", name: "Private Confidant", personaPrompt: "Keep private", disclosurePolicy: { shareWithBrain: false, shareOwnPrivateInSpaces: false } } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_winter/bots", { method: "POST", token: OWNER_TOK, body: { botId: "bot_reviewer", status: "active" } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_winter/bots", { method: "POST", token: OWNER_TOK, body: { botId: "bot_private", status: "active" } })).status, 201);

  const VAULT_SECRET = "sk-proj-winterSecretApiKey9876543210abcdef";
  assert.equal((await apiJson(daemon.url, "/api/secrets", { method: "POST", token: OWNER_TOK, body: { name: "WINTER_PRINT_API", spaceId: "spc_winter", kind: "api_key", value: VAULT_SECRET } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_secret/notes", { method: "POST", token: OWNER_TOK, body: { title: "CROSS_SPACE_SECRET_TITLE_XYZ", markdown: "CROSS_SPACE_BODY_999" } })).status, 201);

  const winterCmp = daemon.store.getSpace("spc_winter")!.compartmentId;
  const personalMounted = daemon.noteStore.createNote({
    spaceId: PERSONAL_KNOWLEDGE_SPACE_ID,
    compartmentId: PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
    title: "CROSS_COMPARTMENT_PERSONAL_TITLE_888",
    ownershipMode: "personal_mountable",
    author: "user",
    actorId: "human:lev",
    markdown: "PERSONAL_BODY_SECRET_888",
    nowMs: clock.wallNowMs(),
  });
  daemon.noteStore.mountNote(personalMounted.id, [{ spaceId: "spc_winter", spaceCompartmentId: winterCmp }], "human:lev", clock.wallNowMs());

  assert.equal((await apiJson(daemon.url, "/api/isolated-runs", {
    method: "POST", token: OWNER_TOK,
    body: { spaceId: "spc_winter", subjectLabel: "ISOLATED_CLEANROOM_TITLE_777", instruction: "ISOLATED_CLEANROOM_PROMPT_777", artifacts: [{ label: "draft", content: "ISOLATED_CONTENT_777" }] },
  })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/memory", {
    method: "POST", token: OWNER_TOK,
    body: { scope: "botInSpace", spaceId: "spc_winter", botId: "bot_private", title: "PRIVATE_BOT_NOTE_TITLE_666", content: "PRIVATE_BOT_CONTENT_666", evidenceQuote: "PRIVATE_BOT_QUOTE_666" },
  })).status, 201);

  // 2. Window 1 real persistent actions across notes, margin notes, canvas, decisions, memory, Ring-0 effect, and S2 staged batch.
  clock.advance(1000);
  const NOTE_BODY_SENTINEL = "NOTE_BODY_SENTINEL_DO_NOT_LEAK_222";
  const noteRes = await apiJson<{ note: { id: string; blocks: Array<{ id: string }> } }>(daemon.url, "/api/spaces/spc_winter/notes", {
    method: "POST", token: OWNER_TOK,
    body: { title: "冬季刊核对说明", blocks: [{ kind: "paragraph", content: `周五打样检查：${NOTE_BODY_SENTINEL}`, sourceRef: "file:draft.md" }] },
  });
  assert.equal(noteRes.status, 201);
  const noteId = noteRes.json.note.id;
  const userBlockId = noteRes.json.note.blocks[0]!.id;

  clock.advance(1000);
  const marginTrigger = await apiJson<{ marginNote: { id: string } }>(daemon.url, "/api/spaces/spc_winter/margin-notes/trigger", {
    method: "POST", token: OWNER_TOK,
    body: { noteId, blockId: userBlockId, trigger: "folder_new_material", triggerSummary: "印厂延迟 3 天", triggerText: "周五打样检查：哑光纸延迟 3 天到达" },
  });
  assert.equal(marginTrigger.status, 201);
  const marginNoteId = marginTrigger.json.marginNote.id;
  assert.equal((await apiJson(daemon.url, `/api/margin-notes/${marginNoteId}/accept`, { method: "POST", token: OWNER_TOK })).status, 200);

  clock.advance(1000);
  const CANVAS_BODY_SENTINEL = "CANVAS_BODY_SENTINEL_DO_NOT_LEAK_333";
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_winter/canvases", {
    method: "POST", token: OWNER_TOK,
    body: {
      title: "封面排版画布", kind: "evidence_board",
      nodes: [
        { id: "cn_file", type: "file", file: "draft.md", x: 0, y: 0, width: 240, height: 140 },
        { id: "cn_ann", type: "text", text: CANVAS_BODY_SENTINEL, x: 280, y: 0, width: 260, height: 140, silan: { refNoteId: noteId, sourceRef: "file:draft.md" } },
      ],
      edges: [{ id: "ce_1", fromNode: "cn_file", toNode: "cn_ann", label: "annotates" }],
    },
  })).status, 201);

  clock.advance(1000);
  const mandateRes = await apiJson<{ mandate: { id: string } }>(daemon.url, "/api/mandates", {
    method: "POST", token: OWNER_TOK,
    body: { spaceId: "spc_winter", title: "今天只校对不发稿", statement: "仅做引文与版式核对，不对外发送给印厂", constraints: ["no_external_send"] },
  });
  assert.equal(mandateRes.status, 201);
  const mandateId = mandateRes.json.mandate.id;
  const delibRes = await apiJson<{ deliberation: { id: string } }>(daemon.url, "/api/deliberations", {
    method: "POST", token: OWNER_TOK,
    body: { spaceId: "spc_winter", mandateId, question: "冬季刊封面纸张选择", chosenOption: "哑光纸", rationale: "上一期在灯下反光", flipConditions: [{ id: "fc_delay", condition: "哑光纸延误超过两天" }] },
  });
  assert.equal(delibRes.status, 201);
  const delibId = delibRes.json.deliberation.id;
  assert.equal((await apiJson(daemon.url, "/api/commitments", {
    method: "POST", token: OWNER_TOK,
    body: { spaceId: "spc_winter", title: "确认周一打样时间", sourceRef: `note:${noteId}` },
  })).status, 201);
  const memRes = await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
    method: "POST", token: OWNER_TOK,
    body: { scope: "space", spaceId: "spc_winter", title: "封面选纸依据", content: "上一期在灯下反光，因此选哑光纸", evidenceQuote: "上一期在灯下反光", sourceRef: "file:draft.md", provenance: "stated" },
  });
  assert.equal(memRes.status, 201);
  const memId = memRes.json.entry.id;

  // Ring-0 write prepared and ONLY authorized (never dispatched) -> must surface as `approved_unverified`, never `committed`.
  clock.advance(1000);
  const writePrep = await apiJson<{ effectId: string; state: string }>(daemon.url, "/api/spaces/spc_winter/files/write", {
    method: "POST", token: OWNER_TOK,
    body: { path: "draft.md", content: "# Draft v2\nPending dispatch\n", requireApproval: true },
  });
  assert.equal(writePrep.status, 200);
  assert.equal(writePrep.json.state, "Prepared");
  const authorizedOnlyEffectId = writePrep.json.effectId;
  assert.equal((await apiJson(daemon.url, `/api/effects/${authorizedOnlyEffectId}/authorize`, { method: "POST", token: OWNER_TOK })).status, 200);

  // Staged S2 co-edit batch -> suspended awaiting confirmation.
  clock.advance(1000);
  const stagedBatch = await apiJson<{ status: string; fiberId: string }>(daemon.url, "/api/spaces/spc_winter/s2/batches", {
    method: "POST", token: OWNER_TOK,
    body: { summary: "补充冬季刊核对段落", notes: [{ noteId, baseRevision: 1, operations: [{ op: "insert", kind: "paragraph", content: "助手待审建议段落" }] }], forceAsk: true },
  });
  assert.equal(stagedBatch.status, 202);
  assert.equal(stagedBatch.json.status, "suspended");
  const suspendedFiberId = stagedBatch.json.fiberId;

  // 3. Independent cursor pagination (Window 1), compat GET /api/spaces/:id?includeActivity=true (Window 2), and Bot Window 3.
  const win1AllItems: SpaceActivityView["items"] = [];
  let win1Cursor = 0;
  for (let page = 0; page < 15; page++) {
    const res = await apiJson<SpaceActivityView>(daemon.url, `/api/spaces/spc_winter/activity?afterCursor=${win1Cursor}&limit=4`, { token: OWNER_TOK });
    assert.equal(res.status, 200);
    const parsed = SpaceActivityViewSchema.parse(res.json);
    for (const item of parsed.items) {
      assert.ok((item.cursor ?? 0) > win1Cursor, "Cursor must strictly increase across pages");
      win1AllItems.push(item);
    }
    win1Cursor = parsed.cursor.nextCursor;
    if (!parsed.cursor.hasMore) break;
  }
  assert.equal(new Set(win1AllItems.map((i) => i.entryId)).size, win1AllItems.length, "Zero duplicates across paginated reads");

  const win2FullRes = await apiJson<SpaceActivityView>(daemon.url, "/api/spaces/spc_winter/activity?afterCursor=0&limit=100", { token: WIN2_HUMAN_TOK });
  assert.equal(win2FullRes.status, 200);
  const win2View = SpaceActivityViewSchema.parse(win2FullRes.json);
  const win2Compat = await apiJson<{ space: { id: string }; activity: SpaceActivityView }>(daemon.url, "/api/spaces/spc_winter?includeActivity=true&afterCursor=0&limit=100", { token: WIN2_HUMAN_TOK });
  assert.equal(win2Compat.status, 200);
  SpaceActivityViewSchema.parse(win2Compat.json.activity);
  const plainSpace = await apiJson<Record<string, unknown>>(daemon.url, "/api/spaces/spc_winter", { token: WIN2_HUMAN_TOK });
  assert.equal(plainSpace.status, 200);
  assert.equal("activity" in plainSpace.json, false);

  // Semantics, non-preference guard, honest actors, linked annotations, and non-fabricated outcomes.
  assert.equal(win2View.semantics.treatsActionsAsLongTermPreferences, false);
  assert.deepEqual(win2View.unobservedActionKinds, ["passive_view"]);
  assert.deepEqual(win2View.semantics.unobservedActionKinds, ["passive_view"]);
  assert.ok(win2View.items.every((i) => i.evidence.notLongTermPreference === true && i.evidence.evidenceRole === "episodic_operation_trace"));

  const noteCreate = win2View.items.find((i) => i.action === "note.created" && i.target.id === noteId);
  assert.equal(noteCreate?.actor.kind, "human");
  assert.equal(noteCreate?.actor.actorId, "human:lev");
  assert.equal(noteCreate?.actor.certainty, "verified");
  assert.ok(noteCreate?.linkedAnnotations.some((a) => a.kind === "margin_note" && a.id === marginNoteId));
  assert.ok(noteCreate?.linkedAnnotations.some((a) => a.kind === "canvas_ref"));
  assert.ok(noteCreate?.linkedAnnotations.some((a) => a.kind === "commitment_ref"));

  assert.equal(win2View.items.find((i) => i.action === "margin_note.created" && i.target.id === marginNoteId)?.actor.kind, "assistant");
  const marginUpdated = win2View.items.find((i) => i.action === "margin_note.updated" && i.target.id === marginNoteId);
  assert.equal(marginUpdated?.actor.kind, "human");
  assert.equal(marginUpdated?.actor.actorId, "human:lev");
  assert.equal(marginUpdated?.actor.certainty, "verified");
  const commitmentCreated = win2View.items.find((i) => i.action === "commitment.created");
  assert.equal(commitmentCreated?.actor.kind, "human");
  assert.equal(commitmentCreated?.actor.actorId, "human:lev");
  assert.equal(commitmentCreated?.actor.certainty, "verified");

  const authEff = win2View.items.find((i) => i.action === "effect.authorized" && i.target.id === authorizedOnlyEffectId);
  assert.equal(authEff?.outcome, "approved_unverified");
  assert.equal(authEff?.actor.kind, "human");
  assert.equal(authEff?.actor.actorId, "human:lev");
  assert.equal(authEff?.target.label, "draft.md");
  assert.ok(authEff?.linkedAnnotations.some((a) => a.kind === "note_block_ref" && a.actorId === "human:lev"));
  assert.ok(authEff?.linkedAnnotations.some((a) => a.kind === "memory_ref" && a.id === memId));
  assert.ok(win2View.currentProgress.unverifiedEffects.some((e) => e.effectId === authorizedOnlyEffectId && e.outcome === "approved_unverified"));

  assert.equal(win2View.items.find((i) => i.action === "s2.fiber_suspended" && i.target.id === suspendedFiberId)?.outcome, "pending_approval");
  assert.ok(win2View.currentProgress.pendingApprovals.some((p) => p.id === suspendedFiberId));

  const canvasSum = win2View.currentProgress.activeCanvases.find((c) => c.title === "封面排版画布");
  assert.equal(canvasSum?.actorKind, "human");
  assert.equal(canvasSum?.actorId, "human:lev");

  const forbiddenLeaks = [
    FILE_BODY_SENTINEL, NOTE_BODY_SENTINEL, CANVAS_BODY_SENTINEL, VAULT_SECRET,
    mountWinter, mountSecret, "host_secret_winter_parent",
    "CROSS_SPACE_SECRET_TITLE_XYZ", "CROSS_COMPARTMENT_PERSONAL_TITLE_888",
    "ISOLATED_CLEANROOM_TITLE_777", "ISOLATED_CLEANROOM_PROMPT_777", "ISOLATED_CONTENT_777",
  ];
  for (const leak of forbiddenLeaks) assert.equal(win2FullRes.raw.includes(leak), false, `Must never leak '${leak}'`);

  // Bot Window 3 sees space activity + unverified Ring-0 effect, NEVER sibling private bot memory.
  const botWin3Res = await apiJson<SpaceActivityView>(daemon.url, "/api/spaces/spc_winter/activity?afterCursor=0&limit=100", { token: BOT_REV_TOK });
  assert.equal(botWin3Res.status, 200);
  const botWin3 = SpaceActivityViewSchema.parse(botWin3Res.json);
  assert.equal(botWin3.viewer.scope, "space_mounted_bot");
  assert.equal(botWin3Res.raw.includes("PRIVATE_BOT_NOTE_TITLE_666"), false);
  assert.ok(botWin3.currentProgress.unverifiedEffects.some((e) => e.effectId === authorizedOnlyEffectId));
  const win2CursorBeforeEdit = win2View.cursor.nextCursor;
  const botCursorBeforeEdit = botWin3.cursor.nextCursor;

  // 4. Real S2 turns via wire `doc_catalog` contract:
  //    (a) Default `doc_catalog({})` MUST NOT attach activity, progress, or annotations.
  //    (b) Explicit `doc_catalog({ includeActivity: true })` attaches verified activity/progress with empty annotations.
  //    (c) Explicit `doc_catalog({ includeActivity: true, includeAnnotations: true })` attaches linked annotations too.
  let defaultCatalogResultJson = "";
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("doc_catalog", { includeNotes: false, includeConnectors: false }, { id: "tc_def" })], { stopReason: "toolUse" }),
    (ctx) => {
      defaultCatalogResultJson = JSON.stringify(ctx.messages.filter((m) => m.role === "toolResult"));
      return fauxAssistantMessage([fauxText("仅列出文件目录。")], { stopReason: "stop" });
    },
  ]);
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST", token: WIN2_HUMAN_TOK,
    body: { spaceId: "spc_winter", conversationId: "conv_win2_default", prompt: "只列一下空间文件", explicitWeight: "heavyweight" },
  })).status, 200);
  assert.equal(defaultCatalogResultJson.includes('"activity"'), false, "Default doc_catalog({}) must NOT attach activity");
  assert.equal(defaultCatalogResultJson.includes('"currentProgress"'), false, "Default doc_catalog({}) must NOT attach currentProgress");
  assert.equal(defaultCatalogResultJson.includes('"linkedAnnotations"'), false, "Default doc_catalog({}) must NOT attach annotations");

  let optInNoAnnJson = "";
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("doc_catalog", { includeNotes: false, includeConnectors: false, includeActivity: true, activityLimit: 15 }, { id: "tc_opt" })], { stopReason: "toolUse" }),
    (ctx) => {
      optInNoAnnJson = JSON.stringify(ctx.messages.filter((m) => m.role === "toolResult"));
      return fauxAssistantMessage([fauxText("已查看空间活动与未确认状态。")], { stopReason: "stop" });
    },
  ]);
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST", token: WIN2_HUMAN_TOK,
    body: { spaceId: "spc_winter", conversationId: "conv_win2_optin", prompt: "查看空间最近活动进展", explicitWeight: "heavyweight" },
  })).status, 200);
  assert.ok(optInNoAnnJson.includes("冬季刊核对说明"));
  assert.ok(optInNoAnnJson.includes("approved_unverified"));
  assert.ok(optInNoAnnJson.includes("pending_approval"));
  assert.ok(optInNoAnnJson.includes("封面排版画布"));
  assert.equal(optInNoAnnJson.includes("note_block_ref"), false, "includeActivity=true without includeAnnotations=true must not carry annotations");
  assert.equal(optInNoAnnJson.includes('"grants"'), false);

  let optInWithAnnJson = "";
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("doc_catalog", { includeNotes: false, includeConnectors: false, includeActivity: true, includeAnnotations: true, activityLimit: 10 }, { id: "tc_opt_ann" })], { stopReason: "toolUse" }),
    (ctx) => {
      optInWithAnnJson = JSON.stringify(ctx.messages.filter((m) => m.role === "toolResult"));
      return fauxAssistantMessage([fauxText("已核对空间活动及关联用户附注。")], { stopReason: "stop" });
    },
  ]);
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST", token: WIN2_HUMAN_TOK,
    body: { spaceId: "spc_winter", conversationId: "conv_win2_optin_ann", prompt: "查看空间活动与关联附注", explicitWeight: "heavyweight" },
  })).status, 200);
  assert.ok(optInWithAnnJson.includes("note_block_ref"), "Explicit includeAnnotations=true must surface user note block annotations");
  assert.ok(optInWithAnnJson.includes("memory_ref"), "Authorized S2 turn with includeAnnotations=true must surface space memory annotations");
  for (const leak of forbiddenLeaks) assert.equal(optInWithAnnJson.includes(leak), false, `S2 doc_catalog must never leak '${leak}'`);

  // 5. Window 1 edits note (rev 1 -> rev 2); independent incremental cursors + S2 bridge & minimal-disclosure subtask isolation.
  clock.advance(1000);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_winter/notes/${noteId}/edits`, {
    method: "POST", token: OWNER_TOK,
    body: { baseRevision: 1, operations: [{ op: "update", blockId: userBlockId, content: "周一打样检查（已手改）", sourceRef: "file:draft.md" }] },
  })).status, 200);

  const winterSpace = daemon.store.getSpace("spc_winter")!;
  const s2Deps = {
    ...daemon,
    dataDir,
    daemonHost: daemon.host,
    getDaemonPort: () => daemon.port,
    prestateBudgetBytes: 1024 * 1024,
    getRedactorForAuth: () => daemon.redactor,
    getRedactorForSpace: () => daemon.redactor,
    getLeakFirewallForAuth: () => daemon.leakFirewall,
    getLeakFirewallForSpace: () => daemon.leakFirewall,
    getScannerForSpace: () => daemon.scanner,
    nowMs: () => clock.wallNowMs(),
  } as unknown as Parameters<typeof createS2ToolBackend>[0]["deps"];
  const liveCap = mintSpaceS2Cap({
    deps: s2Deps,
    spaceId: winterSpace.id, compartmentId: winterSpace.compartmentId, subject: "brain", allowedRights: ["ReadPlain"], allowFileWrite: false,
  });
  const minimalBackend = createS2ToolBackend({
    deps: s2Deps,
    auth: { ok: true, principal: "editor-win2", isHuman: true, spaceId: "spc_winter" },
    space: winterSpace, actorId: "human:editor-win2", runId: null,
  });

  // Default call without includeActivity omits activity; explicit includeActivity+activityAfterCursor gets delta while failing closed on memory when memoryCtx omitted.
  assert.equal(((await minimalBackend.docCatalog({ maxEntries: 20, includeNotes: false, includeConnectors: false }, makeToolCtx(liveCap))) as { activity?: unknown }).activity, undefined);
  const directDelta = (await minimalBackend.docCatalog(
    { maxEntries: 20, includeNotes: false, includeConnectors: false, includeActivity: true, activityAfterCursor: win2CursorBeforeEdit, includeAnnotations: true },
    makeToolCtx(liveCap),
  )) as { activity?: SpaceActivityView };
  assert.ok(directDelta.activity?.items.some((i) => i.action === "note.updated" && i.target.observedVersion === "rev:2" && i.actor.actorId === "human:lev"));
  const minimalAll = (await minimalBackend.docCatalog(
    { maxEntries: 20, includeNotes: false, includeConnectors: false, includeActivity: true, activityAfterCursor: 0, activityLimit: 25, includeAnnotations: true },
    makeToolCtx(liveCap),
  )) as { activity?: SpaceActivityView };
  assert.equal(JSON.stringify(minimalAll.activity ?? {}).includes("封面选纸依据"), false, "Backend without memoryCtx must fail closed on memory items/annotations");

  // Minimal-disclosure subtask wrapper strips activity even if requested explicitly!
  const subtaskBackend = createMinimalDisclosureSubtaskBackend({
    baseBackend: minimalBackend,
    deps: s2Deps,
    space: winterSpace,
    allowWorkspaceRead: true,
  });
  const subtaskCatalog = (await subtaskBackend.docCatalog(
    { maxEntries: 20, includeNotes: false, includeConnectors: false, includeActivity: true, includeAnnotations: true },
    makeToolCtx(liveCap),
  )) as Record<string, unknown>;
  assert.equal("activity" in subtaskCatalog, false, "Minimal-disclosure subtask must never expose Space activity/annotations");

  // Attenuated ReadTelemetry-only CapToken & failing validateRunBasis must fail closed (omit activity).
  const telemetryOnlyCap: CapToken = {
    ...liveCap,
    allowedActions: [{ right: "ReadTelemetry", target: `space:${winterSpace.id}`, purpose: "*", worldScope: "real" }],
  };
  assert.equal(((await minimalBackend.docCatalog({ maxEntries: 10, includeNotes: false, includeConnectors: false, includeActivity: true }, makeToolCtx(telemetryOnlyCap))) as { activity?: unknown }).activity, undefined);
  const staleBasisBackend = createS2ToolBackend({
    deps: s2Deps,
    auth: { ok: true, principal: "editor-win2", isHuman: true, spaceId: "spc_winter" },
    space: winterSpace, actorId: "human:editor-win2", runId: null,
    validateRunBasis: () => ({ ok: false, reason: "AuthorityEpochChanged" }),
  });
  assert.equal(((await staleBasisBackend.docCatalog({ maxEntries: 10, includeNotes: false, includeConnectors: false, includeActivity: true }, makeToolCtx(liveCap))) as { activity?: unknown }).activity, undefined);

  // Window 2 & Bot Window 3 advance their own cursors independently; overwritten rev:1 actor becomes unknown.
  const win2DeltaRes = await apiJson<SpaceActivityView>(daemon.url, `/api/spaces/spc_winter/activity?afterCursor=${win2CursorBeforeEdit}`, { token: WIN2_HUMAN_TOK });
  const win2Delta = SpaceActivityViewSchema.parse(win2DeltaRes.json);
  const rev2Item = win2Delta.items.find((i) => i.action === "note.updated" && i.target.id === noteId);
  assert.equal(rev2Item?.target.observedVersion, "rev:2");
  assert.equal(rev2Item?.actor.actorId, "human:lev");
  assert.equal(win2DeltaRes.raw.includes("周一打样检查"), false);

  const win2Reconcile = SpaceActivityViewSchema.parse((await apiJson<SpaceActivityView>(daemon.url, "/api/spaces/spc_winter/activity?afterCursor=0&limit=100", { token: WIN2_HUMAN_TOK })).json);
  const supersededRev1 = win2Reconcile.items.find((i) => i.action === "note.created" && i.target.id === noteId);
  assert.equal(supersededRev1?.target.superseded, true);
  assert.equal(supersededRev1?.actor.kind, "human");
  assert.equal(supersededRev1?.actor.actorId, "human:lev");
  assert.equal(supersededRev1?.actor.certainty, "verified");

  const botDelta = SpaceActivityViewSchema.parse((await apiJson<SpaceActivityView>(daemon.url, `/api/spaces/spc_winter/activity?afterCursor=${botCursorBeforeEdit}`, { token: BOT_REV_TOK })).json);
  assert.ok(botDelta.items.some((i) => i.action === "note.updated" && i.target.id === noteId));

  // 5b. Long cross-space event stream (>10,500 real events in spc_secret): tail-bounded latest & forward queries MUST NOT miss newest spc_winter events!
  const cursorBeforeLongBurst = win2Delta.cursor.nextCursor;
  const db = daemon.store.getDatabase();
  const insertNoise = db.prepare(
    `INSERT INTO daemon_events (type, space_id, entity_id, authority_epoch, timestamp_ms, payload_json) VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const burstTs = clock.wallNowMs();
  const burstEpoch = daemon.kernel.getAuthorityEpoch();
  db.exec("BEGIN");
  try {
    for (let i = 0; i < 10_500; i += 1) {
      insertNoise.run("note.updated", "spc_secret", `noise_note_${i}`, burstEpoch, burstTs, '{"revision":1}');
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  clock.advance(1000);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_winter/notes/${noteId}/edits`, {
    method: "POST", token: OWNER_TOK,
    body: { baseRevision: 2, operations: [{ op: "update", blockId: userBlockId, content: "周二打样最终核对", sourceRef: "file:draft.md" }] },
  })).status, 200);

  const latestAfterBurst = SpaceActivityViewSchema.parse(
    (await apiJson<SpaceActivityView>(daemon.url, "/api/spaces/spc_winter/activity?window=latest&limit=5", { token: WIN2_HUMAN_TOK })).json,
  );
  const rev3Tail = latestAfterBurst.items.find((i) => i.action === "note.updated" && i.target.id === noteId && i.target.observedVersion === "rev:3");
  assert.ok(rev3Tail && (rev3Tail.cursor ?? 0) > 10_500, "Tail-bounded window=latest must surface newest spc_winter event past 10,500 cross-space rows");
  assert.equal(latestAfterBurst.cursor.truncatedOlder, true);
  assert.equal(latestAfterBurst.cursor.hasMore, false);
  assert.ok(latestAfterBurst.cursor.nextCursor >= (rev3Tail.cursor ?? 0));

  const forwardAfterBurst = SpaceActivityViewSchema.parse(
    (await apiJson<SpaceActivityView>(daemon.url, `/api/spaces/spc_winter/activity?afterCursor=${cursorBeforeLongBurst}&limit=10`, { token: WIN2_HUMAN_TOK })).json,
  );
  assert.ok(
    forwardAfterBurst.items.some((i) => i.action === "note.updated" && i.target.observedVersion === "rev:3" && (i.cursor ?? 0) > 10_500),
    "Space-scoped forward cursor query must skip >10,500 unrelated-space rows without missing rev:3",
  );
  assert.equal(JSON.stringify(forwardAfterBurst).includes("noise_note_"), false);

  const tailAfterBurstS2 = (await minimalBackend.docCatalog(
    { maxEntries: 10, includeNotes: false, includeConnectors: false, includeActivity: true, activityLimit: 5 },
    makeToolCtx(liveCap),
  )) as { activity?: SpaceActivityView };
  assert.ok(tailAfterBurstS2.activity?.items.some((i) => i.target.observedVersion === "rev:3"), "S2 opt-in docCatalog latest tail must also find rev:3 past 10,500 events");

  // Superseded rev:2 note.updated MUST retain its verified human:lev author even after rev:3 overwrote the same block,
  // while truly legacy pre-fix note.updated rows with no persisted actor metadata remain honestly 'unknown'.
  daemon.store.emitEvent({
    type: "note.updated",
    spaceId: "spc_winter",
    entityId: noteId,
    authorityEpoch: daemon.kernel.getAuthorityEpoch(),
    payload: { title: "冬季刊核对说明", revision: 2, blockCount: 1 },
  });
  const rev2SupersededCheck = SpaceActivityViewSchema.parse(
    (await apiJson<SpaceActivityView>(daemon.url, `/api/spaces/spc_winter/activity?afterCursor=${win2CursorBeforeEdit}&limit=10`, { token: WIN2_HUMAN_TOK })).json,
  );
  const rev2Updates = rev2SupersededCheck.items.filter(
    (i) => i.action === "note.updated" && i.target.id === noteId && i.target.observedVersion === "rev:2",
  );
  assert.equal(rev2Updates.length, 2);
  const rev2Superseded = rev2Updates[0]!;
  assert.equal(rev2Superseded.target.superseded, true);
  assert.equal(rev2Superseded.actor.kind, "human");
  assert.equal(rev2Superseded.actor.actorId, "human:lev");
  assert.equal(rev2Superseded.actor.certainty, "verified");
  const legacyUnattributedRev2 = rev2Updates[1]!;
  assert.equal(legacyUnattributedRev2.actor.kind, "unknown");
  assert.equal(legacyUnattributedRev2.actor.certainty, "unknown");

  // 6. Live permission & lifecycle transitions (auth gates, mute/detach, mandate flip, suppression, archive/wake, shared withdraw, shred).
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_winter/activity")).status, 401);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_winter/activity", { token: AGENT_UNBOUND_TOK })).status, 403);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_winter/activity", { token: OTHER_SPACE_TOK })).status, 403);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_winter/activity?botId=bot_private", { token: BOT_REV_TOK })).status, 403);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_winter/activity?includeArchived=true", { token: BOT_REV_TOK })).status, 403);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_winter/activity?afterCursor=0&window=latest", { token: OWNER_TOK })).status, 400);

  // Mute & detach bot -> 403 on HTTP and fail-closed omission in S2 docCatalog.
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_winter/bots/bot_reviewer", { method: "PATCH", token: OWNER_TOK, body: { status: "muted" } })).status, 200);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_winter/activity", { token: BOT_REV_TOK })).status, 403);
  const mutedBotCap = mintSpaceS2Cap({
    deps: s2Deps,
    spaceId: winterSpace.id, compartmentId: winterSpace.compartmentId, subject: "bot:bot_reviewer", allowedRights: ["ReadPlain"], allowFileWrite: false,
  });
  const mutedBotBackend = createS2ToolBackend({
    deps: s2Deps,
    auth: { ok: true, principal: "bot:bot_reviewer", isHuman: false, spaceId: "spc_winter" },
    space: winterSpace, bot: daemon.store.bots.getBot("bot_reviewer")!, actorId: "bot:bot_reviewer", runId: null,
  });
  assert.equal(((await mutedBotBackend.docCatalog({ maxEntries: 10, includeNotes: false, includeConnectors: false, includeActivity: true }, makeToolCtx(mutedBotCap))) as { activity?: unknown }).activity, undefined);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_winter/bots/bot_reviewer", { method: "DELETE", token: OWNER_TOK })).status, 200);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_winter/activity", { token: BOT_REV_TOK })).status, 403);

  // Mandate flip + deliberation flip + workspace grant revoke (real flip/revoke reasons & staleReason):
  // Verify includeAnnotations=false (HTTP) and S2 without includeAnnotations=true emit ZERO recorded_reason/annotations!
  const MANDATE_FLIP_REASON = "印厂延迟超过三天，暂停原计划";
  const DELIB_FLIP_EVIDENCE = "DELIB_FLIP_EVIDENCE_SENTINEL_808";
  const GRANT_REVOKE_REASON = "GRANT_REVOKE_REASON_SENTINEL_909";

  const createdGrant = daemon.workspaceGrantStore.createGrant({
    compartmentId: winterCmp,
    spaceId: "spc_winter",
    ownerActorId: "human:lev",
    actorScope: WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
    actionClass: WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
    effectClass: WORKSPACE_GRANT_EFFECT_CLASS,
    canonicalMountRoot: fs.realpathSync(mountWinter),
    authorityEpoch: daemon.kernel.getAuthorityEpoch(),
    mandateFingerprint: "0".repeat(64),
    term: { kind: "until_revoked" },
  }).grant;
  assert.equal(
    (await apiJson(daemon.url, `/api/spaces/spc_winter/grants/${createdGrant.id}/revoke`, {
      method: "POST", token: OWNER_TOK, body: { reason: GRANT_REVOKE_REASON },
    })).status,
    200,
  );

  const epochBeforeFlip = daemon.kernel.getAuthorityEpoch();
  const cursorBeforeFlip = forwardAfterBurst.cursor.nextCursor;
  assert.equal((await apiJson(daemon.url, `/api/mandates/${mandateId}/flip`, { method: "POST", token: OWNER_TOK, body: { reason: MANDATE_FLIP_REASON } })).status, 200);
  assert.equal((await apiJson(daemon.url, `/api/deliberations/${delibId}/flip`, {
    method: "POST", token: OWNER_TOK,
    body: { flipConditionId: "fc_delay", triggerEvidence: DELIB_FLIP_EVIDENCE, flipLinkedMandate: false },
  })).status, 200);
  assert.equal(((await minimalBackend.docCatalog({ maxEntries: 10, includeNotes: false, includeConnectors: false, includeActivity: true }, makeToolCtx(liveCap))) as { activity?: unknown }).activity, undefined, "Pre-flip CapToken must fail closed after authority epoch bump");

  // Default HTTP (includeAnnotations omitted -> true) recovers recorded_reason & counts consistently.
  const afterFlip = SpaceActivityViewSchema.parse(
    (await apiJson<SpaceActivityView>(daemon.url, `/api/spaces/spc_winter/activity?afterCursor=${cursorBeforeFlip}&knownAuthorityEpoch=${epochBeforeFlip}`, { token: WIN2_HUMAN_TOK })).json,
  );
  assert.equal(afterFlip.cursor.reconcileRequired, true);
  assert.ok(afterFlip.items.find((i) => i.action === "mandate.flipped" && i.target.id === mandateId)?.linkedAnnotations.some((a) => a.kind === "recorded_reason" && a.label === MANDATE_FLIP_REASON));
  assert.ok(afterFlip.items.find((i) => i.action === "deliberation.flipped" && i.target.id === delibId)?.linkedAnnotations.some((a) => a.kind === "recorded_reason" && a.label === DELIB_FLIP_EVIDENCE));
  assert.ok(afterFlip.items.find((i) => i.action === "workspace_grant.revoked" && i.target.id === createdGrant.id)?.linkedAnnotations.some((a) => a.kind === "recorded_reason" && a.label === GRANT_REVOKE_REASON));
  assert.equal(afterFlip.counts.linkedAnnotations, afterFlip.items.reduce((s, i) => s + i.linkedAnnotations.length, 0));
  assert.ok(afterFlip.counts.linkedAnnotations >= 3);
  assert.equal(afterFlip.currentProgress.pendingApprovals.some((p) => p.id === suspendedFiberId), false);
  const afterFlipFull = SpaceActivityViewSchema.parse((await apiJson<SpaceActivityView>(daemon.url, "/api/spaces/spc_winter/activity?afterCursor=0&limit=100", { token: WIN2_HUMAN_TOK })).json);
  assert.equal(afterFlipFull.items.find((i) => i.action === "s2.fiber_suspended" && i.target.id === suspendedFiberId)?.outcome, "stale_or_revoked");

  // Explicit HTTP includeAnnotations=false strips ALL linkedAnnotations (including flip/revoke/stale recorded_reason) while keeping real event metadata.
  const noAnnReasons = [MANDATE_FLIP_REASON, DELIB_FLIP_EVIDENCE, GRANT_REVOKE_REASON, "GrantRevoked", "recorded_reason", "note_block_ref", "canvas_ref", "memory_ref", "commitment_ref", "mandate_ref", "deliberation_ref"];
  const httpNoAnnRes = await apiJson<SpaceActivityView>(daemon.url, "/api/spaces/spc_winter/activity?afterCursor=0&limit=100&includeAnnotations=false", { token: WIN2_HUMAN_TOK });
  assert.equal(httpNoAnnRes.status, 200);
  const httpNoAnn = SpaceActivityViewSchema.parse(httpNoAnnRes.json);
  assert.equal(httpNoAnn.counts.linkedAnnotations, 0);
  assert.ok(httpNoAnn.items.every((i) => i.linkedAnnotations.length === 0));
  assert.equal(httpNoAnn.items.find((i) => i.action === "mandate.flipped")?.target.label, "今天只校对不发稿");
  assert.equal(httpNoAnn.items.find((i) => i.action === "deliberation.flipped")?.target.label, "冬季刊封面纸张选择");
  assert.equal(httpNoAnn.items.find((i) => i.action === "workspace_grant.revoked")?.target.id, createdGrant.id);
  for (const forbidden of noAnnReasons) {
    assert.equal(httpNoAnnRes.raw.includes(forbidden), false, `HTTP includeAnnotations=false must never leak '${forbidden}'`);
  }

  // Real S2 turn after flips/revokes: includeActivity=true WITHOUT includeAnnotations=true strips ALL annotations/reasons; WITH includeAnnotations=true recovers them!
  let s2PostFlipNoAnn = "";
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("doc_catalog", { includeNotes: false, includeConnectors: false, includeActivity: true, activityAfterCursor: cursorBeforeFlip, activityLimit: 10 }, { id: "tc_pf_noann" })], { stopReason: "toolUse" }),
    (ctx) => {
      s2PostFlipNoAnn = JSON.stringify(ctx.messages.filter((m) => m.role === "toolResult"));
      return fauxAssistantMessage([fauxText("已核对最新翻案与撤权状态。")], { stopReason: "stop" });
    },
  ]);
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST", token: WIN2_HUMAN_TOK,
    body: { spaceId: "spc_winter", conversationId: "conv_win2_postflip_noann", prompt: "只看最新翻案和撤权状态，不加载附注", explicitWeight: "heavyweight" },
  })).status, 200);
  assert.ok(s2PostFlipNoAnn.includes("mandate.flipped") && s2PostFlipNoAnn.includes("deliberation.flipped") && s2PostFlipNoAnn.includes("workspace_grant.revoked"));
  assert.ok(s2PostFlipNoAnn.includes('\\"linkedAnnotations\\":0') || s2PostFlipNoAnn.includes('"linkedAnnotations":0'));
  for (const forbidden of noAnnReasons) {
    assert.equal(s2PostFlipNoAnn.includes(forbidden), false, `S2 includeActivity=true (no includeAnnotations) must never leak '${forbidden}'`);
  }

  let s2PostFlipWithAnn = "";
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("doc_catalog", { includeNotes: false, includeConnectors: false, includeActivity: true, includeAnnotations: true, activityAfterCursor: cursorBeforeFlip, activityLimit: 10 }, { id: "tc_pf_ann" })], { stopReason: "toolUse" }),
    (ctx) => {
      s2PostFlipWithAnn = JSON.stringify(ctx.messages.filter((m) => m.role === "toolResult"));
      return fauxAssistantMessage([fauxText("已核对翻案与撤权依据。")], { stopReason: "stop" });
    },
  ]);
  assert.equal((await apiJson(daemon.url, "/api/runtime/turn", {
    method: "POST", token: WIN2_HUMAN_TOK,
    body: { spaceId: "spc_winter", conversationId: "conv_win2_postflip_ann", prompt: "查看翻案和撤权记录及对应原因附注", explicitWeight: "heavyweight" },
  })).status, 200);
  assert.ok(s2PostFlipWithAnn.includes("recorded_reason"));
  assert.ok(s2PostFlipWithAnn.includes(MANDATE_FLIP_REASON));
  assert.ok(s2PostFlipWithAnn.includes(DELIB_FLIP_EVIDENCE));
  assert.ok(s2PostFlipWithAnn.includes(GRANT_REVOKE_REASON));

  // Memory suppression -> suppressed title disappears AND memory.suppressed preserves verified creator actor!
  assert.equal((await apiJson(daemon.url, "/api/memory/suppress", { method: "POST", token: OWNER_TOK, body: { scope: "space", spaceId: "spc_winter", topicPattern: "封面选纸依据", reason: "改用新依据", blockAllProvenance: true } })).status, 201);
  const afterSuppressRes = await apiJson<SpaceActivityView>(daemon.url, "/api/spaces/spc_winter/activity?afterCursor=0&limit=100", { token: OWNER_TOK });
  assert.equal(afterSuppressRes.raw.includes("封面选纸依据"), false);
  const suppressItem = SpaceActivityViewSchema.parse(afterSuppressRes.json).items.find((i) => i.action === "memory.suppressed");
  assert.equal(suppressItem?.actor.kind, "human");
  assert.equal(suppressItem?.actor.actorId, "human:lev");
  assert.equal(suppressItem?.actor.certainty, "verified");

  // Archive (409) & Wake (200) + cursor_ahead_of_latest reconciliation.
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_winter/archive", { method: "POST", token: OWNER_TOK, body: {} })).status, 200);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_winter/activity", { token: WIN2_HUMAN_TOK })).status, 409);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_winter/wake", { method: "POST", token: OWNER_TOK, body: {} })).status, 200);
  const afterWake = SpaceActivityViewSchema.parse((await apiJson<SpaceActivityView>(daemon.url, "/api/spaces/spc_winter/activity?window=latest&limit=10", { token: WIN2_HUMAN_TOK })).json);
  assert.ok(afterWake.items.some((i) => i.action === "space.woken"));
  const aheadView = SpaceActivityViewSchema.parse((await apiJson<SpaceActivityView>(daemon.url, "/api/spaces/spc_winter/activity?afterCursor=9999999", { token: WIN2_HUMAN_TOK })).json);
  assert.equal(aheadView.cursor.status, "cursor_ahead_of_latest");
  assert.equal(aheadView.cursor.reconcileRequired, true);

  // Shared Space isolation + personal bot 403 + withdraw-share 409.
  const sharedCreate = await apiJson<{ space: { id: string } }>(daemon.url, "/api/shared-spaces", { method: "POST", token: OWNER_TOK, body: { name: "Shared Winter Desk", displayName: "Host" } });
  assert.equal(sharedCreate.status, 201);
  const sharedId = sharedCreate.json.space.id;
  assert.equal((await apiJson(daemon.url, `/api/spaces/${sharedId}/notes`, { method: "POST", token: OWNER_TOK, body: { title: "Shared Agenda", markdown: "SHARED_NOTE_BODY_555" } })).status, 201);
  const sharedAct = await apiJson<SpaceActivityView>(daemon.url, `/api/spaces/${sharedId}/activity`, { token: OWNER_TOK });
  assert.equal(sharedAct.status, 200);
  assert.equal(sharedAct.raw.includes("SHARED_NOTE_BODY_555"), false);
  assert.equal(sharedAct.raw.includes("冬季刊核对说明"), false);
  assert.equal((await apiJson(daemon.url, `/api/spaces/${sharedId}/activity?botId=bot_private`, { token: OWNER_TOK })).status, 403);
  assert.equal((await apiJson(daemon.url, `/api/shared-spaces/${sharedId}/withdraw-share`, { method: "POST", token: OWNER_TOK, body: {} })).status, 200);
  assert.equal((await apiJson(daemon.url, `/api/spaces/${sharedId}/activity`, { token: OWNER_TOK })).status, 409);

  // Bot shred keeps space alive without bot traces; Hold-gated Space ShredPending & full shred both return 410!
  const privateBotCmp = daemon.store.bots.getBot("bot_private")!.compartmentId;
  assert.equal((await apiJson(daemon.url, `/api/compartments/${privateBotCmp}/shred`, { method: "POST", token: OWNER_TOK })).status, 200);
  const afterBotShred = await apiJson(daemon.url, "/api/spaces/spc_winter/activity?afterCursor=0&limit=100", { token: OWNER_TOK });
  assert.equal(afterBotShred.status, 200);
  assert.equal(afterBotShred.raw.includes("bot_private"), false);

  const holdMem = await apiJson<{ entry: { truthRecordId?: string } }>(daemon.url, "/api/memory", {
    method: "POST", token: OWNER_TOK,
    body: { scope: "space", spaceId: "spc_winter", title: "Hold Anchor", content: "Hold anchor body", evidenceQuote: "Hold anchor", bindTruthRecord: true },
  });
  assert.equal(holdMem.status, 201);
  assert.equal((await apiJson(daemon.url, "/api/holds", { method: "POST", token: OWNER_TOK, body: { holdId: "hold_winter_act", recordId: holdMem.json.entry.truthRecordId, holder: "audit" } })).status, 201);
  assert.equal((await apiJson(daemon.url, `/api/compartments/${winterCmp}/shred`, { method: "POST", token: OWNER_TOK })).status, 200);
  const shredPendingWin1 = await apiJson(daemon.url, "/api/spaces/spc_winter/activity", { token: OWNER_TOK });
  assert.equal(shredPendingWin1.status, 410);
  assert.equal(shredPendingWin1.raw.includes("冬季刊核对说明"), false);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_winter/activity", { token: WIN2_HUMAN_TOK })).status, 410);
  assert.equal((await apiJson(daemon.url, "/api/holds/hold_winter_act/release", { method: "POST", token: OWNER_TOK, body: {} })).status, 200);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_winter?includeActivity=true", { token: WIN2_HUMAN_TOK })).status, 410);
});

test("SPACE-ACTIVITY-MAJOR4: Multi-actor same-block edits + S2 edits + block deletion preserve verified historical authors, prefix dedup (no human:human:), collaboration.cancelled & peer sync honesty, and passive_view boundary", async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-activity-major4-"));
  const dataDir = path.join(rootDir, "data");
  const mountDir = path.join(rootDir, "mount");
  fs.mkdirSync(mountDir, { recursive: true });
  fs.writeFileSync(path.join(mountDir, "draft.md"), "# Draft\n", "utf8");

  const ALICE_PREFIXED_TOK = "tok_prefixed_human_alice";
  const BOB_TOK = "tok_scoped_human_bob";
  const BOT_HELPER_TOK = "tok_bot_helper_major4";
  const SILAN_AGENT_TOK = "tok_silan_brain_major4";

  const clock = makeMutableClock();
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    clock,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    authenticator: (ctx) => {
      // Intentionally return already-prefixed 'human:alice', 'bot:bot_helper', and 'silan:brain' principals
      // to verify zero 'human:human:' or 'agent:bot:' double-prefixing anywhere.
      if (ctx.authorization === `Bearer ${ALICE_PREFIXED_TOK}`) return { ok: true, principal: "human:alice", isHuman: true };
      if (ctx.authorization === `Bearer ${BOB_TOK}`) return { ok: true, principal: "bob", isHuman: true, spaceId: "spc_major4" };
      if (ctx.authorization === `Bearer ${BOT_HELPER_TOK}`) return { ok: true, principal: "bot:bot_helper", isHuman: false, spaceId: "spc_major4" };
      if (ctx.authorization === `Bearer ${SILAN_AGENT_TOK}`) return { ok: true, principal: "silan:brain", isHuman: false, spaceId: "spc_major4" };
      return { ok: false };
    },
  });
  t.after(async () => {
    await daemon.close().catch(() => {});
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  assert.equal((await apiJson(daemon.url, "/api/spaces", { method: "POST", token: ALICE_PREFIXED_TOK, body: { id: "spc_major4", name: "Major4 Desk", mountedFolders: [mountDir] } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/bots", { method: "POST", token: ALICE_PREFIXED_TOK, body: { id: "bot_helper", name: "Helper Bot", personaPrompt: "Help edit" } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/bots", { method: "POST", token: ALICE_PREFIXED_TOK, body: { id: "bot_second", name: "Second Bot", personaPrompt: "Second peer" } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_major4/bots", { method: "POST", token: ALICE_PREFIXED_TOK, body: { botId: "bot_helper", status: "active" } })).status, 201);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_major4/bots", { method: "POST", token: ALICE_PREFIXED_TOK, body: { botId: "bot_second", status: "active" } })).status, 201);

  // 1. Same-block multi-actor lifecycle: rev:1 (human:alice) -> rev:2 (human:bob) -> rev:3 (human:alice) -> rev:4 (S2 silan:brain) -> rev:5 (S2 bot:bot_helper) -> rev:6 (human:bob deletes ALL blocks) -> note.deleted (human:alice).
  const createRes = await apiJson<{ note: { id: string; blocks: Array<{ id: string; attribution: { actorId: string } }> } }>(
    daemon.url,
    "/api/spaces/spc_major4/notes",
    {
      method: "POST",
      token: ALICE_PREFIXED_TOK,
      body: { title: "多轮同块归属测试", blocks: [{ id: "blk_1", kind: "paragraph", content: "v1 by alice", sourceRef: "file:draft.md" }] },
    },
  );
  assert.equal(createRes.status, 201);
  assert.equal(createRes.json.note.blocks[0]?.attribution.actorId, "human:alice", "Block attribution must NEVER carry human:human:");
  const noteId = createRes.json.note.id;

  clock.advance(500);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_major4/notes/${noteId}/edits`, {
    method: "POST",
    token: BOB_TOK,
    body: { baseRevision: 1, operations: [{ op: "update", blockId: "blk_1", content: "v2 by bob" }] },
  })).status, 200);

  clock.advance(500);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_major4/notes/${noteId}/edits`, {
    method: "POST",
    token: ALICE_PREFIXED_TOK,
    body: { baseRevision: 2, operations: [{ op: "update", blockId: "blk_1", content: "v3 by alice overwriting bob" }] },
  })).status, 200);

  const space = daemon.store.getSpace("spc_major4")!;
  const s2Deps = {
    ...daemon,
    dataDir,
    daemonHost: daemon.host,
    getDaemonPort: () => daemon.port,
    prestateBudgetBytes: 1024 * 1024,
    getRedactorForAuth: () => daemon.redactor,
    getRedactorForSpace: () => daemon.redactor,
    getLeakFirewallForAuth: () => daemon.leakFirewall,
    getLeakFirewallForSpace: () => daemon.leakFirewall,
    getScannerForSpace: () => daemon.scanner,
    nowMs: () => clock.wallNowMs(),
  } as unknown as Parameters<typeof createS2ToolBackend>[0]["deps"];

  clock.advance(500);
  const brainCap = mintSpaceS2Cap({ deps: s2Deps, spaceId: space.id, compartmentId: space.compartmentId, subject: "brain", allowedRights: ["ReadPlain", "Commit"] });
  const brainBackend = createS2ToolBackend({
    deps: s2Deps,
    auth: { ok: true, principal: "human:alice", isHuman: true, spaceId: "spc_major4" },
    space,
    actorId: "human:alice",
    runId: null,
  });
  await brainBackend.notePatchBlocks(
    { noteId, baseRevision: 3, operations: [{ op: "insert", id: "blk_s2", afterBlockId: "blk_1", kind: "paragraph", content: "v4 inserted by Silan brain" }] },
    makeToolCtx(brainCap),
  );

  clock.advance(500);
  const botObj = daemon.store.bots.getBot("bot_helper")!;
  const botCap = mintSpaceS2Cap({ deps: s2Deps, spaceId: space.id, compartmentId: space.compartmentId, subject: "bot:bot_helper", allowedRights: ["ReadPlain", "Commit"] });
  const botBackend = createS2ToolBackend({
    deps: s2Deps,
    auth: { ok: true, principal: "bot:bot_helper", isHuman: false, spaceId: "spc_major4" },
    space,
    bot: botObj,
    actorId: "bot:bot_helper",
    runId: null,
  });
  await botBackend.notePatchBlocks(
    { noteId, baseRevision: 4, operations: [{ op: "update", blockId: "blk_s2", content: "v5 updated by bot_helper" }] },
    makeToolCtx(botCap),
  );

  // rev:6: Bob deletes BOTH blocks so 0 blocks survive on the note!
  clock.advance(500);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_major4/notes/${noteId}/edits`, {
    method: "POST",
    token: BOB_TOK,
    body: { baseRevision: 5, operations: [{ op: "delete", blockId: "blk_1" }, { op: "delete", blockId: "blk_s2" }] },
  })).status, 200);

  // Canvas & file write with already-prefixed principals must also normalize cleanly without human:human: or agent:silan:.
  const canvasCreate = await apiJson<{ canvas: { id: string } }>(daemon.url, "/api/spaces/spc_major4/canvases", {
    method: "POST",
    token: ALICE_PREFIXED_TOK,
    body: { title: "归属核验画布", nodes: [{ id: "n1", type: "text", x: 0, y: 0, width: 180, height: 90, text: "v1" }], edges: [] },
  });
  assert.equal(canvasCreate.status, 201);
  const canvasId = canvasCreate.json.canvas.id;
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_major4/canvases/${canvasId}`, {
    method: "PATCH",
    token: SILAN_AGENT_TOK,
    body: { baseRevision: 1, operations: [{ op: "upsert_node", node: { id: "n2", type: "text", x: 200, y: 0, width: 180, height: 90, text: "v2" } }] },
  })).status, 200);

  // 2. Passive view operations (files/list, files/read, notes/:id, canvases/:id) MUST emit ZERO activity entries!
  const cursorBeforePassiveViews = daemon.store.getLatestCursor();
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_major4/files/list", { token: ALICE_PREFIXED_TOK })).status, 200);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_major4/files/read?path=draft.md", { token: ALICE_PREFIXED_TOK })).status, 200);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_major4/notes/${noteId}`, { token: ALICE_PREFIXED_TOK })).status, 200);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_major4/canvases/${canvasId}`, { token: ALICE_PREFIXED_TOK })).status, 200);
  assert.equal(daemon.store.getLatestCursor(), cursorBeforePassiveViews, "Passive view reads must emit ZERO daemon_events");

  // Delete the note completely and verify ALL historical revisions rev:1..rev:6 + note.deleted still preserve exact verified actors!
  clock.advance(500);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_major4/notes/${noteId}`, { method: "DELETE", token: ALICE_PREFIXED_TOK })).status, 200);

  // 3. collaboration.cancelled attribution (human route cancel, collaborator cancel, system cancel, and unattributed legacy cancel) + peer sync shared_space.
  const createCollab = async (id: string) => {
    const res = await apiJson<{ run: { id: string } }>(daemon.url, "/api/spaces/spc_major4/collaborations", {
      method: "POST",
      token: ALICE_PREFIXED_TOK,
      body: {
        id,
        goal: `协作取消归属测试 ${id}`,
        participants: [{ botId: "bot_helper" }, { botId: "bot_second" }],
        allowHomogeneousOverride: true,
      },
    });
    assert.equal(res.status, 201);
    return res.json.run.id;
  };

  const collabHumanId = await createCollab("collab_cancel_human");
  assert.equal((await apiJson(daemon.url, `/api/collaborations/${collabHumanId}/cancel`, { method: "POST", token: ALICE_PREFIXED_TOK })).status, 200);

  const collabBotId = await createCollab("collab_cancel_bot");
  daemon.store.collaborations.transitionStatus({
    runId: collabBotId,
    expectedStatuses: ["planned"],
    nextStatus: "cancelled",
    authorityEpoch: daemon.kernel.getAuthorityEpoch(),
    eventType: "collaboration.cancelled",
    eventPayload: { cancelledBy: "bot:bot_helper", reason: "collaborator_abort" },
  });

  const collabSysId = await createCollab("collab_cancel_sys");
  daemon.store.collaborations.transitionStatus({
    runId: collabSysId,
    expectedStatuses: ["planned"],
    nextStatus: "cancelled",
    authorityEpoch: daemon.kernel.getAuthorityEpoch(),
    eventType: "collaboration.cancelled",
    eventPayload: { actorKind: "system", actorId: "daemon:authority_guard", reason: "epoch_abort" },
  });

  const collabUnknownId = await createCollab("collab_cancel_unknown");
  daemon.store.collaborations.transitionStatus({
    runId: collabUnknownId,
    expectedStatuses: ["planned"],
    nextStatus: "cancelled",
    authorityEpoch: daemon.kernel.getAuthorityEpoch(),
    eventType: "collaboration.cancelled",
    eventPayload: {},
  });

  daemon.store.emitEvent({
    type: "shared_space.member_updated",
    spaceId: "spc_major4",
    authorityEpoch: daemon.kernel.getAuthorityEpoch(),
    payload: { memberCount: 2 },
  });

  const actRes = await apiJson<SpaceActivityView>(daemon.url, "/api/spaces/spc_major4/activity?afterCursor=0&limit=100", { token: ALICE_PREFIXED_TOK });
  assert.equal(actRes.status, 200);
  assert.equal(actRes.raw.includes("human:human:"), false, "Raw activity JSON must NEVER contain 'human:human:'");
  assert.equal(actRes.raw.includes("agent:bot:"), false, "Raw activity JSON must NEVER contain 'agent:bot:'");
  assert.equal(actRes.raw.includes("agent:silan:"), false, "Raw activity JSON must NEVER contain 'agent:silan:'");

  const view = SpaceActivityViewSchema.parse(actRes.json);
  assert.equal(view.viewer.actorId, "human:alice");
  assert.deepEqual(view.unobservedActionKinds, ["passive_view"]);
  assert.deepEqual(view.semantics.unobservedActionKinds, ["passive_view"]);

  const byNoteRev = (rev: string) => view.items.find((i) => i.target.id === noteId && i.target.observedVersion === rev);
  assert.deepEqual(
    [byNoteRev("rev:1")?.actor, byNoteRev("rev:2")?.actor, byNoteRev("rev:3")?.actor, byNoteRev("rev:4")?.actor, byNoteRev("rev:5")?.actor, byNoteRev("rev:6")?.actor],
    [
      { kind: "human", actorId: "human:alice", botId: null, initiatedByActorId: null, certainty: "verified" },
      { kind: "human", actorId: "human:bob", botId: null, initiatedByActorId: null, certainty: "verified" },
      { kind: "human", actorId: "human:alice", botId: null, initiatedByActorId: null, certainty: "verified" },
      { kind: "assistant", actorId: "silan:brain", botId: null, initiatedByActorId: "human:alice", certainty: "verified" },
      { kind: "assistant", actorId: "bot:bot_helper", botId: "bot_helper", initiatedByActorId: null, certainty: "verified" },
      { kind: "human", actorId: "human:bob", botId: null, initiatedByActorId: null, certainty: "verified" },
    ],
  );
  const noteDeletedItem = view.items.find((i) => i.action === "note.deleted" && i.target.id === noteId);
  assert.deepEqual(noteDeletedItem?.actor, {
    kind: "human",
    actorId: "human:alice",
    botId: null,
    initiatedByActorId: null,
    certainty: "verified",
  });

  const canvasPatchItem = view.items.find((i) => i.action === "canvas.updated" && i.target.id === canvasId && i.target.observedVersion === "rev:2");
  assert.deepEqual(canvasPatchItem?.actor, {
    kind: "assistant",
    actorId: "silan:brain",
    botId: null,
    initiatedByActorId: null,
    certainty: "verified",
  });

  const findCollabCancel = (id: string) => view.items.find((i) => i.action === "collaboration.cancelled" && i.target.id === id);
  assert.deepEqual(findCollabCancel(collabHumanId)?.actor, {
    kind: "human",
    actorId: "human:alice",
    botId: null,
    initiatedByActorId: null,
    certainty: "verified",
  });
  assert.deepEqual(findCollabCancel(collabBotId)?.actor, {
    kind: "assistant",
    actorId: "bot:bot_helper",
    botId: "bot_helper",
    initiatedByActorId: null,
    certainty: "verified",
  });
  assert.deepEqual(findCollabCancel(collabSysId)?.actor, {
    kind: "system",
    actorId: "daemon:authority_guard",
    botId: null,
    initiatedByActorId: null,
    certainty: "verified",
  });
  assert.deepEqual(findCollabCancel(collabUnknownId)?.actor, {
    kind: "unknown",
    actorId: null,
    botId: null,
    initiatedByActorId: null,
    certainty: "unknown",
  });

  const peerSyncMemberUpd = view.items.find((i) => i.action === "shared_space.member_updated");
  assert.deepEqual(peerSyncMemberUpd?.actor, {
    kind: "unknown",
    actorId: null,
    botId: null,
    initiatedByActorId: null,
    certainty: "unknown",
  });
});
