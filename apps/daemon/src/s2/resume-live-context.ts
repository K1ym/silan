import {
  buildBotSystemFraming, buildResumeContext, buildSituationFrame, computeCoEditManifestDigest,
  DEFAULT_S2_PROMPT_FRAGMENTS, estimateS2MixedTokens, renderSituationFrameDynamicSlot, S2MessageQueue,
  type ComposedDeliveredUserMessage, type S2DeliveredQueuedMessage, type S2HistoryMessage,
  type S2MessageQueueOptions, type S2QueuedMessage, type SituationFileChange,
} from "../../../../packages/cognition/src/index.ts";
import {
  BatchCoEditManifestSchema, S2PersistedTurnTrajectorySchema, S2TouchedNoteRefSchema,
  type BatchCoEditManifest, type Bot, type DetachedPublicRunStatus, type S2ExecutionTrace,
  type S2ResumeSnapshot, type S2SoftHarnessPolicy, type S2SuspendedFiberState, type S2TouchedNoteRef,
  type Space, type SpaceBot, type TwoLineReceipt, type WorkspaceGrantRef,
  type WorkspaceGrantRevokeOutcome, type WorkspaceGrantRevokeProposal,
} from "../../../../packages/contracts/src/index.ts";
import type { MemoryAccessContext } from "../../../../packages/memory/src/index.ts";
import { redactOutboundWireText, redactOutboundWireUnknown } from "../../../../packages/ports/src/executor/index.ts";
import { scrubSecretPatterns, type OutboundLeakFirewall, type OutputRedactor, type PreSendSecretScanner } from "../../../../packages/secrets/src/index.ts";
import { deriveActorId, isUnrestrictedHuman } from "../routes/helpers.ts";
import { isBotCompartmentShredded, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { resolveMemoryReadAccess } from "../runtime/bot-turn.ts";
import { resolveDetachedStopReason } from "../runtime/detached-runs.ts";
import { composeSafeDeliveredTurnUserPrompt } from "../runtime/executor-turn-bridge.ts";
import { inspectExecutorOutputPayload, resolveSensitiveWriteFirewall } from "../security/sensitive-write-guard.ts";
import { computeSpaceMandateFingerprint } from "../services/trust-cells.ts";
import { commitPendingSpaceActivityHandoff, discardPendingSpaceActivityHandoff, prepareSpaceActivityHandoff } from "../services/space-activity-handoff.ts";
import { revokeWorkspaceGrantThreeStep } from "../services/workspace-grants.ts";
import type { DetachedAttemptStatus, DetachedAttemptStopReason } from "../stores/attempts.ts";
import type { ActiveS2RunAbort, DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";
import { buildTurnExternalActiveConstraints, collectLiveSpaceActiveBlockers } from "./active-blockers.ts";
import { buildResumeResponseEnrichment, buildTwoLineReceipt, mapDetachedTerminalRunStatus } from "./receipt-builder.ts";
import type { DeferredResumeSnapshotHandle, PreparedApprovalNote } from "./resume-delta-context.ts";
import {
  appendTrustedDynamicContextSegment, buildTraceArtifactId, deleteS2ResumeSnapshot,
  loadAndVerifyS2ResumePrivateMeta, type S2ResumeAttachmentSegmentRef,
} from "./trajectory-store.ts";
import { resolveTurnContextBudgets } from "./turn-context-budget.ts";

const MAX_REFRESH_FALLBACK_CHARS = 6_000;
const buildDeliveredSidecarId = (turnId: string): string => `s2_resume_delivered_${turnId}`;

interface PersistedResumeDeliveredSidecar {
  readonly version: 1; readonly spaceId: string; readonly conversationId: string;
  readonly turnId: string; readonly runId: string; readonly actorId: string;
  readonly basePromptBeforeResume: string; readonly interventionObserved: boolean;
  readonly messages: readonly S2DeliveredQueuedMessage[];
}

/** `S2MessageQueue` wrapper recording every actually-drained message so Phase 2 failures never drop delivered corrections. */
export class TrackedResumeSteerQueue extends S2MessageQueue {
  private readonly deliveredLog: S2DeliveredQueuedMessage[] = [];
  private readonly clockNow: () => number;

  constructor(opts: S2MessageQueueOptions = {}) {
    super(opts);
    this.clockNow = opts.nowMs ?? (() => Date.now());
  }

  private recordDrained(msgs: S2QueuedMessage[]): S2QueuedMessage[] {
    const ts = this.clockNow();
    for (const m of msgs) {
      this.deliveredLog.push({
        id: m.id, kind: m.kind, text: m.text, actorId: m.actorId,
        enqueuedAtMs: m.enqueuedAtMs, deliveredAtMs: ts, stepIndex: 0,
      });
    }
    return msgs;
  }

  override drainSteering(): S2QueuedMessage[] { return this.recordDrained(super.drainSteering()); }
  override drainFollowUp(): S2QueuedMessage[] { return this.recordDrained(super.drainFollowUp()); }
  getDeliveredMessages(): readonly S2DeliveredQueuedMessage[] { return this.deliveredLog; }
}

export function scrubResumeWireText(
  text: string,
  authorizedRedactor?: OutputRedactor,
  outboundRedactor?: OutputRedactor,
  scanner?: PreSendSecretScanner,
  firewall?: OutboundLeakFirewall | null,
): string {
  const step1 = redactOutboundWireText(text, authorizedRedactor, outboundRedactor);
  const step2 = scanner ? scrubSecretPatterns(step1, scanner) : step1;
  if (!firewall || !step2) return step2;
  const guard = inspectExecutorOutputPayload({ firewall, scanner, texts: [step2] });
  return guard.action === "allow" ? step2 : guard.scrubbedText;
}

function truncateToTokenBudget(text: string, maxTokens: number): string {
  if (maxTokens <= 0 || !text) return "";
  if (estimateS2MixedTokens(text) <= maxTokens) return text;
  const chars = Array.from(text);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const cand = mid < chars.length ? `${chars.slice(0, mid).join("")}…` : text;
    if (estimateS2MixedTokens(cand) <= maxTokens) lo = mid;
    else hi = mid - 1;
  }
  return lo <= 0 ? "" : lo < chars.length ? `${chars.slice(0, lo).join("")}…` : text;
}

function buildTaskLocalApprovalNoteTailBlock(
  approvalNote: PreparedApprovalNote,
  maxTokens: number,
  scrub: (text: string) => string,
): string {
  if (!approvalNote.approvalNoteApplied || !approvalNote.noteText) return "";
  const clean = scrub(approvalNote.noteText).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const prefix = `${DEFAULT_S2_PROMPT_FRAGMENTS.resumeContinuation.approvalNoteTailHeader}\n- `;
  const full = `${prefix}${clean}`;
  if (estimateS2MixedTokens(full) <= maxTokens) return full;
  const body = truncateToTokenBudget(clean, Math.max(12, maxTokens - estimateS2MixedTokens(prefix)));
  return body ? `${prefix}${body}` : "";
}

export type LiveResumeContinuationContextResult =
  | {
      readonly ok: true; readonly memoryCtx: MemoryAccessContext | undefined;
      readonly liveDynamicContext: string; readonly attachmentDynamicSegment?: S2ResumeAttachmentSegmentRef;
      readonly requestedContextWindowOverride?: number; readonly effectiveS2ContextWindowOverride?: number;
      readonly externalActiveConstraintsBlock: string | undefined;
      readonly history: S2HistoryMessage[]; readonly refreshedInPlace: boolean;
    }
  | { readonly ok: false; readonly reason: string };

/**
 * Re-reads live visible Space context & active constraints under CURRENT permissions at `nowMs`,
 * neutralizes stale pre-suspend `dynamicContext` in `resumedHistory`, and builds a compaction-surviving
 * `externalActiveConstraintsBlock` protecting both live constraints and this task-local approval note.
 */
export function buildLiveResumeContinuationContext(params: {
  readonly deps: RouteSafeDaemonDeps; readonly auth: DaemonAuthContext; readonly space: Space;
  readonly bot: Bot | null; readonly spaceBot: SpaceBot | null; readonly snapshot: S2ResumeSnapshot;
  readonly baseResumedHistory: readonly S2HistoryMessage[]; readonly approvalNote: PreparedApprovalNote;
  readonly manualFileChanges?: readonly SituationFileChange[]; readonly policy?: S2SoftHarnessPolicy;
  readonly maxExternalConstraintsTokens?: number; readonly activeRedactor?: OutputRedactor;
  readonly scanner?: PreSendSecretScanner; readonly firewall?: OutboundLeakFirewall | null; readonly nowMs: number;
}): LiveResumeContinuationContextResult {
  const { deps, auth, space, bot, spaceBot, snapshot, nowMs } = params;
  const isShared = space.spaceKind === "shared";
  const useSilanBrain = !isShared && bot === null && isUnrestrictedHuman(auth) && snapshot.actorScope === "silan:brain";
  const scrub = (text: string) => scrubResumeWireText(text, params.activeRedactor, deps.redactor, params.scanner, params.firewall);

  const callerMode = bot ? "bot" : useSilanBrain ? "silan_brain" : undefined;
  const baseMemAccess = resolveMemoryReadAccess(deps, auth, {
    spaceId: space.id, conversationId: snapshot.conversationId, botId: bot?.id ?? null, callerMode, validAtMs: nowMs,
  });
  if (!baseMemAccess.ok && baseMemAccess.status === 410) return { ok: false, reason: "compartment_shredded" };

  const liveSpace = deps.store.getSpace(space.id);
  const canReusePrivateMeta = Boolean(
    baseMemAccess.ok && liveSpace && liveSpace.lifecycleState !== "archived" && liveSpace.status === "active" &&
    liveSpace.compartmentId === space.compartmentId && !isSpaceCompartmentShredded(deps, space) &&
    (auth.spaceId === undefined || auth.spaceId === space.id) &&
    (snapshot.actorScope !== "silan:brain" || auth.isHuman === true) &&
    (bot === null
      ? snapshot.botId === null && snapshot.botCompartmentId === null
      : !isBotCompartmentShredded(deps, bot) && bot.lifecycleState !== "archived" && spaceBot?.status === "active" && spaceBot.botId === bot.id && spaceBot.spaceId === space.id),
  );
  const verifiedMeta = canReusePrivateMeta
    ? loadAndVerifyS2ResumePrivateMeta({
        dataDir: deps.dataDir, kernel: deps.kernel, snapshot,
        expectedSpaceId: space.id, expectedCompartmentId: space.compartmentId,
        expectedActorId: deriveActorId(auth), expectedBotId: bot?.id ?? null, expectedBotCompartmentId: bot?.compartmentId ?? null,
      })
    : null;
  const effectiveValidAtMs = verifiedMeta?.memoryValidAtMs ?? nowMs;
  const hasScopedMeta = Boolean(
    verifiedMeta && (verifiedMeta.memoryValidAtMs !== undefined || verifiedMeta.memoryTargetRef !== undefined || verifiedMeta.memoryTimeZone !== undefined),
  );
  const scopedMemAccess = hasScopedMeta
    ? resolveMemoryReadAccess(deps, auth, {
        spaceId: space.id, conversationId: snapshot.conversationId, botId: bot?.id ?? null, callerMode, validAtMs: effectiveValidAtMs,
        ...(verifiedMeta!.memoryTargetRef !== undefined ? { targetRef: verifiedMeta!.memoryTargetRef } : {}),
        ...(verifiedMeta!.memoryTimeZone !== undefined ? { timeZone: verifiedMeta!.memoryTimeZone } : {}),
      })
    : baseMemAccess;
  if (!scopedMemAccess.ok && scopedMemAccess.status === 410) return { ok: false, reason: "compartment_shredded" };
  const memAccess = scopedMemAccess.ok ? scopedMemAccess : baseMemAccess;
  const liveMemoryCtx: MemoryAccessContext | undefined = memAccess.ok
    ? { ...memAccess.ctx, ...(useSilanBrain && !isShared ? { includeAllBots: true } : {}), asOfMs: nowMs, validAtMs: scopedMemAccess.ok ? effectiveValidAtMs : nowMs }
    : undefined;
  const requestedContextWindowOverride = verifiedMeta?.s2ContextWindowOverride;
  const resumeBudgets = resolveTurnContextBudgets({
    modelPort: deps.modelPort,
    provider: snapshot.provider,
    modelId: snapshot.modelId,
    ...(requestedContextWindowOverride !== undefined ? { requestedContextWindowTokens: requestedContextWindowOverride } : {}),
    policy: params.policy,
  });
  const effectiveS2ContextWindowOverride =
    requestedContextWindowOverride !== undefined ? Math.min(requestedContextWindowOverride, resumeBudgets.hardContextWindow) : undefined;
  const ctxWin = resumeBudgets.memoryWindowTokens;
  const l0 = liveMemoryCtx ? deps.memoryStore.assembleL0(ctxWin, liveMemoryCtx) : { entries: [], text: "" };
  const l1 = liveMemoryCtx ? deps.memoryStore.assembleL1(ctxWin, liveMemoryCtx) : { items: [], text: "" };

  const spaceMandates = deps.store.listMandates(space.id);
  const spaceCommitments = deps.commitmentStore.listCommitments({ spaceId: space.id });
  const spaceDeliberations = deps.store.listDeliberations(space.id);
  const synthesis = deps.synthesisStore.getLatest(space.id);
  const activeBlockers = collectLiveSpaceActiveBlockers(deps, space, nowMs, {
    mandates: spaceMandates, commitments: spaceCommitments, deliberations: spaceDeliberations, synthesis,
  });

  const sitStartMs = performance.now();
  const situationSlot = renderSituationFrameDynamicSlot(
    buildSituationFrame({
      spaceId: space.id, nowMs, mountedFolders: space.mountedFolders,
      folderProvider: deps.folderSnapshotProvider,
      ...(params.manualFileChanges?.length ? { recentFileChanges: params.manualFileChanges } : {}),
      mandates: spaceMandates, commitments: spaceCommitments, deliberations: spaceDeliberations, activeBlockers,
    }),
    Number((performance.now() - sitStartMs).toFixed(2)),
    { timeZone: liveMemoryCtx?.timeZone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC") },
  );

  const dynamicParts: string[] = [situationSlot.dynamicTurnContext];
  if (bot) dynamicParts.push(buildBotSystemFraming({ bot, spaceBot, spaceName: scrub(space.name) }));
  if (synthesis) dynamicParts.push(buildResumeContext({ synthesis, l0Text: l0.text, l0Entries: l0.entries }).text);
  else if (l0.text.trim()) dynamicParts.push(`# L0 Memory\n${l0.text}`);
  if (l1.text.trim()) dynamicParts.push(`# L1 Memory Catalog\n${l1.text}`);
  if (liveMemoryCtx && ctxWin > 4_096) {
    const progressiveIndex = deps.memoryStore.assembleProgressiveIndex(liveMemoryCtx, {
      timeZone: liveMemoryCtx.timeZone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"),
    });
    if (progressiveIndex.promptMapText.trim()) dynamicParts.push(progressiveIndex.promptMapText);
  }
  prepareSpaceActivityHandoff({ deps, auth, space, bot, conversationId: snapshot.conversationId, memoryCtx: liveMemoryCtx, extraRedactor: params.activeRedactor, excludeRunId: snapshot.runId, excludeFiberId: snapshot.fiberId, resumeMode: true, snapshotCreatedAtMs: snapshot.createdAtMs, pendingTurnKey: snapshot.turnId, appendTo: dynamicParts });
  const scrubbedBase = scrub(dynamicParts.join("\n\n")).trim();
  const safeAttachmentSegment = verifiedMeta?.attachmentSegmentText ? scrub(verifiedMeta.attachmentSegmentText).trim() : "";
  const { dynamicContext: liveDynamicContext, segment: attachmentDynamicSegment } = appendTrustedDynamicContextSegment(
    scrubbedBase ? [scrubbedBase] : [], safeAttachmentSegment || undefined,
  );

  const totalCap = Math.max(64, Math.min(1000, Math.floor(params.maxExternalConstraintsTokens ?? 500)));
  const noteCap = Math.min(120, Math.max(48, Math.floor(totalCap * 0.28)));
  const noteTail = buildTaskLocalApprovalNoteTailBlock(params.approvalNote, noteCap, scrub);
  const constraintsCap = Math.max(64, totalCap - (noteTail ? estimateS2MixedTokens(noteTail) + 2 : 0));
  const rawConstraints = buildTurnExternalActiveConstraints({
    spaceId: space.id, nowMs: liveMemoryCtx?.validAtMs ?? nowMs, targetRef: liveMemoryCtx?.targetRef ?? null,
    synthesis, l0Entries: l0.entries, l1Items: l1.items, mandates: spaceMandates, deliberations: spaceDeliberations,
    activeWork: deps.activeWorkStore?.getActiveWork(space.id, snapshot.conversationId) ?? null,
    activeBlockers, maxTokens: constraintsCap,
  }).text;
  let safeConstraints = rawConstraints ? scrub(rawConstraints).trim() : "";
  if (safeConstraints && estimateS2MixedTokens(safeConstraints) > constraintsCap) {
    safeConstraints = truncateToTokenBudget(safeConstraints, constraintsCap);
  }
  const combinedTail = [safeConstraints, noteTail].filter((s) => s.length > 0);
  const externalActiveConstraintsBlock = combinedTail.length > 0 ? combinedTail.join("\n\n") : undefined;

  const { history, refreshedInPlace } = refreshHistoryDynamicContext({
    deps, space, snapshot, baseResumedHistory: params.baseResumedHistory,
    liveDynamicContext, forceRefresh: Boolean(params.manualFileChanges?.length),
    activeRedactor: params.activeRedactor, scrub, nowMs,
  });
  return {
    ok: true, memoryCtx: liveMemoryCtx, liveDynamicContext,
    ...(attachmentDynamicSegment ? { attachmentDynamicSegment } : {}),
    ...(requestedContextWindowOverride !== undefined ? { requestedContextWindowOverride } : {}),
    ...(effectiveS2ContextWindowOverride !== undefined ? { effectiveS2ContextWindowOverride } : {}),
    externalActiveConstraintsBlock, history, refreshedInPlace,
  };
}

function replacePrefixIfMatched(content: string, candidates: readonly string[], replacement: string): string | null {
  for (const cand of candidates) {
    if (!cand) continue;
    if (content === cand) return replacement;
    if (content.startsWith(`${cand}\n\n`)) {
      const tail = content.slice(cand.length + 2);
      return replacement ? `${replacement}\n\n${tail}` : tail;
    }
    if (content.startsWith(`${cand}\n`)) {
      const tail = content.slice(cand.length + 1);
      return replacement ? `${replacement}\n\n${tail}` : tail;
    }
  }
  return null;
}

const SITUATION_FRAME_FIELD_LINE_RX =
  /^(?:Now: |FlipAlerts: |Mandate: |Deliberation\([^)]+\): |Commitments: |Files: |Blockers: )/;

/**
 * Strips ONLY the system-generated trailing `Now: `, `Files: `, and `Blockers: ` lines inside a confirmed
 * leading `[SituationFrame space=<spaceId>]` block so KV prefix comparison preserves cache hits
 * across routine clock/file/blocker updates without ever ignoring user/memory/synthesis content.
 */
export function normalizeComparableDynamicContext(raw: string, spaceId: string): string {
  const trimmed = raw.trim();
  const header = `[SituationFrame space=${spaceId}]`;
  if (trimmed !== header && !trimmed.startsWith(`${header}\n`)) return trimmed;
  const sepIdx = trimmed.indexOf("\n\n");
  const firstBlock = sepIdx === -1 ? trimmed : trimmed.slice(0, sepIdx);
  const rest = sepIdx === -1 ? "" : trimmed.slice(sepIdx);
  const lines = firstBlock.split("\n");
  if (lines.slice(1).some((line) => !SITUATION_FRAME_FIELD_LINE_RX.test(line))) return trimmed;
  if (lines.length > 1 && lines[lines.length - 1]!.startsWith("Blockers: ")) lines.pop();
  if (lines.length > 1 && lines[lines.length - 1]!.startsWith("Files: ")) lines.pop();
  if (lines.length > 1 && lines[lines.length - 1]!.startsWith("Now: ")) lines.pop();
  return `${lines.join("\n")}${rest}`.trim();
}

function refreshHistoryDynamicContext(params: {
  readonly deps: RouteSafeDaemonDeps; readonly space: Space; readonly snapshot: S2ResumeSnapshot;
  readonly baseResumedHistory: readonly S2HistoryMessage[]; readonly liveDynamicContext: string;
  readonly forceRefresh?: boolean; readonly activeRedactor?: OutputRedactor;
  readonly scrub: (text: string) => string; readonly nowMs: number;
}): { readonly history: S2HistoryMessage[]; readonly refreshedInPlace: boolean } {
  const { deps, space, snapshot, liveDynamicContext, scrub, nowMs } = params;
  const nextHistory: S2HistoryMessage[] = params.baseResumedHistory.map((m) => ({ ...m }));

  // Preserve byte-identical history prefix (KV prompt-cache stability) whenever no knowledge,
  // memory, synthesis, mandate, deliberation, commitment, bot-framing, manual file edit, or active redaction rule drifted.
  const oldComparable = normalizeComparableDynamicContext(
    redactOutboundWireText(snapshot.dynamicContext, params.activeRedactor, deps.redactor),
    space.id,
  );
  const liveComparable = normalizeComparableDynamicContext(liveDynamicContext, space.id);
  const historyHasUnscrubbed = nextHistory.some((m) => m.content.length > 0 && scrub(m.content) !== m.content);
  if (!params.forceRefresh && oldComparable === liveComparable && !historyHasUnscrubbed) {
    return { history: nextHistory, refreshedInPlace: false };
  }

  // Strip stale dynamic-context preambles baked into hydrated prior turns ONLY on exact persisted userPrompt suffix match.
  const framePrefix = `[SituationFrame space=${space.id}]`;
  let priorPrompts: string[] | null = null;
  const loadPriorPrompts = (): string[] => {
    if (priorPrompts !== null) return priorPrompts;
    try {
      priorPrompts = deps.store
        .listChatTurns(space.id, snapshot.conversationId, 24)
        .filter((t) => t.id !== snapshot.turnId && typeof t.userPrompt === "string" && t.userPrompt.trim().length > 0)
        .flatMap((t) => {
          const safe = scrub(t.userPrompt);
          return safe !== t.userPrompt ? [t.userPrompt, safe] : [t.userPrompt];
        });
    } catch { priorPrompts = []; }
    return priorPrompts;
  };
  for (let i = 0; i < nextHistory.length; i += 1) {
    const msg = nextHistory[i]!;
    if (msg.role !== "user" || msg.isCurrentTurn !== false || !msg.content.startsWith(framePrefix)) continue;
    for (const p of loadPriorPrompts()) {
      if (msg.content.endsWith(`\n\n${p}`)) {
        nextHistory[i] = { ...msg, content: p };
        break;
      }
    }
  }

  const oldDynRaw = snapshot.dynamicContext;
  const oldDynTrim = oldDynRaw.trim();
  const oldDynRedacted = oldDynTrim ? redactOutboundWireText(oldDynTrim, params.activeRedactor, deps.redactor).trim() : "";
  const oldDynScrubbed = oldDynTrim ? scrub(oldDynTrim) : "";
  const candidates = [...new Set([oldDynRaw, oldDynTrim, oldDynRedacted, oldDynScrubbed].filter((s) => s.length > 0))];
  let refreshedInPlace = false;

  if (candidates.length > 0) {
    const startIdx = Math.max(0, Math.min(snapshot.turnHistoryStartIndex, nextHistory.length));
    const order = [
      ...Array.from({ length: nextHistory.length - startIdx }, (_, k) => startIdx + k),
      ...Array.from({ length: startIdx }, (_, k) => k),
    ];
    for (const idx of order) {
      const msg = nextHistory[idx]!;
      if (msg.role !== "user" || msg.isCurrentTurn === false) continue;
      const replaced = replacePrefixIfMatched(msg.content, candidates, liveDynamicContext);
      if (replaced !== null) {
        nextHistory[idx] = { ...msg, content: replaced };
        refreshedInPlace = true;
        break;
      }
    }
    if (!refreshedInPlace && liveDynamicContext.length > 0) {
      const bounded = liveDynamicContext.length <= MAX_REFRESH_FALLBACK_CHARS
        ? liveDynamicContext
        : `${liveDynamicContext.slice(0, MAX_REFRESH_FALLBACK_CHARS)}…`;
      nextHistory.push({
        role: "user",
        content: `${DEFAULT_S2_PROMPT_FRAGMENTS.resumeContinuation.liveContextRefreshNotice}\n\n${bounded}`,
        timestampMs: nowMs,
        isCurrentTurn: true,
      });
    }
  }
  if (historyHasUnscrubbed) {
    for (let i = 0; i < nextHistory.length; i += 1) {
      const m = nextHistory[i]!;
      if (!m.content) continue;
      const safe = scrub(m.content);
      if (safe !== m.content) nextHistory[i] = { ...m, content: safe };
    }
  }
  return { history: nextHistory, refreshedInPlace };
}

// --- Delivered `/steer` & `/follow-up` Bridge (Human-Attributed, Idempotent, Approval-Note-Isolated) ---

export interface PriorTurnDeliveredInterventionState {
  readonly baseUserPrompt: string;
  readonly priorInterventionObserved: boolean;
  readonly carriedDeliveredMessages: readonly S2DeliveredQueuedMessage[];
}

function isVerifiedIdentifiedHuman(auth: DaemonAuthContext, actorId: string): boolean {
  return Boolean(
    auth.ok && auth.isHuman === true && actorId.startsWith("human:") &&
    actorId !== "human:unknown" && actorId !== "human:anonymous",
  );
}

/** Reads ONLY structured prior delivery evidence BEFORE `persistS2TurnOutcome` overwrites `s2_trace_<turnId>` (never text-scrapes user prompt). */
export function readPriorTurnDeliveredInterventionState(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space;
  readonly snapshot: S2ResumeSnapshot;
  readonly actorId: string;
}): PriorTurnDeliveredInterventionState {
  const { deps, space, snapshot, actorId } = params;
  const turn = deps.store.getChatTurnById(space.id, snapshot.turnId);
  const rawFirst =
    snapshot.history.find((m) => m.role === "user" && m.isCurrentTurn !== false)?.content ??
    snapshot.history.find((m) => m.role === "user")?.content ?? "";
  const strippedFirst = snapshot.dynamicContext && rawFirst.startsWith(`${snapshot.dynamicContext}\n\n`)
    ? rawFirst.slice(snapshot.dynamicContext.length + 2)
    : rawFirst;
  let baseUserPrompt = (turn?.userPrompt || strippedFirst).trim();

  let priorInterventionObserved = false;
  const carried: S2DeliveredQueuedMessage[] = [];
  if (!isSpaceCompartmentShredded(deps, space)) {
    try {
      const rawTraj = deps.envelopeStore.loadCompartmentArtifact<unknown>(space.compartmentId, "sessions", buildTraceArtifactId(snapshot.turnId));
      const parsed = rawTraj ? S2PersistedTurnTrajectorySchema.safeParse(rawTraj) : null;
      if (parsed?.success && parsed.data.spaceId === space.id && parsed.data.runId === snapshot.runId) {
        if ((parsed.data.trace.steeringDeliveredCount ?? 0) > 0 || (parsed.data.trace.followUpsDeliveredCount ?? 0) > 0) {
          priorInterventionObserved = true;
        }
      }
    } catch { /* ignore */ }
    try {
      const rawSc = deps.envelopeStore.loadCompartmentArtifact<unknown>(space.compartmentId, "sessions", buildDeliveredSidecarId(snapshot.turnId));
      if (rawSc && typeof rawSc === "object") {
        const sc = rawSc as Partial<PersistedResumeDeliveredSidecar>;
        if (sc.version === 1 && sc.spaceId === space.id && sc.turnId === snapshot.turnId && sc.runId === snapshot.runId && sc.actorId === actorId && sc.actorId === snapshot.actorId) {
          if (typeof sc.basePromptBeforeResume === "string" && sc.basePromptBeforeResume.trim().length > 0) {
            baseUserPrompt = sc.basePromptBeforeResume;
          }
          if (sc.interventionObserved) priorInterventionObserved = true;
          if (Array.isArray(sc.messages)) {
            for (const m of sc.messages) {
              if (m && typeof m.id === "string" && (m.kind === "steer" || m.kind === "follow_up") && typeof m.text === "string" && m.actorId === actorId) {
                carried.push(m);
              }
            }
          }
        }
      }
    } catch { /* ignore */ }
  }
  return { baseUserPrompt, priorInterventionObserved, carriedDeliveredMessages: carried };
}

export interface ResolvedResumeDeliveredUserTurn {
  readonly composedUserPrompt: string;
  readonly deliveredForDistill: readonly ComposedDeliveredUserMessage[];
  readonly hadAnyMidTurnIntervention: boolean;
  readonly carriedForChain: readonly S2DeliveredQueuedMessage[];
}

export function resolveResumeDeliveredUserTurn(params: {
  readonly deps: Parameters<typeof resolveSensitiveWriteFirewall>[0] & Partial<Pick<RouteSafeDaemonDeps, "redactor">>;
  readonly auth: DaemonAuthContext;
  readonly space: Space;
  readonly snapshot: S2ResumeSnapshot;
  readonly actorId: string;
  readonly priorState: PriorTurnDeliveredInterventionState;
  readonly stepDeliveredMessages?: readonly S2DeliveredQueuedMessage[];
  readonly stepTrace?: S2ExecutionTrace;
  readonly authorizedRedactor?: OutputRedactor;
  readonly scanner?: PreSendSecretScanner;
}): ResolvedResumeDeliveredUserTurn {
  const { deps, auth, space, snapshot, actorId, priorState } = params;
  const stepMsgs = params.stepDeliveredMessages ?? [];
  const stepSawIntervention =
    stepMsgs.length > 0 ||
    (params.stepTrace?.steeringDeliveredCount ?? 0) > 0 ||
    (params.stepTrace?.followUpsDeliveredCount ?? 0) > 0;
  const hadAnyMidTurnIntervention = priorState.priorInterventionObserved || stepSawIntervention;

  if (!isVerifiedIdentifiedHuman(auth, actorId) || snapshot.actorId !== actorId) {
    return { composedUserPrompt: priorState.baseUserPrompt, deliveredForDistill: [], hadAnyMidTurnIntervention, carriedForChain: [] };
  }

  const combinedRaw: S2DeliveredQueuedMessage[] = [];
  const seenIds = new Set<string>();
  for (const m of [...priorState.carriedDeliveredMessages, ...stepMsgs]) {
    if (m.actorId !== actorId) continue;
    if (m.id && seenIds.has(m.id)) continue;
    if (m.id) seenIds.add(m.id);
    combinedRaw.push(m);
  }

  const composed = composeSafeDeliveredTurnUserPrompt({
    initialPrompt: priorState.baseUserPrompt,
    deliveredMessages: combinedRaw,
    expectedActorId: actorId,
    authorizedRedactor: params.authorizedRedactor,
    outboundRedactor: deps.redactor,
    firewall: resolveSensitiveWriteFirewall(deps, auth, space),
    scanner: params.scanner,
  });
  const safeById = new Map(composed.deliveredMessages.map((m) => [m.id, m.text]));
  const carriedForChain = combinedRaw.flatMap((m) => {
    const safeText = safeById.get(m.id);
    return safeText ? [{ ...m, text: safeText }] : [];
  });
  return {
    composedUserPrompt: composed.userPrompt,
    deliveredForDistill: composed.deliveredMessages,
    hadAnyMidTurnIntervention: hadAnyMidTurnIntervention || composed.deliveredMessages.length > 0,
    carriedForChain,
  };
}

export function syncResumeDeliveredSidecar(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space;
  readonly turnId: string;
  readonly conversationId?: string;
  readonly runId?: string;
  readonly actorId?: string;
  readonly basePromptBeforeResume?: string;
  readonly resolved?: ResolvedResumeDeliveredUserTurn;
  readonly isChainedSuspension: boolean;
  readonly nowMs: number;
}): void {
  const { deps, space, turnId } = params;
  if (params.resolved) commitPendingSpaceActivityHandoff(space.id, turnId);
  else discardPendingSpaceActivityHandoff(space.id, turnId);
  if (isSpaceCompartmentShredded(deps, space)) return;
  const artId = buildDeliveredSidecarId(turnId);
  try {
    if (params.isChainedSuspension && params.resolved && params.runId && params.actorId && params.conversationId && (params.resolved.hadAnyMidTurnIntervention || params.resolved.carriedForChain.length > 0)) {
      const payload: PersistedResumeDeliveredSidecar = {
        version: 1, spaceId: space.id, conversationId: params.conversationId, turnId, runId: params.runId, actorId: params.actorId,
        basePromptBeforeResume: params.basePromptBeforeResume ?? "",
        interventionObserved: params.resolved.hadAnyMidTurnIntervention,
        messages: params.resolved.carriedForChain,
      };
      deps.envelopeStore.saveCompartmentArtifact(space.compartmentId, "sessions", artId, payload, params.nowMs);
    } else {
      deleteS2ResumeSnapshot({ dataDir: deps.dataDir, compartmentId: space.compartmentId, fiberId: `delivered_${turnId}` });
    }
  } catch { /* best-effort */ }
}

/** Idempotently persists human-verified delivered `/steer` & `/follow-up` into `chat_turns.user_prompt` (syncs `turns_fts` via trigger). */
export function persistResumeDeliveredChatTurnPrompt(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space;
  readonly turnId: string;
  readonly resolved: ResolvedResumeDeliveredUserTurn;
}): void {
  if (params.resolved.deliveredForDistill.length === 0) return;
  const nextPrompt = params.resolved.composedUserPrompt.trim();
  if (!nextPrompt) return;
  try {
    const curTurn = params.deps.store.getChatTurnById(params.space.id, params.turnId);
    if (!curTurn || curTurn.userPrompt === nextPrompt) return;
    params.deps.store.updateChatTurnPrompt(params.space.id, params.turnId, nextPrompt);
  } catch { /* best-effort; shred/missing turn fails closed */ }
}

/** Retains actually-delivered human `/steer`/`/follow-up` messages in `chat_turns.user_prompt` when Phase 2 fails on a still-valid basis. */
export function retainDeliveredCorrectionsOnPhase2Failure(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly auth: DaemonAuthContext;
  readonly space: Space;
  readonly snapshot: S2ResumeSnapshot;
  readonly actorId: string;
  readonly trackedQueue: TrackedResumeSteerQueue | null;
  readonly basisValid: boolean;
  readonly authorizedRedactor?: OutputRedactor;
  readonly scanner?: PreSendSecretScanner;
  readonly nowMs: number;
}): void {
  const { deps, space, snapshot } = params;
  const drained = params.trackedQueue?.getDeliveredMessages() ?? [];
  if (params.basisValid && drained.length > 0) {
    try {
      const prior = readPriorTurnDeliveredInterventionState({ deps, space, snapshot, actorId: params.actorId });
      const resolved = resolveResumeDeliveredUserTurn({
        deps, auth: params.auth, space, snapshot, actorId: params.actorId, priorState: prior,
        stepDeliveredMessages: drained, authorizedRedactor: params.authorizedRedactor, scanner: params.scanner,
      });
      persistResumeDeliveredChatTurnPrompt({ deps, space, turnId: snapshot.turnId, resolved });
    } catch { /* best-effort */ }
  }
  syncResumeDeliveredSidecar({ deps, space, turnId: snapshot.turnId, isChainedSuspension: false, nowMs: params.nowMs });
}

/** Executes a C-3 pending workspace grant revocation proposal during Phase 1 fiber resume. */
export async function executePendingGrantRevokeProposal(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space;
  readonly proposal: WorkspaceGrantRevokeProposal;
  readonly safeReason?: string;
  readonly activeRedactor?: OutputRedactor;
}): Promise<WorkspaceGrantRevokeOutcome> {
  const { deps, space, proposal, safeReason, activeRedactor } = params;
  try {
    const revokeRes = await revokeWorkspaceGrantThreeStep({
      deps, space, grantId: proposal.grantId,
      reason: safeReason && safeReason.trim().length > 0 ? safeReason : "user_revoked_in_chat",
    });
    if (revokeRes?.changed) {
      return {
        status: "revoked", grantId: revokeRes.grant.id, grantVersion: revokeRes.grant.grantVersion,
        canonicalMountRoot: revokeRes.grant.canonicalMountRoot, abortedRunCount: revokeRes.abortedRunCount,
        staledFiberIds: revokeRes.staledFiberIds,
      };
    }
    const liveActive = deps.workspaceGrantStore?.findActiveGrant({ spaceId: space.id, canonicalMountRoot: proposal.canonicalMountRoot });
    if (liveActive && liveActive.id !== proposal.grantId) return { status: "failed", reason: "GrantSupersededByReentrust" };
    if (revokeRes && (revokeRes.alreadyRevoked || revokeRes.alreadyExpired)) {
      return {
        status: "already_revoked", grantId: revokeRes.grant.id, grantVersion: revokeRes.grant.grantVersion,
        canonicalMountRoot: revokeRes.grant.canonicalMountRoot,
      };
    }
    return { status: "failed", reason: "WorkspaceGrantNotFound" };
  } catch (revokeErr) {
    const rawErr = redactOutboundWireText(revokeErr instanceof Error ? revokeErr.message : String(revokeErr), activeRedactor, deps.redactor).trim();
    return { status: "failed", reason: rawErr.slice(0, 500) || "grant_revoke_failed" };
  }
}

/** Builds a live run-basis validator for Phase 2 resume continuation (shred/archive/bot/epoch/mandate/grant checks). */
export function createResumeBasisValidator(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space;
  readonly bot: Bot | null;
  readonly snapshot: S2ResumeSnapshot;
  readonly createdGrantRef: WorkspaceGrantRef | null;
  readonly createdMountRoot: string | null;
  readonly now: () => number;
}): () => { ok: true } | { ok: false; reason: string } {
  const { deps, space, bot, snapshot, createdGrantRef, createdMountRoot, now } = params;
  return () => {
    const curSpace = deps.store.getSpace(space.id);
    if (!curSpace || isSpaceCompartmentShredded(deps, curSpace)) return { ok: false, reason: "compartment_shredded" };
    if (curSpace.lifecycleState === "archived") return { ok: false, reason: "space_archived" };
    if (bot) {
      const b = deps.store.bots.getBot(bot.id);
      const m = deps.store.bots.listSpaceBots(space.id).find((sb) => sb.botId === bot.id && sb.status === "active");
      if (!b || isBotCompartmentShredded(deps, b)) return { ok: false, reason: "compartment_shredded" };
      if (b.lifecycleState === "archived" || !m) return { ok: false, reason: "bot_changed" };
    }
    if (deps.kernel.getAuthorityEpoch() !== snapshot.authorityEpoch) return { ok: false, reason: "authority_epoch_advanced" };
    if (computeSpaceMandateFingerprint(deps.store, space.id) !== snapshot.mandateFingerprint) return { ok: false, reason: "mandate_changed" };
    if (createdGrantRef && deps.workspaceGrantStore) {
      const grantCheck = deps.workspaceGrantStore.verifyActiveGrantVersion({
        expectedRef: createdGrantRef, expectedSpaceId: space.id, expectedCompartmentId: space.compartmentId,
        expectedOwnerActorId: snapshot.actorId, ...(createdMountRoot ? { expectedCanonicalMountRoot: createdMountRoot } : {}),
        currentAuthorityEpoch: snapshot.authorityEpoch, currentMandateFingerprint: snapshot.mandateFingerprint,
        clockTrapped: deps.kernel.isClockTrapped(), nowMs: now(),
      });
      if (!grantCheck.ok) return { ok: false, reason: `workspace_grant_invalid:${grantCheck.reason}` };
    }
    return { ok: true };
  };
}

// --- Real-Evidence Sync Effect Observer & Honest Receipt/Cleanup Helpers (Zero Fabricated Traces/Attempts) ---

/** Observes positive in-run commit evidence during sync Phase 2 and live-verifies persisted outcomes on failure. */
export class SyncResumeDispatchedObserver {
  private readonly deps: RouteSafeDaemonDeps;
  private readonly space: Space;
  private readonly runId: string;
  private readonly dispatchedRefs = new Set<string>();
  private readonly pendingNoteDispatches = new Map<string, number>();
  private readonly committedNotes = new Map<string, number>();
  private readonly batchIds = new Set<string>();

  constructor(deps: RouteSafeDaemonDeps, space: Space, runId: string) {
    this.deps = deps;
    this.space = space;
    this.runId = runId;
  }

  private adjustPendingNote(noteId: string, delta: number): void {
    const id = noteId.trim();
    if (!id) return;
    const next = (this.pendingNoteDispatches.get(id) ?? 0) + delta;
    if (next <= 0) this.pendingNoteDispatches.delete(id);
    else this.pendingNoteDispatches.set(id, next);
  }

  observeDispatchedEffect(effectRef: string): void {
    const trimmed = effectRef.trim();
    if (!trimmed || trimmed.startsWith("fiber:")) return;
    if (trimmed.startsWith("note:")) return this.adjustPendingNote(trimmed.slice(5), 1);
    this.dispatchedRefs.add(trimmed);
    if (trimmed.startsWith("batch:")) {
      const bid = trimmed.slice(6).trim();
      if (bid) this.batchIds.add(bid);
    }
  }

  observeNotePatchCommitted(committed: { readonly noteId: string; readonly revision: number }): void {
    const id = committed.noteId.trim();
    if (!id) return;
    this.adjustPendingNote(id, -1);
    if (committed.revision >= (this.committedNotes.get(id) ?? 0)) this.committedNotes.set(id, committed.revision);
  }

  observeNotePatchFailed(noteId: string): void {
    this.adjustPendingNote(noteId, -1);
  }

  hasDispatchedEffects(): boolean {
    return this.committedNotes.size > 0 || this.pendingNoteDispatches.size > 0 || this.dispatchedRefs.size > 0;
  }

  /**
   * Verifies positive commit proof (`onNotePatchCommitted` + committed `batch_<id>` manifests)
   * against live `noteStore`/space/compartment permissions and Ring-0 effects.
   * Never infers note ownership from revision drift alone; leaves unverifiable dispatches honestly unknown.
   */
  inspectRealOutcomes(): {
    readonly verifiedNotes: S2TouchedNoteRef[];
    readonly verifiedBatchIds: string[];
    readonly unknownEffectIds: string[];
    readonly hasUnverifiedDispatchedEffect: boolean;
  } {
    const liveSpace = this.deps.store.getSpace(this.space.id);
    const spaceAccessible = Boolean(
      liveSpace && liveSpace.lifecycleState !== "archived" && liveSpace.compartmentId === this.space.compartmentId && !isSpaceCompartmentShredded(this.deps, this.space),
    );
    const verifiedNoteMap = new Map<string, S2TouchedNoteRef>();
    const recordLiveVerifiedNote = (noteId: string, committedRev: number, source: "note_patch_blocks" | "batch_coedit") => {
      if (!spaceAccessible) return;
      try {
        const cur = this.deps.noteStore.getNote(noteId, { spaceId: this.space.id });
        if (!cur || cur.id !== noteId || cur.spaceId !== this.space.id || cur.compartmentId !== this.space.compartmentId || cur.wikiStatus === "archived" || cur.revision < committedRev) return;
        const prev = verifiedNoteMap.get(noteId);
        if (!prev || prev.revision === undefined || committedRev >= prev.revision) {
          verifiedNoteMap.set(noteId, S2TouchedNoteRefSchema.parse({ noteId: cur.id, title: cur.title, revision: committedRev, source }));
        }
      } catch { /* leave unverified on boundary/access error */ }
    };
    for (const [noteId, committedRev] of this.committedNotes.entries()) recordLiveVerifiedNote(noteId, committedRev, "note_patch_blocks");

    const verifiedBatchIds: string[] = [];
    const settledBatchIds = new Set<string>();
    const settledBatchNoteIds = new Set<string>();
    const settledBatchFileEffectIds = new Set<string>();
    const unknownEffectIds = new Set<string>();
    if (spaceAccessible) {
      for (const bid of this.batchIds) {
        try {
          const raw = this.deps.envelopeStore.loadCompartmentArtifact<unknown>(this.space.compartmentId, "sessions", `batch_${bid}`);
          const p = BatchCoEditManifestSchema.safeParse(raw);
          if (!p.success || p.data.batchId !== bid || p.data.spaceId !== this.space.id || p.data.compartmentId !== this.space.compartmentId || p.data.ownership.runId !== this.runId || computeCoEditManifestDigest(p.data) !== p.data.manifestDigestSha256) continue;
          const manifest = p.data;
          const isSettled = manifest.status !== "committing" && manifest.status !== "rolling_back";
          let batchHasAmbiguous = manifest.ambiguousEffectIds.length > 0;
          for (const id of manifest.ambiguousEffectIds) unknownEffectIds.add(id);
          for (const f of manifest.files) {
            const st = this.deps.kernel.getEffect(f.preassignedEffectId)?.state;
            if (f.commitState === "outcome_unknown" || st === "OutcomeUnknown" || st === "Dispatched") {
              unknownEffectIds.add(f.preassignedEffectId);
              batchHasAmbiguous = true;
            } else if (isSettled) settledBatchFileEffectIds.add(f.preassignedEffectId);
          }
          if (isSettled) {
            settledBatchIds.add(bid);
            for (const noteRec of manifest.notes) settledBatchNoteIds.add(noteRec.noteId);
          }
          if (manifest.status === "committed" && !batchHasAmbiguous) {
            verifiedBatchIds.push(bid);
            const snapByNoteId = new Map(manifest.priorNoteSnapshots.map((s) => [s.noteId, s]));
            for (const noteRec of manifest.notes) {
              const snap = snapByNoteId.get(noteRec.noteId);
              if (snap) recordLiveVerifiedNote(noteRec.noteId, snap.newRevision, "batch_coedit");
            }
          }
        } catch { /* leave unverified */ }
      }
    }

    let hasUnverifiedDispatchedEffect = unknownEffectIds.size > 0 || this.pendingNoteDispatches.size > 0;
    for (const ref of this.dispatchedRefs) {
      if (ref.startsWith("batch:")) {
        if (!settledBatchIds.has(ref.slice(6).trim())) hasUnverifiedDispatchedEffect = true;
      } else if (ref.startsWith("note_batch:")) {
        const ids = ref.slice(11).split(",").map((s) => s.trim()).filter(Boolean);
        if (ids.length === 0 || ids.some((id) => !settledBatchNoteIds.has(id))) hasUnverifiedDispatchedEffect = true;
      } else if (!settledBatchFileEffectIds.has(ref)) {
        hasUnverifiedDispatchedEffect = true;
        try {
          const st = this.deps.kernel.getEffect(ref)?.state;
          if (st === "OutcomeUnknown" || st === "Dispatched") unknownEffectIds.add(ref);
        } catch { /* keep unverified */ }
      }
    }
    return { verifiedNotes: [...verifiedNoteMap.values()], verifiedBatchIds, unknownEffectIds: [...unknownEffectIds], hasUnverifiedDispatchedEffect };
  }
}

export function doesPhase1HaveCommittedOrDispatchedEffects(resumeOutcome: Record<string, unknown>): boolean {
  const st = typeof resumeOutcome.status === "string" ? resumeOutcome.status : "";
  return st === "committed" || st === "dispatched" || st === "compensation_incomplete" ||
    resumeOutcome.actionDispatched === true || resumeOutcome.actionExecuted === true || resumeOutcome.replayForbidden === true;
}

export function classifyResumePhase2Error(params: {
  readonly err: unknown;
  readonly signal?: AbortSignal;
  readonly activeRun?: ActiveS2RunAbort;
}): {
  readonly errMsg: string;
  readonly isOutcomeUnknown: boolean;
  readonly isAbortErr: boolean;
  readonly stopReason: DetachedAttemptStopReason | null;
  readonly runStatus: Exclude<DetachedPublicRunStatus, "running">;
  readonly attemptStatus: Exclude<DetachedAttemptStatus, "running" | "completed">;
} {
  const errMsg = params.err instanceof Error ? params.err.message : String(params.err ?? "ResumeContinuationFailed");
  const isOutcomeUnknown = /OutcomeUnknown|failed_dirty/i.test(errMsg);
  const isGrantOrAuthRevoked = /\bGrantRevoked\b|workspace_grant_invalid:|authority_epoch_advanced|mandate_changed/i.test(errMsg);
  const isAbortErr =
    Boolean(params.signal?.aborted) || isGrantOrAuthRevoked ||
    (params.err instanceof Error && (params.err.name === "AbortError" || /^(?:S2Aborted|ExecutorAborted|StoppedByUser|DaemonShuttingDown|GrantRevoked)\b/.test(params.err.message))) ||
    /\bS2 execution aborted\b/i.test(errMsg);
  const rawStopReason = isAbortErr ? resolveDetachedStopReason(params.activeRun, params.signal, params.err) : null;
  const attemptStatus: Exclude<DetachedAttemptStatus, "running" | "completed"> =
    !isOutcomeUnknown && isAbortErr ? "aborted" : isOutcomeUnknown ? "failed_dirty" : "failed_clean";
  const stopReason = attemptStatus === "aborted" ? rawStopReason : null;
  return { errMsg, isOutcomeUnknown, isAbortErr, stopReason, runStatus: mapDetachedTerminalRunStatus(attemptStatus, stopReason), attemptStatus };
}

/** Deletes a resume snapshot in `finally` ONLY when uncleaned AND live fiber is no longer `suspended`. */
export function cleanupSettledResumeSnapshotFallback(params: {
  readonly dataDir: string;
  readonly compartmentId: string;
  readonly fiberId: string;
  readonly snapshotHandle: DeferredResumeSnapshotHandle | null;
  readonly loadFiber: (fiberId: string) => S2SuspendedFiberState | undefined;
}): void {
  if (params.snapshotHandle?.isCleaned()) return;
  try {
    const curFiber = params.loadFiber(params.fiberId);
    if (curFiber && curFiber.status === "suspended") return;
  } catch { /* unreadable -> safe cleanup */ }
  try { deleteS2ResumeSnapshot({ dataDir: params.dataDir, compartmentId: params.compartmentId, fiberId: params.fiberId }); } catch { /* best-effort */ }
}

/** Emits a non-sensitive `s2.fiber_resumed` failure event (opaque verified IDs only) without altering historical audit trajectories. */
export function emitResumeContinuationFailedEvent(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space;
  readonly fiberId: string;
  readonly approved: boolean;
  readonly runId?: string | null;
  readonly turnId?: string | null;
  readonly bot?: Bot | null;
  readonly runStatus: Exclude<DetachedPublicRunStatus, "running">;
  readonly stopReason?: DetachedAttemptStopReason | null;
  readonly replayForbidden: boolean;
  readonly verifiedNoteIds?: readonly string[];
  readonly verifiedNoteRevisions?: Readonly<Record<string, number>>;
  readonly verifiedBatchIds?: readonly string[];
}): void {
  try {
    const liveSpace = params.deps.store.getSpace(params.space.id);
    if (!liveSpace || isSpaceCompartmentShredded(params.deps, liveSpace)) return;
    const noteIds = params.verifiedNoteIds?.length ? [...new Set(params.verifiedNoteIds)].slice(0, 64) : undefined;
    const noteRevs = noteIds && params.verifiedNoteRevisions
      ? Object.fromEntries(noteIds.flatMap((id) => {
          const rev = params.verifiedNoteRevisions![id];
          return typeof rev === "number" && Number.isInteger(rev) && rev > 0 ? [[id, rev] as const] : [];
        }))
      : undefined;
    const batchIds = params.verifiedBatchIds?.length ? [...new Set(params.verifiedBatchIds)].slice(0, 32) : undefined;
    params.deps.store.emitEvent({
      type: "s2.fiber_resumed", spaceId: params.space.id, entityId: params.fiberId, authorityEpoch: params.deps.kernel.getAuthorityEpoch(),
      payload: {
        spaceId: params.space.id, fiberId: params.fiberId,
        ...(params.runId ? { runId: params.runId } : {}), ...(params.turnId ? { turnId: params.turnId } : {}),
        approved: params.approved, continuationCompleted: false, runStatus: params.runStatus,
        ...(params.stopReason ? { stopReason: params.stopReason } : {}), ...(params.replayForbidden ? { replayForbidden: true } : {}),
        ...(noteIds ? { verifiedNoteIds: noteIds } : {}), ...(noteRevs && Object.keys(noteRevs).length > 0 ? { verifiedNoteRevisions: noteRevs } : {}),
        ...(batchIds ? { verifiedBatchIds: batchIds } : {}), ...(params.bot ? { botId: params.bot.id, botCompartmentId: params.bot.compartmentId } : {}),
      },
    });
  } catch { /* best-effort non-sensitive wakeup */ }
}

/**
 * Enriches `/resume` responses from REAL persisted artifacts only (never fabricated traces):
 * merges `buildResumeResponseEnrichment` with any live-verified Phase 2 notes/batches and builds an
 * honest `twoLineReceipt` when MCP `OutcomeUnknown`/`Dispatched` or Phase 2 abort/revocation/dirty failure occurred.
 */
export function buildHonestResumeResponseEnrichment(params: {
  readonly deps: RouteSafeDaemonDeps; readonly space: Space; readonly resumeOutcome: Record<string, unknown>;
  readonly approvalNoteApplied: boolean; readonly continuationRequested: boolean;
  readonly continuationCompleted?: boolean; readonly continuationError?: string | null;
  readonly s2Trace?: S2ExecutionTrace; readonly batchIds?: readonly string[];
  readonly extraVerifiedTouchedNotes?: readonly S2TouchedNoteRef[]; readonly extraUnknownEffectIds?: readonly string[];
  readonly suspendedFiberId?: string | null; readonly redactor?: OutputRedactor;
  readonly runStatusOverride?: Exclude<DetachedPublicRunStatus, "running">; readonly replayForbidden?: boolean;
}): { readonly touchedNotes: S2TouchedNoteRef[]; readonly approvalNoteApplied: boolean; readonly twoLineReceipt: TwoLineReceipt; readonly snapshotCursor: number } {
  const base = buildResumeResponseEnrichment(params);
  const noteMap = new Map<string, S2TouchedNoteRef>(base.touchedNotes.map((n) => [n.noteId, n]));
  let addedExtraNote = false;
  for (const n of params.extraVerifiedTouchedNotes ?? []) {
    const prev = noteMap.get(n.noteId);
    if (!prev || (n.revision !== undefined && (prev.revision === undefined || n.revision > prev.revision))) {
      noteMap.set(n.noteId, n);
      addedExtraNote = true;
    }
  }
  const mergedTouchedNotes = [...noteMap.values()].slice(0, 64);

  const effState = typeof params.resumeOutcome.effectState === "string" ? params.resumeOutcome.effectState : undefined;
  const isMcpUnknown = effState === "OutcomeUnknown" || effState === "Dispatched";
  const extraUnknowns = params.extraUnknownEffectIds ?? [];
  const statusStr = typeof params.resumeOutcome.status === "string" ? params.resumeOutcome.status : undefined;
  const needsReceiptRebuild =
    addedExtraNote || isMcpUnknown || extraUnknowns.length > 0 || statusStr === "action_failed" || statusStr === "dispatched" ||
    params.runStatusOverride === "failed_dirty" || params.runStatusOverride === "failed_clean" ||
    params.runStatusOverride === "stopped" || params.runStatusOverride === "revoked" || params.runStatusOverride === "interrupted";
  if (!needsReceiptRebuild) return base;

  const batches: Array<{ batchId: string; status: BatchCoEditManifest["status"]; summary: string; filesCount: number; notesCount: number }> = [];
  const seenBatches = new Set<string>();
  const unknownEffectIds = new Set<string>(extraUnknowns);
  if (isMcpUnknown && typeof params.resumeOutcome.effectId === "string" && params.resumeOutcome.effectId.trim()) {
    unknownEffectIds.add(params.resumeOutcome.effectId.trim());
  }
  const addBatch = (m: BatchCoEditManifest) => {
    if (seenBatches.has(m.batchId)) return;
    seenBatches.add(m.batchId);
    batches.push({ batchId: m.batchId, status: m.status, summary: m.summary, filesCount: m.files.length, notesCount: m.notes.length });
    for (const id of m.ambiguousEffectIds) unknownEffectIds.add(id);
  };
  const parsedManifest = BatchCoEditManifestSchema.safeParse(params.resumeOutcome.manifest);
  if (parsedManifest.success) addBatch(parsedManifest.data);
  for (const bid of params.batchIds ?? []) {
    if (seenBatches.has(bid)) continue;
    try {
      const raw = params.deps.envelopeStore.loadCompartmentArtifact<unknown>(params.space.compartmentId, "sessions", `batch_${bid}`);
      const p = BatchCoEditManifestSchema.safeParse(raw);
      if (p.success) addBatch(p.data);
    } catch { /* ignore */ }
  }
  const resumeStatus =
    statusStr === "committed" || statusStr === "suspended" || statusStr === "rolled_back" ||
    statusStr === "compensation_incomplete" || statusStr === "rejected" || statusStr === "confirmed" ||
    statusStr === "dispatched" || statusStr === "action_failed" || statusStr === "wake_rejected"
      ? statusStr
      : undefined;
  const actionStatus = typeof params.resumeOutcome.actionStatus === "string" ? (params.resumeOutcome.actionStatus as "executed" | "in_flight" | "timed_out" | "revoked" | "failed" | "not_executed" | "outcome_unknown") : undefined;
  const actionDispatched = typeof params.resumeOutcome.actionDispatched === "boolean" ? params.resumeOutcome.actionDispatched : undefined;
  const actionExecuted = typeof params.resumeOutcome.actionExecuted === "boolean" ? params.resumeOutcome.actionExecuted : undefined;
  const actionError = typeof params.resumeOutcome.actionError === "string" ? params.resumeOutcome.actionError : undefined;

  const receipt = buildTwoLineReceipt({
    ...(params.runStatusOverride ? { runStatus: params.runStatusOverride } : {}),
    resumeStatus,
    ...(actionStatus !== undefined ? { actionStatus } : {}),
    ...(actionDispatched !== undefined ? { actionDispatched } : {}),
    ...(actionExecuted !== undefined ? { actionExecuted } : {}),
    ...(actionError !== undefined ? { actionError } : {}),
    ...(isMcpUnknown || unknownEffectIds.size > 0
      ? { effectState: "outcome_unknown" as const, unknownEffectIds: [...unknownEffectIds] }
      : {}),
    replayForbidden: params.replayForbidden === true || params.resumeOutcome.replayForbidden === true || isMcpUnknown,
    batches,
    touchedNotes: mergedTouchedNotes,
    continuationRequested: params.continuationRequested,
    continuationCompleted: params.continuationCompleted,
    continuationError: params.continuationError,
    pendingSuspension: base.twoLineReceipt.pendingSuspension,
  });
  return redactOutboundWireUnknown(
    { touchedNotes: mergedTouchedNotes, approvalNoteApplied: base.approvalNoteApplied, twoLineReceipt: receipt, snapshotCursor: base.snapshotCursor },
    params.redactor ?? params.deps.getRedactorForSpace(params.space.id), params.deps.redactor,
  ) as { readonly touchedNotes: S2TouchedNoteRef[]; readonly approvalNoteApplied: boolean; readonly twoLineReceipt: TwoLineReceipt; readonly snapshotCursor: number };
}
