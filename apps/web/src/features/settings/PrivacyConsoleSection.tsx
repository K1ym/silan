import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { DownloadSimple, ShieldWarning } from "@/ui/icons";
import type { PrivacyAuditResponse, SpendSummaryResponse } from "@/api/silanTypes";
import { EmergencyScrubModal } from "@/features/settings/EmergencyScrubModal";
import { McpMemoryAuditVirtualList } from "@/features/settings/McpMemoryAuditVirtualList";
import { McpMemoryProposalsPanel } from "@/features/settings/McpMemoryProposalsPanel";
import { McpMemorySection } from "@/features/settings/McpMemorySection";
import { PrivacyNestedModals, type PrivacyNestedAction } from "@/features/settings/PrivacyModals";
import { PrivacyVaultAndBudgetBlock } from "@/features/settings/PrivacyVaultAndBudgetBlock";
import { TrustCellsPanel } from "@/features/settings/TrustCellsPanel";
import { useMcpMemoryClientsQuery, useMcpMemoryProposalsQuery } from "@/hooks/useV05DomainQueries";
import { queryKeys } from "@/lib/queryKeys";
import type { ActionOutcome, PairedDeviceRecord, SpaceItem, VaultKeyRecord } from "@/types/domain";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { OverlayModal } from "@/ui/OverlayModal";
import { cn } from "@/lib/cn";

export type PrivacySubTabId = "rules" | "mcp" | "proposals" | "audit" | "forget";

export const PRIVACY_SUB_TABS: ReadonlyArray<{ id: PrivacySubTabId; label: string }> = [
  { id: "rules", label: "自动处理规则" },
  { id: "mcp", label: "Memory MCP" },
  { id: "proposals", label: "提议待确认" },
  { id: "audit", label: "实时审计" },
  { id: "forget", label: "彻底遗忘" },
];

type ForgetSpaceTarget = {
  spaceId: string;
  compartmentId: string;
  name: string;
  affectedClientNames: string[];
  autoRevokedClientNames: string[];
  pendingProposalCount: number;
  auditCount: number;
};

export function buildForgetReceipt(
  target: Pick<ForgetSpaceTarget, "name" | "affectedClientNames" | "autoRevokedClientNames" | "pendingProposalCount">,
  res: ActionOutcome,
): { pending: boolean; text: string } | null {
  const msg = (res.message ?? "").trim();
  if (/pending|legal\s*hold|待碎|保全|保留锁|尚未销毁/i.test(msg)) return { pending: true, text: msg };
  if (!res.ok) return null;
  const autoNote = target.autoRevokedClientNames.length > 0
    ? `自动吊销 ${target.autoRevokedClientNames.length} 个空权限客户端`
    : "无空权限客户端需吊销";
  return {
    pending: false,
    text: `已彻底遗忘「${target.name}」：联动更新 ${target.affectedClientNames.length} 个客户端授权（${autoNote}），清理 ${target.pendingProposalCount} 条待确认提议，零残留。`,
  };
}

/**
 * Floating Settings Tab 4 (`隐私与权限`, `<= 330 LOC`):
 * Responsive wrapping 5 sub-tabs (`MC-V1`) hosting Trust Cells, Memory MCP, Proposals, Audit & Forget.
 */
export function PrivacyConsoleSection({
  daemonReady, spaces, activeSpaceId, pairedDevices: _pairedDevices, vaultKeys, audit,
  spendSummary, auditError, onShredCompartment, onRefreshDaemon, onLogout, onNotify,
}: {
  daemonReady: boolean;
  spaces: SpaceItem[];
  activeSpaceId?: string | null;
  pairedDevices?: PairedDeviceRecord[];
  vaultKeys: VaultKeyRecord[];
  audit: PrivacyAuditResponse | null;
  spendSummary: SpendSummaryResponse | null;
  auditError?: string;
  onShredCompartment?: (compartmentId: string) => Promise<ActionOutcome>;
  onRefreshDaemon: () => Promise<boolean>;
  onLogout?: () => Promise<ActionOutcome>;
  onNotify: (msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<PrivacySubTabId>("rules");
  const [nested, setNested] = useState<PrivacyNestedAction>(null);
  const [scrubOpen, setScrubOpen] = useState(false);
  const [forgetTarget, setForgetTarget] = useState<ForgetSpaceTarget | null>(null);
  const [typedSpaceName, setTypedSpaceName] = useState("");
  const [shredding, setShredding] = useState(false);
  const [refreshingAudit, setRefreshingAudit] = useState(false);
  const [forgetReceipt, setForgetReceipt] = useState<{ pending: boolean; text: string } | null>(null);

  const queryClient = useQueryClient();
  const pendingProposalsQuery = useMcpMemoryProposalsQuery({ enabled: daemonReady, status: "pending" });
  const clientsQuery = useMcpMemoryClientsQuery({ enabled: daemonReady && (subTab === "audit" || subTab === "forget") });

  useEffect(() => {
    if (subTab === "audit" && daemonReady) void queryClient.invalidateQueries({ queryKey: queryKeys.privacyAudit });
  }, [subTab, daemonReady, queryClient]);

  const refreshPrivacyAudit = async () => {
    if (!daemonReady || refreshingAudit) return;
    setRefreshingAudit(true);
    try { await queryClient.invalidateQueries({ queryKey: queryKeys.privacyAudit }); } finally { setRefreshingAudit(false); }
  };

  const activeSpaces = spaces.filter((s) => s.lifecycleState !== "archived");
  const pendingProposals = pendingProposalsQuery.data ?? [];
  const pendingCount = pendingProposals.length;
  const mcpClients = clientsQuery.data ?? audit?.mcpMemoryClients ?? [];
  const spaceCompartments = audit?.compartments ?? [];

  const exportAuditJson = () => {
    if (!daemonReady || !audit) {
      onNotify("本机宿主未就绪，暂无法导出访问审计");
      return;
    }
    const blob = new Blob([JSON.stringify(audit, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `silan-privacy-audit-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify("已导出访问审计 JSON（0 明文密钥）");
  };

  const openForgetModal = (c: PrivacyAuditResponse["compartments"][number]) => {
    const activeLinked = mcpClients.filter((cl) => cl.status === "active" && cl.allowedSpaceIds.includes(c.spaceId));
    const autoRevoked = activeLinked.filter((cl) => cl.allowedSpaceIds.length <= 1);
    const propCount = pendingProposals.filter((p) => p.spaceId === c.spaceId).length;
    const auditCount = (audit?.memoryAccessLog ?? []).filter((e) => e.targetSpaceId === c.spaceId).length;
    setTypedSpaceName("");
    setForgetTarget({
      spaceId: c.spaceId,
      compartmentId: c.compartmentId,
      name: c.spaceName,
      affectedClientNames: activeLinked.map((cl) => cl.name),
      autoRevokedClientNames: autoRevoked.map((cl) => cl.name),
      pendingProposalCount: propCount,
      auditCount,
    });
  };

  const confirmForgetSpace = async () => {
    if (!forgetTarget || !onShredCompartment || typedSpaceName.trim() !== forgetTarget.name || shredding) return;
    setShredding(true);
    try {
      const res = await onShredCompartment(forgetTarget.compartmentId);
      const receipt = buildForgetReceipt(forgetTarget, res);
      if (receipt && !receipt.pending) {
        queryClient.removeQueries({ queryKey: queryKeys.spaceSnapshot(forgetTarget.spaceId) });
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.mcpMemoryClients }),
        queryClient.invalidateQueries({ queryKey: queryKeys.mcpMemoryProposals() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.privacyAudit }),
      ]);
      await onRefreshDaemon();
      if (receipt) setForgetReceipt(receipt);
      setForgetTarget(null);
      setTypedSpaceName("");
      onNotify(res.message);
    } finally { setShredding(false); }
  };

  return (
    <div>
      {auditError && (
        <div className="mb-3 flex items-center gap-2 rounded-row border border-line-danger bg-red-tint px-3 py-2 text-meta text-red">
          <ShieldWarning size={14} className="shrink-0" />
          <span>隐私审计读取失败（{auditError}）</span>
        </div>
      )}

      {/* MC-V1: Responsive wrapping 5 sub-tabs — zero right-edge clipping at 1280px / 728px / 390px */}
      <div
        role="tablist"
        aria-label="隐私与权限分区"
        className="mb-3 flex flex-wrap items-center gap-1.5 border-b border-line-soft pt-2 pb-2.5"
      >
        {PRIVACY_SUB_TABS.map((t) => {
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSubTab(t.id)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-meta transition-colors",
                active ? "bg-ink font-medium text-surface" : "bg-inset text-ink-2 hover:bg-hover-2 hover:text-ink",
              )}
            >
              <span>{t.label}</span>
              {t.id === "proposals" && pendingCount > 0 && (
                <span className={cn("rounded-full px-1.5 text-micro tabular-nums", active ? "bg-surface text-ink" : "bg-amber-tint text-amber")}>
                  {pendingCount}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {subTab === "rules" && (
        <>
          <TrustCellsPanel daemonReady={daemonReady} spaces={spaces} activeSpaceId={activeSpaceId} onNotify={onNotify} />
          <PrivacyVaultAndBudgetBlock
            daemonReady={daemonReady}
            activeSpaces={activeSpaces}
            vaultKeys={vaultKeys}
            audit={audit}
            spendSummary={spendSummary}
            onOpenNested={setNested}
            onRefreshDaemon={onRefreshDaemon}
            onNotify={onNotify}
          />
        </>
      )}

      {subTab === "mcp" && <McpMemorySection daemonReady={daemonReady} spaces={spaces} onNotify={onNotify} />}

      {subTab === "proposals" && <McpMemoryProposalsPanel daemonReady={daemonReady} spaces={spaces} onNotify={onNotify} />}

      {subTab === "audit" && (
        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-meta font-medium text-ink-4">实时访问审计（<span className="font-mono">memory_access_log</span>）</span>
            <Button variant="secondary" size="xs" disabled={!daemonReady || !audit} onClick={exportAuditJson}>
              <DownloadSimple size={12.5} />
              <span>导出 JSON</span>
            </Button>
          </div>
          <McpMemoryAuditVirtualList audit={audit} spaces={spaces} clients={mcpClients} refreshing={refreshingAudit} onRefresh={() => void refreshPrivacyAudit()} />
        </div>
      )}

      {subTab === "forget" && (
        <div>
          <div className="pt-1 pb-1.5 text-meta font-medium text-red">空间彻底遗忘（零残留联动）</div>
          <p className="mb-2 text-meta text-ink-3">
            彻底遗忘将销毁空间加密密钥，并联动移除所有外部 Memory MCP 客户端的该空间授权（空权限客户端自动吊销）与待确认提议。
          </p>
          {forgetReceipt && (
            <div className={cn("mb-3 rounded-r-control border-l-2 px-3 py-2 text-meta text-ink", forgetReceipt.pending ? "border-amber bg-amber-tint" : "border-green bg-green-tint")}>
              {forgetReceipt.text}
            </div>
          )}
          <div className="divide-y divide-line-soft">
            {!daemonReady || spaceCompartments.length === 0 ? (
              <div className="py-3 text-meta text-ink-3">连接本机宿主并同步隐私审计后，可在此对空间执行彻底遗忘。</div>
            ) : (
              spaceCompartments.map((c) => {
                const held = c.activeLegalHolds > 0;
                const linkedCount = mcpClients.filter((cl) => cl.status === "active" && cl.allowedSpaceIds.includes(c.spaceId)).length;
                return (
                  <div key={c.compartmentId} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-base text-ink">{c.spaceName}</div>
                      <div className={cn("mt-0.5 text-meta", held ? "text-amber" : "text-ink-3")}>
                        {held ? `存在 ${c.activeLegalHolds} 项保全锁定，解除前禁止彻底遗忘` : `${c.lifecycleState === "archived" ? "已归档" : "活跃空间"} · 关联 ${linkedCount} 个外部客户端`}
                      </div>
                    </div>
                    <Button variant="secondary" size="xs" disabled={held || !onShredCompartment} onClick={() => openForgetModal(c)} className={held ? undefined : "border-line-danger text-red hover:bg-red-tint"}>
                      {held ? "保全锁定中" : "彻底遗忘…"}
                    </Button>
                  </div>
                );
              })
            )}
          </div>

          <div className="mt-3 divide-y divide-line-soft border-t border-line-soft">
            <div className="flex items-center justify-between gap-3 py-3.5">
              <div className="min-w-0 flex-1">
                <div className="text-base text-ink">应急清理</div>
                <div className="mt-0.5 text-meta text-ink-3">若曾误将密钥或私密原文粘贴至历史对话，可按指纹批量脱敏本地记录</div>
              </div>
              <Button variant="secondary" size="sm" disabled={!daemonReady} onClick={() => setScrubOpen(true)}>打开清理</Button>
            </div>
            {onLogout && (
              <div className="flex items-center justify-between gap-3 py-3.5">
                <div className="min-w-0 flex-1">
                  <div className="text-base text-ink">当前会话</div>
                  <div className="mt-0.5 text-meta text-ink-3">清除浏览器登录会话，本机服务与本地数据保持完整</div>
                </div>
                <Button variant="secondary" size="sm" disabled={!daemonReady} onClick={() => setNested({ kind: "sign-out" })}>退出登录</Button>
              </div>
            )}
          </div>
        </div>
      )}

      <EmergencyScrubModal open={scrubOpen} daemonReady={daemonReady} spaces={spaces} activeSpaceId={activeSpaceId} onClose={() => setScrubOpen(false)} onNotify={onNotify} />
      <PrivacyNestedModals nested={nested} daemonReady={daemonReady} activeSpaces={activeSpaces} vaultKeys={vaultKeys} onClose={() => setNested(null)} onRefreshDaemon={onRefreshDaemon} onLogout={onLogout} onNotify={onNotify} />

      <OverlayModal open={Boolean(forgetTarget)} forceBackdrop label="彻底遗忘空间二次确认" maxWidthClass="max-w-[440px]" onClose={() => setForgetTarget(null)}>
        {forgetTarget && (
          <div className="flex flex-col gap-3.5 bg-surface p-5">
            <div className="text-subhead font-medium text-red">彻底遗忘「{forgetTarget.name}」？</div>
            <ul className="list-disc space-y-1 pl-4 text-meta text-ink-2">
              <li>物理销毁空间加密密钥，全部记忆与笔记投影永久不可恢复；</li>
              <li>从 {forgetTarget.affectedClientNames.length} 个外部客户端移除该空间授权（其中 {forgetTarget.autoRevokedClientNames.length} 个将因空权限自动吊销）；</li>
              <li>清除 {forgetTarget.pendingProposalCount} 条待确认外部提议与 {forgetTarget.auditCount} 条关联审计记录，确保零残留。</li>
            </ul>
            <div>
              <label htmlFor="silan-privacy-forget-confirm" className="mb-1 block text-micro text-ink-3">请输入「{forgetTarget.name}」以确认</label>
              <Input id="silan-privacy-forget-confirm" uiSize="sm" tone="field" value={typedSpaceName} onChange={(e) => setTypedSpaceName(e.target.value)} placeholder={forgetTarget.name} />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setForgetTarget(null)}>取消</Button>
              <Button variant="danger" size="sm" disabled={shredding || typedSpaceName.trim() !== forgetTarget.name} onClick={() => void confirmForgetSpace()}>
                {shredding ? "销毁中…" : "确认彻底遗忘"}
              </Button>
            </div>
          </div>
        )}
      </OverlayModal>
    </div>
  );
}
