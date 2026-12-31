import { useState } from "react";
import type {
  CanvasDocument,
  NoteDocument,
  WorkspaceConversationSummary,
} from "@silan/contracts";
import { BotAvatar } from "@silan/ui/ai";
import {
  ContextMenu,
  DropdownMenu,
  Icon,
  InlineRenameInput,
} from "@silan/ui/components";
import type { BotItem } from "../transport/api.ts";
import {
  buildCanvasContextMenuItems,
  buildNoteContextMenuItems,
  renameCanvasTitle,
  renameNoteTitle,
  type ArtifactMutationBridge,
} from "./ArtifactContextMenuHelper.ts";

function isWikiNote(note: NoteDocument): boolean {
  return Boolean(
    note.tags?.includes("wiki") || note.pageKind === "wiki" || note.spaceId === "personal",
  );
}

export interface SidebarRecentConversationsListProps {
  readonly conversations: readonly WorkspaceConversationSummary[];
  readonly activeConversationId?: string;
  readonly onSelectConversation?: (conversationId: string) => void;
  readonly onRenameConversation?: (conversationId: string, nextTitle: string) => void;
  readonly onDeleteConversation?: (conversationId: string) => void;
  readonly onOpenChatDestination: () => void;
}

export function SidebarRecentConversationsList({
  conversations,
  activeConversationId,
  onSelectConversation,
  onRenameConversation,
  onDeleteConversation,
  onOpenChatDestination,
}: SidebarRecentConversationsListProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [convTitleOverrides, setConvTitleOverrides] = useState<Record<string, string>>({});

  const inlineConversations = conversations.slice(0, 5);
  const overflowConversations = conversations.slice(5);

  return (
    <div
      aria-label="近期对话列表"
      className="ml-3 pl-2.5 border-l border-hairline space-y-0.5"
    >
      {conversations.length === 0 ? (
        <div className="px-2 py-1 text-micro text-ink-muted">暂无历史对话</div>
      ) : (
        <>
          {inlineConversations.map((conv) => {
            const convKey = `conv:${conv.conversationId}`;
            const isCurrent = conv.conversationId === activeConversationId;
            const titleText =
              convTitleOverrides[conv.conversationId] ?? (conv.preview.trim() || "新对话");
            const isRenaming = renamingId === convKey;

            const convRow = isRenaming ? (
              <div className="h-7 px-2 flex items-center">
                <InlineRenameInput
                  value={titleText}
                  ariaLabel={`重命名对话 ${titleText}`}
                  onCommit={(nextTitle) => {
                    setRenamingId(null);
                    setConvTitleOverrides((p) => ({
                      ...p,
                      [conv.conversationId]: nextTitle,
                    }));
                    onRenameConversation?.(conv.conversationId, nextTitle);
                  }}
                  onCancel={() => setRenamingId(null)}
                />
              </div>
            ) : (
              <div
                className={`group/conv h-7 px-2 rounded-sm flex items-center justify-between gap-1 text-caption transition-colors ${
                  isCurrent
                    ? "bg-nav-active text-ink font-medium"
                    : "text-ink-muted hover:bg-nav-hover hover:text-ink"
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    onSelectConversation?.(conv.conversationId);
                    onOpenChatDestination();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "F2") {
                      e.preventDefault();
                      e.stopPropagation();
                      setRenamingId(convKey);
                    }
                  }}
                  className="flex-1 min-w-0 text-left truncate cursor-pointer"
                >
                  {titleText}
                </button>
                {onDeleteConversation ? (
                  <button
                    type="button"
                    aria-label={`删除对话 ${titleText}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteConversation(conv.conversationId);
                    }}
                    className="opacity-0 group-hover/conv:opacity-100 focus-visible:opacity-100 size-5 rounded-xs inline-flex items-center justify-center text-ink-muted hover:text-danger transition-opacity cursor-pointer shrink-0"
                  >
                    <Icon name="trash" size={12} />
                  </button>
                ) : null}
              </div>
            );

            return (
              <ContextMenu
                key={conv.conversationId}
                items={[
                  {
                    id: "rename-conv",
                    label: "重命名",
                    icon: "pencil",
                    shortcut: "F2",
                    onSelect: () => setRenamingId(convKey),
                  },
                  ...(onDeleteConversation
                    ? [
                        {
                          id: "delete-conv",
                          label: "删除对话",
                          icon: "trash" as const,
                          danger: true,
                          separatorBefore: true,
                          onSelect: () => onDeleteConversation(conv.conversationId),
                        },
                      ]
                    : []),
                ]}
              >
                {convRow}
              </ContextMenu>
            );
          })}

          {overflowConversations.length > 0 ? (
            <DropdownMenu
              side="right"
              align="start"
              items={overflowConversations.map((conv) => {
                const titleText =
                  convTitleOverrides[conv.conversationId] ?? (conv.preview.trim() || "新对话");
                return {
                  id: conv.conversationId,
                  label: titleText,
                  icon: "message" as const,
                  checked: conv.conversationId === activeConversationId,
                  onSelect: () => {
                    onSelectConversation?.(conv.conversationId);
                    onOpenChatDestination();
                  },
                };
              })}
              trigger={
                <button
                  type="button"
                  className="w-full h-7 px-2 rounded-sm flex items-center justify-between text-micro text-ink-muted hover:bg-nav-hover hover:text-ink transition-colors cursor-pointer"
                >
                  <span>更多对话…</span>
                  <span className="tabular-nums">{overflowConversations.length}</span>
                </button>
              }
            />
          ) : null}
        </>
      )}
    </div>
  );
}

export interface SidebarPinnedSectionProps {
  readonly pinnedBots: readonly BotItem[];
  readonly pinnedNotes: readonly NoteDocument[];
  readonly pinnedCanvases: readonly CanvasDocument[];
  readonly pinnedCanvasIds: ReadonlySet<string>;
  readonly activeNoteId: string | null;
  readonly activeCanvasId: string | null;
  readonly mutationBridge?: ArtifactMutationBridge;
  readonly onTogglePinBot: (botId: string) => void;
  readonly onTogglePinCanvas: (canvasId: string) => void;
  readonly onSummonOrOpenBot: (bot: BotItem) => void;
  readonly onOpenNote: (noteId: string) => void;
  readonly onOpenCanvas: (canvasId: string) => void;
  readonly onOpenSplitWithSilan?: (kind: "note" | "canvas", id: string, spaceId: string) => void;
}

export function SidebarPinnedSection({
  pinnedBots,
  pinnedNotes,
  pinnedCanvases,
  pinnedCanvasIds,
  activeNoteId,
  activeCanvasId,
  mutationBridge,
  onTogglePinBot,
  onTogglePinCanvas,
  onSummonOrOpenBot,
  onOpenNote,
  onOpenCanvas,
  onOpenSplitWithSilan,
}: SidebarPinnedSectionProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null);

  if (pinnedBots.length === 0 && pinnedNotes.length === 0 && pinnedCanvases.length === 0) {
    return null;
  }

  return (
    <section aria-label="置顶" className="pt-2 border-t border-hairline space-y-0.5">
      <div className="px-2 h-6 flex items-center text-micro font-medium text-ink-muted">置顶</div>

      {pinnedBots.map((bot) => (
        <div
          key={`pin_bot_${bot.id}`}
          className="group/pin w-full h-7 px-2 rounded-sm flex items-center justify-between gap-1 text-caption text-ink-secondary hover:bg-nav-hover hover:text-ink transition-colors"
        >
          <button
            type="button"
            onClick={() => onSummonOrOpenBot(bot)}
            className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
          >
            <BotAvatar role="researcher" size={15} status="idle" decorative />
            <span className="truncate">{bot.name}</span>
          </button>
          <button
            type="button"
            aria-label={`取消置顶 ${bot.name}`}
            onClick={() => onTogglePinBot(bot.id)}
            className="hidden group-hover/pin:inline-flex size-5 rounded-xs items-center justify-center text-ink-muted hover:text-ink cursor-pointer shrink-0"
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      ))}

      {pinnedNotes.map((note) => {
        const pinNoteKey = `pinnote:${note.id}`;
        const active = activeNoteId === note.id;
        const isRenaming = renamingId === pinNoteKey;
        const row =
          isRenaming && mutationBridge ? (
            <div className="h-7 px-2 flex items-center gap-1.5">
              <Icon name="pin" size={13} className="shrink-0 text-ink-muted" />
              <InlineRenameInput
                value={note.title || "未命名笔记"}
                ariaLabel={`重命名笔记 ${note.title}`}
                onCommit={(next) => {
                  setRenamingId(null);
                  void renameNoteTitle(note, next, mutationBridge);
                }}
                onCancel={() => setRenamingId(null)}
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onOpenNote(note.id)}
              onKeyDown={(e) => {
                if (e.key === "F2" && mutationBridge) {
                  e.preventDefault();
                  e.stopPropagation();
                  setRenamingId(pinNoteKey);
                }
              }}
              className={`w-full h-7 px-2 rounded-sm flex items-center gap-2 text-left text-caption transition-colors cursor-pointer ${
                active
                  ? "bg-nav-active text-ink font-medium"
                  : "text-ink-secondary hover:bg-nav-hover hover:text-ink"
              }`}
            >
              <Icon
                name={isWikiNote(note) ? "bookOpen" : "pin"}
                size={14}
                className={active ? "text-ink shrink-0" : "text-ink-muted shrink-0"}
              />
              <span className="truncate">{note.title || "未命名笔记"}</span>
            </button>
          );

        return mutationBridge ? (
          <ContextMenu
            key={`pin_note_${note.id}`}
            items={buildNoteContextMenuItems({
              note,
              bridge: mutationBridge,
              onOpen: () => onOpenNote(note.id),
              onOpenSplitWithSilan: () => {
                if (onOpenSplitWithSilan) onOpenSplitWithSilan("note", note.id, note.spaceId);
                else onOpenNote(note.id);
              },
              onStartRename: () => setRenamingId(pinNoteKey),
            })}
          >
            {row}
          </ContextMenu>
        ) : (
          <div key={`pin_note_${note.id}`}>{row}</div>
        );
      })}

      {pinnedCanvases.map((canvas) => {
        const pinCvKey = `pincv:${canvas.id}`;
        const active = activeCanvasId === canvas.id;
        const isRenaming = renamingId === pinCvKey;
        const row =
          isRenaming && mutationBridge ? (
            <div className="h-7 px-2 flex items-center gap-1.5">
              <Icon name="layers" size={14} className="shrink-0 text-ink-muted" />
              <InlineRenameInput
                value={canvas.title || "未命名画布"}
                ariaLabel={`重命名画布 ${canvas.title}`}
                onCommit={(next) => {
                  setRenamingId(null);
                  void renameCanvasTitle(canvas, next, mutationBridge);
                }}
                onCancel={() => setRenamingId(null)}
              />
            </div>
          ) : (
            <div
              className={`group/pincv w-full h-7 px-2 rounded-sm flex items-center justify-between gap-1 text-caption transition-colors ${
                active
                  ? "bg-nav-active text-ink font-medium"
                  : "text-ink-secondary hover:bg-nav-hover hover:text-ink"
              }`}
            >
              <button
                type="button"
                onClick={() => onOpenCanvas(canvas.id)}
                onKeyDown={(e) => {
                  if (e.key === "F2" && mutationBridge) {
                    e.preventDefault();
                    e.stopPropagation();
                    setRenamingId(pinCvKey);
                  }
                }}
                className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
              >
                <Icon
                  name="layers"
                  size={14}
                  className={active ? "text-ink shrink-0" : "text-ink-muted shrink-0"}
                />
                <span className="truncate">{canvas.title || "未命名画布"}</span>
              </button>
              {pinnedCanvasIds.has(canvas.id) ? (
                <button
                  type="button"
                  aria-label={`取消置顶画布 ${canvas.title}`}
                  onClick={() => onTogglePinCanvas(canvas.id)}
                  className="hidden group-hover/pincv:inline-flex size-5 rounded-xs items-center justify-center text-ink-muted hover:text-ink cursor-pointer shrink-0"
                >
                  <Icon name="x" size={12} />
                </button>
              ) : null}
            </div>
          );

        return mutationBridge ? (
          <ContextMenu
            key={`pin_cv_${canvas.id}`}
            items={buildCanvasContextMenuItems({
              canvas,
              isPinned: pinnedCanvasIds.has(canvas.id),
              onTogglePin: () => onTogglePinCanvas(canvas.id),
              bridge: mutationBridge,
              onOpen: () => onOpenCanvas(canvas.id),
              onOpenSplitWithSilan: () => {
                if (onOpenSplitWithSilan) onOpenSplitWithSilan("canvas", canvas.id, canvas.spaceId);
                else onOpenCanvas(canvas.id);
              },
              onStartRename: () => setRenamingId(pinCvKey),
            })}
          >
            {row}
          </ContextMenu>
        ) : (
          <div key={`pin_cv_${canvas.id}`}>{row}</div>
        );
      })}
    </section>
  );
}
