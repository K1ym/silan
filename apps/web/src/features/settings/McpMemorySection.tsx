import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { deleteMcpMemoryClient, revokeMcpMemoryClient, updateMcpMemoryClient } from "@/api/mcpMemoryApi";
import { McpMemoryClientModal } from "@/features/settings/McpMemoryClientModal";
import { useMcpMemoryClientsQuery } from "@/hooks/useV05DomainQueries";
import { queryKeys } from "@/lib/queryKeys";
import type { McpMemoryClient, McpMemoryScope } from "@/lib/v05Contracts";
import type { SpaceItem } from "@/types/domain";
import { Button } from "@/ui/Button";
import { OverlayModal } from "@/ui/OverlayModal";
import { Switch } from "@/ui/Switch";
import { cn } from "@/lib/cn";

function formatClientTime(tsMs: number | null): string {
  if (!tsMs) return "尚无访问";
  try {
    return new Date(tsMs).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch { return "最近活跃"; }
}

function buildProposeScopes(existing: readonly McpMemoryScope[], allowPropose: boolean): McpMemoryScope[] {
  const base = existing.filter((s) => s !== "memory:propose");
  const readScopes: McpMemoryScope[] = base.length > 0 ? base : ["memory:read"];
  return allowPropose ? [...readScopes, "memory:propose"] : readScopes;
}

/**
 * External Auditable Memory MCP Clients Manager (`<= 250 LOC`).
 * Lazily queries clients, never shows plaintext tokens, supports inline space/propose edits & 2-step revoke.
 */
export function McpMemorySection({
  daemonReady,
  spaces,
  onNotify,
}: {
  daemonReady: boolean;
  spaces: SpaceItem[];
  onNotify: (msg: string) => void;
}) {
  const [createOpen, setCreateOpen] = useState(false);
  const [editingClientId, setEditingClientId] = useState<string | null>(null);
  const [draftSpaces, setDraftSpaces] = useState<string[]>([]);
  const [revokeTarget, setRevokeTarget] = useState<McpMemoryClient | null>(null);
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  const queryClient = useQueryClient();
  const clientsQuery = useMcpMemoryClientsQuery({ enabled: daemonReady });
  const activeSpaces = spaces.filter((s) => s.lifecycleState !== "archived");
  const spaceNameById = new Map(spaces.map((s) => [s.id, s.name]));
  const clients = (clientsQuery.data ?? []).filter((c) => !dismissedIds.includes(c.id));

  const invalidateClients = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.mcpMemoryClients }),
      queryClient.invalidateQueries({ queryKey: queryKeys.privacyAudit }),
    ]);
  };

  const openSpaceEditor = (client: McpMemoryClient) => {
    if (editingClientId === client.id) { setEditingClientId(null); return; }
    setEditingClientId(client.id);
    setDraftSpaces([...client.allowedSpaceIds]);
  };

  const saveSpaces = async (client: McpMemoryClient) => {
    if (!daemonReady || busyId) return;
    setBusyId(client.id);
    try {
      await updateMcpMemoryClient(client.id, { allowedSpaceIds: draftSpaces });
      if (draftSpaces.length === 0) {
        await revokeMcpMemoryClient(client.id);
        onNotify(`已清空授权空间并自动吊销「${client.name}」`);
      } else {
        onNotify(`已更新「${client.name}」的授权空间（${draftSpaces.length} 个）`);
      }
      setEditingClientId(null);
      await invalidateClients();
    } catch (err) {
      onNotify(`更新空间权限失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setBusyId(null); }
  };

  const togglePropose = async (client: McpMemoryClient, next: boolean) => {
    if (!daemonReady || busyId) return;
    setBusyId(client.id);
    try {
      await updateMcpMemoryClient(client.id, { allowPropose: next, scopes: buildProposeScopes(client.scopes, next) });
      await invalidateClients();
      onNotify(next ? `已为「${client.name}」开启外部记忆提议（需人工待确认）` : `已关闭「${client.name}」的外部记忆提议权限`);
    } catch (err) {
      onNotify(`更新提议权限失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setBusyId(null); }
  };

  const confirmRevoke = async () => {
    if (!revokeTarget || !daemonReady || busyId) return;
    const target = revokeTarget;
    setBusyId(target.id);
    try {
      await revokeMcpMemoryClient(target.id);
      if (editingClientId === target.id) setEditingClientId(null);
      setRevokeTarget(null);
      await invalidateClients();
      onNotify(`已立即吊销外部客户端「${target.name}」`);
    } catch (err) {
      onNotify(`吊销失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setBusyId(null); }
  };

  const removeRevokedRecord = async (client: McpMemoryClient) => {
    if (!daemonReady || busyId) return;
    setBusyId(client.id);
    try {
      await deleteMcpMemoryClient(client.id);
      setDismissedIds((cur) => (cur.includes(client.id) ? cur : [...cur, client.id]));
      await invalidateClients();
      onNotify(`已移除已吊销客户端记录「${client.name}」`);
    } catch (err) {
      onNotify(`移除记录失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setBusyId(null); }
  };

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 pb-1.5">
        <span className="text-meta font-medium text-ink-4">对外可审计 Memory MCP</span>
        <Button variant="primary" size="xs" disabled={!daemonReady} onClick={() => setCreateOpen(true)}>+ 授权外部客户端</Button>
      </div>
      <p className="mb-2 text-meta text-ink-3">允许本机外部工具按空间最小权限读取记忆，默认仅限回环访问；个人密钥库与洁净室记录永不暴露。</p>

      {clientsQuery.isLoading ? (
        <div className="py-3 text-meta text-ink-3">正在读取已授权客户端…</div>
      ) : clients.length === 0 ? (
        <div className="py-3 text-meta text-ink-3">尚未授权任何外部客户端。点击「+ 授权外部客户端」开始配置。</div>
      ) : (
        <div className="divide-y divide-line-soft">
          {clients.map((cl) => {
            const isRevoked = cl.status === "revoked";
            const isEditing = !isRevoked && editingClientId === cl.id;
            const busy = busyId === cl.id;
            return (
              <div key={cl.id} className="py-3">
                <div className="flex flex-wrap items-start justify-between gap-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-base font-medium text-ink">
                      <span>{cl.name}</span>
                      <span className={cn("rounded-badge px-1.5 py-0.5 text-micro font-normal", isRevoked ? "bg-red-tint text-red" : "bg-green-tint text-green")}>{isRevoked ? "已吊销" : "生效中"}</span>
                      <span className="rounded-badge bg-inset px-1.5 py-0.5 font-mono text-micro font-normal text-ink-3">{cl.tokenPrefix}…</span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-meta text-ink-3">
                      {!isRevoked && cl.allowedSpaceIds.map((sid) => (
                        <span key={sid} className="rounded-badge bg-accent-tint px-1.5 py-0.5 text-micro text-accent-ink">{spaceNameById.get(sid) ?? sid}</span>
                      ))}
                      <span className="text-micro text-ink-4">{isRevoked ? `吊销于 ${formatClientTime(cl.revokedAtMs)}` : `最近访问：${formatClientTime(cl.lastUsedAtMs)}`}</span>
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1">
                    {isRevoked ? (
                      <Button variant="quiet" size="xs" disabled={!daemonReady || busy} onClick={() => void removeRevokedRecord(cl)}>移除记录</Button>
                    ) : (
                      <>
                        <Button variant="secondary" size="xs" disabled={!daemonReady || busy} onClick={() => openSpaceEditor(cl)}>{isEditing ? "收起空间" : "调整空间"}</Button>
                        <Button variant="quiet" size="xs" disabled={!daemonReady || busy} onClick={() => setRevokeTarget(cl)} className="text-red">立即吊销</Button>
                      </>
                    )}
                  </div>
                </div>

                {!isRevoked && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-2 text-meta">
                    <Switch checked={cl.allowPropose} disabled={!daemonReady || busy} onChange={(next) => void togglePropose(cl, next)} label={`切换 ${cl.name} 提议权限`} />
                    <span className="text-ink-2">允许提议（<span className="font-mono">memory:propose</span>）</span>
                    <span className={cn("rounded-badge px-1.5 py-0.5 text-micro", cl.allowPropose ? "bg-amber-tint text-amber" : "bg-inset text-ink-4")}>
                      {cl.allowPropose ? "需人工待确认" : "默认关闭"}
                    </span>
                  </div>
                )}

                {isEditing && (
                  <div className="mt-2.5 border-l border-line-strong pl-3">
                    <div className="mb-1.5 text-micro text-ink-3">勾选允许「{cl.name}」读取的空间（未勾选默认拒绝）：</div>
                    <div className="grid gap-1.5 sm:grid-cols-2">
                      {activeSpaces.map((sp) => {
                        const checked = draftSpaces.includes(sp.id);
                        return (
                          <label key={sp.id} className={cn("flex cursor-pointer items-center justify-between gap-2 rounded-control border px-2 py-1.5 text-meta", checked ? "border-line-accent bg-accent-tint text-ink" : "border-line bg-canvas text-ink-3")}>
                            <span className="flex min-w-0 items-center gap-1.5">
                              <input type="checkbox" checked={checked} onChange={() => setDraftSpaces((cur) => cur.includes(sp.id) ? cur.filter((id) => id !== sp.id) : [...cur, sp.id])} className="accent-accent" />
                              <span className="truncate">{sp.name}</span>
                            </span>
                            <span className="shrink-0 text-micro text-ink-4">{checked ? "可见" : "拒绝"}</span>
                          </label>
                        );
                      })}
                    </div>
                    {draftSpaces.length === 0 && (
                      <div className="mt-2 rounded-r-control border-l-2 border-red bg-red-tint px-2.5 py-1.5 text-micro text-ink">清空全部授权空间后保存将立即自动吊销该客户端。</div>
                    )}
                    <div className="mt-2 flex justify-end gap-1.5">
                      <Button variant="ghost" size="xs" onClick={() => setEditingClientId(null)}>取消</Button>
                      <Button variant="primary" size="xs" disabled={!daemonReady || busy} onClick={() => void saveSpaces(cl)}>保存空间</Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <McpMemoryClientModal open={createOpen} daemonReady={daemonReady} spaces={activeSpaces} onClose={() => setCreateOpen(false)} onNotify={onNotify} />

      <OverlayModal open={Boolean(revokeTarget)} forceBackdrop label="吊销外部客户端确认" maxWidthClass="max-w-[400px]" onClose={() => setRevokeTarget(null)}>
        {revokeTarget && (
          <div className="flex flex-col gap-3.5 bg-surface p-5">
            <div className="text-subhead font-medium text-red">立即吊销「{revokeTarget.name}」？</div>
            <p className="text-ui text-ink-2">吊销后该令牌（<span className="font-mono">{revokeTarget.tokenPrefix}…</span>）立即失效，后续所有外部读取与提议请求均将被拒绝。</p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setRevokeTarget(null)}>取消</Button>
              <Button variant="danger" size="sm" disabled={Boolean(busyId)} onClick={() => void confirmRevoke()}>确认吊销</Button>
            </div>
          </div>
        )}
      </OverlayModal>
    </div>
  );
}
