import { cn } from "../lib/cn";

export type SwitchProps = {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
  className?: string;
};

/**
 * Tactile Silan Switch primitive with accessible switch semantics.
 */
export function Switch({
  checked,
  onChange,
  label,
  disabled = false,
  className,
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative h-[22px] w-[38px] shrink-0 rounded-full transition-colors duration-sheet disabled:opacity-45",
        checked ? "bg-control-active" : "bg-line-strong",
        className,
      )}
    >
      <span
        className={cn(
          "absolute top-0.5 left-0.5 size-4.5 rounded-full bg-surface shadow-thumb transition-transform duration-sheet ease-out-strong",
          checked ? "translate-x-4" : "translate-x-0",
        )}
      />
    </button>
  );
}
