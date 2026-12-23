import type { DaemonNote, DaemonNoteConflictDiff } from "@/api/silanTypes";
import { normalizeDaemonBlock, type CanonicalNoteBlock } from "@/features/notes/noteBlockAdapter";
import { buildEditNoteBatches, type NoteEditBatchPayload } from "@/features/notes/noteBlockDiff";
import { findProtectedSurfaceMutations } from "@/features/notes/noteSurfaceGuard";

export type NoteReplayBaseSnapshot = {
  revision: number;
  blocks: readonly CanonicalNoteBlock[];
  title?: string;
  tags?: readonly string[];
  /** Explicit `false` indicates lossy fallback blocks that cannot prove conflict-replay safety. */
  reliable?: boolean;
};

export type ConflictReplayMeta = {
  title?: string;
  tags?: readonly string[];
  base?: NoteReplayBaseSnapshot;
};

export type ConflictReplayBlockedReason =
  | "missing_base"
  | "unreliable_base"
  | "same_block_conflict"
  | "title_conflict"
  | "tags_conflict"
  | "order_conflict"
  | "anchor_conflict"
  | "surface_mutation_blocked";

export class NoteConflictReplayBlockedError extends Error {
  readonly reason: ConflictReplayBlockedReason;
  readonly latestDoc: DaemonNote;
  readonly conflicts: DaemonNoteConflictDiff[];
  constructor(
    reason: ConflictReplayBlockedReason,
    message: string,
    latestDoc: DaemonNote,
    conflicts: DaemonNoteConflictDiff[],
  ) {
    super(message);
    this.name = "NoteConflictReplayBlockedError";
    this.reason = reason;
    this.latestDoc = latestDoc;
    this.conflicts = conflicts;
  }
}

export type ConflictReplayPlan =
  | {
      status: "ready";
      batches: NoteEditBatchPayload[];
      mergedBlocks: CanonicalNoteBlock[];
      mergedTitle: string;
      mergedTags: string[];
    }
  | {
      status: "noop";
      batches: [];
      mergedBlocks: CanonicalNoteBlock[];
      mergedTitle: string;
      mergedTags: string[];
    }
  | {
      status: "blocked";
      reason: ConflictReplayBlockedReason;
      message: string;
      conflicts: DaemonNoteConflictDiff[];
      batches: [];
    };

const normLevel = (b: Pick<CanonicalNoteBlock, "kind" | "headingLevel">): number | null =>
  b.kind === "heading" ? Math.min(6, Math.max(1, b.headingLevel ?? 2)) : null;

export function sameBlockPayload(a: CanonicalNoteBlock, b: CanonicalNoteBlock): boolean {
  return (
    a.kind === b.kind &&
    normLevel(a) === normLevel(b) &&
    a.content === b.content &&
    (a.sourceRef ?? undefined) === (b.sourceRef ?? undefined)
  );
}

const sameStringList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

const hasDuplicateBlockIds = (blocks: readonly CanonicalNoteBlock[]): boolean =>
  new Set(blocks.map((b) => b.id)).size !== blocks.length;

function blocked(
  reason: ConflictReplayBlockedReason,
  message: string,
  conflicts: DaemonNoteConflictDiff[],
): ConflictReplayPlan {
  return { status: "blocked", reason, message, conflicts, batches: [] };
}

function buildMissingBaseConflicts(
  latestDoc: DaemonNote,
  latestBlocks: readonly CanonicalNoteBlock[],
  localBlocks: readonly CanonicalNoteBlock[],
  meta?: ConflictReplayMeta,
): DaemonNoteConflictDiff[] {
  const localById = new Map(localBlocks.map((b) => [b.id, b]));
  const conflicts: DaemonNoteConflictDiff[] = [];
  for (const remote of latestBlocks) {
    const local = localById.get(remote.id);
    if (!local) {
      conflicts.push({
        blockId: remote.id,
        kind: "added",
        currentAuthor: remote.author,
        currentContent: remote.content,
        reason: "缺少编辑基线，无法确认该远端区块是否属于并发新增",
      });
    } else if (!sameBlockPayload(remote, local)) {
      conflicts.push({
        blockId: remote.id,
        kind: "modified",
        currentAuthor: remote.author,
        currentContent: remote.content,
        attemptedContent: local.content,
        reason: "缺少编辑基线，无法确认该区块是否存在同块并发改动",
      });
    }
  }
  const cleanTitle = meta?.title?.trim();
  if (cleanTitle && cleanTitle !== latestDoc.title) {
    conflicts.push({
      blockId: latestDoc.id,
      kind: "modified",
      currentContent: latestDoc.title,
      attemptedContent: cleanTitle,
      reason: "缺少标题编辑基线，已保留双方标题",
    });
  }
  if (conflicts.length === 0) {
    conflicts.push({
      blockId: latestDoc.id,
      kind: "revision_stale",
      reason: "缺少可靠编辑基线，无法证明冲突重放安全",
    });
  }
  return conflicts;
}

/**
 * Without a base snapshot, only a pure insertion of non-surface blocks where every block in
 * `latestDoc` remains verbatim unchanged in its exact relative order (and title/tags unchanged)
 * can be proven not to overwrite or delete remote blocks.
 */
function planWithoutBase(
  latestDoc: DaemonNote,
  latestBlocks: readonly CanonicalNoteBlock[],
  localBlocks: readonly CanonicalNoteBlock[],
  meta?: ConflictReplayMeta,
): ConflictReplayPlan {
  const cleanTitle = meta?.title?.trim();
  const titleDiffers = Boolean(cleanTitle && cleanTitle !== latestDoc.title);
  const tagsDiffers = Boolean(meta?.tags && !sameStringList(meta.tags, latestDoc.tags));
  if (titleDiffers || tagsDiffers) {
    return blocked(
      "missing_base",
      "缺少可靠编辑基线，无法安全重放标题或标签改动，已保留双方内容",
      buildMissingBaseConflicts(latestDoc, latestBlocks, localBlocks, meta),
    );
  }

  const localIndexById = new Map(localBlocks.map((b, i) => [b.id, i]));
  const latestIds = new Set(latestBlocks.map((b) => b.id));
  let prevIdx = -1;
  for (const remote of latestBlocks) {
    const idx = localIndexById.get(remote.id);
    if (idx === undefined || idx <= prevIdx || !sameBlockPayload(remote, localBlocks[idx])) {
      return blocked(
        "missing_base",
        "缺少可靠编辑基线，无法证明重放安全，已停止并保留双方内容",
        buildMissingBaseConflicts(latestDoc, latestBlocks, localBlocks, meta),
      );
    }
    prevIdx = idx;
  }

  const inserted = localBlocks.filter((b) => !latestIds.has(b.id));
  if (inserted.length === 0) {
    return {
      status: "noop",
      batches: [],
      mergedBlocks: [...latestBlocks],
      mergedTitle: latestDoc.title,
      mergedTags: [...latestDoc.tags],
    };
  }
  if (inserted.some((b) => b.kind === "surface")) {
    return blocked("surface_mutation_blocked", "缺少可靠基线，已阻止插入未校验的结构化组件", [
      { blockId: latestDoc.id, kind: "revision_stale", reason: "无基线禁止写入 surface 块" },
    ]);
  }
  const batches = buildEditNoteBatches(latestBlocks, localBlocks, { baseRevision: latestDoc.revision });
  if (batches.some((b) => b.operations.some((op) => op.op !== "insert"))) {
    return blocked(
      "missing_base",
      "缺少可靠编辑基线，仅允许纯新增重放，已停止并保留双方内容",
      buildMissingBaseConflicts(latestDoc, latestBlocks, localBlocks, meta),
    );
  }
  return {
    status: "ready",
    batches,
    mergedBlocks: [...localBlocks],
    mergedTitle: latestDoc.title,
    mergedTags: [...latestDoc.tags],
  };
}

function validateBaseSnapshot(
  latestDoc: DaemonNote,
  latestBlocks: readonly CanonicalNoteBlock[],
  base: NoteReplayBaseSnapshot,
  meta?: ConflictReplayMeta,
): DaemonNoteConflictDiff | null {
  if (base.reliable === false) {
    return { blockId: latestDoc.id, kind: "revision_stale", reason: "当前编辑基线来自降级视图，无法证明合并安全" };
  }
  if (!Number.isInteger(base.revision) || base.revision < 1 || base.revision > latestDoc.revision) {
    return {
      blockId: latestDoc.id,
      kind: "revision_stale",
      reason: `编辑基线版本 v${String(base.revision)} 与远端最新 v${latestDoc.revision} 不兼容`,
    };
  }
  if (!Array.isArray(base.blocks) || hasDuplicateBlockIds(base.blocks)) {
    return { blockId: latestDoc.id, kind: "revision_stale", reason: "编辑基线区块列表无效或存在重复区块标识" };
  }
  if (base.revision === latestDoc.revision) {
    const blocksMatch =
      base.blocks.length === latestBlocks.length &&
      base.blocks.every((b, i) => b.id === latestBlocks[i].id && sameBlockPayload(b, latestBlocks[i]));
    const titleMatch = base.title === undefined || base.title === latestDoc.title;
    const tagsMatch = base.tags === undefined || sameStringList(base.tags, latestDoc.tags);
    if (!blocksMatch || !titleMatch || !tagsMatch) {
      return {
        blockId: latestDoc.id,
        kind: "revision_stale",
        reason: `同版本 v${latestDoc.revision} 基线内容与远端不一致，已停止重放`,
      };
    }
  }
  const cleanTitle = meta?.title?.trim();
  if (cleanTitle && cleanTitle !== latestDoc.title && base.title === undefined) {
    return {
      blockId: latestDoc.id,
      kind: "modified",
      currentContent: latestDoc.title,
      attemptedContent: cleanTitle,
      reason: "基线缺少原始标题，无法判断标题修改归属",
    };
  }
  if (meta?.tags && !sameStringList(meta.tags, latestDoc.tags) && base.tags === undefined) {
    return {
      blockId: latestDoc.id,
      kind: "revision_stale",
      reason: "基线缺少原始标签，无法判断标签修改归属",
    };
  }
  return null;
}

/**
 * Base-aware three-way conflict replay planner: compares `(base, local, latestDoc)`.
 * Replays only actual local deltas while preserving concurrent remote additions, edits,
 * deletions, title/tag updates, and untouched `surface` blocks. Stops with `status: "blocked"`
 * (zero batches) whenever safety cannot be proven.
 */
export function planConflictReplay(
  latestDoc: DaemonNote,
  localBlocks: readonly CanonicalNoteBlock[],
  meta?: ConflictReplayMeta,
): ConflictReplayPlan {
  const latestBlocks = latestDoc.blocks.map(normalizeDaemonBlock);
  if (hasDuplicateBlockIds(latestBlocks) || hasDuplicateBlockIds(localBlocks)) {
    return blocked("unreliable_base", "检测到重复区块标识，已停止重放并保留双方内容", [
      { blockId: latestDoc.id, kind: "revision_stale", reason: "区块标识不唯一" },
    ]);
  }
  if (!meta?.base) {
    return planWithoutBase(latestDoc, latestBlocks, localBlocks, meta);
  }

  const base = meta.base;
  const baseErr = validateBaseSnapshot(latestDoc, latestBlocks, base, meta);
  if (baseErr) {
    return blocked("unreliable_base", "编辑基线不可靠，已停止重放并保留双方内容", [baseErr]);
  }

  const baseBlocks = base.blocks;
  const baseById = new Map(baseBlocks.map((b) => [b.id, b]));
  const localById = new Map(localBlocks.map((b) => [b.id, b]));
  const latestById = new Map(latestBlocks.map((b) => [b.id, b]));

  // 1. Block local mutation/deletion of pre-existing surface blocks
  const surfaceConflicts: DaemonNoteConflictDiff[] = [];
  for (const baseBlock of baseBlocks) {
    if (baseBlock.kind !== "surface") continue;
    const localBlock = localById.get(baseBlock.id);
    if (!localBlock || !sameBlockPayload(baseBlock, localBlock)) {
      surfaceConflicts.push({
        blockId: baseBlock.id,
        kind: localBlock ? "modified" : "deleted",
        currentAuthor: latestById.get(baseBlock.id)?.author ?? baseBlock.author,
        currentContent: latestById.get(baseBlock.id)?.content ?? baseBlock.content,
        ...(localBlock ? { attemptedContent: localBlock.content } : {}),
        reason: "结构化组件块受无损保护，禁止经冲突重放修改或删除",
      });
    }
  }
  if (surfaceConflicts.length > 0) {
    return blocked("surface_mutation_blocked", "检测到受保护的结构化组件改动，已停止重放并保留双方内容", surfaceConflicts);
  }

  // 2. Three-way title & tags merge
  let mergedTitle = latestDoc.title;
  const cleanLocalTitle = meta.title?.trim();
  if (cleanLocalTitle && base.title !== undefined) {
    const localChangedTitle = cleanLocalTitle !== base.title;
    const remoteChangedTitle = latestDoc.title !== base.title;
    if (localChangedTitle && remoteChangedTitle && cleanLocalTitle !== latestDoc.title) {
      return blocked("title_conflict", "双方同时修改了笔记标题，已停止重放并保留双方内容", [
        {
          blockId: latestDoc.id,
          kind: "modified",
          currentContent: latestDoc.title,
          attemptedContent: cleanLocalTitle,
          reason: "本地与远端同时修改了标题",
        },
      ]);
    }
    if (localChangedTitle && !remoteChangedTitle) mergedTitle = cleanLocalTitle;
  }

  let mergedTags = [...latestDoc.tags];
  if (meta.tags !== undefined && base.tags !== undefined) {
    const localChangedTags = !sameStringList(meta.tags, base.tags);
    const remoteChangedTags = !sameStringList(latestDoc.tags, base.tags);
    if (localChangedTags && remoteChangedTags && !sameStringList(meta.tags, latestDoc.tags)) {
      return blocked("tags_conflict", "双方同时修改了笔记标签，已停止重放并保留双方内容", [
        {
          blockId: latestDoc.id,
          kind: "modified",
          currentContent: latestDoc.tags.join(", "),
          attemptedContent: meta.tags.join(", "),
          reason: "本地与远端同时修改了标签",
        },
      ]);
    }
    if (localChangedTags && !remoteChangedTags) mergedTags = [...meta.tags];
  }

  // 3. Three-way per-block existence & content merge
  const blockConflicts: DaemonNoteConflictDiff[] = [];
  const mergedById = new Map<string, CanonicalNoteBlock>();
  const survivingBaseIds = new Set<string>();
  const locallyDeletedBaseIds = new Set<string>();
  const remoteAddedIds = new Set<string>();
  const localAddedIds = new Set<string>();

  for (const baseBlock of baseBlocks) {
    const id = baseBlock.id;
    const localBlock = localById.get(id);
    const latestBlock = latestById.get(id);

    if (localBlock && latestBlock) {
      const localChanged = !sameBlockPayload(baseBlock, localBlock);
      const remoteChanged = !sameBlockPayload(baseBlock, latestBlock);
      if (localChanged && remoteChanged && !sameBlockPayload(localBlock, latestBlock)) {
        blockConflicts.push({
          blockId: id,
          kind: "modified",
          currentAuthor: latestBlock.author,
          currentContent: latestBlock.content,
          attemptedContent: localBlock.content,
          reason: "本地与远端同时修改了同一区块",
        });
      } else {
        survivingBaseIds.add(id);
        mergedById.set(id, localChanged && !remoteChanged ? localBlock : latestBlock);
      }
    } else if (!localBlock && latestBlock) {
      if (!sameBlockPayload(baseBlock, latestBlock)) {
        blockConflicts.push({
          blockId: id,
          kind: "modified",
          currentAuthor: latestBlock.author,
          currentContent: latestBlock.content,
          reason: "本地删除了远端已修改的区块",
        });
      } else {
        locallyDeletedBaseIds.add(id);
      }
    } else if (localBlock && !latestBlock) {
      if (!sameBlockPayload(baseBlock, localBlock)) {
        blockConflicts.push({
          blockId: id,
          kind: "deleted",
          attemptedContent: localBlock.content,
          reason: "本地修改了远端已删除的区块",
        });
      }
      // Otherwise untouched locally & deleted remotely -> preserve remote deletion.
    }
  }

  for (const latestBlock of latestBlocks) {
    if (baseById.has(latestBlock.id)) continue;
    const localBlock = localById.get(latestBlock.id);
    if (localBlock && !sameBlockPayload(localBlock, latestBlock)) {
      blockConflicts.push({
        blockId: latestBlock.id,
        kind: "modified",
        currentAuthor: latestBlock.author,
        currentContent: latestBlock.content,
        attemptedContent: localBlock.content,
        reason: "本地与远端新增了相同标识但内容不同的区块",
      });
    } else {
      remoteAddedIds.add(latestBlock.id);
      mergedById.set(latestBlock.id, latestBlock);
    }
  }

  for (const localBlock of localBlocks) {
    if (baseById.has(localBlock.id) || latestById.has(localBlock.id)) continue;
    localAddedIds.add(localBlock.id);
    mergedById.set(localBlock.id, localBlock);
  }

  if (blockConflicts.length > 0) {
    return blocked("same_block_conflict", "检测到同块并发冲突，已停止重放并保留双方内容", blockConflicts);
  }

  // 4. Three-way relative ordering of surviving base blocks
  const baseOrderS = baseBlocks.filter((b) => survivingBaseIds.has(b.id)).map((b) => b.id);
  const localOrderS = localBlocks.filter((b) => survivingBaseIds.has(b.id)).map((b) => b.id);
  const remoteOrderS = latestBlocks.filter((b) => survivingBaseIds.has(b.id)).map((b) => b.id);
  const localReordered = !sameStringList(localOrderS, baseOrderS);
  const remoteReordered = !sameStringList(remoteOrderS, baseOrderS);

  if (localReordered && remoteReordered && !sameStringList(localOrderS, remoteOrderS)) {
    return blocked("order_conflict", "双方同时调整了区块顺序，已停止重放并保留双方内容", [
      { blockId: latestDoc.id, kind: "modified", reason: "本地与远端同时重排了区块顺序" },
    ]);
  }
  if (localReordered && remoteAddedIds.size > 0) {
    return blocked("order_conflict", "本地重排区块期间远端新增了区块，无法确定安全顺序，已保留双方内容", [
      { blockId: latestDoc.id, kind: "modified", reason: "区块重排与远端并发新增存在位置歧义" },
    ]);
  }

  let mergedOrder: string[] = localReordered
    ? [...localOrderS]
    : latestBlocks.filter((b) => !locallyDeletedBaseIds.has(b.id)).map((b) => b.id);

  // 5. Place contiguous runs of locally-added blocks using surviving base anchors
  let idx = 0;
  while (idx < localBlocks.length) {
    if (!localAddedIds.has(localBlocks[idx].id)) {
      idx += 1;
      continue;
    }
    const start = idx;
    while (idx < localBlocks.length && localAddedIds.has(localBlocks[idx].id)) idx += 1;
    const run = localBlocks.slice(start, idx).map((b) => b.id);

    let prevBaseId: string | null = null;
    for (let j = start - 1; j >= 0; j -= 1) {
      if (baseById.has(localBlocks[j].id)) {
        prevBaseId = localBlocks[j].id;
        break;
      }
    }
    let nextBaseId: string | null = null;
    for (let j = idx; j < localBlocks.length; j += 1) {
      if (baseById.has(localBlocks[j].id)) {
        nextBaseId = localBlocks[j].id;
        break;
      }
    }

    if (prevBaseId !== null && !mergedOrder.includes(prevBaseId)) {
      return blocked("anchor_conflict", "本地新增区块的前置锚点已被远端删除，已停止重放并保留双方内容", [
        {
          blockId: run[0],
          kind: "added",
          attemptedContent: localById.get(run[0])?.content,
          reason: `前置锚点区块 '${prevBaseId}' 已被远端删除`,
        },
      ]);
    }
    if (nextBaseId !== null && !mergedOrder.includes(nextBaseId)) {
      return blocked("anchor_conflict", "本地新增区块的后置锚点已被远端删除，已停止重放并保留双方内容", [
        {
          blockId: run[0],
          kind: "added",
          attemptedContent: localById.get(run[0])?.content,
          reason: `后置锚点区块 '${nextBaseId}' 已被远端删除`,
        },
      ]);
    }

    if (prevBaseId === null && nextBaseId === null) {
      if (baseBlocks.length > 0 && remoteAddedIds.size > 0) {
        return blocked("anchor_conflict", "无法确定本地新增区块相对于远端新增区块的位置，已保留双方内容", [
          {
            blockId: run[0],
            kind: "added",
            attemptedContent: localById.get(run[0])?.content,
            reason: "基线区块全部移除且存在远端并发新增",
          },
        ]);
      }
      mergedOrder.push(...run);
    } else if (nextBaseId === null) {
      mergedOrder.push(...run);
    } else {
      const nextIdx = mergedOrder.indexOf(nextBaseId);
      if (prevBaseId !== null) {
        const prevIdx = mergedOrder.indexOf(prevBaseId);
        if (prevIdx > nextIdx) {
          return blocked("order_conflict", "远端重排改变了本地新增区块的相邻锚点顺序，已停止重放并保留双方内容", [
            {
              blockId: run[0],
              kind: "added",
              attemptedContent: localById.get(run[0])?.content,
              reason: "锚点相对顺序已被远端反转",
            },
          ]);
        }
      }
      mergedOrder.splice(nextIdx, 0, ...run);
    }
  }

  const mergedBlocks = mergedOrder.map((id) => mergedById.get(id)!);
  const batches = buildEditNoteBatches(latestBlocks, mergedBlocks, {
    baseRevision: latestDoc.revision,
    title: mergedTitle,
    prevTitle: latestDoc.title,
    tags: mergedTags,
    prevTags: latestDoc.tags,
  });

  // Final defense-in-depth: never emit update/delete against any surface block in latestDoc
  const unsafeSurfaceOps = findProtectedSurfaceMutations(latestBlocks, batches);
  if (unsafeSurfaceOps.length > 0) {
    return blocked(
      "surface_mutation_blocked",
      "重放结果会修改或删除受保护的结构化组件，已停止并保留双方内容",
      unsafeSurfaceOps.map((op) => ({
        blockId: "blockId" in op ? op.blockId : latestDoc.id,
        kind: op.op === "delete" ? "deleted" : "modified",
        reason: "禁止对 surface 区块生成更新或删除操作",
      })),
    );
  }

  if (batches.length === 0) {
    return { status: "noop", batches: [], mergedBlocks, mergedTitle, mergedTags };
  }
  return { status: "ready", batches, mergedBlocks, mergedTitle, mergedTags };
}
