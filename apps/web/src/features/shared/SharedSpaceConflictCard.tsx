import { buildDefaultMergedMarkdown, SharedConflictCard } from "@silan/ui/workspace";
import type { SharedSpaceConflictDraftCard } from "@/lib/v05Contracts";

export { buildDefaultMergedMarkdown };

export type SharedSpaceConflictCardProps = {
  card: SharedSpaceConflictDraftCard;
  targetBlockId?: string;
  busy?: boolean;
  onAdoptRemote: () => Promise<void> | void;
  onKeepLocal: () => Promise<void> | void;
  onMergeSubmit: (mergedMarkdown: string) => Promise<void> | void;
};

/**
 * Thin domain wrapper over `@silan/ui/workspace` `SharedConflictCard` for 409 `baseRevision` conflicts.
 */
export function SharedSpaceConflictCard({
  card,
  targetBlockId,
  busy = false,
  onAdoptRemote,
  onKeepLocal,
  onMergeSubmit,
}: SharedSpaceConflictCardProps) {
  return (
    <SharedConflictCard
      card={card}
      targetBlockId={targetBlockId}
      busy={busy}
      actionLabels={{
        adoptRemote: "采用远端最新",
        keepLocal: "以本地草稿覆盖",
      }}
      onAdoptRemote={onAdoptRemote}
      onKeepLocal={targetBlockId ? onKeepLocal : undefined}
      onMergeSubmit={onMergeSubmit}
    />
  );
}
