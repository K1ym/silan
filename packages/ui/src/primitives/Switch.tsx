import { cn } from "../lib/cn";

export type SwitchProps = {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
  className?: string;
};

/**
 * Tactile Silan Switch primitive (`36×20px`) with soft recessed neutral rail,
 * Forget-Me-Not Cobalt active fill, and porcelain thumb elevation.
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
        "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors duration-sheet focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-accent disabled:opacity-45",
        checked
          ? "bg-accent"
          : "bg-inset ring-1 ring-inset ring-line-strong hover:bg-hover-2",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "block size-4 rounded-full bg-surface shadow-thumb transition-transform duration-sheet ease-out-strong",
          checked ? "translate-x-4" : "translate-x-0",
        )}
      />
    </button>
  );
}
