import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { executeThreadStopRun, type S2StopRunTarget } from "@/api/s2RunApi";
import type { WorkspaceBootstrapResponse } from "@/api/workspaceTypes";
import { dispatchLiveTurn, loadPersistedThreadWithRuns, prepareLiveTurnInput } from "@/hooks/daemonTurnDispatch";
import { formatDetachedReentryNotice, formatThreadSessionId, mergeSessionThreadsWithDetached, upsertPendingDetachedThreadEntry, useDetachedThreadSync } from "@/hooks/detachedRunSync";
import { buildCompareDocsPrompt, prefersReducedMotion, upsertLocalThreadEntry } from "@/hooks/storeDefaults";
import { buildAbortedPartialTurn, findUserPromptForRetry } from "@/hooks/threadStreamHelpers";
import { reconcileTurnsWithS2Decisions, subscribeS2DecisionFinalReplies } from "@/hooks/useS2Decision";
import type { useSilanStore } from "@/hooks/useSilanStore";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { queryKeys } from "@/lib/queryKeys";
import { playSoundCue } from "@/lib/soundCues";
import { useStreamStore } from "@/stores/useStreamStore";
import { MAIN_BRAIN_PERSONA, type ActiveAppView, type AttachedChip, type CompareDocInput, type ConversationTurn, type Persona, type SessionThreadSummary } from "@/types/domain";

export type InFlightTurn = { prompt: string; speaker: Persona; spaceId: string | null; startedAtMs: number };

export function shouldCommitHistoryLoad(mySessionGen: number, curSessionGen: number, myHistoryGen: number, curHistoryGen: number): boolean { return mySessionGen === curSessionGen && myHistoryGen === curHistoryGen; }

type UseThreadStreamParams = {
  store: ReturnType<typeof useSilanStore>; activeView: ActiveAppView; activeSpaceId: string | null; threadSpaceId: string | null; persona: Persona;
  setActiveView: (v: ActiveAppView) => void; setActiveSpaceId: (id: string | null) => void; setThreadSpaceId: (id: string | null) => void;
  setPersonaState: (p: Persona) => void; setNavSheetOpen: (open: boolean) => void; setHeroOverlayOpen: (open: boolean) => void;
  bumpSessionKey: () => void; bumpFocusTrigger: () => void; bumpSpaceResetNonce: () => void; setToast: (msg: string | null) => void;
  startFreshSessionRef: React.MutableRefObject<(opts?: { nextPersona?: Persona; nextSpaceId?: string | null; preserveSpace?: boolean }) => void>;
  detachedRunsClientEnabled?: boolean;
};

export function useThreadStream(p: UseThreadStreamParams) {
  const queryClient = useQueryClient();
  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [localThreads, setLocalThreads] = useState<SessionThreadSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null); const [activeStreamKey, setActiveStreamKey] = useState<string | null>(null);
  const [inFlight, setInFlight] = useState<InFlightTurn | null>(null);
  const [loadingThread, setLoadingThread] = useState(false); const [justDonePulse, setJustDonePulse] = useState(false);
  const [draftRestore, setDraftRestore] = useState<{ text: string; chips: AttachedChip[]; nonce: number } | null>(null);

  const turnsRef = useRef<ConversationTurn[]>(turns); turnsRef.current = turns;
  const inFlightRef = useRef(false); const inFlightStateRef = useRef<InFlightTurn | null>(null); inFlightStateRef.current = inFlight;
  const activeStreamKeyRef = useRef<string | null>(null); const streamAbortRef = useRef<AbortController | null>(null);
  const sessionGenRef = useRef(1); const dispatchGenRef = useRef(1); const historyLoadGenRef = useRef(1);
  const conversationIdRef = useRef<string | undefined>(undefined); const stateRef = useRef(p); stateRef.current = p;

  const sessionThreads = useMemo<SessionThreadSummary[]>(() => mergeSessionThreadsWithDetached(p.store.persistedThreads, localThreads, p.store.spaces), [localThreads, p.store.persistedThreads, p.store.spaces]);
  const runSync = useDetachedThreadSync({
    queryClient, setTurns, conversationIdRef, spaceId: p.threadSpaceId ?? p.activeSpaceId, activeSessionId, activeStreamKey, liveInFlight: inFlight !== null, turns,
    getContext: () => ({ spaceId: stateRef.current.threadSpaceId ?? stateRef.current.activeSpaceId, conversationId: conversationIdRef.current, persona: stateRef.current.persona, spaces: stateRef.current.store.spaces, bots: stateRef.current.store.bots, session: stateRef.current.store.authSession, inFlight: inFlightRef.current, turns: turnsRef.current, sessionGen: sessionGenRef.current, historyLoadGen: historyLoadGenRef.current, clientEnabled: stateRef.current.detachedRunsClientEnabled }),
  });
  const runSyncRef = useRef(runSync); runSyncRef.current = runSync;

  const takeActiveStream = useCallback(() => {
    const ctrl = streamAbortRef.current; streamAbortRef.current = null;
    const key = activeStreamKeyRef.current; activeStreamKeyRef.current = null;
    if (key) { runSyncRef.current.clearStreamMeta(key); useStreamStore.getState().clearStream(key); }
    setActiveStreamKey(null); return ctrl;
  }, []);
  /** Detaches local SSE view only (never requests `/stop`; in compat mode disconnecting SSE may still abort the turn). */
  const detachStreamView = useCallback(() => { takeActiveStream()?.abort(); }, [takeActiveStream]);
  const clearActiveStream = detachStreamView;
  useEffect(() => () => { detachStreamView(); }, [detachStreamView]);
  useEffect(() => subscribeS2DecisionFinalReplies(queryClient, () => setTurns((prev) => reconcileTurnsWithS2Decisions(queryClient, prev))), [queryClient]);
  useEffect(() => { if (!justDonePulse) return; const t = window.setTimeout(() => setJustDonePulse(false), 1500); return () => window.clearTimeout(t); }, [justDonePulse]);

  const resetThreadState = useCallback((opts?: { clearLocalThreads?: boolean; keepTurns?: boolean }) => {
    detachStreamView(); runSyncRef.current.resetRuns(opts?.keepTurns);
    sessionGenRef.current += 1; historyLoadGenRef.current += 1; inFlightRef.current = false;
    setInFlight(null); setLoadingThread(false);
    if (!opts?.keepTurns) { conversationIdRef.current = undefined; setDraftRestore(null); setTurns([]); setActiveSessionId(null); }
    if (opts?.clearLocalThreads) setLocalThreads([]);
  }, [detachStreamView]);
  const clearDraftRestore = useCallback(() => setDraftRestore(null), []);

  const sendPrompt = useCallback(async (
    rawText: string, chips: AttachedChip[] = [],
    opts?: { overridePersona?: Persona; overrideSpaceId?: string | null; restoreFocus?: boolean; thinkingEffort?: string },
  ): Promise<boolean> => {
    const cur = stateRef.current;
    if (inFlightRef.current || runSyncRef.current.hasActiveDetachedRun()) return false;
    if (cur.store.daemonState !== "ready") { cur.setToast(cur.store.daemonError ?? "本地宿主未就绪，草稿已保留"); return false; }

    const { cleaned, redactedCount } = redactAllSecrets(rawText);
    const safeText = redactedCount > 0 ? cleaned : rawText;
    if (redactedCount > 0) cur.setToast("已于发送边界拦截并脱敏明文凭据");
    const wasFresh = cur.activeView === "home" && turnsRef.current.length === 0 && !inFlightRef.current;
    const speaker = opts?.overridePersona ?? cur.persona;
    const scopeId = opts && "overrideSpaceId" in opts ? (opts.overrideSpaceId ?? null) : wasFresh || cur.activeView !== "home" ? cur.activeSpaceId : cur.threadSpaceId;
    if (!cur.store.isPersonaAllowedInSpace(speaker.id, scopeId)) { cur.setToast(`「${speaker.name}」未授权参与当前空间，已阻止发送`); return false; }
    const prepared = prepareLiveTurnInput({ prompt: safeText, chips, spaceId: scopeId, notesBySpace: cur.store.notesBySpace, spaces: cur.store.spaces, speaker, bots: cur.store.bots });
    if (!prepared.ok) { cur.setToast(prepared.error); return false; }

    inFlightRef.current = true; historyLoadGenRef.current += 1;
    const myGen = sessionGenRef.current; const myDispatch = ++dispatchGenRef.current; const startedAtMs = Date.now();
    const prevView = cur.activeView; const prevSessionId = activeSessionId; const streamKey = prevSessionId ?? `pending-${startedAtMs}`;
    streamAbortRef.current?.abort(); const abortCtrl = new AbortController();
    streamAbortRef.current = abortCtrl; activeStreamKeyRef.current = streamKey;

    const userTurn: ConversationTurn = { id: `u-${startedAtMs}-${Math.random().toString(36).slice(2, 5)}`, role: "user", text: prepared.effectivePrompt, chips: chips.length > 0 ? chips : undefined, createdAtMs: startedAtMs };
    const nextInFlight: InFlightTurn = { prompt: prepared.effectivePrompt, speaker, spaceId: scopeId, startedAtMs };
    inFlightStateRef.current = nextInFlight;
    const commitUserTurn = () => {
      if (sessionGenRef.current !== myGen || dispatchGenRef.current !== myDispatch || !inFlightRef.current) return;
      if (opts?.overridePersona) cur.setPersonaState(opts.overridePersona);
      if (opts && "overrideSpaceId" in opts) { cur.setActiveSpaceId(opts.overrideSpaceId ?? null); cur.setThreadSpaceId(opts.overrideSpaceId ?? null); }
      else if (wasFresh || prevView !== "home") cur.setThreadSpaceId(cur.activeSpaceId);
      if (prevView !== "space" || !scopeId) cur.setActiveView("home");
      cur.setHeroOverlayOpen(false); setLoadingThread(false); setActiveStreamKey(streamKey);
      setTurns((prev) => (prev.some((t) => t.id === userTurn.id) ? prev : [...prev, userTurn]));
      setInFlight(nextInFlight);
    };

    setDraftRestore(null);
    const doc = document as Document & { startViewTransition?: (cb: () => void) => { updateCallbackDone?: Promise<void> } };
    if (wasFresh && !prefersReducedMotion() && typeof doc.startViewTransition === "function") {
      await doc.startViewTransition(() => flushSync(commitUserTurn))?.updateCallbackDone?.catch(() => {});
    } else commitUserTurn();
    if (sessionGenRef.current !== myGen || dispatchGenRef.current !== myDispatch) { useStreamStore.getState().clearStream(streamKey); return false; }

    const botIdForScope = speaker.isRole ? (speaker.botId ?? speaker.id) : null;
    const fmtSession = (conversationId?: string | null) => formatThreadSessionId({ spaceId: scopeId, botId: botIdForScope, conversationId, prevSessionId, startedAtMs });
    const res = await dispatchLiveTurn({
      prompt: safeText, chips, notesBySpace: cur.store.notesBySpace, spaces: cur.store.spaces, speaker, spaceId: scopeId,
      bots: cur.store.bots, conversationId: conversationIdRef.current, thinkingEffort: opts?.thinkingEffort, streamKey, signal: abortCtrl.signal,
      bootstrap: queryClient.getQueryData<WorkspaceBootstrapResponse>(queryKeys.workspaceBootstrap) ?? null,
      authSession: cur.store.authSession, detachedRunsClientEnabled: cur.detachedRunsClientEnabled,
      onMeta: (meta) => {
        if (sessionGenRef.current !== myGen || dispatchGenRef.current !== myDispatch) return;
        if (meta.conversationId) { const sid = fmtSession(meta.conversationId); conversationIdRef.current = meta.conversationId; setActiveSessionId(sid); if (meta.detached && scopeId) setLocalThreads((prev) => upsertPendingDetachedThreadEntry(prev, { id: sid, spaceId: scopeId, conversationId: meta.conversationId!, promptText: prepared.effectivePrompt, speaker, startedAtMs })); }
        runSyncRef.current.recordStreamMeta(streamKey, meta);
      },
    });
    if (sessionGenRef.current !== myGen || dispatchGenRef.current !== myDispatch) { if (res.ok || (!res.detached && !res.replayForbidden)) runSyncRef.current.completeStreamRun({ spaceId: scopeId, runId: res.runId }); runSyncRef.current.clearStreamMeta(streamKey); useStreamStore.getState().clearStream(streamKey); return Boolean(res.ok || res.detached || res.replayForbidden); }
    if (streamAbortRef.current === abortCtrl) streamAbortRef.current = null;
    if (activeStreamKeyRef.current === streamKey) activeStreamKeyRef.current = null;
    inFlightRef.current = false; dispatchGenRef.current += 1;
    runSyncRef.current.clearStreamMeta(streamKey); useStreamStore.getState().clearStream(streamKey); setActiveStreamKey(null); setInFlight(null);

    if (!res.ok) {
      if (res.detached || res.replayForbidden) {
        const convId = res.conversationId ?? conversationIdRef.current;
        if (convId) { const sid = fmtSession(convId); conversationIdRef.current = convId; setActiveSessionId(sid); if (scopeId) setLocalThreads((prev) => upsertPendingDetachedThreadEntry(prev, { id: sid, spaceId: scopeId, conversationId: convId, promptText: prepared.effectivePrompt, speaker, startedAtMs })); }
        if (scopeId && res.runId) runSyncRef.current.trackDetachedRun(scopeId, res.runId, convId);
        if (scopeId) void runSyncRef.current.syncNow("stream_detached", res.runId ? { spaceId: scopeId, runId: res.runId, conversationId: convId } : undefined);
        if (res.detachedReason !== "local_detached") cur.setToast(res.replayForbidden ? `任务已结束且不可自动重放：${res.error}` : res.error);
        return true;
      }
      runSyncRef.current.completeStreamRun({ spaceId: scopeId, runId: res.runId, conversationId: conversationIdRef.current });
      setTurns((prev) => prev.filter((t) => t.id !== userTurn.id));
      if (!prevSessionId) setActiveSessionId(null);
      if (prevView === "space") cur.setActiveView("space");
      setDraftRestore({ text: safeText, chips, nonce: Date.now() }); cur.setToast(`宿主响应失败：${res.error}（草稿已保留）`);
      return false;
    }
    const resolvedConvId = res.conversationId ?? conversationIdRef.current;
    if (resolvedConvId) conversationIdRef.current = resolvedConvId;
    runSyncRef.current.completeStreamRun({ spaceId: scopeId, runId: res.runId, conversationId: resolvedConvId, suspendedFiberId: res.turn.suspendedFiberId ?? res.turn.s2Trace?.suspendedFiberId ?? null });
    const canonicalSessionId = fmtSession(resolvedConvId); setActiveSessionId(canonicalSessionId);
    if (res.autoAttachedBot) cur.setToast(`已零门槛将「${res.attachedBotName ?? "协作者"}」挂载至当前空间`);
    if (res.turn.liveMode === "model") setJustDonePulse(true);
    playSoundCue("done");
    const baseTurns = turnsRef.current.some((t) => t.id === userTurn.id) ? turnsRef.current : [...turnsRef.current, userTurn];
    const nextTurns = reconcileTurnsWithS2Decisions(queryClient, [...baseTurns, res.turn]);
    setTurns(nextTurns);
    if (!scopeId && !botIdForScope) setLocalThreads((prev) => upsertLocalThreadEntry(prev, { id: canonicalSessionId, promptText: prepared.effectivePrompt, speaker, turns: nextTurns }));
    if (res.autoAttachedBot) void cur.store.refreshFromDaemon();
    else if (scopeId || botIdForScope) void cur.store.refreshSlices(["threads", "spend", "memories"], scopeId ? [scopeId] : undefined);
    if (opts?.restoreFocus) window.requestAnimationFrame(() => cur.bumpFocusTrigger());
    return true;
  }, [activeSessionId, queryClient]);
  const sendPromptRef = useRef(sendPrompt); sendPromptRef.current = sendPrompt;

  const stopRun = useCallback((target?: S2StopRunTarget) => executeThreadStopRun({
    target: target ?? runSyncRef.current.resolveStopTarget(inFlightRef.current), inFlight: inFlightRef.current ? inFlightStateRef.current : null,
    streamKey: activeStreamKeyRef.current, spaces: stateRef.current.store.spaces,
    detachLocal: () => {
      const key = activeStreamKeyRef.current; const curFlight = inFlightStateRef.current;
      const partial = curFlight && !runSyncRef.current.isStreamDetached(key) ? buildAbortedPartialTurn(key ? useStreamStore.getState().buffers[key] : undefined, curFlight) : null;
      const ctrl = takeActiveStream();
      dispatchGenRef.current += 1; inFlightRef.current = false; inFlightStateRef.current = null; setInFlight(null);
      if (partial) setTurns((prev) => [...prev, partial]);
      return { abort: () => ctrl?.abort(), dispatchGen: dispatchGenRef.current, sessionGen: sessionGenRef.current };
    },
    isCurrentGen: (dg, sg) => dispatchGenRef.current === dg && sessionGenRef.current === sg,
    onNotice: (msg) => stateRef.current.setToast(msg),
  }).then((res) => { if (res.kind === "server") runSyncRef.current.handleStopOutcome(res.outcome); return res; }), [takeActiveStream]);
  const stopGeneration = useCallback(() => { void stopRun(); }, [stopRun]);

  const retryTurn = useCallback((agentTurnId: string, thinkingEffort?: string) => {
    if (inFlightRef.current) return;
    const target = findUserPromptForRetry(turnsRef.current, agentTurnId);
    if (!target) { stateRef.current.setToast("未找到可重新生成的对应提问"); return; }
    void sendPromptRef.current(target.text, target.chips, { restoreFocus: true, thinkingEffort });
  }, []);

  const handleSelectSessionThread = useCallback(async (thread: SessionThreadSummary) => {
    const cur = stateRef.current; detachStreamView(); runSyncRef.current.resetRuns(false);
    const myGen = ++sessionGenRef.current; const myHistGen = ++historyLoadGenRef.current;
    inFlightRef.current = false; conversationIdRef.current = thread.conversationId;
    setInFlight(null); setDraftRestore(null); cur.setActiveSpaceId(thread.spaceId); cur.setThreadSpaceId(thread.spaceId);
    cur.setPersonaState(thread.persona); setActiveSessionId(thread.id);
    cur.setActiveView(thread.spaceId ? "space" : "home"); cur.setNavSheetOpen(false); cur.bumpSessionKey(); cur.bumpSpaceResetNonce();
    if (!thread.persisted || !thread.conversationId) { setLoadingThread(false); setTurns(thread.turns); return; }
    setTurns([]); setLoadingThread(true);
    try {
      const loaded = await loadPersistedThreadWithRuns(thread, cur.store.bots, { queryClient, spaces: cur.store.spaces, session: cur.store.authSession, clientEnabled: cur.detachedRunsClientEnabled, source: "reentry" });
      if (shouldCommitHistoryLoad(myGen, sessionGenRef.current, myHistGen, historyLoadGenRef.current)) {
        setTurns(reconcileTurnsWithS2Decisions(queryClient, loaded.turns)); runSyncRef.current.setThreadRuns(loaded.runs); setLoadingThread(false);
        const reentryNotice = loaded.turns.length === 0 ? formatDetachedReentryNotice(loaded.runs) : null; if (reentryNotice) cur.setToast(reentryNotice);
      }
    } catch (err) {
      if (shouldCommitHistoryLoad(myGen, sessionGenRef.current, myHistGen, historyLoadGenRef.current)) { setLoadingThread(false); cur.setToast(`加载历史对话失败：${err instanceof Error ? err.message : "未知错误"}`); }
    }
  }, [detachStreamView, queryClient]);

  const handleDeleteSessionThread = useCallback(async (thread: SessionThreadSummary) => {
    const cur = stateRef.current;
    if (!thread.persisted) { setLocalThreads((prev) => prev.filter((x) => x.id !== thread.id)); if (activeSessionId === thread.id) cur.startFreshSessionRef.current({ preserveSpace: true }); return; }
    const res = await cur.store.deleteConversation(thread); cur.setToast(res.message);
    if (res.ok) { setLocalThreads((prev) => prev.filter((x) => x.id !== thread.id && x.conversationId !== thread.conversationId)); if (activeSessionId === thread.id) cur.startFreshSessionRef.current({ preserveSpace: true }); }
  }, [activeSessionId]);

  const launchCompareSession = useCallback((docs: [CompareDocInput, CompareDocInput]) => {
    const prompt = buildCompareDocsPrompt(docs);
    stateRef.current.startFreshSessionRef.current({ nextSpaceId: docs[0].spaceId, nextPersona: MAIN_BRAIN_PERSONA });
    window.requestAnimationFrame(() => void sendPromptRef.current(prompt, [], { overridePersona: MAIN_BRAIN_PERSONA, overrideSpaceId: docs[0].spaceId }));
  }, []);

  return {
    turns, threadRuns: runSync.threadRuns, activeDetachedRun: runSync.activeDetachedRun, detachedStreamKey: runSync.detachedStreamKey,
    refreshThreadRuns: runSync.syncNow, handleDetachedRunWsEvent: runSync.handleWsEvent,
    sessionThreads, activeSessionId, activeStreamKey, inFlight, loadingThread, justDonePulse,
    draftRestore, clearDraftRestore, detachStreamView, clearActiveStream, resetThreadState,
    sendPrompt, stopRun, stopGeneration, retryTurn, handleSelectSessionThread, handleDeleteSessionThread, launchCompareSession,
  };
}
