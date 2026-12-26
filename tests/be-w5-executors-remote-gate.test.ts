import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AGENT_METHODS, CLIENT_METHODS, PROTOCOL_VERSION, agent as createAcpAgent } from "@agentclientprotocol/sdk";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { DaemonClient } from "../apps/cli/src/client.ts";
import type { CommandContext } from "../apps/cli/src/commands-core.ts";
import { runRecipeMergeCommand, runRemoteGateCommand } from "../apps/cli/src/commands-remote-gate.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import {
  AcpExecutorAdapter, ClaudeCliExecutorAdapter, CodexExecutorAdapter, ExecutionNodeWorker,
  PiCodingExecutorAdapter, generateNodeIdentityKeypair, type ExecutorIsolationLauncher, type NodePublicIdentity,
} from "../packages/ports/src/index.ts";
import { OutputRedactor } from "../packages/secrets/src/index.ts";

const makeTempDir = (p: string): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); fs.chmodSync(d, 0o700); return d; };

async function apiJson(baseUrl: string, token: string, method: string, urlPath: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

function makeCliCtx(baseUrl: string, token: string): CommandContext {
  const client = new DaemonClient({ baseUrl, token });
  return {
    parsed: { positionals: [], flags: new Map(), booleans: new Set(["json"]) },
    globalOpts: { json: true, help: false, url: baseUrl, hasExplicitUrl: true, allowInsecureHttp: false },
    deps: {}, redactor: new OutputRedactor(), getClient: () => client, emit: () => {},
  };
}

function makePassThroughLauncher(): ExecutorIsolationLauncher {
  return {
    requireHardIsolation: false,
    async prepareLaunch(params) {
      const claudeRw = params.rwBindPaths?.find((b) => b.sandboxPath === "/home/sandbox/.claude");
      return {
        command: params.commandArgv[0]!, args: params.commandArgv.slice(1), cwd: params.scratchCwd,
        env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", HOME: claudeRw ? path.dirname(claudeRw.hostPath) : params.scratchCwd, ...(params.env as Record<string, string>) },
        isolationMode: "degraded-audit-only", bridgeRootInSandbox: process.cwd(), nodePathInSandbox: fs.realpathSync(process.execPath),
        cleanup: async () => {},
      };
    },
  };
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd, encoding: "utf8",
    env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", HOME: os.tmpdir(), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  }).trim();
}

test("BE-W5-A-1: Five-executor B1 continuity (S2 -> Pi -> Codex -> Claude CLI -> ACP -> resume -> S2), watermark dedup, Brain slot decoupling, & Space Forget", async (t) => {
  const dataDir = makeTempDir("silan-w5a-b1-");
  const shimDir = makeTempDir("silan-w5a-shim-");
  const claudeLogPath = path.join(shimDir, "claude-calls.ndjson");
  const claudeShimPath = path.join(shimDir, "fake-claude.mjs");
  fs.writeFileSync(
    claudeShimPath,
    `#!${fs.realpathSync(process.execPath)}
import fs from "node:fs";
import path from "node:path";
const argv = process.argv.slice(2);
const rIdx = argv.indexOf("--resume");
const resumedId = rIdx >= 0 ? argv[rIdx + 1] : null;
const cDir = path.join(process.env.HOME, ".claude");
fs.mkdirSync(cDir, { recursive: true });
const sf = path.join(cDir, "session-state.txt");
const restoredState = fs.existsSync(sf) ? fs.readFileSync(sf, "utf8") : null;
let raw = "";
process.stdin.on("data", (d) => (raw += d.toString("utf8")));
process.stdin.on("end", () => {
  const promptText = JSON.parse(raw.trim().split("\\n")[0] || "{}")?.message?.content?.[0]?.text ?? "";
  fs.appendFileSync(${JSON.stringify(claudeLogPath)}, JSON.stringify({ resumedId, restoredState, promptText }) + "\\n");
  if (!resumedId) fs.writeFileSync(sf, "CLAUDE_NATIVE_STATE_OK_551", "utf8");
  const sid = resumedId || "claude_native_sess_w5_01";
  const reply = resumedId ? "CLAUDE_RESUMED_REPLY_602" : "CLAUDE_FRESH_REPLY_401";
  console.log(JSON.stringify({ type: "system", subtype: "init", session_id: sid }));
  console.log(JSON.stringify({ type: "result", session_id: sid, result: reply, total_cost_usd: 0.001, usage: { input_tokens: 15, output_tokens: 8 } }));
});
`,
    { mode: 0o700 },
  );

  const s2Prompts: string[] = [];
  const fauxModel = { id: "m-w5", name: "m-w5", contextWindow: 64_000, maxTokens: 2048, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } };
  const faux = fauxProvider({ provider: "faux-w5a", tokensPerSecond: 1_000_000, models: [fauxModel] });
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir, port: 0, models, defaultModel: { provider: "faux-w5a", modelId: "m-w5" },
    executorIsolationLauncher: makePassThroughLauncher(), watchS2Assets: false,
  });
  t.after(async () => { await daemon.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(shimDir, { recursive: true, force: true }); });
  const tok = daemon.authToken!;

  const piSeen: string[] = [];
  const codexSeen: Array<{ resumed: boolean; input: string }> = [];
  const acpSeen: Array<{ resumed: boolean; sessionId: string; prompt: string }> = [];

  daemon.executorRegistry.register(new PiCodingExecutorAdapter({
    envelopeStore: daemon.envelopeStore,
    configureModelRuntime(rt) { rt.registerNativeProvider(fauxProvider({ provider: "faux-w5a", tokensPerSecond: 1_000_000, models: [fauxModel] }).provider); },
    createSessionFn: async (opts) => ({
      session: {
        sessionId: opts.sessionManager?.getSessionId?.() || "pi_native_w5_01",
        messages: [{ role: "assistant", content: "PI_REPLY_201", stopReason: "stop" }],
        subscribe: () => () => {},
        async prompt(text: string) { piSeen.push(text); opts.sessionManager?.appendMessage?.({ role: "user", content: text, timestamp: Date.now() } as never); },
        async abort() {},
        dispose() {},
      } as never,
    }),
  }));

  daemon.executorRegistry.register(new CodexExecutorAdapter({
    envelopeStore: daemon.envelopeStore,
    codexFactory: () => {
      const mk = (id: string, resumed: boolean) => ({
        id,
        async runStreamed(input: string) {
          codexSeen.push({ resumed, input });
          return {
            events: (async function* () {
              yield { type: "thread.started" as const, thread_id: id };
              yield { type: "item.completed" as const, item: { id: "m1", type: "agent_message" as const, text: "CODEX_REPLY_301" } };
              yield { type: "turn.completed" as const, usage: { input_tokens: 12, output_tokens: 6, cached_input_tokens: 0, cache_write_input_tokens: 0, reasoning_output_tokens: 0 } };
            })(),
          };
        },
      });
      return { startThread: () => mk("codex_native_w5_01", false), resumeThread: (id) => mk(id, true) };
    },
  }));

  daemon.executorRegistry.register(new ClaudeCliExecutorAdapter({ binaryPath: claudeShimPath, envelopeStore: daemon.envelopeStore }));

  daemon.executorRegistry.register(new AcpExecutorAdapter({
    harness: "acp",
    kernel: daemon.kernel,
    envelopeStore: daemon.envelopeStore,
    targetFactory: () => {
      let activeSid = "acp_native_w5_01";
      let resumed = false;
      return createAcpAgent({ name: "w5a-acp-agent" })
        .onRequest(AGENT_METHODS.initialize, () => ({ protocolVersion: PROTOCOL_VERSION, agentCapabilities: { sessionCapabilities: { resume: {} } } }))
        .onRequest(AGENT_METHODS.session_new, () => { resumed = false; return { sessionId: activeSid }; })
        .onRequest(AGENT_METHODS.session_resume, ({ params }) => { resumed = true; activeSid = params.sessionId; return {}; })
        .onRequest(AGENT_METHODS.session_prompt, async ({ params, client }) => {
          const promptText = params.prompt.map((b) => (b.type === "text" ? b.text : "")).join("");
          acpSeen.push({ resumed, sessionId: params.sessionId, prompt: promptText });
          await client.notify(CLIENT_METHODS.session_update, {
            sessionId: params.sessionId,
            update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: resumed ? "ACP_RESUMED_REPLY_702" : "ACP_FRESH_REPLY_501" } },
          });
          return { stopReason: "end_turn" };
        });
    },
  }));

  const sp = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "sp_5exec", name: "FiveExec" })).json.space as { id: string; compartmentId: string };
  const note = (await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/notes`, { title: "Work", blocks: [{ kind: "paragraph", content: "v0" }] })).json.note as { id: string; blocks: Array<{ id: string }> };
  const convId = "conv_5exec_b1";
  const turn = (body: Record<string, unknown>) => apiJson(daemon.url, tok, "POST", "/api/runtime/turn", { spaceId: sp.id, conversationId: convId, ...body });

  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("note_patch_blocks", { noteId: note.id, baseRevision: 1, operations: [{ op: "insert", afterBlockId: note.blocks[0]!.id, kind: "paragraph", content: "v1" }] }, { id: "tc_w5" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxText("S2_TURN1_REPLY_101")]),
    (ctx) => { s2Prompts.push(JSON.stringify(ctx.messages)); return fauxAssistantMessage([fauxText("S2_FINAL_HANDOFF_801")]); },
  ]);

  // 1. S2 -> 2. Pi -> 3. Codex -> 4. Claude CLI -> 5. ACP (all Brain turns without botCompartmentId)
  assert.equal((await turn({ prompt: "Track ORD-W5-9941 through five executors", explicitWeight: "heavyweight" })).status, 200);
  assert.equal((await turn({ harness: "pi", prompt: "Pi step ORD-W5-9941" })).status, 200);
  assert.ok(piSeen[0]!.includes("ORD-W5-9941") && piSeen[0]!.includes(note.id));
  assert.equal((await turn({ harness: "codex", prompt: "Codex step ORD-W5-9941" })).status, 200);
  assert.ok(codexSeen[0]!.input.includes("ORD-W5-9941") && codexSeen[0]!.input.includes("PI_REPLY_201"));

  const claudeT4 = await turn({ harness: "claude", prompt: "Claude fresh step ORD-W5-9941" });
  assert.equal(claudeT4.status, 200);
  assert.equal(claudeT4.json.replyText, "CLAUDE_FRESH_REPLY_401");
  const claudeSlot = daemon.brainExecutorSessions.getSessionSlot({ spaceId: sp.id, conversationId: convId, harness: "claude_cli", actorScope: "silan:brain" });
  assert.equal(claudeSlot?.nativeSessionId, "claude_native_sess_w5_01");
  assert.equal(claudeSlot?.compartmentId, sp.compartmentId);
  assert.ok(claudeSlot?.historyWatermark?.lastCoveredTimestampMs);

  const acpT5 = await turn({ harness: "acp", prompt: "ACP fresh step INTERVENING_FOR_CLAUDE_505" });
  assert.equal(acpT5.status, 200);
  assert.equal(acpT5.json.replyText, "ACP_FRESH_REPLY_501");
  assert.ok(acpSeen[0]!.prompt.includes("ORD-W5-9941") && acpSeen[0]!.prompt.includes("CLAUDE_FRESH_REPLY_401"));
  assert.ok(acpSeen[0]!.prompt.indexOf("[Task]") < acpSeen[0]!.prompt.indexOf("[Active Work State"));
  assert.equal(daemon.brainExecutorSessions.getSessionSlot({ spaceId: sp.id, conversationId: convId, harness: "acp", actorScope: "silan:brain" })?.nativeSessionId, "acp_native_w5_01");

  // 6. Claude CLI resume -> watermark suppresses pre-Turn4 history, injects only Turn 5 ACP, restores state
  const claudeT6 = await turn({ harness: "claude", prompt: "Claude resume INTERVENING_FOR_ACP_606" });
  assert.equal(claudeT6.status, 200);
  assert.equal(claudeT6.json.replyText, "CLAUDE_RESUMED_REPLY_602");
  const claudeCalls = fs.readFileSync(claudeLogPath, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { resumedId: string | null; restoredState: string | null; promptText: string });
  assert.equal(claudeCalls[0]!.resumedId, null);
  assert.ok(claudeCalls[0]!.promptText.includes("ORD-W5-9941") && claudeCalls[0]!.promptText.indexOf("[Task]") < claudeCalls[0]!.promptText.indexOf("[Active Work State"));
  assert.equal(claudeCalls[1]!.resumedId, "claude_native_sess_w5_01");
  assert.equal(claudeCalls[1]!.restoredState, "CLAUDE_NATIVE_STATE_OK_551");
  assert.equal(claudeCalls[1]!.promptText.includes("PI_REPLY_201"), false);
  assert.equal(claudeCalls[1]!.promptText.includes("CODEX_REPLY_301"), false);
  assert.ok(claudeCalls[1]!.promptText.includes("ACP_FRESH_REPLY_501"));

  // 7. ACP resume -> watermark suppresses pre-Turn5 history, injects only Turn 6 Claude CLI; 8. back to S2
  const acpT7 = await turn({ harness: "acp", prompt: "ACP resume step" });
  assert.equal(acpT7.status, 200);
  assert.equal(acpT7.json.replyText, "ACP_RESUMED_REPLY_702");
  assert.equal(acpSeen[1]!.resumed, true);
  assert.equal(acpSeen[1]!.prompt.includes("CODEX_REPLY_301"), false);
  assert.ok(acpSeen[1]!.prompt.includes("CLAUDE_RESUMED_REPLY_602") && acpSeen[1]!.prompt.includes(note.id));

  assert.equal((await turn({ harness: "s2", prompt: "Finish handoff", explicitWeight: "heavyweight" })).status, 200);
  assert.ok(s2Prompts[0]!.includes(note.id));

  // Space Forget wipes all 4 external Brain slots (pi, codex, claude_cli, acp) & encrypted session envelopes
  assert.equal(daemon.brainExecutorSessions.listSlotsByCompartment(sp.compartmentId).length, 4);
  const sessionsDir = path.join(dataDir, "artifacts", sp.compartmentId, "sessions");
  assert.ok(fs.readdirSync(sessionsDir).some((f) => f.startsWith("claude_cli_slot_")));
  assert.ok(fs.readdirSync(sessionsDir).some((f) => f.startsWith("acp_slot_")));
  assert.equal((await apiJson(daemon.url, tok, "POST", `/api/compartments/${sp.compartmentId}/shred`, {})).status, 200);
  assert.equal(daemon.brainExecutorSessions.listSlotsByCompartment(sp.compartmentId).length, 0);
  assert.equal(fs.existsSync(sessionsDir) ? fs.readdirSync(sessionsDir).length : 0, 0);
});

test("BE-W5-A-2: F-06.04 remote compute gate via PrimaryNodeHub/ExecutionNodeWorker, real OutboundLeakFirewall 422 block, headSha tamper rejection, & clean --ff-only merge", async (t) => {
  const dataDir = makeTempDir("silan-w5a-gate-data-");
  const repoDir = makeTempDir("silan-w5a-gate-repo-");
  const ownerTok = "tok-w5a-unrestricted-owner-0123456789";
  const scopedTok = "tok-w5a-space-scoped-human-0123456789";

  git(repoDir, ["init", "-q", "-b", "main"]);
  git(repoDir, ["config", "user.email", "lev@silan.local"]);
  git(repoDir, ["config", "user.name", "Lev"]);
  fs.writeFileSync(path.join(repoDir, "README.md"), "base v1\n", "utf8");
  git(repoDir, ["add", "README.md"]);
  git(repoDir, ["commit", "-q", "-m", "initial commit"]);
  const baseSha = git(repoDir, ["rev-parse", "main"]);

  git(repoDir, ["checkout", "-q", "-b", "feat/leaky", "main"]);
  fs.writeFileSync(path.join(repoDir, "config.txt"), "API_KEY=sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n", "utf8");
  git(repoDir, ["add", "config.txt"]);
  git(repoDir, ["commit", "-q", "-m", "add leaky config"]);
  const leakySha = git(repoDir, ["rev-parse", "feat/leaky"]);

  git(repoDir, ["checkout", "-q", "-b", "feat/clean", "main"]);
  fs.writeFileSync(path.join(repoDir, "feature.txt"), "clean verified feature v2\n", "utf8");
  git(repoDir, ["add", "feature.txt"]);
  git(repoDir, ["commit", "-q", "-m", "add clean feature"]);
  const cleanSha = git(repoDir, ["rev-parse", "feat/clean"]);
  git(repoDir, ["checkout", "-q", "main"]);

  const daemon = await createDaemon({
    dataDir, port: 0, watchS2Assets: false,
    authenticator: (req) => {
      if (req.authorization === `Bearer ${ownerTok}`) return { ok: true, principal: "owner", isHuman: true };
      if (req.authorization === `Bearer ${scopedTok}`) return { ok: true, principal: "scoped", isHuman: true, spaceId: "sp_gate" };
      return { ok: false };
    },
  });
  let worker: ExecutionNodeWorker | null = null;
  t.after(async () => { await worker?.close(); await daemon.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(repoDir, { recursive: true, force: true }); });

  assert.equal((await apiJson(daemon.url, ownerTok, "POST", "/api/spaces", {
    id: "sp_gate", name: "RemoteGateSpace", mountedFolders: [repoDir],
    capabilities: {
      worktreeIsolation: { enabled: true, requireOutboundLeakFirewall: true },
      remoteComputeGates: [{ id: "gate_ci", label: "CI Node", nodeId: "node_gate_1", maxEffectClass: "pure_read", requireOutboundLeakFirewall: true }],
      verificationRecipes: [{ id: "rec_node_ok", label: "Verify", kind: "sandbox_command", commandArgv: ["node", "-e", "process.exit(0)"] }],
    },
  })).status, 201);

  const tokRes = await apiJson(daemon.url, ownerTok, "POST", "/api/nodes/pair-token", {
    allowedSpaceIds: ["sp_gate"], capCeiling: { maxEffectClass: "reversible", maxCostUsdPerTask: 2, maxRuntimeMs: 60_000 },
  });
  const nodeKey = generateNodeIdentityKeypair();
  const pairRes = await apiJson(daemon.url, ownerTok, "POST", "/api/nodes/pair", {
    pairToken: String(tokRes.json.pairToken), nodeId: "node_gate_1", name: "Loopback CI Node",
    ed25519PubB64: nodeKey.ed25519PubB64, x25519PubB64: nodeKey.x25519PubB64, transportMode: "direct_private",
  });
  assert.equal(pairRes.status, 201);

  let dispatchedCount = 0;
  worker = new ExecutionNodeWorker({
    nodeId: "node_gate_1", identity: nodeKey, primaryIdentity: pairRes.json.primaryIdentity as NodePublicIdentity,
    transportMode: "direct_private", directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`, heartbeatIntervalMs: 60_000,
    taskHandler: async (task) => {
      dispatchedCount += 1;
      return { passed: true, exitCode: 0, headSha: task.payload.headSha, commandDigest: task.payload.commandDigest, summary: "remote_verified_ok" };
    },
  });
  await worker.connect();

  // 1. Remote gate on feat/leaky -> REAL OutboundLeakFirewall blocks merge 422, main HEAD untouched
  const leakyGate = await apiJson(daemon.url, ownerTok, "POST", "/api/spaces/sp_gate/recipes/remote-gate", {
    repoPath: repoDir, sourceBranch: "feat/leaky", targetBranch: "main", gateId: "gate_ci", recipeId: "rec_node_ok",
  });
  assert.equal(leakyGate.status, 200);
  const leakyReceipt = leakyGate.json.receipt as { receiptId: string; headSha: string; passed: boolean; executorKind: string; nodeId: string };
  assert.equal(leakyReceipt.passed, true);
  assert.equal(leakyReceipt.headSha, leakySha);
  assert.equal(leakyReceipt.executorKind, "remote_node");
  assert.equal(leakyReceipt.nodeId, "node_gate_1");

  const leakyMerge = await apiJson(daemon.url, ownerTok, "POST", "/api/spaces/sp_gate/recipes/merge", {
    receiptId: leakyReceipt.receiptId, repoPath: repoDir, sourceBranch: "feat/leaky", targetBranch: "main", headSha: leakySha,
  });
  assert.equal(leakyMerge.status, 422);
  assert.ok(String(leakyMerge.json.error).includes("SecretLeakBlocked"));
  assert.equal(git(repoDir, ["rev-parse", "main"]), baseSha);

  // 2. Remote gate on feat/clean via CLI handler -> reject scoped auth, tampered headSha, & secretsDir -> clean --ff-only merge
  const cliCtx = makeCliCtx(daemon.url, ownerTok);
  const cleanGateCli = await runRemoteGateCommand(cliCtx, [
    "--space", "sp_gate", "--repo", repoDir, "--source", "feat/clean", "--target", "main", "--gate", "gate_ci", "--recipe", "rec_node_ok", "--json",
  ]);
  const cleanReceipt = (cleanGateCli.data as { receipt: { receiptId: string; headSha: string; passed: boolean; nodeId: string } }).receipt;
  assert.equal(cleanReceipt.passed, true);
  assert.equal(cleanReceipt.headSha, cleanSha);
  assert.equal(cleanReceipt.nodeId, "node_gate_1");
  assert.equal(dispatchedCount, 2);

  assert.equal((await apiJson(daemon.url, scopedTok, "POST", "/api/spaces/sp_gate/recipes/merge", { receiptId: cleanReceipt.receiptId })).status, 403);
  const tampered = await apiJson(daemon.url, ownerTok, "POST", "/api/spaces/sp_gate/recipes/merge", { receiptId: cleanReceipt.receiptId, headSha: "0".repeat(40) });
  assert.equal(tampered.status, 409);
  assert.ok(String(tampered.json.error).includes("GateHeadShaMismatch"));
  assert.equal((await apiJson(daemon.url, ownerTok, "POST", "/api/spaces/sp_gate/recipes/merge", { receiptId: cleanReceipt.receiptId, repoPath: path.join(dataDir, "secrets") })).status, 403);
  assert.equal(git(repoDir, ["rev-parse", "main"]), baseSha);

  const mergedCli = await runRecipeMergeCommand(cliCtx, [
    "--space", "sp_gate", "--receipt", cleanReceipt.receiptId, "--repo", repoDir, "--source", "feat/clean", "--target", "main", "--head-sha", cleanSha, "--json",
  ]);
  const merged = mergedCli.data as { merged: boolean; headSha: string; previousTargetSha: string };
  assert.equal(merged.merged, true);
  assert.equal(merged.previousTargetSha, baseSha);
  assert.equal(merged.headSha, cleanSha);
  assert.equal(git(repoDir, ["rev-parse", "main"]), cleanSha);
  assert.equal(fs.readFileSync(path.join(repoDir, "feature.txt"), "utf8"), "clean verified feature v2\n");
});
