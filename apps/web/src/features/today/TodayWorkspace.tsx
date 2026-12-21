import { useEffect, useMemo, useRef, useState } from "react";
import { format } from "date-fns";
import { zhCN } from "date-fns/locale/zh-CN";
import { ArrowRight, SlidersHorizontal } from "@/ui/icons";
import type { DaemonEffectSummary, DaemonNote } from "@/api/silanTypes";
import { formatRelativeTime } from "@/hooks/daemonMappers";
import { playSoundCue } from "@/lib/soundCues";
import type { TodayCalendarMode, TodayLayoutPrefs, TodayModuleId, TodayPrefsPort } from "@/lib/v055Contracts";
import { TodayAttentionSection } from "@/features/today/TodayAttentionSection";
import { TodayCalendarPanel } from "@/features/today/TodayCalendarPanel";
import { TodayDailyNoteCard } from "@/features/today/TodayDailyNoteCard";
import { TodayFollowupsSection } from "@/features/today/TodayFollowupsSection";
import { TodayLayoutDrawer } from "@/features/today/TodayLayoutDrawer";
import {
  appendLineToDailyNote, extractNoteActivityDates, findDailyNoteForDate,
  formatDailyDateKey, selectDefaultPersonalSpace,
} from "@/features/today/todayDailyNote";
import { createLocalTodayPrefsPort } from "@/features/today/todayPrefsPort";
import {
  eventsForDate, extractScheduleActivityDates, loadCaldavScheduleEvents, type TodayScheduleEvent,
} from "@/features/today/todaySchedule";
import { Tooltip } from "@/ui/Tooltip";
import type { ActionOutcome, MemoryConflict, SpaceCommitment, SpaceDeliberation, SpaceItem, SpaceNote } from "@/types/domain";
import { cn } from "@/lib/cn";

export interface TodayWorkspaceProps {
  spaces: SpaceItem[];
  notesBySpace: Record<string, SpaceNote[]>;
  commitments: SpaceCommitment[];
  conflicts: MemoryConflict[];
  effects?: DaemonEffectSummary[];
  delibsBySpace: Record<string, SpaceDeliberation[]>;
  daemonReady?: boolean;
  commitJump?: { id: string; nonce: number } | null;
  prefsPort?: TodayPrefsPort;
  onEnsureSpaceLoaded?: (spaceId: string) => Promise<void>;
  onNoteSaved?: (spaceId: string, note: DaemonNote) => void;
  onCreateSpace?: () => void;
  onToggleCommitment: (id: string) => Promise<ActionOutcome>;
  onResolveConflict: (cf: MemoryConflict, action: "adopt" | "ignore") => Promise<ActionOutcome>;
  onDecideEffect?: (effectId: string, action: "authorize" | "cancel") => Promise<ActionOutcome>;
  onOpenSpace: (spaceId: string) => void;
  onNotify: (msg: string) => void;
  todayDate?: Date;
}

export function TodayWorkspace({
  spaces, notesBySpace, commitments, conflicts, effects = [], delibsBySpace,
  daemonReady = false, commitJump = null, prefsPort, onEnsureSpaceLoaded, onNoteSaved, onCreateSpace,
  onToggleCommitment, onResolveConflict, onDecideEffect, onOpenSpace, onNotify,
  todayDate: todayDateProp,
}: TodayWorkspaceProps) {
  const port = useMemo(() => prefsPort ?? createLocalTodayPrefsPort(), [prefsPort]);
  const todayDate = useMemo(() => todayDateProp ?? new Date(), [todayDateProp]);
  const todayKey = formatDailyDateKey(todayDate);

  const [prefs, setPrefs] = useState<TodayLayoutPrefs>(() => port.load());
  const [selectedDate, setSelectedDate] = useState<Date>(() => todayDate);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [showCompleted, setShowCompleted] = useState(false);
  const [busyEffectId, setBusyEffectId] = useState<string | null>(null);
  const [snoozedIds, setSnoozedIds] = useState<Set<string>>(() => new Set());
  const [scheduleState, setScheduleState] = useState<{ connectedCount: number; events: TodayScheduleEvent[] }>({ connectedCount: 0, events: [] });
  const warmedSpaceIdsRef = useRef<Set<string>>(new Set());
  const alertedEffectIdsRef = useRef<Set<string>>(new Set());

  const selectedDateKey = formatDailyDateKey(selectedDate);
  const isToday = selectedDateKey === todayKey;
  const personalSpace = useMemo(() => selectDefaultPersonalSpace(spaces), [spaces]);
  const spaceNames = useMemo(() => Object.fromEntries(spaces.map((s) => [s.id, s.name])), [spaces]);
  const activeSpaces = useMemo(
    () => spaces.filter((s) => s.lifecycleState !== "archived").sort((a, b) => b.updatedAtMs - a.updatedAtMs).slice(0, 6),
    [spaces],
  );

  useEffect(() => {
    if (!daemonReady || !personalSpace || !onEnsureSpaceLoaded || warmedSpaceIdsRef.current.has(personalSpace.id)) return;
    warmedSpaceIdsRef.current.add(personalSpace.id);
    void onEnsureSpaceLoaded(personalSpace.id).catch(() => {});
  }, [daemonReady, personalSpace, onEnsureSpaceLoaded]);

  useEffect(() => {
    if (!daemonReady) { setScheduleState({ connectedCount: 0, events: [] }); return; }
    let alive = true;
    void loadCaldavScheduleEvents({ enabled: true }).then((res) => { if (alive) setScheduleState(res); });
    return () => { alive = false; };
  }, [daemonReady]);

  useEffect(() => {
    if (!commitJump) return;
    if (commitments.find((c) => c.id === commitJump.id)?.done) setShowCompleted(true);
  }, [commitJump, commitments]);

  const activeEffects = useMemo(
    () => effects.filter((e) => (e.state === "Proposed" || e.state === "Prepared" || e.state === "Authorized") && !snoozedIds.has(e.effectId)),
    [effects, snoozedIds],
  );
  const pendingEffects = useMemo(
    () => activeEffects.filter((e) => e.state === "Proposed" || e.state === "Prepared"),
    [activeEffects],
  );

  useEffect(() => {
    const fresh = pendingEffects.find((e) => !alertedEffectIdsRef.current.has(e.effectId));
    if (!fresh) return;
    for (const e of pendingEffects) alertedEffectIdsRef.current.add(e.effectId);
    playSoundCue("attention");
  }, [pendingEffects]);

  const flippedDelibs = useMemo(
    () => Object.values(delibsBySpace).flat().filter((d) => d.status === "flipped"),
    [delibsBySpace],
  );
  const dailyNoteEntry = useMemo(
    () => findDailyNoteForDate(notesBySpace, spaces, selectedDateKey),
    [notesBySpace, spaces, selectedDateKey],
  );
  const noteDates = useMemo(() => extractNoteActivityDates(notesBySpace, spaces), [notesBySpace, spaces]);
  const followupDates = useMemo(() => {
    const set = new Set<string>();
    for (const c of commitments) {
      if (!c.done && c.dueAtMs && Number.isFinite(c.dueAtMs)) set.add(formatDailyDateKey(new Date(c.dueAtMs)));
    }
    return set;
  }, [commitments]);
  const scheduleDates = useMemo(() => extractScheduleActivityDates(scheduleState.events), [scheduleState.events]);
  const selectedDayEvents = useMemo(() => eventsForDate(scheduleState.events, selectedDateKey), [scheduleState.events, selectedDateKey]);
  const openCommits = useMemo(() => commitments.filter((c) => !c.done), [commitments]);
  const doneCommits = useMemo(() => commitments.filter((c) => c.done), [commitments]);

  const updatePrefs = (next: TodayLayoutPrefs) => { setPrefs(next); port.save(next); };
  const handleResetPrefs = () => { setPrefs(port.reset()); onNotify("已恢复默认 Today 布局"); };
  const handleCalendarModeChange = (calendarMode: TodayCalendarMode) => updatePrefs({ ...prefs, calendarMode });

  const handleDecideEffect = async (effectId: string, action: "authorize" | "cancel"): Promise<ActionOutcome> => {
    if (!onDecideEffect || busyEffectId) return { ok: false, message: "当前无法处理该外部动作" };
    setBusyEffectId(effectId);
    try { return await onDecideEffect(effectId, action); }
    catch (err) { return { ok: false, message: err instanceof Error ? err.message : "外部动作处理失败" }; }
    finally { setBusyEffectId(null); }
  };

  const handleSnoozeEffect = (effectId: string) => {
    setSnoozedIds((cur) => new Set(cur).add(effectId));
    onNotify("已暂缓提醒，动作仍保留为等待确认状态");
  };

  const handleLogEventToNote = async (event: TodayScheduleEvent) => {
    const targetSpace = dailyNoteEntry?.space ?? personalSpace;
    if (!targetSpace) { onNotify("请先创建一个个人空间以记入随手记"); return; }
    try {
      const updated = await appendLineToDailyNote({
        spaceId: targetSpace.id,
        dateKey: selectedDateKey,
        line: `- ${event.timeLabel} ${event.title}`,
        existingNote: dailyNoteEntry?.note ?? null,
      });
      onNoteSaved?.(targetSpace.id, updated);
      onNotify(`已将「${event.title}」记入随手记`);
    } catch (err) { onNotify(err instanceof Error ? err.message : "记入随手记失败"); }
  };

  const visibleModules = useMemo(() => prefs.order.filter((id) => !prefs.hidden.includes(id)), [prefs.order, prefs.hidden]);
  const wingModules = useMemo(() => visibleModules.filter((id) => id === "calendar" || id === "recent_spaces"), [visibleModules]);
  const centerModules = useMemo(() => visibleModules.filter((id) => id === "daily_note" || id === "followups"), [visibleModules]);
  const isSplitActive = prefs.zoneLayout === "split" && wingModules.length > 0;

  const attentionCount = activeEffects.length + flippedDelibs.length + conflicts.length;
  const pulseClauses: string[] = [];
  if (scheduleState.connectedCount > 0 && selectedDayEvents.length > 0) {
    pulseClauses.push(`${selectedDayEvents[0].timeLabel} 有「${selectedDayEvents[0].title}」`);
  }
  if (attentionCount > 0) pulseClauses.push(`${attentionCount} 项需要你关注`);
  if (openCommits.length > 0) pulseClauses.push(`${openCommits.length} 项跟进进行中`);

  const renderModule = (id: TodayModuleId, inWing = false) => {
    if (id === "calendar") {
      return (
        <TodayCalendarPanel
          key="calendar" selectedDate={selectedDate} todayDate={todayDate} mode={prefs.calendarMode}
          noteDates={noteDates} followupDates={followupDates} scheduleDates={scheduleDates}
          caldavConnectedCount={scheduleState.connectedCount} selectedDayEvents={selectedDayEvents}
          onSelectDate={setSelectedDate} onChangeMode={handleCalendarModeChange}
          onLogEventToNote={(ev) => void handleLogEventToNote(ev)} compact={inWing}
        />
      );
    }
    if (id === "daily_note") {
      return (
        <TodayDailyNoteCard
          key="daily_note" selectedDateKey={selectedDateKey} todayKey={todayKey}
          existingEntry={dailyNoteEntry} personalSpace={personalSpace}
          onNoteSaved={onNoteSaved} onCreateSpace={onCreateSpace} onOpenSpace={onOpenSpace} onNotify={onNotify}
        />
      );
    }
    if (id === "followups") {
      return (
        <TodayFollowupsSection
          key="followups" commitments={commitments} spaceNames={spaceNames} todayDate={todayDate}
          showCompleted={showCompleted} highlightedId={commitJump?.id ?? null}
          onToggleShowCompleted={() => setShowCompleted((v) => !v)}
          onToggleCommitment={onToggleCommitment} onOpenSpace={onOpenSpace} onNotify={onNotify}
        />
      );
    }
    if (activeSpaces.length === 0) return null;
    return (
      <section key="recent_spaces" aria-label="活跃空间" data-module="recent_spaces" className="min-w-0">
        <h2 className="mb-2 text-meta font-heading tracking-caps text-ink-3">活跃空间</h2>
        <div className={cn("grid gap-1.5", inWing ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-2")}>
          {activeSpaces.map((sp) => (
            <button
              key={sp.id} type="button" onClick={() => onOpenSpace(sp.id)}
              className="group flex items-center gap-2.5 rounded-row px-2.5 py-2 text-left transition-colors hover:bg-hover"
            >
              <span className="flex size-6 shrink-0 items-center justify-center rounded-control bg-accent-tint font-display text-micro font-medium text-accent-ink">
                {sp.monogram}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui text-ink">{sp.name}</span>
                <span className="block truncate text-micro text-ink-4">{formatRelativeTime(sp.updatedAtMs)}</span>
              </span>
              <ArrowRight size={13} className="shrink-0 text-ink-4 opacity-0 transition-opacity group-hover:opacity-100" />
            </button>
          ))}
        </div>
      </section>
    );
  };

  return (
    <div
      data-today-workspace="true"
      className={cn(
        "flex min-h-0 flex-1 flex-col bg-page",
        isSplitActive ? "overflow-y-auto lg:flex-row lg:overflow-hidden" : "overflow-y-auto",
      )}
    >
      <div className={cn("min-w-0 flex-1", isSplitActive && "lg:min-h-0 lg:overflow-y-auto")}>
        <div className="anim-fade-up mx-auto w-full max-w-[680px] px-5 pt-7 pb-16 md:px-8 md:pt-10">
          <header className="mb-6">
            <div className="flex items-center justify-between gap-2">
              <div className="text-meta text-ink-3">
                <span>{format(selectedDate, "EEEE", { locale: zhCN })} · </span>
                <span className={isToday ? "font-medium text-accent-ink" : undefined}>
                  {isToday ? "今天" : `${selectedDate.getFullYear()}年`}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {openCommits.length === 0 && doneCommits.length > 0 && !showCompleted && (
                  <button
                    type="button" onClick={() => setShowCompleted(true)}
                    className="rounded-control px-2 py-1 text-micro text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                  >
                    查看已完成 ({doneCommits.length})
                  </button>
                )}
                <Tooltip content="自定义 Today 模块与版面">
                  <button
                    type="button" aria-label="自定义布局" aria-expanded={drawerOpen} onClick={() => setDrawerOpen(true)}
                    className="inline-flex h-7 items-center gap-1.5 rounded-control px-2.5 text-meta text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                  >
                    <SlidersHorizontal size={14} /><span>布局</span>
                  </button>
                </Tooltip>
              </div>
            </div>
            <div className="mt-1.5 flex flex-wrap items-baseline gap-3">
              <h1 className="font-display text-display font-title tracking-display leading-display text-ink tabular-nums md:text-display-lg">
                {selectedDate.getMonth() + 1}月 {selectedDate.getDate()}日
              </h1>
              {!isToday && (
                <button
                  type="button" onClick={() => setSelectedDate(todayDate)}
                  className="rounded-full bg-accent-tint px-2.5 py-0.5 text-micro font-medium text-accent-ink transition-opacity hover:opacity-90"
                >
                  回到今天
                </button>
              )}
            </div>
            {pulseClauses.length > 0 && (
              <p className="mt-2.5 flex items-center gap-2 text-ui text-ink-2">
                <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                <span>{pulseClauses.join("，")}。</span>
              </p>
            )}
          </header>

          <div className="flex flex-col gap-6">
            <TodayAttentionSection
              activeEffects={activeEffects} flippedDelibs={flippedDelibs} conflicts={conflicts}
              snoozedCount={snoozedIds.size} spaceNames={spaceNames} busyEffectId={busyEffectId}
              onRestoreSnoozed={() => setSnoozedIds(new Set())} onSnoozeEffect={handleSnoozeEffect}
              onDecideEffect={onDecideEffect ? handleDecideEffect : undefined}
              onResolveConflict={onResolveConflict} onOpenSpace={onOpenSpace} onNotify={onNotify}
            />
            {(isSplitActive ? centerModules : visibleModules).map((id) => renderModule(id, false))}
          </div>
        </div>
      </div>

      {isSplitActive && (
        <aside
          aria-label="时间与空间" data-today-wing="true"
          className="flex shrink-0 flex-col gap-6 border-t border-line-soft bg-canvas px-5 py-6 lg:min-h-0 lg:w-[274px] lg:overflow-y-auto lg:border-t-0 lg:border-l lg:py-7"
        >
          {wingModules.map((id) => renderModule(id, true))}
        </aside>
      )}

      <TodayLayoutDrawer
        open={drawerOpen} prefs={prefs}
        onChangePrefs={updatePrefs} onReset={handleResetPrefs} onClose={() => setDrawerOpen(false)}
      />
    </div>
  );
}
