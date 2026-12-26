import type { HTMLAttributes, ReactNode, Ref } from "react";
import { useId } from "react";
import { cn } from "../../lib/utils.ts";
import { SwitchPrimitive } from "../../primitives/index.ts";

export type SwitchSize = "sm" | "md";
export type SwitchLabelPlacement = "trailing" | "leading";

export interface SwitchProps extends Omit<HTMLAttributes<HTMLElement>, "onChange" | "defaultChecked"> {
  ref?: Ref<HTMLElement>;
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  size?: SwitchSize;
  labelPlacement?: SwitchLabelPlacement;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  name?: string;
  id?: string;
  label?: ReactNode;
  description?: ReactNode;
  "aria-label"?: string;
}

export function Switch({
  ref,
  checked,
  defaultChecked,
  onCheckedChange,
  size = "md",
  labelPlacement = "trailing",
  disabled = false,
  readOnly = false,
  required = false,
  name,
  id,
  label,
  description,
  "aria-label": ariaLabel,
  className,
  ...rest
}: SwitchProps) {
  const autoId = useId();
  const controlId = id ?? `silan-switch-${autoId}`;
  const labelId = label ? `${controlId}-label` : undefined;

  const control = (
    <SwitchPrimitive.Root
      ref={ref}
      id={controlId}
      name={name}
      checked={checked}
      defaultChecked={defaultChecked}
      disabled={disabled}
      readOnly={readOnly}
      required={required}
      aria-label={!label ? ariaLabel : undefined}
      aria-labelledby={labelId}
      onCheckedChange={(next) => onCheckedChange?.(next)}
      className={cn(
        "group/switch inline-flex shrink-0 cursor-pointer items-center rounded-full p-0.5 inset-shadow-[0_1px_--theme(--color-black/6%)] transition-all outline-none",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
        "data-unchecked:bg-input data-checked:bg-brand disabled:cursor-not-allowed disabled:opacity-55",
        size === "sm" ? "h-4.5 w-8" : "h-5 w-9",
        !label && className,
      )}
      {...rest}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          "pointer-events-none block rounded-full bg-[var(--color-switch-thumb)] shadow-sm transition-transform duration-150 data-checked:bg-[var(--color-switch-thumb-on)]",
          size === "sm"
            ? "size-3.5 data-checked:translate-x-3.5"
            : "size-4 data-checked:translate-x-4",
        )}
      />
    </SwitchPrimitive.Root>
  );

  if (!label) return control;

  if (labelPlacement === "leading") {
    return (
      <div
        className={cn(
          "flex w-full items-center justify-between gap-3",
          disabled && "cursor-not-allowed opacity-60",
          className,
        )}
      >
        <label
          id={labelId}
          htmlFor={controlId}
          className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 text-[13px] leading-snug text-foreground"
        >
          <span className="font-normal">{label}</span>
          {description ? <span className="text-xs text-muted-foreground">{description}</span> : null}
        </label>
        <div className="shrink-0">{control}</div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "inline-flex items-start gap-2.5",
        disabled && "opacity-60 cursor-not-allowed",
        className,
      )}
    >
      <div className="pt-0.5">{control}</div>
      <label id={labelId} htmlFor={controlId} className="flex cursor-pointer flex-col gap-0.5 text-sm leading-snug text-foreground">
        <span className="font-medium">{label}</span>
        {description ? <span className="text-xs text-muted-foreground">{description}</span> : null}
      </label>
    </div>
  );
}
