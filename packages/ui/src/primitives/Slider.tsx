import type { ReactNode } from "react";
import { Slider as BaseSlider } from "@base-ui/react/slider";
import { cn } from "../lib/cn";

export type SliderValueType = number | readonly [number, number];

export interface SliderProps<T extends SliderValueType = number> {
  value?: T;
  defaultValue?: T;
  onValueChange?: (value: T) => void;
  onValueCommitted?: (value: T) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  label?: ReactNode;
  ariaLabel?: string;
  showValue?: boolean;
  formatValue?: (v: number) => string;
  name?: string;
  className?: string;
}

const THUMB_CLASS =
  "size-3.5 rounded-full border border-accent bg-surface shadow-thumb outline-none transition-transform duration-micro hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring-accent has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring-accent data-[dragging]:scale-115 data-[dragging]:ring-2 data-[dragging]:ring-ring-accent";

/**
 * Headless Silan Slider primitive wrapping `@base-ui/react/slider`.
 * Slim 4px recessed rail with Forget-Me-Not Cobalt fill and precision 14px porcelain thumb.
 */
export function Slider<T extends SliderValueType = number>({
  value,
  defaultValue,
  onValueChange,
  onValueCommitted,
  min = 0,
  max = 100,
  step = 1,
  disabled = false,
  label,
  ariaLabel,
  showValue = false,
  formatValue,
  name,
  className,
}: SliderProps<T>) {
  const isRange = Array.isArray(value) || Array.isArray(defaultValue);
  const resolvedAriaLabel =
    ariaLabel ?? (typeof label === "string" ? label : undefined);

  const getThumbAriaLabel = resolvedAriaLabel
    ? (index: number) =>
        isRange
          ? `${resolvedAriaLabel} ${index === 0 ? "下限" : "上限"}`
          : resolvedAriaLabel
    : undefined;

  return (
    <BaseSlider.Root<number | readonly number[]>
      value={value}
      defaultValue={defaultValue}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      name={name}
      onValueChange={
        onValueChange ? (next) => onValueChange(next as T) : undefined
      }
      onValueCommitted={
        onValueCommitted ? (next) => onValueCommitted(next as T) : undefined
      }
      data-silan-control="slider"
      className={cn(
        "flex w-full flex-col gap-1.5 data-[disabled]:opacity-50",
        className,
      )}
    >
      {(label != null || showValue) && (
        <div className="flex items-center justify-between gap-2">
          {label != null ? (
            <BaseSlider.Label className="text-ui font-medium text-ink">
              {label}
            </BaseSlider.Label>
          ) : (
            <span />
          )}
          {showValue && (
            <BaseSlider.Value className="font-mono text-meta font-normal text-ink-3 tabular-nums">
              {(formattedValues, rawValues) => {
                if (formatValue) {
                  return rawValues.length > 1
                    ? `${formatValue(rawValues[0] ?? min)} – ${formatValue(rawValues[1] ?? max)}`
                    : formatValue(rawValues[0] ?? min);
                }
                return formattedValues.join(" – ");
              }}
            </BaseSlider.Value>
          )}
        </div>
      )}

      <BaseSlider.Control className="flex w-full cursor-pointer touch-none select-none items-center py-2 max-sm:min-h-10 data-[disabled]:cursor-not-allowed">
        <BaseSlider.Track className="h-1 w-full rounded-full bg-line-strong">
          <BaseSlider.Indicator className="rounded-full bg-accent" />
          <BaseSlider.Thumb
            index={0}
            getAriaLabel={getThumbAriaLabel}
            className={THUMB_CLASS}
          />
          {isRange && (
            <BaseSlider.Thumb
              index={1}
              getAriaLabel={getThumbAriaLabel}
              className={THUMB_CLASS}
            />
          )}
        </BaseSlider.Track>
      </BaseSlider.Control>
    </BaseSlider.Root>
  );
}
