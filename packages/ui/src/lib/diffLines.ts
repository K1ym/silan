import { diffLines } from "diff";
import type { SemanticDiffLine } from "./types.ts";

export function formatStepDuration(durationMs?: number): string | null {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) return null;
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
  return `${(durationMs / 1000).toFixed(1)}s`;
}

export function parseUnifiedDiffLines(diff: string): SemanticDiffLine[] {
  if (!diff.trim()) return [];
  return diff.split("\n").map((line) => {
    if (line.startsWith("@@")) return { kind: "hunk", text: line };
    if (line.startsWith("+") && !line.startsWith("+++")) return { kind: "add", text: line.slice(1) };
    if (line.startsWith("-") && !line.startsWith("---")) return { kind: "del", text: line.slice(1) };
    return { kind: "ctx", text: line.startsWith(" ") ? line.slice(1) : line };
  });
}

export function computeLineDiff(before: string, after: string): SemanticDiffLine[] {
  if (!before && !after) return [];
  const changes = diffLines(before, after, { ignoreNewlineAtEof: true, stripTrailingCr: true });
  const out: SemanticDiffLine[] = [];
  for (const part of changes) {
    if (!part.value) continue;
    const kind: SemanticDiffLine["kind"] = part.added ? "add" : part.removed ? "del" : "ctx";
    const trimmed = part.value.endsWith("\n") ? part.value.slice(0, -1) : part.value;
    for (const line of trimmed.split("\n")) {
      out.push({ kind, text: line });
    }
  }
  return out;
}
