import assert from "node:assert/strict";
import test from "node:test";
import { getCurrentTools, validateToolArguments, type Api, type Model, type ToolCall } from "@earendil-works/pi-ai";
import rawToolCatalog from "../config/s2/tool-catalog.json" with { type: "json" };
import rawToolPrompts from "../config/s2/prompts/tools.json" with { type: "json" };
import { selectStandaloneTurnTools } from "../apps/daemon/src/runtime/executor-turn-bridge.ts";
import { S2_DELEGATION_TOOL_SCHEMAS } from "../apps/daemon/src/s2/delegation-plugin.ts";
import { S2_NODE_TOOL_SCHEMAS } from "../apps/daemon/src/s2/node-tools-plugin.ts";
import {
  buildS2DelegationToolDescriptorsFromCatalog,
  buildS2NodeToolDescriptorsFromCatalog,
  buildS2ToolDescriptorsFromCatalog,
  filterS2ToolsForCapabilities,
  getS2ToolDescriptor,
  getS2ToolDescriptors,
  S2_DELEGATION_TOOL_NAMES,
  S2_NODE_TOOL_NAMES,
  S2ToolCatalogSchema,
  validateS2ToolArgs,
  type S2ToolDescriptor,
} from "../packages/cognition/src/index.ts";
import { S2_TOOL_NAMES } from "../packages/contracts/src/index.ts";
import {
  assertStaticPrefixCacheSafe,
  buildTranscriptPiContext,
  LIGHTWEIGHT_TOOL_SCHEMA_TOKEN_BUDGET,
  selectLightweightToolsWithActivation,
  selectTurnTools,
  type TurnToolDefinition,
} from "../packages/ports/src/model/index.ts";

const EXPLICIT_GRANT_PARAMS = [
  "includeGrants",
  "proposeDirectoryGrant",
  "proposeDirectoryRevoke",
  "requestedTerm",
  "entrustmentTargetPath",
] as const;

const UNPORTABLE_SCHEMA_KEYS = new Set(["$schema", "$defs", "$ref", "definitions", "oneOf", "const"]);
const VALID_SHA256 = "a".repeat(64);

const DUMMY_MODEL: Model<Api> = {
  id: "test-model",
  name: "test-model",
  api: "openai-responses",
  provider: "openai",
  baseUrl: "https://example.invalid/v1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 64_000,
  maxTokens: 4096,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toTurnDefs(descs: readonly S2ToolDescriptor[]): TurnToolDefinition[] {
  return descs.map((d) => ({
    name: d.name,
    description: d.description,
    parameters: d.parameters,
    tier: d.tier,
    priority: d.priority,
    requiresFileWrite: d.requiresFileWrite,
  }));
}

function assertNoBareArraysOrUnportableKeys(node: unknown, pointer: string): void {
  if (Array.isArray(node)) {
    node.forEach((child, idx) => assertNoBareArraysOrUnportableKeys(child, `${pointer}[${idx}]`));
    return;
  }
  if (!isRecord(node)) return;

  for (const [key, val] of Object.entries(node)) {
    assert.equal(UNPORTABLE_SCHEMA_KEYS.has(key), false, `${pointer} contains unportable key '${key}'`);
    if (key === "maximum") assert.notEqual(val, Number.MAX_SAFE_INTEGER, `${pointer} leaked MAX_SAFE_INTEGER`);
    if (key === "minimum") assert.notEqual(val, Number.MIN_SAFE_INTEGER, `${pointer} leaked MIN_SAFE_INTEGER`);
  }
  if (node.type === "array") {
    assert.ok(isRecord(node.items), `${pointer} (array) must define items`);
  }
  if (node.type === "object") {
    assert.ok(isRecord(node.properties), `${pointer} (object) must define properties`);
    assert.equal(node.additionalProperties, false, `${pointer} (object) must keep additionalProperties: false`);
  }
  for (const [key, val] of Object.entries(node)) {
    if (key === "properties" && isRecord(val)) {
      for (const [propName, propVal] of Object.entries(val)) {
        assertNoBareArraysOrUnportableKeys(propVal, `${pointer}.properties.${propName}`);
      }
    } else if (key === "items" || key === "anyOf") {
      assertNoBareArraysOrUnportableKeys(val, `${pointer}.${key}`);
    }
  }
}

test("S2-ACI-1: Externalized tool-catalog & prompts/tools match S2_TOOL_NAMES + S2_DELEGATION_TOOL_NAMES + S2_NODE_TOOL_NAMES 1:1 with complete nested edit schemas and mode boundaries", () => {
  const parsedCatalog = S2ToolCatalogSchema.parse(rawToolCatalog);
  const expectedNames = [...S2_TOOL_NAMES].sort();
  const expectedDelegationNames = [...S2_DELEGATION_TOOL_NAMES].sort();
  const expectedNodeNames = [...S2_NODE_TOOL_NAMES].sort();
  const expectedPromptNames = [...S2_TOOL_NAMES, ...S2_DELEGATION_TOOL_NAMES, ...S2_NODE_TOOL_NAMES].sort();

  assert.deepEqual(Object.keys(parsedCatalog.tools).sort(), expectedNames);
  assert.deepEqual(Object.keys(parsedCatalog.delegationTools).sort(), expectedDelegationNames);
  assert.deepEqual(Object.keys(parsedCatalog.nodeTools).sort(), expectedNodeNames);
  assert.deepEqual(Object.keys(rawToolPrompts).sort(), expectedPromptNames);

  // prompts/tools.json owns snippet+guidelines (hot-override description stays omitted to avoid duplicating tool-catalog).
  for (const [toolName, promptEntry] of Object.entries(rawToolPrompts)) {
    assert.equal("description" in promptEntry, false, `prompts/tools.json.${toolName} should not duplicate catalog description`);
  }

  // Compiled delegation tool descriptors remain deferred heavy tools with cache-safe portable schemas & plugin taint on subtask_result.
  const delegationDescs = buildS2DelegationToolDescriptorsFromCatalog(rawToolCatalog, S2_DELEGATION_TOOL_SCHEMAS);
  for (const name of S2_DELEGATION_TOOL_NAMES) {
    const desc = delegationDescs[name];
    assert.equal(desc.tier, "heavy");
    assert.equal(desc.requiresSpace, true);
    assert.doesNotThrow(() => assertStaticPrefixCacheSafe(desc.description));
    assertNoBareArraysOrUnportableKeys(desc.parameters, `delegation.${name}`);
  }
  assert.equal(delegationDescs.subtask_result.source, "plugin");
  assert.equal(delegationDescs.subtask_start.requiredRight, "Propose");
  assert.equal(delegationDescs.subtask_cancel.requiredRight, "Propose");
  assert.equal(delegationDescs.subtask_status.requiredRight, "ReadPlain");
  assert.equal(delegationDescs.subtask_result.requiredRight, "ReadPlain");

  // Compiled node tool descriptors come from nodeTools (tier: 'extended' projected to deferred heavy wire tier) with code-owned security gates.
  const nodeDescs = buildS2NodeToolDescriptorsFromCatalog(rawToolCatalog, S2_NODE_TOOL_SCHEMAS);
  for (const name of S2_NODE_TOOL_NAMES) {
    const desc = nodeDescs[name];
    assert.equal(desc.tier, "heavy");
    assert.equal(desc.requiresSpace, true);
    assert.doesNotThrow(() => assertStaticPrefixCacheSafe(desc.description));
    assert.equal(getS2ToolDescriptor(name)?.name, name);
  }
  assert.equal(nodeDescs.node_catalog.effectClass, "pure_read");
  assert.equal(nodeDescs.node_catalog.requiredRight, "ReadPlain");
  assert.equal(nodeDescs.node_dispatch.effectClass, "reversible");
  assert.equal(nodeDescs.node_dispatch.requiredRight, "ReadPlain");
  assert.equal(nodeDescs.node_adopt_proposal.effectClass, "reversible");
  assert.equal(nodeDescs.node_adopt_proposal.requiredRight, "Commit");
  assert.equal(nodeDescs.node_adopt_proposal.requiresFileWrite, true);

  for (const enableExplicitDirectoryGrants of [false, true]) {
    const descs = getS2ToolDescriptors({ enableExplicitDirectoryGrants });
    assert.deepEqual(descs.map((d) => d.name), [...S2_TOOL_NAMES]);

    for (const desc of descs) {
      assert.doesNotThrow(() => assertStaticPrefixCacheSafe(desc.description));
      if (desc.name !== "spreadsheet_write") {
        assertNoBareArraysOrUnportableKeys(desc.parameters, `${desc.name}(explicit=${enableExplicitDirectoryGrants})`);
      }
    }

    const serialized = JSON.stringify(descs);
    for (const gatedParam of EXPLICIT_GRANT_PARAMS) {
      assert.equal(
        serialized.includes(`"${gatedParam}"`),
        enableExplicitDirectoryGrants,
        `Mode explicit=${enableExplicitDirectoryGrants} visibility mismatch for '${gatedParam}'`,
      );
    }
  }
});

test("S2-ACI-2: Real wire projection (selectStandaloneTurnTools -> buildTranscriptPiContext -> getCurrentTools) preserves nested edit schemas and matches runtime Zod", () => {
  const buildWireTools = (opts: { turnWeight: "lightweight" | "heavyweight"; explicit: boolean; activated?: string[] }) => {
    const selected = selectStandaloneTurnTools({
      executedHarness: "s2",
      turnWeight: opts.turnWeight,
      spaceId: "spc_test",
      isHuman: true,
      enableExplicitDirectoryGrants: opts.explicit,
    });
    const addedDefs = opts.activated
      ? toTurnDefs(
          getS2ToolDescriptors({ enableExplicitDirectoryGrants: opts.explicit }).filter((d) =>
            opts.activated!.includes(d.name),
          ),
        )
      : undefined;
    const ctx = buildTranscriptPiContext({
      model: DUMMY_MODEL,
      promptSlots: { systemPrompt: "", staticSystemSections: { preamble: "Silan test" } },
      userText: "Update file and note",
      history: addedDefs ? [{ role: "system", content: "", toolsAdded: addedDefs }] : undefined,
      toolSelection: selected.toolSelection,
      nowMs: 1_700_000_000_000,
    });
    return new Map(getCurrentTools(ctx.messages).map((t) => [t.name, t]));
  };

  // Heavyweight neutral wire tools expose full nested items for note_patch_blocks & files_patch_batch.
  const heavyNeutral = buildWireTools({ turnWeight: "heavyweight", explicit: false });
  const wireNote = heavyNeutral.get("note_patch_blocks")!;
  const wireBatch = heavyNeutral.get("files_patch_batch")!;

  const validNoteArgs: ToolCall["arguments"] = {
    noteId: "note_1",
    baseRevision: 2,
    operations: [
      { op: "update", blockId: "blk_agent", content: "Updated" },
      { op: "insert", kind: "paragraph", content: "Appended", afterBlockId: "blk_user" },
      { op: "move", blockId: "blk_agent", afterBlockId: null },
      { op: "delete", blockId: "blk_old" },
    ],
  };
  const validCoEditArgs: ToolCall["arguments"] = {
    summary: "Co-edit article and note",
    files: [
      {
        path: "article.md",
        edits: [{ oldText: "v1", newText: "v2" }],
        expectedPreState: { existed: true, sha256: VALID_SHA256 },
      },
      {
        path: "appendix.md",
        lineEdits: [{ startLine: 2, endLine: 4, newText: "updated lines" }],
        expectedPreState: { existed: true, sha256: VALID_SHA256 },
      },
    ],
    notes: [
      {
        noteId: "note_1",
        baseRevision: 3,
        operations: [{ op: "insert", kind: "paragraph", content: "Synced", afterBlockId: "blk_user" }],
      },
    ],
  };

  assert.doesNotThrow(() => validateToolArguments(wireNote, { type: "toolCall", id: "c1", name: "note_patch_blocks", arguments: validNoteArgs }));
  assert.equal(validateS2ToolArgs("note_patch_blocks", validNoteArgs).ok, true);
  assert.doesNotThrow(() => validateToolArguments(wireBatch, { type: "toolCall", id: "c2", name: "files_patch_batch", arguments: validCoEditArgs }));
  assert.equal(validateS2ToolArgs("files_patch_batch", validCoEditArgs).ok, true);

  // Nested mistakes that previously passed bare `{ type: "array" }` now fail BOTH the wire JSON Schema and real Zod.
  const nestedMistakes: Array<{ tool: "note_patch_blocks" | "files_patch_batch"; wire: typeof wireNote; args: ToolCall["arguments"] }> = [
    { tool: "note_patch_blocks", wire: wireNote, args: { noteId: "n1", baseRevision: 1, operations: [{ op: "replace", blockId: "b1", content: "x" }] } },
    { tool: "note_patch_blocks", wire: wireNote, args: { noteId: "n1", baseRevision: 1, operations: [{ op: "insert", kind: "paragraph", text: "wrong key" }] } },
    { tool: "files_patch_batch", wire: wireBatch, args: { summary: "bad", files: [{ path: "a.md", newContent: "x" }] } },
    { tool: "files_patch_batch", wire: wireBatch, args: { summary: "bad", files: [{ path: "a.md", edits: [{ old_text: "a", new_text: "b" }], expectedPreState: { existed: true, sha256: VALID_SHA256 } }] } },
    { tool: "files_patch_batch", wire: wireBatch, args: { summary: "bad", files: [{ path: "a.md", edits: [{ oldText: "", newText: "b" }], expectedPreState: { existed: true, sha256: VALID_SHA256 } }] } },
    { tool: "files_patch_batch", wire: wireBatch, args: { summary: "bad", files: [{ path: "a.md", lineEdits: [{ startLine: 0, endLine: 1, newText: "x" }], expectedPreState: { existed: true, sha256: VALID_SHA256 } }] } },
    { tool: "files_patch_batch", wire: wireBatch, args: { summary: "bad", notes: [{ noteId: "n1", operations: [{ op: "insert", kind: "paragraph", content: "x" }] }] } },
  ];
  for (const m of nestedMistakes) {
    assert.throws(() => validateToolArguments(m.wire, { type: "toolCall", id: "bad", name: m.tool, arguments: m.args }));
    assert.equal(validateS2ToolArgs(m.tool, m.args).ok, false);
  }

  // Lightweight + activate_tools delta delivers the same nested schemas on demand.
  const lightActivated = buildWireTools({
    turnWeight: "lightweight",
    explicit: false,
    activated: ["files_patch_batch", "note_patch_blocks"],
  });
  assertNoBareArraysOrUnportableKeys(lightActivated.get("note_patch_blocks")!.parameters, "activated.note_patch_blocks");
  assertNoBareArraysOrUnportableKeys(lightActivated.get("files_patch_batch")!.parameters, "activated.files_patch_batch");

  // Explicit directory grant wire schemas tighten finite durationMs >= 1 (matching Zod .refine).
  const heavyExplicit = buildWireTools({ turnWeight: "heavyweight", explicit: true });
  const wireExplicitBatch = heavyExplicit.get("files_patch_batch")!;
  const wireExplicitConfirm = heavyExplicit.get("request_confirmation")!;
  const zeroDurationGrant: ToolCall["arguments"] = {
    summary: "bad term",
    files: [{ path: "a.md", newContent: "x", expectedPreState: { existed: false, sha256: null } }],
    proposeDirectoryGrant: true,
    requestedTerm: { kind: "finite", durationMs: 0 },
  };
  const zeroDurationConfirm: ToolCall["arguments"] = {
    summary: "bad term",
    proposeDirectoryGrant: true,
    requestedTerm: { kind: "finite", durationMs: 0 },
  };
  assert.throws(() => validateToolArguments(wireExplicitBatch, { type: "toolCall", id: "bad_term", name: "files_patch_batch", arguments: zeroDurationGrant }));
  assert.equal(validateS2ToolArgs("files_patch_batch", zeroDurationGrant).ok, false);
  assert.throws(() => validateToolArguments(wireExplicitConfirm, { type: "toolCall", id: "bad_confirm", name: "request_confirmation", arguments: zeroDurationConfirm }));
  assert.equal(validateS2ToolArgs("request_confirmation", zeroDurationConfirm).ok, false);
});

test("S2-ACI-3: Catalog config cannot escalate permissions, promote mutating tools to core, bypass mode gating, or weaken Zod validation", () => {
  const cloneCatalog = () => structuredClone(rawToolCatalog) as Record<string, any>;

  // 1. Injecting permission/effectClass fields into catalog fails closed (.strict()).
  const injectedRight = cloneCatalog();
  injectedRight.tools.files_patch_batch.requiredRight = "ReadPlain";
  assert.throws(() => buildS2ToolDescriptorsFromCatalog(injectedRight));

  const injectedEffect = cloneCatalog();
  injectedEffect.tools.request_confirmation.effectClass = "pure_read";
  assert.throws(() => buildS2ToolDescriptorsFromCatalog(injectedEffect));

  // 2. Promoting reversible/irreversible tools to lightweight core tier fails closed.
  const promotedWrite = cloneCatalog();
  promotedWrite.tools.files_patch_batch.tier = "core";
  assert.throws(() => buildS2ToolDescriptorsFromCatalog(promotedWrite), /S2AciCatalogSecurityError/);

  const promotedConfirm = cloneCatalog();
  promotedConfirm.tools.request_confirmation.tier = "core";
  assert.throws(() => buildS2ToolDescriptorsFromCatalog(promotedConfirm), /S2AciCatalogSecurityError/);

  // 3. Unknown or missing builtin tool names, unsupported schemaVersion, or unknown placeholder fail closed.
  const extraTool = cloneCatalog();
  extraTool.tools.shell_exec = { tier: "core", priority: 100, description: "Arbitrary shell" };
  assert.throws(() => buildS2ToolDescriptorsFromCatalog(extraTool));

  const missingTool = cloneCatalog();
  delete missingTool.tools.note_patch_blocks;
  assert.throws(() => buildS2ToolDescriptorsFromCatalog(missingTool));

  const badVersion = cloneCatalog();
  badVersion.schemaVersion = 2;
  assert.throws(() => buildS2ToolDescriptorsFromCatalog(badVersion));

  const badPlaceholder = cloneCatalog();
  badPlaceholder.tools.doc_catalog.description = "List up to {{unknownLimit}} files.";
  assert.throws(() => buildS2ToolDescriptorsFromCatalog(badPlaceholder), /unknown template placeholder/);

  const demotedActivate = cloneCatalog();
  demotedActivate.tools.activate_tools.tier = "heavy";
  assert.throws(() => buildS2ToolDescriptorsFromCatalog(demotedActivate), /S2AciCatalogSecurityError/);

  // 4. Static parameters smuggling an unknown field fails closed; mode-gated fields are stripped in neutral mode.
  const smuggledParam = cloneCatalog();
  smuggledParam.tools.spreadsheet_write.parameters.properties.bypassApproval = { type: "boolean" };
  assert.throws(() => buildS2ToolDescriptorsFromCatalog(smuggledParam), /not in trusted Zod schema/);

  const neutralCompiled = buildS2ToolDescriptorsFromCatalog(cloneCatalog(), { enableExplicitDirectoryGrants: false });
  const neutralSheet = neutralCompiled.find((d) => d.name === "spreadsheet_write")!;
  assert.equal("proposeDirectoryGrant" in (neutralSheet.parameters.properties as Record<string, unknown>), false);
  assert.equal("requestedTerm" in (neutralSheet.parameters.properties as Record<string, unknown>), false);

  // 5. Weakening static parameters in config NEVER weakens runtime Zod validation or capability filtering.
  const weakened = cloneCatalog();
  delete weakened.tools.files_patch_batch.fieldDescriptions;
  weakened.tools.files_patch_batch.parameters = { type: "object", properties: { summary: { type: "string" } } };
  const compiledWeak = buildS2ToolDescriptorsFromCatalog(weakened, { enableExplicitDirectoryGrants: false });
  const batchDesc = compiledWeak.find((d) => d.name === "files_patch_batch")!;
  assert.equal(batchDesc.effectClass, "reversible");
  assert.equal(batchDesc.requiredRight, "Commit");
  assert.equal(batchDesc.requiresFileWrite, true);
  assert.equal(batchDesc.requiresSpace, true);
  assert.equal(validateS2ToolArgs("files_patch_batch", { summary: "empty" }).ok, false);

  const readOnlyFiltered = filterS2ToolsForCapabilities({
    spaceId: "spc_1",
    allowFileWrite: false,
    allowedRights: ["ReadPlain"],
  });
  assert.equal(readOnlyFiltered.some((d) => d.name === "files_patch_batch" || d.name === "note_patch_blocks"), false);

  // 6. Delegation tool catalog entries cannot escalate permissions, clear plugin taint source, promote to core, or smuggle tools/parameters.
  const injectedSource = cloneCatalog();
  injectedSource.delegationTools.subtask_result.source = "builtin";
  assert.throws(() => buildS2DelegationToolDescriptorsFromCatalog(injectedSource, S2_DELEGATION_TOOL_SCHEMAS));

  const injectedDelegRight = cloneCatalog();
  injectedDelegRight.delegationTools.subtask_start.requiredRight = "ReadPlain";
  assert.throws(() => buildS2DelegationToolDescriptorsFromCatalog(injectedDelegRight, S2_DELEGATION_TOOL_SCHEMAS));

  const promotedDelegation = cloneCatalog();
  promotedDelegation.delegationTools.subtask_status.tier = "core";
  assert.throws(
    () => buildS2DelegationToolDescriptorsFromCatalog(promotedDelegation, S2_DELEGATION_TOOL_SCHEMAS),
    /S2AciCatalogSecurityError/,
  );

  const staticDelegParams = cloneCatalog();
  staticDelegParams.delegationTools.subtask_start.parameters = { type: "object", properties: { goal: { type: "string" } } };
  assert.throws(
    () => buildS2DelegationToolDescriptorsFromCatalog(staticDelegParams, S2_DELEGATION_TOOL_SCHEMAS),
    /S2AciCatalogSecurityError/,
  );

  const extraDelegTool = cloneCatalog();
  extraDelegTool.delegationTools.subtask_shell = { tier: "heavy", priority: 10, description: "Arbitrary shell" };
  assert.throws(() => buildS2DelegationToolDescriptorsFromCatalog(extraDelegTool, S2_DELEGATION_TOOL_SCHEMAS));

  const promotedNodeTool = cloneCatalog();
  promotedNodeTool.nodeTools.node_catalog.tier = "core";
  assert.throws(() => buildS2NodeToolDescriptorsFromCatalog(promotedNodeTool, S2_NODE_TOOL_SCHEMAS), /S2AciCatalogSecurityError/);

  const extraNodeTool = cloneCatalog();
  extraNodeTool.nodeTools.node_shell = { tier: "extended", priority: 10, description: "Arbitrary remote shell" };
  assert.throws(() => buildS2NodeToolDescriptorsFromCatalog(extraNodeTool, S2_NODE_TOOL_SCHEMAS));
});

test("S2-ACI-4: Lightweight and heavyweight schema budgets stay strictly within ceilings across modes", () => {
  for (const enableExplicitDirectoryGrants of [false, true]) {
    const defs = toTurnDefs(getS2ToolDescriptors({ enableExplicitDirectoryGrants }));
    const coreCount = defs.filter((d) => d.tier === "core").length;
    const activateTool = defs.find((d) => d.name === "activate_tools")!;

    const lightSel = selectTurnTools(defs, "lightweight");
    assert.equal(lightSel.tools.length, coreCount, "All core tools must fit under lightweight budget");
    assert.ok(lightSel.estimatedTokens < LIGHTWEIGHT_TOOL_SCHEMA_TOKEN_BUDGET);

    for (const tightBudget of [200, 450]) {
      const tightSel = selectLightweightToolsWithActivation({
        allTools: defs,
        activateTool,
        canActivate: true,
        maxLightweightTokens: tightBudget,
      });
      assert.equal(tightSel.tools[0]?.name, "activate_tools");
      assert.ok(tightSel.estimatedTokens < tightBudget);
    }

    // Keep 13-tool heavyweight wire footprint safely below the 64k window budget exercised by E1-8.
    const heavyWireChars = defs
      .filter((d) => d.name !== "activate_tools")
      .reduce((acc, d) => acc + JSON.stringify({ name: d.name, description: d.description, parameters: d.parameters }).length, 0);
    assert.ok(
      heavyWireChars <= (enableExplicitDirectoryGrants ? 13_000 : 11_500),
      `13-tool heavyweight wire chars (${heavyWireChars}) exceeded compact ceiling (explicit=${enableExplicitDirectoryGrants})`,
    );
  }
});
