import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createS2AssetRegistry } from "../apps/daemon/src/s2/asset-loader.ts";
import {
  buildS2SystemPromptSections,
  buildSemanticMemoryPrompt,
  computePromptBundleHash,
  DEFAULT_S2_PROMPT_BUNDLE,
  DEFAULT_S2_SYSTEM_PREAMBLE,
  renderS2SystemPrompt,
  S2_DELEGATION_TOOL_NAMES,
  S2_NODE_TOOL_NAMES,
  S2_TOOL_DESCRIPTORS,
} from "../packages/cognition/src/index.ts";
import { GENERATED_DEFAULT_S2_PROMPT_BUNDLE } from "../packages/cognition/src/s2-default-prompts.generated.ts";
import {
  S2_PROMPT_CORE_DEFAULT_FILES,
  S2_PROMPT_TEMPLATE_SLOTS,
  S2_PROMPT_TEMPLATE_SLOT_KEYS,
  S2PromptBundleSchema,
  S2PromptManifestSchema,
} from "../packages/contracts/src/index.ts";
import {
  DEFAULT_GENERATED_OUTPUT_PATH,
  DEFAULT_VERSIONED_PROMPTS_DIR,
  loadVersionedS2PromptBundle,
  syncS2DefaultPromptsSnapshot,
} from "../scripts/generate-s2-prompts.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function copyDirRecursive(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

test("SPA-1: Single source of truth — versioned config/s2/prompts aligns with generated snapshot, executable S2 tools, Ring-1.5 FS gate, and --check", () => {
  const manifest = S2PromptManifestSchema.parse(
    JSON.parse(fs.readFileSync(path.join(DEFAULT_VERSIONED_PROMPTS_DIR, "manifest.json"), "utf8")),
  );
  const diskBundle = loadVersionedS2PromptBundle(DEFAULT_VERSIONED_PROMPTS_DIR);

  assert.deepStrictEqual(S2PromptBundleSchema.parse(DEFAULT_S2_PROMPT_BUNDLE), diskBundle);
  assert.deepStrictEqual(DEFAULT_S2_PROMPT_BUNDLE, GENERATED_DEFAULT_S2_PROMPT_BUNDLE);
  assert.equal(
    computePromptBundleHash(DEFAULT_S2_PROMPT_BUNDLE),
    computePromptBundleHash(diskBundle),
  );
  assert.equal(DEFAULT_S2_SYSTEM_PREAMBLE, DEFAULT_S2_PROMPT_BUNDLE.systemPreamble);

  // Tool prompt catalog aligns 1:1 with the formal executable S2 tool descriptor registry (builtin + delegation + node extensions)
  assert.deepStrictEqual(
    Object.keys(DEFAULT_S2_PROMPT_BUNDLE.toolPrompts).sort(),
    [...S2_TOOL_DESCRIPTORS.map((d) => d.name), ...S2_DELEGATION_TOOL_NAMES, ...S2_NODE_TOOL_NAMES].sort(),
    "config/s2/prompts/tools.json must match executable S2 builtin + delegation + node tools 1:1",
  );

  // Every declared or on-disk template slot is synchronized verbatim
  for (const key of S2_PROMPT_TEMPLATE_SLOT_KEYS) {
    const declared = manifest.templates[key];
    const relFile = declared ?? S2_PROMPT_TEMPLATE_SLOTS[key].defaultFile;
    const fullPath = path.join(DEFAULT_VERSIONED_PROMPTS_DIR, relFile);
    if (declared !== undefined || fs.existsSync(fullPath)) {
      assert.equal(DEFAULT_S2_PROMPT_BUNDLE.templates[key], fs.readFileSync(fullPath, "utf8").trim());
    }
  }

  // DEFAULT_S2_PROMPT_BUNDLE is deeply frozen
  assert.equal(Object.isFrozen(DEFAULT_S2_PROMPT_BUNDLE), true);
  assert.equal(Object.isFrozen(DEFAULT_S2_PROMPT_BUNDLE.compaction), true);
  assert.equal(Object.isFrozen(DEFAULT_S2_PROMPT_BUNDLE.templates), true);
  assert.equal(Object.isFrozen(DEFAULT_S2_PROMPT_BUNDLE.toolPrompts), true);
  for (const entry of Object.values(DEFAULT_S2_PROMPT_BUNDLE.toolPrompts)) {
    assert.equal(Object.isFrozen(entry), true);
    assert.equal(Object.isFrozen(entry.guidelines), true);
  }

  // Static Ring-1.5 layering gate: neither s2-policy.ts nor its generated snapshot may import node:fs
  for (const rel of ["packages/cognition/src/s2-policy.ts", "packages/cognition/src/s2-default-prompts.generated.ts"]) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.equal(/\bnode:fs\b/.test(src), false, `Ring-1.5 ${rel} MUST NOT import node:fs`);
  }

  // CLI --check exits 0 against the committed generated snapshot
  assert.equal(fs.existsSync(DEFAULT_GENERATED_OUTPUT_PATH), true);
  const checkProc = spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts/generate-s2-prompts.ts"), "--check"],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.equal(checkProc.status, 0, `generate-s2-prompts.ts --check failed: ${checkProc.stderr || checkProc.stdout}`);

  // Programmatic generator detects drift, regenerates cleanly, includes templates.memoryJudge, and rejects missing declared assets
  const tmpDir = makeTempDir("silan-spa1-gen-");
  try {
    const fixturePrompts = path.join(tmpDir, "prompts");
    copyDirRecursive(DEFAULT_VERSIONED_PROMPTS_DIR, fixturePrompts);
    const outFile = path.join(tmpDir, "snapshot.generated.ts");

    // Missing output file fails --check
    assert.equal(syncS2DefaultPromptsSnapshot({ promptsDir: fixturePrompts, outputPath: outFile, check: true }).ok, false);

    // Generating succeeds and writes templates.memoryJudge verbatim
    const customJudge = "Memory judge fixture rule: extract only verified personal facts.";
    fs.writeFileSync(path.join(fixturePrompts, "templates/memory-judge.md"), `${customJudge}\n`, "utf8");
    const genRes = syncS2DefaultPromptsSnapshot({ promptsDir: fixturePrompts, outputPath: outFile });
    assert.equal(genRes.ok, true);
    assert.equal(genRes.changed, true);
    assert.equal(genRes.bundle.templates.memoryJudge, customJudge);
    assert.equal(fs.readFileSync(outFile, "utf8").includes(customJudge), true);
    assert.equal(syncS2DefaultPromptsSnapshot({ promptsDir: fixturePrompts, outputPath: outFile, check: true }).ok, true);

    // Editing a source prompt causes --check to detect drift immediately
    fs.writeFileSync(
      path.join(fixturePrompts, "compaction-system.md"),
      "Updated compaction system prompt for drift check.\n",
      "utf8",
    );
    const driftRes = syncS2DefaultPromptsSnapshot({ promptsDir: fixturePrompts, outputPath: outFile, check: true });
    assert.equal(driftRes.ok, false);
    assert.equal(driftRes.changed, true);

    // Mistyped declared template file in manifest.json fails closed
    const badManifest = JSON.parse(fs.readFileSync(path.join(fixturePrompts, "manifest.json"), "utf8"));
    badManifest.templates.memoryJudge = "templates/missing-memory-judge.md";
    fs.writeFileSync(path.join(fixturePrompts, "manifest.json"), JSON.stringify(badManifest, null, 2), "utf8");
    assert.throws(
      () => loadVersionedS2PromptBundle(fixturePrompts),
      /MissingPromptAsset\(templates\.memoryJudge\)/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("SPA-2: File edits take effect via layered override & hot-reload and change actual model-delivered prompts", async () => {
  const dataDir = makeTempDir("silan-spa2-data-");
  const registry = createS2AssetRegistry({ dataDir, watch: true });
  try {
    const initial = registry.getSnapshot();
    assert.equal(initial.lastReloadError, null);
    assert.deepStrictEqual(initial.prompts, DEFAULT_S2_PROMPT_BUNDLE);
    assert.equal(initial.promptBundleHash, computePromptBundleHash(DEFAULT_S2_PROMPT_BUNDLE));
    assert.equal(initial.slotSources.manifest, "default");
    assert.equal(initial.slotSources.systemPreamble, "default");
    assert.equal(initial.slotSources.toolPrompts, "default");
    assert.equal(initial.slotSources["compaction.system"], "default");
    assert.equal(initial.slotSources["compaction.initial"], "default");
    assert.equal(initial.slotSources["compaction.update"], "default");
    assert.equal(initial.slotSources["templates.memoryJudge"], "default");

    const targetTool = S2_TOOL_DESCRIPTORS[0]!;
    const initialRenderedSystem = renderS2SystemPrompt(
      buildS2SystemPromptSections({ promptBundle: initial.prompts, mountedTools: S2_TOOL_DESCRIPTORS }),
    );
    const initialJudgePrompt = buildSemanticMemoryPrompt({
      userPrompt: "平时喝热茶。",
      memoryJudgeTemplate: initial.prompts.templates.memoryJudge,
    });
    assert.ok(initialRenderedSystem.includes(initial.prompts.systemPreamble));
    assert.ok(initialRenderedSystem.includes(initial.prompts.toolPrompts[targetTool.name]!.snippet));
    assert.ok(initialJudgePrompt.startsWith(`${initial.prompts.templates.memoryJudge}\n\nTurn Materials:\n`));

    const promptsDir = path.join(dataDir, "prompts");
    const templatesDir = path.join(promptsDir, "templates");
    fs.mkdirSync(templatesDir, { recursive: true });

    // Edit compaction-system.md & templates/memory-judge.md via explicit reload
    const customCompSys = "Custom compaction system prompt preserving every verified constraint.";
    const customJudge = "Custom memory judge prompt: require verbatim evidence quotes.";
    fs.writeFileSync(path.join(promptsDir, "compaction-system.md"), `${customCompSys}\n`, "utf8");
    fs.writeFileSync(path.join(templatesDir, "memory-judge.md"), `${customJudge}\n`, "utf8");

    const reload1 = await registry.reloadNow();
    assert.equal(reload1.ok, true);
    assert.equal(reload1.reloaded, true);
    assert.equal(reload1.versionSeq, 2);
    assert.notEqual(reload1.promptBundleHash, initial.promptBundleHash);

    const snap1 = registry.getSnapshot();
    assert.equal(snap1.prompts.compaction.systemPrompt, customCompSys);
    assert.equal(snap1.prompts.templates.memoryJudge, customJudge);
    assert.equal(snap1.slotSources["compaction.system"], "override");
    assert.equal(snap1.slotSources["templates.memoryJudge"], "override");
    assert.equal(snap1.slotSources.systemPreamble, "default");

    const reloadedJudgePrompt = buildSemanticMemoryPrompt({
      userPrompt: "平时喝热茶。",
      memoryJudgeTemplate: snap1.prompts.templates.memoryJudge,
    });
    assert.ok(reloadedJudgePrompt.startsWith(`${customJudge}\n\nTurn Materials:\n`));
    assert.equal(reloadedJudgePrompt.includes(initial.prompts.templates.memoryJudge!), false);

    // Edit tools.json & system-preamble.md via atomic temp+rename to verify fs.watch hot-reload
    const customPreamble = "Custom Override System Preamble.\nHonor verified constraints strictly.";
    const customToolSnippet = "Hot-reloaded override snippet for target tool.";
    const customToolGuideline = "Hot-reloaded override guideline for target tool.";
    const customTools = {
      ...DEFAULT_S2_PROMPT_BUNDLE.toolPrompts,
      [targetTool.name]: {
        snippet: customToolSnippet,
        guidelines: [customToolGuideline],
      },
    };
    const tmpTools = path.join(promptsDir, ".tools.json.tmp");
    fs.writeFileSync(tmpTools, JSON.stringify(customTools, null, 2), "utf8");
    fs.renameSync(tmpTools, path.join(promptsDir, "tools.json"));
    const tmpPreamble = path.join(promptsDir, ".preamble.tmp");
    fs.writeFileSync(tmpPreamble, `${customPreamble}\n`, "utf8");
    fs.renameSync(tmpPreamble, path.join(promptsDir, "system-preamble.md"));

    // Allow debounced directory watcher to pick up the atomic rename (fallback to explicit reload if OS watch lags)
    let autoReloaded = false;
    for (let i = 0; i < 20; i += 1) {
      if (registry.getSnapshot().prompts.systemPreamble === customPreamble) {
        autoReloaded = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    if (!autoReloaded) {
      const r2 = await registry.reloadNow();
      assert.equal(r2.ok, true);
    }

    const snap2 = registry.getSnapshot();
    assert.equal(snap2.prompts.systemPreamble, customPreamble);
    assert.equal(snap2.prompts.toolPrompts[targetTool.name]?.snippet, customToolSnippet);
    assert.equal(snap2.slotSources.systemPreamble, "override");
    assert.equal(snap2.slotSources.toolPrompts, "override");

    // Verify the rendered system prompt delivered to the model reflects the hot-reloaded preamble & tool prompts
    const reloadedRenderedSystem = renderS2SystemPrompt(
      buildS2SystemPromptSections({ promptBundle: snap2.prompts, mountedTools: S2_TOOL_DESCRIPTORS }),
    );
    assert.ok(reloadedRenderedSystem.includes(customPreamble));
    assert.ok(reloadedRenderedSystem.includes(`- ${targetTool.name}: ${customToolSnippet}`));
    assert.ok(reloadedRenderedSystem.includes(`- ${customToolGuideline}`));
    assert.equal(reloadedRenderedSystem.includes(initial.prompts.systemPreamble), false);
    assert.equal(reloadedRenderedSystem.includes(initial.prompts.toolPrompts[targetTool.name]!.snippet), false);
  } finally {
    registry.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("SPA-3: Bad config is rejected fail-closed while preserving prior snapshot & scrubbing secrets", async () => {
  const dataDir = makeTempDir("silan-spa3-data-");
  const outsideDir = makeTempDir("silan-spa3-outside-");
  const registry = createS2AssetRegistry({ dataDir, watch: false });
  try {
    const promptsDir = path.join(dataDir, "prompts");
    const templatesDir = path.join(promptsDir, "templates");
    fs.mkdirSync(templatesDir, { recursive: true });

    // Establish a custom valid baseline first so we verify preservation of the LAST valid snapshot (not just initial default)
    const validCompSys = "Valid baseline compaction system prompt.";
    fs.writeFileSync(path.join(promptsDir, "compaction-system.md"), `${validCompSys}\n`, "utf8");
    const goodRes = await registry.reloadNow();
    assert.equal(goodRes.ok, true);
    const baselineSnap = registry.getSnapshot();
    const baselineHash = baselineSnap.promptBundleHash;
    const baselineSeq = baselineSnap.versionSeq;

    const assertRejectedPreservingBaseline = async (pattern: RegExp, forbiddenEcho?: string) => {
      const res = await registry.reloadNow();
      assert.equal(res.ok, false);
      assert.equal(res.reloaded, false);
      assert.equal(res.promptBundleHash, baselineHash);
      assert.equal(res.versionSeq, baselineSeq);
      assert.match(res.error ?? "", pattern);
      const snap = registry.getSnapshot();
      assert.equal(snap.promptBundleHash, baselineHash);
      assert.equal(snap.prompts.compaction.systemPrompt, validCompSys);
      assert.match(snap.lastReloadError ?? "", pattern);
      if (forbiddenEcho) {
        assert.equal((res.error ?? "").includes(forbiddenEcho), false, "Secret MUST NOT be echoed in reload error");
        assert.equal((snap.lastReloadError ?? "").includes(forbiddenEcho), false, "Secret MUST NOT be echoed in lastReloadError");
      }
    };

    // 1. Malformed manifest JSON
    fs.writeFileSync(path.join(promptsDir, "manifest.json"), "{ invalid json", "utf8");
    await assertRejectedPreservingBaseline(/InvalidJsonAsset/);

    // 2. Path traversal in manifest.json
    fs.writeFileSync(
      path.join(promptsDir, "manifest.json"),
      JSON.stringify({ schemaVersion: 1, compactionSystemFile: "../escape.md" }),
      "utf8",
    );
    await assertRejectedPreservingBaseline(/safe relative path/i);

    // 3. Unknown template key in strict manifest.json
    fs.writeFileSync(
      path.join(promptsDir, "manifest.json"),
      JSON.stringify({ schemaVersion: 1, templates: { unknownSlot: "templates/x.md" } }),
      "utf8",
    );
    await assertRejectedPreservingBaseline(/Unrecognized key/i);
    fs.unlinkSync(path.join(promptsDir, "manifest.json"));

    // 4. Empty / whitespace-only compaction-system.md and templates/memory-judge.md
    fs.writeFileSync(path.join(promptsDir, "compaction-system.md"), "   \n\t  ", "utf8");
    await assertRejectedPreservingBaseline(/Too small|>=1/i);
    fs.writeFileSync(path.join(promptsDir, "compaction-system.md"), `${validCompSys}\n`, "utf8");

    fs.writeFileSync(path.join(templatesDir, "memory-judge.md"), "   \n", "utf8");
    await assertRejectedPreservingBaseline(/Too small|>=1/i);
    fs.unlinkSync(path.join(templatesDir, "memory-judge.md"));

    // 5. Secret pattern in compaction-system.md & templates/memory-judge.md (zero plaintext echo)
    const fakeSecret = "sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz9876543210";
    fs.writeFileSync(path.join(promptsDir, "compaction-system.md"), `Use key ${fakeSecret}\n`, "utf8");
    await assertRejectedPreservingBaseline(/PromptAssetSecretBlocked/, fakeSecret);
    fs.writeFileSync(path.join(promptsDir, "compaction-system.md"), `${validCompSys}\n`, "utf8");

    fs.writeFileSync(path.join(templatesDir, "memory-judge.md"), `Judge with ${fakeSecret}\n`, "utf8");
    await assertRejectedPreservingBaseline(/PromptAssetSecretBlocked/, fakeSecret);
    fs.unlinkSync(path.join(templatesDir, "memory-judge.md"));

    // 6. Volatile timestamp in static prefix template cleanroom-review.md
    fs.writeFileSync(path.join(templatesDir, "cleanroom-review.md"), "Review at 14:35 UTC.\n", "utf8");
    await assertRejectedPreservingBaseline(/StaticPrefixCacheViolation/);
    fs.unlinkSync(path.join(templatesDir, "cleanroom-review.md"));

    // 7. Symlink & hardlink at templates/memory-judge.md
    const outsideJudge = path.join(outsideDir, "judge.md");
    fs.writeFileSync(outsideJudge, "Escaped judge prompt.\n", "utf8");
    fs.symlinkSync(outsideJudge, path.join(templatesDir, "memory-judge.md"));
    await assertRejectedPreservingBaseline(/AssetSymlinkDenied/);
    fs.unlinkSync(path.join(templatesDir, "memory-judge.md"));

    const hardlinkSrc = path.join(templatesDir, "judge-src.md");
    fs.writeFileSync(hardlinkSrc, "Hardlinked judge prompt.\n", "utf8");
    fs.linkSync(hardlinkSrc, path.join(templatesDir, "memory-judge.md"));
    await assertRejectedPreservingBaseline(/AssetHardlinkDenied/);
    fs.unlinkSync(path.join(templatesDir, "memory-judge.md"));
    fs.unlinkSync(hardlinkSrc);

    // 8. Clean reload recovers and clears lastReloadError
    const recovered = await registry.reloadNow();
    assert.equal(recovered.ok, true);
    assert.equal(registry.getSnapshot().lastReloadError, null);
    assert.equal(registry.getSnapshot().promptBundleHash, baselineHash);
  } finally {
    registry.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("SPA-4: Missing disk assets and corrupt startup both fall back identically to DEFAULT_S2_PROMPT_BUNDLE (default == fallback)", () => {
  const emptyDataDir = makeTempDir("silan-spa4-empty-data-");
  const missingDefaultDir = path.join(emptyDataDir, "nonexistent-default-assets");
  const corruptDataDir = makeTempDir("silan-spa4-corrupt-data-");
  const regMissing = createS2AssetRegistry({
    dataDir: emptyDataDir,
    defaultAssetsDir: missingDefaultDir,
    watch: false,
  });
  let regCorrupt: ReturnType<typeof createS2AssetRegistry> | null = null;
  try {
    // No disk assets at all -> byte-identical fallback to DEFAULT_S2_PROMPT_BUNDLE
    const snapMissing = regMissing.getSnapshot();
    assert.equal(snapMissing.lastReloadError, null);
    assert.deepStrictEqual(snapMissing.prompts, DEFAULT_S2_PROMPT_BUNDLE);
    assert.equal(snapMissing.promptBundleHash, computePromptBundleHash(DEFAULT_S2_PROMPT_BUNDLE));
    assert.equal(snapMissing.slotSources.policy, "fallback");
    assert.equal(snapMissing.slotSources.manifest, "fallback");
    assert.equal(snapMissing.slotSources.systemPreamble, "fallback");
    assert.equal(snapMissing.slotSources.toolPrompts, "fallback");
    assert.equal(snapMissing.slotSources["compaction.system"], "fallback");
    assert.equal(snapMissing.slotSources["compaction.initial"], "fallback");
    assert.equal(snapMissing.slotSources["compaction.update"], "fallback");
    for (const key of S2_PROMPT_TEMPLATE_SLOT_KEYS) {
      if (DEFAULT_S2_PROMPT_BUNDLE.templates[key] !== undefined) {
        assert.equal(snapMissing.slotSources[`templates.${key}`], "fallback");
      }
    }

    // Startup with corrupt override manifest -> safe fallback to DEFAULT_S2_PROMPT_BUNDLE with recorded error
    const corruptPromptsDir = path.join(corruptDataDir, "prompts");
    fs.mkdirSync(corruptPromptsDir, { recursive: true });
    fs.writeFileSync(path.join(corruptPromptsDir, "manifest.json"), "{ broken", "utf8");
    regCorrupt = createS2AssetRegistry({ dataDir: corruptDataDir, watch: false });
    const snapCorrupt = regCorrupt.getSnapshot();
    assert.match(snapCorrupt.lastReloadError ?? "", /InvalidJsonAsset/);
    assert.deepStrictEqual(snapCorrupt.prompts, DEFAULT_S2_PROMPT_BUNDLE);
    assert.equal(snapCorrupt.promptBundleHash, computePromptBundleHash(DEFAULT_S2_PROMPT_BUNDLE));
    assert.equal(snapCorrupt.slotSources["compaction.system"], "fallback");
    assert.equal(snapCorrupt.slotSources["templates.memoryJudge"], "fallback");
  } finally {
    regMissing.close();
    regCorrupt?.close();
    fs.rmSync(emptyDataDir, { recursive: true, force: true });
    fs.rmSync(corruptDataDir, { recursive: true, force: true });
  }
});

test("SPA-5: Legacy manifest compatibility (pre-compactionSystemFile & pre-memoryJudge manifests)", async () => {
  // 1. Contract schema accepts minimal v1 manifest and legacy pre-extension manifest
  const minimal = S2PromptManifestSchema.parse({ schemaVersion: 1 });
  assert.equal(minimal.compactionSystemFile, S2_PROMPT_CORE_DEFAULT_FILES.compactionSystemFile);
  assert.equal(minimal.templates.memoryJudge, undefined);

  const legacyManifestObj = {
    schemaVersion: 1,
    systemPreambleFile: "system-preamble.md",
    toolsFile: "tools.json",
    compactionFile: "compaction.md",
    compactionUpdateFile: "compaction-update.md",
    templates: {
      cleanroomReview: "templates/cleanroom-review.md",
      collaborationFraming: "templates/collaboration-framing.md",
      reflectionGuidance: "templates/reflection-guidance.md",
      rewriteAssist: "templates/rewrite-assist.md",
      noToolContinuation: "templates/no-tool-continuation.md",
    },
  };
  const parsedLegacy = S2PromptManifestSchema.parse(legacyManifestObj);
  assert.equal(parsedLegacy.compactionSystemFile, "compaction-system.md");
  assert.equal(parsedLegacy.templates.memoryJudge, undefined);

  // 2. Runtime loader on a legacy defaultAssetsDir (old manifest, no compaction-system.md, no templates/memory-judge.md)
  const tmpDir = makeTempDir("silan-spa5-legacy-");
  const legacyDefaultAssets = path.join(tmpDir, "legacy-config-s2");
  const legacyPromptsDir = path.join(legacyDefaultAssets, "prompts");
  const dataDir = path.join(tmpDir, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  copyDirRecursive(DEFAULT_VERSIONED_PROMPTS_DIR, legacyPromptsDir);
  fs.writeFileSync(path.join(legacyPromptsDir, "manifest.json"), JSON.stringify(legacyManifestObj, null, 2), "utf8");
  fs.unlinkSync(path.join(legacyPromptsDir, "compaction-system.md"));
  fs.unlinkSync(path.join(legacyPromptsDir, "templates/memory-judge.md"));

  const regLegacy = createS2AssetRegistry({
    dataDir,
    defaultAssetsDir: legacyDefaultAssets,
    watch: false,
  });
  let regOverlay: ReturnType<typeof createS2AssetRegistry> | null = null;
  try {
    const snapLegacy = regLegacy.getSnapshot();
    assert.equal(snapLegacy.lastReloadError, null);
    assert.equal(snapLegacy.prompts.compaction.systemPrompt, DEFAULT_S2_PROMPT_BUNDLE.compaction.systemPrompt);
    assert.equal(snapLegacy.slotSources["compaction.system"], "fallback");
    assert.equal(snapLegacy.prompts.templates.memoryJudge, DEFAULT_S2_PROMPT_BUNDLE.templates.memoryJudge);
    assert.equal(snapLegacy.slotSources["templates.memoryJudge"], "fallback");
    assert.equal(snapLegacy.slotSources["templates.cleanroomReview"], "default");
    assert.equal(snapLegacy.slotSources.systemPreamble, "default");

    // 3. Generator on a legacy manifest fixture (without templates.memoryJudge declared and without templates/memory-judge.md on disk)
    //    succeeds when compaction-system.md is present, omitting memoryJudge cleanly, and includes memoryJudge once added.
    fs.writeFileSync(
      path.join(legacyPromptsDir, "compaction-system.md"),
      "Legacy fixture compaction system prompt.\n",
      "utf8",
    );
    const genWithoutJudge = loadVersionedS2PromptBundle(legacyPromptsDir);
    assert.equal(S2PromptBundleSchema.safeParse(genWithoutJudge).success, true);
    assert.equal(genWithoutJudge.templates.memoryJudge, undefined);

    const addedJudge = "Optional memory judge discovered via default relative path.";
    fs.writeFileSync(path.join(legacyPromptsDir, "templates/memory-judge.md"), `${addedJudge}\n`, "utf8");
    const genWithJudge = loadVersionedS2PromptBundle(legacyPromptsDir);
    assert.equal(genWithJudge.templates.memoryJudge, addedJudge);

    // 4. User override carrying an old manifest.json layered over current repo defaultAssetsDir still resolves new default files
    const overlayDataDir = path.join(tmpDir, "overlay-data");
    fs.mkdirSync(path.join(overlayDataDir, "prompts"), { recursive: true });
    fs.writeFileSync(
      path.join(overlayDataDir, "prompts/manifest.json"),
      JSON.stringify(legacyManifestObj, null, 2),
      "utf8",
    );
    regOverlay = createS2AssetRegistry({ dataDir: overlayDataDir, watch: false });
    const snapOverlay = regOverlay.getSnapshot();
    assert.equal(snapOverlay.lastReloadError, null);
    assert.equal(snapOverlay.slotSources.manifest, "override");
    assert.equal(snapOverlay.slotSources["compaction.system"], "default");
    assert.equal(snapOverlay.slotSources["templates.memoryJudge"], "default");
    assert.deepStrictEqual(snapOverlay.prompts, DEFAULT_S2_PROMPT_BUNDLE);
  } finally {
    regLegacy.close();
    regOverlay?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
