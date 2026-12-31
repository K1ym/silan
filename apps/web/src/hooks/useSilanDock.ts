import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DaemonEvent, WorkspaceConversationSummary, WorkspaceGrantDecision } from "@silan/contracts";
import type {
  ApprovalGrantDecision, SilanDockMode, SilanDockReceipt, SilanDockTask,
  SilanDockTurn, SilanLiveStatus, SilanThinkingEffort,
} from "@silan/ui";
import {
  applyStreamEventToAssistantTurn, buildFiberResumeOutcome, buildTurnExecutionReceipt,
  buildWorkspaceGrantDecision, cleanConversationPreviewTitle, fiberDetailToApproval,
  fileToAttachmentPayload, formatAttachmentSize, inferAttachmentKindFromFile,
  loadConversationTitleOverrides, parseRealtimeCollaborationSubAgent, persistedTurnsToDockTurns,
  resolvePersistedAnchorTurnId, saveConversationTitleOverrides, upsertDockSubAgent,
  type DockAttachmentChip, type SilanDockApprovalDetail,
} from "../lib/dock-context.ts";
import {
  SilanApiError, deriveSubAgentFromToolStep, silanApi,
  type ExtendedTurnStreamEvent, type RuntimeTurnAttachmentPayload,
} from "../transport/api.ts";

export type { SilanDockApprovalDetail };

interface PendingDockAttachment extends DockAttachmentChip {
  readonly payload?: RuntimeTurnAttachmentPayload;
}

interface RunPromptExecutionOptions {
  readonly baseTurns?: readonly SilanDockTurn[];
  readonly preserveUserTurn?: boolean;
  readonly targetUserTurnRenderKey?: string;
  readonly overrideProviderId?: string;
  readonly overrideModelId?: string;
}

export interface DecideApprovalOptions {
  readonly reason?: string;
  readonly continueRun?: boolean;
  readonly grantDecision?: WorkspaceGrantDecision;
}

export interface UseSilanDockOptions {
  readonly activeSpaceId: string | null;
  readonly usePersonalGlobalChat?: boolean;
  readonly authReady?: boolean;
  readonly defaultThinkingEffort?: SilanThinkingEffort;
  readonly contextLabel: string | null;
  readonly contextPromptPrefix?: string | null;
  readonly resolveModelLabel?: (raw?: string) => string | undefined;
  readonly onArtifactsChanged: (noteIds: readonly string[]) => Promise<void>;
  readonly onToast: (msg: string) => void;
}

export function useSilanDock({
  activeSpaceId,
  usePersonalGlobalChat = false,
  authReady = true,
  defaultThinkingEffort,
  contextLabel,
  contextPromptPrefix,
  resolveModelLabel,
  onArtifactsChanged,
  onToast,
}: UseSilanDockOptions) {
  const [mode, setMode] = useState<SilanDockMode>("sheet");
  const [status, setStatus] = useState<SilanLiveStatus>("idle");
  const [statusSummary, setStatusSummary] = useState<string | undefined>(undefined);
  const [contextAttached, setContextAttached] = useState(true);
  const [draft, setDraft] = useState("");
  const [selectedProviderId, setSelectedProviderId] = useState<string>("");
  const [selectedModelId, setSelectedModelId] = useState<string>("");
  const [thinkingEffort, setThinkingEffort] = useState<SilanThinkingEffort>(
    defaultThinkingEffort ?? "medium",
  );
  const [pendingAttachments, setPendingAttachments] = useState<PendingDockAttachment[]>([]);
  const [globalConversations, setGlobalConversations] = useState<WorkspaceConversationSummary[]>([]);
  const [spaceConversations, setSpaceConversations] = useState<WorkspaceConversationSummary[]>([]);
  const [titleOverrides, setTitleOverrides] = useState<Record<string, string>>(loadConversationTitleOverrides);
  const [firstTurnTitles, setFirstTurnTitles] = useState<Record<string, string>>({});
  const [activeConversationId, setActiveConversationId] = useState<string | undefined>(undefined);
  const [turns, setTurns] = useState<SilanDockTurn[]>([]);
  const [tasks, setTasks] = useState<SilanDockTask[]>([]);
  const [activeApproval, setActiveApproval] = useState<SilanDockApprovalDetail | null>(null);
  const [latestReceipt, setLatestReceipt] = useState<SilanDockReceipt | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const primarySpaceKey = usePersonalGlobalChat ? "personal" : activeSpaceId;
  const fallbackSpaceIdRef = useRef<string | null>(activeSpaceId);
  fallbackSpaceIdRef.current = activeSpaceId;

  const resolvedSpaceIdRef = useRef<string | null>(primarySpaceKey);
  const convSpaceMapRef = useRef<Map<string, string>>(new Map());
  const abortRef = useRef<AbortController | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const latestBatchIdRef = useRef<string | null>(null);
  const loadSeqRef = useRef(0);
  const resolveModelLabelRef = useRef(resolveModelLabel);
  resolveModelLabelRef.current = resolveModelLabel;

  useEffect(() => {
    if (defaultThinkingEffort) setThinkingEffort(defaultThinkingEffort);
  }, [defaultThinkingEffort]);

  const baseConversations =
    globalConversations.length > 0 || primarySpaceKey === "personal"
      ? globalConversations
      : spaceConversations;

  const conversations = useMemo(
    () =>
      baseConversations.map((c) => {
        const custom = titleOverrides[c.conversationId];
        if (custom) return { ...c, preview: custom };
        const initialTitle = firstTurnTitles[c.conversationId];
        const cleaned = cleanConversationPreviewTitle(initialTitle ?? c.preview);
        return cleaned && cleaned !== c.preview ? { ...c, preview: cleaned } : c;
      }),
    [baseConversations, firstTurnTitles, titleOverrides],
  );

  const conversationsRef = useRef<WorkspaceConversationSummary[]>(conversations);
  conversationsRef.current = conversations;

  const registerConvSpace = useCallback(
    (spaceId: string, list: readonly WorkspaceConversationSummary[]) => {
      for (const item of list) convSpaceMapRef.current.set(item.conversationId, spaceId);
      if (list.length > 0) {
        setFirstTurnTitles((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const item of list) {
            if (!(item.conversationId in next)) {
              const cleaned = cleanConversationPreviewTitle(item.preview).slice(0, 60);
              if (cleaned) {
                next[item.conversationId] = cleaned;
                changed = true;
              }
            }
          }
          return changed ? next : prev;
        });
      }
    },
    [],
  );

  const hydrateConversation = useCallback(async (spaceId: string, convId: string, seq: number) => {
    const turnsRes = await silanApi.listTurns(spaceId, convId, { includeRecovery: true });
    if (loadSeqRef.current !== seq || resolvedSpaceIdRef.current !== spaceId) return;

    const sortedTurns = [...(turnsRes.turns ?? [])].sort((a, b) => a.createdAtMs - b.createdAtMs);
    if (sortedTurns.length >= 2) {
      const firstClean = cleanConversationPreviewTitle(sortedTurns[0]!.userPrompt).slice(0, 60);
      const latestClean = cleanConversationPreviewTitle(sortedTurns[sortedTurns.length - 1]!.userPrompt).slice(0, 60);
      if (firstClean && firstClean !== latestClean) {
        setFirstTurnTitles((prev) =>
          !prev[convId] || prev[convId] === latestClean ? { ...prev, [convId]: firstClean } : prev,
        );
      }
    }
    let recoveryTurnId: string | undefined;
    let recoveryHint = turnsRes.recovery ?? null;
    for (let i = sortedTurns.length - 1; i >= 0; i -= 1) {
      if (sortedTurns[i]!.recovery?.suspendedFiberId) {
        recoveryHint = sortedTurns[i]!.recovery!;
        recoveryTurnId = sortedTurns[i]!.id;
        break;
      }
    }

    let recoveredApproval: SilanDockApprovalDetail | null = null;
    if (recoveryHint?.suspendedFiberId) {
      latestBatchIdRef.current = recoveryHint.batchId;
      try {
        const detail = await silanApi.getFiberDetail(spaceId, recoveryHint.suspendedFiberId);
        if (loadSeqRef.current !== seq || resolvedSpaceIdRef.current !== spaceId) return;
        if (detail.status === "suspended") recoveredApproval = fiberDetailToApproval(detail);
      } catch (err) {
        if (loadSeqRef.current !== seq || resolvedSpaceIdRef.current !== spaceId) return;
        setError(err instanceof Error ? err.message : "无法读取待确认操作详情");
      }
    }

    setActiveConversationId(convId);
    setTurns(
      persistedTurnsToDockTurns(
        sortedTurns,
        resolveModelLabelRef.current,
        recoveredApproval ? { turnId: recoveryTurnId, approval: recoveredApproval } : null,
      ),
    );
    setActiveApproval(recoveredApproval);
    setLatestReceipt(null);
    setStatus(recoveredApproval ? "waiting" : "idle");
    setStatusSummary(recoveredApproval ? "有操作待确认" : undefined);
  }, []);

  const refreshConversations = useCallback(async () => {
    const spaceId = resolvedSpaceIdRef.current;
    if (!spaceId) return;
    try {
      const res = await silanApi.listConversations(spaceId);
      const list = res.conversations ?? [];
      registerConvSpace(spaceId, list);
      if (spaceId === "personal") setGlobalConversations(list);
      else if (resolvedSpaceIdRef.current === spaceId) setSpaceConversations(list);
    } catch (err) {
      if (resolvedSpaceIdRef.current !== spaceId) return;
      setError(err instanceof Error ? err.message : "无法读取对话列表");
    }
  }, [registerConvSpace]);

  useEffect(() => {
    if (!authReady || primarySpaceKey === "personal") return;
    let active = true;
    void silanApi
      .listConversations("personal")
      .then((res) => {
        if (!active) return;
        const list = res.conversations ?? [];
        registerConvSpace("personal", list);
        if (list.length > 0) setGlobalConversations(list);
      })
      .catch(() => {
        // Fallback cleanly to spaceConversations on space-only mock harnesses
      });
    return () => {
      active = false;
    };
  }, [authReady, primarySpaceKey, registerConvSpace]);

  useEffect(() => {
    const seq = ++loadSeqRef.current;
    abortRef.current?.abort();
    abortRef.current = null;
    activeRunIdRef.current = null;
    latestBatchIdRef.current = null;
    resolvedSpaceIdRef.current = primarySpaceKey;

    if (primarySpaceKey !== "personal") setSpaceConversations([]);
    setActiveConversationId(undefined);
    setTurns([]);
    setActiveApproval(null);
    setLatestReceipt(null);
    setStatus("idle");
    setStatusSummary(undefined);
    setError(null);

    if (!authReady || !primarySpaceKey) {
      setLoadingHistory(false);
      return;
    }

    setLoadingHistory(true);
    void (async () => {
      let targetSpace = primarySpaceKey;
      let usedPersonalFallback = false;
      try {
        let res: { spaceId: string; conversations: WorkspaceConversationSummary[] };
        try {
          res = await silanApi.listConversations(targetSpace);
        } catch (err) {
          const fallback = fallbackSpaceIdRef.current;
          if (targetSpace === "personal" && fallback && fallback !== "personal") {
            targetSpace = fallback;
            usedPersonalFallback = true;
            resolvedSpaceIdRef.current = fallback;
            res = await silanApi.listConversations(fallback);
          } else if (targetSpace === "personal") {
            res = { spaceId: "personal", conversations: [] };
          } else {
            throw err;
          }
        }
        if (loadSeqRef.current !== seq || resolvedSpaceIdRef.current !== targetSpace) return;
        const list = res.conversations ?? [];
        registerConvSpace(targetSpace, list);
        if (targetSpace === "personal") setGlobalConversations(list);
        else {
          setSpaceConversations(list);
          if (usedPersonalFallback) setGlobalConversations(list);
        }
        if (list.length > 0) await hydrateConversation(targetSpace, list[0]!.conversationId, seq);
      } catch (err) {
        if (loadSeqRef.current !== seq) return;
        setError(err instanceof Error ? err.message : "加载对话记录失败");
      } finally {
        if (loadSeqRef.current === seq) setLoadingHistory(false);
      }
    })();
  }, [authReady, hydrateConversation, primarySpaceKey, registerConvSpace]);

  const selectConversation = useCallback(
    async (convId: string) => {
      const owningSpace =
        convSpaceMapRef.current.get(convId) ?? resolvedSpaceIdRef.current ?? fallbackSpaceIdRef.current ?? "personal";
      resolvedSpaceIdRef.current = owningSpace;
      abortRef.current?.abort();
      abortRef.current = null;
      activeRunIdRef.current = null;
      const seq = ++loadSeqRef.current;
      setLoadingHistory(true);
      setError(null);
      try {
        await hydrateConversation(owningSpace, convId, seq);
      } catch (err) {
        if (loadSeqRef.current === seq) {
          const msg = err instanceof Error ? err.message : "切换对话失败";
          setError(msg);
          onToast(`切换对话失败：${msg}`);
        }
      } finally {
        if (loadSeqRef.current === seq) setLoadingHistory(false);
      }
    },
    [hydrateConversation, onToast],
  );

  const deleteConversation = useCallback(
    async (convId: string) => {
      const owningSpace =
        convSpaceMapRef.current.get(convId) ?? resolvedSpaceIdRef.current ?? fallbackSpaceIdRef.current ?? "personal";
      setBusyAction(true);
      setError(null);
      try {
        await silanApi.deleteConversation(owningSpace, convId);
        convSpaceMapRef.current.delete(convId);
        setGlobalConversations((prev) => prev.filter((c) => c.conversationId !== convId));
        setSpaceConversations((prev) => prev.filter((c) => c.conversationId !== convId));
        setTitleOverrides((prev) => {
          if (!(convId in prev)) return prev;
          const next = { ...prev };
          delete next[convId];
          saveConversationTitleOverrides(next);
          return next;
        });
        setFirstTurnTitles((prev) => {
          if (!(convId in prev)) return prev;
          const next = { ...prev };
          delete next[convId];
          return next;
        });

        const nextActive = conversationsRef.current.filter((c) => c.conversationId !== convId)[0];
        if (activeConversationId === convId) {
          if (nextActive) {
            const nextSpace = convSpaceMapRef.current.get(nextActive.conversationId) ?? owningSpace;
            resolvedSpaceIdRef.current = nextSpace;
            await hydrateConversation(nextSpace, nextActive.conversationId, ++loadSeqRef.current);
          } else {
            setActiveConversationId(undefined);
            setTurns([]);
            setActiveApproval(null);
            setLatestReceipt(null);
            setStatus("idle");
            setStatusSummary(undefined);
          }
        }
        onToast("已删除该对话");
      } catch (err) {
        const msg = err instanceof Error ? err.message : "删除对话失败";
        setError(msg);
        onToast(`删除对话失败：${msg}`);
      } finally {
        setBusyAction(false);
      }
    },
    [activeConversationId, hydrateConversation, onToast],
  );

  const attachFiles = useCallback(
    async (files: readonly File[]) => {
      for (const file of files.slice(0, 8)) {
        const attId = `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const sizeSummary = formatAttachmentSize(file.size);
        setPendingAttachments((prev) => [
          ...prev,
          { id: attId, filename: file.name, kind: inferAttachmentKindFromFile(file), status: "parsing", summary: sizeSummary },
        ]);

        try {
          const { kind, payload } = await fileToAttachmentPayload(file);
          let parsedSummary: string | undefined = sizeSummary;
          try {
            const parsed = await silanApi.parseAttachments([payload]);
            if (parsed.attachments[0]?.summary) parsedSummary = parsed.attachments[0].summary;
          } catch (err) {
            if (err instanceof SilanApiError && err.status === 400) throw err;
          }
          setPendingAttachments((prev) =>
            prev.map((item) => (item.id === attId ? { ...item, kind, status: "ready", summary: parsedSummary, payload } : item)),
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : "解析附件失败";
          setPendingAttachments((prev) =>
            prev.map((item) => (item.id === attId ? { ...item, status: "error", summary: "解析失败" } : item)),
          );
          onToast(`附件「${file.name}」无法解析：${msg}`);
        }
      }
    },
    [onToast],
  );

  const removeAttachment = useCallback((attachmentId: string) => {
    setPendingAttachments((prev) => prev.filter((a) => a.id !== attachmentId));
  }, []);

  const fetchAndBuildApproval = useCallback(async (spaceId: string, fiberId: string): Promise<SilanDockApprovalDetail> => {
    try {
      const detail = await silanApi.getFiberDetail(spaceId, fiberId);
      if (detail.batchId) latestBatchIdRef.current = detail.batchId;
      return fiberDetailToApproval(detail);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "无法获取待确认操作详情";
      setError(errMsg);
      return {
        id: fiberId,
        title: "操作需要你确认",
        summary: `无法读取详细改动内容（${errMsg}）`,
        scopeText: "请刷新后核对再确认",
        status: "unknown",
      };
    }
  }, []);

  const executePromptTurn = useCallback(
    async (rawText: string, options?: RunPromptExecutionOptions) => {
      const readyAttachments = pendingAttachments.filter(
        (a): a is PendingDockAttachment & { readonly payload: RuntimeTurnAttachmentPayload } =>
          a.status === "ready" && Boolean(a.payload),
      );
      const promptText = rawText.trim() || (readyAttachments.length > 0 ? "请阅读并分析所附文件" : "");
      if (!promptText) return;

      let turnSpaceId = resolvedSpaceIdRef.current ?? fallbackSpaceIdRef.current ?? "personal";
      resolvedSpaceIdRef.current = turnSpaceId;

      const effectiveProviderId =
        options?.overrideProviderId !== undefined ? options.overrideProviderId : selectedProviderId;
      const effectiveModelId =
        options?.overrideModelId !== undefined ? options.overrideModelId : selectedModelId;
      const fullPrompt =
        contextAttached && contextPromptPrefix ? `${contextPromptPrefix}\n\n${promptText}` : promptText;

      const nowSlug = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
      const userTurnId = `u_${nowSlug}`;
      const assistantTurnId = `a_${nowSlug}`;
      const taskId = `tsk_${nowSlug}`;
      const attachmentNames = readyAttachments.map((a) => a.filename);
      const attachmentPayloads = readyAttachments.map((a) => a.payload);

      setError(null);
      if (!options?.baseTurns) {
        setDraft("");
        setPendingAttachments([]);
      }

      const emptyAssistant: SilanDockTurn = {
        id: assistantTurnId,
        renderKey: assistantTurnId,
        role: "assistant",
        content: "",
        thinking: "",
        thinkingStreaming: false,
        toolCalls: [],
        subAgents: [],
      };
      const appended: SilanDockTurn[] = options?.preserveUserTurn
        ? [emptyAssistant]
        : [
            {
              id: userTurnId,
              renderKey: userTurnId,
              role: "user",
              content: promptText,
              ...(attachmentNames.length > 0 ? { attachmentNames } : {}),
            },
            emptyAssistant,
          ];

      const cleanDisplayPrompt = cleanConversationPreviewTitle(promptText) || promptText;
      const isInitialTopicTurn =
        !activeConversationId ||
        (options?.baseTurns !== undefined &&
          (options.preserveUserTurn
            ? options.baseTurns.length <= 1
            : options.baseTurns.length === 0));

      setTurns((prev) => [...(options?.baseTurns ?? prev), ...appended]);
      setStatus("running");
      setStatusSummary(cleanDisplayPrompt.slice(0, 18));
      setActiveApproval(null);
      setTasks((prev) => [
        {
          id: taskId,
          title: cleanDisplayPrompt.slice(0, 32),
          status: "running",
          deviceLabel: "本机",
          costLabel: "计费中…",
          detail: contextAttached && contextLabel ? `上下文：${contextLabel}` : "个人对话",
        },
        ...prev,
      ]);
      setMode((cur) => (cur === "sheet" ? "pill" : cur));

      const controller = new AbortController();
      abortRef.current = controller;

      const updateAssistantTurn = (updater: (cur: SilanDockTurn) => SilanDockTurn) => {
        if (resolvedSpaceIdRef.current !== turnSpaceId) return;
        setTurns((prev) => prev.map((t) => ((t.renderKey ?? t.id) === assistantTurnId ? updater(t) : t)));
      };

      const handleStreamEvent = (ev: ExtendedTurnStreamEvent) => {
        if (resolvedSpaceIdRef.current !== turnSpaceId) return;
        if (ev.type === "meta") {
          if (ev.conversationId) {
            convSpaceMapRef.current.set(ev.conversationId, turnSpaceId);
            setActiveConversationId(ev.conversationId);
            if (isInitialTopicTurn && cleanDisplayPrompt) {
              const pinnedTitle = cleanDisplayPrompt.slice(0, 60);
              setFirstTurnTitles((prev) =>
                prev[ev.conversationId!] === pinnedTitle
                  ? prev
                  : { ...prev, [ev.conversationId!]: pinnedTitle },
              );
            }
          }
          if (ev.runId) activeRunIdRef.current = ev.runId;
        } else if (ev.type === "s2_status") {
          setStatusSummary(ev.detail.slice(0, 22));
          return;
        }
        updateAssistantTurn((cur) => applyStreamEventToAssistantTurn(cur, ev));
      };

      const executeTurnForSpace = (spaceIdToRun: string) =>
        silanApi.runTurn({
          spaceId: spaceIdToRun,
          conversationId: activeConversationId,
          prompt: fullPrompt,
          ...(effectiveProviderId ? { providerId: effectiveProviderId } : {}),
          ...(effectiveModelId ? { modelId: effectiveModelId } : {}),
          thinkingEffort,
          ...(attachmentPayloads.length > 0 ? { attachments: attachmentPayloads } : {}),
          signal: controller.signal,
          onStreamEvent: handleStreamEvent,
        });

      try {
        let res;
        try {
          res = await executeTurnForSpace(turnSpaceId);
        } catch (err) {
          const fallback = fallbackSpaceIdRef.current;
          if (
            turnSpaceId === "personal" &&
            fallback &&
            fallback !== "personal" &&
            !(err instanceof DOMException && err.name === "AbortError") &&
            (!(err instanceof SilanApiError) || err.status === 404 || err.status === 400)
          ) {
            turnSpaceId = fallback;
            resolvedSpaceIdRef.current = fallback;
            res = await executeTurnForSpace(fallback);
          } else {
            throw err;
          }
        }

        if (resolvedSpaceIdRef.current !== turnSpaceId) return;

        convSpaceMapRef.current.set(res.conversationId, turnSpaceId);
        setActiveConversationId(res.conversationId);
        if (isInitialTopicTurn && cleanDisplayPrompt) {
          const pinnedTitle = cleanDisplayPrompt.slice(0, 60);
          setFirstTurnTitles((prev) =>
            prev[res.conversationId] === pinnedTitle
              ? prev
              : { ...prev, [res.conversationId]: pinnedTitle },
          );
        }
        if (res.turnId) {
          const targetKey = options?.preserveUserTurn
            ? options.targetUserTurnRenderKey
            : userTurnId;
          if (targetKey) {
            setTurns((prev) =>
              prev.map((t) =>
                (t.renderKey ?? t.id) === targetKey ? { ...t, id: `${res.turnId}:user` } : t,
              ),
            );
          }
        }
        activeRunIdRef.current = res.runId ?? null;
        if (res.batchId) latestBatchIdRef.current = res.batchId;
        if (res.modifiedNoteIds.length > 0 || (res.touchedArtifacts?.length ?? 0) > 0) {
          await onArtifactsChanged(res.modifiedNoteIds);
        }

        let approval: SilanDockApprovalDetail | undefined;
        if (res.suspendedFiberId) {
          approval = await fetchAndBuildApproval(turnSpaceId, res.suspendedFiberId);
          if (resolvedSpaceIdRef.current !== turnSpaceId) return;
        }

        const receipt = buildTurnExecutionReceipt(res, turnSpaceId !== "personal" ? turnSpaceId : undefined);
        const displayCostLabel =
          res.costKnown && res.costUsd !== null && !res.isLocalFallback
            ? res.costLabel
            : res.isLocalFallback
              ? "未计费"
              : undefined;

        const derivedSubAgents = res.toolCalls
          .map((tc) =>
            deriveSubAgentFromToolStep(tc.callId, tc.toolName, tc.status, tc.arguments, tc.outputPreview, tc.durationMs),
          )
          .filter((x): x is NonNullable<typeof x> => x !== null);

        updateAssistantTurn((cur) => {
          let mergedSubAgents = [...(cur.subAgents ?? [])];
          for (const sub of derivedSubAgents) mergedSubAgents = upsertDockSubAgent(mergedSubAgents, sub);
          return {
            id: res.turnId ?? assistantTurnId,
            renderKey: cur.renderKey ?? assistantTurnId,
            role: "assistant",
            content: res.reply,
            thinking: res.thinking,
            thinkingStreaming: false,
            thinkingDurationMs: res.thinkingDurationMs,
            toolCalls: res.toolCalls,
            ...(mergedSubAgents.length > 0 ? { subAgents: mergedSubAgents } : {}),
            citations: res.citations,
            modelLabel: resolveModelLabel?.(res.modelLabel) ?? res.modelLabel,
            costLabel: displayCostLabel,
            approval,
            receipt: approval ? undefined : (receipt ?? undefined),
            isLocalFallback: res.isLocalFallback,
          };
        });

        const settledStatus = receipt ? receipt.status : "done";
        const settledHeadline = receipt?.headline;

        setTasks((prev) =>
          prev.map((t) =>
            t.id === taskId
              ? {
                  ...t,
                  status: approval ? "waiting" : settledStatus === "done" ? "done" : settledStatus,
                  costLabel: res.costLabel,
                  detail: approval ? approval.summary : (settledHeadline ?? "已完成"),
                }
              : t,
          ),
        );

        if (approval) {
          setActiveApproval(approval);
          setStatus("waiting");
          setStatusSummary("有操作待确认");
        } else {
          setLatestReceipt(receipt);
          setStatus(settledStatus);
          setStatusSummary(settledHeadline);
        }

        void refreshConversations();
      } catch (err) {
        if (resolvedSpaceIdRef.current !== turnSpaceId) return;
        const aborted = err instanceof DOMException && err.name === "AbortError";
        const msg = aborted
          ? "已按你的要求停止本次处理，原稿保持不变。"
          : err instanceof SilanApiError
            ? `请求未完成（${err.status}）：${err.message}`
            : "连接中断，本次处理未完成，原稿保持不变。";

        if (!aborted) setError(msg);
        const receipt: SilanDockReceipt = {
          id: `err_${Date.now().toString(36)}`,
          status: "interrupted",
          headline: aborted ? "已停止" : "未完成",
          detail: msg,
        };
        setLatestReceipt(receipt);
        setStatus("interrupted");
        setStatusSummary(aborted ? "已停止" : "未完成");
        updateAssistantTurn((t) => ({ ...t, thinkingStreaming: false, content: t.content || msg, receipt }));
        setTasks((prev) =>
          prev.map((t) => (t.id === taskId ? { ...t, status: "interrupted", costLabel: "未计费", detail: msg } : t)),
        );
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
      }
    },
    [
      activeConversationId,
      contextAttached,
      contextLabel,
      contextPromptPrefix,
      fetchAndBuildApproval,
      onArtifactsChanged,
      pendingAttachments,
      refreshConversations,
      resolveModelLabel,
      selectedModelId,
      selectedProviderId,
      thinkingEffort,
    ],
  );

  const submitPrompt = useCallback(async (rawText: string) => executePromptTurn(rawText), [executePromptTurn]);

  const applyRealtimeCollaborationEvent = useCallback((ev: DaemonEvent) => {
    const item = parseRealtimeCollaborationSubAgent(ev);
    if (!item) return;
    setTurns((prev) => {
      if (prev.length === 0) return prev;
      const lastIdx = prev.length - 1;
      const last = prev[lastIdx]!;
      if (last.role !== "assistant") return prev;
      const copy = [...prev];
      copy[lastIdx] = { ...last, subAgents: upsertDockSubAgent(last.subAgents, item) };
      return copy;
    });
  }, []);

  const steer = useCallback(
    async (instruction: string) => {
      const trimmed = instruction.trim();
      const spaceId = resolvedSpaceIdRef.current;
      if (!trimmed || !spaceId) return;
      if (!activeRunIdRef.current) {
        onToast("当前没有正在执行的任务，请直接发送新消息");
        return;
      }
      setDraft("");
      const steerId = `steer_${Date.now().toString(36)}`;
      setTurns((prev) => [...prev, { id: steerId, renderKey: steerId, role: "user", content: `更正：${trimmed}` }]);
      try {
        await silanApi.steerRun(spaceId, activeRunIdRef.current, trimmed);
        onToast("已向正在执行的任务送达更正");
      } catch (err) {
        const msg = err instanceof Error ? err.message : "无法送达更正";
        setError(msg);
        onToast(`更正未送达：${msg}`);
      }
    },
    [onToast],
  );

  const stop = useCallback(() => {
    abortRef.current?.abort();
    const spaceId = resolvedSpaceIdRef.current;
    if (spaceId && activeRunIdRef.current) {
      void silanApi.stopRun(spaceId, activeRunIdRef.current).catch((err) => {
        setError(err instanceof Error ? err.message : "停止任务失败");
      });
    }
    setStatus("interrupted");
    setStatusSummary("已停止");
  }, []);

  const decideApproval = useCallback(
    async (approvalId: string, approve: boolean, noteOrOpts?: string | DecideApprovalOptions) => {
      const spaceId = resolvedSpaceIdRef.current ?? fallbackSpaceIdRef.current;
      if (!spaceId) return;
      const opts: DecideApprovalOptions = typeof noteOrOpts === "string" ? { reason: noteOrOpts } : (noteOrOpts ?? {});

      setBusyAction(true);
      setError(null);
      try {
        const res = await silanApi.resumeFiber(spaceId, approvalId, {
          approved: approve,
          reason: opts.reason,
          continueRun: opts.continueRun,
          grantDecision: approve ? opts.grantDecision : undefined,
        });
        if (resolvedSpaceIdRef.current !== spaceId) return;

        if (res.batchId) latestBatchIdRef.current = res.batchId;
        if (res.resumedRunId) activeRunIdRef.current = res.resumedRunId;

        const { receipt, approvalStatus } = buildFiberResumeOutcome(
          approve,
          res,
          spaceId !== "personal" ? spaceId : undefined,
        );

        setTurns((prev) =>
          prev.map((t) =>
            t.approval?.id === approvalId
              ? {
                  ...t,
                  approval: { ...t.approval, status: approvalStatus },
                  ...(res.replyText ? { content: t.content ? `${t.content}\n\n${res.replyText}` : res.replyText } : {}),
                  receipt,
                }
              : t,
          ),
        );

        if (res.suspendedFiberId) {
          const nextApproval = await fetchAndBuildApproval(spaceId, res.suspendedFiberId);
          if (resolvedSpaceIdRef.current !== spaceId) return;
          setActiveApproval(nextApproval);
          setLatestReceipt(receipt);
          setStatus("waiting");
          setStatusSummary("有后续操作待确认");
        } else {
          setActiveApproval(null);
          setLatestReceipt(receipt);
          setStatus(receipt.status);
          setStatusSummary(receipt.headline);
        }

        await onArtifactsChanged((res.touchedNotes ?? []).map((n) => n.noteId));
      } catch (err) {
        const msg = err instanceof Error ? err.message : "未知错误";
        setError(msg);
        onToast(`确认提交失败：${msg}`);
      } finally {
        setBusyAction(false);
      }
    },
    [fetchAndBuildApproval, onArtifactsChanged, onToast],
  );

  const activeApprovalRef = useRef<SilanDockApprovalDetail | null>(activeApproval);
  activeApprovalRef.current = activeApproval;
  const turnsRef = useRef<SilanDockTurn[]>(turns);
  turnsRef.current = turns;

  const approveWithGrant = useCallback(
    async (approvalId: string, reason?: string, grantDecision?: ApprovalGrantDecision, continueRun = true) => {
      const targetDetail =
        (activeApprovalRef.current?.id === approvalId
          ? activeApprovalRef.current
          : (turnsRef.current.find((t) => t.approval?.id === approvalId)?.approval as
              | SilanDockApprovalDetail
              | undefined)) ?? null;
      await decideApproval(approvalId, true, {
        reason,
        continueRun,
        grantDecision: buildWorkspaceGrantDecision(targetDetail, grantDecision),
      });
    },
    [decideApproval],
  );

  const undoReceipt = useCallback(
    async (receiptId: string) => {
      const spaceId = resolvedSpaceIdRef.current ?? fallbackSpaceIdRef.current;
      if (!spaceId) return;
      const batchId = latestBatchIdRef.current ?? receiptId;
      setBusyAction(true);
      setError(null);
      try {
        await silanApi.undoBatch(spaceId, batchId);
        await onArtifactsChanged([]);
        setStatus("idle");
        setStatusSummary(undefined);
        setLatestReceipt(null);
        onToast("已撤回本次改动，后续手改保持原样");
      } catch (err) {
        const msg = err instanceof Error ? err.message : "当前改动不支持批量撤回";
        setError(msg);
        onToast(`撤回失败：${msg}`);
      } finally {
        setBusyAction(false);
      }
    },
    [onArtifactsChanged, onToast],
  );

  const startNewConversation = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    loadSeqRef.current += 1;
    setActiveConversationId(undefined);
    setTurns([]);
    setActiveApproval(null);
    setLatestReceipt(null);
    setStatus("idle");
    setStatusSummary(undefined);
    setError(null);
    activeRunIdRef.current = null;
    latestBatchIdRef.current = null;
  }, []);

  const askAboutSelection = useCallback((promptPrefix: string) => {
    setDraft(promptPrefix);
    setMode("sheet");
  }, []);

  const renameConversation = useCallback(async (convId: string, nextTitle: string) => {
    const trimmed = nextTitle.trim();
    if (!trimmed || !convId) return;
    setTitleOverrides((prev) => {
      const next = { ...prev, [convId]: trimmed };
      saveConversationTitleOverrides(next);
      return next;
    });
    setGlobalConversations((prev) => prev.map((c) => (c.conversationId === convId ? { ...c, preview: trimmed } : c)));
    setSpaceConversations((prev) => prev.map((c) => (c.conversationId === convId ? { ...c, preview: trimmed } : c)));
  }, []);

  const truncatePersistedTail = useCallback(
    async (slice: readonly SilanDockTurn[]) => {
      const anchorTurnId = resolvePersistedAnchorTurnId(slice);
      if (!activeConversationId || !anchorTurnId) return;
      const targetSpace =
        convSpaceMapRef.current.get(activeConversationId) ??
        resolvedSpaceIdRef.current ??
        fallbackSpaceIdRef.current ??
        "personal";
      await silanApi.truncateConversationTurns(targetSpace, activeConversationId, anchorTurnId).catch(() => undefined);
    },
    [activeConversationId],
  );

  const editAndResendTurn = useCallback(
    async (turnId: string, nextContent: string) => {
      const trimmed = nextContent.trim();
      if (!trimmed) return;
      abortRef.current?.abort();
      abortRef.current = null;
      const curTurns = turnsRef.current;
      const cutIdx = curTurns.findIndex((t) => t.id === turnId || t.renderKey === turnId);
      const baseTurns = cutIdx >= 0 ? curTurns.slice(0, cutIdx) : curTurns;
      if (cutIdx >= 0) await truncatePersistedTail(curTurns.slice(cutIdx));
      await executePromptTurn(trimmed, { baseTurns });
    },
    [executePromptTurn, truncatePersistedTail],
  );

  const regenerateTurn = useCallback(
    async (turnId: string, overrideProviderId?: string, overrideModelId?: string) => {
      abortRef.current?.abort();
      abortRef.current = null;
      if (overrideProviderId !== undefined) setSelectedProviderId(overrideProviderId);
      if (overrideModelId !== undefined) setSelectedModelId(overrideModelId);

      const curTurns = turnsRef.current;
      const targetIdx = curTurns.findIndex((t) => t.id === turnId || t.renderKey === turnId);
      const searchStart = targetIdx >= 0 ? targetIdx : curTurns.length - 1;
      let userIdx = -1;
      for (let i = searchStart; i >= 0; i -= 1) {
        if (curTurns[i]?.role === "user") {
          userIdx = i;
          break;
        }
      }
      if (userIdx === -1 || !curTurns[userIdx]!.content.trim()) return;

      const targetUserTurn = curTurns[userIdx]!;
      await truncatePersistedTail(curTurns.slice(userIdx));
      await executePromptTurn(targetUserTurn.content, {
        baseTurns: curTurns.slice(0, userIdx + 1),
        preserveUserTurn: true,
        targetUserTurnRenderKey: targetUserTurn.renderKey ?? targetUserTurn.id,
        overrideProviderId,
        overrideModelId,
      });
    },
    [executePromptTurn, truncatePersistedTail],
  );

  return {
    mode, setMode, status, statusSummary, contextAttached,
    toggleContext: () => setContextAttached((v) => !v),
    draft, setDraft, selectedProviderId, setSelectedProviderId,
    selectedModelId, setSelectedModelId, thinkingEffort, setThinkingEffort,
    attachments: pendingAttachments as readonly DockAttachmentChip[],
    attachFiles, removeAttachment, conversations, activeConversationId,
    selectConversation, startNewConversation, deleteConversation, renameConversation,
    refreshConversations, loadingHistory, error, turns, tasks, activeApproval,
    latestReceipt, busyAction, submitPrompt, editAndResendTurn, regenerateTurn,
    applyRealtimeCollaborationEvent, steer, stop, decideApproval, approveWithGrant,
    undoReceipt, clearConversation: startNewConversation, askAboutSelection,
  };
}
