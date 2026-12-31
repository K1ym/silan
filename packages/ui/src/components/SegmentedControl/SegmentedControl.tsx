import { cn } from "../../lib/cn.ts";

export interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly ariaLabel?: string;
  readonly count?: number;
}

export interface SegmentedControlProps<T extends string> {
  readonly value: T;
  readonly onValueChange: (value: T) => void;
  readonly options: readonly SegmentedOption<T>[];
  readonly ariaLabel: string;
  readonly fullWidth?: boolean;
  readonly className?: string;
}

export function SegmentedControl<T extends string>({
  value,
  onValueChange,
  options,
  ariaLabel,
  fullWidth = false,
  className,
}: SegmentedControlProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        "items-center gap-0.5 p-0.5 rounded-control border border-hairline bg-recessed whitespace-nowrap shrink-0",
        fullWidth ? "flex w-full sm:inline-flex sm:w-auto" : "inline-flex",
        className,
      )}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            aria-label={opt.ariaLabel ?? opt.label}
            onClick={() => onValueChange(opt.value)}
            className={cn(
              "inline-flex items-center justify-center gap-1 h-7 px-2.5 rounded-sm text-caption font-medium whitespace-nowrap transition-colors duration-150 cursor-pointer",
              fullWidth ? "flex-1 sm:flex-none shrink" : "shrink-0",
              "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
              active
                ? "bg-surface-elevated text-ink"
                : "text-ink-secondary hover:text-ink",
            )}
            style={active ? { boxShadow: "var(--shadow-card)" } : undefined}
          >
            <span>{opt.label}</span>
            {opt.count !== undefined && opt.count > 0 ? (
              <span className="text-micro text-ink-muted tabular-nums">{opt.count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
