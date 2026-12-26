import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "../../lib/utils.ts";

export interface PyramidReportEyebrowMeta {
  readonly label?: string;
  readonly elapsedLabel?: string;
}

export interface PyramidReportEvidenceBullet {
  readonly id: string;
  readonly lead?: string;
  readonly text: string;
  readonly citationSlot?: ReactNode;
}

export interface PyramidReportPendingDecision {
  readonly label?: string;
  readonly prompt: string;
  readonly urgency?: "immediate_approval" | "when_convenient";
  readonly actionSlot?: ReactNode;
}

export interface PyramidReportProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  eyebrowMeta?: PyramidReportEyebrowMeta;
  headline: ReactNode;
  artifactRefsSlot?: ReactNode;
  evidenceBullets: readonly PyramidReportEvidenceBullet[];
  pendingDecision?: PyramidReportPendingDecision | null;
}

export function PyramidReport({
  ref,
  eyebrowMeta,
  headline,
  artifactRefsSlot,
  evidenceBullets,
  pendingDecision,
  className,
  ...rest
}: PyramidReportProps) {
  const eyebrowLabel = eyebrowMeta?.label ?? "离页完成汇报";

  return (
    <section
      ref={ref}
      aria-label={rest["aria-label"] ?? eyebrowLabel}
      data-pyramid-report=""
      className={cn(
        "flex flex-col overflow-hidden rounded-[14px] border border-border/80 bg-card text-card-foreground shadow-card",
        className,
      )}
      {...rest}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-card-footer/85 px-5 py-2.5 text-xs text-muted-foreground">
        <span className="font-medium text-foreground/85">{eyebrowLabel}</span>
        {eyebrowMeta?.elapsedLabel ? <span className="font-mono text-[11px] tabular-nums">{eyebrowMeta.elapsedLabel}</span> : null}
      </div>

      <div className="flex flex-1 flex-col gap-3 p-5">
      <p data-pyramid-layer="headline" className="m-0 text-[15px] font-semibold leading-relaxed text-foreground">
        {headline}
      </p>

      {artifactRefsSlot ? (
        <div data-pyramid-layer="artifacts" className="flex flex-col gap-2">
          {artifactRefsSlot}
        </div>
      ) : null}

      {evidenceBullets.length > 0 ? (
        <ul data-pyramid-layer="evidence" className="m-0 flex list-disc flex-col gap-1.5 pl-4 text-sm leading-relaxed text-muted-foreground">
          {evidenceBullets.map((bullet) => (
            <li key={bullet.id}>
              {bullet.lead ? <span className="font-medium text-foreground">{bullet.lead}：</span> : null}
              <span>{bullet.text}</span>
              {bullet.citationSlot ? <span className="ml-1.5 inline-flex">{bullet.citationSlot}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}

      {pendingDecision ? (
        <div
          data-pyramid-layer="pending-decision"
          data-urgency={pendingDecision.urgency ?? "when_convenient"}
          className="mt-1 flex flex-col gap-2 rounded-xl border border-border bg-muted/40 p-3.5"
        >
          <div className="flex items-center justify-between">
            <span
              className={cn(
                "text-xs font-medium",
                pendingDecision.urgency === "immediate_approval"
                  ? "text-warning-foreground"
                  : "text-muted-foreground",
              )}
            >
              {pendingDecision.label ?? "待决定项（1）"}
            </span>
          </div>
          <p className="m-0 text-sm text-foreground">{pendingDecision.prompt}</p>
          {pendingDecision.actionSlot ? (
            <div className="flex flex-wrap items-center gap-2 pt-1">{pendingDecision.actionSlot}</div>
          ) : null}
        </div>
      ) : null}
      </div>
    </section>
  );
}
