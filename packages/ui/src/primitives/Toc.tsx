import { useId, type ReactNode } from "react";
import { motion } from "motion/react";
import { cn } from "../lib/cn";
import { SILAN_SPRING_GLIDE, SILAN_TRANSITION_INSTANT } from "../lib/motionPresets";
import { useSilanReducedMotion } from "./SilanMotionProvider";

export interface TocHeadingItem {
  id: string;
  text: string;
  level: 1 | 2 | 3;
}

export interface TocProps {
  items: readonly TocHeadingItem[];
  activeId?: string | null;
  onSelect?: (id: string) => void;
  title?: ReactNode;
  ariaLabel?: string;
  className?: string;
}

const LEVEL_INDENT: Readonly<Record<TocHeadingItem["level"], string>> = {
  1: "pl-3 text-ui",
  2: "pl-5 text-meta",
  3: "pl-7 text-meta",
};

/**
 * Calm left-rail editorial Table of Contents for dynamic notes and personal wiki documents.
 * Renders a hairline rail (`border-l border-line`) with a cobalt active hairline indicator (`bg-accent`).
 */
export function Toc({
  items,
  activeId = null,
  onSelect,
  title,
  ariaLabel = "目录导航",
  className,
}: TocProps) {
  const indicatorId = useId();
  const reducedMotion = useSilanReducedMotion();

  if (items.length === 0) return null;

  return (
    <nav
      aria-label={ariaLabel}
      data-silan-control="toc"
      className={cn("min-w-0 select-none", className)}
    >
      {title !== undefined && title !== null && title !== false && (
        <div className="mb-2 text-micro font-medium leading-ui tracking-caps text-ink-4">
          {title}
        </div>
      )}
      <ul className="relative flex flex-col gap-0.5 border-l border-line">
        {items.map((item) => {
          const active = activeId === item.id;
          return (
            <li key={item.id} className="relative min-w-0">
              {active && (
                <motion.span
                  aria-hidden="true"
                  layoutId={indicatorId}
                  transition={reducedMotion ? SILAN_TRANSITION_INSTANT : SILAN_SPRING_GLIDE}
                  className="pointer-events-none absolute -left-px inset-y-1 w-0.5 rounded-full bg-accent"
                />
              )}
              <a
                href={`#${item.id}`}
                aria-current={active ? "location" : undefined}
                title={item.text}
                onClick={(event) => {
                  if (onSelect) {
                    event.preventDefault();
                    onSelect(item.id);
                  }
                }}
                className={cn(
                  "block w-full truncate rounded-control py-1 pr-2 text-left leading-ui outline-none transition-colors duration-fast",
                  "focus-visible:ring-2 focus-visible:ring-ring-accent",
                  LEVEL_INDENT[item.level],
                  active
                    ? "font-medium text-ink"
                    : item.level === 3
                      ? "text-ink-4 hover:text-ink-2"
                      : "text-ink-3 hover:text-ink",
                )}
              >
                {item.text}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
