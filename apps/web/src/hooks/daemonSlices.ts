import {
  SilanApiError,
  type ConversationSummary,
  type DaemonCommitment,
  type DaemonEffectSummary,
  type DaemonMemoryConflict,
  type DaemonSecretMetadata,
  type PrivacyAuditResponse,
  type WorkspaceBotSummary,
  type WorkspaceSpaceSummary,
  type WorkspaceThreadSummary,
} from "@/api/silanClient";
import { formatRelativeTime } from "@/hooks/daemonMappers";
import { botRecordToPersona } from "@/hooks/storeDefaults";
import {
  MAIN_BRAIN_PERSONA,
  type ActiveAppView,
  type BotRecord,
  type MemoryConflict,
  type PairedDeviceRecord,
  type SessionThreadSummary,
  type SpaceItem,
  type VaultKeyRecord,
  type WhiteBoxMemory,
} from "@/types/domain";

export type DaemonSectionErrors = {
  memories?: string;
  privacy?: string;
  providers?: string;
  spend?: string;
  commitments?: string;
  effects?: string;
  modelSettings?: string;
};

export function formatQueryError(err: unknown): string | undefined {
  if (!err) return undefined;
  if (err instanceof SilanApiError) return `HTTP ${err.status} (${err.code})`;
  return err instanceof Error ? err.message : "读取失败";
}

export function buildDaemonSectionErrors(errors: {
  memories?: unknown;
  privacy?: unknown;
  providers?: unknown;
  spend?: unknown;
  commitments?: unknown;
  effects?: unknown;
  modelSettings?: unknown;
}): DaemonSectionErrors {
  const out: DaemonSectionErrors = {};
  const keys = ["memories", "privacy", "providers", "spend", "commitments", "effects", "modelSettings"] as const;
  for (const key of keys) {
    const formatted = formatQueryError(errors[key]);
    if (formatted) out[key] = formatted;
  }
  return out;
}

export function clearSectionErrorKeys(
  keys: readonly (keyof DaemonSectionErrors)[],
): (cur: DaemonSectionErrors) => DaemonSectionErrors {
  return (cur) => {
    let next: DaemonSectionErrors | null = null;
    for (const key of keys) {
      if (cur[key] !== undefined) {
        if (!next) next = { ...cur };
        delete next[key];
      }
    }
    return next ?? cur;
  };
}

export function mergePinnedSpaces(
  spaces: readonly SpaceItem[],
): (cur: Record<string, boolean>) => Record<string, boolean> {
  return (cur) => {
    let next: Record<string, boolean> | null = null;
    for (const s of spaces) {
      if (cur[s.id] === undefined) {
        if (!next) next = { ...cur };
        next[s.id] = s.lifecycleState !== "archived";
      }
    }
    return next ?? cur;
  };
}

export function sameJsonValue<T>(prev: T, next: T): boolean {
  if (Object.is(prev, next)) return true;
  if (prev === null || next === null || typeof prev !== "object" || typeof next !== "object") {
    return false;
  }
  try {
    return JSON.stringify(prev) === JSON.stringify(next);
  } catch {
    return false;
  }
}

export function keepIfSame<T>(next: T): (cur: T) => T {
  return (cur) => (sameJsonValue(cur, next) ? cur : next);
}

/**
 * Per-key structural merge: only compares keys present in `patch`, keeps unchanged array
 * references untouched, and returns `cur` as-is when zero entries changed.
 */
export function mergeMapIfChanged<T>(
  patch: Record<string, T>,
): (cur: Record<string, T>) => Record<string, T> {
  return (cur) => {
    let next: Record<string, T> | null = null;
    for (const [k, v] of Object.entries(patch)) {
      if (!sameJsonValue(cur[k], v)) {
        if (!next) next = { ...cur };
        next[k] = v;
      }
    }
    return next ?? cur;
  };
}

/**
 * Removes keys no longer present in `validIds` (e.g. post-shred/delete space cleanup)
 * while preserving exact reference identity when nothing changed.
 */
export function pruneMapByKeys<T>(
  validIds: ReadonlySet<string>,
): (cur: Record<string, T>) => Record<string, T> {
  return (cur) => {
    let next: Record<string, T> | null = null;
    for (const k of Object.keys(cur)) {
      if (!validIds.has(k)) {
        if (!next) next = { ...cur };
        delete next[k];
      }
    }
    return next ?? cur;
  };
}

/**
 * Route-lazy space snapshot warming selector (FE1-B2):
 * - Cold Home/Space returns `[]` so initial boot stays `<= 3` HTTP requests.
 * - Knowledge / Now / CommandPalette warms active spaces with notes or deliberations.
 * - Bot 1v1 warms the bot's non-archived mounted spaces for `@Note` resolution.
 */
export function selectSpacesToWarm(params: {
  spaces: readonly WorkspaceSpaceSummary[];
  bots: readonly WorkspaceBotSummary[];
  activeView?: ActiveAppView;
  commandOpen?: boolean;
  activeBotId?: string | null;
  alreadyLoaded?: ReadonlySet<string>;
}): string[] {
  const activeSpaceById = new Map<string, WorkspaceSpaceSummary>();
  for (const sp of params.spaces) {
    if (sp.lifecycleState !== "archived") activeSpaceById.set(sp.id, sp);
  }
  const toWarm = new Set<string>();
  const shouldWarmCrossSpace =
    params.activeView === "knowledge" ||
    params.activeView === "now" ||
    Boolean(params.commandOpen);
  if (shouldWarmCrossSpace) {
    for (const sp of activeSpaceById.values()) {
      if (sp.counts.notes > 0 || sp.counts.deliberations > 0) toWarm.add(sp.id);
    }
  }
  if (params.activeBotId) {
    const bot = params.bots.find((b) => b.id === params.activeBotId);
    for (const sid of bot?.mountedSpaceIds ?? []) {
      if (activeSpaceById.has(sid)) toWarm.add(sid);
    }
  }
  if (params.alreadyLoaded) {
    for (const sid of params.alreadyLoaded) toWarm.delete(sid);
  }
  return [...toWarm];
}

/**
 * Merges full workspace commitments (`GET /api/commitments`), cold-Home open fallback,
 * and active space snapshot commitments without losing completed items (FE1-B3).
 */
export function mergeWorkspaceCommitments(
  fullCommitments: readonly DaemonCommitment[] | undefined,
  bootstrapOpenItems: readonly DaemonCommitment[] | undefined,
  activeSnapshotCommitments: readonly DaemonCommitment[] | undefined,
  opts?: { fullUpdatedAt?: number; snapshotUpdatedAt?: number },
): DaemonCommitment[] {
  if (fullCommitments) {
    if (!activeSnapshotCommitments || activeSnapshotCommitments.length === 0) {
      return [...fullCommitments];
    }
    const byId = new Map(fullCommitments.map((c) => [c.id, c]));
    const preferSnapshot = (opts?.snapshotUpdatedAt ?? 0) > (opts?.fullUpdatedAt ?? 0);
    for (const sc of activeSnapshotCommitments) {
      if (!byId.has(sc.id) || preferSnapshot) byId.set(sc.id, sc);
    }
    return [...byId.values()];
  }
  const byId = new Map<string, DaemonCommitment>();
  for (const item of bootstrapOpenItems ?? []) byId.set(item.id, item);
  for (const sc of activeSnapshotCommitments ?? []) byId.set(sc.id, sc);
  return [...byId.values()];
}

const PENDING_EFFECT_STATES = new Set(["Proposed", "Prepared", "Authorized"]);
const BOOTSTRAP_APPROVALS_LIMIT = 50;

/**
 * Merges full workspace effects (`GET /api/effects`) with freshly refetched
 * `workspaceBootstrap.approvals.items` so stale cached `effectsQuery.data`
 * (when `FolderWorkbench` / `Now` is closed and `effectsQuery` is disabled)
 * never shadows resolved or newly proposed pending approvals (`FE2A-R2-B1`, `B8`).
 * Respects daemon bootstrap completeness (`spaceId !== null` and `< 50` cap).
 */
export function mergeWorkspaceEffects(
  fullEffects: readonly DaemonEffectSummary[] | undefined,
  bootstrapPendingItems: readonly DaemonEffectSummary[] | undefined,
  opts?: { fullUpdatedAt?: number; bootstrapUpdatedAt?: number; effectsEnabled?: boolean },
): DaemonEffectSummary[] {
  if (!fullEffects) return [...(bootstrapPendingItems ?? [])];
  const fullTs = opts?.fullUpdatedAt ?? 0;
  const bootTs = opts?.bootstrapUpdatedAt ?? 0;
  const bootstrapIsNewer =
    bootstrapPendingItems !== undefined &&
    (bootTs > fullTs || (opts?.effectsEnabled === false && bootTs >= fullTs));
  if (!bootstrapIsNewer) return [...fullEffects];
  const bootstrapComplete = bootstrapPendingItems.length < BOOTSTRAP_APPROVALS_LIMIT;
  const byId = new Map<string, DaemonEffectSummary>();
  for (const item of fullEffects) {
    const coveredByCompleteBootstrap =
      bootstrapComplete && PENDING_EFFECT_STATES.has(item.state) && item.spaceId !== null;
    if (!coveredByCompleteBootstrap) byId.set(item.effectId, item);
  }
  for (const pending of bootstrapPendingItems) {
    byId.set(pending.effectId, pending);
  }
  return [...byId.values()];
}

/** Deterministic multi-token case-insensitive match for `CommandPalette` (`FE2A-B4`). */
export function matchesPaletteQuery(query: string, fields: readonly (string | undefined)[]): boolean {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return true;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = fields.filter(Boolean).join(" ").toLowerCase();
  return tokens.every((tok) => haystack.includes(tok));
}

export function mapWorkspaceThreads(
  rawThreads: readonly WorkspaceThreadSummary[],
  botsById: Map<string, BotRecord>,
): SessionThreadSummary[] {
  const out: SessionThreadSummary[] = rawThreads.map((t) => {
    if (t.scopeKind === "bot" && t.botId) {
      const bot = botsById.get(t.botId);
      const persona = bot ? botRecordToPersona(bot) : MAIN_BRAIN_PERSONA;
      return {
        id: `bot:${t.botId}:${t.conversationId}`,
        title: t.preview || `${bot?.name ?? t.botId} 1v1`,
        scopeKind: "bot",
        spaceId: null,
        botId: t.botId,
        persona,
        conversationId: t.conversationId,
        turnCount: t.turnCount,
        persisted: true,
        turnsLoaded: false,
        turns: [],
        updatedAtMs: t.lastTurnAtMs,
      };
    }
    const botMatch = t.lastSpeaker?.botId ? botsById.get(t.lastSpeaker.botId) : undefined;
    return {
      id: `space:${t.spaceId ?? "global"}:${t.conversationId}`,
      title: t.preview || "未命名对话",
      scopeKind: "space",
      spaceId: t.spaceId,
      botId: botMatch?.id ?? null,
      persona: botMatch ? botRecordToPersona(botMatch) : MAIN_BRAIN_PERSONA,
      conversationId: t.conversationId,
      turnCount: t.turnCount,
      persisted: true,
      turnsLoaded: false,
      turns: [],
      updatedAtMs: t.lastTurnAtMs,
    };
  });
  out.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  return out.slice(0, 30);
}

export function buildPersistedThreads(
  spaceConvs: { spaceId: string; conversations: ConversationSummary[] }[],
  botConvs: { bot: BotRecord; conversations: ConversationSummary[] }[],
  botsById: Map<string, BotRecord>,
): SessionThreadSummary[] {
  const unified: WorkspaceThreadSummary[] = [
    ...spaceConvs.flatMap((sc) =>
      sc.conversations.map((c) => ({ ...c, scopeKind: "space" as const, spaceId: sc.spaceId, botId: null })),
    ),
    ...botConvs.flatMap((bc) =>
      bc.conversations.map((c) => ({ ...c, scopeKind: "bot" as const, spaceId: null, botId: bc.bot.id })),
    ),
  ];
  return mapWorkspaceThreads(unified, botsById);
}

export function mapVaultKeys(
  rawSecrets: readonly DaemonSecretMetadata[],
  spaceNames: Record<string, string>,
): VaultKeyRecord[] {
  const secretMap = new Map<string, VaultKeyRecord>();
  for (const s of rawSecrets) {
    if (s.revoked) continue;
    secretMap.set(s.id, {
      id: s.id,
      name: s.name,
      provider: s.kind || "vault",
      masked: `v${s.version} · 已加密托管`,
      scope: s.spaceId ? (spaceNames[s.spaceId] ?? s.spaceId) : "全局安全箱",
      spaceId: s.spaceId ?? null,
      updatedAt: formatRelativeTime(s.updatedAtMs),
    });
  }
  return [...secretMap.values()];
}

export function mapPairedDevices(
  auditRes: PrivacyAuditResponse | null,
  spaceNames: Record<string, string>,
): PairedDeviceRecord[] {
  return (auditRes?.imeDevices ?? [])
    .filter((d) => !d.revoked)
    .map((d) => ({
      id: d.deviceId,
      name: d.deviceLabel || d.deviceId,
      scope:
        d.allowedSpaceIds.length > 0
          ? `授权空间：${d.allowedSpaceIds.map((id) => spaceNames[id] ?? id).join("、")}`
          : "未绑定空间",
      active: `配对于 ${formatRelativeTime(d.createdAtMs)}`,
    }));
}

export function mapMemoryConflicts(
  rawConflicts: readonly DaemonMemoryConflict[],
  memMap: Map<string, WhiteBoxMemory>,
  spaceNames: Record<string, string>,
): MemoryConflict[] {
  return rawConflicts
    .filter((c) => c.status === "pending")
    .map((c) => {
      const entryA = memMap.get(c.entryAId);
      const entryB = memMap.get(c.entryBId);
      const spName = c.spaceId ? (spaceNames[c.spaceId] ?? c.spaceId) : "全局";
      return {
        id: c.id,
        topic: c.topicKey,
        reason: c.reason,
        existingMemoryId: c.entryAId,
        incomingMemoryId: c.entryBId,
        existing: {
          text: entryA ? `${entryA.title}：${entryA.statement}` : `条目 ${c.entryAId}`,
          source: entryA?.evidence ?? "本地宿主真源",
          space: entryA?.scopeLabel ?? spName,
        },
        incoming: {
          text: entryB ? `${entryB.title}：${entryB.statement}` : c.reason,
          source: entryB?.evidence ?? formatRelativeTime(c.createdAtMs),
          space: entryB?.scopeLabel ?? spName,
        },
      };
    });
}
