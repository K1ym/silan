import type { ReactNode } from "react";
import { cn } from "../lib/cn";

export const EMPTY_STATE_KINDS = [
  "welcome",
  "no-results",
  "approval-gate",
  "forgotten",
  "offline-relay",
] as const;

export type EmptyStateKind = (typeof EMPTY_STATE_KINDS)[number];

export type EmptyStateIllustrationProps = {
  kind: EmptyStateKind;
  label?: string;
  compact?: boolean;
  className?: string;
};

export type EmptyProps = {
  kind?: EmptyStateKind;
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
};

const DEFAULT_LABELS: Record<EmptyStateKind, string> = {
  welcome: "新的空间",
  "no-results": "暂无匹配内容",
  "approval-gate": "等待确认边界",
  forgotten: "已彻底遗忘",
  "offline-relay": "离线本地运行",
};

/**
 * Canonical 5 Silan Brand Empty-State Micro-Illustrations (`160x112` pure JSX):
 * - Brand accent binds directly to `var(--accent)` so Light (`#2f5fa8`) and Dark (`#76b4fa`) adapt automatically.
 * - All neutral strokes inherit `currentColor`; all SVG stroke widths are string literals.
 */
export function EmptyStateIllustration({
  kind,
  label,
  compact = false,
  className,
}: EmptyStateIllustrationProps) {
  const ariaLabel = label ?? DEFAULT_LABELS[kind];
  const svgClass = cn(
    "silan-empty-illustration shrink-0 text-ink",
    compact ? "h-[84px] w-[120px]" : "h-[112px] w-[160px]",
    className,
  );

  if (kind === "welcome") {
    return (
      <svg className={svgClass} data-empty-state="welcome" width="160" height="112" viewBox="0 0 160 112" fill="none" role="img" aria-label={ariaLabel}>
        <line x1="24" y1="92" x2="136" y2="92" stroke="currentColor" strokeOpacity="0.12" strokeWidth="1" />
        <rect x="44" y="30" width="72" height="48" rx="9" fill="currentColor" fillOpacity="0.025" stroke="currentColor" strokeOpacity="0.24" strokeWidth="1.4" />
        <line x1="56" y1="44" x2="82" y2="44" stroke="currentColor" strokeOpacity="0.26" strokeWidth="1.45" strokeLinecap="round" />
        <line x1="56" y1="53" x2="72" y2="53" stroke="currentColor" strokeOpacity="0.14" strokeWidth="1.45" strokeLinecap="round" />
        <g transform="translate(109 71)">
          <path d="M0 -6.2V-22C-6.8 -22 -11.8 -17.0 -11.8 -10.4L-5.2 -2.0A6.4 6.4 0 0 1 0 -6.2Z" fill="var(--accent)" fillOpacity="0.16" />
          <path d="M-6.2 0H-24.5C-24.5 -10.2 -17.8 -16.0 -9.8 -14.6L-3.0 -5.4A6.4 6.4 0 0 0 -6.2 0Z" fill="var(--accent)" fillOpacity="0.10" />
          <path d="M0 -6.2V-22C-6.8 -22 -11.8 -17.0 -11.8 -10.4L-5.0 -2.2" stroke="var(--accent)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M-6.2 0H-24.5C-24.5 -10.2 -17.8 -16.0 -9.8 -14.6L-5.0 -2.2" stroke="var(--accent)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M-6.2 0A6.2 6.2 0 0 1 0 -6.2" stroke="var(--accent)" strokeWidth="1.4" strokeLinecap="round" />
        </g>
      </svg>
    );
  }

  if (kind === "no-results") {
    return (
      <svg className={svgClass} data-empty-state="no-results" width="160" height="112" viewBox="0 0 160 112" fill="none" role="img" aria-label={ariaLabel}>
        <line x1="24" y1="92" x2="136" y2="92" stroke="currentColor" strokeOpacity="0.12" strokeWidth="1" />
        <rect x="34" y="34" width="38" height="40" rx="9" fill="var(--accent)" fillOpacity="0.10" stroke="var(--accent)" strokeOpacity="0.72" strokeWidth="1.4" />
        <circle cx="53" cy="54" r="5.5" fill="none" stroke="var(--accent)" strokeWidth="1.4" />
        <path d="M57.2 58.2L60.2 61.2" stroke="var(--accent)" strokeWidth="1.4" strokeLinecap="round" />
        <line x1="80" y1="30" x2="80" y2="78" stroke="currentColor" strokeOpacity="0.14" strokeWidth="1.2" strokeDasharray="2.5 3.5" strokeLinecap="round" />
        <rect x="88" y="34" width="38" height="40" rx="9" fill="currentColor" fillOpacity="0.02" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.35" strokeDasharray="3.5 3.5" />
        <line x1="99" y1="50" x2="115" y2="50" stroke="currentColor" strokeOpacity="0.18" strokeWidth="1.4" strokeLinecap="round" />
        <line x1="99" y1="58" x2="110" y2="58" stroke="currentColor" strokeOpacity="0.12" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  }

  if (kind === "approval-gate") {
    return (
      <svg className={svgClass} data-empty-state="approval-gate" width="160" height="112" viewBox="0 0 160 112" fill="none" role="img" aria-label={ariaLabel}>
        <line x1="24" y1="92" x2="136" y2="92" stroke="currentColor" strokeOpacity="0.12" strokeWidth="1" />
        <rect x="24" y="30" width="38" height="48" rx="9" fill="var(--accent)" fillOpacity="0.09" stroke="var(--accent)" strokeOpacity="0.54" strokeWidth="1.4" />
        <line x1="34" y1="46" x2="52" y2="46" stroke="var(--accent)" strokeOpacity="0.62" strokeWidth="1.45" strokeLinecap="round" />
        <line x1="34" y1="55" x2="47" y2="55" stroke="var(--accent)" strokeOpacity="0.36" strokeWidth="1.45" strokeLinecap="round" />
        <rect x="98" y="30" width="38" height="48" rx="9" fill="none" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.35" strokeDasharray="3.5 3.5" />
        <path d="M111 54H123M119 50L123 54L119 58" stroke="currentColor" strokeOpacity="0.32" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        <line x1="80" y1="22" x2="80" y2="39" stroke="currentColor" strokeOpacity="0.18" strokeWidth="1.2" strokeDasharray="2.5 3" />
        <line x1="80" y1="69" x2="80" y2="86" stroke="currentColor" strokeOpacity="0.18" strokeWidth="1.2" strokeDasharray="2.5 3" />
        <rect x="67" y="41" width="26" height="26" rx="8" fill="var(--accent)" fillOpacity="0.14" stroke="var(--accent)" strokeWidth="1.45" />
        <path d="M74.8 54.2L78.4 57.8L85.4 50.6" stroke="var(--accent)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }

  if (kind === "forgotten") {
    return (
      <svg className={svgClass} data-empty-state="forgotten" width="160" height="112" viewBox="0 0 160 112" fill="none" role="img" aria-label={ariaLabel}>
        <line x1="24" y1="92" x2="136" y2="92" stroke="currentColor" strokeOpacity="0.12" strokeWidth="1" />
        <path d="M78 30H49A9 9 0 0 0 40 39V69A9 9 0 0 0 49 78H78Z" fill="var(--accent)" fillOpacity="0.09" />
        <path d="M78 30H49A9 9 0 0 0 40 39V69A9 9 0 0 0 49 78H78" stroke="currentColor" strokeOpacity="0.32" strokeWidth="1.4" strokeLinecap="round" />
        <line x1="51" y1="47" x2="67" y2="47" stroke="currentColor" strokeOpacity="0.24" strokeWidth="1.4" strokeLinecap="round" />
        <line x1="51" y1="56" x2="63" y2="56" stroke="currentColor" strokeOpacity="0.14" strokeWidth="1.4" strokeLinecap="round" />
        <line x1="78" y1="24" x2="78" y2="84" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="91" cy="39" r="1.9" fill="var(--accent)" fillOpacity="0.58" />
        <circle cx="94" cy="54" r="2.1" fill="var(--accent)" fillOpacity="0.50" />
        <circle cx="90" cy="69" r="1.8" fill="var(--accent)" fillOpacity="0.44" />
        <circle cx="106" cy="46" r="1.5" fill="var(--accent)" fillOpacity="0.28" />
        <circle cx="107" cy="62" r="1.4" fill="var(--accent)" fillOpacity="0.24" />
        <circle cx="120" cy="54" r="1.2" fill="var(--accent)" fillOpacity="0.15" />
      </svg>
    );
  }

  return (
    <svg className={svgClass} data-empty-state="offline-relay" width="160" height="112" viewBox="0 0 160 112" fill="none" role="img" aria-label={ariaLabel}>
      <line x1="24" y1="92" x2="136" y2="92" stroke="currentColor" strokeOpacity="0.12" strokeWidth="1" />
      <rect x="26" y="30" width="38" height="48" rx="9" fill="var(--accent)" fillOpacity="0.11" stroke="var(--accent)" strokeWidth="1.4" />
      <line x1="36" y1="47" x2="54" y2="47" stroke="var(--accent)" strokeOpacity="0.72" strokeWidth="1.45" strokeLinecap="round" />
      <line x1="36" y1="56" x2="49" y2="56" stroke="var(--accent)" strokeOpacity="0.42" strokeWidth="1.45" strokeLinecap="round" />
      <line x1="64" y1="54" x2="74" y2="54" stroke="var(--accent)" strokeOpacity="0.55" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="80" cy="54" r="1.5" fill="currentColor" fillOpacity="0.34" />
      <line x1="86" y1="54" x2="96" y2="54" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.4" strokeDasharray="2.5 3" strokeLinecap="round" />
      <rect x="96" y="30" width="38" height="48" rx="9" fill="none" stroke="currentColor" strokeOpacity="0.24" strokeWidth="1.35" strokeDasharray="3.5 3.5" />
      <circle cx="115" cy="54" r="5" fill="none" stroke="currentColor" strokeOpacity="0.30" strokeWidth="1.35" />
      <circle cx="115" cy="54" r="1.5" fill="currentColor" fillOpacity="0.38" />
    </svg>
  );
}

/**
 * Composed empty-state surface combining a canonical Silan micro-illustration
 * with title, optional muted description, and optional primary action slot.
 */
export function Empty({
  kind = "welcome",
  title,
  description,
  action,
  compact = false,
  className,
}: EmptyProps) {
  const ariaLabel = typeof title === "string" && title.trim().length > 0 ? title : undefined;
  return (
    <div
      data-empty-kind={kind}
      className={cn(
        "flex flex-col items-center justify-center text-center",
        compact ? "px-4 py-6" : "px-6 py-12",
        className,
      )}
    >
      <EmptyStateIllustration kind={kind} compact={compact} label={ariaLabel} />
      {title != null && (
        <p className={cn("font-medium text-ink", compact ? "mt-1.5 text-ui" : "mt-2 text-read")}>
          {title}
        </p>
      )}
      {description != null && (
        <p className={cn("max-w-sm text-ink-3", compact ? "mt-1 text-meta" : "mt-1 text-ui")}>
          {description}
        </p>
      )}
      {action != null && <div className={cn(compact ? "mt-3" : "mt-4")}>{action}</div>}
    </div>
  );
}
