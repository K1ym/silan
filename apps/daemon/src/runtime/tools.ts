import { DEFAULT_S2_SYSTEM_PREAMBLE } from "../../../../packages/cognition/src/index.ts";
import type { ModelGatewayConfig } from "../../../../packages/contracts/src/index.ts";
import {
  assertStaticPrefixCacheSafe,
  type TurnToolDefinition,
} from "../../../../packages/ports/src/model/index.ts";
import {
  acquireEnvLease,
  createPatternStreamingScrubber,
  getPatternOnlySecretScanner,
  OutputRedactor,
  scrubSecretPatterns,
  zeroBuffer,
  type PreSendSecretScanner,
  type RuntimeCredentialLease,
} from "../../../../packages/secrets/src/index.ts";
import { isUnrestrictedHuman } from "../routes/helpers.ts";
import type { AuthSecurityDeps, CognitionRuntimeDeps, RouteStorageCoreDeps } from "../types.ts";

type GatewayLookupDeps = Pick<CognitionRuntimeDeps, "modelPort" | "getRuntimeModelSettings">;
type ModelCallDeps = Pick<CognitionRuntimeDeps, "modelPort" | "getRuntimeModelSettings" | "hasInjectedModels">;
type ApiKeyDeps = Pick<AuthSecurityDeps, "vault"> & GatewayLookupDeps;
type CredentialLeaseDeps = Pick<RouteStorageCoreDeps, "kernel"> & ApiKeyDeps;
import { collectBuiltinProviderIds } from "../stores/settings.ts";
import type { DaemonAuthContext } from "../types.ts";

export { getPatternOnlySecretScanner, scrubSecretPatterns };

/**
 * Selects the caller-scoped pre-send secret scanner:
 * - Unrestricted human callers get `deps.scanner` (patterns + active vault secrets).
 * - Non-human / space-scoped callers get the shared pattern-only scanner (zero vault oracle).
 */
export function getScannerForAuth(
  deps: Pick<AuthSecurityDeps, "scanner">,
  auth: DaemonAuthContext,
): PreSendSecretScanner {
  return isUnrestrictedHuman(auth) ? deps.scanner : getPatternOnlySecretScanner();
}

/**
 * Selects the caller-authorized pre-send secret scanner for Space turns and S2 control routes (`RT-W2-B3`):
 * - Non-human callers ALWAYS receive the pattern-only scanner (zero Vault existence / secretName oracle).
 * - Space-scoped human callers (and Shared Space humans) receive ONLY that Space's scanner.
 * - Unrestricted humans on personal Spaces receive `deps.scanner`.
 */
export function getCallerSpaceScanner(
  deps: Pick<AuthSecurityDeps, "scanner" | "getScannerForSpace">,
  auth: DaemonAuthContext,
  space: { id: string; spaceKind?: string } | null,
): PreSendSecretScanner {
  if (space?.spaceKind === "shared") {
    return auth.isHuman === true ? deps.getScannerForSpace(space.id) : getPatternOnlySecretScanner();
  }
  if (isUnrestrictedHuman(auth)) return deps.scanner;
  if (auth.isHuman === true && space) return deps.getScannerForSpace(space.id);
  return getPatternOnlySecretScanner();
}

/** Static Silan OS prompt prefix — strictly free of volatile timestamps to preserve prompt caching. */
export const STATIC_SILAN_SYSTEM_PREFIX = DEFAULT_S2_SYSTEM_PREAMBLE;

assertStaticPrefixCacheSafe(STATIC_SILAN_SYSTEM_PREFIX);

export const SILAN_TURN_TOOLS: readonly TurnToolDefinition[] = [
  {
    name: "get_situation",
    description: "Read compact zero-LLM SituationFrame for the active Space.",
    parameters: { type: "object", properties: { spaceId: { type: "string" } }, required: ["spaceId"] },
    tier: "core",
    priority: 100,
  },
  {
    name: "memory_search",
    description: "Search L2 white-box memory within the active Space.",
    parameters: {
      type: "object",
      properties: { query: { type: "string" }, limit: { type: "integer" } },
      required: ["query"],
    },
    tier: "core",
    priority: 90,
  },
  {
    name: "open_memory",
    description: "Open a single memory entry and its verbatim evidenceQuote.",
    parameters: { type: "object", properties: { memoryId: { type: "string" } }, required: ["memoryId"] },
    tier: "core",
    priority: 80,
  },
  {
    name: "read_mounted_file",
    description: "Read a whitelisted file inside the Space's mounted plain folders via PathGuard.",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    tier: "heavy",
    priority: 70,
  },
  {
    name: "write_mounted_file",
    description: "Write a file via Ring-0 2PC with encrypted pre-image capture and 1-click undo.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, content: { type: "string" }, requireApproval: { type: "boolean" } },
      required: ["path", "content"],
    },
    tier: "heavy",
    priority: 65,
    requiresFileWrite: true,
  },
  {
    name: "undo_file_effect",
    description: "Conflict-safe undo of a confirmed local file write (preserves external human edits).",
    parameters: { type: "object", properties: { effectId: { type: "string" } }, required: ["effectId"] },
    tier: "heavy",
    priority: 60,
    requiresFileWrite: true,
  },
  {
    name: "revise_living_synthesis",
    description: "Submit line-hash guarded incremental revision to the 6-section Living Synthesis.",
    parameters: {
      type: "object",
      properties: { expectedBaseRevision: { type: "integer" }, operations: { type: "array" } },
      required: ["operations"],
    },
    tier: "heavy",
    priority: 55,
  },
  {
    name: "retrieve_structural_tensions",
    description: "Query de-nouned TensionCards for zero-keyword cross-domain analogies with silence gate.",
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    tier: "heavy",
    priority: 50,
  },
];

/** Built-in provider secret lookup aliases aligned 100% with packages/ports/src/model/probe.ts. */
const PROVIDER_VAULT_ALIASES: Readonly<Record<string, readonly string[]>> = {
  openai: ["OPENAI_API_KEY", "OPENAI"],
  "openai-compatible": ["SILAN_OPENAI_API_KEY", "OPENAI_API_KEY", "OPENAI-COMPATIBLE"],
  anthropic: ["ANTHROPIC_API_KEY", "ANTHROPIC"],
  google: ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GEMINI", "GOOGLE"],
  openrouter: ["OPENROUTER_API_KEY", "OPENROUTER"],
  deepseek: ["DEEPSEEK_API_KEY", "DEEPSEEK"],
  xai: ["XAI_API_KEY", "XAI"],
  groq: ["GROQ_API_KEY", "GROQ"],
  mistral: ["MISTRAL_API_KEY", "MISTRAL"],
};

const PROVIDER_ENV_VARS: Readonly<Record<string, readonly string[]>> = {
  openai: ["OPENAI_API_KEY"],
  "openai-compatible": ["SILAN_OPENAI_API_KEY", "OPENAI_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
  google: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  xai: ["XAI_API_KEY"],
  groq: ["GROQ_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
};

const SAFE_PROVIDER_SLUG_RX = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export function findConfiguredCustomGateway(
  deps: GatewayLookupDeps,
  provider: string | undefined,
): ModelGatewayConfig | undefined {
  const clean = provider?.trim().toLowerCase();
  if (!clean || collectBuiltinProviderIds(deps.modelPort).has(clean)) return undefined;
  return deps
    .getRuntimeModelSettings()
    .customGateways.find((g) => g.providerId.toLowerCase() === clean);
}

export function canCallProviderModel(
  deps: ModelCallDeps,
  provider: string | undefined,
  modelId: string | undefined,
  apiKey: string | undefined,
): boolean {
  if (!provider || !modelId) return false;
  const customGw = findConfiguredCustomGateway(deps, provider);
  if (customGw) {
    if (!customGw.enabled) return false;
    return customGw.secretName === null || Boolean(apiKey);
  }
  return Boolean(deps.hasInjectedModels || apiKey);
}

function readEnvValue(varName: string): string | undefined {
  const direct = process.env[varName];
  if (direct && direct.trim().length > 0) return direct.trim();
  const upper = varName.toUpperCase();
  if (upper !== varName) {
    const upperVal = process.env[upper];
    if (upperVal && upperVal.trim().length > 0) return upperVal.trim();
  }
  return undefined;
}

export async function resolveProviderApiKey(
  deps: ApiKeyDeps,
  provider: string,
  spaceId: string | null,
  auth: DaemonAuthContext,
): Promise<string | undefined> {
  const cleanProvider = provider.trim();
  if (!cleanProvider) return undefined;
  const allowGlobal = auth.isHuman === true;
  const unrestricted = isUnrestrictedHuman(auth);

  // 1. Custom gateway isolation: ONLY look up that gateway's configured secretName (NEVER leak OPENAI_API_KEY!).
  const customGw = findConfiguredCustomGateway(deps, cleanProvider);
  if (customGw) {
    if (!customGw.enabled || !customGw.secretName) return undefined;
    try {
      const resolved = await deps.vault.resolveSecretValue({
        name: customGw.secretName,
        callerSpaceId: spaceId,
        allowGlobal,
        caseInsensitive: true,
      });
      if (resolved.value) return resolved.value;
    } catch {
      // Not stored in vault; fall back to env only for unrestricted human
    }
    return unrestricted ? readEnvValue(customGw.secretName) : undefined;
  }

  // 2. Built-in provider aliases OR <UPPER_PROVIDER>_API_KEY ONLY when registered in deps.modelPort.
  const lower = cleanProvider.toLowerCase();
  let vaultCandidates = PROVIDER_VAULT_ALIASES[lower];
  let envCandidates = PROVIDER_ENV_VARS[lower];
  if (!vaultCandidates) {
    if (!SAFE_PROVIDER_SLUG_RX.test(cleanProvider) || !deps.modelPort.hasRegisteredProvider(cleanProvider)) {
      return undefined;
    }
    const derivedKeyName = `${cleanProvider.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`;
    vaultCandidates = [derivedKeyName];
    envCandidates = [derivedKeyName];
  }

  // Pass 1: Caller space secrets (exact before case-insensitive) always win over global secrets across aliases.
  if (spaceId !== null) {
    for (const name of vaultCandidates) {
      try {
        const resolved = await deps.vault.resolveSecretValue({
          name,
          callerSpaceId: spaceId,
          allowGlobal: false,
          caseInsensitive: true,
        });
        if (resolved.value) return resolved.value;
      } catch {
        // Try next alias in caller space
      }
    }
  }

  // Pass 2: Global vault secrets (human callers only).
  if (allowGlobal) {
    for (const name of vaultCandidates) {
      try {
        const resolved = await deps.vault.resolveSecretValue({
          name,
          callerSpaceId: null,
          allowGlobal: true,
          caseInsensitive: true,
        });
        if (resolved.value) return resolved.value;
      } catch {
        // Try next global alias
      }
    }
  }

  // Pass 3: Environment fallback strictly for unrestricted human callers.
  if (unrestricted && envCandidates) {
    for (const envName of envCandidates) {
      const envVal = readEnvValue(envName);
      if (envVal) return envVal;
    }
  }
  return undefined;
}

function createEphemeralMemoryLease(params: {
  name: string;
  value: string;
  callerSpaceId: string | null;
  purpose: string;
  signal?: AbortSignal;
}): RuntimeCredentialLease {
  const buf = Buffer.from(params.value, "utf8");
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (params.signal) params.signal.removeEventListener("abort", dispose);
    zeroBuffer(buf);
  };
  if (params.signal?.aborted) {
    dispose();
    throw new Error("LeaseAborted: AbortSignal already aborted");
  }
  params.signal?.addEventListener("abort", dispose, { once: true });
  const expiresAtMs = Date.now() + 60_000;
  return {
    purpose: params.purpose,
    callerSpaceId: params.callerSpaceId,
    leasedNames: [params.name],
    expiresAtMs,
    isDisposed: () => disposed,
    getBuffer(name: string): Buffer {
      if (disposed) throw new Error("LeaseExpiredOrRevoked: credential lease is no longer active");
      if (name !== params.name) throw new Error(`LeaseSecretNotFound: '${name}' not in lease`);
      return buf;
    },
    async withInjectedEnv<T>(baseEnv: Readonly<Record<string, string | undefined>>, fn: (env: Record<string, string | undefined>) => Promise<T> | T): Promise<T> {
      if (disposed) throw new Error("LeaseExpiredOrRevoked: credential lease is no longer active");
      const injectedEnv: Record<string, string | undefined> = { ...baseEnv, [params.name]: buf.toString("utf8") };
      try {
        return await fn(injectedEnv);
      } finally {
        delete injectedEnv[params.name];
        dispose();
      }
    },
    dispose,
    [Symbol.dispose](): void { dispose(); },
  };
}

/**
 * Acquires a RAM-only `RuntimeCredentialLease` for a provider secret (`C1-H5`) without binding
 * `OutputRedactor` to lease abort (so step streaming `flush()` finishes before matcher cleanup).
 */
export async function acquireProviderCredentialLease(params: {
  deps: CredentialLeaseDeps;
  provider: string;
  spaceId: string | null;
  auth: DaemonAuthContext;
  purpose: string;
  signal?: AbortSignal;
  ttlMs?: number;
}): Promise<{ lease: RuntimeCredentialLease; secretName: string } | null> {
  const { deps, provider, spaceId, auth, purpose, signal, ttlMs } = params;
  const cleanProvider = provider.trim();
  if (!cleanProvider) return null;
  const allowGlobal = auth.isHuman === true;
  const unrestricted = isUnrestrictedHuman(auth);
  const getAuthorityEpoch = () => deps.kernel.getAuthorityEpoch();

  const tryVaultLease = async (name: string, targetSpaceId: string | null, allowGlob: boolean) => {
    try {
      const lease = await acquireEnvLease(deps.vault, {
        callerSpaceId: targetSpaceId,
        secretNames: [name],
        allowGlobal: allowGlob,
        caseInsensitive: true,
        ttlMs: ttlMs ?? 60_000,
        purpose,
        signal,
        getAuthorityEpoch,
      });
      return { lease, secretName: name };
    } catch {
      return null;
    }
  };

  const customGw = findConfiguredCustomGateway(deps, cleanProvider);
  if (customGw) {
    if (!customGw.enabled || !customGw.secretName) return null;
    const vaulted = await tryVaultLease(customGw.secretName, spaceId, allowGlobal);
    if (vaulted) return vaulted;
    const envVal = unrestricted ? readEnvValue(customGw.secretName) : undefined;
    return envVal
      ? { lease: createEphemeralMemoryLease({ name: customGw.secretName, value: envVal, callerSpaceId: spaceId, purpose, signal }), secretName: customGw.secretName }
      : null;
  }

  const lower = cleanProvider.toLowerCase();
  let vaultCandidates = PROVIDER_VAULT_ALIASES[lower];
  let envCandidates = PROVIDER_ENV_VARS[lower];
  if (!vaultCandidates) {
    if (!SAFE_PROVIDER_SLUG_RX.test(cleanProvider) || !deps.modelPort.hasRegisteredProvider(cleanProvider)) return null;
    const derived = `${cleanProvider.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`;
    vaultCandidates = [derived];
    envCandidates = [derived];
  }
  if (spaceId !== null) {
    for (const name of vaultCandidates) {
      const hit = await tryVaultLease(name, spaceId, false);
      if (hit) return hit;
    }
  }
  if (allowGlobal) {
    for (const name of vaultCandidates) {
      const hit = await tryVaultLease(name, null, true);
      if (hit) return hit;
    }
  }
  if (unrestricted && envCandidates) {
    for (const envName of envCandidates) {
      const envVal = readEnvValue(envName);
      if (envVal) {
        return { lease: createEphemeralMemoryLease({ name: envName, value: envVal, callerSpaceId: spaceId, purpose, signal }), secretName: envName };
      }
    }
  }
  return null;
}

/**
 * Builds a scope-isolated per-turn OutputRedactor that covers the caller's authorized redaction
 * scope PLUS any active provider API key resolved for this turn, without exposing other spaces' secrets.
 */
export function buildTurnRedactor(
  baseRedactor: OutputRedactor,
  apiKey?: string,
): { pushText: (delta: string) => string; flushText: () => string; pushThinking: (delta: string) => string; flushThinking: () => string; redactText: (s: string) => string; redactUnknown: <T>(v: T) => T; executorRedactor: OutputRedactor; clear: () => void } {
  const keyRedactor = apiKey && apiKey.length >= 4 ? new OutputRedactor() : null;
  if (keyRedactor && apiKey) keyRedactor.register("provider_api_key", apiKey);
  const executorRedactor = baseRedactor.clone();
  if (apiKey && apiKey.length >= 4) executorRedactor.register("provider_api_key", apiKey);

  const redactBoth = (s: string): string => {
    let out = baseRedactor.size() > 0 ? baseRedactor.redactText(s) : s;
    if (keyRedactor) out = keyRedactor.redactText(out);
    return scrubSecretPatterns(out);
  };

  const scrubUnknownPatterns = <T>(input: T, seen = new WeakSet<object>()): T => {
    if (typeof input === "string") return scrubSecretPatterns(input) as unknown as T;
    if (input === null || typeof input !== "object") return input;
    if (input instanceof Error) {
      const cloned = new Error(scrubSecretPatterns(input.message));
      cloned.name = input.name;
      if (input.stack) cloned.stack = scrubSecretPatterns(input.stack);
      return cloned as unknown as T;
    }
    if (seen.has(input as object)) return "[Circular]" as unknown as T;
    seen.add(input as object);
    if (Array.isArray(input)) return input.map((item) => scrubUnknownPatterns(item, seen)) as unknown as T;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      out[k] = scrubUnknownPatterns(v, seen);
    }
    return out as T;
  };

  const makeStream = () => {
    let bufBase = "";
    let bufKey = "";
    const patternScrubber = createPatternStreamingScrubber();
    return {
      push(chunk: string): string {
        if (!chunk) return "";
        let mid = chunk;
        if (baseRedactor.size() > 0) {
          bufBase += chunk;
          const r1 = baseRedactor.redactSafeStreamingPrefix(bufBase);
          bufBase = r1.remainder;
          mid = r1.emitted;
        }
        if (!mid) return "";
        if (keyRedactor) {
          bufKey += mid;
          const r2 = keyRedactor.redactSafeStreamingPrefix(bufKey);
          bufKey = r2.remainder;
          mid = r2.emitted;
        }
        if (!mid) return "";
        return patternScrubber.push(mid);
      },
      flush(): string {
        let mid = "";
        if (bufBase) {
          mid = baseRedactor.size() > 0 ? baseRedactor.redactText(bufBase) : bufBase;
          bufBase = "";
        }
        if (keyRedactor) {
          const all = bufKey + mid;
          bufKey = "";
          mid = all ? keyRedactor.redactText(all) : "";
        }
        const p1 = mid ? patternScrubber.push(mid) : "";
        return `${p1}${patternScrubber.flush()}`;
      },
    };
  };

  const textStream = makeStream();
  const thinkingStream = makeStream();
  return {
    pushText: textStream.push,
    flushText: textStream.flush,
    pushThinking: thinkingStream.push,
    flushThinking: thinkingStream.flush,
    redactText: redactBoth,
    redactUnknown<T>(v: T): T {
      let out = baseRedactor.size() > 0 ? baseRedactor.redactUnknown(v) : v;
      if (keyRedactor) out = keyRedactor.redactUnknown(out);
      return scrubUnknownPatterns(out);
    },
    executorRedactor,
    clear() {
      keyRedactor?.clear();
      executorRedactor.clear();
    },
  };
}

export function formatSseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}
