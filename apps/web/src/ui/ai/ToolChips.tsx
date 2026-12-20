import { memo, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CaretDown, CaretRight } from "@/ui/icons";
import { chipRevealVariants, disclosureVariants } from "@/lib/motionPresets";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { useSilanReducedMotion } from "@/ui/SilanMotionProvider";
import type { AgentToolCall, AgentToolCallStatus } from "@/types/domain";
import { cn } from "@/lib/cn";

const TOOL_STATUS_META: Record<AgentToolCallStatus, { label: string; dot: string }> = {
  requested: { label: "已请求", dot: "bg-ink-4" },
  running: { label: "处理中", dot: "bg-accent" },
  completed: { label: "已完成", dot: "bg-green" },
  failed: { label: "未完成", dot: "bg-red" },
};

const TOOL_LABELS: Record<string, string> = {
  read_file: "读取文件", read_space_file: "读取文件", list_files: "查看目录", list_space_files: "查看目录",
  search_memory: "检索记忆", recall_memory: "检索记忆", query_memory: "检索记忆",
  read_note: "读取笔记", search_notes: "查找笔记", write_file: "修改文件", edit_file: "修改文件",
  web_search: "查阅网页", fetch_url: "读取网页",
};
const READ_KIND_RE = /^(?:read|list|search|recall|query|get|fetch)_/i;

function formatToolLabel(tc: AgentToolCall): string {
  const base = TOOL_LABELS[tc.name] ?? tc.name;
  const rawPath = typeof tc.arguments?.path === "string"
    ? tc.arguments.path : typeof tc.arguments?.filePath === "string" ? tc.arguments.filePath : null;
  if (!rawPath) return base;
  const leaf = rawPath.split(/[\\/]/).filter(Boolean).pop() ?? rawPath;
  return `${base} ${leaf.length > 24 ? `${leaf.slice(0, 22)}…` : leaf}`;
}

function formatDetailLazy(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  try {
    const str = typeof raw === "string" ? raw : JSON.stringify(raw, null, 2);
    if (!str) return null;
    const cleaned = redactAllSecrets(str).cleaned;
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
      list.push(e);
      completedByName.set(e.tc.name, list);
    }
    const emitted = new Set<string>();
    const out: RenderItem[] = [];
    for (const e of entries) {
      const bucket = e.tc.status === "completed" ? completedByName.get(e.tc.name) : undefined;
      if (bucket && bucket.length > 3) {
        if (emitted.has(e.tc.name)) continue;
        emitted.add(e.tc.name);
        const label = READ_KIND_RE.test(e.tc.name) ? `已读取 ${bucket.length} 份资料` : `已完成 ${bucket.length} 项 ${TOOL_LABELS[e.tc.name] ?? e.tc.name}`;
        out.push({ kind: "group", groupKey: `grp-${e.tc.name}`, label, entries: bucket });
      } else {
        out.push({ kind: "single", entry: e });
      }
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
    const isOpen = expandedKeys.has(key);
    return (
      <motion.button
        key={key} type="button" disabled={!hasDetail} aria-expanded={hasDetail ? isOpen : undefined}
        title={`${tc.name} · ${status.label}`} onClick={() => hasDetail && toggle(setExpandedKeys, key)}
        variants={chipRevealVariants} initial={reducedMotion ? false : "hidden"} animate="visible"
        className={cn(
          "inline-flex h-7 max-w-full items-center gap-1.5 rounded-control border border-line bg-surface px-2.5 text-ui text-ink-2 transition-colors",
          hasDetail && "hover:bg-hover hover:text-ink active:bg-hover-2", isOpen && "border-line-strong text-ink",
        )}
      >
        <span aria-hidden className={cn("size-[5px] shrink-0 rounded-full", status.dot)} />
        <span className="truncate">{formatToolLabel(tc)}</span>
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
          const argsText = formatDetailLazy(tc.arguments);
          const resultText = formatDetailLazy(tc.resultPreview);
          if (!argsText && !resultText) return null;
          return (
            <motion.div
              key={`detail-${key}`} variants={disclosureVariants}
              initial={reducedMotion ? false : "hidden"} animate="visible" exit={reducedMotion ? undefined : "exit"}
              className="rounded-row border border-line-soft bg-canvas px-3 py-2"
            >
              <div className="mb-1 font-mono text-micro text-ink-4">{tc.name}</div>
              {argsText && <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-micro text-ink-3">{argsText}</pre>}
              {resultText && <div className="mt-1.5 whitespace-pre-wrap text-meta text-ink-2">{resultText}</div>}
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
});
