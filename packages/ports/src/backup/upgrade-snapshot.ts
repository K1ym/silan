import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fsyncDir, secureDeleteFile, zeroBuffer } from "../../../secrets/src/index.ts";

export const UPGRADE_SNAPSHOTS_DIR_NAME = ".upgrade-snapshots";
export const PENDING_ROLLBACK_FILE_NAME = "pending-rollback.json";
export const MAX_UPGRADE_SNAPSHOTS_CAP = 5;
const UPGRADE_SNAPSHOT_ID_RX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;

export class UpgradeSnapshotError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "UpgradeSnapshotError";
    this.code = code;
  }
}

export type UpgradeSnapshotEntryKind = "sqlite" | "secret" | "artifact";

export interface UpgradeSnapshotEntry {
  readonly relativePath: string;
  readonly kind: UpgradeSnapshotEntryKind;
  readonly sizeBytes: number;
  readonly sha256: string;
}
export interface UpgradeSnapshotManifest {
  readonly formatVersion: 1;
  readonly snapshotId: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly createdAtMs: number;
  readonly entries: UpgradeSnapshotEntry[];
  readonly summary: {
    readonly sqliteCount: number;
    readonly secretCount: number;
    readonly artifactCount?: number;
    readonly totalBytes: number;
  };
}
export interface CreatePreUpgradeSnapshotOptions {
  readonly dataDir: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly snapshotId?: string;
  readonly maxSnapshots?: number;
  readonly nowMs?: () => number;
}
export interface PreUpgradeSnapshotSummary {
  readonly snapshotId: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly createdAtMs: number;
  readonly entriesCount: number;
  readonly summary: UpgradeSnapshotManifest["summary"];
  readonly manifest: UpgradeSnapshotManifest;
  readonly prunedSnapshotIds: string[];
}
export interface VerifyPreUpgradeSnapshotResult {
  readonly valid: boolean;
  readonly snapshotId: string;
  readonly checkedFiles: number;
  readonly sqliteChecked: number;
  readonly errors: string[];
  readonly manifest?: UpgradeSnapshotManifest;
}
export interface RollbackPreUpgradeSnapshotResult {
  readonly snapshotId: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly restoredEntries: number;
  readonly verifiedChecksums: number;
  readonly sqliteIntegrityChecked: number;
  readonly cleanedWalFiles: number;
  readonly removedExtraSecretFiles: number;
  readonly removedExtraArtifactFiles: number;
}
export type UpgradeRollbackResult = RollbackPreUpgradeSnapshotResult;
export interface StagePendingUpgradeRollbackResult {
  readonly snapshotId: string;
  readonly stagedAtMs: number;
  readonly manifest: UpgradeSnapshotManifest;
}
export interface ApplyPendingUpgradeRollbackResult {
  readonly applied: boolean;
  readonly snapshotId?: string;
  readonly result?: UpgradeRollbackResult;
}
export interface RunUpgradeWithAutoRollbackOptions {
  readonly dataDir: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly applyUpgrade: (ctx: { readonly dataDir: string; readonly snapshotId: string }) => Promise<void> | void;
  readonly healthCheck?: (ctx: { readonly dataDir: string; readonly snapshotId: string }) => Promise<boolean> | boolean;
  readonly maxSnapshots?: number;
  readonly nowMs?: () => number;
}
export interface RunUpgradeWithAutoRollbackResult {
  readonly ok: boolean;
  readonly rolledBack: boolean;
  readonly snapshotId: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly restoredEntries?: number;
  readonly error?: string;
  readonly rollbackError?: string;
}

export function isValidUpgradeSnapshotId(snapshotId: string): boolean {
  return (
    typeof snapshotId === "string" && UPGRADE_SNAPSHOT_ID_RX.test(snapshotId) &&
    snapshotId !== "." && snapshotId !== ".." && !snapshotId.includes("..") && !snapshotId.includes("/") && !snapshotId.includes("\\")
  );
}

function assertValidVersionLabel(raw: string, label: string): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed || trimmed.length > 128 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new UpgradeSnapshotError("invalid_version", `${label} must be a non-empty string (<= 128 printable chars)`);
  }
  return trimmed;
}

const sha256Hex = (buf: Buffer): string => crypto.createHash("sha256").update(buf).digest("hex");
const isSecretPath = (entry: { kind: UpgradeSnapshotEntryKind; relativePath: string }): boolean =>
  entry.kind === "secret" || entry.relativePath.toLowerCase().startsWith("secrets/");

function assertSafeDataDir(dataDir: string): string {
  if (!dataDir || dataDir.includes("\u0000")) throw new UpgradeSnapshotError("invalid_data_dir", "Invalid dataDir");
  const resolved = path.resolve(dataDir);
  let st: fs.Stats;
  try { st = fs.lstatSync(resolved); } catch { throw new UpgradeSnapshotError("invalid_data_dir", "Data directory does not exist"); }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new UpgradeSnapshotError("invalid_data_dir", "Data directory must be a non-symlink directory");
  return fs.realpathSync(resolved);
}

function assertSafeRelativeEntryPath(relPosix: string): string {
  if (!relPosix || relPosix.includes("\u0000") || relPosix.includes("\\") || relPosix.startsWith("/")) {
    throw new UpgradeSnapshotError("path_traversal_blocked", "Invalid snapshot entry relative path");
  }
  const parts = relPosix.split("/");
  if (parts.some((p) => !p || p === "." || p === ".." || p === UPGRADE_SNAPSHOTS_DIR_NAME)) {
    throw new UpgradeSnapshotError("path_traversal_blocked", "Forbidden path segment in snapshot entry");
  }
  return parts.join("/");
}

function assertNoSymlinkSegments(baseDir: string, relPosix: string): string {
  let cur = baseDir;
  for (const seg of relPosix.split("/")) {
    if (!seg || seg === "." || seg === ".." || seg.includes("\u0000") || seg.includes("\\")) {
      throw new UpgradeSnapshotError("path_traversal_blocked", "Blocked unsafe path segment");
    }
    cur = path.join(cur, seg);
    try {
      if (fs.lstatSync(cur).isSymbolicLink()) throw new UpgradeSnapshotError("symlink_blocked", `Symlink blocked at '${relPosix}'`);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }
  if (cur !== baseDir && !cur.startsWith(`${baseDir}${path.sep}`)) throw new UpgradeSnapshotError("path_traversal_blocked", "Blocked path escape");
  return cur;
}

function ensureSecureDir0700(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dirPath);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new UpgradeSnapshotError("symlink_blocked", "Snapshot dir cannot be a symlink");
  if (process.platform !== "win32") fs.chmodSync(dirPath, 0o700);
}

function readRegularFileNoFollow(filePath: string): Buffer {
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new UpgradeSnapshotError("non_regular_file", "Expected regular file");
    const buf = Buffer.alloc(st.size);
    let offset = 0;
    while (offset < st.size) {
      const n = fs.readSync(fd, buf, offset, st.size - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    return offset === st.size ? buf : buf.subarray(0, offset);
  } finally { fs.closeSync(fd); }
}

function atomicWriteFile0600(destPath: string, data: Buffer): void {
  const parentDir = path.dirname(destPath);
  const tmpPath = path.join(parentDir, `.tmp-upsnap-${process.pid}-${crypto.randomBytes(8).toString("hex")}`);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW, 0o600);
    if (process.platform !== "win32") fs.fchmodSync(fd, 0o600);
    for (let offset = 0; offset < data.byteLength; ) {
      const written = fs.writeSync(fd, data, offset, data.byteLength - offset);
      if (written <= 0) throw new Error("ShortWrite during atomic snapshot write");
      offset += written;
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, destPath);
    fsyncDir(parentDir);
  } catch (err) {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    throw err;
  }
}

function snapshotSqliteConsistent(srcDbPath: string, destSnapPath: string): Buffer {
  const db = new DatabaseSync(srcDbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    db.exec(`VACUUM INTO '${destSnapPath.replace(/'/g, "''")}';`);
  } finally { db.close(); }
  const st = fs.lstatSync(destSnapPath);
  if (st.isSymbolicLink() || !st.isFile()) throw new UpgradeSnapshotError("symlink_blocked", "Snapshot target is not a regular file");
  if (process.platform !== "win32") fs.chmodSync(destSnapPath, 0o600);
  const syncFlags =
    (process.platform === "win32" ? fs.constants.O_RDWR : fs.constants.O_RDONLY) | O_NOFOLLOW;
  const fd = fs.openSync(destSnapPath, syncFlags);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  return readRegularFileNoFollow(destSnapPath);
}

function verifySqliteIntegrityReadOnly(dbPath: string): { ok: boolean; detail: string } {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare("PRAGMA integrity_check;").get() as { integrity_check?: string } | undefined;
    const detail = String(row?.integrity_check ?? "unknown");
    return { ok: detail === "ok", detail };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : "sqlite_open_failed" };
  } finally { try { db?.close(); } catch { /* ignore */ } }
}

function isSnapshotTargetFile(relPosix: string): UpgradeSnapshotEntryKind | null {
  const lower = relPosix.toLowerCase();
  const base = path.posix.basename(lower);
  if (base === "ballast.bin" || base.startsWith(".tmp-") || base.includes(".lock") || base.endsWith("-wal") || base.endsWith("-shm") || base.endsWith("-journal")) {
    return null;
  }
  if (lower.endsWith(".sqlite")) return "sqlite";
  if (lower.startsWith("secrets/") || base === "local-auth.token" || base === "master.key" || base === "kek-envelopes.json") return "secret";
  if (lower.startsWith("artifacts/")) return "artifact";
  return null;
}

function walkSnapshotTargets(rootDir: string, relPrefix = "", out: Array<{ relPosix: string; kind: UpgradeSnapshotEntryKind }> = []) {
  const curDir = relPrefix ? path.join(rootDir, ...relPrefix.split("/")) : rootDir;
  for (const name of fs.readdirSync(curDir).sort()) {
    if (relPrefix === "" && name === UPGRADE_SNAPSHOTS_DIR_NAME) continue;
    const absPath = path.join(curDir, name);
    const st = fs.lstatSync(absPath);
    if (st.isSymbolicLink()) continue;
    const relPosix = relPrefix ? `${relPrefix}/${name}` : name;
    if (st.isDirectory()) walkSnapshotTargets(rootDir, relPosix, out);
    else if (st.isFile()) {
      const kind = isSnapshotTargetFile(relPosix);
      if (kind) out.push({ relPosix, kind });
    }
  }
  return out;
}

function secureRemoveDirectoryTree(dirPath: string): void {
  if (!fs.existsSync(dirPath)) return;
  const walk = (cur: string) => {
    for (const name of fs.readdirSync(cur)) {
      const full = path.join(cur, name);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) fs.unlinkSync(full);
      else if (st.isDirectory()) walk(full);
      else if (st.isFile()) {
        try {
          secureDeleteFile(full);
        } catch {
          try { fs.unlinkSync(full); } catch (unlinkErr) {
            if ((unlinkErr as NodeJS.ErrnoException).code !== "ENOENT") throw unlinkErr;
          }
        }
      }
    }
  };
  try { walk(dirPath); } finally { fs.rmSync(dirPath, { recursive: true, force: true }); }
}

function loadManifestChecked(snapshotDir: string, expectedId: string): UpgradeSnapshotManifest {
  const parsed = JSON.parse(readRegularFileNoFollow(path.join(snapshotDir, "manifest.json")).toString("utf8")) as Partial<UpgradeSnapshotManifest>;
  if (parsed.formatVersion !== 1 || parsed.snapshotId !== expectedId || typeof parsed.fromVersion !== "string" || typeof parsed.toVersion !== "string" || typeof parsed.createdAtMs !== "number" || !Array.isArray(parsed.entries) || !parsed.summary) {
    throw new UpgradeSnapshotError("corrupt_manifest", "Snapshot manifest is malformed or corrupted");
  }
  for (const e of parsed.entries) {
    if (
      !e || typeof e.relativePath !== "string" ||
      (e.kind !== "sqlite" && e.kind !== "secret" && e.kind !== "artifact") ||
      typeof e.sizeBytes !== "number" || !/^[a-f0-9]{64}$/.test(String(e.sha256))
    ) {
      throw new UpgradeSnapshotError("corrupt_manifest", "Snapshot manifest contains invalid entry metadata");
    }
    assertSafeRelativeEntryPath(e.relativePath);
  }
  return parsed as UpgradeSnapshotManifest;
}

function getSnapshotsRoot(canonicalDataDir: string, create: boolean): string {
  const root = path.join(canonicalDataDir, UPGRADE_SNAPSHOTS_DIR_NAME);
  if (create) ensureSecureDir0700(root);
  else if (fs.existsSync(root)) {
    const st = fs.lstatSync(root);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new UpgradeSnapshotError("symlink_blocked", "Upgrade snapshots root must be a non-symlink directory");
  }
  return root;
}

/** Atomically captures all active `.sqlite` DBs (via WAL-safe `VACUUM INTO`) & `secrets/` into `0700`/`0600` `<dataDir>/.upgrade-snapshots/<id>` (`F-09.03`). */
export function createPreUpgradeSnapshot(opts: CreatePreUpgradeSnapshotOptions): PreUpgradeSnapshotSummary {
  const canonicalDataDir = assertSafeDataDir(opts.dataDir);
  const fromVersion = assertValidVersionLabel(opts.fromVersion, "fromVersion");
  const toVersion = assertValidVersionLabel(opts.toVersion, "toVersion");
  const now = (opts.nowMs ?? (() => Date.now()))();
  const maxSnapshots = Math.min(MAX_UPGRADE_SNAPSHOTS_CAP, Math.max(1, Math.floor(opts.maxSnapshots ?? MAX_UPGRADE_SNAPSHOTS_CAP)));
  const snapshotId = opts.snapshotId ?? `upsnap_${now}_${crypto.randomBytes(4).toString("hex")}`;
  if (!isValidUpgradeSnapshotId(snapshotId)) throw new UpgradeSnapshotError("invalid_snapshot_id", "Invalid upgrade snapshot ID");

  const snapshotsRoot = getSnapshotsRoot(canonicalDataDir, true);
  const finalDir = path.join(snapshotsRoot, snapshotId);
  try {
    const existingSt = fs.lstatSync(finalDir);
    if (existingSt.isSymbolicLink()) throw new UpgradeSnapshotError("symlink_blocked", "Snapshot target path is a symlink");
    throw new UpgradeSnapshotError("snapshot_already_exists", "Upgrade snapshot ID already exists");
  } catch (err) {
    if (err instanceof UpgradeSnapshotError) throw err;
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }

  const stagingDir = path.join(snapshotsRoot, `.tmp-stage-${process.pid}-${crypto.randomBytes(6).toString("hex")}`);
  const filesRoot = path.join(stagingDir, "files");
  ensureSecureDir0700(stagingDir);
  ensureSecureDir0700(filesRoot);

  const entries: UpgradeSnapshotEntry[] = [];
  let sqliteCount = 0;
  let secretCount = 0;
  let artifactCount = 0;
  let totalBytes = 0;
  try {
    for (const target of walkSnapshotTargets(canonicalDataDir)) {
      const safeRel = assertSafeRelativeEntryPath(target.relPosix);
      const srcAbs = assertNoSymlinkSegments(canonicalDataDir, safeRel);
      const destAbs = assertNoSymlinkSegments(filesRoot, safeRel);
      ensureSecureDir0700(path.dirname(destAbs));

      let bytes: Buffer;
      if (target.kind === "sqlite") {
        bytes = snapshotSqliteConsistent(srcAbs, destAbs);
        const check = verifySqliteIntegrityReadOnly(destAbs);
        if (!check.ok) throw new UpgradeSnapshotError("sqlite_integrity_failed", `Captured SQLite '${safeRel}' failed integrity check: ${check.detail}`);
        sqliteCount += 1;
      } else {
        bytes = readRegularFileNoFollow(srcAbs);
        atomicWriteFile0600(destAbs, bytes);
        if (target.kind === "secret") secretCount += 1;
        else artifactCount += 1;
      }
      const hash = sha256Hex(bytes);
      const sizeBytes = bytes.byteLength;
      if (isSecretPath({ kind: target.kind, relativePath: safeRel })) zeroBuffer(bytes);
      totalBytes += sizeBytes;
      entries.push({ relativePath: safeRel, kind: target.kind, sizeBytes, sha256: hash });
    }

    const manifest: UpgradeSnapshotManifest = {
      formatVersion: 1, snapshotId, fromVersion, toVersion, createdAtMs: now, entries,
      summary: { sqliteCount, secretCount, artifactCount, totalBytes },
    };
    atomicWriteFile0600(path.join(stagingDir, "manifest.json"), Buffer.from(JSON.stringify(manifest, null, 2), "utf8"));
    fs.renameSync(stagingDir, finalDir);
    fsyncDir(snapshotsRoot);

    const prunedSnapshotIds: string[] = [];
    for (const stale of listPreUpgradeSnapshots({ dataDir: canonicalDataDir }).slice(maxSnapshots)) {
      if (stale.snapshotId === snapshotId) continue;
      secureRemoveDirectoryTree(path.join(snapshotsRoot, stale.snapshotId));
      prunedSnapshotIds.push(stale.snapshotId);
    }
    return { snapshotId, fromVersion, toVersion, createdAtMs: now, entriesCount: entries.length, summary: manifest.summary, manifest, prunedSnapshotIds };
  } catch (err) {
    try {
      secureRemoveDirectoryTree(stagingDir);
    } catch {
      // Never mask the primary snapshot error with secondary cleanup failures.
    }
    throw err;
  }
}

/** Lists all valid pre-upgrade snapshots under `<dataDir>/.upgrade-snapshots`, sorted newest-first. */
export function listPreUpgradeSnapshots(opts: { readonly dataDir: string }): PreUpgradeSnapshotSummary[] {
  const canonicalDataDir = assertSafeDataDir(opts.dataDir);
  const snapshotsRoot = getSnapshotsRoot(canonicalDataDir, false);
  if (!fs.existsSync(snapshotsRoot)) return [];
  const summaries: PreUpgradeSnapshotSummary[] = [];
  for (const name of fs.readdirSync(snapshotsRoot).sort()) {
    if (name.startsWith(".tmp-") || name === PENDING_ROLLBACK_FILE_NAME || !isValidUpgradeSnapshotId(name)) continue;
    const snapDir = path.join(snapshotsRoot, name);
    try {
      const st = fs.lstatSync(snapDir);
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
      const manifest = loadManifestChecked(snapDir, name);
      summaries.push({ snapshotId: manifest.snapshotId, fromVersion: manifest.fromVersion, toVersion: manifest.toVersion, createdAtMs: manifest.createdAtMs, entriesCount: manifest.entries.length, summary: manifest.summary, manifest, prunedSnapshotIds: [] });
    } catch { continue; }
  }
  return summaries.sort((a, b) => b.createdAtMs - a.createdAtMs || b.snapshotId.localeCompare(a.snapshotId));
}

/** Verifies every file's SHA-256 checksum, byte size, symlink safety, and SQLite integrity before rollback. */
export function verifyPreUpgradeSnapshot(opts: { readonly dataDir: string; readonly snapshotId: string }): VerifyPreUpgradeSnapshotResult {
  if (!isValidUpgradeSnapshotId(opts.snapshotId)) {
    return { valid: false, snapshotId: "invalid", checkedFiles: 0, sqliteChecked: 0, errors: ["Invalid snapshot ID"] };
  }
  const canonicalDataDir = assertSafeDataDir(opts.dataDir);
  const snapDir = path.join(getSnapshotsRoot(canonicalDataDir, false), opts.snapshotId);
  let snapStat: fs.Stats;
  try {
    snapStat = fs.lstatSync(snapDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { valid: false, snapshotId: opts.snapshotId, checkedFiles: 0, sqliteChecked: 0, errors: ["Snapshot not found"] };
    }
    return { valid: false, snapshotId: opts.snapshotId, checkedFiles: 0, sqliteChecked: 0, errors: [err instanceof Error ? err.message : "Snapshot inaccessible"] };
  }
  if (snapStat.isSymbolicLink() || !snapStat.isDirectory()) {
    return { valid: false, snapshotId: opts.snapshotId, checkedFiles: 0, sqliteChecked: 0, errors: ["Snapshot dir is invalid or a symlink"] };
  }
  try {
    const manifest = loadManifestChecked(snapDir, opts.snapshotId);
    const filesRoot = path.join(snapDir, "files");
    const errors: string[] = [];
    let checkedFiles = 0;
    let sqliteChecked = 0;
    for (const entry of manifest.entries) {
      try {
        const entryPath = assertNoSymlinkSegments(filesRoot, entry.relativePath);
        const bytes = readRegularFileNoFollow(entryPath);
        const actualHash = sha256Hex(bytes);
        const actualSize = bytes.byteLength;
        if (isSecretPath(entry)) zeroBuffer(bytes);
        if (actualSize !== entry.sizeBytes) errors.push(`Size mismatch for '${entry.relativePath}'`);
        else if (actualHash !== entry.sha256) errors.push(`SHA-256 mismatch for '${entry.relativePath}'`);
        else {
          checkedFiles += 1;
          if (entry.kind === "sqlite") {
            const sqlCheck = verifySqliteIntegrityReadOnly(entryPath);
            if (!sqlCheck.ok) errors.push(`SQLite integrity failed for '${entry.relativePath}': ${sqlCheck.detail}`);
            else sqliteChecked += 1;
          }
        }
      } catch (err) {
        errors.push(`Missing/unreadable '${entry.relativePath}': ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return { valid: errors.length === 0, snapshotId: opts.snapshotId, checkedFiles, sqliteChecked, errors, manifest };
  } catch (err) {
    return { valid: false, snapshotId: opts.snapshotId, checkedFiles: 0, sqliteChecked: 0, errors: [err instanceof Error ? err.message : "Verification failed"] };
  }
}

function assertSqliteSidecarsSafe(destPath: string): void {
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const sidecar = `${destPath}${suffix}`;
    let st: fs.Stats;
    try {
      st = fs.lstatSync(sidecar);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new UpgradeSnapshotError("symlink_blocked", `Refusing rollback: SQLite sidecar '${path.basename(sidecar)}' is a symlink or non-regular file`);
    }
  }
}

function removeSqliteSidecarsStrict(destPath: string): number {
  assertSqliteSidecarsSafe(destPath);
  let removed = 0;
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const sidecar = `${destPath}${suffix}`;
    try {
      fs.unlinkSync(sidecar);
      removed += 1;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }
  return removed;
}

/** Best-effort WAL truncate checkpoint for active SQLite databases prior to online rollback. */
export function checkpointDataDirSqlites(dataDir: string): number {
  const canonicalDataDir = assertSafeDataDir(dataDir);
  let checkpointed = 0;
  for (const target of walkSnapshotTargets(canonicalDataDir)) {
    if (target.kind !== "sqlite") continue;
    const dbPath = assertNoSymlinkSegments(canonicalDataDir, target.relPosix);
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(dbPath);
      db.exec("PRAGMA busy_timeout = 2000;");
      db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      checkpointed += 1;
    } catch {
      // Best-effort: DB may already be corrupted before rollback restores it.
    } finally {
      try { db?.close(); } catch { /* ignore */ }
    }
  }
  return checkpointed;
}

/** Atomically restores all SQLite DBs (clearing stale `-wal`/`-shm`/`-journal`) and `secrets/` from a verified snapshot. */
export function rollbackToPreUpgradeSnapshot(opts: { readonly dataDir: string; readonly snapshotId: string }): RollbackPreUpgradeSnapshotResult {
  if (!isValidUpgradeSnapshotId(opts.snapshotId)) throw new UpgradeSnapshotError("invalid_snapshot_id", "Invalid upgrade snapshot ID");
  const canonicalDataDir = assertSafeDataDir(opts.dataDir);
  const snapDir = path.join(getSnapshotsRoot(canonicalDataDir, false), opts.snapshotId);
  let snapStat: fs.Stats;
  try {
    snapStat = fs.lstatSync(snapDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new UpgradeSnapshotError("not_found", "Upgrade snapshot not found");
    throw err;
  }
  if (snapStat.isSymbolicLink() || !snapStat.isDirectory()) {
    throw new UpgradeSnapshotError("symlink_blocked", "Upgrade snapshot directory is invalid or a symlink");
  }

  const verification = verifyPreUpgradeSnapshot({ dataDir: canonicalDataDir, snapshotId: opts.snapshotId });
  if (!verification.valid || !verification.manifest) {
    throw new UpgradeSnapshotError("integrity_failed", `Snapshot failed integrity verification: ${verification.errors.join("; ")}`);
  }
  const manifest = verification.manifest;
  const filesRoot = path.join(snapDir, "files");
  let cleanedWalFiles = 0;

  // Read-only pre-flight across ALL entries & SQLite sidecars before ANY disk mutation (prevents partial rollback).
  const plannedEntries: Array<{
    readonly entry: (typeof manifest.entries)[number];
    readonly srcPath: string;
    readonly destPath: string;
  }> = [];
  for (const entry of manifest.entries) {
    const srcPath = assertNoSymlinkSegments(filesRoot, entry.relativePath);
    const destPath = assertNoSymlinkSegments(canonicalDataDir, entry.relativePath);
    try {
      const destStat = fs.lstatSync(destPath);
      if (destStat.isSymbolicLink() || !destStat.isFile()) {
        throw new UpgradeSnapshotError("symlink_blocked", `Refusing rollback: target '${entry.relativePath}' is a symlink or non-regular file`);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    if (entry.kind === "sqlite") assertSqliteSidecarsSafe(destPath);
    plannedEntries.push({ entry, srcPath, destPath });
  }

  const manifestSet = new Set(manifest.entries.map((e) => e.relativePath));
  const extraArtifactFilesToRemove: string[] = [];
  const artifactSubdirsPostOrder: string[] = [];
  const artifactsRoot = path.join(canonicalDataDir, "artifacts");
  let artifactsRootExists = false;
  try {
    const artRootSt = fs.lstatSync(artifactsRoot);
    if (artRootSt.isSymbolicLink() || !artRootSt.isDirectory()) {
      throw new UpgradeSnapshotError("symlink_blocked", "Refusing rollback: 'artifacts' is a symlink or non-directory");
    }
    artifactsRootExists = true;
  } catch (err) {
    if (err instanceof UpgradeSnapshotError) throw err;
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  if (artifactsRootExists) {
    const preflightArtifacts = (relPrefix: string) => {
      const curDir = path.join(canonicalDataDir, ...relPrefix.split("/"));
      for (const name of fs.readdirSync(curDir).sort()) {
        const full = path.join(curDir, name);
        const st = fs.lstatSync(full);
        const relPosix = `${relPrefix}/${name}`;
        if (st.isSymbolicLink()) {
          throw new UpgradeSnapshotError("symlink_blocked", `Refusing rollback: symlink detected at '${relPosix}'`);
        }
        if (st.isDirectory()) {
          preflightArtifacts(relPosix);
          artifactSubdirsPostOrder.push(full);
        } else if (st.isFile()) {
          if (isSnapshotTargetFile(relPosix) === "artifact" && !manifestSet.has(relPosix)) {
            extraArtifactFilesToRemove.push(full);
          }
        } else {
          throw new UpgradeSnapshotError("non_regular_file", `Refusing rollback: non-regular entry at '${relPosix}'`);
        }
      }
    };
    preflightArtifacts("artifacts");
  }

  for (const { entry, srcPath, destPath } of plannedEntries) {
    if (isSecretPath(entry)) ensureSecureDir0700(path.dirname(destPath));
    else fs.mkdirSync(path.dirname(destPath), { recursive: true });
    if (entry.kind === "sqlite") {
      cleanedWalFiles += removeSqliteSidecarsStrict(destPath);
      fsyncDir(path.dirname(destPath));
    }
    const bytes = readRegularFileNoFollow(srcPath);
    try { atomicWriteFile0600(destPath, bytes); } finally { if (isSecretPath(entry)) zeroBuffer(bytes); }

    if (entry.kind === "sqlite") {
      cleanedWalFiles += removeSqliteSidecarsStrict(destPath);
      fsyncDir(path.dirname(destPath));
    }
  }

  let removedExtraSecretFiles = 0;
  const secretsDir = path.join(canonicalDataDir, "secrets");
  if (fs.existsSync(secretsDir) && !fs.lstatSync(secretsDir).isSymbolicLink() && fs.lstatSync(secretsDir).isDirectory()) {
    const cleanSecrets = (relPrefix: string) => {
      const curDir = path.join(canonicalDataDir, ...relPrefix.split("/"));
      for (const name of fs.readdirSync(curDir)) {
        const full = path.join(curDir, name);
        const st = fs.lstatSync(full);
        if (st.isSymbolicLink()) continue;
        const relPosix = `${relPrefix}/${name}`;
        if (st.isDirectory()) cleanSecrets(relPosix);
        else if (st.isFile() && !name.startsWith(".tmp-") && !name.endsWith("-wal") && !name.endsWith("-shm") && !manifestSet.has(relPosix)) {
          try { secureDeleteFile(full); } catch { fs.unlinkSync(full); }
          removedExtraSecretFiles += 1;
        }
      }
    };
    cleanSecrets("secrets");
  }

  let removedExtraArtifactFiles = 0;
  for (const extraPath of extraArtifactFilesToRemove) {
    try { secureDeleteFile(extraPath); } catch { fs.unlinkSync(extraPath); }
    fsyncDir(path.dirname(extraPath));
    removedExtraArtifactFiles += 1;
  }
  for (const dirPath of artifactSubdirsPostOrder) {
    try {
      if (fs.readdirSync(dirPath).length === 0) fs.rmdirSync(dirPath);
    } catch { /* ignore non-empty or already removed */ }
  }

  let verifiedChecksums = 0;
  let sqliteIntegrityChecked = 0;
  for (const entry of manifest.entries) {
    const destPath = assertNoSymlinkSegments(canonicalDataDir, entry.relativePath);
    const onDisk = readRegularFileNoFollow(destPath);
    const hash = sha256Hex(onDisk);
    const size = onDisk.byteLength;
    if (isSecretPath(entry)) zeroBuffer(onDisk);
    if (hash !== entry.sha256 || size !== entry.sizeBytes) {
      throw new UpgradeSnapshotError("post_rollback_checksum_mismatch", `Post-rollback hash mismatch for '${entry.relativePath}'`);
    }
    verifiedChecksums += 1;
    if (entry.kind === "sqlite") {
      const sqlCheck = verifySqliteIntegrityReadOnly(destPath);
      if (!sqlCheck.ok) throw new UpgradeSnapshotError("sqlite_integrity_failed", `Restored SQLite '${entry.relativePath}' failed: ${sqlCheck.detail}`);
      sqliteIntegrityChecked += 1;
    }
  }
  return {
    snapshotId: manifest.snapshotId, fromVersion: manifest.fromVersion, toVersion: manifest.toVersion,
    restoredEntries: manifest.entries.length, verifiedChecksums, sqliteIntegrityChecked,
    cleanedWalFiles, removedExtraSecretFiles, removedExtraArtifactFiles,
  };
}

/**
 * Verifies a pre-upgrade snapshot and atomically stages `<dataDir>/.upgrade-snapshots/pending-rollback.json` (0600)
 * for offline application before any live SQLite handles are opened on the next daemon startup (`DEF-01`).
 */
export async function stagePendingUpgradeRollback(
  dataDir: string,
  snapshotId: string,
  nowMs?: number,
): Promise<StagePendingUpgradeRollbackResult> {
  if (!isValidUpgradeSnapshotId(snapshotId)) {
    throw new UpgradeSnapshotError("invalid_snapshot_id", "Invalid upgrade snapshot ID");
  }
  const canonicalDataDir = assertSafeDataDir(dataDir);
  const snapshotsRoot = getSnapshotsRoot(canonicalDataDir, false);
  const snapDir = path.join(snapshotsRoot, snapshotId);
  let snapStat: fs.Stats;
  try {
    snapStat = fs.lstatSync(snapDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new UpgradeSnapshotError("not_found", "Upgrade snapshot not found");
    }
    throw err;
  }
  if (snapStat.isSymbolicLink() || !snapStat.isDirectory()) {
    throw new UpgradeSnapshotError("symlink_blocked", "Upgrade snapshot directory is invalid or a symlink");
  }

  const verification = verifyPreUpgradeSnapshot({ dataDir: canonicalDataDir, snapshotId });
  if (!verification.valid || !verification.manifest) {
    throw new UpgradeSnapshotError("integrity_failed", `Snapshot failed integrity verification: ${verification.errors.join("; ")}`);
  }

  const pendingPath = assertNoSymlinkSegments(snapshotsRoot, PENDING_ROLLBACK_FILE_NAME);
  try {
    const existingSt = fs.lstatSync(pendingPath);
    if (existingSt.isSymbolicLink() || !existingSt.isFile()) {
      throw new UpgradeSnapshotError("symlink_blocked", "Pending rollback marker path is a symlink or non-regular file");
    }
  } catch (err) {
    if (err instanceof UpgradeSnapshotError) throw err;
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }

  const manifestSha256 = sha256Hex(readRegularFileNoFollow(path.join(snapDir, "manifest.json")));
  const stagedAtMs = typeof nowMs === "number" && Number.isFinite(nowMs) && nowMs >= 0 ? Math.floor(nowMs) : Date.now();
  const marker = { formatVersion: 1 as const, snapshotId, stagedAtMs, manifestSha256 };
  atomicWriteFile0600(pendingPath, Buffer.from(`${JSON.stringify(marker, null, 2)}\n`, "utf8"));
  return { snapshotId, stagedAtMs, manifest: verification.manifest };
}

/**
 * Offline pre-SQLite startup hook: if `<dataDir>/.upgrade-snapshots/pending-rollback.json` exists,
 * validates the marker and snapshot manifest hash, executes `rollbackToPreUpgradeSnapshot`, and
 * atomically removes the marker. Fails closed (throws without removing marker) on corruption or failure.
 */
export async function applyPendingUpgradeRollbackIfPresent(
  dataDir: string,
): Promise<ApplyPendingUpgradeRollbackResult> {
  const canonicalDataDir = assertSafeDataDir(dataDir);
  const snapshotsRoot = getSnapshotsRoot(canonicalDataDir, false);
  if (!fs.existsSync(snapshotsRoot)) return { applied: false };

  const pendingPath = path.join(snapshotsRoot, PENDING_ROLLBACK_FILE_NAME);
  let pendingStat: fs.Stats;
  try {
    pendingStat = fs.lstatSync(pendingPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { applied: false };
    throw err;
  }
  if (pendingStat.isSymbolicLink() || !pendingStat.isFile()) {
    throw new UpgradeSnapshotError("symlink_blocked", "Pending rollback marker is a symlink or non-regular file");
  }

  let parsed: Partial<{ formatVersion: number; snapshotId: string; stagedAtMs: number; manifestSha256: string }>;
  try {
    parsed = JSON.parse(readRegularFileNoFollow(pendingPath).toString("utf8")) as typeof parsed;
  } catch {
    throw new UpgradeSnapshotError("corrupt_pending_rollback", "Pending rollback marker JSON is corrupted");
  }
  if (
    !parsed || typeof parsed !== "object" ||
    parsed.formatVersion !== 1 ||
    typeof parsed.snapshotId !== "string" || !isValidUpgradeSnapshotId(parsed.snapshotId) ||
    typeof parsed.stagedAtMs !== "number" || !Number.isFinite(parsed.stagedAtMs) || parsed.stagedAtMs < 0 ||
    typeof parsed.manifestSha256 !== "string" || !/^[a-f0-9]{64}$/.test(parsed.manifestSha256)
  ) {
    throw new UpgradeSnapshotError("corrupt_pending_rollback", "Pending rollback marker is malformed or corrupted");
  }

  const snapDir = path.join(snapshotsRoot, parsed.snapshotId);
  let snapStat: fs.Stats;
  try {
    snapStat = fs.lstatSync(snapDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new UpgradeSnapshotError("not_found", "Staged upgrade snapshot not found");
    }
    throw err;
  }
  if (snapStat.isSymbolicLink() || !snapStat.isDirectory()) {
    throw new UpgradeSnapshotError("symlink_blocked", "Staged upgrade snapshot directory is invalid or a symlink");
  }

  const actualManifestSha = sha256Hex(readRegularFileNoFollow(path.join(snapDir, "manifest.json")));
  if (actualManifestSha !== parsed.manifestSha256) {
    throw new UpgradeSnapshotError("integrity_failed", "Staged upgrade snapshot manifest SHA-256 mismatch");
  }

  const result = rollbackToPreUpgradeSnapshot({ dataDir: canonicalDataDir, snapshotId: parsed.snapshotId });

  const postStat = fs.lstatSync(pendingPath);
  if (postStat.isSymbolicLink() || !postStat.isFile()) {
    throw new UpgradeSnapshotError("symlink_blocked", "Pending rollback marker became a symlink");
  }
  fs.unlinkSync(pendingPath);
  fsyncDir(snapshotsRoot);
  return { applied: true, snapshotId: parsed.snapshotId, result };
}

/** Runs an upgrade behind an automatic pre-upgrade snapshot and fails closed with full rollback on error or DB corruption (`F-09.03`). */
export async function runUpgradeWithAutoRollback(opts: RunUpgradeWithAutoRollbackOptions): Promise<RunUpgradeWithAutoRollbackResult> {
  const canonicalDataDir = assertSafeDataDir(opts.dataDir);
  const snap = createPreUpgradeSnapshot({ dataDir: canonicalDataDir, fromVersion: opts.fromVersion, toVersion: opts.toVersion, maxSnapshots: opts.maxSnapshots, nowMs: opts.nowMs });

  let failureReason: string | null = null;
  try {
    await opts.applyUpgrade({ dataDir: canonicalDataDir, snapshotId: snap.snapshotId });
    for (const target of walkSnapshotTargets(canonicalDataDir)) {
      if (target.kind !== "sqlite") continue;
      const check = verifySqliteIntegrityReadOnly(assertNoSymlinkSegments(canonicalDataDir, target.relPosix));
      if (!check.ok) { failureReason = `PostUpgradeSqliteIntegrityFailed(${target.relPosix}): ${check.detail}`; break; }
    }
    if (!failureReason && opts.healthCheck) {
      if (!(await opts.healthCheck({ dataDir: canonicalDataDir, snapshotId: snap.snapshotId }))) failureReason = "PostUpgradeHealthCheckFailed";
    }
  } catch (err) {
    failureReason = err instanceof Error ? err.message : String(err);
  }

  if (!failureReason) {
    return { ok: true, rolledBack: false, snapshotId: snap.snapshotId, fromVersion: snap.fromVersion, toVersion: snap.toVersion };
  }
  try {
    const rb = rollbackToPreUpgradeSnapshot({ dataDir: canonicalDataDir, snapshotId: snap.snapshotId });
    return { ok: false, rolledBack: true, snapshotId: snap.snapshotId, fromVersion: snap.fromVersion, toVersion: snap.toVersion, restoredEntries: rb.restoredEntries, error: failureReason };
  } catch (rbErr) {
    return { ok: false, rolledBack: false, snapshotId: snap.snapshotId, fromVersion: snap.fromVersion, toVersion: snap.toVersion, error: failureReason, rollbackError: rbErr instanceof Error ? rbErr.message : String(rbErr) };
  }
}
