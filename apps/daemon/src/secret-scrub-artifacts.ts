import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Space } from "../../../packages/contracts/src/index.ts";
import { assertArtifactsDirIntegrity } from "../../../packages/ports/src/effects/index.ts";
import { secureDeleteFile } from "../../../packages/secrets/src/index.ts";
import { isUnrestrictedHuman } from "./route-helpers.ts";
import type { DaemonAuthContext, DaemonRouterDeps } from "./types.ts";

const SPACE_ARTIFACT_CATEGORIES = ["connectors", "evidence", "handoffs", "nodes", "sessions"] as const;

export function scrubValueRecursive(val: unknown, scrub: (s: string) => string, depth = 0): { value: unknown; changed: boolean } {
  if (depth > 32 || val === null || val === undefined) return { value: val, changed: false };
  if (typeof val === "string") {
    const next = scrub(val);
    return { value: next, changed: next !== val };
  }
  if (Array.isArray(val)) {
    let changed = false;
    const out = val.map((item) => {
      const res = scrubValueRecursive(item, scrub, depth + 1);
      if (res.changed) changed = true;
      return res.value;
    });
    return { value: out, changed };
  }
  if (typeof val === "object") {
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      const res = scrubValueRecursive(v, scrub, depth + 1);
      if (res.changed) changed = true;
      out[k] = res.value;
    }
    return { value: out, changed };
  }
  return { value: val, changed: false };
}

function isSafeRegularArtifactFile(filePath: string): boolean {
  try {
    const st = fs.lstatSync(filePath);
    return st.isFile() && !st.isSymbolicLink() && st.nlink === 1;
  } catch {
    return false;
  }
}

function listSafeFiles(dirPath: string, suffix: string): string[] {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(dirPath);
  } catch {
    return [];
  }
  if (st.isSymbolicLink() || !st.isDirectory()) return [];
  const out: string[] = [];
  for (const name of fs.readdirSync(dirPath).sort()) {
    if (!name.endsWith(suffix)) continue;
    const full = path.join(dirPath, name);
    if (isSafeRegularArtifactFile(full)) out.push(name);
  }
  return out;
}

/**
 * Auth-bounded, anti-symlink/hardlink artifact sweeper (`D2-R2-NB2`):
 * - Sweeps all 5 `artifacts/<spaceCmp>/*` subdirs (`connectors`, `effects`, `evidence`, `nodes`, `sessions`)
 *   including decoded `mimeBase64` inside pending AND terminal `effects/*.envelope.json` envelopes.
 * - Sweeps mounted Bot `sessions/*.enc.json` strictly by authoritative decrypted `ownership`
 *   (`ownerBotId === bot.id && ownerSpaceId === space.id`); legacy ownerless sessions are skipped
 *   unless `isUnrestrictedHuman(auth) && includeLegacyBotSessions === true`.
 */
export function sweepCompartmentArtifactsForScrub(params: {
  deps: DaemonRouterDeps;
  daemonDb: DatabaseSync;
  space: Space;
  auth: DaemonAuthContext;
  includeLegacyBotSessions: boolean;
  scrub: (s: string) => string;
}): { connectorsScrubbed: number; artifactsSwept: number } {
  const { deps, daemonDb, space, auth, includeLegacyBotSessions, scrub } = params;
  let connectorsScrubbed = 0;
  let artifactsSwept = 0;

  assertArtifactsDirIntegrity(deps.dataDir, space.compartmentId);
  const cmpRoot = path.join(path.resolve(deps.dataDir), "artifacts", space.compartmentId);

  // 1. Sweep Space categories: connectors, evidence, nodes, sessions
  for (const category of SPACE_ARTIFACT_CATEGORIES) {
    const dir = path.join(cmpRoot, category);
    for (const fileName of listSafeFiles(dir, ".enc.json")) {
      const artId = fileName.slice(0, -".enc.json".length);
      if (!artId) continue;
      let loaded: unknown;
      try {
        loaded = deps.envelopeStore.loadCompartmentArtifact(space.compartmentId, category, artId);
      } catch {
        // Skip unreadable or already-shredded artifact
        continue;
      }
      if (loaded === null) continue;
      const res = scrubValueRecursive(loaded, scrub);
      if (res.changed) {
        deps.envelopeStore.saveCompartmentArtifact(space.compartmentId, category, artId, res.value, deps.nowMs());
        artifactsSwept += 1;
        if (category === "connectors") connectorsScrubbed += 1;
      }
    }
  }

  // 2. Sweep Space effects/*.envelope.json (pending cancel + secureDelete, terminal re-encrypt incl. decoded mimeBase64, orphan unlink)
  const effectsDir = path.join(cmpRoot, "effects");
  const hasDraftsTable = Boolean(
    daemonDb.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'connector_drafts'`).get(),
  );
  for (const fileName of listSafeFiles(effectsDir, ".envelope.json")) {
    const effectId = fileName.slice(0, -".envelope.json".length);
    if (!effectId) continue;
    const fullPath = path.join(effectsDir, fileName);
    let env: ReturnType<DaemonRouterDeps["envelopeStore"]["loadEffectEnvelope"]>;
    try {
      env = deps.envelopeStore.loadEffectEnvelope(space.id, space.compartmentId, effectId);
    } catch {
      // Skip unreadable/shredded envelope
      continue;
    }

    // Scrub ONLY user-controlled summary & payload fields (never structural IDs/hashes/enums).
    const nextSummaryRaw = scrub(env.summary);
    const nextSummary = (nextSummaryRaw.length > 1000 ? nextSummaryRaw.slice(0, 1000) : nextSummaryRaw) || "[REDACTED:ACCIDENT]";
    const payloadRes = scrubValueRecursive(env.payload, scrub);
    let nextPayload = payloadRes.value as typeof env.payload;
    let matched = nextSummaryRaw !== env.summary || payloadRes.changed;

    if (typeof env.payload.mimeBase64 === "string" && env.payload.mimeBase64) {
      const decodedMime = Buffer.from(env.payload.mimeBase64, "base64").toString("utf8");
      const scrubbedMime = scrub(decodedMime);
      if (scrubbedMime !== decodedMime) {
        matched = true;
        nextPayload = { ...nextPayload, mimeBase64: Buffer.from(scrubbedMime, "utf8").toString("base64") };
      }
    }

    if (!matched) continue;
    const nextEnv = { ...env, summary: nextSummary, payload: nextPayload };
    const eff = deps.kernel.getEffect(effectId);
    const isPendingCancelable =
      eff && (eff.state === "Prepared" || eff.state === "Authorized") && Number(eff.request_out ?? 0) === 0;
    if (!eff) {
      secureDeleteFile(fullPath);
    } else if (isPendingCancelable) {
      deps.kernel.cancelEffect(effectId);
      secureDeleteFile(fullPath);
      if (hasDraftsTable) {
        daemonDb
          .prepare(`UPDATE connector_drafts SET status = 'cancelled', updated_at_ms = ? WHERE kernel_effect_id = ?`)
          .run(deps.nowMs(), effectId);
      }
      connectorsScrubbed += 1;
    } else {
      deps.envelopeStore.saveEffectEnvelope(nextEnv);
    }
    artifactsSwept += 1;
  }

  // 3. Sweep mounted Bot sessions/*.enc.json strictly by authoritative decrypted ownership
  const hasBotsTables = Boolean(
    daemonDb.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'space_bots'`).get(),
  );
  if (hasBotsTables) {
    const mountedBots = daemonDb
      .prepare(
        `SELECT b.id, b.compartment_id
         FROM space_bots sb
         JOIN bots b ON b.id = sb.bot_id
         WHERE sb.space_id = ?`,
      )
      .all(space.id) as Array<{ id: string; compartment_id: string }>;
    const allowLegacy = isUnrestrictedHuman(auth) && includeLegacyBotSessions;

    for (const bot of mountedBots) {
      try {
        assertArtifactsDirIntegrity(deps.dataDir, bot.compartment_id);
      } catch {
        continue;
      }
      const sessDir = path.join(path.resolve(deps.dataDir), "artifacts", bot.compartment_id, "sessions");
      for (const fileName of listSafeFiles(sessDir, ".enc.json")) {
        const artId = fileName.slice(0, -".enc.json".length);
        if (!artId) continue;
        let loaded: Record<string, unknown> | null;
        try {
          loaded = deps.envelopeStore.loadCompartmentArtifact<Record<string, unknown>>(
            bot.compartment_id,
            "sessions",
            artId,
          );
        } catch {
          // Skip unreadable or shredded bot artifact
          continue;
        }
        if (!loaded || typeof loaded !== "object") continue;
        const own = loaded.ownership as { ownerSpaceId?: string | null; ownerBotId?: string; runId?: string | null } | undefined;
        if (own && typeof own === "object") {
          if (own.ownerBotId !== bot.id || own.ownerSpaceId !== space.id) continue;
        } else if (!allowLegacy) {
          continue;
        }
        const { ownership: _preservedOwn, ...bodyToScrub } = loaded;
        const res = scrubValueRecursive(bodyToScrub, scrub);
        if (res.changed) {
          const nextValue =
            own !== undefined ? { ...(res.value as Record<string, unknown>), ownership: own } : res.value;
          deps.envelopeStore.saveCompartmentArtifact(bot.compartment_id, "sessions", artId, nextValue, deps.nowMs());
          artifactsSwept += 1;
        }
      }
    }
  }

  return { connectorsScrubbed, artifactsSwept };
}
