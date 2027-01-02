import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Microkernel } from "../../../../packages/kernel/src/index.ts";
import { DAEMON_PORT_ID, SYSTEM_AUDIT_COMPARTMENT } from "../types.ts";
import {
  computePolicyHash,
  computePromptBundleHash,
  DEFAULT_S2_PROMPT_BUNDLE,
  DEFAULT_S2_PROMPT_FRAGMENTS,
  DEFAULT_S2_SOFT_HARNESS_POLICY,
  renderSafePromptTemplate,
  resolveScopedS2Policy,
  type SeamsEvolutionStore,
  type S2PromptFragments,
  type S2PromptWorkspaceSummary,
} from "../../../../packages/cognition/src/index.ts";
import {
  PERSONAL_CHAT_SPACE_ALIAS,
  PERSONAL_INBOX_COMPARTMENT_ID,
  PERSONAL_INBOX_SPACE_ID,
  PERSONAL_INBOX_SPACE_NAME,
  PERSONAL_INBOX_SYSTEM_TAG,
  type S2PromptBundle,
  type S2SoftHarnessPolicy,
  type S2SoftHarnessPolicyOverride,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import { isCompartmentShreddedAnywhere, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import type { DaemonAuthContext, RouteMemoryWikiDeps, RouteStorageCoreDeps } from "../types.ts";
import { PathGuard } from "../../../../packages/ports/src/fs/index.ts";
import { assertStaticPrefixCacheSafe } from "../../../../packages/ports/src/model/index.ts";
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
  readonly appliedSeamsTargetIds?: readonly string[];
  readonly appliedSeamsRevisions?: ReadonlyArray<{ readonly targetId: string; readonly revision: number }>;
  readonly excludedDegradedSeamsTargetIds?: readonly string[];
  readonly turnProfile?: string | null;
  readonly contextSpaceId?: string | null;
}

for (const guideline of DEFAULT_S2_PROMPT_FRAGMENTS.explicitDirectoryGrantGuidelines) {
  assertStaticPrefixCacheSafe(guideline);
}

/**
 * Concise mode-gated guidelines injected strictly when `authorizationMode === "explicit_default_b"`
 * AND `ownerGrantEligible === true` (never in `legacy_trust_cell`, Bot turns, shared spaces, or revoke continuations).
 */
export function buildExplicitDirectoryGrantGuidelines(
  promptFragments: S2PromptFragments = DEFAULT_S2_PROMPT_FRAGMENTS,
): readonly string[] {
  for (const guideline of promptFragments.explicitDirectoryGrantGuidelines) {
    assertStaticPrefixCacheSafe(guideline);
  }
  return Object.freeze([...promptFragments.explicitDirectoryGrantGuidelines]);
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

export function scrubSeamsText(text: string, redactor?: OutputRedactor, scanner?: PreSendSecretScanner): string {
  const afterRedactor = redactor && redactor.size() > 0 ? redactor.redactText(text) : text;
  const afterScanner = scanner ? scrubSecretPatterns(afterRedactor, scanner) : afterRedactor;
  return scrubSecretPatterns(afterScanner);
}

const scrubSpaceText = scrubSeamsText;

/** Scrubs all SEAMS-overlaid `toolPrompts[*].guidelines` and `templates[*]` against Vault redactor & secret scanner. */
export function scrubSeamsPromptBundle(
  promptBundle: S2PromptBundle,
  appliedTargetIds: readonly string[],
  redactor?: OutputRedactor,
  scanner?: PreSendSecretScanner,
): S2PromptBundle {
  if (appliedTargetIds.length === 0) return promptBundle;
  let mutated = false;
  const nextToolPrompts = { ...promptBundle.toolPrompts };
  const nextTemplates = { ...promptBundle.templates };

  for (const tid of appliedTargetIds) {
    if (tid.startsWith("tool_guideline:")) {
      const toolName = tid.slice("tool_guideline:".length);
      const cur = nextToolPrompts[toolName];
      if (!cur) continue;
      const scrubbedGuidelines = cur.guidelines.map((g) => scrubSeamsText(g, redactor, scanner));
      if (scrubbedGuidelines.some((g, i) => g !== cur.guidelines[i])) {
        nextToolPrompts[toolName] = { ...cur, guidelines: scrubbedGuidelines };
        mutated = true;
      }
    } else if (tid.startsWith("prompt_template:")) {
      const slot = tid.slice("prompt_template:".length) as keyof typeof nextTemplates;
      const cur = nextTemplates[slot];
      if (typeof cur === "string") {
        const scrubbed = scrubSeamsText(cur, redactor, scanner);
        if (scrubbed !== cur) {
          nextTemplates[slot] = scrubbed;
          mutated = true;
        }
      }
    }
  }
  return mutated ? { ...promptBundle, toolPrompts: nextToolPrompts, templates: nextTemplates } : promptBundle;
}

/** Loads Space custom instructions + mounted top-level instruction files once at run start, scrubbed & bounded. */
export function loadFrozenSpaceInstructions(params: {
  space: Space | null;
  dataDir: string;
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
  promptFragments?: S2PromptFragments;
}): { spaceInstructions?: string; workspaceSummary?: S2PromptWorkspaceSummary } {
  const { space, dataDir, redactor, scanner } = params;
  if (!space) return {};
  const labelFragments = (params.promptFragments ?? DEFAULT_S2_PROMPT_FRAGMENTS).spaceInstructions;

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
    appendPart(labelFragments.descriptionLabel, space.description);
  }
  if (space.capabilities?.customInstructions?.trim()) {
    appendPart(labelFragments.customInstructionsLabel, space.capabilities.customInstructions);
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
              appendPart(renderSafePromptTemplate(labelFragments.instructionFileLabel, { fileName: relName }), text);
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
  contextSpace?: Space | null;
  botId?: string | null;
  playbookId?: string | null;
  playbookStepOverride?: S2SoftHarnessPolicyOverride;
  requestOverride?: S2SoftHarnessPolicyOverride;
  seamsStore?: SeamsEvolutionStore;
  turnProfile?: string | null;
  turnTargetRef?: string | null;
  provider?: string | null;
  modelId?: string | null;
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
}): RuntimeS2RunConfig {
  const snap = params.registry?.getSnapshot();
  const basePolicy = snap?.policy ?? DEFAULT_S2_SOFT_HARNESS_POLICY;
  const basePromptBundle = snap?.prompts ?? DEFAULT_S2_PROMPT_BUNDLE;
  const baseEffectivePolicy = resolveScopedS2Policy(basePolicy, {
    spaceId: params.space?.id ?? null,
    spaceOverride: params.space?.capabilities?.harnessPolicyOverride,
    botId: params.botId ?? null,
    playbookId: params.playbookId ?? null,
    playbookStepOverride: params.playbookStepOverride,
    requestOverride: params.requestOverride,
  });
  const seamsOverlay =
    params.seamsStore && params.space
      ? params.seamsStore.resolveApplicableOverlayForTurn({
          spaceId: params.space.id,
          basePromptBundle,
          basePolicy: baseEffectivePolicy,
          profile: params.turnProfile,
          targetRef: params.turnTargetRef,
          provider: params.provider,
          modelId: params.modelId,
        })
      : null;
  const rawPromptBundle = seamsOverlay ? seamsOverlay.promptBundle : basePromptBundle;
  const promptBundle =
    seamsOverlay && seamsOverlay.appliedTargetIds.length > 0
      ? scrubSeamsPromptBundle(rawPromptBundle, seamsOverlay.appliedTargetIds, params.redactor, params.scanner)
      : rawPromptBundle;
  const effectivePolicy = seamsOverlay ? seamsOverlay.policy : baseEffectivePolicy;
  const promptBundleHash =
    seamsOverlay && seamsOverlay.appliedTargetIds.length > 0
      ? computePromptBundleHash(promptBundle)
      : (snap?.promptBundleHash ?? computePromptBundleHash(promptBundle));
  const frozenSpace = loadFrozenSpaceInstructions({
    space: params.contextSpace ?? params.space,
    dataDir: params.dataDir,
    redactor: params.redactor,
    scanner: params.scanner,
  });
  const scrubbedClauses = seamsOverlay?.playbookClausesBlock
    ? scrubSpaceText(seamsOverlay.playbookClausesBlock, params.redactor, params.scanner)
    : undefined;
  const spaceInstructions = [frozenSpace.spaceInstructions, scrubbedClauses].filter(Boolean).join("\n\n") || undefined;
  return {
    promptBundle,
    promptBundleHash,
    policy: effectivePolicy,
    policyHash: computePolicyHash(effectivePolicy),
    ...(spaceInstructions ? { spaceInstructions } : {}),
    ...(frozenSpace.workspaceSummary ? { workspaceSummary: frozenSpace.workspaceSummary } : {}),
    ...(seamsOverlay
      ? {
          appliedSeamsTargetIds: seamsOverlay.appliedTargetIds,
          appliedSeamsRevisions: seamsOverlay.appliedRevisions,
          excludedDegradedSeamsTargetIds: seamsOverlay.excludedDegradedTargetIds,
        }
      : {}),
    ...(params.turnProfile ? { turnProfile: params.turnProfile } : {}),
    ...(params.contextSpace ? { contextSpaceId: params.contextSpace.id } : {}),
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

export function isPersonalChatSpaceAlias(rawSpaceId: string | null | undefined): boolean {
  if (rawSpaceId === undefined || rawSpaceId === null) return true;
  const trimmed = rawSpaceId.trim();
  return trimmed === "" || trimmed === PERSONAL_CHAT_SPACE_ALIAS || trimmed === PERSONAL_INBOX_SPACE_ID;
}

export type ResolvePersonalInboxResult =
  | { readonly ok: true; readonly space: Space }
  | { readonly ok: false; readonly status: 403 | 410; readonly error: string };

/**
 * Lazily auto-provisions the hidden system personal inbox Space (`spc_personal_inbox`, name `"思岚对话"`)
 * for global Space-less Silan conversations without polluting default `GET /api/spaces` folder listings.
 */
export function resolveOrProvisionPersonalInboxSpace(
  deps: Pick<RouteStorageCoreDeps, "kernel" | "store"> &
    Pick<RouteMemoryWikiDeps, "memoryStore"> & {
      kekManager?: { ensureCompartmentKek(kernel: Microkernel, compartmentId: string): unknown };
    },
  auth: DaemonAuthContext,
): ResolvePersonalInboxResult {
  if (!auth.ok || !auth.isHuman) {
    return {
      ok: false,
      status: 403,
      error: "SovereignGateDenied: personal global Silan chat requires human authority",
    };
  }
  if (
    auth.spaceId !== undefined &&
    auth.spaceId !== PERSONAL_INBOX_SPACE_ID &&
    auth.spaceId !== PERSONAL_CHAT_SPACE_ALIAS
  ) {
    return {
      ok: false,
      status: 403,
      error: "CrossSpaceAccessDenied: session bound to a different space",
    };
  }

  const existing = deps.store.getSpace(PERSONAL_INBOX_SPACE_ID);
  if (existing) {
    if (isSpaceCompartmentShredded(deps, existing)) {
      return {
        ok: false,
        status: 410,
        error: `CompartmentShredded: compartment '${existing.compartmentId}' was crypto-shredded`,
      };
    }
    deps.kekManager?.ensureCompartmentKek(deps.kernel, existing.compartmentId);
    return { ok: true, space: existing };
  }

  if (isCompartmentShreddedAnywhere(deps, PERSONAL_INBOX_COMPARTMENT_ID)) {
    return {
      ok: false,
      status: 410,
      error: `CompartmentShredded: compartment '${PERSONAL_INBOX_COMPARTMENT_ID}' was crypto-shredded`,
    };
  }

  const created = deps.store.createSpace(
    {
      id: PERSONAL_INBOX_SPACE_ID,
      name: PERSONAL_INBOX_SPACE_NAME,
      description: "思岚全局个人对话收件箱",
      status: "active",
      compartmentId: PERSONAL_INBOX_COMPARTMENT_ID,
      mountedFolders: [],
      tags: [PERSONAL_INBOX_SYSTEM_TAG],
    },
    deps.kernel.getAuthorityEpoch(),
  );
  deps.kekManager?.ensureCompartmentKek(deps.kernel, created.compartmentId);
  return { ok: true, space: created };
}
