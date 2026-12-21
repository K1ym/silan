import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check } from "@/ui/icons";
import type { DaemonNote } from "@/api/silanTypes";
import { DynamicNoteEditor } from "@/features/notes/DynamicNoteEditor";
import {
  dailyTagForDate,
  ensureDailyNoteForDate,
  scrubDailyTextFixpoint,
} from "@/features/today/todayDailyNote";
import { Button } from "@/ui/Button";
import { EmptyStateIllustration } from "@/ui/EmptyStateIllustration";
import type { SpaceItem, SpaceNote } from "@/types/domain";

export interface TodayDailyNoteCardProps {
  selectedDateKey: string;
  todayKey: string;
  existingEntry: { space: SpaceItem; note: SpaceNote } | null;
  personalSpace: SpaceItem | null;
  onNoteSaved?: (spaceId: string, note: DaemonNote) => void;
  onCreateSpace?: () => void;
  onOpenSpace: (spaceId: string) => void;
  onNotify: (msg: string) => void;
}

/**
 * Editorial Writing Paper ("今日随手记" / "当日随手记"):
 * - Mounts real `DynamicNoteEditor` (`compact={true}`) when a `daily:YYYY-MM-DD` note exists.
 * - Renders a calm borderless `<textarea>` when no note exists yet, lazily creating via
 *   `ensureDailyNoteForDate` (dedup + mutex) on blur or save without losing draft text.
 * - Shows brand empty state when the user has zero personal spaces (zero mock data).
 */
export function TodayDailyNoteCard({
  selectedDateKey,
  todayKey,
  existingEntry,
  personalSpace,
  onNoteSaved,
  onCreateSpace,
  onOpenSpace,
  onNotify,
}: TodayDailyNoteCardProps) {
  const [draft, setDraft] = useState("");
  const [savingDates, setSavingDates] = useState<ReadonlySet<string>>(() => new Set());
  const selectedDateKeyRef = useRef(selectedDateKey);
  selectedDateKeyRef.current = selectedDateKey;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const savingDatesRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setDraft("");
    draftRef.current = "";
  }, [selectedDateKey]);

  const isToday = selectedDateKey === todayKey;
  const heading = isToday ? "今日随手记" : "当日随手记";
  const tagLabel = dailyTagForDate(selectedDateKey);
  const targetSpace = existingEntry?.space ?? personalSpace;
  const creating = savingDates.has(selectedDateKey);

  const commitDraftToDailyNote = async () => {
    const targetDateKey = selectedDateKey;
    const spaceId = personalSpace?.id;
    const submitted = draftRef.current.trim();
    if (!spaceId || !submitted || existingEntry || savingDatesRef.current.has(targetDateKey)) return;
    if (scrubDailyTextFixpoint(submitted).redactedCount > 0) {
      onNotify("检测到疑似明文凭据，已阻止写入随手记");
      return;
    }
    savingDatesRef.current.add(targetDateKey);
    setSavingDates(new Set(savingDatesRef.current));
    try {
      const created = await ensureDailyNoteForDate({
        spaceId,
        dateKey: targetDateKey,
        initialText: submitted,
      });
      onNoteSaved?.(spaceId, created);
      if (selectedDateKeyRef.current === targetDateKey && draftRef.current.trim() === submitted) {
        setDraft("");
        draftRef.current = "";
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "保存今日随手记失败");
    } finally {
      savingDatesRef.current.delete(targetDateKey);
      setSavingDates(new Set(savingDatesRef.current));
    }
  };

  return (
    <section aria-label={heading} data-module="daily_note" className="min-w-0">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-meta font-heading tracking-caps text-ink-3">{heading}</h2>
          <span className="font-mono text-micro text-ink-4">{tagLabel}</span>
        </div>

        {targetSpace && (
          <button
            type="button"
            onClick={() => onOpenSpace(targetSpace.id)}
            className="inline-flex items-center gap-1 rounded-full bg-inset px-2.5 py-0.5 text-micro text-ink-2 transition-colors hover:bg-hover-2 hover:text-ink"
          >
            <span className="max-w-36 truncate">{targetSpace.name}</span>
            <ArrowUpRight size={11} />
          </button>
        )}
      </div>

      {existingEntry ? (
        typeof window !== "undefined" ? (
          <div className="overflow-hidden rounded-drawer border border-line-soft bg-page">
            <DynamicNoteEditor
              key={`${existingEntry.space.id}:${existingEntry.note.id}`}
              spaceId={existingEntry.space.id}
              spaceName={existingEntry.space.name}
              spaceKind="personal"
              note={existingEntry.note}
              compact
              onNoteSaved={(updated) => onNoteSaved?.(existingEntry.space.id, updated)}
              onNotify={onNotify}
            />
          </div>
        ) : (
          <div
            data-daily-note-ssr="true"
            className="rounded-drawer border border-line-soft bg-page px-5 py-4"
          >
            <div className="font-display text-subhead font-heading text-ink">
              {existingEntry.note.title}
            </div>
            <div className="mt-2 space-y-1.5 text-read leading-prose text-ink-2">
              {existingEntry.note.blocks.map((block) => (
                <p key={block.id}>{block.body || block.heading || ""}</p>
              ))}
            </div>
          </div>
        )
      ) : personalSpace ? (
        <div className="flex flex-col">
          <textarea
            rows={5}
            value={draft}
            aria-label={heading}
            placeholder="今日日程清净，想到什么，随手写在这里就好…"
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => {
              if (draft.trim()) void commitDraftToDailyNote();
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                void commitDraftToDailyNote();
              }
            }}
            className="today-note-textarea min-h-36 w-full resize-none bg-transparent text-read leading-prose text-ink outline-none placeholder:text-ink-4"
          />
          <div className="mt-2 flex items-center justify-between gap-2 border-b border-line-soft pb-3">
            <span className="text-micro text-ink-4">
              {creating ? "正在保存随手记…" : "输入后失去焦点或按 ⌘S 自动写入动态笔记"}
            </span>
            {draft.trim().length > 0 && (
              <Button
                variant="secondary"
                size="xs"
                disabled={creating}
                onClick={() => void commitDraftToDailyNote()}
              >
                <Check size={12} />
                <span>保存随手记</span>
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center rounded-drawer border border-line-soft bg-canvas px-6 py-8 text-center">
          <EmptyStateIllustration kind="welcome" compact label="创建个人空间以启用随手记" />
          <p className="mt-3 text-ui font-medium text-ink">先创建一个个人空间</p>
          <p className="mt-1 max-w-80 text-meta text-ink-3">
            每日随手记仅保存在你的个人空间内（不会写入共享空间）。请在左侧空间栏新建一个个人空间后即可开始记录。
          </p>
          {onCreateSpace && (
            <Button variant="secondary" size="sm" className="mt-4" onClick={onCreateSpace}>
              创建个人空间
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
