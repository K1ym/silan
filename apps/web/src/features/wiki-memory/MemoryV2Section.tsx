import { useCallback, useEffect, useState } from "react";
import { AlertDialog, Badge, Button, Icon, Input, SegmentedControl } from "@silan/ui";
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
  SettingsRow,
} from "@silan/ui/components";
import type { SilanW3aClient } from "../../transport/w3a-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import type {
  BestEmbeddingResolutionView,
  HybridMemorySearchHit,
  HybridRetrievalAvailabilityView,
  MemoryLayer,
  MemoryListEntryView,
} from "../../transport/w3a-types.ts";
import {
  createDemoMemories,
  formatMemoryLayerLabel,
  formatProvenanceLabel,
  formatRetrievalExplanation,
  formatRetrievalModeLabel,
} from "./wiki-memory-helpers.ts";

export interface MemoryV2SectionProps {
  isLive: boolean;
  w3a: SilanW3aClient;
  activeSpaceId: string | null;
  availability: HybridRetrievalAvailabilityView | null;
  bestEmbedding: BestEmbeddingResolutionView | null;
  availabilityLoading?: boolean;
  availabilityError?: string | null;
  onRetryAvailability?: () => void;
  onNotify: (message: string) => void;
}

type FiveScopeFilter = "all" | "L0" | "L1" | "L2" | "current_space";

export function MemoryV2Section({
  isLive,
  w3a,
  activeSpaceId,
  availability,
  bestEmbedding,
  availabilityLoading = false,
  availabilityError = null,
  onRetryAvailability,
  onNotify,
}: MemoryV2SectionProps) {
  const [scopeTab, setScopeTab] = useState<FiveScopeFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [memories, setMemories] = useState<readonly MemoryListEntryView[]>(() =>
    isLive ? [] : createDemoMemories(),
  );
  const [searchHits, setSearchHits] = useState<readonly HybridMemorySearchHit[] | null>(null);
  const [searchModeUsed, setSearchModeUsed] = useState<"hybrid" | "lexical_only" | null>(null);
  const [loading, setLoading] = useState(false);
  const [consolidating, setConsolidating] = useState(false);
  const [lastConsolidateBatchId, setLastConsolidateBatchId] = useState<string | null>(null);
  const [forgetTarget, setForgetTarget] = useState<MemoryListEntryView | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const resolvedLayer: MemoryLayer | undefined =
    scopeTab === "L0" || scopeTab === "L1" || scopeTab === "L2" ? scopeTab : undefined;
  const onlyCurrentSpace = scopeTab === "current_space";

  const loadMemories = useCallback(async () => {
    if (!isLive) {
      const demo = createDemoMemories().filter((m) => {
        if (resolvedLayer && m.layer !== resolvedLayer) return false;
        if (onlyCurrentSpace && activeSpaceId && m.spaceId !== activeSpaceId) return false;
        return true;
      });
      setMemories(demo);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await w3a.listMemories({
        spaceId: onlyCurrentSpace && activeSpaceId ? activeSpaceId : undefined,
        allowCrossSpace: !onlyCurrentSpace,
        layer: resolvedLayer ? [resolvedLayer] : undefined,
        limit: 50,
      });
      setMemories(res.entries);
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "读取记忆列表失败"));
    } finally {
      setLoading(false);
    }
  }, [activeSpaceId, isLive, onlyCurrentSpace, resolvedLayer, w3a]);

  useEffect(() => {
    void loadMemories();
  }, [loadMemories]);

  const handleHybridSearch = async () => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchHits(null);
      setSearchModeUsed(null);
      return;
    }
    if (!isLive) {
      const lowered = q.toLowerCase();
      const matched = createDemoMemories()
        .filter(
          (m) => m.title.toLowerCase().includes(lowered) || m.content.toLowerCase().includes(lowered),
        )
        .map((m) => ({
          memoryId: m.id,
          compartmentId: m.compartmentId,
          spaceId: m.spaceId ?? null,
          scope: m.scope,
          layer: m.layer,
          title: m.title,
          content: m.content,
          provenance: m.provenance,
          evidenceQuote: m.evidenceQuote,
          pinned: m.pinned,
          confidence: m.confidence,
          decayScore: m.decayScore,
          tags: m.tags,
          recordedAtMs: m.recordedAtMs,
          rrfScore: 0.92,
          lexicalRank: 1,
          vectorRank: null,
          vectorSimilarity: null,
          linkRank: null,
          decayFactor: 1,
          provenanceBoost: 1,
          matchSources: ["lexical" as const],
        }));
      setSearchHits(matched);
      setSearchModeUsed("lexical_only");
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await w3a.hybridSearchMemories({
        query: q,
        spaceId: onlyCurrentSpace && activeSpaceId ? activeSpaceId : undefined,
        allowCrossSpace: !onlyCurrentSpace,
        layers: resolvedLayer ? [resolvedLayer] : undefined,
        limit: 20,
      });
      setSearchHits(res.hits);
      setSearchModeUsed(res.retrievalMode);
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "检索个人记忆失败"));
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmForgetMemory = async () => {
    if (!forgetTarget || deleting) return;
    if (!isLive) {
      setMemories((prev) => prev.filter((m) => m.id !== forgetTarget.id));
      setSearchHits((prev) => (prev ? prev.filter((h) => h.memoryId !== forgetTarget.id) : null));
      onNotify(`已彻底遗忘记忆「${forgetTarget.title}」。`);
      setForgetTarget(null);
      return;
    }
    setDeleting(true);
    setErrorMsg(null);
    try {
      await w3a.deleteMemoryPermanently(forgetTarget.id);
      setMemories((prev) => prev.filter((m) => m.id !== forgetTarget.id));
      setSearchHits((prev) => (prev ? prev.filter((h) => h.memoryId !== forgetTarget.id) : null));
      onNotify(`已物理彻底遗忘记忆「${forgetTarget.title}」，不可恢复。`);
      setForgetTarget(null);
    } catch (err) {
      const msg = describeDaemonError(err, "彻底遗忘该条记忆失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setDeleting(false);
    }
  };

  const handleConsolidateNow = async () => {
    if (!isLive) {
      setLastConsolidateBatchId(`c_demo_${Date.now()}`);
      onNotify("已完成一轮空闲记忆整理，可随时一键撤销。");
      return;
    }
    setConsolidating(true);
    setErrorMsg(null);
    try {
      const res = await w3a.runIdleConsolidation(activeSpaceId ? { spaceId: activeSpaceId } : {});
      if (res.skipped) {
        onNotify(res.reason ?? "后台整理当前处于暂停或待确认状态，请前往「设置与安全」确认启用。");
      } else if (res.batch) {
        setLastConsolidateBatchId(res.batch.batchId);
        await loadMemories();
        onNotify(
          `已整理 ${res.batch.processedItems} 条记忆（归并 ${res.batch.mergedClusterCount} 组），支持一键撤销。`,
        );
      }
    } catch (err) {
      const msg = describeDaemonError(err, "运行记忆整理失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setConsolidating(false);
    }
  };

  const handleUndoConsolidate = async () => {
    if (!lastConsolidateBatchId) return;
    if (!isLive) {
      setLastConsolidateBatchId(null);
      onNotify("已撤销上一轮记忆整理。");
      return;
    }
    try {
      const undone = await w3a.undoConsolidationBatch(lastConsolidateBatchId);
      setLastConsolidateBatchId(null);
      await loadMemories();
      onNotify(`已恢复 ${undone.restoredEntryIds.length} 条原记忆记录。`);
    } catch (err) {
      const msg = describeDaemonError(err, "撤销记忆整理失败");
      setErrorMsg(msg);
      onNotify(msg);
    }
  };

  return (
    <div data-memory-v2-section="" className="flex flex-col gap-5">
      {/* Retrieval Status + 5-Scope Filter Frame */}
      <Frame data-retrieval-availability-card="">
        <FrameHeader className="flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <FrameTitle>长期记忆库（Memory 2.0）</FrameTitle>
            <FrameDescription>
              {availabilityError ? (
                <span role="alert" data-availability-error="" className="text-warning-text">
                  {availabilityError}
                </span>
              ) : (
                formatRetrievalExplanation(availability, bestEmbedding)
              )}
            </FrameDescription>
          </div>
          <div className="flex items-center gap-2">
            <Badge
              variant="soft"
              tone={
                availabilityError && !availability
                  ? "warning"
                  : availability?.retrievalMode === "hybrid"
                    ? "success"
                    : "neutral"
              }
              data-retrieval-mode={
                availability?.retrievalMode ?? (availabilityError ? "error" : "checking")
              }
            >
              {availability
                ? formatRetrievalModeLabel(availability.retrievalMode)
                : availabilityError
                  ? "检测失败"
                  : availabilityLoading
                    ? "检测中…"
                    : "未检测"}
            </Badge>
            {availabilityError && onRetryAvailability ? (
              <Button size="sm" variant="ghost" data-retry-availability-btn="" onClick={onRetryAvailability}>
                重试检测
              </Button>
            ) : null}
          </div>
        </FrameHeader>

        <FramePanel className="flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-[220px] flex-1">
              <Input
                size="sm"
                value={searchQuery}
                onValueChange={(v) => {
                  setSearchQuery(v);
                  if (!v.trim()) {
                    setSearchHits(null);
                    setSearchModeUsed(null);
                  }
                }}
                placeholder="输入关键词或自然说法找回历史依据与习惯…"
                leading={<Icon name="search" size="xs" />}
                clearable
                aria-label="搜索个人记忆"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleHybridSearch();
                  }
                }}
              />
            </div>
            <Button size="sm" variant="primary" onClick={() => void handleHybridSearch()}>
              找回记忆
            </Button>
            <Button
              size="sm"
              variant="secondary"
              loading={consolidating}
              onClick={() => void handleConsolidateNow()}
            >
              空闲整理
            </Button>
            {lastConsolidateBatchId ? (
              <Button size="sm" variant="ghost" onClick={() => void handleUndoConsolidate()}>
                撤销整理
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl
              size="sm"
              value={scopeTab}
              onValueChange={(v) => {
                if (
                  v === "all" ||
                  v === "L0" ||
                  v === "L1" ||
                  v === "L2" ||
                  v === "current_space"
                ) {
                  setScopeTab(v);
                }
              }}
              aria-label="按五类作用域筛选记忆"
            >
              <SegmentedControl.Item value="all">全部个人</SegmentedControl.Item>
              <SegmentedControl.Item value="L0">核心偏好</SegmentedControl.Item>
              <SegmentedControl.Item value="L1">空间经验</SegmentedControl.Item>
              <SegmentedControl.Item value="current_space">仅当前空间</SegmentedControl.Item>
              <SegmentedControl.Item value="L2">历史归档</SegmentedControl.Item>
            </SegmentedControl>
            <span className="text-xs text-muted-foreground tabular-nums">
              {searchHits !== null ? `检索命中 ${searchHits.length} 条` : `共 ${memories.length} 条`}
            </span>
          </div>
        </FramePanel>
      </Frame>

      {errorMsg ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-danger-border bg-danger-bg px-4 py-2.5 text-xs text-danger-text"
        >
          <div className="flex items-center gap-2">
            <Icon name="alert-circle" size="xs" />
            <span>{errorMsg}</span>
          </div>
          <Button size="sm" variant="ghost" onClick={() => setErrorMsg(null)}>
            关闭
          </Button>
        </div>
      ) : null}

      {/* Low-noise SettingsRow List of Memories / Search Hits */}
      <Frame>
        <FramePanel className="divide-y divide-border-hairline p-0">
          {searchHits !== null ? (
            <div data-memory-search-results="" className="divide-y divide-border-hairline">
              <div className="flex items-center justify-between gap-2 bg-muted/30 px-4 py-2.5 text-xs text-muted-foreground">
                <span>
                  找到 {searchHits.length} 条相关记忆（
                  {searchModeUsed ? formatRetrievalModeLabel(searchModeUsed) : "关键词检索"}）
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setSearchQuery("");
                    setSearchHits(null);
                    setSearchModeUsed(null);
                  }}
                >
                  返回全部
                </Button>
              </div>
              {searchHits.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-muted-foreground">
                  未找到匹配的记忆，可以换个更简短的关键词试试。
                </div>
              ) : (
                searchHits.map((hit) => (
                  <div key={hit.memoryId} data-memory-hit={hit.memoryId} className="px-4">
                    <SettingsRow
                      title={hit.title}
                      description={`${hit.content} · 依据：${hit.evidenceQuote}`}
                      control={
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Badge variant="soft" tone="neutral">
                            {formatMemoryLayerLabel(hit.layer)}
                          </Badge>
                          <Badge variant="outline">{formatProvenanceLabel(hit.provenance)}</Badge>
                          <Button
                            size="sm"
                            variant="danger-ghost"
                            data-memory-forget-btn={hit.memoryId}
                            onClick={() =>
                              setForgetTarget({
                                id: hit.memoryId,
                                compartmentId: hit.compartmentId,
                                scope: hit.scope,
                                spaceId: hit.spaceId,
                                layer: hit.layer,
                                title: hit.title,
                                content: hit.content,
                                validFromMs: hit.recordedAtMs,
                                validToMs: null,
                                recordedAtMs: hit.recordedAtMs,
                                supersededAtMs: null,
                                provenance: hit.provenance,
                                worldScope: "real",
                                evidenceQuote: hit.evidenceQuote,
                                confidence: hit.confidence,
                                pinned: hit.pinned,
                                decayScore: hit.decayScore,
                                lifecycleState: "active",
                                archivedAtMs: null,
                                tags: hit.tags,
                              })
                            }
                          >
                            彻底遗忘
                          </Button>
                        </div>
                      }
                    />
                  </div>
                ))
              )}
            </div>
          ) : loading ? (
            <div className="px-4 py-8 text-center text-xs text-muted-foreground">正在同步本机记忆…</div>
          ) : memories.length === 0 ? (
            <div
              data-memory-empty=""
              className="flex flex-col items-center gap-1.5 px-4 py-8 text-center text-xs text-muted-foreground"
            >
              <Icon name="star" size="sm" />
              <span>当前筛选范围内暂无个人记忆。</span>
            </div>
          ) : (
            memories.map((mem) => {
              const hasTimeLimit = mem.validToMs !== null;
              const isException = (mem.tags ?? []).some((t) => t.includes("exception"));
              return (
                <div key={mem.id} data-memory-item={mem.id} className="px-4">
                  <SettingsRow
                    title={mem.title}
                    description={`${mem.content} · 依据：${mem.evidenceQuote}（${new Date(mem.recordedAtMs).toLocaleDateString("zh-CN")}）`}
                    control={
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        <Badge variant="soft" tone={mem.pinned ? "accent" : "neutral"}>
                          {formatMemoryLayerLabel(mem.layer)}
                        </Badge>
                        <Badge variant="outline">{formatProvenanceLabel(mem.provenance)}</Badge>
                        {hasTimeLimit ? (
                          <Badge variant="soft" tone="warning">
                            有时效
                          </Badge>
                        ) : null}
                        {isException ? (
                          <Badge variant="soft" tone="warning">
                            例外规则
                          </Badge>
                        ) : null}
                        <Button
                          size="sm"
                          variant="danger-ghost"
                          data-memory-forget-btn={mem.id}
                          onClick={() => setForgetTarget(mem)}
                        >
                          彻底遗忘
                        </Button>
                      </div>
                    }
                  />
                </div>
              );
            })
          )}
        </FramePanel>
      </Frame>

      {/* Single-Memory Physical Permanent Forget Confirmation */}
      <AlertDialog.Root
        open={forgetTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setForgetTarget(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Content aria-label="确认彻底遗忘该条记忆" data-memory-forget-dialog="">
            <AlertDialog.Eyebrow tone="danger">不可逆操作 · 物理彻底遗忘</AlertDialog.Eyebrow>
            <AlertDialog.Title>彻底遗忘「{forgetTarget?.title ?? ""}」？</AlertDialog.Title>
            <AlertDialog.Description>
              此操作会从本机数据库与检索索引中彻底清除该条记忆及其历史修订，重启后亦无法找回，且不会影响其他空间记录。
            </AlertDialog.Description>
            <AlertDialog.Footer split>
              <AlertDialog.Cancel
                render={
                  <Button variant="secondary" disabled={deleting} data-memory-forget-cancel="">
                    取消
                  </Button>
                }
              />
              <Button
                variant="danger"
                loading={deleting}
                data-memory-forget-confirm=""
                onClick={() => void handleConfirmForgetMemory()}
              >
                确认彻底遗忘
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  );
}
