import { useMemo, useState } from "react";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import { Badge, Button, CollapsibleSection, Icon, Input, Tooltip } from "@silan/ui/components";
import type { PrimaryDestination } from "./AppSidebar.tsx";

export interface SidebarSpacesSectionProps {
  readonly variant: "desktop" | "sheet";
  readonly spaces: readonly Space[];
  readonly archivedSpaces?: readonly Space[];
  readonly activeSpace: Space | null;
  readonly destination: PrimaryDestination;
  readonly allNotes: readonly NoteDocument[];
  readonly allCanvases: readonly CanvasDocument[];
  readonly activeNoteId: string | null;
  readonly activeCanvasId: string | null;
  readonly pinnedCanvasIds?: ReadonlySet<string>;
  readonly onTogglePinCanvas?: (canvasId: string) => void;
  readonly onSelectSpace: (spaceId: string) => void;
  readonly onCreateSpace: (name: string) => Promise<void>;
  readonly onWakeSpace?: (spaceId: string) => Promise<void>;
  readonly onCreateNote?: (spaceId?: string) => void;
  readonly onOpenNote: (noteId: string) => void;
  readonly onOpenCanvas: (canvasId: string) => void;
  readonly onViewAllSpaceArtifacts?: (spaceId: string) => void;
  readonly onCloseSheet?: () => void;
}

function isWikiNote(note: NoteDocument): boolean {
  return Boolean(
    note.tags?.includes("wiki") || note.pageKind === "wiki" || note.spaceId === "personal",
  );
}

function SpaceAvatarTile({ active }: { readonly active: boolean }) {
  return (
    <span
      className={`size-6 rounded-sm inline-flex items-center justify-center shrink-0 ${
        active ? "bg-accent-soft text-accent" : "bg-recessed text-ink-secondary"
      }`}
    >
      <Icon name={active ? "folderOpen" : "folder"} size="sm" />
    </span>
  );
}

export function SidebarSpacesSection({
  variant,
  spaces,
  archivedSpaces = [],
  activeSpace,
  destination,
  allNotes,
  allCanvases,
  activeNoteId,
  activeCanvasId,
  pinnedCanvasIds,
  onTogglePinCanvas,
  onSelectSpace,
  onCreateSpace,
  onWakeSpace,
  onCreateNote,
  onOpenNote,
  onOpenCanvas,
  onViewAllSpaceArtifacts,
  onCloseSheet,
}: SidebarSpacesSectionProps) {
  const [spacesExpanded, setSpacesExpanded] = useState(true);
  const [archivedExpanded, setArchivedExpanded] = useState(false);
  const [wakingId, setWakingId] = useState<string | null>(null);
  const [expandedSpaceIds, setExpandedSpaceIds] = useState<Record<string, boolean>>(() =>
    activeSpace ? { [activeSpace.id]: true } : {},
  );
  const [creatingSpace, setCreatingSpace] = useState(false);
  const [newSpaceName, setNewSpaceName] = useState("");
  const [spaceNameError, setSpaceNameError] = useState<string | null>(null);
  const [submittingSpace, setSubmittingSpace] = useState(false);

  const visibleSpaces = useMemo(() => {
    const presentIds = new Set(spaces.map((s) => s.id));
    return spaces.filter((sp) => {
      if (sp.spaceKind === "shared") return true;
      const upgradedTag = sp.tags?.find((t) => t.startsWith("upgraded_to_shared:"));
      if (!upgradedTag) return true;
      const targetSharedId = upgradedTag.slice("upgraded_to_shared:".length).trim();
      return !targetSharedId || !presentIds.has(targetSharedId);
    });
  }, [spaces]);

  const isSheet = variant === "sheet";
  const noteLimit = isSheet ? 6 : 8;
  const canvasLimit = isSheet ? 4 : 6;

  const toggleSpaceTree = (spaceId: string) => {
    setExpandedSpaceIds((prev) => ({ ...prev, [spaceId]: !prev[spaceId] }));
  };

  const handleCreateSpace = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newSpaceName.trim();
    if (!trimmed) {
      setSpaceNameError("请输入空间名称");
      return;
    }
    const isDuplicate = visibleSpaces.some(
      (s) => s.name.trim().toLowerCase() === trimmed.toLowerCase(),
    );
    if (isDuplicate) {
      setSpaceNameError("已存在同名空间，请换一个名称");
      return;
    }
    setSpaceNameError(null);
    setSubmittingSpace(true);
    try {
      await onCreateSpace(trimmed);
      setNewSpaceName("");
      setCreatingSpace(false);
      onCloseSheet?.();
    } catch (err) {
      setSpaceNameError(err instanceof Error ? err.message : "创建空间失败");
    } finally {
      setSubmittingSpace(false);
    }
  };

  const handleWake = async (spaceId: string) => {
    if (!onWakeSpace) return;
    setWakingId(spaceId);
    try {
      await onWakeSpace(spaceId);
      onCloseSheet?.();
    } finally {
      setWakingId(null);
    }
  };

  const renderArchivedSection = () => {
    if (archivedSpaces.length === 0) return null;
    return (
      <div className="pt-2 mt-2 border-t border-hairline">
        <CollapsibleSection
          open={archivedExpanded}
          onOpenChange={setArchivedExpanded}
          triggerClassName="w-full px-2 py-1 flex items-center justify-between text-micro font-medium text-ink-muted hover:text-ink transition-colors"
          trigger={
            <span className="inline-flex items-center gap-1">
              <Icon name={archivedExpanded ? "chevronDown" : "chevronRight"} size="sm" />
              <span>已归档空间 ({archivedSpaces.length})</span>
            </span>
          }
          panelClassName="pt-1 space-y-1"
        >
          {archivedSpaces.map((sp) => (
            <div
              key={sp.id}
              className={`px-2 rounded-sm flex items-center justify-between gap-2 text-ink-muted ${
                isSheet ? "min-h-10" : "h-8"
              }`}
            >
              <span className="inline-flex items-center gap-2 min-w-0 text-caption">
                <Icon name="folder" size="sm" className="shrink-0 opacity-60" />
                <span className="truncate">{sp.name}</span>
              </span>
              {onWakeSpace ? (
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={wakingId === sp.id}
                  onClick={() => void handleWake(sp.id)}
                >
                  {wakingId === sp.id ? "唤醒中…" : "唤醒"}
                </Button>
              ) : null}
            </div>
          ))}
        </CollapsibleSection>
      </div>
    );
  };

  const renderSpaceChildren = (
    space: Space,
    sNotes: readonly NoteDocument[],
    sCanvases: readonly CanvasDocument[],
    artifactCount: number,
  ) => {
    if (artifactCount === 0) return null;
    const truncated = sNotes.length > noteLimit || sCanvases.length > canvasLimit;
    return (
      <div
        className={
          isSheet
            ? "pl-8 pr-2 pb-1 space-y-1"
            : "ml-3 pl-3 border-l border-hairline space-y-1"
        }
      >
        {sNotes.slice(0, noteLimit).map((note) => (
          <button
            key={note.id}
            type="button"
            onClick={() => {
              onOpenNote(note.id);
              onCloseSheet?.();
            }}
            className={`w-full px-2 rounded-sm flex items-center gap-2 text-left text-caption transition-colors cursor-pointer ${
              isSheet ? "min-h-10 px-3" : "h-8"
            } ${
              activeNoteId === note.id
                ? "bg-recessed text-ink font-medium"
                : "text-ink-muted hover:bg-surface-hover hover:text-ink"
            }`}
          >
            <Icon
              name={isWikiNote(note) ? "bookOpen" : "fileText"}
              size="sm"
              className="shrink-0 opacity-75"
            />
            <span className="truncate">{note.title || "未命名笔记"}</span>
          </button>
        ))}
        {sCanvases.slice(0, canvasLimit).map((canvas) => {
          const isPinned = Boolean(pinnedCanvasIds?.has(canvas.id));
          return (
            <div
              key={canvas.id}
              className={`group/cv w-full rounded-sm flex items-center justify-between gap-1 transition-colors ${
                isSheet ? "min-h-10 px-3" : "h-8 px-2"
              } ${
                activeCanvasId === canvas.id
                  ? "bg-recessed text-ink font-medium"
                  : "text-ink-muted hover:bg-surface-hover hover:text-ink"
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  onOpenCanvas(canvas.id);
                  onCloseSheet?.();
                }}
                className="flex-1 min-w-0 flex items-center gap-2 text-left text-caption cursor-pointer"
              >
                <Icon name="layers" size="sm" className="shrink-0 opacity-75" />
                <span className="truncate">{canvas.title || "未命名画布"}</span>
              </button>
              {onTogglePinCanvas && !isSheet ? (
                <button
                  type="button"
                  aria-label={isPinned ? `取消置顶画布 ${canvas.title}` : `置顶画布 ${canvas.title}`}
                  title={isPinned ? "取消置顶" : "置顶到侧栏"}
                  onClick={(e) => {
                    e.stopPropagation();
                    onTogglePinCanvas(canvas.id);
                  }}
                  className={`size-5 rounded-sm items-center justify-center cursor-pointer shrink-0 ${
                    isPinned
                      ? "inline-flex text-accent"
                      : "hidden group-hover/cv:inline-flex text-ink-muted hover:text-ink"
                  }`}
                >
                  <Icon name="pin" size="sm" />
                </button>
              ) : null}
            </div>
          );
        })}
        {truncated ? (
          <button
            type="button"
            onClick={() => {
              if (onViewAllSpaceArtifacts) {
                onViewAllSpaceArtifacts(space.id);
              } else {
                onSelectSpace(space.id);
              }
              onCloseSheet?.();
            }}
            className={`w-full px-2 rounded-sm flex items-center justify-between text-left text-micro font-medium text-accent-text hover:bg-surface-hover transition-colors cursor-pointer ${
              isSheet ? "min-h-9 px-3" : "h-7"
            }`}
          >
            <span>查看全部 {artifactCount} 项 →</span>
          </button>
        ) : null}
      </div>
    );
  };

  if (isSheet) {
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-micro font-semibold text-ink-muted">空间</span>
          <button
            type="button"
            onClick={() => setCreatingSpace((v) => !v)}
            className="inline-flex items-center gap-1 h-8 px-3 rounded-pill bg-recessed text-micro font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer"
          >
            <Icon name="plus" size="sm" />
            <span>新建空间</span>
          </button>
        </div>

        {creatingSpace ? (
          <form onSubmit={(e) => void handleCreateSpace(e)} className="flex items-start gap-2">
            <div className="flex-1 min-w-0">
              <Input
                aria-label="输入新空间名称"
                value={newSpaceName}
                onValueChange={(next) => {
                  setNewSpaceName(next);
                  if (spaceNameError) setSpaceNameError(null);
                }}
                error={spaceNameError ?? undefined}
                placeholder="输入新空间名称…"
                autoFocus
              />
            </div>
            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={submittingSpace}
              className="shrink-0 whitespace-nowrap"
            >
              创建
            </Button>
          </form>
        ) : null}

        <div className="space-y-1">
          {visibleSpaces.map((space) => {
            const isActiveSpace =
              destination === "space" &&
              activeSpace?.id === space.id &&
              !activeNoteId &&
              !activeCanvasId;
            const isExpanded = Boolean(expandedSpaceIds[space.id]);
            const sNotes = allNotes.filter((n) => n.spaceId === space.id);
            const sCanvases = allCanvases.filter((c) => c.spaceId === space.id);
            const artifactCount = sNotes.length + sCanvases.length;

            return (
              <div key={space.id} className="space-y-1">
                <div
                  className={`flex items-center rounded-control transition-colors ${
                    isActiveSpace
                      ? "bg-accent-soft text-accent-text font-semibold"
                      : "text-ink hover:bg-surface-hover"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectSpace(space.id);
                      setExpandedSpaceIds((prev) => ({ ...prev, [space.id]: true }));
                      onCloseSheet?.();
                    }}
                    className="flex-1 min-w-0 min-h-11 pl-3 pr-2 flex items-center gap-3 text-left cursor-pointer"
                  >
                    <SpaceAvatarTile active={isActiveSpace} />
                    <span className="text-body truncate flex-1">{space.name}</span>
                    {space.spaceKind === "shared" ? (
                      <Badge tone="accent" size="xs">共享</Badge>
                    ) : null}
                    {isActiveSpace ? (
                      <Icon name="check" size="md" strokeWidth={2} className="text-accent shrink-0" />
                    ) : artifactCount > 0 ? (
                      <Badge tone="neutral" size="xs" className="tabular-nums">
                        {artifactCount}
                      </Badge>
                    ) : null}
                  </button>
                  {artifactCount > 0 ? (
                    <button
                      type="button"
                      aria-label={`展开或收起 ${space.name}`}
                      onClick={() => toggleSpaceTree(space.id)}
                      className="size-10 inline-flex items-center justify-center text-ink-muted hover:text-ink shrink-0 cursor-pointer"
                    >
                      <Icon name={isExpanded ? "chevronDown" : "chevronRight"} size="md" />
                    </button>
                  ) : null}
                </div>

                {isExpanded && artifactCount > 0
                  ? renderSpaceChildren(space, sNotes, sCanvases, artifactCount)
                  : null}
              </div>
            );
          })}
        </div>

        {renderArchivedSection()}
      </div>
    );
  }

  return (
    <div className="pt-3 border-t border-hairline space-y-1">
      {/* Non-nested sibling buttons header (>= 24×24px hit targets, gap-1) */}
      <div className="px-2 py-1 flex items-center justify-between gap-1">
        <button
          type="button"
          aria-expanded={spacesExpanded}
          onClick={() => setSpacesExpanded((v) => !v)}
          className="min-h-[24px] flex-1 min-w-0 inline-flex items-center gap-1 text-left text-micro font-semibold text-ink-muted hover:text-ink transition-colors cursor-pointer"
        >
          <Icon name={spacesExpanded ? "chevronDown" : "chevronRight"} size="sm" />
          <span>空间</span>
        </button>
        <Tooltip content="新建空间" side="right">
          <button
            type="button"
            aria-label="新建空间"
            onClick={() => {
              setSpacesExpanded(true);
              setSpaceNameError(null);
              setCreatingSpace((v) => !v);
            }}
            className="w-6 h-6 min-w-[24px] min-h-[24px] rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer shrink-0"
          >
            <Icon name="plus" size="sm" />
          </button>
        </Tooltip>
      </div>

      {spacesExpanded ? (
        <div className="pt-1 space-y-1">
          {creatingSpace ? (
            <form
              onSubmit={(e) => void handleCreateSpace(e)}
              className="px-1 pb-2 flex items-start gap-1"
            >
              <div className="flex-1 min-w-0">
                <Input
                  size="sm"
                  aria-label="新空间名称"
                  value={newSpaceName}
                  onValueChange={(next) => {
                    setNewSpaceName(next);
                    if (spaceNameError) setSpaceNameError(null);
                  }}
                  error={spaceNameError ?? undefined}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setCreatingSpace(false);
                      setNewSpaceName("");
                      setSpaceNameError(null);
                    }
                  }}
                  placeholder="输入名称回车…"
                  autoFocus
                />
              </div>
              <Button
                type="submit"
                variant="primary"
                size="xs"
                disabled={submittingSpace}
                className="shrink-0 whitespace-nowrap"
              >
                创建
              </Button>
            </form>
          ) : null}

          {visibleSpaces.map((space) => {
            const isActiveSpace =
              destination === "space" &&
              activeSpace?.id === space.id &&
              !activeNoteId &&
              !activeCanvasId;
            const isExpanded = Boolean(expandedSpaceIds[space.id]);
            const sNotes = allNotes.filter((n) => n.spaceId === space.id);
            const sCanvases = allCanvases.filter((c) => c.spaceId === space.id);
            const artifactCount = sNotes.length + sCanvases.length;

            return (
              <div key={space.id} className="space-y-1">
                <div
                  className={`group flex items-center h-8 rounded-sm transition-colors ${
                    isActiveSpace
                      ? "bg-recessed text-ink font-semibold"
                      : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
                  }`}
                >
                  {artifactCount > 0 ? (
                    <button
                      type="button"
                      aria-label={`展开或收起 ${space.name}`}
                      onClick={() => toggleSpaceTree(space.id)}
                      className="w-6 h-6 min-w-[24px] min-h-[24px] inline-flex items-center justify-center text-ink-muted hover:text-ink shrink-0 cursor-pointer"
                    >
                      <Icon name={isExpanded ? "chevronDown" : "chevronRight"} size="sm" />
                    </button>
                  ) : (
                    <span className="w-2 shrink-0" aria-hidden="true" />
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onSelectSpace(space.id);
                      if (artifactCount > 0) {
                        setExpandedSpaceIds((prev) => ({ ...prev, [space.id]: true }));
                      }
                    }}
                    className="flex-1 min-w-0 h-8 pr-1 flex items-center gap-2 text-left text-caption cursor-pointer"
                  >
                    <SpaceAvatarTile active={isActiveSpace || (isExpanded && artifactCount > 0)} />
                    <span className="truncate flex-1">{space.name}</span>
                    {space.spaceKind === "shared" ? (
                      <Badge tone="accent" size="xs" className="shrink-0">共享</Badge>
                    ) : null}
                  </button>
                  <div className="pr-2 shrink-0 flex items-center">
                    {onCreateNote ? (
                      <Tooltip content={`在「${space.name}」新建笔记`} side="right">
                        <button
                          type="button"
                          aria-label={`在 ${space.name} 新建笔记`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onCreateNote(space.id);
                          }}
                          className="hidden group-hover:inline-flex w-6 h-6 min-w-[24px] min-h-[24px] rounded-sm items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-active cursor-pointer"
                        >
                          <Icon name="plus" size="sm" />
                        </button>
                      </Tooltip>
                    ) : null}
                    {artifactCount > 0 ? (
                      <span
                        className={`text-micro text-ink-muted tabular-nums ${
                          onCreateNote ? "group-hover:hidden" : ""
                        }`}
                      >
                        {artifactCount}
                      </span>
                    ) : null}
                  </div>
                </div>

                {isExpanded && artifactCount > 0
                  ? renderSpaceChildren(space, sNotes, sCanvases, artifactCount)
                  : null}
              </div>
            );
          })}

          {renderArchivedSection()}
        </div>
      ) : null}
    </div>
  );
}
