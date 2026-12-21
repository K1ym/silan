import type React from "react";
import { SilanUiIcon } from "../brand/SilanUiIcon";
import { cn } from "../lib/cn";

export interface CitationPillProps {
  id: string;
  label?: string;
  title?: string;
  active?: boolean;
  onSelect?: (citationId: string) => void;
  className?: string;
}

/**
 * Porcelain / Forget-Me-Not Cobalt inline memory citation pill (`记忆引用`).
 * Locked cross-lane interface consumed by streaming prose and context drawers.
 */
export function CitationPill({
  id,
  label,
  title,
  active = false,
  onSelect,
  className,
}: CitationPillProps): React.ReactElement {
  const displayLabel = label?.trim() || "记忆引用";
  const resolvedTitle = title?.trim() || `记忆引用：${displayLabel}`;

  return (
    <button
      type="button"
      data-citation-id={id}
      data-active={active ? "true" : undefined}
      aria-pressed={active ? true : undefined}
      title={resolvedTitle}
      onClick={() => onSelect?.(id)}
      className={cn(
        "mx-0.5 inline-flex items-center gap-1 rounded-badge border px-1.5 py-0.5 align-baseline text-meta text-accent-ink transition-colors",
        active
          ? "border-line-accent bg-accent-tint font-medium shadow-hairline"
          : "border-transparent bg-accent-tint hover:border-line-accent",
        className,
      )}
    >
      <SilanUiIcon name="citation" size={11.5} active={active} className="shrink-0" />
      <span className="max-w-[160px] truncate">{displayLabel}</span>
    </button>
  );
}

export interface CitationItem {
  id: string;
  label: string;
  title?: string;
  source?: string;
}

export function CitationPillGroup({
  items,
  activeId = null,
  onSelect,
  className,
}: {
  items: readonly CitationItem[];
  activeId?: string | null;
  onSelect?: (id: string) => void;
  className?: string;
}): React.ReactElement | null {
  if (items.length === 0) return null;

  return (
    <div
      role="group"
      aria-label="记忆引用"
      className={cn("flex flex-wrap items-center gap-1.5", className)}
    >
      {items.map((item) => {
        const tooltip =
          item.title ?? (item.source ? `${item.label} · ${item.source}` : undefined);
        return (
          <CitationPill
            key={item.id}
            id={item.id}
            label={item.label}
            title={tooltip}
            active={activeId !== null && activeId === item.id}
            onSelect={onSelect}
            className="mx-0"
          />
        );
      })}
    </div>
  );
}
