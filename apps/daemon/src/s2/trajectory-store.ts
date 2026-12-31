import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { S2HistoryMessage, S2ToolDescriptor, S2ToolRegistry } from "../../../../packages/cognition/src/index.ts";
import {
  S2_MAX_PERSISTED_VAULT_BYTES, S2_MAX_PERSISTED_VAULT_ENTRIES,
  S2_PERSISTED_TRAJECTORY_MAX_TOKENS, S2_PERSISTED_TRAJECTORY_MAX_TURNS,
  S2PersistedTurnTrajectorySchema, S2PersistedVaultEntrySchema,
  S2PersistedVaultSnapshotSchema, S2ResumeSnapshotSchema, S2SuspendedFiberStateSchema,
  type S2PersistedHistoryMessage, type S2PersistedTurnTrajectory, type S2PersistedVaultEntry,
  type S2PersistedVaultSnapshot, type S2ResumeSnapshot,
} from "../../../../packages/contracts/src/index.ts";
import type { Microkernel } from "../../../../packages/kernel/src/index.ts";
import { estimateMemoryTokens } from "../../../../packages/memory/src/index.ts";
import {
  CompartmentEnvelopeStore, assertArtifactsDirIntegrity, assertSafeArtifactSegment,
} from "../../../../packages/ports/src/effects/index.ts";
import { PathGuard } from "../../../../packages/ports/src/fs/index.ts";
import { secureDeleteFile } from "../../../../packages/secrets/src/index.ts";
import type { DaemonStore } from "../stores/daemon-store.ts";

const SHREDDED_S2_FIBER_META_PREFIX = "shredded_s2_fiber_sha256:";
const BOT_PURGE_PREFIXES = ["batch_", "s2_fiber_", "s2_trace_", "s2_resume_", "s2_ckpt_"] as const;
export const S2_COMPACTION_CHECKPOINT_PREFIX = "s2_ckpt_";

const hashS2FiberId = (spaceId: string, fiberId: string): string =>
  crypto.createHash("sha256").update(`${spaceId}:${fiberId}`).digest("hex");
const sha256Hex = (value: string): string => crypto.createHash("sha256").update(value, "utf8").digest("hex");
const openStore = (dataDir: string, kernel: Microkernel) => new CompartmentEnvelopeStore({ dataDir, kernel });

export const S2ResumeAttachmentSegmentRefSchema = z
  .object({
    offset: z.number().int().nonnegative(),
    length: z.number().int().positive(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
export type S2ResumeAttachmentSegmentRef = z.infer<typeof S2ResumeAttachmentSegmentRefSchema>;

export const S2MountedFileFingerprintSchema = z
  .object({
    path: z.string().min(1).max(2048),
    sha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
    sizeBytes: z.number().int().nonnegative(),
    mtimeMs: z.number().int().nonnegative(),
  })
  .strict();
export type S2MountedFileFingerprint = z.infer<typeof S2MountedFileFingerprintSchema>;

export const S2MountedFilesBaselineSchema = z
  .object({
    mountedRoots: z.array(z.string().min(1).max(2048)).max(32),
    files: z.array(S2MountedFileFingerprintSchema).max(256),
    truncated: z.boolean().default(false),
  })
  .strict();
export type S2MountedFilesBaseline = z.infer<typeof S2MountedFilesBaselineSchema>;

export const S2ResumePrivateMetaSchema = z
  .object({
    version: z.literal(1),
    kind: z.literal("resume_private_meta"),
    fiberId: z.string().trim().min(1).max(200),
    spaceId: z.string().trim().min(1).max(200),
    compartmentId: z.string().trim().min(1).max(200),
    runId: z.string().trim().min(1).max(200),
    turnId: z.string().trim().min(1).max(200),
    conversationId: z.string().trim().min(1).max(200),
    actorId: z.string().trim().min(1).max(200),
    actorScope: z.string().trim().min(1).max(160),
    botId: z.string().trim().min(1).max(200).nullable(),
    botCompartmentId: z.string().trim().min(1).max(200).nullable(),
    provider: z.string().trim().min(1).max(128),
    modelId: z.string().trim().min(1).max(200),
    dynamicContextSha256: z.string().regex(/^[0-9a-f]{64}$/),
    attachmentSegment: S2ResumeAttachmentSegmentRefSchema.optional(),
    s2ContextWindowOverride: z.number().int().min(1_000).max(10_000_000).optional(),
    mountedFilesBaseline: S2MountedFilesBaselineSchema.optional(),
    memoryValidAtMs: z.number().int().nonnegative().optional(),
    memoryTargetRef: z.string().trim().min(2).max(48).optional(),
    memoryTimeZone: z.string().trim().min(1).max(64).optional(),
    turnProfile: z.string().trim().min(1).max(80).optional(),
    createdAtMs: z.number().int().nonnegative(),
  })
  .strict();
export type S2ResumePrivateMeta = z.infer<typeof S2ResumePrivateMetaSchema>;

export function hashConversationVaultKey(conversationId: string): string {
  return crypto.createHash("sha256").update(conversationId).digest("hex").slice(0, 32);
}
export function buildVaultArtifactId(conversationId: string): string { return `s2_vault_${hashConversationVaultKey(conversationId)}`; }
export function buildTraceArtifactId(turnId: string): string { return `s2_trace_${turnId}`; }
export function buildResumeArtifactId(fiberId: string): string { return `s2_resume_${fiberId}`; }
export function buildResumeMetaArtifactId(fiberId: string): string { return `s2_resume_meta_${fiberId}`; }
export function buildCompactionCheckpointArtifactId(conversationId: string, scopeKey: string): string {
  return `${S2_COMPACTION_CHECKPOINT_PREFIX}${sha256Hex(`${conversationId}\0${scopeKey}`).slice(0, 32)}`;
}

function normalizeResumeWindowOverride(raw: number | undefined): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  const n = Math.floor(raw);
  return n >= 1_000 ? Math.min(10_000_000, n) : undefined;
}

/** Appends a trusted attachment segment to dynamic context parts and records its exact offset/length/sha256 by construction. */
export function appendTrustedDynamicContextSegment(
  baseParts: readonly string[],
  trustedSegment: string | null | undefined,
): { readonly dynamicContext: string; readonly segment: S2ResumeAttachmentSegmentRef | undefined } {
  const base = baseParts.join("\n\n");
  if (typeof trustedSegment !== "string" || trustedSegment.length === 0) {
    return { dynamicContext: base, segment: undefined };
  }
  const offset = base.length > 0 ? base.length + 2 : 0;
  const dynamicContext = base.length > 0 ? `${base}\n\n${trustedSegment}` : trustedSegment;
  return { dynamicContext, segment: { offset, length: trustedSegment.length, sha256: sha256Hex(trustedSegment) } };
}

function isValidTrustedSegmentSlice(dynamicContext: string, seg: S2ResumeAttachmentSegmentRef): boolean {
  const end = seg.offset + seg.length;
  if (seg.offset < 0 || seg.length <= 0 || end !== dynamicContext.length) return false;
  if (seg.offset > 0 && dynamicContext.slice(seg.offset - 2, seg.offset) !== "\n\n") return false;
  return sha256Hex(dynamicContext.slice(seg.offset, end)) === seg.sha256;
}

function isDirIntact(dataDir: string, cmp: string): boolean {
  try { assertArtifactsDirIntegrity(dataDir, cmp); return true; } catch { return false; }
}
function listSessionIds(store: CompartmentEnvelopeStore, cmp: string, prefix: string): string[] {
  try { return store.listCompartmentArtifactIds(cmp, "sessions", prefix); } catch { return []; }
}
function safeLoadSession<T>(store: CompartmentEnvelopeStore, cmp: string, id: string): T | null {
  try { return store.loadCompartmentArtifact<T>(cmp, "sessions", id); } catch { return null; }
}
function isExcludedOrigin(
  botId: string | null | undefined, cmpId: string | null | undefined,
  excludedBotIds?: ReadonlySet<string>, excludedCmpIds?: ReadonlySet<string>,
): boolean {
  return Boolean((botId && excludedBotIds?.has(botId)) || (cmpId && excludedCmpIds?.has(cmpId)));
}

export function isPersistedOriginExcluded(
  origin: {
    producerBotId?: string | null;
    producerCompartmentId?: string | null;
    contributingBotIds?: readonly string[];
    contributingCompartmentIds?: readonly string[];
  },
  excludedBotIds?: ReadonlySet<string>,
  excludedCmpIds?: ReadonlySet<string>,
): boolean {
  if (isExcludedOrigin(origin.producerBotId, origin.producerCompartmentId, excludedBotIds, excludedCmpIds)) return true;
  if (origin.contributingBotIds?.some((id) => excludedBotIds?.has(id))) return true;
  if (origin.contributingCompartmentIds?.some((id) => excludedCmpIds?.has(id))) return true;
  return false;
}

/**
 * Scrubs messages attributed to excluded Bots (including L2 checkpoints via `contributingBotIds`) and enforces strict
 * `assistant(toolCalls) <-> toolResult` pairing + leading `user` message invariant (`RT3-W3-B1`).
 */
export function scrubAndRepairPersistedHistory(
  messages: readonly S2PersistedHistoryMessage[],
  excludedBotIds?: ReadonlySet<string>,
  excludedCmpIds?: ReadonlySet<string>,
): { messages: S2PersistedHistoryMessage[]; turnHistoryStartIndex: number; removedCount: number } {
  const filtered: S2PersistedHistoryMessage[] = [];
  let removedCount = 0;
  for (const m of messages) {
    if (isPersistedOriginExcluded(m, excludedBotIds, excludedCmpIds)) {
      removedCount += 1;
      continue;
    }
    filtered.push(m);
  }
  const paired: S2PersistedHistoryMessage[] = [];
  for (let i = 0; i < filtered.length; i += 1) {
    const m = filtered[i]!;
    if (m.role === "system" || m.role === "user") {
      paired.push(m);
      continue;
    }
    if (m.role === "toolResult") {
      removedCount += 1;
      continue;
    }
    if (!m.toolCalls || m.toolCalls.length === 0) {
      paired.push(m);
      continue;
    }
    const trailing: S2PersistedHistoryMessage[] = [];
    let j = i + 1;
    while (j < filtered.length && (filtered[j]!.role === "toolResult" || filtered[j]!.role === "system")) {
      trailing.push(filtered[j]!);
      j += 1;
    }
    const presentResultIds = new Set<string>();
    for (const t of trailing) {
      if (t.role === "toolResult" && t.toolCallId) presentResultIds.add(t.toolCallId);
    }
    const validToolCalls = m.toolCalls.filter((tc) => presentResultIds.has(tc.id));
    const validIds = new Set(validToolCalls.map((tc) => tc.id));
    const seenResultIds = new Set<string>();
    if (validToolCalls.length > 0) {
      paired.push({ ...m, toolCalls: validToolCalls });
      for (const t of trailing) {
        if (t.role === "system") paired.push(t);
        else if (t.role === "toolResult" && t.toolCallId && validIds.has(t.toolCallId) && !seenResultIds.has(t.toolCallId)) {
          seenResultIds.add(t.toolCallId);
          paired.push(t);
        } else {
          removedCount += 1;
        }
      }
    } else {
      if (m.content.trim().length > 0) {
        const { toolCalls: _drop, ...rest } = m;
        paired.push(rest);
      } else {
        removedCount += 1;
      }
      for (const t of trailing) {
        if (t.role === "system") paired.push(t);
        else removedCount += 1;
      }
    }
    i = j - 1;
  }
  const firstNonSys = paired.findIndex((m) => m.role !== "system");
  if (firstNonSys >= 0 && paired[firstNonSys]!.role !== "user") {
    paired.splice(firstNonSys, 0, { role: "user", content: "[Prior context omitted]", isCurrentTurn: false });
  }
  const turnStartIdx = paired.findIndex((m) => m.isCurrentTurn !== false);
  return {
    messages: paired,
    turnHistoryStartIndex: turnStartIdx >= 0 ? turnStartIdx : paired.length,
    removedCount,
  };
}
function loadVaultSnapshot(store: CompartmentEnvelopeStore, cmp: string, conversationId: string): S2PersistedVaultSnapshot | null {
  const parsed = S2PersistedVaultSnapshotSchema.safeParse(safeLoadSession(store, cmp, buildVaultArtifactId(conversationId)));
  return parsed.success && parsed.data.conversationId === conversationId && parsed.data.compartmentId === cmp ? parsed.data : null;
}

function secureDeleteArtifactFile(
  dataDir: string, compartmentId: string, subdir: "sessions" | "effects", fileName: string, segId: string,
): boolean {
  assertSafeArtifactSegment(compartmentId, "CompartmentId");
  assertSafeArtifactSegment(segId, "ArtifactId");
  assertArtifactsDirIntegrity(dataDir, compartmentId);
  const filePath = path.join(path.resolve(dataDir), "artifacts", compartmentId, subdir, fileName);
  let st: fs.Stats;
  try { st = fs.lstatSync(filePath); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
  if (!st.isSymbolicLink() && st.isFile() && st.nlink === 1) {
    if (process.platform !== "win32" && (st.mode & 0o777) !== 0o600) fs.chmodSync(filePath, 0o600);
    secureDeleteFile(filePath);
    return true;
  }
  if (st.isSymbolicLink() || st.isFile()) { fs.unlinkSync(filePath); return true; }
  return false;
}

function secureDeleteSessionArtifact(dataDir: string, compartmentId: string, artifactId: string): boolean {
  return secureDeleteArtifactFile(dataDir, compartmentId, "sessions", `${artifactId}.enc.json`, artifactId);
}

function secureDeleteEffectEnvelope(dataDir: string, compartmentId: string, effectId: string): boolean {
  return secureDeleteArtifactFile(dataDir, compartmentId, "effects", `${effectId}.envelope.json`, effectId);
}

function evictVaultEntries(candidates: Iterable<S2PersistedVaultEntry>): S2PersistedVaultEntry[] {
  const sized: Array<{ entry: S2PersistedVaultEntry; bytes: number }> = [];
  for (const entry of candidates) {
    const bytes = Buffer.byteLength(JSON.stringify(entry), "utf8");
    if (bytes <= S2_MAX_PERSISTED_VAULT_BYTES - 2) sized.push({ entry, bytes });
  }
  const trimmed = sized.length > S2_MAX_PERSISTED_VAULT_ENTRIES ? sized.slice(-S2_MAX_PERSISTED_VAULT_ENTRIES) : sized;
  let start = 0;
  let totalBytes = trimmed.length === 0 ? 2 : 2 + trimmed.reduce((sum, x) => sum + x.bytes, 0) + (trimmed.length - 1);
  while (start < trimmed.length && totalBytes > S2_MAX_PERSISTED_VAULT_BYTES) {
    totalBytes -= trimmed[start]!.bytes + (trimmed.length - start > 1 ? 1 : 0);
    start += 1;
  }
  return trimmed.slice(start).map((x) => x.entry);
}

export function saveS2TurnTrajectory(params: {
  dataDir: string; kernel: Microkernel; trajectory: S2PersistedTurnTrajectory;
}): void {
  const parsed = S2PersistedTurnTrajectorySchema.parse(params.trajectory);
  assertArtifactsDirIntegrity(params.dataDir, parsed.compartmentId);
  openStore(params.dataDir, params.kernel).saveCompartmentArtifact(
    parsed.compartmentId, "sessions", buildTraceArtifactId(parsed.turnId), parsed, parsed.createdAtMs,
  );
}

export function loadRecentS2Trajectories(params: {
  dataDir: string; kernel: Microkernel; compartmentId: string; conversationId: string;
  turnIds: readonly string[]; excludedBotIds?: ReadonlySet<string>;
  excludedCompartmentIds?: ReadonlySet<string>; maxTurns?: number; maxTokens?: number;
}): S2PersistedTurnTrajectory[] {
  const maxTurns = Math.max(0, Math.floor(params.maxTurns ?? S2_PERSISTED_TRAJECTORY_MAX_TURNS));
  const maxTokens = Math.max(0, Math.floor(params.maxTokens ?? S2_PERSISTED_TRAJECTORY_MAX_TOKENS));
  if (maxTurns === 0 || maxTokens === 0 || params.turnIds.length === 0) return [];
  if (params.excludedCompartmentIds?.has(params.compartmentId) || !isDirIntact(params.dataDir, params.compartmentId)) return [];
  const envStore = openStore(params.dataDir, params.kernel);
  const collected: S2PersistedTurnTrajectory[] = [];
  const seen = new Set<string>();
  let usedTokens = 0;
  for (let i = params.turnIds.length - 1; i >= 0 && collected.length < maxTurns; i -= 1) {
    const turnId = params.turnIds[i];
    if (!turnId || seen.has(turnId)) continue;
    seen.add(turnId);
    const parsed = S2PersistedTurnTrajectorySchema.safeParse(
      safeLoadSession(envStore, params.compartmentId, buildTraceArtifactId(turnId)),
    );
    if (!parsed.success) continue;
    const traj = parsed.data;
    if (traj.conversationId !== params.conversationId || traj.compartmentId !== params.compartmentId) continue;
    if (isExcludedOrigin(traj.botId, traj.botCompartmentId, params.excludedBotIds, params.excludedCompartmentIds)) continue;
    const repairedMsgs = traj.messages.some((m) => isPersistedOriginExcluded(m, params.excludedBotIds, params.excludedCompartmentIds))
      ? scrubAndRepairPersistedHistory(traj.messages, params.excludedBotIds, params.excludedCompartmentIds).messages
      : traj.messages;
    const effectiveTraj = repairedMsgs === traj.messages ? traj : { ...traj, messages: repairedMsgs };
    const tokens = estimateMemoryTokens(JSON.stringify(effectiveTraj.messages));
    if (usedTokens + tokens > maxTokens) {
      if (collected.length > 0) break;
      continue;
    }
    collected.push(effectiveTraj);
    usedTokens += tokens;
  }
  return collected.reverse();
}

export function saveS2ConversationVault(params: {
  dataDir: string; kernel: Microkernel; compartmentId: string; conversationId: string;
  spaceId: string | null; botId: string | null; newEntries: readonly S2PersistedVaultEntry[]; nowMs?: number;
}): S2PersistedVaultSnapshot {
  assertArtifactsDirIntegrity(params.dataDir, params.compartmentId);
  const envStore = openStore(params.dataDir, params.kernel);
  const existing = loadVaultSnapshot(envStore, params.compartmentId, params.conversationId);
  const merged = new Map<string, S2PersistedVaultEntry>();
  for (const e of existing?.entries ?? []) merged.set(e.resultId, e);
  for (const rawEntry of params.newEntries) {
    const entry = S2PersistedVaultEntrySchema.parse(rawEntry);
    merged.delete(entry.resultId);
    merged.set(entry.resultId, entry);
  }
  const resolvedBotId =
    existing && existing.botId !== params.botId && existing.entries.some((e) => e.producerBotId !== params.botId)
      ? null : params.botId;
  const snapshot = S2PersistedVaultSnapshotSchema.parse({
    version: 1, conversationId: params.conversationId, spaceId: params.spaceId,
    botId: resolvedBotId, compartmentId: params.compartmentId,
    updatedAtMs: params.nowMs ?? Date.now(), entries: evictVaultEntries(merged.values()),
  });
  envStore.saveCompartmentArtifact(
    params.compartmentId, "sessions", buildVaultArtifactId(params.conversationId), snapshot, snapshot.updatedAtMs,
  );
  return snapshot;
}

export function loadS2ConversationVault(params: {
  dataDir: string; kernel: Microkernel; compartmentId: string; conversationId: string;
  excludedBotIds?: ReadonlySet<string>; excludedCompartmentIds?: ReadonlySet<string>;
  callerBotId?: string | null; callerBotCompartmentId?: string | null;
}): S2PersistedVaultEntry[] {
  if (params.excludedCompartmentIds?.has(params.compartmentId) || !isDirIntact(params.dataDir, params.compartmentId)) return [];
  const snap = loadVaultSnapshot(openStore(params.dataDir, params.kernel), params.compartmentId, params.conversationId);
  if (!snap || (snap.botId && params.excludedBotIds?.has(snap.botId))) return [];
  return snap.entries.filter((e) => {
    if (isExcludedOrigin(e.producerBotId, e.producerCompartmentId, params.excludedBotIds, params.excludedCompartmentIds)) return false;
    // Strict subject isolation for mounted Bots: a Bot may recall only its own vault outputs, never Human or sibling-Bot outputs.
    if (params.callerBotId) {
      if (e.producerBotId !== params.callerBotId) return false;
      if (params.callerBotCompartmentId && e.producerCompartmentId && e.producerCompartmentId !== params.callerBotCompartmentId) return false;
    }
    return true;
  });
}

const BASELINE_SKIP_DIRS = new Set([".git", "node_modules", ".silan-tmp"]);
const BASELINE_SENSITIVE_FILES = new Set([".ds_store", ".env", ".npmrc", ".pypirc", ".netrc"]);
const MAX_BASELINE_SCAN_DEPTH = 4;
const MAX_BASELINE_SCAN_FILES = 256;
const MAX_BASELINE_VISITED = 1024;
const MAX_BASELINE_HASH_FILE_BYTES = 512 * 1024;
const MAX_BASELINE_TOTAL_HASH_BYTES = 4 * 1024 * 1024;

function readSpaceMountedFoldersFromDaemonDb(dataDir: string, spaceId: string, compartmentId: string): string[] {
  const dbPath = path.join(path.resolve(dataDir), "daemon.sqlite");
  if (!fs.existsSync(dbPath)) return [];
  let roDb: DatabaseSync | null = null;
  try {
    roDb = new DatabaseSync(dbPath, { readOnly: true });
    const row = roDb
      .prepare(
        `SELECT mounted_folders_json FROM spaces WHERE id = ? AND compartment_id = ? AND COALESCE(lifecycle_state, 'active') = 'active' LIMIT 1`,
      )
      .get(spaceId, compartmentId) as { mounted_folders_json?: unknown } | undefined;
    if (!row || typeof row.mounted_folders_json !== "string") return [];
    const parsed = JSON.parse(row.mounted_folders_json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : [];
  } catch {
    return [];
  } finally {
    try { roDb?.close(); } catch { /* ignore */ }
  }
}

/** Bounded, PathGuard-enforced mounted-folder file fingerprint scan skipping hidden/sensitive dirs, symlinks, and hardlinks. */
export function scanSpaceMountedFilesBaseline(params: {
  readonly dataDir: string;
  readonly mountedFolders: readonly string[];
  readonly secretsDir?: string;
}): S2MountedFilesBaseline | undefined {
  if (params.mountedFolders.length === 0) return undefined;
  const secretsDir = params.secretsDir ?? path.join(params.dataDir, "secrets");
  const preimageDir = path.join(params.dataDir, "preimages");
  const mountedRoots: string[] = [];
  const seenRoots = new Set<string>();
  const byPath = new Map<string, S2MountedFileFingerprint>();
  let visited = 0;
  let hashedBytes = 0;
  let truncated = false;

  for (const rawMount of params.mountedFolders) {
    let guard: PathGuard;
    try {
      guard = new PathGuard({ mountedFolders: [rawMount], secretsDir, preimageDir, kernelDir: params.dataDir });
    } catch {
      continue;
    }
    const root = guard.getCanonicalMounts()[0];
    if (!root || seenRoots.has(root)) continue;
    seenRoots.add(root);
    mountedRoots.push(root);

    const walk = (dir: string, depth: number): void => {
      if (depth > MAX_BASELINE_SCAN_DEPTH) {
        truncated = true;
        return;
      }
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      } catch {
        return;
      }
      for (const entry of entries) {
        if (visited >= MAX_BASELINE_VISITED || byPath.size >= MAX_BASELINE_SCAN_FILES) {
          truncated = true;
          return;
        }
        visited += 1;
        if (entry.isSymbolicLink()) continue;
        const lower = entry.name.toLowerCase();
        if (entry.isDirectory()) {
          if (entry.name.startsWith(".") || BASELINE_SKIP_DIRS.has(lower)) continue;
          const childDir = path.join(dir, entry.name);
          try { guard.resolveAndValidate(childDir); } catch { continue; }
          walk(childDir, depth + 1);
          continue;
        }
        if (!entry.isFile()) continue;
        if (BASELINE_SENSITIVE_FILES.has(lower) || lower.startsWith(".env.") || lower.startsWith(".silan-tmp-")) continue;
        const childFull = path.join(dir, entry.name);
        try {
          const resolved = guard.resolveAndValidate(childFull);
          const st = resolved.existingStat;
          if (!resolved.exists || !st || st.isSymbolicLink() || !st.isFile() || st.nlink > 1) continue;
          const sizeBytes = Math.max(0, st.size);
          const mtimeMs = Math.max(0, Math.floor(st.mtimeMs));
          let fileSha256: string | null = null;
          if (sizeBytes <= MAX_BASELINE_HASH_FILE_BYTES && hashedBytes + sizeBytes <= MAX_BASELINE_TOTAL_HASH_BYTES) {
            const read = guard.readRegularFileChecked(resolved, MAX_BASELINE_HASH_FILE_BYTES);
            if (!read.existed) continue;
            fileSha256 = crypto.createHash("sha256").update(read.content).digest("hex");
            hashedBytes += read.content.byteLength;
          }
          byPath.set(resolved.canonicalTarget, { path: resolved.canonicalTarget, sha256: fileSha256, sizeBytes, mtimeMs });
        } catch { /* skip unreadable, symlinked, or guarded entry */ }
      }
    };
    walk(root, 0);
  }

  if (mountedRoots.length === 0) return undefined;
  const files = [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
  return { mountedRoots: mountedRoots.slice(0, 32), files, truncated };
}

export function saveS2ResumeSnapshot(params: {
  dataDir: string;
  kernel: Microkernel;
  snapshot: S2ResumeSnapshot;
  attachmentSegment?: S2ResumeAttachmentSegmentRef;
  s2ContextWindowOverride?: number;
  memoryValidAtMs?: number;
  memoryTargetRef?: string;
  memoryTimeZone?: string;
  turnProfile?: string;
  mountedFolders?: readonly string[];
  captureMountedFilesBaseline?: boolean;
}): void {
  const boundedVault = evictVaultEntries(params.snapshot.vaultSnapshot ?? []);
  const parsed = S2ResumeSnapshotSchema.parse({ ...params.snapshot, vaultSnapshot: boundedVault });
  assertArtifactsDirIntegrity(params.dataDir, parsed.compartmentId);
  const envStore = openStore(params.dataDir, params.kernel);
  envStore.saveCompartmentArtifact(
    parsed.compartmentId, "sessions", buildResumeArtifactId(parsed.fiberId), parsed, parsed.createdAtMs,
  );
  const metaArtId = buildResumeMetaArtifactId(parsed.fiberId);
  const segParsed = params.attachmentSegment ? S2ResumeAttachmentSegmentRefSchema.safeParse(params.attachmentSegment) : null;
  const validSeg = segParsed?.success && isValidTrustedSegmentSlice(parsed.dynamicContext, segParsed.data) ? segParsed.data : undefined;
  const windowCap = normalizeResumeWindowOverride(params.s2ContextWindowOverride);
  const memValidAtMs =
    typeof params.memoryValidAtMs === "number" && Number.isFinite(params.memoryValidAtMs) && params.memoryValidAtMs >= 0
      ? Math.floor(params.memoryValidAtMs)
      : undefined;
  const memTargetRef =
    typeof params.memoryTargetRef === "string" && params.memoryTargetRef.trim().length >= 2 && params.memoryTargetRef.trim().length <= 48
      ? params.memoryTargetRef.trim()
      : undefined;
  const memTimeZone =
    typeof params.memoryTimeZone === "string" && params.memoryTimeZone.trim().length >= 1 && params.memoryTimeZone.trim().length <= 64
      ? params.memoryTimeZone.trim()
      : undefined;
  const turnProfile =
    typeof params.turnProfile === "string" && params.turnProfile.trim().length >= 1 && params.turnProfile.trim().length <= 80
      ? params.turnProfile.trim()
      : undefined;
  const resolvedMounts =
    params.captureMountedFilesBaseline === false
      ? []
      : (params.mountedFolders ?? readSpaceMountedFoldersFromDaemonDb(params.dataDir, parsed.spaceId, parsed.compartmentId));
  const mountedFilesBaseline =
    resolvedMounts.length > 0
      ? scanSpaceMountedFilesBaseline({ dataDir: params.dataDir, mountedFolders: resolvedMounts })
      : undefined;
  if (
    validSeg !== undefined ||
    windowCap !== undefined ||
    mountedFilesBaseline !== undefined ||
    memValidAtMs !== undefined ||
    memTargetRef !== undefined ||
    memTimeZone !== undefined ||
    turnProfile !== undefined
  ) {
    const meta = S2ResumePrivateMetaSchema.parse({
      version: 1,
      kind: "resume_private_meta",
      fiberId: parsed.fiberId,
      spaceId: parsed.spaceId,
      compartmentId: parsed.compartmentId,
      runId: parsed.runId,
      turnId: parsed.turnId,
      conversationId: parsed.conversationId,
      actorId: parsed.actorId,
      actorScope: parsed.actorScope,
      botId: parsed.botId,
      botCompartmentId: parsed.botCompartmentId,
      provider: parsed.provider,
      modelId: parsed.modelId,
      dynamicContextSha256: sha256Hex(parsed.dynamicContext),
      ...(validSeg !== undefined ? { attachmentSegment: validSeg } : {}),
      ...(windowCap !== undefined ? { s2ContextWindowOverride: windowCap } : {}),
      ...(mountedFilesBaseline !== undefined ? { mountedFilesBaseline } : {}),
      ...(memValidAtMs !== undefined ? { memoryValidAtMs: memValidAtMs } : {}),
      ...(memTargetRef !== undefined ? { memoryTargetRef: memTargetRef } : {}),
      ...(memTimeZone !== undefined ? { memoryTimeZone: memTimeZone } : {}),
      ...(turnProfile !== undefined ? { turnProfile } : {}),
      createdAtMs: parsed.createdAtMs,
    });
    envStore.saveCompartmentArtifact(parsed.compartmentId, "sessions", metaArtId, meta, parsed.createdAtMs);
  } else {
    try { secureDeleteSessionArtifact(params.dataDir, parsed.compartmentId, metaArtId); } catch { /* best-effort */ }
  }
}

export interface PreparedMountedFileBaselineEntry {
  readonly path: string;
  readonly label: string;
  readonly preSuspendExisted: boolean;
  readonly preSuspendSha256: string | null;
}

export function encodeMountedFileFingerprintVersion(f: { sha256: string | null; sizeBytes: number; mtimeMs: number }): string {
  return f.sha256 ?? `size:${f.sizeBytes}:mtime:${f.mtimeMs}`;
}

export function prepareMountedFileComparisonFromBaseline(params: {
  readonly preSuspendBaseline: S2MountedFilesBaseline | null;
  readonly liveScan: S2MountedFilesBaseline | undefined;
  readonly phase1CommittedShaByPath: ReadonlyMap<string, string>;
  readonly rejectedManifestFiles?: ReadonlyArray<{
    readonly path: string;
    readonly canonicalPath?: string;
    readonly expectedPreState: { readonly existed: boolean; readonly sha256: string | null };
  }>;
  readonly snapshotCreatedAtMs: number;
}): {
  readonly fileBaselines: PreparedMountedFileBaselineEntry[];
  readonly liveByPath: ReadonlyMap<string, S2MountedFileFingerprint>;
} {
  const { preSuspendBaseline, liveScan, phase1CommittedShaByPath, rejectedManifestFiles, snapshotCreatedAtMs } = params;
  const liveByPath = new Map((liveScan?.files ?? []).map((f) => [f.path, f]));
  const knownRoots = [...new Set([...(liveScan?.mountedRoots ?? []), ...(preSuspendBaseline?.mountedRoots ?? [])])];
  const formatRelLabel = (targetPath: string): string => {
    for (const root of knownRoots) {
      const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
      if (targetPath.startsWith(prefix)) return path.relative(root, targetPath).split(path.sep).join("/");
    }
    return path.basename(targetPath) || targetPath;
  };
  const fileBaselines: PreparedMountedFileBaselineEntry[] = [];
  const seen = new Set<string>();
  const pushBase = (p: string, preSuspendExisted: boolean, preSuspendSha256: string | null) => {
    if (!p || seen.has(p)) return;
    seen.add(p);
    fileBaselines.push({ path: p, label: formatRelLabel(p), preSuspendExisted, preSuspendSha256 });
  };
  if (preSuspendBaseline) {
    for (const b of preSuspendBaseline.files) {
      pushBase(b.path, true, phase1CommittedShaByPath.get(b.path) ?? encodeMountedFileFingerprintVersion(b));
    }
    for (const f of rejectedManifestFiles ?? []) {
      pushBase(f.canonicalPath || f.path, f.expectedPreState.existed, f.expectedPreState.sha256);
    }
    for (const cur of liveScan?.files ?? []) {
      if (seen.has(cur.path)) continue;
      const committedSha = phase1CommittedShaByPath.get(cur.path);
      if (committedSha !== undefined) {
        pushBase(cur.path, true, committedSha);
      } else if (!preSuspendBaseline.truncated || cur.mtimeMs > snapshotCreatedAtMs) {
        pushBase(cur.path, false, null);
      }
    }
  } else {
    for (const f of rejectedManifestFiles ?? []) {
      pushBase(f.canonicalPath || f.path, f.expectedPreState.existed, f.expectedPreState.sha256);
    }
    for (const cur of liveScan?.files ?? []) {
      if (seen.has(cur.path)) continue;
      const committedSha = phase1CommittedShaByPath.get(cur.path);
      if (committedSha !== undefined && cur.sha256 === committedSha) continue;
      if (cur.mtimeMs > snapshotCreatedAtMs) pushBase(cur.path, true, "pre_pause");
    }
  }
  return { fileBaselines, liveByPath };
}

export function loadS2ResumeMountedFilesBaseline(params: {
  readonly dataDir: string;
  readonly kernel: Microkernel;
  readonly snapshot: S2ResumeSnapshot;
  readonly expectedSpaceId: string;
  readonly expectedCompartmentId: string;
}): S2MountedFilesBaseline | null {
  const { snapshot } = params;
  if (!isDirIntact(params.dataDir, params.expectedCompartmentId)) return null;
  const envStore = openStore(params.dataDir, params.kernel);
  const parsed = S2ResumePrivateMetaSchema.safeParse(
    safeLoadSession(envStore, params.expectedCompartmentId, buildResumeMetaArtifactId(snapshot.fiberId)),
  );
  if (!parsed.success || !parsed.data.mountedFilesBaseline) return null;
  const meta = parsed.data;
  if (
    meta.fiberId !== snapshot.fiberId ||
    meta.spaceId !== params.expectedSpaceId ||
    meta.spaceId !== snapshot.spaceId ||
    meta.compartmentId !== params.expectedCompartmentId ||
    meta.compartmentId !== snapshot.compartmentId ||
    meta.runId !== snapshot.runId ||
    meta.turnId !== snapshot.turnId ||
    meta.conversationId !== snapshot.conversationId ||
    meta.botId !== snapshot.botId ||
    meta.botCompartmentId !== snapshot.botCompartmentId
  ) {
    return null;
  }
  return meta.mountedFilesBaseline ?? null;
}

export function loadAndVerifyS2ResumePrivateMeta(params: {
  dataDir: string;
  kernel: Microkernel;
  snapshot: S2ResumeSnapshot;
  expectedSpaceId: string;
  expectedCompartmentId: string;
  expectedActorId: string;
  expectedBotId: string | null;
  expectedBotCompartmentId: string | null;
}): {
  readonly attachmentSegmentText: string | null;
  readonly s2ContextWindowOverride?: number;
  readonly memoryValidAtMs?: number;
  readonly memoryTargetRef?: string;
  readonly memoryTimeZone?: string;
  readonly turnProfile?: string;
} | null {
  const { snapshot } = params;
  if (!isDirIntact(params.dataDir, params.expectedCompartmentId)) return null;
  const envStore = openStore(params.dataDir, params.kernel);
  const parsed = S2ResumePrivateMetaSchema.safeParse(
    safeLoadSession(envStore, params.expectedCompartmentId, buildResumeMetaArtifactId(snapshot.fiberId)),
  );
  if (!parsed.success) return null;
  const meta = parsed.data;
  if (
    meta.fiberId !== snapshot.fiberId ||
    meta.spaceId !== params.expectedSpaceId ||
    meta.spaceId !== snapshot.spaceId ||
    meta.compartmentId !== params.expectedCompartmentId ||
    meta.compartmentId !== snapshot.compartmentId ||
    meta.runId !== snapshot.runId ||
    meta.turnId !== snapshot.turnId ||
    meta.conversationId !== snapshot.conversationId ||
    meta.actorId !== params.expectedActorId ||
    meta.actorId !== snapshot.actorId ||
    meta.actorScope !== snapshot.actorScope ||
    meta.botId !== params.expectedBotId ||
    meta.botId !== snapshot.botId ||
    meta.botCompartmentId !== params.expectedBotCompartmentId ||
    meta.botCompartmentId !== snapshot.botCompartmentId ||
    meta.provider !== snapshot.provider ||
    meta.modelId !== snapshot.modelId ||
    sha256Hex(snapshot.dynamicContext) !== meta.dynamicContextSha256
  ) {
    return null;
  }
  let attachmentSegmentText: string | null = null;
  if (meta.attachmentSegment) {
    if (!isValidTrustedSegmentSlice(snapshot.dynamicContext, meta.attachmentSegment)) return null;
    attachmentSegmentText = snapshot.dynamicContext.slice(
      meta.attachmentSegment.offset,
      meta.attachmentSegment.offset + meta.attachmentSegment.length,
    );
  }
  return {
    attachmentSegmentText,
    ...(meta.s2ContextWindowOverride !== undefined ? { s2ContextWindowOverride: meta.s2ContextWindowOverride } : {}),
    ...(meta.memoryValidAtMs !== undefined ? { memoryValidAtMs: meta.memoryValidAtMs } : {}),
    ...(meta.memoryTargetRef !== undefined ? { memoryTargetRef: meta.memoryTargetRef } : {}),
    ...(meta.memoryTimeZone !== undefined ? { memoryTimeZone: meta.memoryTimeZone } : {}),
    ...(meta.turnProfile !== undefined ? { turnProfile: meta.turnProfile } : {}),
  };
}

export function loadS2ResumeSnapshot(params: { dataDir: string; kernel: Microkernel; compartmentId: string; fiberId: string }): S2ResumeSnapshot | null {
  if (!isDirIntact(params.dataDir, params.compartmentId)) return null;
  const parsed = S2ResumeSnapshotSchema.safeParse(safeLoadSession(openStore(params.dataDir, params.kernel), params.compartmentId, buildResumeArtifactId(params.fiberId)));
  return parsed.success && parsed.data.fiberId === params.fiberId && parsed.data.compartmentId === params.compartmentId ? parsed.data : null;
}

export function deleteS2ResumeSnapshot(params: { dataDir: string; compartmentId: string; fiberId: string }): boolean {
  const deletedMain = secureDeleteSessionArtifact(params.dataDir, params.compartmentId, buildResumeArtifactId(params.fiberId));
  try { secureDeleteSessionArtifact(params.dataDir, params.compartmentId, buildResumeMetaArtifactId(params.fiberId)); } catch { /* best-effort */ }
  return deletedMain;
}

export function consumeS2ResumeSnapshot(params: { dataDir: string; kernel: Microkernel; compartmentId: string; fiberId: string }): S2ResumeSnapshot | null {
  const snapshot = loadS2ResumeSnapshot(params);
  try { deleteS2ResumeSnapshot({ dataDir: params.dataDir, compartmentId: params.compartmentId, fiberId: params.fiberId }); } catch {
    if (snapshot) throw new Error(`ResumeSnapshotConsumeDeleteFailed: could not delete '${params.fiberId}'`);
  }
  return snapshot;
}

export function purgeConversationS2Artifacts(params: {
  dataDir: string; kernel: Microkernel; compartmentId: string; conversationId: string;
  deletedTurnIds: readonly string[]; preserveSurvivingTraces?: boolean;
}): { purgedCount: number } {
  if (!isDirIntact(params.dataDir, params.compartmentId)) return { purgedCount: 0 };
  let purgedCount = 0;
  const deletedSet = new Set(params.deletedTurnIds);
  const deleteOne = (id: string): void => { try { if (secureDeleteSessionArtifact(params.dataDir, params.compartmentId, id)) purgedCount += 1; } catch { /* skip */ } };
  for (const turnId of deletedSet) deleteOne(buildTraceArtifactId(turnId));
  if (!params.preserveSurvivingTraces) deleteOne(buildVaultArtifactId(params.conversationId));
  const envStore = openStore(params.dataDir, params.kernel);
  const prefixes = params.preserveSurvivingTraces ? (["s2_resume_", S2_COMPACTION_CHECKPOINT_PREFIX] as const) : (["s2_resume_", "s2_trace_", S2_COMPACTION_CHECKPOINT_PREFIX] as const);
  for (const prefix of prefixes) {
    for (const id of listSessionIds(envStore, params.compartmentId, prefix)) {
      const obj = safeLoadSession<Record<string, unknown>>(envStore, params.compartmentId, id);
      if (obj?.conversationId === params.conversationId && (!params.preserveSurvivingTraces || prefix !== "s2_resume_" || (typeof obj.turnId === "string" && deletedSet.has(obj.turnId)))) {
        deleteOne(id);
        if (prefix === "s2_resume_" && typeof obj.fiberId === "string" && obj.fiberId.length > 0) {
          const fiberArtId = `s2_fiber_${obj.fiberId}`;
          const parsedFiber = S2SuspendedFiberStateSchema.safeParse(safeLoadSession(envStore, params.compartmentId, fiberArtId));
          if (parsedFiber.success && parsedFiber.data.hasResumeSnapshot === true) {
            const nowMs = Date.now();
            try { envStore.saveCompartmentArtifact(params.compartmentId, "sessions", fiberArtId, { ...parsedFiber.data, hasResumeSnapshot: false, updatedAtMs: nowMs }, nowMs); } catch { /* best-effort */ }
          }
        }
      }
    }
  }
  return { purgedCount };
}

export function purgeBotOwnedSpaceS2Artifacts(params: {
  dataDir: string; kernel: Microkernel; store: DaemonStore; botId: string; botCompartmentId: string;
}): { purgedCount: number; purgedEntityIds: string[] } {
  const envStore = openStore(params.dataDir, params.kernel);
  const purgedEntityIds = new Set<string>();
  const purgedFiberKeys = new Set<string>();
  let deleted = 0;
  for (const space of params.store.listSpaces({ includeArchived: true })) {
    const cmp = space.compartmentId;
    if (!isDirIntact(params.dataDir, cmp)) continue;
    const excludedBotSet = new Set([params.botId]);
    const excludedCmpSet = new Set([params.botCompartmentId]);
    const isBotOrigin = (o: {
      producerBotId?: string | null;
      producerCompartmentId?: string | null;
      contributingBotIds?: readonly string[];
      contributingCompartmentIds?: readonly string[];
    }): boolean => isPersistedOriginExcluded(o, excludedBotSet, excludedCmpSet);
    for (const prefix of BOT_PURGE_PREFIXES) {
      for (const id of listSessionIds(envStore, cmp, prefix)) {
        const obj = safeLoadSession<Record<string, unknown>>(envStore, cmp, id);
        if (!obj) continue;
        const own = obj.ownership as { ownerBotId?: string | null } | undefined;
        const directlyOwned =
          own?.ownerBotId === params.botId ||
          obj.botId === params.botId ||
          obj.botCompartmentId === params.botCompartmentId;
        if (!directlyOwned) {
          // QA2-W3-B1 & RT3-W3-B1: Scrub shredded Bot's hydrated history, L2 checkpoints & vault entries from surviving cross-speaker s2_resume_* / s2_trace_* snapshots!
          if (prefix === "s2_resume_") {
            const parsedRes = S2ResumeSnapshotSchema.safeParse(obj);
            if (!parsedRes.success) continue;
            const snap = parsedRes.data;
            if (!snap.vaultSnapshot.some(isBotOrigin) && !snap.history.some(isBotOrigin)) continue;
            const repaired = scrubAndRepairPersistedHistory(snap.history, excludedBotSet, excludedCmpSet);
            const scrubbedSnap = S2ResumeSnapshotSchema.parse({
              ...snap,
              history: repaired.messages,
              turnHistoryStartIndex: repaired.turnHistoryStartIndex,
              vaultSnapshot: snap.vaultSnapshot.filter((e) => !isBotOrigin(e)),
            });
            try {
              const removed = secureDeleteSessionArtifact(params.dataDir, cmp, id);
              envStore.saveCompartmentArtifact(cmp, "sessions", id, scrubbedSnap, scrubbedSnap.createdAtMs);
              if (removed) deleted += 1;
            } catch { continue; }
          } else if (prefix === "s2_trace_") {
            const parsedTrace = S2PersistedTurnTrajectorySchema.safeParse(obj);
            if (!parsedTrace.success || !parsedTrace.data.messages.some(isBotOrigin)) continue;
            const repaired = scrubAndRepairPersistedHistory(parsedTrace.data.messages, excludedBotSet, excludedCmpSet);
            const scrubbedTrace = S2PersistedTurnTrajectorySchema.parse({
              ...parsedTrace.data,
              messages: repaired.messages,
            });
            try {
              const removed = secureDeleteSessionArtifact(params.dataDir, cmp, id);
              envStore.saveCompartmentArtifact(cmp, "sessions", id, scrubbedTrace, scrubbedTrace.createdAtMs);
              if (removed) deleted += 1;
            } catch { continue; }
          } else if (prefix === S2_COMPACTION_CHECKPOINT_PREFIX) {
            const contribBots = Array.isArray(obj.contributingBotIds) ? (obj.contributingBotIds as string[]) : [];
            const contribCmps = Array.isArray(obj.contributingCompartmentIds) ? (obj.contributingCompartmentIds as string[]) : [];
            if (isBotOrigin({ contributingBotIds: contribBots, contributingCompartmentIds: contribCmps })) {
              try { if (secureDeleteSessionArtifact(params.dataDir, cmp, id)) deleted += 1; } catch { /* skip */ }
            }
          }
          continue;
        }
        if (typeof obj.batchId === "string" && obj.batchId.length > 0) purgedEntityIds.add(obj.batchId);
        if (typeof obj.fiberId === "string" && obj.fiberId.length > 0) {
          purgedEntityIds.add(obj.fiberId);
          purgedFiberKeys.add(`${SHREDDED_S2_FIBER_META_PREFIX}${hashS2FiberId(space.id, obj.fiberId)}`);
        }
        if (typeof obj.effectId === "string" && obj.effectId.length > 0) {
          purgedEntityIds.add(obj.effectId);
          try { params.kernel.cancelEffect(obj.effectId); } catch { /* already settled or cancelled */ }
          try { if (secureDeleteEffectEnvelope(params.dataDir, cmp, obj.effectId)) deleted += 1; } catch { /* skip */ }
        }
        try { if (secureDeleteSessionArtifact(params.dataDir, cmp, id)) deleted += 1; } catch { continue; }
      }
    }
    for (const id of listSessionIds(envStore, cmp, "s2_vault_")) {
      const parsed = S2PersistedVaultSnapshotSchema.safeParse(safeLoadSession(envStore, cmp, id));
      if (!parsed.success) continue;
      const snap = parsed.data;
      const ownsVault = snap.botId === params.botId;
      if (!ownsVault && !snap.entries.some(isBotOrigin)) continue;
      const surviving = snap.entries.filter((e) => !isBotOrigin(e));
      const cleaned = surviving.length > 0
        ? S2PersistedVaultSnapshotSchema.parse({
            ...snap,
            botId: snap.botId === params.botId ? null : snap.botId,
            updatedAtMs: Date.now(),
            entries: surviving,
          })
        : null;
      try {
        const removed = secureDeleteSessionArtifact(params.dataDir, cmp, id);
        if (cleaned) envStore.saveCompartmentArtifact(cmp, "sessions", id, cleaned, cleaned.updatedAtMs);
        if (removed) deleted += 1;
      } catch { continue; }
    }
  }
  if (purgedFiberKeys.size > 0) {
    params.store.setMetaFlags([...purgedFiberKeys], "1");
  }
  return { purgedCount: deleted, purgedEntityIds: [...purgedEntityIds] };
}

function pickPersistedToolMeta(m: {
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  timestampMs?: number;
  producerBotId?: string | null;
  producerCompartmentId?: string | null;
  contributingBotIds?: readonly string[];
  contributingCompartmentIds?: readonly string[];
  isCurrentTurn?: boolean;
}) {
  return {
    ...(m.toolCallId !== undefined ? { toolCallId: m.toolCallId } : {}),
    ...(m.toolName !== undefined ? { toolName: m.toolName } : {}),
    ...(m.isError !== undefined ? { isError: m.isError } : {}),
    ...(m.timestampMs !== undefined ? { timestampMs: m.timestampMs } : {}),
    ...(m.producerBotId !== undefined ? { producerBotId: m.producerBotId } : {}),
    ...(m.producerCompartmentId !== undefined ? { producerCompartmentId: m.producerCompartmentId } : {}),
    ...(m.contributingBotIds?.length ? { contributingBotIds: [...m.contributingBotIds] } : {}),
    ...(m.contributingCompartmentIds?.length ? { contributingCompartmentIds: [...m.contributingCompartmentIds] } : {}),
    ...(m.isCurrentTurn !== undefined ? { isCurrentTurn: m.isCurrentTurn } : {}),
  };
}

/** Rebuilds live `S2HistoryMessage[]` from a persisted `S2ResumeSnapshot` with settled pending tool output. */
export function reconstructResumedHistory(
  snapshot: S2ResumeSnapshot,
  registry: S2ToolRegistry,
  settledContent: string,
  toolResultIsError: boolean,
  toolsRemoved: readonly string[],
  nowMs: number,
): S2HistoryMessage[] | null {
  const hasOriginatingCall = snapshot.history.some(
    (m) => m.role === "assistant" && m.toolCalls?.some((tc) => tc.id === snapshot.pendingToolCallId),
  );
  if (!hasOriginatingCall) return null;
  const out: S2HistoryMessage[] = [];
  let replaced = false;
  for (const m of snapshot.history) {
    if (m.role === "toolResult" && m.toolCallId === snapshot.pendingToolCallId) {
      replaced = true;
      out.push({
        role: "toolResult",
        toolCallId: snapshot.pendingToolCallId,
        toolName: m.toolName ?? snapshot.pendingToolName,
        content: settledContent,
        isError: toolResultIsError,
        timestampMs: nowMs,
        producerBotId: m.producerBotId !== undefined ? m.producerBotId : snapshot.botId,
        producerCompartmentId: m.producerCompartmentId !== undefined ? m.producerCompartmentId : snapshot.botCompartmentId,
        isCurrentTurn: true,
      });
      continue;
    }
    const toolsAdded = m.toolsAddedNames?.map((n) => registry.get(n)?.descriptor).filter((d): d is S2ToolDescriptor => Boolean(d));
    out.push({
      role: m.role, content: m.content, ...pickPersistedToolMeta(m), ...(m.sections ? { sections: { ...m.sections } } : {}),
      ...(toolsAdded?.length ? { toolsAdded } : {}), ...(m.toolsRemovedNames?.length ? { toolsRemoved: m.toolsRemovedNames.map((name) => ({ name })) } : {}),
      ...(m.toolCalls?.length ? { toolCalls: m.toolCalls.map((tc) => ({ id: tc.id, name: tc.name, arguments: tc.arguments })) } : {}),
    });
  }
  if (!replaced) return null;
  if (toolsRemoved.length > 0) {
    out.push({ role: "system", content: "", toolsRemoved: toolsRemoved.map((name) => ({ name })), timestampMs: nowMs, isCurrentTurn: true });
  }
  return out;
}
