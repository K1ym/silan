import type {
  ApprovalDecisionState,
  ApprovalTermOverridePreset,
  HonestReceiptKind,
  LiveActivityStatus,
  LiveActivityStepItem,
} from "@silan/ui";
import type {
  FiberLockRecord,
  LedgerStoreSnapshot,
  ReplayLockedReason,
  TerminalRunOutcome,
  ThreadEntryView,
  ThreadStateLedger,
  ThreadViewSnapshot,
} from "../state/index.ts";
import type {
  FiberRevokeProposalMeta,
  MessageApprovalModel,
  WorkbenchLiveActivityState,
  WorkbenchMessageItem,
  WorkbenchState,
  WorkbenchThreadItem,
} from "../workbench/types.ts";

function mapFiberLockToUiDecision(lock: FiberLockRecord): ApprovalDecisionState {
  return lock.state;
}

function mapTerminalOutcomeToReceiptKind(outcome: TerminalRunOutcome | null): HonestReceiptKind {
  if (outcome === "outcome_unknown" || outcome === "compensation_incomplete") return "outcome_unknown";
  if (outcome === "rejected") return "rejected";
  if (outcome === "interrupted") return "interrupted";
  return "partial";
}

function mapThreadPhaseToLiveStatus(
  phase: ThreadEntryView["entry"]["phase"],
  terminalOutcome: TerminalRunOutcome | null,
): LiveActivityStatus {
  if (phase === "streaming" || phase === "detached_running" || phase === "stopping") {
    return "working";
  }
  if (phase === "suspended") return "waiting";
  if (terminalOutcome === "failed_clean" || terminalOutcome === "failed_dirty") return "error";
  return "done";
}

/**
 * Finds the real ledger-registered `entryId` owning `fiberId` (NEVER fabricates `entry_${fiberId}`).
 */
export function findRealEntryIdForFiber(
  ledger: ThreadStateLedger,
  threadId: string,
  fiberId: string,
): string | null {
  const lock = ledger.getFiberLock(fiberId);
  if (lock?.entryId) return lock.entryId;
  const threadSnap = ledger.getThreadSnapshot(threadId);
  if (!threadSnap) return null;
  const match = threadSnap.entries.find((e) => e.entry.suspendedFiberId === fiberId);
  return match?.entry.entryId ?? null;
}

function extractMountDisplayName(mountRoot: string): string {
  const leaf = mountRoot.split(/[\\/]/).filter(Boolean).pop();
  return leaf || mountRoot || "已挂载目录";
}

function formatGrantTermSummary(term: FiberRevokeProposalMeta["term"]): string {
  return term.kind === "until_revoked"
    ? "持续有效 · 直到你撤销"
    : `有限期 · 至 ${new Date(term.expiresAtMs).toLocaleDateString("zh-CN")}`;
}

function inferPresetFromContractHorizon(
  horizon: NonNullable<FiberLockRecord["cardMeta"]>["approvalHorizon"],
): ApprovalTermOverridePreset {
  if (horizon.kind === "until_revoked") return "until_revoked";
  if (horizon.kind === "finite") {
    const remainingMs = horizon.durationMs ?? Math.max(0, horizon.expiresAtMs - Date.now());
    if (remainingMs <= 36 * 60 * 60 * 1000) return "today";
    if (remainingMs >= 25 * 24 * 60 * 60 * 1000) return "30d";
    return "7d";
  }
  return "once_this_turn";
}

function projectLedgerEntriesToMessages(
  threadSnap: ThreadViewSnapshot,
  fiberLocks: Readonly<Record<string, FiberLockRecord>>,
  existingMessages: readonly WorkbenchMessageItem[],
  fiberRevokeProposals: Readonly<Record<string, FiberRevokeProposalMeta>> = {},
  fiberSnapshotFlags: Readonly<Record<string, boolean>> = {},
): WorkbenchMessageItem[] {
  const existingApprovalsByFiber = new Map<string, MessageApprovalModel>();
  const existingUserByEntryId = new Map<string, WorkbenchMessageItem>();
  const existingUserByRunId = new Map<string, WorkbenchMessageItem>();
  const pendingOptimisticUsers: WorkbenchMessageItem[] = [];
  const lockByEntryId = new Map<string, FiberLockRecord>();
  for (const lock of Object.values(fiberLocks)) {
    if (lock.spaceId === threadSnap.spaceId && lock.conversationId === threadSnap.conversationId && lock.entryId) {
      lockByEntryId.set(lock.entryId, lock);
    }
  }

  for (const m of existingMessages) {
    if (m.approval) {
      existingApprovalsByFiber.set(m.approval.fiberId, m.approval);
    }
    if (m.kind === "user_turn") {
      if (m.entryId) existingUserByEntryId.set(m.entryId, m);
      if (m.runId) existingUserByRunId.set(m.runId, m);
      if (m.id.startsWith("u_turn_pending_")) {
        pendingOptimisticUsers.push(m);
      }
    }
  }

  const messages: WorkbenchMessageItem[] = [];
  const turnAssistantIndexByTurnId = new Map<string, number>();

  for (const turn of threadSnap.turns) {
    const timeLabel = new Date(turn.createdAtMs).toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
    });
    messages.push({
      id: `${turn.id}_u`,
      entryId: turn.id,
      kind: "user_turn",
      timestampLabel: timeLabel,
      text: turn.userPrompt,
    });
    turnAssistantIndexByTurnId.set(turn.id, messages.length);
    messages.push({
      id: `${turn.id}_a`,
      entryId: turn.id,
      kind: "assistant_deep",
      timestampLabel: timeLabel,
      text: turn.assistantReply,
      citations: turn.citations.map((c) => ({
        id: c.id,
        label: c.title,
        sourceTitle: c.title,
        evidenceQuote: c.evidenceQuote,
        scopeLabel: c.scope,
      })),
    });
  }

  const consumedOptimisticUserIds = new Set<string>();

  for (const entryView of threadSnap.entries) {
    const entry = entryView.entry;
    const matchedTurnIdx =
      entry.turnId !== null ? turnAssistantIndexByTurnId.get(entry.turnId) : undefined;
    const alreadyInTurns = matchedTurnIdx !== undefined;

    const streamingText = entry.streamText;
    const streamingThinking = entryView.streamProgress.thinkingText;
    const toolSteps = entryView.streamProgress.toolProgress.map((t, idx) => ({
      id: t.callId ?? `${entry.entryId}_tool_${idx}`,
      status:
        t.status === "ok"
          ? ("complete" as const)
          : t.status === "error" || t.status === "blocked"
            ? ("error" as const)
            : t.status === "running"
              ? ("active" as const)
              : ("pending" as const),
      title: t.toolName,
      description: t.status === "suspended" ? "等待你确认后继续" : undefined,
    }));

    const terminalStatusTagMap: Readonly<Record<TerminalRunOutcome, string>> = {
      completed: "已完成",
      stopped: "已停止",
      revoked: "已收回权限",
      interrupted: "已中断",
      failed_clean: "未能完成",
      failed_dirty: "部分已写入",
      rejected: "已取消",
      rolled_back: "已回退",
      compensation_incomplete: "回退待核对",
      outcome_unknown: "结果待确认",
      continuation_incomplete: "后续步骤待续",
    };

    const replayLockedReasonLabelMap: Readonly<Record<ReplayLockedReason, string>> = {
      interrupted_daemon_restart: "服务重启中断了本轮执行，已锁定禁止自动重放，请先人工核对结果。",
      interrupted_daemon_shutdown: "本机服务关闭中断了本轮执行，已锁定禁止自动重放，请先人工核对结果。",
      interrupted_run: "本轮任务已中断，已锁定禁止自动重放，请先核对已有成果。",
      outcome_unknown: "外部操作结果尚未确认，已锁定禁止自动重放，避免重复执行。",
      compensation_incomplete: "部分回退尚未完全确认，已锁定禁止自动重放，请先人工核对。",
      failed_dirty: "本轮已产生部分写入后失败，已锁定禁止自动重放，请先核对已写入内容。",
      replay_forbidden_by_server: "服务端已标记本轮含不可重复副作用，已锁定禁止自动重放。",
      run_in_progress: "任务仍在执行中，暂不可重复提交。",
      compartment_shredded: "该空间已彻底遗忘并物理清理，无法重放历史操作。",
    };

    const hasPendingSuspension = Boolean(entryView.twoLineReceipt?.pendingSuspension);
    const isNonTrivialOutcome =
      Boolean(entryView.terminalOutcome && entryView.terminalOutcome !== "completed") ||
      !entryView.canReplay ||
      hasPendingSuspension;
    const hasReceipt = isNonTrivialOutcome;

    const receipt = hasReceipt
      ? {
          receiptKind: mapTerminalOutcomeToReceiptKind(entryView.terminalOutcome),
          committedLine:
            entryView.twoLineReceipt?.actionLine ??
            (entryView.terminalOutcome === "stopped"
              ? "已按你的指令停止本轮处理，已保存成果完好保留。"
              : entryView.terminalOutcome === "outcome_unknown"
                ? "本轮外部操作结果尚未确认，已锁定禁止自动重放。"
                : "本轮任务已结算。"),
          remainingLine:
            entryView.twoLineReceipt?.remainingLine ??
            (!entryView.canReplay ? "需由你人工核对结果后再决定下一步。" : "无未完成遗留项。"),
          replayForbidden: !entryView.canReplay,
          replayForbiddenReason: entryView.replayLockedReason
            ? replayLockedReasonLabelMap[entryView.replayLockedReason]
            : undefined,
          statusTag: entryView.terminalOutcome
            ? (terminalStatusTagMap[entryView.terminalOutcome] ?? "已结算")
            : undefined,
        }
      : undefined;

    const matchedTurnReply =
      matchedTurnIdx !== undefined ? (messages[matchedTurnIdx]?.text ?? "").trim() : streamingText.trim();
    const pyramid = entryView.pyramidSummary;
    const pyramidRedundantWithReply =
      pyramid !== null &&
      pyramid.artifactRefs.length === 0 &&
      !pyramid.pendingDecision &&
      matchedTurnReply.length > 0 &&
      matchedTurnReply.startsWith(pyramid.headline.trim().slice(0, 48));

    const awayReport =
      pyramid && !pyramidRedundantWithReply
        ? {
            eyebrowLabel: "离页完成汇报",
            elapsedLabel: "已完成",
            headline: pyramid.headline,
            evidenceBullets: pyramid.evidenceBullets.map((text, idx) => ({
              id: `${entry.entryId}_ev_${idx}`,
              lead: `依据 ${idx + 1}`,
              text,
            })),
            immediateApprovalBypass:
              pyramid.pendingDecision?.urgency === "immediate_approval",
            immediateApprovalPrompt: pyramid.pendingDecision?.prompt,
            artifacts: pyramid.artifactRefs.map((ref) => ({
              id: ref.id,
              tabId: ref.kind === "note" ? `tab_note_${ref.id}` : "tab_files_live",
              kind: ref.kind,
              title: ref.label,
              metaLabel: ref.revision ? `第 ${ref.revision} 版` : "原件",
            })),
          }
        : undefined;

    const effectiveFiberId = entry.suspendedFiberId ?? lockByEntryId.get(entry.entryId)?.fiberId ?? null;
    const cardMeta = effectiveFiberId ? (fiberLocks[effectiveFiberId]?.cardMeta ?? null) : null;
    const prevApproval = effectiveFiberId ? existingApprovalsByFiber.get(effectiveFiberId) : undefined;
    const inlineRevokeProposal =
      (cardMeta as { grantRevokeProposal?: FiberRevokeProposalMeta | null } | null)?.grantRevokeProposal ?? null;
    const revokeProposal = effectiveFiberId
      ? (fiberRevokeProposals[effectiveFiberId] ?? inlineRevokeProposal)
      : null;

    let approval: MessageApprovalModel | undefined = prevApproval;
    if (effectiveFiberId && (revokeProposal || cardMeta)) {
      const hasResumeSnapshot =
        effectiveFiberId in fiberSnapshotFlags
          ? fiberSnapshotFlags[effectiveFiberId]
          : prevApproval?.hasResumeSnapshot;
      if (revokeProposal) {
        const folderDisplayName = extractMountDisplayName(revokeProposal.canonicalMountRoot);
        approval = {
          fiberId: effectiveFiberId,
          entryId: entry.entryId,
          kind: "c3_revoke",
          horizon: cardMeta?.approvalHorizon ?? prevApproval?.horizon ?? { kind: "once_this_turn" },
          allowInPlaceTermOverride: false,
          proposedPreset: "once_this_turn",
          selectedPreset: "once_this_turn",
          question: cardMeta?.summary ?? prevApproval?.question ?? `确认立即收回「${folderDisplayName}」目录的持续权限？`,
          boundarySummary: `仅限目录 ${revokeProposal.canonicalMountRoot}`,
          detailsLines: prevApproval?.detailsLines ?? [cardMeta?.summary ?? `收回目录「${folderDisplayName}」的持续授权`],
          proposalDigestSha256: revokeProposal.proposalDigestSha256,
          grantId: revokeProposal.grantId,
          folderDisplayName,
          currentTermSummary: prevApproval?.currentTermSummary ?? formatGrantTermSummary(revokeProposal.term),
          activeRunCount: prevApproval?.activeRunCount ?? 0,
          hasResumeSnapshot,
        };
      } else if (cardMeta) {
        const defaultPreset = inferPresetFromContractHorizon(cardMeta.approvalHorizon);
        approval = {
          fiberId: effectiveFiberId,
          entryId: entry.entryId,
          kind: prevApproval?.kind ?? "grant_or_action",
          horizon: prevApproval?.horizon ?? cardMeta.approvalHorizon,
          allowInPlaceTermOverride:
            prevApproval?.allowInPlaceTermOverride ?? Boolean(cardMeta.allowInPlaceTermOverride),
          allowedTermOverridePresets:
            cardMeta.allowedTermOverridePresets ?? prevApproval?.allowedTermOverridePresets,
          proposedPreset: prevApproval?.proposedPreset ?? defaultPreset,
          selectedPreset: prevApproval?.selectedPreset ?? defaultPreset,
          customExpiresAtMs: prevApproval?.customExpiresAtMs,
          question: cardMeta.summary,
          boundarySummary:
            prevApproval?.boundarySummary ??
            (cardMeta.targetMountRoot
              ? `仅限目录 ${cardMeta.targetMountRoot}`
              : "仅执行本次确认的范围内动作"),
          detailsLines: prevApproval?.detailsLines ?? [cardMeta.summary],
          proposalDigestSha256:
            cardMeta.grantProposal?.proposalDigestSha256 ??
            cardMeta.entrustmentScopeCandidate?.scopeDigestSha256 ??
            prevApproval?.proposalDigestSha256,
          grantId: prevApproval?.grantId,
          folderDisplayName: prevApproval?.folderDisplayName,
          currentTermSummary: prevApproval?.currentTermSummary,
          activeRunCount: prevApproval?.activeRunCount,
          isTermEdited: prevApproval?.isTermEdited,
          hasResumeSnapshot,
        };
      }
    }

    const isStreaming =
      entry.phase === "streaming" ||
      entry.phase === "detached_running" ||
      entry.phase === "stopping";
    const thinkingSummary = streamingThinking
      ? streamingThinking.slice(0, 60)
      : toolSteps.length > 0
        ? `已执行 ${toolSteps.length} 项步骤`
        : undefined;

    // [R2-B1]: When already committed in `threadSnap.turns`, NEVER emit a duplicate assistant bubble!
    // Merge receipt / awayReport / approval / thinkingSteps onto the committed `${entry.turnId}_a` message.
    if (alreadyInTurns) {
      const matchedOptUser =
        existingUserByEntryId.get(entry.entryId) ??
        (entry.runId ? existingUserByRunId.get(entry.runId) : undefined);
      if (matchedOptUser) consumedOptimisticUserIds.add(matchedOptUser.id);

      const baseMsg = messages[matchedTurnIdx]!;
      messages[matchedTurnIdx] = {
        ...baseMsg,
        runId: entry.runId ?? baseMsg.runId,
        ...(thinkingSummary ? { thinkingStatus: "done" as const, thinkingSummary } : {}),
        ...(toolSteps.length > 0 ? { thinkingSteps: toolSteps } : {}),
        ...(receipt ? { receipt } : {}),
        ...(awayReport ? { awayReport } : {}),
        ...(approval ? { approval } : {}),
      };
      continue;
    }

    // [R2-B1]: While streaming / uncommitted, keep the matching optimistic user_turn right before the assistant stream!
    const matchedUser =
      existingUserByEntryId.get(entry.entryId) ??
      (entry.runId ? existingUserByRunId.get(entry.runId) : undefined) ??
      (isStreaming
        ? pendingOptimisticUsers.find((u) => !consumedOptimisticUserIds.has(u.id))
        : undefined);
    if (matchedUser && !consumedOptimisticUserIds.has(matchedUser.id)) {
      consumedOptimisticUserIds.add(matchedUser.id);
      messages.push(matchedUser);
    }

    messages.push({
      id: `ledger_${entry.entryId}`,
      entryId: entry.entryId,
      runId: entry.runId,
      kind: "assistant_deep",
      streaming: isStreaming,
      text: streamingText || (isStreaming ? "正在处理中…" : undefined),
      thinkingStatus: isStreaming ? "thinking" : "done",
      thinkingSummary,
      thinkingSteps: toolSteps.length > 0 ? toolSteps : undefined,
      receipt,
      awayReport,
      approval,
    });
  }

  // Keep any still-pending local user_turn that hasn't produced its first stream fragment or committed turn yet
  for (const pendingUser of pendingOptimisticUsers) {
    if (consumedOptimisticUserIds.has(pendingUser.id)) continue;
    const alreadyCommittedByTurn =
      pendingUser.entryId !== undefined && turnAssistantIndexByTurnId.has(pendingUser.entryId);
    if (!alreadyCommittedByTurn) {
      messages.push(pendingUser);
    }
  }

  return messages;
}

function projectLiveActivityFromLedger(
  ledgerSnap: LedgerStoreSnapshot,
  prevLive: WorkbenchLiveActivityState,
  activeThreadId: string,
  validThreadIds: ReadonlySet<string>,
): WorkbenchLiveActivityState {
  // Prefer an active/running/stopping entry in activeThread, else any active entry across valid live threads
  // (strictly ignoring stale offline_demo threads that may still exist in ledger before live hydration).
  const activeLedgerThread = validThreadIds.has(activeThreadId) ? ledgerSnap.threads[activeThreadId] : undefined;
  const orderedThreads = [
    ...(activeLedgerThread ? [activeLedgerThread] : []),
    ...Object.values(ledgerSnap.threads).filter(
      (t) => t.threadId !== activeThreadId && validThreadIds.has(t.threadId),
    ),
  ];

  for (const thread of orderedThreads) {
    for (let i = thread.entries.length - 1; i >= 0; i -= 1) {
      const ev = thread.entries[i]!;
      const phase = ev.entry.phase;
      const isLiveOrActive =
        phase === "streaming" ||
        phase === "detached_running" ||
        phase === "stopping" ||
        phase === "suspended";
      const isTrackedRun = Boolean(prevLive.runId && ev.entry.runId === prevLive.runId);
      if (!isLiveOrActive && !isTrackedRun) continue;

      const steps: LiveActivityStepItem[] = ev.streamProgress.toolProgress.map((t, idx) => ({
        id: t.callId ?? `step_${idx}`,
        label: t.toolName,
        state:
          t.status === "ok"
            ? "done"
            : t.status === "running"
              ? "active"
              : t.status === "error" || t.status === "blocked"
                ? "error"
                : "queued",
      }));

      const resolvedStepLabel =
        phase === "stopping"
          ? "已发出停止指令，等待本机确认结算…"
          : phase === "suspended"
            ? "等待你确认后继续…"
            : ev.terminalOutcome === "stopped"
              ? "已停止本轮处理 · 已保存成果完好保留"
              : ev.terminalOutcome === "completed"
                ? "本轮处理已完成"
                : prevLive.stepLabel && prevLive.stepLabel !== "处理中 · 正在同步本机进展"
                  ? prevLive.stepLabel
                  : ev.streamProgress.toolProgress.at(-1)?.toolName || prevLive.stepLabel || "正在整理本机上下文…";

      return {
        ...prevLive,
        visible: true,
        spaceId: thread.spaceId,
        conversationId: thread.conversationId,
        runId: ev.entry.runId ?? prevLive.runId,
        threadId: thread.threadId,
        status: mapThreadPhaseToLiveStatus(phase, ev.terminalOutcome),
        paused: phase === "stopping" || ev.terminalOutcome === "stopped",
        title:
          phase === "stopping"
            ? "正在停止本轮任务…"
            : phase === "suspended"
              ? (prevLive.title || "待你确认的操作")
              : (prevLive.title || "正在处理你的请求"),
        stepLabel: resolvedStepLabel,
        steps: steps.length > 0 ? steps : prevLive.steps,
      };
    }
  }

  return prevLive;
}

/**
 * [B-4] Single-source-of-truth projection from the 9-rule `ThreadStateLedger` into `WorkbenchState`.
 * - Enforces Rule 3 tombstones (`shreddedSpaceIds` / `shreddedCompartmentIds`) so shredded data NEVER resurrects.
 * - Projects atomic `fiberLocks` into `fiberDecisions` across sidebar/chat/feed simultaneously (Rule 4).
 * - Projects live turns, streaming deltas, honest receipts, and replay locks in live mode (Rules 1/2/6/7/8/9).
 */
export function projectLedgerIntoWorkbenchState(
  state: WorkbenchState,
  ledgerSnap: LedgerStoreSnapshot,
): WorkbenchState {
  const shreddedSpaces = new Set(ledgerSnap.shreddedSpaceIds);
  const shreddedCompartments = new Set(ledgerSnap.shreddedCompartmentIds);

  // Rule 3: physically filter out any shredded space, thread, note, or grant
  const spaces = state.spaces.filter(
    (s) => !shreddedSpaces.has(s.id) && !shreddedCompartments.has(s.compartmentId),
  );
  const validSpaceIds = new Set(spaces.map((s) => s.id));
  const grants = state.grants.filter((g) => !shreddedSpaces.has(g.spaceId) && (state.connectionMode === "offline_demo" || validSpaceIds.has(g.spaceId)));

  const notes: Record<string, WorkbenchState["notes"][string]> = {};
  for (const [id, note] of Object.entries(state.notes)) {
    if (!shreddedSpaces.has(note.spaceId)) {
      notes[id] = note;
    }
  }

  // Rule 4: merge ledger fiberLocks directly into fiberDecisions
  const fiberDecisions: Record<string, ApprovalDecisionState> = { ...state.fiberDecisions };
  for (const [fiberId, lock] of Object.entries(ledgerSnap.fiberLocks)) {
    fiberDecisions[fiberId] = mapFiberLockToUiDecision(lock);
  }

  const threads: WorkbenchThreadItem[] = [];
  for (const thread of state.threads) {
    if (shreddedSpaces.has(thread.spaceId)) continue;
    const ledgerThread = ledgerSnap.threads[thread.id];
    if (ledgerThread?.tombstoned) continue;

    if (state.connectionMode === "live" && ledgerThread) {
      const projectedMessages = projectLedgerEntriesToMessages(
        ledgerThread,
        ledgerSnap.fiberLocks,
        thread.messages,
        state.fiberRevokeProposals ?? {},
        state.fiberSnapshotFlags ?? {},
      );
      const hasPending = ledgerThread.pendingApprovals.length > 0;
      const hasRunning = ledgerThread.entries.some(
        (e) =>
          e.entry.phase === "streaming" ||
          e.entry.phase === "detached_running" ||
          e.entry.phase === "stopping",
      );
      threads.push({
        ...thread,
        status: hasPending ? "waiting" : hasRunning ? "working" : thread.status === "working" ? "done" : thread.status,
        messages: projectedMessages.length > 0 ? projectedMessages : thread.messages,
      });
    } else {
      threads.push(thread);
    }
  }

  const observerDisconnected =
    state.connectionMode === "live" && ledgerSnap.connectionState !== "connected";

  const activeSpaceId = shreddedSpaces.has(state.activeSpaceId)
    ? (spaces[0]?.id ?? "")
    : state.activeSpaceId;
  const activeThreadId =
    threads.some((t) => t.id === state.activeThreadId)
      ? state.activeThreadId
      : (threads[0]?.id ?? "");

  const validThreadIds = new Set(threads.map((t) => t.id));
  const liveActivity =
    state.connectionMode === "live"
      ? projectLiveActivityFromLedger(ledgerSnap, state.liveActivity, activeThreadId, validThreadIds)
      : state.liveActivity;

  const forgetDialogSpaceId =
    state.forgetDialogSpaceId && shreddedSpaces.has(state.forgetDialogSpaceId)
      ? null
      : state.forgetDialogSpaceId;

  return {
    ...state,
    spaces,
    threads,
    notes,
    grants,
    fiberDecisions,
    observerDisconnected,
    activeSpaceId,
    activeThreadId,
    liveActivity,
    forgetDialogSpaceId,
  };
}
