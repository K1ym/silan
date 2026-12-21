import { useEffect, useMemo, useState } from "react";
import {
  ApprovalCard, ChannelFailoverNotice, EmptyReplyNotice, FollowUpList, MarginNoteCard, StreamingMarkdown,
  type ApprovalItem, type FollowUpItem,
} from "@silan/ui/ai";
import { Empty } from "@silan/ui/brand";
import { Badge, Button, ElapsedTime, cn } from "@silan/ui/core";
import { Check, Lock, Plus, ShieldCheck, ShieldWarning, SilanUiIcon, Table, WarningCircle } from "@silan/ui/icons";
import {
  NoteBlockMenuView, NoteBubbleMenuView, NoteEdgeMarginsView, NoteSlashMenuView, SharedConflictCard,
  TodayCalendarView, TodayDayCard, canDeleteNoteBlock, filterNoteSlashItems, formatCalendarDateKey,
  type NoteBlockConvertTarget, type NoteBubbleActiveMarks, type NoteBubbleHeadingLevel, type NoteMarginItem,
  type NoteSlashMenuItem, type SharedConflictDraft, type TodayCalendarEvent, type TodayCalendarMode,
  type TodayDayEntry, type TodayDayReceipt, type TodayDaySpaceOption,
} from "@silan/ui/workspace";
import type { UxDirectorScenario } from "./UxDirectorBar";

export interface FlowJourneyProps {
  scenario: UxDirectorScenario;
  resetNonce: number;
  notify: (msg: string) => void;
  dark?: boolean;
  onToggleDark?: () => void;
}

/* ── Journey 1 · TodayMorningFlow（早晨打开 Today） ─────────────────────── */

const BASE_TODAY = new Date(2026, 4, 14);
const BASE_TODAY_KEY = formatCalendarDateKey(BASE_TODAY);

const RECOMMENDED_SPACES: readonly TodayDaySpaceOption[] = [
  { id: "sp-design", name: "产品设计室", monogram: "设", reason: "与秋季画册与视觉评审相关" },
  { id: "sp-review", name: "季度复盘", monogram: "复", reason: "沉淀访谈结论与下月重点" },
  { id: "sp-family", name: "家庭账本", monogram: "家", reason: "记录家庭日常支出与提醒" },
];

const EVENTS_BY_DATE: Readonly<Record<string, readonly TodayCalendarEvent[]>> = {
  "2026-05-13": [{ id: "ev-13-1", timeLabel: "10:00", title: "审阅新书封面装帧打样", accountLabel: "工作日程" }],
  "2026-05-14": [
    { id: "ev-14-1", timeLabel: "09:30", title: "与林夏核对秋季画册纸样与色卡", accountLabel: "产品设计室" },
    { id: "ev-14-2", timeLabel: "14:00", title: "季度复盘 · 整理三组用户访谈记录", accountLabel: "季度复盘" },
    { id: "ev-14-3", timeLabel: "17:30", title: "预约牙科复诊与取报告", accountLabel: "个人日历" },
  ],
  "2026-05-15": [{ id: "ev-15-1", timeLabel: "11:00", title: "确认印刷厂交期与物流地址", accountLabel: "产品设计室" }],
};

const initEntriesByDate = (): Record<string, TodayDayEntry[]> => ({
  "2026-05-12": [{ id: "en-12-1", text: "本周水电与物业账单已核对完成，下月起改用自动扣款。", spaceLabel: "家庭账本", createdAtLabel: "08:42" }],
  "2026-05-13": [{ id: "en-13-1", text: "封面纸张优先选用 140g 哑粉，避免强光下反光影响阅读。", spaceLabel: "产品设计室", createdAtLabel: "16:18" }],
  "2026-05-14": [{ id: "en-14-1", text: "上午先确认秋季画册色卡误差，再把用户访谈的三条共识写进季度复盘。", spaceLabel: "产品设计室", createdAtLabel: "08:25" }],
});

const initFollowUps = (): FollowUpItem[] => [
  { id: "fu-1", title: "将秋季画册纸样寄往印厂确认色差", direction: "mine", status: "open", spaceId: "sp-design", spaceName: "产品设计室", dueLabel: "今日 12:00", dueToday: true },
  { id: "fu-2", title: "整理季度复盘里的三项用户访谈结论", direction: "mine", status: "open", spaceId: "sp-review", spaceName: "季度复盘", dueLabel: "明日 18:00" },
  { id: "fu-3", title: "核对本月家庭水电与采购清单", direction: "mine", status: "done", spaceId: "sp-family", spaceName: "家庭账本", dueLabel: "昨日" },
  { id: "fu-4", title: "等待林夏回复画册目录排版意见", direction: "theirs", status: "open", spaceId: "sp-design", spaceName: "产品设计室", counterparty: "林夏", dueLabel: "今日 16:00", dueToday: true },
  { id: "fu-5", title: "等待物业确认下周社区检修时间窗", direction: "theirs", status: "open", spaceId: "sp-family", spaceName: "家庭账本", counterparty: "物业管家", dueLabel: "05-18" },
];

const initMorningApproval = (): ApprovalItem => ({
  id: "apr-today-agenda", statusLabel: "待确认", statusTone: "amber", actionable: true,
  title: "发送今日复盘议程邮件", subtitle: "外部邮件投递动作需要你的明确确认后才执行",
  target: "mailto:design-circle@example.com（2 位收件人）",
  outcomeDetail: "附带 14:00 季度复盘议程要点与三项访谈摘要，不附带私人随手记正文。",
});

const SLOW_BRIEF_CHUNKS = [
  "正在按优先级整理今日焦点：",
  "1）**09:30** 核对秋季画册色卡后可立即寄出确认样；",
  "2）**14:00** 季度复盘前仍有 2 项未关闭跟进；",
  "3）家庭账本已静默归档昨日记录，无需额外处理。",
];

export function TodayMorningFlow({ scenario, resetNonce, notify }: FlowJourneyProps) {
  const [selectedDate, setSelectedDate] = useState<Date>(BASE_TODAY);
  const [calendarMode, setCalendarMode] = useState<TodayCalendarMode>("month");
  const [hasPersonalSpace, setHasPersonalSpace] = useState(true);
  const [entriesByDate, setEntriesByDate] = useState<Record<string, TodayDayEntry[]>>(initEntriesByDate);
  const [mountedSpaceIds, setMountedSpaceIds] = useState<string[]>(["sp-design", "sp-review"]);
  const [draft, setDraft] = useState("");
  const [followUps, setFollowUps] = useState<FollowUpItem[]>(initFollowUps);
  const [showCompleted, setShowCompleted] = useState(false);
  const [wikiReceipt, setWikiReceipt] = useState<{ text: string; restore: () => void } | null>(null);
  const [approval, setApproval] = useState<ApprovalItem | null>(null);
  const [rateLimitActive, setRateLimitActive] = useState(false);
  const [briefChunkIdx, setBriefChunkIdx] = useState(SLOW_BRIEF_CHUNKS.length);
  const [briefStartedAt, setBriefStartedAt] = useState(() => Date.now());

  useEffect(() => {
    setSelectedDate(BASE_TODAY); setCalendarMode("month"); setDraft(""); setShowCompleted(false); setWikiReceipt(null);
    if (scenario === "empty") {
      setHasPersonalSpace(false); setEntriesByDate({}); setMountedSpaceIds([]); setFollowUps([]);
      setApproval(null); setRateLimitActive(false);
    } else {
      setHasPersonalSpace(true); setEntriesByDate(initEntriesByDate()); setMountedSpaceIds(["sp-design", "sp-review"]);
      setFollowUps(initFollowUps()); setApproval(scenario === "approval_pending" ? initMorningApproval() : null);
      setRateLimitActive(scenario === "rate_limit_429");
    }
    if (scenario === "slow_stream") { setBriefChunkIdx(1); setBriefStartedAt(Date.now()); }
    else setBriefChunkIdx(SLOW_BRIEF_CHUNKS.length);
  }, [scenario, resetNonce]);

  useEffect(() => {
    if (scenario !== "slow_stream" || briefChunkIdx >= SLOW_BRIEF_CHUNKS.length) return;
    const id = globalThis.setTimeout(() => setBriefChunkIdx((c) => Math.min(SLOW_BRIEF_CHUNKS.length, c + 1)), 1500);
    return () => globalThis.clearTimeout(id);
  }, [scenario, briefChunkIdx]);

  const selectedKey = formatCalendarDateKey(selectedDate);
  const isEmptyMode = scenario === "empty" && !hasPersonalSpace;
  const noteDates = useMemo(() => new Set(Object.entries(entriesByDate).filter(([, list]) => list.length > 0).map(([k]) => k)), [entriesByDate]);
  const scheduleDates = useMemo(() => (isEmptyMode ? new Set<string>() : new Set(Object.keys(EVENTS_BY_DATE))), [isEmptyMode]);
  const followupDates = useMemo(() => (followUps.some((f) => f.status === "open") ? new Set([BASE_TODAY_KEY, "2026-05-15"]) : new Set<string>()), [followUps]);

  const selectedEvents = isEmptyMode ? [] : (EVENTS_BY_DATE[selectedKey] ?? []);
  const selectedEntries = entriesByDate[selectedKey] ?? [];
  const mountedSpaces = RECOMMENDED_SPACES.filter((s) => mountedSpaceIds.includes(s.id));
  const mountedNames = mountedSpaces.map((s) => s.name).join("、");

  const handleSubmitNote = (text: string) => {
    const prevSnapshot = entriesByDate;
    const nowLabel = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
    const entry: TodayDayEntry = { id: `en-${Date.now()}`, text, spaceLabel: mountedNames || "个人随手记", createdAtLabel: nowLabel };
    setEntriesByDate((cur) => ({ ...cur, [selectedKey]: [entry, ...(cur[selectedKey] ?? [])] }));
    setDraft("");
    setWikiReceipt({
      text: `个人 Wiki 已静默索引「${selectedKey}」新记录${mountedNames ? ` · 挂载 ${mountedNames}` : ""}`,
      restore: () => { setEntriesByDate(prevSnapshot); setWikiReceipt(null); notify("已撤销刚才写入的今日随手记与 Wiki 索引"); },
    });
    notify("随手记已写入并同步个人 Wiki 回执");
  };

  const handleToggleMountSpace = (spaceId: string) => {
    const prevIds = [...mountedSpaceIds];
    const target = RECOMMENDED_SPACES.find((s) => s.id === spaceId);
    if (!target) return;
    const exists = prevIds.includes(spaceId);
    const nextIds = exists ? prevIds.filter((id) => id !== spaceId) : [...prevIds, spaceId];
    setMountedSpaceIds(nextIds);
    const nextNames = RECOMMENDED_SPACES.filter((s) => nextIds.includes(s.id)).map((s) => s.name);
    setWikiReceipt({
      text: exists ? `个人 Wiki 已解除「${target.name}」挂载（当前 ${nextNames.length} 个空间）` : `个人 Wiki 已挂载「${target.name}」上下文（${nextNames.join("、")}）`,
      restore: () => { setMountedSpaceIds(prevIds); setWikiReceipt(null); notify(`已撤销对「${target.name}」的挂载变更`); },
    });
  };

  const receiptProp: TodayDayReceipt | null = wikiReceipt ? { text: wikiReceipt.text, onUndo: wikiReceipt.restore, undoLabel: "撤销" } : null;

  return (
    <div className="flex flex-col gap-5" data-journey="today-morning">
      {approval && (
        <ApprovalCard
          item={approval}
          spaceName="季度复盘"
          onAuthorize={() => { setApproval({ ...approval, statusLabel: "已批准执行", statusTone: "green", actionable: false, inProgress: true }); notify("已确认发送今日复盘议程邮件，等待投递回执"); }}
          onSnooze={() => { setApproval(null); notify("已暂缓该确认项，稍后可在 Today 顶部继续处理"); }}
          onCancel={() => { setApproval({ ...approval, statusLabel: "已取消", statusTone: "neutral", actionable: false }); notify("已取消发送议程邮件，未产生任何外部发送"); }}
        />
      )}

      {rateLimitActive && (
        <div className="flex flex-col gap-2">
          <ChannelFailoverNotice variant="inline" item={{ id: "today-429", fromLabel: "主通道 Claude", toLabel: "备用通道 GPT-4.1", reasonCopy: "rate_limited" }} onDismiss={() => setRateLimitActive(false)} />
          <EmptyReplyNotice stopReason="error" message="晨间日历摘要同步触发 429 频率限制" retryLabel="立即重试同步" onRetry={() => { setRateLimitActive(false); notify("已切换备用通道并完成 Today 日程重拉取"); }} />
        </div>
      )}

      {scenario === "slow_stream" && (
        <div className="rounded-card border border-line bg-canvas px-4 py-3">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-meta font-medium text-ink-2">
              <SilanUiIcon name="memory" size={13.5} active /><span>晨间要点整理（慢网分段流式）</span>
            </span>
            <ElapsedTime running={briefChunkIdx < SLOW_BRIEF_CHUNKS.length} startedAtMs={briefStartedAt} prefix="流式同步" />
          </div>
          <StreamingMarkdown content={SLOW_BRIEF_CHUNKS.slice(0, briefChunkIdx).join("\n\n")} isStreaming={briefChunkIdx < SLOW_BRIEF_CHUNKS.length} />
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="rounded-drawer border border-line-soft bg-surface p-4 lg:col-span-5">
          <TodayCalendarView
            selectedDate={selectedDate} todayDate={BASE_TODAY} mode={calendarMode}
            noteDates={noteDates} followupDates={followupDates} scheduleDates={scheduleDates}
            caldavConnectedCount={isEmptyMode ? 0 : 1} selectedDayEvents={selectedEvents}
            onSelectDate={(d) => { setSelectedDate(d); notify(`已切换至 ${formatCalendarDateKey(d)} 日视图`); }}
            onChangeMode={setCalendarMode}
            onLogEventToNote={(ev) => { if (!hasPersonalSpace) setHasPersonalSpace(true); handleSubmitNote(`[日程 ${ev.timeLabel}] ${ev.title}（${ev.accountLabel}）`); }}
            idPrefix="studio-today-cal"
          />
        </div>

        <div className="flex flex-col gap-4 rounded-drawer border border-line-soft bg-surface p-4 lg:col-span-7">
          <TodayDayCard
            selectedDateKey={selectedKey} todayKey={BASE_TODAY_KEY} targetSpace={mountedSpaces[0] ?? null}
            hasPersonalSpace={hasPersonalSpace} entries={selectedEntries} draft={draft} onDraftChange={setDraft}
            saveOnBlur={false} onSubmitDraft={handleSubmitNote} receipt={receiptProp}
            onOpenSpace={(id) => notify(`已定位至空间「${RECOMMENDED_SPACES.find((s) => s.id === id)?.name ?? id}」`)}
            onCreateSpace={() => { setHasPersonalSpace(true); setMountedSpaceIds(["sp-design"]); setFollowUps(initFollowUps()); notify("已为你建立个人空间并启用今日随手记"); }}
          />

          {hasPersonalSpace && (
            <div className="rounded-row border border-line-soft bg-canvas px-3 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-micro font-medium text-ink-3">挂载空间推荐（多选关联个人 Wiki 上下文）</span>
                <span className="font-mono font-normal text-micro text-ink-4 tabular-nums">已挂载 {mountedSpaceIds.length}/{RECOMMENDED_SPACES.length}</span>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label="挂载空间多选">
                {RECOMMENDED_SPACES.map((sp) => {
                  const selected = mountedSpaceIds.includes(sp.id);
                  return (
                    <button
                      key={sp.id} type="button" aria-pressed={selected} title={sp.reason} onClick={() => handleToggleMountSpace(sp.id)}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-micro transition-colors",
                        selected ? "border-line-accent bg-accent-tint font-medium text-accent-ink" : "border-line bg-surface text-ink-2 hover:bg-hover hover:text-ink",
                      )}
                    >
                      <span className={cn("flex size-3.5 items-center justify-center rounded-full", selected ? "bg-accent text-surface" : "bg-inset text-ink-4")}>
                        {selected ? <Check size={9} weight="bold" /> : <Plus size={9} />}
                      </span>
                      <span>{sp.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="rounded-drawer border border-line-soft bg-surface p-4">
        {followUps.length === 0 ? (
          <Empty
            kind="welcome" compact title="此刻没有待跟进事项"
            description="当你在随手记或对话里约定行动项时，会按「我来跟进 / 对方跟进」自动归类于此。"
            action={
              <Button variant="secondary" size="xs" onClick={() => { setHasPersonalSpace(true); setFollowUps(initFollowUps()); setEntriesByDate(initEntriesByDate()); setMountedSpaceIds(["sp-design", "sp-review"]); notify("已载入晨间示例跟进清单与随手记"); }}>
                载入晨间示例数据
              </Button>
            }
          />
        ) : (
          <FollowUpList
            items={followUps} layout="split" showCompleted={showCompleted}
            onToggleShowCompleted={() => setShowCompleted((v) => !v)}
            onToggleComplete={(item) => { setFollowUps((l) => l.map((x) => (x.id === item.id ? { ...x, status: "done" } : x))); notify(`已勾销跟进项「${item.title}」`); }}
            onSnooze={(item) => { setFollowUps((l) => l.map((x) => (x.id === item.id ? { ...x, status: "snoozed" } : x))); notify(`已暂缓「${item.title}」至明日晨间`); }}
            onReopen={(item) => { setFollowUps((l) => l.map((x) => (x.id === item.id ? { ...x, status: "open" } : x))); notify(`已恢复跟进项「${item.title}」`); }}
            onOpenSpace={(spaceId) => notify(`已切换查看「${RECOMMENDED_SPACES.find((s) => s.id === spaceId)?.name ?? spaceId}」的关联跟进`)}
          />
        )}
      </div>
    </div>
  );
}

/* ── Journey 3 · DynamicNoteCoeditFlow（动态笔记共编与冲突） ────────────── */

type NoteBlockKind = "h1" | "h2" | "h3" | "paragraph" | "taskList" | "blockquote" | "codeBlock" | "table";
type NoteDocBlock = {
  id: string; kind: NoteBlockKind; text: string; author: "human" | "assistant";
  marks: NoteBubbleActiveMarks; linkHref?: string; checked?: boolean; table?: { headers: string[]; rows: string[][] };
};

const initDocBlocks = (): NoteDocBlock[] => [
  { id: "blk-1", kind: "h2", text: "秋季画册纸样与预算共编纪要", author: "human", marks: { h2: true } },
  { id: "blk-2", kind: "paragraph", text: "内页纸张确定优先采用 140g 哑粉纸，保留自然手写批注留白区；封面工艺需在周五前敲定烫蓝参数。", author: "human", marks: { paragraph: true } },
  { id: "blk-3", kind: "table", text: "印厂报价与交期对比表", author: "assistant", marks: {}, table: { headers: ["承印方", "纸张规格", "预计交期"], rows: [["青禾印务", "140g 哑粉 + 锁线", "7 个工作日"], ["云麓装帧", "150g 艺术纸 + 裸脊", "9 个工作日"]] } },
  { id: "blk-4", kind: "taskList", text: "核对首印 800 册的含税运费报价与抽检留样标准", author: "assistant", marks: { paragraph: true }, checked: false },
];

const initMargins = (): NoteMarginItem[] => [
  {
    id: "mn-1", blockId: "blk-2", blockIndex: 1, authorLabel: "Silan 边注", summary: "补充防潮覆膜与色差抽检条款",
    detail: "历史印刷复盘曾出现梅雨季轻微翘边，建议补入 1 条验收说明。", evidenceQuote: "2025 秋季画册复盘笔记 · 第 3 节",
    suggestion: "验收补充：首批大货交付前提供 3 本同批次色卡打样，60% 湿度静置 24 小时无翘边。", status: "pending", dismissCount: 0,
  },
  {
    id: "mn-2", blockId: "blk-3", blockIndex: 2, authorLabel: "Silan 边注", summary: "对比表中建议增加「加印起订量」列",
    detail: "便于后续二次加印时直接核算小批量补印成本。",
    suggestion: "加印起订量参考：青禾印务 200 册起订；云麓装帧 300 册起订。", status: "pending", dismissCount: 0,
  },
];

const SAMPLE_CONFLICT: SharedConflictDraft = {
  noteId: "note-autumn-catalog", spaceId: "sp-design", expectedRevision: 12, actualRevision: 13,
  localProposedMarkdown: "内页纸张确定优先采用 140g 哑粉纸，保留自然手写批注留白区；封面工艺需在周五前敲定烫蓝参数，并增加首批 3 本色卡抽检。",
  remoteCurrentMarkdown: "内页纸张确定采用 140g 哑粉纸（林夏已确认纸样编号 #A14），封面烫蓝模板已上传至共享附件目录。",
};

export function DynamicNoteCoeditFlow({ scenario, resetNonce, notify }: FlowJourneyProps) {
  const [blocks, setBlocks] = useState<NoteDocBlock[]>(initDocBlocks);
  const [activeBlockId, setActiveBlockId] = useState<string>("blk-2");
  const [margins, setMargins] = useState<NoteMarginItem[]>(initMargins);
  const [activeAnchorId, setActiveAnchorId] = useState<string | null>(null);
  const [slashOpen, setSlashOpen] = useState(false);
  const [slashInput, setSlashInput] = useState("");
  const [slashIndex, setSlashIndex] = useState(0);
  const [conflict, setConflict] = useState<SharedConflictDraft | null>(null);
  const [rateLimitActive, setRateLimitActive] = useState(false);
  const [slowMarginStartedAt, setSlowMarginStartedAt] = useState(() => Date.now());
  const [slowMarginReady, setSlowMarginReady] = useState(true);

  useEffect(() => {
    setSlashOpen(false); setSlashInput(""); setSlashIndex(0); setActiveAnchorId(null);
    if (scenario === "empty") {
      setBlocks([]); setActiveBlockId(""); setMargins([]); setConflict(null); setRateLimitActive(false); setSlowMarginReady(true);
    } else {
      setBlocks(initDocBlocks()); setActiveBlockId("blk-2"); setMargins(initMargins());
      setConflict(scenario === "approval_pending" ? SAMPLE_CONFLICT : null);
      setRateLimitActive(scenario === "rate_limit_429");
      setSlowMarginReady(scenario !== "slow_stream");
      if (scenario === "slow_stream") setSlowMarginStartedAt(Date.now());
    }
  }, [scenario, resetNonce]);

  useEffect(() => {
    if (scenario !== "slow_stream" || slowMarginReady) return;
    const id = globalThis.setTimeout(() => setSlowMarginReady(true), 2400);
    return () => globalThis.clearTimeout(id);
  }, [scenario, slowMarginReady]);

  const activeBlock = blocks.find((b) => b.id === activeBlockId) ?? blocks[0] ?? null;
  const slashItems = useMemo(() => filterNoteSlashItems(slashInput.startsWith("/") ? slashInput.slice(1) : slashInput), [slashInput]);
  const updateBlock = (id: string, fn: (b: NoteDocBlock) => NoteDocBlock) => setBlocks((cur) => cur.map((b) => (b.id === id ? fn(b) : b)));

  const handleConvertBlock = (id: string, target: NoteBlockConvertTarget) => {
    const hm: Partial<Record<NoteBlockConvertTarget, NoteBubbleActiveMarks>> = { paragraph: { paragraph: true }, h1: { h1: true }, h2: { h2: true }, h3: { h3: true } };
    updateBlock(id, (b) => ({ ...b, kind: target, marks: { ...b.marks, paragraph: false, h1: false, h2: false, h3: false, ...(hm[target] ?? {}) } }));
    notify(`已转换区块样式为 ${target}`);
  };

  const handleInsertSlashItem = (item: NoteSlashMenuItem) => {
    const id = `blk-${Date.now()}`;
    const kindMap: Record<string, NoteBlockKind> = { heading1: "h1", heading: "h2", heading3: "h3", task: "taskList", quote: "blockquote", code: "codeBlock", table: "table" };
    const kind: NoteBlockKind = kindMap[item.id] ?? "paragraph";
    const nextBlock: NoteDocBlock = kind === "table"
      ? { id, kind, text: "新建结构化对比表", author: "human", marks: {}, table: { headers: ["维度", "方案 A", "方案 B"], rows: [["周期", "3 天", "5 天"], ["备注", "可直接编辑", "待确认"]] } }
      : { id, kind, author: "human", text: item.id === "divider" ? "────────── 分节线 ──────────" : `新插入的「${item.label}」内容，点击可直接体验浮栏格式与区块菜单。`, marks: kind === "h1" ? { h1: true } : kind === "h2" ? { h2: true } : kind === "h3" ? { h3: true } : { paragraph: true } };
    setBlocks((cur) => [...cur, nextBlock]); setActiveBlockId(id); setSlashOpen(false); setSlashInput("");
    notify(`已通过 / 菜单插入「${item.label}」区块`);
  };

  const handleAcceptMargin = (item: NoteMarginItem) => {
    setMargins((cur) => cur.map((m) => (m.id === item.id ? { ...m, status: "accepted" } : m)));
    const newId = `blk-mn-${Date.now()}`;
    setBlocks((cur) => [...cur, { id: newId, kind: "paragraph", text: item.suggestion ?? item.summary, author: "assistant", marks: { paragraph: true } }]);
    setActiveBlockId(newId);
    notify(`已接受边注「${item.summary}」并追加写入文档`);
  };

  const handleDismissMargin = (item: NoteMarginItem) => {
    const nextCount = (item.dismissCount ?? 0) + 1;
    const archived = nextCount >= 2;
    setMargins((cur) => cur.map((m) => (m.id === item.id ? { ...m, dismissCount: nextCount, status: archived ? "dismissed" : "pending" } : m)));
    notify(archived ? `已连续忽略 2 次，「${item.summary}」已静默归档` : `已忽略 1 次，再次忽略将自动归档「${item.summary}」`);
  };

  const mutateActiveTable = (op: "addRow" | "delRow" | "addCol" | "delCol" | "delTable") => {
    if (!activeBlock || activeBlock.kind !== "table" || !activeBlock.table) return;
    if (op === "delTable") { setBlocks((cur) => cur.filter((b) => b.id !== activeBlock.id)); notify("已删除结构化表格区块"); return; }
    updateBlock(activeBlock.id, (b) => {
      if (!b.table) return b;
      const { headers, rows } = b.table;
      if (op === "addRow") return { ...b, table: { headers, rows: [...rows, headers.map((_, i) => (i === 0 ? `新增行 ${rows.length + 1}` : "待补充"))] } };
      if (op === "delRow" && rows.length > 1) return { ...b, table: { headers, rows: rows.slice(0, -1) } };
      if (op === "addCol") return { ...b, table: { headers: [...headers, `新列 ${headers.length + 1}`], rows: rows.map((r) => [...r, "—"]) } };
      if (op === "delCol" && headers.length > 2) return { ...b, table: { headers: headers.slice(0, -1), rows: rows.map((r) => r.slice(0, -1)) } };
      return b;
    });
  };

  const toggleHeading = (level: NoteBubbleHeadingLevel) => {
    if (!activeBlock || activeBlock.kind === "table") return;
    const key = `h${level}` as "h1" | "h2" | "h3";
    handleConvertBlock(activeBlock.id, activeBlock.kind === key ? "paragraph" : key);
  };

  const toggleMark = (mark: "bold" | "italic" | "strike" | "code") => {
    if (!activeBlock) return;
    updateBlock(activeBlock.id, (b) => ({ ...b, marks: { ...b.marks, [mark]: !b.marks[mark] } }));
  };

  return (
    <div className="flex flex-col gap-4" data-journey="dynamic-note-coedit">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-line-soft bg-canvas px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="accent" pill>共享空间 · 产品设计室</Badge>
          <span className="inline-flex items-center gap-1 text-micro text-ink-3">
            <Lock size={11.5} className="text-accent-ink" /><span>人工撰写块受保护，不可被自动覆写</span>
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="secondary" size="xs"
            onClick={() => {
              setMargins((cur) => [{ id: `mn-protect-${Date.now()}`, blockId: "blk-2", blockIndex: 1, authorLabel: "保护拦截 · 转为边注", summary: "已拦截自动覆写人工块，改以边注提议", detail: "第 2 段为人工撰写块，受著作边界保护不可自动改写，修改建议已转存为纸边边注。", suggestion: "建议补充：封面烫蓝参数确认后，同步锁定色卡编号至承印单。", status: "pending", dismissCount: 0 }, ...cur]);
              setActiveAnchorId("blk-2"); notify("人工撰写块受保护：已拒绝自动覆写并转为纸边边注");
            }}
          >
            <ShieldCheck size={12} /><span>测试人工块保护</span>
          </Button>
          <Button variant={conflict ? "primary" : "secondary"} size="xs" onClick={() => setConflict((cur) => (cur ? null : SAMPLE_CONFLICT))}>
            <WarningCircle size={12} /><span>{conflict ? "收起 409 冲突" : "模拟 409 冲突"}</span>
          </Button>
        </div>
      </div>

      {rateLimitActive && (
        <div className="flex flex-col gap-2">
          <ChannelFailoverNotice variant="inline" item={{ id: "note-429", fromLabel: "边注生成通道", toLabel: "本地队列重试", reasonCopy: "rate_limited" }} onDismiss={() => setRateLimitActive(false)} />
          <EmptyReplyNotice stopReason="error" message="共编边注建议因 429 频率受限暂未返回，本地文档未受影响" retryLabel="重新生成边注" onRetry={() => { setRateLimitActive(false); notify("边注协作通道已恢复，本地段落完整无损"); }} />
        </div>
      )}

      {blocks.length === 0 ? (
        <div className="rounded-drawer border border-line-soft bg-surface p-6">
          <Empty
            kind="welcome" title="空白动态笔记" description="输入 / 插入标题、清单或结构化对比表格；你写下的段落默认受到著作保护。"
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <Button variant="primary" size="sm" onClick={() => { setBlocks(initDocBlocks()); setMargins(initMargins()); setActiveBlockId("blk-2"); notify("已载入示例共编文档与纸边边注"); }}>载入共编示例文档</Button>
                <Button variant="secondary" size="sm" onClick={() => setSlashOpen((v) => !v)}>打开 / 插入菜单</Button>
              </div>
            }
          />
          {slashOpen && <div className="mt-3 flex justify-center"><NoteSlashMenuView inline items={slashItems} selectedIndex={slashIndex} onHighlight={setSlashIndex} onSelect={handleInsertSlashItem} /></div>}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="flex flex-col gap-3 rounded-drawer border border-line-soft bg-surface p-4 lg:col-span-8">
            {activeBlock && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft pb-3">
                <NoteBubbleMenuView
                  hasSelection={activeBlock.kind !== "table"} inTable={activeBlock.kind === "table"}
                  activeMarks={activeBlock.marks} currentLinkHref={activeBlock.linkHref ?? ""}
                  onSetParagraph={() => handleConvertBlock(activeBlock.id, "paragraph")} onToggleHeading={toggleHeading}
                  onToggleBold={() => toggleMark("bold")} onToggleItalic={() => toggleMark("italic")}
                  onToggleStrike={() => toggleMark("strike")} onToggleCode={() => toggleMark("code")}
                  onApplyLink={(href) => { updateBlock(activeBlock.id, (b) => ({ ...b, linkHref: href, marks: { ...b.marks, link: true } })); notify(`已绑定链接 ${href}`); }}
                  onUnsetLink={() => { updateBlock(activeBlock.id, (b) => ({ ...b, linkHref: undefined, marks: { ...b.marks, link: false } })); notify("已移除链接"); }}
                  onAddRow={() => mutateActiveTable("addRow")} onDeleteRow={() => mutateActiveTable("delRow")}
                  onAddColumn={() => mutateActiveTable("addCol")} onDeleteColumn={() => mutateActiveTable("delCol")}
                  onDeleteTable={() => mutateActiveTable("delTable")}
                />
                <span className="text-micro text-ink-4">点击下方任意段落或表格切换选区</span>
              </div>
            )}

            {margins.length > 0 && (
              <NoteEdgeMarginsView
                items={margins} activeAnchorId={activeAnchorId} onHoverAnchor={setActiveAnchorId}
                onLocateAnchor={(anchorId) => { setActiveAnchorId(anchorId); setActiveBlockId(anchorId); }}
                onAccept={handleAcceptMargin} onDismiss={handleDismissMargin} className="flex flex-wrap items-center gap-1.5"
              />
            )}

            <div className="flex flex-col gap-2">
              {blocks.map((block) => {
                const isSelected = activeBlock?.id === block.id;
                const isHuman = block.author === "human";
                const deleteAllowed = canDeleteNoteBlock({ docChildCount: blocks.length, editable: !isHuman });
                return (
                  <div
                    key={block.id} onClick={() => setActiveBlockId(block.id)}
                    className={cn(
                      "group relative flex cursor-pointer items-start gap-2 rounded-row border px-2.5 py-2 transition-colors",
                      isSelected ? "border-line-accent bg-accent-tint/40" : activeAnchorId === block.id ? "border-line-amber bg-amber-tint/40" : "border-transparent hover:border-line-soft hover:bg-canvas",
                    )}
                  >
                    <div className="mt-0.5 shrink-0 text-ink-4" onClick={(e) => e.stopPropagation()}>
                      <NoteBlockMenuView
                        canConvert={block.kind !== "table"} deleteAllowed={deleteAllowed}
                        deleteReason={isHuman ? "人工撰写块受保护，不可删除" : ""}
                        onConvert={(target) => handleConvertBlock(block.id, target)}
                        onInsertBelow={() => {
                          const newId = `blk-${Date.now()}`;
                          const idx = blocks.findIndex((x) => x.id === block.id);
                          const inserted: NoteDocBlock = { id: newId, kind: "paragraph", text: "在下方新插入的段落（点击即可调整格式或转换类型）。", author: "human", marks: { paragraph: true } };
                          setBlocks((cur) => [...cur.slice(0, idx + 1), inserted, ...cur.slice(idx + 1)]);
                          setActiveBlockId(newId);
                        }}
                        onCopyText={() => notify("已复制当前区块文本（演示）")}
                        onDelete={() => { setBlocks((cur) => cur.filter((x) => x.id !== block.id)); notify("已移除该协作者建议区块"); }}
                      />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="mb-1 flex flex-wrap items-center gap-1.5">
                        {isHuman ? (
                          <span className="inline-flex items-center gap-1 rounded-badge bg-inset px-1.5 py-0.5 text-micro text-ink-3"><Lock size={10} /><span>人工撰写 · 受保护</span></span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-badge bg-accent-tint px-1.5 py-0.5 text-micro text-accent-ink">协作者共编块</span>
                        )}
                        {block.linkHref && <span className="font-mono font-normal text-micro text-accent-ink underline">{block.linkHref}</span>}
                      </div>

                      {block.kind === "table" && block.table ? (
                        <div className="overflow-x-auto rounded-control border border-line bg-page">
                          <div className="flex items-center justify-between border-b border-line-soft bg-canvas px-2.5 py-1.5 text-micro text-ink-3">
                            <span className="inline-flex items-center gap-1"><Table size={12} /><span>{block.text}（选中即可用上方浮栏增删行列）</span></span>
                            <span className="font-mono font-normal tabular-nums">{block.table.rows.length}×{block.table.headers.length}</span>
                          </div>
                          <table className="w-full border-collapse text-left text-meta">
                            <thead><tr className="border-b border-line-soft bg-inset/60 text-ink-3">{block.table.headers.map((h, i) => <th key={i} className="px-2.5 py-1.5 font-medium">{h}</th>)}</tr></thead>
                            <tbody className="divide-y divide-line-soft text-ink">
                              {block.table.rows.map((row, rIdx) => <tr key={rIdx}>{row.map((cell, cIdx) => <td key={cIdx} className="px-2.5 py-1.5">{cell}</td>)}</tr>)}
                            </tbody>
                          </table>
                        </div>
                      ) : block.kind === "taskList" ? (
                        <label className="flex items-start gap-2 text-ui text-ink" onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" checked={Boolean(block.checked)} onChange={() => updateBlock(block.id, (b) => ({ ...b, checked: !b.checked }))} className="mt-1 size-3.5 accent-accent" />
                          <span className={cn(block.checked && "text-ink-4 line-through")}>{block.text}</span>
                        </label>
                      ) : (
                        <div
                          className={cn(
                            "leading-prose text-ink",
                            block.kind === "h1" && "font-display text-title font-heading",
                            block.kind === "h2" && "font-display text-subhead font-heading",
                            block.kind === "h3" && "text-base font-medium",
                            block.kind === "blockquote" && "border-l-2 border-line-accent pl-3 text-ink-2",
                            block.kind === "codeBlock" && "rounded-control bg-inset px-2.5 py-1.5 font-mono font-normal text-meta",
                            block.kind === "paragraph" && "text-read",
                            block.marks.bold && block.kind !== "codeBlock" && !block.marks.code && "font-semibold",
                            block.marks.italic && "italic",
                            block.marks.strike && "line-through text-ink-3",
                            block.marks.code && "rounded-badge bg-inset px-1.5 py-0.5 font-mono font-normal text-meta",
                          )}
                        >
                          {block.text}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-1 border-t border-line-soft pt-3">
              <div className="flex flex-wrap items-center gap-2">
                <Button variant={slashOpen ? "primary" : "secondary"} size="xs" onClick={() => setSlashOpen((v) => !v)}>
                  <Plus size={12} /><span>{slashOpen ? "收起 / 菜单" : "输入 / 插入区块"}</span>
                </Button>
                <input
                  type="text" value={slashInput} aria-label="输入斜杠命令筛选区块" placeholder="试试输入 /表格、/待办 或 /引用 …"
                  onChange={(e) => { setSlashInput(e.target.value); setSlashIndex(0); if (e.target.value.startsWith("/")) setSlashOpen(true); }}
                  onFocus={() => { if (slashInput.startsWith("/")) setSlashOpen(true); }}
                  className="h-7 min-w-44 flex-1 rounded-control border border-line bg-field px-2.5 text-meta text-ink outline-none placeholder:text-ink-4 focus:border-line-accent"
                />
              </div>
              {slashOpen && (
                <div className="mt-2">
                  <NoteSlashMenuView inline items={slashItems} selectedIndex={Math.min(slashIndex, Math.max(0, slashItems.length - 1))} onHighlight={setSlashIndex} onSelect={handleInsertSlashItem} />
                </div>
              )}
            </div>

            {conflict && (
              <SharedConflictCard
                card={conflict} targetBlockId="blk-2"
                onAdoptRemote={() => { updateBlock("blk-2", (b) => ({ ...b, text: conflict.remoteCurrentMarkdown })); setConflict(null); notify("已采用远端 v13 修订并清除冲突卡"); }}
                onKeepLocal={() => { updateBlock("blk-2", (b) => ({ ...b, text: conflict.localProposedMarkdown })); setConflict(null); notify("已保留你的本地草稿并以 v14 提交"); }}
                onSaveAsCopy={() => { setBlocks((cur) => [...cur, { id: `blk-copy-${Date.now()}`, kind: "blockquote", text: `本地另存副本：${conflict.localProposedMarkdown}`, author: "human", marks: { paragraph: true } }]); setConflict(null); notify("已将本地草稿另存为独立对照段落"); }}
                onMergeSubmit={(merged) => { updateBlock("blk-2", (b) => ({ ...b, text: merged.trim() })); setConflict(null); notify("已合并两方改动并基于 v13 重提成功"); }}
              />
            )}
          </div>

          <div className="flex flex-col gap-3 rounded-drawer border border-line-soft bg-canvas p-3.5 lg:col-span-4">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-meta font-medium text-ink">
                <SilanUiIcon name="margin-note" size={13.5} active /><span>纸边边注（忽略 2 次自动归档）</span>
              </span>
              {scenario === "slow_stream" && !slowMarginReady && <ElapsedTime running startedAtMs={slowMarginStartedAt} />}
            </div>
            {scenario === "slow_stream" && !slowMarginReady && (
              <div className="rounded-row border border-line-soft bg-surface px-3 py-2 text-meta text-ink-3">正在慢网分析段落依据与历史复盘记录…</div>
            )}
            {margins.map((mn) => (
              <MarginNoteCard
                key={mn.id} id={mn.id} title={mn.summary} status={mn.status} authorLabel={mn.authorLabel}
                body={mn.suggestion ?? mn.detail ?? mn.summary} evidenceQuote={mn.evidenceQuote}
                anchorLabel={typeof mn.blockIndex === "number" ? `第 ${mn.blockIndex + 1} 段` : "定位段落"}
                dismissCount={mn.dismissCount ?? 0} acceptLabel="接受并写入" dismissLabel="忽略" compact
                onLocateAnchor={() => { if (mn.blockId) { setActiveAnchorId(mn.blockId); setActiveBlockId(mn.blockId); } }}
                onAccept={() => handleAcceptMargin(mn)} onDismiss={() => handleDismissMargin(mn)}
                onRestore={() => { setMargins((cur) => cur.map((m) => (m.id === mn.id ? { ...m, status: "pending", dismissCount: 0 } : m))); notify("已恢复边注至待审阅状态"); }}
              />
            ))}
            <div className="mt-auto rounded-row border border-line-soft bg-surface px-3 py-2 text-micro text-ink-3">
              <div className="flex items-center gap-1.5 font-medium text-ink-2"><ShieldWarning size={12.5} className="text-amber" /><span>共编安全契约</span></div>
              <p className="mt-1 leading-relaxed">协作者只可提出纸边边注或向空块追加；人工撰写段落默认受保护，并发修订通过 409 冲突卡洁净合并。</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
