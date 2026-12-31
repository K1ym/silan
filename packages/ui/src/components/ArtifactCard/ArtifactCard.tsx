import type { ReactNode } from "react";
import type { ArtifactRimTone } from "../../foundation/index.ts";
import { cn } from "../../lib/cn.ts";
import { Icon, type IconName } from "../Icon/Icon.tsx";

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
  statusLabel,
  statusTone = "neutral",
  mountedBadge = false,
  onClick,
}: ArtifactCardProps) {
  const isCanvasCard = icon === "layoutGrid" || icon === "layers";
  const isTextPaperCard = !coverSrc && !isCanvasCard;
  const showSpaceInFooter = Boolean(spaceName && (spaceName !== kindLabel || onSpaceClick));
  const showFooter = Boolean(
    showSpaceInFooter || mountedBadge || statusLabel || (!isTextPaperCard && headerAction),
  );
  const hasInteractiveExtras = Boolean(headerAction || (showSpaceInFooter && onSpaceClick));

  const renderSpaceFooterLabel = () => {
    if (!showSpaceInFooter || !spaceName) return <span />;
    if (onSpaceClick) {
      return (
        <button
          type="button"
          aria-label={`进入空间 ${spaceName}`}
          onClick={onSpaceClick}
          className="relative z-10 inline-flex items-center gap-1 min-w-0 truncate text-ink-secondary hover:text-ink transition-colors cursor-pointer"
        >
          <Icon name="folder" size="sm" className="shrink-0 opacity-75" />
          <span className="truncate">{spaceName}</span>
        </button>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 min-w-0 truncate">
        <Icon name="folder" size="sm" className="shrink-0 opacity-75" />
        <span className="truncate">{spaceName}</span>
      </span>
    );
  };

  const renderStatusBadges = () => (
    <>
      {mountedBadge ? (
        <span className="px-2 py-1 rounded-pill bg-recessed text-ink-secondary">
          原件引用
        </span>
      ) : null}
      {statusLabel ? (
        <span
          className={cn(
            "px-2 py-1 rounded-pill font-medium",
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

  const renderTitle = (headingClassName: string) =>
    hasInteractiveExtras ? (
      <h3 className={headingClassName}>
        <button
          type="button"
          data-card-trigger=""
          onClick={onClick}
          className="block w-full text-left cursor-pointer outline-none after:content-[''] after:absolute after:inset-0 after:z-0"
        >
          <span className="line-clamp-2">{title}</span>
        </button>
      </h3>
    ) : (
      <h3 className={cn(headingClassName, "line-clamp-2")}>{title}</h3>
    );

  const cardInner = (
    <>
      {coverSrc ? (
        <img
          src={coverSrc}
          alt=""
          className="w-full h-[112px] sm:h-[96px] object-cover block shrink-0"
        />
      ) : isCanvasCard ? (
        <div
          aria-hidden="true"
          className="w-full h-[112px] sm:h-[96px] silan-canvas-grid border-b border-hairline p-3 flex items-center justify-center shrink-0"
        >
          <div className="flex items-center gap-2">
            <div
              className="w-12 h-8 rounded-sm bg-surface p-2 flex flex-col justify-between shadow-[var(--shadow-card)]"
            >
              <span className="h-1 w-6 rounded-pill bg-accent opacity-80" />
              <span className="h-1 w-8 rounded-pill bg-recessed" />
            </div>
            <span className="w-4 h-px bg-strong" />
            <div
              className="w-12 h-8 rounded-sm bg-surface p-2 flex flex-col justify-between shadow-[var(--shadow-card)]"
            >
              <span className="h-1 w-6 rounded-pill bg-strong" />
              <span className="h-1 w-6 rounded-pill bg-recessed" />
            </div>
          </div>
        </div>
      ) : null}

      {isTextPaperCard ? (
        <div className="flex-1 min-w-0 flex flex-col p-4 gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-micro font-medium text-ink-muted min-w-0 truncate">
              <Icon name={icon} size="md" className="shrink-0 text-ink-secondary" />
              <span className="truncate">{kindLabel}</span>
            </span>
            {updatedLabel || headerAction ? (
              <div className="flex items-center gap-1.5 shrink-0">
                {updatedLabel ? (
                  <span className="text-micro text-ink-muted tabular-nums shrink-0">
                    {updatedLabel}
                  </span>
                ) : null}
                {headerAction ? (
                  <div className="relative z-10 inline-flex items-center shrink-0">
                    {headerAction}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="space-y-2 min-w-0">
            {renderTitle("text-heading font-semibold text-ink tracking-tight")}
            {snippet ? (
              <p className="text-caption text-ink-secondary line-clamp-4 sm:line-clamp-5 text-pretty">
                {snippet}
              </p>
            ) : (
              <p className="text-caption text-ink-muted">空白笔记 · 点击继续书写</p>
            )}
          </div>

          {showFooter ? (
            <div className="mt-auto pt-2 border-t border-hairline flex items-center justify-between gap-2 text-micro text-ink-muted">
              {renderSpaceFooterLabel()}
              <div className="flex items-center gap-2 shrink-0">{renderStatusBadges()}</div>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="flex-1 min-w-0 flex flex-col p-3 sm:p-4 gap-2">
          <div className="space-y-1">
            {renderTitle("text-ui sm:text-heading font-semibold text-ink tracking-tight")}
            <div className="flex items-center gap-1 text-micro text-ink-muted truncate">
              <Icon name={icon} size="sm" className="shrink-0 opacity-75" />
              <span className="truncate">{kindLabel}</span>
              {updatedLabel ? (
                <>
                  <span>·</span>
                  <span className="shrink-0 tabular-nums">{updatedLabel}</span>
                </>
              ) : null}
            </div>
          </div>

          {snippet ? (
            <p className="hidden sm:block text-caption text-ink-secondary line-clamp-3">
              {snippet}
            </p>
          ) : null}

          {showFooter ? (
            <div className="mt-auto pt-2 border-t border-hairline flex items-center justify-between gap-2 text-micro text-ink-muted">
              {renderSpaceFooterLabel()}
              <div className="flex items-center gap-2 shrink-0">
                {renderStatusBadges()}
                {headerAction ? (
                  <div className="relative z-10 inline-flex items-center shrink-0">
                    {headerAction}
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      )}
    </>
  );

  const sharedClassName =
    "group w-full min-h-[192px] sm:min-h-[224px] text-left flex flex-col items-stretch bg-surface rounded-card overflow-hidden transition-shadow duration-150 shadow-[var(--shadow-card)] hover:shadow-[var(--shadow-card-hover)]";

  if (hasInteractiveExtras) {
    return (
      <div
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
