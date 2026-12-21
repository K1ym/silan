import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CaretDown, CaretRight, WarningCircle } from "@/ui/icons";
import { resolveMcpMemoryProposal } from "@/api/mcpMemoryApi";
import { useMcpMemoryClientsQuery, useMcpMemoryProposalsQuery } from "@/hooks/useV05DomainQueries";
import { queryKeys } from "@/lib/queryKeys";
import type { MemoryExternalProposal } from "@/lib/v05Contracts";
import type { SpaceItem } from "@/types/domain";
import { Button } from "@/ui/Button";
import { cn } from "@/lib/cn";

function getProposalConflictIds(proposal: MemoryExternalProposal): string[] {
  const extra = (proposal as MemoryExternalProposal & { conflictCandidateIds?: string[] }).conflictCandidateIds;
  if (Array.isArray(proposal.linkedConflictIds) && proposal.linkedConflictIds.length > 0) {
    return proposal.linkedConflictIds;
  }
  return Array.isArray(extra) ? extra : [];
}

function formatProposalTime(tsMs: number): string {
  try {
    return new Date(tsMs).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

/**
 * External Memory MCP Proposal Approval Queue (`<= 195 LOC`):
 * Displays pending external proposals with evidence quotes, expandable conflict hints, and approve/reject controls.
 */
export function McpMemoryProposalsPanel({
  daemonReady,
  spaces,
  onNotify,
}: {
  daemonReady: boolean;
  spaces: SpaceItem[];
  onNotify: (msg: string) => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedConflicts, setExpandedConflicts] = useState<Record<string, boolean>>({});
  const [showResolved, setShowResolved] = useState(false);

  const queryClient = useQueryClient();
  const proposalsQuery = useMcpMemoryProposalsQuery({ enabled: daemonReady });
  const clientsQuery = useMcpMemoryClientsQuery({ enabled: daemonReady });

  const spaceNameById = new Map(spaces.map((s) => [s.id, s.name]));
  const clientNameById = new Map((clientsQuery.data ?? []).map((c) => [c.id, c.name]));

  const proposals = proposalsQuery.data ?? [];
  const pending = proposals.filter((p) => p.status === "pending");
  const resolved = proposals.filter((p) => p.status !== "pending");

  const handleResolve = async (proposal: MemoryExternalProposal, decision: "approve" | "reject") => {
    if (!daemonReady || busyId) return;
    setBusyId(proposal.id);
    try {
      await resolveMcpMemoryProposal(proposal.id, { decision });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.mcpMemoryProposals() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.memories }),
        queryClient.invalidateQueries({ queryKey: queryKeys.privacyAudit }),
      ]);
      onNotify(decision === "approve" ? `已批准入库：「${proposal.title}」` : `已拒绝外部提议：「${proposal.title}」`);
    } catch (err) {
      onNotify(`处理外部提议失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 pb-1.5">
        <div className="flex items-center gap-2 text-meta font-medium text-ink-4">
          <span>外部记忆提议 · 待确认</span>
          <span className={cn("rounded-badge px-1.5 py-0.5 text-micro", pending.length > 0 ? "bg-amber-tint text-amber" : "bg-inset text-ink-3")}>
            {pending.length > 0 ? `${pending.length} 条待确认` : "已清空"}
          </span>
        </div>
        {resolved.length > 0 && (
          <button
            type="button"
            onClick={() => setShowResolved((v) => !v)}
            className="inline-flex items-center gap-1 text-meta text-ink-3 hover:text-ink"
          >
            {showResolved ? <CaretDown size={11.5} /> : <CaretRight size={11.5} />}
            <span>{showResolved ? "隐藏已处理" : `查看已处理 (${resolved.length})`}</span>
          </button>
        )}
      </div>
      <p className="mb-2 text-meta text-ink-3">
        外部客户端即使开启提议权限也无法直接写入记忆，所有提议均附带证据摘录在此逐条人工确认。
      </p>

      {proposalsQuery.isLoading ? (
        <div className="py-3 text-meta text-ink-3">正在读取外部记忆提议…</div>
      ) : pending.length === 0 ? (
        <div className="py-3 text-meta text-ink-3">当前没有待确认的外部记忆提议。</div>
      ) : (
        <div className="divide-y divide-line-soft">
          {pending.map((p) => {
            const conflicts = getProposalConflictIds(p);
            const conflictOpen = Boolean(expandedConflicts[p.id]);
            const busy = busyId === p.id;
            const spaceLabel = spaceNameById.get(p.spaceId) ?? p.spaceId;
            const clientLabel = clientNameById.get(p.clientId) ?? p.clientId;
            return (
              <div key={p.id} className="py-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-base font-medium text-ink">
                      <span>{p.title}</span>
                      <span className="rounded-badge bg-accent-tint px-1.5 py-0.5 text-micro font-normal text-accent-ink">{spaceLabel}</span>
                      <span className="rounded-badge bg-inset px-1.5 py-0.5 text-micro font-normal text-ink-3">来自 {clientLabel}</span>
                      {conflicts.length > 0 && (
                        <button
                          type="button"
                          aria-expanded={conflictOpen}
                          onClick={() => setExpandedConflicts((cur) => ({ ...cur, [p.id]: !cur[p.id] }))}
                          className="inline-flex items-center gap-1 rounded-badge bg-amber-tint px-1.5 py-0.5 text-micro font-normal text-amber hover:opacity-90"
                        >
                          <WarningCircle size={11.5} />
                          <span>与现有 {conflicts.length} 条记忆可能冲突</span>
                        </button>
                      )}
                    </div>
                    <p className="mt-1.5 text-ui text-ink-2">{p.content}</p>
                    <div className="mt-2 rounded-r-control border-l-2 border-line-strong bg-canvas px-2.5 py-1.5 text-meta text-ink-3">
                      <span className="text-ink-4">证据摘录：</span>
                      <span>{p.evidenceQuote}</span>
                    </div>
                    {conflicts.length > 0 && conflictOpen && (
                      <div className="mt-2 rounded-r-control border-l-2 border-amber bg-amber-tint px-2.5 py-1.5 text-meta text-ink">
                        可能冲突记忆标识：<span className="font-mono">{conflicts.join(", ")}</span>
                      </div>
                    )}
                    <div className="mt-1.5 text-micro text-ink-4">{formatProposalTime(p.createdAtMs)}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button variant="primary" size="xs" disabled={!daemonReady || busy} onClick={() => void handleResolve(p, "approve")}>批准入库</Button>
                    <Button variant="secondary" size="xs" disabled={!daemonReady || busy} onClick={() => void handleResolve(p, "reject")}>拒绝</Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showResolved && resolved.length > 0 && (
        <div className="mt-2 divide-y divide-line-soft border-t border-line-soft pt-2">
          {resolved.map((p) => (
            <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-meta">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5 text-ink-2">
                  <span className="truncate">{p.title}</span>
                  <span className={cn("rounded-badge px-1.5 py-0.5 text-micro", p.status === "approved" ? "bg-green-tint text-green" : "bg-red-tint text-red")}>
                    {p.status === "approved" ? "已批准入库" : "已拒绝"}
                  </span>
                </div>
                <div className="mt-0.5 text-micro text-ink-4">
                  {clientNameById.get(p.clientId) ?? p.clientId} → {spaceNameById.get(p.spaceId) ?? p.spaceId} · {formatProposalTime(p.resolvedAtMs ?? p.createdAtMs)}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
