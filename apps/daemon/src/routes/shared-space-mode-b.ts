import crypto from "node:crypto";
import type { Hono } from "hono";
import {
  CreateSharedSpaceModeBDraftInputSchema,
  PublishSharedSpaceExcerptInputSchema,
  SharedSpaceConflictDraftCardSchema,
  SharedSpaceNoteEditInputSchema,
} from "../../../../packages/contracts/src/index.ts";
import { capAllows, type CapToken } from "../../../../packages/kernel/src/index.ts";
import { MemorySuppressedError } from "../../../../packages/memory/src/index.ts";
import { RevisionConflictError } from "../../../../packages/notes/src/index.ts";
import {
  makeSharedSpaceRecordId,
  SHARED_SPACE_SYNC_PORT_ID,
} from "../../../../packages/ports/src/index.ts";
import { createExecContext, handleTighten, invoke } from "../../../../packages/vm/src/index.ts";
import { deriveActorId, isUnrestrictedHuman, parseJsonBody } from "./helpers.ts";
import { isCompartmentShreddedAnywhere, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import {
  HUMAN_PORT_ID,
  isIsolatedCompartmentId,
  type AuthSecurityDeps,
  type DaemonAuthContext,
  type DaemonVariables,
  type RouteMemoryWikiDeps,
  type RouteNotesDeps,
  type RouteStorageCoreDeps,
  type SpaceConversationDeps,
} from "../types.ts";

type SharedSpaceModeBDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Pick<AuthSecurityDeps, "getLeakFirewallForAuth" | "getLeakFirewallForSpace" | "scanner"> &
  Pick<SpaceConversationDeps, "sharedSpaces" | "sharedSpaceHub"> &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "cognitionQueries"> &
  Pick<RouteNotesDeps, "noteStore">;

function buildModeBNonExportingCap(deps: Pick<RouteStorageCoreDeps, "kernel">, compartment: string, allowedTargets: readonly string[]): CapToken {
  const epoch = deps.kernel.getAuthorityEpoch();
  const bootNow = deps.kernel.clock.bootNowMs();
  const uniqueTargets = [...new Set(allowedTargets)];
  return {
    id: `cap_mode_b_${crypto.randomBytes(8).toString("hex")}`,
    issuer: HUMAN_PORT_ID,
    subject: "shared-space-mode-b",
    compartment,
    issuedEpoch: epoch,
    execExpiresBootMs: bootNow + 60_000,
    kekExpiresBootMs: bootNow + 60_000,
    worldScope: "real",
    maxDisclosureBits: 0,
    allowedActions: uniqueTargets.flatMap((t) => [
      { right: "ReadPlain" as const, target: t, purpose: "mode_b_draft", worldScope: "real" as const },
      { right: "ReadTelemetry" as const, target: t, purpose: "mode_b_draft", worldScope: "real" as const },
      { right: "Propose" as const, target: t, purpose: "mode_b_draft", worldScope: "real" as const },
    ]),
  };
}

function buildModeBExportCap(deps: Pick<RouteStorageCoreDeps, "kernel">, compartment: string, spaceId: string, leaseTtlMs: number): CapToken {
  const epoch = deps.kernel.getAuthorityEpoch();
  const bootNow = deps.kernel.clock.bootNowMs();
  return {
    id: `cap_shared_export_${crypto.randomBytes(8).toString("hex")}`,
    issuer: HUMAN_PORT_ID,
    subject: "shared-space-mode-b-export",
    compartment,
    issuedEpoch: epoch,
    execExpiresBootMs: bootNow + leaseTtlMs,
    kekExpiresBootMs: bootNow + leaseTtlMs,
    worldScope: "real",
    maxDisclosureBits: 4096,
    allowedActions: [
      { right: "Export", target: `shared_space:${spaceId}`, purpose: "external_effect", worldScope: "real" },
    ],
  };
}

async function dispatchStagedSharedExcerpt(
  deps: SharedSpaceModeBDeps,
  auth: DaemonAuthContext,
  params: { spaceId: string; effectId: string; draftId: string; noteId?: string; baseRevision?: number },
): Promise<
  | { ok: true; state: string; recordId?: string; spaceSeq?: number; deliveries?: Record<string, string>; outcomeDetail?: string; disclosureChargedUnits: number }
  | { ok: false; status: 403 | 404 | 409 | 410; error: string; conflictCard?: unknown }
> {
  const shared = deps.sharedSpaces.getSharedSpace(params.spaceId);
  if (!shared) return { ok: false, status: 404, error: "SharedSpaceNotFound" };
  const sp = deps.store.getSpace(params.spaceId);
  if (sp && isSpaceCompartmentShredded(deps, sp)) return { ok: false, status: 410, error: "CompartmentShredded" };
  if (shared.status === "tombstoned") return { ok: false, status: 409, error: "SharedSpaceTombstoned" };
  const draft = deps.sharedSpaces.getPrivateDraft(params.draftId);
  if (!draft || draft.sharedSpaceId !== params.spaceId) return { ok: false, status: 404, error: "DraftNotFound" };

  if (params.noteId && params.baseRevision !== undefined) {
    const note = deps.noteStore.getNote(params.noteId, { spaceId: params.spaceId });
    if (!note) return { ok: false, status: 404, error: "NoteNotFound" };
    if (note.revision !== params.baseRevision) {
      const card = SharedSpaceConflictDraftCardSchema.parse({
        noteId: note.id,
        spaceId: params.spaceId,
        expectedRevision: params.baseRevision,
        actualRevision: note.revision,
        localProposedMarkdown: draft.excerptText,
        remoteCurrentMarkdown: note.blocks.map((b) => b.content).join("\n\n"),
        conflicts: [{ reason: "RevisionMismatch", expected: params.baseRevision, actual: note.revision }],
        createdAtMs: deps.nowMs(),
      });
      return { ok: false, status: 409, error: "NoteRevisionConflict", conflictCard: card };
    }
  }

  const effRow = deps.kernel.getEffect(params.effectId) as { state?: string } | undefined;
  if (!effRow) return { ok: false, status: 404, error: "EffectNotFound" };
  if (effRow.state !== "Prepared" && effRow.state !== "Authorized") {
    return { ok: false, status: 409, error: `EffectAlreadySettled: effect '${params.effectId}' is already '${effRow.state}'` };
  }
  const fwCheck = deps.getLeakFirewallForAuth(auth).inspect(`${draft.title}\n${draft.excerptText}`);
  if (fwCheck.action === "block") {
    const cancelRes = deps.kernel.cancelEffect(params.effectId);
    if (cancelRes.released) deps.sharedSpaces.markDisclosureReleased(params.effectId);
    deps.sharedSpaces.updatePrivateDraftStatus(draft.id, "cancelled", params.effectId);
    return { ok: false, status: 403, error: "SecretLeakBlocked: excerpt contains personal secret blocked by OutboundLeakFirewall" };
  }
  if (effRow.state === "Prepared") {
    try {
      deps.kernel.authorizeEffect(params.effectId, HUMAN_PORT_ID);
    } catch (err) {
      deps.sharedSpaces.markDisclosureReleased(params.effectId);
      deps.sharedSpaces.updatePrivateDraftStatus(draft.id, "cancelled", params.effectId);
      return {
        ok: true,
        state: "Reconciled",
        outcomeDetail: err instanceof Error ? err.message : "RevokedPreDispatch",
        disclosureChargedUnits: 0,
      };
    }
  }

  let emittedRecordId: string | undefined;
  let emittedSeq: number | undefined;
  let deliveries: Record<string, string> | undefined;
  let chargedUnits = 0;

  const dispatchRes = await deps.kernel.dispatchExternalEffect(params.effectId, async () => {
    // Transport-callback-aligned disclosure accounting (`§5.2` #3, Closes R3-11):
    // Transitions reserved -> dispatched AND charges Ring-0 BEFORE transmitting any bytes!
    const ledgerRows = deps.sharedSpaces.markDisclosureDispatched(params.effectId);
    for (const r of ledgerRows) {
      deps.kernel.chargeSourceDisclosure(
        `shared_disclosure:${r.sourceCompartmentId}:${r.targetSharedSpaceId}`,
        r.units,
        shared.maxSourceDisclosureUnits,
      );
      chargedUnits = r.units;
    }

    const recordId = makeSharedSpaceRecordId(shared.spaceId);
    const spaceSeq = deps.sharedSpaces.allocateNextSpaceSeq(shared.spaceId);
    const sha256 = crypto.createHash("sha256").update(`${draft.title}\n${draft.excerptText}`, "utf8").digest("hex");
    const canonicalDigest = JSON.stringify({
      recordId, spaceId: shared.spaceId, spaceSeq, kind: "excerpt", sha256, authorPubId: deps.sharedSpaceHub.selfIdentity.pubId,
    });
    const syncRes = deps.kernel.syncFromPeer({
      id: recordId,
      compartment: shared.compartmentId,
      plaintext: canonicalDigest,
      portId: SHARED_SPACE_SYNC_PORT_ID,
    });
    if (!syncRes.accepted) throw new Error("RecordTombstoned");
    deps.store.trackCompartmentRecord(shared.compartmentId, recordId);

    const bcast = await deps.sharedSpaceHub.broadcastDelta(shared, {
      recordId, spaceSeq, kind: "excerpt", title: draft.title, body: draft.excerptText,
    });
    emittedRecordId = recordId;
    emittedSeq = spaceSeq;
    deliveries = bcast.deliveries;

    try {
      deps.memoryStore.upsertEntry({
        compartmentId: shared.compartmentId, scope: "space", spaceId: shared.spaceId, layer: "L1",
        title: draft.title, content: draft.excerptText, provenance: "stated", worldScope: "real",
        evidenceQuote: draft.excerptText.slice(0, 240), confidence: 0.9, truthRecordId: recordId, truthVerified: true,
      });
    } catch (err) {
      if (!(err instanceof MemorySuppressedError)) throw err;
    }

    if (params.noteId && params.baseRevision !== undefined) {
      deps.noteStore.applyEdits(params.noteId, {
        spaceId: shared.spaceId,
        baseRevision: params.baseRevision,
        author: "user",
        actorId: `shared:${deps.sharedSpaceHub.selfIdentity.pubId}`,
        sourceKind: "sync",
        changeSummary: "Published shared excerpt",
        operations: [{ op: "insert", kind: "paragraph", content: draft.excerptText }],
      });
    }
    return { ok: true, witness: { recordId, spaceSeq } };
  });

  if (dispatchRes.state === "Confirmed") {
    deps.sharedSpaces.markDisclosureCommitted(params.effectId);
    deps.sharedSpaces.updatePrivateDraftStatus(draft.id, "published", params.effectId);
    deps.store.emitEvent({
      type: "shared_space.excerpt_published", spaceId: shared.spaceId, entityId: emittedRecordId,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { draftId: draft.id, effectId: params.effectId, recordId: emittedRecordId, spaceSeq: emittedSeq, units: chargedUnits },
    });
    return { ok: true, state: "Confirmed", recordId: emittedRecordId, spaceSeq: emittedSeq, deliveries, disclosureChargedUnits: chargedUnits };
  }

  if (dispatchRes.state === "Reconciled") {
    deps.sharedSpaces.markDisclosureReleased(params.effectId);
    deps.sharedSpaces.updatePrivateDraftStatus(draft.id, "cancelled", params.effectId);
    return { ok: true, state: dispatchRes.state, outcomeDetail: dispatchRes.outcomeDetail, disclosureChargedUnits: 0 };
  }

  return { ok: true, state: dispatchRes.state, outcomeDetail: dispatchRes.outcomeDetail, disclosureChargedUnits: chargedUnits };
}

/** Mode B private draft, transport-aligned excerpt export, and strict baseRevision conflict routes (`F-07.03`). */
export function registerSharedSpaceModeBRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: SharedSpaceModeBDeps,
): void {
  app.post("/api/shared-spaces/:id/mode-b/drafts", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) return c.json({ error: "SovereignGateDenied" }, 403);
    const spaceId = c.req.param("id");
    const shared = deps.sharedSpaces.getSharedSpace(spaceId);
    if (!shared) return c.json({ error: "SharedSpaceNotFound" }, 404);
    const sp = deps.store.getSpace(spaceId);
    if (sp && isSpaceCompartmentShredded(deps, sp)) return c.json({ error: "CompartmentShredded" }, 410);
    if (shared.status === "tombstoned") return c.json({ error: "SharedSpaceTombstoned" }, 409);

    const parsed = await parseJsonBody(c.req.raw, CreateSharedSpaceModeBDraftInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    let personalCompartmentId = "cmp_global";
    if (body.sourceSpaceId) {
      const srcSpace = deps.store.getSpace(body.sourceSpaceId);
      if (!srcSpace) return c.json({ error: "SourceSpaceNotFound" }, 404);
      if (srcSpace.spaceKind === "shared") return c.json({ error: "SourceMustBePersonalSpace" }, 400);
      if (isIsolatedCompartmentId(srcSpace.compartmentId)) return c.json({ error: "IsolatedCompartmentDenied" }, 403);
      if (isSpaceCompartmentShredded(deps, srcSpace)) return c.json({ error: "CompartmentShredded" }, 410);
      personalCompartmentId = srcSpace.compartmentId;
    }

    const cogQueries = resolveCognitionQueries(deps);
    const resolvedEntries: Array<{ id: string; compartmentId: string }> = [];
    const candidateTargets = new Set<string>([personalCompartmentId, "cmp_global"]);
    for (const memId of body.sourceMemoryIds) {
      const rawEntry = cogQueries.getMemoryEntryRaw(memId);
      if (!rawEntry) return c.json({ error: `SourceMemoryNotFound: '${memId}'` }, 404);
      if (isCompartmentShreddedAnywhere(deps, rawEntry.compartmentId)) {
        return c.json({ error: `CompartmentShredded: source memory '${memId}' compartment was shredded` }, 410);
      }
      if (rawEntry.spaceId && deps.store.getSpace(rawEntry.spaceId)?.spaceKind === "shared") {
        return c.json({ error: "SourceMustBePersonalMemory: Shared Space memories cannot be used as Mode B personal sources" }, 400);
      }
      const entry = deps.memoryStore.openMemory(memId, {
        actorId: deriveActorId(auth), spaceId: body.sourceSpaceId ?? null, allowCrossSpace: true,
      });
      if (!entry) return c.json({ error: `SourceMemoryNotAuthorized: '${memId}'` }, 403);
      resolvedEntries.push(entry);
      candidateTargets.add(entry.compartmentId);
    }

    const parentCap = buildModeBNonExportingCap(deps, personalCompartmentId, [...candidateTargets]);
    const tightenedSpec: Omit<CapToken, "parentId"> = {
      ...parentCap,
      id: `${parentCap.id}:tight`,
      maxDisclosureBits: 0,
      allowedActions: parentCap.allowedActions.filter((a) => a.right === "ReadPlain" || a.right === "ReadTelemetry" || a.right === "Propose"),
    };
    const vmCtx = createExecContext(deps.kernel, parentCap, 32);
    vmCtx.pcTaint = "L_secret";

    const program = handleTighten(tightenedSpec, async (innerCtx) => {
      const exportAllowed = capAllows(
        innerCtx.cap,
        { right: "Export", target: SHARED_SPACE_SYNC_PORT_ID, purpose: "external_effect", worldScope: "real" },
        deps.kernel.clock.bootNowMs(),
        deps.kernel.getAuthorityEpoch(),
      );
      if (exportAllowed) throw new Error("ModeBCapTokenInvariantViolated: Export must be denied");

      const capturedSources = new Set<string>([personalCompartmentId]);
      for (const entry of resolvedEntries) {
        await invoke(
          { right: "ReadPlain", target: entry.compartmentId, purpose: "mode_b_draft", worldScope: "real" },
          async () => {
            capturedSources.add(entry.compartmentId);
            return { value: entry.id, taint: "L_secret" };
          },
        )(innerCtx);
      }
      return { value: [...capturedSources], taint: "L_secret" as const };
    });

    const vmRes = await program(vmCtx);
    const draft = deps.sharedSpaces.createPrivateDraft({
      sharedSpaceId: spaceId,
      personalCompartmentId,
      title: body.title,
      excerptText: body.excerptText,
      sourceCompartments: vmRes.value,
    });
    return c.json({ draft, modeBNonExportingVerified: true, pcTaint: vmRes.taint }, 201);
  });

  app.post("/api/shared-spaces/:id/publish-excerpt", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) return c.json({ error: "SovereignGateDenied" }, 403);
    const spaceId = c.req.param("id");
    const shared = deps.sharedSpaces.getSharedSpace(spaceId);
    if (!shared) return c.json({ error: "SharedSpaceNotFound" }, 404);
    const sp = deps.store.getSpace(spaceId);
    if (sp && isSpaceCompartmentShredded(deps, sp)) return c.json({ error: "CompartmentShredded" }, 410);
    if (shared.status === "tombstoned") return c.json({ error: "SharedSpaceTombstoned" }, 409);

    const parsed = await parseJsonBody(c.req.raw, PublishSharedSpaceExcerptInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;
    const draft = deps.sharedSpaces.getPrivateDraft(body.draftId);
    if (!draft || draft.sharedSpaceId !== spaceId) return c.json({ error: "DraftNotFound" }, 404);
    if (draft.status !== "private") {
      return c.json({ error: `DraftNotPrivate: draft '${draft.id}' is already '${draft.status}'` }, 409);
    }

    const fwCheck = deps.getLeakFirewallForAuth(auth).inspect(`${draft.title}\n${draft.excerptText}`);
    if (fwCheck.action === "block") {
      return c.json({ error: "SecretLeakBlocked: excerpt contains personal secret blocked by OutboundLeakFirewall" }, 403);
    }

    const units = Math.max(1, Math.ceil(Buffer.byteLength(draft.excerptText, "utf8") / 1024));
    const effectId = body.effectId ?? `shfx_${crypto.randomBytes(8).toString("hex")}`;
    try {
      deps.sharedSpaces.reserveDisclosureUnits({
        effectId, sourceCompartments: draft.sourceCompartments, targetSharedSpaceId: spaceId, units, maxUnits: shared.maxSourceDisclosureUnits,
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "SharedSpaceDisclosureBudgetExceeded" }, 403);
    }

    const exportCap = buildModeBExportCap(deps, shared.compartmentId, spaceId, body.leaseTtlMs ?? 60_000);
    try {
      deps.kernel.prepareExternalEffect({
        effectId, portId: SHARED_SPACE_SYNC_PORT_ID, declaredClass: "irreversible",
        sinkId: `shared_space:${spaceId}`, mutexTuple: `shared_space:${spaceId}`, idempotent: false,
        probeMode: "monotonic_cursor", preWatermark: String(deps.sharedSpaces.listSyncRecords(spaceId).length),
        payload: { draftId: draft.id, spaceId, units },
        cap: exportCap, cost: { disclosure: 0 }, taintLabels: draft.sourceCompartments, authorizedByHuman: false,
      });
    } catch (err) {
      deps.sharedSpaces.markDisclosureReleased(effectId);
      return c.json({ error: err instanceof Error ? err.message : "PrepareEffectFailed" }, 400);
    }
    deps.sharedSpaces.updatePrivateDraftStatus(draft.id, "staged", effectId);

    if (body.cancelPreDispatch) {
      deps.kernel.cancelEffect(effectId);
      deps.sharedSpaces.markDisclosureReleased(effectId);
      deps.sharedSpaces.updatePrivateDraftStatus(draft.id, "cancelled", effectId);
      return c.json({ status: "Cancelled", effectId, draftId: draft.id, disclosureChargedUnits: 0 });
    }
    if (!body.humanApproved) {
      return c.json({ status: "Prepared", effectId, draftId: draft.id, reservedUnits: units }, 202);
    }
    const dispatched = await dispatchStagedSharedExcerpt(deps, auth, {
      spaceId, effectId, draftId: draft.id, noteId: body.noteId, baseRevision: body.baseRevision,
    });
    if (!dispatched.ok) {
      const cancelRes = deps.kernel.cancelEffect(effectId);
      if (cancelRes.released) {
        deps.sharedSpaces.markDisclosureReleased(effectId);
        if (dispatched.status !== 403) deps.sharedSpaces.updatePrivateDraftStatus(draft.id, "private", null);
      }
      return c.json({ error: dispatched.error, ...(dispatched.conflictCard ? { conflictCard: dispatched.conflictCard } : {}) }, dispatched.status);
    }
    return c.json({ effectId, draftId: draft.id, ...dispatched }, 201);
  });

  app.post("/api/shared-spaces/:id/effects/:effectId/dispatch", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) return c.json({ error: "SovereignGateDenied" }, 403);
    const spaceId = c.req.param("id");
    const effectId = c.req.param("effectId");
    const draft = deps.sharedSpaces.listPrivateDrafts(spaceId).find((d) => d.effectId === effectId);
    if (!draft) return c.json({ error: "StagedDraftNotFound" }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { noteId?: string; baseRevision?: number };
    const dispatched = await dispatchStagedSharedExcerpt(deps, auth, {
      spaceId, effectId, draftId: draft.id, noteId: body.noteId, baseRevision: body.baseRevision,
    });
    if (!dispatched.ok) {
      return c.json({ error: dispatched.error, ...(dispatched.conflictCard ? { conflictCard: dispatched.conflictCard } : {}) }, dispatched.status);
    }
    return c.json({ effectId, draftId: draft.id, ...dispatched });
  });

  app.post("/api/shared-spaces/:id/effects/:effectId/cancel", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) return c.json({ error: "SovereignGateDenied" }, 403);
    const spaceId = c.req.param("id");
    const effectId = c.req.param("effectId");
    const draft = deps.sharedSpaces.listPrivateDrafts(spaceId).find((d) => d.effectId === effectId);
    if (!draft) return c.json({ error: "StagedDraftNotFound" }, 404);
    const cancelRes = deps.kernel.cancelEffect(effectId);
    if (!cancelRes.released) {
      return c.json({ error: `EffectNotCancellable: effect '${effectId}' is already '${cancelRes.state}'` }, 409);
    }
    deps.sharedSpaces.markDisclosureReleased(effectId);
    deps.sharedSpaces.updatePrivateDraftStatus(draft.id, "cancelled", effectId);
    return c.json({ status: "Cancelled", effectId, draftId: draft.id, disclosureChargedUnits: 0 });
  });

  app.post("/api/shared-spaces/:id/notes/:noteId/edits", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) return c.json({ error: "SovereignGateDenied" }, 403);
    const spaceId = c.req.param("id");
    const noteId = c.req.param("noteId");
    const shared = deps.sharedSpaces.getSharedSpace(spaceId);
    if (!shared) return c.json({ error: "SharedSpaceNotFound" }, 404);
    const sp = deps.store.getSpace(spaceId);
    if (sp && isSpaceCompartmentShredded(deps, sp)) return c.json({ error: "CompartmentShredded" }, 410);
    if (shared.status === "tombstoned") return c.json({ error: "SharedSpaceTombstoned" }, 409);
    const parsed = await parseJsonBody(c.req.raw, SharedSpaceNoteEditInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const note = deps.noteStore.getNote(noteId, { spaceId });
    if (!note) return c.json({ error: "NoteNotFound" }, 404);

    const editSample = `${parsed.data.title ?? note.title}\n${parsed.data.content}`;
    const fwCheck = deps.getLeakFirewallForAuth(auth).inspect(editSample);
    if (fwCheck.action === "block") {
      return c.json({ error: "SecretLeakBlocked: note edit contains personal secret blocked by OutboundLeakFirewall" }, 403);
    }
    const scanRes = deps.scanner.scan(editSample);
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const buildConflictCard = (latestNote: typeof note) =>
      SharedSpaceConflictDraftCardSchema.parse({
        noteId: latestNote.id, spaceId, expectedRevision: parsed.data.baseRevision, actualRevision: latestNote.revision,
        localProposedMarkdown: parsed.data.content,
        remoteCurrentMarkdown: latestNote.blocks.map((b) => b.content).join("\n\n"),
        conflicts: [{ reason: "RevisionMismatch", expected: parsed.data.baseRevision, actual: latestNote.revision }],
        createdAtMs: deps.nowMs(),
      });
    if (note.revision !== parsed.data.baseRevision) {
      return c.json({ error: "NoteRevisionConflict", conflictCard: buildConflictCard(note) }, 409);
    }

    const effectId = `shne_${crypto.randomBytes(8).toString("hex")}`;
    const exportCap = buildModeBExportCap(deps, shared.compartmentId, spaceId, 60_000);
    deps.kernel.prepareExternalEffect({
      effectId, portId: SHARED_SPACE_SYNC_PORT_ID, declaredClass: "irreversible",
      sinkId: `shared_space:${spaceId}`, mutexTuple: `shared_space:${spaceId}`, idempotent: false,
      probeMode: "monotonic_cursor", preWatermark: String(deps.sharedSpaces.listSyncRecords(spaceId).length),
      payload: { noteId, baseRevision: parsed.data.baseRevision, spaceId },
      cap: exportCap, cost: { disclosure: 0 }, taintLabels: [shared.compartmentId], authorizedByHuman: false,
    });
    deps.kernel.authorizeEffect(effectId, HUMAN_PORT_ID);

    let updated: ReturnType<typeof deps.noteStore.applyEdits> | null = null;
    let emittedRecordId = "";
    let emittedSeq = 0;
    let deliveries: Record<string, string> = {};
    try {
      await deps.kernel.dispatchExternalEffect(effectId, async () => {
        updated = deps.noteStore.applyEdits(noteId, {
          spaceId, baseRevision: parsed.data.baseRevision, author: "user", actorId: deriveActorId(auth),
          sourceKind: "sync",
          changeSummary: "Shared space note sync patch",
          operations: parsed.data.blockId
            ? [{ op: "update", blockId: parsed.data.blockId, content: parsed.data.content }]
            : [{ op: "insert", kind: "paragraph", content: parsed.data.content }],
        });
        const recordId = makeSharedSpaceRecordId(spaceId);
        const spaceSeq = deps.sharedSpaces.allocateNextSpaceSeq(spaceId);
        const sha256 = crypto.createHash("sha256").update(`${parsed.data.title ?? updated.title}\n${parsed.data.content}`, "utf8").digest("hex");
        const canonicalDigest = JSON.stringify({
          recordId, spaceId, spaceSeq, kind: "note_patch", sha256, authorPubId: deps.sharedSpaceHub.selfIdentity.pubId,
        });
        const syncRes = deps.kernel.syncFromPeer({
          id: recordId, compartment: shared.compartmentId, plaintext: canonicalDigest, portId: SHARED_SPACE_SYNC_PORT_ID,
        });
        if (!syncRes.accepted) throw new Error("RecordTombstoned");
        deps.store.trackCompartmentRecord(shared.compartmentId, recordId);
        const bcast = await deps.sharedSpaceHub.broadcastDelta(shared, {
          recordId, spaceSeq, kind: "note_patch", title: parsed.data.title ?? updated.title, body: parsed.data.content,
        });
        emittedRecordId = recordId;
        emittedSeq = spaceSeq;
        deliveries = bcast.deliveries;
        return { ok: true, witness: { recordId, spaceSeq } };
      });
      return c.json({ note: updated, effectId, recordId: emittedRecordId, spaceSeq: emittedSeq, deliveries });
    } catch (err) {
      if (err instanceof RevisionConflictError) {
        const latest = deps.noteStore.getNote(noteId, { spaceId }) ?? note;
        return c.json({ error: "NoteRevisionConflict", conflictCard: buildConflictCard(latest) }, 409);
      }
      return c.json({ error: err instanceof Error ? err.message : "NoteEditFailed" }, 400);
    }
  });
}
