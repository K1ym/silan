import { useState, type RefObject } from "react";
import { Menu } from "@base-ui/react/menu";
import { CaretDown, Check } from "../icons";
import { cn } from "../lib/cn";

export type ThinkingEffort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export const THINKING_EFFORT_LABELS: Readonly<Record<ThinkingEffort, string>> = {
  off: "关闭",
  minimal: "极轻",
  low: "轻度",
  medium: "标准",
  high: "深度",
  xhigh: "极深",
  max: "最大",
};

export interface ThinkingCapability {
  providerId?: string | null;
  modelId?: string | null;
  supportsThinking: boolean;
  availableEfforts: readonly ThinkingEffort[];
}

export interface ThinkingEffortOption {
  effort: ThinkingEffort | undefined;
  label: string;
  meta: string;
  monoMeta?: boolean;
}

export type ThinkingMenuOption = ThinkingEffortOption;

export interface ThinkingEffortPopoverProps {
  /** Model capability descriptor (renders `null` when unsupported or empty). */
  capability?: ThinkingCapability | null;
  /** Direct list of declared thinking efforts (takes precedence over `capability` when provided). */
  supportedEfforts?: readonly ThinkingEffort[] | null;
  value: ThinkingEffort | undefined;
  onChange: (effort: ThinkingEffort | undefined) => void;
  open?: boolean;
  onToggle?: () => void;
  onClose?: (restoreFocus?: boolean) => void;
  placement?: "above" | "below";
  triggerRef?: RefObject<HTMLButtonElement | null>;
  className?: string;
}

const AUTO_VAL = "__auto__";

export function resolveThinkingOptions(
  input?: ThinkingCapability | readonly ThinkingEffort[] | null,
): ThinkingEffortOption[] {
  if (!input) return [];
  const rawEfforts = Array.isArray(input)
    ? input
    : "supportsThinking" in input && input.supportsThinking
      ? input.availableEfforts
      : [];
  if (rawEfforts.length === 0) return [];

  const seen = new Set<ThinkingEffort>();
  const levels: ThinkingEffort[] = [];
  for (const lvl of rawEfforts) {
    if (lvl !== "off" && lvl in THINKING_EFFORT_LABELS && !seen.has(lvl)) {
      seen.add(lvl);
      levels.push(lvl);
    }
  }
  if (levels.length === 0) return [];

  return [
    { effort: undefined, label: "自动", meta: "默认" },
    ...levels.map((lvl) => ({
      effort: lvl,
      label: THINKING_EFFORT_LABELS[lvl],
      meta: lvl,
      monoMeta: true,
    })),
    { effort: "off", label: THINKING_EFFORT_LABELS.off, meta: "快速回复" },
  ];
}

/**
 * Pure Props-Only per-turn thinking effort selector.
 * Strictly returns `null` when thinking is unsupported or `supportedEfforts` is empty,
 * and lists `自动`, declared effort levels, plus `关闭` (`"off"`) when supported.
 */
export function ThinkingEffortPopover({
  capability,
  supportedEfforts,
  value,
  onChange,
  open: controlledOpen,
  onToggle,
  onClose,
  placement = "above",
  triggerRef,
  className,
}: ThinkingEffortPopoverProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);

  const options = resolveThinkingOptions(
    supportedEfforts !== undefined ? supportedEfforts : capability,
  );
  if (options.length === 0) return null;

  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;

  const handleToggle = () => {
    if (!isControlled) setUncontrolledOpen((cur) => !cur);
    onToggle?.();
  };

  const handleClose = (restoreFocus?: boolean) => {
    if (!isControlled) setUncontrolledOpen(false);
    onClose?.(restoreFocus);
  };

  const currentLabel = value ? THINKING_EFFORT_LABELS[value] : "自动";
  const isCustom = value !== undefined;
  const triggerClass = cn(
    "inline-flex h-7 items-center gap-1 rounded-full px-2 text-ui transition-colors max-sm:min-h-10",
    isCustom ? "bg-accent-tint font-medium text-accent-ink" : "text-ink-2 hover:bg-hover hover:text-ink",
    className,
  );

  // SSR parity branch: Base UI Portals omit popup markup during renderToStaticMarkup.
  if (typeof document === "undefined") {
    return (
      <div className="relative">
        <button
          ref={triggerRef}
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={`思考深度：${currentLabel}`}
          onClick={handleToggle}
          className={triggerClass}
        >
          <span>思考 · {currentLabel}</span>
          <CaretDown size={11} className={isCustom ? "text-accent-ink" : "text-ink-3"} />
        </button>
        {open && (
          <div
            role="menu"
            aria-label="选择本轮思考深度"
            className="mat-glass-chrome absolute left-0 z-30 w-44 rounded-popover p-1"
          >
            {options.map((opt) => {
              const active = opt.effort === value;
              return (
                <div key={opt.effort ?? "auto"}>
                  {opt.effort === "off" && <div className="my-1 h-px bg-line" />}
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    className={cn(
                      "flex h-8 w-full items-center justify-between gap-2 rounded-row px-2.5 text-left text-ui",
                      active ? "bg-accent-tint text-accent-ink" : "text-ink",
                    )}
                  >
                    <span className={active ? "font-medium" : undefined}>{opt.label}</span>
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className={cn(
                          opt.monoMeta ? "font-mono text-micro" : "text-meta",
                          active ? "text-accent-ink" : "text-ink-3",
                        )}
                      >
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

  return (
    <Menu.Root
      open={open}
      modal={false}
      onOpenChange={(nextOpen) => {
        if (nextOpen && !open) handleToggle();
        else if (!nextOpen && open) handleClose(false);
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
                handleClose(true);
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
                        <span
                          className={cn(
                            opt.monoMeta ? "font-mono text-micro" : "text-meta",
                            active ? "text-accent-ink" : "text-ink-3",
                          )}
                        >
                          {opt.meta}
                        </span>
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
