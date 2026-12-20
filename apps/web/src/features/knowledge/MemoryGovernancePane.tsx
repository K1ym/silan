import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { UpdateMemoryPayload } from "@/api/silanTypes";
import { MemoryRowItem } from "@/features/knowledge/MemoryRowItem";
import { resolveMemoryJumpTarget } from "@/hooks/storeDefaults";
import { Button } from "@/ui/Button";
import type { ActionOutcome, MemoryConflict, WhiteBoxMemory } from "@/types/domain";
import { cn } from "@/lib/cn";

type MemFilter = "active" | "conflicts" | "archived";

/**
 * 60fps Virtualized Memory Governance Pane (`@tanstack/react-virtual`):
 * Keeps DOM node count bounded for 500+ memories while preserving search,
 * scope filters (`__global__`, `__bot__`, Space), conflict resolution, edit, archive & forget.
 */
export function MemoryGovernancePane({
  memories,
  conflicts,
  memoriesError,
  highlightedJump = null,
  searchQuery,
  spaceFilter,
  onSetStatus,
  onUpdateMemory,
  onDeleteMemory,
  onResolveConflict,
  onNotify,
}: {
  memories: WhiteBoxMemory[];
  conflicts: MemoryConflict[];
  memoriesError?: string;
  highlightedJump?: { id: string; nonce: number } | null;
  searchQuery: string;
  spaceFilter: string | null;
  onSetStatus: (id: string, next: "active" | "archived") => Promise<ActionOutcome>;
  onUpdateMemory?: (id: string, patch: UpdateMemoryPayload) => Promise<ActionOutcome>;
  onDeleteMemory?: (id: string) => Promise<ActionOutcome>;
  onResolveConflict: (cf: MemoryConflict, action: "adopt" | "ignore") => Promise<ActionOutcome>;
  onNotify: (msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<MemFilter>("active");
  const scrollParentRef = useRef<HTMLDivElement>(null);
  const handledJumpNonceRef = useRef<number | null>(null);
  const pendingScrollIdRef = useRef<string | null>(null);

  const { activeList, archivedList } = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const active: WhiteBoxMemory[] = [];
    const archived: WhiteBoxMemory[] = [];
    for (const m of memories) {
      if (spaceFilter === "__global__") {
        if (m.group !== "global") continue;
      } else if (spaceFilter === "__bot__") {
        if (m.group !== "bot") continue;
      } else if (spaceFilter && m.spaceId !== spaceFilter) {
        continue;
      }
      if (
        q &&
        !m.title.toLowerCase().includes(q) &&
        !m.statement.toLowerCase().includes(q) &&
        !m.scopeLabel.toLowerCase().includes(q)
      ) {
        continue;
      }
      if (m.status === "archived") archived.push(m);
      else active.push(m);
    }
    return { activeList: active, archivedList: archived };
  }, [memories, searchQuery, spaceFilter]);

  const shownList = subTab === "active" ? activeList : archivedList;

  const virtualizer = useVirtualizer({
    count: subTab === "conflicts" ? 0 : shownList.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 116,
    overscan: 8,
    getItemKey: (idx) => shownList[idx]?.id ?? idx,
  });

  // B-5 / R2-B4: Consume each jump nonce strictly once and ONLY after parent filters are cleared.
  useEffect(() => {
    const resolved = resolveMemoryJumpTarget(
      memories,
      highlightedJump,
      handledJumpNonceRef.current,
      searchQuery,
      spaceFilter,
    );
    if (!resolved) return;
    handledJumpNonceRef.current = resolved.consumedNonce;
    pendingScrollIdRef.current = highlightedJump?.id ?? null;
    if (resolved.nextTab !== subTab) {
      setSubTab(resolved.nextTab);
    }
  }, [highlightedJump, memories, searchQuery, spaceFilter, subTab]);

  useEffect(() => {
    const targetId = pendingScrollIdRef.current;
    if (!targetId || subTab === "conflicts") return;
    const idx = shownList.findIndex((m) => m.id === targetId);
    if (idx >= 0) {
      pendingScrollIdRef.current = null;
      virtualizer.scrollToIndex(idx, { align: "center" });
    }
  }, [shownList, subTab, virtualizer]);

  const virtualItems = virtualizer.getVirtualItems();

  return (
    <div ref={scrollParentRef} className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[880px] px-5 py-6 md:px-8">
        {memoriesError && (
          <div className="mb-4 rounded-card border border-line-danger bg-red-tint px-4 py-3 text-ui text-ink">
            记忆列表读取失败（{memoriesError}），当前视图不完整，请刷新或检查宿主授权。
          </div>
        )}

        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 text-meta">
            {(
              [
                { id: "active", label: `活跃 ${activeList.length}` },
                { id: "conflicts", label: `冲突待裁决 ${conflicts.length}`, dot: conflicts.length > 0 },
                { id: "archived", label: `已归档 · 可唤醒 ${archivedList.length}` },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-full px-3 tabular-nums transition-colors",
                  subTab === t.id ? "bg-hover-2 font-medium text-ink" : "text-ink-3 hover:bg-hover hover:text-ink",
                )}
              >
                {"dot" in t && t.dot && <span className="size-1.5 rounded-full bg-amber" />}
                <span>{t.label}</span>
              </button>
            ))}
          </div>
          <span className="text-meta text-ink-3">
            L0/L1/L2 全层白盒记忆 · 协作者私有舱 / 协作者空间舱严格隔离 · 涉密彻底遗忘位于「设置 → 隐私与权限」
          </span>
        </div>

        {subTab === "conflicts" ? (
          conflicts.length === 0 ? (
            <div className="py-16 text-center text-ui text-ink-3">当前无待裁决记忆冲突</div>
          ) : (
            <div className="flex flex-col gap-3">
              {conflicts.map((cf) => (
                <div key={cf.id} className="mat-card rounded-card p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-ui font-medium text-ink">{cf.topic}</div>
                    {cf.reason && <span className="text-meta text-ink-3">{cf.reason}</span>}
                  </div>
                  <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2">
                    <div className="rounded-row bg-page p-3 text-meta shadow-hairline">
                      <div className="text-ink-3">条目 A · {cf.existing.space}</div>
                      <p className="mt-1 text-ink-2">{cf.existing.text}</p>
                    </div>
                    <div className="rounded-row bg-page p-3 text-meta shadow-hairline">
                      <div className="text-ink-3">条目 B · {cf.incoming.space}</div>
                      <p className="mt-1 text-ink">{cf.incoming.text}</p>
                    </div>
                  </div>
                  <div className="mt-3 flex justify-end gap-2">
                    <Button variant="ghost" size="sm" onClick={() => void onResolveConflict(cf, "ignore").then((r) => onNotify(r.message))}>
                      忽略
                    </Button>
                    <Button variant="primary" size="sm" onClick={() => void onResolveConflict(cf, "adopt").then((r) => onNotify(r.message))}>
                      标记已裁决
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : shownList.length === 0 ? (
          <div className="py-16 text-center text-ui text-ink-3">
            {subTab === "active" ? "当前范围内暂无活跃记忆" : "暂无已归档记忆"}
          </div>
        ) : (
          <div className="mat-card rounded-drawer px-4">
            <div style={{ height: `${virtualizer.getTotalSize()}px`, position: "relative", width: "100%" }}>
              {virtualItems.map((vRow) => {
                const m = shownList[vRow.index];
                if (!m) return null;
                return (
                  <div
                    key={vRow.key}
                    data-index={vRow.index}
                    ref={virtualizer.measureElement}
                    style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${vRow.start}px)` }}
                  >
                    <MemoryRowItem
                      memory={m}
                      highlighted={highlightedJump?.id === m.id}
                      onSetStatus={onSetStatus}
                      onUpdateMemory={onUpdateMemory}
                      onDeleteMemory={onDeleteMemory}
                      onNotify={onNotify}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
