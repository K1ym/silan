import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { estimateMemoryTokens, runStrictWalTruncateAndVacuum } from "../../../../packages/memory/src/index.ts";
import { assertSafeArtifactSegment } from "../../../../packages/ports/src/effects/artifact-purge.ts";

export const ACTIVE_WORK_TARGET_KINDS = ["note", "file", "artifact", "external"] as const;
export type ActiveWorkTargetKind = (typeof ACTIVE_WORK_TARGET_KINDS)[number];

export const ACTIVE_WORK_EXECUTORS = ["s2", "pi", "codex", "claude_cli", "acp", "antigravity"] as const;
export type ActiveWorkExecutor = (typeof ACTIVE_WORK_EXECUTORS)[number];

export const ACTIVE_WORK_TAIL_MAX_TOKENS = 500;
const MAX_TOUCHED_TARGETS = 32;
const MAX_ACTIVE_CONSTRAINTS = 24;
const MAX_OPEN_QUESTIONS = 16;

export const ActiveWorkTouchedTargetSchema = z
  .object({
    kind: z.enum(ACTIVE_WORK_TARGET_KINDS),
    ref: z.string().trim().min(1).max(256),
    revision: z.union([z.number().int(), z.string().trim().min(1).max(128)]).optional(),
    note: z.string().trim().min(1).max(240).optional(),
  })
  .strict();
export type ActiveWorkTouchedTarget = z.infer<typeof ActiveWorkTouchedTargetSchema>;

export const ActiveWorkStateSchema = z
  .object({
    spaceId: z.string().min(1).max(128),
    conversationId: z.string().min(1).max(128),
    compartmentId: z.string().min(1).max(128),
    currentGoal: z.string().max(1000),
    touchedTargets: z.array(ActiveWorkTouchedTargetSchema).max(MAX_TOUCHED_TARGETS),
    activeConstraints: z.array(z.string().trim().min(1).max(400)).max(MAX_ACTIVE_CONSTRAINTS),
    openQuestions: z.array(z.string().trim().min(1).max(400)).max(MAX_OPEN_QUESTIONS),
    lastExecutor: z.enum(ACTIVE_WORK_EXECUTORS).optional(),
    updatedAtMs: z.number().int().nonnegative(),
  })
  .strict();
export type ActiveWorkState = z.infer<typeof ActiveWorkStateSchema>;

export interface UpsertActiveWorkInput {
  readonly spaceId: string;
  readonly conversationId: string;
  readonly compartmentId: string;
  readonly currentGoal: string;
  readonly touchedTargets?: readonly ActiveWorkTouchedTarget[];
  readonly activeConstraints?: readonly string[];
  readonly openQuestions?: readonly string[];
  readonly lastExecutor?: ActiveWorkExecutor;
  readonly updatedAtMs?: number;
}

export interface ActiveWorkDeltaInput {
  readonly spaceId: string;
  readonly conversationId: string;
  readonly compartmentId: string;
  readonly currentGoal?: string;
  readonly addTouchedTargets?: readonly ActiveWorkTouchedTarget[];
  readonly removeTargetRefs?: readonly string[];
  readonly addConstraints?: readonly string[];
  readonly removeConstraints?: readonly string[];
  readonly addOpenQuestions?: readonly string[];
  readonly resolveOpenQuestions?: readonly string[];
  readonly lastExecutor?: ActiveWorkExecutor;
  readonly updatedAtMs?: number;
}

export interface FormatActiveWorkOptions {
  readonly maxTokens?: number;
}

interface ActiveWorkRow {
  space_id: string;
  conversation_id: string;
  compartment_id: string;
  current_goal: string;
  touched_targets_json: string;
  active_constraints_json: string;
  open_questions_json: string;
  last_executor: ActiveWorkExecutor | null;
  created_at_ms: number;
  updated_at_ms: number;
}

function normalizeSingleLine(text: string): string {
  return text.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
}

function sanitizeStringList(items: readonly string[] | undefined, maxItems: number, maxLen: number): string[] {
  if (!items || items.length === 0) return [];
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const clean = normalizeSingleLine(raw).slice(0, maxLen);
    if (!clean) continue;
    if (seen.has(clean)) {
      const idx = deduped.indexOf(clean);
      if (idx >= 0) deduped.splice(idx, 1);
    } else {
      seen.add(clean);
    }
    deduped.push(clean);
  }
  return deduped.length > maxItems ? deduped.slice(-maxItems) : deduped;
}

function sanitizeTargets(targets: readonly ActiveWorkTouchedTarget[] | undefined): ActiveWorkTouchedTarget[] {
  if (!targets || targets.length === 0) return [];
  const map = new Map<string, ActiveWorkTouchedTarget>();
  for (const raw of targets) {
    const parsed = ActiveWorkTouchedTargetSchema.parse({
      kind: raw.kind,
      ref: raw.ref,
      ...(raw.revision !== undefined ? { revision: raw.revision } : {}),
      ...(raw.note !== undefined && raw.note.trim().length > 0 ? { note: normalizeSingleLine(raw.note) } : {}),
    });
    const key = `${parsed.kind}\0${parsed.ref}`;
    const prev = map.get(key);
    if (prev) map.delete(key);
    map.set(key, {
      kind: parsed.kind,
      ref: parsed.ref,
      ...(parsed.revision !== undefined
        ? { revision: parsed.revision }
        : prev?.revision !== undefined
          ? { revision: prev.revision }
          : {}),
      ...(parsed.note !== undefined
        ? { note: parsed.note }
        : prev?.note !== undefined
          ? { note: prev.note }
          : {}),
    });
  }
  const all = [...map.values()];
  return all.length > MAX_TOUCHED_TARGETS ? all.slice(-MAX_TOUCHED_TARGETS) : all;
}

function truncateToTokenBudget(text: string, maxTokens: number): string {
  if (maxTokens <= 0 || !text) return "";
  if (estimateMemoryTokens(text) <= maxTokens) return text;
  const codePoints = Array.from(text);
  let lo = 0;
  let hi = codePoints.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = mid < codePoints.length ? `${codePoints.slice(0, mid).join("")}…` : text;
    if (estimateMemoryTokens(candidate) <= maxTokens) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  if (lo <= 0) return "";
  return lo < codePoints.length ? `${codePoints.slice(0, lo).join("")}…` : text;
}

function formatTargetLine(target: ActiveWorkTouchedTarget, includeNote: boolean): string {
  const rev = target.revision !== undefined ? ` (rev ${String(target.revision)})` : "";
  const note = includeNote && target.note ? `: ${target.note}` : "";
  return `- [${target.kind}] ${target.ref}${rev}${note}`;
}

function buildRenderedLines(parts: {
  header: string;
  goalLine: string | null;
  targetLines: readonly string[];
  constraintLines: readonly string[];
  questionLines: readonly string[];
}): string {
  const lines: string[] = [parts.header];
  if (parts.goalLine) lines.push(parts.goalLine);
  if (parts.targetLines.length > 0) {
    lines.push("Targets:", ...parts.targetLines);
  }
  if (parts.constraintLines.length > 0) {
    lines.push("Constraints:", ...parts.constraintLines);
  }
  if (parts.questionLines.length > 0) {
    lines.push("Open Questions:", ...parts.questionLines);
  }
  return lines.join("\n");
}

/**
 * Formats domain-neutral `ActiveWorkState` into a compact tail context block (`<= 500` tokens by default).
 * Hard identifiers (`ref`, `revision`, exact constraint tokens) are copied verbatim with zero paraphrasing.
 * Returns `""` when state is null or carries no active items.
 */
export function formatActiveWorkTailBlock(
  state: ActiveWorkState | null | undefined,
  opts?: FormatActiveWorkOptions,
): string {
  if (!state) return "";
  const goal = normalizeSingleLine(state.currentGoal);
  const targets = state.touchedTargets;
  const constraints = state.activeConstraints;
  const questions = state.openQuestions;
  if (!goal && targets.length === 0 && constraints.length === 0 && questions.length === 0) {
    return "";
  }

  const maxTokens = Math.max(24, Math.min(ACTIVE_WORK_TAIL_MAX_TOKENS, Math.floor(opts?.maxTokens ?? ACTIVE_WORK_TAIL_MAX_TOKENS)));
  const header = state.lastExecutor ? `Active Work (last: ${state.lastExecutor})` : "Active Work";
  const fullRendered = buildRenderedLines({
    header,
    goalLine: goal ? `Goal: ${goal}` : null,
    targetLines: targets.map((t) => formatTargetLine(t, true)),
    constraintLines: constraints.map((c) => `- ${c}`),
    questionLines: questions.map((q) => `- ${q}`),
  });
  if (estimateMemoryTokens(fullRendered) <= maxTokens) {
    return fullRendered;
  }

  // Fair section budgeting so neither long goals nor many targets starve active constraints / hard identifiers.
  const goalBudget = Math.max(16, Math.floor(maxTokens * 0.22));
  const goalLine = goal ? truncateToTokenBudget(`Goal: ${goal}`, goalBudget) : null;

  const selectedTargets: string[] = [];
  const selectedConstraints: string[] = [];
  const selectedQuestions: string[] = [];

  const fitsCurrent = (
    nextTargets: readonly string[],
    nextConstraints: readonly string[],
    nextQuestions: readonly string[],
    cap: number,
  ): boolean =>
    estimateMemoryTokens(
      buildRenderedLines({
        header,
        goalLine,
        targetLines: nextTargets,
        constraintLines: nextConstraints,
        questionLines: nextQuestions,
      }),
    ) <= cap;

  const targetCap = constraints.length > 0 || questions.length > 0 ? Math.floor(maxTokens * 0.62) : maxTokens;
  for (let i = targets.length - 1; i >= 0; i -= 1) {
    const t = targets[i]!;
    const fullLine = formatTargetLine(t, true);
    if (fitsCurrent([fullLine, ...selectedTargets], selectedConstraints, selectedQuestions, targetCap)) {
      selectedTargets.unshift(fullLine);
      continue;
    }
    const compactLine = formatTargetLine(t, false);
    if (fitsCurrent([compactLine, ...selectedTargets], selectedConstraints, selectedQuestions, targetCap)) {
      selectedTargets.unshift(compactLine);
    }
  }

  const constraintCap = questions.length > 0 ? Math.floor(maxTokens * 0.88) : maxTokens;
  for (let i = constraints.length - 1; i >= 0; i -= 1) {
    const line = `- ${constraints[i]!}`;
    if (fitsCurrent(selectedTargets, [line, ...selectedConstraints], selectedQuestions, constraintCap)) {
      selectedConstraints.unshift(line);
    }
  }

  for (let i = questions.length - 1; i >= 0; i -= 1) {
    const line = `- ${questions[i]!}`;
    if (fitsCurrent(selectedTargets, selectedConstraints, [line, ...selectedQuestions], maxTokens)) {
      selectedQuestions.unshift(line);
    }
  }

  // Backfill any remaining budget with unincluded constraints then targets (preserving verbatim identifiers).
  if (selectedConstraints.length < constraints.length) {
    const included = new Set(selectedConstraints);
    for (let i = constraints.length - 1; i >= 0; i -= 1) {
      const line = `- ${constraints[i]!}`;
      if (included.has(line)) continue;
      if (fitsCurrent(selectedTargets, [line, ...selectedConstraints], selectedQuestions, maxTokens)) {
        selectedConstraints.unshift(line);
        included.add(line);
      }
    }
  }

  const rendered = buildRenderedLines({
    header,
    goalLine,
    targetLines: selectedTargets,
    constraintLines: selectedConstraints,
    questionLines: selectedQuestions,
  });
  return estimateMemoryTokens(rendered) <= maxTokens ? rendered : truncateToTokenBudget(rendered, maxTokens);
}

function mapRow(row: ActiveWorkRow): ActiveWorkState {
  const parsedTargets = JSON.parse(row.touched_targets_json) as ActiveWorkTouchedTarget[];
  const parsedConstraints = JSON.parse(row.active_constraints_json) as string[];
  const parsedQuestions = JSON.parse(row.open_questions_json) as string[];
  return {
    spaceId: row.space_id,
    conversationId: row.conversation_id,
    compartmentId: row.compartment_id,
    currentGoal: row.current_goal,
    touchedTargets: parsedTargets,
    activeConstraints: parsedConstraints,
    openQuestions: parsedQuestions,
    ...(row.last_executor ? { lastExecutor: row.last_executor } : {}),
    updatedAtMs: row.updated_at_ms,
  };
}

export function initActiveWorkSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS active_work_states (
      space_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      current_goal TEXT NOT NULL DEFAULT '',
      touched_targets_json TEXT NOT NULL DEFAULT '[]',
      active_constraints_json TEXT NOT NULL DEFAULT '[]',
      open_questions_json TEXT NOT NULL DEFAULT '[]',
      last_executor TEXT CHECK(last_executor IS NULL OR last_executor IN ('s2', 'pi', 'codex', 'claude_cli', 'acp', 'antigravity')),
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (space_id, conversation_id)
    );
  `);
  const tableRow = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'active_work_states'`)
    .get() as { sql?: string } | undefined;
  const ddl = tableRow?.sql ?? "";
  if (ddl && (!ddl.includes("'claude_cli'") || !ddl.includes("'acp'") || !ddl.includes("'antigravity'"))) {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE active_work_states__be_w5 (
        space_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        current_goal TEXT NOT NULL DEFAULT '',
        touched_targets_json TEXT NOT NULL DEFAULT '[]',
        active_constraints_json TEXT NOT NULL DEFAULT '[]',
        open_questions_json TEXT NOT NULL DEFAULT '[]',
        last_executor TEXT CHECK(last_executor IS NULL OR last_executor IN ('s2', 'pi', 'codex', 'claude_cli', 'acp', 'antigravity')),
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (space_id, conversation_id)
      );
      INSERT INTO active_work_states__be_w5(
        space_id, conversation_id, compartment_id, current_goal,
        touched_targets_json, active_constraints_json, open_questions_json,
        last_executor, created_at_ms, updated_at_ms
      )
      SELECT
        space_id, conversation_id, compartment_id, current_goal,
        touched_targets_json, active_constraints_json, open_questions_json,
        last_executor, created_at_ms, updated_at_ms
      FROM active_work_states;
      DROP TABLE active_work_states;
      ALTER TABLE active_work_states__be_w5 RENAME TO active_work_states;
      COMMIT;
    `);
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_active_work_compartment
      ON active_work_states(compartment_id);
  `);
}

/**
 * SQLite-backed store for domain-neutral cross-executor (`S2 <-> Pi <-> Codex`) active-work state.
 * Bound to `(space_id, conversation_id, compartment_id)` with 0-byte physical erasure on conversation delete & shred.
 */
export class ActiveWorkStore {
  private readonly db: DatabaseSync;
  private readonly nowMs: () => number;

  constructor(db: DatabaseSync, opts?: { nowMs?: () => number }) {
    this.db = db;
    this.nowMs = opts?.nowMs ?? (() => Date.now());
    initActiveWorkSchema(db);
  }

  getActiveWork(spaceId: string, conversationId: string): ActiveWorkState | null {
    assertSafeArtifactSegment(spaceId, "SpaceId");
    assertSafeArtifactSegment(conversationId, "ConversationId");
    const row = this.db
      .prepare(`SELECT * FROM active_work_states WHERE space_id = ? AND conversation_id = ?`)
      .get(spaceId, conversationId) as ActiveWorkRow | undefined;
    return row ? mapRow(row) : null;
  }

  listByCompartment(compartmentId: string): ActiveWorkState[] {
    assertSafeArtifactSegment(compartmentId, "CompartmentId");
    const rows = this.db
      .prepare(`SELECT * FROM active_work_states WHERE compartment_id = ? ORDER BY updated_at_ms DESC`)
      .all(compartmentId) as unknown as ActiveWorkRow[];
    return rows.map(mapRow);
  }

  upsertActiveWork(input: UpsertActiveWorkInput): ActiveWorkState {
    assertSafeArtifactSegment(input.spaceId, "SpaceId");
    assertSafeArtifactSegment(input.conversationId, "ConversationId");
    assertSafeArtifactSegment(input.compartmentId, "CompartmentId");

    const existing = this.getActiveWork(input.spaceId, input.conversationId);
    if (existing && existing.compartmentId !== input.compartmentId) {
      throw new Error(
        `ActiveWorkCompartmentMismatch: conversation is bound to '${existing.compartmentId}', refusing overwrite with '${input.compartmentId}'`,
      );
    }

    const now = input.updatedAtMs ?? this.nowMs();
    const state = ActiveWorkStateSchema.parse({
      spaceId: input.spaceId,
      conversationId: input.conversationId,
      compartmentId: input.compartmentId,
      currentGoal: normalizeSingleLine(input.currentGoal).slice(0, 1000),
      touchedTargets: sanitizeTargets(input.touchedTargets),
      activeConstraints: sanitizeStringList(input.activeConstraints, MAX_ACTIVE_CONSTRAINTS, 400),
      openQuestions: sanitizeStringList(input.openQuestions, MAX_OPEN_QUESTIONS, 400),
      ...(input.lastExecutor !== undefined ? { lastExecutor: input.lastExecutor } : {}),
      updatedAtMs: now,
    });

    const createdAtMs = existing
      ? Number(
          (
            this.db
              .prepare(`SELECT created_at_ms FROM active_work_states WHERE space_id = ? AND conversation_id = ?`)
              .get(input.spaceId, input.conversationId) as { created_at_ms: number } | undefined
          )?.created_at_ms ?? now,
        )
      : now;

    this.db
      .prepare(
        `INSERT INTO active_work_states(
           space_id, conversation_id, compartment_id, current_goal,
           touched_targets_json, active_constraints_json, open_questions_json,
           last_executor, created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(space_id, conversation_id) DO UPDATE SET
           compartment_id = excluded.compartment_id,
           current_goal = excluded.current_goal,
           touched_targets_json = excluded.touched_targets_json,
           active_constraints_json = excluded.active_constraints_json,
           open_questions_json = excluded.open_questions_json,
           last_executor = excluded.last_executor,
           updated_at_ms = excluded.updated_at_ms`,
      )
      .run(
        state.spaceId,
        state.conversationId,
        state.compartmentId,
        state.currentGoal,
        JSON.stringify(state.touchedTargets),
        JSON.stringify(state.activeConstraints),
        JSON.stringify(state.openQuestions),
        state.lastExecutor ?? null,
        createdAtMs,
        state.updatedAtMs,
      );
    return this.getActiveWork(state.spaceId, state.conversationId)!;
  }

  mergeActiveWorkDelta(delta: ActiveWorkDeltaInput): ActiveWorkState {
    assertSafeArtifactSegment(delta.spaceId, "SpaceId");
    assertSafeArtifactSegment(delta.conversationId, "ConversationId");
    assertSafeArtifactSegment(delta.compartmentId, "CompartmentId");

    const existing = this.getActiveWork(delta.spaceId, delta.conversationId);
    if (existing && existing.compartmentId !== delta.compartmentId) {
      throw new Error(
        `ActiveWorkCompartmentMismatch: conversation is bound to '${existing.compartmentId}', refusing merge from '${delta.compartmentId}'`,
      );
    }

    const removeRefs = new Set((delta.removeTargetRefs ?? []).map((r) => r.trim()).filter(Boolean));
    const baseTargets = (existing?.touchedTargets ?? []).filter((t) => !removeRefs.has(t.ref));
    const mergedTargets = sanitizeTargets([...baseTargets, ...(delta.addTouchedTargets ?? [])]);

    const removeConstraints = new Set((delta.removeConstraints ?? []).map(normalizeSingleLine).filter(Boolean));
    const baseConstraints = (existing?.activeConstraints ?? []).filter((c) => !removeConstraints.has(c));
    const mergedConstraints = sanitizeStringList(
      [...baseConstraints, ...(delta.addConstraints ?? [])],
      MAX_ACTIVE_CONSTRAINTS,
      400,
    );

    const resolveQuestions = new Set((delta.resolveOpenQuestions ?? []).map(normalizeSingleLine).filter(Boolean));
    const baseQuestions = (existing?.openQuestions ?? []).filter((q) => !resolveQuestions.has(q));
    const mergedQuestions = sanitizeStringList(
      [...baseQuestions, ...(delta.addOpenQuestions ?? [])],
      MAX_OPEN_QUESTIONS,
      400,
    );

    const incomingGoal = delta.currentGoal !== undefined ? normalizeSingleLine(delta.currentGoal) : "";
    const isShortContinuation =
      incomingGoal.length <= 24 &&
      /^(?:ok|okay|yes|yep|go|continue|next|proceed|go on|keep going|carry on|pi continue|codex continue|s2 continue|继续|好的|好|行|嗯|收到|接着|下一步|确认|可以|同意|没问题)[.!?。！？…\s]*$/i.test(
        incomingGoal,
      );
    const nextGoal =
      incomingGoal.length > 0 && !(isShortContinuation && existing?.currentGoal)
        ? delta.currentGoal!
        : (existing?.currentGoal ?? "");

    return this.upsertActiveWork({
      spaceId: delta.spaceId,
      conversationId: delta.conversationId,
      compartmentId: delta.compartmentId,
      currentGoal: nextGoal,
      touchedTargets: mergedTargets,
      activeConstraints: mergedConstraints,
      openQuestions: mergedQuestions,
      lastExecutor: delta.lastExecutor ?? existing?.lastExecutor,
      updatedAtMs: delta.updatedAtMs,
    });
  }

  formatActiveWorkTailBlock(spaceId: string, conversationId: string, opts?: FormatActiveWorkOptions): string {
    return formatActiveWorkTailBlock(this.getActiveWork(spaceId, conversationId), opts);
  }

  purgeByConversation(
    spaceId: string,
    conversationId: string,
    opts?: { skipVacuum?: boolean },
  ): { deleted: number } {
    assertSafeArtifactSegment(spaceId, "SpaceId");
    assertSafeArtifactSegment(conversationId, "ConversationId");
    this.db.exec("PRAGMA secure_delete = ON;");
    const res = this.db
      .prepare(`DELETE FROM active_work_states WHERE space_id = ? AND conversation_id = ?`)
      .run(spaceId, conversationId);
    const deleted = Number(res.changes ?? 0);
    if (deleted > 0 && opts?.skipVacuum !== true) {
      runStrictWalTruncateAndVacuum(this.db, `active_work_conv:${spaceId}:${conversationId}`);
    }
    return { deleted };
  }

  purgeByCompartment(compartmentId: string, opts?: { skipVacuum?: boolean }): { deleted: number } {
    assertSafeArtifactSegment(compartmentId, "CompartmentId");
    this.db.exec("PRAGMA secure_delete = ON;");
    const res = this.db
      .prepare(`DELETE FROM active_work_states WHERE compartment_id = ?`)
      .run(compartmentId);
    const deleted = Number(res.changes ?? 0);
    if (opts?.skipVacuum !== true) {
      runStrictWalTruncateAndVacuum(this.db, `active_work_cmp:${compartmentId}`);
    }
    return { deleted };
  }

  /**
   * Purges cross-space derived `active_work_states` in surviving compartments that reference a forgotten
   * compartment's conversations, IDs, or source snippets (`R2-M2`).
   */
  purgeDerivedBySnapshot(params: {
    readonly compartmentId: string;
    readonly derivedConversationIds?: ReadonlySet<string>;
    readonly forgottenIds?: ReadonlySet<string>;
    readonly snippets?: readonly string[];
    readonly skipVacuum?: boolean;
  }): { deleted: number } {
    const rows = this.db
      .prepare(`SELECT space_id, conversation_id, current_goal, touched_targets_json, active_constraints_json, open_questions_json FROM active_work_states WHERE compartment_id != ?`)
      .all(params.compartmentId) as Array<{
      space_id: string;
      conversation_id: string;
      current_goal: string;
      touched_targets_json: string;
      active_constraints_json: string;
      open_questions_json: string;
    }>;
    if (rows.length === 0) return { deleted: 0 };
    const snippets = (params.snippets ?? []).filter((s) => s.length >= 6);
    const ids = params.forgottenIds ? [...params.forgottenIds].filter((id) => id.length >= 4) : [];
    const matchesText = (blob: string): boolean => {
      for (const s of snippets) if (blob.includes(s)) return true;
      for (const id of ids) {
        for (let pos = 0; (pos = blob.indexOf(id, pos)) !== -1; pos += id.length) {
          const before = pos > 0 ? blob[pos - 1] : undefined;
          const after = blob[pos + id.length];
          if ((before === undefined || !/[A-Za-z0-9_-]/.test(before)) && (after === undefined || !/[A-Za-z0-9_-]/.test(after))) {
            return true;
          }
        }
      }
      return false;
    };
    this.db.exec("PRAGMA secure_delete = ON;");
    const delStmt = this.db.prepare(`DELETE FROM active_work_states WHERE space_id = ? AND conversation_id = ?`);
    let deleted = 0;
    for (const r of rows) {
      const hitConv = Boolean(params.derivedConversationIds?.has(r.conversation_id));
      const blob = `${r.current_goal}\n${r.touched_targets_json}\n${r.active_constraints_json}\n${r.open_questions_json}`;
      if (hitConv || matchesText(blob)) {
        deleted += Number(delStmt.run(r.space_id, r.conversation_id).changes ?? 0);
      }
    }
    if (deleted > 0 && params.skipVacuum !== true) {
      runStrictWalTruncateAndVacuum(this.db, `active_work_derived:${params.compartmentId}`);
    }
    return { deleted };
  }
}
