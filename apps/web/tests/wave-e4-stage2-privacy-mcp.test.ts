import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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

const {
  clampMaxFilesPerAction,
  isEnvelopeWidening,
  TrustCellEnvelopeControl,
} = await import("../src/features/settings/TrustCellEnvelopeControl.tsx");
const {
  createInitialMcpClientDraft,
  MCP_READ_SCOPE_OPTIONS,
} = await import("../src/features/settings/McpMemoryClientModal.tsx");
const {
  filterMemoryAccessLog,
  formatAuditDigestPrefix,
} = await import("../src/features/settings/McpMemoryAuditVirtualList.tsx");
const { PRIVACY_SUB_TABS } = await import("../src/features/settings/PrivacyConsoleSection.tsx");
const { SETTINGS_NAV_TABS } = await import("../src/features/settings/SettingsModal.tsx");
const { buildMcpMemoryConnectionSnippets } = await import("../src/api/mcpMemoryApi.ts");

test("E4-S2D-1: TrustCellEnvelopeControl widening-only notice (3 > 1 shows warning, 3 -> 2 hides) & bounded 1..10 control", () => {
  assert.equal(clampMaxFilesPerAction(0), 1);
  assert.equal(clampMaxFilesPerAction(1), 1);
  assert.equal(clampMaxFilesPerAction(10), 10);
  assert.equal(clampMaxFilesPerAction(42), 10);
  assert.equal(clampMaxFilesPerAction(Number.NaN), 1);

  assert.equal(isEnvelopeWidening(3, 1), true, "widening 1 -> 3 must trigger warning");
  assert.equal(isEnvelopeWidening(2, 3), false, "narrowing 3 -> 2 must NEVER trigger widening warning");
  assert.equal(isEnvelopeWidening(3, 3), false, "unchanged 3 -> 3 must not trigger warning");

  const qc = new QueryClient();
  const html = renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client: qc },
      React.createElement(TrustCellEnvelopeControl, {
        cellId: "cell-1",
        spaceId: "sp-1",
        savedMaxFiles: 2,
        daemonReady: true,
        onNotify: () => {},
      }),
    ),
  );
  assert.match(html, /type="range"[^>]*min="1"[^>]*max="10"[^>]*step="1"/);
  assert.match(html, /2 份/);
  assert.match(html, /保存上限/);
  assert.doesNotMatch(html, /data-widening-notice/, "initial saved state must not render widening warning");

  const src = fs.readFileSync(path.join(srcRoot, "features/settings/TrustCellEnvelopeControl.tsx"), "utf8");
  assert.match(src, /const widened = isEnvelopeWidening\(draftMaxFiles, saved\)/);
  assert.match(src, /\{widened && \(/);
  assert.match(src, /updateTrustCellEnvelope\(cellId, \{ maxFilesPerAction: draftMaxFiles \}\)/);
});

test("E4-S2D-2: McpMemoryClientModal default-deny spaces, default-OFF memory:propose, zero --token stdio snippet & token wipe on close", () => {
  const draft = createInitialMcpClientDraft();
  assert.deepEqual(draft.allowedSpaceIds, [], "spaces must be default-deny (all unchecked)");
  assert.equal(draft.allowPropose, false, "memory:propose must be OFF by default");
  assert.deepEqual(
    MCP_READ_SCOPE_OPTIONS.map((o) => o.id),
    ["memory:read", "notes:read", "synthesis:read", "commitments:read"],
  );
  assert.equal(draft.readScopes.includes("memory:propose" as never), false);

  const snippets = buildMcpMemoryConnectionSnippets({
    origin: "http://127.0.0.1:4731",
    token: "slnmcp_deadbeef1234567890",
    clientName: "Claude Desktop",
  });
  assert.equal(snippets.isLoopbackOrigin, true);
  assert.match(snippets.streamableHttpUrl, /^http:\/\/127\.0\.0\.1:4731\/mcp\/memory$/);
  assert.match(snippets.streamableHttpConfigJson, /Bearer slnmcp_deadbeef1234567890/);
  const parsedStdio = JSON.parse(snippets.stdioConfigJson);
  const server = parsedStdio.mcpServers[snippets.serverKey];
  assert.equal(server.command, "silan");
  assert.equal(server.args.includes("--token"), false, "stdio args must NEVER contain --token");
  assert.equal(server.env.SILAN_MCP_MEMORY_TOKEN, "slnmcp_deadbeef1234567890");

  const nonLoopback = buildMcpMemoryConnectionSnippets({
    origin: "https://remote.example.com",
    token: "slnmcp_123456",
  });
  assert.equal(nonLoopback.isLoopbackOrigin, false);

  const modalSrc = fs.readFileSync(path.join(srcRoot, "features/settings/McpMemoryClientModal.tsx"), "utf8");
  assert.match(modalSrc, /setPlaintextToken\(null\)/, "must wipe plaintext token on close/unmount");
  assert.match(modalSrc, /buildMcpMemoryConnectionSnippets/);
  assert.match(modalSrc, /!snippets\.isLoopbackOrigin/);
});

test("E4-S2D-3: McpMemoryAuditVirtualList uses @tanstack/react-virtual & sha256 digest without raw query plaintext", () => {
  assert.equal(formatAuditDigestPrefix("abcdef0123456789fedcba"), "sha256:abcdef0123…");
  assert.equal(formatAuditDigestPrefix(null), "sha256:none");

  const entries = [
    {
      id: 1,
      tsMs: 1_766_000_000_000,
      actorId: "mcp-1",
      clientId: "mcp-1",
      operation: "mcp_memory_read",
      toolName: "memory_search",
      layer: "L2",
      callerSpaceId: null,
      targetSpaceId: "sp-a",
      crossSpace: false,
      allowed: true,
      resultCount: 3,
      responseBytes: 1280,
      latencyMs: 14,
      queryDigestSha256: "11223344556677889900",
    },
    {
      id: 2,
      tsMs: 1_766_000_010_000,
      actorId: "mcp-2",
      clientId: "mcp-2",
      operation: "mcp_memory_propose",
      toolName: "memory_propose",
      layer: "L2",
      callerSpaceId: null,
      targetSpaceId: "sp-b",
      crossSpace: false,
      allowed: false,
      resultCount: 0,
      responseBytes: 120,
      latencyMs: 4,
      queryDigestSha256: "ffeeddccbbaa99887766",
    },
  ];
  const spaceMap = new Map([["sp-a", "写作空间"], ["sp-b", "税务空间"]]);
  const clientMap = new Map([["mcp-1", "Claude Desktop"], ["mcp-2", "Cursor"]]);

  assert.equal(filterMemoryAccessLog(entries, { status: "all", spaceId: "all", clientId: "all", search: "" }, spaceMap, clientMap).length, 2);
  assert.equal(filterMemoryAccessLog(entries, { status: "allowed", spaceId: "all", clientId: "all", search: "" }, spaceMap, clientMap).length, 1);
  assert.equal(filterMemoryAccessLog(entries, { status: "denied", spaceId: "all", clientId: "all", search: "" }, spaceMap, clientMap).length, 1);
  assert.equal(filterMemoryAccessLog(entries, { status: "all", spaceId: "sp-b", clientId: "all", search: "" }, spaceMap, clientMap).length, 1);
  assert.equal(filterMemoryAccessLog(entries, { status: "all", spaceId: "all", clientId: "mcp-1", search: "" }, spaceMap, clientMap).length, 1);
  assert.equal(filterMemoryAccessLog(entries, { status: "all", spaceId: "all", clientId: "all", search: "ffeedd" }, spaceMap, clientMap).length, 1);

  const src = fs.readFileSync(path.join(srcRoot, "features/settings/McpMemoryAuditVirtualList.tsx"), "utf8");
  assert.match(src, /from "@tanstack\/react-virtual"/);
  assert.match(src, /useVirtualizer\(/);
  assert.match(src, /h-\[280px\] overflow-y-auto/);
  assert.match(src, /formatAuditDigestPrefix\(entry\.queryDigestSha256\)/);
  assert.doesNotMatch(src, /rawQuery|queryText/);
});

test("E4-S2D-4: MC-V1 wrapping 5 sub-tabs in PrivacyConsoleSection, strict 6-tab SettingsModal & all owned LOC caps", () => {
  assert.deepEqual(
    PRIVACY_SUB_TABS.map((t) => [t.id, t.label]),
    [
      ["rules", "自动处理规则"],
      ["mcp", "Memory MCP"],
      ["proposals", "提议待确认"],
      ["audit", "实时审计"],
      ["forget", "彻底遗忘"],
    ],
  );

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

  const privacySrc = fs.readFileSync(path.join(srcRoot, "features/settings/PrivacyConsoleSection.tsx"), "utf8");
  assert.match(privacySrc, /role="tablist"[\s\S]*flex flex-wrap items-center gap-1\.5/);
  assert.match(privacySrc, /onShredCompartment/);

  const settingsSrc = fs.readFileSync(path.join(srcRoot, "features/settings/SettingsModal.tsx"), "utf8");
  assert.match(settingsSrc, /onShredCompartment=\{p\.onShredCompartment\}/);

  const caps: Record<string, number> = {
    "features/settings/TrustCellEnvelopeControl.tsx": 115,
    "features/settings/McpMemoryClientModal.tsx": 240,
    "features/settings/McpMemoryProposalsPanel.tsx": 195,
    "features/settings/McpMemoryAuditVirtualList.tsx": 195,
    "features/settings/McpMemorySection.tsx": 250,
    "features/settings/PrivacyVaultAndBudgetBlock.tsx": 175,
    "features/settings/TrustCellsPanel.tsx": 230,
    "features/settings/PrivacyConsoleSection.tsx": 330,
    "features/settings/SettingsModal.tsx": 260,
  };

  for (const [rel, cap] of Object.entries(caps)) {
    const content = fs.readFileSync(path.join(srcRoot, rel), "utf8");
    const loc = content.trimEnd().split("\n").length;
    assert.ok(loc <= cap, `${rel} exceeds LOC cap: ${loc} > ${cap}`);
    assert.doesNotMatch(content, /dangerouslySetInnerHTML|\.innerHTML\b|renderSVG/, `Forbidden HTML/SVG string API in ${rel}`);
    assert.doesNotMatch(content, /\bRobot\b|\bSparkle\b/, `Forbidden icon in ${rel}`);
  }
});
