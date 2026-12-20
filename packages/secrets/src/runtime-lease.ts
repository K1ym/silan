import type { CredentialVault } from "./credential-vault.ts";
import { zeroBuffer } from "./fs-atomic.ts";
import type { OutputRedactor } from "./output-redactor.ts";

export interface AcquireEnvLeaseOptions {
  callerSpaceId: string | null;
  secretNames: readonly string[];
  allowGlobal?: boolean;
  ttlMs?: number;
  purpose: string;
  redactor?: OutputRedactor;
  signal?: AbortSignal;
  envVarMap?: Readonly<Record<string, string>>;
  getAuthorityEpoch?: () => number;
  caseInsensitive?: boolean;
}

export interface RuntimeCredentialLease {
  readonly purpose: string;
  readonly callerSpaceId: string | null;
  readonly leasedNames: readonly string[];
  readonly expiresAtMs: number;
  isDisposed(): boolean;
  getBuffer(name: string): Buffer;
  withInjectedEnv<T>(
    baseEnv: Readonly<Record<string, string | undefined>>,
    fn: (env: Record<string, string | undefined>) => Promise<T> | T,
  ): Promise<T>;
  dispose(): void;
  [Symbol.dispose](): void;
}

const DEFAULT_TTL_MS = 30_000;
const MIN_TTL_MS = 50;
const MAX_TTL_MS = 600_000;

/**
 * RAM-only `RuntimeCredentialLease` (`F-08.03`):
 * Reads secrets strictly into private `Buffer` entries inside a closure, never writes to disk or
 * `process.env`, binds to `OutputRedactor`, and zeroes all `Buffer`s on `finally`, TTL, `AbortSignal`,
 * `vault.revokeSecret`, `vault.purgeSpaceCredentials`, or `[Symbol.dispose]`.
 */
export async function acquireEnvLease(
  vault: CredentialVault,
  opts: AcquireEnvLeaseOptions,
): Promise<RuntimeCredentialLease> {
  if (!opts.purpose?.trim()) throw new Error("InvalidLeasePurpose: purpose must be non-empty");
  const uniqueNames = [...new Set(opts.secretNames.filter((n) => n.trim().length > 0))];
  if (uniqueNames.length === 0) throw new Error("InvalidLeaseSecrets: at least one secret name is required");

  const allowGlobal = opts.allowGlobal ?? false;
  const ttlMs = Math.max(MIN_TTL_MS, Math.min(MAX_TTL_MS, Math.floor(opts.ttlMs ?? DEFAULT_TTL_MS)));
  const initialEpoch = opts.getAuthorityEpoch ? opts.getAuthorityEpoch() : null;
  const buffers = new Map<string, Buffer>();
  const leasedIds = new Set<string>();
  const redactorKeys: string[] = [];

  try {
    for (const name of uniqueNames) {
      const resolved = await vault.resolveSecretValue({
        name,
        callerSpaceId: opts.callerSpaceId,
        allowGlobal,
        caseInsensitive: opts.caseInsensitive,
      });
      buffers.set(name, Buffer.from(resolved.value, "utf8"));
      leasedIds.add(resolved.metadata.id);
      if (opts.redactor) {
        const key = `lease:${resolved.metadata.id}:${name}`;
        opts.redactor.register(name, resolved.value, key);
        redactorKeys.push(key);
      }
    }
  } catch (err) {
    for (const buf of buffers.values()) zeroBuffer(buf);
    buffers.clear();
    for (const k of redactorKeys) opts.redactor?.unregister(k);
    throw err;
  }

  let disposed = false;
  const expiresAtMs = Date.now() + ttlMs;
  let unsubVault: (() => void) | null = null;
  let abortListener: (() => void) | null = null;
  let timer: NodeJS.Timeout | null = null;

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (timer) { clearTimeout(timer); timer = null; }
    if (abortListener && opts.signal) { opts.signal.removeEventListener("abort", abortListener); abortListener = null; }
    if (unsubVault) { unsubVault(); unsubVault = null; }
    for (const buf of buffers.values()) zeroBuffer(buf);
    buffers.clear();
    for (const k of redactorKeys) opts.redactor?.unregister(k);
    redactorKeys.length = 0;
  };

  if (opts.signal?.aborted) {
    dispose();
    throw new Error("LeaseAborted: AbortSignal already aborted");
  }
  timer = setTimeout(dispose, ttlMs);
  timer.unref?.();
  if (opts.signal) {
    abortListener = () => dispose();
    opts.signal.addEventListener("abort", abortListener, { once: true });
  }
  unsubVault = vault.onInvalidation((ev) => {
    if (ev.kind === "close") dispose();
    else if (ev.kind === "revoke" && ev.secretId && leasedIds.has(ev.secretId)) dispose();
    else if (ev.kind === "purge_space" && ev.spaceId && ev.spaceId === opts.callerSpaceId) dispose();
    else if (ev.kind === "epoch_bump" && (ev.spaceId === null || ev.spaceId === opts.callerSpaceId)) dispose();
  });

  const epochChanged = () => initialEpoch !== null && opts.getAuthorityEpoch !== undefined && opts.getAuthorityEpoch() !== initialEpoch;
  const assertActive = () => {
    if (disposed || Date.now() > expiresAtMs || epochChanged()) {
      dispose();
      throw new Error("LeaseExpiredOrRevoked: credential lease is no longer active");
    }
  };

  return {
    purpose: opts.purpose,
    callerSpaceId: opts.callerSpaceId,
    leasedNames: uniqueNames,
    expiresAtMs,
    isDisposed: () => {
      if (!disposed && (Date.now() > expiresAtMs || epochChanged())) dispose();
      return disposed;
    },
    getBuffer(name: string): Buffer {
      assertActive();
      const buf = buffers.get(name);
      if (!buf) throw new Error(`LeaseSecretNotFound: '${name}' not in lease`);
      return buf;
    },
    async withInjectedEnv<T>(
      baseEnv: Readonly<Record<string, string | undefined>>,
      fn: (env: Record<string, string | undefined>) => Promise<T> | T,
    ): Promise<T> {
      assertActive();
      const injectedEnv: Record<string, string | undefined> = { ...baseEnv };
      const keys: string[] = [];
      for (const [name, buf] of buffers.entries()) {
        const envKey = opts.envVarMap?.[name] ?? name;
        injectedEnv[envKey] = buf.toString("utf8");
        keys.push(envKey);
      }
      try {
        return await fn(injectedEnv);
      } finally {
        for (const k of keys) delete injectedEnv[k];
        dispose();
      }
    },
    dispose,
    [Symbol.dispose](): void { dispose(); },
  };
}
