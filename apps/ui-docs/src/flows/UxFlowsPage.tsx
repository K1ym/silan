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
    summary: "流式思考与多步推理链 · 运行中软插话 · 2PC 确认与一键撤回",
  },
  {
    id: "note",
    step: "03",
    title: "动态笔记共编",
    summary: "格式与表格浮栏 · / 区块菜单 · 人工块保护 · 边注 2 次忽略归档",
  },
  {
    id: "privacy",
    step: "04",
    title: "隐私边界与遗忘",
    summary: "粘贴凭据脱敏拦截 · 信任单元封套调档 · 彻底遗忘二次确认",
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
 * with generous bottom clearance (`pb-28`) so the floating frosted `UxDirectorBar` never overlaps content.
 */
export function UxFlowsPage({
  activeJourney,
  onSelectJourney,
  dark,
  onToggleDark,
  viewport,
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
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-6 pt-2 pb-28">
      {/* 5-Journey Selector Strip */}
      <nav
        aria-label="核心交互体验流程选择"
        className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5"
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
                "flex flex-col items-start gap-1.5 rounded-card px-4 py-3 text-left transition-colors duration-fast",
                active
                  ? "bg-accent-tint ring-1 ring-inset ring-line-accent"
                  : "bg-canvas hover:bg-hover",
              )}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span
                  className={cn(
                    "font-mono text-meta font-normal tabular-nums",
                    active ? "text-accent-ink" : "text-ink-4",
                  )}
                >
                  {j.step}
                </span>
                {active && <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />}
              </div>
              <div className={cn("text-ui font-heading", active ? "text-ink" : "text-ink-2")}>
                {j.title}
              </div>
              <p className="line-clamp-2 text-meta leading-ui text-ink-3">{j.summary}</p>
            </button>
          );
        })}
      </nav>

      {/* Borderless Editorial Journey Header */}
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line-soft pb-4">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <SilanUiIcon name="playbook" size={16} active />
            <span className="font-mono text-meta font-normal text-accent-ink tabular-nums">
              {currentJourney.step}
            </span>
            <h2 className="font-display text-heading font-heading tracking-heading text-ink">
              {currentJourney.title}
            </h2>
            <Badge
              tone={
                scenario === "rate_limit_429"
                  ? "red"
                  : scenario === "approval_pending"
                    ? "amber"
                    : "accent"
              }
              pill
            >
              当前场景：{currentScenarioMeta.label}
            </Badge>
          </div>
          <p className="text-base text-ink-2">{currentJourney.summary}</p>
        </div>

        <div className="flex shrink-0 items-center gap-2 text-meta text-ink-4">
          <span>零后端确定性状态机</span>
          <span>·</span>
          <span>实时组合 @silan/ui 真实组件</span>
        </div>
      </header>

      {/* Spacious Interactive Journey Stage */}
      <section
        aria-label="交互旅程舞台"
        className={cn(
          "studio-stage-grid rounded-sheet p-5 ring-1 ring-inset ring-line-soft sm:p-8",
          activeJourney === "mobile" && "flex justify-center",
        )}
      >
        {activeJourney === "mobile" ? (
          renderJourneyStage()
        ) : wrapInMobileFrame ? (
          <div className="studio-mobile-bezel mx-auto p-4">{renderJourneyStage()}</div>
        ) : (
          <div className="mx-auto w-full max-w-[1160px]">{renderJourneyStage()}</div>
        )}
      </section>

      {/* Floating Frosted Glass UX Director Dock */}
      <UxDirectorBar
        scenario={scenario}
        onScenarioChange={handleScenarioChange}
        dark={dark}
        onToggleDark={onToggleDark}
        onResetJourney={handleResetJourney}
      />
    </div>
  );
}
