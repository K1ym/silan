import crypto from "node:crypto";
import type { Hono } from "hono";
import { z } from "zod";
import {
  IdSchema,
  RotateSecretInputSchema,
  ScrubAccidentInputSchema,
  StoreSecretInputSchema,
} from "../../../../packages/contracts/src/index.ts";
import { IncompletePurgeError } from "../../../../packages/memory/src/index.ts";
import { resumeAfterIsolatedHoldRelease } from "../runtime/isolated-cascade.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { recordEffectCancelTrustOverturn } from "../services/trust-cells.ts";
import { buildCompartmentShredded410Body, buildCompartmentShreddedEventDraft } from "../stores/cursor-monotonic.ts";
import {
  inspectRing0CompartmentRecords,
  inspectRing0Hold,
  inspectRing0RecordCompartment,
} from "../stores/ring0-inspect.ts";
import { resumePendingShredsAfterHoldRelease } from "../services/shred-bot-records.ts";
import {
  canAccessCompartment,
  deriveActorId,
  isBusyPurgeError,
  isIsolatedCompartmentId,
  isReservedCompartmentId,
  isUnrestrictedHuman,
  parseJsonBody,
  PrincipalRateLimiter,
  resolveAuthorizedSpaceId,
} from "./helpers.ts";
import { getScannerForAuth } from "../runtime/tools.ts";
import { getSharedSpaceStrictCompartment, markSharedSpaceResponse } from "../security/shared-space-policy.ts";
import {
  DAEMON_PORT_ID,
  HUMAN_PORT_ID,
  type AuthSecurityDeps,
  type CognitionRuntimeDeps,
  type DaemonVariables,
  type RouteMemoryWikiDeps,
  type RouteStorageCoreDeps,
  type SpaceConversationDeps,
} from "../types.ts";

type SecurityRouteDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Pick<
    AuthSecurityDeps,
    "kekManager" | "vault" | "scanner" | "getScannerForSpace" | "syncRedactor" | "scrubPostSendSecret"
  > &
  Pick<SpaceConversationDeps, "shredCompartment" | "purgeTombstonedSharedRecord"> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Pick<CognitionRuntimeDeps, "trustCellStore" | "pendingTrustEffectMeta" | "activeIsolatedRunAborts">;

const ScanInputSchema = z
  .object({
    text: z.string().max(500_000),
    spaceId: IdSchema.nullable().optional(),
  })
  .strict();

const RecordAppendInputSchema = z
  .object({
    id: IdSchema.optional(),
    plaintext: z.string().min(1).max(200_000),
    sensitive: z.boolean().default(true),
    indexInFts: z.boolean().default(false),
  })
  .strict();

const RevokeSecretQuerySchema = z
  .object({
    callerSpaceId: IdSchema.nullable().default(null),
  })
  .strict();

const PlaceHoldBodySchema = z
  .object({
    holdId: IdSchema.optional(),
    recordId: IdSchema,
    holder: z.string().trim().min(1).max(128),
  })
  .strict();

export function registerSecurityRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: SecurityRouteDeps,
): void {
  const scanLimiter = new PrincipalRateLimiter({ maxPerWindow: 30, windowMs: 60_000, nowMs: deps.nowMs });
  // --- Secrets (strictly zero-plaintext API + server-enforced sovereign/space isolation) ---
  app.get("/api/secrets", (c) => {
    const auth = c.get("auth");
    const rawSpaceId = c.req.query("spaceId");
    const requestedSpace = rawSpaceId === undefined ? undefined : rawSpaceId.length > 0 ? rawSpaceId : null;
    const scope = resolveAuthorizedSpaceId(auth, requestedSpace);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);

    const includeGlobal = c.req.query("includeGlobal") === "true";
    const includeRevoked = c.req.query("includeRevoked") === "true";
    const secrets = deps.vault.listMetadata({ spaceId: scope.spaceId, includeGlobal, includeRevoked });
    return c.json({ secrets });
  });

  app.post("/api/secrets", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: credential storage requires human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, StoreSecretInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const scope = resolveAuthorizedSpaceId(auth, parsed.data.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (parsed.data.spaceId && !deps.store.getSpace(parsed.data.spaceId)) {
      return c.json({ error: "SpaceNotFound" }, 404);
    }
    try {
      const metadata = deps.vault.storeSecret(parsed.data);
      deps.syncRedactor();
      deps.store.emitEvent({
        type: "secret.stored",
        spaceId: metadata.spaceId,
        entityId: metadata.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { name: metadata.name, kind: metadata.kind, version: metadata.version },
      });
      return c.json({ secret: metadata }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("duplicate")) return c.json({ error: "DuplicateSecretName" }, 409);
      return c.json({ error: "StoreSecretFailed" }, 400);
    }
  });

  app.post("/api/secrets/:id/rotate", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: credential rotation requires human authority" }, 403);
    }
    const secretId = c.req.param("id");
    if (!IdSchema.safeParse(secretId).success) {
      return c.json({ error: "InvalidSecretId" }, 400);
    }
    const parsed = await parseJsonBody(c.req.raw, RotateSecretInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const scope = resolveAuthorizedSpaceId(auth, parsed.data.callerSpaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    try {
      const metadata = deps.vault.rotateSecret(secretId, {
        ...parsed.data,
        callerSpaceId: scope.spaceId,
      });
      deps.syncRedactor();
      deps.store.emitEvent({
        type: "secret.rotated",
        spaceId: metadata.spaceId,
        entityId: metadata.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { name: metadata.name, version: metadata.version },
      });
      return c.json({ secret: metadata });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("CrossSpace")) return c.json({ error: "CrossSpaceCredentialAccessDenied" }, 403);
      if (msg.includes("NotFound")) return c.json({ error: "CredentialNotFound" }, 404);
      if (msg.includes("Revoked")) return c.json({ error: "CredentialRevoked" }, 409);
      return c.json({ error: "RotateSecretFailed" }, 400);
    }
  });

  app.delete("/api/secrets/:id", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: credential revocation requires human authority" }, 403);
    }
    const secretId = c.req.param("id");
    if (!IdSchema.safeParse(secretId).success) {
      return c.json({ error: "InvalidSecretId" }, 400);
    }
    const rawSpace = c.req.query("callerSpaceId");
    const parsed = RevokeSecretQuerySchema.safeParse({
      callerSpaceId: rawSpace && rawSpace.length > 0 ? rawSpace : null,
    });
    if (!parsed.success) return c.json({ error: "InvalidCallerSpaceId" }, 400);
    const scope = resolveAuthorizedSpaceId(auth, parsed.data.callerSpaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    try {
      const metadata = deps.vault.revokeSecret(secretId, scope.spaceId);
      deps.syncRedactor();
      deps.store.emitEvent({
        type: "secret.revoked",
        spaceId: metadata.spaceId,
        entityId: metadata.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { name: metadata.name, version: metadata.version },
      });
      return c.json({ secret: metadata });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("CrossSpace")) return c.json({ error: "CrossSpaceCredentialAccessDenied" }, 403);
      if (msg.includes("NotFound")) return c.json({ error: "CredentialNotFound" }, 404);
      return c.json({ error: "RevokeSecretFailed" }, 400);
    }
  });

  app.post("/api/secrets/scan", async (c) => {
    const auth = c.get("auth");
    const rateKey = `${auth.principal ?? "anon"}:${auth.spaceId ?? "*"}`;
    if (!scanLimiter.allow(rateKey)) {
      return c.json({ error: "RateLimitExceeded: too many secret scan requests" }, 429);
    }
    const parsed = await parseJsonBody(c.req.raw, ScanInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const scope = resolveAuthorizedSpaceId(auth, parsed.data.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    markSharedSpaceResponse(c, deps, scope.spaceId);
    // Non-human / space-scoped / Shared Space callers never match personal/global vault values.
    const scannerToUse =
      scope.spaceId && getSharedSpaceStrictCompartment(deps, scope.spaceId) !== null
        ? deps.getScannerForSpace(scope.spaceId)
        : getScannerForAuth(deps, auth);
    const result = scannerToUse.scan(parsed.data.text);
    if (!result.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId: scope.spaceId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { findingCount: result.findings.length, kinds: result.findings.map((f) => f.kind) },
      });
    }
    return c.json(result);
  });

  app.post("/api/secrets/scrub-accident", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: post-send secret scrub requires human authority" }, 403);
    }
    const rateKey = `scrub:${auth.principal ?? "anon"}:${auth.spaceId ?? "*"}`;
    if (!scanLimiter.allow(rateKey)) {
      return c.json({ error: "RateLimitExceeded: too many secret scrub requests" }, 429);
    }
    const parsed = await parseJsonBody(c.req.raw, ScrubAccidentInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const scope = resolveAuthorizedSpaceId(auth, parsed.data.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(parsed.data.spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    markSharedSpaceResponse(c, deps, space.id);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    try {
      if (!deps.scrubPostSendSecret) return c.json({ error: "ScrubAccidentUnavailable" }, 500);
      const result = deps.scrubPostSendSecret({
        space,
        auth,
        literalText: parsed.data.literalText,
        detectedKinds: parsed.data.detectedKinds,
        includeMountedBotPrivateHistory: parsed.data.includeMountedBotPrivateHistory,
        includeLegacyBotSessions: parsed.data.includeLegacyBotSessions,
      });
      deps.store.emitEvent({
        type: "secret.accident_scrubbed",
        spaceId: space.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          fingerprintSha256: result.fingerprintSha256,
          scrubbedCountByStore: result.scrubbedCountByStore,
          detectedKinds: result.detectedKinds,
        },
      });
      return c.json(result);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("InvalidScrubLiteral")) {
        return c.json({ error: err.message }, 400);
      }
      if (isBusyPurgeError(err)) {
        return c.json({ error: err instanceof Error ? err.message : "IncompletePurgeError" }, 503);
      }
      return c.json({ error: "ScrubAccidentFailed" }, 500);
    }
  });

  // --- Ring-0 Effects (query / authorize / cancel) ---
  app.get("/api/effects/:effectId", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: effect inspection requires unrestricted human authority" }, 403);
    }
    const effect = deps.kernel.getEffect(c.req.param("effectId"));
    if (!effect) return c.json({ error: "EffectNotFound" }, 404);
    return c.json({ effect });
  });

  app.post("/api/effects/:effectId/authorize", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: effect authorization requires unrestricted human authority" }, 403);
    }
    const effectId = c.req.param("effectId");
    try {
      deps.kernel.authorizeEffect(effectId, HUMAN_PORT_ID);
      const effect = deps.kernel.getEffect(effectId);
      deps.store.emitEvent({
        type: "effect.authorized",
        entityId: effectId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { state: effect?.state ?? "Authorized", actorId: deriveActorId(c.get("auth")) },
      });
      return c.json({ effect });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("NotFound")) return c.json({ error: "EffectNotFound" }, 404);
      return c.json({ error: "EffectAuthorizeConflict" }, 409);
    }
  });

  app.post("/api/effects/:effectId/cancel", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: effect cancellation requires unrestricted human authority" }, 403);
    }
    const effectId = c.req.param("effectId");
    try {
      recordEffectCancelTrustOverturn(deps, effectId);
      const res = deps.kernel.cancelEffect(effectId);
      deps.store.emitEvent({
        type: "effect.cancelled",
        entityId: effectId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { released: res.released, state: res.state, actorId: deriveActorId(c.get("auth")) },
      });
      return c.json(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("NotFound")) return c.json({ error: "EffectNotFound" }, 404);
      return c.json({ error: "EffectCancelFailed" }, 400);
    }
  });

  // --- Compartment encrypted records & hold-safe Ring-0 crypto-shredding ---
  app.post("/api/compartments/:compartmentId/records", async (c) => {
    const compartmentId = c.req.param("compartmentId");
    if (isReservedCompartmentId(compartmentId)) {
      return c.json({ error: "ReservedCompartmentId: system compartments cannot be written via user API" }, 403);
    }
    if (!canAccessCompartment(c.get("auth"), deps.store, compartmentId)) {
      return c.json({ error: "CrossSpaceAccessDenied: principal cannot write to this compartment" }, 403);
    }
    const parsedId = IdSchema.safeParse(compartmentId);
    if (!parsedId.success) return c.json({ error: "InvalidCompartmentId" }, 400);
    const parsed = await parseJsonBody(c.req.raw, RecordAppendInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (parsed.data.id && deps.kernel.getHoldShredState(parsed.data.id) === "Shredded") {
      return c.json({ error: "RecordTombstoned" }, 409);
    }
    if (
      deps.memoryStore.isCompartmentShredded(compartmentId) ||
      deps.store.isCompartmentShredded(compartmentId) ||
      deps.store.getPendingShredCompartment(compartmentId) !== null
    ) {
      return c.json(
        buildCompartmentShredded410Body({
          error: "CompartmentShredded",
          compartmentId,
          shreddedSpaceId: deps.store.getSpaceByCompartment(compartmentId)?.id ?? null,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      );
    }

    try {
      const auth = c.get("auth");
      deps.kekManager.ensureCompartmentKek(deps.kernel, compartmentId);
      const id = parsed.data.id ?? `rec_${crypto.randomUUID()}`;
      const appended = deps.kernel.appendRecord({
        id,
        compartment: compartmentId,
        worldScope: "real",
        modality: "Is",
        provenance: auth.isHuman ? "stated" : "claimed",
        portId: DAEMON_PORT_ID,
        plaintext: parsed.data.plaintext,
        sensitive: parsed.data.sensitive,
        indexInFts: parsed.data.indexInFts,
      });
      deps.store.trackCompartmentRecord(compartmentId, id);
      return c.json({ record: appended }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("TombstoneDominated")) return c.json({ error: "RecordTombstoned" }, 409);
      if (msg.includes("UNIQUE")) return c.json({ error: "RecordAlreadyExists" }, 409);
      if (msg.includes("ClockRollbackTrap")) return c.json({ error: "ClockRollbackTrap" }, 503);
      return c.json({ error: "AppendRecordFailed" }, 400);
    }
  });

  app.get("/api/compartments/:compartmentId/records/:recordId", (c) => {
    const compartmentId = c.req.param("compartmentId");
    if (isReservedCompartmentId(compartmentId)) {
      return c.json(
        { error: "ReservedCompartmentId: system and isolated compartments cannot be read via generic compartment API" },
        403,
      );
    }
    if (!canAccessCompartment(c.get("auth"), deps.store, compartmentId)) {
      return c.json({ error: "CrossSpaceAccessDenied: principal cannot read this compartment" }, 403);
    }
    const recordId = c.req.param("recordId");
    if (!IdSchema.safeParse(recordId).success) {
      return c.json({ error: "InvalidRecordId" }, 400);
    }
    const ownerCompartment = inspectRing0RecordCompartment(deps.kernel.dbPath, recordId);
    if (ownerCompartment !== compartmentId) {
      return c.json({ error: "RecordNotFound" }, 404);
    }
    try {
      const plaintext = deps.kernel.readPlaintext(recordId, compartmentId);
      return c.json({ recordId, compartmentId, plaintext });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("Shredded")) return c.json({ error: "RecordShredded" }, 410);
      if (msg.includes("HoldRestricted")) return c.json({ error: "HoldRestricted" }, 403);
      if (msg.includes("NotFound")) return c.json({ error: "RecordNotFound" }, 404);
      if (msg.includes("LeaseExpired") || msg.includes("KekUnavailable")) return c.json({ error: "KeyUnavailable" }, 503);
      return c.json({ error: "ReadRecordFailed" }, 400);
    }
  });

  app.post("/api/compartments/:compartmentId/shred", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: compartment shred requires human authority" }, 403);
    }
    const compartmentId = c.req.param("compartmentId");
    if (isReservedCompartmentId(compartmentId)) {
      return c.json({ error: "ReservedCompartmentId: system compartments cannot be shredded via user API" }, 403);
    }
    if (!canAccessCompartment(auth, deps.store, compartmentId)) {
      return c.json({ error: "CrossSpaceAccessDenied: principal cannot shred another space's compartment" }, 403);
    }
    const parsedId = IdSchema.safeParse(compartmentId);
    if (!parsedId.success) return c.json({ error: "InvalidCompartmentId" }, 400);

    const owningSpace = deps.store.getSpaceByCompartment(compartmentId);
    const owningBot = owningSpace ? undefined : deps.store.bots.getBotByCompartment(compartmentId);
    try {
      if (!deps.shredCompartment) return c.json({ error: "CompartmentShredUnavailable" }, 500);
      const outcome = deps.shredCompartment(compartmentId);
      if (outcome.status !== "ShredPending") {
        const authorityEpoch = deps.kernel.getAuthorityEpoch();
        deps.store.emitEvent({
          ...buildCompartmentShreddedEventDraft({
            compartmentId,
            shreddedSpaceId: owningSpace?.id ?? null,
            ...(owningBot ? { shreddedBotId: owningBot.id } : {}),
            shreddedAtMs: deps.nowMs(),
            authorityEpoch,
          }),
          authorityEpoch,
        });
      }
      return c.json({ compartmentId, ...outcome });
    } catch (err) {
      if (isBusyPurgeError(err)) {
        return c.json({ error: err instanceof Error ? err.message : "IncompletePurgeError" }, 503);
      }
      return c.json({ error: err instanceof Error ? err.message : "CompartmentShredFailed" }, 500);
    }
  });

  // --- Legal Hold & Pending-Shred Completion Routes (R3-NB-3) ---
  app.get("/api/compartments/pending-shred", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: inspecting pending shreds requires human authority" }, 403);
    }
    const all = deps.store.listPendingShredCompartments();
    const visible = isUnrestrictedHuman(auth)
      ? all
      : all.filter((p) => canAccessCompartment(auth, deps.store, p.compartmentId));
    return c.json({ pendingShredCompartments: visible });
  });

  app.post("/api/holds", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: placing legal holds requires human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, PlaceHoldBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const ownerCompartment = inspectRing0RecordCompartment(deps.kernel.dbPath, parsed.data.recordId);
    if (!ownerCompartment) return c.json({ error: "RecordNotFound" }, 404);
    if (!canAccessCompartment(auth, deps.store, ownerCompartment)) {
      return c.json({ error: "CrossSpaceAccessDenied: principal cannot hold records in this compartment" }, 403);
    }
    const holdId = parsed.data.holdId ?? `hold_${crypto.randomUUID().slice(0, 12)}`;
    try {
      const state = deps.kernel.placeHold(holdId, parsed.data.recordId, parsed.data.holder);
      deps.store.emitEvent({
        type: "hold.placed",
        spaceId: deps.store.getSpaceByCompartment(ownerCompartment)?.id ?? null,
        entityId: holdId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { recordId: parsed.data.recordId, compartmentId: ownerCompartment, state },
      });
      return c.json({ holdId, recordId: parsed.data.recordId, compartmentId: ownerCompartment, state }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "PlaceHoldFailed";
      if (msg.includes("HoldTooLate")) return c.json({ error: msg }, 409);
      if (msg.includes("RecordNotFound")) return c.json({ error: msg }, 404);
      return c.json({ error: msg }, 400);
    }
  });

  app.post("/api/holds/:holdId/release", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: releasing legal holds requires human authority" }, 403);
    }
    const holdId = c.req.param("holdId");
    const holdInfo = inspectRing0Hold(deps.kernel.dbPath, holdId);
    if (!holdInfo) return c.json({ error: "HoldNotFound" }, 404);
    if (!canAccessCompartment(auth, deps.store, holdInfo.compartment)) {
      return c.json({ error: "CrossSpaceAccessDenied: principal cannot release holds in this compartment" }, 403);
    }

    try {
      const state = deps.kernel.releaseHold(holdId);
      let autoShredCompleted = false;
      let shredOutcome: unknown = null;
      let parentShredOutcome: unknown = null;

      if (!deps.shredCompartment) return c.json({ error: "CompartmentShredUnavailable" }, 500);
      const runCompartmentShred = (targetCmpId: string) => {
        const owningSpaceId = deps.store.getSpaceByCompartment(targetCmpId)?.id ?? null;
        const out = deps.shredCompartment!(targetCmpId);
        if (out && out.status !== "ShredPending" && !out.pendingShredRecorded) {
          const tomb = buildCompartmentShreddedEventDraft({
            compartmentId: targetCmpId,
            shreddedSpaceId: owningSpaceId,
            shreddedAtMs: deps.nowMs(),
          });
          deps.store.emitEvent({ ...tomb, authorityEpoch: deps.kernel.getAuthorityEpoch() });
        }
        return out;
      };

      const isoResume = resumeAfterIsolatedHoldRelease(
        {
          kernel: deps.kernel,
          kekManager: deps.kekManager,
          store: deps.store,
          activeIsolatedRunAborts: deps.activeIsolatedRunAborts,
          nowMs: deps.nowMs,
        },
        holdInfo.compartment,
        runCompartmentShred,
      );
      if (isoResume.handled) {
        autoShredCompleted = isoResume.autoShredCompleted;
        shredOutcome = isoResume.childOutcome;
        parentShredOutcome = isoResume.parentOutcome;
      } else {
        const resumed = resumePendingShredsAfterHoldRelease({
          kernelDbPath: deps.kernel.dbPath,
          store: deps.store,
          holdCompartmentId: holdInfo.compartment,
          holdRecordId: holdInfo.recordId,
          inspectCompartmentRecords: inspectRing0CompartmentRecords,
          runCompartmentShred,
        });
        autoShredCompleted = resumed.autoShredCompleted;
        shredOutcome = resumed.shredOutcome;
        if (!autoShredCompleted && state === "Shredded") {
          deps.purgeTombstonedSharedRecord?.(holdInfo.recordId, { vacuumKernel: true });
        }
      }

      const isolatedJustShredded =
        isIsolatedCompartmentId(holdInfo.compartment) &&
        (isoResume.childOutcome?.status === "Shredded" || deps.store.isCompartmentShredded(holdInfo.compartment));
      deps.store.emitEvent({
        type: "hold.released",
        spaceId: isolatedJustShredded ? null : (deps.store.getSpaceByCompartment(holdInfo.compartment)?.id ?? null),
        entityId: holdId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: isolatedJustShredded
          ? { state, autoShredCompleted, shredded: true }
          : { compartmentId: holdInfo.compartment, state, autoShredCompleted },
      });
      return c.json({
        holdId,
        recordId: holdInfo.recordId,
        compartmentId: holdInfo.compartment,
        state,
        autoShredCompleted,
        shredOutcome,
        ...(parentShredOutcome ? { parentShredOutcome } : {}),
      });
    } catch (err) {
      if (isBusyPurgeError(err)) {
        return c.json({ error: err instanceof Error ? err.message : "IncompletePurgeError" }, 503);
      }
      return c.json({ error: err instanceof Error ? err.message : "ReleaseHoldFailed" }, 400);
    }
  });
}
