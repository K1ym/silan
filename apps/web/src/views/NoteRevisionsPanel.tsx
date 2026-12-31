import { useCallback, useEffect, useMemo, useState } from "react";
import type { NoteBlockKind, NoteDocument } from "@silan/contracts";
import {
  Badge,
  Button,
  DiffView,
  EmptyState,
  ErrorBanner,
  Icon,
  Input,
  SelectField,
  type SelectFieldOption,
} from "@silan/ui/components";
import {
  extractNoteRevisionConflict,
  getNoteRevision,
  isHumanBlockProtectedError,
  listNoteBlockReferences,
  listNoteRevisions,
  restoreNoteRevision,
  type BlockCanvasReference,
  type GetNoteRevisionResponse,
  type NoteRevisionSourceKind,
  type NoteRevisionSummary,
} from "../transport/note-revisions-api.ts";

export interface NoteRevisionsPanelProps {
  readonly spaceId: string;
  readonly note: NoteDocument;
  readonly onNoteRestored?: (updatedNote: NoteDocument) => void;
  readonly onRefreshNote?: () => void | Promise<void>;
  readonly onJumpToBlock?: (blockId: string) => void;
  readonly onOpenCanvas?: (spaceId: string, canvasId: string) => void;
  readonly onToast?: (msg: string) => void;
}

const PAGE_SIZE = 20;

const SOURCE_KIND_LABELS: Readonly<Record<NoteRevisionSourceKind, string>> = {
  create: "新建",
  edit: "编辑",
  import_markdown: "导入 Markdown",
  batch_commit: "批量协作",
  batch_undo: "撤回协作",
  block_transclusion_edit: "画布实时写回",
  restore: "版本恢复",
  sync: "同步",
};

const BLOCK_KIND_LABELS: Readonly<Record<NoteBlockKind, string>> = {
  paragraph: "段落",
  heading: "标题",
  list: "清单",
  quote: "引述",
  code: "代码",
  divider: "分隔线",
  table: "表格",
  surface: "工具",
};

const CANVAS_NODE_TYPE_LABELS: Readonly<Record<BlockCanvasReference["nodeType"], string>> = {
  text: "文字卡片",
  file: "文件卡片",
  link: "链接卡片",
  group: "分组框",
};

function formatRevisionTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function localizeChangeSummary(summary: string | null | undefined): string | null {
  if (!summary) return null;
  const trimmed = summary.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === "created note" || lower === "create note") return "创建了笔记";
  if (lower === "updated note" || lower === "edited note") return "更新了笔记";
  if (lower === "imported markdown") return "导入了 Markdown";
  if (lower === "batch commit") return "批量协作更新";
  if (lower === "batch undo") return "撤回了协作改动";
  const restoreMatch = /^restored(?:\s+note)?\s+from\s+revision\s+#?(\d+)$/i.exec(trimmed);
  if (restoreMatch) return `恢复自第 ${restoreMatch[1]} 版`;
  const editOpsMatch = /^applied\s+(\d+)\s+edit\s+op(?:eration)?s?$/i.exec(trimmed);
  if (editOpsMatch) return `应用了 ${editOpsMatch[1]} 处编辑`;
  if (/^(?:updated|edited)\s+block(?:\s+from\s+canvas)?$/i.test(trimmed)) return "更新了段落内容";
  return trimmed;
}

function summarizeBlockLabel(kind: NoteBlockKind, content: string, index: number): string {
  const clean = content.replace(/\s+/g, " ").trim();
  const preview = clean.length > 28 ? `${clean.slice(0, 28)}…` : clean || "空白段落";
  return `#${index + 1} [${BLOCK_KIND_LABELS[kind]}] ${preview}`;
}

interface RestoreErrorState {
  readonly kind: "conflict" | "protected" | "generic";
  readonly message: string;
  readonly actualRevision?: number;
}

export function NoteRevisionsPanel({
  spaceId,
  note,
  onNoteRestored,
  onRefreshNote,
  onJumpToBlock,
  onOpenCanvas,
  onToast,
}: NoteRevisionsPanelProps) {
  const [revisions, setRevisions] = useState<NoteRevisionSummary[]>([]);
  const [currentRevision, setCurrentRevision] = useState<number>(note.revision);
  const [nextBeforeRevision, setNextBeforeRevision] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedRevision, setSelectedRevision] = useState<number | null>(null);
  const [detail, setDetail] = useState<GetNoteRevisionResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [confirmRestore, setConfirmRestore] = useState(false);
  const [restoreSummary, setRestoreSummary] = useState("");
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<RestoreErrorState | null>(null);

  const sortedBlocks = useMemo(
    () => [...note.blocks].sort((a, b) => a.position - b.position),
    [note.blocks],
  );
  const [selectedBlockId, setSelectedBlockId] = useState<string>(() => sortedBlocks[0]?.id ?? "");
  const [blockRefs, setBlockRefs] = useState<BlockCanvasReference[]>([]);
  const [loadingRefs, setLoadingRefs] = useState(false);
  const [refsError, setRefsError] = useState<string | null>(null);

  useEffect(() => {
    setSelectedBlockId((prev) =>
      sortedBlocks.some((b) => b.id === prev) ? prev : (sortedBlocks[0]?.id ?? ""),
    );
  }, [note.id, sortedBlocks]);

  const loadRevisionsPage = useCallback(
    async (opts?: { beforeRevision?: number; append?: boolean }) => {
      const append = opts?.append === true;
      if (append) setLoadingMore(true);
      else setLoadingList(true);
      setListError(null);
      try {
        const res = await listNoteRevisions(spaceId, note.id, {
          limit: PAGE_SIZE,
          beforeRevision: opts?.beforeRevision,
        });
        setCurrentRevision(res.currentRevision);
        setNextBeforeRevision(res.nextBeforeRevision);
        setHasMore(res.hasMore);
        setRevisions((prev) => {
          if (!append) return res.revisions;
          const seen = new Set(prev.map((r) => r.revision));
          return [...prev, ...res.revisions.filter((r) => !seen.has(r.revision))];
        });
      } catch (err) {
        setListError(err instanceof Error ? err.message : "读取版本历史失败");
      } finally {
        if (append) setLoadingMore(false);
        else setLoadingList(false);
      }
    },
    [spaceId, note.id],
  );

  useEffect(() => {
    setSelectedRevision(null);
    setDetail(null);
    setDetailError(null);
    setConfirmRestore(false);
    setRestoreError(null);
    void loadRevisionsPage();
  }, [spaceId, note.id, note.revision, loadRevisionsPage]);

  const loadRevisionDetail = useCallback(
    async (rev: number, compareTarget: number) => {
      setSelectedRevision(rev);
      setConfirmRestore(false);
      setRestoreError(null);
      setDetailError(null);
      setLoadingDetail(true);
      try {
        const res = await getNoteRevision(spaceId, note.id, rev, {
          compareTo: compareTarget,
        });
        setDetail(res);
      } catch (err) {
        setDetail(null);
        setDetailError(err instanceof Error ? err.message : "读取版本差异失败");
      } finally {
        setLoadingDetail(false);
      }
    },
    [spaceId, note.id],
  );

  const loadBlockRefs = useCallback(
    async (blockId: string) => {
      if (!blockId) {
        setBlockRefs([]);
        setRefsError(null);
        return;
      }
      setLoadingRefs(true);
      setRefsError(null);
      try {
        const res = await listNoteBlockReferences(spaceId, note.id, blockId);
        setBlockRefs(res.references);
      } catch (err) {
        setBlockRefs([]);
        setRefsError(err instanceof Error ? err.message : "读取段落画布引用失败");
      } finally {
        setLoadingRefs(false);
      }
    },
    [spaceId, note.id],
  );

  useEffect(() => {
    if (!selectedBlockId) {
      setBlockRefs([]);
      return;
    }
    void loadBlockRefs(selectedBlockId);
  }, [selectedBlockId, loadBlockRefs]);

  const handleRefreshAfterConflict = async () => {
    setRestoreError(null);
    setConfirmRestore(false);
    await onRefreshNote?.();
    await loadRevisionsPage();
  };

  const handleRestore = async () => {
    if (selectedRevision === null) return;
    setRestoring(true);
    setRestoreError(null);
    try {
      const res = await restoreNoteRevision(spaceId, note.id, selectedRevision, {
        baseRevision: note.revision,
        ...(restoreSummary.trim() ? { changeSummary: restoreSummary.trim() } : {}),
      });
      setConfirmRestore(false);
      setRestoreSummary("");
      setSelectedRevision(null);
      setDetail(null);
      onNoteRestored?.(res.note);
      onToast?.(`已恢复到第 ${res.restoredFromRevision} 版（当前第 ${res.note.revision} 版）`);
      await loadRevisionsPage();
    } catch (err) {
      const conflict = extractNoteRevisionConflict(err);
      if (conflict) {
        setRestoreError({
          kind: "conflict",
          actualRevision: conflict.actualRevision,
          message: conflict.actualRevision
            ? `文档已在别处更新至第 ${conflict.actualRevision} 版，请先刷新最新内容后再决定是否恢复。`
            : "文档在提交前已发生新改动，请先刷新最新内容后再确认恢复。",
        });
      } else if (isHumanBlockProtectedError(err)) {
        setRestoreError({
          kind: "protected",
          message: "此恢复操作会改动受保护的人类手写段落，当前权限已被安全策略拦截。",
        });
      } else {
        setRestoreError({
          kind: "generic",
          message: err instanceof Error ? err.message : "恢复此版本失败，请稍后重试",
        });
      }
    } finally {
      setRestoring(false);
    }
  };

  const blockOptions = useMemo<SelectFieldOption[]>(
    () =>
      sortedBlocks.map((b, idx) => ({
        value: b.id,
        label: summarizeBlockLabel(b.kind, b.content, idx),
      })),
    [sortedBlocks],
  );

  const handleCopyBlockText = (text: string, label = "该段落内容") => {
    void navigator.clipboard?.writeText(text);
    onToast?.(`已复制${label}`);
  };

  const diff = detail?.diff ?? null;
  const hasAnyDiff =
    diff !== null &&
    (diff.titleChanged ||
      diff.tagsChanged ||
      diff.added.length > 0 ||
      diff.removed.length > 0 ||
      diff.modified.length > 0 ||
      diff.moved.length > 0);

  return (
    <div aria-label="文档版本历史与画布引用" className="space-y-4">
      {/* Header strip */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Icon name="clock" size="sm" className="text-ink-muted shrink-0" />
          <span className="text-caption font-semibold text-ink">版本时间线</span>
          <Badge tone="neutral" size="xs" className="tabular-nums">
            当前第 {currentRevision} 版
          </Badge>
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label="刷新版本历史"
          disabled={loadingList}
          onClick={() => void loadRevisionsPage()}
        >
          <Icon name="refresh" size="sm" />
        </Button>
      </div>

      {listError ? (
        <ErrorBanner
          title="无法读取版本历史"
          message={listError}
          onRetry={() => void loadRevisionsPage()}
        />
      ) : loadingList && revisions.length === 0 ? (
        <p className="text-caption text-ink-muted py-2">正在加载版本历史…</p>
      ) : revisions.length === 0 ? (
        <EmptyState
          compact
          icon="clock"
          title="暂无历史快照"
        />
      ) : (
        <div className="space-y-2">
          <div className="divide-y divide-hairline">
            {revisions.map((item) => {
              const isSelected = selectedRevision === item.revision;
              const isCurrent = item.revision === currentRevision;
              return (
                <button
                  key={item.revision}
                  type="button"
                  onClick={() => void loadRevisionDetail(item.revision, currentRevision)}
                  className={`w-full px-3 py-2 text-left transition-colors cursor-pointer space-y-1 ${
                    isSelected
                      ? "bg-accent-soft rounded-control"
                      : "hover:bg-surface-hover"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-caption font-semibold text-ink tabular-nums">
                        v{item.revision}
                      </span>
                      <Badge tone={item.author === "silan" ? "accent" : "neutral"} size="xs">
                        {item.author === "silan" ? "Silan" : "你"}
                      </Badge>
                      <Badge tone="neutral" size="xs">
                        {SOURCE_KIND_LABELS[item.sourceKind]}
                      </Badge>
                      {isCurrent ? (
                        <Badge tone="success" size="xs">
                          当前
                        </Badge>
                      ) : null}
                    </div>
                    <span className="text-micro text-ink-muted font-mono tabular-nums shrink-0">
                      {formatRevisionTime(item.createdAtMs)}
                    </span>
                  </div>

                  <div className="text-caption text-ink truncate">{item.title}</div>

                  <div className="flex flex-wrap items-center gap-2 text-micro text-ink-muted">
                    <span className="tabular-nums">{item.blockCount} 段落</span>
                    {item.restoredFromRevision !== null ? (
                      <span className="tabular-nums">恢复自 v{item.restoredFromRevision}</span>
                    ) : null}
                    {localizeChangeSummary(item.changeSummary) ? (
                      <span className="truncate">{localizeChangeSummary(item.changeSummary)}</span>
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>

          {hasMore && nextBeforeRevision !== null ? (
            <Button
              variant="secondary"
              size="xs"
              className="w-full justify-center"
              disabled={loadingMore}
              onClick={() => void loadRevisionsPage({ beforeRevision: nextBeforeRevision, append: true })}
            >
              {loadingMore ? "加载更多中…" : "加载更早版本"}
            </Button>
          ) : null}
        </div>
      )}

      {/* Selected Revision Diff & Inline Restore */}
      {selectedRevision !== null ? (
        <section
          aria-label="版本差异详情"
          className="rounded-control bg-recessed p-3 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Icon name="gitCompare" size="sm" className="text-accent shrink-0" />
              <span className="text-caption font-semibold text-ink tabular-nums">
                第 {selectedRevision} 版对比当前
              </span>
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label="关闭差异预览"
              onClick={() => {
                setSelectedRevision(null);
                setDetail(null);
                setConfirmRestore(false);
                setRestoreError(null);
              }}
            >
              <Icon name="x" size="sm" />
            </Button>
          </div>

          {detailError ? (
            <ErrorBanner
              title="无法加载差异详情"
              message={detailError}
              onRetry={() => void loadRevisionDetail(selectedRevision, currentRevision)}
            />
          ) : loadingDetail ? (
            <p className="text-micro text-ink-muted py-2">正在比对段落差异…</p>
          ) : detail ? (
            <div className="space-y-3">
              {diff ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="neutral" size="xs" className="tabular-nums">
                    v{diff.fromRevision} → v{diff.toRevision}
                  </Badge>
                  {diff.added.length > 0 ? (
                    <Badge tone="success" size="xs" className="tabular-nums">
                      新增 {diff.added.length}
                    </Badge>
                  ) : null}
                  {diff.removed.length > 0 ? (
                    <Badge tone="danger" size="xs" className="tabular-nums">
                      移除 {diff.removed.length}
                    </Badge>
                  ) : null}
                  {diff.modified.length > 0 ? (
                    <Badge tone="confirm" size="xs" className="tabular-nums">
                      修改 {diff.modified.length}
                    </Badge>
                  ) : null}
                  {diff.moved.length > 0 ? (
                    <Badge tone="accent" size="xs" className="tabular-nums">
                      移动 {diff.moved.length}
                    </Badge>
                  ) : null}
                </div>
              ) : null}

              {diff?.titleChanged ? (
                <div className="space-y-1">
                  <div className="flex justify-end">
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => handleCopyBlockText(diff.nextTitle ?? detail.revision.title, "标题文本")}
                    >
                      <Icon name="copy" size="sm" />
                      复制标题
                    </Button>
                  </div>
                  <DiffView
                    title="标题变化"
                    before={diff.previousTitle ?? ""}
                    after={diff.nextTitle ?? detail.revision.title}
                    granularity="word"
                  />
                </div>
              ) : null}

              {diff && !hasAnyDiff ? (
                <p className="text-micro text-ink-muted">此版本与当前内容完全一致。</p>
              ) : null}

              {diff?.modified.map((item) => (
                <div key={`mod-${item.blockId}`} className="space-y-1">
                  <div className="flex justify-end">
                    <Button
                      variant="ghost"
                      size="xs"
                      aria-label={`复制修改段落 #${item.position + 1}`}
                      onClick={() => handleCopyBlockText(item.content, `段落 #${item.position + 1}`)}
                    >
                      <Icon name="copy" size="sm" />
                      复制此块
                    </Button>
                  </div>
                  <DiffView
                    title={`修改 · ${BLOCK_KIND_LABELS[item.kind]} #${item.position + 1}`}
                    before={item.previousContent}
                    after={item.content}
                    granularity="word"
                  />
                </div>
              ))}

              {diff?.added.map((item) => (
                <div key={`add-${item.blockId}`} className="rounded-sm bg-success-surface p-2 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Badge tone="success" size="xs">
                        新增 · {BLOCK_KIND_LABELS[item.kind]} #{item.position + 1}
                      </Badge>
                      <span className="text-micro text-ink-muted">
                        {item.author === "silan" ? "Silan" : "你"}
                      </span>
                    </div>
                    <Button
                      variant="ghost"
                      size="xs"
                      aria-label={`复制新增段落 #${item.position + 1}`}
                      onClick={() => handleCopyBlockText(item.content, `新增段落 #${item.position + 1}`)}
                    >
                      <Icon name="copy" size="sm" />
                      复制
                    </Button>
                  </div>
                  <p className="text-micro text-ink whitespace-pre-wrap break-words">
                    {item.content || "（空白段落）"}
                  </p>
                </div>
              ))}

              {diff?.removed.map((item) => (
                <div key={`rem-${item.blockId}`} className="rounded-sm bg-danger-surface p-2 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Badge tone="danger" size="xs">
                        移除 · {BLOCK_KIND_LABELS[item.kind]} #{item.previousPosition + 1}
                      </Badge>
                      <span className="text-micro text-ink-muted">
                        {item.author === "silan" ? "Silan" : "你"}
                      </span>
                    </div>
                    <Button
                      variant="ghost"
                      size="xs"
                      aria-label={`复制移除段落 #${item.previousPosition + 1}`}
                      onClick={() => handleCopyBlockText(item.content, `移除段落 #${item.previousPosition + 1}`)}
                    >
                      <Icon name="copy" size="sm" />
                      复制
                    </Button>
                  </div>
                  <p className="text-micro text-ink whitespace-pre-wrap break-words line-through">
                    {item.content || "（空白段落）"}
                  </p>
                </div>
              ))}

              {diff?.moved.map((item) => (
                <div key={`mov-${item.blockId}`} className="rounded-sm bg-surface p-2 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <Badge tone="accent" size="xs" className="tabular-nums">
                      位置调整 #{item.fromPosition + 1} → #{item.toPosition + 1}
                    </Badge>
                    <span className="text-micro text-ink-muted">{BLOCK_KIND_LABELS[item.kind]}</span>
                  </div>
                  <p className="text-micro text-ink-secondary truncate">{item.content}</p>
                </div>
              ))}

              {restoreError ? (
                <ErrorBanner
                  tone={restoreError.kind === "conflict" ? "confirm" : "danger"}
                  title={
                    restoreError.kind === "conflict"
                      ? "版本已更新，请先刷新"
                      : restoreError.kind === "protected"
                        ? "受保护的人类手写段落"
                        : "恢复版本失败"
                  }
                  message={restoreError.message}
                  onRetry={
                    restoreError.kind === "conflict"
                      ? () => void handleRefreshAfterConflict()
                      : undefined
                  }
                  retryLabel="刷新最新内容"
                  onDismiss={() => setRestoreError(null)}
                />
              ) : null}

              {selectedRevision !== currentRevision ? (
                !confirmRestore ? (
                  <Button
                    variant="primary"
                    size="sm"
                    className="w-full justify-center"
                    onClick={() => {
                      setConfirmRestore(true);
                      setRestoreError(null);
                    }}
                  >
                    <Icon name="undo" size="sm" />
                    恢复到此版本
                  </Button>
                ) : (
                  <div className="rounded-control bg-confirm-surface p-3 space-y-2">
                    <p className="text-micro text-confirm font-medium">
                      将基于当前第 {note.revision} 版生成一条新的恢复记录，不会丢弃历史快照。
                    </p>
                    <Input
                      aria-label="恢复说明"
                      size="sm"
                      variant="surface"
                      value={restoreSummary}
                      onValueChange={setRestoreSummary}
                      placeholder="可选：写一句恢复原因"
                    />
                    <div className="flex items-center gap-2">
                      <Button
                        variant="primary"
                        size="xs"
                        className="flex-1 justify-center"
                        disabled={restoring}
                        onClick={() => void handleRestore()}
                      >
                        {restoring ? "恢复中…" : `确认恢复至 v${selectedRevision}`}
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        disabled={restoring}
                        onClick={() => setConfirmRestore(false)}
                      >
                        取消
                      </Button>
                    </div>
                  </div>
                )
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Block Canvas References Lookup */}
      <section aria-label="段落画布引用" className="pt-4 border-t border-hairline space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Icon name="link" size="sm" className="text-ink-muted shrink-0" />
            <span className="text-caption font-semibold text-ink">段落画布引用</span>
            {blockRefs.length > 0 ? (
              <Badge tone="accent" size="xs" className="tabular-nums">
                {blockRefs.length}
              </Badge>
            ) : null}
          </div>
          {selectedBlockId ? (
            <div className="flex items-center gap-1 shrink-0">
              {onJumpToBlock ? (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => onJumpToBlock(selectedBlockId)}
                >
                  定位段落
                </Button>
              ) : null}
              <Button
                variant="ghost"
                size="icon"
                aria-label="刷新段落画布引用"
                disabled={loadingRefs}
                onClick={() => void loadBlockRefs(selectedBlockId)}
              >
                <Icon name="refresh" size="sm" />
              </Button>
            </div>
          ) : null}
        </div>

        {sortedBlocks.length === 0 ? (
          <p className="text-micro text-ink-muted">暂无段落</p>
        ) : (
          <>
            <SelectField
              ariaLabel="选择要查看画布引用的段落"
              value={selectedBlockId}
              onValueChange={setSelectedBlockId}
              options={blockOptions}
            />

            {refsError ? (
              <ErrorBanner
                title="无法读取画布引用"
                message={refsError}
                onRetry={() => void loadBlockRefs(selectedBlockId)}
              />
            ) : loadingRefs ? (
              <p className="text-micro text-ink-muted">正在查询画布引用…</p>
            ) : blockRefs.length === 0 ? (
              <p className="text-micro text-ink-muted">暂无画布引用</p>
            ) : (
              <div className="divide-y divide-hairline">
                {blockRefs.map((ref) => (
                  <div
                    key={`${ref.canvasId}-${ref.nodeId}`}
                    className="py-2 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0 space-y-1 flex-1">
                      {onOpenCanvas ? (
                        <button
                          type="button"
                          onClick={() => onOpenCanvas(ref.spaceId, ref.canvasId)}
                          className="text-caption font-medium text-ink hover:text-accent text-left truncate block w-full transition-colors cursor-pointer"
                        >
                          {ref.canvasTitle}
                        </button>
                      ) : (
                        <div className="text-caption font-medium text-ink truncate">
                          {ref.canvasTitle}
                        </div>
                      )}
                      <div className="flex items-center gap-2 text-micro text-ink-muted">
                        <span>{CANVAS_NODE_TYPE_LABELS[ref.nodeType]}</span>
                        <span className="tabular-nums">节点 v{ref.nodeRevision}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-micro text-ink-muted font-mono tabular-nums">
                        {formatRevisionTime(ref.updatedAtMs)}
                      </span>
                      {onOpenCanvas ? (
                        <Button
                          variant="ghost"
                          size="xs"
                          aria-label={`打开画布 ${ref.canvasTitle}`}
                          onClick={() => onOpenCanvas(ref.spaceId, ref.canvasId)}
                        >
                          <Icon name="externalLink" size="sm" />
                          打开
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
