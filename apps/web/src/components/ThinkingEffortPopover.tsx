import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { CaretDown, Check } from "@/ui/icons";
import { THINKING_EFFORT_LABELS, type ResolvedThinkingCapability } from "@/lib/thinkingCatalog";
import type { ThinkingEffort } from "@/lib/v04Contracts";
import { cn } from "@/lib/cn";

export type ThinkingMenuOption = { effort: ThinkingEffort | undefined; label: string; meta: string; monoMeta?: boolean };

export function resolveThinkingOptions(capability?: ResolvedThinkingCapability | null): ThinkingMenuOption[] {
  if (!capability || !capability.supportsThinking || capability.availableEfforts.length === 0) return [];
  const levels = capability.availableEfforts.filter((lvl) => lvl !== "off" && lvl in THINKING_EFFORT_LABELS);
  if (levels.length === 0) return [];
  return [
    { effort: undefined, label: "自动", meta: "默认" },
    ...levels.map((lvl) => ({ effort: lvl, label: THINKING_EFFORT_LABELS[lvl], meta: lvl, monoMeta: true })),
    { effort: "off", label: THINKING_EFFORT_LABELS.off, meta: "快速回复" },
  ];
}

export function ThinkingEffortPopover({
  capability, value, onChange, open, onToggle, onClose, placement, triggerRef,
}: {
  capability?: ResolvedThinkingCapability | null;
  value: ThinkingEffort | undefined;
  onChange: (effort: ThinkingEffort | undefined) => void;
  open: boolean;
  onToggle: () => void;
  onClose: (restoreFocus?: boolean) => void;
  placement: "above" | "below";
  triggerRef?: RefObject<HTMLButtonElement | null>;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const options = resolveThinkingOptions(capability);

  useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      itemRefs.current[Math.max(0, options.findIndex((o) => o.effort === value))]?.focus();
    });
    const onPointerDown = (e: PointerEvent) => { if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) onClose(false); };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(true); }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => { window.cancelAnimationFrame(raf); document.removeEventListener("pointerdown", onPointerDown); document.removeEventListener("keydown", onKeyDown, true); };
  }, [onClose, open, options, value]);

  if (options.length === 0) return null;

  const currentLabel = value ? THINKING_EFFORT_LABELS[value] : "自动";
  const isCustom = value !== undefined;

  const handleMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(true); return; }
    if (e.key === "Tab") { onClose(false); return; }
    const items = itemRefs.current.filter((el): el is HTMLButtonElement => el !== null);
    if (items.length === 0) return;
    const cur = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown") { e.preventDefault(); items[(cur + 1 + items.length) % items.length]?.focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); items[(cur - 1 + items.length) % items.length]?.focus(); }
    else if (e.key === "Home") { e.preventDefault(); items[0]?.focus(); }
    else if (e.key === "End") { e.preventDefault(); items[items.length - 1]?.focus(); }
  };

  return (
    <div ref={wrapRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`思考深度：${currentLabel}`}
        onClick={onToggle}
        className={cn(
          "inline-flex h-7 items-center gap-1 rounded-full px-2 text-ui transition-colors max-sm:h-9",
          isCustom ? "bg-accent-tint font-medium text-accent-ink" : "text-ink-2 hover:bg-hover hover:text-ink",
        )}
      >
        <span>思考 · {currentLabel}</span>
        <CaretDown size={11} className={isCustom ? "text-accent-ink" : "text-ink-3"} />
      </button>

      {open && (
        <div
          role="menu"
          aria-label="选择本轮思考深度"
          onKeyDown={handleMenuKeyDown}
          className={cn(
            "mat-glass-chrome anim-pop-in absolute left-0 z-30 w-44 rounded-popover p-1",
            placement === "below" ? "top-full mt-2 origin-top-left" : "bottom-full mb-2 origin-bottom-left",
          )}
        >
          {options.map((opt, idx) => {
            const active = opt.effort === value;
            return (
              <div key={opt.effort ?? "auto"}>
                {opt.effort === "off" && <div className="my-1 h-px bg-line" />}
                <button
                  ref={(el) => { itemRefs.current[idx] = el; }}
                  role="menuitemradio"
                  aria-checked={active}
                  type="button"
                  onClick={() => { onChange(opt.effort); onClose(true); }}
                  className={cn(
                    "flex h-8 w-full items-center justify-between gap-2 rounded-row px-2.5 text-left text-ui transition-colors hover:bg-hover focus-visible:bg-hover",
                    active ? "bg-accent-tint text-accent-ink" : "text-ink",
                  )}
                >
                  <span className={active ? "font-medium" : undefined}>{opt.label}</span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className={cn(opt.monoMeta ? "font-mono text-micro" : "text-meta", active ? "text-accent-ink" : "text-ink-3")}>
                      {opt.meta}
                    </span>
                    {active && <Check size={13} weight="bold" className="shrink-0 text-accent-ink" />}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
