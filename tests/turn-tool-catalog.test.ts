import assert from "node:assert/strict";
import test from "node:test";
import { fauxProvider } from "@earendil-works/pi-ai";
import turnToolsCatalogJson from "../config/turn-tools.json" with { type: "json" };
import { SILAN_TURN_TOOLS as ROUTE_SILAN_TURN_TOOLS } from "../apps/daemon/src/routes/runtime.ts";
import { filterToolsForBot } from "../apps/daemon/src/runtime/bot-turn.ts";
import { selectStandaloneTurnTools } from "../apps/daemon/src/runtime/executor-turn-bridge.ts";
import {
  buildTurnToolCatalog,
  EXECUTABLE_TURN_TOOL_CAPABILITIES,
  SILAN_TURN_TOOLS,
  TurnToolCatalogSchema,
} from "../apps/daemon/src/runtime/tools.ts";
import {
  DEFAULT_BOT_CAP_PRESET,
  DEFAULT_BOT_DISCLOSURE_POLICY,
  type Bot,
} from "../packages/contracts/src/index.ts";
import {
  buildTranscriptPiContext,
  estimateToolSchemaTokens,
  LIGHTWEIGHT_TOOL_SCHEMA_TOKEN_BUDGET,
  selectTurnTools,
} from "../packages/ports/src/model/index.ts";

interface MutableTurnToolEntry {
  name: string;
  description: string;
  parameters: {
    type: string;
    properties: Record<string, Record<string, unknown>>;
    required?: string[];
  };
  tier: string;
  priority: number;
  [key: string]: unknown;
}

interface MutableTurnToolCatalog {
  schemaVersion: number;
  tools: MutableTurnToolEntry[];
  [key: string]: unknown;
}

function cloneCatalog(): MutableTurnToolCatalog {
  return structuredClone(turnToolsCatalogJson) as unknown as MutableTurnToolCatalog;
}

function makeBot(allowFileWrite: boolean): Bot {
  return {
    id: `bot_turn_catalog_${allowFileWrite ? "rw" : "ro"}`,
    name: "Catalog Guard Tester",
    handle: "catalog_guard",
    personaPrompt: "Helpful assistant",
    lifecycleState: "active",
    archivedAtMs: null,
    compartmentId: "cmp_bot_catalog",
    defaultHarness: "model",
    toolWhitelist: [],
    capPreset: { ...DEFAULT_BOT_CAP_PRESET, allowFileWrite },
    disclosurePolicy: DEFAULT_BOT_DISCLOSURE_POLICY,
    tags: [],
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
  };
}

const REGISTERED_TOOL_NAMES = Object.keys(EXECUTABLE_TURN_TOOL_CAPABILITIES);
const WRITE_GATED_TOOL_NAMES = Object.entries(EXECUTABLE_TURN_TOOL_CAPABILITIES)
  .filter(([, policy]) => policy.requiresFileWrite)
  .map(([name]) => name)
  .sort();
const READ_ONLY_TOOL_NAMES = Object.entries(EXECUTABLE_TURN_TOOL_CAPABILITIES)
  .filter(([, policy]) => !policy.requiresFileWrite)
  .map(([name]) => name)
  .sort();

test("TURN-TOOLS-1: config/turn-tools.json conforms to schema, aligns 1:1 with executable capabilities, and honors tool budgets", () => {
  assert.equal(ROUTE_SILAN_TURN_TOOLS, SILAN_TURN_TOOLS, "routes/runtime.ts must re-export SILAN_TURN_TOOLS");
  assert.ok(Object.isFrozen(SILAN_TURN_TOOLS));
  assert.ok(Object.isFrozen(EXECUTABLE_TURN_TOOL_CAPABILITIES));

  const parsedCatalog = TurnToolCatalogSchema.parse(turnToolsCatalogJson);
  assert.deepStrictEqual(
    SILAN_TURN_TOOLS,
    buildTurnToolCatalog(parsedCatalog, EXECUTABLE_TURN_TOOL_CAPABILITIES),
  );

  const configNames = parsedCatalog.tools.map((t) => t.name);
  const builtNames = SILAN_TURN_TOOLS.map((t) => t.name);
  assert.deepStrictEqual(builtNames, configNames, "SILAN_TURN_TOOLS must preserve config/turn-tools.json order");
  assert.deepStrictEqual(
    [...builtNames].sort(),
    [...REGISTERED_TOOL_NAMES].sort(),
    "Config entries must match code-owned executable capabilities 1:1",
  );

  for (let i = 0; i < parsedCatalog.tools.length; i++) {
    const rawCfg = turnToolsCatalogJson.tools[i]!;
    const cfg = parsedCatalog.tools[i]!;
    const built = SILAN_TURN_TOOLS[i]!;
    assert.equal(built.description, cfg.description);
    assert.deepStrictEqual(built.parameters, cfg.parameters);
    assert.equal(built.tier, cfg.tier);
    assert.equal(built.priority, cfg.priority);
    assert.ok(Object.isFrozen(built));
    assert.ok(Object.isFrozen(built.parameters));
    assert.equal("requiresFileWrite" in rawCfg, false, `Config entry '${cfg.name}' must not declare requiresFileWrite`);
    const policy = EXECUTABLE_TURN_TOOL_CAPABILITIES[built.name as keyof typeof EXECUTABLE_TURN_TOOL_CAPABILITIES];
    assert.equal(built.requiresFileWrite, policy.requiresFileWrite ? true : undefined);
  }

  // Lightweight selection derives from config tier/priority and stays strictly under LIGHTWEIGHT_TOOL_SCHEMA_TOKEN_BUDGET
  const expectedCoreNames = SILAN_TURN_TOOLS
    .filter((t) => t.tier === "core")
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
    .map((t) => t.name);
  const lightSel = selectTurnTools(SILAN_TURN_TOOLS, "lightweight");
  assert.ok(lightSel.tools.length > 0 && lightSel.tools.length <= expectedCoreNames.length);
  assert.deepStrictEqual(
    lightSel.tools.map((t) => t.name),
    expectedCoreNames.slice(0, lightSel.tools.length),
  );
  assert.equal(lightSel.estimatedTokens, estimateToolSchemaTokens(lightSel.tools));
  assert.ok(
    lightSel.estimatedTokens < LIGHTWEIGHT_TOOL_SCHEMA_TOKEN_BUDGET,
    `Lightweight tools (${lightSel.estimatedTokens}t) exceeded ${LIGHTWEIGHT_TOOL_SCHEMA_TOKEN_BUDGET}t budget`,
  );

  const heavySel = selectTurnTools(SILAN_TURN_TOOLS, "heavyweight");
  assert.equal(heavySel.tools.length, SILAN_TURN_TOOLS.length);
  assert.deepStrictEqual(heavySel.tools.map((t) => t.name), builtNames);
  assert.deepStrictEqual(heavySel.droppedToolNames, []);
  assert.equal(heavySel.estimatedTokens, estimateToolSchemaTokens(SILAN_TURN_TOOLS));
});

test("TURN-TOOLS-2: buildTurnToolCatalog rejects missing, duplicate, unknown, and malformed entries and isolates mutations", () => {
  const missingOne = cloneCatalog();
  missingOne.tools.pop();
  assert.throws(() => buildTurnToolCatalog(missingOne), /missing tool definition/i);

  const duplicated = cloneCatalog();
  duplicated.tools.push(structuredClone(duplicated.tools[0]!));
  assert.throws(() => buildTurnToolCatalog(duplicated), /duplicate tool entry/i);

  const firstRegisteredName = REGISTERED_TOOL_NAMES[0]!;
  for (const bogusName of ["shell_exec", "toString", "__proto__", ` ${firstRegisteredName} `]) {
    const withUnknown = cloneCatalog();
    withUnknown.tools.push({
      name: bogusName,
      description: "Arbitrary tool injected through config.",
      parameters: { type: "object", properties: { cmd: { type: "string" } }, required: ["cmd"] },
      tier: "heavy",
      priority: 10,
    });
    assert.throws(
      () => buildTurnToolCatalog(withUnknown),
      /unknown tool/i,
      `Config must not register unknown tool '${bogusName}'`,
    );
  }

  const badVersion = cloneCatalog();
  badVersion.schemaVersion = 2;
  assert.throws(() => buildTurnToolCatalog(badVersion));

  const badExtraTopKey = cloneCatalog();
  badExtraTopKey.extraFlag = true;
  assert.throws(() => buildTurnToolCatalog(badExtraTopKey));

  const emptyDesc = cloneCatalog();
  emptyDesc.tools[0]!.description = "   ";
  assert.throws(() => buildTurnToolCatalog(emptyDesc));

  const badRequired = cloneCatalog();
  badRequired.tools[0]!.parameters.required = ["undeclaredField"];
  assert.throws(() => buildTurnToolCatalog(badRequired), /not declared in properties/i);

  const firstParamKey = Object.keys(cloneCatalog().tools[0]!.parameters.properties)[0]!;
  const dupRequired = cloneCatalog();
  dupRequired.tools[0]!.parameters.required = [firstParamKey, firstParamKey];
  assert.throws(() => buildTurnToolCatalog(dupRequired), /duplicate required parameter/i);

  const emptyPropSchema = cloneCatalog();
  emptyPropSchema.tools[0]!.parameters.properties[firstParamKey] = {};
  assert.throws(() => buildTurnToolCatalog(emptyPropSchema), /must not be empty/i);

  const badPriority = cloneCatalog();
  badPriority.tools[0]!.priority = -5;
  assert.throws(() => buildTurnToolCatalog(badPriority));

  // Defensive clone & immutability: mutating caller input or attempting to tamper with built entries fails.
  const mutableInput = cloneCatalog();
  const originalFirstParamSchema = structuredClone(mutableInput.tools[0]!.parameters.properties[firstParamKey]);
  const isolated = buildTurnToolCatalog(mutableInput);
  mutableInput.tools[0]!.parameters.properties[firstParamKey]!.type = "boolean";
  assert.deepStrictEqual(
    (isolated[0]!.parameters.properties as Record<string, unknown>)[firstParamKey],
    originalFirstParamSchema,
  );
  const firstWriteToolName = WRITE_GATED_TOOL_NAMES[0]!;
  const writeEntry = isolated.find((t) => t.name === firstWriteToolName)!;
  assert.throws(() => {
    (writeEntry as { requiresFileWrite?: boolean }).requiresFileWrite = false;
  }, TypeError);
});

test("TURN-TOOLS-3: file-write authorization stays strictly code-owned and cannot be stripped via config", () => {
  assert.ok(WRITE_GATED_TOOL_NAMES.length > 0 && READ_ONLY_TOOL_NAMES.length > 0);
  const writeMarked = SILAN_TURN_TOOLS.filter((t) => t.requiresFileWrite).map((t) => t.name).sort();
  assert.deepStrictEqual(writeMarked, WRITE_GATED_TOOL_NAMES);

  const sampleReadOnlyName = READ_ONLY_TOOL_NAMES[0]!;
  for (const [toolName, injectedFlag] of [
    ...WRITE_GATED_TOOL_NAMES.map((name) => [name, false] as const),
    [sampleReadOnlyName, true] as const,
  ]) {
    const tampered = cloneCatalog();
    const target = tampered.tools.find((t) => t.name === toolName)!;
    target.requiresFileWrite = injectedFlag;
    assert.throws(
      () => buildTurnToolCatalog(tampered),
      `Config must reject explicit requiresFileWrite override on '${toolName}'`,
    );
  }

  // Reconfiguring descriptions/tier/priority of write tools must never weaken write gating.
  const promoted = cloneCatalog();
  for (const name of WRITE_GATED_TOOL_NAMES) {
    const entry = promoted.tools.find((t) => t.name === name)!;
    entry.description = `Custom tuned ${name} description`;
    entry.tier = "core";
    entry.priority = 999;
  }
  const rebuilt = buildTurnToolCatalog(promoted);
  for (const name of WRITE_GATED_TOOL_NAMES) {
    const def = rebuilt.find((t) => t.name === name)!;
    assert.equal(def.tier, "core");
    assert.equal(def.priority, 999);
    assert.equal(def.requiresFileWrite, true, `'${name}' must retain code-owned requiresFileWrite=true`);
  }

  const roNames = new Set(filterToolsForBot(rebuilt, makeBot(false)).map((t) => t.name));
  for (const writeName of WRITE_GATED_TOOL_NAMES) {
    assert.equal(roNames.has(writeName), false);
  }
  for (const readName of READ_ONLY_TOOL_NAMES) {
    assert.equal(roNames.has(readName), true);
  }

  const rwNames = new Set(filterToolsForBot(rebuilt, makeBot(true)).map((t) => t.name));
  for (const writeName of WRITE_GATED_TOOL_NAMES) {
    assert.equal(rwNames.has(writeName), true);
  }

  const standaloneRo = selectStandaloneTurnTools({
    executedHarness: "model",
    turnWeight: "heavyweight",
    spaceId: "spc_catalog",
    bot: makeBot(false),
  });
  assert.equal(standaloneRo.usingLegacyToolSet, true);
  for (const writeName of WRITE_GATED_TOOL_NAMES) {
    assert.equal(standaloneRo.allowedToolNames.has(writeName), false);
  }
  assert.equal(standaloneRo.allowedToolNames.has(sampleReadOnlyName), true);

  // Explicit legacy-only toolWhitelist on S2 harness also enforces code-owned write gating.
  const legacyWhitelistRoBot: Bot = {
    ...makeBot(false),
    defaultHarness: "s2",
    toolWhitelist: [sampleReadOnlyName, ...WRITE_GATED_TOOL_NAMES],
  };
  const legacyFallbackRo = selectStandaloneTurnTools({
    executedHarness: "s2",
    turnWeight: "heavyweight",
    spaceId: "spc_catalog",
    bot: legacyWhitelistRoBot,
  });
  assert.equal(legacyFallbackRo.usingLegacyToolSet, true);
  assert.deepStrictEqual([...legacyFallbackRo.allowedToolNames], [sampleReadOnlyName]);

  // Replaceable capability registry: policy elevation is strictly code-driven, independent of config JSON.
  const customCapabilities = {
    ...EXECUTABLE_TURN_TOOL_CAPABILITIES,
    [sampleReadOnlyName]: { requiresFileWrite: true },
  };
  const customBuilt = buildTurnToolCatalog(turnToolsCatalogJson, customCapabilities);
  assert.equal(customBuilt.find((t) => t.name === sampleReadOnlyName)?.requiresFileWrite, true);
  assert.equal(
    filterToolsForBot(customBuilt, makeBot(false)).some((t) => t.name === sampleReadOnlyName),
    false,
  );
});

test("TURN-TOOLS-4: Catalog description/schema/tier edits propagate into the model Context.tools while enforcing write gating", () => {
  const readOnlyName = READ_ONLY_TOOL_NAMES[0]!;
  const writeName = WRITE_GATED_TOOL_NAMES[0]!;
  const customReadDesc = "Updated read-only tool description from catalog config.";
  const customWriteDesc = "Updated write tool description promoted in catalog config.";

  const modified = cloneCatalog();
  const roEntry = modified.tools.find((t) => t.name === readOnlyName)!;
  roEntry.description = customReadDesc;
  roEntry.parameters.properties.format = { type: "string" };
  roEntry.tier = "core";
  roEntry.priority = 950;

  const rwEntry = modified.tools.find((t) => t.name === writeName)!;
  rwEntry.description = customWriteDesc;
  rwEntry.tier = "core";
  rwEntry.priority = 999;

  const rebuilt = buildTurnToolCatalog(modified);
  const faux = fauxProvider({
    api: "openai-responses",
    provider: "faux-tool-delivery",
    models: [{ id: "faux-tool-v1", name: "Faux Tool v1", contextWindow: 128_000, maxTokens: 4096 }],
  });
  const model = faux.getModel();

  // Read-only bot: model receives modified read-only description & schema, zero write-gated tools, and no internal requiresFileWrite flag
  const roSelection = selectTurnTools(filterToolsForBot(rebuilt, makeBot(false)), "lightweight");
  const roCtx = buildTranscriptPiContext({
    model,
    promptSlots: { systemPrompt: "Static system prefix." },
    userText: "Inspect workspace state.",
    toolSelection: roSelection,
    nowMs: 1_780_000_000_000,
  });
  const roModelTools = roCtx.tools ?? [];
  const deliveredRo = roModelTools.find((t) => t.name === readOnlyName);
  assert.ok(deliveredRo, `Expected model Context.tools to include '${readOnlyName}'`);
  assert.equal(deliveredRo.description, customReadDesc);
  assert.deepStrictEqual(
    (deliveredRo.parameters as { properties: Record<string, unknown> }).properties.format,
    { type: "string" },
  );
  for (const w of WRITE_GATED_TOOL_NAMES) {
    assert.equal(roModelTools.some((t) => t.name === w), false, `Read-only model Context must exclude '${w}'`);
  }
  for (const tool of roModelTools) {
    assert.equal("requiresFileWrite" in tool, false, "Internal authorization metadata must not leak to model tool schema");
  }

  // Read-write bot: model receives the promoted write tool with its updated catalog description
  const rwSelection = selectTurnTools(filterToolsForBot(rebuilt, makeBot(true)), "lightweight");
  const rwCtx = buildTranscriptPiContext({
    model,
    promptSlots: { systemPrompt: "Static system prefix." },
    userText: "Apply workspace update.",
    toolSelection: rwSelection,
    nowMs: 1_780_000_000_000,
  });
  const rwModelTools = rwCtx.tools ?? [];
  const deliveredRw = rwModelTools.find((t) => t.name === writeName);
  assert.ok(deliveredRw, `Expected read-write model Context.tools to include promoted '${writeName}'`);
  assert.equal(deliveredRw.description, customWriteDesc);
});
