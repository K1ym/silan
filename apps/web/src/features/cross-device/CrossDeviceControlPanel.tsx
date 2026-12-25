import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AuthorizedDeviceListPanel,
  Badge,
  Button,
  Icon,
  RelayTakeoverNoticeCard,
  RemoteExecutionAttributionBar,
  StandbyOfflineQueueCard,
  type RevokedDeviceReceipt,
  type StandbyQueuedItem,
} from "@silan/ui";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import { createW3bClient, type SilanW3bClient, type W3bShredded410Handler } from "../../transport/w3b-client.ts";
import type {
  ExecutionNode,
  NodeTaskLease,
  RelayStatusSummaryView,
  StandbyInboxItemView,
} from "../../transport/w3b-types.ts";
import type { ConnectionMode } from "../../workbench/types.ts";
import {
  createDemoCrossDeviceState,
  formatReplacedTime,
  mapExecutionNodesToAuthorizedDevices,
  mapStandbyInboxToQueuedItems,
  summarizeRunningLease,
} from "./cross-device-helpers.ts";

export interface CrossDeviceControlPanelProps {
  readonly connectionMode: ConnectionMode;
  readonly daemonClient?: SilanDaemonClient;
  readonly w3bClient?: SilanW3bClient;
  readonly onShredded410?: W3bShredded410Handler;
  readonly activeSpaceId?: string;
  readonly compact?: boolean;
  readonly onNotify: (message: string) => void;
}

/**
 * B3 Cross-Device Standby Relay & Execution Node Control Panel:
 * 1:1 wired to BE-W3 `/api/nodes`, `/api/nodes/:id/revoke`, `/api/nodes/relay-status`,
 * `/api/nodes/relay/reclaim`, `/api/nodes/standby-inbox`, and `/api/spaces/:id/nodes/leases`.
 *
 * Reuses all 4 locked Stage-4 `@silan/ui` CrossDevice patterns with zero ops/protocol jargon:
 * - RemoteExecutionAttributionBar
 * - StandbyOfflineQueueCard ("尚未开始执行" honest queue)
 * - RelayTakeoverNoticeCard (#P4 = A non-blocking dual-desktop `replaced` notice)
 * - AuthorizedDeviceListPanel (single-step safe-focus AlertDialog revoke)
 */
export function CrossDeviceControlPanel({
  connectionMode,
  daemonClient,
  w3bClient: injectedW3bClient,
  onShredded410,
  activeSpaceId,
  compact = false,
  onNotify,
}: CrossDeviceControlPanelProps) {
  const isLive = connectionMode === "live";
  const onShredded410Ref = useRef(onShredded410);
  onShredded410Ref.current = onShredded410;
  const w3bClient = useMemo(
    () =>
      injectedW3bClient ??
      createW3bClient(daemonClient!, {
        onShredded410: (s, h) => onShredded410Ref.current?.(s, h),
      }),
    [daemonClient, injectedW3bClient],
  );
  const demoSeed = useMemo(() => createDemoCrossDeviceState(), []);

  const [nodes, setNodes] = useState<readonly ExecutionNode[]>(() => (isLive ? [] : demoSeed.nodes));
  const [relayStatus, setRelayStatus] = useState<RelayStatusSummaryView | null>(() =>
    isLive ? null : demoSeed.relayStatus,
  );
  const [liveStandbyItems, setLiveStandbyItems] = useState<readonly StandbyInboxItemView[]>([]);
  const [demoStandbyItems, setDemoStandbyItems] = useState<readonly StandbyQueuedItem[]>(demoSeed.standbyItems);
  const [leases, setLeases] = useState<readonly NodeTaskLease[]>([]);
  const [readOnlyMode, setReadOnlyMode] = useState(false);
  const [demoStoppedRemote, setDemoStoppedRemote] = useState(false);
  const [loading, setLoading] = useState(isLive);
  const [revokingNodeId, setRevokingNodeId] = useState<string | null>(null);
  const [reclaiming, setReclaiming] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [revokedReceipt, setRevokedReceipt] = useState<RevokedDeviceReceipt | null>(null);

  const loadCrossDeviceState = useCallback(async () => {
    if (!isLive) {
      setNodes(demoSeed.nodes);
      setRelayStatus(demoSeed.relayStatus);
      setDemoStandbyItems(demoSeed.standbyItems);
      setLeases([]);
      setErrorMsg(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    try {
      const [nodesRes, relayRes, standbyRes, leasesRes] = await Promise.all([
        w3bClient.listNodes({ includeRevoked: false }),
        w3bClient.getRelayStatus(),
        w3bClient.listStandbyInbox({ spaceId: activeSpaceId || undefined, limit: 30 }),
        activeSpaceId
          ? w3bClient.listSpaceNodeLeases(activeSpaceId)
          : Promise.resolve({ leases: [] as readonly NodeTaskLease[] }),
      ]);
      setNodes(nodesRes.nodes);
      setRelayStatus(relayRes);
      setLiveStandbyItems(standbyRes.items);
      setLeases(leasesRes.leases);
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "读取跨设备连接与节点状态失败"));
    } finally {
      setLoading(false);
    }
  }, [activeSpaceId, demoSeed, isLive, w3bClient]);

  useEffect(() => {
    void loadCrossDeviceState();
  }, [loadCrossDeviceState]);

  const connectedDirectSet = useMemo(
    () => new Set(relayStatus?.connectedDirectNodes ?? []),
    [relayStatus?.connectedDirectNodes],
  );

  const authorizedDevices = useMemo(
    () => mapExecutionNodesToAuthorizedDevices(nodes, connectedDirectSet, revokingNodeId),
    [connectedDirectSet, nodes, revokingNodeId],
  );

  const replacedSession = useMemo(
    () => relayStatus?.relaySessions.find((s) => s.state === "replaced") ?? null,
    [relayStatus?.relaySessions],
  );

  const standbyTargetName =
    nodes.find((n) => n.status === "offline")?.name ?? nodes[0]?.name ?? "另一台个人电脑";

  const queuedItems: readonly StandbyQueuedItem[] = useMemo(
    () =>
      isLive
        ? mapStandbyInboxToQueuedItems(liveStandbyItems, false, standbyTargetName)
        : demoStandbyItems,
    [demoStandbyItems, isLive, liveStandbyItems, standbyTargetName],
  );

  const liveRunningLease = useMemo(() => summarizeRunningLease(leases, nodes), [leases, nodes]);

  const handleReclaimPrimaryHost = async () => {
    if (!replacedSession || reclaiming) return;
    setReclaiming(true);
    setErrorMsg(null);
    try {
      if (!isLive) {
        setRelayStatus((prev) =>
          prev
            ? {
                ...prev,
                anyAutoReconnectStopped: false,
                relaySessions: prev.relaySessions.map((s) =>
                  s.relayOrigin === replacedSession.relayOrigin
                    ? {
                        ...s,
                        state: "active",
                        fencingToken: (s.replacedByFencingToken ?? s.fencingToken) + 1,
                        replacedByFencingToken: undefined,
                        replacedByDeviceLabel: undefined,
                        autoReconnectStopped: false,
                        updatedAtMs: Date.now(),
                      }
                    : s,
                ),
              }
            : prev,
        );
        setReadOnlyMode(false);
        onNotify("已切换回当前电脑作为主工作设备，恢复正常同步。");
        return;
      }

      await w3bClient.reclaimRelaySession({
        relayUrl: replacedSession.relayUrl,
        deviceLabel: "当前这台个人电脑",
      });
      setReadOnlyMode(false);
      await loadCrossDeviceState();
      onNotify("已切换回本机接管主工作连接。");
    } catch (err) {
      const msg = describeDaemonError(err, "切换回本机接管失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setReclaiming(false);
    }
  };

  const handleCancelQueuedItem = (itemId: string) => {
    if (!isLive) {
      setDemoStandbyItems((prev) => prev.filter((item) => item.id !== itemId));
      onNotify("已取消该条离线暂存请求，唤醒后不会再执行。");
      return;
    }
    onNotify("该条离线暂存由发出端加密送达，请在发出设备上取消或等待本机上线确认。");
  };

  const handleRevokeNode = async (deviceId: string) => {
    const target = nodes.find((n) => n.id === deviceId);
    if (!target || revokingNodeId) return;

    setRevokingNodeId(deviceId);
    setErrorMsg(null);
    try {
      if (!isLive) {
        setNodes((prev) => prev.filter((n) => n.id !== deviceId));
        setRevokedReceipt({
          deviceName: target.name,
          stoppedRunningWork: connectedDirectSet.has(target.id),
          localCopyDisclaimer: `「${target.name}」将无法再接收新任务或同步；原机既有本地副本需在该设备上自行清理。`,
        });
        onNotify(`已立即移除「${target.name}」的设备授权。`);
        return;
      }

      const res = await w3bClient.revokeNode(deviceId);
      setRevokedReceipt({
        deviceName: res.node.name,
        stoppedRunningWork: res.revokedLeaseIds.length > 0,
        localCopyDisclaimer: `「${res.node.name}」将无法再连接或同步新内容；原机既有本地副本需在该设备上自行清理。`,
      });
      await loadCrossDeviceState();
      onNotify(`已立即移除「${res.node.name}」的设备授权并刷新连接状态。`);
    } catch (err) {
      const msg = describeDaemonError(err, `移除「${target.name}」设备授权失败`);
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setRevokingNodeId(null);
    }
  };

  return (
    <section
      className="wb-section-card"
      aria-label="跨设备协同与轻待命控制"
      data-cross-device-panel=""
    >
      <div className="w3a-row">
        <div>
          <h2 className="w3a-card-title">跨设备轻待命与个人电脑节点</h2>
          <p className="w3a-card-sub">
            查看当前哪台个人电脑正在处理任务、合盖离线加密暂存队列，或随时一键收回某台设备的授权。
          </p>
        </div>
        <div className="w3b-action-group">
          <Badge variant="outline" data-cross-device-count="">
            {authorizedDevices.length} 台设备
          </Badge>
          {isLive ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={loading}
              onClick={() => void loadCrossDeviceState()}
            >
              刷新状态
            </Button>
          ) : null}
        </div>
      </div>

      {errorMsg ? (
        <div className="w3a-banner w3a-banner-danger" role="alert" data-cross-device-error="">
          <div className="w3a-banner-left">
            <Icon name="alert-circle" size="xs" />
            <span>{errorMsg}</span>
          </div>
          <Button size="sm" variant="ghost" onClick={() => setErrorMsg(null)}>
            知道了
          </Button>
        </div>
      ) : null}

      {/* 1. #P4 = A Non-Blocking Dual-Desktop Replaced Honest Notice */}
      {replacedSession ? (
        <RelayTakeoverNoticeCard
          presentation="banner"
          replacedByDeviceName={replacedSession.replacedByDeviceLabel ?? "你的另一台电脑"}
          replacedAtLabel={formatReplacedTime(replacedSession.updatedAtMs)}
          autoReconnectStopped={true}
          readOnlyActive={readOnlyMode}
          reclaimLabel={reclaiming ? "正在接管…" : "切换回本机接管"}
          onKeepReadOnly={() => {
            setReadOnlyMode(true);
            onNotify("已保持本地只读查看，本机不会自动抢回连接。");
          }}
          onReclaimThisDevice={() => void handleReclaimPrimaryHost()}
        />
      ) : null}

      {/* 2. Remote Execution Attribution Bar */}
      {!isLive ? (
        <RemoteExecutionAttributionBar
          executorDeviceName={demoSeed.activeExecutorName}
          executorDeviceKind="desktop"
          runStatus={demoSeed.activeRunStatus}
          taskSummary={demoSeed.activeTaskSummary}
          elapsedLabel="00:42"
          dataLocalityNote="资料仅保存在你的个人设备内，不留存至公共云端"
          stopped={demoStoppedRemote}
          onStopRemote={() => {
            setDemoStoppedRemote(true);
            onNotify(`已停止「${demoSeed.activeExecutorName}」上的当前处理。`);
          }}
        />
      ) : liveRunningLease ? (
        <RemoteExecutionAttributionBar
          executorDeviceName={liveRunningLease.deviceName}
          executorDeviceKind={liveRunningLease.kind}
          runStatus="working"
          taskSummary={liveRunningLease.summary}
          dataLocalityNote="资料仅保存在你的个人设备内，重要外发与删除仍由本机确认"
        />
      ) : (
        <RemoteExecutionAttributionBar
          executorDeviceName="当前这台个人电脑"
          executorDeviceKind="laptop"
          runStatus="done"
          taskSummary="当前所有日常对话与笔记整理都在本机直接完成，未向其他设备分派远端处理。"
          dataLocalityNote="文件与记忆全程留在当前设备本地"
        />
      )}

      {/* 3. Lid-Closed / Offline Encrypted Standby Queue Card */}
      {!compact ? (
        <StandbyOfflineQueueCard
          targetDeviceName={standbyTargetName}
          queuedItems={queuedItems}
          statusBadgeLabel="尚未开始执行"
          emptyLabel="当前没有合盖离线暂存的请求；手机发来的离线消息会先加密暂存，等你的电脑唤醒后再开始处理。"
          onCancelQueuedItem={handleCancelQueuedItem}
        />
      ) : null}

      {/* 4. Authorized Devices & Single-Step Safe-Focus Revoke */}
      <AuthorizedDeviceListPanel
        devices={authorizedDevices}
        headerTitle={`已授权个人设备（${authorizedDevices.length}）`}
        privacyCaption="仅在你的个人设备间端到端加密协同"
        recentlyRevokedReceipt={revokedReceipt}
        onRequestRevokeDevice={(deviceId) => void handleRevokeNode(deviceId)}
      />
    </section>
  );
}

export default CrossDeviceControlPanel;
