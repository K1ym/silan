import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDaemon } from "../apps/daemon/src/index.ts";
import {
  isSafeMountDisplayName,
  isSafeMountRelativePath,
  isSafeSpaceApiPath,
  PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
  PERSONAL_KNOWLEDGE_SPACE_ID,
  SpaceContentsResponseSchema,
  SpaceMountBrowseResponseSchema,
  type SpaceContentsResponse,
  type SpaceMountBrowseResponse,
} from "../packages/contracts/src/index.ts";
import type { ClockSource } from "../packages/kernel/src/index.ts";
import { buildListNoteSummariesQuery } from "../packages/notes/src/index.ts";

const T0 = 1_762_000_000_000;

function makeMutableClock(startMs = T0): ClockSource & { advance(ms: number): void } {
  let now = startMs;
  let mono = 30_000;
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

test("SPACE-CONTENTS-CONTRACT: Browser-safe schemas block host paths, forged stable mount IDs, and bodies", () => {
  const globalObj = globalThis as { Buffer?: unknown };
  const savedBuffer = globalObj.Buffer;
  try {
    globalObj.Buffer = undefined;

    for (const ok of ["冬季刊资料", "docs"]) assert.equal(isSafeMountDisplayName(ok), true);
    for (const bad of ["/tmp/docs", "C:\\Users\\docs", "C:docs", "..", "a/b"]) {
      assert.equal(isSafeMountDisplayName(bad), false);
    }
    for (const ok of ["report.md", "nested/deep"]) assert.equal(isSafeMountRelativePath(ok), true);
    for (const bad of ["/etc/passwd", "../secret", "a\\b", "~/docs", "C:a", "a/%2e%2e/b", "a//b"]) {
      assert.equal(isSafeMountRelativePath(bad), false);
    }
    assert.equal(isSafeSpaceApiPath("/api/spaces/spc_1/contents/mounts/sref_0123456789abcdef0123456789abcdef"), true);
    assert.equal(isSafeSpaceApiPath("/home/user/docs"), false);
    assert.equal(isSafeSpaceApiPath("https://evil.example/api/spaces/spc_1/contents"), false);

    const sampleMount = {
      kind: "mounted_folder" as const,
      snapshotIndex: 0,
      snapshotRef: "sref_0123456789abcdef0123456789abcdef",
      idStability: "ephemeral_snapshot_only" as const,
      usableForAuthorization: false as const,
      name: "docs",
      duplicateNameOrdinal: null,
      browseEndpoint: "/api/spaces/spc_demo/contents/mounts/sref_0123456789abcdef0123456789abcdef",
    };
    const valid = SpaceContentsResponseSchema.parse({
      cursor: 1,
      authorityEpoch: 1,
      includeArchived: false,
      space: {
        id: "spc_demo",
        name: "Demo",
        status: "active",
        spaceKind: "personal",
        lifecycleState: "active",
        createdAtMs: T0,
        updatedAtMs: T0,
      },
      mounts: [sampleMount],
      mountsMeta: {
        browseAvailable: true,
        unavailableCount: 0,
        hasUnavailableMounts: false,
        idStability: "ephemeral_snapshot_only",
        usableForAuthorization: false,
      },
      notes: [],
      canvases: [],
      counts: { mounts: 1, notes: 0, canvases: 0, total: 1 },
    });
    assert.equal(valid.mounts[0]?.idStability, "ephemeral_snapshot_only");

    SpaceMountBrowseResponseSchema.parse({
      cursor: 1,
      authorityEpoch: 1,
      spaceId: "spc_demo",
      mount: sampleMount,
      subpath: "nested",
      entries: [{ name: "a.md", relativePath: "nested/a.md", kind: "file", sizeBytes: 12 }],
      visitedCount: 1,
      skippedCount: 0,
      maxEntries: 100,
      truncated: false,
      truncatedReason: null,
    });

    for (const bad of [
      { ...valid, mounts: [{ ...sampleMount, name: "/home/alice/docs" }] },
      { ...valid, mounts: [{ ...sampleMount, snapshotRef: "mnt_0" }] },
      { ...valid, mounts: [{ ...sampleMount, idStability: "stable" }] },
      { ...valid, mounts: [{ ...sampleMount, usableForAuthorization: true }] },
      { ...valid, mounts: [{ ...sampleMount, path: "/home/alice/docs" }] },
      { ...valid, mountsMeta: { ...valid.mountsMeta, unavailableCount: 1, hasUnavailableMounts: false } },
      { ...valid, counts: { mounts: 2, notes: 0, canvases: 0, total: 2 } },
    ]) {
      assert.equal(SpaceContentsResponseSchema.safeParse(bad).success, false);
    }
    assert.equal(
      SpaceMountBrowseResponseSchema.safeParse({
        cursor: 1,
        authorityEpoch: 1,
        spaceId: "spc_demo",
        mount: sampleMount,
        subpath: "/etc",
        entries: [],
        visitedCount: 0,
        skippedCount: 0,
        maxEntries: 100,
        truncated: false,
        truncatedReason: null,
      }).success,
      false,
    );
  } finally {
    globalObj.Buffer = savedBuffer;
  }
});

test("SPACE-CONTENTS-E2E: Per-mount isolation, bounded browse, stale-ref protection, dedup, no-body projection, canvas delete, and auth/shared/archive/shred gates", async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-space-contents-"));
  const dataDir = path.join(rootDir, "daemon-data");
  const mkMount = (parentTag: string, leaf: string) => {
    const dir = path.join(rootDir, parentTag, leaf);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };

  const mountDocsA = mkMount("host_secret_parent_alpha", "docs");
  const mountDocsB = mkMount("host_secret_parent_beta", "docs");
  const mountDocsC = mkMount("host_secret_parent_gamma", "docs");
  const mountSolo = mkMount("host_secret_solo", "archive-files");
  const mountBeta = mkMount("host_secret_beta_mount", "docs");

  fs.mkdirSync(path.join(mountDocsA, "nested", "deep"), { recursive: true });
  const originalReportText = "ORIGINAL_MOUNTED_FILE_REPORT_V1_DO_NOT_DELETE";
  fs.writeFileSync(path.join(mountDocsA, "report.md"), originalReportText, "utf8");
  fs.writeFileSync(path.join(mountDocsA, "nested", "mid.txt"), "MID_FILE_CONTENT_SECRET", "utf8");
  fs.writeFileSync(path.join(mountDocsA, "nested", "deep", "DEEP_TREE_SENTINEL.txt"), "SHOULD_NEVER_BE_SCANNED", "utf8");
  fs.writeFileSync(path.join(mountDocsB, "second-root.txt"), "SECOND_MOUNT_FILE_CONTENT_SECRET", "utf8");
  fs.writeFileSync(path.join(mountDocsC, "third-root.txt"), "THIRD_MOUNT_FILE_CONTENT_SECRET", "utf8");
  fs.writeFileSync(path.join(mountSolo, "standalone.txt"), "FILES_INDEPENDENT_OF_NOTES_AND_CANVASES", "utf8");
  fs.writeFileSync(path.join(mountBeta, "beta-only.txt"), "BETA_MOUNT_FILE", "utf8");

  const HUMAN_TOK = "tok_human_unrestricted_contents";
  const AGENT_UNBOUND_TOK = "tok_agent_unbound_contents";
  const AGENT_A_TOK = "tok_agent_space_a_contents";
  const HUMAN_B_TOK = "tok_human_space_b_contents";

  const clock = makeMutableClock();
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    clock,
    disableExternalHarnesses: true,
    authenticator: (ctx) => {
      if (ctx.authorization === `Bearer ${HUMAN_TOK}`) return { ok: true, principal: "lev", isHuman: true };
      if (ctx.authorization === `Bearer ${AGENT_UNBOUND_TOK}`) return { ok: true, principal: "agent-0", isHuman: false };
      if (ctx.authorization === `Bearer ${AGENT_A_TOK}`) return { ok: true, principal: "agent-a", isHuman: false, spaceId: "spc_alpha" };
      if (ctx.authorization === `Bearer ${HUMAN_B_TOK}`) return { ok: true, principal: "human-b", isHuman: true, spaceId: "spc_beta" };
      return { ok: false };
    },
  });
  t.after(async () => {
    await daemon.close().catch(() => {});
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  const preimagesDir = path.join(daemon.kernel.dir, "preimages");
  const postSpace = async (id: string, name: string, mountedFolders: string[] = []) => {
    const res = await apiJson(daemon.url, "/api/spaces", {
      method: "POST",
      token: HUMAN_TOK,
      body: { id, name, mountedFolders },
    });
    assert.equal(res.status, 201);
  };

  // 1. Empty space & untouched /snapshot default behavior + zero compute/side effects.
  await postSpace("spc_empty", "Empty Folder Space");
  const cursorBefore = daemon.store.getLatestCursor();
  const emptyRes = await apiJson<SpaceContentsResponse>(daemon.url, "/api/spaces/spc_empty/contents", { token: HUMAN_TOK });
  assert.equal(emptyRes.status, 200);
  const emptyParsed = SpaceContentsResponseSchema.parse(emptyRes.json);
  assert.deepStrictEqual(emptyParsed.counts, { mounts: 0, notes: 0, canvases: 0, total: 0 });
  assert.equal(emptyParsed.mountsMeta.browseAvailable, false);
  assert.equal(emptyParsed.mountsMeta.unavailableCount, 0);
  assert.equal(daemon.store.getLatestCursor(), cursorBefore);
  assert.equal(fs.existsSync(preimagesDir), false);

  const snapEmpty = await apiJson<{ space: { id: string }; files: { included: boolean } }>(
    daemon.url,
    "/api/spaces/spc_empty/snapshot",
    { token: HUMAN_TOK },
  );
  assert.equal(snapEmpty.status, 200);
  assert.equal(snapEmpty.json.files.included, true);

  // 2. Files independent of notes/canvases (lazy mount root list, on-demand bounded 1-level browse, no preimages).
  await postSpace("spc_files_only", "Files Only Space", [mountSolo]);
  const soloRes = await apiJson<SpaceContentsResponse>(daemon.url, "/api/spaces/spc_files_only/contents", { token: HUMAN_TOK });
  assert.equal(soloRes.status, 200);
  const solo = SpaceContentsResponseSchema.parse(soloRes.json);
  assert.deepStrictEqual(solo.counts, { mounts: 1, notes: 0, canvases: 0, total: 1 });
  assert.equal(solo.mounts[0]?.name, "archive-files");
  assert.equal(soloRes.raw.includes(mountSolo), false);
  assert.equal(soloRes.raw.includes("standalone.txt"), false, "GET /contents must stay lazy and not scan mount children");

  const soloBrowseRes = await apiJson<SpaceMountBrowseResponse>(daemon.url, solo.mounts[0]!.browseEndpoint, { token: HUMAN_TOK });
  assert.equal(soloBrowseRes.status, 200);
  const soloBrowse = SpaceMountBrowseResponseSchema.parse(soloBrowseRes.json);
  assert.deepStrictEqual(
    soloBrowse.entries.map((e) => e.relativePath),
    ["standalone.txt"],
  );
  assert.equal(soloBrowseRes.raw.includes(mountSolo), false);
  assert.equal(soloBrowseRes.raw.includes("FILES_INDEPENDENT_OF_NOTES_AND_CANVASES"), false, "Browse must not return file contents");
  assert.equal(fs.existsSync(preimagesDir), false, "Browse must not create preimages/");

  // 3. Space Alpha (2 same-named mounts + 2 same-named notes + 2 same-named canvases + memory + mounted personal note + Space Beta).
  await postSpace("spc_alpha", "Alpha Research", [mountDocsA, mountDocsB]);
  await postSpace("spc_beta", "Beta Confidential", [mountBeta]);

  clock.advance(1000);
  const noteA1 = (
    await apiJson<{ note: { id: string } }>(daemon.url, "/api/spaces/spc_alpha/notes", {
      method: "POST",
      token: HUMAN_TOK,
      body: { title: "Quarterly Plan", markdown: "# Overview\n\nNOTE_BODY_ALPHA_SECRET_999", tags: ["planning"] },
    })
  ).json.note;
  clock.advance(1000);
  const noteA2 = (
    await apiJson<{ note: { id: string } }>(daemon.url, "/api/spaces/spc_alpha/notes", {
      method: "POST",
      token: HUMAN_TOK,
      body: { title: "Quarterly Plan", markdown: "# Alternate\n\nNOTE_BODY_BETA_SECRET_888", tags: ["draft"] },
    })
  ).json.note;

  const alphaCmp = daemon.store.getSpace("spc_alpha")!.compartmentId;
  const archivedWikiNote = daemon.noteStore.createNote({
    spaceId: "spc_alpha",
    compartmentId: alphaCmp,
    title: "Archived Old Note",
    author: "user",
    actorId: "human:lev",
    markdown: "ARCHIVED_NOTE_BODY_SECRET_444",
    wikiStatus: "archived",
    nowMs: clock.wallNowMs(),
  });
  const personalMounted = daemon.noteStore.createNote({
    spaceId: PERSONAL_KNOWLEDGE_SPACE_ID,
    compartmentId: PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
    title: "Shared Personal Checklist",
    ownershipMode: "personal_mountable",
    author: "user",
    actorId: "human:lev",
    markdown: "PERSONAL_MOUNTED_BODY_SECRET_333",
    nowMs: clock.wallNowMs(),
  });
  daemon.noteStore.mountNote(personalMounted.id, [{ spaceId: "spc_alpha", spaceCompartmentId: alphaCmp }], "human:lev", clock.wallNowMs());
  const personalUnmounted = daemon.noteStore.createNote({
    spaceId: PERSONAL_KNOWLEDGE_SPACE_ID,
    compartmentId: PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
    title: "Private Unmounted Personal Note",
    ownershipMode: "personal_mountable",
    author: "user",
    actorId: "human:lev",
    markdown: "PERSONAL_UNMOUNTED_SECRET_222",
    nowMs: clock.wallNowMs(),
  });

  // Also mount two personal_mountable notes owned by a third active space to prove per-request ownerSpace dedup.
  await postSpace("spc_owner_src", "Source Space");
  const srcCmp = daemon.store.getSpace("spc_owner_src")!.compartmentId;
  for (const suffix of ["1", "2"]) {
    const extNote = daemon.noteStore.createNote({
      spaceId: "spc_owner_src",
      compartmentId: srcCmp,
      title: `External Mounted ${suffix}`,
      ownershipMode: "personal_mountable",
      author: "user",
      actorId: "human:lev",
      markdown: `EXT_MOUNTED_BODY_${suffix}`,
      nowMs: clock.wallNowMs(),
    });
    daemon.noteStore.mountNote(extNote.id, [{ spaceId: "spc_alpha", spaceCompartmentId: alphaCmp }], "human:lev", clock.wallNowMs());
  }

  clock.advance(1000);
  const canvasA1 = (
    await apiJson<{ canvas: { id: string } }>(daemon.url, "/api/spaces/spc_alpha/canvases", {
      method: "POST",
      token: HUMAN_TOK,
      body: {
        title: "Quarterly Plan",
        kind: "evidence_board",
        nodes: [
          { id: "node_file_1", type: "file", file: "report.md", x: 0, y: 0, width: 300, height: 200 },
          {
            id: "node_note_ref",
            type: "text",
            text: "CANVAS_NODE_GAMMA_SECRET_777",
            x: 340,
            y: 0,
            width: 300,
            height: 200,
            silan: { refNoteId: noteA1.id },
          },
        ],
        edges: [{ id: "edge_1", fromNode: "node_file_1", toNode: "node_note_ref", label: "supports" }],
      },
    })
  ).json.canvas;
  clock.advance(1000);
  const canvasA2 = (
    await apiJson<{ canvas: { id: string } }>(daemon.url, "/api/spaces/spc_alpha/canvases", {
      method: "POST",
      token: HUMAN_TOK,
      body: {
        title: "Quarterly Plan",
        kind: "mindmap",
        nodes: [{ id: "node_mind_1", type: "text", text: "CANVAS_NODE_DELTA_SECRET_666", x: 10, y: 10, width: 240, height: 120 }],
        edges: [],
      },
    })
  ).json.canvas;

  assert.equal(
    (
      await apiJson(daemon.url, "/api/memory", {
        method: "POST",
        token: HUMAN_TOK,
        body: { scope: "space", spaceId: "spc_alpha", title: "Alpha Memory", content: "MEMORY_SECRET_555", evidenceQuote: "MEMORY_SECRET_555" },
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await apiJson(daemon.url, "/api/spaces/spc_beta/notes", {
        method: "POST",
        token: HUMAN_TOK,
        body: { title: "BETA_ONLY_NOTE", markdown: "BETA_ONLY_BODY_111" },
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await apiJson(daemon.url, "/api/spaces/spc_beta/canvases", {
        method: "POST",
        token: HUMAN_TOK,
        body: { title: "BETA_ONLY_CANVAS", nodes: [], edges: [] },
      })
    ).status,
    201,
  );

  // 4. Real production call verification: listNotes NEVER invoked; shred & ownerSpace lookups deduplicated per-request (no cross-request cache).
  let listNotesCalls = 0;
  let listNoteSummariesCalls = 0;
  const shredChecksByCmp = new Map<string, number>();
  const getSpaceCallsById = new Map<string, number>();

  const origListNotes = daemon.noteStore.listNotes.bind(daemon.noteStore);
  const origListNoteSummaries = daemon.noteStore.listNoteSummaries.bind(daemon.noteStore);
  const origMemShredded = daemon.memoryStore.isCompartmentShredded.bind(daemon.memoryStore);
  const origGetSpace = daemon.store.getSpace.bind(daemon.store);

  daemon.noteStore.listNotes = ((...args: Parameters<typeof origListNotes>) => {
    listNotesCalls += 1;
    return origListNotes(...args);
  }) as typeof daemon.noteStore.listNotes;
  daemon.noteStore.listNoteSummaries = ((...args: Parameters<typeof origListNoteSummaries>) => {
    listNoteSummariesCalls += 1;
    return origListNoteSummaries(...args);
  }) as typeof daemon.noteStore.listNoteSummaries;
  daemon.memoryStore.isCompartmentShredded = ((cmpId: string) => {
    shredChecksByCmp.set(cmpId, (shredChecksByCmp.get(cmpId) ?? 0) + 1);
    return origMemShredded(cmpId);
  }) as typeof daemon.memoryStore.isCompartmentShredded;
  daemon.store.getSpace = ((id: string) => {
    getSpaceCallsById.set(id, (getSpaceCallsById.get(id) ?? 0) + 1);
    return origGetSpace(id);
  }) as typeof daemon.store.getSpace;

  let alphaRes: { status: number; json: SpaceContentsResponse; raw: string };
  try {
    alphaRes = await apiJson<SpaceContentsResponse>(daemon.url, "/api/spaces/spc_alpha/contents", { token: HUMAN_TOK });
  } finally {
    daemon.noteStore.listNotes = origListNotes;
    daemon.noteStore.listNoteSummaries = origListNoteSummaries;
    daemon.memoryStore.isCompartmentShredded = origMemShredded;
    daemon.store.getSpace = origGetSpace;
  }

  assert.equal(alphaRes.status, 200);
  const alpha = SpaceContentsResponseSchema.parse(alphaRes.json);
  assert.equal(listNotesCalls, 0, "GET /contents must NEVER call full-body noteStore.listNotes()");
  assert.equal(listNoteSummariesCalls, 1, "GET /contents must use storage-layer noteStore.listNoteSummaries()");
  // Route checks space once + buildSpaceContents checks space.compartmentId at most once across 2 notes & 2 canvases,
  // and each mounted compartment (cmp_personal, srcCmp) at most once (plus 1 in collectLiveMemoryExclusions for active spaces).
  assert.ok((shredChecksByCmp.get(PERSONAL_KNOWLEDGE_COMPARTMENT_ID) ?? 0) <= 1, "cmp_personal shred check must run once per request");
  assert.ok((shredChecksByCmp.get(alphaCmp) ?? 0) <= 3, `Expected deduped shred checks for ${alphaCmp}, got ${shredChecksByCmp.get(alphaCmp)}`);
  assert.equal(getSpaceCallsById.get("spc_owner_src"), 1, "Two mounted notes from spc_owner_src must share 1 getSpace() lookup per request");

  // Inspect actual production SQL from buildListNoteSummariesQuery (no hand-copied SQL) via live EXPLAIN QUERY PLAN.
  const prodQuery = buildListNoteSummariesQuery({ spaceId: "spc_alpha", includeMounted: true, excludeArchivedWikiStatus: true });
  assert.equal(/\b(?:content|summary|note_fts)\b/i.test(prodQuery.sql), false, "Production SQL must not select note bodies/summaries/FTS");
  const planText = (
    daemon.noteStore.getDatabase().prepare(`EXPLAIN QUERY PLAN ${prodQuery.sql}`).all(...prodQuery.params) as Array<{ detail: string }>
  )
    .map((r) => r.detail)
    .join("\n");
  assert.match(planText, /idx_notes_space/);
  assert.match(planText, /idx_note_space_mounts_space/);
  assert.equal(/\bSCAN notes\b/.test(planText), false, `Expected index search on notes, got:\n${planText}`);

  // 5. Same-named mounts, notes, canvases + distinct per-root browse endpoints + zero leakage.
  assert.equal(alpha.mounts.length, 2);
  const [mountA, mountB] = alpha.mounts as [SpaceContentsResponse["mounts"][0], SpaceContentsResponse["mounts"][0]];
  assert.equal(mountA.name, "docs");
  assert.equal(mountB.name, "docs");
  assert.equal(mountA.duplicateNameOrdinal, 1);
  assert.equal(mountB.duplicateNameOrdinal, 2);
  assert.notEqual(mountA.snapshotRef, mountB.snapshotRef);
  assert.notEqual(mountA.browseEndpoint, mountB.browseEndpoint);

  // Open each same-named mount individually (bounded 1-level, subpath drill-down, traversal blocked).
  const browseARes = await apiJson<SpaceMountBrowseResponse>(daemon.url, mountA.browseEndpoint, { token: HUMAN_TOK });
  assert.equal(browseARes.status, 200);
  const browseA = SpaceMountBrowseResponseSchema.parse(browseARes.json);
  assert.deepStrictEqual(browseA.entries.map((e) => e.relativePath), ["nested", "report.md"]);
  assert.equal(browseARes.raw.includes("DEEP_TREE_SENTINEL"), false);
  assert.equal(browseARes.raw.includes("second-root.txt"), false);
  assert.equal(browseARes.raw.includes(originalReportText), false);
  assert.equal(browseARes.raw.includes(mountDocsA), false);

  const browseNestedRes = await apiJson<SpaceMountBrowseResponse>(daemon.url, `${mountA.browseEndpoint}?subpath=nested`, { token: HUMAN_TOK });
  assert.equal(browseNestedRes.status, 200);
  const browseNested = SpaceMountBrowseResponseSchema.parse(browseNestedRes.json);
  assert.deepStrictEqual(browseNested.entries.map((e) => e.relativePath), ["nested/deep", "nested/mid.txt"]);
  assert.equal(browseNestedRes.raw.includes("DEEP_TREE_SENTINEL"), false);
  assert.equal(browseNestedRes.raw.includes("MID_FILE_CONTENT_SECRET"), false);

  const browseLimited = await apiJson<SpaceMountBrowseResponse>(daemon.url, `${mountA.browseEndpoint}?limit=1`, { token: HUMAN_TOK });
  assert.equal(browseLimited.status, 200);
  assert.equal(SpaceMountBrowseResponseSchema.parse(browseLimited.json).truncated, true);

  for (const badSubpath of ["/etc", "../host_secret_parent_beta/docs", "nested/../../etc", "C:\\Windows"]) {
    const badRes = await apiJson(daemon.url, `${mountA.browseEndpoint}?subpath=${encodeURIComponent(badSubpath)}`, { token: HUMAN_TOK });
    assert.equal(badRes.status, 400, `Expected 400 for hostile subpath '${badSubpath}', got ${badRes.status}`);
    assert.equal(badRes.raw.includes(mountDocsA), false);
  }

  const browseBRes = await apiJson<SpaceMountBrowseResponse>(daemon.url, mountB.browseEndpoint, { token: HUMAN_TOK });
  assert.equal(browseBRes.status, 200);
  assert.deepStrictEqual(SpaceMountBrowseResponseSchema.parse(browseBRes.json).entries.map((e) => e.relativePath), ["second-root.txt"]);
  assert.equal(browseBRes.raw.includes("report.md"), false);
  assert.equal(browseBRes.raw.includes("SECOND_MOUNT_FILE_CONTENT_SECRET"), false);
  assert.equal(fs.existsSync(preimagesDir), false);

  // Same-named notes & canvases distinguished by stable IDs; archived wiki note & unmounted personal note hidden by default.
  assert.equal(alpha.notes.filter((n) => n.title === "Quarterly Plan").length, 2);
  assert.equal(alpha.canvases.filter((c) => c.title === "Quarterly Plan").length, 2);
  assert.equal(alpha.notes.some((n) => n.id === personalMounted.id && n.isMounted), true);
  assert.equal(alpha.notes.some((n) => n.id === personalUnmounted.id), false);
  assert.equal(alpha.notes.some((n) => n.id === archivedWikiNote.id), false);

  const withArchived = await apiJson<SpaceContentsResponse>(daemon.url, "/api/spaces/spc_alpha/contents?includeArchived=true", { token: HUMAN_TOK });
  assert.equal(SpaceContentsResponseSchema.parse(withArchived.json).notes.some((n) => n.id === archivedWikiNote.id), true);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_alpha/contents?includeArchived=bad", { token: HUMAN_TOK })).status, 400);

  for (const secret of [
    mountDocsA, mountDocsB, "host_secret_parent_alpha", "host_secret_parent_beta", "DEEP_TREE_SENTINEL", "report.md",
    "NOTE_BODY_ALPHA_SECRET_999", "NOTE_BODY_BETA_SECRET_888", "PERSONAL_MOUNTED_BODY_SECRET_333",
    "CANVAS_NODE_GAMMA_SECRET_777", "CANVAS_NODE_DELTA_SECRET_666", "MEMORY_SECRET_555", "BETA_ONLY_NOTE", "BETA_ONLY_CANVAS",
  ]) {
    assert.equal(alphaRes.raw.includes(secret), false, `GET /contents must not leak '${secret}'`);
  }

  // 6. Auth & space-bound access on BOTH /contents and /contents/mounts/:ref + every listed endpoint openable by caller.
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_alpha/contents")).status, 401);
  assert.equal((await apiJson(daemon.url, mountA.browseEndpoint)).status, 401);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_alpha/contents", { token: AGENT_UNBOUND_TOK })).status, 403);
  assert.equal((await apiJson(daemon.url, mountA.browseEndpoint, { token: AGENT_UNBOUND_TOK })).status, 403);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_alpha/contents", { token: HUMAN_B_TOK })).status, 403);
  assert.equal((await apiJson(daemon.url, mountA.browseEndpoint, { token: HUMAN_B_TOK })).status, 403);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_beta/contents", { token: AGENT_A_TOK })).status, 403);

  const agentAlpha = SpaceContentsResponseSchema.parse(
    (await apiJson<SpaceContentsResponse>(daemon.url, "/api/spaces/spc_alpha/contents", { token: AGENT_A_TOK })).json,
  );
  for (const n of agentAlpha.notes) assert.equal((await apiJson(daemon.url, n.openEndpoint, { token: AGENT_A_TOK })).status, 200);
  for (const c of agentAlpha.canvases) assert.equal((await apiJson(daemon.url, c.openEndpoint, { token: AGENT_A_TOK })).status, 200);
  for (const m of agentAlpha.mounts) assert.equal((await apiJson(daemon.url, m.browseEndpoint, { token: AGENT_A_TOK })).status, 200);

  // 7. Deleting canvas does NOT delete referenced note or underlying mounted file.
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_alpha/canvases/${canvasA1.id}`, { method: "DELETE", token: HUMAN_TOK })).status, 200);
  const afterDel = SpaceContentsResponseSchema.parse(
    (await apiJson<SpaceContentsResponse>(daemon.url, "/api/spaces/spc_alpha/contents", { token: HUMAN_TOK })).json,
  );
  assert.equal(afterDel.canvases.some((c) => c.id === canvasA1.id), false);
  assert.equal(afterDel.canvases.some((c) => c.id === canvasA2.id), true);
  assert.equal(afterDel.notes.some((n) => n.id === noteA1.id), true);
  assert.equal(afterDel.mounts.length, 2);
  assert.equal((await apiJson(daemon.url, `/api/spaces/spc_alpha/notes/${noteA1.id}`, { token: HUMAN_TOK })).status, 200);
  assert.equal(fs.readFileSync(path.join(mountDocsA, "report.md"), "utf8"), originalReportText);

  // 8. Single-mount fault isolation: one disk offline MUST NOT hide healthy mounts; offline ref fails closed.
  await postSpace("spc_mounts_iso", "Mount Isolation Space", [mountDocsB, mountDocsC]);
  const isoInitial = SpaceContentsResponseSchema.parse(
    (await apiJson<SpaceContentsResponse>(daemon.url, "/api/spaces/spc_mounts_iso/contents", { token: HUMAN_TOK })).json,
  );
  assert.equal(isoInitial.mounts.length, 2);
  const [isoMountB, isoMountC] = isoInitial.mounts as [SpaceContentsResponse["mounts"][0], SpaceContentsResponse["mounts"][0]];

  // Take mountDocsB offline -> mountDocsC stays listed & browsable, zero host path leaked, old mountDocsB ref fails closed (409).
  fs.rmSync(mountDocsB, { recursive: true, force: true });
  const isoPartialRes = await apiJson<SpaceContentsResponse>(daemon.url, "/api/spaces/spc_mounts_iso/contents", { token: HUMAN_TOK });
  assert.equal(isoPartialRes.status, 200);
  const isoPartial = SpaceContentsResponseSchema.parse(isoPartialRes.json);
  assert.equal(isoPartial.mounts.length, 1);
  assert.equal(isoPartial.mounts[0]?.snapshotRef, isoMountC.snapshotRef);
  assert.equal(isoPartial.mounts[0]?.duplicateNameOrdinal, null);
  assert.equal(isoPartial.mountsMeta.browseAvailable, true);
  assert.equal(isoPartial.mountsMeta.unavailableCount, 1);
  assert.equal(isoPartial.mountsMeta.hasUnavailableMounts, true);
  assert.equal(isoPartialRes.raw.includes(mountDocsB), false);
  assert.equal(isoPartialRes.raw.includes("host_secret_parent_beta"), false);

  const healthyBrowse = await apiJson<SpaceMountBrowseResponse>(daemon.url, isoPartial.mounts[0]!.browseEndpoint, { token: HUMAN_TOK });
  assert.equal(healthyBrowse.status, 200);
  assert.deepStrictEqual(SpaceMountBrowseResponseSchema.parse(healthyBrowse.json).entries.map((e) => e.relativePath), ["third-root.txt"]);

  const offlineBrowse = await apiJson<{ code?: string }>(daemon.url, isoMountB.browseEndpoint, { token: HUMAN_TOK });
  assert.equal(offlineBrowse.status, 409);
  assert.equal(offlineBrowse.json.code, "stale_mount_ref");

  // 9. Reorder / unmount / same-name replacement / in-place dir swap: old snapshot links NEVER open another same-named root (even at same clock tick!).
  const dirOne = mkMount("host_reorder_one", "docs");
  const dirTwo = mkMount("host_reorder_two", "docs");
  const dirThree = mkMount("host_reorder_three", "docs");
  fs.writeFileSync(path.join(dirOne, "one.txt"), "ONE", "utf8");
  fs.writeFileSync(path.join(dirTwo, "two.txt"), "TWO", "utf8");
  fs.writeFileSync(path.join(dirThree, "three.txt"), "THREE", "utf8");

  await postSpace("spc_reorder", "Reorder Guard Space", [dirOne, dirTwo]);
  const r0 = SpaceContentsResponseSchema.parse(
    (await apiJson<SpaceContentsResponse>(daemon.url, "/api/spaces/spc_reorder/contents", { token: HUMAN_TOK })).json,
  );
  const [oldOne, oldTwo] = r0.mounts as [SpaceContentsResponse["mounts"][0], SpaceContentsResponse["mounts"][0]];

  // 9a. Reorder [dirOne, dirTwo] -> [dirTwo, dirOne] WITHOUT advancing clock: both stale refs MUST fail 409.
  assert.equal(
    (await apiJson(daemon.url, "/api/spaces/spc_reorder", { method: "PATCH", token: HUMAN_TOK, body: { mountedFolders: [dirTwo, dirOne] } })).status,
    200,
  );
  for (const staleEp of [oldOne.browseEndpoint, oldTwo.browseEndpoint]) {
    const res = await apiJson<{ code?: string }>(daemon.url, staleEp, { token: HUMAN_TOK });
    assert.equal(res.status, 409, `Stale ref after reorder must be rejected: ${staleEp}`);
    assert.equal(res.json.code, "stale_mount_ref");
  }
  const r1 = SpaceContentsResponseSchema.parse(
    (await apiJson<SpaceContentsResponse>(daemon.url, "/api/spaces/spc_reorder/contents", { token: HUMAN_TOK })).json,
  );
  const [curTwo, curOne] = r1.mounts as [SpaceContentsResponse["mounts"][0], SpaceContentsResponse["mounts"][0]];
  assert.deepStrictEqual(
    SpaceMountBrowseResponseSchema.parse((await apiJson<SpaceMountBrowseResponse>(daemon.url, curTwo.browseEndpoint, { token: HUMAN_TOK })).json).entries.map((e) => e.relativePath),
    ["two.txt"],
  );
  assert.deepStrictEqual(
    SpaceMountBrowseResponseSchema.parse((await apiJson<SpaceMountBrowseResponse>(daemon.url, curOne.browseEndpoint, { token: HUMAN_TOK })).json).entries.map((e) => e.relativePath),
    ["one.txt"],
  );

  // 9b. Unmount index-0 (dirTwo) so dirOne shifts to index 0 (same name "docs"): old curTwo ref MUST fail 409 (never open dirOne!).
  assert.equal(
    (await apiJson(daemon.url, "/api/spaces/spc_reorder", { method: "PATCH", token: HUMAN_TOK, body: { mountedFolders: [dirOne] } })).status,
    200,
  );
  assert.equal((await apiJson<{ code?: string }>(daemon.url, curTwo.browseEndpoint, { token: HUMAN_TOK })).status, 409);
  assert.equal((await apiJson<{ code?: string }>(daemon.url, curOne.browseEndpoint, { token: HUMAN_TOK })).status, 409);

  // 9c. Replace index-0 with dirThree (same name "docs"): previous ref fails 409.
  const r2 = SpaceContentsResponseSchema.parse(
    (await apiJson<SpaceContentsResponse>(daemon.url, "/api/spaces/spc_reorder/contents", { token: HUMAN_TOK })).json,
  );
  const singleOneEp = r2.mounts[0]!.browseEndpoint;
  assert.equal(
    (await apiJson(daemon.url, "/api/spaces/spc_reorder", { method: "PATCH", token: HUMAN_TOK, body: { mountedFolders: [dirThree] } })).status,
    200,
  );
  assert.equal((await apiJson(daemon.url, singleOneEp, { token: HUMAN_TOK })).status, 409);

  // 9d. In-place OS directory swap at exact same path: inode changes -> stale ref fails 409.
  const r3 = SpaceContentsResponseSchema.parse(
    (await apiJson<SpaceContentsResponse>(daemon.url, "/api/spaces/spc_reorder/contents", { token: HUMAN_TOK })).json,
  );
  const threeEp = r3.mounts[0]!.browseEndpoint;
  fs.renameSync(dirThree, `${dirThree}.old`);
  fs.mkdirSync(dirThree, { recursive: true });
  fs.writeFileSync(path.join(dirThree, "swapped.txt"), "SWAPPED", "utf8");
  assert.equal((await apiJson<{ code?: string }>(daemon.url, threeEp, { token: HUMAN_TOK })).status, 409);

  // 10. Shared Space Mode A isolation & withdraw-share (409), Archive/Wake (409/200), ShredPending & Shred (410), and no cross-request cache.
  const sharedId = (
    await apiJson<{ space: { id: string } }>(daemon.url, "/api/shared-spaces", {
      method: "POST",
      token: HUMAN_TOK,
      body: { name: "Shared Studio", displayName: "Host" },
    })
  ).json.space.id;
  assert.equal(
    (await apiJson(daemon.url, `/api/spaces/${sharedId}/notes`, { method: "POST", token: HUMAN_TOK, body: { title: "Shared Note", markdown: "SHARED_BODY" } })).status,
    201,
  );
  const sharedRes = await apiJson<SpaceContentsResponse>(daemon.url, `/api/spaces/${sharedId}/contents`, { token: HUMAN_TOK });
  assert.equal(sharedRes.status, 200);
  assert.equal(SpaceContentsResponseSchema.parse(sharedRes.json).notes.length, 1);
  assert.equal(sharedRes.raw.includes(personalMounted.id), false);

  assert.equal((await apiJson(daemon.url, `/api/shared-spaces/${sharedId}/withdraw-share`, { method: "POST", token: HUMAN_TOK, body: {} })).status, 200);
  assert.equal((await apiJson(daemon.url, `/api/spaces/${sharedId}/contents`, { token: HUMAN_TOK })).status, 409);

  const betaContentsBeforeArch = SpaceContentsResponseSchema.parse(
    (await apiJson<SpaceContentsResponse>(daemon.url, "/api/spaces/spc_beta/contents", { token: HUMAN_TOK })).json,
  );
  const betaMountEp = betaContentsBeforeArch.mounts[0]!.browseEndpoint;
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_beta/archive", { method: "POST", token: HUMAN_TOK, body: {} })).status, 200);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_beta/contents", { token: HUMAN_TOK })).status, 409);
  assert.equal((await apiJson(daemon.url, betaMountEp, { token: HUMAN_TOK })).status, 409);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_beta/wake", { method: "POST", token: HUMAN_TOK, body: {} })).status, 200);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_beta/contents", { token: HUMAN_TOK })).status, 200);

  // Nonexistent space -> 404; ShredPending + full shred -> 410 on both /contents and /contents/mounts/:ref.
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_missing/contents", { token: HUMAN_TOK })).status, 404);
  const betaCmp = daemon.store.getSpace("spc_beta")!.compartmentId;
  const holdMem = (
    await apiJson<{ entry: { truthRecordId?: string } }>(daemon.url, "/api/memory", {
      method: "POST",
      token: HUMAN_TOK,
      body: { scope: "space", spaceId: "spc_beta", title: "Hold Anchor", content: "Hold anchor content", evidenceQuote: "Hold anchor", bindTruthRecord: true },
    })
  ).json.entry;
  assert.equal((await apiJson(daemon.url, "/api/holds", { method: "POST", token: HUMAN_TOK, body: { holdId: "hold_beta_c", recordId: holdMem.truthRecordId, holder: "audit" } })).status, 201);
  assert.equal((await apiJson(daemon.url, `/api/compartments/${betaCmp}/shred`, { method: "POST", token: HUMAN_TOK })).status, 200);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_beta/contents", { token: HUMAN_TOK })).status, 410);
  assert.equal((await apiJson(daemon.url, betaMountEp, { token: HUMAN_TOK })).status, 410);
  assert.equal((await apiJson(daemon.url, "/api/holds/hold_beta_c/release", { method: "POST", token: HUMAN_TOK, body: {} })).status, 200);
  assert.equal((await apiJson(daemon.url, "/api/spaces/spc_beta/contents", { token: HUMAN_TOK })).status, 410);

  // Shredding cmp_personal immediately takes effect on the next request (proving zero cross-request cache).
  assert.equal((await apiJson(daemon.url, `/api/compartments/${PERSONAL_KNOWLEDGE_COMPARTMENT_ID}/shred`, { method: "POST", token: HUMAN_TOK })).status, 200);
  const afterPersonalShred = SpaceContentsResponseSchema.parse(
    (await apiJson<SpaceContentsResponse>(daemon.url, "/api/spaces/spc_alpha/contents", { token: HUMAN_TOK })).json,
  );
  assert.equal(afterPersonalShred.notes.some((n) => n.id === personalMounted.id), false);
});
