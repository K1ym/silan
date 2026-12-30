import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { createTwoFilesPatch } from "diff";
import { atomicWriteSecretFile, ensureSecureDir, readSecretFileChecked, zeroBuffer } from "../../../secrets/src/index.ts";
import { isPathWithin } from "../fs/path-guard.ts";
import type { NodeTaskDispatchPayload, NodeTaskExecutionContext } from "./node-worker.ts";
import { SandboxedArtifactError } from "./sandboxed-artifact-handler.ts";

const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const O_DIRECTORY = fs.constants.O_DIRECTORY ?? 0;
const O_NONBLOCK = fs.constants.O_NONBLOCK ?? 0;
const SHA256_HEX_RX = /^[0-9a-f]{64}$/;
const CONTROL_CHAR_RX = /[\u0000-\u001f\u007f]/;
const SENSITIVE_SEGMENTS = new Set([".ssh", ".gnupg", ".aws", ".kube", ".claude", ".codex", ".git", "secrets", ".secrets"]);

export const MAX_VERSIONED_TRANSFER_BYTES = 4 * 1024 * 1024;
export const DEFAULT_VERSIONED_FETCH_CHUNK_BYTES = 768 * 1024;
export const RESERVED_INTERNAL_STORAGE_TASK_KINDS = new Set(["fetch_versioned_source", "apply_versioned_writeback"]);

export interface VersionedCanonicalRoot { readonly rawResolved: string; readonly canonical: string }
export interface VersionedBlockedRoot { readonly label: string; readonly rawResolved: string; readonly canonical: string }
export interface VerifiedTextInputFile { relativePath: string; text: string; sha256: string; bytes: number }
export interface TextEditOp { find: string; replace: string; replaceAll?: boolean }

export interface TransformTextArtifactPayload {
  relativePath: string; baseSha256: string; baseBytes: number;
  proposedContent: string; proposedSha256: string; proposedBytes: number;
  unifiedDiff: string; addedLines: number; removedLines: number; appliedEditCount: number;
}

export interface FetchedVersionedSourceArtifact {
  relativePath: string; bytes: number; sha256: string; content: string;
  encoding?: "utf8" | "base64"; metadataOnly?: boolean; chunkOffset?: number; chunkBytes?: number; hasMore?: boolean;
}

export interface AppliedVersionedWritebackArtifact {
  relativePath: string; preExisted: boolean; preSha256: string | null; preBytes: number;
  postSha256: string; postBytes: number; appliedAtMs: number; preimageRecorded?: boolean; preimageId?: string;
}

export interface VersionedWritebackPreimageRecord {
  version: 1; leaseId: string; spaceId: string; relativePath: string;
  preExisted: boolean; preSha256: string | null; preBytes: number; preContentBase64: string | null;
  postSha256: string; postBytes: number; capturedAtMs: number;
}

export interface InspectedBinaryArtifact {
  relativePath: string; extension: string; bytes: number; fileSha256: string;
  detectedKind: "png_image" | "jpeg_image" | "gif_image" | "webp_image" | "pdf_document" | "xlsx_workbook" | "zip_archive" | "binary_blob";
  mimeType: string; magicHex: string;
  image?: {
    format: "png" | "jpeg" | "gif" | "webp"; width: number; height: number;
    bitDepth?: number; colorType?: number; components?: number; hasTransparency?: boolean; hasExif?: boolean; chunkTypes?: string[];
  };
  pdf?: { version: string; pageCount: number; encrypted: boolean; imageObjectCount: number; textPreview: string };
  xlsx?: {
    sheetCount: number; totalRows: number; sharedStringCount: number;
    sheets: Array<{ name: string; rowCount: number; columnCount: number; headers: string[]; sampleRows: string[][] }>;
  };
  archive?: { entryCount: number; entries: Array<{ name: string; compressedBytes: number; uncompressedBytes: number }> };
}

const sha256Hex = (data: string | Uint8Array): string => crypto.createHash("sha256").update(data).digest("hex");

export function decodeLosslessUtf8(buf: Buffer, label: string): string {
  if (buf.includes(0)) {
    throw new SandboxedArtifactError("UnsupportedNonUtf8Source", `'${label}' contains NUL bytes and cannot be transferred as UTF-8 text`);
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    throw new SandboxedArtifactError("UnsupportedNonUtf8Source", `'${label}' is not valid UTF-8 text`);
  }
  if (!Buffer.from(text, "utf8").equals(buf)) {
    throw new SandboxedArtifactError("UnsupportedNonUtf8Source", `'${label}' failed lossless UTF-8 round-trip check`);
  }
  return text;
}

function assertCleanRelativePath(rawPath: string): string[] {
  if (!rawPath || !rawPath.trim()) throw new SandboxedArtifactError("InvalidPath", "Target path must be non-empty");
  if (CONTROL_CHAR_RX.test(rawPath)) throw new SandboxedArtifactError("InvalidPath", "Target path contains control characters");
  if (path.isAbsolute(rawPath) || rawPath.startsWith("/") || rawPath.startsWith("\\") || /^[A-Za-z]:/.test(rawPath)) {
    throw new SandboxedArtifactError("InvalidPath", "Target path must be a relative path inside allowedRoots");
  }
  const segs = rawPath.split(/[\\/]+/).filter(Boolean);
  if (segs.length === 0) throw new SandboxedArtifactError("InvalidPath", "Target path must refer to a file");
  for (const seg of segs) {
    if (seg === "." || seg === "..") throw new SandboxedArtifactError("PathTraversalDenied", "'..' traversal segments are forbidden");
    const lower = seg.toLowerCase();
    if (SENSITIVE_SEGMENTS.has(lower) || lower.startsWith(".silan-tmp-")) {
      throw new SandboxedArtifactError("SensitivePathDenied", `Sensitive segment '${seg}' is hard-blocked`);
    }
  }
  return segs;
}

function assertNotBlocked(targetPath: string, blockedRoots: readonly VersionedBlockedRoot[]): void {
  const resolved = path.resolve(targetPath);
  for (const b of blockedRoots) {
    if (isPathWithin(resolved, b.rawResolved) || isPathWithin(resolved, b.canonical)) {
      throw new SandboxedArtifactError("SensitivePathDenied", `Sensitive root '${b.label}' is hard-blocked`);
    }
  }
}

function readRegularBytesNoFollow(
  canonicalParent: string,
  canonicalTarget: string,
  relativePath: string,
  maxBytes: number,
  signal: AbortSignal,
): { existed: false } | { existed: true; content: Buffer; mode: number; dev: number; ino: number } {
  if (signal.aborted) throw new SandboxedArtifactError("LeaseAborted", "Task aborted before reading file");
  const parentFd = fs.openSync(canonicalParent, fs.constants.O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  try {
    const parentBefore = fs.fstatSync(parentFd);
    if (fs.realpathSync(canonicalParent) !== canonicalParent) {
      throw new SandboxedArtifactError("SymlinkEscapeDenied", "Parent realpath drifted before open");
    }
    let fd: number;
    try {
      fd = fs.openSync(canonicalTarget, fs.constants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return { existed: false };
      if (code === "ELOOP") throw new SandboxedArtifactError("SymlinkEscapeDenied", "Target became a symlink (O_NOFOLLOW)");
      throw err;
    }
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile()) throw new SandboxedArtifactError("NonRegularFileDenied", `Not a regular file: ${relativePath}`);
      if (st.nlink > 1) throw new SandboxedArtifactError("HardlinkDenied", `Multi-hardlinked file rejected: ${relativePath}`);
      if (st.size > maxBytes) throw new SandboxedArtifactError("FileSizeLimitExceeded", `${st.size} > maxBytes (${maxBytes})`);
      const pAfter = fs.lstatSync(canonicalParent);
      const tAfter = fs.lstatSync(canonicalTarget);
      if (
        pAfter.isSymbolicLink() || pAfter.dev !== parentBefore.dev || pAfter.ino !== parentBefore.ino ||
        tAfter.isSymbolicLink() || tAfter.dev !== st.dev || tAfter.ino !== st.ino ||
        fs.realpathSync(canonicalTarget) !== canonicalTarget
      ) {
        throw new SandboxedArtifactError("SymlinkEscapeDenied", "File identity drifted during open");
      }
      const chunks: Buffer[] = [];
      let total = 0;
      const scratch = Buffer.allocUnsafe(65_536);
      for (;;) {
        if (signal.aborted) throw new SandboxedArtifactError("LeaseAborted", "Task aborted during read");
        const n = fs.readSync(fd, scratch, 0, scratch.byteLength, null);
        if (n <= 0) break;
        total += n;
        if (total > maxBytes) throw new SandboxedArtifactError("FileSizeLimitExceeded", `File grew past maxBytes (${maxBytes})`);
        chunks.push(Buffer.from(scratch.subarray(0, n)));
      }
      return { existed: true, content: chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total), mode: st.mode & 0o777, dev: st.dev, ino: st.ino };
    } finally {
      fs.closeSync(fd);
    }
  } finally {
    fs.closeSync(parentFd);
  }
}

/**
 * Pure in-memory deterministic text transform producing a verifiable candidate update (`proposedContent`,
 * `proposedSha256`, `unifiedDiff`) anchored to `baseSha256`. Performs zero filesystem writes.
 */
export function executeTransformTextArtifact(params: {
  file: VerifiedTextInputFile;
  payload: Record<string, unknown>;
  maxBytes?: number;
}): TransformTextArtifactPayload {
  const { file, payload } = params;
  const maxBytes = Math.min(MAX_VERSIONED_TRANSFER_BYTES, params.maxBytes ?? MAX_VERSIONED_TRANSFER_BYTES);
  const rawEdits = payload.edits;
  const prependText = typeof payload.prependText === "string" ? payload.prependText : null;
  const appendText = typeof payload.appendText === "string" ? payload.appendText : null;

  let edits: TextEditOp[] = [];
  if (rawEdits !== undefined) {
    if (!Array.isArray(rawEdits) || rawEdits.length > 64) {
      throw new SandboxedArtifactError("InvalidTaskPayload", "edits must be an array of at most 64 text edit ops");
    }
    edits = rawEdits.map((item, idx) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new SandboxedArtifactError("InvalidTaskPayload", `edits[${idx}] must be an object`);
      }
      const rec = item as Record<string, unknown>;
      if (typeof rec.find !== "string" || rec.find.length === 0 || typeof rec.replace !== "string") {
        throw new SandboxedArtifactError("InvalidTaskPayload", `edits[${idx}] requires non-empty string 'find' and string 'replace'`);
      }
      return { find: rec.find, replace: rec.replace, replaceAll: rec.replaceAll === true };
    });
  }

  if (edits.length === 0 && prependText === null && appendText === null) {
    throw new SandboxedArtifactError("InvalidTaskPayload", "transform_text_artifact requires non-empty edits, prependText, or appendText");
  }

  let next = file.text;
  let appliedEditCount = 0;
  for (const edit of edits) {
    const parts = next.split(edit.find);
    const occurrences = parts.length - 1;
    if (occurrences === 0) {
      throw new SandboxedArtifactError("EditTargetNotFound", `Edit target text not found in '${file.relativePath}'`);
    }
    if (occurrences > 1 && !edit.replaceAll) {
      throw new SandboxedArtifactError("AmbiguousEditTarget", `Edit target matched ${occurrences} times without replaceAll:true`);
    }
    next = parts.join(edit.replace);
    appliedEditCount += occurrences;
  }
  if (prependText !== null) { next = `${prependText}${next}`; appliedEditCount += 1; }
  if (appendText !== null) { next = `${next}${appendText}`; appliedEditCount += 1; }

  const outBuf = Buffer.from(next, "utf8");
  if (outBuf.byteLength > maxBytes) {
    throw new SandboxedArtifactError("FileSizeLimitExceeded", `Proposed content (${outBuf.byteLength}B) exceeds limit (${maxBytes}B)`);
  }
  if (outBuf.includes(0)) {
    throw new SandboxedArtifactError("UnsupportedNonUtf8Source", "Proposed content must not contain NUL bytes");
  }

  const proposedSha256 = sha256Hex(outBuf);
  const ctxLines = typeof payload.contextLines === "number" && payload.contextLines >= 0 ? Math.min(20, Math.floor(payload.contextLines)) : 3;
  const unifiedDiff = createTwoFilesPatch(file.relativePath, file.relativePath, file.text, next, "", "", { context: ctxLines });
  let addedLines = 0;
  let removedLines = 0;
  for (const line of unifiedDiff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) addedLines += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) removedLines += 1;
  }

  return {
    relativePath: file.relativePath,
    baseSha256: file.sha256,
    baseBytes: file.bytes,
    proposedContent: next,
    proposedSha256,
    proposedBytes: outBuf.byteLength,
    unifiedDiff,
    addedLines,
    removedLines,
    appliedEditCount,
  };
}

/**
 * Storage-node single-file versioned fetch (`pure_read`): reads strictly one confined file from
 * `allowedRoots`, verifies optional `expectedSha256` pin on the full file, supports UTF-8 or Base64
 * encoding, metadata-only pre-flight checks, and bounded chunk slicing without dumping directories.
 */
export function executeFetchVersionedSource(params: {
  payload: Record<string, unknown>;
  roots: readonly VersionedCanonicalRoot[];
  blockedRoots: readonly VersionedBlockedRoot[];
  resolveExistingFile: (inputPath: string) => { canonicalTarget: string; canonicalParent: string; relativePath: string };
  maxFileBytes: number;
  ctx: NodeTaskExecutionContext;
}): FetchedVersionedSourceArtifact {
  const { payload, roots, resolveExistingFile, ctx } = params;
  if (roots.length === 0) {
    throw new SandboxedArtifactError("MountlessStorageOpDenied", "fetch_versioned_source requires configured storage allowedRoots");
  }
  const rawPath = payload.path;
  if (typeof rawPath !== "string" || !rawPath.trim()) {
    throw new SandboxedArtifactError("InvalidTaskPayload", "Missing string field 'path'");
  }
  const expectedSha = typeof payload.expectedSha256 === "string" && payload.expectedSha256.trim() ? payload.expectedSha256.trim().toLowerCase() : null;
  if (expectedSha !== null && !SHA256_HEX_RX.test(expectedSha)) {
    throw new SandboxedArtifactError("InvalidTaskPayload", "expectedSha256 must be a 64-character hex digest");
  }
  const encoding: "utf8" | "base64" = payload.encoding === "base64" ? "base64" : "utf8";
  const requireUtf8 = payload.requireUtf8 === true || (payload.requireUtf8 !== false && encoding === "utf8");
  const metadataOnly = payload.metadataOnly === true;
  const rawOffset = payload.offsetBytes;
  const rawMaxChunk = payload.maxChunkBytes;
  const chunked = rawOffset !== undefined || rawMaxChunk !== undefined;
  const offsetBytes = rawOffset === undefined ? 0 : (typeof rawOffset === "number" && Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : -1);
  if (offsetBytes < 0) {
    throw new SandboxedArtifactError("InvalidTaskPayload", "offsetBytes must be a non-negative integer");
  }

  const resolved = resolveExistingFile(rawPath);
  const limit = Math.min(params.maxFileBytes, MAX_VERSIONED_TRANSFER_BYTES);
  const readRes = readRegularBytesNoFollow(resolved.canonicalParent, resolved.canonicalTarget, resolved.relativePath, limit, ctx.signal);
  if (!readRes.existed) {
    throw new SandboxedArtifactError("ArtifactFileNotFound", `File not found: ${resolved.relativePath}`);
  }
  const totalBytes = readRes.content.byteLength;
  const sha256 = sha256Hex(readRes.content);
  if (expectedSha !== null && sha256 !== expectedSha) {
    throw new SandboxedArtifactError("SourceVersionMismatch", `'${resolved.relativePath}' expected sha256=${expectedSha}, observed=${sha256}`);
  }
  if (metadataOnly) {
    return { relativePath: resolved.relativePath, bytes: totalBytes, sha256, content: "", metadataOnly: true };
  }
  const validatedText = requireUtf8 ? decodeLosslessUtf8(readRes.content, resolved.relativePath) : null;
  if (!chunked && encoding === "utf8") {
    return { relativePath: resolved.relativePath, bytes: totalBytes, sha256, content: validatedText ?? decodeLosslessUtf8(readRes.content, resolved.relativePath) };
  }
  if (!chunked) {
    return { relativePath: resolved.relativePath, bytes: totalBytes, sha256, encoding: "base64", content: readRes.content.toString("base64") };
  }
  if (offsetBytes > totalBytes) {
    throw new SandboxedArtifactError("InvalidTaskPayload", `offsetBytes (${offsetBytes}) exceeds file byte length (${totalBytes})`);
  }
  const maxChunkBytes =
    typeof rawMaxChunk === "number" && Number.isInteger(rawMaxChunk) && rawMaxChunk >= 1024
      ? Math.min(limit, rawMaxChunk)
      : DEFAULT_VERSIONED_FETCH_CHUNK_BYTES;
  const slice = readRes.content.subarray(offsetBytes, Math.min(totalBytes, offsetBytes + maxChunkBytes));
  return {
    relativePath: resolved.relativePath,
    bytes: totalBytes,
    sha256,
    encoding: "base64",
    content: slice.toString("base64"),
    chunkOffset: offsetBytes,
    chunkBytes: slice.byteLength,
    hasMore: offsetBytes + slice.byteLength < totalBytes,
  };
}

function sanitizePreimageId(leaseId: string): string {
  const clean = leaseId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 96);
  return clean.length > 0 ? clean : `wb_${crypto.randomBytes(6).toString("hex")}`;
}

function loadOrCreateWritebackBackupKey(stateDir: string): Buffer {
  const resolvedDir = path.resolve(stateDir);
  ensureSecureDir(resolvedDir);
  const keyPath = path.join(resolvedDir, "writeback-backup.key");
  if (fs.existsSync(keyPath)) {
    const raw = readSecretFileChecked(keyPath);
    try {
      const key = Buffer.from(raw.toString("utf8").trim(), "base64");
      if (key.byteLength === 32) return key;
    } finally {
      zeroBuffer(raw);
    }
  }
  const fresh = crypto.randomBytes(32);
  const encoded = Buffer.from(`${fresh.toString("base64")}\n`, "utf8");
  try {
    atomicWriteSecretFile(keyPath, encoded);
  } finally {
    zeroBuffer(encoded);
  }
  return fresh;
}

function writeVersionedWritebackPreimage(params: {
  stateDir: string; leaseId: string; spaceId: string; record: VersionedWritebackPreimageRecord;
}): string {
  const preimageId = sanitizePreimageId(params.leaseId);
  const dir = path.join(path.resolve(params.stateDir), "writeback-preimages");
  ensureSecureDir(dir);
  const key = loadOrCreateWritebackBackupKey(params.stateDir);
  const nonce24 = crypto.randomBytes(24);
  const aad = Buffer.from(JSON.stringify(["silan-wb-preimage-v1", preimageId, params.spaceId]), "utf8");
  const pt = Buffer.from(JSON.stringify(params.record), "utf8");
  try {
    const ct = xchacha20poly1305(key, nonce24, aad).encrypt(pt);
    const env = Buffer.from(
      `${JSON.stringify({ version: 1, preimageId, spaceId: params.spaceId, nonceB64: nonce24.toString("base64"), ciphertextB64: Buffer.from(ct).toString("base64") })}\n`,
      "utf8",
    );
    try { atomicWriteSecretFile(path.join(dir, `${preimageId}.enc.json`), env); } finally { zeroBuffer(env); }
    return preimageId;
  } finally {
    zeroBuffer(key); zeroBuffer(pt);
  }
}

export function readVersionedWritebackPreimage(stateDir: string, leaseId: string): VersionedWritebackPreimageRecord | null {
  const preimageId = sanitizePreimageId(leaseId);
  const filePath = path.join(path.resolve(stateDir), "writeback-preimages", `${preimageId}.enc.json`);
  if (!fs.existsSync(filePath)) return null;
  const key = loadOrCreateWritebackBackupKey(stateDir);
  const raw = readSecretFileChecked(filePath);
  try {
    const env = JSON.parse(raw.toString("utf8")) as { version?: number; spaceId?: string; nonceB64?: string; ciphertextB64?: string };
    if (env.version !== 1 || typeof env.spaceId !== "string" || typeof env.nonceB64 !== "string" || typeof env.ciphertextB64 !== "string") {
      throw new Error("CorruptWritebackPreimageEnvelope");
    }
    const aad = Buffer.from(JSON.stringify(["silan-wb-preimage-v1", preimageId, env.spaceId]), "utf8");
    const pt = xchacha20poly1305(key, Buffer.from(env.nonceB64, "base64"), aad).decrypt(Buffer.from(env.ciphertextB64, "base64"));
    try { return JSON.parse(Buffer.from(pt).toString("utf8")) as VersionedWritebackPreimageRecord; } finally { zeroBuffer(pt); }
  } finally {
    zeroBuffer(key); zeroBuffer(raw);
  }
}

/**
 * Storage-node governed atomic write-back (`reversible` only): confines target inside `allowedRoots`,
 * verifies optimistic `expectedPreState` (preserving manual edits on drift), verifies `expectedPostSha256`,
 * and atomically writes via `O_CREAT|O_EXCL|O_NOFOLLOW` temp file + `fsync` + `rename`.
 */
export function executeApplyVersionedWriteback(params: {
  task: NodeTaskDispatchPayload;
  roots: readonly VersionedCanonicalRoot[];
  blockedRoots: readonly VersionedBlockedRoot[];
  maxFileBytes: number;
  stateDir?: string;
  nowMs: () => number;
  ctx: NodeTaskExecutionContext;
}): AppliedVersionedWritebackArtifact {
  const { task, roots, blockedRoots, maxFileBytes, nowMs, ctx } = params;
  if (task.effectClass !== "reversible") {
    throw new SandboxedArtifactError("WriteBackRequiresReversibleEffect", "apply_versioned_writeback requires effectClass 'reversible'");
  }
  if (roots.length === 0) {
    throw new SandboxedArtifactError("MountlessStorageOpDenied", "apply_versioned_writeback requires configured storage allowedRoots");
  }
  if (roots.length > 1) {
    throw new SandboxedArtifactError("AmbiguousStorageRoot", "Storage node write-back requires a single unambiguous allowedRoot");
  }
  const root = roots[0]!;
  if (fs.realpathSync(root.canonical) !== root.canonical) {
    throw new SandboxedArtifactError("SymlinkEscapeDenied", "Storage root canonical identity drifted");
  }

  const p = task.payload;
  const rawRel = p.targetRelativePath;
  if (typeof rawRel !== "string") throw new SandboxedArtifactError("InvalidTaskPayload", "Missing 'targetRelativePath'");
  const segs = assertCleanRelativePath(rawRel);
  const relativePath = segs.join("/");

  if (typeof p.proposedContent !== "string") throw new SandboxedArtifactError("InvalidTaskPayload", "Missing 'proposedContent'");
  if (typeof p.expectedPostSha256 !== "string" || !SHA256_HEX_RX.test(p.expectedPostSha256)) {
    throw new SandboxedArtifactError("InvalidTaskPayload", "Invalid 'expectedPostSha256'");
  }
  if (typeof p.expectedPostBytes !== "number" || !Number.isInteger(p.expectedPostBytes) || p.expectedPostBytes < 0) {
    throw new SandboxedArtifactError("InvalidTaskPayload", "Invalid 'expectedPostBytes'");
  }
  const limit = Math.min(maxFileBytes, MAX_VERSIONED_TRANSFER_BYTES);
  const outBuf = Buffer.from(p.proposedContent, "utf8");
  decodeLosslessUtf8(outBuf, relativePath);
  if (outBuf.byteLength > limit) {
    throw new SandboxedArtifactError("FileSizeLimitExceeded", `Write-back content (${outBuf.byteLength}B) exceeds limit (${limit}B)`);
  }
  const postSha256 = sha256Hex(outBuf);
  if (outBuf.byteLength !== p.expectedPostBytes || postSha256 !== p.expectedPostSha256) {
    throw new SandboxedArtifactError("ProposedDigestMismatch", "Write-back payload digest or byte length mismatch");
  }

  const preRaw = p.expectedPreState;
  if (!preRaw || typeof preRaw !== "object" || Array.isArray(preRaw)) {
    throw new SandboxedArtifactError("InvalidTaskPayload", "Missing 'expectedPreState'");
  }
  const preObj = preRaw as { existed?: unknown; sha256?: unknown; bytes?: unknown };
  if (typeof preObj.existed !== "boolean") throw new SandboxedArtifactError("InvalidTaskPayload", "expectedPreState.existed must be boolean");
  const expectedPreSha = preObj.existed ? (typeof preObj.sha256 === "string" && SHA256_HEX_RX.test(preObj.sha256) ? preObj.sha256 : null) : null;
  if (preObj.existed && expectedPreSha === null) throw new SandboxedArtifactError("InvalidTaskPayload", "expectedPreState.sha256 required when existed=true");
  if (!preObj.existed && preObj.sha256 !== null && preObj.sha256 !== undefined) {
    throw new SandboxedArtifactError("InvalidTaskPayload", "expectedPreState.sha256 must be null when existed=false");
  }
  const expectedPreBytes = typeof preObj.bytes === "number" && Number.isInteger(preObj.bytes) && preObj.bytes >= 0 ? preObj.bytes : null;

  // Walk / create parent directories safely with zero symlinks
  let curDir = root.canonical;
  for (let i = 0; i < segs.length - 1; i++) {
    curDir = path.join(curDir, segs[i]!);
    assertNotBlocked(curDir, blockedRoots);
    let st: fs.Stats | null = null;
    try { st = fs.lstatSync(curDir); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
    if (st) {
      if (st.isSymbolicLink() || !st.isDirectory()) throw new SandboxedArtifactError("SymlinkEscapeDenied", `Unsafe parent segment '${segs[i]}'`);
    } else {
      fs.mkdirSync(curDir, { mode: 0o755 });
      const created = fs.lstatSync(curDir);
      if (created.isSymbolicLink() || !created.isDirectory()) throw new SandboxedArtifactError("SymlinkEscapeDenied", "Parent creation race");
    }
    const realDir = fs.realpathSync(curDir);
    if (!isPathWithin(realDir, root.canonical)) throw new SandboxedArtifactError("SymlinkEscapeDenied", "Parent realpath escaped storage root");
  }

  const canonicalParent = fs.realpathSync(curDir);
  if (!isPathWithin(canonicalParent, root.canonical)) throw new SandboxedArtifactError("SymlinkEscapeDenied", "Canonical parent escaped root");
  const canonicalTarget = path.join(canonicalParent, segs[segs.length - 1]!);
  assertNotBlocked(canonicalTarget, blockedRoots);

  const preRead = readRegularBytesNoFollow(canonicalParent, canonicalTarget, relativePath, limit, ctx.signal);
  let preExisted = false;
  let preSha256: string | null = null;
  let preBytes = 0;
  let targetMode = 0o644;
  let preDevIno: { dev: number; ino: number } | null = null;

  if (preObj.existed) {
    if (!preRead.existed) {
      throw new SandboxedArtifactError("PreStateMismatch", `Target '${relativePath}' does not exist; refusing write-back`);
    }
    const obsSha = sha256Hex(preRead.content);
    if (obsSha !== expectedPreSha || (expectedPreBytes !== null && preRead.content.byteLength !== expectedPreBytes)) {
      throw new SandboxedArtifactError(
        "PreStateMismatch",
        `Target '${relativePath}' changed since read (expected sha256=${expectedPreSha}, observed=${obsSha}); manual edit preserved`,
      );
    }
    preExisted = true;
    preSha256 = obsSha;
    preBytes = preRead.content.byteLength;
    targetMode = preRead.mode;
    preDevIno = { dev: preRead.dev, ino: preRead.ino };
  } else if (preRead.existed) {
    throw new SandboxedArtifactError("PreStateMismatch", `Target '${relativePath}' already exists; refusing to overwrite`);
  }

  if (ctx.signal.aborted) throw new SandboxedArtifactError("LeaseAborted", "Write-back aborted before atomic commit");
  const preimageId =
    typeof params.stateDir === "string" && params.stateDir.trim().length > 0
      ? writeVersionedWritebackPreimage({
          stateDir: params.stateDir, leaseId: task.leaseId, spaceId: task.spaceId,
          record: {
            version: 1, leaseId: task.leaseId, spaceId: task.spaceId, relativePath, preExisted, preSha256, preBytes,
            preContentBase64: preExisted && preRead.existed ? preRead.content.toString("base64") : null,
            postSha256, postBytes: outBuf.byteLength, capturedAtMs: nowMs(),
          },
        })
      : undefined;

  const parentFd = fs.openSync(canonicalParent, fs.constants.O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  const tmpPath = path.join(canonicalParent, `.silan-tmp-nodewb-${crypto.randomBytes(8).toString("hex")}`);
  let tmpCreated = false;
  try {
    const parentStat = fs.fstatSync(parentFd);
    const tmpFd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW, targetMode);
    tmpCreated = true;
    try {
      fs.writeSync(tmpFd, outBuf, 0, outBuf.byteLength, 0);
      fs.fsyncSync(tmpFd);
    } finally {
      fs.closeSync(tmpFd);
    }
    const pNow = fs.lstatSync(canonicalParent);
    if (pNow.isSymbolicLink() || pNow.dev !== parentStat.dev || pNow.ino !== parentStat.ino || fs.realpathSync(canonicalParent) !== canonicalParent) {
      throw new SandboxedArtifactError("SymlinkEscapeDenied", "Parent directory drifted before atomic rename");
    }
    if (preDevIno) {
      const tNow = fs.lstatSync(canonicalTarget);
      if (tNow.isSymbolicLink() || !tNow.isFile() || tNow.nlink > 1 || tNow.dev !== preDevIno.dev || tNow.ino !== preDevIno.ino) {
        throw new SandboxedArtifactError("PreStateMismatch", "Target file identity changed before atomic rename");
      }
      const recheck = readRegularBytesNoFollow(canonicalParent, canonicalTarget, relativePath, limit, ctx.signal);
      if (!recheck.existed || recheck.content.byteLength !== preBytes || sha256Hex(recheck.content) !== preSha256) {
        throw new SandboxedArtifactError("PreStateMismatch", "Target file content changed before atomic rename; manual edit preserved");
      }
    } else {
      try {
        fs.lstatSync(canonicalTarget);
        throw new SandboxedArtifactError("PreStateMismatch", "Target file appeared before atomic rename");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
    }
    fs.renameSync(tmpPath, canonicalTarget);
    tmpCreated = false;
    try { fs.fsyncSync(parentFd); } catch { /* fsync on directory fd may be unsupported on some FS */ }
  } finally {
    if (tmpCreated) { try { fs.unlinkSync(tmpPath); } catch { /* ignore */ } }
    fs.closeSync(parentFd);
  }

  return {
    relativePath, preExisted, preSha256, preBytes, postSha256, postBytes: outBuf.byteLength,
    appliedAtMs: nowMs(), preimageRecorded: Boolean(preimageId), ...(preimageId ? { preimageId } : {}),
  };
}

interface ZipMember { name: string; method: number; compressedBytes: number; uncompressedBytes: number; localHeaderOffset: number }

const MAX_INFLATED_ZIP_ENTRY_BYTES = 8 * 1024 * 1024;

function parseZipDirectory(buf: Buffer): ZipMember[] | null {
  if (buf.byteLength < 22 || buf.readUInt32LE(0) !== 0x04034b50) return null;
  const minEocd = Math.max(0, buf.byteLength - 65_557);
  let eocdOffset = -1;
  for (let i = buf.byteLength - 22; i >= minEocd; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocdOffset = i; break; }
  }
  if (eocdOffset < 0) return null;
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (cdOffset + cdSize > buf.byteLength || totalEntries > 2048) return null;
  const members: ZipMember[] = [];
  let pos = cdOffset;
  for (let i = 0; i < totalEntries && pos + 46 <= cdOffset + cdSize; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buf.readUInt16LE(pos + 10);
    const compressedBytes = buf.readUInt32LE(pos + 20);
    const uncompressedBytes = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen > buf.byteLength) break;
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    members.push({ name, method, compressedBytes, uncompressedBytes, localHeaderOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return members;
}

function extractZipMemberBytes(buf: Buffer, m: ZipMember, maxOut = MAX_INFLATED_ZIP_ENTRY_BYTES): Buffer | null {
  if (m.uncompressedBytes > maxOut || m.localHeaderOffset + 30 > buf.byteLength) return null;
  if (buf.readUInt32LE(m.localHeaderOffset) !== 0x04034b50) return null;
  const nameLen = buf.readUInt16LE(m.localHeaderOffset + 26);
  const extraLen = buf.readUInt16LE(m.localHeaderOffset + 28);
  const dataStart = m.localHeaderOffset + 30 + nameLen + extraLen;
  const dataEnd = dataStart + m.compressedBytes;
  if (dataStart < 0 || dataEnd > buf.byteLength) return null;
  const raw = buf.subarray(dataStart, dataEnd);
  if (m.method === 0) return Buffer.from(raw);
  if (m.method === 8) {
    try {
      return zlib.inflateRawSync(raw, { maxOutputLength: maxOut });
    } catch {
      return null;
    }
  }
  return null;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16) || 32))
    .replace(/&#([0-9]+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10) || 32))
    .replace(/&amp;/g, "&");
}

function colLettersToIndex(ref: string): number {
  const letters = /^[A-Za-z]+/.exec(ref)?.[0]?.toUpperCase() ?? "";
  let idx = 0;
  for (let i = 0; i < letters.length; i++) idx = idx * 26 + (letters.charCodeAt(i) - 64);
  return Math.max(0, idx - 1);
}

function parseXlsxWorkbookSummary(buf: Buffer, members: readonly ZipMember[], maxSampleRows: number): InspectedBinaryArtifact["xlsx"] | null {
  const byName = new Map(members.map((m) => [m.name.replace(/^\/+/, ""), m]));
  const wbMember = byName.get("xl/workbook.xml");
  if (!wbMember) return null;
  const wbXml = extractZipMemberBytes(buf, wbMember)?.toString("utf8");
  if (!wbXml) return null;

  const relsXml = byName.get("xl/_rels/workbook.xml.rels")
    ? extractZipMemberBytes(buf, byName.get("xl/_rels/workbook.xml.rels")!)?.toString("utf8") ?? ""
    : "";
  const targetByRid = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    const attrs = m[1] ?? "";
    const id = /\bId="([^"]+)"/.exec(attrs)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1];
    if (id && target) {
      const clean = target.startsWith("/") ? target.replace(/^\/+/, "") : `xl/${target.replace(/^\.\//, "")}`;
      targetByRid.set(id, clean);
    }
  }

  const sharedStrings: string[] = [];
  const sstMember = byName.get("xl/sharedStrings.xml");
  if (sstMember) {
    const sstXml = extractZipMemberBytes(buf, sstMember)?.toString("utf8") ?? "";
    for (const si of sstXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
      const parts: string[] = [];
      for (const t of (si[1] ?? "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) parts.push(decodeXmlEntities(t[1] ?? ""));
      sharedStrings.push(parts.join(""));
    }
  }

  const sheetDefs: Array<{ name: string; entryName: string }> = [];
  let idx = 0;
  for (const sm of wbXml.matchAll(/<sheet\b([^>]*?)\/?>/g)) {
    idx += 1;
    const attrs = sm[1] ?? "";
    const name = decodeXmlEntities(/\bname="([^"]*)"/.exec(attrs)?.[1] ?? `Sheet${idx}`);
    const rid = /\br:id="([^"]+)"/.exec(attrs)?.[1];
    const entryName = (rid && targetByRid.get(rid)) ?? `xl/worksheets/sheet${idx}.xml`;
    sheetDefs.push({ name, entryName });
  }

  let totalRows = 0;
  const sheets = sheetDefs.map((sd) => {
    const member = byName.get(sd.entryName);
    const xml = member ? extractZipMemberBytes(buf, member)?.toString("utf8") ?? "" : "";
    const parsedRows: string[][] = [];
    let rowCount = 0;
    let maxCols = 0;
    for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      rowCount += 1;
      const rowCells: string[] = [];
      let nextCol = 0;
      for (const cm of (rm[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cm[1] ?? "";
        const inner = cm[2] ?? "";
        const ref = /\br="([A-Za-z]+[0-9]+)"/.exec(attrs)?.[1];
        const cIdx = ref ? colLettersToIndex(ref) : nextCol;
        nextCol = cIdx + 1;
        const cType = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? "n";
        let val = "";
        if (cType === "inlineStr") {
          const ts: string[] = [];
          for (const tm of inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) ts.push(decodeXmlEntities(tm[1] ?? ""));
          val = ts.join("");
        } else {
          const rawV = decodeXmlEntities(/<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? "");
          if (cType === "s") {
            const sIdx = Number(rawV);
            val = Number.isInteger(sIdx) && sIdx >= 0 && sIdx < sharedStrings.length ? sharedStrings[sIdx]! : rawV;
          } else if (cType === "b") {
            val = rawV === "1" ? "true" : "false";
          } else {
            val = rawV;
          }
        }
        while (rowCells.length <= cIdx && rowCells.length < 128) rowCells.push("");
        if (cIdx < 128) rowCells[cIdx] = val;
      }
      if (rowCells.length > maxCols) maxCols = rowCells.length;
      if (parsedRows.length < maxSampleRows + 1) parsedRows.push(rowCells);
    }
    totalRows += rowCount;
    return {
      name: sd.name,
      rowCount,
      columnCount: maxCols,
      headers: parsedRows[0] ?? [],
      sampleRows: parsedRows.slice(1, 1 + maxSampleRows),
    };
  });

  return { sheetCount: sheets.length, totalRows, sharedStringCount: sharedStrings.length, sheets };
}

function extractPdfStreamsText(buf: Buffer, maxChars = 65_536): string {
  const latin = buf.toString("latin1");
  const out: string[] = [];
  let total = 0;
  const pushText = (s: string) => {
    if (!s || total >= maxChars) return;
    const slice = s.slice(0, maxChars - total);
    out.push(slice);
    total += slice.length;
  };
  for (const lit of latin.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)) {
    const clean = (lit[1] ?? "").replace(/\\([()\\])/g, "$1").replace(/\\n/g, "\n").replace(/\\r/g, " ");
    if (/[\x20-\x7e]{3,}/.test(clean)) pushText(clean);
    if (total >= maxChars) break;
  }
  let cursor = 0;
  while (total < maxChars) {
    const sIdx = latin.indexOf("stream", cursor);
    if (sIdx < 0) break;
    let dataStart = sIdx + 6;
    if (latin[dataStart] === "\r" && latin[dataStart + 1] === "\n") dataStart += 2;
    else if (latin[dataStart] === "\n") dataStart += 1;
    else { cursor = sIdx + 6; continue; }
    const eIdx = latin.indexOf("endstream", dataStart);
    if (eIdx < 0) break;
    cursor = eIdx + 9;
    const dictWindow = latin.slice(Math.max(0, sIdx - 256), sIdx);
    if (!dictWindow.includes("/FlateDecode")) continue;
    let end = eIdx;
    if (end > dataStart && latin[end - 1] === "\n") end -= 1;
    if (end > dataStart && latin[end - 1] === "\r") end -= 1;
    const compressed = buf.subarray(dataStart, end);
    if (compressed.byteLength === 0 || compressed.byteLength > 2 * 1024 * 1024) continue;
    try {
      const inflated = zlib.inflateSync(compressed, { maxOutputLength: 2 * 1024 * 1024 }).toString("latin1");
      for (const lit of inflated.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)) {
        const clean = (lit[1] ?? "").replace(/\\([()\\])/g, "$1");
        if (clean.trim()) pushText(clean);
      }
      pushText(inflated);
    } catch {
      /* ignore non-standard or parameterized Predictor stream */
    }
  }
  return out.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * Extracts bounded plaintext views from compressed binary containers (`.xlsx` / OOXML ZIP XML streams
 * and PDF `/FlateDecode` streams) so `OutboundLeakFirewall` can inspect embedded cell/document text
 * before cross-device binary staging without false-blocking opaque compressed noise.
 */
export function extractBinaryScannableText(buf: Buffer): string {
  const chunks: string[] = [];
  let budget = 1_048_576;
  const members = parseZipDirectory(buf);
  if (members) {
    for (const m of members) {
      if (budget <= 0) break;
      chunks.push(m.name);
      if (/\.(xml|rels|txt|csv|json|md)$/i.test(m.name)) {
        const data = extractZipMemberBytes(buf, m, Math.min(MAX_INFLATED_ZIP_ENTRY_BYTES, budget));
        if (data) {
          const txt = decodeXmlEntities(data.toString("utf8"));
          chunks.push(txt.slice(0, budget));
          budget -= txt.length;
        }
      }
    }
  } else if (buf.byteLength >= 5 && buf.subarray(0, 5).toString("ascii") === "%PDF-") {
    chunks.push(extractPdfStreamsText(buf, 262_144));
  }
  return chunks.join("\n");
}

function parsePngSummary(buf: Buffer): InspectedBinaryArtifact["image"] | null {
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.byteLength < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) return null;
  if (buf.subarray(12, 16).toString("ascii") !== "IHDR") return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const bitDepth = buf.readUInt8(24);
  const colorType = buf.readUInt8(25);
  const chunkTypes: string[] = [];
  let hasTransparency = colorType === 4 || colorType === 6;
  let hasExif = false;
  let pos = 8;
  while (pos + 12 <= buf.byteLength && chunkTypes.length < 64) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString("ascii");
    chunkTypes.push(type);
    if (type === "tRNS") hasTransparency = true;
    if (type === "eXIf") hasExif = true;
    if (type === "IEND") break;
    pos += 12 + len;
  }
  return { format: "png", width, height, bitDepth, colorType, hasTransparency, hasExif, chunkTypes };
}

function parseJpegSummary(buf: Buffer): InspectedBinaryArtifact["image"] | null {
  if (buf.byteLength < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let pos = 2;
  let width = 0;
  let height = 0;
  let bitDepth: number | undefined;
  let components: number | undefined;
  let hasExif = false;
  const SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  while (pos + 4 <= buf.byteLength) {
    if (buf[pos] !== 0xff) { pos += 1; continue; }
    while (pos < buf.byteLength && buf[pos] === 0xff) pos += 1;
    if (pos >= buf.byteLength) break;
    const marker = buf[pos]!;
    pos += 1;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (pos + 2 > buf.byteLength) break;
    const segLen = buf.readUInt16BE(pos);
    if (segLen < 2 || pos + segLen > buf.byteLength) break;
    if (marker === 0xe1 && segLen >= 8 && buf.subarray(pos + 2, pos + 6).toString("ascii") === "Exif") {
      hasExif = true;
    }
    if (SOF_MARKERS.has(marker) && segLen >= 8) {
      bitDepth = buf.readUInt8(pos + 2);
      height = buf.readUInt16BE(pos + 3);
      width = buf.readUInt16BE(pos + 5);
      components = buf.readUInt8(pos + 7);
    }
    pos += segLen;
  }
  return width > 0 && height > 0 ? { format: "jpeg", width, height, bitDepth, components, hasExif } : null;
}

/**
 * Pure in-memory structured inspection of binary originals (PNG/JPEG/GIF/WebP photos, PDF documents,
 * `.xlsx` OOXML workbooks, and generic binary blobs up to `4 MiB`) inside a sandboxed/mountless compute node.
 */
export function executeInspectBinaryArtifact(params: {
  relativePath: string;
  content: Buffer;
  sha256: string;
  payload: Record<string, unknown>;
}): InspectedBinaryArtifact {
  const { relativePath, content, sha256, payload } = params;
  const extension = path.extname(relativePath).toLowerCase();
  const magicHex = content.subarray(0, Math.min(16, content.byteLength)).toString("hex");
  const maxSampleRows =
    typeof payload.maxSampleRows === "number" && payload.maxSampleRows >= 0
      ? Math.min(25, Math.floor(payload.maxSampleRows))
      : 5;

  const png = parsePngSummary(content);
  if (png) return { relativePath, extension, bytes: content.byteLength, fileSha256: sha256, detectedKind: "png_image", mimeType: "image/png", magicHex, image: png };
  const jpeg = parseJpegSummary(content);
  if (jpeg) return { relativePath, extension, bytes: content.byteLength, fileSha256: sha256, detectedKind: "jpeg_image", mimeType: "image/jpeg", magicHex, image: jpeg };
  if (content.byteLength >= 10 && (content.subarray(0, 6).toString("ascii") === "GIF87a" || content.subarray(0, 6).toString("ascii") === "GIF89a")) {
    return {
      relativePath, extension, bytes: content.byteLength, fileSha256: sha256,
      detectedKind: "gif_image", mimeType: "image/gif", magicHex,
      image: { format: "gif", width: content.readUInt16LE(6), height: content.readUInt16LE(8) },
    };
  }
  if (content.byteLength >= 30 && content.subarray(0, 4).toString("ascii") === "RIFF" && content.subarray(8, 12).toString("ascii") === "WEBP") {
    const chunk = content.subarray(12, 16).toString("ascii");
    let width = 0, height = 0;
    if (chunk === "VP8X") { width = 1 + content.readUIntLE(24, 3); height = 1 + content.readUIntLE(27, 3); }
    else if (chunk === "VP8 ") { width = content.readUInt16LE(26) & 0x3fff; height = content.readUInt16LE(28) & 0x3fff; }
    else if (chunk === "VP8L") { const b = content.readUInt32LE(21); width = (b & 0x3fff) + 1; height = ((b >> 14) & 0x3fff) + 1; }
    return { relativePath, extension, bytes: content.byteLength, fileSha256: sha256, detectedKind: "webp_image", mimeType: "image/webp", magicHex, image: { format: "webp", width, height } };
  }
  if (content.byteLength >= 8 && content.subarray(0, 5).toString("ascii") === "%PDF-") {
    const latin = content.toString("latin1");
    const version = /^%PDF-([0-9]+\.[0-9]+)/.exec(latin)?.[1] ?? "unknown";
    const pageMatches = latin.match(/\/Type\s*\/Page\b(?!s)/g);
    let pageCount = pageMatches ? pageMatches.length : 0;
    if (pageCount === 0) {
      const countMatch = /\/Type\s*\/Pages\b[\s\S]{0,256}?\/Count\s+([0-9]+)/.exec(latin);
      if (countMatch) pageCount = Number(countMatch[1]) || 0;
    }
    return {
      relativePath, extension, bytes: content.byteLength, fileSha256: sha256,
      detectedKind: "pdf_document", mimeType: "application/pdf", magicHex,
      pdf: {
        version, pageCount, encrypted: /\/Encrypt\b/.test(latin),
        imageObjectCount: (latin.match(/\/Subtype\s*\/Image\b/g) ?? []).length,
        textPreview: extractPdfStreamsText(content, 1024).slice(0, 512),
      },
    };
  }
  const zipMembers = parseZipDirectory(content);
  if (zipMembers) {
    const xlsx = parseXlsxWorkbookSummary(content, zipMembers, maxSampleRows);
    if (xlsx) {
      return {
        relativePath, extension, bytes: content.byteLength, fileSha256: sha256,
        detectedKind: "xlsx_workbook", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", magicHex, xlsx,
      };
    }
    return {
      relativePath, extension, bytes: content.byteLength, fileSha256: sha256,
      detectedKind: "zip_archive", mimeType: "application/zip", magicHex,
      archive: {
        entryCount: zipMembers.length,
        entries: zipMembers.slice(0, 64).map((m) => ({ name: m.name, compressedBytes: m.compressedBytes, uncompressedBytes: m.uncompressedBytes })),
      },
    };
  }
  return { relativePath, extension, bytes: content.byteLength, fileSha256: sha256, detectedKind: "binary_blob", mimeType: "application/octet-stream", magicHex };
}
