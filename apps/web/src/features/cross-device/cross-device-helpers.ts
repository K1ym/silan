import type {
  AuthorizedDeviceItem,
  PersonalDeviceKind,
  StandbyQueuedItem,
} from "@silan/ui";
import type {
  ExecutionNode,
  NodeTaskLease,
  RelayStatusSummaryView,
  RelayTakeoverStateView,
  StandbyInboxItemView,
} from "../../transport/w3b-types.ts";

export interface CrossDeviceDemoState {
  readonly nodes: readonly ExecutionNode[];
  readonly relayStatus: RelayStatusSummaryView;
  readonly standbyItems: readonly StandbyQueuedItem[];
  readonly activeExecutorName: string;
  readonly activeTaskSummary: string;
  readonly activeRunStatus: "working" | "done" | "waiting";
}

export function inferDeviceKindFromName(name: string): PersonalDeviceKind {
  const lower = name.toLowerCase();
  if (lower.includes("iphone") || lower.includes("手机") || lower.includes("phone") || lower.includes("android")) {
    return "phone";
  }
  if (lower.includes("ipad") || lower.includes("平板") || lower.includes("tablet")) {
    return "tablet";
  }
  if (lower.includes("mac studio") || lower.includes("台式") || lower.includes("imac") || lower.includes("desktop")) {
    return "desktop";
  }
  return "laptop";
}

export function formatPlainNodeStatus(
  node: ExecutionNode,
  connectedDirectIds: ReadonlySet<string>,
): { readonly presence: "online" | "busy" | "offline"; readonly detail: string } {
  if (node.status === "revoked") {
    return { presence: "offline", detail: "已移除授权 · 不可再接收同步或指令" };
  }
  if (connectedDirectIds.has(node.id)) {
    return { presence: "online", detail: "在线协同中 · 文件仅存本机" };
  }
  if (node.status === "active") {
    return {
      presence: node.transportMode === "standby_relay" ? "online" : "offline",
      detail:
        node.transportMode === "standby_relay"
          ? "轻待命就绪 · 仅允许可撤销整理操作"
          : "已授权 · 局域网在线时自动协同",
    };
  }
  return { presence: "offline", detail: "当前离线 · 唤醒后自动恢复协同" };
}

export function mapExecutionNodesToAuthorizedDevices(
  nodes: readonly ExecutionNode[],
  connectedDirectIds: ReadonlySet<string>,
  revokingNodeId: string | null,
): AuthorizedDeviceItem[] {
  const activeOnly = nodes.filter((n) => n.status !== "revoked");
  const currentDevice: AuthorizedDeviceItem = {
    deviceId: "dev_current_primary",
    name: "当前这台个人电脑",
    kind: "laptop",
    isCurrentDevice: true,
    presence: "online",
    statusDetail: "主工作设备 · 资料优先留在本机",
  };

  const remoteItems: AuthorizedDeviceItem[] = activeOnly.map((node) => {
    const status = formatPlainNodeStatus(node, connectedDirectIds);
    return {
      deviceId: node.id,
      name: node.name,
      kind: inferDeviceKindFromName(node.name),
      isCurrentDevice: false,
      presence: status.presence,
      statusDetail: status.detail,
      revoking: revokingNodeId === node.id,
    };
  });

  return [currentDevice, ...remoteItems];
}

export function mapStandbyInboxToQueuedItems(
  items: readonly StandbyInboxItemView[],
  canCancel: boolean,
  targetDeviceName?: string,
): StandbyQueuedItem[] {
  const normalizedTarget = targetDeviceName?.trim().toLowerCase() ?? "";
  return items.map((item) => {
    const rawText =
      typeof item.payload.text === "string"
        ? item.payload.text
        : typeof item.payload.summary === "string"
          ? item.payload.summary
          : item.msgType === "STANDBY_STOP"
            ? "合盖期间发出的停止任务指令"
            : "离线期间发来的加密待办请求";
    const sender = item.senderLabel?.trim() ?? "";
    const isSameAsCardDevice = Boolean(sender && normalizedTarget && sender.toLowerCase() === normalizedTarget);
    const senderPrefix = sender && !isSameAsCardDevice ? `${sender} · ` : "";
    const timeLabel = new Date(item.receivedAtMs).toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
    });
    return {
      id: item.id,
      summary: `${senderPrefix}${rawText}`,
      queuedAtLabel: item.status === "acked" ? `${timeLabel} 已送达待处理` : `${timeLabel} 暂存中`,
      canCancel,
    };
  });
}

export function summarizeRunningLease(
  leases: readonly NodeTaskLease[],
  nodes: readonly ExecutionNode[],
): { readonly deviceName: string; readonly kind: PersonalDeviceKind; readonly summary: string; readonly active: boolean } | null {
  const running = leases.find((l) => l.status === "running" || l.status === "leased");
  if (!running) return null;
  const node = nodes.find((n) => n.id === running.nodeId);
  const deviceName = node?.name ?? "另一台已授权电脑";
  return {
    deviceName,
    kind: inferDeviceKindFromName(deviceName),
    summary: "正在协助完成当前空间的可撤销资料整理，重要外发与删除仍需本机确认。",
    active: true,
  };
}

export function formatReplacedTime(ms: number): string {
  return new Date(ms).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function createDemoCrossDeviceState(): CrossDeviceDemoState {
  const now = Date.now();
  const nodes: ExecutionNode[] = [
    {
      id: "node_demo_studio",
      name: "书房台式 Mac Studio",
      ed25519PubB64: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      x25519PubB64: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=",
      transportMode: "standby_relay",
      endpointUrl: null,
      relayUrl: "https://relay.local.invalid",
      allowedSpaceIds: ["sp_travel_kyoto"],
      allowPrivateLan: false,
      localAllowlist: [],
      capCeiling: { maxEffectClass: "reversible", maxCostUsdPerTask: 2, maxRuntimeMs: 60_000 },
      status: "active",
      lastHeartbeatMs: now - 15_000,
      lastSeenEpoch: 1,
      createdAtMs: now - 7 * 86_400_000,
      updatedAtMs: now - 15_000,
    },
    {
      id: "node_demo_phone",
      name: "随身 iPhone",
      ed25519PubB64: "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC=",
      x25519PubB64: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD=",
      transportMode: "standby_relay",
      endpointUrl: null,
      relayUrl: "https://relay.local.invalid",
      allowedSpaceIds: ["sp_travel_kyoto"],
      allowPrivateLan: false,
      localAllowlist: [],
      capCeiling: { maxEffectClass: "pure_read", maxCostUsdPerTask: 1, maxRuntimeMs: 30_000 },
      status: "offline",
      lastHeartbeatMs: now - 3_600_000,
      lastSeenEpoch: 1,
      createdAtMs: now - 14 * 86_400_000,
      updatedAtMs: now - 3_600_000,
    },
  ];

  const replacedSession: RelayTakeoverStateView = {
    relayOrigin: "https://relay.local.invalid",
    relayUrl: "https://relay.local.invalid",
    role: "primary_host",
    state: "replaced",
    fencingToken: 4,
    authorityEpoch: 1,
    replacedByFencingToken: 5,
    replacedByDeviceLabel: "书房台式 Mac Studio",
    sessionId: "sess_demo_01",
    autoReconnectStopped: true,
    lastCursorSeq: 12,
    updatedAtMs: now - 120_000,
  };

  return {
    nodes,
    relayStatus: {
      ok: true,
      activeRelaySubscriptions: ["https://relay.local.invalid"],
      connectedDirectNodes: ["node_demo_studio"],
      primaryPubId: "pub_demo_primary",
      relaySessions: [replacedSession],
      standbyInboxCount: 2,
      anyAutoReconnectStopped: true,
    },
    standbyItems: [
      {
        id: "stby_demo_1",
        summary: "整理京都 5 日行程清单并核对出发窗口",
        queuedAtLabel: "07:12 暂存",
        canCancel: true,
      },
      {
        id: "stby_demo_2",
        summary: "把认知科学第 4 讲要点记入今日随手记",
        queuedAtLabel: "07:18 暂存",
        canCancel: true,
      },
    ],
    activeExecutorName: "书房台式 Mac Studio",
    activeTaskSummary: "正在帮你整理京都 5 日预算与行程对照表，仅限可撤销整理，所有记录仍保存在你的个人设备内。",
    activeRunStatus: "working",
  };
}
