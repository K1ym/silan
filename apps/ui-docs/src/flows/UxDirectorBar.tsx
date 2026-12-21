import {
  ArrowCounterClockwise,
  Moon,
  SlidersHorizontal,
  Sun,
} from "@silan/ui/icons";
import { cn } from "@silan/ui/core";

export type UxDirectorScenario =
  | "normal"
  | "empty"
  | "slow_stream"
  | "rate_limit_429"
  | "approval_pending";

export interface UxDirectorBarProps {
  scenario: UxDirectorScenario;
  onScenarioChange: (s: UxDirectorScenario) => void;
  dark: boolean;
  onToggleDark: () => void;
  onResetJourney: () => void;
}

export const UX_SCENARIO_OPTIONS: readonly {
  id: UxDirectorScenario;
  label: string;
  hint: string;
  dotClass?: string;
}[] = [
  { id: "empty", label: "首次空态", hint: "展示诚实空态与首次引导" },
  { id: "normal", label: "正常高密度", hint: "完整日常工作流与实时状态", dotClass: "bg-green" },
  { id: "slow_stream", label: "慢网流式", hint: "模拟弱网慢速分段流式输出", dotClass: "bg-accent" },
  { id: "rate_limit_429", label: "429 报错", hint: "注入通道限流回执与重试恢复", dotClass: "bg-red" },
  { id: "approval_pending", label: "审批挂起", hint: "注入待确认审批或 409 冲突", dotClass: "bg-amber" },
];

/**
 * Floating Liquid Frosted Glass UX Director Island.
 * Uses `mat-frosted-panel` and focuses strictly on scenario injection, quick theme check,
 * and journey reset (viewport toggling stays solely in the global `StudioHeader`).
 */
export function UxDirectorBar({
  scenario,
  onScenarioChange,
  dark,
  onToggleDark,
  onResetJourney,
}: UxDirectorBarProps) {
  return (
    <div
      role="region"
      aria-label="交互旅程导演控制条"
      data-ux-director-bar="true"
      className="mat-frosted-panel sticky bottom-5 z-30 mx-auto max-w-full rounded-full px-3.5 py-2"
    >
      <div className="flex flex-wrap items-center justify-center gap-1.5">
        <span className="hidden items-center gap-1.5 pr-1.5 text-meta font-medium text-ink-3 lg:inline-flex">
          <SlidersHorizontal size={14} className="text-accent-ink" />
          <span>场景导演</span>
        </span>

        <div
          role="group"
          aria-label="场景状态注入"
          className="flex flex-wrap items-center gap-1"
        >
          {UX_SCENARIO_OPTIONS.map((opt) => {
            const active = scenario === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                title={opt.hint}
                aria-pressed={active}
                data-scenario-btn={opt.id}
                onClick={() => onScenarioChange(opt.id)}
                className={cn(
                  "inline-flex h-7.5 items-center gap-1.5 rounded-full px-3 text-meta transition-colors duration-fast",
                  active
                    ? "bg-ink font-medium text-surface shadow-btn-primary"
                    : "text-ink-2 hover:bg-hover hover:text-ink",
                )}
              >
                {opt.dotClass && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      active ? "bg-surface" : opt.dotClass,
                    )}
                  />
                )}
                <span className="whitespace-nowrap">{opt.label}</span>
              </button>
            );
          })}
        </div>

        <span aria-hidden="true" className="mx-0.5 hidden h-4 w-px bg-line sm:inline-block" />

        <button
          type="button"
          aria-label={dark ? "切换到瓷白浅色" : "切换到曜石深色"}
          title={dark ? "切换到瓷白浅色" : "切换到曜石深色"}
          onClick={onToggleDark}
          className="inline-flex h-7.5 items-center gap-1.5 rounded-full px-2.5 text-meta text-ink-2 transition-colors hover:bg-hover hover:text-ink"
        >
          {dark ? <Sun size={14} /> : <Moon size={14} />}
          <span className="hidden sm:inline">{dark ? "浅色" : "深色"}</span>
        </button>

        <button
          type="button"
          onClick={onResetJourney}
          className="inline-flex h-7.5 items-center gap-1.5 rounded-full px-3 text-meta font-medium text-accent-ink transition-colors hover:bg-accent-tint"
        >
          <ArrowCounterClockwise size={13.5} />
          <span className="whitespace-nowrap">重置本旅程</span>
        </button>
      </div>
    </div>
  );
}
