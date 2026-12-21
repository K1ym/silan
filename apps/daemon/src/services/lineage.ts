import crypto from "node:crypto";
import type { MemoryProvenanceEdge, MemoryProvenanceLinkInput } from "../../../../packages/contracts/src/index.ts";
import type { DepKind } from "../../../../packages/kernel/src/index.ts";
import {
  CompartmentShreddedError,
  MemoryArchivedError,
  MemorySuppressedError,
  MemoryValidationError,
  type MemoryLayer,
  type MemoryScope,
  type ProjectedMemoryEntry,
  type UpsertMemoryEntryInput,
} from "../../../../packages/memory/src/index.ts";
import { isUnrestrictedHuman, resolveAuthorizedSpaceId } from "../routes/helpers.ts";
import {
  isBotCompartmentShredded,
  isCompartmentShreddedAnywhere,
  isSpaceCompartmentShredded,
} from "../runtime/basis.ts";
import { listSharedSpaceCompartmentIds } from "../security/shared-space-policy.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import type { AuthSecurityDeps, DaemonAuthContext, RouteMemoryWikiDeps, RouteStorageCoreDeps } from "../types.ts";

type LineageServiceDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Pick<AuthSecurityDeps, "kekManager"> &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "cognitionQueries">;
import {
  evaluateMemoryClosureForEntry,
  mintMemoryTruthRecord,
  validateProvenanceLinks,
  type ValidatedLink,
} from "./lineage-closure.ts";
import { searchMemoryWithLineageExpansion } from "./lineage-expansion.ts";

export { evaluateMemoryClosureForEntry, searchMemoryWithLineageExpansion };

export function findLatestVerifiedTruthRecordId(deps: LineageServiceDeps, lineageId: string): string | null {
  const truthRecordId = resolveCognitionQueries(deps).findLatestVerifiedTruthRecordId(lineageId);
  if (!truthRecordId) return null;
  return deps.kernel.getHoldShredState(truthRecordId) !== undefined ? truthRecordId : null;
}

function buildRevisionFromSource(
  source: ProjectedMemoryEntry,
  nextMemoryId: string,
  nextRecordedAtMs: number,
  truthRecordId: string,
): UpsertMemoryEntryInput {
  return {
    id: nextMemoryId,
    lineageId: source.lineageId,
    compartmentId: source.compartmentId,
    scope: source.scope,
    spaceId: source.spaceId ?? null,
    conversationId: source.conversationId ?? null,
    botId: source.botId ?? null,
    layer: source.layer,
    title: source.title,
    content: source.content,
    validFromMs: source.validFromMs,
    validToMs: source.validToMs,
    expiresAtMs: source.expiresAtMs,
    recordedAtMs: nextRecordedAtMs,
    provenance: source.provenance,
    worldScope: source.worldScope,
    evidenceQuote: source.evidenceQuote,
    sourceRef: source.sourceRef,
    confidence: source.confidence,
    pinned: source.pinned,
    decayScore: source.decayScore,
    tags: source.tags,
    truthRecordId,
    truthVerified: true,
  };
}

export function commitNextVerifiedRevision(
  deps: LineageServiceDeps,
  auth: DaemonAuthContext,
  source: ProjectedMemoryEntry,
  links: readonly ValidatedLink[],
  ring0Deps: Array<{ targetId: string; kind: DepKind; andGroup?: number }>,
): { entry: ProjectedMemoryEntry; truthRecordId: string; edges: MemoryProvenanceEdge[] } {
  const cogQueries = resolveCognitionQueries(deps);
  const nextMemoryId = `mem_${crypto.randomUUID()}`;
  const nextRecordedAtMs = Math.max(deps.nowMs(), source.recordedAtMs + 1);
  const truthRecordId = mintMemoryTruthRecord(deps, auth, {
    memoryId: nextMemoryId,
    lineageId: source.lineageId,
    compartmentId: source.compartmentId,
    scope: source.scope,
    spaceId: source.spaceId ?? null,
    worldScope: source.worldScope,
    provenance: source.provenance,
    title: source.title,
    content: source.content,
    evidenceQuote: source.evidenceQuote,
    validFromMs: source.validFromMs,
    validToMs: source.validToMs,
    recordedAtMs: nextRecordedAtMs,
    deps: ring0Deps,
  });

  const strictCmps = new Set(listSharedSpaceCompartmentIds(deps));
  const { entry, edges } = cogQueries.upsertRevisionWithEdgesInTx(
    buildRevisionFromSource(source, nextMemoryId, nextRecordedAtMs, truthRecordId),
    nextRecordedAtMs,
    strictCmps,
    links.map((l) => ({
      compartmentId: source.compartmentId,
      srcId: nextMemoryId,
      srcLineageId: source.lineageId,
      dstId: l.target.id,
      dstCompartmentId: l.target.compartmentId,
      relation: l.relation,
      andGroup: l.andGroup,
      truthRecordId,
      createdAtMs: nextRecordedAtMs,
    })),
  );
  return { entry, truthRecordId, edges };
}

export function upsertMemoryWithProvenance(
  deps: LineageServiceDeps,
  auth: DaemonAuthContext,
  body: {
    id?: string;
    lineageId?: string;
    scope: MemoryScope;
    conversationId?: string | null;
    botId?: string | null;
    layer: MemoryLayer;
    title: string;
    content: string;
    validFromMs?: number;
    validToMs?: number | null;
    expiresAtMs?: number | null;
    worldScope: ProjectedMemoryEntry["worldScope"];
    evidenceQuote: string;
    sourceRef?: string;
    pinned: boolean;
    decayScore: number;
    tags: string[];
    truthRecordId?: string;
    bindTruthRecord?: boolean;
    links?: MemoryProvenanceLinkInput[];
  },
  resolved: {
    compartmentId: string;
    effectiveSpaceId: string | null;
    provenance: ProjectedMemoryEntry["provenance"];
    confidence: number;
  },
): { ok: true; entry: ProjectedMemoryEntry; edges: MemoryProvenanceEdge[] } | { ok: false; status: 400 | 403 | 404 | 409 | 410; error: string } {
  if (body.truthRecordId) {
    return { ok: false, status: 400, error: "ValidationError: cannot pass untrusted truthRecordId alongside bindTruthRecord or links" };
  }

  const cogQueries = resolveCognitionQueries(deps);
  const now = deps.nowMs();
  const entryId = body.id ?? `mem_${crypto.randomUUID()}`;
  const lineageId = body.lineageId ?? entryId;

  if (cogQueries.memoryEntryExists(entryId)) {
    return { ok: false, status: 400, error: `DuplicateMemoryEntryId: '${entryId}' already exists` };
  }
  const prevHead = cogQueries.getLineageHeadEntry(lineageId);
  if (
    prevHead &&
    (prevHead.compartmentId !== resolved.compartmentId ||
      prevHead.scope !== body.scope ||
      (prevHead.spaceId ?? null) !== resolved.effectiveSpaceId ||
      (prevHead.conversationId ?? null) !== (body.conversationId ?? null) ||
      (prevHead.botId ?? null) !== (body.botId ?? null))
  ) {
    return { ok: false, status: 400, error: `LineageBoundaryViolation: lineage '${lineageId}' cannot change compartment or scope identity` };
  }
  if (prevHead && prevHead.lifecycleState === "archived") {
    return {
      ok: false,
      status: 409,
      error: `MemoryArchived: wake memory lineage '${lineageId}' before writing a new revision`,
    };
  }

  const suppression = cogQueries.findMatchingSuppression(
    {
      compartmentId: resolved.compartmentId,
      scope: body.scope,
      spaceId: resolved.effectiveSpaceId,
      conversationId: body.conversationId ?? null,
      botId: body.botId ?? null,
      provenance: resolved.provenance,
      title: body.title,
      content: body.content,
      evidenceQuote: body.evidenceQuote,
      tags: body.tags,
    },
    new Set(listSharedSpaceCompartmentIds(deps)),
  );
  if (suppression) return { ok: false, status: 409, error: "MemorySuppressed" };

  const linkRes = validateProvenanceLinks(
    deps,
    auth,
    { id: entryId, lineageId, spaceId: resolved.effectiveSpaceId, botId: body.botId ?? null, conversationId: body.conversationId ?? null, worldScope: body.worldScope },
    body.links ?? [],
    now,
  );
  if (!linkRes.ok) return linkRes;

  const ring0Deps = [...linkRes.ring0Deps];
  const prevVerifiedId = findLatestVerifiedTruthRecordId(deps, lineageId);
  if (prevVerifiedId) {
    ring0Deps.push({ targetId: prevVerifiedId, kind: "causal", andGroup: 0 });
  }

  const recordedAtMs = prevHead ? Math.max(now, prevHead.recordedAtMs + 1) : now;
  const validFromMs = body.validFromMs ?? recordedAtMs;
  const validToMs = body.validToMs ?? null;

  try {
    const truthRecordId = mintMemoryTruthRecord(deps, auth, {
      memoryId: entryId,
      lineageId,
      compartmentId: resolved.compartmentId,
      scope: body.scope,
      spaceId: resolved.effectiveSpaceId,
      worldScope: body.worldScope,
      provenance: resolved.provenance,
      title: body.title,
      content: body.content,
      evidenceQuote: body.evidenceQuote,
      validFromMs,
      validToMs,
      recordedAtMs,
      deps: ring0Deps,
    });

    const strictCmps = new Set(listSharedSpaceCompartmentIds(deps));
    const { entry, edges } = cogQueries.upsertRevisionWithEdgesInTx(
      {
        id: entryId, lineageId, compartmentId: resolved.compartmentId, scope: body.scope,
        spaceId: resolved.effectiveSpaceId, conversationId: body.conversationId ?? null, botId: body.botId ?? null,
        layer: body.layer, title: body.title, content: body.content, validFromMs, validToMs,
        expiresAtMs: body.expiresAtMs, recordedAtMs, provenance: resolved.provenance, worldScope: body.worldScope,
        evidenceQuote: body.evidenceQuote, sourceRef: body.sourceRef, confidence: resolved.confidence,
        pinned: body.pinned, decayScore: body.decayScore, tags: body.tags, truthRecordId, truthVerified: true,
      },
      recordedAtMs,
      strictCmps,
      linkRes.links.map((l) => ({
        compartmentId: resolved.compartmentId, srcId: entryId, srcLineageId: lineageId,
        dstId: l.target.id, dstCompartmentId: l.target.compartmentId, relation: l.relation,
        andGroup: l.andGroup, truthRecordId, createdAtMs: recordedAtMs,
      })),
    );

    deps.store.emitEvent({
      type: "memory.upserted",
      spaceId: entry.spaceId ?? null,
      entityId: entry.id,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { compartmentId: entry.compartmentId, scope: entry.scope, layer: entry.layer, revision: entry.revision, truthRecordId, truthVerified: true, ...(entry.botId ? { botId: entry.botId } : {}) },
    });
    if (edges.length > 0) {
      deps.store.emitEvent({
        type: "provenance.linked",
        spaceId: entry.spaceId ?? null,
        entityId: entry.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { newMemoryId: entry.id, lineageId: entry.lineageId, revision: entry.revision, truthRecordId, edgeCount: edges.length, ...(entry.botId ? { botId: entry.botId } : {}) },
      });
    }
    return { ok: true, entry, edges };
  } catch (err) {
    if (err instanceof CompartmentShreddedError) return { ok: false, status: 410, error: err.message };
    if (err instanceof MemoryArchivedError) return { ok: false, status: 409, error: err.message };
    if (err instanceof MemorySuppressedError) return { ok: false, status: 409, error: "MemorySuppressed" };
    if (err instanceof MemoryValidationError) return { ok: false, status: 400, error: err.message };
    const msg = err instanceof Error ? err.message : "MemoryUpsertFailed";
    if (msg.includes("WorldScopeViolation")) return { ok: false, status: 409, error: msg };
    return { ok: false, status: 400, error: msg };
  }
}

export function authorizeMemoryWriteSource(
  deps: Pick<RouteStorageCoreDeps, "store"> & Pick<RouteMemoryWikiDeps, "memoryStore" | "cognitionQueries">,
  auth: DaemonAuthContext,
  memoryId: string,
  requestedSpaceId?: string | null,
): { ok: true; source: ProjectedMemoryEntry } | { ok: false; status: 403 | 404 | 409 | 410; error: string } {
  if (requestedSpaceId !== undefined) {
    const reqScope = resolveAuthorizedSpaceId(auth, requestedSpaceId);
    if (!reqScope.ok) return reqScope;
  }
  const cogQueries = resolveCognitionQueries(deps);
  const source = cogQueries.getMemoryEntryRaw(memoryId);
  if (!source) return { ok: false, status: 404, error: "MemoryNotFound" };

  if (source.spaceId) {
    const spaceCheck = resolveAuthorizedSpaceId(auth, source.spaceId);
    if (!spaceCheck.ok) return { ok: false, status: 404, error: "MemoryNotFound" };
    if (requestedSpaceId !== undefined && requestedSpaceId !== null && requestedSpaceId !== source.spaceId) {
      return { ok: false, status: 403, error: "CrossSpaceAccessDenied: requested spaceId does not match source memory" };
    }
    const space = deps.store.getSpace(source.spaceId);
    if (space && isSpaceCompartmentShredded(deps, space)) return { ok: false, status: 410, error: `CompartmentShredded: space '${space.id}'` };
    if (space && space.lifecycleState === "archived") return { ok: false, status: 409, error: `SpaceArchived: wake space '${space.id}' first` };
  } else if (!isUnrestrictedHuman(auth)) {
    return { ok: false, status: 404, error: "MemoryNotFound" };
  }

  if (source.botId) {
    const bot = deps.store.bots.getBot(source.botId);
    if (bot && isBotCompartmentShredded(deps, bot)) return { ok: false, status: 410, error: `CompartmentShredded: bot '${bot.id}'` };
    if (bot && bot.lifecycleState === "archived") return { ok: false, status: 409, error: `BotArchived: wake bot '${bot.id}' first` };
  }
  if (isCompartmentShreddedAnywhere(deps, source.compartmentId)) {
    return { ok: false, status: 410, error: `CompartmentShredded: compartment '${source.compartmentId}'` };
  }
  if (source.lifecycleState === "archived") return { ok: false, status: 409, error: `MemoryArchived: wake memory '${source.id}' first` };
  if (!source.isHead) return { ok: false, status: 409, error: `MemoryNotHead: '${source.id}' was superseded; link from current head revision` };
  if (!auth.isHuman && (source.provenance === "stated" || source.provenance === "verified")) {
    return { ok: false, status: 403, error: "SovereignGateDenied: non-human principal cannot mint a new 'stated' or 'verified' revision" };
  }
  if (cogQueries.findMatchingSuppression(source, new Set(listSharedSpaceCompartmentIds(deps))) !== null) {
    return { ok: false, status: 409, error: "MemorySuppressed" };
  }
  return { ok: true, source };
}
