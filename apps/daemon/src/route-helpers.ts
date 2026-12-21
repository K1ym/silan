import { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import type { HoldShredState } from "../../../packages/kernel/src/index.ts";
import { IncompletePurgeError } from "../../../packages/memory/src/index.ts";
import type { DaemonStore } from "./store.ts";
import { isIsolatedCompartmentId, isReservedCompartmentId, type DaemonAuthContext } from "./types.ts";

export { executeCompartmentShred, type ExecuteCompartmentShredParams } from "./compartment-shred.ts";
export { isIsolatedCompartmentId, isReservedCompartmentId };

export interface CognitionPurgeCounters {
  synthesisRows: number;
  tensionCards: number;
  notes: number;
  noteBlocks: number;
  ledgerCommitments: number;
  marginNotes: number;
  deliberationDocs: number;
  preferenceSampleSets: number;
  planRuns: number;
  planSteps: number;
  capabilityCells: number;
  playbookEntityIds?: string[];
}

export function isBusyPurgeError(err: unknown): boolean {
  if (err instanceof IncompletePurgeError) return true;
  if (err instanceof Error) {
    return err.name === "IncompletePurgeError" || /database is locked|SQLITE_BUSY/i.test(err.message);
  }
  return false;
}

export async function parseJsonBody<T>(
  req: Request,
  schema: z.ZodType<T>,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return { ok: false, error: "InvalidJsonBody" };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` };
  }
  return { ok: true, data: parsed.data };
}

export async function readRawJsonBody(
  req: Request,
): Promise<{ ok: true; raw: unknown } | { ok: false; error: string }> {
  try {
    return { ok: true, raw: await req.json() };
  } catch {
    return { ok: false, error: "InvalidJsonBody" };
  }
}

export function isUnrestrictedHuman(auth: DaemonAuthContext): boolean {
  return auth.isHuman === true && auth.spaceId === undefined;
}

export function deriveActorId(auth: DaemonAuthContext): string {
  const role = auth.isHuman ? "human" : "agent";
  const principal = (auth.principal ?? "unknown").trim() || "unknown";
  return `${role}:${principal}`;
}

type PrivilegedSpaceCapShape = {
  capabilities?: {
    worktreeIsolation?: { allowNativeCliWorktreeWrite?: boolean; requireOutboundLeakFirewall?: boolean };
    allowedFallbackProviders?: string[];
    customInstructions?: string;
    instructionFiles?: string[];
    harnessPolicyOverride?: unknown;
  } | null;
};

/**
 * Enforces unrestricted human authority for privileged Space capability mutations (`Wave E2` + `Wave S2-W1`):
 * 1. Any creation or `false -> true` transition of `allowNativeCliWorktreeWrite` or disabling `requireOutboundLeakFirewall`.
 * 2. Any creation or change to `allowedFallbackProviders`.
 * 3. Any creation or change to `harnessPolicyOverride`, `instructionFiles`, or `customInstructions` (`RT-W1-B6`).
 */
export function assertSpacePrivilegedCapabilitiesAuth(
  auth: DaemonAuthContext,
  existing: PrivilegedSpaceCapShape | null,
  input: PrivilegedSpaceCapShape,
): { ok: true } | { ok: false; error: string } {
  const prevWorktreeWrite = Boolean(existing?.capabilities?.worktreeIsolation?.allowNativeCliWorktreeWrite);
  const nextWorktreeWrite =
    input.capabilities === undefined
      ? prevWorktreeWrite
      : Boolean(input.capabilities?.worktreeIsolation?.allowNativeCliWorktreeWrite);
  if (nextWorktreeWrite && !prevWorktreeWrite && !isUnrestrictedHuman(auth)) {
    return {
      ok: false,
      error: "SovereignGateDenied: enabling allowNativeCliWorktreeWrite requires unrestricted human consent",
    };
  }
  const prevFwDisabled = existing?.capabilities?.worktreeIsolation?.requireOutboundLeakFirewall === false;
  const nextFwDisabled =
    input.capabilities === undefined
      ? prevFwDisabled
      : input.capabilities?.worktreeIsolation?.requireOutboundLeakFirewall === false;
  if (nextFwDisabled && !prevFwDisabled && !isUnrestrictedHuman(auth)) {
    return {
      ok: false,
      error: "SovereignGateDenied: modifying requireOutboundLeakFirewall requires unrestricted human authority",
    };
  }
  const prevProviders = JSON.stringify(existing?.capabilities?.allowedFallbackProviders ?? []);
  const nextProviders =
    input.capabilities === undefined
      ? prevProviders
      : JSON.stringify(input.capabilities?.allowedFallbackProviders ?? []);
  if (nextProviders !== prevProviders && !isUnrestrictedHuman(auth)) {
    return {
      ok: false,
      error: "SovereignGateDenied: updating allowedFallbackProviders requires unrestricted human authority",
    };
  }
  for (const field of ["harnessPolicyOverride", "instructionFiles", "customInstructions"] as const) {
    const prevVal = JSON.stringify(existing?.capabilities?.[field] ?? null);
    const nextVal =
      input.capabilities === undefined ? prevVal : JSON.stringify(input.capabilities?.[field] ?? null);
    if (nextVal !== prevVal && !isUnrestrictedHuman(auth)) {
      return {
        ok: false,
        error: `SovereignGateDenied: modifying capabilities.${field} requires unrestricted human authority`,
      };
    }
  }
  return { ok: true };
}

const FORBIDDEN_AUTH_BODY_FIELDS = new Set(["humanStated", "userStated", "explicitHumanOverride"]);

/**
 * Recursively detects any client attempt to smuggle server-derived authority booleans
 * (`humanStated`, `userStated`, `explicitHumanOverride`) in request JSON payloads.
 */
export function containsForbiddenClientAuthField(value: unknown, depth = 0): string | null {
  if (depth > 8 || value === null || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = containsForbiddenClientAuthField(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_AUTH_BODY_FIELDS.has(k)) return k;
    const hit = containsForbiddenClientAuthField(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}

export function resolveAuthorizedSpaceId(
  auth: DaemonAuthContext,
  requestedSpaceId: string | null | undefined,
): { ok: true; spaceId: string | null } | { ok: false; status: 403; error: string } {
  if (!auth.isHuman) {
    if (auth.spaceId === undefined) {
      return { ok: false, status: 403, error: "SovereignGateDenied: non-human principal lacks bound spaceId" };
    }
    if (requestedSpaceId !== undefined && requestedSpaceId !== auth.spaceId) {
      return { ok: false, status: 403, error: "CrossSpaceAccessDenied: principal cannot access another space" };
    }
    return { ok: true, spaceId: auth.spaceId };
  }

  if (auth.spaceId !== undefined && requestedSpaceId !== undefined && requestedSpaceId !== auth.spaceId) {
    return { ok: false, status: 403, error: "CrossSpaceAccessDenied: session bound to a different space" };
  }
  return { ok: true, spaceId: requestedSpaceId !== undefined ? requestedSpaceId : (auth.spaceId ?? null) };
}

export function canAccessCompartment(
  auth: DaemonAuthContext,
  store: DaemonStore,
  compartmentId: string,
): boolean {
  if (isUnrestrictedHuman(auth)) return true;
  if (!auth.spaceId) return false;
  const space = store.getSpace(auth.spaceId);
  return space?.compartmentId === compartmentId;
}

/**
 * Bounded fixed-window per-principal rate limiter for sensitive scan endpoints.
 */
export class PrincipalRateLimiter {
  private readonly maxPerWindow: number;
  private readonly windowMs: number;
  private readonly maxBuckets: number;
  private readonly nowMs: () => number;
  private readonly buckets = new Map<string, { windowStartMs: number; count: number }>();

  constructor(opts: { maxPerWindow: number; windowMs: number; maxBuckets?: number; nowMs?: () => number }) {
    this.maxPerWindow = opts.maxPerWindow;
    this.windowMs = opts.windowMs;
    this.maxBuckets = opts.maxBuckets ?? 4096;
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  allow(key: string): boolean {
    const now = this.nowMs();
    const cur = this.buckets.get(key);
    if (!cur || now - cur.windowStartMs >= this.windowMs) {
      if (!cur && this.buckets.size >= this.maxBuckets) {
        for (const [k, b] of this.buckets.entries()) {
          if (now - b.windowStartMs >= this.windowMs) this.buckets.delete(k);
        }
        if (this.buckets.size >= this.maxBuckets) {
          const oldest = this.buckets.keys().next().value;
          if (oldest !== undefined) this.buckets.delete(oldest);
        }
      }
      this.buckets.set(key, { windowStartMs: now, count: 1 });
      return true;
    }
    if (cur.count >= this.maxPerWindow) return false;
    cur.count += 1;
    return true;
  }
}

export function inspectRing0RecordCompartment(kernelDbPath: string, recordId: string): string | null {
  const roDb = new DatabaseSync(kernelDbPath, { readOnly: true });
  try {
    const row = roDb.prepare(`SELECT compartment FROM records WHERE id = ?`).get(recordId) as
      | { compartment: string }
      | undefined;
    return row ? row.compartment : null;
  } finally {
    roDb.close();
  }
}

export function inspectRing0CompartmentRecords(
  kernelDbPath: string,
  compartmentId: string,
): Array<{ id: string; holdShredState: HoldShredState; activeHolds: number }> {
  const roDb = new DatabaseSync(kernelDbPath, { readOnly: true });
  try {
    const rows = roDb
      .prepare(
        `SELECT r.id, r.hold_shred_state,
           (SELECT COUNT(*) FROM holds h WHERE h.record_id = r.id AND h.active = 1) AS active_holds
         FROM records r WHERE r.compartment = ? ORDER BY r.seq ASC`,
      )
      .all(compartmentId) as Array<{ id: string; hold_shred_state: HoldShredState; active_holds: number }>;
    return rows.map((r) => ({
      id: r.id,
      holdShredState: r.hold_shred_state,
      activeHolds: Number(r.active_holds),
    }));
  } finally {
    roDb.close();
  }
}

export function inspectRing0Hold(
  kernelDbPath: string,
  holdId: string,
): { holdId: string; recordId: string; compartment: string; holder: string; active: boolean } | null {
  const roDb = new DatabaseSync(kernelDbPath, { readOnly: true });
  try {
    const row = roDb
      .prepare(
        `SELECT h.hold_id, h.record_id, h.holder, h.active, r.compartment
         FROM holds h JOIN records r ON h.record_id = r.id
         WHERE h.hold_id = ?`,
      )
      .get(holdId) as
      | { hold_id: string; record_id: string; holder: string; active: number; compartment: string }
      | undefined;
    if (!row) return null;
    return {
      holdId: row.hold_id,
      recordId: row.record_id,
      compartment: row.compartment,
      holder: row.holder,
      active: row.active === 1,
    };
  } finally {
    roDb.close();
  }
}

export function inspectRing0AuditSummary(
  kernelDbPath: string,
  limit = 50,
): {
  effects: Array<{
    effectId: string;
    state: string;
    effectiveClass: string;
    sinkId: string;
    targetPath: string | null;
    authorizeEpoch: number | null;
    outcomeDetail: string | null;
  }>;
  activeHoldsByCompartment: Record<string, number>;
} {
  const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
  const roDb = new DatabaseSync(kernelDbPath, { readOnly: true });
  try {
    const effectRows = roDb
      .prepare(
        `SELECT effect_id, state, effective_class, sink_id, target_path, authorize_epoch, outcome_detail
         FROM effects ORDER BY rowid DESC LIMIT ?`,
      )
      .all(safeLimit) as Array<Record<string, unknown>>;
    const holdRows = roDb
      .prepare(
        `SELECT r.compartment, COUNT(*) AS cnt
         FROM holds h JOIN records r ON h.record_id = r.id
         WHERE h.active = 1
         GROUP BY r.compartment`,
      )
      .all() as Array<{ compartment: string; cnt: number }>;
    const activeHoldsByCompartment: Record<string, number> = {};
    for (const h of holdRows) activeHoldsByCompartment[h.compartment] = Number(h.cnt);
    return {
      effects: effectRows.map((r) => ({
        effectId: String(r.effect_id),
        state: String(r.state),
        effectiveClass: String(r.effective_class),
        sinkId: String(r.sink_id),
        targetPath: r.target_path != null ? String(r.target_path) : null,
        authorizeEpoch: typeof r.authorize_epoch === "number" ? r.authorize_epoch : null,
        outcomeDetail: r.outcome_detail != null ? String(r.outcome_detail) : null,
      })),
      activeHoldsByCompartment,
    };
  } finally {
    roDb.close();
  }
}
