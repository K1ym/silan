import type { Hono } from "hono";
import {
  FetchGatewayModelsInputSchema,
  FetchGatewayModelsResultSchema,
  RuntimeModelSettingsSchema,
  UpdateExecutionPolicyBodySchema,
  type ModelGatewayConfig,
  type RuntimeModelSettings,
} from "../../../../packages/contracts/src/index.ts";
import {
  fetchUpstreamGatewayModels,
  GatewayUrlBlockedError,
  ModelCatalogFetchError,
  validateGatewayBaseUrl,
} from "../../../../packages/ports/src/model/index.ts";
import {
  acquireEnvLease,
  OutputRedactor,
  scrubSecretPatterns,
  type RuntimeCredentialLease,
} from "../../../../packages/secrets/src/index.ts";
import { containsForbiddenClientAuthField, isUnrestrictedHuman, parseJsonBody, readRawJsonBody } from "./helpers.ts";
import { ExecutionPolicyLockedError } from "../services/execution-policy.ts";
import { acquireProviderCredentialLease } from "../runtime/tools.ts";
import {
  assertControlledGatewayIsolationPolicy,
  resolveSensitiveWriteFirewall,
} from "../security/sensitive-write-guard.ts";
import { abortPostTurnDistillForDisabledGateways } from "../services/memory-wiki.ts";
import { collectBuiltinProviderIds } from "../stores/settings.ts";
import type {
  AuthSecurityDeps,
  CognitionRuntimeDeps,
  RouteConnectorsDeps,
  DaemonAuthContext,
  DaemonVariables,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
  S2Deps,
} from "../types.ts";

type SettingsRouteDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "daemonHost" | "getDaemonPort" | "nowMs"> &
  Pick<AuthSecurityDeps, "vault" | "getRedactorForAuth"> &
  Partial<Pick<AuthSecurityDeps, "leakFirewall" | "getLeakFirewallForAuth" | "getLeakFirewallForSpace">> &
  Partial<Pick<RouteMemoryWikiDeps, "memoryStore">> &
  Pick<
    CognitionRuntimeDeps,
    "modelPort" | "defaultModel" | "initialDefaultModel" | "hasInjectedModels" | "getRuntimeModelSettings"
  > &
  Pick<RouteConnectorsDeps, "netDnsLookup"> &
  Partial<Pick<S2Deps, "authorizationMode" | "enableDetachedRuns" | "getExecutionPolicyState" | "updateExecutionPolicy">>;

function scrubSettingsError(
  deps: Pick<AuthSecurityDeps, "getRedactorForAuth">,
  auth: DaemonAuthContext,
  msg: string,
  transientKey?: string,
): string {
  let out = deps.getRedactorForAuth(auth).redactText(msg);
  if (transientKey && transientKey.length >= 4) {
    const tmp = new OutputRedactor();
    tmp.register("transient_api_key", transientKey);
    out = tmp.redactText(out);
    tmp.clear();
  }
  return scrubSecretPatterns(out);
}

/**
 * Registers human-gated runtime model & multi-gateway settings routes
 * (`GET /api/settings/model`, `PUT /api/settings/model`).
 */
export function registerSettingsRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: SettingsRouteDeps,
): void {
  app.get("/api/settings/model", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: reading runtime model settings requires unrestricted human authority" },
        403,
      );
    }
    const settings = deps.store.readRuntimeModelSettings();
    return c.json({
      settings,
      activeDefaultModel: deps.defaultModel ?? null,
    });
  });

  app.put("/api/settings/model", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json(
        { error: "SovereignGateDenied: updating runtime model settings requires unrestricted human authority" },
        403,
      );
    }
    const parsed = await parseJsonBody(c.req.raw, RuntimeModelSettingsSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    if ((body.defaultProvider !== null) !== (body.defaultModelId !== null)) {
      return c.json(
        { error: "ValidationError: defaultProvider and defaultModelId must both be set or both be null" },
        400,
      );
    }

    const seenIds = new Set<string>();
    const seenProviders = new Set<string>();
    const builtinProviders = collectBuiltinProviderIds(deps.modelPort);
    const normalizedGateways: ModelGatewayConfig[] = [];
    const daemonPort = deps.getDaemonPort();

    for (const gw of body.customGateways) {
      if (seenIds.has(gw.id)) {
        return c.json({ error: `DuplicateGatewayId: gateway id '${gw.id}' is duplicated` }, 400);
      }
      seenIds.add(gw.id);

      const lowerProvider = gw.providerId.toLowerCase();
      if (builtinProviders.has(lowerProvider)) {
        return c.json(
          {
            error: "BuiltinProviderCollision",
            message: `Custom gateway providerId '${gw.providerId}' collides with built-in provider '${lowerProvider}'`,
          },
          400,
        );
      }
      if (seenProviders.has(lowerProvider)) {
        return c.json({ error: `DuplicateGatewayProviderId: providerId '${gw.providerId}' is duplicated` }, 400);
      }
      seenProviders.add(lowerProvider);

      const gwPolicy = assertControlledGatewayIsolationPolicy({
        gateway: gw,
        firewall: resolveSensitiveWriteFirewall(deps, auth, null),
      });
      if (!gwPolicy.ok) {
        deps.store.emitEvent({
          type: "secret.scan_blocked",
          spaceId: null,
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          payload: {
            source: "settings.custom_gateway",
            findingCount: gwPolicy.findings?.length ?? 1,
            kinds: (gwPolicy.findings ?? []).map((f) => f.kind),
          },
        });
        return c.json(
          {
            error: gwPolicy.code ?? "GatewaySecretInUrlBlocked",
            code: gwPolicy.code ?? "GatewaySecretInUrlBlocked",
            message: scrubSettingsError(deps, auth, gwPolicy.reason ?? "Gateway configuration blocked by secret policy"),
          },
          400,
        );
      }

      let normalizedUrl: string;
      try {
        normalizedUrl = validateGatewayBaseUrl(gw.baseUrl, {
          daemonHost: deps.daemonHost,
          daemonPort,
          apiFormat: gw.apiFormat,
        });
      } catch (err) {
        if (err instanceof GatewayUrlBlockedError) {
          return c.json({ error: scrubSettingsError(deps, auth, err.message), code: err.code }, 400);
        }
        const msg = err instanceof Error ? err.message : "InvalidGatewayBaseUrl";
        return c.json({ error: scrubSettingsError(deps, auth, msg) }, 400);
      }

      normalizedGateways.push({
        ...gw,
        baseUrl: normalizedUrl,
      });
    }

    const normalized: RuntimeModelSettings = {
      defaultProvider: body.defaultProvider,
      defaultModelId: body.defaultModelId,
      defaultThinkingEffort: body.defaultThinkingEffort,
      ...(body.shareGlobalChatMemoryWithSpaces !== undefined
        ? { shareGlobalChatMemoryWithSpaces: body.shareGlobalChatMemoryWithSpaces }
        : {}),
      customGateways: normalizedGateways,
      ...(body.modelOverrides && Object.keys(body.modelOverrides).length > 0
        ? { modelOverrides: body.modelOverrides }
        : {}),
    };

    const prevGateways = deps.store.readRuntimeModelSettings().customGateways;
    const saved = deps.store.writeRuntimeModelSettings(normalized);
    deps.modelPort.syncOpenAiCompatibleGateways(saved.customGateways);
    deps.modelPort.syncModelMetadataOverrides(saved.modelOverrides);
    const activeEnabledCustomProviders = new Set(
      saved.customGateways.filter((g) => g.enabled).map((g) => g.providerId.trim().toLowerCase()),
    );
    const disabledCustomProviders = new Set(
      prevGateways
        .map((g) => g.providerId.trim().toLowerCase())
        .filter((p) => !activeEnabledCustomProviders.has(p)),
    );
    for (const gw of saved.customGateways) {
      if (!gw.enabled) disabledCustomProviders.add(gw.providerId.trim().toLowerCase());
    }
    if (disabledCustomProviders.size > 0 && deps.memoryStore) {
      abortPostTurnDistillForDisabledGateways(deps.memoryStore, (prov) =>
        disabledCustomProviders.has(prov.trim().toLowerCase()),
      );
    }
    deps.defaultModel =
      saved.defaultProvider && saved.defaultModelId
        ? { provider: saved.defaultProvider, modelId: saved.defaultModelId }
        : deps.initialDefaultModel;

    // Security invariant: NEVER include secret values in daemon_events payload!
    deps.store.emitEvent({
      type: "settings.model_updated",
      spaceId: null,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: {
        defaultProvider: saved.defaultProvider,
        defaultModelId: saved.defaultModelId,
        customGatewayCount: saved.customGateways.length,
        enabledGatewayProviders: saved.customGateways.filter((g) => g.enabled).map((g) => g.providerId),
        modelOverrideCount: Object.keys(saved.modelOverrides ?? {}).length,
      },
    });

    return c.json({
      settings: saved,
      activeDefaultModel: deps.defaultModel ?? null,
    });
  });

  // --- Upstream Model Catalog Proxy (E0-M1 — strictly unrestricted human, 0 plaintext key echo) ---
  app.post("/api/settings/model/fetch-models", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json(
        { error: "SovereignGateDenied: fetching upstream model catalogs requires unrestricted human authority" },
        403,
      );
    }
    const parsed = await parseJsonBody(c.req.raw, FetchGatewayModelsInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    let lease: RuntimeCredentialLease | null = null;
    let resolvedApiKey: string | undefined = body.apiKey;
    try {
      if (!resolvedApiKey && body.secretName) {
        try {
          lease = await acquireEnvLease(deps.vault, {
            callerSpaceId: null,
            secretNames: [body.secretName],
            allowGlobal: true,
            caseInsensitive: true,
            ttlMs: 15_000,
            purpose: "settings.fetch_models",
            signal: c.req.raw.signal,
            getAuthorityEpoch: () => deps.kernel.getAuthorityEpoch(),
          });
          resolvedApiKey = lease.getBuffer(body.secretName).toString("utf8");
        } catch {
          const envVal = process.env[body.secretName]?.trim() || process.env[body.secretName.toUpperCase()]?.trim();
          if (envVal) resolvedApiKey = envVal;
        }
      } else if (!resolvedApiKey && body.providerId) {
        const provLease = await acquireProviderCredentialLease({
          deps,
          provider: body.providerId,
          spaceId: null,
          auth,
          purpose: "settings.fetch_models",
          signal: c.req.raw.signal,
          ttlMs: 15_000,
        });
        if (provLease) {
          lease = provLease.lease;
          resolvedApiKey = lease.getBuffer(provLease.secretName).toString("utf8");
        }
      }

      const result = await fetchUpstreamGatewayModels({
        baseUrl: body.baseUrl,
        apiFormat: body.apiFormat,
        apiKey: resolvedApiKey,
        daemonHost: deps.daemonHost,
        daemonPort: deps.getDaemonPort(),
        signal: c.req.raw.signal,
        dnsLookup: deps.netDnsLookup,
        nowMs: deps.nowMs,
      });
      return c.json(FetchGatewayModelsResultSchema.parse(result));
    } catch (err) {
      if (err instanceof GatewayUrlBlockedError) {
        return c.json({ error: scrubSettingsError(deps, auth, err.message, resolvedApiKey), code: err.code }, 400);
      }
      if (err instanceof ModelCatalogFetchError) {
        const status = err.httpStatus as 400 | 401 | 403 | 413 | 502 | 504;
        return c.json({ error: scrubSettingsError(deps, auth, err.message, resolvedApiKey), code: err.code }, status);
      }
      return c.json({ error: "FetchModelsFailed", code: "fetch_failed" }, 502);
    } finally {
      resolvedApiKey = undefined;
      lease?.dispose();
    }
  });

  // --- Sovereign Execution Policy Settings (Detached Runs & Default B Standing Grants) ---
  app.get("/api/settings/execution-policy", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: reading execution policy settings requires unrestricted human authority" },
        403,
      );
    }
    if (!deps.getExecutionPolicyState) {
      return c.json({ error: "ExecutionPolicyUnavailable" }, 503);
    }
    return c.json(deps.getExecutionPolicyState());
  });

  app.put("/api/settings/execution-policy", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: updating execution policy settings requires unrestricted human authority" },
        403,
      );
    }
    if (!deps.updateExecutionPolicy) {
      return c.json({ error: "ExecutionPolicyUnavailable" }, 503);
    }
    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forbidden = containsForbiddenClientAuthField(rawRead.raw);
    if (forbidden) {
      return c.json(
        { error: `SovereignGateDenied: forbidden client authority field '${forbidden}'` },
        403,
      );
    }
    const parsed = UpdateExecutionPolicyBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }
    try {
      const state = await deps.updateExecutionPolicy(parsed.data);
      return c.json(state);
    } catch (err) {
      if (err instanceof ExecutionPolicyLockedError) {
        return c.json(
          {
            error: err.message,
            code: err.code,
            policy: err.state.policy,
            source: err.state.source,
            fieldSources: err.state.fieldSources,
            lockedFields: err.state.lockedFields,
          },
          409,
        );
      }
      return c.json({ error: err instanceof Error ? err.message : "ExecutionPolicyUpdateFailed" }, 400);
    }
  });
}
