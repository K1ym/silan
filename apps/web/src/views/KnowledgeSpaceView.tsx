import { useCallback, useEffect, useMemo, useState } from "react";
import type { ClippedSourceRecord, NoteDocument, Space } from "@silan/contracts";
import {
  Badge,
  Button,
  EmptyState,
  ErrorBanner,
  Icon,
  Input,
  SegmentedControl,
  SelectField,
} from "@silan/ui/components";
import { formatRelativeTime } from "../lib/note-ops.ts";
import { silanApi } from "../transport/api.ts";
import { MemoryGovernancePanel } from "./MemoryGovernancePanel.tsx";
import { WikiWorkbenchPanel } from "./WikiWorkbenchPanel.tsx";

export type KnowledgeTab = "memory" | "wiki" | "clips";

export interface KnowledgeSpaceViewProps {
  readonly allNotes: readonly NoteDocument[];
  readonly spaces: readonly Space[];
  readonly activeSpaceId?: string | null;
  readonly initialTab?: KnowledgeTab;
  readonly onOpenNote: (noteId: string) => void;
  readonly onCreateWikiNote: () => void;
  readonly onToast: (msg: string) => void;
}

function getSafeHref(url: string): string | null {
  return /^https?:\/\//i.test(url) ? url : null;
}

export function KnowledgeSpaceView({
  allNotes,
  spaces,
  activeSpaceId,
  initialTab,
  onOpenNote,
  onCreateWikiNote,
  onToast,
}: KnowledgeSpaceViewProps) {
  const [tab, setTab] = useState<KnowledgeTab>(initialTab ?? "memory");
  const [wikiCount, setWikiCount] = useState<number>(0);
  const [memoryCount, setMemoryCount] = useState<number | undefined>(undefined);

  const [clipSpaceId, setClipSpaceId] = useState<string>(() => {
    if (activeSpaceId && spaces.some((s) => s.id === activeSpaceId)) return activeSpaceId;
    return spaces[0]?.id ?? "";
  });
  const [clips, setClips] = useState<ClippedSourceRecord[]>([]);
  const [loadingClips, setLoadingClips] = useState(false);
  const [clipsError, setClipsError] = useState<string | null>(null);
  const [clipUrl, setClipUrl] = useState("");
  const [clipping, setClipping] = useState(false);

  const spaceNameMap = useMemo(() => new Map(spaces.map((s) => [s.id, s.name])), [spaces]);

  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (clipSpaceId && spaces.some((s) => s.id === clipSpaceId)) return;
    if (activeSpaceId && spaces.some((s) => s.id === activeSpaceId)) {
      setClipSpaceId(activeSpaceId);
    } else {
      setClipSpaceId(spaces[0]?.id ?? "");
    }
  }, [activeSpaceId, clipSpaceId, spaces]);

  const loadClipsForSpace = useCallback(async (targetSpaceId: string) => {
    if (!targetSpaceId) {
      setClips([]);
      setClipsError(null);
      return;
    }
    setLoadingClips(true);
    setClipsError(null);
    try {
      const res = await silanApi.listClips(targetSpaceId);
      setClips(res.clips ?? []);
    } catch (err) {
      setClips([]);
      setClipsError(err instanceof Error ? err.message : "无法读取该空间的剪藏列表");
    } finally {
      setLoadingClips(false);
    }
  }, []);

  useEffect(() => {
    void loadClipsForSpace(clipSpaceId);
  }, [clipSpaceId, loadClipsForSpace]);

  const handleClipSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = clipUrl.trim();
    if (!url) return;
    if (!clipSpaceId) {
      onToast("请先创建一个空间再执行网页剪藏");
      return;
    }
    setClipping(true);
    setClipsError(null);
    try {
      const res = await silanApi.clipUrl({ url, spaceId: clipSpaceId });
      setClipUrl("");
      setClips((prev) => [res.clip, ...prev.filter((c) => c.id !== res.clip.id)]);
      onToast(
        res.clip.deduplicated
          ? `网页素材已存在于「${spaceNameMap.get(clipSpaceId) ?? "当前空间"}」`
          : `已剪藏至「${spaceNameMap.get(clipSpaceId) ?? "当前空间"}」`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "请检查链接格式";
      setClipsError(msg);
      onToast(`剪藏失败：${msg}`);
    } finally {
      setClipping(false);
    }
  };

  return (
    <div className="h-full w-full flex flex-col bg-surface overflow-hidden">
      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="w-full max-w-[1080px] mx-auto px-6 md:px-10 pt-7 pb-12 space-y-6">
          <header className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="font-editorial text-display font-semibold tracking-tight text-ink">
              知识库
            </h1>

            <div className="flex flex-wrap items-center gap-2">
              <SegmentedControl
                ariaLabel="知识库视图"
                value={tab}
                onValueChange={(next) => setTab(next as KnowledgeTab)}
                options={[
                  { value: "memory", label: "记忆", count: memoryCount },
                  {
                    value: "wiki",
                    label: "知识词条",
                    count: wikiCount > 0 ? wikiCount : undefined,
                  },
                  { value: "clips", label: "网页剪藏", count: clips.length },
                ]}
              />

              {tab === "wiki" ? (
                <Button variant="secondary" size="sm" className="shrink-0" onClick={onCreateWikiNote}>
                  <Icon name="plus" size="sm" />
                  <span>新建词条</span>
                </Button>
              ) : null}
            </div>
          </header>

          {tab === "memory" ? (
            <MemoryGovernancePanel
              spaces={spaces}
              activeSpaceId={activeSpaceId}
              onToast={onToast}
              onMemoryCountChange={setMemoryCount}
            />
          ) : tab === "wiki" ? (
            <WikiWorkbenchPanel
              allNotes={allNotes}
              spaces={spaces}
              activeSpaceId={activeSpaceId}
              onOpenNote={onOpenNote}
              onCreateWikiNote={onCreateWikiNote}
              onToast={onToast}
              onPagesCountChange={setWikiCount}
            />
          ) : (
            <div className="space-y-4 max-w-[780px]">
              {spaces.length === 0 ? (
                <div className="rounded-card border border-hairline bg-surface">
                  <EmptyState icon="bookmark" title="请先创建一个空间" />
                </div>
              ) : (
                <>
                  <form onSubmit={(e) => void handleClipSubmit(e)}>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <div className="flex-1 min-w-0">
                        <Input
                          type="url"
                          prefixIcon="link"
                          aria-label="网页剪藏链接"
                          value={clipUrl}
                          onValueChange={setClipUrl}
                          placeholder="粘贴文章或网页链接，一键剪藏为只读素材…"
                        />
                      </div>
                      {spaces.length > 1 ? (
                        <div className="sm:w-[168px] shrink-0">
                          <SelectField
                            ariaLabel="选择剪藏归属空间"
                            value={clipSpaceId}
                            onValueChange={setClipSpaceId}
                            options={spaces.map((s) => ({ value: s.id, label: s.name }))}
                          />
                        </div>
                      ) : null}
                      <Button
                        type="submit"
                        variant="primary"
                        size="md"
                        disabled={clipping || !clipUrl.trim() || !clipSpaceId}
                        className="shrink-0"
                      >
                        <Icon name="bookmark" size="sm" />
                        {clipping ? "剪藏中…" : "剪藏素材"}
                      </Button>
                    </div>
                  </form>

                  {clipsError ? (
                    <ErrorBanner
                      title="读取或保存剪藏失败"
                      message={clipsError}
                      onRetry={() => void loadClipsForSpace(clipSpaceId)}
                      onDismiss={() => setClipsError(null)}
                    />
                  ) : null}

                  {loadingClips ? (
                    <div className="py-8 text-caption text-ink-muted">正在加载该空间的网页剪藏…</div>
                  ) : clips.length === 0 ? (
                    <div className="rounded-card border border-hairline bg-surface">
                      <EmptyState icon="bookmark" title="该空间还没有网页剪藏" />
                    </div>
                  ) : (
                    <div className="divide-y divide-hairline border-t border-hairline">
                      {clips.map((clip) => {
                        const safeHref = getSafeHref(clip.finalUrl || clip.canonicalUrl);
                        return (
                          <div key={clip.id} className="py-4 space-y-2">
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0 space-y-1">
                                <div className="text-ui font-semibold text-ink break-words">
                                  {clip.title}
                                </div>
                                {clip.excerpt ? (
                                  <p className="text-caption text-ink-secondary line-clamp-2">
                                    {clip.excerpt}
                                  </p>
                                ) : null}
                              </div>
                              {safeHref ? (
                                <a
                                  href={safeHref}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="h-7 px-3 rounded-sm bg-recessed hover:bg-surface-hover text-micro font-medium text-ink-secondary hover:text-ink inline-flex items-center gap-1 shrink-0 transition-colors"
                                >
                                  <span>原文</span>
                                  <Icon name="externalLink" size={12} />
                                </a>
                              ) : null}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-micro text-ink-muted">
                              {clip.deduplicated ? (
                                <Badge tone="accent" size="xs">
                                  已去重
                                </Badge>
                              ) : null}
                              <span>{Math.max(1, Math.round(clip.byteLength / 1024))} KB</span>
                              <span>·</span>
                              <span>{formatRelativeTime(clip.clippedAtMs)}</span>
                              <span className="truncate max-w-[280px] font-mono opacity-80">
                                {clip.canonicalUrl}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
