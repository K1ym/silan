import { useCallback, useEffect, useState } from "react";
import type {
  ExecutionNode,
  ImePairingGrantResponse,
  ImeScope,
  PrivacyDeviceEntry,
  PrivacyDevicesResponse,
  Space,
} from "@silan/contracts";
import {
  Badge,
  Button,
  CollapsibleSection,
  EmptyState,
  ErrorBanner,
  Icon,
  Input,
  SegmentedControl,
  SelectField,
  Switch,
  type BadgeTone,
} from "@silan/ui/components";
import {
  systemApi,
  type NodePairTokenResponse,
  type NodeRelayStatusResponse,
  type StandbyInboxItemView,
} from "../transport/system-api.ts";
import { CloudConnectCard } from "./CloudConnectCard.tsx";
import { PairingQrCodeSvg } from "./PairingQrCodeSvg.tsx";

export interface ImeDevicesSettingsPanelProps {
  readonly open: boolean;
  readonly activeSpace: Space | null;
  readonly onToast: (msg: string) => void;
}

const IME_SCOPE_OPTIONS: ReadonlyArray<{ scope: ImeScope; title: string }> = [
  { scope: "ime:assist", title: "改写、续写与框内提问" },
  { scope: "ime:voice:transcribe", title: "语音转写与场景成文" },
  { scope: "ime:memory:write", title: "非敏感打字与待办同步" },
];

const SCOPE_LABELS: Readonly<Record<ImeScope, string>> = {
  "ime:assist": "改写与提问",
  "ime:voice:transcribe": "语音转写",
  "ime:memory:write": "打字同步",
};

function formatTime(epochMs: number | null): string {
  if (!epochMs || epochMs <= 0) return "暂无记录";
  try {
    return new Date(epochMs).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "近期";
  }
}

function formatCountdown(expiresAtMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.ceil((expiresAtMs - nowMs) / 1000));
  return `${Math.floor(diffSec / 60)}:${String(diffSec % 60).padStart(2, "0")}`;
}

function isLoopbackOrigin(rawOrigin: string): boolean {
  try {
    const u = new URL(rawOrigin);
    return u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "::1";
  } catch {
    return false;
  }
}

function getAuthBadge(status: string): { label: string; tone: BadgeTone; dot: boolean } {
  if (status === "active") return { label: "授权有效", tone: "success", dot: true };
  if (status === "revoked") return { label: "已停用", tone: "danger", dot: false };
  if (status === "expired") return { label: "已过期", tone: "confirm", dot: false };
  return { label: "未激活", tone: "neutral", dot: false };
}

function getRelayBadge(
  state: "active" | "replaced" | "disconnected",
): { label: string; tone: BadgeTone; dot: boolean } {
  if (state === "active") return { label: "主控在线", tone: "success", dot: true };
  if (state === "replaced") return { label: "已被其他主控接管", tone: "confirm", dot: false };
  return { label: "已断开", tone: "neutral", dot: false };
}

/**
 * IME QR Pairing & Device Inventory at top, with Remote Compute Nodes,
 * Standby Relay Takeover, and Standby Inbox folded under a clean disclosure.
 */
export function ImeDevicesSettingsPanel({
  open,
  activeSpace,
  onToast,
}: ImeDevicesSettingsPanelProps) {
  const [pairDeviceLabel, setPairDeviceLabel] = useState("");
  const [pairOrigin, setPairOrigin] = useState(() =>
    typeof window !== "undefined" && window.location?.origin ? window.location.origin : "",
  );
  const [pairSpaceMode, setPairSpaceMode] = useState<"current" | "all">("current");
  const [pairScopes, setPairScopes] = useState<ReadonlyArray<ImeScope>>([
    "ime:assist",
    "ime:voice:transcribe",
    "ime:memory:write",
  ]);
  const [mintingPair, setMintingPair] = useState(false);
  const [activePairGrant, setActivePairGrant] = useState<ImePairingGrantResponse | null>(null);
  const [nowTickMs, setNowTickMs] = useState(() => Date.now());

  const [deviceInventory, setDeviceInventory] = useState<PrivacyDevicesResponse | null>(null);
  const [includeRevoked, setIncludeRevoked] = useState(false);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [confirmShredDeviceId, setConfirmShredDeviceId] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [nodesSectionOpen, setNodesSectionOpen] = useState(false);
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [nodes, setNodes] = useState<ExecutionNode[]>([]);
  const [relayStatus, setRelayStatus] = useState<NodeRelayStatusResponse | null>(null);
  const [standbyItems, setStandbyItems] = useState<StandbyInboxItemView[]>([]);
  const [loadingNodes, setLoadingNodes] = useState(false);
  const [nodesError, setNodesError] = useState<string | null>(null);
  const [nodeSpaceId, setNodeSpaceId] = useState("");
  const [nodeCapClass, setNodeCapClass] = useState<"reversible" | "pure_read">("reversible");
  const [nodeTtlSec, setNodeTtlSec] = useState("300");
  const [nodeAllowLan, setNodeAllowLan] = useState(false);
  const [mintingNodeToken, setMintingNodeToken] = useState(false);
  const [activeNodeToken, setActiveNodeToken] = useState<NodePairTokenResponse | null>(null);
  const [confirmDeleteNodeId, setConfirmDeleteNodeId] = useState<string | null>(null);
  const [reclaimUrlInput, setReclaimUrlInput] = useState("");
  const [reclaimingRelay, setReclaimingRelay] = useState<string | null>(null);

  const refreshDevices = useCallback(async (withRevoked: boolean) => {
    setLoadingDevices(true);
    setDevicesError(null);
    try {
      setDeviceInventory(await systemApi.listPrivacyDevices(withRevoked));
    } catch (err) {
      setDevicesError(err instanceof Error ? err.message : "读取设备授权清单失败");
    } finally {
      setLoadingDevices(false);
    }
  }, []);

  const refreshNodesAndRelay = useCallback(async (withRevoked: boolean) => {
    setLoadingNodes(true);
    setNodesError(null);
    const [nodesRes, relayRes, inboxRes, spacesRes] = await Promise.allSettled([
      systemApi.listNodes({ includeRevoked: withRevoked }),
      systemApi.getNodeRelayStatus(),
      systemApi.listStandbyInbox({ limit: 20 }),
      systemApi.listSpaces(),
    ]);
    const errs: string[] = [];
    if (nodesRes.status === "fulfilled") setNodes(nodesRes.value.nodes ?? []);
    else errs.push(nodesRes.reason instanceof Error ? nodesRes.reason.message : "读取算力节点失败");
    if (relayRes.status === "fulfilled") setRelayStatus(relayRes.value);
    else errs.push(relayRes.reason instanceof Error ? relayRes.reason.message : "读取中继状态失败");
    if (inboxRes.status === "fulfilled") setStandbyItems(inboxRes.value.items ?? []);
    if (spacesRes.status === "fulfilled") setSpaces(spacesRes.value);
    if (errs.length > 0) setNodesError(errs[0] ?? "读取节点状态失败");
    setLoadingNodes(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    setConfirmShredDeviceId(null);
    setConfirmDeleteNodeId(null);
    if (!pairOrigin && typeof window !== "undefined" && window.location?.origin) {
      setPairOrigin(window.location.origin);
    }
    void refreshDevices(includeRevoked);
    void refreshNodesAndRelay(includeRevoked);
  }, [open, includeRevoked, pairOrigin, refreshDevices, refreshNodesAndRelay]);

  useEffect(() => {
    const fallback = activeSpace?.id || spaces[0]?.id || "";
    if (fallback) setNodeSpaceId((prev) => prev || fallback);
  }, [activeSpace?.id, spaces]);

  useEffect(() => {
    if (!open || (!activePairGrant && !activeNodeToken)) return;
    setNowTickMs(Date.now());
    const timer = window.setInterval(() => setNowTickMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open, activePairGrant, activeNodeToken]);

  const togglePairScope = (scope: ImeScope, enabled: boolean) => {
    setPairScopes((prev) =>
      enabled ? (prev.includes(scope) ? prev : [...prev, scope]) : prev.filter((s) => s !== scope),
    );
  };

  const handleMintImePairing = async () => {
    if (pairScopes.length === 0) return onToast("请至少启用一项输入法能力");
    const cleanOrigin = pairOrigin.trim();
    if (cleanOrigin) {
      try {
        const parsed = new URL(cleanOrigin);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return onToast("服务地址需以 http:// 或 https:// 开头");
        }
      } catch {
        return onToast("请输入有效的服务地址，例如 http://192.168.1.10:4731");
      }
    }
    setMintingPair(true);
    try {
      const originToSend = cleanOrigin ? new URL(cleanOrigin).origin : undefined;
      const allowedSpaceIds = pairSpaceMode === "current" && activeSpace ? [activeSpace.id] : [];
      const created = await systemApi.createImePairingToken({
        ...(originToSend ? { origin: originToSend } : {}),
        scopes: pairScopes,
        allowedSpaceIds,
        ...(pairDeviceLabel.trim() ? { deviceLabel: pairDeviceLabel.trim() } : {}),
      });
      setActivePairGrant(created);
      setNowTickMs(Date.now());
      onToast("已生成一次性配对码，有效期内扫码或粘贴即可连接");
    } catch (err) {
      onToast(`生成配对码失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setMintingPair(false);
    }
  };

  const handleCopyText = async (text: string, okMsg: string) => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        onToast(okMsg);
      } else {
        onToast("当前环境未开放剪贴板，请直接选中下方文本复制");
      }
    } catch {
      onToast("复制未成功，请直接选中下方文本复制");
    }
  };

  const handleRevokeIme = async (deviceId: string, label: string, shredCompartment: boolean) => {
    setBusyKey(`ime_session:${deviceId}`);
    try {
      await systemApi.revokeImeDevice(deviceId, { shredCompartment });
      setConfirmShredDeviceId(null);
      await refreshDevices(includeRevoked);
      onToast(shredCompartment ? `已停用「${label}」并清理其同步记录` : `已停用输入法设备「${label}」`);
    } catch (err) {
      onToast(`停用设备失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleMintNodeToken = async () => {
    const targetSpace = nodeSpaceId || activeSpace?.id || spaces[0]?.id;
    if (!targetSpace) return onToast("请先创建一个空间，再为算力节点签发配对令牌");
    setMintingNodeToken(true);
    try {
      const issued = await systemApi.createNodePairToken({
        allowedSpaceIds: [targetSpace],
        capCeiling: { maxEffectClass: nodeCapClass, maxRuntimeMs: 60_000, maxCostUsdPerTask: null },
        ttlSeconds: Number(nodeTtlSec) || 300,
        allowPrivateLan: nodeAllowLan,
      });
      setActiveNodeToken(issued);
      setNowTickMs(Date.now());
      onToast("已生成一次性算力节点配对令牌");
    } catch (err) {
      onToast(`生成节点令牌失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setMintingNodeToken(false);
    }
  };

  const handleRevokeNode = async (nodeId: string, label: string) => {
    setBusyKey(`compute_node:${nodeId}`);
    try {
      const res = await systemApi.revokeNode(nodeId);
      await Promise.all([refreshDevices(includeRevoked), refreshNodesAndRelay(includeRevoked)]);
      onToast(`已停用节点「${label}」（已回收 ${res.revokedLeaseIds.length} 项租约）`);
    } catch (err) {
      onToast(`停用节点失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteNode = async (nodeId: string, label: string) => {
    setBusyKey(`compute_node:${nodeId}`);
    try {
      const res = await systemApi.deleteNode(nodeId);
      setConfirmDeleteNodeId(null);
      await Promise.all([refreshDevices(includeRevoked), refreshNodesAndRelay(includeRevoked)]);
      onToast(`已彻底遗忘节点「${label}」（清除 ${res.purgedLeases} 条租约与 ${res.purgedArtifacts} 项产物）`);
    } catch (err) {
      onToast(`遗忘节点失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleReclaimRelay = async (relayUrl: string) => {
    const clean = relayUrl.trim();
    if (!clean) return onToast("请输入待命中继地址");
    setReclaimingRelay(clean);
    try {
      const res = await systemApi.reclaimNodeRelay({ relayUrl: clean });
      setReclaimUrlInput("");
      await refreshNodesAndRelay(includeRevoked);
      onToast(`已夺回中继主控会话（主控序号 #${res.session.fencingToken}）`);
    } catch (err) {
      onToast(`夺回中继会话失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setReclaimingRelay(null);
    }
  };

  const pairExpired = activePairGrant ? nowTickMs >= activePairGrant.expiresAtMs : false;
  const nodeTokenExpired = activeNodeToken ? nowTickMs >= activeNodeToken.expiresAtMs : false;
  const imeEntries: PrivacyDeviceEntry[] = (deviceInventory?.devices ?? []).filter((d) => d.role === "ime_session");
  const directConnectedSet = new Set(relayStatus?.connectedDirectNodes ?? []);
  const spaceOptions = (spaces.length > 0 ? spaces : activeSpace ? [activeSpace] : []).map((s) => ({
    value: s.id,
    label: s.name,
  }));

  return (
    <div className="space-y-6">
      <CloudConnectCard open={open} onToast={onToast} />
      <section className="space-y-4" aria-label="配对新输入法设备">
        <h3 className="text-ui font-semibold text-ink">连接 Silan 输入法（扫码配对）</h3>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label="设备备注名称（可选）"
            aria-label="设备备注名称"
            value={pairDeviceLabel}
            onValueChange={setPairDeviceLabel}
            placeholder="例如：我的手机 / 书房台式机"
            maxLength={64}
          />
          <Input
            label="配对服务地址"
            aria-label="配对服务地址"
            type="url"
            value={pairOrigin}
            onValueChange={setPairOrigin}
            placeholder="http://192.168.1.10:4731"
          />
        </div>

        {pairOrigin && isLoopbackOrigin(pairOrigin) ? (
          <ErrorBanner
            tone="confirm"
            message="当前地址为本机地址：同机桌面输入法可直接粘贴；若使用手机扫码，请先改为局域网或专网地址。"
          />
        ) : null}

        {activeSpace ? (
          <div className="space-y-2">
            <span className="text-caption font-medium text-ink-secondary block">允许访问的空间范围</span>
            <SegmentedControl<"current" | "all">
              ariaLabel="选择输入法可见空间范围"
              value={pairSpaceMode}
              onValueChange={setPairSpaceMode}
              options={[
                { value: "current", label: `仅当前空间（${activeSpace.name}）` },
                { value: "all", label: "不限特定空间" },
              ]}
            />
          </div>
        ) : null}

        <div className="space-y-2">
          <span className="text-caption font-medium text-ink-secondary block">授予该输入法的能力</span>
          <div className="divide-y divide-hairline">
            {IME_SCOPE_OPTIONS.map((item) => (
              <div key={item.scope} className="py-2 flex items-center justify-between gap-4">
                <div className="text-caption font-medium text-ink">{item.title}</div>
                <Switch
                  checked={pairScopes.includes(item.scope)}
                  onCheckedChange={(next) => togglePairScope(item.scope, next)}
                  ariaLabel={`启用${item.title}`}
                />
              </div>
            ))}
          </div>
        </div>

        <div className="flex justify-end">
          <Button
            variant="primary"
            size="sm"
            disabled={mintingPair || pairScopes.length === 0}
            onClick={() => void handleMintImePairing()}
          >
            <Icon name="scan" size="sm" />
            {mintingPair ? "生成中…" : activePairGrant && !pairExpired ? "重新生成配对码" : "生成一次性配对码"}
          </Button>
        </div>

        {activePairGrant ? (
          <div className="rounded-control bg-recessed p-4 flex flex-col sm:flex-row items-center sm:items-start gap-4">
            {!pairExpired ? <PairingQrCodeSvg value={activePairGrant.pairUrl} size={148} /> : null}
            <div className="min-w-0 flex-1 space-y-3 w-full">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-caption font-semibold text-ink">
                  {pairExpired ? "配对码已过期" : "扫码或复制链接配对"}
                </span>
                {!pairExpired ? (
                  <Badge tone="accent" size="xs" className="tabular-nums">
                    剩余 {formatCountdown(activePairGrant.expiresAtMs, nowTickMs)}
                  </Badge>
                ) : null}
              </div>
              {!pairExpired ? (
                <>
                  <div
                    data-testid="ime-pair-url"
                    className="rounded-sm bg-surface px-3 py-2 font-mono text-micro text-ink-secondary break-all select-all"
                  >
                    {activePairGrant.pairUrl}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => void handleCopyText(activePairGrant.pairUrl, "已复制输入法配对链接")}
                    >
                      <Icon name="copy" size="sm" />
                      复制配对链接
                    </Button>
                    <span className="text-micro text-ink-muted">单次使用后立即作废</span>
                  </div>
                </>
              ) : null}
            </div>
          </div>
        ) : null}
      </section>

      <section className="pt-6 border-t border-hairline space-y-3" aria-label="已授权输入法设备">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-ui font-semibold text-ink">已授权输入法设备</h3>
            <Badge tone="neutral" size="xs" className="tabular-nums">
              活跃 {deviceInventory?.summary.activeImeSessionCount ?? 0} 台
            </Badge>
          </div>
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="text-micro text-ink-secondary">显示已停用</span>
              <Switch checked={includeRevoked} onCheckedChange={setIncludeRevoked} ariaLabel="显示已停用设备和节点" />
            </div>
            <Button
              variant="ghost"
              size="xs"
              aria-label="刷新设备列表"
              disabled={loadingDevices}
              onClick={() => {
                void refreshDevices(includeRevoked);
                void refreshNodesAndRelay(includeRevoked);
              }}
            >
              <Icon name="refresh" size="sm" className={loadingDevices ? "animate-spin" : undefined} />
              刷新
            </Button>
          </div>
        </div>

        {devicesError ? (
          <ErrorBanner title="读取输入法设备失败" message={devicesError} onRetry={() => void refreshDevices(includeRevoked)} />
        ) : null}

        {loadingDevices && !deviceInventory ? (
          <p className="text-caption text-ink-muted py-3">正在读取设备授权清单…</p>
        ) : imeEntries.length === 0 ? (
          <EmptyState compact icon="smartphone" title="暂无已配对的输入法设备" />
        ) : (
          <div className="divide-y divide-hairline">
            {imeEntries.map((entry) => {
              if (entry.role !== "ime_session") return null;
              const isActive = entry.authorizationStatus === "active";
              const busy = busyKey === entry.entryKey;
              const authBadge = getAuthBadge(entry.authorizationStatus);
              const scopes = entry.visibleScope.scopes.map((s) => SCOPE_LABELS[s]).join("、") || "无生效权限";
              const spaceText =
                entry.visibleScope.spaces.map((s) => s.spaceName).join("、") ||
                (isActive ? "全局默认范围" : "已清空");
              return (
                <div key={entry.entryKey} className="py-3 space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-caption font-medium text-ink">{entry.label}</span>
                        <Badge tone={authBadge.tone} size="xs" dot={authBadge.dot}>{authBadge.label}</Badge>
                      </div>
                      <div className="text-micro text-ink-muted tabular-nums">
                        权限：{scopes} · 空间：{spaceText} · 最近活跃：{formatTime(entry.connectivity.lastActivityAtMs)}
                      </div>
                    </div>
                    {isActive ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button variant="secondary" size="xs" disabled={busy} onClick={() => void handleRevokeIme(entry.sourceId, entry.label, false)}>
                          停用设备
                        </Button>
                        <Button variant="danger" size="xs" disabled={busy} onClick={() => setConfirmShredDeviceId(entry.sourceId)}>
                          停用并清理记录
                        </Button>
                      </div>
                    ) : null}
                  </div>
                  {confirmShredDeviceId === entry.sourceId ? (
                    <div className="rounded-sm bg-danger-surface px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-micro text-danger">将立即停用「{entry.label}」授权并彻底清除同步记录，不可恢复。</span>
                      <div className="flex items-center gap-2">
                        <Button variant="danger" size="xs" disabled={busy} onClick={() => void handleRevokeIme(entry.sourceId, entry.label, true)}>
                          确认清理并停用
                        </Button>
                        <Button variant="ghost" size="xs" disabled={busy} onClick={() => setConfirmShredDeviceId(null)}>
                          取消
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <CollapsibleSection
        open={nodesSectionOpen}
        onOpenChange={setNodesSectionOpen}
        className="pt-6 border-t border-hairline"
        triggerClassName="w-full py-2 flex items-center justify-between gap-3 text-left"
        trigger={
          <>
            <div className="min-w-0 flex flex-wrap items-center gap-2">
              <span className="text-ui font-semibold text-ink">多设备协作与算力节点</span>
              <Badge tone="neutral" size="xs" className="tabular-nums">已配对 {nodes.length} 台</Badge>
              {relayStatus && relayStatus.connectedDirectNodes.length > 0 ? (
                <Badge tone="accent" size="xs" className="tabular-nums">
                  直连在线 {relayStatus.connectedDirectNodes.length}
                </Badge>
              ) : null}
            </div>
            <Icon name={nodesSectionOpen ? "chevronUp" : "chevronDown"} size="sm" className="text-ink-muted shrink-0" />
          </>
        }
        panelClassName="pt-4"
      >
        <section className="space-y-4" aria-label="多设备协作与算力节点">
          {relayStatus?.primaryPubId ? (
            <div className="font-mono text-micro text-ink-muted">
              主设备 {relayStatus.primaryPubId.slice(0, 12)}
            </div>
          ) : null}

          {nodesError ? (
            <ErrorBanner title="读取算力节点失败" message={nodesError} onRetry={() => void refreshNodesAndRelay(includeRevoked)} />
          ) : null}

          <div className="rounded-control bg-recessed p-4 space-y-3">
            <span className="block text-caption font-medium text-ink">签发一次性节点配对令牌</span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <span className="text-micro text-ink-secondary block">授权空间</span>
                <SelectField ariaLabel="节点授权空间" value={nodeSpaceId} onValueChange={setNodeSpaceId} options={spaceOptions} placeholder={spaceOptions.length === 0 ? "请先创建空间" : "选择空间"} disabled={spaceOptions.length === 0} />
              </div>
              <div className="space-y-1">
                <span className="text-micro text-ink-secondary block">能力上限</span>
                <SelectField
                  ariaLabel="节点能力上限"
                  value={nodeCapClass}
                  onValueChange={(v) => setNodeCapClass(v === "pure_read" ? "pure_read" : "reversible")}
                  options={[
                    { value: "reversible", label: "可撤回操作（默认）" },
                    { value: "pure_read", label: "仅只读" },
                  ]}
                />
              </div>
              <div className="space-y-1">
                <span className="text-micro text-ink-secondary block">有效期</span>
                <SelectField
                  ariaLabel="令牌有效期"
                  value={nodeTtlSec}
                  onValueChange={setNodeTtlSec}
                  options={[
                    { value: "60", label: "60 秒" },
                    { value: "180", label: "3 分钟" },
                    { value: "300", label: "5 分钟" },
                  ]}
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Switch checked={nodeAllowLan} onCheckedChange={setNodeAllowLan} ariaLabel="允许局域网私有地址连接节点" />
                <span className="text-micro text-ink-secondary">允许局域网私有地址</span>
              </div>
              <Button variant="secondary" size="sm" disabled={mintingNodeToken || spaceOptions.length === 0} onClick={() => void handleMintNodeToken()}>
                <Icon name="key" size="sm" />
                {mintingNodeToken ? "签发中…" : "生成节点配对令牌"}
              </Button>
            </div>
            {activeNodeToken ? (
              <div className="rounded-sm bg-surface p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-caption font-medium text-ink">
                    {nodeTokenExpired ? "节点配对令牌已过期" : "一次性算力节点配对令牌"}
                  </span>
                  {!nodeTokenExpired ? (
                    <Badge tone="accent" size="xs" className="tabular-nums">
                      剩余 {formatCountdown(activeNodeToken.expiresAtMs, nowTickMs)}
                    </Badge>
                  ) : null}
                </div>
                {!nodeTokenExpired ? (
                  <>
                    <div data-testid="node-pair-token" className="font-mono text-micro text-ink-secondary break-all select-all">
                      {activeNodeToken.pairToken}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-micro text-ink-muted">主控设备标识：{activeNodeToken.primaryIdentity.pubId}</span>
                      <Button variant="secondary" size="xs" onClick={() => void handleCopyText(activeNodeToken.pairToken, "已复制节点配对令牌")}>
                        <Icon name="copy" size="sm" />
                        复制令牌
                      </Button>
                    </div>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>

          {loadingNodes && nodes.length === 0 ? (
            <p className="text-caption text-ink-muted py-2">正在读取算力节点…</p>
          ) : nodes.length === 0 ? (
            <EmptyState compact icon="cpu" title="暂无已配对的远端算力节点" />
          ) : (
            <div className="divide-y divide-hairline">
              {nodes.map((node) => {
                const isActive = node.status === "active";
                const isDirectOnline = isActive && directConnectedSet.has(node.id);
                const busy = busyKey === `compute_node:${node.id}`;
                const authBadge = getAuthBadge(node.status);
                const connLabel = isDirectOnline ? "直连在线" : node.transportMode === "direct_private" ? "未直连" : "加密中继同步";
                return (
                  <div key={node.id} className="py-3 space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-caption font-medium text-ink">{node.name}</span>
                          <Badge tone={authBadge.tone} size="xs" dot={authBadge.dot}>{authBadge.label}</Badge>
                          <Badge tone={isDirectOnline ? "accent" : "neutral"} size="xs" dot={isDirectOnline}>{connLabel}</Badge>
                          <Badge tone="neutral" size="xs">{node.capCeiling.maxEffectClass === "pure_read" ? "仅只读" : "可撤回上限"}</Badge>
                        </div>
                        <div className="text-micro text-ink-muted tabular-nums">
                          传输：{node.transportMode === "standby_relay" ? "待命中继" : "直连专网"} · 授权空间 {node.allowedSpaceIds.length} 个 · 最近心跳：{formatTime(node.lastHeartbeatMs)}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {isActive ? (
                          <Button variant="secondary" size="xs" disabled={busy} onClick={() => void handleRevokeNode(node.id, node.name)}>
                            吊销节点
                          </Button>
                        ) : null}
                        <Button variant="danger" size="xs" disabled={busy} onClick={() => setConfirmDeleteNodeId(node.id)}>
                          遗忘节点
                        </Button>
                      </div>
                    </div>
                    {confirmDeleteNodeId === node.id ? (
                      <div className="rounded-sm bg-danger-surface px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-micro text-danger">将吊销并永久删除节点「{node.name}」及其所有历史租约与暂存产物。</span>
                        <div className="flex items-center gap-2">
                          <Button variant="danger" size="xs" disabled={busy} onClick={() => void handleDeleteNode(node.id, node.name)}>
                            确认彻底遗忘
                          </Button>
                          <Button variant="ghost" size="xs" disabled={busy} onClick={() => setConfirmDeleteNodeId(null)}>
                            取消
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}

          <div className="pt-4 border-t border-hairline space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-caption font-semibold text-ink">待命中继与暂存收件箱</h4>
              <Badge tone="neutral" size="xs" className="tabular-nums">仅内存暂存 · {standbyItems.length} 条</Badge>
            </div>
            {relayStatus && relayStatus.relaySessions.length > 0 ? (
              <div className="divide-y divide-hairline">
                {relayStatus.relaySessions.map((sess) => {
                  const badge = getRelayBadge(sess.state);
                  return (
                    <div key={sess.relayOrigin} className="py-3 flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-micro text-ink">{sess.relayOrigin}</span>
                          <Badge tone={badge.tone} size="xs" dot={badge.dot}>{badge.label}</Badge>
                        </div>
                        <div className="text-micro text-ink-muted tabular-nums">
                          主控序号 #{sess.fencingToken} · 同步进度 #{sess.lastCursorSeq}
                          {sess.replacedByDeviceLabel ? ` · 接管方：${sess.replacedByDeviceLabel}` : ""}
                        </div>
                      </div>
                      {sess.state !== "active" ? (
                        <Button variant="secondary" size="xs" disabled={reclaimingRelay === sess.relayUrl} onClick={() => void handleReclaimRelay(sess.relayUrl)}>
                          {reclaimingRelay === sess.relayUrl ? "夺回中…" : "夺回主控会话"}
                        </Button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex-1 min-w-0">
                  <Input aria-label="手动夺回中继地址" size="sm" value={reclaimUrlInput} onValueChange={setReclaimUrlInput} placeholder="输入待命中继地址（例如 https://relay.example.com）以夺回主控" />
                </div>
                <Button variant="secondary" size="sm" disabled={!reclaimUrlInput.trim() || reclaimingRelay !== null} onClick={() => void handleReclaimRelay(reclaimUrlInput)}>
                  夺回中继主控
                </Button>
              </div>
            )}

            {standbyItems.length > 0 ? (
              <div className="rounded-control bg-recessed p-3 divide-y divide-hairline">
                {standbyItems.slice(0, 6).map((item) => (
                  <div key={item.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <Badge tone={item.msgType === "STANDBY_STOP" ? "danger" : "accent"} size="xs">
                          {item.msgType === "STANDBY_STOP" ? "远程停止指令" : "待命消息"}
                        </Badge>
                        <span className="text-micro text-ink">{item.senderLabel ?? item.senderPubId.slice(0, 12)}</span>
                      </div>
                      <div className="text-micro text-ink-muted tabular-nums">序号 #{item.seqNo} · {formatTime(item.receivedAtMs)}</div>
                    </div>
                    <Badge tone={item.status === "acked" ? "success" : "neutral"} size="xs">
                      {item.status === "acked" ? "已加密回执" : "已接收"}
                    </Badge>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-micro text-ink-muted">待命收件箱为空。</p>
            )}
          </div>
        </section>
      </CollapsibleSection>
    </div>
  );
}
