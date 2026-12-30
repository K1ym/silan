import fs from "node:fs";
import { z } from "zod";
import turnToolsCatalogJson from "../../../../config/turn-tools.json" with { type: "json" };
import { DEFAULT_S2_SYSTEM_PREAMBLE } from "../../../../packages/cognition/src/index.ts";
import type { ModelGatewayConfig } from "../../../../packages/contracts/src/index.ts";
import type { ExecutorPort } from "../../../../packages/ports/src/executor/index.ts";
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

export interface TurnToolCapabilityPolicy {
  readonly requiresFileWrite: boolean;
}

/**
 * Single code-owned executable registry and write-authorization table for the legacy turn tools.
 * Version-controlled `config/turn-tools.json` supplies descriptions, parameter schemas, tiers,
 * and priorities, but can neither register new executable tools nor weaken write gating.
 */
export const EXECUTABLE_TURN_TOOL_CAPABILITIES = Object.freeze({
  get_situation: Object.freeze({ requiresFileWrite: false }),
  memory_search: Object.freeze({ requiresFileWrite: false }),
  open_memory: Object.freeze({ requiresFileWrite: false }),
  read_mounted_file: Object.freeze({ requiresFileWrite: false }),
  write_mounted_file: Object.freeze({ requiresFileWrite: true }),
  undo_file_effect: Object.freeze({ requiresFileWrite: true }),
  revise_living_synthesis: Object.freeze({ requiresFileWrite: false }),
  retrieve_structural_tensions: Object.freeze({ requiresFileWrite: false }),
} as const satisfies Record<string, TurnToolCapabilityPolicy>);

export type TurnToolName = keyof typeof EXECUTABLE_TURN_TOOL_CAPABILITIES;

const TurnToolParametersSchema = z
  .object({
    type: z.literal("object"),
    properties: z.record(
      z.string().min(1),
      z.record(z.string(), z.unknown()).refine((node) => Object.keys(node).length > 0, {
        message: "Parameter property schema must not be empty",
      }),
    ),
    required: z.array(z.string().min(1)).optional(),
  })
  .catchall(z.unknown())
  .superRefine((params, ctx) => {
    if (!params.required) return;
    const seen = new Set<string>();
    for (const key of params.required) {
      if (seen.has(key)) {
        ctx.addIssue({ code: "custom", path: ["required"], message: `Duplicate required parameter '${key}'` });
      }
      seen.add(key);
      if (!Object.hasOwn(params.properties, key)) {
        ctx.addIssue({
          code: "custom",
          path: ["required"],
          message: `Required parameter '${key}' is not declared in properties`,
        });
      }
    }
  });

export const TurnToolCatalogEntrySchema = z
  .object({
    name: z.string().min(1).max(64),
    description: z.string().trim().min(1).max(1000),
    parameters: TurnToolParametersSchema,
    tier: z.enum(["core", "heavy"]),
    priority: z.number().int().min(0).max(10_000),
  })
  .strict();

export const TurnToolCatalogSchema = z
  .object({
    schemaVersion: z.literal(1),
    tools: z.array(TurnToolCatalogEntrySchema).min(1),
  })
  .strict();

export type TurnToolCatalogEntry = z.infer<typeof TurnToolCatalogEntrySchema>;
export type TurnToolCatalogDocument = z.infer<typeof TurnToolCatalogSchema>;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

/**
 * Validates version-controlled turn-tool catalog JSON against a code-owned executable
 * capability registry and materializes immutable `TurnToolDefinition` entries with
 * code-owned `requiresFileWrite`.
 */
export function buildTurnToolCatalog(
  rawCatalog: unknown,
  capabilities: Readonly<Record<string, TurnToolCapabilityPolicy>> = EXECUTABLE_TURN_TOOL_CAPABILITIES,
): readonly TurnToolDefinition[] {
  const parsed = TurnToolCatalogSchema.parse(rawCatalog);
  const seen = new Set<string>();
  const built: TurnToolDefinition[] = [];

  for (const entry of parsed.tools) {
    if (!Object.hasOwn(capabilities, entry.name)) {
      throw new Error(
        `TurnToolCatalogError: unknown tool '${entry.name}' is not registered in executable capabilities`,
      );
    }
    if (seen.has(entry.name)) {
      throw new Error(`TurnToolCatalogError: duplicate tool entry '${entry.name}'`);
    }
    seen.add(entry.name);

    const capability = capabilities[entry.name]!;
    const parameters = deepFreeze(structuredClone(entry.parameters));
    const def: TurnToolDefinition = capability.requiresFileWrite
      ? {
          name: entry.name,
          description: entry.description,
          parameters,
          tier: entry.tier,
          priority: entry.priority,
          requiresFileWrite: true,
        }
      : {
          name: entry.name,
          description: entry.description,
          parameters,
          tier: entry.tier,
          priority: entry.priority,
        };
    built.push(Object.freeze(def));
  }

  const missing = Object.keys(capabilities).filter((name) => !seen.has(name));
  if (missing.length > 0) {
    throw new Error(
      `TurnToolCatalogError: missing tool definition(s) for executable capability: ${missing.join(", ")}`,
    );
  }

  return Object.freeze(built);
}

export const SILAN_TURN_TOOLS: readonly TurnToolDefinition[] = buildTurnToolCatalog(turnToolsCatalogJson);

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

function hasPopulatedDirectory(dirPath: string | undefined): boolean {
  if (!dirPath) return false;
  try {
    return fs.statSync(dirPath).isDirectory() && fs.readdirSync(dirPath).length > 0;
  } catch {
    return false;
  }
}

/**
 * Checks whether a stored Bot's configured external CLI harness (`defaultHarness` / `harnessOverride`)
 * is actually runnable without an explicit per-turn `body.harness` request:
 * - Custom test factories/shims (`codexFactory`, `codexPathOverride`, `targetFactory`, custom `binaryPath`,
 *   `createSessionFn`, `configureModelRuntime`, or custom `ExecutorPort` mocks) run whenever `isAvailable()` is true.
 * - Default host CLIs run inside `--unshare-all` confinement (no host `~/.codex` or `~/.claude`), so they require
 *   an active credential (`apiKey`), an enabled custom gateway, or a populated `authProfileDir` (e.g. `antigravity`),
 *   and must not hijack in-memory test providers (`allowedEgressCount === 0`).
 */
export async function isConfiguredExternalHarnessRunnable(
  deps: GatewayLookupDeps & {
    readonly disableExternalHarnesses?: boolean;
    readonly executorRegistry: { getExact(harness: string): ExecutorPort | undefined };
  },
  params: {
    readonly lookupHarness: string;
    readonly provider?: string;
    readonly apiKey?: string;
    readonly allowedEgressCount: number;
  },
): Promise<boolean> {
  if (deps.disableExternalHarnesses) return false;
  const extAdapter = deps.executorRegistry.getExact(params.lookupHarness);
  if (!extAdapter) return false;
  const extRec = extAdapter as unknown as {
    usesDefaultHostBinary?: boolean;
    hasCustomFactory?: boolean;
    codexPathOverride?: string;
    hasCustomSessionFactory?: boolean;
    configureModelRuntime?: unknown;
    opts?: {
      targetFactory?: unknown;
      command?: string;
      authProfileDir?: string;
    };
  };
  const isDefaultHostCodex =
    params.lookupHarness === "codex" && extRec.hasCustomFactory === false && !extRec.codexPathOverride;
  const isDefaultHostClaude = params.lookupHarness === "claude" && extRec.usesDefaultHostBinary === true;
  const isDefaultHostPi =
    params.lookupHarness === "pi" && extRec.hasCustomSessionFactory === false && !extRec.configureModelRuntime;
  const isDefaultHostAcp =
    (params.lookupHarness === "acp" || params.lookupHarness === "antigravity") &&
    Boolean(extRec.opts) &&
    !extRec.opts?.targetFactory &&
    (!extRec.opts?.command || extRec.opts.command === "agy");
  const usesDefaultHostCli = isDefaultHostCodex || isDefaultHostClaude || isDefaultHostPi || isDefaultHostAcp;
  if (usesDefaultHostCli) {
    if (
      params.provider &&
      deps.modelPort.hasRegisteredProvider(params.provider) &&
      params.allowedEgressCount === 0
    ) {
      return false;
    }
    const customGw = params.provider ? findConfiguredCustomGateway(deps, params.provider) : undefined;
    const hasCustomGwAuth = Boolean(
      customGw && customGw.enabled && (customGw.secretName === null || Boolean(params.apiKey)),
    );
    const hasApiKeyAuth = Boolean(params.apiKey);
    const hasAcpProfileAuth = isDefaultHostAcp && hasPopulatedDirectory(extRec.opts?.authProfileDir);
    if (!(hasApiKeyAuth || hasCustomGwAuth || hasAcpProfileAuth)) {
      return false;
    }
  }
  const avail = await extAdapter.isAvailable().catch(() => ({ available: false }));
  return Boolean(avail.available);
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
