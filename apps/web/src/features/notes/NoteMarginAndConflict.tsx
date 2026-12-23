import { useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { Check, WarningCircle, X } from "@/ui/icons";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import { silanClient } from "@/api/silanClient";
import { editSharedSpaceNote } from "@/api/sharedSpacesApi";
import type { DaemonMarginNote, DaemonNote, DaemonNoteConflictDiff } from "@/api/silanTypes";
import { submitNoteEditBatches, type NoteEditBatchPayload } from "@/features/notes/noteBlockDiff";
import { SharedSpaceConflictCard } from "@/features/shared/SharedSpaceConflictCard";
import type { SharedSpaceConflictDraftCard } from "@/lib/v05Contracts";

export type NoteConflictState = {
  message: string;
  actualRevision?: number;
  conflicts: DaemonNoteConflictDiff[];
  sharedConflictCard?: SharedSpaceConflictDraftCard;
  targetBlockId?: string;
};

export async function submitDynamicNoteBatches(
  spaceKind: "personal" | "shared" | undefined,
  spaceId: string,
  noteId: string,
  batches: readonly NoteEditBatchPayload[],
  title?: string,
): Promise<DaemonNote | null> {
  if (spaceKind === "shared" && batches.length === 1 && batches[0].operations.length === 1) {
    const op = batches[0].operations[0];
    if ((op.op === "update" || op.op === "insert") && op.kind !== "surface" && op.content.trim().length > 0) {
      const targetBlockId = op.op === "update" ? op.blockId : undefined;
      const cleanTitle = (batches[0].title ?? title)?.trim();
      try {
        const res = await editSharedSpaceNote(spaceId, noteId, {
          baseRevision: batches[0].baseRevision,
          ...(targetBlockId ? { blockId: targetBlockId } : {}),
          content: op.content,
          ...(cleanTitle ? { title: cleanTitle } : {}),
        });
        return res.note;
      } catch (err) {
        if (targetBlockId && err && typeof err === "object") {
          (err as { __targetBlockId?: string }).__targetBlockId = targetBlockId;
        }
        throw err;
      }
    }
  }
  return submitNoteEditBatches((spId, nId, payload) => silanClient.editNote(spId, nId, payload), spaceId, noteId, batches);
}

export function NoteMarginNotesPopover({
  marginNotes, busy, onAccept, onDismiss, onLocateBlock, onHoverBlock,
}: {
  marginNotes: readonly DaemonMarginNote[];
  busy: boolean;
  onAccept: (mn: DaemonMarginNote) => Promise<void>;
  onDismiss: (mn: DaemonMarginNote) => Promise<void>;
  onLocateBlock?: (blockId: string) => void;
  onHoverBlock?: (blockId: string | null) => void;
}) {
  const [open, setOpen] = useState(false);

  if (marginNotes.length === 0) return null;

  return (
    <Popover.Root open={open} onOpenChange={(next) => { setOpen(next); if (!next) onHoverBlock?.(null); }}>
      <Popover.Trigger className="inline-flex h-7 items-center gap-1.5 rounded-control bg-amber-tint px-2.5 text-meta font-medium text-amber transition-opacity hover:opacity-90">
        <SilanUiIcon name="margin-note" size={13} />
        <span className="tabular-nums">{marginNotes.length} 条边注</span>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Positioner side="bottom" align="end" sideOffset={8} className="z-40">
          <Popover.Popup className="mat-glass-chrome anim-pop-in w-80 max-w-[90vw] rounded-card p-3">
            <div className="mb-2 flex items-center justify-between border-b border-line-soft pb-2">
              <span className="text-ui font-medium text-ink">纸边边注</span>
              <Popover.Close
                aria-label="关闭边注列表"
                className="flex size-6 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink"
              >
                <X size={13} />
              </Popover.Close>
            </div>
            <div className="flex max-h-72 flex-col gap-2.5 overflow-y-auto">
              {marginNotes.map((mn) => (
                <div
                  key={mn.id}
                  onMouseEnter={() => onHoverBlock?.(mn.blockId)}
                  onMouseLeave={() => onHoverBlock?.(null)}
                  className="rounded-row border border-line-soft bg-page p-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-ui font-medium text-ink">{mn.title}</div>
                    {mn.blockId && onLocateBlock && (
                      <button
                        type="button"
                        onClick={() => { onLocateBlock(mn.blockId!); setOpen(false); }}
                        className="shrink-0 rounded-control px-1.5 py-0.5 text-micro text-accent-ink transition-colors hover:bg-accent-tint"
                      >
                        定位段落
                      </button>
                    )}
                  </div>
                  <p className="mt-1 text-meta leading-relaxed text-ink-2">{mn.body}</p>
                  {mn.evidenceQuote && (
                    <p className="mt-1 border-l-2 border-line-amber pl-2 text-micro text-ink-3">依据：{mn.evidenceQuote}</p>
                  )}
                  <div className="mt-2 flex items-center justify-end gap-1.5">
                    <button type="button" disabled={busy} onClick={() => void onDismiss(mn)} className="h-6.5 rounded-control px-2 text-micro text-ink-3 transition-colors hover:bg-hover hover:text-ink disabled:opacity-40">
                      暂不需要
                    </button>
                    <button type="button" disabled={busy} onClick={() => void onAccept(mn)} className="inline-flex h-6.5 items-center gap-1 rounded-control bg-ink px-2 text-micro font-medium text-surface transition-opacity hover:opacity-90 disabled:opacity-40">
                      <Check size={11} weight="bold" />
                      <span>采纳为新段落</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function NoteConflictBanner({
  conflict, busy, onReplayMine, onAdoptLatest, onAppendAsNewBlocks, onResolveShared,
}: {
  conflict: NoteConflictState;
  busy: boolean;
  onReplayMine: () => Promise<void>;
  onAdoptLatest: () => Promise<void>;
  onAppendAsNewBlocks: () => Promise<void>;
  onResolveShared?: (content: string) => Promise<void>;
}) {
  if (conflict.sharedConflictCard) {
    const card = conflict.sharedConflictCard;
    return (
      <SharedSpaceConflictCard
        card={card}
        targetBlockId={conflict.targetBlockId}
        busy={busy}
        onAdoptRemote={onAdoptLatest}
        onKeepLocal={() => (onResolveShared ? onResolveShared(card.localProposedMarkdown) : onReplayMine())}
        onMergeSubmit={(merged) => (onResolveShared ? onResolveShared(merged) : onReplayMine())}
      />
    );
  }
  return (
    <div role="alert" className="mt-4 rounded-card border border-line-amber bg-amber-tint p-3.5 text-ui text-ink">
      <div className="flex items-start gap-2">
        <WarningCircle size={16} className="mt-0.5 shrink-0 text-amber" />
        <div className="min-w-0 flex-1">
          <div className="font-medium text-ink">
            发现并发修订冲突{conflict.actualRevision ? `（最新为 v${conflict.actualRevision}）` : ""}
          </div>
          <p className="mt-0.5 text-meta text-ink-2">你的本地草稿已完整保留，未发生覆盖。请选择以下任一恢复方式：</p>
        </div>
      </div>

      {conflict.conflicts.length > 0 && (
        <div className="mt-3 flex flex-col gap-2">
          {conflict.conflicts.slice(0, 4).map((c) => (
            <div key={`${c.blockId}-${c.kind}`} className="grid gap-2 rounded-row bg-page p-2.5 text-meta sm:grid-cols-2">
              <div>
                <div className="text-micro font-medium text-ink-4">你的本地改动</div>
                <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap text-ink">{c.attemptedContent ?? "（已删除或移动）"}</p>
              </div>
              <div className="border-t border-line-soft pt-2 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-2.5">
                <div className="text-micro font-medium text-ink-4">最新修订</div>
                <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap text-ink-2">{c.currentContent ?? c.reason}</p>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy} onClick={() => void onReplayMine()} className="h-7 rounded-control bg-ink px-2.5 text-meta font-medium text-surface transition-opacity hover:opacity-90 disabled:opacity-40">
          保留我的改动并重放
        </button>
        <button type="button" disabled={busy} onClick={() => void onAdoptLatest()} className="h-7 rounded-control bg-surface px-2.5 text-meta font-medium text-ink shadow-hairline transition-colors hover:bg-hover disabled:opacity-40">
          采用最新修订
        </button>
        <button type="button" disabled={busy} onClick={() => void onAppendAsNewBlocks()} className="h-7 rounded-control bg-surface px-2.5 text-meta text-ink-2 shadow-hairline transition-colors hover:bg-hover hover:text-ink disabled:opacity-40">
          将冲突内容存为新段落块
        </button>
      </div>
    </div>
  );
}
