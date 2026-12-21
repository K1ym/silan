import { useEffect, useMemo, useRef, useState } from "react";
import {
  ApprovalCard, BatchConfirmCard, ChainOfThought, ChainOfThoughtContent, ChainOfThoughtHeader,
  ChainOfThoughtSearchResults, ChainOfThoughtStep, ChannelFailoverNotice, CitationPillGroup, EmptyReplyNotice,
  ExecutionTimeline, PasteSecretCardView, PromptBarView, StreamingMarkdown, ThinkingState, ToolChips,
  buildMaskedSecretPreview, formatRedactedPasteInsertion, redactAllSecrets,
  type ApprovalItem, type BatchConfirmItem, type ChainOfThoughtStepStatus, type CitationItem,
  type ExecutionStepItem, type PendingSecretMeta, type PromptBarSubmitPayload, type ToolCallDisplayItem,
} from "@silan/ui/ai";
import { Empty } from "@silan/ui/brand";
import { Badge, Button, CodeDiff, DiffStat, ElapsedTime, OverlayModal, OverlaySheet, SegmentedControl } from "@silan/ui/core";
import { ArrowCounterClockwise, CheckCircle, Key, List, Lock, PaperPlaneTilt, Play, ShieldCheck, ShieldWarning, Trash } from "@silan/ui/icons";
import {
  AppTopbarView, ExpandedNavigationView, TrustCellCard, TuckedTrayView,
  type SidebarNavKey, type SidebarSpaceItem, type SidebarThreadItem,
  type TrustCellEnvelopeOption, type TrustCellEventsState, type TrustCellItem, type TuckedTrayApprovalItem,
} from "@silan/ui/workspace";
import type { FlowJourneyProps } from "./TodayAndNoteFlows";

/* ── Journey 2 · S2ExecutionSteerFlow（完整 S2 执行与打断） ─────────────── */

type S2Phase = "idle" | "running" | "awaiting_approval" | "applying" | "completed" | "undone";
type S2TraceView = "cot" | "timeline";

const S2_STARTER_TASKS = ["整理季度复盘纪要并同步更新两份共享笔记", "汇总本周待跟进清单并生成发送前草稿", "核对预算明细表中的变动并标出差异项"] as const;
const S2_QUICK_STEERS = ["保留原表格备注列，只更新汇总行", "补充 140g 哑粉抽检色卡验收标准", "将交期确认节点提前至本周五 16:00"] as const;

const S2_SOURCES: readonly (CitationItem & { excerpt: string })[] = [
  { id: "s2-summary", label: "季度复盘-摘要.md", source: "季度复盘 · 第 2 节", excerpt: "当前摘要包含秋季画册打样进展与印厂核对占位行，末尾备注列为人工手写批注区。" },
  { id: "s2-quote", label: "青禾印务报价记录", source: "产品设计室 · 05-13", excerpt: "青禾印务确认内页 140g 哑粉方案，标准交期 7 个工作日，大货前抽检 3 本色卡。" },
  { id: "s2-protected", label: "人工保护块清单", source: "共编守则 · 2 处只读区", excerpt: "受保护人工块（第 4 段批注与签收说明）锁定只读，自动化补丁必须绕行且不得覆盖。" },
];

const S2_STEP3_META: Record<S2Phase, { status: ChainOfThoughtStepStatus; label: string; desc: string }> = {
  idle: { status: "waiting", label: "待停靠", desc: "差异推演完成后自动停靠于此边界等待确认" },
  running: { status: "waiting", label: "待停靠", desc: "差异推演完成后自动停靠于此边界等待确认" },
  awaiting_approval: { status: "waiting", label: "待确认", desc: "已暂停于写入边界，核对下方差异后即可原子提交（支持一键撤回）" },
  applying: { status: "working", label: "原子写入中", desc: "正在执行两阶段原子提交并保存回退快照…" },
  completed: { status: "done", label: "已原子提交", desc: "2 份动态笔记已原子提交，回退快照完好就绪" },
  undone: { status: "done", label: "已一键撤回", desc: "全部改动已原子撤回至执行前快照" },
};

const S2_DIFF_BEFORE = ["# 季度复盘摘要", "- 已完成：秋季画册打样流程梳理", "- 待跟进：印厂报价核对（尚未汇总）", "- 备注列：保留原手写批注区"].join("\n");
const buildS2DiffAfter = (steerNote: string | null) =>
  ["# 季度复盘摘要", "- 已完成：秋季画册打样流程梳理（确认 140g 哑粉方案）", "- 待跟进：青禾印务 7 工作日交期已核对，待发送确认单", steerNote ? `- 备注列：按插话指令处理 → ${steerNote}` : "- 备注列：保留原手写批注区并补充色卡抽检说明"].join("\n");

const BASE_REASONING_CHUNKS = 8;
function buildS2ReasoningChunks(taskTitle: string, steers: readonly string[]): string[] {
  const chunks = [
    `**目标拆解**：围绕「${taskTitle}」检索关联空间记忆与受保护块清单。`,
    "\n\n已核查的关键上下文：\n- 读取 `季度复盘-摘要.md`：定位第 2 节印厂交期与批注区",
    "\n- 比对 `青禾印务报价记录`：确认 **140g 哑粉方案** 与 7 工作日排期",
    "\n- 校验 `人工保护块清单`：锁定 2 处手写段落，保持只读不覆写",
    "\n\n**本地沙箱推演**：\n- 在 `two_phase_commit` 沙箱预演 `季度复盘-摘要.md` 与 `待跟进事项.md` 增量补丁",
    "\n- 统计行级变更：`+4` 行新增、`-2` 行替换，零触碰受保护人工段落",
    "\n- 生成执行前完整快照，确保提交后支持一键原子撤回",
    "\n\n> 校验通过：即将在 **2PC 写入边界** 停靠，等待确认后原子提交。",
  ];
  steers.forEach((msg, idx) => chunks.push(`\n\n**软插话 #${idx + 1} 实时并入**：「${msg}」`, "\n- 已动态重算 `季度复盘-摘要.md` 备注列补丁，原人工段落保持未触碰。"));
  return chunks;
}

const S2_BATCH_STATUS: Record<S2Phase, { status: string; label: string; tone: BatchConfirmItem["statusTone"] }> = {
  idle: { status: "staged", label: "待准备", tone: "neutral" },
  running: { status: "staged", label: "预备中", tone: "accent" },
  awaiting_approval: { status: "staged", label: "2PC 待确认", tone: "amber" },
  applying: { status: "applying", label: "正在写入", tone: "accent" },
  completed: { status: "committed", label: "已原子写入", tone: "green" },
  undone: { status: "undone", label: "已一键撤回", tone: "neutral" },
};

function buildS2BatchItem(phase: S2Phase, steerNote: string | null): BatchConfirmItem {
  const afterSummary = buildS2DiffAfter(steerNote);
  const diffLines = ["@@ -1,4 +1,4 @@", " # 季度复盘摘要", "-- 已完成：秋季画册打样流程梳理", "+- 已完成：秋季画册打样流程梳理（确认 140g 哑粉方案）", "-- 待跟进：印厂报价核对（尚未汇总）", "+- 待跟进：青禾印务 7 工作日交期已核对，待发送确认单", steerNote ? `+- 备注列：按插话指令处理 → ${steerNote}` : "+- 备注列：保留原手写批注区并补充色卡抽检说明"].join("\n");
  const followupDiff = ["@@ -1,3 +1,4 @@", " ## 本周跟进清单", " - [x] 核对纸样色差标准", "+- [ ] 寄送 3 本大货抽检色卡至产品设计室"].join("\n");
  const st = S2_BATCH_STATUS[phase];
  return {
    batchId: "batch-s2-q2-sync", summary: `批量更新 2 份动态笔记${steerNote ? "（已融合软插话约束）" : ""}`,
    totalTargets: 2, status: st.status, statusLabel: st.label, statusTone: st.tone,
    canDecide: phase === "awaiting_approval", canUndo: phase === "completed",
    tabs: [{ id: "tab-summary", label: "季度复盘-摘要.md", diff: diffLines, bytesChanged: afterSummary.length }, { id: "tab-followup", label: "待跟进事项.md", diff: followupDiff, bytesChanged: 148 }],
    undoNotice: phase === "undone" ? { kind: "undone", title: "全部改动已原子撤回至执行前版本", detail: "2 份动态笔记已恢复至变更前快照，索引同步完成，未留残留写入。" } : null,
  };
}

export function S2ExecutionSteerFlow({ scenario, resetNonce, notify }: FlowJourneyProps) {
  const [phase, setPhase] = useState<S2Phase>("running");
  const [taskTitle, setTaskTitle] = useState<string>(S2_STARTER_TASKS[0]);
  const [startedAtMs, setStartedAtMs] = useState(() => Date.now() - 400);
  const [thinkingElapsedMs, setThinkingElapsedMs] = useState<number | null>(null);
  const [thinkingOpen, setThinkingOpen] = useState(true);
  const [reasoningCount, setReasoningCount] = useState(1);
  const [steers, setSteers] = useState<string[]>([]);
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);
  const [traceView, setTraceView] = useState<S2TraceView>("cot");
  const [draft, setDraft] = useState("");
  const [rateLimitActive, setRateLimitActive] = useState(false);
  const [streamReveal, setStreamReveal] = useState(0);

  const reasoningChunks = useMemo(() => buildS2ReasoningChunks(taskTitle, steers), [taskTitle, steers]);
  const streamedReasoning = useMemo(() => reasoningChunks.slice(0, reasoningCount).join(""), [reasoningChunks, reasoningCount]);
  const runStep = phase === "idle" ? 0 : phase !== "running" ? 3 : reasoningCount <= 3 ? 1 : reasoningCount <= 6 ? 2 : 3;

  const startNewRun = (title: string) => {
    setTaskTitle(title); setSteers([]); setActiveSourceId(null); setRateLimitActive(false);
    setStartedAtMs(Date.now()); setThinkingElapsedMs(null); setThinkingOpen(true); setReasoningCount(1); setStreamReveal(0); setPhase("running");
  };
  const injectSteer = (rawMessage: string) => {
    const clean = rawMessage.trim();
    if (!clean) return false;
    setSteers((cur) => [...cur, clean]);
    if (phase === "awaiting_approval") { setThinkingElapsedMs(null); setThinkingOpen(true); setPhase("running"); }
    return true;
  };
  const pauseAtBoundary = (notice: string) => {
    setThinkingElapsedMs((cur) => cur ?? Math.max(1200, Date.now() - startedAtMs));
    setPhase("awaiting_approval"); notify(notice);
  };
  const selectSource = (id: string, prefix: string) => {
    setActiveSourceId((cur) => (cur === id ? null : id));
    notify(`${prefix}：${S2_SOURCES.find((s) => s.id === id)?.label ?? id}`);
  };

  useEffect(() => {
    setDraft(""); setSteers([]); setActiveSourceId(null); setStreamReveal(0);
    if (scenario === "empty") { setPhase("idle"); setRateLimitActive(false); setReasoningCount(0); setThinkingElapsedMs(null); setThinkingOpen(false); }
    else if (scenario === "approval_pending") { setTaskTitle(S2_STARTER_TASKS[0]); setPhase("awaiting_approval"); setReasoningCount(BASE_REASONING_CHUNKS); setStartedAtMs(Date.now() - 4200); setThinkingElapsedMs(4200); setThinkingOpen(false); setRateLimitActive(false); }
    else if (scenario === "rate_limit_429") { setTaskTitle(S2_STARTER_TASKS[0]); setPhase("idle"); setRateLimitActive(true); setReasoningCount(0); setThinkingElapsedMs(null); setThinkingOpen(false); }
    else { setTaskTitle(S2_STARTER_TASKS[0]); setPhase("running"); setReasoningCount(1); setStartedAtMs(Date.now() - 400); setThinkingElapsedMs(null); setThinkingOpen(true); setRateLimitActive(false); }
  }, [scenario, resetNonce]);

  useEffect(() => {
    if (phase !== "running") return;
    const timer = globalThis.setTimeout(() => {
      if (reasoningCount < reasoningChunks.length) setReasoningCount((c) => c + 1);
      else { setThinkingElapsedMs(Math.max(1200, Date.now() - startedAtMs)); setPhase("awaiting_approval"); }
    }, scenario === "slow_stream" ? 950 : 480);
    return () => globalThis.clearTimeout(timer);
  }, [phase, reasoningCount, reasoningChunks.length, scenario, startedAtMs]);

  useEffect(() => {
    if (phase !== "applying") return;
    const timer = globalThis.setTimeout(() => {
      setThinkingElapsedMs((cur) => cur ?? Math.max(1200, Date.now() - startedAtMs));
      setThinkingOpen(false); setPhase("completed"); setStreamReveal(1);
      notify("2PC 批量写入已完成，思考过程已自动折叠，随时可一键撤回");
    }, scenario === "slow_stream" ? 1800 : 750);
    return () => globalThis.clearTimeout(timer);
  }, [phase, scenario, notify, startedAtMs]);

  const finalAnswerSegments = useMemo(() => {
    const steerLine = steers.length > 0 ? `并严格按运行中软插话「${steers[steers.length - 1]}」更新备注列` : "并完整保留了人工撰写受保护块";
    return [
      `已完成 **${taskTitle}** 的两阶段确认写入，已核对 [mem:s2-summary|季度复盘-摘要.md] 与 [mem:s2-quote|青禾印务报价记录]，${steerLine}。`,
      "本次变更涉及 2 份动态笔记（`+4 / -2` 行），均已生成可逆快照。如需恢复写入前状态，可点击下方「一键撤回本轮全部改动」。",
    ];
  }, [steers, taskTitle]);

  useEffect(() => {
    if (phase !== "completed" || streamReveal >= finalAnswerSegments.length) return;
    const timer = globalThis.setTimeout(() => setStreamReveal((n) => n + 1), scenario === "slow_stream" ? 1600 : 450);
    return () => globalThis.clearTimeout(timer);
  }, [phase, streamReveal, finalAnswerSegments.length, scenario]);

  const latestSteer = steers.length > 0 ? steers[steers.length - 1]! : null;
  const nextQuickSteer = S2_QUICK_STEERS[steers.length % S2_QUICK_STEERS.length]!;
  const isActiveRun = phase === "running" || phase === "applying";
  const activeSource = S2_SOURCES.find((s) => s.id === activeSourceId) ?? null;
  const cotHeaderStatus: ChainOfThoughtStepStatus = phase === "running" ? (runStep < 2 ? "thinking" : "working") : phase === "awaiting_approval" ? "waiting" : phase === "applying" ? "working" : "done";
  const step3Meta = S2_STEP3_META[phase];

  const steps = useMemo<ExecutionStepItem[]>(() => {
    const base: ExecutionStepItem[] = [
      { id: "st-read", stepIndex: 0, title: "检索空间记忆与历史笔记（3 处来源）", status: runStep >= 2 ? "done" : "running", statusLabel: runStep >= 2 ? "已完成" : "检索中", statusTone: runStep >= 2 ? "green" : "accent", durationMs: runStep >= 2 ? 420 : undefined },
      { id: "st-diff", stepIndex: 1, title: "在本地沙箱推演差异补丁（+4 / -2）", status: runStep >= 3 ? "done" : runStep === 2 ? "running" : "waiting", statusLabel: runStep >= 3 ? "已就绪" : runStep === 2 ? "推演中" : "排队中", statusTone: runStep >= 3 ? "green" : runStep === 2 ? "accent" : "neutral", durationMs: runStep >= 3 ? 680 : undefined, isSandbox: true, outputPreview: "sandbox: diff --staged 2 files (+4 -2 lines), human-authored blocks untouched." },
    ];
    steers.forEach((msg, idx) => base.push({ id: `st-steer-${idx}`, stepIndex: base.length, title: `软插话已并入：${msg}`, status: "done", statusLabel: "已并入", statusTone: "accent", durationMs: 120 }));
    base.push({ id: "st-2pc", stepIndex: base.length, title: "2PC 写入边界停靠与原子提交", status: phase === "completed" || phase === "undone" ? "done" : phase === "applying" ? "running" : "waiting", statusLabel: step3Meta.label, statusTone: phase === "completed" ? "green" : phase === "applying" ? "accent" : phase === "undone" ? "neutral" : "amber", durationMs: phase === "completed" ? 310 : undefined });
    return base;
  }, [phase, runStep, steers, step3Meta.label]);

  const tools = useMemo<ToolCallDisplayItem[]>(() => [
    { key: "t-read", name: "read_notes", label: "读取空间笔记 2 份", isReadKind: true, status: runStep >= 2 ? "completed" : "running", argsDetail: '{ "space": "季度复盘", "targets": ["季度复盘-摘要.md", "待跟进事项.md"] }', resultDetail: "成功载入 2 份文档，检测到 2 处受保护的人工撰写块。" },
    { key: "t-stage", name: "stage_patch", label: "生成 2PC 变更预览", status: phase === "awaiting_approval" || phase === "applying" || phase === "completed" || phase === "undone" ? "completed" : runStep >= 2 ? "running" : "requested", argsDetail: '{ "mode": "two_phase_commit", "reversible": true }', resultDetail: "已生成原子补丁（+4 / -2）与回退快照，等待确认后提交。" },
  ], [phase, runStep]);

  const approvalCardItem: ApprovalItem = {
    id: "apr-s2-2pc", statusLabel: phase === "awaiting_approval" ? "待确认" : phase === "applying" ? "执行中" : phase === "completed" ? "已批准" : "已撤回",
    statusTone: phase === "awaiting_approval" ? "amber" : phase === "completed" ? "green" : "neutral",
    actionable: phase === "awaiting_approval", inProgress: phase === "applying",
    title: "写入 2 份动态笔记并更新索引", subtitle: "两阶段提交（2PC）暂停于写入边界，确认后执行并保留一键撤回能力",
    target: "季度复盘-摘要.md · 待跟进事项.md", outcomeDetail: latestSteer ? `已纳入运行中插话约束：「${latestSteer}」` : "已避开全部人工撰写块。",
  };

  return (
    <div className="flex flex-col gap-4" data-journey="s2-execution-steer">
      {rateLimitActive && (
        <div className="flex flex-col gap-2">
          <ChannelFailoverNotice variant="inline" item={{ id: "s2-429", fromLabel: "主模型 Claude-3.7", toLabel: "备用通道 GPT-4.1", reasonCopy: "rate_limited" }} onDismiss={() => setRateLimitActive(false)} />
          <EmptyReplyNotice stopReason="error" message="上游返回 429 请求频率受限，当前执行已安全暂停且未写入任何文件" retryLabel="切至备用通道重试" onRetry={() => { setRateLimitActive(false); startNewRun(taskTitle); notify("已无损切换至备用通道并重新执行"); }} />
        </div>
      )}

      {phase === "idle" && !rateLimitActive ? (
        <div className="rounded-drawer border border-line-soft bg-surface p-5">
          <Empty
            kind="welcome" compact title="从下方发起一条可随时插话与撤回的 S2 执行任务"
            description="执行过程透明展示流式思考、思考链检索与差异预览，并在写入边界停下等待你的确认。"
            action={<div className="flex flex-wrap justify-center gap-1.5">{S2_STARTER_TASKS.map((t) => <Button key={t} variant="secondary" size="xs" onClick={() => startNewRun(t)}><Play size={11} /><span>{t}</span></Button>)}</div>}
          />
        </div>
      ) : phase !== "idle" ? (
        <div className="flex flex-col gap-3.5 rounded-drawer border border-line-soft bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft pb-2.5">
            <div className="min-w-0">
              <div className="text-micro text-ink-4">当前执行目标</div>
              <div className="truncate text-ui font-medium text-ink">{taskTitle}</div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <ElapsedTime running={isActiveRun} startedAtMs={startedAtMs} elapsedMs={isActiveRun ? undefined : (thinkingElapsedMs ?? undefined)} prefix="耗时" />
              <SegmentedControl options={["cot", "timeline"] as const} value={traceView} onChange={setTraceView} labels={{ cot: "思考链", timeline: "时间线" }} />
              {(phase === "running" || phase === "awaiting_approval") && (
                <Button variant="secondary" size="xs" onClick={() => { if (injectSteer(nextQuickSteer)) notify(`软插话已实时并入：「${nextQuickSteer}」`); }}>
                  <PaperPlaneTilt size={11.5} /><span>{phase === "running" ? "发送软插话" : "插话修订补丁"}</span>
                </Button>
              )}
              {(phase === "completed" || phase === "undone") && <Button variant="quiet" size="xs" onClick={() => startNewRun(taskTitle)}><ArrowCounterClockwise size={11.5} /><span>再跑一轮</span></Button>}
            </div>
          </div>

          <ThinkingState thinking={streamedReasoning} isStreaming={phase === "running"} hasAnswerText={phase === "completed"} expanded={thinkingOpen} onToggle={setThinkingOpen} startedAtMs={startedAtMs} elapsedMs={thinkingElapsedMs ?? undefined} showElapsed maxHeightClass="max-h-36" />

          {phase === "completed" && (
            <div className="rounded-row border border-line-soft bg-canvas px-3.5 py-2.5">
              <StreamingMarkdown content={finalAnswerSegments.slice(0, Math.max(1, streamReveal)).join("\n\n")} isStreaming={streamReveal < finalAnswerSegments.length} onSelectCitation={(cid) => selectSource(cid, "已定位记忆来源")} />
            </div>
          )}

          {traceView === "cot" ? (
            <div className="rounded-row border border-line-soft bg-canvas px-3.5 py-2.5">
              <ChainOfThought defaultOpen isStreaming={isActiveRun} redactor={redactAllSecrets}>
                <ChainOfThoughtHeader status={cotHeaderStatus} stepCount={3 + steers.length} startedAtMs={startedAtMs} elapsedMs={isActiveRun ? undefined : (thinkingElapsedMs ?? undefined)} label={`S2 思考与工具链${steers.length > 0 ? ` · 含 ${steers.length} 条软插话` : ""}`} />
                <ChainOfThoughtContent>
                  <ChainOfThoughtStep title="检索空间记忆与历史笔记" status={runStep >= 2 ? "done" : "thinking"} statusLabel={runStep >= 2 ? "已命中 3 处" : "检索中"} description="定位「季度复盘」与「产品设计室」相关文档及人工保护段落" startedAtMs={runStep < 2 ? startedAtMs : undefined} durationMs={runStep >= 2 ? 420 : undefined} defaultOpen>
                    <ChainOfThoughtSearchResults items={S2_SOURCES} activeId={activeSourceId} label="检索命中来源" onSelect={(id) => selectSource(id, "查看来源摘录")} />
                    {activeSource && <div className="rounded-control border border-line-accent bg-accent-tint px-2.5 py-1.5 text-micro leading-relaxed text-ink-2">{activeSource.excerpt}</div>}
                  </ChainOfThoughtStep>

                  <ChainOfThoughtStep title="在本地沙箱推演差异补丁" status={runStep >= 3 ? "done" : runStep === 2 ? "working" : "waiting"} statusLabel={runStep >= 3 ? "补丁已就绪" : runStep === 2 ? "推演中" : "等待中"} description="只读沙箱预演 2 份动态笔记增量补丁，确保受保护人工段落零覆写" durationMs={runStep >= 3 ? 680 : undefined} defaultOpen>
                    <ChainOfThoughtContent
                      argsDetail='{ "mode": "two_phase_commit", "targets": ["季度复盘-摘要.md", "待跟进事项.md"], "preserveHumanBlocks": true }'
                      outputPreview={latestSteer ? `sandbox: staged 2 files (+4 -2 lines), steer applied: ${latestSteer}` : "sandbox: staged 2 files (+4 -2 lines), 2 human-authored blocks untouched."}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line-soft bg-surface px-2.5 py-1.5">
                        <span className="font-mono font-normal text-micro text-ink-3">季度复盘-摘要.md · 待跟进事项.md</span>
                        <DiffStat added={4} removed={2} />
                      </div>
                    </ChainOfThoughtContent>
                  </ChainOfThoughtStep>

                  {steers.map((msg, idx) => {
                    const steerStreaming = phase === "running" && reasoningCount < BASE_REASONING_CHUNKS + (idx + 1) * 2;
                    return <ChainOfThoughtStep key={`cot-steer-${idx}`} title={`软插话已并入：${msg}`} status={steerStreaming ? "working" : "done"} statusLabel={steerStreaming ? "并入中" : "软插话已并入"} durationMs={steerStreaming ? undefined : 120} description="运行中实时生效，未打断沙箱推演并已同步重算待确认补丁" icon={<PaperPlaneTilt size={12.5} className="shrink-0 text-accent-ink" />} />;
                  })}

                  <ChainOfThoughtStep title="2PC 写入边界停靠" status={step3Meta.status} statusLabel={step3Meta.label} description={step3Meta.desc} durationMs={phase === "completed" || phase === "undone" ? 310 : undefined} isLast />
                </ChainOfThoughtContent>
              </ChainOfThought>
            </div>
          ) : (
            <ExecutionTimeline
              summaryLine={`S2 受控执行 · ${steps.length} 个步骤${steers.length > 0 ? ` · 含 ${steers.length} 条软插话` : ""}`}
              statusLabel={phase === "running" ? "执行中" : phase === "awaiting_approval" ? "等待确认" : phase === "applying" ? "原子提交中" : phase === "completed" ? "已完成" : "已撤回"}
              statusTone={phase === "completed" ? "green" : phase === "awaiting_approval" ? "amber" : phase === "undone" ? "neutral" : "accent"}
              harnessLabel="S2 · 本地沙箱" steps={steps} isStreaming={isActiveRun} canInterject={phase === "running"} redactor={redactAllSecrets} defaultOpen
              onInterject={(approved, note) => { if (approved && note && injectSteer(note)) notify(`已通过时间线插话：「${note}」`); else if (!approved) pauseAtBoundary("已暂停自动推进并停靠于 2PC 确认卡"); }}
            />
          )}

          <ToolChips items={tools} redactor={redactAllSecrets} />

          {(phase === "awaiting_approval" || phase === "applying" || phase === "completed" || phase === "undone") && (
            <div className="flex flex-col gap-3 border-t border-line-soft pt-3">
              <ApprovalCard item={approvalCardItem} spaceName="季度复盘" busy={phase === "applying"} onAuthorize={() => setPhase("applying")} onSnooze={() => notify("已暂缓本轮 2PC 写入，草稿完好保留")} onCancel={() => { setPhase("idle"); notify("已取消本轮提交，未产生任何写入"); }} />
              <CodeDiff before={S2_DIFF_BEFORE} after={buildS2DiffAfter(latestSteer)} title="2PC 写入前完整差异对照（可切换双栏）" mode="unified" maxHeightClass="max-h-48" />
              <BatchConfirmCard item={buildS2BatchItem(phase, latestSteer)} defaultContinueRun onApprove={() => setPhase("applying")} onReject={() => { setPhase("idle"); notify("已拒绝本次批量改动，全部文件保持原状"); }} onUndo={() => { setPhase("undone"); notify("已一键撤回本轮全部改动，恢复执行前快照"); }} />
            </div>
          )}
        </div>
      ) : null}

      <PromptBarView
        mode={phase === "idle" ? "hero" : "docked"} value={draft} onChange={setDraft}
        busy={phase === "running"} activeRunId={phase === "running" ? "run-s2-demo" : null}
        onSteerRun={(message) => { injectSteer(message); return { queued: true, detail: `软插话已排队并融入当前步骤：「${message}」` }; }}
        onStop={() => pauseAtBoundary("已中止自动步骤并保留已生成的安全预览")}
        onSubmit={(payload: PromptBarSubmitPayload) => { const clean = payload.text.trim(); if (!clean) return false; startNewRun(clean); notify("已启动 S2 受控执行流程"); return true; }}
        onNotify={notify} hideChin
        placeholder={phase === "running" ? "运行中可直接输入软插话指令（例如：保留原备注列），回车即并入当前执行…" : "输入新任务启动 S2 受控执行，或点击上方示例快速体验…"}
      />
    </div>
  );
}

/* ── Journey 4 · PrivacyBoundaryFlow（隐私边界与彻底遗忘） ──────────────── */

const TRUST_ENVELOPE_OPTIONS: readonly TrustCellEnvelopeOption[] = [
  { value: "strict", label: "保守 2 份", maxFilesPerAction: 2 },
  { value: "standard", label: "标准 4 份", maxFilesPerAction: 4 },
  { value: "batch", label: "批量 8 份", maxFilesPerAction: 8 },
];

type LocalMemoryRecord = { id: string; title: string; kind: string; updatedAt: string };

const initRecords = (): LocalMemoryRecord[] => [
  { id: "rec-1", title: "2026-05-14 晨会记录片段", kind: "个人随手记", updatedAt: "08:30" },
  { id: "rec-2", title: "季度复盘用户访谈检索索引", kind: "本地语义索引", updatedAt: "昨日 19:12" },
  { id: "rec-3", title: "日历订阅通道凭据引用 {{secret:CALDAV_TOKEN}}", kind: "密钥引用", updatedAt: "05-10" },
];

const initTrustCell = (): TrustCellItem => ({
  id: "tc-note-batch", spaceId: "sp-review", actionClass: "note.batch_update", actionLabel: "动态笔记批量修订",
  targetScope: "个人空间 · 季度复盘", effectClass: "reversible", state: "amortized",
  consecutiveConfirmations: 3, requiredConfirmations: 3,
  envelope: { maxFilesPerAction: 3, maxOpsPerHour: 12 }, envelopePresetValue: "standard",
});

const initTrustEvents = (): TrustCellEventsState => ({
  events: [
    { id: "te-1", eventKind: "auto_exec", createdAtLabel: "05-14 08:26" },
    { id: "te-2", eventKind: "human_confirm", createdAtLabel: "05-13 17:40" },
    { id: "te-3", eventKind: "human_confirm", createdAtLabel: "05-12 11:05" },
  ],
});

export function PrivacyBoundaryFlow({ scenario, resetNonce, notify }: FlowJourneyProps) {
  const rawSecretRef = useRef("");
  const [pasteDraft, setPasteDraft] = useState("配置 CalDAV 同步时需要用到本地凭据：");
  const [intercept, setIntercept] = useState<PendingSecretMeta | null>(null);
  const [vaultKeys, setVaultKeys] = useState<string[]>(["CALDAV_TOKEN"]);
  const [cell, setCell] = useState<TrustCellItem>(initTrustCell);
  const [eventsState, setEventsState] = useState<TrustCellEventsState>(initTrustEvents);
  const [records, setRecords] = useState<LocalMemoryRecord[]>(initRecords);
  const [forgetModalOpen, setForgetModalOpen] = useState(false);
  const [forgotten, setForgotten] = useState(false);
  const [rateLimitActive, setRateLimitActive] = useState(false);
  const [pendingGate, setPendingGate] = useState<ApprovalItem | null>(null);

  useEffect(() => {
    rawSecretRef.current = ""; setIntercept(null); setForgetModalOpen(false); setPasteDraft("配置 CalDAV 同步时需要用到本地凭据：");
    if (scenario === "empty") { setRecords([]); setVaultKeys([]); setForgotten(true); setRateLimitActive(false); setPendingGate(null); }
    else {
      setRecords(initRecords()); setVaultKeys(["CALDAV_TOKEN"]); setCell(initTrustCell()); setEventsState(initTrustEvents());
      setForgotten(false); setRateLimitActive(scenario === "rate_limit_429");
      setPendingGate(scenario === "approval_pending" ? { id: "apr-trust-widen", statusLabel: "待确认", statusTone: "amber", actionable: true, title: "超出能力封套：请求修改 6 份文件", subtitle: "当前规则单次上限为 3 份，超出边界已自动退回人工确认", target: "季度复盘 / 6 份动态笔记" } : null);
    }
  }, [scenario, resetNonce]);

  const triggerSimulatedPaste = (kind: "api_key" | "pem") => {
    const synthetic = kind === "api_key"
      ? ["sk-proj-", "demo9876", "AbCdEfGhIjKlMnOpQrStUvWxYz", "7x9Q"].join("")
      : ["-----BEGIN PRIVATE KEY-----", "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDemoOnlyKey", "-----END PRIVATE KEY-----"].join("\n");
    const { cleaned, redactedCount } = redactAllSecrets(synthetic);
    if (redactedCount <= 0) return;
    rawSecretRef.current = synthetic;
    setIntercept({ maskedHint: buildMaskedSecretPreview(synthetic, cleaned), redactedCount, cleanedText: cleaned, start: pasteDraft.length, end: pasteDraft.length, prevDraft: pasteDraft });
    notify("已在粘贴边界实时拦截疑似明文凭据，明文未进入 DOM 或模型");
  };

  const appendTrustEvent = (eventKind: string) => {
    const now = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
    setEventsState((cur) => ({ events: [{ id: `te-${Date.now()}`, eventKind, createdAtLabel: `今日 ${now}` }, ...cur.events] }));
  };

  return (
    <div className="flex flex-col gap-5" data-journey="privacy-boundary">
      {pendingGate && (
        <ApprovalCard item={pendingGate} spaceName="信任边界" onAuthorize={() => { setPendingGate({ ...pendingGate, statusLabel: "单次已放行", statusTone: "green", actionable: false }); notify("已单次放行超额改动，原有 3 份封套上限保持不变"); }} onCancel={() => { setPendingGate(null); notify("已拒绝超额请求，封套边界未被突破"); }} />
      )}
      {rateLimitActive && (
        <EmptyReplyNotice stopReason="error" message="外部模型限流 429，但本地密钥库与彻底遗忘完全离线可用" retryLabel="重试连接检查" onRetry={() => { setRateLimitActive(false); notify("本地隐私边界自检通过"); }} />
      )}

      <section className="flex flex-col gap-3 rounded-drawer border border-line-soft bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2"><Lock size={15} className="text-accent-ink" /><h3 className="text-ui font-medium text-ink">粘贴边界凭据拦截（零明文入框）</h3></div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button variant="secondary" size="xs" onClick={() => triggerSimulatedPaste("api_key")}><Key size={12} /><span>模拟粘贴 API 密钥</span></Button>
            <Button variant="secondary" size="xs" onClick={() => triggerSimulatedPaste("pem")}><ShieldWarning size={12} /><span>模拟粘贴 PEM 私钥</span></Button>
          </div>
        </div>

        <PasteSecretCardView
          intercept={intercept} vaultKeys={vaultKeys} onNotify={notify}
          consumeRawSecret={() => { const raw = rawSecretRef.current; rawSecretRef.current = ""; return raw; }}
          onSaveToVault={({ secretName }) => { setVaultKeys((cur) => (cur.includes(secretName) ? cur : [secretName, ...cur])); return true; }}
          onInsertVaultRef={(name, meta) => { setPasteDraft(`${meta.prevDraft} {{secret:${name}}}`); setIntercept(null); notify(`已存入本地密钥库并插入安全引用 {{secret:${name}}}`); }}
          onInsertRedacted={(meta) => { setPasteDraft(`${meta.prevDraft} ${formatRedactedPasteInsertion(meta.cleanedText)}`); setIntercept(null); notify("已脱敏替换明文，未写入密钥库"); }}
          onCancel={() => { rawSecretRef.current = ""; setIntercept(null); notify("已撤销粘贴，输入框保持清洁"); }}
        />

        <textarea rows={2} value={pasteDraft} aria-label="模拟隐私安全输入框" onChange={(e) => setPasteDraft(e.target.value)} className="w-full resize-none rounded-row border border-line bg-field px-3 py-2 font-mono font-normal text-meta text-ink outline-none focus:border-line-accent" />
        <div className="flex flex-wrap items-center gap-1.5 text-micro text-ink-3">
          <span>当前密钥库引用（仅显示键名）：</span>
          {vaultKeys.length === 0 ? <span className="text-ink-4">暂无已存凭据引用</span> : vaultKeys.map((k) => <Badge key={k} tone="accent" mono>{`{{secret:${k}}}`}</Badge>)}
        </div>
      </section>

      <section className="rounded-drawer border border-line-soft bg-surface px-4 py-2">
        <div className="flex items-center gap-2 border-b border-line-soft py-2"><ShieldCheck size={15} className="text-accent-ink" /><h3 className="text-ui font-medium text-ink">信任单元与可调封套（调高自动出现扩张提示）</h3></div>
        <TrustCellCard
          cell={cell} envelopeOptions={TRUST_ENVELOPE_OPTIONS} eventsState={eventsState}
          onSaveEnvelope={(c, nextMaxFiles, presetValue) => { setCell({ ...c, envelope: { ...c.envelope, maxFilesPerAction: nextMaxFiles }, envelopePresetValue: presetValue }); appendTrustEvent("mandate_flip_revoked"); notify(`已更新能力封套上限为单次最多 ${nextMaxFiles} 份文件`); }}
          onFreezeToggle={(c, unfreeze) => { setCell({ ...c, state: unfreeze ? "amortized" : "frozen_by_user" }); appendTrustEvent(unfreeze ? "user_unfreeze" : "user_freeze"); notify(unfreeze ? "已恢复该信任单元生效" : "已手动冻结该信任单元，全部改动回归确认"); }}
          onReset={(c) => { setCell({ ...c, state: "learning", consecutiveConfirmations: 0 }); appendTrustEvent("epoch_revoked"); notify("已重置学习计数，需重新人工确认 3 次"); }}
          onRevoke={(c) => { setCell({ ...c, state: "revoked" }); appendTrustEvent("drift_revoked"); notify("已撤销该自动授权规则"); }}
        />
      </section>

      <section className="rounded-drawer border border-line-soft bg-surface p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-ui font-medium text-ink">本地记录与彻底遗忘</h3>
            <p className="text-micro text-ink-3">彻底遗忘将同步清理正文、向量索引与密钥引用，不留隐蔽缓存。</p>
          </div>
          {!forgotten && <Button variant="danger" size="xs" onClick={() => setForgetModalOpen(true)}><Trash size={12} /><span>彻底遗忘</span></Button>}
        </div>

        {forgotten || records.length === 0 ? (
          <Empty
            kind="forgotten" compact title="已彻底遗忘" description="本组本地记录、语义索引与凭据引用均已彻底移除，不保留隐藏副本。"
            action={<Button variant="secondary" size="xs" onClick={() => { setRecords(initRecords()); setVaultKeys(["CALDAV_TOKEN"]); setForgotten(false); notify("已重新载入本地示例记录（仅演示）"); }}><ArrowCounterClockwise size={11.5} /><span>恢复示例记录</span></Button>}
          />
        ) : (
          <ul className="divide-y divide-line-soft">
            {records.map((rec) => (
              <li key={rec.id} className="flex items-center justify-between gap-2 py-2 text-meta">
                <div className="min-w-0"><div className="truncate text-ink">{rec.title}</div><div className="text-micro text-ink-4">{rec.kind}</div></div>
                <span className="shrink-0 font-mono font-normal text-micro text-ink-4 tabular-nums">{rec.updatedAt}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <OverlayModal open={forgetModalOpen} label="确认彻底遗忘本地记录" maxWidthClass="max-w-[440px]" onClose={() => setForgetModalOpen(false)}>
        <div className="p-5">
          <div className="flex items-start gap-2.5">
            <ShieldWarning size={18} className="mt-0.5 shrink-0 text-red" />
            <div>
              <h4 className="text-base font-heading text-ink">确认彻底遗忘这 {records.length} 条本地记录？</h4>
              <p className="mt-1.5 text-meta leading-relaxed text-ink-2">此操作会立即移除示例随手记、本地语义索引与密钥引用条目，且不可恢复。</p>
            </div>
          </div>
          <div className="mt-4 flex items-center justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={() => setForgetModalOpen(false)}>取消</Button>
            <Button variant="danger" size="sm" onClick={() => { setRecords([]); setVaultKeys([]); setForgotten(true); setForgetModalOpen(false); notify("已完成彻底遗忘，所有本地示例记录已清空"); }}><Trash size={13} /><span>确认彻底遗忘</span></Button>
          </div>
        </div>
      </OverlayModal>
    </div>
  );
}

/* ── Journey 5 · MobileOneHandFlow（移动端 390px 单手实操） ─────────────── */

const MOBILE_SPACES: readonly SidebarSpaceItem[] = [
  { id: "sp-design", name: "产品设计室", monogram: "设", spaceKind: "personal" },
  { id: "sp-review", name: "季度复盘", monogram: "复", spaceKind: "shared" },
  { id: "sp-family", name: "家庭账本", monogram: "家", spaceKind: "personal" },
];
const MOBILE_THREADS: readonly SidebarThreadItem[] = [
  { id: "th-1", title: "秋季画册色卡核对", spaceId: "sp-design" },
  { id: "th-2", title: "Q2 访谈要点归纳", spaceId: "sp-review" },
];
const MOBILE_CITATIONS: readonly CitationItem[] = [
  { id: "cit-paper", label: "秋季画册纸样规范", source: "产品设计室 · 05-13" },
  { id: "cit-review", label: "Q2 复盘共识", source: "季度复盘 · 第 2 节" },
];
const CITATION_EXCERPTS: Readonly<Record<string, string>> = {
  "cit-paper": "内页采用 140g 哑粉纸，大货前抽检 3 本色卡并静置 24 小时确认无翘边。",
  "cit-review": "林夏确认封面烫蓝参数本周五前锁定，首印数量暂定 800 册。",
};
const INITIAL_MOBILE_REPLY = "已为你整理「产品设计室」最新进展：纸样确定使用 140g 哑粉 [mem:cit-paper|秋季画册纸样规范]，且封面烫蓝节点已与复盘结论对齐 [mem:cit-review|Q2 复盘共识]。下方托盘有一条待确认排期更新，单手轻点即可处理。";
const initMobileApproval = (): TuckedTrayApprovalItem => ({
  id: "mob-apr-1", stateLabel: "待确认", actionable: true, title: "同步秋季画册排期至共享空间",
  subtitle: "写入「季度复盘」并通知林夏", target: "季度复盘 / 秋季画册排期.md", outcomeDetail: "将周五色卡截止节点更新为 05-15 16:00，不改动其他人工段落。",
});

export function MobileOneHandFlow({ scenario, resetNonce, notify, dark = false, onToggleDark }: FlowJourneyProps) {
  const [navSheetOpen, setNavSheetOpen] = useState(false);
  const [activeView, setActiveView] = useState<SidebarNavKey>("home");
  const [activeSpaceId, setActiveSpaceId] = useState<string>("sp-design");
  const [activeSessionId, setActiveSessionId] = useState<string | null>("th-1");
  const [messages, setMessages] = useState<{ id: string; role: "user" | "assistant"; text: string }[]>([
    { id: "m-1", role: "user", text: "帮我看下画册打样还差哪一步？" },
    { id: "m-2", role: "assistant", text: INITIAL_MOBILE_REPLY },
  ]);
  const [activeCitationId, setActiveCitationId] = useState<string | null>(null);
  const [trayApproval, setTrayApproval] = useState<TuckedTrayApprovalItem | null>(initMobileApproval);
  const [draft, setDraft] = useState("");
  const [rateLimitActive, setRateLimitActive] = useState(false);
  const [streamLen, setStreamLen] = useState(INITIAL_MOBILE_REPLY.length);
  const [streamStartMs, setStreamStartMs] = useState(() => Date.now());

  useEffect(() => {
    setNavSheetOpen(false); setActiveView("home"); setActiveSpaceId("sp-design"); setActiveCitationId(null); setDraft("");
    if (scenario === "empty") { setMessages([]); setTrayApproval(null); setRateLimitActive(false); setStreamLen(0); }
    else {
      setMessages([{ id: "m-1", role: "user", text: "帮我看下画册打样还差哪一步？" }, { id: "m-2", role: "assistant", text: INITIAL_MOBILE_REPLY }]);
      setTrayApproval(initMobileApproval()); setRateLimitActive(scenario === "rate_limit_429");
      if (scenario === "slow_stream") { setStreamLen(24); setStreamStartMs(Date.now()); }
      else setStreamLen(INITIAL_MOBILE_REPLY.length);
    }
  }, [scenario, resetNonce]);

  useEffect(() => {
    if (scenario !== "slow_stream" || streamLen >= INITIAL_MOBILE_REPLY.length) return;
    const id = globalThis.setTimeout(() => setStreamLen((n) => Math.min(INITIAL_MOBILE_REPLY.length, n + 26)), 700);
    return () => globalThis.clearTimeout(id);
  }, [scenario, streamLen]);

  const activeSpace = MOBILE_SPACES.find((s) => s.id === activeSpaceId) ?? MOBILE_SPACES[0]!;

  return (
    <div className="flex flex-col items-center gap-3" data-journey="mobile-one-hand">
      <div className="studio-mobile-bezel flex h-[640px] flex-col">
        <AppTopbarView
          activeView={activeView} activeSpaceName={activeSpace.name} hideMobileMenu hideWorkbenchToggle
          citationCount={messages.length > 0 ? MOBILE_CITATIONS.length : 0}
          onOpenCitations={() => setActiveCitationId((cur) => (cur ? null : "cit-paper"))}
          className="border-b border-line-soft bg-page px-2.5"
          breadcrumb={
            <div className="flex min-w-0 items-center gap-1.5">
              <button type="button" aria-label="打开导航" aria-expanded={navSheetOpen} onClick={() => setNavSheetOpen(true)} className="flex size-10 shrink-0 items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-hover hover:text-ink"><List size={18} /></button>
              <div className="min-w-0"><div className="truncate text-ui font-medium text-ink">{activeSpace.name}</div><div className="font-mono font-normal text-micro text-ink-4">390px · 单手模式</div></div>
            </div>
          }
        />

        <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3">
          {rateLimitActive && (
            <div className="mb-3 flex flex-col gap-2">
              <ChannelFailoverNotice variant="inline" item={{ id: "mob-429", fromLabel: "主通道", toLabel: "备用通道", reasonCopy: "rate_limited" }} onDismiss={() => setRateLimitActive(false)} />
              <EmptyReplyNotice stopReason="error" message="移动网络触发 429 限流" retryLabel="重试" onRetry={() => { setRateLimitActive(false); notify("移动端通道已恢复"); }} />
            </div>
          )}

          {messages.length === 0 ? (
            <Empty kind="welcome" compact title="单手随时记一笔" description="底部拇指区直接输入，或点击左上角菜单切换个人与共享空间。" />
          ) : (
            <div className="flex flex-col gap-3">
              {messages.map((m, idx) =>
                m.role === "user" ? (
                  <div key={m.id} className="ml-auto max-w-[85%] rounded-card bg-bubble px-3 py-2 text-ui text-ink">{m.text}</div>
                ) : (
                  <div key={m.id} className="flex flex-col gap-2">
                    {scenario === "slow_stream" && idx === 1 && streamLen < INITIAL_MOBILE_REPLY.length && <ElapsedTime running startedAtMs={streamStartMs} prefix="弱网流式" />}
                    <StreamingMarkdown content={idx === 1 && scenario === "slow_stream" ? m.text.slice(0, streamLen) : m.text} isStreaming={idx === 1 && scenario === "slow_stream" && streamLen < INITIAL_MOBILE_REPLY.length} onSelectCitation={(cid) => setActiveCitationId((cur) => (cur === cid ? null : cid))} />
                  </div>
                ),
              )}
              <CitationPillGroup items={MOBILE_CITATIONS} activeId={activeCitationId} onSelect={(cid) => setActiveCitationId((cur) => (cur === cid ? null : cid))} />
              {activeCitationId && CITATION_EXCERPTS[activeCitationId] && (
                <div className="rounded-row border border-line-accent bg-accent-tint px-3 py-2 text-meta text-ink">
                  <div className="text-micro font-medium text-accent-ink">记忆来源摘录</div>
                  <p className="mt-0.5 leading-relaxed text-ink-2">{CITATION_EXCERPTS[activeCitationId]}</p>
                </div>
              )}
              {!trayApproval && (
                <div className="flex items-center justify-between rounded-row border border-line-soft bg-canvas px-2.5 py-1.5 text-micro text-ink-3">
                  <span className="inline-flex items-center gap-1 text-green"><CheckCircle size={12} /><span>P0 审批已处理，托盘自动降级为跟进提醒</span></span>
                  <button type="button" onClick={() => setTrayApproval(initMobileApproval())} className="text-accent-ink hover:underline">重现审批</button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex shrink-0 flex-col gap-1.5 border-t border-line-soft bg-canvas px-2.5 pt-2 pb-2.5">
          <TuckedTrayView
            approval={trayApproval}
            followup={messages.length > 0 ? { id: "mf-1", title: "14:00 核对纸样色差并反馈印厂", status: "pending", actionLabel: "查看" } : null}
            onAuthorize={() => { setTrayApproval((cur) => (cur ? { ...cur, stateLabel: "已批准", actionable: false, authorized: true } : null)); globalThis.setTimeout(() => setTrayApproval(null), 900); notify("单手已确认同步秋季画册排期"); }}
            onSnooze={() => { setTrayApproval(null); notify("已暂缓审批，底部托盘自动切回跟进提醒"); }}
            onCancel={() => { setTrayApproval(null); notify("已取消本次同步请求"); }}
            onSelectFollowup={(fu) => notify(`已定位跟进提醒：「${fu.title}」`)}
          />
          <PromptBarView
            mode="docked" value={draft} onChange={setDraft} hideChin onNotify={notify} placeholder="拇指区输入或补充指令…"
            onSubmit={(payload: PromptBarSubmitPayload) => {
              const clean = payload.text.trim();
              if (!clean) return false;
              setMessages((cur) => [...cur, { id: `u-${Date.now()}`, role: "user", text: clean }, { id: `a-${Date.now() + 1}`, role: "assistant", text: `已记入「${activeSpace.name}」：收到「${clean}」，已为你关联历史依据 [mem:cit-paper|秋季画册纸样规范]。` }]);
              setDraft(""); notify("已在 390px 单手视图发送并生成回执"); return true;
            }}
          />
        </div>
      </div>

      <OverlaySheet open={navSheetOpen} side="left" label="移动端主导航抽屉" onClose={() => setNavSheetOpen(false)}>
        <ExpandedNavigationView
          isOverlaySheet activeView={activeView} spaces={MOBILE_SPACES} activeSpaceId={activeSpaceId}
          sessionThreads={MOBILE_THREADS} activeSessionId={activeSessionId} isFreshHome={false}
          pendingCount={trayApproval ? 1 : 0} dark={dark}
          onToggleDark={() => { if (onToggleDark) onToggleDark(); else notify("可通过底部导演控制条全局切换深浅主题"); }}
          onNewChat={() => { setActiveView("home"); setNavSheetOpen(false); notify("已新建移动端对话"); }}
          onNavigateView={(view) => { setActiveView(view); setNavSheetOpen(false); notify(`已切换移动端视图：${view}`); }}
          onOpenSettings={() => { setNavSheetOpen(false); notify("已打开移动端设置预览"); }}
          onSelectSpace={(spaceId) => { setActiveSpaceId(spaceId); setNavSheetOpen(false); notify(`已切换至空间「${MOBILE_SPACES.find((s) => s.id === spaceId)?.name ?? spaceId}」`); }}
          onOpenAllSpaces={() => { setNavSheetOpen(false); notify("查看全部空间列表"); }}
          onSelectSessionThread={(th) => { setActiveSessionId(th.id); setNavSheetOpen(false); notify(`已打开对话「${th.title}」`); }}
          onOpenCommand={() => { setNavSheetOpen(false); notify("已唤起全局检索"); }}
          onCollapse={() => setNavSheetOpen(false)}
        />
      </OverlaySheet>
    </div>
  );
}
