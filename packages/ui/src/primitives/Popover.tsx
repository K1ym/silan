import { forwardRef, type ComponentPropsWithoutRef } from "react";
import {
  Popover as BasePopover,
  type PopoverCloseProps,
  type PopoverDescriptionProps,
  type PopoverPopupProps,
  type PopoverPositionerProps,
  type PopoverRootProps,
  type PopoverTitleProps,
  type PopoverTriggerProps,
} from "@base-ui/react/popover";
import { cn } from "../lib/cn";

export type {
  PopoverRootProps as PopoverProps,
  PopoverTriggerProps,
  PopoverTitleProps,
  PopoverDescriptionProps,
  PopoverCloseProps,
};

export const Popover = BasePopover.Root;
export const PopoverTrigger = BasePopover.Trigger;

export type PopoverContentProps = Omit<PopoverPopupProps, "className"> & {
  side?: PopoverPositionerProps["side"];
  align?: PopoverPositionerProps["align"];
  sideOffset?: PopoverPositionerProps["sideOffset"];
  alignOffset?: PopoverPositionerProps["alignOffset"];
  collisionPadding?: PopoverPositionerProps["collisionPadding"];
  positionerClassName?: string;
  container?: ComponentPropsWithoutRef<typeof BasePopover.Portal>["container"];
  keepMounted?: boolean;
  className?: PopoverPopupProps["className"];
};

/**
 * Porcelain Liquid Glass Popover surface built on `@base-ui/react/popover`.
 * Wraps `Portal`, `Positioner`, and `Popup` with automatic collision handling and SSR safety.
 */
export const PopoverContent = forwardRef<HTMLDivElement, PopoverContentProps>(function PopoverContent(
  {
    side = "bottom",
    align = "center",
    sideOffset = 6,
    alignOffset,
    collisionPadding,
    positionerClassName,
    container,
    keepMounted,
    className,
    children,
    ...props
  },
  ref,
) {
  return (
    <BasePopover.Portal container={container} keepMounted={keepMounted}>
      <BasePopover.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        collisionPadding={collisionPadding}
        className={cn("z-50", positionerClassName)}
      >
        <BasePopover.Popup
          ref={ref}
          data-silan-control="popover"
          className={(state) =>
            cn(
              "mat-glass-chrome anim-pop-in rounded-popover p-3 text-ui text-ink shadow-overlay outline-none",
              typeof className === "function" ? className(state) : className,
            )
          }
          {...props}
        >
          {children}
        </BasePopover.Popup>
      </BasePopover.Positioner>
    </BasePopover.Portal>
  );
});

export const PopoverTitle = forwardRef<HTMLHeadingElement, PopoverTitleProps>(function PopoverTitle(
  { className, ...props },
  ref,
) {
  return (
    <BasePopover.Title
      ref={ref}
      className={(state) =>
        cn(
          "text-ui font-medium leading-heading text-ink",
          typeof className === "function" ? className(state) : className,
        )
      }
      {...props}
    />
  );
});

export const PopoverDescription = forwardRef<HTMLParagraphElement, PopoverDescriptionProps>(
  function PopoverDescription({ className, ...props }, ref) {
    return (
      <BasePopover.Description
        ref={ref}
        className={(state) =>
          cn(
            "mt-1 text-meta leading-ui text-ink-2",
            typeof className === "function" ? className(state) : className,
          )
        }
        {...props}
      />
    );
  },
);

export const PopoverClose = forwardRef<HTMLButtonElement, PopoverCloseProps>(function PopoverClose(
  { className, ...props },
  ref,
) {
  const isCustomRender = props.render !== undefined;
  return (
    <BasePopover.Close
      ref={ref}
      className={(state) =>
        cn(
          !isCustomRender &&
            "inline-flex items-center justify-center rounded-control p-1 text-ink-3 outline-none transition-colors duration-fast hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ring-accent",
          typeof className === "function" ? className(state) : className,
        )
      }
      {...props}
    />
  );
});
