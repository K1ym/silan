import type {
  ConversationSummary,
  DaemonMemoryConflict,
  DaemonSecretMetadata,
  PrivacyAuditResponse,
  WorkspaceThreadSummary,
} from "@/api/silanClient";
import { formatRelativeTime } from "@/hooks/daemonMappers";
import { botRecordToPersona } from "@/hooks/storeDefaults";
import {
  MAIN_BRAIN_PERSONA,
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
