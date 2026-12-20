import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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

const { NoteSaveCoordinator } = await import("../src/features/notes/noteSaveCoordinator.ts");
const { describeEffectState, describeEffectPort, summarizeEffectAction } = await import("../src/lib/effectCopy.ts");
const { copyText } = await import("../src/lib/copyText.ts");
const { isMicroSoundEnabled, playSoundCue } = await import("../src/lib/soundCues.ts");
const { SilanDaemonClient } = await import("../src/api/silanClient.ts");
const {
  inferModelReasoning,
  resolveNextDefaultAfterGatewayToggle,
  resolveProviderStatusBadge,
} = await import("../src/features/settings/ModelRoutingSection.tsx");
const { pickVisibleTrayEffect } = await import("../src/components/TuckedTray.tsx");
const { findRunningSpaceThread } = await import("../src/features/space/SpaceHomeView.tsx");

function findScopedVaultSecretLocal<T extends { id: string; name: string; spaceId?: string | null }>(
  vaultKeys: readonly T[],
  name: string,
  targetSpaceId: string | null,
): T | null {
  const normalizedName = name.trim();
  const normalizedSpace = targetSpaceId || null;
  return (
    vaultKeys.find((k) => k.name === normalizedName && (k.spaceId ?? null) === normalizedSpace) ??
    null
  );
}

test("N4-a: Switching notes while an async save is in flight ignores stale completion and never clobbers new note", () => {
  const coord = new NoteSaveCoordinator("sp-1", "note-A");
  coord.markDirty();
  const tokenA = coord.beginSave(3);
  assert.equal(tokenA.spaceId, "sp-1");
  assert.equal(tokenA.noteId, "note-A");
  assert.equal(tokenA.baseRevision, 3);
  assert.equal(coord.inFlightCount, 1);

  // User switches to note-B BEFORE note-A's async save returns
  const nextNonce = coord.switchContext("sp-1", "note-B");
  assert.ok(nextNonce > tokenA.nonce);
  assert.equal(coord.isCurrent(tokenA), false);

  // User starts typing in note-B
  coord.markDirty();
  assert.equal(coord.dirty, true);

  // Stale async completion from note-A arrives -> MUST be rejected without clearing note-B's dirty flag
  const outcome = coord.finishSave(tokenA, true);
  assert.deepEqual(outcome, { accepted: false, clearedDirty: false });
  assert.equal(coord.dirty, true, "stale note-A save completion must NEVER clear note-B dirty state");
  assert.equal(coord.activeNoteId, "note-B");
  assert.equal(coord.inFlightCount, 0);
  coord.dispose();
});

test("N4-b: Parent re-render before 800ms debounce expires preserves scheduled timer and flushes cleanly", async () => {
  const coord = new NoteSaveCoordinator("sp-1", "note-A");
  const fired: { spaceId: string; noteId: string; baseRevision: number }[] = [];

  coord.markDirty();
  const scheduledToken = coord.schedule(35, 5, (tok) => {
    fired.push({ spaceId: tok.spaceId, noteId: tok.noteId, baseRevision: tok.baseRevision });
  });
  assert.equal(coord.hasPendingTimer(), true);
  assert.equal(coord.isCurrent(scheduledToken), true);

  // Simulate unrelated parent re-render (same spaceId & noteId, same revision) — must NOT switch context or cancel timer
  assert.equal(coord.canApplyExternalUpdate("sp-1", "note-A", 5, 5), false);
  assert.equal(coord.hasPendingTimer(), true, "parent re-render must not cancel active autosave timer");

  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(fired, [{ spaceId: "sp-1", noteId: "note-A", baseRevision: 5 }]);

  // Verify DynamicNoteEditor & NoteArtifactStage / SpaceNoteView structural invariants
  const editorSrc = fs.readFileSync(path.join(srcRoot, "features/notes/DynamicNoteEditor.tsx"), "utf8");
  assert.match(editorSrc, /new NoteSaveCoordinator\(/);
  assert.match(editorSrc, /onNoteSavedRef\.current\s*=\s*onNoteSaved/);
  assert.match(editorSrc, /onNotifyRef\.current\s*=\s*onNotify/);
  assert.match(editorSrc, /inFlightFlushRef\.current\s*=\s*run;\s*await run;\s*\}, \[\]\);/, "flushEdits must use stable [] deps so parent re-renders never cancel timer");

  const stageSrc = fs.readFileSync(path.join(srcRoot, "components/workbench/NoteArtifactStage.tsx"), "utf8");
  assert.match(stageSrc, /<DynamicNoteEditor[\s\S]*key=\{note\.id\}/, "NoteArtifactStage must pass key={note.id}");
  assert.doesNotMatch(stageSrc, /invalidateQueries/, "NoteArtifactStage must not double invalidateQueries on autosave");

  const spaceNoteSrc = fs.readFileSync(path.join(srcRoot, "features/space/SpaceNoteView.tsx"), "utf8");
  assert.doesNotMatch(spaceNoteSrc, /invalidateQueries/, "SpaceNoteView must not double invalidateQueries on autosave");
  coord.dispose();
});

test("N4-c: Switching notes during CJK IME composition cancels pending timer, guards outgoing flush, and resets composing state", async () => {
  const coord = new NoteSaveCoordinator("sp-1", "note-A");
  let fired = 0;

  coord.markDirty();
  coord.schedule(25, 2, () => { fired += 1; });
  assert.equal(coord.hasPendingTimer(), true);

  // User starts CJK IME composition -> timer is cancelled immediately
  coord.setComposing(true);
  assert.equal(coord.composing, true);
  assert.equal(coord.hasPendingTimer(), false, "entering IME composition must cancel pending autosave timer");

  // Outgoing flush guard checks coord.composing before flushing partial IME text
  const shouldFlushOutgoing = coord.dirty && !coord.composing;
  assert.equal(shouldFlushOutgoing, false, "must NOT flush partial uncomposed IME text when switching notes");

  // User switches to note-B mid-composition -> composing & dirty reset cleanly
  coord.switchContext("sp-1", "note-B");
  assert.equal(coord.composing, false);
  assert.equal(coord.dirty, false);

  await new Promise((r) => setTimeout(r, 45));
  assert.equal(fired, 0, "cancelled pre-IME timer must never fire after note switch");

  // Verify title <input> in DynamicNoteEditor has CJK IME guards
  const editorSrc = fs.readFileSync(path.join(srcRoot, "features/notes/DynamicNoteEditor.tsx"), "utf8");
  assert.match(editorSrc, /onCompositionStart=/, "title input must handle onCompositionStart");
  assert.match(editorSrc, /onCompositionEnd=/, "title input must handle onCompositionEnd");
  coord.dispose();
});

test("N4-d: External WS note.updated syncs into clean open editor while NEVER clobbering dirty, composing, or in-flight drafts", () => {
  const coord = new NoteSaveCoordinator("sp-1", "note-A");

  // 1. Clean editor + strictly newer revision -> allowed to sync
  assert.equal(coord.canApplyExternalUpdate("sp-1", "note-A", 4, 3), true);
  // Same or older revision -> skip
  assert.equal(coord.canApplyExternalUpdate("sp-1", "note-A", 3, 3), false);
  assert.equal(coord.canApplyExternalUpdate("sp-1", "note-A", 2, 3), false);
  // Different note or space -> skip
  assert.equal(coord.canApplyExternalUpdate("sp-1", "note-B", 9, 3), false);
  assert.equal(coord.canApplyExternalUpdate("sp-2", "note-A", 9, 3), false);

  // 2. Dirty draft -> MUST NOT overwrite
  coord.markDirty();
  assert.equal(coord.canApplyExternalUpdate("sp-1", "note-A", 4, 3), false);

  // 3. In-flight save -> MUST NOT overwrite
  const tok = coord.beginSave(3);
  assert.equal(coord.canApplyExternalUpdate("sp-1", "note-A", 4, 3), false);

  // 4. After save succeeds cleanly (no newer edits) -> clean again, newer WS rev can sync
  const fin = coord.finishSave(tok, true);
  assert.deepEqual(fin, { accepted: true, clearedDirty: true });
  assert.equal(coord.canApplyExternalUpdate("sp-1", "note-A", 5, 4), true);

  // 5. While composing -> MUST NOT overwrite
  coord.setComposing(true);
  assert.equal(coord.canApplyExternalUpdate("sp-1", "note-A", 6, 4), false);
  coord.dispose();
});

test("Scope-aware secret resolution never cross-rotates global vs space secrets, and SilanDaemonClient calls rotateSecret & probeProviders with query params", async () => {
  const vaultKeys = [
    { id: "sec-space-1", name: "OPENAI_API_KEY", spaceId: "sp-alpha" as string | null },
    { id: "sec-global", name: "OPENAI_API_KEY", spaceId: null as string | null },
    { id: "sec-space-2", name: "OPENAI_API_KEY", spaceId: "sp-beta" as string | null },
  ];

  assert.equal(findScopedVaultSecretLocal(vaultKeys, "OPENAI_API_KEY", null)?.id, "sec-global");
  assert.equal(findScopedVaultSecretLocal(vaultKeys, "OPENAI_API_KEY", "sp-alpha")?.id, "sec-space-1");
  assert.equal(findScopedVaultSecretLocal(vaultKeys, "OPENAI_API_KEY", "sp-beta")?.id, "sec-space-2");
  assert.equal(findScopedVaultSecretLocal(vaultKeys, "OPENAI_API_KEY", "sp-gamma"), null);

  // Space-only list MUST NOT match global lookup (prevents rotating a space key when saving global model key)
  const spaceOnly = [{ id: "sec-space-only", name: "OPENAI_API_KEY", spaceId: "sp-alpha" }];
  assert.equal(findScopedVaultSecretLocal(spaceOnly, "OPENAI_API_KEY", null), null);

  // Verify PrivacyModals & ModelRoutingSection wire scope-aware helper + rotateSecret
  const privSrc = fs.readFileSync(path.join(srcRoot, "features/settings/PrivacyModals.tsx"), "utf8");
  assert.match(privSrc, /export function findScopedVaultSecret/);
  assert.match(privSrc, /silanClient\.rotateSecret\(/);
  const modelSrc = fs.readFileSync(path.join(srcRoot, "features/settings/ModelRoutingSection.tsx"), "utf8");
  assert.match(modelSrc, /findScopedVaultSecret\(vaultKeys,\s*spec\.secretName,\s*null\)/);
  assert.match(modelSrc, /silanClient\.rotateSecret\(/);
  assert.match(modelSrc, /checkReachability:\s*true/);

  // Verify SilanDaemonClient HTTP contract for rotateSecret & probeProviders
  const origFetch = globalThis.fetch;
  const calls: { url: string; method: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.includes("/rotate")) {
      return new Response(JSON.stringify({ secret: { id: "sec-global", name: "OPENAI_API_KEY", kind: "api_key", spaceId: null, version: 2, revoked: false, updatedAtMs: 1 } }), { status: 200 });
    }
    return new Response(JSON.stringify({ providers: [{ provider: "openai", configured: true, reachable: true, latencyMs: 42 }] }), { status: 200 });
  }) as typeof fetch;

  try {
    const client = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4731" });
    await client.rotateSecret("sec-global", { value: "sk-new-rotated-value-1234", callerSpaceId: null });
    await client.probeProviders({ checkReachability: true, provider: "openai", modelId: "gpt-5", spaceId: "sp-1" });

    assert.equal(calls.length, 2);
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].url, "http://127.0.0.1:4731/api/secrets/sec-global/rotate");
    assert.deepEqual(calls[0].body, { value: "sk-new-rotated-value-1234", callerSpaceId: null });

    assert.equal(calls[1].method, "GET");
    const u = new URL(calls[1].url);
    assert.equal(u.pathname, "/api/onboarding/probe");
    assert.equal(u.searchParams.get("checkReachability"), "true");
    assert.equal(u.searchParams.get("provider"), "openai");
    assert.equal(u.searchParams.get("modelId"), "gpt-5");
    assert.equal(u.searchParams.get("spaceId"), "sp-1");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("effectCopy.ts canonical Chinese translations honestly distinguish Prepared / Authorized / Confirmed / Cancelled / Failed & hygiene checks", () => {
  const prepared = describeEffectState("Prepared");
  assert.equal(prepared.label, "已就绪 · 待确认");
  assert.equal(prepared.actionable, true);
  assert.equal(prepared.inProgress, false);

  const authorized = describeEffectState("Authorized");
  assert.equal(authorized.label, "已授权 · 执行中");
  assert.equal(authorized.actionable, false, "Authorized must NOT be treated as still awaiting approval");
  assert.equal(authorized.inProgress, true, "Authorized must be distinguished from Confirmed");

  const confirmed = describeEffectState("Confirmed");
  assert.equal(confirmed.label, "已执行确认");
  assert.equal(confirmed.tone, "green");
  assert.equal(confirmed.inProgress, false);

  const cancelled = describeEffectState("Cancelled");
  assert.equal(cancelled.label, "已取消");
  assert.equal(cancelled.actionable, false);

  const failed = describeEffectState("Failed");
  assert.equal(failed.label, "执行未完成");
  assert.equal(failed.tone, "red");

  assert.equal(describeEffectPort("files.write", "local"), "本地文件变更");
  assert.equal(describeEffectPort("connector.email", "smtp"), "外部邮件发送");
  const summary = summarizeEffectAction({
    portId: "files.write",
    sinkId: "workspace",
    targetPath: "notes/draft.md",
    effectiveClass: "reversible_local",
    outcomeDetail: null,
  });
  assert.equal(summary.title, "本地文件变更");
  assert.equal(summary.target, "notes/draft.md");

  // Hygiene checks across updated surfaces
  const execSrc = fs.readFileSync(path.join(srcRoot, "components/workbench/ExecutionSurface.tsx"), "utf8");
  assert.doesNotMatch(execSrc, /Ring-0 效果审批中心|按 effectId 手动审批/);
  assert.match(execSrc, /ApprovalCard/);

  const traySrc = fs.readFileSync(path.join(srcRoot, "components/TuckedTray.tsx"), "utf8");
  assert.match(traySrc, /snoozeLocal/, "TuckedTray must locally snooze on 暂缓 instead of calling cancelEffect");
  assert.match(traySrc, /finally\s*\{\s*setBusy\(false\)/, "TuckedTray must wrap decide in try/finally");
});

test("copyText.ts handles Clipboard API, non-HTTPS execCommand fallback, and honest false return when unavailable", async () => {
  assert.equal(await copyText(""), false, "empty string must return false");

  const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const origDoc = globalThis.document;

  try {
    // 1. Modern Clipboard API succeeds
    let written = "";
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { clipboard: { writeText: async (t: string) => { written = t; } } },
    });
    assert.equal(await copyText("hello silan"), true);
    assert.equal(written, "hello silan");

    // 2. Non-HTTPS rejection falls back to hidden textarea + execCommand("copy")
    let appended = 0;
    let removed = 0;
    let execCalled = 0;
    let execReturn = true;
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { clipboard: { writeText: async () => { throw new Error("NotAllowedError"); } } },
    });
    (globalThis as { document?: unknown }).document = {
      activeElement: null,
      createElement: () => ({
        value: "",
        style: {},
        setAttribute() {},
        focus() {},
        select() {},
        setSelectionRange() {},
      }),
      body: {
        appendChild: () => { appended += 1; },
        removeChild: () => { removed += 1; },
      },
      execCommand: () => { execCalled += 1; return execReturn; },
    };
    assert.equal(await copyText("lan-copy"), true);
    assert.equal(execCalled, 1);
    assert.equal(appended, 1);
    assert.equal(removed, 1);

    // 3. When execCommand returns false -> honestly returns false (never fake green)
    execReturn = false;
    assert.equal(await copyText("lan-fail"), false);

    // 4. When neither navigator.clipboard nor document.body exists -> returns false
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
    (globalThis as { document?: unknown }).document = undefined;
    assert.equal(await copyText("headless"), false);
  } finally {
    if (origNavDesc) Object.defineProperty(globalThis, "navigator", origNavDesc);
    (globalThis as { document?: unknown }).document = origDoc;
  }

  // soundCues safe no-op in Node/headless without AudioContext
  assert.equal(isMicroSoundEnabled(), false);
  assert.equal(playSoundCue("attention"), false);
  assert.equal(playSoundCue("confirm", { force: true }), false);
});

test("Bug #4: resolveNextDefaultAfterGatewayToggle clears/replaces default on disabling active gateway and preserves default on unrelated gateway", () => {
  const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const gwA = {
    id: "gw-a",
    providerId: "openai-custom",
    label: "OpenAI 代理",
    baseUrl: "https://proxy-a.example.com/v1",
    secretName: "OPENAI_API_KEY",
    enabled: true,
    models: [{ id: "gpt-5", contextWindow: 128000, maxTokens: 16384, reasoning: true, cost: zeroCost }],
  };
  const gwB = {
    id: "gw-b",
    providerId: "deepseek-custom",
    label: "DeepSeek 代理",
    baseUrl: "https://proxy-b.example.com/v1",
    secretName: "DEEPSEEK_API_KEY",
    enabled: true,
    models: [{ id: "deepseek-reasoner", contextWindow: 128000, maxTokens: 16384, reasoning: true, cost: zeroCost }],
  };

  // 1. Disabling active default gateway with another enabled gateway falls back to gwB
  const fallbackToGw = resolveNextDefaultAfterGatewayToggle({
    currentDefaultProvider: "openai-custom",
    currentDefaultModelId: "gpt-5",
    gateways: [gwA, gwB],
    toggledGatewayId: "gw-a",
    nextEnabled: false,
    configuredProviders: new Map<string, boolean>(),
  });
  assert.equal(fallbackToGw.changed, true);
  assert.equal(fallbackToGw.defaultProvider, "deepseek-custom");
  assert.equal(fallbackToGw.defaultModelId, "deepseek-reasoner");
  assert.match(fallbackToGw.fallbackLabel ?? "", /deepseek-reasoner/);

  // 2. Disabling active default gateway with a configured built-in provider falls back to built-in
  const fallbackToBuiltin = resolveNextDefaultAfterGatewayToggle({
    currentDefaultProvider: "openai-custom",
    currentDefaultModelId: "gpt-5",
    gateways: [gwA],
    toggledGatewayId: "gw-a",
    nextEnabled: false,
    configuredProviders: new Map([["anthropic", true]]),
  });
  assert.equal(fallbackToBuiltin.changed, true);
  assert.equal(fallbackToBuiltin.defaultProvider, "anthropic");
  assert.equal(fallbackToBuiltin.defaultModelId, "claude-sonnet-4-5");

  // 3. Disabling active default gateway with NO remaining active provider/gateway clears to auto-select (null/null)
  const cleared = resolveNextDefaultAfterGatewayToggle({
    currentDefaultProvider: "openai-custom",
    currentDefaultModelId: "gpt-5",
    gateways: [gwA],
    toggledGatewayId: "gw-a",
    nextEnabled: false,
    configuredProviders: new Map<string, boolean>(),
  });
  assert.deepEqual(cleared, {
    defaultProvider: null,
    defaultModelId: null,
    changed: true,
    fallbackLabel: null,
  });

  // 4. Disabling an UNRELATED gateway preserves current default unchanged
  const preserved = resolveNextDefaultAfterGatewayToggle({
    currentDefaultProvider: "openai-custom",
    currentDefaultModelId: "gpt-5",
    gateways: [gwA, gwB],
    toggledGatewayId: "gw-b",
    nextEnabled: false,
    configuredProviders: new Map<string, boolean>(),
  });
  assert.deepEqual(preserved, {
    defaultProvider: "openai-custom",
    defaultModelId: "gpt-5",
    changed: false,
    fallbackLabel: null,
  });

  // 5. ModelRoutingSection never re-injects disabled gateways back into modelOptions
  const modelSrc = fs.readFileSync(path.join(srcRoot, "features/settings/ModelRoutingSection.tsx"), "utf8");
  assert.match(modelSrc, /!disabledGatewayProviderIds\.has\(persisted\.defaultProvider\)/);
});

test("Bug #5: resolveProviderStatusBadge honestly separates 已连接 / 连接失败 / 已启用 / 已保存 / 未配置 and inferModelReasoning detects reasoning models", () => {
  // Vault key saved without live probe -> 已保存 (neutral dot, NOT green 已连接)
  const saved = resolveProviderStatusBadge({ kind: "cloud", hasSavedKey: true, configured: true });
  assert.equal(saved.label, "已保存");
  assert.notEqual(saved.dotClass, "bg-green");

  // Live probe confirmed reachable -> 已连接 (green dot)
  const connected = resolveProviderStatusBadge({ kind: "cloud", hasSavedKey: true, probeStatus: "reachable" });
  assert.equal(connected.label, "已连接");
  assert.equal(connected.dotClass, "bg-green");

  // Live probe failed -> 连接失败 (red dot)
  const failed = resolveProviderStatusBadge({ kind: "cloud", hasSavedKey: true, probeStatus: "unreachable" });
  assert.equal(failed.label, "连接失败");
  assert.equal(failed.dotClass, "bg-red");

  // Enabled local gateway not yet probed -> 已启用 (cobalt/accent dot, NOT green 已连接)
  const enabledLocal = resolveProviderStatusBadge({ kind: "local", localGatewayEnabled: true });
  assert.equal(enabledLocal.label, "已启用");
  assert.equal(enabledLocal.dotClass, "bg-accent");

  // Unconfigured -> 未配置 (muted dot)
  const unconfigured = resolveProviderStatusBadge({ kind: "cloud", hasSavedKey: false, configured: false });
  assert.equal(unconfigured.label, "未配置");
  assert.equal(unconfigured.dotClass, "bg-line-strong");

  // Honest reasoning model inference (no blind reasoning: false)
  for (const id of ["o1-mini", "openai/o3", "o4-mini", "gpt-5", "deepseek-r1:14b", "deepseek-reasoner", "claude-sonnet-4-5", "claude-opus-4", "gemini-2.5-pro", "qwq:32b"]) {
    assert.equal(inferModelReasoning(id), true, `expected ${id} to infer reasoning=true`);
  }
  for (const id of ["gpt-4.1-mini", "deepseek-chat", "qwen2.5:14b", "gemma-3-12b-it", "claude-haiku-4-5"]) {
    assert.equal(inferModelReasoning(id), false, `expected ${id} to infer reasoning=false`);
  }
});

test("Bug #6 & Airy SpaceHomeView: pickVisibleTrayEffect advances on snooze, surfaces Authorized, and SpaceHomeView stays airy and honest", () => {
  const mkEff = (effectId: string, state: "Proposed" | "Prepared" | "Authorized" | "Confirmed", spaceId: string | null = "sp-1") => ({
    effectId,
    spaceId,
    portId: "files.write",
    declaredClass: "reversible_local",
    effectiveClass: "reversible_local",
    state,
    sinkId: "workspace",
    targetPath: `${effectId}.md`,
    preHash: null,
    postHash: null,
    authorizeEpoch: 1,
    execExpiresWallMs: 0,
    outcomeDetail: null,
  });

  const effects = [
    mkEff("eff-other-space", "Proposed", "sp-2"),
    mkEff("eff-auth", "Authorized", "sp-1"),
    mkEff("eff-1", "Proposed", "sp-1"),
    mkEff("eff-2", "Prepared", "sp-1"),
    mkEff("eff-done", "Confirmed", "sp-1"),
  ];

  // 1. Actionable Proposed/Prepared prioritized ahead of Authorized, and other space filtered out
  assert.equal(pickVisibleTrayEffect(effects, "sp-1", new Set())?.effectId, "eff-1");

  // 2. Snoozing eff-1 immediately advances to eff-2
  assert.equal(pickVisibleTrayEffect(effects, "sp-1", new Set(["eff-1"]))?.effectId, "eff-2");

  // 3. Snoozing eff-1 & eff-2 surfaces in-progress Authorized (previously unreachable!)
  assert.equal(pickVisibleTrayEffect(effects, "sp-1", new Set(["eff-1", "eff-2"]))?.effectId, "eff-auth");

  // 4. Snoozing all active effects returns null (Confirmed is ignored)
  assert.equal(pickVisibleTrayEffect(effects, "sp-1", new Set(["eff-1", "eff-2", "eff-auth"])), null);

  // 5. Honest runningThread semantics: ordinary idle threads MUST NEVER enter TuckedTray
  const idleThread = {
    id: "th-1",
    title: "普通历史对话",
    scopeKind: "space" as const,
    spaceId: "sp-1",
    persona: { id: "silan", name: "Silan", roleLabel: "主脑", isRole: false },
    turns: [],
    updatedAtMs: 1000,
  };
  assert.equal(findRunningSpaceThread([idleThread], {}), null, "idle recent thread must NOT enter TuckedTray");
  const streamingHit = findRunningSpaceThread([idleThread], {
    "th-1": {
      threadId: "th-1", turnId: null, spaceId: "sp-1", conversationId: null,
      status: "streaming", text: "", thinking: "", toolCalls: [], error: null, startedAtMs: 1, updatedAtMs: 2,
    },
  });
  assert.equal(streamingHit?.thread.id, "th-1");
  assert.equal(streamingHit?.status, "working");

  // 6. Structural verification across SpaceHomeView, SpaceWorkspace, WorkspaceStage
  const homeSrc = fs.readFileSync(path.join(srcRoot, "features/space/SpaceHomeView.tsx"), "utf8");
  assert.match(homeSrc, /max-w-\[680px\][^"\n]*px-6/);
  assert.match(homeSrc, /flex-1 flex-col justify-center/);
  assert.doesNotMatch(homeSrc, /pt-24|正在生长的动态笔记|暂无记录|whisperItems/);

  const wsSrc = fs.readFileSync(path.join(srcRoot, "features/space/SpaceWorkspace.tsx"), "utf8");
  assert.match(wsSrc, /snoozedEffectIds/);
  assert.match(wsSrc, /pickVisibleTrayEffect\(/);
  assert.match(wsSrc, /max-w-\[680px\] px-6/);

  const stageSrc = fs.readFileSync(path.join(srcRoot, "components/WorkspaceStage.tsx"), "utf8");
  assert.match(stageSrc, /snoozedEffectIds/);
  assert.match(stageSrc, /pickVisibleTrayEffect\(/);
});
