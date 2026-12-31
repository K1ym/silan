import type { Hono } from "hono";
import type { DaemonEvent } from "../../../../packages/contracts/src/index.ts";
import { getRequestRemoteAddress } from "../http-bridge.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { collectLiveMemoryExclusions } from "../runtime/bot-turn.ts";
import { listSharedSpaceCompartmentIds } from "../security/shared-space-policy.ts";
import {
  CreateFeedbackBundleBodySchema,
  DaemonDiagnosticsBuffer,
  DesktopBootstrapTokenStore,
  FeedbackBundleError,
  isStrictDesktopLoopbackRequest,
  writeFeedbackBundle,
  type WriteFeedbackBundleResult,
} from "../services/diagnostics-buffer.ts";
import { listVisibleRing0Effects } from "../stores/effects.ts";
import type {
  AuthSecurityDeps,
  CognitionRuntimeDeps,
  DaemonVariables,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
  S2Deps,
} from "../types.ts";
import { isUnrestrictedHuman, parseJsonBody } from "./helpers.ts";

export interface SystemLockedEventPayload { readonly locked: true; readonly lockEpoch: number; readonly lockedAtMs: number; }

export interface SystemLockedWsEvent {
  readonly cursor: number; readonly type: "system.locked"; readonly spaceId: null;
  readonly authorityEpoch: number; readonly timestampMs: number; readonly payload: SystemLockedEventPayload;
}

export interface SystemDesktopWsBroadcaster {
  broadcast(event: DaemonEvent): void;
  broadcastSystemEvent?(event: SystemLockedWsEvent): void;
  getLatestMonotonicCursor?(): number;
}

export type SystemDesktopRouteDeps = Pick<RouteStorageCoreDeps, "dataDir" | "kernel" | "store" | "nowMs"> &
  Partial<Pick<RouteStorageCoreDeps, "envelopeStore" | "startupReport" | "requestControlledShutdown">> &
  Pick<AuthSecurityDeps, "kekManager"> &
  Partial<Pick<AuthSecurityDeps, "redactor" | "scanner" | "localTokenController">> &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "commitmentStore"> &
  Partial<Pick<RouteMemoryWikiDeps, "backgroundCognitionBudgetStore">> &
  Partial<Pick<CognitionRuntimeDeps, "activeIsolatedRunAborts" | "activeCollaborationAborts">> &
  Pick<S2Deps, "activeS2RunAborts"> & Partial<Pick<S2Deps, "authorizationMode" | "enableDetachedRuns">> & {
    readonly wsHub?: SystemDesktopWsBroadcaster;
  };

export interface SystemDesktopRouteOptions {
  readonly wsHub?: SystemDesktopWsBroadcaster;
  readonly desktopBootstrapStore?: DesktopBootstrapTokenStore;
  readonly diagnosticsBuffer?: DaemonDiagnosticsBuffer;
  readonly daemonVersion?: string;
}

export interface SystemLockResponse { readonly ok: true; readonly locked: true; readonly lockEpoch: number; readonly lockedAtMs: number; }
export interface SystemTraySummaryResponse {
  readonly ok: true; readonly status: "running"; readonly locked: boolean;
  readonly authorizationMode: string; readonly enableDetachedRuns: boolean;
  readonly pendingApprovalsCount: number; readonly activeBackgroundRunsCount: number;
  readonly todayPendingCount: number; readonly timestampMs: number;
}
export interface DesktopBootstrapMintResponse {
  readonly ok: true;
  readonly token: string;
  readonly expiresAtMs: number;
}
export interface SystemShutdownResponse {
  readonly ok: true;
  readonly shuttingDown: true;
}
export interface LocalTokenStatusResponse {
  readonly ok: true;
  readonly configured: boolean;
  readonly token: string | null;
  readonly maskedToken: string | null;
  readonly updatedAtMs: number | null;
  readonly rotatable: boolean;
}
export interface LocalTokenRotateResponse {
  readonly ok: true;
  readonly configured: true;
  readonly token: string;
  readonly maskedToken: string;
  readonly updatedAtMs: number;
  readonly rotatable: true;
}
export interface CoverGalleryItem {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly imageUrl: string;
  readonly previewGradient: string;
}
export interface CoverGalleryResponse {
  readonly covers: readonly CoverGalleryItem[];
}
export type { WriteFeedbackBundleResult };

export const DEFAULT_COVER_GALLERY_BASE_URL = "https://silan.io/covers";

const CURATED_COVER_GALLERY_META: ReadonlyArray<{
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly previewGradient: string;
}> = [
  {
    id: "storm-cobalt",
    title: "加利利海上的风暴",
    subtitle: "伦勃朗 · 1633 · 钴蓝",
    previewGradient: "linear-gradient(135deg, #12151F 0%, #123EC2 54%, #366DC2 100%)",
  },
  {
    id: "collab-cobalt",
    title: "触碰与勿忘我",
    subtitle: "Silan · 丝绒钴蓝",
    previewGradient: "linear-gradient(135deg, #0E319E 0%, #164CE0 52%, #88CAFF 100%)",
  },
  {
    id: "memory-cobalt",
    title: "勿忘我花落",
    subtitle: "Silan · 丝绒钴蓝",
    previewGradient: "linear-gradient(135deg, #171B26 0%, #164CE0 58%, #D6EBFF 100%)",
  },
  {
    id: "hero-cobalt",
    title: "钴蓝圣女与勿忘我",
    subtitle: "维拉斯开兹 · 1645",
    previewGradient: "linear-gradient(135deg, #12151F 0%, #0E319E 48%, #2F6BFF 100%)",
  },
  {
    id: "sainte-adresse",
    title: "圣阿德雷斯花园",
    subtitle: "莫奈 · 1867",
    previewGradient: "linear-gradient(135deg, #1E3F7A 0%, #4A7EC7 52%, #EBF1FF 100%)",
  },
  {
    id: "vantage",
    title: "观海胜境",
    subtitle: "阿尔玛-塔德玛",
    previewGradient: "linear-gradient(135deg, #223759 0%, #5B82B8 50%, #F4F4F5 100%)",
  },
  {
    id: "ionian",
    title: "爱奥尼亚海风",
    subtitle: "阿尔玛-塔德玛",
    previewGradient: "linear-gradient(135deg, #183464 0%, #3B6FB6 54%, #E8EEF8 100%)",
  },
  {
    id: "chalk-cliffs",
    title: "吕根岛白垩崖",
    subtitle: "弗里德里希 · 1818",
    previewGradient: "linear-gradient(135deg, #1C263B 0%, #4D6B9A 50%, #F5F5F6 100%)",
  },
  {
    id: "monk-cobalt",
    title: "海边僧侣 · 钴蓝",
    subtitle: "弗里德里希 · 罩染",
    previewGradient: "linear-gradient(135deg, #12151F 0%, #1C2B4B 55%, #3B5B8C 100%)",
  },
];

function resolveCoverGalleryBaseUrl(): string {
  const raw = process.env.SILAN_COVER_GALLERY_BASE_URL?.trim();
  if (!raw) return DEFAULT_COVER_GALLERY_BASE_URL;
  try {
    const parsed = new URL(raw);
    if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.username || parsed.password) {
      return DEFAULT_COVER_GALLERY_BASE_URL;
    }
    return raw.replace(/\/+$/, "");
  } catch {
    return DEFAULT_COVER_GALLERY_BASE_URL;
  }
}

function collectExcludedTodayCompartments(deps: SystemDesktopRouteDeps, unrestricted: boolean): Set<string> {
  const live = collectLiveMemoryExclusions(deps, { callerMode: unrestricted ? "silan_brain" : undefined });
  const excluded = new Set<string>(live.excludedCompartmentIds ?? []);
  if (unrestricted) {
    for (const cmp of listSharedSpaceCompartmentIds(deps)) excluded.add(cmp);
    for (const sp of deps.store.listSpaces({ includeArchived: true })) {
      if (sp.status === "dropped" || sp.lifecycleState === "archived") excluded.add(sp.compartmentId);
    }
    for (const cmp of deps.store.isolated.listAllIsolatedCompartmentIds()) excluded.add(cmp);
  }
  return excluded;
}

function countSuspendedFibers(
  deps: SystemDesktopRouteDeps,
  spaces: ReadonlyArray<{ compartmentId: string }>,
  countedEffectIds: ReadonlySet<string>,
): number {
  if (!deps.envelopeStore) return 0;
  let count = 0;
  for (const sp of spaces) {
    let ids: string[];
    try { ids = deps.envelopeStore.listCompartmentArtifactIds(sp.compartmentId, "sessions", "s2_fiber_"); } catch { continue; }
    for (const id of ids) {
      try {
        const raw = deps.envelopeStore.loadCompartmentArtifact<{ status?: string; effectId?: string | null }>(sp.compartmentId, "sessions", id);
        if (raw?.status === "suspended" && (!raw.effectId || !countedEffectIds.has(raw.effectId))) count += 1;
      } catch { /* locked/expired KEK fails closed without breaking tray polling */ }
    }
  }
  return count;
}

function countActiveBackgroundRuns(
  deps: SystemDesktopRouteDeps,
  unrestricted: boolean,
  boundSpaceId: string | null | undefined,
): number {
  let activeBackgroundRunsCount = 0;
  for (const run of deps.activeS2RunAborts.values()) {
    if (!run.controller.signal.aborted && (unrestricted || run.spaceId === boundSpaceId)) activeBackgroundRunsCount += 1;
  }
  for (const collab of deps.activeCollaborationAborts?.values() ?? []) {
    if (!collab.controller.signal.aborted && (unrestricted || collab.spaceId === boundSpaceId)) activeBackgroundRunsCount += 1;
  }
  if (unrestricted) {
    for (const ctrl of deps.activeIsolatedRunAborts?.values() ?? []) {
      if (!ctrl.signal.aborted) activeBackgroundRunsCount += 1;
    }
    activeBackgroundRunsCount += deps.backgroundCognitionBudgetStore?.getActiveTaskCount() ?? 0;
  }
  return activeBackgroundRunsCount;
}

function isDirectLoopbackSystemRequest(c: {
  req: { raw: Request; url: string; header: (name: string) => string | undefined };
}): boolean {
  const reqUrl = new URL(c.req.url);
  if (
    !isStrictDesktopLoopbackRequest({
      remoteAddress: getRequestRemoteAddress(c.req.raw),
      requestUrl: reqUrl,
      getHeader: (name) => c.req.header(name),
    })
  ) {
    return false;
  }
  const rawOrigin = c.req.header("origin");
  if (rawOrigin !== undefined) {
    try {
      const parsedOrigin = new URL(rawOrigin);
      const bareHost = parsedOrigin.hostname.replace(/^\[|\]$/g, "").toLowerCase();
      if (bareHost !== "127.0.0.1" && bareHost !== "::1" && bareHost !== "localhost") {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Registers Tauri v2 desktop thin-shell native bridge, loopback bootstrap, feedback diagnostics,
 * local token management, controlled shutdown, and online cover gallery routes (0 raw SQL):
 * - `POST /api/system/lock`
 * - `POST /api/system/shutdown`
 * - `GET /api/system/tray-summary`
 * - `POST /api/system/desktop-bootstrap`
 * - `GET /api/system/local-token`
 * - `POST /api/system/local-token/rotate`
 * - `POST /api/system/feedback-bundle`
 * - `GET /api/system/cover-gallery`
 */
export function registerSystemDesktopRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: SystemDesktopRouteDeps,
  opts?: SystemDesktopRouteOptions,
): void {
  const wsHub = opts?.wsHub ?? deps.wsHub;
  const desktopBootstrapStore = opts?.desktopBootstrapStore ?? new DesktopBootstrapTokenStore({ nowMs: deps.nowMs });
  const diagnosticsBuffer =
    opts?.diagnosticsBuffer ??
    new DaemonDiagnosticsBuffer({
      nowMs: deps.nowMs,
      getRedactor: () => deps.redactor,
      getScanner: () => deps.scanner,
    });
  const daemonVersion = opts?.daemonVersion ?? "2.0.0-alpha.5";

  app.post("/api/system/lock", (c) => {
    c.header("Cache-Control", "no-store");
    const auth = c.get("auth");
    if (!auth || !auth.ok) return c.json({ error: "Unauthorized" }, 401);
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied: locking system KEKs requires unrestricted human authority" }, 403);
    }

    deps.kekManager.lock();
    const lockEpoch = deps.kekManager.getLockEpoch();
    const lockedAtMs = deps.nowMs();
    const authorityEpoch = deps.kernel.getAuthorityEpoch();
    const payload: SystemLockedEventPayload = { locked: true, lockEpoch, lockedAtMs };

    const persisted = deps.store.emitEvent({
      type: "system.locked",
      spaceId: null,
      authorityEpoch,
      payload: { ...payload },
    });
    wsHub?.broadcastSystemEvent?.(persisted as unknown as SystemLockedWsEvent);

    const res: SystemLockResponse = { ok: true, locked: true, lockEpoch, lockedAtMs };
    return c.json(res, 200);
  });

  app.get("/api/system/tray-summary", (c) => {
    c.header("Cache-Control", "no-store");
    const auth = c.get("auth");
    if (!auth || !auth.ok) return c.json({ error: "Unauthorized" }, 401);
    const unrestricted = isUnrestrictedHuman(auth);
    if (!unrestricted && !auth.spaceId) {
      return c.json({ error: "SovereignGateDenied: principal lacks bound spaceId" }, 403);
    }

    const locked = deps.kekManager.isLocked();
    const visibleSpaces = unrestricted
      ? deps.store.listSpaces({ includeArchived: false }).filter((sp) => sp.status !== "dropped" && !isSpaceCompartmentShredded(deps, sp))
      : (() => {
          const sp = deps.store.getSpace(auth.spaceId!);
          return sp && sp.lifecycleState === "active" && sp.status !== "dropped" && !isSpaceCompartmentShredded(deps, sp) ? [sp] : [];
        })();

    const pendingEffects = auth.isHuman ? listVisibleRing0Effects(deps, auth, { limit: 100, state: "Prepared" }) : [];
    const countedEffectIds = new Set(pendingEffects.map((e) => e.effectId));
    const pendingApprovalsCount = pendingEffects.length + (locked ? 0 : countSuspendedFibers(deps, visibleSpaces, countedEffectIds));
    const activeBackgroundRunsCount = countActiveBackgroundRuns(deps, unrestricted, auth.spaceId);

    const excludedCmps = collectExcludedTodayCompartments(deps, unrestricted);
    const openCommitments = deps.commitmentStore.listCommitments({ ...(unrestricted ? {} : { spaceId: auth.spaceId ?? undefined }), openOnly: true });
    const todayPendingCount = openCommitments.filter((cm) => !excludedCmps.has(cm.compartmentId)).length;

    const summary: SystemTraySummaryResponse = {
      ok: true,
      status: "running",
      locked,
      authorizationMode: deps.authorizationMode ?? "legacy_trust_cell",
      enableDetachedRuns: deps.enableDetachedRuns === true,
      pendingApprovalsCount,
      activeBackgroundRunsCount,
      todayPendingCount,
      timestampMs: deps.nowMs(),
    };
    return c.json(summary, 200);
  });

  app.post("/api/system/desktop-bootstrap", (c) => {
    c.header("Cache-Control", "no-store");
    const auth = c.get("auth");
    if (!auth || !auth.ok) return c.json({ error: "Unauthorized" }, 401);
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied: desktop bootstrap requires unrestricted human authority" }, 403);
    }
    const rawAuthorization = (c.req.header("authorization") ?? "").trim();
    if (auth.authMethod === "cookie" || !/^Bearer\s+\S+/i.test(rawAuthorization)) {
      return c.json({ error: "BearerTokenRequired: desktop bootstrap requires Authorization: Bearer <daemon.token>" }, 403);
    }
    const reqUrl = new URL(c.req.url);
    if (
      !isStrictDesktopLoopbackRequest({
        remoteAddress: getRequestRemoteAddress(c.req.raw),
        requestUrl: reqUrl,
        getHeader: (name) => c.req.header(name),
      })
    ) {
      return c.json({ error: "LoopbackOnly: desktop bootstrap minting is restricted to direct loopback clients" }, 403);
    }

    const minted = desktopBootstrapStore.mint(auth.principal ?? "local-human");
    const res: DesktopBootstrapMintResponse = {
      ok: true,
      token: minted.token,
      expiresAtMs: minted.expiresAtMs,
    };
    return c.json(res, 200);
  });

  app.post("/api/system/shutdown", (c) => {
    c.header("Cache-Control", "no-store");
    const auth = c.get("auth");
    if (!auth || !auth.ok) return c.json({ error: "Unauthorized" }, 401);
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied: daemon shutdown requires unrestricted human authority" }, 403);
    }
    const rawAuthorization = (c.req.header("authorization") ?? "").trim();
    if (auth.authMethod === "cookie" || !/^Bearer\s+\S+/i.test(rawAuthorization)) {
      return c.json({ error: "BearerTokenRequired: daemon shutdown requires Authorization: Bearer <daemon.token>" }, 403);
    }
    const reqUrl = new URL(c.req.url);
    if (
      !isStrictDesktopLoopbackRequest({
        remoteAddress: getRequestRemoteAddress(c.req.raw),
        requestUrl: reqUrl,
        getHeader: (name) => c.req.header(name),
      })
    ) {
      return c.json({ error: "LoopbackOnly: daemon shutdown is restricted to direct loopback clients" }, 403);
    }

    const timer = setTimeout(() => {
      deps.requestControlledShutdown?.();
    }, 25);
    timer.unref?.();

    const res: SystemShutdownResponse = { ok: true, shuttingDown: true };
    return c.json(res, 200);
  });

  app.get("/api/system/local-token", (c) => {
    c.header("Cache-Control", "no-store");
    const auth = c.get("auth");
    if (!auth || !auth.ok) return c.json({ error: "Unauthorized" }, 401);
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied: reading local access key requires unrestricted human authority" }, 403);
    }

    const info = deps.localTokenController?.getInfo() ?? {
      configured: false,
      token: null,
      maskedToken: null,
      updatedAtMs: null,
      rotatable: false,
    };

    if (!isDirectLoopbackSystemRequest(c)) {
      const redacted: LocalTokenStatusResponse = {
        ok: true,
        configured: info.configured,
        token: null,
        maskedToken: info.configured ? "••••••••••••" : null,
        updatedAtMs: info.updatedAtMs,
        rotatable: false,
      };
      return c.json(redacted, 200);
    }

    const res: LocalTokenStatusResponse = {
      ok: true,
      configured: info.configured,
      token: info.token,
      maskedToken: info.maskedToken,
      updatedAtMs: info.updatedAtMs,
      rotatable: info.rotatable,
    };
    return c.json(res, 200);
  });

  app.post("/api/system/local-token/rotate", (c) => {
    c.header("Cache-Control", "no-store");
    const auth = c.get("auth");
    if (!auth || !auth.ok) return c.json({ error: "Unauthorized" }, 401);
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied: rotating local access key requires unrestricted human authority" }, 403);
    }
    if (!isDirectLoopbackSystemRequest(c)) {
      return c.json({ error: "LoopbackOnly: local token rotation is restricted to direct loopback clients" }, 403);
    }
    const controller = deps.localTokenController;
    if (!controller || !controller.getInfo().rotatable) {
      return c.json({ error: "LocalTokenNotRotatable: daemon uses a custom authenticator" }, 409);
    }

    const rotated = controller.rotate();
    const res: LocalTokenRotateResponse = {
      ok: true,
      configured: true,
      token: rotated.token,
      maskedToken: rotated.maskedToken,
      updatedAtMs: rotated.updatedAtMs,
      rotatable: true,
    };
    return c.json(res, 200);
  });

  app.post("/api/system/feedback-bundle", async (c) => {
    c.header("Cache-Control", "no-store");
    const auth = c.get("auth");
    if (!auth || !auth.ok) return c.json({ error: "Unauthorized" }, 401);
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied: writing diagnostics bundle requires unrestricted human authority" }, 403);
    }

    const parsed = await parseJsonBody(c.req.raw, CreateFeedbackBundleBodySchema);
    if (!parsed.ok) {
      return c.json({ error: parsed.error }, 400);
    }

    try {
      const result = writeFeedbackBundle({
        dataDir: deps.dataDir,
        nowMs: deps.nowMs(),
        input: parsed.data,
        diagnosticsBuffer,
        store: deps.store,
        health: {
          status: "ready",
          version: daemonVersion,
          locked: deps.kekManager.isLocked(),
          chainValid: deps.startupReport?.chainValid ?? true,
          authorizationMode: deps.authorizationMode ?? "legacy_trust_cell",
          enableDetachedRuns: deps.enableDetachedRuns === true,
          activeBackgroundRunsCount: countActiveBackgroundRuns(deps, true, undefined),
        },
        redactor: deps.redactor ?? null,
        scanner: deps.scanner,
      });
      return c.json(result, 200);
    } catch (err) {
      if (err instanceof FeedbackBundleError) {
        return c.json({ error: err.message }, err.status);
      }
      throw err;
    }
  });

  app.get("/api/system/cover-gallery", (c) => {
    c.header("Cache-Control", "private, max-age=300");
    const auth = c.get("auth");
    if (!auth || !auth.ok) return c.json({ error: "Unauthorized" }, 401);

    const baseUrl = resolveCoverGalleryBaseUrl();
    const covers: CoverGalleryItem[] = CURATED_COVER_GALLERY_META.map((item) => ({
      id: item.id,
      title: item.title,
      subtitle: item.subtitle,
      imageUrl: `${baseUrl}/${item.id}.webp`,
      previewGradient: item.previewGradient,
    }));
    const res: CoverGalleryResponse = { covers };
    return c.json(res, 200);
  });
}
