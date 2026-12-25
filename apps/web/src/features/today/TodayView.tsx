import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge, Button, Checkbox, Icon, IconButton, Input } from "@silan/ui";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import { createW3aClient, type SilanW3aClient } from "../../transport/w3a-client.ts";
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
import { TodayCalendarBar } from "./TodayCalendarBar.tsx";
import {
  createDemoPinnedWidgets,
  createDemoTodayCalendar,
  createDemoTodaySnapshot,
  deriveLivePinnedWidgetsFromNotes,
  formatDateHeading,
  isCommitmentCompleted,
  isCommitmentReleased,
  MAX_PINNED_WIDGETS,
  toLocalDateKey,
  toMonthKey,
  type TodayCalendarGranularity,
  type TodayPinnedWidget,
} from "./today-helpers.ts";

export interface TodayViewProps {
  connectionMode: ConnectionMode;
  daemonClient: SilanDaemonClient;
  w3aClient?: SilanW3aClient;
  activeSpace: WorkbenchSpaceItem | null;
  feedReceipts: readonly FeedReceiptItem[];
  commitments: readonly TaskCommitmentItem[];
  notes: Readonly<Record<string, WorkbenchNoteItem>>;
  onOpenReceipt: (threadId: string, tabId?: string) => void;
  onToggleDemoCommitment: (id: string) => void;
  onOpenRightTab: (tabId: string) => void;
  onNotify: (message: string) => void;
  onReturnToChat: () => void;
}

export function TodayView({
  connectionMode,
  daemonClient,
  w3aClient,
  activeSpace,
  feedReceipts,
  commitments,
  notes,
  onOpenReceipt,
  onToggleDemoCommitment,
  onOpenRightTab,
  onNotify,
  onReturnToChat,
}: TodayViewProps) {
  const isLive = connectionMode === "live";
  const w3a = useMemo(() => w3aClient ?? createW3aClient(daemonClient), [daemonClient, w3aClient]);
  const todayKey = useMemo(() => toLocalDateKey(), []);

  const [granularity, setGranularity] = useState<TodayCalendarGranularity>("week");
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

  const [demoCommitments, setDemoCommitments] = useState<readonly TaskCommitmentItem[]>(commitments);
  const [pinnedIds, setPinnedIds] = useState<string[] | null>(null);

  useEffect(() => {
    if (isLive) {
      setDaySummaries({});
      setSnapshot(null);
      setLiveCommitments([]);
      setSurfacingItems([]);
    } else {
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
      const surf = await w3a.getSurfacingCommitments({ spaceId: activeSpace?.id, markSurfaced: false }).catch(() => null);
      if (surf) setSurfacingItems(surf.items);
      onNotify(completed ? "已重新打开该跟进项。" : "已标记该跟进项完成。");
    } catch (err) {
      const msg = describeDaemonError(err, "更新跟进状态失败");
      setErrorMsg(msg);
      onNotify(msg);
    }
  };

  const handleAddCommitment = async (owner: "mine" | "theirs") => {
    const draft = (owner === "mine" ? mineDraft : theirsDraft).trim();
    if (!draft || savingFollowup) return;

    if (!isLive) {
      const newItem: TaskCommitmentItem = {
        id: `cmt_demo_${Date.now()}`,
        spaceId: activeSpace?.id ?? "sp_flower_shop",
        title: draft,
        owner,
        dueLabel: "今日新增",
        completed: false,
      };
      setDemoCommitments((prev) => [newItem, ...prev]);
      if (owner === "mine") setMineDraft("");
      else setTheirsDraft("");
      onNotify(owner === "mine" ? "已加入「我来跟进」。" : "已加入「对方跟进」。");
      return;
    }

    if (!activeSpace) {
      const msg = "请先在「空间与协作者」创建至少一个个人空间后再添加跟进事项。";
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
      if (owner === "mine") setMineDraft("");
      else setTheirsDraft("");
      onNotify(owner === "mine" ? "已保存至「我来跟进」。" : "已保存至「对方跟进」。");
    } catch (err) {
      const msg = describeDaemonError(err, "新建跟进事项失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setSavingFollowup(null);
    }
  };

  // Conditional Surfacing Attention Zone: STRICTLY 0px when zero urgent items!
  const waitingReceipts = feedReceipts.filter((r) => r.status === "waiting");
  const urgentCommitments = isLive
    ? surfacingItems.filter((item) => item.reason === "overdue" || item.reason === "due_soon")
    : [];
  const hasAttention = waitingReceipts.length > 0 || urgentCommitments.length > 0;

  // Dual-column followups
  const mineItems = isLive
    ? liveCommitments.filter((c) => c.direction === "owed_by_me" && c.status !== "cancelled")
    : demoCommitments.filter((c) => c.owner === "mine");
  const theirsItems = isLive
    ? liveCommitments.filter((c) => c.direction === "owed_to_me" && c.status !== "cancelled")
    : demoCommitments.filter((c) => c.owner === "theirs");

  // Controlled Pinned Widgets (hard cap <= 4)
  const availableWidgets: readonly TodayPinnedWidget[] = useMemo(
    () => (isLive ? deriveLivePinnedWidgetsFromNotes(notes) : createDemoPinnedWidgets()),
    [isLive, notes],
  );
  const activePinnedWidgets = useMemo(() => {
    if (pinnedIds === null) return availableWidgets.slice(0, MAX_PINNED_WIDGETS);
    return availableWidgets.filter((w) => pinnedIds.includes(w.id)).slice(0, MAX_PINNED_WIDGETS);
  }, [availableWidgets, pinnedIds]);

  const handleTogglePinWidget = (widgetId: string) => {
    const current = pinnedIds ?? availableWidgets.slice(0, MAX_PINNED_WIDGETS).map((w) => w.id);
    if (current.includes(widgetId)) {
      setPinnedIds(current.filter((id) => id !== widgetId));
      return;
    }
    if (current.length >= MAX_PINNED_WIDGETS) {
      onNotify(`为保持界面清静，最多钉选 ${MAX_PINNED_WIDGETS} 张小组件。`);
      return;
    }
    setPinnedIds([...current, widgetId]);
  };

  const dayBlocks = snapshot?.note?.blocks ?? [];
  const distilledMemories = snapshot?.distilledMemories ?? [];
  const wikiUpdates = snapshot?.wikiUpdates ?? [];

  return (
    <div className="wb-page-scroll" data-secondary-view="feed" data-today-view="">
      <div className="w3a-page-wide">
        <div className="wb-page-head">
          <div>
            <h1 className="wb-page-title">今日与动态</h1>
            <p className="wb-page-sub">
              {formatDateHeading(selectedDate)} · 随手记、承诺跟进与离页推进一目了然。
            </p>
          </div>
          <div className="w3a-page-actions">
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
        </div>

        {errorMsg ? (
          <div className="w3a-banner w3a-banner-danger" role="alert" data-today-error="">
            <div className="w3a-banner-left">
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
          <section className="w3a-banner w3a-banner-warn" aria-label="需要留意的事项" data-today-attention="">
            <div className="w3a-stack-sm" style={{ flex: 1 }}>
              <div className="w3a-row">
                <span className="w3a-row-nowrap">
                  <Icon name="bell" size="xs" />
                  <strong>需要你现在留意（{waitingReceipts.length + urgentCommitments.length} 项）</strong>
                </span>
              </div>
              {waitingReceipts.map((item) => (
                <div key={item.id} className="w3a-row">
                  <span>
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
                <div key={item.commitment.id} className="w3a-row">
                  <span>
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
            </div>
          </section>
        ) : null}

        {/* Light Calendar Strip (Day / Week / Month) */}
        <TodayCalendarBar
          todayKey={todayKey}
          selectedDate={selectedDate}
          visibleMonth={visibleMonth}
          granularity={granularity}
          daySummaries={daySummaries}
          onGranularityChange={setGranularity}
          onSelectDate={handleSelectDate}
          onChangeMonth={setVisibleMonth}
        />

        {/* Zero-Friction Quick Note Capture */}
        <section className="w3a-quick-box" aria-label="今日随手记" data-today-quick-capture="">
          <div className="w3a-row">
            <span className="w3a-card-title">今日随手记</span>
            <span className="w3a-muted">直接输入并回车，立刻保存到 {selectedDate}</span>
          </div>
          <div className="w3a-inline-form">
            <div className="w3a-inline-form-grow">
              <Input
                value={quickNoteDraft}
                onValueChange={setQuickNoteDraft}
                placeholder="记下一句想法、临时决定或待办提醒，按回车即存…"
                aria-label="今日随手记输入"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleQuickCapture();
                  }
                }}
              />
            </div>
            <Button
              size="md"
              variant="primary"
              loading={savingNote}
              disabled={quickNoteDraft.trim().length === 0}
              onClick={() => void handleQuickCapture()}
            >
              记下
            </Button>
          </div>
        </section>

        {/* Bidirectional Commitments Dual Columns (我来跟进 / 对方跟进) */}
        <section className="w3a-grid-2" aria-label="双向承诺跟进" data-today-followups="">
          <div className="wb-section-card" data-followup-col="mine">
            <div className="w3a-row">
              <span className="w3a-card-title">我来跟进</span>
              <Badge variant="soft" tone="neutral">
                {isLive
                  ? (mineItems as LedgerCommitment[]).filter(
                      (c) => !isCommitmentCompleted(c) && !isCommitmentReleased(c),
                    ).length
                  : (mineItems as TaskCommitmentItem[]).filter((c) => !c.completed).length}{" "}
                项进行中
              </Badge>
            </div>
            <div className="w3a-inline-form">
              <div className="w3a-inline-form-grow">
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
            {mineItems.length === 0 ? (
              <p className="w3a-muted">暂无我来跟进的待办事项。</p>
            ) : isLive ? (
              (mineItems as LedgerCommitment[]).map((cm) => {
                const released = isCommitmentReleased(cm);
                return (
                  <div key={cm.id} className="wb-ctx-row" data-today-commitment={cm.id}>
                    <Checkbox
                      checked={isCommitmentCompleted(cm) || released}
                      disabled={released}
                      onCheckedChange={() => void handleToggleLiveCommitment(cm)}
                      label={cm.title}
                    />
                    <span className="wb-ctx-role">
                      {released ? "已取消" : cm.dueAtMs ? new Date(cm.dueAtMs).toLocaleDateString("zh-CN") : "进行中"}
                    </span>
                  </div>
                );
              })
            ) : (
              (mineItems as TaskCommitmentItem[]).map((cm) => (
                <div key={cm.id} className="wb-ctx-row" data-today-commitment={cm.id}>
                  <Checkbox
                    checked={cm.completed}
                    onCheckedChange={() => {
                      setDemoCommitments((prev) =>
                        prev.map((item) => (item.id === cm.id ? { ...item, completed: !item.completed } : item)),
                      );
                      onToggleDemoCommitment(cm.id);
                    }}
                    label={cm.title}
                  />
                  <span className="wb-ctx-role">{cm.dueLabel}</span>
                </div>
              ))
            )}
          </div>

          <div className="wb-section-card" data-followup-col="theirs">
            <div className="w3a-row">
              <span className="w3a-card-title">对方跟进</span>
              <Badge variant="soft" tone="neutral">
                {isLive
                  ? (theirsItems as LedgerCommitment[]).filter(
                      (c) => !isCommitmentCompleted(c) && !isCommitmentReleased(c),
                    ).length
                  : (theirsItems as TaskCommitmentItem[]).filter((c) => !c.completed).length}{" "}
                项等待回复
              </Badge>
            </div>
            <div className="w3a-inline-form">
              <div className="w3a-inline-form-grow">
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
            {theirsItems.length === 0 ? (
              <p className="w3a-muted">暂无等待对方反馈的事项。</p>
            ) : isLive ? (
              (theirsItems as LedgerCommitment[]).map((cm) => {
                const released = isCommitmentReleased(cm);
                return (
                  <div key={cm.id} className="wb-ctx-row" data-today-commitment={cm.id}>
                    <Checkbox
                      checked={isCommitmentCompleted(cm) || released}
                      disabled={released}
                      onCheckedChange={() => void handleToggleLiveCommitment(cm)}
                      label={cm.counterparty ? `${cm.counterparty} · ${cm.title}` : cm.title}
                    />
                    <span className="wb-ctx-role">
                      {released ? "已取消" : cm.dueAtMs ? new Date(cm.dueAtMs).toLocaleDateString("zh-CN") : "等待中"}
                    </span>
                  </div>
                );
              })
            ) : (
              (theirsItems as TaskCommitmentItem[]).map((cm) => (
                <div key={cm.id} className="wb-ctx-row" data-today-commitment={cm.id}>
                  <Checkbox
                    checked={cm.completed}
                    onCheckedChange={() => {
                      setDemoCommitments((prev) =>
                        prev.map((item) => (item.id === cm.id ? { ...item, completed: !item.completed } : item)),
                      );
                      onToggleDemoCommitment(cm.id);
                    }}
                    label={cm.title}
                  />
                  <span className="wb-ctx-role">{cm.dueLabel}</span>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Day Timeline: Selected Day Notes, Memories, Wiki Updates & Conversation Receipts */}
        <section className="wb-section-card" aria-label="当日时间线与记录" data-today-timeline="">
          <div className="w3a-row">
            <span className="w3a-card-title">当日时间线（{selectedDate}）</span>
            <span className="w3a-muted">
              {dayBlocks.length} 条随手记 · {distilledMemories.length} 条提炼记忆 · {wikiUpdates.length} 次知识页整理
            </span>
          </div>

          {loading ? (
            <div className="w3a-empty-box">正在同步当日记录…</div>
          ) : dayBlocks.length === 0 &&
            distilledMemories.length === 0 &&
            wikiUpdates.length === 0 &&
            (selectedDate !== todayKey || feedReceipts.length === 0) ? (
            <div className="w3a-empty-box" data-today-empty-timeline="">
              <Icon name="calendar" size="md" />
              <span>{selectedDate} 暂无记录。上方随手记输入一句即可开始记录当天。</span>
            </div>
          ) : (
            <div className="w3a-stack-sm">
              {dayBlocks.map((blk) => (
                <article key={blk.id} className="w3a-timeline-item" data-today-note-block={blk.id}>
                  <div className="w3a-row">
                    <Badge variant="outline">
                      {blk.author === "user" ? "随手记" : "Silan 整理"}
                    </Badge>
                    <span className="w3a-muted w3a-tabular">
                      {new Date(blk.attribution.updatedAtMs).toLocaleTimeString("zh-CN", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>
                  <p className="w3a-body-text">{blk.content}</p>
                </article>
              ))}

              {distilledMemories.map((mem) => (
                <article key={mem.id} className="w3a-timeline-item">
                  <div className="w3a-row">
                    <span className="wb-surface-title">{mem.title}</span>
                    <Badge variant="soft" tone="neutral">
                      当日沉淀记忆
                    </Badge>
                  </div>
                  <p className="w3a-muted">{mem.content}</p>
                </article>
              ))}

              {wikiUpdates.map((wu) => (
                <article key={wu.batchId} className="w3a-timeline-item">
                  <div className="w3a-row">
                    <span className="wb-surface-title">个人知识页整理回执</span>
                    <Badge variant="soft" tone="success">
                      已整理
                    </Badge>
                  </div>
                  <p className="w3a-muted">{wu.receiptSummary}</p>
                </article>
              ))}

              {selectedDate === todayKey
                ? feedReceipts.map((item) => (
                    <article key={item.id} className="w3a-timeline-item" data-feed-item={item.id}>
                      <div className="w3a-row">
                        <span className="wb-surface-title">{item.title}</span>
                        <Badge
                          variant={item.status === "waiting" ? "soft" : "outline"}
                          tone={item.status === "waiting" ? "warning" : item.status === "partial" ? "neutral" : "success"}
                        >
                          {item.status === "waiting" ? "待你确认" : item.status === "partial" ? "部分完成" : "已完成"}
                        </Badge>
                      </div>
                      <p className="w3a-muted">{item.summary}</p>
                      <div className="wb-ctx-grant-foot">
                        <span>
                          {item.spaceName} · {item.timeLabel}
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          trailing={<Icon name="arrow-right" size="xs" />}
                          onClick={() => onOpenReceipt(item.threadId, item.targetTabId)}
                        >
                          打开对应对话
                        </Button>
                      </div>
                    </article>
                  ))
                : null}
            </div>
          )}
        </section>

        {/* Controlled Pinned Widget Slots (<= 4 cards to avoid dashboard bloat) */}
        <section className="wb-section-card" aria-label="受控钉选小组件" data-today-pinned-widgets="">
          <div className="w3a-row">
            <div>
              <span className="w3a-card-title">钉选小组件</span>
              <p className="w3a-card-sub">
                仅保留最常看的实时测算与日程卡片，最多 {MAX_PINNED_WIDGETS} 张以保持工作面清静。
              </p>
            </div>
            <Badge variant="outline" className="w3a-tabular">
              {activePinnedWidgets.length} / {MAX_PINNED_WIDGETS}
            </Badge>
          </div>

          {activePinnedWidgets.length === 0 ? (
            <div className="w3a-empty-box">
              <span>当前空间暂无可钉选的计算或卡片模块；在动态笔记里创建模块后会自动出现在这里。</span>
            </div>
          ) : (
            <div className="w3a-grid-2">
              {activePinnedWidgets.map((widget) => (
                <article key={widget.id} className="w3a-widget-card" data-pinned-widget={widget.id}>
                  <div className="w3a-row">
                    <span className="wb-surface-title">{widget.title}</span>
                    <IconButton
                      size="sm"
                      aria-label={`取消钉选 ${widget.title}`}
                      onClick={() => handleTogglePinWidget(widget.id)}
                    >
                      <Icon name="pin" size="xs" weight="solid" />
                    </IconButton>
                  </div>
                  <div className="w3a-widget-value">{widget.valueLabel}</div>
                  <p className="w3a-muted">{widget.summary}</p>
                  <div className="wb-ctx-grant-foot">
                    <span>{widget.sourceLabel}</span>
                    {widget.targetTabId ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => onOpenRightTab(widget.targetTabId!)}
                      >
                        打开原件
                      </Button>
                    ) : null}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

export default TodayView;
