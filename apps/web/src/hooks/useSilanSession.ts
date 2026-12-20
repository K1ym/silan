import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast as sonnerToast } from "sonner";
import type { KnowledgeJump } from "@/features/knowledge/KnowledgeWorkspace";
import type { FolderWorkbenchTab } from "@/features/space/SpaceHomeView";
import {
  dispatchLiveTurn,
  loadPersistedThreadTurns,
  prepareLiveTurnInput,
} from "@/hooks/daemonTurnDispatch";
import {
  buildCompareDocsPrompt,
  extractTurnNoteDraft,
  mergeSessionThreads,
  prefersReducedMotion,
  readInitialQuery,
  resolveChatMemoryTarget,
  scrubSettingsViewFromUrl,
  scrubStaleSpaceFromUrl,
  upsertLocalThreadEntry,
} from "@/hooks/storeDefaults";
import { useSilanStore } from "@/hooks/useSilanStore";
import { useWorkbenchState } from "@/hooks/useWorkbenchState";
import { useStreamStore } from "@/stores/useStreamStore";
import { useUiStore } from "@/stores/useUiStore";
import { redactAllSecrets } from "@/lib/promptHelpers";
import {
  MAIN_BRAIN_PERSONA,
  type ActiveAppView,
  type AttachedChip,
  type CompareDocInput,
  type ConversationTurn,
  type Persona,
  type SessionThreadSummary,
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
    loadSettingsSlices: settingsModalOpen || uiWorkbenchOpen,
    onStaleSpaceCleared,
  });

  const [desktopCollapsed, setDesktopCollapsed] = useState(false);
  const [navSheetOpen, setNavSheetOpen] = useState(false);
  const [knowledgeJump, setKnowledgeJump] = useState<KnowledgeJump>(null);
  const [rulingJump, setRulingJump] = useState<{ id: string; nonce: number } | null>(null);
  const [commitJump, setCommitJump] = useState<{ id: string; nonce: number } | null>(null);

  const [sessionKey, setSessionKey] = useState(1);
  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [localThreads, setLocalThreads] = useState<SessionThreadSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeStreamKey, setActiveStreamKey] = useState<string | null>(null);
  const [inFlight, setInFlight] = useState<{
    prompt: string;
    speaker: Persona;
    spaceId: string | null;
    startedAtMs: number;
  } | null>(null);
  const [justDonePulse, setJustDonePulse] = useState(false);

  const [allSpacesOpen, setAllSpacesOpen] = useState(false);
  const [heroOverlayOpen, setHeroOverlayOpen] = useState(false);
  const [focusTrigger, setFocusTrigger] = useState(0);
  const [dismissOverlaySignal, setDismissOverlaySignal] = useState(0);
  const [draftRestore, setDraftRestore] = useState<{ text: string; chips: AttachedChip[]; nonce: number } | null>(null);
  const setToast = useCallback((msg: string | null) => {
    if (msg) sonnerToast(msg);
  }, []);
  const inFlightRef = useRef(false);
  const activeStreamKeyRef = useRef<string | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const sessionGenRef = useRef(1);
  const dispatchGenRef = useRef(1);
  const conversationIdRef = useRef<string | undefined>(undefined);
  const initialSpaceAppliedRef = useRef(false);
  const prevActiveSpaceIdsRef = useRef<Set<string>>(new Set());

  const sessionThreads = useMemo<SessionThreadSummary[]>(
    () => mergeSessionThreads(store.persistedThreads, localThreads),
    [localThreads, store.persistedThreads],
  );

  const isFreshHome = activeView === "home" && turns.length === 0 && !inFlight;
  const effectiveSpaceId = isFreshHome ? activeSpaceId : threadSpaceId;
  const activeSpace = store.spaces.find((s) => s.id === effectiveSpaceId) ?? null;
  const isBusy = inFlight !== null;

  const dismissHeroOverlays = useCallback(() => setDismissOverlaySignal((n) => n + 1), []);
  const wb = useWorkbenchState({
    effectiveSpaceId,
    allSpaces: store.spaces,
    activeSpaces: store.activeSpaces,
    notesBySpace: store.notesBySpace,
    turns,
    hasActiveInFlight: inFlight !== null,
    pendingEffectsCount: store.pendingEffectsCount,
    onBeforeOpen: dismissHeroOverlays,
  });

  useEffect(() => {
    setUiWorkbenchOpen(wb.workbenchOpen);
  }, [wb.workbenchOpen, setUiWorkbenchOpen]);

  useEffect(() => {
    if (!settingsModalOpen) scrubSettingsViewFromUrl();
  }, [settingsModalOpen]);

  const flowerMotionState: SilanMotionState = inFlight
    ? "thinking"
    : justDonePulse
      ? "done"
      : "idle";

  const clearActiveStream = useCallback(() => {
    streamAbortRef.current?.abort(); streamAbortRef.current = null;
    if (activeStreamKeyRef.current) { useStreamStore.getState().clearStream(activeStreamKeyRef.current); activeStreamKeyRef.current = null; }
    setActiveStreamKey(null);
  }, []);
  useEffect(() => () => { clearActiveStream(); }, [clearActiveStream]);

  useEffect(() => {
    if (store.daemonState !== "unauthenticated") return;
    clearActiveStream();
    sessionGenRef.current += 1; inFlightRef.current = false; conversationIdRef.current = undefined;
    initialSpaceAppliedRef.current = false; prevActiveSpaceIdsRef.current = new Set();
    setInFlight(null); setTurns([]); setLocalThreads([]); setActiveSessionId(null);
    setActiveSpaceId(null); setThreadSpaceId(null); setDraftRestore(null);
    setPersonaState(MAIN_BRAIN_PERSONA); setActiveView("home");
    setNavSheetOpen(false); setCommandOpen(false); setSettingsModalOpen(false); setAllSpacesOpen(false); setHeroOverlayOpen(false);
    setKnowledgeJump(null); setRulingJump(null); setCommitJump(null);
    wb.setWorkbenchTarget({ kind: "context" }); wb.setWorkbenchOpen(false); setSessionKey((k) => k + 1);
  }, [clearActiveStream, store.daemonState, wb.setWorkbenchOpen, wb.setWorkbenchTarget]);

  useEffect(() => {
    if (store.daemonState !== "ready") return;
    const activeIdSet = new Set(store.activeSpaces.map((s) => s.id));
    const allIdSet = new Set(store.spaces.map((s) => s.id));
    if (!initialSpaceAppliedRef.current) {
      initialSpaceAppliedRef.current = true;
      prevActiveSpaceIdsRef.current = activeIdSet;
      if (activeSpaceId && activeIdSet.has(activeSpaceId)) return;
      const firstActive = store.activeSpaces[0]?.id ?? null;
      setActiveSpaceId(firstActive);
      setThreadSpaceId(firstActive);
      return;
    }
    const prevActive = prevActiveSpaceIdsRef.current;
    prevActiveSpaceIdsRef.current = activeIdSet;
    // R2-B3: Only evict if a space was deleted/shredded OR just transitioned active -> archived;
    // do not evict an already-archived space explicitly opened from Knowledge / Cmd+K.
    const shouldEvict = (id: string | null) =>
      Boolean(id && (!allIdSet.has(id) || (prevActive.has(id) && !activeIdSet.has(id))));
    if (shouldEvict(activeSpaceId) || shouldEvict(threadSpaceId)) {
      clearActiveStream();
      const nextSpace = store.activeSpaces[0]?.id ?? null;
      sessionGenRef.current += 1;
      inFlightRef.current = false;
      conversationIdRef.current = undefined;
      setInFlight(null); setTurns([]); setActiveSessionId(null);
      setActiveSpaceId(nextSpace); setThreadSpaceId(nextSpace);
      setDraftRestore(null); setPersonaState(MAIN_BRAIN_PERSONA);
      setSessionKey((k) => k + 1);
      if (activeView === "space") setActiveView("home");
    }
  }, [activeSpaceId, threadSpaceId, activeView, clearActiveStream, store.spaces, store.activeSpaces, store.daemonState]);

  useEffect(() => {
    if (
      persona.isRole &&
      store.bots.some(
        (b) => (b.id === persona.id || b.id === persona.botId) && b.lifecycleState === "archived",
      )
    ) {
      setPersonaState(MAIN_BRAIN_PERSONA);
    }
  }, [persona, store.bots]);

  useEffect(() => {
    if (!justDonePulse) return;
    const t = window.setTimeout(() => setJustDonePulse(false), 1500);
    return () => window.clearTimeout(t);
  }, [justDonePulse]);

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
        setToast(`「${next.name}」当前未挂载到此空间，请在 Bot 页面开启空间参与`);
        return;
      }
      setPersonaState(next);
    },
    [effectiveSpaceId, store],
  );

  const sendPrompt = async (
    rawText: string,
    chips: AttachedChip[] = [],
    opts?: { overridePersona?: Persona; overrideSpaceId?: string | null; restoreFocus?: boolean },
  ): Promise<boolean> => {
    if (isBusy || inFlightRef.current) return false;
    if (store.daemonState !== "ready") {
      setToast(store.daemonError ?? "本地宿主未就绪，草稿已保留");
      return false;
    }

    const { cleaned, redactedCount } = redactAllSecrets(rawText);
    const safeText = redactedCount > 0 ? cleaned : rawText;
    if (redactedCount > 0) setToast("已于发送边界拦截并脱敏明文凭据");

    const speaker = opts?.overridePersona ?? persona;
    const scopeId =
      opts && "overrideSpaceId" in opts
        ? (opts.overrideSpaceId ?? null)
        : isFreshHome || activeView !== "home"
          ? activeSpaceId
          : threadSpaceId;

    if (!store.isPersonaAllowedInSpace(speaker.id, scopeId)) {
      setToast(`「${speaker.name}」未授权参与当前空间，已阻止发送`);
      return false;
    }

    const prepared = prepareLiveTurnInput({
      prompt: safeText,
      chips,
      spaceId: scopeId,
      notesBySpace: store.notesBySpace,
      spaces: store.spaces,
      speaker,
      bots: store.bots,
    });
    if (!prepared.ok) {
      setToast(prepared.error);
      return false;
    }

    inFlightRef.current = true;
    const myGen = sessionGenRef.current;
    const myDispatch = ++dispatchGenRef.current;
    const startedAtMs = Date.now();
    const prevView = activeView;
    const prevSessionId = activeSessionId;
    const streamKey = activeSessionId ?? `pending-${startedAtMs}`;
    streamAbortRef.current?.abort();
    const abortCtrl = new AbortController();
    streamAbortRef.current = abortCtrl; activeStreamKeyRef.current = streamKey;
    const userTurn: ConversationTurn = {
      id: `u-${startedAtMs}-${Math.random().toString(36).slice(2, 5)}`, role: "user",
      text: prepared.effectivePrompt, chips: chips.length > 0 ? chips : undefined, createdAtMs: startedAtMs,
    };

    const wasFresh = isFreshHome;
    const commitUserTurn = () => {
      if (sessionGenRef.current !== myGen || dispatchGenRef.current !== myDispatch || !inFlightRef.current) return;
      if (opts?.overridePersona) setPersonaState(opts.overridePersona);
      if (opts && "overrideSpaceId" in opts) {
        setActiveSpaceId(opts.overrideSpaceId ?? null);
        setThreadSpaceId(opts.overrideSpaceId ?? null);
      } else if (wasFresh || prevView !== "home") {
        setThreadSpaceId(activeSpaceId);
      }
      if (prevView !== "space" || !scopeId) setActiveView("home");
      setHeroOverlayOpen(false);
      setActiveStreamKey(streamKey);
      setTurns((cur) => (cur.some((t) => t.id === userTurn.id) ? cur : [...cur, userTurn]));
      setInFlight({ prompt: prepared.effectivePrompt, speaker, spaceId: scopeId, startedAtMs });
    };

    setDraftRestore(null);
    const doc = document as Document & { startViewTransition?: (cb: () => void) => void };
    if (wasFresh && !prefersReducedMotion() && typeof doc.startViewTransition === "function") {
      doc.startViewTransition(() => flushSync(commitUserTurn));
    } else {
      commitUserTurn();
    }

    const res = await dispatchLiveTurn({
      prompt: safeText, chips, notesBySpace: store.notesBySpace, spaces: store.spaces, speaker,
      spaceId: scopeId, bots: store.bots, conversationId: conversationIdRef.current, streamKey, signal: abortCtrl.signal,
    });
    if (sessionGenRef.current !== myGen || dispatchGenRef.current !== myDispatch) {
      useStreamStore.getState().clearStream(streamKey);
      return false;
    }
    if (streamAbortRef.current === abortCtrl) streamAbortRef.current = null;
    if (activeStreamKeyRef.current === streamKey) activeStreamKeyRef.current = null;
    inFlightRef.current = false; dispatchGenRef.current += 1;
    useStreamStore.getState().clearStream(streamKey); setActiveStreamKey(null); setInFlight(null);

    if (!res.ok) {
      setTurns((cur) => cur.filter((t) => t.id !== userTurn.id));
      if (!prevSessionId) setActiveSessionId(null);
      if (prevView === "space") setActiveView("space");
      setDraftRestore({ text: safeText, chips, nonce: Date.now() });
      setToast(`宿主响应失败：${res.error}（草稿已保留）`);
      return false;
    }

    const resolvedConvId = res.conversationId ?? conversationIdRef.current;
    if (resolvedConvId) conversationIdRef.current = resolvedConvId;
    const botIdForScope = speaker.isRole ? (speaker.botId ?? speaker.id) : null;
    const canonicalSessionId =
      scopeId && resolvedConvId
        ? `space:${scopeId}:${resolvedConvId}`
        : botIdForScope && resolvedConvId
          ? `bot:${botIdForScope}:${resolvedConvId}`
          : (prevSessionId ?? `sess-${startedAtMs}`);
    setActiveSessionId(canonicalSessionId);

    if (res.autoAttachedBot) {
      setToast(`已零门槛将「${res.attachedBotName ?? "Bot"}」挂载至当前空间`);
    }
    if (res.turn.liveMode === "model") setJustDonePulse(true);

    setTurns((cur) => {
      const base = cur.some((t) => t.id === userTurn.id) ? cur : [...cur, userTurn];
      const nextTurns = [...base, res.turn];
      if (!scopeId && !botIdForScope) {
        setLocalThreads((prev) =>
          upsertLocalThreadEntry(prev, {
            id: canonicalSessionId,
            promptText: prepared.effectivePrompt,
            speaker,
            turns: nextTurns,
          }),
        );
      }
      return nextTurns;
    });

    if (res.autoAttachedBot) {
      void store.refreshFromDaemon();
    } else if (scopeId || botIdForScope) {
      void store.refreshSlices(["threads", "spend", "memories"], scopeId ? [scopeId] : undefined);
    }
    if (opts?.restoreFocus) window.requestAnimationFrame(() => setFocusTrigger((n) => n + 1));
    return true;
  };

  const startFreshSession = useCallback(
    (opts?: {
      nextPersona?: Persona;
      nextSpaceId?: string | null;
      preserveSpace?: boolean;
    }) => {
      const targetSpace =
        !opts?.preserveSpace && opts && "nextSpaceId" in opts
          ? (opts.nextSpaceId ?? null)
          : activeSpaceId;
      const candidatePersona = opts?.nextPersona ?? MAIN_BRAIN_PERSONA;
      const resolvedSpace = store.isPersonaAllowedInSpace(candidatePersona.id, targetSpace)
        ? targetSpace
        : null;

      clearActiveStream();
      sessionGenRef.current += 1;
      inFlightRef.current = false;
      conversationIdRef.current = undefined;
      setInFlight(null); setDraftRestore(null); setTurns([]); setActiveSessionId(null);
      setActiveView("home"); setNavSheetOpen(false); setHeroOverlayOpen(false);
      setPersonaState(candidatePersona); setActiveSpaceId(resolvedSpace); setThreadSpaceId(resolvedSpace);
      setSessionKey((k) => k + 1);
    },
    [activeSpaceId, clearActiveStream, store.isPersonaAllowedInSpace],
  );

  const navigateView = useCallback((view: ActiveAppView) => {
    if (view === "settings") { setNavSheetOpen(false); setSettingsModalOpen(true); return; }
    clearActiveStream();
    sessionGenRef.current += 1; inFlightRef.current = false;
    setInFlight(null); setNavSheetOpen(false); setHeroOverlayOpen(false); setActiveView(view);
  }, [clearActiveStream]);

  const returnToSpaceHome = useCallback(() => {
    clearActiveStream();
    sessionGenRef.current += 1; inFlightRef.current = false; conversationIdRef.current = undefined;
    setInFlight(null); setDraftRestore(null); setTurns([]); setActiveSessionId(null); setSessionKey((k) => k + 1);
  }, [clearActiveStream]);

  const handleOpenSpaceStudio = useCallback(
    (spaceId: string) => {
      clearActiveStream();
      sessionGenRef.current += 1; inFlightRef.current = false; conversationIdRef.current = undefined;
      setInFlight(null); setDraftRestore(null); setTurns([]); setActiveSessionId(null);
      setNavSheetOpen(false); setHeroOverlayOpen(false);
      void store.ensureSpaceLoaded(spaceId);
      if (spaceId !== effectiveSpaceId) {
        setActiveSpaceId(spaceId); setThreadSpaceId(spaceId);
        setPersonaState(MAIN_BRAIN_PERSONA); setSessionKey((k) => k + 1);
      }
      setActiveView("space");
    },
    [clearActiveStream, effectiveSpaceId, store.ensureSpaceLoaded],
  );

  const handleSelectSessionThread = useCallback(
    async (thread: SessionThreadSummary) => {
      clearActiveStream();
      const myGen = ++sessionGenRef.current;
      inFlightRef.current = false; conversationIdRef.current = thread.conversationId;
      setInFlight(null); setDraftRestore(null); setActiveSpaceId(thread.spaceId); setThreadSpaceId(thread.spaceId);
      setPersonaState(thread.persona); setActiveSessionId(thread.id);
      setActiveView(thread.spaceId ? "space" : "home"); setNavSheetOpen(false); setSessionKey((k) => k + 1);
      if (!thread.persisted || !thread.conversationId) { setTurns(thread.turns); return; }
      setTurns([]);
      try {
        const loaded = await loadPersistedThreadTurns(thread, store.bots);
        if (sessionGenRef.current === myGen) setTurns(loaded);
      } catch (err) {
        if (sessionGenRef.current === myGen) setToast(`加载历史对话失败：${err instanceof Error ? err.message : "未知错误"}`);
      }
    },
    [clearActiveStream, store.bots, setToast],
  );

  const handleDeleteSessionThread = useCallback(
    async (thread: SessionThreadSummary) => {
      if (!thread.persisted) {
        setLocalThreads((cur) => cur.filter((x) => x.id !== thread.id));
        if (activeSessionId === thread.id) startFreshSession({ preserveSpace: true });
        return;
      }
      const res = await store.deleteConversation(thread);
      setToast(res.message);
      if (res.ok && activeSessionId === thread.id) startFreshSession({ preserveSpace: true });
    },
    [activeSessionId, startFreshSession, store.deleteConversation],
  );

  const handleSelectSpaceFromChin = useCallback(
    (spaceId: string | null) => {
      if (spaceId === effectiveSpaceId) {
        setNavSheetOpen(false);
        return;
      }
      clearActiveStream();
      sessionGenRef.current += 1;
      inFlightRef.current = false;
      setInFlight(null);
      setDraftRestore(null);
      if (isFreshHome) {
        setActiveSpaceId(spaceId);
        setThreadSpaceId(spaceId);
        setActiveSessionId(null);
        if (!store.isPersonaAllowedInSpace(persona.id, spaceId)) setPersonaState(MAIN_BRAIN_PERSONA);
        setSessionKey((k) => k + 1);
      } else {
        startFreshSession({ nextSpaceId: spaceId, nextPersona: MAIN_BRAIN_PERSONA });
      }
      setNavSheetOpen(false);
    },
    [clearActiveStream, effectiveSpaceId, isFreshHome, persona.id, startFreshSession, store.isPersonaAllowedInSpace],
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

  const launchCompareSession = (docs: [CompareDocInput, CompareDocInput]) => {
    const prompt = buildCompareDocsPrompt(docs);
    startFreshSession({ nextSpaceId: docs[0].spaceId, nextPersona: MAIN_BRAIN_PERSONA });
    window.requestAnimationFrame(() => {
      void sendPrompt(prompt, [], {
        overridePersona: MAIN_BRAIN_PERSONA,
        overrideSpaceId: docs[0].spaceId,
      });
    });
  };

  const saveTurnToNote = async (turn: Extract<ConversationTurn, { role: "agent" }>): Promise<boolean> => {
    const targetSpaceId = turn.turnSpaceId;
    if (!targetSpaceId) { setToast("该回复未绑定空间，无法直接存为空间动态笔记"); return false; }
    const draft = extractTurnNoteDraft(turn);
    if (!draft) { setToast("该回复暂无可沉淀的正文内容"); return false; }
    const res = await store.createSpaceNote(targetSpaceId, draft.title, draft.bodyText, `turn:${turn.id}`);
    setToast(res.ok ? `已存入动态笔记《${res.data?.title ?? draft.title}》` : res.message);
    if (res.ok && res.data) wb.openWorkbench({ kind: "note", spaceId: targetSpaceId, noteId: res.data.id });
    return res.ok;
  };

  const recordChatRuling = async (chosen: string, flipCondition: string, meta?: TurnSaveMeta): Promise<boolean> => {
    const targetSpaceId = meta && "spaceId" in meta ? (meta.spaceId ?? null) : effectiveSpaceId;
    if (!targetSpaceId) { setToast("该条回复属于独立对话，未绑定空间，无法落盘为空间裁决"); return false; }
    if (redactAllSecrets(`${chosen}\n${flipCondition}`).redactedCount > 0) {
      setToast("检测到疑似明文凭据，已拦截裁决落盘"); return false;
    }
    const res = await store.addDeliberation(targetSpaceId, { chosen, rejected: "对话中备选分支已记录", flipCondition });
    setToast(res.ok ? `已落盘空间裁决：${chosen.slice(0, 22)}` : res.message);
    return res.ok;
  };

  const recordChatMemory = async (quote: string, meta?: TurnSaveMeta): Promise<boolean> => {
    const target = resolveChatMemoryTarget(persona, effectiveSpaceId, store.spaces, store.bots, meta);
    if (!target.ok) { setToast(target.message); return false; }
    const res = await store.recordMemory({
      scope: target.scope, scopeLabel: target.scopeLabel, quote, spaceId: target.spaceId, botId: target.botId,
    });
    setToast(res.message);
    return res.ok;
  };

  const clearDraftRestore = useCallback(() => setDraftRestore(null), []);

  return {
    initial, store, desktopCollapsed, setDesktopCollapsed, navSheetOpen, setNavSheetOpen,
    persona, setPersona, activeSpaceId, effectiveSpaceId, activeSpace, activeView,
    knowledgeJump, rulingJump, commitJump, sessionKey, turns, sessionThreads, activeSessionId,
    activeThreadId: activeStreamKey ?? activeSessionId,
    inFlight, isFreshHome, isBusy, flowerMotionState, ...wb,
    commandOpen, setCommandOpen, settingsModalOpen, setSettingsModalOpen,
    folderTab, setFolderTab, allSpacesOpen, setAllSpacesOpen, heroOverlayOpen, setHeroOverlayOpen,
    focusTrigger, setFocusTrigger, dismissOverlaySignal, setDismissOverlaySignal,
    draftRestore, clearDraftRestore, setToast,
    sendPrompt, startFreshSession, navigateView, returnToSpaceHome, handleOpenSpaceStudio,
    handleSelectSessionThread, handleDeleteSessionThread, handleSelectSpaceFromChin,
    handleJumpEntity, launchCompareSession, saveTurnToNote, recordChatRuling, recordChatMemory,
  };
}
