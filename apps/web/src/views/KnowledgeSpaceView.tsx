import { useEffect, useMemo, useState } from "react";
import type { NoteDocument, Space } from "@silan/contracts";
import { ArtifactCard, Button, Icon, SegmentedControl } from "@silan/ui";
import { COVER_MEMORY_BANNER, COVER_SAINTE_ADRESSE } from "../lib/covers.ts";
import { extractNoteSnippet, formatRelativeTime } from "../lib/note-ops.ts";
import { silanApi, type MemoryItemView, type WikiPageItem } from "../transport/api.ts";

type KnowledgeTab = "wiki" | "rss" | "clips" | "memory";

export interface KnowledgeSpaceViewProps {
  readonly allNotes: readonly NoteDocument[];
  readonly spaces: readonly Space[];
  readonly onOpenNote: (noteId: string) => void;
  readonly onCreateWikiNote: () => void;
  readonly onToast: (msg: string) => void;
}

export function KnowledgeSpaceView({
  allNotes,
  spaces,
  onOpenNote,
  onCreateWikiNote,
  onToast,
}: KnowledgeSpaceViewProps) {
  const [tab, setTab] = useState<KnowledgeTab>("wiki");
  const [wikiPages, setWikiPages] = useState<WikiPageItem[]>([]);
  const [memories, setMemories] = useState<MemoryItemView[]>([]);
  const [forgettingIds, setForgettingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [clipUrl, setClipUrl] = useState("");
  const [clipping, setClipping] = useState(false);

  const spaceNameMap = useMemo(() => new Map(spaces.map((s) => [s.id, s.name])), [spaces]);

  useEffect(() => {
    void Promise.all([silanApi.listWikiPages(), silanApi.listMemories()]).then(([pages, mems]) => {
      setWikiPages(pages);
      setMemories(mems);
    });
  }, []);

  const wikiNotes = useMemo(
    () => allNotes.filter((n) => n.pageKind === "wiki" || n.spaceId === "personal"),
    [allNotes],
  );

  const handleClipSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = clipUrl.trim();
    if (!url) return;
    setClipping(true);
    try {
      await silanApi.clipUrl({ url, spaceId: "personal" });
      setClipUrl("");
      onToast("网页素材已剪藏至知识库");
      const nextPages = await silanApi.listWikiPages();
      setWikiPages(nextPages);
    } catch (err) {
      onToast(`剪藏失败：${err instanceof Error ? err.message : "请检查链接格式"}`);
    } finally {
      setClipping(false);
    }
  };

  const handleForgetMemory = async (memoryId: string) => {
    setForgettingIds((prev) => new Set(prev).add(memoryId));
    try {
      await silanApi.deleteMemory(memoryId);
      window.setTimeout(() => {
        setMemories((prev) => prev.filter((item) => item.id !== memoryId));
        setForgettingIds((prev) => {
          const next = new Set(prev);
          next.delete(memoryId);
          return next;
        });
      }, 280);
      onToast("已从本机彻底遗忘该条记忆");
    } catch (err) {
      setForgettingIds((prev) => {
        const next = new Set(prev);
        next.delete(memoryId);
        return next;
      });
      onToast(`遗忘失败：${err instanceof Error ? err.message : "请重试"}`);
    }
  };

  const totalWikiItems =
    wikiNotes.length + wikiPages.filter((p) => !wikiNotes.some((n) => n.id === p.id)).length;

  return (
    <div className="h-full w-full flex flex-col bg-surface md:bg-studio overflow-hidden">
      <div className="flex-1 min-h-0 px-0 md:p-3 flex">
        <div className="flex-1 min-h-0 overflow-y-auto rounded-none md:rounded-card bg-surface md:shadow-[var(--shadow-paper)]">
          <div className="max-w-[1120px] mx-auto px-4 sm:px-8 pt-6 sm:pt-8 pb-24 md:pb-32 space-y-6">
            <header className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h1 className="text-display font-semibold text-ink tracking-tight">知识库</h1>
                <p className="hidden sm:block text-caption text-ink-muted mt-1">
                  汇总长期 Wiki、订阅阅读、网页剪藏与记忆依据
                </p>
              </div>
              <button
                type="button"
                aria-label="新建知识词条"
                onClick={onCreateWikiNote}
                className="sm:hidden size-10 rounded-pill bg-recessed text-ink hover:bg-surface-hover inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
              >
                <Icon name="plus" size="md" strokeWidth={2} />
              </button>
              <Button variant="solid" size="sm" className="hidden sm:inline-flex shrink-0" onClick={onCreateWikiNote}>
                <Icon name="plus" size="sm" />
                新建词条
              </Button>
            </header>

            <SegmentedControl
              ariaLabel="知识库视图"
              fullWidth
              value={tab}
              onValueChange={setTab}
              options={[
                { value: "wiki", label: "资料", ariaLabel: "资料与 Wiki", count: totalWikiItems },
                { value: "rss", label: "订阅", ariaLabel: "订阅（RSS）" },
                { value: "clips", label: "剪藏", ariaLabel: "网页剪藏" },
                { value: "memory", label: "记忆", ariaLabel: "记忆与判断", count: memories.length },
              ]}
            />

            {tab === "wiki" ? (
              totalWikiItems === 0 ? (
                <div className="py-12 text-center space-y-3">
                  <p className="text-ui font-medium text-ink">知识库里还没有词条</p>
                  <p className="text-caption text-ink-muted">新建一篇长期资料，或在具体项目空间里沉淀 Wiki 词条。</p>
                  <Button variant="primary" size="sm" onClick={onCreateWikiNote}>
                    新建 Wiki 词条
                  </Button>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 sm:gap-4">
                  {wikiNotes.map((note, idx) => (
                    <ArtifactCard
                      key={note.id}
                      title={note.title || "未命名词条"}
                      snippet={extractNoteSnippet(note)}
                      kindLabel="Wiki 词条"
                      icon="bookOpen"
                      spaceName={spaceNameMap.get(note.spaceId) ?? "知识库"}
                      updatedLabel={formatRelativeTime(note.updatedAtMs)}
                      coverSrc={idx === 0 ? COVER_MEMORY_BANNER : idx === 1 ? COVER_SAINTE_ADRESSE : null}
                      onClick={() => onOpenNote(note.id)}
                    />
                  ))}
                  {wikiPages
                    .filter((p) => !wikiNotes.some((n) => n.id === p.id))
                    .map((page) => (
                      <ArtifactCard
                        key={page.id}
                        title={page.title}
                        snippet={page.summary ?? "点击查看词条全文"}
                        kindLabel="Wiki 词条"
                        icon="bookOpen"
                        spaceName={spaceNameMap.get(page.spaceId) ?? "知识库"}
                        updatedLabel={page.updatedAtMs ? formatRelativeTime(page.updatedAtMs) : "近期"}
                        onClick={() => onOpenNote(page.id)}
                      />
                    ))}
                </div>
              )
            ) : tab === "rss" ? (
              <div className="rounded-control bg-recessed p-6 sm:p-8 space-y-3 text-center max-w-[560px] mx-auto my-6">
                <div
                  className="size-10 rounded-pill bg-surface mx-auto flex items-center justify-center text-accent"
                  style={{ boxShadow: "var(--shadow-card)" }}
                >
                  <Icon name="rss" size="lg" />
                </div>
                <div className="text-ui font-semibold text-ink">订阅阅读（RSS）将统一收纳在知识库</div>
                <p className="text-caption text-ink-secondary">
                  当前后端尚未启用原生 RSS / Atom 抓取服务；待后端接口就绪后，你的订阅源与每日阅读会直接汇入这里，并可一键引用进任意项目空间。
                </p>
                <div className="pt-1">
                  <Button variant="secondary" size="xs" onClick={() => setTab("clips")}>
                    先使用已就绪的网页剪藏
                  </Button>
                </div>
              </div>
            ) : tab === "clips" ? (
              <div className="space-y-4 max-w-[680px]">
                <form onSubmit={(e) => void handleClipSubmit(e)} className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="url"
                    value={clipUrl}
                    onChange={(e) => setClipUrl(e.target.value)}
                    placeholder="粘贴文章或网页链接，一键剪藏为只读素材…"
                    className="flex-1 h-10 px-3 rounded-control bg-recessed text-ui text-ink placeholder:text-ink-muted outline-none focus:ring-1 focus:ring-accent"
                  />
                  <Button type="submit" variant="primary" size="md" disabled={clipping}>
                    <Icon name="bookmark" size="sm" />
                    {clipping ? "剪藏中…" : "剪藏到知识库"}
                  </Button>
                </form>
                <p className="text-micro text-ink-muted">
                  剪藏素材默认只读并做内容去重，不会自动外发，需要时可直接交给 Silan 整理或引用进项目空间。
                </p>
              </div>
            ) : (
              <div className="max-w-[744px]">
                {memories.length === 0 ? (
                  <div className="py-12 text-center space-y-2">
                    <div className="font-editorial text-title font-semibold text-ink">记忆清净如初</div>
                    <p className="text-caption text-ink-muted">
                      日常协作中采纳的判断与依据会在这里清晰列出，支持随时核查与彻底遗忘。
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-hairline border-t border-hairline">
                    {memories.map((m) => {
                      const isForgetting = forgettingIds.has(m.id);
                      return (
                        <div
                          key={m.id}
                          data-forgetting={isForgetting ? "true" : "false"}
                          className="silan-forget-row py-4 flex items-start justify-between gap-4"
                        >
                          <div className="min-w-0 space-y-1">
                            <p className="text-ui text-ink">{m.content}</p>
                            <div className="text-micro text-ink-muted">
                              {m.spaceId ? spaceNameMap.get(m.spaceId) ?? "空间" : "全局"}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={isForgetting}
                            onClick={() => void handleForgetMemory(m.id)}
                            className="h-7 px-2 rounded-sm text-micro text-ink-muted hover:text-danger hover:bg-danger-surface transition-colors cursor-pointer shrink-0 disabled:opacity-45"
                          >
                            遗忘
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
