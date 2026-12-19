import type { SilanDaemonClient } from "@/api/silanClient";
import type {
  ConversationSummary,
  DaemonEffectSummary,
  DaemonMemoryConflict,
  DaemonSecretMetadata,
  DaemonWorkstream,
  PrivacyAuditResponse,
  ProviderProbeOverview,
  RuntimeModelSettingsResponse,
  SpendSummaryResponse,
} from "@/api/silanTypes";
import type { IncrementalRefreshBatch, SpaceSliceScope } from "@/hooks/daemonIncremental";
import {
  formatRelativeTime,
  mapDaemonCommitment,
  mapDaemonDeliberation,
  mapDaemonMemory,
  mapDaemonNote,
} from "@/hooks/daemonMappers";
import { botRecordToPersona } from "@/hooks/storeDefaults";
import {
  MAIN_BRAIN_PERSONA,
  type BotRecord,
  type MemoryConflict,
  type PairedDeviceRecord,
  type SessionThreadSummary,
  type SpaceCommitment,
  type SpaceDeliberation,
  type SpaceItem,
  type SpaceNote,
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

export function buildPersistedThreads(
  spaceConvs: { spaceId: string; conversations: ConversationSummary[] }[],
  botConvs: { bot: BotRecord; conversations: ConversationSummary[] }[],
  botsById: Map<string, BotRecord>,
): SessionThreadSummary[] {
  const out: SessionThreadSummary[] = [];
  for (const sc of spaceConvs) {
    for (const c of sc.conversations) {
      const botMatch = c.lastSpeaker?.botId ? botsById.get(c.lastSpeaker.botId) : undefined;
      out.push({
        id: `space:${sc.spaceId}:${c.conversationId}`,
        title: c.preview || "未命名对话",
        scopeKind: "space",
        spaceId: sc.spaceId,
        botId: botMatch?.id ?? null,
        persona: botMatch ? botRecordToPersona(botMatch) : MAIN_BRAIN_PERSONA,
        conversationId: c.conversationId,
        turnCount: c.turnCount,
        persisted: true,
        turnsLoaded: false,
        turns: [],
        updatedAtMs: c.lastTurnAtMs,
      });
    }
  }
  for (const bc of botConvs) {
    const persona = botRecordToPersona(bc.bot);
    for (const c of bc.conversations) {
      out.push({
        id: `bot:${bc.bot.id}:${c.conversationId}`,
        title: c.preview || `${bc.bot.name} 1v1`,
        scopeKind: "bot",
        spaceId: null,
        botId: bc.bot.id,
        persona,
        conversationId: c.conversationId,
        turnCount: c.turnCount,
        persisted: true,
        turnsLoaded: false,
        turns: [],
        updatedAtMs: c.lastTurnAtMs,
      });
    }
  }
  out.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  return out.slice(0, 30);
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

function resolveTargetSpaceIds(
  scope: SpaceSliceScope,
  allSpaces: readonly SpaceItem[],
  activeSpaces: readonly SpaceItem[],
  loadedArchivedIds: ReadonlySet<string>,
): string[] {
  const knownSet = new Set(allSpaces.map((s) => s.id));
  if (scope.allActive) {
    const ids = new Set(activeSpaces.map((s) => s.id));
    for (const id of scope.spaceIds) {
      if (loadedArchivedIds.has(id) || (scope.explicit && knownSet.has(id))) ids.add(id);
    }
    return [...ids];
  }
  const activeSet = new Set(activeSpaces.map((s) => s.id));
  return [...scope.spaceIds].filter(
    (id) => activeSet.has(id) || loadedArchivedIds.has(id) || (scope.explicit && knownSet.has(id)),
  );
}

export type IncrementalPatchResult = {
  memories?: WhiteBoxMemory[];
  conflicts?: MemoryConflict[];
  notesPatch?: Record<string, SpaceNote[]>;
  delibsPatch?: Record<string, SpaceDeliberation[]>;
  workstreamsPatch?: Record<string, DaemonWorkstream[]>;
  commitments?: SpaceCommitment[];
  effects?: DaemonEffectSummary[];
  persistedThreads?: SessionThreadSummary[];
  vaultKeys?: VaultKeyRecord[];
  pairedDevices?: PairedDeviceRecord[];
  privacyAudit?: PrivacyAuditResponse | null;
  spendSummary?: SpendSummaryResponse | null;
  providerOverview?: ProviderProbeOverview | null;
  modelSettings?: RuntimeModelSettingsResponse | null;
  clearedErrors: (keyof DaemonSectionErrors)[];
};

export async function fetchIncrementalSlices(
  client: SilanDaemonClient,
  batch: IncrementalRefreshBatch,
  ctx: {
    spaces: readonly SpaceItem[];
    bots: readonly BotRecord[];
    privacyAudit?: PrivacyAuditResponse | null;
    loadedArchivedSpaceIds?: ReadonlySet<string>;
  },
): Promise<IncrementalPatchResult> {
  const out: IncrementalPatchResult = { clearedErrors: [] };
  const activeSpaces = ctx.spaces.filter((s) => s.lifecycleState !== "archived");
  const loadedArchived = ctx.loadedArchivedSpaceIds ?? new Set<string>();
  const spaceNames: Record<string, string> = Object.fromEntries(ctx.spaces.map((s) => [s.id, s.name]));
  const botNames: Record<string, string> = Object.fromEntries(ctx.bots.map((b) => [b.id, b.name]));

  const tasks: Promise<void>[] = [];

  if (batch.slices.has("memories")) {
    tasks.push(
      Promise.all([
        client.listMemories({
          callerMode: "silan_brain",
          allowCrossSpace: true,
          includeArchived: true,
          limit: 200,
        }),
        client.listMemoryConflicts().catch(() => ({ conflicts: [] })),
      ])
        .then(([memRes, conflictsRes]) => {
          const memMap = new Map<string, WhiteBoxMemory>();
          for (const entry of memRes.entries) {
            memMap.set(entry.id, mapDaemonMemory(entry, spaceNames, botNames));
          }
          out.memories = [...memMap.values()];
          out.conflicts = mapMemoryConflicts(conflictsRes.conflicts, memMap, spaceNames);
          out.clearedErrors.push("memories");
        })
        .catch(() => {}),
    );
  }

  if (batch.slices.has("notes")) {
    const ids = resolveTargetSpaceIds(batch.spaceScopes.notes, ctx.spaces, activeSpaces, loadedArchived);
    if (ids.length > 0) {
      tasks.push(
        Promise.all(
          ids.map(async (spId) => {
            const res = await client.listNotes(spId).catch(() => null);
            return res ? ([spId, res.notes.map(mapDaemonNote)] as const) : null;
          }),
        ).then((entries) => {
          const patch: Record<string, SpaceNote[]> = {};
          for (const item of entries) if (item) patch[item[0]] = item[1];
          if (Object.keys(patch).length > 0) out.notesPatch = patch;
        }),
      );
    }
  }

  if (batch.slices.has("deliberations")) {
    const ids = resolveTargetSpaceIds(batch.spaceScopes.deliberations, ctx.spaces, activeSpaces, loadedArchived);
    if (ids.length > 0) {
      tasks.push(
        Promise.all(
          ids.map(async (spId) => {
            const res = await client.listDeliberations(spId).catch(() => null);
            return res ? ([spId, res.deliberations.map(mapDaemonDeliberation)] as const) : null;
          }),
        ).then((entries) => {
          const patch: Record<string, SpaceDeliberation[]> = {};
          for (const item of entries) if (item) patch[item[0]] = item[1];
          if (Object.keys(patch).length > 0) out.delibsPatch = patch;
        }),
      );
    }
  }

  if (batch.slices.has("workstreams")) {
    const ids = resolveTargetSpaceIds(batch.spaceScopes.workstreams, ctx.spaces, activeSpaces, loadedArchived);
    if (ids.length > 0) {
      tasks.push(
        Promise.all(
          ids.map(async (spId) => {
            const res = await client.listWorkstreams(spId, true).catch(() => null);
            return res ? ([spId, res.workstreams] as const) : null;
          }),
        ).then((entries) => {
          const patch: Record<string, DaemonWorkstream[]> = {};
          for (const item of entries) if (item) patch[item[0]] = item[1];
          if (Object.keys(patch).length > 0) out.workstreamsPatch = patch;
        }),
      );
    }
  }

  if (batch.slices.has("commitments")) {
    tasks.push(
      client
        .listCommitments()
        .then((res) => {
          out.commitments = res.commitments.map(mapDaemonCommitment);
          out.clearedErrors.push("commitments");
        })
        .catch(() => {}),
    );
  }

  if (batch.slices.has("effects")) {
    tasks.push(
      client
        .listEffects({ limit: 50 })
        .then((res) => {
          out.effects = res.effects;
          out.clearedErrors.push("effects");
        })
        .catch(() => {}),
    );
  }

  if (batch.slices.has("threads")) {
    tasks.push(
      (async () => {
        const botsById = new Map(ctx.bots.map((b) => [b.id, b]));
        const [spaceConvs, botConvs] = await Promise.all([
          Promise.all(
            activeSpaces.map(async (sp) => {
              const r = await client
                .listSpaceConversations(sp.id)
                .catch(() => ({ spaceId: sp.id, conversations: [] as ConversationSummary[] }));
              return { spaceId: sp.id, conversations: r.conversations };
            }),
          ),
          Promise.all(
            ctx.bots
              .filter((b) => !b.isMainBrain && b.lifecycleState !== "archived")
              .map(async (bot) => {
                const r = await client
                  .listBotConversations(bot.id)
                  .catch(() => ({ botId: bot.id, conversations: [] as ConversationSummary[] }));
                return { bot, conversations: r.conversations };
              }),
          ),
        ]);
        out.persistedThreads = buildPersistedThreads(spaceConvs, botConvs, botsById);
      })(),
    );
  }

  if (batch.slices.has("secrets")) {
    // Include ALL non-shredded spaces (active + archived) so secrets in archived spaces remain visible & revocable
    tasks.push(
      Promise.all([
        client.listSecrets().catch(() => ({ secrets: [] })),
        ...ctx.spaces.map((sp) => client.listSecrets(sp.id).catch(() => ({ secrets: [] }))),
      ]).then((groups) => {
        out.vaultKeys = mapVaultKeys(groups.flatMap((g) => g.secrets), spaceNames);
      }),
    );
  }

  if (batch.slices.has("privacy")) {
    tasks.push(
      client
        .getPrivacyAudit(40)
        .then((auditRes) => {
          out.privacyAudit = auditRes;
          out.pairedDevices = mapPairedDevices(auditRes, spaceNames);
          out.clearedErrors.push("privacy");
        })
        .catch(() => {}),
    );
  }

  if (batch.slices.has("spend")) {
    tasks.push(
      client
        .getSpendSummary()
        .then((res) => {
          out.spendSummary = res ?? (out.privacyAudit ?? ctx.privacyAudit)?.spend ?? null;
          out.clearedErrors.push("spend");
        })
        .catch(() => {
          const fallback = (out.privacyAudit ?? ctx.privacyAudit)?.spend;
          if (fallback) out.spendSummary = fallback;
        }),
    );
  }

  if (batch.slices.has("providers")) {
    tasks.push(
      client
        .probeProviders()
        .then((res) => {
          out.providerOverview = res;
          out.clearedErrors.push("providers");
        })
        .catch(() => {}),
    );
  }

  if (batch.slices.has("modelSettings")) {
    tasks.push(
      client
        .getModelSettings()
        .then((res) => {
          out.modelSettings = res;
          out.clearedErrors.push("modelSettings");
        })
        .catch(() => {}),
    );
  }

  await Promise.all(tasks);
  return out;
}
