import { useRef, useState, type ReactNode } from "react";
import { Badge, Button, Hotkey, Input, SegmentedControl, Switch } from "@silan/ui/core";
import { SilanLogo, type SilanMotionState } from "@silan/ui/brand";
import {
  AgentTurnHeader, ApprovalCard, AttachedChipRow, BatchConfirmCard, ChannelFailoverNotice,
  CitationPill, CitationPillGroup, ComposerChinView, EmptyReplyNotice, ExecutionStepList,
  ExecutionTimeline, FollowUpList, FollowUpPill, LoadingState, MarginNoteCard,
  PasteSecretCardView, PromptBarView, ShikiCodeBlock, StreamingMarkdown, StreamingText,
  ThinkingEffortPopover, ThinkingState, ToolChips, TurnActionBar, UserMessageBubble,
  type ApprovalItem, type AttachedChipItem, type BatchConfirmItem, type ExecutionStepItem,
  type FollowUpItem, type MarginNoteStatus, type PendingSecretMeta, type PromptMentionItem,
  type PromptPersonaOption, type PromptSpaceOption, type ThinkingEffort, type ToolCallDisplayItem,
} from "@silan/ui/ai";
import {
  AppTopbarView, CommandPaletteView, ConnectorCard, ExpandedNavigationView, HeroStageView,
  NOTE_SLASH_MENU_ITEMS, NavigationRailView, NoteBlockMenuView, NoteBubbleMenuView,
  NoteEdgeMarginsView, NoteSlashMenuView, PlanStepsView, SettingsRow, SettingsSection,
  SharedConflictCard, TodayCalendarView, TodayDayCard, TrustCellCard, TuckedTrayView,
  filterNoteSlashItems, formatCalendarDateKey,
  type AppTopbarDaemonState, type NoteBubbleActiveMarks, type NoteMarginItem,
  type PlanBundleData, type PlanRunStatus, type SidebarNavKey, type SidebarSpaceItem,
  type SidebarThreadItem, type TodayCalendarMode, type TodayDayEntry,
  type TrustCellItem, type TrustCellState,
} from "@silan/ui/workspace";
import { CalendarDots, FileText, Folder, MagnifyingGlass, NotePencil, ShieldCheck } from "@silan/ui/icons";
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

const SAMPLE_SPACES: readonly PromptSpaceOption[] = [
  { id: "sp-exhibit", name: "秋季展览空间", monogram: "展", mountedFolders: ["/Photos/Autumn"] },
  { id: "sp-podcast", name: "播客企划空间", monogram: "播", mountedFolders: [] },
];
const SAMPLE_PERSONAS: readonly PromptPersonaOption[] = [
  { id: "silan", name: "Silan", handle: "@silan", roleLabel: "个人主脑总管", isRole: false },
  { id: "blind-reviewer", name: "审校协作者", handle: "@review", roleLabel: "独立盲审舱 · 仅看当前选段", isRole: true, blindReview: true },
];
const SAMPLE_MENTIONS: readonly PromptMentionItem[] = [
  { id: "m-note-1", label: "布展动线草稿", hint: "动态笔记 · 秋季展览", group: "动态笔记", kind: "note", noteId: "note-1" },
  { id: "m-bot-1", label: "@审校协作者", hint: "独立盲审 · 核查逻辑缺口", group: "协作者", kind: "collaborator", persona: SAMPLE_PERSONAS[1] },
];
const SAMPLE_MD = `本次秋季展览的动线已结合 [记忆:mem-light|场馆照明备忘] 与 [记忆:mem-flow|上届观众动线] 重新编排：\n\n1. 入口处保留 2.4 米净宽，方便导览与轮椅通行；\n2. 印刷画册样张建议选用 135g 无涂布哑光纸。\n\n\`\`\`ts\nexport const galleryChecklist = {\n  lightingWarmthK: 3200,\n  requireSignoff: true,\n  reversibleLayout: true,\n};\n\`\`\``;
const SAMPLE_STEPS: readonly ExecutionStepItem[] = [
  { id: "st-1", stepIndex: 0, title: "读取空间内 4 份动态笔记与照明参数", status: "done", statusLabel: "已完成", statusTone: "green", durationMs: 420 },
  { id: "st-2", stepIndex: 1, title: "在受限沙箱校验预算合计与工期冲突", status: "done", statusLabel: "已复算", statusTone: "green", durationMs: 1280, isSandbox: true, outputPreview: "total_items=14 | budget_delta=+0.0% | conflicts=0" },
  { id: "st-3", stepIndex: 2, title: "生成两份动态笔记修订补丁等待确认", status: "running", statusLabel: "进行中", statusTone: "accent", startedAtMs: Date.now() - 3200 },
];
const SAMPLE_TOOLS: readonly ToolCallDisplayItem[] = [
  { key: "tc1", name: "read_note", label: "读取 展馆平面图.md", groupName: "资料读取", isReadKind: true, status: "completed", resultDetail: "已读取 18 行结构化尺寸" },
  { key: "tc2", name: "read_note", label: "读取 灯光清单.md", groupName: "资料读取", isReadKind: true, status: "completed" },
  { key: "tc3", name: "read_note", label: "读取 印刷纸样.md", groupName: "资料读取", isReadKind: true, status: "completed" },
  { key: "tc4", name: "read_note", label: "读取 观众动线.md", groupName: "资料读取", isReadKind: true, status: "completed" },
  { key: "tc5", name: "diff_draft", label: "生成 2 份修订补丁", status: "running", argsDetail: "targets: [布展动线.md, 宣传折页.md]" },
];

function PromptBarDemo({ mode, busy, blindReview, showSpace, hideChin, notify }: { mode: "hero" | "docked"; busy: boolean; blindReview: boolean; showSpace: boolean; hideChin: boolean; notify: (m: string) => void }) {
  const [spaceId, setSpaceId] = useState<string | null>(showSpace ? "sp-exhibit" : null);
  const [effort, setEffort] = useState<ThinkingEffort | undefined>("medium");
  const [chips, setChips] = useState<AttachedChipItem[]>([{ id: "c1", label: "布展动线草稿", kind: "note", badge: "动态笔记" }]);
  const [lastMsg, setLastMsg] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-3">
      <PromptBarView
        mode={mode} busy={busy} hideChin={hideChin} chips={chips} onChipsChange={setChips}
        persona={blindReview ? SAMPLE_PERSONAS[1]! : SAMPLE_PERSONAS[0]!} personas={SAMPLE_PERSONAS}
        spaces={SAMPLE_SPACES} activeSpaceId={showSpace ? (spaceId ?? "sp-exhibit") : null}
        onSelectSpace={(id) => { setSpaceId(id); notify(id ? `已挂载空间 ${id}` : "已切换为单次提问"); }}
        noteCount={6} mentions={SAMPLE_MENTIONS} supportedThinkingEfforts={["low", "medium", "high", "xhigh"]}
        thinkingEffort={effort} onChangeThinkingEffort={setEffort}
        onStop={() => notify("已发送停止生成信号")} onNotify={notify}
        onSubmit={({ text, thinkingEffort }) => { setLastMsg(`${text}（思考：${thinkingEffort ?? "自动"}）`); notify(`已提交消息：${text.slice(0, 24)}`); }}
      />
      {lastMsg && <div className="rounded-row border border-line-soft bg-canvas px-3 py-1.5 text-meta text-ink-2">最近提交：{lastMsg}</div>}
    </div>
  );
}

function ApprovalCardDemo({ compact, busy, spaceName, notify }: { compact: boolean; busy: boolean; spaceName: string; notify: (m: string) => void }) {
  const [st, setSt] = useState<"pending" | "authorized" | "cancelled" | "snoozed">("pending");
  const item: ApprovalItem = st === "pending"
    ? { id: "apr-1", statusLabel: "待确认", statusTone: "amber", actionable: true, title: "发送展馆灯光确认邮件", subtitle: "将向合作灯光工作室发送 1 封附带时间表的邮件", target: "lighting@gallery-partner.example", outcomeDetail: "正文包含周五 14:00 试灯时段与 3200K 色温要求。" }
    : st === "authorized"
      ? { id: "apr-1", statusLabel: "已授权执行中", statusTone: "accent", actionable: false, inProgress: true, title: "发送展馆灯光确认邮件", subtitle: "已获得你的确认授权，系统正在外发并等待回执", target: "lighting@gallery-partner.example", outcomeDetail: "回执编号：tx-2026-1018-09" }
      : { id: "apr-1", statusLabel: st === "cancelled" ? "已取消" : "已暂缓", statusTone: "neutral", actionable: false, title: "发送展馆灯光确认邮件", subtitle: st === "cancelled" ? "你已明确取消此外部动作，未发生外发" : "已本地暂缓，稍后可在 Today 再次审阅", target: "lighting@gallery-partner.example" };
  return (
    <div className="flex flex-col gap-2">
      <ApprovalCard item={item} spaceName={spaceName} busy={busy} compact={compact} onAuthorize={() => { setSt("authorized"); notify("已确认执行，等待外发回执"); }} onCancel={() => { setSt("cancelled"); notify("已取消本次外发动作"); }} onSnooze={() => { setSt("snoozed"); notify("已暂缓待确认项"); }} />
      {st !== "pending" && <div className="flex justify-end"><Button size="xs" variant="quiet" onClick={() => setSt("pending")}>重置为待确认</Button></div>}
    </div>
  );
}

function ExecutionSuiteDemo({ status, defaultOpen, canInterject, compact, notify }: { status: "running" | "done" | "waiting" | "error"; defaultOpen: boolean; canInterject: boolean; compact: boolean; notify: (m: string) => void }) {
  const [batchState, setBatchState] = useState<"staged" | "committed" | "undone" | "rejected">("staged");
  const stMeta = { running: { label: "执行中", tone: "accent" as const }, done: { label: "已完成", tone: "green" as const }, waiting: { label: "等待确认", tone: "amber" as const }, error: { label: "需复核", tone: "red" as const } }[status];
  const batchItem: BatchConfirmItem = {
    batchId: "batch-exhibit-01", summary: "批量更新 2 份动态笔记的布展时段与纸张参数", totalTargets: 2, status: batchState,
    statusLabel: batchState === "staged" ? "待确认" : batchState === "committed" ? "已写入" : batchState === "undone" ? "已撤回" : "已拒绝",
    statusTone: batchState === "staged" ? "amber" : batchState === "committed" ? "green" : "neutral",
    canDecide: batchState === "staged", canUndo: batchState === "committed",
    tabs: [
      { id: "tab-1", label: "布展动线.md", bytesChanged: 84, diff: "@@ -2,2 +2,3 @@\n-预展时间：周四 15:00\n+预展时间：周五 10:00\n+新增无障碍语音导览牌" },
      { id: "tab-2", label: "印刷规格.md", bytesChanged: 56, diff: "@@ -1,2 +1,2 @@\n-内页纸张：120g 铜版纸\n+内页纸张：135g 无涂布哑光纸" },
    ],
    undoNotice: batchState === "undone" ? { kind: "undone", title: "已原子撤回本轮 2 份动态笔记改动" } : null,
  };
  return (
    <div className="flex flex-col gap-3">
      <ExecutionTimeline
        summaryLine="整理秋季展览排期并校验 2 份动态笔记修订" statusLabel={stMeta.label} statusTone={stMeta.tone}
        harnessLabel="sandbox-v2" steps={SAMPLE_STEPS} isStreaming={status === "running"} canInterject={canInterject} defaultOpen={defaultOpen}
        onInterject={async (approved, note) => {
          notify(approved ? `已附言继续：${note || "按原计划推进"}` : "已暂停当前执行");
          return { status: approved ? "completed" : "rejected", text: approved ? `已收到插话指示「${note || "继续"}」并接续执行。` : "已按你的要求暂停本次执行。" };
        }}
      />
      <ToolChips items={SAMPLE_TOOLS} />
      <BatchConfirmCard item={batchItem} compact={compact} onApprove={(c) => { setBatchState("committed"); notify(c ? "已批准写入并继续执行" : "已批准写入 2 份对象"); }} onReject={() => { setBatchState("rejected"); notify("已拒绝本次批量改动"); }} onUndo={() => { setBatchState("undone"); notify("已一键撤回本轮全部改动"); }} />
      {batchState !== "staged" && <div className="flex justify-end"><Button size="xs" variant="quiet" onClick={() => setBatchState("staged")}>重置批量确认卡</Button></div>}
    </div>
  );
}

function PasteSecretDemo({ saving, redactedCount, hasError, notify }: { saving: boolean; redactedCount: number; hasError: boolean; notify: (m: string) => void }) {
  const rawPayloadRef = useRef("vault-demo-payload-01");
  const baseMeta: PendingSecretMeta = { maskedHint: "sk-••••9f2a", redactedCount, cleanedText: "请使用该凭据测试接口连接", start: 0, end: 0, prevDraft: "" };
  const [intercept, setIntercept] = useState<PendingSecretMeta | null>(baseMeta);
  const [resultCopy, setResultCopy] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-3">
      <PasteSecretCardView
        intercept={intercept ? { ...intercept, redactedCount } : null} vaultKeys={["PASTED_SECRET_1", "OPENAI_API_KEY"]}
        saving={saving} errorMessage={hasError ? "密钥库当前处于锁定状态，请解锁后重试" : null}
        consumeRawSecret={() => { const v = rawPayloadRef.current; rawPayloadRef.current = ""; return v; }}
        onSaveToVault={({ secretName }) => { notify(`已将密文存入本地密钥库：${secretName}`); return true; }}
        onInsertVaultRef={(name) => { setIntercept(null); setResultCopy(`已替换为安全引用占位符：{{secret:${name}}}`); }}
        onInsertRedacted={() => { setIntercept(null); setResultCopy("已于粘贴边界脱敏并插入：[已脱敏凭据]"); notify("已脱敏插入"); }}
        onCancel={() => { setIntercept(null); setResultCopy("已撤销本次粘贴，输入框保持干净。"); }}
        onNotify={notify}
      />
      {resultCopy && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-row border border-line bg-canvas px-3 py-2 text-meta text-ink-2">
          <span className="inline-flex items-center gap-1.5"><ShieldCheck size={14} className="text-green" /><span>{resultCopy}</span></span>
          <Button size="xs" variant="secondary" onClick={() => { rawPayloadRef.current = "vault-demo-payload-01"; setIntercept(baseMeta); setResultCopy(null); }}>模拟再次粘贴</Button>
        </div>
      )}
    </div>
  );
}

function MarginFollowUpDemo({ layout, compact, showCompleted, notify }: { layout: "split" | "flat"; compact: boolean; showCompleted: boolean; notify: (m: string) => void }) {
  const [mStatus, setMStatus] = useState<MarginNoteStatus>("pending");
  const [dismissCount, setDismissCount] = useState(0);
  const [showDone, setShowDone] = useState(showCompleted);
  const [items, setItems] = useState<FollowUpItem[]>([
    { id: "f1", title: "把修订后的展馆动线图发给布展团队", direction: "mine", status: "open", spaceName: "秋季展览空间", dueLabel: "今日 18:00", dueToday: true },
    { id: "f2", title: "核对无涂布哑光纸最终报价与交付周期", direction: "theirs", status: "open", spaceName: "秋季展览空间", counterparty: "印务工坊 · 林溪", dueLabel: "明日" },
    { id: "f3", title: "确认播客第 12 期录音棚预约时段", direction: "mine", status: "done", spaceName: "播客企划空间", dueLabel: "昨日" },
  ]);
  const patch = (id: string, status: FollowUpItem["status"]) => setItems((c) => c.map((x) => (x.id === id ? { ...x, status } : x)));
  return (
    <div className="flex flex-col gap-4">
      <MarginNoteCard
        id="mn-1" title="纸张克重与前次预算表存在差异" status={mStatus} dismissCount={dismissCount} compact={compact}
        body="当前草稿写入 135g 无涂布哑光纸，但上周预算表仍按 120g 铜版纸核算，建议同步修订预算。"
        rationale="来源：动态笔记《印刷预算》第 3 节"
        onLocateAnchor={() => notify("已定位至正文第 3 段")}
        onAccept={() => { setMStatus("accepted"); notify("已采纳此条边注"); }}
        onDismiss={() => { const n = dismissCount + 1; setDismissCount(n); if (n >= 2) { setMStatus("dismissed"); notify("连续忽略 2 次，已自动静默归档"); } else notify("已记录 1 次忽略"); }}
        onRestore={() => { setMStatus("pending"); setDismissCount(0); notify("已恢复该边注"); }}
      />
      <FollowUpList items={items} layout={layout} compact={compact} showCompleted={showDone} onToggleShowCompleted={() => setShowDone((v) => !v)} onToggleComplete={(it) => { patch(it.id, "done"); notify(`已完成跟进：${it.title}`); }} onSnooze={(it) => { patch(it.id, "snoozed"); notify(`已暂缓：${it.title}`); }} onReopen={(it) => { patch(it.id, "open"); notify(`已恢复：${it.title}`); }} />
    </div>
  );
}

function SidebarTopbarDemo({ activeView, daemonState, includeShared, pendingCount, dark, notify }: { activeView: SidebarNavKey; daemonState: AppTopbarDaemonState; includeShared: boolean; pendingCount: number; dark: boolean; notify: (m: string) => void }) {
  const [expanded, setExpanded] = useState(true);
  const [view, setView] = useState<SidebarNavKey>(activeView);
  const [spaceId, setSpaceId] = useState<string | null>("sp-1");
  const [cmdOpen, setCmdOpen] = useState(false);
  const [query, setQuery] = useState("");
  const spaces: SidebarSpaceItem[] = [
    { id: "sp-1", name: "摄影工作室", monogram: "摄", spaceKind: "personal" },
    { id: "sp-2", name: "阅读与写作", monogram: "书", spaceKind: "personal" },
    ...(includeShared ? [{ id: "sp-3", name: "秋季联合策展", monogram: "展", spaceKind: "shared" as const }] : []),
  ];
  const threads: SidebarThreadItem[] = [{ id: "th-1", title: "布展灯光与纸样核对", spaceId: "sp-1" }, { id: "th-2", title: "播客开场提纲润色", spaceId: null }];
  const shared = {
    activeView: view, spaces, activeSpaceId: spaceId, sessionThreads: threads, activeSessionId: "th-1", isFreshHome: false, pendingCount, dark,
    onToggleDark: () => notify("明暗切换由工作台顶栏统一控制"), onNewChat: () => { setView("home"); notify("开启新对话"); },
    onNavigateView: (v: SidebarNavKey) => { setView(v); notify(`切换视图：${v}`); }, onOpenSettings: () => notify("打开系统设置"),
    onSelectSpace: (id: string) => { setSpaceId(id); setView("space"); notify(`切换空间：${id}`); }, onOpenAllSpaces: () => notify("查看全部空间"),
    onSelectSessionThread: (th: SidebarThreadItem) => notify(`打开历史对话：${th.title}`), onOpenCommand: () => setCmdOpen(true),
  };
  const cmdItems = [
    { id: "cmd-1", label: "打开 Today 日程与随手记", subtitle: "主导航", shortcut: "G T", icon: <CalendarDots size={14} />, onSelect: () => { setView("now"); notify("跳转到 Today"); } },
    { id: "cmd-2", label: "布展动线草稿", subtitle: "动态笔记 · 摄影工作室", icon: <FileText size={14} />, onSelect: () => notify("打开动态笔记：布展动线草稿") },
    { id: "cmd-3", label: "新建个人空间", subtitle: "空间管理", shortcut: "⌘N", icon: <Folder size={14} />, onSelect: () => notify("打开新建空间流程") },
  ].filter((it) => !query.trim() || it.label.includes(query.trim()) || it.subtitle.includes(query.trim()));
  return (
    <div className="flex h-[390px] overflow-hidden rounded-card border border-line bg-canvas">
      {expanded ? <ExpandedNavigationView {...shared} onCollapse={() => setExpanded(false)} /> : <NavigationRailView {...shared} onExpand={() => setExpanded(true)} />}
      <div className="flex min-w-0 flex-1 flex-col bg-page">
        <AppTopbarView
          activeView={view} activeSpaceName={spaces.find((s) => s.id === spaceId)?.name ?? null} daemonState={daemonState}
          citationCount={3} workbenchOpen={false} onOpenCitations={() => notify("展开本轮 3 条记忆引用")}
          onToggleWorkbench={() => notify("切换右侧工作台")} onRetryDaemon={() => notify("正在重新连接本地宿主…")}
          rightActions={<Button size="xs" variant="secondary" onClick={() => setCmdOpen(true)}><MagnifyingGlass size={12} /><span>打开命令检索</span></Button>}
        />
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <Badge tone="accent" pill>{expanded ? "展开浮层侧栏" : "窄轨液态玻璃导航"}</Badge>
          <p className="max-w-sm text-meta text-ink-3">点击侧栏切换窄轨 / 展开态，或点击右上角按钮唤起真实 cmdk 命令检索弹窗。</p>
        </div>
      </div>
      <CommandPaletteView open={cmdOpen} query={query} onQueryChange={setQuery} groups={cmdItems.length > 0 ? [{ heading: "快捷跳转与检索", items: cmdItems }] : []} onClose={() => setCmdOpen(false)} footerHint={<span>↑↓ 选择 · Enter 确认 · Esc 关闭</span>} />
    </div>
  );
}

function HeroTrayDemo({ trayTier, flowerState, heading, notify }: { trayTier: string; flowerState: SilanMotionState; heading: string; notify: (m: string) => void }) {
  return (
    <div className="overflow-hidden rounded-card border border-line bg-page">
      <HeroStageView
        heading={heading} subtitle="本地优先 · 可逆共编 · 每次外部行动前始终由你确认" flowerState={flowerState}
        suggestions={[{ id: "s1", label: "梳理今日待办与跟进", prompt: "帮我整理今天的跟进事项", icon: <CalendarDots size={14} /> }, { id: "s2", label: "起草动态笔记提纲", prompt: "为秋季展览起草动态笔记结构", icon: <NotePencil size={14} /> }]}
        onPickPrompt={(prompt) => notify(`已填入引导提问：${prompt}`)}
      >
        <div className="flex flex-col">
          <TuckedTrayView
            approval={trayTier === "p0-approval" ? { id: "t-apr", stateLabel: "待确认", actionable: true, title: "发送展馆试灯日程邮件", subtitle: "1 封外部邮件", target: "studio@lighting.example", outcomeDetail: "周五 14:00 到场核对 3200K 轨道灯" } : null}
            activeExecution={trayTier === "p1-execution" ? { id: "t-exec", label: "执行中", detail: "正在汇总 4 份空间动态笔记并比对排期冲突…", tone: "accent", actionLabel: "查看步骤" } : null}
            persona={trayTier === "p1-isolation" ? { name: "独立盲审协作者", roleLabel: "仅可见当前选中段落，不读取个人长期记忆", isRole: true, blindReview: true } : null}
            activePlan={trayTier === "p15-plan" ? { id: "t-plan", goal: "完成秋季画册印前核查", verifiedCount: 2, totalCount: 4, status: "running" } : null}
            followup={trayTier === "p2-followup" ? { id: "t-fu", title: "跟进：确认场馆无障碍语音导览牌安装位", status: "waiting", actionLabel: "继续处理" } : null}
            selectionQuote={trayTier === "p3-quote" ? "入口通道保持 2.4 米净宽，并预留双语导览二维码展板。" : null}
            onAuthorize={() => notify("P0 托盘：已确认执行")} onCancel={() => notify("P0 托盘：已取消外发")} onSnooze={() => notify("P0 托盘：已暂缓")}
            onActionExecution={() => notify("P1 托盘：打开实时执行步骤")} onResetPersona={() => notify("P1 托盘：切回主脑 Silan")}
            onOpenPlan={() => notify("P1.5 托盘：展开多步计划面板")} onSelectFollowup={() => notify("P2 托盘：切入跟进上下文")} onClearSelectionQuote={() => notify("P3 托盘：已移除引用选区")}
          />
          <div className="mat-composer px-4 py-3 text-ui text-ink-3">在此继续输入问题，上方托盘按 P0 → P3 严格仅展示唯一最高优先级提示…</div>
        </div>
      </HeroStageView>
    </div>
  );
}

function NoteCraftDemo({ inTable, hasSelection, canConvert, deleteAllowed, notify }: { inTable: boolean; hasSelection: boolean; canConvert: boolean; deleteAllowed: boolean; notify: (m: string) => void }) {
  const [marks, setMarks] = useState<NoteBubbleActiveMarks>({ bold: true, paragraph: true });
  const [slashQ, setSlashQ] = useState("");
  const [slashIdx, setSlashIdx] = useState(0);
  const [margins, setMargins] = useState<NoteMarginItem[]>([{ id: "em-1", blockIndex: 0, authorLabel: "Silan 边注", summary: "补充试灯色温数值", detail: "正文提及轨道灯但未标明色温，建议补入 3200K。", evidenceQuote: "场馆灯光确认记录 · 10 月 12 日", suggestion: "所有主展墙统一采用 3200K 显指 ≥95 轨道射灯。", status: "pending", dismissCount: 0 }]);
  const slashItems = filterNoteSlashItems(slashQ, NOTE_SLASH_MENU_ITEMS);
  return (
    <div className="flex flex-col gap-3.5">
      <NoteBubbleMenuView
        hasSelection={hasSelection} inTable={inTable} activeMarks={marks}
        onSetParagraph={() => setMarks((m) => ({ ...m, paragraph: true, h1: false, h2: false, h3: false }))}
        onToggleHeading={(lvl) => setMarks((m) => ({ ...m, paragraph: false, h1: lvl === 1, h2: lvl === 2, h3: lvl === 3 }))}
        onToggleBold={() => setMarks((m) => ({ ...m, bold: !m.bold }))} onToggleItalic={() => setMarks((m) => ({ ...m, italic: !m.italic }))}
        onToggleStrike={() => setMarks((m) => ({ ...m, strike: !m.strike }))} onToggleCode={() => setMarks((m) => ({ ...m, code: !m.code }))}
        onApplyLink={(href) => { setMarks((m) => ({ ...m, link: true })); notify(`已应用安全链接：${href}`); }} onUnsetLink={() => setMarks((m) => ({ ...m, link: false }))}
        onAddRow={() => notify("表格下方新增 1 行")} onDeleteRow={() => notify("已删除当前行")} onAddColumn={() => notify("表格右侧新增 1 列")} onDeleteColumn={() => notify("已删除当前列")} onDeleteTable={() => notify("已删除表格")}
      />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="flex flex-col gap-2.5 rounded-card border border-line bg-surface p-3.5">
          <div className="flex items-start gap-2">
            <NoteBlockMenuView canConvert={canConvert} deleteAllowed={deleteAllowed} onConvert={(t) => notify(`已转换区块为：${t}`)} onInsertBelow={() => notify("已在下方插入新段落")} onCopyText={() => notify("已复制区块正文")} onDelete={() => notify("已删除当前区块")} />
            <p className="text-ui leading-prose text-ink">主展厅入口采用低矮石材展台并配以柔光轨道射灯，点击左侧六点手柄呼出区块菜单。</p>
          </div>
          <div className="border-t border-line-soft pt-2.5">
            <div className="mb-1.5 text-micro text-ink-4">纸边边注锚点（点击弹出建议卡片并体验采纳 / 2 次忽略归档）</div>
            <NoteEdgeMarginsView
              items={margins}
              onAccept={(it) => { setMargins((c) => c.map((x) => (x.id === it.id ? { ...x, status: "accepted" } : x))); notify("已接受边注并写入正文"); }}
              onDismiss={(it) => { setMargins((c) => c.map((x) => { if (x.id !== it.id) return x; const n = (x.dismissCount ?? 0) + 1; return { ...x, dismissCount: n, status: n >= 2 ? "dismissed" : "pending" }; })); notify("已更新边注忽略状态"); }}
            />
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <Input uiSize="xs" value={slashQ} onChange={(e) => { setSlashQ(e.target.value); setSlashIdx(0); }} placeholder="过滤斜杠区块（如：标题 / 表格 / 待办）…" aria-label="过滤斜杠菜单" />
          <NoteSlashMenuView inline items={slashItems} selectedIndex={Math.min(slashIdx, Math.max(0, slashItems.length - 1))} onHighlight={setSlashIdx} onSelect={(it) => notify(`插入区块：${it.label}`)} />
        </div>
      </div>
    </div>
  );
}

function TodaySuiteDemo({ mode, hasPersonalSpace, showReceipt, saving, notify }: { mode: TodayCalendarMode; hasPersonalSpace: boolean; showReceipt: boolean; saving: boolean; notify: (m: string) => void }) {
  const [todayDate] = useState(() => new Date(2026, 9, 18));
  const [selectedDate, setSelectedDate] = useState(() => new Date(2026, 9, 18));
  const [calMode, setCalMode] = useState<TodayCalendarMode>(mode);
  const [selectedSpaceId, setSelectedSpaceId] = useState("sp-1");
  const [entries, setEntries] = useState<TodayDayEntry[]>([{ id: "e1", text: "确认展馆东侧采光时段，上午十点自然光最柔和。", createdAtLabel: "09:15", spaceLabel: "摄影工作室" }]);
  const [receiptVisible, setReceiptVisible] = useState(showReceipt);
  const selectedKey = formatCalendarDateKey(selectedDate);
  const todayKey = formatCalendarDateKey(todayDate);
  return (
    <div className="grid grid-cols-1 gap-5 rounded-card border border-line bg-surface p-4 lg:grid-cols-[290px_minmax(0,1fr)]">
      <TodayCalendarView
        selectedDate={selectedDate} todayDate={todayDate} mode={calMode} onSelectDate={setSelectedDate} onChangeMode={setCalMode}
        noteDates={new Set([todayKey, "2026-10-16"])} followupDates={new Set(["2026-10-19"])} scheduleDates={new Set([todayKey])} caldavConnectedCount={1}
        selectedDayEvents={[{ id: "ev1", timeLabel: "14:00", title: "展馆试灯与动线走查", accountLabel: "本地日历" }]}
        onLogEventToNote={(ev) => { setEntries((c) => [{ id: `e-${Date.now()}`, text: `日程记录：${ev.timeLabel} ${ev.title}`, createdAtLabel: "刚刚", spaceLabel: "摄影工作室" }, ...c]); setReceiptVisible(true); notify(`已记入随手记：${ev.title}`); }}
      />
      <TodayDayCard
        selectedDateKey={selectedKey} todayKey={todayKey} hasPersonalSpace={hasPersonalSpace} targetSpace={{ id: "sp-1", name: "摄影工作室" }}
        entries={entries} saving={saving} recommendedSpaces={[{ id: "sp-1", name: "摄影工作室", monogram: "摄" }, { id: "sp-2", name: "阅读与写作", monogram: "书" }]}
        selectedSpaceId={selectedSpaceId} onSelectSpace={setSelectedSpaceId}
        onSubmitDraft={(text) => { setEntries((c) => [{ id: `e-${Date.now()}`, text, createdAtLabel: "刚刚", spaceLabel: selectedSpaceId === "sp-1" ? "摄影工作室" : "阅读与写作" }, ...c]); setReceiptVisible(true); notify("已写入每日动态笔记"); }}
        receipt={receiptVisible ? { text: "已安静整理 1 条记录至个人 Wiki（摄影工作室）", onUndo: () => { setReceiptVisible(false); setEntries((c) => c.slice(1)); notify("已撤回刚刚写入的随手记"); } } : null}
        onOpenSpace={(id) => notify(`打开空间 ${id}`)} onCreateSpace={() => notify("触发新建个人空间")}
      />
    </div>
  );
}

function GovernancePlanDemo({ cellState, planStatus, defaultShowDiff, notify }: { cellState: TrustCellState; planStatus: PlanRunStatus; defaultShowDiff: boolean; notify: (m: string) => void }) {
  const [cell, setCell] = useState<TrustCellItem>({ id: "tc-note-edit", actionClass: "note.write", actionLabel: "动态笔记结构修订", targetScope: "摄影工作室 · 个人空间", effectClass: "reversible", state: cellState, consecutiveConfirmations: 3, requiredConfirmations: 3, envelope: { maxFilesPerAction: 2, maxOpsPerHour: 12 } });
  const [bundle, setBundle] = useState<PlanBundleData>({
    run: { id: "run-1", goal: "筹备秋季画册印前校对与布展物料清单", status: planStatus, replanCount: 1, maxReplans: 3 },
    steps: [{ id: "ps-1", title: "汇总全部参展作品尺寸与文字说明", status: "verified" }, { id: "ps-2", title: "核对 135g 无涂布纸样打样回执", status: "running" }, { id: "ps-3", title: "生成终版布展核查清单", status: "pending" }],
    edges: [{ fromStepId: "ps-2", toStepId: "ps-3", edgeKind: "causal" }],
    assumptions: [{ id: "as-1", statement: "印务工坊可在周四前交付首批哑光纸打样", status: "assumed" }, { id: "as-2", statement: "展厅东侧轨道射灯维持 3200K 暖白配置", status: "verified" }],
  });
  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-card border border-line bg-surface px-4">
        <TrustCellCard
          cell={{ ...cell, state: cellState }}
          envelopeOptions={[{ value: "tight", label: "谨慎 (1份)", maxFilesPerAction: 1 }, { value: "balanced", label: "标准 (2份)", maxFilesPerAction: 2 }, { value: "batch", label: "批量 (5份)", maxFilesPerAction: 5 }]}
          eventsState={{ events: [{ id: "ev1", eventKind: "human_confirm", createdAtLabel: "10-18 09:20" }, { id: "ev2", eventKind: "auto_exec", createdAtLabel: "10-18 11:05" }] }}
          onFreezeToggle={(_, u) => notify(u ? "已恢复自动规则" : "已冻结自动规则")} onReset={() => notify("已重置连续确认计数")} onRevoke={() => notify("已撤销该信任单元")}
          onSaveEnvelope={(_, n) => { setCell((c) => ({ ...c, envelope: { ...c.envelope, maxFilesPerAction: n } })); notify(`已保存封套上限：单次最多 ${n} 份`); }}
        />
      </div>
      <SharedConflictCard
        defaultShowDiff={defaultShowDiff}
        card={{ noteId: "note-exhibit", expectedRevision: 4, actualRevision: 5, localProposedMarkdown: "周五 10:00 开展前试灯，东侧入口摆放两组石材展台并增设语音导览牌。", remoteCurrentMarkdown: "周五 10:30 开展前试灯，东侧入口摆放两组石材展台并预留媒体签到台。" }}
        onAdoptRemote={() => notify("已采用远端版本 v5")} onKeepLocal={() => notify("已保留本地草稿并重提")} onSaveAsCopy={() => notify("已将本地草稿另存为副本")} onMergeSubmit={() => notify("已合并并以 v5 重提修订")}
      />
      <div className="rounded-card border border-line bg-surface">
        <PlanStepsView
          bundle={{ ...bundle, run: { ...bundle.run, status: planStatus } }}
          onVerifyStep={(_, st) => { setBundle((b) => ({ ...b, steps: b.steps.map((x) => (x.id === st.id ? { ...x, status: "verified" } : x)) })); notify(`已标记验证：${st.title}`); }}
          onDispatchStep={(_, st) => { setBundle((b) => ({ ...b, steps: b.steps.map((x) => (x.id === st.id ? { ...x, status: "running" } : x)) })); notify(`已派发执行：${st.title}`); }}
          onFalsifyAssumption={(_, a, r) => { setBundle((b) => ({ ...b, assumptions: b.assumptions.map((x) => (x.id === a.id ? { ...x, status: "falsified", falsifiedReason: r } : x)) })); notify(`已证伪前提：${a.statement}`); }}
          onReplan={(_, { title }) => { setBundle((b) => ({ ...b, steps: [...b.steps, { id: `ps-${Date.now()}`, title, status: "ready" }] })); notify(`已局部重规划新增步骤：${title}`); }}
          onReground={() => notify("已完成权限与上下文重新校准")}
        />
      </div>
    </div>
  );
}

export const AI_WORKSPACE_STORIES: readonly ComponentStoryEntry[] = [
  defineStory({
    id: "prompt-bar", name: "PromptBarView, ComposerChinView, AttachedChipRow, ThinkingEffortPopover", titleZh: "瓷面对话输入框与下巴栏",
    tier: "ai", importPath: "@silan/ui/ai", summary: "支持 @ 引用、/ 指令、粘贴凭据拦截、思考深度菜单与空间材料扇形的完整瓷面输入器。", keywords: ["prompt", "composer", "chin", "chips", "thinking", "输入框"],
    initialProps: { mode: "docked" as "hero" | "docked", busy: false, blindReview: false, showSpace: true, hideChin: false },
    controls: [sel("mode", "排布模式", [["docked", "底部停靠 docked"], ["hero", "首页居中 hero"]]), bool("busy", "运行中 busy"), bool("blindReview", "独立盲审舱"), bool("showSpace", "挂载空间"), bool("hideChin", "隐藏下巴栏")],
    api: [api("mode", '"hero" | "docked"', '"docked"', "首页展开态或底部紧凑停靠态"), api("chips / onChipsChange", "AttachedChipItem[]", "[]", "引用动态笔记、本地文件或凭据脱敏标签条"), api("supportedThinkingEfforts", "ThinkingEffort[]", "undefined", "声明支持的思考深度档位（为空自动隐藏）"), api("onSubmit", "(payload) => void", "undefined", "提交已通过明文凭据防线的消息载荷")],
    renderPreview: (p, ctx) => <PromptBarDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <PromptBarView mode="docked" defaultValue="整理布展动线要点" hideChin />,
      <AttachedChipRow chips={[{ id: "h1", label: "布展动线.md", kind: "note", badge: "动态笔记" }]} onRemoveChip={() => undefined} />,
      <ThinkingEffortPopover supportedEfforts={["low", "medium", "high"]} value="high" onChange={() => undefined} />,
      <ComposerChinView blindReview blindReviewText="独立盲审舱 · 遵循隔离披露策略" />,
      <PromptBarView mode="docked" busy defaultValue="补充：保留 2.4 米通道" onStop={() => undefined} hideChin />,
      <AttachedChipRow chips={[{ id: "s1", label: "凭据占位符 · 已拦截明文", kind: "mention", secret: true }]} secretHintCount={1} />,
      <ComposerChinView activeSpace={SAMPLE_SPACES[0]} noteCount={14} mountedFolderCount={3} statusCopy="已同步 17 份本地参考资料，随时可撤回挂载" />,
      <PromptBarView mode="docked" defaultValue="390px 移动端单手输入预览" hideChin />,
    ]),
    buildCode: (p) => `import { PromptBarView } from "@silan/ui/ai";\n\n<PromptBarView mode="${p.mode}" busy={${p.busy}} hideChin={${p.hideChin}} supportedThinkingEfforts={["low", "medium", "high"]} onSubmit={handleSubmit} />`,
  }),

  defineStory({
    id: "thinking-loading", name: "ThinkingState, LoadingState, ChannelFailoverNotice", titleZh: "思考过程、加载态与通道切换回执",
    tier: "ai", importPath: "@silan/ui/ai", summary: "去卡片化左侧细线思考折叠条、克制单行加载指示器与无损通道切换回执。", keywords: ["thinking", "loading", "failover", "思考", "加载", "通道"],
    initialProps: { isStreaming: true, hasAnswerText: false, expanded: true, showElapsed: true, failoverReason: "rate_limited" },
    controls: [bool("isStreaming", "流式思考 isStreaming"), bool("hasAnswerText", "正文已到达"), bool("expanded", "展开思考内容"), bool("showElapsed", "显示毫秒计时"), sel("failoverReason", "切换原因", [["rate_limited", "频率受限"], ["quota_exhausted", "额度用尽"], ["overloaded", "负载过高"], ["auth_expired", "凭据过期"]])],
    api: [api("thinking", "string", "required", "思考过程正文，空串不渲染"), api("isStreaming / hasAnswerText", "boolean", "false", "正文到达前自动展开并闪烁钴蓝点"), api("item", "FailoverNoticeItem | null", "null", "ChannelFailoverNotice 通道无缝接续数据")],
    renderPreview: (p, ctx) => (
      <div className="flex flex-col gap-3.5">
        <ThinkingState thinking={"1. 先核对秋季展览空间内 4 份最新动态笔记的时间戳。\n2. 对比 135g 无涂布哑光纸与原有印刷报价的差额。\n3. 准备结构化修订草案，暂不触发任何外部发送。"} isStreaming={p.isStreaming} hasAnswerText={p.hasAnswerText} expanded={p.expanded} showElapsed={p.showElapsed} startedAtMs={Date.now() - 4800} />
        <LoadingState label="正在读取本地空间记忆索引…" compact />
        <ChannelFailoverNotice variant="inline" item={{ id: "fo-1", fromLabel: "主通道", toLabel: "备用通道", reasonCopy: p.failoverReason }} onDismiss={() => ctx.notify("已收起通道切换回执")} />
      </div>
    ),
    renderMatrix: () => makeMatrix([
      <ThinkingState thinking="核对空间动态笔记并归纳下一步。" hasAnswerText elapsedMs={2400} />,
      <LoadingState label="正在连接本地宿主…" compact />,
      <ThinkingState thinking="展开阅读完整推理链条。" expanded elapsedMs={3100} />,
      <div className="opacity-50"><LoadingState label="当前无后台任务" compact /></div>,
      <ThinkingState thinking="正在流式检索 12 条相关记忆…" isStreaming startedAtMs={Date.now() - 2500} />,
      <ChannelFailoverNotice variant="inline" item={{ id: "e1", fromLabel: "通道 A", toLabel: "通道 B", reasonCopy: "auth_expired" }} />,
      <ThinkingState expanded thinking="正在逐条交叉核验秋季独立摄影展布展动线、灯光色温标准、画册纸张报价以及场馆无障碍通行规范之间的潜在冲突。" elapsedMs={14800} />,
      <ChannelFailoverNotice variant="inline" item={{ id: "m1", fromLabel: "主通道", toLabel: "本地备路", reasonCopy: "overloaded" }} />,
    ]),
    buildCode: (p) => `import { ThinkingState, LoadingState, ChannelFailoverNotice } from "@silan/ui/ai";\n\n<ThinkingState thinking="正在核对空间资料…" isStreaming={${p.isStreaming}} expanded={${p.expanded}} showElapsed={${p.showElapsed}} />\n<LoadingState label="正在读取…" compact />`,
  }),

  defineStory({
    id: "approval-card", name: "ApprovalCard", titleZh: "外部动作待确认卡片",
    tier: "ai", importPath: "@silan/ui/ai", summary: "诚实区分「暂缓 / 取消 / 确认执行」的外发门禁卡片，授权后立即切换为不重复索权的执行回执态。", keywords: ["approval", "gate", "confirm", "待确认", "确认执行"],
    initialProps: { compact: false, busy: false, spaceName: "秋季展览空间" },
    controls: [bool("compact", "紧凑模式 compact"), bool("busy", "处理中 busy"), txt("spaceName", "所属空间名")],
    api: [api("item", "ApprovalItem", "required", "待确认动作元数据与状态语义"), api("onAuthorize / onCancel / onSnooze", "(id: string) => void", "undefined", "三路诚实动作回调"), api("compact", "boolean", "false", "抽屉内无边框紧凑排布")],
    renderPreview: (p, ctx) => <ApprovalCardDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <ApprovalCard compact item={{ id: "1", statusLabel: "待确认", statusTone: "amber", actionable: true, title: "发送日历邀请", subtitle: "给 2 位协作摄影师" }} onAuthorize={() => undefined} onCancel={() => undefined} />,
      <ApprovalCard compact item={{ id: "2", statusLabel: "待确认", statusTone: "amber", actionable: true, title: "导出展览清单 PDF", subtitle: "写入桌面文件夹" }} onSnooze={() => undefined} onAuthorize={() => undefined} />,
      <ApprovalCard item={{ id: "3", statusLabel: "待确认", statusTone: "amber", actionable: true, title: "发布动态笔记快照", subtitle: "共享空间修订 #6", target: "shared://exhibit/v6" }} onAuthorize={() => undefined} />,
      <ApprovalCard compact busy item={{ id: "4", statusLabel: "待确认", statusTone: "amber", actionable: true, title: "锁定中操作", subtitle: "只读演示态" }} onAuthorize={() => undefined} />,
      <ApprovalCard compact item={{ id: "5", statusLabel: "已授权执行中", statusTone: "accent", actionable: false, inProgress: true, title: "外发试灯时间表", subtitle: "等待远端服务器回执" }} />,
      <ApprovalCard compact item={{ id: "6", statusLabel: "已拦截", statusTone: "red", actionable: false, title: "外发含敏感凭据正文", subtitle: "策略门禁已阻止发送", outcomeDetail: "检测到未脱敏令牌字段" }} />,
      <ApprovalCard compact spaceName="二零二六秋季独立摄影展筹备空间" item={{ id: "7", statusLabel: "待确认", statusTone: "amber", actionable: true, title: "向三家印务工坊同步最终无涂布哑光纸画册打样规格说明与交付时间表", subtitle: "包含 3 个附件与 1 份修订摘要", target: "mailto:print-studio-east@example.org" }} onAuthorize={() => undefined} onCancel={() => undefined} />,
      <ApprovalCard compact item={{ id: "8", statusLabel: "待确认", statusTone: "amber", actionable: true, title: "确认写入 2 份笔记", subtitle: "支持一键撤回" }} onSnooze={() => undefined} onCancel={() => undefined} onAuthorize={() => undefined} />,
    ]),
    buildCode: (p) => `import { ApprovalCard } from "@silan/ui/ai";\n\n<ApprovalCard item={approvalItem} spaceName="${p.spaceName}" compact={${p.compact}} busy={${p.busy}} onAuthorize={handleAuthorize} onCancel={handleCancel} onSnooze={handleSnooze} />`,
  }),

  defineStory({
    id: "execution-timeline", name: "ExecutionTimeline, ExecutionStepList, ToolChips, BatchConfirmCard", titleZh: "执行时间线、工具胶囊与批量共改",
    tier: "ai", importPath: "@silan/ui/ai", summary: "单行默认折叠执行时间线、沙箱输出抽屉、自动归组读取类工具芯片以及 2PC 批量差异确认与原子撤回。", keywords: ["timeline", "steps", "toolchips", "batch", "diff", "执行", "沙箱"],
    initialProps: { status: "running" as "running" | "done" | "waiting" | "error", defaultOpen: true, canInterject: true, compact: false },
    controls: [sel("status", "执行状态", [["running", "运行中 running"], ["done", "已完成 done"], ["waiting", "待确认 waiting"], ["error", "异常 error"]]), bool("defaultOpen", "默认展开步骤"), bool("canInterject", "允许暂停/插话"), bool("compact", "紧凑批量卡")],
    api: [api("steps / liveSteps", "ExecutionStepItem[]", "[]", "步骤明细列表，支持沙箱输出折叠"), api("canInterject / onInterject", "boolean / fn", "false", "执行中软插话或暂停中止控制"), api("items (ToolChips)", "ToolCallDisplayItem[]", "required", "超过 3 项同类读取自动归并"), api("item (BatchConfirmCard)", "BatchConfirmItem | null", "null", "多对象统一 Diff 确认与原子撤回")],
    renderPreview: (p, ctx) => <ExecutionSuiteDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <ExecutionTimeline summaryLine="核对空间资料" statusLabel="已完成" statusTone="green" steps={SAMPLE_STEPS.slice(0, 1)} />,
      <ToolChips items={SAMPLE_TOOLS.slice(0, 1)} />,
      <ExecutionStepList steps={SAMPLE_STEPS.slice(0, 2)} compact />,
      <ExecutionTimeline summaryLine="只读归档记录" statusLabel="已归档" statusTone="neutral" />,
      <ExecutionStepList steps={[SAMPLE_STEPS[2]!]} notice={{ label: "上下文整理", detail: "压缩早期草稿", attempt: 1, maxAttempts: 2 }} isStreaming compact />,
      <ExecutionTimeline summaryLine="写入阶段发生冲突" statusLabel="已回滚" statusTone="red" settledCopy={{ status: "failed", text: "检测到远端并发修改，未提交本地改动。" }} />,
      <ToolChips items={SAMPLE_TOOLS} />,
      <BatchConfirmCard compact item={{ batchId: "b390", summary: "批量修订 2 份动态笔记", totalTargets: 2, status: "staged", statusLabel: "待确认", statusTone: "amber", canDecide: true, canUndo: false, tabs: [{ id: "t1", label: "动线.md", bytesChanged: 42, diff: "@@ -1 +1 @@\n-旧时段\n+新时段" }] }} onApprove={() => undefined} onReject={() => undefined} />,
    ]),
    buildCode: (p) => `import { ExecutionTimeline, ToolChips, BatchConfirmCard } from "@silan/ui/ai";\n\n<ExecutionTimeline summaryLine="整理空间排期" statusLabel="执行中" statusTone="accent" defaultOpen={${p.defaultOpen}} canInterject={${p.canInterject}} steps={steps} />`,
  }),

  defineStory({
    id: "streaming-prose", name: "StreamingMarkdown, StreamingText, ShikiCodeBlock, CitationPill, TurnChromeView, EmptyReplyNotice", titleZh: "流式正文、代码块、记忆引用与轮次外壳",
    tier: "ai", importPath: "@silan/ui/ai", summary: "面向 CJK 排版的流式 Markdown 渲染、静谧代码块、可点击记忆引用胶囊、沉淀裁决动作栏与空回复重试提示。", keywords: ["markdown", "stream", "shiki", "citation", "turn", "prose", "正文", "引用"],
    initialProps: { isStreaming: false, showLineNumbers: true, stopReason: "toolUse", showEmptyNotice: false },
    controls: [bool("isStreaming", "流式输入态"), bool("showLineNumbers", "代码块行号"), bool("showEmptyNotice", "显示空回复提示"), sel("stopReason", "空回复原因", [["toolUse", "toolUse 仅工具调用"], ["length", "length 达长度上限"], ["aborted", "aborted 已中止"], ["error", "error 响应中断"]])],
    api: [api("content", "string", "required", "支持 [记忆:id|标题] 自动转为可点击 CitationPill"), api("showLineNumbers", "boolean", "false", "ShikiCodeBlock / StreamingMarkdown 行号开关"), api("onRecordRuling", "(chosen, flip) => boolean", "undefined", "TurnActionBar 行内裁决记录器"), api("stopReason", "string", "undefined", "EmptyReplyNotice 领域中立停止原因")],
    renderPreview: (p, ctx) => (
      <div className="flex flex-col gap-3.5">
        <UserMessageBubble text="请结合之前的照明备忘和动线记录，给出最终布展检查项。" chips={[{ id: "uc1", label: "秋季展览空间" }]} />
        <div className="group/turn flex flex-col gap-2.5 rounded-card border border-line bg-surface p-4">
          <AgentTurnHeader speakerName="Silan" speakerHandle="@silan" icon={<SilanLogo size={18} variant="cobalt" />} />
          {p.showEmptyNotice ? (
            <EmptyReplyNotice stopReason={p.stopReason} onRetry={() => ctx.notify("已触发本轮重新生成")} />
          ) : (
            <StreamingText content={SAMPLE_MD} isStreaming={p.isStreaming} dark={ctx.dark} showLineNumbers={p.showLineNumbers} onSelectCitation={(id) => ctx.notify(`打开记忆引用详情：${id}`)} onNotify={ctx.notify} />
          )}
          <CitationPillGroup items={[{ id: "mem-light", label: "场馆照明备忘", source: "10月12日" }, { id: "mem-flow", label: "上届观众动线", source: "空间记忆" }]} onSelect={(id) => ctx.notify(`定位引用：${id}`)} />
          <TurnActionBar copyContent={SAMPLE_MD} citationCount={2} isLatest canSaveToNote canRecordRuling onInspectCitations={() => ctx.notify("展开 2 条记忆引用")} onSaveToNote={() => { ctx.notify("已沉淀为动态笔记"); return true; }} onRecordRuling={(c) => { ctx.notify(`已记录裁决：${c}`); return true; }} onRecordMemory={() => { ctx.notify("已记入长期记忆"); return true; }} onNotify={ctx.notify} />
        </div>
      </div>
    ),
    renderMatrix: () => makeMatrix([
      <StreamingMarkdown content="已核对 [记忆:m1|照明备忘]，无冲突。" />,
      <CitationPill id="m-h" label="场馆照明备忘" active />,
      <ShikiCodeBlock code={"const warmth = 3200;\nconst cri = 95;"} lang="ts" showLineNumbers />,
      <EmptyReplyNotice stopReason="aborted" disabled />,
      <StreamingMarkdown content="正在整理印刷纸样与预算核对清单…" isStreaming />,
      <EmptyReplyNotice stopReason="error" onRetry={() => undefined} />,
      <UserMessageBubble text="请帮我把上周独立书店巡展筹备会里确认的三项展台尺寸规范和宣传折页印刷要求整理成一份可直接发给布展团队的核查清单。" />,
      <div className="flex flex-col gap-2"><AgentTurnHeader speakerName="Silan" autoAttachedBot /><CitationPill id="m390" label="动态笔记 · 动线" /><EmptyReplyNotice stopReason="length" onRetry={() => undefined} /></div>,
    ]),
    buildCode: (p) => `import { StreamingText, CitationPillGroup, TurnActionBar } from "@silan/ui/ai";\n\n<StreamingText content={markdown} isStreaming={${p.isStreaming}} showLineNumbers={${p.showLineNumbers}} onSelectCitation={openCitation} />`,
  }),

  defineStory({
    id: "paste-secret", name: "PasteSecretCardView", titleZh: "粘贴边界明文凭据拦截卡",
    tier: "ai", importPath: "@silan/ui/ai", summary: "安全不变式：明文凭据绝不进入 React State 或 DOM，仅展示脱敏掩码并提供存入密钥库 / 仅脱敏 / 撤销三路处置。", keywords: ["secret", "paste", "vault", "redact", "密钥", "拦截", "安全"],
    initialProps: { saving: false, redactedCount: 1, hasError: false },
    controls: [bool("saving", "写入中 saving"), rng("redactedCount", "拦截数量", 1, 4, 1), bool("hasError", "模拟写入异常")],
    api: [api("intercept", "PendingSecretMeta | null", "null", "仅含脱敏 maskedHint 与脱敏后文本，绝不含明文"), api("consumeRawSecret", "() => string", "required", "一次性 Ref 消费器，仅在确认存库瞬间提取"), api("onInsertVaultRef", "(secretName, meta) => void", "required", "存库成功后插入 {{secret:NAME}} 占位符")],
    renderPreview: (p, ctx) => <PasteSecretDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => {
      const m: PendingSecretMeta = { maskedHint: "sk-••••9f2a", redactedCount: 1, cleanedText: "", start: 0, end: 0, prevDraft: "" };
      const np = () => undefined;
      return makeMatrix([
        <PasteSecretCardView intercept={m} consumeRawSecret={() => ""} onInsertVaultRef={np} onInsertRedacted={np} onCancel={np} />,
        <PasteSecretCardView intercept={{ ...m, maskedHint: "ghp_••••4c81" }} consumeRawSecret={() => ""} onInsertVaultRef={np} onInsertRedacted={np} onCancel={np} />,
        <PasteSecretCardView intercept={m} className="ring-2 ring-ring-accent" consumeRawSecret={() => ""} onInsertVaultRef={np} onInsertRedacted={np} onCancel={np} />,
        <PasteSecretCardView intercept={m} saving consumeRawSecret={() => ""} onInsertVaultRef={np} onInsertRedacted={np} onCancel={np} />,
        <PasteSecretCardView intercept={{ ...m, redactedCount: 2 }} saving consumeRawSecret={() => ""} onInsertVaultRef={np} onInsertRedacted={np} onCancel={np} />,
        <PasteSecretCardView intercept={m} errorMessage="密钥名不能包含明文凭据" consumeRawSecret={() => ""} onInsertVaultRef={np} onInsertRedacted={np} onCancel={np} />,
        <PasteSecretCardView intercept={{ ...m, redactedCount: 3, maskedHint: "••••PEM4" }} labels={{ saveToVault: "立即加密存入本地个人密钥库并插入安全占位引用" }} consumeRawSecret={() => ""} onInsertVaultRef={np} onInsertRedacted={np} onCancel={np} />,
        <PasteSecretCardView intercept={m} consumeRawSecret={() => ""} onInsertVaultRef={np} onInsertRedacted={np} onCancel={np} />,
      ]);
    },
    buildCode: (p) => `import { PasteSecretCardView } from "@silan/ui/ai";\n\n<PasteSecretCardView intercept={pendingMeta} saving={${p.saving}} consumeRawSecret={consumeFromRef} onSaveToVault={saveSecret} onInsertVaultRef={insertRef} onInsertRedacted={insertRedacted} onCancel={clearIntercept} />`,
  }),

  defineStory({
    id: "margin-followup", name: "MarginNoteCard, FollowUpPill, FollowUpList", titleZh: "边注建议卡与双向跟进清单",
    tier: "ai", importPath: "@silan/ui/ai", summary: "支持采纳 / 连续 2 次忽略静默归档的边注卡片，以及「我来跟进 / 对方跟进」双列清单。", keywords: ["margin", "followup", "todo", "边注", "跟进", "清单"],
    initialProps: { layout: "split" as "split" | "flat", compact: false, showCompleted: false },
    controls: [sel("layout", "跟进排布", [["split", "双向分栏 split"], ["flat", "单列平铺 flat"]]), bool("compact", "紧凑密度 compact"), bool("showCompleted", "默认展开已完成")],
    api: [api("status (MarginNoteCard)", '"pending" | "accepted" | "dismissed"', '"pending"', "边注审阅生命周期状态"), api("dismissCount / archiveThreshold", "number", "0 / 2", "连续忽略达到阈值自动静默归档"), api("direction (FollowUpItem)", '"mine" | "theirs"', "required", "我来跟进 / 对方跟进方向标识")],
    renderPreview: (p, ctx) => <MarginFollowUpDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <MarginNoteCard compact body="建议补充 3200K 色温说明。" onAccept={() => undefined} onDismiss={() => undefined} />,
      <FollowUpPill item={{ id: "m1", title: "确认展馆布展入场时间", direction: "mine", status: "open", dueLabel: "今日", dueToday: true }} onToggleComplete={() => undefined} onSnooze={() => undefined} />,
      <FollowUpPill highlighted item={{ id: "m2", title: "核对哑光纸样寄送单号", direction: "theirs", status: "open", counterparty: "印务工坊" }} showDirectionBadge />,
      <FollowUpPill item={{ id: "m3", title: "已归档历史承诺", direction: "mine", status: "done", disabled: true }} />,
      <MarginNoteCard compact busy body="正在写入采纳结果…" onAccept={() => undefined} />,
      <FollowUpPill item={{ id: "m4", title: "超期未回复：场馆保险回执", direction: "theirs", status: "open", dueLabel: "已超期 2 天", overdue: true }} />,
      <MarginNoteCard compact title="预算口径不一致提醒" dismissCount={2} status="dismissed" body="本文引用的画册纸张规格与十月中旬预算表不一致，连续忽略两次后将静默归档。" onRestore={() => undefined} />,
      <FollowUpList compact layout="flat" items={[{ id: "n1", title: "发试灯排期", direction: "mine", status: "open", dueLabel: "18:00" }, { id: "n2", title: "收报价单", direction: "theirs", status: "snoozed" }]} />,
    ]),
    buildCode: (p) => `import { MarginNoteCard, FollowUpList } from "@silan/ui/ai";\n\n<MarginNoteCard body="建议同步修订预算口径" onAccept={accept} onDismiss={dismiss} />\n<FollowUpList layout="${p.layout}" compact={${p.compact}} items={followUps} />`,
  }),

  defineStory({
    id: "sidebar-topbar", name: "NavigationRailView, ExpandedNavigationView, AppTopbarView, CommandPaletteView", titleZh: "导航窄轨、浮层侧栏、顶栏与命令检索",
    tier: "workspace", importPath: "@silan/ui/workspace", summary: "纯 Props 驱动的液态玻璃窄轨 / 展开侧栏（支持单人零噪点与共享空间分组）、48px 顶栏及真实 cmdk 检索弹窗。", keywords: ["sidebar", "rail", "topbar", "command", "palette", "侧栏", "导航", "顶栏"],
    initialProps: { activeView: "home" as SidebarNavKey, daemonState: "ready" as AppTopbarDaemonState, includeShared: true, pendingCount: 2 },
    controls: [sel("activeView", "当前视图", [["home", "对话 home"], ["now", "Today now"], ["knowledge", "知识 knowledge"], ["bots", "协作者 bots"], ["playbooks", "流程 playbooks"], ["space", "空间 space"]]), sel("daemonState", "宿主连接态", [["ready", "就绪 ready"], ["connecting", "连接中 connecting"], ["offline", "离线 offline"], ["denied", "鉴权失败 denied"]]), bool("includeShared", "包含共享空间分组"), rng("pendingCount", "Today 待办角标", 0, 9, 1)],
    api: [api("activeView", '"home" | "now" | "knowledge" | "bots" | "playbooks" | "space"', "required", "当前激活主导航项"), api("daemonState", '"connecting" | "unauthenticated" | "ready" | "denied" | "offline" | "error"', '"ready"', "顶栏诚实宿主健康指示"), api("groups (CommandPaletteView)", "CommandPaletteGroup[]", "required", "分组检索结果，支持快捷键与空态插画")],
    renderPreview: (p, ctx) => <SidebarTopbarDemo {...p} dark={ctx.dark} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <AppTopbarView activeView="home" activeSpaceName="摄影工作室" citationCount={2} />,
      <AppTopbarView activeView="home" activeSpaceName="摄影工作室" workbenchOpen />,
      <AppTopbarView activeView="home" persona={{ name: "审校协作者", isRole: true, blindReview: true }} />,
      <AppTopbarView activeView="now" hideMobileMenu hideWorkbenchToggle />,
      <AppTopbarView activeView="home" activeSpaceName="同步中…" daemonState="connecting" />,
      <AppTopbarView activeView="home" activeSpaceName="摄影工作室" daemonState="offline" onRetryDaemon={() => undefined} />,
      <AppTopbarView activeView="home" activeSpaceName="二零二六秋季独立摄影展与联合策展空间" citationCount={18} />,
      <AppTopbarView activeView="now" activeSpaceName="摄影工作室" daemonState="denied" onRetryDaemon={() => undefined} />,
    ]),
    buildCode: (p) => `import { AppTopbarView, ExpandedNavigationView, CommandPaletteView } from "@silan/ui/workspace";\n\n<AppTopbarView activeView="${p.activeView}" daemonState="${p.daemonState}" activeSpaceName="摄影工作室" citationCount={3} />`,
  }),

  defineStory({
    id: "hero-tray", name: "HeroStageView, TuckedTrayView", titleZh: "瓷白首页舞台与 5 级单槽托盘",
    tier: "workspace", importPath: "@silan/ui/workspace", summary: "严格满足单槽仲裁优先级（P0 待确认 > P1 执行/盲审 > P1.5 计划 > P2 跟进 > P3 引用）的贴合托盘与无框勿忘我首页舞台。", keywords: ["hero", "tray", "tucked", "priority", "首页", "托盘"],
    initialProps: { trayTier: "p0-approval", flowerState: "idle" as SilanMotionState, heading: "此刻想理清什么？" },
    controls: [sel("trayTier", "托盘优先级档位", [["p0-approval", "P0 · 待确认门禁"], ["p1-execution", "P1 · 实时执行中"], ["p1-isolation", "P1 · 协作者盲审隔离"], ["p15-plan", "P1.5 · 活跃计划"], ["p2-followup", "P2 · 跟进提醒"], ["p3-quote", "P3 · 选区引用"], ["idle", "空闲隐藏（零噪音）"]]), sel("flowerState", "勿忘我动效态", [["idle", "idle"], ["wind", "wind"], ["thinking", "thinking"], ["working", "working"], ["done", "done"]]), txt("heading", "主标题 heading")],
    api: [api("flowerState", "SilanMotionState", '"idle"', "驱动 52px 无框液态玻璃勿忘我动效"), api("resolveTuckedTrayMode", "(input) => TuckedTrayMode", "pure fn", "纯函数优先级仲裁，任意时刻至多展示 1 条托盘")],
    renderPreview: (p, ctx) => <HeroTrayDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <TuckedTrayView selectionQuote="入口保持 2.4 米净宽" onClearSelectionQuote={() => undefined} />,
      <TuckedTrayView followup={{ id: "f1", title: "跟进：核对纸张报价", status: "pending" }} onSelectFollowup={() => undefined} />,
      <TuckedTrayView activePlan={{ id: "p1", goal: "完成印前核查", verifiedCount: 2, totalCount: 4, status: "running" }} onOpenPlan={() => undefined} />,
      <TuckedTrayView persona={{ name: "盲审协作者", roleLabel: "隔离只读", isRole: true, blindReview: true }} onResetPersona={() => undefined} />,
      <TuckedTrayView activeExecution={{ label: "执行中", detail: "正在比对 4 份动态笔记…", tone: "accent" }} />,
      <TuckedTrayView approval={{ id: "a1", stateLabel: "待确认", actionable: true, title: "发送外部试灯邮件", target: "studio@example.com" }} onAuthorize={() => undefined} onCancel={() => undefined} />,
      <TuckedTrayView activePlan={{ id: "p2", goal: "统筹二零二六秋季独立摄影展画册印前校对与多方场馆排期", verifiedCount: 3, totalCount: 6, status: "replanning" }} onOpenPlan={() => undefined} />,
      <TuckedTrayView approval={{ id: "a2", stateLabel: "待确认", actionable: true, title: "确认写入 2 份笔记" }} onSnooze={() => undefined} onAuthorize={() => undefined} />,
    ]),
    buildCode: (p) => `import { HeroStageView, TuckedTrayView } from "@silan/ui/workspace";\n\n<HeroStageView heading="${p.heading}" flowerState="${p.flowerState}">\n  <TuckedTrayView approval={pendingApproval} onAuthorize={confirm} />\n</HeroStageView>`,
  }),

  defineStory({
    id: "note-craft", name: "NoteBubbleMenuView, NoteSlashMenuView, NoteBlockMenuView, NoteEdgeMarginsView", titleZh: "动态笔记浮栏、斜杠菜单与纸边边注",
    tier: "workspace", importPath: "@silan/ui/workspace", summary: "划词格式与表格工具栏、内联/定位 `/` 斜杠插入菜单、区块转换手柄及纸边钴蓝边注锚点。", keywords: ["note", "bubble", "slash", "block", "margin", "动态笔记", "斜杠", "浮栏"],
    initialProps: { inTable: false, hasSelection: true, canConvert: true, deleteAllowed: true },
    controls: [bool("hasSelection", "存在文本选区"), bool("inTable", "位于表格内 inTable"), bool("canConvert", "允许区块转换"), bool("deleteAllowed", "允许删除区块")],
    api: [api("activeMarks", "NoteBubbleActiveMarks", "required", "当前选区激活的标题与行内格式状态"), api("inline (NoteSlashMenuView)", "boolean", "false", "内联渲染或通过 Floating UI 自动跟随光标定位"), api("items (NoteEdgeMarginsView)", "NoteMarginItem[]", "required", "按段落分组的纸边钴蓝边注锚点")],
    renderPreview: (p, ctx) => <NoteCraftDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => makeMatrix([
      <NoteBubbleMenuView hasSelection inTable={false} activeMarks={{ bold: true }} />,
      <NoteEdgeMarginsView items={[{ id: "m1", summary: "补充色温", status: "pending" }]} />,
      <NoteBubbleMenuView hasSelection inTable activeMarks={{ link: true }} />,
      <NoteBlockMenuView deleteAllowed={false} deleteReason="至少保留一个区块" />,
      <NoteEdgeMarginsView busy items={[{ id: "m2", summary: "写入建议中…", status: "pending" }]} />,
      <NoteEdgeMarginsView items={[{ id: "m3", summary: "已静默归档建议", status: "dismissed", dismissCount: 2 }]} />,
      <NoteSlashMenuView inline items={NOTE_SLASH_MENU_ITEMS.slice(0, 3)} selectedIndex={1} onSelect={() => undefined} />,
      <NoteBubbleMenuView hasSelection inTable={false} activeMarks={{ h2: true, code: true }} />,
    ]),
    buildCode: (p) => `import { NoteBubbleMenuView, NoteSlashMenuView, NoteBlockMenuView, NoteEdgeMarginsView } from "@silan/ui/workspace";\n\n<NoteBubbleMenuView hasSelection={${p.hasSelection}} inTable={${p.inTable}} activeMarks={marks} />\n<NoteSlashMenuView inline items={NOTE_SLASH_MENU_ITEMS} onSelect={insertBlock} />`,
  }),

  defineStory({
    id: "today-suite", name: "TodayCalendarView, TodayDayCard", titleZh: "Today 日历与每日随手记套件",
    tier: "workspace", importPath: "@silan/ui/workspace", summary: "月 / 周 / 日三模中文日历、日程一键记入随手记、推荐空间路由与单行个人 Wiki 安静回执撤回。", keywords: ["today", "calendar", "daycard", "wiki", "日历", "随手记"],
    initialProps: { mode: "month" as TodayCalendarMode, hasPersonalSpace: true, showReceipt: true, saving: false },
    controls: [sel("mode", "日历粒度", [["month", "月视图 month"], ["week", "周视图 week"], ["day", "日视图 day"]]), bool("hasPersonalSpace", "存在个人空间"), bool("showReceipt", "展示安静回执"), bool("saving", "保存中 saving")],
    api: [api("mode / onChangeMode", '"month" | "week" | "day"', "required", "日历视图粒度切换"), api("onLogEventToNote", "(ev) => void", "undefined", "将单条日程直接转入当日随手记"), api("receipt", "TodayDayReceipt | null", "null", "个人 Wiki 安静写入回执与一键撤回")],
    renderPreview: (p, ctx) => <TodaySuiteDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => {
      const d = new Date(2026, 9, 18);
      const dk = "2026-10-18";
      return makeMatrix([
        <TodayCalendarView selectedDate={d} todayDate={d} mode="week" noteDates={new Set([dk])} onSelectDate={() => undefined} onChangeMode={() => undefined} />,
        <TodayCalendarView selectedDate={d} todayDate={d} mode="day" followupDates={new Set([dk])} onSelectDate={() => undefined} onChangeMode={() => undefined} />,
        <TodayDayCard selectedDateKey={dk} todayKey={dk} showComposer={false} recommendedSpaces={[{ id: "s1", name: "摄影工作室", monogram: "摄" }]} selectedSpaceId="s1" />,
        <TodayDayCard selectedDateKey={dk} todayKey={dk} hasPersonalSpace={false} />,
        <TodayDayCard selectedDateKey={dk} todayKey={dk} saving draft="记录上午试灯色温参数…" />,
        <TodayDayCard selectedDateKey="2026-10-12" todayKey={dk} showComposer={false} receipt={{ text: "已安静整理至个人 Wiki，可随时一键撤回", onUndo: () => undefined }} />,
        <TodayDayCard selectedDateKey={dk} todayKey={dk} existingNoteTitle="十月十八日 · 秋季独立摄影展场馆走查与布展细节随手记" entries={[{ id: "d1", text: "东侧展墙自然光在十点半最均匀，建议将主视觉画作安排于此并搭配 3200K 补光。" }]} />,
        <TodayCalendarView compact selectedDate={d} todayDate={d} mode="week" scheduleDates={new Set([dk])} selectedDayEvents={[{ id: "ev", timeLabel: "14:00", title: "场馆试灯", accountLabel: "本地日历" }]} onSelectDate={() => undefined} onChangeMode={() => undefined} />,
      ]);
    },
    buildCode: (p) => `import { TodayCalendarView, TodayDayCard } from "@silan/ui/workspace";\n\n<TodayCalendarView mode="${p.mode}" selectedDate={date} todayDate={today} onSelectDate={setDate} onChangeMode={setMode} />\n<TodayDayCard selectedDateKey={key} todayKey={todayKey} hasPersonalSpace={${p.hasPersonalSpace}} />`,
  }),

  defineStory({
    id: "governance-plan", name: "TrustCellCard, SharedConflictCard, PlanStepsView", titleZh: "信任单元、共享冲突合并与计划树",
    tier: "workspace", importPath: "@silan/ui/workspace", summary: "1–10 文件能力封套调高预警、409 双栏修订冲突无损合并，以及支持证伪与局部重规划的多步计划树。", keywords: ["trust", "envelope", "conflict", "plan", "assumption", "信任单元", "冲突", "计划"],
    initialProps: { cellState: "amortized" as TrustCellState, planStatus: "replanning" as PlanRunStatus, defaultShowDiff: false },
    controls: [sel("cellState", "信任单元状态", [["amortized", "生效中 amortized"], ["learning", "学习中 learning"], ["frozen_by_user", "已冻结 frozen"], ["revoked", "已撤销 revoked"]]), sel("planStatus", "计划运行态", [["running", "进行中 running"], ["replanning", "待重规划 replanning"], ["hysteresis_blocked", "防震荡门禁 hysteresis"], ["completed", "已完成 completed"]]), bool("defaultShowDiff", "冲突卡默认展开 Diff")],
    api: [api("cell / onSaveEnvelope", "TrustCellItem / fn", "required", "单次文件上限调高时自动浮现琥珀色安全提示"), api("card (SharedConflictCard)", "SharedConflictDraft", "required", "409 baseRevision 双栏对照与无损增量合并"), api("bundle (PlanStepsView)", "PlanBundleData | null", "null", "步骤状态、因果边与可证伪前提假设树")],
    renderPreview: (p, ctx) => <GovernancePlanDemo {...p} notify={ctx.notify} />,
    renderMatrix: () => {
      const c: TrustCellItem = { id: "c", actionClass: "note.write", targetScope: "个人空间", effectClass: "reversible", state: "amortized", consecutiveConfirmations: 3, requiredConfirmations: 3, envelope: { maxFilesPerAction: 2, maxOpsPerHour: 10 } };
      const b: PlanBundleData = { run: { id: "r", goal: "核对印刷打样", status: "running", replanCount: 0, maxReplans: 3 }, steps: [{ id: "s1", title: "读取纸样参数", status: "verified" }], assumptions: [{ id: "a1", statement: "周四前送达样张", status: "assumed" }] };
      return makeMatrix([
        <TrustCellCard cell={c} onSaveEnvelope={() => undefined} />,
        <TrustCellCard cell={{ ...c, state: "learning", consecutiveConfirmations: 2 }} />,
        <PlanStepsView bundle={b} />,
        <TrustCellCard cell={{ ...c, state: "revoked" }} />,
        <PlanStepsView bundle={null} loadingBundle />,
        <PlanStepsView bundle={{ ...b, run: { ...b.run, status: "hysteresis_blocked" } }} onReground={() => undefined} />,
        <SharedConflictCard card={{ noteId: "n", expectedRevision: 7, actualRevision: 8, localProposedMarkdown: "保留东侧低矮石材展台并新增双语无障碍语音导览牌。", remoteCurrentMarkdown: "调整东侧石材展台间距并补充媒体嘉宾签到区域。" }} onAdoptRemote={() => undefined} onMergeSubmit={() => undefined} />,
        <TrustCellCard cell={{ ...c, state: "frozen_by_user" }} onFreezeToggle={() => undefined} />,
      ]);
    },
    buildCode: (p) => `import { TrustCellCard, SharedConflictCard, PlanStepsView } from "@silan/ui/workspace";\n\n<TrustCellCard cell={{ ...cell, state: "${p.cellState}" }} onSaveEnvelope={saveEnvelope} />\n<PlanStepsView bundle={planBundle} onFalsifyAssumption={falsify} />`,
  }),

  defineStory({
    id: "settings-surfaces", name: "SettingsSection, SettingsRow, ConnectorCard", titleZh: "设置分组与连接器卡片",
    tier: "workspace", importPath: "@silan/ui/workspace", summary: "组合优先的深模块设置外壳：统一分组标题、状态点、连接器边界展开与危险区布局，杜绝弹窗样板膨胀。", keywords: ["settings", "connector", "mcp", "设置", "连接器", "设备"],
    initialProps: { statusTone: "green" as "green" | "amber" | "red" | "neutral", showDetails: true, dangerTone: false },
    controls: [
      sel("statusTone", "连接状态色", [["green", "已连接 green"], ["amber", "需重授权 amber"], ["red", "已停用 red"], ["neutral", "已暂停 neutral"]]),
      bool("showDetails", "展开工具边界详情"),
      bool("dangerTone", "危险区红字标题"),
    ],
    api: [
      api("SettingsSection", "title / action / tone / dividerTop", "divided=true", "设置分区外壳与发丝线列表容器"),
      api("SettingsRow", "title / description / statusDot / control", "children?", "通用设置项单行组合布局"),
      api("ConnectorCard", "title / statusLabel / statusTone / actions / details", "subtitleMono?", "邮箱、日历、MCP 与设备统一展示行"),
    ],
    renderPreview: (p, ctx) => (
      <div className="w-full max-w-2xl rounded-card border border-line bg-surface px-4 py-2">
        <SettingsSection
          title={p.dangerTone ? "彻底遗忘（不可恢复）" : "已连接服务与外观偏好"}
          tone={p.dangerTone ? "danger" : "default"}
          action={<Button size="xs" variant="secondary" onClick={() => ctx.notify("打开添加连接弹窗")}>添加</Button>}
        >
          <SettingsRow
            title="微提示音与快捷键"
            description="组合使用 Switch、SegmentedControl 与 Hotkey 原语"
            control={<div className="flex items-center gap-2"><Hotkey keys={["⌘", ","]} /><Switch checked onChange={() => ctx.notify("已切换微提示音")} label="微提示音" /></div>}
          />
          <ConnectorCard
            title="本地文档检索 MCP"
            statusLabel={p.statusTone === "green" ? "已连接" : p.statusTone === "amber" ? "需重新授权" : p.statusTone === "red" ? "已停用" : "已暂停"}
            statusTone={p.statusTone}
            badge={<Badge tone="neutral">MCP · 写入需确认</Badge>}
            subtitle="npx -y @modelcontextprotocol/server-filesystem ~/Docs"
            subtitleMono
            actions={<Button size="xs" variant="quiet" onClick={() => ctx.notify("已触发连接同步")}>同步</Button>}
            details={p.showDetails ? <div className="py-1 font-mono text-micro text-ink-2">read_file · list_directory（仅只读边界）</div> : undefined}
          />
        </SettingsSection>
      </div>
    ),
    renderMatrix: () => makeMatrix([
      <SettingsRow title="外观" description="纯白 / 曜石 / 跟随系统" control={<SegmentedControl options={["light", "dark"] as const} value="light" onChange={() => undefined} labels={{ light: "浅色", dark: "深色" }} />} />,
      <ConnectorCard title="工作邮箱" statusLabel="已连接" statusTone="green" subtitle="team@silan.local · 邮箱" actions={<Button size="xs" variant="quiet">同步</Button>} />,
      <SettingsRow title="全局检索" control={<Hotkey keys={["⌘", "K"]} />} />,
      <ConnectorCard title="离线执行节点" statusLabel="已停用" statusTone="neutral" subtitle="局域网节点 · 0 空间" actions={<Button size="xs" variant="quiet" disabled>吊销</Button>} />,
      <SettingsRow statusDot="accent" title="正在同步本机宿主…" description="等待实时通道握手" control={<Button size="xs" variant="secondary" disabled>同步中</Button>} />,
      <ConnectorCard title="日历账号" statusLabel="需重新授权" statusTone="amber" subtitle="OAuth 令牌已过期" actions={<Button size="xs" variant="secondary">重新授权</Button>} />,
      <SettingsSection title="彻底遗忘（不可恢复）" tone="danger" description="销毁隔离舱加密密钥并清除全部投影。"><SettingsRow title="独立摄影展归档空间与跨季度素材库" description="存在 1 项保全冻结" control={<Button size="xs" variant="secondary" disabled>保全锁定中</Button>} /></SettingsSection>,
      <ConnectorCard title="Silan 输入法" badge={<Badge tone="neutral">移动端</Badge>} subtitle="个人空间 · 刚刚活跃" actions={<Button size="xs" variant="quiet" className="text-red">撤销</Button>} />,
    ]),
    buildCode: (p) => `import { SettingsSection, SettingsRow, ConnectorCard } from "@silan/ui/workspace";\nimport { Badge, Button } from "@silan/ui/core";\n\n<SettingsSection title="已连接" tone="${p.dangerTone ? "danger" : "default"}">\n  <ConnectorCard title="本地文档检索 MCP" statusTone="${p.statusTone}" statusLabel="已连接" badge={<Badge>MCP</Badge>} />\n</SettingsSection>`,
  }),
];
