import { useMemo, useState } from "react";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import {
  Badge,
  Button,
  DropdownMenu,
  Icon,
  Input,
  MobileInsetList,
  type MobileInsetListItem,
} from "@silan/ui/components";
import { extractNoteSnippet } from "../lib/note-ops.ts";

export interface MobileHomeViewProps {
  readonly spaces: readonly Space[];
  readonly allNotes: readonly NoteDocument[];
  readonly allCanvases: readonly CanvasDocument[];
  readonly pendingCount: number;
  readonly onSelectSpace: (spaceId: string) => void;
  readonly onCreateSpace: (name: string) => Promise<void>;
  readonly onOpenArtifacts?: () => void;
  readonly onOpenKnowledge: () => void;
  readonly onOpenSharedSpaces?: () => void;
  readonly onOpenNote: (note: NoteDocument) => void;
  readonly onOpenCanvas: (canvas: CanvasDocument) => void;
  readonly onCreateNote: () => void;
  readonly onCreateCanvas: () => void;
  readonly onOpenSearch: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenPending: () => void;
}

type HomeCarouselCard =
  | {
      readonly kind: "note";
      readonly id: string;
      readonly title: string;
      readonly snippet: string;
      readonly isWiki: boolean;
      readonly note: NoteDocument;
    }
  | {
      readonly kind: "canvas";
      readonly id: string;
      readonly title: string;
      readonly nodeCount: number;
      readonly canvas: CanvasDocument;
    };

function isWikiNote(note: NoteDocument): boolean {
  return Boolean(
    note.tags?.includes("wiki") || note.pageKind === "wiki" || note.spaceId === "personal",
  );
}

/**
 * Craft iOS 26 Home Replication built on real Konsta UI v5.6 <List> + <ListItem>:
 * - Quiet bold "首页" header with minimal Search + CircleEllipsis icons
 * - Horizontal portrait miniature carousel sorted honestly by updatedAtMs
 * - Standalone "知识库" row (All Docs)
 * - "置顶" rows derived strictly from real persisted `pinned` tags
 * - "空间" folder rows with counts & native iOS chevrons
 */
export function MobileHomeView({
  spaces,
  allNotes,
  allCanvases,
  pendingCount,
  onSelectSpace,
  onCreateSpace,
  onOpenArtifacts,
  onOpenKnowledge,
  onOpenSharedSpaces,
  onOpenNote,
  onOpenCanvas,
  onCreateNote,
  onCreateCanvas,
  onOpenSearch,
  onOpenSettings,
  onOpenPending,
}: MobileHomeViewProps) {
  const [creatingSpace, setCreatingSpace] = useState(false);
  const [newSpaceName, setNewSpaceName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleCreateSpaceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newSpaceName.trim();
    if (!trimmed) return;
    setSubmitting(true);
    try {
      await onCreateSpace(trimmed);
      setNewSpaceName("");
      setCreatingSpace(false);
    } finally {
      setSubmitting(false);
    }
  };

  const carouselCards = useMemo<HomeCarouselCard[]>(() => {
    const recentNotes = [...allNotes]
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
      .slice(0, 4);
    const recentCanvases = [...allCanvases]
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
      .slice(0, 2);

    return [
      ...recentNotes.map((note) => ({
        kind: "note" as const,
        id: note.id,
        title: note.title || "未命名笔记",
        snippet: extractNoteSnippet(note),
        isWiki: isWikiNote(note),
        note,
      })),
      ...recentCanvases.map((cv) => {
        const summary = cv as CanvasDocument & { readonly nodeCount?: number };
        return {
          kind: "canvas" as const,
          id: cv.id,
          title: cv.title || "未命名画布",
          nodeCount: summary.nodeCount ?? cv.nodes?.length ?? 0,
          canvas: cv,
        };
      }),
    ];
  }, [allCanvases, allNotes]);

  const wikiCount = useMemo(() => allNotes.filter(isWikiNote).length, [allNotes]);

  // Strictly real persisted `pinned` tags — zero synthetic slicing.
  const starredItems = useMemo<MobileInsetListItem[]>(
    () =>
      allNotes
        .filter((n) => n.tags?.includes("pinned"))
        .map((note) => ({
          id: note.id,
          title: note.title || "未命名笔记",
          icon: isWikiNote(note) ? "bookOpen" : "pin",
          chevron: false,
          onClick: () => onOpenNote(note),
        })),
    [allNotes, onOpenNote],
  );

  const spaceItems: MobileInsetListItem[] = spaces.map((space) => {
    const count =
      allNotes.filter((n) => n.spaceId === space.id).length +
      allCanvases.filter((c) => c.spaceId === space.id).length;
    return {
      id: space.id,
      title: space.name,
      icon: "folder",
      trailingText: String(count),
      chevron: true,
      onClick: () => onSelectSpace(space.id),
    };
  });

  return (
    <div className="md:hidden h-full w-full overflow-y-auto bg-surface pb-24 select-none">
      {/* Craft iOS 26 Quiet Header: Bold Left Title + Direct Search & Overflow */}
      <header className="px-4 pt-6 pb-4 flex items-center justify-between gap-3">
        <h1 className="text-display font-bold tracking-[-0.025em] text-ink">首页</h1>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            aria-label="全局搜索"
            onClick={onOpenSearch}
            className="size-10 rounded-pill text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
          >
            <Icon name="search" size="lg" />
          </button>
          <DropdownMenu
            align="end"
            trigger={
              <button
                type="button"
                aria-label="更多操作"
                className="size-10 rounded-pill text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                <Icon name="circleEllipsis" size="lg" />
              </button>
            }
            items={[
              { id: "new-note", label: "新建动态笔记", icon: "filePlus", onSelect: onCreateNote },
              { id: "new-canvas", label: "新建无边画布", icon: "layers", onSelect: onCreateCanvas },
              { id: "new-space", label: "新建空间", icon: "folder", onSelect: () => setCreatingSpace(true) },
              { id: "settings", label: "设置", icon: "settings", onSelect: onOpenSettings },
            ]}
          />
        </div>
      </header>

      {/* High-Affordance Pending Approval Strip */}
      {pendingCount > 0 ? (
        <div className="px-4 pb-4">
          <button
            type="button"
            onClick={onOpenPending}
            className="w-full rounded-control bg-recessed hover:bg-surface-hover px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
          >
            <span className="flex items-center gap-2 min-w-0">
              <Badge tone="confirm" size="xs" dot>
                待确认
              </Badge>
              <span className="text-caption font-medium text-ink truncate">
                {pendingCount} 项操作等待确认
              </span>
            </span>
            <span className="inline-flex items-center gap-1 text-micro font-medium text-accent-text shrink-0">
              <span>查看</span>
              <Icon name="arrowRight" size="sm" />
            </span>
          </button>
        </div>
      ) : null}

      {/* Craft iOS 26 Portrait Miniature Carousel (Honest Editorial Pages & Canvases) */}
      {carouselCards.length > 0 ? (
        <section aria-label="近期成果" className="w-full overflow-x-auto no-scrollbar px-4 pt-1 pb-4">
          <div className="flex items-stretch gap-3 w-max">
            {carouselCards.map((card) =>
              card.kind === "note" ? (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => onOpenNote(card.note)}
                  className="w-[152px] h-[184px] shrink-0 rounded-card bg-surface overflow-hidden flex flex-col text-left cursor-pointer transition-shadow hover:shadow-[var(--shadow-card-hover)]"
                  style={{ boxShadow: "var(--shadow-card)" }}
                >
                  <div className="flex-1 min-h-0 p-3 flex flex-col gap-2 overflow-hidden">
                    <div className="inline-flex items-center gap-1 text-micro text-ink-muted">
                      <Icon name={card.isWiki ? "bookOpen" : "fileText"} size={12} />
                      <span>{card.isWiki ? "Wiki" : "笔记"}</span>
                    </div>
                    <div className="text-caption font-semibold text-ink tracking-tight line-clamp-2 text-pretty">
                      {card.title}
                    </div>
                    {card.snippet ? (
                      <>
                        <div className="h-[1px] w-full bg-hairline shrink-0" />
                        <p className="text-micro text-ink-secondary line-clamp-4">{card.snippet}</p>
                      </>
                    ) : null}
                  </div>
                </button>
              ) : (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => onOpenCanvas(card.canvas)}
                  className="w-[152px] h-[184px] shrink-0 rounded-card bg-surface overflow-hidden flex flex-col text-left cursor-pointer transition-shadow hover:shadow-[var(--shadow-card-hover)]"
                  style={{ boxShadow: "var(--shadow-card)" }}
                >
                  <div className="w-full h-[88px] silan-canvas-grid border-b border-hairline p-3 flex items-center justify-center shrink-0">
                    <div className="flex items-center gap-2">
                      <div
                        className="w-12 h-8 rounded-sm bg-surface p-2 flex flex-col justify-between"
                        style={{ boxShadow: "var(--shadow-card)" }}
                      >
                        <span className="h-1 w-6 rounded-pill bg-accent opacity-80" />
                        <span className="h-1 w-8 rounded-pill bg-recessed" />
                      </div>
                      <span className="w-3 h-[1.5px] rounded-pill bg-strong" />
                      <div
                        className="w-10 h-8 rounded-sm bg-surface p-2 flex flex-col justify-between"
                        style={{ boxShadow: "var(--shadow-card)" }}
                      >
                        <span className="h-1 w-4 rounded-pill bg-strong" />
                        <span className="h-1 w-6 rounded-pill bg-recessed" />
                      </div>
                    </div>
                  </div>
                  <div className="flex-1 min-h-0 p-3 flex flex-col justify-between">
                    <div className="text-caption font-semibold text-ink tracking-tight line-clamp-2">
                      {card.title}
                    </div>
                    <div className="text-micro text-ink-muted">
                      画布 · {card.nodeCount} 节点
                    </div>
                  </div>
                </button>
              ),
            )}
          </div>
        </section>
      ) : null}

      {/* Row 1: Elevated Primary Libraries */}
      <MobileInsetList
        className="mt-1"
        items={[
          ...(onOpenArtifacts
            ? [
                {
                  id: "artifacts-root",
                  title: "成果",
                  icon: "layoutGrid" as const,
                  trailingText:
                    allNotes.length + allCanvases.length > 0
                      ? String(allNotes.length + allCanvases.length)
                      : undefined,
                  chevron: true,
                  onClick: onOpenArtifacts,
                },
              ]
            : []),
          {
            id: "knowledge-root",
            title: "知识库",
            icon: "bookMarked",
            trailingText: wikiCount > 0 ? String(wikiCount) : undefined,
            chevron: true,
            onClick: onOpenKnowledge,
          },
          ...(onOpenSharedSpaces
            ? [
                {
                  id: "shared-spaces-root",
                  title: "共享空间",
                  icon: "users" as const,
                  chevron: true,
                  onClick: onOpenSharedSpaces,
                },
              ]
            : []),
        ]}
      />

      {/* Section 2: Persisted Pinned Artifacts */}
      {starredItems.length > 0 ? (
        <MobileInsetList sectionTitle="置顶" items={starredItems} />
      ) : null}

      {/* Section 3: Spaces */}
      <MobileInsetList
        sectionTitle="空间"
        sectionAction={
          <button
            type="button"
            aria-label="新建空间"
            onClick={() => setCreatingSpace((v) => !v)}
            className="size-8 rounded-pill text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center cursor-pointer"
          >
            <Icon name="plus" size="md" />
          </button>
        }
        items={spaceItems}
      />

      {creatingSpace ? (
        <form onSubmit={(e) => void handleCreateSpaceSubmit(e)} className="px-4 pt-3 flex items-center gap-2">
          <div className="flex-1 min-w-0">
            <Input
              aria-label="输入新空间名称"
              value={newSpaceName}
              onValueChange={setNewSpaceName}
              placeholder="输入新空间名称…"
              autoFocus
            />
          </div>
          <Button type="submit" variant="primary" size="md" disabled={submitting}>
            创建
          </Button>
        </form>
      ) : null}
    </div>
  );
}
