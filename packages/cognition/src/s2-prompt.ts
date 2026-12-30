import { z } from "zod";
import rawS2PromptFragments from "../../../config/s2/prompt-fragments.json" with { type: "json" };
import type { S2PromptBundle } from "../../contracts/src/index.ts";
import type { S2ToolDescriptor } from "./s2-aci.ts";
import { renderSafePromptTemplate } from "./s2-policy.ts";

const SECTION_NAME_RX = /^[a-z][a-z0-9_-]*$/;

const NonEmptyFragmentSchema = z.string().trim().min(1).max(1000);
const SeparatorFragmentSchema = z
  .string()
  .min(1)
  .max(16)
  .refine((val) => val.trim().length > 0, {
    message: "Separator fragment must contain at least one non-whitespace character",
  });

function templateFragmentSchema(requiredKeys: readonly string[], maxLen = 1000) {
  return z
    .string()
    .trim()
    .min(1)
    .max(maxLen)
    .superRefine((val, ctx) => {
      for (const key of requiredKeys) {
        if (!val.includes(`{{${key}}}`)) {
          ctx.addIssue({
            code: "custom",
            message: `Prompt fragment template must include placeholder '{{${key}}}'`,
          });
        }
      }
    });
}

const LocalizedRewriteHeadersSchema = z
  .object({
    withInstructionHeader: NonEmptyFragmentSchema,
    defaultInstructionHeader: NonEmptyFragmentSchema,
    sourceHeader: NonEmptyFragmentSchema,
  })
  .strict();

export const S2PromptFragmentsSchema = z
  .object({
    schemaVersion: z.literal(1),
    systemSections: z
      .object({
        toolsHeader: NonEmptyFragmentSchema,
        toolItem: templateFragmentSchema(["name", "snippet"]),
        deferredToolsNotice: templateFragmentSchema(["toolNames"]),
        deferredToolItem: templateFragmentSchema(["name", "snippet"]).prefault(
          rawS2PromptFragments.systemSections.deferredToolItem,
        ),
        listSeparator: SeparatorFragmentSchema,
        rulesHeader: NonEmptyFragmentSchema,
        ruleItem: templateFragmentSchema(["rule"]),
        modelWithProvider: templateFragmentSchema(["modelId", "provider"]),
        modelWithoutProvider: templateFragmentSchema(["modelId"]),
        workspaceHeader: NonEmptyFragmentSchema,
        workspaceSpaceName: templateFragmentSchema(["spaceName"]),
        workspaceMountedFolders: templateFragmentSchema(["count"]),
        workspaceCapabilities: templateFragmentSchema(["capabilities"]),
      })
      .strict(),
    turnUpdates: z
      .object({
        steer: NonEmptyFragmentSchema.max(24),
        follow_up: NonEmptyFragmentSchema.max(24),
        historyHint: NonEmptyFragmentSchema.max(72),
      })
      .strict()
      .prefault(rawS2PromptFragments.turnUpdates),
    resumeContinuation: z
      .object({
        approvalNoteMessage: templateFragmentSchema(["noteText"], 1000),
        approvalNoteTailHeader: NonEmptyFragmentSchema.max(240),
        liveContextRefreshNotice: NonEmptyFragmentSchema.max(600),
      })
      .strict()
      .prefault(rawS2PromptFragments.resumeContinuation),
    compactionContinuity: z
      .object({
        checkpointHeader: NonEmptyFragmentSchema.max(200),
        checkpointAuthorityNote: templateFragmentSchema(["coveredThroughTurnId"], 600),
        checkpointInvalidatedHeader: NonEmptyFragmentSchema.max(200),
        checkpointInvalidatedNote: templateFragmentSchema(["reason"], 600),
        evidenceRefsHeader: NonEmptyFragmentSchema.max(240),
        vaultRecallHeader: NonEmptyFragmentSchema.max(240),
      })
      .strict()
      .prefault(rawS2PromptFragments.compactionContinuity),
    spaceInstructions: z
      .object({
        descriptionLabel: NonEmptyFragmentSchema,
        customInstructionsLabel: NonEmptyFragmentSchema,
        instructionFileLabel: templateFragmentSchema(["fileName"]),
      })
      .strict(),
    spaceHandoff: z
      .object({
        header: NonEmptyFragmentSchema.max(160),
        guidance: NonEmptyFragmentSchema.max(600),
        reconcileNotice: NonEmptyFragmentSchema.max(300),
        activityHeading: templateFragmentSchema(["fromCursor", "toCursor"], 200),
        subtasksHeading: NonEmptyFragmentSchema.max(240),
        subtaskStaleSuffix: templateFragmentSchema(["driftedTargets"], 240),
        subtaskUnknownBasisSuffix: NonEmptyFragmentSchema.max(200),
        subtaskDisagreementsSuffix: templateFragmentSchema(["count"], 120),
        subtaskRevokedSuffix: NonEmptyFragmentSchema.max(120),
      })
      .strict()
      .prefault(rawS2PromptFragments.spaceHandoff),
    explicitDirectoryGrantGuidelines: z.array(NonEmptyFragmentSchema).min(1).max(16),
    cleanRoom: z
      .object({
        instructionHeading: NonEmptyFragmentSchema,
        artifactsHeading: NonEmptyFragmentSchema,
        artifactSlotHeading: templateFragmentSchema(["slot"]),
      })
      .strict(),
    noToolContinuation: z
      .object({
        listSeparator: z
          .object({
            en: SeparatorFragmentSchema,
            zh: SeparatorFragmentSchema,
          })
          .strict(),
        defaultToolLabel: z
          .object({
            en: NonEmptyFragmentSchema,
            zh: NonEmptyFragmentSchema,
          })
          .strict(),
        zhTemplate: templateFragmentSchema(["toolNames"], 4000),
      })
      .strict(),
    quickSummon: z
      .object({
        rewrite: z
          .object({
            zh: LocalizedRewriteHeadersSchema,
            en: LocalizedRewriteHeadersSchema,
          })
          .strict(),
        memoryContext: z
          .object({
            header: z
              .object({
                zh: NonEmptyFragmentSchema,
                en: NonEmptyFragmentSchema,
              })
              .strict(),
            citationItem: templateFragmentSchema(["title", "excerpt"]),
          })
          .strict(),
      })
      .strict(),
    modelRuntime: z
      .object({
        header: templateFragmentSchema(["provider", "modelId"]),
        hardWindowLine: templateFragmentSchema([
          "hardContextWindow",
          "hardContextWindowSource",
          "hardContextWindowKnown",
          "maxOutputDesc",
        ]),
        maxOutputKnown: templateFragmentSchema(["maxOutputTokens", "maxOutputTokensSource"]),
        maxOutputUnknown: NonEmptyFragmentSchema,
        workingContextLine: templateFragmentSchema([
          "workingContextDesc",
          "proactiveCompactionContextWindow",
        ]),
        workingEvidenced: templateFragmentSchema(["tokens", "basis", "source"]),
        workingFallback: templateFragmentSchema(["tokens", "source", "ratioSuffix"]),
        workingFallbackRatioSuffix: templateFragmentSchema(["ratio"]),
        pricingLine: templateFragmentSchema(["pricingDesc"]),
        pricingUnknown: NonEmptyFragmentSchema,
        pricingFree: templateFragmentSchema(["source"]),
        pricingRates: templateFragmentSchema([
          "input",
          "output",
          "cacheRead",
          "cacheWrite",
          "tierSuffix",
          "source",
        ]),
        pricingTiersSuffix: templateFragmentSchema(["tiers"]),
        pricingTierItem: templateFragmentSchema([
          "inputTokensAbove",
          "input",
          "output",
          "cacheRead",
          "cacheWrite",
        ]),
        pricingTierSeparator: SeparatorFragmentSchema,
        turnCapLine: templateFragmentSchema(["turnCapUsd"]),
        unknownRateLabel: NonEmptyFragmentSchema,
      })
      .strict()
      .prefault(rawS2PromptFragments.modelRuntime),
    delegation: z
      .object({
        advisory: NonEmptyFragmentSchema,
        basisStaleWarning: NonEmptyFragmentSchema,
        basisUnknownWarning: NonEmptyFragmentSchema,
        coordinatorBriefHeading: NonEmptyFragmentSchema.max(64),
        subtaskSystemPrefix: templateFragmentSchema(["roleLabel", "harness", "position"], 2000),
        scope: z
          .object({
            disclosedTargets: templateFragmentSchema(["targets"]),
            workspaceReadOnly: NonEmptyFragmentSchema,
            workspaceDisabled: NonEmptyFragmentSchema,
          })
          .strict(),
        userWordsOmitted: z
          .object({
            minimalDisclosure: NonEmptyFragmentSchema,
            externalExecutor: NonEmptyFragmentSchema,
            recipientChanged: NonEmptyFragmentSchema,
            scopedIsolation: NonEmptyFragmentSchema,
            restrictedBot: NonEmptyFragmentSchema,
            absentNoHumanSource: NonEmptyFragmentSchema,
            oversized: templateFragmentSchema(["chars", "maxChars"]),
            disclosureCap: NonEmptyFragmentSchema,
            sensitive: NonEmptyFragmentSchema,
          })
          .strict(),
      })
      .strict()
      .prefault(rawS2PromptFragments.delegation),
  })
  .strict();

export type S2PromptFragments = z.infer<typeof S2PromptFragmentsSchema>;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

/** Validates and deeply freezes versioned prompt fragment configuration (`config/s2/prompt-fragments.json`). */
export function parseS2PromptFragments(raw: unknown): S2PromptFragments {
  return deepFreeze(S2PromptFragmentsSchema.parse(raw));
}

/** Canonical version-controlled model prompt fragments loaded statically from `config/s2/prompt-fragments.json`. */
export const DEFAULT_S2_PROMPT_FRAGMENTS: S2PromptFragments = parseS2PromptFragments(rawS2PromptFragments);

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
  /** Optional validated prompt fragments override (defaults to `DEFAULT_S2_PROMPT_FRAGMENTS`). */
  readonly promptFragments?: S2PromptFragments;
}

const MAX_DEFERRED_TOOL_SNIPPET_CHARS = 180;

function clampDeferredToolSnippet(raw: string): string {
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized.length <= MAX_DEFERRED_TOOL_SNIPPET_CHARS) return normalized;
  let end = MAX_DEFERRED_TOOL_SNIPPET_CHARS - 1;
  if (end > 0) {
    const code = normalized.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return `${normalized.slice(0, end).trimEnd()}…`;
}

function buildToolsSection(
  promptBundle: S2PromptBundle,
  mountedTools: readonly S2ToolDescriptor[],
  deferredTools: readonly S2ToolDescriptor[] | undefined,
  fragments: S2PromptFragments["systemSections"],
): string {
  const lines: string[] = [];
  if (mountedTools.length > 0) {
    lines.push(fragments.toolsHeader);
    for (const tool of mountedTools) {
      const snippet = promptBundle.toolPrompts[tool.name]?.snippet?.trim() || tool.description.trim();
      lines.push(renderSafePromptTemplate(fragments.toolItem, { name: tool.name, snippet }));
    }
  }
  if (deferredTools && deferredTools.length > 0) {
    const names = deferredTools.map((t) => t.name).join(fragments.listSeparator);
    lines.push(renderSafePromptTemplate(fragments.deferredToolsNotice, { toolNames: names }));
    for (const tool of deferredTools) {
      const rawSnippet = promptBundle.toolPrompts[tool.name]?.snippet?.trim() || tool.description.trim();
      if (!rawSnippet) continue;
      lines.push(
        renderSafePromptTemplate(fragments.deferredToolItem, {
          name: tool.name,
          snippet: clampDeferredToolSnippet(rawSnippet),
        }),
      );
    }
  }
  return lines.join("\n").trim();
}

function buildRulesSection(
  promptBundle: S2PromptBundle,
  mountedTools: readonly S2ToolDescriptor[],
  extraGuidelines: readonly string[] | undefined,
  fragments: S2PromptFragments["systemSections"],
): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  const pushRule = (rule: string): void => {
    const trimmed = rule.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    lines.push(renderSafePromptTemplate(fragments.ruleItem, { rule: trimmed }));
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
  return `${fragments.rulesHeader}\n${lines.join("\n")}`;
}

function buildModelSection(
  modelInfo: S2PromptModelInfo | undefined,
  fragments: S2PromptFragments["systemSections"],
): string {
  const modelId = modelInfo?.modelId?.trim();
  if (!modelId) return "";
  const provider = modelInfo?.provider?.trim();
  return provider
    ? renderSafePromptTemplate(fragments.modelWithProvider, { modelId, provider })
    : renderSafePromptTemplate(fragments.modelWithoutProvider, { modelId });
}

function buildWorkspaceSection(
  summary: S2PromptWorkspaceSummary | undefined,
  fragments: S2PromptFragments["systemSections"],
): string {
  if (!summary) return "";
  const parts: string[] = [];
  if (summary.spaceName?.trim()) {
    parts.push(
      renderSafePromptTemplate(fragments.workspaceSpaceName, { spaceName: summary.spaceName.trim() }),
    );
  }
  if (typeof summary.mountedFolderCount === "number" && summary.mountedFolderCount >= 0) {
    parts.push(
      renderSafePromptTemplate(fragments.workspaceMountedFolders, { count: summary.mountedFolderCount }),
    );
  }
  if (summary.capabilitiesSummary && summary.capabilitiesSummary.length > 0) {
    parts.push(
      renderSafePromptTemplate(fragments.workspaceCapabilities, {
        capabilities: summary.capabilitiesSummary.join(fragments.listSeparator),
      }),
    );
  }
  return parts.length > 0 ? `${fragments.workspaceHeader}\n${parts.join("\n")}` : "";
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
  const sectionFragments = (params.promptFragments ?? DEFAULT_S2_PROMPT_FRAGMENTS).systemSections;
  const sections: Record<string, string> = {};
  const preamble = params.promptBundle.systemPreamble.trim();
  if (preamble) sections.preamble = preamble;

  const toolsText = buildToolsSection(
    params.promptBundle,
    params.mountedTools,
    params.deferredTools,
    sectionFragments,
  );
  if (toolsText) sections.tools = toolsText;

  const rulesText = buildRulesSection(
    params.promptBundle,
    params.mountedTools,
    params.extraGuidelines,
    sectionFragments,
  );
  if (rulesText) sections.rules = rulesText;

  const modelText = buildModelSection(params.modelInfo, sectionFragments);
  if (modelText) sections.model = modelText;

  const workspaceText = buildWorkspaceSection(params.workspaceSummary, sectionFragments);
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

export interface RenderModelRuntimePromptSectionParams {
  readonly provider: string;
  readonly modelId: string;
  readonly hardContextWindow: number;
  readonly hardContextWindowKnown: boolean;
  readonly hardContextWindowSource: string;
  readonly maxOutputTokens?: number;
  readonly maxOutputTokensSource: string;
  readonly workingContext: {
    readonly tokens: number;
    readonly basis: string;
    readonly source: string;
    readonly hasEvidence: boolean;
    readonly conservativeRatio?: number;
  };
  readonly proactiveCompactionContextWindow: number;
  readonly pricing: {
    readonly status: "known" | "unknown";
    readonly source: string;
    readonly isFree: boolean;
    readonly inputUsdPerMillion: number | null;
    readonly outputUsdPerMillion: number | null;
    readonly cacheReadUsdPerMillion: number | null;
    readonly cacheWriteUsdPerMillion: number | null;
    readonly tiers?: ReadonlyArray<{
      readonly inputTokensAbove: number;
      readonly inputUsdPerMillion: number;
      readonly outputUsdPerMillion: number;
      readonly cacheReadUsdPerMillion: number;
      readonly cacheWriteUsdPerMillion: number;
    }>;
  };
  readonly turnCapUsd?: number | null;
  readonly promptFragments?: S2PromptFragments;
}

function formatUsdRateOrUnknown(n: number | null, unknownLabel: string): string {
  if (n === null || !Number.isFinite(n)) return unknownLabel;
  return `$${Number(n.toFixed(6))}`;
}

/**
 * Renders the static, cache-safe, zero-secret `model_runtime` prompt section strictly from
 * externalized `config/s2/prompt-fragments.json` (`modelRuntime` node).
 */
export function renderModelRuntimePromptSection(
  params: RenderModelRuntimePromptSectionParams,
): string {
  const f = (params.promptFragments ?? DEFAULT_S2_PROMPT_FRAGMENTS).modelRuntime;
  const maxOutputDesc =
    params.maxOutputTokens !== undefined
      ? renderSafePromptTemplate(f.maxOutputKnown, {
          maxOutputTokens: String(params.maxOutputTokens),
          maxOutputTokensSource: params.maxOutputTokensSource,
        })
      : f.maxOutputUnknown;

  const workingContextDesc = params.workingContext.hasEvidence
    ? renderSafePromptTemplate(f.workingEvidenced, {
        tokens: String(params.workingContext.tokens),
        basis: params.workingContext.basis,
        source: params.workingContext.source,
      })
    : renderSafePromptTemplate(f.workingFallback, {
        tokens: String(params.workingContext.tokens),
        source: params.workingContext.source,
        ratioSuffix:
          params.workingContext.conservativeRatio !== undefined
            ? renderSafePromptTemplate(f.workingFallbackRatioSuffix, {
                ratio: String(params.workingContext.conservativeRatio),
              })
            : "",
      });

  let pricingDesc: string;
  if (params.pricing.status === "unknown") {
    pricingDesc = f.pricingUnknown;
  } else if (params.pricing.isFree) {
    pricingDesc = renderSafePromptTemplate(f.pricingFree, { source: params.pricing.source });
  } else {
    const tierSuffix =
      params.pricing.tiers && params.pricing.tiers.length > 0
        ? renderSafePromptTemplate(f.pricingTiersSuffix, {
            tiers: params.pricing.tiers
              .map((t) =>
                renderSafePromptTemplate(f.pricingTierItem, {
                  inputTokensAbove: String(t.inputTokensAbove),
                  input: formatUsdRateOrUnknown(t.inputUsdPerMillion, f.unknownRateLabel),
                  output: formatUsdRateOrUnknown(t.outputUsdPerMillion, f.unknownRateLabel),
                  cacheRead: formatUsdRateOrUnknown(t.cacheReadUsdPerMillion, f.unknownRateLabel),
                  cacheWrite: formatUsdRateOrUnknown(t.cacheWriteUsdPerMillion, f.unknownRateLabel),
                }),
              )
              .join(f.pricingTierSeparator),
          })
        : "";
    pricingDesc = renderSafePromptTemplate(f.pricingRates, {
      input: formatUsdRateOrUnknown(params.pricing.inputUsdPerMillion, f.unknownRateLabel),
      output: formatUsdRateOrUnknown(params.pricing.outputUsdPerMillion, f.unknownRateLabel),
      cacheRead: formatUsdRateOrUnknown(params.pricing.cacheReadUsdPerMillion, f.unknownRateLabel),
      cacheWrite: formatUsdRateOrUnknown(params.pricing.cacheWriteUsdPerMillion, f.unknownRateLabel),
      tierSuffix,
      source: params.pricing.source,
    });
  }

  const lines = [
    renderSafePromptTemplate(f.header, { provider: params.provider, modelId: params.modelId }),
    renderSafePromptTemplate(f.hardWindowLine, {
      hardContextWindow: String(params.hardContextWindow),
      hardContextWindowSource: params.hardContextWindowSource,
      hardContextWindowKnown: String(params.hardContextWindowKnown),
      maxOutputDesc,
    }),
    renderSafePromptTemplate(f.workingContextLine, {
      workingContextDesc,
      proactiveCompactionContextWindow: String(params.proactiveCompactionContextWindow),
    }),
    renderSafePromptTemplate(f.pricingLine, { pricingDesc }),
  ];
  if (params.turnCapUsd !== undefined && params.turnCapUsd !== null) {
    lines.push(
      renderSafePromptTemplate(f.turnCapLine, { turnCapUsd: String(Number(params.turnCapUsd.toFixed(6))) }),
    );
  }
  return lines.join("\n");
}
