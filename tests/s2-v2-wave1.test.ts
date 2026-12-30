import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  getCurrentSystemPrompt,
  getCurrentTools,
  type Context,
  type SystemMessage,
} from "@earendil-works/pi-ai";
import {
  buildS2SystemPromptSections,
  DEFAULT_S2_PROMPT_BUNDLE,
  DEFAULT_S2_SOFT_HARNESS_POLICY,
  diffSystemPromptSections,
  mergeS2HarnessPolicy,
  renderSafePromptTemplate,
  resolveScopedS2Policy,
  runS2ExecutionLoop,
  S2_TOOL_DESCRIPTORS,
  type S2LifecycleEvent,
  type S2ToolBackend,
} from "../packages/cognition/src/index.ts";
import {
  DEFAULT_BOT_CAP_PRESET,
  DEFAULT_BOT_DISCLOSURE_POLICY,
  PlaybookStepV2Schema,
  S2SoftHarnessPolicySchema,
  S2_HARD_KERNEL_CEILINGS,
  SpaceCapabilitiesSchema,
  type Bot,
} from "../packages/contracts/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";
import { normalizeToolCallId } from "../packages/ports/src/executor/s2-adapter-helpers.ts";
import { S2ExecutorAdapter } from "../packages/ports/src/executor/index.ts";
import {
  assertStaticPrefixCacheSafe,
  classifyTurnWeight,
  createModelPort,
  selectTurnTools,
} from "../packages/ports/src/model/index.ts";
import { OutputRedactor, PreSendSecretScanner } from "../packages/secrets/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { selectStandaloneTurnTools } from "../apps/daemon/src/runtime/executor-turn-bridge.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function apiJson(
  baseUrl: string,
  token: string,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

function parseSseFrames(raw: string): Array<{ event: string; data: Record<string, unknown> }> {
  const frames: Array<{ event: string; data: Record<string, unknown> }> = [];
  for (const block of raw.split("\n\n")) {
    const lines = block.trim().split("\n");
    let event = "message";
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length === 0) continue;
    try {
      frames.push({ event, data: JSON.parse(dataLines.join("\n")) as Record<string, unknown> });
    } catch {
      frames.push({ event, data: { raw: dataLines.join("\n") } });
    }
  }
  return frames;
}

function makeFauxModels(faux: ReturnType<typeof fauxProvider>) {
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}

function makeSpaceCap(kernel: Microkernel, spaceId: string, compartmentId: string) {
  const now = kernel.clock.bootNowMs();
  const target = `space:${spaceId}`;
  return {
    id: "cap_w1_test",
    issuer: "test",
    subject: "brain",
    compartment: compartmentId,
    allowedActions: [
      { right: "ReadPlain" as const, target, purpose: "*", worldScope: "real" as const },
      { right: "Propose" as const, target, purpose: "*", worldScope: "real" as const },
      { right: "Commit" as const, target, purpose: "*", worldScope: "real" as const },
    ],
    issuedEpoch: kernel.getAuthorityEpoch(),
    execExpiresBootMs: now + 60_000,
    kekExpiresBootMs: now + 60_000,
    worldScope: "real" as const,
    maxDisclosureBits: 0,
  };
}

function createMockBackend(overrides: Partial<S2ToolBackend> = {}): S2ToolBackend {
  return {
    docCatalog: async () => ({ files: ["ledger.csv"], notes: [] }),
    docReadWindow: async () => ({ existed: true, sha256: "a".repeat(64), content: "row1" }),
    docSearch: async () => ({ matches: [] }),
    sandboxCompute: async () => ({ ok: true, stdout: "42", stderr: "", exitCode: 0 }),
    notePatchBlocks: async () => ({ ok: true }),
    filesPatchBatch: async () => ({ status: "committed", batchId: "b_1", summary: "ok" }),
    verifyRecipe: async () => ({ ok: true }),
    requestConfirmation: async () => ({ suspended: true, fiberId: "fib_1", summary: "confirm" }),
    ...overrides,
  };
}

test("W1-1 (#11): Externalized prompt/policy 5-tier overrides, safe template rendering, atomic hot-reload, fail-closed rollback, and Run-Scoped snapshot lock", async () => {
  // 1. Safe template rendering (NB-4: `$128`, `$&`, `$$` never expanded as RegExp tokens)
  const rendered = renderSafePromptTemplate("Total {{amount}} for {{item}} ({{unknown}})", {
    amount: "$128.50 $$ $& $'",
    item: "Invoice",
  });
  assert.equal(rendered, "Total $128.50 $$ $& $' for Invoice ({{unknown}})");

  // 2. 5-tier zero-migration policy override chain & cross-field / hard-ceiling enforcement
  const baseGlobal = S2SoftHarnessPolicySchema.parse({
    schemaVersion: 1,
    loop: { maxToolSteps: 14 },
    scopedOverrides: {
      bySpaceId: { sp_shop: { loop: { maxToolSteps: 18 } } },
      byBotId: { bot_acct: { tools: { sandboxDefaultTimeoutMs: 12_000 } } },
      byPlaybookId: { pb_reconcile: { folding: { chunkSteps: 6 } } },
    },
  });
  const capParsed = SpaceCapabilitiesSchema.parse({
    customInstructions: "营业时间 09:00-21:00",
    instructionFiles: ["SILAN.md"],
    harnessPolicyOverride: { loop: { maxToolSteps: 20 } },
  });
  const stepParsed = PlaybookStepV2Schema.parse({
    id: "step_1",
    title: "Reconcile ledger",
    description: "Check totals",
    actionKind: "compute",
    harnessPolicyOverride: { tools: { docReadDefaultLines: 150, docReadMaxLines: 250 } },
  });
  const effective = resolveScopedS2Policy(baseGlobal, {
    spaceId: "sp_shop",
    spaceOverride: capParsed.harnessPolicyOverride,
    botId: "bot_acct",
    playbookId: "pb_reconcile",
    playbookStepOverride: stepParsed.harnessPolicyOverride,
  });
  assert.equal(effective.loop.maxToolSteps, 20);
  assert.equal(effective.tools.sandboxDefaultTimeoutMs, 12_000);
  assert.equal(effective.folding.chunkSteps, 6);
  assert.equal(effective.tools.docReadDefaultLines, 150);
  assert.equal(effective.tools.docReadMaxLines, 250);
  assert.equal(effective.scopedOverrides, undefined);

  // Hard ceiling, strict unknown key, and post-merge cross-field rejection
  assert.throws(
    () => S2SoftHarnessPolicySchema.parse({ loop: { maxToolSteps: S2_HARD_KERNEL_CEILINGS.absoluteMaxToolSteps + 1 } }),
    /<=|Too big|invalid/i,
  );
  assert.throws(
    () => S2SoftHarnessPolicySchema.parse({ unknownFlag: true }),
    /Unrecognized/i,
  );
  assert.throws(
    () => mergeS2HarnessPolicy(DEFAULT_S2_SOFT_HARNESS_POLICY, { folding: { targetTokens: 9000 } }),
    /targetTokens.*must be <= folding\.softInlineTokenCeiling/,
  );

  // 3. Live daemon hot-reload, fail-closed rollback, symlink/hardlink rejection, & Run-Scoped snapshot lock
  const dataDir = makeTempDir("silan-w1-hotreload-");
  const mountDir = makeTempDir("silan-w1-mount-");
  fs.writeFileSync(path.join(mountDir, "SILAN.md"), "Shop guide: 营业时间 09:00-21:00.\nAlways verify totals.\n", "utf8");

  const capturedContexts: Context[] = [];
  let releaseStep0Tool!: () => void;
  const step0Entered = new Promise<void>((res) => {
    void res;
  });
  let notifyStep0Entered!: () => void;
  const step0ReadyPromise = new Promise<void>((res) => {
    notifyStep0Entered = res;
  });
  const step0ReleasePromise = new Promise<void>((res) => {
    releaseStep0Tool = res;
  });
  void step0Entered;

  const faux = fauxProvider({ api: "openai-responses", provider: "faux-w1" });
  faux.setResponses([
    (ctx) => {
      capturedContexts.push(ctx);
      return fauxAssistantMessage([fauxToolCall("doc_catalog", {}, { id: "call_lock_0" })], { stopReason: "toolUse" });
    },
    (ctx) => {
      capturedContexts.push(ctx);
      return fauxAssistantMessage([fauxText("Run 1 done.")]);
    },
    (ctx) => {
      capturedContexts.push(ctx);
      return fauxAssistantMessage([fauxText("Run 2 done with reloaded preamble.")]);
    },
  ]);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models: makeFauxModels(faux),
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
    watchS2Assets: true,
    authenticator: (req) => {
      if (req.authorization === "Bearer non-human-token") {
        return { ok: true, principal: "agent-x", isHuman: false, spaceId: "sp_any" };
      }
      if (req.authorization === "Bearer human-token-123456") {
        return { ok: true, principal: "lev", isHuman: true };
      }
      return { ok: false };
    },
  });

  try {
    const humanTok = "human-token-123456";
    // Non-human blocked 403 on all /api/settings/s2-* endpoints
    const nonHumanGet = await apiJson(daemon.url, "non-human-token", "GET", "/api/settings/s2-assets");
    assert.equal(nonHumanGet.status, 403);
    const nonHumanReload = await apiJson(daemon.url, "non-human-token", "POST", "/api/settings/s2-assets/reload");
    assert.equal(nonHumanReload.status, 403);
    const nonHumanPut = await apiJson(daemon.url, "non-human-token", "PUT", "/api/settings/s2-policy", { schemaVersion: 1 });
    assert.equal(nonHumanPut.status, 403);

    const initialAssets = await apiJson(daemon.url, humanTok, "GET", "/api/settings/s2-assets");
    assert.equal(initialAssets.status, 200);
    const hashV1 = String(initialAssets.json.promptBundleHash);
    const policyHashV1 = String(initialAssets.json.policyHash);
    assert.equal(hashV1.length, 64);

    // PUT /api/settings/s2-policy valid atomic update -> hot-reloads policyHash & versionSeq
    const putOk = await apiJson(daemon.url, humanTok, "PUT", "/api/settings/s2-policy", {
      schemaVersion: 1,
      loop: { maxToolSteps: 16 },
    });
    assert.equal(putOk.status, 200);
    assert.equal(putOk.json.ok, true);
    assert.notEqual(String(putOk.json.policyHash), policyHashV1);
    const policyHashV2 = String(putOk.json.policyHash);

    // PUT /api/settings/s2-policy exceeding hard ceiling -> 400 & previous policy preserved
    const putBad = await apiJson(daemon.url, humanTok, "PUT", "/api/settings/s2-policy", {
      schemaVersion: 1,
      loop: { maxToolSteps: 999 },
    });
    assert.equal(putBad.status, 400);
    const afterBadPut = await apiJson(daemon.url, humanTok, "GET", "/api/settings/s2-assets");
    assert.equal(String(afterBadPut.json.policyHash), policyHashV2);

    // Bad reload: volatile timestamp in <dataDir>/prompts/system-preamble.md -> 422 & rollback
    const promptsDir = path.join(dataDir, "prompts");
    fs.mkdirSync(promptsDir, { recursive: true });
    fs.writeFileSync(path.join(promptsDir, "system-preamble.md"), "You are Silan. Current time: 14:35 UTC\n", "utf8");
    const badTsReload = await apiJson(daemon.url, humanTok, "POST", "/api/settings/s2-assets/reload");
    assert.equal(badTsReload.status, 422);
    assert.equal(badTsReload.json.ok, false);
    assert.match(String(badTsReload.json.error), /StaticPrefixCacheViolation/);
    assert.equal(String(badTsReload.json.promptBundleHash), hashV1);

    // Bad reload: secret token in prompt -> 422, ZERO plaintext echoed, rollback preserved
    const fakeSecret = "sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz1234567890";
    fs.writeFileSync(path.join(promptsDir, "system-preamble.md"), `You are Silan. Key: ${fakeSecret}\n`, "utf8");
    const badSecReload = await apiJson(daemon.url, humanTok, "POST", "/api/settings/s2-assets/reload");
    assert.equal(badSecReload.status, 422);
    assert.equal(String(badSecReload.json.error).includes(fakeSecret), false, "Secret MUST NEVER be echoed in reload error");
    assert.equal(String(badSecReload.json.promptBundleHash), hashV1);

    // Bad reload: symlink (O_NOFOLLOW) -> 422 & rollback
    const outsideFile = path.join(mountDir, "outside-preamble.md");
    fs.writeFileSync(outsideFile, "You are Silan via symlink.\n", "utf8");
    fs.unlinkSync(path.join(promptsDir, "system-preamble.md"));
    fs.symlinkSync(outsideFile, path.join(promptsDir, "system-preamble.md"));
    const badSymReload = await apiJson(daemon.url, humanTok, "POST", "/api/settings/s2-assets/reload");
    assert.equal(badSymReload.status, 422);
    assert.match(String(badSymReload.json.error), /AssetSymlinkDenied/);
    assert.equal(String(badSymReload.json.promptBundleHash), hashV1);

    // Bad reload: hardlink (nlink > 1) -> 422 & rollback
    fs.unlinkSync(path.join(promptsDir, "system-preamble.md"));
    const siblingTarget = path.join(promptsDir, "hardlink-src.md");
    fs.writeFileSync(siblingTarget, "You are Silan via hardlink.\n", "utf8");
    fs.linkSync(siblingTarget, path.join(promptsDir, "system-preamble.md"));
    const badHardReload = await apiJson(daemon.url, humanTok, "POST", "/api/settings/s2-assets/reload");
    assert.equal(badHardReload.status, 422);
    assert.match(String(badHardReload.json.error), /AssetHardlinkDenied/);
    assert.equal(String(badHardReload.json.promptBundleHash), hashV1);
    fs.unlinkSync(path.join(promptsDir, "system-preamble.md"));
    fs.unlinkSync(siblingTarget);

    // Clean reload back to valid baseline
    const cleanReload = await apiJson(daemon.url, humanTok, "POST", "/api/settings/s2-assets/reload");
    assert.equal(cleanReload.status, 200);
    assert.equal(String(cleanReload.json.promptBundleHash), hashV1);

    // Run-Scoped Snapshot Lock: start 2-step S2 run, hot-reload preamble AND mutate SILAN.md mid-run!
    const spRes = await apiJson(daemon.url, humanTok, "POST", "/api/spaces", {
      name: "09:00 晨会铺子",
      mountedFolders: [mountDir],
      capabilities: { customInstructions: "Keep ledger notes crisp." },
    });
    assert.equal(spRes.status, 201);
    const space = spRes.json.space as { id: string; compartmentId: string };

    // Use S2ExecutorAdapter with real daemon.s2AssetRegistry + paused step 0 tool to test exact mid-run hot-reload
    const adapter = new S2ExecutorAdapter({
      modelPort: daemon.modelPort,
      kernel: daemon.kernel,
      backendFactory: () =>
        createMockBackend({
          docCatalog: async () => {
            notifyStep0Entered();
            await step0ReleasePromise;
            return { files: ["SILAN.md"], notes: [] };
          },
        }),
    });

    const snapBeforeRun = daemon.s2AssetRegistry.getSnapshot();
    const run1Promise = adapter.executeStep({
      runId: "run_lock_test_1",
      spaceId: space.id,
      compartmentId: space.compartmentId,
      botId: null,
      provider: faux.provider.id,
      modelId: faux.models[0]!.id,
      staticSystemPrefix: snapBeforeRun.prompts.systemPreamble,
      dynamicContext: "",
      prompt: "Check workspace files",
      allowedTools: S2_TOOL_DESCRIPTORS.filter((t) => t.name !== "activate_tools").map((t) => t.name),
      capCeiling: { allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: null },
      s2Policy: snapBeforeRun.policy,
      s2PromptBundle: snapBeforeRun.prompts,
      s2PromptBundleHash: snapBeforeRun.promptBundleHash,
      s2PolicyHash: snapBeforeRun.policyHash,
      s2WorkspaceSummary: { spaceName: "09:00 晨会铺子", mountedFolderCount: 1, capabilitiesSummary: ["mounted_files"] },
      s2SpaceInstructions: "Shop guide: 营业时间 09:00-21:00.\nAlways verify totals.",
      maxCostUsd: 0,
      signal: new AbortController().signal,
    });

    // Wait until step 0 tool is actively executing
    await step0ReadyPromise;

    // Hot-reload system-preamble.md via atomic temp-file + rename (tests Linux inotify directory watch + explicit reload)
    const reloadedPreamble = "You are Silan v2 Hot-Reloaded Edition.\nHonor verified human rules verbatim.\n";
    const tmpPreamble = path.join(promptsDir, ".preamble.tmp");
    fs.writeFileSync(tmpPreamble, reloadedPreamble, "utf8");
    fs.renameSync(tmpPreamble, path.join(promptsDir, "system-preamble.md"));
    fs.writeFileSync(path.join(mountDir, "SILAN.md"), "MID-RUN MUTATED SILAN.md\n", "utf8");

    // Wait briefly for directory-level debounced fs.watch to auto-reload!
    let sawAutoReload = false;
    for (let i = 0; i < 20; i += 1) {
      if (daemon.s2AssetRegistry.getSnapshot().promptBundleHash !== hashV1) {
        sawAutoReload = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    if (!sawAutoReload) {
      const r = await apiJson(daemon.url, humanTok, "POST", "/api/settings/s2-assets/reload");
      assert.equal(r.status, 200);
    }
    const snapAfterReload = daemon.s2AssetRegistry.getSnapshot();
    assert.notEqual(snapAfterReload.promptBundleHash, hashV1, "Hot-reload MUST update promptBundleHash");

    // Release step 0 tool so Run 1 completes step 1
    releaseStep0Tool();
    const run1Res = await run1Promise;
    assert.equal(run1Res.s2Trace?.promptBundleHash, hashV1, "Active Run 1 MUST lock initial promptBundleHash");
    assert.equal(capturedContexts.length, 2);
    // Verify step 0 and step 1 leading SystemMessage are 100% BYTE-IDENTICAL (KV cache intact!)
    const sys0 = capturedContexts[0]!.messages[0] as SystemMessage;
    const sys1 = capturedContexts[1]!.messages[0] as SystemMessage;
    assert.equal(sys0.role, "system");
    assert.equal(sys1.role, "system");
    assert.equal(capturedContexts[0]!.systemPrompt, undefined, "Context.systemPrompt MUST be undefined to avoid double SystemMessage");
    assert.equal(capturedContexts[0]!.tools, undefined, "Context.tools MUST be undefined when transcript SystemMessage carries toolsAdded");
    assert.equal(JSON.stringify(sys0.sections), JSON.stringify(sys1.sections), "Leading sections MUST stay byte-identical across mid-run hot-reload");
    assert.equal(sys0.sections?.space_instructions?.includes("09:00-21:00"), true, "Natural clock text in space_instructions MUST NOT crash");

    // Next NEW turn (Run 2) picks up the hot-reloaded preamble & new promptBundleHash via HTTP /api/runtime/turn!
    const run2Http = await apiJson(daemon.url, humanTok, "POST", "/api/runtime/turn", {
      spaceId: space.id,
      prompt: "帮我检查一下今日台账",
    });
    assert.equal(run2Http.status, 200);
    assert.equal(run2Http.json.promptBundleHash, snapAfterReload.promptBundleHash);
    assert.equal((run2Http.json.s2Trace as { promptBundleHash?: string })?.promptBundleHash, snapAfterReload.promptBundleHash);
    assert.equal(capturedContexts.length, 3);
    const sysRun2 = getCurrentSystemPrompt(capturedContexts[2]!.messages);
    assert.equal(sysRun2.includes("Hot-Reloaded Edition"), true, "New turn MUST use hot-reloaded preamble");
    assert.equal(sysRun2.includes("MID-RUN MUTATED SILAN.md"), true, "New turn MUST read updated SILAN.md");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("W1-2 (#1) & W1-3 (#2): Capability-driven routing (zero keyword bias), deferred tool descriptions, default S2 activate_tools expansion, tension preservation & unauthorized denial", async () => {
  // 1. Keyword-free, language-invariant routing: identical structural/capability inputs yield identical weights
  const multilingualPrompts = [
    "算下本月毛利",
    "把昨天账单改一下",
    "算下128乘37",
    "update my notes",
    "ok, update my notes",
    "你好",
    "hi",
    "ok, thanks!",
    "Bonjour",
    "こんにちは",
    "",
  ];
  for (const prompt of multilingualPrompts) {
    assert.equal(classifyTurnWeight({ text: prompt, canActivateTools: true }), "lightweight", `S2 activatable -> lightweight: ${prompt}`);
    assert.equal(classifyTurnWeight({ text: prompt, canActivateTools: false }), "heavyweight", `Non-activatable -> heavyweight: ${prompt}`);
    assert.equal(classifyTurnWeight({ text: prompt }), "heavyweight", `Default without dynamic activation -> heavyweight: ${prompt}`);
  }
  assert.equal(classifyTurnWeight({ text: "你好", hasAttachments: true, canActivateTools: true }), "heavyweight");
  assert.equal(classifyTurnWeight({ text: "你好", explicitWeight: "heavyweight", canActivateTools: true }), "heavyweight");
  assert.equal(classifyTurnWeight({ text: "算下128乘37", explicitWeight: "lightweight", canActivateTools: false }), "lightweight");

  // Standalone tool selection honors activation capability, budget, attachments, and non-activating fallbacks
  const s2DefaultSel = selectStandaloneTurnTools({ executedHarness: "s2", spaceId: "spc_sel", isHuman: true });
  assert.equal(s2DefaultSel.turnWeight, "lightweight");
  assert.equal(s2DefaultSel.canActivateTools, true);
  assert.equal(s2DefaultSel.toolSelection.tools.some((t) => t.name === "activate_tools"), true);
  assert.ok(s2DefaultSel.toolSelection.estimatedTokens < 1500);
  assert.equal(s2DefaultSel.allowedToolNames.has("sandbox_compute"), true);

  const s2AttachSel = selectStandaloneTurnTools({ executedHarness: "s2", spaceId: "spc_sel", isHuman: true, hasAttachments: true });
  assert.equal(s2AttachSel.turnWeight, "heavyweight");
  assert.equal(s2AttachSel.toolSelection.tools.some((t) => t.name === "sandbox_compute"), true);

  const makeRoutingBot = (overrides: Partial<Bot>): Bot => ({
    id: "bot_route_check",
    name: "Route Check Bot",
    handle: "routecheck",
    personaPrompt: "Check routing",
    lifecycleState: "active",
    archivedAtMs: null,
    compartmentId: "cmp_route_bot",
    defaultHarness: "s2",
    toolWhitelist: [],
    capPreset: { ...DEFAULT_BOT_CAP_PRESET },
    disclosurePolicy: DEFAULT_BOT_DISCLOSURE_POLICY,
    tags: [],
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
    ...overrides,
  });

  // S2 bot lacking ReadPlain cannot execute activate_tools -> stays heavyweight so authorized write tools remain reachable
  const commitOnlyBot = makeRoutingBot({
    capPreset: { ...DEFAULT_BOT_CAP_PRESET, allowFileWrite: true, allowedRights: ["Commit"] },
  });
  const commitOnlySel = selectStandaloneTurnTools({ executedHarness: "s2", spaceId: "spc_sel", bot: commitOnlyBot });
  assert.equal(commitOnlySel.canActivateTools, false);
  assert.equal(commitOnlySel.turnWeight, "heavyweight");
  assert.equal(commitOnlySel.toolSelection.tools.some((t) => t.name === "files_patch_batch"), true);
  assert.equal(commitOnlySel.toolSelection.tools.some((t) => t.name === "activate_tools"), false);
  // Explicit lightweight on bot lacking ReadPlain still NEVER escalates to mount activate_tools
  const commitOnlyExplicitLight = selectStandaloneTurnTools({
    executedHarness: "s2",
    spaceId: "spc_sel",
    bot: commitOnlyBot,
    explicitWeight: "lightweight",
  });
  assert.equal(commitOnlyExplicitLight.toolSelection.tools.some((t) => t.name === "activate_tools"), false);

  // Legacy model harness (no dynamic activation) keeps all authorized tools reachable while preserving read-only write gating
  const legacyRoBot = makeRoutingBot({
    defaultHarness: "model",
    capPreset: { ...DEFAULT_BOT_CAP_PRESET, allowFileWrite: false },
  });
  const legacyRoSel = selectStandaloneTurnTools({ executedHarness: "model", spaceId: "spc_sel", bot: legacyRoBot });
  assert.equal(legacyRoSel.usingLegacyToolSet, true);
  assert.equal(legacyRoSel.canActivateTools, false);
  assert.equal(legacyRoSel.turnWeight, "heavyweight");
  assert.equal(legacyRoSel.allowedToolNames.has("read_mounted_file"), true);
  assert.equal(legacyRoSel.allowedToolNames.has("write_mounted_file"), false);

  // 2. Sectioned prompt builder & diff + concise semantic descriptions for authorized deferred tools only
  const coreOnly = S2_TOOL_DESCRIPTORS.filter((t) => t.tier === "core");
  const heavyOnly = S2_TOOL_DESCRIPTORS.filter((t) => t.tier === "heavy");
  const sec0 = buildS2SystemPromptSections({
    promptBundle: DEFAULT_S2_PROMPT_BUNDLE,
    mountedTools: coreOnly,
    deferredTools: heavyOnly,
    modelInfo: { provider: "anthropic", modelId: "claude-sonnet-4" },
    workspaceSummary: { spaceName: "Writing Room", mountedFolderCount: 1, capabilitiesSummary: ["mounted_files"] },
    spaceInstructions: "Keep tone calm. Office hours 09:00-18:00.",
  });
  assert.deepEqual(Object.keys(sec0), ["preamble", "tools", "rules", "model", "workspace", "space_instructions"]);
  assert.equal(sec0.tools.includes("activate_tools"), true);
  assert.equal(
    sec0.tools.includes(DEFAULT_S2_PROMPT_BUNDLE.toolPrompts.sandbox_compute!.snippet),
    true,
    "Deferred tools section MUST include concise semantic snippet for authorized deferred tools",
  );
  assert.equal(diffSystemPromptSections(sec0, { ...sec0 }), null);

  // Read-only deferred set MUST NOT expose unauthorized write tools
  const roOnlyDeferred = heavyOnly.filter((t) => !t.requiresFileWrite && t.requiredRight === "ReadPlain");
  const secRo = buildS2SystemPromptSections({
    promptBundle: DEFAULT_S2_PROMPT_BUNDLE,
    mountedTools: coreOnly,
    deferredTools: roOnlyDeferred,
  });
  assert.equal(secRo.tools.includes("sandbox_compute"), true);
  assert.equal(secRo.tools.includes("files_patch_batch"), false);
  assert.equal(secRo.tools.includes("note_patch_blocks"), false);

  const sec1 = buildS2SystemPromptSections({
    promptBundle: DEFAULT_S2_PROMPT_BUNDLE,
    mountedTools: [...coreOnly, heavyOnly[0]!],
    deferredTools: heavyOnly.slice(1),
    modelInfo: { provider: "anthropic", modelId: "claude-sonnet-4" },
    workspaceSummary: { spaceName: "Writing Room", mountedFolderCount: 1, capabilitiesSummary: ["mounted_files"] },
    spaceInstructions: "Keep tone calm. Office hours 09:00-18:00.",
  });
  const delta = diffSystemPromptSections(sec0, sec1);
  assert.ok(delta);
  assert.equal("preamble" in delta, false, "Unchanged preamble MUST NOT be re-sent in diff");
  assert.equal("tools" in delta, true);
  assert.equal("rules" in delta, true);

  // 3. End-to-end DEFAULT S2 turn (NO explicitWeight) -> lightweight budget + deferred semantic catalog + activate_tools cache-safe expansion + cross-space tension preservation + unauthorized tool denial
  const dataDir = makeTempDir("silan-w1-activate-");
  const seenContexts: Context[] = [];
  const faux = fauxProvider({ api: "openai-responses", provider: "faux-act" });
  faux.setResponses([
    (ctx) => {
      seenContexts.push(ctx);
      return fauxAssistantMessage(
        [fauxToolCall("activate_tools", { toolNames: ["sandbox_compute"] }, { id: "call_act_1" })],
        { stopReason: "toolUse" },
      );
    },
    (ctx) => {
      seenContexts.push(ctx);
      return fauxAssistantMessage(
        [fauxToolCall("sandbox_compute", { language: "node", code: "console.log(128*37)" }, { id: "call_sb_1" })],
        { stopReason: "toolUse" },
      );
    },
    (ctx) => {
      seenContexts.push(ctx);
      return fauxAssistantMessage([fauxText("128 * 37 = 4736")]);
    },
  ]);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models: makeFauxModels(faux),
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
    watchS2Assets: false,
  });

  try {
    const tok = daemon.authToken!;
    const sp = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "Math Space" })).json.space as { id: string };
    const turn = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: "算下128乘37",
    });
    assert.equal(turn.status, 200);
    assert.equal(turn.json.turnWeight, "lightweight", "Default S2 turn with activation capability starts lightweight under schema budget");
    assert.equal(turn.json.replyText, "128 * 37 = 4736");
    // Step 0 mounted only core + activate_tools (< 1500t), NOT sandbox_compute, while advertising sandbox_compute's semantic snippet
    const step0Sel = turn.json.toolSelection as { estimatedTokens: number; mountedToolNames: string[] };
    assert.ok(step0Sel.estimatedTokens < 1500);
    const toolsStep0 = getCurrentTools(seenContexts[0]!.messages).map((t) => t.name);
    assert.equal(toolsStep0.includes("activate_tools"), true);
    assert.equal(toolsStep0.includes("sandbox_compute"), false);
    const step0Sys = seenContexts[0]!.messages[0] as SystemMessage;
    assert.equal(
      (step0Sys.sections?.tools ?? "").includes(DEFAULT_S2_PROMPT_BUNDLE.toolPrompts.sandbox_compute!.snippet),
      true,
      "Step 0 prompt must give semantic description of deferred sandbox_compute",
    );
    // Step 1 kept messages[0] payload (role/content/sections/toolsAdded) BYTE-IDENTICAL and appended incremental role:"system"
    const stripTs = (m: unknown) => {
      const { timestamp: _ts, ...rest } = m as Record<string, unknown>;
      return rest;
    };
    assert.deepEqual(
      stripTs(seenContexts[0]!.messages[0]),
      stripTs(seenContexts[1]!.messages[0]),
      "Step 1 leading SystemMessage MUST stay byte-identical to Step 0 after activate_tools",
    );
    const toolsStep1 = getCurrentTools(seenContexts[1]!.messages).map((t) => t.name);
    assert.equal(toolsStep1.includes("sandbox_compute"), true, "sandbox_compute MUST be active in Step 1");
    // Dynamically activated sandbox_compute MUST NOT be stripped from modelResult.toolCalls!
    const returnedToolNames = ((turn.json.modelResult as { toolCalls: Array<{ name: string }> }).toolCalls).map((t) => t.name);
    assert.equal(returnedToolNames.includes("sandbox_compute"), true);

    // Same conditions across different natural languages route identically on real daemon /api/runtime/turn
    faux.setResponses([
      () => fauxAssistantMessage([fauxText("ok zh")]),
      () => fauxAssistantMessage([fauxText("ok fr")]),
      () => fauxAssistantMessage([fauxText("ok en")]),
      () => fauxAssistantMessage([fauxText("ok attach")]),
    ]);
    const tZh = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", { spaceId: sp.id, prompt: "你好" });
    const tFr = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", { spaceId: sp.id, prompt: "Bonjour" });
    const tEn = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", { spaceId: sp.id, prompt: "Review our monthly budget" });
    assert.equal(tZh.status, 200);
    assert.equal(tFr.status, 200);
    assert.equal(tEn.status, 200);
    assert.equal(tZh.json.turnWeight, "lightweight");
    assert.equal(tFr.json.turnWeight, "lightweight");
    assert.equal(tEn.json.turnWeight, "lightweight");
    assert.deepEqual(
      (tZh.json.toolSelection as { mountedToolNames: string[] }).mountedToolNames,
      (tFr.json.toolSelection as { mountedToolNames: string[] }).mountedToolNames,
    );
    assert.deepEqual(
      (tFr.json.toolSelection as { mountedToolNames: string[] }).mountedToolNames,
      (tEn.json.toolSelection as { mountedToolNames: string[] }).mountedToolNames,
    );

    // Attachment semantics preserved even for short greeting text
    const tAttach = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: "你好",
      hasAttachments: true,
    });
    assert.equal(tAttach.status, 200);
    assert.equal(tAttach.json.turnWeight, "heavyweight");
    assert.equal((tAttach.json.toolSelection as { mountedToolNames: string[] }).mountedToolNames.includes("sandbox_compute"), true);

    // Default S2 lightweight tool budget MUST NOT silently disable cross-space tension recall when includeTensions is omitted
    const spOther = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "Factory Ops" })).json.space as { id: string; compartmentId: string };
    daemon.tensionStore.saveCard({
      id: "tc_w1_preserve",
      spaceId: spOther.id,
      compartmentId: spOther.compartmentId,
      predicate: "bottleneck_shift_after_optimization",
      deNounedSkeleton: "Optimizing upstream throughput shifts the bottleneck to downstream inspection queue.",
      anchor: "Factory Ops queue study",
      evidenceQuote: "Upstream throughput doubled and review queue became the new bottleneck.",
      confidence: 0.92,
      silenceThreshold: 0.45,
      createdAtMs: Date.now(),
    });
    const restrictedBotRes = await apiJson(daemon.url, tok, "POST", "/api/bots", {
      name: "NoCrossSpaceBot",
      handle: "nocrossspace",
      personaPrompt: "Stay strictly within active space",
    });
    assert.equal(restrictedBotRes.status, 201);
    const restrictedBotId = String((restrictedBotRes.json.bot as { id: string }).id);
    const legacyBotRes = await apiJson(daemon.url, tok, "POST", "/api/bots", {
      name: "LegacyModelBot",
      handle: "legacymodelbot",
      personaPrompt: "Legacy model harness bot",
      defaultHarness: "model",
      capPreset: { ...DEFAULT_BOT_CAP_PRESET, allowFileWrite: false },
    });
    assert.equal(legacyBotRes.status, 201);
    const legacyBotId = String((legacyBotRes.json.bot as { id: string }).id);
    faux.setResponses([
      () => fauxAssistantMessage([fauxText("Tension seen.")]),
      () => fauxAssistantMessage([fauxText("Explicit lightweight skips tension.")]),
      () => fauxAssistantMessage([fauxText("Restricted bot no cross-space tension.")]),
      () => fauxAssistantMessage([fauxText("Legacy bot greeting keeps authorized tools reachable.")]),
    ]);
    const tensionPrompt = "After we optimized stage one throughput, the bottleneck moved to the downstream review queue.";
    const defaultTensionTurn = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: tensionPrompt,
    });
    assert.equal(defaultTensionTurn.status, 200);
    assert.equal(defaultTensionTurn.json.turnWeight, "lightweight");
    assert.ok(
      ((defaultTensionTurn.json.tensionHits as unknown[]) ?? []).length >= 1,
      "Default S2 lightweight tool budget must not silently suppress cross-space tensions",
    );
    const explicitLightTensionTurn = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: tensionPrompt,
      explicitWeight: "lightweight",
    });
    assert.equal(explicitLightTensionTurn.status, 200);
    assert.equal(((explicitLightTensionTurn.json.tensionHits as unknown[]) ?? []).length, 0);
    const restrictedBotTensionTurn = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      targetBotId: restrictedBotId,
      prompt: tensionPrompt,
    });
    assert.equal(restrictedBotTensionTurn.status, 200);
    assert.equal(((restrictedBotTensionTurn.json.tensionHits as unknown[]) ?? []).length, 0);

    // Non-activating legacy model harness on Bot Home keeps all authorized tools reachable even on "你好",
    // while still strictly excluding write-gated tools for a read-only bot
    const legacyBotTurn = await apiJson(daemon.url, tok, "POST", `/api/bots/${legacyBotId}/turn`, {
      prompt: "你好",
    });
    assert.equal(legacyBotTurn.status, 200);
    assert.equal(legacyBotTurn.json.turnWeight, "heavyweight");
    const legacyBotMounted = legacyBotTurn.json.mountedToolNames as string[];
    assert.equal(legacyBotMounted.includes("read_mounted_file"), true);
    assert.equal(legacyBotMounted.includes("write_mounted_file"), false);

    // Verify unauthorized tool activation is strictly blocked AND unauthorized tools never appear in deferred prompt catalog
    const kernel = daemon.kernel;
    const roCap = makeSpaceCap(kernel, sp.id, "cmp_ro_check");
    let roPromptTools = "";
    const deniedRes = await runS2ExecutionLoop({
      spaceId: sp.id,
      compartmentId: "cmp_ro_check",
      kernel,
      cap: roCap,
      allowedRights: ["ReadPlain"],
      allowFileWrite: false,
      initialMountedToolNames: ["doc_catalog"],
      initialHistory: [{ role: "user", content: "try escalate" }],
      backend: createMockBackend(),
      callModel: async ({ stepIndex, initialSystemSections }) => {
        if (stepIndex === 0) {
          roPromptTools = initialSystemSections.tools ?? "";
          return {
            text: "",
            thinking: "",
            stopReason: "toolUse",
            toolCalls: [{ id: "c_deny", name: "activate_tools", arguments: { toolNames: ["files_patch_batch"] } }],
          };
        }
        return { text: "denied cleanly", thinking: "", stopReason: "stop", toolCalls: [] };
      },
    });
    assert.equal(deniedRes.trace.toolCalls[0]?.status, "blocked");
    assert.equal(roPromptTools.includes("files_patch_batch"), false, "Unauthorized write tool must never appear in deferred catalog");
    assert.equal(roPromptTools.includes("note_patch_blocks"), false, "Unauthorized note write tool must never appear in deferred catalog");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("W1-4 (#4): stopReason==='length' truncated toolCalls execute 0 times, emit no premature tool_start, recover cleanly, and enforce consecutive cap", async () => {
  const dir = makeTempDir("silan-w1-trunc-");
  const kernel = new Microkernel({ dir });
  try {
    let filesPatchCalls = 0;
    const faux = fauxProvider({ api: "openai-responses", provider: "faux-trunc" });
    faux.setResponses([
      () =>
        fauxAssistantMessage(
          [fauxToolCall("files_patch_batch", { summary: "half-baked" }, { id: "call_trunc_1" })],
          { stopReason: "length" },
        ),
      () => fauxAssistantMessage([fauxText("Recovered with smaller output.")]),
    ]);
    const modelPort = createModelPort({ models: makeFauxModels(faux) });
    const events: Array<{ type: string; status?: string; toolName?: string }> = [];
    const adapter = new S2ExecutorAdapter({
      modelPort,
      kernel,
      backendFactory: () =>
        createMockBackend({
          filesPatchBatch: async () => {
            filesPatchCalls += 1;
            return { status: "committed", batchId: "should_never_run", summary: "bad" };
          },
        }),
    });

    const res = await adapter.executeStep({
      runId: "run_trunc_1",
      spaceId: "sp_1",
      compartmentId: "cmp_1",
      botId: null,
      provider: faux.provider.id,
      modelId: faux.models[0]!.id,
      staticSystemPrefix: DEFAULT_S2_PROMPT_BUNDLE.systemPreamble,
      dynamicContext: "",
      prompt: "Patch big file",
      allowedTools: ["files_patch_batch", "doc_catalog"],
      capCeiling: { allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: null },
      s2Policy: DEFAULT_S2_SOFT_HARNESS_POLICY,
      s2PromptBundle: DEFAULT_S2_PROMPT_BUNDLE,
      maxCostUsd: 0,
      onEvent: (ev) => {
        if (ev.type === "tool_start" || ev.type === "tool_end") {
          events.push({ type: ev.type, toolName: ev.toolName, status: ev.type === "tool_end" ? ev.status : undefined });
        }
      },
      signal: new AbortController().signal,
    });

    assert.equal(filesPatchCalls, 0, "Truncated files_patch_batch MUST NEVER execute");
    assert.equal(res.text, "Recovered with smaller output.");
    // Exactly 1 tool_start + 1 tool_end(error) from kernel (NOT duplicate premature stream tool_start!)
    assert.deepEqual(events, [
      { type: "tool_start", toolName: "files_patch_batch", status: undefined },
      { type: "tool_end", toolName: "files_patch_batch", status: "error" },
    ]);
    assert.equal(res.modelTurnResult?.toolCalls.length, 0, "Truncated toolCalls MUST NOT be surfaced as executed toolCalls");

    // Consecutive truncation cap terminates loop cleanly
    const cap = makeSpaceCap(kernel, "sp_1", "cmp_1");
    let stepCalls = 0;
    const capped = await runS2ExecutionLoop({
      spaceId: "sp_1",
      compartmentId: "cmp_1",
      kernel,
      cap,
      allowedRights: ["ReadPlain"],
      allowFileWrite: false,
      policy: mergeS2HarnessPolicy(DEFAULT_S2_SOFT_HARNESS_POLICY, { loop: { maxConsecutiveLengthTruncations: 2 } }),
      initialHistory: [{ role: "user", content: "loop trunc" }],
      backend: createMockBackend(),
      callModel: async () => {
        stepCalls += 1;
        return {
          text: "",
          thinking: "",
          stopReason: "length",
          toolCalls: [{ id: `t_${stepCalls}`, name: "doc_catalog", arguments: {} }],
        };
      },
    });
    assert.equal(stepCalls, 2);
    assert.equal(capped.stopReason, "length");
  } finally {
    kernel.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("W1-5 (#5): Real-time tool_start / tool_update / tool_end SSE streaming, late progress drop, secret redaction, and quirky toolCall.id normalization", async () => {
  const dataDir = makeTempDir("silan-w1-sse-");
  const LIVE_SECRET = "sk-ant-api03-SecretChunkToken998877665544332211";
  const observedOrder: string[] = [];
  let lateProgressFn: ((u: { stream: "stdout"; delta: string }) => void) | undefined;

  const faux = fauxProvider({ api: "openai-responses", provider: "faux-sse" });
  const quirkyLongId = `tc\u0000_${"x".repeat(160)}`;
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("doc_catalog", {}, { id: quirkyLongId })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxText("All streaming events delivered cleanly.")]),
  ]);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models: makeFauxModels(faux),
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
    watchS2Assets: false,
  });

  try {
    // 1. Unit check: real-time emission order, late update drop, & secret redaction in S2ExecutorAdapter
    const redactor = new OutputRedactor();
    redactor.register("live_key", LIVE_SECRET);
    const scanner = new PreSendSecretScanner();
    scanner.setKnownSecrets([{ name: "live_key", value: LIVE_SECRET }]);

    const adapter = new S2ExecutorAdapter({
      modelPort: daemon.modelPort,
      kernel: daemon.kernel,
      redactor,
      scanner,
      backendFactory: () =>
        createMockBackend({
          docCatalog: async (_args, ctx) => {
            lateProgressFn = ctx.onProgress;
            ctx.onProgress?.({ stream: "stdout", delta: `Scanning... leaked=${LIVE_SECRET}` });
            await new Promise((r) => setTimeout(r, 25));
            ctx.onProgress?.({ stream: "progress", delta: "50% done" });
            return { files: ["a.md"], notes: [] };
          },
        }),
    });

    const adapterEvents: Array<{ type: string; delta?: string; callId?: string; durationMs?: number }> = [];
    const stepRes = await adapter.executeStep({
      runId: "run_sse_unit",
      spaceId: "sp_sse",
      compartmentId: "cmp_sse",
      botId: null,
      provider: faux.provider.id,
      modelId: faux.models[0]!.id,
      staticSystemPrefix: DEFAULT_S2_PROMPT_BUNDLE.systemPreamble,
      dynamicContext: "",
      prompt: "List files with live progress",
      allowedTools: ["doc_catalog"],
      capCeiling: { allowedRights: ["ReadPlain"], allowFileWrite: false, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: null },
      s2Policy: DEFAULT_S2_SOFT_HARNESS_POLICY,
      s2PromptBundle: DEFAULT_S2_PROMPT_BUNDLE,
      maxCostUsd: 0,
      onEvent: (ev) => {
        observedOrder.push(ev.type);
        if (ev.type === "tool_start" || ev.type === "tool_update" || ev.type === "tool_end") {
          adapterEvents.push({
            type: ev.type,
            callId: ev.callId,
            delta: ev.type === "tool_update" ? ev.delta : undefined,
            durationMs: ev.type === "tool_end" ? ev.durationMs : undefined,
          });
        }
      },
      signal: new AbortController().signal,
    });

    // Trigger late callback AFTER tool completion — MUST be ignored by acceptingUpdates guard!
    lateProgressFn?.({ stream: "stdout", delta: "LATE_SHOULD_BE_DROPPED" });

    assert.equal(stepRes.text, "All streaming events delivered cleanly.");
    assert.deepEqual(
      adapterEvents.map((e) => e.type),
      ["tool_start", "tool_update", "tool_update", "tool_end"],
    );
    // tool_end MUST arrive BEFORE text delta / final status:done (real-time, not end-of-loop replay!)
    assert.ok(observedOrder.indexOf("tool_end") < observedOrder.lastIndexOf("delta"));
    // Quirky 160-char + NUL ID normalized to valid <= 128 non-control string
    assert.ok(adapterEvents[0]!.callId!.length <= 128 && !adapterEvents[0]!.callId!.includes("\u0000"));
    assert.equal(
      adapterEvents.some((e) => e.delta?.includes(LIVE_SECRET)),
      false,
      "tool_update.delta MUST redact secrets",
    );
    assert.equal(
      adapterEvents.some((e) => e.delta?.includes("LATE_SHOULD_BE_DROPPED")),
      false,
      "Late onProgress after tool completion MUST be ignored",
    );

    // 2. End-to-end HTTP SSE check via POST /api/runtime/turn (stream: true)
    const tok = daemon.authToken!;
    const sp = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "SSE Space" })).json.space as { id: string };
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("doc_catalog", {}, { id: "sse_call_1" })], { stopReason: "toolUse" }),
      () => fauxAssistantMessage([fauxText("SSE stream complete.")]),
    ]);
    const sseRes = await fetch(`${daemon.url}/api/runtime/turn`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${tok}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        spaceId: sp.id,
        prompt: "列出这个空间里的文件清单",
        stream: true,
      }),
    });
    assert.equal(sseRes.status, 200);
    const sseText = await sseRes.text();
    const frames = parseSseFrames(sseText);
    const eventNames = frames.map((f) => f.event);
    const metaFrame = frames.find((f) => f.event === "meta");
    assert.ok(metaFrame?.data.runId, "SSE meta frame MUST include runId");
    assert.ok(metaFrame?.data.promptBundleHash, "SSE meta frame MUST include promptBundleHash");
    assert.ok(metaFrame?.data.policyHash, "SSE meta frame MUST include policyHash");
    assert.ok(eventNames.includes("tool_start"), "SSE MUST emit live tool_start");
    assert.ok(eventNames.includes("tool_end"), "SSE MUST emit live tool_end");
    assert.ok(eventNames.indexOf("tool_start") < eventNames.indexOf("tool_end"));
    assert.ok(eventNames.indexOf("tool_end") < eventNames.indexOf("done"));

    // 3. Direct lightweight selectTurnTools sanity (< 1500t)
    const sel = selectTurnTools(
      S2_TOOL_DESCRIPTORS.map((d) => ({
        name: d.name,
        description: d.description,
        parameters: d.parameters,
        tier: d.tier,
        priority: d.priority,
      })),
      "lightweight",
    );
    assert.ok(sel.estimatedTokens < 1500);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("W1-6: Red-Team & Black-Box QA R1 security closures (RT-W1-B1..B6, QA-W1-B1..B3, NB1..NB3)", async () => {
  // 1. RT-W1-B3: SpaceCapabilities.instructionFiles MUST reject dotfiles (.env) & nested paths
  assert.equal(SpaceCapabilitiesSchema.safeParse({ instructionFiles: [".env"] }).success, false);
  assert.equal(SpaceCapabilitiesSchema.safeParse({ instructionFiles: [".env.production"] }).success, false);
  assert.equal(SpaceCapabilitiesSchema.safeParse({ instructionFiles: ["config/.env"] }).success, false);
  assert.equal(SpaceCapabilitiesSchema.safeParse({ instructionFiles: ["SILAN.md", "notes.txt"] }).success, true);

  // 2. RT-W1-B6: Cross-tier clamping in resolveScopedS2Policy never throws 502 on valid individual tiers
  const globalWithTiers = S2SoftHarnessPolicySchema.parse({
    schemaVersion: 1,
    scopedOverrides: {
      bySpaceId: { sp_x: { folding: { softInlineTokenCeiling: 4000, targetTokens: 2000 } } },
      byBotId: { bot_y: { folding: { softInlineTokenCeiling: 1500, targetTokens: 1500 } } },
    },
  });
  const clamped = resolveScopedS2Policy(globalWithTiers, {
    spaceId: "sp_x",
    botId: "bot_y",
    requestOverride: { folding: { targetTokens: 2000 } },
  });
  assert.equal(clamped.folding.softInlineTokenCeiling, 1500);
  assert.ok(clamped.folding.targetTokens <= clamped.folding.softInlineTokenCeiling);

  const dataDir = makeTempDir("silan-w1-r1-closures-");
  const mountDir = makeTempDir("silan-w1-r1-mount-");
  const outsideDir = makeTempDir("silan-w1-r1-outside-");
  const seenContexts: Context[] = [];
  const faux = fauxProvider({ api: "openai-responses", provider: "faux-r1c" });
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models: makeFauxModels(faux),
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
    watchS2Assets: true,
    authenticator: (req) => {
      if (req.authorization === "Bearer human-r1-token-12345") {
        return { ok: true, principal: "lev", isHuman: true };
      }
      if (req.authorization?.startsWith("Bearer scoped:")) {
        return { ok: true, principal: "lev-scoped", isHuman: true, spaceId: req.authorization.slice("Bearer scoped:".length) };
      }
      return { ok: false };
    },
  });

  try {
    const tok = "human-r1-token-12345";
    const OPAQUE_VAULT_SECRET = "VaultCustomOpaquePassphrase_W1R1_998811";
    const secCreate = await apiJson(daemon.url, tok, "POST", "/api/secrets", {
      name: "W1_OPAQUE_ERP",
      kind: "generic",
      value: OPAQUE_VAULT_SECRET,
      spaceId: null,
    });
    assert.equal(secCreate.status, 201);
    const secretId = String((secCreate.json.secret as { id: string }).id);

    // RT-W1-B2 + QA-W1-B1: Vault secret inside unrecognized JSON key in tools.json & PUT /s2-policy MUST NEVER echo
    const promptsDir = path.join(dataDir, "prompts");
    fs.mkdirSync(promptsDir, { recursive: true });
    fs.writeFileSync(
      path.join(promptsDir, "tools.json"),
      JSON.stringify({ doc_catalog: { snippet: "ok", guidelines: [], [OPAQUE_VAULT_SECRET]: "x" } }),
      "utf8",
    );
    const badVaultReload = await apiJson(daemon.url, tok, "POST", "/api/settings/s2-assets/reload");
    assert.equal(badVaultReload.status, 422);
    assert.equal(JSON.stringify(badVaultReload.json).includes(OPAQUE_VAULT_SECRET), false);
    const badVaultPut = await apiJson(daemon.url, tok, "PUT", "/api/settings/s2-policy", {
      schemaVersion: 1,
      [OPAQUE_VAULT_SECRET]: 1,
    });
    assert.equal(badVaultPut.status, 400);
    assert.equal(JSON.stringify(badVaultPut.json).includes(OPAQUE_VAULT_SECRET), false);
    // Revoke secret and verify GET /api/settings/s2-assets lastReloadError has ZERO plaintext
    await apiJson(daemon.url, tok, "DELETE", `/api/secrets/${secretId}`);
    const afterRevoke = await apiJson(daemon.url, tok, "GET", "/api/settings/s2-assets");
    assert.equal(JSON.stringify(afterRevoke.json).includes(OPAQUE_VAULT_SECRET), false);
    fs.unlinkSync(path.join(promptsDir, "tools.json"));

    // QA-W1-B2: Volatile timestamp in templates/cleanroom-review.md MUST fail 422 and roll back
    const templatesDir = path.join(promptsDir, "templates");
    fs.mkdirSync(templatesDir, { recursive: true });
    fs.writeFileSync(path.join(templatesDir, "cleanroom-review.md"), "Clean-room. Current time: 14:35 UTC.\n", "utf8");
    const badCleanroomReload = await apiJson(daemon.url, tok, "POST", "/api/settings/s2-assets/reload");
    assert.equal(badCleanroomReload.status, 422);
    assert.match(String(badCleanroomReload.json.error), /StaticPrefixCacheViolation/);
    fs.unlinkSync(path.join(templatesDir, "cleanroom-review.md"));

    // RT-W1-B1 (FIFO): mkfifo at prompts/system-preamble.md & mounted SILAN.md MUST NOT deadlock event loop!
    const preambleFifo = path.join(promptsDir, "system-preamble.md");
    execFileSync("mkfifo", [preambleFifo]);
    const fifoReload = await apiJson(daemon.url, tok, "POST", "/api/settings/s2-assets/reload");
    assert.equal(fifoReload.status, 422);
    assert.match(String(fifoReload.json.error), /AssetNotRegularFile/);
    fs.unlinkSync(preambleFifo);

    // RT-W1-B1 (intermediate dir symlink): symlinking <dataDir>/prompts to outsideDir MUST reject AssetSymlinkDenied
    fs.rmSync(promptsDir, { recursive: true, force: true });
    fs.writeFileSync(path.join(outsideDir, "system-preamble.md"), "Escaped preamble.\n", "utf8");
    fs.symlinkSync(outsideDir, promptsDir);
    const dirSymlinkReload = await apiJson(daemon.url, tok, "POST", "/api/settings/s2-assets/reload");
    assert.equal(dirSymlinkReload.status, 422);
    assert.match(String(dirSymlinkReload.json.error), /AssetSymlinkDenied/);
    fs.unlinkSync(promptsDir);
    const cleanAfterFifo = await apiJson(daemon.url, tok, "POST", "/api/settings/s2-assets/reload");
    assert.equal(cleanAfterFifo.status, 200);

    // RT-W1-B1 (FIFO SILAN.md) + RT-W1-B3 (secret in space.name scrubbed) + RT-W1-B6 (write-time validation & auth)
    execFileSync("mkfifo", [path.join(mountDir, "SILAN.md")]);
    const NAME_SECRET = "sk-proj-SpaceNameLeakTest998877665544332211";
    const spRes = await apiJson(daemon.url, tok, "POST", "/api/spaces", {
      name: `Shop ${NAME_SECRET}`,
      mountedFolders: [mountDir],
    });
    assert.equal(spRes.status, 201);
    const sp = spRes.json.space as { id: string };

    // RT-W1-B6: Partial cross-field harnessPolicyOverride rejected 400 at write time!
    const badSpacePatch = await apiJson(daemon.url, tok, "PATCH", `/api/spaces/${sp.id}`, {
      capabilities: { harnessPolicyOverride: { folding: { softInlineTokenCeiling: 1000 } } },
    });
    assert.equal(badSpacePatch.status, 400);

    // RT-W1-B6: Space-scoped token blocked 403 on capabilities.customInstructions / instructionFiles / harnessPolicyOverride
    const scopedTok = `scoped:${sp.id}`;
    const scopedPatch = await apiJson(daemon.url, scopedTok, "PATCH", `/api/spaces/${sp.id}`, {
      capabilities: { customInstructions: "Injected by scoped principal" },
    });
    assert.equal(scopedPatch.status, 403);
    assert.match(String(scopedPatch.json.error), /SovereignGateDenied/);

    // RT-W1-B5 + QA-W1-B3: Tight lightweightToolBudgetTokens (450) MUST still keep activate_tools mounted 1:1!
    const putTight = await apiJson(daemon.url, tok, "PUT", "/api/settings/s2-policy", {
      schemaVersion: 1,
      routing: { lightweightToolBudgetTokens: 450 },
    });
    assert.equal(putTight.status, 200);

    faux.setResponses([
      (ctx) => {
        seenContexts.push(ctx);
        return fauxAssistantMessage([fauxText("Tight budget ok.")]);
      },
    ]);
    const tightTurn = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: "你好",
      explicitWeight: "lightweight",
    });
    assert.equal(tightTurn.status, 200);
    assert.equal(seenContexts.length, 1);
    const tightTools = getCurrentTools(seenContexts[0]!.messages).map((t) => t.name);
    assert.equal(tightTools.includes("activate_tools"), true, "activate_tools MUST stay mounted under budget=450");
    const sysPromptText = getCurrentSystemPrompt(seenContexts[0]!.messages);
    assert.equal(sysPromptText.includes(NAME_SECRET), false, "Secret in space.name MUST NOT leak into system sections");

    // RT-W1-B4: Mid-stream checkBasis() failure (authority epoch bump) MUST close SSE stream cleanly (never hang!)
    faux.setResponses([
      () => {
        // Bump authority epoch right before tool_start fires so checkBasis() fails inside subscribeExecutorEvents!
        daemon.kernel.bumpAuthorityEpoch(true);
        return fauxAssistantMessage([fauxToolCall("doc_catalog", {}, { id: "c_flip" })], { stopReason: "toolUse" });
      },
      () => fauxAssistantMessage([fauxText("Should not reach")]),
    ]);
    const flipSseRes = await fetch(`${daemon.url}/api/runtime/turn`, {
      method: "POST",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({ spaceId: sp.id, prompt: "检查空间文档", stream: true }),
    });
    assert.equal(flipSseRes.status, 200);
    const flipSseText = await Promise.race([
      flipSseRes.text(),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("SSE stream hung open on checkBasis failure")), 2500)),
    ]);
    const flipFrames = parseSseFrames(flipSseText);
    assert.ok(flipFrames.some((f) => f.event === "error"), "Mid-stream epoch flip MUST emit error frame and close stream");

    // RT-W1-NB3: Split-chunk unregistered secret across TWO consecutive onProgress chunks MUST be scrubbed!
    const splitDeltas: string[] = [];
    const splitAdapter = new S2ExecutorAdapter({
      modelPort: daemon.modelPort,
      kernel: daemon.kernel,
      backendFactory: () =>
        createMockBackend({
          docCatalog: async (_args, ctx) => {
            ctx.onProgress?.({ stream: "stdout", delta: "token=sk-ant-api03-SplitChunk" });
            ctx.onProgress?.({ stream: "stdout", delta: "SecretValue998877665544332211 done" });
            return { files: [], notes: [] };
          },
        }),
    });
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("doc_catalog", {}, { id: "c_split" })], { stopReason: "toolUse" }),
      () => fauxAssistantMessage([fauxText("done")]),
    ]);
    await splitAdapter.executeStep({
      runId: "run_split_check",
      spaceId: sp.id,
      compartmentId: "cmp_split",
      botId: null,
      provider: faux.provider.id,
      modelId: faux.models[0]!.id,
      staticSystemPrefix: DEFAULT_S2_PROMPT_BUNDLE.systemPreamble,
      dynamicContext: "",
      prompt: "check split redaction",
      allowedTools: ["doc_catalog"],
      capCeiling: { allowedRights: ["ReadPlain"], allowFileWrite: false, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: null },
      maxCostUsd: 0,
      onEvent: (ev) => {
        if (ev.type === "tool_update") splitDeltas.push(ev.delta);
      },
      signal: new AbortController().signal,
    });
    const combinedSplit = splitDeltas.join("");
    assert.equal(combinedSplit.includes("SplitChunkSecretValue998877665544332211"), false, "Split-chunk secret MUST NOT leak across tool_update deltas");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("W1-7: Red-Team & Black-Box QA R2 closures (RT2-W1-B1..B3, RT2-W1-NB1..NB2, QA-R2-NB2)", async () => {
  // 1. RT2-W1-NB1: Versioned model tags with decimal:colon (e.g. qwen2.5:14) MUST NOT false-positive clock HH:MM
  assert.doesNotThrow(() => assertStaticPrefixCacheSafe("Active model: ollama/qwen2.5:14"));
  assert.doesNotThrow(() => assertStaticPrefixCacheSafe("Active model: local/llama3.2:11"));
  assert.throws(() => assertStaticPrefixCacheSafe("Current time: 14:35 UTC"), /StaticPrefixCacheViolation/);
  assert.throws(() => assertStaticPrefixCacheSafe("Meeting at 5:14"), /StaticPrefixCacheViolation/);

  // 2. RT2-W1-NB2 & RT3-W1-NB1: Overlong >128-char parallel toolCall.ids stay distinct, <=128 chars, & valid UTF-16
  const sharedPrefix = "call_" + "a".repeat(140);
  const id0 = normalizeToolCallId(`${sharedPrefix}_first`, 0, 0);
  const id1 = normalizeToolCallId(`${sharedPrefix}_second`, 0, 1);
  assert.ok(id0.length <= 128 && id1.length <= 128);
  assert.notEqual(id0, id1);
  const surrogateId = normalizeToolCallId("a".repeat(123) + "🚀" + "b".repeat(20), 0, 0);
  assert.ok(surrogateId.length <= 128);
  assert.equal(/[\uD800-\uDFFF]/.test(surrogateId.replace(/\p{Emoji}/gu, "")), false);
  assert.equal(surrogateId.isWellFormed(), true);

  const dataDir = makeTempDir("silan-w1-r2-closures-");
  const mountDir = makeTempDir("silan-w1-r2-mount-");
  const SPACE_OPAQUE = "SpaceOpaqueErpKey_R2_9988776655";
  const GLOBAL_OPAQUE = "GlobalOpaqueMaster_R2_1122334455";
  const SHORT_PIN = "MySecretPin";
  fs.writeFileSync(
    path.join(mountDir, "SILAN.md"),
    `Guide: keyA=${SPACE_OPAQUE} keyB=${GLOBAL_OPAQUE}\n`,
    "utf8",
  );

  const capturedContexts: Context[] = [];
  const faux = fauxProvider({ api: "openai-responses", provider: "faux-r2c" });
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models: makeFauxModels(faux),
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
    authenticator: (req) => {
      if (req.authorization === "Bearer human-r2-token") {
        return { ok: true, principal: "lev", isHuman: true };
      }
      if (req.authorization?.startsWith("Bearer agent:")) {
        return { ok: true, principal: "worker-1", isHuman: false, spaceId: req.authorization.slice("Bearer agent:".length) };
      }
      if (req.authorization?.startsWith("Bearer scoped:")) {
        return { ok: true, principal: "lev-scoped", isHuman: true, spaceId: req.authorization.slice("Bearer scoped:".length) };
      }
      return { ok: false };
    },
  });

  try {
    const humanTok = "human-r2-token";
    const spRes = await apiJson(daemon.url, humanTok, "POST", "/api/spaces", {
      name: `Ops ${SPACE_OPAQUE}`,
      mountedFolders: [mountDir],
    });
    assert.equal(spRes.status, 201);
    const spId = String((spRes.json.space as { id: string }).id);

    // Store Space-scoped, global, and short opaque Vault secrets
    assert.equal(
      (await apiJson(daemon.url, humanTok, "POST", "/api/secrets", { name: "SP_ERP", kind: "generic", value: SPACE_OPAQUE, spaceId: spId })).status,
      201,
    );
    assert.equal(
      (await apiJson(daemon.url, humanTok, "POST", "/api/secrets", { name: "GL_MASTER", kind: "generic", value: GLOBAL_OPAQUE, spaceId: null })).status,
      201,
    );
    assert.equal(
      (await apiJson(daemon.url, humanTok, "POST", "/api/secrets", { name: "SHORT_PIN", kind: "generic", value: SHORT_PIN, spaceId: null })).status,
      201,
    );

    // 3. RT2-W1-B1: Non-human AND Space-scoped human callers MUST scrub BOTH Space & global opaque secrets
    for (const callerTok of [`agent:${spId}`, `scoped:${spId}`]) {
      capturedContexts.length = 0;
      faux.setResponses([
        (ctx) => {
          capturedContexts.push(ctx);
          return fauxAssistantMessage([fauxText("Clean.")]);
        },
      ]);
      const turnRes = await apiJson(daemon.url, callerTok, "POST", "/api/runtime/turn", {
        spaceId: spId,
        prompt: "你好",
      });
      assert.equal(turnRes.status, 200);
      assert.equal(capturedContexts.length, 1);
      const sysText = getCurrentSystemPrompt(capturedContexts[0]!.messages);
      assert.equal(sysText.includes(SPACE_OPAQUE), false, `Space opaque secret leaked for ${callerTok}`);
      assert.equal(sysText.includes(GLOBAL_OPAQUE), false, `Global opaque secret leaked for ${callerTok}`);
    }

    // 4. QA-R2-NB2: @Bot turn on Space with secret in space.name succeeds 200 with 0 secret bytes
    const coreBotRes = await apiJson(daemon.url, humanTok, "POST", "/api/bots", {
      name: "Core Reader",
      handle: "corereader",
      personaPrompt: "Read-only document assistant",
      toolWhitelist: ["doc_catalog", "doc_read_window", "doc_search", "recall_evidence"],
    });
    assert.equal(coreBotRes.status, 201);
    const botId = String((coreBotRes.json.bot as { id: string }).id);
    capturedContexts.length = 0;
    faux.setResponses([
      (ctx) => {
        capturedContexts.push(ctx);
        return fauxAssistantMessage([fauxText("Bot reply ok.")]);
      },
    ]);
    const botSpaceTurn = await apiJson(daemon.url, humanTok, "POST", "/api/runtime/turn", {
      spaceId: spId,
      targetBotId: botId,
      prompt: "你好",
    });
    assert.equal(botSpaceTurn.status, 200);
    assert.equal(JSON.stringify(capturedContexts[0]!.messages).includes(SPACE_OPAQUE), false);

    // 5. RT2-W1-B2: Malformed JSON with unquoted short Vault secret MUST NOT leak V8 20-char snippet!
    fs.writeFileSync(
      path.join(dataDir, "harness-policy.json"),
      `{"loop":{"maxToolSteps": ${SHORT_PIN}}}`,
      "utf8",
    );
    const badJsonReload = await apiJson(daemon.url, humanTok, "POST", "/api/settings/s2-assets/reload");
    assert.equal(badJsonReload.status, 422);
    assert.match(String(badJsonReload.json.error), /InvalidJsonAsset\(harness-policy\.json\): malformed JSON/);
    assert.equal(JSON.stringify(badJsonReload.json).includes("MySecretPi"), false);
    const assetsAfterBadJson = await apiJson(daemon.url, humanTok, "GET", "/api/settings/s2-assets");
    assert.equal(JSON.stringify(assetsAfterBadJson.json).includes("MySecretPi"), false);
    fs.unlinkSync(path.join(dataDir, "harness-policy.json"));
    assert.equal((await apiJson(daemon.url, humanTok, "POST", "/api/settings/s2-assets/reload")).status, 200);

    // 6. RT2-W1-B3 Repro A: Core-only Bot whitelist at budget=200 & budget=450 keeps exact 3-way 1:1 parity
    for (const budget of [200, 450]) {
      assert.equal(
        (await apiJson(daemon.url, humanTok, "PUT", "/api/settings/s2-policy", {
          schemaVersion: 1,
          routing: { lightweightToolBudgetTokens: budget },
        })).status,
        200,
      );
      capturedContexts.length = 0;
      faux.setResponses([
        (ctx) => {
          capturedContexts.push(ctx);
          return fauxAssistantMessage([fauxText(`Budget ${budget} ok.`)]);
        },
      ]);
      const botTurn = await apiJson(daemon.url, humanTok, "POST", `/api/bots/${botId}/turn`, {
        prompt: "你好",
        explicitWeight: "lightweight",
      });
      assert.equal(botTurn.status, 200);
      const metaMounted = [...(botTurn.json.mountedToolNames as string[])].sort();
      const wireTools = getCurrentTools(capturedContexts[0]!.messages).map((t) => t.name).sort();
      const sysMsg = capturedContexts[0]!.messages[0] as SystemMessage;
      const sectionToolNames = [...(sysMsg.sections?.tools ?? "").matchAll(/^- ([a-z0-9_]+):/gm)].map((m) => m[1]!).sort();
      assert.equal(wireTools.includes("activate_tools"), true, `activate_tools missing at budget=${budget}`);
      assert.deepEqual(wireTools, metaMounted, `wire tools != meta.mountedToolNames at budget=${budget}`);
      assert.deepEqual(sectionToolNames, wireTools, `sections.tools != wire tools at budget=${budget}`);
    }

    // 7. RT2-W1-B3 Repro B: Custom 630-char activate_tools.description under budget=200 keeps activate_tools mounted 1:1
    assert.equal(
      (await apiJson(daemon.url, humanTok, "PUT", "/api/settings/s2-policy", {
        schemaVersion: 1,
        routing: { lightweightToolBudgetTokens: 200 },
      })).status,
      200,
    );
    const promptsDir = path.join(dataDir, "prompts");
    fs.mkdirSync(promptsDir, { recursive: true });
    const longDesc = "Activate deferred workspace capabilities on demand. " + "Detailed tool selection guidance. ".repeat(18);
    assert.ok(longDesc.length >= 600 && longDesc.length <= 1000);
    fs.writeFileSync(
      path.join(promptsDir, "tools.json"),
      JSON.stringify({
        ...DEFAULT_S2_PROMPT_BUNDLE.toolPrompts,
        activate_tools: {
          description: longDesc,
          snippet: DEFAULT_S2_PROMPT_BUNDLE.toolPrompts.activate_tools!.snippet,
          guidelines: DEFAULT_S2_PROMPT_BUNDLE.toolPrompts.activate_tools!.guidelines,
        },
      }),
      "utf8",
    );
    assert.equal((await apiJson(daemon.url, humanTok, "POST", "/api/settings/s2-assets/reload")).status, 200);
    capturedContexts.length = 0;
    faux.setResponses([
      (ctx) => {
        capturedContexts.push(ctx);
        return fauxAssistantMessage([fauxText("Long activate_tools desc ok.")]);
      },
    ]);
    const customDescTurn = await apiJson(daemon.url, humanTok, "POST", "/api/runtime/turn", {
      spaceId: spId,
      prompt: "你好",
      explicitWeight: "lightweight",
    });
    assert.equal(customDescTurn.status, 200);
    const metaB = [...((customDescTurn.json.toolSelection as { mountedToolNames: string[] }).mountedToolNames)].sort();
    const wireB = getCurrentTools(capturedContexts[0]!.messages).map((t) => t.name).sort();
    const sysMsgB = capturedContexts[0]!.messages[0] as SystemMessage;
    const sectionB = [...(sysMsgB.sections?.tools ?? "").matchAll(/^- ([a-z0-9_]+):/gm)].map((m) => m[1]!).sort();
    assert.deepEqual(wireB, ["activate_tools"]);
    assert.deepEqual(metaB, wireB);
    assert.deepEqual(sectionB, wireB);

    // 8. RT3-W1-B1: Explicit empty authorizedTools: [] (attenuated Space Bot, Bot Home, & legacy-only whitelist)
    // MUST stay strictly 0 S2 tools (never coerce [] -> undefined "all tools")!
    const writeOnlyBotRes = await apiJson(daemon.url, humanTok, "POST", "/api/bots", {
      name: "WriteOnlyBot",
      handle: "writeonlybot",
      personaPrompt: "Only patches files",
      toolWhitelist: ["files_patch_batch"],
      capPreset: { allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true },
    });
    assert.equal(writeOnlyBotRes.status, 201);
    const writeOnlyBotId = String((writeOnlyBotRes.json.bot as { id: string }).id);
    // Attach with attenuated allowFileWrite: false -> 0 authorized tools!
    assert.equal(
      (await apiJson(daemon.url, humanTok, "POST", `/api/spaces/${spId}/bots`, {
        botId: writeOnlyBotId,
        capCeiling: { allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: false },
      })).status,
      201,
    );
    capturedContexts.length = 0;
    faux.setResponses([
      (ctx) => {
        capturedContexts.push(ctx);
        return fauxAssistantMessage([fauxText("No tools mounted.")]);
      },
    ]);
    const attenSpaceTurn = await apiJson(daemon.url, humanTok, "POST", "/api/runtime/turn", {
      spaceId: spId,
      targetBotId: writeOnlyBotId,
      prompt: "帮我修改账本文件",
    });
    assert.equal(attenSpaceTurn.status, 200);
    assert.deepEqual((attenSpaceTurn.json.toolSelection as { mountedToolNames: string[] }).mountedToolNames, []);
    assert.deepEqual(getCurrentTools(capturedContexts[0]!.messages), []);
    const attenSysMsg = capturedContexts[0]!.messages[0] as SystemMessage;
    assert.deepEqual([...(attenSysMsg.sections?.tools ?? "").matchAll(/^- ([a-z0-9_]+):/gm)], []);

    // Repro 2: Direct 1v1 Bot Home with space-only toolWhitelist (["files_patch_batch"]) -> strictly 0 tools!
    capturedContexts.length = 0;
    faux.setResponses([
      (ctx) => {
        capturedContexts.push(ctx);
        return fauxAssistantMessage([fauxText("Bot home 0 tools.")]);
      },
    ]);
    const botHomeZero = await apiJson(daemon.url, humanTok, "POST", `/api/bots/${writeOnlyBotId}/turn`, {
      prompt: "你好",
    });
    assert.equal(botHomeZero.status, 200);
    assert.deepEqual(botHomeZero.json.mountedToolNames, []);
    assert.deepEqual(getCurrentTools(capturedContexts[0]!.messages), []);

    // Repro 3: Legacy-only toolWhitelist (["read_mounted_file"]) on S2 lightweight turn -> 0 S2 tools advertised!
    const legacyWlBotRes = await apiJson(daemon.url, humanTok, "POST", "/api/bots", {
      name: "LegacyWlBot",
      handle: "legacywlbot",
      personaPrompt: "Legacy whitelist bot",
      toolWhitelist: ["read_mounted_file"],
    });
    assert.equal(legacyWlBotRes.status, 201);
    const legacyWlBotId = String((legacyWlBotRes.json.bot as { id: string }).id);
    capturedContexts.length = 0;
    faux.setResponses([
      (ctx) => {
        capturedContexts.push(ctx);
        return fauxAssistantMessage([fauxText("Legacy wl ok.")]);
      },
    ]);
    const legacyWlTurn = await apiJson(daemon.url, humanTok, "POST", "/api/runtime/turn", {
      spaceId: spId,
      targetBotId: legacyWlBotId,
      prompt: "你好",
      explicitWeight: "lightweight",
    });
    assert.equal(legacyWlTurn.status, 200);
    const legSysMsg = capturedContexts[0]!.messages[0] as SystemMessage;
    assert.deepEqual([...(legSysMsg.sections?.tools ?? "").matchAll(/^- ([a-z0-9_]+):/gm)], []);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});
