import { createContext, useContext, type ReactNode } from "react";
import { Accordion as BaseAccordion } from "@base-ui/react/accordion";
import { CaretRight } from "../icons";
import { cn } from "../lib/cn";
import { useSilanReducedMotion } from "./SilanMotionProvider";

export type AccordionVariant = "divided" | "bordered" | "flush";

const AccordionVariantContext = createContext<AccordionVariant>("divided");

export interface AccordionProps<Value = string>
  extends Omit<BaseAccordion.Root.Props<Value>, "className"> {
  variant?: AccordionVariant;
  className?: string;
}

/**
 * Architectural hairline-divided Accordion wrapping `@base-ui/react/accordion`.
 * Supports single or multiple open panels and honors `useSilanReducedMotion()`.
 */
export function Accordion<Value = string>({
  variant = "divided",
  className,
  children,
  ...props
}: AccordionProps<Value>) {
  return (
    <AccordionVariantContext.Provider value={variant}>
      <BaseAccordion.Root
        data-silan-control="accordion"
        data-variant={variant}
        className={cn(
          "flex flex-col divide-y divide-line-soft",
          variant === "divided" && "border-y border-line-soft",
          variant === "bordered" && "overflow-hidden rounded-card border border-line bg-surface",
          className,
        )}
        {...props}
      >
        {children}
      </BaseAccordion.Root>
    </AccordionVariantContext.Provider>
  );
}

export interface AccordionItemProps extends Omit<BaseAccordion.Item.Props, "className"> {
  className?: string;
}

export function AccordionItem({ className, ...props }: AccordionItemProps) {
  return (
    <BaseAccordion.Item
      data-silan-control="accordion-item"
      className={cn("min-w-0", className)}
      {...props}
    />
  );
}

export interface AccordionTriggerProps extends Omit<BaseAccordion.Trigger.Props, "className"> {
  leadingIcon?: ReactNode;
  subtitle?: ReactNode;
  trailing?: ReactNode;
  indicatorPosition?: "right" | "left";
  headerClassName?: string;
  className?: string;
}

export function AccordionTrigger({
  leadingIcon,
  subtitle,
  trailing,
  indicatorPosition = "right",
  headerClassName,
  className,
  children,
  ...props
}: AccordionTriggerProps) {
  const variant = useContext(AccordionVariantContext);
  const reducedMotion = useSilanReducedMotion();

  const caret = (
    <CaretRight
      size={13}
      aria-hidden="true"
      className={cn(
        "shrink-0 text-ink-3 group-data-[panel-open]/acc-trigger:rotate-90 group-data-[panel-open]/acc-trigger:text-ink",
        !reducedMotion && "transition-transform duration-fast ease-out",
      )}
    />
  );

  return (
    <BaseAccordion.Header className={cn("flex", headerClassName)}>
      <BaseAccordion.Trigger
        data-silan-control="accordion-trigger"
        className={cn(
          "group/acc-trigger flex w-full cursor-pointer items-center justify-between gap-3 text-left outline-none transition-colors duration-fast",
          "text-ui font-medium text-ink-2 hover:text-ink",
          "data-[panel-open]:text-ink data-[disabled]:pointer-events-none data-[disabled]:opacity-45",
          variant === "bordered"
            ? "px-4 py-3 hover:bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring-accent"
            : "rounded-control py-3 focus-visible:ring-2 focus-visible:ring-ring-accent",
          className,
        )}
        {...props}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {indicatorPosition === "left" && caret}
          {leadingIcon && (
            <span aria-hidden="true" className="inline-flex shrink-0 items-center text-ink-3">
              {leadingIcon}
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate">{children}</span>
            {subtitle && (
              <span className="mt-0.5 block truncate text-meta font-normal text-ink-3">
                {subtitle}
              </span>
            )}
          </span>
        </span>
        {(trailing || indicatorPosition === "right") && (
          <span className="inline-flex shrink-0 items-center gap-2">
            {trailing}
            {indicatorPosition === "right" && caret}
          </span>
        )}
      </BaseAccordion.Trigger>
    </BaseAccordion.Header>
  );
}

export interface AccordionContentProps extends Omit<BaseAccordion.Panel.Props, "className"> {
  className?: string;
  innerClassName?: string;
}

export function AccordionContent({
  className,
  innerClassName,
  children,
  ...props
}: AccordionContentProps) {
  const variant = useContext(AccordionVariantContext);
  const reducedMotion = useSilanReducedMotion();

  return (
    <BaseAccordion.Panel
      data-silan-control="accordion-content"
      className={cn(
        "h-[var(--accordion-panel-height)] overflow-hidden text-ui leading-prose text-ink-2",
        !reducedMotion &&
          "transition-[height,opacity] duration-base ease-out data-[starting-style]:h-0 data-[starting-style]:opacity-0 data-[ending-style]:h-0 data-[ending-style]:opacity-0",
        className,
      )}
      {...props}
    >
      <div className={cn(variant === "bordered" ? "px-4 pb-3.5 pt-0.5" : "pb-3.5 pt-0.5", innerClassName)}>
        {children}
      </div>
    </BaseAccordion.Panel>
  );
}
