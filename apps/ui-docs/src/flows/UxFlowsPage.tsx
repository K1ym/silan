import { useState } from "react";
import { Badge, cn } from "@silan/ui/core";
import { SilanUiIcon } from "@silan/ui/icons";
import type { StudioViewport } from "../lib/studioTypes";
import {
  MobileOneHandFlow,
  PrivacyBoundaryFlow,
  S2ExecutionSteerFlow,
} from "./S2AndPrivacyFlows";
import { DynamicNoteCoeditFlow, TodayMorningFlow } from "./TodayAndNoteFlows";
import {
  UX_SCENARIO_OPTIONS,
  UxDirectorBar,
  type UxDirectorScenario,
} from "./UxDirectorBar";

export type UxJourneyId = "today" | "s2" | "note" | "privacy" | "mobile";

export interface UxFlowsPageProps {
  activeJourney: UxJourneyId;
  onSelectJourney: (id: UxJourneyId) => void;
  dark: boolean;
  onToggleDark: () => void;
  viewport: StudioViewport;
  onViewportChange: (v: StudioViewport) => void;
  notify: (msg: string) => void;
}

const JOURNEYS: readonly {
  id: UxJourneyId;
  step: string;
  title: string;
  summary: string;
}[] = [
  {
    id: "today",
    step: "01",
    title: "早晨打开 Today",
    summary: "日历切日 · 随手记与多空间挂载 · 个人 Wiki 回执撤销 · 双向跟进",
  },
  {
    id: "s2",
    step: "02",
    title: "S2 执行与打断",
    summary: "实时思考计时 · 展开工具步骤 · 运行中软插话 · 2PC 确认与一键撤回",
  },
  {
    id: "note",
    step: "03",
    title: "动态笔记共编",
    summary: "格式与表格浮栏 · / 区块菜单 · 人工块保护 · 边注 2 次忽略归档 · 409 冲突",
  },
  {
    id: "privacy",
    step: "04",
    title: "隐私边界与遗忘",
    summary: "粘贴凭据脱敏拦截 · 信任单元封套调档 · 彻底遗忘二次确认与诚实空态",
  },
  {
    id: "mobile",
    step: "05",
    title: "390px 单手实操",
    summary: "顶栏抽屉导航 · 底部折入托盘审批 · 流式记忆引用 · 拇指区快捷输入",
  },
];

/**
 * Tab 2 · Interactive UX Flows Studio Page.
 * Hosts 5 zero-backend deterministic journeys composed from real `@silan/ui` components,
 * paired with the floating bottom `UxDirectorBar` scenario injector.
 */
export function UxFlowsPage({
  activeJourney,
  onSelectJourney,
  dark,
  onToggleDark,
  viewport,
  onViewportChange,
  notify,
}: UxFlowsPageProps) {
  const [scenario, setScenario] = useState<UxDirectorScenario>("normal");
  const [resetNonce, setResetNonce] = useState(0);

  const currentJourney = JOURNEYS.find((j) => j.id === activeJourney) ?? JOURNEYS[0]!;
  const currentScenarioMeta =
    UX_SCENARIO_OPTIONS.find((s) => s.id === scenario) ?? UX_SCENARIO_OPTIONS[1]!;

  const handleResetJourney = () => {
    setResetNonce((n) => n + 1);
    notify(`已重置「${currentJourney.title}」至初始体验状态`);
  };

  const handleScenarioChange = (next: UxDirectorScenario) => {
    setScenario(next);
    const meta = UX_SCENARIO_OPTIONS.find((s) => s.id === next);
    if (meta) notify(`导演控制条已注入：${meta.label}`);
  };

  const flowProps = { scenario, resetNonce, notify, dark, onToggleDark };

  const renderJourneyStage = () => {
    if (activeJourney === "today") return <TodayMorningFlow {...flowProps} />;
    if (activeJourney === "s2") return <S2ExecutionSteerFlow {...flowProps} />;
    if (activeJourney === "note") return <DynamicNoteCoeditFlow {...flowProps} />;
    if (activeJourney === "privacy") return <PrivacyBoundaryFlow {...flowProps} />;
    return <MobileOneHandFlow {...flowProps} />;
  };

  const wrapInMobileFrame = viewport === "mobile" && activeJourney !== "mobile";

  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-5 px-4 pt-5 pb-12 sm:px-6">
      {/* 5-Journey Selector Strip */}
      <nav
        aria-label="核心交互体验流程选择"
        className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5"
      >
        {JOURNEYS.map((j) => {
          const active = j.id === activeJourney;
          return (
            <button
              key={j.id}
              type="button"
              aria-current={active ? "page" : undefined}
              data-journey-tab={j.id}
              onClick={() => onSelectJourney(j.id)}
              className={cn(
                "flex flex-col items-start gap-1 rounded-card border px-3.5 py-2.5 text-left transition-colors duration-fast",
                active
                  ? "border-line-accent bg-accent-tint shadow-hairline"
                  : "border-line bg-surface hover:bg-hover",
              )}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span
                  className={cn(
                    "font-mono font-normal text-micro tabular-nums",
                    active ? "text-accent-ink" : "text-ink-4",
                  )}
                >
                  {j.step}
                </span>
                {active && <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />}
              </div>
              <div className={cn("text-ui font-medium", active ? "text-ink" : "text-ink-2")}>
                {j.title}
              </div>
              <p className="line-clamp-2 text-micro leading-relaxed text-ink-3">{j.summary}</p>
            </button>
          );
        })}
      </nav>

      {/* Active Journey Context Banner */}
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-line-soft bg-canvas px-4 py-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <SilanUiIcon name="playbook" size={14} active />
            <span className="font-mono font-normal text-meta text-accent-ink tabular-nums">
              {currentJourney.step}
            </span>
            <h2 className="font-display text-subhead font-heading text-ink">
              {currentJourney.title}
            </h2>
            <Badge tone={scenario === "rate_limit_429" ? "red" : scenario === "approval_pending" ? "amber" : "accent"} pill>
              当前场景：{currentScenarioMeta.label}
            </Badge>
          </div>
          <p className="mt-1 text-meta text-ink-3">{currentJourney.summary}</p>
        </div>

        <div className="flex shrink-0 items-center gap-2 text-micro text-ink-4">
          <span>零后端确定性状态机</span>
          <span>·</span>
          <span>实时组合 @silan/ui 真实组件</span>
        </div>
      </header>

      {/* Interactive Journey Stage */}
      <main
        className={cn(
          "studio-stage-grid rounded-sheet border border-line-soft p-4 sm:p-6",
          activeJourney === "mobile" && "flex justify-center",
        )}
      >
        {activeJourney === "mobile" ? (
          renderJourneyStage()
        ) : wrapInMobileFrame ? (
          <div className="studio-mobile-bezel mx-auto p-3.5">{renderJourneyStage()}</div>
        ) : (
          <div className="mx-auto w-full max-w-[1160px]">{renderJourneyStage()}</div>
        )}
      </main>

      {/* Floating Bottom UX Director Bar */}
      <UxDirectorBar
        scenario={scenario}
        onScenarioChange={handleScenarioChange}
        dark={dark}
        onToggleDark={onToggleDark}
        viewport={viewport}
        onViewportChange={onViewportChange}
        onResetJourney={handleResetJourney}
      />
    </div>
  );
}
