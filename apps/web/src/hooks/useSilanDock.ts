import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ConversationTurnItem,
  WorkspaceConversationSummary,
  WorkspaceGrantDecision,
} from "@silan/contracts";
import type {
  SilanDockApproval,
  SilanDockMode,
  SilanDockReceipt,
  SilanDockTask,
  SilanDockTurn,
  SilanLiveStatus,
  SilanThinkingEffort,
  ToolCallStepItem,
} from "@silan/ui";
import {
  SilanApiError,
  silanApi,
  type S2FiberDetail,
  type TurnStreamEvent,
} from "../transport/api.ts";

export interface SilanDockApprovalDetail extends SilanDockApproval {
  readonly batchId?: string | null;
  readonly kind?: S2FiberDetail["kind"];
  readonly unifiedDiffs?: S2FiberDetail["unifiedDiffs"];
  readonly grantProposal?: S2FiberDetail["grantProposal"];
  readonly grantRevokeProposal?: S2FiberDetail["grantRevokeProposal"];
  readonly approvalHorizon?: S2FiberDetail["approvalHorizon"];
  readonly allowInPlaceTermOverride?: boolean;
  readonly allowedTermOverridePresets?: readonly string[];
}

export interface DecideApprovalOptions {
  readonly reason?: string;
  readonly continueRun?: boolean;
  readonly grantDecision?: WorkspaceGrantDecision;
}

export interface UseSilanDockOptions {
  readonly activeSpaceId: string | null;
  readonly contextLabel: string | null;
  readonly contextPromptPrefix?: string | null;
  readonly resolveModelLabel?: (raw?: string) => string | undefined;
  readonly onArtifactsChanged: (noteIds: readonly string[]) => Promise<void>;
  readonly onToast: (msg: string) => void;
}

function fiberDetailToApproval(detail: S2FiberDetail): SilanDockApprovalDetail {
  const title =
    detail.kind === "batch_coedit"
      ? "批量改稿需要你确认"
      : detail.kind === "mcp_effect"
        ? "外部工具操作需要你确认"
        : "操作需要你确认";
  return {
    id: detail.fiberId,
    title,
    summary: detail.summary || "该操作在继续前需要你确认。",
    scopeText: detail.scopeText || "仅限本次明确授权的范围",
    status:
      detail.status === "resumed"
        ? "approved"
        : detail.status === "rejected"
          ? "rejected"
          : detail.status === "stale"
            ? "unknown"
            : "pending",
    batchId: detail.batchId,
    kind: detail.kind,
    unifiedDiffs: detail.unifiedDiffs,
    grantProposal: detail.grantProposal,
    grantRevokeProposal: detail.grantRevokeProposal,
    approvalHorizon: detail.approvalHorizon,
    allowInPlaceTermOverride: detail.allowInPlaceTermOverride,
    allowedTermOverridePresets: detail.allowedTermOverridePresets,
  };
}

function persistedTurnsToDockTurns(
  items: readonly ConversationTurnItem[],
  resolveModelLabel?: (raw?: string) => string | undefined,
  recoveredApproval?: { readonly turnId?: string; readonly approval: SilanDockApprovalDetail } | null,
): SilanDockTurn[] {
  const out: SilanDockTurn[] = [];
  items.forEach((turn, idx) => {
    out.push({
      id: `${turn.id}:user`,
      role: "user",
      content: turn.userPrompt,
    });
    const isRecoveredTurn =
      recoveredApproval &&
      (recoveredApproval.turnId
        ? recoveredApproval.turnId === turn.id
        : idx === items.length - 1);
    const touchedIds = (turn.touchedNotes ?? []).map((n) => n.noteId);
    const receipt: SilanDockReceipt | undefined =
      !isRecoveredTurn && touchedIds.length > 0
        ? {
            id: `rcpt_${turn.id}`,
            status: "done",
            headline: `已更新 ${touchedIds.length} 份成果`,
            detail: "已保存至本机。",
            artifactId: touchedIds[0],
            artifactLabel: "打开原稿",
          }
        : undefined;

    out.push({
      id: turn.id,
      role: "assistant",
      content: turn.assistantReply,
      citations: (turn.citations ?? []).map((c) => ({
        id: c.id,
        title: c.title,
        scope: c.scope,
        evidenceQuote: c.evidenceQuote,
      })),
      modelLabel: resolveModelLabel?.(turn.modelId ?? undefined) ?? turn.modelId ?? undefined,
      isLocalFallback: turn.mode === "local_context_only",
      ...(isRecoveredTurn ? { approval: recoveredApproval.approval } : {}),
      ...(receipt ? { receipt } : {}),
    });
  });
  return out;
}

export function useSilanDock({
  activeSpaceId,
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
  const [thinkingEffort, setThinkingEffort] = useState<SilanThinkingEffort>("medium");
  const [conversations, setConversations] = useState<WorkspaceConversationSummary[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | undefined>(undefined);
  const [turns, setTurns] = useState<SilanDockTurn[]>([]);
  const [tasks, setTasks] = useState<SilanDockTask[]>([]);
  const [activeApproval, setActiveApproval] = useState<SilanDockApprovalDetail | null>(null);
  const [latestReceipt, setLatestReceipt] = useState<SilanDockReceipt | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const latestBatchIdRef = useRef<string | null>(null);
  const activeSpaceIdRef = useRef<string | null>(activeSpaceId);
  activeSpaceIdRef.current = activeSpaceId;
  const conversationsRef = useRef<WorkspaceConversationSummary[]>(conversations);
  conversationsRef.current = conversations;
  const loadSeqRef = useRef(0);
  const resolveModelLabelRef = useRef(resolveModelLabel);
  resolveModelLabelRef.current = resolveModelLabel;

  const hydrateConversation = useCallback(
    async (spaceId: string, convId: string, seq: number) => {
      const turnsRes = await silanApi.listTurns(spaceId, convId, { includeRecovery: true });
      if (loadSeqRef.current !== seq || activeSpaceIdRef.current !== spaceId) return;

      const sortedTurns = [...(turnsRes.turns ?? [])].sort((a, b) => a.createdAtMs - b.createdAtMs);

      // Find the latest active suspended recovery hint (turn-level or top-level).
      let recoveryTurnId: string | undefined;
      let recoveryHint = turnsRes.recovery ?? null;
      for (let i = sortedTurns.length - 1; i >= 0; i -= 1) {
        if (sortedTurns[i].recovery?.suspendedFiberId) {
          recoveryHint = sortedTurns[i].recovery!;
          recoveryTurnId = sortedTurns[i].id;
          break;
        }
      }

      let recoveredApproval: SilanDockApprovalDetail | null = null;
      if (recoveryHint?.suspendedFiberId) {
        latestBatchIdRef.current = recoveryHint.batchId;
        try {
          const detail = await silanApi.getFiberDetail(spaceId, recoveryHint.suspendedFiberId);
          if (loadSeqRef.current !== seq || activeSpaceIdRef.current !== spaceId) return;
          if (detail.status === "suspended") {
            recoveredApproval = fiberDetailToApproval(detail);
          }
        } catch (err) {
          if (loadSeqRef.current !== seq || activeSpaceIdRef.current !== spaceId) return;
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
    },
    [],
  );

  const refreshConversations = useCallback(async () => {
    const spaceId = activeSpaceIdRef.current;
    if (!spaceId) return;
    try {
      const res = await silanApi.listConversations(spaceId);
      if (activeSpaceIdRef.current !== spaceId) return;
      setConversations(res.conversations ?? []);
    } catch (err) {
      if (activeSpaceIdRef.current !== spaceId) return;
      setError(err instanceof Error ? err.message : "无法读取对话列表");
    }
  }, []);

  // Isolate conversationId & turns strictly per spaceId; hydrate persisted history + A2 recovery.
  useEffect(() => {
    const seq = ++loadSeqRef.current;
    abortRef.current?.abort();
    abortRef.current = null;
    activeRunIdRef.current = null;
    latestBatchIdRef.current = null;

    setConversations([]);
    setActiveConversationId(undefined);
    setTurns([]);
    setActiveApproval(null);
    setLatestReceipt(null);
    setStatus("idle");
    setStatusSummary(undefined);
    setError(null);

    if (!activeSpaceId) {
      setLoadingHistory(false);
      return;
    }

    setLoadingHistory(true);
    void (async () => {
      try {
        const res = await silanApi.listConversations(activeSpaceId);
        if (loadSeqRef.current !== seq || activeSpaceIdRef.current !== activeSpaceId) return;
        const list = res.conversations ?? [];
        setConversations(list);
        if (list.length > 0) {
          await hydrateConversation(activeSpaceId, list[0].conversationId, seq);
        }
      } catch (err) {
        if (loadSeqRef.current !== seq || activeSpaceIdRef.current !== activeSpaceId) return;
        setError(err instanceof Error ? err.message : "加载空间对话记录失败");
      } finally {
        if (loadSeqRef.current === seq && activeSpaceIdRef.current === activeSpaceId) {
          setLoadingHistory(false);
        }
      }
    })();
  }, [activeSpaceId, hydrateConversation]);

  const selectConversation = useCallback(
    async (convId: string) => {
      const spaceId = activeSpaceIdRef.current;
      if (!spaceId) return;
      const seq = ++loadSeqRef.current;
      setLoadingHistory(true);
      setError(null);
      try {
        await hydrateConversation(spaceId, convId, seq);
      } catch (err) {
        if (loadSeqRef.current === seq && activeSpaceIdRef.current === spaceId) {
          const msg = err instanceof Error ? err.message : "切换对话失败";
          setError(msg);
          onToast(`切换对话失败：${msg}`);
        }
      } finally {
        if (loadSeqRef.current === seq && activeSpaceIdRef.current === spaceId) {
          setLoadingHistory(false);
        }
      }
    },
    [hydrateConversation, onToast],
  );

  const deleteConversation = useCallback(
    async (convId: string) => {
      const spaceId = activeSpaceIdRef.current;
      if (!spaceId) return;
      setBusyAction(true);
      setError(null);
      try {
        await silanApi.deleteConversation(spaceId, convId);
        if (activeSpaceIdRef.current !== spaceId) return;
        const remaining = conversationsRef.current.filter((c) => c.conversationId !== convId);
        const nextActiveId = remaining[0]?.conversationId;
        conversationsRef.current = remaining;
        setConversations(remaining);
        if (activeConversationId === convId) {
          if (nextActiveId) {
            const seq = ++loadSeqRef.current;
            await hydrateConversation(spaceId, nextActiveId, seq);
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
      const promptText = rawText.trim();
      if (!promptText) return;
      if (!activeSpaceId) {
        onToast("请先选择或创建一个空间");
        return;
      }

      const turnSpaceId = activeSpaceId;
      const fullPrompt =
        contextAttached && contextPromptPrefix
          ? `${contextPromptPrefix}\n\n${promptText}`
          : promptText;

      const userTurnId = `u_${Date.now().toString(36)}`;
      const assistantTurnId = `a_${Date.now().toString(36)}`;
      const taskId = `tsk_${Date.now().toString(36)}`;

      setError(null);
      setDraft("");
      setTurns((prev) => [
        ...prev,
        { id: userTurnId, role: "user", content: promptText },
        { id: assistantTurnId, role: "assistant", content: "", thinking: "", thinkingStreaming: false, toolCalls: [] },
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
          detail: contextAttached && contextLabel ? `上下文：${contextLabel}` : "空间上下文",
        },
        ...prev,
      ]);

      setMode((cur) => (cur === "sheet" ? "pill" : cur));

      const controller = new AbortController();
      abortRef.current = controller;

      const updateAssistantTurn = (updater: (cur: SilanDockTurn) => SilanDockTurn) => {
        if (activeSpaceIdRef.current !== turnSpaceId) return;
        setTurns((prev) => prev.map((t) => (t.id === assistantTurnId ? updater(t) : t)));
      };

      const upsertToolStep = (
        list: readonly ToolCallStepItem[] | undefined,
        callId: string,
        patch: Partial<ToolCallStepItem> & { toolName: string },
      ): ToolCallStepItem[] => {
        const next = [...(list ?? [])];
        const idx = next.findIndex((item) => item.callId === callId);
        if (idx === -1) {
          next.push({ callId, status: "running", ...patch });
        } else {
          next[idx] = { ...next[idx], ...patch };
        }
        return next;
      };

      const handleStreamEvent = (ev: TurnStreamEvent) => {
        if (activeSpaceIdRef.current !== turnSpaceId) return;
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
          updateAssistantTurn((t) => ({
            ...t,
            thinkingStreaming: false,
            content: `${t.content}${ev.delta}`,
          }));
        } else if (ev.type === "tool_start") {
          updateAssistantTurn((t) => ({
            ...t,
            thinkingStreaming: false,
            toolCalls: upsertToolStep(t.toolCalls, ev.callId, { toolName: ev.toolName, status: "running" }),
          }));
        } else if (ev.type === "tool_call") {
          updateAssistantTurn((t) => ({
            ...t,
            toolCalls: upsertToolStep(t.toolCalls, ev.callId, {
              toolName: ev.toolName,
              arguments: ev.arguments,
            }),
          }));
        } else if (ev.type === "tool_update") {
          updateAssistantTurn((t) => {
            const existing = t.toolCalls?.find((x) => x.callId === ev.callId);
            return {
              ...t,
              toolCalls: upsertToolStep(t.toolCalls, ev.callId, {
                toolName: ev.toolName,
                outputPreview: `${existing?.outputPreview ?? ""}${ev.delta}`.slice(0, 1200),
              }),
            };
          });
        } else if (ev.type === "tool_end") {
          updateAssistantTurn((t) => ({
            ...t,
            toolCalls: upsertToolStep(t.toolCalls, ev.callId, {
              toolName: ev.toolName,
              status: ev.status,
              durationMs: ev.durationMs,
            }),
          }));
        } else if (ev.type === "s2_status") {
          setStatusSummary(ev.detail.slice(0, 22));
        }
      };

      try {
        const res = await silanApi.runTurn({
          spaceId: turnSpaceId,
          conversationId: activeConversationId,
          prompt: fullPrompt,
          thinkingEffort,
          signal: controller.signal,
          onStreamEvent: handleStreamEvent,
        });

        if (activeSpaceIdRef.current !== turnSpaceId) return;

        setActiveConversationId(res.conversationId);
        activeRunIdRef.current = res.runId ?? null;
        if (res.batchId) latestBatchIdRef.current = res.batchId;

        if (res.modifiedNoteIds.length > 0) {
          await onArtifactsChanged(res.modifiedNoteIds);
        }

        // Hydrate real suspended fiber detail (summary, scopeText, unifiedDiffs, grantProposal) from daemon.
        let approval: SilanDockApprovalDetail | undefined;
        if (res.suspendedFiberId) {
          approval = await fetchAndBuildApproval(turnSpaceId, res.suspendedFiberId);
          if (activeSpaceIdRef.current !== turnSpaceId) return;
        }

        const receipt: SilanDockReceipt =
          res.modifiedNoteIds.length > 0
            ? {
                id: res.batchId ?? `rcpt_${Date.now().toString(36)}`,
                status: "done",
                headline: `已更新 ${res.modifiedNoteIds.length} 份成果`,
                detail: "已保存至本机并保留你的手改，未触发外部发送。",
                artifactId: res.modifiedNoteIds[0],
                artifactLabel: "打开原稿",
                undoable: Boolean(res.batchId),
              }
            : res.isLocalFallback
              ? {
                  id: `rcpt_${Date.now().toString(36)}`,
                  status: "unknown",
                  headline: "仅整理了本机上下文",
                  detail: "未配置云端模型密钥，原稿未被修改。",
                }
              : {
                  id: `rcpt_${Date.now().toString(36)}`,
                  status: res.status === "interrupted" ? "interrupted" : res.status === "unknown" ? "unknown" : "done",
                  headline: res.status === "waiting" ? "等待你确认后继续" : "回复已完成（原稿未改动）",
                  detail: res.status === "waiting" ? "批准前不会写入磁盘或外发。" : "仅在对话中回复，未修改任何文件或笔记。",
                };

        const displayCostLabel =
          res.costKnown && res.costUsd !== null && !res.isLocalFallback
            ? res.costLabel
            : res.isLocalFallback
              ? "未计费"
              : undefined;

        updateAssistantTurn(() => ({
          id: res.turnId ?? assistantTurnId,
          role: "assistant",
          content: res.reply,
          thinking: res.thinking,
          thinkingStreaming: false,
          thinkingDurationMs: res.thinkingDurationMs,
          toolCalls: res.toolCalls,
          citations: res.citations,
          modelLabel: resolveModelLabel?.(res.modelLabel) ?? res.modelLabel,
          costLabel: displayCostLabel,
          approval,
          receipt: approval ? undefined : receipt,
          isLocalFallback: res.isLocalFallback,
        }));

        setTasks((prev) =>
          prev.map((t) =>
            t.id === taskId
              ? {
                  ...t,
                  status: approval ? "waiting" : receipt.status === "done" ? "done" : receipt.status,
                  costLabel: res.costLabel,
                  detail: approval ? approval.summary : receipt.headline,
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
          setStatus(receipt.status);
          setStatusSummary(receipt.headline);
        }

        void refreshConversations();
      } catch (err) {
        if (activeSpaceIdRef.current !== turnSpaceId) return;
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
        updateAssistantTurn((t) => ({
          ...t,
          thinkingStreaming: false,
          content: t.content || msg,
          receipt,
        }));
        setTasks((prev) =>
          prev.map((t) => (t.id === taskId ? { ...t, status: "interrupted", costLabel: "未计费", detail: msg } : t)),
        );
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    },
    [
      activeConversationId,
      activeSpaceId,
      contextAttached,
      contextLabel,
      contextPromptPrefix,
      fetchAndBuildApproval,
      onArtifactsChanged,
      onToast,
      refreshConversations,
      resolveModelLabel,
      thinkingEffort,
    ],
  );

  const steer = useCallback(
    async (instruction: string) => {
      const trimmed = instruction.trim();
      if (!trimmed || !activeSpaceId) return;
      if (!activeRunIdRef.current) {
        onToast("当前没有正在执行的任务，请直接发送新消息");
        return;
      }
      setDraft("");
      setTurns((prev) => [...prev, { id: `steer_${Date.now().toString(36)}`, role: "user", content: `更正：${trimmed}` }]);
      try {
        await silanApi.steerRun(activeSpaceId, activeRunIdRef.current, trimmed);
        onToast("已向正在执行的任务送达更正");
      } catch (err) {
        const msg = err instanceof Error ? err.message : "无法送达更正";
        setError(msg);
        onToast(`更正未送达：${msg}`);
      }
    },
    [activeSpaceId, onToast],
  );

  const stop = useCallback(() => {
    abortRef.current?.abort();
    if (activeSpaceId && activeRunIdRef.current) {
      void silanApi.stopRun(activeSpaceId, activeRunIdRef.current).catch((err) => {
        setError(err instanceof Error ? err.message : "停止任务失败");
      });
    }
    setStatus("interrupted");
    setStatusSummary("已停止");
  }, [activeSpaceId]);

  const decideApproval = useCallback(
    async (approvalId: string, approve: boolean, noteOrOpts?: string | DecideApprovalOptions) => {
      if (!activeSpaceId) return;
      const spaceId = activeSpaceId;
      const opts: DecideApprovalOptions =
        typeof noteOrOpts === "string" ? { reason: noteOrOpts } : (noteOrOpts ?? {});

      setBusyAction(true);
      setError(null);
      try {
        const res = await silanApi.resumeFiber(spaceId, approvalId, {
          approved: approve,
          reason: opts.reason,
          continueRun: opts.continueRun,
          grantDecision: approve ? opts.grantDecision : undefined,
        });

        if (activeSpaceIdRef.current !== spaceId) return;

        if (res.batchId) latestBatchIdRef.current = res.batchId;
        if (res.resumedRunId) activeRunIdRef.current = res.resumedRunId;

        const failedStatus =
          res.status === "action_failed" ||
          res.status === "rolled_back" ||
          res.status === "wake_rejected" ||
          res.actionStatus === "failed" ||
          res.actionStatus === "revoked";

        const receipt: SilanDockReceipt = !approve
          ? {
              id: `res_${Date.now().toString(36)}`,
              status: "interrupted",
              headline: "已暂缓该操作",
              detail: res.twoLineReceipt?.actionLine ?? "未写入或外发，原稿保持不变。",
            }
          : res.applied
            ? {
                id: res.batchId ?? `res_${Date.now().toString(36)}`,
                status: "done",
                headline: res.twoLineReceipt?.actionLine ?? "已按确认执行",
                detail: res.twoLineReceipt?.remainingLine ?? "动作已提交并刷新原稿。",
                artifactId: res.touchedNotes?.[0]?.noteId,
                artifactLabel: res.touchedNotes?.[0] ? "打开原稿" : undefined,
                undoable: Boolean(res.batchId),
              }
            : failedStatus
              ? {
                  id: `res_${Date.now().toString(36)}`,
                  status: "interrupted",
                  headline: "确认执行未完成",
                  detail: res.actionError ?? res.error ?? res.reason ?? "操作未能完成，请检查最新状态。",
                }
              : {
                  id: `res_${Date.now().toString(36)}`,
                  status: "unknown",
                  headline: "已提交确认（结果待核实）",
                  detail: res.twoLineReceipt?.actionLine ?? "动作已派发但尚未核实最终结果，未自动重放。",
                };

        const approvalNextStatus: SilanDockApproval["status"] = !approve
          ? "rejected"
          : res.applied
            ? "approved"
            : failedStatus
              ? "rejected"
              : "unknown";

        setTurns((prev) =>
          prev.map((t) =>
            t.approval?.id === approvalId
              ? {
                  ...t,
                  approval: {
                    ...t.approval,
                    status: approvalNextStatus,
                  },
                  ...(res.replyText ? { content: t.content ? `${t.content}\n\n${res.replyText}` : res.replyText } : {}),
                  receipt,
                }
              : t,
          ),
        );

        // If continuation hit another suspended fiber, load its real detail immediately.
        if (res.suspendedFiberId) {
          const nextApproval = await fetchAndBuildApproval(spaceId, res.suspendedFiberId);
          if (activeSpaceIdRef.current !== spaceId) return;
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

        const touchedNoteIds = (res.touchedNotes ?? []).map((n) => n.noteId);
        await onArtifactsChanged(touchedNoteIds);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "未知错误";
        setError(msg);
        onToast(`确认提交失败：${msg}`);
      } finally {
        setBusyAction(false);
      }
    },
    [activeSpaceId, fetchAndBuildApproval, onArtifactsChanged, onToast],
  );

  const undoReceipt = useCallback(
    async (receiptId: string) => {
      if (!activeSpaceId) return;
      const batchId = latestBatchIdRef.current ?? receiptId;
      setBusyAction(true);
      setError(null);
      try {
        await silanApi.undoBatch(activeSpaceId, batchId);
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
    [activeSpaceId, onArtifactsChanged, onToast],
  );

  const clearConversation = useCallback(() => {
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

  return {
    mode,
    setMode,
    status,
    statusSummary,
    contextAttached,
    toggleContext: () => setContextAttached((v) => !v),
    draft,
    setDraft,
    thinkingEffort,
    setThinkingEffort,
    conversations,
    activeConversationId,
    selectConversation,
    deleteConversation,
    refreshConversations,
    loadingHistory,
    error,
    turns,
    tasks,
    activeApproval,
    latestReceipt,
    busyAction,
    submitPrompt,
    steer,
    stop,
    decideApproval,
    undoReceipt,
    clearConversation,
    askAboutSelection,
  };
}
