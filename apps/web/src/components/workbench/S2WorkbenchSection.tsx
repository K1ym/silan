import { useMemo } from "react";
import { GitDiff } from "@/ui/icons";
import { SpaceWorktreeFallbackControl } from "@/features/space/SpaceWorktreeFallbackControl";
import { useS2BatchesQuery } from "@/hooks/useV05DomainQueries";
import type { BatchCoEditManifest } from "@/lib/v05Contracts";
import type { SpaceItem } from "@/types/domain";
import { S2BatchConfirmCard } from "@/ui/ai/S2BatchConfirmCard";

function sortBatches(batches: readonly BatchCoEditManifest[]): BatchCoEditManifest[] {
  return [...batches].sort((a, b) => {
    const aWaiting = a.status === "staged" ? 0 : 1;
    const bWaiting = b.status === "staged" ? 0 : 1;
    if (aWaiting !== bWaiting) return aWaiting - bWaiting;
    return b.updatedAtMs - a.updatedAtMs;
  });
}

/**
 * Lazy S2 Co-Edit Batch & Code-Space Worktree/Fallback Section mounted inside
 * `ExecutionSurface` Overview tab only (0 cold-boot queries when workbench is closed).
 */
export function S2WorkbenchSection({
  spaceId,
  space = null,
  onNotify,
}: {
  spaceId: string | null;
  space?: SpaceItem | null;
  onNotify?: (msg: string) => void;
}) {
  const batchesQuery = useS2BatchesQuery(spaceId, { enabled: Boolean(spaceId) });

  const orderedBatches = useMemo(
    () => sortBatches(batchesQuery.data ?? []).slice(0, 5),
    [batchesQuery.data],
  );
  const waitingCount = useMemo(
    () => orderedBatches.filter((b) => b.status === "staged").length,
    [orderedBatches],
  );

  return (
    <>
      {spaceId && (
        <section className="px-4 py-4" aria-label="批量共改与原子撤回">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-meta font-medium text-ink-3">
              <GitDiff size={13.5} className={waitingCount > 0 ? "text-amber" : "text-ink-3"} />
              <span>批量共改与撤回</span>
            </span>
            <span className="font-mono text-micro text-ink-3 tabular-nums">
              {waitingCount > 0
                ? `${waitingCount} 项等待确认`
                : `${orderedBatches.length} 项记录`}
            </span>
          </div>

          {batchesQuery.isError && (
            <p className="mb-2 text-meta text-red">
              批量共改记录读取失败（{batchesQuery.error instanceof Error ? batchesQuery.error.message : "未知错误"}）。
            </p>
          )}

          {orderedBatches.length > 0 ? (
            <div className="flex flex-col gap-2">
              {orderedBatches.map((batch) => (
                <S2BatchConfirmCard
                  key={batch.batchId}
                  spaceId={spaceId}
                  batch={batch}
                  compact
                  onNotify={onNotify}
                />
              ))}
            </div>
          ) : (
            <p className="text-meta text-ink-3">
              {batchesQuery.isLoading ? "正在读取近期批量共改记录…" : "当前空间暂无批量共改记录。"}
            </p>
          )}
        </section>
      )}

      <SpaceWorktreeFallbackControl space={space} onNotify={onNotify} />
    </>
  );
}
