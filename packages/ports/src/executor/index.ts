import { normalizeBotHarness } from "../../../contracts/src/index.ts";
import type { ExecutorCapabilities, ExecutorPort } from "./types.ts";

export * from "./acp-adapter.ts";
export * from "./claude-cli-adapter.ts";
export * from "./codex-adapter.ts";
export * from "./ephemeral-mcp-bridge.ts";
export * from "./ephemeral-worktree.ts";
export * from "./failover.ts";
export * from "./model-adapter.ts";
export * from "./pi-adapter.ts";
export * from "./s2-adapter.ts";
export {
  createPiAiS2RecoveryClassifiers,
  normalizeToolCallId,
  redactModelHistoryForWire,
  sanitizeExternalExecutorStepRequest,
} from "./s2-adapter-helpers.ts";
export * from "./types.ts";

/**
 * Registry resolving normalized harness slugs (including `"pi-agent"` -> `"pi"`) to production `ExecutorPort` adapters.
 */
export class ExecutorRegistry {
  private readonly adapters = new Map<string, ExecutorPort>();

  constructor(initial?: readonly ExecutorPort[]) {
    for (const adapter of initial ?? []) {
      this.register(adapter);
    }
  }

  register(adapter: ExecutorPort): void {
    const key = normalizeBotHarness(adapter.capabilities.harness);
    this.adapters.set(key, adapter);
  }

  resolve(harness: string): ExecutorPort | undefined {
    const key = normalizeBotHarness(harness);
    return this.adapters.get(key) ?? this.adapters.get("model");
  }

  getExact(harness: string): ExecutorPort | undefined {
    return this.adapters.get(normalizeBotHarness(harness));
  }

  listCapabilities(): ExecutorCapabilities[] {
    return [...this.adapters.values()].map((a) => ({ ...a.capabilities }));
  }
}
