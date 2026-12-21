import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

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

const { buildQrSvgPath, QrCodeSvg } = await import("../src/ui/QrCodeSvg.tsx");
const {
  descriptorToOnboardingModel,
  inferEndpointProfile,
  reconcileFetchedModels,
  toggleCapabilityLevel,
} = await import("../src/features/settings/ModelOnboardingPanel.tsx");
const { stripLegacyUnsupportedModelFields } = await import("../src/hooks/daemonActions.ts");
const {
  makeModelCapKey,
  resolveModelThinkingCapability,
} = await import("../src/lib/thinkingCatalog.ts");
const { SETTINGS_NAV_TABS } = await import("../src/features/settings/SettingsModal.tsx");

test("Wave F3-1: buildQrSvgPath & QrCodeSvg render pure uqr matrix SVG with 4-module quiet zone and zero innerHTML/renderSVG", () => {
  const empty = buildQrSvgPath("   ");
  assert.deepEqual(empty, { path: "", viewSize: 1, moduleCount: 0 });

  const qr = buildQrSvgPath("silan://pair?token=abc1234567890");
  assert.ok(qr.viewSize >= 29, `expected QR matrix + 8 quiet zone >= 29, got ${qr.viewSize}`);
  assert.ok(qr.moduleCount > 100, "expected real dark modules from uqr matrix");
  assert.match(qr.path, /^M\d+ \d+h1v1h-1z/, "path must consist of crisp 1x1 module commands");

  // Finder top-left corner starts at (4, 4) due to quiet zone 4
  assert.ok(qr.path.includes("M4 4h1v1h-1z"), "quiet zone offset must place top-left finder at (4,4)");
  assert.equal(qr.path.includes("M0 0h1v1h-1z"), false, "quiet zone border must stay empty");

  const html = renderToStaticMarkup(
    React.createElement(QrCodeSvg, {
      value: "https://127.0.0.1:4731/pair#xyz",
      size: 148,
      label: "测试配对码",
    }),
  );
  assert.match(html, /<svg[^>]*role="img"[^>]*aria-label="测试配对码"/);
  assert.match(html, /<path d="M4 4h1v1h-1z/);
  assert.match(html, /fill="currentColor"/);

  const qrSrc = fs.readFileSync(path.resolve(srcRoot, "../../../packages/ui/src/primitives/QrCodeSvg.tsx"), "utf8");
  assert.doesNotMatch(qrSrc, /dangerouslySetInnerHTML|\.innerHTML|renderSVG/);
});

test("Wave F3-2: ModelOnboardingPanel B1 provider-switch reset/intersection & B2 separate capability data attributes", () => {
  const mShared = descriptorToOnboardingModel({ id: "shared-model", reasoning: true, thinkingEfforts: ["low", "high"] });
  const mOnlyA = descriptorToOnboardingModel({ id: "alpha-only", reasoning: false });
  const mOnlyB = descriptorToOnboardingModel({ id: "beta-only", reasoning: true });

  // Customize shared-model locally before switching provider
  const prevModels = [
    { ...mShared, thinking: true, levels: ["medium", "xhigh"] as const, ctxLabel: "256K" },
    mOnlyA,
  ].map((m) => ({ ...m, levels: [...m.levels] }));

  // Switch to Provider B containing shared-model + beta-only (no alpha-only)
  const switched = reconcileFetchedModels({
    prevModels,
    prevSelectedIds: new Set(["alpha-only", "shared-model"]),
    prevDefaultModelId: "alpha-only",
    prevSearch: "alpha",
    prevExpandedCapId: "alpha-only",
    incomingModels: [
      descriptorToOnboardingModel({ id: "shared-model", reasoning: true }),
      mOnlyB,
    ],
    providerChanged: true,
  });

  assert.equal(switched.search, "", "B1: provider switch must clear stale search query");
  assert.equal(switched.expandedCapId, null, "B1: provider switch must close expanded capability panel");
  assert.deepEqual([...switched.selectedIds], ["shared-model"], "B1: selectedIds must intersect with new catalog");
  assert.equal(switched.defaultModelId, "shared-model", "B1: defaultModelId must fall back to surviving selected model");

  const keptShared = switched.models.find((m) => m.id === "shared-model");
  assert.deepEqual(keptShared?.levels, ["medium", "xhigh"], "B1: matching model ID preserves capability overrides");
  const freshB = switched.models.find((m) => m.id === "beta-only");
  assert.deepEqual(freshB?.levels, ["low", "medium", "high", "xhigh"], "B1: non-matching incoming model keeps default levels");

  // Switching to completely disjoint catalog selects first incoming model cleanly
  const disjoint = reconcileFetchedModels({
    prevModels,
    prevSelectedIds: new Set(["alpha-only"]),
    prevDefaultModelId: "alpha-only",
    prevSearch: "old",
    prevExpandedCapId: "shared-model",
    incomingModels: [mOnlyB],
    providerChanged: true,
  });
  assert.deepEqual([...disjoint.selectedIds], ["beta-only"]);
  assert.equal(disjoint.defaultModelId, "beta-only");

  // toggleCapabilityLevel preserves at least one level and sorts canonically
  assert.deepEqual(toggleCapabilityLevel(["high"], "high"), ["high"]);
  assert.deepEqual(toggleCapabilityLevel(["high"], "low"), ["low", "high"]);
  assert.deepEqual(toggleCapabilityLevel(["low", "medium", "high"], "medium"), ["low", "high"]);

  // inferEndpointProfile detects keyless local engines & cloud presets
  assert.equal(inferEndpointProfile("http://127.0.0.1:11434/v1").keyless, true);
  assert.equal(inferEndpointProfile("http://localhost:1234/v1").keyless, true);
  assert.equal(inferEndpointProfile("https://api.anthropic.com/v1").apiFormat, "anthropic-messages");
  assert.equal(inferEndpointProfile("https://api.openai.com/v1").keyless, false);

  // B2: Verify separate data-cap-model-id & data-cap-level attributes in both model files (zero colon-packing)
  const onboardSrc = fs.readFileSync(path.join(srcRoot, "features/settings/ModelOnboardingPanel.tsx"), "utf8");
  const routingSrc = fs.readFileSync(path.join(srcRoot, "features/settings/ModelRoutingSection.tsx"), "utf8");
  assert.match(onboardSrc, /data-cap-model-id=\{m\.id\}[^>]*data-cap-level=\{lvl\}/);
  assert.match(routingSrc, /data-cap-model-id=\{m\.id\}[^>]*data-cap-level=\{lvl\}/);
  assert.match(onboardSrc, /selectedIds\.size === 0/, "B1: finish button must disable when 0 models selected");
  assert.match(routingSrc, /setBusyId\(\(cur\) => \(cur === spec\.id \? null : cur\)\)/, "R3 polish in handleDeriveCustomGateway");
});

test("Wave F3-3: stripLegacyUnsupportedModelFields strips Wave E0 extension keys cleanly", () => {
  const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const input = {
    defaultProvider: "openai-custom",
    defaultModelId: "gpt-5",
    defaultThinkingEffort: "high" as const,
    customGateways: [
      {
        id: "gw-1",
        providerId: "openai-custom",
        label: "OpenAI",
        baseUrl: "https://proxy.example.com/v1",
        apiFormat: "openai-responses" as const,
        secretName: "OPENAI_API_KEY",
        enabled: true,
        models: [
          {
            id: "gpt-5",
            name: "GPT-5",
            contextWindow: 256000,
            maxTokens: 16384,
            reasoning: true,
            thinkingEfforts: ["low", "medium", "high"] as ("low" | "medium" | "high")[],
            cost: zeroCost,
          },
        ],
      },
    ],
  };

  const stripped = stripLegacyUnsupportedModelFields(input);
  assert.equal("defaultThinkingEffort" in stripped, false);
  assert.equal("apiFormat" in stripped.customGateways[0], false);
  assert.equal("thinkingEfforts" in stripped.customGateways[0].models[0], false);
  assert.equal(stripped.defaultProvider, "openai-custom");
  assert.equal(stripped.customGateways[0].baseUrl, "https://proxy.example.com/v1");
  assert.equal(stripped.customGateways[0].models[0].reasoning, true);
});

test("Wave F3-4: resolveModelThinkingCapability obeys precedence (daemon thinkingEfforts > local override > inferred)", () => {
  const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const localOverrides = {
    [makeModelCapKey("gw-custom", "m-both")]: { supportsThinking: true, efforts: ["low"] as ("low")[] },
    [makeModelCapKey("gw-custom", "m-local")]: { supportsThinking: true, efforts: ["medium", "xhigh"] as ("medium" | "xhigh")[] },
    [makeModelCapKey("openai", "gpt-4.1-mini")]: { supportsThinking: true, efforts: ["low", "medium"] as ("low" | "medium")[] },
  };

  // 1. Daemon thinkingEfforts wins over local override
  const fromDaemon = resolveModelThinkingCapability({
    modelSettings: {
      activeDefaultModel: { provider: "gw-custom", modelId: "m-both" },
      settings: {
        defaultProvider: "gw-custom",
        defaultModelId: "m-both",
        customGateways: [{
          id: "gw-1", providerId: "gw-custom", label: "Custom", baseUrl: "https://example.com/v1", secretName: null, enabled: true,
          models: [{ id: "m-both", contextWindow: 128000, maxTokens: 16384, reasoning: true, thinkingEfforts: ["medium", "high"], cost: zeroCost }],
        }],
      },
    },
    providerOverview: null,
    localOverrides,
  });
  assert.equal(fromDaemon.supportsThinking, true);
  assert.deepEqual(fromDaemon.availableEfforts, ["medium", "high"]);

  // 2. Local override wins when daemon has no thinkingEfforts
  const fromLocal = resolveModelThinkingCapability({
    modelSettings: {
      activeDefaultModel: { provider: "gw-custom", modelId: "m-local" },
      settings: {
        defaultProvider: "gw-custom",
        defaultModelId: "m-local",
        customGateways: [{
          id: "gw-1", providerId: "gw-custom", label: "Custom", baseUrl: "https://example.com/v1", secretName: null, enabled: true,
          models: [{ id: "m-local", contextWindow: 128000, maxTokens: 16384, reasoning: false, cost: zeroCost }],
        }],
      },
    },
    providerOverview: null,
    localOverrides,
  });
  assert.equal(fromLocal.supportsThinking, true);
  assert.deepEqual(fromLocal.availableEfforts, ["medium", "xhigh"]);

  // 3. Builtin fallback uses inferred reasoning when neither daemon gateway nor override exists
  const fromInferred = resolveModelThinkingCapability({
    modelSettings: {
      activeDefaultModel: { provider: "anthropic", modelId: "claude-sonnet-4-5" },
      settings: { defaultProvider: "anthropic", defaultModelId: "claude-sonnet-4-5", customGateways: [] },
    },
    providerOverview: null,
    localOverrides: {},
  });
  assert.equal(fromInferred.supportsThinking, true);
  assert.deepEqual(fromInferred.availableEfforts, ["low", "medium", "high", "xhigh"]);
});

test("Wave F3-5: SettingsModal 6-tab structure, lazy wiring & strict LOC caps across all owned files", () => {
  assert.deepEqual(
    SETTINGS_NAV_TABS.map((t) => [t.id, t.label]),
    [
      ["general", "常规"],
      ["models", "模型"],
      ["connections", "连接与设备"],
      ["privacy", "隐私与权限"],
      ["backup", "数据与备份"],
      ["shortcuts", "快捷键"],
    ],
  );

  const modalSrc = fs.readFileSync(path.join(srcRoot, "features/settings/SettingsModal.tsx"), "utf8");
  assert.match(modalSrc, /maxWidthClass="max-w-\[800px\]"/);
  assert.match(modalSrc, /name="devices"/);
  assert.match(modalSrc, /tab === "connections" &&/);

  const qrImplLoc = fs.readFileSync(path.resolve(srcRoot, "../../../packages/ui/src/primitives/QrCodeSvg.tsx"), "utf8").trimEnd().split("\n").length;
  assert.ok(qrImplLoc <= 85, `packages/ui/src/primitives/QrCodeSvg.tsx exceeds Wave F3 LOC cap: ${qrImplLoc} > 85`);
  const caps: Record<string, number> = {
    "ui/QrCodeSvg.tsx": 85,
    "features/settings/ModelOnboardingPanel.tsx": 340,
    "features/settings/ModelRoutingSection.tsx": 560,
    "features/settings/ConnectionsDevicesSection.tsx": 390,
    "features/settings/ConnectionAddModal.tsx": 340,
    "features/settings/TrustCellsPanel.tsx": 230,
    "features/settings/EmergencyScrubModal.tsx": 200,
    "features/settings/PrivacyConsoleSection.tsx": 330,
    "features/settings/BackupDownloadSection.tsx": 360,
    "features/settings/SettingsModal.tsx": 260,
  };

  for (const [rel, cap] of Object.entries(caps)) {
    const content = fs.readFileSync(path.join(srcRoot, rel), "utf8");
    const loc = content.trimEnd().split("\n").length;
    assert.ok(loc <= cap, `${rel} exceeds Wave F3 LOC cap: ${loc} > ${cap}`);
    assert.doesNotMatch(content, /dangerouslySetInnerHTML|\.innerHTML\b|renderSVG/, `Forbidden HTML/SVG string API in ${rel}`);
  }
});
