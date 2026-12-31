import { useCallback, useEffect, useRef, useState } from "react";
import type {
  DaemonEvent,
  WorkspaceConversationSummary,
  WorkspaceGrantDecision,
} from "@silan/contracts";
import type {
  ApprovalGrantDecision,
  SilanDockMode,
  SilanDockReceipt,
  SilanDockTask,
  SilanDockTurn,
  SilanLiveStatus,
  SilanThinkingEffort,
} from "@silan/ui";
import {
  buildFiberResumeOutcome,
  buildTurnExecutionReceipt,
  buildWorkspaceGrantDecision,
  fiberDetailToApproval,
  fileToAttachmentPayload,
  formatAttachmentSize,
  inferAttachmentKindFromFile,
  parseRealtimeCollaborationSubAgent,
  persistedTurnsToDockTurns,
  upsertDockSubAgent,
  upsertDockToolStep,
  type DockAttachmentChip,
  type SilanDockApprovalDetail,
} from "../lib/dock-context.ts";
import {
  SilanApiError,
  deriveSubAgentFromToolStep,
  silanApi,
  type ExtendedTurnStreamEvent,
  type RuntimeTurnAttachmentPayload,
} from "../transport/api.ts";

export type { SilanDockApprovalDetail };

interface PendingDockAttachment extends DockAttachmentChip {
  readonly payload?: RuntimeTurnAttachmentPayload;
}

export interface DecideApprovalOptions {
  readonly reason?: string;
  readonly continueRun?: boolean;
  readonly grantDecision?: WorkspaceGrantDecision;
}

export interface UseSilanDockOptions {
  readonly activeSpaceId: string | null;
  readonly usePersonalGlobalChat?: boolean;
  /** Gate initial `/conversations` fetch until desktop bootstrap auth exchange completes (`0` startup 401s). */
  readonly authReady?: boolean;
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
  const [thinkingEffort, setThinkingEffort] = useState<SilanThinkingEffort>("medium");
  const [pendingAttachments, setPendingAttachments] = useState<PendingDockAttachment[]>([]);
  const [conversations, setConversations] = useState<WorkspaceConversationSummary[]>([]);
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
  const abortRef = useRef<AbortController | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const latestBatchIdRef = useRef<string | null>(null);
  const conversationsRef = useRef<WorkspaceConversationSummary[]>(conversations);
  conversationsRef.current = conversations;
  const loadSeqRef = useRef(0);
  const resolveModelLabelRef = useRef(resolveModelLabel);
  resolveModelLabelRef.current = resolveModelLabel;

  const hydrateConversation = useCallback(async (spaceId: string, convId: string, seq: number) => {
    const turnsRes = await silanApi.listTurns(spaceId, convId, { includeRecovery: true });
    if (loadSeqRef.current !== seq || resolvedSpaceIdRef.current !== spaceId) return;

    const sortedTurns = [...(turnsRes.turns ?? [])].sort((a, b) => a.createdAtMs - b.createdAtMs);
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

    if (recoveredApproval) {
      setActiveApproval(recoveredApproval);
      setLatestReceipt(null);
      setStatus("waiting");
      setStatusSummary("有操作待确认");
    } else {
      setActiveApproval(null);
      setLatestReceipt(null);
      setStatus("idle");
      setStatusSummary(undefined);
    }
  }, []);

  const refreshConversations = useCallback(async () => {
    const spaceId = resolvedSpaceIdRef.current;
    if (!spaceId) return;
    try {
      const res = await silanApi.listConversations(spaceId);
      if (resolvedSpaceIdRef.current !== spaceId) return;
      setConversations(res.conversations ?? []);
    } catch (err) {
      if (resolvedSpaceIdRef.current !== spaceId) return;
      setError(err instanceof Error ? err.message : "无法读取对话列表");
    }
  }, []);

  useEffect(() => {
    const seq = ++loadSeqRef.current;
    abortRef.current?.abort();
    abortRef.current = null;
    activeRunIdRef.current = null;
    latestBatchIdRef.current = null;
    resolvedSpaceIdRef.current = primarySpaceKey;

    setConversations([]);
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
      try {
        let res: { spaceId: string; conversations: WorkspaceConversationSummary[] };
        try {
          res = await silanApi.listConversations(targetSpace);
        } catch (err) {
          const fallback = fallbackSpaceIdRef.current;
          if (targetSpace === "personal" && fallback && fallback !== "personal") {
            targetSpace = fallback;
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
        setConversations(list);
        if (list.length > 0) await hydrateConversation(targetSpace, list[0]!.conversationId, seq);
      } catch (err) {
        if (loadSeqRef.current !== seq) return;
        setError(err instanceof Error ? err.message : "加载对话记录失败");
      } finally {
        if (loadSeqRef.current === seq) setLoadingHistory(false);
      }
    })();
  }, [authReady, hydrateConversation, primarySpaceKey]);

  const selectConversation = useCallback(
    async (convId: string) => {
      const spaceId = resolvedSpaceIdRef.current ?? fallbackSpaceIdRef.current ?? "personal";
      resolvedSpaceIdRef.current = spaceId;
      abortRef.current?.abort();
      abortRef.current = null;
      activeRunIdRef.current = null;
      const seq = ++loadSeqRef.current;
      setLoadingHistory(true);
      setError(null);
      try {
        await hydrateConversation(spaceId, convId, seq);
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
      const spaceId = resolvedSpaceIdRef.current ?? fallbackSpaceIdRef.current ?? "personal";
      setBusyAction(true);
      setError(null);
      try {
        await silanApi.deleteConversation(spaceId, convId);
        if (resolvedSpaceIdRef.current !== spaceId) return;
        const remaining = conversationsRef.current.filter((c) => c.conversationId !== convId);
        const nextActiveId = remaining[0]?.conversationId;
        conversationsRef.current = remaining;
        setConversations(remaining);
        if (activeConversationId === convId) {
          if (nextActiveId) {
            await hydrateConversation(spaceId, nextActiveId, ++loadSeqRef.current);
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
          {
            id: attId,
            filename: file.name,
            kind: inferAttachmentKindFromFile(file),
            status: "parsing",
            summary: sizeSummary,
          },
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
            prev.map((item) =>
              item.id === attId ? { ...item, kind, status: "ready", summary: parsedSummary, payload } : item,
            ),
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

  const fetchAndBuildApproval = useCallback(
    async (spaceId: string, fiberId: string): Promise<SilanDockApprovalDetail> => {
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
    },
    [],
  );

  const submitPrompt = useCallback(
    async (rawText: string) => {
      const readyAttachments = pendingAttachments.filter(
        (a): a is PendingDockAttachment & { readonly payload: RuntimeTurnAttachmentPayload } =>
          a.status === "ready" && Boolean(a.payload),
      );
      const promptText = rawText.trim() || (readyAttachments.length > 0 ? "请阅读并分析所附文件" : "");
      if (!promptText) return;

      let turnSpaceId = resolvedSpaceIdRef.current ?? fallbackSpaceIdRef.current ?? "personal";
      resolvedSpaceIdRef.current = turnSpaceId;

      const fullPrompt =
        contextAttached && contextPromptPrefix ? `${contextPromptPrefix}\n\n${promptText}` : promptText;

      const userTurnId = `u_${Date.now().toString(36)}`;
      const assistantTurnId = `a_${Date.now().toString(36)}`;
      const taskId = `tsk_${Date.now().toString(36)}`;
      const attachmentNames = readyAttachments.map((a) => a.filename);
      const attachmentPayloads = readyAttachments.map((a) => a.payload);

      setError(null);
      setDraft("");
      setPendingAttachments([]);
      setTurns((prev) => [
        ...prev,
        {
          id: userTurnId,
          renderKey: userTurnId,
          role: "user",
          content: promptText,
          ...(attachmentNames.length > 0 ? { attachmentNames } : {}),
        },
        {
          id: assistantTurnId,
          renderKey: assistantTurnId,
          role: "assistant",
          content: "",
          thinking: "",
          thinkingStreaming: false,
          toolCalls: [],
          subAgents: [],
        },
      ]);
      setStatus("running");
      setStatusSummary(promptText.slice(0, 18));
      setActiveApproval(null);
      setTasks((prev) => [
        {
          id: taskId,
          title: promptText.slice(0, 32),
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
          if (ev.conversationId) setActiveConversationId(ev.conversationId);
          if (ev.runId) activeRunIdRef.current = ev.runId;
          if (ev.citations && ev.citations.length > 0) {
            updateAssistantTurn((t) => ({ ...t, citations: ev.citations }));
          }
        } else if (ev.type === "thinking_delta") {
          updateAssistantTurn((t) => ({
            ...t,
            thinking: `${t.thinking ?? ""}${ev.delta}`,
            thinkingStreaming: true,
          }));
        } else if (ev.type === "text_delta") {
          updateAssistantTurn((t) => ({ ...t, thinkingStreaming: false, content: `${t.content}${ev.delta}` }));
        } else if (ev.type === "tool_start") {
          updateAssistantTurn((t) => ({
            ...t,
            toolCalls: upsertDockToolStep(t.toolCalls, ev.callId, { toolName: ev.toolName, status: "running" }),
          }));
        } else if (ev.type === "tool_call") {
          updateAssistantTurn((t) => ({
            ...t,
            toolCalls: upsertDockToolStep(t.toolCalls, ev.callId, { toolName: ev.toolName, arguments: ev.arguments }),
          }));
        } else if (ev.type === "tool_update") {
          updateAssistantTurn((t) => {
            const existing = t.toolCalls?.find((x) => x.callId === ev.callId);
            return {
              ...t,
              toolCalls: upsertDockToolStep(t.toolCalls, ev.callId, {
                toolName: ev.toolName,
                outputPreview: `${existing?.outputPreview ?? ""}${ev.delta}`.slice(0, 1200),
              }),
            };
          });
        } else if (ev.type === "tool_end") {
          updateAssistantTurn((t) => ({
            ...t,
            toolCalls: upsertDockToolStep(t.toolCalls, ev.callId, {
              toolName: ev.toolName,
              status: ev.status,
              durationMs: ev.durationMs,
            }),
          }));
        } else if (ev.type === "subagent_update") {
          updateAssistantTurn((t) => ({
            ...t,
            subAgents: upsertDockSubAgent(t.subAgents, {
              id: ev.id,
              runId: ev.runId,
              agentName: ev.agentName,
              role: ev.role,
              objective: ev.objective,
              status: ev.status,
              summary: ev.summary,
              durationMs: ev.durationMs,
            }),
          }));
        } else if (ev.type === "s2_status") {
          setStatusSummary(ev.detail.slice(0, 22));
        }
      };

      const executeTurnForSpace = (spaceIdToRun: string) =>
        silanApi.runTurn({
          spaceId: spaceIdToRun,
          conversationId: activeConversationId,
          prompt: fullPrompt,
          ...(selectedProviderId ? { providerId: selectedProviderId } : {}),
          ...(selectedModelId ? { modelId: selectedModelId } : {}),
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

        setActiveConversationId(res.conversationId);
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

        const receipt = buildTurnExecutionReceipt(
          res,
          turnSpaceId !== "personal" ? turnSpaceId : undefined,
        );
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
          for (const sub of derivedSubAgents) {
            mergedSubAgents = upsertDockSubAgent(mergedSubAgents, {
              id: sub.id,
              runId: sub.runId,
              agentName: sub.agentName,
              role: sub.role,
              objective: sub.objective,
              status: sub.status,
              summary: sub.summary,
              durationMs: sub.durationMs,
            });
          }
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
    async (
      approvalId: string,
      reason?: string,
      grantDecision?: ApprovalGrantDecision,
      continueRun = true,
    ) => {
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

  const renameConversation = useCallback(
    async (convId: string, nextTitle: string) => {
      const trimmed = nextTitle.trim();
      if (!trimmed) return;
      setConversations((prev) =>
        prev.map((c) => (c.conversationId === convId ? { ...c, preview: trimmed } : c)),
      );
    },
    [],
  );

  const editAndResendTurn = useCallback(
    async (_turnId: string, nextContent: string) => {
      const trimmed = nextContent.trim();
      if (!trimmed) return;
      await submitPrompt(trimmed);
    },
    [submitPrompt],
  );

  const regenerateTurn = useCallback(
    async (_turnId: string, overrideProviderId?: string, overrideModelId?: string) => {
      if (overrideProviderId !== undefined) setSelectedProviderId(overrideProviderId);
      if (overrideModelId !== undefined) setSelectedModelId(overrideModelId);
      const lastUser = [...turns].reverse().find((t) => t.role === "user");
      if (lastUser?.content) await submitPrompt(lastUser.content);
    },
    [submitPrompt, turns],
  );

  return {
    mode,
    setMode,
    status,
    statusSummary,
    contextAttached,
    toggleContext: () => setContextAttached((v) => !v),
    draft,
    setDraft,
    selectedProviderId,
    setSelectedProviderId,
    selectedModelId,
    setSelectedModelId,
    thinkingEffort,
    setThinkingEffort,
    attachments: pendingAttachments as readonly DockAttachmentChip[],
    attachFiles,
    removeAttachment,
    conversations,
    activeConversationId,
    selectConversation,
    startNewConversation,
    deleteConversation,
    renameConversation,
    refreshConversations,
    loadingHistory,
    error,
    turns,
    tasks,
    activeApproval,
    latestReceipt,
    busyAction,
    submitPrompt,
    editAndResendTurn,
    regenerateTurn,
    applyRealtimeCollaborationEvent,
    steer,
    stop,
    decideApproval,
    approveWithGrant,
    undoReceipt,
    clearConversation: startNewConversation,
    askAboutSelection,
  };
}
