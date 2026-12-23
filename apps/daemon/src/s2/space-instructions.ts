import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Microkernel } from "../../../../packages/kernel/src/index.ts";
import { DAEMON_PORT_ID, SYSTEM_AUDIT_COMPARTMENT } from "../types.ts";
import {
  computePolicyHash,
  computePromptBundleHash,
  DEFAULT_S2_PROMPT_BUNDLE,
  DEFAULT_S2_SOFT_HARNESS_POLICY,
  resolveScopedS2Policy,
  type S2PromptWorkspaceSummary,
} from "../../../../packages/cognition/src/index.ts";
import type {
  S2PromptBundle,
  S2SoftHarnessPolicy,
  S2SoftHarnessPolicyOverride,
  Space,
} from "../../../../packages/contracts/src/index.ts";
import { PathGuard } from "../../../../packages/ports/src/fs/index.ts";
import {
  scrubSecretPatterns,
  type OutputRedactor,
  type PreSendSecretScanner,
} from "../../../../packages/secrets/src/index.ts";
import type { S2AssetRegistry } from "./asset-loader.ts";

const DEFAULT_SPACE_INSTRUCTION_FILES = ["SILAN.md", "INSTRUCTIONS.md", "AGENTS.md"] as const;
const MAX_SINGLE_SPACE_INSTRUCTION_BYTES = 16 * 1024;
const MAX_TOTAL_SPACE_INSTRUCTIONS_BYTES = 24 * 1024;

/**
 * Zero-TOCTOU, FIFO-safe asset reader (`O_RDONLY | O_NOFOLLOW | O_NONBLOCK`):
 * prevents named-pipe event-loop deadlocks, rejects symlinks atomically, checks regular file & `nlink === 1`,
 * and reads in bounded chunks verifying cumulative `totalBytes <= maxBytes`.
 */
export function readSafeAssetUtf8(filePath: string, maxBytes: number): { text: string; byteLength: number } {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  let fd: number;
  try {
    fd = fs.openSync(filePath, flags);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ELOOP") throw new Error(`AssetSymlinkDenied: ${path.basename(filePath)}`);
    throw err;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error(`AssetNotRegularFile: ${path.basename(filePath)}`);
    if (st.nlink > 1) throw new Error(`AssetHardlinkDenied: ${path.basename(filePath)}`);
    if (st.size > maxBytes) {
      throw new Error(`AssetSizeLimitExceeded: ${path.basename(filePath)} (${st.size} > ${maxBytes})`);
    }
    const chunks: Buffer[] = [];
    let total = 0;
    const scratch = Buffer.allocUnsafe(Math.min(65_536, Math.max(1024, maxBytes + 1)));
    while (true) {
      const read = fs.readSync(fd, scratch, 0, scratch.byteLength, null);
      if (read <= 0) break;
      total += read;
      if (total > maxBytes) {
        throw new Error(`AssetSizeLimitExceeded: ${path.basename(filePath)} grew past ${maxBytes}`);
      }
      chunks.push(Buffer.from(scratch.subarray(0, read)));
    }
    const buf = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total);
    return { text: buf.toString("utf8"), byteLength: total };
  } finally {
    fs.closeSync(fd);
  }
}

export function assertNoSymlinkPathWithinRoot(
  rootDir: string,
  relPath: string,
): { exists: boolean; fullPath: string } {
  const resolvedRoot = path.resolve(rootDir);
  const full = path.resolve(resolvedRoot, relPath);
  if (full !== resolvedRoot && !full.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`AssetPathEscapeDenied: ${relPath}`);
  }
  let rootStat: fs.Stats;
  try {
    rootStat = fs.lstatSync(resolvedRoot);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return { exists: false, fullPath: full };
    throw err;
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`AssetSymlinkDenied: ${path.basename(resolvedRoot)}`);
  }
  const relSegments = path.relative(resolvedRoot, full).split(path.sep).filter(Boolean);
  let cur = resolvedRoot;
  for (let i = 0; i < relSegments.length; i += 1) {
    cur = path.join(cur, relSegments[i]!);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cur);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") return { exists: false, fullPath: full };
      throw err;
    }
    if (st.isSymbolicLink()) {
      throw new Error(`AssetSymlinkDenied: ${relSegments[i]}`);
    }
    if (i < relSegments.length - 1 && !st.isDirectory()) {
      return { exists: false, fullPath: full };
    }
  }
  const realRoot = fs.realpathSync(resolvedRoot);
  const realFull = fs.realpathSync(full);
  if (realFull !== realRoot && !realFull.startsWith(`${realRoot}${path.sep}`)) {
    throw new Error(`AssetSymlinkDenied: ${path.basename(full)} escaped root`);
  }
  return { exists: true, fullPath: realFull };
}

export function readOptionalSafeAsset(
  baseDir: string,
  relPath: string,
  maxBytes: number,
): { found: true; text: string; byteLength: number } | { found: false } {
  const check = assertNoSymlinkPathWithinRoot(baseDir, relPath);
  if (!check.exists) return { found: false };
  try {
    const res = readSafeAssetUtf8(check.fullPath, maxBytes);
    return { found: true, ...res };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return { found: false };
    throw err;
  }
}

export interface RuntimeS2RunConfig {
  readonly promptBundle: S2PromptBundle;
  readonly promptBundleHash: string;
  readonly policy: S2SoftHarnessPolicy;
  readonly policyHash: string;
  readonly spaceInstructions?: string;
  readonly workspaceSummary?: S2PromptWorkspaceSummary;
}

/**
 * Concise mode-gated guidelines injected strictly when `authorizationMode === "explicit_default_b"`
 * AND `ownerGrantEligible === true` (never in `legacy_trust_cell`, Bot turns, shared spaces, or revoke continuations).
 */
export function buildExplicitDirectoryGrantGuidelines(): readonly string[] {
  return [
    "Default to one-off edits with files_patch_batch (omit proposeDirectoryGrant) unless the user explicitly asks for ongoing directory authority.",
    "Only when the user explicitly requests ongoing directory authority, pass proposeDirectoryGrant=true with an explicit requestedTerm (use { kind: 'finite', durationMs } whenever a finite duration is stated; use { kind: 'until_revoked' } only when ongoing authority is requested without a time limit). Use files_patch_batch for edit+entrust or request_confirmation for entrust-only, and never claim authority is granted before human card confirmation.",
    "When the user asks to check or revoke standing directory authority in chat, first call doc_catalog({ includeGrants: true }) to inspect live active grants, then call request_confirmation({ proposeDirectoryRevoke: true, entrustmentTargetPath? }) to show an in-chat confirmation card; ask a clarifying question if multiple grants are ambiguous.",
    "Never direct the user to a Settings page for directory entrustment or revocation, and never claim a grant has been revoked before the user confirms the in-chat card.",
  ];
}

/** Codepoint-safe UTF-8 byte-ceiling slicer (never splits multi-byte codepoints into U+FFFD). */
function sliceUtf8Safe(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let bytes = 0;
  let endIdx = 0;
  for (const ch of text) {
    const len = Buffer.byteLength(ch, "utf8");
    if (bytes + len > maxBytes) break;
    bytes += len;
    endIdx += ch.length;
  }
  return text.slice(0, endIdx);
}

function scrubSpaceText(text: string, redactor?: OutputRedactor, scanner?: PreSendSecretScanner): string {
  const afterRedactor = redactor && redactor.size() > 0 ? redactor.redactText(text) : text;
  const afterScanner = scanner ? scrubSecretPatterns(afterRedactor, scanner) : afterRedactor;
  return scrubSecretPatterns(afterScanner);
}

/** Loads Space custom instructions + mounted top-level instruction files once at run start, scrubbed & bounded. */
export function loadFrozenSpaceInstructions(params: {
  space: Space | null;
  dataDir: string;
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
}): { spaceInstructions?: string; workspaceSummary?: S2PromptWorkspaceSummary } {
  const { space, dataDir, redactor, scanner } = params;
  if (!space) return {};

  const capFlags: string[] = [];
  if (space.mountedFolders.length > 0) capFlags.push("mounted_files");
  if ((space.capabilities?.verificationRecipes?.length ?? 0) > 0) capFlags.push("verification_recipes");
  if (space.capabilities?.worktreeIsolation?.enabled) capFlags.push("worktree_isolation");
  // RT-W1-B3: Always scrub space.name before embedding in workspaceSummary!
  const safeSpaceName = scrubSpaceText(space.name, redactor, scanner);
  const workspaceSummary: S2PromptWorkspaceSummary = {
    spaceName: safeSpaceName,
    mountedFolderCount: space.mountedFolders.length,
    capabilitiesSummary: capFlags,
  };

  const parts: string[] = [];
  let usedBytes = 0;
  const appendPart = (label: string, rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    const scrubbed = scrubSpaceText(trimmed, redactor, scanner);
    const remaining = MAX_TOTAL_SPACE_INSTRUCTIONS_BYTES - usedBytes;
    if (remaining <= 64) return;
    const clipped = sliceUtf8Safe(scrubbed, remaining);
    usedBytes += Buffer.byteLength(clipped, "utf8");
    parts.push(`${label}\n${clipped}`);
  };

  if (space.description?.trim()) {
    appendPart("Space description:", space.description);
  }
  if (space.capabilities?.customInstructions?.trim()) {
    appendPart("Space instructions:", space.capabilities.customInstructions);
  }

  if (space.mountedFolders.length > 0) {
    const fileCandidates =
      space.capabilities?.instructionFiles && space.capabilities.instructionFiles.length > 0
        ? space.capabilities.instructionFiles
        : [...DEFAULT_SPACE_INSTRUCTION_FILES];
    for (const mountDir of space.mountedFolders) {
      try {
        const guard = new PathGuard({
          mountedFolders: [mountDir],
          secretsDir: path.join(dataDir, "secrets"),
          preimageDir: path.join(dataDir, "preimages"),
          kernelDir: dataDir,
        });
        for (const relName of fileCandidates) {
          try {
            const resolved = guard.resolveAndValidate(relName);
            if (!resolved.exists) continue;
            // RT-W1-B1: Use PathGuard.readRegularFileChecked (O_RDONLY | O_NOFOLLOW | O_NONBLOCK + identity check).
            const read = guard.readRegularFileChecked(resolved, MAX_SINGLE_SPACE_INSTRUCTION_BYTES);
            if (!read.existed) continue;
            const text = read.content.toString("utf8");
            if (text.trim().length > 0) {
              appendPart(`Space instruction file (${relName}):`, text);
              break;
            }
          } catch {
            // File absent, FIFO, symlink, hardlink, or guarded — skip cleanly
          }
        }
      } catch {
        // Invalid mount root — skip cleanly
      }
    }
  }

  return {
    workspaceSummary,
    ...(parts.length > 0 ? { spaceInstructions: parts.join("\n\n") } : {}),
  };
}

/** Captures the immutable Run-Scoped snapshot (`promptBundleHash` + `policyHash` + frozen Space instructions) once at run start. */
export function buildRuntimeS2RunConfig(params: {
  registry?: S2AssetRegistry;
  dataDir: string;
  space: Space | null;
  botId?: string | null;
  playbookId?: string | null;
  playbookStepOverride?: S2SoftHarnessPolicyOverride;
  requestOverride?: S2SoftHarnessPolicyOverride;
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
}): RuntimeS2RunConfig {
  const snap = params.registry?.getSnapshot();
  const basePolicy = snap?.policy ?? DEFAULT_S2_SOFT_HARNESS_POLICY;
  const promptBundle = snap?.prompts ?? DEFAULT_S2_PROMPT_BUNDLE;
  const promptBundleHash = snap?.promptBundleHash ?? computePromptBundleHash(promptBundle);
  const effectivePolicy = resolveScopedS2Policy(basePolicy, {
    spaceId: params.space?.id ?? null,
    spaceOverride: params.space?.capabilities?.harnessPolicyOverride,
    botId: params.botId ?? null,
    playbookId: params.playbookId ?? null,
    playbookStepOverride: params.playbookStepOverride,
    requestOverride: params.requestOverride,
  });
  const frozenSpace = loadFrozenSpaceInstructions({
    space: params.space,
    dataDir: params.dataDir,
    redactor: params.redactor,
    scanner: params.scanner,
  });
  return {
    promptBundle,
    promptBundleHash,
    policy: effectivePolicy,
    policyHash: computePolicyHash(effectivePolicy),
    ...(frozenSpace.spaceInstructions ? { spaceInstructions: frozenSpace.spaceInstructions } : {}),
    ...(frozenSpace.workspaceSummary ? { workspaceSummary: frozenSpace.workspaceSummary } : {}),
  };
}

/** Shared daemon shutdown helper aborting all active run maps (keeps `apps/daemon/src/index.ts <= 595 LOC`). */
export function abortAllActiveDaemonRuns(maps: {
  activeIsolatedRunAborts: Map<string, AbortController>;
  activeCollaborationAborts: Map<string, { controller: AbortController }>;
  activeS2RunAborts: Map<string, { controller: AbortController; steerQueue?: { close: () => void } }>;
  activeConnectorAborts: Map<string, { controller: AbortController }>;
}): void {
  for (const ctrl of maps.activeIsolatedRunAborts.values()) ctrl.abort(new Error("DaemonShuttingDown"));
  maps.activeIsolatedRunAborts.clear();
  for (const entry of maps.activeCollaborationAborts.values()) entry.controller.abort(new Error("DaemonShuttingDown"));
  maps.activeCollaborationAborts.clear();
  for (const entry of maps.activeS2RunAborts.values()) {
    entry.steerQueue?.close();
    entry.controller.abort(new Error("DaemonShuttingDown"));
  }
  maps.activeS2RunAborts.clear();
  for (const entry of maps.activeConnectorAborts.values()) entry.controller.abort(new Error("DaemonShuttingDown"));
  maps.activeConnectorAborts.clear();
}

/** Records S2 prompt/policy hot-reload switches & sanitized errors into Ring-0 `system:audit` (RT-W1-NB1). */
export function createS2AssetAuditLogger(kernel: Microkernel, nowMs: () => number) {
  return (ev: {
    ok: boolean;
    versionSeq: number;
    promptBundleHash: string;
    policyHash: string;
    error?: string | null;
  }): void => {
    kernel.appendRecord({
      id: `s2_assets_${ev.versionSeq}_${nowMs()}_${crypto.randomBytes(3).toString("hex")}`,
      compartment: SYSTEM_AUDIT_COMPARTMENT,
      worldScope: "real",
      modality: "Is",
      provenance: "stated",
      portId: DAEMON_PORT_ID,
      plaintext: JSON.stringify({ kind: ev.ok ? "s2.assets_reloaded" : "s2.assets_reload_failed", ...ev }),
      sensitive: false,
      indexInFts: false,
    });
  };
}
