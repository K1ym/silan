import fs from "node:fs";

export interface WaitForOptions {
  /** Maximum time to wait before throwing (default: 5000ms). */
  readonly timeoutMs?: number;
  /** Poll interval between predicate checks (default: 15ms). */
  readonly intervalMs?: number;
  /** Context message appended to timeout error. */
  readonly message?: string;
}

/**
 * Polls `predicate` until it returns a truthy value (anything other than `false`, `null`, or `undefined`).
 * Uses monotonic `performance.now()` and checks once immediately before sleeping.
 * Does NOT `.unref()` the wait timer so awaiting a pure external/process condition keeps the event loop alive.
 */
export async function waitFor<T>(
  predicate: () => T | Promise<T>,
  options: WaitForOptions = {},
): Promise<Exclude<T, false | null | undefined>> {
  const timeoutMs = options.timeoutMs ?? 5_000;
  const intervalMs = options.intervalMs ?? 15;
  const deadline = performance.now() + timeoutMs;

  while (true) {
    const result = await predicate();
    if (result !== false && result !== null && result !== undefined) {
      return result as Exclude<T, false | null | undefined>;
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      const detail = options.message ? `: ${options.message}` : "";
      throw new Error(`waitFor timed out after ${timeoutMs}ms${detail}`);
    }
    const delayMs = Math.min(intervalMs, Math.max(1, Math.ceil(remaining)));
    await new Promise<void>((resolve) => {
      setTimeout(resolve, delayMs);
    });
  }
}

/**
 * Returns true iff `pid` refers to a live, non-zombie OS process.
 * On Linux, a terminated-but-unreaped child (`State: Z (zombie)` or `X (dead)` in `/proc/<pid>/status`)
 * still passes `process.kill(pid, 0)`; checking `/proc/<pid>/status` eliminates false-alive flakes.
 * Falls back cleanly to `process.kill(pid, 0)` on non-Linux hosts.
 */
export function isPidAliveAndNotZombie(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ESRCH") return false;
    if (code !== "EPERM") return false;
  }

  if (process.platform === "linux") {
    try {
      const status = fs.readFileSync(`/proc/${pid}/status`, "utf8");
      const match = /^State:\s*([A-Z])/m.exec(status);
      if (match && (match[1] === "Z" || match[1] === "X")) {
        return false;
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === "ENOENT" || code === "ESRCH") return false;
    }
  }

  return true;
}

/**
 * Yields a fixed number of `setImmediate` event-loop turns without wall-clock `setTimeout` sleeps.
 * Useful when asserting that synchronous/next-tick guards (e.g., `setImmediate` background hooks) have run.
 */
export async function flushEventLoopTicks(ticks = 3): Promise<void> {
  const count = Math.max(1, Math.floor(ticks));
  for (let i = 0; i < count; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
