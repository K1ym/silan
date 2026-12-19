/**
 * Slim v0.4 Bootstrap Hydration & Lifecycle Actions (`apps/web/src/hooks/daemonHydrate.ts`):
 * - Retires the legacy 54-request fan-out in favor of single-round-trip
 *   `GET /api/workspace/bootstrap?includeArchived=true&includeFiles=false`.
 * - Preserves exported `DaemonSectionErrors` type for untouched Phase 1 UI components.
 */

import { SilanApiError, type SilanDaemonClient, type WorkspaceBootstrapResponse } from "@/api/silanClient";
import type {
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
  mapDaemonBot,
  mapDaemonCommitment,
  mapDaemonDeliberation,
  mapDaemonMemory,
  mapDaemonNote,
  mapDaemonSpace,
} from "@/hooks/daemonMappers";
import {
  mapMemoryConflicts,
  mapVaultKeys,
  mapWorkspaceThreads,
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
  | { state: "ready"; snapshot: HydratedDaemonSnapshot; clearedStaleSpaceId: boolean }
  | { state: "unauthenticated"; version: string }
  | { state: "denied"; error: string }
  | { state: "offline"; error: string }
  | { state: "error"; error: string };

export function mapBootstrapToSnapshot(
  bootstrap: WorkspaceBootstrapResponse,
  mainBrainBot: BotRecord,
): HydratedDaemonSnapshot {
  const spaces = bootstrap.spaces.map(mapDaemonSpace);
  const spaceNames: Record<string, string> = Object.fromEntries(spaces.map((s) => [s.id, s.name]));
  const mountedByBot: Record<string, string[]> = Object.fromEntries(
    bootstrap.bots.map((b) => [b.id, b.mountedSpaceIds ?? []]),
  );
  const botNames: Record<string, string> = {};
  const mappedBots = bootstrap.bots.map((db) => {
    botNames[db.id] = db.name;
    return mapDaemonBot(db, mountedByBot);
  });
  const activeSpaceIds = spaces.filter((s) => s.lifecycleState !== "archived").map((s) => s.id);
  const bots: BotRecord[] = [{ ...mainBrainBot, activeSpaceIds }, ...mappedBots];
  const botsById = new Map(bots.map((b) => [b.id, b]));

  const notesBySpace: Record<string, SpaceNote[]> = {};
  const delibsBySpace: Record<string, SpaceDeliberation[]> = {};
  const spaceBotsBySpace: Record<string, DaemonSpaceBot[]> = {};
  const workstreamsBySpace: Record<string, DaemonWorkstream[]> = {};
  const memMap = new Map<string, WhiteBoxMemory>();

  const snap = bootstrap.activeSpaceSnapshot;
  if (snap) {
    const sid = snap.space.id;
    notesBySpace[sid] = snap.notes.map(mapDaemonNote);
    delibsBySpace[sid] = snap.deliberations.map(mapDaemonDeliberation);
    spaceBotsBySpace[sid] = snap.spaceBots;
    workstreamsBySpace[sid] = snap.workstreams;
    for (const entry of snap.memories.entries) {
      memMap.set(entry.id, mapDaemonMemory(entry, spaceNames, botNames));
    }
  }

  return {
    version: bootstrap.health.version,
    authSession: {
      principal: bootstrap.session.principal,
      isHuman: bootstrap.session.isHuman,
      spaceId: bootstrap.session.spaceId,
    },
    spaces,
    notesBySpace,
    delibsBySpace,
    spaceBotsBySpace,
    workstreamsBySpace,
    bots,
    memories: [...memMap.values()],
    conflicts: mapMemoryConflicts(bootstrap.notifications.pendingConflicts, memMap, spaceNames),
    commitments: bootstrap.commitments.items.map(mapDaemonCommitment),
    effects: bootstrap.approvals.items,
    persistedThreads: mapWorkspaceThreads(bootstrap.recentThreads, botsById),
    vaultKeys: mapVaultKeys(bootstrap.vaultSummary.activeSecrets, spaceNames),
    pairedDevices: [],
    audit: null,
    spendSummary: bootstrap.spend,
    providerOverview: null,
    modelSettings: bootstrap.modelSettings,
    sectionErrors: {},
  };
}

export async function hydrateFromDaemon(
  client: Pick<SilanDaemonClient, "getWorkspaceBootstrap" | "health" | "getCursor" | "setCursor">,
  mainBrainBot: BotRecord,
  opts?: { activeSpaceId?: string | null; includeFiles?: boolean },
): Promise<HydrateOutcome> {
  try {
    const res = await client.getWorkspaceBootstrap({
      includeArchived: true,
      activeSpaceId: opts?.activeSpaceId ?? null,
      includeFiles: opts?.includeFiles ?? false,
    });
    if (typeof client.setCursor === "function" && res.data.cursor !== client.getCursor?.()) {
      client.setCursor(res.data.cursor);
    }
    return {
      state: "ready",
      snapshot: mapBootstrapToSnapshot(res.data, mainBrainBot),
      clearedStaleSpaceId: res.clearedStaleSpaceId,
    };
  } catch (err) {
    if (err instanceof SilanApiError && (err.status === 401 || err.status === 403)) {
      const health = await client.health().catch(() => null);
      return { state: "unauthenticated", version: health?.version ?? "0.4.0" };
    }
    if (err instanceof SilanApiError) {
      return { state: "error", error: `读取工作区失败（${err.status} ${err.code}）` };
    }
    return {
      state: "offline",
      error: err instanceof Error ? err.message : "无法连接到本地 Silan 宿主",
    };
  }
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
      return { ok: true, message: `已归档降权空间（同步降权 ${res.archivedMemories?.affectedCount ?? 0} 条记忆，随时可唤醒）` };
    }
    const res = await client.wakeSpace(spaceId, "用户按需唤醒空间");
    await refresh();
    return { ok: true, message: `已唤醒空间（恢复 ${res.wokenMemories?.affectedCount ?? 0} 条关联记忆）` };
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
      return {
        ok: true,
        message: `已归档降权 Bot（私有舱 ${res.archivedMemories?.affectedCount ?? 0} 条与空间舱 ${res.archivedBotInSpaceCount ?? 0} 条记忆同步降权，随时可唤醒）`,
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
