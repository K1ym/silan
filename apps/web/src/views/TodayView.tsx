import { useEffect, useMemo, useState } from "react";
import type { NoteDocument } from "@silan/contracts";
import {
  Button,
  Calendar,
  FloatingSidePanel,
  Icon,
  SegmentedControl,
  SelectField,
} from "@silan/ui";
import { silanApi, type CommitmentItem, type TodayWidgetItem } from "../transport/api.ts";
import { RightRailPortal } from "./RightRailPortal.tsx";

type TodayTab = "calendar" | "followups";

export interface TodayViewProps {
  readonly activeSpaceId: string | null;
  readonly hideRightRail?: boolean;
  readonly commitments: readonly CommitmentItem[];
  readonly widgets: readonly TodayWidgetItem[];
  readonly onCreateCommitment: (input: { title: string; direction: "owed_by_me" | "owed_to_me" }) => Promise<void>;
  readonly onToggleCommitment: (item: CommitmentItem) => Promise<void>;
  readonly onOpenNoteById: (noteId: string) => void;
  readonly onToast: (msg: string) => void;
}

function toDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseDateKey(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y || 2026, (m || 1) - 1, d || 1);
}

export function TodayView({
  hideRightRail = false,
  commitments,
  widgets,
  onCreateCommitment,
  onToggleCommitment,
  onOpenNoteById,
  onToast,
}: TodayViewProps) {
  const [tab, setTab] = useState<TodayTab>("calendar");
  const [selectedDate, setSelectedDate] = useState(() => toDateKey(new Date()));
  const [dailyNote, setDailyNote] = useState<NoteDocument | null>(null);
  const [dailyText, setDailyText] = useState("");
  const [savedDailyText, setSavedDailyText] = useState("");
  const [dailySaving, setDailySaving] = useState(false);
  const [calendarPanelOpen, setCalendarPanelOpen] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1280 : true,
  );

  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newDirection, setNewDirection] = useState<"owed_by_me" | "owed_to_me">("owed_by_me");

  const weekDates = useMemo(() => {
    const base = parseDateKey(selectedDate);
    const todayKey = toDateKey(new Date());
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowKey = toDateKey(tomorrow);
    // Monday-first 7-day Craft Calendar strip around selectedDate
    const mondayOffset = (base.getDay() + 6) % 7;
    const monday = new Date(base.getFullYear(), base.getMonth(), base.getDate() - mondayOffset);
    const shortNames = ["日", "一", "二", "三", "四", "五", "六"];
    const fullNames = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
    const list: Array<{
      key: string;
      dayNum: number;
      monthDay: string;
      relLabel: string;
      shortWeekday: string;
      weekday: string;
      isToday: boolean;
    }> = [];
    for (let offset = 0; offset < 7; offset += 1) {
      const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + offset);
      const key = toDateKey(d);
      list.push({
        key,
        dayNum: d.getDate(),
        monthDay: `${d.getMonth() + 1}月${d.getDate()}日`,
        relLabel: key === todayKey ? "今天" : key === tomorrowKey ? "明天" : "",
        shortWeekday: shortNames[d.getDay()],
        weekday: fullNames[d.getDay()],
        isToday: key === todayKey,
      });
    }
    return list;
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
      relLabel: "",
      shortWeekday: names[d.getDay()].slice(-1),
      weekday: names[d.getDay()],
      isToday: selectedDate === toDateKey(new Date()),
    };
  }, [selectedDate, weekDates]);

  useEffect(() => {
    let cancelled = false;
    silanApi
      .getTodayNote(selectedDate, false)
      .then((res) => {
        if (cancelled) return;
        const text = res.note ? res.note.blocks.map((b) => b.content).join("\n\n") : "";
        setDailyNote(res.note);
        setDailyText(text);
        setSavedDailyText(text);
      })
      .catch(() => {
        if (!cancelled) {
          setDailyNote(null);
          setDailyText("");
          setSavedDailyText("");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDate]);

  const isDailyDirty = dailyText !== savedDailyText;

  const handleSaveDaily = async () => {
    setDailySaving(true);
    try {
      const res = await silanApi.saveTodayNote(selectedDate, {
        ...(dailyNote ? { baseRevision: dailyNote.revision } : {}),
        blocks: [{ kind: "paragraph", content: dailyText }],
      });
      setDailyNote(res.note);
      setSavedDailyText(dailyText);
      onToast("每日页已保存于本机");
    } catch (err) {
      onToast(`保存失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setDailySaving(false);
    }
  };

  const handleAddCommitment = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newTaskTitle.trim();
    if (!trimmed) return;
    await onCreateCommitment({ title: trimmed, direction: newDirection });
    setNewTaskTitle("");
  };

  const myFollowups = commitments.filter((c) => c.direction === "owed_by_me");
  const awaitingOthers = commitments.filter((c) => c.direction === "owed_to_me");
  const openCount = commitments.filter(
    (c) => c.status !== "fulfilled" && c.status !== "cancelled" && c.status !== "released",
  ).length;

  return (
    <div className="h-full w-full flex bg-surface md:bg-studio overflow-hidden">
      {/* Center Stage: Floating Pure-White Card on Desktop, Full-Bleed on Mobile */}
      <div className="flex-1 min-w-0 h-full px-0 md:p-3 flex">
        <div className="flex-1 min-h-0 overflow-y-auto rounded-none md:rounded-card bg-surface md:shadow-[var(--shadow-paper)]">
          <div className="max-w-[900px] mx-auto px-4 sm:px-8 pt-6 sm:pt-8 pb-24 md:pb-32 space-y-6">
            <header className="space-y-3 sm:space-y-0 sm:flex sm:items-center sm:justify-between sm:gap-3">
              <div className="flex items-center justify-between sm:justify-start gap-3">
                <h1 className="text-display font-semibold tracking-tight text-ink">今天</h1>
                <div className="flex sm:hidden items-center gap-2 shrink-0">
                  {!hideRightRail ? (
                    <button
                      type="button"
                      aria-label="切换月历"
                      onClick={() => setCalendarPanelOpen((v) => !v)}
                      className="size-10 rounded-pill text-ink-secondary hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
                    >
                      <Icon name="calendar" size="md" />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    aria-label="写每日页"
                    onClick={() => {
                      setTab("calendar");
                      window.setTimeout(() => document.getElementById("silan-daily-editor")?.focus(), 40);
                    }}
                    className="size-10 rounded-pill bg-recessed text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <Icon name="plus" size="md" strokeWidth={2} />
                  </button>
                </div>
              </div>
              <div className="flex items-center justify-between sm:justify-end gap-2">
                <SegmentedControl
                  ariaLabel="今天内部视图"
                  value={tab}
                  onValueChange={setTab}
                  options={[
                    { value: "calendar", label: "每日页", ariaLabel: "日历与每日页" },
                    { value: "followups", label: "跟进", ariaLabel: "双向跟进", count: openCount },
                  ]}
                />
                {!hideRightRail ? (
                  <button
                    type="button"
                    aria-label="切换日历浮动面板"
                    onClick={() => setCalendarPanelOpen((v) => !v)}
                    className={`hidden sm:inline-flex size-8 rounded-sm items-center justify-center transition-colors cursor-pointer shrink-0 ${
                      calendarPanelOpen ? "bg-surface-active text-ink" : "text-ink-secondary hover:text-ink hover:bg-surface-hover"
                    }`}
                  >
                    <Icon name="calendar" size="md" />
                  </button>
                ) : null}
              </div>
            </header>

            {tab === "calendar" ? (
              <div className="space-y-6">
                {/* Craft Calendar Horizontal 7-Day Date Strip */}
                <div
                  role="tablist"
                  aria-label="本周日期切换"
                  className="grid grid-cols-7 gap-1 py-2 border-b border-hairline"
                >
                  {weekDates.map((d) => {
                    const selected = d.key === selectedDate;
                    return (
                      <button
                        key={d.key}
                        type="button"
                        role="tab"
                        aria-selected={selected}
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
                </div>

                {/* Borderless Pure-White Daily Writing Flow + Clear Norman Save Feedback */}
                <section aria-label="当日每日页" className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-baseline gap-2 min-w-0">
                      <h2 className="text-title font-semibold text-ink tracking-tight">{activeDay.monthDay}</h2>
                      {activeDay.relLabel ? (
                        <span className="text-micro font-medium text-accent-text">{activeDay.relLabel}</span>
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
                        variant={isDailyDirty ? "primary" : "ghost"}
                        size="xs"
                        disabled={dailySaving || !isDailyDirty}
                        onClick={() => void handleSaveDaily()}
                      >
                        {dailySaving ? "保存中…" : isDailyDirty ? "保存" : dailyNote ? "已保存" : "保存"}
                      </Button>
                    </div>
                  </div>

                  <textarea
                    id="silan-daily-editor"
                    value={dailyText}
                    onChange={(e) => setDailyText(e.target.value)}
                    rows={5}
                    placeholder="记下今天的重要事项、会面结论或临时想法…"
                    className="w-full bg-transparent text-body text-ink placeholder:text-ink-muted outline-none resize-none field-sizing-content"
                  />

                  <div className="text-micro text-ink-muted">
                    {dailyNote
                      ? isDailyDirty
                        ? `第 ${dailyNote.revision} 版 · 有未保存改动`
                        : `第 ${dailyNote.revision} 版 · 已存于本机`
                      : "新每日页 · 输入后点击保存"}
                  </div>
                </section>

                {/* Inline Open Follow-Ups Preview */}
                {myFollowups.filter((c) => c.status !== "fulfilled").length > 0 ? (
                  <section aria-label="今日待跟进" className="pt-4 border-t border-hairline space-y-2">
                    <div className="flex items-center justify-between">
                      <h3 className="text-caption font-semibold text-ink-muted">待处理跟进</h3>
                      <button
                        type="button"
                        onClick={() => setTab("followups")}
                        className="text-micro font-medium text-accent-text hover:underline cursor-pointer"
                      >
                        全部 {openCount} 项
                      </button>
                    </div>
                    <div className="divide-y divide-hairline">
                      {myFollowups
                        .filter((c) => c.status !== "fulfilled")
                        .slice(0, 4)
                        .map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => void onToggleCommitment(item)}
                            className="w-full py-3 flex items-center gap-3 text-left hover:bg-surface-hover px-2 -mx-2 rounded-sm transition-colors cursor-pointer"
                          >
                            <span className="size-5 rounded-pill border border-strong bg-surface shrink-0" />
                            <span className="text-ui text-ink flex-1 truncate">{item.title}</span>
                          </button>
                        ))}
                    </div>
                  </section>
                ) : null}

                {/* Pinned Personal Tools — Clean 2-Column Grid */}
                {widgets.length > 0 ? (
                  <section aria-label="常用工具" className="pt-4 border-t border-hairline space-y-3">
                    <h3 className="text-caption font-semibold text-ink-muted">常用工具</h3>
                    <div className="grid grid-cols-2 gap-3">
                      {widgets.slice(0, 4).map((w) => (
                        <button
                          key={w.id}
                          type="button"
                          onClick={() => w.noteId && onOpenNoteById(w.noteId)}
                          className="p-3 rounded-control bg-recessed text-left hover:bg-surface-hover transition-colors cursor-pointer flex items-center justify-between gap-2 min-w-0"
                        >
                          <div className="min-w-0">
                            <div className="text-caption font-medium text-ink truncate">{w.title}</div>
                            {w.summary ? (
                              <div className="text-micro text-ink-muted truncate mt-1">{w.summary}</div>
                            ) : null}
                          </div>
                          <Icon name="arrowRight" size="sm" className="text-ink-muted shrink-0" />
                        </button>
                      ))}
                    </div>
                  </section>
                ) : null}
              </div>
            ) : (
              <div className="space-y-6">
                <form onSubmit={(e) => void handleAddCommitment(e)} className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={newTaskTitle}
                    onChange={(e) => setNewTaskTitle(e.target.value)}
                    placeholder="新增一项跟进事项…"
                    className="flex-1 min-w-0 h-10 px-3 rounded-control bg-recessed text-ui text-ink placeholder:text-ink-muted outline-none focus:ring-1 focus:ring-accent focus:bg-surface"
                  />
                  <div className="flex items-center gap-2 shrink-0">
                    <div className="flex-1 sm:w-[128px]">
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
                    <Button type="submit" variant="solid" size="md">
                      添加
                    </Button>
                  </div>
                </form>

                <div className="space-y-6">
                  <section className="space-y-2">
                    <h2 className="text-caption font-semibold text-ink-muted">我来跟进（{myFollowups.length}）</h2>
                    {myFollowups.length === 0 ? (
                      <p className="text-caption text-ink-muted py-3">暂无我来跟进事项</p>
                    ) : (
                      <div className="divide-y divide-hairline border-t border-hairline">
                        {myFollowups.map((item) => {
                          const done = item.status === "fulfilled";
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => void onToggleCommitment(item)}
                              className="w-full py-3 flex items-center gap-3 text-left hover:bg-surface-hover px-2 -mx-2 rounded-sm transition-colors cursor-pointer"
                            >
                              <span
                                className={`size-5 rounded-pill border flex items-center justify-center shrink-0 transition-colors ${
                                  done ? "bg-accent border-accent text-accent-fg" : "border-strong bg-surface"
                                }`}
                              >
                                {done ? <Icon name="check" size="sm" strokeWidth={2} /> : null}
                              </span>
                              <span className={`text-ui flex-1 ${done ? "line-through text-ink-muted" : "text-ink"}`}>
                                {item.title}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  <section className="space-y-2">
                    <h2 className="text-caption font-semibold text-ink-muted">对方跟进（{awaitingOthers.length}）</h2>
                    {awaitingOthers.length === 0 ? (
                      <p className="text-caption text-ink-muted py-3">暂无等待对方跟进事项</p>
                    ) : (
                      <div className="divide-y divide-hairline border-t border-hairline">
                        {awaitingOthers.map((item) => {
                          const done = item.status === "fulfilled";
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => void onToggleCommitment(item)}
                              className="w-full py-3 flex items-center gap-3 text-left hover:bg-surface-hover px-2 -mx-2 rounded-sm transition-colors cursor-pointer"
                            >
                              <span
                                className={`size-5 rounded-pill border flex items-center justify-center shrink-0 transition-colors ${
                                  done ? "bg-accent border-accent text-accent-fg" : "border-strong bg-surface"
                                }`}
                              >
                                {done ? <Icon name="check" size="sm" strokeWidth={2} /> : null}
                              </span>
                              <span className={`text-ui flex-1 ${done ? "line-through text-ink-muted" : "text-ink"}`}>
                                {item.title}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </section>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Desktop Detached Floating Right Calendar & Follow-Up Companion Panel (Portaled to Column 3) */}
      <RightRailPortal>
        <FloatingSidePanel
          open={calendarPanelOpen && !hideRightRail}
          onOpenChange={setCalendarPanelOpen}
          title="月历与跟进"
          width="sm"
        >
        <div className="h-full overflow-y-auto p-4 space-y-6">
          <div className="flex items-center justify-between">
            <span className="text-caption font-semibold text-ink">月历</span>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => setSelectedDate(toDateKey(new Date()))}
            >
              回到今天
            </Button>
          </div>
          <Calendar
            selected={parseDateKey(selectedDate)}
            onSelect={(d) => {
              if (d) setSelectedDate(toDateKey(d));
            }}
          />
          <div className="pt-4 border-t border-hairline space-y-2">
            <div className="flex items-center justify-between text-caption">
              <span className="font-semibold text-ink">待跟进</span>
              <span className="text-micro text-ink-muted">{openCount} 项</span>
            </div>
            {commitments.filter((c) => c.status !== "fulfilled").slice(0, 4).map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => void onToggleCommitment(c)}
                className="w-full rounded-sm bg-recessed hover:bg-surface-hover p-3 text-left text-caption text-ink transition-colors cursor-pointer"
              >
                <div className="line-clamp-2">{c.title}</div>
                <div className="text-micro text-ink-muted mt-1">
                  {c.direction === "owed_by_me" ? "我来跟进" : "对方跟进"}
                </div>
              </button>
            ))}
          </div>
        </div>
        </FloatingSidePanel>
      </RightRailPortal>
    </div>
  );
}
