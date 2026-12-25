import type { ApprovalTermOverridePreset, ThreeWayConflictBlockItem } from "@silan/ui";
import type { WorkspaceGrantDecision } from "@silan/contracts";
import type {
  NoteDocument,
  SpaceSnapshotResponse,
  WorkspaceBootstrapResponse,
  WorkspaceGrantRecord,
} from "./types.ts";
import type {
  ContextGrantItem,
  WorkbenchFileItem,
  WorkbenchNoteItem,
  WorkbenchSpaceItem,
} from "../workbench/types.ts";

export function presetToGrantDecision(
  preset: ApprovalTermOverridePreset,
  proposalDigestSha256: string,
  customExpiresAtMs?: number,
): WorkspaceGrantDecision {
  if (preset === "once_this_turn") {
    return { mode: "once", proposalDigestSha256 };
  }
  if (preset === "until_revoked") {
    return {
      mode: "entrust",
      proposalDigestSha256,
      overrideTerm: { kind: "until_revoked" },
      selectedPreset: "until_revoked",
    };
  }
  const now = Date.now();
  const durationMap: Record<string, number> = {
    today: 24 * 60 * 60 * 1000,
    "7d": 7 * 24 * 60 * 60 * 1000,
    "30d": 30 * 24 * 60 * 60 * 1000,
  };
  const expiresAtMs =
    preset === "custom_date" && customExpiresAtMs && customExpiresAtMs > now
      ? customExpiresAtMs
      : now + (durationMap[preset] ?? 7 * 24 * 60 * 60 * 1000);
  return {
    mode: "entrust",
    proposalDigestSha256,
    overrideTerm: { kind: "finite", expiresAtMs },
    selectedPreset: preset,
  };
}

export function mapDaemonSpaces(
  boot: WorkspaceBootstrapResponse,
  principal: string,
): WorkbenchSpaceItem[] {
  return boot.spaces.map((sp) => ({
    id: sp.id,
    name: sp.name,
    description: sp.description ?? "个人协同空间",
    compartmentId: sp.compartmentId,
    kind: sp.spaceKind === "shared" ? "shared" : "personal",
    pinned: true,
    mountedFolders: sp.mountedFolders,
    members: [
      {
        id: "u_owner",
        displayName: principal,
        initial: principal.slice(0, 1) || "我",
        roleLabel: "空间所有者",
        online: true,
      },
    ],
    isolationBoundaryNote:
      sp.spaceKind === "shared"
        ? "仅共享约定交付物，你的私人信息与个人记忆默认隔离。"
        : "本机私人空间，资料仅保存在你的设备内。",
  }));
}

export function mapDaemonNote(
  note: NoteDocument,
  existing?: WorkbenchNoteItem,
  updatedLabel = "已与本机同步",
): WorkbenchNoteItem {
  return {
    id: note.id,
    spaceId: note.spaceId,
    title: note.title,
    revision: note.revision,
    updatedAtLabel: new Date(note.updatedAtMs).toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
    }),
    activeTab: existing?.activeTab ?? "body",
    syncState: { kind: "synced", updatedLabel },
    blocks: note.blocks.map((b) => ({
      id: b.id,
      kind: b.kind === "heading" || b.kind === "list" || b.kind === "surface" ? b.kind : "paragraph",
      content: b.content,
    })),
    conflict409: existing?.conflict409 ?? null,
    history: existing?.history ?? [
      { revision: note.revision, summary: "最新已保存版本", atLabel: "当前", authorLabel: "本机记录" },
    ],
  };
}

export function mapDaemonFiles(snap: SpaceSnapshotResponse): WorkbenchFileItem[] {
  return snap.files.mounts.flatMap((m) =>
    m.entries.map((entry, idx) => ({
      id: `${m.mountId}_${idx}`,
      name: entry.name,
      path: entry.path,
      kind: entry.kind === "directory" ? ("directory" as const) : ("file" as const),
      sizeLabel: entry.sizeBytes != null ? `${Math.max(1, Math.round(entry.sizeBytes / 1024))} KB` : "目录",
      updatedLabel: "已挂载",
      sourceIcon: null,
      previewText: "点击读取本机挂载文件内容预览。",
    })),
  );
}

export function mapDaemonGrants(grants: readonly WorkspaceGrantRecord[]): ContextGrantItem[] {
  return grants.map((g) => ({
    grantId: g.grantId,
    spaceId: g.spaceId,
    scopeName: g.scopeDisplayName ?? (g.mountRoot.split("/").pop() || g.mountRoot),
    mountRoot: g.mountRoot,
    termLabel:
      g.term.kind === "until_revoked"
        ? "持续有效 · 直到你撤销"
        : `有限期 · 至 ${new Date(g.term.expiresAtMs).toLocaleDateString("zh-CN")}`,
    exclusionNote: "仅整理此目录，不含外发或付款",
    status: g.status,
  }));
}

export function buildSample409ConflictBlock(baseRevision: number): ThreeWayConflictBlockItem {
  return {
    blockId: "blk_p1",
    conflictKind: "modified",
    humanVersion: {
      text: "主单白玫瑰 A 级继续由青禾花艺供货（¥240.00 / 扎，明早 07:15 到店），洋桔梗改为本地冷库现货自提。",
      savedAtLabel: "14:21 手改保存",
      highlightRange: [34, 48],
    },
    agentProposal: {
      text: "主单白玫瑰 A 级继续由青禾花艺供货（¥240.00 / 扎，明早 07:30 前送达门店冷库），洋桔梗改配森屿次日冷链（¥135.00 / 扎）。",
      baseRevision,
      highlightRange: [41, 61],
    },
    resolutionState: "unresolved",
  };
}
