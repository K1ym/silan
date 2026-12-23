import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { MemoryProjectionStore } from "../packages/memory/src/index.ts";
import { TrustCellStore } from "../packages/cognition/src/trust-cells-store.ts";
import {
  WORKSPACE_GRANT_MAX_SHORT_LIVED_CAP_TTL_MS,
  computeShortLivedBatchCapTtlMs,
  computeWorkspaceGrantProposalDigest,
  evaluateWorkspaceGrant,
  resolveWorkspaceGrantTerm,
  type EvaluateWorkspaceGrantInput,
} from "../packages/cognition/src/workspace-grant-eval.ts";
import {
  WorkspaceGrantConflictError,
  WorkspaceGrantStore,
  WorkspaceGrantStoreDisabledError,
  WorkspaceGrantValidationError,
  hasWorkspaceGrantsTable,
  purgeCompartmentWorkspaceGrantsInTx,
} from "../packages/cognition/src/workspace-grant-store.ts";
import { DaemonEventSchema, DaemonEventTypeSchema } from "../packages/contracts/src/runtime.ts";
import {
  WORKSPACE_GRANT_EFFECT_CLASS,
  WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
  WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
  WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS,
  WorkspaceGrantOutcomeSchema,
  WorkspaceGrantSchema,
  type CreateWorkspaceGrantInput,
  type WorkspaceGrant,
} from "../packages/contracts/src/v055-workspace-grants.ts";

const MANDATE_FP = "a".repeat(64);
const ALT_MANDATE_FP = "b".repeat(64);
const DIR_A = "/tmp/silan-workspace/winter-issue";
const DIR_B = "/tmp/silan-workspace/price-list";

function makeTempDb(t: test.TestContext): { db: DatabaseSync } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a3-grants-"));
  const db = new DatabaseSync(path.join(dir, "cognition.sqlite"));
  t.after(() => {
    try {
      db.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  return { db };
}

function makeCreateInput(overrides?: Partial<CreateWorkspaceGrantInput>): CreateWorkspaceGrantInput {
  return {
    spaceId: "sp_personal",
    compartmentId: "cmp_personal",
    ownerActorId: "human:writer",
    actorScope: WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
    actionClass: WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
    effectClass: WORKSPACE_GRANT_EFFECT_CLASS,
    canonicalMountRoot: DIR_A,
    authorityEpoch: 1,
    mandateFingerprint: MANDATE_FP,
    sourceFiberId: "fib_entrust_1",
    sourceBatchId: "bco_1",
    term: { kind: "until_revoked" },
    ...overrides,
  };
}

function makeEvalInput(grant: WorkspaceGrant | null, overrides?: Partial<EvaluateWorkspaceGrantInput>): EvaluateWorkspaceGrantInput {
  return {
    authorizationMode: "explicit_default_b",
    isUnrestrictedHuman: true,
    callerActorId: "human:writer",
    batchActorId: "human:writer",
    actorScope: WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
    botId: null,
    botCompartmentId: null,
    spaceId: "sp_personal",
    compartmentId: "cmp_personal",
    spaceKind: "personal",
    spaceStatus: "active",
    spaceLifecycleState: "active",
    spaceArchivedAtMs: null,
    compartmentShredded: false,
    clockTrapped: false,
    actionClass: WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
    effectClass: WORKSPACE_GRANT_EFFECT_CLASS,
    filesCount: 2,
    notesCount: 0,
    mountRootCount: 1,
    canonicalMountRoot: DIR_A,
    hasOversize: false,
    forceAsk: false,
    budgetExhausted: false,
    currentAuthorityEpoch: 1,
    currentMandateFingerprint: MANDATE_FP,
    nowMs: 1_700_000_010_000,
    grant,
    ...overrides,
  };
}

test("A3-S2 disabled store performs zero schema DDL and fails closed; runtime event types & outcome contracts parse", (t) => {
  assert.equal(DaemonEventTypeSchema.parse("workspace_grant.created"), "workspace_grant.created");
  assert.equal(DaemonEventTypeSchema.parse("workspace_grant.revoked"), "workspace_grant.revoked");
  assert.deepEqual(
    WorkspaceGrantOutcomeSchema.parse({ status: "created", grantId: "wgr_1", grantVersion: 1, term: { kind: "until_revoked" } }),
    { status: "created", grantId: "wgr_1", grantVersion: 1, term: { kind: "until_revoked" } },
  );
  assert.deepEqual(
    WorkspaceGrantOutcomeSchema.parse({ status: "failed", reason: "persist_failed" }),
    { status: "failed", reason: "persist_failed" },
  );

  const { db } = makeTempDb(t);
  new TrustCellStore({ db, nowMs: () => 1_700_000_000_000 });
  const store = new WorkspaceGrantStore({ db, nowMs: () => 1_700_000_000_000 });

  assert.equal(store.hasSchema(), false);
  assert.equal(hasWorkspaceGrantsTable(db), false);
  assert.equal(store.getGrant("wgr_missing"), undefined);
  assert.equal(store.findActiveGrant({ spaceId: "sp_personal", canonicalMountRoot: DIR_A }), undefined);
  assert.deepEqual(store.listGrants("sp_personal"), []);
  assert.deepEqual(
    store.verifyActiveGrantVersion({ expectedRef: { grantId: "wgr_missing", grantVersion: 1 }, expectedSpaceId: "sp_personal" }),
    { ok: false, reason: "grant_store_disabled" },
  );
  assert.deepEqual(store.purgeCompartment("cmp_personal"), { deletedGrants: 0, deletedGrantIds: [] });
  assert.throws(() => store.createGrant(makeCreateInput()), WorkspaceGrantStoreDisabledError);
  assert.throws(() => store.revokeGrant({ spaceId: "sp_personal", grantId: "wgr_1", authorityEpoch: 1 }), WorkspaceGrantStoreDisabledError);
  assert.equal(hasWorkspaceGrantsTable(db), false);
});

test("A3-S2 SQLite store: duration_kind/term lifecycle, partial unique indexes, dedupe, re-grant after revoke/expiry, and live version check", (t) => {
  const { db } = makeTempDb(t);
  let now = 1_700_000_000_000;
  const store = new WorkspaceGrantStore({ db, nowMs: () => now, enableSchemaInit: true });

  // 1. Create until_revoked grant and verify authoritative SQLite columns (`duration_kind`, `expires_at_ms`) + event draft.
  const c1 = store.createGrant(makeCreateInput({ sourceFiberId: "fib_a1", term: { kind: "until_revoked" } }));
  assert.equal(c1.created, true);
  assert.equal(c1.grant.term.kind, "until_revoked");
  assert.equal(c1.grant.grantVersion, 1);
  const rawRow = db.prepare(`SELECT duration_kind, expires_at_ms FROM workspace_grants WHERE id = ?`).get(c1.grant.id) as {
    duration_kind: string;
    expires_at_ms: number | null;
  };
  assert.deepEqual({ ...rawRow }, { duration_kind: "until_revoked", expires_at_ms: null });
  assert.equal(DaemonEventSchema.parse({ cursor: 1, timestampMs: now, ...c1.event! }).type, "workspace_grant.created");

  // 2. Identical sourceFiberId replay deduplicates; drift conflicts; active partial unique index blocks second active row.
  const dup = store.createGrant(makeCreateInput({ sourceFiberId: "fib_a1", term: { kind: "until_revoked" } }));
  assert.equal(dup.created, false);
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.event, null);
  assert.equal(dup.grant.id, c1.grant.id);

  assert.throws(
    () => store.createGrant(makeCreateInput({ sourceFiberId: "fib_a1", canonicalMountRoot: DIR_B })),
    (err: unknown) => err instanceof WorkspaceGrantConflictError && err.code === "DuplicateSourceFiberConflict",
  );
  assert.throws(
    () => store.createGrant(makeCreateInput({ sourceFiberId: "fib_a2", term: { kind: "until_revoked" } })),
    (err: unknown) => err instanceof WorkspaceGrantConflictError && err.code === "ActiveGrantAlreadyExists",
  );
  // Raw SQL also blocked by partial unique index AND table CHECK constraints (forbidding sentinel/contradictory rows).
  assert.throws(
    () =>
      db
        .prepare(
          `INSERT INTO workspace_grants(
             id, space_id, compartment_id, owner_actor_id, actor_scope, action_class, effect_class,
             canonical_mount_root, status, duration_kind, expires_at_ms, grant_version, authority_epoch,
             mandate_fingerprint, source_fiber_id, granted_at_ms, created_at_ms, updated_at_ms
           ) VALUES ('wgr_raw', 'sp_personal', 'cmp_personal', 'human:writer', 'silan:brain', 's2.files_patch_batch', 'reversible',
             ?, 'active', 'until_revoked', NULL, 1, 1, ?, 'fib_raw', ?, ?, ?)`,
        )
        .run(DIR_A, MANDATE_FP, now, now, now),
    /UNIQUE constraint failed/i,
  );
  assert.throws(
    () =>
      db
        .prepare(
          `INSERT INTO workspace_grants(
             id, space_id, compartment_id, owner_actor_id, actor_scope, action_class, effect_class,
             canonical_mount_root, status, duration_kind, expires_at_ms, grant_version, authority_epoch,
             mandate_fingerprint, source_fiber_id, granted_at_ms, created_at_ms, updated_at_ms
           ) VALUES ('wgr_bad_chk', 'sp_personal', 'cmp_personal', 'human:writer', 'silan:brain', 's2.files_patch_batch', 'reversible',
             ?, 'active', 'finite', 0, 1, 1, ?, 'fib_chk', ?, ?, ?)`,
        )
        .run(DIR_B, MANDATE_FP, now, now, now),
    /CHECK constraint failed/i,
  );

  // 3. Independent finite grant on DIR_B coexists; live version check passes for active grant.
  const cB = store.createGrant(
    makeCreateInput({
      sourceFiberId: "fib_b1",
      sourceBatchId: null,
      canonicalMountRoot: DIR_B,
      term: { kind: "finite", expiresAtMs: now + 60_000 },
    }),
  );
  assert.deepEqual(cB.grant.term, { kind: "finite", expiresAtMs: now + 60_000 });
  assert.equal(store.listGrants("sp_personal", { activeOnly: true }).length, 2);

  now += 5_000;
  assert.deepEqual(
    store.verifyActiveGrantVersion({
      expectedRef: { grantId: c1.grant.id, grantVersion: 1 },
      expectedSpaceId: "sp_personal",
      expectedCompartmentId: "cmp_personal",
      expectedOwnerActorId: "human:writer",
      expectedCanonicalMountRoot: DIR_A,
      currentAuthorityEpoch: 1,
      currentMandateFingerprint: MANDATE_FP,
    }),
    { ok: true, grantId: c1.grant.id, grantVersion: 1, term: { kind: "until_revoked" }, remainingMs: null },
  );

  // 4. Revoke DIR_A: version 1 -> 2, immediate rejection, DIR_B intact, idempotent repeat, replay never revives, explicit re-grant succeeds.
  now += 1_000;
  const revA = store.revokeGrant({ spaceId: "sp_personal", grantId: c1.grant.id, authorityEpoch: 1, reason: "user_revoked" })!;
  assert.equal(revA.changed, true);
  assert.equal(revA.previousGrantVersion, 1);
  assert.equal(revA.grant.status, "revoked");
  assert.equal(revA.grant.grantVersion, 2);
  assert.equal(DaemonEventSchema.parse({ cursor: 2, timestampMs: now, ...revA.event! }).type, "workspace_grant.revoked");
  assert.equal(store.revokeGrant({ spaceId: "sp_other", grantId: cB.grant.id, authorityEpoch: 1 }), undefined);
  assert.equal(store.revokeGrant({ spaceId: "sp_personal", grantId: c1.grant.id, authorityEpoch: 1 })?.alreadyRevoked, true);
  assert.deepEqual(
    store.verifyActiveGrantVersion({ expectedRef: { grantId: c1.grant.id, grantVersion: 1 }, expectedSpaceId: "sp_personal" }),
    { ok: false, reason: "grant_revoked" },
  );
  assert.equal(store.verifyActiveGrantVersion({ expectedRef: { grantId: cB.grant.id, grantVersion: 1 }, expectedSpaceId: "sp_personal" }).ok, true);
  assert.equal(store.createGrant(makeCreateInput({ sourceFiberId: "fib_a1", term: { kind: "until_revoked" } })).grant.status, "revoked");

  const regrantA = store.createGrant(
    makeCreateInput({ sourceFiberId: "fib_a_regrant", term: { kind: "finite", expiresAtMs: now + 10_000 } }),
  );
  assert.equal(regrantA.created, true);
  assert.equal(regrantA.grant.grantVersion, 1);

  // 5. Finite expiry at exact boundary (`now === expiresAtMs`): read-only hides it, live check rejects, re-grant transitions old row to `expired`.
  assert.equal(regrantA.grant.term.kind, "finite");
  now = regrantA.grant.term.expiresAtMs;
  assert.equal(store.findActiveGrant({ spaceId: "sp_personal", canonicalMountRoot: DIR_A }), undefined);
  assert.deepEqual(
    store.verifyActiveGrantVersion({ expectedRef: { grantId: regrantA.grant.id, grantVersion: 1 }, expectedSpaceId: "sp_personal" }),
    { ok: false, reason: "grant_expired" },
  );
  for (const badInput of [
    makeCreateInput({ sourceFiberId: "fib_past", term: { kind: "finite", expiresAtMs: now } }),
    makeCreateInput({ sourceFiberId: "fib_undef", term: undefined as unknown as CreateWorkspaceGrantInput["term"] }),
    makeCreateInput({ sourceFiberId: "fib_zero", term: { kind: "finite", expiresAtMs: 0 } }),
    makeCreateInput({ sourceFiberId: "fib_max", term: { kind: "finite", expiresAtMs: Number.MAX_SAFE_INTEGER } }),
    makeCreateInput({ sourceFiberId: "fib_anon", ownerActorId: "human:anonymous" }),
    makeCreateInput({ sourceFiberId: "fib_path", canonicalMountRoot: `${DIR_A}/../escape` }),
  ]) {
    assert.throws(() => store.createGrant(badInput), WorkspaceGrantValidationError);
  }

  const regrantAfterExpiry = store.createGrant(
    makeCreateInput({ sourceFiberId: "fib_a_after_expiry", term: { kind: "until_revoked" } }),
  );
  assert.equal(regrantAfterExpiry.created, true);
  assert.deepEqual(regrantAfterExpiry.grant.term, { kind: "until_revoked" });
  assert.equal(store.getGrant(regrantA.grant.id)?.status, "expired");
  assert.equal(store.getGrant(regrantA.grant.id)?.grantVersion, 2);
});

test("A3-S2 same-transaction revoke rolls back atomically on hook failure, handles unmount batches, and compartment Forget purges all rows", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a3-shred-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = 1_700_000_000_000;
  let purgedResult = { deletedGrants: 0, deletedGrantIds: [] as string[] };

  const memoryStore = new MemoryProjectionStore({
    dbPath: path.join(dir, "cognition.sqlite"),
    nowMs: () => now,
    onPurgeCompartmentInTx: (cmpId, db) => {
      purgedResult = purgeCompartmentWorkspaceGrantsInTx(db, cmpId);
    },
  });
  t.after(() => memoryStore.close());

  const db = memoryStore.getDatabase();
  const trustCells = new TrustCellStore({ db, nowMs: () => now });
  const grants = new WorkspaceGrantStore({ db, nowMs: () => now, enableSchemaInit: true });

  const cellSub = trustCells.recordHumanConfirm({
    spaceId: "sp_personal",
    compartmentId: "cmp_personal",
    actorScope: WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
    actionClass: WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
    targetScope: `${DIR_A}/sub`,
    effectClass: "reversible",
    authorityEpoch: 1,
    mandateFingerprint: MANDATE_FP,
    metrics: { bytesChanged: 10, filesCount: 1, costUsd: 0, opsInWindow: 1 },
  });
  const gA = grants.createGrant(makeCreateInput({ sourceFiberId: "fib_tx_a", canonicalMountRoot: DIR_A })).grant;
  const gB = grants.createGrant(makeCreateInput({ sourceFiberId: "fib_tx_b", canonicalMountRoot: DIR_B })).grant;
  const gOtherCmp = grants.createGrant(
    makeCreateInput({ spaceId: "sp_other", compartmentId: "cmp_other", sourceFiberId: "fib_tx_other", canonicalMountRoot: DIR_A }),
  ).grant;

  // Fault inside same-tx hook rolls back BOTH workspace_grants and capability_cells.
  assert.throws(
    () =>
      grants.revokeGrant({
        spaceId: "sp_personal",
        grantId: gA.id,
        authorityEpoch: 1,
        onRevokeInTx: ({ db: txDb }) => {
          txDb.prepare(`UPDATE capability_cells SET state = 'revoked' WHERE id = ?`).run(cellSub.id);
          throw new Error("SimulatedHookFailure");
        },
      }),
    /SimulatedHookFailure/,
  );
  assert.equal(grants.getGrant(gA.id)?.status, "active");
  assert.equal(trustCells.getCell(cellSub.id)?.state, "learning");

  // Unmount batch revocation revokes DIR_A + legacy subdir TrustCell in one tx, keeping DIR_B untouched.
  const unmountRes = grants.revokeActiveGrantsByMountRoots({
    spaceId: "sp_personal",
    canonicalMountRoots: [DIR_A],
    authorityEpoch: 1,
    reason: "mount_removed",
    onRevokeInTx: ({ db: txDb, grant }) => {
      const rows = txDb
        .prepare(`SELECT id, target_scope FROM capability_cells WHERE space_id = ? AND state != 'revoked'`)
        .all(grant.spaceId) as Array<{ id: string; target_scope: string }>;
      const matched = rows.filter(
        (r) => r.target_scope === grant.canonicalMountRoot || r.target_scope.startsWith(`${grant.canonicalMountRoot}/`),
      );
      for (const m of matched) {
        txDb.prepare(`UPDATE capability_cells SET state = 'revoked', revoked_reason = 'mount_removed' WHERE id = ?`).run(m.id);
      }
      return matched.map((m) => m.id);
    },
  });
  assert.equal(unmountRes.revokedGrants.length, 1);
  assert.deepEqual(unmountRes.revokedTrustCellIds, [cellSub.id]);
  assert.equal(unmountRes.events[0]?.type, "workspace_grant.revoked");
  assert.equal(trustCells.getCell(cellSub.id)?.state, "revoked");
  assert.equal(grants.getGrant(gB.id)?.status, "active");

  // Compartment Forget removes BOTH revoked (gA) and active (gB) grants in cmp_personal, preserving cmp_other.
  memoryStore.purgeCompartmentProjection("cmp_personal");
  assert.equal(purgedResult.deletedGrants, 2);
  assert.deepEqual(new Set(purgedResult.deletedGrantIds), new Set([gA.id, gB.id]));
  assert.deepEqual(grants.listGrants("sp_personal"), []);
  assert.equal(grants.getGrant(gOtherCmp.id)?.status, "active");
});

test("A3-S2 pure evaluator: WorkspaceGrantTerm resolution, short-lived Cap ceiling, and fail-closed rule matrix", () => {
  const now = 1_700_000_010_000;

  // 1. Term resolution: explicit finite precedence; missing/0/sentinel fail closed; until_revoked requires explicit discriminant.
  assert.deepEqual(
    resolveWorkspaceGrantTerm({ requestedTerm: { kind: "until_revoked" }, nowMs: now }),
    { ok: true, term: { kind: "until_revoked" } },
  );
  assert.deepEqual(
    resolveWorkspaceGrantTerm({ requestedTerm: { kind: "finite", durationMs: 30_000 }, nowMs: now }),
    { ok: true, term: { kind: "finite", expiresAtMs: now + 30_000 } },
  );
  assert.deepEqual(
    resolveWorkspaceGrantTerm({ requestedTerm: { kind: "until_revoked" }, explicitFiniteExpiresAtMs: now + 15_000, nowMs: now }),
    { ok: true, term: { kind: "finite", expiresAtMs: now + 15_000 } },
  );
  for (const bad of [
    { requestedTerm: undefined, nowMs: now },
    { requestedTerm: null, nowMs: now },
    { requestedTerm: {}, nowMs: now },
    { requestedTerm: { kind: "finite", durationMs: 0 }, nowMs: now },
    { requestedTerm: { kind: "finite", durationMs: Number.MAX_SAFE_INTEGER }, nowMs: now },
    { requestedTerm: { kind: "until_revoked" }, explicitFiniteExpiresAtMs: 0, nowMs: now },
    { requestedTerm: { kind: "until_revoked" }, explicitFiniteExpiresAtMs: WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS + 1, nowMs: now },
  ]) {
    assert.equal(resolveWorkspaceGrantTerm(bad).ok, false, `Expected fail-closed for ${JSON.stringify(bad)}`);
  }

  // 2. Active until_revoked & finite grants pass; short-lived Cap ceiling holds; proposal digest binds term.
  const baseGrant = WorkspaceGrantSchema.parse({
    id: "wgr_eval_1",
    spaceId: "sp_personal",
    compartmentId: "cmp_personal",
    ownerActorId: "human:writer",
    actorScope: WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
    actionClass: WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
    effectClass: WORKSPACE_GRANT_EFFECT_CLASS,
    canonicalMountRoot: DIR_A,
    status: "active",
    term: { kind: "until_revoked" },
    grantVersion: 1,
    authorityEpoch: 1,
    mandateFingerprint: MANDATE_FP,
    sourceFiberId: "fib_eval_1",
    sourceBatchId: null,
    proposalDigestSha256: null,
    grantedAtMs: now - 5_000,
    revokedAtMs: null,
    revokedReason: null,
    createdAtMs: now - 5_000,
    updatedAtMs: now - 5_000,
  });
  const finiteGrant: WorkspaceGrant = {
    ...baseGrant,
    id: "wgr_eval_finite",
    term: { kind: "finite", expiresAtMs: now + 12_000 },
  };

  const resUntil = evaluateWorkspaceGrant(makeEvalInput(baseGrant, { nowMs: now }));
  assert.equal(resUntil.decision, "AUTO_EXECUTE");
  assert.equal(resUntil.reason, "active_grant_until_revoked");
  assert.deepEqual(resUntil.term, { kind: "until_revoked" });
  assert.equal(resUntil.remainingMs, null);

  const resFinite = evaluateWorkspaceGrant(makeEvalInput(finiteGrant, { nowMs: now }));
  assert.equal(resFinite.decision, "AUTO_EXECUTE");
  assert.equal(resFinite.reason, "active_grant_within_term");
  assert.equal(resFinite.remainingMs, 12_000);

  // Short-lived Cap ceiling: until_revoked stays <= 10 min (never permanent); finite attenuates below 30s.
  assert.deepEqual(
    computeShortLivedBatchCapTtlMs({ grant: baseGrant, nowMs: now, baseCapRemainingMs: 24 * 3_600_000 }),
    {
      ok: true,
      ttlMs: WORKSPACE_GRANT_MAX_SHORT_LIVED_CAP_TTL_MS,
      strictMaxTtlMs: WORKSPACE_GRANT_MAX_SHORT_LIVED_CAP_TTL_MS,
      maxExpiresAtMs: null,
      durationKind: "until_revoked",
    },
  );
  assert.deepEqual(
    computeShortLivedBatchCapTtlMs({ grant: finiteGrant, nowMs: now, baseCapRemainingMs: WORKSPACE_GRANT_MAX_SHORT_LIVED_CAP_TTL_MS }),
    { ok: true, ttlMs: 12_000, strictMaxTtlMs: 12_000, maxExpiresAtMs: now + 12_000, durationKind: "finite" },
  );
  assert.deepEqual(
    computeShortLivedBatchCapTtlMs({ grant: finiteGrant, nowMs: now + 12_000, baseCapRemainingMs: 60_000 }),
    { ok: false, reason: "grant_expired" },
  );

  // Proposal digest binds term kind & finite expiresAtMs.
  const digestUntil = computeWorkspaceGrantProposalDigest({
    spaceId: "sp_personal",
    ownerActorId: "human:writer",
    actorScope: WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
    actionClass: WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
    effectClass: WORKSPACE_GRANT_EFFECT_CLASS,
    canonicalMountRoot: DIR_A,
    term: { kind: "until_revoked" },
    authorityEpoch: 1,
    mandateFingerprint: MANDATE_FP,
  });
  const digestFinite = computeWorkspaceGrantProposalDigest({
    spaceId: "sp_personal",
    ownerActorId: "human:writer",
    actorScope: WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
    actionClass: WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
    effectClass: WORKSPACE_GRANT_EFFECT_CLASS,
    canonicalMountRoot: DIR_A,
    term: { kind: "finite", expiresAtMs: now + 12_000 },
    authorityEpoch: 1,
    mandateFingerprint: MANDATE_FP,
  });
  assert.notEqual(digestUntil, digestFinite);

  // 3. Fail-closed matrix: production legacy mode, space/actor/batch/limit boundaries, revoked/expired/malformed grants.
  const deniedCases: Array<{ label: string; input: EvaluateWorkspaceGrantInput; expectedReason: string }> = [
    { label: "legacy mode", input: makeEvalInput(baseGrant, { authorizationMode: "legacy_trust_cell" }), expectedReason: "authorization_mode_disabled" },
    { label: "shared space", input: makeEvalInput(baseGrant, { spaceKind: "shared" }), expectedReason: "space_not_personal" },
    { label: "archived space", input: makeEvalInput(baseGrant, { spaceLifecycleState: "archived", spaceArchivedAtMs: now }), expectedReason: "space_not_active" },
    { label: "scoped human", input: makeEvalInput(baseGrant, { isUnrestrictedHuman: false }), expectedReason: "caller_not_unrestricted_human" },
    { label: "anonymous caller", input: makeEvalInput(baseGrant, { callerActorId: "human:anonymous", batchActorId: "human:anonymous" }), expectedReason: "caller_identity_invalid" },
    { label: "bot actor", input: makeEvalInput(baseGrant, { botId: "bot_1", actorScope: "bot:bot_1" }), expectedReason: "actor_not_main_agent" },
    { label: "irreversible effect", input: makeEvalInput(baseGrant, { effectClass: "irreversible" }), expectedReason: "ineligible_effect_class" },
    { label: "budget exhausted", input: makeEvalInput(baseGrant, { budgetExhausted: true }), expectedReason: "budget_exhausted" },
    { label: "forceAsk", input: makeEvalInput(baseGrant, { forceAsk: true }), expectedReason: "force_ask" },
    { label: "mixed files+notes", input: makeEvalInput(baseGrant, { notesCount: 1 }), expectedReason: "mixed_or_note_batch" },
    { label: "over maxTargets", input: makeEvalInput(baseGrant, { filesCount: 11 }), expectedReason: "targets_limit_exceeded" },
    { label: "oversize", input: makeEvalInput(baseGrant, { hasOversize: true }), expectedReason: "oversize_batch" },
    { label: "multi-directory", input: makeEvalInput(baseGrant, { mountRootCount: 2 }), expectedReason: "not_single_canonical_directory" },
    { label: "non-canonical trailing slash", input: makeEvalInput(baseGrant, { canonicalMountRoot: `${DIR_A}/` }), expectedReason: "not_single_canonical_directory" },
    { label: "missing grant", input: makeEvalInput(null), expectedReason: "no_active_grant" },
    { label: "revoked grant", input: makeEvalInput({ ...baseGrant, status: "revoked", revokedAtMs: now, revokedReason: "user_revoked" }), expectedReason: "grant_revoked" },
    { label: "expired finite grant", input: makeEvalInput(finiteGrant, { nowMs: now + 12_000 }), expectedReason: "grant_expired" },
    { label: "different directory", input: makeEvalInput(baseGrant, { canonicalMountRoot: DIR_B }), expectedReason: "grant_directory_mismatch" },
    { label: "epoch advanced", input: makeEvalInput(baseGrant, { currentAuthorityEpoch: 2 }), expectedReason: "authority_epoch_changed" },
    { label: "mandate flipped", input: makeEvalInput(baseGrant, { currentMandateFingerprint: ALT_MANDATE_FP }), expectedReason: "mandate_fingerprint_changed" },
    { label: "missing term", input: makeEvalInput({ ...baseGrant, term: undefined as unknown as WorkspaceGrant["term"] }), expectedReason: "invalid_grant_term" },
    { label: "finite zero expiry", input: makeEvalInput({ ...baseGrant, term: { kind: "finite", expiresAtMs: 0 } }), expectedReason: "invalid_grant_term" },
    { label: "finite sentinel MAX_SAFE_INTEGER", input: makeEvalInput({ ...baseGrant, term: { kind: "finite", expiresAtMs: Number.MAX_SAFE_INTEGER } }), expectedReason: "invalid_grant_term" },
    { label: "contradictory until_revoked extra field", input: makeEvalInput({ ...baseGrant, term: { kind: "until_revoked", expiresAtMs: now + 60_000 } as unknown as WorkspaceGrant["term"] }), expectedReason: "invalid_grant_term" },
  ];

  for (const tc of deniedCases) {
    const res = evaluateWorkspaceGrant(tc.input);
    assert.equal(res.decision, "ASK", `Case '${tc.label}' must return ASK, got ${JSON.stringify(res)}`);
    assert.equal(res.reason, tc.expectedReason, `Case '${tc.label}' reason mismatch`);
  }
});
