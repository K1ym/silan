import {
  BatchCoEditManifestSchema,
  S2SuspendedFiberStateSchema,
  type BatchCoEditManifest,
  type CapabilityCell,
  type CanvasDocument,
  type DaemonEvent,
  type Deliberation,
  type LedgerCommitment,
  type Mandate,
  type MarginNote,
  type NoteDocument,
  type S2SuspendedFiberState,
  type WorkspaceGrant,
} from "../../../../packages/contracts/src/index.ts";
import type { MemoryAccessContext, ProjectedMemoryEntry } from "../../../../packages/memory/src/index.ts";
import { assertArtifactsDirIntegrity } from "../../../../packages/ports/src/effects/index.ts";
import { isReservedCompartmentId } from "../routes/helpers.ts";
import { isBotCompartmentShredded, isCompartmentShreddedAnywhere } from "../runtime/basis.ts";
import { collectLiveMemoryExclusions, resolveMemoryReadAccess } from "../runtime/bot-turn.ts";
import { isS2FiberShredded } from "../s2/saga-backend.ts";
import { enforceSharedSpacePolicy } from "../security/shared-space-policy.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import { resolveRing0EffectOwnerSpace, type VisibleRing0Effect } from "../stores/effects.ts";
import { listRing0EffectRows } from "../stores/ring0-inspect.ts";
import type { DaemonAuthContext } from "../types.ts";
import { filterVisibleMarginNotes } from "./memory-wiki.ts";
import {
  expandRefKeys,
  type SpaceActivityActorKind,
  type SpaceActivityCanvasSummary,
  type SpaceActivityCategory,
  type SpaceActivityDeps,
  type SpaceActivityEntry,
  type SpaceActivityLinkedAnnotation,
  type SpaceActivityOutcome,
  type SpaceActivitySanitizer,
  type VerifiedSpaceActivityAccess,
} from "./space-activity-access.ts";
import { computeSpaceMandateFingerprint } from "./trust-cells.ts";

export function deriveMemoryActorKind(entry: Pick<ProjectedMemoryEntry, "botId" | "provenance">): SpaceActivityActorKind {
  if (entry.botId) return "assistant";
  if (entry.provenance === "stated") return "human";
  if (entry.provenance === "inferred") return "assistant";
  return "unknown";
}

function normalizeBotActorId(raw: string): { actorId: string; botId: string | null } {
  if (raw.startsWith("bot:")) return { actorId: raw, botId: raw.slice(4) || null };
  if (raw.startsWith("agent:bot:")) {
    const botId = raw.slice("agent:bot:".length) || null;
    return { actorId: botId ? `bot:${botId}` : raw, botId };
  }
  return { actorId: raw, botId: null };
}

export function deriveCanvasLatestActor(canvas: CanvasDocument): { kind: SpaceActivityActorKind; actorId: string | null } {
  const seen = new Map<string, { kind: SpaceActivityActorKind; actorId: string }>();
  const record = (author: string | undefined, actorId: string | undefined) => {
    if (!author || !actorId) return;
    const norm = normalizeBotActorId(actorId);
    const kind: SpaceActivityActorKind =
      author === "user" ? "human" : author === "silan" || author === "persona" ? "assistant" : "unknown";
    seen.set(`${kind}\0${norm.actorId}`, { kind, actorId: norm.actorId });
  };
  for (const node of canvas.nodes) if (node.silan?.nodeRevision === canvas.revision) record(node.silan.author, node.silan.actorId);
  for (const edge of canvas.edges) if (edge.silan?.edgeRevision === canvas.revision) record(edge.silan.author, edge.silan.actorId);
  return seen.size === 1 ? [...seen.values()][0]! : { kind: "unknown", actorId: null };
}

export interface SpaceActivityLookups {
  readonly nowMs: number;
  readonly currentAuthorityEpoch: number;
  readonly currentMandateFingerprint: string;
  readonly excludedCompartmentIds: ReadonlySet<string>;
  readonly excludedBotIds: ReadonlySet<string>;
  readonly isCompartmentShredded: (compartmentId: string) => boolean;
  readonly resolveEffectOwner: (effectId: string) => { exists: boolean; owningSpaceId: string | null };
  readonly getSameCompartmentNote: (
    noteId: string,
  ) => { state: "visible"; note: NoteDocument } | { state: "archived" | "cross_compartment" | "missing" };
  readonly getSameCompartmentCanvas: (
    canvasId: string,
  ) => { state: "visible"; canvas: CanvasDocument } | { state: "cross_compartment" | "missing" };
  readonly getBatch: (batchId: string) => BatchCoEditManifest | null;
  readonly findBatchForNoteRevision: (noteId: string, revision: number) => BatchCoEditManifest | null;
  readonly getFiber: (fiberId: string) => S2SuspendedFiberState | null;
  readonly getMandate: (id: string) => Mandate | null;
  readonly getDeliberation: (id: string) => Deliberation | null;
  readonly getCommitment: (id: string) => LedgerCommitment | null;
  readonly getWorkspaceGrant: (id: string) => WorkspaceGrant | null;
  readonly getTrustCell: (id: string) => CapabilityCell | null;
  readonly getVisibleMarginNote: (id: string) => MarginNote | null;
  readonly getVisibleMemory: (id: string) => ProjectedMemoryEntry | null;
  readonly getMemorySuppressionCreator: (id: string) => string | null;
  readonly findLinkedAnnotations: (
    keys: readonly string[],
    opts?: { maxItems?: number; excludeIds?: ReadonlySet<string> },
  ) => SpaceActivityLinkedAnnotation[];
  readonly listAllVisibleFibers: () => S2SuspendedFiberState[];
  readonly listVisibleRing0PendingOrUnverified: () => VisibleRing0Effect[];
  readonly listActiveCanvasSummaries: (maxCount: number) => SpaceActivityCanvasSummary[];
}

function addIndexed(map: Map<string, SpaceActivityLinkedAnnotation[]>, key: string, ann: SpaceActivityLinkedAnnotation): void {
  const k = key.trim().toLowerCase();
  if (!k) return;
  const arr = map.get(k) ?? [];
  if (!arr.some((x) => x.kind === ann.kind && x.id === ann.id)) {
    arr.push(ann);
    map.set(k, arr);
  }
}

/**
 * Single-request lazy, targeted store query facade.
 * Uses point reads (`getNote`, `getAuthorizedMemoryEntry`, `getBatch`, `getFiber`, `listMarginNotes({ noteId })`)
 * and category-scoped annotation sub-indexes so incremental polls avoid eager full-table loads.
 */
export function createSpaceActivityLookups(
  deps: SpaceActivityDeps,
  auth: DaemonAuthContext,
  access: VerifiedSpaceActivityAccess,
  sanitizer: SpaceActivitySanitizer,
  opts: {
    includeArchived: boolean;
    includeAnnotations: boolean;
    compactForAgent: boolean;
    preAttenuatedMemoryCtx?: MemoryAccessContext | null;
  },
): SpaceActivityLookups {
  const space = access.liveSpace;
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs() : Date.now();
  const currentAuthorityEpoch = deps.kernel.getAuthorityEpoch();
  const currentMandateFingerprint = computeSpaceMandateFingerprint(deps.store, space.id);
  const labelMax = opts.compactForAgent ? 120 : 200;

  let artifactsIntactCache: boolean | null = null;
  const isArtifactsDirIntact = (): boolean => {
    if (artifactsIntactCache !== null) return artifactsIntactCache;
    try { assertArtifactsDirIntegrity(deps.dataDir, space.compartmentId); artifactsIntactCache = true; }
    catch { artifactsIntactCache = false; }
    return artifactsIntactCache;
  };

  const shredCache = new Map<string, boolean>();
  const isCompartmentShredded = (cmpId: string): boolean => {
    const hit = shredCache.get(cmpId);
    if (hit !== undefined) return hit;
    const val = isCompartmentShreddedAnywhere(deps, cmpId);
    shredCache.set(cmpId, val);
    return val;
  };

  const liveExcl = collectLiveMemoryExclusions(deps);
  const excludedCompartmentIds = new Set<string>(liveExcl.excludedCompartmentIds ?? []);
  const excludedBotIds = new Set<string>(liveExcl.excludedBotIds ?? []);
  for (const isoCmp of deps.store.isolated.listAllIsolatedCompartmentIds()) if (isoCmp) excludedCompartmentIds.add(isoCmp);
  for (const bot of deps.store.bots.listBots({ includeArchived: true })) {
    if (isBotCompartmentShredded(deps, bot)) {
      excludedBotIds.add(bot.id);
      excludedCompartmentIds.add(bot.compartmentId);
    } else if (!opts.includeArchived && bot.lifecycleState === "archived") {
      excludedBotIds.add(bot.id);
    }
  }
  const exclCmpArr = [...excludedCompartmentIds];

  const noteCache = new Map<string, { state: "visible"; note: NoteDocument } | { state: "archived" | "cross_compartment" | "missing" }>();
  const canvasCache = new Map<string, { state: "visible"; canvas: CanvasDocument } | { state: "cross_compartment" | "missing" }>();
  const batchCache = new Map<string, BatchCoEditManifest | null>();
  const fiberCache = new Map<string, S2SuspendedFiberState | null>();
  const effectOwnerCache = new Map<string, { exists: boolean; owningSpaceId: string | null }>();
  const memoryPointCache = new Map<string, ProjectedMemoryEntry | null>();
  const marginByNoteCache = new Map<string, SpaceActivityLinkedAnnotation[]>();
  let allBatchesLoaded = false;
  let allFibersLoaded = false;
  let allMarginById: Map<string, MarginNote> | null = null;
  let memoryCtxResolved: MemoryAccessContext | null | undefined;
  let compiledSuppressionsCache: ReturnType<ReturnType<typeof resolveCognitionQueries>["loadCompiledSuppressions"]> | null = null;

  // Category-scoped lazy annotation sub-indexes (hydrated only when keys actually touch that category)
  let noteRefIdx: Map<string, SpaceActivityLinkedAnnotation[]> | null = null;
  let canvasRefIdx: Map<string, SpaceActivityLinkedAnnotation[]> | null = null;
  let commitmentRefIdx: Map<string, SpaceActivityLinkedAnnotation[]> | null = null;
  let memoryRefIdx: Map<string, SpaceActivityLinkedAnnotation[]> | null = null;
  let mandateByDelibIdx: Map<string, SpaceActivityLinkedAnnotation[]> | null = null;
  let delibByMandateIdx: Map<string, SpaceActivityLinkedAnnotation[]> | null = null;

  const getSameCompartmentNote = (noteId: string) => {
    const hit = noteCache.get(noteId);
    if (hit) return hit;
    if (!deps.noteStore) {
      const r = { state: "missing" as const };
      noteCache.set(noteId, r);
      return r;
    }
    const raw = deps.noteStore.getNote(noteId);
    if (!raw) {
      const r = { state: "missing" as const };
      noteCache.set(noteId, r);
      return r;
    }
    if (
      raw.spaceId !== space.id ||
      raw.compartmentId !== space.compartmentId ||
      isReservedCompartmentId(raw.compartmentId) ||
      isCompartmentShredded(raw.compartmentId)
    ) {
      const r = { state: "cross_compartment" as const };
      noteCache.set(noteId, r);
      return r;
    }
    if (raw.wikiStatus === "archived" && !opts.includeArchived) {
      const r = { state: "archived" as const };
      noteCache.set(noteId, r);
      return r;
    }
    const r = { state: "visible" as const, note: raw };
    noteCache.set(noteId, r);
    return r;
  };

  const getSameCompartmentCanvas = (canvasId: string) => {
    const hit = canvasCache.get(canvasId);
    if (hit) return hit;
    if (!deps.noteStore) {
      const r = { state: "missing" as const };
      canvasCache.set(canvasId, r);
      return r;
    }
    const raw = deps.noteStore.getCanvas(canvasId, { spaceId: space.id });
    if (!raw) {
      const r = { state: "missing" as const };
      canvasCache.set(canvasId, r);
      return r;
    }
    if (
      raw.spaceId !== space.id ||
      raw.compartmentId !== space.compartmentId ||
      isReservedCompartmentId(raw.compartmentId) ||
      isCompartmentShredded(raw.compartmentId)
    ) {
      const r = { state: "cross_compartment" as const };
      canvasCache.set(canvasId, r);
      return r;
    }
    const r = { state: "visible" as const, canvas: raw };
    canvasCache.set(canvasId, r);
    return r;
  };

  const loadBatchArtifact = (batchId: string): BatchCoEditManifest | null => {
    if (batchCache.has(batchId)) return batchCache.get(batchId)!;
    if (!isArtifactsDirIntact()) { batchCache.set(batchId, null); return null; }
    try {
      const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(space.compartmentId, "sessions", `batch_${batchId}`);
      const parsed = BatchCoEditManifestSchema.safeParse(raw);
      if (!parsed.success || parsed.data.spaceId !== space.id || parsed.data.compartmentId !== space.compartmentId) {
        batchCache.set(batchId, null);
        return null;
      }
      const m = parsed.data;
      if ((m.botCompartmentId && isCompartmentShredded(m.botCompartmentId)) || (m.botId && excludedBotIds.has(m.botId))) {
        batchCache.set(batchId, null);
        return null;
      }
      if (access.effectiveBot && m.botId && m.botId !== access.effectiveBot.id) {
        batchCache.set(batchId, null);
        return null;
      }
      batchCache.set(batchId, m);
      return m;
    } catch {
      batchCache.set(batchId, null);
      return null;
    }
  };

  const loadFiberArtifact = (fiberId: string): S2SuspendedFiberState | null => {
    if (fiberCache.has(fiberId)) return fiberCache.get(fiberId)!;
    if (!isArtifactsDirIntact() || isS2FiberShredded(deps.store, space.id, fiberId)) {
      fiberCache.set(fiberId, null);
      return null;
    }
    try {
      const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(space.compartmentId, "sessions", `s2_fiber_${fiberId}`);
      const parsed = S2SuspendedFiberStateSchema.safeParse(raw);
      if (!parsed.success || parsed.data.spaceId !== space.id || parsed.data.compartmentId !== space.compartmentId) {
        fiberCache.set(fiberId, null);
        return null;
      }
      const f = parsed.data;
      if (f.ownership.ownerBotId && excludedBotIds.has(f.ownership.ownerBotId)) {
        fiberCache.set(fiberId, null);
        return null;
      }
      if (access.effectiveBot && f.ownership.ownerBotId && f.ownership.ownerBotId !== access.effectiveBot.id) {
        fiberCache.set(fiberId, null);
        return null;
      }
      fiberCache.set(fiberId, f);
      return f;
    } catch {
      fiberCache.set(fiberId, null);
      return null;
    }
  };

  const listAllVisibleFibers = (): S2SuspendedFiberState[] => {
    if (!allFibersLoaded && isArtifactsDirIntact()) {
      allFibersLoaded = true;
      for (const artId of deps.envelopeStore.listCompartmentArtifactIds(space.compartmentId, "sessions", "s2_fiber_")) {
        loadFiberArtifact(artId.slice("s2_fiber_".length));
      }
    }
    const out: S2SuspendedFiberState[] = [];
    for (const v of fiberCache.values()) if (v) out.push(v);
    return out;
  };

  const getMemoryCtx = (): MemoryAccessContext | null => {
    if (memoryCtxResolved !== undefined) return memoryCtxResolved;
    if (opts.preAttenuatedMemoryCtx === null) {
      memoryCtxResolved = null;
      return null;
    }
    if (opts.preAttenuatedMemoryCtx !== undefined) {
      memoryCtxResolved = enforceSharedSpacePolicy(deps, {
        ...opts.preAttenuatedMemoryCtx,
        spaceId: space.id,
        allowCrossSpace: false,
        includeArchived: opts.includeArchived && opts.preAttenuatedMemoryCtx.includeArchived === true,
        excludedCompartmentIds: [...new Set([...(opts.preAttenuatedMemoryCtx.excludedCompartmentIds ?? []), ...exclCmpArr])],
        excludedBotIds: [...new Set([...(opts.preAttenuatedMemoryCtx.excludedBotIds ?? []), ...excludedBotIds])],
      });
      return memoryCtxResolved;
    }
    const res = resolveMemoryReadAccess(deps, auth, {
      spaceId: space.id,
      botId: access.effectiveBot?.id ?? null,
      callerMode: access.effectiveBot ? "bot" : undefined,
      allowCrossSpace: false,
      includeArchived: opts.includeArchived,
    });
    memoryCtxResolved = res.ok ? res.ctx : null;
    return memoryCtxResolved;
  };

  const getCompiledSuppressions = () => {
    if (!compiledSuppressionsCache) compiledSuppressionsCache = resolveCognitionQueries(deps).loadCompiledSuppressions();
    return compiledSuppressionsCache;
  };

  const getVisibleMemory = (id: string): ProjectedMemoryEntry | null => {
    if (memoryPointCache.has(id)) return memoryPointCache.get(id)!;
    const ctx = getMemoryCtx();
    if (!ctx) { memoryPointCache.set(id, null); return null; }
    const entry = resolveCognitionQueries(deps).getAuthorizedMemoryEntry(id, ctx, {
      asOfMs: nowMs,
      includeArchived: opts.includeArchived,
      compiledSuppressions: getCompiledSuppressions(),
    });
    const visible =
      entry &&
      entry.spaceId === space.id &&
      entry.compartmentId === space.compartmentId &&
      !(entry.botId && excludedBotIds.has(entry.botId)) &&
      !(access.effectiveBot && entry.botId && entry.botId !== access.effectiveBot.id)
        ? entry
        : null;
    memoryPointCache.set(id, visible);
    return visible;
  };

  const ensureNoteRefIdx = (): Map<string, SpaceActivityLinkedAnnotation[]> => {
    if (noteRefIdx) return noteRefIdx;
    noteRefIdx = new Map();
    if (!deps.noteStore) return noteRefIdx;
    const notes = deps.noteStore.listNotes({
      spaceId: space.id, compartmentId: space.compartmentId, includeMounted: false, excludedCompartmentIds: exclCmpArr,
    });
    for (const note of notes) {
      if (note.spaceId !== space.id || note.compartmentId !== space.compartmentId) continue;
      if (note.wikiStatus === "archived" && !opts.includeArchived) { noteCache.set(note.id, { state: "archived" }); continue; }
      noteCache.set(note.id, { state: "visible", note });
      const ep = sanitizer.safeSpaceEndpoint(`/notes/${encodeURIComponent(note.id)}`);
      const title = sanitizer.redactText(note.title, labelMax);
      for (const blk of note.blocks) {
        if (blk.author !== "user" || !blk.attribution.sourceRef) continue;
        const safeRef = sanitizer.sanitizeSourceRef(blk.attribution.sourceRef);
        if (!safeRef) continue;
        const ann: SpaceActivityLinkedAnnotation = {
          kind: "note_block_ref", id: blk.id, label: title, status: note.wikiStatus ?? "active",
          actorKind: "human", actorId: blk.attribution.actorId, revision: blk.attribution.revision,
          sourceRef: safeRef, updatedAtMs: blk.attribution.updatedAtMs, openEndpoint: ep,
        };
        for (const k of expandRefKeys(blk.attribution.sourceRef, sanitizer)) addIndexed(noteRefIdx, k, ann);
      }
    }
    return noteRefIdx;
  };

  const ensureCanvasRefIdx = (): Map<string, SpaceActivityLinkedAnnotation[]> => {
    if (canvasRefIdx) return canvasRefIdx;
    canvasRefIdx = new Map();
    if (!deps.noteStore) return canvasRefIdx;
    const canvases = deps.noteStore
      .listCanvases({ spaceId: space.id, compartmentId: space.compartmentId, excludedCompartmentIds: exclCmpArr })
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
      .slice(0, opts.compactForAgent ? 6 : 12);
    for (const cSum of canvases) {
      const doc = deps.noteStore.getCanvas(cSum.id, { spaceId: space.id });
      if (!doc || doc.compartmentId !== space.compartmentId) continue;
      const ep = sanitizer.safeSpaceEndpoint(`/canvases/${encodeURIComponent(doc.id)}`);
      const title = sanitizer.redactText(doc.title, labelMax);
      const seenDocKey = new Set<string>();
      // Prefer explicit annotation/text nodes over plain file cards so one canvas never floods a target's annotation slots.
      const orderedNodes = [...doc.nodes].sort((a, b) => Number(a.type === "file") - Number(b.type === "file"));
      for (const node of orderedNodes) {
        if (node.silan?.author !== "user") continue;
        const keys: string[] = [];
        if (node.silan.refNoteId && getSameCompartmentNote(node.silan.refNoteId).state === "visible") {
          keys.push(`note:${node.silan.refNoteId}`, node.silan.refNoteId);
        }
        if (node.type === "file" && typeof node.file === "string") {
          const sf = sanitizer.toSafePathLabel(node.file);
          if (sf) keys.push(`file:${sf}`, sf);
        }
        if (node.silan.sourceRef) keys.push(...expandRefKeys(node.silan.sourceRef, sanitizer));
        if (keys.length === 0) continue;
        keys.push(`canvas:${doc.id}`, doc.id);
        const ann: SpaceActivityLinkedAnnotation = {
          kind: "canvas_ref", id: node.id, label: title, status: null, actorKind: "human",
          actorId: node.silan.actorId ?? null, revision: doc.revision,
          sourceRef: sanitizer.sanitizeSourceRef(
            node.silan.sourceRef ?? (node.silan.refNoteId ? `note:${node.silan.refNoteId}` : node.type === "file" ? `file:${node.file}` : null),
          ),
          updatedAtMs: doc.updatedAtMs, openEndpoint: ep,
        };
        for (const k of keys) {
          const dk = `${doc.id}\0${k.trim().toLowerCase()}`;
          if (seenDocKey.has(dk)) continue;
          seenDocKey.add(dk);
          addIndexed(canvasRefIdx, k, ann);
        }
      }
    }
    return canvasRefIdx;
  };

  const getMarginAnnotationsForNote = (noteId: string): SpaceActivityLinkedAnnotation[] => {
    const hit = marginByNoteCache.get(noteId);
    if (hit) return hit;
    const out: SpaceActivityLinkedAnnotation[] = [];
    if (deps.marginNoteStore && getSameCompartmentNote(noteId).state === "visible") {
      const raw = deps.marginNoteStore.listMarginNotes({ spaceId: space.id, noteId, includeClosed: true });
      for (const mn of filterVisibleMarginNotes(deps, raw, { allowSpaceId: space.id })) {
        if (mn.spaceId !== space.id || mn.compartmentId !== space.compartmentId) continue;
        if (!opts.includeArchived && mn.status === "archived") continue;
        out.push({
          kind: "margin_note", id: mn.id, label: sanitizer.redactText(mn.title, labelMax), status: mn.status,
          actorKind: mn.status === "open" ? "assistant" : "unknown", actorId: null, revision: null,
          sourceRef: mn.blockId ? `block:${mn.blockId}` : mn.sectionId ? `section:${mn.sectionId}` : `note:${mn.noteId}`,
          updatedAtMs: mn.updatedAtMs,
          openEndpoint: sanitizer.safeSpaceEndpoint(`/margin-notes?noteId=${encodeURIComponent(mn.noteId)}`),
        });
      }
    }
    marginByNoteCache.set(noteId, out);
    return out;
  };

  const ensureCommitmentRefIdx = (): Map<string, SpaceActivityLinkedAnnotation[]> => {
    if (commitmentRefIdx) return commitmentRefIdx;
    commitmentRefIdx = new Map();
    if (!deps.commitmentStore) return commitmentRefIdx;
    for (const cm of deps.commitmentStore.listCommitments({ spaceId: space.id })) {
      if (!cm.sourceRef) continue;
      const safeRef = sanitizer.sanitizeSourceRef(cm.sourceRef);
      if (!safeRef) continue;
      const ann: SpaceActivityLinkedAnnotation = {
        kind: "commitment_ref", id: cm.id, label: sanitizer.redactText(cm.title, labelMax), status: cm.status,
        actorKind: "unknown", actorId: null, revision: cm.revision, sourceRef: safeRef, updatedAtMs: cm.updatedAtMs, openEndpoint: null,
      };
      for (const k of expandRefKeys(cm.sourceRef, sanitizer)) addIndexed(commitmentRefIdx, k, ann);
    }
    return commitmentRefIdx;
  };

  const ensureMemoryRefIdx = (): Map<string, SpaceActivityLinkedAnnotation[]> => {
    if (memoryRefIdx) return memoryRefIdx;
    memoryRefIdx = new Map();
    const ctx = getMemoryCtx();
    if (!ctx) return memoryRefIdx;
    const page = resolveCognitionQueries(deps).listVisibleMemoriesPaginated(ctx, nowMs, {
      includeArchived: opts.includeArchived, limit: 80, offset: 0,
    });
    for (const entry of page.entries) {
      if (entry.spaceId !== space.id || entry.compartmentId !== space.compartmentId) continue;
      if (entry.botId && excludedBotIds.has(entry.botId)) continue;
      if (access.effectiveBot && entry.botId && entry.botId !== access.effectiveBot.id) continue;
      memoryPointCache.set(entry.id, entry);
      if (!entry.sourceRef) continue;
      const safeRef = sanitizer.sanitizeSourceRef(entry.sourceRef);
      if (!safeRef) continue;
      const ann: SpaceActivityLinkedAnnotation = {
        kind: "memory_ref", id: entry.id, label: sanitizer.redactText(entry.title, labelMax), status: entry.lifecycleState,
        actorKind: deriveMemoryActorKind(entry), actorId: entry.botId ? `bot:${entry.botId}` : null,
        revision: entry.revision, sourceRef: safeRef, updatedAtMs: entry.recordedAtMs, openEndpoint: null,
      };
      for (const k of expandRefKeys(entry.sourceRef, sanitizer)) addIndexed(memoryRefIdx, k, ann);
    }
    return memoryRefIdx;
  };

  const resolveEffectOwner = (effectId: string) => {
    const hit = effectOwnerCache.get(effectId);
    if (hit) return hit;
    const res = resolveRing0EffectOwnerSpace(deps, effectId);
    effectOwnerCache.set(effectId, res);
    return res;
  };

  return {
    nowMs,
    currentAuthorityEpoch,
    currentMandateFingerprint,
    excludedCompartmentIds,
    excludedBotIds,
    isCompartmentShredded,
    resolveEffectOwner,
    getSameCompartmentNote,
    getSameCompartmentCanvas,
    getBatch: loadBatchArtifact,
    findBatchForNoteRevision: (noteId: string, revision: number) => {
      if (!allBatchesLoaded && isArtifactsDirIntact()) {
        allBatchesLoaded = true;
        for (const artId of deps.envelopeStore.listCompartmentArtifactIds(space.compartmentId, "sessions", "batch_")) {
          loadBatchArtifact(artId.slice("batch_".length));
        }
      }
      for (const b of batchCache.values()) {
        if (b && b.priorNoteSnapshots.some((s) => s.noteId === noteId && s.newRevision === revision)) return b;
      }
      return null;
    },
    getFiber: loadFiberArtifact,
    getMandate: (id: string) => {
      const m = deps.store.getMandate(id);
      return m && m.spaceId === space.id ? m : null;
    },
    getDeliberation: (id: string) => {
      const d = deps.store.getDeliberation(id);
      return d && d.spaceId === space.id ? d : null;
    },
    getCommitment: (id: string) => {
      try { return deps.commitmentStore?.getCommitment(id, { spaceId: space.id }) ?? null; }
      catch { return null; }
    },
    getWorkspaceGrant: (id: string) => {
      if (!deps.workspaceGrantStore?.hasSchema()) return null;
      const g = deps.workspaceGrantStore.getGrant(id);
      return g && g.spaceId === space.id ? g : null;
    },
    getTrustCell: (id: string) => {
      const c = deps.trustCellStore?.getCell(id);
      if (!c || c.spaceId !== space.id) return null;
      if ((c.botCompartmentId && isCompartmentShredded(c.botCompartmentId)) || (c.botId && excludedBotIds.has(c.botId))) return null;
      if (access.effectiveBot && c.botId && c.botId !== access.effectiveBot.id) return null;
      return c;
    },
    getVisibleMarginNote: (id: string) => {
      if (!allMarginById) {
        allMarginById = new Map();
        if (deps.marginNoteStore) {
          const raw = deps.marginNoteStore.listMarginNotes({ spaceId: space.id, includeClosed: true });
          for (const mn of filterVisibleMarginNotes(deps, raw, { allowSpaceId: space.id })) {
            if (mn.spaceId === space.id && mn.compartmentId === space.compartmentId) allMarginById.set(mn.id, mn);
          }
        }
      }
      return allMarginById.get(id) ?? null;
    },
    getVisibleMemory,
    getMemorySuppressionCreator: (id: string) => {
      const sup = resolveCognitionQueries(deps).getMemorySuppressionById(id);
      if (!sup || sup.compartmentId !== space.compartmentId) return null;
      return sup.createdBy || null;
    },
    findLinkedAnnotations: (keys, findOpts) => {
      const maxItems = findOpts?.maxItems ?? (opts.compactForAgent ? 3 : 6);
      if (!opts.includeAnnotations || maxItems <= 0 || keys.length === 0) return [];
      const out: SpaceActivityLinkedAnnotation[] = [];
      const seenKeys = new Set<string>();
      const push = (item: SpaceActivityLinkedAnnotation): boolean => {
        if (findOpts?.excludeIds?.has(item.id)) return false;
        const dk = `${item.kind}\0${item.id}`;
        if (seenKeys.has(dk)) return false;
        seenKeys.add(dk);
        out.push(item);
        return out.length >= maxItems;
      };

      const normKeys = keys.map((k) => k.trim().toLowerCase()).filter(Boolean);
      const hasNote = keys.some((k) => k.startsWith("note:"));
      const hasFile = keys.some((k) => k.startsWith("file:"));
      const hasCanvas = keys.some((k) => k.startsWith("canvas:"));
      const hasMandate = keys.some((k) => k.startsWith("mandate:"));
      const hasDelib = keys.some((k) => k.startsWith("deliberation:"));

      if (hasNote) {
        for (const k of keys) {
          if (!k.startsWith("note:")) continue;
          for (const ann of getMarginAnnotationsForNote(k.slice(5))) if (push(ann)) return out;
        }
      }
      if (hasMandate) {
        if (!delibByMandateIdx) {
          delibByMandateIdx = new Map();
          for (const d of deps.store.listDeliberations(space.id)) {
            if (!d.mandateId) continue;
            addIndexed(delibByMandateIdx, `mandate:${d.mandateId}`, {
              kind: "deliberation_ref", id: d.id, label: sanitizer.redactText(d.question, labelMax), status: d.status,
              actorKind: "human", actorId: null, revision: null, sourceRef: `mandate:${d.mandateId}`, updatedAtMs: d.updatedAtMs, openEndpoint: null,
            });
          }
        }
        for (const nk of normKeys) for (const ann of delibByMandateIdx.get(nk) ?? []) if (push(ann)) return out;
      }
      if (hasDelib) {
        if (!mandateByDelibIdx) {
          mandateByDelibIdx = new Map();
          for (const m of deps.store.listMandates(space.id)) {
            if (!m.deliberationId) continue;
            addIndexed(mandateByDelibIdx, `deliberation:${m.deliberationId}`, {
              kind: "mandate_ref", id: m.id, label: sanitizer.redactText(m.title, labelMax), status: m.status,
              actorKind: "human", actorId: null, revision: null, sourceRef: `deliberation:${m.deliberationId}`, updatedAtMs: m.updatedAtMs, openEndpoint: null,
            });
          }
        }
        for (const nk of normKeys) for (const ann of mandateByDelibIdx.get(nk) ?? []) if (push(ann)) return out;
      }

      const refMaps: Array<Map<string, SpaceActivityLinkedAnnotation[]>> = [
        ensureNoteRefIdx(),
        ...(hasNote || hasFile || hasCanvas ? [ensureCanvasRefIdx()] : []),
        ensureCommitmentRefIdx(),
        ensureMemoryRefIdx(),
      ];
      for (const map of refMaps) {
        for (const nk of normKeys) {
          for (const ann of map.get(nk) ?? []) if (push(ann)) return out;
        }
      }
      return out;
    },
    listAllVisibleFibers,
    listVisibleRing0PendingOrUnverified: () => {
      const rows = listRing0EffectRows(deps.kernel.dbPath, {
        states: ["Prepared", "Authorized", "Dispatched", "OutcomeUnknown"],
        limit: 128,
      });
      const out: VisibleRing0Effect[] = [];
      for (const r of rows) {
        if (out.length >= 64) break;
        const owner = resolveEffectOwner(r.effect_id);
        if (!owner.exists || owner.owningSpaceId !== space.id) continue;
        out.push({
          effectId: r.effect_id,
          spaceId: space.id,
          portId: r.port_id,
          declaredClass: r.declared_class,
          effectiveClass: r.effective_class,
          state: r.state,
          sinkId: r.sink_id,
          targetPath: r.target_path,
          preHash: r.pre_hash,
          postHash: r.post_hash,
          authorizeEpoch: Number(r.authorize_epoch),
          execExpiresWallMs: Number(r.exec_expires_wall_ms),
          outcomeDetail: r.outcome_detail,
        });
      }
      return out;
    },
    listActiveCanvasSummaries: (maxCount: number) => {
      if (!deps.noteStore) return [];
      const raw = deps.noteStore
        .listCanvases({ spaceId: space.id, compartmentId: space.compartmentId, excludedCompartmentIds: exclCmpArr })
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
        .slice(0, maxCount);
      const out: SpaceActivityCanvasSummary[] = [];
      for (const s of raw) {
        if (s.spaceId !== space.id || s.compartmentId !== space.compartmentId || isCompartmentShredded(s.compartmentId)) continue;
        const doc = deps.noteStore.getCanvas(s.id, { spaceId: space.id });
        if (!doc || doc.compartmentId !== space.compartmentId) continue;
        const actor = deriveCanvasLatestActor(doc);
        let savedAppRecordCount = 0;
        for (const node of doc.nodes) {
          if (!node.silan?.surfaceSpec) continue;
          try {
            savedAppRecordCount += deps.noteStore.getPersonalAppLayers(doc.id, node.id, { spaceId: space.id }).historicalRecordsLayer.records.length;
          } catch { /* surface node without saved records */ }
        }
        out.push({
          canvasId: doc.id,
          title: sanitizer.redactText(doc.title, labelMax),
          canvasKind: doc.kind,
          revision: doc.revision,
          actorKind: actor.kind,
          actorId: actor.actorId,
          nodeCount: doc.nodes.length,
          edgeCount: doc.edges.length,
          savedAppRecordCount,
          updatedAtMs: doc.updatedAtMs,
          openEndpoint: sanitizer.safeSpaceEndpoint(`/canvases/${encodeURIComponent(doc.id)}`),
        });
      }
      return out;
    },
  };
}

export const str = (p: Record<string, unknown>, k: string): string | null =>
  typeof p[k] === "string" && (p[k] as string).trim().length > 0 ? (p[k] as string).trim() : null;

export const num = (p: Record<string, unknown>, k: string): number | null =>
  typeof p[k] === "number" && Number.isFinite(p[k]) ? (p[k] as number) : null;

export function mapRing0StateToOutcome(state: string | null): SpaceActivityOutcome {
  switch (state) {
    case "Confirmed": return "committed";
    case "Prepared": return "pending_approval";
    case "Authorized": return "approved_unverified";
    case "Dispatched":
    case "OutcomeUnknown": return "outcome_unknown";
    case "Cancelled": return "cancelled";
    case "Reconciled": return "reconciled";
    default: return "outcome_unknown";
  }
}

export const UNKNOWN_ACTOR: SpaceActivityEntry["actor"] = {
  kind: "unknown", actorId: null, botId: null, initiatedByActorId: null, certainty: "unknown",
};

export function actorOf(
  kind: SpaceActivityActorKind,
  certainty: "verified" | "route_inferred" | "unknown",
  actorId: string | null = null,
  extra?: { botId?: string | null; initiatedByActorId?: string | null },
): SpaceActivityEntry["actor"] {
  return { kind, actorId, botId: extra?.botId ?? null, initiatedByActorId: extra?.initiatedByActorId ?? null, certainty };
}

export function actorFromPersistedId(rawActorId: string | null): SpaceActivityEntry["actor"] {
  if (!rawActorId) return UNKNOWN_ACTOR;
  if (rawActorId.startsWith("human:")) return actorOf("human", "verified", rawActorId);
  if (rawActorId.startsWith("bot:") || rawActorId.startsWith("agent:bot:")) {
    const norm = normalizeBotActorId(rawActorId);
    return actorOf("assistant", "verified", norm.actorId, { botId: norm.botId });
  }
  if (rawActorId.startsWith("silan:") || rawActorId.startsWith("agent:")) return actorOf("assistant", "verified", rawActorId);
  if (rawActorId.startsWith("daemon:") || rawActorId.startsWith("system:")) return actorOf("system", "verified", rawActorId);
  return UNKNOWN_ACTOR;
}

export function resolvePersistedEventActor(payload: Record<string, unknown>): SpaceActivityEntry["actor"] | null {
  const aid = str(payload, "actorId");
  const author = str(payload, "author");
  if (author === "silan" || author === "persona") {
    const humanInit = aid?.startsWith("human:") ? aid : null;
    const norm = aid ? normalizeBotActorId(aid) : null;
    return actorOf("assistant", "verified", humanInit ? (author === "silan" ? "silan:brain" : null) : (norm?.actorId ?? aid), {
      botId: norm?.botId ?? null,
      initiatedByActorId: humanInit,
    });
  }
  if (aid) {
    const parsed = actorFromPersistedId(aid);
    if (parsed.kind !== "unknown") return parsed;
  }
  return null;
}

export function withRecordedReason(
  annotations: SpaceActivityLinkedAnnotation[],
  opts: { id: string; text: string | null; actorKind: SpaceActivityActorKind; actorId: string | null; updatedAtMs: number; maxItems: number },
): SpaceActivityLinkedAnnotation[] {
  if (opts.maxItems <= 0 || !opts.text || annotations.length >= opts.maxItems) return annotations;
  return [
    ...annotations,
    {
      kind: "recorded_reason", id: opts.id, label: opts.text, status: null,
      actorKind: opts.actorKind, actorId: opts.actorId, revision: null, sourceRef: null,
      updatedAtMs: opts.updatedAtMs, openEndpoint: null,
    },
  ];
}

export interface ProjectionContext {
  readonly deps: SpaceActivityDeps;
  readonly access: VerifiedSpaceActivityAccess;
  readonly lookups: SpaceActivityLookups;
  readonly sanitizer: SpaceActivitySanitizer;
  readonly event: DaemonEvent;
  readonly includeArchived: boolean;
  readonly includeAnnotations: boolean;
  readonly labelMax: number;
  readonly maxAnns: number;
}

export function makeEntry(
  ctx: ProjectionContext,
  spec: {
    category: SpaceActivityCategory;
    outcome: SpaceActivityOutcome;
    actor: SpaceActivityEntry["actor"];
    target: {
      kind: string; id: string; label?: string | null; observedVersion?: string | null;
      currentVersion?: string | null; currentState?: string | null; superseded?: boolean; openEndpoint?: string | null;
    };
    runRef?: Partial<SpaceActivityEntry["runRef"]>;
    verifiedStores: string[];
    linkedAnnotations?: SpaceActivityLinkedAnnotation[];
  },
): SpaceActivityEntry {
  return {
    entryId: `ev:${ctx.event.cursor}`,
    cursor: ctx.event.cursor,
    occurredAtMs: ctx.event.timestampMs,
    authorityEpoch: ctx.event.authorityEpoch,
    category: spec.category,
    action: ctx.event.type,
    outcome: spec.outcome,
    actor: spec.actor,
    target: {
      kind: spec.target.kind, id: spec.target.id, label: spec.target.label ?? null,
      observedVersion: spec.target.observedVersion ?? null, currentVersion: spec.target.currentVersion ?? null,
      currentState: spec.target.currentState ?? null, superseded: spec.target.superseded ?? false,
      openEndpoint: spec.target.openEndpoint ?? null,
    },
    runRef: {
      runId: spec.runRef?.runId ?? null, batchId: spec.runRef?.batchId ?? null,
      fiberId: spec.runRef?.fiberId ?? null, effectId: spec.runRef?.effectId ?? null,
    },
    evidence: {
      sourceKind: "daemon_event_verified",
      verifiedStores: spec.verifiedStores,
      evidenceRole: "episodic_operation_trace",
      notLongTermPreference: true,
    },
    linkedAnnotations: ctx.includeAnnotations ? (spec.linkedAnnotations ?? []) : [],
  };
}
