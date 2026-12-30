import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTwoFilesPatch } from "diff";
import { canonicalizeBestEffort, isPathWithin } from "../fs/path-guard.ts";
import type { NodeTaskDispatchPayload, NodeTaskExecutionContext, NodeTaskHandler } from "./node-worker.ts";
import {
  decodeLosslessUtf8,
  executeApplyVersionedWriteback,
  executeFetchVersionedSource,
  executeInspectBinaryArtifact,
  executeTransformTextArtifact,
} from "./versioned-node-ops.ts";

const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const O_DIRECTORY = fs.constants.O_DIRECTORY ?? 0;
const O_NONBLOCK = fs.constants.O_NONBLOCK ?? 0;
const CONTROL_CHAR_RX = /[\u0000-\u001f\u007f]/;
const SENSITIVE_SEGMENTS = new Set([".ssh", ".gnupg", ".aws", ".kube", ".claude", ".codex", ".git", "secrets", ".secrets"]);

export type SandboxedArtifactTaskKind =
  | "inspect_file_artifact"
  | "inspect_binary_artifact"
  | "aggregate_csv_table"
  | "diff_files"
  | "directory_inventory"
  | "transform_text_artifact"
  | "fetch_versioned_source"
  | "apply_versioned_writeback";
export type StagedArtifactTaskKind =
  | "inspect_file_artifact"
  | "inspect_binary_artifact"
  | "aggregate_csv_table"
  | "diff_files"
  | "transform_text_artifact";
export type ArtifactInputMode = "local_allowed_root" | "staged_space_version";

export const STAGED_SPACE_INPUTS_PAYLOAD_KEY = "__stagedSpaceInputs" as const;

export interface StagedSpaceInputFile {
  slot: "path" | "leftPath" | "rightPath";
  relativePath: string;
  bytes: number;
  sha256: string;
  content: string;
  encoding?: "utf8" | "base64";
  mountRef?: string;
}

export interface StagedSpaceInputsEnvelope {
  version: 1;
  spaceId: string;
  leaseId: string;
  fencingToken: number;
  authorityEpoch: number;
  files: StagedSpaceInputFile[];
}

export interface SandboxedArtifactHandlerOptions {
  allowedRoots?: readonly string[];
  /** Allows empty `allowedRoots` for mountless compute nodes that execute strictly on verified staged Space inputs. */
  allowMountlessStagedInputs?: boolean;
  /** Optional storage-node state directory (`0700`) for `0600` encrypted pre-writeback backup snapshots. */
  stateDir?: string;
  nodeId?: string;
  maxFileBytes?: number;
  maxOutputBytes?: number;
  maxInventoryFiles?: number;
  maxInventoryDepth?: number;
  nowMs?: () => number;
}

export interface ArtifactSourceFileRef { relativePath: string; bytes: number; sha256: string }

export class SandboxedArtifactError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "SandboxedArtifactError";
    this.code = code;
  }
}

interface CanonicalRoot { readonly rawResolved: string; readonly canonical: string }
interface BlockedRoot { readonly label: string; readonly rawResolved: string; readonly canonical: string }
interface ConfinedPath { root: CanonicalRoot; canonicalTarget: string; canonicalParent: string; relativePath: string }

const sha256Hex = (data: string | Uint8Array): string => crypto.createHash("sha256").update(data).digest("hex");
const roundStat = (n: number): number => Math.round(n * 1_000_000) / 1_000_000;

function statDevIno(p: string): { dev: number; ino: number } | null {
  try { const st = fs.lstatSync(p); return { dev: st.dev, ino: st.ino }; } catch { return null; }
}

function buildSensitiveBlockedRoots(): BlockedRoot[] {
  const home = os.homedir();
  const homeEntries: Array<[string, string]> = home
    ? [[".ssh", "~/.ssh"], [".gnupg", "~/.gnupg"], [".aws", "~/.aws"], [".kube", "~/.kube"], [".claude", "~/.claude"], [".codex", "~/.codex"], [path.join(".silan-data", "secrets"), "~/.silan-data/secrets"]].map(
        ([rel, label]) => [label, path.join(home, rel)],
      )
    : [];
  const entries: Array<[string, string]> = [
    ["/etc", "/etc"], ["/private/etc", "/private/etc"], ["/proc", "/proc"], ["/sys", "/sys"],
    ["/dev", "/dev"], ["/boot", "/boot"], ["/root", "/root"], ["/var/run", "/var/run"],
    ...homeEntries,
  ];
  return entries.map(([label, raw]) => ({ label, rawResolved: path.resolve(raw), canonical: canonicalizeBestEffort(raw) }));
}

function assertNoTraversal(inputPath: string): void {
  if (!inputPath || !inputPath.trim()) throw new SandboxedArtifactError("InvalidPath", "Path must be a non-empty string");
  if (CONTROL_CHAR_RX.test(inputPath)) throw new SandboxedArtifactError("InvalidPath", "Path contains control characters");
  if (inputPath.split(/[\\/]+/).some((seg) => seg === "..")) {
    throw new SandboxedArtifactError("PathTraversalDenied", "'..' traversal segments are forbidden");
  }
}

function assertNotSensitive(targetPath: string, blockedRoots: readonly BlockedRoot[]): void {
  const resolved = path.resolve(targetPath);
  if (path.dirname(resolved) === resolved) {
    throw new SandboxedArtifactError("SensitivePathDenied", "Filesystem root is hard-blocked");
  }
  for (const seg of resolved.split(/[\\/]+/).filter(Boolean)) {
    const lower = seg.toLowerCase();
    if (SENSITIVE_SEGMENTS.has(lower) || lower.startsWith(".silan-tmp-")) {
      throw new SandboxedArtifactError("SensitivePathDenied", `Sensitive segment '${seg}' is hard-blocked`);
    }
  }
  const ancestorIds: Array<{ dev: number; ino: number }> = [];
  for (let cur = resolved; ; ) {
    const id = statDevIno(cur);
    if (id) ancestorIds.push(id);
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  for (const b of blockedRoots) {
    if (isPathWithin(resolved, b.rawResolved) || isPathWithin(resolved, b.canonical)) {
      throw new SandboxedArtifactError("SensitivePathDenied", `Sensitive root '${b.label}' is hard-blocked`);
    }
    const bId = statDevIno(b.canonical) ?? statDevIno(b.rawResolved);
    if (bId && ancestorIds.some((cid) => cid.dev === bId.dev && cid.ino === bId.ino)) {
      throw new SandboxedArtifactError("SensitivePathDenied", `Sensitive root '${b.label}' is hard-blocked`);
    }
  }
}

function resolveAllowedRoots(
  rawRoots: readonly string[] | undefined,
  blockedRoots: readonly BlockedRoot[],
  allowEmpty = false,
): CanonicalRoot[] {
  if (!Array.isArray(rawRoots) || rawRoots.length === 0) {
    if (allowEmpty) return [];
    throw new SandboxedArtifactError("EmptyAllowedRoots", "At least one allowed root directory must be configured");
  }
  const roots: CanonicalRoot[] = [];
  const seen = new Set<string>();
  for (const raw of rawRoots) {
    assertNoTraversal(raw);
    const rawResolved = path.resolve(raw);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(rawResolved);
    } catch {
      throw new SandboxedArtifactError("AllowedRootNotFound", `Allowed root does not exist: ${rawResolved}`);
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new SandboxedArtifactError("InvalidAllowedRoot", `Allowed root must be a real directory: ${rawResolved}`);
    }
    const canonical = fs.realpathSync(rawResolved);
    assertNotSensitive(canonical, blockedRoots);
    if (!seen.has(canonical)) {
      seen.add(canonical);
      roots.push({ rawResolved, canonical });
    }
  }
  return roots;
}

function assertSafeStagedRelativePath(rawRel: string): string {
  assertNoTraversal(rawRel);
  if (path.isAbsolute(rawRel) || rawRel.startsWith("/") || rawRel.startsWith("\\") || /^[A-Za-z]:/.test(rawRel)) {
    throw new SandboxedArtifactError("InvalidStagedInput", "Staged input path must be a relative path");
  }
  const normalized = rawRel.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\.\//, "");
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length === 0) {
    throw new SandboxedArtifactError("InvalidStagedInput", "Staged input relativePath must refer to a file");
  }
  for (const seg of segments) {
    if (seg === "." || seg === "..") {
      throw new SandboxedArtifactError("PathTraversalDenied", "Traversal segment detected in staged input path");
    }
    const lower = seg.toLowerCase();
    if (SENSITIVE_SEGMENTS.has(lower) || lower.startsWith(".silan-tmp-")) {
      throw new SandboxedArtifactError("SensitivePathDenied", `Sensitive segment '${seg}' is hard-blocked`);
    }
  }
  return segments.join("/");
}

const SHA256_HEX_RX = /^[0-9a-f]{64}$/;
const BASE64_CLEAN_RX = /^[A-Za-z0-9+/]*={0,2}$/;

interface VerifiedStagedFile {
  relativePath: string;
  rawBytes: Buffer;
  text: string | null;
  sha256: string;
  bytes: number;
}

function decodeStrictBase64(b64: string, label: string): Buffer {
  const trimmed = b64.trim();
  if (trimmed.length % 4 !== 0 || !BASE64_CLEAN_RX.test(trimmed)) {
    throw new SandboxedArtifactError("InvalidStagedInput", `Malformed base64 content for '${label}'`);
  }
  return Buffer.from(trimmed, "base64");
}

function extractVerifiedStagedInputs(
  task: NodeTaskDispatchPayload,
  ctx: NodeTaskExecutionContext,
  maxFileBytes: number,
): Map<StagedSpaceInputFile["slot"], VerifiedStagedFile> | null {
  if (!(STAGED_SPACE_INPUTS_PAYLOAD_KEY in task.payload)) return null;
  const raw = task.payload[STAGED_SPACE_INPUTS_PAYLOAD_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new SandboxedArtifactError("InvalidStagedInput", "Malformed staged Space inputs envelope");
  }
  const env = raw as Partial<StagedSpaceInputsEnvelope>;
  if (env.version !== 1) {
    throw new SandboxedArtifactError("InvalidStagedInput", "Unsupported staged Space inputs version");
  }
  if (
    env.spaceId !== task.spaceId ||
    env.leaseId !== task.leaseId ||
    env.leaseId !== ctx.leaseId ||
    env.fencingToken !== ctx.fencingToken ||
    env.authorityEpoch !== ctx.authorityEpoch
  ) {
    throw new SandboxedArtifactError("StagedInputBindingMismatch", "Staged input envelope does not match lease authority binding");
  }
  if (!Array.isArray(env.files) || env.files.length === 0 || env.files.length > 2) {
    throw new SandboxedArtifactError("InvalidStagedInput", "Staged input envelope must carry 1 or 2 bounded files");
  }

  const bySlot = new Map<StagedSpaceInputFile["slot"], VerifiedStagedFile>();
  for (const item of env.files) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new SandboxedArtifactError("InvalidStagedInput", "Malformed staged input file entry");
    }
    if (item.slot !== "path" && item.slot !== "leftPath" && item.slot !== "rightPath") {
      throw new SandboxedArtifactError("InvalidStagedInput", `Unsupported staged input slot '${String(item.slot)}'`);
    }
    if (bySlot.has(item.slot)) {
      throw new SandboxedArtifactError("InvalidStagedInput", `Duplicate staged input slot '${item.slot}'`);
    }
    if (typeof item.relativePath !== "string" || typeof item.content !== "string" || typeof item.sha256 !== "string") {
      throw new SandboxedArtifactError("InvalidStagedInput", "Missing staged input file fields");
    }
    if (item.encoding !== undefined && item.encoding !== "utf8" && item.encoding !== "base64") {
      throw new SandboxedArtifactError("InvalidStagedInput", `Unsupported staged input encoding '${String(item.encoding)}'`);
    }
    if (typeof item.bytes !== "number" || !Number.isInteger(item.bytes) || item.bytes < 0) {
      throw new SandboxedArtifactError("InvalidStagedInput", "Invalid staged input byte length");
    }
    if (item.bytes > maxFileBytes) {
      throw new SandboxedArtifactError("FileSizeLimitExceeded", `${item.bytes} > maxFileBytes (${maxFileBytes})`);
    }
    if (!SHA256_HEX_RX.test(item.sha256)) {
      throw new SandboxedArtifactError("InvalidStagedInput", "Staged input sha256 must be lowercase 64-hex");
    }
    const safeRel = assertSafeStagedRelativePath(item.relativePath);
    const buf = item.encoding === "base64" ? decodeStrictBase64(item.content, safeRel) : Buffer.from(item.content, "utf8");
    if (buf.byteLength !== item.bytes) {
      throw new SandboxedArtifactError("StagedInputDigestMismatch", `Staged input byte length mismatch for '${safeRel}'`);
    }
    const actualSha = sha256Hex(buf);
    if (actualSha !== item.sha256) {
      throw new SandboxedArtifactError("StagedInputDigestMismatch", `Staged input sha256 mismatch for '${safeRel}'`);
    }
    bySlot.set(item.slot, {
      relativePath: safeRel,
      rawBytes: buf,
      text: item.encoding === "base64" ? null : item.content,
      sha256: actualSha,
      bytes: buf.byteLength,
    });
  }
  return bySlot;
}

function resolveConfinedPath(
  inputPath: string,
  roots: readonly CanonicalRoot[],
  blockedRoots: readonly BlockedRoot[],
  opts: { allowRootItself?: boolean; expectDirectory?: boolean } = {},
): ConfinedPath {
  assertNoTraversal(inputPath);
  let candidate: string;
  if (path.isAbsolute(inputPath)) candidate = path.resolve(inputPath);
  else if (roots.length === 1) candidate = path.resolve(roots[0]!.canonical, inputPath);
  else throw new SandboxedArtifactError("AmbiguousRelativePath", "Pass an absolute path when multiple allowedRoots exist");

  let matched: CanonicalRoot | null = null;
  let rel: string | null = null;
  for (const r of roots) {
    if (fs.realpathSync(r.canonical) !== r.canonical) {
      throw new SandboxedArtifactError("SymlinkEscapeDenied", "Allowed root canonical identity drifted");
    }
    if (isPathWithin(candidate, r.canonical)) { matched = r; rel = path.relative(r.canonical, candidate); break; }
    if (isPathWithin(candidate, r.rawResolved)) { matched = r; rel = path.relative(r.rawResolved, candidate); break; }
  }
  if (!matched || rel === null) throw new SandboxedArtifactError("PathOutsideAllowedRoots", "Target path is outside allowedRoots");
  if (rel === ".." || rel.startsWith(`..${path.sep}`)) throw new SandboxedArtifactError("PathTraversalDenied", "Resolved path escapes root");

  const segments = rel ? rel.split(path.sep).filter(Boolean) : [];
  if (segments.length === 0 && !opts.allowRootItself) {
    throw new SandboxedArtifactError("InvalidTargetPath", "Target path must refer to a file inside allowedRoots");
  }
  let cur = matched.canonical;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    if (seg === "." || seg === "..") throw new SandboxedArtifactError("PathTraversalDenied", "Traversal segment detected");
    cur = path.join(cur, seg);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cur);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        throw new SandboxedArtifactError("ArtifactFileNotFound", `Target path not found: ${rel}`);
      }
      throw err;
    }
    if (st.isSymbolicLink()) throw new SandboxedArtifactError("SymlinkEscapeDenied", `Symlink forbidden: ${seg}`);
    const isFinal = i === segments.length - 1;
    if (!isFinal && !st.isDirectory()) throw new SandboxedArtifactError("InvalidTargetPath", `Not a directory: ${seg}`);
    if (isFinal && opts.expectDirectory && !st.isDirectory()) throw new SandboxedArtifactError("InvalidTargetDirectory", `Not a directory: ${rel}`);
    if (isFinal && !opts.expectDirectory && !opts.allowRootItself && !st.isFile()) {
      throw new SandboxedArtifactError("NonRegularFileDenied", `Target is not a regular file: ${rel}`);
    }
  }

  const canonicalTarget = fs.realpathSync(cur);
  if (!isPathWithin(canonicalTarget, matched.canonical)) {
    throw new SandboxedArtifactError("SymlinkEscapeDenied", "Canonical realpath escaped allowed root");
  }
  assertNotSensitive(canonicalTarget, blockedRoots);
  const canonicalParent = segments.length === 0 ? matched.canonical : path.dirname(canonicalTarget);
  if (!isPathWithin(canonicalParent, matched.canonical)) {
    throw new SandboxedArtifactError("SymlinkEscapeDenied", "Canonical parent escaped allowed root");
  }
  return {
    root: matched,
    canonicalTarget,
    canonicalParent,
    relativePath: path.relative(matched.canonical, canonicalTarget).split(path.sep).join("/") || ".",
  };
}

async function yieldAndCheckAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new SandboxedArtifactError("LeaseAborted", "Artifact task aborted by AbortSignal");
  await new Promise<void>((resolve) => setImmediate(resolve));
  if (signal.aborted) throw new SandboxedArtifactError("LeaseAborted", "Artifact task aborted by AbortSignal");
}

function readConfinedRegularBytes(
  resolved: ConfinedPath,
  maxFileBytes: number,
  signal: AbortSignal,
): { content: Buffer; sha256: string; bytes: number } {
  if (signal.aborted) throw new SandboxedArtifactError("LeaseAborted", "Artifact task aborted before reading file");
  const parentFd = fs.openSync(resolved.canonicalParent, fs.constants.O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  try {
    const parentBefore = fs.fstatSync(parentFd);
    if (fs.realpathSync(resolved.canonicalParent) !== resolved.canonicalParent) {
      throw new SandboxedArtifactError("SymlinkEscapeDenied", "Parent realpath drifted before open");
    }
    let fileFd: number;
    try {
      fileFd = fs.openSync(resolved.canonicalTarget, fs.constants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ELOOP") throw new SandboxedArtifactError("SymlinkEscapeDenied", "Target became a symlink (O_NOFOLLOW)");
      if (code === "ENOENT") throw new SandboxedArtifactError("ArtifactFileNotFound", `File not found: ${resolved.relativePath}`);
      throw err;
    }
    try {
      const st = fs.fstatSync(fileFd);
      if (!st.isFile()) throw new SandboxedArtifactError("NonRegularFileDenied", `Not a regular file: ${resolved.relativePath}`);
      if (st.nlink > 1) throw new SandboxedArtifactError("HardlinkDenied", `Multi-hardlinked file rejected: ${resolved.relativePath}`);
      if (st.size > maxFileBytes) throw new SandboxedArtifactError("FileSizeLimitExceeded", `${st.size} > maxFileBytes (${maxFileBytes})`);
      const pAfter = fs.lstatSync(resolved.canonicalParent);
      const tAfter = fs.lstatSync(resolved.canonicalTarget);
      if (
        pAfter.isSymbolicLink() || pAfter.dev !== parentBefore.dev || pAfter.ino !== parentBefore.ino ||
        tAfter.isSymbolicLink() || tAfter.dev !== st.dev || tAfter.ino !== st.ino ||
        fs.realpathSync(resolved.canonicalTarget) !== resolved.canonicalTarget
      ) {
        throw new SandboxedArtifactError("SymlinkEscapeDenied", "File identity drifted during open");
      }
      const chunks: Buffer[] = [];
      let total = 0;
      const scratch = Buffer.allocUnsafe(65_536);
      for (;;) {
        if (signal.aborted) throw new SandboxedArtifactError("LeaseAborted", "Artifact task aborted during read");
        const n = fs.readSync(fileFd, scratch, 0, scratch.byteLength, null);
        if (n <= 0) break;
        total += n;
        if (total > maxFileBytes) throw new SandboxedArtifactError("FileSizeLimitExceeded", `File grew past maxFileBytes (${maxFileBytes})`);
        chunks.push(Buffer.from(scratch.subarray(0, n)));
      }
      const content = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total);
      return { content, sha256: sha256Hex(content), bytes: total };
    } finally {
      fs.closeSync(fileFd);
    }
  } finally {
    fs.closeSync(parentFd);
  }
}

function readConfinedRegularFile(
  resolved: ConfinedPath,
  maxFileBytes: number,
  signal: AbortSignal,
): { text: string; sha256: string; bytes: number } {
  const res = readConfinedRegularBytes(resolved, maxFileBytes, signal);
  return { text: res.content.toString("utf8"), sha256: res.sha256, bytes: res.bytes };
}

function parseCsvRows(text: string, delimiter = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; ) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 2; }
      else if (ch === '"') { inQuotes = false; i += 1; }
      else { field += ch; i += 1; }
    } else if (ch === '"') { inQuotes = true; i += 1; }
    else if (ch === delimiter) { row.push(field); field = ""; i += 1; }
    else if (ch === "\r" || ch === "\n") {
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else { field += ch; i += 1; }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== "") rows.push(row);
  }
  return rows;
}

function truncateUtf8(str: string, maxBytes: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(str, "utf8") <= maxBytes) return { text: str, truncated: false };
  const buf = Buffer.from(str, "utf8");
  let end = Math.max(0, maxBytes);
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end -= 1;
  return { text: buf.subarray(0, end).toString("utf8"), truncated: true };
}

export function isSandboxedArtifactTaskKind(task: Pick<NodeTaskDispatchPayload, "taskKind" | "payload">): boolean {
  const raw =
    (task.taskKind === "artifact" || task.taskKind === "compute") && typeof task.payload.operation === "string"
      ? task.payload.operation
      : task.taskKind;
  return (
    raw === "inspect_file_artifact" ||
    raw === "inspect_binary_artifact" ||
    raw === "aggregate_csv_table" ||
    raw === "diff_files" ||
    raw === "directory_inventory" ||
    raw === "transform_text_artifact" ||
    raw === "fetch_versioned_source" ||
    raw === "apply_versioned_writeback" ||
    task.taskKind === "artifact"
  );
}

function resolveTaskKind(task: NodeTaskDispatchPayload): SandboxedArtifactTaskKind {
  const raw =
    (task.taskKind === "artifact" || task.taskKind === "compute") && typeof task.payload.operation === "string"
      ? task.payload.operation
      : task.taskKind;
  if (
    raw === "inspect_file_artifact" ||
    raw === "inspect_binary_artifact" ||
    raw === "aggregate_csv_table" ||
    raw === "diff_files" ||
    raw === "directory_inventory" ||
    raw === "transform_text_artifact" ||
    raw === "fetch_versioned_source" ||
    raw === "apply_versioned_writeback"
  ) {
    return raw;
  }
  throw new SandboxedArtifactError("UnsupportedArtifactTaskKind", `Unsupported sandboxed artifact task kind: '${raw}'`);
}

function requireStr(payload: Record<string, unknown>, key: string): string {
  const v = payload[key];
  if (typeof v !== "string" || !v.trim()) throw new SandboxedArtifactError("InvalidTaskPayload", `Missing string field '${key}'`);
  return v;
}

/**
 * Controlled real-artifact task handler for remote Execution Nodes (`F-06.06`).
 * Strictly confines file reads to canonical `allowedRoots` via `lstat` + `realpath` + `O_NOFOLLOW`,
 * blocks `..` traversal, symlinks, hardlinks, non-regular files, and sensitive system/credential roots,
 * supports cooperative `AbortSignal` cancellation + chunked progress emission for `RESUME`, and produces
 * verifiable real artifacts (`artifactSha256`, `sourceFiles`, `producedByNodeId`).
 */
export function createSandboxedArtifactTaskHandler(opts: SandboxedArtifactHandlerOptions): NodeTaskHandler {
  const blockedRoots = buildSensitiveBlockedRoots();
  const roots = resolveAllowedRoots(opts.allowedRoots, blockedRoots, opts.allowMountlessStagedInputs === true);
  const maxFileBytes = Math.max(1_024, Math.min(32 * 1024 * 1024, opts.maxFileBytes ?? 4 * 1024 * 1024));
  const maxOutputBytes = Math.max(4_096, Math.min(2 * 1024 * 1024, opts.maxOutputBytes ?? 256 * 1024));
  const maxInventoryFiles = Math.max(1, Math.min(5_000, opts.maxInventoryFiles ?? 500));
  const maxInventoryDepth = Math.max(0, Math.min(32, opts.maxInventoryDepth ?? 8));
  const nowMs = opts.nowMs ?? (() => Date.now());

  const finalize = (
    taskKind: SandboxedArtifactTaskKind,
    nodeId: string,
    inputMode: ArtifactInputMode,
    sourceFiles: ArtifactSourceFileRef[],
    artifact: Record<string, unknown>,
    truncated: boolean,
  ): Record<string, unknown> => {
    const result: Record<string, unknown> = {
      taskKind,
      producedByNodeId: nodeId,
      producedAtMs: nowMs(),
      inputMode,
      sourceFiles,
      artifact,
      artifactSha256: sha256Hex(JSON.stringify(artifact)),
      truncated,
    };
    const outBytes = Buffer.byteLength(JSON.stringify(result), "utf8");
    const effectiveMaxOut =
      opts.maxOutputBytes === undefined && (taskKind === "fetch_versioned_source" || taskKind === "transform_text_artifact")
        ? Math.max(maxOutputBytes, 1_536 * 1024)
        : maxOutputBytes;
    if (outBytes > effectiveMaxOut) {
      throw new SandboxedArtifactError("ArtifactOutputTooLarge", `Artifact output (${outBytes}B) > maxOutputBytes (${effectiveMaxOut}B)`);
    }
    return result;
  };

  const loadSingleBinaryInputFile = (
    slot: "path" | "leftPath" | "rightPath",
    task: NodeTaskDispatchPayload,
    staged: Map<StagedSpaceInputFile["slot"], VerifiedStagedFile> | null,
    signal: AbortSignal,
  ): { relativePath: string; rawBytes: Buffer; sha256: string; bytes: number } => {
    if (staged) {
      const stagedFile = staged.get(slot);
      if (!stagedFile) {
        throw new SandboxedArtifactError("MissingStagedInputSlot", `Staged inputs envelope missing required slot '${slot}'`);
      }
      return stagedFile;
    }
    if (roots.length === 0) {
      throw new SandboxedArtifactError(
        "MountlessNodeRequiresStagedInput",
        "Compute node has no allowedRoots configured; task must provide primary-staged Space inputs",
      );
    }
    const resolved = resolveConfinedPath(requireStr(task.payload, slot), roots, blockedRoots);
    const file = readConfinedRegularBytes(resolved, maxFileBytes, signal);
    return { relativePath: resolved.relativePath, rawBytes: file.content, sha256: file.sha256, bytes: file.bytes };
  };

  const loadSingleInputFile = (
    slot: "path" | "leftPath" | "rightPath",
    task: NodeTaskDispatchPayload,
    staged: Map<StagedSpaceInputFile["slot"], VerifiedStagedFile> | null,
    signal: AbortSignal,
  ): { relativePath: string; text: string; sha256: string; bytes: number } => {
    if (staged) {
      const stagedFile = staged.get(slot);
      if (!stagedFile) {
        throw new SandboxedArtifactError("MissingStagedInputSlot", `Staged inputs envelope missing required slot '${slot}'`);
      }
      const text = stagedFile.text ?? decodeLosslessUtf8(stagedFile.rawBytes, stagedFile.relativePath);
      if (stagedFile.text !== null) decodeLosslessUtf8(stagedFile.rawBytes, stagedFile.relativePath);
      return { relativePath: stagedFile.relativePath, text, sha256: stagedFile.sha256, bytes: stagedFile.bytes };
    }
    if (roots.length === 0) {
      throw new SandboxedArtifactError(
        "MountlessNodeRequiresStagedInput",
        "Compute node has no allowedRoots configured; task must provide primary-staged Space inputs",
      );
    }
    const resolved = resolveConfinedPath(requireStr(task.payload, slot), roots, blockedRoots);
    const file = readConfinedRegularFile(resolved, maxFileBytes, signal);
    return { relativePath: resolved.relativePath, text: file.text, sha256: file.sha256, bytes: file.bytes };
  };

  return async (task: NodeTaskDispatchPayload, ctx: NodeTaskExecutionContext): Promise<Record<string, unknown>> => {
    await yieldAndCheckAbort(ctx.signal);
    const kind = resolveTaskKind(task);
    const nodeId = ctx.nodeId ?? opts.nodeId ?? "remote_node";
    const staged = extractVerifiedStagedInputs(task, ctx, maxFileBytes);
    const inputMode: ArtifactInputMode = staged ? "staged_space_version" : "local_allowed_root";

    if (kind === "transform_text_artifact") {
      const file = loadSingleInputFile("path", task, staged, ctx.signal);
      ctx.emitChunk({ stage: "transform_loaded", relativePath: file.relativePath, bytes: file.bytes, fileSha256: file.sha256 });
      await yieldAndCheckAbort(ctx.signal);
      const transformed = executeTransformTextArtifact({ file, payload: task.payload, maxBytes: maxFileBytes });
      ctx.emitChunk({ stage: "transform_ready", relativePath: file.relativePath, proposedSha256: transformed.proposedSha256, appliedEditCount: transformed.appliedEditCount });
      await yieldAndCheckAbort(ctx.signal);
      return finalize(kind, nodeId, inputMode, [{ relativePath: file.relativePath, bytes: file.bytes, sha256: file.sha256 }], transformed as unknown as Record<string, unknown>, false);
    }

    if (kind === "fetch_versioned_source") {
      if (staged) throw new SandboxedArtifactError("InvalidTaskPayload", "fetch_versioned_source cannot accept staged inputs");
      const fetched = executeFetchVersionedSource({
        payload: task.payload,
        roots,
        blockedRoots,
        resolveExistingFile: (inputPath) => resolveConfinedPath(inputPath, roots, blockedRoots),
        maxFileBytes,
        ctx,
      });
      ctx.emitChunk({ stage: "source_fetched", relativePath: fetched.relativePath, bytes: fetched.bytes, sha256: fetched.sha256 });
      await yieldAndCheckAbort(ctx.signal);
      return finalize(kind, nodeId, "local_allowed_root", [{ relativePath: fetched.relativePath, bytes: fetched.bytes, sha256: fetched.sha256 }], fetched as unknown as Record<string, unknown>, false);
    }

    if (kind === "apply_versioned_writeback") {
      if (staged) throw new SandboxedArtifactError("InvalidTaskPayload", "apply_versioned_writeback cannot accept staged inputs");
      const applied = executeApplyVersionedWriteback({ task, roots, blockedRoots, maxFileBytes, stateDir: opts.stateDir, nowMs, ctx });
      ctx.emitChunk({ stage: "writeback_applied", relativePath: applied.relativePath, postSha256: applied.postSha256, postBytes: applied.postBytes });
      await yieldAndCheckAbort(ctx.signal);
      return finalize(kind, nodeId, "local_allowed_root", [{ relativePath: applied.relativePath, bytes: applied.postBytes, sha256: applied.postSha256 }], applied as unknown as Record<string, unknown>, false);
    }

    if (kind === "inspect_binary_artifact") {
      const file = loadSingleBinaryInputFile("path", task, staged, ctx.signal);
      ctx.emitChunk({ stage: "binary_loaded", relativePath: file.relativePath, bytes: file.bytes, fileSha256: file.sha256 });
      await yieldAndCheckAbort(ctx.signal);
      const inspected = executeInspectBinaryArtifact({
        relativePath: file.relativePath,
        content: file.rawBytes,
        sha256: file.sha256,
        payload: task.payload,
      });
      ctx.emitChunk({ stage: "binary_inspected", relativePath: file.relativePath, detectedKind: inspected.detectedKind, bytes: file.bytes });
      await yieldAndCheckAbort(ctx.signal);
      return finalize(kind, nodeId, inputMode, [{ relativePath: file.relativePath, bytes: file.bytes, sha256: file.sha256 }], inspected as unknown as Record<string, unknown>, false);
    }

    if (kind === "inspect_file_artifact") {
      const file = loadSingleInputFile("path", task, staged, ctx.signal);
      ctx.emitChunk({ stage: "file_loaded", relativePath: file.relativePath, bytes: file.bytes, fileSha256: file.sha256 });
      await yieldAndCheckAbort(ctx.signal);

      const lines = file.text ? file.text.split(/\r?\n/) : [];
      const wordCount = file.text.trim() ? file.text.trim().split(/\s+/).length : 0;
      const headings = lines
        .map((line, idx) => { const m = /^(#{1,6})\s+(.+?)\s*$/.exec(line); return m ? { level: m[1]!.length, text: m[2]!, line: idx + 1 } : null; })
        .filter((h): h is { level: number; text: string; line: number } => h !== null)
        .slice(0, 64);
      const budget = Math.min(
        typeof task.payload.maxPreviewBytes === "number" && task.payload.maxPreviewBytes > 0
          ? Math.floor(task.payload.maxPreviewBytes)
          : Math.floor(maxOutputBytes * 0.5),
        Math.floor(maxOutputBytes * 0.75),
      );
      const preview = truncateUtf8(file.text, budget);
      ctx.emitChunk({ stage: "artifact_ready", relativePath: file.relativePath, lineCount: lines.length, wordCount, headingCount: headings.length });
      await yieldAndCheckAbort(ctx.signal);

      return finalize(kind, nodeId, inputMode, [{ relativePath: file.relativePath, bytes: file.bytes, sha256: file.sha256 }], {
        relativePath: file.relativePath,
        extension: path.extname(file.relativePath).toLowerCase(),
        bytes: file.bytes,
        lineCount: lines.length,
        wordCount,
        charCount: file.text.length,
        fileSha256: file.sha256,
        headings,
        contentPreview: preview.text,
      }, preview.truncated);
    }

    if (kind === "aggregate_csv_table") {
      const delimiter = typeof task.payload.delimiter === "string" && task.payload.delimiter.length === 1 ? task.payload.delimiter : ",";
      const groupByCol = typeof task.payload.groupByColumn === "string" && task.payload.groupByColumn.trim() ? task.payload.groupByColumn.trim() : null;
      const explicitNum = Array.isArray(task.payload.numericColumns)
        ? task.payload.numericColumns.filter((c): c is string => typeof c === "string" && c.trim().length > 0)
        : null;
      const maxSamples = typeof task.payload.maxSampleRows === "number" && task.payload.maxSampleRows >= 0
        ? Math.min(50, Math.floor(task.payload.maxSampleRows))
        : 5;

      const file = loadSingleInputFile("path", task, staged, ctx.signal);
      const rows = parseCsvRows(file.text, delimiter);
      if (rows.length === 0) throw new SandboxedArtifactError("EmptyCsvFile", `CSV file has no header row: ${file.relativePath}`);
      const headers = rows[0]!.map((h) => h.trim());
      const dataRows = rows.slice(1);
      ctx.emitChunk({ stage: "csv_parsed", relativePath: file.relativePath, headers, rowCount: dataRows.length });
      await yieldAndCheckAbort(ctx.signal);

      const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
      const isSafeKey = (k: string): boolean => Boolean(k) && !FORBIDDEN_KEYS.has(k);
      const colAcc = new Map<string, { nonEmptyCount: number; numericCount: number; sum: number; min: number; max: number }>();
      for (const h of headers) {
        if (!isSafeKey(h)) continue;
        if (!explicitNum || explicitNum.includes(h)) colAcc.set(h, { nonEmptyCount: 0, numericCount: 0, sum: 0, min: Infinity, max: -Infinity });
      }
      const groupIdx = groupByCol ? headers.indexOf(groupByCol) : -1;
      const groups = new Map<string, { rowCount: number; sums: Record<string, number> }>();
      const sampleRows: Array<Record<string, string>> = [];

      for (let r = 0; r < dataRows.length; r++) {
        if (r > 0 && r % 200 === 0) {
          ctx.emitChunk({ stage: "csv_progress", processedRows: r, totalRows: dataRows.length });
          await yieldAndCheckAbort(ctx.signal);
        }
        const cells = dataRows[r]!;
        const rowObj: Record<string, string> = Object.create(null) as Record<string, string>;
        const rawGroupKey = groupIdx >= 0 ? (cells[groupIdx] ?? "").trim() || "(empty)" : null;
        const gKey = rawGroupKey !== null && isSafeKey(rawGroupKey) ? rawGroupKey : null;
        let grp = gKey !== null ? groups.get(gKey) : undefined;
        if (gKey !== null && !grp) {
          grp = { rowCount: 0, sums: Object.create(null) as Record<string, number> };
          groups.set(gKey, grp);
        }
        if (grp) grp.rowCount += 1;

        for (let c = 0; c < headers.length; c++) {
          const col = headers[c]!;
          if (!isSafeKey(col)) continue;
          const raw = (cells[c] ?? "").trim();
          rowObj[col] = raw;
          const acc = colAcc.get(col);
          if (!acc || !raw) continue;
          acc.nonEmptyCount += 1;
          const num = Number(raw);
          if (Number.isFinite(num)) {
            acc.numericCount += 1;
            acc.sum += num;
            if (num < acc.min) acc.min = num;
            if (num > acc.max) acc.max = num;
            if (grp) grp.sums[col] = roundStat((grp.sums[col] ?? 0) + num);
          }
        }
        if (sampleRows.length < maxSamples) sampleRows.push(rowObj);
      }

      const columnStats: Record<string, { nonEmptyCount: number; numericCount: number; sum: number; min: number; max: number; mean: number }> =
        Object.create(null) as Record<string, { nonEmptyCount: number; numericCount: number; sum: number; min: number; max: number; mean: number }>;
      for (const [col, a] of colAcc.entries()) {
        if (a.numericCount > 0 && isSafeKey(col)) {
          columnStats[col] = {
            nonEmptyCount: a.nonEmptyCount, numericCount: a.numericCount,
            sum: roundStat(a.sum), min: roundStat(a.min), max: roundStat(a.max), mean: roundStat(a.sum / a.numericCount),
          };
        }
      }
      const safeGroups: Record<string, { rowCount: number; sums: Record<string, number> }> =
        Object.create(null) as Record<string, { rowCount: number; sums: Record<string, number> }>;
      for (const [gk, gv] of groups.entries()) {
        if (isSafeKey(gk)) safeGroups[gk] = gv;
      }
      ctx.emitChunk({ stage: "csv_aggregated", relativePath: file.relativePath, rowCount: dataRows.length, numericColumns: Object.keys(columnStats) });
      await yieldAndCheckAbort(ctx.signal);

      return finalize(kind, nodeId, inputMode, [{ relativePath: file.relativePath, bytes: file.bytes, sha256: file.sha256 }], {
        relativePath: file.relativePath,
        headers,
        rowCount: dataRows.length,
        columnStats,
        ...(groupByCol ? { groupByColumn: groupByCol, groups: safeGroups } : {}),
        sampleRows,
      }, false);
    }

    if (kind === "diff_files") {
      const ctxLines = typeof task.payload.contextLines === "number" && task.payload.contextLines >= 0 ? Math.min(20, Math.floor(task.payload.contextLines)) : 3;
      const leftFile = loadSingleInputFile("leftPath", task, staged, ctx.signal);
      ctx.emitChunk({ stage: "left_read", relativePath: leftFile.relativePath, bytes: leftFile.bytes });
      await yieldAndCheckAbort(ctx.signal);

      const rightFile = loadSingleInputFile("rightPath", task, staged, ctx.signal);
      ctx.emitChunk({ stage: "right_read", relativePath: rightFile.relativePath, bytes: rightFile.bytes });
      await yieldAndCheckAbort(ctx.signal);

      const fullDiff = createTwoFilesPatch(leftFile.relativePath, rightFile.relativePath, leftFile.text, rightFile.text, "", "", { context: ctxLines });
      let addedLines = 0;
      let removedLines = 0;
      let hunkCount = 0;
      for (const line of fullDiff.split("\n")) {
        if (line.startsWith("@@")) hunkCount += 1;
        else if (line.startsWith("+") && !line.startsWith("+++")) addedLines += 1;
        else if (line.startsWith("-") && !line.startsWith("---")) removedLines += 1;
      }
      const bounded = truncateUtf8(fullDiff, Math.floor(maxOutputBytes * 0.75));
      ctx.emitChunk({ stage: "diff_computed", identical: leftFile.sha256 === rightFile.sha256, addedLines, removedLines, hunkCount });
      await yieldAndCheckAbort(ctx.signal);

      return finalize(kind, nodeId, inputMode, [
        { relativePath: leftFile.relativePath, bytes: leftFile.bytes, sha256: leftFile.sha256 },
        { relativePath: rightFile.relativePath, bytes: rightFile.bytes, sha256: rightFile.sha256 },
      ], {
        leftPath: leftFile.relativePath, rightPath: rightFile.relativePath,
        leftSha256: leftFile.sha256, rightSha256: rightFile.sha256,
        identical: leftFile.sha256 === rightFile.sha256,
        addedLines, removedLines, hunkCount, unifiedDiff: bounded.text,
      }, bounded.truncated);
    }

    // directory_inventory
    if (staged) {
      throw new SandboxedArtifactError("UnsupportedStagedTaskKind", "directory_inventory cannot run on staged single-file inputs");
    }
    if (roots.length === 0) {
      throw new SandboxedArtifactError(
        "MountlessNodeRequiresStagedInput",
        "Compute node has no allowedRoots configured; directory_inventory requires local allowedRoots",
      );
    }
    const rawDir = typeof task.payload.path === "string" && task.payload.path.trim() ? task.payload.path : roots[0]!.canonical;
    const maxDepth = typeof task.payload.maxDepth === "number" && task.payload.maxDepth >= 0
      ? Math.min(maxInventoryDepth, Math.floor(task.payload.maxDepth))
      : maxInventoryDepth;
    const includeSha256 = task.payload.includeSha256 !== false;
    const extFilter = Array.isArray(task.payload.extensions)
      ? new Set(task.payload.extensions.filter((e): e is string => typeof e === "string").map((e) => e.toLowerCase()))
      : null;

    const dirRes = resolveConfinedPath(rawDir, roots, blockedRoots, { allowRootItself: true, expectDirectory: true });
    const entries: Array<{ relativePath: string; bytes: number; extension: string; sha256?: string }> = [];
    const sourceFiles: ArtifactSourceFileRef[] = [];
    const byExtension: Record<string, { count: number; bytes: number }> =
      Object.create(null) as Record<string, { count: number; bytes: number }>;
    let totalBytes = 0;
    let skippedSymlinksCount = 0;
    let skippedSensitiveCount = 0;
    let skippedOversizedCount = 0;
    let truncated = false;

    const queue: Array<{ absDir: string; depth: number }> = [{ absDir: dirRes.canonicalTarget, depth: 0 }];
    while (queue.length > 0) {
      await yieldAndCheckAbort(ctx.signal);
      const { absDir, depth } = queue.shift()!;
      let curDirRes: ReturnType<typeof resolveConfinedPath>;
      try {
        curDirRes = resolveConfinedPath(absDir, roots, blockedRoots, { allowRootItself: true, expectDirectory: true });
      } catch (err) {
        if (err instanceof SandboxedArtifactError && err.code === "SymlinkEscapeDenied") { skippedSymlinksCount += 1; continue; }
        if (err instanceof SandboxedArtifactError && err.code === "SensitivePathDenied") { skippedSensitiveCount += 1; continue; }
        throw err;
      }
      for (const item of fs.readdirSync(curDirRes.canonicalTarget, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (ctx.signal.aborted) throw new SandboxedArtifactError("LeaseAborted", "Artifact task aborted during inventory");
        const lower = item.name.toLowerCase();
        if (SENSITIVE_SEGMENTS.has(lower) || lower.startsWith(".silan-tmp-")) { skippedSensitiveCount += 1; continue; }
        if (item.isSymbolicLink()) { skippedSymlinksCount += 1; continue; }
        const fullChild = path.join(curDirRes.canonicalTarget, item.name);
        if (item.isDirectory()) { if (depth < maxDepth) queue.push({ absDir: fullChild, depth: depth + 1 }); continue; }
        if (!item.isFile()) continue;
        const ext = path.extname(item.name).toLowerCase() || "(none)";
        if (extFilter && !extFilter.has(ext)) continue;
        if (entries.length >= maxInventoryFiles) { truncated = true; break; }
        const fRes = resolveConfinedPath(fullChild, roots, blockedRoots);
        let file: { text: string; sha256: string; bytes: number };
        try {
          file = readConfinedRegularFile(fRes, maxFileBytes, ctx.signal);
        } catch (err) {
          if (err instanceof SandboxedArtifactError && err.code === "FileSizeLimitExceeded") {
            skippedOversizedCount += 1;
            continue;
          }
          throw err;
        }
        totalBytes += file.bytes;
        const curExt = byExtension[ext] ?? { count: 0, bytes: 0 };
        curExt.count += 1;
        curExt.bytes += file.bytes;
        byExtension[ext] = curExt;
        entries.push({ relativePath: fRes.relativePath, bytes: file.bytes, extension: ext, ...(includeSha256 ? { sha256: file.sha256 } : {}) });
        sourceFiles.push({ relativePath: fRes.relativePath, bytes: file.bytes, sha256: file.sha256 });
        if (entries.length % 4 === 0) {
          ctx.emitChunk({ stage: "inventory_batch", scannedFiles: entries.length, totalBytes });
          await yieldAndCheckAbort(ctx.signal);
        }
      }
      if (truncated) break;
    }

    ctx.emitChunk({ stage: "inventory_complete", scannedFiles: entries.length, totalBytes, skippedSymlinksCount });
    await yieldAndCheckAbort(ctx.signal);

    return finalize("directory_inventory", nodeId, inputMode, sourceFiles, {
      rootRelativePath: dirRes.relativePath,
      totalFiles: entries.length,
      totalBytes,
      byExtension,
      skippedSymlinksCount,
      skippedSensitiveCount,
      skippedOversizedCount,
      entries,
    }, truncated);
  };
}
