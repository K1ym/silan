import type { Context, Hono } from "hono";
import {
  CreateDeliberationInputSchema,
  CreateMandateInputSchema,
  CreateSpaceInputSchema,
  FlipDeliberationInputSchema,
  FlipMandateInputSchema,
  IdSchema,
  isSystemPersonalInboxSpace,
  PERSONAL_CHAT_SPACE_ALIAS,
  PERSONAL_INBOX_COMPARTMENT_ID,
  PERSONAL_INBOX_SPACE_ID,
  SpendBudgetConfigSchema,
  SpendRecordSchema,
  type DaemonEvent,
  type Space,
  type SpendRecord,
  UpdateSpaceInputSchema,
} from "../../../../packages/contracts/src/index.ts";
import { isSpendRecordUnpriced } from "../../../../packages/ports/src/model/index.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { abortCollaborationsForSpace } from "../runtime/collaboration-runner.ts";
import { hasActiveChildIsolatedHolds } from "../runtime/isolated-cascade.ts";
import { resolveOrProvisionPersonalInboxSpace } from "../s2/space-instructions.ts";
import { abortS2RunsForTarget } from "../s2/tool-backend.ts";
import { buildCrossSpaceWorkQueueSnapshot } from "../s2/work-queue.ts";
import {
  markSharedSpaceResponse,
  PRE_REDACTED_SENTINEL_SPACE_ID,
  redactBySpaceScope,
  redactSpendSummary,
} from "../security/shared-space-policy.ts";
import { pausePlansOnAuthorityFlip } from "../services/plans.ts";
import {
  buildSpaceActivityView,
  type BuildSpaceActivityOptions,
  type SpaceActivityDeps,
} from "../services/space-activity.ts";
import { revokeTrustCellsOnFlip } from "../services/trust-cells.ts";
import {
  revokeSpaceWorkspaceGrantsOnFlip,
  revokeWorkspaceGrantsOnUnmount,
} from "../services/workspace-grants.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import { buildCompartmentShredded410Body, buildCompartmentShreddedEventDraft } from "../stores/cursor-monotonic.ts";
import { inspectRing0CompartmentRecords } from "../stores/ring0-inspect.ts";
import {
  derivePersonalSpaceCompartmentId,
  isReservedNewPersonalCompartmentId,
  isSafeCompartmentPathSegment,
  type AuthSecurityDeps,
  type CognitionRuntimeDeps,
  type RouteConnectorsDeps,
  type DaemonVariables,
  type RouteMemoryWikiDeps,
  type RouteStorageCoreDeps,
  type S2Deps,
  type SpaceConversationDeps,
} from "../types.ts";
import {
  assertSpacePrivilegedCapabilitiesAuth,
  isBusyPurgeError,
  isUnrestrictedHuman,
  parseJsonBody,
  resolveAuthorizedSpaceId,
} from "./helpers.ts";
import { DAEMON_VERSION } from "./index.ts";

type CoreRouteDeps = Pick<RouteStorageCoreDeps, "dataDir" | "kernel" | "store" | "envelopeStore" | "startupReport" | "nowMs"> &
  Partial<Pick<RouteStorageCoreDeps, "daemonShutdownSignal">> &
  Pick<AuthSecurityDeps, "kekManager" | "vault" | "getRedactorForAuth" | "getRedactorForSpace"> &
  Partial<Pick<AuthSecurityDeps, "cloudConnectService">> &
  Pick<SpaceConversationDeps, "shredCompartment" | "teardownSpaceExternalPorts"> &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "cognitionQueries" | "deliberationSearchStore"> &
  Pick<CognitionRuntimeDeps, "modelPort" | "planStore" | "trustCellStore" | "workspaceGrantStore" | "activeCollaborationAborts"> &
  Pick<S2Deps, "activeS2RunAborts" | "authorizationMode" | "enableDetachedRuns"> &
  Partial<Pick<S2Deps, "getExecutionPolicyHealth" | "getExecutionPolicyState" | "activeWorkStore">> &
  Pick<RouteConnectorsDeps, "nodeHub"> &
  SpaceActivityDeps;

function parseOptionalBoolQuery(
  raw: string | undefined,
  fieldName: string,
  defaultValue: boolean,
): { ok: true; value: boolean } | { ok: false; error: string } {
  if (raw === undefined || raw === "") return { ok: true, value: defaultValue };
  if (raw === "true") return { ok: true, value: true };
  if (raw === "false") return { ok: true, value: false };
  return { ok: false, error: `InvalidQuery: ${fieldName} must be 'true' or 'false'` };
}

function parseOptionalBoundedIntQuery(
  raw: string | undefined,
  fieldName: string,
  min: number,
  max: number,
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  if (raw === undefined || raw === "") return { ok: true, value: undefined };
  if (!/^\d+$/.test(raw)) {
    return { ok: false, error: `InvalidQuery: ${fieldName} must be an integer between ${min} and ${max}` };
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    return { ok: false, error: `InvalidQuery: ${fieldName} must be an integer between ${min} and ${max}` };
  }
  return { ok: true, value: n };
}

function parseSpaceActivityQuery(
  c: Context<{ Variables: DaemonVariables }>,
): { ok: true; options: BuildSpaceActivityOptions } | { ok: false; error: string } {
  const afterRes = parseOptionalBoundedIntQuery(c.req.query("afterCursor"), "afterCursor", 0, Number.MAX_SAFE_INTEGER);
  if (!afterRes.ok) return afterRes;
  const limitRes = parseOptionalBoundedIntQuery(c.req.query("limit"), "limit", 1, 100);
  if (!limitRes.ok) return limitRes;
  const epochRes = parseOptionalBoundedIntQuery(
    c.req.query("knownAuthorityEpoch"),
    "knownAuthorityEpoch",
    1,
    Number.MAX_SAFE_INTEGER,
  );
  if (!epochRes.ok) return epochRes;
  const annRes = parseOptionalBoolQuery(c.req.query("includeAnnotations"), "includeAnnotations", true);
  if (!annRes.ok) return annRes;
  const archRes = parseOptionalBoolQuery(c.req.query("includeArchived"), "includeArchived", false);
  if (!archRes.ok) return archRes;

  const rawWindow = c.req.query("window");
  let windowMode: "forward" | "latest" | undefined;
  if (rawWindow !== undefined && rawWindow !== "") {
    if (rawWindow !== "forward" && rawWindow !== "latest") {
      return { ok: false, error: "InvalidQuery: window must be 'forward' or 'latest'" };
    }
    if (rawWindow === "latest" && afterRes.value !== undefined) {
      return { ok: false, error: "InvalidQuery: afterCursor cannot be combined with window=latest" };
    }
    windowMode = rawWindow;
  }

  const rawBotId = c.req.query("botId");
  let requestedBotId: string | undefined;
  if (rawBotId !== undefined && rawBotId !== "") {
    const parsedBot = IdSchema.safeParse(rawBotId);
    if (!parsedBot.success) return { ok: false, error: "InvalidQuery: botId is invalid" };
    requestedBotId = parsedBot.data;
  }

  return {
    ok: true,
    options: {
      afterCursor: afterRes.value,
      window: windowMode,
      limit: limitRes.value,
      includeAnnotations: annRes.value,
      includeArchived: archRes.value,
      knownAuthorityEpoch: epochRes.value,
      requestedBotId,
    },
  };
}

/**
 * Registers core OS entity routes: Events catch-up, Spaces CRUD, Mandates CRUD+flip,
 * Deliberations CRUD+flip, and Spend ledger & budget caps.
 */
export function registerCoreRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: CoreRouteDeps,
): void {
  // --- Authenticated Health & Live Policy Mode Exposure ---
  app.get("/api/health", (c) => {
    const policySummary = deps.getExecutionPolicyHealth?.() ?? deps.getExecutionPolicyState?.();
    const authorizationMode = deps.authorizationMode ?? "legacy_trust_cell";
    const enableDetachedRuns = deps.enableDetachedRuns === true;
    const workspaceGrantsEnabled =
      authorizationMode === "explicit_default_b" && Boolean(deps.workspaceGrantStore?.hasSchema());
    const detachedStorageEnabled = enableDetachedRuns && deps.store.attempts.isDetachedStorageEnabled();
    return c.json({
      ok: true,
      status: "ready",
      version: DAEMON_VERSION,
      chainValid: deps.startupReport.chainValid,
      startupPhases: deps.startupReport.phases,
      reconciledCount: deps.startupReport.reconciledEffects.length,
      authorizationMode,
      enableDetachedRuns,
      executionPolicySource: policySummary?.source ?? "default",
      executionPolicySources: policySummary?.fieldSources ?? {
        authorizationMode: "default",
        enableDetachedRuns: "default",
      },
      capabilities: {
        noteRevisions: true,
        canvasBlockTransclusion: true,
        workspaceGrantsEnabled,
        detachedStorageEnabled,
        eventsSse: true,
        cloudConnect: Boolean(deps.cloudConnectService),
        cloudConnectLinked: deps.cloudConnectService?.getStatus().linked === true,
      },
    });
  });

  // --- Events catch-up (JSON) & Real-Time SSE (`Accept: text/event-stream` or `?stream=true`) ---
  app.get("/api/events", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman && auth.spaceId === undefined) {
      return c.json({ error: "SovereignGateDenied: non-human principal lacks bound spaceId" }, 403);
    }

    const acceptHeader = (c.req.header("accept") ?? "").toLowerCase();
    const wantsSse = c.req.query("stream") === "true" || acceptHeader.includes("text/event-stream");
    const rawSpaceFilter = c.req.query("spaceId")?.trim() || undefined;
    let spaceFilter: string | undefined;
    if (rawSpaceFilter !== undefined) {
      const scope = resolveAuthorizedSpaceId(auth, rawSpaceFilter);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      spaceFilter = rawSpaceFilter;
    }

    const isEventVisible = (e: DaemonEvent): boolean => {
      if (spaceFilter !== undefined) {
        if (e.type === "compartment.shredded" && e.spaceId === null) {
          const shreddedSpaceId = typeof e.payload.shreddedSpaceId === "string" ? e.payload.shreddedSpaceId : null;
          if (shreddedSpaceId !== spaceFilter) return false;
        } else if (e.spaceId !== spaceFilter) {
          return false;
        }
      }
      if (isUnrestrictedHuman(auth)) return true;
      const allowedSpace = auth.spaceId ?? null;
      if (!auth.isHuman && (e.type.startsWith("isolated_run.") || e.type.startsWith("s2.run_") || e.type.startsWith("outbox."))) {
        return false;
      }
      if (e.type === "compartment.shredded" && e.spaceId === null) {
        const shreddedSpaceId = typeof e.payload.shreddedSpaceId === "string" ? e.payload.shreddedSpaceId : null;
        return shreddedSpaceId !== null && shreddedSpaceId === allowedSpace;
      }
      return e.spaceId === allowedSpace;
    };

    if (wantsSse) {
      const rawAfterQuery = c.req.query("afterCursor");
      const rawAfterSse =
        rawAfterQuery !== undefined && rawAfterQuery !== ""
          ? rawAfterQuery
          : c.req.header("last-event-id")?.trim();
      let startCursor: number;
      if (rawAfterSse === undefined || rawAfterSse === "") {
        startCursor = deps.store.getLatestCursor();
      } else {
        if (!/^\d+$/.test(rawAfterSse)) {
          return c.json({ error: "InvalidQuery: afterCursor must be a non-negative integer" }, 400);
        }
        const parsedAfter = Number(rawAfterSse);
        if (!Number.isSafeInteger(parsedAfter)) {
          return c.json({ error: "InvalidQuery: afterCursor out of safe integer range" }, 400);
        }
        startCursor = parsedAfter;
      }

      const enc = new TextEncoder();
      const reqSignal = c.req.raw.signal;
      const shutdownSignal = deps.daemonShutdownSignal;
      c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);

      let unsubscribe: (() => void) | null = null;
      let keepaliveTimer: ReturnType<typeof setInterval> | null = null;
      let closed = false;
      let abortCleanup: (() => void) | null = null;

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          let syncing = true;
          let lastSentCursor = startCursor;
          const pending: DaemonEvent[] = [];

          const cleanup = () => {
            if (closed) return;
            closed = true;
            if (keepaliveTimer) {
              clearInterval(keepaliveTimer);
              keepaliveTimer = null;
            }
            unsubscribe?.();
            unsubscribe = null;
            if (abortCleanup) {
              reqSignal.removeEventListener("abort", abortCleanup);
              shutdownSignal?.removeEventListener("abort", abortCleanup);
              abortCleanup = null;
            }
            try {
              controller.close();
            } catch {
              // already closed
            }
          };

          const emitFrame = (ev: DaemonEvent) => {
            if (closed) return;
            if (!isEventVisible(ev)) return;
            const safeEv = redactBySpaceScope(deps, auth, ev, ev.spaceId);
            try {
              controller.enqueue(
                enc.encode(`id: ${safeEv.cursor}\nevent: ${safeEv.type}\ndata: ${JSON.stringify(safeEv)}\n\n`),
              );
            } catch {
              cleanup();
            }
          };

          abortCleanup = cleanup;
          if (reqSignal.aborted || shutdownSignal?.aborted) {
            cleanup();
            return;
          }
          reqSignal.addEventListener("abort", abortCleanup, { once: true });
          shutdownSignal?.addEventListener("abort", abortCleanup, { once: true });

          unsubscribe = deps.store.subscribeEvents((ev) => {
            if (closed) return;
            if (syncing) {
              pending.push(ev);
              return;
            }
            if (ev.cursor > lastSentCursor) {
              lastSentCursor = ev.cursor;
              emitFrame(ev);
            }
          });

          let cursor = startCursor;
          while (!closed) {
            const batch = deps.store.getEventsAfter(cursor, 200);
            for (const ev of batch.events) {
              if (ev.cursor > lastSentCursor) {
                lastSentCursor = ev.cursor;
                emitFrame(ev);
              }
            }
            if (!batch.hasMore || batch.events.length === 0) break;
            cursor = lastSentCursor;
          }

          pending.sort((a, b) => a.cursor - b.cursor);
          for (const ev of pending) {
            if (ev.cursor > lastSentCursor) {
              lastSentCursor = ev.cursor;
              emitFrame(ev);
            }
          }
          pending.length = 0;
          lastSentCursor = Math.max(lastSentCursor, deps.store.getLatestCursor());
          syncing = false;
          if (!closed) {
            controller.enqueue(enc.encode(`event: synced\ndata: ${JSON.stringify({ cursor: lastSentCursor })}\n\n`));
            keepaliveTimer = setInterval(() => {
              if (closed) return;
              try {
                controller.enqueue(enc.encode(`: keepalive\n\n`));
              } catch {
                cleanup();
              }
            }, 25_000);
            keepaliveTimer.unref?.();
          }
        },
        cancel() {
          if (abortCleanup) abortCleanup();
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive",
        },
      });
    }

    const rawAfter = c.req.query("afterCursor") ?? "0";
    const rawLimit = c.req.query("limit") ?? "100";
    if (!/^\d+$/.test(rawAfter) || !/^\d+$/.test(rawLimit)) {
      return c.json({ error: "InvalidQuery: afterCursor and limit must be non-negative integers" }, 400);
    }
    const afterNum = Number(rawAfter);
    const limitNum = Number(rawLimit);
    if (!Number.isSafeInteger(afterNum) || !Number.isSafeInteger(limitNum)) {
      return c.json({ error: "InvalidQuery: cursor/limit out of safe integer range" }, 400);
    }
    const batch = deps.store.getEventsAfter(afterNum, limitNum);
    if (isUnrestrictedHuman(auth)) {
      c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
      return c.json({
        ...batch,
        events: batch.events.filter(isEventVisible).map((e) => redactBySpaceScope(deps, auth, e, e.spaceId)),
      });
    }
    return c.json({
      ...batch,
      events: batch.events.filter(isEventVisible),
    });
  });

  // --- Spaces CRUD ---
  app.post("/api/spaces", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: space creation requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, CreateSpaceInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const privCap = assertSpacePrivilegedCapabilitiesAuth(c.get("auth"), null, parsed.data);
    if (!privCap.ok) return c.json({ error: privCap.error }, 403);
    if (parsed.data.compartmentId !== undefined && !isSafeCompartmentPathSegment(parsed.data.compartmentId)) {
      return c.json({ error: "InvalidCompartmentId: compartmentId must be 1..128 safe ASCII chars without '..'" }, 400);
    }
    if (parsed.data.compartmentId === "cmp_global") return c.json({ error: "ReservedCompartmentId: 'cmp_global' is reserved for unscoped global memory" }, 403);
    const targetCompartmentId = parsed.data.compartmentId ?? (parsed.data.id ? derivePersonalSpaceCompartmentId(parsed.data.id) : null);
    if (targetCompartmentId) {
      if (isReservedNewPersonalCompartmentId(targetCompartmentId)) {
        return c.json({ error: `ReservedCompartmentId: '${targetCompartmentId}' is reserved` }, 403);
      }
      if (
        deps.memoryStore.isCompartmentShredded(targetCompartmentId) ||
        deps.store.isCompartmentShredded(targetCompartmentId) ||
        deps.store.getPendingShredCompartment(targetCompartmentId) !== null
      ) {
        return c.json(
          {
            error: `CompartmentAlreadyShredded: compartment '${targetCompartmentId}' was crypto-shredded and cannot be reused`,
          },
          409,
        );
      }
      if (deps.store.bots.getBotByCompartment(targetCompartmentId)) {
        return c.json({ error: "CompartmentInUseByBot: cannot bind a Space to a Bot-owned compartment" }, 409);
      }
      if (resolveCognitionQueries(deps).hasUnscopedGlobalMemoryInCompartment(targetCompartmentId)) {
        return c.json(
          { error: "CompartmentInUseByGlobalMemory: cannot bind a Space to a compartment holding unscoped global memory" },
          409,
        );
      }
    }
    try {
      const space = deps.store.createSpace(parsed.data, deps.kernel.getAuthorityEpoch());
      deps.kekManager.ensureCompartmentKek(deps.kernel, space.compartmentId);
      return c.json({ space }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("InvalidCompartmentId")) return c.json({ error: "InvalidCompartmentId" }, 400);
      if (msg.includes("ReservedCompartmentId")) return c.json({ error: "ReservedCompartmentId" }, 403);
      if (msg.includes("UNIQUE")) return c.json({ error: "SpaceAlreadyExists" }, 409);
      return c.json({ error: "CreateSpaceFailed" }, 400);
    }
  });

  app.get("/api/spaces", (c) => {
    const auth = c.get("auth");
    const includeArchived = c.req.query("includeArchived") === "true";
    const includeSystem =
      c.req.query("includeSystem") === "1" || c.req.query("includeSystem") === "true";
    if (isUnrestrictedHuman(auth)) {
      c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
      const visibleSpaces = deps.store
        .listSpaces({ includeArchived })
        .filter((s) => includeSystem || !isSystemPersonalInboxSpace(s));
      return c.json({
        spaces: visibleSpaces.map((s) => redactBySpaceScope(deps, auth, s, s.id)),
      });
    }
    if (!auth.spaceId) {
      return c.json({ error: "SovereignGateDenied: principal lacks bound spaceId" }, 403);
    }
    const owned = deps.store.getSpace(auth.spaceId);
    if (
      !owned ||
      (!includeArchived && owned.lifecycleState === "archived") ||
      (!includeSystem && isSystemPersonalInboxSpace(owned))
    ) {
      return c.json({ spaces: [] });
    }
    return c.json({ spaces: [owned] });
  });

  app.get("/api/work-queue", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman && auth.spaceId === undefined) {
      return c.json({ error: "SovereignGateDenied: non-human principal lacks bound spaceId" }, 403);
    }
    if (isUnrestrictedHuman(auth)) {
      c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
    }
    return c.json(buildCrossSpaceWorkQueueSnapshot(deps, auth));
  });

  app.get("/api/spaces/:id/activity", (c) => {
    const auth = c.get("auth");
    const rawId = c.req.param("id");
    let space: Space | undefined;
    if (rawId === PERSONAL_CHAT_SPACE_ALIAS) {
      const personalRes = resolveOrProvisionPersonalInboxSpace(deps, auth);
      if (!personalRes.ok) {
        if (personalRes.status === 410) {
          return c.json(
            buildCompartmentShredded410Body({
              compartmentId: PERSONAL_INBOX_COMPARTMENT_ID,
              shreddedSpaceId: PERSONAL_INBOX_SPACE_ID,
              snapshotCursor: deps.store.getLatestCursor(),
            }),
            410,
          );
        }
        return c.json({ error: personalRes.error }, personalRes.status);
      }
      space = personalRes.space;
    } else {
      const check = resolveAuthorizedSpaceId(auth, rawId);
      if (!check.ok) return c.json({ error: check.error }, check.status);
      space = deps.store.getSpace(rawId);
    }
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    markSharedSpaceResponse(c, deps, space.id);
    const parsedQuery = parseSpaceActivityQuery(c);
    if (!parsedQuery.ok) return c.json({ error: parsedQuery.error }, 400);
    const outcome = buildSpaceActivityView(deps, auth, space, parsedQuery.options);
    if (!outcome.ok) return c.json(outcome.body, outcome.status);
    return c.json(outcome.view);
  });

  app.get("/api/spaces/:id", (c) => {
    const auth = c.get("auth");
    const rawId = c.req.param("id");
    let space: Space | undefined;
    if (rawId === PERSONAL_CHAT_SPACE_ALIAS) {
      const personalRes = resolveOrProvisionPersonalInboxSpace(deps, auth);
      if (!personalRes.ok) {
        if (personalRes.status === 410) {
          return c.json(
            buildCompartmentShredded410Body({
              compartmentId: PERSONAL_INBOX_COMPARTMENT_ID,
              shreddedSpaceId: PERSONAL_INBOX_SPACE_ID,
              snapshotCursor: deps.store.getLatestCursor(),
            }),
            410,
          );
        }
        return c.json({ error: personalRes.error }, personalRes.status);
      }
      space = personalRes.space;
    } else {
      const check = resolveAuthorizedSpaceId(auth, rawId);
      if (!check.ok) return c.json({ error: check.error }, check.status);
      space = deps.store.getSpace(rawId);
    }
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    const includeActRes = parseOptionalBoolQuery(c.req.query("includeActivity"), "includeActivity", false);
    if (!includeActRes.ok) return c.json({ error: includeActRes.error }, 400);
    if (!includeActRes.value) {
      return c.json({ space });
    }
    markSharedSpaceResponse(c, deps, space.id);
    const parsedQuery = parseSpaceActivityQuery(c);
    if (!parsedQuery.ok) return c.json({ error: parsedQuery.error }, 400);
    const outcome = buildSpaceActivityView(deps, auth, space, parsedQuery.options);
    if (!outcome.ok) return c.json(outcome.body, outcome.status);
    return c.json({ space, activity: outcome.view });
  });

  app.patch("/api/spaces/:id", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: space mutation requires human authority" }, 403);
    }
    const targetId = c.req.param("id");
    const check = resolveAuthorizedSpaceId(auth, targetId);
    if (!check.ok) return c.json({ error: check.error }, check.status);
    const existing = deps.store.getSpace(targetId);
    if (!existing) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, existing)) {
      return c.json(
        buildCompartmentShredded410Body({
          compartmentId: existing.compartmentId,
          shreddedSpaceId: existing.id,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      );
    }
    const parsed = await parseJsonBody(c.req.raw, UpdateSpaceInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const privCap = assertSpacePrivilegedCapabilitiesAuth(auth, existing, parsed.data);
    if (!privCap.ok) return c.json({ error: privCap.error }, 403);
    const updated = deps.store.updateSpace(targetId, parsed.data, deps.kernel.getAuthorityEpoch());
    if (!updated) return c.json({ error: "SpaceNotFound" }, 404);
    if (parsed.data.mountedFolders !== undefined) {
      await revokeWorkspaceGrantsOnUnmount({
        deps,
        space: updated,
        newMountedFolders: updated.mountedFolders,
      });
    }
    return c.json({ space: updated });
  });

  app.delete("/api/spaces/:id", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: space deletion requires human authority" }, 403);
    }
    const targetId = c.req.param("id");
    const check = resolveAuthorizedSpaceId(auth, targetId);
    if (!check.ok) return c.json({ error: check.error }, check.status);
    const existing = deps.store.getSpace(targetId);
    if (!existing) return c.json({ error: "SpaceNotFound" }, 404);
    // Fail closed BEFORE any destructive purge when Ring-0 holds exist on this compartment.
    const heldRecords = inspectRing0CompartmentRecords(deps.kernel.dbPath, existing.compartmentId).filter((r) => r.activeHolds > 0);
    const heldChildren = hasActiveChildIsolatedHolds(deps.kernel.dbPath, deps.store, existing.compartmentId);
    if (heldRecords.length > 0 || heldChildren.length > 0) {
      return c.json({ error: "SpaceHasActiveLegalHold", heldRecordIds: heldRecords.map((r) => r.id), heldChildren }, 409);
    }
    let shredOutcome;
    try {
      if (!deps.shredCompartment) return c.json({ error: "CompartmentShredUnavailable" }, 500);
      shredOutcome = deps.shredCompartment(existing.compartmentId);
    } catch (err) {
      if (isBusyPurgeError(err)) {
        return c.json({ error: err instanceof Error ? err.message : "IncompletePurgeError" }, 503);
      }
      return c.json({ error: err instanceof Error ? err.message : "CompartmentShredFailed" }, 500);
    }
    if (shredOutcome.pendingHoldRecordIds.length > 0 || (shredOutcome.pendingChildren?.length ?? 0) > 0) {
      return c.json({ error: "SpaceHasActiveLegalHold", shred: shredOutcome }, 409);
    }
    const deleted = deps.store.deleteSpace(targetId, deps.kernel.getAuthorityEpoch());
    if (!deleted) return c.json({ error: "SpaceNotFound" }, 404);
    if (shredOutcome.status !== "ShredPending") {
      const authorityEpoch = deps.kernel.getAuthorityEpoch();
      deps.store.emitEvent({
        ...buildCompartmentShreddedEventDraft({
          compartmentId: existing.compartmentId,
          shreddedSpaceId: existing.id,
          shreddedAtMs: deps.nowMs(),
          authorityEpoch,
        }),
        authorityEpoch,
      });
    }
    return c.json({ deleted: true, space: deleted, shred: shredOutcome });
  });

  // --- Mandates ---
  app.post("/api/mandates", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: mandate creation requires human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, CreateMandateInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const scope = resolveAuthorizedSpaceId(auth, parsed.data.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const targetSpace = deps.store.getSpace(parsed.data.spaceId);
    if (!targetSpace) return c.json({ error: "SpaceNotFound" }, 404);
    markSharedSpaceResponse(c, deps, targetSpace.id);
    if (isSpaceCompartmentShredded(deps, targetSpace)) {
      return c.json(
        buildCompartmentShredded410Body({
          compartmentId: targetSpace.compartmentId,
          shreddedSpaceId: targetSpace.id,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      );
    }
    try {
      const mandate = deps.store.createMandate(parsed.data, deps.kernel.getAuthorityEpoch());
      return c.json({ mandate }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("CrossSpaceLinkDenied")) return c.json({ error: "CrossSpaceLinkDenied" }, 403);
      if (msg.includes("UNIQUE")) return c.json({ error: "MandateAlreadyExists" }, 409);
      return c.json({ error: "CreateMandateFailed" }, 400);
    }
  });

  app.get("/api/mandates", (c) => {
    const auth = c.get("auth");
    const rawSpaceId = c.req.query("spaceId");
    if (isUnrestrictedHuman(auth)) {
      c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
      return c.json({ mandates: deps.store.listMandates(rawSpaceId || undefined).map((m) => redactBySpaceScope(deps, auth, m, m.spaceId)) });
    }
    const scope = resolveAuthorizedSpaceId(auth, rawSpaceId || undefined);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!scope.spaceId) return c.json({ mandates: [] });
    return c.json({ mandates: deps.store.listMandates(scope.spaceId) });
  });

  app.get("/api/mandates/:id", (c) => {
    const mandate = deps.store.getMandate(c.req.param("id"));
    if (!mandate) return c.json({ error: "MandateNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(c.get("auth"), mandate.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    return c.json({ mandate });
  });

  app.post("/api/mandates/:id/flip", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: mandate flip requires human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, FlipMandateInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const existing = deps.store.getMandate(c.req.param("id"));
    if (!existing) return c.json({ error: "MandateNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(auth, existing.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);

    const previousEpoch = deps.kernel.getAuthorityEpoch();
    const authorityEpoch = deps.kernel.bumpAuthorityEpoch(true);
    deps.vault.invalidateOnEpochBump(existing.spaceId, authorityEpoch);
    abortCollaborationsForSpace(deps, existing.spaceId, "MandateFlipped");
    abortS2RunsForTarget(deps.activeS2RunAborts, { spaceId: existing.spaceId }, "MandateFlipped");
    deps.teardownSpaceExternalPorts(existing.spaceId);
    pausePlansOnAuthorityFlip(deps, existing.spaceId, authorityEpoch);
    revokeTrustCellsOnFlip(deps, existing.spaceId, authorityEpoch, `Mandate ${existing.id} flipped`);
    revokeSpaceWorkspaceGrantsOnFlip(deps, existing.spaceId, authorityEpoch, `Mandate ${existing.id} flipped`);
    const flipped = deps.store.flipMandate(existing.id, parsed.data, authorityEpoch);
    return c.json({ mandate: flipped, previousEpoch, authorityEpoch });
  });

  // --- Deliberations ---
  app.post("/api/deliberations", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: deliberation creation requires human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, CreateDeliberationInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const scope = resolveAuthorizedSpaceId(auth, parsed.data.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const targetSpace = deps.store.getSpace(parsed.data.spaceId);
    if (!targetSpace) return c.json({ error: "SpaceNotFound" }, 404);
    markSharedSpaceResponse(c, deps, targetSpace.id);
    if (isSpaceCompartmentShredded(deps, targetSpace)) {
      return c.json(
        buildCompartmentShredded410Body({
          compartmentId: targetSpace.compartmentId,
          shreddedSpaceId: targetSpace.id,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      );
    }
    if (parsed.data.flipConditions.some((fc) => fc.triggered)) {
      return c.json({ error: "ValidationError: new deliberation flipConditions cannot be pre-triggered" }, 400);
    }
    try {
      const deliberation = deps.store.createDeliberation(parsed.data, deps.kernel.getAuthorityEpoch());
      deps.deliberationSearchStore.indexDeliberation(deliberation, targetSpace.compartmentId);
      return c.json({ deliberation }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("CrossSpaceLinkDenied")) return c.json({ error: "CrossSpaceLinkDenied" }, 403);
      if (msg.includes("UNIQUE")) return c.json({ error: "DeliberationAlreadyExists" }, 409);
      return c.json({ error: "CreateDeliberationFailed" }, 400);
    }
  });

  app.get("/api/deliberations", (c) => {
    const auth = c.get("auth");
    const rawSpaceId = c.req.query("spaceId");
    if (isUnrestrictedHuman(auth)) {
      c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
      return c.json({ deliberations: deps.store.listDeliberations(rawSpaceId || undefined).map((d) => redactBySpaceScope(deps, auth, d, d.spaceId)) });
    }
    const scope = resolveAuthorizedSpaceId(auth, rawSpaceId || undefined);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!scope.spaceId) return c.json({ deliberations: [] });
    return c.json({ deliberations: deps.store.listDeliberations(scope.spaceId) });
  });

  app.get("/api/deliberations/:id", (c) => {
    const dlb = deps.store.getDeliberation(c.req.param("id"));
    if (!dlb) return c.json({ error: "DeliberationNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(c.get("auth"), dlb.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    return c.json({ deliberation: dlb });
  });

  app.post("/api/deliberations/:id/flip", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: deliberation flip requires human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, FlipDeliberationInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const existing = deps.store.getDeliberation(c.req.param("id"));
    if (!existing) return c.json({ error: "DeliberationNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(auth, existing.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!existing.flipConditions.some((fc) => fc.id === parsed.data.flipConditionId)) {
      return c.json({ error: "FlipConditionNotFound" }, 404);
    }
    if (existing.status !== "active") {
      return c.json({ error: "DeliberationAlreadyFlipped" }, 409);
    }

    const previousEpoch = deps.kernel.getAuthorityEpoch();
    const authorityEpoch = deps.kernel.bumpAuthorityEpoch(true);
    deps.vault.invalidateOnEpochBump(existing.spaceId, authorityEpoch);
    abortCollaborationsForSpace(deps, existing.spaceId, "DeliberationFlipped");
    abortS2RunsForTarget(deps.activeS2RunAborts, { spaceId: existing.spaceId }, "DeliberationFlipped");
    deps.teardownSpaceExternalPorts(existing.spaceId);
    pausePlansOnAuthorityFlip(deps, existing.spaceId, authorityEpoch);
    revokeTrustCellsOnFlip(deps, existing.spaceId, authorityEpoch, `Deliberation ${existing.id} flipped`);
    revokeSpaceWorkspaceGrantsOnFlip(deps, existing.spaceId, authorityEpoch, `Deliberation ${existing.id} flipped`);
    const flipped = deps.store.flipDeliberation(existing.id, parsed.data, authorityEpoch);
    if (!flipped) {
      return c.json({ error: "DeliberationAlreadyFlipped" }, 409);
    }
    const space = deps.store.getSpace(existing.spaceId);
    if (space) {
      deps.deliberationSearchStore.indexDeliberation(flipped.deliberation, space.compartmentId);
    }
    return c.json({ ...flipped, previousEpoch, authorityEpoch });
  });

  // --- Spend ledger & budget ---
  app.get("/api/spend", (c) => {
    const auth = c.get("auth");
    const rawSpaceId = c.req.query("spaceId");
    const utcDay = c.req.query("day");
    if (utcDay && !/^\d{4}-\d{2}-\d{2}$/.test(utcDay)) {
      return c.json({ error: "InvalidDay: expected YYYY-MM-DD" }, 400);
    }
    const resolvePricingStatus = (provider: string, modelId: string) =>
      deps.modelPort.resolveModelProfile(provider, modelId).pricing.status;
    const enrichPricingSummary = <T extends { records: readonly SpendRecord[] }>(summary: T) => {
      let unpricedRecordCount = 0;
      for (const rec of summary.records) {
        if (isSpendRecordUnpriced(rec, resolvePricingStatus)) unpricedRecordCount += 1;
      }
      const hasUnpricedUsage = unpricedRecordCount > 0;
      return { ...summary, unpricedRecordCount, hasUnpricedUsage, costKnown: !hasUnpricedUsage };
    };
    if (isUnrestrictedHuman(auth)) {
      c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
      const rawSummary = redactSpendSummary(
        deps,
        auth,
        deps.store.getSpendSummary({
          spaceId: rawSpaceId || undefined,
          utcDay: utcDay || undefined,
          resolvePricingStatus,
        }),
      );
      return c.json(enrichPricingSummary(rawSummary));
    }
    const requested = rawSpaceId === undefined ? undefined : rawSpaceId.length > 0 ? rawSpaceId : null;
    const scope = resolveAuthorizedSpaceId(auth, requested);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    return c.json(
      enrichPricingSummary(
        deps.store.getSpendSummary({
          spaceId: scope.spaceId,
          utcDay: utcDay || undefined,
          scopedDaily: true,
          excludeIsolatedRuns: true,
          resolvePricingStatus,
        }),
      ),
    );
  });

  app.post("/api/spend", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: spend ledger recording requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, SpendRecordSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const record = deps.store.recordSpend(parsed.data, deps.kernel.getAuthorityEpoch(), { enforceBudget: true });
      return c.json({ record }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("DailySpendCapExceeded")) return c.json({ error: "DailySpendCapExceeded" }, 402);
      if (msg.includes("TaskSpendCapExceeded")) return c.json({ error: "TaskSpendCapExceeded" }, 402);
      if (msg.includes("UNIQUE")) return c.json({ error: "SpendRecordAlreadyExists" }, 409);
      return c.json({ error: "SpendRecordFailed" }, 400);
    }
  });

  app.put("/api/spend/budget", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: budget cap mutation requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, SpendBudgetConfigSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const budget = deps.store.setSpendBudget(parsed.data);
    deps.modelPort.setBudget(budget);
    return c.json({ budget });
  });
}
