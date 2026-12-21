import { memo, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CaretDown, CaretRight } from "../icons";
import { cn } from "../lib/cn";
import { chipRevealVariants, disclosureVariants } from "../lib/motionPresets";
import type { SecretRedactor, ToolCallDisplayItem, ToolCallStatus } from "../lib/types";
import { useSilanReducedMotion } from "../primitives/SilanMotionProvider";

const TOOL_STATUS_META: Record<ToolCallStatus, { label: string; dot: string }> = {
  requested: { label: "已请求", dot: "bg-ink-4" }, running: { label: "处理中", dot: "bg-accent" },
  completed: { label: "已完成", dot: "bg-green" }, failed: { label: "未完成", dot: "bg-red" },
};
const BARE_EXT_RE = /^\.(?:txt|json|log|md|ya?ml|ini|cfg|conf|toml|csv|xml|pem|key)$/i;

/** Multi-pass fail-closed secret redaction helper preserving `{ cleaned, redactedCount }`. */
export function applyRedactor(raw: string, redactor?: SecretRedactor): { cleaned: string; redactedCount: number } {
  if (!redactor) return { cleaned: raw, redactedCount: 0 };
  let current = raw, total = 0;
  try {
    for (let i = 0; i < 4; i += 1) {
      const res = redactor(current);
      current = res.cleaned;
      total += res.redactedCount;
      if (res.redactedCount === 0) break;
    }
    return { cleaned: current, redactedCount: total };
  } catch {
    return { cleaned: "", redactedCount: Math.max(1, total) };
  }
}

function resolveChipLabel(item: ToolCallDisplayItem, redactor?: SecretRedactor): string {
  if (!redactor) return item.label;
  const { cleaned, redactedCount } = applyRedactor(item.label, redactor);
  if (redactedCount === 0) return cleaned;
  const trimmed = cleaned.trim();
  const leaf = (trimmed.split(/\s+/).pop() ?? "").split(/[\\/]/).filter(Boolean).pop()?.trim() ?? "";
  if (!trimmed || BARE_EXT_RE.test(leaf) || leaf.startsWith(".") || leaf.length < 2) return item.groupName ?? "辅助操作";
  return trimmed;
}

type RenderItem =
  | { kind: "single"; item: ToolCallDisplayItem }
  | { kind: "group"; groupKey: string; label: string; entries: ToolCallDisplayItem[] };

export type ToolChipsProps = { items: readonly ToolCallDisplayItem[]; redactor?: SecretRedactor };

export const ToolChips = memo(function ToolChips({ items, redactor }: ToolChipsProps) {
  const reducedMotion = useSilanReducedMotion();
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());

  const rendered = useMemo<RenderItem[]>(() => {
    const completedByName = new Map<string, ToolCallDisplayItem[]>();
    for (const item of items) {
      if (item.status !== "completed") continue;
      const list = completedByName.get(item.name) ?? [];
      list.push(item);
      completedByName.set(item.name, list);
    }
    const emitted = new Set<string>(), out: RenderItem[] = [];
    for (const item of items) {
      const bucket = item.status === "completed" ? completedByName.get(item.name) : undefined;
      if (bucket && bucket.length > 3) {
        if (emitted.has(item.name)) continue;
        emitted.add(item.name);
        const label = bucket.some((e) => e.isReadKind)
          ? `已读取 ${bucket.length} 份资料`
          : `已完成 ${bucket.length} 项 ${item.groupName ?? item.label}`;
        out.push({ kind: "group", groupKey: `grp-${item.name}`, label, entries: bucket });
      } else { out.push({ kind: "single", item }); }
    }
    return out;
  }, [items]);

  if (items.length === 0) return null;
  const toggle = (setter: Dispatch<SetStateAction<Set<string>>>, key: string) =>
    setter((cur) => { const next = new Set(cur); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const openEntries = rendered
    .flatMap((it) => (it.kind === "single" ? [it.item] : expandedGroups.has(it.groupKey) ? it.entries : []))
    .filter((entry) => expandedKeys.has(entry.key));

  const renderChip = (entry: ToolCallDisplayItem) => {
    const status = TOOL_STATUS_META[entry.status] ?? TOOL_STATUS_META.requested;
    const hasDetail = Boolean(entry.argsDetail || entry.resultDetail);
    const isOpen = expandedKeys.has(entry.key), chipLabel = resolveChipLabel(entry, redactor);
    return (
      <motion.button
        key={entry.key} type="button" disabled={!hasDetail} aria-expanded={hasDetail ? isOpen : undefined}
        title={`${chipLabel} · ${status.label}`} onClick={() => hasDetail && toggle(setExpandedKeys, entry.key)}
        variants={chipRevealVariants} initial={reducedMotion ? false : "hidden"} animate="visible"
        className={cn(
          "inline-flex h-7 max-w-full items-center gap-1.5 rounded-control border border-line bg-surface px-2.5 text-ui text-ink-2 transition-colors",
          hasDetail && "hover:bg-hover hover:text-ink active:bg-hover-2", isOpen && "border-line-strong text-ink",
        )}
      >
        <span aria-hidden className={cn("size-[5px] shrink-0 rounded-full", status.dot, entry.status === "running" && !reducedMotion && "animate-pulse")} />
        <span className="truncate">{chipLabel}</span>
        <span className="shrink-0 text-meta text-ink-4">{status.label}</span>
        {hasDetail && (isOpen ? <CaretDown size={11} className="shrink-0 text-ink-4" /> : <CaretRight size={11} className="shrink-0 text-ink-4" />)}
      </motion.button>
    );
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {rendered.map((item) => item.kind === "single" ? renderChip(item.item) : (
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
        {rendered.flatMap((it) => (it.kind === "group" && expandedGroups.has(it.groupKey) ? it.entries.map(renderChip) : []))}
      </div>
      <AnimatePresence initial={false}>
        {openEntries.map((entry) => {
          const argsText = entry.argsDetail ? applyRedactor(entry.argsDetail, redactor).cleaned : null;
          const resultText = entry.resultDetail ? applyRedactor(entry.resultDetail, redactor).cleaned : null;
          if (!argsText && !resultText) return null;
          return (
            <motion.div key={`detail-${entry.key}`} variants={disclosureVariants} initial={reducedMotion ? false : "hidden"} animate="visible" exit={reducedMotion ? undefined : "exit"} className="rounded-row border border-line-soft bg-canvas px-3 py-2">
              <div className="mb-1 text-micro text-ink-4">{resolveChipLabel(entry, redactor)}</div>
              {argsText && <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-micro text-ink-3">{argsText}</pre>}
              {resultText && <div className="mt-1.5 whitespace-pre-wrap text-meta text-ink-2">{resultText}</div>}
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
});
