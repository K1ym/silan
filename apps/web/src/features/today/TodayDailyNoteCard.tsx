import { useEffect, useRef, useState } from "react";
import { TodayDayCard, type TodayDayEntry } from "@silan/ui/workspace";
import type { DaemonNote } from "@/api/silanTypes";
import { DynamicNoteEditor } from "@/features/notes/DynamicNoteEditor";
import { ensureDailyNoteForDate, scrubDailyTextFixpoint } from "@/features/today/todayDailyNote";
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
 * Connected Today daily-note container over `@silan/ui/workspace` `TodayDayCard`:
 * mounts `DynamicNoteEditor` (`compact`) when a daily note exists (or SSR fallback),
 * and lazily creates/scrubs drafts via `ensureDailyNoteForDate` when absent.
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

  const editorSlot =
    existingEntry && typeof window !== "undefined" ? (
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
    ) : undefined;

  const ssrEntries: TodayDayEntry[] | undefined =
    existingEntry && typeof window === "undefined"
      ? existingEntry.note.blocks.map((block) => ({
          id: block.id,
          text: block.body,
          heading: block.heading,
        }))
      : undefined;

  return (
    <TodayDayCard
      selectedDateKey={selectedDateKey}
      todayKey={todayKey}
      targetSpace={targetSpace ? { id: targetSpace.id, name: targetSpace.name, monogram: targetSpace.monogram } : null}
      hasPersonalSpace={Boolean(personalSpace)}
      editorSlot={editorSlot}
      existingNoteTitle={existingEntry && !editorSlot ? (existingEntry.note.title || `${selectedDateKey} 随手记`) : undefined}
      entries={ssrEntries}
      draft={draft}
      onDraftChange={setDraft}
      saving={creating}
      onSubmitDraft={commitDraftToDailyNote}
      onOpenSpace={onOpenSpace}
      onCreateSpace={onCreateSpace}
    />
  );
}
