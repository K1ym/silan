import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { dispatchLiveTurn, loadPersistedThreadTurns, prepareLiveTurnInput } from "@/hooks/daemonTurnDispatch";
import { buildCompareDocsPrompt, mergeSessionThreads, prefersReducedMotion, upsertLocalThreadEntry } from "@/hooks/storeDefaults";
import { buildAbortedPartialTurn, findUserPromptForRetry } from "@/hooks/threadStreamHelpers";
import type { useSilanStore } from "@/hooks/useSilanStore";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { playSoundCue } from "@/lib/soundCues";
import { useStreamStore } from "@/stores/useStreamStore";
import {
  MAIN_BRAIN_PERSONA,
  type ActiveAppView, type AttachedChip, type CompareDocInput,
  type ConversationTurn, type Persona, type SessionThreadSummary,
} from "@/types/domain";

export type InFlightTurn = { prompt: string; speaker: Persona; spaceId: string | null; startedAtMs: number };

export function shouldCommitHistoryLoad(mySessionGen: number, curSessionGen: number, myHistoryGen: number, curHistoryGen: number): boolean {
  return mySessionGen === curSessionGen && myHistoryGen === curHistoryGen;
}

type UseThreadStreamParams = {
  store: ReturnType<typeof useSilanStore>; activeView: ActiveAppView; activeSpaceId: string | null; threadSpaceId: string | null; persona: Persona;
  setActiveView: (v: ActiveAppView) => void; setActiveSpaceId: (id: string | null) => void; setThreadSpaceId: (id: string | null) => void;
  setPersonaState: (p: Persona) => void; setNavSheetOpen: (open: boolean) => void; setHeroOverlayOpen: (open: boolean) => void;
  bumpSessionKey: () => void; bumpFocusTrigger: () => void; bumpSpaceResetNonce: () => void; setToast: (msg: string | null) => void;
  startFreshSessionRef: React.MutableRefObject<(opts?: { nextPersona?: Persona; nextSpaceId?: string | null; preserveSpace?: boolean }) => void>;
};

export function useThreadStream(p: UseThreadStreamParams) {
  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [localThreads, setLocalThreads] = useState<SessionThreadSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeStreamKey, setActiveStreamKey] = useState<string | null>(null);
  const [inFlight, setInFlight] = useState<InFlightTurn | null>(null);
  const [loadingThread, setLoadingThread] = useState(false);
  const [justDonePulse, setJustDonePulse] = useState(false);
  const [draftRestore, setDraftRestore] = useState<{ text: string; chips: AttachedChip[]; nonce: number } | null>(null);

  const turnsRef = useRef<ConversationTurn[]>(turns); turnsRef.current = turns;
  const inFlightRef = useRef(false);
  const inFlightStateRef = useRef<InFlightTurn | null>(null); inFlightStateRef.current = inFlight;
  const activeStreamKeyRef = useRef<string | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const sessionGenRef = useRef(1); const dispatchGenRef = useRef(1); const historyLoadGenRef = useRef(1);
  const conversationIdRef = useRef<string | undefined>(undefined);
  const stateRef = useRef(p); stateRef.current = p;

  const sessionThreads = useMemo<SessionThreadSummary[]>(
    () => mergeSessionThreads(p.store.persistedThreads, localThreads),
    [localThreads, p.store.persistedThreads],
  );

  const clearActiveStream = useCallback(() => {
    streamAbortRef.current?.abort(); streamAbortRef.current = null;
    if (activeStreamKeyRef.current) { useStreamStore.getState().clearStream(activeStreamKeyRef.current); activeStreamKeyRef.current = null; }
    setActiveStreamKey(null);
  }, []);

  useEffect(() => () => { clearActiveStream(); }, [clearActiveStream]);
  useEffect(() => {
    if (!justDonePulse) return;
    const t = window.setTimeout(() => setJustDonePulse(false), 1500);
    return () => window.clearTimeout(t);
  }, [justDonePulse]);

  const resetThreadState = useCallback((opts?: { clearLocalThreads?: boolean; keepTurns?: boolean }) => {
    clearActiveStream();
    sessionGenRef.current += 1; historyLoadGenRef.current += 1; inFlightRef.current = false;
    setInFlight(null); setLoadingThread(false);
    if (!opts?.keepTurns) { conversationIdRef.current = undefined; setDraftRestore(null); setTurns([]); setActiveSessionId(null); }
    if (opts?.clearLocalThreads) setLocalThreads([]);
  }, [clearActiveStream]);

  const clearDraftRestore = useCallback(() => setDraftRestore(null), []);

  const sendPrompt = useCallback(async (
    rawText: string,
    chips: AttachedChip[] = [],
    opts?: { overridePersona?: Persona; overrideSpaceId?: string | null; restoreFocus?: boolean; thinkingEffort?: string },
  ): Promise<boolean> => {
    const cur = stateRef.current;
    if (inFlightRef.current) return false;
    if (cur.store.daemonState !== "ready") { cur.setToast(cur.store.daemonError ?? "本地宿主未就绪，草稿已保留"); return false; }

    const { cleaned, redactedCount } = redactAllSecrets(rawText);
    const safeText = redactedCount > 0 ? cleaned : rawText;
    if (redactedCount > 0) cur.setToast("已于发送边界拦截并脱敏明文凭据");

    const wasFresh = cur.activeView === "home" && turnsRef.current.length === 0 && !inFlightRef.current;
    const speaker = opts?.overridePersona ?? cur.persona;
    const scopeId = opts && "overrideSpaceId" in opts
      ? (opts.overrideSpaceId ?? null)
      : wasFresh || cur.activeView !== "home" ? cur.activeSpaceId : cur.threadSpaceId;
    if (!cur.store.isPersonaAllowedInSpace(speaker.id, scopeId)) { cur.setToast(`「${speaker.name}」未授权参与当前空间，已阻止发送`); return false; }

    const prepared = prepareLiveTurnInput({
      prompt: safeText, chips, spaceId: scopeId, notesBySpace: cur.store.notesBySpace, spaces: cur.store.spaces, speaker, bots: cur.store.bots,
    });
    if (!prepared.ok) { cur.setToast(prepared.error); return false; }

    inFlightRef.current = true; historyLoadGenRef.current += 1;
    const myGen = sessionGenRef.current; const myDispatch = ++dispatchGenRef.current; const startedAtMs = Date.now();
    const prevView = cur.activeView; const prevSessionId = activeSessionId;
    const streamKey = prevSessionId ?? `pending-${startedAtMs}`;
    streamAbortRef.current?.abort();
    const abortCtrl = new AbortController();
    streamAbortRef.current = abortCtrl; activeStreamKeyRef.current = streamKey;

    const userTurn: ConversationTurn = {
      id: `u-${startedAtMs}-${Math.random().toString(36).slice(2, 5)}`,
      role: "user", text: prepared.effectivePrompt, chips: chips.length > 0 ? chips : undefined, createdAtMs: startedAtMs,
    };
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

    const res = await dispatchLiveTurn({
      prompt: safeText, chips, notesBySpace: cur.store.notesBySpace, spaces: cur.store.spaces, speaker,
      spaceId: scopeId, bots: cur.store.bots, conversationId: conversationIdRef.current,
      thinkingEffort: opts?.thinkingEffort, streamKey, signal: abortCtrl.signal,
    });
    if (sessionGenRef.current !== myGen || dispatchGenRef.current !== myDispatch) { useStreamStore.getState().clearStream(streamKey); return false; }
    if (streamAbortRef.current === abortCtrl) streamAbortRef.current = null;
    if (activeStreamKeyRef.current === streamKey) activeStreamKeyRef.current = null;
    inFlightRef.current = false; dispatchGenRef.current += 1;
    useStreamStore.getState().clearStream(streamKey); setActiveStreamKey(null); setInFlight(null);

    if (!res.ok) {
      setTurns((prev) => prev.filter((t) => t.id !== userTurn.id));
      if (!prevSessionId) setActiveSessionId(null);
      if (prevView === "space") cur.setActiveView("space");
      setDraftRestore({ text: safeText, chips, nonce: Date.now() });
      cur.setToast(`宿主响应失败：${res.error}（草稿已保留）`);
      return false;
    }
    const resolvedConvId = res.conversationId ?? conversationIdRef.current;
    if (resolvedConvId) conversationIdRef.current = resolvedConvId;
    const botIdForScope = speaker.isRole ? (speaker.botId ?? speaker.id) : null;
    const canonicalSessionId = scopeId && resolvedConvId
      ? `space:${scopeId}:${resolvedConvId}`
      : botIdForScope && resolvedConvId ? `bot:${botIdForScope}:${resolvedConvId}` : (prevSessionId ?? `sess-${startedAtMs}`);
    setActiveSessionId(canonicalSessionId);
    if (res.autoAttachedBot) cur.setToast(`已零门槛将「${res.attachedBotName ?? "协作者"}」挂载至当前空间`);
    if (res.turn.liveMode === "model") setJustDonePulse(true);
    playSoundCue("done");

    const baseTurns = turnsRef.current.some((t) => t.id === userTurn.id) ? turnsRef.current : [...turnsRef.current, userTurn];
    const nextTurns = [...baseTurns, res.turn];
    setTurns(nextTurns);
    if (!scopeId && !botIdForScope) setLocalThreads((prev) => upsertLocalThreadEntry(prev, { id: canonicalSessionId, promptText: prepared.effectivePrompt, speaker, turns: nextTurns }));
    if (res.autoAttachedBot) void cur.store.refreshFromDaemon();
    else if (scopeId || botIdForScope) void cur.store.refreshSlices(["threads", "spend", "memories"], scopeId ? [scopeId] : undefined);
    if (opts?.restoreFocus) window.requestAnimationFrame(() => cur.bumpFocusTrigger());
    return true;
  }, [activeSessionId]);

  const sendPromptRef = useRef(sendPrompt); sendPromptRef.current = sendPrompt;

  const stopGeneration = useCallback(() => {
    if (!inFlightRef.current) return;
    const key = activeStreamKeyRef.current; const curFlight = inFlightStateRef.current;
    const partial = curFlight ? buildAbortedPartialTurn(key ? useStreamStore.getState().buffers[key] : undefined, curFlight) : null;
    dispatchGenRef.current += 1; inFlightRef.current = false; inFlightStateRef.current = null;
    clearActiveStream(); setInFlight(null);
    if (partial) setTurns((prev) => [...prev, partial]);
    stateRef.current.setToast("已停止生成");
  }, [clearActiveStream]);

  const retryTurn = useCallback((agentTurnId: string, thinkingEffort?: string) => {
    if (inFlightRef.current) return;
    const target = findUserPromptForRetry(turnsRef.current, agentTurnId);
    if (!target) { stateRef.current.setToast("未找到可重新生成的对应提问"); return; }
    void sendPromptRef.current(target.text, target.chips, { restoreFocus: true, thinkingEffort });
  }, []);

  const handleSelectSessionThread = useCallback(async (thread: SessionThreadSummary) => {
    const cur = stateRef.current; clearActiveStream();
    const myGen = ++sessionGenRef.current; const myHistGen = ++historyLoadGenRef.current;
    inFlightRef.current = false; conversationIdRef.current = thread.conversationId;
    setInFlight(null); setDraftRestore(null);
    cur.setActiveSpaceId(thread.spaceId); cur.setThreadSpaceId(thread.spaceId);
    cur.setPersonaState(thread.persona); setActiveSessionId(thread.id);
    cur.setActiveView(thread.spaceId ? "space" : "home"); cur.setNavSheetOpen(false);
    cur.bumpSessionKey(); cur.bumpSpaceResetNonce();
    if (!thread.persisted || !thread.conversationId) { setLoadingThread(false); setTurns(thread.turns); return; }
    setTurns([]); setLoadingThread(true);
    try {
      const loaded = await loadPersistedThreadTurns(thread, cur.store.bots);
      if (shouldCommitHistoryLoad(myGen, sessionGenRef.current, myHistGen, historyLoadGenRef.current)) { setTurns(loaded); setLoadingThread(false); }
    } catch (err) {
      if (shouldCommitHistoryLoad(myGen, sessionGenRef.current, myHistGen, historyLoadGenRef.current)) { setLoadingThread(false); cur.setToast(`加载历史对话失败：${err instanceof Error ? err.message : "未知错误"}`); }
    }
  }, [clearActiveStream]);

  const handleDeleteSessionThread = useCallback(async (thread: SessionThreadSummary) => {
    const cur = stateRef.current;
    if (!thread.persisted) {
      setLocalThreads((prev) => prev.filter((x) => x.id !== thread.id));
      if (activeSessionId === thread.id) cur.startFreshSessionRef.current({ preserveSpace: true });
      return;
    }
    const res = await cur.store.deleteConversation(thread); cur.setToast(res.message);
    if (res.ok && activeSessionId === thread.id) cur.startFreshSessionRef.current({ preserveSpace: true });
  }, [activeSessionId]);

  const launchCompareSession = useCallback((docs: [CompareDocInput, CompareDocInput]) => {
    const prompt = buildCompareDocsPrompt(docs);
    stateRef.current.startFreshSessionRef.current({ nextSpaceId: docs[0].spaceId, nextPersona: MAIN_BRAIN_PERSONA });
    window.requestAnimationFrame(() => void sendPromptRef.current(prompt, [], { overridePersona: MAIN_BRAIN_PERSONA, overrideSpaceId: docs[0].spaceId }));
  }, []);

  return {
    turns, sessionThreads, activeSessionId, activeStreamKey, inFlight, loadingThread, justDonePulse,
    draftRestore, clearDraftRestore, clearActiveStream, resetThreadState,
    sendPrompt, stopGeneration, retryTurn, handleSelectSessionThread, handleDeleteSessionThread, launchCompareSession,
  };
}
