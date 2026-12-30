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
  coverSrc,
  statusLabel,
  statusTone = "neutral",
  mountedBadge = false,
  onClick,
}: ArtifactCardProps) {
  const showFooter = Boolean((spaceName && spaceName !== kindLabel) || mountedBadge || statusLabel);

  const isCanvasCard = icon === "layoutGrid" || icon === "layers";

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "group w-full min-h-[192px] sm:min-h-[224px] text-left flex flex-col items-stretch bg-surface rounded-card overflow-hidden transition-shadow duration-150 cursor-pointer shadow-[var(--shadow-card)] hover:shadow-[var(--shadow-card-hover)]",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
      )}
    >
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
              className="w-12 h-8 rounded-sm bg-surface p-2 flex flex-col justify-between"
              style={{ boxShadow: "var(--shadow-card)" }}
            >
              <span className="h-1 w-6 rounded-pill bg-accent opacity-80" />
              <span className="h-1 w-8 rounded-pill bg-recessed" />
            </div>
            <span className="w-4 h-px bg-strong" />
            <div
              className="w-12 h-8 rounded-sm bg-surface p-2 flex flex-col justify-between"
              style={{ boxShadow: "var(--shadow-card)" }}
            >
              <span className="h-1 w-6 rounded-pill bg-strong" />
              <span className="h-1 w-6 rounded-pill bg-recessed" />
            </div>
          </div>
        </div>
      ) : (
        <div
          aria-hidden="true"
          className="w-full h-[112px] sm:h-[96px] bg-recessed flex items-center justify-center text-ink-muted shrink-0"
        >
          <Icon name={icon} size="lg" />
        </div>
      )}

      <div className="flex-1 min-w-0 flex flex-col p-3 sm:p-4 gap-2">
        <div className="space-y-1">
          <h3 className="text-ui sm:text-heading font-semibold text-ink line-clamp-2 tracking-tight">
            {title}
          </h3>
          <div className="flex items-center gap-1 text-micro text-ink-muted truncate">
            <Icon name={icon} size="sm" className="shrink-0 opacity-75" />
            <span className="truncate">{spaceName ?? kindLabel}</span>
            {updatedLabel ? (
              <>
                <span>·</span>
                <span className="shrink-0">{updatedLabel}</span>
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
          <div className="mt-auto pt-2 flex items-center justify-between gap-2 text-micro text-ink-muted">
            {spaceName && spaceName !== kindLabel ? (
              <span className="truncate">{kindLabel}</span>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2 shrink-0">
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
            </div>
          </div>
        ) : null}
      </div>
    </button>
  );
}
