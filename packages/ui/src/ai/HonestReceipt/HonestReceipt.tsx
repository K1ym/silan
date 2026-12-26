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
  const showActionRow = showDefaultReplayLock || recoveryActions.length > 0;

  return (
    <section
      ref={ref}
      aria-label={rest["aria-label"] ?? "两行诚实执行回执"}
      data-honest-receipt=""
      data-receipt-kind={receiptKind}
      data-replay-forbidden={replayForbidden ? "true" : "false"}
      className={cn(
        "overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-xs/5",
        className,
      )}
      {...rest}
    >
      {/* Row 1: Committed truth */}
      <div data-receipt-row="committed" className="flex items-start gap-2.5 px-4 py-3 text-sm leading-snug">
        <span className="mt-0.5 inline-flex shrink-0 text-success-foreground" aria-hidden="true">
          <Icon name="check" size="xs" />
        </span>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-foreground">
          <AiSourceIcon spec={committedSourceIcon} size={16} className="shrink-0" />
          <span>{committedLine}</span>
          {artifactAction ? (
            <button
              type="button"
              className="cursor-pointer text-xs font-medium text-brand-text underline-offset-4 hover:underline"
              onClick={artifactAction.onOpen}
            >
              {artifactAction.label}
            </button>
          ) : null}
        </div>
        {statusTag ? (
          <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
            {statusTag}
          </span>
        ) : null}
      </div>

      {/* Row 2: Remaining / rejected / unknown / interrupted truth */}
      <div
        data-receipt-row="remaining"
        className="flex items-start gap-2.5 border-t border-border bg-muted/35 px-4 py-3 text-sm leading-snug"
      >
        <span className={cn("mt-0.5 inline-flex shrink-0", secondMeta.toneClass)} aria-hidden="true">
          <Icon name={secondMeta.icon} size="xs" />
        </span>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-muted-foreground">
          <AiSourceIcon spec={remainingSourceIcon} size={16} className="shrink-0" />
          <span>{remainingLine}</span>
        </div>
      </div>

      {showActionRow ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-2.5">
          {showDefaultReplayLock ? (
            <Button
              size="sm"
              variant="secondary"
              aria-disabled="true"
              data-replay-lock="true"
              title={replayForbiddenReason ?? "结果尚未确认，禁止盲目重放"}
              leading={<Icon name="lock" size="xs" />}
              className="opacity-60"
            >
              {replayForbiddenLabel}
            </Button>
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
                title={lockedByReplay ? (act.disabledReason ?? replayForbiddenReason ?? "禁止盲目重放") : act.disabledReason}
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

      {replayForbidden && replayForbiddenReason ? (
        <div className="border-t border-border bg-muted/25 px-4 py-2 text-xs text-muted-foreground">
          {replayForbiddenReason}
        </div>
      ) : null}

      {pendingSuspensionSlot ? <div className="border-t border-border p-3.5">{pendingSuspensionSlot}</div> : null}
    </section>
  );
}
