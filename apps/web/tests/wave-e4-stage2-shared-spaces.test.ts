import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const srcRoot = path.resolve(import.meta.dirname, "../src");

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = path.join(srcRoot, specifier.slice(2));
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".tsx")) {
      const filePath = fileURLToPath(url);
      const raw = fs.readFileSync(filePath, "utf8");
      const out = ts.transpileModule(raw, {
        fileName: filePath,
        compilerOptions: {
          jsx: ts.JsxEmit.ReactJSX,
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
      });
      return { format: "module", source: out.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { SidebarSpacesList, hasSharedSpaces } = await import("../src/features/shared/SidebarSpacesList.tsx");
const { SharedSpaceWorkspaceChrome } = await import("../src/features/shared/SharedSpaceWorkspaceChrome.tsx");
const { SharedSpaceHeaderChrome } = await import("../src/features/shared/SharedSpaceHeaderChrome.tsx");
const { SharedSpaceConflictCard, buildDefaultMergedMarkdown } = await import("../src/features/shared/SharedSpaceConflictCard.tsx");
const { SharedSpaceForgetFourStates } = await import("../src/features/shared/SharedSpaceForgetModal.tsx");
const { NoteConflictBanner } = await import("../src/features/notes/NoteMarginAndConflict.tsx");

const noop = () => {};
const asyncNoop = async () => {};

const personalSpace = {
  id: "sp_personal_1",
  name: "阅读与笔记",
  monogram: "阅",
  mountedFolders: [],
  compartmentId: "cmp_p1",
  lifecycleState: "active" as const,
  spaceKind: "personal" as const,
  updatedAtMs: 1000,
};

const legacyPersonalSpace = {
  id: "sp_personal_2",
  name: "财务复盘",
  monogram: "财",
  mountedFolders: [],
  compartmentId: "cmp_p2",
  lifecycleState: "active" as const,
  updatedAtMs: 1001,
};

const sharedSpaceItem = {
  id: "shspc_release",
  name: "产品发布小组",
  monogram: "产",
  mountedFolders: [],
  compartmentId: "cmp_sh1",
  lifecycleState: "active" as const,
  spaceKind: "shared" as const,
  updatedAtMs: 1002,
};

test("E4-S2C-1: Solo Zero-Noise Invariant in SidebarSpacesList & SharedSpaceWorkspaceChrome", () => {
  assert.equal(hasSharedSpaces([]), false);
  assert.equal(hasSharedSpaces([personalSpace, legacyPersonalSpace]), false);
  assert.equal(hasSharedSpaces([personalSpace, sharedSpaceItem]), true);

  // Solo user: exact flat "空间" header, ZERO "个人空间" / "共享空间" dividers
  const soloHtml = renderToStaticMarkup(
    React.createElement(SidebarSpacesList, {
      spaces: [personalSpace, legacyPersonalSpace],
      activeSpaceId: personalSpace.id,
      isSpaceView: true,
      threadsBySpace: new Map(),
      onSelectSpace: noop,
      onOpenAllSpaces: noop,
      renderThreadRow: () => null,
    }),
  );
  assert.match(soloHtml, />空间</);
  assert.doesNotMatch(soloHtml, /个人空间/);
  assert.doesNotMatch(soloHtml, /共享空间/);
  assert.doesNotMatch(soloHtml, /data-sidebar-section/);

  // Shared mode: clean partition into "个人空间" and "共享空间"
  const sharedHtml = renderToStaticMarkup(
    React.createElement(SidebarSpacesList, {
      spaces: [personalSpace, sharedSpaceItem],
      activeSpaceId: sharedSpaceItem.id,
      isSpaceView: true,
      threadsBySpace: new Map(),
      onSelectSpace: noop,
      onOpenAllSpaces: noop,
      renderThreadRow: () => null,
    }),
  );
  assert.match(sharedHtml, /data-sidebar-section="personal"/);
  assert.match(sharedHtml, /data-sidebar-section="shared"/);
  assert.match(sharedHtml, />个人空间</);
  assert.match(sharedHtml, />共享空间</);

  // Personal spaces mount ZERO chrome (returns null, zero /api/shared-spaces queries)
  for (const sp of [personalSpace, legacyPersonalSpace]) {
    const chromeHtml = renderToStaticMarkup(
      React.createElement(SharedSpaceWorkspaceChrome, {
        space: sp,
        spaces: [personalSpace, legacyPersonalSpace],
        onSelectSpace: noop,
        onNotify: noop,
      }),
    );
    assert.equal(chromeHtml, "", `SharedSpaceWorkspaceChrome must render null for personal space ${sp.id}`);
  }
});

test("E4-S2C-2: SharedSpaceHeaderChrome renders click-only privacy seal, member avatar stack & manual sync", () => {
  const html = renderToStaticMarkup(
    React.createElement(SharedSpaceHeaderChrome, {
      space: sharedSpaceItem,
      sharedSpace: {
        spaceId: sharedSpaceItem.id,
        compartmentId: "cmp_sh1",
        name: sharedSpaceItem.name,
        hostPubId: "pub_host",
        keyEpoch: 3,
        maxMembers: 5,
        maxSourceDisclosureUnits: 64,
        relayUrl: null,
        allowPrivateLan: true,
        localAllowlist: [],
        status: "active",
        createdAtMs: 1,
        updatedAtMs: 2,
        members: [
          { pubId: "pub_host", displayName: "小安", ed25519PubB64: "e1", x25519PubB64: "x1", role: "host", status: "active", keyEpochAck: 3, lastAckedSeq: 4, joinedAtMs: 1, evictedAtMs: null },
          { pubId: "pub_2", displayName: "林溪", ed25519PubB64: "e2", x25519PubB64: "x2", role: "member", status: "active", keyEpochAck: 3, lastAckedSeq: 4, joinedAtMs: 2, evictedAtMs: null },
          { pubId: "pub_3", displayName: "陈悦", ed25519PubB64: "e3", x25519PubB64: "x3", role: "member", status: "evicted", keyEpochAck: 2, lastAckedSeq: 2, joinedAtMs: 3, evictedAtMs: 4 },
        ],
      },
      membersOpen: false,
      syncing: false,
      onToggleMembers: noop,
      onOpenModeB: noop,
      onOpenInvite: noop,
      onSyncPull: noop,
    }),
  );

  assert.match(html, /个人私密记忆已隔离/);
  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /role="dialog"/, "privacy seal popover must be click-only and closed by default");
  assert.match(html, /2\/5/);
  assert.match(html, /#3/);
  assert.match(html, /从个人空间摘录分享/);
  assert.match(html, /邀请成员/);
  assert.match(html, /同步增量/);
});

test("E4-S2C-3: SharedSpaceForgetModal honest 4-state outcomes render all 4 boundaries cleanly", () => {
  const receiptHtml = renderToStaticMarkup(
    React.createElement(SharedSpaceForgetFourStates, {
      phase: "receipt",
      localStatus: "本地密钥与投影已彻底销毁（0 字节残留）",
      acknowledgedText: "林溪（已收到签名销毁回执）",
      pendingOfflineText: "陈悦（离线中，重连后自动执行本地销毁）",
      evictedText: "林远（移出前已获取的历史副本无法通过密码学远程召回）",
    }),
  );
  assert.match(receiptHtml, /data-forget-phase="receipt"/);
  assert.match(receiptHtml, /data-outcome="shredded"/);
  assert.match(receiptHtml, /data-outcome="acknowledged"/);
  assert.match(receiptHtml, /data-outcome="pending"/);
  assert.match(receiptHtml, /data-outcome="evicted"/);
  for (const label of ["本地已彻底销毁", "在线成员已确认回执", "离线成员待重连处理", "曾移出成员历史副本无法远程召回"]) {
    assert.ok(receiptHtml.includes(label), `Missing honest forget state label: ${label}`);
  }
});

test("E4-S2C-4: SharedSpaceConflictCard 2-column 409 card & NoteConflictBanner delegation", () => {
  const card = {
    noteId: "note_1",
    spaceId: sharedSpaceItem.id,
    expectedRevision: 4,
    actualRevision: 5,
    localProposedMarkdown: "本地段落：周四下午 3 点发布。",
    remoteCurrentMarkdown: "远端段落：周四下午 4 点发布。",
    conflicts: [{ reason: "RevisionMismatch" }],
    createdAtMs: 1000,
  };
  assert.equal(buildDefaultMergedMarkdown(card), "远端段落：周四下午 4 点发布。\n\n本地段落：周四下午 3 点发布。");

  const cardHtml = renderToStaticMarkup(
    React.createElement(SharedSpaceConflictCard, {
      card,
      busy: false,
      onAdoptRemote: asyncNoop,
      onKeepLocal: asyncNoop,
      onMergeSubmit: asyncNoop,
    }),
  );
  assert.match(cardHtml, /data-shared-conflict-card="true"/);
  assert.match(cardHtml, /data-conflict-col="local"/);
  assert.match(cardHtml, /data-conflict-col="remote"/);
  assert.match(cardHtml, /v4 → v5/);
  assert.match(cardHtml, /你的本地草稿/);
  assert.match(cardHtml, /远端最新修订/);
  assert.match(cardHtml, /本地段落：周四下午 3 点发布。/);
  assert.match(cardHtml, /远端段落：周四下午 4 点发布。/);
  assert.match(cardHtml, /采用远端最新/);
  assert.match(cardHtml, /以本地草稿覆盖/);
  assert.match(cardHtml, /合并并以 v5 重提/);

  const bannerHtml = renderToStaticMarkup(
    React.createElement(NoteConflictBanner, {
      conflict: { message: "NoteRevisionConflict", actualRevision: 5, conflicts: [], sharedConflictCard: card },
      busy: false,
      onReplayMine: asyncNoop,
      onAdoptLatest: asyncNoop,
      onAppendAsNewBlocks: asyncNoop,
    }),
  );
  assert.match(bannerHtml, /data-shared-conflict-card="true"/, "NoteConflictBanner must render SharedSpaceConflictCard when sharedConflictCard is set");
});

test("E4-S2C-5: Strict LOC caps, zero /ws/shared, zero innerHTML, zero RBAC/IAM & real QrCodeSvg wiring", () => {
  const caps: Record<string, number> = {
    "features/shared/SidebarSpacesList.tsx": 140,
    "features/shared/SharedSpaceHeaderChrome.tsx": 160,
    "features/shared/SharedSpaceCreateJoinModal.tsx": 280,
    "features/shared/SharedSpaceMembersDrawer.tsx": 260,
    "features/shared/SharedSpaceModeBModal.tsx": 260,
    "features/shared/SharedSpaceConflictCard.tsx": 180,
    "features/shared/SharedSpaceForgetModal.tsx": 220,
    "features/shared/SharedSpaceWorkspaceChrome.tsx": 180,
    "components/Sidebar.tsx": 480,
    "components/AllSpacesModal.tsx": 340,
    "features/space/SpaceWorkspace.tsx": 410,
    "features/space/SpaceNoteView.tsx": 80,
    "features/notes/NoteMarginAndConflict.tsx": 220,
    "features/notes/DynamicNoteEditor.tsx": 360,
  };

  for (const [rel, maxLoc] of Object.entries(caps)) {
    const src = fs.readFileSync(path.join(srcRoot, rel), "utf8");
    const trimLoc = src.trimEnd().split("\n").length;
    const rawLoc = src.split("\n").length;
    assert.ok(trimLoc <= maxLoc, `${rel} exceeded LOC cap (trim): ${trimLoc} > ${maxLoc}`);
    assert.ok(rawLoc <= maxLoc + 1, `${rel} exceeded LOC cap (raw): ${rawLoc} > ${maxLoc + 1}`);
    assert.doesNotMatch(src, /\/ws\/shared/, `${rel} must NEVER reference /ws/shared`);
    assert.doesNotMatch(src, /dangerouslySetInnerHTML|\.innerHTML\b/, `${rel} must NEVER use innerHTML`);
    assert.doesNotMatch(src, /\b(Robot|Sparkle|RBAC|IAM|tenant)\b/i, `${rel} must not contain banned icon or enterprise IAM/RBAC jargon`);
  }

  const createJoinSrc = fs.readFileSync(path.join(srcRoot, "features/shared/SharedSpaceCreateJoinModal.tsx"), "utf8");
  assert.match(createJoinSrc, /<QrCodeSvg\b/, "Create/Invite modal must render real <QrCodeSvg />");
  assert.match(createJoinSrc, /setInvite\(null\)/, "Changing targetSpaceId must clear previous invite token");
  assert.match(createJoinSrc, /queryKeys\.workspaceBootstrap/);
  assert.match(createJoinSrc, /queryKeys\.sharedSpaces/);

  const drawerSrc = fs.readFileSync(path.join(srcRoot, "features/shared/SharedSpaceMembersDrawer.tsx"), "utf8");
  assert.match(drawerSrc, /useSharedSpaceDetailQuery\(spaceId,\s*\{\s*enabled:\s*open\s*\}\)/);
  assert.match(drawerSrc, /将本地副本接管为新主持者/);
  assert.match(drawerSrc, /promoteSharedSpaceHost/);
  assert.match(drawerSrc, /evictSharedSpaceMember/);

  const modeBSrc = fs.readFileSync(path.join(srcRoot, "features/shared/SharedSpaceModeBModal.tsx"), "utf8");
  assert.match(modeBSrc, /createSharedSpaceModeBDraft/);
  assert.match(modeBSrc, /publishSharedSpaceExcerpt/);
  assert.match(modeBSrc, /dispatchSharedSpaceEffect/);
  assert.match(modeBSrc, /cancelSharedSpaceEffect/);
  assert.match(modeBSrc, /redactAllSecrets/);

  const editorSrc = fs.readFileSync(path.join(srcRoot, "features/notes/DynamicNoteEditor.tsx"), "utf8");
  assert.match(editorSrc, /extractSharedConflictCard\(err\)/);
  assert.match(editorSrc, /editSharedSpaceNote/);
});
