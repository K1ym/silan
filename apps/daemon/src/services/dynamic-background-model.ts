import type { RuntimeModelSettings } from "../../../../packages/contracts/src/index.ts";
import type { ResolvedDirectModelConfig } from "../../../../packages/ports/src/index.ts";
import {
  estimateModelPricingCostUsd,
  type ModelPort,
  type ResolvedModelProfile,
} from "../../../../packages/ports/src/model/index.ts";
import type { CredentialVault } from "../../../../packages/secrets/src/index.ts";
import { canCallProviderModel, findConfiguredCustomGateway, resolveProviderApiKey } from "../runtime/tools.ts";
import type { DaemonStore } from "../stores/daemon-store.ts";
import type { DaemonAuthContext, DaemonDefaultModelConfig } from "../types.ts";

export interface BackgroundModelHealthEntry {
  consecutiveFailures: number;
  consecutiveJsonRejections: number;
  cooldownUntilMs: number;
  ewmaLatencyMs: number | null;
  totalSuccesses: number;
}

function makeModelKey(provider: string, modelId: string): string {
  return `${provider.trim().toLowerCase()}/${modelId.trim()}`;
}

/**
 * Tracks per-`(provider, modelId)` live health, HTTP 429 cooldowns, JSON quality rejections,
 * and observed EWMA latency so background cognition dynamically routes around degraded or
 * rate-limited models without hardcoded vendor model lists.
 */
export class BackgroundModelHealthTracker {
  private readonly entries = new Map<string, BackgroundModelHealthEntry>();
  private readonly unsubscribeRateLimit?: () => void;

  constructor(opts?: { readonly modelPort?: Pick<ModelPort, "onRateLimit">; readonly nowMs?: () => number }) {
    if (opts?.modelPort && typeof opts.modelPort.onRateLimit === "function") {
      const nowFn = opts.nowMs ?? (() => Date.now());
      this.unsubscribeRateLimit = opts.modelPort.onRateLimit((ev) => {
        const key = makeModelKey(ev.provider, ev.modelId);
        const cur = this.getOrCreate(key);
        const backoffMs = Math.max(5_000, Math.min(300_000, ev.retryAfterMs ?? 30_000));
        cur.cooldownUntilMs = Math.max(cur.cooldownUntilMs, nowFn() + backoffMs);
      });
    }
  }

  private getOrCreate(key: string): BackgroundModelHealthEntry {
    let cur = this.entries.get(key);
    if (!cur) {
      cur = {
        consecutiveFailures: 0,
        consecutiveJsonRejections: 0,
        cooldownUntilMs: 0,
        ewmaLatencyMs: null,
        totalSuccesses: 0,
      };
      this.entries.set(key, cur);
    }
    return cur;
  }

  getSnapshot(provider: string, modelId: string): Readonly<BackgroundModelHealthEntry> {
    const cur = this.entries.get(makeModelKey(provider, modelId));
    return (
      cur ?? {
        consecutiveFailures: 0,
        consecutiveJsonRejections: 0,
        cooldownUntilMs: 0,
        ewmaLatencyMs: null,
        totalSuccesses: 0,
      }
    );
  }

  recordOutcome(params: {
    provider: string;
    modelId: string;
    ok: boolean;
    latencyMs?: number;
    rejectedJson?: boolean;
    rateLimited?: boolean;
    retryAfterMs?: number;
    nowMs: number;
  }): void {
    const cur = this.getOrCreate(makeModelKey(params.provider, params.modelId));
    if (params.rateLimited) {
      const backoffMs = Math.max(5_000, Math.min(300_000, params.retryAfterMs ?? 30_000));
      cur.cooldownUntilMs = Math.max(cur.cooldownUntilMs, params.nowMs + backoffMs);
      cur.consecutiveFailures += 1;
      return;
    }
    if (params.ok && !params.rejectedJson) {
      cur.consecutiveFailures = 0;
      cur.consecutiveJsonRejections = 0;
      cur.totalSuccesses += 1;
      if (typeof params.latencyMs === "number" && Number.isFinite(params.latencyMs) && params.latencyMs >= 0) {
        cur.ewmaLatencyMs =
          cur.ewmaLatencyMs === null
            ? params.latencyMs
            : Math.round(cur.ewmaLatencyMs * 0.7 + params.latencyMs * 0.3);
      }
      return;
    }
    cur.consecutiveFailures += 1;
    if (params.rejectedJson) {
      cur.consecutiveJsonRejections += 1;
    }
  }

  close(): void {
    this.unsubscribeRateLimit?.();
  }
}

export interface SelectDynamicBackgroundModelParams {
  readonly spaceId: string | null;
  readonly purpose?: string;
  readonly explicitProvider?: string;
  readonly explicitModelId?: string;
  readonly preferredProvider?: string;
  readonly preferredModelId?: string;
  readonly estimatedInputChars?: number;
  readonly excludeModels?: ReadonlyArray<{ readonly provider: string; readonly modelId: string }>;
  readonly settings: RuntimeModelSettings;
  readonly defaultModel?: DaemonDefaultModelConfig;
  readonly modelPort: ModelPort;
  readonly vault: CredentialVault;
  readonly store: Pick<DaemonStore, "getSpace">;
  readonly hasInjectedModels: boolean;
  readonly healthTracker?: BackgroundModelHealthTracker;
  readonly nowMs: number;
}

interface ScoredCandidate {
  readonly config: ResolvedDirectModelConfig;
  readonly profile: ResolvedModelProfile;
  readonly trustTier: 0 | 1;
  readonly isPreferredExact: boolean;
  readonly isDefaultExact: boolean;
  readonly inCooldown: boolean;
  readonly healthPenalty: number;
  readonly fitsContext: boolean;
  readonly estCostUsd: number | null;
  readonly ewmaLatencyMs: number | null;
}

/**
 * Dynamically selects the optimal callable `(provider, modelId)` for background cognition
 * (zero hardcoded vendor model string lists):
 * - Preserves Data Sovereignty: prioritizes models within the active turn's provider/gateway
 *   (`trustTier = 0`) so local or private-gateway conversations never silently egress to another vendor.
 * - Filters & Ranks by Context Fitness, Live Health (429 cooldown & JSON reliability),
 *   Verified Marginal USD Cost (preferring cost-efficient models on multi-model providers/gateways while
 *   automatically scaling UP to large-window models on long turns), and Calibrated Latency.
 */
export async function selectDynamicBackgroundModel(
  params: SelectDynamicBackgroundModelParams,
): Promise<ResolvedDirectModelConfig | null> {
  const {
    spaceId,
    explicitProvider,
    explicitModelId,
    preferredProvider,
    preferredModelId,
    settings,
    defaultModel,
    modelPort,
    vault,
    store,
    hasInjectedModels,
    healthTracker,
    nowMs,
  } = params;

  const lookupDeps = {
    vault,
    modelPort,
    getRuntimeModelSettings: () => settings,
    hasInjectedModels,
  };
  const space = spaceId ? store.getSpace(spaceId) : null;
  const bgAuth: DaemonAuthContext =
    space?.spaceKind === "shared"
      ? { ok: true, principal: "system:background_cognition", isHuman: false, spaceId }
      : { ok: true, principal: "system:background_cognition", isHuman: true };

  const excludedKeys = new Set(
    (params.excludeModels ?? []).map((m) => makeModelKey(m.provider, m.modelId)),
  );
  const apiKeyCache = new Map<string, string | undefined>();
  const getApiKey = async (prov: string): Promise<string | undefined> => {
    const k = prov.trim().toLowerCase();
    if (apiKeyCache.has(k)) return apiKeyCache.get(k);
    const resolved = await resolveProviderApiKey(lookupDeps, prov, spaceId, bgAuth);
    apiKeyCache.set(k, resolved);
    return resolved;
  };

  const tryBuildConfig = async (prov: string, mod: string): Promise<ResolvedDirectModelConfig | null> => {
    const p = prov.trim();
    const m = mod.trim();
    if (!p || !m) return null;
    if (excludedKeys.has(makeModelKey(p, m))) return null;
    const customGw = findConfiguredCustomGateway(lookupDeps, p);
    if (customGw && !customGw.enabled) return null;
    const apiKey = await getApiKey(p);
    if (!canCallProviderModel(lookupDeps, p, m, apiKey)) return null;
    return {
      provider: p,
      modelId: m,
      ...(apiKey ? { apiKey } : {}),
      ...(customGw ? { baseUrl: customGw.baseUrl, apiFormat: customGw.apiFormat } : {}),
    };
  };

  const budgetStatus = modelPort.getBudgetStatus();
  const requireKnownPricing = budgetStatus.enabled && !budgetStatus.allowUnpricedUsage;

  // 1. Caller explicitly pinned exact `(provider, modelId)`
  if (explicitProvider && explicitModelId) {
    const cfg = await tryBuildConfig(explicitProvider, explicitModelId);
    if (!cfg) return null;
    if (requireKnownPricing) {
      const profile = modelPort.resolveModelProfile(cfg.provider, cfg.modelId);
      if (profile.pricing.status !== "known") return null;
    }
    return cfg;
  }

  const activeDefault =
    settings.defaultProvider && settings.defaultModelId
      ? { provider: settings.defaultProvider, modelId: settings.defaultModelId }
      : defaultModel;

  // 2. Discover candidate models in 2 strict trust-domain tiers
  const rawCandidates: Array<{ provider: string; modelId: string; trustTier: 0 | 1 }> = [];
  const seenKeys = new Set<string>();
  const pushCandidate = (prov: string | undefined, mod: string | undefined, trustTier: 0 | 1) => {
    const p = prov?.trim();
    const m = mod?.trim();
    if (!p || !m) return;
    const key = makeModelKey(p, m);
    if (seenKeys.has(key) || excludedKeys.has(key)) return;
    seenKeys.add(key);
    rawCandidates.push({ provider: p, modelId: m, trustTier });
  };
  const expandProviderCatalog = (prov: string | undefined, trustTier: 0 | 1) => {
    const p = prov?.trim();
    if (!p) return;
    const customGw = findConfiguredCustomGateway(lookupDeps, p);
    if (customGw) {
      if (!customGw.enabled) return;
      for (const m of customGw.models) {
        pushCandidate(p, m.id, trustTier);
      }
      return;
    }
    for (const prof of modelPort.listRegisteredModelProfiles({ provider: p })) {
      pushCandidate(p, prof.modelId, trustTier);
    }
  };

  const tier0Provider = explicitProvider?.trim() || preferredProvider?.trim();
  if (tier0Provider) {
    if (preferredModelId && preferredProvider?.trim().toLowerCase() === tier0Provider.toLowerCase()) {
      pushCandidate(tier0Provider, preferredModelId, 0);
    }
    if (activeDefault && activeDefault.provider.trim().toLowerCase() === tier0Provider.toLowerCase()) {
      pushCandidate(tier0Provider, activeDefault.modelId, 0);
    }
    expandProviderCatalog(tier0Provider, 0);
  }

  if (!explicitProvider && activeDefault) {
    const sameAsTier0 =
      Boolean(tier0Provider) && activeDefault.provider.trim().toLowerCase() === tier0Provider!.toLowerCase();
    const fallbackTier: 0 | 1 = tier0Provider ? (sameAsTier0 ? 0 : 1) : 0;
    pushCandidate(activeDefault.provider, activeDefault.modelId, fallbackTier);
    expandProviderCatalog(activeDefault.provider, fallbackTier);
  }

  const estInputTokens = Math.max(256, Math.ceil((params.estimatedInputChars ?? 2_400) / 3));
  const requiredWindow = estInputTokens + 1_024;

  const scored: ScoredCandidate[] = [];
  for (const cand of rawCandidates) {
    const cfg = await tryBuildConfig(cand.provider, cand.modelId);
    if (!cfg) continue;
    const profile = modelPort.resolveModelProfile(cfg.provider, cfg.modelId);
    const health = healthTracker?.getSnapshot(cfg.provider, cfg.modelId);
    const inCooldown = Boolean(health && health.cooldownUntilMs > nowMs);
    const healthPenalty =
      (inCooldown ? 1_000_000 : 0) +
      (health?.consecutiveFailures ?? 0) * 10_000 +
      (health?.consecutiveJsonRejections ?? 0) * 25_000;
    const fitsContext = profile.contextWindow >= requiredWindow;
    const estCostUsd = estimateModelPricingCostUsd({
      pricing: profile.pricing,
      inputTokens: estInputTokens,
      outputTokens: 800,
      cacheRetention: "none",
      mode: "conservative",
    });
    const isPreferredExact =
      Boolean(preferredProvider && preferredModelId) &&
      makeModelKey(cfg.provider, cfg.modelId) === makeModelKey(preferredProvider!, preferredModelId!);
    const isDefaultExact =
      Boolean(activeDefault) &&
      makeModelKey(cfg.provider, cfg.modelId) === makeModelKey(activeDefault!.provider, activeDefault!.modelId);
    scored.push({
      config: cfg,
      profile,
      trustTier: cand.trustTier,
      isPreferredExact,
      isDefaultExact,
      inCooldown,
      healthPenalty,
      fitsContext,
      estCostUsd,
      ewmaLatencyMs: health?.ewmaLatencyMs ?? null,
    });
  }

  if (scored.length === 0) return null;

  // Enforce budget pricing gate when user disallows unpriced usage
  const pricingFiltered = requireKnownPricing
    ? (() => {
        const knownOnly = scored.filter((s) => s.profile.pricing.status === "known");
        return knownOnly.length > 0 ? knownOnly : [];
      })()
    : scored;
  if (pricingFiltered.length === 0) return null;

  // Prefer Tier-0 (same provider/gateway trust domain) unless every Tier-0 model is unhealthy/in-cooldown and Tier-1 has a healthy fallback
  const tier0Healthy = pricingFiltered.filter((s) => s.trustTier === 0 && !s.inCooldown && s.fitsContext);
  const tier0Any = pricingFiltered.filter((s) => s.trustTier === 0);
  const pool =
    tier0Healthy.length > 0
      ? tier0Healthy
      : pricingFiltered.some((s) => !s.inCooldown && s.fitsContext)
        ? pricingFiltered.filter((s) => !s.inCooldown && s.fitsContext)
        : tier0Any.length > 0
          ? tier0Any
          : pricingFiltered;

  pool.sort((a, b) => {
    if (a.trustTier !== b.trustTier) return a.trustTier - b.trustTier;
    if (a.fitsContext !== b.fitsContext) return a.fitsContext ? -1 : 1;
    if (a.healthPenalty !== b.healthPenalty) return a.healthPenalty - b.healthPenalty;

    // When both candidates have verified pricing, dynamically prefer lower marginal USD cost
    if (a.estCostUsd !== null && b.estCostUsd !== null && Math.abs(a.estCostUsd - b.estCostUsd) > 1e-9) {
      return a.estCostUsd - b.estCostUsd;
    }
    // When both have observed latency measurements, prefer meaningfully faster candidate (>25% faster)
    if (a.ewmaLatencyMs !== null && b.ewmaLatencyMs !== null && Math.abs(a.ewmaLatencyMs - b.ewmaLatencyMs) > 250) {
      return a.ewmaLatencyMs - b.ewmaLatencyMs;
    }
    // Tie-breaker for unpriced / unmeasured models on the same gateway: prefer the turn's active model or configured default
    if (a.isPreferredExact !== b.isPreferredExact) return a.isPreferredExact ? -1 : 1;
    if (a.isDefaultExact !== b.isDefaultExact) return a.isDefaultExact ? -1 : 1;
    if (a.estCostUsd !== null && b.estCostUsd === null) return -1;
    if (a.estCostUsd === null && b.estCostUsd !== null) return 1;
    return a.config.modelId.localeCompare(b.config.modelId);
  });

  return pool[0]?.config ?? null;
}
