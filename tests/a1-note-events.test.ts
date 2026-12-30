import assert, { type AssertPredicate } from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  stageOrExecuteCoEditBatch,
  undoBatchCoEdit,
} from "../packages/cognition/src/index.ts";
import {
  BatchCoEditManifestSchema,
  type DaemonEvent,
  type Space,
} from "../packages/contracts/src/index.ts";
import {
  HumanBlockProtectedError,
  NoteBoundaryError,
  NoteNotFoundError,
  RevisionConflictError,
} from "../packages/notes/src/index.ts";
import { createModelPort, type ModelPort } from "../packages/ports/src/index.ts";
import {
  createDaemon,
  type DaemonAuthContext,
  type DaemonHandle,
  type RouteSafeDaemonDeps,
} from "../apps/daemon/src/index.ts";
import {
  createS2BatchSagaBackend,
  mintSpaceS2Cap,
  recoverIncompleteS2BatchesOnStartup,
} from "../apps/daemon/src/s2/saga-backend.ts";
import { createS2ToolBackend } from "../apps/daemon/src/s2/tool-backend.ts";

const HUMAN_TOKEN = "silan_a1_human_token_0123456789";
const SCOPED_MAIN_TOKEN = "silan_a1_scoped_main_0123456789";
const SCOPED_OTHER_TOKEN = "silan_a1_scoped_other_0123456789";

type NoteUpdatedExpectation = {
  spaceId?: string;
  noteId: string;
  title: string;
  revision: number;
  blockCount: number;
  authorityEpoch?: number;
};

type BatchPayload = { summary: string; files: unknown[]; notes: unknown[] };
type CoEditBatchInput = Parameters<typeof stageOrExecuteCoEditBatch>[0]["input"];
type CoEditBatchBackend = Parameters<typeof stageOrExecuteCoEditBatch>[0]["backend"];
type CoEditBatchCap = Parameters<typeof stageOrExecuteCoEditBatch>[0]["cap"];
type UndoBatchBackend = Parameters<typeof undoBatchCoEdit>[0]["backend"];
type EmitEventArg = Parameters<DaemonHandle["store"]["emitEvent"]>[0];

function sha256(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function existingFilePatch(
  filePath: string,
  oldContent: string,
  newContent: string,
  createParents = true,
) {
  return {
    path: filePath,
    newContent,
    expectedPreState: { existed: true as const, sha256: sha256(oldContent) },
    createParents,
  };
}

function updateBlock(blockId: string, content: string) {
  return { op: "update" as const, blockId, content };
}

function insertParagraph(content: string, afterBlockId?: string) {
  return {
    op: "insert" as const,
    kind: "paragraph" as const,
    content,
    ...(afterBlockId !== undefined ? { afterBlockId } : {}),
  };
}

async function apiJson(
  baseUrl: string,
  token: string,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

function assertLogMatches(log: string | undefined, patterns: readonly RegExp[]): void {
  assert.ok(log !== undefined, "Expected console.error log entry");
  for (const pattern of patterns) {
    assert.match(log, pattern);
  }
}

function withFileWriteFault(
  baseBackend: CoEditBatchBackend,
  onWriteCall: (callIndex: number) => void,
): CoEditBatchBackend {
  let calls = 0;
  return {
    ...baseBackend,
    async writeFileWithEffect(p) {
      calls += 1;
      onWriteCall(calls);
      return baseBackend.writeFileWithEffect(p);
    },
  };
}

async function createNoteEventsEnv<F extends Record<string, string> = Record<string, never>>(
  t: TestContext,
  opts: {
    prefix: string;
    spaceId: string;
    otherSpaceId?: string;
    mountFiles?: F;
    modelPort?: ModelPort;
  },
) {
  const tempDirs: string[] = [];
  const addTempDir = (prefix: string): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };
  let daemon: DaemonHandle | undefined;
  t.after(async () => {
    await daemon?.close();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const dataDir = addTempDir(opts.prefix);
  let mountDir: string | undefined;
  const fileMap: Record<string, string> = {};
  if (opts.mountFiles) {
    mountDir = addTempDir(`${opts.prefix}mnt-`);
    for (const [relPath, content] of Object.entries(opts.mountFiles)) {
      const fullPath = path.join(mountDir, relPath);
      fs.writeFileSync(fullPath, content, "utf8");
      fileMap[relPath] = fullPath;
    }
  }
  const files = fileMap as { [K in keyof F]: string };

  const otherId = opts.otherSpaceId ?? "spc_unused";
  const authenticator = (req: { authorization?: string }): DaemonAuthContext => {
    const raw = req.authorization?.replace(/^Bearer\s+/i, "").trim() ?? "";
    if (raw === HUMAN_TOKEN) return { ok: true, principal: "human:a1", isHuman: true };
    if (raw === SCOPED_MAIN_TOKEN) return { ok: true, principal: "scoped:main", isHuman: true, spaceId: opts.spaceId };
    if (raw === SCOPED_OTHER_TOKEN) return { ok: true, principal: "scoped:other", isHuman: true, spaceId: otherId };
    return { ok: false };
  };

  daemon = await createDaemon({
    dataDir,
    port: 0,
    ...(opts.modelPort ? { modelPort: opts.modelPort } : {}),
    disableExternalHarnesses: true,
    watchS2Assets: false,
    authenticator,
  });

  const api = (method: string, urlPath: string, body?: unknown, token = HUMAN_TOKEN) =>
    apiJson(daemon!.url, token, method, urlPath, body);

  const mainRes = await api("POST", "/api/spaces", {
    id: opts.spaceId,
    name: opts.spaceId,
    ...(mountDir ? { mountedFolders: [mountDir] } : {}),
  });
  assert.equal(mainRes.status, 201);
  const space = daemon.store.getSpace(opts.spaceId)!;

  let otherSpace: Space | undefined;
  if (opts.otherSpaceId) {
    const otherRes = await api("POST", "/api/spaces", { id: opts.otherSpaceId, name: opts.otherSpaceId });
    assert.equal(otherRes.status, 201);
    otherSpace = daemon.store.getSpace(opts.otherSpaceId)!;
  }

  const deps = (overrides?: Partial<RouteSafeDaemonDeps>): RouteSafeDaemonDeps =>
    ({
      dataDir,
      daemonHost: "127.0.0.1",
      getDaemonPort: () => daemon!.port,
      prestateBudgetBytes: 1024 * 1024,
      kernel: daemon!.kernel,
      kekManager: daemon!.kekManager,
      vault: daemon!.vault,
      getRedactorForAuth: () => daemon!.redactor,
      getRedactorForSpace: () => daemon!.redactor,
      getLeakFirewallForAuth: () => daemon!.leakFirewall,
      getLeakFirewallForSpace: () => daemon!.leakFirewall,
      redactor: daemon!.redactor,
      scanner: daemon!.scanner,
      leakFirewall: daemon!.leakFirewall,
      store: daemon!.store,
      memoryStore: daemon!.memoryStore,
      noteStore: daemon!.noteStore,
      commitmentStore: daemon!.commitmentStore,
      marginNoteStore: daemon!.marginNoteStore,
      deliberationSearchStore: daemon!.deliberationSearchStore,
      planStore: daemon!.planStore,
      trustCellStore: daemon!.trustCellStore,
      envelopeStore: daemon!.envelopeStore,
      nowMs: () => Date.now(),
      ...overrides,
    }) as unknown as RouteSafeDaemonDeps;

  const noteEvents = (afterCursor: number, noteId?: string): DaemonEvent[] =>
    daemon!.store
      .getEventsAfter(afterCursor, 500)
      .events.filter((ev) => ev.type === "note.updated" && (noteId === undefined || ev.entityId === noteId));

  const stageBatch = async (body: BatchPayload, spaceId = space.id) => {
    const res = await api("POST", `/api/spaces/${spaceId}/s2/batches`, body);
    assert.equal(res.status, 202);
    return { batchId: String(res.json.batchId), fiberId: String(res.json.fiberId), json: res.json };
  };

  const resumeFiber = (fiberId: string, body: Record<string, unknown>, spaceId = space.id) =>
    api("POST", `/api/spaces/${spaceId}/s2/fibers/${fiberId}/resume`, body);

  const mintBrainCap = (
    allowedRights: Parameters<typeof mintSpaceS2Cap>[0]["allowedRights"],
    capOpts?: { deps?: RouteSafeDaemonDeps; allowFileWrite?: boolean },
  ) =>
    mintSpaceS2Cap({
      deps: capOpts?.deps ?? deps(),
      spaceId: space.id,
      compartmentId: space.compartmentId,
      subject: "brain",
      allowedRights,
      ...(capOpts?.allowFileWrite !== undefined ? { allowFileWrite: capOpts.allowFileWrite } : {}),
    });

  return {
    daemon,
    mountDir,
    files,
    space,
    otherSpace,
    api,
    deps,
    noteEvents,
    stageBatch,
    resumeFiber,
    mintBrainCap,
    cursor: () => daemon!.store.getLatestCursor(),
    getNote: (noteId: string) => daemon!.noteStore.getNote(noteId)!,
    depsWithNoteEmitHook: (onNoteUpdated: (ev: EmitEventArg) => void) => {
      const baseStore = daemon!.store;
      const wrappedStore = Object.assign(Object.create(Object.getPrototypeOf(baseStore)), baseStore, {
        emitEvent: (ev: EmitEventArg) => {
          if (ev.type === "note.updated") onNoteUpdated(ev);
          return baseStore.emitEvent(ev);
        },
      });
      return deps({ store: wrappedStore });
    },
    scopedNoteEvents: async (token: string, afterCursor: number): Promise<DaemonEvent[]> => {
      const res = await api("GET", `/api/events?afterCursor=${afterCursor}`, undefined, token);
      assert.equal(res.status, 200);
      return (res.json.events as DaemonEvent[]).filter((ev) => ev.type === "note.updated");
    },
    editNote: async (noteId: string, baseRevision: number, operations: unknown[], spaceId = space.id) => {
      const res = await api("POST", `/api/spaces/${spaceId}/notes/${noteId}/edits`, { baseRevision, operations });
      assert.equal(res.status, 200);
      return res.json;
    },
    commitBatch: async (body: BatchPayload, spaceId = space.id) => {
      const staged = await stageBatch(body, spaceId);
      const res = await resumeFiber(staged.fiberId, { approved: true }, spaceId);
      assert.equal(res.status, 200);
      assert.equal(res.json.status, "committed");
      return { ...staged, commitJson: res.json };
    },
    undoBatch: (batchId: string, spaceId = space.id) =>
      api("POST", `/api/spaces/${spaceId}/s2/batches/${batchId}/undo`),
    createSilanNote: (id: string, title: string, blockId: string, content: string, targetSpace = space) =>
      daemon!.noteStore.createNote({
        id,
        spaceId: targetSpace.id,
        compartmentId: targetSpace.compartmentId,
        title,
        author: "silan",
        actorId: "silan:brain",
        blocks: [{ id: blockId, kind: "paragraph", content }],
      }),
    toolBackend: (runId: string, depsOverride?: RouteSafeDaemonDeps) =>
      createS2ToolBackend({
        deps: depsOverride ?? deps(),
        auth: { ok: true, principal: "silan:brain", isHuman: false, spaceId: space.id },
        space,
        actorId: "silan:brain",
        actorScope: "silan:brain",
        runId,
      }),
    sagaBackend: (runId: string, depsOverride?: RouteSafeDaemonDeps) =>
      createS2BatchSagaBackend({
        deps: depsOverride ?? deps(),
        auth: { ok: true, principal: "human:a1", isHuman: true },
        space,
        actorId: "human:a1",
        runId,
      }),
    makeToolCtx: (callId: string, depsOverride?: RouteSafeDaemonDeps) => ({
      signal: new AbortController().signal,
      cap: mintBrainCap(["ReadPlain", "Commit"], { deps: depsOverride }),
      stepIndex: 0,
      callId,
    }),
    executeCoEditBatch: (input: CoEditBatchInput, backend: CoEditBatchBackend, cap: CoEditBatchCap) =>
      stageOrExecuteCoEditBatch({
        input,
        backend,
        kernel: daemon!.kernel,
        trustCellStore: daemon!.trustCellStore,
        cap,
      }),
    undoCoEditBatch: (batchId: string, backend: UndoBatchBackend) =>
      undoBatchCoEdit({ batchId, backend, trustCellStore: daemon!.trustCellStore }),
    amortizeBatchTrust: (mandateFingerprint: string, targetScope: string, filesCount: number) => {
      const confirmParams = {
        spaceId: space.id,
        compartmentId: space.compartmentId,
        actorScope: "silan:brain",
        actionClass: "s2.files_patch_batch" as const,
        targetScope,
        effectClass: "reversible" as const,
        authorityEpoch: daemon!.kernel.getAuthorityEpoch(),
        mandateFingerprint,
        metrics: { bytesChanged: 10, filesCount, costUsd: 0, opsInWindow: 1 },
        requiredConfirmations: 3,
      };
      const cell = daemon!.trustCellStore.recordHumanConfirm(confirmParams);
      daemon!.trustCellStore.updateEnvelope(cell.id, { maxFilesPerAction: 4 }, { maxFilesCeiling: 10 });
      for (let i = 0; i < 3; i++) {
        daemon!.trustCellStore.recordHumanConfirm(confirmParams);
      }
    },
    assertNoteEvents: (
      afterCursor: number,
      expected: readonly NoteUpdatedExpectation[],
      eventOpts?: { noteId?: string; message?: string },
    ) => {
      const events = noteEvents(afterCursor, eventOpts?.noteId);
      assert.equal(events.length, expected.length, eventOpts?.message);
      const currentEpoch = daemon!.kernel.getAuthorityEpoch();
      for (let i = 0; i < expected.length; i++) {
        const ev = events[i]!;
        const exp = expected[i]!;
        const label = `note.updated[${i}] (${exp.noteId}@rev${exp.revision}): `;
        assert.equal(ev.type, "note.updated", `${label}type`);
        assert.equal(ev.spaceId, exp.spaceId ?? space.id, `${label}spaceId`);
        assert.equal(ev.entityId, exp.noteId, `${label}entityId`);
        assert.equal(ev.authorityEpoch, exp.authorityEpoch ?? currentEpoch, `${label}authorityEpoch`);
        const allowedPayloadKeys = new Set([
          "author",
          "actorCertainty",
          "actorId",
          "actorKind",
          "blockCount",
          "botId",
          "initiatedByActorId",
          "revision",
          "title",
        ]);
        for (const k of Object.keys(ev.payload)) {
          assert.ok(allowedPayloadKeys.has(k), `${label}unexpected payload key '${k}'`);
        }
        assert.equal(ev.payload.title, exp.title, `${label}title`);
        assert.equal(ev.payload.revision, exp.revision, `${label}revision`);
        assert.equal(ev.payload.blockCount, exp.blockCount, `${label}blockCount`);
        if ("actorKind" in ev.payload) {
          assert.ok(
            ev.payload.actorKind === "human" || ev.payload.actorKind === "assistant" || ev.payload.actorKind === "system",
            `${label}actorKind`,
          );
          assert.ok(
            ev.payload.actorCertainty === "verified" || ev.payload.actorCertainty === "route_inferred",
            `${label}actorCertainty`,
          );
        }
      }
    },
    assertNoNoteEvents: (afterCursor: number, message?: string, noteId?: string) =>
      assert.equal(noteEvents(afterCursor, noteId).length, 0, message),
  };
}

test("A1-1: direct note_patch_blocks emits note.updated matching route contract, respects space scoping, preserves standalone vs batch undo boundary, and stays silent on rejection/conflict", async (t) => {
  const faux = fauxProvider({
    provider: "openai",
    models: [{ id: "gpt-4o-mini", contextWindow: 128_000, maxTokens: 4096 }],
  });
  const models = createModels();
  models.setProvider(faux.provider);
  const env = await createNoteEventsEnv(t, {
    prefix: "silan-a1-direct-",
    spaceId: "spc_main",
    otherSpaceId: "spc_other",
    mountFiles: { "draft.md": "original draft\n" },
    modelPort: createModelPort({ models }),
  });
  const draftFile = env.files["draft.md"];

  // 1. Existing HTTP note routes remain intact
  const createdMain = await env.api("POST", "/api/spaces/spc_main/notes", {
    title: "冬季刊核对说明",
    blocks: [{ kind: "paragraph", content: "周五打样" }],
  });
  assert.equal(createdMain.status, 201);
  const mainNote = createdMain.json.note as { id: string; revision: number; blocks: Array<{ id: string }> };

  const createdOther = await env.api("POST", "/api/spaces/spc_other/notes", {
    title: "Other Space Note",
    blocks: [{ kind: "paragraph", content: "Private to other space" }],
  });
  assert.equal(createdOther.status, 201);
  const otherNote = createdOther.json.note as { id: string; revision: number };

  const cursorBeforeHumanEdit = env.cursor();
  await env.editNote(mainNote.id, 1, [updateBlock(mainNote.blocks[0]!.id, "周一打样")]);
  env.assertNoteEvents(
    cursorBeforeHumanEdit,
    [{ noteId: mainNote.id, title: "冬季刊核对说明", revision: 2, blockCount: 1 }],
    { noteId: mainNote.id },
  );

  // 2. Agent direct write via real S2 turn emits note.updated (rev 3) for spc_main only
  const cursorBeforeTurn = env.cursor();
  faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "note_patch_blocks",
            {
              noteId: mainNote.id,
              baseRevision: 2,
              operations: [insertParagraph("已按周一打样补充印厂核对项", mainNote.blocks[0]!.id)],
            },
            { id: "tc_direct_note" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    () => fauxAssistantMessage([fauxText("已补充核对项")]),
  ]);

  const turnRes = await env.api("POST", "/api/runtime/turn", {
    spaceId: "spc_main",
    conversationId: "conv_direct",
    prompt: "按最新日期补充核对项",
    explicitWeight: "heavyweight",
    provider: "openai",
    modelId: "gpt-4o-mini",
  });
  assert.equal(turnRes.status, 200);
  assert.deepEqual(turnRes.json.batchIds ?? [], [], "Standalone note_patch_blocks MUST NOT create a batch");
  env.assertNoteEvents(
    cursorBeforeTurn,
    [{ noteId: mainNote.id, title: "冬季刊核对说明", revision: 3, blockCount: 2 }],
    { noteId: mainNote.id },
  );

  // Space-scoped /api/events visibility check
  const mainNoteUpdates = await env.scopedNoteEvents(SCOPED_MAIN_TOKEN, cursorBeforeTurn);
  assert.equal(mainNoteUpdates.length, 1);
  assert.equal(mainNoteUpdates[0]!.entityId, mainNote.id);

  const otherNoteUpdates = await env.scopedNoteEvents(SCOPED_OTHER_TOKEN, cursorBeforeTurn);
  assert.equal(otherNoteUpdates.length, 0, "Other space MUST NOT receive spc_main note.updated");

  // 3. Undoing a separate file-only batch MUST NOT revert or emit events for the standalone direct-edited note
  const fileBatch = await env.commitBatch({
    summary: "Update draft file only",
    files: [existingFilePatch("draft.md", "original draft\n", "updated draft\n")],
    notes: [],
  });

  const cursorBeforeFileUndo = env.cursor();
  const undoFileBatch = await env.undoBatch(fileBatch.batchId);
  assert.equal(undoFileBatch.status, 200);
  assert.equal(undoFileBatch.json.status, "undone");
  assert.equal(fs.readFileSync(draftFile, "utf8"), "original draft\n");
  const rereadAfterFileUndo = env.getNote(mainNote.id);
  assert.equal(rereadAfterFileUndo.revision, 3);
  assert.equal(rereadAfterFileUndo.blocks.length, 2);
  env.assertNoNoteEvents(cursorBeforeFileUndo);

  // 4. Rejections & conflicts on direct note_patch_blocks emit ZERO note.updated events
  const toolBackend = env.toolBackend("run_reject_checks");
  const cursorBeforeRejects = env.cursor();
  const rejectionCases: Array<{
    callId: string;
    input: Parameters<typeof toolBackend.notePatchBlocks>[0];
    expected: AssertPredicate;
  }> = [
    {
      callId: "tc_rej_stale",
      input: { noteId: mainNote.id, baseRevision: 2, operations: [insertParagraph("stale write")] }, // stale (actual is 3)
      expected: RevisionConflictError,
    },
    {
      callId: "tc_rej_human",
      input: { noteId: mainNote.id, baseRevision: 3, operations: [updateBlock(mainNote.blocks[0]!.id, "overwrite human block")] },
      expected: HumanBlockProtectedError,
    },
    {
      callId: "tc_rej_secret",
      input: {
        noteId: mainNote.id,
        baseRevision: 3,
        operations: [insertParagraph("leak sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")],
      },
      expected: /SecretLeakBlocked/,
    },
    {
      callId: "tc_rej_cross",
      input: { noteId: otherNote.id, baseRevision: otherNote.revision, operations: [insertParagraph("cross space write")] },
      expected: NoteNotFoundError,
    },
  ];
  for (const { callId, input, expected } of rejectionCases) {
    await assert.rejects(() => toolBackend.notePatchBlocks(input, env.makeToolCtx(callId)), expected, callId);
  }
  env.assertNoNoteEvents(cursorBeforeRejects, "Rejected/conflicting direct writes MUST emit 0 note.updated events");
  assert.equal(env.getNote(mainNote.id).revision, 3);
  assert.equal(env.getNote(otherNote.id).revision, 1);
});

test("A1-2: batch note writes and restores emit note.updated with true monotonic revisions, stay silent on stage/reject/conflict/repeat-undo", async (t) => {
  const env = await createNoteEventsEnv(t, {
    prefix: "silan-a1-batch-",
    spaceId: "spc_batch",
    otherSpaceId: "spc_other",
    mountFiles: { "a.md": "file-a-v1\n", "b.md": "file-b-v1\n" },
  });
  const f1 = env.files["a.md"];
  const f2 = env.files["b.md"];

  const nA = env.createSilanNote("note_batch_a", "Note A Original", "blk_a1", "A before batch");
  const nB = env.createSilanNote("note_batch_b", "Note B Original", "blk_b1", "B before batch");
  const nOther = env.createSilanNote("note_other_sp", "Other Space Note", "blk_o1", "Other space", env.otherSpace!);

  // 1. Staged + rejected batch emits ZERO note.updated events
  const cursor0 = env.cursor();
  const stagedReject = await env.stageBatch({
    summary: "Will be rejected",
    files: [],
    notes: [{ noteId: nA.id, baseRevision: 1, operations: [updateBlock("blk_a1", "Should not apply")] }],
  });
  env.assertNoNoteEvents(cursor0, "Staged batch MUST emit 0 note.updated");

  const rejected = await env.resumeFiber(stagedReject.fiberId, { approved: false, reason: "human rejected" });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.json.status, "rejected");
  env.assertNoNoteEvents(cursor0, "Rejected batch MUST emit 0 note.updated");
  assert.equal(env.getNote(nA.id).revision, 1);

  // 2. Staged batch whose note drifts before approval fails resume with ZERO extra note.updated events
  const stagedDrift = await env.stageBatch({
    summary: "Will drift before resume",
    files: [],
    notes: [{ noteId: nA.id, baseRevision: 1, operations: [insertParagraph("from drifted batch", "blk_a1")] }],
  });
  await env.editNote(nA.id, 1, [updateBlock("blk_a1", "Human edited while suspended")]);
  const cursorAfterDriftEdit = env.cursor();

  const resumeDrift = await env.resumeFiber(stagedDrift.fiberId, { approved: true });
  assert.notEqual(resumeDrift.status, 200);
  env.assertNoNoteEvents(cursorAfterDriftEdit, "Conflicting batch resume MUST emit 0 note.updated");
  assert.equal(env.getNote(nA.id).revision, 2);

  // 3. Approved multi-note + multi-file batch emits note.updated for each written note with true revisions
  const cursorBeforeCommit = env.cursor();
  const committedBatch = await env.commitBatch({
    summary: "Update 2 notes + 2 files",
    files: [
      existingFilePatch("a.md", "file-a-v1\n", "file-a-v2\n"),
      existingFilePatch("b.md", "file-b-v1\n", "file-b-v2\n"),
    ],
    notes: [
      {
        noteId: nA.id,
        baseRevision: 2,
        title: "Note A After Batch",
        operations: [insertParagraph("Batch added block A", "blk_a1")],
      },
      { noteId: nB.id, baseRevision: 1, operations: [updateBlock("blk_b1", "B after batch")] },
    ],
  });

  env.assertNoteEvents(cursorBeforeCommit, [
    { noteId: nA.id, title: "Note A After Batch", revision: 3, blockCount: 2 },
    { noteId: nB.id, title: "Note B Original", revision: 2, blockCount: 1 },
  ]);

  // 4. Undo with partial file conflict still restores both notes to monotonic revisions (4 and 3) and emits note.updated
  fs.writeFileSync(f2, "human-manual-file-override\n", "utf8");
  const cursorBeforeUndo = env.cursor();
  const undoRes = await env.undoBatch(committedBatch.batchId);
  assert.equal(undoRes.status, 200);
  assert.equal(undoRes.json.status, "undo_partial_conflict");
  assert.equal(fs.readFileSync(f1, "utf8"), "file-a-v1\n");
  assert.equal(fs.readFileSync(f2, "utf8"), "human-manual-file-override\n");

  const restoredA = env.getNote(nA.id);
  const restoredB = env.getNote(nB.id);
  assert.equal(restoredA.revision, 4, "Restored note revision MUST advance monotonically (3 -> 4, not revert to 2)");
  assert.equal(restoredA.title, "Note A Original");
  assert.equal(restoredA.blocks.length, 1);
  assert.equal(restoredB.revision, 3, "Restored note revision MUST advance monotonically (2 -> 3, not revert to 1)");
  assert.equal(restoredB.blocks[0]!.content, "B before batch");

  env.assertNoteEvents(cursorBeforeUndo, [
    { noteId: nA.id, title: "Note A Original", revision: 4, blockCount: 1 },
    { noteId: nB.id, title: "Note B Original", revision: 3, blockCount: 1 },
  ]);

  // 5. Repeat undo is idempotent and emits ZERO duplicate note.updated events
  const cursorBeforeRepeatUndo = env.cursor();
  const repeatUndo = await env.undoBatch(committedBatch.batchId);
  assert.equal(repeatUndo.status, 200);
  assert.equal(repeatUndo.json.alreadyUndone, true);
  env.assertNoNoteEvents(cursorBeforeRepeatUndo);

  // 6. Undo conflict on note (human edited note after commit) preserves edits and emits ZERO note.updated events
  const secondBatch = await env.commitBatch({
    summary: "Second note batch",
    files: [],
    notes: [
      { noteId: nA.id, baseRevision: 4, operations: [insertParagraph("second A", "blk_a1")] },
      { noteId: nB.id, baseRevision: 3, operations: [updateBlock("blk_b1", "second B")] },
    ],
  });
  assert.equal(env.getNote(nA.id).revision, 5);
  assert.equal(env.getNote(nB.id).revision, 4);

  // Human edits noteA -> rev 6
  await env.editNote(nA.id, 5, [insertParagraph("Human post-batch revision")]);
  const cursorBeforeConflictingUndo = env.cursor();

  const conflictUndo = await env.undoBatch(secondBatch.batchId);
  assert.equal(conflictUndo.status, 200);
  assert.equal(conflictUndo.json.status, "undo_partial_conflict");
  assert.ok((conflictUndo.json.conflictPaths as string[]).includes(`note:${nA.id}`));
  assert.equal(env.getNote(nA.id).revision, 6, "Human edit MUST be preserved");
  assert.equal(env.getNote(nB.id).revision, 4, "Atomic restore conflict leaves noteB untouched");
  env.assertNoNoteEvents(
    cursorBeforeConflictingUndo,
    "Conflicted note restore MUST NOT emit fake note.updated events",
  );

  // 7. Direct cross-space boundary check on sagaBackend applyNoteBatch / restoreNoteBatch
  const sagaBackend = env.sagaBackend("run_cross_space");
  const cursorBeforeCross = env.cursor();
  assert.throws(
    () =>
      sagaBackend.applyNoteBatch([
        {
          noteId: nOther.id,
          baseRevision: 1,
          operations: [updateBlock("blk_o1", "hijack")],
          author: "silan",
          actorId: "silan:brain",
        },
      ]),
    NoteBoundaryError,
  );
  assert.throws(
    () =>
      sagaBackend.restoreNoteBatch([
        {
          noteId: nOther.id,
          expectedCurrentRevision: 1,
          title: nOther.title,
          tags: nOther.tags,
          blocks: nOther.blocks,
        },
      ]),
    NoteBoundaryError,
  );
  env.assertNoNoteEvents(cursorBeforeCross);
  assert.equal(env.getNote(nOther.id).revision, 1);
});

test("A1-3: live Saga rollback and startup crash recovery emit note.updated on actual restore with monotonic revision, and stay silent when restore conflicts", async (t) => {
  const env = await createNoteEventsEnv(t, {
    prefix: "silan-a1-rollback-",
    spaceId: "spc_rb",
    mountFiles: { "step1.md": "f1-orig\n", "step2.md": "f2-orig\n" },
  });
  const { daemon, space } = env;
  const f1 = env.files["step1.md"];
  const f2 = env.files["step2.md"];
  const deps = env.deps();

  const note = env.createSilanNote("note_rb_1", "Rollback Target", "blk_rb1", "before rollback");
  const baseBackend = env.sagaBackend("run_live_rb", deps);

  // Amortize Trust Cell so stageOrExecuteCoEditBatch commits directly
  env.amortizeBatchTrust(baseBackend.mandateFingerprint(), fs.realpathSync(env.mountDir!), 1);
  const cap = env.mintBrainCap(["ReadPlain", "Propose", "Commit"], { deps, allowFileWrite: true });

  // 1. Live rollback: file 2 fails after note (rev 1 -> 2) and file 1 committed -> note restored to rev 3
  const faultBackend = withFileWriteFault(baseBackend, (call) => {
    if (call === 2) {
      fs.writeFileSync(f2, "external-concurrent-drift\n", "utf8");
    }
  });

  const cursorBeforeRollback = env.cursor();
  const rbOutcome = await env.executeCoEditBatch(
    {
      summary: "Trigger live rollback on file 2",
      files: [
        existingFilePatch("step1.md", "f1-orig\n", "f1-new\n"),
        existingFilePatch("step2.md", "f2-orig\n", "f2-new\n"),
      ],
      notes: [
        {
          noteId: note.id,
          baseRevision: 1,
          title: "Rollback Target Temporary",
          operations: [updateBlock("blk_rb1", "mid-commit edit")],
        },
      ],
    },
    faultBackend,
    cap,
  );
  assert.equal(rbOutcome.status, "rolled_back");
  assert.equal(fs.readFileSync(f1, "utf8"), "f1-orig\n");
  const afterRbNote = env.getNote(note.id);
  assert.equal(afterRbNote.revision, 3);
  assert.equal(afterRbNote.title, "Rollback Target");
  assert.equal(afterRbNote.blocks[0]!.content, "before rollback");

  env.assertNoteEvents(
    cursorBeforeRollback,
    [
      { noteId: note.id, title: "Rollback Target Temporary", revision: 2, blockCount: 1 },
      { noteId: note.id, title: "Rollback Target", revision: 3, blockCount: 1 },
    ],
    {
      noteId: note.id,
      message: "Live rollback MUST emit note.updated for both batch apply (rev 2) and rollback restore (rev 3)",
    },
  );

  // 2. Live rollback conflict: human edits note concurrently during file commit -> restore fails -> 0 fake restore event
  fs.writeFileSync(f2, "f2-orig\n", "utf8");
  const conflictRollbackBackend = withFileWriteFault(baseBackend, (call) => {
    if (call === 1) {
      // Concurrent human edit bumps note from rev 4 -> 5 before rollback runs
      daemon.noteStore.applyEdits(note.id, {
        baseRevision: 4,
        author: "user",
        actorId: "human:a1",
        spaceId: "spc_rb",
        operations: [insertParagraph("human concurrent edit")],
      });
      throw new Error("SimulatedFileWriteFailure");
    }
  });
  const cursorBeforeConflictRb = env.cursor();
  const conflictRbOutcome = await env.executeCoEditBatch(
    {
      summary: "Trigger live rollback with concurrent note edit",
      files: [existingFilePatch("step1.md", "f1-orig\n", "f1-next\n")],
      notes: [{ noteId: note.id, baseRevision: 3, operations: [updateBlock("blk_rb1", "batch rev 4")] }],
    },
    conflictRollbackBackend,
    cap,
  );
  assert.equal(conflictRbOutcome.status, "compensation_incomplete");
  assert.equal(env.getNote(note.id).revision, 5);
  const conflictRbEvs = env.noteEvents(cursorBeforeConflictRb, note.id);
  assert.equal(conflictRbEvs.length, 1, "Only batch apply (rev 4) should emit; conflicted restore MUST NOT emit");
  assert.equal(conflictRbEvs[0]!.payload.revision, 4);

  // 3. Quiescent daemon startup recovery restores incomplete committing batch and emits note.updated with incremented revision
  const preCrashNote = env.getNote(note.id);
  assert.equal(preCrashNote.revision, 5);
  const priorSnapshots = baseBackend.applyNoteBatch([
    {
      noteId: note.id,
      baseRevision: 5,
      operations: [updateBlock("blk_rb1", "mid-crash edit")],
      author: "silan",
      actorId: "silan:brain",
    },
  ]);
  assert.equal(env.getNote(note.id).revision, 6);

  const crashManifest = BatchCoEditManifestSchema.parse({
    manifestVersion: 1,
    batchId: "bco_crash_recover_1",
    fiberId: null,
    fiberGeneration: 1,
    programHash: "0".repeat(64),
    spaceId: space.id,
    compartmentId: space.compartmentId,
    actorScope: "silan:brain",
    noteAuthor: "silan",
    actorId: "silan:brain",
    botId: null,
    botCompartmentId: null,
    summary: "Interrupted committing batch",
    targetScope: `notes:${space.id}`,
    authorityEpoch: daemon.kernel.getAuthorityEpoch(),
    mandateFingerprint: baseBackend.mandateFingerprint(),
    trustCellEligible: false,
    trustCellId: null,
    manifestDigestSha256: "0".repeat(64),
    status: "committing",
    files: [],
    notes: [],
    priorNoteSnapshots: priorSnapshots,
    notesRestored: false,
    ambiguousEffectIds: [],
    conflictPaths: [],
    ownership: {
      ownerSpaceId: space.id,
      ownerBotId: null,
      runId: null,
    },
    createdAtMs: Date.now(),
    updatedAtMs: Date.now(),
  });
  baseBackend.saveBatchManifest(crashManifest);

  const cursorBeforeStartupRecover = env.cursor();
  const recovered = await recoverIncompleteS2BatchesOnStartup(deps);
  assert.ok(recovered.some((r) => r.batchId === "bco_crash_recover_1" && r.toStatus === "rolled_back"));
  const afterCrashRecover = env.getNote(note.id);
  assert.equal(afterCrashRecover.revision, 7);
  assert.equal(afterCrashRecover.blocks[0]!.content, "batch rev 4");

  env.assertNoteEvents(
    cursorBeforeStartupRecover,
    [{ noteId: note.id, title: preCrashNote.title, revision: 7, blockCount: preCrashNote.blocks.length }],
    { noteId: note.id },
  );
});

test("A1-4: post-commit note.updated emit errors never misreport uncommitted state or trigger duplicate execution, and are logged without silent swallowing", async (t) => {
  const env = await createNoteEventsEnv(t, {
    prefix: "silan-a1-emit-err-",
    spaceId: "spc_err",
  });
  const { space } = env;

  const errorLogs: string[] = [];
  const origConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    errorLogs.push(args.map((a) => String(a)).join(" "));
  };
  t.after(() => {
    console.error = origConsoleError;
  });

  const n1 = env.createSilanNote("note_err_1", "Err Note 1", "blk_e1", "v1");
  const n2 = env.createSilanNote("note_err_2", "Err Note 2", "blk_e2", "v1");

  // 1. Direct note_patch_blocks: emitEvent throws with secret-like text -> write STILL succeeds, error logged & scrubbed
  const directDeps = env.depsWithNoteEmitHook(() => {
    throw new Error("sqlite busy sk-ant-api03-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB");
  });
  const toolBackend = env.toolBackend("run_emit_err_direct", directDeps);
  const directOut = (await toolBackend.notePatchBlocks(
    { noteId: n1.id, baseRevision: 1, operations: [updateBlock("blk_e1", "v2 direct")] },
    env.makeToolCtx("tc_emit_err", directDeps),
  )) as { noteId: string; revision: number; title: string; blockCount: number };
  assert.equal(directOut.noteId, n1.id);
  assert.equal(directOut.revision, 2, "Direct write MUST still return committed revision even when emitEvent throws");
  assert.equal(env.getNote(n1.id).revision, 2);
  assert.equal(errorLogs.length, 1, "emitEvent failure MUST NOT be silently swallowed");
  assertLogMatches(errorLogs[0], [/note_patch_blocks/, /note_err_1/, /spc_err/, /revision=2/]);
  assert.equal(errorLogs[0]!.includes("BBBBBBBBBBBBBBBBBBBB"), false, "Logged emit error MUST scrub secret patterns");

  // 2. Batch apply: emitEvent fails ONLY for note 1 of 2 -> batch STILL commits, note 2 STILL emits, error logged for note 1
  let failFirstBatchNote = true;
  const batchDeps = env.depsWithNoteEmitHook((ev) => {
    if (ev.entityId === n1.id && failFirstBatchNote) {
      failFirstBatchNote = false;
      throw new Error("simulated event bus outage on note 1");
    }
  });
  const batchBackend = env.sagaBackend("run_emit_err_batch", batchDeps);

  // Amortize trust cell so note-only batch commits directly
  env.amortizeBatchTrust(batchBackend.mandateFingerprint(), `notes:${space.id}`, 0);

  const cursorBeforeBatch = env.cursor();
  const batchCap = env.mintBrainCap(["ReadPlain", "Propose", "Commit"], { deps: batchDeps });
  const batchRes = await env.executeCoEditBatch(
    {
      summary: "Batch 2 notes with emit error on first",
      files: [],
      notes: [
        { noteId: n1.id, baseRevision: 2, operations: [updateBlock("blk_e1", "v3 batch")] },
        { noteId: n2.id, baseRevision: 1, operations: [updateBlock("blk_e2", "v2 batch")] },
      ],
    },
    batchBackend,
    batchCap,
  );
  assert.equal(batchRes.status, "committed", "Post-commit emit failure MUST NOT cause false rolled_back status");
  assert.equal(batchRes.manifest.priorNoteSnapshots.length, 2);
  assert.equal(env.getNote(n1.id).revision, 3);
  assert.equal(env.getNote(n2.id).revision, 2);
  const emittedAfterBatch = env.noteEvents(cursorBeforeBatch);
  assert.equal(emittedAfterBatch.length, 1, "Second note MUST still emit note.updated after first note emit failed");
  assert.equal(emittedAfterBatch[0]!.entityId, n2.id);
  assert.equal(emittedAfterBatch[0]!.payload.revision, 2);
  assert.equal(errorLogs.length, 2);
  assertLogMatches(errorLogs[1], [/batch_apply/, /note_err_1/, /revision=3/]);

  // 3. Batch restore (undo): emitEvent throws on all note.updated -> undo STILL settles as undone & idempotent on retry
  const undoDeps = env.depsWithNoteEmitHook(() => {
    throw new Error("simulated event bus outage on undo");
  });
  const undoBackend = env.sagaBackend("run_emit_err_undo", undoDeps);

  const undoOut = await env.undoCoEditBatch(batchRes.batchId, undoBackend);
  assert.equal(undoOut.status, "undone");
  assert.equal(undoOut.alreadyUndone, false);
  assert.equal(env.getNote(n1.id).revision, 4);
  assert.equal(env.getNote(n2.id).revision, 3);
  assert.equal(errorLogs.length, 4, "Both note restore emit failures MUST be logged");
  assertLogMatches(errorLogs[2], [/batch_restore/, /note_err_1/, /revision=4/]);
  assertLogMatches(errorLogs[3], [/batch_restore/, /note_err_2/, /revision=3/]);

  // Retry undo MUST see alreadyUndone=true (not re-run restore or hit false conflict)
  const undoRetry = await env.undoCoEditBatch(batchRes.batchId, undoBackend);
  assert.equal(undoRetry.status, "undone");
  assert.equal(undoRetry.alreadyUndone, true);
  assert.equal(env.getNote(n1.id).revision, 4);
  assert.equal(env.getNote(n2.id).revision, 3);
});
