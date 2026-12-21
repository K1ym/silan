import { useCallback, useMemo, useState, type RefObject } from "react";
import { ConversationStream } from "@/components/ConversationStream";
import { HeroStage } from "@/components/HeroStage";
import { PromptBar } from "@/components/PromptBar";
import { pickVisibleTrayEffect, TuckedTray } from "@/components/TuckedTray";
import { BotStudioWorkspace } from "@/features/bots/BotStudioWorkspace";
import { KnowledgeWorkspace, type KnowledgeJump } from "@/features/knowledge/KnowledgeWorkspace";
import { TodayWorkspace } from "@/features/today/TodayWorkspace";
import { PlaybooksWorkspace } from "@/features/playbooks/PlaybooksWorkspace";
import type { SharedSpaceForgetReceiptPayload } from "@/features/shared/SharedSpaceForgetModal";
import type { FolderWorkbenchTab } from "@/features/space/SpaceHomeView";
import { SpaceWorkspace } from "@/features/space/SpaceWorkspace";
import type { useSilanStore } from "@/hooks/useSilanStore";
import type { ResolvedThinkingCapability } from "@/lib/thinkingCatalog";
import type { ThinkingEffort } from "@/lib/v04Contracts";
import type { PromptSteeringProps } from "@/lib/v055Contracts";
import type { DaemonSpaceBot } from "@/api/silanTypes";
import {
  MAIN_BRAIN_PERSONA,
  type ActiveAppView,
  type AttachedChip,
  type CompareDocInput,
  type ConversationTurn,
  type Persona,
  type SessionThreadSummary,
  type SpaceCommitment,
  type SpaceItem,
  type SpaceNote,
  type TurnSaveMeta,
  type WorkbenchTarget,
} from "@/types/domain";
import type { SilanMotionState } from "@/ui/SilanLogo";

const EMPTY_NOTES: SpaceNote[] = [];
const EMPTY_COMMITS: SpaceCommitment[] = [];
const EMPTY_SPACE_BOTS: DaemonSpaceBot[] = [];

export function WorkspaceStage({
  store,
  activeView,
  isFreshHome,
  sessionKey,
  spaceResetNonce = 0,
  persona,
  activeSpaceId,
  effectiveSpaceId,
  activeSpace,
  turns,
  activeThreadId = null,
  sessionThreads,
  inFlight,
  loadingThread = false,
  isBusy,
  steering,
  flowerState,
  knowledgeJump,
  rulingJump,
  commitJump,
  focusTrigger,
  dismissOverlaySignal,
  draftRestore = null,
  onClearDraftRestore,
  thinkingCapability = null,
  thinkingEffort,
  onChangeThinkingEffort,
  onStopGeneration,
  onRetryTurn,
  selectionQuote = null,
  onClearSelectionQuote,
  onQuoteSelection,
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
  onHighlightRuling,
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
  onForgetReceipt,
  onNotify,
}: {
  store: ReturnType<typeof useSilanStore>;
  activeView: ActiveAppView;
  isFreshHome: boolean;
  sessionKey: number;
  spaceResetNonce?: number;
  persona: Persona;
  activeSpaceId: string | null;
  effectiveSpaceId: string | null;
  activeSpace: SpaceItem | null;
  turns: ConversationTurn[];
  activeThreadId?: string | null;
  sessionThreads: SessionThreadSummary[];
  inFlight: { prompt: string; speaker: Persona; spaceId: string | null; startedAtMs: number } | null;
  loadingThread?: boolean;
  isBusy: boolean;
  steering?: PromptSteeringProps;
  flowerState: SilanMotionState;
  knowledgeJump: KnowledgeJump;
  rulingJump: { id: string; nonce: number } | null;
  commitJump: { id: string; nonce: number } | null;
  focusTrigger: number;
  dismissOverlaySignal: number;
  draftRestore?: { text: string; chips: AttachedChip[]; nonce: number } | null;
  onClearDraftRestore?: () => void;
  thinkingCapability?: ResolvedThinkingCapability | null;
  thinkingEffort?: ThinkingEffort;
  onChangeThinkingEffort?: (effort: ThinkingEffort | undefined) => void;
  onStopGeneration?: () => void;
  onRetryTurn?: (turnId: string) => void;
  selectionQuote?: string | null;
  onClearSelectionQuote?: () => void;
  onQuoteSelection?: (quote: string) => void;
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
  onHighlightRuling?: (rulingId: string | null) => void;
  onOpenAllSpaces: () => void;
  onOpenWorkbenchNote: (spaceId: string, noteId?: string) => void;
  onOpenWorkbenchFiles: (spaceId: string) => void;
  onOpenWorkbenchCitations: (turnId: string) => void;
  onOpenWorkbenchDefault: () => void;
  onOverlayChange: (open: boolean) => void;
  onSendPrompt: (
    text: string,
    chips?: AttachedChip[],
    opts?: { overridePersona?: Persona; restoreFocus?: boolean; thinkingEffort?: ThinkingEffort },
  ) => Promise<boolean> | boolean;
  onLaunchCompare: (docs: [CompareDocInput, CompareDocInput]) => void;
  onStartFreshWithPersona: (p: Persona, preferredSpaceId?: string | null) => void;
  onSaveTurnToNote: (turn: Extract<ConversationTurn, { role: "agent" }>) => Promise<boolean>;
  onRecordRuling: (chosen: string, flipCondition: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onRecordMemory: (quote: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onOpenSettings: () => void;
  onForgetReceipt?: (payload: SharedSpaceForgetReceiptPayload) => void;
  onNotify: (msg: string) => void;
}) {
  const handleSubmitPrompt = useCallback(
    ({ text, chips, thinkingEffort: effort }: { text: string; chips: AttachedChip[]; thinkingEffort?: ThinkingEffort }) =>
      onSendPrompt(text, chips, { restoreFocus: true, thinkingEffort: effort }),
    [onSendPrompt],
  );
  const handleResetPersona = useCallback(() => onSelectPersona(MAIN_BRAIN_PERSONA), [onSelectPersona]);
  const handleOpenHeroDocs = useCallback(() => {
    if (activeSpaceId) onOpenWorkbenchNote(activeSpaceId);
    else onOpenWorkbenchDefault();
  }, [activeSpaceId, onOpenWorkbenchDefault, onOpenWorkbenchNote]);
  const handleOpenHeroFiles = useCallback(() => {
    if (activeSpaceId) onOpenWorkbenchFiles(activeSpaceId);
  }, [activeSpaceId, onOpenWorkbenchFiles]);
  const handleOpenDockedDocs = useCallback(() => {
    if (effectiveSpaceId) onOpenWorkbenchNote(effectiveSpaceId);
    else onOpenWorkbenchDefault();
  }, [effectiveSpaceId, onOpenWorkbenchDefault, onOpenWorkbenchNote]);

  const spaceCommits = useMemo(
    () => (activeSpace ? store.commitments.filter((c) => c.spaceId === activeSpace.id) : EMPTY_COMMITS),
    [activeSpace, store.commitments],
  );
  const activeNotes = effectiveSpaceId ? (store.notesBySpace[effectiveSpaceId] ?? EMPTY_NOTES) : EMPTY_NOTES;
  const [snoozedEffectIds, setSnoozedEffectIds] = useState<Set<string>>(() => new Set());
  const handleSnoozeEffect = useCallback((effectId: string) => {
    setSnoozedEffectIds((cur) => new Set(cur).add(effectId));
  }, []);
  const pendingEffect = useMemo(
    () => pickVisibleTrayEffect(store.effects, effectiveSpaceId, snoozedEffectIds),
    [store.effects, effectiveSpaceId, snoozedEffectIds],
  );

  if (activeView === "now") {
    return (
      <TodayWorkspace
        spaces={store.spaces}
        notesBySpace={store.notesBySpace}
        commitments={store.commitments}
        conflicts={store.conflicts}
        effects={store.effects}
        delibsBySpace={store.delibsBySpace}
        daemonReady={store.daemonState === "ready"}
        commitJump={commitJump}
        onEnsureSpaceLoaded={store.ensureSpaceLoaded}
        onNoteSaved={store.upsertDaemonNote}
        onCreateSpace={onOpenAllSpaces}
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
        onOpenWorkbenchNote={onOpenWorkbenchNote}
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

  if (activeView === "playbooks") {
    return (
      <PlaybooksWorkspace
        daemonReady={store.daemonState === "ready"}
        spaces={store.activeSpaces}
        activeSpaceId={effectiveSpaceId}
        notesBySpace={store.notesBySpace}
        onSelectSpace={onOpenSpaceStudio}
        onEnsureSpaceLoaded={store.ensureSpaceLoaded}
        onNotify={onNotify}
      />
    );
  }

  if (activeView === "space" && activeSpace) {
    return (
      <SpaceWorkspace
        space={activeSpace}
        spaces={store.activeSpaces}
        notes={store.notesBySpace[activeSpace.id] ?? EMPTY_NOTES}
        commitments={spaceCommits}
        spaceBots={store.spaceBotsBySpace[activeSpace.id] ?? EMPTY_SPACE_BOTS}
        bots={store.bots}
        threads={sessionThreads}
        turns={turns}
        activeThreadId={activeThreadId}
        inFlight={inFlight}
        loadingThread={loadingThread}
        isBusy={isBusy}
        steering={steering}
        persona={persona}
        sessionKey={sessionKey}
        spaceResetNonce={spaceResetNonce}
        focusTrigger={focusTrigger}
        dismissOverlaySignal={dismissOverlaySignal}
        draftRestore={draftRestore}
        streamScrollRef={streamScrollRef}
        effects={store.effects}
        rulingJump={rulingJump}
        thinkingCapability={thinkingCapability}
        thinkingEffort={thinkingEffort}
        onChangeThinkingEffort={onChangeThinkingEffort}
        onStopGeneration={onStopGeneration}
        onRetryTurn={onRetryTurn}
        selectionQuote={selectionQuote}
        onClearSelectionQuote={onClearSelectionQuote}
        onQuoteSelection={onQuoteSelection}
        vaultKeys={store.vaultKeys}
        onRefreshVault={store.refreshFromDaemon}
        onClearDraftRestore={onClearDraftRestore}
        onSelectPersona={onSelectPersona}
        onSelectSpace={onSelectSpaceFromChin}
        onOpenSpaceStudio={onOpenSpaceStudio}
        onReturnToSpaceHome={onReturnToSpaceHome}
        onSelectThread={onSelectSessionThread}
        onSetWorkbenchOpen={onSetWorkbenchOpen}
        onSelectWorkbenchTab={onSelectFolderTab}
        onSelectWorkbenchTarget={onSelectWorkbenchTarget}
        onHighlightRuling={onHighlightRuling}
        onCreateNote={store.createSpaceNote}
        onUpdateNoteBlocks={store.updateNoteBlocks}
        onDeleteNote={store.deleteSpaceNote}
        onDecideEffect={store.decideEffect}
        onSubmitPrompt={handleSubmitPrompt}
        onSaveTurnToNote={onSaveTurnToNote}
        onRecordRuling={onRecordRuling}
        onRecordMemory={onRecordMemory}
        onOpenSettings={onOpenSettings}
        onForgetReceipt={onForgetReceipt}
        onNotify={onNotify}
      />
    );
  }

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
        thinkingCapability={thinkingCapability}
        thinkingEffort={thinkingEffort}
        onChangeThinkingEffort={onChangeThinkingEffort}
        onStopGeneration={onStopGeneration}
        vaultKeys={store.vaultKeys}
        onRefreshVault={store.refreshFromDaemon}
        heroOverlayOpen={heroOverlayOpen}
        onSelectPersona={onSelectPersona}
        onSelectSpace={onSelectSpaceFromChin}
        onOpenDocuments={handleOpenHeroDocs}
        onOpenFiles={handleOpenHeroFiles}
        onOpenAllSpaces={onOpenAllSpaces}
        onOpenWorkbench={onOpenWorkbenchDefault}
        onOverlayChange={onOverlayChange}
        onNotify={onNotify}
        onSubmitPrompt={handleSubmitPrompt}
      />
    );
  }

  return (
    <>
      <ConversationStream
        turns={turns}
        inFlight={inFlight}
        loadingThread={loadingThread}
        threadId={activeThreadId}
        scrollContainerRef={streamScrollRef}
        onSaveToNote={onSaveTurnToNote}
        onRecordRuling={onRecordRuling}
        onRecordMemory={onRecordMemory}
        onInspectCitations={onOpenWorkbenchCitations}
        onOpenSettings={onOpenSettings}
        onRetryTurn={onRetryTurn}
        onQuoteSelection={onQuoteSelection}
        onNotify={onNotify}
      />

      <div className="composer-dock bg-page">
        <div className="mx-auto w-full max-w-[680px] px-6" style={{ viewTransitionName: "composer" }}>
          <TuckedTray
            pendingEffect={pendingEffect}
            persona={persona}
            selectionQuote={selectionQuote}
            onClearSelectionQuote={onClearSelectionQuote}
            onDecideEffect={store.decideEffect}
            onSnoozeEffect={handleSnoozeEffect}
            onResetPersona={handleResetPersona}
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
            {...steering}
            focusTrigger={focusTrigger}
            dismissOverlaySignal={dismissOverlaySignal}
            draftRestore={draftRestore}
            onClearDraftRestore={onClearDraftRestore}
            thinkingCapability={thinkingCapability}
            thinkingEffort={thinkingEffort}
            onChangeThinkingEffort={onChangeThinkingEffort}
            onStopGeneration={onStopGeneration}
            vaultKeys={store.vaultKeys}
            onRefreshVault={store.refreshFromDaemon}
            onSelectPersona={onSelectPersona}
            onSelectSpace={onSelectSpaceFromChin}
            onOpenDocuments={handleOpenDockedDocs}
            onNotify={onNotify}
            onSubmit={handleSubmitPrompt}
          />
        </div>
      </div>
    </>
  );
}
