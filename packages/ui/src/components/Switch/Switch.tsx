import { cn } from "../../lib/cn.ts";
import { BaseSwitch } from "../../primitives/BaseSwitch.tsx";

export interface SwitchProps {
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
  readonly disabled?: boolean;
  readonly ariaLabel: string;
}

export function Switch({ checked, onCheckedChange, disabled, ariaLabel }: SwitchProps) {
  return (
    <BaseSwitch
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      ariaLabel={ariaLabel}
      className={cn(
        "inline-flex items-center h-6 w-11 shrink-0 rounded-pill p-1 transition-colors duration-150 cursor-pointer",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
        checked ? "bg-accent justify-end" : "bg-surface-active justify-start",
        disabled && "opacity-45 cursor-not-allowed",
      )}
      thumbClassName="block size-4 rounded-pill bg-surface"
    />
  );
}
