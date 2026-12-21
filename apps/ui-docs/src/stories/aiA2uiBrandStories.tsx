import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  AmbientBackdrop, Badge, Button, Descriptions, DiffStat, DotGrid, FrostedPanel, GlideHighlight,
  MetricStrip, OpticalSurface, Progress, ProgressiveBlur, ShowcaseHero, Snippet, SpotlightCard,
  StatCard, TextShimmer,
  type AmbientBackdropIntensity, type AmbientBackdropTone, type GlideHighlightVariant,
  type OpticalSurfacePadding, type OpticalSurfaceVariant, type ProgressiveBlurSurface,
  type SecretRedactor, type SilanTone,
} from "@silan/ui/core";
import {
  AgentTotem, SilanLogo, TOTEM_EYES, TOTEM_GAZES, TOTEM_GLAZES, TOTEM_SHAPES,
  resolveTotemSpec, type SilanLogoVariant, type SilanMotionState, type TotemGazeId,
  type TotemGlazeId, type TotemShapeId, type TotemState,
} from "@silan/ui/brand";
import {
  CHAIN_OF_THOUGHT_STATUS_LABELS, ChainOfThought, ChainOfThoughtContent, ChainOfThoughtHeader,
  ChainOfThoughtSearchResults, ChainOfThoughtStep, LoadingState, Reasoning, ReasoningContent,
  ReasoningTrigger, StreamingMarkdown, ThinkingState, type ChainOfThoughtStepStatus,
} from "@silan/ui/ai";
import {
  ArrowClockwise, ArrowRight, Brain, Code, Cpu, FileText, HardDrive, Lightning,
  MagnifyingGlass, Play, Plus, ShieldCheck, ShieldWarning, SILAN_UI_ICON_IDS, SilanUiIcon,
  TerminalWindow, type SilanUiIconId,
} from "@silan/ui/icons";
import type { ComponentStoryEntry, MatrixCell, PropApiRow, StoryControlSpec } from "../lib/studioTypes";

function defineStory<P extends Record<string, unknown>>(story: ComponentStoryEntry<P>): ComponentStoryEntry {
  return story as unknown as ComponentStoryEntry;
}

const MATRIX_SLOTS = [
  { id: "default", label: "默认常态", hint: "Default" },
  { id: "hover", label: "悬停 / 交互提示态", hint: "Hover" },
  { id: "focus", label: "键盘聚焦 / 选中态", hint: "Focus" },
  { id: "disabled", label: "禁用 / 只读态", hint: "Disabled" },
  { id: "loading", label: "加载 / 运行流式态", hint: "Loading" },
  { id: "error", label: "异常 / 警示边界态", hint: "Error" },
  { id: "dense-zh", label: "长中文高密度文案", hint: "Dense CJK" },
  { id: "narrow-390", label: "390px 窄屏压力态", hint: "390px", narrow: true },
] as const;

type MatrixTuple = readonly [ReactNode, ReactNode, ReactNode, ReactNode, ReactNode, ReactNode, ReactNode, ReactNode];
const makeMatrix = (cells: MatrixTuple): readonly MatrixCell[] => MATRIX_SLOTS.map((s, i) => ({ ...s, node: cells[i] }));
const sel = (key: string, label: string, pairs: readonly [string, string][]): StoryControlSpec => ({
  key, label, kind: "select", options: pairs.map(([value, lbl]) => ({ value, label: lbl })),
});
const bool = (key: string, label: string): StoryControlSpec => ({ key, label, kind: "boolean" });
const txt = (key: string, label: string, placeholder?: string): StoryControlSpec => ({ key, label, kind: "text", placeholder });
const rng = (key: string, label: string, min: number, max: number, step = 1, unit?: string): StoryControlSpec => ({
  key, label, kind: "range", min, max, step, unit,
});
const api = (name: string, type: string, defaultValue: string, description: string): PropApiRow => ({
  name, type, defaultValue, description,
});

const REASONING_CHUNKS: readonly string[] = [
  "**步骤一：检索空间内最新动态笔记与时间基线**\n\n- 读取 `秋季展览空间` 下 4 份近期修订记录，确认 `baseRevision = 5` 无并发漂移。",
  "\n- 交叉核对场馆东侧自然光监测结果：上午 10:00–11:30 漫射光最均衡，辅以 `3200K` 轨道射灯即可保持画册原色。",
  "\n\n**步骤二：复核预算口径与可逆写入约束**\n\n- 原预算按 `120g` 铜版纸核算；切换为 `135g` 无涂布哑光纸后单册增加 `¥4.2`，总价仍在预留浮额内。",
  "\n- 通过受限沙箱运行 `verify_gallery_schedule()`，确认 `conflicts = 0`、`reversibleLayout = true`。",
  "\n\n**步骤三：收敛回复结构与安全边界**\n\n- 所有修订先以本地草稿呈现，不触发任何外部邮件或日历外发；待用户逐项审阅后再进入确认门禁。",
];
const REASONING_ANSWER_MD = `已完成秋季展览空间 4 份动态笔记与印刷预算的交叉核验：\n\n1. **展陈照明**：东侧主展墙维持 \`3200K\` 暖白补光，与上午自然光无缝衔接；\n2. **画册用纸**：建议采用 \`135g\` 无涂布哑光纸，成本变动在原预算容差范围内；\n3. **安全边界**：当前仅生成本地修订草案，未触发任何外部发送动作。`;

const DEMO_SECRET_RX = /demo_tok_[a-z0-9_]+|https?:\/\/[^/\s:@]+:[^/\s@]+@[^\s/]+/gi;
const DEMO_REDACTOR: SecretRedactor = (raw) => {
  const hits = raw.match(DEMO_SECRET_RX);
  return hits ? { cleaned: raw.replace(DEMO_SECRET_RX, "[已脱敏凭据]"), redactedCount: hits.length } : { cleaned: raw, redactedCount: 0 };
};
const COT_CITATIONS = [
  { id: "mem-light", label: "场馆照明备忘", source: "10月12日 · 空间记忆" },
  { id: "mem-flow", label: "上届观众动线", source: "动态笔记 · 动线.md" },
  { id: "mem-paper", label: "135g 哑光纸报价", source: "印务工坊回执" },
] as const;

const ICON_ZH: Record<SilanUiIconId, string> = {
  memory: "长期记忆", "dynamic-note": "动态笔记", canvas: "协作画布", approval: "确认门禁",
  commitment: "跟进承诺", agent: "协作者", space: "工作空间", privacy: "隐私边界",
  forget: "彻底遗忘", citation: "记忆引用", deliberate: "结构裁决", playbook: "可复用流程",
  "margin-note": "纸边边注", devices: "多端设备", "quick-summon": "快速唤起",
  "model-routing": "通道调度", "secret-vault": "密钥保管库", federation: "安全联邦",
};
const TOTEM_GALLERY: readonly { seed: string; name: string; shape: TotemShapeId; glaze: TotemGlazeId }[] = [
  { seed: "archivist-lin", name: "档案策展", shape: "pebble", glaze: "glacier" },
  { seed: "skeptic-mo", name: "逻辑审校", shape: "pillow", glaze: "obsidian" },
  { seed: "writer-qing", name: "长文润色", shape: "arch", glaze: "celadon" },
  { seed: "planner-he", name: "行程统筹", shape: "capsule", glaze: "limestone" },
  { seed: "curator-wu", name: "书目摘录", shape: "bell", glaze: "mist" },
  { seed: "studio-bai", name: "视觉布展", shape: "cloud", glaze: "bone" },
  { seed: "audio-lan", name: "播客剪辑", shape: "drop", glaze: "slate" },
  { seed: "keeper-tao", name: "账目核对", shape: "crest", glaze: "clay" },
];
const LOGO_CANON_STATES: readonly { id: SilanMotionState; label: string }[] = [
  { id: "idle", label: "静息 idle" }, { id: "wind", label: "微风 wind" },
  { id: "thinking", label: "思考 thinking" }, { id: "working", label: "执行 working" },
  { id: "done", label: "完成 done" },
];

function ReasoningStreamDemo({ showElapsed, showLoadingState, maxHeightClass, surface, chunkSpeedMs, notify }: { showElapsed: boolean; showLoadingState: boolean; maxHeightClass: string; surface: ProgressiveBlurSurface; chunkSpeedMs: number; notify: (m: string) => void }) {
  const [phase, setPhase] = useState<"ready" | "streaming" | "answered">("ready");
  const [runId, setRunId] = useState(0);
  const [chunkCount, setChunkCount] = useState(REASONING_CHUNKS.length);
  const [startedAtMs, setStartedAtMs] = useState<number | undefined>(undefined);
  const [frozenElapsedMs, setFrozenElapsedMs] = useState<number | undefined>(3840);
  const timerRef = useRef<ReturnType<typeof globalThis.setInterval> | null>(null);

  const clearTimer = () => { if (timerRef.current !== null) { globalThis.clearInterval(timerRef.current); timerRef.current = null; } };
  useEffect(() => clearTimer, []);

  const startStream = () => {
    clearTimer();
    setRunId((n) => n + 1);
    setPhase("streaming");
    setChunkCount(1);
    setStartedAtMs(Date.now());
    setFrozenElapsedMs(undefined);
    notify("开始模拟流式思考，Reasoning 轨自动展开并跟随底部滚动");
    timerRef.current = globalThis.setInterval(() => {
      setChunkCount((c) => {
        if (c >= REASONING_CHUNKS.length) { clearTimer(); return REASONING_CHUNKS.length; }
        return c + 1;
      });
    }, Math.max(260, chunkSpeedMs * 5));
  };

  const beginAnswer = () => {
    clearTimer();
    setChunkCount(REASONING_CHUNKS.length);
    setFrozenElapsedMs(startedAtMs !== undefined ? Math.max(700, Date.now() - startedAtMs) : 3840);
    setPhase("answered");
    notify("正文到达：ThinkingState 自动收折为单行「已思考」披露条");
  };

  const resetDemo = () => {
    clearTimer();
    setRunId((n) => n + 1);
    setPhase("ready");
    setChunkCount(REASONING_CHUNKS.length);
    setStartedAtMs(undefined);
    setFrozenElapsedMs(3840);
    notify("已重置流式思考演示");
  };

  const hasAnswerText = phase === "answered";
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-line-soft pb-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="primary" onClick={startStream}><Play size={13} /><span>模拟流式思考</span></Button>
          <Button size="sm" variant="secondary" onClick={beginAnswer} disabled={hasAnswerText}><ArrowRight size={13} /><span>开始输出正文（自动收折）</span></Button>
          <Button size="sm" variant="quiet" onClick={resetDemo}><ArrowClockwise size={13} /><span>重置</span></Button>
        </div>
        <Badge tone={hasAnswerText ? "green" : "accent"} pill>
          {hasAnswerText ? "正文已到达 · 自动收折" : phase === "streaming" ? `流式推演中 (${chunkCount}/${REASONING_CHUNKS.length})` : "流式展开预览"}
        </Badge>
      </div>
      <div className="flex flex-col gap-4 rounded-card bg-surface p-6 shadow-card">
        <ThinkingState
          key={runId} thinking={REASONING_CHUNKS.slice(0, chunkCount).join("")}
          isStreaming={phase === "streaming" || phase === "ready"} hasAnswerText={hasAnswerText}
          startedAtMs={phase === "streaming" ? startedAtMs : undefined} elapsedMs={phase === "streaming" ? undefined : frozenElapsedMs}
          showElapsed={showElapsed} maxHeightClass={maxHeightClass}
        />
        {showLoadingState && !hasAnswerText && (
          <LoadingState label={phase === "streaming" ? "正在流式推演并校验空间记忆索引…" : "等待正文首个片段到达…"} compact />
        )}
        {hasAnswerText && <div className="border-t border-line-soft pt-4"><StreamingMarkdown content={REASONING_ANSWER_MD} /></div>}
      </div>
      <div className="pt-1">
        <div className="mb-2 text-meta text-ink-4">组合原语直调（Reasoning + ReasoningTrigger + ReasoningContent · surface="{surface}"）</div>
        <Reasoning defaultOpen={false} isStreaming={false} elapsedMs={1620}>
          <ReasoningTrigger doneLabel="查看独立 Reasoning 组合原语" showElapsed={showElapsed} />
          <ReasoningContent surface={surface} maxHeightClass="max-h-28" markdown="组合原语允许宿主自定义 `ReasoningTrigger` 标题与 `ProgressiveBlur` 表面色（`page` / `surface` / `canvas`）。" />
        </Reasoning>
      </div>
    </div>
  );
}

function ChainOfThoughtDemo({ defaultOpen, enableRedactor, simulateError, showElapsed, notify }: { defaultOpen: boolean; enableRedactor: boolean; simulateError: boolean; showElapsed: boolean; notify: (m: string) => void }) {
  const [stage, setStage] = useState(4);
  const [redactOn, setRedactOn] = useState(enableRedactor);
  useEffect(() => { setRedactOn(enableRedactor); }, [enableRedactor]);
  const [activeCite, setActiveCite] = useState<string | null>("mem-light");
  const effectiveRedact = redactOn;

  const stepStatus = (idx: number): ChainOfThoughtStepStatus => {
    if (simulateError && idx === 3) return "error";
    if (idx < stage) return "done";
    if (idx === stage) return idx === 1 ? "thinking" : idx === 2 ? "working" : idx === 3 ? "waiting" : "done";
    return "thinking";
  };
  const headerStatus: ChainOfThoughtStepStatus = simulateError ? "error" : stage >= 4 ? "done" : stage === 3 ? "waiting" : stage === 2 ? "working" : "thinking";

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-line-soft pb-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="primary" onClick={() => setStage((s) => Math.min(4, s + 1))} disabled={stage >= 4}><ArrowRight size={13} /><span>推进下一步 ({stage}/4)</span></Button>
          <Button size="sm" variant="quiet" onClick={() => { setStage(1); notify("已重置思考链至第 1 步"); }}><ArrowClockwise size={13} /><span>重置</span></Button>
          <Button size="sm" variant={effectiveRedact ? "secondary" : "danger"} onClick={() => { setRedactOn((v) => !v); notify(!effectiveRedact ? "已启用 SecretRedactor Fail-Closed 脱敏" : "已关闭脱敏（仅演示对照）"); }}>
            {effectiveRedact ? <ShieldCheck size={13} /> : <ShieldWarning size={13} />}<span>SecretRedactor：{effectiveRedact ? "已开启" : "已关闭"}</span>
          </Button>
        </div>
        <Badge tone={effectiveRedact ? "green" : "amber"} pill>{effectiveRedact ? "Fail-Closed 脱敏生效" : "未脱敏对照态"}</Badge>
      </div>
      <div className="rounded-card bg-surface p-6 shadow-card">
        <ChainOfThought defaultOpen={defaultOpen} isStreaming={stage < 4 && !simulateError} redactor={effectiveRedact ? DEMO_REDACTOR : undefined}>
          <ChainOfThoughtHeader status={headerStatus} label="秋季展览布展方案 · 多步推理与受限沙箱核验" stepCount={stage} elapsedMs={stage >= 4 ? 4120 : undefined} startedAtMs={stage < 4 ? Date.now() - 2300 : undefined} showElapsed={showElapsed} />
          <ChainOfThoughtContent>
            <ChainOfThoughtStep title="检索秋季展览空间记忆与纸样引用" status={stepStatus(1)} durationMs={420} defaultOpen icon={<MagnifyingGlass size={14} className="text-ink-3" />} description="按空间范围匹配最近 14 天内的照明备忘、观众动线与印务报价。">
              <ChainOfThoughtSearchResults items={COT_CITATIONS} activeId={activeCite} onSelect={(id) => { setActiveCite(id); notify(`已聚焦记忆引用：${id}`); }} />
            </ChainOfThoughtStep>
            {stage >= 2 && (
              <ChainOfThoughtStep title="读取日历同步连接参数（自动经过 SecretRedactor 脱敏）" status={stepStatus(2)} durationMs={680} defaultOpen icon={<TerminalWindow size={14} className="text-ink-3" />} argsDetail={'caldav.fetch --endpoint="https://cal.studio.local/autumn" --auth="demo_tok_caldav_9f2a8c1e"'}>
                <ChainOfThoughtContent outputPreview="events_loaded=3 | next_walkthrough=Fri 14:00 | credentials_exposed=0" />
              </ChainOfThoughtStep>
            )}
            {stage >= 3 && (
              <ChainOfThoughtStep title="在受限沙箱校验预算合计与工期冲突" status={stepStatus(3)} durationMs={1280} defaultOpen icon={<Cpu size={14} className="text-ink-3" />} description={simulateError ? "预算校验脚本返回工期重叠，已停止继续写入。" : "核对 14 项布展物料与 135g 哑光纸单价浮额。"} outputPreview={simulateError ? "ERR_SCHEDULE_OVERLAP: lighting_test collides with delivery_window" : "total_items=14 | budget_delta=+1.8% | conflicts=0 | status=OK"} />
            )}
            {stage >= 4 && (
              <ChainOfThoughtStep title="整理两份动态笔记修订草案并交由用户确认" status={simulateError ? "error" : "done"} durationMs={340} isLast icon={<Brain size={14} className="text-ink-3" />} description="全部改动保持本地可逆，外部日历与邮件动作须经确认门禁。" />
            )}
          </ChainOfThoughtContent>
        </ChainOfThought>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-meta text-ink-3">
        <span>规范五态文案：</span>
        {(Object.entries(CHAIN_OF_THOUGHT_STATUS_LABELS) as [ChainOfThoughtStepStatus, string][]).map(([k, lbl]) => (
          <Badge key={k} tone={k === "done" ? "green" : k === "error" ? "red" : k === "waiting" ? "amber" : "accent"}>{lbl}</Badge>
        ))}
      </div>
    </div>
  );
}

function A2uiMetricsDemo({ columns, compact, animated, showSpecJson, deltaTone, notify }: { columns: "2" | "3" | "4"; compact: boolean; animated: boolean; showSpecJson: boolean; deltaTone: SilanTone; notify: (m: string) => void }) {
  const [wikiPages, setWikiPages] = useState(148);
  const [monthlyTokens, setMonthlyTokens] = useState(428600);
  const [compilePct, setCompilePct] = useState(84);
  const [addedLines, setAddedLines] = useState(142);
  const [removedLines, setRemovedLines] = useState(18);
  const [specOpen, setSpecOpen] = useState(showSpecJson);
  useEffect(() => { setSpecOpen(showSpecJson); }, [showSpecJson]);
  const showJson = specOpen;

  const surfaceSpec = {
    surfaceId: "a2ui.personal-wiki.telemetry", version: "1.0", space: "秋季展览空间",
    metrics: [
      { label: "已编入个人 Wiki", value: wikiPages, delta: "+12%" },
      { label: "本月推理 Token", value: monthlyTokens, delta: "-8.4%" },
      { label: "本地知识库占用", value: "42.8 MB", delta: "纯本地 SQLite" },
      { label: "可逆操作核验率", value: "100%", delta: "0 未确认外发" },
    ],
    compileProgress: compilePct, diff: { added: addedLines, removed: removedLines },
  };

  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-row border border-line-soft bg-canvas px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone="accent" pill>A2UI SurfaceSpec v1</Badge>
          <Badge tone="green">本地优先</Badge>
          <DiffStat added={addedLines} removed={removedLines} />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="xs" variant="primary" onClick={() => { setWikiPages((n) => n + 1); setMonthlyTokens((n) => n + 1840); setCompilePct((p) => Math.min(100, p + 4)); setAddedLines((a) => a + 24); setRemovedLines((r) => r + 3); notify("已增量编入 1 篇个人 Wiki 条目，指标弹簧跳变更新"); }}>
            <Plus size={12} /><span>编入 +1 条目</span>
          </Button>
          <Button size="xs" variant="secondary" onClick={() => setSpecOpen((v) => !v)}><Code size={12} /><span>{showJson ? "收起 JSON Spec" : "查看 JSON Spec"}</span></Button>
          <Button size="xs" variant="quiet" onClick={() => { setWikiPages(148); setMonthlyTokens(428600); setCompilePct(84); setAddedLines(142); setRemovedLines(18); }}>重置</Button>
        </div>
      </div>
      <MetricStrip
        columns={Number(columns) as 2 | 3 | 4} compact={compact}
        items={[
          { label: "已编入个人 Wiki", value: wikiPages, animated, formatValue: (n) => `${Math.round(n).toLocaleString()} 篇`, delta: "+12%", deltaTone, hint: "自动去重 · 双向引用完备", icon: <FileText size={13.5} /> },
          { label: "本月模型 Token", value: monthlyTokens, animated, formatValue: (n) => `${(n / 1000).toFixed(1)}k`, delta: "-8.4%", deltaTone: "green", hint: "本地检索前置减少上下文冗余", icon: <Lightning size={13.5} /> },
          { label: "本地知识库占用", value: "42.8 MB", delta: "纯本地", deltaTone: "neutral", hint: "含 18 份高分辨率布展图缩略索引", icon: <HardDrive size={13.5} /> },
          { label: "可逆操作核验率", value: "100%", delta: "零越权", deltaTone: "accent", hint: "全部批量修订均留存撤回快照", icon: <ShieldCheck size={13.5} /> },
        ]}
      />
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="flex flex-col justify-between gap-2.5 rounded-card border border-line bg-surface p-3.5">
          <Progress value={compilePct} label="个人 Wiki 增量编排进度" showValue tone={compilePct >= 100 ? "green" : "accent"} />
          <div className="flex items-center justify-between text-micro text-ink-3"><span>最近一次安静整理 · 耗时 1.4s</span><DiffStat added={addedLines} removed={removedLines} blocks={6} /></div>
        </div>
        <Descriptions compact columns={2} items={[
          { label: "Surface ID", value: surfaceSpec.surfaceId, mono: true },
          { label: "绑定空间", value: surfaceSpec.space },
          { label: "写入策略", value: "本地安静回执 · 可一键撤回" },
          { label: "渲染契约", value: "JSON -> @silan/ui/core", mono: true },
        ]} />
      </div>
      {showJson && <pre className="max-h-44 overflow-auto rounded-card border border-line bg-canvas p-3 font-mono text-micro text-ink-2">{JSON.stringify(surfaceSpec, null, 2)}</pre>}
    </div>
  );
}

function CraftEffectsDemo({
  variant,
  padding,
  interactive,
  backdropTone,
  backdropIntensity,
  shimmerActive,
  glideVariant,
  notify,
}: {
  variant: OpticalSurfaceVariant;
  padding: OpticalSurfacePadding;
  interactive: boolean;
  backdropTone: AmbientBackdropTone;
  backdropIntensity: AmbientBackdropIntensity;
  shimmerActive: boolean;
  glideVariant: GlideHighlightVariant;
  notify: (m: string) => void;
}) {
  const railId = useId();
  const [activeTab, setActiveTab] = useState("optics");
  const navItems = [
    { id: "optics", label: "折射" },
    { id: "frosted", label: "磨砂" },
    { id: "spotlight", label: "追光" },
    { id: "blur", label: "渐隐" },
  ] as const;

  return (
    <div className="flex flex-col gap-5">
      {/* Live AmbientBackdrop stage so 20px frosted glass refraction is immediately tangible */}
      <AmbientBackdrop tone={backdropTone} intensity={backdropIntensity} className="p-6 md:p-8">
        <div
          className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 select-none px-6 text-center opacity-22"
          aria-hidden="true"
        >
          <span className="font-display text-display-lg font-title tracking-display text-accent">
            SILAN OPTICAL GLASS
          </span>
        </div>

        <div className="relative z-10 grid grid-cols-1 gap-4 md:grid-cols-2">
          <FrostedPanel padding={padding} interactive={interactive}>
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <Badge tone="neutral" pill>FrostedPanel · 20px 液态磨砂</Badge>
                <SilanLogo variant="quarter-glass" size={24} state="wind" />
              </div>
              <div className="font-display text-subhead font-heading text-ink">通透毛玻璃浮层</div>
              <p className="text-ui leading-prose text-ink-2">
                直接悬浮于 AmbientBackdrop 光场之上，透过 20px 柔焦与 180% 色彩饱和度呈现真实折射层次，自动兼容减弱透明偏好。
              </p>
            </div>
          </FrostedPanel>

          <SpotlightCard variant={variant === "porcelain" ? "surface" : variant === "frosted" ? "frosted" : "refraction"} padding={padding} interactive={interactive}>
            <div className="flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Badge tone="accent" pill>SpotlightCard · 镜面追光</Badge>
                <span className="font-mono text-micro font-normal text-ink-4">{variant}</span>
              </div>
              <div className="font-display text-subhead font-heading text-ink">指针光学高光卡片</div>
              <p className="text-ui leading-prose text-ink-2">
                纯 CSS 变量驱动原生 60–240Hz 指针高光跟随，柔和克制的勿忘我日光折射感，绝无廉价紫粉霓虹噪音。
              </p>
            </div>
          </SpotlightCard>
        </div>

        <div className="relative z-10 mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {(["frosted", "refraction", "cobalt-halo", "porcelain"] as const).map((v) => (
            <OpticalSurface
              key={v}
              variant={v}
              padding="sm"
              interactive
              onClick={() => notify(`查看材质变体：${v}`)}
              className="cursor-pointer"
            >
              <div className="font-mono text-meta font-normal text-ink">{v}</div>
              <div className="mt-1 text-meta text-ink-3">
                {v === "frosted" ? "20px 液态磨砂" : v === "refraction" ? "日光微折射" : v === "cobalt-halo" ? "钴蓝柔晕" : "纯正瓷面"}
              </div>
            </OpticalSurface>
          ))}
        </div>
      </AmbientBackdrop>

      {/* ShowcaseHero compact preview + micro-craft trio */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="flex flex-col justify-between gap-4 rounded-card bg-surface p-5 shadow-card">
          <div>
            <div className="mb-2 text-meta text-ink-4">GlideHighlight 弹簧滑移高亮（variant="{glideVariant}"）</div>
            <div className="inline-flex flex-wrap rounded-full bg-inset p-1">
              {navItems.map((it) => {
                const active = activeTab === it.id;
                return (
                  <button
                    key={it.id}
                    type="button"
                    onClick={() => { setActiveTab(it.id); notify(`GlideHighlight 滑移至：${it.label}`); }}
                    className={`relative z-10 whitespace-nowrap px-3.5 py-1.5 text-meta transition-colors ${active ? "font-medium text-ink" : "text-ink-3 hover:text-ink-2"}`}
                  >
                    {active && <GlideHighlight layoutId={`craft-glide-${railId}`} variant={glideVariant} />}
                    {it.label}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="flex items-center justify-between border-t border-line-soft pt-3">
            <TextShimmer active={shimmerActive} className="text-ui">正在以低对比流光推演空间记忆索引…</TextShimmer>
            <Badge tone={shimmerActive ? "accent" : "neutral"}>{shimmerActive ? "Shimmer 开" : "静态克制"}</Badge>
          </div>
        </div>

        <div className="relative overflow-hidden rounded-card bg-surface p-5 shadow-card">
          <div className="mb-2 text-meta text-ink-4">ProgressiveBlur 光学滚动边缘渐隐</div>
          <div className="relative h-24 overflow-hidden">
            <ProgressiveBlur edge="top" size={20} surface="surface" visible />
            <div className="h-full space-y-1.5 overflow-y-auto py-2 pr-1 text-ui text-ink-2">
              <div>01 · AmbientBackdrop 勿忘我光场底布</div>
              <div>02 · FrostedPanel 20px 液态磨砂浮板</div>
              <div>03 · SpotlightCard 原生帧率镜面高光</div>
              <div>04 · ShowcaseHero 编辑级大留白首屏</div>
              <div>05 · GlideHighlight 物理弹簧滑移底托</div>
            </div>
            <ProgressiveBlur edge="bottom" size={24} surface="surface" visible />
          </div>
        </div>
      </div>

      <ShowcaseHero
        backdropTone={backdropTone}
        backdropIntensity="subtle"
        eyebrow={<Badge tone="accent" pill>ShowcaseHero 原语</Badge>}
        title="大留白编辑级首屏排布"
        subtitle="开箱即用的官网与发布展示首屏骨架，承载 34–44px 大字重标题与浮动光学视窗。"
        actions={<Button size="sm" variant="primary" onClick={() => notify("已触发 ShowcaseHero 行动按钮")}>立即体验</Button>}
      />
    </div>
  );
}

function SilanLogoDemo({ variant, state, size, notify }: { variant: SilanLogoVariant; state: SilanMotionState; size: number; notify: (m: string) => void }) {
  const [pickedState, setPickedState] = useState<SilanMotionState | null>(null);
  useEffect(() => { setPickedState(null); }, [state]);
  const activeState = pickedState ?? state;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-around gap-6 rounded-card border border-line bg-surface p-5">
        <div className="flex flex-col items-center gap-2">
          <SilanLogo variant={variant} state={activeState} size={size} />
          <span className="font-mono text-micro text-ink-3">{variant} · {activeState} · {size}px</span>
        </div>
        <div className="flex items-center gap-5 border-l border-line-soft pl-6">
          {(["quarter-glass", "cobalt", "mono"] as const).map((v) => (
            <div key={v} className="flex flex-col items-center gap-1.5">
              <SilanLogo variant={v} state={activeState} size={36} className="text-ink" />
              <span className="font-mono text-micro text-ink-4">{v === "mono" ? "mono (单色)" : v}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {LOGO_CANON_STATES.map((st) => (
          <button key={st.id} type="button" onClick={() => { setPickedState(st.id); notify(`切换勿忘我自然动效态：${st.label}`); }} className={`flex items-center gap-2 rounded-row border px-2.5 py-1.5 transition-colors ${activeState === st.id ? "border-line-accent bg-accent-tint text-accent-ink" : "border-line-soft bg-canvas text-ink-2 hover:bg-hover"}`}>
            <SilanLogo variant="quarter-glass" state={st.id} size={22} /><span className="font-mono text-micro">{st.id}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function DomainIconsDemo({ active, variant, size, notify }: { active: boolean; variant: "regular" | "duotone"; size: number; notify: (m: string) => void }) {
  const [picked, setPicked] = useState<SilanUiIconId>("memory");
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        {SILAN_UI_ICON_IDS.map((id) => {
          const on = picked === id;
          return (
            <button key={id} type="button" onClick={() => { setPicked(id); notify(`图标 ${id}（${ICON_ZH[id]}）`); }} className={`flex flex-col items-center gap-1.5 rounded-row border px-2 py-2 text-center transition-colors ${on ? "border-line-accent bg-accent-tint text-accent-ink" : "border-line-soft bg-surface text-ink-2 hover:bg-hover hover:text-ink"}`}>
              <SilanUiIcon name={id} size={size} active={active || on} variant={variant} />
              <span className="w-full truncate text-micro">{ICON_ZH[id]}</span>
              <span className="w-full truncate font-mono text-micro text-ink-4">{id}</span>
            </button>
          );
        })}
      </div>
      <Snippet label="当前选中" code={`<SilanUiIcon name="${picked}" size={${size}} ${active ? "active " : ""}variant="${variant}" />`} />
    </div>
  );
}

export const AI_A2UI_BRAND_STORIES: readonly ComponentStoryEntry[] = [
  defineStory({
    id: "reasoning-stream", name: "ThinkingState, Reasoning, ReasoningTrigger, ReasoningContent, LoadingState", titleZh: "流式思考与推理披露",
    category: "ai-chat", importPath: "@silan/ui/ai", summary: "去卡片化左侧发丝轨流式推理披露：组合 Reasoning + Streamdown (CJK) + useStickToBottom + ProgressiveBlur + TextShimmer + ElapsedTime，正文到达即自动收折。", keywords: ["reasoning", "thinking", "streamdown", "shimmer", "elapsed", "loading", "流式思考", "推理披露"],
    initialProps: { showElapsed: true, showLoadingState: true, maxHeightClass: "max-h-48", surface: "surface" as ProgressiveBlurSurface, chunkSpeedMs: 80 },
    controls: [bool("showElapsed", "显示毫秒计时 showElapsed"), bool("showLoadingState", "伴随展示 LoadingState"), sel("maxHeightClass", "思考区最大高度", [["max-h-36", "紧凑 max-h-36"], ["max-h-48", "标准 max-h-48"], ["max-h-64", "舒展 max-h-64"]]), sel("surface", "ProgressiveBlur 表面", [["page", "page 瓷白页底"], ["surface", "surface 卡片面"], ["canvas", "canvas 画布底"]]), rng("chunkSpeedMs", "流式推演节拍", 40, 180, 20, "ms")],
    api: [api("thinking", "string", "required", "ThinkingState 流式 Markdown 推理正文，空串不渲染"), api("isStreaming / hasAnswerText", "boolean", "false", "思考中自动展开；hasAnswerText=true 瞬间收折为单行耗时"), api("Reasoning / Trigger / Content", "Composable Compound", "defaultOpen=false", "基于 Base UI Collapsible + Streamdown + useStickToBottom + ProgressiveBlur"), api("LoadingState", "label / compact / announce", 'label="正在加载…"', "克制单行呼吸等待指示器，遵循 reduced-motion")],
    renderPreview: (p, ctx) => <ReasoningStreamDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <ThinkingState thinking="已完成秋季展览空间 4 份动态笔记校验。" hasAnswerText elapsedMs={2400} />,
      <LoadingState label="正在连接本地空间索引…" compact />,
      <ThinkingState thinking="**核心核对项**：\n- 照明色温 `3200K`\n- 纸张克重 `135g` 无涂布" expanded elapsedMs={3100} />,
      <div className="opacity-50"><LoadingState label="当前无后台推演任务" compact /></div>,
      <ThinkingState thinking="正在流式检索 12 条相关空间记忆并交叉验证…" isStreaming elapsedMs={1850} />,
      <Reasoning defaultOpen elapsedMs={9200}><ReasoningTrigger doneLabel="推演已提前中止（保留已校验片段）" /><ReasoningContent markdown="检测到外部连接超时，已保全本地草稿。" /></Reasoning>,
      <ThinkingState expanded thinking="正在逐条交叉核验秋季独立摄影展布展动线、东侧展墙灯光色温、画册无涂布哑光纸报价以及无障碍语音导览牌安装位之间的全部依赖关系。" elapsedMs={14800} />,
      <div className="flex flex-col gap-1.5"><ThinkingState thinking="窄屏自动折行展示思考过程。" hasAnswerText elapsedMs={1900} /><LoadingState label="读取本地记忆中…" compact /></div>,
    ]),
    buildCode: (p) => `import { ThinkingState, Reasoning, ReasoningTrigger, ReasoningContent, LoadingState } from "@silan/ui/ai";\n\n<ThinkingState thinking={thinkingMd} isStreaming={isThinking} hasAnswerText={hasAnswer} showElapsed={${p.showElapsed}} maxHeightClass="${p.maxHeightClass}" />\n${p.showLoadingState ? `<LoadingState label="正在读取本地空间索引…" compact />\n` : ""}<Reasoning defaultOpen>\n  <ReasoningTrigger doneLabel="思考过程" />\n  <ReasoningContent surface="${p.surface}" markdown={thinkingMd} />\n</Reasoning>`,
  }),

  defineStory({
    id: "chain-of-thought", name: "ChainOfThought, ChainOfThoughtHeader, ChainOfThoughtStep, ChainOfThoughtSearchResults, ChainOfThoughtContent", titleZh: "多步思考链时间轴",
    category: "ai-chat", importPath: "@silan/ui/ai", summary: "多步推理与工具执行时间轴：支持竖向发丝 rail、可点击记忆引用、沙箱 stdout 折叠、fail-closed SecretRedactor 脱敏及规范中文五态徽章。", keywords: ["chain", "thought", "cot", "timeline", "redactor", "citation", "思考链", "时间轴", "脱敏"],
    initialProps: { defaultOpen: true, enableRedactor: true, simulateError: false, showElapsed: true },
    controls: [bool("defaultOpen", "默认展开时间轴"), bool("enableRedactor", "启用 SecretRedactor 脱敏"), bool("simulateError", "模拟步骤未完成态"), bool("showElapsed", "显示耗时计时")],
    api: [api("redactor", "SecretRedactor", "undefined", "透传至所有子步骤与引用胶囊，fail-closed 脱敏参数与输出"), api("status", '"thinking" | "working" | "waiting" | "done" | "error"', '"done"', "规范中文五态：思考中 / 处理中 / 等待确认 / 已完成 / 未完成"), api("ChainOfThoughtSearchResults", "items / activeId / onSelect", 'label="记忆引用"', "渲染可点击 CitationPill 检索来源胶囊列表"), api("argsDetail / outputPreview", "string | null", "undefined", "步骤入参与沙箱 stdout 预览块（自动经 redactor 清洗）")],
    renderPreview: (p, ctx) => <ChainOfThoughtDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <ChainOfThought defaultOpen><ChainOfThoughtHeader status="done" label="已完成 2 步核验" stepCount={2} elapsedMs={1420} /><ChainOfThoughtContent><ChainOfThoughtStep title="读取空间动态笔记" status="done" isLast /></ChainOfThoughtContent></ChainOfThought>,
      <ChainOfThought defaultOpen><ChainOfThoughtHeader status="done" label="记忆引用胶囊" /><ChainOfThoughtContent><ChainOfThoughtSearchResults items={COT_CITATIONS.slice(0, 2)} activeId="mem-light" /></ChainOfThoughtContent></ChainOfThought>,
      <ChainOfThought defaultOpen redactor={DEMO_REDACTOR}><ChainOfThoughtHeader status="working" label="脱敏参数校验" /><ChainOfThoughtContent><ChainOfThoughtStep title="校验连接参数" status="working" defaultOpen isLast argsDetail="token=demo_tok_focus_7721" /></ChainOfThoughtContent></ChainOfThought>,
      <ChainOfThought defaultOpen={false}><ChainOfThoughtHeader label="折叠只读思考链" stepCount={3} elapsedMs={2840} /><ChainOfThoughtContent><ChainOfThoughtStep title="历史步骤" status="done" isLast /></ChainOfThoughtContent></ChainOfThought>,
      <ChainOfThought defaultOpen isStreaming><ChainOfThoughtHeader status="thinking" label="正在流式拆解步骤…" /><ChainOfThoughtContent><ChainOfThoughtStep title="检索本地空间长期记忆" status="thinking" isLast /></ChainOfThoughtContent></ChainOfThought>,
      <ChainOfThought defaultOpen><ChainOfThoughtHeader status="error" label="沙箱核验未完成" /><ChainOfThoughtContent><ChainOfThoughtStep title="工期冲突检查" status="error" defaultOpen isLast outputPreview="ERR_CONFLICT: 14:00 试灯时段已被占用" /></ChainOfThoughtContent></ChainOfThought>,
      <ChainOfThought defaultOpen><ChainOfThoughtHeader status="waiting" label="等待确认：同步修订秋季展览空间三份动态笔记与布展照明参数" stepCount={4} /><ChainOfThoughtContent><ChainOfThoughtStep title="待用户审阅两份动态笔记结构差异与印刷纸样更新" status="waiting" isLast /></ChainOfThoughtContent></ChainOfThought>,
      <ChainOfThought defaultOpen><ChainOfThoughtHeader status="done" label="窄屏思考链" stepCount={2} /><ChainOfThoughtContent><ChainOfThoughtStep title="读取照明备忘" status="done" durationMs={320} /><ChainOfThoughtStep title="生成修订草案" status="waiting" isLast /></ChainOfThoughtContent></ChainOfThought>,
    ]),
    buildCode: (p) => `import { ChainOfThought, ChainOfThoughtHeader, ChainOfThoughtContent, ChainOfThoughtStep, ChainOfThoughtSearchResults } from "@silan/ui/ai";\n\n<ChainOfThought defaultOpen={${p.defaultOpen}}${p.enableRedactor ? " redactor={redactSecrets}" : ""}>\n  <ChainOfThoughtHeader status="${p.simulateError ? "error" : "done"}" label="多步推理核验" stepCount={3} showElapsed={${p.showElapsed}} />\n  <ChainOfThoughtContent>\n    <ChainOfThoughtStep title="检索空间记忆" status="done">\n      <ChainOfThoughtSearchResults items={citations} onSelect={openCitation} />\n    </ChainOfThoughtStep>\n  </ChainOfThoughtContent>\n</ChainOfThought>`,
  }),

  defineStory({
    id: "a2ui-metrics", name: "StatCard, MetricStrip", titleZh: "声明式指标与 A2UI 动态卡片",
    category: "a2ui", importPath: "@silan/ui/core", summary: "面向声明式动态界面生成的指标卡组合画布：以 MetricStrip + StatCard（AnimatedNumber 弹簧数字）+ Progress + DiffStat + Descriptions 映射 SurfaceSpec。", keywords: ["a2ui", "statcard", "metricstrip", "surface", "telemetry", "kpi", "指标卡", "声明式"],
    initialProps: { columns: "3" as "2" | "3" | "4", compact: false, animated: true, showSpecJson: false, deltaTone: "green" as SilanTone },
    controls: [sel("columns", "MetricStrip 列数", [["2", "2 列"], ["3", "3 列"], ["4", "4 列"]]), bool("compact", "紧凑密度 compact"), bool("animated", "弹簧数字 AnimatedNumber"), bool("showSpecJson", "展开 SurfaceSpec JSON"), sel("deltaTone", "主增幅语义色", [["green", "正向 green"], ["accent", "钴蓝 accent"], ["amber", "提示 amber"], ["neutral", "中性 neutral"]])],
    api: [api("value / animated", "string | number / boolean", "animated=false", "StatCard 核心指标值，传数值且 animated=true 时启用弹簧插值"), api("delta / deltaTone", "string / SilanTone", '"neutral"', "右上胶囊增幅/语义徽章"), api("items (MetricStrip)", "readonly StatCardProps[]", "required", "声明式指标数组，自动适配 2 / 3 / 4 列响应式网格"), api("compact", "boolean", "false", "收紧内边距与字号，适配侧栏或抽屉卡片")],
    renderPreview: (p, ctx) => <A2uiMetricsDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <StatCard label="已编入个人 Wiki" value={148} delta="+12%" deltaTone="green" hint="本地 SQLite 索引" />,
      <StatCard label="今日跟进完成" value="6 / 7" delta="86%" deltaTone="accent" action={<Button size="xs" variant="quiet">查看</Button>} />,
      <StatCard label="受控聚焦指标" value="42.8 MB" delta="正常" deltaTone="neutral" className="ring-2 ring-ring-accent" />,
      <div className="opacity-50"><StatCard compact label="已暂停归档空间" value={0} hint="只读不参与自动编排" /></div>,
      <StatCard compact label="正在同步增量索引" value="84%" delta="同步中" deltaTone="accent" hint="预计剩余 3 秒" />,
      <StatCard compact label="外部连接异常" value="2 项" delta="需重授权" deltaTone="red" className="border-line-danger" hint="日历与邮箱 OAuth 令牌过期" />,
      <StatCard label="二零二六秋季独立摄影展个人空间月度知识整理与动态笔记修订总量" value="1,284 篇" delta="+18.4%" deltaTone="green" hint="全部版本均已保留本地撤回快照并可追溯记忆引用" />,
      <MetricStrip compact columns={2} items={[{ label: "Wiki 条目", value: 148, delta: "+4", deltaTone: "green" }, { label: "本月 Token", value: "428k", delta: "-8%", deltaTone: "accent" }]} />,
    ]),
    buildCode: (p) => `import { MetricStrip, StatCard, Progress, DiffStat } from "@silan/ui/core";\n\n<MetricStrip columns={${p.columns}} compact={${p.compact}} items={[\n  { label: "已编入个人 Wiki", value: 148, animated: ${p.animated}, delta: "+12%", deltaTone: "${p.deltaTone}" },\n  { label: "本月模型 Token", value: 428600, animated: ${p.animated}, delta: "-8.4%", deltaTone: "green" },\n]} />`,
  }),

  defineStory({
    id: "craft-effects", name: "AmbientBackdrop, FrostedPanel, SpotlightCard, ShowcaseHero, OpticalSurface, DotGrid, TextShimmer, GlideHighlight, ProgressiveBlur", titleZh: "磨砂玻璃、光场与镜面高光",
    category: "brand-craft", importPath: "@silan/ui/core", summary: "Apple / Linear 级光学材质体系：以 AmbientBackdrop 勿忘我日光/曜石光场承托 20px FrostedPanel 液态磨砂、rAF 追光 SpotlightCard 与 ShowcaseHero 编辑级首屏。", keywords: ["optical", "frosted", "glass", "refraction", "ambient", "spotlight", "hero", "dotgrid", "shimmer", "glide", "blur", "磨砂玻璃", "折射", "光感"],
    initialProps: { variant: "refraction" as OpticalSurfaceVariant, padding: "md" as OpticalSurfacePadding, interactive: true, backdropTone: "studio" as AmbientBackdropTone, backdropIntensity: "vivid" as AmbientBackdropIntensity, shimmerActive: true, glideVariant: "pill" as GlideHighlightVariant },
    controls: [sel("backdropTone", "AmbientBackdrop 光场色调", [["cobalt", "钴蓝 cobalt"], ["studio", "展台 studio"], ["porcelain", "瓷光 porcelain"]]), sel("backdropIntensity", "光场强度 intensity", [["subtle", "柔和 subtle"], ["balanced", "均衡 balanced"], ["vivid", "充沛 vivid"]]), sel("variant", "SpotlightCard 材质", [["frosted", "磨砂 frosted"], ["refraction", "折射 refraction"], ["cobalt-halo", "光晕 cobalt-halo"], ["porcelain", "瓷面 porcelain"]]), sel("padding", "内边距 padding", [["sm", "sm"], ["md", "md"], ["lg", "lg"]]), bool("interactive", "启用光学追光 interactive"), bool("shimmerActive", "激活 TextShimmer 流光"), sel("glideVariant", "GlideHighlight 形态", [["pill", "pill 胶囊"], ["row", "row 行底"], ["underline", "underline 底线"]])],
    api: [api("AmbientBackdrop", 'tone / intensity / grid / botanicalShapes', 'tone="cobalt"', "勿忘我钴蓝与曜石光场底布，令磨砂玻璃展现真实景深折射"), api("SpotlightCard", 'variant / padding / interactive', 'variant="surface"', "rAF 原生刷新率指针镜面高光卡片，零紫粉霓虹噪音"), api("ShowcaseHero", 'eyebrow / title / subtitle / actions / visual', 'backdropTone="cobalt"', "34–44px 大字重无边框编辑级首屏排布原语"), api("FrostedPanel / OpticalSurface", 'variant / padding / interactive', 'variant="frosted"', "20px 柔焦 + 180% 饱和度液态毛玻璃与日光折边")],
    renderPreview: (p, ctx) => <CraftEffectsDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <AmbientBackdrop tone="cobalt" intensity="vivid" className="p-3"><FrostedPanel padding="sm"><span className="text-meta text-ink">FrostedPanel 20px 液态磨砂</span></FrostedPanel></AmbientBackdrop>,
      <SpotlightCard variant="refraction" padding="sm" interactive><span className="text-meta text-ink">SpotlightCard 悬停镜面折光</span></SpotlightCard>,
      <OpticalSurface variant="cobalt-halo" padding="sm" className="ring-2 ring-ring-accent"><span className="text-meta text-ink">cobalt-halo 聚焦光晕层</span></OpticalSurface>,
      <OpticalSurface variant="porcelain" padding="sm" className="opacity-55"><span className="text-meta text-ink-3">porcelain 静态减弱态</span></OpticalSurface>,
      <div className="flex items-center gap-2"><TextShimmer active className="text-meta">正在计算光学折射层…</TextShimmer><Badge tone="accent">流光中</Badge></div>,
      <OpticalSurface variant="porcelain" padding="sm" className="border-line-danger"><span className="text-meta text-red">减弱透明模式已接管实底回退</span></OpticalSurface>,
      <AmbientBackdrop tone="studio" intensity="balanced" className="p-3"><FrostedPanel padding="sm"><span className="text-meta text-ink">纯瓷白与深曜石双极光场下的长中文磨砂玻璃浮板与折射高光边界验证</span></FrostedPanel></AmbientBackdrop>,
      <DotGrid gap={16} className="rounded-card bg-canvas p-2.5"><OpticalSurface variant="refraction" padding="sm"><span className="text-meta text-ink">390px 移动端折射卡</span></OpticalSurface></DotGrid>,
    ]),
    buildCode: (p) => `import { AmbientBackdrop, FrostedPanel, SpotlightCard, ShowcaseHero } from "@silan/ui/core";\n\n<AmbientBackdrop tone="${p.backdropTone}" intensity="${p.backdropIntensity}" className="p-8">\n  <FrostedPanel padding="${p.padding}">液态磨砂浮板</FrostedPanel>\n  <SpotlightCard variant="${p.variant === "porcelain" ? "surface" : p.variant === "frosted" ? "frosted" : "refraction"}" padding="${p.padding}"${p.interactive ? " interactive" : ""}>镜面追光卡</SpotlightCard>\n</AmbientBackdrop>`,
  }),

  defineStory({
    id: "silan-logo", name: "SilanLogo", titleZh: "勿忘我标准标志与自然动效",
    category: "brand-craft", importPath: "@silan/ui/brand", summary: "Canon C-B 1/4 勿忘我液态玻璃标志，支持 quarter-glass / cobalt / mono 三种构型及 idle / wind / thinking / working / done 五态自然流体动效。", keywords: ["logo", "brand", "forget-me-not", "cobalt", "monochrome", "标志", "勿忘我"],
    initialProps: { variant: "quarter-glass" as SilanLogoVariant, state: "idle" as SilanMotionState, size: 64 },
    controls: [sel("variant", "构型 variant", [["quarter-glass", "无框液态玻璃 quarter-glass"], ["cobalt", "钴蓝圆角砖 cobalt"], ["mono", "单色线面 mono"]]), sel("state", "自然动效 state", [["idle", "静息 idle"], ["wind", "微风 wind"], ["thinking", "思考 thinking"], ["working", "执行 working"], ["done", "完成 done"], ["dew", "凝露 dew"], ["bloom", "舒展 bloom"], ["water", "水韵 water"]]), rng("size", "尺寸 size", 24, 128, 4, "px")],
    api: [api("variant", '"cobalt" | "quarter-glass" | "mono"', '"cobalt"', "钴蓝砖、无框液态玻璃或单色剪影（monochrome）"), api("state", '"idle" | "wind" | "thinking" | "working" | "done" | "dew" | "bloom" | "water"', '"idle"', "驱动 silan-motion.css 的自然流体动效状态"), api("size", "number", "24", "SVG 渲染像素宽高")],
    renderPreview: (p, ctx) => <SilanLogoDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <SilanLogo variant="quarter-glass" state="idle" size={44} />,
      <SilanLogo variant="quarter-glass" state="wind" size={44} />,
      <div className="inline-flex rounded-drawer p-1.5 ring-2 ring-ring-accent"><SilanLogo variant="cobalt" size={40} /></div>,
      <SilanLogo variant="mono" size={40} className="text-ink-4 opacity-50" />,
      <div className="flex items-center gap-3"><SilanLogo variant="quarter-glass" state="thinking" size={40} /><SilanLogo variant="quarter-glass" state="working" size={40} /></div>,
      <div className="flex items-center gap-2"><SilanLogo variant="mono" size={32} className="text-red" /><span className="text-meta text-red">离线降级单色态</span></div>,
      <div className="flex items-center gap-3"><SilanLogo variant="cobalt" size={32} /><span className="text-ui text-ink">Silan · 本地优先个人智能操作系统（勿忘我钴蓝专属主脑标识）</span></div>,
      <div className="flex items-center justify-between"><SilanLogo variant="cobalt" size={28} /><SilanLogo variant="quarter-glass" state="done" size={32} /><SilanLogo variant="mono" size={26} /></div>,
    ]),
    buildCode: (p) => `import { SilanLogo } from "@silan/ui/brand";\n\n<SilanLogo variant="${p.variant}" state="${p.state}" size={${p.size}} />`,
  }),

  defineStory({
    id: "agent-totem", name: "AgentTotem", titleZh: "瓷石协作者图腾工坊",
    category: "brand-craft", importPath: "@silan/ui/brand", summary: "1,152 枚无口温润瓷石组合（8 器型 × 8 釉色 × 6 眼神 × 3 视线），确保勿忘我钴蓝专属于主脑 Silan。", keywords: ["totem", "agent", "avatar", "pebble", "1152", "图腾", "协作者", "瓷石"],
    initialProps: { seed: "editor-linxi", size: 64, state: "idle" as TotemState, gaze: "center" as TotemGazeId, shape: "auto" as "auto" | TotemShapeId, glaze: "auto" as "auto" | TotemGlazeId },
    controls: [txt("seed", "哈希种子 seed", "输入协作者标识…"), rng("size", "尺寸 size", 28, 96, 4, "px"), sel("state", "运行神态 state", [["idle", "静息 idle"], ["thinking", "思索 thinking"], ["working", "协作 working"], ["waiting", "等待 waiting"]]), sel("gaze", "视线方向 gaze", (Object.keys(TOTEM_GAZES) as TotemGazeId[]).map((g) => [g, `${TOTEM_GAZES[g].zh} (${g})`])), sel("shape", "器型覆盖 shape", [["auto", "按 seed 自动"], ...(Object.keys(TOTEM_SHAPES) as TotemShapeId[]).map((s): [string, string] => [s, `${TOTEM_SHAPES[s].zh} (${s})`])]), sel("glaze", "釉色覆盖 glaze", [["auto", "按 seed 自动"], ...(Object.keys(TOTEM_GLAZES) as TotemGlazeId[]).map((g): [string, string] => [g, `${TOTEM_GLAZES[g].zh} (${g})`])])],
    api: [api("seed", "string", '"silan-agent"', "确定性 FNV-1a 种子，保证同一协作者恒定瓷石形象"), api("spec", "Partial<TotemSpec>", "undefined", "手动覆写 shape / glaze / eyes / gaze"), api("state", '"idle" | "thinking" | "working" | "waiting"', '"idle"', "驱动眨眼与呼吸微动效"), api("size", "number", "28", "SVG 像素尺寸")],
    renderPreview: (p) => {
      const override = { gaze: p.gaze, ...(p.shape !== "auto" ? { shape: p.shape } : null), ...(p.glaze !== "auto" ? { glaze: p.glaze } : null) };
      const resolved = resolveTotemSpec(p.seed, override);
      return (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-5 rounded-card border border-line bg-surface p-4">
            <AgentTotem seed={p.seed} spec={override} size={p.size} state={p.state} />
            <Descriptions compact bordered={false} columns={2} className="min-w-0 flex-1" items={[
              { label: "器型", value: `${TOTEM_SHAPES[resolved.shape].zh} (${resolved.shape})` },
              { label: "釉色", value: `${TOTEM_GLAZES[resolved.glaze].zh} (${resolved.glaze})` },
              { label: "眼神", value: `${TOTEM_EYES[resolved.eyes].zh} · ${TOTEM_GAZES[resolved.gaze].zh}` },
              { label: "当前种子", value: p.seed || "silan-agent", mono: true },
            ]} />
          </div>
          <div>
            <div className="mb-2 text-micro text-ink-4">1,152 无口瓷石群像预览（8 器型 × 8 釉色）</div>
            <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
              {TOTEM_GALLERY.map((item) => (
                <div key={item.seed} className="flex flex-col items-center gap-1 rounded-row border border-line-soft bg-canvas p-2">
                  <AgentTotem seed={item.seed} spec={{ shape: item.shape, glaze: item.glaze, gaze: p.gaze }} size={38} state={p.state} />
                  <span className="truncate text-micro text-ink-2">{item.name}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      );
    },
    renderMatrix: () => makeMatrix([
      <AgentTotem seed="default-pebble" size={44} state="idle" />,
      <AgentTotem seed="hover-pebble" size={44} spec={{ gaze: "right" }} />,
      <div className="inline-flex rounded-full p-1 ring-2 ring-ring-accent"><AgentTotem seed="focus-pebble" size={42} spec={{ eyes: "focused" }} /></div>,
      <div className="opacity-45"><AgentTotem seed="muted-pebble" size={44} spec={{ glaze: "bone" }} /></div>,
      <div className="flex items-center gap-3"><AgentTotem seed="think-bot" size={42} state="thinking" /><AgentTotem seed="work-bot" size={42} state="working" /></div>,
      <div className="flex items-center gap-2"><AgentTotem seed="wait-bot" size={40} state="waiting" spec={{ glaze: "clay" }} /><Badge tone="amber">等待确认</Badge></div>,
      <div className="flex items-center gap-2.5"><AgentTotem seed="long-zh" size={36} /><span className="text-meta text-ink">独立盲审协作者 · 仅查看当前选中段落与公开参考资料</span></div>,
      <div className="flex items-center justify-between gap-1">{TOTEM_GALLERY.slice(0, 5).map((it) => <AgentTotem key={it.seed} seed={it.seed} spec={{ shape: it.shape, glaze: it.glaze }} size={32} />)}</div>,
    ]),
    buildCode: (p) => `import { AgentTotem } from "@silan/ui/brand";\n\n<AgentTotem seed="${p.seed}" size={${p.size}} state="${p.state}" spec={{ gaze: "${p.gaze}"${p.shape !== "auto" ? `, shape: "${p.shape}"` : ""}${p.glaze !== "auto" ? `, glaze: "${p.glaze}"` : ""} }} />`,
  }),

  defineStory({
    id: "domain-icons", name: "SilanUiIcon", titleZh: "18 枚核心领域图标体系",
    category: "brand-craft", importPath: "@silan/ui/brand", summary: "与 Phosphor 1.5px 线宽严格对齐的 18 枚 Silan 专有语义图标，支持激活态勿忘我钴蓝双色柔染。", keywords: ["icon", "domain", "svg", "duotone", "图标", "领域图标"],
    initialProps: { active: false, variant: "regular" as "regular" | "duotone", size: 22 },
    controls: [bool("active", "激活钴蓝柔染 active"), sel("variant", "描边风格 variant", [["regular", "线性 regular"], ["duotone", "双色 duotone"]]), rng("size", "像素尺寸 size", 14, 36, 2, "px")],
    api: [api("name", "SilanUiIconId (18 canonical IDs)", "required", "领域语义图标标识，见 SILAN_UI_ICON_IDS"), api("active", "boolean", "false", "激活时切换为钴蓝 duotone 染底"), api("variant", '"regular" | "duotone"', '"regular"', "默认线性或双色填充"), api("size", "number", "18", "SVG 宽高像素")],
    renderPreview: (p, ctx) => <DomainIconsDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <div className="flex items-center gap-3 text-ink"><SilanUiIcon name="memory" size={20} /><SilanUiIcon name="dynamic-note" size={20} /><SilanUiIcon name="space" size={20} /></div>,
      <div className="flex items-center gap-3 text-accent-ink"><SilanUiIcon name="margin-note" size={20} variant="duotone" /><SilanUiIcon name="citation" size={20} variant="duotone" /></div>,
      <div className="flex items-center gap-3"><SilanUiIcon name="approval" size={22} active /><SilanUiIcon name="deliberate" size={22} active /></div>,
      <div className="flex items-center gap-3 text-ink-4 opacity-45"><SilanUiIcon name="forget" size={20} /><SilanUiIcon name="secret-vault" size={20} /></div>,
      <div className="flex items-center gap-3 text-accent"><SilanUiIcon name="model-routing" size={20} active className="animate-pulse" /><span className="text-meta text-ink-2">通道切换中…</span></div>,
      <div className="flex items-center gap-3 text-red"><SilanUiIcon name="privacy" size={20} variant="duotone" /><span className="text-meta text-red">敏感凭据边界</span></div>,
      <div className="flex flex-wrap items-center gap-2 text-meta text-ink-2"><SilanUiIcon name="federation" size={16} active /><span>跨设备端到端加密联邦同步与动态笔记修订归属</span></div>,
      <div className="grid grid-cols-6 gap-2 text-ink-2">{SILAN_UI_ICON_IDS.slice(0, 12).map((id) => <SilanUiIcon key={id} name={id} size={18} />)}</div>,
    ]),
    buildCode: (p) => `import { SilanUiIcon } from "@silan/ui/icons";\n\n<SilanUiIcon name="memory" size={${p.size}} ${p.active ? "active " : ""}variant="${p.variant}" />`,
  }),
];
