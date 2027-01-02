import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { NoteDocument, Space, WorkspaceConversationSummary } from "@silan/contracts";
import {
  SilanDock,
  type ApprovalGrantDecision,
  type HonestReceiptArtifactChip,
  type HonestReceiptMoveSpaceOption,
  type SilanDockApproval,
  type SilanDockTurn,
} from "@silan/ui/ai";
import { toast } from "@silan/ui/components";
import type { useSilanDock } from "../hooks/useSilanDock.ts";
import type { useWorkspaceData } from "../hooks/useWorkspaceData.ts";
import {
  cleanConversationPreviewTitle,
  normalizeApprovalDiffs,
} from "../lib/dock-context.ts";
import {
  buildContextualQuickPrompts,
  buildSilanMentionItems,
  markdownToNotePayload,
} from "../lib/shell-layout.ts";
import { moveNoteToSpace, silanApi } from "../transport/api.ts";
import { SpaceGovernanceDrawers, type SpaceDrawerKind } from "./SpaceGovernanceDrawers.tsx";

export async function saveTurnMarkdownAsNote(input: {
  readonly markdown: string;
  readonly targetSpaceId: string | null | undefined;
  readonly targetSpaceName?: string | null;
  readonly turnId?: string;
  readonly upsertNote: (note: NoteDocument) => void;
  readonly onOpenArtifact: (
    artifactId: string,
    kind?: "note" | "canvas" | "bot",
    spaceId?: string,
  ) => void;
  readonly onNoteSavedReceipt?: (
    turnId: string | undefined,
    note: NoteDocument,
    spaceName?: string,
  ) => void;
  readonly showToast: (msg: string) => void;
}): Promise<NoteDocument | null> {
  if (!input.targetSpaceId) {
    input.showToast("请先创建一个空间再沉淀笔记");
    return null;
  }
  const parsed = markdownToNotePayload(input.markdown);
  try {
    const res = await silanApi.createNote(input.targetSpaceId, {
      title: parsed.title,
      blocks: parsed.blocks,
    });
    input.upsertNote(res.note);
    const spaceName = input.targetSpaceName?.trim() || undefined;
    input.onNoteSavedReceipt?.(input.turnId, res.note, spaceName);
    const toastTitle = spaceName ? `已存到「${spaceName}」` : "已沉淀为笔记";
    toast({
      title: toastTitle,
      description: res.note.title,
      tone: "success",
      action: {
        label: "分屏查看",
        onClick: () => input.onOpenArtifact(res.note.id, "note", res.note.spaceId),
      },
    });
    return res.note;
  } catch (err) {
    input.showToast(`沉淀笔记失败：${err instanceof Error ? err.message : "未知错误"}`);
    return null;
  }
}

export function usePersistentPersonalConversations(
  dock: ReturnType<typeof useSilanDock>,
  usePersonalGlobalChat: boolean,
  authReady: boolean,
) {
  const [cachedPersonalConvs, setCachedPersonalConvs] = useState<
    readonly WorkspaceConversationSummary[]
  >([]);
  const pendingSelectRef = useRef<string | null>(null);

  useEffect(() => {
    if (usePersonalGlobalChat) {
      setCachedPersonalConvs(dock.conversations);
      if (pendingSelectRef.current && !dock.loadingHistory) {
        const targetConv = pendingSelectRef.current;
        pendingSelectRef.current = null;
        void dock.selectConversation(targetConv);
      }
      return;
    }
    if (!authReady) return;
    void silanApi
      .listConversations("personal")
      .then((res) => {
        if (res.conversations && res.conversations.length > 0) {
          setCachedPersonalConvs(
            res.conversations.map((c) => {
              const cleaned = cleanConversationPreviewTitle(c.preview);
              return cleaned && cleaned !== c.preview ? { ...c, preview: cleaned } : c;
            }),
          );
        }
      })
      .catch(() => undefined);
  }, [authReady, dock, dock.conversations, dock.loadingHistory, usePersonalGlobalChat]);

  const selectSidebarConversation = useCallback(
    (convId: string) => {
      if (usePersonalGlobalChat) void dock.selectConversation(convId);
      else pendingSelectRef.current = convId;
    },
    [dock, usePersonalGlobalChat],
  );

  const renameSidebarConversation = useCallback(
    (convId: string, nextTitle: string) => {
      setCachedPersonalConvs((prev) =>
        prev.map((c) => (c.conversationId === convId ? { ...c, preview: nextTitle } : c)),
      );
      void dock.renameConversation(convId, nextTitle);
    },
    [dock],
  );

  const deleteSidebarConversation = useCallback(
    (convId: string) => {
      setCachedPersonalConvs((prev) => prev.filter((c) => c.conversationId !== convId));
      void dock.deleteConversation(convId);
    },
    [dock],
  );

  return {
    sidebarConversations: usePersonalGlobalChat ? dock.conversations : cachedPersonalConvs,
    selectSidebarConversation,
    renameSidebarConversation,
    deleteSidebarConversation,
  };
}

export interface BuildInlineGovernanceNodeOptions {
  readonly activeDrawer: SpaceDrawerKind | null;
  readonly onCloseDrawer: () => void;
  readonly space: Space | null;
  readonly labMode: boolean;
  readonly dock: ReturnType<typeof useSilanDock>;
  readonly onOpenNoteId: (noteId: string) => void;
  readonly onSpaceUpdated: (updated: Space) => void;
  readonly onSpaceImported: (imported: Space) => void;
  readonly onForgetSpace?: (spaceId: string) => Promise<void>;
  readonly showToast: (msg: string) => void;
}

export function buildInlineGovernanceNode({
  activeDrawer,
  onCloseDrawer,
  space,
  labMode,
  dock,
  onOpenNoteId,
  onSpaceUpdated,
  onSpaceImported,
  onForgetSpace,
  showToast,
}: BuildInlineGovernanceNodeOptions): ReactNode {
  if (!activeDrawer) return null;
  return (
    <SpaceGovernanceDrawers
      activeDrawer={activeDrawer}
      onClose={onCloseDrawer}
      space={space}
      labMode={labMode}
      activeConversationId={dock.activeConversationId ?? null}
      onSelectConversation={(convId) => {
        void dock.selectConversation(convId);
        onCloseDrawer();
      }}
      onStartNewConversation={() => {
        dock.startNewConversation();
        onCloseDrawer();
      }}
      onDeletedConversation={(convId) => {
        if (dock.activeConversationId === convId) dock.startNewConversation();
        void dock.refreshConversations();
      }}
      onResumeRecovery={({ conversationId }) => {
        void dock.selectConversation(conversationId);
        onCloseDrawer();
      }}
      onOpenNoteId={onOpenNoteId}
      onApplyDelegationPrompt={(prompt) => dock.askAboutSelection(prompt)}
      onSpaceUpdated={onSpaceUpdated}
      onSpaceImported={onSpaceImported}
      onForgetSpace={onForgetSpace}
      onToast={showToast}
    />
  );
}

export interface UseSilanDockSurfacesOptions {
  readonly dock: ReturnType<typeof useSilanDock>;
  readonly workspace: ReturnType<typeof useWorkspaceData>;
  readonly contextLabel?: string;
  readonly hasActiveNote: boolean;
  readonly hasActiveCanvas: boolean;
  readonly isStudioMode: boolean;
  readonly isTauriDesktop: boolean;
  readonly rightRailEffectiveOpen: boolean;
  readonly miniChatOpen: boolean;
  readonly splitFromChatActive: boolean;
  readonly onToggleRightRail: () => void;
  readonly onSetMiniChatOpen: (open: boolean) => void;
  readonly onOpenRightSidebar: () => void;
  readonly onReturnToFullChat: () => void;
  readonly onMobileBackFromChat: () => void;
  readonly onOpenProviderSettings: () => void;
  readonly onSaveTurnAsNote: (markdown: string, turnId?: string) => void;
  readonly onOpenArtifact: (
    artifactId: string,
    kind?: "note" | "canvas" | "bot",
    spaceId?: string,
  ) => void;
  readonly showToast: (msg: string) => void;
}

export interface SilanDockSurfacesResult {
  readonly normalizedActiveApproval: SilanDockApproval | null;
  readonly bottomSilanDock: ReactNode;
  readonly fullPageChatElement: ReactNode;
  readonly embeddedRightMiniChat: ReactNode;
}

export function useSilanDockSurfaces({
  dock,
  workspace,
  contextLabel,
  hasActiveNote,
  hasActiveCanvas,
  isStudioMode,
  isTauriDesktop,
  rightRailEffectiveOpen,
  miniChatOpen,
  splitFromChatActive: _splitFromChatActive,
  onToggleRightRail,
  onSetMiniChatOpen,
  onOpenRightSidebar,
  onReturnToFullChat,
  onMobileBackFromChat,
  onOpenProviderSettings,
  onSaveTurnAsNote,
  onOpenArtifact,
  showToast,
}: UseSilanDockSurfacesOptions): SilanDockSurfacesResult {
  const normalizedDockTurns = useMemo<SilanDockTurn[]>(
    () =>
      dock.turns.map((turn) =>
        turn.approval
          ? { ...turn, approval: normalizeApprovalDiffs(turn.approval) ?? undefined }
          : turn,
      ),
    [dock.turns],
  );

  const normalizedActiveApproval = useMemo(
    () => normalizeApprovalDiffs(dock.activeApproval),
    [dock.activeApproval],
  );

  const mentionItems = useMemo(
    () =>
      buildSilanMentionItems({
        spaces: workspace.spaces,
        bots: workspace.bots,
        allNotes: workspace.allNotes,
        allCanvases: workspace.allCanvases,
        mounts: workspace.spaceContents?.mounts,
      }),
    [
      workspace.allCanvases,
      workspace.allNotes,
      workspace.bots,
      workspace.spaceContents?.mounts,
      workspace.spaces,
    ],
  );

  const quickPrompts = useMemo(
    () =>
      buildContextualQuickPrompts({
        hasActiveNote,
        hasActiveCanvas,
        activeSpaceName: workspace.activeSpace?.name,
      }),
    [hasActiveCanvas, hasActiveNote, workspace.activeSpace?.name],
  );

  const moveSpaceOptions = useMemo<readonly HonestReceiptMoveSpaceOption[]>(
    () => workspace.spaces.map((s) => ({ id: s.id, name: s.name })),
    [workspace.spaces],
  );

  const handleMoveArtifactSpace = useCallback(
    async (artifact: HonestReceiptArtifactChip, targetSpaceId: string) => {
      if (artifact.kind !== "note" || !targetSpaceId) return;
      const sourceSpaceId =
        artifact.spaceId ??
        workspace.allNotes.find((n) => n.id === artifact.id)?.spaceId ??
        workspace.activeSpaceId ??
        "personal";
      if (sourceSpaceId === targetSpaceId) return;
      const targetSpace = workspace.spaces.find((s) => s.id === targetSpaceId);
      const targetSpaceName = targetSpace?.name ?? targetSpaceId;
      try {
        const moved = await moveNoteToSpace(sourceSpaceId, artifact.id, targetSpaceId);
        workspace.upsertNote(moved.note);
        dock.updateArtifactReceiptSpace(artifact.id, moved.targetSpaceId, targetSpaceName);
        showToast(`已移至「${targetSpaceName}」`);
      } catch (err) {
        showToast(`移动笔记失败：${err instanceof Error ? err.message : "未知错误"}`);
      }
    },
    [dock, showToast, workspace],
  );

  const handleDockModeChange = (nextMode: typeof dock.mode) => {
    if (nextMode === "docked") {
      onOpenRightSidebar();
      onSetMiniChatOpen(true);
      dock.setMode("pill");
      return;
    }
    if (nextMode === "pill" && miniChatOpen) onSetMiniChatOpen(false);
    dock.setMode(nextMode);
  };

  const sharedDockProps = {
    onModeChange: handleDockModeChange,
    status: dock.status,
    statusSummary: dock.statusSummary,
    contextLabel,
    contextAttached: dock.contextAttached,
    onToggleContext: dock.toggleContext,
    draft: dock.draft,
    onDraftChange: dock.setDraft,
    modelLabel: workspace.modelLabel,
    providerOptions: workspace.promptProviders,
    selectedProviderId: dock.selectedProviderId,
    onSelectProvider: dock.setSelectedProviderId,
    selectedModelId: dock.selectedModelId,
    onSelectModel: dock.setSelectedModelId,
    thinkingEffort: dock.thinkingEffort,
    onThinkingEffortChange: dock.setThinkingEffort,
    attachments: dock.attachments,
    onAttachFiles: (files: readonly File[]) => void dock.attachFiles(files),
    onRemoveAttachment: dock.removeAttachment,
    turns: normalizedDockTurns,
    tasks: dock.tasks,
    activeApproval: normalizedActiveApproval,
    latestReceipt: dock.latestReceipt,
    busyAction: dock.busyAction,
    rightRailOpen: rightRailEffectiveOpen,
    onToggleRightRail,
    reserveWindowControlsInset: isTauriDesktop && !rightRailEffectiveOpen,
    onStartNewConversation: dock.startNewConversation,
    onRenameConversation: (title: string) => {
      if (dock.activeConversationId) {
        void dock.renameConversation(dock.activeConversationId, title);
      }
    },
    onOpenProviderSettings,
    onSaveTurnAsNote,
    onEditUserTurn: (id: string, text: string) => void dock.editAndResendTurn(id, text),
    onRegenerateTurn: (id: string, p?: string, m?: string) => void dock.regenerateTurn(id, p, m),
    onExpandToFullChat: onReturnToFullChat,
    mentionItems,
    quickPrompts,
    moveSpaceOptions,
    onMoveArtifactSpace: (artifact: HonestReceiptArtifactChip, targetSpaceId: string) => {
      void handleMoveArtifactSpace(artifact, targetSpaceId);
    },
    onSubmit: (p: string) => void dock.submitPrompt(p),
    onSteer: (instruction: string) => void dock.steer(instruction),
    onStop: dock.stop,
    onDecideApproval: (id: string, approve: boolean, note?: string) =>
      void dock.decideApproval(id, approve, { reason: note, continueRun: approve }),
    onApproveWithGrant: (id: string, reason?: string, grantDecision?: ApprovalGrantDecision) =>
      void dock.approveWithGrant(id, reason, grantDecision, true),
    onApproveAndContinue: (id: string, note?: string, grantDecision?: ApprovalGrantDecision) =>
      void dock.approveWithGrant(id, note, grantDecision, true),
    onUndoReceipt: (id: string) => void dock.undoReceipt(id),
    onOpenArtifact,
    onClearConversation: dock.clearConversation,
    onCopyMessage: (content: string) => {
      void navigator.clipboard?.writeText(content);
      showToast("已复制回复内容");
    },
  };

  const bottomSilanDock = (
    <SilanDock
      {...sharedDockProps}
      mode={dock.mode}
      hideMobileBar={!isStudioMode}
      onSubmit={(promptText) => {
        const isDesktopViewport =
          typeof window === "undefined" ||
          typeof window.matchMedia !== "function" ||
          window.matchMedia("(min-width: 768px)").matches;
        if (isDesktopViewport) {
          onOpenRightSidebar();
          onSetMiniChatOpen(true);
          dock.setMode("pill");
        } else {
          dock.setMode("full");
        }
        void dock.submitPrompt(promptText);
      }}
    />
  );

  const fullPageChatElement = (
    <SilanDock
      {...sharedDockProps}
      mode="page"
      pageHeaderSpaceLabel={workspace.activeSpace?.name}
      conversationTitle={
        dock.conversations.find((c) => c.conversationId === dock.activeConversationId)?.preview ||
        undefined
      }
      onMobileBack={onMobileBackFromChat}
    />
  );

  const embeddedRightMiniChat = (
    <SilanDock
      {...sharedDockProps}
      mode="docked"
      embedded
      onModeChange={(next) => {
        if (next === "pill") onSetMiniChatOpen(false);
        else if (next === "full") {
          onReturnToFullChat();
        }
      }}
    />
  );

  return {
    normalizedActiveApproval,
    bottomSilanDock,
    fullPageChatElement,
    embeddedRightMiniChat,
  };
}
