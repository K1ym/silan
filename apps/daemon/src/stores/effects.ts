import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isUnrestrictedHuman } from "../routes/helpers.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import type { DaemonAuthContext, RouteMemoryWikiDeps, RouteStorageCoreDeps } from "../types.ts";
import { listRing0EffectRows } from "./ring0-inspect.ts";

interface MountPrefixEntry {
  spaceId: string;
  canonicalRoot: string;
}

export interface VisibleRing0Effect {
  effectId: string;
  spaceId: string | null;
  portId: string;
  declaredClass: string;
  effectiveClass: string;
  state: string;
  sinkId: string;
  targetPath: string | null;
  preHash: string | null;
  postHash: string | null;
  authorizeEpoch: number;
  execExpiresWallMs: number;
  outcomeDetail: string | null;
}

type EffectLookupDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "dataDir">;
type EffectListDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "dataDir"> & Pick<RouteMemoryWikiDeps, "memoryStore">;

function safeRealpathOrResolve(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function buildActiveSpaceEffectMap(deps: EffectListDeps): {
  activeSpaceIds: Set<string>;
  effectToSpace: Map<string, string>;
  mountPrefixes: MountPrefixEntry[];
} {
  const activeSpaceIds = new Set<string>();
  const mountPrefixes: MountPrefixEntry[] = [];

  for (const sp of deps.store.listSpaces({ includeArchived: true })) {
    if (isSpaceCompartmentShredded(deps, sp)) continue;
    activeSpaceIds.add(sp.id);
    for (const folder of sp.mountedFolders) {
      mountPrefixes.push({
        spaceId: sp.id,
        canonicalRoot: safeRealpathOrResolve(folder),
      });
    }
  }
  mountPrefixes.sort((a, b) => b.canonicalRoot.length - a.canonicalRoot.length);

  // 1. Live daemon_events (`effect.*`) mapping (earliest effect.prepared/dispatched wins; never let later effect.cancelled hijack ownership)
  const effectToSpace = deps.store.listEffectSpaceMappings();

  // 2. Live preimage JSON headers (never decrypts ciphertext; already purged on Space shred)
  const preimageDir = path.join(deps.dataDir, "preimages");
  try {
    const dirStat = fs.lstatSync(preimageDir);
    if (!dirStat.isSymbolicLink() && dirStat.isDirectory()) {
      for (const name of fs.readdirSync(preimageDir)) {
        if (!name.endsWith(".preimage.json")) continue;
        const full = path.join(preimageDir, name);
        try {
          const st = fs.lstatSync(full);
          if (st.isSymbolicLink() || !st.isFile() || st.size > 16 * 1024 * 1024) continue;
          const env = JSON.parse(fs.readFileSync(full, "utf8")) as {
            effectId?: unknown;
            spaceId?: unknown;
          };
          if (
            typeof env.effectId === "string" &&
            typeof env.spaceId === "string" &&
            !effectToSpace.has(env.effectId)
          ) {
            effectToSpace.set(env.effectId, env.spaceId);
          }
        } catch {
          // Ignore malformed/unreadable preimage header during listing
        }
      }
    }
  } catch {
    // Preimage directory may not exist yet
  }

  return { activeSpaceIds, effectToSpace, mountPrefixes };
}

function matchMountPrefix(targetPath: string | null, mountPrefixes: readonly MountPrefixEntry[]): string | null {
  if (!targetPath) return null;
  const canonicalTarget = safeRealpathOrResolve(targetPath);
  for (const m of mountPrefixes) {
    if (canonicalTarget === m.canonicalRoot || canonicalTarget.startsWith(`${m.canonicalRoot}${path.sep}`)) {
      return m.spaceId;
    }
  }
  return null;
}

/**
 * Resolves the authoritative owning `spaceId` for a Ring-0 effect strictly from:
 *   1. Earliest `effect.prepared` / `effect.dispatched` daemon event (NEVER later `effect.cancelled`)
 *   2. Encrypted pre-image envelope header (`<sha256(effectId)>.preimage.json`)
 *   3. Longest active Space mount prefix matching `target_path`
 */
export function resolveRing0EffectOwnerSpace(
  deps: EffectLookupDeps,
  effectId: string,
): { exists: boolean; owningSpaceId: string | null } {
  const eff = deps.kernel.getEffect(effectId);
  if (!eff) return { exists: false, owningSpaceId: null };

  const ownerFromEvents = deps.store.findEffectOwnerSpaceId(effectId);
  if (ownerFromEvents) return { exists: true, owningSpaceId: ownerFromEvents };

  const digest = crypto.createHash("sha256").update(effectId, "utf8").digest("hex");
  const preimagePath = path.join(deps.dataDir, "preimages", `${digest}.preimage.json`);
  try {
    const st = fs.lstatSync(preimagePath);
    if (!st.isSymbolicLink() && st.isFile() && st.size <= 16 * 1024 * 1024) {
      const env = JSON.parse(fs.readFileSync(preimagePath, "utf8")) as { effectId?: unknown; spaceId?: unknown };
      if (env.effectId === effectId && typeof env.spaceId === "string" && env.spaceId.length > 0) {
        return { exists: true, owningSpaceId: env.spaceId };
      }
    }
  } catch {
    // No readable preimage header for this effectId
  }

  const mountPrefixes: MountPrefixEntry[] = [];
  for (const sp of deps.store.listSpaces({ includeArchived: true })) {
    for (const folder of sp.mountedFolders) {
      mountPrefixes.push({ spaceId: sp.id, canonicalRoot: safeRealpathOrResolve(folder) });
    }
  }
  mountPrefixes.sort((a, b) => b.canonicalRoot.length - a.canonicalRoot.length);
  return {
    exists: true,
    owningSpaceId: matchMountPrefix(typeof eff.target_path === "string" ? eff.target_path : null, mountPrefixes),
  };
}

/**
 * Shared read-only Ring-0 effects projection enforcing human-only access, space scoping,
 * shredded-space path suppression, and strict omission of `tmp_path`.
 */
export function listVisibleRing0Effects(
  deps: EffectListDeps,
  auth: DaemonAuthContext,
  opts: { limit?: number; state?: string; states?: readonly string[]; spaceId?: string } = {},
): VisibleRing0Effect[] {
  if (!auth.isHuman) return [];
  const limit = Math.min(100, Math.max(1, Math.floor(opts.limit ?? 50)));
  const unrestricted = isUnrestrictedHuman(auth);
  if (!unrestricted && !auth.spaceId) return [];
  if (!unrestricted && opts.spaceId && opts.spaceId !== auth.spaceId) return [];

  const { activeSpaceIds, effectToSpace, mountPrefixes } = buildActiveSpaceEffectMap(deps);
  if (!unrestricted) {
    if (!activeSpaceIds.has(auth.spaceId!)) return [];
  } else if (opts.spaceId && !activeSpaceIds.has(opts.spaceId)) {
    return [];
  }

  const effectiveStates =
    opts.states && opts.states.length > 0 ? [...new Set(opts.states)] : opts.state ? [opts.state] : null;
  const fetchLimit = Math.min(500, Math.max(limit * 5, 100));
  const rows = listRing0EffectRows(deps.kernel.dbPath, { states: effectiveStates, limit: fetchLimit });

  const out: VisibleRing0Effect[] = [];
  for (const r of rows) {
    if (out.length >= limit) break;
    const mappedSpaceId = effectToSpace.get(r.effect_id) ?? matchMountPrefix(r.target_path, mountPrefixes);
    if (mappedSpaceId !== null && !activeSpaceIds.has(mappedSpaceId)) {
      // Drop effects belonging to shredded or ShredPending spaces across ALL ports (not just plain-folder-port).
      continue;
    }

    if (!unrestricted) {
      if (mappedSpaceId !== auth.spaceId) continue;
    } else if (opts.spaceId) {
      if (mappedSpaceId !== opts.spaceId) continue;
    } else if (mappedSpaceId === null) {
      // Drop any unmapped Ring-0 effect (across ALL ports) so shredded/deleted Space effects never resurrect as spaceId: null.
      continue;
    }

    out.push({
      effectId: r.effect_id,
      spaceId: mappedSpaceId,
      portId: r.port_id,
      declaredClass: r.declared_class,
      effectiveClass: r.effective_class,
      state: r.state,
      sinkId: r.sink_id,
      targetPath: r.target_path,
      preHash: r.pre_hash,
      postHash: r.post_hash,
      authorizeEpoch: Number(r.authorize_epoch),
      execExpiresWallMs: Number(r.exec_expires_wall_ms),
      outcomeDetail: r.outcome_detail,
    });
  }
  return out;
}
