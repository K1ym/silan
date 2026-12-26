import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Checkbox, Icon, Input, Textarea } from "@silan/ui";
import {
  CollectionView,
  type CollectionGroupDef,
  type CollectionItem,
} from "@silan/ui/components";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import { createW3aClient, type SilanW3aClient } from "../../transport/w3a-client.ts";
import { createW3bClient, type SilanW3bClient, type W3bShredded410Handler } from "../../transport/w3b-client.ts";
import { createW5W6Client, type SilanW5W6Client } from "../../transport/w5w6-client.ts";
import type {
  DailyCalendarDaySummary,
  DailyDateKey,
  DailyMonthKey,
  DailySnapshot,
  LedgerCommitment,
  SurfacingCommitmentItemView,
} from "../../transport/w3a-types.ts";
import type {
  ConnectionMode,
  FeedReceiptItem,
  TaskCommitmentItem,
  WorkbenchNoteItem,
  WorkbenchSpaceItem,
} from "../../workbench/types.ts";
import { TodayPinnedWidgetsSection } from "../personal-software/TodayPinnedWidgetsSection.tsx";
import { TodayCalendarBar } from "./TodayCalendarBar.tsx";
import { TodaySmartStrip } from "./TodaySmartStrip.tsx";
import {
  createDemoTodayCalendar,
  createDemoTodaySnapshot,
  formatDateHeading,
  isCommitmentCompleted,
  isCommitmentReleased,
  toLocalDateKey,
  toMonthKey,
} from "./today-helpers.ts";

export interface TodayViewProps {
  connectionMode: ConnectionMode;
  daemonClient: SilanDaemonClient;
  w3aClient?: SilanW3aClient;
  w3bClient?: SilanW3bClient;
  w5w6Client?: SilanW5W6Client;
  onShredded410?: W3bShredded410Handler;
  activeSpace: WorkbenchSpaceItem | null;
  spaces?: readonly WorkbenchSpaceItem[];
  feedReceipts: readonly FeedReceiptItem[];
  commitments: readonly TaskCommitmentItem[];
  notes: Readonly<Record<string, WorkbenchNoteItem>>;
  onOpenReceipt: (threadId: string, tabId?: string) => void;
  onToggleDemoCommitment: (id: string) => void;
  onOpenRightTab: (tabId: string) => void;
  onOpenNoteById?: (noteId: string) => void;
  onNotify: (message: string) => void;
  onReturnToChat: () => void;
}

const COLLECTION_GROUPS: readonly CollectionGroupDef[] = [
  { id: "doc", label: "动态文档", tone: "sage" },
  { id: "commitment", label: "承诺跟进", tone: "amber" },
  { id: "receipt", label: "推进回执", tone: "mist" },
];

export function TodayView({
  connectionMode,
  daemonClient,
  w3aClient,
  w3bClient,
  w5w6Client,
  onShredded410,
  activeSpace,
  spaces = [],
  feedReceipts,
  commitments,
  notes,
  onOpenReceipt,
  onToggleDemoCommitment,
  onOpenRightTab,
  onOpenNoteById,
  onNotify,
  onReturnToChat,
}: TodayViewProps) {
  const isLive = connectionMode === "live";
  const onShredded410Ref = useRef(onShredded410);
  onShredded410Ref.current = onShredded410;

  const w3a = useMemo(() => w3aClient ?? createW3aClient(daemonClient), [daemonClient, w3aClient]);
  const w3b = useMemo(
    () =>
      w3bClient ??
      createW3bClient(daemonClient, {
        onShredded410: (s, h) => onShredded410Ref.current?.(s, h),
      }),
    [daemonClient, w3bClient],
  );
  const w5w6 = useMemo(
    () =>
      w5w6Client ??
      createW5W6Client(daemonClient, {
        onShredded410: (s, h) => onShredded410Ref.current?.(s, h),
      }),
    [daemonClient, w5w6Client],
  );
  const todayKey = useMemo(() => toLocalDateKey(), []);

  const [selectedDate, setSelectedDate] = useState<DailyDateKey>(todayKey);
  const [visibleMonth, setVisibleMonth] = useState<DailyMonthKey>(() => toMonthKey(todayKey));
  const [daySummaries, setDaySummaries] = useState<Record<string, DailyCalendarDaySummary>>(() => {
    if (isLive) return {};
    const demoCal = createDemoTodayCalendar(todayKey);
    return Object.fromEntries(demoCal.days.map((d) => [d.date, d]));
  });
  const [snapshot, setSnapshot] = useState<DailySnapshot | null>(() =>
    isLive ? null : createDemoTodaySnapshot(todayKey, todayKey),
  );
  const [liveCommitments, setLiveCommitments] = useState<readonly LedgerCommitment[]>([]);
  const [surfacingItems, setSurfacingItems] = useState<readonly SurfacingCommitmentItemView[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [quickNoteDraft, setQuickNoteDraft] = useState("");
  const [savingNote, setSavingNote] = useState(false);
  const [mineDraft, setMineDraft] = useState("");
  const [theirsDraft, setTheirsDraft] = useState("");
  const [savingFollowup, setSavingFollowup] = useState<"mine" | "theirs" | null>(null);
  const [timelineExpanded, setTimelineExpanded] = useState(false);
  const [demoCommitments, setDemoCommitments] = useState<readonly TaskCommitmentItem[]>(commitments);
  const [extraCollectionItems, setExtraCollectionItems] = useState<readonly CollectionItem[]>([]);

  useEffect(() => {
    if (isLive) {
      setDaySummaries({});
      setSnapshot(null);
      setLiveCommitments([]);
      setSurfacingItems([]);
    }
  }, [isLive]);

  useEffect(() => {
    if (!isLive) {
      setDemoCommitments(commitments);
    }
  }, [commitments, isLive]);

  const loadCalendarMonth = useCallback(
    async (month: DailyMonthKey) => {
      if (!isLive) {
        const cal = createDemoTodayCalendar(todayKey);
        setDaySummaries(Object.fromEntries(cal.days.map((d) => [d.date, d])));
        return;
      }
      try {
        const cal = await w3a.getTodayCalendar(month);
        setDaySummaries((prev) => {
          const next = { ...prev };
          for (const d of cal.days) next[d.date] = d;
          return next;
        });
      } catch (err) {
        setErrorMsg(describeDaemonError(err, "读取月度日迹失败"));
      }
    },
    [isLive, todayKey, w3a],
  );

  const loadSelectedDate = useCallback(
    async (dateKey: DailyDateKey) => {
      if (!isLive) {
        setSnapshot(createDemoTodaySnapshot(dateKey, todayKey));
        setErrorMsg(null);
        return;
      }
      setLoading(true);
      setErrorMsg(null);
      try {
        const [snap, cmtRes, surfRes] = await Promise.all([
          w3a.getTodayNote(dateKey),
          w3a.listCommitments({ spaceId: activeSpace?.id }),
          w3a.getSurfacingCommitments({ spaceId: activeSpace?.id, markSurfaced: false }),
        ]);
        setSnapshot(snap);
        setLiveCommitments(cmtRes.commitments);
        setSurfacingItems(surfRes.items);
      } catch (err) {
        setErrorMsg(describeDaemonError(err, "读取今日记录失败"));
      } finally {
        setLoading(false);
      }
    },
    [activeSpace?.id, isLive, todayKey, w3a],
  );

  useEffect(() => {
    void loadCalendarMonth(visibleMonth);
  }, [loadCalendarMonth, visibleMonth]);

  useEffect(() => {
    void loadSelectedDate(selectedDate);
  }, [loadSelectedDate, selectedDate]);

  const handleSelectDate = (nextDate: DailyDateKey) => {
    setSelectedDate(nextDate);
    const nextMonth = toMonthKey(nextDate);
    if (nextMonth !== visibleMonth) setVisibleMonth(nextMonth);
  };

  const handleQuickCapture = async () => {
    const text = quickNoteDraft.trim();
    if (!text || savingNote) return;

    if (!isLive) {
      const now = Date.now();
      setSnapshot((prev) => {
        const base = prev ?? createDemoTodaySnapshot(selectedDate, todayKey);
        const existingBlocks = base.note?.blocks ?? [];
        const nextRev = (base.note?.revision ?? 0) + 1;
        const newBlock = {
          id: `blk_local_${now}`,
          noteId: base.note?.id ?? `daily_${selectedDate}`,
          sectionId: null,
          position: existingBlocks.length,
          kind: "paragraph" as const,
          headingLevel: null,
          content: text,
          contentHash: "00112233",
          author: "user" as const,
          attribution: {
            author: "user" as const,
            actorId: "human:local",
            createdAtMs: now,
            updatedAtMs: now,
            revision: nextRev,
          },
        };
        return {
          ...base,
          note: base.note
            ? { ...base.note, revision: nextRev, updatedAtMs: now, blocks: [...existingBlocks, newBlock] }
            : {
                id: `daily_${selectedDate}`,
                spaceId: "personal",
                compartmentId: "cmp_daily",
                title: `${selectedDate} 今日随手记`,
                revision: 1,
                tags: ["daily"],
                createdAtMs: now,
                updatedAtMs: now,
                sections: [],
                blocks: [newBlock],
              },
        };
      });
      setQuickNoteDraft("");
      onNotify("已记入今日随手记。");
      return;
    }

    setSavingNote(true);
    setErrorMsg(null);
    try {
      const existing = snapshot?.note ?? null;
      const existingBlocks = (existing?.blocks ?? []).map((b) => ({
        id: b.id,
        kind: b.kind,
        headingLevel: b.headingLevel,
        content: b.content,
        ...(b.attribution.sourceRef ? { sourceRef: b.attribution.sourceRef } : {}),
      }));
      const res = await w3a.upsertTodayNote(selectedDate, {
        ...(existing ? { baseRevision: existing.revision } : { title: `${selectedDate} 今日随手记` }),
        blocks: [...existingBlocks, { kind: "paragraph", content: text }],
      });
      setSnapshot((prev) =>
        prev
          ? { ...prev, note: res.note }
          : {
              date: selectedDate,
              note: res.note,
              distilledMemories: [],
              wikiUpdates: [],
              followups: { owedByMe: [], owedToMe: [] },
              lastCompileReceipt: null,
            },
      );
      setQuickNoteDraft("");
      void loadCalendarMonth(visibleMonth);
      onNotify("已保存到本机今日记录。");
    } catch (err) {
      const msg = describeDaemonError(err, "保存随手记失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setSavingNote(false);
    }
  };

  const handleToggleLiveCommitment = async (cm: LedgerCommitment) => {
    if (isCommitmentReleased(cm)) {
      onNotify("该跟进项已取消（终态），无需再修改状态。");
      return;
    }
    const completed = isCommitmentCompleted(cm);
    setErrorMsg(null);
    try {
      let updated: LedgerCommitment;
      if (completed) {
        updated = (await w3a.patchCommitment(cm.id, { status: "accepted" })).commitment;
      } else if (cm.status === "proposed" || cm.status === "acknowledged") {
        await w3a.patchCommitment(cm.id, { status: "accepted" });
        updated = (await w3a.patchCommitment(cm.id, { status: "fulfilled" })).commitment;
      } else {
        updated = (await w3a.patchCommitment(cm.id, { status: "fulfilled" })).commitment;
      }
      setLiveCommitments((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      const surf = await w3a
        .getSurfacingCommitments({ spaceId: activeSpace?.id, markSurfaced: false })
        .catch(() => null);
      if (surf) setSurfacingItems(surf.items);
      onNotify(completed ? "已重新打开该跟进项。" : "已标记该跟进项完成。");
    } catch (err) {
      const msg = describeDaemonError(err, "更新跟进状态失败");
      setErrorMsg(msg);
      onNotify(msg);
    }
  };

  const handleAddCommitment = async (owner: "mine" | "theirs", explicitTitle?: string) => {
    const draft = (explicitTitle ?? (owner === "mine" ? mineDraft : theirsDraft)).trim();
    if (!draft || savingFollowup) return;

    if (!isLive) {
      const newItem: TaskCommitmentItem = {
        id: `cmt_demo_${Date.now()}`,
        spaceId: activeSpace?.id ?? "sp_travel_kyoto",
        title: draft,
        owner,
        dueLabel: "今日新增",
        completed: false,
      };
      setDemoCommitments((prev) => [newItem, ...prev]);
      if (!explicitTitle) {
        if (owner === "mine") setMineDraft("");
        else setTheirsDraft("");
      }
      onNotify(owner === "mine" ? "已加入「我来跟进」。" : "已加入「对方跟进」。");
      return;
    }

    if (!activeSpace) {
      const msg = "请先在「空间与画布」创建至少一个个人空间后再添加跟进事项。";
      setErrorMsg(msg);
      onNotify(msg);
      return;
    }

    setSavingFollowup(owner);
    setErrorMsg(null);
    try {
      const res = await w3a.createCommitment({
        spaceId: activeSpace.id,
        direction: owner === "mine" ? "owed_by_me" : "owed_to_me",
        status: "accepted",
        title: draft,
      });
      setLiveCommitments((prev) => [res.commitment, ...prev]);
      if (!explicitTitle) {
        if (owner === "mine") setMineDraft("");
        else setTheirsDraft("");
      }
      onNotify(owner === "mine" ? "已保存至「我来跟进」。" : "已保存至「对方跟进」。");
    } catch (err) {
      const msg = describeDaemonError(err, "新建跟进事项失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setSavingFollowup(null);
    }
  };

  // Conditional Surfacing Attention Zone: STRICTLY 0px when zero urgent items
  const waitingReceipts = feedReceipts.filter((r) => r.status === "waiting");
  const urgentCommitments = isLive
    ? surfacingItems.filter((item) => item.reason === "overdue" || item.reason === "due_soon")
    : [];
  const hasAttention = waitingReceipts.length > 0 || urgentCommitments.length > 0;

  const mineItems = isLive
    ? liveCommitments.filter((c) => c.direction === "owed_by_me" && c.status !== "cancelled")
    : demoCommitments.filter((c) => c.owner === "mine");
  const theirsItems = isLive
    ? liveCommitments.filter((c) => c.direction === "owed_to_me" && c.status !== "cancelled")
    : demoCommitments.filter((c) => c.owner === "theirs");

  const totalTasks = mineItems.length + theirsItems.length;
  const doneTasks = isLive
    ? (mineItems as LedgerCommitment[]).filter((c) => isCommitmentCompleted(c)).length +
      (theirsItems as LedgerCommitment[]).filter((c) => isCommitmentCompleted(c)).length
    : (mineItems as TaskCommitmentItem[]).filter((c) => c.completed).length +
      (theirsItems as TaskCommitmentItem[]).filter((c) => c.completed).length;

  const dayBlocks = snapshot?.note?.blocks ?? [];
  const distilledMemories = snapshot?.distilledMemories ?? [];
  const wikiUpdates = snapshot?.wikiUpdates ?? [];
  const timelineExtraCount =
    distilledMemories.length + wikiUpdates.length + (selectedDate === todayKey ? feedReceipts.length : 0);

  // Hydrate Craft CollectionView items from active space notes + commitments + receipts
  const collectionItems = useMemo<CollectionItem[]>(() => {
    const spaceFilterId = activeSpace?.id;
    const noteItems: CollectionItem[] = Object.values(notes)
      .filter((n) => !spaceFilterId || n.spaceId === spaceFilterId)
      .map((n) => ({
        id: `col_note_${n.id}`,
        title: n.title,
        topic: `第 ${n.revision} 版 · ${n.blocks.length} 段`,
        groupId: "doc",
        creator: activeSpace?.name ?? "当前空间",
        status: "done",
        summary: n.blocks.find((b) => b.kind === "paragraph")?.content.slice(0, 80) ?? "",
        updatedLabel: n.updatedAtLabel,
      }));

    const cmtItems: CollectionItem[] = isLive
      ? liveCommitments
          .filter((c) => c.status !== "cancelled")
          .slice(0, 8)
          .map((c) => ({
            id: `col_cmt_${c.id}`,
            title: c.title,
            topic: c.direction === "owed_by_me" ? "我来跟进" : c.counterparty || "对方跟进",
            groupId: "commitment",
            creator: c.direction === "owed_by_me" ? "我" : c.counterparty || "协作者",
            status: isCommitmentCompleted(c) ? "done" : "todo",
            updatedLabel: c.dueAtMs ? new Date(c.dueAtMs).toLocaleDateString("zh-CN") : "进行中",
          }))
      : demoCommitments
          .filter((c) => !spaceFilterId || c.spaceId === spaceFilterId)
          .map((c) => ({
            id: `col_cmt_${c.id}`,
            title: c.title,
            topic: c.owner === "mine" ? "我来跟进" : "对方跟进",
            groupId: "commitment",
            creator: c.owner === "mine" ? "我" : "同行协作者",
            status: c.completed ? "done" : "todo",
            updatedLabel: c.dueLabel,
          }));

    const receiptItems: CollectionItem[] = feedReceipts.slice(0, 4).map((r) => ({
      id: `col_rcpt_${r.id}`,
      title: r.title,
      topic: r.spaceName,
      groupId: "receipt",
      creator: "Silan",
      status: r.status === "done" ? "done" : "in_progress",
      summary: r.summary,
      updatedLabel: r.timeLabel,
    }));

    return [...noteItems, ...cmtItems, ...receiptItems, ...extraCollectionItems];
  }, [activeSpace, demoCommitments, extraCollectionItems, feedReceipts, isLive, liveCommitments, notes]);

  const handleCollectionAddItem = (draft: Omit<CollectionItem, "id">) => {
    if (draft.groupId === "commitment") {
      void handleAddCommitment("mine", draft.title);
      return;
    }
    const created: CollectionItem = {
      ...draft,
      id: `col_custom_${Date.now().toString(36)}`,
      updatedLabel: "刚刚",
    };
    setExtraCollectionItems((prev) => [created, ...prev]);
    onNotify(`已向合集添加「${draft.title}」。`);
  };

  const handleCollectionSelectItem = (item: CollectionItem) => {
    if (item.id.startsWith("col_note_")) {
      const noteId = item.id.slice("col_note_".length);
      if (onOpenNoteById) onOpenNoteById(noteId);
      else onOpenRightTab(`tab_note_${noteId}`);
      return;
    }
    if (item.id.startsWith("col_rcpt_")) {
      const rcptId = item.id.slice("col_rcpt_".length);
      const found = feedReceipts.find((r) => r.id === rcptId);
      if (found) onOpenReceipt(found.threadId, found.targetTabId);
      return;
    }
    onNotify(`已选中条目「${item.title}」。`);
  };

  return (
    <div
      data-secondary-view="feed"
      data-today-view=""
      className="flex flex-1 min-h-0 flex-col overflow-y-auto bg-card-tray px-4 py-6 sm:px-6"
    >
      <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-5">
        {/* Clean Craft-style Page Header */}
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <h1 className="wb-page-title">今日计划</h1>
            <p className="text-xs text-muted-foreground">
              {formatDateHeading(selectedDate)} · {activeSpace?.name ?? "个人工作区"}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {isLive ? (
              <Button
                size="sm"
                variant="ghost"
                leading={<Icon name="refresh-cw" size="xs" />}
                disabled={loading}
                onClick={() => {
                  void loadCalendarMonth(visibleMonth);
                  void loadSelectedDate(selectedDate);
                }}
              >
                刷新
              </Button>
            ) : null}
            <Button size="sm" variant="secondary" onClick={onReturnToChat}>
              回到对话
            </Button>
          </div>
        </header>

        {errorMsg ? (
          <div
            role="alert"
            data-today-error=""
            className="flex items-center justify-between gap-3 rounded-xl border border-danger-border bg-danger-bg px-4 py-2.5 text-xs text-danger-text"
          >
            <div className="flex items-center gap-2">
              <Icon name="alert-circle" size="xs" />
              <span>{errorMsg}</span>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setErrorMsg(null)}>
              知道了
            </Button>
          </div>
        ) : null}

        {/* Conditional Surfacing Attention Zone — STRICTLY 0px when zero urgent items */}
        {hasAttention ? (
          <section
            aria-label="需要留意的事项"
            data-today-attention=""
            className="flex flex-col gap-2 rounded-2xl border border-warning-border bg-warning-bg px-4 py-3 text-xs text-warning-text"
          >
            <div className="flex items-center gap-1.5 font-medium">
              <Icon name="bell" size="xs" />
              <span>需要你现在留意（{waitingReceipts.length + urgentCommitments.length} 项）</span>
            </div>
            {waitingReceipts.map((item) => (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-foreground/90">
                  {item.title}：{item.summary}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => onOpenReceipt(item.threadId, item.targetTabId)}
                >
                  去处理
                </Button>
              </div>
            ))}
            {urgentCommitments.map((item) => (
              <div key={item.commitment.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-foreground/90">
                  {item.reason === "overdue" ? "已临近超时 · " : "即将到期 · "}
                  {item.commitment.title}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void handleToggleLiveCommitment(item.commitment)}
                >
                  标记完成
                </Button>
              </div>
            ))}
          </section>
        ) : null}

        {/* Demo 03 Top 2-Col Craft Today Paper + Chinese Calendar */}
        <section className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_auto]">
          {/* Left Solid White Paper Card: Today Header + Bidirectional Commitments + Frameless Daily Note */}
          <div className="flex min-w-0 flex-col gap-5 rounded-2xl border border-border-hairline bg-card p-5 shadow-xs sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-2xl font-semibold tracking-tight text-foreground">
                  {selectedDate === todayKey ? "Today" : selectedDate}
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {formatDateHeading(selectedDate)}
                </p>
              </div>
              <Badge variant="soft" tone={doneTasks === totalTasks && totalTasks > 0 ? "success" : "neutral"} className="tabular-nums">
                已完成 {doneTasks} / {totalTasks}
              </Badge>
            </div>

            {/* Bidirectional Commitments Checklist */}
            <div
              aria-label="双向承诺跟进"
              data-today-followups=""
              className="grid gap-4 sm:grid-cols-2"
            >
              {/* Mine */}
              <div data-followup-col="mine" className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">我来跟进</span>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {mineItems.length} 项
                  </span>
                </div>
                <div className="flex flex-col gap-1.5">
                  {mineItems.length === 0 ? (
                    <p className="py-1 text-xs text-muted-foreground">暂无待办</p>
                  ) : isLive ? (
                    (mineItems as LedgerCommitment[]).map((cm) => {
                      const released = isCommitmentReleased(cm);
                      const completed = isCommitmentCompleted(cm);
                      return (
                        <div
                          key={cm.id}
                          data-today-commitment={cm.id}
                          className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/60"
                        >
                          <Checkbox
                            checked={completed || released}
                            disabled={released}
                            onCheckedChange={() => void handleToggleLiveCommitment(cm)}
                            label={cm.title}
                          />
                          <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                            {released ? "已取消" : cm.dueAtMs ? new Date(cm.dueAtMs).toLocaleDateString("zh-CN") : "进行中"}
                          </span>
                        </div>
                      );
                    })
                  ) : (
                    (mineItems as TaskCommitmentItem[]).map((cm) => (
                      <div
                        key={cm.id}
                        data-today-commitment={cm.id}
                        className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/60"
                      >
                        <Checkbox
                          checked={cm.completed}
                          onCheckedChange={() => {
                            setDemoCommitments((prev) =>
                              prev.map((item) =>
                                item.id === cm.id ? { ...item, completed: !item.completed } : item,
                              ),
                            );
                            onToggleDemoCommitment(cm.id);
                          }}
                          label={cm.title}
                        />
                        <span className="shrink-0 text-[11px] text-muted-foreground">{cm.dueLabel}</span>
                      </div>
                    ))
                  )}
                </div>
                <div className="flex items-center gap-1.5 pt-1">
                  <div className="min-w-0 flex-1">
                    <Input
                      size="sm"
                      value={mineDraft}
                      onValueChange={setMineDraft}
                      placeholder="新增一条我来跟进…"
                      aria-label="新增我来跟进事项"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleAddCommitment("mine");
                        }
                      }}
                    />
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={savingFollowup === "mine"}
                    disabled={mineDraft.trim().length === 0}
                    onClick={() => void handleAddCommitment("mine")}
                  >
                    添加
                  </Button>
                </div>
              </div>

              {/* Theirs */}
              <div data-followup-col="theirs" className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">对方跟进</span>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {theirsItems.length} 项
                  </span>
                </div>
                <div className="flex flex-col gap-1.5">
                  {theirsItems.length === 0 ? (
                    <p className="py-1 text-xs text-muted-foreground">暂无等待回复</p>
                  ) : isLive ? (
                    (theirsItems as LedgerCommitment[]).map((cm) => {
                      const released = isCommitmentReleased(cm);
                      const completed = isCommitmentCompleted(cm);
                      return (
                        <div
                          key={cm.id}
                          data-today-commitment={cm.id}
                          className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/60"
                        >
                          <Checkbox
                            checked={completed || released}
                            disabled={released}
                            onCheckedChange={() => void handleToggleLiveCommitment(cm)}
                            label={cm.counterparty ? `${cm.counterparty} · ${cm.title}` : cm.title}
                          />
                          <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                            {released ? "已取消" : cm.dueAtMs ? new Date(cm.dueAtMs).toLocaleDateString("zh-CN") : "等待中"}
                          </span>
                        </div>
                      );
                    })
                  ) : (
                    (theirsItems as TaskCommitmentItem[]).map((cm) => (
                      <div
                        key={cm.id}
                        data-today-commitment={cm.id}
                        className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/60"
                      >
                        <Checkbox
                          checked={cm.completed}
                          onCheckedChange={() => {
                            setDemoCommitments((prev) =>
                              prev.map((item) =>
                                item.id === cm.id ? { ...item, completed: !item.completed } : item,
                              ),
                            );
                            onToggleDemoCommitment(cm.id);
                          }}
                          label={cm.title}
                        />
                        <span className="shrink-0 text-[11px] text-muted-foreground">{cm.dueLabel}</span>
                      </div>
                    ))
                  )}
                </div>
                <div className="flex items-center gap-1.5 pt-1">
                  <div className="min-w-0 flex-1">
                    <Input
                      size="sm"
                      value={theirsDraft}
                      onValueChange={setTheirsDraft}
                      placeholder="新增一条对方跟进…"
                      aria-label="新增对方跟进事项"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleAddCommitment("theirs");
                        }
                      }}
                    />
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={savingFollowup === "theirs"}
                    disabled={theirsDraft.trim().length === 0}
                    onClick={() => void handleAddCommitment("theirs")}
                  >
                    添加
                  </Button>
                </div>
              </div>
            </div>

            {/* Frameless Craft Daily Note Section */}
            <div
              aria-label="今日随手记"
              data-today-quick-capture=""
              className="flex flex-col gap-3 border-t border-border-hairline pt-4"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">今日随笔</span>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {dayBlocks.length} 段 · 本机同步
                </span>
              </div>

              {loading ? (
                <p className="text-xs text-muted-foreground">正在读取当日随笔…</p>
              ) : dayBlocks.length > 0 ? (
                <div className="flex flex-col gap-2" data-today-timeline="">
                  {dayBlocks.map((blk) => (
                    <p
                      key={blk.id}
                      data-today-note-block={blk.id}
                      className="text-sm leading-relaxed text-foreground/90"
                    >
                      {blk.content}
                    </p>
                  ))}
                </div>
              ) : null}

              <div className="flex flex-col gap-2 rounded-xl bg-muted/40 px-3 py-2.5">
                <Textarea
                  variant="plain"
                  autoResize
                  maxRows={5}
                  value={quickNoteDraft}
                  onValueChange={setQuickNoteDraft}
                  placeholder="记下一句想法、临时决定或灵感，按回车立刻保存到今日随笔…"
                  aria-label="今日随手记输入"
                  className="min-h-[44px] text-sm"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void handleQuickCapture();
                    }
                  }}
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-muted-foreground">
                    Enter 写入 {selectedDate} · Shift+Enter 换行
                  </span>
                  <Button
                    size="sm"
                    variant="primary"
                    loading={savingNote}
                    disabled={quickNoteDraft.trim().length === 0}
                    onClick={() => void handleQuickCapture()}
                  >
                    记下
                  </Button>
                </div>
              </div>

              {/* Compact expandable day timeline for memories/wiki/receipts */}
              {timelineExtraCount > 0 ? (
                <div className="border-t border-border-hairline pt-2.5">
                  <button
                    type="button"
                    onClick={() => setTimelineExpanded((v) => !v)}
                    className="flex w-full items-center justify-between text-xs text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <span>
                      当日沉淀与回执（{distilledMemories.length} 记忆 · {wikiUpdates.length} 知识更新 ·{" "}
                      {selectedDate === todayKey ? feedReceipts.length : 0} 对话推进）
                    </span>
                    <Icon name={timelineExpanded ? "chevron-up" : "chevron-down"} size="xs" />
                  </button>
                  {timelineExpanded ? (
                    <div className="mt-2.5 flex flex-col gap-2">
                      {distilledMemories.map((mem) => (
                        <div key={mem.id} className="rounded-lg bg-muted/50 px-3 py-2 text-xs">
                          <div className="font-medium text-foreground">{mem.title}</div>
                          <p className="mt-0.5 text-muted-foreground">{mem.content}</p>
                        </div>
                      ))}
                      {wikiUpdates.map((wu) => (
                        <div key={wu.batchId} className="rounded-lg bg-muted/50 px-3 py-2 text-xs">
                          <div className="font-medium text-foreground">个人知识页整理回执</div>
                          <p className="mt-0.5 text-muted-foreground">{wu.receiptSummary}</p>
                        </div>
                      ))}
                      {selectedDate === todayKey
                        ? feedReceipts.map((item) => (
                            <div
                              key={item.id}
                              data-feed-item={item.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2 text-xs"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="font-medium text-foreground">{item.title}</div>
                                <p className="truncate text-muted-foreground">{item.summary}</p>
                              </div>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => onOpenReceipt(item.threadId, item.targetTabId)}
                              >
                                打开对话
                              </Button>
                            </div>
                          ))
                        : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          {/* Right Compact Chinese Calendar */}
          <TodayCalendarBar
            todayKey={todayKey}
            selectedDate={selectedDate}
            visibleMonth={visibleMonth}
            daySummaries={daySummaries}
            onSelectDate={handleSelectDate}
            onChangeMonth={setVisibleMonth}
          />
        </section>

        {/* Ultra-Light Single-Line BE-W6 Smart Strip (Periodic Review F-02.09 & Folder Icebreaker F-01.02) */}
        <TodaySmartStrip
          isLive={isLive}
          w5w6={w5w6}
          activeSpace={activeSpace}
          onAddCommitment={(title) => void handleAddCommitment("mine", title)}
          onError={setErrorMsg}
        />

        {/* Slim Middle Pinned Widgets Section (<= 4 real persisted cards) */}
        <TodayPinnedWidgetsSection
          connectionMode={connectionMode}
          w3bClient={w3b}
          activeSpace={activeSpace}
          spaces={spaces}
          onOpenRightTab={onOpenRightTab}
          onNotify={onNotify}
        />

        {/* Lower Craft Multi-View Structured Collection (Table / Gallery / Kanban) */}
        <section aria-label="空间结构化合集" data-today-collection="">
          <CollectionView
            title={`${activeSpace?.name ?? "当前空间"} · 结构化合集`}
            subtitle="统一汇集动态文档、承诺跟进与推进回执，支持表格 / 画廊 / 看板三种视角即时切换"
            groups={COLLECTION_GROUPS}
            items={collectionItems}
            defaultTabId="by-type"
            defaultLayout="table"
            columnLabels={{ title: "条目", topic: "摘要 / 归属", type: "类型", creator: "来源" }}
            addPlaceholder="输入新条目名称后回车…"
            onAddItem={handleCollectionAddItem}
            onItemSelect={handleCollectionSelectItem}
          />
        </section>
      </div>
    </div>
  );
}

export default TodayView;
