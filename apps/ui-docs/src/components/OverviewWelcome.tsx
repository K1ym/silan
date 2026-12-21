import { useState } from "react";
import {
  Badge,
  Button,
  FrostedPanel,
  ShowcaseHero,
  SpotlightCard,
  cn,
} from "@silan/ui/core";
import { SilanLogo, type SilanMotionState } from "@silan/ui/brand";
import { ThinkingState } from "@silan/ui/ai";
import {
  ArrowRight,
  CaretDown,
  CaretUp,
  Compass,
  Plug,
  SilanUiIcon,
} from "@silan/ui/icons";
import type { StudioTab } from "../lib/studioTypes";

export interface OverviewWelcomeProps {
  totalStories: number;
  onJumpStory: (storyId: string) => void;
  onJumpTab: (tab: StudioTab) => void;
}

const HERO_LOGO_STATES: readonly { id: SilanMotionState; label: string }[] = [
  { id: "wind", label: "微风" },
  { id: "thinking", label: "思考" },
  { id: "working", label: "执行" },
];

export function OverviewWelcome({
  totalStories,
  onJumpStory,
  onJumpTab,
}: OverviewWelcomeProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [logoState, setLogoState] = useState<SilanMotionState>("thinking");

  if (collapsed) {
    return (
      <div className="flex items-center justify-between gap-3 border-b border-line-soft pb-3">
        <div className="flex items-center gap-2.5 text-ui text-ink-3">
          <SilanLogo variant="quarter-glass" size={18} state="idle" />
          <span className="font-display font-medium text-ink">Silan Design System</span>
          <span className="hidden text-meta text-ink-4 sm:inline">
            11 组正交分类 · {totalStories} 组交互规范 · 0 后端耦合
          </span>
        </div>
        <Button
          variant="quiet"
          size="xs"
          aria-expanded={false}
          onClick={() => setCollapsed(false)}
        >
          <span>展开首屏展示</span>
          <CaretDown size={13} />
        </Button>
      </div>
    );
  }

  const heroVisual = (
    <div className="flex flex-col gap-3.5">
      <FrostedPanel padding="md" className="space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-row border border-line bg-surface shadow-hairline">
              <SilanLogo variant="quarter-glass" size={28} state={logoState} />
            </div>
            <div className="min-w-0">
              <div className="font-display text-ui font-heading text-ink">Silan 个人主脑</div>
              <div className="truncate text-meta text-ink-3">勿忘我光学玻璃 · 原生刷新率动效</div>
            </div>
          </div>

          <div className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-inset p-0.5">
            {HERO_LOGO_STATES.map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => setLogoState(st.id)}
                className={cn(
                  "whitespace-nowrap rounded-full px-2.5 py-1 text-micro transition-colors duration-fast",
                  logoState === st.id
                    ? "bg-surface font-medium text-ink shadow-hairline"
                    : "text-ink-3 hover:text-ink",
                )}
              >
                {st.label}
              </button>
            ))}
          </div>
        </div>

        <ThinkingState
          thinking={
            "**正在编排空间记忆与动态笔记差异**\n\n- 校验 `秋季展览空间` 4 份修订记录，确认 `conflicts = 0`\n- 所有外部动作保持在 2PC 待确认边界内，随时可一键撤回"
          }
          isStreaming={logoState !== "wind"}
          hasAnswerText={false}
          elapsedMs={logoState === "wind" ? 2400 : undefined}
          startedAtMs={logoState === "wind" ? undefined : Date.now() - 1800}
          showElapsed
          maxHeightClass="max-h-28"
        />
      </FrostedPanel>

      <div className="grid grid-cols-2 gap-3">
        <SpotlightCard
          variant="frosted"
          padding="sm"
          onClick={() => onJumpStory("craft-effects")}
          className="cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-meta font-medium text-ink">液态磨砂与光感</span>
            <SilanUiIcon name="canvas" size={15} active />
          </div>
          <p className="mt-1 text-meta text-ink-3">
            20px 柔焦折射 + 指针镜面高光，明暗通透。
          </p>
        </SpotlightCard>

        <SpotlightCard
          variant="frosted"
          padding="sm"
          onClick={() => onJumpStory("design-tokens")}
          className="cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-meta font-medium text-ink">95% 纯中性秩序</span>
            <span className="inline-flex items-center gap-1">
              <span className="size-2.5 rounded-full border border-line-strong bg-page" />
              <span className="size-2.5 rounded-full bg-accent" />
              <span className="size-2.5 rounded-full bg-ink" />
            </span>
          </div>
          <p className="mt-1 text-meta text-ink-3">
            瓷白 · 曜石黑与唯一主脑勿忘我钴蓝。
          </p>
        </SpotlightCard>
      </div>
    </div>
  );

  return (
    <div className="relative">
      <ShowcaseHero
        aria-label="Silan Design System 首屏展台"
        backdropTone="cobalt"
        backdropIntensity="vivid"
        eyebrow={
          <>
            <Badge tone="accent" pill>
              @silan/ui · Design System
            </Badge>
            <Badge tone="neutral" pill>
              11 组分类 · {totalStories} 组交互规范
            </Badge>
          </>
        }
        title={
          <>
            Silan Design System
            <span className="mt-1.5 block font-sans text-heading font-heading tracking-heading text-ink-2 sm:text-display">
              以瓷面秩序与光学玻璃，雕琢个人智能体界面
            </span>
          </>
        }
        subtitle="基于 React 19、Base UI 与 Tailwind CSS v4 的纯 Props-Only 组件体系。将 95% 中性排版克制、勿忘我钴蓝焦点与真实液态磨砂层次统一于单一 CSS 令牌真源。"
        actions={
          <>
            <Button
              size="md"
              variant="primary"
              onClick={() => onJumpStory("reasoning-stream")}
              className="h-9.5 px-4 text-ui"
            >
              <span>探索流式思考流</span>
              <ArrowRight size={15} />
            </Button>
            <Button
              size="md"
              variant="secondary"
              onClick={() => onJumpTab("flows")}
              className="h-9.5 px-4 text-ui"
            >
              <Compass size={15} />
              <span>5 条实景 UX 体验</span>
            </Button>
            <Button
              size="md"
              variant="quiet"
              onClick={() => onJumpTab("lab")}
              className="h-9.5 px-3.5 text-ui"
            >
              <Plug size={15} />
              <span>开源 A/B 试验槽</span>
            </Button>
          </>
        }
        meta={
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-meta text-ink-3">
            <span className="font-mono font-normal text-ink-2">@silan/ui/core</span>
            <span aria-hidden="true" className="text-ink-4">·</span>
            <span className="font-mono font-normal text-ink-2">@silan/ui/ai</span>
            <span aria-hidden="true" className="text-ink-4">·</span>
            <span className="font-mono font-normal text-ink-2">@silan/ui/workspace</span>
            <span aria-hidden="true" className="text-ink-4">·</span>
            <span className="text-green">0 后端耦合</span>
          </div>
        }
        visual={heroVisual}
      />

      <Button
        variant="quiet"
        size="xs"
        aria-expanded={true}
        onClick={() => setCollapsed(true)}
        className="absolute top-3.5 right-3.5 z-20"
      >
        <span>收起首屏</span>
        <CaretUp size={13} />
      </Button>
    </div>
  );
}
