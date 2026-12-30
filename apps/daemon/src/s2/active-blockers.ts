import {
  buildExternalActiveConstraintsTailBlockWithStats,
  DEFAULT_EXTERNAL_CONSTRAINTS_MAX_TOKENS,
  hasNegationOrHardConstraint,
  type ExternalActiveConstraintsTailResult,
} from "../../../../packages/cognition/src/index.ts";
import {
  LIVING_SYNTHESIS_SECTIONS,
  S2SuspendedFiberStateSchema,
  type Commitment,
  type Deliberation,
  type LivingSynthesis,
  type Mandate,
  type PlanRun,
  type PlanStep,
  type S2SuspendedFiberState,
  type Space,
  type WorkspaceGrant,
} from "../../../../packages/contracts/src/index.ts";
import {
  extractMemoryStructuredSignals,
  isEntryVisibleForTargetRef,
  normalizeMemoryTargetRefKey,
  readL1CatalogItemSignals,
  type L1CatalogItem,
  type MemoryStructuredSignals,
  type ProjectedMemoryEntry,
} from "../../../../packages/memory/src/index.ts";
import type { RouteSafeDaemonDeps } from "../types.ts";
import type { ActiveWorkState } from "./active-work-store.ts";

export const DEFAULT_ACTIVE_BLOCKERS_MAX_ITEMS = 6;
const MAX_BLOCKER_ITEM_CHARS = 140;

const CLOSED_COMMITMENT_STATUSES = new Set<Commitment["status"]>(["fulfilled", "released", "cancelled"]);
const CLOSED_PLAN_RUN_STATUSES = new Set<PlanRun["status"]>(["completed", "abandoned"]);

const CURRENT_PERIOD_EXCEPTION_RX =
  /(?:本期例外|本次例外|临时例外|仅本期|仅本次|本轮例外|下期恢复|下次恢复|下轮恢复|到期恢复|到期后恢复|恢复默认|恢复原|暂按|临时放宽|临时改用|例外[:：]|有效期至|截止到|current[- ]period exception|one[- ]time exception|temporary exception|this period only|this time only|restore next period|revert next|resume default|temporary override|valid until|exception\s*:)/i;

const OVERTURN_PREMISE_RX =
  /(?:翻案前提|翻案条件|推翻前提|推翻条件|重评条件|重新评估|前提失效|失效条件|反证触发|触发条件|若.{1,24}(?:则改|则推翻|则重评)|如果.{1,24}(?:则改|则推翻|则重评)|overturn(?:ing)?\s+(?:premise|condition|criterion|rule)|flip\s+(?:condition|premise|if)|revisit\s+if|invalidate[ds]?\s+if|re-?evaluate\s+if|counter-?evidence|reversal\s+condition)/i;

export interface SuspendedFiberBlockerView {
  readonly fiberId: string;
  readonly spaceId: string;
  readonly kind: S2SuspendedFiberState["kind"];
  readonly status: S2SuspendedFiberState["status"];
  readonly summary: string;
  readonly updatedAtMs: number;
}

export interface WorkspaceGrantBlockerView {
  readonly id: string;
  readonly spaceId: string;
  readonly status: WorkspaceGrant["status"];
  readonly canonicalMountRoot: string;
  readonly term: WorkspaceGrant["term"];
  readonly updatedAtMs: number;
}

export interface CollectSpaceActiveBlockersInput {
  readonly spaceId: string;
  readonly nowMs?: number;
  readonly suspendedFibers?: readonly SuspendedFiberBlockerView[];
  readonly workspaceGrants?: readonly WorkspaceGrantBlockerView[];
  readonly planRuns?: readonly Pick<PlanRun, "id" | "spaceId" | "goal" | "status" | "updatedAtMs">[];
  readonly planSteps?: readonly Pick<PlanStep, "id" | "planRunId" | "spaceId" | "title" | "status" | "updatedAtMs">[];
  readonly commitments?: readonly Pick<
    Commitment,
    "id" | "spaceId" | "status" | "title" | "counterparty" | "dueAtMs" | "updatedAtMs"
  >[];
  readonly deliberations?: readonly Deliberation[];
  readonly mandates?: readonly Mandate[];
  readonly synthesis?: LivingSynthesis | null;
  readonly extraBlockers?: readonly string[];
  readonly maxItems?: number;
}

export interface BuildTurnExternalActiveConstraintsInput {
  readonly spaceId: string;
  readonly nowMs?: number;
  readonly targetRef?: string | null;
  readonly synthesis?: LivingSynthesis | null;
  readonly l0Entries?: readonly ProjectedMemoryEntry[];
  readonly l1Entries?: readonly ProjectedMemoryEntry[];
  readonly l1Items?: readonly L1CatalogItem[];
  readonly mandates?: readonly Mandate[];
  readonly deliberations?: readonly Deliberation[];
  readonly activeWork?: ActiveWorkState | null;
  readonly activeBlockers?: readonly string[];
  readonly maxTokens?: number;
}

export interface TurnExternalActiveConstraintsResult {
  readonly text: string;
  readonly estimatedTokens: number;
  readonly maxTokens: number;
  readonly truncated: boolean;
  readonly categories: {
    readonly currentPeriodExceptions: string[];
    readonly overturnConditions: string[];
    readonly constraints: string[];
    readonly activeBlockers: string[];
    readonly activeWorkLines: string[];
  };
  readonly includedCounts: ExternalActiveConstraintsTailResult["includedCounts"];
}

function collapseSingleLine(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateCodeUnits(raw: string, maxLen: number): string {
  const clean = collapseSingleLine(raw);
  if (clean.length <= maxLen) return clean;
  if (maxLen <= 1) return Array.from(clean).slice(0, 1).join("").slice(0, maxLen);
  let out = "";
  for (const ch of Array.from(clean)) {
    if (out.length + ch.length + 1 > maxLen) break;
    out += ch;
  }
  return `${out}…`;
}

function formatTailPathLabel(rawPath: string, maxLen = 48): string {
  const clean = collapseSingleLine(rawPath);
  if (!clean) return "workspace";
  const parts = clean.split(/[\\/]+/).filter(Boolean);
  const label = parts.length >= 2 ? `${parts[parts.length - 2]}/${parts[parts.length - 1]}` : (parts[0] ?? clean);
  return truncateCodeUnits(label, maxLen);
}

function pushUnique(target: string[], seen: Set<string>, raw: string, maxLen = 280): void {
  const clean = truncateCodeUnits(raw, maxLen);
  if (!clean) return;
  const key = clean.toLowerCase();
  if (seen.has(key)) return;
  seen.add(key);
  target.push(clean);
}

/**
 * Pure deterministic zero-SQL / zero-LLM / zero-IO blocker extractor (`F-02.01`).
 *
 * Extracts concise, domain-neutral active blockers for `buildSituationFrame({ ..., activeBlockers })`
 * from:
 * 1. Paused S2 fibers awaiting human confirmation
 * 2. Deliberation flip warnings & flipped/revoked mandates
 * 3. Expired standing entrustments (workspace grants) & blocked/failed tasks (plan runs/steps)
 * 4. Disputed or overdue commitments
 * 5. Optional LivingSynthesis blockers & extra caller blockers
 */
export function collectSpaceActiveBlockers(input: CollectSpaceActiveBlockersInput): string[] {
  const nowMs = input.nowMs ?? Date.now();
  const maxItems = Math.max(1, Math.min(DEFAULT_ACTIVE_BLOCKERS_MAX_ITEMS, Math.floor(input.maxItems ?? DEFAULT_ACTIVE_BLOCKERS_MAX_ITEMS)));
  const out: string[] = [];
  const seen = new Set<string>();

  const addBlocker = (raw: string): boolean => {
    if (out.length >= maxItems) return false;
    const clean = truncateCodeUnits(raw, MAX_BLOCKER_ITEM_CHARS);
    if (!clean) return true;
    const key = clean.toLowerCase();
    if (seen.has(key)) return true;
    seen.add(key);
    out.push(clean);
    return out.length < maxItems;
  };

  // 1. Paused fibers awaiting human confirmation (highest operational urgency).
  const suspendedFibers = (input.suspendedFibers ?? [])
    .filter((f) => f.spaceId === input.spaceId && f.status === "suspended")
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.fiberId.localeCompare(b.fiberId));
  for (const fiber of suspendedFibers) {
    const kindHint =
      fiber.kind === "batch_coedit"
        ? "staged edits"
        : fiber.kind === "mcp_effect"
          ? "external action"
          : "confirmation";
    if (!addBlocker(`Awaiting ${kindHint} (${fiber.fiberId}): ${truncateCodeUnits(fiber.summary, 84)}`)) {
      return out;
    }
  }

  // 2. Deliberation flip warnings & overturned/revoked mandates.
  const flippedDelibs = (input.deliberations ?? [])
    .filter((d) => d.spaceId === input.spaceId && (d.status === "flipped" || d.flipConditions.some((fc) => fc.triggered)))
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id));
  for (const d of flippedDelibs) {
    const triggered = d.flipConditions.find((fc) => fc.triggered);
    const reason = triggered?.triggerEvidence ?? triggered?.condition ?? d.flipConditions[0]?.condition ?? d.chosenOption;
    if (!addBlocker(`Overturned decision (${d.id}): ${truncateCodeUnits(reason, 88)}`)) {
      return out;
    }
  }

  const flaggedMandates = (input.mandates ?? [])
    .filter((m) => m.spaceId === input.spaceId && (m.status === "flipped" || m.status === "revoked"))
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id));
  for (const m of flaggedMandates) {
    const label = m.status === "revoked" ? "Revoked mandate" : "Overturned mandate";
    if (!addBlocker(`${label} (${m.id}): ${truncateCodeUnits(m.flippedReason ?? m.title, 88)}`)) {
      return out;
    }
  }

  // 3. Expired standing entrustments & blocked/failed tasks.
  const expiredGrants = (input.workspaceGrants ?? [])
    .filter(
      (g) =>
        g.spaceId === input.spaceId &&
        (g.status === "expired" ||
          (g.status === "active" && g.term.kind === "finite" && g.term.expiresAtMs <= nowMs)),
    )
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id));
  for (const g of expiredGrants) {
    if (!addBlocker(`Expired entrustment (${formatTailPathLabel(g.canonicalMountRoot)}): renewal needed`)) {
      return out;
    }
  }

  const closedRunIds = new Set(
    (input.planRuns ?? [])
      .filter((r) => r.spaceId === input.spaceId && CLOSED_PLAN_RUN_STATUSES.has(r.status))
      .map((r) => r.id),
  );
  const blockedRuns = (input.planRuns ?? [])
    .filter((r) => r.spaceId === input.spaceId && (r.status === "paused_epoch_flip" || r.status === "hysteresis_blocked"))
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id));
  for (const r of blockedRuns) {
    const statusLabel = r.status === "paused_epoch_flip" ? "paused after decision change" : "replan blocked";
    if (!addBlocker(`Blocked task (${r.id}): ${truncateCodeUnits(r.goal, 74)} (${statusLabel})`)) {
      return out;
    }
  }

  const blockedSteps = (input.planSteps ?? [])
    .filter(
      (s) =>
        s.spaceId === input.spaceId &&
        !closedRunIds.has(s.planRunId) &&
        (s.status === "failed" || s.status === "invalidated"),
    )
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id));
  for (const s of blockedSteps) {
    if (!addBlocker(`Blocked step (${s.id}): ${truncateCodeUnits(s.title, 84)} [${s.status}]`)) {
      return out;
    }
  }

  // 4. Disputed or overdue open commitments.
  const blockedCommitments = (input.commitments ?? [])
    .filter(
      (c) =>
        c.spaceId === input.spaceId &&
        !CLOSED_COMMITMENT_STATUSES.has(c.status) &&
        (c.status === "disputed" || (c.dueAtMs !== undefined && c.dueAtMs <= nowMs)),
    )
    .sort((a, b) => {
      const aDisputed = a.status === "disputed" ? 0 : 1;
      const bDisputed = b.status === "disputed" ? 0 : 1;
      if (aDisputed !== bDisputed) return aDisputed - bDisputed;
      const aDue = a.dueAtMs ?? Number.MAX_SAFE_INTEGER;
      const bDue = b.dueAtMs ?? Number.MAX_SAFE_INTEGER;
      if (aDue !== bDue) return aDue - bDue;
      return b.updatedAtMs - a.updatedAtMs;
    });
  for (const c of blockedCommitments) {
    const prefix = c.status === "disputed" ? "Disputed commitment" : "Overdue commitment";
    const who = c.counterparty ? ` [${truncateCodeUnits(c.counterparty, 24)}]` : "";
    if (!addBlocker(`${prefix} (${c.id}): ${truncateCodeUnits(c.title, 78)}${who}`)) {
      return out;
    }
  }

  // 5. Fallback: LivingSynthesis blockers and caller-supplied extra blockers.
  if (input.synthesis && input.synthesis.spaceId === input.spaceId) {
    for (const line of input.synthesis.blockersAndNextStep) {
      if (!addBlocker(line.text)) return out;
    }
  }
  for (const extra of input.extraBlockers ?? []) {
    if (!addBlocker(extra)) return out;
  }

  return out;
}

function isMemoryStillActive(entry: ProjectedMemoryEntry, nowMs: number | undefined): boolean {
  if (entry.lifecycleState === "archived" || entry.supersededAtMs !== null) return false;
  if (nowMs === undefined) return true;
  if (entry.validFromMs > nowMs) return false;
  if (entry.validToMs !== null && entry.validToMs <= nowMs) return false;
  if (entry.expiresAtMs !== null && entry.expiresAtMs <= nowMs) return false;
  return true;
}

function isStructuredSignalsStillActive(signals: MemoryStructuredSignals, nowMs: number | undefined): boolean {
  if (!signals.isActive) return false;
  if (nowMs === undefined) return true;
  if (signals.validFromMs > nowMs) return false;
  if (signals.validToMs !== null && signals.validToMs <= nowMs) return false;
  if (signals.expiresAtMs !== null && signals.expiresAtMs <= nowMs) return false;
  return true;
}

interface ConstraintRoutingBuckets {
  exceptions: string[];
  overturns: string[];
  constraints: string[];
  seenExceptions: Set<string>;
  seenOverturns: Set<string>;
  seenConstraints: Set<string>;
}

function classifyAndRouteText(
  text: string,
  buckets: ConstraintRoutingBuckets,
  opts?: {
    forceException?: boolean;
    forceOverturn?: boolean;
    forceConstraint?: boolean;
  },
): boolean {
  const clean = collapseSingleLine(text);
  if (!clean) return false;
  let routed = false;
  if (opts?.forceException || CURRENT_PERIOD_EXCEPTION_RX.test(clean)) {
    pushUnique(buckets.exceptions, buckets.seenExceptions, clean);
    routed = true;
  }
  if (opts?.forceOverturn || OVERTURN_PREMISE_RX.test(clean)) {
    pushUnique(buckets.overturns, buckets.seenOverturns, clean);
    routed = true;
  }
  if (!routed && (opts?.forceConstraint || hasNegationOrHardConstraint(clean))) {
    pushUnique(buckets.constraints, buckets.seenConstraints, clean);
    routed = true;
  }
  return routed;
}

function classifyMemoryWithSignals(
  text: string,
  signals: MemoryStructuredSignals | undefined,
  buckets: ConstraintRoutingBuckets,
): boolean {
  const clean = collapseSingleLine(text);
  if (!clean) return false;

  if (signals?.temporalScope !== null && signals?.temporalScope !== undefined) {
    let routed = false;
    if (signals.temporalScope === "current_period_exception") {
      pushUnique(buckets.exceptions, buckets.seenExceptions, clean);
      routed = true;
    }
    if (signals.hasOverturnTag) {
      pushUnique(buckets.overturns, buckets.seenOverturns, clean);
      routed = true;
    }
    if (!routed) {
      const allowHardConstraintCheck =
        signals.temporalScope === "long_term_preference" || signals.temporalScope === "general_fact";
      if (
        signals.hasConstraintTag ||
        signals.pinned ||
        (allowHardConstraintCheck && hasNegationOrHardConstraint(clean))
      ) {
        pushUnique(buckets.constraints, buckets.seenConstraints, clean);
        routed = true;
      }
    }
    return routed;
  }

  if (signals && (signals.hasExceptionTag || signals.hasOverturnTag || signals.hasConstraintTag)) {
    let routed = false;
    if (signals.hasExceptionTag) {
      pushUnique(buckets.exceptions, buckets.seenExceptions, clean);
      routed = true;
    }
    if (signals.hasOverturnTag) {
      pushUnique(buckets.overturns, buckets.seenOverturns, clean);
      routed = true;
    }
    if (!routed && (signals.hasConstraintTag || signals.pinned)) {
      pushUnique(buckets.constraints, buckets.seenConstraints, clean);
      routed = true;
    }
    return routed;
  }

  return classifyAndRouteText(clean, buckets, {
    forceConstraint: signals?.pinned === true,
  });
}

/**
 * Pure deterministic zero-SQL / zero-LLM / zero-IO builder assembling a `<= 500`-token
 * tail-appended external active constraints / current-period exceptions / overturn premises block
 * for thin wiring in `apps/daemon/src/routes/runtime.ts`.
 */
export function buildTurnExternalActiveConstraints(
  input: BuildTurnExternalActiveConstraintsInput,
): TurnExternalActiveConstraintsResult {
  const maxTokens = Math.max(
    128,
    Math.min(1000, Math.floor(input.maxTokens ?? DEFAULT_EXTERNAL_CONSTRAINTS_MAX_TOKENS)),
  );
  const buckets = {
    exceptions: [] as string[],
    overturns: [] as string[],
    constraints: [] as string[],
    seenExceptions: new Set<string>(),
    seenOverturns: new Set<string>(),
    seenConstraints: new Set<string>(),
  };
  const blockers: string[] = [];
  const seenBlockers = new Set<string>();
  const activeWorkLines: string[] = [];
  const seenWork = new Set<string>();

  // 1. Deliberation overturn premises (triggered flips first, then active flip conditions & revisitIf).
  const spaceDelibs = (input.deliberations ?? [])
    .filter((d) => d.spaceId === input.spaceId && (d.status === "active" || d.status === "flipped"))
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id));
  for (const d of spaceDelibs) {
    for (const fc of d.flipConditions) {
      if (fc.triggered) {
        const evidence = fc.triggerEvidence ? ` (${truncateCodeUnits(fc.triggerEvidence, 80)})` : "";
        pushUnique(
          buckets.overturns,
          buckets.seenOverturns,
          `FLIPPED [${d.id}]: ${fc.condition}${evidence}`,
        );
      }
    }
    for (const fc of d.flipConditions) {
      if (!fc.triggered) {
        pushUnique(
          buckets.overturns,
          buckets.seenOverturns,
          `Overturn if ${fc.condition} -> revisit "${truncateCodeUnits(d.chosenOption, 80)}"`,
        );
      }
    }
    for (const rej of d.rejectedOptions) {
      if (rej.revisitIf) {
        pushUnique(
          buckets.overturns,
          buckets.seenOverturns,
          `Revisit rejected "${truncateCodeUnits(rej.option, 60)}" if: ${rej.revisitIf}`,
        );
      }
    }
  }

  // 2. L0 & L1 memory entries (recognize current-period exceptions / restoration, overturn premises, & standing rules).
  const activeTargetRefKey = normalizeMemoryTargetRefKey(input.targetRef);
  for (const entry of [...(input.l0Entries ?? []), ...(input.l1Entries ?? [])]) {
    if (!isMemoryStillActive(entry, input.nowMs)) continue;
    if (!isEntryVisibleForTargetRef(entry.tags, input.targetRef)) continue;
    if (entry.scope === "space" && entry.spaceId && entry.spaceId !== input.spaceId) continue;
    const summary = `${collapseSingleLine(entry.title)}: ${collapseSingleLine(entry.content)}`;
    classifyMemoryWithSignals(summary, extractMemoryStructuredSignals(entry), buckets);
  }

  // 3. L1 catalog compact items (when runtime passes `l1.items` instead of full L1 entries).
  for (const item of input.l1Items ?? []) {
    if (item.scope === "space" && item.spaceId && item.spaceId !== input.spaceId) continue;
    const signals = readL1CatalogItemSignals(item);
    if (signals && !isStructuredSignalsStillActive(signals, input.nowMs)) continue;
    if (signals?.targetRef && signals.targetRef.toLowerCase() !== activeTargetRefKey) continue;
    const cleanLine = collapseSingleLine(item.line.replace(/^-\s*\[[^\]]+\]\s*(?:\([^)]+\)\s*)?/, ""));
    classifyMemoryWithSignals(cleanLine, signals, buckets);
  }

  // 4. LivingSynthesis lines (exceptions, overturns, hard constraints/negations, and section blockers).
  // `humanStated` is author-provenance edit protection in `reviseSynthesis`, not constraint force.
  if (input.synthesis && input.synthesis.spaceId === input.spaceId) {
    for (const sec of LIVING_SYNTHESIS_SECTIONS) {
      for (const line of input.synthesis[sec]) {
        const routed = classifyAndRouteText(line.text, buckets);
        if (!routed && sec === "blockersAndNextStep") {
          pushUnique(blockers, seenBlockers, line.text, MAX_BLOCKER_ITEM_CHARS);
        }
      }
    }
  }

  // 5. Active Mandate standing constraints.
  const activeMandates = (input.mandates ?? [])
    .filter((m) => m.spaceId === input.spaceId && m.status === "active")
    .sort((a, b) => b.authorityEpoch - a.authorityEpoch || b.updatedAtMs - a.updatedAtMs);
  for (const m of activeMandates) {
    for (const c of m.constraints) {
      classifyAndRouteText(c, buckets, { forceConstraint: true });
    }
  }

  // 6. ActiveWork constraints & compact work lines (hard identifiers verbatim).
  if (input.activeWork && input.activeWork.spaceId === input.spaceId) {
    for (const c of input.activeWork.activeConstraints) {
      classifyAndRouteText(c, buckets, { forceConstraint: true });
    }
    if (input.activeWork.currentGoal.trim()) {
      pushUnique(activeWorkLines, seenWork, `Goal: ${input.activeWork.currentGoal}`, 180);
    }
    for (const t of input.activeWork.touchedTargets.slice(-4)) {
      const rev = t.revision !== undefined ? ` (rev ${String(t.revision)})` : "";
      pushUnique(activeWorkLines, seenWork, `[${t.kind}] ${t.ref}${rev}`, 160);
    }
    for (const q of input.activeWork.openQuestions.slice(-3)) {
      pushUnique(activeWorkLines, seenWork, `Open: ${q}`, 160);
    }
  }

  // 7. Live operational active blockers (caller-collected from collectSpaceActiveBlockers).
  for (const b of input.activeBlockers ?? []) {
    pushUnique(blockers, seenBlockers, b, MAX_BLOCKER_ITEM_CHARS);
  }

  const tail = buildExternalActiveConstraintsTailBlockWithStats({
    currentPeriodExceptions: buckets.exceptions,
    overturnConditions: buckets.overturns,
    constraints: buckets.constraints,
    activeBlockers: blockers,
    activeWorkLines,
    maxTokens,
  });

  return {
    text: tail.text,
    estimatedTokens: tail.estimatedTokens,
    maxTokens: tail.maxTokens,
    truncated: tail.truncated,
    categories: {
      currentPeriodExceptions: buckets.exceptions,
      overturnConditions: buckets.overturns,
      constraints: buckets.constraints,
      activeBlockers: blockers,
      activeWorkLines,
    },
    includedCounts: tail.includedCounts,
  };
}

/**
 * Daemon-side read-only collector for live `activeBlockers` (`F-02.01`) without raw SQL in routes.
 * Aggregates live suspended S2 fibers, workspace grants, plan runs/steps, commitments, deliberations,
 * mandates, and synthesis blockers for `buildSituationFrame({ ..., activeBlockers })`.
 */
export function collectLiveSpaceActiveBlockers(
  deps: Pick<
    RouteSafeDaemonDeps,
    "envelopeStore" | "planStore" | "workspaceGrantStore" | "store" | "commitmentStore" | "synthesisStore"
  >,
  space: Pick<Space, "id" | "compartmentId">,
  nowMs: number,
  preloaded?: {
    readonly mandates?: readonly Mandate[];
    readonly commitments?: readonly Commitment[];
    readonly deliberations?: readonly Deliberation[];
    readonly synthesis?: LivingSynthesis | null;
  },
): string[] {
  const suspendedFibers: SuspendedFiberBlockerView[] = [];
  try {
    const fiberArtIds = deps.envelopeStore.listCompartmentArtifactIds(space.compartmentId, "sessions", "s2_fiber_");
    for (const artId of fiberArtIds.slice(0, 24)) {
      try {
        const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(space.compartmentId, "sessions", artId);
        const parsed = S2SuspendedFiberStateSchema.safeParse(raw);
        if (parsed.success && parsed.data.spaceId === space.id && parsed.data.status === "suspended") {
          suspendedFibers.push({
            fiberId: parsed.data.fiberId,
            spaceId: parsed.data.spaceId,
            kind: parsed.data.kind,
            status: parsed.data.status,
            summary: parsed.data.summary,
            updatedAtMs: parsed.data.updatedAtMs,
          });
        }
      } catch {
        // Ignore unreadable/corrupt individual fiber artifact
      }
    }
  } catch {
    // Ignore when compartment has no sessions dir yet
  }

  let workspaceGrants: WorkspaceGrantBlockerView[] = [];
  try {
    workspaceGrants = deps.workspaceGrantStore?.listGrants(space.id) ?? [];
  } catch {
    workspaceGrants = [];
  }

  let planRuns: PlanRun[] = [];
  const planSteps: PlanStep[] = [];
  try {
    planRuns = deps.planStore.listPlanRuns(space.id);
    for (const run of planRuns) {
      if (CLOSED_PLAN_RUN_STATUSES.has(run.status)) continue;
      const bundle = deps.planStore.getPlanRunBundle(run.id);
      if (bundle) planSteps.push(...bundle.steps);
    }
  } catch {
    planRuns = [];
  }

  return collectSpaceActiveBlockers({
    spaceId: space.id,
    nowMs,
    suspendedFibers,
    workspaceGrants,
    planRuns,
    planSteps,
    commitments: preloaded?.commitments ?? deps.commitmentStore.listCommitments({ spaceId: space.id }),
    deliberations: preloaded?.deliberations ?? deps.store.listDeliberations(space.id),
    mandates: preloaded?.mandates ?? deps.store.listMandates(space.id),
    synthesis: preloaded?.synthesis !== undefined ? preloaded.synthesis : deps.synthesisStore.getLatest(space.id),
  });
}
