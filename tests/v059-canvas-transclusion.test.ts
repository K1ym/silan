import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDaemon, type DaemonAuthContext, type DaemonHandle } from "../apps/daemon/src/index.ts";
import {
  CanvasBlockTransclusionSchema,
  ListBlockCanvasReferencesResponseSchema,
  PatchNoteBlockResponseSchema,
  type CanvasBlockTransclusion,
} from "../packages/contracts/src/index.ts";

interface ParsedSseFrame {
  event: string;
  id?: string;
  data: Record<string, unknown>;
}

async function openSseEventStream(params: {
  url: string;
  token: string;
  signal: AbortSignal;
}): Promise<{
  waitForEvent: (predicate: (frame: ParsedSseFrame) => boolean, timeoutMs?: number) => Promise<ParsedSseFrame>;
  frames: ParsedSseFrame[];
  close: () => void;
}> {
  const res = await fetch(params.url, {
    headers: {
      authorization: `Bearer ${params.token}`,
      accept: "text/event-stream",
    },
    signal: params.signal,
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
  assert.ok(res.body, "SSE response must have a readable body");

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  const frames: ParsedSseFrame[] = [];
  const waiters: Array<{ pred: (f: ParsedSseFrame) => boolean; resolve: (f: ParsedSseFrame) => void }> = [];
  let buffer = "";

  const pump = (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += dec.decode(value, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf("\n\n")) !== -1) {
          const rawBlock = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          if (!rawBlock.trim() || rawBlock.startsWith(":")) continue;
          let evName = "message";
          let id: string | undefined;
          const dataLines: string[] = [];
          for (const line of rawBlock.split("\n")) {
            if (line.startsWith("event:")) evName = line.slice(6).trim();
            else if (line.startsWith("id:")) id = line.slice(3).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length === 0) continue;
          const frame: ParsedSseFrame = {
            event: evName,
            ...(id ? { id } : {}),
            data: JSON.parse(dataLines.join("\n")) as Record<string, unknown>,
          };
          frames.push(frame);
          for (let i = waiters.length - 1; i >= 0; i--) {
            if (waiters[i]!.pred(frame)) {
              const w = waiters.splice(i, 1)[0]!;
              w.resolve(frame);
            }
          }
        }
      }
    } catch {
      // aborted or closed
    }
  })();

  const waitForEvent = (predicate: (frame: ParsedSseFrame) => boolean, timeoutMs = 4_000) => {
    const existing = frames.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise<ParsedSseFrame>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for SSE frame (got ${frames.length})`)), timeoutMs);
      waiters.push({
        pred: predicate,
        resolve(frame) {
          clearTimeout(timer);
          resolve(frame);
        },
      });
    });
  };

  await waitForEvent((f) => f.event === "synced");
  return {
    waitForEvent,
    frames,
    close() {
      void reader.cancel().catch(() => {});
      void pump;
    },
  };
}

function countBytesInDir(rootDir: string, needleText: string): number {
  const needle = Buffer.from(needleText, "utf8");
  let hits = 0;
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const buf = fs.readFileSync(full);
        for (let i = 0; (i = buf.indexOf(needle, i)) !== -1; i += needle.length) hits += 1;
      }
    }
  };
  walk(rootDir);
  return hits;
}

test("Cross-Canvas Live Block Transclusion: projection, multi-canvas write-through, SSE sync, 409 lock, IDOR, degradation & 0-byte Forget", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-transclusion-e2e-"));
  const dataDir = path.join(dir, "data");
  let daemon: DaemonHandle | null = null;
  const sseAbortA = new AbortController();
  const sseAbortB = new AbortController();

  t.after(async () => {
    sseAbortA.abort();
    sseAbortB.abort();
    try {
      await daemon?.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  daemon = await createDaemon({
    dataDir,
    port: 0,
    watchS2Assets: false,
    idleCognition: { enabled: false },
    authenticator({ authorization }): DaemonAuthContext {
      if (authorization === "Bearer human") return { ok: true, principal: "owner", isHuman: true };
      if (authorization === "Bearer human_a") return { ok: true, principal: "owner_a", isHuman: true, spaceId: "spc_a" };
      if (authorization === "Bearer agent_a") return { ok: true, principal: "silan:brain", isHuman: false, spaceId: "spc_a" };
      return { ok: false };
    },
  });

  const api = async (
    token: string,
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    route: string,
    body?: unknown,
  ) => {
    const res = await fetch(daemon!.url + route, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  assert.equal((await api("human", "POST", "/api/spaces", { id: "spc_a", name: "Space A" })).status, 201);
  assert.equal((await api("human", "POST", "/api/spaces", { id: "spc_b", name: "Space B" })).status, 201);

  // 1. Create a personal_mountable note mounted into BOTH Space A and Space B + a Space-B-exclusive secret note
  const mountNote = daemon.noteStore.createNote({
    id: "note_shared_src",
    spaceId: "personal",
    compartmentId: "cmp_personal",
    ownershipMode: "personal_mountable",
    title: "Master Quote Paragraph",
    author: "user",
    actorId: "human:owner",
    blocks: [
      { id: "blk_live", kind: "paragraph", content: "Original live paragraph v1" },
      { id: "blk_ai_live", kind: "paragraph", content: "AI editable block v1", author: "silan", actorId: "silan:brain" },
    ],
  });
  assert.equal(
    (
      await api("human", "PUT", `/api/notes/${mountNote.id}/mounts`, {
        mounts: [
          { spaceId: "spc_a", mountScope: "page" },
          { spaceId: "spc_b", mountScope: "page" },
        ],
      })
    ).status,
    200,
  );

  const exclusiveB = await api("human", "POST", "/api/spaces/spc_b/notes", {
    id: "note_b_only",
    title: "Space B Private",
    blocks: [{ id: "blk_b_secret", kind: "paragraph", content: "Private B content" }],
  });
  assert.equal(exclusiveB.status, 201);

  // 2. Contract & IDOR validation on canvas creation
  // refBlockId without refNoteId -> 400
  const noRefNote = await api("human", "POST", "/api/spaces/spc_a/canvases", {
    title: "Invalid ref",
    nodes: [{ id: "n_bad", type: "text", x: 0, y: 0, width: 200, height: 100, text: "", silan: { refBlockId: "blk_live" } }],
  });
  assert.equal(noRefNote.status, 400);

  // Cross-space IDOR refBlockId -> 403
  const crossSpaceRef = await api("human", "POST", "/api/spaces/spc_a/canvases", {
    title: "IDOR attempt",
    nodes: [
      {
        id: "n_idor",
        type: "text",
        x: 0,
        y: 0,
        width: 200,
        height: 100,
        text: "",
        silan: { refNoteId: "note_b_only", refBlockId: "blk_b_secret" },
      },
    ],
  });
  assert.equal(crossSpaceRef.status, 403);
  assert.equal(crossSpaceRef.json.code, "canvas_boundary_violation");

  // Missing block in readable note -> 404
  const missingBlkRef = await api("human", "POST", "/api/spaces/spc_a/canvases", {
    title: "Missing block",
    nodes: [
      {
        id: "n_miss",
        type: "text",
        x: 0,
        y: 0,
        width: 200,
        height: 100,
        text: "",
        silan: { refNoteId: mountNote.id, refBlockId: "blk_does_not_exist" },
      },
    ],
  });
  assert.equal(missingBlkRef.status, 404);
  assert.equal(missingBlkRef.json.code, "note_block_not_found");

  // 3. Create Canvas 1 & Canvas 2 in Space A + Canvas 3 in Space B all transcluding blk_live
  assert.equal(
    (
      await api("human", "POST", "/api/spaces/spc_a/canvases", {
        id: "cnv_a1",
        title: "Canvas A1",
        nodes: [
          {
            id: "node_a1",
            type: "text",
            x: 10,
            y: 20,
            width: 300,
            height: 160,
            text: "stale cached preview",
            silan: { refNoteId: mountNote.id, refBlockId: "blk_live" },
          },
          {
            id: "node_ai1",
            type: "text",
            x: 340,
            y: 20,
            width: 300,
            height: 160,
            text: "",
            silan: { refNoteId: mountNote.id, refBlockId: "blk_ai_live" },
          },
        ],
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await api("human", "POST", "/api/spaces/spc_a/canvases", {
        id: "cnv_a2",
        title: "Canvas A2",
        nodes: [
          {
            id: "node_a2",
            type: "text",
            x: 50,
            y: 60,
            width: 300,
            height: 160,
            text: "",
            silan: { refNoteId: mountNote.id, refBlockId: "blk_live" },
          },
        ],
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await api("human", "POST", "/api/spaces/spc_b/canvases", {
        id: "cnv_b1",
        title: "Canvas B1 Secret Title",
        nodes: [
          {
            id: "node_b1",
            type: "text",
            x: 0,
            y: 0,
            width: 300,
            height: 160,
            text: "",
            silan: { refNoteId: mountNote.id, refBlockId: "blk_live" },
          },
        ],
      })
    ).status,
    201,
  );

  // Verify JSON Canvas 1.0 export/import round-trips refBlockId cleanly
  const exportRes = await fetch(`${daemon.url}/api/spaces/spc_a/canvases/cnv_a1/export.canvas`, {
    headers: { authorization: "Bearer human" },
  });
  assert.equal(exportRes.status, 200);
  const exportedJson = (await exportRes.json()) as { nodes: Array<{ id: string; silan?: { refBlockId?: string } }> };
  assert.equal(exportedJson.nodes.find((n) => n.id === "node_a1")?.silan?.refBlockId, "blk_live");

  // 4. Backlinks / references authorization check
  const allRefs = await api("human", "GET", `/api/spaces/spc_a/notes/${mountNote.id}/blocks/blk_live/references`);
  assert.equal(allRefs.status, 200);
  const parsedAllRefs = ListBlockCanvasReferencesResponseSchema.parse(allRefs.json);
  assert.deepStrictEqual(
    parsedAllRefs.references.map((r) => r.canvasId).sort(),
    ["cnv_a1", "cnv_a2", "cnv_b1"],
  );

  // Scoped Space-A caller MUST NOT see Space B canvas title or ID!
  const scopedRefs = await api("human_a", "GET", `/api/spaces/spc_a/notes/${mountNote.id}/blocks/blk_live/backlinks`);
  assert.equal(scopedRefs.status, 200);
  const parsedScopedRefs = ListBlockCanvasReferencesResponseSchema.parse(scopedRefs.json);
  assert.deepStrictEqual(
    parsedScopedRefs.references.map((r) => r.canvasId).sort(),
    ["cnv_a1", "cnv_a2"],
  );
  assert.equal(JSON.stringify(scopedRefs.json).includes("Canvas B1 Secret Title"), false);

  // 5. Real SSE `/api/events` streams for Space A & Space B + Cross-Canvas Write-Through!
  const sseA = await openSseEventStream({
    url: `${daemon.url}/api/events?spaceId=spc_a`,
    token: "human_a",
    signal: sseAbortA.signal,
  });
  const sseB = await openSseEventStream({
    url: `${daemon.url}/api/events?spaceId=spc_b`,
    token: "human",
    signal: sseAbortB.signal,
  });

  // Edit via Canvas A1 transclusion endpoint!
  const editViaCanvas = await api(
    "human",
    "PATCH",
    "/api/spaces/spc_a/canvases/cnv_a1/nodes/node_a1/transclusion",
    {
      baseBlockRevision: 1,
      content: "Live edited from Canvas A1 -> synced everywhere!",
      changeSummary: "Updated from Canvas A1",
    },
  );
  assert.equal(editViaCanvas.status, 200);
  const parsedPatch = PatchNoteBlockResponseSchema.parse(editViaCanvas.json);
  assert.equal(parsedPatch.note.revision, 2);
  assert.equal(parsedPatch.block.content, "Live edited from Canvas A1 -> synced everywhere!");
  assert.equal(parsedPatch.block.attribution.revision, 2);
  assert.deepStrictEqual(parsedPatch.affectedCanvasIds, ["cnv_a1", "cnv_a2"]);

  // Both SSE streams immediately receive `note.updated` with `updatedBlockIds` & their own `affectedCanvasIds`
  const frameA = await sseA.waitForEvent(
    (f) => f.event === "note.updated" && f.data.entityId === mountNote.id && (f.data.payload as { revision?: number }).revision === 2,
  );
  assert.deepStrictEqual((frameA.data.payload as { updatedBlockIds?: string[] }).updatedBlockIds, ["blk_live"]);
  assert.deepStrictEqual((frameA.data.payload as { affectedCanvasIds?: string[] }).affectedCanvasIds, ["cnv_a1", "cnv_a2"]);

  const frameB = await sseB.waitForEvent(
    (f) => f.event === "note.updated" && f.data.entityId === mountNote.id && (f.data.payload as { revision?: number }).revision === 2,
  );
  assert.deepStrictEqual((frameB.data.payload as { updatedBlockIds?: string[] }).updatedBlockIds, ["blk_live"]);
  assert.deepStrictEqual((frameB.data.payload as { affectedCanvasIds?: string[] }).affectedCanvasIds, ["cnv_b1"]);

  sseA.close();
  sseB.close();

  // Verify Canvas A2 and Canvas B1 immediately project the updated text (Single Source of Truth)
  const getA2 = await api("human", "GET", "/api/spaces/spc_a/canvases/cnv_a2");
  assert.equal(getA2.status, 200);
  const transA2 = CanvasBlockTransclusionSchema.parse(
    (getA2.json.transclusions as Record<string, CanvasBlockTransclusion>).node_a2,
  );
  assert.equal(transA2.status, "resolved");
  if (transA2.status === "resolved") {
    assert.equal(transA2.content, "Live edited from Canvas A1 -> synced everywhere!");
    assert.equal(transA2.blockRevision, 2);
    assert.equal(transA2.noteRevision, 2);
  }

  const getB1 = await api("human", "GET", "/api/spaces/spc_b/canvases/cnv_b1");
  assert.equal(getB1.status, 200);
  const transB1 = CanvasBlockTransclusionSchema.parse(
    (getB1.json.transclusions as Record<string, CanvasBlockTransclusion>).node_b1,
  );
  assert.equal(transB1.status, "resolved");
  if (transB1.status === "resolved") {
    assert.equal(transB1.content, "Live edited from Canvas A1 -> synced everywhere!");
  }

  // Verify revision timeline captured `block_transclusion_edit`
  const revList = daemon.noteStore.listNoteRevisions(mountNote.id);
  assert.equal(revList.revisions[0]!.revision, 2);
  assert.equal(revList.revisions[0]!.sourceKind, "block_transclusion_edit");

  // 6. Optimistic lock 409 returns latest block content + revisions (never silently overwrites)
  const staleBlockEdit = await api("human", "PATCH", `/api/spaces/spc_a/notes/${mountNote.id}/blocks/blk_live`, {
    baseBlockRevision: 1,
    content: "Stale overwrite attempt",
  });
  assert.equal(staleBlockEdit.status, 409);
  assert.equal(staleBlockEdit.json.code, "revision_conflict");
  assert.equal(staleBlockEdit.json.actualBlockRevision, 2);
  assert.equal((staleBlockEdit.json.currentBlock as { content: string }).content, "Live edited from Canvas A1 -> synced everywhere!");

  // 7. HumanBlockProtectedError (403) + forged author (403) + Vault secret block (400)
  const agentBlockedHuman = await api(
    "agent_a",
    "PATCH",
    "/api/spaces/spc_a/canvases/cnv_a1/nodes/node_a1/transclusion",
    { baseBlockRevision: 2, content: "Agent tries to overwrite human block" },
  );
  assert.equal(agentBlockedHuman.status, 403);
  assert.equal(agentBlockedHuman.json.code, "human_block_protected");

  const agentForged = await api(
    "agent_a",
    "PATCH",
    "/api/spaces/spc_a/canvases/cnv_a1/nodes/node_ai1/transclusion",
    { baseBlockRevision: 1, content: "Forged", author: "user" },
  );
  assert.equal(agentForged.status, 403);

  // Agent CAN update AI-authored block!
  const agentAllowedAi = await api(
    "agent_a",
    "PATCH",
    "/api/spaces/spc_a/canvases/cnv_a1/nodes/node_ai1/transclusion",
    { baseBlockRevision: 1, content: "Agent updated own block" },
  );
  assert.equal(agentAllowedAi.status, 200);

  const SECRET_PASTE = "sk-proj-TRANSCLUSION_FIREWALL_BLOCK_1234567890abcdef";
  assert.equal(
    (
      await api("human", "POST", "/api/secrets", {
        name: "TRANS_SECRET",
        spaceId: "spc_a",
        kind: "api_key",
        value: SECRET_PASTE,
      })
    ).status,
    201,
  );
  const secretBlocked = await api(
    "human",
    "PATCH",
    "/api/spaces/spc_a/canvases/cnv_a1/nodes/node_a1/transclusion",
    { baseBlockRevision: 2, content: `Leaking ${SECRET_PASTE}` },
  );
  assert.equal(secretBlocked.status, 400);
  assert.equal(secretBlocked.json.error, "SecretPasteBlocked");

  // 8. Graceful Degradation: access_denied (unmount), missing_block (block deleted), missing_note (note deleted)
  assert.equal(
    (
      await api("human", "PUT", `/api/notes/${mountNote.id}/mounts`, {
        mounts: [{ spaceId: "spc_a", mountScope: "page" }],
      })
    ).status,
    200,
  );
  const afterUnmountB = await api("human", "GET", "/api/spaces/spc_b/canvases/cnv_b1");
  assert.equal(afterUnmountB.status, 200);
  assert.equal(
    (afterUnmountB.json.transclusions as Record<string, CanvasBlockTransclusion>).node_b1?.status,
    "access_denied",
  );
  // Attempting write-through from unmounted Space B returns 403
  assert.equal(
    (
      await api("human", "PATCH", "/api/spaces/spc_b/canvases/cnv_b1/nodes/node_b1/transclusion", {
        baseBlockRevision: 2,
        content: "Should fail after unmount",
      })
    ).status,
    403,
  );

  // Delete block blk_ai_live -> Canvas A1 reports missing_block (200, zero 500)
  daemon.noteStore.applyEdits(mountNote.id, {
    baseRevision: 3,
    author: "user",
    actorId: "human:owner",
    operations: [{ op: "delete", blockId: "blk_ai_live" }],
  });
  const afterBlkDel = await api("human", "GET", "/api/spaces/spc_a/canvases/cnv_a1");
  assert.equal(afterBlkDel.status, 200);
  assert.equal(
    (afterBlkDel.json.transclusions as Record<string, CanvasBlockTransclusion>).node_ai1?.status,
    "missing_block",
  );

  // Create Space-A note + transclusion card in Canvas A2 -> delete note -> Canvas A2 reports missing_note
  const DEL_CANARY = "TRANSCLUSION_FORGET_CANARY_90817";
  assert.equal(
    (
      await api("human", "POST", "/api/spaces/spc_a/notes", {
        id: "note_a_del",
        title: "Deletable",
        blocks: [{ id: "blk_del_1", kind: "paragraph", content: `To delete ${DEL_CANARY}` }],
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await api("human", "PATCH", "/api/spaces/spc_a/canvases/cnv_a2", {
        baseRevision: 1,
        operations: [
          {
            op: "upsert_node",
            node: {
              id: "node_del_ref",
              type: "text",
              x: 400,
              y: 0,
              width: 220,
              height: 120,
              text: "",
              silan: { refNoteId: "note_a_del", refBlockId: "blk_del_1" },
            },
          },
        ],
      })
    ).status,
    200,
  );
  assert.equal((await api("human", "DELETE", "/api/spaces/spc_a/notes/note_a_del")).status, 200);
  const afterNoteDel = await api("human", "GET", "/api/spaces/spc_a/canvases/cnv_a2");
  assert.equal(afterNoteDel.status, 200);
  assert.equal(
    (afterNoteDel.json.transclusions as Record<string, CanvasBlockTransclusion>).node_del_ref?.status,
    "missing_note",
  );

  // 8b. Mode A Shared Space isolation & Vault output redaction on transclusions
  daemon.store.createSpace(
    { id: "spc_shared", name: "Shared Room", status: "active", mountedFolders: [], tags: [] },
    daemon.kernel.getAuthorityEpoch(),
    { spaceKind: "shared" },
  );
  // Shared space MUST NOT reference a personal_mountable note via refBlockId
  const sharedCrossRef = await api("human", "POST", "/api/spaces/spc_shared/canvases", {
    title: "Shared Cross Ref",
    nodes: [
      {
        id: "n_sh_bad",
        type: "text",
        x: 0,
        y: 0,
        width: 200,
        height: 100,
        text: "",
        silan: { refNoteId: mountNote.id, refBlockId: "blk_live" },
      },
    ],
  });
  assert.equal(sharedCrossRef.status, 403);
  assert.equal(sharedCrossRef.json.code, "canvas_boundary_violation");

  // Shared space own note + own transclusion card + Vault redaction check
  const sharedNote = await api("human", "POST", "/api/spaces/spc_shared/notes", {
    id: "note_sh_1",
    title: "Shared Note",
    blocks: [{ id: "blk_sh_1", kind: "paragraph", content: "Shared body with RETRO_VAULT_SECRET_889900" }],
  });
  assert.equal(sharedNote.status, 201);
  assert.equal(
    (
      await api("human", "POST", "/api/spaces/spc_shared/canvases", {
        id: "cnv_sh_1",
        title: "Shared Canvas",
        nodes: [
          {
            id: "node_sh_1",
            type: "text",
            x: 0,
            y: 0,
            width: 240,
            height: 120,
            text: "",
            silan: { refNoteId: "note_sh_1", refBlockId: "blk_sh_1" },
          },
        ],
      })
    ).status,
    201,
  );
  // Register a shared-space Vault secret matching text already in blk_sh_1 -> GET canvas MUST redact transclusion content!
  assert.equal(
    (
      await api("human", "POST", "/api/secrets", {
        name: "SHARED_RETRO_SECRET",
        spaceId: "spc_shared",
        kind: "api_key",
        value: "RETRO_VAULT_SECRET_889900",
      })
    ).status,
    201,
  );
  const getSharedCanvas = await api("human", "GET", "/api/spaces/spc_shared/canvases/cnv_sh_1");
  assert.equal(getSharedCanvas.status, 200);
  const sharedTrans = (getSharedCanvas.json.transclusions as Record<string, CanvasBlockTransclusion>).node_sh_1;
  assert.equal(sharedTrans?.status, "resolved");
  if (sharedTrans?.status === "resolved") {
    assert.equal(sharedTrans.content.includes("RETRO_VAULT_SECRET_889900"), false);
  }

  // 9. Forget Space A -> 0 canary bytes on disk!
  assert.equal((await api("human", "DELETE", "/api/spaces/spc_a")).status, 200);
  await daemon.close();
  daemon = null;
  assert.equal(countBytesInDir(dataDir, DEL_CANARY), 0, "Forgotten space transclusion canary must leave 0 bytes on disk");
});

test("Cross-Canvas Transclusion R1 Red-Team Regressions: B3 non-human/scoped redaction on transclusions & 409, H1/M2 block-mount projection, L1 human-block 403 precedence, active-note Forget 0-byte, import/patch IDOR", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-transclusion-r1-"));
  const dataDir = path.join(dir, "data");
  let daemon: DaemonHandle | null = null;
  const sseAbortBlk = new AbortController();

  t.after(async () => {
    sseAbortBlk.abort();
    try {
      await daemon?.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  daemon = await createDaemon({
    dataDir,
    port: 0,
    watchS2Assets: false,
    idleCognition: { enabled: false },
    authenticator({ authorization }): DaemonAuthContext {
      if (authorization === "Bearer human") return { ok: true, principal: "owner", isHuman: true };
      if (authorization === "Bearer human_a") return { ok: true, principal: "owner_a", isHuman: true, spaceId: "spc_a" };
      if (authorization === "Bearer human_blk") return { ok: true, principal: "owner_blk", isHuman: true, spaceId: "spc_blk" };
      if (authorization === "Bearer agent_a") return { ok: true, principal: "silan:brain", isHuman: false, spaceId: "spc_a" };
      return { ok: false };
    },
  });

  const api = async (
    token: string,
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    route: string,
    body?: unknown,
  ) => {
    const res = await fetch(daemon!.url + route, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  assert.equal((await api("human", "POST", "/api/spaces", { id: "spc_a", name: "Space A" })).status, 201);
  assert.equal((await api("human", "POST", "/api/spaces", { id: "spc_b", name: "Space B" })).status, 201);
  assert.equal((await api("human", "POST", "/api/spaces", { id: "spc_blk", name: "Block Mounted" })).status, 201);

  // Space B private note for import & patch IDOR tests
  assert.equal(
    (
      await api("human", "POST", "/api/spaces/spc_b/notes", {
        id: "note_b_priv",
        title: "Private B",
        blocks: [{ id: "blk_b_priv", kind: "paragraph", content: "Top secret B" }],
      })
    ).status,
    201,
  );

  // Personal mountable note with 1 mounted block + 1 private unmounted sibling block + 1 AI block with retro Vault secrets
  const SPC_A_SECRET = "TRANS_R1_SPCA_SECRET_332211";
  const GLOBAL_SECRET = "TRANS_R1_GLOBAL_SECRET_665544";
  const PRIVATE_SIBLING_TEXT = "PRIVATE_SIBLING_BLOCK_NEVER_LEAK_7788";

  const srcNote = daemon.noteStore.createNote({
    id: "note_r1_src",
    spaceId: "personal",
    compartmentId: "cmp_personal",
    ownershipMode: "personal_mountable",
    title: "R1 Source",
    author: "user",
    actorId: "human:owner",
    blocks: [
      { id: "blk_hum_shared", kind: "paragraph", content: "Human shared v1" },
      { id: "blk_priv_sib", kind: "paragraph", content: PRIVATE_SIBLING_TEXT },
      {
        id: "blk_ai_sec",
        kind: "paragraph",
        content: `AI carries ${SPC_A_SECRET} and ${GLOBAL_SECRET}`,
        author: "silan",
        actorId: "silan:brain",
      },
    ],
  });
  // Advance blk_hum_shared to blockRevision 2
  daemon.noteStore.patchNoteBlock(srcNote.id, "blk_hum_shared", {
    baseBlockRevision: 1,
    content: "Human shared v2",
    author: "user",
    actorId: "human:owner",
  });
  // Advance blk_ai_sec to blockRevision 3
  daemon.noteStore.patchNoteBlock(srcNote.id, "blk_ai_sec", {
    baseBlockRevision: 1,
    content: `AI v3 carries ${SPC_A_SECRET} and ${GLOBAL_SECRET}`,
    author: "silan",
    actorId: "silan:brain",
  });

  assert.equal(
    (
      await api("human", "PUT", `/api/notes/${srcNote.id}/mounts`, {
        mounts: [
          { spaceId: "spc_a", mountScope: "page" },
          { spaceId: "spc_blk", mountScope: "block", blockId: "blk_hum_shared" },
        ],
      })
    ).status,
    200,
  );

  // Create a canvas with secrets in `canvasTitle` BEFORE retroactive Vault registration to test B3 on `/references` & `/backlinks`
  daemon.noteStore.createCanvas({
    id: "cnv_r1_sec_title",
    spaceId: "spc_a",
    compartmentId: daemon.store.getSpace("spc_a")!.compartmentId,
    title: `SecretTitle ${SPC_A_SECRET} and ${GLOBAL_SECRET}`,
    author: "user",
    actorId: "human:owner",
    nodes: [
      {
        id: "nd_ref_sec",
        type: "text",
        x: 0,
        y: 0,
        width: 240,
        height: 120,
        text: "",
        silan: { refNoteId: srcNote.id, refBlockId: "blk_ai_sec" },
      },
    ],
  });

  // Register Vault secrets retroactively
  assert.equal(
    (
      await api("human", "POST", "/api/secrets", {
        name: "SPCA_TRANS_KEY",
        spaceId: "spc_a",
        kind: "api_key",
        value: SPC_A_SECRET,
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await api("human", "POST", "/api/secrets", {
        name: "GLOBAL_TRANS_ORACLE_NAME",
        spaceId: null,
        kind: "api_key",
        value: GLOBAL_SECRET,
      })
    ).status,
    201,
  );

  assert.equal(
    (
      await api("human", "POST", "/api/spaces/spc_a/canvases", {
        id: "cnv_r1_a",
        title: "Canvas R1 A",
        nodes: [
          {
            id: "nd_ai",
            type: "text",
            x: 0,
            y: 0,
            width: 240,
            height: 120,
            text: "",
            silan: { refNoteId: srcNote.id, refBlockId: "blk_ai_sec" },
          },
          {
            id: "nd_hum",
            type: "text",
            x: 260,
            y: 0,
            width: 240,
            height: 120,
            text: "",
            silan: { refNoteId: srcNote.id, refBlockId: "blk_hum_shared" },
          },
        ],
      })
    ).status,
    201,
  );

  // --- B3: Non-human & space-scoped human GET canvas transclusions + 409 currentBlock MUST be Vault-redacted ---
  for (const caller of ["agent_a", "human_a"] as const) {
    const getC = await api(caller, "GET", "/api/spaces/spc_a/canvases/cnv_r1_a");
    assert.equal(getC.status, 200);
    const wire = JSON.stringify(getC.json.transclusions);
    assert.equal(wire.includes(SPC_A_SECRET), false, `B3 (${caller}): transclusion must redact Space Vault secret`);
    assert.equal(wire.includes(GLOBAL_SECRET), false, `B3 (${caller}): transclusion must redact Global Vault secret`);
    assert.equal(wire.includes("GLOBAL_TRANS_ORACLE_NAME"), false, `B3 (${caller}): global secret name must remain anonymous`);

    // Trigger 409 conflict with stale baseBlockRevision=1 on AI block -> currentBlock MUST be redacted too!
    const conflict = await api(caller, "PATCH", `/api/spaces/spc_a/notes/${srcNote.id}/blocks/blk_ai_sec`, {
      baseBlockRevision: 1,
      content: "Stale edit",
    });
    assert.equal(conflict.status, 409);
    const conflictWire = JSON.stringify(conflict.json);
    assert.equal(conflictWire.includes(SPC_A_SECRET), false, `B3 (${caller}): 409 currentBlock must redact Space secret`);
    assert.equal(conflictWire.includes(GLOBAL_SECRET), false, `B3 (${caller}): 409 currentBlock must redact Global secret`);
    // B3: `/references` and `/backlinks` MUST also redact `canvasTitle` for non-human & space-scoped human callers!
    for (const suffix of ["references", "backlinks"] as const) {
      const refRes = await api(caller, "GET", `/api/spaces/spc_a/notes/${srcNote.id}/blocks/blk_ai_sec/${suffix}`);
      assert.equal(refRes.status, 200);
      const refWire = JSON.stringify(refRes.json);
      assert.equal(refWire.includes("cnv_r1_sec_title"), true, `B3 (${caller}): reference entry must exist`);
      assert.equal(refWire.includes(SPC_A_SECRET), false, `B3 (${caller}): /${suffix} canvasTitle must redact Space secret`);
      assert.equal(refWire.includes(GLOBAL_SECRET), false, `B3 (${caller}): /${suffix} canvasTitle must redact Global secret`);
      assert.equal(refWire.includes("GLOBAL_TRANS_ORACLE_NAME"), false, `B3 (${caller}): /${suffix} must keep global secret anonymous`);
    }
  }

  // --- L1: Non-human with STALE baseBlockRevision targeting HUMAN block gets 403 (NOT 409), no currentBlock echo ---
  const l1Res = await api("agent_a", "PATCH", `/api/spaces/spc_a/notes/${srcNote.id}/blocks/blk_hum_shared`, {
    baseBlockRevision: 1, // stale (actual is 2)
    content: "Agent stale probe on human block",
  });
  assert.equal(l1Res.status, 403, "L1: non-human stale edit on human block must immediately return 403, not 409");
  assert.equal(l1Res.json.code, "human_block_protected");
  assert.equal(l1Res.json.currentBlock, undefined, "L1: 403 response must not echo currentBlock");

  // --- H1 & M2: Block-mounted write-through returns ONLY mounted block (zero private sibling leak) + filtered SSE ---
  assert.equal(
    (
      await api("human_blk", "POST", "/api/spaces/spc_blk/canvases", {
        id: "cnv_r1_blk",
        title: "Block Mounted Canvas",
        nodes: [
          {
            id: "nd_blk",
            type: "text",
            x: 0,
            y: 0,
            width: 240,
            height: 120,
            text: "",
            silan: { refNoteId: srcNote.id, refBlockId: "blk_hum_shared" },
          },
        ],
      })
    ).status,
    201,
  );
  const blkPatch = await api(
    "human_blk",
    "PATCH",
    "/api/spaces/spc_blk/canvases/cnv_r1_blk/nodes/nd_blk/transclusion",
    { baseBlockRevision: 2, content: "Edited via block-mounted canvas" },
  );
  assert.equal(blkPatch.status, 200);
  const blkPatchWire = JSON.stringify(blkPatch.json);
  assert.equal(blkPatchWire.includes(PRIVATE_SIBLING_TEXT), false, "H1: block-mounted write-through must NEVER leak unmounted sibling block text");
  assert.equal(blkPatchWire.includes("blk_priv_sib"), false, "H1: block-mounted write-through must NEVER leak unmounted sibling block ID");
  assert.deepStrictEqual(
    ((blkPatch.json.note as { blocks: Array<{ id: string }> }).blocks).map((b) => b.id),
    ["blk_hum_shared"],
  );
  // H-NEW-1: Block-mounted write-through must NOT diff unmounted private AI sibling blocks (`blk_ai_sec`) into `spc_blk` override feedback!
  await new Promise((r) => setTimeout(r, 80));
  const spcBlkMems = await api("human", "GET", "/api/memory?spaceId=spc_blk");
  assert.equal(spcBlkMems.status, 200);
  const spcBlkMemWire = JSON.stringify(spcBlkMems.json);
  assert.equal(spcBlkMemWire.includes("blk_ai_sec"), false, "H-NEW-1: unmounted sibling block ID must not leak into space override feedback");
  assert.equal(spcBlkMemWire.includes("AI v3 carries"), false, "H-NEW-1: unmounted sibling AI block text must not leak into space override feedback");
  assert.equal(spcBlkMemWire.includes(PRIVATE_SIBLING_TEXT), false, "H-NEW-1: unmounted private sibling text must not leak");

  // M2: Editing BOTH mounted block and private sibling block from page-mounted Space A filters `updatedBlockIds` for `spc_blk`!
  const sseBlk = await openSseEventStream({
    url: `${daemon.url}/api/events?spaceId=spc_blk`,
    token: "human_blk",
    signal: sseAbortBlk.signal,
  });
  const editMixed = await api("human", "POST", `/api/spaces/spc_a/notes/${srcNote.id}/edits`, {
    baseRevision: 4,
    operations: [
      { op: "update", blockId: "blk_hum_shared", content: "Updated mounted block rev 5" },
      { op: "update", blockId: "blk_priv_sib", content: `${PRIVATE_SIBLING_TEXT} rev 5` },
    ],
  });
  assert.equal(editMixed.status, 200);
  const blkFrame = await sseBlk.waitForEvent(
    (f) => f.event === "note.updated" && f.data.entityId === srcNote.id && (f.data.payload as { revision?: number }).revision === 5,
  );
  assert.deepStrictEqual(
    (blkFrame.data.payload as { updatedBlockIds?: string[] }).updatedBlockIds,
    ["blk_hum_shared"],
    "M2: block-mounted space SSE event must NOT include unmounted sibling block ID",
  );
  sseBlk.close();

  // --- Cross-Space IDOR on POST /canvases/import AND PATCH /canvases/:id ---
  const importIdor = await api("human", "POST", "/api/spaces/spc_a/canvases/import", {
    title: "Imported IDOR Canvas",
    canvas: {
      nodes: [
        {
          id: "imp_n1",
          type: "text",
          x: 0,
          y: 0,
          width: 200,
          height: 100,
          text: "",
          silan: { refNoteId: "note_b_priv", refBlockId: "blk_b_priv" },
        },
      ],
      edges: [],
    },
  });
  assert.equal(importIdor.status, 403);
  assert.equal(importIdor.json.code, "canvas_boundary_violation");

  const patchIdor = await api("human", "PATCH", "/api/spaces/spc_a/canvases/cnv_r1_a", {
    baseRevision: 1,
    operations: [
      {
        op: "upsert_node",
        node: {
          id: "patch_idor_node",
          type: "text",
          x: 0,
          y: 0,
          width: 200,
          height: 100,
          text: "",
          silan: { refNoteId: "note_b_priv", refBlockId: "blk_b_priv" },
        },
      },
    ],
  });
  assert.equal(patchIdor.status, 403);
  assert.equal(patchIdor.json.code, "canvas_boundary_violation");

  // Cross-space note edit & markdown import MUST map NoteBoundaryError to 403 (never 500) for both human & agent
  for (const caller of ["agent_a", "human"] as const) {
    const editIdor = await api(caller, "POST", "/api/spaces/spc_a/notes/note_b_priv/edits", {
      baseRevision: 1,
      operations: [{ op: "update", blockId: "blk_b_priv", content: "Cross-space edit attempt" }],
    });
    assert.equal(editIdor.status, 403, `cross-space /edits (${caller}) must return 403, not 500`);
    const mdIdor = await api(caller, "POST", "/api/spaces/spc_a/notes/note_b_priv/import-markdown", {
      baseRevision: 1,
      markdown: "Cross-space import attempt",
    });
    assert.equal(mdIdor.status, 403, `cross-space /import-markdown (${caller}) must return 403, not 500`);
  }

  // --- Active (non-deleted) Transclusion Note 0-byte Forget ---
  const ACTIVE_CANARY = "ACTIVE_TRANSCLUSION_SPACE_A_CANARY_91827";
  assert.equal(
    (
      await api("human", "POST", "/api/spaces/spc_a/notes", {
        id: "note_active_a",
        title: `Active ${ACTIVE_CANARY}`,
        blocks: [{ id: "blk_act_1", kind: "paragraph", content: `Live content ${ACTIVE_CANARY}` }],
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await api("human", "POST", "/api/spaces/spc_a/canvases", {
        id: "cnv_active_a",
        title: "Active Transclusion Canvas",
        nodes: [
          {
            id: "nd_act",
            type: "text",
            x: 0,
            y: 0,
            width: 240,
            height: 120,
            text: "",
            silan: { refNoteId: "note_active_a", refBlockId: "blk_act_1" },
          },
        ],
      })
    ).status,
    201,
  );
  assert.equal((await api("human", "DELETE", "/api/spaces/spc_a")).status, 200);
  await daemon.close();
  daemon = null;
  assert.equal(countBytesInDir(dataDir, ACTIVE_CANARY), 0, "Active transclusion note canary must leave 0 bytes after Space Forget");
});
