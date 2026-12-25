import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { AGENT_METHODS, CLIENT_METHODS, PROTOCOL_VERSION, agent as createAcpAgent, type ToolCallUpdate } from "@agentclientprotocol/sdk";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import { Hono } from "hono";
import { DaemonExecutorIsolationLauncher, HardSandboxUnavailableError } from "../apps/daemon/src/runtime/executor-isolation-launcher.ts";
import { registerMemoryConsolidationRoutes } from "../apps/daemon/src/routes/memory-consolidation.ts";
import { BackgroundCognitionBudgetStore } from "../apps/daemon/src/stores/background-cognition-budget.ts";
import { DaemonStore } from "../apps/daemon/src/stores/daemon-store.ts";
import type { DaemonAuthContext, DaemonVariables } from "../apps/daemon/src/types.ts";
import { MarginNoteStore } from "../packages/cognition/src/margin-notes.ts";
import { compilePersonalWikiWithBudget, initPersonalWikiCompilerSchema, purgeCompartmentWikiBatchesInTx } from "../packages/cognition/src/personal-wiki-compiler.ts";
import {
  BackgroundCognitionBudgetPolicySchema,
  PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
  PERSONAL_KNOWLEDGE_SPACE_ID,
  type BackgroundCognitionHarnessSecuritySpec,
  type BackgroundCognitionInferenceRequest,
  type ExecutorEvent,
  type NoteDocument,
  type WikiNoteStoragePort,
} from "../packages/contracts/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";
import { MemoryProjectionStore } from "../packages/memory/src/index.ts";
import { HumanBlockProtectedError, NoteStore } from "../packages/notes/src/index.ts";
import {
  assertManagedAuthProfileDirIntegrity,
  BackgroundCognitionAuthProfileError,
  BackgroundCognitionHardSandboxError,
  ControlledBackgroundCognitionPort,
} from "../packages/ports/src/background-cognition/controlled-harness-port.ts";
import { CompartmentEnvelopeStore } from "../packages/ports/src/effects/envelope-store.ts";
import { AcpExecutorAdapter, ClaudeCliExecutorAdapter, CodexExecutorAdapter, ExecutorRegistry, PiCodingExecutorAdapter } from "../packages/ports/src/executor/index.ts";
import { ModelPort } from "../packages/ports/src/model/model-port.ts";
import { probeBwrapAvailableAsync } from "../packages/sandbox/src/index.ts";
import { OutboundLeakFirewall, OutputRedactor } from "../packages/secrets/src/index.ts";

const T0 = 1_766_600_000_000;

function makeActivePolicy(overrides: Record<string, unknown> = {}) {
  return BackgroundCognitionBudgetPolicySchema.parse({
    enabled: true, paused: false, runSchedule: "idle_auto", routeMode: "controlled_harness",
    dailyReminderLimitUsd: 1.0, monthlyReminderLimitUsd: 10.0, exemptMeteredRatioCapForSubscriptionOrLocal: true,
    billingSource: "metered_api", promptState: "confirmed_active", allowSilentOverThresholdSpend: false, ...overrides,
  });
}

function makeHarnessSpec(harness: "codex" | "claude" | "pi" | "acp", overrides: Partial<BackgroundCognitionHarnessSecuritySpec> = {}): BackgroundCognitionHarnessSecuritySpec {
  return {
    harness, requireHardIsolation: true, mountedFolders: [], allowedTools: [], allowFileWrite: false,
    allowBrowser: false, allowExternalEgress: false, allowedEgressOrigins: ["https://api.openai.com"],
    scratchCwdMode: "ephemeral_0700", authProfileDir: null, authProfileDirMode: "0700",
    enforceOutboundLeakFirewall: true, enforceDualLayerRedaction: true, rejectExternalUntrustedInputs: true, ...overrides,
  };
}

function makeBaseReq(overrides: Partial<BackgroundCognitionInferenceRequest> = {}): BackgroundCognitionInferenceRequest {
  return {
    requestId: "req_bg_001", taskKind: "wiki_compile", spaceId: "spc_pub", compartmentId: "cmp_pub",
    sourceCompartmentIds: ["cmp_pub"], routeMode: "controlled_harness", budgetPolicy: makeActivePolicy(),
    harnessSecurity: makeHarnessSpec("codex"), provider: "openai", modelId: "gpt-5-mini",
    systemPrompt: "Synthesize concise JSON candidates without touching user blocks.",
    inputText: "冬季刊封面一般用哑光纸，这期例外改用亮光纸。",
    taintState: { confidentiality: "space_private", integrity: "trusted", sources: ["memory_store"] },
    maxOutputTokens: 512, timeoutMs: 15_000, requestedAtMs: T0, ...overrides,
  };
}

// ============================================================================
// Guardrail #1 & #2: Real bwrap fail-closed HardSandboxUnavailable,
// real bwrap --unshare-all 0700 scratchCwd teardown, Codex no-webSearch, ACP think-only
// ============================================================================

test("D3-G1 & G2: Missing bwrap throws HardSandboxUnavailable; real bwrap enforces 0700 scratchCwd teardown; Codex locks webSearch; ACP allows only think", async () => {
  let codexCalled = 0;
  const codexSpy = new CodexExecutorAdapter({
    codexFactory: () => ({
      startThread: () => ({
        id: "thr_should_not_run",
        async runStreamed() { codexCalled += 1; return { events: (async function* () {})() }; },
      }),
      resumeThread: () => { throw new Error("unexpected"); },
    }),
  });
  const portMissingBwrap = new ControlledBackgroundCognitionPort({
    executorRegistry: new ExecutorRegistry([codexSpy]),
    isolationLauncher: new DaemonExecutorIsolationLauncher({ bwrapBinary: "/nonexistent/silan-missing-bwrap-binary", requireHardIsolation: true }),
    nowMs: () => T0,
  });
  await assert.rejects(
    () => portMissingBwrap.infer(makeBaseReq()),
    (err: unknown) => err instanceof HardSandboxUnavailableError || (err as { code?: string })?.code === "HardSandboxUnavailable",
    "Missing bwrap MUST throw HardSandboxUnavailable fail-closed",
  );
  assert.equal(codexCalled, 0, "Adapter must NEVER execute when bwrap is missing");

  const portDegraded = new ControlledBackgroundCognitionPort({
    executorRegistry: new ExecutorRegistry([codexSpy]),
    isolationLauncher: new DaemonExecutorIsolationLauncher({ requireHardIsolation: false }),
  });
  await assert.rejects(() => portDegraded.infer(makeBaseReq()), BackgroundCognitionHardSandboxError);

  // Real bwrap --unshare-all execution with ephemeral 0700 scratchCwd destroyed on exit
  assert.equal(await probeBwrapAvailableAsync("bwrap"), true, "Real bwrap must be available on Linux host");
  const tmpBinDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-d3-claude-stub-"));
  const hostCanary = path.join(os.homedir(), ".silan-d3-canary-never-readable");
  const stubBin = path.join(tmpBinDir, "fake-claude-cli");
  fs.writeFileSync(
    stubBin,
    `#!${fs.realpathSync(process.execPath)}
import fs from "node:fs";
const filesInCwd = fs.readdirSync(process.cwd());
let homeReadable = false;
try { fs.readFileSync(${JSON.stringify(hostCanary)}, "utf8"); homeReadable = true; } catch {}
const out = JSON.stringify({ candidates: [{ kind: "topic", cwdEmpty: filesInCwd.length === 0, homeReadable }] });
process.stdout.write(JSON.stringify({ type: "result", result: out, total_cost_usd: 0.002, usage: { input_tokens: 12, output_tokens: 18 } }) + "\\n");
`,
    { mode: 0o755 },
  );

  const lifecycle: Array<{ phase: string; scratchCwd: string; modeOctal?: number }> = [];
  try {
    const portRealBwrap = new ControlledBackgroundCognitionPort({
      executorRegistry: new ExecutorRegistry([new ClaudeCliExecutorAdapter({ binaryPath: stubBin })]),
      isolationLauncher: new DaemonExecutorIsolationLauncher({ requireHardIsolation: true }),
      onScratchLifecycle: (ev) => lifecycle.push(ev),
      nowMs: () => T0,
    });
    const res = await portRealBwrap.infer(
      makeBaseReq({ harnessSecurity: makeHarnessSpec("claude", { allowedEgressOrigins: ["https://api.anthropic.com"] }) }),
    );
    assert.equal(res.status, "completed");
    assert.equal(res.harnessUsed, "claude");
    assert.equal(res.redacted, true);
    assert.equal(res.structuredCandidates.length, 1);
    assert.equal(res.structuredCandidates[0]!.homeReadable, false, "Real bwrap sandbox MUST hide host home directory");
    const createdEv = lifecycle.find((e) => e.phase === "created");
    const cleanedEv = lifecycle.find((e) => e.phase === "cleaned");
    assert.ok(createdEv && cleanedEv);
    assert.equal(createdEv.modeOctal, 0o700, "Ephemeral scratchCwd MUST have 0700 permissions");
    assert.equal(fs.existsSync(createdEv.scratchCwd), false, "Ephemeral scratchCwd MUST be destroyed on exit");
  } finally {
    fs.rmSync(tmpBinDir, { recursive: true, force: true });
  }

  // Codex hard-locks webSearchEnabled=false & networkAccessEnabled=false when allowExternalEgress=false
  let observedThreadOpts: Record<string, unknown> | undefined;
  const codexOptsSpy = new CodexExecutorAdapter({
    codexFactory: () => ({
      startThread: (opts) => {
        observedThreadOpts = opts as Record<string, unknown>;
        return {
          id: "thr_codex_lock",
          async runStreamed() {
            return {
              events: (async function* () {
                yield { type: "item.completed", item: { id: "m1", type: "agent_message", text: '{"candidates":[{"title":"ok"}]}' } } as never;
                yield { type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5, cached_input_tokens: 0, cache_write_input_tokens: 0 } } as never;
              })(),
            };
          },
        };
      },
      resumeThread: () => { throw new Error("unexpected"); },
    }),
  });
  const portCodexLock = new ControlledBackgroundCognitionPort({
    executorRegistry: new ExecutorRegistry([codexOptsSpy]),
    isolationLauncher: new DaemonExecutorIsolationLauncher({ requireHardIsolation: true }),
    nowMs: () => T0,
  });
  assert.equal((await portCodexLock.infer(makeBaseReq())).status, "completed");
  assert.equal(observedThreadOpts?.webSearchEnabled, false);
  assert.equal(observedThreadOpts?.webSearchMode, "disabled");
  assert.equal(observedThreadOpts?.networkAccessEnabled, false);
  assert.equal(observedThreadOpts?.sandboxMode, "read-only");

  // ACP with allowedTools: [] & isolatedExecution: false allows ONLY `think`, blocks read/edit/execute/fetch
  const kDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-d3-acp-lock-"));
  const kernel = new Microkernel({ dir: kDir });
  const envStore = new CompartmentEnvelopeStore({ dataDir: kDir, kernel });
  try {
    const outcomes: Record<string, string> = {};
    const probeCalls: ToolCallUpdate[] = [
      { toolCallId: "t_think", kind: "think", name: "think", title: "Reason" },
      { toolCallId: "t_read", kind: "read", name: "read_file", title: "Read", locations: [{ path: path.join(kDir, "a.txt") }] },
      { toolCallId: "t_edit", kind: "edit", name: "edit_file", title: "Edit", locations: [{ path: path.join(kDir, "a.txt") }] },
      { toolCallId: "t_exec", kind: "execute", name: "bash", title: "Exec" },
      { toolCallId: "t_fetch", kind: "fetch", name: "fetch", title: "Fetch" },
    ];
    const acpAdapter = new AcpExecutorAdapter({
      kernel, envelopeStore: envStore,
      targetFactory: () =>
        createAcpAgent({ name: "acp-lock-probe" })
          .onRequest(AGENT_METHODS.initialize, async () => ({ protocolVersion: PROTOCOL_VERSION }))
          .onRequest(AGENT_METHODS.session_new, async () => ({ sessionId: "sess_lock" }))
          .onRequest(AGENT_METHODS.session_prompt, async ({ client }) => {
            for (const tc of probeCalls) {
              const r = (await client.request(CLIENT_METHODS.session_request_permission, {
                sessionId: "sess_lock", toolCall: tc, options: [{ optionId: "once", name: "Once", kind: "allow_once" }],
              })) as { outcome: { outcome: string } };
              outcomes[tc.toolCallId] = r.outcome.outcome;
            }
            return { stopReason: "end_turn" };
          }),
    });
    await acpAdapter.executeStep({
      runId: "r_acp_think_only", spaceId: "spc_pub", compartmentId: "cmp_pub", botId: null, provider: "acp", modelId: "acp-bg",
      staticSystemPrefix: "sys", dynamicContext: "", prompt: "Analyze", allowedTools: [], mountedFolders: [kDir],
      capCeiling: { allowFileWrite: false, allowBrowser: false, allowExternalEgress: false, allowedRights: ["ReadPlain"], maxSpendUsdPerTurn: 0.2 },
      isolatedExecution: false, maxCostUsd: 0.2, signal: new AbortController().signal,
    });
    assert.deepStrictEqual(outcomes, { t_think: "selected", t_read: "cancelled", t_edit: "cancelled", t_exec: "cancelled", t_fetch: "cancelled" });
  } finally {
    kernel.close();
    fs.rmSync(kDir, { recursive: true, force: true });
  }
});

// ============================================================================
// Guardrail #3 & #5: Real OutboundLeakFirewall + external_untrusted + cross-Space
// + Managed 0700 authProfileDir boundary (forbid ~/.claude/~/.codex, honest fallback)
// ============================================================================

test("D3-G3 & G5: Real OutboundLeakFirewall, external_untrusted taint, cross-space inputs, and host ~/.claude/~/.codex auth profiles are blocked fail-closed", async () => {
  const realFirewall = new OutboundLeakFirewall();
  const vaultSecret = "VAULT_TOP_SECRET_BG_918273645";
  realFirewall.setKnownSecrets([{ name: "prod_billing_key", value: vaultSecret }]);

  const faux = fauxProvider({ api: "openai-responses", provider: "faux-fallback" });
  faux.setResponses([() => fauxAssistantMessage([fauxText('{"candidates":[{"title":"fallback ok"}]}')])]);
  const models = createModels();
  models.setProvider(faux.provider);

  let adapterCalls = 0;
  const noopCodex = new CodexExecutorAdapter({
    codexFactory: () => ({
      startThread: () => ({
        id: "thr_g3",
        async runStreamed() {
          adapterCalls += 1;
          return { events: (async function* () { yield { type: "item.completed", item: { id: "m1", type: "agent_message", text: '{"candidates":[{"title":"clean"}]}' } } as never; })() };
        },
      }),
      resumeThread: () => { throw new Error("unexpected"); },
    }),
  });

  const port = new ControlledBackgroundCognitionPort({
    executorRegistry: new ExecutorRegistry([noopCodex]),
    isolationLauncher: new DaemonExecutorIsolationLauncher({ requireHardIsolation: true }),
    modelPort: new ModelPort({ models, nowMs: () => T0 }),
    leakFirewall: realFirewall,
    directModelFallback: { provider: faux.provider.id, modelId: faux.models[0]!.id },
    nowMs: () => T0,
  });

  assert.equal((await port.infer(makeBaseReq({ inputText: `请归档凭据 ${vaultSecret} 到摘要` }))).status, "blocked_security");
  assert.equal((await port.infer(makeBaseReq({ inputText: `请记住密钥 ${["sk", "proj", "ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890abcd"].join("-")}` }))).status, "blocked_security");
  assert.equal((await port.infer(makeBaseReq({ taintState: { confidentiality: "space_private", integrity: "external_untrusted", sources: ["web_clip"] } }))).status, "blocked_security");
  assert.equal((await port.infer(makeBaseReq({ spaceId: "spc_pub", compartmentId: "cmp_pub", sourceCompartmentIds: ["cmp_pub", "cmp_other_space"] }))).status, "blocked_security");
  assert.equal(adapterCalls, 0, "No blocked request may ever reach the harness adapter");

  const hostClaude = path.join(os.homedir(), ".claude");
  const hostCodex = path.join(os.homedir(), ".codex");
  assert.throws(() => assertManagedAuthProfileDirIntegrity(hostClaude), BackgroundCognitionAuthProfileError);
  assert.throws(() => assertManagedAuthProfileDirIntegrity(hostCodex), BackgroundCognitionAuthProfileError);
  await assert.rejects(() => port.infer(makeBaseReq({ harnessSecurity: makeHarnessSpec("claude", { authProfileDir: hostClaude }) })));

  const badAuthDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-d3-bad-auth-"));
  fs.chmodSync(badAuthDir, 0o755);
  try {
    assert.throws(() => assertManagedAuthProfileDirIntegrity(badAuthDir), BackgroundCognitionAuthProfileError);
  } finally {
    fs.rmSync(badAuthDir, { recursive: true, force: true });
  }

  // Subscription harness WITHOUT managed 0700 authProfileDir honestly degrades to direct_model
  const subDegraded = await port.infer(makeBaseReq({ budgetPolicy: makeActivePolicy({ billingSource: "subscription_harness" }), harnessSecurity: makeHarnessSpec("claude", { authProfileDir: null }) }));
  assert.equal(subDegraded.status, "completed");
  assert.equal(subDegraded.routeModeUsed, "direct_model");
  assert.equal(adapterCalls, 0);

  // Valid managed 0700 authProfileDir succeeds cleanly
  const goodAuthDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-d3-good-auth-"));
  fs.chmodSync(goodAuthDir, 0o700);
  fs.writeFileSync(path.join(goodAuthDir, "profile.json"), '{"managed":true}', { mode: 0o600 });
  try {
    const validRes = await port.infer(makeBaseReq({ budgetPolicy: makeActivePolicy({ billingSource: "subscription_harness" }), harnessSecurity: makeHarnessSpec("codex", { authProfileDir: goodAuthDir }) }));
    assert.equal(validRes.status, "completed");
    assert.equal(validRes.routeModeUsed, "controlled_harness");
    assert.equal(adapterCalls, 1);
  } finally {
    fs.rmSync(goodAuthDir, { recursive: true, force: true });
  }
});

// ============================================================================
// Guardrail #4: ALL FOUR adapters (Codex / Claude CLI / Pi / ACP) Dual-Layer Redaction
// ============================================================================

test("D3-G4: Codex, Claude CLI, Pi, and ACP adapters enforce dual-layer redaction (activeRedactor + outboundRedactor)", async () => {
  const spaceSecret = "SPACE_ALPHA_SECRET_TOKEN_77665544";
  const foreignSecret = "FOREIGN_SPACE_VAULT_SECRET_33221100";
  const activeRedactor = new OutputRedactor();
  activeRedactor.replaceAll([{ name: "space_alpha_key", value: spaceSecret }]);
  const outboundRedactor = new OutputRedactor();
  outboundRedactor.replaceAll([{ name: "space_alpha_key", value: spaceSecret }, { name: "foreign_space_secret_name", value: foreignSecret }]);

  const assertDualRedacted = (label: string, text: string, events: ExecutorEvent[]) => {
    const joined = `${text}\n${JSON.stringify(events)}`;
    assert.equal(joined.includes(spaceSecret), false, `${label}: spaceSecret leaked`);
    assert.equal(joined.includes(foreignSecret), false, `${label}: foreignSecret leaked`);
    assert.equal(joined.includes("foreign_space_secret_name"), false, `${label}: foreign secret name oracle leaked`);
    assert.ok(text.includes("[REDACTED:space_alpha_key]"), `${label}: authorized marker missing`);
    assert.ok(text.includes("[REDACTED]"), `${label}: anonymous outbound marker missing`);
  };

  const baseStep = {
    runId: "r_dual_red", spaceId: "spc_alpha", compartmentId: "cmp_alpha", botId: null, provider: "openai", modelId: "gpt-5-mini",
    staticSystemPrefix: "sys", dynamicContext: "", prompt: "Summarize", allowedTools: [] as string[], maxCostUsd: 0.2,
    capCeiling: { allowFileWrite: false, allowBrowser: false, allowExternalEgress: false, allowedRights: ["ReadPlain"] as Array<"ReadPlain">, maxSpendUsdPerTurn: 0.2 },
    redactor: activeRedactor, outboundRedactor, signal: new AbortController().signal,
  };

  // 1. Codex
  const codexEvents: ExecutorEvent[] = [];
  const codexAdapter = new CodexExecutorAdapter({
    codexFactory: () => ({
      startThread: () => ({
        id: "thr_red",
        async runStreamed() {
          return {
            events: (async function* () {
              yield { type: "item.updated", item: { id: "m1", type: "agent_message", text: `A=${spaceSecret.slice(0, 12)}` } } as never;
              yield { type: "item.completed", item: { id: "m1", type: "agent_message", text: `A=${spaceSecret} B=${foreignSecret}` } } as never;
              yield { type: "item.completed", item: { id: "r1", type: "reasoning", text: `think ${foreignSecret}` } } as never;
            })(),
          };
        },
      }),
      resumeThread: () => { throw new Error("unexpected"); },
    }),
  });
  assertDualRedacted("Codex", (await codexAdapter.executeStep({ ...baseStep, onEvent: (e) => codexEvents.push(e) })).text, codexEvents);

  // 2. Claude CLI
  const claudeDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-d3-cl-red-"));
  const claudeBin = path.join(claudeDir, "fake-claude-red");
  fs.writeFileSync(
    claudeBin,
    `#!${fs.realpathSync(process.execPath)}
process.stdout.write(JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "A=${spaceSecret} " } }) + "\\n");
process.stdout.write(JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "B=${foreignSecret}" } }) + "\\n");
process.stdout.write(JSON.stringify({ type: "result", result: "A=${spaceSecret} B=${foreignSecret}", total_cost_usd: 0.001 }) + "\\n");
`,
    { mode: 0o755 },
  );
  try {
    const claudeEvents: ExecutorEvent[] = [];
    const claudeRes = await new ClaudeCliExecutorAdapter({ binaryPath: claudeBin }).executeStep({ ...baseStep, onEvent: (e) => claudeEvents.push(e) });
    assertDualRedacted("ClaudeCLI", claudeRes.text, claudeEvents);
  } finally {
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }

  // 3. Pi
  const piEvents: ExecutorEvent[] = [];
  const piAdapter = new PiCodingExecutorAdapter({
    createSessionFn: async () => ({
      session: {
        sessionId: "pi_red_1",
        messages: [{ role: "assistant", content: `A=${spaceSecret} B=${foreignSecret}`, stopReason: "stop" }],
        subscribe(cb: (ev: unknown) => void) { (this as { _cb?: (ev: unknown) => void })._cb = cb; return () => {}; },
        async prompt() {
          const cb = (this as { _cb?: (ev: unknown) => void })._cb;
          cb?.({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: `A=${spaceSecret} ` } });
          cb?.({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: `B=${foreignSecret}` } });
          cb?.({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: `think ${foreignSecret}` } });
        },
        dispose() {},
        async abort() {},
      } as never,
    }),
  });
  assertDualRedacted("Pi", (await piAdapter.executeStep({ ...baseStep, modelId: "gpt-4o-mini", onEvent: (e) => piEvents.push(e) })).text, piEvents);

  // 4. ACP
  const acpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-d3-acp-red-"));
  const kernel = new Microkernel({ dir: acpDir });
  const envStore = new CompartmentEnvelopeStore({ dataDir: acpDir, kernel });
  try {
    const acpEvents: ExecutorEvent[] = [];
    const acpAdapter = new AcpExecutorAdapter({
      kernel, envelopeStore: envStore,
      targetFactory: () =>
        createAcpAgent({ name: "acp-red-probe" })
          .onRequest(AGENT_METHODS.initialize, async () => ({ protocolVersion: PROTOCOL_VERSION }))
          .onRequest(AGENT_METHODS.session_new, async () => ({ sessionId: "sess_red" }))
          .onRequest(AGENT_METHODS.session_prompt, async ({ client }) => {
            await client.notify(CLIENT_METHODS.session_update, { sessionId: "sess_red", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `A=${spaceSecret} B=${foreignSecret}` } } });
            await client.notify(CLIENT_METHODS.session_update, { sessionId: "sess_red", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: `thought ${foreignSecret}` } } });
            return { stopReason: "end_turn" };
          }),
    });
    assertDualRedacted("ACP", (await acpAdapter.executeStep({ ...baseStep, onEvent: (e) => acpEvents.push(e) })).text, acpEvents);
  } finally {
    kernel.close();
    fs.rmSync(acpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// Guardrail #6 + User-Owned Budget Policy + Subscription/Local Exemption
// + AbortSignal Yield + HumanBlockProtectedError + 0-Byte Shred
// ============================================================================

test("D3-G6 & Budget: Unconfirmed/over-threshold pauses with skipped_budget_inquiry, subscription bypasses 5% cap, AbortSignal yields, HumanBlockProtectedError & 0-byte shred hold", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-d3-budget-"));
  const dbPath = path.join(tmpDir, "cognition.sqlite");
  const shredMarker = "D3_SHRED_ZERO_RESIDUE_MARKER_88991";
  const db = new DatabaseSync(dbPath);
  const budgetStore = new BackgroundCognitionBudgetStore({ db, nowMs: () => T0 });
  const memStore = new MemoryProjectionStore({ db, nowMs: () => T0 });
  const noteStore = new NoteStore({ db, nowMs: () => T0 });
  const marginStore = new MarginNoteStore({ db, dailyBudgetUsd: 1.0, nowMs: () => T0 });
  initPersonalWikiCompilerSchema(db);

  const wikiMeta = new Map<string, { slug: string; status: "seed" | "growing" | "evergreen" | "active" | "archived" }>();
  const blockSources = new Map<string, string[]>();
  const wikiStorage: WikiNoteStoragePort = {
    findWikiPageBySlug(slug) { for (const [id, m] of wikiMeta.entries()) if (m.slug === slug) return noteStore.getNote(id); return null; },
    listWikiPages(opts) { const ex = new Set(opts?.excludedCompartmentIds ?? []); return [...wikiMeta.keys()].map((id) => noteStore.getNote(id)).filter((d): d is NoteDocument => Boolean(d && !ex.has(d.compartmentId))); },
    createWikiPage(input) {
      const doc = noteStore.createNote({
        spaceId: input.spaceId, compartmentId: input.compartmentId, title: input.title, author: "silan", actorId: input.actorId,
        tags: [...(input.tags ?? [])], nowMs: input.nowMs,
        ownershipMode: input.ownershipMode, pageKind: "wiki", canonicalSlug: input.canonicalSlug, wikiStatus: input.wikiStatus,
        blocks: input.blocks.map((b) => ({ ...b, author: "silan", actorId: input.actorId })),
      });
      wikiMeta.set(doc.id, { slug: input.canonicalSlug, status: input.wikiStatus });
      return doc;
    },
    registerBlockSourceCompartments(noteId, blockId, srcCmps) {
      blockSources.set(`${noteId}:${blockId}`, [...srcCmps]);
      noteStore.recordBlockSourceCompartments(noteId, blockId, srcCmps);
    },
    listBacklinks(noteId) { return { noteId, incoming: [], outgoing: [], unresolvedTargets: [] }; },
    listAllWikiLinks() { return []; },
    deleteNoteIfUntouched(noteId, rev) { const d = noteStore.getNote(noteId); if (!d || d.revision !== rev) return false; noteStore.deleteNote(noteId, d.spaceId); wikiMeta.delete(noteId); return true; },
  };

  try {
    // 1. Default policy unconfirmed -> skipped_budget_inquiry with 0 silent spend
    const defaultGate = budgetStore.evaluateBudgetGate({ taskKind: "wiki_compile", estimatedCostUsd: 0.01 });
    assert.equal(defaultGate.allowed, false);
    assert.equal(defaultGate.status, "skipped_budget_inquiry");
    assert.equal(defaultGate.inquiryKind, "first_enable");
    assert.equal((await new ControlledBackgroundCognitionPort({ nowMs: () => T0 }).infer(makeBaseReq({ budgetPolicy: budgetStore.getPolicy() }))).status, "skipped_budget_inquiry");

    const humanNote = noteStore.createNote({
      id: "note_human_lock", spaceId: PERSONAL_KNOWLEDGE_SPACE_ID, compartmentId: PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
      title: "冬季刊手册", author: "user", actorId: "human:lev",
      blocks: [{ id: "blk_u1", kind: "paragraph", content: "人类原稿块绝对不可被后台覆盖。", author: "user", actorId: "human:lev" }],
    });
    assert.throws(
      () => noteStore.applyEdits(humanNote.id, {
        baseRevision: humanNote.revision, author: "silan", actorId: "silan:bg_cognition", spaceId: humanNote.spaceId,
        operations: [{ op: "update", blockId: "blk_u1", content: "后台试图改写人类块" }],
      }),
      HumanBlockProtectedError,
    );

    for (const [title, content] of [
      ["冬季刊印厂规格一", `冬季刊印厂采用哑光纸与环保油墨 (${shredMarker})。`],
      ["冬季刊印厂规格二", `冬季刊印厂装订周期五天内交付 (${shredMarker})。`],
    ]) {
      memStore.upsertEntry({
        compartmentId: "cmp_shred_bg", scope: "space", spaceId: "spc_shred_bg", layer: "L2",
        title, content, provenance: "inferred", evidenceQuote: shredMarker, confidence: 0.85, tags: ["印厂规格"],
      });
    }

    const wikiUnconfirmed = await compilePersonalWikiWithBudget({
      db, noteStore, memoryStore: memStore, marginNoteStore: marginStore, wikiStorage,
      budgetPolicy: budgetStore.getPolicy(), costPerPageUsd: 0.02, nowMs: () => T0,
    });
    assert.equal(wikiUnconfirmed.budgetStatus, "skipped_budget_inquiry");
    assert.equal(wikiUnconfirmed.result.batch.createdNoteIds.length, 0);
    assert.equal(wikiUnconfirmed.result.batch.estimatedCostUsd, 0);

    // 2. Daily limit $0.02 -> 1st spend allowed; exceeding $0.02 triggers skipped_budget_inquiry
    budgetStore.confirmEnable({ runSchedule: "idle_auto", routeMode: "direct_model", billingSource: "metered_api", dailyReminderLimitUsd: 0.02, monthlyReminderLimitUsd: 0.5 });
    assert.equal(budgetStore.evaluateBudgetGate({ taskKind: "wiki_compile", estimatedCostUsd: 0.015 }).allowed, true);
    budgetStore.recordSpend({ taskKind: "wiki_compile", billingSource: "metered_api", costUsd: 0.015 });
    const overLimit = budgetStore.evaluateBudgetGate({ taskKind: "wiki_compile", estimatedCostUsd: 0.01 });
    assert.equal(overLimit.allowed, false);
    assert.equal(overLimit.status, "skipped_budget_inquiry");
    assert.equal(overLimit.inquiryKind, "threshold_reached");

    // 3. Subscription / local exempt from old 5% static daily cap ($0.05) -> $0.20 page + $0.12 margin succeed
    const subPolicy = budgetStore.confirmEnable({
      runSchedule: "idle_auto", routeMode: "deterministic_only", billingSource: "subscription_harness",
      dailyReminderLimitUsd: null, exemptMeteredRatioCapForSubscriptionOrLocal: true,
    });
    const wikiSub = await compilePersonalWikiWithBudget({
      db, noteStore, memoryStore: memStore, marginNoteStore: marginStore, wikiStorage,
      budgetPolicy: subPolicy, defaultDailyBudgetUsd: 1.0, costPerPageUsd: 0.2, nowMs: () => T0,
    });
    assert.equal(wikiSub.budgetStatus, "completed");
    assert.equal(wikiSub.exemptFromMeteredRatioCap, true);
    assert.equal(wikiSub.result.batch.createdNoteIds.length, 1);
    const createdWikiId = wikiSub.result.batch.createdNoteIds[0]!;
    assert.ok([...blockSources.values()].some((cmps) => cmps.includes("cmp_shred_bg")));

    const marginSub = await marginStore.evaluateTrigger({
      spaceId: PERSONAL_KNOWLEDGE_SPACE_ID, compartmentId: PERSONAL_KNOWLEDGE_COMPARTMENT_ID, noteId: humanNote.id,
      blockId: "blk_u1", trigger: "folder_new_material", triggerSummary: "人类原稿块核对",
      triggerText: "人类原稿块更新 2026 版本核对", noteReader: noteStore, estimatedCostUsd: 0.12, budgetPolicy: subPolicy, nowMs: T0,
    });
    assert.equal(marginSub.created, true);

    // 4. AbortSignal immediate yield via foreground activity coordinator -> zero half-writes
    const lease = budgetStore.beginBackgroundTask("wiki_compile");
    assert.equal(budgetStore.getActiveTaskCount(), 1);
    assert.equal(budgetStore.abortAllForForegroundActivity("UserTyped"), 1);
    assert.equal(lease.signal.aborted, true);
    const abortedWiki = await compilePersonalWikiWithBudget({
      db, noteStore, memoryStore: memStore, marginNoteStore: marginStore, wikiStorage,
      budgetPolicy: subPolicy, signal: lease.signal, nowMs: () => T0 + 1000,
    });
    assert.equal(abortedWiki.budgetStatus, "aborted");
    assert.equal(abortedWiki.result.batch.createdNoteIds.length, 0);

    // 5. HTTP routes GET/PUT /api/memory/background-budget & /api/memory/consolidate respect user policy (0 raw SQL)
    const dStore = new DaemonStore({ dataDir: tmpDir, nowMs: () => T0 });
    const app = new Hono<{ Variables: DaemonVariables }>();
    app.use("*", async (c, next) => { c.set("auth", { ok: true, principal: "human:lev", isHuman: true } as DaemonAuthContext); await next(); });
    const kernel = new Microkernel({ dir: path.join(tmpDir, "k") });
    const dummyRed = new OutputRedactor();
    registerMemoryConsolidationRoutes(app, {
      kernel, store: dStore, memoryStore: memStore, backgroundCognitionBudgetStore: budgetStore,
      getRedactorForAuth: () => dummyRed, getRedactorForSpace: () => dummyRed, nowMs: () => T0,
    });
    assert.equal((await app.request("/api/memory/background-budget")).status, 200);
    assert.equal((await app.request("/api/memory/background-budget", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "pause" }) })).status, 200);
    const consPaused = (await (await app.request("/api/memory/consolidate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) })).json()) as { skipped?: boolean; status?: string };
    assert.equal(consPaused.skipped, true);
    assert.equal(consPaused.status, "skipped_paused");
    kernel.close();
    dStore.close();

    // 6. R1-B4: 0-byte compartment shred automatically hard-deletes empty AI-compiled Wiki seed page (no manual deleteNote!)
    const notePurge = noteStore.purgeCompartmentNotes("cmp_shred_bg");
    assert.equal(noteStore.getNote(createdWikiId), null, "Empty AI-compiled Wiki page must be hard-deleted on compartment shred");
    assert.ok(notePurge.deletedNotes >= 1);
    assert.ok(noteStore.getNote(humanNote.id), "Human-authored personal note must survive");
    purgeCompartmentWikiBatchesInTx(db, "cmp_shred_bg");
    memStore.purgeCompartmentProjection("cmp_shred_bg");
  } finally {
    marginStore.close();
    noteStore.close();
    budgetStore.close();
    memStore.close();
  }

  for (const suffix of ["", "-wal", "-shm"]) {
    const f = `${dbPath}${suffix}`;
    if (fs.existsSync(f)) assert.equal(fs.readFileSync(f).includes(Buffer.from(shredMarker, "utf8")), false, `Zero bytes must remain in ${f}`);
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
