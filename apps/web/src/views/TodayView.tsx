import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CanvasDocument, DailySnapshot, NoteDocument, Space } from "@silan/contracts";
import {
  Badge,
  Button,
  EmptyState,
  ErrorBanner,
  Icon,
  Input,
  SegmentedControl,
  SelectField,
  Textarea,
} from "@silan/ui/components";
import { SilanApiError } from "../transport/http.ts";
import { getTodayNoteByDate, upsertTodayNoteByDate } from "../transport/surface-today-api.ts";
import type { CommitmentItem, TodayWidgetItem } from "../transport/types.ts";
import { TodayCalendarSection } from "./TodayCalendarSection.tsx";
import { TodayWidgetsSection } from "./TodayWidgetsSection.tsx";

export type TodayTab = "calendar" | "followups";
type FollowupDirectionFilter = "all" | "owed_by_me" | "owed_to_me";
type DueBucket = "overdue" | "today" | "upcoming" | "done";

export interface TodayViewProps {
  readonly activeSpaceId: string | null;
  readonly hideRightRail?: boolean;
  readonly initialTab?: TodayTab;
  readonly commitments: readonly CommitmentItem[];
  readonly widgets: readonly TodayWidgetItem[];
  readonly spaces?: readonly Space[];
  readonly notesBySpace?: Readonly<Record<string, readonly NoteDocument[]>>;
  readonly canvasesBySpace?: Readonly<Record<string, readonly CanvasDocument[]>>;
  readonly onCreateCommitment: (input: { title: string; direction: "owed_by_me" | "owed_to_me" }) => Promise<void>;
  readonly onToggleCommitment: (item: CommitmentItem) => Promise<void>;
  readonly onOpenNoteById: (noteId: string) => void;
  readonly onOpenCanvasById?: (canvasId: string, spaceId: string) => void;
  readonly onToast: (msg: string) => void;
}

const DAILY_AUTOSAVE_DEBOUNCE_MS = 900;
const DAY_MS = 86_400_000;

function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function parseDateKey(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y || 2026, (m || 1) - 1, d || 1);
}

function formatMonthDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export interface CommitmentScheduleMeta {
  readonly bucket: DueBucket;
  readonly isOverdue: boolean;
  readonly dueText: string;
}

export function resolveCommitmentSchedule(item: CommitmentItem, nowMs = Date.now()): CommitmentScheduleMeta {
  const done = item.status === "fulfilled";
  const todayStart = new Date(nowMs);
  todayStart.setHours(0, 0, 0, 0);
  const startOfTodayMs = todayStart.getTime();
  const startOfTomorrowMs = startOfTodayMs + DAY_MS;

  const hasDue = typeof item.dueAtMs === "number" && Number.isFinite(item.dueAtMs) && item.dueAtMs > 0;
  if (done) {
    return {
      bucket: "done",
      isOverdue: false,
      dueText: hasDue ? `截止 ${formatMonthDay(item.dueAtMs!)}` : "已完成",
    };
  }
  if (!hasDue) {
    return { bucket: "upcoming", isOverdue: false, dueText: "待排期" };
  }
  const dueMs = item.dueAtMs!;
  const md = formatMonthDay(dueMs);
  if (dueMs < startOfTodayMs) {
    const overdueDays = Math.max(1, Math.ceil((startOfTodayMs - dueMs) / DAY_MS));
    return {
      bucket: "overdue",
      isOverdue: true,
      dueText: `截止 ${md} · 逾期 ${overdueDays} 天`,
    };
  }
  if (dueMs < startOfTomorrowMs) {
    return { bucket: "today", isOverdue: false, dueText: `今天截止 · ${md}` };
  }
  return { bucket: "upcoming", isOverdue: false, dueText: `截止 ${md}` };
}

function FollowupItemRow({
  item,
  schedule,
  onToggle,
}: {
  readonly item: CommitmentItem;
  readonly schedule: CommitmentScheduleMeta;
  readonly onToggle: (item: CommitmentItem) => Promise<void>;
}) {
  const done = item.status === "fulfilled";
  return (
    <button
      type="button"
      onClick={() => void onToggle(item)}
      className="w-full py-3 flex items-center justify-between gap-3 text-left hover:bg-surface-hover px-2.5 -mx-2.5 rounded-sm transition-colors cursor-pointer"
    >
      <div className="flex items-center gap-3 min-w-0 flex-1">
        <span
          className={`size-4 rounded-pill border flex items-center justify-center shrink-0 transition-colors ${
            done ? "bg-accent border-accent text-accent-fg" : "border-strong bg-surface"
          }`}
        >
          {done ? <Icon name="check" size="sm" strokeWidth={2} /> : null}
        </span>
        <span className={`text-ui truncate ${done ? "line-through text-ink-muted" : "text-ink"}`}>
          {item.title}
        </span>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {schedule.isOverdue ? (
          <span className="px-2 py-0.5 rounded-pill text-micro font-medium bg-danger-surface text-danger">
            已逾期
          </span>
        ) : null}
        <span
          className={`text-micro tabular-nums ${
            schedule.isOverdue
              ? "text-danger font-medium"
              : schedule.bucket === "today"
                ? "text-accent-text font-medium"
                : "text-ink-muted"
          }`}
        >
          {schedule.dueText}
        </span>
        <Badge tone="neutral" size="xs">
          {item.direction === "owed_by_me" ? "我来跟进" : "对方跟进"}
        </Badge>
      </div>
    </button>
  );
}

function FollowupBucketSection({
  title,
  tone = "neutral",
  entries,
  onToggle,
}: {
  readonly title: string;
  readonly tone?: "danger" | "accent" | "neutral";
  readonly entries: ReadonlyArray<{ readonly item: CommitmentItem; readonly schedule: CommitmentScheduleMeta }>;
  readonly onToggle: (item: CommitmentItem) => Promise<void>;
}) {
  if (entries.length === 0) return null;
  const headingColor =
    tone === "danger" ? "text-danger" : tone === "accent" ? "text-accent-text" : "text-ink-muted";
  return (
    <section aria-label={`跟进分组：${title}`} className="space-y-1.5">
      <div className="flex items-center gap-2">
        <h3 className={`text-caption font-semibold ${headingColor}`}>{title}</h3>
        <span className="text-micro text-ink-muted tabular-nums">{entries.length}</span>
      </div>
      <div className="divide-y divide-hairline border-t border-hairline">
        {entries.map(({ item, schedule }) => (
          <FollowupItemRow key={item.id} item={item} schedule={schedule} onToggle={onToggle} />
        ))}
      </div>
    </section>
  );
}

export function TodayView({
  activeSpaceId,
  initialTab,
  commitments,
  widgets,
  spaces,
  notesBySpace,
  canvasesBySpace,
  onCreateCommitment,
  onToggleCommitment,
  onOpenNoteById,
  onOpenCanvasById,
  onToast,
}: TodayViewProps) {
  const [tab, setTab] = useState<TodayTab>(initialTab ?? "calendar");
  const [selectedDate, setSelectedDate] = useState(() => toDateKey(new Date()));
  const [monthExpanded, setMonthExpanded] = useState(false);
  const [loadedDate, setLoadedDate] = useState<string | null>(null);
  const [dailySnapshot, setDailySnapshot] = useState<DailySnapshot | null>(null);
  const [dailyNote, setDailyNote] = useState<NoteDocument | null>(null);
  const [dailyText, setDailyText] = useState("");
  const [savedDailyText, setSavedDailyText] = useState("");
  const [dailySaving, setDailySaving] = useState(false);
  const [lastSaveKind, setLastSaveKind] = useState<"none" | "auto" | "manual">("none");
  const [dailyError, setDailyError] = useState<string | null>(null);
  const [calendarRefreshKey, setCalendarRefreshKey] = useState(0);

  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newDirection, setNewDirection] = useState<"owed_by_me" | "owed_to_me">("owed_by_me");
  const [directionFilter, setDirectionFilter] = useState<FollowupDirectionFilter>("all");

  const activeDateRef = useRef(selectedDate);
  activeDateRef.current = selectedDate;
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveInFlightRef = useRef(false);

  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);

  const weekDates = useMemo(() => {
    const base = parseDateKey(selectedDate);
    const todayKey = toDateKey(new Date());
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowKey = toDateKey(tomorrow);
    const monday = new Date(base.getFullYear(), base.getMonth(), base.getDate() - ((base.getDay() + 6) % 7));
    const shortNames = ["日", "一", "二", "三", "四", "五", "六"];
    const fullNames = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
    return Array.from({ length: 7 }, (_, offset) => {
      const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + offset);
      const key = toDateKey(d);
      return {
        key,
        dayNum: d.getDate(),
        monthDay: `${d.getMonth() + 1}月${d.getDate()}日`,
        yearMonthLabel: `${d.getFullYear()}年${d.getMonth() + 1}月`,
        relLabel: key === todayKey ? "今天" : key === tomorrowKey ? "明天" : "",
        shortWeekday: shortNames[d.getDay()],
        weekday: fullNames[d.getDay()],
        isToday: key === todayKey,
      };
    });
  }, [selectedDate]);

  const activeDay = useMemo(() => {
    const found = weekDates.find((d) => d.key === selectedDate);
    if (found) return found;
    const d = parseDateKey(selectedDate);
    const names = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
    return {
      key: selectedDate,
      dayNum: d.getDate(),
      monthDay: `${d.getMonth() + 1}月${d.getDate()}日`,
      yearMonthLabel: `${d.getFullYear()}年${d.getMonth() + 1}月`,
      relLabel: "",
      shortWeekday: names[d.getDay()]!.slice(-1),
      weekday: names[d.getDay()]!,
      isToday: selectedDate === toDateKey(new Date()),
    };
  }, [selectedDate, weekDates]);

  const clearAutoSaveTimer = useCallback(() => {
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  const applyDailySnapshot = useCallback((dateKey: string, snapshot: DailySnapshot) => {
    const text = snapshot.note ? snapshot.note.blocks.map((b) => b.content).join("\n\n") : "";
    setDailySnapshot(snapshot);
    setDailyNote(snapshot.note);
    setDailyText(text);
    setSavedDailyText(text);
    setLastSaveKind("none");
    setLoadedDate(dateKey);
  }, []);

  const clearDailyState = useCallback((dateKey: string, err: unknown) => {
    setDailySnapshot(null);
    setDailyNote(null);
    setDailyText("");
    setSavedDailyText("");
    setLastSaveKind("none");
    setLoadedDate(dateKey);
    if (!(err instanceof SilanApiError && err.status === 404)) {
      setDailyError(err instanceof Error ? err.message : "读取每日页失败");
    }
  }, []);

  const loadDailyNote = useCallback(
    async (dateKey: string) => {
      clearAutoSaveTimer();
      setDailyError(null);
      try {
        applyDailySnapshot(dateKey, await getTodayNoteByDate(dateKey, { ensure: false }));
      } catch (err) {
        clearDailyState(dateKey, err);
      }
    },
    [applyDailySnapshot, clearAutoSaveTimer, clearDailyState],
  );

  useEffect(() => {
    let cancelled = false;
    clearAutoSaveTimer();
    setDailyError(null);
    getTodayNoteByDate(selectedDate, { ensure: false })
      .then((snapshot) => {
        if (!cancelled) applyDailySnapshot(selectedDate, snapshot);
      })
      .catch((err) => {
        if (!cancelled) clearDailyState(selectedDate, err);
      });
    return () => {
      cancelled = true;
      clearAutoSaveTimer();
    };
  }, [selectedDate, applyDailySnapshot, clearAutoSaveTimer, clearDailyState]);

  const isDailyDirty = dailyText !== savedDailyText;

  const persistDailyNote = useCallback(
    async (mode: "manual" | "auto", textToSave: string) => {
      if (saveInFlightRef.current) return;
      clearAutoSaveTimer();
      const targetDate = activeDateRef.current;
      saveInFlightRef.current = true;
      setDailySaving(true);
      setDailyError(null);
      try {
        const res = await upsertTodayNoteByDate(targetDate, {
          ...(dailyNote ? { baseRevision: dailyNote.revision } : {}),
          blocks: [{ kind: "paragraph", content: textToSave }],
        });
        if (activeDateRef.current === targetDate) {
          setDailyNote(res.note);
          setSavedDailyText(textToSave);
          setLastSaveKind(mode);
          setCalendarRefreshKey((k) => k + 1);
        }
        if (mode === "manual") {
          onToast("每日页已保存于本机");
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "未知错误";
        if (activeDateRef.current === targetDate) {
          setDailyError(msg);
        }
        if (mode === "manual") {
          onToast(`保存失败：${msg}`);
        }
      } finally {
        saveInFlightRef.current = false;
        setDailySaving(false);
      }
    },
    [clearAutoSaveTimer, dailyNote, onToast],
  );

  useEffect(() => {
    if (loadedDate !== selectedDate || !isDailyDirty || dailySaving) return;
    clearAutoSaveTimer();
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      void persistDailyNote("auto", dailyText);
    }, DAILY_AUTOSAVE_DEBOUNCE_MS);
    return clearAutoSaveTimer;
  }, [clearAutoSaveTimer, dailySaving, dailyText, isDailyDirty, loadedDate, persistDailyNote, selectedDate]);

  const handleSaveDaily = () => void persistDailyNote("manual", dailyText);

  const handleAddCommitment = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newTaskTitle.trim();
    if (!trimmed) return;
    await onCreateCommitment({ title: trimmed, direction: newDirection });
    setNewTaskTitle("");
  };

  const activeCommitments = useMemo(
    () => commitments.filter((c) => c.status !== "cancelled" && c.status !== "released"),
    [commitments],
  );
  const openCommitments = useMemo(
    () => activeCommitments.filter((c) => c.status !== "fulfilled"),
    [activeCommitments],
  );

  const scheduledEntries = useMemo(() => {
    const nowMs = Date.now();
    return activeCommitments
      .map((item) => ({ item, schedule: resolveCommitmentSchedule(item, nowMs) }))
      .sort((a, b) => {
        const aDue = a.item.dueAtMs ?? Number.MAX_SAFE_INTEGER;
        const bDue = b.item.dueAtMs ?? Number.MAX_SAFE_INTEGER;
        if (aDue !== bDue) return aDue - bDue;
        return b.item.updatedAtMs - a.item.updatedAtMs;
      });
  }, [activeCommitments]);

  const filteredEntries = useMemo(
    () =>
      directionFilter === "all"
        ? scheduledEntries
        : scheduledEntries.filter((e) => e.item.direction === directionFilter),
    [directionFilter, scheduledEntries],
  );

  const groupedFollowups = useMemo(() => {
    const overdue: Array<{ item: CommitmentItem; schedule: CommitmentScheduleMeta }> = [];
    const today: Array<{ item: CommitmentItem; schedule: CommitmentScheduleMeta }> = [];
    const upcoming: Array<{ item: CommitmentItem; schedule: CommitmentScheduleMeta }> = [];
    const done: Array<{ item: CommitmentItem; schedule: CommitmentScheduleMeta }> = [];
    for (const entry of filteredEntries) {
      if (entry.schedule.bucket === "overdue") overdue.push(entry);
      else if (entry.schedule.bucket === "today") today.push(entry);
      else if (entry.schedule.bucket === "upcoming") upcoming.push(entry);
      else done.push(entry);
    }
    return { overdue, today, upcoming, done };
  }, [filteredEntries]);

  const overviewOpenEntries = useMemo(
    () => scheduledEntries.filter((e) => e.schedule.bucket !== "done"),
    [scheduledEntries],
  );

  const overviewBuckets = useMemo(() => {
    const overdue = overviewOpenEntries.filter((e) => e.schedule.bucket === "overdue");
    const today = overviewOpenEntries.filter((e) => e.schedule.bucket === "today");
    const upcoming = overviewOpenEntries.filter((e) => e.schedule.bucket === "upcoming");
    return { overdue, today, upcoming };
  }, [overviewOpenEntries]);

  return (
    <div className="h-full w-full flex flex-col bg-surface overflow-hidden">
      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="w-full max-w-[1080px] mx-auto px-6 md:px-10 pt-8 pb-12 space-y-6">
          <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center justify-between sm:justify-start gap-3">
              <h1 className="font-editorial text-display font-semibold tracking-tight text-ink">
                今天
              </h1>
              {overviewBuckets.overdue.length > 0 ? (
                <span className="px-2 py-0.5 rounded-pill text-micro font-medium bg-danger-surface text-danger tabular-nums">
                  逾期 {overviewBuckets.overdue.length} 项
                </span>
              ) : null}
            </div>

            <div className="flex items-center justify-between sm:justify-end gap-2">
              <SegmentedControl
                ariaLabel="今天内部视图"
                value={tab}
                onValueChange={(v) => setTab(v as TodayTab)}
                options={[
                  { value: "calendar", label: "日历与今日" },
                  { value: "followups", label: "双向跟进", count: openCommitments.length },
                ]}
              />
            </div>
          </header>

          {tab === "calendar" ? (
            <div className="space-y-6">
              {/* Single Calendar Header: swaps cleanly between compact week strip and full month grid */}
              <section aria-label="日历导航" className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-caption font-medium text-ink-secondary tabular-nums">
                    {activeDay.yearMonthLabel}
                  </span>
                  <Button
                    variant="ghost"
                    size="xs"
                    aria-expanded={monthExpanded}
                    onClick={() => setMonthExpanded((v) => !v)}
                  >
                    <Icon name="calendar" size="sm" />
                    <span>{monthExpanded ? "收起月历" : "展开月历"}</span>
                  </Button>
                </div>

                {monthExpanded ? (
                  <div className="rounded-card border border-hairline bg-surface p-4">
                    <TodayCalendarSection
                      selectedDate={selectedDate}
                      onSelectDate={setSelectedDate}
                      onOpenNote={onOpenNoteById}
                      refreshKey={calendarRefreshKey}
                      onToast={onToast}
                    />
                  </div>
                ) : (
                  <nav aria-label="本周日期切换" className="grid grid-cols-7 gap-1 py-2 border-y border-hairline">
                    {weekDates.map((d) => {
                      const selected = d.key === selectedDate;
                      return (
                        <button
                          key={d.key}
                          type="button"
                          aria-pressed={selected}
                          aria-current={d.isToday ? "date" : undefined}
                          onClick={() => setSelectedDate(d.key)}
                          className="py-2 rounded-control flex flex-col items-center justify-center gap-1 cursor-pointer transition-colors hover:bg-surface-hover"
                        >
                          <span className="text-micro font-medium text-ink-muted">{d.shortWeekday}</span>
                          <span
                            className={`size-8 rounded-pill inline-flex items-center justify-center text-caption font-semibold tabular-nums transition-colors ${
                              selected
                                ? "bg-accent text-accent-fg"
                                : d.isToday
                                  ? "bg-accent-soft text-accent-text"
                                  : "text-ink"
                            }`}
                          >
                            {d.dayNum}
                          </span>
                        </button>
                      );
                    })}
                  </nav>
                )}
              </section>

              {dailyError ? (
                <ErrorBanner
                  title="每日页同步提示"
                  message={dailyError}
                  onRetry={() => void loadDailyNote(selectedDate)}
                  onDismiss={() => setDailyError(null)}
                />
              ) : null}

              <section aria-label="当日每日页" className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-baseline gap-2 min-w-0">
                    <h2 className="text-title font-semibold text-ink tracking-tight">{activeDay.monthDay}</h2>
                    {activeDay.relLabel ? (
                      <Badge tone="accent" size="xs">
                        {activeDay.relLabel}
                      </Badge>
                    ) : null}
                    <span className="text-micro text-ink-muted">{activeDay.weekday}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {dailyNote ? (
                      <Button variant="ghost" size="xs" onClick={() => onOpenNoteById(dailyNote.id)}>
                        在纸面打开
                      </Button>
                    ) : null}
                    <Button
                      variant={isDailyDirty ? "primary" : "secondary"}
                      size="xs"
                      disabled={dailySaving || !isDailyDirty}
                      onClick={handleSaveDaily}
                    >
                      {dailySaving ? "保存中…" : isDailyDirty ? "保存" : dailyNote ? "已保存" : "保存"}
                    </Button>
                  </div>
                </div>

                <Textarea
                  id="silan-daily-editor"
                  aria-label="当日每日页内容"
                  variant="ghost"
                  autoGrow
                  rows={5}
                  value={dailyText}
                  onValueChange={setDailyText}
                  placeholder="记下今天的重要事项、会面结论或临时想法…"
                  textareaClassName="px-0 text-body"
                />

                {dailySaving ||
                dailyNote ||
                isDailyDirty ||
                ((dailySnapshot?.distilledMemories?.length ?? 0) > 0 ||
                  (dailySnapshot?.wikiUpdates?.length ?? 0) > 0) ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-micro text-ink-muted">
                    <span>
                      {dailySaving
                        ? "正在自动保存于本机…"
                        : dailyNote
                          ? isDailyDirty
                            ? `第 ${dailyNote.revision} 版 · 待保存`
                            : lastSaveKind === "auto"
                              ? `第 ${dailyNote.revision} 版 · 已自动保存于本机`
                              : `第 ${dailyNote.revision} 版`
                          : isDailyDirty
                            ? "待自动保存"
                            : ""}
                    </span>
                    {(dailySnapshot?.distilledMemories?.length ?? 0) > 0 ||
                    (dailySnapshot?.wikiUpdates?.length ?? 0) > 0 ? (
                      <span className="tabular-nums">
                        {[
                          (dailySnapshot?.distilledMemories?.length ?? 0) > 0
                            ? `当日记忆 ${dailySnapshot!.distilledMemories.length} 条`
                            : "",
                          (dailySnapshot?.wikiUpdates?.length ?? 0) > 0
                            ? `知识整理 ${dailySnapshot!.wikiUpdates.length} 次`
                            : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </section>

              {overviewOpenEntries.length > 0 ? (
                <section aria-label="今日待跟进" className="pt-4 border-t border-hairline space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-caption font-semibold text-ink">待处理跟进</h2>
                    <button
                      type="button"
                      onClick={() => setTab("followups")}
                      className="text-micro font-medium text-accent-text hover:underline cursor-pointer"
                    >
                      全部 {openCommitments.length} 项
                    </button>
                  </div>
                  <div className="space-y-4">
                    <FollowupBucketSection
                      title="已逾期"
                      tone="danger"
                      entries={overviewBuckets.overdue}
                      onToggle={onToggleCommitment}
                    />
                    <FollowupBucketSection
                      title="今天"
                      tone="accent"
                      entries={overviewBuckets.today}
                      onToggle={onToggleCommitment}
                    />
                    <FollowupBucketSection
                      title="之后"
                      entries={overviewBuckets.upcoming.slice(0, 4)}
                      onToggle={onToggleCommitment}
                    />
                  </div>
                </section>
              ) : null}

              <TodayWidgetsSection
                activeSpaceId={activeSpaceId}
                initialWidgets={widgets}
                spaces={spaces}
                notesBySpace={notesBySpace}
                canvasesBySpace={canvasesBySpace}
                onOpenNoteById={onOpenNoteById}
                onOpenCanvasById={onOpenCanvasById}
                onToast={onToast}
              />
            </div>
          ) : (
            <div className="space-y-6">
              <form onSubmit={(e) => void handleAddCommitment(e)} className="flex flex-col sm:flex-row gap-2">
                <div className="flex-1 min-w-0">
                  <Input
                    aria-label="新增跟进事项"
                    value={newTaskTitle}
                    onValueChange={setNewTaskTitle}
                    placeholder="新增一项跟进事项…"
                  />
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <div className="flex-1 sm:w-32">
                    <SelectField
                      ariaLabel="跟进归属"
                      value={newDirection}
                      onValueChange={(v) => setNewDirection(v as "owed_by_me" | "owed_to_me")}
                      options={[
                        { value: "owed_by_me", label: "我来跟进" },
                        { value: "owed_to_me", label: "对方跟进" },
                      ]}
                    />
                  </div>
                  <Button type="submit" variant="primary" size="md">
                    添加
                  </Button>
                </div>
              </form>

              <div className="flex items-center justify-between gap-2">
                <SegmentedControl
                  ariaLabel="按归属筛选跟进"
                  value={directionFilter}
                  onValueChange={(v) => setDirectionFilter(v as FollowupDirectionFilter)}
                  options={[
                    { value: "all", label: "全部", count: activeCommitments.length },
                    {
                      value: "owed_by_me",
                      label: "我来跟进",
                      count: activeCommitments.filter((c) => c.direction === "owed_by_me").length,
                    },
                    {
                      value: "owed_to_me",
                      label: "对方跟进",
                      count: activeCommitments.filter((c) => c.direction === "owed_to_me").length,
                    },
                  ]}
                />
              </div>

              {groupedFollowups.overdue.length === 0 &&
              groupedFollowups.today.length === 0 &&
              groupedFollowups.upcoming.length === 0 &&
              groupedFollowups.done.length === 0 ? (
                <div className="rounded-card border border-hairline bg-surface">
                  <EmptyState compact icon="checkCircle" title="当前暂无跟进事项" />
                </div>
              ) : (
                <div className="space-y-6">
                  <FollowupBucketSection
                    title="已逾期"
                    tone="danger"
                    entries={groupedFollowups.overdue}
                    onToggle={onToggleCommitment}
                  />
                  <FollowupBucketSection
                    title="今天"
                    tone="accent"
                    entries={groupedFollowups.today}
                    onToggle={onToggleCommitment}
                  />
                  <FollowupBucketSection
                    title="之后"
                    entries={groupedFollowups.upcoming}
                    onToggle={onToggleCommitment}
                  />
                  <FollowupBucketSection
                    title="已完成"
                    entries={groupedFollowups.done}
                    onToggle={onToggleCommitment}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
