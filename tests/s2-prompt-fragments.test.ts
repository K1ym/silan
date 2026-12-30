import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  type Api,
  type Context,
  type Model,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import rawPromptFragments from "../config/s2/prompt-fragments.json" with { type: "json" };
import { createDaemon } from "../apps/daemon/src/index.ts";
import {
  buildQuickSummonMemoryContext,
  buildQuickSummonRewritePrompt,
} from "../apps/daemon/src/routes/sovereignty.ts";
import {
  buildCleanRoomUserPrompt,
  ISOLATED_CLEAN_ROOM_SYSTEM_PREFIX,
  resolveCleanRoomSystemPrefix,
} from "../apps/daemon/src/runtime/isolated-runner.ts";
import { renderNoToolContinuationNote } from "../apps/daemon/src/runtime/single-turn-fallback.ts";
import {
  buildExplicitDirectoryGrantGuidelines,
  loadFrozenSpaceInstructions,
} from "../apps/daemon/src/s2/space-instructions.ts";
import {
  buildS2SystemPromptSections,
  DEFAULT_S2_PROMPT_BUNDLE,
  DEFAULT_S2_PROMPT_FRAGMENTS,
  diffSystemPromptSections,
  parseS2PromptFragments,
  S2_SYSTEM_STATIC_SECTION_KEYS,
  S2_TOOL_DESCRIPTORS,
  type S2PromptFragments,
} from "../packages/cognition/src/index.ts";
import {
  SpaceCapabilitiesSchema,
  SpaceSchema,
  type S2PromptBundle,
  type Space,
} from "../packages/contracts/src/index.ts";
import { assertStaticPrefixCacheSafe } from "../packages/ports/src/model/index.ts";

function cloneFragments(): Record<string, any> {
  return structuredClone(rawPromptFragments) as Record<string, any>;
}

/** Independent synthetic fragments fixture so tests verify wiring & priority without mirroring production prose. */
function makeCustomFragments(): S2PromptFragments {
  return parseS2PromptFragments({
    schemaVersion: 1,
    systemSections: {
      toolsHeader: "TOOLS_HDR",
      toolItem: "TOOL[{{name}}]={{snippet}}",
      deferredToolsNotice: "DEFERRED[{{toolNames}}]",
      deferredToolItem: "DEFERRED_TOOL[{{name}}]={{snippet}}",
      listSeparator: " | ",
      rulesHeader: "RULES_HDR",
      ruleItem: "RULE={{rule}}",
      modelWithProvider: "MODEL={{modelId}}@{{provider}}",
      modelWithoutProvider: "MODEL={{modelId}}",
      workspaceHeader: "WS_HDR",
      workspaceSpaceName: "WS_NAME={{spaceName}}",
      workspaceMountedFolders: "WS_DIRS={{count}}",
      workspaceCapabilities: "WS_CAPS={{capabilities}}",
    },
    spaceInstructions: {
      descriptionLabel: "DESC_LBL",
      customInstructionsLabel: "CUST_LBL",
      instructionFileLabel: "FILE_LBL[{{fileName}}]",
    },
    explicitDirectoryGrantGuidelines: [
      "CUSTOM_GRANT_RULE_A",
      "CUSTOM_GRANT_RULE_B",
    ],
    cleanRoom: {
      instructionHeading: "CR_INSTR_HDR",
      artifactsHeading: "CR_ARTS_HDR",
      artifactSlotHeading: "CR_SLOT[{{slot}}]",
    },
    noToolContinuation: {
      listSeparator: { en: " | ", zh: " / " },
      defaultToolLabel: { en: "DEFAULT_EN_TOOLS", zh: "DEFAULT_ZH_TOOLS" },
      zhTemplate: "ZH_FALLBACK[{{toolNames}}]",
    },
    quickSummon: {
      rewrite: {
        zh: {
          withInstructionHeader: "ZH_RW_WITH_INST",
          defaultInstructionHeader: "ZH_RW_DEFAULT",
          sourceHeader: "ZH_RW_SRC",
        },
        en: {
          withInstructionHeader: "EN_RW_WITH_INST",
          defaultInstructionHeader: "EN_RW_DEFAULT",
          sourceHeader: "EN_RW_SRC",
        },
      },
      memoryContext: {
        header: { zh: "ZH_MEM_HDR", en: "EN_MEM_HDR" },
        citationItem: "CIT[{{title}}]={{excerpt}}",
      },
    },
  });
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSpace(overrides: Partial<Space> = {}): Space {
  return SpaceSchema.parse({
    id: "sp_prompt_frag",
    name: "Editorial Studio",
    description: "Weekly newsletter notes",
    status: "active",
    compartmentId: "cmp_sp_prompt_frag",
    spaceKind: "personal",
    mountedFolders: [],
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
    ...overrides,
  });
}

test("PF-1: schema validation, immutability, cache safety & snapshot reuse without duplication", () => {
  assert.equal(Object.isFrozen(DEFAULT_S2_PROMPT_FRAGMENTS), true);
  assert.equal(Object.isFrozen(DEFAULT_S2_PROMPT_FRAGMENTS.systemSections), true);
  assert.equal(Object.isFrozen(DEFAULT_S2_PROMPT_FRAGMENTS.explicitDirectoryGrantGuidelines), true);
  assert.equal(Object.isFrozen(DEFAULT_S2_PROMPT_FRAGMENTS.quickSummon.rewrite.zh), true);

  // Strict schema rejects unknown keys, missing required placeholders, and whitespace-only separators.
  const badUnknown = cloneFragments();
  badUnknown.unexpectedField = "boom";
  assert.throws(() => parseS2PromptFragments(badUnknown));

  const badMissingPlaceholder = cloneFragments();
  badMissingPlaceholder.systemSections.deferredToolsNotice = "Missing placeholder";
  assert.throws(() => parseS2PromptFragments(badMissingPlaceholder), /\{\{toolNames\}\}/);

  const badMissingDeferredItemPlaceholder = cloneFragments();
  badMissingDeferredItemPlaceholder.systemSections.deferredToolItem = "* {{name}} only";
  assert.throws(() => parseS2PromptFragments(badMissingDeferredItemPlaceholder), /\{\{snippet\}\}/);

  const badZhMissingPlaceholder = cloneFragments();
  badZhMissingPlaceholder.noToolContinuation.zhTemplate = "Missing placeholder";
  assert.throws(() => parseS2PromptFragments(badZhMissingPlaceholder), /\{\{toolNames\}\}/);

  const badSeparator = cloneFragments();
  badSeparator.noToolContinuation.listSeparator.en = "   ";
  assert.throws(() => parseS2PromptFragments(badSeparator));

  const badDelegationSystem = cloneFragments();
  badDelegationSystem.delegation.subtaskSystemPrefix = "Missing role and position";
  assert.throws(() => parseS2PromptFragments(badDelegationSystem), /\{\{roleLabel\}\}/);

  const badDelegationTargets = cloneFragments();
  badDelegationTargets.delegation.scope.disclosedTargets = "Missing target placeholder";
  assert.throws(() => parseS2PromptFragments(badDelegationTargets), /\{\{targets\}\}/);

  const badDelegationOversized = cloneFragments();
  badDelegationOversized.delegation.userWordsOmitted.oversized = "Too long ({{chars}} only)";
  assert.throws(() => parseS2PromptFragments(badDelegationOversized), /\{\{maxChars\}\}/);

  // Significant whitespace in separators must survive parsing untrimmed.
  const custom = makeCustomFragments();
  assert.equal(custom.systemSections.listSeparator, " | ");
  assert.equal(custom.noToolContinuation.listSeparator.en, " | ");
  assert.equal(custom.noToolContinuation.listSeparator.zh, " / ");

  // Static-prefix fragments and bundled cleanroomReview must stay cache-safe.
  for (const val of Object.values(DEFAULT_S2_PROMPT_FRAGMENTS.systemSections)) {
    assert.doesNotThrow(() => assertStaticPrefixCacheSafe(val));
  }
  for (const guideline of DEFAULT_S2_PROMPT_FRAGMENTS.explicitDirectoryGrantGuidelines) {
    assert.doesNotThrow(() => assertStaticPrefixCacheSafe(guideline));
  }
  assert.equal(Object.isFrozen(DEFAULT_S2_PROMPT_FRAGMENTS.delegation), true);
  assert.equal(Object.isFrozen(DEFAULT_S2_PROMPT_FRAGMENTS.delegation.userWordsOmitted), true);
  for (const val of [
    DEFAULT_S2_PROMPT_FRAGMENTS.delegation.advisory,
    DEFAULT_S2_PROMPT_FRAGMENTS.delegation.basisStaleWarning,
    DEFAULT_S2_PROMPT_FRAGMENTS.delegation.basisUnknownWarning,
    DEFAULT_S2_PROMPT_FRAGMENTS.delegation.coordinatorBriefHeading,
    DEFAULT_S2_PROMPT_FRAGMENTS.delegation.subtaskSystemPrefix,
    ...Object.values(DEFAULT_S2_PROMPT_FRAGMENTS.delegation.scope),
    ...Object.values(DEFAULT_S2_PROMPT_FRAGMENTS.delegation.userWordsOmitted),
  ]) {
    assert.doesNotThrow(() => assertStaticPrefixCacheSafe(val));
  }

  const defaultCleanroom = DEFAULT_S2_PROMPT_BUNDLE.templates.cleanroomReview;
  const defaultNoTool = DEFAULT_S2_PROMPT_BUNDLE.templates.noToolContinuation;
  assert.ok(defaultCleanroom && defaultCleanroom.length > 0);
  assert.ok(defaultNoTool && defaultNoTool.length > 0);
  assert.equal(ISOLATED_CLEAN_ROOM_SYSTEM_PREFIX, defaultCleanroom);
  assert.doesNotThrow(() => assertStaticPrefixCacheSafe(ISOLATED_CLEAN_ROOM_SYSTEM_PREFIX));

  // Canonical bundled templates must not be duplicated into prompt-fragments.json.
  const rawJsonText = JSON.stringify(rawPromptFragments);
  assert.equal(rawJsonText.includes(defaultCleanroom.split("\n")[0]!), false);
  assert.equal(rawJsonText.includes(defaultNoTool), false);

  // Cleanroom precedence: live bundle override > default snapshot; volatile timestamps fail closed.
  const customCleanroomBundle: S2PromptBundle = {
    ...DEFAULT_S2_PROMPT_BUNDLE,
    templates: {
      ...DEFAULT_S2_PROMPT_BUNDLE.templates,
      cleanroomReview: "OVERRIDE_CLEANROOM_PREFIX",
    },
  };
  assert.equal(resolveCleanRoomSystemPrefix(customCleanroomBundle), "OVERRIDE_CLEANROOM_PREFIX");
  assert.equal(resolveCleanRoomSystemPrefix(), defaultCleanroom);

  const volatileCleanroomBundle: S2PromptBundle = {
    ...DEFAULT_S2_PROMPT_BUNDLE,
    templates: {
      ...DEFAULT_S2_PROMPT_BUNDLE.templates,
      cleanroomReview: "Generated at 2026-12-28T15:30:00Z",
    },
  };
  assert.throws(() => resolveCleanRoomSystemPrefix(volatileCleanroomBundle), /StaticPrefixCacheViolation/);

  const volatileGuidelines = cloneFragments();
  volatileGuidelines.explicitDirectoryGrantGuidelines = ["Current time: 14:35 UTC"];
  assert.throws(
    () => buildExplicitDirectoryGrantGuidelines(parseS2PromptFragments(volatileGuidelines)),
    /StaticPrefixCacheViolation/,
  );
});

test("PF-2: S2 system prompt sections & space instructions wiring, replaceable fragments & cache-boundary invariants", (t) => {
  const dataDir = makeTempDir("silan-pf2-data-");
  const mountDir = makeTempDir("silan-pf2-mnt-");
  t.after(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  });
  const fileBody = "Office hours 09:00-18:00.\nKeep drafts crisp.";
  fs.writeFileSync(path.join(mountDir, "SILAN.md"), `${fileBody}\n`, "utf8");

  const space = makeSpace({
    mountedFolders: [mountDir],
    capabilities: SpaceCapabilitiesSchema.parse({ customInstructions: "Use direct prose." }),
  });
  const coreTools = S2_TOOL_DESCRIPTORS.filter((d) => d.tier === "core");
  const heavyTools = S2_TOOL_DESCRIPTORS.filter((d) => d.tier === "heavy");

  // 1. Default sources: structure, input completeness, cache safety & diff stability (no mirrored prose).
  const loadedDefault = loadFrozenSpaceInstructions({ space, dataDir });
  assert.ok(loadedDefault.spaceInstructions?.includes(space.description!));
  assert.ok(loadedDefault.spaceInstructions?.includes("Use direct prose."));
  assert.ok(loadedDefault.spaceInstructions?.includes("SILAN.md"));
  assert.ok(loadedDefault.spaceInstructions?.includes(fileBody));
  assert.deepEqual(loadedDefault.workspaceSummary, {
    spaceName: space.name,
    mountedFolderCount: 1,
    capabilitiesSummary: ["mounted_files"],
  });

  const sec0 = buildS2SystemPromptSections({
    promptBundle: DEFAULT_S2_PROMPT_BUNDLE,
    mountedTools: coreTools,
    deferredTools: heavyTools,
    modelInfo: { provider: "anthropic", modelId: "claude-sonnet-4" },
    workspaceSummary: loadedDefault.workspaceSummary,
    spaceInstructions: loadedDefault.spaceInstructions,
  });
  assert.deepEqual(Object.keys(sec0), ["preamble", "tools", "rules", "model", "workspace", "space_instructions"]);
  assert.equal(sec0.preamble, DEFAULT_S2_PROMPT_BUNDLE.systemPreamble.trim());
  for (const tool of coreTools) assert.ok(sec0.tools.includes(tool.name));
  for (const tool of heavyTools) {
    assert.ok(sec0.tools.includes(tool.name));
    const expectedDeferredSnippet = DEFAULT_S2_PROMPT_BUNDLE.toolPrompts[tool.name]?.snippet;
    if (expectedDeferredSnippet) {
      assert.ok(sec0.tools.includes(expectedDeferredSnippet));
    }
  }
  assert.ok(sec0.model.includes("claude-sonnet-4") && sec0.model.includes("anthropic"));
  assert.ok(
    sec0.workspace.includes(space.name) &&
      sec0.workspace.includes("1") &&
      sec0.workspace.includes("mounted_files"),
  );
  assert.equal(sec0.rules.includes("proposeDirectoryGrant"), false);
  assert.equal(sec0.rules.includes("proposeDirectoryRevoke"), false);
  for (const key of S2_SYSTEM_STATIC_SECTION_KEYS) {
    if (sec0[key]) assert.doesNotThrow(() => assertStaticPrefixCacheSafe(sec0[key]!));
  }
  assert.equal(diffSystemPromptSections(sec0, { ...sec0 }), null);

  const sec1 = buildS2SystemPromptSections({
    promptBundle: DEFAULT_S2_PROMPT_BUNDLE,
    mountedTools: [...coreTools, heavyTools[0]!],
    deferredTools: heavyTools.slice(1),
    modelInfo: { provider: "anthropic", modelId: "claude-sonnet-4" },
    workspaceSummary: loadedDefault.workspaceSummary,
    spaceInstructions: loadedDefault.spaceInstructions,
  });
  const delta = diffSystemPromptSections(sec0, sec1);
  assert.ok(delta && !("preamble" in delta) && "tools" in delta);

  // 2. Independent custom fragments verify every slot's exact wiring without mutating defaults.
  const custom = makeCustomFragments();
  const loadedCustom = loadFrozenSpaceInstructions({ space, dataDir, promptFragments: custom });
  assert.equal(
    loadedCustom.spaceInstructions,
    `DESC_LBL\n${space.description}\n\nCUST_LBL\nUse direct prose.\n\nFILE_LBL[SILAN.md]\n${fileBody}`,
  );

  const singleTool = S2_TOOL_DESCRIPTORS.filter((d) => d.name === "doc_catalog");
  const deferredPair = S2_TOOL_DESCRIPTORS.filter(
    (d) => d.name === "sandbox_compute" || d.name === "verify_recipe",
  );
  const secCustom = buildS2SystemPromptSections({
    promptBundle: DEFAULT_S2_PROMPT_BUNDLE,
    mountedTools: singleTool,
    deferredTools: deferredPair,
    extraGuidelines: ["EXTRA_G1", "EXTRA_G1"],
    modelInfo: { provider: "prov-x", modelId: "model-y" },
    workspaceSummary: {
      spaceName: "Alpha",
      mountedFolderCount: 2,
      capabilitiesSummary: ["cap_a", "cap_b"],
    },
    promptFragments: custom,
  });
  const expectedSnippet = DEFAULT_S2_PROMPT_BUNDLE.toolPrompts.doc_catalog!.snippet;
  const expectedDeferredLines = deferredPair.map(
    (t) => `DEFERRED_TOOL[${t.name}]=${DEFAULT_S2_PROMPT_BUNDLE.toolPrompts[t.name]!.snippet}`,
  );
  assert.equal(
    secCustom.tools,
    [
      "TOOLS_HDR",
      `TOOL[doc_catalog]=${expectedSnippet}`,
      `DEFERRED[${deferredPair.map((t) => t.name).join(" | ")}]`,
      ...expectedDeferredLines,
    ].join("\n"),
  );
  assert.ok(secCustom.rules.startsWith("RULES_HDR\nRULE="));
  assert.equal(secCustom.rules.split("RULE=EXTRA_G1").length - 1, 1, "Duplicate rules must be deduplicated");
  assert.equal(secCustom.model, "MODEL=model-y@prov-x");
  assert.equal(secCustom.workspace, "WS_HDR\nWS_NAME=Alpha\nWS_DIRS=2\nWS_CAPS=cap_a | cap_b");

  const secCustomNoProvider = buildS2SystemPromptSections({
    promptBundle: DEFAULT_S2_PROMPT_BUNDLE,
    mountedTools: singleTool,
    modelInfo: { modelId: "local-only" },
    promptFragments: custom,
  });
  assert.equal(secCustomNoProvider.model, "MODEL=local-only");
  assert.notEqual(
    DEFAULT_S2_PROMPT_FRAGMENTS.systemSections.modelWithoutProvider,
    custom.systemSections.modelWithoutProvider,
  );
});

test("PF-3: Source priority, locale selection & empty-tool fallback (including route template precedence)", () => {
  const custom = makeCustomFragments();
  const customBundle: S2PromptBundle = {
    ...DEFAULT_S2_PROMPT_BUNDLE,
    templates: {
      ...DEFAULT_S2_PROMPT_BUNDLE.templates,
      rewriteAssist: "BUNDLE[{{instructionHeader}}|{{instruction}}|{{sourceHeader}}|{{text}}]",
      noToolContinuation: "BUNDLE_NO_TOOL({{toolNames}})",
    },
  };

  // 1. Quick Summon rewrite: priority (explicit template > bundle > default) + locale + instruction branch
  assert.equal(
    buildQuickSummonRewritePrompt({
      locale: "zh",
      text: "body-zh",
      instruction: "inst-zh",
      rewriteTemplate: "EXPLICIT[{{instructionHeader}}|{{instruction}}|{{sourceHeader}}|{{text}}]",
      promptBundle: customBundle,
      promptFragments: custom,
    }),
    "EXPLICIT[ZH_RW_WITH_INST|inst-zh|ZH_RW_SRC|body-zh]",
  );
  assert.equal(
    buildQuickSummonRewritePrompt({
      locale: "zh",
      text: "body-zh",
      promptBundle: customBundle,
      promptFragments: custom,
    }),
    "BUNDLE[ZH_RW_DEFAULT||ZH_RW_SRC|body-zh]",
  );
  assert.equal(
    buildQuickSummonRewritePrompt({
      locale: "en",
      text: "body-en",
      instruction: "inst-en",
      promptBundle: customBundle,
      promptFragments: custom,
    }),
    "BUNDLE[EN_RW_WITH_INST|inst-en|EN_RW_SRC|body-en]",
  );
  assert.equal(
    buildQuickSummonRewritePrompt({
      locale: "en",
      text: "body-en",
      promptBundle: customBundle,
      promptFragments: custom,
    }),
    "BUNDLE[EN_RW_DEFAULT||EN_RW_SRC|body-en]",
  );

  // Default sources dynamically select distinct zh/en headers & keep inputs verbatim.
  const defRwZh = buildQuickSummonRewritePrompt({ locale: "zh", text: "原文内容", instruction: "简短些" });
  const defRwEn = buildQuickSummonRewritePrompt({ locale: "en", text: "Original body", instruction: "Shorten" });
  assert.ok(defRwZh.includes(DEFAULT_S2_PROMPT_FRAGMENTS.quickSummon.rewrite.zh.withInstructionHeader));
  assert.ok(defRwZh.includes(DEFAULT_S2_PROMPT_FRAGMENTS.quickSummon.rewrite.zh.sourceHeader));
  assert.ok(defRwZh.includes("简短些") && defRwZh.includes("原文内容"));
  assert.ok(defRwEn.includes(DEFAULT_S2_PROMPT_FRAGMENTS.quickSummon.rewrite.en.withInstructionHeader));
  assert.ok(defRwEn.includes(DEFAULT_S2_PROMPT_FRAGMENTS.quickSummon.rewrite.en.sourceHeader));
  assert.ok(defRwEn.includes("Shorten") && defRwEn.includes("Original body"));

  // 2. Quick Summon memory context: empty -> undefined; zh/en header & citation wiring
  assert.equal(buildQuickSummonMemoryContext({ locale: "zh", citations: [] }), undefined);
  assert.equal(
    buildQuickSummonMemoryContext({
      locale: "zh",
      citations: [{ title: "T1", excerpt: "E1" }],
      promptFragments: custom,
    }),
    "ZH_MEM_HDR\nCIT[T1]=E1",
  );
  assert.equal(
    buildQuickSummonMemoryContext({
      locale: "en",
      citations: [{ title: "T2", excerpt: "E2" }],
      promptFragments: custom,
    }),
    "EN_MEM_HDR\nCIT[T2]=E2",
  );
  const defMemZh = buildQuickSummonMemoryContext({ locale: "zh", citations: [{ title: "偏好", excerpt: "墨水屏" }] });
  const defMemEn = buildQuickSummonMemoryContext({ locale: "en", citations: [{ title: "Pref", excerpt: "E-ink" }] });
  assert.ok(defMemZh?.startsWith(DEFAULT_S2_PROMPT_FRAGMENTS.quickSummon.memoryContext.header.zh));
  assert.ok(defMemEn?.startsWith(DEFAULT_S2_PROMPT_FRAGMENTS.quickSummon.memoryContext.header.en));
  assert.notEqual(
    DEFAULT_S2_PROMPT_FRAGMENTS.quickSummon.memoryContext.header.zh,
    DEFAULT_S2_PROMPT_FRAGMENTS.quickSummon.memoryContext.header.en,
  );

  // 3. No-tool continuation:
  // (a) Real route callers pass `noToolContinuationTemplate: s2RunConfig.promptBundle.templates.noToolContinuation`;
  //     explicit template MUST take priority over zh fallback while still honoring locale separator & empty-tool label.
  assert.equal(
    renderNoToolContinuationNote({
      toolNames: ["memory_search", "doc_catalog"],
      locale: "zh",
      template: customBundle.templates.noToolContinuation,
      promptFragments: custom,
    }),
    "BUNDLE_NO_TOOL(memory_search / doc_catalog)",
  );
  assert.equal(
    renderNoToolContinuationNote({
      toolNames: [],
      locale: "zh",
      template: customBundle.templates.noToolContinuation,
      promptFragments: custom,
    }),
    "BUNDLE_NO_TOOL(DEFAULT_ZH_TOOLS)",
  );
  assert.equal(
    renderNoToolContinuationNote({
      toolNames: ["memory_search", "doc_catalog"],
      locale: "en",
      template: "HOT_OVERRIDE({{toolNames}})",
      promptBundle: customBundle,
      promptFragments: custom,
    }),
    "HOT_OVERRIDE(memory_search | doc_catalog)",
  );

  // Also verify with real default bundle template passed as route callers do for zh:
  const defaultNoToolPrefix = DEFAULT_S2_PROMPT_BUNDLE.templates.noToolContinuation!.split("{{toolNames}}")[0]!;
  const routeLikeZhNote = renderNoToolContinuationNote({
    toolNames: ["tool_a", "tool_b"],
    locale: "zh",
    template: DEFAULT_S2_PROMPT_BUNDLE.templates.noToolContinuation,
  });
  const expectedZhJoined = `tool_a${DEFAULT_S2_PROMPT_FRAGMENTS.noToolContinuation.listSeparator.zh}tool_b`;
  assert.ok(routeLikeZhNote.startsWith(defaultNoToolPrefix));
  assert.ok(routeLikeZhNote.includes(expectedZhJoined));
  assert.equal(
    routeLikeZhNote.includes(DEFAULT_S2_PROMPT_FRAGMENTS.noToolContinuation.zhTemplate.split("{{toolNames}}")[0]!),
    false,
    "Passed noToolContinuationTemplate must take priority over omitted-template zh fallback",
  );

  // (b) Omitted-template fallback: zh uses promptFragments.zhTemplate; en reuses bundle/default snapshot.
  assert.equal(
    renderNoToolContinuationNote({
      toolNames: ["tool_a", "tool_b"],
      locale: "zh",
      promptBundle: customBundle,
      promptFragments: custom,
    }),
    "ZH_FALLBACK[tool_a / tool_b]",
  );
  assert.equal(
    renderNoToolContinuationNote({
      toolNames: [],
      locale: "zh",
      promptBundle: customBundle,
      promptFragments: custom,
    }),
    "ZH_FALLBACK[DEFAULT_ZH_TOOLS]",
  );
  assert.equal(
    renderNoToolContinuationNote({
      toolNames: ["tool_a", "tool_b"],
      locale: "en",
      promptBundle: customBundle,
      promptFragments: custom,
    }),
    "BUNDLE_NO_TOOL(tool_a | tool_b)",
  );
  assert.equal(
    renderNoToolContinuationNote({
      toolNames: [],
      locale: "en",
      promptBundle: customBundle,
      promptFragments: custom,
    }),
    "BUNDLE_NO_TOOL(DEFAULT_EN_TOOLS)",
  );

  // Default omitted-template en path reuses DEFAULT_S2_PROMPT_BUNDLE.templates.noToolContinuation directly.
  const defEnNote = renderNoToolContinuationNote({ toolNames: [], locale: "en" });
  assert.ok(defEnNote.includes(DEFAULT_S2_PROMPT_FRAGMENTS.noToolContinuation.defaultToolLabel.en));
  const defNoToolPrefix = DEFAULT_S2_PROMPT_BUNDLE.templates.noToolContinuation!.split("{{toolNames}}")[0]!;
  assert.ok(defEnNote.startsWith(defNoToolPrefix));

  // 4. Clean-room user prompt: custom fragment wiring + default input completeness
  assert.equal(
    buildCleanRoomUserPrompt(
      {
        instruction: "Compare drafts.",
        artifacts: [
          { slot: "artifact_01", content: "Draft A" },
          { slot: "artifact_02", content: "Draft B" },
        ],
      },
      custom,
    ),
    "CR_INSTR_HDR\nCompare drafts.\n\nCR_ARTS_HDR\nCR_SLOT[artifact_01]\nDraft A\n\nCR_SLOT[artifact_02]\nDraft B",
  );
  const defCleanPrompt = buildCleanRoomUserPrompt({
    instruction: "Check inputs.",
    artifacts: [{ slot: "artifact_01", content: "Sample body" }],
  });
  assert.ok(defCleanPrompt.startsWith(DEFAULT_S2_PROMPT_FRAGMENTS.cleanRoom.instructionHeading));
  assert.ok(defCleanPrompt.includes(DEFAULT_S2_PROMPT_FRAGMENTS.cleanRoom.artifactsHeading));
  assert.ok(defCleanPrompt.includes("Check inputs.") && defCleanPrompt.includes("artifact_01") && defCleanPrompt.includes("Sample body"));
});

test("PF-4: Single-pass template safety prevents double substitution and RegExp $-token expansion", (t) => {
  const custom = makeCustomFragments();

  // 1. Quick Summon rewrite (both custom and real bundled rewriteAssist template)
  const advInstruction = "Preserve {{text}} and {{sourceHeader}} literally ($& $$ $128)";
  const advText = "User content with {{instruction}} and {{instructionHeader}} ($' $$)";
  const customRewriteOut = buildQuickSummonRewritePrompt({
    locale: "en",
    instruction: advInstruction,
    text: advText,
    rewriteTemplate: "{{instructionHeader}}\n{{instruction}}\n{{sourceHeader}}\n{{text}}",
    promptFragments: custom,
  });
  assert.equal(customRewriteOut, `EN_RW_WITH_INST\n${advInstruction}\nEN_RW_SRC\n${advText}`);

  const bundledRewriteOut = buildQuickSummonRewritePrompt({
    locale: "en",
    instruction: advInstruction,
    text: advText,
  });
  assert.ok(bundledRewriteOut.includes(advInstruction));
  assert.ok(bundledRewriteOut.includes(advText));

  // 2. Quick Summon memory context
  const memOut = buildQuickSummonMemoryContext({
    locale: "en",
    citations: [{ title: "Title {{excerpt}} $&", excerpt: "Body {{title}} $$ $1" }],
    promptFragments: custom,
  });
  assert.equal(memOut, "EN_MEM_HDR\nCIT[Title {{excerpt}} $&]=Body {{title}} $$ $1");

  // 3. No-tool continuation (both explicit template and zh fallback)
  const advTool = "tool_{{toolNames}}_$&";
  assert.equal(
    renderNoToolContinuationNote({
      toolNames: [advTool],
      locale: "zh",
      promptFragments: custom,
    }),
    `ZH_FALLBACK[${advTool}]`,
  );
  assert.equal(
    renderNoToolContinuationNote({
      toolNames: [advTool],
      locale: "en",
      template: "TPL({{toolNames}})",
      promptFragments: custom,
    }),
    `TPL(${advTool})`,
  );

  // 4. S2 system prompt sections
  const singleTool = S2_TOOL_DESCRIPTORS.filter((d) => d.name === "doc_catalog");
  const deferredTool = S2_TOOL_DESCRIPTORS.filter((d) => d.name === "sandbox_compute");
  const adversarialBundle: S2PromptBundle = {
    ...DEFAULT_S2_PROMPT_BUNDLE,
    toolPrompts: {
      ...DEFAULT_S2_PROMPT_BUNDLE.toolPrompts,
      doc_catalog: {
        snippet: "Inspect {{name}} safely ($& $128)",
        guidelines: ["Keep {{rule}} literal ($$)"],
      },
      sandbox_compute: {
        snippet: "Compute {{name}} safely ($& $128)",
        guidelines: [],
      },
    },
  };
  const sections = buildS2SystemPromptSections({
    promptBundle: adversarialBundle,
    mountedTools: singleTool,
    deferredTools: deferredTool,
    modelInfo: { modelId: "model-{{provider}}-$&", provider: "prov-{{modelId}}-$$" },
    workspaceSummary: {
      spaceName: "Space {{count}} {{capabilities}} $&",
      mountedFolderCount: 2,
      capabilitiesSummary: ["cap_{{spaceName}}_$$"],
    },
    promptFragments: custom,
  });
  assert.equal(
    sections.tools,
    "TOOLS_HDR\nTOOL[doc_catalog]=Inspect {{name}} safely ($& $128)\nDEFERRED[sandbox_compute]\nDEFERRED_TOOL[sandbox_compute]=Compute {{name}} safely ($& $128)",
  );
  assert.equal(sections.rules, "RULES_HDR\nRULE=Keep {{rule}} literal ($$)");
  assert.equal(sections.model, "MODEL=model-{{provider}}-$&@prov-{{modelId}}-$$");
  assert.equal(
    sections.workspace,
    "WS_HDR\nWS_NAME=Space {{count}} {{capabilities}} $&\nWS_DIRS=2\nWS_CAPS=cap_{{spaceName}}_$$",
  );

  // 5. Clean-room user prompt & Space instruction file content
  assert.equal(
    buildCleanRoomUserPrompt(
      {
        instruction: "Check {{slot}} ($&)",
        artifacts: [{ slot: "slot_{{slot}}_$$", content: "Artifact {{artifactsHeading}} $'" }],
      },
      custom,
    ),
    "CR_INSTR_HDR\nCheck {{slot}} ($&)\n\nCR_ARTS_HDR\nCR_SLOT[slot_{{slot}}_$$]\nArtifact {{artifactsHeading}} $'",
  );

  const dataDir = makeTempDir("silan-pf4-data-");
  const mountDir = makeTempDir("silan-pf4-mnt-");
  t.after(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  });
  const advFileBody = "Literal {{fileName}} and $& token.";
  fs.writeFileSync(path.join(mountDir, "SILAN.md"), `${advFileBody}\n`, "utf8");
  const loaded = loadFrozenSpaceInstructions({
    space: makeSpace({ description: undefined, mountedFolders: [mountDir] }),
    dataDir,
    promptFragments: custom,
  });
  assert.equal(loaded.spaceInstructions, `FILE_LBL[SILAN.md]\n${advFileBody}`);
});

test("PF-5: Explicit directory grant guidelines remain strictly mode-gated end-to-end", async (t) => {
  const guidelines = buildExplicitDirectoryGrantGuidelines();
  assert.ok(guidelines.length > 0);
  assert.ok(guidelines.some((g) => g.includes("proposeDirectoryGrant")));
  assert.ok(guidelines.some((g) => g.includes("proposeDirectoryRevoke") && g.includes("includeGrants")));

  const runCapture = async (mode: "explicit_default_b" | "legacy_trust_cell") => {
    const dataDir = makeTempDir(`silan-pf5-${mode}-data-`);
    const mountDir = makeTempDir(`silan-pf5-${mode}-mnt-`);
    t.after(() => {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(mountDir, { recursive: true, force: true });
    });

    const faux = fauxProvider({
      provider: "faux-pf5",
      tokensPerSecond: 1_000_000,
      models: [
        {
          id: "m1",
          name: "m1",
          contextWindow: 64_000,
          maxTokens: 2048,
          reasoning: false,
          cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 },
        },
      ],
    });
    const models = createModels();
    models.setProvider(faux.provider);
    const capturedContexts: Context[] = [];
    const origStreamSimple = models.streamSimple.bind(models);
    models.streamSimple = ((model: Model<Api>, context: Context, options?: SimpleStreamOptions) => {
      capturedContexts.push(structuredClone(context));
      return origStreamSimple(model, context, options);
    }) as typeof models.streamSimple;

    const daemon = await createDaemon({
      dataDir,
      port: 0,
      models,
      defaultModel: { provider: "faux-pf5", modelId: "m1" },
      authorizationMode: mode,
      disableExternalHarnesses: true,
      watchS2Assets: false,
      authenticator({ authorization }) {
        if (authorization === "Bearer pf5-owner-token-123456") {
          return { ok: true, principal: "editor", isHuman: true };
        }
        if (authorization === "Bearer pf5-scoped-token-123456") {
          return { ok: true, principal: "editor", isHuman: true, spaceId: "pf5-personal" };
        }
        return { ok: false };
      },
    });
    t.after(async () => {
      await daemon.close();
    });

    const postJson = async (pathname: string, body: unknown, token = "pf5-owner-token-123456") => {
      const res = await fetch(`${daemon.url}${pathname}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: res.status, json: (await res.json()) as Record<string, any> };
    };

    const personal = (
      await postJson("/api/spaces", { id: "pf5-personal", name: "Personal Space", mountedFolders: [mountDir] })
    ).json.space as { id: string };
    const shared = (await postJson("/api/shared-spaces", { name: "Shared Space" })).json.space as { id: string };
    const bot = (
      await postJson("/api/bots", {
        name: "Helper",
        handle: `helper_${mode}`,
        personaPrompt: "Helpful space collaborator.",
      })
    ).json.bot as { id: string };
    await postJson(`/api/spaces/${personal.id}/bots`, { botId: bot.id });

    const inspectTurn = async (body: Record<string, unknown>, token = "pf5-owner-token-123456") => {
      capturedContexts.length = 0;
      faux.setResponses([() => fauxAssistantMessage([fauxText("ok")])]);
      const res = await postJson("/api/runtime/turn", { explicitWeight: "heavyweight", ...body }, token);
      assert.equal(res.status, 200);
      const wire = JSON.stringify(capturedContexts[0] ?? {});
      return {
        hasGrantGuideline: wire.includes("proposeDirectoryGrant") && wire.includes("proposeDirectoryRevoke"),
        hasIncludeGrants: wire.includes("includeGrants"),
      };
    };

    const personalOwner = await inspectTurn({ spaceId: personal.id, prompt: "Check workspace" });
    const personalScoped = await inspectTurn(
      { spaceId: personal.id, prompt: "Check scoped workspace" },
      "pf5-scoped-token-123456",
    );
    const sharedOwner = await inspectTurn({ spaceId: shared.id, prompt: "Check shared workspace" });
    const botTurn = await inspectTurn({ spaceId: personal.id, targetBotId: bot.id, prompt: "Check bot workspace" });
    return { personalOwner, personalScoped, sharedOwner, botTurn };
  };

  const explicitRes = await runCapture("explicit_default_b");
  assert.equal(explicitRes.personalOwner.hasGrantGuideline, true);
  assert.equal(explicitRes.personalOwner.hasIncludeGrants, true);
  assert.equal(explicitRes.personalScoped.hasGrantGuideline, false);
  assert.equal(explicitRes.personalScoped.hasIncludeGrants, false);
  assert.equal(explicitRes.sharedOwner.hasGrantGuideline, false);
  assert.equal(explicitRes.sharedOwner.hasIncludeGrants, false);
  assert.equal(explicitRes.botTurn.hasGrantGuideline, false);
  assert.equal(explicitRes.botTurn.hasIncludeGrants, false);

  const legacyRes = await runCapture("legacy_trust_cell");
  assert.equal(legacyRes.personalOwner.hasGrantGuideline, false);
  assert.equal(legacyRes.personalOwner.hasIncludeGrants, false);
  assert.equal(legacyRes.personalScoped.hasGrantGuideline, false);
  assert.equal(legacyRes.sharedOwner.hasGrantGuideline, false);
  assert.equal(legacyRes.botTurn.hasGrantGuideline, false);
});
