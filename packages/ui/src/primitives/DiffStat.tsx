import { cn } from "../lib/cn";

export type DiffStatProps = {
  added: number;
  removed: number;
  blocks?: number;
  showNumbers?: boolean;
  className?: string;
};

type DiffBlockKind = "add" | "del" | "neutral";

function computeDiffBlocks(
  added: number,
  removed: number,
  totalBlocks: number,
): DiffBlockKind[] {
  if (totalBlocks <= 0) return [];
  const total = added + removed;
  if (total === 0) {
    return Array.from({ length: totalBlocks }, () => "neutral");
  }

  let green = 0;
  let red = 0;

  if (total <= totalBlocks) {
    green = added;
    red = removed;
  } else if (added === 0) {
    red = totalBlocks;
  } else if (removed === 0) {
    green = totalBlocks;
  } else if (totalBlocks === 1) {
    green = added >= removed ? 1 : 0;
    red = 1 - green;
  } else {
    green = Math.max(1, Math.min(totalBlocks - 1, Math.round((added / total) * totalBlocks)));
    red = totalBlocks - green;
  }

  const neutral = Math.max(0, totalBlocks - green - red);
  return [
    ...Array.from({ length: green }, () => "add" as const),
    ...Array.from({ length: red }, () => "del" as const),
    ...Array.from({ length: neutral }, () => "neutral" as const),
  ];
}

/**
 * Crisp code/text change summary displaying `+N` / `-M` counters in IBM Plex Mono (weight 400)
 * alongside a proportional micro block bar.
 */
export function DiffStat({
  added,
  removed,
  blocks = 5,
  showNumbers = true,
  className,
}: DiffStatProps) {
  const safeAdded = Number.isFinite(added) ? Math.max(0, Math.round(added)) : 0;
  const safeRemoved = Number.isFinite(removed) ? Math.max(0, Math.round(removed)) : 0;
  const totalBlocks = Number.isFinite(blocks) ? Math.max(0, Math.min(20, Math.round(blocks))) : 5;
  const segments = computeDiffBlocks(safeAdded, safeRemoved, totalBlocks);

  return (
    <span
      role="img"
      aria-label={`+${safeAdded}, -${safeRemoved}`}
      data-silan-control="diff-stat"
      className={cn("inline-flex shrink-0 items-center gap-1.5", className)}
    >
      {showNumbers && (
        <span
          aria-hidden="true"
          className="inline-flex items-center gap-1 font-mono font-normal text-meta leading-none tabular-nums"
        >
          <span className="text-green">+{safeAdded}</span>
          <span className="text-red">-{safeRemoved}</span>
        </span>
      )}
      {segments.length > 0 && (
        <span aria-hidden="true" className="inline-flex items-center gap-0.5">
          {segments.map((segment, idx) => (
            <span
              key={idx}
              className={cn(
                "h-2 w-1.5 rounded-badge",
                segment === "add" && "bg-green",
                segment === "del" && "bg-red",
                segment === "neutral" && "bg-line",
              )}
            />
          ))}
        </span>
      )}
    </span>
  );
}
