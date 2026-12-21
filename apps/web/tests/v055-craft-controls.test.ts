import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import type { S2SoftHarnessPolicy } from "../src/lib/v055Contracts.ts";
import { SilanApiError } from "../src/api/silanTransport.ts";

const srcRoot = path.resolve(import.meta.dirname, "../src");

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = path.join(srcRoot, specifier.slice(2));
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".tsx")) {
      const filePath = fileURLToPath(url);
      const raw = fs.readFileSync(filePath, "utf8");
      const out = ts.transpileModule(raw, {
        fileName: filePath,
        compilerOptions: {
          jsx: ts.JsxEmit.ReactJSX,
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
      });
      return { format: "module", source: out.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { SelectField } = await import("../src/ui/SelectField.tsx");
const { Tooltip } = await import("../src/ui/Tooltip.tsx");
const { EmptyStateIllustration } = await import("../src/ui/EmptyStateIllustration.tsx");
const { S2HarnessPolicyPanel } = await import("../src/features/settings/S2HarnessPolicyPanel.tsx");
const {
  cloneAndPatchS2Policy,
  fetchS2Assets,
  reloadS2Assets,
  saveS2Policy,
  validateS2SoftPolicy,
} = await import("../src/features/settings/s2AssetsApi.ts");
const { ShortcutsSection } = await import("../src/features/settings/ShortcutsSection.tsx");

function walkTsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) return walkTsFiles(full);
    return /\.(ts|tsx)$/.test(ent.name) ? [full] : [];
  });
}

test("W1-B-1: ZERO native <select> elements remain anywhere across apps/web/src/** and packages/ui/src/**", () => {
  const uiSrcRoot = path.resolve(srcRoot, "../../../packages/ui/src");
  const hits: string[] = [];
  for (const [label, root] of [["apps/web/src", srcRoot], ["packages/ui/src", uiSrcRoot]] as const) {
    for (const file of walkTsFiles(root)) {
      const rel = `${label}/${path.relative(root, file).replace(/\\/g, "/")}`;
      const content = fs.readFileSync(file, "utf8");
      const code = content.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      if (/<select\b/.test(code)) {
        hits.push(rel);
      }
    }
  }
  assert.deepEqual(hits, [], `Native <select> found in: ${hits.join(", ")}`);
});

test("W1-B-2: SelectField & Tooltip SSR render cleanly (including empty-string value option label)", () => {
  const selectHtml = renderToStaticMarkup(
    React.createElement(SelectField, {
      id: "test-select",
      ariaLabel: "选择空间",
      value: "",
      onValueChange: () => {},
      options: [
        { value: "", label: "全部空间" },
        { value: "sp-1", label: "写作空间" },
      ],
    }),
  );
  assert.match(selectHtml, /role="combobox"/);
  assert.match(selectHtml, /aria-label="选择空间"/);
  assert.match(selectHtml, /全部空间/, "empty-string option value must display its real label instead of placeholder");

  const pickedHtml = renderToStaticMarkup(
    React.createElement(SelectField, {
      ariaLabel: "选择空间",
      value: "sp-1",
      onValueChange: () => {},
      options: [
        { value: "", label: "全部空间" },
        { value: "sp-1", label: "写作空间" },
      ],
    }),
  );
  assert.match(pickedHtml, /写作空间/);

  const tipHtml = renderToStaticMarkup(
    React.createElement(
      Tooltip,
      { content: "打开工作台" },
      React.createElement("button", { type: "button", "aria-label": "打开工作台" }, "工作台"),
    ),
  );
  assert.match(tipHtml, /<button[^>]*aria-label="打开工作台"/);
  assert.match(tipHtml, />工作台</);
});

test("W1-B-3: All 5 canonical EmptyStateIllustration variants render with var(--accent) and zero --silan-accent-brand", () => {
  const kinds = ["welcome", "no-results", "approval-gate", "forgotten", "offline-relay"] as const;
  for (const kind of kinds) {
    const html = renderToStaticMarkup(React.createElement(EmptyStateIllustration, { kind }));
    assert.match(html, new RegExp(`data-empty-state="${kind}"`));
    assert.match(html, /viewBox="0 0 160 112"/);
    assert.match(html, /var\(--accent\)/, `${kind} must bind brand accent to var(--accent)`);
    assert.doesNotMatch(html, /--silan-accent-brand/, `${kind} must not reference undefined --silan-accent-brand`);
  }

  const illSrc = fs.readFileSync(path.resolve(srcRoot, "../../../packages/ui/src/brand/EmptyStateIllustration.tsx"), "utf8");
  assert.doesNotMatch(illSrc, /\bstrokeWidth=\{/, "must write strokeWidth as string literal to satisfy ui-invariants");
});

test("W1-B-4: Neutral brand copy (我来跟进 / 对方跟进), Today view title, ShortcutsSection & SettingsModal useSilanReducedMotion", () => {
  const wbSrc = fs.readFileSync(path.join(srcRoot, "features/space/FolderWorkbench.tsx"), "utf8");
  const cmdSrc = fs.readFileSync(path.join(srcRoot, "components/CommandPalette.tsx"), "utf8");
  assert.match(wbSrc, /我来跟进/);
  assert.match(wbSrc, /对方跟进/);
  assert.doesNotMatch(wbSrc, /我承诺|待对方交付/);

  assert.match(cmdSrc, /我来跟进/);
  assert.match(cmdSrc, /对方跟进/);
  assert.doesNotMatch(cmdSrc, /我承诺|待跟进/);

  const topbarSrc = fs.readFileSync(path.join(srcRoot, "components/AppTopbar.tsx"), "utf8");
  assert.match(topbarSrc, /now:\s*"Today"/);
  assert.doesNotMatch(topbarSrc, /now:\s*"此刻"/);

  const settingsSrc = fs.readFileSync(path.join(srcRoot, "features/settings/SettingsModal.tsx"), "utf8");
  assert.match(settingsSrc, /useSilanReducedMotion\(\)/);
  assert.doesNotMatch(settingsSrc, /prefersReducedMotion\(\)/);

  const shortcutsHtml = renderToStaticMarkup(React.createElement(ShortcutsSection));
  assert.match(shortcutsHtml, /1–5/);
  assert.match(shortcutsHtml, /新建对话/);
  assert.match(shortcutsHtml, /打开快捷键说明/);
  assert.match(shortcutsHtml, /分层关闭当前浮层/);
});

test("W1-B-5: S2HarnessPolicyPanel / s2AssetsApi full-policy deep-clone preserves all sections & handles 404/503 gracefully", async () => {
  const basePolicy: S2SoftHarnessPolicy = {
    schemaVersion: 1,
    loop: {
      maxToolSteps: 12,
      maxFollowUpTurns: 4,
      maxConsecutiveLengthTruncations: 2,
      steeringMode: "one-at-a-time",
      followUpMode: "one-at-a-time",
    },
    folding: {
      chunkSteps: 6,
      softInlineTokenCeiling: 4000,
      targetTokens: 1600,
    },
    retry: {
      enabled: true,
      maxRetries: 2,
      baseDelayMs: 500,
      maxDelayMs: 8000,
      jitterRatio: 0.25,
    },
    compaction: {
      enabled: true,
      reserveTokensRatio: 0.15,
      reserveTokensCap: 16000,
      keepRecentTokensRatio: 0.35,
      keepRecentTokensCap: 24000,
      maxOverflowRecoveryPerRun: 2,
      livelockRepeatThreshold: 3,
    },
    routing: {
      lightweightToolBudgetTokens: 2000,
      deferMcpToolThreshold: 8,
      deferMcpSchemaTokenCeiling: 3000,
    },
    tools: {
      docReadDefaultLines: 120,
      docReadMaxLines: 400,
      docSearchDefaultLimit: 20,
      docSearchMaxLimit: 100,
      docSearchTimeoutMs: 5000,
      sandboxDefaultTimeoutMs: 10000,
      sandboxMountReadOnlyDefault: true,
    },
    scopedOverrides: {
      "sp-custom": { loop: { maxToolSteps: 20 } },
    },
  };

  const merged = cloneAndPatchS2Policy(basePolicy, {
    maxToolSteps: 24,
    maxRetries: 4,
    steeringMode: "all",
    followUpMode: "all",
  });

  assert.equal(basePolicy.loop.maxToolSteps, 12, "must NOT mutate original snapshot");
  assert.equal(merged.loop.maxToolSteps, 24);
  assert.equal(merged.retry.maxRetries, 4);
  assert.equal(merged.loop.steeringMode, "all");
  assert.equal(merged.loop.followUpMode, "all");
  assert.deepEqual(merged.scopedOverrides, basePolicy.scopedOverrides);
  assert.notEqual(merged.scopedOverrides, basePolicy.scopedOverrides, "must deep-clone scopedOverrides");
  assert.deepEqual(merged.folding, basePolicy.folding);
  assert.deepEqual(merged.compaction, basePolicy.compaction);
  assert.deepEqual(merged.routing, basePolicy.routing);
  assert.deepEqual(merged.tools, basePolicy.tools);
  assert.equal(merged.retry.baseDelayMs, 500);
  assert.equal(merged.retry.maxDelayMs, 8000);

  assert.equal(validateS2SoftPolicy(merged), null);
  assert.notEqual(validateS2SoftPolicy(cloneAndPatchS2Policy(basePolicy, { maxToolSteps: 49 })), null);
  assert.notEqual(validateS2SoftPolicy(cloneAndPatchS2Policy(basePolicy, { maxToolSteps: 0 })), null);
  assert.notEqual(validateS2SoftPolicy(cloneAndPatchS2Policy(basePolicy, { maxRetries: 6 })), null);
  const badRetry = cloneAndPatchS2Policy(basePolicy, {});
  badRetry.retry.baseDelayMs = 9000;
  badRetry.retry.maxDelayMs = 4000;
  assert.notEqual(validateS2SoftPolicy(badRetry), null);

  // Graceful 404 & 503 degradation
  const req404 = {
    request: async () => { throw new SilanApiError(404, "NotFound", "missing"); },
  };
  const req503 = {
    request: async () => { throw new SilanApiError(503, "S2AssetRegistryUnavailable", "disabled"); },
  };
  const rFetch404 = await fetchS2Assets(req404);
  assert.equal(rFetch404.available, false);
  const rReload503 = await reloadS2Assets(req503);
  assert.equal(rReload503.available, false);
  const rSave503 = await saveS2Policy(merged, req503);
  assert.equal(rSave503.available, false);

  // Panel SSR renders cleanly in collapsed state
  const panelHtml = renderToStaticMarkup(
    React.createElement(S2HarnessPolicyPanel, { daemonReady: true, onNotify: () => {} }),
  );
  assert.match(panelHtml, /高级：S2 执行核软限额与资产热重载/);
  assert.match(panelHtml, /aria-expanded="false"/);
});

test("W1-B-6: PromptBar wires PromptSteeringProps, keeps <Stop & aria-label=\"停止生成\", and retains draft when queued === false", () => {
  const promptSrc = fs.readFileSync(path.join(srcRoot, "components/PromptBar.tsx"), "utf8");
  const uiPromptSrc = fs.readFileSync(path.resolve(srcRoot, "../../../packages/ui/src/ai/PromptBarView.tsx"), "utf8");
  assert.match(promptSrc, /PromptSteeringProps/);
  assert.match(promptSrc, /onSteerRun/);
  assert.match(uiPromptSrc, /scrubMessageFixpoint\(raw\)/);
  assert.match(uiPromptSrc, /aria-label="运行中插话"/);
  assert.match(uiPromptSrc, /插话/);
  assert.match(uiPromptSrc, /if \(res\?\.queued\)/, "must clear draft ONLY when queued === true");
  assert.match(uiPromptSrc, /aria-label="停止生成"/);
  assert.match(uiPromptSrc, /<Stop\b/);
  assert.doesNotMatch(promptSrc, /document\.addEventListener\("pointerdown"/);
  assert.doesNotMatch(uiPromptSrc, /document\.addEventListener\("pointerdown"/);
});
