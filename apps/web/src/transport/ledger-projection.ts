import type {
  ApprovalDecisionState,
  HonestReceiptKind,
  LiveActivityStatus,
  LiveActivityStepItem,
} from "@silan/ui";
import type {
  FiberLockRecord,
  LedgerStoreSnapshot,
  TerminalRunOutcome,
  ThreadEntryView,
  ThreadStateLedger,
  ThreadViewSnapshot,
} from "../state/index.ts";
import type {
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

function projectLedgerEntriesToMessages(
  threadSnap: ThreadViewSnapshot,
  fiberLocks: Readonly<Record<string, FiberLockRecord>>,
  existingMessages: readonly WorkbenchMessageItem[],
): WorkbenchMessageItem[] {
  const existingApprovalsByFiber = new Map<string, NonNullable<WorkbenchMessageItem["approval"]>>();
  for (const m of existingMessages) {
    if (m.approval) {
      existingApprovalsByFiber.set(m.approval.fiberId, m.approval);
    }
  }
  const messages: WorkbenchMessageItem[] = [];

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

  for (const entryView of threadSnap.entries) {
    const entry = entryView.entry;
    const alreadyInTurns = entry.turnId
      ? threadSnap.turns.some((t) => t.id === entry.turnId)
      : false;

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

    const hasReceipt =
      Boolean(entryView.twoLineReceipt) ||
      Boolean(entryView.terminalOutcome && entryView.terminalOutcome !== "completed") ||
      !entryView.canReplay;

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
          replayForbiddenReason: entryView.replayLockedReason ?? undefined,
          statusTag: entryView.terminalOutcome ?? undefined,
        }
      : undefined;

    const awayReport = entryView.pyramidSummary
      ? {
          eyebrowLabel: "离页完成汇报",
          elapsedLabel: "已完成",
          headline: entryView.pyramidSummary.headline,
          evidenceBullets: entryView.pyramidSummary.evidenceBullets.map((text, idx) => ({
            id: `${entry.entryId}_ev_${idx}`,
            label: `依据 ${idx + 1}`,
            text,
          })),
          immediateApprovalBypass:
            entryView.pyramidSummary.pendingDecision?.urgency === "immediate_approval",
          immediateApprovalPrompt: entryView.pyramidSummary.pendingDecision?.prompt,
          artifacts: entryView.pyramidSummary.artifactRefs.map((ref) => ({
            id: ref.id,
            tabId: ref.kind === "note" ? `tab_note_${ref.id}` : "tab_files_live",
            kind: ref.kind,
            title: ref.label,
            metaLabel: ref.revision ? `第 ${ref.revision} 版` : "原件",
          })),
        }
      : undefined;

    const cardMeta = entry.suspendedFiberId ? (fiberLocks[entry.suspendedFiberId]?.cardMeta ?? null) : null;
    const prevApproval = entry.suspendedFiberId ? existingApprovalsByFiber.get(entry.suspendedFiberId) : undefined;
    const approval =
      cardMeta && entry.suspendedFiberId
        ? {
            fiberId: entry.suspendedFiberId,
            entryId: entry.entryId,
            kind: prevApproval?.kind ?? ("grant_or_action" as const),
            horizon: prevApproval?.horizon ?? cardMeta.approvalHorizon,
            allowInPlaceTermOverride:
              prevApproval?.allowInPlaceTermOverride ?? Boolean(cardMeta.allowInPlaceTermOverride),
            proposedPreset:
              prevApproval?.proposedPreset ??
              (cardMeta.approvalHorizon.kind === "until_revoked"
                ? ("until_revoked" as const)
                : cardMeta.approvalHorizon.kind === "finite"
                  ? ("7d" as const)
                  : ("once_this_turn" as const)),
            selectedPreset:
              prevApproval?.selectedPreset ??
              (cardMeta.approvalHorizon.kind === "until_revoked"
                ? ("until_revoked" as const)
                : cardMeta.approvalHorizon.kind === "finite"
                  ? ("7d" as const)
                  : ("once_this_turn" as const)),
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
          }
        : prevApproval;

    if (alreadyInTurns && !receipt && !awayReport && !approval && !streamingText) {
      continue;
    }

    const isStreaming =
      entry.phase === "streaming" ||
      entry.phase === "detached_running" ||
      entry.phase === "stopping";

    messages.push({
      id: `ledger_${entry.entryId}`,
      entryId: entry.entryId,
      runId: entry.runId,
      kind: "assistant_deep",
      streaming: isStreaming,
      text: streamingText || (isStreaming ? "正在处理中…" : undefined),
      thinkingStatus: isStreaming ? "thinking" : "done",
      thinkingSummary: streamingThinking
        ? streamingThinking.slice(0, 60)
        : toolSteps.length > 0
          ? `已执行 ${toolSteps.length} 项步骤`
          : undefined,
      thinkingSteps: toolSteps.length > 0 ? toolSteps : undefined,
      receipt,
      awayReport,
      approval,
    });
  }

  return messages;
}

function projectLiveActivityFromLedger(
  ledgerSnap: LedgerStoreSnapshot,
  prevLive: WorkbenchLiveActivityState,
  activeThreadId: string,
): WorkbenchLiveActivityState {
  // Prefer an active/running/stopping entry in activeThread, else any active entry across threads
  const orderedThreads = [
    ...(ledgerSnap.threads[activeThreadId] ? [ledgerSnap.threads[activeThreadId]!] : []),
    ...Object.values(ledgerSnap.threads).filter((t) => t.threadId !== activeThreadId),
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

      return {
        ...prevLive,
        visible: true,
        spaceId: thread.spaceId,
        conversationId: thread.conversationId,
        runId: ev.entry.runId ?? prevLive.runId,
        threadId: thread.threadId,
        status: mapThreadPhaseToLiveStatus(phase, ev.terminalOutcome),
        paused: phase === "stopping" || ev.terminalOutcome === "stopped",
        title: phase === "stopping" ? "正在停止本轮任务…" : (prevLive.title || "正在处理你的请求"),
        stepLabel:
          phase === "stopping"
            ? "已发出停止指令，等待本机确认结算…"
            : ev.terminalOutcome === "stopped"
              ? "已停止本轮处理 · 已保存成果完好保留"
              : ev.terminalOutcome === "completed"
                ? "本轮处理已完成"
                : ev.streamProgress.toolProgress.at(-1)?.toolName ?? prevLive.stepLabel ?? "正在整理本机上下文…",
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
      const projectedMessages = projectLedgerEntriesToMessages(ledgerThread, ledgerSnap.fiberLocks, thread.messages);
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

  const liveActivity =
    state.connectionMode === "live"
      ? projectLiveActivityFromLedger(ledgerSnap, state.liveActivity, activeThreadId)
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
