import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Group, Panel, Separator, usePanelRef } from "react-resizable-panels";
import { ArrowLeft } from "@/ui/icons";
import type {
  DaemonEffectSummary, DaemonSpaceBot, DaemonWorkstream, ProviderProbeOverview, SpendSummaryResponse,
} from "@/api/silanTypes";
import { ConversationStream } from "@/components/ConversationStream";
import { PromptBar } from "@/components/PromptBar";
import { TuckedTray } from "@/components/TuckedTray";
import { FolderWorkbench } from "@/features/space/FolderWorkbench";
import { SpaceHomeView, type FolderWorkbenchTab } from "@/features/space/SpaceHomeView";
import { SpaceNoteView } from "@/features/space/SpaceNoteView";
import type { DaemonSectionErrors } from "@/hooks/daemonHydrate";
import { OverlaySheet } from "@/ui/OverlaySheet";
import {
  MAIN_BRAIN_PERSONA,
  type ActionOutcome, type AttachedChip, type BotRecord, type ConversationTurn,
  type NoteBlock, type Persona, type SessionThreadSummary, type SpaceCommitment,
  type SpaceDeliberation, type SpaceItem, type SpaceNote, type TurnSaveMeta,
  type WhiteBoxMemory, type WorkbenchTarget,
} from "@/types/domain";

export type SpaceWorkspaceProps = {
  space: SpaceItem;
  spaces: SpaceItem[];
  notes: SpaceNote[];
  deliberations: SpaceDeliberation[];
  commitments: SpaceCommitment[];
  spaceBots?: DaemonSpaceBot[];
  workstreams?: DaemonWorkstream[];
  bots: BotRecord[];
  threads: SessionThreadSummary[];
  turns: ConversationTurn[];
  activeThreadId?: string | null;
  inFlight: { prompt: string; speaker: Persona; spaceId: string | null; startedAtMs: number } | null;
  isBusy: boolean;
  persona: Persona;
  sessionKey: number;
  focusTrigger: number;
  dismissOverlaySignal?: number;
  draftRestore?: { text: string; chips: AttachedChip[]; nonce: number } | null;
  streamScrollRef: RefObject<HTMLDivElement | null>;
  isDesktop: boolean;
  topbarEl?: ReactNode;
  workbenchOpen: boolean;
  workbenchTab: FolderWorkbenchTab;
  workbenchTarget: WorkbenchTarget;
  effects: DaemonEffectSummary[];
  memories: WhiteBoxMemory[];
  spendSummary: SpendSummaryResponse | null;
  providerOverview: ProviderProbeOverview | null;
  sectionErrors: DaemonSectionErrors;
  rulingJump?: { id: string; nonce: number } | null;
  onClearDraftRestore?: () => void;
  onSelectPersona: (persona: Persona) => void;
  onSelectSpace: (spaceId: string | null) => void;
  onReturnToSpaceHome: () => void;
  onSelectThread: (thread: SessionThreadSummary) => void;
  onSetWorkbenchOpen: (open: boolean) => void;
  onSelectWorkbenchTab: (tab: FolderWorkbenchTab) => void;
  onSelectWorkbenchTarget: (target: WorkbenchTarget) => void;
  onCreateNote: (spaceId: string) => Promise<ActionOutcome<SpaceNote>>;
  onUpdateNoteBlocks: (spaceId: string, noteId: string, blocks: NoteBlock[], expectedBaseRevision?: number) => Promise<ActionOutcome<{ revision: number }>>;
  onDeleteNote?: (spaceId: string, noteId: string) => Promise<ActionOutcome>;
  onUpdateMountedFolders: (spaceId: string, folders: string[]) => Promise<ActionOutcome>;
  onToggleCommitment: (id: string) => Promise<ActionOutcome>;
  onDecideEffect?: (effectId: string, action: "authorize" | "cancel") => Promise<ActionOutcome>;
  onSubmitPrompt: (payload: { text: string; chips: AttachedChip[] }) => Promise<boolean> | boolean | void;
  onSaveTurnToNote: (turn: Extract<ConversationTurn, { role: "agent" }>) => Promise<boolean>;
  onRecordRuling: (chosen: string, flipCondition: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onRecordMemory: (quote: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onOpenSettings: () => void;
  onNotify: (msg: string) => void;
};

let lastConsumedRulingNonce: number | null = null;

/**
 * Unified Space Workspace v3:
 * Space Home <-> Editorial Conversation <-> Full-Width Note inside `react-resizable-panels` v4.
 */
export function SpaceWorkspace(p: SpaceWorkspaceProps) {
  const [openNoteId, setOpenNoteId] = useState<string | null>(null);
  const [highlightedRulingId, setHighlightedRulingId] = useState<string | null>(null);
  const [wbWide, setWbWide] = useState(false);
  const prevSpaceIdRef = useRef(p.space.id);
  const handledRulingNonceRef = useRef<number | null>(lastConsumedRulingNonce);
  const wbPanelRef = usePanelRef();
  const handleToggleWbWide = useCallback(() => {
    setWbWide((prev) => {
      const next = !prev;
      wbPanelRef.current?.resize(next ? 560 : 380);
      return next;
    });
  }, [wbPanelRef]);
  const spaceBots = p.spaceBots ?? [];
  const workstreams = p.workstreams ?? [];

  useEffect(() => {
    if (prevSpaceIdRef.current === p.space.id) return;
    prevSpaceIdRef.current = p.space.id;
    setOpenNoteId(null);
    setHighlightedRulingId(null);
  }, [p.space.id]);
  useEffect(() => {
    if (!p.rulingJump || p.rulingJump.nonce <= 0) return;
    if (handledRulingNonceRef.current === p.rulingJump.nonce || lastConsumedRulingNonce === p.rulingJump.nonce) return;
    handledRulingNonceRef.current = p.rulingJump.nonce;
    lastConsumedRulingNonce = p.rulingJump.nonce;
    setOpenNoteId(null);
    setHighlightedRulingId(p.rulingJump.id);
    p.onSelectWorkbenchTab("commitments");
    p.onSetWorkbenchOpen(true);
  }, [p.rulingJump, p.onSelectWorkbenchTab, p.onSetWorkbenchOpen]);

  const openNote = openNoteId ? p.notes.find((n) => n.id === openNoteId) ?? null : null;
  const inConversation = !openNote && (p.turns.length > 0 || Boolean(p.inFlight));
  const pendingEffect = useMemo(
    () => p.effects.find((e) => (e.state === "Proposed" || e.state === "Prepared") && (!e.spaceId || e.spaceId === p.space.id)) ?? null,
    [p.effects, p.space.id],
  );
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

  const mainStage = openNote ? (
    <SpaceNoteView
      key={openNote.id}
      spaceName={p.space.name}
      note={openNote}
      onSaveBlocks={(blocks, rev) => p.onUpdateNoteBlocks(p.space.id, openNote.id, blocks, rev)}
      onDeleteNote={p.onDeleteNote ? () => p.onDeleteNote!(p.space.id, openNote.id) : undefined}
      onBack={() => setOpenNoteId(null)}
      onNotify={p.onNotify}
    />
  ) : inConversation ? (
    <div className="flex min-h-0 flex-1 flex-col bg-page">
      <div className="flex h-10 shrink-0 items-center border-b border-line-soft px-4 md:px-6">
        <button type="button" onClick={p.onReturnToSpaceHome} className="inline-flex h-7 items-center gap-1.5 rounded-control px-2 text-ui text-ink-3 transition-colors hover:bg-hover hover:text-ink">
          <ArrowLeft size={13.5} />
          <span>返回 {p.space.name}</span>
        </button>
      </div>
      <ConversationStream
        turns={p.turns}
        inFlight={p.inFlight}
        threadId={p.activeThreadId}
        scrollContainerRef={p.streamScrollRef}
        onSaveToNote={p.onSaveTurnToNote}
        onRecordRuling={p.onRecordRuling}
        onRecordMemory={p.onRecordMemory}
        onInspectCitations={(turnId) => {
          p.onSelectWorkbenchTarget({ kind: "context", turnId });
          p.onSelectWorkbenchTab("context");
          p.onSetWorkbenchOpen(true);
        }}
        onOpenSettings={p.onOpenSettings}
        onNotify={p.onNotify}
      />
      <div className="composer-dock bg-page">
        <div className="mx-auto w-full max-w-[680px] px-4 md:px-6" style={{ viewTransitionName: "composer" }}>
          <TuckedTray pendingEffect={pendingEffect} persona={p.persona} onDecideEffect={p.onDecideEffect} onResetPersona={() => p.onSelectPersona(MAIN_BRAIN_PERSONA)} onNotify={p.onNotify} />
          <PromptBar
            key={p.sessionKey}
            mode="docked"
            persona={p.persona}
            spaces={p.spaces}
            activeSpaceId={p.space.id}
            activeSpaceNotes={p.notes}
            bots={p.bots}
            busy={p.isBusy}
            focusTrigger={p.focusTrigger}
            dismissOverlaySignal={p.dismissOverlaySignal}
            draftRestore={p.draftRestore}
            onClearDraftRestore={p.onClearDraftRestore}
            onSelectPersona={p.onSelectPersona}
            onSelectSpace={p.onSelectSpace}
            onOpenDocuments={() => handleOpenTab("notes")}
            onNotify={p.onNotify}
            onSubmit={p.onSubmitPrompt}
          />
        </div>
      </div>
    </div>
  ) : (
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
      onSelectPersona={p.onSelectPersona}
      onSelectSpace={p.onSelectSpace}
      onOpenWorkbenchTab={handleOpenTab}
      onOpenNoteFullWidth={setOpenNoteId}
      onOpenNoteInWorkbench={(noteId) => {
        p.onSelectWorkbenchTarget({ kind: "note", spaceId: p.space.id, noteId });
        p.onSelectWorkbenchTab("notes");
        p.onSetWorkbenchOpen(true);
      }}
      onCreateNote={() => void handleCreateNote()}
      onSelectThread={p.onSelectThread}
      onDecideEffect={p.onDecideEffect}
      onSubmitPrompt={p.onSubmitPrompt}
      onNotify={p.onNotify}
    />
  );

  const workbenchNode = (
    <FolderWorkbench
      open={p.workbenchOpen}
      activeTab={p.workbenchTab}
      target={p.workbenchTarget}
      documentSpace={p.space}
      contextSpace={p.space}
      notes={p.notes}
      commitments={p.commitments}
      deliberations={p.deliberations}
      spaceBots={spaceBots}
      workstreams={workstreams}
      persona={p.persona}
      bots={p.bots}
      inFlight={p.inFlight}
      turns={p.turns}
      memories={p.memories}
      effects={p.effects}
      spendSummary={p.spendSummary}
      providerOverview={p.providerOverview}
      sectionErrors={p.sectionErrors}
      highlightedRulingId={highlightedRulingId}
      onSelectTab={handleOpenTab}
      onSelectTarget={p.onSelectWorkbenchTarget}
      onCreateNote={p.onCreateNote}
      onUpdateNoteBlocks={p.onUpdateNoteBlocks}
      onDeleteNote={p.onDeleteNote}
      onUpdateMountedFolders={p.onUpdateMountedFolders}
      onToggleCommitment={p.onToggleCommitment}
      onDecideEffect={p.onDecideEffect}
      onOpenSettings={p.onOpenSettings}
      isWide={wbWide}
      onToggleWide={p.isDesktop ? handleToggleWbWide : undefined}
      onClose={() => p.onSetWorkbenchOpen(false)}
      onNotify={p.onNotify}
    />
  );

  return (
    <>
      <Group orientation="horizontal" className="min-h-0 flex-1 overflow-hidden">
        <Panel id="space-main" minSize="45%" className="flex min-h-0 min-w-0 flex-col">
          {p.topbarEl}
          {mainStage}
        </Panel>
        {p.isDesktop && p.workbenchOpen && (
          <>
            <Separator
              aria-label="调整右侧工作面宽度"
              onDoubleClick={() => { setWbWide(false); wbPanelRef.current?.resize(380); }}
              className="silan-resize-sep shrink-0"
            />
            <Panel
              id="space-workbench"
              panelRef={wbPanelRef}
              defaultSize={380}
              minSize={304}
              maxSize={620}
              groupResizeBehavior="preserve-pixel-size"
              className="flex min-h-0 min-w-0 flex-col py-2.5 pr-2.5 pl-0.5"
            >
              <div className="mat-sheet flex h-full min-h-0 flex-col overflow-hidden rounded-sheet">{workbenchNode}</div>
            </Panel>
          </>
        )}
      </Group>
      {!p.isDesktop && (
        <OverlaySheet open={p.workbenchOpen} side="right" label="右侧工作面" className="w-[356px] max-w-[90vw]" onClose={() => p.onSetWorkbenchOpen(false)}>
          <div className="mat-sheet h-full overflow-hidden rounded-sheet">{workbenchNode}</div>
        </OverlaySheet>
      )}
    </>
  );
}
