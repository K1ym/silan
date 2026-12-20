import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowsClockwise, CaretDown, CaretRight, Plus } from "@/ui/icons";
import {
  connectMcpConnector, deleteConnectorAccount, deleteExecutionNode, deleteMcpConnector,
  disconnectMcpConnector, listMcpConnectorTools, revokeExecutionNode, startConnectorOAuth,
  syncConnectorAccount,
} from "@/api/connectorsNodesApi";
import { silanClient } from "@/api/silanClient";
import {
  ConnectionAddModal, type ConnectionAddView,
} from "@/features/settings/ConnectionAddModal";
import {
  useConnectorsQuery, useMcpConnectorsQuery, useNodesQuery, useRelayStatusQuery,
} from "@/hooks/useV04DomainQueries";
import { queryKeys } from "@/lib/queryKeys";
import type {
  ConnectorAccount, ExecutionNode, McpConnectorConfig, McpToolDescriptor,
} from "@/lib/v04Contracts";
import type { PairedDeviceRecord, SpaceItem } from "@/types/domain";
import { Button } from "@/ui/Button";
import { OverlayModal } from "@/ui/OverlayModal";
import { cn } from "@/lib/cn";

type ConfirmTarget =
  | { kind: "connector"; item: ConnectorAccount }
  | { kind: "mcp"; item: McpConnectorConfig }
  | { kind: "node"; item: ExecutionNode }
  | { kind: "ime"; item: PairedDeviceRecord }
  | null;

function connectorStatusMeta(status: ConnectorAccount["status"]) {
  if (status === "active") return { label: "已连接", dot: "bg-green" };
  if (status === "reauth_required") return { label: "需重新授权", dot: "bg-amber" };
  if (status === "paused") return { label: "已暂停", dot: "bg-line-strong" };
  return { label: "已停用", dot: "bg-red" };
}

function mcpPolicyLabel(policy: McpConnectorConfig["toolPolicy"]) {
  if (policy === "read_only") return "仅只读";
  if (policy === "allowlist") return "白名单工具";
  return "写入需确认";
}

function nodeStatusMeta(status: ExecutionNode["status"]) {
  if (status === "active") return { label: "在线", dot: "bg-green" };
  if (status === "revoked") return { label: "已吊销", dot: "bg-red" };
  return { label: "离线", dot: "bg-line-strong" };
}

/**
 * Floating Settings Tab 3 (`连接与设备`):
 * Strictly lazy-fetched (`enabled: daemonReady`) only while this tab is mounted.
 */
export function ConnectionsDevicesSection({
  daemonReady,
  spaces,
  activeSpaceId,
  pairedDevices,
  onRefreshDaemon,
  onNotify,
}: {
  daemonReady: boolean;
  spaces: SpaceItem[];
  activeSpaceId?: string | null;
  pairedDevices: PairedDeviceRecord[];
  onRefreshDaemon: () => Promise<boolean>;
  onNotify: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const connectorsQuery = useConnectorsQuery({ enabled: daemonReady });
  const mcpQuery = useMcpConnectorsQuery({ enabled: daemonReady });
  const nodesQuery = useNodesQuery({ enabled: daemonReady });
  const relayQuery = useRelayStatusQuery({ enabled: daemonReady });

  const [addModal, setAddModal] = useState<{ open: boolean; view: ConnectionAddView }>({ open: false, view: "picker" });
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [connectedMcpIds, setConnectedMcpIds] = useState<Set<string>>(() => new Set());
  const [expandedMcpId, setExpandedMcpId] = useState<string | null>(null);
  const [mcpToolsById, setMcpToolsById] = useState<Record<string, { loading: boolean; tools: McpToolDescriptor[]; error?: string }>>({});

  const activeSpaces = spaces.filter((s) => s.lifecycleState !== "archived");
  const fallbackSpaceId = activeSpaceId && activeSpaces.some((s) => s.id === activeSpaceId)
    ? activeSpaceId
    : (activeSpaces[0]?.id ?? "");

  const invalidateAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.connectorAccounts() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.mcpConnectors() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.nodes() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.relayStatus }),
    ]);
    await onRefreshDaemon();
  };

  const handleSyncAccount = async (acc: ConnectorAccount) => {
    if (!daemonReady || busyId) return;
    setBusyId(acc.id);
    try {
      const res = await syncConnectorAccount(acc.spaceId, acc.id, {});
      await invalidateAll();
      onNotify(`已同步「${acc.label}」（更新 ${res.items?.length ?? 0} 条记录）`);
    } catch (err) {
      onNotify(`同步失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setBusyId(null); }
  };

  const handleReauthAccount = async (acc: ConnectorAccount) => {
    if (!daemonReady || busyId) return;
    setBusyId(acc.id);
    try {
      const res = await startConnectorOAuth(acc.id, {});
      const url = typeof res.authorizationUrl === "string" ? res.authorizationUrl : typeof res.url === "string" ? res.url : null;
      if (url) window.open(url, "_blank", "noopener,noreferrer");
      onNotify(url ? "已打开授权页面，请完成重新授权" : "已发起重新授权流程");
    } catch (err) {
      onNotify(`发起重新授权失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setBusyId(null); }
  };

  const handleToggleMcpTools = async (mcp: McpConnectorConfig) => {
    if (expandedMcpId === mcp.id) { setExpandedMcpId(null); return; }
    setExpandedMcpId(mcp.id);
    const spId = mcp.allowedSpaceIds[0] || fallbackSpaceId;
    if (!daemonReady || !spId) return;
    setMcpToolsById((cur) => ({ ...cur, [mcp.id]: { loading: true, tools: cur[mcp.id]?.tools ?? [] } }));
    try {
      const res = await listMcpConnectorTools(mcp.id, spId);
      setConnectedMcpIds((cur) => (cur.has(mcp.id) ? cur : new Set(cur).add(mcp.id)));
      setMcpToolsById((cur) => ({ ...cur, [mcp.id]: { loading: false, tools: res.tools ?? [] } }));
    } catch (err) {
      setMcpToolsById((cur) => ({ ...cur, [mcp.id]: { loading: false, tools: [], error: err instanceof Error ? err.message : "无法读取工具列表" } }));
    }
  };

  const handleMcpConnectToggle = async (mcp: McpConnectorConfig, connect: boolean) => {
    const spId = mcp.allowedSpaceIds[0] || fallbackSpaceId;
    if (!daemonReady || !spId || busyId) { onNotify("缺少可用空间上下文"); return; }
    setBusyId(mcp.id);
    try {
      if (connect) {
        await connectMcpConnector(mcp.id, { spaceId: spId });
        setConnectedMcpIds((cur) => new Set(cur).add(mcp.id));
      } else {
        await disconnectMcpConnector(mcp.id, { spaceId: spId });
        setConnectedMcpIds((cur) => { const n = new Set(cur); n.delete(mcp.id); return n; });
      }
      await invalidateAll();
      onNotify(connect ? `已连接「${mcp.label}」` : `已断开「${mcp.label}」`);
    } catch (err) {
      onNotify(`${connect ? "连接" : "断开"}失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setBusyId(null); }
  };

  const handleRevokeNode = async (node: ExecutionNode) => {
    if (!daemonReady || busyId) return;
    setBusyId(node.id);
    try {
      await revokeExecutionNode(node.id);
      await invalidateAll();
      onNotify(`已吊销节点「${node.name}」的访问凭据`);
    } catch (err) {
      onNotify(`吊销失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setBusyId(null); }
  };

  const handleConfirmDestructive = async () => {
    if (!confirmTarget || !daemonReady || busyId) return;
    setBusyId(confirmTarget.item.id);
    try {
      if (confirmTarget.kind === "connector") { await deleteConnectorAccount(confirmTarget.item.id); onNotify(`已断开并移除「${confirmTarget.item.label}」`); }
      else if (confirmTarget.kind === "mcp") {
        await deleteMcpConnector(confirmTarget.item.id);
        setConnectedMcpIds((cur) => { const n = new Set(cur); n.delete(confirmTarget.item.id); return n; });
        onNotify(`已移除工具「${confirmTarget.item.label}」`);
      }
      else if (confirmTarget.kind === "node") { await deleteExecutionNode(confirmTarget.item.id); onNotify(`已删除执行节点「${confirmTarget.item.name}」`); }
      else { await silanClient.revokeDevice(confirmTarget.item.id); onNotify(`已撤销「${confirmTarget.item.name}」的配对`); }
      await invalidateAll(); setConfirmTarget(null);
    } catch (err) { onNotify(`操作失败：${err instanceof Error ? err.message : "未知错误"}`); }
    finally { setBusyId(null); }
  };

  const accounts = connectorsQuery.data ?? [];
  const mcps = mcpQuery.data ?? [];
  const nodes = nodesQuery.data?.nodes ?? [];
  const relay = relayQuery.data;

  return (
    <div>
      {/* 1. Connected Services (Email/Calendar + MCP) */}
      <div className="flex items-center justify-between pt-2 pb-1.5 text-meta font-medium text-ink-4">
        <span>已连接</span>
        <Button variant="secondary" size="sm" disabled={!daemonReady} onClick={() => setAddModal({ open: true, view: "picker" })}>
          <Plus size={12.5} />
          <span>添加</span>
        </Button>
      </div>

      {connectorsQuery.isLoading && mcpQuery.isLoading ? (
        <div className="py-3 text-meta text-ink-3">正在读取外部连接…</div>
      ) : accounts.length === 0 && mcps.length === 0 ? (
        <div className="py-3 text-meta text-ink-3">尚未连接邮箱、日历或 MCP 工具，点击右上角「添加」即可接入。</div>
      ) : (
        <div className="divide-y divide-line-soft">
          {accounts.map((acc) => {
            const st = connectorStatusMeta(acc.status);
            const busy = busyId === acc.id;
            return (
              <div key={acc.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-base text-ink">
                    <span className="truncate">{acc.label}</span>
                    <span className="inline-flex items-center gap-1.5 text-meta text-ink-3">
                      <span aria-hidden className={cn("size-1.5 rounded-full", st.dot)} />
                      <span>{st.label}</span>
                    </span>
                  </div>
                  <div className="mt-0.5 truncate text-meta text-ink-3">
                    {acc.accountAddress} · {acc.kind === "email_imap_smtp" ? "邮箱" : "日历"}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {acc.status === "reauth_required" ? (
                    <Button variant="secondary" size="xs" disabled={busy || !daemonReady} onClick={() => void handleReauthAccount(acc)}>重新授权</Button>
                  ) : (
                    <Button variant="quiet" size="xs" disabled={busy || !daemonReady} onClick={() => void handleSyncAccount(acc)}>
                      <ArrowsClockwise size={12} className={busy ? "animate-spin" : ""} />
                      <span>同步</span>
                    </Button>
                  )}
                  <Button variant="quiet" size="xs" disabled={busy || !daemonReady} onClick={() => setConfirmTarget({ kind: "connector", item: acc })} className="text-red">断开</Button>
                </div>
              </div>
            );
          })}

          {mcps.map((mcp) => {
            const openTools = expandedMcpId === mcp.id;
            const toolState = mcpToolsById[mcp.id];
            const busy = busyId === mcp.id;
            const isSessionConnected = connectedMcpIds.has(mcp.id);
            const isActiveConfig = mcp.lifecycleState === "active";
            return (
              <div key={mcp.id} className="py-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-base text-ink">
                      <span className="truncate">{mcp.label}</span>
                      <span className="rounded-badge bg-inset px-1.5 py-0.5 text-micro text-ink-3">MCP · {mcpPolicyLabel(mcp.toolPolicy)}</span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-meta text-ink-3">
                      {mcp.transport === "streamable_http" ? (mcp.endpointUrl || "远程 MCP 端点") : ([mcp.command, ...mcp.args].filter(Boolean).join(" ") || "本地命令")}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button type="button" aria-expanded={openTools} onClick={() => void handleToggleMcpTools(mcp)} className="inline-flex items-center gap-1 rounded-control px-2 py-1 text-meta text-ink-3 hover:bg-hover hover:text-ink">
                      {openTools ? <CaretDown size={11.5} /> : <CaretRight size={11.5} />}
                      <span>工具边界</span>
                    </button>
                    <Button variant="quiet" size="xs" disabled={busy || !daemonReady || !isActiveConfig} onClick={() => void handleMcpConnectToggle(mcp, !isSessionConnected)}>
                      {!isActiveConfig ? "已停用" : isSessionConnected ? "断开" : "连接"}
                    </Button>
                    <Button variant="quiet" size="xs" disabled={busy || !daemonReady} onClick={() => setConfirmTarget({ kind: "mcp", item: mcp })} className="text-red">移除</Button>
                  </div>
                </div>
                {openTools && (
                  <div className="mt-2.5 ml-2 border-l border-line-strong pl-3 text-meta">
                    {toolState?.loading ? (
                      <div className="py-1 text-ink-3">正在获取可用工具列表…</div>
                    ) : toolState?.error ? (
                      <div className="py-1 text-red">{toolState.error}</div>
                    ) : (toolState?.tools ?? []).length === 0 ? (
                      <div className="py-1 text-ink-3">当前未上报工具清单（可先点击「连接」刷新）。</div>
                    ) : (
                      <div className="divide-y divide-line-soft">
                        {toolState.tools.map((t) => (
                          <div key={t.name} className="py-1.5">
                            <div className="font-mono text-ink">{t.name}</div>
                            {t.description && <div className="text-micro text-ink-3">{t.description}</div>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 2. Devices (Execution Nodes + Relay Summary + Silan IME) */}
      <div className="mt-3 flex items-center justify-between border-t border-line-soft pt-5 pb-1.5 text-meta font-medium text-ink-4">
        <span>设备</span>
        <button type="button" disabled={!daemonReady} onClick={() => setAddModal({ open: true, view: "pair" })} className="text-meta text-accent-ink hover:underline disabled:opacity-45">配对新设备</button>
      </div>

      {relay && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft py-2.5 text-meta text-ink-3">
          <span>协同网络状态</span>
          <span className="tabular-nums">
            直连节点 {relay.connectedDirectNodes.length} 台 · 备用加密中继 {relay.activeRelaySubscriptions.length} 条
          </span>
        </div>
      )}

      <div className="divide-y divide-line-soft">
        {nodes.map((node) => {
          const st = nodeStatusMeta(node.status);
          const busy = busyId === node.id;
          return (
            <div key={node.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-base text-ink">
                  <span className="truncate">{node.name}</span>
                  <span className="inline-flex items-center gap-1.5 text-meta text-ink-3">
                    <span aria-hidden className={cn("size-1.5 rounded-full", st.dot)} />
                    <span>{st.label}</span>
                  </span>
                </div>
                <div className="mt-0.5 text-meta text-ink-3">
                  {node.transportMode === "direct_private" ? "局域网直连执行节点" : "加密中继执行节点"} · 允许 {node.allowedSpaceIds.length} 个空间
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {node.status !== "revoked" && (
                  <Button variant="quiet" size="xs" disabled={busy || !daemonReady} onClick={() => void handleRevokeNode(node)}>吊销</Button>
                )}
                <Button variant="quiet" size="xs" disabled={busy || !daemonReady} onClick={() => setConfirmTarget({ kind: "node", item: node })} className="text-red">删除</Button>
              </div>
            </div>
          );
        })}

        {pairedDevices.map((dev) => (
          <div key={dev.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-base text-ink">
                <span className="truncate">{dev.name}</span>
                <span className="rounded-badge bg-inset px-1.5 py-0.5 text-micro text-ink-3">Silan 输入法</span>
              </div>
              <div className="mt-0.5 text-meta text-ink-3">{dev.scope} · {dev.active}</div>
            </div>
            <Button variant="quiet" size="xs" disabled={busyId === dev.id || !daemonReady} onClick={() => setConfirmTarget({ kind: "ime", item: dev })} className="text-red">撤销配对</Button>
          </div>
        ))}

        {nodes.length === 0 && pairedDevices.length === 0 && !nodesQuery.isLoading && (
          <div className="py-3 text-meta text-ink-3">暂无已配对的外部设备或执行节点，点击右上角「配对新设备」生成二维码。</div>
        )}
      </div>

      <ConnectionAddModal open={addModal.open} initialView={addModal.view} daemonReady={daemonReady} spaces={spaces} activeSpaceId={activeSpaceId} onClose={() => setAddModal((cur) => ({ ...cur, open: false }))} onCreated={invalidateAll} onNotify={onNotify} />

      <OverlayModal open={Boolean(confirmTarget)} forceBackdrop label="确认移除连接或设备" maxWidthClass="max-w-[400px]" onClose={() => setConfirmTarget(null)}>
        {confirmTarget && (
          <div className="flex flex-col gap-3.5 bg-surface p-5">
            <div className="text-subhead font-medium text-ink">
              {confirmTarget.kind === "connector" && `断开「${confirmTarget.item.label}」？`}
              {confirmTarget.kind === "mcp" && `移除工具「${confirmTarget.item.label}」？`}
              {confirmTarget.kind === "node" && `删除执行节点「${confirmTarget.item.name}」？`}
              {confirmTarget.kind === "ime" && `撤销「${confirmTarget.item.name}」的配对？`}
            </div>
            <p className="text-ui text-ink-2">
              {confirmTarget.kind === "connector"
                ? "断开后将停止同步并清除该账号的本机授权凭据，不影响已生成的笔记内容。"
                : confirmTarget.kind === "mcp"
                  ? "移除后该工具连接将立即失效，后续需要重新添加。"
                  : "撤销后该设备将立即失去访问权限，需重新扫码配对方可恢复。"}
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="quiet" size="sm" onClick={() => setConfirmTarget(null)}>取消</Button>
              <Button variant="danger" size="sm" disabled={Boolean(busyId)} onClick={() => void handleConfirmDestructive()}>确认</Button>
            </div>
          </div>
        )}
      </OverlayModal>
    </div>
  );
}
