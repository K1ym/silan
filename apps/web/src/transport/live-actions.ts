import type { ApprovalTermOverridePreset, ThreeWayConflictBlockItem } from "@silan/ui";
import type { ApprovalTimeHorizon } from "@silan/contracts";
import type { ThreadStateLedger } from "../state/index.ts";
import type { WorkbenchState, WorkbenchThreadItem } from "../workbench/types.ts";
import type { SilanDaemonClient } from "./daemon-client.ts";
import {
  buildRevokeGrantDecision,
  computeDiffHighlightRange,
  mapDaemonNote,
  presetToGrantDecision,
} from "./daemon-hydration.ts";
import { findRealEntryIdForFiber } from "./ledger-projection.ts";
import { DaemonApiError, type NoteEditOperationInput, type SuspendedFiberDetail } from "./types.ts";

export interface LiveActionContext {
  readonly client: SilanDaemonClient;
  readonly ledger: ThreadStateLedger;
  readonly getState: () => WorkbenchState;
  readonly patch: (next: Partial<WorkbenchState>) => void;
  readonly showToast: (msg: string) => void;
  readonly refreshThreadTurns: (spaceId: string, conversationId: string) => Promise<void>;
  readonly refreshGrants?: (spaceId: string) => Promise<void>;
}

export function deriveFiberApprovalHorizon(fiber: SuspendedFiberDetail): ApprovalTimeHorizon {
  if (fiber.approvalHorizon) return fiber.approvalHorizon;
  const term = fiber.grantProposal?.term;
  if (term?.kind === "until_revoked") {
    return { kind: "until_revoked", excludesExternalAndPayment: true, revocable: true };
  }
  if (term?.kind === "finite") {
    return { kind: "finite", expiresAtMs: term.expiresAtMs, revocable: true };
  }
  return { kind: "once_this_turn", promotesToStandingGrant: false };
}

export function describeDaemonError(err: unknown, fallback: string): string {
  if (err instanceof DaemonApiError) {
    if (err.shredded410 || err.status === 410) {
      return "该空间已彻底遗忘并完成物理清理，无法继续操作。";
    }
    if (err.status === 409 && err.message.includes("SpaceHasActiveLegalHold")) {
      return "该空间存在生效中的法定保留，暂不可彻底遗忘。";
    }
    if (err.status === 409 && err.conflict409?.code === "already_settled") {
      return "这条确认已在其他入口处理完成。";
    }
    if (err.status === 409 && err.conflict409?.code === "stale_run_basis") {
      return "空间前提或权限已变更，原操作已过期，请刷新后重新发起。";
    }
    if (err.status === 409 && err.conflict409?.code === "wake_rejected") {
      return "前置条件已变动，该任务无法从原暂停点继续。";
    }
    if (err.status === 401) {
      return "登录状态已失效，请重新验证本机访问口令。";
    }
    if (err.status === 403) {
      return "当前权限不足，无法执行此操作。";
    }
    if (err.status === 404) {
      return "目标记录不存在或已被移除。";
    }
    if (err.status === 402) {
      const body =
        err.body && typeof err.body === "object" && !Array.isArray(err.body)
          ? (err.body as { readonly error?: unknown })
          : null;
      if (body?.error === "BudgetExhausted" || err.message === "BudgetExhausted") {
        return "本次付款超出单日或月度安全限额，请先调整消费限额或降低金额后再试。";
      }
      return "当前模型用量已达上限，请在设置中调整预算。";
    }
    return `${fallback}（${err.message}）`;
  }
  if (err instanceof Error && err.message) {
    return `${fallback}（${err.message}）`;
  }
  return fallback;
}

function handleShred410IfPresent(ctx: LiveActionContext, err: unknown, spaceId?: string): boolean {
  if (err instanceof DaemonApiError && err.shredded410) {
    ctx.ledger.reconcileShredded410(err.shredded410, spaceId ? { spaceId } : undefined);
    ctx.showToast("该空间已彻底遗忘，本地缓存已同步清理。");
    return true;
  }
  return false;
}

/**
 * [B-2] & [B-3] Live-mode prompt execution:
 * - Never pre-inserts a fake completed assistant reply.
 * - Sends `detachOnDisconnect: true` strictly when `detachedRunsEnabled && space.kind === "personal"`.
 * - Handles SSE streaming deltas via `ledger.applyStreamFragment(...)` AND HTTP 202 detached run tracking.
 */
export async function executeLivePromptTurn(
  ctx: LiveActionContext,
  thread: WorkbenchThreadItem,
  text: string,
): Promise<boolean> {
  const snap = ctx.ledger.getSnapshot();
  if (snap.shreddedSpaceIds.includes(thread.spaceId)) {
    ctx.showToast("该空间已彻底遗忘，无法发送新消息。");
    return false;
  }

  const state = ctx.getState();
  const activeSpace = state.spaces.find((s) => s.id === thread.spaceId);
  const detachOnDisconnect = Boolean(state.detachedRunsEnabled && activeSpace?.kind === "personal");
  const timeLabel = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  const localEntryId = `turn_pending_${Date.now()}`;
  const clientRequestId = `req_${Date.now()}`;

  // Append ONLY the user prompt; assistant output comes exclusively from real server stream/turns.
  ctx.patch({
    promptDraft: "",
    threads: state.threads.map((t) =>
      t.id === thread.id
        ? {
            ...t,
            updatedLabel: "刚刚",
            status: "working",
            messages: [
              ...t.messages,
              { id: `u_${localEntryId}`, entryId: localEntryId, kind: "user_turn", text, timestampLabel: timeLabel },
            ],
          }
        : t,
    ),
  });

  let seq = 0;
  let activeRunId: string | null = null;
  let activeTurnId: string | null = null;
  let receivedAnyStreamEvent = false;

  const mapSseToolStatus = (raw: unknown): "running" | "ok" | "error" | "blocked" | "suspended" => {
    if (raw === "ok" || raw === "error" || raw === "blocked" || raw === "suspended" || raw === "running") {
      return raw;
    }
    return "ok";
  };

  try {
    const streamRes = await ctx.client.runTurnStream(
      {
        spaceId: thread.spaceId,
        conversationId: thread.conversationId,
        prompt: text,
        stream: true,
        detachOnDisconnect,
        clientRequestId,
      },
      (frame) => {
        receivedAnyStreamEvent = true;
        let payload: Record<string, unknown> = {};
        try {
          payload = JSON.parse(frame.data) as Record<string, unknown>;
        } catch {
          return;
        }
        if (typeof payload.runId === "string") {
          activeRunId = payload.runId;
        }
        if (typeof payload.turnId === "string") {
          activeTurnId = payload.turnId;
        }
        if (frame.event === "meta" || frame.event === "accepted") {
          const curState = ctx.getState();
          ctx.patch({
            threads: curState.threads.map((t) =>
              t.id === thread.id
                ? {
                    ...t,
                    messages: t.messages.map((m) =>
                      m.id === `u_${localEntryId}`
                        ? { ...m, runId: activeRunId ?? m.runId }
                        : m,
                    ),
                  }
                : t,
            ),
            liveActivity: {
              ...curState.liveActivity,
              visible: true,
              spaceId: thread.spaceId,
              conversationId: thread.conversationId,
              runId: activeRunId,
              threadId: thread.id,
              status: "working",
              paused: false,
              title: text.slice(0, 32),
              stepLabel: "处理中 · 正在同步本机进展",
            },
          });
        } else if (frame.event === "delta" || frame.event === "text_delta") {
          const delta = typeof payload.delta === "string" ? payload.delta : typeof payload.text === "string" ? payload.text : "";
          if (delta) {
            seq += 1;
            ctx.ledger.applyStreamFragment(thread.spaceId, thread.conversationId, {
              kind: "text",
              entryId: localEntryId,
              runId: activeRunId,
              turnId: activeTurnId,
              sequenceNo: seq,
              delta,
              receivedAtMs: Date.now(),
            });
          }
        } else if (frame.event === "thinking" || frame.event === "thinking_delta") {
          const delta = typeof payload.delta === "string" ? payload.delta : "";
          if (delta) {
            seq += 1;
            ctx.ledger.applyStreamFragment(thread.spaceId, thread.conversationId, {
              kind: "thinking",
              entryId: localEntryId,
              runId: activeRunId,
              turnId: activeTurnId,
              sequenceNo: seq,
              delta,
              receivedAtMs: Date.now(),
            });
          }
        } else if (frame.event === "tool_start" && typeof payload.toolName === "string") {
          seq += 1;
          ctx.ledger.applyStreamFragment(thread.spaceId, thread.conversationId, {
            kind: "tool",
            entryId: localEntryId,
            runId: activeRunId,
            turnId: activeTurnId,
            sequenceNo: seq,
            tool: {
              callId: typeof payload.callId === "string" ? payload.callId : undefined,
              toolName: payload.toolName,
              status: "running",
              ...(typeof payload.stepIndex === "number" ? { stepIndex: payload.stepIndex } : {}),
            },
            receivedAtMs: Date.now(),
          });
        } else if (frame.event === "tool_end" && typeof payload.toolName === "string") {
          seq += 1;
          ctx.ledger.applyStreamFragment(thread.spaceId, thread.conversationId, {
            kind: "tool",
            entryId: localEntryId,
            runId: activeRunId,
            turnId: activeTurnId,
            sequenceNo: seq,
            tool: {
              callId: typeof payload.callId === "string" ? payload.callId : undefined,
              toolName: payload.toolName,
              status: mapSseToolStatus(payload.status),
            },
            receivedAtMs: Date.now(),
          });
        } else if (frame.event === "tool_call") {
          const tc = payload.toolCall as Record<string, unknown> | undefined;
          const toolName = typeof tc?.name === "string" ? tc.name : null;
          if (toolName) {
            seq += 1;
            const callId =
              typeof tc?.id === "string"
                ? tc.id
                : typeof tc?.callId === "string"
                  ? tc.callId
                  : undefined;
            ctx.ledger.applyStreamFragment(thread.spaceId, thread.conversationId, {
              kind: "tool",
              entryId: localEntryId,
              runId: activeRunId,
              turnId: activeTurnId,
              sequenceNo: seq,
              tool: { callId, toolName, status: "running" },
              receivedAtMs: Date.now(),
            });
          }
        } else if (frame.event === "tool_update") {
          const delta = typeof payload.delta === "string" ? payload.delta.trim() : "";
          const toolName = typeof payload.toolName === "string" ? payload.toolName : "tool";
          if (delta) {
            const prevLive = ctx.getState().liveActivity;
            const line = `[${toolName}] ${delta}`;
            ctx.patch({
              liveActivity: {
                ...prevLive,
                visible: true,
                terminalLines: [...prevLive.terminalLines, line].slice(-120),
              },
            });
          }
        } else if (frame.event === "s2_status") {
          const detail = typeof payload.detail === "string" ? payload.detail.trim() : "";
          const attempt = typeof payload.attempt === "number" ? payload.attempt : null;
          const maxAttempts = typeof payload.maxAttempts === "number" ? payload.maxAttempts : null;
          const suffix = attempt !== null && maxAttempts !== null ? `（第 ${attempt}/${maxAttempts} 次）` : "";
          const stepLabel = detail ? `${detail}${suffix}` : (suffix ? `处理进展同步中${suffix}` : "处理进展同步中…");
          const prevLive = ctx.getState().liveActivity;
          ctx.patch({
            liveActivity: {
              ...prevLive,
              visible: true,
              stepLabel,
            },
          });
        } else if (frame.event === "tool" && typeof payload.toolName === "string") {
          seq += 1;
          ctx.ledger.applyStreamFragment(thread.spaceId, thread.conversationId, {
            kind: "tool",
            entryId: localEntryId,
            runId: activeRunId,
            turnId: activeTurnId,
            sequenceNo: seq,
            tool: {
              callId: typeof payload.callId === "string" ? payload.callId : undefined,
              toolName: payload.toolName,
              status: mapSseToolStatus(payload.status),
            },
            receivedAtMs: Date.now(),
          });
        } else if (frame.event === "error") {
          const msg = typeof payload.error === "string" ? payload.error : "处理未能完成";
          ctx.showToast(msg);
        }
      },
    );

    const fb = streamRes.jsonFallback;
    if (fb && fb.accepted === true && typeof fb.runId === "string") {
      activeRunId = fb.runId;
      ctx.patch({
        liveActivity: {
          ...ctx.getState().liveActivity,
          visible: true,
          spaceId: thread.spaceId,
          conversationId: thread.conversationId,
          runId: activeRunId,
          threadId: thread.id,
          status: "working",
          paused: false,
          title: text.slice(0, 32),
          stepLabel: "已接收后台任务，等待实况进展…",
        },
      });
      await reconcileLiveRunStatus(ctx, thread.spaceId, activeRunId);
      return true;
    }

    if (activeRunId && ctx.getState().detachedRunsEnabled) {
      await reconcileLiveRunStatus(ctx, thread.spaceId, activeRunId);
    }
    if (receivedAnyStreamEvent || fb) {
      await ctx.refreshThreadTurns(thread.spaceId, thread.conversationId);
      // Clean up optimistic placeholder if the committed turn is already present in ledger
      const snap = ctx.ledger.getThreadSnapshot(thread.id);
      if (snap && (activeTurnId ? snap.turns.some((t) => t.id === activeTurnId) : snap.turns.length > 0)) {
        const cur = ctx.getState();
        const hasPendingOpt = cur.threads.some(
          (t) => t.id === thread.id && t.messages.some((m) => m.id === `u_${localEntryId}`),
        );
        if (hasPendingOpt) {
          ctx.patch({
            threads: cur.threads.map((t) =>
              t.id === thread.id
                ? { ...t, messages: t.messages.filter((m) => m.id !== `u_${localEntryId}`) }
                : t,
            ),
          });
        }
      }
    }
    return true;
  } catch (err) {
    if (handleShred410IfPresent(ctx, err, thread.spaceId)) return false;
    ctx.patch({
      threads: ctx.getState().threads.map((t) => (t.id === thread.id ? { ...t, status: "error" } : t)),
    });
    ctx.showToast(describeDaemonError(err, "发送消息失败，请稍后重试"));
    return false;
  }
}

export async function hydrateSuspendedFiberDetail(
  ctx: LiveActionContext,
  spaceId: string,
  conversationId: string,
  fiberId: string,
): Promise<void> {
  if (ctx.ledger.getSnapshot().shreddedSpaceIds.includes(spaceId)) return;
  try {
    const { fiber } = await ctx.client.getS2Fiber(spaceId, fiberId);
    if (fiber.status !== "suspended") return;
    const targetConversationId = fiber.conversationId ?? conversationId;
    const nextSnapshotFlags = {
      ...(ctx.getState().fiberSnapshotFlags ?? {}),
      [fiber.fiberId]: Boolean(fiber.hasResumeSnapshot),
    };
    const nextRevokeProposals = fiber.grantRevokeProposal
      ? {
          ...(ctx.getState().fiberRevokeProposals ?? {}),
          [fiber.fiberId]: {
            grantId: fiber.grantRevokeProposal.grantId,
            canonicalMountRoot: fiber.grantRevokeProposal.canonicalMountRoot,
            term: fiber.grantRevokeProposal.term,
            proposalDigestSha256: fiber.grantRevokeProposal.proposalDigestSha256,
          },
        }
      : undefined;
    ctx.patch({
      fiberSnapshotFlags: nextSnapshotFlags,
      ...(nextRevokeProposals ? { fiberRevokeProposals: nextRevokeProposals } : {}),
    });
    ctx.ledger.registerApprovalCard(
      spaceId,
      targetConversationId,
      {
        fiberId: fiber.fiberId,
        kind: fiber.kind,
        summary: fiber.summary,
        approvalHorizon: deriveFiberApprovalHorizon(fiber),
        ...(fiber.targetMountRoot ? { targetMountRoot: fiber.targetMountRoot } : {}),
        ...(fiber.batchId ? { batchId: fiber.batchId } : {}),
        ...(fiber.grantProposal ? { grantProposal: fiber.grantProposal } : {}),
        ...(fiber.allowInPlaceTermOverride ? { allowInPlaceTermOverride: true } : {}),
        ...(fiber.allowedTermOverridePresets && fiber.allowedTermOverridePresets.length > 0
          ? { allowedTermOverridePresets: [...fiber.allowedTermOverridePresets] }
          : {}),
        ...(fiber.entrustmentScopeCandidate ? { entrustmentScopeCandidate: fiber.entrustmentScopeCandidate } : {}),
      },
      Date.now(),
    );
  } catch (err) {
    handleShred410IfPresent(ctx, err, spaceId);
  }
}

export async function reconcileLiveRunStatus(
  ctx: LiveActionContext,
  spaceId: string,
  runId: string,
): Promise<void> {
  if (ctx.ledger.getSnapshot().shreddedSpaceIds.includes(spaceId)) return;
  try {
    const view = await ctx.client.getS2RunStatus(spaceId, runId);
    ctx.ledger.reconcileRunStatus(view, Date.now());
    const lastBatch = view.batches.at(-1)?.batchId ?? null;
    if (lastBatch) {
      ctx.patch({ lastBatchId: lastBatch });
    }
    if (view.suspendedFiberId && view.conversationId) {
      await hydrateSuspendedFiberDetail(ctx, spaceId, view.conversationId, view.suspendedFiberId);
    }
    if (view.conversationId && view.hasCommittedTurn) {
      await ctx.refreshThreadTurns(spaceId, view.conversationId);
    }
  } catch (err) {
    handleShred410IfPresent(ctx, err, spaceId);
  }
}

/**
 * [B-2] & [M-1] Honest live-mode approval & C3 revocation settlement:
 * - Always uses real ledger-registered `entryId` (`findRealEntryIdForFiber`).
 * - C3 revoke sends `resumeS2Fiber(..., { grantDecision: { mode: "revoke", proposalDigestSha256 } })`.
 * - Non-409 errors call `ledger.releaseFiberDecision(fiberId)` and NEVER fake `settled`.
 */
export async function executeLiveDecideApproval(
  ctx: LiveActionContext,
  thread: WorkbenchThreadItem,
  fiberId: string,
  approved: boolean,
  opts?: { preset?: ApprovalTermOverridePreset; customExpiresAtMs?: number; isRevoke?: boolean; grantId?: string },
): Promise<boolean> {
  const approvalModel = thread.messages.find((m) => m.approval?.fiberId === fiberId)?.approval;
  const entryId = findRealEntryIdForFiber(ctx.ledger, thread.id, fiberId) ?? approvalModel?.entryId ?? null;
  if (!entryId) {
    ctx.showToast("未找到对应的确认记录，请刷新对话后重试。");
    return false;
  }

  const beginRes = ctx.ledger.beginFiberDecision({
    spaceId: thread.spaceId,
    conversationId: thread.conversationId,
    entryId,
    fiberId,
    approved,
    occurredAtMs: Date.now(),
    sourceSurface: "chat_card",
  });
  if (!beginRes.applied) {
    ctx.showToast("这条确认正在处理中或已完成。");
    return false;
  }

  try {
    const digest = approvalModel?.proposalDigestSha256;
    const grantDecision =
      approved && opts?.isRevoke && digest
        ? buildRevokeGrantDecision(digest)
        : approved && opts?.preset && digest
          ? presetToGrantDecision(opts.preset, digest, opts.customExpiresAtMs)
          : undefined;

    const shouldContinueRun = approved && approvalModel?.hasResumeSnapshot !== false;
    const res = await ctx.client.resumeS2Fiber(thread.spaceId, fiberId, {
      approved,
      continueRun: shouldContinueRun,
      grantDecision,
    });
    ctx.ledger.reconcileResumeResponse(
      thread.spaceId,
      thread.conversationId,
      entryId,
      fiberId,
      res,
      Date.now(),
    );
    if (res.batchId) {
      ctx.patch({ lastBatchId: res.batchId });
    }
    if (
      res.grantOutcome?.status === "created" ||
      res.grantRevokeOutcome?.status === "revoked" ||
      (approved && (opts?.isRevoke || grantDecision?.mode === "entrust"))
    ) {
      await ctx.refreshGrants?.(thread.spaceId);
    }
    ctx.showToast(
      opts?.isRevoke
        ? approved
          ? "已立即收回目录持续权限，已保存文件完好保留。"
          : "已保持当前目录权限。"
        : approved
          ? "已确认授权，Silan 正在继续推进。"
          : "已取消此次操作。",
    );
    return true;
  } catch (err) {
    if (handleShred410IfPresent(ctx, err, thread.spaceId)) return false;
    if (err instanceof DaemonApiError && err.conflict409) {
      ctx.ledger.dispatch(thread.id, {
        kind: "conflict_409",
        error: err.conflict409,
        occurredAtMs: Date.now(),
      });
      ctx.showToast(describeDaemonError(err, "这条确认已在其他入口处理或前提已更新"));
      return false;
    }
    // [B-2]: Transient/5xx/404/network error MUST unlock the fiber back to pending!
    ctx.ledger.releaseFiberDecision(fiberId);
    ctx.showToast(describeDaemonError(err, "提交确认失败，请稍后重试"));
    return false;
  }
}

export async function executeLiveSaveNoteParagraph(
  ctx: LiveActionContext,
  noteId: string,
  blockId: string,
  nextContent: string,
  baseRevisionOverride?: number,
): Promise<boolean> {
  return executeLiveSaveNoteOperations(
    ctx,
    noteId,
    [{ op: "update", blockId, content: nextContent }],
    baseRevisionOverride,
  );
}

export async function executeLiveSaveNoteOperations(
  ctx: LiveActionContext,
  noteId: string,
  operations: readonly NoteEditOperationInput[],
  baseRevisionOverride?: number,
): Promise<boolean> {
  const note = ctx.getState().notes[noteId];
  if (!note || operations.length === 0) return false;
  const baseRevision = baseRevisionOverride ?? note.revision;
  const firstUpdate = operations.find((o) => o.op === "update" && o.blockId);
  const blockId = firstUpdate?.blockId ?? note.blocks.find((b) => b.kind !== "surface")?.id ?? "";
  const nextContent = firstUpdate?.content ?? operations.find((o) => o.content !== undefined)?.content ?? "";
  try {
    const res = await ctx.client.editNote(note.spaceId, note.id, {
      baseRevision,
      operations,
    });
    ctx.patch({
      notes: {
        ...ctx.getState().notes,
        [noteId]: {
          ...mapDaemonNote(res.note, note, "已与本机同步"),
          syncState: { kind: "manual_edit_unread", savedRevision: res.note.revision, savedAtLabel: "刚刚" },
          conflict409: null,
        },
      },
    });
    ctx.showToast(`已保存第 ${res.note.revision} 版，相邻模块保持完好。`);
    return true;
  } catch (err) {
    if (handleShred410IfPresent(ctx, err, note.spaceId)) return false;
    if (err instanceof DaemonApiError && err.conflict409?.code === "revision_conflict") {
      const serverConflicts = err.conflict409.conflicts ?? [];
      const fallbackBlock = note.blocks.find((b) => b.id === blockId);
      const conflicts: ThreeWayConflictBlockItem[] =
        serverConflicts.length > 0
          ? serverConflicts.map((c) => {
              const opMatch = operations.find((o) => o.blockId === c.blockId && o.content !== undefined);
              const humanText = opMatch?.content ?? nextContent;
              const agentText = c.currentContent ?? c.attemptedContent ?? fallbackBlock?.content ?? "";
              return {
                blockId: c.blockId,
                conflictKind: c.kind,
                humanVersion: {
                  text: humanText,
                  savedAtLabel: "刚刚手改",
                  highlightRange: computeDiffHighlightRange(humanText, agentText),
                },
                agentProposal: {
                  text: agentText,
                  baseRevision: err.conflict409?.expectedRevision ?? baseRevision,
                  highlightRange: computeDiffHighlightRange(agentText, humanText),
                },
                resolutionState: "unresolved",
              };
            })
          : [
              {
                blockId,
                conflictKind: "modified",
                humanVersion: {
                  text: nextContent,
                  savedAtLabel: "刚刚手改",
                  highlightRange: computeDiffHighlightRange(nextContent, fallbackBlock?.content ?? ""),
                },
                agentProposal: {
                  text: fallbackBlock?.content ?? "",
                  baseRevision: err.conflict409.expectedRevision ?? baseRevision,
                  highlightRange: computeDiffHighlightRange(fallbackBlock?.content ?? "", nextContent),
                },
                resolutionState: "unresolved",
              },
            ];
      ctx.patch({
        notes: {
          ...ctx.getState().notes,
          [noteId]: {
            ...note,
            syncState: { kind: "conflict_pending", conflictCount: Math.max(1, conflicts.length) },
            conflict409: {
              baseRevision: err.conflict409.expectedRevision ?? baseRevision,
              currentRevision: err.conflict409.actualRevision ?? Math.max(note.revision, baseRevision + 1),
              preservedCleanBlockCount: Math.max(1, note.blocks.length - conflicts.length),
              blocks: conflicts,
            },
          },
        },
      });
      return false;
    }
    // [B-2]: Never fall back to local fake revision bump on live server error!
    ctx.showToast(describeDaemonError(err, "保存动态笔记失败，你的编辑内容未丢失"));
    return false;
  }
}

export async function executeLiveResolveNoteConflict(
  ctx: LiveActionContext,
  noteId: string,
  blockId: string,
  choice: "kept_human" | "accepted_agent" | "merged_manually",
  mergedText?: string,
): Promise<boolean> {
  const note = ctx.getState().notes[noteId];
  if (!note?.conflict409) return false;
  const target = note.conflict409.blocks.find((b) => b.blockId === blockId);
  const chosenText =
    choice === "kept_human"
      ? target?.humanVersion.text
      : choice === "accepted_agent"
        ? target?.agentProposal.text
        : (mergedText ?? target?.humanVersion.text);
  if (chosenText === undefined) return false;

  try {
    const res = await ctx.client.editNote(note.spaceId, note.id, {
      baseRevision: note.conflict409.currentRevision,
      operations: [{ op: "update", blockId, content: chosenText }],
    });
    const nextBlocks = note.conflict409.blocks.map((b) =>
      b.blockId === blockId ? { ...b, resolutionState: choice } : b,
    );
    const unresolved = nextBlocks.filter((b) => b.resolutionState === "unresolved").length;
    ctx.patch({
      notes: {
        ...ctx.getState().notes,
        [noteId]: {
          ...mapDaemonNote(res.note, note, `已合并保存第 ${res.note.revision} 版`),
          syncState:
            unresolved === 0
              ? { kind: "synced", updatedLabel: `已合并保存第 ${res.note.revision} 版` }
              : { kind: "conflict_pending", conflictCount: unresolved },
          conflict409: unresolved === 0 ? null : { ...note.conflict409, currentRevision: res.note.revision, blocks: nextBlocks },
        },
      },
    });
    ctx.showToast(`已写回合并结果至第 ${res.note.revision} 版。`);
    return true;
  } catch (err) {
    if (handleShred410IfPresent(ctx, err, note.spaceId)) return false;
    ctx.showToast(describeDaemonError(err, "写回冲突合并版本失败"));
    return false;
  }
}

export async function executeLiveUndoLastBatch(ctx: LiveActionContext): Promise<boolean> {
  const spaceId = ctx.getState().activeSpaceId;
  if (!spaceId) {
    ctx.showToast("当前空间没有可撤回的批量修改记录。");
    return false;
  }
  try {
    const listed = await ctx.client.listS2Batches(spaceId);
    const undoableStatuses = new Set<string>(["committed", "partially_applied"]);
    const candidate = listed.batches
      .map((batch, idx) => ({ batch, idx }))
      .filter(({ batch }) => undoableStatuses.has(batch.status))
      .sort(
        (a, b) =>
          b.batch.updatedAtMs - a.batch.updatedAtMs ||
          b.batch.createdAtMs - a.batch.createdAtMs ||
          b.idx - a.idx,
      )[0]?.batch;
    const batchId = candidate?.batchId ?? null;
    if (!batchId) {
      ctx.patch({ lastBatchId: null });
      ctx.showToast("当前空间没有可撤回的批量修改记录。");
      return false;
    }
    const undoRes = await ctx.client.undoS2Batch(spaceId, batchId);
    const isPartialConflict = undoRes?.status === "undo_partial_conflict";
    const conflictCount = Array.isArray(undoRes?.conflictPaths) ? undoRes.conflictPaths.length : 0;
    const refreshedNotes = await ctx.client.listNotes(spaceId).catch(() => null);
    const curNotes = ctx.getState().notes;
    const updatedLabel = isPartialConflict ? "已部分撤回并保留人工改动" : "已撤回并同步";
    const nextNotes = refreshedNotes
      ? {
          ...curNotes,
          ...Object.fromEntries(
            refreshedNotes.notes.map((n) => [n.id, mapDaemonNote(n, curNotes[n.id], updatedLabel)]),
          ),
        }
      : curNotes;
    ctx.patch({ lastBatchId: null, notes: nextNotes });
    ctx.showToast(
      isPartialConflict
        ? conflictCount > 0
          ? `已保留 ${conflictCount} 项含人工改动的条目，其余批处理变更已安全撤回。`
          : "已保留含人工改动的冲突条目，其余批处理变更已安全撤回。"
        : "已按份核验文件摘要并撤回上一轮批量修改。",
    );
    return true;
  } catch (err) {
    if (handleShred410IfPresent(ctx, err, spaceId)) return false;
    ctx.showToast(describeDaemonError(err, "撤回本轮修改失败"));
    return false;
  }
}

export async function executeLiveStopRun(ctx: LiveActionContext): Promise<boolean> {
  const live = ctx.getState().liveActivity;
  const spaceId = live.spaceId ?? ctx.getState().activeSpaceId;
  const conversationId = live.conversationId ?? "conv_default";
  if (!live.runId || !spaceId) {
    ctx.showToast("当前没有可停止的后台运行任务。");
    return false;
  }
  try {
    const res = await ctx.client.stopS2Run(spaceId, live.runId);
    // [B-4] Rule 7: reconcile real stop response (stop_requested stays stopping until terminal settlement!)
    ctx.ledger.reconcileStopResponse(spaceId, conversationId, res, Date.now());
    ctx.showToast(
      res.alreadyTerminal
        ? "该任务已结束，已保存的笔记与文件完好保留。"
        : "已发出停止指令，正在等待本机确认结算。",
    );
    return true;
  } catch (err) {
    if (handleShred410IfPresent(ctx, err, spaceId)) return false;
    ctx.showToast(describeDaemonError(err, "停止当前任务失败"));
    return false;
  }
}

export async function executeSelectMountedFile(ctx: LiveActionContext, fileId: string): Promise<void> {
  ctx.patch({ selectedFileId: fileId });
  const state = ctx.getState();
  if (state.connectionMode !== "live") return;
  const file = state.files.find((f) => f.id === fileId);
  if (!file || file.kind !== "file" || !state.activeSpaceId) return;
  try {
    const read = await ctx.client.readFile(state.activeSpaceId, file.path);
    ctx.patch({
      files: ctx.getState().files.map((f) =>
        f.id === fileId ? { ...f, previewText: read.content, updatedLabel: "已读取" } : f,
      ),
    });
  } catch (err) {
    if (handleShred410IfPresent(ctx, err, state.activeSpaceId)) return;
    ctx.showToast(describeDaemonError(err, "读取文件内容失败"));
  }
}

export async function executeArchiveSpace(ctx: LiveActionContext, spaceId: string): Promise<boolean> {
  if (ctx.getState().connectionMode === "live") {
    try {
      await ctx.client.archiveSpace(spaceId);
    } catch (err) {
      handleShred410IfPresent(ctx, err, spaceId);
      ctx.showToast(describeDaemonError(err, "归档空间失败"));
      return false;
    }
  }
  ctx.patch({
    spaces: ctx.getState().spaces.map((s) => (s.id === spaceId ? { ...s, archived: true } : s)),
    forgetDialogSpaceId: null,
  });
  ctx.showToast("已将该空间归档（可随时唤醒恢复）。");
  return true;
}

export async function executeConfirmForgetSpace(ctx: LiveActionContext, spaceId: string): Promise<boolean> {
  const targetSpace = ctx.getState().spaces.find((s) => s.id === spaceId);
  if (ctx.getState().connectionMode === "live") {
    try {
      await ctx.client.deleteSpaceAndShred(spaceId);
    } catch (err) {
      // [B-2]: On 409 SpaceHasActiveLegalHold or any error, NEVER purge space or fake success!
      if (handleShred410IfPresent(ctx, err, spaceId)) {
        ctx.patch({ forgetDialogSpaceId: null });
        return true;
      }
      ctx.patch({ forgetDialogSpaceId: null });
      ctx.showToast(describeDaemonError(err, "彻底遗忘空间失败"));
      return false;
    }
  }
  ctx.ledger.reconcileShredded410(
    {
      code: "compartment_shredded",
      error: "Space shredded",
      compartmentId: targetSpace?.compartmentId,
      shreddedSpaceId: spaceId,
    },
    { spaceId, compartmentId: targetSpace?.compartmentId },
  );
  ctx.patch({ forgetDialogSpaceId: null });
  ctx.showToast("已物理清理该空间的本地缓存与记录。");
  return true;
}

export async function executeRevokeAuthorizedDevice(
  ctx: LiveActionContext,
  deviceId: string,
): Promise<boolean> {
  const target = ctx.getState().devices.find((d) => d.deviceId === deviceId);
  if (!target || target.isCurrentDevice) return false;
  if (ctx.getState().connectionMode === "live") {
    try {
      await ctx.client.revokeDevice(deviceId);
    } catch (err) {
      ctx.showToast(describeDaemonError(err, `移除「${target.name}」授权失败`));
      return false;
    }
  }
  ctx.patch({
    devices: ctx.getState().devices.filter((d) => d.deviceId !== deviceId),
    revokedDeviceReceipt: {
      deviceName: target.name,
      stoppedRunningWork: target.presence === "busy",
      localCopyDisclaimer: `「${target.name}」将无法再连接或同步新内容；该设备上先前已下载的本地副本需在设备端自行清理。`,
    },
  });
  ctx.showToast(`已立即移除「${target.name}」的访问授权。`);
  return true;
}
