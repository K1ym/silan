import { cn } from "../lib/cn";
import type { DescriptionItem } from "../lib/types";

export type DescriptionsProps = {
  items: readonly DescriptionItem[];
  columns?: 1 | 2 | 3;
  bordered?: boolean;
  compact?: boolean;
  className?: string;
};

/**
 * Flat CSS Grid key-value audit surface (zero nested cards).
 */
export function Descriptions({
  items,
  columns = 2,
  bordered = true,
  compact = false,
  className,
}: DescriptionsProps) {
  if (items.length === 0) return null;

  return (
    <dl
      className={cn(
        "grid gap-x-5 gap-y-2.5",
        columns === 1 && "grid-cols-1",
        columns === 2 && "grid-cols-1 sm:grid-cols-2",
        columns === 3 && "grid-cols-1 sm:grid-cols-2 md:grid-cols-3",
        bordered && "rounded-card border border-line bg-surface",
        bordered && (compact ? "p-2.5" : "p-3.5"),
        className,
      )}
    >
      {items.map((item, idx) => (
        <div key={`${item.label}-${idx}`} className="min-w-0">
          <dt className="text-micro leading-ui text-ink-4">{item.label}</dt>
          <dd
            className={cn(
              "mt-0.5 min-w-0 break-words text-ui leading-ui text-ink",
              item.mono && "font-mono font-normal text-meta tabular-nums",
            )}
          >
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
