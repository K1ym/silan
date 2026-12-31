import { useMemo } from "react";
import { diffLines, diffWordsWithSpace } from "diff";
import { cn } from "../../lib/cn.ts";
import { Icon } from "../Icon/Icon.tsx";

export type DiffViewMode = "unified" | "split";
export type DiffViewGranularity = "line" | "word";

export interface DiffViewProps {
  readonly before?: string;
  readonly after?: string;
  readonly beforeLabel?: string;
  readonly afterLabel?: string;
  readonly unifiedDiff?: string;
  readonly title?: string;
  readonly mode?: DiffViewMode;
  readonly granularity?: DiffViewGranularity;
  readonly className?: string;
}

interface DiffRow {
  readonly kind: "context" | "added" | "removed" | "hunk";
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly text: string;
}

interface SplitRow {
  readonly left: DiffRow | null;
  readonly right: DiffRow | null;
}

function splitLinesPreservingContent(value: string): string[] {
  if (value.length === 0) return [];
  const normalized = value.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

function ensureTrailingNewline(value: string): string {
  const normalized = value.replace(/\r\n/g, "\n");
  return normalized.length > 0 && !normalized.endsWith("\n")
    ? `${normalized}\n`
    : normalized;
}

function buildRowsFromTexts(before: string, after: string): DiffRow[] {
  const changes = diffLines(
    ensureTrailingNewline(before),
    ensureTrailingNewline(after),
  );
  const rows: DiffRow[] = [];
  let oldNum = 1;
  let newNum = 1;

  for (const part of changes) {
    const lines = splitLinesPreservingContent(part.value);
    for (const text of lines) {
      if (part.added) {
        rows.push({ kind: "added", oldLine: null, newLine: newNum++, text });
      } else if (part.removed) {
        rows.push({ kind: "removed", oldLine: oldNum++, newLine: null, text });
      } else {
        rows.push({ kind: "context", oldLine: oldNum++, newLine: newNum++, text });
      }
    }
  }
  return rows;
}

const HUNK_HEADER_RX = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/;

function parseUnifiedDiffText(unifiedDiff: string): DiffRow[] {
  const rawLines = unifiedDiff.replace(/\r\n/g, "\n").split("\n");
  const rows: DiffRow[] = [];
  let oldNum = 1;
  let newNum = 1;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]!;
    if (i === rawLines.length - 1 && line === "") continue;
    if (
      line.startsWith("diff --git ") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("\\ No newline")
    ) {
      continue;
    }

    const hunkMatch = HUNK_HEADER_RX.exec(line);
    if (hunkMatch) {
      oldNum = Number(hunkMatch[1]);
      newNum = Number(hunkMatch[2]);
      rows.push({ kind: "hunk", oldLine: null, newLine: null, text: line });
      continue;
    }

    if (line.startsWith("+")) {
      rows.push({ kind: "added", oldLine: null, newLine: newNum++, text: line.slice(1) });
    } else if (line.startsWith("-")) {
      rows.push({ kind: "removed", oldLine: oldNum++, newLine: null, text: line.slice(1) });
    } else if (line.startsWith(" ")) {
      rows.push({ kind: "context", oldLine: oldNum++, newLine: newNum++, text: line.slice(1) });
    } else {
      rows.push({ kind: "context", oldLine: oldNum++, newLine: newNum++, text: line });
    }
  }

  return rows;
}

function buildSplitRows(rows: readonly DiffRow[]): SplitRow[] {
  const out: SplitRow[] = [];
  let i = 0;

  while (i < rows.length) {
    const cur = rows[i]!;
    if (cur.kind === "hunk") {
      out.push({ left: cur, right: null });
      i++;
      continue;
    }
    if (cur.kind === "context") {
      out.push({ left: cur, right: cur });
      i++;
      continue;
    }

    const removed: DiffRow[] = [];
    const added: DiffRow[] = [];
    while (i < rows.length && rows[i]!.kind === "removed") {
      removed.push(rows[i]!);
      i++;
    }
    while (i < rows.length && rows[i]!.kind === "added") {
      added.push(rows[i]!);
      i++;
    }

    const count = Math.max(removed.length, added.length);
    for (let k = 0; k < count; k++) {
      out.push({ left: removed[k] ?? null, right: added[k] ?? null });
    }
  }

  return out;
}

function renderInlineWordDiff(beforeText: string, afterText: string) {
  const parts = diffWordsWithSpace(beforeText, afterText);
  return (
    <div className="px-3 py-2.5 font-mono text-micro leading-relaxed whitespace-pre-wrap break-words text-ink">
      {parts.map((part, idx) =>
        part.added ? (
          <ins
            key={idx}
            className="no-underline bg-success-surface text-success rounded-xs px-0.5 font-medium"
          >
            {part.value}
          </ins>
        ) : part.removed ? (
          <del
            key={idx}
            className="bg-danger-surface text-danger rounded-xs px-0.5 line-through"
          >
            {part.value}
          </del>
        ) : (
          <span key={idx}>{part.value}</span>
        ),
      )}
    </div>
  );
}

export function DiffView({
  before,
  after,
  beforeLabel,
  afterLabel,
  unifiedDiff,
  title,
  mode = "unified",
  granularity = "line",
  className,
}: DiffViewProps) {
  const rows = useMemo<DiffRow[]>(() => {
    if (typeof unifiedDiff === "string") {
      return parseUnifiedDiffText(unifiedDiff);
    }
    return buildRowsFromTexts(before ?? "", after ?? "");
  }, [unifiedDiff, before, after]);

  const splitRows = useMemo(
    () => (mode === "split" ? buildSplitRows(rows) : []),
    [mode, rows],
  );

  const stats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const r of rows) {
      if (r.kind === "added") added++;
      else if (r.kind === "removed") removed++;
    }
    return { added, removed };
  }, [rows]);

  const headerTitle =
    title ??
    (beforeLabel || afterLabel
      ? `${beforeLabel ?? "原版本"} → ${afterLabel ?? "新版本"}`
      : undefined);

  const useWordStream =
    granularity === "word" &&
    typeof unifiedDiff !== "string" &&
    mode === "unified";

  return (
    <div
      className={cn(
        "rounded-control border border-hairline bg-surface overflow-hidden",
        className,
      )}
    >
      {headerTitle || stats.added > 0 || stats.removed > 0 ? (
        <div className="px-3 py-2 bg-recessed border-b border-hairline flex items-center justify-between gap-2 text-micro">
          <div className="flex items-center gap-1.5 min-w-0 text-ink-secondary font-medium">
            <Icon name="gitCompare" size="sm" className="shrink-0 text-ink-muted" />
            <span className="truncate font-mono">{headerTitle ?? "变更对比"}</span>
          </div>
          <div className="flex items-center gap-2 font-mono tabular-nums shrink-0">
            <span className="text-success font-medium">+{stats.added}</span>
            <span className="text-danger font-medium">-{stats.removed}</span>
          </div>
        </div>
      ) : null}

      {useWordStream ? (
        renderInlineWordDiff(before ?? "", after ?? "")
      ) : rows.length === 0 ? (
        <div className="px-3 py-4 text-center text-micro text-ink-muted">
          暂无内容差异
        </div>
      ) : mode === "split" ? (
        <div className="overflow-x-auto font-mono text-micro leading-5">
          <div className="min-w-[480px] divide-y divide-hairline">
            {splitRows.map((pair, idx) => {
              if (pair.left?.kind === "hunk") {
                return (
                  <div
                    key={idx}
                    className="px-3 py-1 bg-recessed text-ink-muted select-none"
                  >
                    {pair.left.text}
                  </div>
                );
              }
              return (
                <div key={idx} className="grid grid-cols-2 divide-x divide-hairline">
                  <div
                    className={cn(
                      "flex min-w-0",
                      pair.left?.kind === "removed" && "bg-danger-surface",
                      !pair.left && "bg-recessed",
                    )}
                  >
                    <span className="w-9 shrink-0 px-2 py-0.5 text-right text-ink-muted select-none tabular-nums">
                      {pair.left?.oldLine ?? ""}
                    </span>
                    <span
                      className={cn(
                        "w-4 shrink-0 py-0.5 text-center select-none font-medium",
                        pair.left?.kind === "removed" ? "text-danger" : "text-ink-muted",
                      )}
                    >
                      {pair.left?.kind === "removed" ? "-" : " "}
                    </span>
                    <span className="flex-1 min-w-0 pr-2 py-0.5 whitespace-pre-wrap break-all text-ink">
                      {pair.left?.text ?? ""}
                    </span>
                  </div>
                  <div
                    className={cn(
                      "flex min-w-0",
                      pair.right?.kind === "added" && "bg-success-surface",
                      !pair.right && "bg-recessed",
                    )}
                  >
                    <span className="w-9 shrink-0 px-2 py-0.5 text-right text-ink-muted select-none tabular-nums">
                      {pair.right?.newLine ?? ""}
                    </span>
                    <span
                      className={cn(
                        "w-4 shrink-0 py-0.5 text-center select-none font-medium",
                        pair.right?.kind === "added" ? "text-success" : "text-ink-muted",
                      )}
                    >
                      {pair.right?.kind === "added" ? "+" : " "}
                    </span>
                    <span className="flex-1 min-w-0 pr-2 py-0.5 whitespace-pre-wrap break-all text-ink">
                      {pair.right?.text ?? ""}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="overflow-x-auto font-mono text-micro leading-5">
          {rows.map((row, idx) =>
            row.kind === "hunk" ? (
              <div
                key={idx}
                className="px-3 py-1 bg-recessed text-ink-muted border-y border-hairline select-none"
              >
                {row.text}
              </div>
            ) : (
              <div
                key={idx}
                className={cn(
                  "flex min-w-0",
                  row.kind === "added" && "bg-success-surface",
                  row.kind === "removed" && "bg-danger-surface",
                )}
              >
                <span className="w-9 shrink-0 px-1.5 py-0.5 text-right text-ink-muted select-none tabular-nums">
                  {row.oldLine ?? ""}
                </span>
                <span className="w-9 shrink-0 px-1.5 py-0.5 text-right text-ink-muted select-none tabular-nums">
                  {row.newLine ?? ""}
                </span>
                <span
                  className={cn(
                    "w-5 shrink-0 py-0.5 text-center select-none font-medium",
                    row.kind === "added"
                      ? "text-success"
                      : row.kind === "removed"
                        ? "text-danger"
                        : "text-ink-muted",
                  )}
                >
                  {row.kind === "added" ? "+" : row.kind === "removed" ? "-" : " "}
                </span>
                <span className="flex-1 min-w-0 pr-3 py-0.5 whitespace-pre-wrap break-all text-ink">
                  {row.text}
                </span>
              </div>
            ),
          )}
        </div>
      )}
    </div>
  );
}
