import { useEffect, useMemo, useState } from "react";
import { Columns, GitDiff, Rows } from "../icons";
import { cn } from "../lib/cn";
import { computeLineDiff, parseUnifiedDiffLines } from "../lib/diffLines";
import type { SemanticDiffLine } from "../lib/types";

export type CodeDiffProps = {
  unifiedDiff?: string;
  before?: string;
  after?: string;
  mode?: "unified" | "split";
  title?: string;
  maxHeightClass?: string;
  className?: string;
};

type SplitCell = { num: number; kind: "add" | "del" | "ctx"; text: string };
type SplitRow = { hunk?: string; left?: SplitCell; right?: SplitCell };

function buildSplitRows(lines: readonly SemanticDiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let leftNum = 0, rightNum = 0, i = 0;

  while (i < lines.length) {
    const cur = lines[i]!;
    if (cur.kind === "hunk") { rows.push({ hunk: cur.text }); i += 1; continue; }
    if (cur.kind === "ctx") {
      leftNum += 1; rightNum += 1;
      rows.push({ left: { num: leftNum, kind: "ctx", text: cur.text }, right: { num: rightNum, kind: "ctx", text: cur.text } });
      i += 1; continue;
    }
    const dels: SplitCell[] = [];
    const adds: SplitCell[] = [];
    while (i < lines.length && lines[i]!.kind === "del") {
      leftNum += 1; dels.push({ num: leftNum, kind: "del", text: lines[i]!.text }); i += 1;
    }
    while (i < lines.length && lines[i]!.kind === "add") {
      rightNum += 1; adds.push({ num: rightNum, kind: "add", text: lines[i]!.text }); i += 1;
    }
    for (let j = 0; j < Math.max(dels.length, adds.length); j += 1) {
      rows.push({ left: dels[j], right: adds[j] });
    }
  }
  return rows;
}

/** Pure Porcelain unified / split diff viewer built on `diffLines` helpers. */
export function CodeDiff({
  unifiedDiff, before, after, mode = "unified", title, maxHeightClass = "max-h-72", className,
}: CodeDiffProps) {
  const [viewMode, setViewMode] = useState<"unified" | "split">(mode);
  useEffect(() => { setViewMode(mode); }, [mode]);

  const lines = useMemo<SemanticDiffLine[]>(() => {
    if (unifiedDiff !== undefined) return parseUnifiedDiffLines(unifiedDiff);
    if (before !== undefined || after !== undefined) return computeLineDiff(before ?? "", after ?? "");
    return [];
  }, [unifiedDiff, before, after]);

  const stats = useMemo(() => {
    let added = 0, removed = 0;
    for (const line of lines) {
      if (line.kind === "add") added += 1;
      else if (line.kind === "del") removed += 1;
    }
    return { added, removed };
  }, [lines]);

  const splitRows = useMemo(() => (viewMode === "split" ? buildSplitRows(lines) : []), [lines, viewMode]);

  return (
    <section aria-label={title ?? "内容差异对比"} className={cn("overflow-hidden rounded-card border border-line bg-surface", className)}>
      <div className="flex h-9 items-center justify-between gap-2 border-b border-line-soft bg-canvas px-3 text-micro text-ink-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <GitDiff size={13} className="shrink-0 text-ink-3" />
          <span className="truncate text-meta text-ink">{title ?? "内容差异"}</span>
          <span className="shrink-0 font-mono font-normal text-micro text-green tabular-nums">+{stats.added}</span>
          <span className="shrink-0 font-mono font-normal text-micro text-red tabular-nums">-{stats.removed}</span>
        </div>
        <button
          type="button"
          onClick={() => setViewMode((v) => (v === "unified" ? "split" : "unified"))}
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-control px-2 text-micro text-ink-2 transition-colors duration-fast hover:bg-hover hover:text-ink"
        >
          {viewMode === "unified" ? <Columns size={12} /> : <Rows size={12} />}
          <span>{viewMode === "unified" ? "双栏对照" : "单栏视图"}</span>
        </button>
      </div>

      <div className={cn("overflow-auto bg-canvas font-mono font-normal text-micro leading-relaxed", maxHeightClass)}>
        {lines.length === 0 ? (
          <div className="px-3 py-4 text-center font-sans text-meta text-ink-3">暂无内容差异</div>
        ) : viewMode === "unified" ? (
          lines.map((line, idx) => (
            <div
              key={idx}
              className={cn(
                "flex gap-2 whitespace-pre-wrap break-all px-3 py-0.5",
                line.kind === "add" && "bg-green-tint text-green",
                line.kind === "del" && "bg-red-tint text-red",
                line.kind === "hunk" && "bg-inset text-ink-3",
                line.kind === "ctx" && "text-ink-2",
              )}
            >
              <span className="w-3 shrink-0 select-none text-center opacity-75">
                {line.kind === "add" ? "+" : line.kind === "del" ? "-" : line.kind === "hunk" ? "@" : " "}
              </span>
              <span className="min-w-0 flex-1">{line.text}</span>
            </div>
          ))
        ) : (
          <div className="min-w-0">
            {splitRows.map((row, idx) =>
              row.hunk !== undefined ? (
                <div key={idx} className="border-y border-line-soft bg-inset px-3 py-0.5 text-ink-3">{row.hunk}</div>
              ) : (
                <div key={idx} className="grid grid-cols-1 sm:grid-cols-2">
                  <div className={cn("flex gap-2 border-b border-line-soft px-2.5 py-0.5 whitespace-pre-wrap break-all sm:border-r sm:border-b-0", row.left?.kind === "del" ? "bg-red-tint text-red" : "text-ink-2")}>
                    <span className="w-6 shrink-0 select-none text-right text-ink-4 tabular-nums">{row.left ? row.left.num : ""}</span>
                    <span className="min-w-0 flex-1">{row.left?.text ?? ""}</span>
                  </div>
                  <div className={cn("flex gap-2 px-2.5 py-0.5 whitespace-pre-wrap break-all", row.right?.kind === "add" ? "bg-green-tint text-green" : "text-ink-2")}>
                    <span className="w-6 shrink-0 select-none text-right text-ink-4 tabular-nums">{row.right ? row.right.num : ""}</span>
                    <span className="min-w-0 flex-1">{row.right?.text ?? ""}</span>
                  </div>
                </div>
              ),
            )}
          </div>
        )}
      </div>
    </section>
  );
}
