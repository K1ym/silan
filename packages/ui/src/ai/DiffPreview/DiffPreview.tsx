import { Check, RotateCcw, Undo2 } from "lucide-react";
import { useState } from "react";
import { SegmentedControl } from "../../components/index.ts";
import { cn } from "../../lib/utils.ts";

export type DiffHunkDecision = "pending" | "accepted" | "kept";

export interface DiffHunk {
  readonly id: string;
  readonly heading?: string;
  readonly beforeLines: readonly string[];
  readonly afterLines: readonly string[];
  readonly status?: DiffHunkDecision;
}

export interface DiffPreviewProps {
  title?: string;
  metaLabel?: string;
  hunks: readonly DiffHunk[];
  defaultView?: "inline" | "split";
  onDecision?: (hunkId: string, decision: "accepted" | "kept") => void;
  className?: string;
}

export function DiffPreview({
  title = "修订对比与冲突合并",
  metaLabel,
  hunks,
  defaultView = "inline",
  onDecision,
  className,
}: DiffPreviewProps) {
  const [viewMode, setViewMode] = useState<"inline" | "split">(defaultView);
  const [decisions, setDecisions] = useState<Record<string, DiffHunkDecision>>(() => {
    const initial: Record<string, DiffHunkDecision> = {};
    for (const h of hunks) initial[h.id] = h.status ?? "pending";
    return initial;
  });

  const addedCount = hunks.reduce((sum, h) => sum + h.afterLines.length, 0);
  const removedCount = hunks.reduce((sum, h) => sum + h.beforeLines.length, 0);
  const pendingHunks = hunks.filter((h) => (decisions[h.id] ?? h.status ?? "pending") === "pending");

  const decide = (id: string, next: DiffHunkDecision) => {
    setDecisions((prev) => ({ ...prev, [id]: next }));
    if (next === "accepted" || next === "kept") onDecision?.(id, next);
  };

  const acceptAllPending = () => {
    setDecisions((prev) => {
      const next = { ...prev };
      for (const h of pendingHunks) next[h.id] = "accepted";
      return next;
    });
    for (const h of pendingHunks) onDecision?.(h.id, "accepted");
  };

  return (
    <div
      data-slot="diff-preview"
      className={cn(
        "flex flex-col overflow-hidden rounded-[14px] border border-border/80 bg-card text-card-foreground shadow-card",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 bg-card-footer px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="truncate text-[13.5px] font-semibold text-foreground">{title}</span>
          {metaLabel ? (
            <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
              {metaLabel}
            </span>
          ) : (
            <span className="inline-flex shrink-0 items-center gap-1 font-mono text-xs tabular-nums">
              <span className="silan-diff-add-gutter font-medium">+{addedCount}</span>
              <span className="text-muted-foreground/55">/</span>
              <span className="silan-diff-del-gutter font-medium">−{removedCount}</span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {hunks.length > 1 && pendingHunks.length > 0 ? (
            <button
              type="button"
              onClick={acceptAllPending}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] bg-keycap-primary px-2.5 text-xs font-medium text-primary-foreground shadow-keycap-primary transition-opacity hover:opacity-92"
            >
              <Check className="size-3" aria-hidden="true" />
              <span>全部采纳</span>
            </button>
          ) : null}
          <SegmentedControl
            size="sm"
            aria-label="对比视图切换"
            value={viewMode}
            onValueChange={(v) => setViewMode(v === "split" ? "split" : "inline")}
          >
            <SegmentedControl.Item value="inline">行内</SegmentedControl.Item>
            <SegmentedControl.Item value="split">双栏</SegmentedControl.Item>
          </SegmentedControl>
        </div>
      </div>

      <div className="flex flex-col divide-y divide-border/70">
        {hunks.map((hunk) => {
          const state = decisions[hunk.id] ?? hunk.status ?? "pending";
          return (
            <div key={hunk.id} data-hunk-state={state} className="flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-surface-subtle/50 px-4 py-2">
                <span className="text-xs font-medium text-muted-foreground">
                  {hunk.heading ?? "段落变更"}
                </span>
                <div className="flex items-center gap-1.5">
                  {state === "pending" ? (
                    <>
                      <button
                        type="button"
                        onClick={() => decide(hunk.id, "kept")}
                        className="inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-[6px] border border-border/80 bg-card px-2 text-xs text-muted-foreground shadow-xs transition-colors hover:bg-accent hover:text-foreground"
                      >
                        <Undo2 className="size-3" aria-hidden="true" />
                        <span>保留原稿</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => decide(hunk.id, "accepted")}
                        className="silan-diff-add inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-[6px] border border-border/75 px-2 text-xs font-medium shadow-xs transition-opacity hover:opacity-85"
                      >
                        <Check className="silan-diff-add-gutter size-3" aria-hidden="true" />
                        <span>采纳修改</span>
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="text-xs font-medium text-muted-foreground">
                        {state === "accepted" ? "已采纳修改" : "已保留原稿"}
                      </span>
                      <button
                        type="button"
                        onClick={() => decide(hunk.id, "pending")}
                        className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[5px] px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      >
                        <RotateCcw className="size-3" aria-hidden="true" />
                        <span>重选</span>
                      </button>
                    </>
                  )}
                </div>
              </div>

              {viewMode === "inline" ? (
                <div className="flex flex-col py-1.5 text-[13px] leading-[1.65]">
                  {hunk.beforeLines.map((line, i) => (
                    <div
                      key={`del-${i}`}
                      className={cn(
                        "silan-diff-del flex gap-2.5 px-4 py-0.5",
                        state === "accepted" && "opacity-45 line-through",
                      )}
                    >
                      <span className="silan-diff-del-gutter w-3 shrink-0 select-none font-mono text-xs">
                        −
                      </span>
                      <span className="min-w-0 flex-1">{line}</span>
                    </div>
                  ))}
                  {hunk.afterLines.map((line, i) => (
                    <div
                      key={`add-${i}`}
                      className={cn(
                        "silan-diff-add flex gap-2.5 px-4 py-0.5",
                        state === "kept" && "opacity-45 line-through",
                      )}
                    >
                      <span className="silan-diff-add-gutter w-3 shrink-0 select-none font-mono text-xs">
                        +
                      </span>
                      <span className="min-w-0 flex-1">{line}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-1 divide-y divide-border/60 sm:grid-cols-2 sm:divide-x sm:divide-y-0 text-[13px] leading-[1.65]">
                  <div className={cn("flex flex-col py-1.5", state === "accepted" && "opacity-50")}>
                    <div className="px-3.5 pb-1 text-[11px] font-medium text-muted-foreground">
                      原稿内容
                    </div>
                    {hunk.beforeLines.map((line, i) => (
                      <div key={`l-${i}`} className="silan-diff-del flex gap-2 px-3.5 py-0.5">
                        <span className="silan-diff-del-gutter w-3 shrink-0 select-none font-mono text-xs">
                          −
                        </span>
                        <span className="min-w-0 flex-1">{line}</span>
                      </div>
                    ))}
                  </div>
                  <div className={cn("flex flex-col py-1.5", state === "kept" && "opacity-50")}>
                    <div className="px-3.5 pb-1 text-[11px] font-medium text-muted-foreground">
                      建议修订
                    </div>
                    {hunk.afterLines.map((line, i) => (
                      <div key={`r-${i}`} className="silan-diff-add flex gap-2 px-3.5 py-0.5">
                        <span className="silan-diff-add-gutter w-3 shrink-0 select-none font-mono text-xs">
                          +
                        </span>
                        <span className="min-w-0 flex-1">{line}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
