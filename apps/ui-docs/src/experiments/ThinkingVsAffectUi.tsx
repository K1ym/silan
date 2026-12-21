import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { AnimatedNumber, Badge, Button, ElapsedTime, SegmentedControl, Switch, cn } from "@silan/ui/core";
import { SilanLogo } from "@silan/ui/brand";
import { ThinkingState } from "@silan/ui/ai";
import { ArrowCounterClockwise, CaretDown, CaretRight, CheckCircle, Pause, Play, Pulse } from "@silan/ui/icons";
import { SILAN_TRANSITION_FAST, SILAN_TRANSITION_INSTANT, disclosureVariants, useSilanReducedMotion } from "@silan/ui/motion";
import type { StudioViewport } from "../lib/studioTypes";

export type ThinkingSimPhase = "idle" | "running" | "paused" | "completed";
export type ThinkingSimSpeed = "normal" | "slow";
export type ThinkingCompareMode = "ab" | "a" | "b";

export interface ThinkingVsAffectUiProps {
  displayMode?: ThinkingCompareMode;
  viewport?: StudioViewport;
  dark?: boolean;
  notify?: (msg: string) => void;
}

const SPEED_OPTIONS: readonly ThinkingSimSpeed[] = ["normal", "slow"];
const SPEED_LABELS: Record<ThinkingSimSpeed, string> = {
  normal: "正常网络",
  slow: "慢网模拟",
};

const REASONING_STEPS = [
  "1. 检索本周个人日程与待办备忘，确认周六上午 09:30–11:30 为空白时段。",
  "2. 比对已收藏的阅读书单与出行清单，合并两处重复记录并保留最新备注。",
  "3. 评估每项任务的预计耗时与通勤缓冲，剔除可能重叠的时间窗口。",
  "4. 生成简明行动摘要，并将非紧急条目归入「可延后」备选区。",
] as const;

const FULL_REASONING = REASONING_STEPS.join("\n");
const TOTAL_TOKENS = 216;
const SETTLED_ANSWER = "已为你整理周六上午的轻节奏安排：先处理 30 分钟书单摘录，随后在 10:15 前完成两件外勤准备，其余低优先级事项已移入下周备选。";

const STAGE_LABELS = ["检索上下文", "交叉核对", "排期收敛", "生成答复"] as const;

export interface AffectUiThinkingBarProps {
  thinking: string;
  phase: ThinkingSimPhase;
  expanded: boolean;
  onToggle: (next: boolean) => void;
  startedAtMs?: number;
  elapsedMs: number;
  progress: number;
  tokens: number;
  tokensPerSec: number;
}

/**
 * Isolated Candidate B (MIT `affectUI` cadence-inspired):
 * Composes `@silan/ui/core` `ElapsedTime` + `AnimatedNumber` throughput +
 * quiet hairline progress cadence + collapsible reasoning trace.
 */
export function AffectUiThinkingBar({
  thinking,
  phase,
  expanded,
  onToggle,
  startedAtMs,
  elapsedMs,
  progress,
  tokens,
  tokensPerSec,
}: AffectUiThinkingBarProps) {
  const reducedMotion = useSilanReducedMotion();
  const isRunning = phase === "running";
  const stageIdx = Math.min(STAGE_LABELS.length - 1, Math.floor(progress * STAGE_LABELS.length));
  const pct = Math.round(progress * 100);

  return (
    <div className="rounded-row border border-line bg-canvas/70 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => onToggle(!expanded)}
          aria-expanded={expanded}
          className="inline-flex items-center gap-1.5 text-left text-meta leading-ui text-ink-2 transition-colors hover:text-ink"
        >
          {expanded ? <CaretDown size={12} /> : <CaretRight size={12} />}
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              phase === "completed" ? "bg-green" : phase === "paused" ? "bg-amber" : "bg-accent",
              isRunning && !reducedMotion && "animate-pulse",
            )}
          />
          <span className="font-medium text-ink">
            {phase === "completed"
              ? "已完成推演"
              : phase === "paused"
                ? "推演已暂停"
                : phase === "idle"
                  ? "等待启动"
                  : STAGE_LABELS[stageIdx]}
          </span>
          <span className="text-micro text-ink-3">({pct}%)</span>
        </button>

        <div className="flex flex-wrap items-center gap-2.5 text-micro text-ink-3">
          <span className="inline-flex items-center gap-1 font-mono font-normal">
            <AnimatedNumber value={tokens} />
            <span>tok</span>
          </span>
          <span className="text-line-strong">·</span>
          <span className="inline-flex items-center gap-1 font-mono font-normal">
            <AnimatedNumber value={tokensPerSec} format={(n) => n.toFixed(1)} />
            <span>tok/s</span>
          </span>
          <span className="text-line-strong">·</span>
          <ElapsedTime
            running={isRunning}
            startedAtMs={isRunning ? startedAtMs : undefined}
            elapsedMs={isRunning ? undefined : elapsedMs}
          />
        </div>
      </div>

      {/* Quiet hairline progress cadence rail (zero neon glow) */}
      <div className="relative mt-2.5 h-[2px] w-full overflow-hidden rounded-full bg-line">
        <motion.div
          className={cn("h-full rounded-full", phase === "completed" ? "bg-green" : "bg-accent")}
          initial={false}
          animate={{ width: `${Math.max(phase === "idle" ? 0 : 4, pct)}%` }}
          transition={reducedMotion ? SILAN_TRANSITION_INSTANT : SILAN_TRANSITION_FAST}
        />
        {isRunning && !reducedMotion && (
          <motion.span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 w-16 rounded-full bg-surface/75"
            initial={{ left: "-20%" }}
            animate={{ left: "110%" }}
            transition={{ duration: 1.8, repeat: Infinity, ease: "linear" }}
          />
        )}
      </div>

      <AnimatePresence initial={false}>
        {expanded && thinking.trim().length > 0 && (
          <motion.div
            key="affect-reasoning"
            variants={disclosureVariants}
            initial={reducedMotion ? false : "hidden"}
            animate="visible"
            exit={reducedMotion ? undefined : "exit"}
            className="mt-2.5 max-h-32 overflow-y-auto border-t border-line-soft pt-2 whitespace-pre-wrap text-ui leading-prose text-ink-3"
          >
            {thinking}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function ThinkingVsAffectUi({
  displayMode = "ab",
  viewport = "desktop",
  notify,
}: ThinkingVsAffectUiProps) {
  const reducedMotion = useSilanReducedMotion();
  const [phase, setPhase] = useState<ThinkingSimPhase>("running");
  const [speed, setSpeed] = useState<ThinkingSimSpeed>("normal");
  const [expanded, setExpanded] = useState(true);
  const [charCount, setCharCount] = useState<number>(Math.round(FULL_REASONING.length * 0.32));
  const [elapsedMs, setElapsedMs] = useState<number>(1400);
  const [runAnchorMs, setRunAnchorMs] = useState<number>(() => Date.now() - 1400);
  const lastTickRef = useRef<number>(Date.now());
  const charCountRef = useRef<number>(charCount);
  charCountRef.current = charCount;

  useEffect(() => {
    if (phase !== "running") return;
    lastTickRef.current = Date.now();
    const tickMs = reducedMotion ? 260 : 110;
    const charsPerSec = speed === "normal" ? 28 : 9;

    const id = globalThis.setInterval(() => {
      const now = Date.now();
      const dt = Math.max(0, now - lastTickRef.current);
      lastTickRef.current = now;
      setElapsedMs((prev) => prev + dt);
      const step = Math.max(1, Math.round((charsPerSec * dt) / 1000));
      const next = Math.min(FULL_REASONING.length, charCountRef.current + step);
      charCountRef.current = next;
      setCharCount(next);
      if (next >= FULL_REASONING.length) {
        setPhase("completed");
        setExpanded(false);
      }
    }, tickMs);

    return () => globalThis.clearInterval(id);
  }, [phase, speed, reducedMotion]);

  const handleStart = useCallback(() => {
    const startFromZero = phase === "idle" || phase === "completed";
    const baseElapsed = startFromZero ? 0 : elapsedMs;
    if (startFromZero) {
      setCharCount(6);
      setElapsedMs(0);
    }
    setRunAnchorMs(Date.now() - baseElapsed);
    setPhase("running");
    setExpanded(true);
  }, [elapsedMs, phase]);

  const handlePause = useCallback(() => {
    if (phase !== "running") return;
    setPhase("paused");
  }, [phase]);

  const handleComplete = useCallback(() => {
    setCharCount(FULL_REASONING.length);
    setElapsedMs((prev) => (prev < 800 ? 3200 : prev));
    setPhase("completed");
    setExpanded(false);
    notify?.("已同步切换至思考完成态");
  }, [notify]);

  const handleReset = useCallback(() => {
    setPhase("idle");
    setCharCount(0);
    setElapsedMs(0);
    setExpanded(true);
  }, []);

  const visibleReasoning = useMemo(() => FULL_REASONING.slice(0, charCount), [charCount]);
  const progress = FULL_REASONING.length > 0 ? charCount / FULL_REASONING.length : 0;
  const tokens = Math.round(progress * TOTAL_TOKENS);
  const tokensPerSec = useMemo(() => {
    if (phase === "idle" || phase === "paused") return 0;
    if (phase === "completed") return elapsedMs > 0 ? Math.min(99, (TOTAL_TOKENS * 1000) / Math.max(800, elapsedMs)) : 0;
    const base = speed === "normal" ? 44.6 : 13.8;
    const wave = ((charCount % 7) - 3) * (speed === "normal" ? 1.1 : 0.4);
    return Math.max(4, base + wave);
  }, [charCount, elapsedMs, phase, speed]);

  const logoState = phase === "running" ? "thinking" : phase === "completed" ? "done" : "idle";
  const showA = displayMode === "ab" || displayMode === "a";
  const showB = displayMode === "ab" || displayMode === "b";
  const isMobile = viewport === "mobile";

  const paneA = (
    <section className="mat-card flex flex-col gap-3.5 rounded-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Badge tone="neutral" mono className="font-normal">A · 现行</Badge>
            <h3 className="text-base font-medium text-ink">Silan ThinkingState</h3>
          </div>
          <p className="text-meta leading-ui text-ink-3">
            来自 <span className="font-mono font-normal text-ink-2">@silan/ui/ai</span> · 1px 纸边折线披露 + <span className="font-mono font-normal text-ink-2">SilanLogo</span> 自然状态
          </p>
        </div>
        <Badge tone="neutral" mono className="font-normal">{phase}</Badge>
      </div>

      <div className="rounded-row border border-line bg-page p-4">
        <div className="mb-3 flex items-center gap-2">
          <SilanLogo size={20} variant="quarter-glass" state={logoState} />
          <span className="text-ui font-medium text-ink">思澜</span>
          <span className="text-micro text-ink-3">
            {phase === "running" ? "正在整理思路" : phase === "completed" ? "已整理完毕" : phase === "paused" ? "暂停中" : "待命"}
          </span>
        </div>

        {visibleReasoning.trim().length > 0 ? (
          <ThinkingState
            thinking={visibleReasoning}
            isStreaming={phase === "running"}
            hasAnswerText={phase === "completed"}
            expanded={expanded}
            onToggle={setExpanded}
            startedAtMs={phase === "running" ? runAnchorMs : undefined}
            elapsedMs={phase === "running" ? undefined : elapsedMs}
            showElapsed
          />
        ) : (
          <div className="border-l border-line-strong pl-3 text-meta text-ink-3">
            点击上方「开始」启动实时思考过程对比
          </div>
        )}

        {phase === "completed" && (
          <p className="mt-3 text-base leading-prose text-ink">{SETTLED_ANSWER}</p>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-3 text-meta text-ink-3">
        <span>视觉密度：极简无框，仅保留左导引线与耗时</span>
        <span className="font-mono font-normal">0 额外进度条</span>
      </div>
    </section>
  );

  const paneB = (
    <section className="mat-card flex flex-col gap-3.5 rounded-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Badge tone="accent" mono className="font-normal">B · 候选</Badge>
            <h3 className="text-base font-medium text-ink">MIT affectUI 实时节奏条</h3>
          </div>
          <p className="text-meta leading-ui text-ink-3">
            组合 <span className="font-mono font-normal text-ink-2">ElapsedTime</span> + <span className="font-mono font-normal text-ink-2">AnimatedNumber</span> 吞吐 + 2px 静谧钴蓝进度细线
          </p>
        </div>
        <Badge tone={reducedMotion ? "amber" : "accent"} mono className="font-normal">
          {reducedMotion ? "reduced" : "cadence"}
        </Badge>
      </div>

      <div className="rounded-row border border-line bg-page p-4">
        <div className="mb-3 flex items-center gap-2">
          <SilanLogo size={20} variant="quarter-glass" state={logoState} />
          <span className="text-ui font-medium text-ink">思澜</span>
          <span className="inline-flex items-center gap-1 text-micro text-ink-3">
            <Pulse size={12} className="text-accent" />
            <span>{speed === "slow" ? "慢网节奏校准" : "标准流式节奏"}</span>
          </span>
        </div>

        <AffectUiThinkingBar
          thinking={visibleReasoning}
          phase={phase}
          expanded={expanded}
          onToggle={setExpanded}
          startedAtMs={runAnchorMs}
          elapsedMs={elapsedMs}
          progress={progress}
          tokens={tokens}
          tokensPerSec={tokensPerSec}
        />

        {phase === "completed" && (
          <p className="mt-3 text-base leading-prose text-ink">{SETTLED_ANSWER}</p>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-3 text-meta text-ink-3">
        <span>视觉密度：补充阶段进度与吞吐速率，慢网更有确定感</span>
        <span className="font-mono font-normal">tabular-nums</span>
      </div>
    </section>
  );

  return (
    <div className="flex flex-col gap-4">
      {/* Synchronized Simulation Controls */}
      <div className="mat-card-subtle flex flex-wrap items-center justify-between gap-3 rounded-card p-3.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant={phase === "running" ? "secondary" : "primary"}
            onClick={handleStart}
            disabled={phase === "running"}
          >
            <Play size={13} />
            <span>{phase === "paused" ? "继续" : "开始"}</span>
          </Button>
          <Button size="sm" variant="secondary" onClick={handlePause} disabled={phase !== "running"}>
            <Pause size={13} />
            <span>暂停</span>
          </Button>
          <Button size="sm" variant="secondary" onClick={handleComplete} disabled={phase === "completed"}>
            <CheckCircle size={13} />
            <span>直接完成</span>
          </Button>
          <Button size="sm" variant="quiet" onClick={handleReset}>
            <ArrowCounterClockwise size={13} />
            <span>重置</span>
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="text-meta font-medium text-ink-2">网络节奏</span>
            <SegmentedControl
              options={SPEED_OPTIONS}
              value={speed}
              onChange={setSpeed}
              labels={SPEED_LABELS}
            />
          </div>

          <label className="flex items-center gap-2 text-meta text-ink-2">
            <span>展开思考日志</span>
            <Switch checked={expanded} onChange={setExpanded} label="展开思考日志" />
          </label>
        </div>
      </div>

      {/* Side-by-Side / Single Stage */}
      <div
        className={cn(
          "grid gap-4",
          !isMobile && displayMode === "ab" ? "grid-cols-1 lg:grid-cols-2" : "grid-cols-1",
        )}
      >
        {showA && (isMobile ? <div className="studio-mobile-bezel mx-auto p-3">{paneA}</div> : paneA)}
        {showB && (isMobile ? <div className="studio-mobile-bezel mx-auto p-3">{paneB}</div> : paneB)}
      </div>
    </div>
  );
}
