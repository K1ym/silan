import fs from "node:fs";
import path from "node:path";
import {
  atomicWriteSecretFile,
  readSecretFileChecked,
  zeroBuffer,
} from "../../../secrets/src/index.ts";

export interface PrimaryMonotoneWatermarks {
  minAcceptedFencingToken: number;
  minAuthorityEpoch: number;
  lastUpdatedAtMs: number;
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

const MAX_RECENT_REJECTIONS = 64;

function isValidWatermark(raw: unknown): raw is PrimaryMonotoneWatermarks {
  if (!raw || typeof raw !== "object") return false;
  const w = raw as Record<string, unknown>;
  return (
    typeof w.minAcceptedFencingToken === "number" &&
    Number.isInteger(w.minAcceptedFencingToken) &&
    w.minAcceptedFencingToken >= 0 &&
    typeof w.minAuthorityEpoch === "number" &&
    Number.isInteger(w.minAuthorityEpoch) &&
    w.minAuthorityEpoch >= 1 &&
    typeof w.lastUpdatedAtMs === "number" &&
    Number.isFinite(w.lastUpdatedAtMs) &&
    w.lastUpdatedAtMs >= 0
  );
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
  private readonly byPrimaryPubId = new Map<string, PrimaryMonotoneWatermarks>();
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
      const next = new Map<string, PrimaryMonotoneWatermarks>();
      for (const [pubId, wm] of Object.entries(parsed.byPrimaryPubId)) {
        if (!pubId || pubId.length < 8 || pubId.length > 128 || !isValidWatermark(wm)) {
          throw new Error(`CorruptMonotoneStateFile: invalid watermark entry for '${pubId}'`);
        }
        next.set(pubId, {
          minAcceptedFencingToken: wm.minAcceptedFencingToken,
          minAuthorityEpoch: wm.minAuthorityEpoch,
          lastUpdatedAtMs: wm.lastUpdatedAtMs,
        });
      }
      this.byPrimaryPubId.clear();
      for (const [k, v] of next.entries()) this.byPrimaryPubId.set(k, v);
    } finally {
      zeroBuffer(raw);
    }
  }

  private persistMap(map: Map<string, PrimaryMonotoneWatermarks>): void {
    if (!this.filePath) return;
    assertSafeMonotonePath(this.filePath);
    const body: PersistedMonotoneStateV1 = {
      version: 1,
      byPrimaryPubId: Object.fromEntries(
        [...map.entries()].sort(([a], [b]) => a.localeCompare(b)),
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
    return found ? { ...found } : null;
  }

  listWatermarks(): Record<string, PrimaryMonotoneWatermarks> {
    const out: Record<string, PrimaryMonotoneWatermarks> = {};
    for (const [k, v] of this.byPrimaryPubId.entries()) out[k] = { ...v };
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
   * - Rejects whenever `authorityEpoch < persisted.minAuthorityEpoch` OR
   *   `fencingToken < persisted.minAcceptedFencingToken`.
   * - Atomically persists raised `(minAcceptedFencingToken, minAuthorityEpoch)` bounds BEFORE
   *   confirming acceptance so restarts never regress.
   */
  checkAndAdvance(
    primaryPubId: string,
    fencingToken: number,
    authorityEpoch: number,
    meta?: { msgType?: string; leaseId?: string | null },
  ): MonotoneCheckResult {
    const now = this.nowMs();
    if (
      !primaryPubId ||
      primaryPubId.length < 8 ||
      primaryPubId.length > 128 ||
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
        leaseId: meta?.leaseId ?? null,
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
    if (prev) {
      if (authorityEpoch < prev.minAuthorityEpoch) {
        this.recordRejection({
          primaryPubId,
          reason: "StaleAuthorityEpoch",
          receivedFencingToken: fencingToken,
          receivedAuthorityEpoch: authorityEpoch,
          persistedMinFencingToken: prev.minAcceptedFencingToken,
          persistedMinAuthorityEpoch: prev.minAuthorityEpoch,
          msgType: meta?.msgType,
          leaseId: meta?.leaseId ?? null,
          rejectedAtMs: now,
        });
        return {
          accepted: false,
          reason: "StaleAuthorityEpoch",
          persisted: { ...prev },
          received: { fencingToken, authorityEpoch },
        };
      }
      if (fencingToken < prev.minAcceptedFencingToken) {
        this.recordRejection({
          primaryPubId,
          reason: "StaleFencingToken",
          receivedFencingToken: fencingToken,
          receivedAuthorityEpoch: authorityEpoch,
          persistedMinFencingToken: prev.minAcceptedFencingToken,
          persistedMinAuthorityEpoch: prev.minAuthorityEpoch,
          msgType: meta?.msgType,
          leaseId: meta?.leaseId ?? null,
          rejectedAtMs: now,
        });
        return {
          accepted: false,
          reason: "StaleFencingToken",
          persisted: { ...prev },
          received: { fencingToken, authorityEpoch },
        };
      }
    }

    const nextFencing = prev ? Math.max(prev.minAcceptedFencingToken, fencingToken) : fencingToken;
    const nextEpoch = prev ? Math.max(prev.minAuthorityEpoch, authorityEpoch) : authorityEpoch;
    const advanced =
      !prev ||
      nextFencing > prev.minAcceptedFencingToken ||
      nextEpoch > prev.minAuthorityEpoch;

    if (!advanced && prev) {
      return { accepted: true, advanced: false, watermarks: { ...prev } };
    }

    const nextWm: PrimaryMonotoneWatermarks = {
      minAcceptedFencingToken: nextFencing,
      minAuthorityEpoch: nextEpoch,
      lastUpdatedAtMs: now,
    };
    const staged = new Map(this.byPrimaryPubId);
    staged.set(primaryPubId, nextWm);
    this.persistMap(staged);
    this.byPrimaryPubId.set(primaryPubId, nextWm);
    return { accepted: true, advanced: true, watermarks: { ...nextWm } };
  }
}
