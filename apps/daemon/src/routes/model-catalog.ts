import type { Hono } from "hono";
import {
  DetectEmbeddingsInputSchema,
  DetectEmbeddingsResultSchema,
  ModelCapabilityTypeSchema,
  type ModelCatalogRoutePort,
  type ModelGatewayConfig,
} from "../../../../packages/contracts/src/index.ts";
import {
  findCatalogModelEntry,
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
import { acquireProviderCredentialLease, canCallProviderModel, resolveProviderApiKey } from "../runtime/tools.ts";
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
  Partial<Pick<CognitionRuntimeDeps, "defaultModel" | "hasInjectedModels">>;

interface BuiltinProviderStatusSpec {
  readonly providerId: string;
  readonly label: string;
  readonly vaultNames: readonly string[];
  readonly envVars: readonly string[];
  readonly defaultModels: ReadonlyArray<{ readonly id: string; readonly label: string; readonly reasoning: boolean }>;
}

const BUILTIN_STATUS_PROVIDERS: readonly BuiltinProviderStatusSpec[] = [
  {
    providerId: "openai",
    label: "OpenAI",
    vaultNames: ["openai_api_key", "OPENAI_API_KEY", "openai"],
    envVars: ["OPENAI_API_KEY"],
    defaultModels: [
      { id: "gpt-4.1", label: "GPT-4.1", reasoning: false },
      { id: "gpt-4.1-mini", label: "GPT-4.1 Mini", reasoning: false },
    ],
  },
  {
    providerId: "anthropic",
    label: "Anthropic",
    vaultNames: ["anthropic_api_key", "ANTHROPIC_API_KEY", "anthropic"],
    envVars: ["ANTHROPIC_API_KEY"],
    defaultModels: [{ id: "claude-sonnet-4", label: "Claude Sonnet 4", reasoning: true }],
  },
  {
    providerId: "google",
    label: "Google Gemini",
    vaultNames: ["gemini_api_key", "google_api_key", "GEMINI_API_KEY", "GOOGLE_API_KEY", "google", "gemini"],
    envVars: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
    defaultModels: [
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", reasoning: true },
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", reasoning: true },
    ],
  },
  {
    providerId: "deepseek",
    label: "DeepSeek",
    vaultNames: ["deepseek_api_key", "DEEPSEEK_API_KEY", "deepseek"],
    envVars: ["DEEPSEEK_API_KEY"],
    defaultModels: [
      { id: "deepseek-chat", label: "DeepSeek Chat", reasoning: false },
      { id: "deepseek-reasoner", label: "DeepSeek Reasoner", reasoning: true },
    ],
  },
  {
    providerId: "qwen",
    label: "Qwen (DashScope)",
    vaultNames: ["dashscope_api_key", "qwen_api_key", "DASHSCOPE_API_KEY", "QWEN_API_KEY", "qwen", "dashscope"],
    envVars: ["DASHSCOPE_API_KEY", "QWEN_API_KEY"],
    defaultModels: [{ id: "qwen3-32b", label: "Qwen3 32B", reasoning: true }],
  },
  {
    providerId: "ollama",
    label: "Ollama (Local)",
    vaultNames: ["ollama_api_key", "OLLAMA_API_KEY", "ollama"],
    envVars: ["OLLAMA_HOST", "OLLAMA_API_KEY"],
    defaultModels: [{ id: "llama3.2", label: "Llama 3.2 (Ollama)", reasoning: false }],
  },
];

const NON_CHAT_MODEL_TOKEN_RX = /(?:embed|rerank|whisper|tts|asr|transcribe|moderation|dall-e)/i;

export function pickFirstGatewayChatModel(gateway: ModelGatewayConfig): { id: string; label: string; reasoning: boolean } | null {
  if (gateway.models.length === 0) return null;
  const chatEntry =
    gateway.models.find((m) => {
      const cat = findCatalogModelEntry(m.id);
      if (cat && cat.modelType !== "chat") return false;
      return !NON_CHAT_MODEL_TOKEN_RX.test(m.id);
    }) ?? gateway.models[0]!;
  return {
    id: chatEntry.id,
    label: chatEntry.name?.trim() || chatEntry.id,
    reasoning: Boolean(chatEntry.reasoning || chatEntry.thinkingEfforts?.some((e) => e !== "off")),
  };
}

function hasEnvVarConfigured(envVars: readonly string[]): boolean {
  for (const name of envVars) {
    const val = process.env[name]?.trim() || process.env[name.toUpperCase()]?.trim();
    if (val) return true;
  }
  return false;
}

/**
 * Resolves the effective turn `(provider, modelId, apiKey)` for `"默认自动"` (when neither explicit per-turn
 * `provider`/`modelId` nor `settings.defaultProvider` resolved to a callable model), routing automatically
 * to the first enabled & credentialed (or keyless) Custom Gateway's first chat model, or a Vault-configured built-in provider.
 */
export async function resolveAutoFallbackTurnModel(params: {
  readonly deps: Pick<AuthSecurityDeps, "vault"> &
    Pick<CognitionRuntimeDeps, "modelPort" | "getRuntimeModelSettings" | "hasInjectedModels">;
  readonly spaceId: string | null;
  readonly auth: DaemonAuthContext;
  readonly currentProvider?: string;
  readonly currentModelId?: string;
  readonly currentApiKey?: string;
}): Promise<{ provider?: string; modelId?: string; apiKey?: string }> {
  const { deps, spaceId, auth, currentProvider, currentModelId, currentApiKey } = params;
  if (canCallProviderModel(deps, currentProvider, currentModelId, currentApiKey)) {
    return { provider: currentProvider, modelId: currentModelId, apiKey: currentApiKey };
  }
  const settings = deps.getRuntimeModelSettings();
  if (settings.defaultProvider && settings.defaultModelId) {
    const defKey = await resolveProviderApiKey(deps, settings.defaultProvider, spaceId, auth);
    if (canCallProviderModel(deps, settings.defaultProvider, settings.defaultModelId, defKey)) {
      return { provider: settings.defaultProvider, modelId: settings.defaultModelId, apiKey: defKey };
    }
  }
  for (const gw of settings.customGateways) {
    if (!gw.enabled || gw.models.length === 0) continue;
    const firstChat = pickFirstGatewayChatModel(gw);
    if (!firstChat) continue;
    if (gw.secretName === null) {
      return { provider: gw.providerId, modelId: firstChat.id, apiKey: undefined };
    }
    const gwKey = await resolveProviderApiKey(deps, gw.providerId, spaceId, auth);
    if (gwKey) {
      return { provider: gw.providerId, modelId: firstChat.id, apiKey: gwKey };
    }
  }
  // Check explicitly stored Vault credentials (never ambient host process.env) so hermetic offline tests stay local_context_only.
  const vaultMeta = deps.vault.listMetadata({
    spaceId,
    includeGlobal: auth.isHuman === true,
    includeRevoked: false,
  });
  if (vaultMeta.length > 0) {
    const vaultLower = new Set(vaultMeta.filter((m) => !m.revoked).map((m) => m.name.toLowerCase()));
    for (const spec of BUILTIN_STATUS_PROVIDERS) {
      if (!spec.vaultNames.some((n) => vaultLower.has(n.toLowerCase()))) continue;
      if (!deps.modelPort.hasRegisteredProvider(spec.providerId)) continue;
      let key = await resolveProviderApiKey(deps, spec.providerId, spaceId, auth);
      if (!key && spec.providerId === "qwen") {
        for (const alias of spec.vaultNames) {
          if (!vaultLower.has(alias.toLowerCase())) continue;
          try {
            const res = await deps.vault.resolveSecretValue({
              name: alias,
              callerSpaceId: spaceId,
              allowGlobal: auth.isHuman === true,
              caseInsensitive: true,
            });
            if (res.value) {
              key = res.value;
              break;
            }
          } catch { /* try next alias */ }
        }
      }
      const firstModel = spec.defaultModels[0]?.id;
      if (firstModel && canCallProviderModel(deps, spec.providerId, firstModel, key)) {
        return { provider: spec.providerId, modelId: firstModel, apiKey: key };
      }
    }
  }
  return { provider: currentProvider, modelId: currentModelId, apiKey: currentApiKey };
}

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
  app.get("/api/models/status", (c) => {
    const auth = c.get("auth");
    if (!auth?.ok) return c.json({ error: "Unauthorized" }, 401);
    const unrestricted = isUnrestrictedHuman(auth);
    const settings = deps.getRuntimeModelSettings();
    const vaultEntries = deps.vault.listMetadata({
      spaceId: unrestricted ? null : (auth.spaceId ?? null),
      includeGlobal: auth.isHuman === true,
      includeRevoked: false,
    });
    const vaultLower = new Set(vaultEntries.filter((e) => !e.revoked).map((e) => e.name.toLowerCase()));
    const hasSecretNamed = (name: string): boolean =>
      vaultLower.has(name.toLowerCase()) || (unrestricted && hasEnvVarConfigured([name]));

    const providers: Array<{
      providerId: string;
      label: string;
      kind: "builtin" | "custom_gateway";
      isCustomGateway: boolean;
      configured: boolean;
      models: Array<{ id: string; label: string; reasoning: boolean }>;
    }> = [];

    for (const spec of BUILTIN_STATUS_PROVIDERS) {
      const configured =
        spec.vaultNames.some((n) => vaultLower.has(n.toLowerCase())) ||
        (unrestricted && hasEnvVarConfigured(spec.envVars));
      providers.push({
        providerId: spec.providerId,
        label: spec.label,
        kind: "builtin",
        isCustomGateway: false,
        configured,
        models: spec.defaultModels.map((m) => ({ ...m })),
      });
    }

    for (const gw of settings.customGateways) {
      const configured = gw.enabled && (gw.secretName === null || hasSecretNamed(gw.secretName));
      providers.push({
        providerId: gw.providerId,
        label: gw.label || gw.providerId,
        kind: "custom_gateway",
        isCustomGateway: true,
        configured,
        models: gw.models.map((m) => ({
          id: m.id,
          label: m.name?.trim() || m.id,
          reasoning: Boolean(m.reasoning || m.thinkingEfforts?.some((e) => e !== "off")),
        })),
      });
    }

    const isProviderConfigured = (provId: string | null | undefined): boolean => {
      if (!provId) return false;
      const hit = providers.find((p) => p.providerId.toLowerCase() === provId.toLowerCase());
      if (hit) return hit.configured && hit.models.length > 0;
      return Boolean(deps.hasInjectedModels && deps.modelPort.hasRegisteredProvider(provId));
    };

    let effectiveProvider: string | null = null;
    let effectiveModelId: string | null = null;
    if (settings.defaultProvider && settings.defaultModelId && isProviderConfigured(settings.defaultProvider)) {
      effectiveProvider = settings.defaultProvider;
      effectiveModelId = settings.defaultModelId;
    } else if (deps.defaultModel && isProviderConfigured(deps.defaultModel.provider)) {
      effectiveProvider = deps.defaultModel.provider;
      effectiveModelId = deps.defaultModel.modelId;
    } else {
      const firstGw = settings.customGateways.find(
        (g) => g.enabled && g.models.length > 0 && (g.secretName === null || hasSecretNamed(g.secretName)),
      );
      const gwModel = firstGw ? pickFirstGatewayChatModel(firstGw) : null;
      if (firstGw && gwModel) {
        effectiveProvider = firstGw.providerId;
        effectiveModelId = gwModel.id;
      } else {
        const firstBuiltin = providers.find((p) => !p.isCustomGateway && p.configured && p.models.length > 0);
        if (firstBuiltin) {
          effectiveProvider = firstBuiltin.providerId;
          effectiveModelId = firstBuiltin.models[0]!.id;
        }
      }
    }

    return c.json({
      ok: true,
      defaultProvider: settings.defaultProvider,
      defaultModelId: settings.defaultModelId,
      effectiveProvider,
      effectiveModelId,
      hasConfiguredModel: Boolean(effectiveProvider && effectiveModelId),
      providers,
    });
  });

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
