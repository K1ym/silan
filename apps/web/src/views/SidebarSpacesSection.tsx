import { useMemo, useState } from "react";
import type { CanvasDocument, NoteDocument, SharedSpaceMember, Space } from "@silan/contracts";
import {
  Badge,
  Button,
  CollapsibleSection,
  ContextMenu,
  Dialog,
  ErrorBanner,
  Icon,
  InlineRenameInput,
  Input,
  Tooltip,
} from "@silan/ui/components";
import { sharedSpacesApi, silanApi, spaceGovernanceApi } from "../transport/api.ts";
import type { PrimaryDestination } from "./AppSidebar.tsx";
import {
  buildCanvasContextMenuItems,
  buildNoteContextMenuItems,
  buildSpaceContextMenuItems,
  renameCanvasTitle,
  renameNoteTitle,
  type ArtifactMutationBridge,
} from "./ArtifactContextMenuHelper.ts";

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
  readonly mutationBridge?: ArtifactMutationBridge;
  readonly onSelectSpace: (spaceId: string) => void;
  readonly onCreateSpace: (name: string) => Promise<void>;
  readonly onRenameSpace?: (spaceId: string, nextName: string) => Promise<void> | void;
  readonly onArchiveOrForgetSpace?: (spaceId: string) => Promise<void> | void;
  readonly onRequestMountSpaceFolder?: (spaceId: string) => void;
  readonly onRequestInviteSpace?: (spaceId: string) => void;
  readonly onWakeSpace?: (spaceId: string) => Promise<void>;
  readonly onCreateNote?: (spaceId?: string) => void;
  readonly onCreateCanvas?: (spaceId?: string) => void;
  readonly onOpenNote: (noteId: string) => void;
  readonly onOpenCanvas: (canvasId: string) => void;
  readonly onOpenSplitWithSilan?: (kind: "note" | "canvas", id: string, spaceId: string) => void;
  readonly onViewAllSpaceArtifacts?: (spaceId: string) => void;
  readonly onOpenSharedSpaces?: () => void;
  readonly onSpacesChanged?: () => void;
  readonly onCloseSheet?: () => void;
}

function isWikiNote(note: NoteDocument): boolean {
  return Boolean(
    note.tags?.includes("wiki") || note.pageKind === "wiki" || note.spaceId === "personal",
  );
}

function tryParseInvitePacket(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = trimmed.replace(/^silan:\/\/join\//i, "").trim();
  try {
    const parsed = JSON.parse(candidate) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Try base64 JSON packet
  }
  try {
    if (typeof atob === "function" && /^[A-Za-z0-9+/=_-]+$/.test(candidate) && candidate.length > 24) {
      const norm = candidate.replace(/-/g, "+").replace(/_/g, "/");
      const decoded = decodeURIComponent(escape(atob(norm)));
      const parsed = JSON.parse(decoded) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    }
  } catch {
    // Not a base64 JSON packet
  }
  return null;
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
  mutationBridge,
  onSelectSpace,
  onCreateSpace,
  onRenameSpace,
  onArchiveOrForgetSpace,
  onRequestMountSpaceFolder,
  onRequestInviteSpace,
  onWakeSpace,
  onCreateNote,
  onCreateCanvas,
  onOpenNote,
  onOpenCanvas,
  onOpenSplitWithSilan,
  onViewAllSpaceArtifacts,
  onOpenSharedSpaces,
  onSpacesChanged,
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

  const [joinDialogOpen, setJoinDialogOpen] = useState(false);
  const [inviteInput, setInviteInput] = useState("");
  const [joiningShared, setJoiningShared] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [localTitleOverrides, setLocalTitleOverrides] = useState<Record<string, string>>({});

  const fallbackBridge = useMemo<ArtifactMutationBridge>(
    () =>
      mutationBridge ?? {
        spaces,
        upsertNote: (n) => setLocalTitleOverrides((p) => ({ ...p, [`note:${n.id}`]: n.title })),
        removeNote: () => {},
        upsertCanvas: (c) => setLocalTitleOverrides((p) => ({ ...p, [`canvas:${c.id}`]: c.title })),
        removeCanvas: () => {},
        togglePinNote: async (spaceId, noteId, nextPinned) => {
          const cur = (await silanApi.getNote(spaceId, noteId)).note;
          const base = (cur.tags ?? []).filter((t) => t !== "pinned");
          const tags = (nextPinned ?? !cur.tags?.includes("pinned")) ? [...base, "pinned"] : base;
          const res = await silanApi.editNote(spaceId, noteId, {
            baseRevision: cur.revision,
            tags,
            operations: [],
          });
          return res.note;
        },
        onToast: () => {},
      },
    [mutationBridge, spaces],
  );

  const visibleSpaces = useMemo(() => {
    const presentIds = new Set(spaces.map((s) => s.id));
    return spaces.filter((sp) => {
      if (sp.spaceKind === "shared") return true;
      const ext = sp as Space & { readonly upgradedToSharedSpaceId?: string | null };
      if (ext.upgradedToSharedSpaceId && presentIds.has(ext.upgradedToSharedSpaceId)) return false;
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

  const commitSpaceRename = async (space: Space, nextName: string) => {
    setRenamingKey(null);
    setLocalTitleOverrides((prev) => ({ ...prev, [`space:${space.id}`]: nextName }));
    if (onRenameSpace) {
      await onRenameSpace(space.id, nextName);
    } else {
      await silanApi.patchSpace(space.id, { name: nextName }).catch(() => undefined);
    }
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

  const handleJoinSharedSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = inviteInput.trim();
    if (!clean) {
      setJoinError("请粘贴共享空间邀请链接或邀请码");
      return;
    }
    setJoinError(null);
    const packet = tryParseInvitePacket(clean);
    if (
      packet &&
      typeof packet.spaceId === "string" &&
      typeof packet.name === "string" &&
      typeof packet.hostPubId === "string" &&
      typeof packet.hostEd25519PubB64 === "string" &&
      typeof packet.hostX25519PubB64 === "string" &&
      Array.isArray(packet.members)
    ) {
      setJoiningShared(true);
      try {
        const keyStr =
          typeof packet.wrappedSpaceKeyB64 === "string"
            ? packet.wrappedSpaceKeyB64.trim()
            : typeof packet.spaceKeyHex === "string"
              ? packet.spaceKeyHex.trim()
              : "";
        const isHex64 = /^[0-9a-f]{64}$/i.test(keyStr);
        const res = await sharedSpacesApi.joinAsPeer({
          spaceId: packet.spaceId.trim(),
          name: packet.name.trim(),
          hostPubId: packet.hostPubId.trim(),
          hostEd25519PubB64: packet.hostEd25519PubB64.trim(),
          hostX25519PubB64: packet.hostX25519PubB64.trim(),
          keyEpoch: typeof packet.keyEpoch === "number" ? Math.max(1, packet.keyEpoch) : 1,
          ...(keyStr ? (isHex64 ? { spaceKeyHex: keyStr } : { wrappedSpaceKeyB64: keyStr }) : {}),
          members: packet.members as SharedSpaceMember[],
          relayUrl: typeof packet.relayUrl === "string" ? packet.relayUrl.trim() : null,
        });
        setInviteInput("");
        setJoinDialogOpen(false);
        onSpacesChanged?.();
        onSelectSpace(res.space.id);
        fallbackBridge.onToast(`已加入共享空间「${res.sharedSpace.name}」`);
        onCloseSheet?.();
      } catch (err) {
        setJoinError(err instanceof Error ? err.message : "加入共享空间失败");
      } finally {
        setJoiningShared(false);
      }
      return;
    }

    if (onOpenSharedSpaces) {
      setJoinDialogOpen(false);
      setInviteInput("");
      onOpenSharedSpaces();
      onCloseSheet?.();
      return;
    }
    setJoinError("无法识别该邀请码，请核对完整的共享邀请链接或接入包");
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

  const joinSharedDialog = (
    <Dialog
      open={joinDialogOpen}
      onOpenChange={(next) => {
        setJoinDialogOpen(next);
        if (!next) setJoinError(null);
      }}
      title="加入共享空间"
      width="sm"
    >
      <form onSubmit={(e) => void handleJoinSharedSubmit(e)} className="p-5 space-y-4">
        {joinError ? (
          <ErrorBanner message={joinError} onDismiss={() => setJoinError(null)} />
        ) : null}
        <Input
          label="邀请链接或邀请码"
          aria-label="邀请链接或邀请码"
          size="sm"
          variant="surface"
          value={inviteInput}
          onValueChange={(v) => {
            setInviteInput(v);
            if (joinError) setJoinError(null);
          }}
          placeholder="粘贴 silan://join/... 链接、邀请码或接入包"
          autoFocus
        />
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          {onOpenSharedSpaces ? (
            <button
              type="button"
              onClick={() => {
                setJoinDialogOpen(false);
                onOpenSharedSpaces();
                onCloseSheet?.();
              }}
              className="text-micro text-accent-text hover:underline cursor-pointer bg-transparent border-0 p-0"
            >
              管理与创建共享空间…
            </button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setJoinDialogOpen(false)}>
              取消
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={joiningShared}>
              {joiningShared ? "加入中…" : "加入"}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );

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
          panelClassName="pt-1 space-y-0.5"
        >
          {archivedSpaces.map((sp) => (
            <div
              key={sp.id}
              className={`px-2 rounded-sm flex items-center justify-between gap-2 text-ink-muted ${
                isSheet ? "min-h-10" : "h-7"
              }`}
            >
              <span className="inline-flex items-center gap-2 min-w-0 text-caption">
                <Icon name="folder" size={14} className="shrink-0 opacity-60" />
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
            ? "pl-7 pr-2 pb-1 space-y-0.5"
            : "ml-2.5 pl-2.5 border-l border-hairline space-y-0.5"
        }
      >
        {sNotes.slice(0, noteLimit).map((note) => {
          const noteKey = `note:${note.id}`;
          const displayTitle = localTitleOverrides[noteKey] ?? (note.title || "未命名笔记");
          const isRenaming = renamingKey === noteKey;
          const active = activeNoteId === note.id;

          const rowNode = isRenaming ? (
            <div className="w-full h-7 px-2 flex items-center gap-1.5">
              <Icon
                name={isWikiNote(note) ? "bookOpen" : "fileText"}
                size={14}
                className="shrink-0 text-ink-muted"
              />
              <InlineRenameInput
                value={displayTitle}
                ariaLabel={`重命名笔记 ${displayTitle}`}
                onCommit={(nextTitle) => {
                  setRenamingKey(null);
                  setLocalTitleOverrides((p) => ({ ...p, [noteKey]: nextTitle }));
                  void renameNoteTitle(note, nextTitle, fallbackBridge);
                }}
                onCancel={() => setRenamingKey(null)}
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                onOpenNote(note.id);
                onCloseSheet?.();
              }}
              onKeyDown={(e) => {
                if (e.key === "F2") {
                  e.preventDefault();
                  e.stopPropagation();
                  setRenamingKey(noteKey);
                }
              }}
              className={`w-full px-2 rounded-sm flex items-center gap-1.5 text-left text-caption transition-colors cursor-pointer ${
                isSheet ? "min-h-10 px-3" : "h-7"
              } ${
                active
                  ? "bg-accent-soft text-accent-text font-medium"
                  : "text-ink-muted hover:bg-surface-hover hover:text-ink"
              }`}
            >
              <Icon
                name={isWikiNote(note) ? "bookOpen" : "fileText"}
                size={14}
                className={active ? "shrink-0 text-accent-text" : "shrink-0 text-ink-muted"}
              />
              <span className="truncate">{displayTitle}</span>
            </button>
          );

          if (isSheet) return <div key={note.id}>{rowNode}</div>;
          return (
            <ContextMenu
              key={note.id}
              items={buildNoteContextMenuItems({
                note,
                bridge: fallbackBridge,
                onOpen: () => onOpenNote(note.id),
                onOpenSplitWithSilan: () => {
                  if (onOpenSplitWithSilan) onOpenSplitWithSilan("note", note.id, note.spaceId);
                  else onOpenNote(note.id);
                },
                onStartRename: () => setRenamingKey(noteKey),
              })}
            >
              {rowNode}
            </ContextMenu>
          );
        })}

        {sCanvases.slice(0, canvasLimit).map((canvas) => {
          const cvKey = `canvas:${canvas.id}`;
          const displayTitle = localTitleOverrides[cvKey] ?? (canvas.title || "未命名画布");
          const isRenaming = renamingKey === cvKey;
          const isPinned = Boolean(pinnedCanvasIds?.has(canvas.id));
          const active = activeCanvasId === canvas.id;

          const rowNode = isRenaming ? (
            <div className="w-full h-7 px-2 flex items-center gap-1.5">
              <Icon name="layers" size={14} className="shrink-0 text-ink-muted" />
              <InlineRenameInput
                value={displayTitle}
                ariaLabel={`重命名画布 ${displayTitle}`}
                onCommit={(nextTitle) => {
                  setRenamingKey(null);
                  setLocalTitleOverrides((p) => ({ ...p, [cvKey]: nextTitle }));
                  void renameCanvasTitle(canvas, nextTitle, fallbackBridge);
                }}
                onCancel={() => setRenamingKey(null)}
              />
            </div>
          ) : (
            <div
              className={`group/cv w-full rounded-sm flex items-center justify-between gap-1 transition-colors ${
                isSheet ? "min-h-10 px-3" : "h-7 px-2"
              } ${
                active
                  ? "bg-accent-soft text-accent-text font-medium"
                  : "text-ink-muted hover:bg-surface-hover hover:text-ink"
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  onOpenCanvas(canvas.id);
                  onCloseSheet?.();
                }}
                onKeyDown={(e) => {
                  if (e.key === "F2") {
                    e.preventDefault();
                    e.stopPropagation();
                    setRenamingKey(cvKey);
                  }
                }}
                className="flex-1 min-w-0 flex items-center gap-1.5 text-left text-caption cursor-pointer"
              >
                <Icon
                  name="layers"
                  size={14}
                  className={active ? "shrink-0 text-accent-text" : "shrink-0 text-ink-muted"}
                />
                <span className="truncate">{displayTitle}</span>
              </button>
              {onTogglePinCanvas && !isSheet ? (
                <button
                  type="button"
                  aria-label={
                    isPinned ? `取消置顶画布 ${canvas.title}` : `置顶画布 ${canvas.title}`
                  }
                  title={isPinned ? "取消置顶" : "置顶到侧栏"}
                  onClick={(e) => {
                    e.stopPropagation();
                    onTogglePinCanvas(canvas.id);
                  }}
                  className={`size-5 rounded-xs items-center justify-center cursor-pointer shrink-0 ${
                    isPinned
                      ? "inline-flex text-accent"
                      : "hidden group-hover/cv:inline-flex text-ink-muted hover:text-ink"
                  }`}
                >
                  <Icon name="pin" size={12} />
                </button>
              ) : null}
            </div>
          );

          if (isSheet) return <div key={canvas.id}>{rowNode}</div>;
          return (
            <ContextMenu
              key={canvas.id}
              items={buildCanvasContextMenuItems({
                canvas,
                isPinned,
                onTogglePin: onTogglePinCanvas ? () => onTogglePinCanvas(canvas.id) : undefined,
                bridge: fallbackBridge,
                onOpen: () => onOpenCanvas(canvas.id),
                onOpenSplitWithSilan: () => {
                  if (onOpenSplitWithSilan) onOpenSplitWithSilan("canvas", canvas.id, canvas.spaceId);
                  else onOpenCanvas(canvas.id);
                },
                onStartRename: () => setRenamingKey(cvKey),
              })}
            >
              {rowNode}
            </ContextMenu>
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
        <div className="flex items-center justify-between gap-2">
          <span className="text-micro font-semibold text-ink-muted">空间</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setJoinError(null);
                setJoinDialogOpen(true);
              }}
              className="inline-flex items-center gap-1 h-8 px-2.5 rounded-pill bg-recessed text-micro font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer"
            >
              <Icon name="users" size="sm" />
              <span>加入共享空间…</span>
            </button>
            <button
              type="button"
              onClick={() => setCreatingSpace((v) => !v)}
              className="inline-flex items-center gap-1 h-8 px-3 rounded-pill bg-recessed text-micro font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer"
            >
              <Icon name="plus" size="sm" />
              <span>新建空间</span>
            </button>
          </div>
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
                    className="flex-1 min-w-0 min-h-11 pl-3 pr-2 flex items-center gap-2.5 text-left cursor-pointer"
                  >
                    <Icon
                      name={space.spaceKind === "shared" ? "users" : "folder"}
                      size="md"
                      className={
                        isActiveSpace ? "shrink-0 text-accent-text" : "shrink-0 text-ink-secondary"
                      }
                    />
                    <span className="text-body truncate flex-1">{space.name}</span>
                    {space.spaceKind === "shared" ? (
                      <Badge tone="accent" size="xs">
                        共享
                      </Badge>
                    ) : null}
                    {isActiveSpace ? (
                      <Icon name="check" size="md" strokeWidth={2} className="text-accent shrink-0" />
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
        {joinSharedDialog}
      </div>
    );
  }

  return (
    <div className="pt-2 border-t border-hairline space-y-0.5">
      <div className="px-2 h-6 flex items-center justify-between gap-1">
        <button
          type="button"
          aria-expanded={spacesExpanded}
          onClick={() => setSpacesExpanded((v) => !v)}
          className="h-6 flex-1 min-w-0 inline-flex items-center gap-1 text-left text-micro font-medium text-ink-muted hover:text-ink transition-colors cursor-pointer"
        >
          <Icon name={spacesExpanded ? "chevronDown" : "chevronRight"} size={12} />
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
            className="size-5 rounded-xs inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer shrink-0"
          >
            <Icon name="plus" size="sm" />
          </button>
        </Tooltip>
      </div>

      {spacesExpanded ? (
        <div className="pt-0.5 space-y-0.5">
          {creatingSpace ? (
            <form
              onSubmit={(e) => void handleCreateSpace(e)}
              className="px-1 pb-1.5 flex items-start gap-1"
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
            const spaceKey = `space:${space.id}`;
            const displaySpaceName = localTitleOverrides[spaceKey] ?? space.name;
            const isRenaming = renamingKey === spaceKey;
            const isActiveSpace =
              destination === "space" &&
              activeSpace?.id === space.id &&
              !activeNoteId &&
              !activeCanvasId;
            const isExpanded = Boolean(expandedSpaceIds[space.id]);
            const sNotes = allNotes.filter((n) => n.spaceId === space.id);
            const sCanvases = allCanvases.filter((c) => c.spaceId === space.id);
            const artifactCount = sNotes.length + sCanvases.length;

            const spaceRowNode = isRenaming ? (
              <div className="h-7 px-2 flex items-center gap-1.5">
                <Icon
                  name={space.spaceKind === "shared" ? "users" : "folder"}
                  size={15}
                  className="shrink-0 text-ink-muted"
                />
                <InlineRenameInput
                  value={displaySpaceName}
                  ariaLabel={`重命名空间 ${displaySpaceName}`}
                  onCommit={(nextName) => void commitSpaceRename(space, nextName)}
                  onCancel={() => setRenamingKey(null)}
                />
              </div>
            ) : (
              <div
                className={`group/space flex items-center h-7 px-1.5 rounded-sm transition-colors ${
                  isActiveSpace
                    ? "bg-accent-soft text-accent-text font-medium"
                    : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
                }`}
              >
                <button
                  type="button"
                  aria-label={`展开或收起 ${displaySpaceName}`}
                  onClick={() => toggleSpaceTree(space.id)}
                  className="w-[18px] h-[18px] rounded-xs inline-flex items-center justify-center text-ink-muted hover:text-ink shrink-0 cursor-pointer"
                >
                  <span className="inline-flex group-hover/space:hidden">
                    <Icon
                      name={space.spaceKind === "shared" ? "users" : "folder"}
                      size={15}
                      className={isActiveSpace ? "text-accent-text" : "text-ink-muted"}
                    />
                  </span>
                  <span className="hidden group-hover/space:inline-flex">
                    <Icon name={isExpanded ? "chevronDown" : "chevronRight"} size={14} />
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onSelectSpace(space.id);
                    if (artifactCount > 0) {
                      setExpandedSpaceIds((prev) => ({ ...prev, [space.id]: true }));
                    }
                  }}
                  onDoubleClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setRenamingKey(spaceKey);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "F2") {
                      e.preventDefault();
                      e.stopPropagation();
                      setRenamingKey(spaceKey);
                    }
                  }}
                  className="flex-1 min-w-0 h-7 pl-1.5 pr-1 flex items-center gap-1.5 text-left text-caption cursor-pointer"
                >
                  <span className="truncate flex-1">{displaySpaceName}</span>
                  {space.spaceKind === "shared" ? (
                    <Badge tone="accent" size="xs" className="shrink-0">
                      共享
                    </Badge>
                  ) : null}
                </button>

                {onCreateNote ? (
                  <Tooltip content={`在「${displaySpaceName}」新建笔记`} side="right">
                    <button
                      type="button"
                      aria-label={`在 ${displaySpaceName} 新建笔记`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onCreateNote(space.id);
                      }}
                      className="opacity-0 group-hover/space:opacity-100 focus-visible:opacity-100 size-5 rounded-xs inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-active transition-opacity cursor-pointer shrink-0"
                    >
                      <Icon name="plus" size={13} />
                    </button>
                  </Tooltip>
                ) : null}
              </div>
            );

            return (
              <div key={space.id} className="space-y-0.5">
                <ContextMenu
                  items={buildSpaceContextMenuItems({
                    space,
                    onCreateNote: () => onCreateNote?.(space.id),
                    onCreateCanvas: () => {
                      if (onCreateCanvas) onCreateCanvas(space.id);
                      else onSelectSpace(space.id);
                    },
                    onStartRename: () => setRenamingKey(spaceKey),
                    onMountFolder: () => {
                      onSelectSpace(space.id);
                      onRequestMountSpaceFolder?.(space.id);
                    },
                    onInviteMembers: () => {
                      onSelectSpace(space.id);
                      onRequestInviteSpace?.(space.id);
                    },
                    onArchiveOrForget: () => {
                      if (onArchiveOrForgetSpace) {
                        void onArchiveOrForgetSpace(space.id);
                      } else {
                        void spaceGovernanceApi.archiveSpace(space.id).catch(() => undefined);
                      }
                    },
                  })}
                >
                  {spaceRowNode}
                </ContextMenu>

                {isExpanded && artifactCount > 0
                  ? renderSpaceChildren(space, sNotes, sCanvases, artifactCount)
                  : null}
              </div>
            );
          })}

          <button
            type="button"
            onClick={() => {
              setJoinError(null);
              setJoinDialogOpen(true);
            }}
            className="w-full h-7 px-2 rounded-sm flex items-center gap-1.5 text-left text-micro text-ink-muted hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer"
          >
            <Icon name="users" size={13} className="shrink-0" />
            <span className="truncate">加入共享空间…</span>
          </button>

          {renderArchivedSection()}
        </div>
      ) : null}
      {joinSharedDialog}
    </div>
  );
}
