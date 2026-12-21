import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Group, Panel, Separator, usePanelRef } from "react-resizable-panels";
import { ArrowLeft } from "@/ui/icons";
import type { DaemonEffectSummary, DaemonSpaceBot } from "@/api/silanTypes";
import { ConversationStream } from "@/components/ConversationStream";
import { PromptBar } from "@/components/PromptBar";
import { pickVisibleTrayEffect, TuckedTray } from "@/components/TuckedTray";
import { SpaceHomeView, type FolderWorkbenchTab } from "@/features/space/SpaceHomeView";
import { SpaceNoteView } from "@/features/space/SpaceNoteView";
import { SharedSpaceWorkspaceChrome } from "@/features/shared/SharedSpaceWorkspaceChrome";
import type { SharedSpaceForgetReceipt } from "@/lib/v05Contracts";
import type { PromptSteeringProps } from "@/lib/v055Contracts";
import type { ResolvedThinkingCapability } from "@/lib/thinkingCatalog";
import type { ThinkingEffort } from "@/lib/v04Contracts";
import { useUiStore } from "@/stores/useUiStore";
import { OverlaySheet } from "@/ui/OverlaySheet";
import {
  MAIN_BRAIN_PERSONA,
  type ActionOutcome, type AttachedChip, type BotRecord, type ConversationTurn,
  type NoteBlock, type Persona, type SessionThreadSummary, type SpaceCommitment,
  type SpaceItem, type SpaceNote, type TurnSaveMeta, type VaultKeyRecord, type WorkbenchTarget,
} from "@/types/domain";

const EMPTY_SPACE_BOTS: DaemonSpaceBot[] = [];

/**
 * Single Unified Resizable Workbench Shell powered by `react-resizable-panels` v4 + `useUiStore.workbenchWidth`.
 * Shared across Home & Space views so `<FolderWorkbench>` mounts once with zero nested `<Group>`.
 */
export function WorkbenchSplitShell({
  isDesktop,
  workbenchOpen,
  onCloseWorkbench,
  mainContent,
  renderWorkbench,
}: {
  isDesktop: boolean;
  workbenchOpen: boolean;
  onCloseWorkbench: () => void;
  mainContent: ReactNode;
  renderWorkbench: (controls: { isWide: boolean; onToggleWide?: () => void }) => ReactNode;
}) {
  const workbenchWidth = useUiStore((s) => s.workbenchWidth);
  const setWorkbenchWidth = useUiStore((s) => s.setWorkbenchWidth);
  const wbPanelRef = usePanelRef();
  const isWide = workbenchWidth >= 480;

  const handleToggleWide = useCallback(() => {
    const nextWidth = isWide ? 372 : 560;
    setWorkbenchWidth(nextWidth);
    wbPanelRef.current?.resize(nextWidth);
  }, [isWide, setWorkbenchWidth, wbPanelRef]);

  const handleResetWidth = useCallback(() => {
    setWorkbenchWidth(372);
    wbPanelRef.current?.resize(372);
  }, [setWorkbenchWidth, wbPanelRef]);

  const workbenchNode = renderWorkbench({ isWide, onToggleWide: isDesktop ? handleToggleWide : undefined });

  return (
    <>
      <Group orientation="horizontal" className="min-h-0 flex-1 overflow-hidden">
        <Panel id="workspace-main" minSize="45%" className="flex min-h-0 min-w-0 flex-col">
          {mainContent}
        </Panel>
        {isDesktop && workbenchOpen && (
          <>
            <Separator
              aria-label="调整右侧工作面宽度"
              onDoubleClick={handleResetWidth}
              className="silan-resize-sep shrink-0"
            />
            <Panel
              id="workspace-workbench"
              panelRef={wbPanelRef}
              defaultSize={workbenchWidth}
              minSize={296}
              maxSize={560}
              groupResizeBehavior="preserve-pixel-size"
              onResize={(size) => {
                if (size.inPixels >= 296) setWorkbenchWidth(size.inPixels);
              }}
              className="flex min-h-0 min-w-0 flex-col py-2.5 pr-2.5 pl-0.5"
            >
              <div className="mat-sheet flex h-full min-h-0 flex-col overflow-hidden rounded-sheet">
                {workbenchNode}
              </div>
            </Panel>
          </>
        )}
      </Group>
      {!isDesktop && (
        <OverlaySheet open={workbenchOpen} side="right" label="右侧工作面" className="w-[356px] max-w-[90vw]" onClose={onCloseWorkbench}>
          <div className="mat-sheet h-full overflow-hidden rounded-sheet">{workbenchNode}</div>
        </OverlaySheet>
      )}
    </>
  );
}

export type SpaceWorkspaceProps = {
  space: SpaceItem;
  spaces: SpaceItem[];
  notes: SpaceNote[];
  commitments: SpaceCommitment[];
  spaceBots?: DaemonSpaceBot[];
  bots: BotRecord[];
  threads: SessionThreadSummary[];
  turns: ConversationTurn[];
  activeThreadId?: string | null;
  inFlight: { prompt: string; speaker: Persona; spaceId: string | null; startedAtMs: number } | null;
  loadingThread?: boolean;
  isBusy: boolean;
  steering?: PromptSteeringProps;
  persona: Persona;
  sessionKey: number;
  spaceResetNonce?: number;
  focusTrigger: number;
  dismissOverlaySignal?: number;
  draftRestore?: { text: string; chips: AttachedChip[]; nonce: number } | null;
  streamScrollRef: RefObject<HTMLDivElement | null>;
  effects: DaemonEffectSummary[];
  rulingJump?: { id: string; nonce: number } | null;
  thinkingCapability?: ResolvedThinkingCapability | null;
  thinkingEffort?: ThinkingEffort;
  onChangeThinkingEffort?: (effort: ThinkingEffort | undefined) => void;
  onStopGeneration?: () => void;
  onRetryTurn?: (turnId: string) => void;
  selectionQuote?: string | null;
  onClearSelectionQuote?: () => void;
  onQuoteSelection?: (quote: string) => void;
  vaultKeys?: VaultKeyRecord[];
  onRefreshVault?: () => Promise<boolean>;
  onClearDraftRestore?: () => void;
  onSelectPersona: (persona: Persona) => void;
  onSelectSpace: (spaceId: string | null) => void;
  onOpenSpaceStudio?: (spaceId: string) => void;
  onReturnToSpaceHome: () => void;
  onSelectThread: (thread: SessionThreadSummary) => void;
  onSetWorkbenchOpen: (open: boolean) => void;
  onSelectWorkbenchTab: (tab: FolderWorkbenchTab) => void;
  onSelectWorkbenchTarget: (target: WorkbenchTarget) => void;
  onHighlightRuling?: (rulingId: string | null) => void;
  onCreateNote: (spaceId: string) => Promise<ActionOutcome<SpaceNote>>;
  onUpdateNoteBlocks: (spaceId: string, noteId: string, blocks: NoteBlock[], expectedBaseRevision?: number) => Promise<ActionOutcome<{ revision: number }>>;
  onDeleteNote?: (spaceId: string, noteId: string) => Promise<ActionOutcome>;
  onDecideEffect?: (effectId: string, action: "authorize" | "cancel") => Promise<ActionOutcome>;
  onSubmitPrompt: (payload: { text: string; chips: AttachedChip[]; thinkingEffort?: ThinkingEffort }) => Promise<boolean> | boolean | void;
  onSaveTurnToNote: (turn: Extract<ConversationTurn, { role: "agent" }>) => Promise<boolean>;
  onRecordRuling: (chosen: string, flipCondition: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onRecordMemory: (quote: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onOpenSettings: () => void;
  onForgetReceipt?: (payload: { spaceName: string; receipt: SharedSpaceForgetReceipt }) => void;
  onNotify: (msg: string) => void;
};

let lastConsumedRulingNonce: number | null = null;

/**
 * Unified Space Workspace:
 * Space Home <-> Editorial Conversation <-> Full-Width Note.
 * Right workbench is mounted once at root via `WorkbenchSplitShell`.
 */
export function SpaceWorkspace(p: SpaceWorkspaceProps) {
  const [openNoteId, setOpenNoteId] = useState<string | null>(null);
  const [snoozedEffectIds, setSnoozedEffectIds] = useState<Set<string>>(() => new Set());
  const prevSpaceIdRef = useRef(p.space.id);
  const prevResetNonceRef = useRef(p.spaceResetNonce ?? 0);
  const prevThreadIdRef = useRef(p.activeThreadId ?? null);
  const handledRulingNonceRef = useRef<number | null>(lastConsumedRulingNonce);
  const spaceBots = p.spaceBots ?? EMPTY_SPACE_BOTS;

  useEffect(() => {
    if (prevSpaceIdRef.current === p.space.id) return;
    prevSpaceIdRef.current = p.space.id;
    setOpenNoteId(null);
    p.onHighlightRuling?.(null);
  }, [p.space.id, p.onHighlightRuling]);

  useEffect(() => {
    const nextNonce = p.spaceResetNonce ?? 0;
    if (prevResetNonceRef.current === nextNonce) return;
    prevResetNonceRef.current = nextNonce;
    setOpenNoteId(null);
  }, [p.spaceResetNonce]);

  useEffect(() => {
    const nextThread = p.activeThreadId ?? null;
    if (prevThreadIdRef.current === nextThread) return;
    prevThreadIdRef.current = nextThread;
    if (nextThread) setOpenNoteId(null);
  }, [p.activeThreadId]);

  useEffect(() => {
    if (!p.rulingJump || p.rulingJump.nonce <= 0) return;
    if (handledRulingNonceRef.current === p.rulingJump.nonce || lastConsumedRulingNonce === p.rulingJump.nonce) return;
    handledRulingNonceRef.current = p.rulingJump.nonce;
    lastConsumedRulingNonce = p.rulingJump.nonce;
    setOpenNoteId(null);
    p.onHighlightRuling?.(p.rulingJump.id);
    p.onSelectWorkbenchTab("commitments");
    p.onSetWorkbenchOpen(true);
  }, [p.rulingJump, p.onHighlightRuling, p.onSelectWorkbenchTab, p.onSetWorkbenchOpen]);

  const openNote = openNoteId ? p.notes.find((n) => n.id === openNoteId) ?? null : null;
  const inConversation = !openNote && (p.turns.length > 0 || Boolean(p.inFlight) || Boolean(p.loadingThread));
  const pendingEffect = useMemo(
    () => pickVisibleTrayEffect(p.effects, p.space.id, snoozedEffectIds),
    [p.effects, p.space.id, snoozedEffectIds],
  );
  const handleSnoozeEffect = useCallback((effectId: string) => {
    setSnoozedEffectIds((cur) => new Set(cur).add(effectId));
  }, []);
  const spaceThreads = useMemo(() => p.threads.filter((t) => t.spaceId === p.space.id), [p.threads, p.space.id]);

  const handleOpenTab = useCallback(
    (tab: FolderWorkbenchTab) => {
      p.onSelectWorkbenchTab(tab);
      if (tab === "files") p.onSelectWorkbenchTarget({ kind: "file", spaceId: p.space.id });
      else if (tab === "notes") p.onSelectWorkbenchTarget({ kind: "document-index", spaceId: p.space.id, subMode: "notes" });
      p.onSetWorkbenchOpen(true);
    },
    [p.onSelectWorkbenchTab, p.onSelectWorkbenchTarget, p.onSetWorkbenchOpen, p.space.id],
  );

  const handleCreateNote = useCallback(async () => {
    const res = await p.onCreateNote(p.space.id);
    if (!res.ok || !res.data) { p.onNotify(res.message); return; }
    setOpenNoteId(res.data.id);
  }, [p.onCreateNote, p.onNotify, p.space.id]);

  const handleInspectCitations = useCallback(
    (turnId: string) => {
      p.onSelectWorkbenchTarget({ kind: "context", turnId });
      p.onSelectWorkbenchTab("context");
      p.onSetWorkbenchOpen(true);
    },
    [p.onSelectWorkbenchTarget, p.onSelectWorkbenchTab, p.onSetWorkbenchOpen],
  );

  const handleResetPersona = useCallback(() => p.onSelectPersona(MAIN_BRAIN_PERSONA), [p.onSelectPersona]);
  const handleOpenNotesTab = useCallback(() => handleOpenTab("notes"), [handleOpenTab]);
  const handleCloseNote = useCallback(() => setOpenNoteId(null), []);
  const handleOpenNoteInWorkbench = useCallback(
    (noteId: string) => {
      p.onSelectWorkbenchTarget({ kind: "note", spaceId: p.space.id, noteId });
      p.onSelectWorkbenchTab("notes");
      p.onSetWorkbenchOpen(true);
    },
    [p.onSelectWorkbenchTarget, p.onSelectWorkbenchTab, p.onSetWorkbenchOpen, p.space.id],
  );
  const handleTriggerCreateNote = useCallback(() => { void handleCreateNote(); }, [handleCreateNote]);

  const isSharedSpace = p.space.spaceKind === "shared";
  const sharedChrome = isSharedSpace ? (
    <SharedSpaceWorkspaceChrome
      space={p.space}
      spaces={p.spaces}
      onSelectSpace={(id) => (id && p.onOpenSpaceStudio ? p.onOpenSpaceStudio(id) : p.onSelectSpace(id))}
      onForgetReceipt={p.onForgetReceipt}
      onNotify={p.onNotify}
    />
  ) : null;

  if (openNote) {
    return (
      <SpaceNoteView
        key={openNote.id}
        spaceName={p.space.name}
        spaceKind={p.space.spaceKind}
        note={openNote}
        onSaveBlocks={(blocks, rev) => p.onUpdateNoteBlocks(p.space.id, openNote.id, blocks, rev)}
        onDeleteNote={p.onDeleteNote ? () => p.onDeleteNote!(p.space.id, openNote.id) : undefined}
        onBack={handleCloseNote}
        onNotify={p.onNotify}
      />
    );
  }

  if (inConversation) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-page">
        {sharedChrome}
        <div className="flex h-10 shrink-0 items-center border-b border-line-soft px-4 md:px-6">
          <button type="button" onClick={p.onReturnToSpaceHome} className="inline-flex h-7 items-center gap-1.5 rounded-control px-2 text-ui text-ink-3 transition-colors hover:bg-hover hover:text-ink">
            <ArrowLeft size={13.5} />
            <span>返回 {p.space.name}</span>
          </button>
        </div>
        <ConversationStream
          turns={p.turns}
          inFlight={p.inFlight}
          loadingThread={p.loadingThread}
          threadId={p.activeThreadId}
          scrollContainerRef={p.streamScrollRef}
          onSaveToNote={p.onSaveTurnToNote}
          onRecordRuling={p.onRecordRuling}
          onRecordMemory={p.onRecordMemory}
          onInspectCitations={handleInspectCitations}
          onOpenSettings={p.onOpenSettings}
          onRetryTurn={p.onRetryTurn}
          onQuoteSelection={p.onQuoteSelection}
          onNotify={p.onNotify}
        />
        <div className="composer-dock bg-page">
          <div className="mx-auto w-full max-w-[680px] px-6" style={{ viewTransitionName: "composer" }}>
            <TuckedTray
              pendingEffect={pendingEffect}
              persona={p.persona}
              selectionQuote={p.selectionQuote}
              onClearSelectionQuote={p.onClearSelectionQuote}
              onDecideEffect={p.onDecideEffect}
              onSnoozeEffect={handleSnoozeEffect}
              onResetPersona={handleResetPersona}
              onNotify={p.onNotify}
            />
            <PromptBar
              key={p.sessionKey}
              mode="docked"
              persona={p.persona}
              spaces={p.spaces}
              activeSpaceId={p.space.id}
              activeSpaceNotes={p.notes}
              bots={p.bots}
              busy={p.isBusy}
              {...p.steering}
              focusTrigger={p.focusTrigger}
              dismissOverlaySignal={p.dismissOverlaySignal}
              draftRestore={p.draftRestore}
              onClearDraftRestore={p.onClearDraftRestore}
              thinkingCapability={p.thinkingCapability}
              thinkingEffort={p.thinkingEffort}
              onChangeThinkingEffort={p.onChangeThinkingEffort}
              onStopGeneration={p.onStopGeneration}
              vaultKeys={p.vaultKeys}
              onRefreshVault={p.onRefreshVault}
              onSelectPersona={p.onSelectPersona}
              onSelectSpace={p.onSelectSpace}
              onOpenDocuments={handleOpenNotesTab}
              onNotify={p.onNotify}
              onSubmit={p.onSubmitPrompt}
            />
          </div>
        </div>
      </div>
    );
  }

  const homeView = (
    <SpaceHomeView
      key={p.space.id}
      sessionKey={p.sessionKey}
      space={p.space}
      spaces={p.spaces}
      notes={p.notes}
      threads={spaceThreads}
      commitments={p.commitments}
      spaceBots={spaceBots}
      bots={p.bots}
      pendingEffect={pendingEffect}
      persona={p.persona}
      busy={p.isBusy}
      focusTrigger={p.focusTrigger}
      dismissOverlaySignal={p.dismissOverlaySignal}
      draftRestore={p.draftRestore}
      onClearDraftRestore={p.onClearDraftRestore}
      thinkingCapability={p.thinkingCapability}
      thinkingEffort={p.thinkingEffort}
      onChangeThinkingEffort={p.onChangeThinkingEffort}
      onStopGeneration={p.onStopGeneration}
      selectionQuote={p.selectionQuote}
      onClearSelectionQuote={p.onClearSelectionQuote}
      vaultKeys={p.vaultKeys}
      onRefreshVault={p.onRefreshVault}
      onSelectPersona={p.onSelectPersona}
      onSelectSpace={p.onSelectSpace}
      onOpenWorkbenchTab={handleOpenTab}
      onOpenNoteFullWidth={setOpenNoteId}
      onOpenNoteInWorkbench={handleOpenNoteInWorkbench}
      onCreateNote={handleTriggerCreateNote}
      onSelectThread={p.onSelectThread}
      onDecideEffect={p.onDecideEffect}
      onSnoozeEffect={handleSnoozeEffect}
      onSubmitPrompt={p.onSubmitPrompt}
      onNotify={p.onNotify}
    />
  );

  if (sharedChrome) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-page">
        {sharedChrome}
        {homeView}
      </div>
    );
  }

  return homeView;
}
