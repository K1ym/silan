import type { HTMLAttributes, ReactNode, Ref } from "react";
import { Button, Icon, type ButtonVariant, type IconName } from "../../components/index.ts";
import { cn } from "../../lib/utils.ts";

export type TakeoverBannerMode = "manual_edit_unread" | "revision_conflict" | "interrupted_restart";

export interface TakeoverBannerAction {
  readonly label: string;
  readonly variant?: ButtonVariant;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly onClick: () => void;
}

export interface TakeoverBannerProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  mode: TakeoverBannerMode;
  title: string;
  description: string;
  primaryAction: TakeoverBannerAction;
  secondaryAction?: TakeoverBannerAction;
  compareSlot?: ReactNode;
}

const MODE_META: Readonly<
  Record<
    TakeoverBannerMode,
    { icon: IconName; iconClass: string; defaultPrimaryVariant: ButtonVariant; ariaLabel: string }
  >
> = {
  manual_edit_unread: {
    icon: "pencil",
    iconClass: "text-muted-foreground",
    defaultPrimaryVariant: "primary",
    ariaLabel: "手改尚未重读提示",
  },
  revision_conflict: {
    icon: "layers",
    iconClass: "text-warning-foreground",
    defaultPrimaryVariant: "secondary",
    ariaLabel: "双版本冲突保留提示",
  },
  interrupted_restart: {
    icon: "alert-circle",
    iconClass: "text-warning-foreground",
    defaultPrimaryVariant: "primary",
    ariaLabel: "重启中断断点提示",
  },
};

export function TakeoverBanner({
  ref,
  mode,
  title,
  description,
  primaryAction,
  secondaryAction,
  compareSlot,
  className,
  ...rest
}: TakeoverBannerProps) {
  const meta = MODE_META[mode];

  return (
    <section
      ref={ref}
      role="status"
      aria-label={rest["aria-label"] ?? meta.ariaLabel}
      data-takeover-banner=""
      data-mode={mode}
      className={cn(
        "flex flex-col gap-3 rounded-[14px] border border-border/80 bg-card px-5 py-4 text-foreground shadow-card",
        className,
      )}
      {...rest}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <span className={cn("mt-0.5 inline-flex shrink-0", meta.iconClass)} aria-hidden="true">
            <Icon name={meta.icon} size="sm" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-foreground">{title}</div>
            <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {secondaryAction ? (
            <Button
              size="sm"
              variant={secondaryAction.variant ?? "ghost"}
              disabled={secondaryAction.disabled}
              loading={secondaryAction.loading}
              onClick={secondaryAction.onClick}
            >
              {secondaryAction.label}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant={primaryAction.variant ?? meta.defaultPrimaryVariant}
            disabled={primaryAction.disabled}
            loading={primaryAction.loading}
            onClick={primaryAction.onClick}
          >
            {primaryAction.label}
          </Button>
        </div>
      </div>

      {compareSlot ? <div className="border-t border-border pt-3">{compareSlot}</div> : null}
    </section>
  );
}
