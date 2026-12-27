import type { HTMLAttributes, KeyboardEvent, ReactNode, Ref } from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Badge, Button, Icon, Kbd, Select, type IconName, type SelectTriggerTone } from "../../components/index.ts";
import { cn } from "../../lib/utils.ts";
import { AiSourceIcon, type AiSourceIconSpec } from "../SourceIcon/AiSourceIcon.tsx";

export type ApprovalDecisionState = "pending" | "in_flight" | "settled" | "stale" | "rejected";

export type ApprovalTermOverridePreset =
  | "once_this_turn"
  | "today"
  | "7d"
  | "30d"
  | "custom_date"
  | "until_revoked";

export type ApprovalIrreversibleActionKind =
  | "external_send"
  | "payment"
  | "subscription"
  | "budget_increase"
  | "public_publish"
  | "irreversible_other";

export type ApprovalRecurrence = "one_time" | "recurring" | "none";

/**
 * Pure UI projection of C-3 ApprovalTimeHorizonSchema (zero dependency on packages/contracts).
 * Model runtime quota/budget caps are intentionally hidden from daily collaboration cards;
 * only Card 4 preserves real user business transaction amounts (`amountDisplay` + `recurrence`).
 */
export type ApprovalTimeHorizon =
  | {
      readonly kind: "once_this_turn";
      readonly scopeLabel?: string;
      readonly targetCount?: number;
    }
  | {
      readonly kind: "finite";
      readonly expiresAtMs?: number;
      readonly durationMs?: number;
    }
  | {
      readonly kind: "until_revoked";
    }
  | {
      readonly kind: "irreversible_immediate";
      readonly actionKind: ApprovalIrreversibleActionKind;
      readonly recipientOrTarget?: string;
      readonly serviceLabel?: string;
      readonly amountDisplay?: string;
      readonly recurrence?: ApprovalRecurrence;
      readonly recurrenceLabel?: string;
      readonly taintedByExternalInput?: boolean;
      readonly taintedNote?: string;
    };

export type ApprovalCardVariant = "card" | "slip";

export interface ApprovalCardProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  fiberId: string;
  decisionState: ApprovalDecisionState;
  horizon: ApprovalTimeHorizon;
  /** "card" renders full 4-tier approval card; "slip" renders Route A compact inline confirmation bar. */
  variant?: ApprovalCardVariant;
  /** Renders frosted floating control chrome when variant="slip" floats above document prose. */
  floating?: boolean;
  /** Optional undo callback rendered as an underlined "撤回" link on settled receipt. */
  onUndo?: () => void;
  undoLabel?: string;
  /** Cards 1–3 may opt in to 6-preset in-place override; Card 4 is permanently locked false. */
  allowInPlaceTermOverride?: boolean;
  allowedTermOverridePresets?: readonly ApprovalTermOverridePreset[];
  proposedPreset?: ApprovalTermOverridePreset;
  selectedPreset?: ApprovalTermOverridePreset;
  customExpiresAtMs?: number;
  isTermEdited?: boolean;
  /** Optional deterministic base date (`YYYY-MM-DD`) for computing relative expiry labels. */
  referenceDateIso?: string;
  /** Optional external service 16px source icon (silent-hide when absent or failed). */
  sourceIcon?: AiSourceIconSpec | null;
  question: string;
  /** Optional custom boundary summary for the initial unedited horizon. */
  boundarySummary?: string;
  detailsLabel?: string;
  collapseDetailsLabel?: string;
  detailsSlot?: ReactNode;
  settledSummary?: string;
  cancelLabel?: string;
  approveOnceLabel?: string;
  confirmLabel?: string;
  tierMetaLabel?: string;
  onTermOverrideChange?: (preset: ApprovalTermOverridePreset, customExpiresAtMs?: number) => void;
  onApprove: () => void;
  onApproveOnceFallback?: () => void;
  onReject: () => void;
}

const DEFAULT_PRESETS: readonly ApprovalTermOverridePreset[] = [
  "once_this_turn",
  "today",
  "7d",
  "30d",
  "custom_date",
  "until_revoked",
];

function getTodayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseIsoDateUtc(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));
  if (Number.isNaN(dt.getTime())) return null;
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null;
  return dt;
}

function formatUtcIsoDate(ms: number): string {
  const dt = new Date(ms);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatUtcChineseMonthDay(ms: number): string {
  const dt = new Date(ms);
  return `${dt.getUTCMonth() + 1} 月 ${dt.getUTCDate()} 日`;
}

function addUtcDays(baseIso: string, days: number): { iso: string; md: string; ms: number } {
  const base = parseIsoDateUtc(baseIso) ?? parseIsoDateUtc(getTodayIsoDate())!;
  const ms = base.getTime() + days * 86_400_000;
  return {
    iso: formatUtcIsoDate(ms),
    md: formatUtcChineseMonthDay(ms),
    ms,
  };
}

function inferDefaultPreset(horizon: ApprovalTimeHorizon): ApprovalTermOverridePreset {
  if (horizon.kind === "once_this_turn") return "once_this_turn";
  if (horizon.kind === "until_revoked") return "until_revoked";
  if (horizon.kind === "finite") {
    if (horizon.durationMs && horizon.durationMs <= 86_400_000) return "today";
    if (horizon.durationMs && horizon.durationMs >= 25 * 86_400_000) return "30d";
    return "7d";
  }
  return "once_this_turn";
}

interface PresetDisplayConfig {
  icon: IconName;
  tone: SelectTriggerTone;
  badgeTone: "neutral" | "accent" | "warning";
  topLabel: string;
  subtitle: string;
  confirmVerb: string;
  showOnceFallback: boolean;
  isOneShot: boolean;
}

function resolvePresetConfig(
  preset: ApprovalTermOverridePreset,
  referenceDateIso: string,
  customDateIso: string,
  finiteExpiresAtMs?: number,
): PresetDisplayConfig {
  if (preset === "once_this_turn") {
    return {
      icon: "circle-dot",
      tone: "neutral",
      badgeTone: "neutral",
      topLabel: "仅限本次",
      subtitle: "完成后自动失效，不开启目录权限。",
      confirmVerb: "同意本次",
      showOnceFallback: false,
      isOneShot: true,
    };
  }
  if (preset === "today") {
    return {
      icon: "calendar",
      tone: "accent",
      badgeTone: "accent",
      topLabel: "今天内有效 · 至 23:59 到期",
      subtitle: "至今日 23:59 自动恢复询问，仅限此目录整理，可随时撤销。",
      confirmVerb: "授权至今日结束",
      showOnceFallback: true,
      isOneShot: false,
    };
  }
  if (preset === "7d") {
    const target = finiteExpiresAtMs
      ? { iso: formatUtcIsoDate(finiteExpiresAtMs), md: formatUtcChineseMonthDay(finiteExpiresAtMs) }
      : addUtcDays(referenceDateIso, 7);
    return {
      icon: "calendar",
      tone: "accent",
      badgeTone: "accent",
      topLabel: `7 天内有效 · 至 ${target.md}到期`,
      subtitle: `至 ${target.iso} 自动恢复询问，仅限此目录整理，可随时撤销。`,
      confirmVerb: "授权 7 天",
      showOnceFallback: true,
      isOneShot: false,
    };
  }
  if (preset === "30d") {
    const target = addUtcDays(referenceDateIso, 30);
    return {
      icon: "calendar",
      tone: "accent",
      badgeTone: "accent",
      topLabel: `30 天内有效 · 至 ${target.md}到期`,
      subtitle: `至 ${target.iso} 自动恢复询问，仅限此目录整理，可随时撤销。`,
      confirmVerb: "授权 30 天",
      showOnceFallback: true,
      isOneShot: false,
    };
  }
  if (preset === "custom_date") {
    const parsed = parseIsoDateUtc(customDateIso);
    const fallback = addUtcDays(referenceDateIso, 14);
    const iso = parsed ? formatUtcIsoDate(parsed.getTime()) : fallback.iso;
    const md = parsed ? formatUtcChineseMonthDay(parsed.getTime()) : fallback.md;
    return {
      icon: "calendar",
      tone: "accent",
      badgeTone: "accent",
      topLabel: `自定义有效期 · 至 ${md}到期`,
      subtitle: `至 ${iso} 自动恢复询问，仅限此目录整理，可随时撤销。`,
      confirmVerb: `授权至 ${md}`,
      showOnceFallback: true,
      isOneShot: false,
    };
  }
  return {
    icon: "repeat",
    tone: "warning",
    badgeTone: "warning",
    topLabel: "持续有效 · 直到你撤销",
    subtitle: "无自动到期日，不含对外发送或付款，可随时在「隐私与权限」撤销。",
    confirmVerb: "持续授权",
    showOnceFallback: true,
    isOneShot: false,
  };
}

function formatRecurrenceCopy(recurrence?: ApprovalRecurrence, customLabel?: string): string {
  if (customLabel) return customLabel;
  if (recurrence === "one_time") return "单次操作，无续费";
  if (recurrence === "recurring") return "周期扣款，自动续费";
  return "";
}

function defaultSettledCopy(state: ApprovalDecisionState, isIrreversible: boolean): string {
  if (state === "stale") return "这项确认已在另一处处理或前提已变更，无需重复操作。";
  if (state === "rejected") {
    return isIrreversible ? "已保留草稿，未执行外部发送。" : "已取消本次请求，未修改目录或开启权限。";
  }
  return "已确认并交由后台处理。";
}

/**
 * Four-tier permission & external-action confirmation card (receipts-approval-live.md §2, C-3).
 * - Zero traffic-light pills, zero colored banners, zero model runtime cost/quota numbers.
 * - Cards 1–3 support 6-preset concentric in-place override with 0ms synchronized UI updates.
 * - Card 4 locks out override & Enter shortcut, preserves real transaction amount, and uses
 *   locked #A2 = A single Cerulean accent primary confirm button with 0ms anti-double-click lock.
 */
export function ApprovalCard({
  ref,
  fiberId,
  decisionState,
  horizon,
  variant = "card",
  floating = false,
  onUndo,
  undoLabel = "撤回",
  allowInPlaceTermOverride = false,
  allowedTermOverridePresets = DEFAULT_PRESETS,
  proposedPreset: proposedPresetProp,
  selectedPreset: controlledPreset,
  customExpiresAtMs,
  isTermEdited: isTermEditedProp,
  referenceDateIso: referenceDateIsoProp,
  sourceIcon,
  question,
  boundarySummary,
  detailsLabel,
  collapseDetailsLabel,
  detailsSlot,
  settledSummary,
  cancelLabel,
  approveOnceLabel = "仅本次",
  confirmLabel,
  tierMetaLabel,
  onTermOverrideChange,
  onApprove,
  onApproveOnceFallback,
  onReject,
  className,
  onKeyDown,
  ...rest
}: ApprovalCardProps) {
  const detailsId = useId();
  const dateInputId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const dateInputRef = useRef<HTMLInputElement | null>(null);
  const referenceDateIso = useMemo(() => referenceDateIsoProp ?? getTodayIsoDate(), [referenceDateIsoProp]);

  const isIrreversible = horizon.kind === "irreversible_immediate";
  const canOverride = !isIrreversible && allowInPlaceTermOverride && decisionState === "pending";
  const proposedPreset = proposedPresetProp ?? inferDefaultPreset(horizon);

  const isPresetControlled = controlledPreset !== undefined;
  const [uncontrolledPreset, setUncontrolledPreset] = useState<ApprovalTermOverridePreset>(proposedPreset);
  const effectivePreset = isPresetControlled ? controlledPreset : uncontrolledPreset;

  const [customDateIso, setCustomDateIso] = useState<string>(() =>
    customExpiresAtMs ? formatUtcIsoDate(customExpiresAtMs) : addUtcDays(referenceDateIso, 14).iso,
  );
  const [draftDateIso, setDraftDateIso] = useState<string>(customDateIso);
  const [customDateOpen, setCustomDateOpen] = useState(false);
  const [customDateError, setCustomDateError] = useState<string | null>(null);
  const [prevPresetBeforeCustom, setPrevPresetBeforeCustom] = useState<ApprovalTermOverridePreset>(proposedPreset);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<"approve" | "reject" | "once_fallback" | null>(null);
  const prevFiberIdRef = useRef<string>(fiberId);

  useEffect(() => {
    if (customExpiresAtMs !== undefined) {
      const nextIso = formatUtcIsoDate(customExpiresAtMs);
      setCustomDateIso(nextIso);
      setDraftDateIso(nextIso);
    }
  }, [customExpiresAtMs]);

  // Reset all transient card state whenever fiberId switches to a new confirmation fiber
  useEffect(() => {
    if (prevFiberIdRef.current !== fiberId) {
      prevFiberIdRef.current = fiberId;
      setPendingAction(null);
      setDetailsOpen(false);
      setCustomDateOpen(false);
      setCustomDateError(null);
      setUncontrolledPreset(proposedPreset);
      setPrevPresetBeforeCustom(proposedPreset);
      const resetIso = customExpiresAtMs ? formatUtcIsoDate(customExpiresAtMs) : addUtcDays(referenceDateIso, 14).iso;
      setCustomDateIso(resetIso);
      setDraftDateIso(resetIso);
    }
  }, [fiberId, proposedPreset, customExpiresAtMs, referenceDateIso]);

  // Clear local pending action once backend decisionState moves out of pending
  useEffect(() => {
    if (decisionState !== "pending") {
      setPendingAction(null);
      setCustomDateOpen(false);
    }
  }, [decisionState]);

  const isEdited = isTermEditedProp ?? (!isIrreversible && effectivePreset !== proposedPreset);
  const finiteMs = horizon.kind === "finite" && !isEdited ? horizon.expiresAtMs : undefined;
  const presetCfg = useMemo(
    () => resolvePresetConfig(effectivePreset, referenceDateIso, customDateIso, finiteMs),
    [effectivePreset, referenceDateIso, customDateIso, finiteMs],
  );

  const isLocked = decisionState !== "pending" || pendingAction !== null;
  const isInFlight = decisionState === "in_flight" || pendingAction !== null;

  const presetOptions = useMemo(() => {
    const allowed = new Set(allowedTermOverridePresets);
    const allPrimary: ReadonlyArray<{ value: ApprovalTermOverridePreset; label: string; desc?: string }> = [
      { value: "once_this_turn", label: "仅限本次" },
      { value: "today", label: "今天内", desc: "今日 23:59 到期" },
      { value: "7d", label: "7 天内", desc: proposedPreset === "7d" ? "模型建议" : undefined },
      { value: "30d", label: "30 天内" },
      { value: "custom_date", label: "自定义到期日…" },
    ];
    const primary = allPrimary.filter((opt) => allowed.has(opt.value));
    const hasUntilRevoked = allowed.has("until_revoked");
    return { primary, hasUntilRevoked };
  }, [allowedTermOverridePresets, proposedPreset]);

  const selectItemsMap = useMemo<Record<string, string>>(
    () => ({
      once_this_turn: "仅限本次",
      today: "今天内有效 · 至 23:59 到期",
      "7d": resolvePresetConfig("7d", referenceDateIso, customDateIso, finiteMs).topLabel,
      "30d": resolvePresetConfig("30d", referenceDateIso, customDateIso).topLabel,
      custom_date: resolvePresetConfig("custom_date", referenceDateIso, customDateIso).topLabel,
      until_revoked: "持续有效 · 直到你撤销",
    }),
    [referenceDateIso, customDateIso, finiteMs],
  );

  const openCustomDateEditor = () => {
    if (isIrreversible || isLocked) return;
    if (effectivePreset !== "custom_date") {
      setPrevPresetBeforeCustom(effectivePreset);
    }
    setDraftDateIso(customDateIso);
    setCustomDateError(null);
    setCustomDateOpen(true);
    setTimeout(() => dateInputRef.current?.focus(), 0);
  };

  const handlePresetChange = (nextVal: string) => {
    const nextPreset = nextVal as ApprovalTermOverridePreset;
    if (nextPreset === "custom_date") {
      openCustomDateEditor();
      return;
    }
    setCustomDateOpen(false);
    setCustomDateError(null);
    if (!isPresetControlled) setUncontrolledPreset(nextPreset);
    onTermOverrideChange?.(nextPreset);
  };

  const handleApplyCustomDate = () => {
    const parsed = parseIsoDateUtc(draftDateIso);
    const minDate = parseIsoDateUtc(referenceDateIso);
    if (!parsed || (minDate && parsed.getTime() <= minDate.getTime())) {
      setCustomDateError(`请选择晚于 ${referenceDateIso} 的有效到期日。`);
      dateInputRef.current?.focus();
      return;
    }
    setCustomDateIso(draftDateIso);
    setCustomDateError(null);
    setCustomDateOpen(false);
    if (!isPresetControlled) setUncontrolledPreset("custom_date");
    onTermOverrideChange?.("custom_date", parsed.getTime());
    triggerRef.current?.focus();
  };

  const handleCancelCustomDate = () => {
    setCustomDateOpen(false);
    setCustomDateError(null);
    if (!isPresetControlled && effectivePreset === "custom_date") {
      setUncontrolledPreset(prevPresetBeforeCustom);
    }
    triggerRef.current?.focus();
  };

  const triggerGuardedAction = (
    kind: "approve" | "reject" | "once_fallback",
    action: () => void,
  ) => {
    if (isLocked) return;
    setPendingAction(kind);
    action();
  };

  const handleCardKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || isLocked || customDateOpen) return;

    const target = event.target as HTMLElement | null;
    const tag = target?.tagName?.toLowerCase();
    const isInteractiveTarget =
      tag === "button" || tag === "input" || tag === "textarea" || tag === "select" || tag === "a";

    if (event.key === "Escape") {
      event.preventDefault();
      triggerGuardedAction("reject", onReject);
      return;
    }

    // Card 4 (irreversible_immediate) strictly forbids Enter shortcut submission!
    if (event.key === "Enter" && !isIrreversible && presetCfg.isOneShot && !isInteractiveTarget) {
      event.preventDefault();
      triggerGuardedAction("approve", onApprove);
    }
  };

  const resolvedDetailsLabel = detailsLabel ?? (isIrreversible ? "查看邮件正文" : "查看详情");
  const resolvedCollapseLabel = collapseDetailsLabel ?? (isIrreversible ? "收起正文" : "收起详情");
  const resolvedCancelLabel = cancelLabel ?? (isIrreversible ? "保留草稿" : "取消");
  const resolvedConfirmLabel = confirmLabel ?? (isIrreversible ? "立即发送" : presetCfg.confirmVerb);
  const showCancelShortcut = isIrreversible || presetCfg.isOneShot;
  const showConfirmShortcut = !isIrreversible && presetCfg.isOneShot;
  const showOnceFallback = !isIrreversible && presetCfg.showOnceFallback && Boolean(onApproveOnceFallback);

  const effectiveSubCopy =
    !isIrreversible && boundarySummary && !isEdited ? boundarySummary : presetCfg.subtitle;

  if (variant === "slip") {
    const approveLoading =
      pendingAction === "approve" || (decisionState === "in_flight" && pendingAction === null);
    const rejectLoading = pendingAction === "reject";
    const isPendingSlip = decisionState === "pending" || decisionState === "in_flight";

    if (!isPendingSlip) {
      return (
        <article
          ref={ref}
          aria-label={rest["aria-label"] ?? question}
          data-approval-card=""
          data-variant="slip"
          data-fiber-id={fiberId}
          data-horizon-kind={horizon.kind}
          data-decision-state={decisionState}
          data-approval-settled=""
          className={cn(
            "flex flex-wrap items-center justify-between gap-2 rounded-xl px-1 py-1.5 text-[13px] text-muted-foreground",
            className,
          )}
          {...rest}
        >
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={cn(
                "inline-flex shrink-0",
                decisionState === "settled" ? "text-success-foreground" : "text-muted-foreground",
              )}
            >
              <Icon name={decisionState === "settled" ? "check" : "minus"} size="xs" />
            </span>
            <span className="tabular-nums text-foreground/90">
              {settledSummary ?? defaultSettledCopy(decisionState, isIrreversible)}
            </span>
          </span>
          {onUndo && decisionState === "settled" ? (
            <button
              type="button"
              data-approval-action="undo"
              onClick={onUndo}
              className="cursor-pointer text-xs font-medium text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {undoLabel}
            </button>
          ) : null}
        </article>
      );
    }

    return (
      <article
        ref={ref}
        aria-label={rest["aria-label"] ?? question}
        data-approval-card=""
        data-variant="slip"
        data-fiber-id={fiberId}
        data-horizon-kind={horizon.kind}
        data-effective-preset={isIrreversible ? "irreversible_immediate" : effectivePreset}
        data-decision-state={isInFlight ? "in_flight" : decisionState}
        className={cn(
          "flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3 text-card-foreground",
          floating ? "silan-liquid-glass" : "border border-border bg-card shadow-card",
          className,
        )}
        onKeyDown={handleCardKeyDown}
        {...rest}
      >
        <div className="flex min-w-44 flex-1 flex-col gap-0.5">
          <span className="text-[14px] font-medium leading-snug text-foreground">{question}</span>
          {boundarySummary ? (
            <span className="truncate text-xs text-muted-foreground">{boundarySummary}</span>
          ) : null}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            loading={rejectLoading}
            aria-disabled={isInFlight && !rejectLoading ? "true" : undefined}
            data-approval-action="reject"
            onClick={() => triggerGuardedAction("reject", onReject)}
          >
            {cancelLabel ?? "跳过"}
          </Button>
          <Button
            variant="accent"
            size="sm"
            loading={approveLoading}
            aria-disabled={isInFlight && !approveLoading ? "true" : undefined}
            data-approval-action="approve"
            onClick={() => triggerGuardedAction("approve", onApprove)}
          >
            {confirmLabel ?? "允许本次"}
          </Button>
        </div>
      </article>
    );
  }

  return (
    <article
      ref={ref}
      aria-label={rest["aria-label"] ?? question}
      data-approval-card=""
      data-fiber-id={fiberId}
      data-horizon-kind={horizon.kind}
      data-effective-preset={isIrreversible ? "irreversible_immediate" : effectivePreset}
      data-decision-state={isInFlight ? "in_flight" : decisionState}
      data-term-edited={isEdited ? "true" : undefined}
      className={cn(
        "relative flex flex-col overflow-hidden rounded-[14px] border border-border/80 bg-card text-card-foreground shadow-card",
        className,
      )}
      onKeyDown={handleCardKeyDown}
      {...rest}
    >
      <div className="flex flex-1 flex-col gap-3 p-5">
      {/* Row 1: Pure-text semantic time-horizon eyebrow or inline-ghost 6-preset selector */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {isIrreversible ? (
            <Badge
              variant="plain"
              tone="danger"
              size="md"
              leading={<Icon name="alert-circle" size="sm" />}
            >
              立即发出 · 无法撤回
            </Badge>
          ) : canOverride ? (
            <Select.Root
              value={effectivePreset}
              onValueChange={handlePresetChange}
              disabled={isLocked}
              items={selectItemsMap}
            >
              <Select.Trigger
                ref={triggerRef}
                triggerVariant="inline-ghost"
                tone={presetCfg.tone}
                aria-label={`调整授权期限：${presetCfg.topLabel}`}
                leading={<Icon name={presetCfg.icon} size="sm" />}
                className="-ml-2"
              >
                <span className="tabular-nums">{presetCfg.topLabel}</span>
              </Select.Trigger>
              <Select.Portal>
                <Select.Content className="min-w-56">
                  {presetOptions.primary.map((opt) => (
                    <Select.Item key={opt.value} value={opt.value} description={opt.desc}>
                      {opt.label}
                    </Select.Item>
                  ))}
                  {presetOptions.hasUntilRevoked ? (
                    <>
                      <Select.Separator />
                      <Select.Item value="until_revoked" className="text-warning-foreground">
                        持续有效，直到你撤销
                      </Select.Item>
                    </>
                  ) : null}
                </Select.Content>
              </Select.Portal>
            </Select.Root>
          ) : (
            <Badge
              variant="plain"
              tone={presetCfg.badgeTone}
              size="md"
              leading={<Icon name={presetCfg.icon} size="sm" />}
            >
              {presetCfg.topLabel}
            </Badge>
          )}

          {!isIrreversible && isEdited ? (
            <span
              data-term-edited-badge=""
              className="rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-medium text-brand-text"
            >
              已调整
            </span>
          ) : null}

          {!isIrreversible && canOverride && effectivePreset === "custom_date" && !customDateOpen ? (
            <button
              type="button"
              data-edit-custom-date=""
              className="cursor-pointer text-xs font-medium text-brand-text underline-offset-4 hover:underline"
              onClick={openCustomDateEditor}
            >
              修改日期
            </button>
          ) : null}
        </div>

        {tierMetaLabel ? <span className="text-xs text-muted-foreground">{tierMetaLabel}</span> : null}
      </div>

      {/* Optional inline custom expiry date editor for preset="custom_date" */}
      {customDateOpen && !isIrreversible ? (
        <div
          data-custom-date-editor=""
          className="flex flex-col gap-2 rounded-xl border border-border bg-muted/45 p-3"
        >
          <label htmlFor={dateInputId} className="text-xs font-medium text-muted-foreground">
            选择授权到期日（到期后自动恢复逐次确认）
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={dateInputRef}
              id={dateInputId}
              type="date"
              value={draftDateIso}
              min={addUtcDays(referenceDateIso, 1).iso}
              className="h-7 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
              onChange={(event) => {
                setDraftDateIso(event.target.value);
                setCustomDateError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  handleApplyCustomDate();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  handleCancelCustomDate();
                }
              }}
            />
            <Button size="sm" variant="primary" onClick={handleApplyCustomDate}>
              应用到期日
            </Button>
            <Button size="sm" variant="ghost" onClick={handleCancelCustomDate}>
              取消
            </Button>
          </div>
          {customDateError ? (
            <div role="alert" className="text-xs font-medium text-destructive-foreground">
              {customDateError}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Row 2: Main approval question */}
      <h3 className="m-0 text-[15px] font-semibold leading-snug tracking-tight text-foreground">
        {question}
      </h3>

      {/* Row 3: Boundary & facts */}
      {isIrreversible ? (
        <p className="m-0 flex flex-wrap items-center justify-between gap-2 text-xs leading-relaxed text-muted-foreground">
          <span className="inline-flex flex-wrap items-center gap-1.5">
            {(() => {
              const segments: ReactNode[] = [];
              if (horizon.recipientOrTarget) {
                segments.push(
                  <span key="recipient" className="inline-flex items-center gap-1.5">
                    <AiSourceIcon spec={sourceIcon} size={16} />
                    <span>
                      {horizon.serviceLabel ? `经由 ${horizon.serviceLabel} 发给 ` : "发给 "}
                      <strong className="font-semibold text-foreground">{horizon.recipientOrTarget}</strong>
                    </span>
                  </span>,
                );
              }
              if (horizon.amountDisplay) {
                const recText = formatRecurrenceCopy(horizon.recurrence, horizon.recurrenceLabel);
                segments.push(
                  <span key="amount" className="inline-flex items-center gap-1">
                    涉及 <strong className="font-semibold tabular-nums text-foreground">{horizon.amountDisplay}</strong>
                    {recText ? `（${recText}）` : null}
                  </span>,
                );
              }
              if (horizon.taintedByExternalInput) {
                segments.push(
                  <span key="tainted" className="inline-flex items-center gap-1">
                    {horizon.taintedNote ?? "正文含外部网页引用。"}
                  </span>,
                );
              }
              return segments.map((seg, idx) => (
                <span key={idx} className="inline-flex items-center gap-1.5">
                  {seg}
                  {idx < segments.length - 1 ? (
                    <span className="opacity-45" aria-hidden="true">
                      ·
                    </span>
                  ) : null}
                </span>
              ));
            })()}
          </span>

          {detailsSlot ? (
            <button
              type="button"
              aria-expanded={detailsOpen}
              aria-controls={detailsId}
              className="cursor-pointer text-xs font-medium text-brand-text underline-offset-4 hover:underline"
              onClick={() => setDetailsOpen((prev) => !prev)}
            >
              {detailsOpen ? resolvedCollapseLabel : resolvedDetailsLabel}
            </button>
          ) : null}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5 text-xs leading-relaxed text-muted-foreground">
          <AiSourceIcon spec={sourceIcon} size={16} />
          <span>{effectiveSubCopy}</span>
          {detailsSlot ? (
            <button
              type="button"
              aria-expanded={detailsOpen}
              aria-controls={detailsId}
              className="ml-auto cursor-pointer text-xs font-medium text-brand-text underline-offset-4 hover:underline"
              onClick={() => setDetailsOpen((prev) => !prev)}
            >
              {detailsOpen ? resolvedCollapseLabel : resolvedDetailsLabel}
            </button>
          ) : null}
        </div>
      )}

      {detailsSlot && detailsOpen ? (
        <div
          id={detailsId}
          data-approval-details=""
          className="rounded-xl border border-border bg-muted/40 p-3.5 text-xs leading-relaxed text-foreground"
        >
          {detailsSlot}
        </div>
      ) : null}
      </div>

      {/* Row 4: Tinted precision action bar or settled / stale / rejected footer */}
      {decisionState === "pending" || decisionState === "in_flight" ? (
        (() => {
          const approveLoading =
            pendingAction === "approve" || (decisionState === "in_flight" && pendingAction === null);
          const rejectLoading = pendingAction === "reject";
          const onceLoading = pendingAction === "once_fallback";

          return (
            <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-card-footer px-5 py-3">
              {showOnceFallback ? (
                <Button
                  variant="secondary"
                  size="md"
                  loading={onceLoading}
                  aria-disabled={isInFlight && !onceLoading ? "true" : undefined}
                  data-approval-action="once-fallback"
                  onClick={() => triggerGuardedAction("once_fallback", onApproveOnceFallback!)}
                >
                  {approveOnceLabel}
                </Button>
              ) : (
                <span />
              )}

              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="md"
                  shortcut={showCancelShortcut ? "Esc" : undefined}
                  loading={rejectLoading}
                  aria-disabled={isInFlight && !rejectLoading ? "true" : undefined}
                  data-approval-action="reject"
                  onClick={() => triggerGuardedAction("reject", onReject)}
                >
                  {resolvedCancelLabel}
                </Button>

                <Button
                  variant="accent"
                  size="md"
                  shortcut={showConfirmShortcut ? <Kbd aria-hidden="true">↵</Kbd> : undefined}
                  loading={approveLoading}
                  aria-disabled={isInFlight && !approveLoading ? "true" : undefined}
                  data-approval-action="approve"
                  onClick={() => triggerGuardedAction("approve", onApprove)}
                >
                  {resolvedConfirmLabel}
                </Button>
              </div>
            </div>
          );
        })()
      ) : (
        <div className="mt-auto flex items-center border-t border-border/70 bg-card-footer px-5 py-2.5 text-xs text-muted-foreground" data-approval-settled="">
          <span className="inline-flex items-center gap-1.5">
            <span
              className={cn(
                "inline-flex shrink-0",
                decisionState === "settled"
                  ? "text-success-foreground"
                  : decisionState === "stale"
                    ? "text-warning-foreground"
                    : "text-muted-foreground",
              )}
              aria-hidden="true"
            >
              <Icon
                name={
                  decisionState === "settled"
                    ? "check"
                    : decisionState === "stale"
                      ? "alert-circle"
                      : "minus"
                }
                size="xs"
              />
            </span>
            <span className="tabular-nums">
              {settledSummary ?? defaultSettledCopy(decisionState, isIrreversible)}
            </span>
          </span>
          {onUndo && decisionState === "settled" ? (
            <button
              type="button"
              data-approval-action="undo"
              onClick={onUndo}
              className="ml-auto cursor-pointer text-xs font-medium text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {undoLabel}
            </button>
          ) : null}
        </div>
      )}
    </article>
  );
}
