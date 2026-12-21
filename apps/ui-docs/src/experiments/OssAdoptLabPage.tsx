import { useMemo, useState } from "react";
import { Badge, CopyButton, SegmentedControl, cn } from "@silan/ui/core";
import {
  CheckCircle,
  Columns,
  Desktop,
  DeviceMobile,
  Eye,
  GitBranch,
  ListChecks,
  Pulse,
  Scales,
  ShieldCheck,
  SlidersHorizontal,
} from "@silan/ui/icons";
import { useSilanReducedMotion } from "@silan/ui/motion";
import type { StudioViewport } from "../lib/studioTypes";
import { AgentTotemVsOpenBotAvatar } from "./AgentTotemVsOpenBotAvatar";
import { ThinkingVsAffectUi } from "./ThinkingVsAffectUi";
import { OverlayScrollSpringLab } from "./OverlayScrollSpringLab";

export type OssExperimentId = "totem-avatar" | "thinking-cadence" | "scroll-spring";
type DisplayMode = "ab" | "a" | "b";
type VerdictId = "promote" | "observe" | "keep-a";
type CriterionStatus = "pass" | "tune" | "hold";

export interface OssAdoptLabPageProps {
  activeExperiment: OssExperimentId;
  onSelectExperiment: (id: OssExperimentId) => void;
  dark: boolean;
  viewport: StudioViewport;
  onViewportChange: (v: StudioViewport) => void;
  notify: (msg: string) => void;
}

interface ExperimentMeta {
  id: OssExperimentId;
  title: string;
  subtitle: string;
  candidateName: string;
  targetPath: string;
  license: string;
  defaultVerdict: VerdictId;
  defaultScores: Record<CriterionKey, CriterionStatus>;
  adoptionSummary: string;
}

const CRITERIA = [
  { key: "restraint", label: "视觉克制度" },
  { key: "fps60", label: "60fps 流畅度" },
  { key: "mobile390", label: "390px 适配" },
  { key: "zeroCoupling", label: "零外部耦合" },
  { key: "licenseMit", label: "许可证 MIT" },
] as const;

type CriterionKey = (typeof CRITERIA)[number]["key"];

const EXPERIMENTS: readonly ExperimentMeta[] = [
  {
    id: "totem-avatar",
    title: "AgentTotem vs open-bot-avatar",
    subtitle: "确定性瓷石图腾与指针追视活态头像并排对比",
    candidateName: "open-bot-avatar 追视模式 (MIT 灵感无嘴瓷釉版)",
    targetPath: "packages/ui/src/brand/AgentTotem.tsx",
    license: "MIT",
    defaultVerdict: "observe",
    defaultScores: {
      restraint: "pass",
      fps60: "pass",
      mobile390: "pass",
      zeroCoupling: "pass",
      licenseMit: "pass",
    },
    adoptionSummary: "可作为 AgentTotem 可选 `interactiveLook` 增强属性引入，默认保持零常驻帧消耗，仅在详情卡片或引导场景启用。",
  },
  {
    id: "thinking-cadence",
    title: "ThinkingState vs affectUI 计时条",
    subtitle: "思考折线披露与实时吞吐节奏进度条对比",
    candidateName: "affectUI 实时节奏条 (MIT 灵感)",
    targetPath: "packages/ui/src/ai/ThinkingState.tsx",
    license: "MIT",
    defaultVerdict: "promote",
    defaultScores: {
      restraint: "pass",
      fps60: "pass",
      mobile390: "pass",
      zeroCoupling: "pass",
      licenseMit: "pass",
    },
    adoptionSummary: "完全基于现有 ElapsedTime 与 AnimatedNumber 组合实现，慢网等待反馈显著更明确，适合以可选紧凑节奏条方式合入。",
  },
  {
    id: "scroll-spring",
    title: "静态滚动 vs ScrollShadow + 弹簧动效",
    subtitle: "硬裁切滚动容器与柔光渐隐 + 弹簧校准弹层对比",
    candidateName: "ScrollShadow 边缘柔光 + Motion 弹簧校准",
    targetPath: "packages/ui/src/primitives/ScrollShadow.tsx",
    license: "MIT",
    defaultVerdict: "promote",
    defaultScores: {
      restraint: "pass",
      fps60: "pass",
      mobile390: "pass",
      zeroCoupling: "pass",
      licenseMit: "pass",
    },
    adoptionSummary: "边缘渐隐与 Snappy 弹簧弹层均使用纯 GPU 合成属性，并在减少动态效果开启时零帧降级为 Instant，建议全站列表与浮层采纳。",
  },
];

const DISPLAY_OPTIONS: readonly DisplayMode[] = ["ab", "a", "b"];
const DISPLAY_LABELS: Record<DisplayMode, string> = {
  ab: "A/B 并排对比",
  a: "仅看 A 现行版",
  b: "仅看 B 候选版",
};

const VIEWPORT_OPTIONS: readonly StudioViewport[] = ["desktop", "mobile"];
const VIEWPORT_LABELS: Record<StudioViewport, string> = {
  desktop: "桌面视口",
  mobile: "390px 窄屏",
};

const VERDICT_OPTIONS: readonly VerdictId[] = ["promote", "observe", "keep-a"];
const VERDICT_LABELS: Record<VerdictId, string> = {
  promote: "建议晋升",
  observe: "保留观察",
  "keep-a": "维持 A 现行版",
};

const STATUS_CYCLE: Record<CriterionStatus, CriterionStatus> = {
  pass: "tune",
  tune: "hold",
  hold: "pass",
};

const STATUS_META: Record<CriterionStatus, { label: string; tone: "green" | "amber" | "red" }> = {
  pass: { label: "通过", tone: "green" },
  tune: { label: "待调优", tone: "amber" },
  hold: { label: "暂缓", tone: "red" },
};

function renderExpIcon(id: OssExperimentId) {
  switch (id) {
    case "totem-avatar":
      return <Eye size={15} />;
    case "thinking-cadence":
      return <Pulse size={15} />;
    case "scroll-spring":
      return <SlidersHorizontal size={15} />;
  }
}

export function OssAdoptLabPage({
  activeExperiment,
  onSelectExperiment,
  dark,
  viewport,
  onViewportChange,
  notify,
}: OssAdoptLabPageProps) {
  const reducedMotion = useSilanReducedMotion();
  const [displayMode, setDisplayMode] = useState<DisplayMode>("ab");

  const [scoreMap, setScoreMap] = useState<Record<OssExperimentId, Record<CriterionKey, CriterionStatus>>>(() => ({
    "totem-avatar": { ...EXPERIMENTS[0].defaultScores },
    "thinking-cadence": { ...EXPERIMENTS[1].defaultScores },
    "scroll-spring": { ...EXPERIMENTS[2].defaultScores },
  }));

  const [verdictMap, setVerdictMap] = useState<Record<OssExperimentId, VerdictId>>(() => ({
    "totem-avatar": EXPERIMENTS[0].defaultVerdict,
    "thinking-cadence": EXPERIMENTS[1].defaultVerdict,
    "scroll-spring": EXPERIMENTS[2].defaultVerdict,
  }));

  const currentMeta = useMemo(
    () => EXPERIMENTS.find((item) => item.id === activeExperiment) ?? EXPERIMENTS[0],
    [activeExperiment],
  );

  const currentScores = scoreMap[currentMeta.id];
  const currentVerdict = verdictMap[currentMeta.id];

  const handleCycleScore = (key: CriterionKey) => {
    setScoreMap((prev) => ({
      ...prev,
      [currentMeta.id]: {
        ...prev[currentMeta.id],
        [key]: STATUS_CYCLE[prev[currentMeta.id][key]],
      },
    }));
  };

  const handleVerdictChange = (next: VerdictId) => {
    setVerdictMap((prev) => ({ ...prev, [currentMeta.id]: next }));
  };

  const promotionNote = useMemo(() => {
    const scoreLines = CRITERIA.map(
      (c) => `- ${c.label}：${STATUS_META[currentScores[c.key]].label}`,
    ).join("\n");

    return [
      `## Silan UI 开源采纳评审结论 · ${currentMeta.title}`,
      `- 实验编号：\`${currentMeta.id}\``,
      `- 候选方案：${currentMeta.candidateName}`,
      `- 晋升目标：\`${currentMeta.targetPath}\``,
      `- 评审结论：**${VERDICT_LABELS[currentVerdict]}**`,
      `- 校验环境：${dark ? "曜石深色 (#0E0E0F)" : "瓷白浅色 (#FFFFFF)"} · ${viewport === "mobile" ? "390px 窄屏" : "桌面视口"} · 减少动态效果=${reducedMotion ? "开启" : "关闭"}`,
      `- 许可证核查：${currentMeta.license}（零外部运行时强耦合）`,
      "",
      "### 五维评审计分卡",
      scoreLines,
      "",
      "### 工程采纳备注",
      currentMeta.adoptionSummary,
    ].join("\n");
  }, [currentMeta, currentScores, currentVerdict, dark, reducedMotion, viewport]);

  return (
    <div className="flex flex-col gap-4 pb-8">
      {/* Isolated OSS Adoption Workflow Banner */}
      <section className="mat-card-subtle flex flex-col gap-2.5 rounded-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <GitBranch size={16} className="text-accent" />
            <h2 className="text-subhead font-medium text-ink">开源试装隔离实验室</h2>
            <Badge tone="accent" mono className="font-normal">experiments/</Badge>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone="neutral" mono className="font-normal">
              {dark ? "Obsidian #0E0E0F" : "Porcelain #FFFFFF"}
            </Badge>
            <Badge tone={reducedMotion ? "amber" : "green"} mono className="font-normal">
              {reducedMotion ? "reduced-motion: on" : "motion: active"}
            </Badge>
          </div>
        </div>

        <p className="text-ui leading-ui text-ink-2">
          所有外部开源交互与动效候选均先在隔离目录完成 A/B 实感验证，避免直接污染
          <span className="mx-1 font-mono font-normal text-ink">@silan/ui</span>
          核心原语；确认达标后再按统一规范合入主库生效全站。
        </p>

        <div className="flex flex-wrap items-center gap-2 text-meta text-ink-3">
          <span className="inline-flex items-center gap-1 rounded-badge bg-surface px-2 py-0.5 text-ink shadow-hairline">
            <span className="font-mono font-normal text-accent-ink">01</span>
            <span>experiments/ 隔离对比</span>
          </span>
          <span aria-hidden>→</span>
          <span className="inline-flex items-center gap-1 rounded-badge bg-surface px-2 py-0.5 text-ink shadow-hairline">
            <span className="font-mono font-normal text-accent-ink">02</span>
            <span>视觉与无障碍评审</span>
          </span>
          <span aria-hidden>→</span>
          <span className="inline-flex items-center gap-1 rounded-badge bg-surface px-2 py-0.5 text-ink shadow-hairline">
            <span className="font-mono font-normal text-accent-ink">03</span>
            <span>确认后晋升入 @silan/ui 生效全站</span>
          </span>
        </div>
      </section>

      {/* 3-Experiment Selector Strip */}
      <div role="tablist" aria-label="开源试装实验列表" className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
        {EXPERIMENTS.map((exp, idx) => {
          const active = exp.id === currentMeta.id;
          return (
            <button
              key={exp.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onSelectExperiment(exp.id)}
              className={cn(
                "flex flex-col gap-1.5 rounded-card border p-3.5 text-left transition-colors",
                active
                  ? "border-line-accent bg-surface shadow-card"
                  : "border-line bg-canvas hover:border-line-strong hover:bg-surface",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className={cn("inline-flex items-center gap-1.5 text-meta font-medium", active ? "text-accent-ink" : "text-ink-3")}>
                  {renderExpIcon(exp.id)}
                  <span className="font-mono font-normal">0{idx + 1}</span>
                </span>
                <Badge tone={active ? "accent" : "neutral"} mono className="font-normal">
                  {exp.license}
                </Badge>
              </div>
              <div className="text-ui font-medium text-ink">{exp.title}</div>
              <p className="text-meta leading-ui text-ink-3">{exp.subtitle}</p>
            </button>
          );
        })}
      </div>

      {/* Display Mode & Viewport Control Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-line bg-surface px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Columns size={15} className="text-ink-3" />
          <span className="text-meta font-medium text-ink-2">视图模式</span>
          <SegmentedControl
            options={DISPLAY_OPTIONS}
            value={displayMode}
            onChange={setDisplayMode}
            labels={DISPLAY_LABELS}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {viewport === "mobile" ? (
            <DeviceMobile size={15} className="text-accent" />
          ) : (
            <Desktop size={15} className="text-ink-3" />
          )}
          <span className="text-meta font-medium text-ink-2">画布宽度</span>
          <SegmentedControl
            options={VIEWPORT_OPTIONS}
            value={viewport}
            onChange={onViewportChange}
            labels={VIEWPORT_LABELS}
          />
        </div>
      </div>

      {/* Live A/B Experiment Workspace */}
      <div>
        {currentMeta.id === "totem-avatar" && (
          <AgentTotemVsOpenBotAvatar
            displayMode={displayMode}
            viewport={viewport}
            dark={dark}
            notify={notify}
          />
        )}
        {currentMeta.id === "thinking-cadence" && (
          <ThinkingVsAffectUi
            displayMode={displayMode}
            viewport={viewport}
            dark={dark}
            notify={notify}
          />
        )}
        {currentMeta.id === "scroll-spring" && (
          <OverlayScrollSpringLab
            displayMode={displayMode}
            viewport={viewport}
            dark={dark}
            notify={notify}
          />
        )}
      </div>

      {/* Compact Decision Scorecard + Promotion Note Generator */}
      <section className="mat-card flex flex-col gap-4 rounded-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Scales size={16} className="text-accent" />
            <h3 className="text-base font-medium text-ink">评审计分卡与晋升结论生成器</h3>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-meta text-ink-3">裁定意见</span>
            <SegmentedControl
              options={VERDICT_OPTIONS}
              value={currentVerdict}
              onChange={handleVerdictChange}
              labels={VERDICT_LABELS}
            />
          </div>
        </div>

        {/* 5-Axis Interactive Scorecard */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {CRITERIA.map((criterion) => {
            const status = currentScores[criterion.key];
            const meta = STATUS_META[status];
            return (
              <button
                key={criterion.key}
                type="button"
                onClick={() => handleCycleScore(criterion.key)}
                title="点击切换该项评审状态"
                className="flex items-center justify-between gap-2 rounded-row border border-line bg-canvas px-3 py-2 text-left transition-colors hover:border-line-strong hover:bg-surface"
              >
                <span className="flex items-center gap-1.5 text-meta text-ink-2">
                  {criterion.key === "licenseMit" ? (
                    <ShieldCheck size={13} className="shrink-0 text-ink-3" />
                  ) : (
                    <CheckCircle size={13} className="shrink-0 text-ink-3" />
                  )}
                  <span className="truncate">{criterion.label}</span>
                </span>
                <Badge tone={meta.tone}>{meta.label}</Badge>
              </button>
            );
          })}
        </div>

        {/* Structured Promotion Conclusion Preview + CopyButton */}
        <div className="rounded-row border border-line bg-canvas p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-meta text-ink-2">
              <ListChecks size={14} className="text-accent" />
              <span>晋升结论草稿</span>
              <span className="font-mono font-normal text-ink-3">→ {currentMeta.targetPath}</span>
            </div>
            <CopyButton
              text={promotionNote}
              label="复制结论"
              copiedLabel="已复制"
              size="sm"
              onCopied={(ok) => notify(ok ? "已复制结构化晋升评审结论" : "复制失败，请手动选中文本")}
            />
          </div>
          <pre className="studio-code-pre max-h-44 overflow-auto whitespace-pre-wrap text-ink-2">
            {promotionNote}
          </pre>
        </div>
      </section>
    </div>
  );
}
