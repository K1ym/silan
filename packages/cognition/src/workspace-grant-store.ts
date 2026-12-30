import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  CreateWorkspaceGrantInputSchema,
  WORKSPACE_GRANT_EFFECT_CLASS,
  WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
  WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
  WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS,
  WorkspaceGrantMountRootSchema,
  WorkspaceGrantSchema,
  type CreateWorkspaceGrantInput,
  type WorkspaceGrant,
  type WorkspaceGrantEventDraft,
  type WorkspaceGrantRef,
  type WorkspaceGrantStatus,
} from "../../contracts/src/v055-workspace-grants.ts";
import {
  evaluateLiveWorkspaceGrantRef,
  validateWorkspaceGrantTerm,
  type WorkspaceGrantLiveCheckResult,
} from "./workspace-grant-eval.ts";

export const WORKSPACE_GRANTS_TABLE_NAME = "workspace_grants" as const;

export class WorkspaceGrantStoreDisabledError extends Error {
  readonly code = "WorkspaceGrantStoreDisabled";
  constructor(message = "workspace_grants schema is not initialized (feature disabled)") {
    super(`WorkspaceGrantStoreDisabled: ${message}`);
    this.name = "WorkspaceGrantStoreDisabledError";
  }
}

export class WorkspaceGrantValidationError extends Error {
  readonly code = "WorkspaceGrantValidationError";
  constructor(message: string) {
    super(`WorkspaceGrantValidationError: ${message}`);
    this.name = "WorkspaceGrantValidationError";
  }
}

export class WorkspaceGrantConflictError extends Error {
  readonly code: "DuplicateSourceFiberConflict" | "ActiveGrantAlreadyExists";
  constructor(code: "DuplicateSourceFiberConflict" | "ActiveGrantAlreadyExists", message: string) {
    super(`${code}: ${message}`);
    this.code = code;
    this.name = "WorkspaceGrantConflictError";
  }
}

interface WorkspaceGrantRow {
  id: string;
  space_id: string;
  compartment_id: string;
  owner_actor_id: string;
  actor_scope: string;
  action_class: string;
  effect_class: string;
  canonical_mount_root: string;
  status: string;
  duration_kind: string;
  expires_at_ms: number | null;
  grant_version: number;
  authority_epoch: number;
  mandate_fingerprint: string;
  source_fiber_id: string | null;
  source_batch_id: string | null;
  proposal_digest_sha256: string | null;
  granted_at_ms: number;
  revoked_at_ms: number | null;
  revoked_reason: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

function rowToGrantObject(r: WorkspaceGrantRow): Record<string, unknown> {
  const term =
    r.duration_kind === "until_revoked" && r.expires_at_ms === null
      ? { kind: "until_revoked" }
      : { kind: r.duration_kind, expiresAtMs: r.expires_at_ms };
  return {
    id: r.id,
    spaceId: r.space_id,
    compartmentId: r.compartment_id,
    ownerActorId: r.owner_actor_id,
    actorScope: r.actor_scope,
    actionClass: r.action_class,
    effectClass: r.effect_class,
    canonicalMountRoot: r.canonical_mount_root,
    status: r.status,
    term,
    grantVersion: r.grant_version,
    authorityEpoch: r.authority_epoch,
    mandateFingerprint: r.mandate_fingerprint,
    sourceFiberId: r.source_fiber_id,
    sourceBatchId: r.source_batch_id,
    proposalDigestSha256: r.proposal_digest_sha256,
    grantedAtMs: r.granted_at_ms,
    revokedAtMs: r.revoked_at_ms,
    revokedReason: r.revoked_reason,
    createdAtMs: r.created_at_ms,
    updatedAtMs: r.updated_at_ms,
  };
}

function mapGrantRow(r: WorkspaceGrantRow): WorkspaceGrant {
  return WorkspaceGrantSchema.parse(rowToGrantObject(r));
}

function normalizeRevokeReason(reason?: string): string {
  const trimmed = (reason ?? "user_revoked").trim();
  if (trimmed.length === 0) return "user_revoked";
  return trimmed.length <= 500 ? trimmed : trimmed.slice(0, 500);
}

function isSameCreateRequest(existing: WorkspaceGrant, input: CreateWorkspaceGrantInput): boolean {
  const sameTerm =
    existing.term.kind === input.term.kind &&
    (existing.term.kind === "until_revoked" ||
      (input.term.kind === "finite" && existing.term.expiresAtMs === input.term.expiresAtMs));
  return (
    sameTerm &&
    existing.spaceId === input.spaceId &&
    existing.compartmentId === input.compartmentId &&
    existing.ownerActorId === input.ownerActorId &&
    existing.canonicalMountRoot === input.canonicalMountRoot &&
    existing.authorityEpoch === input.authorityEpoch &&
    existing.mandateFingerprint === input.mandateFingerprint &&
    existing.sourceBatchId === (input.sourceBatchId ?? null) &&
    existing.proposalDigestSha256 === (input.proposalDigestSha256 ?? null)
  );
}

/** Checks whether the `workspace_grants` table exists without performing any DDL. */
export function hasWorkspaceGrantsTable(db: DatabaseSync): boolean {
  const row = db
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(WORKSPACE_GRANTS_TABLE_NAME) as { ok?: number } | undefined;
  return row?.ok === 1;
}

/**
 * Explicitly initializes the standalone `workspace_grants` table in `cognition.sqlite`.
 * Call ONLY when explicit workspace grants are enabled; never alters legacy tables.
 */
export function initWorkspaceGrantsSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS workspace_grants (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      owner_actor_id TEXT NOT NULL,
      actor_scope TEXT NOT NULL CHECK (actor_scope = '${WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE}'),
      action_class TEXT NOT NULL CHECK (action_class = '${WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS}'),
      effect_class TEXT NOT NULL CHECK (effect_class = '${WORKSPACE_GRANT_EFFECT_CLASS}'),
      canonical_mount_root TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('active', 'revoked', 'expired')),
      duration_kind TEXT NOT NULL CHECK (duration_kind IN ('until_revoked', 'finite')),
      expires_at_ms INTEGER NULL,
      grant_version INTEGER NOT NULL DEFAULT 1 CHECK (grant_version >= 1),
      authority_epoch INTEGER NOT NULL CHECK (authority_epoch >= 1),
      mandate_fingerprint TEXT NOT NULL,
      source_fiber_id TEXT NULL,
      source_batch_id TEXT NULL,
      proposal_digest_sha256 TEXT NULL,
      granted_at_ms INTEGER NOT NULL CHECK (granted_at_ms >= 0),
      revoked_at_ms INTEGER NULL,
      revoked_reason TEXT NULL,
      created_at_ms INTEGER NOT NULL CHECK (created_at_ms >= 0),
      updated_at_ms INTEGER NOT NULL CHECK (updated_at_ms >= created_at_ms),
      CHECK (
        (duration_kind = 'until_revoked' AND expires_at_ms IS NULL AND status IN ('active', 'revoked'))
        OR
        (duration_kind = 'finite' AND expires_at_ms IS NOT NULL AND expires_at_ms > 0 AND expires_at_ms > granted_at_ms AND expires_at_ms <= ${WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS})
      ),
      CHECK (
        (status = 'revoked' AND revoked_at_ms IS NOT NULL AND revoked_reason IS NOT NULL)
        OR
        (status != 'revoked' AND revoked_at_ms IS NULL AND revoked_reason IS NULL)
      )
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_workspace_grants_active_scope
      ON workspace_grants(space_id, canonical_mount_root)
      WHERE status = 'active';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_workspace_grants_source_fiber
      ON workspace_grants(source_fiber_id)
      WHERE source_fiber_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_workspace_grants_space_status
      ON workspace_grants(space_id, status, updated_at_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_workspace_grants_cmp
      ON workspace_grants(compartment_id);
  `);
}

export interface PurgeWorkspaceGrantsResult {
  readonly deletedGrants: number;
  readonly deletedGrantIds: string[];
}

/** In-transaction compartment Forget helper for `cognition.sqlite` (no-ops with zero DDL when disabled). */
export function purgeCompartmentWorkspaceGrantsInTx(
  db: DatabaseSync,
  compartmentId: string,
  opts?: { spaceId?: string },
): PurgeWorkspaceGrantsResult {
  if (!hasWorkspaceGrantsTable(db)) {
    return { deletedGrants: 0, deletedGrantIds: [] };
  }
  const where = opts?.spaceId ? `compartment_id = ? OR space_id = ?` : `compartment_id = ?`;
  const args = opts?.spaceId ? [compartmentId, opts.spaceId] : [compartmentId];
  const rows = db.prepare(`SELECT id FROM workspace_grants WHERE ${where}`).all(...args) as Array<{ id: string }>;
  const deletedGrantIds = rows.map((r) => r.id);
  if (deletedGrantIds.length === 0) return { deletedGrants: 0, deletedGrantIds: [] };
  const res = db.prepare(`DELETE FROM workspace_grants WHERE ${where}`).run(...args);
  return { deletedGrants: Number(res.changes), deletedGrantIds };
}

export interface WorkspaceGrantStoreOptions {
  readonly db: DatabaseSync;
  readonly nowMs?: () => number;
  /** Explicit opt-in for schema DDL. Defaults to `false` so unenabled environments perform zero schema changes. */
  readonly enableSchemaInit?: boolean;
}

export interface CreateWorkspaceGrantResult {
  readonly grant: WorkspaceGrant;
  readonly created: boolean;
  readonly deduplicated: boolean;
  readonly event: WorkspaceGrantEventDraft | null;
}

/** Same-transaction hook invoked inside `BEGIN IMMEDIATE` right after revoking a grant row (e.g. legacy TrustCell revocation). */
export type WorkspaceGrantRevokeInTxHook = (ctx: {
  readonly db: DatabaseSync;
  readonly grant: WorkspaceGrant;
  readonly previousGrantVersion: number;
  readonly nowMs: number;
}) => readonly string[] | void;

export interface RevokeWorkspaceGrantParams {
  readonly spaceId: string;
  readonly grantId: string;
  readonly authorityEpoch: number;
  readonly reason?: string;
  readonly onRevokeInTx?: WorkspaceGrantRevokeInTxHook;
  readonly inExistingTx?: boolean;
}

export interface RevokeWorkspaceGrantResult {
  readonly grant: WorkspaceGrant;
  readonly changed: boolean;
  readonly alreadyRevoked: boolean;
  readonly alreadyExpired: boolean;
  readonly previousGrantVersion: number;
  readonly revokedTrustCellIds: string[];
  readonly event: WorkspaceGrantEventDraft | null;
}

export interface RevokeWorkspaceGrantsByMountRootsParams {
  readonly spaceId: string;
  /** Canonical mount roots pre-normalized by daemon PathGuard (exact string match only, zero path IO). */
  readonly canonicalMountRoots: readonly string[];
  readonly authorityEpoch: number;
  readonly reason?: string;
  readonly onRevokeInTx?: WorkspaceGrantRevokeInTxHook;
  readonly inExistingTx?: boolean;
}

export interface RevokeWorkspaceGrantsBatchResult {
  readonly revokedGrants: WorkspaceGrant[];
  readonly revokedTrustCellIds: string[];
  readonly events: WorkspaceGrantEventDraft[];
}

export interface RevokeAllActiveGrantsOnModeRollbackResult {
  readonly revokedCount: number;
  readonly revokedGrantIds: string[];
}

export interface VerifyWorkspaceGrantVersionInput {
  readonly expectedRef: WorkspaceGrantRef;
  readonly expectedSpaceId: string;
  readonly expectedCompartmentId?: string;
  readonly expectedOwnerActorId?: string;
  readonly expectedCanonicalMountRoot?: string;
  readonly currentAuthorityEpoch?: number;
  readonly currentMandateFingerprint?: string;
  readonly clockTrapped?: boolean;
  readonly nowMs?: number;
}

/**
 * Ring-1.5 SQLite store for explicit single-directory standing grants (`workspace_grants` in `cognition.sqlite`).
 * Zero DDL unless `enableSchemaInit: true`; zero path IO; zero `packages/ports` imports; reuses `daemon_events`.
 */
export class WorkspaceGrantStore {
  private readonly db: DatabaseSync;
  private readonly nowMs: () => number;
  private schemaReadyCache = false;

  constructor(opts: WorkspaceGrantStoreOptions) {
    this.db = opts.db;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    if (opts.enableSchemaInit === true) {
      initWorkspaceGrantsSchema(this.db);
      this.schemaReadyCache = true;
    }
  }

  hasSchema(): boolean {
    if (this.schemaReadyCache) return true;
    const exists = hasWorkspaceGrantsTable(this.db);
    if (exists) this.schemaReadyCache = true;
    return exists;
  }

  /** Idempotently initializes `workspace_grants` schema for runtime hot-enable of `explicit_default_b`. */
  ensureSchema(): void {
    initWorkspaceGrantsSchema(this.db);
    this.schemaReadyCache = true;
  }

  private assertSchemaReady(): void {
    if (!this.hasSchema()) throw new WorkspaceGrantStoreDisabledError();
  }

  private assertValidClock(now: number): void {
    if (!Number.isSafeInteger(now) || now < 0) throw new WorkspaceGrantValidationError("Invalid clock timestamp");
  }

  private runInTx<T>(fn: () => T, inExistingTx?: boolean): T {
    if (inExistingTx) return fn();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private revokeActiveGrantRowInTx(params: {
    existing: WorkspaceGrant;
    spaceId: string;
    authorityEpoch: number;
    cleanReason: string;
    now: number;
    onRevokeInTx?: WorkspaceGrantRevokeInTxHook;
  }): {
    grant: WorkspaceGrant;
    previousGrantVersion: number;
    revokedTrustCellIds: string[];
    event: WorkspaceGrantEventDraft;
  } {
    const { existing, spaceId, authorityEpoch, cleanReason, now, onRevokeInTx } = params;
    const previousGrantVersion = existing.grantVersion;
    const effectiveNow = Math.max(now, existing.createdAtMs);
    this.db
      .prepare(
        `UPDATE workspace_grants
         SET status = 'revoked', grant_version = grant_version + 1,
             revoked_at_ms = ?, revoked_reason = ?, updated_at_ms = ?
         WHERE id = ? AND space_id = ? AND status = 'active'`,
      )
      .run(effectiveNow, cleanReason, effectiveNow, existing.id, spaceId);

    const updated = this.getGrant(existing.id)!;
    const hookIds = onRevokeInTx?.({ db: this.db, grant: updated, previousGrantVersion, nowMs: effectiveNow });
    const revokedTrustCellIds = hookIds ? [...new Set(hookIds.map((v) => v.trim()).filter(Boolean))] : [];
    const event: WorkspaceGrantEventDraft = {
      type: "workspace_grant.revoked",
      spaceId: updated.spaceId,
      entityId: updated.id,
      authorityEpoch,
      payload: {
        grantId: updated.id,
        spaceId: updated.spaceId,
        ownerActorId: updated.ownerActorId,
        actorScope: updated.actorScope,
        actionClass: updated.actionClass,
        canonicalMountRoot: updated.canonicalMountRoot,
        grantVersion: updated.grantVersion,
        previousGrantVersion,
        revokedAtMs: updated.revokedAtMs!,
        reason: updated.revokedReason!,
        ...(revokedTrustCellIds.length > 0 ? { revokedTrustCellIds } : {}),
      },
    };
    return { grant: updated, previousGrantVersion, revokedTrustCellIds, event };
  }

  getGrant(grantId: string): WorkspaceGrant | undefined {
    if (!this.hasSchema()) return undefined;
    const row = this.db.prepare(`SELECT * FROM workspace_grants WHERE id = ?`).get(grantId) as WorkspaceGrantRow | undefined;
    return row ? mapGrantRow(row) : undefined;
  }

  findGrantBySourceFiber(sourceFiberId: string): WorkspaceGrant | undefined {
    if (!this.hasSchema()) return undefined;
    const row = this.db
      .prepare(`SELECT * FROM workspace_grants WHERE source_fiber_id = ?`)
      .get(sourceFiberId) as WorkspaceGrantRow | undefined;
    return row ? mapGrantRow(row) : undefined;
  }

  /** Pure read-only lookup for the active grant covering a canonical directory (hides expired finite grants by default). */
  findActiveGrant(params: {
    spaceId: string;
    canonicalMountRoot: string;
    includeExpired?: boolean;
  }): WorkspaceGrant | undefined {
    if (!this.hasSchema()) return undefined;
    const row = this.db
      .prepare(`SELECT * FROM workspace_grants WHERE space_id = ? AND canonical_mount_root = ? AND status = 'active'`)
      .get(params.spaceId, params.canonicalMountRoot) as WorkspaceGrantRow | undefined;
    if (!row) return undefined;
    const grant = mapGrantRow(row);
    if (!params.includeExpired && !validateWorkspaceGrantTerm(grant, this.nowMs()).ok) return undefined;
    return grant;
  }

  /** Pure read-only Space grant listing (optionally filtered by status or live active validity). */
  listGrants(spaceId: string, opts?: { status?: WorkspaceGrantStatus; activeOnly?: boolean }): WorkspaceGrant[] {
    if (!this.hasSchema()) return [];
    const statusFilter = opts?.status ?? (opts?.activeOnly ? "active" : undefined);
    const rows = statusFilter
      ? (this.db
          .prepare(`SELECT * FROM workspace_grants WHERE space_id = ? AND status = ? ORDER BY updated_at_ms DESC, id ASC`)
          .all(spaceId, statusFilter) as unknown as WorkspaceGrantRow[])
      : (this.db
          .prepare(`SELECT * FROM workspace_grants WHERE space_id = ? ORDER BY updated_at_ms DESC, id ASC`)
          .all(spaceId) as unknown as WorkspaceGrantRow[]);
    const grants = rows.map(mapGrantRow);
    if (!opts?.activeOnly) return grants;
    const now = this.nowMs();
    return grants.filter((g) => g.status === "active" && validateWorkspaceGrantTerm(g, now).ok);
  }

  /** Direct read-only live `(grantId, grantVersion)` + term verification (no batch mutex, no writes). */
  verifyActiveGrantVersion(params: VerifyWorkspaceGrantVersionInput): WorkspaceGrantLiveCheckResult {
    if (!this.hasSchema()) return { ok: false, reason: "grant_store_disabled" };
    const row = this.db
      .prepare(`SELECT * FROM workspace_grants WHERE id = ?`)
      .get(params.expectedRef.grantId) as WorkspaceGrantRow | undefined;
    if (!row) return { ok: false, reason: "grant_not_found" };
    const parsed = WorkspaceGrantSchema.safeParse(rowToGrantObject(row));
    if (!parsed.success) return { ok: false, reason: "invalid_grant_record" };
    return evaluateLiveWorkspaceGrantRef({
      grant: parsed.data,
      expectedRef: params.expectedRef,
      expectedSpaceId: params.expectedSpaceId,
      expectedCompartmentId: params.expectedCompartmentId,
      expectedOwnerActorId: params.expectedOwnerActorId,
      expectedCanonicalMountRoot: params.expectedCanonicalMountRoot,
      currentAuthorityEpoch: params.currentAuthorityEpoch,
      currentMandateFingerprint: params.currentMandateFingerprint,
      clockTrapped: params.clockTrapped,
      nowMs: params.nowMs ?? this.nowMs(),
    });
  }

  /**
   * Atomically creates an explicit standing directory grant:
   * - Deduplicates identical `sourceFiberId` replays (rejects parameter drift on same `sourceFiberId`).
   * - Transitions expired `finite` rows on the same `(spaceId, canonicalMountRoot)` to `expired` (+ version bump)
   *   so explicit re-entrustment after expiry succeeds under the active-only partial unique index.
   * - Rejects creating a duplicate active grant while a live active grant covers the same directory.
   */
  createGrant(input: CreateWorkspaceGrantInput, opts?: { inExistingTx?: boolean }): CreateWorkspaceGrantResult {
    this.assertSchemaReady();
    const parsed = CreateWorkspaceGrantInputSchema.safeParse(input);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new WorkspaceGrantValidationError(`${issue?.path.join(".") || "input"}: ${issue?.message ?? "invalid"}`);
    }
    const data = parsed.data;
    const now = this.nowMs();
    this.assertValidClock(now);

    return this.runInTx(() => {
      const sourceFiberId = data.sourceFiberId ?? null;
      if (sourceFiberId !== null) {
        const existingByFiber = this.findGrantBySourceFiber(sourceFiberId);
        if (existingByFiber) {
          if (isSameCreateRequest(existingByFiber, data)) {
            return { grant: existingByFiber, created: false, deduplicated: true, event: null };
          }
          throw new WorkspaceGrantConflictError(
            "DuplicateSourceFiberConflict",
            `sourceFiberId '${sourceFiberId}' already created a grant with different parameters`,
          );
        }
      }

      if (data.term.kind === "finite" && data.term.expiresAtMs <= now) {
        throw new WorkspaceGrantValidationError("finite expiresAtMs must be strictly greater than current timestamp");
      }

      this.db
        .prepare(
          `UPDATE workspace_grants
           SET status = 'expired', grant_version = grant_version + 1, updated_at_ms = ?
           WHERE space_id = ? AND canonical_mount_root = ?
             AND status = 'active' AND duration_kind = 'finite' AND expires_at_ms IS NOT NULL AND expires_at_ms <= ?`,
        )
        .run(now, data.spaceId, data.canonicalMountRoot, now);

      const existingActive = this.db
        .prepare(`SELECT id FROM workspace_grants WHERE space_id = ? AND canonical_mount_root = ? AND status = 'active'`)
        .get(data.spaceId, data.canonicalMountRoot) as { id: string } | undefined;
      if (existingActive) {
        throw new WorkspaceGrantConflictError(
          "ActiveGrantAlreadyExists",
          `An active grant ('${existingActive.id}') already exists for directory '${data.canonicalMountRoot}'`,
        );
      }

      const id = `wgr_${crypto.randomUUID()}`;
      const expiresAtMs = data.term.kind === "finite" ? data.term.expiresAtMs : null;
      this.db
        .prepare(
          `INSERT INTO workspace_grants(
             id, space_id, compartment_id, owner_actor_id, actor_scope, action_class, effect_class,
             canonical_mount_root, status, duration_kind, expires_at_ms, grant_version,
             authority_epoch, mandate_fingerprint, source_fiber_id, source_batch_id, proposal_digest_sha256,
             granted_at_ms, revoked_at_ms, revoked_reason, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, 1, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
        )
        .run(
          id,
          data.spaceId,
          data.compartmentId,
          data.ownerActorId,
          data.actorScope,
          data.actionClass,
          data.effectClass,
          data.canonicalMountRoot,
          data.term.kind,
          expiresAtMs,
          data.authorityEpoch,
          data.mandateFingerprint,
          sourceFiberId,
          data.sourceBatchId ?? null,
          data.proposalDigestSha256 ?? null,
          now,
          now,
          now,
        );

      const created = this.getGrant(id)!;
      const event: WorkspaceGrantEventDraft = {
        type: "workspace_grant.created",
        spaceId: created.spaceId,
        entityId: created.id,
        authorityEpoch: created.authorityEpoch,
        payload: {
          grantId: created.id,
          spaceId: created.spaceId,
          ownerActorId: created.ownerActorId,
          actorScope: created.actorScope,
          actionClass: created.actionClass,
          canonicalMountRoot: created.canonicalMountRoot,
          grantVersion: created.grantVersion,
          term: created.term,
          sourceFiberId: created.sourceFiberId,
          sourceBatchId: created.sourceBatchId,
        },
      };
      return { grant: created, created: true, deduplicated: false, event };
    }, opts?.inExistingTx);
  }

  /** Atomically revokes one grant (no batch mutex), bumps `grantVersion`, and runs optional `onRevokeInTx` in the same tx. */
  revokeGrant(params: RevokeWorkspaceGrantParams): RevokeWorkspaceGrantResult | undefined {
    this.assertSchemaReady();
    if (!Number.isInteger(params.authorityEpoch) || params.authorityEpoch < 1) {
      throw new WorkspaceGrantValidationError("authorityEpoch must be a positive integer");
    }
    const now = this.nowMs();
    this.assertValidClock(now);
    const cleanReason = normalizeRevokeReason(params.reason);

    return this.runInTx(() => {
      const existing = this.getGrant(params.grantId);
      if (!existing || existing.spaceId !== params.spaceId) return undefined;
      if (existing.status !== "active") {
        return {
          grant: existing,
          changed: false,
          alreadyRevoked: existing.status === "revoked",
          alreadyExpired: existing.status === "expired",
          previousGrantVersion: existing.grantVersion,
          revokedTrustCellIds: [],
          event: null,
        };
      }
      const res = this.revokeActiveGrantRowInTx({
        existing,
        spaceId: params.spaceId,
        authorityEpoch: params.authorityEpoch,
        cleanReason,
        now,
        onRevokeInTx: params.onRevokeInTx,
      });
      return { ...res, changed: true, alreadyRevoked: false, alreadyExpired: false };
    }, params.inExistingTx);
  }

  /** Atomically revokes all active grants in `spaceId` matching exact `canonicalMountRoots` (leaves other directories intact). */
  revokeActiveGrantsByMountRoots(params: RevokeWorkspaceGrantsByMountRootsParams): RevokeWorkspaceGrantsBatchResult {
    this.assertSchemaReady();
    if (!Number.isInteger(params.authorityEpoch) || params.authorityEpoch < 1) {
      throw new WorkspaceGrantValidationError("authorityEpoch must be a positive integer");
    }
    const targetRoots = new Set<string>();
    for (const raw of params.canonicalMountRoots) {
      const parsed = WorkspaceGrantMountRootSchema.safeParse(raw);
      if (!parsed.success) throw new WorkspaceGrantValidationError(`Invalid canonical mount root '${raw}'`);
      targetRoots.add(parsed.data);
    }
    if (targetRoots.size === 0) return { revokedGrants: [], revokedTrustCellIds: [], events: [] };

    const now = this.nowMs();
    this.assertValidClock(now);
    const cleanReason = normalizeRevokeReason(params.reason ?? "mount_removed");

    return this.runInTx(() => {
      const activeRows = this.db
        .prepare(`SELECT * FROM workspace_grants WHERE space_id = ? AND status = 'active' ORDER BY id ASC`)
        .all(params.spaceId) as unknown as WorkspaceGrantRow[];
      const revokedGrants: WorkspaceGrant[] = [];
      const cellIds = new Set<string>();
      const events: WorkspaceGrantEventDraft[] = [];

      for (const row of activeRows) {
        const grant = mapGrantRow(row);
        if (!targetRoots.has(grant.canonicalMountRoot)) continue;
        const res = this.revokeActiveGrantRowInTx({
          existing: grant,
          spaceId: params.spaceId,
          authorityEpoch: params.authorityEpoch,
          cleanReason,
          now,
          onRevokeInTx: params.onRevokeInTx,
        });
        revokedGrants.push(res.grant);
        for (const cid of res.revokedTrustCellIds) cellIds.add(cid);
        events.push(res.event);
      }
      return { revokedGrants, revokedTrustCellIds: [...cellIds], events };
    }, params.inExistingTx);
  }

  /**
   * Mode-rollback sweep: atomically revokes every `status = 'active'` grant when rolling back
   * from `explicit_default_b` to `legacy_trust_cell` (no-op with zero DDL when schema is absent).
   */
  revokeAllActiveGrantsOnModeRollback(
    reason: string,
    nowMs?: number,
  ): RevokeAllActiveGrantsOnModeRollbackResult {
    if (!this.hasSchema()) return { revokedCount: 0, revokedGrantIds: [] };
    const now = nowMs ?? this.nowMs();
    this.assertValidClock(now);
    const cleanReason = normalizeRevokeReason(reason || "authorization_mode_rollback");

    return this.runInTx(() => {
      const rows = this.db
        .prepare(`SELECT id FROM workspace_grants WHERE status = 'active' ORDER BY id ASC`)
        .all() as Array<{ id: string }>;
      const revokedGrantIds = rows.map((r) => r.id);
      if (revokedGrantIds.length === 0) return { revokedCount: 0, revokedGrantIds: [] };

      const res = this.db
        .prepare(
          `UPDATE workspace_grants
           SET status = 'revoked',
               grant_version = grant_version + 1,
               revoked_at_ms = MAX(?, created_at_ms),
               revoked_reason = ?,
               updated_at_ms = MAX(?, created_at_ms)
           WHERE status = 'active'`,
        )
        .run(now, cleanReason, now);
      return { revokedCount: Number(res.changes ?? revokedGrantIds.length), revokedGrantIds };
    });
  }

  /** Partition Forget entry: physically deletes all grant rows in `compartmentId` (no-op with zero DDL when disabled). */
  purgeCompartment(compartmentId: string, opts?: { spaceId?: string; inExistingTx?: boolean }): PurgeWorkspaceGrantsResult {
    if (!this.hasSchema()) return { deletedGrants: 0, deletedGrantIds: [] };
    return this.runInTx(
      () => purgeCompartmentWorkspaceGrantsInTx(this.db, compartmentId, { spaceId: opts?.spaceId }),
      opts?.inExistingTx,
    );
  }
}
