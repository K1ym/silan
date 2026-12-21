import { memo, useMemo } from "react";
import { ToolChips as UiToolChips, applyRedactor, type ToolCallDisplayItem } from "@silan/ui/ai";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { AgentToolCall } from "@/types/domain";

const TOOL_LABELS: Record<string, string> = {
  get_situation: "读取当前态势", memory_search: "检索记忆", open_memory: "打开记忆证据",
  read_mounted_file: "读取挂载文件", write_mounted_file: "写入挂载文件", undo_file_effect: "撤回文件变更",
  revise_living_synthesis: "修订动态综合", retrieve_structural_tensions: "检索跨域张力",
  list_mounted_files: "查看挂载目录", read_note: "读取笔记", list_notes: "查看笔记列表", search_notes: "查找笔记",
  read_file: "读取文件", read_space_file: "读取文件", list_files: "查看目录", list_space_files: "查看目录",
  search_memory: "检索记忆", recall_memory: "检索记忆", query_memory: "检索记忆",
  write_file: "修改文件", edit_file: "修改文件", web_search: "查阅网页", fetch_url: "读取网页",
};
const READ_KIND_RE = /^(?:read|list|search|recall|query|get|fetch|open|retrieve)_|^memory_search$/i;

export function resolveToolDisplayName(name: string): string {
  return TOOL_LABELS[name] ?? "辅助操作";
}

export function formatToolLabel(tc: AgentToolCall): string {
  const base = resolveToolDisplayName(tc.name);
  const rawPath =
    typeof tc.arguments?.path === "string"
      ? tc.arguments.path
      : typeof tc.arguments?.filePath === "string"
        ? tc.arguments.filePath
        : null;
  if (!rawPath) return base;
  const { cleaned, redactedCount } = applyRedactor(rawPath, redactAllSecrets);
  const leaf = cleaned.split(/[\\/]/).filter(Boolean).pop()?.trim() ?? "";
  if (
    !leaf ||
    /^\.(?:txt|json|log|md|ya?ml|ini|cfg|conf|toml|csv|xml|pem|key)$/i.test(leaf) ||
    (redactedCount > 0 && (leaf.startsWith(".") || leaf.length < 2))
  ) {
    return base;
  }
  return `${base} ${leaf.length > 24 ? `${leaf.slice(0, 22)}…` : leaf}`;
}

export function formatToolDetail(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  try {
    const str = typeof raw === "string" ? raw : JSON.stringify(raw, null, 2);
    if (!str) return null;
    const cleaned = applyRedactor(str, redactAllSecrets).cleaned;
    return cleaned.length > 600 ? `${cleaned.slice(0, 600)}\n（已截取）` : cleaned;
  } catch {
    return null;
  }
}

/** Thin pre-redacted domain adapter feeding `AgentToolCall[]` into pure `@silan/ui/ai` `ToolChips`. */
export const ToolChips = memo(function ToolChips({ toolCalls }: { toolCalls: readonly AgentToolCall[] }) {
  const items = useMemo<ToolCallDisplayItem[]>(
    () =>
      toolCalls.map((tc, idx) => ({
        key: tc.id ?? `${tc.name}-${idx}`,
        name: tc.name,
        label: formatToolLabel(tc),
        groupName: resolveToolDisplayName(tc.name),
        isReadKind: READ_KIND_RE.test(tc.name),
        status: tc.status,
        argsDetail: tc.arguments && Object.keys(tc.arguments).length > 0 ? formatToolDetail(tc.arguments) : null,
        resultDetail: formatToolDetail(tc.resultPreview),
      })),
    [toolCalls],
  );
  return <UiToolChips items={items} />;
});
