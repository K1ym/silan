import { Icon } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";
import { BasePopover } from "../../primitives/BasePopover.tsx";

export interface SourceCitationItem {
  readonly id: string;
  readonly title: string;
  readonly scope?: string;
  readonly evidenceQuote?: string;
}

export interface SourceCitationsProps {
  readonly items: readonly SourceCitationItem[];
  readonly className?: string;
}

/**
 * Adapted from prompt-kit's MIT `Source` onto native Base UI Popover:
 * Quiet rounded citation pills that reveal memory / Wiki / file provenance on click.
 */
export function SourceCitations({ items, className }: SourceCitationsProps) {
  if (items.length === 0) return null;

  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)} aria-label="引用依据">
      {items.map((item, idx) => (
        <BasePopover
          key={item.id}
          align="start"
          side="top"
          popupClassName="w-[min(320px,calc(100vw-32px))] rounded-card p-4 space-y-2"
          trigger={
            <button
              type="button"
              className="inline-flex items-center gap-2 h-7 px-3 rounded-pill bg-recessed hover:bg-surface-hover text-micro text-ink-secondary hover:text-ink transition-colors cursor-pointer max-w-[208px]"
            >
              <span className="text-micro text-ink-muted tabular-nums">{idx + 1}</span>
              <span className="truncate">{item.title}</span>
            </button>
          }
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Icon name="bookOpen" size="sm" className="text-accent shrink-0" />
              <span className="text-caption font-semibold text-ink truncate">{item.title}</span>
            </div>
            {item.scope ? (
              <span className="text-micro px-2 py-1 rounded-pill bg-recessed text-ink-muted shrink-0">
                {item.scope}
              </span>
            ) : null}
          </div>
          {item.evidenceQuote ? (
            <p className="text-micro text-ink-secondary">{item.evidenceQuote}</p>
          ) : null}
        </BasePopover>
      ))}
    </div>
  );
}
