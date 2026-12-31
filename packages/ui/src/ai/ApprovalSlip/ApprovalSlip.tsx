import { useState } from "react";
import { Button } from "../../components/Button/Button.tsx";
import { DiffView } from "../../components/DiffView/DiffView.tsx";
import { Icon } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";
import { BaseCollapsible } from "../../primitives/BaseCollapsible.tsx";

export interface ApprovalSlipDiff {
  readonly path?: string;
  readonly diff: string;
}

export type ApprovalGrantHorizon = "once" | "until_revoked" | "24h" | "7d";
export type ApprovalStandingHorizon = Exclude<ApprovalGrantHorizon, "once">;

export interface ApprovalGrantProposal {
  readonly scopeLabel: string;
  readonly description?: string;
  readonly defaultHorizon?: ApprovalGrantHorizon;
  readonly allowedPresets?: readonly ApprovalGrantHorizon[];
}

export type ApprovalGrantDecision =
  | { readonly mode: "once" }
  | { readonly mode: "standing"; readonly horizon: ApprovalStandingHorizon };

export interface ApprovalSlipProps {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly scopeText: string;
  readonly actorLabel?: string;
  readonly status: "pending" | "approved" | "rejected" | "unknown";
  readonly busy?: boolean;
  readonly unifiedDiffs?: readonly ApprovalSlipDiff[];
  readonly grantProposal?: ApprovalGrantProposal;
  readonly onApprove: (note?: string) => void;
  readonly onApproveWithGrant?: (reason?: string, grantDecision?: ApprovalGrantDecision) => void;
  readonly onApproveAndContinue?: (note?: string, grantDecision?: ApprovalGrantDecision) => void;
  readonly onReject: (note?: string) => void;
}

const DEFAULT_GRANT_PRESETS: readonly ApprovalGrantHorizon[] = [
  "once",
  "until_revoked",
  "24h",
  "7d",
];

const STANDING_HORIZON_LABELS: Readonly<Record<ApprovalStandingHorizon, string>> = {
  until_revoked: "持续有效直到撤销",
  "24h": "限时 24 小时",
  "7d": "限时 7 天",
};

export function ApprovalSlip({
  title,
  summary,
  scopeText,
  actorLabel,
  status,
  busy = false,
  unifiedDiffs,
  grantProposal,
  onApprove,
  onApproveWithGrant,
  onApproveAndContinue,
  onReject,
}: ApprovalSlipProps) {
  const rawPresets =
    grantProposal?.allowedPresets && grantProposal.allowedPresets.length > 0
      ? grantProposal.allowedPresets
      : DEFAULT_GRANT_PRESETS;
  const standingHorizons = rawPresets.filter(
    (preset): preset is ApprovalStandingHorizon => preset !== "once",
  );
  const allowOnce = rawPresets.includes("once") || standingHorizons.length === 0;
  const allowStanding = standingHorizons.length > 0;
  const defaultHorizon = grantProposal?.defaultHorizon;
  const initialStandingHorizon: ApprovalStandingHorizon =
    defaultHorizon && defaultHorizon !== "once" && standingHorizons.includes(defaultHorizon)
      ? defaultHorizon
      : (standingHorizons[0] ?? "until_revoked");
  const initialMode: "once" | "standing" =
    allowStanding &&
    (!allowOnce || (defaultHorizon !== undefined && defaultHorizon !== "once"))
      ? "standing"
      : "once";

  const [note, setNote] = useState("");
  const [showNoteInput, setShowNoteInput] = useState(false);
  const [diffsOpen, setDiffsOpen] = useState(status === "pending");
  const [grantMode, setGrantMode] = useState<"once" | "standing">(initialMode);
  const [standingHorizon, setStandingHorizon] =
    useState<ApprovalStandingHorizon>(initialStandingHorizon);
  const hasDiffs = Boolean(unifiedDiffs && unifiedDiffs.length > 0);

  const effectiveGrantMode: "once" | "standing" =
    grantMode === "standing" && allowStanding ? "standing" : "once";
  const effectiveStandingHorizon: ApprovalStandingHorizon = standingHorizons.includes(
    standingHorizon,
  )
    ? standingHorizon
    : initialStandingHorizon;

  const resolveCurrentGrantDecision = (): ApprovalGrantDecision | undefined =>
    grantProposal
      ? effectiveGrantMode === "standing"
        ? { mode: "standing", horizon: effectiveStandingHorizon }
        : { mode: "once" }
      : undefined;

  const handleApproveClick = () => {
    const trimmed = note.trim() || undefined;
    if (onApproveWithGrant) {
      onApproveWithGrant(trimmed, resolveCurrentGrantDecision());
      return;
    }
    onApprove(trimmed);
  };

  const approveButtonLabel =
    grantProposal && effectiveGrantMode === "standing" ? "允许并持续托付" : "允许本次操作";

  return (
    <div className="rounded-card bg-surface border border-hairline overflow-hidden">
      <div className="px-4 py-3 border-b border-hairline flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {status === "approved" ? (
            <Icon name="checkCircle" size="sm" className="text-accent shrink-0" />
          ) : status === "rejected" ? (
            <Icon name="x" size="sm" className="text-ink-muted shrink-0" />
          ) : (
            <span className="h-2 w-2 rounded-pill bg-confirm-dot shrink-0" />
          )}
          <span className="text-ui font-semibold text-ink truncate">{title}</span>
          {actorLabel ? (
            <span className="text-micro text-ink-muted truncate">· {actorLabel}</span>
          ) : null}
        </div>
        <span className="text-micro font-medium text-ink-muted shrink-0">
          {status === "pending"
            ? "等待确认"
            : status === "approved"
              ? "已允许"
              : status === "rejected"
                ? "已暂缓"
                : "状态未知"}
        </span>
      </div>

      <div className="px-4 py-3 space-y-3">
        <p className="text-ui text-ink-secondary">{summary}</p>
        <div className="text-micro text-ink-muted flex items-center gap-2">
          <Icon name="shield" size="sm" className="shrink-0 opacity-75" />
          <span>{scopeText}</span>
        </div>

        {hasDiffs && unifiedDiffs ? (
          <BaseCollapsible
            open={diffsOpen}
            onOpenChange={setDiffsOpen}
            className="pt-1"
            triggerClassName="inline-flex items-center gap-2 text-micro font-medium text-ink-secondary hover:text-ink transition-colors"
            trigger={
              <>
                <Icon
                  name={diffsOpen ? "chevronDown" : "chevronRight"}
                  size="sm"
                  className="text-ink-muted"
                />
                <Icon name="gitCompare" size="sm" className="text-ink-muted" />
                <span>
                  {diffsOpen ? "收起变更预览" : "查看变更预览"}（{unifiedDiffs.length}）
                </span>
              </>
            }
            panelClassName="pt-2 space-y-2 max-h-60 overflow-y-auto"
          >
            {unifiedDiffs.map((item, index) => (
              <DiffView
                key={item.path ?? `diff-${index}`}
                title={item.path ?? `变更 ${index + 1}`}
                unifiedDiff={item.diff}
              />
            ))}
          </BaseCollapsible>
        ) : null}
      </div>

      {status === "pending" && grantProposal ? (
        <div className="px-4 py-3 border-t border-hairline space-y-2">
          <div className="space-y-1">
            <div className="text-micro font-medium text-ink-secondary">
              托付范围：{grantProposal.scopeLabel}
            </div>
            {grantProposal.description ? (
              <p className="text-micro text-ink-muted">{grantProposal.description}</p>
            ) : null}
          </div>

          <div
            role="radiogroup"
            aria-label="选择本次确认或持续托付"
            className="rounded-control bg-recessed p-1 space-y-1"
          >
            {allowOnce ? (
              <button
                type="button"
                role="radio"
                aria-checked={effectiveGrantMode === "once"}
                disabled={busy}
                onClick={() => setGrantMode("once")}
                className={cn(
                  "w-full text-left rounded-sm px-3 py-2 flex items-start gap-2 transition-colors cursor-pointer",
                  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                  effectiveGrantMode === "once"
                    ? "bg-surface-elevated text-ink shadow-[var(--shadow-card)]"
                    : "text-ink-secondary hover:text-ink",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "mt-1 size-3 rounded-pill shrink-0 border transition-colors",
                    effectiveGrantMode === "once"
                      ? "border-accent bg-accent"
                      : "border-strong bg-transparent",
                  )}
                />
                <span className="min-w-0 space-y-1">
                  <span className="block text-caption font-medium text-ink">仅本次允许</span>
                  <span className="block text-micro text-ink-muted">
                    单次确认，不扩大长期权限
                  </span>
                </span>
              </button>
            ) : null}

            {allowStanding ? (
              <div
                className={cn(
                  "rounded-sm transition-colors",
                  effectiveGrantMode === "standing"
                    ? "bg-surface-elevated shadow-[var(--shadow-card)]"
                    : "",
                )}
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={effectiveGrantMode === "standing"}
                  disabled={busy}
                  onClick={() => setGrantMode("standing")}
                  className={cn(
                    "w-full text-left rounded-sm px-3 py-2 flex items-start gap-2 transition-colors cursor-pointer",
                    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                    effectiveGrantMode === "standing"
                      ? "text-ink"
                      : "text-ink-secondary hover:text-ink",
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "mt-1 size-3 rounded-pill shrink-0 border transition-colors",
                      effectiveGrantMode === "standing"
                        ? "border-accent bg-accent"
                        : "border-strong bg-transparent",
                    )}
                  />
                  <span className="min-w-0 space-y-1">
                    <span className="block text-caption font-medium text-ink">
                      持续托付此范围
                    </span>
                    <span className="block text-micro text-ink-muted">
                      同范围操作自动放行，随时可在权限面板撤销
                    </span>
                  </span>
                </button>

                {effectiveGrantMode === "standing" && standingHorizons.length > 0 ? (
                  <div
                    role="group"
                    aria-label="持续托付有效期"
                    className="px-3 pb-2 pt-1 flex flex-wrap items-center gap-2"
                  >
                    {standingHorizons.map((horizon) => {
                      const active = effectiveStandingHorizon === horizon;
                      return (
                        <button
                          key={horizon}
                          type="button"
                          aria-pressed={active}
                          disabled={busy}
                          onClick={() => setStandingHorizon(horizon)}
                          className={cn(
                            "h-7 px-3 rounded-pill text-micro transition-colors cursor-pointer whitespace-nowrap",
                            "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                            active
                              ? "bg-accent-soft text-accent-text font-medium"
                              : "bg-recessed text-ink-secondary hover:text-ink",
                          )}
                        >
                          {STANDING_HORIZON_LABELS[horizon]}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {status === "pending" ? (
        <div className="px-4 py-3 border-t border-hairline space-y-3">
          {showNoteInput ? (
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={
                grantProposal && effectiveGrantMode === "standing"
                  ? "附言（可选）…"
                  : "附言（仅本次生效，不扩大授权）…"
              }
              autoFocus
              className="w-full h-8 px-3 rounded-control bg-recessed text-caption text-ink placeholder:text-ink-muted outline-none focus:ring-1 focus:ring-accent"
            />
          ) : null}
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowNoteInput((v) => !v)}
              className="text-micro text-ink-muted hover:text-ink transition-colors cursor-pointer"
            >
              {showNoteInput ? "收起附言" : "添加附言"}
            </button>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="xs" disabled={busy} onClick={() => onReject(note.trim() || undefined)}>
                暂不执行
              </Button>
              {onApproveAndContinue ? (
                <>
                  <Button
                    variant="secondary"
                    size="xs"
                    className="rounded-pill px-3"
                    disabled={busy}
                    onClick={handleApproveClick}
                  >
                    {approveButtonLabel}
                  </Button>
                  <Button
                    variant="primary"
                    size="xs"
                    className="rounded-pill px-3"
                    disabled={busy}
                    onClick={() => {
                      const trimmed = note.trim() || undefined;
                      const decision = resolveCurrentGrantDecision();
                      if (decision) {
                        onApproveAndContinue(trimmed, decision);
                      } else {
                        onApproveAndContinue(trimmed);
                      }
                    }}
                  >
                    允许并继续
                  </Button>
                </>
              ) : (
                <Button
                  variant="primary"
                  size="xs"
                  className="rounded-pill px-3"
                  disabled={busy}
                  onClick={handleApproveClick}
                >
                  {approveButtonLabel}
                </Button>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
