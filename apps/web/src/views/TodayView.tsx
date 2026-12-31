import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CanvasDocument, DailySnapshot, NoteDocument, Space } from "@silan/contracts";
import {
  Badge, Button, EmptyState, ErrorBanner, FloatingSidePanel, Icon, Input, SelectField, Tabs, Textarea,
} from "@silan/ui/components";
import { SilanApiError } from "../transport/http.ts";
import { getTodayNoteByDate, upsertTodayNoteByDate } from "../transport/surface-today-api.ts";
import type { CommitmentItem, TodayWidgetItem } from "../transport/types.ts";
import { RightRailPortal } from "./RightRailPortal.tsx";
import { TodayCalendarSection } from "./TodayCalendarSection.tsx";
import { TodayWidgetsSection } from "./TodayWidgetsSection.tsx";

export type TodayTab = "calendar" | "followups";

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

function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function parseDateKey(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y || 2026, (m || 1) - 1, d || 1);
}

function CommitmentListSection({
  title, items, emptyIcon, emptyTitle, onToggle,
}: {
  readonly title: string;
  readonly items: readonly CommitmentItem[];
  readonly emptyIcon: "checkCircle" | "clock";
  readonly emptyTitle: string;
  readonly onToggle: (item: CommitmentItem) => Promise<void>;
}) {
  return (
    <section className="space-y-2">
      <h2 className="text-caption font-semibold text-ink-muted">{title}（{items.length}）</h2>
      {items.length === 0 ? (
        <EmptyState compact icon={emptyIcon} title={emptyTitle} />
      ) : (
        <div className="divide-y divide-hairline border-t border-hairline">
          {items.map((item) => {
            const done = item.status === "fulfilled";
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => void onToggle(item)}
                className="w-full py-3 flex items-center gap-3 text-left hover:bg-surface-hover px-2 -mx-2 rounded-sm transition-colors cursor-pointer"
              >
                <span className={`size-4 rounded-pill border flex items-center justify-center shrink-0 transition-colors ${done ? "bg-accent border-accent text-accent-fg" : "border-strong bg-surface"}`}>
                  {done ? <Icon name="check" size="sm" strokeWidth={2} /> : null}
                </span>
                <span className={`text-ui flex-1 ${done ? "line-through text-ink-muted" : "text-ink"}`}>{item.title}</span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function TodayView({
  activeSpaceId, hideRightRail = false, initialTab, commitments, widgets,
  spaces, notesBySpace, canvasesBySpace,
  onCreateCommitment, onToggleCommitment, onOpenNoteById, onOpenCanvasById, onToast,
}: TodayViewProps) {
  const [tab, setTab] = useState<TodayTab>(initialTab ?? "calendar");
  const [selectedDate, setSelectedDate] = useState(() => toDateKey(new Date()));
  const [loadedDate, setLoadedDate] = useState<string | null>(null);
  const [dailySnapshot, setDailySnapshot] = useState<DailySnapshot | null>(null);
  const [dailyNote, setDailyNote] = useState<NoteDocument | null>(null);
  const [dailyText, setDailyText] = useState("");
  const [savedDailyText, setSavedDailyText] = useState("");
  const [dailySaving, setDailySaving] = useState(false);
  const [lastSaveKind, setLastSaveKind] = useState<"none" | "auto" | "manual">("none");
  const [dailyError, setDailyError] = useState<string | null>(null);
  const [calendarRefreshKey, setCalendarRefreshKey] = useState(0);
  const [isDesktopViewport, setIsDesktopViewport] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1024 : true,
  );
  const [calendarPanelOpen, setCalendarPanelOpen] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1024 : true,
  );
  const [inlineCalendarOpen, setInlineCalendarOpen] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newDirection, setNewDirection] = useState<"owed_by_me" | "owed_to_me">("owed_by_me");

  const activeDateRef = useRef(selectedDate);
  activeDateRef.current = selectedDate;
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveInFlightRef = useRef(false);

  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia("(min-width: 1024px)");
    const syncDesktop = (matches: boolean) => {
      setIsDesktopViewport(matches);
      if (!matches) {
        setCalendarPanelOpen(false);
      }
    };
    syncDesktop(mql.matches);
    const onChange = (event: MediaQueryListEvent) => syncDesktop(event.matches);
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    }
    mql.addListener(onChange);
    return () => mql.removeListener(onChange);
  }, []);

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
      key: selectedDate, dayNum: d.getDate(), monthDay: `${d.getMonth() + 1}月${d.getDate()}日`,
      relLabel: "", shortWeekday: names[d.getDay()].slice(-1), weekday: names[d.getDay()], isToday: selectedDate === toDateKey(new Date()),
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

  const loadDailyNote = useCallback(async (dateKey: string) => {
    clearAutoSaveTimer();
    setDailyError(null);
    try {
      applyDailySnapshot(dateKey, await getTodayNoteByDate(dateKey, { ensure: false }));
    } catch (err) {
      clearDailyState(dateKey, err);
    }
  }, [applyDailySnapshot, clearAutoSaveTimer, clearDailyState]);

  useEffect(() => {
    let cancelled = false;
    clearAutoSaveTimer();
    setDailyError(null);
    getTodayNoteByDate(selectedDate, { ensure: false })
      .then((snapshot) => { if (!cancelled) applyDailySnapshot(selectedDate, snapshot); })
      .catch((err) => { if (!cancelled) clearDailyState(selectedDate, err); });
    return () => {
      cancelled = true;
      clearAutoSaveTimer();
    };
  }, [selectedDate, applyDailySnapshot, clearAutoSaveTimer, clearDailyState]);

  const isDailyDirty = dailyText !== savedDailyText;

  const persistDailyNote = useCallback(async (mode: "manual" | "auto", textToSave: string) => {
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
  }, [clearAutoSaveTimer, dailyNote, onToast]);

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

  const activeCommitments = commitments.filter((c) => c.status !== "cancelled" && c.status !== "released");
  const myFollowups = activeCommitments.filter((c) => c.direction === "owed_by_me");
  const awaitingOthers = activeCommitments.filter((c) => c.direction === "owed_to_me");
  const openCommitments = activeCommitments.filter((c) => c.status !== "fulfilled");
  const openMyFollowups = openCommitments.filter((c) => c.direction === "owed_by_me");

  const useInlineCalendar = hideRightRail || !isDesktopViewport;
  const toggleCalendar = () =>
    useInlineCalendar ? setInlineCalendarOpen((v) => !v) : setCalendarPanelOpen((v) => !v);

  return (
    <div className="h-full w-full flex bg-surface md:bg-studio overflow-hidden">
      <div className="flex-1 min-w-0 h-full px-0 md:p-3 flex">
        <div className="flex-1 min-h-0 overflow-y-auto rounded-none md:rounded-card bg-surface md:shadow-[var(--shadow-paper)]">
          <div className="max-w-[900px] mx-auto px-4 sm:px-8 pt-6 sm:pt-8 pb-28 md:pb-10 space-y-6">
            <header className="space-y-3 sm:space-y-0 sm:flex sm:items-center sm:justify-between sm:gap-3">
              <div className="flex items-center justify-between sm:justify-start gap-3">
                <h1 className="font-editorial text-display font-semibold tracking-tight text-ink">今天</h1>
                <div className="flex sm:hidden items-center gap-2 shrink-0">
                  <button type="button" aria-label="切换月历" onClick={toggleCalendar} className="size-10 rounded-pill text-ink-secondary hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer">
                    <Icon name="calendar" size="md" />
                  </button>
                  <button
                    type="button"
                    aria-label="写每日页"
                    onClick={() => { setTab("calendar"); window.setTimeout(() => document.getElementById("silan-daily-editor")?.focus(), 40); }}
                    className="size-10 rounded-pill bg-recessed text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <Icon name="plus" size="md" strokeWidth={2} />
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between sm:justify-end gap-2">
                <Tabs
                  ariaLabel="今天内部视图"
                  variant="pill"
                  size="sm"
                  value={tab}
                  onValueChange={(v) => setTab(v as TodayTab)}
                  items={[
                    { value: "calendar", label: "日历与今日" },
                    { value: "followups", label: "双向跟进", count: openCommitments.length },
                  ]}
                />
                <button
                  type="button"
                  aria-label="切换月历视图"
                  onClick={toggleCalendar}
                  className={`hidden sm:inline-flex size-8 rounded-sm items-center justify-center transition-colors cursor-pointer shrink-0 ${(useInlineCalendar ? inlineCalendarOpen : calendarPanelOpen) ? "bg-surface-active text-ink" : "text-ink-secondary hover:text-ink hover:bg-surface-hover"}`}
                >
                  <Icon name="calendar" size="md" />
                </button>
              </div>
            </header>

            {tab === "calendar" ? (
              <div className="space-y-6">
                <nav aria-label="本周日期切换" className="grid grid-cols-7 gap-1 py-2 border-b border-hairline">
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
                        <span className={`size-8 rounded-pill inline-flex items-center justify-center text-caption font-semibold tabular-nums transition-colors ${selected ? "bg-accent text-accent-fg" : d.isToday ? "bg-accent-soft text-accent-text" : "text-ink"}`}>
                          {d.dayNum}
                        </span>
                      </button>
                    );
                  })}
                </nav>

                {useInlineCalendar && inlineCalendarOpen ? (
                  <div className="p-4 rounded-control bg-recessed">
                    <TodayCalendarSection selectedDate={selectedDate} onSelectDate={setSelectedDate} onOpenNote={onOpenNoteById} refreshKey={calendarRefreshKey} onToast={onToast} />
                  </div>
                ) : null}

                {dailyError ? (
                  <ErrorBanner title="每日页同步提示" message={dailyError} onRetry={() => void loadDailyNote(selectedDate)} onDismiss={() => setDailyError(null)} />
                ) : null}

                <section aria-label="当日每日页" className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-baseline gap-2 min-w-0">
                      <h2 className="text-title font-semibold text-ink tracking-tight">{activeDay.monthDay}</h2>
                      {activeDay.relLabel ? <Badge tone="accent" size="xs">{activeDay.relLabel}</Badge> : null}
                      <span className="text-micro text-ink-muted">{activeDay.weekday}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {dailyNote ? <Button variant="ghost" size="xs" onClick={() => onOpenNoteById(dailyNote.id)}>在纸面打开</Button> : null}
                      <Button variant={isDailyDirty ? "primary" : "ghost"} size="xs" disabled={dailySaving || !isDailyDirty} onClick={handleSaveDaily}>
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

                  {dailySaving || dailyNote || isDailyDirty || (dailySnapshot && (dailySnapshot.distilledMemories.length > 0 || dailySnapshot.wikiUpdates.length > 0)) ? (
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
                      {dailySnapshot && (dailySnapshot.distilledMemories.length > 0 || dailySnapshot.wikiUpdates.length > 0) ? (
                        <span className="tabular-nums">
                          {[
                            dailySnapshot.distilledMemories.length > 0 ? `当日记忆 ${dailySnapshot.distilledMemories.length} 条` : "",
                            dailySnapshot.wikiUpdates.length > 0 ? `知识整理 ${dailySnapshot.wikiUpdates.length} 次` : "",
                          ].filter(Boolean).join(" · ")}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </section>

                {openMyFollowups.length > 0 ? (
                  <section aria-label="今日待跟进" className="pt-4 border-t border-hairline space-y-2">
                    <div className="flex items-center justify-between">
                      <h3 className="text-caption font-semibold text-ink-muted">待处理跟进</h3>
                      <button type="button" onClick={() => setTab("followups")} className="text-micro font-medium text-accent-text hover:underline cursor-pointer">
                        全部 {openCommitments.length} 项
                      </button>
                    </div>
                    <div className="divide-y divide-hairline">
                      {openMyFollowups.slice(0, 4).map((item) => (
                        <button key={item.id} type="button" onClick={() => void onToggleCommitment(item)} className="w-full py-3 flex items-center gap-3 text-left hover:bg-surface-hover px-2 -mx-2 rounded-sm transition-colors cursor-pointer">
                          <span className="size-4 rounded-pill border border-strong bg-surface shrink-0" />
                          <span className="text-ui text-ink flex-1 truncate">{item.title}</span>
                        </button>
                      ))}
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
                    <Input aria-label="新增跟进事项" value={newTaskTitle} onValueChange={setNewTaskTitle} placeholder="新增一项跟进事项…" />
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
                    <Button type="submit" variant="solid" size="md">添加</Button>
                  </div>
                </form>

                <div className="space-y-6">
                  <CommitmentListSection title="我来跟进" items={myFollowups} emptyIcon="checkCircle" emptyTitle="暂无我来跟进事项" onToggle={onToggleCommitment} />
                  <CommitmentListSection title="对方跟进" items={awaitingOthers} emptyIcon="clock" emptyTitle="暂无等待对方跟进事项" onToggle={onToggleCommitment} />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      <RightRailPortal>
        <FloatingSidePanel open={calendarPanelOpen && !useInlineCalendar} onOpenChange={setCalendarPanelOpen} title="月历与跟进" width="sm">
          <div className="h-full overflow-y-auto p-4 space-y-6">
            <TodayCalendarSection selectedDate={selectedDate} onSelectDate={setSelectedDate} onOpenNote={onOpenNoteById} refreshKey={calendarRefreshKey} compact onToast={onToast} />
            <div className="pt-4 border-t border-hairline space-y-2">
              <div className="flex items-center justify-between text-caption">
                <span className="font-semibold text-ink">待跟进</span>
                <Badge tone="neutral" size="xs" className="tabular-nums">{openCommitments.length} 项</Badge>
              </div>
              {openCommitments.length === 0 ? (
                <EmptyState compact icon="checkCircle" title="今日跟进已清空" />
              ) : (
                openCommitments.slice(0, 4).map((c) => (
                  <button key={c.id} type="button" onClick={() => void onToggleCommitment(c)} className="w-full rounded-sm bg-recessed hover:bg-surface-hover p-3 text-left text-caption text-ink transition-colors cursor-pointer">
                    <div className="line-clamp-2">{c.title}</div>
                    <div className="text-micro text-ink-muted mt-1">{c.direction === "owed_by_me" ? "我来跟进" : "对方跟进"}</div>
                  </button>
                ))
              )}
            </div>
          </div>
        </FloatingSidePanel>
      </RightRailPortal>
    </div>
  );
}
