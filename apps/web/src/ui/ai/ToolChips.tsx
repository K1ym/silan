import { memo, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CaretDown, CaretRight } from "@/ui/icons";
import { chipRevealVariants, disclosureVariants } from "@/lib/motionPresets";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { useSilanReducedMotion } from "@/ui/SilanMotionProvider";
import type { AgentToolCall, AgentToolCallStatus } from "@/types/domain";
import { cn } from "@/lib/cn";

const TOOL_STATUS_META: Record<AgentToolCallStatus, { label: string; dot: string }> = {
  requested: { label: "已请求", dot: "bg-ink-4" }, running: { label: "处理中", dot: "bg-accent" },
  completed: { label: "已完成", dot: "bg-green" }, failed: { label: "未完成", dot: "bg-red" },
};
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

function scrubTextFull(input: string): { cleaned: string; redactedCount: number } {
  let current = input, total = 0;
  for (let i = 0; i < 4; i += 1) {
    const res = redactAllSecrets(current); current = res.cleaned; total += res.redactedCount;
    if (res.redactedCount === 0) break;
  }
  return { cleaned: current, redactedCount: total };
}
export function resolveToolDisplayName(name: string): string { return TOOL_LABELS[name] ?? "辅助操作"; }
export function formatToolLabel(tc: AgentToolCall): string {
  const base = resolveToolDisplayName(tc.name);
  const rawPath = typeof tc.arguments?.path === "string" ? tc.arguments.path : typeof tc.arguments?.filePath === "string" ? tc.arguments.filePath : null;
  if (!rawPath) return base;
  const { cleaned, redactedCount } = scrubTextFull(rawPath);
  const leaf = cleaned.split(/[\\/]/).filter(Boolean).pop()?.trim() ?? "";
  if (!leaf || /^\.(?:txt|json|log|md|ya?ml|ini|cfg|conf|toml|csv|xml|pem|key)$/i.test(leaf) || (redactedCount > 0 && (leaf.startsWith(".") || leaf.length < 2))) return base;
  return `${base} ${leaf.length > 24 ? `${leaf.slice(0, 22)}…` : leaf}`;
}
export function formatToolDetail(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  try {
    const str = typeof raw === "string" ? raw : JSON.stringify(raw, null, 2);
    if (!str) return null;
    const cleaned = scrubTextFull(str).cleaned;
    return cleaned.length > 600 ? `${cleaned.slice(0, 600)}\n（已截取）` : cleaned;
  } catch { return null; }
}

type ChipEntry = { key: string; tc: AgentToolCall };
type RenderItem = { kind: "single"; entry: ChipEntry } | { kind: "group"; groupKey: string; label: string; entries: ChipEntry[] };

export const ToolChips = memo(function ToolChips({ toolCalls }: { toolCalls: readonly AgentToolCall[] }) {
  const reducedMotion = useSilanReducedMotion();
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());

  const items = useMemo<RenderItem[]>(() => {
    const entries: ChipEntry[] = toolCalls.map((tc, idx) => ({ key: tc.id ?? `${tc.name}-${idx}`, tc }));
    const completedByName = new Map<string, ChipEntry[]>();
    for (const e of entries) {
      if (e.tc.status !== "completed") continue;
      const list = completedByName.get(e.tc.name) ?? [];
      list.push(e); completedByName.set(e.tc.name, list);
    }
    const emitted = new Set<string>(), out: RenderItem[] = [];
    for (const e of entries) {
      const bucket = e.tc.status === "completed" ? completedByName.get(e.tc.name) : undefined;
      if (bucket && bucket.length > 3) {
        if (emitted.has(e.tc.name)) continue;
        emitted.add(e.tc.name);
        const label = READ_KIND_RE.test(e.tc.name) ? `已读取 ${bucket.length} 份资料` : `已完成 ${bucket.length} 项 ${resolveToolDisplayName(e.tc.name)}`;
        out.push({ kind: "group", groupKey: `grp-${e.tc.name}`, label, entries: bucket });
      } else { out.push({ kind: "single", entry: e }); }
    }
    return out;
  }, [toolCalls]);

  if (toolCalls.length === 0) return null;
  const toggle = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, k: string) =>
    setter((cur) => { const n = new Set(cur); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const openEntries = items
    .flatMap((it) => (it.kind === "single" ? [it.entry] : expandedGroups.has(it.groupKey) ? it.entries : []))
    .filter((e) => expandedKeys.has(e.key));

  const renderChip = ({ key, tc }: ChipEntry) => {
    const status = TOOL_STATUS_META[tc.status] ?? TOOL_STATUS_META.requested;
    const hasDetail = Boolean((tc.arguments && Object.keys(tc.arguments).length > 0) || tc.resultPreview);
    const isOpen = expandedKeys.has(key), chipLabel = formatToolLabel(tc);
    return (
      <motion.button
        key={key} type="button" disabled={!hasDetail} aria-expanded={hasDetail ? isOpen : undefined}
        title={`${chipLabel} · ${status.label}`} onClick={() => hasDetail && toggle(setExpandedKeys, key)}
        variants={chipRevealVariants} initial={reducedMotion ? false : "hidden"} animate="visible"
        className={cn(
          "inline-flex h-7 max-w-full items-center gap-1.5 rounded-control border border-line bg-surface px-2.5 text-ui text-ink-2 transition-colors",
          hasDetail && "hover:bg-hover hover:text-ink active:bg-hover-2", isOpen && "border-line-strong text-ink",
        )}
      >
        <span aria-hidden className={cn("size-[5px] shrink-0 rounded-full", status.dot, tc.status === "running" && !reducedMotion && "animate-pulse")} />
        <span className="truncate">{chipLabel}</span>
        <span className="shrink-0 text-meta text-ink-4">{status.label}</span>
        {hasDetail && (isOpen ? <CaretDown size={11} className="shrink-0 text-ink-4" /> : <CaretRight size={11} className="shrink-0 text-ink-4" />)}
      </motion.button>
    );
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {items.map((item) => item.kind === "single" ? renderChip(item.entry) : (
          <button
            key={item.groupKey} type="button" aria-expanded={expandedGroups.has(item.groupKey)}
            onClick={() => toggle(setExpandedGroups, item.groupKey)}
            className="inline-flex h-7 items-center gap-1.5 rounded-control border border-line bg-surface px-2.5 text-ui text-ink-2 transition-colors hover:bg-hover hover:text-ink active:bg-hover-2"
          >
            <span aria-hidden className="size-[5px] shrink-0 rounded-full bg-green" />
            <span>{item.label}</span>
            {expandedGroups.has(item.groupKey) ? <CaretDown size={11} className="text-ink-4" /> : <CaretRight size={11} className="text-ink-4" />}
          </button>
        ))}
        {items.flatMap((it) => (it.kind === "group" && expandedGroups.has(it.groupKey) ? it.entries.map(renderChip) : []))}
      </div>
      <AnimatePresence initial={false}>
        {openEntries.map(({ key, tc }) => {
          const argsText = formatToolDetail(tc.arguments), resultText = formatToolDetail(tc.resultPreview);
          if (!argsText && !resultText) return null;
          return (
            <motion.div key={`detail-${key}`} variants={disclosureVariants} initial={reducedMotion ? false : "hidden"} animate="visible" exit={reducedMotion ? undefined : "exit"} className="rounded-row border border-line-soft bg-canvas px-3 py-2">
              <div className="mb-1 text-micro text-ink-4">{formatToolLabel(tc)}</div>
              {argsText && <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-micro text-ink-3">{argsText}</pre>}
              {resultText && <div className="mt-1.5 whitespace-pre-wrap text-meta text-ink-2">{resultText}</div>}
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
});
