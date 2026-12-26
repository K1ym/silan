import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { IdSchema, type Space } from "../../../../packages/contracts/src/index.ts";
import { attenuateCap, type CapToken } from "../../../../packages/kernel/src/index.ts";
import { assertWorkspaceNotSensitive, runSandboxedScriptAsync, SensitiveWorkspacePathError } from "../../../../packages/sandbox/src/index.ts";
import { getPatternOnlyLeakFirewall, type OutboundLeakFirewall } from "../../../../packages/secrets/src/index.ts";
import { isUnrestrictedHuman } from "../routes/helpers.ts";
import type { AuthSecurityDeps, DaemonAuthContext, RouteConnectorsDeps, RouteMemoryWikiDeps, RouteStorageCoreDeps } from "../types.ts";

const execFileAsync = promisify(execFile);
const SAFE_GIT_BRANCH_RX = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
const MAX_DIFF_INSPECT_BYTES = 16 * 1024 * 1024;
const MAX_CACHED_RECEIPTS = 512;
const CommandArgTokenSchema = z.string().min(1).max(512).refine((s) => !s.includes("\u0000"), "commandArgv token must not contain NUL bytes");

export const RemoteGateRunBodySchema = z.object({
  repoPath: z.string().trim().min(1).max(4096).optional(),
  sourceBranch: z.string().trim().min(1).max(128),
  targetBranch: z.string().trim().min(1).max(128).default("main"),
  gateId: IdSchema.optional(),
  nodeId: IdSchema.optional(),
  recipeId: IdSchema.optional(),
  commandArgv: z.array(CommandArgTokenSchema).min(1).max(32).optional(),
  executorKind: z.enum(["remote_node", "local_bwrap"]).optional(),
  allowLocalFallback: z.boolean().default(false),
  timeoutMs: z.number().int().min(500).max(300_000).default(30_000),
}).strict();
export type RemoteGateRunBody = z.infer<typeof RemoteGateRunBodySchema>;

export const RecipeMergeBodySchema = z.object({
  receiptId: IdSchema.optional(),
  repoPath: z.string().trim().min(1).max(4096).optional(),
  sourceBranch: z.string().trim().min(1).max(128).optional(),
  targetBranch: z.string().trim().min(1).max(128).optional(),
  headSha: z.string().trim().min(7).max(64).optional(),
  receipt: z.object({
    receiptId: IdSchema,
    spaceId: z.string().min(1).max(128).optional(),
    repoPath: z.string().min(1).max(4096).optional(),
    sourceBranch: z.string().min(1).max(128).optional(),
    targetBranch: z.string().min(1).max(128).optional(),
    headSha: z.string().min(7).max(64).optional(),
    commandDigest: z.string().min(1).max(128).optional(),
    passed: z.boolean().optional(),
    verifiedAtMs: z.number().optional(),
    executorKind: z.enum(["remote_node", "local_bwrap"]).optional(),
    nodeId: z.string().nullable().optional(),
    receiptDigestSha256: z.string().min(1).max(128).optional(),
  }).strict().optional(),
  maxReceiptAgeMs: z.number().int().min(1_000).max(86_400_000).default(30 * 60_000),
}).strict().refine((v) => Boolean(v.receiptId || v.receipt?.receiptId), {
  message: "Either receiptId or receipt.receiptId is required",
});
export type RecipeMergeBody = z.infer<typeof RecipeMergeBodySchema>;

export type RemoteGateExecutorKind = "remote_node" | "local_bwrap";

export interface RemoteGateReceipt {
  readonly receiptId: string;
  readonly spaceId: string;
  readonly repoPath: string;
  readonly sourceBranch: string;
  readonly targetBranch: string;
  readonly headSha: string;
  readonly targetHeadShaAtVerify: string;
  readonly commandDigest: string;
  readonly passed: boolean;
  readonly verifiedAtMs: number;
  readonly executorKind: RemoteGateExecutorKind;
  readonly nodeId: string | null;
  readonly leaseId?: string | null;
  readonly recipeId?: string | null;
  readonly gateId?: string | null;
  readonly authorityEpoch: number;
  readonly receiptDigestSha256: string;
  readonly summary?: string;
}

export interface RecipeFastForwardMergeOutcome {
  readonly ok: true;
  readonly merged: true;
  readonly mergeId: string;
  readonly spaceId: string;
  readonly repoPath: string;
  readonly sourceBranch: string;
  readonly targetBranch: string;
  readonly previousTargetSha: string;
  readonly headSha: string;
  readonly receiptId: string;
  readonly executorKind: RemoteGateExecutorKind;
  readonly nodeId: string | null;
  readonly mergedAtMs: number;
}

export type RemoteGateServiceError = {
  readonly ok: false;
  readonly status: 400 | 403 | 404 | 409 | 413 | 422 | 502 | 503 | 504;
  readonly error: string;
  readonly details?: Record<string, unknown>;
};
export type RemoteGateRunResult = { readonly ok: true; readonly receipt: RemoteGateReceipt; readonly delivery: string } | RemoteGateServiceError;
export type RecipeMergeResult = ({ readonly ok: true } & RecipeFastForwardMergeOutcome) | RemoteGateServiceError;

export type RemoteGateServiceDeps = Pick<RouteStorageCoreDeps, "dataDir" | "store"> &
  Partial<Pick<RouteStorageCoreDeps, "kernel" | "envelopeStore" | "nowMs">> &
  Pick<AuthSecurityDeps, "getRedactorForAuth" | "leakFirewall"> &
  Partial<Pick<AuthSecurityDeps, "getLeakFirewallForAuth" | "getLeakFirewallForSpace">> &
  Partial<Pick<RouteConnectorsDeps, "nodeHub">> &
  Pick<RouteMemoryWikiDeps, "memoryStore">;

const RECEIPT_CACHE = new WeakMap<object, Map<string, RemoteGateReceipt>>();
const sha256Hex = (text: string): string => crypto.createHash("sha256").update(text, "utf8").digest("hex");
const fail = (status: RemoteGateServiceError["status"], error: string, details?: Record<string, unknown>): RemoteGateServiceError =>
  details ? { ok: false, status, error, details } : { ok: false, status, error };

function getReceiptMap(store: object): Map<string, RemoteGateReceipt> {
  let map = RECEIPT_CACHE.get(store);
  if (!map) { map = new Map(); RECEIPT_CACHE.set(store, map); }
  return map;
}

export function computeRemoteGateReceiptDigest(r: Omit<RemoteGateReceipt, "receiptDigestSha256" | "summary">): string {
  return sha256Hex(JSON.stringify([
    r.receiptId, r.spaceId, r.repoPath, r.sourceBranch, r.targetBranch, r.headSha,
    r.targetHeadShaAtVerify, r.commandDigest, r.passed, r.verifiedAtMs, r.executorKind, r.nodeId ?? "", r.authorityEpoch,
  ]));
}

function saveReceipt(deps: RemoteGateServiceDeps, space: Space, receipt: RemoteGateReceipt): void {
  const map = getReceiptMap(deps.store);
  if (map.has(receipt.receiptId)) map.delete(receipt.receiptId);
  map.set(receipt.receiptId, receipt);
  while (map.size > MAX_CACHED_RECEIPTS) {
    const oldest = map.keys().next().value;
    if (!oldest) break;
    map.delete(oldest);
  }
  try {
    deps.envelopeStore?.saveCompartmentArtifact(space.compartmentId, "evidence", `gate_receipt_${receipt.receiptId}`, receipt, receipt.verifiedAtMs);
  } catch { /* best-effort encrypted evidence backup */ }
}

function loadReceipt(deps: RemoteGateServiceDeps, space: Space, receiptId: string): RemoteGateReceipt | null {
  const cached = getReceiptMap(deps.store).get(receiptId);
  if (cached && cached.spaceId === space.id) return cached;
  try {
    const fromDisk = deps.envelopeStore?.loadCompartmentArtifact<RemoteGateReceipt>(space.compartmentId, "evidence", `gate_receipt_${receiptId}`);
    if (fromDisk && fromDisk.spaceId === space.id) return fromDisk;
  } catch { /* ignore unreadable/missing artifact */ }
  return null;
}

function assertValidGitBranch(branch: string, label: string): { ok: true; value: string } | RemoteGateServiceError {
  const clean = branch.trim();
  if (!clean || !SAFE_GIT_BRANCH_RX.test(clean) || clean.startsWith("-") || clean.includes("..") || clean.includes("@{") || clean.includes("//") || clean.endsWith("/") || clean.endsWith(".lock")) {
    return fail(400, `InvalidGitBranch: unsafe ${label} '${branch}'`);
  }
  return { ok: true, value: clean };
}

const hasSpaceComputeOrCodeCap = (space: Space): boolean =>
  Boolean(space.isCodeSpace || space.capabilities?.worktreeIsolation?.enabled === true || (space.capabilities?.remoteComputeGates?.length ?? 0) > 0);

async function execGit(cwd: string, args: readonly string[], maxBuffer = MAX_DIFF_INSPECT_BYTES): Promise<{ stdout: string; stderr: string }> {
  const res = await execFileAsync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd, shell: false, timeout: 30_000, maxBuffer, encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
      HOME: os.tmpdir(),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
    },
  });
  return { stdout: String(res.stdout ?? ""), stderr: String(res.stderr ?? "") };
}

async function resolveBranchHeadSha(repoPath: string, branch: string): Promise<string | null> {
  try {
    const sha = (await execGit(repoPath, ["rev-parse", "--verify", `refs/heads/${branch}`])).stdout.trim();
    return /^[0-9a-f]{40}$/i.test(sha) ? sha : null;
  } catch { return null; }
}

async function resolveConfinedGitRepoPath(space: Space, requestedRepoPath: string | undefined, dataDir: string): Promise<{ ok: true; repoPath: string } | RemoteGateServiceError> {
  if (space.mountedFolders.length === 0) return fail(400, "NoMountedFolders: space has no authorized mounted folders");
  const rawInput = requestedRepoPath ?? space.mountedFolders[0]!;
  if (/[\u0000-\u001f\u007f]/.test(rawInput) || rawInput.split(/[\\/]+/).includes("..")) {
    return fail(403, "PathTraversalDenied: repoPath contains traversal or control characters");
  }
  const canonicalMounts: string[] = [];
  for (const m of space.mountedFolders) {
    try {
      const st = fs.lstatSync(m);
      if (!st.isSymbolicLink() && st.isDirectory()) canonicalMounts.push(fs.realpathSync(m));
    } catch { continue; }
  }
  if (canonicalMounts.length === 0) return fail(400, "NoValidMountedFolders: no valid non-symlink mounted folder found");

  const resolvedInput = path.isAbsolute(rawInput) ? path.resolve(rawInput) : path.resolve(canonicalMounts[0]!, rawInput);
  let targetStat: fs.Stats;
  try { targetStat = fs.lstatSync(resolvedInput); } catch { return fail(404, "RepoPathNotFound: target repository path does not exist"); }
  if (targetStat.isSymbolicLink() || !targetStat.isDirectory()) return fail(403, "SymlinkPathDenied: repoPath must be a real non-symlink directory");

  const canonicalRepo = fs.realpathSync(resolvedInput);
  const matchingMount = canonicalMounts.find((root) => canonicalRepo === root || canonicalRepo.startsWith(`${root}${path.sep}`));
  if (!matchingMount) return fail(403, "RepoPathOutsideMountWhitelist: repoPath escapes authorized mounted folders");

  const relFromMount = path.relative(matchingMount, resolvedInput);
  if (relFromMount.startsWith("..") || path.isAbsolute(relFromMount)) return fail(403, "SymlinkPathDenied: repoPath resolved outside authorized mount");
  if (relFromMount.length > 0) {
    let cursor = matchingMount;
    for (const seg of relFromMount.split(path.sep).filter(Boolean)) {
      cursor = path.join(cursor, seg);
      try { if (fs.lstatSync(cursor).isSymbolicLink()) return fail(403, "SymlinkPathDenied: intermediate symlink in repoPath is forbidden"); }
      catch { return fail(403, "SymlinkPathDenied: unable to verify path segment integrity"); }
    }
  }

  try { assertWorkspaceNotSensitive(canonicalRepo, dataDir); } catch (err) {
    if (err instanceof SensitiveWorkspacePathError) return fail(403, "SensitivePathDenied: repoPath overlaps protected/secrets directory");
    throw err;
  }
  try {
    const top = (await execGit(canonicalRepo, ["rev-parse", "--show-toplevel"])).stdout.trim();
    if (!top || fs.realpathSync(top) !== canonicalRepo) return fail(403, "InvalidGitRepoRoot: repoPath must be the exact git repository root");
  } catch { return fail(400, "NotAGitRepository: target repoPath is not a valid git repository"); }
  return { ok: true, repoPath: canonicalRepo };
}

function inspectTextsWithFirewalls(deps: RemoteGateServiceDeps, auth: DaemonAuthContext, spaceId: string, texts: readonly string[]): { clean: true } | { clean: false; findings: unknown[] } {
  const primary = deps.getLeakFirewallForAuth?.(auth) ?? (isUnrestrictedHuman(auth) ? deps.leakFirewall : getPatternOnlyLeakFirewall());
  const firewalls: OutboundLeakFirewall[] = [primary];
  const spaceFw = deps.getLeakFirewallForSpace?.(spaceId);
  if (spaceFw && spaceFw !== primary) firewalls.push(spaceFw);
  for (const text of texts) {
    if (!text) continue;
    for (const fw of firewalls) {
      const verdict = fw.inspect(text);
      if (verdict.action !== "allow") return { clean: false, findings: verdict.findings };
    }
  }
  return { clean: true };
}

/**
 * Executes a pluggable remote compute gate via `PrimaryNodeHub.dispatchTask` (or optional local `bwrap` fallback)
 * and persists a tamper-evident `RemoteGateReceipt` bound to exact `(spaceId, repoPath, branches, headSha, commandDigest)`.
 */
export async function runRemoteComputeGate(params: {
  deps: RemoteGateServiceDeps;
  auth: DaemonAuthContext;
  space: Space;
  body: RemoteGateRunBody;
}): Promise<RemoteGateRunResult> {
  const { deps, auth, space, body } = params;
  if (!hasSpaceComputeOrCodeCap(space)) return fail(403, "SpaceCapabilityRequired: enable worktreeIsolation or remoteComputeGates");
  const srcCheck = assertValidGitBranch(body.sourceBranch, "sourceBranch");
  if (!srcCheck.ok) return srcCheck;
  const tgtCheck = assertValidGitBranch(body.targetBranch, "targetBranch");
  if (!tgtCheck.ok) return tgtCheck;
  if (srcCheck.value === tgtCheck.value) return fail(400, "InvalidBranchPair: sourceBranch and targetBranch must differ");

  const repoCheck = await resolveConfinedGitRepoPath(space, body.repoPath, deps.dataDir);
  if (!repoCheck.ok) return repoCheck;
  const repoPath = repoCheck.repoPath;
  const sourceHeadSha = await resolveBranchHeadSha(repoPath, srcCheck.value);
  if (!sourceHeadSha) return fail(404, `BranchNotFound: '${srcCheck.value}'`);
  const targetHeadSha = await resolveBranchHeadSha(repoPath, tgtCheck.value);
  if (!targetHeadSha) return fail(404, `BranchNotFound: '${tgtCheck.value}'`);

  const recipes = space.capabilities?.verificationRecipes ?? [];
  const selectedRecipe = body.recipeId
    ? recipes.find((r) => r.id === body.recipeId)
    : !body.commandArgv ? recipes.find((r) => r.kind === "sandbox_command" && r.commandArgv?.length) : undefined;
  if (body.recipeId && !selectedRecipe) return fail(404, `RecipeNotFound: '${body.recipeId}'`);
  const commandArgv = body.commandArgv ?? selectedRecipe?.commandArgv ?? [];
  if (commandArgv.length === 0) return fail(400, "VerificationCommandRequired: provide commandArgv or sandbox_command recipeId");
  const commandDigest = sha256Hex(JSON.stringify({ recipeId: selectedRecipe?.id ?? null, commandArgv }));

  const nowMs = deps.nowMs?.() ?? Date.now();
  const epoch = deps.kernel?.getAuthorityEpoch() ?? 1;
  const configuredGates = space.capabilities?.remoteComputeGates ?? [];

  const finalizeReceipt = (res: { passed: boolean; executorKind: RemoteGateExecutorKind; nodeId: string | null; leaseId?: string | null; gateId?: string | null; delivery: string; summary?: string }): RemoteGateRunResult => {
    const base = {
      receiptId: `rcpt_${crypto.randomUUID().slice(0, 12)}`,
      spaceId: space.id, repoPath, sourceBranch: srcCheck.value, targetBranch: tgtCheck.value,
      headSha: sourceHeadSha, targetHeadShaAtVerify: targetHeadSha, commandDigest,
      passed: res.passed, verifiedAtMs: deps.nowMs?.() ?? Date.now(), executorKind: res.executorKind,
      nodeId: res.nodeId, leaseId: res.leaseId ?? null, recipeId: selectedRecipe?.id ?? null,
      gateId: res.gateId ?? null, authorityEpoch: epoch,
    };
    const receipt: RemoteGateReceipt = {
      ...base,
      receiptDigestSha256: computeRemoteGateReceiptDigest(base),
      ...(res.summary ? { summary: deps.getRedactorForAuth(auth).redactText(res.summary).slice(0, 500) } : {}),
    };
    saveReceipt(deps, space, receipt);
    return { ok: true, receipt, delivery: res.delivery };
  };

  const runLocalBwrap = async (gateId: string | null): Promise<RemoteGateRunResult> => {
    const sbx = await runSandboxedScriptAsync({ workspaceDir: repoPath, commandArgv, timeoutMs: body.timeoutMs, requireHardIsolation: true, silanDataDir: deps.dataDir });
    return finalizeReceipt({ passed: sbx.verdict === "accept", executorKind: "local_bwrap", nodeId: null, gateId, delivery: "local_bwrap", summary: sbx.rejectReason ?? (sbx.stdout.trim() || `exit=${sbx.exitCode ?? "null"}`) });
  };

  if (body.executorKind === "local_bwrap") return runLocalBwrap(body.gateId ?? null);

  const matchedGate = body.gateId
    ? configuredGates.find((g) => g.id === body.gateId)
    : body.nodeId ? configuredGates.find((g) => g.nodeId === body.nodeId) : configuredGates[0];
  if (body.gateId && !matchedGate) return fail(404, `RemoteComputeGateNotFound: '${body.gateId}'`);
  if (configuredGates.length > 0 && body.nodeId && !matchedGate) return fail(403, `RemoteComputeGateNotAuthorized: node '${body.nodeId}' is not in space remoteComputeGates`);

  const targetNodeId = body.nodeId ?? matchedGate?.nodeId;
  if (!targetNodeId || !deps.nodeHub || !deps.kernel) {
    return body.allowLocalFallback ? runLocalBwrap(matchedGate?.id ?? null) : fail(400, "RemoteComputeGateNotConfigured: no paired remote node configured for this space");
  }
  const node = deps.store.nodes.getNode(targetNodeId);
  if (!node) return fail(404, `NodeNotFound: '${targetNodeId}'`);
  if (node.status !== "active") {
    return body.allowLocalFallback ? runLocalBwrap(matchedGate?.id ?? null) : fail(409, `NodeNotActive: '${targetNodeId}' (${node.status})`);
  }
  if (!node.allowedSpaceIds.includes(space.id)) return fail(403, `NodeNotAuthorizedForSpace: '${targetNodeId}'`);

  const dispatchPayload: Record<string, unknown> = {
    gateId: matchedGate?.id ?? null, recipeId: selectedRecipe?.id ?? null, repoPath,
    sourceBranch: srcCheck.value, targetBranch: tgtCheck.value, headSha: sourceHeadSha,
    targetHeadShaAtVerify: targetHeadSha, commandArgv, commandDigest,
  };
  const fwCheck = inspectTextsWithFirewalls(deps, auth, space.id, [JSON.stringify(dispatchPayload)]);
  if (!fwCheck.clean) return fail(422, "SecretLeakBlocked: remote gate dispatch payload blocked by OutboundLeakFirewall", { findings: fwCheck.findings });

  const leaseTtlMs = Math.min(body.timeoutMs, node.capCeiling.maxRuntimeMs);
  const fencingToken = deps.kernel.nextFencingToken();
  const bootNow = deps.kernel.clock.bootNowMs();
  const action = { right: "Commit" as const, target: `space:${space.id}`, purpose: "node_task_lease", worldScope: "real" as const };
  const parentCap: CapToken = {
    id: `cap_rg_${crypto.randomUUID().slice(0, 10)}`, issuer: "daemon-port", subject: `space:${space.id}`,
    compartment: space.compartmentId, allowedActions: [action], issuedEpoch: epoch,
    execExpiresBootMs: bootNow + Math.max(30_000, leaseTtlMs), kekExpiresBootMs: bootNow + Math.max(30_000, leaseTtlMs),
    worldScope: "real", maxDisclosureBits: 16,
  };
  const attenuatedCap = attenuateCap(parentCap, {
    id: `cap_rgn_${crypto.randomUUID().slice(0, 10)}`, issuer: "daemon-port", subject: `node:${node.id}`,
    compartment: space.compartmentId, allowedActions: [action], issuedEpoch: epoch,
    execExpiresBootMs: bootNow + leaseTtlMs, kekExpiresBootMs: bootNow + leaseTtlMs, worldScope: "real", maxDisclosureBits: 16,
  });
  const leaseExpiresAtMs = nowMs + leaseTtlMs;
  const lease = deps.store.nodes.createLease({ nodeId: node.id, spaceId: space.id, compartmentId: space.compartmentId, fencingToken, authorityEpoch: epoch, attenuatedCap, leaseExpiresAtMs });

  const delivered = await deps.nodeHub.dispatchTask({
    node, lease,
    taskPayload: { leaseId: lease.leaseId, spaceId: space.id, taskKind: "remote_gate_verify", effectClass: "pure_read", payload: dispatchPayload, leaseExpiresAtMs, maxRuntimeMs: leaseTtlMs },
  });
  deps.store.emitEvent({ type: "node.lease_dispatched", spaceId: space.id, entityId: lease.leaseId, authorityEpoch: epoch, payload: { nodeId: node.id, fencingToken, delivery: delivered.delivery, taskKind: "remote_gate_verify" } });

  if (delivered.delivery === "queued_offline" && body.allowLocalFallback) {
    deps.store.nodes.updateLeaseProgress(lease.leaseId, { status: "fenced_revoked" });
    deps.store.emitEvent({ type: "node.lease_revoked", spaceId: space.id, entityId: lease.leaseId, authorityEpoch: epoch, payload: { nodeId: node.id, fencingToken, reason: "FallbackLocalBwrap" } });
    return runLocalBwrap(matchedGate?.id ?? null);
  }

  const deadline = Date.now() + body.timeoutMs;
  while (Date.now() < deadline) {
    const latest = deps.store.nodes.getLease(lease.leaseId);
    if (!latest) return fail(409, "GateLeaseMissing");
    if (latest.status === "completed" || latest.status === "failed") {
      const artifact = deps.envelopeStore?.loadCompartmentArtifact<{ ok?: boolean; output?: Record<string, unknown> | null; error?: string | null }>(space.compartmentId, "nodes", latest.leaseId);
      const out = artifact?.output ?? null;
      const passed =
        latest.status === "completed" && artifact?.ok !== false && out?.passed !== false &&
        (out?.exitCode === undefined || out.exitCode === 0) &&
        (!out?.headSha || out.headSha === sourceHeadSha) &&
        (!out?.commandDigest || out.commandDigest === commandDigest);
      return finalizeReceipt({
        passed, executorKind: "remote_node", nodeId: node.id, leaseId: latest.leaseId, gateId: matchedGate?.id ?? null,
        delivery: delivered.delivery, summary: artifact?.error ?? (typeof out?.summary === "string" ? out.summary : passed ? "remote_gate_passed" : "remote_gate_failed"),
      });
    }
    if (latest.status === "fenced_revoked" || latest.status === "expired") return fail(409, `GateLeaseTerminated: ${latest.status}`);
    await new Promise((r) => setTimeout(r, 25));
  }

  deps.store.nodes.updateLeaseProgress(lease.leaseId, { status: "expired" });
  return fail(504, "RemoteGateTimeout: remote node did not complete verification in time");
}

/**
 * Sovereign anti-leak one-click `--ff-only` merge (`F-06.04`):
 * enforces unrestricted human authority, mounted-folder whitelist, tamper-proof `RemoteGateReceipt` + zero-TOCTOU
 * `headSha` match, mandatory real `OutboundLeakFirewall` inspection of diff + commit metadata (422 fail-closed),
 * and safe `execFile("git", ["merge", "--ff-only", ...])` with audit persistence.
 */
export async function executeRecipeFastForwardMerge(params: {
  deps: RemoteGateServiceDeps;
  auth: DaemonAuthContext;
  space: Space;
  body: RecipeMergeBody;
}): Promise<RecipeMergeResult> {
  const { deps, auth, space, body } = params;
  if (!isUnrestrictedHuman(auth)) return fail(403, "SovereignGateDenied: fast-forward merge requires unrestricted human authority");
  if (!hasSpaceComputeOrCodeCap(space)) return fail(403, "SpaceCapabilityRequired: enable worktreeIsolation or remoteComputeGates");

  const receiptId = body.receiptId ?? body.receipt!.receiptId;
  if (body.receiptId && body.receipt && body.receipt.receiptId !== body.receiptId) return fail(409, "GateReceiptTampered: receiptId mismatch");
  const stored = loadReceipt(deps, space, receiptId);
  if (!stored) return fail(404, `GateReceiptNotFound: '${receiptId}'`);
  if (stored.receiptDigestSha256 !== computeRemoteGateReceiptDigest(stored)) return fail(409, "GateReceiptTampered: stored receipt digest invalid");
  if (!stored.passed) return fail(409, "GateReceiptNotPassed: verification gate did not pass");

  const currentEpoch = deps.kernel?.getAuthorityEpoch() ?? 1;
  if (deps.kernel && stored.authorityEpoch !== currentEpoch) return fail(409, "StaleAuthorityEpoch: authority epoch advanced after gate verification");
  if ((deps.nowMs?.() ?? Date.now()) - stored.verifiedAtMs > body.maxReceiptAgeMs) return fail(409, "GateReceiptExpired: re-run verification gate before merge");

  const providedHeadSha = body.headSha ?? body.receipt?.headSha;
  if (providedHeadSha !== undefined && providedHeadSha !== stored.headSha) return fail(409, "GateHeadShaMismatch: provided headSha does not match verified gate receipt");
  if (body.receipt) {
    const r = body.receipt;
    const mismatch =
      (r.spaceId !== undefined && r.spaceId !== stored.spaceId) || (r.repoPath !== undefined && r.repoPath !== stored.repoPath) ||
      (r.sourceBranch !== undefined && r.sourceBranch !== stored.sourceBranch) || (r.targetBranch !== undefined && r.targetBranch !== stored.targetBranch) ||
      (r.commandDigest !== undefined && r.commandDigest !== stored.commandDigest) || (r.passed !== undefined && r.passed !== stored.passed) ||
      (r.executorKind !== undefined && r.executorKind !== stored.executorKind) || (r.nodeId !== undefined && r.nodeId !== stored.nodeId) ||
      (r.receiptDigestSha256 !== undefined && r.receiptDigestSha256 !== stored.receiptDigestSha256);
    if (mismatch) return fail(409, "GateReceiptTampered: submitted receipt diverges from verified record");
  }

  const srcCheck = assertValidGitBranch(body.sourceBranch ?? stored.sourceBranch, "sourceBranch");
  if (!srcCheck.ok) return srcCheck;
  const tgtCheck = assertValidGitBranch(body.targetBranch ?? stored.targetBranch, "targetBranch");
  if (!tgtCheck.ok) return tgtCheck;
  if (srcCheck.value !== stored.sourceBranch || tgtCheck.value !== stored.targetBranch) return fail(409, "GateReceiptBindingMismatch: branch pair does not match gate receipt");

  const repoCheck = await resolveConfinedGitRepoPath(space, body.repoPath ?? stored.repoPath, deps.dataDir);
  if (!repoCheck.ok) return repoCheck;
  const repoPath = repoCheck.repoPath;
  if (repoPath !== stored.repoPath) return fail(409, "GateReceiptBindingMismatch: repoPath does not match gate receipt");

  if ((await execGit(repoPath, ["status", "--porcelain"])).stdout.trim().length > 0) return fail(409, "DirtyWorkingTree: commit or stash local working tree changes before merge");
  const liveSourceSha = await resolveBranchHeadSha(repoPath, srcCheck.value);
  const liveTargetSha = await resolveBranchHeadSha(repoPath, tgtCheck.value);
  if (!liveSourceSha || liveSourceSha !== stored.headSha) return fail(409, "GateHeadShaMismatch: source branch HEAD drifted after gate verification");
  if (!liveTargetSha || liveTargetSha !== stored.targetHeadShaAtVerify) return fail(409, "TargetBranchHeadDrifted: target branch HEAD moved after gate verification");
  try { await execGit(repoPath, ["merge-base", "--is-ancestor", liveTargetSha, liveSourceSha]); }
  catch { return fail(409, "FastForwardNotPossible: target branch is not an ancestor of source branch"); }

  let diffText = "";
  let commitMeta = "";
  try {
    diffText = (await execGit(repoPath, ["diff", "--no-ext-diff", "--binary", `${liveTargetSha}..${liveSourceSha}`])).stdout;
    commitMeta = (await execGit(repoPath, ["log", "--format=%H%n%an%n%ae%n%cn%n%ce%n%s%n%b", `${liveTargetSha}..${liveSourceSha}`])).stdout;
  } catch { return fail(413, "DiffTooLargeForInspection: refusing uninspected merge diff"); }

  const leakCheck = inspectTextsWithFirewalls(deps, auth, space.id, [diffText, commitMeta]);
  if (!leakCheck.clean) {
    try {
      deps.store.emitEvent({
        type: "secret.scan_blocked", spaceId: space.id, entityId: stored.receiptId, authorityEpoch: currentEpoch,
        payload: { source: "recipe_ff_merge", sourceBranch: srcCheck.value, targetBranch: tgtCheck.value, headSha: liveSourceSha, findingCount: leakCheck.findings.length },
      });
    } catch { /* best-effort audit */ }
    return fail(422, "SecretLeakBlocked: pending fast-forward merge diff blocked by OutboundLeakFirewall", { findings: leakCheck.findings });
  }

  const currentBranch = await execGit(repoPath, ["symbolic-ref", "--short", "HEAD"]).then((r) => r.stdout.trim()).catch(() => "");
  if (currentBranch !== tgtCheck.value) await execGit(repoPath, ["checkout", tgtCheck.value]);
  await execGit(repoPath, ["merge", "--ff-only", liveSourceSha]);
  const mergedHeadSha = (await execGit(repoPath, ["rev-parse", "HEAD"])).stdout.trim();
  if (mergedHeadSha !== stored.headSha) return fail(409, "PostMergeHeadMismatch: target HEAD does not match verified gate receipt");

  const mergeId = `mrg_${crypto.randomUUID().slice(0, 12)}`;
  const mergedAtMs = deps.nowMs?.() ?? Date.now();
  const auditRecord = {
    mergeId, receiptId: stored.receiptId, spaceId: space.id, repoPath,
    sourceBranch: srcCheck.value, targetBranch: tgtCheck.value, previousTargetSha: liveTargetSha,
    headSha: mergedHeadSha, commandDigest: stored.commandDigest, executorKind: stored.executorKind, nodeId: stored.nodeId, mergedAtMs,
  };
  try { deps.envelopeStore?.saveCompartmentArtifact(space.compartmentId, "evidence", `merge_${mergeId}`, auditRecord, mergedAtMs); } catch { /* best-effort */ }
  deps.store.emitEvent({ type: "effect.dispatched", spaceId: space.id, entityId: mergeId, authorityEpoch: currentEpoch, payload: { kind: "recipe_ff_merge", ...auditRecord } });

  return {
    ok: true, merged: true, mergeId, spaceId: space.id, repoPath,
    sourceBranch: srcCheck.value, targetBranch: tgtCheck.value, previousTargetSha: liveTargetSha,
    headSha: mergedHeadSha, receiptId: stored.receiptId, executorKind: stored.executorKind, nodeId: stored.nodeId, mergedAtMs,
  };
}
