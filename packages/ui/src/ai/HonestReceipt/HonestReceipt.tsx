import { ArrowUpRight } from "lucide-react";
import type { HTMLAttributes, ReactNode, Ref } from "react";
import { Button, Icon, type IconName } from "../../components/index.ts";
import { cn } from "../../lib/utils.ts";
import { AiSourceIcon, type AiSourceIconSpec } from "../SourceIcon/AiSourceIcon.tsx";

export type HonestReceiptKind = "partial" | "rejected" | "outcome_unknown" | "interrupted";

export interface HonestReceiptArtifactAction {
  readonly label: string;
  readonly onOpen: () => void;
}

export interface HonestReceiptRecoveryAction {
  readonly id: string;
  readonly label: string;
  readonly variant?: "secondary" | "ghost" | "primary";
  readonly disabled?: boolean;
  readonly disabledReason?: string;
  readonly isReplay?: boolean;
  readonly onSelect: () => void;
}

export interface HonestReceiptProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  receiptKind: HonestReceiptKind;
  committedLine: string;
  committedSourceIcon?: AiSourceIconSpec | null;
  remainingLine: string;
  remainingSourceIcon?: AiSourceIconSpec | null;
  replayForbidden: boolean;
  replayForbiddenLabel?: string;
  replayForbiddenReason?: string;
  statusTag?: string;
  artifactAction?: HonestReceiptArtifactAction;
  recoveryActions?: readonly HonestReceiptRecoveryAction[];
  pendingSuspensionSlot?: ReactNode;
}

const SECOND_ROW_META: Readonly<Record<HonestReceiptKind, { icon: IconName; toneClass: string }>> = {
  partial: { icon: "alert-circle", toneClass: "text-destructive-foreground" },
  rejected: { icon: "minus", toneClass: "text-muted-foreground" },
  outcome_unknown: { icon: "alert-triangle", toneClass: "text-warning-foreground" },
  interrupted: { icon: "alert-circle", toneClass: "text-warning-foreground" },
};

export function HonestReceipt({
  ref,
  receiptKind,
  committedLine,
  committedSourceIcon,
  remainingLine,
  remainingSourceIcon,
  replayForbidden,
  replayForbiddenLabel = "重放已禁用",
  replayForbiddenReason,
  statusTag,
  artifactAction,
  recoveryActions = [],
  pendingSuspensionSlot,
  className,
  ...rest
}: HonestReceiptProps) {
  const secondMeta = SECOND_ROW_META[receiptKind];
  const hasExplicitReplayAction = recoveryActions.some((act) => act.isReplay);
  const showDefaultReplayLock = replayForbidden && !hasExplicitReplayAction;
  const hasRecoveryButtons = recoveryActions.length > 0;
  const mergeSilentLockFooter = showDefaultReplayLock && !hasRecoveryButtons;

  return (
    <section
      ref={ref}
      aria-label={rest["aria-label"] ?? "两行诚实执行回执"}
      data-honest-receipt=""
      data-receipt-kind={receiptKind}
      data-replay-forbidden={replayForbidden ? "true" : "false"}
      className={cn(
        "flex flex-col overflow-hidden rounded-[14px] border border-border/80 bg-card text-card-foreground shadow-card",
        className,
      )}
      {...rest}
    >
      {/* Row 1: Committed truth + right-aligned unmistakable artifact action */}
      <div
        data-receipt-row="committed"
        className="flex items-start justify-between gap-3 px-5 py-3.5 text-sm leading-snug"
      >
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <span className="mt-0.5 inline-flex shrink-0 text-success-foreground" aria-hidden="true">
            <Icon name="check" size="xs" />
          </span>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-foreground">
            <AiSourceIcon spec={committedSourceIcon} size={16} className="shrink-0" />
            <span>{committedLine}</span>
          </div>
        </div>

        {artifactAction || statusTag ? (
          <div className="flex shrink-0 items-center gap-2.5 pt-0.5">
            {statusTag ? (
              <span className="text-[11px] font-normal text-muted-foreground">{statusTag}</span>
            ) : null}
            {artifactAction ? (
              <button
                type="button"
                className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 text-xs font-medium text-foreground underline decoration-border-strong underline-offset-4 transition-colors hover:decoration-foreground"
                onClick={artifactAction.onOpen}
              >
                <span>{artifactAction.label}</span>
                <ArrowUpRight className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Row 2: Remaining / rejected / unknown / interrupted truth */}
      <div
        data-receipt-row="remaining"
        className="flex flex-1 items-start gap-2.5 border-t border-border/65 bg-surface-subtle/50 px-5 py-3.5 text-sm leading-snug"
      >
        <span className={cn("mt-0.5 inline-flex shrink-0", secondMeta.toneClass)} aria-hidden="true">
          <Icon name={secondMeta.icon} size="xs" />
        </span>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-muted-foreground">
          <AiSourceIcon spec={remainingSourceIcon} size={16} className="shrink-0" />
          <span>{remainingLine}</span>
        </div>
      </div>

      {hasRecoveryButtons ? (
        <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-border/70 bg-card-footer px-5 py-3">
          {showDefaultReplayLock ? (
            <span
              data-replay-lock="true"
              title={replayForbiddenReason ?? "结果尚未确认，禁止盲目重放"}
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
            >
              <Icon name="lock" size="xs" />
              <span>{replayForbiddenLabel}</span>
            </span>
          ) : null}

          {recoveryActions.map((act) => {
            const lockedByReplay = replayForbidden && Boolean(act.isReplay);
            const isLocked = lockedByReplay || Boolean(act.disabled);
            return (
              <Button
                key={act.id}
                size="sm"
                variant={act.variant ?? "secondary"}
                aria-disabled={isLocked ? "true" : undefined}
                data-replay-lock={lockedByReplay ? "true" : undefined}
                title={
                  lockedByReplay
                    ? (act.disabledReason ?? replayForbiddenReason ?? "禁止盲目重放")
                    : act.disabledReason
                }
                leading={lockedByReplay ? <Icon name="lock" size="xs" /> : undefined}
                className={lockedByReplay ? "opacity-60" : undefined}
                onClick={isLocked ? undefined : act.onSelect}
              >
                {lockedByReplay ? replayForbiddenLabel : act.label}
              </Button>
            );
          })}
        </div>
      ) : null}

      {mergeSilentLockFooter ? (
        <div
          data-replay-lock="true"
          className="mt-auto flex items-center gap-1.5 border-t border-border/70 bg-card-footer px-5 py-2.5 text-xs text-muted-foreground"
        >
          <Icon name="lock" size="xs" className="shrink-0 text-muted-foreground/80" />
          <span>
            {replayForbiddenLabel}
            {replayForbiddenReason ? ` · ${replayForbiddenReason}` : ""}
          </span>
        </div>
      ) : replayForbidden && replayForbiddenReason ? (
        <div className="mt-auto border-t border-border/70 bg-card-footer px-5 py-2.5 text-xs text-muted-foreground">
          {replayForbiddenReason}
        </div>
      ) : null}

      {pendingSuspensionSlot ? (
        <div className="border-t border-border p-3.5">{pendingSuspensionSlot}</div>
      ) : null}
    </section>
  );
}
