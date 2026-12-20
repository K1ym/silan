import type { ReactNode, RefObject } from "react";
import { ConversationStream } from "@/components/ConversationStream";
import { HeroStage } from "@/components/HeroStage";
import { PromptBar } from "@/components/PromptBar";
import { TuckedTray } from "@/components/TuckedTray";
import { BotStudioWorkspace } from "@/features/bots/BotStudioWorkspace";
import { KnowledgeWorkspace, type KnowledgeJump } from "@/features/knowledge/KnowledgeWorkspace";
import { NowWorkspace } from "@/features/now/NowWorkspace";
import type { FolderWorkbenchTab } from "@/features/space/SpaceHomeView";
import { SpaceWorkspace } from "@/features/space/SpaceWorkspace";
import type { useSilanStore } from "@/hooks/useSilanStore";
import {
  MAIN_BRAIN_PERSONA,
  type ActiveAppView,
  type AttachedChip,
  type CompareDocInput,
  type ConversationTurn,
  type Persona,
  type SessionThreadSummary,
  type SpaceItem,
  type TurnSaveMeta,
  type WorkbenchTarget,
} from "@/types/domain";
import type { SilanMotionState } from "@/ui/SilanLogo";

export function WorkspaceStage({
  store,
  activeView,
  isFreshHome,
  sessionKey,
  persona,
  activeSpaceId,
  effectiveSpaceId,
  activeSpace,
  turns,
  activeThreadId = null,
  sessionThreads,
  inFlight,
  isBusy,
  flowerState,
  isDesktop,
  topbarEl,
  workbenchOpen,
  folderTab,
  workbenchTarget,
  knowledgeJump,
  rulingJump,
  commitJump,
  focusTrigger,
  dismissOverlaySignal,
  draftRestore = null,
  onClearDraftRestore,
  heroOverlayOpen,
  streamScrollRef,
  onSelectPersona,
  onSelectSpaceFromChin,
  onOpenSpaceStudio,
  onReturnToSpaceHome,
  onSelectSessionThread,
  onSetWorkbenchOpen,
  onSelectFolderTab,
  onSelectWorkbenchTarget,
  onOpenAllSpaces,
  onOpenWorkbenchNote,
  onOpenWorkbenchFiles,
  onOpenWorkbenchCitations,
  onOpenWorkbenchDefault,
  onOverlayChange,
  onSendPrompt,
  onLaunchCompare,
  onStartFreshWithPersona,
  onSaveTurnToNote,
  onRecordRuling,
  onRecordMemory,
  onOpenSettings,
  onNotify,
}: {
  store: ReturnType<typeof useSilanStore>;
  activeView: ActiveAppView;
  isFreshHome: boolean;
  sessionKey: number;
  persona: Persona;
  activeSpaceId: string | null;
  effectiveSpaceId: string | null;
  activeSpace: SpaceItem | null;
  turns: ConversationTurn[];
  activeThreadId?: string | null;
  sessionThreads: SessionThreadSummary[];
  inFlight: { prompt: string; speaker: Persona; spaceId: string | null; startedAtMs: number } | null;
  isBusy: boolean;
  flowerState: SilanMotionState;
  isDesktop: boolean;
  topbarEl?: ReactNode;
  workbenchOpen: boolean;
  folderTab: FolderWorkbenchTab;
  workbenchTarget: WorkbenchTarget;
  knowledgeJump: KnowledgeJump;
  rulingJump: { id: string; nonce: number } | null;
  commitJump: { id: string; nonce: number } | null;
  focusTrigger: number;
  dismissOverlaySignal: number;
  draftRestore?: { text: string; chips: AttachedChip[]; nonce: number } | null;
  onClearDraftRestore?: () => void;
  heroOverlayOpen: boolean;
  streamScrollRef: RefObject<HTMLDivElement | null>;
  onSelectPersona: (p: Persona) => void;
  onSelectSpaceFromChin: (id: string | null) => void;
  onOpenSpaceStudio: (id: string) => void;
  onReturnToSpaceHome: () => void;
  onSelectSessionThread: (t: SessionThreadSummary) => void;
  onSetWorkbenchOpen: (open: boolean) => void;
  onSelectFolderTab: (tab: FolderWorkbenchTab) => void;
  onSelectWorkbenchTarget: (target: WorkbenchTarget) => void;
  onOpenAllSpaces: () => void;
  onOpenWorkbenchNote: (spaceId: string, noteId?: string) => void;
  onOpenWorkbenchFiles: (spaceId: string) => void;
  onOpenWorkbenchCitations: (turnId: string) => void;
  onOpenWorkbenchDefault: () => void;
  onOverlayChange: (open: boolean) => void;
  onSendPrompt: (
    text: string,
    chips?: AttachedChip[],
    opts?: { overridePersona?: Persona; restoreFocus?: boolean },
  ) => Promise<boolean> | boolean;
  onLaunchCompare: (docs: [CompareDocInput, CompareDocInput]) => void;
  onStartFreshWithPersona: (p: Persona, preferredSpaceId?: string | null) => void;
  onSaveTurnToNote: (turn: Extract<ConversationTurn, { role: "agent" }>) => Promise<boolean>;
  onRecordRuling: (chosen: string, flipCondition: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onRecordMemory: (quote: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onOpenSettings: () => void;
  onNotify: (msg: string) => void;
}) {
  if (activeView === "now") {
    return (
      <NowWorkspace
        spaces={store.spaces}
        commitments={store.commitments}
        conflicts={store.conflicts}
        effects={store.effects}
        delibsBySpace={store.delibsBySpace}
        commitJump={commitJump}
        onToggleCommitment={store.toggleCommitmentDone}
        onResolveConflict={store.resolveConflict}
        onDecideEffect={store.decideEffect}
        onOpenSpace={onOpenSpaceStudio}
        onNotify={onNotify}
      />
    );
  }

  if (activeView === "knowledge") {
    return (
      <KnowledgeWorkspace
        spaces={store.spaces}
        notesBySpace={store.notesBySpace}
        memories={store.memories}
        conflicts={store.conflicts}
        memoriesError={store.sectionErrors.memories}
        jumpTarget={knowledgeJump}
        onSetMemoryStatus={store.setMemoryStatus}
        onUpdateMemory={store.updateMemoryEntry}
        onDeleteMemory={store.deleteMemoryEntry}
        onResolveConflict={store.resolveConflict}
        onOpenSpace={onOpenSpaceStudio}
        onOpenWorkbenchNote={(spId, noteId) => onOpenWorkbenchNote(spId, noteId)}
        onAskCompare={onLaunchCompare}
        onEnsureSpaceLoaded={store.ensureSpaceLoaded}
        onNotify={onNotify}
      />
    );
  }

  if (activeView === "bots") {
    return (
      <BotStudioWorkspace
        bots={store.bots}
        spaces={store.spaces}
        onCreateBot={store.createBotRecord}
        onUpdateBotPolicy={store.updateBotPolicy}
        onToggleSpaceMount={store.toggleBotSpaceMount}
        onArchiveOrWakeBot={store.archiveOrWakeBot}
        onStartChatWithPersona={onStartFreshWithPersona}
        onNotify={onNotify}
      />
    );
  }

  if (activeView === "space" && activeSpace) {
    const spaceCommits = store.commitments.filter((c) => c.spaceId === activeSpace.id);
    return (
      <SpaceWorkspace
        space={activeSpace}
        spaces={store.activeSpaces}
        notes={store.notesBySpace[activeSpace.id] ?? []}
        deliberations={store.delibsBySpace[activeSpace.id] ?? []}
        commitments={spaceCommits}
        spaceBots={store.spaceBotsBySpace[activeSpace.id] ?? []}
        workstreams={store.workstreamsBySpace[activeSpace.id] ?? []}
        bots={store.bots}
        threads={sessionThreads}
        turns={turns}
        activeThreadId={activeThreadId}
        inFlight={inFlight}
        isBusy={isBusy}
        persona={persona}
        sessionKey={sessionKey}
        focusTrigger={focusTrigger}
        dismissOverlaySignal={dismissOverlaySignal}
        draftRestore={draftRestore}
        streamScrollRef={streamScrollRef}
        isDesktop={isDesktop}
        topbarEl={topbarEl}
        workbenchOpen={workbenchOpen}
        workbenchTab={folderTab}
        workbenchTarget={workbenchTarget}
        effects={store.effects}
        memories={store.memories}
        spendSummary={store.spendSummary}
        providerOverview={store.providerOverview}
        sectionErrors={store.sectionErrors}
        rulingJump={rulingJump}
        onClearDraftRestore={onClearDraftRestore}
        onSelectPersona={onSelectPersona}
        onSelectSpace={onSelectSpaceFromChin}
        onReturnToSpaceHome={onReturnToSpaceHome}
        onSelectThread={onSelectSessionThread}
        onSetWorkbenchOpen={onSetWorkbenchOpen}
        onSelectWorkbenchTab={onSelectFolderTab}
        onSelectWorkbenchTarget={onSelectWorkbenchTarget}
        onCreateNote={store.createSpaceNote}
        onUpdateNoteBlocks={store.updateNoteBlocks}
        onDeleteNote={store.deleteSpaceNote}
        onUpdateMountedFolders={store.updateSpaceMountedFolders}
        onToggleCommitment={store.toggleCommitmentDone}
        onDecideEffect={store.decideEffect}
        onSubmitPrompt={({ text, chips }) => onSendPrompt(text, chips, { restoreFocus: true })}
        onSaveTurnToNote={onSaveTurnToNote}
        onRecordRuling={onRecordRuling}
        onRecordMemory={onRecordMemory}
        onOpenSettings={onOpenSettings}
        onNotify={onNotify}
      />
    );
  }

  const activeNotes = effectiveSpaceId ? (store.notesBySpace[effectiveSpaceId] ?? []) : [];
  const pendingEffect =
    store.effects.find(
      (e) =>
        (e.state === "Proposed" || e.state === "Prepared") &&
        (!effectiveSpaceId || !e.spaceId || e.spaceId === effectiveSpaceId),
    ) ?? null;

  if (isFreshHome) {
    return (
      <HeroStage
        sessionKey={sessionKey}
        persona={persona}
        spaces={store.activeSpaces}
        activeSpace={activeSpace}
        activeSpaceId={activeSpaceId}
        activeSpaceNotes={activeNotes}
        bots={store.bots}
        flowerState={flowerState}
        busy={isBusy}
        focusTrigger={focusTrigger}
        dismissOverlaySignal={dismissOverlaySignal}
        draftRestore={draftRestore}
        onClearDraftRestore={onClearDraftRestore}
        heroOverlayOpen={heroOverlayOpen}
        onSelectPersona={onSelectPersona}
        onSelectSpace={onSelectSpaceFromChin}
        onOpenDocuments={() => {
          if (activeSpaceId) onOpenWorkbenchNote(activeSpaceId);
          else onOpenWorkbenchDefault();
        }}
        onOpenFiles={() => {
          if (activeSpaceId) onOpenWorkbenchFiles(activeSpaceId);
        }}
        onOpenAllSpaces={onOpenAllSpaces}
        onOpenWorkbench={onOpenWorkbenchDefault}
        onOverlayChange={onOverlayChange}
        onNotify={onNotify}
        onSubmitPrompt={({ text, chips }) => onSendPrompt(text, chips, { restoreFocus: true })}
      />
    );
  }

  return (
    <>
      <ConversationStream
        turns={turns}
        inFlight={inFlight}
        threadId={activeThreadId}
        scrollContainerRef={streamScrollRef}
        onSaveToNote={onSaveTurnToNote}
        onRecordRuling={onRecordRuling}
        onRecordMemory={onRecordMemory}
        onInspectCitations={onOpenWorkbenchCitations}
        onOpenSettings={onOpenSettings}
        onNotify={onNotify}
      />

      <div className="composer-dock bg-page">
        <div className="mx-auto w-full max-w-[680px] px-4 md:px-6" style={{ viewTransitionName: "composer" }}>
          <TuckedTray
            pendingEffect={pendingEffect}
            persona={persona}
            onDecideEffect={store.decideEffect}
            onResetPersona={() => onSelectPersona(MAIN_BRAIN_PERSONA)}
            onNotify={onNotify}
          />
          <PromptBar
            key={sessionKey}
            mode="docked"
            persona={persona}
            spaces={store.activeSpaces}
            activeSpaceId={effectiveSpaceId}
            activeSpaceNotes={activeNotes}
            bots={store.bots}
            busy={isBusy}
            focusTrigger={focusTrigger}
            dismissOverlaySignal={dismissOverlaySignal}
            draftRestore={draftRestore}
            onClearDraftRestore={onClearDraftRestore}
            onSelectPersona={onSelectPersona}
            onSelectSpace={onSelectSpaceFromChin}
            onOpenDocuments={() => {
              if (effectiveSpaceId) onOpenWorkbenchNote(effectiveSpaceId);
              else onOpenWorkbenchDefault();
            }}
            onNotify={onNotify}
            onSubmit={({ text, chips }) => onSendPrompt(text, chips, { restoreFocus: true })}
          />
        </div>
      </div>
    </>
  );
}
