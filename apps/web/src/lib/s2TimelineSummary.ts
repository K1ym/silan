/** Pure formatters for v0.5 S2 execution timeline, harnesses, statuses, diffs & batch undo receipts. */

import { S2_TOOL_NAMES, type S2BatchUndoOutcome, type S2ExecutionTrace } from "./v05Contracts.ts";

const S2_TOOL_SET: ReadonlySet<string> = new Set(S2_TOOL_NAMES);
const READ_TOOLS = new Set(["doc_catalog", "doc_read_window", "doc_search", "recall_evidence"]);
const WRITE_TOOLS = new Set(["note_patch_blocks", "files_patch_batch"]);
const HARNESS_LABELS: Record<string, string> = {
  s2: "S2", codex: "Codex", claude: "Claude", pi: "Pi",
  antigravity: "Antigravity", acp: "ACP", browser: "浏览器", model: "内置引擎", builtin: "内置引擎",
};
const S2_TOOL_LABELS: Record<string, string> = {
  doc_catalog: "浏览资料目录", doc_read_window: "分段读取资料", doc_search: "检索资料片段",
  recall_evidence: "调取记忆证据", sandbox_compute: "沙箱确定性复算", note_patch_blocks: "修订动态笔记",
  files_patch_batch: "批量共改对象", verify_recipe: "执行验收核对", request_confirmation: "请求人工确认",
};

export function isS2ToolName(name: string): boolean { return S2_TOOL_SET.has(name); }
export function formatS2ToolLabel(toolName: string): string { return S2_TOOL_LABELS[toolName] ?? "辅助步骤"; }

export function formatHarnessLabel(harness?: string | null): string {
  const key = (harness ?? "").trim().toLowerCase();
  return key ? (HARNESS_LABELS[key] ?? harness!.trim()) : "内置引擎";
}

export function summarizeS2Trace(trace?: S2ExecutionTrace | null, liveTools?: readonly { name: string }[]): string {
  const names = trace?.toolCalls?.length ? trace.toolCalls.map((c) => c.toolName) : (liveTools ?? []).map((t) => t.name);
  if (names.length === 0) return trace && trace.stepsExecuted > 0 ? `已执行 ${trace.stepsExecuted} 项步骤` : "正在准备执行轨迹";
  let reads = 0, computes = 0, writes = 0, verifies = 0;
  for (const n of names) {
    if (READ_TOOLS.has(n)) reads += 1;
    else if (n === "sandbox_compute") computes += 1;
    else if (WRITE_TOOLS.has(n)) writes += 1;
    else if (n === "verify_recipe") verifies += 1;
  }
  const parts: string[] = [];
  if (reads > 0) parts.push(`读取 ${reads} 份资料`);
  if (computes > 0) parts.push(`沙箱复算 ${computes} 项`);
  if (verifies > 0) parts.push(`验收核对 ${verifies} 项`);
  if (writes > 0) parts.push(`共改 ${writes} 份对象`);
  return parts.length > 0 ? parts.join(" → ") : `已执行 ${names.length} 项步骤`;
}

export type CanonicalS2Status = "思考中" | "处理中" | "等待确认" | "已完成" | "未完成";
export function describeS2Status(status?: string | null): { label: CanonicalS2Status; tone: "accent" | "amber" | "green" | "red" | "neutral" } {
  const k = (status ?? "").toLowerCase();
  if (k === "thinking") return { label: "思考中", tone: "accent" };
  if (k === "running" || k === "working" || k === "streaming" || k === "committing" || k === "rolling_back") return { label: "处理中", tone: "accent" };
  if (k === "waiting" || k === "suspended" || k === "staged" || k === "paused" || k === "undo_partial_conflict") return { label: "等待确认", tone: "amber" };
  if (k === "ok" || k === "done" || k === "completed" || k === "committed" || k === "undone") return { label: "已完成", tone: "green" };
  if (k === "error" || k === "failed" || k === "blocked" || k === "rejected" || k === "rolled_back" || k === "compensation_incomplete") return { label: "未完成", tone: "red" };
  return { label: "处理中", tone: "neutral" };
}

export interface BatchUndoCopy { kind: "undone" | "conflict"; title: string; detail: string; conflictPaths: string[]; revokedCellIds: string[] }

export function describeBatchUndoOutcome(res: S2BatchUndoOutcome): BatchUndoCopy {
  const revoked = res.revokedCellIds.length > 0 ? `，并已同步暂停 ${res.revokedCellIds.length} 条关联自动规则` : "";
  if (res.status === "undone") {
    return {
      kind: "undone",
      title: "全部已安全撤回",
      detail: res.alreadyUndone ? `本轮改动此前已撤回${revoked}。` : `本轮全部文件与动态笔记改动均已无损恢复${revoked}。`,
      conflictPaths: [],
      revokedCellIds: [...res.revokedCellIds],
    };
  }
  return {
    kind: "conflict",
    title: "检测到手工修改冲突：已保留你的改动并保存对照副本",
    detail: `共 ${res.conflictPaths.length} 处对象包含你的最新手工编辑，原内容未被覆盖，撤回对照副本已另存${revoked}。`,
    conflictPaths: [...res.conflictPaths],
    revokedCellIds: [...res.revokedCellIds],
  };
}

export interface SemanticDiffLine { kind: "add" | "del" | "hunk" | "ctx"; text: string }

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