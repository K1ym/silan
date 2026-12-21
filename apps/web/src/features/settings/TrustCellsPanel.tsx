import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CaretDown, CaretRight } from "@/ui/icons";
import {
  freezeTrustCell, listTrustCellEvents, resetTrustCell, revokeTrustCell,
} from "@/api/governanceApi";
import { TrustCellEnvelopeControl } from "@/features/settings/TrustCellEnvelopeControl";
import { useTrustCellsQuery } from "@/hooks/useV04DomainQueries";
import { queryKeys } from "@/lib/queryKeys";
import type { CapabilityCell, CapabilityCellEvent, TrustCellEventKind } from "@/lib/v04Contracts";
import type { SpaceItem } from "@/types/domain";
import { Button } from "@/ui/Button";
import { cn } from "@/lib/cn";

function describeCellState(cell: CapabilityCell): { label: string; tone: string } {
  if (cell.state === "amortized") return { label: "生效中", tone: "bg-accent-tint text-accent-ink" };
  if (cell.state === "frozen_by_user") return { label: "已冻结", tone: "bg-amber-tint text-amber" };
  if (cell.state === "revoked") return { label: "已撤销", tone: "bg-inset text-ink-4" };
  return { label: `学习中 ${cell.consecutiveConfirmations}/${cell.requiredConfirmations}`, tone: "bg-inset text-ink-3" };
}

function describeActionClass(actionClass: string): string {
  const low = actionClass.toLowerCase();
  if (low.includes("file") && low.includes("write")) return "本地文件修改";
  if (low.includes("file") && low.includes("read")) return "本地文件读取";
  if (low.includes("email") || low.includes("mail")) return "邮件自动整理";
  if (low.includes("calendar")) return "日历读取与同步";
  if (low.includes("note")) return "动态笔记修订";
  return actionClass;
}

function describeEventKind(kind: TrustCellEventKind): string {
  const map: Record<TrustCellEventKind, string> = {
    human_confirm: "人工确认通过",
    human_reject: "人工拒绝操作",
    human_undo: "人工回退变更",
    auto_exec: "自动规则执行",
    drift_revoked: "因环境变动失效",
    epoch_revoked: "因权限更新失效",
    mandate_flip_revoked: "因授权变更失效",
    ttl_expired: "到达有效期自动过期",
    user_freeze: "已手动冻结",
    user_unfreeze: "已恢复生效",
  };
  return map[kind] ?? kind;
}

function formatEventTime(ts: number): string {
  try { return new Date(ts).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }); }
  catch { return ""; }
}

export function reconcileTrustCellSpaceId(selectedSpaceId: string | null, activeSpaces: readonly Pick<SpaceItem, "id">[], defaultSpaceId: string | null): string | null {
  return !selectedSpaceId || !activeSpaces.some((s) => s.id === selectedSpaceId) ? defaultSpaceId : selectedSpaceId;
}

/**
 * Trust Amortization panel (`生效授权（自动处理规则）`) inside Privacy tab.
 * Lazily fetches space capability cells only while mounted.
 */
export function TrustCellsPanel({
  daemonReady,
  spaces,
  activeSpaceId,
  onNotify,
}: {
  daemonReady: boolean;
  spaces: SpaceItem[];
  activeSpaceId?: string | null;
  onNotify: (msg: string) => void;
}) {
  const activeSpaces = spaces.filter((s) => s.lifecycleState !== "archived");
  const defaultSpaceId = activeSpaceId && activeSpaces.some((s) => s.id === activeSpaceId)
    ? activeSpaceId
    : (activeSpaces[0]?.id ?? null);
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(defaultSpaceId);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [eventsByCell, setEventsByCell] = useState<Record<string, { loading: boolean; events: CapabilityCellEvent[]; error?: string }>>({});

  const selectedIsActive = Boolean(selectedSpaceId && activeSpaces.some((s) => s.id === selectedSpaceId));
  const effectiveSpaceId = reconcileTrustCellSpaceId(selectedSpaceId, activeSpaces, defaultSpaceId);

  useEffect(() => {
    if ((!selectedSpaceId || !selectedIsActive) && selectedSpaceId !== defaultSpaceId) {
      setSelectedSpaceId(defaultSpaceId);
      setExpandedId(null);
    }
  }, [defaultSpaceId, selectedIsActive, selectedSpaceId]);

  const queryClient = useQueryClient();
  const cellsQuery = useTrustCellsQuery(effectiveSpaceId, { enabled: daemonReady && Boolean(effectiveSpaceId) });

  const invalidate = async () => {
    if (effectiveSpaceId) await queryClient.invalidateQueries({ queryKey: queryKeys.trustCells(effectiveSpaceId) });
  };

  const runAction = async (cell: CapabilityCell, kind: "freeze" | "reset" | "revoke") => {
    if (!daemonReady || busyId) return;
    setBusyId(cell.id);
    try {
      if (kind === "freeze") {
        const unfreeze = cell.state === "frozen_by_user";
        await freezeTrustCell(cell.id, { unfreeze });
        onNotify(unfreeze ? "已恢复该自动处理规则" : "已冻结该自动处理规则");
      } else if (kind === "reset") {
        await resetTrustCell(cell.id);
        onNotify("已重置学习进度，后续操作将重新请求你的确认");
      } else {
        await revokeTrustCell(cell.id, { reason: "用户主动撤销自动授权" });
        onNotify("已撤销该自动处理规则");
      }
      await invalidate();
    } catch (err) {
      onNotify(`规则更新失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setBusyId(null); }
  };

  const toggleEvents = async (cellId: string) => {
    if (expandedId === cellId) { setExpandedId(null); return; }
    setExpandedId(cellId);
    if (!daemonReady) return;
    setEventsByCell((cur) => ({ ...cur, [cellId]: { loading: true, events: cur[cellId]?.events ?? [] } }));
    try {
      const res = await listTrustCellEvents(cellId, { limit: 12 });
      setEventsByCell((cur) => ({ ...cur, [cellId]: { loading: false, events: res.events ?? [] } }));
    } catch (err) {
      setEventsByCell((cur) => ({ ...cur, [cellId]: { loading: false, events: [], error: err instanceof Error ? err.message : "无法读取运行记录" } }));
    }
  };

  const cells = cellsQuery.data ?? [];

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 pb-1.5 text-meta font-medium text-ink-4">
        <span>生效授权（自动处理规则）</span>
        {activeSpaces.length > 1 && (
          <select
            aria-label="筛选规则所属空间"
            value={effectiveSpaceId ?? ""}
            onChange={(e) => { setSelectedSpaceId(e.target.value || null); setExpandedId(null); }}
            className="h-7 max-w-[160px] rounded-control border border-line bg-surface px-2 text-meta font-normal text-ink outline-none focus:border-accent"
          >
            {activeSpaces.map((sp) => <option key={sp.id} value={sp.id}>{sp.name}</option>)}
          </select>
        )}
      </div>

      {!effectiveSpaceId ? (
        <div className="py-3 text-meta text-ink-3">创建空间后，日常重复确认的低风险操作可在此管理自动授权规则。</div>
      ) : cellsQuery.isLoading ? (
        <div className="py-3 text-meta text-ink-3">正在读取自动处理规则…</div>
      ) : cells.length === 0 ? (
        <div className="py-3 text-meta text-ink-3">当前空间尚无生效中的自动处理规则，所有敏感操作都会先请你确认。</div>
      ) : (
        <div className="divide-y divide-line-soft">
          {cells.map((cell) => {
            const st = describeCellState(cell);
            const busy = busyId === cell.id;
            const openLog = expandedId === cell.id;
            const evState = eventsByCell[cell.id];
            const isFrozen = cell.state === "frozen_by_user";
            const isRevoked = cell.state === "revoked";
            return (
              <div key={cell.id} className="py-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-base text-ink">
                      <span>{describeActionClass(cell.actionClass)}</span>
                      <span className={cn("rounded-badge px-1.5 py-0.5 text-micro", st.tone)}>{st.label}</span>
                    </div>
                    <div className="mt-0.5 truncate text-meta text-ink-3">
                      作用范围：{cell.targetScope} · {cell.effectClass === "pure_read" ? "仅只读" : "可撤销修改"} · 每小时上限 {cell.envelope.maxOpsPerHour} 次
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1">
                    <button type="button" aria-expanded={openLog} onClick={() => void toggleEvents(cell.id)} className="inline-flex items-center gap-0.5 rounded-control px-2 py-1 text-meta text-ink-3 hover:bg-hover hover:text-ink">
                      {openLog ? <CaretDown size={11.5} /> : <CaretRight size={11.5} />}
                      <span>记录</span>
                    </button>
                    {!isRevoked && (
                      <>
                        <Button variant="secondary" size="xs" disabled={busy || !daemonReady} onClick={() => void runAction(cell, "freeze")}>{isFrozen ? "恢复" : "冻结"}</Button>
                        <Button variant="quiet" size="xs" disabled={busy || !daemonReady} onClick={() => void runAction(cell, "reset")}>重置学习</Button>
                        <Button variant="quiet" size="xs" disabled={busy || !daemonReady} onClick={() => void runAction(cell, "revoke")} className="text-red">撤销</Button>
                      </>
                    )}
                  </div>
                </div>
                {!isRevoked && (
                  <TrustCellEnvelopeControl
                    cellId={cell.id}
                    spaceId={cell.spaceId}
                    savedMaxFiles={cell.envelope.maxFilesPerAction}
                    daemonReady={daemonReady}
                    onNotify={onNotify}
                  />
                )}
                {openLog && (
                  <div className="mt-2.5 ml-2 border-l border-line-strong pl-3 text-meta">
                    {evState?.loading ? (
                      <div className="py-1 text-ink-3">正在读取运行记录…</div>
                    ) : evState?.error ? (
                      <div className="py-1 text-red">{evState.error}</div>
                    ) : (evState?.events ?? []).length === 0 ? (
                      <div className="py-1 text-ink-3">暂无执行记录。</div>
                    ) : (
                      <div className="divide-y divide-line-soft">
                        {evState.events.map((ev) => (
                          <div key={ev.id} className="flex items-center justify-between gap-2 py-1.5 text-micro">
                            <span className="text-ink-2">{describeEventKind(ev.eventKind)}</span>
                            <span className="font-mono text-ink-4">{formatEventTime(ev.createdAtMs)}</span>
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
    </div>
  );
}
