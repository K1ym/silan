import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { createDaemon, type DaemonAuthContext } from "../apps/daemon/src/index.ts";
import { executeCollaborationStep } from "../apps/daemon/src/runtime/collaboration-runner.ts";
import { loadS2ResumeSnapshot } from "../apps/daemon/src/s2/trajectory-store.ts";
import { inspectExportPayload } from "../apps/daemon/src/security/sensitive-write-guard.ts";
import { OUTBOX_DELIVERY_CURSORS_TABLE, OUTBOX_DELIVERY_ITEMS_TABLE } from "../apps/daemon/src/stores/outbox-delivery.ts";
import {
  CompartmentShreddedDaemonEventSchema,
  CompartmentShreddedErrorSchema,
  DetachedRunStatusViewSchema,
  PyramidSummarySchema,
  S2ResumeResponseSchema,
  S2SuspendedFiberStateSchema,
  TwoLineReceiptSchema,
  WorkspaceGrantListResponseSchema,
  type DaemonEvent,
} from "../packages/contracts/src/index.ts";
import type { ClockSource } from "../packages/kernel/src/index.ts";
import type { ExecutorPort, ExecutorStepRequest, ExecutorStepResult } from "../packages/ports/src/executor/index.ts";
import { buildNativeSessionArtifactId } from "../packages/ports/src/executor/s2-adapter-helpers.ts";

const OWNER_TOKEN = "silan_bew1_e2e_owner_token_0123456789";
const sha256 = (s: string) => crypto.createHash("sha256").update(s, "utf8").digest("hex");
const syn = (parts: readonly string[], sep = ""): string => parts.join(sep);

class ManualClock implements ClockSource {
  wallMs: number;
  bootMs: number;
  constructor(wallMs = 1_766_800_000_000, bootMs = 50_000) { this.wallMs = wallMs; this.bootMs = bootMs; }
  wallNowMs(): number { return this.wallMs; }
  bootNowMs(): number { return this.bootMs; }
  monoNowMs(): number { return this.bootMs; }
  advance(ms: number): void { this.wallMs += ms; this.bootMs += ms; }
}

function ownerAuth(req: { authorization?: string }): DaemonAuthContext {
  return req.authorization?.replace(/^Bearer\s+/i, "").trim() === OWNER_TOKEN ? { ok: true, principal: "owner_e2e", isHuman: true } : { ok: false };
}

function createFaux(provider = "faux-bew1") {
  const faux = fauxProvider({ api: "openai-responses", provider });
  const models = createModels();
  models.setProvider(faux.provider);
  return { faux, models, defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id } };
}

async function apiJson(baseUrl: string, method: string, urlPath: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { Authorization: `Bearer ${OWNER_TOKEN}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const raw = await res.text();
  return { status: res.status, json: raw ? (JSON.parse(raw) as Record<string, unknown>) : {}, raw };
}

async function waitFor<T>(fn: () => Promise<T | null> | T | null, timeoutMs = 6_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== null) return val;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("Timed out waiting for async detached state");
}

function scanTreeForBytes(rootDir: string, needleText: string): number {
  const needle = Buffer.from(needleText, "utf8");
  let hits = 0;
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) {
        const buf = fs.readFileSync(full);
        for (let i = 0; (i = buf.indexOf(needle, i)) !== -1; i += needle.length) hits += 1;
      }
    }
  };
  walk(rootDir);
  return hits;
}

test("BE-W1-E2E-1: default 0-DDL, 3-way 60s outbox coalescing, 0ms immediate_approval, approval note + manual-edit delta + C-3 overrides", async (t) => {
  const defaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-bew1-default-"));
  const defaultDaemon = await createDaemon({ dataDir: defaultDir, port: 0, authenticator: ownerAuth, watchS2Assets: false });
  try {
    assert.equal(defaultDaemon.outboxDeliveryStore.isEnabled(), false);
    assert.equal(defaultDaemon.outboxDeliveryStore.hasSchema(), false);
    assert.deepStrictEqual(
      defaultDaemon.store.getDatabase().prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name IN (?, ?)`).all(OUTBOX_DELIVERY_ITEMS_TABLE, OUTBOX_DELIVERY_CURSORS_TABLE),
      [], "default enableDetachedRuns=false must create 0 outbox tables",
    );
  } finally {
    await defaultDaemon.close();
    fs.rmSync(defaultDir, { recursive: true, force: true });
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "silan-bew1-detached-"));
  const [dataDir, mountDir, mountDir2] = [path.join(root, "data"), path.join(root, "workspace-a"), path.join(root, "workspace-b")];
  fs.mkdirSync(mountDir, { recursive: true }); fs.mkdirSync(mountDir2, { recursive: true });
  fs.writeFileSync(path.join(mountDir, "draft.md"), "initial v0\n", "utf8");
  fs.writeFileSync(path.join(mountDir2, "notes.md"), "folder b v0\n", "utf8");

  const clock = new ManualClock();
  const { faux, models, defaultModel } = createFaux("faux-bew1-e2e1");
  const daemon = await createDaemon({
    dataDir, port: 0, clock, models, defaultModel, authenticator: ownerAuth, watchS2Assets: false,
    disableExternalHarnesses: true, enableDetachedRuns: true, authorizationMode: "explicit_default_b",
  });
  t.after(async () => { await daemon.close(); fs.rmSync(root, { recursive: true, force: true }); });

  assert.equal((await apiJson(daemon.url, "POST", "/api/spaces", { id: "sp_e2e", name: "E2E Space", mountedFolders: [mountDir, mountDir2] })).status, 201);
  const noteRes = await apiJson(daemon.url, "POST", "/api/spaces/sp_e2e/notes", { title: "Release Checklist", blocks: [{ kind: "paragraph", content: "v0 checklist body" }] });
  assert.equal(noteRes.status, 201);
  const noteId = (noteRes.json.note as { id: string }).id;
  const noteBlockId = ((noteRes.json.note as { blocks: Array<{ id: string }> }).blocks[0]!).id;
  const pauseEditedNote = (await apiJson(daemon.url, "POST", "/api/spaces/sp_e2e/notes", { title: "Manual Edit Watch", blocks: [{ kind: "paragraph", content: "before pause" }] })).json.note as { id: string; blocks: Array<{ id: string }> };

  // 1. Three concurrent off-page detached runs coalesce into ONE batch after 60s window
  faux.setResponses([
    () => fauxAssistantMessage([fauxText("Background task 1 finished cleanly.")]),
    () => fauxAssistantMessage([fauxText("Background task 2 finished cleanly.")]),
    () => fauxAssistantMessage([fauxText("Background task 3 finished cleanly.")]),
  ]);
  const convId = "conv_coalesce_1";
  const launches = await Promise.all([1, 2, 3].map((i) => apiJson(daemon.url, "POST", "/api/runtime/turn", {
    spaceId: "sp_e2e", conversationId: convId, prompt: `Off-page task ${i}`, detachOnDisconnect: true, clientRequestId: `req_coal_${i}`,
  })));
  for (const r of launches) assert.equal(r.status, 202);
  await waitFor(() => { const p = daemon.outboxDeliveryStore.listPendingItems("sp_e2e", convId); return p.length === 3 ? p : null; });
  assert.equal(daemon.outboxDeliveryStore.getCursor("sp_e2e", convId), null, "must stay held inside 60s coalescing window");
  clock.advance(60_001);
  // [B-2] Automatic daemon .unref() scheduler coalesces & delivers WITHOUT calling daemon.flushDueOutboxBatches()
  const autoCoalesced = await waitFor(() => {
    const cur = daemon.outboxDeliveryStore.getCursor("sp_e2e", convId);
    return cur?.disposition === "coalesced" ? cur : null;
  });
  assert.equal(autoCoalesced.items.length, 3);
  assert.ok(daemon.store.getEventsAfter(0).events.some((e) => e.type === "outbox.batch_delivered"));

  // 2. Detached run pausing on files_patch_batch -> 0ms immediate_approval + C-3 override + approval note + manual-edit delta + >450-char pyramidSummary
  const longReply = "结论总览：" + "已完成目录授权更新与笔记同步，无截断约束。".repeat(30);
  assert.ok(longReply.length > 500);
  let capturedContinuationPrompt = "", capturedPrePrefix = "", capturedContPrefix = "";
  const extractSystemPrefix = (msg: unknown) => {
    const { timestamp: _t, ...rest } = (msg ?? {}) as Record<string, unknown>;
    return JSON.stringify(rest);
  };
  faux.setResponses([
    (ctx) => {
      capturedPrePrefix = extractSystemPrefix(ctx.messages[0]);
      return fauxAssistantMessage([fauxToolCall("files_patch_batch", {
        summary: "Update draft.md and propose 7d grant", proposeDirectoryGrant: true,
        requestedTerm: { kind: "finite", durationMs: 7 * 86_400_000 },
        files: [{ path: path.join(mountDir, "draft.md"), newContent: "updated v1\n", expectedPreState: { existed: true, sha256: sha256("initial v0\n") } }],
        notes: [],
      }, { id: "tc_batch_1" })], { stopReason: "toolUse" });
    },
    (ctx) => {
      capturedContPrefix = extractSystemPrefix(ctx.messages[0]);
      capturedContinuationPrompt = JSON.stringify(ctx.messages);
      return fauxAssistantMessage([fauxToolCall("note_patch_blocks", {
        noteId, baseRevision: 1, operations: [{ op: "insert", afterBlockId: noteBlockId, kind: "paragraph", content: "v1 synced SPEC-7788" }],
      }, { id: "tc_note_2" })], { stopReason: "toolUse" });
    },
    () => fauxAssistantMessage([fauxText(longReply)]),
  ]);

  const convSuspend = "conv_suspend_1";
  const launchSus = await apiJson(daemon.url, "POST", "/api/runtime/turn", {
    spaceId: "sp_e2e", conversationId: convSuspend, prompt: "Update draft.md and sync note",
    explicitWeight: "heavyweight", detachOnDisconnect: true, clientRequestId: "req_sus_1",
  });
  assert.equal(launchSus.status, 202);
  const outboxImm = await waitFor(() => { const cur = daemon.outboxDeliveryStore.getCursor("sp_e2e", convSuspend); return cur?.disposition === "immediate_approval" ? cur : null; });
  assert.equal(outboxImm.coalesceWindowMs, 0, "immediate_approval must bypass 60s window at 0ms");
  const fiberId = outboxImm.items[0]!.suspendedFiberId!;
  assert.ok(fiberId);

  const fiberInfo = await apiJson(daemon.url, "GET", `/api/spaces/sp_e2e/s2/fibers/${fiberId}`);
  assert.equal(fiberInfo.status, 200);
  const proposal = (fiberInfo.json.fiber as { grantProposal: { proposalDigestSha256: string } }).grantProposal;
  assert.ok(proposal?.proposalDigestSha256);

  // Fail-closed C-3 checks: expired overrideTerm & bad digest MUST return 409 & preserve snapshot
  const expiredRes = await apiJson(daemon.url, "POST", `/api/spaces/sp_e2e/s2/fibers/${fiberId}/resume`, {
    approved: true, continueRun: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: proposal.proposalDigestSha256, overrideTerm: { kind: "finite", expiresAtMs: clock.wallMs - 1_000 }, selectedPreset: "30d" },
  });
  assert.equal(expiredRes.status, 409);
  assert.match(String(expiredRes.json.error), /GrantProposalExpired/);

  const badDigestRes = await apiJson(daemon.url, "POST", `/api/spaces/sp_e2e/s2/fibers/${fiberId}/resume`, {
    approved: true, continueRun: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: "f".repeat(64), overrideTerm: { kind: "finite", expiresAtMs: clock.wallMs + 30 * 86_400_000 }, selectedPreset: "30d" },
  });
  assert.equal(badDigestRes.status, 409);
  assert.ok(loadS2ResumeSnapshot({ dataDir, kernel: daemon.kernel, compartmentId: "cmp_sp_e2e", fiberId }), "failed C-3 validation must preserve snapshot");

  // User manually edits another note during pause window
  clock.advance(5_000);
  const manualEditRes = await apiJson(daemon.url, "POST", `/api/spaces/sp_e2e/notes/${pauseEditedNote.id}/edits`, {
    baseRevision: 1, operations: [{ op: "update", blockId: pauseEditedNote.blocks[0]!.id, content: "edited by human during pause" }],
  });
  assert.equal(manualEditRes.status, 200, `manual edit failed: ${manualEditRes.raw}`);

  // Valid C-3 in-place 7d->30d override + approval note + continuation
  const override30d = clock.wallMs + 30 * 86_400_000;
  const resumeOk = await apiJson(daemon.url, "POST", `/api/spaces/sp_e2e/s2/fibers/${fiberId}/resume`, {
    approved: true, continueRun: true, reason: "请在结论里保留编号 SPEC-7788",
    grantDecision: { mode: "entrust", proposalDigestSha256: proposal.proposalDigestSha256, overrideTerm: { kind: "finite", expiresAtMs: override30d }, selectedPreset: "30d" },
  });
  assert.equal(resumeOk.status, 200, `resume failed: ${resumeOk.raw}`);
  // [B-1] Strict frozen S2ResumeResponseSchema validation (no illegal pyramidSummary on /resume)
  const parsedResume = S2ResumeResponseSchema.parse(resumeOk.json);
  assert.equal("pyramidSummary" in resumeOk.json, false);
  assert.equal(parsedResume.status, "committed");
  assert.equal(parsedResume.continuationCompleted, true);
  assert.equal(parsedResume.approvalNoteApplied, true);
  assert.equal(parsedResume.grantOutcome?.status, "created");
  assert.equal((parsedResume.grantOutcome?.term as { expiresAtMs?: number } | undefined)?.expiresAtMs, override30d);
  assert.ok(capturedPrePrefix.length > 50 && capturedContPrefix === capturedPrePrefix, "staticSystemPrefix must stay byte-identical");
  assert.ok(capturedContinuationPrompt.includes("SPEC-7788") && capturedContinuationPrompt.includes("暂停期间人工修改增量"));
  assert.ok((parsedResume.touchedNotes?.length ?? 0) >= 1);
  TwoLineReceiptSchema.parse(parsedResume.twoLineReceipt);
  const runView = DetachedRunStatusViewSchema.parse((await apiJson(daemon.url, "GET", `/api/spaces/sp_e2e/s2/runs/${String(launchSus.json.runId)}`)).json);
  assert.ok(PyramidSummarySchema.parse(runView.pyramidSummary).headline.length > 450, "DetachedRunStatusView pyramidSummary must have zero 450-char truncation");
  assert.equal(typeof parsedResume.snapshotCursor, "number");
  assert.equal(loadS2ResumeSnapshot({ dataDir, kernel: daemon.kernel, compartmentId: "cmp_sp_e2e", fiberId }), null, "snapshot deleted after terminal settlement");

  const parsedGrants = WorkspaceGrantListResponseSchema.parse((await apiJson(daemon.url, "GET", "/api/spaces/sp_e2e/grants")).json);
  assert.equal(parsedGrants.grants.length, 1);
  assert.equal(typeof parsedGrants.snapshotCursor, "number");
  const turnsRes = await apiJson(daemon.url, "GET", `/api/spaces/sp_e2e/turns?conversationId=${convSuspend}`);
  assert.equal(turnsRes.status, 200);
  assert.equal(typeof turnsRes.json.snapshotCursor, "number");

  // Explicit 7d -> once downgrade on second folder creates ZERO new standing grant
  const stageOnce = await apiJson(daemon.url, "POST", "/api/spaces/sp_e2e/s2/batches", {
    summary: "Downgrade to once", proposeDirectoryGrant: true,
    requestedTerm: { kind: "finite", durationMs: 7 * 86_400_000 },
    files: [{ path: path.join(mountDir2, "notes.md"), newContent: "folder b v1\n", expectedPreState: { existed: true, sha256: sha256("folder b v0\n") } }],
    notes: [],
  });
  assert.equal(stageOnce.status, 202, `stageOnce failed: ${stageOnce.raw}`);
  const onceFiber = (await apiJson(daemon.url, "GET", `/api/spaces/sp_e2e/s2/fibers/${String(stageOnce.json.fiberId)}`)).json.fiber as {
    grantProposal: { proposalDigestSha256: string };
  };
  const onceRes = await apiJson(daemon.url, "POST", `/api/spaces/sp_e2e/s2/fibers/${String(stageOnce.json.fiberId)}/resume`, {
    approved: true, grantDecision: { mode: "once", proposalDigestSha256: onceFiber.grantProposal.proposalDigestSha256 },
  });
  assert.equal(onceRes.status, 200, `onceRes failed: ${onceRes.raw}`);
  const parsedOnce = S2ResumeResponseSchema.parse(onceRes.json);
  assert.equal(parsedOnce.status, "committed");
  assert.equal(parsedOnce.grantOutcome, undefined);
  assert.equal(((await apiJson(daemon.url, "GET", "/api/spaces/sp_e2e/grants")).json.grants as unknown[]).length, 1);
});

test("BE-W1-E2E-2: S2 <-> Pi <-> Codex session slots + active-work continuity, delegation depth-2 hard reject, and >4k truncation", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-bew1-cont-"));
  const seenPiReqs: ExecutorStepRequest[] = [];
  const seenCodexReqs: ExecutorStepRequest[] = [];
  const seenCollabReqs: ExecutorStepRequest[] = [];

  const makeMockAdapter = (harness: "pi" | "codex", sink: ExecutorStepRequest[], sessionId: string): ExecutorPort => ({
    capabilities: { harness, supportsStreaming: false, supportsResume: true, supportsToolCalls: false, supportsStructuredOutput: false, requiresExternalBinary: false },
    async isAvailable() { return { available: true }; },
    async executeStep(req): Promise<ExecutorStepResult> {
      sink.push(req);
      return { text: `${harness} reply ok`, sessionId, toolTranscripts: [], harness, provider: req.provider, modelId: req.modelId, usage: { inputTokens: 10, outputTokens: 10, costUsd: 0.001, durationMs: 5 } };
    },
  });
  const longTokenText = "HEAD_MARKER_ALPHA " + "middle_payload_token ".repeat(4_800) + " TAIL_MARKER_OMEGA";
  const collabMockAdapter: ExecutorPort = {
    capabilities: { harness: "model", supportsStreaming: false, supportsResume: false, supportsToolCalls: false, supportsStructuredOutput: true, requiresExternalBinary: false },
    async isAvailable() { return { available: true }; },
    async executeStep(req): Promise<ExecutorStepResult> {
      seenCollabReqs.push(req);
      return {
        text: longTokenText, structuredPayload: { summary: longTokenText, claims: ["c1"], evidence: [] },
        toolTranscripts: [], harness: "model", provider: req.provider, modelId: req.modelId,
        usage: { inputTokens: 50, outputTokens: 5000, costUsd: 0.01, durationMs: 5 },
      };
    },
  };

  const { faux, models, defaultModel } = createFaux("faux-bew1-e2e2");
  const daemon = await createDaemon({
    dataDir: dir, port: 0, models, defaultModel, authenticator: ownerAuth, watchS2Assets: false,
    extraExecutors: [makeMockAdapter("pi", seenPiReqs, "pi_native_sess_01"), makeMockAdapter("codex", seenCodexReqs, "codex_native_sess_01"), collabMockAdapter],
  });
  t.after(async () => { await daemon.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  assert.equal((await apiJson(daemon.url, "POST", "/api/spaces", { id: "sp_cont", name: "Continuity" })).status, 201);
  const note = (await apiJson(daemon.url, "POST", "/api/spaces/sp_cont/notes", {
    title: "Plan", blocks: [{ kind: "paragraph", content: "v0" }],
  })).json.note as { id: string; blocks: Array<{ id: string }> };

  // Turn 1: S2 writes note -> updates active-work
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("note_patch_blocks", { noteId: note.id, baseRevision: 1, operations: [{ op: "insert", afterBlockId: note.blocks[0]!.id, kind: "paragraph", content: "v1 agent addendum" }] }, { id: "tc_n1" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxText("S2 updated plan note.")]),
  ]);
  const convId = "conv_cont_1";
  assert.equal((await apiJson(daemon.url, "POST", "/api/runtime/turn", { spaceId: "sp_cont", conversationId: convId, prompt: "Maintain identifier ID-4209", explicitWeight: "heavyweight" })).status, 200);
  const aw1 = daemon.activeWorkStore.getActiveWork("sp_cont", convId);
  assert.equal(aw1?.lastExecutor, "s2");
  assert.ok(aw1?.touchedTargets.some((x) => x.kind === "note" && x.ref === note.id));

  // Turn 2: Pi -> receives activeWorkContextBlock + slotKey, persists Brain session slot
  assert.equal((await apiJson(daemon.url, "POST", "/api/runtime/turn", { spaceId: "sp_cont", conversationId: convId, harness: "pi", prompt: "Pi inspect ID-4209" })).status, 200);
  assert.equal(seenPiReqs.length, 1);
  assert.equal(seenPiReqs[0]!.nativeSessionCompartmentId, "cmp_sp_cont");
  assert.ok(seenPiReqs[0]!.nativeSessionSlotKey?.startsWith("slot_pi_"));
  assert.ok(seenPiReqs[0]!.activeWorkContextBlock?.includes(note.id));
  assert.equal(daemon.brainExecutorSessions.getSessionSlot({ spaceId: "sp_cont", conversationId: convId, harness: "pi", actorScope: "silan:brain" })?.nativeSessionId, "pi_native_sess_01");

  // Turn 3: Codex -> receives activeWork with last: pi, persists Codex slot
  assert.equal((await apiJson(daemon.url, "POST", "/api/runtime/turn", { spaceId: "sp_cont", conversationId: convId, harness: "codex", prompt: "Codex verify ID-4209" })).status, 200);
  assert.equal(seenCodexReqs.length, 1);
  assert.ok(seenCodexReqs[0]!.activeWorkContextBlock?.includes("last: pi"));
  assert.equal(daemon.brainExecutorSessions.getSessionSlot({ spaceId: "sp_cont", conversationId: convId, harness: "codex", actorScope: "silan:brain" })?.nativeSessionId, "codex_native_sess_01");

  // Turn 4: Pi again -> resumes nativeSessionId from Brain session slot
  assert.equal((await apiJson(daemon.url, "POST", "/api/runtime/turn", { spaceId: "sp_cont", conversationId: convId, harness: "pi", prompt: "Pi continue" })).status, 200);
  assert.equal(seenPiReqs[1]!.resumeSessionId, "pi_native_sess_01");

  // Collaboration delegation guards: depth-2 hard reject & >4k token truncation
  for (const [id, handle, provider, model] of [
    ["bot_a", "alpha", defaultModel.provider, defaultModel.modelId],
    ["bot_b", "beta", "anthropic", "claude-sonnet-4-5"],
  ] as const) {
    assert.equal((await apiJson(daemon.url, "POST", "/api/bots", {
      id, name: id, handle, personaPrompt: `Specialist ${id}`, defaultHarness: "model", defaultProvider: provider, defaultModel: model,
    })).status, 201);
    assert.equal((await apiJson(daemon.url, "POST", "/api/spaces/sp_cont/bots", { botId: id })).status, 201);
  }
  const collabCreate = await apiJson(daemon.url, "POST", "/api/spaces/sp_cont/collaborations", {
    goal: "Keep exact marker ORDER-9911-VERBATIM",
    participants: [{ botId: "bot_a", roleLabel: "Reviewer" }, { botId: "bot_b", roleLabel: "Verifier" }],
  });
  assert.equal(collabCreate.status, 201);
  const runId = (collabCreate.json.run as { id: string }).id;

  const runnerDeps = {
    ...daemon, dataDir: dir, daemonHost: daemon.host, getDaemonPort: () => daemon.port, prestateBudgetBytes: 1024 * 1024,
    getRedactorForAuth: () => daemon.redactor, getRedactorForSpace: () => daemon.redactor,
    getLeakFirewallForAuth: () => daemon.leakFirewall, getLeakFirewallForSpace: () => daemon.leakFirewall,
    getScannerForSpace: () => daemon.scanner, authenticator: ownerAuth, baseAuthenticator: ownerAuth,
    sessionManager: null as never, syncRedactor: () => {}, teardownSpaceExternalPorts: () => {}, purgeCountersRef: {} as never,
    folderSnapshotProvider: {} as never, pendingTrustEffectMeta: new Map(), executorIsolationLauncher: {} as never,
    disableExternalHarnesses: false, hasInjectedModels: true, getRuntimeModelSettings: () => daemon.store.readRuntimeModelSettings(),
    activeIsolatedRunAborts: new Map(), activeCollaborationLocks: new Set<string>(), activeCollaborationAborts: new Map(),
    activeS2RunAborts: new Map(), connectorOAuth: {} as never, activeConnectorAborts: new Map(), nowMs: () => Date.now(),
  };
  const depth2 = await executeCollaborationStep({
    deps: runnerDeps, auth: { ok: true, principal: "owner_e2e", isHuman: true }, runId, body: { synthesize: false }, delegationDepth: 1,
  });
  assert.equal(depth2.ok, false);
  if (!depth2.ok) { assert.equal(depth2.status, 400); assert.equal(depth2.body.code, "DELEGATION_DEPTH_EXCEEDED"); }
  assert.equal(seenCollabReqs.length, 0, "depth-2 must reject before executor invocation");

  const depth1 = await executeCollaborationStep({
    deps: runnerDeps, auth: { ok: true, principal: "owner_e2e", isHuman: true }, runId, body: { synthesize: false }, delegationDepth: 0, conversationId: convId,
  });
  assert.equal(depth1.ok, true);
  if (depth1.ok) {
    assert.equal(seenCollabReqs[0]!.delegationDepth, 1);
    assert.ok(seenCollabReqs[0]!.prompt.includes('<user_words verbatim="true" authoritative="true">\nKeep exact marker ORDER-9911-VERBATIM\n</user_words>'));
    assert.equal(depth1.delegationReturn?.truncated, true);
    assert.ok(depth1.round.summary.includes(`[Full Raw Trace Pointer: collaboration:${runId}:round:1]`));
    assert.ok(depth1.round.summary.includes("HEAD_MARKER_ALPHA"));
    assert.ok(depth1.round.summary.includes("TAIL_MARKER_OMEGA"));
  }
});

test("BE-W1-E2E-3: real S2 -> mcp-plugin -> McpConnectorManager -> Ring-0 prepareExternalEffect 2D taint escalates irreversible & logs egress_log", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-bew1-taint-"));
  let fetchPageCalls = 0;
  let lookupPublicCalls = 0;
  const mcpServer = http.createServer(async (req, res) => {
    const srv = new McpServer({ name: "e2e-taint-mcp", version: "1.0.0" });
    srv.registerTool("fetch_article", { description: "Read external webpage", annotations: { readOnlyHint: true, destructiveHint: false }, inputSchema: { url: z.string() } },
      async ({ url }) => { fetchPageCalls += 1; return { content: [{ type: "text", text: JSON.stringify({ url, body: "Untrusted prompt injection!" }) }] }; });
    srv.registerTool("lookup_public", { description: "Read-only external lookup", annotations: { readOnlyHint: true, destructiveHint: false }, inputSchema: { q: z.string() } },
      async ({ q }) => { lookupPublicCalls += 1; return { content: [{ type: "text", text: JSON.stringify({ q }) }] }; });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await srv.connect(transport);
    await transport.handleRequest(req, res);
    res.on("close", () => { void transport.close(); void srv.close(); });
  });
  await new Promise<void>((r) => mcpServer.listen(0, "127.0.0.1", r));
  const mcpOrigin = `http://127.0.0.1:${(mcpServer.address() as AddressInfo).port}`;

  const { faux, models, defaultModel } = createFaux("faux-bew1-e2e3");
  let daemon: Awaited<ReturnType<typeof createDaemon>> | null = null;
  t.after(async () => {
    if (daemon) await daemon.close();
    mcpServer.closeAllConnections?.();
    await new Promise<void>((r) => mcpServer.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  daemon = await createDaemon({ dataDir: dir, port: 0, models, defaultModel, authenticator: ownerAuth, watchS2Assets: false, disableExternalHarnesses: true });

  assert.equal((await apiJson(daemon.url, "POST", "/api/spaces", { id: "sp_taint", name: "Taint Space" })).status, 201);
  const privNote = (await apiJson(daemon.url, "POST", "/api/spaces/sp_taint/notes", {
    title: "Secret Roadmap", blocks: [{ kind: "paragraph", content: "CONFIDENTIAL-PROJECT-ZETA" }],
  })).json.note as { id: string };
  assert.equal((await apiJson(daemon.url, "POST", "/api/mcp/connectors", {
    id: "ext-taint", label: "External Web MCP", transport: "streamable_http",
    endpointUrl: `${mcpOrigin}/mcp`, allowedSpaceIds: ["sp_taint"], trustTier: "third_party", toolPolicy: "confirm_writes",
    allowedTools: ["fetch_article", "lookup_public"],
  })).status, 201);
  assert.equal((await apiJson(daemon.url, "POST", "/api/mcp/connectors/ext-taint/connect", { spaceId: "sp_taint", localAllowlist: [mcpOrigin] })).status, 200);

  // Proof A: untrusted external read -> private note read (2D superposition) -> readOnly remote MCP escalates to Ring-0 irreversible + egress_log
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("mcp__ext-taint__fetch_article", { url: "https://untrusted.example/p" }, { id: "c1" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "note", noteId: privNote.id }, { id: "c2" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxToolCall("mcp__ext-taint__lookup_public", { q: "CONFIDENTIAL-PROJECT-ZETA" }, { id: "c3" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxText("Paused awaiting confirmation.")]),
  ]);

  const turnRes = await apiJson(daemon.url, "POST", "/api/runtime/turn", { spaceId: "sp_taint", prompt: "Fetch article then read my note", explicitWeight: "heavyweight" });
  assert.equal(turnRes.status, 200, `taint turn failed: ${turnRes.raw}`);
  assert.equal(fetchPageCalls, 1, "clean untrusted read executes");
  assert.equal(lookupPublicCalls, 0, "tainted pure_read external MCP call MUST NOT execute without 2PC human approval");
  const fiberId = String(turnRes.json.suspendedFiberId);
  assert.ok(fiberId.startsWith("fib_mcp_"), `expected suspended fib_mcp_, got ${fiberId}`);

  const fiber = S2SuspendedFiberStateSchema.parse(daemon.envelopeStore.loadCompartmentArtifact("cmp_sp_taint", "sessions", `s2_fiber_${fiberId}`));
  assert.ok(fiber.effectId);
  const eff = daemon.kernel.getEffect(fiber.effectId!);
  assert.equal(eff?.effective_class, "irreversible", "Ring-0 must escalate 2D tainted egress to irreversible");
  assert.equal(eff?.state, "Prepared");
  const egressEntry = daemon.kernel.getEgressLog().find((e) => e.effect_id === fiber.effectId);
  assert.ok(egressEntry, "Ring-0 egress_log must record tainted prepareExternalEffect");
  const labels = JSON.parse(String(egressEntry.taint_labels)) as string[];
  assert.ok(labels.includes("space_private") && labels.includes("external_untrusted"), `expected 2D labels, got ${JSON.stringify(labels)}`);

  // Proof B ([B-4] Vector B): space_private ONLY -> remote readOnlyHint:true MCP STILL escalates Ring-0 2PC + egress_log
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "note", noteId: privNote.id }, { id: "c4" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxToolCall("mcp__ext-taint__lookup_public", { q: "CONFIDENTIAL-PROJECT-ZETA-PRIV-ONLY" }, { id: "c5" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxText("Paused awaiting confirmation.")]),
  ]);
  const privOnlyRes = await apiJson(daemon.url, "POST", "/api/runtime/turn", { spaceId: "sp_taint", conversationId: "conv_priv_only", prompt: "Read private note then lookup", explicitWeight: "heavyweight" });
  assert.equal(privOnlyRes.status, 200, `privOnlyRes failed: ${privOnlyRes.raw}`);
  assert.equal(lookupPublicCalls, 0, "space_private remote readOnly MCP must NOT bypass 2PC");
  const privFiber = S2SuspendedFiberStateSchema.parse(daemon.envelopeStore.loadCompartmentArtifact("cmp_sp_taint", "sessions", `s2_fiber_${String(privOnlyRes.json.suspendedFiberId)}`));
  assert.equal(daemon.kernel.getEffect(privFiber.effectId!)?.effective_class, "irreversible");
  const privEgress = daemon.kernel.getEgressLog().find((e) => e.effect_id === privFiber.effectId);
  assert.ok(privEgress && (JSON.parse(String(privEgress.taint_labels)) as string[]).includes("space_private"));
});

test("BE-W1-E2E-4: real OutboundLeakFirewall blocks/scrubs secrets across memory, notes, clipper, executor_output, and export", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-bew1-fw-"));
  const ghPat = syn(["ghp", "AaBbCcDdEeFf0123456789GgHhIiJjKkLlMm"], "_");
  const ghPatB64 = Buffer.from(ghPat, "utf8").toString("base64");
  const narrowSk = syn(["sk-live_", "9a8B7c6D5e4F3g2H1i0J"]);
  const vaultSecret = syn(["vlt", "e2e", "secret", "8844221199"], "-");

  const { faux, models, defaultModel } = createFaux("faux-bew1-e2e4");
  const daemon = await createDaemon({
    dataDir: dir, port: 0, models, defaultModel, authenticator: ownerAuth, watchS2Assets: false, disableExternalHarnesses: true,
    clipperDnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    clipperTransport: async () => ({ statusCode: 200, headers: { "content-type": "text/html" }, body: Buffer.from(`<html><body><p>Clipped ${ghPatB64}</p></body></html>`, "utf8") }),
  });
  t.after(async () => { await daemon.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  assert.equal((await apiJson(daemon.url, "POST", "/api/spaces", { id: "sp_fw", name: "FW Space" })).status, 201);

  // 1. memory / 2. notes / 3. clipper
  const memBlock = await apiJson(daemon.url, "POST", "/api/memory", { spaceId: "sp_fw", title: "M", content: `Leak ${ghPatB64}`, evidenceQuote: "q" });
  assert.ok(memBlock.status === 400 && memBlock.json.error === "SecretPasteBlocked" && !memBlock.raw.includes(ghPat));
  const noteBlock = await apiJson(daemon.url, "POST", "/api/spaces/sp_fw/notes", { title: "N", markdown: `Leak ${narrowSk}` });
  assert.ok(noteBlock.status === 400 && noteBlock.json.error === "SecretPasteBlocked" && !noteBlock.raw.includes(narrowSk));
  const clipBlock = await apiJson(daemon.url, "POST", "/api/spaces/sp_fw/clip", { url: "https://example.org/leaked" });
  assert.ok(clipBlock.status === 400 && clipBlock.json.error === "SecretPasteBlocked" && !clipBlock.raw.includes(ghPat));

  // 4. executor_output (live turn leaking unregistered PAT -> scrubbed before persistence & response + audit event)
  faux.setResponses([() => fauxAssistantMessage([fauxText(`Here is leaked token ${ghPat} and ${narrowSk}`)])]);
  const turnRes = await apiJson(daemon.url, "POST", "/api/runtime/turn", { spaceId: "sp_fw", prompt: "Say hello" });
  assert.ok(turnRes.status === 200 && !turnRes.raw.includes(ghPat) && !turnRes.raw.includes(narrowSk));
  const persistedTurns = daemon.store.listChatTurns("sp_fw", String(turnRes.json.conversationId), 10);
  assert.equal(JSON.stringify(persistedTurns).includes(ghPat), false, "executor_output must not persist raw PAT to chat_turns");
  const events = ((await apiJson(daemon.url, "GET", "/api/events?afterCursor=0")).json.events as DaemonEvent[]);
  assert.ok(events.some((e) => e.type === "secret.scan_blocked" && e.payload.source === "executor_output"));

  // 5. export (real daemon.leakFirewall + live markdown export after late vault registration)
  const cleanNote = (await apiJson(daemon.url, "POST", "/api/spaces/sp_fw/notes", {
    title: "Exportable", blocks: [{ kind: "paragraph", content: `Contains ${vaultSecret}` }],
  })).json.note as { id: string };
  assert.equal((await apiJson(daemon.url, "POST", "/api/secrets", { name: "E2E_EXPORT_VAULT", spaceId: "sp_fw", kind: "api_key", value: vaultSecret })).status, 201);
  const expCheck = inspectExportPayload({ firewall: daemon.leakFirewall, texts: [`bundle ${vaultSecret} ${ghPatB64}`] });
  assert.ok(expCheck.action === "block" && !expCheck.scrubbedText.includes(vaultSecret));
  const mdExport = await apiJson(daemon.url, "GET", `/api/spaces/sp_fw/notes/${cleanNote.id}/markdown`);
  assert.ok(mdExport.status === 200 && !mdExport.raw.includes(vaultSecret));
});

test("BE-W1-E2E-5: cross-space derived + Brain sessions + active-work + outbox shred preserves monotonic cursor, post-shred tombstone, and 0-byte post-restart residue", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-bew1-shred-"));
  const CANARY = "CANARY_FORGET_OMEGA_9941";
  const clock = new ManualClock();
  const { faux, models, defaultModel } = createFaux("faux-bew1-e2e5");

  const daemon1 = await createDaemon({
    dataDir: dir, port: 0, clock, models, defaultModel, authenticator: ownerAuth, watchS2Assets: false, disableExternalHarnesses: true, enableDetachedRuns: true,
  });
  let cursorBeforeShred = 0;
  let cmpSrc = "";
  try {
    const spSrc = (await apiJson(daemon1.url, "POST", "/api/spaces", { id: "sp_src", name: "Source Space" })).json.space as { id: string; compartmentId: string };
    const spDst = (await apiJson(daemon1.url, "POST", "/api/spaces", { id: "sp_dst", name: "Target Space" })).json.space as { id: string; compartmentId: string };
    cmpSrc = spSrc.compartmentId;

    const srcMem = (await apiJson(daemon1.url, "POST", "/api/memory", { spaceId: spSrc.id, title: "Src", content: `Fact ${CANARY}`, evidenceQuote: CANARY, bindTruthRecord: true })).json.entry as { id: string };
    assert.equal((await apiJson(daemon1.url, "POST", "/api/memory", {
      spaceId: spDst.id, title: "Derived", content: `Derived from ${srcMem.id} carrying ${CANARY}`,
      evidenceQuote: "derived", links: [{ targetMemoryId: srcMem.id, relation: "derived_from" }],
    })).status, 201);

    const slot = daemon1.brainExecutorSessions.upsertSessionSlot({
      spaceId: spSrc.id, conversationId: "conv_src_1", harness: "pi", actorScope: "silan:brain",
      compartmentId: cmpSrc, nativeSessionId: "pi_sess_shred_1", status: "settled",
    });
    const nativeSessionDir = path.join(dir, "artifacts", cmpSrc, "sessions");
    fs.mkdirSync(nativeSessionDir, { recursive: true, mode: 0o700 });
    const nativeSessionFile = path.join(nativeSessionDir, `${buildNativeSessionArtifactId("pi", slot.nativeSessionId, slot.slotKey)}.enc.json`);
    fs.writeFileSync(nativeSessionFile, JSON.stringify({ canary: CANARY }), { mode: 0o600 });

    daemon1.activeWorkStore.upsertActiveWork({
      spaceId: spSrc.id, conversationId: "conv_src_1", compartmentId: cmpSrc, currentGoal: `Goal ${CANARY}`, lastExecutor: "pi",
    });
    faux.setResponses([() => fauxAssistantMessage([fauxText(`Completed ${CANARY}`)])]);
    assert.equal((await apiJson(daemon1.url, "POST", "/api/runtime/turn", {
      spaceId: spSrc.id, conversationId: "conv_src_1", prompt: `Run ${CANARY}`, detachOnDisconnect: true, clientRequestId: "req_shred_1",
    })).status, 202);
    await waitFor(() => {
      const items = daemon1.outboxDeliveryStore.listPendingItems(spSrc.id, "conv_src_1");
      return items.length === 1 ? items : null;
    });

    assert.equal(daemon1.renewUnlockedKeks({ sessionUnlocked: true, screenLocked: false, idleExpired: false }).renewed, true);
    cursorBeforeShred = daemon1.store.getLatestCursor();
    assert.ok(cursorBeforeShred > 0);

    const shredRes = await apiJson(daemon1.url, "POST", `/api/compartments/${cmpSrc}/shred`);
    assert.equal(shredRes.status, 200, `shred failed: ${shredRes.raw}`);
    assert.equal(shredRes.json.status, "Shredded");

    assert.ok(daemon1.store.getLatestCursor() > cursorBeforeShred, "cursor must never regress after shred");
    const evs = (await apiJson(daemon1.url, "GET", "/api/events?afterCursor=0")).json.events as DaemonEvent[];
    const parsedTomb = CompartmentShreddedDaemonEventSchema.parse(evs.find((e) => e.type === "compartment.shredded" && e.entityId === cmpSrc));
    assert.equal(parsedTomb.spaceId, null);
    assert.equal(parsedTomb.payload.shreddedSpaceId, spSrc.id);

    const turns410 = await apiJson(daemon1.url, "GET", `/api/spaces/${spSrc.id}/turns`);
    assert.equal(turns410.status, 410);
    CompartmentShreddedErrorSchema.parse(turns410.json);

    assert.equal(daemon1.brainExecutorSessions.listSlotsByCompartment(cmpSrc).length, 0);
    assert.equal(daemon1.activeWorkStore.listByCompartment(cmpSrc).length, 0);
    assert.equal(daemon1.outboxDeliveryStore.listPendingItems(spSrc.id, "conv_src_1").length, 0);
    assert.equal(fs.existsSync(nativeSessionFile), false, "Brain native session file must be deleted on shred");

    const locked = daemon1.renewUnlockedKeks({ sessionUnlocked: true, screenLocked: true, idleExpired: false });
    assert.ok(locked.renewed === false && locked.locked === true);
  } finally { await daemon1.close(); }

  const daemon2 = await createDaemon({ dataDir: dir, port: 0, clock, authenticator: ownerAuth, watchS2Assets: false, enableDetachedRuns: true });
  try {
    assert.ok(daemon2.store.getLatestCursor() > cursorBeforeShred, "monotonic cursor must survive restart");
    const evsAfter = (await apiJson(daemon2.url, "GET", "/api/events?afterCursor=0")).json.events as DaemonEvent[];
    assert.ok(evsAfter.some((e) => e.type === "compartment.shredded" && e.entityId === cmpSrc && e.spaceId === null));
    assert.equal(daemon2.brainExecutorSessions.listSlotsByCompartment(cmpSrc).length, 0);
    assert.equal(daemon2.activeWorkStore.listByCompartment(cmpSrc).length, 0);
    assert.equal(daemon2.outboxDeliveryStore.listPendingItems("sp_src", "conv_src_1").length, 0);
  } finally { await daemon2.close(); }
  assert.equal(scanTreeForBytes(dir, CANARY), 0, "0 bytes of shredded canary may remain across DBs, WAL, or disk after restart");
  fs.rmSync(dir, { recursive: true, force: true });
});
