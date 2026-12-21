import type { S2PromptBundle } from "../../contracts/src/index.ts";
import type { S2ToolDescriptor } from "./s2-aci.ts";

const SECTION_NAME_RX = /^[a-z][a-z0-9_-]*$/;

/** System-owned prefix section keys that MUST stay strictly cache-safe (no volatile timestamps). */
export const S2_SYSTEM_STATIC_SECTION_KEYS = ["preamble", "tools", "rules", "model"] as const;

/** User/Space-scoped post-prefix section keys frozen at run start (allowed natural human clock text). */
export const S2_USER_POST_PREFIX_SECTION_KEYS = ["workspace", "space_instructions"] as const;

export interface S2PromptModelInfo {
  readonly provider?: string;
  readonly modelId?: string;
}

export interface S2PromptWorkspaceSummary {
  readonly spaceName?: string;
  readonly mountedFolderCount?: number;
  readonly capabilitiesSummary?: readonly string[];
}

export interface BuildS2SystemPromptSectionsParams {
  readonly promptBundle: S2PromptBundle;
  readonly mountedTools: readonly S2ToolDescriptor[];
  readonly deferredTools?: readonly S2ToolDescriptor[];
  readonly extraGuidelines?: readonly string[];
  readonly modelInfo?: S2PromptModelInfo;
  readonly workspaceSummary?: S2PromptWorkspaceSummary;
  /** Pre-loaded, pre-scrubbed Space instructions frozen once at run start. */
  readonly spaceInstructions?: string;
  /** Optional custom extension sections (cannot override `preamble`). */
  readonly extraSections?: Readonly<Record<string, string>>;
}

function buildToolsSection(
  promptBundle: S2PromptBundle,
  mountedTools: readonly S2ToolDescriptor[],
  deferredTools?: readonly S2ToolDescriptor[],
): string {
  const lines: string[] = [];
  if (mountedTools.length > 0) {
    lines.push("Available tools:");
    for (const tool of mountedTools) {
      const snippet = promptBundle.toolPrompts[tool.name]?.snippet?.trim() || tool.description.trim();
      lines.push(`- ${tool.name}: ${snippet}`);
    }
  }
  if (deferredTools && deferredTools.length > 0) {
    const names = deferredTools.map((t) => t.name).join(", ");
    lines.push(
      `Additional authorized tools available on demand (call activate_tools with exact names when needed): ${names}`,
    );
  }
  return lines.join("\n").trim();
}

function buildRulesSection(
  promptBundle: S2PromptBundle,
  mountedTools: readonly S2ToolDescriptor[],
  extraGuidelines?: readonly string[],
): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  const pushRule = (rule: string): void => {
    const trimmed = rule.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    lines.push(`- ${trimmed}`);
  };
  for (const tool of mountedTools) {
    const entry = promptBundle.toolPrompts[tool.name];
    if (!entry) continue;
    for (const g of entry.guidelines) pushRule(g);
  }
  if (extraGuidelines) {
    for (const g of extraGuidelines) pushRule(g);
  }
  if (lines.length === 0) return "";
  return `Execution guidelines:\n${lines.join("\n")}`;
}

function buildModelSection(modelInfo?: S2PromptModelInfo): string {
  const modelId = modelInfo?.modelId?.trim();
  if (!modelId) return "";
  const provider = modelInfo?.provider?.trim();
  return provider
    ? `You are powered by ${modelId} (provider: ${provider}).`
    : `You are powered by ${modelId}.`;
}

function buildWorkspaceSection(summary?: S2PromptWorkspaceSummary): string {
  if (!summary) return "";
  const parts: string[] = [];
  if (summary.spaceName?.trim()) parts.push(`Active Space: ${summary.spaceName.trim()}`);
  if (typeof summary.mountedFolderCount === "number" && summary.mountedFolderCount >= 0) {
    parts.push(`Mounted folders: ${summary.mountedFolderCount}`);
  }
  if (summary.capabilitiesSummary && summary.capabilitiesSummary.length > 0) {
    parts.push(`Enabled capabilities: ${summary.capabilitiesSummary.join(", ")}`);
  }
  return parts.length > 0 ? `Workspace summary:\n${parts.join("\n")}` : "";
}

/**
 * Builds ordered, named, cache-preserving S2 system prompt sections:
 * 1. `preamble` (system static prefix)
 * 2. `tools` (dynamic snippets for mounted tools + deferred catalog)
 * 3. `rules` (deduplicated guidelines for mounted tools + extra guidelines)
 * 4. `model` (model identity)
 * 5. `workspace` (user/Space summary, post-prefix)
 * 6. `space_instructions` (user/Space instructions, post-prefix)
 * 7. Custom extension sections (never overriding `preamble`)
 */
export function buildS2SystemPromptSections(
  params: BuildS2SystemPromptSectionsParams,
): Record<string, string> {
  const sections: Record<string, string> = {};
  const preamble = params.promptBundle.systemPreamble.trim();
  if (preamble) sections.preamble = preamble;

  const toolsText = buildToolsSection(params.promptBundle, params.mountedTools, params.deferredTools);
  if (toolsText) sections.tools = toolsText;

  const rulesText = buildRulesSection(params.promptBundle, params.mountedTools, params.extraGuidelines);
  if (rulesText) sections.rules = rulesText;

  const modelText = buildModelSection(params.modelInfo);
  if (modelText) sections.model = modelText;

  const workspaceText = buildWorkspaceSection(params.workspaceSummary);
  if (workspaceText) sections.workspace = workspaceText;

  const spaceInstr = params.spaceInstructions?.trim();
  if (spaceInstr) sections.space_instructions = spaceInstr;

  if (params.extraSections) {
    for (const [key, rawVal] of Object.entries(params.extraSections)) {
      if (key === "preamble" || !SECTION_NAME_RX.test(key)) continue;
      const val = rawVal.trim();
      if (val) sections[key] = val;
    }
  }
  return sections;
}

/**
 * Computes a minimal section patch between two snapshots (`string` for changed/added, `null` for removed).
 * Returns `null` when both section maps are byte-identical so no redundant system delta is emitted.
 */
export function diffSystemPromptSections(
  previous: Readonly<Record<string, string>>,
  current: Readonly<Record<string, string>>,
): Record<string, string | null> | null {
  const patch: Record<string, string | null> = {};
  let changed = false;
  for (const [k, v] of Object.entries(current)) {
    if (previous[k] !== v) {
      patch[k] = v;
      changed = true;
    }
  }
  for (const k of Object.keys(previous)) {
    if (!(k in current)) {
      patch[k] = null;
      changed = true;
    }
  }
  return changed ? patch : null;
}

/** Renders ordered non-empty sections into a single flat system prompt string. */
export function renderS2SystemPrompt(sections: Readonly<Record<string, string>>): string {
  return Object.values(sections)
    .map((v) => v.trim())
    .filter((v) => v.length > 0)
    .join("\n\n");
}
