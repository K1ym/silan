import { useState, type ReactNode } from "react";
import { Badge, Button, cn } from "@silan/ui/core";
import { SilanLogo } from "@silan/ui/brand";
import {
  ArrowRight,
  CaretDown,
  CaretUp,
  Columns,
  Compass,
  Plug,
} from "@silan/ui/icons";
import type { StudioTab } from "../lib/studioTypes";

export interface OverviewWelcomeProps {
  totalStories: number;
  onJumpStory: (storyId: string) => void;
  onJumpTab: (tab: StudioTab) => void;
}

const ARCHITECTURE_PILLS = [
  { label: "11 组正交分类", tone: "accent" as const, mono: false },
  { label: "@silan/ui/tokens", tone: "neutral" as const, mono: true },
  { label: "@silan/ui/core", tone: "neutral" as const, mono: true },
  { label: "@silan/ui/ai", tone: "neutral" as const, mono: true },
  { label: "@silan/ui/workspace", tone: "neutral" as const, mono: true },
  { label: "@silan/ui/brand", tone: "neutral" as const, mono: true },
  { label: "0 后端耦合", tone: "green" as const, mono: false },
] as const;

interface BrandSwatch {
  name: string;
  hex: string;
  accent?: boolean;
}

const BRAND_SWATCHES: readonly BrandSwatch[] = [
  { name: "瓷白", hex: "#FFFFFF" },
  { name: "曜石", hex: "#0E0E0F" },
  { name: "勿忘我钴蓝", hex: "#2F5FA8", accent: true },
  { name: "赭石", hex: "#C8963E" },
  { name: "苔绿", hex: "#437746" },
  { name: "砖红", hex: "#AB4235" },
];

interface QuickJumpCardSpec {
  id: string;
  title: string;
  badge: string;
  description: string;
  icon: ReactNode;
  onClick: () => void;
}

export function OverviewWelcome({
  totalStories,
  onJumpStory,
  onJumpTab,
}: OverviewWelcomeProps) {
  const [collapsed, setCollapsed] = useState(false);

  const quickCards: readonly QuickJumpCardSpec[] = [
    {
      id: "craft-matrix",
      title: "11 组零件质感与思考流",
      badge: `${totalStories} 组条目`,
      description:
        "从 0. Design Tokens、Headless 基础原语到流式 Reasoning / ChainOfThought 与高级磨砂玻璃材质一站式调校。",
      icon: <Columns size={16} weight="duotone" className="text-accent-ink" />,
      onClick: () => onJumpStory("reasoning-stream"),
    },
    {
      id: "ux-flows",
      title: "5 条零后端 UX 体验旅程",
      badge: "实机流式",
      description:
        "纯前端状态机串联早晨 Today、升级版 S2 思考流与软插话、动态笔记共编、隐私边界及 390px 单手操作。",
      icon: <Compass size={16} weight="duotone" className="text-accent-ink" />,
      onClick: () => onJumpTab("flows"),
    },
    {
      id: "oss-lab",
      title: "外部开源组件 A/B 试验槽",
      badge: "并排对照",
      description:
        "在真实瓷白与曜石 Token 环境中横向评测外部开源组件与内置原语的视觉克制度、折射层次与动效节奏。",
      icon: <Plug size={16} weight="duotone" className="text-accent-ink" />,
      onClick: () => onJumpTab("lab"),
    },
  ];

  return (
    <section
      aria-label="Silan UI Studio 架构与色板导览"
      className="mat-card rounded-card p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-row border border-line bg-canvas">
            <SilanLogo variant="quarter-glass" size={24} state="idle" />
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-title font-medium tracking-heading text-ink">
                Silan UI · Design &amp; UX Studio
              </h1>
              <Badge tone="neutral" pill>
                11 组 · {totalStories} 项交互规范
              </Badge>
            </div>
            <p className="text-ui leading-ui text-ink-3">
              95% 纯中性瓷白与曜石黑 + 唯一品牌色勿忘我钴蓝，融合克制磨砂玻璃与日光折射层次，零后端依赖直看全站真实组件。
            </p>
          </div>
        </div>

        <Button
          variant="quiet"
          size="xs"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((prev) => !prev)}
        >
          <span>{collapsed ? "展开导览" : "收起导览"}</span>
          {collapsed ? <CaretDown size={13} /> : <CaretUp size={13} />}
        </Button>
      </div>

      {!collapsed && (
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-y border-line-soft py-3">
            <div className="flex flex-wrap items-center gap-1.5" aria-label="组件包架构层级">
              {ARCHITECTURE_PILLS.map((pill) => (
                <Badge key={pill.label} tone={pill.tone} mono={pill.mono} pill>
                  {pill.label}
                </Badge>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5" aria-label="基准色板">
              {BRAND_SWATCHES.map((swatch) => (
                <span
                  key={swatch.hex}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-micro",
                    swatch.accent
                      ? "border-line-accent bg-accent-tint text-accent-ink"
                      : "border-line bg-canvas text-ink-2",
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="size-2.5 shrink-0 rounded-full border border-line-strong"
                    style={{ backgroundColor: swatch.hex }}
                  />
                  <span>{swatch.name}</span>
                  <span className="font-mono text-micro font-normal text-ink-3">{swatch.hex}</span>
                </span>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {quickCards.map((card) => (
              <button
                key={card.id}
                type="button"
                onClick={card.onClick}
                className="mat-card-subtle group flex flex-col justify-between gap-2.5 rounded-card p-3.5 text-left transition-colors duration-fast hover:border-line-strong hover:bg-surface"
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 text-ui font-medium text-ink">
                      {card.icon}
                      <span>{card.title}</span>
                    </span>
                    <Badge tone="neutral" pill>
                      {card.badge}
                    </Badge>
                  </div>
                  <p className="text-meta leading-ui text-ink-3">
                    {card.description}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 text-meta font-medium text-accent-ink">
                  <span>立即进入</span>
                  <ArrowRight
                    size={13}
                    className="transition-transform duration-fast group-hover:translate-x-0.5"
                  />
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
