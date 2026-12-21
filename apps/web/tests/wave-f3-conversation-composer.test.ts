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

const { ThinkingEffortPopover, resolveThinkingOptions } = await import("../src/components/ThinkingEffortPopover.tsx");
const {
  PasteSecretCard,
  buildMaskedSecretPreview,
  extractSecretSegment,
  formatRedactedPasteInsertion,
  nextDefaultSecretName,
  normalizeSecretKeyName,
  validateSecretKeyName,
} = await import("../src/components/PasteSecretCard.tsx");
const { EmptyReplyNotice, emptyReplyHint } = await import("../src/components/stream/EmptyReplyNotice.tsx");
const { emptyReplyHint: reExportedHint } = await import("../src/components/ConversationStream.tsx");
const { isValidSelectionText } = await import("../src/components/stream/SelectionActions.tsx");
const { ExpandedNavigation, NavigationRail, nextDeleteConfirmId } = await import("../src/components/Sidebar.tsx");
const { MAIN_BRAIN_PERSONA } = await import("../src/types/domain.ts");

const noop = () => {};

test("F3-1: ThinkingEffortPopover renders null when unsupported and lists declared efforts + off when supported", () => {
  const unsupportedCases = [
    null,
    undefined,
    { providerId: "openai", modelId: "gpt-4.1", supportsThinking: false, availableEfforts: [] },
    { providerId: "openai", modelId: "o3-mini", supportsThinking: true, availableEfforts: [] },
  ];
  for (const cap of unsupportedCases) {
    const html = renderToStaticMarkup(
      React.createElement(ThinkingEffortPopover, {
        capability: cap,
        value: undefined,
        onChange: noop,
        open: true,
        onToggle: noop,
        onClose: noop,
        placement: "above",
      }),
    );
    assert.equal(html, "", "must render ZERO placeholder when model does not support thinking");
    assert.deepEqual(resolveThinkingOptions(cap), []);
  }

  const cap = {
    providerId: "openai",
    modelId: "gpt-5.4",
    supportsThinking: true,
    availableEfforts: ["low" as const, "medium" as const, "high" as const, "xhigh" as const],
  };

  const closedHtml = renderToStaticMarkup(
    React.createElement(ThinkingEffortPopover, {
      capability: cap,
      value: undefined,
      onChange: noop,
      open: false,
      onToggle: noop,
      onClose: noop,
      placement: "above",
    }),
  );
  assert.match(closedHtml, /思考 · 自动/);
  assert.match(closedHtml, /aria-haspopup="menu"/);
  assert.match(closedHtml, /aria-expanded="false"/);
  assert.doesNotMatch(closedHtml, /role="menu"/);

  const openHtml = renderToStaticMarkup(
    React.createElement(ThinkingEffortPopover, {
      capability: cap,
      value: "high",
      onChange: noop,
      open: true,
      onToggle: noop,
      onClose: noop,
      placement: "above",
    }),
  );
  assert.match(openHtml, /思考 · 深度/);
  assert.match(openHtml, /role="menu"/);
  assert.match(openHtml, /role="menuitemradio"/);
  assert.match(openHtml, /aria-checked="true"/);
  for (const label of ["自动", "轻度", "标准", "深度", "极深", "关闭"]) {
    assert.ok(openHtml.includes(label), `popover must include option ${label}`);
  }
});

test("F3-2: SelectionActions strictly uses @floating-ui/dom with zero hand-rolled viewport clamping & ConversationStream mounts prose attrs", () => {
  assert.equal(isValidSelectionText(""), false);
  assert.equal(isValidSelectionText(" a "), false);
  assert.equal(isValidSelectionText("核心结论"), true);

  const selSrc = fs.readFileSync(path.resolve(srcRoot, "../../../packages/ui/src/ai/SelectionActions.tsx"), "utf8");
  assert.match(
    selSrc,
    /import\s*\{[^}]*computePosition[^}]*flip[^}]*inline[^}]*offset[^}]*shift[^}]*\}\s*from\s*["']@floating-ui\/dom["']/,
    "SelectionActions must import computePosition/flip/inline/offset/shift from @floating-ui/dom",
  );
  assert.match(selSrc, /getBoundingClientRect/);
  assert.match(selSrc, /getClientRects/);
  assert.match(selSrc, /silan-selection-bar/);
  assert.match(selSrc, /引用追问/);
  assert.match(selSrc, /记为记忆/);
  assert.match(selSrc, /复制/);
  assert.doesNotMatch(selSrc, /window\.innerWidth|window\.innerHeight|clientWidth|clientHeight/, "must not hand-roll viewport collision math");

  const streamSrc = fs.readFileSync(path.join(srcRoot, "components/ConversationStream.tsx"), "utf8");
  assert.match(streamSrc, /data-agent-prose="true"/);
  assert.match(streamSrc, /data-turn-space-id/);
  assert.match(streamSrc, /data-turn-bot-id/);
  assert.match(streamSrc, /<SelectionActions\b/);
  assert.match(streamSrc, /<EmptyReplyNotice\b/);
});

test("F3-3: EmptyReplyNotice renders stopReason hint + interactive Retry button only when enabled", () => {
  assert.equal(emptyReplyHint("error"), "（模型响应中断）");
  assert.equal(reExportedHint("aborted"), "（生成已中止）");

  const withRetry = renderToStaticMarkup(
    React.createElement(EmptyReplyNotice, {
      turnId: "turn-1",
      stopReason: "error",
      disabled: false,
      onRetryTurn: noop,
    }),
  );
  assert.match(withRetry, /本轮未返回正文回复（模型响应中断）/);
  assert.match(withRetry, /重新生成/);

  const disabledHtml = renderToStaticMarkup(
    React.createElement(EmptyReplyNotice, {
      turnId: "turn-1",
      stopReason: "aborted",
      disabled: true,
      onRetryTurn: noop,
    }),
  );
  assert.match(disabledHtml, /本轮未返回正文回复（生成已中止）/);
  assert.doesNotMatch(disabledHtml, /重新生成/);

  const noCallbackHtml = renderToStaticMarkup(
    React.createElement(EmptyReplyNotice, {
      turnId: "turn-1",
      stopReason: "stop",
    }),
  );
  assert.doesNotMatch(noCallbackHtml, /重新生成/);
});

test("F3-4: PasteSecretCard never leaks raw plaintext in DOM, offers 3 actions & validates vault key names", () => {
  const rawToken = "sk-proj-SECRETVALUE1234567890ABCDEF9876";
  const rawPaste = `使用此密钥 ${rawToken} 调试`;
  const cleanedPaste = "使用此密钥  调试";

  assert.equal(extractSecretSegment(rawPaste, cleanedPaste), rawToken);
  const masked = buildMaskedSecretPreview(rawPaste, cleanedPaste);
  assert.equal(masked, "sk-••••9876");
  assert.doesNotMatch(masked, /SECRETVALUE/);

  assert.equal(formatRedactedPasteInsertion(""), "[已脱敏凭据]");
  assert.equal(formatRedactedPasteInsertion("   "), "[已脱敏凭据]");
  assert.equal(formatRedactedPasteInsertion(cleanedPaste), cleanedPaste);

  assert.equal(normalizeSecretKeyName(" my api-key "), "MY_API_KEY");
  assert.equal(validateSecretKeyName("PASTED_SECRET_1"), null);
  assert.notEqual(validateSecretKeyName(""), null);
  assert.notEqual(validateSecretKeyName("123_BAD"), null);
  assert.notEqual(validateSecretKeyName(rawToken), null);

  assert.equal(
    nextDefaultSecretName([
      { id: "v1", name: "PASTED_SECRET_1", provider: "custom", masked: "sk-••••1111", scope: "全局", updatedAt: "刚刚" },
    ]),
    "PASTED_SECRET_2",
  );

  const nullHtml = renderToStaticMarkup(
    React.createElement(PasteSecretCard, {
      intercept: null,
      activeSpaceId: null,
      consumeRawSecret: () => "",
      onInsertVaultRef: noop,
      onInsertRedacted: noop,
      onCancel: noop,
    }),
  );
  assert.equal(nullHtml, "");

  const cardHtml = renderToStaticMarkup(
    React.createElement(PasteSecretCard, {
      intercept: {
        maskedHint: masked,
        redactedCount: 1,
        cleanedText: cleanedPaste,
        start: 0,
        end: 0,
        prevDraft: "",
      },
      activeSpaceId: "sp-1",
      consumeRawSecret: () => rawPaste,
      onInsertVaultRef: noop,
      onInsertRedacted: noop,
      onCancel: noop,
    }),
  );
  assert.match(cardHtml, /role="alert"/);
  assert.match(cardHtml, /sk-••••9876/);
  assert.doesNotMatch(cardHtml, /SECRETVALUE/, "must NEVER render plaintext secret in DOM");
  for (const act of ["存入密钥库并替换引用", "仅脱敏发送", "撤销粘贴"]) {
    assert.ok(cardHtml.includes(act), `PasteSecretCard must expose action ${act}`);
  }

  const composerSrc = fs.readFileSync(path.join(srcRoot, "hooks/usePromptComposer.ts"), "utf8");
  assert.match(composerSrc, /onInterceptSecretPaste\?:/);
  assert.match(composerSrc, /if\s*\(onInterceptSecretPaste\)\s*\{/);

  const promptSrc = fs.readFileSync(path.resolve(srcRoot, "../../../packages/ui/src/ai/PromptBarView.tsx"), "utf8");
  assert.match(promptSrc, /<PasteSecretCardView\b/);
  assert.match(promptSrc, /<ThinkingEffortPopover\b/);
  assert.match(promptSrc, /aria-label="停止生成"/);
  assert.match(promptSrc, /<Stop\b/);
  assert.match(promptSrc, /\{\{secret:\$\{name\}\}\}/);
});

test("F3-5: Sidebar includes 5th Playbooks nav entry & touch-visible 2-step delete confirmation", () => {
  assert.equal(nextDeleteConfirmId(null, "th-1", "ask"), "th-1");
  assert.equal(nextDeleteConfirmId("th-1", "th-2", "ask"), "th-2");
  assert.equal(nextDeleteConfirmId("th-1", "th-1", "cancel"), null);
  assert.equal(nextDeleteConfirmId("th-1", "th-1", "confirm"), null);

  const sampleThread = {
    id: "th-1",
    title: "十月共读节奏",
    scopeKind: "local" as const,
    spaceId: null,
    persona: MAIN_BRAIN_PERSONA,
    turns: [],
    updatedAtMs: 1,
  };
  const sharedProps = {
    activeView: "playbooks" as const,
    spaces: [],
    activeSpaceId: null,
    sessionThreads: [sampleThread],
    activeSessionId: null,
    isFreshHome: false,
    pendingCount: 0,
    dark: false,
    onToggleDark: noop,
    onNewChat: noop,
    onNavigateView: noop,
    onOpenSettings: noop,
    onSelectSpace: noop,
    onOpenAllSpaces: noop,
    onSelectSessionThread: noop,
    onDeleteSessionThread: noop,
    onOpenCommand: noop,
  };

  const railHtml = renderToStaticMarkup(React.createElement(NavigationRail, { ...sharedProps, onExpand: noop }));
  assert.match(railHtml, /aria-label="流程"/);
  assert.match(railHtml, /data-icon="playbook"/);
  assert.match(railHtml, /aria-current="page"/);

  const expandedHtml = renderToStaticMarkup(React.createElement(ExpandedNavigation, { ...sharedProps, onCollapse: noop }));
  assert.match(expandedHtml, />流程</);
  assert.match(expandedHtml, /data-icon="playbook"/);
  assert.match(expandedHtml, /pointer-coarse:opacity-100/);
  assert.match(expandedHtml, /aria-label="删除对话 十月共读节奏"/);

  const sidebarSrc = fs.readFileSync(path.resolve(srcRoot, "../../../packages/ui/src/workspace/SidebarView.tsx"), "utf8");
  assert.match(sidebarSrc, /aria-label=\{`确认删除对话 \$\{thread\.title\}`\}/);
  assert.match(sidebarSrc, /删除？/);
  assert.match(sidebarSrc, /nextDeleteConfirmId/);
});

test("F3-6: Strict Wave F3 LOC caps enforced across all owned files", () => {
  const caps: Record<string, number> = {
    "components/ThinkingEffortPopover.tsx": 140,
    "components/PasteSecretCard.tsx": 155,
    "components/PromptBar.tsx": 360,
    "hooks/usePromptComposer.ts": 180,
    "components/stream/SelectionActions.tsx": 165,
    "components/stream/EmptyReplyNotice.tsx": 75,
    "components/ConversationStream.tsx": 320,
    "components/Sidebar.tsx": 480,
  };
  for (const [rel, maxLoc] of Object.entries(caps)) {
    const lines = fs.readFileSync(path.join(srcRoot, rel), "utf8").trimEnd().split("\n").length;
    assert.ok(lines <= maxLoc, `${rel} exceeded Wave F3 LOC cap: ${lines} > ${maxLoc}`);
  }
});
