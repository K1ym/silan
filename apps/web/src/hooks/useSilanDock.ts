import { useCallback, useRef, useState } from "react";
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
import { DaemonApiError, silanApi, type TurnStreamEvent } from "../transport/api.ts";

export interface UseSilanDockOptions {
  readonly activeSpaceId: string | null;
  readonly contextLabel: string | null;
  readonly contextPromptPrefix?: string | null;
  readonly resolveModelLabel?: (raw?: string) => string | undefined;
  readonly onArtifactsChanged: (noteIds: readonly string[]) => Promise<void>;
  readonly onToast: (msg: string) => void;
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
  const [conversationId, setConversationId] = useState<string | undefined>(undefined);
  const [turns, setTurns] = useState<SilanDockTurn[]>([]);
  const [tasks, setTasks] = useState<SilanDockTask[]>([]);
  const [activeApproval, setActiveApproval] = useState<SilanDockApproval | null>(null);
  const [latestReceipt, setLatestReceipt] = useState<SilanDockReceipt | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const latestBatchIdRef = useRef<string | null>(null);

  const submitPrompt = useCallback(
    async (rawText: string) => {
      const promptText = rawText.trim();
      if (!promptText) return;
      if (!activeSpaceId) {
        onToast("请先选择或创建一个空间");
        return;
      }

      const fullPrompt =
        contextAttached && contextPromptPrefix
          ? `${contextPromptPrefix}\n\n${promptText}`
          : promptText;

      const userTurnId = `u_${Date.now().toString(36)}`;
      const assistantTurnId = `a_${Date.now().toString(36)}`;
      const taskId = `tsk_${Date.now().toString(36)}`;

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
          costLabel: "费用未知",
          detail: contextAttached && contextLabel ? `上下文：${contextLabel}` : "空间上下文",
        },
        ...prev,
      ]);

      // Collapse bottom sheet smoothly into the Dynamic Island while running (keep docked/full/page if user chose it)
      setMode((cur) => (cur === "sheet" ? "pill" : cur));

      const controller = new AbortController();
      abortRef.current = controller;

      const updateAssistantTurn = (updater: (cur: SilanDockTurn) => SilanDockTurn) => {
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
        if (ev.type === "meta") {
          if (ev.conversationId) setConversationId(ev.conversationId);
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
          spaceId: activeSpaceId,
          conversationId,
          prompt: fullPrompt,
          thinkingEffort,
          signal: controller.signal,
          onStreamEvent: handleStreamEvent,
        });

        setConversationId(res.conversationId);
        activeRunIdRef.current = res.runId ?? null;
        if (res.batchId) latestBatchIdRef.current = res.batchId;

        if (res.modifiedNoteIds.length > 0) {
          await onArtifactsChanged(res.modifiedNoteIds);
        }

        const approval: SilanDockApproval | undefined = res.suspendedFiber
          ? {
              id: res.suspendedFiber.fiberId,
              title: "操作需要你确认",
              summary: res.suspendedFiber.summary,
              scopeText: res.suspendedFiber.scopeText,
              status: "pending",
            }
          : undefined;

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
          costLabel: res.costLabel !== "费用未知" ? res.costLabel : undefined,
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
      } catch (err) {
        const aborted = err instanceof DOMException && err.name === "AbortError";
        const msg = aborted
          ? "已按你的要求停止本次处理，原稿保持不变。"
          : err instanceof DaemonApiError
            ? `请求未完成：${err.message}`
            : "连接中断，本次处理未完成，原稿保持不变。";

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
          prev.map((t) => (t.id === taskId ? { ...t, status: "interrupted", detail: msg } : t)),
        );
      } finally {
        abortRef.current = null;
      }
    },
    [activeSpaceId, contextAttached, contextLabel, contextPromptPrefix, conversationId, onArtifactsChanged, onToast, resolveModelLabel, thinkingEffort],
  );

  const steer = useCallback(
    async (correction: string) => {
      const trimmed = correction.trim();
      if (!trimmed || !activeSpaceId) return;
      setDraft("");
      setTurns((prev) => [...prev, { id: `steer_${Date.now().toString(36)}`, role: "user", content: `更正：${trimmed}` }]);
      if (activeRunIdRef.current) {
        try {
          await silanApi.steerRun(activeSpaceId, activeRunIdRef.current, trimmed);
          onToast("已向正在执行的任务送达更正");
        } catch {
          onToast("更正已记入对话，将在下一轮生效");
        }
      } else {
        onToast("更正已记录");
      }
    },
    [activeSpaceId, onToast],
  );

  const stop = useCallback(() => {
    abortRef.current?.abort();
    if (activeSpaceId && activeRunIdRef.current) {
      void silanApi.stopRun(activeSpaceId, activeRunIdRef.current).catch(() => {});
    }
    setStatus("interrupted");
    setStatusSummary("已停止");
  }, [activeSpaceId]);

  const decideApproval = useCallback(
    async (approvalId: string, approve: boolean, note?: string) => {
      if (!activeSpaceId) return;
      setBusyAction(true);
      try {
        const res = await silanApi.resumeFiber(activeSpaceId, approvalId, { approved: approve, note });
        setActiveApproval(null);
        const outcomeRaw = typeof res.outcome === "string" ? res.outcome : undefined;
        const verified =
          approve &&
          (outcomeRaw === "applied" || outcomeRaw === "completed" || res.verified === true);
        const receipt: SilanDockReceipt = approve
          ? verified
            ? {
                id: `res_${Date.now().toString(36)}`,
                status: "done",
                headline: "已按确认执行",
                detail: "动作已提交并刷新原稿。",
              }
            : {
                id: `res_${Date.now().toString(36)}`,
                status: "unknown",
                headline: "已提交确认（待核实）",
                detail: "已收到你的批准，正在等待最终状态确认。",
              }
          : {
              id: `res_${Date.now().toString(36)}`,
              status: "interrupted",
              headline: "已暂缓该操作",
              detail: "未写入或外发，原稿保持不变。",
            };
        setLatestReceipt(receipt);
        setStatus(receipt.status);
        setStatusSummary(receipt.headline);
        setTurns((prev) =>
          prev.map((t) =>
            t.approval?.id === approvalId
              ? {
                  ...t,
                  approval: {
                    ...t.approval,
                    status: approve ? (verified ? "approved" : "unknown") : "rejected",
                  },
                  receipt,
                }
              : t,
          ),
        );
        await onArtifactsChanged([]);
      } catch (err) {
        onToast(`确认提交失败：${err instanceof Error ? err.message : "未知错误"}`);
      } finally {
        setBusyAction(false);
      }
    },
    [activeSpaceId, onArtifactsChanged, onToast],
  );

  const undoReceipt = useCallback(
    async (receiptId: string) => {
      if (!activeSpaceId) return;
      const batchId = latestBatchIdRef.current ?? receiptId;
      setBusyAction(true);
      try {
        await silanApi.undoBatch(activeSpaceId, batchId);
        await onArtifactsChanged([]);
        setStatus("idle");
        setStatusSummary(undefined);
        setLatestReceipt(null);
        onToast("已撤回本次改动，后续手改保持原样");
      } catch (err) {
        onToast(`撤回失败：${err instanceof Error ? err.message : "当前改动不支持批量撤回"}`);
      } finally {
        setBusyAction(false);
      }
    },
    [activeSpaceId, onArtifactsChanged, onToast],
  );

  const clearConversation = useCallback(() => {
    setConversationId(undefined);
    setTurns([]);
    setActiveApproval(null);
    setLatestReceipt(null);
    setStatus("idle");
    setStatusSummary(undefined);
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
