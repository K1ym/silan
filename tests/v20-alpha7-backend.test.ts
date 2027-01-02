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
  fauxThinking,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { createDaemon, type DaemonAuthContext, type DaemonConfig } from "../apps/daemon/src/index.ts";
import { S2_COEDIT_ACTION_CLASS, translateTrustReasonToPlainChinese } from "../packages/cognition/src/index.ts";
import {
  CapabilityCellSchema,
  PERSONAL_INBOX_COMPARTMENT_ID,
  PERSONAL_INBOX_SPACE_ID,
  WorkspaceGrantListResponseSchema,
} from "../packages/contracts/src/index.ts";

const sha256 = (text: string): string => crypto.createHash("sha256").update(text, "utf8").digest("hex");

function createAlpha7Harness(
  t: test.TestContext,
  opts?: {
    authorizationMode?: DaemonConfig["authorizationMode"];
  },
) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-v20-alpha7-be-"));
  const dataDir = path.join(rootDir, "data");
  const mountA = fs.realpathSync(fs.mkdtempSync(path.join(rootDir, "mount-a-")));
  const mountB = fs.realpathSync(fs.mkdtempSync(path.join(rootDir, "mount-b-")));

  let wallMs = 1_770_000_000_000;
  let bootMs = 50_000;
  const clock = {
    wallNowMs: () => wallMs,
    bootNowMs: () => bootMs,
    monoNowMs: () => bootMs,
  };
  const advanceMs = (deltaMs: number) => {
    wallMs += deltaMs;
    bootMs += deltaMs;
  };

  const faux = fauxProvider({
    api: "openai-responses",
    provider: "faux-alpha7",
    models: [
      {
        id: "faux-alpha7-pro",
        reasoning: true,
        cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  });
  const models = createModels();
  models.setProvider(faux.provider);

  let scopedSpaceId = "spc_scoped_default";
  let daemon: Awaited<ReturnType<typeof createDaemon>> | null = null;

  t.after(async () => {
    try {
      await daemon?.close();
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  const start = async () => {
    daemon = await createDaemon({
      dataDir,
      port: 0,
      models,
      clock,
      disableExternalHarnesses: true,
      watchS2Assets: false,
      authorizationMode: opts?.authorizationMode,
      defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
      authenticator({ authorization }): DaemonAuthContext {
        if (authorization === "Bearer owner") return { ok: true, principal: "lin", isHuman: true };
        if (authorization === "Bearer scoped") {
          return { ok: true, principal: "lin_scoped", isHuman: true, spaceId: scopedSpaceId };
        }
        if (authorization === "Bearer bot") {
          return { ok: true, principal: "bot:helper", isHuman: false, spaceId: scopedSpaceId };
        }
        return { ok: false };
      },
    });
    return daemon;
  };

  async function api<T = Record<string, unknown>>(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    route: string,
    body?: unknown,
    token = "owner",
  ): Promise<{ status: number; ok: boolean; json: T }> {
    const res = await fetch(`${daemon!.url}${route}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const json = (await res.json()) as T;
    return { status: res.status, ok: res.ok, json };
  }

  return {
    rootDir,
    dataDir,
    mountA,
    mountB,
    faux,
    advanceMs,
    setScopedSpaceId(id: string) {
      scopedSpaceId = id;
    },
    start,
    api,
    get daemon() {
      return daemon!;
    },
  };
}

test("ALPHA7-BE-1: Unified conversation contextSpaceId routes note_create & canvas_create first, returns spaceId/spaceName, and rehydrates cross-space touchedNotes", async (t) => {
  const h = createAlpha7Harness(t);
  await h.start();

  // Create browsed space FIRST, then advance clock and create another space so `spcRecent` has higher `updatedAtMs`.
  const browsedRes = await h.api<{ space: { id: string; name: string; compartmentId: string } }>("POST", "/api/spaces", {
    id: "spc_browsed_design",
    name: "春季画册",
  });
  assert.equal(browsedRes.status, 201);
  const spcBrowsed = browsedRes.json.space;

  h.advanceMs(5_000);
  const recentRes = await h.api<{ space: { id: string; name: string } }>("POST", "/api/spaces", {
    id: "spc_more_recent",
    name: "日常杂项",
  });
  assert.equal(recentRes.status, 201);
  const spcRecent = recentRes.json.space;

  let observedToolOutputs: string[] = [];
  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [fauxToolCall("activate_tools", { toolNames: ["note_create", "canvas_create"] }, { id: "tc_act_os" })],
        { stopReason: "toolUse" },
      ),
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "note_create",
            {
              title: "春季视觉灵感",
              blocks: [{ kind: "paragraph", content: "暖白纸张与留白排版" }],
              tags: ["design"],
            },
            { id: "tc_note_1" },
          ),
          fauxToolCall(
            "canvas_create",
            {
              title: "画册章节结构图",
              nodes: [
                { id: "n1", label: "序章", content: "主题引入" },
                { id: "n2", label: "主视觉", content: "跨页摄影" },
              ],
              edges: [{ from: "n1", to: "n2", label: "递进" }],
            },
            { id: "tc_canvas_1" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    (ctx) => {
      observedToolOutputs = ctx.messages
        .filter((m) => m.role === "toolResult")
        .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)));
      return fauxAssistantMessage([fauxText("已在当前浏览的「春季画册」空间创建笔记与画布。")]);
    },
  ]);

  const turnRes = await h.api<{
    turnId: string;
    spaceId: string;
    conversationId: string;
    replyText: string;
  }>("POST", "/api/runtime/turn", {
    spaceId: "personal",
    contextSpaceId: spcBrowsed.id,
    conversationId: "conv_unified_alpha7_1",
    prompt: "帮我新建一份春季视觉灵感笔记和章节结构画布",
    explicitWeight: "heavyweight",
  });
  assert.equal(turnRes.status, 200);
  assert.equal(turnRes.json.spaceId, PERSONAL_INBOX_SPACE_ID);

  // Verify tool outputs carried both spaceId and spaceName of `spcBrowsed` (NOT `spcRecent`!)
  const joinedOutputs = observedToolOutputs.join("\n");
  assert.ok(joinedOutputs.includes(spcBrowsed.id), `Expected tool output to include ${spcBrowsed.id}, got ${joinedOutputs}`);
  assert.ok(joinedOutputs.includes(spcBrowsed.name), `Expected tool output to include ${spcBrowsed.name}, got ${joinedOutputs}`);

  const browsedNotes = await h.api<{ notes: Array<{ id: string; title: string; spaceId: string }> }>(
    "GET",
    `/api/spaces/${spcBrowsed.id}/notes`,
  );
  assert.equal(browsedNotes.json.notes.length, 1);
  assert.equal(browsedNotes.json.notes[0]!.title, "春季视觉灵感");

  const recentNotes = await h.api<{ notes: unknown[] }>("GET", `/api/spaces/${spcRecent.id}/notes`);
  assert.equal(recentNotes.json.notes.length, 0);

  const browsedCanvases = h.daemon.noteStore.listCanvases({ spaceId: spcBrowsed.id });
  assert.equal(browsedCanvases.length, 1);
  assert.equal(browsedCanvases[0]!.title, "画册章节结构图");

  // F5 reload on unified personal stream rehydrates cross-space touchedNotes with spaceId + spaceName
  const turnsReload = await h.api<{
    spaceId: string;
    turns: Array<{
      id: string;
      touchedNotes?: Array<{ noteId: string; title?: string; spaceId?: string; spaceName?: string; source: string }>;
    }>;
  }>("GET", "/api/spaces/personal/turns?conversationId=conv_unified_alpha7_1&includeRecovery=1");
  assert.equal(turnsReload.status, 200);
  assert.equal(turnsReload.json.turns.length, 1);
  const touched = turnsReload.json.turns[0]!.touchedNotes ?? [];
  assert.equal(touched.length, 1);
  assert.equal(touched[0]!.noteId, browsedNotes.json.notes[0]!.id);
  assert.equal(touched[0]!.title, "春季视觉灵感");
  assert.equal(touched[0]!.spaceId, spcBrowsed.id);
  assert.equal(touched[0]!.spaceName, "春季画册");
  assert.equal(touched[0]!.source, "note_create");

  // Turn stream stays strictly inside spc_personal_inbox (0 turns polluted into spcBrowsed)
  const browsedTurns = await h.api<{ turns: unknown[] }>("GET", `/api/spaces/${spcBrowsed.id}/turns`);
  assert.equal(browsedTurns.json.turns.length, 0);
});

test("ALPHA7-BE-2: Unified conversation binds personal contextSpace mountedFolders & notes, persists contextSpaceId across 2PC fiber resume, and fails closed on shred", async (t) => {
  const h = createAlpha7Harness(t);
  await h.start();

  const outlinePath = path.join(h.mountA, "outline.md");
  fs.writeFileSync(outlinePath, "# 初稿提纲\n第一部分：背景\n", "utf8");

  const projRes = await h.api<{ space: { id: string; name: string; compartmentId: string } }>("POST", "/api/spaces", {
    id: "spc_book_proj",
    name: "书稿空间",
    mountedFolders: [h.mountA],
  });
  assert.equal(projRes.status, 201);
  const spcProj = projRes.json.space;

  const noteCreateRes = await h.api<{ note: { id: string; revision: number; blocks: Array<{ id: string }> } }>(
    "POST",
    `/api/spaces/${spcProj.id}/notes`,
    {
      title: "章节备注",
      blocks: [{ kind: "paragraph", content: "初始备注" }],
    },
  );
  assert.equal(noteCreateRes.status, 201);
  const existingNote = noteCreateRes.json.note;

  const preSha = sha256("# 初稿提纲\n第一部分：背景\n");
  const updatedFileContent = "# 初稿提纲\n第一部分：背景\n第二部分：方法论\n";

  let docSearchPayload = "";
  let fileReadPayload = "";
  let noteReadPayload = "";

  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall("doc_search", { query: "提纲", sources: ["files", "notes"] }, { id: "tc_search" }),
          fauxToolCall("doc_read_window", { targetKind: "file", path: "outline.md", startLine: 1, maxLines: 20 }, { id: "tc_fread" }),
          fauxToolCall("doc_read_window", { targetKind: "note", noteId: existingNote.id }, { id: "tc_nread" }),
        ],
        { stopReason: "toolUse" },
      ),
    (ctx) => {
      for (const m of ctx.messages) {
        if (m.role !== "toolResult") continue;
        const text = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
        if (m.toolCallId === "tc_search") docSearchPayload = text;
        if (m.toolCallId === "tc_fread") fileReadPayload = text;
        if (m.toolCallId === "tc_nread") noteReadPayload = text;
      }
      return fauxAssistantMessage(
        [
          fauxToolCall(
            "note_patch_blocks",
            {
              noteId: existingNote.id,
              baseRevision: existingNote.revision,
              operations: [{ op: "insert", kind: "paragraph", content: "已补充第二部分说明" }],
            },
            { id: "tc_npatch" },
          ),
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "在 outline.md 中补充第二部分：方法论",
              files: [
                {
                  path: "outline.md",
                  newContent: updatedFileContent,
                  expectedPreState: { existed: true, sha256: preSha },
                },
              ],
              notes: [],
            },
            { id: "tc_fpatch" },
          ),
        ],
        { stopReason: "toolUse" },
      );
    },
    () => fauxAssistantMessage([fauxText("提纲文件与章节备注均已更新完成。")]),
  ]);

  const turnRes = await h.api<{
    turnId: string;
    spaceId: string;
    suspendedFiberId: string | null;
    batchIds: string[];
    situationFrame: { recentFiles: Array<{ path: string }> };
  }>("POST", "/api/runtime/turn", {
    spaceId: "personal",
    contextSpaceId: spcProj.id,
    conversationId: "conv_unified_2pc",
    prompt: "读取书稿空间的提纲文件与备注，补充第二部分",
    explicitWeight: "heavyweight",
  });
  assert.equal(turnRes.status, 200);
  assert.equal(turnRes.json.spaceId, PERSONAL_INBOX_SPACE_ID);
  assert.ok(turnRes.json.suspendedFiberId, "Expected files_patch_batch to suspend a 2PC confirmation fiber");
  assert.ok(docSearchPayload.includes("outline.md"), `doc_search should find outline.md: ${docSearchPayload}`);
  assert.ok(fileReadPayload.includes("第一部分：背景"), `doc_read_window(file) should read mounted file: ${fileReadPayload}`);
  assert.ok(noteReadPayload.includes("初始备注"), `doc_read_window(note) should read contextSpace note: ${noteReadPayload}`);

  // Pre-approval: disk file untouched, note already patched to revision 2
  assert.equal(fs.readFileSync(outlinePath, "utf8"), "# 初稿提纲\n第一部分：背景\n");

  // F5 reload recovers pending confirmation hint AND cross-space touchedNote even though spc_personal_inbox has 0 own mountedFolders!
  const beforeResumeTurns = await h.api<{
    turns: Array<{
      id: string;
      recovery?: { batchId: string; suspendedFiberId: string };
      touchedNotes?: Array<{ noteId: string; spaceId?: string; spaceName?: string }>;
    }>;
  }>("GET", "/api/spaces/personal/turns?conversationId=conv_unified_2pc&includeRecovery=1");
  assert.equal(beforeResumeTurns.json.turns.length, 1);
  assert.equal(beforeResumeTurns.json.turns[0]!.recovery?.suspendedFiberId, turnRes.json.suspendedFiberId);
  assert.equal(beforeResumeTurns.json.turns[0]!.touchedNotes?.[0]?.noteId, existingNote.id);
  assert.equal(beforeResumeTurns.json.turns[0]!.touchedNotes?.[0]?.spaceId, spcProj.id);

  // Resume via /api/spaces/personal/s2/fibers/:fiberId/resume -> re-attaches spcProj.mountedFolders & commits file!
  const fiberId = turnRes.json.suspendedFiberId!;
  const resumeRes = await h.api<{ status: string; continuationCompleted: boolean; replyText: string }>(
    "POST",
    `/api/spaces/personal/s2/fibers/${fiberId}/resume`,
    { approved: true, continueRun: true },
  );
  assert.equal(resumeRes.status, 200);
  assert.equal(resumeRes.json.status, "committed");
  assert.equal(resumeRes.json.continuationCompleted, true);
  assert.equal(resumeRes.json.replyText, "提纲文件与章节备注均已更新完成。");
  assert.equal(fs.readFileSync(outlinePath, "utf8"), updatedFileContent);

  // Undo via /api/spaces/personal/s2/batches/:batchId/undo also resolves contextSpace cleanly!
  const batchId = turnRes.json.batchIds[0]!;
  const undoRes = await h.api<{ status: string }>("POST", `/api/spaces/personal/s2/batches/${batchId}/undo`, {});
  assert.equal(undoRes.status, 200);
  assert.equal(undoRes.json.status, "undone");
  assert.equal(fs.readFileSync(outlinePath, "utf8"), "# 初稿提纲\n第一部分：背景\n");

  // Fail-closed test: if contextSpace is crypto-shredded while a fiber is suspended, resume rejects with 410 and never writes!
  const ephFile = path.join(h.mountB, "draft.txt");
  fs.writeFileSync(ephFile, "v0", "utf8");
  const ephSpace = (
    await h.api<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", {
      id: "spc_ephemeral_ctx",
      name: "临时空间",
      mountedFolders: [h.mountB],
    })
  ).json.space;

  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "修改临时文件",
              files: [{ path: "draft.txt", newContent: "v1", expectedPreState: { existed: true, sha256: sha256("v0") } }],
              notes: [],
            },
            { id: "tc_eph" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
  ]);
  const ephTurn = await h.api<{ suspendedFiberId: string | null }>("POST", "/api/runtime/turn", {
    spaceId: "personal",
    contextSpaceId: ephSpace.id,
    conversationId: "conv_eph_shred",
    prompt: "修改 draft.txt",
    explicitWeight: "heavyweight",
  });
  assert.ok(ephTurn.json.suspendedFiberId);

  const shredRes = await h.api("POST", `/api/compartments/${ephSpace.compartmentId}/shred`);
  assert.equal(shredRes.status, 200);

  const resumeAfterShred = await h.api<{ error: string }>(
    "POST",
    `/api/spaces/personal/s2/fibers/${ephTurn.json.suspendedFiberId!}/resume`,
    { approved: true, continueRun: true },
  );
  assert.equal(resumeAfterShred.status, 410);
  assert.equal(fs.readFileSync(ephFile, "utf8"), "v0");

  // Unmounted-folder turns sanitize raw internal JSON/stack tool errors out of the user-facing reply
  const noMountSpace = (
    await h.api<{ space: { id: string } }>("POST", "/api/spaces", {
      id: "spc_no_mount_ctx",
      name: "纯笔记空间",
    })
  ).json.space;
  h.faux.setResponses([
    () =>
      fauxAssistantMessage([
        fauxText(`{"ok":false,"error":"NoMountedFolder: Space has zero mounted folders\\n    at Object.execute (/internal/stack.ts:42:9)"}`),
      ]),
  ]);
  const unmountedTurn = await h.api<{ replyText: string }>("POST", "/api/runtime/turn", {
    spaceId: "personal",
    contextSpaceId: noMountSpace.id,
    conversationId: "conv_unmounted_clean",
    prompt: "读取本地文件",
  });
  assert.equal(unmountedTurn.status, 200);
  assert.equal(unmountedTurn.json.replyText.includes('"ok":false'), false);
  assert.equal(unmountedTurn.json.replyText.includes("/internal/stack.ts"), false);
  assert.match(unmountedTurn.json.replyText, /未连接本地文件夹/);
});

test("ALPHA7-BE-3: POST /api/spaces/:id/notes/:noteId/move moves notes across spaces preserving blocks, enforces human/inbox/shared-leak gates, and emits events", async (t) => {
  const h = createAlpha7Harness(t);
  await h.start();

  const spARes = await h.api<{ space: { id: string; name: string; compartmentId: string } }>("POST", "/api/spaces", {
    id: "spc_move_src",
    name: "灵感收集",
  });
  const spBRes = await h.api<{ space: { id: string; name: string; compartmentId: string } }>("POST", "/api/spaces", {
    id: "spc_move_dst",
    name: "正式专栏",
  });
  const spSharedRes = await h.api<{ space: { id: string; name: string; compartmentId: string } }>(
    "POST",
    "/api/shared-spaces",
    {
      spaceId: "spc_move_shared",
      name: "团队共享空间",
    },
  );
  assert.equal(spSharedRes.status, 201);
  const spA = spARes.json.space;
  const spB = spBRes.json.space;
  const spShared = spSharedRes.json.space;
  h.setScopedSpaceId(spA.id);

  const created = await h.api<{
    note: { id: string; revision: number; blocks: Array<{ id: string; content: string; author: string }> };
  }>("POST", `/api/spaces/${spA.id}/notes`, {
    title: "长文草稿",
    tags: ["essay", "v1"],
    blocks: [
      { kind: "heading", headingLevel: 2, content: "引言" },
      { kind: "paragraph", content: "这是一段包含出处引用的正文。", sourceRef: "book:ch1" },
    ],
  });
  assert.equal(created.status, 201);
  const noteId = created.json.note.id;

  // Non-unrestricted callers (scoped human / bot) and moving into spc_personal_inbox are rejected
  assert.equal(
    (await h.api("POST", `/api/spaces/${spA.id}/notes/${noteId}/move`, { targetSpaceId: spB.id }, "scoped")).status,
    403,
  );
  assert.equal(
    (await h.api("POST", `/api/spaces/${spA.id}/notes/${noteId}/move`, { targetSpaceId: spB.id }, "bot")).status,
    403,
  );
  assert.equal(
    (await h.api("POST", `/api/spaces/${spA.id}/notes/${noteId}/move`, { targetSpaceId: PERSONAL_INBOX_SPACE_ID })).status,
    400,
  );

  const cursorBefore = h.daemon.store.getLatestCursor();

  // Move via `:id = "personal"` alias -> resolves note's actual personal space `spA` and moves to `spB`!
  const moveRes = await h.api<{
    note: {
      id: string;
      spaceId: string;
      compartmentId: string;
      title: string;
      tags: string[];
      blocks: Array<{ kind: string; headingLevel: number | null; content: string; author: string; attribution: { sourceRef?: string; actorId: string } }>;
    };
    sourceSpaceId: string;
    targetSpaceId: string;
    targetSpaceName: string;
  }>("POST", `/api/spaces/personal/notes/${noteId}/move`, {
    targetSpaceId: spB.id,
  });
  assert.equal(moveRes.status, 200);
  assert.equal(moveRes.json.sourceSpaceId, spA.id);
  assert.equal(moveRes.json.targetSpaceId, spB.id);
  assert.equal(moveRes.json.targetSpaceName, "正式专栏");
  assert.equal(moveRes.json.note.spaceId, spB.id);
  assert.equal(moveRes.json.note.compartmentId, spB.compartmentId);
  assert.equal(moveRes.json.note.title, "长文草稿");
  assert.deepEqual(moveRes.json.note.tags, ["essay", "v1"]);
  assert.equal(moveRes.json.note.blocks.length, 2);
  assert.equal(moveRes.json.note.blocks[0]!.headingLevel, 2);
  assert.equal(moveRes.json.note.blocks[1]!.attribution.sourceRef, "book:ch1");
  assert.equal(moveRes.json.note.blocks[1]!.author, "user");

  // Verify source space no longer lists note, target space lists it, and events emitted
  assert.equal((await h.api<{ notes: unknown[] }>("GET", `/api/spaces/${spA.id}/notes`)).json.notes.length, 0);
  assert.equal((await h.api<{ notes: unknown[] }>("GET", `/api/spaces/${spB.id}/notes`)).json.notes.length, 1);
  const events = h.daemon.store.getEventsAfter(cursorBefore, 50).events;
  assert.ok(events.some((e) => e.type === "note.deleted" && e.spaceId === spA.id && e.entityId === noteId));
  assert.ok(events.some((e) => e.type === "note.created" && e.spaceId === spB.id && e.entityId === noteId));

  // Moving a note with secret-like material into a shared space fails closed on sensitive-write leak check
  const secretValue = "sk-live-alpha7MoveSecretToken9988776655";
  h.daemon.vault.storeSecret({
    name: "OPENAI_MOVE_TEST_KEY",
    spaceId: null,
    kind: "api_key",
    value: secretValue,
  });
  h.daemon.redactor.register("OPENAI_MOVE_TEST_KEY", secretValue);
  const secretNote = h.daemon.noteStore.createNote({
    spaceId: spB.id,
    compartmentId: spB.compartmentId,
    title: "内部凭证备忘",
    author: "user",
    actorId: "human:lin",
    blocks: [{ kind: "paragraph", content: `调试密钥 ${secretValue}`, author: "user", actorId: "human:lin" }],
  });
  const moveSecretToShared = await h.api<{ error: string }>(
    "POST",
    `/api/spaces/${spB.id}/notes/${secretNote.id}/move`,
    { targetSpaceId: spShared.id },
  );
  assert.equal(moveSecretToShared.status, 400);
  assert.equal(h.daemon.noteStore.getNote(secretNote.id)?.spaceId, spB.id);
});

test("ALPHA7-BE-4: Persists & rehydrates redacted assistant thinking, thinkingDurationMs, and toolCalls across F5 reload", async (t) => {
  const h = createAlpha7Harness(t);
  await h.start();

  const vaultSecret = "sk-proj-alpha7ThinkingRedactionSecret123456";
  h.daemon.vault.storeSecret({
    name: "ALPHA7_THINK_KEY",
    spaceId: null,
    kind: "api_key",
    value: vaultSecret,
  });
  h.daemon.redactor.register("ALPHA7_THINK_KEY", vaultSecret);

  const sp = (
    await h.api<{ space: { id: string } }>("POST", "/api/spaces", {
      id: "spc_think_rehydrate",
      name: "深度思考空间",
      mountedFolders: [h.mountA],
    })
  ).json.space;
  fs.writeFileSync(path.join(h.mountA, "memo.md"), "季度复盘重点", "utf8");

  h.faux.setResponses([
    () => {
      h.advanceMs(350);
      return fauxAssistantMessage(
        [
          fauxThinking(`第一步：先查看目录结构，注意不要泄露 ${vaultSecret}。`),
          fauxToolCall("doc_catalog", { includeNotes: true }, { id: "tc_cat_think" }),
        ],
        { stopReason: "toolUse" },
      );
    },
    () => {
      h.advanceMs(420);
      return fauxAssistantMessage([
        fauxThinking("第二步：已确认目录中有 memo.md，整理结论。"),
        fauxText("已盘点目录，发现 memo.md。"),
      ]);
    },
  ]);

  const turnRes = await h.api("POST", "/api/runtime/turn", {
    spaceId: "personal",
    contextSpaceId: sp.id,
    conversationId: "conv_think_f5",
    prompt: "盘点一下当前空间目录",
    thinkingEffort: "medium",
    explicitWeight: "heavyweight",
  });
  assert.equal(turnRes.status, 200);

  const reloadRes = await h.api<{
    turns: Array<{
      id: string;
      thinking?: string;
      thinkingDurationMs?: number;
      toolCalls?: Array<{ callId: string; toolName: string; effectClass: string; status: string; durationMs: number }>;
    }>;
  }>("GET", "/api/spaces/personal/turns?conversationId=conv_think_f5&includeRecovery=1");
  assert.equal(reloadRes.status, 200);
  assert.equal(reloadRes.json.turns.length, 1);
  const rehydrated = reloadRes.json.turns[0]!;
  assert.ok(rehydrated.thinking, "Expected assistant thinking to rehydrate on F5 reload");
  assert.ok(rehydrated.thinking!.includes("第一步：先查看目录结构"));
  assert.ok(rehydrated.thinking!.includes("第二步：已确认目录中有 memo.md"));
  assert.equal(rehydrated.thinking!.includes(vaultSecret), false, "Persisted/rehydrated thinking MUST be outbound-redacted");
  assert.equal(typeof rehydrated.thinkingDurationMs, "number");
  assert.ok((rehydrated.thinkingDurationMs ?? -1) >= 700, `Expected thinkingDurationMs >= 700, got ${rehydrated.thinkingDurationMs}`);
  assert.ok(Array.isArray(rehydrated.toolCalls) && rehydrated.toolCalls.length === 1);
  assert.equal(rehydrated.toolCalls![0]!.toolName, "doc_catalog");
  assert.equal(rehydrated.toolCalls![0]!.effectClass, "pure_read");
  assert.equal(rehydrated.toolCalls![0]!.status, "ok");
});

test("ALPHA7-BE-5: Global personal memory (spc_personal_inbox) shares across personal Spaces by default, respects toggle OFF, and enforces hard isolation", async (t) => {
  const h = createAlpha7Harness(t);
  await h.start();

  const spPersonal = (
    await h.api<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", {
      id: "spc_personal_alpha7",
      name: "个人写作空间",
    })
  ).json.space;
  const spSharedRes = await h.api<{ space: { id: string; compartmentId: string } }>("POST", "/api/shared-spaces", {
    spaceId: "spc_shared_alpha7",
    name: "外部协作共享空间",
  });
  assert.equal(spSharedRes.status, 201);
  const spShared = spSharedRes.json.space;
  h.setScopedSpaceId(spPersonal.id);

  // Provision spc_personal_inbox via conversation create, then seed memories in both compartments
  await h.api("POST", "/api/spaces/personal/conversations", { title: "全局主对话" });

  const globalPrefMem = h.daemon.memoryStore.upsertEntry({
    compartmentId: PERSONAL_INBOX_COMPARTMENT_ID,
    scope: "space",
    spaceId: PERSONAL_INBOX_SPACE_ID,
    layer: "L0",
    title: "排版偏好：偏好短句与中文直角引号",
    content: "用户在全局对话中说明所有文稿统一使用中文直角引号「」并保持短句。",
    evidenceQuote: "以后所有文稿统一用直角引号「」",
    provenance: "stated",
    confidence: 1.0,
    worldScope: "real",
  });
  const spaceProjMem = h.daemon.memoryStore.upsertEntry({
    compartmentId: spPersonal.compartmentId,
    scope: "space",
    spaceId: spPersonal.id,
    layer: "L0",
    title: "专栏截稿日：每周四晚八点",
    content: "个人写作空间的专栏固定每周四晚八点截稿。",
    evidenceQuote: "每周四晚八点截稿",
    provenance: "stated",
    confidence: 1.0,
    worldScope: "real",
  });

  // 1. Default (`shareGlobalChatMemoryWithSpaces === undefined` -> true): personal Space turn recalls spc_personal_inbox memory!
  h.faux.setResponses([() => fauxAssistantMessage([fauxText("收到。")])]);
  const personalTurnOn = await h.api<{ memoryCitations: Array<{ id: string }> }>("POST", "/api/runtime/turn", {
    spaceId: spPersonal.id,
    prompt: "帮我检查本期的排版格式要求",
  });
  assert.equal(personalTurnOn.status, 200);
  assert.ok(
    personalTurnOn.json.memoryCitations.some((c) => c.id === globalPrefMem.id),
    "Personal space turn should recall global personal chat memory by default",
  );

  // 2. Conversely, unified spc_personal_inbox turn with `contextSpaceId: spPersonal.id` recalls spPersonal's memory!
  h.faux.setResponses([() => fauxAssistantMessage([fauxText("收到。")])]);
  const inboxWithCtxTurn = await h.api<{ memoryCitations: Array<{ id: string }> }>("POST", "/api/runtime/turn", {
    spaceId: "personal",
    contextSpaceId: spPersonal.id,
    prompt: "这期专栏什么时候截稿？",
  });
  assert.equal(inboxWithCtxTurn.status, 200);
  assert.ok(
    inboxWithCtxTurn.json.memoryCitations.some((c) => c.id === spaceProjMem.id),
    "Unified inbox turn with active personal contextSpaceId should recall contextSpace memory",
  );

  // 3. Hard Isolation: Shared Space NEVER recalls spc_personal_inbox memory!
  h.faux.setResponses([() => fauxAssistantMessage([fauxText("共享回复。")])]);
  const sharedTurn = await h.api<{ memoryCitations: Array<{ id: string }> }>("POST", "/api/runtime/turn", {
    spaceId: spShared.id,
    prompt: "查看当前共享空间的偏好",
  });
  assert.equal(sharedTurn.status, 200);
  assert.equal(
    sharedTurn.json.memoryCitations.some((c) => c.id === globalPrefMem.id),
    false,
    "Shared space MUST NEVER recall spc_personal_inbox memory",
  );

  // 4. Hard Isolation: Non-unrestricted (space-scoped) caller NEVER recalls spc_personal_inbox memory!
  h.faux.setResponses([() => fauxAssistantMessage([fauxText("受限会话回复。")])]);
  const scopedTurn = await h.api<{ memoryCitations: Array<{ id: string }> }>(
    "POST",
    "/api/runtime/turn",
    {
      spaceId: spPersonal.id,
      prompt: "检查排版格式",
    },
    "scoped",
  );
  assert.equal(scopedTurn.status, 200);
  assert.equal(
    scopedTurn.json.memoryCitations.some((c) => c.id === globalPrefMem.id),
    false,
    "Space-scoped caller MUST NEVER auto-grant spc_personal_inbox memory",
  );

  // 5. Toggle OFF via PUT /api/settings/model -> disables cross-recall in both directions!
  const toggleOff = await h.api<{ settings: { shareGlobalChatMemoryWithSpaces?: boolean } }>("PUT", "/api/settings/model", {
    defaultProvider: null,
    defaultModelId: null,
    defaultThinkingEffort: "off",
    shareGlobalChatMemoryWithSpaces: false,
    customGateways: [],
  });
  assert.equal(toggleOff.status, 200);
  assert.equal(toggleOff.json.settings.shareGlobalChatMemoryWithSpaces, false);

  h.faux.setResponses([() => fauxAssistantMessage([fauxText("关闭共享后回复。")])]);
  const personalTurnOff = await h.api<{ memoryCitations: Array<{ id: string }> }>("POST", "/api/runtime/turn", {
    spaceId: spPersonal.id,
    prompt: "再次检查排版格式",
  });
  assert.equal(
    personalTurnOff.json.memoryCitations.some((c) => c.id === globalPrefMem.id),
    false,
    "Toggle OFF must prevent recalling spc_personal_inbox memory in personal Spaces",
  );

  // 6. Toggle back ON, then shred spc_personal_inbox -> personal Space turn succeeds cleanly with 0 shredded leakage!
  await h.api("PUT", "/api/settings/model", {
    defaultProvider: null,
    defaultModelId: null,
    defaultThinkingEffort: "off",
    shareGlobalChatMemoryWithSpaces: true,
    customGateways: [],
  });
  const shredInbox = await h.api("POST", `/api/compartments/${PERSONAL_INBOX_COMPARTMENT_ID}/shred`);
  assert.equal(shredInbox.status, 200);

  h.faux.setResponses([() => fauxAssistantMessage([fauxText("销毁后正常回复。")])]);
  const afterShredTurn = await h.api<{ memoryCitations: Array<{ id: string }> }>("POST", "/api/runtime/turn", {
    spaceId: spPersonal.id,
    prompt: "销毁全局收件箱后继续在写作空间工作",
  });
  assert.equal(afterShredTurn.status, 200);
  assert.equal(afterShredTurn.json.memoryCitations.some((c) => c.id === globalPrefMem.id), false);
});

test("ALPHA7-BE-6: 2-file one-time approval never marks active standing TrustCell as scary revoked, and authority/trust-cell/grant endpoints emit plain Chinese reasons", async (t) => {
  const h = createAlpha7Harness(t);
  await h.start();

  const f1 = path.join(h.mountA, "one.md");
  const f2 = path.join(h.mountA, "two.md");
  fs.writeFileSync(f1, "one-v0", "utf8");
  fs.writeFileSync(f2, "two-v0", "utf8");

  const sp = (
    await h.api<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", {
      id: "spc_trust_plain_zh",
      name: "门店菜单空间",
      mountedFolders: [h.mountA],
    })
  ).json.space;

  // 1. Fresh space (0 cells): approving a 2-file batch commits cleanly and creates ZERO scary "revoked" cells
  const stage2Fresh = await h.api<{ status: string; fiberId: string }>("POST", `/api/spaces/${sp.id}/s2/batches`, {
    summary: "同时更新两份菜单文件",
    files: [
      { path: "one.md", newContent: "one-v1", expectedPreState: { existed: true, sha256: sha256("one-v0") } },
      { path: "two.md", newContent: "two-v1", expectedPreState: { existed: true, sha256: sha256("two-v0") } },
    ],
  });
  assert.equal(stage2Fresh.status, 202);
  const approve2Fresh = await h.api<{ status: string }>(
    "POST",
    `/api/spaces/${sp.id}/s2/fibers/${stage2Fresh.json.fiberId}/resume`,
    { approved: true },
  );
  assert.equal(approve2Fresh.status, 200);
  assert.equal(approve2Fresh.json.status, "committed");
  const cellsAfterFresh2 = await h.api<{ cells: Array<{ state: string; revokedReason: string | null }> }>(
    "GET",
    `/api/spaces/${sp.id}/trust-cells`,
  );
  assert.equal(cellsAfterFresh2.json.cells.length, 0, "One-time 2-file approval must not create a bogus revoked TrustCell");

  // 2. Promote a 1-file standing TrustCell (`maxFilesPerAction: 1`) to `"amortized"` via 5 single-file approvals
  let oneCur = "one-v1";
  for (let i = 1; i <= 5; i++) {
    const next = `one-learn-${i}`;
    const stg = await h.api<{ status: string; fiberId: string | null }>("POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: `单文件确认 ${i}`,
      files: [{ path: "one.md", newContent: next, expectedPreState: { existed: true, sha256: sha256(oneCur) } }],
    });
    if (stg.json.status === "suspended" && stg.json.fiberId) {
      await h.api("POST", `/api/spaces/${sp.id}/s2/fibers/${stg.json.fiberId}/resume`, { approved: true });
    }
    oneCur = next;
  }

  const cellsPromoted = await h.api<{ cells: Array<{ id: string; state: string; plainReason?: string | null; revokedReason: string | null }> }>(
    "GET",
    `/api/spaces/${sp.id}/trust-cells`,
  );
  assert.equal(cellsPromoted.json.cells.length, 1);
  assert.equal(cellsPromoted.json.cells[0]!.state, "amortized");
  CapabilityCellSchema.parse(cellsPromoted.json.cells[0]!);
  assert.match(cellsPromoted.json.cells[0]!.plainReason ?? "", /已自动放行/);

  // 3. Now stage & approve a 2-file batch while 1-file standing privilege is active:
  //    MUST ask for one-time confirmation AND preserve the 1-file standing privilege as `"amortized"`!
  const stage2WhileAmortized = await h.api<{ status: string; fiberId: string }>("POST", `/api/spaces/${sp.id}/s2/batches`, {
    summary: "双文件批量改动（单次确认）",
    files: [
      { path: "one.md", newContent: "one-pair", expectedPreState: { existed: true, sha256: sha256(oneCur) } },
      { path: "two.md", newContent: "two-pair", expectedPreState: { existed: true, sha256: sha256("two-v1") } },
    ],
  });
  assert.equal(stage2WhileAmortized.json.status, "suspended");
  const commit2WhileAmortized = await h.api<{ status: string }>(
    "POST",
    `/api/spaces/${sp.id}/s2/fibers/${stage2WhileAmortized.json.fiberId}/resume`,
    { approved: true },
  );
  assert.equal(commit2WhileAmortized.json.status, "committed");

  const authorityRes = await h.api<{
    cells: Array<{ id: string; state: string; revokedReason: string | null; plainReason?: string | null }>;
  }>("GET", `/api/spaces/${sp.id}/authority`);
  assert.equal(authorityRes.status, 200);
  assert.equal(authorityRes.json.cells.length, 1);
  assert.equal(authorityRes.json.cells[0]!.state, "amortized", "Active 1-file standing privilege must remain amortized");
  assert.equal(authorityRes.json.cells[0]!.revokedReason, null);

  // 4. Legacy English drift/revoke reasons translate cleanly to plain Chinese
  assert.equal(
    translateTrustReasonToPlainChinese("Files count (2) exceeded cell limit (1)"),
    "本次涉及 2 个文件，超出单次自动放行限额（1 个文件），已转为需手动确认",
  );

  // 5. WorkspaceGrant list & revoke responses provide plain-Chinese display reasons and pass strict contract schema
  const hGrant = createAlpha7Harness(t, { authorizationMode: "explicit_default_b" });
  await hGrant.start();
  const gf = path.join(hGrant.mountA, "g.md");
  fs.writeFileSync(gf, "g0", "utf8");
  const gSpace = (
    await hGrant.api<{ space: { id: string } }>("POST", "/api/spaces", {
      id: "spc_grant_zh",
      name: "持续托付空间",
      mountedFolders: [hGrant.mountA],
    })
  ).json.space;
  const gStage = await hGrant.api<{ fiberId: string; grantProposal: { proposalDigestSha256: string } }>(
    "POST",
    `/api/spaces/${gSpace.id}/s2/batches`,
    {
      summary: "申请持续托付",
      proposeDirectoryGrant: true,
      requestedTerm: { kind: "until_revoked" },
      files: [{ path: "g.md", newContent: "g1", expectedPreState: { existed: true, sha256: sha256("g0") } }],
    },
  );
  await hGrant.api("POST", `/api/spaces/${gSpace.id}/s2/fibers/${gStage.json.fiberId}/resume`, {
    approved: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: gStage.json.grantProposal.proposalDigestSha256 },
  });

  const activeGrantsRes = await hGrant.api("GET", `/api/spaces/${gSpace.id}/grants`);
  assert.equal(activeGrantsRes.status, 200);
  const parsedActiveList = WorkspaceGrantListResponseSchema.parse(activeGrantsRes.json);
  assert.equal(parsedActiveList.grants.length, 1);
  assert.match(parsedActiveList.grants[0]!.plainReason ?? "", /持续托付生效中/);

  const grantId = parsedActiveList.grants[0]!.id;
  const revokeRes = await hGrant.api<{ grant: { revokedReason: string | null; plainReason?: string | null } }>(
    "POST",
    `/api/spaces/${gSpace.id}/grants/${grantId}/revoke`,
    {},
  );
  assert.equal(revokeRes.status, 200);
  assert.equal(revokeRes.json.grant.revokedReason, "已由你手动撤销");
  assert.equal(revokeRes.json.grant.plainReason, "已由你手动撤销");
});
