import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LedgerCommitment } from "@silan/contracts";
import { Button, Checkbox, Icon, IconButton, Input, Menu, Textarea } from "@silan/ui";
import {
  CollectionView,
  type CollectionGroupDef,
  type CollectionItem,
} from "@silan/ui/components";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import type { SilanW3aClient } from "../../transport/w3a-client.ts";
import { createW3bClient, type W3bShredded410Handler } from "../../transport/w3b-client.ts";
import type {
  DailyCalendarDaySummary,
  DailyDateKey,
  DailyMonthKey,
  DailySnapshot,
} from "../../transport/w3a-types.ts";
import type {
  ConnectionMode,
  TaskCommitmentItem,
  WorkbenchNoteItem,
  WorkbenchSpaceItem,
} from "../../workbench/types.ts";
import { TodayPinnedWidgetsSection } from "../personal-software/TodayPinnedWidgetsSection.tsx";
import { TodayCalendarBar } from "./TodayCalendarBar.tsx";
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
  readonly connectionMode: ConnectionMode;
  readonly daemonClient?: SilanDaemonClient;
  readonly w3aClient: SilanW3aClient;
  readonly onShredded410?: W3bShredded410Handler;
  readonly activeSpace: WorkbenchSpaceItem | null;
  readonly spaces: readonly WorkbenchSpaceItem[];
  readonly commitments: readonly TaskCommitmentItem[];
  readonly notes?: Readonly<Record<string, WorkbenchNoteItem>>;
  readonly onToggleDemoCommitment: (id: string) => void;
  readonly onOpenRightTab: (tabId: string) => void;
  readonly onOpenNoteById?: (noteId: string) => void;
  readonly onCreateQuickNote?: (title: string, spaceId?: string) => Promise<string | null>;
  readonly onNotify: (message: string) => void;
}

const COLLECTION_GROUPS: readonly CollectionGroupDef[] = [
  { id: "doc", label: "文档", tone: "sage" },
  { id: "todo", label: "待办", tone: "amber" },
];

/**
 * Tab 2 · 今日（1:1 Craft Today — 极简三件套）:
 * 1. Quiet header: `Today` + date + subtle `···` menu (ZERO banners, ZERO subtitles, ZERO back-to-chat button).
 * 2. Breathing two-column canvas: pure white Craft Today paper (commitments + frameless daily note) + compact Chinese Calendar.
 * 3. Optional pinned widgets (shown only when present) + single collapsible Craft CollectionView.
 */
export function TodayView({
  connectionMode,
  daemonClient,
  w3aClient,
  onShredded410,
  activeSpace,
  spaces,
  commitments: demoCommitmentsProp,
  notes = {},
  onToggleDemoCommitment,
  onOpenRightTab,
  onOpenNoteById,
  onCreateQuickNote,
  onNotify,
}: TodayViewProps) {
  const isLive = connectionMode === "live";
  const spaceId = activeSpace?.id ?? "";
  const todayKey = useMemo(() => toLocalDateKey(new Date()), []);

  const onShredded410Ref = useRef(onShredded410);
  onShredded410Ref.current = onShredded410;

  const w3bClient = useMemo(
    () =>
      daemonClient
        ? createW3bClient(daemonClient, {
            onShredded410: (shredded, hint) => onShredded410Ref.current?.(shredded, hint),
          })
        : null,
    [daemonClient],
  );

  const [selectedDate, setSelectedDate] = useState<DailyDateKey>(todayKey);
  const [visibleMonth, setVisibleMonth] = useState<DailyMonthKey>(() => toMonthKey(todayKey));
  const [daySummaries, setDaySummaries] = useState<Readonly<Record<string, DailyCalendarDaySummary>>>(
    () => {
      if (isLive) return {};
      const map: Record<string, DailyCalendarDaySummary> = {};
      for (const d of createDemoTodayCalendar(todayKey).days) map[d.date] = d;
      return map;
    },
  );
  const [snapshot, setSnapshot] = useState<DailySnapshot | null>(() =>
    isLive ? null : createDemoTodaySnapshot(todayKey, todayKey),
  );
  const [liveCommitments, setLiveCommitments] = useState<readonly LedgerCommitment[]>([]);
  const [demoLocalCommitments, setDemoLocalCommitments] = useState<readonly TaskCommitmentItem[]>([]);

  const [loading, setLoading] = useState(isLive);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [quickNoteDraft, setQuickNoteDraft] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  const [addingTodoOwner, setAddingTodoOwner] = useState<"mine" | "theirs" | null>(null);
  const [todoDraft, setTodoDraft] = useState("");
  const [savingTodo, setSavingTodo] = useState(false);

  const [pinDialogOpen, setPinDialogOpen] = useState(false);
  const [collectionOpen, setCollectionOpen] = useState(true);
  const [extraCollectionItems, setExtraCollectionItems] = useState<CollectionItem[]>([]);

  const demoSnapshotsByDateRef = useRef<Record<string, DailySnapshot>>({});
  const activeDateRef = useRef(selectedDate);
  activeDateRef.current = selectedDate;

  // [M3] Reset transient space-local state on space change
  useEffect(() => {
    setExtraCollectionItems([]);
    setAddingTodoOwner(null);
    setTodoDraft("");
  }, [spaceId]);

  const loadMonthCalendar = useCallback(
    async (month: DailyMonthKey) => {
      if (!isLive) {
        const map: Record<string, DailyCalendarDaySummary> = {};
        for (const d of createDemoTodayCalendar(todayKey).days) map[d.date] = d;
        setDaySummaries(map);
        return;
      }
      try {
        const res = await w3aClient.getTodayCalendar(month);
        const map: Record<string, DailyCalendarDaySummary> = {};
        for (const day of res.days) map[day.date] = day;
        setDaySummaries(map);
      } catch (err) {
        setErrorMsg(describeDaemonError(err, "读取日历记录失败"));
      }
    },
    [isLive, todayKey, w3aClient],
  );

  const loadDayDetail = useCallback(
    async (dateKey: DailyDateKey) => {
      if (!isLive) {
        const saved = demoSnapshotsByDateRef.current[dateKey];
        setSnapshot(saved ?? createDemoTodaySnapshot(dateKey, todayKey));
        setLoading(false);
        setErrorMsg(null);
        return;
      }

      setLoading(true);
      setErrorMsg(null);
      try {
        const [snap, cmtRes] = await Promise.all([
          w3aClient.getTodayNote(dateKey),
          w3aClient.listCommitments(spaceId ? { spaceId } : {}),
        ]);
        if (activeDateRef.current !== dateKey) return;
        setSnapshot(snap);
        setLiveCommitments(cmtRes.commitments);
      } catch (err) {
        if (activeDateRef.current !== dateKey) return;
        setErrorMsg(describeDaemonError(err, "读取今日内容失败"));
      } finally {
        if (activeDateRef.current === dateKey) setLoading(false);
      }
    },
    [isLive, spaceId, todayKey, w3aClient],
  );

  useEffect(() => {
    void loadMonthCalendar(visibleMonth);
  }, [loadMonthCalendar, visibleMonth]);

  useEffect(() => {
    void loadDayDetail(selectedDate);
  }, [loadDayDetail, selectedDate]);

  const handleSelectDate = (nextDate: DailyDateKey) => {
    setSelectedDate(nextDate);
    const nextMonth = toMonthKey(nextDate);
    if (nextMonth !== visibleMonth) setVisibleMonth(nextMonth);
  };

  const handleQuickCapture = async () => {
    const content = quickNoteDraft.trim();
    if (!content || savingNote) return;

    if (!isLive) {
      const now = Date.now();
      const base = snapshot ?? createDemoTodaySnapshot(selectedDate, todayKey);
      const existingBlocks = base.note?.blocks ?? [];
      const nextRev = (base.note?.revision ?? 0) + 1;
      const newBlock = {
        id: `blk_local_${now}`,
        noteId: base.note?.id ?? `daily_${selectedDate}`,
        sectionId: null,
        position: existingBlocks.length,
        kind: "paragraph" as const,
        headingLevel: null,
        content,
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
      const updatedSnap: DailySnapshot = {
        ...base,
        note: base.note
          ? { ...base.note, revision: nextRev, updatedAtMs: now, blocks: [...existingBlocks, newBlock] }
          : {
              id: `daily_${selectedDate}`,
              spaceId: spaceId || "personal",
              compartmentId: "cmp_daily",
              title: `${selectedDate} 随笔`,
              revision: 1,
              tags: ["daily"],
              createdAtMs: now,
              updatedAtMs: now,
              sections: [],
              blocks: [newBlock],
            },
      };
      demoSnapshotsByDateRef.current[selectedDate] = updatedSnap;
      setSnapshot(updatedSnap);
      setQuickNoteDraft("");
      onNotify("已保存到今日随笔。");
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
      const res = await w3aClient.upsertTodayNote(selectedDate, {
        ...(existing ? { baseRevision: existing.revision } : { title: `${selectedDate} 随笔` }),
        blocks: [...existingBlocks, { kind: "paragraph", content }],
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
      void loadMonthCalendar(visibleMonth);
      onNotify("已保存到今日随笔。");
    } catch (err) {
      const msg = describeDaemonError(err, "保存随笔失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setSavingNote(false);
    }
  };

  const handleAddCommitment = async () => {
    const owner = addingTodoOwner;
    const title = todoDraft.trim();
    if (!owner || !title || savingTodo) return;

    if (!isLive) {
      const item: TaskCommitmentItem = {
        id: `demo_comm_${Date.now().toString(36)}`,
        spaceId: spaceId || "sp_travel_kyoto",
        owner,
        title,
        dueLabel: selectedDate === todayKey ? "今天" : selectedDate,
        completed: false,
      };
      setDemoLocalCommitments((prev) => [item, ...prev]);
      setTodoDraft("");
      setAddingTodoOwner(null);
      return;
    }

    if (!spaceId) {
      onNotify("请先创建一个空间后再添加待办。");
      return;
    }

    setSavingTodo(true);
    setErrorMsg(null);
    try {
      const res = await w3aClient.createCommitment({
        spaceId,
        direction: owner === "mine" ? "owed_by_me" : "owed_to_me",
        status: "accepted",
        title,
      });
      setLiveCommitments((prev) => [res.commitment, ...prev]);
      setTodoDraft("");
      setAddingTodoOwner(null);
      void loadMonthCalendar(visibleMonth);
    } catch (err) {
      const msg = describeDaemonError(err, "添加待办失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setSavingTodo(false);
    }
  };

  const handleToggleLiveCommitment = async (cm: LedgerCommitment) => {
    if (isCommitmentReleased(cm)) return;
    const completed = isCommitmentCompleted(cm);
    setErrorMsg(null);
    try {
      let updated: LedgerCommitment;
      if (completed) {
        updated = (await w3aClient.patchCommitment(cm.id, { status: "accepted" })).commitment;
      } else if (cm.status === "proposed" || cm.status === "acknowledged") {
        await w3aClient.patchCommitment(cm.id, { status: "accepted" });
        updated = (await w3aClient.patchCommitment(cm.id, { status: "fulfilled" })).commitment;
      } else {
        updated = (await w3aClient.patchCommitment(cm.id, { status: "fulfilled" })).commitment;
      }
      setLiveCommitments((prev) => prev.map((c) => (c.id === cm.id ? updated : c)));
    } catch (err) {
      const msg = describeDaemonError(err, "更新待办状态失败");
      setErrorMsg(msg);
      onNotify(msg);
    }
  };

  const displayCommitments = useMemo(() => {
    if (isLive) {
      return liveCommitments
        .filter((c) => c.status !== "cancelled")
        .map((c) => ({
          id: c.id,
          owner: c.direction === "owed_by_me" ? ("mine" as const) : ("theirs" as const),
          title: c.title,
          dueLabel: c.dueAtMs ? new Date(c.dueAtMs).toLocaleDateString("zh-CN") : "进行中",
          completed: isCommitmentCompleted(c),
          released: isCommitmentReleased(c),
          liveRecord: c as LedgerCommitment | null,
          isLocalDemo: false,
        }));
    }
    return [
      ...demoLocalCommitments.map((c) => ({
        ...c,
        released: false,
        liveRecord: null as LedgerCommitment | null,
        isLocalDemo: true,
      })),
      ...demoCommitmentsProp.map((c) => ({
        ...c,
        released: false,
        liveRecord: null as LedgerCommitment | null,
        isLocalDemo: false,
      })),
    ];
  }, [demoCommitmentsProp, demoLocalCommitments, isLive, liveCommitments]);

  const completedCount = displayCommitments.filter((c) => c.completed).length;
  const dayBlocks = snapshot?.note?.blocks ?? [];

  // Craft CollectionView items (notes + commitments)
  const noteIdByCollectionId = useMemo(() => new Map<string, string>(), []);
  const collectionItems = useMemo<CollectionItem[]>(() => {
    noteIdByCollectionId.clear();
    const spaceName = activeSpace?.name ?? "当前空间";
    const noteItems: CollectionItem[] = Object.values(notes)
      .filter((n) => !spaceId || n.spaceId === spaceId)
      .map((n) => {
        const cid = `col_note_${n.id}`;
        noteIdByCollectionId.set(cid, n.id);
        return {
          id: cid,
          groupId: "doc",
          title: n.title,
          topic: n.blocks.find((b) => b.kind === "paragraph")?.content.slice(0, 40) ?? "",
          creator: spaceName,
          status: "done",
          updatedLabel: n.updatedAtLabel,
        };
      });

    const todoItems: CollectionItem[] = displayCommitments.map((c) => ({
      id: `col_todo_${c.id}`,
      groupId: "todo",
      title: c.title,
      topic: c.owner === "mine" ? "我来跟进" : "对方跟进",
      creator: c.dueLabel || "今天",
      status: c.completed ? "done" : "todo",
      updatedLabel: c.dueLabel,
    }));

    return [...noteItems, ...todoItems, ...extraCollectionItems];
  }, [activeSpace?.name, displayCommitments, extraCollectionItems, noteIdByCollectionId, notes, spaceId]);

  // [M3] Persist to real daemon in live mode; clear local state on space change
  const handleAddCollectionItem = (draft: Omit<CollectionItem, "id">) => {
    const cleanTitle = draft.title.trim();
    if (!cleanTitle) return;
    if (isLive) {
      if (draft.groupId === "todo" && spaceId) {
        void w3aClient
          .createCommitment({
            spaceId,
            direction: "owed_by_me",
            status: "accepted",
            title: cleanTitle,
          })
          .then((res) => {
            setLiveCommitments((prev) => [res.commitment, ...prev]);
            onNotify(`已添加待办「${cleanTitle}」。`);
          })
          .catch((err) => onNotify(describeDaemonError(err, "添加待办失败")));
        return;
      }
      if (onCreateQuickNote) {
        void onCreateQuickNote(cleanTitle, spaceId || undefined);
      }
      return;
    }

    const isTodo = draft.groupId === "todo";
    const newItem: CollectionItem = {
      id: `col_new_${Date.now().toString(36)}`,
      groupId: isTodo ? "todo" : "doc",
      title: cleanTitle,
      topic: isTodo ? "我来跟进" : "刚刚新建",
      creator: activeSpace?.name ?? "当前空间",
      status: "todo",
      updatedLabel: "刚刚",
    };
    setExtraCollectionItems((prev) => [newItem, ...prev]);
  };

  return (
    <div
      data-secondary-view="feed"
      data-today-view=""
      className="flex flex-1 min-h-0 flex-col overflow-y-auto bg-card-tray"
    >
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-6 sm:px-7 sm:py-8">
        {/* Minimalist Craft Today Header — ONLY Today + date + subtle ··· */}
        <header className="flex items-baseline justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-baseline gap-2.5">
            <h1 className="wb-page-title">Today</h1>
            <span className="text-sm text-muted-foreground tabular-nums">
              {formatDateHeading(selectedDate)}
            </span>
          </div>

          <Menu.Root>
            <Menu.Trigger
              render={
                <IconButton size="sm" variant="ghost" aria-label="今日更多选项" data-today-more-btn="">
                  <Icon name="more-horizontal" size="xs" />
                </IconButton>
              }
            />
            <Menu.Portal>
              <Menu.Content align="end" sideOffset={6} className="w-44">
                <Menu.Item
                  leading={<Icon name="pin" size="xs" />}
                  onSelect={() => setPinDialogOpen(true)}
                >
                  添加小组件…
                </Menu.Item>
                <Menu.Item
                  leading={<Icon name="layers" size="xs" />}
                  onSelect={() => setCollectionOpen((v) => !v)}
                >
                  {collectionOpen ? "隐藏下方合集" : "展开下方合集"}
                </Menu.Item>
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>
        </header>

        {errorMsg ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-xl border border-danger-border bg-danger-bg px-4 py-2.5 text-xs text-danger-text"
          >
            <span>{errorMsg}</span>
            <Button size="sm" variant="ghost" onClick={() => void loadDayDetail(selectedDate)}>
              重试
            </Button>
          </div>
        ) : null}

        {/* Two-column Craft Today: Solid White Paper + Compact Chinese Calendar */}
        <div className="flex flex-col-reverse gap-5 lg:flex-row lg:items-start">
          <section
            aria-label="今日待办与随笔"
            data-today-paper=""
            className="flex min-w-0 flex-1 flex-col gap-6 rounded-2xl border border-border-hairline bg-card p-5 shadow-xs sm:p-7"
          >
            {/* Quiet Commitments Checklist */}
            <div className="flex flex-col gap-2.5" data-today-commitments="">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  待办
                  {displayCommitments.length > 0 ? (
                    <span className="ml-1.5 tabular-nums opacity-80">
                      {completedCount}/{displayCommitments.length}
                    </span>
                  ) : null}
                </span>
                <button
                  type="button"
                  data-today-add-todo-trigger=""
                  onClick={() => setAddingTodoOwner((prev) => (prev ? null : "mine"))}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <Icon name="plus" size="xs" />
                  <span>添加待办</span>
                </button>
              </div>

              {displayCommitments.length > 0 ? (
                <div className="flex flex-col gap-2">
                  {displayCommitments.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-start justify-between gap-3 rounded-lg px-1 py-0.5 text-sm transition-colors hover:bg-muted/35"
                    >
                      <Checkbox
                        checked={item.completed}
                        disabled={item.released}
                        onCheckedChange={() => {
                          if (item.liveRecord) {
                            void handleToggleLiveCommitment(item.liveRecord);
                          } else if (item.isLocalDemo) {
                            setDemoLocalCommitments((prev) =>
                              prev.map((c) =>
                                c.id === item.id ? { ...c, completed: !c.completed } : c,
                              ),
                            );
                          } else {
                            onToggleDemoCommitment(item.id);
                          }
                        }}
                        label={
                          <span
                            className={
                              item.completed ? "line-through opacity-55" : "text-foreground"
                            }
                          >
                            {item.title}
                          </span>
                        }
                      />
                      <span className="shrink-0 pt-0.5 text-xs text-muted-foreground">
                        {item.owner === "theirs" ? "待对方 · " : ""}
                        {item.dueLabel}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="m-0 text-xs text-muted-foreground">今天还没有安排待办。</p>
              )}

              {/* On-demand inline input — zero permanent clutter */}
              {addingTodoOwner ? (
                <div className="mt-1 flex flex-wrap items-center gap-2 rounded-xl bg-muted/40 p-2">
                  <div className="min-w-0 flex-1">
                    <Input
                      size="sm"
                      value={todoDraft}
                      onValueChange={setTodoDraft}
                      placeholder={
                        addingTodoOwner === "mine" ? "写下要做的事…" : "写下等待对方跟进的事…"
                      }
                      aria-label="新增待办事项"
                      data-today-add-todo-input=""
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleAddCommitment();
                        } else if (e.key === "Escape") {
                          setAddingTodoOwner(null);
                        }
                      }}
                    />
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      setAddingTodoOwner((prev) => (prev === "mine" ? "theirs" : "mine"))
                    }
                  >
                    {addingTodoOwner === "mine" ? "我来跟进" : "对方跟进"}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    loading={savingTodo}
                    disabled={todoDraft.trim().length === 0}
                    onClick={() => void handleAddCommitment()}
                  >
                    添加
                  </Button>
                </div>
              ) : null}
            </div>

            {/* Frameless Craft Daily Note */}
            <div
              aria-label="今日随笔"
              data-today-quick-capture=""
              className="flex flex-col gap-3 border-t border-border-hairline pt-5"
            >
              <span className="text-xs font-medium text-muted-foreground">随笔</span>

              {loading ? (
                <p className="m-0 text-xs text-muted-foreground">正在读取…</p>
              ) : dayBlocks.length > 0 ? (
                <div className="flex flex-col gap-2.5" data-today-timeline="">
                  {dayBlocks.map((blk) => (
                    <p
                      key={blk.id}
                      data-today-note-block={blk.id}
                      className="m-0 text-[15px] leading-[1.72] text-foreground/90"
                    >
                      {blk.content}
                    </p>
                  ))}
                </div>
              ) : null}

              <div className="flex flex-col gap-2">
                <Textarea
                  variant="plain"
                  autoResize
                  maxRows={6}
                  value={quickNoteDraft}
                  onValueChange={setQuickNoteDraft}
                  placeholder="写下此刻的想法、摘录或决定，按回车保存…"
                  aria-label="今日随手记输入"
                  className="min-h-[56px] text-[15px] leading-[1.7]"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void handleQuickCapture();
                    }
                  }}
                />
                {quickNoteDraft.trim().length > 0 ? (
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      size="sm"
                      variant="primary"
                      loading={savingNote}
                      onClick={() => void handleQuickCapture()}
                    >
                      保存
                    </Button>
                  </div>
                ) : null}
              </div>
            </div>
          </section>

          <TodayCalendarBar
            todayKey={todayKey}
            selectedDate={selectedDate}
            visibleMonth={visibleMonth}
            daySummaries={daySummaries}
            onSelectDate={handleSelectDate}
            onChangeMonth={(m) => setVisibleMonth(m)}
          />
        </div>

        {/* Quiet Pinned Widgets (hidden when empty unless user opens pin dialog) */}
        {w3bClient ? (
          <TodayPinnedWidgetsSection
            connectionMode={connectionMode}
            w3bClient={w3bClient}
            activeSpace={activeSpace}
            spaces={spaces}
            hideWhenEmpty
            externalPinOpen={pinDialogOpen}
            onExternalPinOpenChange={setPinDialogOpen}
            onOpenRightTab={onOpenRightTab}
            onNotify={onNotify}
          />
        ) : null}

        {/* Single Collapsible Craft CollectionView */}
        <section aria-label="空间合集" data-today-collection="" className="flex flex-col gap-3">
          <button
            type="button"
            onClick={() => setCollectionOpen((v) => !v)}
            className="flex w-full cursor-pointer items-center justify-between gap-2 text-left"
          >
            <span className="text-sm font-semibold text-foreground">
              {activeSpace?.name ?? "当前空间"} · 合集
            </span>
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <span>{collectionOpen ? "收起" : "展开"}</span>
              <Icon name={collectionOpen ? "chevron-up" : "chevron-down"} size="xs" />
            </span>
          </button>

          {collectionOpen ? (
            <CollectionView
              title=""
              groups={COLLECTION_GROUPS}
              items={collectionItems}
              defaultTabId="by-type"
              defaultLayout="table"
              columnLabels={{ title: "条目", topic: "内容", type: "分类", creator: "来源" }}
              addPlaceholder="输入新条目名称后回车…"
              onAddItem={handleAddCollectionItem}
              onItemSelect={(item) => {
                const nid = noteIdByCollectionId.get(item.id);
                if (nid && onOpenNoteById) onOpenNoteById(nid);
              }}
            />
          ) : null}
        </section>
      </div>
    </div>
  );
}
