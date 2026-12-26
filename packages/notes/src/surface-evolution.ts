import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { CompartmentIdSchema, IdSchema, SpaceIdSchema } from "../../contracts/src/common.ts";
import {
  evaluateSafeSurfaceFormula, isForbiddenSurfaceIdentifier, SurfaceDataBindingSchema,
  SurfaceSpecV1Schema, surfaceSpecToCleanMarkdown, validateSafeSurfaceFormula,
  type SurfaceDataBinding, type SurfaceDataBindingFilter, type SurfaceSpecV1,
} from "../../contracts/src/v055-surface.ts";
import {
  EvaluateSurfaceBindingResultSchema, PersonalSoftwareArtifactLayersSchema,
  PersonalSoftwareHistoricalRecordSchema, ResolveSurfaceRuleEvolutionResultSchema,
  SavePersonalAppRecordBodySchema, SurfaceRuleEvolutionPreviewSchema, SurfaceRuleEvolutionProposalSchema,
  type EvaluateSurfaceBindingResult, type PersonalSoftwareArtifactLayers,
  type PersonalSoftwareHistoricalRecord, type PersonalSoftwareParamMap, type PersonalSoftwareScalar,
  type ResolveSurfaceRuleEvolutionResult, type SavePersonalAppRecordBody,
  type SurfaceRuleEvolutionPreview, type SurfaceRuleEvolutionProposal,
} from "../../contracts/src/v056-personal-software.ts";
import { mapCanvasDocument, rebuildCanvasFtsInTx, type CanvasEdgeRow, type CanvasNodeRow, type CanvasRow } from "./canvas-schema.ts";
import { loadNoteDocumentFromDb } from "./mounts.ts";
import { HumanBlockProtectedError, NoteBoundaryError, NoteNotFoundError, NoteValidationError, RevisionConflictError } from "./types.ts";

// ============================================================================
// Silan v0.5.6 BE-W3-B: C1 Personal Software Evolution Engine & Read-Only Bindings
// Zero-eval AST math, 3-layer separation (Rule x Human Overrides x Frozen Records),
// zero-privilege-escalation rule evolution, and 0-byte compartment forget cleanup.
// ============================================================================

interface SurfaceAppMetaRow {
  canvas_id: string; node_id: string; space_id: string; compartment_id: string;
  rule_version: number; manual_overrides_json: string;
  locked_by_actor_id: string | null; locked_at_ms: number | null; updated_at_ms: number;
}
interface SurfaceAppRecordRow {
  record_id: string; canvas_id: string; node_id: string; space_id: string; compartment_id: string;
  label: string; rule_version_used: number; inputs_snapshot_json: string; derived_outputs_json: string;
  manual_overrides_snapshot_json: string; note: string | null; saved_by_actor_id: string; saved_at_ms: number;
}

export function personalSoftwareTableExists(db: DatabaseSync, tableName: string): boolean {
  return db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(tableName) !== undefined;
}

export function runPersonalSoftwareTx<T>(db: DatabaseSync, spName: string, fn: () => T): T {
  if (db.isTransaction) {
    db.exec(`SAVEPOINT ${spName}`);
    try { const out = fn(); db.exec(`RELEASE SAVEPOINT ${spName}`); return out; }
    catch (err) { try { db.exec(`ROLLBACK TO SAVEPOINT ${spName}; RELEASE SAVEPOINT ${spName}`); } catch { /* preserve */ } throw err; }
  }
  db.exec("BEGIN IMMEDIATE");
  try { const out = fn(); db.exec("COMMIT"); return out; }
  catch (err) { db.exec("ROLLBACK"); throw err; }
}

export function initPersonalSoftwareSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS surface_app_meta (
      canvas_id TEXT NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL, space_id TEXT NOT NULL, compartment_id TEXT NOT NULL,
      rule_version INTEGER NOT NULL DEFAULT 1 CHECK(rule_version >= 1),
      manual_overrides_json TEXT NOT NULL DEFAULT '{}',
      locked_by_actor_id TEXT, locked_at_ms INTEGER, updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (canvas_id, node_id)
    );
    CREATE INDEX IF NOT EXISTS idx_surface_app_meta_cmp ON surface_app_meta(compartment_id);
    CREATE TABLE IF NOT EXISTS surface_app_records (
      record_id TEXT PRIMARY KEY,
      canvas_id TEXT NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL, space_id TEXT NOT NULL, compartment_id TEXT NOT NULL,
      label TEXT NOT NULL, rule_version_used INTEGER NOT NULL CHECK(rule_version_used >= 1),
      inputs_snapshot_json TEXT NOT NULL, derived_outputs_json TEXT NOT NULL,
      manual_overrides_snapshot_json TEXT NOT NULL DEFAULT '{}',
      note TEXT, saved_by_actor_id TEXT NOT NULL, saved_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_surface_app_records_node ON surface_app_records(canvas_id, node_id, saved_at_ms ASC, record_id ASC);
    CREATE INDEX IF NOT EXISTS idx_surface_app_records_cmp ON surface_app_records(compartment_id);
    CREATE TABLE IF NOT EXISTS today_pinned_widgets (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0 CHECK(position >= 0),
      space_id TEXT NOT NULL, compartment_id TEXT NOT NULL, source_compartment_id TEXT NOT NULL,
      canvas_id TEXT, note_id TEXT, node_id TEXT, surface_spec_json TEXT NOT NULL, binding_json TEXT,
      pinned_by_actor_id TEXT NOT NULL, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_today_pinned_widgets_pos ON today_pinned_widgets(position ASC, created_at_ms ASC, id ASC);
    CREATE INDEX IF NOT EXISTS idx_today_pinned_widgets_cmp ON today_pinned_widgets(compartment_id);
    CREATE INDEX IF NOT EXISTS idx_today_pinned_widgets_src_cmp ON today_pinned_widgets(source_compartment_id);
  `);
}

export function purgeCompartmentPersonalSoftwareInTx(
  db: DatabaseSync,
  compartmentId: string,
): { deletedRecords: number; deletedMeta: number; deletedTodayWidgets: number } {
  const validCmp = CompartmentIdSchema.parse(compartmentId);
  const deletedRecords = personalSoftwareTableExists(db, "surface_app_records")
    ? Number(db.prepare(`DELETE FROM surface_app_records WHERE compartment_id = ?`).run(validCmp).changes) : 0;
  const deletedMeta = personalSoftwareTableExists(db, "surface_app_meta")
    ? Number(db.prepare(`DELETE FROM surface_app_meta WHERE compartment_id = ?`).run(validCmp).changes) : 0;
  const deletedTodayWidgets = personalSoftwareTableExists(db, "today_pinned_widgets")
    ? Number(db.prepare(`DELETE FROM today_pinned_widgets WHERE compartment_id = ? OR source_compartment_id = ?`).run(validCmp, validCmp).changes) : 0;
  return { deletedRecords, deletedMeta, deletedTodayWidgets };
}

export function deleteCanvasPersonalSoftwareInTx(db: DatabaseSync, canvasId: string): void {
  for (const tbl of ["surface_app_records", "surface_app_meta", "today_pinned_widgets"] as const) {
    if (personalSoftwareTableExists(db, tbl)) db.prepare(`DELETE FROM ${tbl} WHERE canvas_id = ?`).run(canvasId);
  }
}

export function deleteNoteTodayWidgetsInTx(db: DatabaseSync, noteId: string): void {
  if (personalSoftwareTableExists(db, "today_pinned_widgets")) {
    db.prepare(`DELETE FROM today_pinned_widgets WHERE note_id = ?`).run(noteId);
  }
}

function sanitizeParamMap(raw: unknown): PersonalSoftwareParamMap {
  const out: Record<string, PersonalSoftwareScalar> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (isForbiddenSurfaceIdentifier(k)) continue;
    if ((typeof v === "number" && Number.isFinite(v)) || typeof v === "string" || typeof v === "boolean" || v === null) out[k] = v;
  }
  return out;
}

function mapRecordRow(row: SurfaceAppRecordRow): PersonalSoftwareHistoricalRecord {
  return PersonalSoftwareHistoricalRecordSchema.parse({
    recordId: row.record_id, label: row.label, ruleVersionUsed: row.rule_version_used,
    inputsSnapshot: sanitizeParamMap(JSON.parse(row.inputs_snapshot_json)),
    derivedOutputs: JSON.parse(row.derived_outputs_json) as Record<string, number | null>,
    manualOverridesSnapshot: sanitizeParamMap(JSON.parse(row.manual_overrides_snapshot_json)),
    immutable: true, ...(row.note ? { note: row.note } : {}),
    savedByActorId: row.saved_by_actor_id, savedAtMs: row.saved_at_ms,
  });
}

function upsertSurfaceAppMetaInTx(
  db: DatabaseSync,
  p: { canvasId: string; nodeId: string; spaceId: string; compartmentId: string; ruleVersion: number; manualOverrides: PersonalSoftwareParamMap; lockedByActorId: string | null; lockedAtMs: number | null; now: number },
): void {
  db.prepare(
    `INSERT INTO surface_app_meta(canvas_id, node_id, space_id, compartment_id, rule_version, manual_overrides_json, locked_by_actor_id, locked_at_ms, updated_at_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(canvas_id, node_id) DO UPDATE SET
       rule_version = excluded.rule_version, manual_overrides_json = excluded.manual_overrides_json,
       locked_by_actor_id = COALESCE(surface_app_meta.locked_by_actor_id, excluded.locked_by_actor_id),
       locked_at_ms = COALESCE(surface_app_meta.locked_at_ms, excluded.locked_at_ms), updated_at_ms = excluded.updated_at_ms`,
  ).run(p.canvasId, p.nodeId, p.spaceId, p.compartmentId, p.ruleVersion, JSON.stringify(p.manualOverrides), p.lockedByActorId, p.lockedAtMs, p.now);
}

function loadSurfaceNodeContext(db: DatabaseSync, canvasId: string, nodeId: string, expectedSpaceId?: string) {
  const validCanvasId = IdSchema.parse(canvasId);
  const validNodeId = IdSchema.parse(nodeId);
  const canvasRow = db.prepare(`SELECT * FROM canvases WHERE id = ?`).get(validCanvasId) as CanvasRow | undefined;
  if (!canvasRow) throw new NoteNotFoundError(validCanvasId);
  if (expectedSpaceId !== undefined && canvasRow.space_id !== expectedSpaceId) {
    throw new NoteBoundaryError(validCanvasId, expectedSpaceId, canvasRow.space_id);
  }
  const nodeRow = db.prepare(`SELECT * FROM canvas_nodes WHERE canvas_id = ? AND id = ?`).get(validCanvasId, validNodeId) as CanvasNodeRow | undefined;
  if (!nodeRow) throw new NoteNotFoundError(`${validCanvasId}:${validNodeId}`);
  if (!nodeRow.surface_spec_json) throw new NoteValidationError(`Canvas node '${validNodeId}' does not contain a SurfaceSpecV1`);
  const spec = SurfaceSpecV1Schema.parse(JSON.parse(nodeRow.surface_spec_json));
  const metaRow = personalSoftwareTableExists(db, "surface_app_meta")
    ? (db.prepare(`SELECT * FROM surface_app_meta WHERE canvas_id = ? AND node_id = ?`).get(validCanvasId, validNodeId) as SurfaceAppMetaRow | undefined)
    : undefined;
  const metaOverrides = metaRow ? sanitizeParamMap(JSON.parse(metaRow.manual_overrides_json)) : {};
  const stateOverrides = nodeRow.author === "user" && spec.state ? sanitizeParamMap(spec.state) : {};
  const manualOverrides: PersonalSoftwareParamMap = metaRow
    ? nodeRow.author === "user" && nodeRow.updated_at_ms > metaRow.updated_at_ms
      ? { ...metaOverrides, ...stateOverrides }
      : metaOverrides
    : stateOverrides;
  return { canvasRow, nodeRow, spec, metaRow, ruleVersion: metaRow?.rule_version ?? 1, manualOverrides };
}

function evaluateParameterTuner(
  spec: SurfaceSpecV1,
  manualOverrides: Readonly<PersonalSoftwareParamMap>,
  extraOverrides?: Readonly<PersonalSoftwareParamMap>,
  opts?: { manualOverridesWin?: boolean },
): { inputsSnapshot: PersonalSoftwareParamMap; derivedOutputs: Record<string, number | null> } {
  if (spec.primitive.kind !== "parameter_tuner") {
    throw new NoteValidationError(`Surface '${spec.id}' must use 'parameter_tuner' primitive for formula evaluation`);
  }
  const numericVars: Record<string, number> = Object.create(null) as Record<string, number>;
  const inputsSnapshot: PersonalSoftwareParamMap = {};
  for (const inp of spec.primitive.inputs) {
    let val = inp.value;
    const clampVal = (c: unknown) => typeof c === "number" && Number.isFinite(c) ? Math.min(inp.max, Math.max(inp.min, c)) : val;
    if (spec.state && Object.prototype.hasOwnProperty.call(spec.state, inp.id)) val = clampVal(spec.state[inp.id]);
    if (opts?.manualOverridesWin) {
      if (extraOverrides && Object.prototype.hasOwnProperty.call(extraOverrides, inp.id)) val = clampVal(extraOverrides[inp.id]);
      if (Object.prototype.hasOwnProperty.call(manualOverrides, inp.id)) val = clampVal(manualOverrides[inp.id]);
    } else {
      if (Object.prototype.hasOwnProperty.call(manualOverrides, inp.id)) val = clampVal(manualOverrides[inp.id]);
      if (extraOverrides && Object.prototype.hasOwnProperty.call(extraOverrides, inp.id)) val = clampVal(extraOverrides[inp.id]);
    }
    numericVars[inp.id] = val;
    inputsSnapshot[inp.id] = val;
  }
  const derivedOutputs: Record<string, number | null> = {};
  for (const der of spec.primitive.derived) {
    const raw = evaluateSafeSurfaceFormula(der.formula, numericVars);
    derivedOutputs[der.id] = raw === null ? null : der.precision !== undefined ? Number(raw.toFixed(der.precision)) : raw;
  }
  return { inputsSnapshot, derivedOutputs };
}

function buildProposedSurfaceSpec(
  currentSpec: SurfaceSpecV1,
  proposal: SurfaceRuleEvolutionProposal,
  manualOverrides: Readonly<PersonalSoftwareParamMap>,
  activeInputValues?: Readonly<PersonalSoftwareParamMap>,
): SurfaceSpecV1 {
  if (currentSpec.primitive.kind !== "parameter_tuner") {
    throw new NoteValidationError("Rule evolution requires 'parameter_tuner' surface primitive");
  }
  const inputsById = new Map(currentSpec.primitive.inputs.map((inp) => [inp.id, inp]));
  const orderedInputIds = currentSpec.primitive.inputs.map((inp) => inp.id);
  for (const addInp of proposal.addInputs) {
    if (Object.prototype.hasOwnProperty.call(manualOverrides, addInp.id)) {
      const locked = manualOverrides[addInp.id];
      if (typeof locked === "number" && (locked < addInp.min || locked > addInp.max)) {
        throw new NoteValidationError(`Rule evolution range [${addInp.min}, ${addInp.max}] would clamp human-locked parameter '${addInp.id}' (${locked})`);
      }
    }
    if (!inputsById.has(addInp.id)) orderedInputIds.push(addInp.id);
    inputsById.set(addInp.id, addInp);
  }
  const mergedInputs = orderedInputIds.map((id) => inputsById.get(id)!);
  const allowedInputIds = new Set(mergedInputs.map((inp) => inp.id));

  const derivedById = new Map(currentSpec.primitive.derived.map((d) => [d.id, d]));
  const orderedDerivedIds = currentSpec.primitive.derived.map((d) => d.id);
  for (const upd of proposal.updateDerived) {
    if (allowedInputIds.has(upd.id)) throw new NoteValidationError(`Derived id '${upd.id}' collides with input identifier`);
    if (!derivedById.has(upd.id)) orderedDerivedIds.push(upd.id);
    derivedById.set(upd.id, upd);
  }
  const mergedDerived = orderedDerivedIds.map((id) => derivedById.get(id)!);
  for (const der of mergedDerived) {
    const check = validateSafeSurfaceFormula(der.formula, allowedInputIds);
    if (!check.ok) throw new NoteValidationError(`Unsafe or invalid formula for '${der.id}': ${check.error}`);
  }
  const nextState: Record<string, PersonalSoftwareScalar | string[]> = {
    ...(currentSpec.state ?? {}), ...(activeInputValues ?? {}), ...manualOverrides,
  };
  return SurfaceSpecV1Schema.parse({
    ...currentSpec,
    primitive: { kind: "parameter_tuner", inputs: mergedInputs, derived: mergedDerived },
    ...(Object.keys(nextState).length > 0 ? { state: nextState } : {}),
  });
}

export function listPersonalAppRecordsInDb(db: DatabaseSync, canvasId: string, nodeId: string, opts?: { spaceId?: string }): PersonalSoftwareHistoricalRecord[] {
  loadSurfaceNodeContext(db, canvasId, nodeId, opts?.spaceId);
  if (!personalSoftwareTableExists(db, "surface_app_records")) return [];
  const rows = db
    .prepare(`SELECT * FROM surface_app_records WHERE canvas_id = ? AND node_id = ? ORDER BY saved_at_ms ASC, record_id ASC`)
    .all(canvasId, nodeId) as unknown as SurfaceAppRecordRow[];
  return rows.map(mapRecordRow);
}

export function getPersonalAppLayersInDb(db: DatabaseSync, canvasId: string, nodeId: string, opts?: { spaceId?: string }): PersonalSoftwareArtifactLayers {
  const ctx = loadSurfaceNodeContext(db, canvasId, nodeId, opts?.spaceId);
  const records = listPersonalAppRecordsInDb(db, canvasId, nodeId, opts);
  const prim = ctx.spec.primitive;
  return PersonalSoftwareArtifactLayersSchema.parse({
    version: 1, artifactId: ctx.spec.id, spaceId: ctx.canvasRow.space_id, canvasId: ctx.canvasRow.id, nodeId: ctx.nodeRow.id,
    ruleLayer: {
      ruleVersion: ctx.ruleVersion,
      extraInputs: prim.kind === "parameter_tuner" ? prim.inputs : [],
      derivedFormulas: prim.kind === "parameter_tuner" ? prim.derived : [],
      privilegeDelta: "none", grantedNewCapabilities: [],
      updatedAtMs: ctx.metaRow?.updated_at_ms ?? ctx.nodeRow.updated_at_ms,
    },
    humanOverrideLayer: {
      manualOverrides: ctx.manualOverrides, lockedByHuman: true,
      ...(ctx.metaRow?.locked_by_actor_id ? { lockedByActorId: ctx.metaRow.locked_by_actor_id } : ctx.nodeRow.author === "user" ? { lockedByActorId: ctx.nodeRow.actor_id } : {}),
      ...(ctx.metaRow?.locked_at_ms != null ? { lockedAtMs: ctx.metaRow.locked_at_ms } : ctx.nodeRow.author === "user" ? { lockedAtMs: ctx.nodeRow.updated_at_ms } : {}),
    },
    historicalRecordsLayer: { records },
  });
}

export interface SavePersonalAppRecordInput extends SavePersonalAppRecordBody {
  canvasId: string; nodeId: string; spaceId?: string; actorId: string; isHuman?: boolean; nowMs?: number;
}

export function savePersonalAppRecordInDb(db: DatabaseSync, input: SavePersonalAppRecordInput, nowMs: () => number): PersonalSoftwareHistoricalRecord {
  const body = SavePersonalAppRecordBodySchema.parse({
    ...(input.recordId !== undefined ? { recordId: input.recordId } : {}), label: input.label,
    ...(input.inputOverrides !== undefined ? { inputOverrides: input.inputOverrides } : {}),
    ...(input.lockManualOverrides !== undefined ? { lockManualOverrides: input.lockManualOverrides } : {}),
    ...(input.note !== undefined ? { note: input.note } : {}),
  });
  const actorId = IdSchema.parse(input.actorId);
  const now = input.nowMs ?? nowMs();

  return runPersonalSoftwareTx(db, "silan_save_app_record", () => {
    initPersonalSoftwareSchema(db);
    const ctx = loadSurfaceNodeContext(db, input.canvasId, input.nodeId, input.spaceId);
    const recordId = body.recordId ?? `rec_${crypto.randomUUID().slice(0, 12)}`;
    if (db.prepare(`SELECT record_id FROM surface_app_records WHERE record_id = ?`).get(recordId)) {
      throw new NoteValidationError(`DuplicateRecordId: record '${recordId}' already exists`);
    }
    const nextManualOverrides: PersonalSoftwareParamMap =
      body.lockManualOverrides && input.isHuman && body.inputOverrides
        ? { ...ctx.manualOverrides, ...body.inputOverrides } : ctx.manualOverrides;
    const { inputsSnapshot, derivedOutputs } = evaluateParameterTuner(ctx.spec, nextManualOverrides, body.inputOverrides);

    if (Object.keys(nextManualOverrides).length > 0 || ctx.metaRow) {
      upsertSurfaceAppMetaInTx(db, {
        canvasId: ctx.canvasRow.id, nodeId: ctx.nodeRow.id, spaceId: ctx.canvasRow.space_id,
        compartmentId: ctx.canvasRow.compartment_id, ruleVersion: ctx.ruleVersion, manualOverrides: nextManualOverrides,
        lockedByActorId: input.isHuman ? actorId : (ctx.metaRow?.locked_by_actor_id ?? null),
        lockedAtMs: input.isHuman ? now : (ctx.metaRow?.locked_at_ms ?? null), now,
      });
    }
    db.prepare(
      `INSERT INTO surface_app_records(record_id, canvas_id, node_id, space_id, compartment_id, label, rule_version_used, inputs_snapshot_json, derived_outputs_json, manual_overrides_snapshot_json, note, saved_by_actor_id, saved_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      recordId, ctx.canvasRow.id, ctx.nodeRow.id, ctx.canvasRow.space_id, ctx.canvasRow.compartment_id, body.label,
      ctx.ruleVersion, JSON.stringify(inputsSnapshot), JSON.stringify(derivedOutputs),
      JSON.stringify(nextManualOverrides), body.note ?? null, actorId, now,
    );
    return mapRecordRow(db.prepare(`SELECT * FROM surface_app_records WHERE record_id = ?`).get(recordId) as unknown as SurfaceAppRecordRow);
  });
}

export interface PreviewRuleEvolutionInput {
  canvasId: string; nodeId: string; spaceId?: string;
  proposal: SurfaceRuleEvolutionProposal; activeInputValues?: PersonalSoftwareParamMap;
}

export function previewRuleEvolutionInDb(db: DatabaseSync, input: PreviewRuleEvolutionInput): SurfaceRuleEvolutionPreview {
  const proposal = SurfaceRuleEvolutionProposalSchema.parse(input.proposal);
  const ctx = loadSurfaceNodeContext(db, input.canvasId, input.nodeId, input.spaceId);
  const historicalRecords = listPersonalAppRecordsInDb(db, input.canvasId, input.nodeId, { spaceId: input.spaceId });
  const beforeEval = evaluateParameterTuner(ctx.spec, ctx.manualOverrides, input.activeInputValues, { manualOverridesWin: true });
  const previewSpec = buildProposedSurfaceSpec(ctx.spec, proposal, ctx.manualOverrides, input.activeInputValues);
  const afterEval = evaluateParameterTuner(previewSpec, ctx.manualOverrides, input.activeInputValues, { manualOverridesWin: true });
  const proposedRuleVersion = ctx.ruleVersion + 1;

  return SurfaceRuleEvolutionPreviewSchema.parse({
    proposalId: proposal.proposalId ?? `prop_${crypto.randomUUID().slice(0, 12)}`,
    canvasId: ctx.canvasRow.id, nodeId: ctx.nodeRow.id,
    currentRuleVersion: ctx.ruleVersion, proposedRuleVersion,
    privilegeDelta: "none", grantedNewCapabilities: [],
    preservedHumanOverrides: ctx.manualOverrides,
    untouchedHistoricalRecordIds: historicalRecords.map((r) => r.recordId),
    activeBeforeOutputs: beforeEval.derivedOutputs, activeAfterOutputs: afterEval.derivedOutputs,
    previewSpec,
    previewMarkdown: surfaceSpecToCleanMarkdown(previewSpec, {
      ruleVersion: proposedRuleVersion, manualOverrides: ctx.manualOverrides, historicalRecords,
    }),
    persistedToDisk: false,
  });
}

export interface ResolveRuleEvolutionInput {
  canvasId: string; nodeId: string; spaceId?: string; decision: "adopt" | "reject";
  proposal: SurfaceRuleEvolutionProposal; applyToActiveRecord?: boolean; activeRecordLabel?: string;
  activeInputValues?: PersonalSoftwareParamMap; baseRevision?: number; actorId: string; isHuman: boolean; nowMs?: number;
}

export function resolveRuleEvolutionInDb(db: DatabaseSync, input: ResolveRuleEvolutionInput, nowMs: () => number): ResolveSurfaceRuleEvolutionResult {
  if (!input.isHuman) {
    throw new HumanBlockProtectedError({
      noteId: input.canvasId, blockId: input.nodeId, attemptedBy: "silan", actualRevision: 1,
      conflicts: [{ blockId: input.nodeId, kind: "human_protected", currentAuthor: "user", reason: "Resolving surface rule evolution requires explicit human approval" }],
    });
  }
  const actorId = IdSchema.parse(input.actorId);
  const proposal = SurfaceRuleEvolutionProposalSchema.parse(input.proposal);
  const now = input.nowMs ?? nowMs();

  return runPersonalSoftwareTx(db, "silan_resolve_rule_evolution", () => {
    initPersonalSoftwareSchema(db);
    const ctx = loadSurfaceNodeContext(db, input.canvasId, input.nodeId, input.spaceId);
    if (input.baseRevision !== undefined && input.baseRevision !== ctx.canvasRow.revision) {
      throw new RevisionConflictError({
        noteId: ctx.canvasRow.id, expectedRevision: input.baseRevision, actualRevision: ctx.canvasRow.revision,
        conflicts: [{ blockId: ctx.nodeRow.id, kind: "revision_stale", reason: `Expected canvas revision ${input.baseRevision}, actual is ${ctx.canvasRow.revision}` }],
      });
    }
    const preview = previewRuleEvolutionInDb(db, {
      canvasId: input.canvasId, nodeId: input.nodeId, spaceId: input.spaceId, proposal, activeInputValues: input.activeInputValues,
    });
    if (input.decision === "reject") {
      return ResolveSurfaceRuleEvolutionResultSchema.parse({
        decision: "reject", applied: false, ruleVersion: ctx.ruleVersion, privilegeDelta: "none", grantedNewCapabilities: [],
        preservedHumanOverrides: ctx.manualOverrides, untouchedHistoricalRecordCount: preview.untouchedHistoricalRecordIds.length,
        activeOutputs: preview.activeBeforeOutputs, updatedSpec: ctx.spec, canvasRevision: ctx.canvasRow.revision, savedActiveRecord: null,
      });
    }

    const nextRevision = ctx.canvasRow.revision + 1;
    const nextRuleVersion = ctx.ruleVersion + 1;
    const nextUpdatedAt = Math.max(ctx.canvasRow.updated_at_ms, now);
    const adoptedSpec = preview.previewSpec;
    const nextText = ctx.nodeRow.type === "text" ? surfaceSpecToCleanMarkdown(adoptedSpec) : ctx.nodeRow.text_content;

    db.prepare(`UPDATE canvas_nodes SET surface_spec_json = ?, text_content = ?, author = 'user', actor_id = ?, node_revision = ?, updated_at_ms = ? WHERE canvas_id = ? AND id = ?`)
      .run(JSON.stringify(adoptedSpec), nextText, actorId, nextRevision, nextUpdatedAt, ctx.canvasRow.id, ctx.nodeRow.id);
    db.prepare(`UPDATE canvases SET revision = ?, updated_at_ms = ? WHERE id = ?`).run(nextRevision, nextUpdatedAt, ctx.canvasRow.id);
    db.prepare(`INSERT INTO canvas_op_log(canvas_id, compartment_id, revision, item_kind, item_id, op_kind, created_at_ms) VALUES (?, ?, ?, 'node', ?, 'upsert', ?)`)
      .run(ctx.canvasRow.id, ctx.canvasRow.compartment_id, nextRevision, ctx.nodeRow.id, nextUpdatedAt);
    upsertSurfaceAppMetaInTx(db, {
      canvasId: ctx.canvasRow.id, nodeId: ctx.nodeRow.id, spaceId: ctx.canvasRow.space_id,
      compartmentId: ctx.canvasRow.compartment_id, ruleVersion: nextRuleVersion, manualOverrides: ctx.manualOverrides,
      lockedByActorId: actorId, lockedAtMs: ctx.metaRow?.locked_at_ms ?? nextUpdatedAt, now: nextUpdatedAt,
    });

    const updatedCanvasRow = db.prepare(`SELECT * FROM canvases WHERE id = ?`).get(ctx.canvasRow.id) as unknown as CanvasRow;
    const nodeRows = db.prepare(`SELECT * FROM canvas_nodes WHERE canvas_id = ? ORDER BY z_index ASC, id ASC`).all(ctx.canvasRow.id) as unknown as CanvasNodeRow[];
    const edgeRows = db.prepare(`SELECT * FROM canvas_edges WHERE canvas_id = ? ORDER BY id ASC`).all(ctx.canvasRow.id) as unknown as CanvasEdgeRow[];
    rebuildCanvasFtsInTx(db, mapCanvasDocument(updatedCanvasRow, nodeRows, edgeRows));

    const effectiveRecordOverrides = input.activeInputValues
      ? { ...input.activeInputValues, ...ctx.manualOverrides }
      : undefined;
    const savedActiveRecord =
      input.applyToActiveRecord !== false && input.activeRecordLabel
        ? savePersonalAppRecordInDb(db, {
            canvasId: ctx.canvasRow.id, nodeId: ctx.nodeRow.id, spaceId: ctx.canvasRow.space_id,
            label: input.activeRecordLabel, inputOverrides: effectiveRecordOverrides, actorId, isHuman: true, nowMs: nextUpdatedAt,
          }, nowMs)
        : null;

    return ResolveSurfaceRuleEvolutionResultSchema.parse({
      decision: "adopt", applied: true, ruleVersion: nextRuleVersion, privilegeDelta: "none", grantedNewCapabilities: [],
      preservedHumanOverrides: ctx.manualOverrides, untouchedHistoricalRecordCount: preview.untouchedHistoricalRecordIds.length,
      activeOutputs: preview.activeAfterOutputs, updatedSpec: adoptedSpec, canvasRevision: nextRevision, savedActiveRecord,
    });
  });
}

export function exportPersonalAppMarkdownInDb(db: DatabaseSync, canvasId: string, nodeId: string, opts?: { spaceId?: string }): string {
  const ctx = loadSurfaceNodeContext(db, canvasId, nodeId, opts?.spaceId);
  const historicalRecords = listPersonalAppRecordsInDb(db, canvasId, nodeId, opts);
  return surfaceSpecToCleanMarkdown(ctx.spec, { ruleVersion: ctx.ruleVersion, manualOverrides: ctx.manualOverrides, historicalRecords });
}

// --- Read-Only Local SurfaceDataBinding Evaluator (Zero JS / Zero Network) ---

type SafeBindingRow = Record<string, string | number | boolean | null | string[]>;

function matchesBindingFilter(row: SafeBindingRow, filter: SurfaceDataBindingFilter): boolean {
  if (isForbiddenSurfaceIdentifier(filter.field)) return false;
  const val = Object.prototype.hasOwnProperty.call(row, filter.field) ? row[filter.field] : undefined;
  switch (filter.op) {
    case "eq": return val === filter.value;
    case "neq": return val !== filter.value;
    case "in": {
      const allowed = filter.value;
      if (!Array.isArray(allowed)) return false;
      if (Array.isArray(val)) return val.some((item) => allowed.includes(item));
      return val !== undefined && val !== null && allowed.includes(String(val));
    }
    case "gte":
      return (typeof val === "number" && typeof filter.value === "number" && val >= filter.value) ||
        (typeof val === "string" && typeof filter.value === "string" && val >= filter.value);
    case "lte":
      return (typeof val === "number" && typeof filter.value === "number" && val <= filter.value) ||
        (typeof val === "string" && typeof filter.value === "string" && val <= filter.value);
    case "contains": {
      if (typeof filter.value !== "string") return false;
      const needle = filter.value.toLowerCase();
      return typeof val === "string" ? val.toLowerCase().includes(needle) : Array.isArray(val) && val.some((s) => s.toLowerCase().includes(needle));
    }
  }
}

function parseMarkdownPipeTable(content: string): SafeBindingRow[] {
  const lines = content.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith("|") && l.endsWith("|"));
  if (lines.length < 2) return [];
  const split = (line: string) => line.slice(1, -1).split("|").map((c) => c.trim());
  const headers = split(lines[0]!).map((h, i) => {
    const clean = h.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || `col_${i}`;
    return isForbiddenSurfaceIdentifier(clean) ? `col_${i}` : clean;
  });
  return lines.slice(/^[\s|:-]+$/.test(lines[1]!) ? 2 : 1).map((line) => {
    const cells = split(line);
    const rec: SafeBindingRow = {};
    headers.forEach((h, idx) => {
      const cell = cells[idx] ?? "";
      const num = cell !== "" && /^-?\d+(?:\.\d+)?$/.test(cell) ? Number(cell) : Number.NaN;
      rec[h] = Number.isFinite(num) ? num : cell;
    });
    return rec;
  });
}

export interface SpaceMemorySummaryItem {
  readonly id: string;
  readonly title?: string;
  readonly summary: string;
  readonly updatedAtMs: number;
  readonly layer?: string;
  readonly scope?: string;
  readonly provenance?: string;
  readonly confidence?: number;
  readonly pinned?: boolean;
  readonly recordedAtMs?: number;
}

export type ResolveSpaceMemorySummaryFn = (
  spaceId: string,
  maxItems: number,
) => readonly SpaceMemorySummaryItem[];

export interface EvaluateReadOnlyBindingInput {
  binding: SurfaceDataBinding; targetSpaceId: string;
  strictCompartmentId?: string | null; excludedCompartmentIds?: readonly string[];
  resolveSpaceMemorySummary?: ResolveSpaceMemorySummaryFn;
  nowMs?: number;
}

export function evaluateReadOnlySurfaceBindingInDb(
  db: DatabaseSync,
  input: EvaluateReadOnlyBindingInput,
  nowMs: () => number,
): EvaluateSurfaceBindingResult {
  const binding = SurfaceDataBindingSchema.parse(input.binding);
  if (binding.readOnly !== true || binding.allowArbitraryJsExpression !== false) {
    throw new NoteValidationError("SurfaceDataBinding must be strictly readOnly and disallow arbitrary JS expressions");
  }
  const targetSpaceId = SpaceIdSchema.parse(input.targetSpaceId);
  if (binding.spaceId !== undefined && binding.spaceId !== targetSpaceId) {
    throw new NoteBoundaryError(binding.source, targetSpaceId, binding.spaceId);
  }
  const excluded = [...new Set(input.excludedCompartmentIds ?? [])];
  const exSql = excluded.length > 0 ? `AND compartment_id NOT IN (${excluded.map(() => "?").join(", ")})` : "";
  const stSql = input.strictCompartmentId ? `AND compartment_id = ?` : "";
  const scopeParams = [...(input.strictCompartmentId ? [input.strictCompartmentId] : []), ...excluded];

  let rows: SafeBindingRow[] = [];
  if (binding.source === "space_notes" || binding.source === "wiki_stats" || binding.source === "today_calendar") {
    const kindFilter = binding.source === "wiki_stats" ? `AND page_kind = 'wiki'` : binding.source === "today_calendar" ? `AND page_kind = 'daily'` : "";
    const noteRows = db
      .prepare(`SELECT id, title, revision, page_kind, wiki_status, daily_date, canonical_slug, tags_json, created_at_ms, updated_at_ms FROM notes WHERE space_id = ? ${kindFilter} ${stSql} ${exSql} ORDER BY updated_at_ms DESC, id ASC LIMIT 500`)
      .all(targetSpaceId, ...scopeParams) as Array<Record<string, unknown>>;
    rows = noteRows.map((r) => ({
      id: String(r.id), title: String(r.title), revision: Number(r.revision),
      pageKind: String(r.page_kind ?? "standard"), wikiStatus: String(r.wiki_status ?? "active"),
      dailyDate: r.daily_date == null ? null : String(r.daily_date), canonicalSlug: r.canonical_slug == null ? null : String(r.canonical_slug),
      tags: JSON.parse(String(r.tags_json ?? "[]")) as string[], createdAtMs: Number(r.created_at_ms), updatedAtMs: Number(r.updated_at_ms),
    }));
  } else if (binding.source === "note_table") {
    if (!binding.noteId) throw new NoteValidationError("SurfaceDataBinding source 'note_table' requires 'noteId'");
    const note = loadNoteDocumentFromDb(db, binding.noteId, targetSpaceId);
    if (!note || excluded.includes(note.compartmentId)) throw new NoteNotFoundError(binding.noteId);
    if (input.strictCompartmentId && note.compartmentId !== input.strictCompartmentId) throw new NoteBoundaryError(binding.noteId, targetSpaceId, note.spaceId);
    for (const blk of note.blocks) {
      if (blk.kind === "table") rows.push(...parseMarkdownPipeTable(blk.content));
      else if (blk.kind === "surface") {
        try {
          const parsedSpec = SurfaceSpecV1Schema.safeParse(JSON.parse(blk.content));
          if (parsedSpec.success && parsedSpec.data.primitive.kind === "structured_table") {
            for (const tr of parsedSpec.data.primitive.rows) rows.push(sanitizeParamMap(tr));
          }
        } catch { /* ignore */ }
      }
    }
  } else if (binding.source === "commitments" && personalSoftwareTableExists(db, "commitments")) {
    const cmRows = db
      .prepare(`SELECT id, title, direction, status, due_at_ms, created_at_ms, updated_at_ms FROM commitments WHERE space_id = ? ${stSql} ${exSql} ORDER BY updated_at_ms DESC, id ASC LIMIT 500`)
      .all(targetSpaceId, ...scopeParams) as Array<Record<string, unknown>>;
    rows = cmRows.map((r) => ({
      id: String(r.id), title: String(r.title), direction: String(r.direction), status: String(r.status),
      dueAtMs: r.due_at_ms == null ? null : Number(r.due_at_ms), createdAtMs: Number(r.created_at_ms), updatedAtMs: Number(r.updated_at_ms),
    }));
  } else if (binding.source === "space_memory_summary") {
    if (input.resolveSpaceMemorySummary) {
      const fetchLimit = binding.filters?.length || binding.sortBy ? 500 : Math.min(100, Math.max(1, binding.limit ?? 50));
      const memItems = input.resolveSpaceMemorySummary(targetSpaceId, fetchLimit);
      rows = memItems.map((item) => ({
        id: String(item.id).slice(0, 1000),
        ...(item.title !== undefined ? { title: String(item.title).slice(0, 1000) } : {}),
        summary: String(item.summary).slice(0, 1000),
        updatedAtMs: Number(item.updatedAtMs),
        ...(item.layer !== undefined ? { layer: String(item.layer).slice(0, 1000) } : {}),
        ...(item.scope !== undefined ? { scope: String(item.scope).slice(0, 1000) } : {}),
        ...(item.provenance !== undefined ? { provenance: String(item.provenance).slice(0, 1000) } : {}),
        ...(typeof item.confidence === "number" && Number.isFinite(item.confidence) ? { confidence: item.confidence } : {}),
        ...(typeof item.pinned === "boolean" ? { pinned: item.pinned } : {}),
        ...(typeof item.recordedAtMs === "number" && Number.isFinite(item.recordedAtMs) ? { recordedAtMs: item.recordedAtMs } : {}),
      }));
    } else {
      rows = [];
    }
  }

  const filters = binding.filters ?? [];
  const filtered = filters.length > 0 ? rows.filter((row) => filters.every((f) => matchesBindingFilter(row, f))) : rows;
  const sorted = [...filtered];
  if (binding.sortBy && !isForbiddenSurfaceIdentifier(binding.sortBy.field)) {
    const { field, direction } = binding.sortBy;
    const mul = direction === "desc" ? -1 : 1;
    sorted.sort((a, b) => {
      const av = Object.prototype.hasOwnProperty.call(a, field) ? a[field] : null;
      const bv = Object.prototype.hasOwnProperty.call(b, field) ? b[field] : null;
      if (av === bv) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      return typeof av === "number" && typeof bv === "number" ? (av - bv) * mul : String(av).localeCompare(String(bv)) * mul;
    });
  }
  const items = sorted.slice(0, Math.min(100, Math.max(1, binding.limit ?? 50)));
  return EvaluateSurfaceBindingResultSchema.parse({
    source: binding.source, spaceId: targetSpaceId, readOnly: true, allowArbitraryJsExpression: false,
    totalMatched: filtered.length, returnedCount: items.length, items, evaluatedAtMs: input.nowMs ?? nowMs(),
  });
}

export const savePersonalAppRecord = savePersonalAppRecordInDb;
export const previewRuleEvolutionProposal = previewRuleEvolutionInDb;
export const resolveRuleEvolutionProposal = resolveRuleEvolutionInDb;
export const evaluateReadOnlySurfaceBinding = evaluateReadOnlySurfaceBindingInDb;
