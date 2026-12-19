import { SilanApiError, type SilanDaemonClient } from "@/api/silanClient";
import type {
  ConversationSummary,
  DaemonEffectSummary,
  DaemonSpaceBot,
  DaemonWorkstream,
  LifecycleState,
  PrivacyAuditResponse,
  ProviderProbeOverview,
  RuntimeModelSettingsResponse,
  SpendSummaryResponse,
} from "@/api/silanTypes";
import {
  buildMountedSpacesIndex,
  mapDaemonBot,
  mapDaemonCommitment,
  mapDaemonDeliberation,
  mapDaemonMemory,
  mapDaemonNote,
  mapDaemonSpace,
} from "@/hooks/daemonMappers";
import {
  buildPersistedThreads,
  mapMemoryConflicts,
  mapPairedDevices,
  mapVaultKeys,
  type DaemonSectionErrors,
} from "@/hooks/daemonSlices";
import type {
  AuthSessionInfo,
  BotRecord,
  MemoryConflict,
  PairedDeviceRecord,
  SessionThreadSummary,
  SpaceCommitment,
  SpaceDeliberation,
  SpaceItem,
  SpaceNote,
  VaultKeyRecord,
  WhiteBoxMemory,
} from "@/types/domain";

export type { DaemonSectionErrors };

export type HydratedDaemonSnapshot = {
  version: string;
  authSession: AuthSessionInfo;
  spaces: SpaceItem[];
  notesBySpace: Record<string, SpaceNote[]>;
  delibsBySpace: Record<string, SpaceDeliberation[]>;
  spaceBotsBySpace: Record<string, DaemonSpaceBot[]>;
  workstreamsBySpace: Record<string, DaemonWorkstream[]>;
  bots: BotRecord[];
  memories: WhiteBoxMemory[];
  conflicts: MemoryConflict[];
  commitments: SpaceCommitment[];
  effects: DaemonEffectSummary[];
  persistedThreads: SessionThreadSummary[];
  vaultKeys: VaultKeyRecord[];
  pairedDevices: PairedDeviceRecord[];
  audit: PrivacyAuditResponse | null;
  spendSummary: SpendSummaryResponse | null;
  providerOverview: ProviderProbeOverview | null;
  modelSettings: RuntimeModelSettingsResponse | null;
  sectionErrors: DaemonSectionErrors;
};

export type HydrateOutcome =
  | { state: "ready"; snapshot: HydratedDaemonSnapshot }
  | { state: "unauthenticated"; version: string }
  | { state: "denied"; error: string }
  | { state: "offline"; error: string }
  | { state: "error"; error: string };

export async function hydrateFromDaemon(
  client: SilanDaemonClient,
  mainBrainBot: BotRecord,
  opts?: { loadedArchivedSpaceIds?: ReadonlySet<string> },
): Promise<HydrateOutcome> {
  let health;
  try {
    health = await client.health();
    if (!health.ok) return { state: "error", error: "本地宿主未就绪" };
  } catch (err) {
    return {
      state: "offline",
      error: err instanceof Error ? err.message : "无法连接到本地 Silan 宿主",
    };
  }

  let authSession: AuthSessionInfo = { principal: "human", isHuman: true, spaceId: null };
  try {
    const sess = await client.getAuthSession();
    if (!sess.authenticated) {
      return { state: "unauthenticated", version: health.version };
    }
    authSession = {
      principal: sess.principal,
      isHuman: sess.isHuman,
      spaceId: sess.spaceId,
    };
  } catch (err) {
    if (err instanceof SilanApiError && err.status !== 404) {
      return { state: "error", error: `会话检查失败（${err.status} ${err.code}）` };
    }
  }

  // B-3: Read pre-hydrate event cursor BEFORE fetching slices so WS resumes without
  // replaying old history, never misses mid-hydrate mutations, and heals cursor rollback after backup.restored.
  if (typeof client.getLatestEventCursor === "function" && typeof client.setCursor === "function") {
    const preHydrateCursor = await client.getLatestEventCursor().catch(() => null);
    if (preHydrateCursor !== null) {
      const currentCursor = typeof client.getCursor === "function" ? client.getCursor() : 0;
      if (currentCursor === 0 || preHydrateCursor < currentCursor || preHydrateCursor > currentCursor) {
        client.setCursor(preHydrateCursor);
      }
    }
  }

  let spacesRes;
  let botsRes;
  try {
    [spacesRes, botsRes] = await Promise.all([client.listSpaces(true), client.listBots(true)]);
  } catch (err) {
    if (err instanceof SilanApiError && (err.status === 401 || err.status === 403)) {
      return { state: "unauthenticated", version: health.version };
    }
    return { state: "error", error: err instanceof Error ? err.message : "读取宿主基础数据失败" };
  }

  const sectionErrors: DaemonSectionErrors = {};
  const captureErr = (key: keyof DaemonSectionErrors) => (err: unknown) => {
    sectionErrors[key] =
      err instanceof SilanApiError
        ? `HTTP ${err.status} (${err.code})`
        : err instanceof Error
          ? err.message
          : "读取失败";
    return null;
  };

  const [
    memPageRes,
    conflictsRes,
    commitsRes,
    effectsRes,
    globalSecretsRes,
    auditRes,
    spendRes,
    providerRes,
    modelSettingsRes,
  ] = await Promise.all([
    client
      .listMemories({ callerMode: "silan_brain", allowCrossSpace: true, includeArchived: true, limit: 200 })
      .catch(captureErr("memories")),
    client.listMemoryConflicts().catch(() => ({ conflicts: [] })),
    client.listCommitments().catch((err) => {
      captureErr("commitments")(err);
      return { commitments: [] };
    }),
    client.listEffects({ limit: 50 }).catch((err) => {
      captureErr("effects")(err);
      return { effects: [] };
    }),
    client.listSecrets().catch(() => ({ secrets: [] })),
    client.getPrivacyAudit(40).catch(captureErr("privacy")),
    client.getSpendSummary().catch(captureErr("spend")),
    client.probeProviders().catch(captureErr("providers")),
    client.getModelSettings().catch(captureErr("modelSettings")),
  ]);

  const activeRawSpaces = spacesRes.spaces.filter((s) => s.lifecycleState !== "archived");
  const spaceDetails = await Promise.all(
    spacesRes.spaces.map(async (ds) => {
      // B-4 / R2-B3: Keep archived spaces lazy unless already opened on demand;
      // always fetch secrets so unshredded archived credentials stay visible & revocable in Vault.
      if (ds.lifecycleState === "archived") {
        if (opts?.loadedArchivedSpaceIds?.has(ds.id)) {
          const [notesR, delibsR, spSecretsR] = await Promise.all([
            client.listNotes(ds.id).catch(() => ({ notes: [] })),
            client.listDeliberations(ds.id).catch(() => ({ deliberations: [] })),
            client.listSecrets(ds.id).catch(() => ({ secrets: [] })),
          ]);
          return {
            ds,
            notes: notesR.notes.map(mapDaemonNote),
            delibs: delibsR.deliberations.map(mapDaemonDeliberation),
            spaceBots: [] as DaemonSpaceBot[],
            workstreams: [] as DaemonWorkstream[],
            secrets: spSecretsR.secrets,
            conversations: [] as ConversationSummary[],
          };
        }
        const spSecretsR = await client.listSecrets(ds.id).catch(() => ({ secrets: [] }));
        return {
          ds,
          notes: [] as SpaceNote[],
          delibs: [] as SpaceDeliberation[],
          spaceBots: [] as DaemonSpaceBot[],
          workstreams: [] as DaemonWorkstream[],
          secrets: spSecretsR.secrets,
          conversations: [] as ConversationSummary[],
        };
      }
      const [notesR, delibsR, sbR, wsR, spSecretsR, convsR] = await Promise.all([
        client.listNotes(ds.id).catch(() => ({ notes: [] })),
        client.listDeliberations(ds.id).catch(() => ({ deliberations: [] })),
        client.listSpaceBots(ds.id).catch(() => ({ spaceBots: [] })),
        client.listWorkstreams(ds.id, true).catch(() => ({ workstreams: [] })),
        client.listSecrets(ds.id).catch(() => ({ secrets: [] })),
        client.listSpaceConversations(ds.id).catch(() => ({ spaceId: ds.id, conversations: [] })),
      ]);
      return {
        ds,
        notes: notesR.notes.map(mapDaemonNote),
        delibs: delibsR.deliberations.map(mapDaemonDeliberation),
        spaceBots: sbR.spaceBots,
        workstreams: wsR.workstreams,
        secrets: spSecretsR.secrets,
        conversations: convsR.conversations,
      };
    }),
  );

  const spaces: SpaceItem[] = [];
  const spaceNames: Record<string, string> = {};
  const notesBySpace: Record<string, SpaceNote[]> = {};
  const delibsBySpace: Record<string, SpaceDeliberation[]> = {};
  const spaceBotsBySpace: Record<string, DaemonSpaceBot[]> = {};
  const workstreamsBySpace: Record<string, DaemonWorkstream[]> = {};

  for (const item of spaceDetails) {
    const sp = mapDaemonSpace(item.ds);
    spaces.push(sp);
    spaceNames[sp.id] = sp.name;
    notesBySpace[sp.id] = item.notes;
    delibsBySpace[sp.id] = item.delibs;
    spaceBotsBySpace[sp.id] = item.spaceBots;
    workstreamsBySpace[sp.id] = item.workstreams;
  }

  const mountedByBot = buildMountedSpacesIndex(spaceBotsBySpace);
  const botNames: Record<string, string> = {};
  const mappedBots = botsRes.bots.map((db) => {
    botNames[db.id] = db.name;
    return mapDaemonBot(db, mountedByBot);
  });
  const bots: BotRecord[] = [
    { ...mainBrainBot, activeSpaceIds: activeRawSpaces.map((s) => s.id) },
    ...mappedBots,
  ];
  const botsById = new Map(bots.map((b) => [b.id, b]));

  const botConvs = await Promise.all(
    mappedBots
      .filter((b) => b.lifecycleState !== "archived")
      .map(async (bot) => {
        const res = await client
          .listBotConversations(bot.id)
          .catch(() => ({ botId: bot.id, conversations: [] as ConversationSummary[] }));
        return { bot, conversations: res.conversations };
      }),
  );

  const persistedThreads = buildPersistedThreads(
    spaceDetails.map((d) => ({ spaceId: d.ds.id, conversations: d.conversations })),
    botConvs,
    botsById,
  );

  const memMap = new Map<string, WhiteBoxMemory>();
  if (memPageRes) {
    for (const entry of memPageRes.entries) {
      memMap.set(entry.id, mapDaemonMemory(entry, spaceNames, botNames));
    }
  }

  const vaultKeys = mapVaultKeys(
    [...globalSecretsRes.secrets, ...spaceDetails.flatMap((d) => d.secrets)],
    spaceNames,
  );
  const pairedDevices = mapPairedDevices(auditRes, spaceNames);
  const conflicts = mapMemoryConflicts(conflictsRes.conflicts, memMap, spaceNames);

  return {
    state: "ready",
    snapshot: {
      version: health.version,
      authSession,
      spaces,
      notesBySpace,
      delibsBySpace,
      spaceBotsBySpace,
      workstreamsBySpace,
      bots,
      memories: [...memMap.values()],
      conflicts,
      commitments: commitsRes.commitments.map(mapDaemonCommitment),
      effects: effectsRes.effects,
      persistedThreads,
      vaultKeys,
      pairedDevices,
      audit: auditRes,
      spendSummary: spendRes ?? auditRes?.spend ?? null,
      providerOverview: providerRes,
      modelSettings: modelSettingsRes,
      sectionErrors,
    },
  };
}

export async function submitLiveSpaceLifecycle(
  client: SilanDaemonClient,
  spaceId: string,
  next: LifecycleState,
  refresh: () => Promise<boolean>,
): Promise<{ ok: boolean; message: string }> {
  try {
    if (next === "archived") {
      const res = await client.archiveSpace(spaceId, "用户从空间目录归档降权");
      await refresh();
      const count = res.archivedMemories?.affectedCount ?? 0;
      return { ok: true, message: `已归档降权空间（同步降权 ${count} 条记忆，随时可唤醒）` };
    }
    const res = await client.wakeSpace(spaceId, "用户按需唤醒空间");
    await refresh();
    const count = res.wokenMemories?.affectedCount ?? 0;
    return { ok: true, message: `已唤醒空间（恢复 ${count} 条关联记忆）` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "空间状态切换失败" };
  }
}

export async function submitLiveBotLifecycle(
  client: SilanDaemonClient,
  botId: string,
  next: LifecycleState,
  refresh: () => Promise<boolean>,
): Promise<{ ok: boolean; message: string }> {
  try {
    if (next === "archived") {
      const res = await client.archiveBot(botId, "用户归档降权 Bot");
      await refresh();
      const privCount = res.archivedMemories?.affectedCount ?? 0;
      const spCount = res.archivedBotInSpaceCount ?? 0;
      return {
        ok: true,
        message: `已归档降权 Bot（私有舱 ${privCount} 条与空间舱 ${spCount} 条记忆同步降权，随时可唤醒）`,
      };
    }
    const res = await client.wakeBot(botId, "用户按需唤醒 Bot");
    await refresh();
    const total = (res.wokenMemories?.affectedCount ?? 0) + (res.wokenBotInSpaceCount ?? 0);
    return { ok: true, message: `已唤醒 Bot（恢复 ${total} 条关联记忆）` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "Bot 状态切换失败" };
  }
}
