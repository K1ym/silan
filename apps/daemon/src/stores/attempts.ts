import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  ExecutorAttemptCostStateSchema,
  ExecutorAttemptRecordSchema,
  ExecutorAttemptStatusSchema,
  IdSchema,
  Sha256HexSchema,
  type ExecutorAttemptCostState,
  type ExecutorAttemptRecord,
  type ExecutorAttemptStatus,
} from "../../../../packages/contracts/src/index.ts";
import type { ActiveS2RunAbortReason } from "../types.ts";
import type { ConversationSummary } from "./settings.ts";

export type ObservedAttemptAbortReason = ActiveS2RunAbortReason | "signal_aborted";
export type DetachedAttemptStatus = ExecutorAttemptStatus;
export type DetachedAttemptCostState = ExecutorAttemptCostState;
export type DetachedAttemptUsageOrigin = "reported" | "estimated" | "unavailable";
export type DetachedAttemptStopReason =
  | "user_stop"
  | "authority_revoked"
  | "authority_flipped"
  | "daemon_shutdown"
  | "daemon_restart"
  | "signal_aborted";

export interface AttemptRunRuntimeMeta {
  readonly spaceId: string | null;
  readonly runId: string;
  readonly botId: string | null;
  readonly ownerActorId: string;
  readonly abortReason?: ObservedAttemptAbortReason;
}

export interface ExecutorAttemptStoreOptions {
  /** Gated A3-2a-1 schema & detached storage flag; defaults to `false` (zero ALTER TABLE or new-column queries). */
  enableDetachedRuns?: boolean;
}

export const DetachedAttemptStatusSchema = ExecutorAttemptStatusSchema;
export const DetachedAttemptCostStateSchema = ExecutorAttemptCostStateSchema;

export const DetachedAttemptToolSummarySchema = z.object({
  callId: IdSchema.optional(),
  toolName: IdSchema,
  status: z.enum(["running", "ok", "error", "blocked", "suspended"]),
  stepIndex: z.number().int().min(0).max(10_000).optional(),
  batchId: IdSchema.optional(),
  fiberId: IdSchema.optional(),
  noteIds: z.array(IdSchema).max(64).optional(),
}).strict();

export const DetachedAttemptEffectSummarySchema = z.object({
  tools: z.array(DetachedAttemptToolSummarySchema).max(128).default([]),
  batchIds: z.array(IdSchema).max(64).default([]),
  noteIds: z.array(IdSchema).max(64).default([]),
  suspendedFiberId: IdSchema.nullable().optional(),
  unknownEffectIds: z.array(IdSchema).max(128).default([]),
}).strict();
export type DetachedAttemptEffectSummary = z.infer<typeof DetachedAttemptEffectSummarySchema>;

export interface DetachedAttemptRecord extends Omit<ExecutorAttemptRecord, "status"> {
  readonly status: DetachedAttemptStatus;
  readonly clientRequestId: string | null;
  readonly requestDigestSha256: string | null;
  readonly conversationId: string | null;
  readonly turnId: string | null;
  readonly ownerActorId: string | null;
  readonly stopReason: string | null;
  readonly costState: DetachedAttemptCostState | null;
  readonly suspendedFiberId: string | null;
  readonly effectSummary: DetachedAttemptEffectSummary | null;
  readonly effectSummaryJson: string | null;
}

export interface DetachedConversationSummaryRow {
  readonly conversationId: string;
  readonly firstStartedAtMs: number;
  readonly lastActivityAtMs: number;
  readonly latestStatus: DetachedAttemptStatus;
  readonly latestStopReason: string | null;
  readonly latestSuspendedFiberId: string | null;
}

export interface AcceptDetachedAttemptInput {
  readonly attemptId?: string;
  readonly runId: string;
  readonly turnId: string;
  readonly conversationId: string;
  readonly spaceId: string;
  readonly ownerActorId: string;
  readonly clientRequestId?: string | null;
  readonly requestDigestSha256: string;
  /** Optional legacy pre-upgrade digest accepted strictly for read-side dedup of already-persisted rows. */
  readonly compatibleLegacyDigestSha256?: string | null;
  readonly botId?: string | null;
  readonly sourceCompartmentIds: readonly string[];
  readonly handoffArtifactId?: string | null;
}

export type AcceptDetachedAttemptResult =
  | { readonly outcome: "accepted"; readonly attempt: DetachedAttemptRecord }
  | { readonly outcome: "deduplicated"; readonly attempt: DetachedAttemptRecord }
  | {
      readonly outcome: "conflict";
      readonly existingAttemptId: string;
      readonly existingRunId: string;
      readonly expectedDigestSha256: string | null;
      readonly receivedDigestSha256: string;
    };

export interface PrepareAcceptedAttemptInput {
  readonly attemptId: string;
  readonly runId: string;
  readonly spaceId: string | null;
  readonly botId: string | null;
  readonly extraSourceCompartmentIds?: readonly string[];
}

export interface CreateFailoverAttemptInput {
  readonly attemptId?: string;
  readonly runId: string;
  readonly spaceId: string | null;
  readonly botId: string | null;
  readonly sourceCompartmentIds: readonly string[];
  readonly handoffArtifactId?: string | null;
  readonly ownerActorId?: string | null;
  readonly conversationId?: string | null;
  readonly turnId?: string | null;
  readonly requestDigestSha256?: string | null;
}

export interface SettleDetachedAttemptInput {
  readonly status: Exclude<DetachedAttemptStatus, "running">;
  readonly stopReason?: DetachedAttemptStopReason | null;
  readonly suspendedFiberId?: string | null;
  readonly effectSummary?: DetachedAttemptEffectSummary | null;
}

export interface ReconciledOrphanedAttempt {
  readonly attemptId: string;
  readonly runId: string;
  readonly spaceId: string | null;
  readonly turnId: string | null;
  readonly conversationId: string | null;
  readonly ownerActorId: string | null;
  readonly dispatchedEffectIds: string[];
  readonly costState: DetachedAttemptCostState | null;
  readonly stopReason: string;
  readonly endedAtMs: number;
}

export interface AttemptPurgeResult {
  readonly attemptIds: string[];
  readonly handoffArtifacts: Array<{ handoffArtifactId: string; spaceId: string | null; sourceCompartmentIds: string[] }>;
}

interface BaseAttemptRow {
  attempt_id: string;
  run_id: string;
  space_id: string | null;
  bot_id: string | null;
  source_compartments_json: string;
  handoff_artifact_id: string | null;
  status: string;
  dispatched_effect_ids_json: string;
  started_at_ms: number;
  ended_at_ms: number | null;
}

interface DetachedAttemptRow extends BaseAttemptRow {
  client_request_id: string | null;
  request_digest_sha256: string | null;
  conversation_id: string | null;
  turn_id: string | null;
  owner_actor_id: string | null;
  stop_reason: string | null;
  cost_state: string | null;
  suspended_fiber_id: string | null;
  effect_summary_json: string | null;
}

const BASE_COLS =
  "attempt_id, run_id, space_id, bot_id, source_compartments_json, handoff_artifact_id, status, dispatched_effect_ids_json, started_at_ms, ended_at_ms";

const DETACHED_EXTRA_COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ["client_request_id", "TEXT"],
  ["request_digest_sha256", "TEXT"],
  ["conversation_id", "TEXT"],
  ["turn_id", "TEXT"],
  ["owner_actor_id", "TEXT"],
  ["stop_reason", "TEXT"],
  ["cost_state", "TEXT"],
  ["suspended_fiber_id", "TEXT"],
  ["effect_summary_json", "TEXT"],
];

const DETACHED_COLS = `${BASE_COLS}, ${DETACHED_EXTRA_COLUMNS.map(([c]) => c).join(", ")}`;
const BaseAttemptWithoutStatusSchema = ExecutorAttemptRecordSchema.omit({ status: true });

function canonicalizeForDigest(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => canonicalizeForDigest(item));
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const v = (value as Record<string, unknown>)[key];
    if (v !== undefined) out[key] = canonicalizeForDigest(v);
  }
  return out;
}

/** Computes a deterministic SHA-256 hex digest over sorted-key canonical JSON (excludes `undefined` keys). */
export function computeDetachedRequestDigest(canonicalInput: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(canonicalizeForDigest(canonicalInput)), "utf8").digest("hex");
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as { errcode?: unknown; message?: unknown };
  return rec.errcode === 2067 || (typeof rec.message === "string" && /UNIQUE constraint failed/i.test(rec.message));
}

function assertRequiredId(value: string, label: string): string {
  if (typeof value !== "string" || value.trim() !== value || !IdSchema.safeParse(value).success) {
    throw new Error(`InvalidAttemptField: ${label} must be a non-empty trimmed identifier`);
  }
  return value;
}

function assertIdentifiedOwner(ownerActorId: string): string {
  const clean = assertRequiredId(ownerActorId, "ownerActorId");
  if (clean === "human:unknown" || clean === "human:anonymous") {
    throw new Error("InvalidAttemptField: ownerActorId must identify a concrete principal");
  }
  return clean;
}

function extractBaseFields(row: BaseAttemptRow) {
  return {
    attemptId: row.attempt_id,
    runId: row.run_id,
    spaceId: row.space_id,
    botId: row.bot_id,
    sourceCompartmentIds: JSON.parse(row.source_compartments_json) as string[],
    handoffArtifactId: row.handoff_artifact_id,
    dispatchedEffectIds: JSON.parse(row.dispatched_effect_ids_json) as string[],
    startedAtMs: row.started_at_ms,
    endedAtMs: row.ended_at_ms,
  };
}

function mapBaseAttemptRow(row: BaseAttemptRow): ExecutorAttemptRecord {
  return ExecutorAttemptRecordSchema.parse({ ...extractBaseFields(row), status: row.status });
}

function mapDetachedAttemptRow(row: DetachedAttemptRow): DetachedAttemptRecord {
  const base = BaseAttemptWithoutStatusSchema.parse(extractBaseFields(row));
  const status = DetachedAttemptStatusSchema.parse(row.status);
  const costState =
    row.cost_state !== null && DetachedAttemptCostStateSchema.safeParse(row.cost_state).success
      ? (row.cost_state as DetachedAttemptCostState)
      : null;
  let effectSummary: DetachedAttemptEffectSummary | null = null;
  if (row.effect_summary_json) {
    try {
      const parsed = DetachedAttemptEffectSummarySchema.safeParse(JSON.parse(row.effect_summary_json));
      if (parsed.success) effectSummary = parsed.data;
    } catch { /* ignore corrupted optional summary */ }
  }
  return {
    ...base,
    status,
    clientRequestId: row.client_request_id,
    requestDigestSha256: row.request_digest_sha256,
    conversationId: row.conversation_id,
    turnId: row.turn_id,
    ownerActorId: row.owner_actor_id,
    stopReason: row.stop_reason,
    costState,
    suspendedFiberId: row.suspended_fiber_id,
    effectSummary,
    effectSummaryJson: row.effect_summary_json,
  };
}

/**
 * Durable attempt-to-effect & handoff-bundle source-compartment index (`daemon.sqlite`).
 * When `enableDetachedRuns === true`, extends `executor_attempts` in-place with nullable idempotency,
 * ownership, terminal-state, startup reconciliation, cleanup, and cost-latch columns (zero schema changes when disabled).
 */
export class ExecutorAttemptStore {
  private static readonly MAX_RUN_RUNTIME_META = 512;
  private static readonly MAX_COST_LATCH_ENTRIES = 1024;
  private detachedEnabled: boolean;
  private detachedSchemaInitialized: boolean;
  private readonly db: DatabaseSync;
  private readonly nowMs: () => number;
  private readonly signalAttemptIds = new WeakMap<AbortSignal, string>();
  private readonly runRuntimeMeta = new Map<string, AttemptRunRuntimeMeta>();
  private readonly costLatchState = new Map<string, { latchedUnsettled: boolean; sawEstimated: boolean }>();

  constructor(db: DatabaseSync, nowMs: () => number = () => Date.now(), opts?: ExecutorAttemptStoreOptions) {
    this.db = db;
    this.nowMs = nowMs;
    this.detachedEnabled = opts?.enableDetachedRuns === true;
    this.detachedSchemaInitialized = false;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS executor_attempts (
        attempt_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        space_id TEXT,
        bot_id TEXT,
        source_compartments_json TEXT NOT NULL DEFAULT '[]',
        handoff_artifact_id TEXT,
        status TEXT NOT NULL,
        dispatched_effect_ids_json TEXT NOT NULL DEFAULT '[]',
        started_at_ms INTEGER NOT NULL,
        ended_at_ms INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_executor_attempts_run ON executor_attempts(run_id, started_at_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_executor_attempts_space ON executor_attempts(space_id, started_at_ms DESC);
    `);
    if (this.detachedEnabled) { this.ensureDetachedAttemptSchema(); this.detachedSchemaInitialized = true; }
  }

  get enableDetachedRuns(): boolean { return this.detachedEnabled; }
  isDetachedStorageEnabled(): boolean { return this.detachedEnabled; }
  hasDetachedSchema(): boolean {
    if (this.detachedSchemaInitialized) return true;
    const cols = this.db.prepare(`PRAGMA table_info(executor_attempts)`).all() as Array<{ name: string }>;
    return cols.some((c) => c.name === "conversation_id");
  }
  setEnableDetachedRuns(enabled: boolean): void {
    if (enabled) { this.ensureDetachedAttemptSchema(); this.detachedSchemaInitialized = true; }
    this.detachedEnabled = enabled;
  }
  private assertDetachedEnabled(allowInFlightSettlement = false): void {
    if (!this.detachedEnabled && !(allowInFlightSettlement && this.detachedSchemaInitialized)) {
      throw new Error("DetachedExecutionDisabled: enableDetachedRuns must be true to access detached attempt storage");
    }
  }
  private ensureDetachedAttemptSchema(): void {
    const existing = new Set((this.db.prepare(`PRAGMA table_info(executor_attempts)`).all() as Array<{ name: string }>).map((c) => c.name));
    for (const [colName, colType] of DETACHED_EXTRA_COLUMNS) {
      if (!existing.has(colName)) this.db.exec(`ALTER TABLE executor_attempts ADD COLUMN ${colName} ${colType}`);
    }
    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_executor_attempts_idempotency ON executor_attempts(space_id, owner_actor_id, client_request_id) WHERE client_request_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_executor_attempts_space_conv ON executor_attempts(space_id, conversation_id, started_at_ms DESC) WHERE conversation_id IS NOT NULL;
    `);
  }

  private runtimeMetaKey(spaceId: string | null, runId: string): string {
    return `${spaceId ?? ""}\0${runId}`;
  }

  private touchCostLatch(
    attemptId: string,
    update: Partial<{ latchedUnsettled: boolean; sawEstimated: boolean }>,
  ): { latchedUnsettled: boolean; sawEstimated: boolean } {
    const cur = this.costLatchState.get(attemptId) ?? { latchedUnsettled: false, sawEstimated: false };
    const next = {
      latchedUnsettled: cur.latchedUnsettled || update.latchedUnsettled === true,
      sawEstimated: cur.sawEstimated || update.sawEstimated === true,
    };
    this.costLatchState.delete(attemptId);
    this.costLatchState.set(attemptId, next);
    if (this.costLatchState.size > ExecutorAttemptStore.MAX_COST_LATCH_ENTRIES) {
      const oldest = this.costLatchState.keys().next().value;
      if (oldest !== undefined) this.costLatchState.delete(oldest);
    }
    return next;
  }

  private deleteMatchedRows(
    rows: readonly BaseAttemptRow[],
    extraRuntimePredicate?: (meta: AttemptRunRuntimeMeta) => boolean,
  ): AttemptPurgeResult {
    const attemptIds: string[] = [];
    const matchedRunKeys = new Set<string>();
    const handoffArtifacts: AttemptPurgeResult["handoffArtifacts"] = [];
    for (const r of rows) {
      const sources = JSON.parse(r.source_compartments_json) as string[];
      attemptIds.push(r.attempt_id);
      matchedRunKeys.add(this.runtimeMetaKey(r.space_id, r.run_id));
      if (r.handoff_artifact_id) {
        handoffArtifacts.push({ handoffArtifactId: r.handoff_artifact_id, spaceId: r.space_id, sourceCompartmentIds: sources });
      }
    }
    if (attemptIds.length > 0) {
      const ph = attemptIds.map(() => "?").join(", ");
      this.db.prepare(`DELETE FROM executor_attempts WHERE attempt_id IN (${ph})`).run(...attemptIds);
      for (const id of attemptIds) this.costLatchState.delete(id);
    }
    for (const [key, meta] of this.runRuntimeMeta.entries()) {
      if (matchedRunKeys.has(key) || extraRuntimePredicate?.(meta)) this.runRuntimeMeta.delete(key);
    }
    return { attemptIds, handoffArtifacts };
  }

  private insertDetachedRow(row: {
    attemptId: string;
    runId: string;
    spaceId: string | null;
    botId: string | null;
    sourceCompartmentIds: readonly string[];
    handoffArtifactId: string | null;
    clientRequestId: string | null;
    requestDigestSha256: string | null;
    conversationId: string | null;
    turnId: string | null;
    ownerActorId: string | null;
  }): DetachedAttemptRecord {
    const sources = [...new Set(row.sourceCompartmentIds.filter(Boolean))];
    this.db
      .prepare(
        `INSERT INTO executor_attempts(
           ${DETACHED_COLS}
         ) VALUES (?, ?, ?, ?, ?, ?, 'running', '[]', ?, NULL, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL)`,
      )
      .run(
        row.attemptId, row.runId, row.spaceId, row.botId, JSON.stringify(sources), row.handoffArtifactId,
        this.nowMs(), row.clientRequestId, row.requestDigestSha256, row.conversationId, row.turnId, row.ownerActorId,
      );
    return this.getDetachedAttemptById(row.attemptId)!;
  }

  // --- Legacy & A3-2a-0 base storage methods (ZERO references to detached columns) ---

  createAttempt(params: {
    attemptId?: string;
    runId: string;
    spaceId: string | null;
    botId: string | null;
    sourceCompartmentIds: readonly string[];
    handoffArtifactId?: string | null;
  }): ExecutorAttemptRecord {
    const attemptId = params.attemptId ?? `att_${crypto.randomBytes(8).toString("hex")}`;
    const sources = [...new Set(params.sourceCompartmentIds.filter(Boolean))];
    this.db
      .prepare(
        `INSERT INTO executor_attempts(${BASE_COLS})
         VALUES (?, ?, ?, ?, ?, ?, 'running', '[]', ?, NULL)`,
      )
      .run(attemptId, params.runId, params.spaceId, params.botId, JSON.stringify(sources), params.handoffArtifactId ?? null, this.nowMs());
    return this.getAttempt(attemptId)!;
  }

  recordDispatchedEffect(attemptId: string, effectId: string): void {
    const row = this.db.prepare(`SELECT dispatched_effect_ids_json FROM executor_attempts WHERE attempt_id = ?`).get(attemptId) as
      | { dispatched_effect_ids_json: string }
      | undefined;
    if (!row) return;
    const ids = new Set<string>(JSON.parse(row.dispatched_effect_ids_json) as string[]);
    ids.add(effectId);
    this.db.prepare(`UPDATE executor_attempts SET dispatched_effect_ids_json = ? WHERE attempt_id = ?`).run(JSON.stringify([...ids]), attemptId);
  }

  mergeSourceCompartments(attemptId: string, extraSourceCompartments: readonly string[]): boolean {
    if (extraSourceCompartments.length === 0) return false;
    const row = this.db.prepare(`SELECT source_compartments_json FROM executor_attempts WHERE attempt_id = ?`).get(attemptId) as
      | { source_compartments_json: string }
      | undefined;
    if (!row) return false;
    const existing = JSON.parse(row.source_compartments_json) as string[];
    const merged = new Set<string>(existing);
    for (const cmp of extraSourceCompartments) if (cmp) merged.add(cmp);
    if (merged.size === existing.length) return false;
    this.db.prepare(`UPDATE executor_attempts SET source_compartments_json = ? WHERE attempt_id = ?`).run(JSON.stringify([...merged]), attemptId);
    return true;
  }

  linkHandoffArtifact(attemptId: string, handoffArtifactId: string, extraSourceCompartments: readonly string[] = []): void {
    const row = this.db.prepare(`SELECT source_compartments_json FROM executor_attempts WHERE attempt_id = ?`).get(attemptId) as
      | { source_compartments_json: string }
      | undefined;
    if (!row) return;
    const sources = new Set<string>([...(JSON.parse(row.source_compartments_json) as string[]), ...extraSourceCompartments.filter(Boolean)]);
    this.db
      .prepare(`UPDATE executor_attempts SET handoff_artifact_id = ?, source_compartments_json = ? WHERE attempt_id = ?`)
      .run(handoffArtifactId, JSON.stringify([...sources]), attemptId);
  }

  bindSignalAttempt(signal: AbortSignal | undefined, attemptId: string): void {
    if (signal) this.signalAttemptIds.set(signal, attemptId);
  }

  getAttemptIdForSignal(signal: AbortSignal): string | null {
    return this.signalAttemptIds.get(signal) ?? null;
  }

  recordRunRuntimeMeta(meta: AttemptRunRuntimeMeta, opts?: { clearAbortReason?: boolean }): void {
    const key = this.runtimeMetaKey(meta.spaceId, meta.runId);
    const existing = this.runRuntimeMeta.get(key);
    const mergedAbortReason = opts?.clearAbortReason ? undefined : (existing?.abortReason ?? meta.abortReason);
    const next: AttemptRunRuntimeMeta = {
      spaceId: meta.spaceId,
      runId: meta.runId,
      botId: meta.botId,
      ownerActorId: existing?.ownerActorId || meta.ownerActorId,
      ...(mergedAbortReason ? { abortReason: mergedAbortReason } : {}),
    };
    this.runRuntimeMeta.delete(key);
    this.runRuntimeMeta.set(key, next);
    if (this.runRuntimeMeta.size > ExecutorAttemptStore.MAX_RUN_RUNTIME_META) {
      const oldest = this.runRuntimeMeta.keys().next().value;
      if (oldest !== undefined) this.runRuntimeMeta.delete(oldest);
    }
  }

  getRunRuntimeMeta(spaceId: string | null, runId: string): AttemptRunRuntimeMeta | null {
    return this.runRuntimeMeta.get(this.runtimeMetaKey(spaceId, runId)) ?? null;
  }

  settleAttempt(attemptId: string, status: ExecutorAttemptStatus): boolean {
    const res = this.db
      .prepare(`UPDATE executor_attempts SET status = ?, ended_at_ms = ? WHERE attempt_id = ? AND status = 'running'`)
      .run(status, this.nowMs(), attemptId);
    return Number(res.changes ?? 0) > 0;
  }

  getAttempt(attemptId: string): ExecutorAttemptRecord | null {
    const row = this.db.prepare(`SELECT ${BASE_COLS} FROM executor_attempts WHERE attempt_id = ?`).get(attemptId) as
      | BaseAttemptRow
      | undefined;
    return row ? mapBaseAttemptRow(row) : null;
  }

  getLatestByRunId(spaceId: string, runId: string): ExecutorAttemptRecord | null {
    const row = this.db
      .prepare(`SELECT ${BASE_COLS} FROM executor_attempts WHERE space_id = ? AND run_id = ? ORDER BY started_at_ms DESC, rowid DESC LIMIT 1`)
      .get(spaceId, runId) as BaseAttemptRow | undefined;
    return row ? mapBaseAttemptRow(row) : null;
  }

  hasDispatchedEffects(attemptId: string): boolean {
    const rec = this.getAttempt(attemptId);
    return rec ? rec.dispatchedEffectIds.length > 0 : true;
  }

  /** Finds and deletes all attempts referencing `compartmentId`, returning attemptIds and referenced handoff bundles for 0-byte deletion. */
  purgeByCompartment(compartmentId: string, spaceId?: string | null, botId?: string | null): AttemptPurgeResult {
    const allRows = this.db.prepare(`SELECT ${BASE_COLS} FROM executor_attempts`).all() as unknown as BaseAttemptRow[];
    const matched = allRows.filter((r) => {
      const sources = JSON.parse(r.source_compartments_json) as string[];
      return sources.includes(compartmentId) || (spaceId && r.space_id === spaceId) || (botId && r.bot_id === botId);
    });
    return this.deleteMatchedRows(matched, (meta) => Boolean((spaceId && meta.spaceId === spaceId) || (botId && meta.botId === botId)));
  }

  // --- Gated A3-2a-1 detached storage methods (`enableDetachedRuns === true` only) ---

  acceptDetachedAttempt(params: AcceptDetachedAttemptInput): AcceptDetachedAttemptResult {
    this.assertDetachedEnabled();
    const spaceId = assertRequiredId(params.spaceId, "spaceId");
    const ownerActorId = assertIdentifiedOwner(params.ownerActorId);
    const runId = assertRequiredId(params.runId, "runId");
    const turnId = assertRequiredId(params.turnId, "turnId");
    const conversationId = assertRequiredId(params.conversationId, "conversationId");
    const clientRequestId =
      params.clientRequestId !== undefined && params.clientRequestId !== null
        ? assertRequiredId(params.clientRequestId, "clientRequestId")
        : null;
    const digest = Sha256HexSchema.parse(params.requestDigestSha256).toLowerCase();
    const legacyDigest = params.compatibleLegacyDigestSha256
      ? Sha256HexSchema.parse(params.compatibleLegacyDigestSha256).toLowerCase()
      : null;
    const attemptId = params.attemptId ? assertRequiredId(params.attemptId, "attemptId") : `att_${crypto.randomBytes(8).toString("hex")}`;
    const botId = params.botId ?? null;

    try {
      const attempt = this.insertDetachedRow({
        attemptId,
        runId,
        spaceId,
        botId,
        sourceCompartmentIds: params.sourceCompartmentIds,
        handoffArtifactId: params.handoffArtifactId ?? null,
        clientRequestId,
        requestDigestSha256: digest,
        conversationId,
        turnId,
        ownerActorId,
      });
      this.recordRunRuntimeMeta({ spaceId, runId, botId, ownerActorId });
      return { outcome: "accepted", attempt };
    } catch (err) {
      if (!clientRequestId || !isUniqueConstraintError(err)) throw err;
      const existing = this.findDetachedByClientRequest({ spaceId, ownerActorId, clientRequestId });
      if (!existing) throw err;
      if (
        existing.requestDigestSha256 === digest ||
        (legacyDigest !== null && existing.requestDigestSha256 === legacyDigest)
      ) {
        return { outcome: "deduplicated", attempt: existing };
      }
      return {
        outcome: "conflict",
        existingAttemptId: existing.attemptId,
        existingRunId: existing.runId,
        expectedDigestSha256: existing.requestDigestSha256,
        receivedDigestSha256: digest,
      };
    }
  }

  prepareAcceptedAttemptForExecution(params: PrepareAcceptedAttemptInput): DetachedAttemptRecord {
    this.assertDetachedEnabled(true);
    const attempt = this.getDetachedAttemptById(params.attemptId);
    if (!attempt) throw new Error(`AcceptedAttemptNotFound: attempt '${params.attemptId}' does not exist`);
    if (attempt.status !== "running") throw new Error(`AcceptedAttemptNotRunning: attempt '${params.attemptId}' is already '${attempt.status}'`);
    if (attempt.runId !== params.runId || attempt.spaceId !== params.spaceId || attempt.botId !== params.botId) {
      throw new Error(`AcceptedAttemptScopeMismatch: attempt '${params.attemptId}' does not match execution scope`);
    }
    if (params.extraSourceCompartmentIds?.length) this.mergeSourceCompartments(attempt.attemptId, params.extraSourceCompartmentIds);
    return this.getDetachedAttemptById(attempt.attemptId)!;
  }

  createFailoverAttempt(params: CreateFailoverAttemptInput): DetachedAttemptRecord {
    this.assertDetachedEnabled();
    return this.insertDetachedRow({
      attemptId: params.attemptId ? assertRequiredId(params.attemptId, "attemptId") : `att_${crypto.randomBytes(8).toString("hex")}`,
      runId: params.runId,
      spaceId: params.spaceId,
      botId: params.botId,
      sourceCompartmentIds: params.sourceCompartmentIds,
      handoffArtifactId: params.handoffArtifactId ?? null,
      clientRequestId: null,
      requestDigestSha256: params.requestDigestSha256 ? Sha256HexSchema.parse(params.requestDigestSha256).toLowerCase() : null,
      conversationId: params.conversationId ?? null,
      turnId: params.turnId ?? null,
      ownerActorId: params.ownerActorId ?? null,
    });
  }

  getDetachedAttemptById(attemptId: string): DetachedAttemptRecord | null {
    this.assertDetachedEnabled(true);
    const row = this.db.prepare(`SELECT ${DETACHED_COLS} FROM executor_attempts WHERE attempt_id = ?`).get(attemptId) as
      | DetachedAttemptRow
      | undefined;
    return row ? mapDetachedAttemptRow(row) : null;
  }

  findDetachedByClientRequest(params: { spaceId: string; ownerActorId: string; clientRequestId: string }): DetachedAttemptRecord | null {
    this.assertDetachedEnabled();
    const row = this.db
      .prepare(`SELECT ${DETACHED_COLS} FROM executor_attempts WHERE space_id = ? AND owner_actor_id = ? AND client_request_id = ? LIMIT 1`)
      .get(params.spaceId, params.ownerActorId, params.clientRequestId) as DetachedAttemptRow | undefined;
    return row ? mapDetachedAttemptRow(row) : null;
  }

  getDetachedAttemptForOwner(params: { spaceId: string; runId: string; ownerActorId: string }): DetachedAttemptRecord | null {
    this.assertDetachedEnabled();
    const row = this.db
      .prepare(
        `SELECT ${DETACHED_COLS} FROM executor_attempts
         WHERE space_id = ? AND run_id = ? AND owner_actor_id = ?
         ORDER BY started_at_ms DESC, rowid DESC LIMIT 1`,
      )
      .get(params.spaceId, params.runId, params.ownerActorId) as DetachedAttemptRow | undefined;
    return row ? mapDetachedAttemptRow(row) : null;
  }

  inspectDetachedRunOwnership(spaceId: string, runId: string): { readonly found: false } | { readonly found: true; readonly attempt: DetachedAttemptRecord } {
    this.assertDetachedEnabled();
    const row = this.db
      .prepare(`SELECT ${DETACHED_COLS} FROM executor_attempts WHERE space_id = ? AND run_id = ? ORDER BY started_at_ms DESC, rowid DESC LIMIT 1`)
      .get(spaceId, runId) as DetachedAttemptRow | undefined;
    return row ? { found: true, attempt: mapDetachedAttemptRow(row) } : { found: false };
  }

  /** Lists all attempts belonging to `(spaceId, runId)` in chronological order (oldest -> newest) for multi-attempt aggregation. */
  listDetachedAttemptsForRun(spaceId: string, runId: string): DetachedAttemptRecord[] {
    this.assertDetachedEnabled();
    const rows = this.db
      .prepare(
        `SELECT ${DETACHED_COLS} FROM executor_attempts
          WHERE space_id = ? AND run_id = ?
          ORDER BY started_at_ms ASC, rowid ASC`,
      )
      .all(spaceId, runId) as unknown as DetachedAttemptRow[];
    return rows.map(mapDetachedAttemptRow);
  }

  listDetachedRunsForOwner(params: { spaceId: string; ownerActorId: string; conversationId?: string; limit?: number }): DetachedAttemptRecord[] {
    this.assertDetachedEnabled();
    const limit = Math.max(1, Math.min(200, Math.floor(params.limit ?? 50)));
    const rows = (
      params.conversationId !== undefined
        ? this.db
            .prepare(`SELECT ${DETACHED_COLS} FROM executor_attempts WHERE space_id = ? AND owner_actor_id = ? AND conversation_id = ? ORDER BY started_at_ms DESC, rowid DESC`)
            .all(params.spaceId, params.ownerActorId, params.conversationId)
        : this.db
            .prepare(`SELECT ${DETACHED_COLS} FROM executor_attempts WHERE space_id = ? AND owner_actor_id = ? ORDER BY started_at_ms DESC, rowid DESC`)
            .all(params.spaceId, params.ownerActorId)
    ) as unknown as DetachedAttemptRow[];
    const seen = new Set<string>();
    const out: DetachedAttemptRecord[] = [];
    for (const row of rows) {
      if (seen.has(row.run_id)) continue;
      seen.add(row.run_id);
      out.push(mapDetachedAttemptRow(row));
      if (out.length >= limit) break;
    }
    return out;
  }

  /**
   * Lists owner-scoped detached conversation metadata derived strictly from `executor_attempts`
   * (zero prompt/reply plaintext, excludes plain `completed` and `failed_over` rows).
   */
  listDetachedConversationSummariesForOwner(params: {
    spaceId: string;
    ownerActorId: string;
    limit?: number;
  }): DetachedConversationSummaryRow[] {
    this.assertDetachedEnabled();
    const cleanSpaceId = assertRequiredId(params.spaceId, "spaceId");
    const cleanOwner = assertIdentifiedOwner(params.ownerActorId);
    const limit = Math.max(1, Math.min(200, Math.floor(params.limit ?? 50)));
    const rows = this.db
      .prepare(
        `SELECT conversation_id, status, stop_reason, suspended_fiber_id, started_at_ms, ended_at_ms
         FROM executor_attempts
         WHERE space_id = ?
           AND owner_actor_id = ?
           AND bot_id IS NULL
           AND conversation_id IS NOT NULL
         ORDER BY started_at_ms DESC, rowid DESC`,
      )
      .all(cleanSpaceId, cleanOwner) as Array<{
      conversation_id: string | null;
      status: string;
      stop_reason: string | null;
      suspended_fiber_id: string | null;
      started_at_ms: number;
      ended_at_ms: number | null;
    }>;

    type ConvAcc = {
      firstStartedAtMs: number;
      lastActivityAtMs: number;
      latestStatus: DetachedAttemptStatus;
      latestStopReason: string | null;
      latestSuspendedFiberId: string | null;
      hasActiveRunning: boolean;
    };
    const byConv = new Map<string, ConvAcc>();
    for (const row of rows) {
      const convId = row.conversation_id;
      if (!convId || !IdSchema.safeParse(convId).success) continue;
      const parsedStatus = DetachedAttemptStatusSchema.safeParse(row.status);
      if (!parsedStatus.success) continue;
      const status = parsedStatus.data;
      const started = Number(row.started_at_ms);
      const activity =
        row.ended_at_ms !== null && row.ended_at_ms !== undefined
          ? Math.max(started, Number(row.ended_at_ms))
          : started;
      const existing = byConv.get(convId);
      if (!existing) {
        byConv.set(convId, {
          firstStartedAtMs: started,
          lastActivityAtMs: activity,
          latestStatus: status,
          latestStopReason: row.stop_reason ?? null,
          latestSuspendedFiberId: row.suspended_fiber_id ?? null,
          hasActiveRunning: status === "running",
        });
      } else {
        if (started < existing.firstStartedAtMs) existing.firstStartedAtMs = started;
        if (activity > existing.lastActivityAtMs) existing.lastActivityAtMs = activity;
        if (status === "running") existing.hasActiveRunning = true;
      }
    }

    const out: DetachedConversationSummaryRow[] = [];
    for (const [conversationId, acc] of byConv.entries()) {
      const effectiveStatus: DetachedAttemptStatus = acc.hasActiveRunning ? "running" : acc.latestStatus;
      const effectiveStopReason = acc.hasActiveRunning ? null : acc.latestStopReason;
      const effectiveSuspendedFiberId = acc.hasActiveRunning ? null : acc.latestSuspendedFiberId;
      if (effectiveStatus === "failed_over") continue;
      if (effectiveStatus === "completed" && effectiveSuspendedFiberId === null) continue;
      out.push({
        conversationId,
        firstStartedAtMs: acc.firstStartedAtMs,
        lastActivityAtMs: acc.lastActivityAtMs,
        latestStatus: effectiveStatus,
        latestStopReason: effectiveStopReason,
        latestSuspendedFiberId: effectiveSuspendedFiberId,
      });
    }
    out.sort((a, b) => b.lastActivityAtMs - a.lastActivityAtMs || a.conversationId.localeCompare(b.conversationId));
    return out.slice(0, limit);
  }

  recordDetachedEffectSummary(attemptId: string, summary: DetachedAttemptEffectSummary): boolean {
    this.assertDetachedEnabled(true);
    const validated = DetachedAttemptEffectSummarySchema.parse(summary);
    const res = this.db
      .prepare(`UPDATE executor_attempts SET effect_summary_json = ? WHERE attempt_id = ? AND status = 'running'`)
      .run(JSON.stringify(validated), attemptId);
    return Number(res.changes ?? 0) > 0;
  }

  settleDetachedAttempt(attemptId: string, params: SettleDetachedAttemptInput): boolean {
    this.assertDetachedEnabled(true);
    const status = DetachedAttemptStatusSchema.exclude(["running"]).parse(params.status);
    if (status === "completed" && params.stopReason != null) {
      throw new Error("InvalidTerminalState: completed attempt cannot record a stopReason");
    }
    const effectJson =
      params.effectSummary !== undefined && params.effectSummary !== null
        ? JSON.stringify(DetachedAttemptEffectSummarySchema.parse(params.effectSummary))
        : null;
    const stopReason = status === "completed" ? null : (params.stopReason ?? null);
    const suspendedFiberId =
      params.suspendedFiberId !== undefined && params.suspendedFiberId !== null
        ? assertRequiredId(params.suspendedFiberId, "suspendedFiberId")
        : null;
    const res = this.db
      .prepare(
        `UPDATE executor_attempts
            SET status = ?, ended_at_ms = ?,
                stop_reason = CASE WHEN ? = 'completed' THEN NULL ELSE COALESCE(stop_reason, ?) END,
                suspended_fiber_id = COALESCE(?, suspended_fiber_id),
                effect_summary_json = COALESCE(?, effect_summary_json)
          WHERE attempt_id = ? AND status = 'running'`,
      )
      .run(status, this.nowMs(), status, stopReason, suspendedFiberId, effectJson, attemptId);
    const settled = Number(res.changes ?? 0) > 0;
    if (settled) {
      const updated = this.getDetachedAttemptById(attemptId);
      if (updated?.ownerActorId) {
        const abortReason: ObservedAttemptAbortReason | undefined =
          status !== "aborted"
            ? undefined
            : updated.stopReason === "user_stop"
              ? "user_stop"
              : updated.stopReason === "authority_revoked" || updated.stopReason === "authority_flipped"
                ? "authority_revoked"
                : updated.stopReason === "daemon_shutdown"
                  ? "shutdown"
                  : "signal_aborted";
        this.recordRunRuntimeMeta(
          { spaceId: updated.spaceId, runId: updated.runId, botId: updated.botId, ownerActorId: updated.ownerActorId, ...(abortReason ? { abortReason } : {}) },
          { clearAbortReason: status === "completed" },
        );
      }
    }
    return settled;
  }

  // --- Approved storage cost-state latch hooks (ModelPort/ledger wiring deferred) ---

  markAttemptCostDispatchStarted(attemptId: string): boolean {
    this.assertDetachedEnabled(true);
    const res = this.db
      .prepare(`UPDATE executor_attempts SET cost_state = 'unsettled' WHERE attempt_id = ? AND status = 'running'`)
      .run(attemptId);
    const changed = Number(res.changes ?? 0) > 0;
    if (changed) this.touchCostLatch(attemptId, {});
    return changed;
  }

  latchAttemptCostUnsettled(attemptId: string): boolean {
    this.assertDetachedEnabled(true);
    this.touchCostLatch(attemptId, { latchedUnsettled: true });
    const res = this.db.prepare(`UPDATE executor_attempts SET cost_state = 'unsettled' WHERE attempt_id = ?`).run(attemptId);
    return Number(res.changes ?? 0) > 0;
  }

  recordAttemptStepCostSettled(attemptId: string, origin: DetachedAttemptUsageOrigin): DetachedAttemptCostState | null {
    this.assertDetachedEnabled(true);
    if (origin === "unavailable") return this.latchAttemptCostUnsettled(attemptId) ? "unsettled" : null;
    const latch = this.costLatchState.get(attemptId);
    if (latch?.latchedUnsettled) return "unsettled";
    if (origin === "estimated" || latch?.sawEstimated) {
      this.touchCostLatch(attemptId, { sawEstimated: true });
      const res = this.db
        .prepare(
          `UPDATE executor_attempts SET cost_state = 'estimated'
            WHERE attempt_id = ? AND status = 'running' AND (cost_state IS NULL OR cost_state IN ('unsettled', 'reported', 'estimated'))`,
        )
        .run(attemptId);
      return Number(res.changes ?? 0) > 0 ? "estimated" : (this.getDetachedAttemptById(attemptId)?.costState ?? null);
    }
    const res = this.db
      .prepare(
        `UPDATE executor_attempts SET cost_state = 'reported'
          WHERE attempt_id = ? AND status = 'running' AND (cost_state IS NULL OR cost_state IN ('unsettled', 'reported'))`,
      )
      .run(attemptId);
    return Number(res.changes ?? 0) > 0 ? "reported" : (this.getDetachedAttemptById(attemptId)?.costState ?? null);
  }

  reconcileOrphanedRunningAttempts(): ReconciledOrphanedAttempt[] {
    this.assertDetachedEnabled();
    const sp = `sp_reconcile_${crypto.randomBytes(4).toString("hex")}`;
    this.db.exec(`SAVEPOINT ${sp}`);
    try {
      const rows = this.db.prepare(`SELECT ${DETACHED_COLS} FROM executor_attempts WHERE status = 'running'`).all() as unknown as DetachedAttemptRow[];
      if (rows.length === 0) {
        this.db.exec(`RELEASE SAVEPOINT ${sp}`);
        return [];
      }
      const now = this.nowMs();
      this.db
        .prepare(`UPDATE executor_attempts SET status = 'interrupted', stop_reason = COALESCE(stop_reason, 'daemon_restart'), ended_at_ms = ? WHERE status = 'running'`)
        .run(now);
      this.db.exec(`RELEASE SAVEPOINT ${sp}`);
      return rows.map((row) => {
        const m = mapDetachedAttemptRow(row);
        return {
          attemptId: m.attemptId,
          runId: m.runId,
          spaceId: m.spaceId,
          turnId: m.turnId,
          conversationId: m.conversationId,
          ownerActorId: m.ownerActorId,
          dispatchedEffectIds: m.dispatchedEffectIds,
          costState: m.costState,
          stopReason: m.stopReason ?? "daemon_restart",
          endedAtMs: now,
        };
      });
    } catch (err) {
      try { this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp}`); } catch { /* ignore */ }
      throw err;
    }
  }

  purgeByConversation(spaceId: string, conversationId: string): AttemptPurgeResult {
    if (!this.hasDetachedSchema()) return { attemptIds: [], handoffArtifacts: [] };
    const cleanSpaceId = assertRequiredId(spaceId, "spaceId");
    const cleanConvId = assertRequiredId(conversationId, "conversationId");
    const rows = this.db
      .prepare(
        `SELECT ${BASE_COLS} FROM executor_attempts
          WHERE space_id = ?
            AND (conversation_id = ? OR run_id IN (SELECT run_id FROM executor_attempts WHERE space_id = ? AND conversation_id = ?))`,
      )
      .all(cleanSpaceId, cleanConvId, cleanSpaceId, cleanConvId) as unknown as BaseAttemptRow[];
    return this.deleteMatchedRows(rows);
  }
}

function describeDetachedConversationPreview(row: DetachedConversationSummaryRow): string {
  if (row.latestStatus === "running") return "后台运行中";
  if (row.latestStatus === "completed" && row.latestSuspendedFiberId !== null) return "等待确认";
  if (row.latestStatus === "aborted") {
    if (row.latestStopReason === "user_stop") return "已停止";
    if (row.latestStopReason === "authority_revoked" || row.latestStopReason === "authority_flipped") {
      return "权限已收回";
    }
    return "已中断";
  }
  if (row.latestStatus === "interrupted") return "已中断";
  if (row.latestStatus === "failed_dirty") return "部分执行未完成";
  return "执行未完成";
}

/**
 * Merges persisted `chat_turns` conversation summaries with owner-scoped zero-turn detached run summaries.
 * Persisted `chat_turns` entries always win on `conversationId`; detached entries carry `turnCount: 0`
 * and neutral status labels with zero prompt/secret text.
 */
export function mergeDetachedConversationSummaries(
  persisted: readonly ConversationSummary[],
  detached: readonly DetachedConversationSummaryRow[],
  limit?: number,
): ConversationSummary[] {
  if (detached.length === 0) {
    return limit !== undefined ? persisted.slice(0, limit) : [...persisted];
  }
  const existingIds = new Set(persisted.map((c) => c.conversationId));
  const merged: ConversationSummary[] = [...persisted];
  for (const row of detached) {
    if (existingIds.has(row.conversationId)) continue;
    existingIds.add(row.conversationId);
    const firstTurnAtMs = Math.max(0, Math.floor(row.firstStartedAtMs));
    const lastTurnAtMs = Math.max(firstTurnAtMs, Math.floor(row.lastActivityAtMs));
    merged.push({
      conversationId: row.conversationId,
      turnCount: 0,
      firstTurnAtMs,
      lastTurnAtMs,
      lastSpeaker: null,
      lastMode: null,
      preview: describeDetachedConversationPreview(row),
    });
  }
  merged.sort((a, b) => b.lastTurnAtMs - a.lastTurnAtMs || a.conversationId.localeCompare(b.conversationId));
  return limit !== undefined ? merged.slice(0, limit) : merged;
}
