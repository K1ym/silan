import type { Hono } from "hono";
import {
  DetectEmbeddingsInputSchema,
  DetectEmbeddingsResultSchema,
  ModelCapabilityTypeSchema,
  type ModelCatalogRoutePort,
} from "../../../../packages/contracts/src/index.ts";
import {
  GatewayUrlBlockedError,
  ModelCatalogFetchError,
  resolveBestEmbeddingModelForGateway,
  validateGatewayBaseUrl,
} from "../../../../packages/ports/src/model/index.ts";
import {
  acquireEnvLease,
  OutputRedactor,
  scrubSecretPatterns,
  type RuntimeCredentialLease,
} from "../../../../packages/secrets/src/index.ts";
import { isUnrestrictedHuman, parseJsonBody } from "./helpers.ts";
import { acquireProviderCredentialLease } from "../runtime/tools.ts";
import type {
  AuthSecurityDeps,
  CognitionRuntimeDeps,
  DaemonAuthContext,
  DaemonVariables,
  RouteStorageCoreDeps,
} from "../types.ts";

type ModelCatalogRouteDeps = Pick<RouteStorageCoreDeps, "daemonHost" | "getDaemonPort" | "kernel"> &
  Pick<AuthSecurityDeps, "vault" | "getRedactorForAuth"> &
  Pick<CognitionRuntimeDeps, "modelPort" | "getRuntimeModelSettings"> &
  Partial<Pick<CognitionRuntimeDeps, "defaultModel">>;

function scrubCatalogError(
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
 * Registers built-in model capability catalog, exact model profile query, & gateway embedding auto-detection routes:
 * - `GET /api/settings/model/catalog` (unrestricted human only)
 * - `GET /api/settings/model/profile` (exact provider+model hard window, working context, pricing; zero secrets)
 * - `GET /api/settings/model/profiles` (registered model profiles, optional exact provider filter; zero secrets)
 * - `POST /api/settings/model/detect-embeddings` (unrestricted human + SSRF gate + RAM-only credential lease + scrubbed errors)
 */
export function registerModelCatalogRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: ModelCatalogRouteDeps,
  ports: { catalogPort: ModelCatalogRoutePort },
): void {
  app.get("/api/settings/model/profile", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: reading resolved model profile requires unrestricted human authority" },
        403,
      );
    }
    const rawProvider = c.req.query("provider")?.trim() || undefined;
    const rawModelId = c.req.query("modelId")?.trim() || undefined;
    if ((rawProvider !== undefined) !== (rawModelId !== undefined)) {
      return c.json(
        { error: "ValidationError: provider and modelId must both be provided (or both omitted for active default model)" },
        400,
      );
    }
    let provider = rawProvider;
    let modelId = rawModelId;
    if (!provider || !modelId) {
      const settings = deps.getRuntimeModelSettings();
      provider = settings.defaultProvider ?? deps.defaultModel?.provider ?? undefined;
      modelId = settings.defaultModelId ?? deps.defaultModel?.modelId ?? undefined;
      if (!provider || !modelId) {
        return c.json(
          { error: "ValidationError: no active default model configured; specify provider and modelId" },
          400,
        );
      }
    }
    const profile = deps.modelPort.resolveModelProfile(provider, modelId);
    return c.json({ profile });
  });

  app.get("/api/settings/model/profiles", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: listing resolved model profiles requires unrestricted human authority" },
        403,
      );
    }
    const provider = c.req.query("provider")?.trim() || undefined;
    const profiles = deps.modelPort.listRegisteredModelProfiles(provider ? { provider } : undefined);
    return c.json({ profiles });
  });

  app.get("/api/settings/model/catalog", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: reading model catalog requires unrestricted human authority" },
        403,
      );
    }
    const rawType = c.req.query("modelType") || c.req.query("type") || undefined;
    if (rawType !== undefined) {
      const parsedType = ModelCapabilityTypeSchema.safeParse(rawType);
      if (!parsedType.success) {
        return c.json({ error: "ValidationError: type must be one of chat, embedding, rerank, asr" }, 400);
      }
      return c.json({ catalog: ports.catalogPort.getCatalog(parsedType.data) });
    }
    return c.json({ catalog: ports.catalogPort.getCatalog() });
  });

  app.get("/api/settings/model/best-embedding", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: resolving gateway embedding model requires unrestricted human authority" },
        403,
      );
    }
    const settings = deps.getRuntimeModelSettings();
    const requestedProvider = c.req.query("provider")?.trim() || undefined;
    const requestedGatewayId = c.req.query("gatewayId")?.trim() || undefined;
    const requestedModelId = c.req.query("modelId")?.trim() || undefined;
    const matchedGateway = requestedGatewayId
      ? settings.customGateways.find((g) => g.id === requestedGatewayId || g.providerId === requestedGatewayId)
      : requestedProvider
        ? settings.customGateways.find((g) => g.providerId === requestedProvider)
        : settings.customGateways.find((g) => g.providerId === settings.defaultProvider) ??
          settings.customGateways.find((g) => g.enabled);
    const providerHint = matchedGateway
      ? {
          providerId: matchedGateway.providerId,
          baseUrl: matchedGateway.baseUrl,
          apiFormat: matchedGateway.apiFormat,
          configuredModelId: requestedModelId ?? null,
          availableModelIds: matchedGateway.models.map((m) => m.id),
        }
      : requestedProvider || settings.defaultProvider
        ? {
            providerId: requestedProvider ?? settings.defaultProvider ?? undefined,
            providerFamily: requestedProvider ?? settings.defaultProvider ?? undefined,
            configuredModelId: requestedModelId ?? null,
          }
        : null;
    const resolved = resolveBestEmbeddingModelForGateway(ports.catalogPort.getCatalog(), providerHint);
    return c.json(resolved);
  });

  app.post("/api/settings/model/detect-embeddings", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json(
        { error: "SovereignGateDenied: detecting gateway embeddings requires unrestricted human authority" },
        403,
      );
    }

    const parsed = await parseJsonBody(c.req.raw, DetectEmbeddingsInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    let normalizedUrl: string;
    try {
      normalizedUrl = validateGatewayBaseUrl(body.baseUrl, {
        daemonHost: deps.daemonHost,
        daemonPort: deps.getDaemonPort(),
        apiFormat: body.apiFormat,
      });
    } catch (err) {
      if (err instanceof GatewayUrlBlockedError) {
        return c.json({ error: scrubCatalogError(deps, auth, err.message, body.apiKey), code: err.code }, 400);
      }
      const msg = err instanceof Error ? err.message : "InvalidGatewayBaseUrl";
      return c.json({ error: scrubCatalogError(deps, auth, msg, body.apiKey) }, 400);
    }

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
            purpose: "settings.detect_embeddings",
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
          purpose: "settings.detect_embeddings",
          signal: c.req.raw.signal,
          ttlMs: 15_000,
        });
        if (provLease) {
          lease = provLease.lease;
          resolvedApiKey = lease.getBuffer(provLease.secretName).toString("utf8");
        }
      }

      const result = await ports.catalogPort.detectEmbeddings({
        baseUrl: normalizedUrl,
        apiFormat: body.apiFormat,
        apiKey: resolvedApiKey,
        probeUnknownDims: body.probeUnknownDims,
        signal: c.req.raw.signal,
      });
      return c.json(DetectEmbeddingsResultSchema.parse(result));
    } catch (err) {
      if (err instanceof GatewayUrlBlockedError) {
        return c.json({ error: scrubCatalogError(deps, auth, err.message, resolvedApiKey), code: err.code }, 400);
      }
      if (err instanceof ModelCatalogFetchError) {
        const status = err.httpStatus as 400 | 401 | 403 | 413 | 502 | 504;
        return c.json({ error: scrubCatalogError(deps, auth, err.message, resolvedApiKey), code: err.code }, status);
      }
      const msg = err instanceof Error ? err.message : "DetectEmbeddingsFailed";
      return c.json(
        { error: scrubCatalogError(deps, auth, msg, resolvedApiKey), code: "detect_embeddings_failed" },
        502,
      );
    } finally {
      resolvedApiKey = undefined;
      lease?.dispose();
    }
  });
}
