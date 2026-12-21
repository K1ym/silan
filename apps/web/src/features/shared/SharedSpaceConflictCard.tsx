import { useEffect, useState } from "react";
import { Columns, WarningCircle } from "@/ui/icons";
import { Button } from "@/ui/Button";
import type { SharedSpaceConflictDraftCard } from "@/lib/v05Contracts";

export type SharedSpaceConflictCardProps = {
  card: SharedSpaceConflictDraftCard;
  targetBlockId?: string;
  busy?: boolean;
  onAdoptRemote: () => Promise<void> | void;
  onKeepLocal: () => Promise<void> | void;
  onMergeSubmit: (mergedMarkdown: string) => Promise<void> | void;
};

export function buildDefaultMergedMarkdown(
  card: SharedSpaceConflictDraftCard,
  targetBlockId?: string,
): string {
  const local = card.localProposedMarkdown.trim();
  if (!targetBlockId) return local;
  const remote = card.remoteCurrentMarkdown.trim();
  if (!remote) return local;
  if (!local || remote === local) return remote;
  return `${remote}\n\n${local}`;
}

/**
 * Calm 2-column 409 `baseRevision` conflict draft card for 3–5 person shared spaces.
 */
export function SharedSpaceConflictCard({
  card,
  targetBlockId,
  busy = false,
  onAdoptRemote,
  onKeepLocal,
  onMergeSubmit,
}: SharedSpaceConflictCardProps) {
  const [editingMerge, setEditingMerge] = useState(false);
  const [mergedDraft, setMergedDraft] = useState(() => buildDefaultMergedMarkdown(card, targetBlockId));

  useEffect(() => {
    setEditingMerge(false);
    setMergedDraft(buildDefaultMergedMarkdown(card, targetBlockId));
  }, [card.noteId, card.expectedRevision, card.actualRevision, card.localProposedMarkdown, card.remoteCurrentMarkdown, targetBlockId]);

  return (
    <section
      role="region"
      aria-label="共享空间修订冲突草稿卡"
      data-shared-conflict-card="true"
      className="mt-4 rounded-card border border-line-amber bg-amber-tint p-4 text-ui text-ink"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2">
          <WarningCircle size={16} className="mt-0.5 shrink-0 text-amber" />
          <div className="min-w-0">
            <div className="font-medium text-ink">检测到同时编辑冲突 · 等待确认</div>
            <p className="mt-0.5 text-meta text-ink-2">
              你基于版本 #{card.expectedRevision} 提交的修改与远端最新修订 #{card.actualRevision} 存在差异，本地草稿已完整保留。
            </p>
          </div>
        </div>
        <span className="shrink-0 rounded-badge bg-page px-2 py-0.5 font-mono text-micro text-amber tabular-nums">
          v{card.expectedRevision} → v{card.actualRevision}
        </span>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div data-conflict-col="local" className="flex flex-col rounded-row border border-line bg-page p-3">
          <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-line-soft pb-1.5 text-meta">
            <span className="font-medium text-ink">你的本地草稿</span>
            <span className="font-mono text-micro text-ink-4">基于 v{card.expectedRevision}</span>
          </div>
          <p className="max-h-48 overflow-y-auto whitespace-pre-wrap text-meta leading-relaxed text-ink">
            {card.localProposedMarkdown || "（空草稿）"}
          </p>
        </div>

        <div data-conflict-col="remote" className="flex flex-col rounded-row border border-line bg-page p-3">
          <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-line-soft pb-1.5 text-meta">
            <span className="font-medium text-ink">远端最新修订</span>
            <span className="font-mono text-micro text-ink-4">最新 v{card.actualRevision}</span>
          </div>
          <p className="max-h-48 overflow-y-auto whitespace-pre-wrap text-meta leading-relaxed text-ink-2">
            {card.remoteCurrentMarkdown || "（远端为空）"}
          </p>
        </div>
      </div>

      {editingMerge && (
        <div className="mt-3 rounded-row border border-line bg-page p-3">
          <div className="mb-1.5 flex items-center justify-between text-meta">
            <span className="font-medium text-ink">
              {targetBlockId
                ? `合并后提交内容（将基于 v${card.actualRevision} 原位更新该段落）`
                : `增量补入内容（将基于 v${card.actualRevision} 追加为新段落，不重复远端正文）`}
            </span>
            <button
              type="button"
              onClick={() => setEditingMerge(false)}
              className="text-micro text-ink-3 hover:text-ink"
            >
              收起编辑
            </button>
          </div>
          <textarea
            value={mergedDraft}
            onChange={(e) => setMergedDraft(e.target.value)}
            aria-label="合并后的共享笔记内容"
            rows={5}
            className="w-full resize-y rounded-control border border-line bg-field p-2.5 text-ui leading-relaxed text-ink outline-none focus:border-line-strong"
          />
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-micro text-ink-3">
          <Columns size={12.5} />
          <span>按段落择一保留或合并重提，不写入杂乱冲突标记</span>
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="secondary" size="xs" disabled={busy} onClick={() => void onAdoptRemote()}>
            采用远端最新
          </Button>
          {targetBlockId && (
            <Button
              variant="secondary"
              size="xs"
              disabled={busy || !card.localProposedMarkdown.trim()}
              onClick={() => void onKeepLocal()}
            >
              以本地草稿覆盖
            </Button>
          )}
          {!editingMerge ? (
            <Button variant="primary" size="xs" disabled={busy} onClick={() => setEditingMerge(true)}>
              {targetBlockId ? `合并并以 v${card.actualRevision} 重提` : `以本地增量补入并重提 v${card.actualRevision}`}
            </Button>
          ) : (
            <Button
              variant="primary"
              size="xs"
              disabled={busy || !mergedDraft.trim()}
              onClick={() => void onMergeSubmit(mergedDraft)}
            >
              {targetBlockId ? "确认合并并重提" : "确认增量补入并重提"}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
