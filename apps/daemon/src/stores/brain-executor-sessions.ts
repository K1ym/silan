import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { runStrictWalTruncateAndVacuum } from "../../../../packages/memory/src/index.ts";
import { assertSafeArtifactSegment } from "../../../../packages/ports/src/effects/artifact-purge.ts";
import {
  buildNativeSessionArtifactId,
  buildNativeSessionSlotArtifactPrefix,
  normalizeNativeSessionSlotKey,
} from "../../../../packages/ports/src/executor/s2-adapter-helpers.ts";
import { secureDeleteFile } from "../../../../packages/secrets/src/index.ts";

export const BRAIN_EXECUTOR_HARNESSES = ["pi", "codex"] as const;
export type BrainExecutorHarness = (typeof BRAIN_EXECUTOR_HARNESSES)[number];

export const BRAIN_EXECUTOR_SESSION_STATUSES = ["idle", "running", "settled", "aborted"] as const;
export type BrainExecutorSessionStatus = (typeof BRAIN_EXECUTOR_SESSION_STATUSES)[number];

const HARNESS_SET = new Set<string>(BRAIN_EXECUTOR_HARNESSES);
const STATUS_SET = new Set<string>(BRAIN_EXECUTOR_SESSION_STATUSES);
const SAFE_RELATIVE_SEGMENT_RX = /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,127}$/;

const ALLOWED_TRANSITIONS: Readonly<Record<BrainExecutorSessionStatus, ReadonlySet<BrainExecutorSessionStatus>>> = {
  idle: new Set(["idle", "running", "settled", "aborted"]),
  running: new Set(["running", "settled", "aborted"]),
  settled: new Set(["idle", "running", "settled", "aborted"]),
  aborted: new Set(["idle", "running", "aborted"]),
};

export interface BrainExecutorSessionKey {
  readonly spaceId: string;
  readonly conversationId: string;
  readonly harness: BrainExecutorHarness;
  readonly actorScope: string;
}

export interface BrainExecutorSessionSlot extends BrainExecutorSessionKey {
  readonly compartmentId: string;
  readonly nativeSessionId: string;
  readonly slotKey: string;
  readonly sessionDirRelativePath: string | null;
  readonly runId: string | null;
  readonly status: BrainExecutorSessionStatus;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface UpsertBrainExecutorSessionInput extends BrainExecutorSessionKey {
  readonly compartmentId: string;
  readonly nativeSessionId: string;
  readonly slotKey?: string;
  readonly sessionDirRelativePath?: string | null;
  readonly runId?: string | null;
  readonly status?: BrainExecutorSessionStatus;
  readonly updatedAtMs?: number;
}

export interface MarkBrainSessionSlotStatusInput extends BrainExecutorSessionKey {
  readonly status: BrainExecutorSessionStatus;
  /** Optimistic runId state-machine guard: when provided, refuses transition if current slot runId differs. */
  readonly expectedRunId?: string | null;
  readonly runId?: string | null;
  readonly nativeSessionId?: string;
  readonly sessionDirRelativePath?: string | null;
  readonly updatedAtMs?: number;
}

export interface PurgeBrainSessionsResult {
  readonly deletedSlots: number;
  readonly deletedFiles: number;
  readonly purgedSlotKeys: string[];
}

interface BrainExecutorSessionRow {
  space_id: string;
  conversation_id: string;
  harness: BrainExecutorHarness;
  actor_scope: string;
  compartment_id: string;
  native_session_id: string;
  slot_key: string;
  session_dir_relative_path: string | null;
  run_id: string | null;
  status: BrainExecutorSessionStatus;
  created_at_ms: number;
  updated_at_ms: number;
}

function assertValidHarness(harness: string): asserts harness is BrainExecutorHarness {
  if (!HARNESS_SET.has(harness)) {
    throw new Error(`UnsupportedBrainExecutorHarness: '${harness}' (B1 phase-1 supports 'pi' | 'codex')`);
  }
}

function assertValidStatus(status: string): asserts status is BrainExecutorSessionStatus {
  if (!STATUS_SET.has(status)) {
    throw new Error(`InvalidBrainSessionStatus: '${status}'`);
  }
}

function assertNonEmptyText(value: string, label: string, maxLen = 256): string {
  if (typeof value !== "string") throw new Error(`Invalid${label}: must be a string`);
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLen) {
    throw new Error(`Invalid${label}: must be 1..${maxLen} non-empty chars`);
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error(`Invalid${label}: control characters are forbidden`);
  }
  return trimmed;
}

function assertValidSessionKey(key: BrainExecutorSessionKey): void {
  assertSafeArtifactSegment(key.spaceId, "SpaceId");
  assertSafeArtifactSegment(key.conversationId, "ConversationId");
  assertValidHarness(key.harness);
  assertSafeArtifactSegment(key.actorScope, "ActorScope");
}

/**
 * Deterministically derives a safe, path-traversal-proof native session slot key for
 * `(spaceId, conversationId, harness, actorScope)`.
 */
export function buildBrainSessionSlotKey(key: BrainExecutorSessionKey): string {
  assertValidSessionKey(key);
  const digest = crypto
    .createHash("sha256")
    .update(`${key.spaceId}\0${key.conversationId}\0${key.harness}\0${key.actorScope}`, "utf8")
    .digest("hex")
    .slice(0, 32);
  return `slot_${key.harness}_${digest}`;
}

/** Validates a compartment-relative native session path strictly against path traversal and control chars. */
export function normalizeSafeSessionRelativePath(rawPath: string): string {
  if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
    throw new Error("InvalidSessionRelativePath: path must be non-empty");
  }
  if (rawPath.includes("\0") || rawPath.includes("\\") || path.isAbsolute(rawPath)) {
    throw new Error("InvalidSessionRelativePath: absolute paths, backslashes, and null bytes are forbidden");
  }
  const segments = rawPath.split("/").filter((s) => s.length > 0);
  if (segments.length === 0) {
    throw new Error("InvalidSessionRelativePath: path must contain at least one safe segment");
  }
  for (const seg of segments) {
    if (seg === "." || seg === ".." || seg.includes("..") || !SAFE_RELATIVE_SEGMENT_RX.test(seg)) {
      throw new Error(`InvalidSessionRelativePath: unsafe path segment '${seg}'`);
    }
  }
  return segments.join("/");
}

function mapRow(row: BrainExecutorSessionRow): BrainExecutorSessionSlot {
  return {
    spaceId: row.space_id,
    conversationId: row.conversation_id,
    harness: row.harness,
    actorScope: row.actor_scope,
    compartmentId: row.compartment_id,
    nativeSessionId: row.native_session_id,
    slotKey: row.slot_key,
    sessionDirRelativePath: row.session_dir_relative_path,
    runId: row.run_id,
    status: row.status,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

function assertNoSymlinkChain(rootDir: string, relSegments: readonly string[]): boolean {
  let cursor = rootDir;
  for (const seg of relSegments) {
    cursor = path.join(cursor, seg);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cursor);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw err;
    }
    if (st.isSymbolicLink()) {
      fs.unlinkSync(cursor);
      return false;
    }
  }
  return true;
}

function secureDeletePathChecked(targetPath: string): number {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(targetPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw err;
  }
  if (st.isSymbolicLink()) {
    fs.unlinkSync(targetPath);
    return 0;
  }
  if (st.isDirectory()) {
    if (process.platform !== "win32" && (st.mode & 0o077) !== 0) fs.chmodSync(targetPath, 0o700);
    let count = 0;
    for (const name of fs.readdirSync(targetPath).sort()) {
      count += secureDeletePathChecked(path.join(targetPath, name));
    }
    fs.rmdirSync(targetPath);
    return count;
  }
  if (st.isFile()) {
    if (st.nlink === 1) {
      if (process.platform !== "win32" && (st.mode & 0o077) !== 0) fs.chmodSync(targetPath, 0o600);
      secureDeleteFile(targetPath);
    } else {
      fs.unlinkSync(targetPath);
    }
    return 1;
  }
  return 0;
}

function resolveCandidateArtifactRoots(artifactRootDir: string): string[] {
  const resolved = path.resolve(artifactRootDir);
  const roots = [resolved];
  if (path.basename(resolved) !== "artifacts") {
    roots.push(path.join(resolved, "artifacts"));
  }
  return roots;
}

function purgeDiskArtifactsForCompartment(
  artifactRootDir: string,
  compartmentId: string,
  slots: readonly BrainExecutorSessionSlot[],
  purgeAllNativeSessions: boolean,
): number {
  assertSafeArtifactSegment(compartmentId, "CompartmentId");
  let deletedFiles = 0;
  for (const root of resolveCandidateArtifactRoots(artifactRootDir)) {
    let rootStat: fs.Stats;
    try {
      rootStat = fs.lstatSync(root);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new Error("InsecureArtifactsDir: artifact root is a symlink or non-directory");
    }
    const cmpDir = path.join(root, compartmentId);
    let cmpStat: fs.Stats;
    try {
      cmpStat = fs.lstatSync(cmpDir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    if (cmpStat.isSymbolicLink() || !cmpStat.isDirectory()) {
      throw new Error("InsecureArtifactsDir: compartment artifact dir is a symlink or non-directory");
    }

    for (const slot of slots) {
      if (slot.sessionDirRelativePath) {
        const cleanRel = normalizeSafeSessionRelativePath(slot.sessionDirRelativePath);
        const target = path.resolve(cmpDir, cleanRel);
        if (!target.startsWith(`${cmpDir}${path.sep}`)) {
          throw new Error("InvalidSessionRelativePath: resolved path escaped compartment directory");
        }
        const segments = cleanRel.split("/");
        if (segments.length <= 1 || assertNoSymlinkChain(cmpDir, segments.slice(0, -1))) {
          deletedFiles += secureDeletePathChecked(target);
        }
      }
    }

    const sessionsDir = path.join(cmpDir, "sessions");
    let sessStat: fs.Stats;
    try {
      sessStat = fs.lstatSync(sessionsDir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    if (sessStat.isSymbolicLink() || !sessStat.isDirectory()) {
      throw new Error("InsecureArtifactsDir: sessions directory is a symlink or non-directory");
    }

    const slotPrefixes = slots.map((s) => buildNativeSessionSlotArtifactPrefix(s.harness, s.slotKey));
    const exactFiles = new Set<string>();
    for (const s of slots) {
      if (s.nativeSessionId) {
        exactFiles.add(`${buildNativeSessionArtifactId(s.harness, s.nativeSessionId, s.slotKey)}.enc.json`);
        exactFiles.add(`${buildNativeSessionArtifactId(s.harness, s.nativeSessionId)}.enc.json`);
      }
    }

    for (const name of fs.readdirSync(sessionsDir).sort()) {
      if (!name.endsWith(".enc.json")) continue;
      const shouldPurge =
        (purgeAllNativeSessions && (name.startsWith("pi_") || name.startsWith("codex_"))) ||
        exactFiles.has(name) ||
        slotPrefixes.some((prefix) => name.startsWith(prefix));
      if (!shouldPurge) continue;
      deletedFiles += secureDeletePathChecked(path.join(sessionsDir, name));
    }
  }
  return deletedFiles;
}

export function initBrainExecutorSessionsSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS brain_executor_sessions (
      space_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      harness TEXT NOT NULL CHECK(harness IN ('pi', 'codex')),
      actor_scope TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      native_session_id TEXT NOT NULL,
      slot_key TEXT NOT NULL,
      session_dir_relative_path TEXT,
      run_id TEXT,
      status TEXT NOT NULL CHECK(status IN ('idle', 'running', 'settled', 'aborted')),
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (space_id, conversation_id, harness, actor_scope)
    );
    CREATE INDEX IF NOT EXISTS idx_brain_exec_sessions_compartment
      ON brain_executor_sessions(compartment_id);
    CREATE INDEX IF NOT EXISTS idx_brain_exec_sessions_space_conv
      ON brain_executor_sessions(space_id, conversation_id);
    CREATE INDEX IF NOT EXISTS idx_brain_exec_sessions_run
      ON brain_executor_sessions(run_id) WHERE run_id IS NOT NULL;
  `);
}

/**
 * Daemon-owned state machine store for Brain/Bot native external executor session slots (`pi` | `codex`).
 * Indexed uniquely by `(spaceId, conversationId, harness, actorScope)`.
 * Never inspects OS subprocess `ps`/`argv`; all lifecycle transitions are driven strictly by Daemon `runId`/`sessionId`.
 */
export class BrainExecutorSessionStore {
  private readonly db: DatabaseSync;
  private readonly nowMs: () => number;

  constructor(db: DatabaseSync, opts?: { nowMs?: () => number }) {
    this.db = db;
    this.nowMs = opts?.nowMs ?? (() => Date.now());
    initBrainExecutorSessionsSchema(db);
  }

  getSessionSlot(key: BrainExecutorSessionKey): BrainExecutorSessionSlot | null {
    assertValidSessionKey(key);
    const row = this.db
      .prepare(
        `SELECT * FROM brain_executor_sessions
         WHERE space_id = ? AND conversation_id = ? AND harness = ? AND actor_scope = ?`,
      )
      .get(key.spaceId, key.conversationId, key.harness, key.actorScope) as BrainExecutorSessionRow | undefined;
    return row ? mapRow(row) : null;
  }

  getSlotByRunId(runId: string): BrainExecutorSessionSlot | null {
    const cleanRunId = assertNonEmptyText(runId, "RunId");
    const row = this.db
      .prepare(`SELECT * FROM brain_executor_sessions WHERE run_id = ? ORDER BY updated_at_ms DESC LIMIT 1`)
      .get(cleanRunId) as BrainExecutorSessionRow | undefined;
    return row ? mapRow(row) : null;
  }

  listSlotsByConversation(spaceId: string, conversationId: string): BrainExecutorSessionSlot[] {
    assertSafeArtifactSegment(spaceId, "SpaceId");
    assertSafeArtifactSegment(conversationId, "ConversationId");
    const rows = this.db
      .prepare(
        `SELECT * FROM brain_executor_sessions
         WHERE space_id = ? AND conversation_id = ?
         ORDER BY updated_at_ms DESC, harness ASC, actor_scope ASC`,
      )
      .all(spaceId, conversationId) as unknown as BrainExecutorSessionRow[];
    return rows.map(mapRow);
  }

  listSlotsByCompartment(compartmentId: string): BrainExecutorSessionSlot[] {
    assertSafeArtifactSegment(compartmentId, "CompartmentId");
    const rows = this.db
      .prepare(
        `SELECT * FROM brain_executor_sessions
         WHERE compartment_id = ?
         ORDER BY updated_at_ms DESC, space_id ASC, conversation_id ASC`,
      )
      .all(compartmentId) as unknown as BrainExecutorSessionRow[];
    return rows.map(mapRow);
  }

  upsertSessionSlot(input: UpsertBrainExecutorSessionInput): BrainExecutorSessionSlot {
    assertValidSessionKey(input);
    assertSafeArtifactSegment(input.compartmentId, "CompartmentId");
    const nativeSessionId = assertNonEmptyText(input.nativeSessionId, "NativeSessionId", 256);
    const slotKey =
      input.slotKey !== undefined ? normalizeNativeSessionSlotKey(input.slotKey) : buildBrainSessionSlotKey(input);
    const relPath =
      input.sessionDirRelativePath !== undefined && input.sessionDirRelativePath !== null
        ? normalizeSafeSessionRelativePath(input.sessionDirRelativePath)
        : null;
    const status: BrainExecutorSessionStatus = input.status ?? "idle";
    assertValidStatus(status);
    const runId =
      input.runId !== undefined && input.runId !== null ? assertNonEmptyText(input.runId, "RunId", 128) : null;
    if (status === "running" && !runId) {
      throw new Error("BrainSessionRunIdRequired: slot in 'running' state must bind a daemon runId");
    }
    const existing = this.getSessionSlot(input);
    if (existing && existing.compartmentId !== input.compartmentId) {
      throw new Error(
        `BrainSessionCompartmentMismatch: slot is bound to '${existing.compartmentId}', refusing overwrite with '${input.compartmentId}'`,
      );
    }
    const now = input.updatedAtMs ?? this.nowMs();
    const createdAt = existing?.createdAtMs ?? now;
    this.db
      .prepare(
        `INSERT INTO brain_executor_sessions(
           space_id, conversation_id, harness, actor_scope, compartment_id,
           native_session_id, slot_key, session_dir_relative_path, run_id,
           status, created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(space_id, conversation_id, harness, actor_scope) DO UPDATE SET
           compartment_id = excluded.compartment_id,
           native_session_id = excluded.native_session_id,
           slot_key = excluded.slot_key,
           session_dir_relative_path = excluded.session_dir_relative_path,
           run_id = excluded.run_id,
           status = excluded.status,
           updated_at_ms = excluded.updated_at_ms`,
      )
      .run(
        input.spaceId,
        input.conversationId,
        input.harness,
        input.actorScope,
        input.compartmentId,
        nativeSessionId,
        slotKey,
        relPath,
        runId,
        status,
        createdAt,
        now,
      );
    return this.getSessionSlot(input)!;
  }

  markSlotStatus(input: MarkBrainSessionSlotStatusInput): BrainExecutorSessionSlot | null {
    assertValidSessionKey(input);
    assertValidStatus(input.status);
    const current = this.getSessionSlot(input);
    if (!current) return null;
    if (input.expectedRunId !== undefined && current.runId !== input.expectedRunId) {
      return null;
    }
    if (!ALLOWED_TRANSITIONS[current.status].has(input.status)) {
      throw new Error(`InvalidBrainSessionTransition: cannot transition '${current.status}' -> '${input.status}'`);
    }
    const nextRunId =
      input.runId !== undefined
        ? input.runId === null
          ? null
          : assertNonEmptyText(input.runId, "RunId", 128)
        : current.runId;
    if (input.status === "running" && !nextRunId) {
      throw new Error("BrainSessionRunIdRequired: transitioning slot to 'running' requires a daemon runId");
    }
    const nextNativeSessionId =
      input.nativeSessionId !== undefined
        ? assertNonEmptyText(input.nativeSessionId, "NativeSessionId", 256)
        : current.nativeSessionId;
    const nextRelPath =
      input.sessionDirRelativePath !== undefined
        ? input.sessionDirRelativePath === null
          ? null
          : normalizeSafeSessionRelativePath(input.sessionDirRelativePath)
        : current.sessionDirRelativePath;
    const now = input.updatedAtMs ?? this.nowMs();
    this.db
      .prepare(
        `UPDATE brain_executor_sessions
         SET status = ?, run_id = ?, native_session_id = ?, session_dir_relative_path = ?, updated_at_ms = ?
         WHERE space_id = ? AND conversation_id = ? AND harness = ? AND actor_scope = ?`,
      )
      .run(
        input.status,
        nextRunId,
        nextNativeSessionId,
        nextRelPath,
        now,
        input.spaceId,
        input.conversationId,
        input.harness,
        input.actorScope,
      );
    return this.getSessionSlot(input);
  }

  purgeByConversation(
    spaceId: string,
    conversationId: string,
    artifactRootDir?: string,
    opts?: { skipVacuum?: boolean },
  ): PurgeBrainSessionsResult {
    assertSafeArtifactSegment(spaceId, "SpaceId");
    assertSafeArtifactSegment(conversationId, "ConversationId");
    const slots = this.listSlotsByConversation(spaceId, conversationId);
    let deletedFiles = 0;
    if (artifactRootDir && slots.length > 0) {
      const byCmp = new Map<string, BrainExecutorSessionSlot[]>();
      for (const s of slots) {
        const list = byCmp.get(s.compartmentId) ?? [];
        list.push(s);
        byCmp.set(s.compartmentId, list);
      }
      for (const [cmpId, cmpSlots] of byCmp.entries()) {
        deletedFiles += purgeDiskArtifactsForCompartment(artifactRootDir, cmpId, cmpSlots, false);
      }
    }
    this.db.exec("PRAGMA secure_delete = ON;");
    const res = this.db
      .prepare(`DELETE FROM brain_executor_sessions WHERE space_id = ? AND conversation_id = ?`)
      .run(spaceId, conversationId);
    const deletedSlots = Number(res.changes ?? 0);
    if (deletedSlots > 0 && opts?.skipVacuum !== true) {
      runStrictWalTruncateAndVacuum(this.db, `brain_sessions_conv:${spaceId}:${conversationId}`);
    }
    return {
      deletedSlots,
      deletedFiles,
      purgedSlotKeys: slots.map((s) => s.slotKey),
    };
  }

  purgeByCompartment(
    compartmentId: string,
    artifactRootDir?: string,
    opts?: { skipVacuum?: boolean },
  ): PurgeBrainSessionsResult {
    assertSafeArtifactSegment(compartmentId, "CompartmentId");
    const slots = this.listSlotsByCompartment(compartmentId);
    const deletedFiles = artifactRootDir
      ? purgeDiskArtifactsForCompartment(artifactRootDir, compartmentId, slots, true)
      : 0;
    this.db.exec("PRAGMA secure_delete = ON;");
    const res = this.db
      .prepare(`DELETE FROM brain_executor_sessions WHERE compartment_id = ?`)
      .run(compartmentId);
    const deletedSlots = Number(res.changes ?? 0);
    if (opts?.skipVacuum !== true) {
      runStrictWalTruncateAndVacuum(this.db, `brain_sessions_cmp:${compartmentId}`);
    }
    return {
      deletedSlots,
      deletedFiles,
      purgedSlotKeys: slots.map((s) => s.slotKey),
    };
  }
}
