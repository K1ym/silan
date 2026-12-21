import type { ReactNode } from "react";
import { cn } from "../lib/cn";
import type { SilanTone } from "../lib/types";

const DOT_TONE_CLASS: Record<SilanTone, string> = {
  neutral: "bg-line-strong",
  accent: "bg-accent",
  green: "bg-green",
  amber: "bg-amber",
  red: "bg-red",
};

export interface SettingsSectionProps {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  tone?: "default" | "danger";
  dividerTop?: boolean;
  divided?: boolean;
  children: ReactNode;
  className?: string;
}

/**
 * Deep composable Settings section shell (`@silan/ui/workspace`).
 * Unifies section headings, optional right-side action slots, and hairline row dividers
 * without forcing one-off settings forms into bloated prop-drilled wrappers.
 */
export function SettingsSection({
  title,
  description,
  action,
  tone = "default",
  dividerTop = false,
  divided = true,
  children,
  className,
}: SettingsSectionProps) {
  return (
    <section
      className={cn(
        dividerTop && "mt-4 border-t border-line-soft pt-4",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 pb-1.5">
        <span
          className={cn(
            "text-meta font-medium",
            tone === "danger" ? "text-red" : "text-ink-4",
          )}
        >
          {title}
        </span>
        {action && <div className="flex shrink-0 items-center gap-1.5">{action}</div>}
      </div>
      {description && <p className="mt-1 mb-2 text-meta text-ink-3">{description}</p>}
      <div className={cn(divided && "divide-y divide-line-soft")}>{children}</div>
    </section>
  );
}

export interface SettingsRowProps {
  title: ReactNode;
  description?: ReactNode;
  statusDot?: SilanTone;
  badge?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
  className?: string;
}

/** Composable single setting row with optional status dot, badge, right control, and expandable body. */
export function SettingsRow({
  title,
  description,
  statusDot,
  badge,
  control,
  children,
  className,
}: SettingsRowProps) {
  return (
    <div className={cn("py-3.5", className)}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-base text-ink">
            {statusDot && (
              <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", DOT_TONE_CLASS[statusDot])} />
            )}
            <span className="min-w-0">{title}</span>
            {badge}
          </div>
          {description && <div className="mt-0.5 text-meta text-ink-3">{description}</div>}
        </div>
        {control && <div className="flex shrink-0 flex-wrap items-center gap-1.5">{control}</div>}
      </div>
      {children}
    </div>
  );
}
