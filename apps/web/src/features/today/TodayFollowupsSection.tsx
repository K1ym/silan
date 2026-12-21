import { useMemo } from "react";
import { format, isSameDay } from "date-fns";
import { FollowUpList, type FollowUpItem } from "@silan/ui/ai";
import type { ActionOutcome, SpaceCommitment } from "@/types/domain";

function formatDueLabel(dueAtMs: number | undefined, todayDate: Date): { text: string; isToday: boolean } | null {
  if (!dueAtMs || !Number.isFinite(dueAtMs)) return null;
  const due = new Date(dueAtMs);
  if (isSameDay(due, todayDate)) {
    const hasTime = due.getHours() !== 0 || due.getMinutes() !== 0;
    return { text: hasTime ? `今天 ${format(due, "HH:mm")}` : "今天", isToday: true };
  }
  return { text: format(due, "M月d日"), isToday: false };
}

export interface TodayFollowupsSectionProps {
  commitments: readonly SpaceCommitment[];
  spaceNames: Record<string, string>;
  todayDate: Date;
  showCompleted: boolean;
  highlightedId?: string | null;
  onToggleShowCompleted: () => void;
  onToggleCommitment: (id: string) => Promise<ActionOutcome>;
  onOpenSpace: (spaceId: string) => void;
  onNotify: (msg: string) => void;
}

/** Thin adapter over `@silan/ui/ai` `FollowUpList`: strictly `null` when empty and not showing completed. */
export function TodayFollowupsSection({
  commitments,
  spaceNames,
  todayDate,
  showCompleted,
  highlightedId = null,
  onToggleShowCompleted,
  onToggleCommitment,
  onOpenSpace,
  onNotify,
}: TodayFollowupsSectionProps) {
  const visibleCount = showCompleted ? commitments.length : commitments.filter((c) => !c.done).length;

  const items = useMemo<FollowUpItem[]>(
    () =>
      commitments.map((c) => {
        const due = formatDueLabel(c.dueAtMs, todayDate);
        return {
          id: c.id,
          title: c.title,
          direction: c.direction === "owed_by_me" ? "mine" : "theirs",
          status: c.done ? "done" : "open",
          spaceId: c.spaceId,
          spaceName: spaceNames[c.spaceId] ?? c.spaceId,
          counterparty: c.counterparty,
          dueLabel: due?.text,
          dueToday: due?.isToday,
          disabled: c.status === "released" || c.status === "cancelled",
        };
      }),
    [commitments, spaceNames, todayDate],
  );

  if (visibleCount === 0 && !showCompleted) return null;

  return (
    <FollowUpList
      items={items}
      layout="split"
      highlightedId={highlightedId}
      showCompleted={showCompleted}
      onToggleShowCompleted={onToggleShowCompleted}
      onToggleComplete={(item) => {
        void onToggleCommitment(item.id).then((r) => {
          if (!r.ok) onNotify(r.message);
        });
      }}
      onOpenSpace={onOpenSpace}
    />
  );
}
