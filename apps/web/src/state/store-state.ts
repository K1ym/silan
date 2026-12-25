import type {
  ApprovalConfirmationCardMeta,
  ConversationTurnItem,
  DetachedAttemptToolSummary,
  DetachedPublicRunStatus,
  DetachedRunCostState,
  DetachedRunEffectState,
  MonotonicCursor,
  PyramidSummary,
  S2TouchedNoteRef,
  ThreadLedgerEntry,
  ThreadLedgerSnapshot,
  TwoLineReceipt,
} from "@silan/contracts";
import {
  dedupeAppend,
  deepFreeze,
  isNonNullString,
  mergeMonotonicCostState,
  resolveHonestTerminalOutcome,
  resolveReplayLock,
} from "./helpers.ts";
import type {
  Conflict409Record,
  ConnectionState,
  FiberLockRecord,
  LedgerStoreSnapshot,
  NoteRevisionRecord,
  OutboxReceiptRecord,
  StreamProgressState,
  TerminalRunOutcome,
  ThreadEntryView,
  ThreadId,
  ThreadViewSnapshot,
} from "./types.ts";

export interface EntryAuxMeta {
  runStatus: DetachedPublicRunStatus | null;
  terminalOutcome: TerminalRunOutcome | null;
  costState: DetachedRunCostState;
  effectState: DetachedRunEffectState | null;
  unknownEffectIds: string[];
  hasAmbiguousBatch: boolean;
  twoLineReceipt: TwoLineReceipt | null;
  pyramidSummary: PyramidSummary | null;
  touchedNotes: S2TouchedNoteRef[];
  approvalNoteApplied: boolean | null;
  botId: string | null;
  botCompartmentId: string | null;
  streamProgress: StreamProgressState;
}

export interface InternalThreadState {
  readonly threadId: ThreadId;
  readonly spaceId: string;
  readonly conversationId: string;
  compartmentId: string | null;
  ledger: ThreadLedgerSnapshot;
  entryMeta: Map<string, EntryAuxMeta>;
  turns: ConversationTurnItem[];
  outboxReceipts: OutboxReceiptRecord[];
  seenOutboxItemIds: Set<string>;
  seenOutboxBatchIds: Set<string>;
  conflicts: Conflict409Record[];
  drafts: Map<string, string>;
  noteRevisions: Map<string, NoteRevisionRecord>;
  stoppedRunIds: Set<string>;
  stoppedTurnIds: Set<string>;
  basisStale: boolean;
  lastSnapshotRequestedAtMs: number;
  cachedSnapshot: ThreadViewSnapshot | null;
}

export interface InternalStoreState {
  connectionState: ConnectionState;
  highWaterCursor: MonotonicCursor;
  lastSyncedAtMs: number | null;
  lastTransportError: string | null;
  conflictSeq: number;
  threads: Map<ThreadId, InternalThreadState>;
  conversationIdIndex: Map<string, Set<ThreadId>>;
  shreddedCompartmentIds: Set<string>;
  shreddedSpaceIds: Set<string>;
  shreddedBotIds: Set<string>;
  fiberLocks: Map<string, FiberLockRecord>;
  cachedRootSnapshot: LedgerStoreSnapshot | null;
  rootListeners: Set<() => void>;
  threadListeners: Map<ThreadId, Set<() => void>>;
  convListeners: Map<string, Set<() => void>>;
}

export function createDefaultEntryAuxMeta(): EntryAuxMeta {
  return {
    runStatus: null,
    terminalOutcome: null,
    costState: "none",
    effectState: null,
    unknownEffectIds: [],
    hasAmbiguousBatch: false,
    twoLineReceipt: null,
    pyramidSummary: null,
    touchedNotes: [],
    approvalNoteApplied: null,
    botId: null,
    botCompartmentId: null,
    streamProgress: {
      thinkingText: "",
      toolProgress: [],
      lastSequenceNo: -1,
    },
  };
}

export function getOrCreateEntryAuxMeta(thread: InternalThreadState, entryId: string): EntryAuxMeta {
  let meta = thread.entryMeta.get(entryId);
  if (!meta) {
    meta = createDefaultEntryAuxMeta();
    thread.entryMeta.set(entryId, meta);
  }
  return meta;
}

export function mergeToolSummaryList(
  existing: readonly DetachedAttemptToolSummary[],
  incoming: readonly DetachedAttemptToolSummary[],
): DetachedAttemptToolSummary[] {
  const out = [...existing];
  const byCallId = new Map<string, number>();
  out.forEach((tool, idx) => {
    if (tool.callId) byCallId.set(tool.callId, idx);
  });
  for (const tool of incoming) {
    if (tool.callId) {
      const idx = byCallId.get(tool.callId);
      if (idx !== undefined) {
        out[idx] = tool;
        continue;
      }
      byCallId.set(tool.callId, out.length);
    }
    out.push(tool);
  }
  return out.slice(-128);
}

export function mergeTouchedNotes(
  existing: readonly S2TouchedNoteRef[],
  incoming: readonly S2TouchedNoteRef[],
): S2TouchedNoteRef[] {
  if (incoming.length === 0) return [...existing];
  const out = [...existing];
  const byNoteId = new Map<string, number>();
  out.forEach((ref, idx) => byNoteId.set(ref.noteId, idx));
  for (const ref of incoming) {
    const idx = byNoteId.get(ref.noteId);
    if (idx !== undefined) {
      const prev = out[idx]!;
      const rev = Math.max(prev.revision ?? 0, ref.revision ?? 0);
      out[idx] = {
        ...prev,
        ...ref,
        ...(rev > 0 ? { revision: rev } : {}),
      };
    } else {
      byNoteId.set(ref.noteId, out.length);
      out.push(ref);
    }
  }
  return out;
}

export function isSpaceOrCompartmentShredded(
  store: InternalStoreState,
  spaceId: string | null | undefined,
  compartmentId?: string | null,
): boolean {
  if (spaceId && store.shreddedSpaceIds.has(spaceId)) return true;
  if (compartmentId && store.shreddedCompartmentIds.has(compartmentId)) return true;
  return false;
}

export function isBotShredded(
  store: InternalStoreState,
  botId?: string | null,
  botCompartmentId?: string | null,
): boolean {
  if (botId && store.shreddedBotIds.has(botId)) return true;
  if (botCompartmentId && store.shreddedCompartmentIds.has(botCompartmentId)) return true;
  return false;
}

/** Rule 4: Synchronize global cross-surface fiber lock table without regressing active/settled locks. */
export function ensurePendingFiberLock(
  store: InternalStoreState,
  params: {
    readonly fiberId: string;
    readonly spaceId: string;
    readonly conversationId: string;
    readonly entryId: string | null;
    readonly botId?: string | null;
    readonly botCompartmentId?: string | null;
    readonly cardMeta?: ApprovalConfirmationCardMeta | null;
  },
): FiberLockRecord {
  const existing = store.fiberLocks.get(params.fiberId);
  if (existing) {
    const next: FiberLockRecord = {
      ...existing,
      entryId: existing.entryId ?? params.entryId,
      botId: params.botId ?? existing.botId,
      botCompartmentId: params.botCompartmentId ?? existing.botCompartmentId,
      cardMeta: params.cardMeta ?? existing.cardMeta,
    };
    store.fiberLocks.set(params.fiberId, next);
    return next;
  }
  const created: FiberLockRecord = {
    fiberId: params.fiberId,
    spaceId: params.spaceId,
    conversationId: params.conversationId,
    entryId: params.entryId,
    botId: params.botId ?? null,
    botCompartmentId: params.botCompartmentId ?? null,
    state: "pending",
    approved: null,
    sourceSurface: null,
    lockedAtMs: null,
    settledAtMs: null,
    invalidationReason: null,
    cardMeta: params.cardMeta ?? null,
  };
  store.fiberLocks.set(params.fiberId, created);
  return created;
}

export function syncFiberLocksFromEntries(store: InternalStoreState, thread: InternalThreadState): void {
  for (const entry of thread.ledger.entries) {
    if (entry.suspendedFiberId !== null) {
      const existing = store.fiberLocks.get(entry.suspendedFiberId);
      const entryState = entry.fiberDecisionState ?? "pending";
      const aux = thread.entryMeta.get(entry.entryId);
      if (!existing) {
        store.fiberLocks.set(entry.suspendedFiberId, {
          fiberId: entry.suspendedFiberId,
          spaceId: thread.spaceId,
          conversationId: thread.conversationId,
          entryId: entry.entryId,
          botId: aux?.botId ?? null,
          botCompartmentId: aux?.botCompartmentId ?? null,
          state: entryState,
          approved: null,
          sourceSurface: null,
          lockedAtMs: entryState === "in_flight" ? entry.lastUpdatedAtMs : null,
          settledAtMs: entryState === "settled" || entryState === "rejected" ? entry.lastUpdatedAtMs : null,
          invalidationReason: null,
          cardMeta: null,
        });
      } else if (existing.state === "pending" && entryState !== "pending") {
        store.fiberLocks.set(entry.suspendedFiberId, {
          ...existing,
          entryId: entry.entryId,
          botId: existing.botId ?? aux?.botId ?? null,
          botCompartmentId: existing.botCompartmentId ?? aux?.botCompartmentId ?? null,
          state: entryState,
          lockedAtMs: existing.lockedAtMs ?? (entryState === "in_flight" ? entry.lastUpdatedAtMs : null),
          settledAtMs:
            existing.settledAtMs ??
            (entryState === "settled" || entryState === "rejected" ? entry.lastUpdatedAtMs : null),
        });
      }
    }
  }
}

/**
 * B3 / Rule 3: Two-pass closure purge.
 * - Pass 1 discovers full `(spaceId <-> compartmentId)` closure for non-bot shreds so sibling threads
 *   lacking `compartmentId` still get wiped and tombstoned together.
 * - Bot-only shreds (`isBotOnly === true`) record `shreddedBotIds` + `shreddedCompartmentIds` and purge
 *   ONLY bot-scoped entries/locks without tombstoning the enclosing personal space.
 */
export function purgeShreddedCompartmentAcrossStore(
  store: InternalStoreState,
  params: {
    readonly compartmentId?: string | null;
    readonly shreddedSpaceId?: string | null;
    readonly shreddedBotId?: string | null;
    readonly isBotOnly?: boolean;
    readonly cursor?: MonotonicCursor;
  },
): Set<ThreadId> {
  const dirtyThreads = new Set<ThreadId>();
  const botOnly =
    params.isBotOnly === true || (!isNonNullString(params.shreddedSpaceId) && isNonNullString(params.shreddedBotId));

  if (isNonNullString(params.compartmentId)) store.shreddedCompartmentIds.add(params.compartmentId);
  if (isNonNullString(params.shreddedBotId)) store.shreddedBotIds.add(params.shreddedBotId);
  if (!botOnly && isNonNullString(params.shreddedSpaceId)) {
    store.shreddedSpaceIds.add(params.shreddedSpaceId);
  }

  // Pass 1: Two-pass closure discovery for non-bot compartment/space shreds.
  if (!botOnly) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const thread of store.threads.values()) {
        const hitSpace = store.shreddedSpaceIds.has(thread.spaceId);
        const hitComp = thread.compartmentId !== null && store.shreddedCompartmentIds.has(thread.compartmentId);
        if (hitComp && !hitSpace) {
          store.shreddedSpaceIds.add(thread.spaceId);
          changed = true;
        }
        if (hitSpace && thread.compartmentId !== null && !hitComp) {
          store.shreddedCompartmentIds.add(thread.compartmentId);
          changed = true;
        }
      }
    }
  }

  const nextHighWater = Math.max(store.highWaterCursor, params.cursor ?? 0);
  store.highWaterCursor = nextHighWater;

  const shreddedCompartments = [...store.shreddedCompartmentIds];
  const shreddedSpaces = [...store.shreddedSpaceIds];

  // Pass 2: Scrub shredded fiber locks first (both space-shredded AND bot-shredded).
  const purgedBotFiberIds = new Set<string>();
  for (const [fiberId, lock] of store.fiberLocks) {
    const ownerThread = [...store.threads.values()].find(
      (t) => t.spaceId === lock.spaceId && t.conversationId === lock.conversationId,
    );
    const spaceShredded = isSpaceOrCompartmentShredded(store, lock.spaceId, ownerThread?.compartmentId ?? null);
    const botShredded = isBotShredded(store, lock.botId, lock.botCompartmentId);
    if (spaceShredded || botShredded) {
      store.fiberLocks.delete(fiberId);
      if (botShredded && !spaceShredded) purgedBotFiberIds.add(fiberId);
    }
  }

  // Pass 2b: Wipe all threads belonging to shredded spaces/compartments, and scrub bot entries in surviving threads.
  for (const [threadId, thread] of store.threads) {
    const spaceHit = isSpaceOrCompartmentShredded(store, thread.spaceId, thread.compartmentId);
    if (spaceHit) {
      const threadCursor = Math.max(thread.ledger.localAppliedCursor, params.cursor ?? 0);
      thread.ledger = {
        spaceId: thread.spaceId,
        conversationId: thread.conversationId,
        localAppliedCursor: threadCursor,
        shreddedCompartmentIds: dedupeAppend(thread.ledger.shreddedCompartmentIds, shreddedCompartments),
        shreddedSpaceIds: dedupeAppend(thread.ledger.shreddedSpaceIds, shreddedSpaces),
        entries: [],
        deliveredOutboxThroughCursor: Math.max(thread.ledger.deliveredOutboxThroughCursor, threadCursor),
        tombstoned: true,
      };
      thread.entryMeta.clear();
      thread.turns = [];
      thread.outboxReceipts = [];
      thread.seenOutboxItemIds.clear();
      thread.seenOutboxBatchIds.clear();
      thread.conflicts = [];
      thread.drafts.clear();
      thread.noteRevisions.clear();
      thread.stoppedRunIds.clear();
      thread.stoppedTurnIds.clear();
      thread.basisStale = false;
      thread.cachedSnapshot = null;
      dirtyThreads.add(threadId);
      continue;
    }

    // Surviving personal space thread: selectively scrub only bot-shredded entries/fibers & record compartment tombstone.
    let touchedSurviving = false;
    const keptEntries: ThreadLedgerEntry[] = [];
    for (const entry of thread.ledger.entries) {
      const aux = thread.entryMeta.get(entry.entryId);
      if (aux && isBotShredded(store, aux.botId, aux.botCompartmentId)) {
        thread.entryMeta.delete(entry.entryId);
        touchedSurviving = true;
        continue;
      }
      if (entry.suspendedFiberId !== null && purgedBotFiberIds.has(entry.suspendedFiberId)) {
        keptEntries.push({
          ...entry,
          suspendedFiberId: null,
          fiberDecisionState: "stale",
        });
        touchedSurviving = true;
        continue;
      }
      keptEntries.push(entry);
    }

    const nextShreddedComps = dedupeAppend(thread.ledger.shreddedCompartmentIds, shreddedCompartments);
    const nextShreddedSpaces = dedupeAppend(thread.ledger.shreddedSpaceIds, shreddedSpaces);
    if (
      touchedSurviving ||
      nextShreddedComps.length !== thread.ledger.shreddedCompartmentIds.length ||
      nextShreddedSpaces.length !== thread.ledger.shreddedSpaceIds.length
    ) {
      thread.ledger = {
        ...thread.ledger,
        localAppliedCursor: Math.max(thread.ledger.localAppliedCursor, params.cursor ?? 0),
        shreddedCompartmentIds: nextShreddedComps,
        shreddedSpaceIds: nextShreddedSpaces,
        entries: keptEntries,
      };
      thread.cachedSnapshot = null;
      dirtyThreads.add(threadId);
    }
  }

  return dirtyThreads;
}

/** M5 / Rule 6: Restore live observation when transport reconnects without touching stopped/terminal entries. */
export function restoreObserversOnReconnect(store: InternalStoreState, dirtyThreads: Set<ThreadId>): void {
  for (const thread of store.threads.values()) {
    if (thread.ledger.tombstoned) continue;
    let changed = false;
    const nextEntries = thread.ledger.entries.map((entry) => {
      if (entry.stopRequested || entry.phase === "stopping" || entry.phase === "settled" || entry.phase === "shredded") {
        return entry;
      }
      if (!entry.observerConnected || entry.phase === "detached_running") {
        changed = true;
        return {
          ...entry,
          observerConnected: true,
          phase: entry.phase === "detached_running" ? ("streaming" as const) : entry.phase,
        };
      }
      return entry;
    });
    if (changed) {
      thread.ledger = { ...thread.ledger, entries: nextEntries };
      dirtyThreads.add(thread.threadId);
    }
  }
}

function buildEntryView(thread: InternalThreadState, entry: ThreadLedgerEntry): ThreadEntryView {
  const meta = thread.entryMeta.get(entry.entryId);
  const unknownEffectIds = meta ? [...meta.unknownEffectIds] : [];
  const replayLock = resolveReplayLock({
    phase: entry.phase,
    runStatus: meta?.runStatus ?? null,
    stopReason: entry.stopReason,
    replayForbidden: entry.replayForbidden,
    effectState: meta?.effectState ?? null,
    unknownEffectIds,
    hasAmbiguousBatch: meta?.hasAmbiguousBatch ?? false,
    tombstoned: thread.ledger.tombstoned,
  });

  const terminalOutcome =
    meta?.terminalOutcome ??
    (entry.phase === "settled"
      ? resolveHonestTerminalOutcome({
          runStatus: meta?.runStatus ?? null,
          stopReason: entry.stopReason,
          effectState: meta?.effectState ?? null,
          unknownEffectIds,
          replayForbidden: entry.replayForbidden,
        })
      : null);

  return {
    entry,
    canReplay: replayLock.canReplay,
    replayLockedReason: replayLock.replayLockedReason,
    terminalOutcome,
    runStatus: meta?.runStatus ?? null,
    costState: meta ? mergeMonotonicCostState("none", meta.costState) : "none",
    effectState: meta?.effectState ?? null,
    unknownEffectIds,
    twoLineReceipt: meta?.twoLineReceipt ?? null,
    pyramidSummary: meta?.pyramidSummary ?? null,
    touchedNotes: meta ? [...meta.touchedNotes] : [],
    approvalNoteApplied: meta?.approvalNoteApplied ?? null,
    streamProgress: meta
      ? {
          thinkingText: meta.streamProgress.thinkingText,
          toolProgress: [...meta.streamProgress.toolProgress],
          lastSequenceNo: meta.streamProgress.lastSequenceNo,
        }
      : {
          thinkingText: "",
          toolProgress: [],
          lastSequenceNo: -1,
        },
  };
}

export function buildThreadViewSnapshot(store: InternalStoreState, thread: InternalThreadState): ThreadViewSnapshot {
  if (thread.cachedSnapshot !== null) return thread.cachedSnapshot;

  const pendingApprovals: FiberLockRecord[] = [];
  if (!thread.ledger.tombstoned) {
    for (const lock of store.fiberLocks.values()) {
      if (
        lock.spaceId === thread.spaceId &&
        lock.conversationId === thread.conversationId &&
        (lock.state === "pending" || lock.state === "in_flight")
      ) {
        pendingApprovals.push({ ...lock });
      }
    }
  }

  const draftsRecord: Record<string, string> = {};
  for (const [k, v] of thread.drafts) draftsRecord[k] = v;

  const noteRevisionsRecord: Record<string, NoteRevisionRecord> = {};
  for (const [k, v] of thread.noteRevisions) noteRevisionsRecord[k] = { ...v };

  const snapshot: ThreadViewSnapshot = deepFreeze({
    threadId: thread.threadId,
    spaceId: thread.spaceId,
    conversationId: thread.conversationId,
    compartmentId: thread.compartmentId,
    ledger: thread.ledger,
    entries: thread.ledger.entries.map((entry) => buildEntryView(thread, entry)),
    turns: [...thread.turns],
    outboxReceipts: [...thread.outboxReceipts],
    pendingApprovals,
    conflicts: [...thread.conflicts],
    drafts: draftsRecord,
    noteRevisions: noteRevisionsRecord,
    basisStale: thread.basisStale,
    lastSnapshotRequestedAtMs: thread.lastSnapshotRequestedAtMs,
    tombstoned: thread.ledger.tombstoned,
  });
  thread.cachedSnapshot = snapshot;
  return snapshot;
}

export function buildRootSnapshot(store: InternalStoreState): LedgerStoreSnapshot {
  if (store.cachedRootSnapshot !== null) return store.cachedRootSnapshot;

  const threadsRecord: Record<ThreadId, ThreadViewSnapshot> = {};
  for (const [threadId, thread] of store.threads) {
    threadsRecord[threadId] = buildThreadViewSnapshot(store, thread);
  }

  const fiberLocksRecord: Record<string, FiberLockRecord> = {};
  for (const [fiberId, lock] of store.fiberLocks) {
    fiberLocksRecord[fiberId] = { ...lock };
  }

  const snapshot: LedgerStoreSnapshot = deepFreeze({
    connectionState: store.connectionState,
    highWaterCursor: store.highWaterCursor,
    lastSyncedAtMs: store.lastSyncedAtMs,
    lastTransportError: store.lastTransportError,
    threads: threadsRecord,
    shreddedCompartmentIds: [...store.shreddedCompartmentIds],
    shreddedSpaceIds: [...store.shreddedSpaceIds],
    shreddedBotIds: [...store.shreddedBotIds],
    fiberLocks: fiberLocksRecord,
  });
  store.cachedRootSnapshot = snapshot;
  return snapshot;
}

export function commitStoreChanges(store: InternalStoreState, dirtyThreads: ReadonlySet<ThreadId>): void {
  for (const threadId of dirtyThreads) {
    const thread = store.threads.get(threadId);
    if (thread) thread.cachedSnapshot = null;
  }
  store.cachedRootSnapshot = null;

  const notifiedThreadListeners = new Set<() => void>();
  for (const threadId of dirtyThreads) {
    const byId = store.threadListeners.get(threadId);
    if (byId) {
      for (const listener of [...byId]) {
        if (!notifiedThreadListeners.has(listener)) {
          notifiedThreadListeners.add(listener);
          listener();
        }
      }
    }
    const thread = store.threads.get(threadId);
    if (thread) {
      const byConv = store.convListeners.get(thread.conversationId);
      if (byConv) {
        for (const listener of [...byConv]) {
          if (!notifiedThreadListeners.has(listener)) {
            notifiedThreadListeners.add(listener);
            listener();
          }
        }
      }
    }
  }
  for (const listener of [...store.rootListeners]) {
    listener();
  }
}
