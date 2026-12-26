import type {
  ApprovalTermOverridePreset,
  ApprovalTimeHorizon as UiApprovalTimeHorizon,
  AuthorizedDeviceItem,
  ThreeWayConflictBlockItem,
} from "@silan/ui";
import type { AccentPresetId, MotionMode, ThemeMode } from "@silan/ui/foundation";
import type {
  ApprovalTimeHorizon as ContractApprovalTimeHorizon,
  ConversationTurnsResponse,
  NoteDocument,
  SpaceSnapshotResponse,
  WorkspaceBootstrapResponse,
  WorkspaceGrant,
  WorkspaceGrantDecision,
} from "@silan/contracts";
import { makeThreadId } from "../state/index.ts";
import type { PrivacyAuditResponse } from "./types.ts";
import type {
  ContextGrantItem,
  RightWorkbenchTabItem,
  TaskCommitmentItem,
  WorkbenchFileItem,
  WorkbenchMessageItem,
  WorkbenchNoteBlock,
  WorkbenchNoteItem,
  WorkbenchSpaceItem,
  WorkbenchState,
  WorkbenchThreadItem,
} from "../workbench/types.ts";

/**
 * Converts a UI 6-tier term override preset into the exact `WorkspaceGrantDecision` wire contract.
 * - `"today"` strictly resolves to local end-of-day `23:59:59.999` (matching copy "今天内有效 · 至 23:59 到期").
 */
export function presetToGrantDecision(
  preset: ApprovalTermOverridePreset,
  proposalDigestSha256: string,
  customExpiresAtMs?: number,
  nowMs = Date.now(),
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
  let expiresAtMs: number;
  if (preset === "today") {
    const d = new Date(nowMs);
    const endOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999).getTime();
    expiresAtMs = endOfDay > nowMs ? endOfDay : nowMs + 60_000;
  } else if (preset === "7d") {
    expiresAtMs = nowMs + 7 * 24 * 60 * 60 * 1000;
  } else if (preset === "30d") {
    expiresAtMs = nowMs + 30 * 24 * 60 * 60 * 1000;
  } else {
    expiresAtMs =
      customExpiresAtMs && customExpiresAtMs > nowMs
        ? customExpiresAtMs
        : nowMs + 7 * 24 * 60 * 60 * 1000;
  }
  return {
    mode: "entrust",
    proposalDigestSha256,
    overrideTerm: { kind: "finite", expiresAtMs },
    selectedPreset: preset,
  };
}

export function buildRevokeGrantDecision(proposalDigestSha256: string): WorkspaceGrantDecision {
  return { mode: "revoke", proposalDigestSha256 };
}

export function toContractApprovalHorizon(horizon: UiApprovalTimeHorizon): ContractApprovalTimeHorizon {
  if (horizon.kind === "once_this_turn") {
    return {
      kind: "once_this_turn",
      promotesToStandingGrant: false,
      ...(horizon.scopeLabel ? { scopeLabel: horizon.scopeLabel } : {}),
      ...(horizon.targetCount !== undefined ? { targetCount: horizon.targetCount } : {}),
    };
  }
  if (horizon.kind === "finite") {
    return {
      kind: "finite",
      expiresAtMs: horizon.expiresAtMs ?? Date.now() + (horizon.durationMs ?? 7 * 24 * 60 * 60 * 1000),
      revocable: true,
      ...(horizon.durationMs !== undefined ? { durationMs: horizon.durationMs } : {}),
    };
  }
  if (horizon.kind === "until_revoked") {
    return {
      kind: "until_revoked",
      excludesExternalAndPayment: true,
      revocable: true,
    };
  }
  return {
    kind: "irreversible_immediate",
    actionKind: horizon.actionKind,
    revocable: false,
    ...(horizon.recipientOrTarget ? { recipientOrTarget: horizon.recipientOrTarget } : {}),
    ...(horizon.amountDisplay ? { amountDisplay: horizon.amountDisplay } : {}),
    ...(horizon.recurrence ? { recurrence: horizon.recurrence } : {}),
    ...(horizon.taintedByExternalInput !== undefined
      ? { taintedByExternalInput: horizon.taintedByExternalInput }
      : {}),
  };
}

export function createEmptyLiveWorkbenchState(params: {
  daemonUrl: string;
  principal: string;
  theme: ThemeMode;
  accent?: AccentPresetId;
  motion: MotionMode;
  detachedRunsEnabled: boolean;
}): WorkbenchState {
  return {
    connectionMode: "live",
    connectionMessage: null,
    connectionError: null,
    detachedRunsEnabled: params.detachedRunsEnabled,
    daemonUrl: params.daemonUrl,
    lastBatchId: null,
    sessionPrincipal: params.principal,
    theme: params.theme,
    accent: params.accent ?? "obsidian-ink",
    motion: params.motion,
    activeExecutorId: "s2-local",
    craftInspectorOpen: false,
    activePrimaryTab: "chat",
    leftListOpen: true,
    searchQuery: "",
    channelsExpanded: false,
    activeSpaceId: "",
    activeThreadId: "",
    rightWorkbenchOpen: false,
    rightWorkbenchWidthPx: 460,
    rightTabs: [],
    activeRightTabId: null,
    rightTabMruOrder: [],
    liveDockMode: "collapsed",
    liveViewLayer: "visual_steps",
    liveTerminalExpanded: false,
    contextPopoverOpen: false,
    commandPaletteOpen: false,
    settingsOpen: false,
    forgetDialogSpaceId: null,
    authModalOpen: false,
    promptDraft: "",
    promptModeLabel: "标准整理",
    promptRouteLabel: "自动路由",
    toastMessage: null,
    toastSeq: 0,
    spaces: [],
    threads: [],
    channels: [],
    grants: [],
    notes: {},
    artifact: {
      id: "art_empty",
      title: "成果视图",
      subtitle: "当前空间尚未生成结构化成果表",
      activeFilter: "全部",
      filters: ["全部"],
      columns: [],
      rows: [],
      sourceCaption: "完成对话整理后，结构化成果会自动展示在这里。",
    },
    files: [],
    selectedFileId: null,
    browser: {
      sessionId: null,
      url: "about:blank",
      title: "尚未打开外部网页",
      takenOver: false,
      taintNotice: "外部网页内容 · 仅作参考读取，发单或改文件前仍会请你确认",
      items: [],
    },
    liveActivity: {
      visible: false,
      spaceId: null,
      conversationId: null,
      runId: null,
      threadId: null,
      status: "done",
      paused: false,
      takenOver: false,
      title: "",
      stepLabel: "",
      elapsedLabel: "00:00",
      scopeLabel: "",
      deviceName: "本机工作区",
      steps: [],
      terminalLines: [],
    },
    fiberDecisions: {},
    feedReceipts: [],
    memories: [],
    commitments: [],
    devices: [
      {
        deviceId: "dev_current_local",
        name: "当前设备（本机工作区）",
        kind: "desktop",
        isCurrentDevice: true,
        presence: "online",
        statusDetail: "当前会话 · 实时同步中",
      },
    ],
    revokedDeviceReceipt: null,
    observerDisconnected: false,
    spendSummaryMonthlyLabel: "今日暂无模型消费记录",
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
    archived: sp.status !== "active",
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

function parseDaemonSurfaceMeta(
  content: string,
  existingMeta?: WorkbenchNoteBlock["surfaceMeta"],
): NonNullable<WorkbenchNoteBlock["surfaceMeta"]> {
  const trimmed = content.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const title =
        typeof parsed.title === "string" && parsed.title.trim().length > 0
          ? parsed.title.trim()
          : (existingMeta?.title ?? "离线可运行模块");
      const formulaSummary =
        typeof parsed.formulaSummary === "string" && parsed.formulaSummary.trim().length > 0
          ? parsed.formulaSummary.trim()
          : typeof parsed.formula === "string" && parsed.formula.trim().length > 0
            ? parsed.formula.trim()
            : typeof parsed.summary === "string" && parsed.summary.trim().length > 0
              ? parsed.summary.trim()
              : typeof parsed.description === "string" && parsed.description.trim().length > 0
                ? parsed.description.trim()
                : (existingMeta?.formulaSummary ?? trimmed);
      const unitPrice = typeof parsed.unitPrice === "number" && Number.isFinite(parsed.unitPrice) ? parsed.unitPrice : 0;
      const quantity = typeof parsed.quantity === "number" && Number.isFinite(parsed.quantity) ? parsed.quantity : 0;
      const lossRate =
        typeof parsed.lossRate === "number" && Number.isFinite(parsed.lossRate)
          ? parsed.lossRate
          : (existingMeta?.lossRate ?? 0);
      const multiplier = 1 + lossRate;
      const totalLabel =
        typeof parsed.totalLabel === "string"
          ? parsed.totalLabel
          : unitPrice > 0 && quantity > 0
            ? `¥${(unitPrice * quantity * multiplier).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
            : "";
      return {
        title,
        formulaSummary,
        unitPrice,
        quantity,
        lossRate,
        totalLabel,
        offlineReady: parsed.offlineReady !== false,
      };
    } catch {
      // Fall through to plain-text surface metadata
    }
  }
  return (
    existingMeta ?? {
      title: "离线可运行模块",
      formulaSummary: trimmed || "交互式扩展模块（离线可用）",
      unitPrice: 0,
      quantity: 0,
      lossRate: 0,
      totalLabel: "",
      offlineReady: true,
    }
  );
}

export function computeDiffHighlightRange(
  primary: string,
  other: string,
): readonly [number, number] | undefined {
  if (!primary || primary === other) return undefined;
  let prefix = 0;
  const minLen = Math.min(primary.length, other.length);
  while (prefix < minLen && primary[prefix] === other[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    primary[primary.length - 1 - suffix] === other[other.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const end = primary.length - suffix;
  return end > prefix ? [prefix, end] : undefined;
}

export function mapDaemonNote(
  note: NoteDocument,
  existing?: WorkbenchNoteItem,
  updatedLabel = "已与本机同步",
): WorkbenchNoteItem {
  const existingBlocksById = new Map((existing?.blocks ?? []).map((b) => [b.id, b]));
  const hasUnresolvedConflict = Boolean(
    existing?.conflict409?.blocks.some((b) => b.resolutionState === "unresolved"),
  );
  const preserveManualUnread =
    existing !== undefined &&
    existing.revision === note.revision &&
    existing.syncState.kind === "manual_edit_unread";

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
    syncState: hasUnresolvedConflict || preserveManualUnread
      ? existing!.syncState
      : { kind: "synced", updatedLabel },
    blocks: note.blocks.map((b) => {
      const kind = b.kind === "heading" || b.kind === "list" || b.kind === "surface" ? b.kind : "paragraph";
      const prevBlock = existingBlocksById.get(b.id);
      const headingLevel: 1 | 2 | 3 | null =
        kind === "heading"
          ? b.headingLevel === 1 || b.headingLevel === 2 || b.headingLevel === 3
            ? b.headingLevel
            : 2
          : null;
      return {
        id: b.id,
        kind,
        ...(kind === "heading" ? { headingLevel } : {}),
        content: b.content,
        ...(kind === "surface" ? { surfaceMeta: parseDaemonSurfaceMeta(b.content, prevBlock?.surfaceMeta) } : {}),
      };
    }),
    conflict409: hasUnresolvedConflict ? existing?.conflict409 ?? null : null,
    history: existing?.history ?? [
      { revision: note.revision, summary: "最新已保存版本", atLabel: "当前", authorLabel: "本机记录" },
    ],
  };
}

export function mapDaemonFiles(snap: SpaceSnapshotResponse): WorkbenchFileItem[] {
  return snap.files.mounts.flatMap((m) =>
    m.entries.map((entry, idx) => ({
      id: `${m.mountId}_${idx}_${entry.path}`,
      name: entry.name,
      path: entry.path,
      kind: entry.kind === "directory" ? ("directory" as const) : ("file" as const),
      sizeLabel: entry.sizeBytes != null ? `${Math.max(1, Math.round(entry.sizeBytes / 1024))} KB` : "目录",
      updatedLabel: "已挂载",
      sourceIcon: null,
      previewText: entry.kind === "directory" ? "文件夹" : "点击读取本机挂载文件内容预览。",
    })),
  );
}

/**
 * [B-1] Maps real `@silan/contracts` `WorkspaceGrant` wire objects (`id` + `canonicalMountRoot`).
 */
export function mapDaemonGrants(grants: readonly WorkspaceGrant[]): ContextGrantItem[] {
  return grants.map((g) => {
    const mountRoot = typeof g.canonicalMountRoot === "string" ? g.canonicalMountRoot : "";
    const leaf = mountRoot.split(/[\\/]/).filter(Boolean).pop();
    return {
      grantId: g.id,
      spaceId: g.spaceId,
      scopeName: leaf || mountRoot || "已挂载目录",
      mountRoot,
      termLabel:
        g.term.kind === "until_revoked"
          ? "持续有效 · 直到你撤销"
          : `有限期 · 至 ${new Date(g.term.expiresAtMs).toLocaleDateString("zh-CN")}`,
      exclusionNote: "仅整理此目录，不含外发或付款",
      status: g.status,
    };
  });
}

export function mapDaemonDevices(audit: PrivacyAuditResponse | null): AuthorizedDeviceItem[] {
  const current: AuthorizedDeviceItem = {
    deviceId: "dev_current_local",
    name: "当前设备（本机工作区）",
    kind: "desktop",
    isCurrentDevice: true,
    presence: "online",
    statusDetail: "当前会话 · 实时同步中",
  };
  if (!audit) return [current];
  const paired: AuthorizedDeviceItem[] = audit.imeDevices
    .filter((d) => !d.revokedAtMs)
    .map((d) => {
      const p = (d.platform ?? "").toLowerCase();
      const kind: AuthorizedDeviceItem["kind"] = p.includes("ios") || p.includes("android")
        ? "phone"
        : p.includes("ipad") || p.includes("tablet")
          ? "tablet"
          : p.includes("mac") || p.includes("laptop")
            ? "laptop"
            : "desktop";
      return {
        deviceId: d.deviceId,
        name: d.deviceName?.trim() || `已配对设备 ${d.deviceId.slice(0, 6)}`,
        kind,
        isCurrentDevice: false,
        presence: d.lastSeenAtMs && Date.now() - d.lastSeenAtMs < 5 * 60_000 ? "online" : "offline",
        statusDetail: d.lastSeenAtMs
          ? `最近活跃 · ${new Date(d.lastSeenAtMs).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`
          : "已授权配对设备",
      };
    });
  return [current, ...paired];
}

export function mapDaemonCommitments(boot: WorkspaceBootstrapResponse): TaskCommitmentItem[] {
  return boot.commitments.items.map((cm) => ({
    id: cm.id,
    spaceId: cm.spaceId,
    title: cm.title,
    owner: cm.direction === "owed_by_me" ? "mine" : "theirs",
    dueLabel: cm.dueAtMs ? new Date(cm.dueAtMs).toLocaleDateString("zh-CN") : "待定",
    completed: cm.status === "fulfilled" || cm.status === "released",
  }));
}

export function mapDaemonSpendSummary(boot: WorkspaceBootstrapResponse): string {
  const daily = boot.spend.dailySpentUsd.toFixed(2);
  const total = boot.spend.totalSpentUsd.toFixed(2);
  return `今日 $${daily} · 累计 $${total}`;
}

export function mapDaemonTurnsToMessages(turnsResp: ConversationTurnsResponse | null): WorkbenchMessageItem[] {
  if (!turnsResp) return [];
  const out: WorkbenchMessageItem[] = [];
  for (const turn of turnsResp.turns) {
    const timeLabel = new Date(turn.createdAtMs).toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
    });
    out.push({
      id: `${turn.id}_u`,
      entryId: turn.id,
      kind: "user_turn",
      timestampLabel: timeLabel,
      text: turn.userPrompt,
    });
    out.push({
      id: `${turn.id}_a`,
      entryId: turn.id,
      kind: "assistant_deep",
      timestampLabel: timeLabel,
      text: turn.assistantReply,
      citations: turn.citations.map((c) => ({
        id: c.id,
        label: c.title,
        sourceTitle: c.title,
        evidenceQuote: c.evidenceQuote,
        scopeLabel: c.scope,
      })),
    });
  }
  return out;
}

export function buildLiveSpaceThreads(params: {
  spaceId: string;
  snap: SpaceSnapshotResponse;
  turnsByConv: Readonly<Record<string, ConversationTurnsResponse>>;
}): WorkbenchThreadItem[] {
  const { spaceId, snap, turnsByConv } = params;
  const convs = snap.conversations;
  if (convs.length === 0) {
    const convId = `conv_main_${spaceId}`;
    return [
      {
        id: makeThreadId(spaceId, convId),
        spaceId,
        conversationId: convId,
        title: "主对话",
        kind: "main_inbox",
        status: "idle",
        updatedLabel: "刚刚",
        contextUsagePercent: 0,
        contextMemorySummary: "全新对话上下文 · 随时告诉 Silan 你想推进的事。",
        activeAgents: [{ id: "ag_silan", name: "Silan", roleSummary: "原生主智能体", status: "idle" }],
        recentSourceTouches: [],
        messages: [],
      },
    ];
  }

  return convs.map((conv, idx) => {
    const threadId = makeThreadId(spaceId, conv.conversationId);
    const turnsResp = turnsByConv[conv.conversationId] ?? null;
    const messages = mapDaemonTurnsToMessages(turnsResp);
    const firstPrompt = turnsResp?.turns[0]?.userPrompt?.trim();
    return {
      id: threadId,
      spaceId,
      conversationId: conv.conversationId,
      title: idx === 0 ? "主对话" : (firstPrompt ? firstPrompt.slice(0, 22) : `对话 ${idx + 1}`),
      kind: idx === 0 ? "main_inbox" : "sidechat",
      status: "idle",
      updatedLabel: new Date(conv.lastTurnAtMs).toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
      }),
      contextUsagePercent: Math.min(95, Math.max(4, conv.turnCount * 6)),
      contextMemorySummary: `已保存 ${conv.turnCount} 轮本机对话记录`,
      activeAgents: [{ id: "ag_silan", name: "Silan", roleSummary: "原生主智能体", status: "idle" }],
      recentSourceTouches: [],
      messages,
    };
  });
}

export function buildLiveRightTabs(
  notes: readonly NoteDocument[],
  hasFiles: boolean,
): RightWorkbenchTabItem[] {
  const tabs: RightWorkbenchTabItem[] = [];
  for (const n of notes.slice(0, 3)) {
    tabs.push({
      id: `tab_note_${n.id}`,
      kind: "note",
      title: n.title.slice(0, 12),
      entityId: n.id,
      closable: true,
    });
  }
  if (hasFiles) {
    tabs.push({ id: "tab_files_live", kind: "files", title: "文件", closable: true });
  }
  return tabs;
}

/**
 * [m-1] Computes exact highlight ranges via substring matching so Chinese clauses highlight cleanly.
 */
export function buildSample409ConflictBlock(baseRevision: number): ThreeWayConflictBlockItem {
  const humanText =
    "第 1–2 天安排岚山与东山清晨步行（07:15 抵达渡月桥），第 3 天改为宇治抹茶体验加奈良半日散步。";
  const humanPhrase = "宇治抹茶体验加奈良半日散步";
  const humanStart = humanText.indexOf(humanPhrase);

  const agentText =
    "第 1–2 天安排岚山与东山清晨步行（07:30 抵达渡月桥），第 3 天保留宇治平等院半日慢逛并留出午后茶室休息。";
  const agentPhrase = "宇治平等院半日慢逛并留出午后茶室休息";
  const agentStart = agentText.indexOf(agentPhrase);

  return {
    blockId: "blk_p1",
    conflictKind: "modified",
    humanVersion: {
      text: humanText,
      savedAtLabel: "14:21 手改保存",
      highlightRange: humanStart >= 0 ? [humanStart, humanStart + humanPhrase.length] : undefined,
    },
    agentProposal: {
      text: agentText,
      baseRevision,
      highlightRange: agentStart >= 0 ? [agentStart, agentStart + agentPhrase.length] : undefined,
    },
    resolutionState: "unresolved",
  };
}
