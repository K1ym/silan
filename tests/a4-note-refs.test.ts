import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createDaemon, type DaemonAuthContext } from "../apps/daemon/src/index.ts";
import { withTurnRecovery } from "../apps/daemon/src/s2/turn-recovery.ts";
import {
  createBuiltinS2ToolRegistry,
  runS2ToolCall,
  S2ChunkFolder,
  type S2ToolBackend,
} from "../packages/cognition/src/index.ts";
import {
  BatchCoEditManifestSchema,
  S2PersistedTurnTrajectorySchema,
  S2ToolCallTraceSchema,
} from "../packages/contracts/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";
import { createExecContext } from "../packages/vm/src/index.ts";

function makeSpaceCap(kernel: Microkernel, spaceId: string, compartmentId: string) {
  const now = kernel.clock.bootNowMs();
  return {
    id: `cap_a4_${Math.random().toString(36).slice(2, 8)}`,
    issuer: "test",
    subject: "brain",
    compartment: compartmentId,
    allowedActions: [
      { right: "ReadPlain" as const, target: `space:${spaceId}`, purpose: "*", worldScope: "real" as const },
      { right: "Propose" as const, target: `space:${spaceId}`, purpose: "*", worldScope: "real" as const },
      { right: "Commit" as const, target: `space:${spaceId}`, purpose: "*", worldScope: "real" as const },
    ],
    issuedEpoch: kernel.getAuthorityEpoch(),
    execExpiresBootMs: now + 600_000,
    kekExpiresBootMs: now + 600_000,
    worldScope: "real" as const,
    maxDisclosureBits: 0,
  };
}

function createMockBackend(overrides: Partial<S2ToolBackend> = {}): S2ToolBackend {
  return {
    docCatalog: async () => ({ files: [], notes: [] }),
    docReadWindow: async () => ({ noteId: "note_read_only", revision: 9, content: "hello" }),
    docSearch: async () => ({ hits: [] }),
    sandboxCompute: async () => ({ ok: true, stdout: "", stderr: "", exitCode: 0 }),
    notePatchBlocks: async (args) => ({
      noteId: args.noteId,
      revision: args.baseRevision + 1,
      title: "Draft",
      blockCount: 1,
    }),
    filesPatchBatch: async () => ({ status: "committed", batchId: "batch_1", summary: "ok" }),
    verifyRecipe: async () => ({ ok: true }),
    requestConfirmation: async () => ({ suspended: true, fiberId: "fiber_1", summary: "confirm" }),
    ...overrides,
  };
}

function createA4DaemonHarness(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a4-"));
  const mount = path.join(dir, "workspace");
  fs.mkdirSync(mount);
  const faux = fauxProvider({ api: "openai-responses", provider: "faux-a4" });
  const models = createModels();
  models.setProvider(faux.provider);

  const open = () =>
    createDaemon({
      dataDir: path.join(dir, "data"),
      port: 0,
      models,
      disableExternalHarnesses: true,
      watchS2Assets: false,
      defaultModel: { provider: faux.provider.id, modelId: faux.models[0].id },
      authenticator({ authorization }): DaemonAuthContext {
        if (authorization === "Bearer owner") return { ok: true, principal: "editor", isHuman: true };
        if (authorization === "Bearer other") return { ok: true, principal: "other", isHuman: true };
        if (authorization === "Bearer scoped") return { ok: true, principal: "editor", isHuman: true, spaceId: "winter" };
        if (authorization === "Bearer anon") return { ok: true, principal: "anonymous", isHuman: true };
        if (authorization === "Bearer bot") return { ok: true, principal: "editor", isHuman: false, spaceId: "winter" };
        return { ok: false };
      },
    });

  let daemon: Awaited<ReturnType<typeof open>>;
  t.after(async () => {
    try {
      await daemon?.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const start = async () => {
    daemon = await open();
    return daemon;
  };
  const restart = async () => {
    await daemon.close();
    daemon = await open();
    return daemon;
  };
  async function rawApi(method: "GET" | "POST" | "PATCH" | "DELETE", route: string, body?: unknown, token = "owner") {
    const res = await fetch(daemon.url + route, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    });
    return { status: res.status, ok: res.ok, json: await res.json() };
  }
  async function api(route: string, body?: unknown, token = "owner", status?: number) {
    const res = await rawApi(body !== undefined ? "POST" : "GET", route, body, token);
    assert.ok(status === undefined ? res.ok : res.status === status, JSON.stringify(res));
    return res.json;
  }

  return { dir, mount, faux, start, restart, rawApi, api, get daemon() { return daemon; } };
}

test("A4-BE-1: S2 middleware writes noteId/noteRevision ONLY on committed ok note_patch_blocks", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a4-mw-"));
  const kernel = new Microkernel({ dir });
  t.after(() => {
    kernel.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const registry = createBuiltinS2ToolRegistry();
  const mountedTools = registry.listDescriptors();
  const mountedToolMap = new Map(mountedTools.map((d) => [d.name, d]));
  const cap = makeSpaceCap(kernel, "sp_1", "cmp_sp_1");

  const execOne = async (
    name: string,
    args: Record<string, unknown>,
    backend: S2ToolBackend,
    middlewares?: Parameters<typeof runS2ToolCall>[0]["middlewares"],
  ) => {
    const ac = new AbortController();
    const res = await runS2ToolCall({
      call: { id: `call_${name}_${Math.random().toString(36).slice(2, 6)}`, name, arguments: args },
      stepIndex: 0,
      callSignal: ac.signal,
      runId: "run_1",
      spaceId: "sp_1",
      compartmentId: "cmp_sp_1",
      targetResource: "space:sp_1",
      registry,
      middlewares,
      env: {
        backend,
        folder: new S2ChunkFolder(),
        mountedToolMap,
        mountedTools,
        authorizedToolMap: mountedToolMap,
      },
      nowMs: () => 1000,
    })(createExecContext(kernel, cap, 32));
    return res.value;
  };

  const validPatchArgs = {
    noteId: "note_1",
    baseRevision: 1,
    operations: [{ op: "insert", kind: "paragraph", content: "Updated paragraph" }],
  };

  // 1. Committed ok note_patch_blocks writes noteId & noteRevision and passes strict Zod schema
  const okOut = await execOne("note_patch_blocks", validPatchArgs, createMockBackend());
  assert.equal(okOut.trace.status, "ok");
  assert.equal(okOut.trace.noteId, "note_1");
  assert.equal(okOut.trace.noteRevision, 2);
  assert.deepEqual(S2ToolCallTraceSchema.parse(okOut.trace), okOut.trace);

  // 2. Legacy trace without noteId/noteRevision still parses cleanly
  const legacyTrace = S2ToolCallTraceSchema.parse({
    stepIndex: 0,
    callId: "c_legacy",
    toolName: "note_patch_blocks",
    effectClass: "reversible",
    status: "ok",
    durationMs: 4,
    compacted: false,
  });
  assert.equal(legacyTrace.noteId, undefined);
  assert.equal(legacyTrace.noteRevision, undefined);

  // 3. Throwing backend -> error status, zero noteId/noteRevision
  const errOut = await execOne(
    "note_patch_blocks",
    validPatchArgs,
    createMockBackend({
      notePatchBlocks: async () => {
        throw new Error("RevisionConflictError: stale");
      },
    }),
  );
  assert.equal(errOut.trace.status, "error");
  assert.equal(errOut.trace.noteId, undefined);
  assert.equal(errOut.trace.noteRevision, undefined);

  // 4. Blocked by middleware -> zero noteId/noteRevision
  const blockedOut = await execOne("note_patch_blocks", validPatchArgs, createMockBackend(), [
    { name: "deny-all", beforeToolCall: () => ({ allow: false, reason: "denied" }) },
  ]);
  assert.equal(blockedOut.trace.status, "blocked");
  assert.equal(blockedOut.trace.noteId, undefined);
  assert.equal(blockedOut.trace.noteRevision, undefined);

  // 5. Soft-failure payloads (`ok: false`, `error`, `status: "staged"`, invalid revision) -> zero noteId/noteRevision
  for (const badPayload of [
    { ok: false, noteId: "note_1", revision: 2 },
    { error: "conflict", noteId: "note_1", revision: 2 },
    { status: "staged", noteId: "note_1", revision: 2 },
    { noteId: "note_1", revision: 0 },
    { ok: true },
  ]) {
    const softOut = await execOne(
      "note_patch_blocks",
      validPatchArgs,
      createMockBackend({ notePatchBlocks: async () => badPayload }),
    );
    assert.equal(softOut.trace.noteId, undefined, JSON.stringify(badPayload));
    assert.equal(softOut.trace.noteRevision, undefined, JSON.stringify(badPayload));
  }

  // 6. Read tool returning `{ noteId, revision }` NEVER writes noteId/noteRevision
  const readOut = await execOne(
    "doc_read_window",
    { targetKind: "note", noteId: "note_read_only" },
    createMockBackend(),
  );
  assert.equal(readOut.trace.status, "ok");
  assert.equal(readOut.trace.noteId, undefined);
  assert.equal(readOut.trace.noteRevision, undefined);
});

test("A4-BE-2: direct note_patch_blocks multi-write -> edit preserving surface -> restart re-entry -> re-read", async (t) => {
  const h = createA4DaemonHarness(t);
  await h.start();
  const { api, rawApi, faux } = h;
  const { space } = await api("/api/spaces", { id: "winter", name: "冬季刊" });

  const surfaceContent = JSON.stringify({
    version: 1,
    kind: "quote_table",
    title: "印厂报价",
    rows: [{ vendor: "A", unitPrice: 12 }],
  });
  const createdA = await api("/api/spaces/winter/notes", {
    title: "封面核对稿",
    blocks: [
      { id: "blk_date", kind: "paragraph", content: "周五打样" },
      { id: "blk_surface", kind: "surface", content: surfaceContent },
    ],
  });
  const noteA = createdA.note;
  const createdB = await api("/api/spaces/winter/notes", {
    title: "印厂对比",
    blocks: [{ id: "blk_b1", kind: "paragraph", content: "初版对比" }],
  });
  const noteB = createdB.note;

  // Turn 1: write noteA (rev 1->2), noteB (rev 1->2), fail stale write on noteB, write noteA again (rev 2->3)
  faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "note_patch_blocks",
            {
              noteId: noteA.id,
              baseRevision: 1,
              operations: [{ op: "insert", afterBlockId: "blk_surface", kind: "paragraph", content: "Silan 初次整理" }],
            },
            { id: "call_a1" },
          ),
          fauxToolCall(
            "note_patch_blocks",
            {
              noteId: noteB.id,
              baseRevision: 1,
              operations: [{ op: "insert", afterBlockId: "blk_b1", kind: "paragraph", content: "Silan 对比补充" }],
            },
            { id: "call_b1" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "note_patch_blocks",
            {
              noteId: noteB.id,
              baseRevision: 1, // stale -> fails!
              operations: [{ op: "insert", kind: "paragraph", content: "should fail" }],
            },
            { id: "call_b_fail" },
          ),
          fauxToolCall(
            "note_patch_blocks",
            {
              noteId: noteA.id,
              baseRevision: 2,
              operations: [{ op: "insert", kind: "paragraph", content: "Silan 第二次修订" }],
            },
            { id: "call_a2" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    () => fauxAssistantMessage([fauxText("已更新封面核对稿与印厂对比。")]),
  ]);

  const turn1 = await api("/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "issue",
    prompt: "整理封面核对稿和印厂对比",
    explicitWeight: "heavyweight",
  });
  const patchTraces = (turn1.s2Trace?.toolCalls ?? []).filter((c: { toolName: string }) => c.toolName === "note_patch_blocks");
  assert.equal(patchTraces.length, 4);
  assert.equal(patchTraces[0].status, "ok");
  assert.equal(patchTraces[0].noteId, noteA.id);
  assert.equal(patchTraces[0].noteRevision, 2);
  assert.equal(patchTraces[1].status, "ok");
  assert.equal(patchTraces[1].noteId, noteB.id);
  assert.equal(patchTraces[1].noteRevision, 2);
  assert.equal(patchTraces[2].status, "error");
  assert.equal(patchTraces[2].noteId, undefined);
  assert.equal(patchTraces[2].noteRevision, undefined);
  assert.equal(patchTraces[3].status, "ok");
  assert.equal(patchTraces[3].noteId, noteA.id);
  assert.equal(patchTraces[3].noteRevision, 3);

  // Ordinary history endpoint stays backward compatible (no touchedNotes / recovery)
  const ordinary = (await api("/api/spaces/winter/turns?conversationId=issue")).turns[0];
  assert.equal("touchedNotes" in ordinary, false);
  assert.equal("recovery" in ordinary, false);

  // Re-entry with includeRecovery=1 returns deduplicated order-preserved touchedNotes with latest revision
  const recovered = (await api("/api/spaces/winter/turns?conversationId=issue&includeRecovery=1")).turns[0];
  assert.deepEqual(recovered.touchedNotes, [
    { noteId: noteA.id, title: "封面核对稿", spaceId: "winter", spaceName: "冬季刊", revision: 3, source: "note_patch_blocks" },
    { noteId: noteB.id, title: "印厂对比", spaceId: "winter", spaceName: "冬季刊", revision: 2, source: "note_patch_blocks" },
  ]);

  // Unauthorized / non-owner callers NEVER receive touchedNotes
  for (const principal of ["other", "scoped", "anon", "bot"]) {
    const res = await api("/api/spaces/winter/turns?conversationId=issue&includeRecovery=1", undefined, principal);
    assert.equal(res.turns[0].touchedNotes, undefined, `principal ${principal} must not see touchedNotes`);
  }

  // Human edits noteA -> revision 4 while preserving surface block verbatim
  const editRes = await rawApi("PATCH", `/api/spaces/winter/notes/${noteA.id}`, {
    baseRevision: 3,
    operations: [{ op: "update", blockId: "blk_date", content: "周一打样" }],
  });
  assert.equal(editRes.ok, true, JSON.stringify(editRes));
  assert.equal(editRes.json.note.revision, 4);
  const surfaceAfter = editRes.json.note.blocks.find((b: { id: string }) => b.id === "blk_surface");
  assert.equal(surfaceAfter.kind, "surface");
  assert.equal(surfaceAfter.content, surfaceContent);

  // Survives daemon restart: touchedNotes preserves Turn 1 written revision (3) while live note is rev 4
  await h.restart();
  const afterRestart = (await api("/api/spaces/winter/turns?conversationId=issue&includeRecovery=1")).turns[0];
  assert.deepEqual(afterRestart.touchedNotes, [
    { noteId: noteA.id, title: "封面核对稿", spaceId: "winter", spaceName: "冬季刊", revision: 3, source: "note_patch_blocks" },
    { noteId: noteB.id, title: "印厂对比", spaceId: "winter", spaceName: "冬季刊", revision: 2, source: "note_patch_blocks" },
  ]);

  // Turn 2 re-reads noteA via doc_read_window and sees revision 4 ("周一打样")
  let seenReadPayload = "";
  faux.setResponses([
    () =>
      fauxAssistantMessage(
        [fauxToolCall("doc_read_window", { targetKind: "note", noteId: noteA.id }, { id: "call_r1" })],
        { stopReason: "toolUse" },
      ),
    (ctx) => {
      const tr = ctx.messages.find((m) => m.role === "toolResult" && m.toolCallId === "call_r1");
      seenReadPayload = tr ? JSON.stringify(tr) : "";
      return fauxAssistantMessage([fauxText("已读取最新修订版。")]);
    },
  ]);
  await api("/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "issue",
    prompt: "继续核对封面稿",
    explicitWeight: "heavyweight",
  });
  assert.match(seenReadPayload, /周一打样/);
  assert.match(seenReadPayload, /\\"revision\\":4|"revision":4/);
});

test("A4-BE-3: batch commit/undo filtering and strict server verification against deleted, archived, cross-space, mounted, and excluded notes", async (t) => {
  const h = createA4DaemonHarness(t);
  await h.start();
  const { api, rawApi, faux, mount } = h;
  const { space } = await api("/api/spaces", { id: "winter", name: "冬季刊", mountedFolders: [mount] });
  const { space: otherSpace } = await api("/api/spaces", { id: "other_sp", name: "其他空间" });

  const batchNote = (
    await api("/api/spaces/winter/notes", {
      title: "批次稿件",
      blocks: [{ id: "blk_1", kind: "paragraph", content: "原文" }],
    })
  ).note;

  // Stage a batch touching both a file and batchNote -> pending recovery ONLY, NO touchedNotes!
  faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "联动更新稿件与笔记",
              files: [{ path: "brief.md", newContent: "v1", expectedPreState: { existed: false, sha256: null }, createParents: true }],
              notes: [
                {
                  noteId: batchNote.id,
                  baseRevision: 1,
                  operations: [{ op: "insert", afterBlockId: "blk_1", kind: "paragraph", content: "批次追加" }],
                },
              ],
            },
            { id: "call_batch_1" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
  ]);
  const stagedTurn = await api("/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "batch-conv",
    prompt: "批量修改",
    explicitWeight: "heavyweight",
  });
  assert.ok(stagedTurn.suspendedFiberId);
  const batchId = stagedTurn.batchIds[0];

  // Staged batch MUST NOT expose touchedNotes (preserves exact A2 recovery contract)
  const whileStaged = (await api("/api/spaces/winter/turns?conversationId=batch-conv&includeRecovery=1")).turns[0];
  assert.deepEqual(whileStaged.recovery, { batchId, suspendedFiberId: stagedTurn.suspendedFiberId });
  assert.equal("touchedNotes" in whileStaged, false);

  // Approve batch -> committed -> touchedNotes includes batchNote with revision 2 and source "batch_coedit"
  await api(`/api/spaces/winter/s2/fibers/${stagedTurn.suspendedFiberId}/resume`, { approved: true, continueRun: false });
  const afterCommit = (await api("/api/spaces/winter/turns?conversationId=batch-conv&includeRecovery=1")).turns[0];
  assert.equal(afterCommit.recovery, undefined);
  assert.deepEqual(afterCommit.touchedNotes, [
    { noteId: batchNote.id, title: "批次稿件", spaceId: "winter", spaceName: "冬季刊", revision: 2, source: "batch_coedit" },
  ]);

  // If batch manifest has ambiguousEffectIds > 0, touchedNotes MUST omit it
  const batchKey = `batch_${batchId}`;
  const committedManifest = BatchCoEditManifestSchema.parse(
    h.daemon.envelopeStore.loadCompartmentArtifact(space.compartmentId, "sessions", batchKey),
  );
  h.daemon.envelopeStore.saveCompartmentArtifact(space.compartmentId, "sessions", batchKey, {
    ...committedManifest,
    ambiguousEffectIds: ["eff_ambiguous_1"],
  });
  const withAmbiguous = (await api("/api/spaces/winter/turns?conversationId=batch-conv&includeRecovery=1")).turns[0];
  assert.equal(withAmbiguous.touchedNotes, undefined);
  h.daemon.envelopeStore.saveCompartmentArtifact(space.compartmentId, "sessions", batchKey, committedManifest);

  // Undo batch cleanly -> status "undone", notesRestored=true -> written revision advances to 3 (newRevision + 1)
  const undoRes = await api(`/api/spaces/winter/s2/batches/${batchId}/undo`, {});
  assert.equal(undoRes.status, "undone");
  const afterUndo = (await api("/api/spaces/winter/turns?conversationId=batch-conv&includeRecovery=1")).turns[0];
  assert.deepEqual(afterUndo.touchedNotes, [
    { noteId: batchNote.id, title: "批次稿件", spaceId: "winter", spaceName: "冬季刊", revision: 3, source: "batch_coedit" },
  ]);

  // Create negative-boundary notes:
  // 1) Archived note in same space
  const archivedNote = h.daemon.noteStore.createNote({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    title: "已归档秘密",
    author: "user",
    actorId: "human:editor",
    wikiStatus: "archived",
    blocks: [{ kind: "paragraph", content: "secret archived" }],
  });
  // 2) Cross-space unmounted note (triggers NoteBoundaryError on getNote(id, { spaceId }))
  const foreignUnmounted = h.daemon.noteStore.createNote({
    spaceId: otherSpace.id,
    compartmentId: otherSpace.compartmentId,
    title: "他空间绝密",
    author: "user",
    actorId: "human:editor",
    blocks: [{ kind: "paragraph", content: "foreign" }],
  });
  // 3) Cross-space mounted note (`personal_mountable` owned by otherSpace, mounted into winter!)
  const foreignMounted = h.daemon.noteStore.createNote({
    spaceId: otherSpace.id,
    compartmentId: otherSpace.compartmentId,
    title: "跨空间挂载稿",
    author: "user",
    actorId: "human:editor",
    ownershipMode: "personal_mountable",
    blocks: [{ kind: "paragraph", content: "mounted foreign" }],
  });
  h.daemon.noteStore.mountNote(
    foreignMounted.id,
    [{ spaceId: space.id, spaceCompartmentId: space.compartmentId, mountScope: "page" }],
    "human:editor",
  );
  // Sanity-check: getNote with spaceId DOES return mounted foreign note — proving our strict check is essential!
  assert.equal(h.daemon.noteStore.getNote(foreignMounted.id, { spaceId: space.id })?.spaceId, otherSpace.id);

  // Inject forged/stale noteIds into turn trajectory to prove server strict verification blocks every single one
  const traceKey = `s2_trace_${stagedTurn.turnId}`;
  const origTraj = S2PersistedTurnTrajectorySchema.parse(
    h.daemon.envelopeStore.loadCompartmentArtifact(space.compartmentId, "sessions", traceKey),
  );
  h.daemon.envelopeStore.saveCompartmentArtifact(space.compartmentId, "sessions", traceKey, {
    ...origTraj,
    trace: {
      ...origTraj.trace,
      toolCalls: [
        ...origTraj.trace.toolCalls,
        { stepIndex: 1, callId: "c_del", toolName: "note_patch_blocks", effectClass: "reversible", status: "ok", durationMs: 1, compacted: false, noteId: "note_deleted_404", noteRevision: 2 },
        { stepIndex: 2, callId: "c_arch", toolName: "note_patch_blocks", effectClass: "reversible", status: "ok", durationMs: 1, compacted: false, noteId: archivedNote.id, noteRevision: 1 },
        { stepIndex: 3, callId: "c_for", toolName: "note_patch_blocks", effectClass: "reversible", status: "ok", durationMs: 1, compacted: false, noteId: foreignUnmounted.id, noteRevision: 1 },
        { stepIndex: 4, callId: "c_mnt", toolName: "note_patch_blocks", effectClass: "reversible", status: "ok", durationMs: 1, compacted: false, noteId: foreignMounted.id, noteRevision: 1 },
        { stepIndex: 5, callId: "c_err", toolName: "note_patch_blocks", effectClass: "reversible", status: "error", durationMs: 1, compacted: false, noteId: batchNote.id, noteRevision: 99 },
      ],
    },
  });

  const boundaryChecked = (await api("/api/spaces/winter/turns?conversationId=batch-conv&includeRecovery=1")).turns[0];
  // ONLY batchNote survives (at rev 3 from batch, NOT rev 99 from error call); zero leaked IDs or titles!
  assert.deepEqual(boundaryChecked.touchedNotes, [
    { noteId: batchNote.id, title: "批次稿件", spaceId: "winter", spaceName: "冬季刊", revision: 3, source: "batch_coedit" },
  ]);
  const serialized = JSON.stringify(boundaryChecked);
  assert.equal(serialized.includes("note_deleted_404"), false);
  assert.equal(serialized.includes(archivedNote.id), false);
  assert.equal(serialized.includes("已归档秘密"), false);
  assert.equal(serialized.includes(foreignUnmounted.id), false);
  assert.equal(serialized.includes("他空间绝密"), false);
  assert.equal(serialized.includes(foreignMounted.id), false);
  assert.equal(serialized.includes("跨空间挂载稿"), false);

  // Deleting batchNote removes touchedNotes completely (no empty array, no leaked ID/title)
  const delRes = await rawApi("DELETE", `/api/spaces/winter/notes/${batchNote.id}`);
  assert.equal(delRes.ok, true);
  const afterDelete = (await api("/api/spaces/winter/turns?conversationId=batch-conv&includeRecovery=1")).turns[0];
  assert.equal("touchedNotes" in afterDelete, false);

  // Excluded/forgotten compartment check via direct withTurnRecovery
  const rawTurns = h.daemon.store.listSpaceTurnsPaginated(space.id, { conversationId: "batch-conv", limit: 10 });
  const freshNote = h.daemon.noteStore.createNote({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    title: "即将遗忘",
    author: "user",
    actorId: "human:editor",
    blocks: [{ kind: "paragraph", content: "ephemeral" }],
  });
  h.daemon.envelopeStore.saveCompartmentArtifact(space.compartmentId, "sessions", traceKey, {
    ...origTraj,
    trace: {
      ...origTraj.trace,
      toolCalls: [
        { stepIndex: 0, callId: "c_ok", toolName: "note_patch_blocks", effectClass: "reversible", status: "ok", durationMs: 1, compacted: false, noteId: freshNote.id, noteRevision: 1 },
      ],
    },
  });
  const blockedByExclusion = withTurnRecovery(
    {
      dataDir: path.join(h.dir, "data"),
      kernel: h.daemon.kernel,
      store: h.daemon.store,
      envelopeStore: h.daemon.envelopeStore,
      s2AssetRegistry: h.daemon.s2AssetRegistry,
      noteStore: h.daemon.noteStore,
    },
    space,
    "batch-conv",
    "human:editor",
    rawTurns,
    { excludedBotIds: new Set(), excludedCompartmentIds: new Set([space.compartmentId]) },
  );
  assert.equal(blockedByExclusion[0].touchedNotes, undefined);
});

test("A4-BE-4: continueRun: true preserves prior committed notes across A+B->empty and B->C resume without resurrecting old pause/rejected state", async (t) => {
  const h = createA4DaemonHarness(t);
  await h.start();
  const { api, faux, mount } = h;
  const { space } = await api("/api/spaces", { id: "winter", name: "冬季刊", mountedFolders: [mount] });

  const noteA = (
    await api("/api/spaces/winter/notes", {
      title: "选题总纲 A",
      blocks: [{ id: "blk_a", kind: "paragraph", content: "A 初稿" }],
    })
  ).note;
  const noteB = (
    await api("/api/spaces/winter/notes", {
      title: "批次稿件 B",
      blocks: [{ id: "blk_b", kind: "paragraph", content: "B 初稿" }],
    })
  ).note;
  const noteC = (
    await api("/api/spaces/winter/notes", {
      title: "续跑补充 C",
      blocks: [{ id: "blk_c", kind: "paragraph", content: "C 初稿" }],
    })
  ).note;

  // Case 1: Same turn A (direct note_patch_blocks) + B (files_patch_batch) -> approve with continueRun: true -> empty continuation (text only)
  faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "note_patch_blocks",
            {
              noteId: noteA.id,
              baseRevision: 1,
              operations: [{ op: "insert", afterBlockId: "blk_a", kind: "paragraph", content: "A 修订" }],
            },
            { id: "call_ab_a" },
          ),
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "批改 B 并写 brief",
              files: [{ path: "case1.md", newContent: "case1", expectedPreState: { existed: false, sha256: null }, createParents: true }],
              notes: [
                {
                  noteId: noteB.id,
                  baseRevision: 1,
                  operations: [{ op: "insert", afterBlockId: "blk_b", kind: "paragraph", content: "B 批改" }],
                },
              ],
            },
            { id: "call_ab_b" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    () => fauxAssistantMessage([fauxText("A 与 B 均已落盘完成。")]),
  ]);

  const turnAB = await api("/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv-ab",
    prompt: "改 A 并批改 B",
    explicitWeight: "heavyweight",
  });
  assert.ok(turnAB.suspendedFiberId);

  // Before resume: A is already committed, B is still staged -> only A appears in touchedNotes alongside live recovery
  const preResumeAB = (await api("/api/spaces/winter/turns?conversationId=conv-ab&includeRecovery=1")).turns[0];
  assert.deepEqual(preResumeAB.recovery, { batchId: turnAB.batchIds[0], suspendedFiberId: turnAB.suspendedFiberId });
  assert.deepEqual(preResumeAB.touchedNotes, [
    { noteId: noteA.id, title: "选题总纲 A", spaceId: "winter", spaceName: "冬季刊", revision: 2, source: "note_patch_blocks" },
  ]);

  // Approve with continueRun: true -> continuation does zero tool calls -> s2_trace_<turnId> MUST preserve A + B and clear suspendedFiberId
  const resumeAB = await api(`/api/spaces/winter/s2/fibers/${turnAB.suspendedFiberId}/resume`, {
    approved: true,
    continueRun: true,
  });
  assert.equal(resumeAB.continuationCompleted, true);
  assert.equal(resumeAB.suspendedFiberId, null);

  // Verify persisted s2_trace_ carries zero old suspended status / zero old fiberId
  const persistedAB = S2PersistedTurnTrajectorySchema.parse(
    h.daemon.envelopeStore.loadCompartmentArtifact(space.compartmentId, "sessions", `s2_trace_${turnAB.turnId}`),
  );
  assert.equal(persistedAB.trace.suspendedFiberId, null);
  assert.equal(persistedAB.trace.toolCalls.some((c) => c.status === "suspended" || c.fiberId !== undefined), false);

  // Re-entry after restart finds [A, B] in order with NO resurrected recovery
  await h.restart();
  const postRestartAB = (await api("/api/spaces/winter/turns?conversationId=conv-ab&includeRecovery=1")).turns[0];
  assert.equal(postRestartAB.recovery, undefined);
  assert.deepEqual(postRestartAB.touchedNotes, [
    { noteId: noteA.id, title: "选题总纲 A", spaceId: "winter", spaceName: "冬季刊", revision: 2, source: "note_patch_blocks" },
    { noteId: noteB.id, title: "批次稿件 B", spaceId: "winter", spaceName: "冬季刊", revision: 2, source: "batch_coedit" },
  ]);

  // Case 2: Same turn B (files_patch_batch rev 2->3) -> approve with continueRun: true -> C (note_patch_blocks rev 1->2) + B again (rev 3->4)
  faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "二轮批改 B",
              files: [{ path: "case2.md", newContent: "case2", expectedPreState: { existed: false, sha256: null }, createParents: true }],
              notes: [
                {
                  noteId: noteB.id,
                  baseRevision: 2,
                  operations: [{ op: "insert", afterBlockId: "blk_b", kind: "paragraph", content: "B 二轮批改" }],
                },
              ],
            },
            { id: "call_bc_b" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "note_patch_blocks",
            {
              noteId: noteC.id,
              baseRevision: 1,
              operations: [{ op: "insert", afterBlockId: "blk_c", kind: "paragraph", content: "C 续跑新增" }],
            },
            { id: "call_bc_c" },
          ),
          fauxToolCall(
            "note_patch_blocks",
            {
              noteId: noteB.id,
              baseRevision: 3,
              operations: [{ op: "insert", afterBlockId: "blk_b", kind: "paragraph", content: "B 续跑再修订" }],
            },
            { id: "call_bc_b2" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    () => fauxAssistantMessage([fauxText("B 批改后已继续更新 C 与 B。")]),
  ]);

  const turnBC = await api("/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv-bc",
    prompt: "批改 B 并续跑更新 C",
    explicitWeight: "heavyweight",
  });
  assert.ok(turnBC.suspendedFiberId);

  const resumeBC = await api(`/api/spaces/winter/s2/fibers/${turnBC.suspendedFiberId}/resume`, {
    approved: true,
    continueRun: true,
  });
  assert.equal(resumeBC.continuationCompleted, true);
  assert.equal(resumeBC.suspendedFiberId, null);

  // Re-entry finds [B (deduped latest rev 4), C (rev 2)] in first-seen order
  const postBC = (await api("/api/spaces/winter/turns?conversationId=conv-bc&includeRecovery=1")).turns[0];
  assert.equal(postBC.recovery, undefined);
  assert.deepEqual(postBC.touchedNotes, [
    { noteId: noteB.id, title: "批次稿件 B", spaceId: "winter", spaceName: "冬季刊", revision: 4, source: "note_patch_blocks" },
    { noteId: noteC.id, title: "续跑补充 C", spaceId: "winter", spaceName: "冬季刊", revision: 2, source: "note_patch_blocks" },
  ]);

  // Permissions still enforced for non-owner callers after continueRun: true
  for (const principal of ["other", "scoped", "anon", "bot"]) {
    const resAB = await api("/api/spaces/winter/turns?conversationId=conv-ab&includeRecovery=1", undefined, principal);
    assert.equal(resAB.turns[0].touchedNotes, undefined, `principal ${principal} must not see conv-ab touchedNotes`);
    const resBC = await api("/api/spaces/winter/turns?conversationId=conv-bc&includeRecovery=1", undefined, principal);
    assert.equal(resBC.turns[0].touchedNotes, undefined, `principal ${principal} must not see conv-bc touchedNotes`);
  }

  // Archiving noteB hides noteB from BOTH conv-ab and conv-bc immediately (zero ID/title leaked) while preserving noteA and noteC
  h.daemon.noteStore.applyEdits(noteB.id, {
    baseRevision: 4,
    author: "user",
    actorId: "human:editor",
    spaceId: space.id,
    wikiStatus: "archived",
    operations: [],
  });
  const abAfterArchive = (await api("/api/spaces/winter/turns?conversationId=conv-ab&includeRecovery=1")).turns[0];
  assert.deepEqual(abAfterArchive.touchedNotes, [
    { noteId: noteA.id, title: "选题总纲 A", spaceId: "winter", spaceName: "冬季刊", revision: 2, source: "note_patch_blocks" },
  ]);
  assert.equal(JSON.stringify(abAfterArchive).includes(noteB.id), false);
  const bcAfterArchive = (await api("/api/spaces/winter/turns?conversationId=conv-bc&includeRecovery=1")).turns[0];
  assert.deepEqual(bcAfterArchive.touchedNotes, [
    { noteId: noteC.id, title: "续跑补充 C", spaceId: "winter", spaceName: "冬季刊", revision: 2, source: "note_patch_blocks" },
  ]);
  assert.equal(JSON.stringify(bcAfterArchive).includes(noteB.id), false);

  // Case 3 (negative): Rejecting a staged batch with continueRun: true keeps committed noteA ONLY, never resurrects rejected batch or old fiberId
  faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "note_patch_blocks",
            {
              noteId: noteA.id,
              baseRevision: 2,
              operations: [{ op: "insert", afterBlockId: "blk_a", kind: "paragraph", content: "A 第三版" }],
            },
            { id: "call_rej_a" },
          ),
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "将被拒绝的 C 批改",
              files: [{ path: "case3.md", newContent: "case3", expectedPreState: { existed: false, sha256: null }, createParents: true }],
              notes: [
                {
                  noteId: noteC.id,
                  baseRevision: 2,
                  operations: [{ op: "insert", afterBlockId: "blk_c", kind: "paragraph", content: "不应落盘" }],
                },
              ],
            },
            { id: "call_rej_c" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    () => fauxAssistantMessage([fauxText("已按你的要求取消对 C 的批改。")]),
  ]);

  const turnRej = await api("/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv-rej",
    prompt: "改 A 并拟改 C",
    explicitWeight: "heavyweight",
  });
  assert.ok(turnRej.suspendedFiberId);
  const resumeRej = await api(`/api/spaces/winter/s2/fibers/${turnRej.suspendedFiberId}/resume`, {
    approved: false,
    continueRun: true,
    reason: "不要改 C",
  });
  assert.equal(resumeRej.continuationCompleted, true);
  const afterRej = (await api("/api/spaces/winter/turns?conversationId=conv-rej&includeRecovery=1")).turns[0];
  assert.equal(afterRej.recovery, undefined);
  assert.deepEqual(afterRej.touchedNotes, [
    { noteId: noteA.id, title: "选题总纲 A", spaceId: "winter", spaceName: "冬季刊", revision: 3, source: "note_patch_blocks" },
  ]);
  assert.equal(JSON.stringify(afterRej).includes(noteC.id), false);
});
