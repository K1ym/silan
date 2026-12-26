import fs from "node:fs";
import path from "node:path";
import {
  atomicWriteSecretFile,
  readSecretFileChecked,
  zeroBuffer,
} from "../../../secrets/src/index.ts";

export const DEFAULT_CONTROL_LEASE_SLOT = "__ctrl__";
export const MAX_LEASE_FENCING_SLOTS = 256;

export interface LeaseFencingWatermark {
  minAcceptedFencingToken: number;
  lastUpdatedAtMs: number;
}

export interface PrimaryMonotoneWatermarks {
  minAcceptedFencingToken: number;
  minAuthorityEpoch: number;
  lastUpdatedAtMs: number;
  fencingByLease?: Record<string, LeaseFencingWatermark>;
}

export type MonotoneCheckRejectionReason =
  | "StaleAuthorityEpoch"
  | "StaleFencingToken"
  | "InvalidMonotoneInputs";

export type MonotoneCheckResult =
  | {
      accepted: true;
      advanced: boolean;
      watermarks: PrimaryMonotoneWatermarks;
    }
  | {
      accepted: false;
      reason: MonotoneCheckRejectionReason;
      persisted: PrimaryMonotoneWatermarks | null;
      received: { fencingToken: number; authorityEpoch: number };
    };

export interface MonotoneRejectionRecord {
  primaryPubId: string;
  reason: MonotoneCheckRejectionReason;
  receivedFencingToken: number;
  receivedAuthorityEpoch: number;
  persistedMinFencingToken: number | null;
  persistedMinAuthorityEpoch: number | null;
  msgType?: string;
  leaseId?: string | null;
  rejectedAtMs: number;
}

export interface NodeMonotoneStateStoreOptions {
  /** Optional path for persisted `0600` JSON state in a `0700` directory; omit for pure in-memory mode. */
  filePath?: string;
  nowMs?: () => number;
}

interface PersistedMonotoneStateV1 {
  version: 1;
  byPrimaryPubId: Record<string, PrimaryMonotoneWatermarks>;
}

interface InternalPrimaryMonotoneState {
  minAcceptedFencingToken: number;
  minAuthorityEpoch: number;
  lastUpdatedAtMs: number;
  fencingByLease: Map<string, LeaseFencingWatermark>;
}

const MAX_RECENT_REJECTIONS = 64;
const FORBIDDEN_SLOT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isValidLeaseFencingEntry(raw: unknown): raw is LeaseFencingWatermark {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const w = raw as Record<string, unknown>;
  return (
    typeof w.minAcceptedFencingToken === "number" &&
    Number.isInteger(w.minAcceptedFencingToken) &&
    w.minAcceptedFencingToken >= 0 &&
    typeof w.lastUpdatedAtMs === "number" &&
    Number.isFinite(w.lastUpdatedAtMs) &&
    w.lastUpdatedAtMs >= 0
  );
}

function isValidSlotKey(key: string): boolean {
  return key.length >= 1 && key.length <= 128 && !FORBIDDEN_SLOT_KEYS.has(key);
}

function evictOldestLeaseSlots(slots: Map<string, LeaseFencingWatermark>, keepKey: string): void {
  while (slots.size > MAX_LEASE_FENCING_SLOTS) {
    let oldestKey: string | null = null;
    let oldestTs = Infinity;
    for (const [k, v] of slots.entries()) {
      if (k === keepKey) continue;
      if (v.lastUpdatedAtMs < oldestTs) {
        oldestTs = v.lastUpdatedAtMs;
        oldestKey = k;
      }
    }
    if (oldestKey === null) break;
    slots.delete(oldestKey);
  }
}

function toPublicWatermarks(state: InternalPrimaryMonotoneState): PrimaryMonotoneWatermarks {
  const fencingByLease: Record<string, LeaseFencingWatermark> = {};
  for (const [k, v] of [...state.fencingByLease.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    fencingByLease[k] = { ...v };
  }
  return {
    minAcceptedFencingToken: state.minAcceptedFencingToken,
    minAuthorityEpoch: state.minAuthorityEpoch,
    lastUpdatedAtMs: state.lastUpdatedAtMs,
    fencingByLease,
  };
}

function isValidWatermark(raw: unknown): raw is PrimaryMonotoneWatermarks {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const w = raw as Record<string, unknown>;
  if (
    !(
      typeof w.minAcceptedFencingToken === "number" &&
      Number.isInteger(w.minAcceptedFencingToken) &&
      w.minAcceptedFencingToken >= 0 &&
      typeof w.minAuthorityEpoch === "number" &&
      Number.isInteger(w.minAuthorityEpoch) &&
      w.minAuthorityEpoch >= 1 &&
      typeof w.lastUpdatedAtMs === "number" &&
      Number.isFinite(w.lastUpdatedAtMs) &&
      w.lastUpdatedAtMs >= 0
    )
  ) {
    return false;
  }
  if (w.fencingByLease !== undefined) {
    if (!w.fencingByLease || typeof w.fencingByLease !== "object" || Array.isArray(w.fencingByLease)) {
      return false;
    }
    for (const [slotKey, slotVal] of Object.entries(w.fencingByLease as Record<string, unknown>)) {
      if (!isValidSlotKey(slotKey) || !isValidLeaseFencingEntry(slotVal)) return false;
    }
  }
  return true;
}

function assertSafeMonotonePath(resolvedPath: string): void {
  if (!resolvedPath || resolvedPath.includes("\u0000")) {
    throw new Error("InvalidMonotoneStatePath: path must be non-empty and contain no NUL bytes");
  }
  const parentDir = path.dirname(resolvedPath);
  try {
    const parentSt = fs.lstatSync(parentDir);
    if (parentSt.isSymbolicLink() || !parentSt.isDirectory()) {
      throw new Error("InsecureMonotoneStateDir: parent path must be a real directory, not a symlink");
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  try {
    const fileSt = fs.lstatSync(resolvedPath);
    if (fileSt.isSymbolicLink() || !fileSt.isFile()) {
      throw new Error("InsecureMonotoneStateFile: state file must be a regular file, not a symlink");
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

/**
 * Per-`primaryPubId` persistent monotonic lower-bound guard for remote Execution Nodes (`C-5`).
 * Closes the cross-restart gap in `E2eeReplayGuard` by atomically persisting
 * `{ minAcceptedFencingToken, minAuthorityEpoch, lastUpdatedAtMs }` to a `0600` file in a `0700`
 * directory with `O_NOFOLLOW` symlink checks, and supports a diskless in-memory fallback for tests.
 */
export class NodeMonotoneStateStore {
  private readonly filePath: string | null;
  private readonly nowMs: () => number;
  private readonly byPrimaryPubId = new Map<string, InternalPrimaryMonotoneState>();
  private readonly recentRejections: MonotoneRejectionRecord[] = [];
  private rejectedCount = 0;

  constructor(opts: NodeMonotoneStateStoreOptions = {}) {
    this.filePath = opts.filePath ? path.resolve(opts.filePath) : null;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    if (this.filePath) {
      assertSafeMonotonePath(this.filePath);
      this.reloadFromDisk();
    }
  }

  getFilePath(): string | null {
    return this.filePath;
  }

  reloadFromDisk(): void {
    if (!this.filePath) return;
    assertSafeMonotonePath(this.filePath);
    if (!fs.existsSync(this.filePath)) {
      this.byPrimaryPubId.clear();
      return;
    }
    const raw = readSecretFileChecked(this.filePath);
    try {
      const parsed = JSON.parse(raw.toString("utf8")) as Partial<PersistedMonotoneStateV1>;
      if (parsed.version !== 1 || !parsed.byPrimaryPubId || typeof parsed.byPrimaryPubId !== "object") {
        throw new Error("CorruptMonotoneStateFile: expected version 1 with byPrimaryPubId map");
      }
      const next = new Map<string, InternalPrimaryMonotoneState>();
      for (const [pubId, wm] of Object.entries(parsed.byPrimaryPubId)) {
        if (!pubId || pubId.length < 8 || pubId.length > 128 || !isValidWatermark(wm)) {
          throw new Error(`CorruptMonotoneStateFile: invalid watermark entry for '${pubId}'`);
        }
        const slots = new Map<string, LeaseFencingWatermark>();
        let maxFencing = wm.minAcceptedFencingToken;
        if (wm.fencingByLease) {
          for (const [slotKey, slotVal] of Object.entries(wm.fencingByLease)) {
            slots.set(slotKey, {
              minAcceptedFencingToken: slotVal.minAcceptedFencingToken,
              lastUpdatedAtMs: slotVal.lastUpdatedAtMs,
            });
            if (slotVal.minAcceptedFencingToken > maxFencing) maxFencing = slotVal.minAcceptedFencingToken;
          }
          evictOldestLeaseSlots(slots, "");
        } else {
          // Legacy single-field v1 compatibility: seed control slot from prior global fencing watermark.
          slots.set(DEFAULT_CONTROL_LEASE_SLOT, {
            minAcceptedFencingToken: wm.minAcceptedFencingToken,
            lastUpdatedAtMs: wm.lastUpdatedAtMs,
          });
        }
        next.set(pubId, {
          minAcceptedFencingToken: maxFencing,
          minAuthorityEpoch: wm.minAuthorityEpoch,
          lastUpdatedAtMs: wm.lastUpdatedAtMs,
          fencingByLease: slots,
        });
      }
      this.byPrimaryPubId.clear();
      for (const [k, v] of next.entries()) this.byPrimaryPubId.set(k, v);
    } finally {
      zeroBuffer(raw);
    }
  }

  private persistMap(map: Map<string, InternalPrimaryMonotoneState>): void {
    if (!this.filePath) return;
    assertSafeMonotonePath(this.filePath);
    const body: PersistedMonotoneStateV1 = {
      version: 1,
      byPrimaryPubId: Object.fromEntries(
        [...map.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([pubId, state]) => [pubId, toPublicWatermarks(state)]),
      ),
    };
    const serialized = Buffer.from(`${JSON.stringify(body, null, 2)}\n`, "utf8");
    try {
      atomicWriteSecretFile(this.filePath, serialized);
    } finally {
      zeroBuffer(serialized);
    }
  }

  private recordRejection(rec: MonotoneRejectionRecord): void {
    this.rejectedCount += 1;
    this.recentRejections.push(rec);
    if (this.recentRejections.length > MAX_RECENT_REJECTIONS) {
      this.recentRejections.shift();
    }
  }

  getWatermarks(primaryPubId: string): PrimaryMonotoneWatermarks | null {
    const found = this.byPrimaryPubId.get(primaryPubId);
    return found ? toPublicWatermarks(found) : null;
  }

  getLeaseFencingWatermark(primaryPubId: string, leaseId?: string | null): number | null {
    const found = this.byPrimaryPubId.get(primaryPubId);
    if (!found) return null;
    const slotKey = leaseId && leaseId.length > 0 ? leaseId : DEFAULT_CONTROL_LEASE_SLOT;
    return found.fencingByLease.get(slotKey)?.minAcceptedFencingToken ?? null;
  }

  listWatermarks(): Record<string, PrimaryMonotoneWatermarks> {
    const out: Record<string, PrimaryMonotoneWatermarks> = {};
    for (const [k, v] of this.byPrimaryPubId.entries()) out[k] = toPublicWatermarks(v);
    return out;
  }

  getRejectionCount(): number {
    return this.rejectedCount;
  }

  getRecentRejections(): MonotoneRejectionRecord[] {
    return this.recentRejections.map((r) => ({ ...r }));
  }

  /**
   * Enforces strict monotonic acceptance for envelopes signed by `primaryPubId`:
   * - `minAuthorityEpoch` is globally monotonic per `primaryPubId` (rejects any frame with lower epoch).
   * - `minAcceptedFencingToken` is monotonic per `(primaryPubId, leaseId ?? "__ctrl__")` slot
   *   (capped at 256 slots with oldest eviction) so concurrent leases arriving out of order never deadlock.
   * - Atomically persists raised bounds BEFORE confirming acceptance so restarts never regress.
   */
  checkAndAdvance(
    primaryPubId: string,
    fencingToken: number,
    authorityEpoch: number,
    meta?: { msgType?: string; leaseId?: string | null },
  ): MonotoneCheckResult {
    const now = this.nowMs();
    const rawLeaseId = meta?.leaseId ?? null;
    const slotKey = rawLeaseId && rawLeaseId.length > 0 ? rawLeaseId : DEFAULT_CONTROL_LEASE_SLOT;
    if (
      !primaryPubId ||
      primaryPubId.length < 8 ||
      primaryPubId.length > 128 ||
      !isValidSlotKey(slotKey) ||
      !Number.isInteger(fencingToken) ||
      fencingToken < 0 ||
      !Number.isInteger(authorityEpoch) ||
      authorityEpoch < 1
    ) {
      this.recordRejection({
        primaryPubId: primaryPubId || "<invalid>",
        reason: "InvalidMonotoneInputs",
        receivedFencingToken: fencingToken,
        receivedAuthorityEpoch: authorityEpoch,
        persistedMinFencingToken: null,
        persistedMinAuthorityEpoch: null,
        msgType: meta?.msgType,
        leaseId: rawLeaseId,
        rejectedAtMs: now,
      });
      return {
        accepted: false,
        reason: "InvalidMonotoneInputs",
        persisted: null,
        received: { fencingToken, authorityEpoch },
      };
    }

    const prev = this.byPrimaryPubId.get(primaryPubId);
    const prevSlot = prev?.fencingByLease.get(slotKey);
    if (prev) {
      if (authorityEpoch < prev.minAuthorityEpoch) {
        this.recordRejection({
          primaryPubId,
          reason: "StaleAuthorityEpoch",
          receivedFencingToken: fencingToken,
          receivedAuthorityEpoch: authorityEpoch,
          persistedMinFencingToken: prevSlot?.minAcceptedFencingToken ?? prev.minAcceptedFencingToken,
          persistedMinAuthorityEpoch: prev.minAuthorityEpoch,
          msgType: meta?.msgType,
          leaseId: rawLeaseId,
          rejectedAtMs: now,
        });
        return {
          accepted: false,
          reason: "StaleAuthorityEpoch",
          persisted: toPublicWatermarks(prev),
          received: { fencingToken, authorityEpoch },
        };
      }
      if (prevSlot && fencingToken < prevSlot.minAcceptedFencingToken) {
        this.recordRejection({
          primaryPubId,
          reason: "StaleFencingToken",
          receivedFencingToken: fencingToken,
          receivedAuthorityEpoch: authorityEpoch,
          persistedMinFencingToken: prevSlot.minAcceptedFencingToken,
          persistedMinAuthorityEpoch: prev.minAuthorityEpoch,
          msgType: meta?.msgType,
          leaseId: rawLeaseId,
          rejectedAtMs: now,
        });
        return {
          accepted: false,
          reason: "StaleFencingToken",
          persisted: toPublicWatermarks(prev),
          received: { fencingToken, authorityEpoch },
        };
      }
    }

    const nextSlotFencing = prevSlot ? Math.max(prevSlot.minAcceptedFencingToken, fencingToken) : fencingToken;
    const nextSummaryFencing = prev ? Math.max(prev.minAcceptedFencingToken, nextSlotFencing) : nextSlotFencing;
    const nextEpoch = prev ? Math.max(prev.minAuthorityEpoch, authorityEpoch) : authorityEpoch;
    const slotAdvanced = !prevSlot || nextSlotFencing > prevSlot.minAcceptedFencingToken;
    const epochAdvanced = !prev || nextEpoch > prev.minAuthorityEpoch;
    const advanced = !prev || slotAdvanced || epochAdvanced;

    if (!advanced && prev) {
      return { accepted: true, advanced: false, watermarks: toPublicWatermarks(prev) };
    }

    const nextSlots = new Map<string, LeaseFencingWatermark>(
      prev ? [...prev.fencingByLease.entries()].map(([k, v]) => [k, { ...v }]) : [],
    );
    nextSlots.set(slotKey, {
      minAcceptedFencingToken: nextSlotFencing,
      lastUpdatedAtMs: now,
    });
    evictOldestLeaseSlots(nextSlots, slotKey);

    const nextState: InternalPrimaryMonotoneState = {
      minAcceptedFencingToken: nextSummaryFencing,
      minAuthorityEpoch: nextEpoch,
      lastUpdatedAtMs: now,
      fencingByLease: nextSlots,
    };
    const staged = new Map(this.byPrimaryPubId);
    staged.set(primaryPubId, nextState);
    this.persistMap(staged);
    this.byPrimaryPubId.set(primaryPubId, nextState);
    return { accepted: true, advanced: true, watermarks: toPublicWatermarks(nextState) };
  }
}
