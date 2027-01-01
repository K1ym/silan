import type { ReactNode } from "react";
import type { ArtifactRimTone, PaperTone } from "../../foundation/index.ts";
import { cn } from "../../lib/cn.ts";
import { Icon, type IconName } from "../Icon/Icon.tsx";

export type ArtifactCoverToken =
  | "storm-cobalt"
  | "collab-cobalt"
  | "memory-cobalt"
  | "hero-cobalt"
  | "sainte-adresse"
  | "vantage"
  | "ionian"
  | "chalk-cliffs"
  | "monk-cobalt";

const COVER_TOKEN_VAR: Readonly<Record<ArtifactCoverToken, string>> = {
  "storm-cobalt": "var(--color-cover-storm-cobalt)",
  "collab-cobalt": "var(--color-cover-collab-cobalt)",
  "memory-cobalt": "var(--color-cover-memory-cobalt)",
  "hero-cobalt": "var(--color-cover-hero-cobalt)",
  "sainte-adresse": "var(--color-cover-sainte-adresse)",
  vantage: "var(--color-cover-vantage)",
  ionian: "var(--color-cover-ionian)",
  "chalk-cliffs": "var(--color-cover-chalk-cliffs)",
  "monk-cobalt": "var(--color-cover-monk-cobalt)",
};

export interface ArtifactCardProps {
  readonly title: string;
  readonly snippet?: string;
  readonly kindLabel: string;
  readonly icon?: IconName;
  readonly updatedLabel?: string;
  readonly spaceName?: string;
  readonly onSpaceClick?: () => void;
  readonly headerAction?: ReactNode;
  readonly coverSrc?: string | null;
  readonly coverToken?: ArtifactCoverToken | null;
  readonly paperTone?: PaperTone;
  readonly viewMode?: "grid" | "list";
  readonly rimTone?: ArtifactRimTone;
  readonly statusLabel?: string;
  readonly statusTone?: "neutral" | "confirm" | "accent";
  readonly mountedBadge?: boolean;
  readonly onClick: () => void;
}

export function ArtifactCard({
  title,
  snippet,
  kindLabel,
  icon = "fileText",
  updatedLabel,
  spaceName,
  onSpaceClick,
  headerAction,
  coverSrc,
  coverToken,
  paperTone = "pure",
  viewMode = "grid",
  statusLabel,
  statusTone = "neutral",
  mountedBadge = false,
  onClick,
}: ArtifactCardProps) {
  const isCanvasCard = icon === "layoutGrid" || icon === "layers";
  const showSpaceInFooter = Boolean(spaceName && (spaceName !== kindLabel || onSpaceClick));
  const hasInteractiveExtras = Boolean(headerAction || (showSpaceInFooter && onSpaceClick));
  const coverGradient = coverToken ? COVER_TOKEN_VAR[coverToken] : null;

  const renderSpaceFooterLabel = () => {
    if (!showSpaceInFooter || !spaceName) {
      return (
        <span className="inline-flex items-center gap-1 min-w-0 truncate">
          <Icon name={icon} size={12} className="shrink-0 opacity-75" />
          <span className="truncate">{kindLabel}</span>
        </span>
      );
    }
    if (onSpaceClick) {
      return (
        <button
          type="button"
          aria-label={`进入空间 ${spaceName}`}
          onClick={onSpaceClick}
          className="relative z-10 inline-flex items-center gap-1 min-w-0 truncate text-ink-secondary hover:text-ink transition-colors cursor-pointer"
        >
          <Icon name="folder" size={12} className="shrink-0 opacity-75" />
          <span className="truncate">{spaceName}</span>
        </button>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 min-w-0 truncate">
        <Icon name="folder" size={12} className="shrink-0 opacity-75" />
        <span className="truncate">{spaceName}</span>
      </span>
    );
  };

  const renderStatusBadges = () => (
    <>
      {mountedBadge ? (
        <span className="px-1.5 py-0.5 rounded-xs bg-recessed text-ink-secondary text-micro">
          原件引用
        </span>
      ) : null}
      {statusLabel ? (
        <span
          className={cn(
            "px-1.5 py-0.5 rounded-xs font-medium text-micro",
            statusTone === "confirm" && "bg-confirm-surface text-confirm",
            statusTone === "accent" && "bg-accent-soft text-accent-text",
            statusTone === "neutral" && "bg-recessed text-ink-secondary",
          )}
        >
          {statusLabel}
        </span>
      ) : null}
    </>
  );

  const renderTitle = (headingClassName: string, clampClassName = "line-clamp-1") =>
    hasInteractiveExtras ? (
      <h3 className={headingClassName}>
        <button
          type="button"
          data-card-trigger=""
          onClick={onClick}
          className="block w-full text-left cursor-pointer outline-none after:content-[''] after:absolute after:inset-0 after:z-0"
        >
          <span className={clampClassName}>{title}</span>
        </button>
      </h3>
    ) : (
      <h3 className={cn(headingClassName, clampClassName)}>{title}</h3>
    );

  if (viewMode === "list") {
    const listInner = (
      <>
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <span
            aria-hidden="true"
            data-paper-tone={isCanvasCard ? undefined : paperTone}
            className={cn(
              "w-5 h-6 rounded-xs border border-hairline flex items-center justify-center shrink-0 overflow-hidden",
              isCanvasCard ? "silan-canvas-grid text-ink-secondary" : "silan-paper-sheet text-ink-muted",
            )}
          >
            <Icon name={icon} size={12} />
          </span>
          <div className="min-w-0 flex items-baseline gap-2.5 flex-1">
            {renderTitle("text-caption font-medium text-ink shrink-0 max-w-[55%]")}
            {snippet ? (
              <p className="text-micro text-ink-muted truncate min-w-0">{snippet}</p>
            ) : null}
          </div>
        </div>
        <div className="flex items-center gap-2.5 shrink-0 text-micro text-ink-muted">
          {renderStatusBadges()}
          {showSpaceInFooter ? renderSpaceFooterLabel() : <span>{kindLabel}</span>}
          {updatedLabel ? <span className="tabular-nums">{updatedLabel}</span> : null}
          {headerAction ? (
            <div className="relative z-10 inline-flex items-center shrink-0">{headerAction}</div>
          ) : null}
        </div>
      </>
    );

    const listClass =
      "group w-full h-9 px-2.5 text-left flex items-center justify-between gap-3 rounded-sm border border-transparent hover:border-hairline hover:bg-surface-hover transition-colors";

    return hasInteractiveExtras ? (
      <div
        className={cn(
          listClass,
          "relative has-[[data-card-trigger]:focus-visible]:outline-2 has-[[data-card-trigger]:focus-visible]:outline-offset-2 has-[[data-card-trigger]:focus-visible]:outline-accent",
        )}
      >
        {listInner}
      </div>
    ) : (
      <button
        type="button"
        onClick={onClick}
        className={cn(
          listClass,
          "cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
        )}
      >
        {listInner}
      </button>
    );
  }

  const trimmedSnippet = snippet?.trim() ?? "";
  const hasNoteCover = !isCanvasCard && Boolean(coverSrc || coverGradient);

  const cardInner = isCanvasCard ? (
    <>
      <div
        aria-hidden="true"
        className="w-full h-[108px] silan-canvas-grid border-b border-hairline px-4 flex items-center justify-center shrink-0 overflow-hidden"
      >
        <div className="flex items-center gap-2.5">
          <div className="w-14 h-9 rounded-sm border border-hairline bg-surface p-2 flex flex-col justify-between">
            <span className="h-1 w-7 rounded-pill bg-accent opacity-80" />
            <span className="h-1 w-9 rounded-pill bg-recessed" />
          </div>
          <span className="w-5 h-px bg-strong" />
          <div className="w-14 h-9 rounded-sm border border-hairline bg-surface p-2 flex flex-col justify-between">
            <span className="h-1 w-7 rounded-pill bg-strong" />
            <span className="h-1 w-6 rounded-pill bg-recessed" />
          </div>
        </div>
      </div>

      <div className="flex-1 min-w-0 flex flex-col justify-between px-3.5 py-2.5 gap-1">
        <div className="space-y-0.5 min-w-0">
          {renderTitle("text-caption font-semibold text-ink tracking-tight")}
          {trimmedSnippet ? (
            <p className="text-micro text-ink-secondary line-clamp-1">{trimmedSnippet}</p>
          ) : (
            <p className="text-micro text-ink-muted line-clamp-1">无限画布 · 点击展开白板</p>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 text-micro text-ink-muted pt-0.5">
          <div className="min-w-0 truncate">{renderSpaceFooterLabel()}</div>
          <div className="flex items-center gap-1.5 shrink-0">
            {renderStatusBadges()}
            {updatedLabel ? <span className="tabular-nums shrink-0">{updatedLabel}</span> : null}
            {headerAction ? (
              <div className="relative z-10 inline-flex items-center shrink-0">{headerAction}</div>
            ) : null}
          </div>
        </div>
      </div>
    </>
  ) : (
    <>
      {coverSrc ? (
        <img
          src={coverSrc}
          alt=""
          className="w-full h-9 object-cover block border-b border-hairline shrink-0"
        />
      ) : coverGradient ? (
        <div
          aria-hidden="true"
          className="w-full h-7 border-b border-hairline shrink-0"
          style={{ background: coverGradient }}
        />
      ) : null}

      <div className="flex-1 min-w-0 flex flex-col justify-between p-4 gap-2">
        <div className="space-y-1.5 min-w-0">
          {renderTitle(
            "text-ui font-semibold text-ink tracking-tight",
            hasNoteCover ? "line-clamp-1" : "line-clamp-2",
          )}
          {trimmedSnippet ? (
            <p
              className={cn(
                "text-caption text-ink-secondary leading-relaxed break-words",
                hasNoteCover ? "line-clamp-3" : "line-clamp-4",
              )}
            >
              {trimmedSnippet}
            </p>
          ) : (
            <p className="text-caption text-ink-muted">空白笔记</p>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 text-micro text-ink-muted pt-1">
          <div className="min-w-0 truncate">{renderSpaceFooterLabel()}</div>
          <div className="flex items-center gap-1.5 shrink-0">
            {renderStatusBadges()}
            {updatedLabel ? <span className="tabular-nums shrink-0">{updatedLabel}</span> : null}
            {headerAction ? (
              <div className="relative z-10 inline-flex items-center shrink-0">{headerAction}</div>
            ) : null}
          </div>
        </div>
      </div>
    </>
  );

  const sharedClassName = cn(
    "group w-full h-[192px] text-left flex flex-col items-stretch border border-hairline hover:border-subtle rounded-card overflow-hidden transition-colors duration-150",
    isCanvasCard ? "bg-surface" : "silan-paper-sheet bg-surface",
  );

  if (hasInteractiveExtras) {
    return (
      <div
        data-paper-tone={isCanvasCard ? undefined : paperTone}
        className={cn(
          sharedClassName,
          "relative has-[[data-card-trigger]:focus-visible]:outline-2 has-[[data-card-trigger]:focus-visible]:outline-offset-2 has-[[data-card-trigger]:focus-visible]:outline-accent",
        )}
      >
        {cardInner}
      </div>
    );
  }

  return (
    <button
      type="button"
      data-paper-tone={isCanvasCard ? undefined : paperTone}
      onClick={onClick}
      className={cn(
        sharedClassName,
        "cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
      )}
    >
      {cardInner}
    </button>
  );
}
