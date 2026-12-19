import type { SilanDaemonClient } from "@/api/silanClient";
import type {
  ConversationSummary,
  DaemonEffectSummary,
  DaemonEventFrame,
  PrivacyAuditResponse,
  ProviderProbeOverview,
  RuntimeModelSettingsResponse,
  SpendSummaryResponse,
} from "@/api/silanTypes";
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

export type RefreshSlice =
  | "memories"
  | "notes"
  | "deliberations"
  | "commitments"
  | "effects"
  | "threads"
  | "secrets"
  | "privacy"
  | "spend"
  | "providers"
  | "modelSettings"
  | "full";

export type IncrementalRefreshBatch = {
  slices: Set<RefreshSlice>;
  spaceIds: Set<string>;
};

export function createEmptyBatch(): IncrementalRefreshBatch {
  return { slices: new Set(), spaceIds: new Set() };
}

/**
 * Maps a single live daemon WS event frame to the minimal state slices that need re-fetching,
 * eliminating full-store HTTP storms (`11 + 6*N + M` requests) during WS event bursts.
 */
export function classifyDaemonEvent(ev: DaemonEventFrame): RefreshSlice[] {
  const t = ev.type;
  if (
    t === "daemon.started" ||
    t === "secret.scan_blocked" ||
    t === "backup.exported" ||
    t === "backup.open_exported" ||
    t === "clip.created"
  ) {
    return [];
  }
  if (t.startsWith("memory.") || t === "provenance.linked") {
    return ["memories"];
  }
  if (t.startsWith("note.") || t.startsWith("margin_note.")) {
    return ["notes"];
  }
  if (t.startsWith("commitment.")) {
    return ["commitments"];
  }
  if (t.startsWith("effect.")) {
    return ["effects"];
  }
  if (t.startsWith("synthesis.") || t.startsWith("tension.") || t.startsWith("preference.")) {
    return ["deliberations"];
  }
  if (t === "runtime.turn" || t === "runtime.reflected" || t === "playbook.executed") {
    return ["threads", "spend", "memories"];
  }
  if (t === "conversation.deleted") {
    return ["threads"];
  }
  if (t === "settings.model_updated") {
    return ["modelSettings", "providers"];
  }
  if (t.startsWith("secret.")) {
    return ["secrets", "providers"];
  }
  if (t.startsWith("ime.")) {
    return ["privacy"];
  }
  if (t === "compartment.shredded" || t === "backup.restored" || t.startsWith("hold.")) {
    return ["full"];
  }
  // Safe fallback for any unrecognized future event type
  return ["full"];
}

export function accumulateDaemonEvent(batch: IncrementalRefreshBatch, ev: DaemonEventFrame): void {
  const slices = classifyDaemonEvent(ev);
  for (const s of slices) batch.slices.add(s);
  if (ev.spaceId) batch.spaceIds.add(ev.spaceId);
}

/**
 * Shallow-or-JSON equality check used to avoid replacing React state references
 * when a fetched slice is structurally identical to current state.
 */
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

export function mergeMapIfChanged<T>(
  patch: Record<string, T>,
): (cur: Record<string, T>) => Record<string, T> {
  return (cur) => {
    const merged = { ...cur, ...patch };
    return sameJsonValue(cur, merged) ? cur : merged;
  };
}

export type IncrementalPatchResult = {
  memories?: WhiteBoxMemory[];
  conflicts?: MemoryConflict[];
  notesPatch?: Record<string, SpaceNote[]>;
  delibsPatch?: Record<string, SpaceDeliberation[]>;
  commitments?: SpaceCommitment[];
  effects?: DaemonEffectSummary[];
  persistedThreads?: SessionThreadSummary[];
  vaultKeys?: VaultKeyRecord[];
  pairedDevices?: PairedDeviceRecord[];
  privacyAudit?: PrivacyAuditResponse | null;
  spendSummary?: SpendSummaryResponse | null;
  providerOverview?: ProviderProbeOverview | null;
  modelSettings?: RuntimeModelSettingsResponse | null;
};

export async function fetchIncrementalSlices(
  client: SilanDaemonClient,
  batch: IncrementalRefreshBatch,
  ctx: {
    spaces: readonly SpaceItem[];
    bots: readonly BotRecord[];
  },
): Promise<IncrementalPatchResult> {
  const out: IncrementalPatchResult = {};
  const activeSpaces = ctx.spaces.filter((s) => s.lifecycleState !== "archived");
  const spaceNames: Record<string, string> = Object.fromEntries(ctx.spaces.map((s) => [s.id, s.name]));
  const botNames: Record<string, string> = Object.fromEntries(ctx.bots.map((b) => [b.id, b.name]));
  const targetSpaceIds =
    batch.spaceIds.size > 0
      ? [...batch.spaceIds].filter((id) => activeSpaces.some((s) => s.id === id))
      : activeSpaces.map((s) => s.id);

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
          out.conflicts = conflictsRes.conflicts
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
        })
        .catch(() => {}),
    );
  }

  if (batch.slices.has("notes") && targetSpaceIds.length > 0) {
    tasks.push(
      Promise.all(
        targetSpaceIds.map(async (spId) => {
          const res = await client.listNotes(spId).catch(() => null);
          return res ? ([spId, res.notes.map(mapDaemonNote)] as const) : null;
        }),
      ).then((entries) => {
        const patch: Record<string, SpaceNote[]> = {};
        for (const item of entries) {
          if (item) patch[item[0]] = item[1];
        }
        if (Object.keys(patch).length > 0) out.notesPatch = patch;
      }),
    );
  }

  if (batch.slices.has("deliberations") && targetSpaceIds.length > 0) {
    tasks.push(
      Promise.all(
        targetSpaceIds.map(async (spId) => {
          const res = await client.listDeliberations(spId).catch(() => null);
          return res ? ([spId, res.deliberations.map(mapDaemonDeliberation)] as const) : null;
        }),
      ).then((entries) => {
        const patch: Record<string, SpaceDeliberation[]> = {};
        for (const item of entries) {
          if (item) patch[item[0]] = item[1];
        }
        if (Object.keys(patch).length > 0) out.delibsPatch = patch;
      }),
    );
  }

  if (batch.slices.has("commitments")) {
    tasks.push(
      client
        .listCommitments()
        .then((res) => {
          out.commitments = res.commitments.map(mapDaemonCommitment);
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
        const merged: SessionThreadSummary[] = [];
        for (const sc of spaceConvs) {
          for (const c of sc.conversations) {
            const botMatch = c.lastSpeaker?.botId ? botsById.get(c.lastSpeaker.botId) : undefined;
            merged.push({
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
            merged.push({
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
        merged.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
        out.persistedThreads = merged.slice(0, 30);
      })(),
    );
  }

  if (batch.slices.has("secrets")) {
    tasks.push(
      Promise.all([
        client.listSecrets().catch(() => ({ secrets: [] })),
        ...activeSpaces.map((sp) => client.listSecrets(sp.id).catch(() => ({ secrets: [] }))),
      ]).then((groups) => {
        const secretMap = new Map<string, VaultKeyRecord>();
        for (const g of groups) {
          for (const s of g.secrets) {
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
        }
        out.vaultKeys = [...secretMap.values()];
      }),
    );
  }

  if (batch.slices.has("privacy")) {
    tasks.push(
      client
        .getPrivacyAudit(40)
        .then((auditRes) => {
          out.privacyAudit = auditRes;
          out.pairedDevices = (auditRes.imeDevices ?? [])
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
        })
        .catch(() => {}),
    );
  }

  if (batch.slices.has("spend")) {
    tasks.push(
      client
        .getSpendSummary()
        .then((res) => {
          out.spendSummary = res;
        })
        .catch(() => {}),
    );
  }

  if (batch.slices.has("providers")) {
    tasks.push(
      client
        .probeProviders()
        .then((res) => {
          out.providerOverview = res;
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
        })
        .catch(() => {}),
    );
  }

  await Promise.all(tasks);
  return out;
}
