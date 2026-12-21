import type { RefObject } from "react";
import { Menu } from "@base-ui/react/menu";
import { CaretDown, Check } from "@/ui/icons";
import { THINKING_EFFORT_LABELS, type ResolvedThinkingCapability } from "@/lib/thinkingCatalog";
import type { ThinkingEffort } from "@/lib/v04Contracts";
import { cn } from "@/lib/cn";

export type ThinkingMenuOption = { effort: ThinkingEffort | undefined; label: string; meta: string; monoMeta?: boolean };

const AUTO_VAL = "__auto__";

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
  const options = resolveThinkingOptions(capability);
  if (options.length === 0) return null;

  const currentLabel = value ? THINKING_EFFORT_LABELS[value] : "自动";
  const isCustom = value !== undefined;
  const triggerClass = cn(
    "inline-flex h-7 items-center gap-1 rounded-full px-2 text-ui transition-colors max-sm:min-h-10",
    isCustom ? "bg-accent-tint font-medium text-accent-ink" : "text-ink-2 hover:bg-hover hover:text-ink",
  );

  // SSR parity branch: Base UI Portals omit popup markup during renderToStaticMarkup.
  if (typeof document === "undefined") {
    return (
      <div className="relative">
        <button ref={triggerRef} type="button" aria-haspopup="menu" aria-expanded={open} aria-label={`思考深度：${currentLabel}`} onClick={onToggle} className={triggerClass}>
          <span>思考 · {currentLabel}</span>
          <CaretDown size={11} className={isCustom ? "text-accent-ink" : "text-ink-3"} />
        </button>
        {open && (
          <div role="menu" aria-label="选择本轮思考深度" className="mat-glass-chrome absolute left-0 z-30 w-44 rounded-popover p-1">
            {options.map((opt) => {
              const active = opt.effort === value;
              return (
                <div key={opt.effort ?? "auto"}>
                  {opt.effort === "off" && <div className="my-1 h-px bg-line" />}
                  <button type="button" role="menuitemradio" aria-checked={active} className={cn("flex h-8 w-full items-center justify-between gap-2 rounded-row px-2.5 text-left text-ui", active ? "bg-accent-tint text-accent-ink" : "text-ink")}>
                    <span className={active ? "font-medium" : undefined}>{opt.label}</span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className={cn(opt.monoMeta ? "font-mono text-micro" : "text-meta", active ? "text-accent-ink" : "text-ink-3")}>{opt.meta}</span>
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

  return (
    <Menu.Root
      open={open}
      modal={false}
      onOpenChange={(nextOpen) => {
        if (nextOpen && !open) onToggle();
        else if (!nextOpen && open) onClose(false);
      }}
    >
      <Menu.Trigger
        ref={triggerRef}
        aria-label={`思考深度：${currentLabel}`}
        className={triggerClass}
      >
        <span>思考 · {currentLabel}</span>
        <CaretDown size={11} className={isCustom ? "text-accent-ink" : "text-ink-3"} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side={placement === "below" ? "bottom" : "top"} align="start" sideOffset={8} className="z-40">
          <Menu.Popup
            aria-label="选择本轮思考深度"
            className="mat-glass-chrome anim-pop-in w-44 rounded-popover p-1 outline-none"
          >
            <Menu.RadioGroup
              value={value ?? AUTO_VAL}
              onValueChange={(next) => {
                onChange(next === AUTO_VAL ? undefined : (next as ThinkingEffort));
                onClose(true);
              }}
            >
              {options.map((opt) => {
                const active = opt.effort === value;
                return (
                  <div key={opt.effort ?? "auto"}>
                    {opt.effort === "off" && <Menu.Separator className="my-1 h-px bg-line" />}
                    <Menu.RadioItem
                      value={opt.effort ?? AUTO_VAL}
                      className={cn(
                        "flex h-8 w-full cursor-default select-none items-center justify-between gap-2 rounded-row px-2.5 text-left text-ui outline-none transition-colors data-[highlighted]:bg-hover max-sm:min-h-10",
                        active ? "bg-accent-tint text-accent-ink" : "text-ink",
                      )}
                    >
                      <span className={active ? "font-medium" : undefined}>{opt.label}</span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className={cn(opt.monoMeta ? "font-mono text-micro" : "text-meta", active ? "text-accent-ink" : "text-ink-3")}>{opt.meta}</span>
                        <Menu.RadioItemIndicator className="shrink-0 text-accent-ink">
                          <Check size={13} weight="bold" />
                        </Menu.RadioItemIndicator>
                      </span>
                    </Menu.RadioItem>
                  </div>
                );
              })}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
