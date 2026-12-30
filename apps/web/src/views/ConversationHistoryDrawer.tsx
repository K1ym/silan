import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ConversationTurnsResponse,
  TurnRecoveryHint,
  WorkspaceConversationSummary,
} from "@silan/contracts";
import {
  Badge,
  Button,
  EmptyState,
  ErrorBanner,
  FloatingSidePanel,
  Icon,
  Input,
} from "@silan/ui/components";
import {
  deleteSpaceConversation,
  listSpaceConversations,
  listSpaceTurns,
} from "../transport/surface-today-api.ts";

export interface ConversationHistoryDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly spaceId: string | null;
  readonly spaceName?: string;
  readonly activeConversationId: string | null;
  readonly onSelectConversation: (
    conversationId: string,
    turnsSnapshot?: ConversationTurnsResponse,
  ) => void;
  readonly onStartNewConversation: () => void;
  readonly onDeletedConversation?: (conversationId: string) => void;
  readonly onResumeRecovery?: (input: {
    readonly conversationId: string;
    readonly batchId: string;
    readonly suspendedFiberId: string;
  }) => void;
  readonly onToast?: (message: string) => void;
}

interface ConversationEnrichment {
  readonly turnsSnapshot: ConversationTurnsResponse;
  readonly recovery: TurnRecoveryHint | null;
  readonly hasRunningRun: boolean;
  readonly touchedNoteCount: number;
}

const MAX_ENRICHED_CONVERSATIONS = 10;

function extractRecoveryFromTurns(res: ConversationTurnsResponse): TurnRecoveryHint | null {
  if (res.recovery) return res.recovery;
  for (let i = res.turns.length - 1; i >= 0; i -= 1) {
    const rec = res.turns[i]?.recovery;
    if (rec) return rec;
  }
  return null;
}

function countTouchedNotes(res: ConversationTurnsResponse): number {
  const seen = new Set<string>();
  for (const ref of res.touchedNotes ?? []) {
    if (ref.noteId) seen.add(ref.noteId);
  }
  for (const turn of res.turns) {
    for (const ref of turn.touchedNotes ?? []) {
      if (ref.noteId) seen.add(ref.noteId);
    }
  }
  return seen.size;
}

function formatConversationTimestamp(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  if (sameDay) return `${hh}:${mm}`;
  const month = d.getMonth() + 1;
  const day = d.getDate();
  return `${month}月${day}日 ${hh}:${mm}`;
}

export function ConversationHistoryDrawer({
  open,
  onOpenChange,
  spaceId,
  spaceName,
  activeConversationId,
  onSelectConversation,
  onStartNewConversation,
  onDeletedConversation,
  onResumeRecovery,
  onToast,
}: ConversationHistoryDrawerProps) {
  const [conversations, setConversations] = useState<WorkspaceConversationSummary[]>([]);
  const [enrichmentMap, setEnrichmentMap] = useState<Record<string, ConversationEnrichment>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [switchingId, setSwitchingId] = useState<string | null>(null);

  const loadHistory = useCallback(async (targetSpaceId: string) => {
    setLoading(true);
    setError(null);
    setConfirmDeleteId(null);
    try {
      const res = await listSpaceConversations(targetSpaceId);
      const list = res.conversations ?? [];
      setConversations(list);

      const inspectTargets = list.slice(0, MAX_ENRICHED_CONVERSATIONS);
      if (inspectTargets.length === 0) {
        setEnrichmentMap({});
        return;
      }

      const settled = await Promise.allSettled(
        inspectTargets.map((conv) =>
          listSpaceTurns(targetSpaceId, {
            conversationId: conv.conversationId,
            includeRecovery: true,
            includeRunStatus: true,
            limit: 20,
          }),
        ),
      );

      const nextMap: Record<string, ConversationEnrichment> = {};
      settled.forEach((outcome, idx) => {
        const conv = inspectTargets[idx];
        if (!conv || outcome.status !== "fulfilled") return;
        const turnsSnapshot = outcome.value;
        nextMap[conv.conversationId] = {
          turnsSnapshot,
          recovery: extractRecoveryFromTurns(turnsSnapshot),
          hasRunningRun: Boolean(turnsSnapshot.runs?.some((r) => r.attemptStatus === "running")),
          touchedNoteCount: countTouchedNotes(turnsSnapshot),
        };
      });
      setEnrichmentMap(nextMap);
    } catch (err) {
      setConversations([]);
      setEnrichmentMap({});
      setError(err instanceof Error ? err.message : "读取历史对话失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open || !spaceId) {
      if (!spaceId) {
        setConversations([]);
        setEnrichmentMap({});
        setError(null);
      }
      return;
    }
    void loadHistory(spaceId);
  }, [open, spaceId, loadHistory]);

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((conv) => {
      const preview = conv.preview.toLowerCase();
      const id = conv.conversationId.toLowerCase();
      return preview.includes(q) || id.includes(q);
    });
  }, [conversations, searchQuery]);

  const handleSelect = async (conv: WorkspaceConversationSummary) => {
    if (!spaceId) return;
    const cached = enrichmentMap[conv.conversationId]?.turnsSnapshot;
    if (cached) {
      onSelectConversation(conv.conversationId, cached);
      return;
    }
    setSwitchingId(conv.conversationId);
    try {
      const fresh = await listSpaceTurns(spaceId, {
        conversationId: conv.conversationId,
        includeRecovery: true,
        includeRunStatus: true,
        limit: 50,
      });
      setEnrichmentMap((prev) => ({
        ...prev,
        [conv.conversationId]: {
          turnsSnapshot: fresh,
          recovery: extractRecoveryFromTurns(fresh),
          hasRunningRun: Boolean(fresh.runs?.some((r) => r.attemptStatus === "running")),
          touchedNoteCount: countTouchedNotes(fresh),
        },
      }));
      onSelectConversation(conv.conversationId, fresh);
    } catch {
      onSelectConversation(conv.conversationId);
    } finally {
      setSwitchingId(null);
    }
  };

  const handleConfirmDelete = async (convId: string) => {
    if (!spaceId) return;
    setDeletingId(convId);
    setError(null);
    try {
      const res = await deleteSpaceConversation(spaceId, convId);
      setConversations((prev) => prev.filter((item) => item.conversationId !== convId));
      setEnrichmentMap((prev) => {
        const next = { ...prev };
        delete next[convId];
        return next;
      });
      setConfirmDeleteId(null);
      onDeletedConversation?.(convId);
      onToast?.(
        res.deletedTurns > 0
          ? `已删除该对话（清理 ${res.deletedTurns} 轮记录）`
          : "已删除该对话",
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "删除对话失败";
      setError(msg);
      onToast?.(`删除失败：${msg}`);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <FloatingSidePanel
      open={open}
      onOpenChange={onOpenChange}
      title={spaceName ? `${spaceName} · 历史对话` : "历史对话"}
      width="md"
    >
      <div className="h-full flex flex-col min-h-0">
        <header className="px-4 py-3 border-b border-hairline flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <h2 className="text-heading font-semibold text-ink truncate">历史对话</h2>
            {spaceName ? (
              <p className="text-micro text-ink-muted truncate">{spaceName}</p>
            ) : null}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {spaceId ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label="刷新对话列表"
                disabled={loading}
                onClick={() => void loadHistory(spaceId)}
              >
                <Icon name="refresh" size="sm" />
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="icon"
              aria-label="关闭历史对话"
              onClick={() => onOpenChange(false)}
            >
              <Icon name="x" size="sm" />
            </Button>
          </div>
        </header>

        <div className="px-4 py-3 border-b border-hairline space-y-3 shrink-0">
          <Button
            variant="primary"
            size="sm"
            className="w-full"
            disabled={!spaceId}
            onClick={() => {
              onStartNewConversation();
            }}
          >
            <Icon name="plus" size="sm" strokeWidth={2} />
            开启新对话
          </Button>

          {conversations.length > 0 ? (
            <Input
              aria-label="筛选历史对话"
              size="sm"
              prefixIcon="search"
              clearable
              value={searchQuery}
              onValueChange={setSearchQuery}
              placeholder="按内容关键词筛选…"
            />
          ) : null}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3">
          {!spaceId ? (
            <EmptyState
              compact
              icon="message"
              title="请先选择一个空间"
              description="进入任一空间后，即可在此查看和切换该空间的全部历史对话。"
            />
          ) : error ? (
            <ErrorBanner
              title="无法加载历史对话"
              message={error}
              onRetry={() => void loadHistory(spaceId)}
              onDismiss={() => setError(null)}
            />
          ) : loading && conversations.length === 0 ? (
            <div className="py-8 flex items-center justify-center gap-2 text-caption text-ink-muted">
              <Icon name="loader" size="sm" className="animate-spin" />
              <span>正在读取对话记录…</span>
            </div>
          ) : filteredConversations.length === 0 ? (
            <EmptyState
              compact
              icon="message"
              title={searchQuery.trim() ? "没有匹配的对话" : "还没有已保存的对话"}
              description={
                searchQuery.trim()
                  ? "换个关键词试试，或清空搜索条件查看全部记录。"
                  : "开始与 Silan 协作后，每一段对话都会自动保存在本机。"
              }
            />
          ) : (
            <div className="divide-y divide-hairline" role="list" aria-label="空间历史对话列表">
              {filteredConversations.map((conv) => {
                const isActive = conv.conversationId === activeConversationId;
                const enrichment = enrichmentMap[conv.conversationId];
                const recovery = enrichment?.recovery ?? null;
                const hasRunning = enrichment?.hasRunningRun === true;
                const touchedCount = enrichment?.touchedNoteCount ?? 0;
                const titleText = conv.preview.trim() || "未命名对话";
                const isConfirmingDelete = confirmDeleteId === conv.conversationId;
                const isDeleting = deletingId === conv.conversationId;
                const isSwitching = switchingId === conv.conversationId;

                return (
                  <div
                    key={conv.conversationId}
                    role="listitem"
                    className={`py-3 transition-colors ${isActive ? "bg-accent-soft px-2 -mx-2 rounded-sm" : ""}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        disabled={isSwitching || isDeleting}
                        onClick={() => void handleSelect(conv)}
                        className="flex-1 min-w-0 text-left space-y-1 cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-accent"
                      >
                        <div className="text-ui font-medium text-ink line-clamp-2 break-words">
                          {titleText}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-micro text-ink-muted tabular-nums">
                          <span>
                            {conv.turnCount > 0 ? `${conv.turnCount} 轮` : "进行中"}
                          </span>
                          <span>{formatConversationTimestamp(conv.lastTurnAtMs)}</span>
                          {touchedCount > 0 ? <span>涉及 {touchedCount} 篇笔记</span> : null}
                        </div>
                      </button>

                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`删除对话 ${titleText}`}
                        disabled={isDeleting}
                        onClick={() =>
                          setConfirmDeleteId((cur) =>
                            cur === conv.conversationId ? null : conv.conversationId,
                          )
                        }
                      >
                        <Icon name="trash" size="sm" />
                      </Button>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {isActive ? (
                        <Badge tone="accent" size="xs">
                          当前对话
                        </Badge>
                      ) : null}
                      {recovery ? (
                        <Badge tone="confirm" size="xs" dot>
                          待恢复确认
                        </Badge>
                      ) : null}
                      {hasRunning ? (
                        <Badge tone="accent" size="xs" dot>
                          后台运行中
                        </Badge>
                      ) : null}
                      {recovery && onResumeRecovery ? (
                        <Button
                          variant="secondary"
                          size="xs"
                          onClick={() =>
                            onResumeRecovery({
                              conversationId: conv.conversationId,
                              batchId: recovery.batchId,
                              suspendedFiberId: recovery.suspendedFiberId,
                            })
                          }
                        >
                          继续确认
                        </Button>
                      ) : null}
                    </div>

                    {isConfirmingDelete ? (
                      <div className="mt-2 p-2 rounded-sm bg-recessed flex items-center justify-between gap-2">
                        <span className="text-micro text-danger">
                          将从本机彻底删除此对话记录
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled={isDeleting}
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            取消
                          </Button>
                          <Button
                            variant="danger"
                            size="xs"
                            disabled={isDeleting}
                            onClick={() => void handleConfirmDelete(conv.conversationId)}
                          >
                            {isDeleting ? "删除中…" : "确认删除"}
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </FloatingSidePanel>
  );
}
