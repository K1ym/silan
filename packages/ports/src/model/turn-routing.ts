import type { TurnWeight } from "../../../contracts/src/index.ts";

export const LIGHTWEIGHT_TOOL_SCHEMA_TOKEN_BUDGET = 1500;

export interface TurnToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  tier: "core" | "heavy" | "extended";
  priority?: number;
  /** Single source of truth indicating this tool mutates mounted files (gated by Bot `allowFileWrite`). */
  requiresFileWrite?: boolean;
}

export interface ToolSelectionResult {
  weight: TurnWeight;
  tools: TurnToolDefinition[];
  estimatedTokens: number;
  droppedToolNames: string[];
}

export interface ClassifyTurnWeightInput {
  /**
   * Optional turn text retained for backwards-compatible caller signatures.
   * Turn routing is capability/structure-driven and never inspects text for keywords,
   * length, punctuation, or language.
   */
  text?: string;
  hasAttachments?: boolean;
  explicitWeight?: TurnWeight;
  forceHeavy?: boolean;
  /**
   * True when the active execution path can dynamically activate deferred authorized tools
   * within this turn (e.g. S2 loop with `activate_tools` authorized and available).
   */
  canActivateTools?: boolean;
}

const utf8Encoder = new TextEncoder();

/**
 * Conservative token estimator that accounts for both English/JSON and CJK UTF-8 density
 * so schema budgets are never underestimated.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const byteLen = utf8Encoder.encode(text).byteLength;
  return Math.ceil(byteLen / 3.2);
}

export function estimateToolSchemaTokens(tools: readonly TurnToolDefinition[]): number {
  let total = 0;
  for (const t of tools) {
    const serialized = JSON.stringify({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    });
    total += estimateTokens(serialized) + 8;
  }
  return total;
}

/**
 * Determines turn weight strictly from explicit options, structural inputs (attachments / forceHeavy),
 * and whether the active execution path can dynamically activate deferred authorized tools in this turn:
 * - `explicitWeight` always wins.
 * - `forceHeavy` or `hasAttachments` selects `"heavyweight"`.
 * - `canActivateTools: true` prefers `"lightweight"` (budget-bounded core tools + on-demand `activate_tools`).
 * - Paths without dynamic activation default to `"heavyweight"` so authorized tools remain reachable.
 */
export function classifyTurnWeight(input: ClassifyTurnWeightInput): TurnWeight {
  if (input.explicitWeight) return input.explicitWeight;
  if (input.forceHeavy || input.hasAttachments) return "heavyweight";
  if (input.canActivateTools) return "lightweight";
  return "heavyweight";
}

function packCoreToolsUnderBudget(
  allTools: readonly TurnToolDefinition[],
  maxTokens: number,
  reservedTools: readonly TurnToolDefinition[] = [],
): ToolSelectionResult {
  const selected: TurnToolDefinition[] = [...reservedTools];
  let runningTokens = reservedTools.length > 0 ? estimateToolSchemaTokens(reservedTools) : 0;
  const coreCandidates = allTools
    .filter((t) => t.tier === "core")
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  const dropped: string[] = [];

  for (const tool of coreCandidates) {
    const cost = estimateToolSchemaTokens([tool]);
    if (runningTokens + cost < maxTokens) {
      selected.push(tool);
      runningTokens += cost;
    } else {
      dropped.push(tool.name);
    }
  }

  for (const t of allTools) {
    if (t.tier !== "core") dropped.push(t.name);
  }

  return {
    weight: "lightweight",
    tools: selected,
    estimatedTokens: runningTokens,
    droppedToolNames: dropped,
  };
}

/**
 * Two-tier lazy tool mounting:
 * - lightweight: mounts only core minimal tools strictly under maxLightweightTokens (< 1500t)
 * - heavyweight: mounts full tool set
 */
export function selectTurnTools(
  allTools: readonly TurnToolDefinition[],
  weight: TurnWeight,
  opts?: {
    maxLightweightTokens?: number;
    activateTool?: TurnToolDefinition | null;
    canActivate?: boolean;
  },
): ToolSelectionResult {
  if (weight === "heavyweight") {
    const extended = allTools.filter((t) => t.tier === "extended");
    if (extended.length > 0 && opts?.canActivate && opts?.activateTool) {
      const baseTools = allTools.filter((t) => t.tier !== "extended" && t.name !== "activate_tools");
      const tools = [...baseTools, opts.activateTool];
      return {
        weight,
        tools,
        estimatedTokens: estimateToolSchemaTokens(tools),
        droppedToolNames: extended.map((t) => t.name),
      };
    }
    const tools = [...allTools];
    return {
      weight,
      tools,
      estimatedTokens: estimateToolSchemaTokens(tools),
      droppedToolNames: [],
    };
  }

  const maxTokens = opts?.maxLightweightTokens ?? LIGHTWEIGHT_TOOL_SCHEMA_TOKEN_BUDGET;
  return packCoreToolsUnderBudget(allTools, maxTokens);
}

/**
 * Selects lightweight S2 tools while guaranteeing 1:1 parity with `activate_tools` whenever ANY
 * authorized tool (heavy OR core) is deferred by tier or budget (`RT2-W1-B3`).
 */
export function selectLightweightToolsWithActivation(params: {
  allTools: readonly TurnToolDefinition[];
  activateTool?: TurnToolDefinition | null;
  canActivate: boolean;
  maxLightweightTokens?: number;
}): ToolSelectionResult {
  const maxTokens = params.maxLightweightTokens ?? LIGHTWEIGHT_TOOL_SCHEMA_TOKEN_BUDGET;
  const baseAll = params.allTools.filter((t) => t.name !== "activate_tools");
  const initial = packCoreToolsUnderBudget(baseAll, maxTokens);
  if (initial.tools.length >= baseAll.length || !params.canActivate || !params.activateTool) {
    return initial;
  }
  return packCoreToolsUnderBudget(baseAll, maxTokens, [params.activateTool]);
}

const VOLATILE_TIMESTAMP_PATTERNS: ReadonlyArray<{ label: string; rx: RegExp }> = [
  { label: "ISO datetime with minute/second", rx: /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?/ },
  { label: "Clock time HH:MM", rx: /(?<![.\d])\b(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s?(?:AM|PM|UTC|GMT|Z))?\b/i },
  { label: "Dynamic current-time label", rx: /(?:current[_\s-]?time|timestamp|now_ms|当前时间)\s*[:=]\s*\S+/i },
  { label: "Unix epoch millisecond timestamp", rx: /\b1[6-9]\d{11}\b/ },
  { label: "Unix epoch second timestamp", rx: /\b1[6-9]\d{8}\b/ },
];

/**
 * Enforces that static system prompt prefixes never contain minute/second-level timestamps
 * that would bust provider prompt caches on every turn.
 */
export function assertStaticPrefixCacheSafe(staticPrefix: string): void {
  for (const rule of VOLATILE_TIMESTAMP_PATTERNS) {
    if (rule.rx.test(staticPrefix)) {
      throw new Error(
        `StaticPrefixCacheViolation: static system prefix must not contain volatile timestamps (${rule.label})`,
      );
    }
  }
}

const SYSTEM_STATIC_SECTION_KEYS: ReadonlySet<string> = new Set([
  "preamble",
  "tools",
  "rules",
  "model",
]);

/**
 * Validates system-owned static prompt sections (`preamble`, `tools`, `rules`, `model`) for volatile timestamps.
 * User/Space post-prefix sections (`workspace`, `space_instructions`) are intentionally exempt so natural
 * human text (e.g. opening hours "09:00-21:00") never crashes a turn.
 */
export function assertStaticSectionsCacheSafe(sections: Readonly<Record<string, string>>): void {
  for (const [key, value] of Object.entries(sections)) {
    if (SYSTEM_STATIC_SECTION_KEYS.has(key) && value) {
      assertStaticPrefixCacheSafe(value);
    }
  }
}

export interface CacheSafePromptSlots {
  systemPrompt: string;
  dynamicTurnContext?: string;
}

export function buildCacheSafePrompt(params: {
  staticPrefix: string;
  dynamicContext?: string;
}): CacheSafePromptSlots {
  assertStaticPrefixCacheSafe(params.staticPrefix);
  const dynamic = params.dynamicContext?.trim();
  return {
    systemPrompt: params.staticPrefix,
    dynamicTurnContext: dynamic && dynamic.length > 0 ? dynamic : undefined,
  };
}
