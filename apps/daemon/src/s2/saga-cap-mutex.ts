import crypto from "node:crypto";
import type { CapToken, Right } from "../../../../packages/kernel/src/index.ts";
import type { ActiveS2RunAbort, ActiveS2RunAbortReason, RouteSafeDaemonDeps } from "../types.ts";

export const S2_CONFIRM_PROGRAM_HASH = crypto
  .createHash("sha256")
  .update("silan:s2:confirmation:v1")
  .digest("hex");

const spaceBatchQueues = new Map<string, Promise<void>>();

/** Serializes concurrent S2 batch co-edit, resume, and undo mutations within the same Space. */
export async function withSpaceBatchMutex<T>(spaceId: string, fn: () => Promise<T>): Promise<T> {
  const prev = spaceBatchQueues.get(spaceId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((res) => {
    release = res;
  });
  const chained = prev.catch(() => {}).then(() => current);
  spaceBatchQueues.set(spaceId, chained);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (spaceBatchQueues.get(spaceId) === chained) {
      spaceBatchQueues.delete(spaceId);
    }
  }
}

const AUTHORITY_REVOCATION_ABORT_REASONS = new Set([
  "AuthorityFlipped",
  "MandateFlipped",
  "DeliberationFlipped",
  "BotArchived",
  "SpaceBotMuted",
  "SpaceBotDetached",
  "TrustCellFrozen",
  "TrustCellRevoked",
  "GrantRevoked",
]);

export function abortS2RunsForTarget(
  aborts: Map<string, ActiveS2RunAbort> | undefined,
  target: {
    spaceId?: string;
    botId?: string | null;
    ownerActorId?: string;
    excludeAgentOwners?: boolean;
  },
  reason: string,
  opts?: { abortReason?: ActiveS2RunAbortReason },
): void {
  if (!aborts) return;
  if (
    target.spaceId === undefined &&
    target.botId === undefined &&
    target.ownerActorId === undefined
  ) {
    return;
  }
  const resolvedAbortReason: ActiveS2RunAbortReason | undefined =
    opts?.abortReason ?? (AUTHORITY_REVOCATION_ABORT_REASONS.has(reason) ? "authority_revoked" : undefined);
  for (const entry of aborts.values()) {
    const matchSpace = target.spaceId === undefined || entry.spaceId === target.spaceId;
    const matchBot = target.botId === undefined || entry.botId === target.botId;
    const matchOwner = target.ownerActorId === undefined || entry.ownerActorId === target.ownerActorId;
    const matchNotAgent = !target.excludeAgentOwners || !entry.ownerActorId?.startsWith("agent:");
    if (matchSpace && matchBot && matchOwner && matchNotAgent) {
      entry.steerQueue?.close();
      if (!entry.controller.signal.aborted) {
        if (resolvedAbortReason && entry.abortReason === undefined) {
          entry.abortReason = resolvedAbortReason;
        }
        entry.controller.abort(new Error(reason));
      }
    }
  }
}

export function mintSpaceS2Cap(params: {
  deps: RouteSafeDaemonDeps;
  spaceId: string | null;
  compartmentId: string;
  subject: string;
  allowedRights: readonly Right[];
  allowFileWrite?: boolean;
  ttlMs?: number;
  /** Optional strict wall-clock expiration ceiling (ms); never rounds up past this deadline. */
  maxExpiresAtMs?: number;
  /** Optional strict relative TTL ceiling (ms); allows lifetimes down to 1ms when passed. */
  strictMaxTtlMs?: number;
}): CapToken {
  const bootNow = params.deps.kernel.clock.bootNowMs();
  let ttl = Math.max(30_000, params.ttlMs ?? 10 * 60_000);
  let strictCeilingMs: number | null = null;
  if (params.maxExpiresAtMs !== undefined) {
    if (!Number.isFinite(params.maxExpiresAtMs)) {
      throw new Error("CapExpirationInvalid: maxExpiresAtMs must be a finite timestamp");
    }
    const wallNow = params.deps.kernel.clock.wallNowMs();
    strictCeilingMs = Math.floor(params.maxExpiresAtMs - wallNow);
  }
  if (params.strictMaxTtlMs !== undefined) {
    if (!Number.isFinite(params.strictMaxTtlMs)) {
      throw new Error("CapExpirationInvalid: strictMaxTtlMs must be a finite duration");
    }
    const maxTtl = Math.floor(params.strictMaxTtlMs);
    strictCeilingMs = strictCeilingMs === null ? maxTtl : Math.min(strictCeilingMs, maxTtl);
  }
  if (strictCeilingMs !== null) {
    if (strictCeilingMs <= 0) {
      throw new Error(
        `CapDeadlineExpired: strict cap expiration deadline already passed (remainingMs=${strictCeilingMs})`,
      );
    }
    const requestedTtl =
      params.ttlMs !== undefined && Number.isFinite(params.ttlMs)
        ? Math.max(1, Math.floor(params.ttlMs))
        : 10 * 60_000;
    ttl = Math.max(1, Math.min(requestedTtl, strictCeilingMs));
  }
  const expiresBootMs = bootNow + ttl;
  if (!Number.isSafeInteger(expiresBootMs) || expiresBootMs < bootNow) {
    throw new Error("CapExpirationInvalid: cap expiration overflows safe boot timestamp");
  }
  const rights = new Set<Right>(params.allowedRights);
  rights.add("ReadPlain");
  if (params.spaceId === null) rights.delete("Commit");
  const canWriteFiles = rights.has("Commit") && (params.allowFileWrite ?? true) && params.spaceId !== null;
  const target = params.spaceId ? `space:${params.spaceId}` : `compartment:${params.compartmentId}`;
  return {
    id: `cap_s2_${crypto.randomUUID().slice(0, 12)}`,
    issuer: "daemon-s2",
    subject: params.subject,
    compartment: params.compartmentId,
    allowedActions: [
      ...[...rights].map((right) => ({ right, target, purpose: "*", worldScope: "real" as const })),
      ...(canWriteFiles ? [{ right: "Commit" as const, target: "*", purpose: "file_write", worldScope: "real" as const }] : []),
    ],
    issuedEpoch: params.deps.kernel.getAuthorityEpoch(),
    execExpiresBootMs: expiresBootMs,
    kekExpiresBootMs: expiresBootMs,
    worldScope: "real",
    maxDisclosureBits: 0,
  };
}
