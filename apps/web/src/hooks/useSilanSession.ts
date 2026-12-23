import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast as sonnerToast } from "sonner";
import { dispatchS2SteerForPrompt } from "@/api/s2SteerApi";
import type { KnowledgeJump } from "@/features/knowledge/KnowledgeWorkspace";
import type { FolderWorkbenchTab } from "@/features/space/SpaceHomeView";
import {
  extractTurnNoteDraft,
  readInitialQuery,
  resolveChatMemoryTarget,
  scrubSettingsViewFromUrl,
  scrubStaleSpaceFromUrl,
} from "@/hooks/storeDefaults";
import { buildDetachedInFlightProjection } from "@/hooks/detachedRunSync";
import { useSilanStore } from "@/hooks/useSilanStore";
import { useThreadStream } from "@/hooks/useThreadStream";
import { useWorkbenchState } from "@/hooks/useWorkbenchState";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { resolveModelThinkingCapability, useModelThinkingCapsStore } from "@/lib/thinkingCatalog";
import type { ThinkingEffort } from "@/lib/v04Contracts";
import type { PromptSteeringProps } from "@/lib/v055Contracts";
import { useStreamStore } from "@/stores/useStreamStore";
import { useUiStore } from "@/stores/useUiStore";
import {
  MAIN_BRAIN_PERSONA,
  type ActiveAppView,
  type ConversationTurn,
  type Persona,
  type TurnSaveMeta,
} from "@/types/domain";
import type { SilanMotionState } from "@/ui/SilanLogo";

export type CommandJumpTarget =
  | { kind: "doc"; docId: string; spaceId: string; nonce: number }
  | { kind: "memory"; memoryId: string; nonce: number }
  | { kind: "ruling"; spaceId: string; rulingId: string; nonce: number }
  | { kind: "commitment"; commitmentId: string; nonce: number };

export function useSilanSession() {
  const initial = useMemo(readInitialQuery, []);
  const [activeSpaceId, setActiveSpaceId] = useState<string | null>(initial.spaceId);
  const [threadSpaceId, setThreadSpaceId] = useState<string | null>(initial.spaceId);
  const [activeView, setActiveView] = useState<ActiveAppView>(initial.view);
  const [commandOpen, setCommandOpen] = useState(initial.cmdk);
  const [settingsModalOpen, setSettingsModalOpen] = useState(initial.settingsOpen);
  const [folderTab, setFolderTab] = useState<FolderWorkbenchTab>("notes");
  const [persona, setPersonaState] = useState<Persona>(MAIN_BRAIN_PERSONA);
  const uiWorkbenchOpen = useUiStore((s) => s.workbenchOpen);
  const setUiWorkbenchOpen = useUiStore((s) => s.setWorkbenchOpen);

  const onStaleSpaceCleared = useCallback(() => {
    setActiveSpaceId(null);
    setThreadSpaceId(null);
    scrubStaleSpaceFromUrl();
  }, []);

  const store = useSilanStore({
    activeSpaceId,
    activeView,
    commandOpen,
    uiWorkbenchOpen,
    activeBotId: persona.isRole ? (persona.botId ?? persona.id) : null,
    loadMemories: activeView === "knowledge" || activeView === "now" || commandOpen || uiWorkbenchOpen || settingsModalOpen,
    loadSettingsSlices: settingsModalOpen,
    onStaleSpaceCleared,
  });

  const [desktopCollapsed, setDesktopCollapsed] = useState(false);
  const [navSheetOpen, setNavSheetOpen] = useState(false);
  const [knowledgeJump, setKnowledgeJump] = useState<KnowledgeJump>(null);
  const [rulingJump, setRulingJump] = useState<{ id: string; nonce: number } | null>(null);
  const [commitJump, setCommitJump] = useState<{ id: string; nonce: number } | null>(null);
  const [sessionKey, setSessionKey] = useState(1);
  const [spaceResetNonce, setSpaceResetNonce] = useState(0);
  const [allSpacesOpen, setAllSpacesOpen] = useState(false);
  const [heroOverlayOpen, setHeroOverlayOpen] = useState(false);
  const [focusTrigger, setFocusTrigger] = useState(0);
  const [dismissOverlaySignal, setDismissOverlaySignal] = useState(0);
  const [thinkingEffort, setThinkingEffort] = useState<ThinkingEffort | undefined>(undefined);
  const [selectionQuote, setSelectionQuote] = useState<string | null>(null);
  const localThinkingCaps = useModelThinkingCapsStore((st) => st.overrides);

  const setToast = useCallback((msg: string | null) => { if (msg) sonnerToast(msg); }, []);
  const bumpSessionKey = useCallback(() => setSessionKey((k) => k + 1), []);
  const bumpFocusTrigger = useCallback(() => setFocusTrigger((n) => n + 1), []);
  const bumpSpaceResetNonce = useCallback(() => setSpaceResetNonce((n) => n + 1), []);
  const dismissHeroOverlays = useCallback(() => setDismissOverlaySignal((n) => n + 1), []);

  const initialSpaceAppliedRef = useRef(false);
  const prevActiveSpaceIdsRef = useRef<Set<string>>(new Set());
  const startFreshSessionRef = useRef<
    (opts?: { nextPersona?: Persona; nextSpaceId?: string | null; preserveSpace?: boolean }) => void
  >(() => {});

  const ts = useThreadStream({
    store,
    activeView,
    activeSpaceId,
    threadSpaceId,
    persona,
    setActiveView,
    setActiveSpaceId,
    setThreadSpaceId,
    setPersonaState,
    setNavSheetOpen,
    setHeroOverlayOpen,
    bumpSessionKey,
    bumpFocusTrigger,
    bumpSpaceResetNonce,
    setToast,
    startFreshSessionRef,
  });

  const effectiveInFlight = useMemo(() => ts.inFlight ?? buildDetachedInFlightProjection(ts.activeDetachedRun, persona), [ts.inFlight, ts.activeDetachedRun, persona]);
  const isFreshHome = activeView === "home" && ts.turns.length === 0 && !effectiveInFlight && !ts.loadingThread;
  const effectiveSpaceId = isFreshHome ? activeSpaceId : threadSpaceId;
  const activeSpace = useMemo(() => store.spaces.find((s) => s.id === effectiveSpaceId) ?? null, [store.spaces, effectiveSpaceId]);
  const isBusy = effectiveInFlight !== null;
  const activeStreamOrDetachedKey = ts.activeStreamKey ?? ts.detachedStreamKey;
  const liveRunId = useStreamStore((st) => (activeStreamOrDetachedKey ? (st.buffers[activeStreamOrDetachedKey]?.runId ?? null) : null));
  const activeRunId = liveRunId ?? ts.activeDetachedRun?.runId ?? null;
  const [steeringBusy, setSteeringBusy] = useState(false);
  const onSteerRun = useCallback<NonNullable<PromptSteeringProps["onSteerRun"]>>(
    async (message, mode) => {
      const fl = effectiveInFlight;
      const botId = fl?.speaker.isRole ? (fl.speaker.botId ?? fl.speaker.id) : null;
      const target = fl?.spaceId ? ({ kind: "space", id: fl.spaceId } as const) : botId ? ({ kind: "bot", id: botId } as const) : null;
      setSteeringBusy(true);
      try {
        return await dispatchS2SteerForPrompt(target, activeRunId, message, mode);
      } finally { setSteeringBusy(false); }
    },
    [activeRunId, effectiveInFlight],
  );
  const steering = useMemo<PromptSteeringProps>(() => ({ activeRunId, steeringBusy, onSteerRun }), [activeRunId, steeringBusy, onSteerRun]);
  const thinkingCapability = useMemo(
    () => resolveModelThinkingCapability({ modelSettings: store.modelSettings, providerOverview: store.providerOverview, localOverrides: localThinkingCaps }),
    [localThinkingCaps, store.modelSettings, store.providerOverview],
  );
  const retryTurnWithEffort = useCallback(
    (agentTurnId: string) => ts.retryTurn(agentTurnId, thinkingCapability.supportsThinking ? thinkingEffort : undefined),
    [thinkingCapability.supportsThinking, thinkingEffort, ts.retryTurn],
  );
  const clearSelectionQuote = useCallback(() => setSelectionQuote(null), []);
  const handleQuoteSelection = useCallback((quote: string) => {
    const clean = quote.trim();
    if (!clean) return;
    setSelectionQuote(clean);
    bumpFocusTrigger();
  }, [bumpFocusTrigger]);
  const sendPromptWithQuote = useCallback(
    (rawText: string, chips: Parameters<typeof ts.sendPrompt>[1] = [], opts?: Parameters<typeof ts.sendPrompt>[2]) => {
      const q = selectionQuote?.trim();
      const merged = q ? `> ${q.replace(/\n+/g, "\n> ")}\n\n${rawText}` : rawText;
      if (q) setSelectionQuote(null);
      return ts.sendPrompt(merged, chips, opts);
    },
    [selectionQuote, ts.sendPrompt],
  );

  const wb = useWorkbenchState({
    effectiveSpaceId,
    allSpaces: store.spaces,
    activeSpaces: store.activeSpaces,
    notesBySpace: store.notesBySpace,
    turns: ts.turns,
    hasActiveInFlight: effectiveInFlight !== null,
    pendingEffectsCount: store.pendingEffectsCount,
    onBeforeOpen: dismissHeroOverlays,
  });

  useEffect(() => { setUiWorkbenchOpen(wb.workbenchOpen); }, [wb.workbenchOpen, setUiWorkbenchOpen]);
  useEffect(() => { if (!settingsModalOpen) scrubSettingsViewFromUrl(); }, [settingsModalOpen]);

  const flowerMotionState: SilanMotionState = effectiveInFlight ? "thinking" : ts.justDonePulse ? "done" : "idle";

  useEffect(() => {
    if (store.daemonState !== "unauthenticated") return;
    ts.resetThreadState({ clearLocalThreads: true });
    initialSpaceAppliedRef.current = false;
    prevActiveSpaceIdsRef.current = new Set();
    setActiveSpaceId(null); setThreadSpaceId(null); setPersonaState(MAIN_BRAIN_PERSONA); setActiveView("home");
    setNavSheetOpen(false); setCommandOpen(false); setSettingsModalOpen(false); setAllSpacesOpen(false); setHeroOverlayOpen(false);
    setKnowledgeJump(null); setRulingJump(null); setCommitJump(null);
    wb.setWorkbenchTarget({ kind: "context" }); wb.setWorkbenchOpen(false);
    bumpSessionKey();
  }, [bumpSessionKey, store.daemonState, ts.resetThreadState, wb.setWorkbenchOpen, wb.setWorkbenchTarget]);

  useEffect(() => {
    if (store.daemonState !== "ready") return;
    const activeIdSet = new Set(store.activeSpaces.map((s) => s.id));
    const allIdSet = new Set(store.spaces.map((s) => s.id));
    if (!initialSpaceAppliedRef.current) {
      initialSpaceAppliedRef.current = true;
      prevActiveSpaceIdsRef.current = activeIdSet;
      if (activeSpaceId && activeIdSet.has(activeSpaceId)) return;
      const firstActive = store.activeSpaces[0]?.id ?? null;
      setActiveSpaceId(firstActive); setThreadSpaceId(firstActive);
      return;
    }
    const prevActive = prevActiveSpaceIdsRef.current;
    prevActiveSpaceIdsRef.current = activeIdSet;
    const shouldEvict = (id: string | null) =>
      Boolean(id && (!allIdSet.has(id) || (prevActive.has(id) && !activeIdSet.has(id))));
    if (shouldEvict(activeSpaceId) || shouldEvict(threadSpaceId)) {
      ts.resetThreadState();
      const nextSpace = store.activeSpaces[0]?.id ?? null;
      setActiveSpaceId(nextSpace); setThreadSpaceId(nextSpace);
      setPersonaState(MAIN_BRAIN_PERSONA);
      bumpSessionKey();
      if (activeView === "space") setActiveView("home");
    }
  }, [activeSpaceId, threadSpaceId, activeView, bumpSessionKey, store.spaces, store.activeSpaces, store.daemonState, ts.resetThreadState]);

  useEffect(() => {
    if (
      persona.isRole &&
      store.bots.some((b) => (b.id === persona.id || b.id === persona.botId) && b.lifecycleState === "archived")
    ) {
      setPersonaState(MAIN_BRAIN_PERSONA);
    }
  }, [persona, store.bots]);

  useEffect(() => {
    const t = wb.workbenchTarget;
    if (t.kind === "file" || (t.kind === "document-index" && t.subMode === "files")) setFolderTab("files");
    else if (t.kind === "note" || t.kind === "document-index") setFolderTab("notes");
    else if (t.kind === "execution") setFolderTab("execution");
    else if (t.kind === "context") setFolderTab("context");
  }, [wb.workbenchTarget]);

  const setPersona = useCallback(
    (next: Persona) => {
      if (!store.isPersonaAllowedInSpace(next.id, effectiveSpaceId)) {
        setToast(`「${next.name}」当前未挂载到此空间，请在协作者页面开启空间参与`);
        return;
      }
      setPersonaState(next);
    },
    [effectiveSpaceId, setToast, store.isPersonaAllowedInSpace],
  );

  const startFreshSession = useCallback(
    (opts?: { nextPersona?: Persona; nextSpaceId?: string | null; preserveSpace?: boolean }) => {
      const targetSpace =
        !opts?.preserveSpace && opts && "nextSpaceId" in opts ? (opts.nextSpaceId ?? null) : activeSpaceId;
      const candidatePersona = opts?.nextPersona ?? MAIN_BRAIN_PERSONA;
      const resolvedSpace = store.isPersonaAllowedInSpace(candidatePersona.id, targetSpace) ? targetSpace : null;
      ts.resetThreadState();
      setActiveView("home"); setNavSheetOpen(false); setHeroOverlayOpen(false);
      setPersonaState(candidatePersona); setActiveSpaceId(resolvedSpace); setThreadSpaceId(resolvedSpace);
      bumpSessionKey();
    },
    [activeSpaceId, bumpSessionKey, store.isPersonaAllowedInSpace, ts.resetThreadState],
  );
  startFreshSessionRef.current = startFreshSession;

  const navigateView = useCallback((view: ActiveAppView) => {
    if (view === "settings") { setNavSheetOpen(false); setSettingsModalOpen(true); return; }
    ts.resetThreadState({ keepTurns: true });
    setNavSheetOpen(false); setHeroOverlayOpen(false); setActiveView(view);
  }, [ts.resetThreadState]);

  const returnToSpaceHome = useCallback(() => {
    ts.resetThreadState();
    bumpSessionKey();
    bumpSpaceResetNonce();
  }, [bumpSessionKey, bumpSpaceResetNonce, ts.resetThreadState]);

  const handleOpenSpaceStudio = useCallback(
    (spaceId: string) => {
      ts.resetThreadState();
      setNavSheetOpen(false); setHeroOverlayOpen(false);
      void store.ensureSpaceLoaded(spaceId);
      if (spaceId !== effectiveSpaceId) {
        setActiveSpaceId(spaceId); setThreadSpaceId(spaceId);
        setPersonaState(MAIN_BRAIN_PERSONA); bumpSessionKey();
      }
      bumpSpaceResetNonce();
      setActiveView("space");
    },
    [bumpSessionKey, bumpSpaceResetNonce, effectiveSpaceId, store.ensureSpaceLoaded, ts.resetThreadState],
  );

  const handleSelectSpaceFromChin = useCallback(
    (spaceId: string | null) => {
      if (spaceId === effectiveSpaceId) { setNavSheetOpen(false); return; }
      if (isFreshHome) {
        ts.resetThreadState();
        setActiveSpaceId(spaceId); setThreadSpaceId(spaceId);
        if (!store.isPersonaAllowedInSpace(persona.id, spaceId)) setPersonaState(MAIN_BRAIN_PERSONA);
        bumpSessionKey();
      } else {
        startFreshSession({ nextSpaceId: spaceId, nextPersona: MAIN_BRAIN_PERSONA });
      }
      setNavSheetOpen(false);
    },
    [bumpSessionKey, effectiveSpaceId, isFreshHome, persona.id, startFreshSession, store.isPersonaAllowedInSpace, ts.resetThreadState],
  );

  const handleJumpEntity = useCallback(
    (target: CommandJumpTarget) => {
      if (target.kind === "doc") {
        setKnowledgeJump({ kind: "doc", docId: target.docId, nonce: target.nonce });
        navigateView("knowledge");
        void store.ensureSpaceLoaded(target.spaceId).then(() => {
          wb.openWorkbench({ kind: "note", spaceId: target.spaceId, noteId: target.docId });
        });
      } else if (target.kind === "memory") {
        setKnowledgeJump({ kind: "memory", memoryId: target.memoryId, nonce: target.nonce });
        navigateView("knowledge");
      } else if (target.kind === "ruling") {
        void store.ensureSpaceLoaded(target.spaceId).then(() => {
          handleOpenSpaceStudio(target.spaceId);
          setRulingJump({ id: target.rulingId, nonce: target.nonce });
        });
      } else {
        setCommitJump({ id: target.commitmentId, nonce: target.nonce });
        navigateView("now");
      }
    },
    [handleOpenSpaceStudio, navigateView, store.ensureSpaceLoaded, wb.openWorkbench],
  );

  const saveTurnToNote = useCallback(async (turn: Extract<ConversationTurn, { role: "agent" }>): Promise<boolean> => {
    const targetSpaceId = turn.turnSpaceId;
    if (!targetSpaceId) { setToast("该回复未绑定空间，无法直接存为空间动态笔记"); return false; }
    const draft = extractTurnNoteDraft(turn);
    if (!draft) { setToast("该回复暂无可沉淀的正文内容"); return false; }
    const res = await store.createSpaceNote(targetSpaceId, draft.title, draft.bodyText, `turn:${turn.id}`);
    setToast(res.ok ? `已存入动态笔记《${res.data?.title ?? draft.title}》` : res.message);
    if (res.ok && res.data) wb.openWorkbench({ kind: "note", spaceId: targetSpaceId, noteId: res.data.id });
    return res.ok;
  }, [setToast, store.createSpaceNote, wb.openWorkbench]);

  const recordChatRuling = useCallback(async (chosen: string, flipCondition: string, meta?: TurnSaveMeta): Promise<boolean> => {
    const targetSpaceId = meta && "spaceId" in meta ? (meta.spaceId ?? null) : effectiveSpaceId;
    if (!targetSpaceId) { setToast("该条回复属于独立对话，未绑定空间，无法落盘为空间裁决"); return false; }
    if (redactAllSecrets(`${chosen}\n${flipCondition}`).redactedCount > 0) {
      setToast("检测到疑似明文凭据，已拦截裁决落盘"); return false;
    }
    const res = await store.addDeliberation(targetSpaceId, { chosen, rejected: "对话中备选分支已记录", flipCondition });
    setToast(res.ok ? `已落盘空间裁决：${chosen.slice(0, 22)}` : res.message);
    return res.ok;
  }, [effectiveSpaceId, setToast, store.addDeliberation]);

  const recordChatMemory = useCallback(async (quote: string, meta?: TurnSaveMeta): Promise<boolean> => {
    const target = resolveChatMemoryTarget(persona, effectiveSpaceId, store.spaces, store.bots, meta);
    if (!target.ok) { setToast(target.message); return false; }
    const res = await store.recordMemory({
      scope: target.scope, scopeLabel: target.scopeLabel, quote, spaceId: target.spaceId, botId: target.botId,
    });
    setToast(res.message);
    return res.ok;
  }, [effectiveSpaceId, persona, setToast, store.bots, store.recordMemory, store.spaces]);

  return {
    initial, store, desktopCollapsed, setDesktopCollapsed, navSheetOpen, setNavSheetOpen,
    persona, setPersona, activeSpaceId, effectiveSpaceId, activeSpace, activeView,
    knowledgeJump, rulingJump, commitJump, sessionKey, spaceResetNonce,
    turns: ts.turns, sessionThreads: ts.sessionThreads, activeSessionId: ts.activeSessionId,
    activeThreadId: activeStreamOrDetachedKey ?? ts.activeSessionId,
    inFlight: effectiveInFlight, loadingThread: ts.loadingThread, isFreshHome, isBusy, steering, flowerMotionState, ...wb,
    threadRuns: ts.threadRuns, activeDetachedRun: ts.activeDetachedRun, stopRun: ts.stopRun, refreshThreadRuns: ts.refreshThreadRuns,
    commandOpen, setCommandOpen, settingsModalOpen, setSettingsModalOpen,
    folderTab, setFolderTab, allSpacesOpen, setAllSpacesOpen, heroOverlayOpen, setHeroOverlayOpen,
    focusTrigger, setFocusTrigger, dismissOverlaySignal, setDismissOverlaySignal,
    draftRestore: ts.draftRestore, clearDraftRestore: ts.clearDraftRestore, setToast,
    thinkingCapability, thinkingEffort, setThinkingEffort,
    selectionQuote, clearSelectionQuote, handleQuoteSelection,
    sendPrompt: sendPromptWithQuote, stopGeneration: ts.stopGeneration, retryTurn: retryTurnWithEffort,
    startFreshSession, navigateView, returnToSpaceHome, handleOpenSpaceStudio,
    handleSelectSessionThread: ts.handleSelectSessionThread,
    handleDeleteSessionThread: ts.handleDeleteSessionThread,
    handleSelectSpaceFromChin, handleJumpEntity,
    launchCompareSession: ts.launchCompareSession,
    saveTurnToNote, recordChatRuling, recordChatMemory,
  };
}
