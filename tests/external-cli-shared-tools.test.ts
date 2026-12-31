import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  AGENT_METHODS,
  CLIENT_METHODS,
  PROTOCOL_VERSION,
  agent as createAcpAgent,
  type McpServer,
} from "@agentclientprotocol/sdk";
import {
  DEFAULT_S2_PROMPT_BUNDLE,
  filterS2ToolsForCapabilities,
} from "../packages/cognition/src/index.ts";
import type { BotCapPreset, S2PromptBundle } from "../packages/contracts/src/index.ts";
import type { Right } from "../packages/kernel/src/index.ts";
import {
  AcpExecutorAdapter,
  CodexExecutorAdapter,
  listAuthorizedBridgeToolNames,
  startEphemeralMcpBridge,
  type ExecutorEvent,
} from "../packages/ports/src/executor/index.ts";
import { parseXlsxAttachment } from "../packages/ports/src/model/index.ts";
import { waitFor } from "./helpers/wait-for.ts";
import { buildSpaceNodeS2Tools } from "../apps/daemon/src/s2/node-tools-plugin.ts";
import { createS2ToolBackend, mintSpaceS2Cap } from "../apps/daemon/src/s2/tool-backend.ts";
import { probeBwrapAvailable } from "../packages/sandbox/src/index.ts";
import { OutboundLeakFirewall } from "../packages/secrets/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { DaemonExecutorIsolationLauncher } from "../apps/daemon/src/runtime/executor-isolation-launcher.ts";
import {
  buildDaemonS2DepsFromHandle,
  prepareManagedExternalMcpBridge,
  probeExternalCliEnvironment,
  runMinimalExternalCliAcceptance,
} from "../apps/daemon/src/runtime/external-cli-tools.ts";

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

const sha256Hex = (text: string): string => crypto.createHash("sha256").update(text, "utf8").digest("hex");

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

/** Sends a single JSON-RPC call over a step-scoped Unix-socket MCP bridge with Bearer auth. */
async function callUnixMcpRpc(
  socketPath: string,
  token: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  return await new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath,
        path: "/mcp",
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "content-length": Buffer.byteLength(payload),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let body: Record<string, unknown> = {};
          try {
            body = JSON.parse(text) as Record<string, unknown>;
          } catch {
            body = { raw: text };
          }
          resolve({ status: res.statusCode ?? 0, body });
        });
      },
    );
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

/** Invokes a Silan MCP stdio server (`apps/cli/src/mcp-bridge-stdio.ts`) directly like an ACP agent does. */
async function runStdioMcpRpcSequence(
  server: McpServer,
  requests: ReadonlyArray<Record<string, unknown>>,
): Promise<Array<Record<string, unknown>>> {
  if (!("command" in server)) throw new Error("Expected stdio MCP server config");
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
  };
  for (const entry of server.env ?? []) {
    env[entry.name] = entry.value;
  }
  const child = spawn(server.command, [...(server.args ?? [])], {
    env,
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
  });
  const responses: Array<Record<string, unknown>> = [];
  let buf = "";
  const wantedIds = new Set(requests.filter((r) => r.id !== undefined).map((r) => String(r.id)));
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
      reject(new Error(`StdioMcpTimeout: received ${responses.length}/${wantedIds.size} responses`));
    }, 10_000);
    const finish = (err?: Error) => {
      clearTimeout(timer);
      try { child.stdin.end(); } catch { /* ignore */ }
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      if (err) reject(err);
      else resolve(responses);
    };
    child.on("error", (err) => finish(err));
    child.stdout.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      while (true) {
        const nl = buf.indexOf("\n");
        if (nl < 0) break;
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>;
          responses.push(parsed);
          if (parsed.id !== undefined && wantedIds.has(String(parsed.id))) {
            wantedIds.delete(String(parsed.id));
            if (wantedIds.size === 0) finish();
          }
        } catch {
          // ignore non-JSON debug line
        }
      }
    });
    for (const req of requests) {
      child.stdin.write(`${JSON.stringify(req)}\n`);
    }
  });
}

interface MockResponsesCallStep {
  readonly callId: string;
  readonly name: string;
  readonly args: Record<string, unknown>;
}

/** Loopback OpenAI Responses API server driving real `codex-cli` deterministically with zero external network. */
async function startScriptedCodexResponsesServer(script: {
  readonly steps: readonly MockResponsesCallStep[];
  readonly finalText: (toolOutputs: Record<string, string>) => string;
}): Promise<{
  origin: string;
  port: number;
  getObservedTools: () => {
    allTopLevelNames: string[];
    silanTools: Array<{ name: string; description: string }>;
  };
  getToolOutputs: () => Record<string, string>;
  close: () => Promise<void>;
}> {
  let postIdx = 0;
  let allTopLevelNames: string[] = [];
  let silanTools: Array<{ name: string; description: string }> = [];
  const toolOutputs: Record<string, string> = {};

  const server = http.createServer((req, res) => {
    if (req.method === "GET") {
      res.writeHead(426, { "content-type": "application/json", connection: "close" });
      res.end(JSON.stringify({ error: { message: "Use HTTPS POST for loopback test" } }));
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        tools?: Array<{ type?: string; name?: string; tools?: Array<{ name?: string; description?: string }> }>;
        input?: Array<{ type?: string; call_id?: string; output?: unknown }>;
      };
      allTopLevelNames = (body.tools ?? []).map((t) => String(t.name ?? t.type ?? ""));
      const ns = (body.tools ?? []).find((t) => t.type === "namespace" && t.name === "mcp__silan");
      if (ns?.tools) {
        silanTools = ns.tools.map((t) => ({ name: String(t.name ?? ""), description: String(t.description ?? "") }));
      }
      for (const item of body.input ?? []) {
        if (item.type === "function_call_output" && typeof item.call_id === "string") {
          toolOutputs[item.call_id] = typeof item.output === "string" ? item.output : JSON.stringify(item.output);
        }
      }

      const step = script.steps[postIdx];
      postIdx += 1;
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "close" });
      const emit = (obj: Record<string, unknown>) => {
        res.write(`event: ${String(obj.type)}\ndata: ${JSON.stringify(obj)}\n\n`);
      };
      if (step) {
        const callItem = {
          id: `fc_${postIdx}`,
          type: "function_call",
          status: "completed",
          call_id: step.callId,
          name: step.name,
          namespace: "mcp__silan",
          arguments: JSON.stringify(step.args),
        };
        emit({ type: "response.created", response: { id: `resp_${postIdx}`, status: "in_progress" } });
        emit({ type: "response.output_item.done", output_index: 0, item: callItem });
        emit({
          type: "response.completed",
          response: {
            id: `resp_${postIdx}`,
            status: "completed",
            output: [callItem],
            usage: {
              input_tokens: 20,
              input_tokens_details: { cached_tokens: 0 },
              output_tokens: 10,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: 30,
            },
          },
        });
      } else {
        const msgItem = {
          id: `msg_${postIdx}`,
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: script.finalText(toolOutputs) }],
        };
        emit({ type: "response.created", response: { id: `resp_${postIdx}`, status: "in_progress" } });
        emit({ type: "response.output_item.done", output_index: 0, item: msgItem });
        emit({
          type: "response.completed",
          response: {
            id: `resp_${postIdx}`,
            status: "completed",
            output: [msgItem],
            usage: {
              input_tokens: 25,
              input_tokens_details: { cached_tokens: 0 },
              output_tokens: 12,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: 37,
            },
          },
        });
      }
      res.end();
    });
  });

  return await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve({
        origin: `http://127.0.0.1:${addr.port}`,
        port: addr.port,
        getObservedTools: () => ({ allTopLevelNames: [...allTopLevelNames], silanTools: [...silanTools] }),
        getToolOutputs: () => ({ ...toolOutputs }),
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
  });
}

test("EXT-1: Real codex-cli (bwrap) via CodexExecutorAdapter covers permission discovery, shared S2 descriptions, input validation, approval staging, reject/approve-once, cancel, revocation, and result return", async (t) => {
  assert.equal(probeBwrapAvailable(), true, "bwrap must be available");
  const envProbe = await probeExternalCliEnvironment();
  if (process.env.SILAN_REQUIRE_LOCAL_CODEX === "1") {
    assert.equal(envProbe.codex.available, true, "local codex CLI must be installed");
  } else if (!envProbe.codex.available) {
    t.skip("Skipping EXT-1: host-only codex CLI binary not installed on runner (set SILAN_REQUIRE_LOCAL_CODEX=1 to require)");
    return;
  }

  const dataDir = makeTempDir("silan-ext1-data-");
  const mountDir = makeTempDir("silan-ext1-mount-");
  const scratchDir = makeTempDir("silan-ext1-scratch-");
  const planPath = path.join(mountDir, "plan.md");
  const initialPlan = "alpha\nbeta\n";
  fs.writeFileSync(planPath, initialPlan, "utf8");

  const daemon = await createDaemon({
    host: "127.0.0.1",
    port: 0,
    dataDir,
    authToken: "tok_ext1_codex_shared_tools",
    watchS2Assets: false,
    requireHardCliIsolation: true,
  });

  try {
    const spRes = await apiJson(daemon.url, daemon.authToken!, "POST", "/api/spaces", {
      name: "EXT1 Codex Shared Tools",
      mountedFolders: [mountDir],
    });
    assert.equal(spRes.status, 201);
    const spaceId = String((spRes.json.space as { id?: string } | undefined)?.id ?? spRes.json.id);
    const space = daemon.store.getSpace(spaceId)!;
    assert.ok(space, "Created synthetic space must exist");

    const blockedEgress: Array<{ target: string; reason: string }> = [];
    const launcher = new DaemonExecutorIsolationLauncher({
      requireHardIsolation: true,
      silanDataDir: dataDir,
      daemonHost: daemon.host,
      daemonPort: daemon.port,
      onEgressBlocked: (ev) => blockedEgress.push({ target: ev.target, reason: ev.reason }),
    });
    const deps = buildDaemonS2DepsFromHandle(daemon, dataDir, launcher);
    const auth = { ok: true, principal: "human:ext1", isHuman: true, spaceId };
    const codexAdapter = new CodexExecutorAdapter({
      codexPathOverride: envProbe.codex.resolvedPath ?? "codex",
      envelopeStore: daemon.envelopeStore,
    });

    // Shared configurable neutral description (S2-only snippet MUST NOT leak into external MCP discovery)
    const customBundle: S2PromptBundle = {
      ...DEFAULT_S2_PROMPT_BUNDLE,
      toolPrompts: {
        ...DEFAULT_S2_PROMPT_BUNDLE.toolPrompts,
        doc_catalog: {
          description: "Neutral shared catalog description for S2 and external executors.",
          snippet: "S2_INTERNAL_SNIPPET_MUST_NEVER_APPEAR_ON_MCP",
          guidelines: ["S2_INTERNAL_GUIDELINE_MUST_NEVER_APPEAR_ON_MCP"],
        },
      },
    };

    // --- 1A. Read-only ceiling: discovers ONLY 5 read-only Silan tools, validates args, returns doc content ---
    const roRights: Right[] = ["ReadPlain"];
    const expectedRo = listAuthorizedBridgeToolNames({ spaceId, allowFileWrite: false, allowedRights: roRights });
    assert.deepStrictEqual(expectedRo, [
      "doc_catalog",
      "doc_read_window",
      "doc_search",
      "sandbox_compute",
      "verify_recipe",
    ]);

    const acRo = new AbortController();
    const roBridge = await prepareManagedExternalMcpBridge({
      deps,
      auth,
      space,
      runId: "run_ext1_ro",
      allowedRights: roRights,
      allowFileWrite: false,
      promptBundle: customBundle,
      signal: acRo.signal,
    });
    const roMock = await startScriptedCodexResponsesServer({
      steps: [
        { callId: "call_ro_catalog", name: "doc_catalog", args: {} },
        { callId: "call_ro_bad_input", name: "doc_read_window", args: { targetKind: "file", path: "plan.md", startLine: -3 } },
        { callId: "call_ro_read", name: "doc_read_window", args: { targetKind: "file", path: "plan.md", startLine: 1, maxLines: 10 } },
      ],
      finalText: (outs) => `RO_DONE:${outs.call_ro_read?.includes("beta") ? "FOUND_BETA" : "MISS"}`,
    });
    try {
      const roCap: BotCapPreset = {
        allowFileWrite: false,
        allowBrowser: false,
        allowExternalEgress: false,
        allowedRights: ["ReadPlain"],
        maxSpendUsdPerTurn: 0.1,
      };
      const roRes = await codexAdapter.executeStep({
        runId: "run_ext1_ro",
        spaceId,
        compartmentId: space.compartmentId,
        botId: null,
        provider: "openai",
        modelId: "gpt-5.4-mini",
        staticSystemPrefix: "Use Silan MCP tools.",
        dynamicContext: "",
        prompt: "Inspect plan.md",
        allowedTools: [...expectedRo],
        authorizedTools: [...expectedRo],
        capCeiling: roCap,
        mountedFolders: [mountDir],
        scratchCwd: scratchDir,
        maxCostUsd: 0.1,
        apiKey: "sk-synthetic-offline-ext1",
        customGateway: {
          providerId: "openai",
          name: "loopback-ro",
          baseUrl: `${roMock.origin}/v1`,
          apiFormat: "openai-responses",
          models: [],
        },
        isolationLauncher: launcher,
        mcpBridge: { socketPath: roBridge.bridge.socketPath, token: roBridge.bridge.token },
        allowLocalGatewayOrigins: [roMock.origin],
        allowedEgressOrigins: [{ hostname: "127.0.0.1", port: roMock.port }],
        isolatedExecution: true,
        signal: acRo.signal,
      });

      const observedRo = roMock.getObservedTools();
      assert.deepStrictEqual(
        observedRo.silanTools.map((t) => t.name).sort(),
        [...expectedRo].sort(),
        "Real codex-cli MUST discover exact read-only authorized Silan tools only",
      );
      assert.equal(
        observedRo.allTopLevelNames.includes("multi_agent_v1"),
        false,
        "Codex multi_agent feature must stay disabled under Silan confinement",
      );
      const docCatalogTool = observedRo.silanTools.find((t) => t.name === "doc_catalog");
      assert.equal(docCatalogTool?.description, "Neutral shared catalog description for S2 and external executors.");
      assert.equal(docCatalogTool?.description.includes("S2_INTERNAL_SNIPPET"), false);

      const outs = roMock.getToolOutputs();
      assert.ok(outs.call_ro_catalog?.includes("plan.md"), "doc_catalog must return synthetic plan.md");
      assert.ok(
        /invalid|startLine|>=|number|error/i.test(outs.call_ro_bad_input ?? ""),
        `Invalid doc_read_window args must fail Zod validation cleanly (got: ${outs.call_ro_bad_input})`,
      );
      assert.ok(outs.call_ro_read?.includes("beta"), "doc_read_window must return plan.md content");
      assert.equal(roRes.text, "RO_DONE:FOUND_BETA");
      assert.ok(
        blockedEgress.every((e) => e.reason === "origin_not_allowlisted"),
        `Any non-allowlisted codex startup probes must be blocked by LocalPinningProxy (got: ${JSON.stringify(blockedEgress)})`,
      );
    } finally {
      await roMock.close();
      await roBridge.close();
    }

    // --- 1B. Write ceiling: discovers all 9 bridge tools (including spreadsheet_write), stages files_patch_batch, reject, approve-only-once ---
    const rwRights: Right[] = ["ReadPlain", "Propose", "Commit"];
    const expectedRw = listAuthorizedBridgeToolNames({ spaceId, allowFileWrite: true, allowedRights: rwRights });
    const s2EnabledSet = new Set(
      filterS2ToolsForCapabilities({
        spaceId,
        allowFileWrite: true,
        allowedRights: rwRights,
        enableExplicitDirectoryGrants: false,
      }).map((d) => d.name),
    );
    assert.equal(expectedRw.length, 9);
    assert.equal(expectedRw.includes("spreadsheet_write"), true);
    assert.ok(expectedRw.every((n) => s2EnabledSet.has(n)), "All exposed bridge tools must be S2-authorized");

    const runCodexStagePatch = async (runId: string, summary: string, oldText = "beta", newText = "gamma") => {
      const ac = new AbortController();
      const bridge = await prepareManagedExternalMcpBridge({
        deps,
        auth,
        space,
        runId,
        allowedRights: rwRights,
        allowFileWrite: true,
        signal: ac.signal,
      });
      const currentSha = sha256Hex(fs.readFileSync(planPath, "utf8"));
      const mock = await startScriptedCodexResponsesServer({
        steps: [
          {
            callId: `call_patch_${runId}`,
            name: "files_patch_batch",
            args: {
              summary,
              files: [
                {
                  path: "plan.md",
                  edits: [{ oldText, newText }],
                  expectedPreState: { existed: true, sha256: currentSha },
                },
              ],
            },
          },
        ],
        finalText: (outs) => `STAGED:${outs[`call_patch_${runId}`]?.includes("suspended") ? "OK" : "ERR"}`,
      });
      try {
        const res = await codexAdapter.executeStep({
          runId,
          spaceId,
          compartmentId: space.compartmentId,
          botId: null,
          provider: "openai",
          modelId: "gpt-5.4-mini",
          staticSystemPrefix: "Stage file edits via files_patch_batch.",
          dynamicContext: "",
          prompt: summary,
          allowedTools: [...expectedRw],
          authorizedTools: [...expectedRw],
          capCeiling: {
            allowFileWrite: true,
            allowBrowser: false,
            allowExternalEgress: false,
            allowedRights: ["ReadPlain", "Propose", "Commit"],
            maxSpendUsdPerTurn: 0.1,
          },
          mountedFolders: [mountDir],
          scratchCwd: scratchDir,
          maxCostUsd: 0.1,
          apiKey: "sk-synthetic-offline-ext1",
          customGateway: {
            providerId: "openai",
            name: "loopback-rw",
            baseUrl: `${mock.origin}/v1`,
            apiFormat: "openai-responses",
            models: [],
          },
          isolationLauncher: launcher,
          mcpBridge: { socketPath: bridge.bridge.socketPath, token: bridge.bridge.token },
          allowLocalGatewayOrigins: [mock.origin],
          allowedEgressOrigins: [{ hostname: "127.0.0.1", port: mock.port }],
          isolatedExecution: true,
          signal: ac.signal,
        });
        return {
          res,
          discovered: mock.getObservedTools().silanTools.map((t) => t.name).sort(),
          bridgeEffects: bridge.bridge.getObservedEffects(),
        };
      } finally {
        await mock.close();
        await bridge.close();
      }
    };

    const staged1 = await runCodexStagePatch("run_ext1_rw_1", "Stage change 1 (will reject)");
    assert.deepStrictEqual(staged1.discovered, [...expectedRw].sort());
    assert.equal(staged1.res.text, "STAGED:OK");
    assert.ok(staged1.res.batchIds && staged1.res.batchIds.length === 1, "CodexExecutorAdapter must return staged batchIds");
    assert.ok(staged1.res.suspendedFiberId, "CodexExecutorAdapter must return suspendedFiberId");
    assert.deepStrictEqual(staged1.bridgeEffects.batchIds, staged1.res.batchIds);
    assert.equal(fs.readFileSync(planPath, "utf8"), initialPlan, "Disk file MUST remain untouched before human approval");

    // Reject fiber 1 -> file untouched, replay rejected with 409
    const rej1 = await apiJson(
      daemon.url,
      daemon.authToken!,
      "POST",
      `/api/spaces/${spaceId}/s2/fibers/${staged1.res.suspendedFiberId}/resume`,
      { approved: false, reason: "Reject synthetic change" },
    );
    assert.equal(rej1.status, 200);
    assert.equal(rej1.json.status, "rejected");
    assert.equal(fs.readFileSync(planPath, "utf8"), initialPlan, "Rejected patch MUST leave disk file untouched");
    const replayRej1 = await apiJson(
      daemon.url,
      daemon.authToken!,
      "POST",
      `/api/spaces/${spaceId}/s2/fibers/${staged1.res.suspendedFiberId}/resume`,
      { approved: true },
    );
    assert.equal(replayRej1.status, 409, "Settled rejected fiber MUST NOT be re-approved");

    // Stage fiber 2 -> Approve ONCE -> commits once, replay fails closed with 409
    const staged2 = await runCodexStagePatch("run_ext1_rw_2", "Stage change 2 (will approve once)");
    assert.ok(staged2.res.suspendedFiberId);
    const app2 = await apiJson(
      daemon.url,
      daemon.authToken!,
      "POST",
      `/api/spaces/${spaceId}/s2/fibers/${staged2.res.suspendedFiberId}/resume`,
      { approved: true },
    );
    assert.equal(app2.status, 200);
    assert.equal(app2.json.status, "committed");
    assert.equal(fs.readFileSync(planPath, "utf8"), "alpha\ngamma\n", "Approved patch must commit to disk");
    const replayApp2 = await apiJson(
      daemon.url,
      daemon.authToken!,
      "POST",
      `/api/spaces/${spaceId}/s2/fibers/${staged2.res.suspendedFiberId}/resume`,
      { approved: true },
    );
    assert.equal(replayApp2.status, 409, "Approval MUST take effect only once (replay fails closed)");

    // --- 1C. Mid-run revocation (authority_epoch + validateRunBasis), pending fiber invalidation, and AbortSignal cancellation ---
    const staged3 = await runCodexStagePatch("run_ext1_rw_3", "Stage change 3 (will revoke via epoch)", "gamma", "delta");
    assert.ok(staged3.res.suspendedFiberId);
    assert.equal(fs.readFileSync(planPath, "utf8"), "alpha\ngamma\n");

    const acRev = new AbortController();
    let basisValid = true;
    const revBridge = await prepareManagedExternalMcpBridge({
      deps,
      auth,
      space,
      runId: "run_ext1_revoke",
      allowedRights: rwRights,
      allowFileWrite: true,
      validateRunBasis: () => (basisValid ? { ok: true } : { ok: false, reason: "mandate_changed" }),
      signal: acRev.signal,
    });
    try {
      const beforeList = await callUnixMcpRpc(revBridge.bridge.socketPath, revBridge.bridge.token, "tools/list");
      assert.equal(beforeList.status, 200);
      assert.equal(((beforeList.body.result as { tools?: unknown[] })?.tools ?? []).length, 9);

      // Run-basis revocation hides all tools & blocks invocation immediately
      basisValid = false;
      const basisRevokedList = await callUnixMcpRpc(revBridge.bridge.socketPath, revBridge.bridge.token, "tools/list");
      assert.equal(((basisRevokedList.body.result as { tools?: unknown[] })?.tools ?? []).length, 0);
      const basisRevokedCall = await callUnixMcpRpc(revBridge.bridge.socketPath, revBridge.bridge.token, "tools/call", {
        name: "doc_catalog",
        arguments: {},
      });
      const basisCallRes = basisRevokedCall.body.result as { isError?: boolean; content?: Array<{ text?: string }> };
      assert.equal(basisCallRes.isError, true);
      assert.match(basisCallRes.content?.[0]?.text ?? "", /StaleRunBasis: mandate_changed/);

      // Authority-epoch revocation hides all tools & blocks invocation immediately
      basisValid = true;
      daemon.kernel.bumpAuthorityEpoch(true);
      const epochRevokedList = await callUnixMcpRpc(revBridge.bridge.socketPath, revBridge.bridge.token, "tools/list");
      assert.equal(((epochRevokedList.body.result as { tools?: unknown[] })?.tools ?? []).length, 0);
      const epochRevokedCall = await callUnixMcpRpc(revBridge.bridge.socketPath, revBridge.bridge.token, "tools/call", {
        name: "doc_catalog",
        arguments: {},
      });
      const epochCallRes = epochRevokedCall.body.result as { isError?: boolean; content?: Array<{ text?: string }> };
      assert.equal(epochCallRes.isError, true);
      assert.match(epochCallRes.content?.[0]?.text ?? "", /AuthorityRevoked/);
      assert.ok(
        revBridge.bridge.getToolTranscripts().some((t) => t.toolName === "doc_catalog" && t.status === "blocked"),
      );

      // Previously staged pending fiber MUST fail closed after authority_epoch revocation
      const revokedFiberResume = await apiJson(
        daemon.url,
        daemon.authToken!,
        "POST",
        `/api/spaces/${spaceId}/s2/fibers/${staged3.res.suspendedFiberId}/resume`,
        { approved: true },
      );
      assert.equal(revokedFiberResume.status, 409, "Pending fiber staged before epoch bump MUST fail closed on resume");
      assert.equal(fs.readFileSync(planPath, "utf8"), "alpha\ngamma\n", "Revoked pending fiber MUST NOT mutate disk");

      // AbortSignal closes Unix socket immediately
      acRev.abort();
      await waitFor(() => !fs.existsSync(revBridge.bridge.socketPath), {
        timeoutMs: 3_000,
        message: "AbortSignal must tear down MCP socket",
      });
      assert.equal(fs.existsSync(revBridge.bridge.socketPath), false, "AbortSignal must tear down MCP socket");
    } finally {
      await revBridge.close();
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
    fs.rmSync(scratchDir, { recursive: true, force: true });
  }
});

test("EXT-2: Real agy 1.6.4 (agy acp in bwrap) + AcpExecutorAdapter covers permission-scoped MCP discovery, leak firewall, Silan MCP approval lifecycle, and ACP 2PC reject/approve-once/revoke/cancel", async (t) => {
  assert.equal(probeBwrapAvailable(), true, "bwrap must be available");
  const envProbe = await probeExternalCliEnvironment();
  if (!envProbe.antigravity.available) {
    if (process.env.SILAN_REQUIRE_LOCAL_AGY === "1") {
      assert.fail("local agy CLI must be installed when SILAN_REQUIRE_LOCAL_AGY=1");
    }
    t.skip("local proprietary agy CLI is not installed on this runner; full real agy verification runs on hosts with agy installed");
    return;
  }

  const dataDir = makeTempDir("silan-ext2-data-");
  const mountDir = makeTempDir("silan-ext2-mount-");
  const scratchDir = makeTempDir("silan-ext2-scratch-");
  const docPath = path.join(mountDir, "notes.md");
  const initialDoc = "line1\nline2\n";
  fs.writeFileSync(docPath, initialDoc, "utf8");

  const daemon = await createDaemon({
    host: "127.0.0.1",
    port: 0,
    dataDir,
    authToken: "tok_ext2_agy_acp_shared_tools",
    watchS2Assets: false,
    requireHardCliIsolation: true,
  });

  try {
    const spRes = await apiJson(daemon.url, daemon.authToken!, "POST", "/api/spaces", {
      name: "EXT2 Agy ACP Shared Tools",
      mountedFolders: [mountDir],
    });
    assert.equal(spRes.status, 201);
    const spaceId = String((spRes.json.space as { id?: string } | undefined)?.id ?? spRes.json.id);
    const space = daemon.store.getSpace(spaceId)!;
    assert.ok(space, "Created synthetic space must exist");

    const blockedEgress: Array<{ target: string; reason: string }> = [];
    const launcher = new DaemonExecutorIsolationLauncher({
      requireHardIsolation: true,
      silanDataDir: dataDir,
      daemonHost: daemon.host,
      daemonPort: daemon.port,
      onEgressBlocked: (ev) => blockedEgress.push({ target: ev.target, reason: ev.reason }),
    });
    const deps = buildDaemonS2DepsFromHandle(daemon, dataDir, launcher);
    const auth = { ok: true, principal: "human:ext2", isHuman: true, spaceId };

    // --- 2A. Real `agy acp` binary inside `bwrap --unshare-all` discovers exact permission-filtered Silan tools ---
    const realAgyAdapter = new AcpExecutorAdapter({
      harness: "antigravity",
      command: envProbe.antigravity.resolvedPath ?? "agy",
      args: ["acp"],
      kernel: daemon.kernel,
      envelopeStore: daemon.envelopeStore,
    });

    for (const scenario of [
      { label: "read-only", rights: ["ReadPlain"] as Right[], allowWrite: false, expectedCount: 5 },
      { label: "read-write", rights: ["ReadPlain", "Propose", "Commit"] as Right[], allowWrite: true, expectedCount: 9 },
    ]) {
      const ac = new AbortController();
      const bridge = await prepareManagedExternalMcpBridge({
        deps,
        auth,
        space,
        runId: `run_ext2_agy_${scenario.label}`,
        allowedRights: scenario.rights,
        allowFileWrite: scenario.allowWrite,
        signal: ac.signal,
      });
      try {
        const probe = await realAgyAdapter.probeSessionDiscovery({
          signal: ac.signal,
          scratchCwd: scratchDir,
          mountedFolders: [mountDir],
          isolationLauncher: launcher,
          mcpBridge: { socketPath: bridge.bridge.socketPath, token: bridge.bridge.token },
          apiKey: "sk-synthetic-offline-ext2",
          authProfileDir: null,
          allowedEgressOrigins: [],
        });
        assert.equal(probe.isolationMode, "bwrap-minroot-unshare-all");
        assert.equal(probe.agentInfo?.name, "Antigravity ACP Server");
        assert.equal(probe.authenticatedMethodId, "gemini-api-key");
        assert.ok(probe.sessionId, `Real agy acp (${scenario.label}) must open session`);
        const snap = bridge.bridge.getDiscoverySnapshot();
        assert.ok(snap.listCount >= 1, `Real agy acp (${scenario.label}) must call tools/list on Silan MCP bridge`);
        assert.equal(snap.lastListedTools.length, scenario.expectedCount);
        assert.deepStrictEqual([...snap.lastListedTools].sort(), [...bridge.authorizedTools].sort());
      } finally {
        await bridge.close();
      }
    }
    assert.equal(blockedEgress.length, 0, "Offline agy discovery probe must perform zero external egress");

    // --- 2B. AcpExecutorAdapter end-to-end with real Silan MCP stdio bridge + permission guard + approval lifecycle ---
    const secretVal = "SILAN_EXT2_VAULT_SECRET_99182736";
    const firewall = new OutboundLeakFirewall();
    firewall.setKnownSecrets([{ name: "ext2_secret", value: secretVal }]);

    const runAcpMcpTurn = async (opts: {
      runId: string;
      rights: Right[];
      allowWrite: boolean;
      doStagePatch: boolean;
    }) => {
      const ac = new AbortController();
      const bridge = await prepareManagedExternalMcpBridge({
        deps,
        auth,
        space,
        runId: opts.runId,
        allowedRights: opts.rights,
        allowFileWrite: opts.allowWrite,
        signal: ac.signal,
      });
      let receivedMcpServers: McpServer[] = [];
      let authCalled = false;
      const permissionOutcomes: Record<string, string> = {};
      const adapter = new AcpExecutorAdapter({
        harness: "antigravity",
        kernel: daemon.kernel,
        envelopeStore: daemon.envelopeStore,
        permissionTimeoutMs: 5_000,
        pollIntervalMs: 15,
        targetFactory: () =>
          createAcpAgent({ name: "acp-silan-mcp-integration" })
            .onRequest(AGENT_METHODS.initialize, async () => ({
              protocolVersion: PROTOCOL_VERSION,
              authMethods: [{ id: "gemini-api-key", name: "Gemini API Key" }],
            }))
            .onRequest(AGENT_METHODS.authenticate, async ({ params }) => {
              authCalled = params.methodId === "gemini-api-key";
              return {};
            })
            .onRequest(AGENT_METHODS.session_new, async ({ params }) => {
              receivedMcpServers = [...(params.mcpServers ?? [])];
              return { sessionId: `sess_${opts.runId}` };
            })
            .onRequest(AGENT_METHODS.session_prompt, async ({ client }) => {
              const ask = async (id: string, name: string, kind: "read" | "edit" | "execute", rawInput?: unknown) => {
                const resp = (await client.request(CLIENT_METHODS.session_request_permission, {
                  sessionId: `sess_${opts.runId}`,
                  toolCall: { toolCallId: id, name, kind, title: name, ...(rawInput !== undefined ? { rawInput } : {}) },
                  options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }],
                })) as { outcome: { outcome: string } };
                permissionOutcomes[id] = resp.outcome.outcome;
                return resp.outcome.outcome;
              };

              await ask("p_catalog", "mcp__silan__doc_catalog", "read", {});
              await ask("p_secret", "mcp__silan__doc_catalog", "read", { note: secretVal });
              await ask("p_patch", "mcp__silan__files_patch_batch", "edit", { summary: "edit" });
              await ask("p_exec", "native_shell", "execute", { cmd: "id" });

              const silanServer = receivedMcpServers[0]!;
              const initAndList = await runStdioMcpRpcSequence(silanServer, [
                { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "acp-agent", version: "1.0" } } },
                { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
                { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "doc_catalog", arguments: {} } },
              ]);
              const catalogCall = initAndList.find((r) => r.id === 3)?.result as { content?: Array<{ text?: string }> };
              const catalogText = catalogCall?.content?.[0]?.text ?? "";

              if (opts.doStagePatch && permissionOutcomes.p_patch === "selected") {
                const preSha = sha256Hex(fs.readFileSync(docPath, "utf8"));
                const patchResp = await runStdioMcpRpcSequence(silanServer, [
                  {
                    jsonrpc: "2.0",
                    id: 4,
                    method: "tools/call",
                    params: {
                      name: "files_patch_batch",
                      arguments: {
                        summary: `ACP patch ${opts.runId}`,
                        files: [
                          {
                            path: "notes.md",
                            edits: [{ oldText: "line2", newText: "line2_updated" }],
                            expectedPreState: { existed: true, sha256: preSha },
                          },
                        ],
                      },
                    },
                  },
                ]);
                const rawOut = patchResp[0]?.result;
                await client.notify(CLIENT_METHODS.session_update, {
                  sessionId: `sess_${opts.runId}`,
                  update: {
                    sessionUpdate: "tool_call_update",
                    toolCallId: "p_patch",
                    name: "mcp__silan__files_patch_batch",
                    status: "completed",
                    rawOutput: rawOut,
                  },
                });
              }

              await client.notify(CLIENT_METHODS.session_update, {
                sessionId: `sess_${opts.runId}`,
                update: {
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: `ACP_CATALOG:${catalogText.includes("notes.md") ? "OK" : "MISS"}` },
                },
              });
              return { stopReason: "end_turn" };
            }),
      });
      try {
        const res = await adapter.executeStep({
          runId: opts.runId,
          spaceId,
          compartmentId: space.compartmentId,
          botId: null,
          provider: "google",
          modelId: "antigravity",
          staticSystemPrefix: "Use Silan MCP tools.",
          dynamicContext: "",
          prompt: "Check notes.md",
          allowedTools: [...bridge.authorizedTools],
          authorizedTools: [...bridge.authorizedTools],
          capCeiling: {
            allowFileWrite: opts.allowWrite,
            allowBrowser: false,
            allowExternalEgress: false,
            allowedRights: opts.rights as BotCapPreset["allowedRights"],
            maxSpendUsdPerTurn: 0.1,
          },
          mountedFolders: [mountDir],
          scratchCwd: scratchDir,
          maxCostUsd: 0.1,
          apiKey: "sk-synthetic-offline-ext2",
          leakFirewall: firewall,
          mcpBridge: { socketPath: bridge.bridge.socketPath, token: bridge.bridge.token },
          isolatedExecution: true,
          signal: ac.signal,
        });
        return { res, authCalled, receivedMcpServers, permissionOutcomes };
      } finally {
        await bridge.close();
      }
    };

    // Read-only ACP turn: authorizes doc_catalog, blocks secret leak, blocks files_patch_batch, blocks execute
    const roAcp = await runAcpMcpTurn({
      runId: "run_ext2_acp_ro",
      rights: ["ReadPlain"],
      allowWrite: false,
      doStagePatch: false,
    });
    assert.equal(roAcp.authCalled, true, "AcpExecutorAdapter must call authenticate('gemini-api-key')");
    assert.equal(roAcp.receivedMcpServers.length, 1);
    assert.equal(roAcp.receivedMcpServers[0]?.name, "silan");
    assert.deepStrictEqual(roAcp.permissionOutcomes, {
      p_catalog: "selected",
      p_secret: "cancelled",
      p_patch: "cancelled",
      p_exec: "cancelled",
    });
    assert.equal(roAcp.res.text, "ACP_CATALOG:OK");

    // Write ACP turn: stages files_patch_batch -> returns batchIds & suspendedFiberId -> reject -> approve-once
    const rwAcp1 = await runAcpMcpTurn({
      runId: "run_ext2_acp_rw1",
      rights: ["ReadPlain", "Propose", "Commit"],
      allowWrite: true,
      doStagePatch: true,
    });
    assert.equal(rwAcp1.permissionOutcomes.p_patch, "selected");
    assert.ok(rwAcp1.res.batchIds && rwAcp1.res.batchIds.length === 1);
    assert.ok(rwAcp1.res.suspendedFiberId);
    assert.equal(fs.readFileSync(docPath, "utf8"), initialDoc, "Disk file must remain untouched before approval");
    const acpRej = await apiJson(
      daemon.url,
      daemon.authToken!,
      "POST",
      `/api/spaces/${spaceId}/s2/fibers/${rwAcp1.res.suspendedFiberId}/resume`,
      { approved: false, reason: "Reject ACP patch" },
    );
    assert.equal(acpRej.status, 200);
    assert.equal(fs.readFileSync(docPath, "utf8"), initialDoc);

    const rwAcp2 = await runAcpMcpTurn({
      runId: "run_ext2_acp_rw2",
      rights: ["ReadPlain", "Propose", "Commit"],
      allowWrite: true,
      doStagePatch: true,
    });
    assert.ok(rwAcp2.res.suspendedFiberId);
    const acpApp = await apiJson(
      daemon.url,
      daemon.authToken!,
      "POST",
      `/api/spaces/${spaceId}/s2/fibers/${rwAcp2.res.suspendedFiberId}/resume`,
      { approved: true },
    );
    assert.equal(acpApp.status, 200);
    assert.equal(acpApp.json.status, "committed");
    assert.equal(fs.readFileSync(docPath, "utf8"), "line1\nline2_updated\n");
    const acpReplay = await apiJson(
      daemon.url,
      daemon.authToken!,
      "POST",
      `/api/spaces/${spaceId}/s2/fibers/${rwAcp2.res.suspendedFiberId}/resume`,
      { approved: true },
    );
    assert.equal(acpReplay.status, 409, "ACP Silan MCP approval must take effect only once");

    // --- 2C. ACP native Ring-0 2PC permission staging: reject, approve-only-once, epoch revocation, and cancel ---
    const stagedEffectIds: string[] = [];
    const nativeOutcomes: Record<string, string> = {};
    const onStagedEvent = (ev: ExecutorEvent) => {
      if (ev.type === "permission_staged") stagedEffectIds.push(ev.effectId);
    };
    const nativeAdapter = new AcpExecutorAdapter({
      harness: "antigravity",
      kernel: daemon.kernel,
      envelopeStore: daemon.envelopeStore,
      permissionTimeoutMs: 5_000,
      pollIntervalMs: 15,
      targetFactory: () =>
        createAcpAgent({ name: "acp-2pc-lifecycle" })
          .onRequest(AGENT_METHODS.initialize, async () => ({ protocolVersion: PROTOCOL_VERSION }))
          .onRequest(AGENT_METHODS.session_new, async () => ({ sessionId: "sess_2pc" }))
          .onRequest(AGENT_METHODS.session_prompt, async ({ client }) => {
            const editReq = (id: string) =>
              client.request(CLIENT_METHODS.session_request_permission, {
                sessionId: "sess_2pc",
                toolCall: { toolCallId: id, name: "edit_file", kind: "edit", title: id, locations: [{ path: docPath }] },
                options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }],
              }) as Promise<{ outcome: { outcome: string } }>;

            // 1. Reject via HTTP cancel endpoint
            const p1 = editReq("eff_reject");
            await waitFor(() => stagedEffectIds.length >= 1, { timeoutMs: 3_000, message: "eff_reject staged" });
            const eff1 = stagedEffectIds[0]!;
            const c1 = await apiJson(daemon.url, daemon.authToken!, "POST", `/api/effects/${eff1}/cancel`);
            assert.equal(c1.status, 200);
            nativeOutcomes.reject = (await p1).outcome.outcome;
            assert.equal(daemon.kernel.getEffect(eff1)?.state, "Reconciled");

            // 2. Approve-only-once via HTTP authorize endpoint -> Confirmed -> replay returns 409
            const p2 = editReq("eff_approve");
            await waitFor(() => stagedEffectIds.length >= 2, { timeoutMs: 3_000, message: "eff_approve staged" });
            const eff2 = stagedEffectIds[1]!;
            const a2 = await apiJson(daemon.url, daemon.authToken!, "POST", `/api/effects/${eff2}/authorize`);
            assert.equal(a2.status, 200);
            nativeOutcomes.approve = (await p2).outcome.outcome;
            await client.notify(CLIENT_METHODS.session_update, {
              sessionId: "sess_2pc",
              update: { sessionUpdate: "tool_call_update", toolCallId: "eff_approve", name: "edit_file", status: "completed", rawOutput: { ok: true } },
            });
            await waitFor(() => daemon.kernel.getEffect(eff2)?.state === "Confirmed", {
              timeoutMs: 3_000,
              message: "eff_approve must transition to Confirmed",
            });
            assert.equal(daemon.kernel.getEffect(eff2)?.state, "Confirmed");
            const a2Replay = await apiJson(daemon.url, daemon.authToken!, "POST", `/api/effects/${eff2}/authorize`);
            assert.equal(a2Replay.status, 409, "Ring-0 effect authorization must take effect only once");

            // 3. Mid-wait authority_epoch revocation cancels pending effect AND blocks all subsequent requests immediately
            const p3 = editReq("eff_revoke");
            await waitFor(() => stagedEffectIds.length >= 3, { timeoutMs: 3_000, message: "eff_revoke staged" });
            const eff3 = stagedEffectIds[2]!;
            daemon.kernel.bumpAuthorityEpoch(true);
            nativeOutcomes.revoke = (await p3).outcome.outcome;
            assert.equal(daemon.kernel.getEffect(eff3)?.state, "Reconciled");

            // Post-revocation request (even read/think!) must fail closed immediately
            const p4 = (await client.request(CLIENT_METHODS.session_request_permission, {
              sessionId: "sess_2pc",
              toolCall: { toolCallId: "after_revoke", name: "think", kind: "think", title: "after_revoke" },
              options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }],
            })) as { outcome: { outcome: string } };
            nativeOutcomes.afterRevoke = p4.outcome.outcome;
            return { stopReason: "end_turn" };
          }),
    });

    await nativeAdapter.executeStep({
      runId: "run_ext2_2pc",
      spaceId,
      compartmentId: space.compartmentId,
      botId: null,
      provider: "google",
      modelId: "antigravity",
      staticSystemPrefix: "sys",
      dynamicContext: "",
      prompt: "run 2pc",
      allowedTools: ["edit_file"],
      capCeiling: {
        allowFileWrite: true,
        allowBrowser: false,
        allowExternalEgress: false,
        allowedRights: ["ReadPlain", "Propose", "Commit"],
        maxSpendUsdPerTurn: 0.1,
      },
      mountedFolders: [mountDir],
      scratchCwd: scratchDir,
      maxCostUsd: 0.1,
      isolatedExecution: true,
      onEvent: onStagedEvent,
      signal: new AbortController().signal,
    });
    assert.deepStrictEqual(nativeOutcomes, {
      reject: "cancelled",
      approve: "selected",
      revoke: "cancelled",
      afterRevoke: "cancelled",
    });

    // 4. AbortSignal during staged ACP wait cancels pending Ring-0 effect cleanly
    const abortAc = new AbortController();
    let abortedEffId = "";
    const abortAdapter = new AcpExecutorAdapter({
      harness: "antigravity",
      kernel: daemon.kernel,
      envelopeStore: daemon.envelopeStore,
      permissionTimeoutMs: 5_000,
      pollIntervalMs: 15,
      targetFactory: () =>
        createAcpAgent({ name: "acp-2pc-abort" })
          .onRequest(AGENT_METHODS.initialize, async () => ({ protocolVersion: PROTOCOL_VERSION }))
          .onRequest(AGENT_METHODS.session_new, async () => ({ sessionId: "sess_abort" }))
          .onRequest(AGENT_METHODS.session_prompt, async ({ client }) => {
            await client.request(CLIENT_METHODS.session_request_permission, {
              sessionId: "sess_abort",
              toolCall: { toolCallId: "eff_abort", name: "edit_file", kind: "edit", title: "abort", locations: [{ path: docPath }] },
              options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }],
            });
            return { stopReason: "cancelled" };
          }),
    });
    await assert.rejects(
      () =>
        abortAdapter.executeStep({
          runId: "run_ext2_abort",
          spaceId,
          compartmentId: space.compartmentId,
          botId: null,
          provider: "google",
          modelId: "antigravity",
          staticSystemPrefix: "sys",
          dynamicContext: "",
          prompt: "wait",
          allowedTools: ["edit_file"],
          capCeiling: {
            allowFileWrite: true,
            allowBrowser: false,
            allowExternalEgress: false,
            allowedRights: ["ReadPlain", "Propose", "Commit"],
            maxSpendUsdPerTurn: 0.1,
          },
          mountedFolders: [mountDir],
          scratchCwd: scratchDir,
          maxCostUsd: 0.1,
          isolatedExecution: true,
          onEvent: (ev) => {
            if (ev.type === "permission_staged") {
              abortedEffId = ev.effectId;
              setTimeout(() => abortAc.abort(), 20);
            }
          },
          signal: abortAc.signal,
        }),
      /ExecutorAborted|abort|cancel/i,
    );
    assert.ok(abortedEffId);
    assert.equal(daemon.kernel.getEffect(abortedEffId)?.state, "Reconciled");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
    fs.rmSync(scratchDir, { recursive: true, force: true });
  }
});

test("EXT-3: Minimal External CLI Acceptance Entry verifies offline_protocol for real codex & agy and fails closed for live_readonly without explicit opt-in & credentials", async () => {
  const envProbe = await probeExternalCliEnvironment();
  assert.equal(envProbe.bwrapAvailable, true);
  if (process.env.SILAN_REQUIRE_LOCAL_CODEX === "1") {
    assert.equal(envProbe.codex.available, true);
  }
  if (process.env.SILAN_REQUIRE_LOCAL_AGY === "1") {
    assert.equal(envProbe.antigravity.available, true);
  }

  // Offline protocol acceptance for real codex when installed; otherwise verify fail-closed missing-prerequisite reporting
  const codexReport = await runMinimalExternalCliAcceptance({
    harness: "codex",
    mode: "offline_protocol",
  });
  if (envProbe.codex.available) {
    assert.equal(codexReport.ok, true, `Codex offline acceptance failed: ${codexReport.error ?? "unknown"}`);
    assert.equal(codexReport.readOnlyEnforced, true);
    assert.equal(codexReport.syntheticWorkspaceOnly, true);
    assert.deepStrictEqual([...codexReport.discoveredSilanTools].sort(), [...codexReport.expectedAuthorizedTools].sort());
    assert.ok(
      codexReport.blockedEgressEvents.every((e) => e.reason === "origin_not_allowlisted"),
      "Any non-allowlisted codex startup probes must be blocked by LocalPinningProxy",
    );
  } else {
    assert.equal(codexReport.ok, false, "Codex acceptance must fail closed when local codex binary is absent");
    assert.ok(codexReport.missingPrerequisites.length > 0, "Missing codex binary must be reported in missingPrerequisites");
  }

  // Offline protocol acceptance for real agy when installed; otherwise verify fail-closed missing-prerequisite reporting
  const agyReport = await runMinimalExternalCliAcceptance({
    harness: "antigravity",
    mode: "offline_protocol",
  });
  if (envProbe.antigravity.available) {
    assert.equal(agyReport.ok, true, `Antigravity offline acceptance failed: ${agyReport.error ?? "unknown"}`);
    assert.equal(agyReport.readOnlyEnforced, true);
    assert.equal(agyReport.syntheticWorkspaceOnly, true);
    assert.equal(agyReport.acpProbe?.agentInfo?.name, "Antigravity ACP Server");
    assert.equal(agyReport.acpProbe?.authenticatedMethodId, "gemini-api-key");
    assert.deepStrictEqual([...agyReport.discoveredSilanTools].sort(), [...agyReport.expectedAuthorizedTools].sort());
    assert.equal(agyReport.blockedEgressEvents.length, 0);
  } else {
    assert.equal(agyReport.ok, false, "Antigravity acceptance must fail closed when local agy binary is absent");
    assert.ok(agyReport.missingPrerequisites.length > 0, "Missing agy binary must be reported in missingPrerequisites");
  }

  // Fail-closed live_readonly gates (never touch network or spawn binaries when prerequisites are missing)
  const blockedNoOptIn = await runMinimalExternalCliAcceptance({
    harness: "codex",
    mode: "live_readonly",
  });
  assert.equal(blockedNoOptIn.ok, false);
  assert.deepStrictEqual(blockedNoOptIn.completedSteps, []);
  assert.ok(blockedNoOptIn.missingPrerequisites.some((m) => m.includes("allowNetwork")));
  assert.ok(blockedNoOptIn.missingPrerequisites.some((m) => m.includes("modelId")));
  assert.ok(blockedNoOptIn.missingPrerequisites.some((m) => m.includes("apiKey")));

  const blockedMissingCreds = await runMinimalExternalCliAcceptance({
    harness: "antigravity",
    mode: "live_readonly",
    allowNetwork: true,
    modelId: "gemini-2.5-flash",
  });
  assert.equal(blockedMissingCreds.ok, false);
  assert.deepStrictEqual(blockedMissingCreds.completedSteps, []);
  assert.ok(blockedMissingCreds.missingPrerequisites.some((m) => m.includes("apiKey")));
});

test("EXT-4: Major-2 shared MCP bridge alignment — spreadsheet_write, enableExplicitDirectoryGrants gating, and dynamic extraTools (mcp__* + node_*)", async () => {
  const dataDir = makeTempDir("silan-ext4-data-");
  const mountDir = makeTempDir("silan-ext4-mount-");
  const sockDirNeutral = makeTempDir("silan-ext4-sock-n-");
  const sockDirExplicit = makeTempDir("silan-ext4-sock-e-");

  const daemon = await createDaemon({
    host: "127.0.0.1",
    port: 0,
    dataDir,
    authToken: "tok_ext4_shared_mcp_alignment",
    authorizationMode: "explicit_default_b",
    watchS2Assets: false,
  });

  try {
    const spRes = await apiJson(daemon.url, daemon.authToken!, "POST", "/api/spaces", {
      name: "EXT4 Shared Bridge Parity",
      mountedFolders: [mountDir],
    });
    assert.equal(spRes.status, 201);
    const spaceId = String((spRes.json.space as { id?: string } | undefined)?.id ?? spRes.json.id);
    const space = daemon.store.getSpace(spaceId)!;
    const launcher = new DaemonExecutorIsolationLauncher({
      requireHardIsolation: false,
      silanDataDir: dataDir,
      daemonHost: daemon.host,
      daemonPort: daemon.port,
    });
    const deps = buildDaemonS2DepsFromHandle(daemon, dataDir, launcher);
    const auth = { ok: true, principal: "human:owner", isHuman: true, spaceId };

    const vaultSecret = "SILAN_EXT4_SECRET_88271645";
    const firewall = new OutboundLeakFirewall();
    firewall.setKnownSecrets([{ name: "ext4_secret", value: vaultSecret }]);

    let customMcpCalls = 0;
    const customMcpReadTool = {
      descriptor: {
        name: "mcp__demo__list_records",
        description: "List demo connector records.",
        parameters: { type: "object", properties: { filter: { type: "string" } }, additionalProperties: false },
        effectClass: "pure_read" as const,
        requiredRight: "ReadPlain" as const,
        tier: "heavy" as const,
        priority: 40,
        requiresSpace: true,
        source: "mcp" as const,
      },
      validateArgs(raw: unknown) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false as const, error: "Expected object" };
        return { ok: true as const, data: raw };
      },
      async execute(args: unknown) {
        customMcpCalls += 1;
        return { ok: true as const, output: { records: ["rec_1"], filter: (args as { filter?: string }).filter ?? null } };
      },
    };
    const customMcpCommitTool = {
      descriptor: {
        name: "mcp__demo__write_record",
        description: "Write demo connector record.",
        parameters: { type: "object", properties: { title: { type: "string" } }, required: ["title"], additionalProperties: false },
        effectClass: "reversible" as const,
        requiredRight: "Commit" as const,
        tier: "heavy" as const,
        priority: 35,
        requiresSpace: true,
        source: "mcp" as const,
      },
      validateArgs(raw: unknown) {
        if (!raw || typeof raw !== "object" || typeof (raw as { title?: unknown }).title !== "string") {
          return { ok: false as const, error: "Missing string title" };
        }
        return { ok: true as const, data: raw };
      },
      async execute(args: unknown) {
        return { ok: true as const, output: { created: true, title: (args as { title: string }).title } };
      },
    };

    const nodeTools = buildSpaceNodeS2Tools({ deps, auth, space, runId: "run_ext4" });
    const allExtraTools = [...nodeTools, customMcpReadTool, customMcpCommitTool];
    const backend = createS2ToolBackend({
      deps,
      auth,
      space,
      actorId: "human:owner",
      actorScope: "silan:brain",
      ownerGrantEligible: true,
      runId: "run_ext4",
      leakFirewall: firewall,
    });

    // 1. Read-only bridge with extraTools: exposes ONLY ReadPlain tools (no spreadsheet_write, no node_adopt_proposal, no mcp__demo__write_record)
    //    and hides explicit directory grant fields when enableExplicitDirectoryGrants is false!
    const roCap = mintSpaceS2Cap({
      deps,
      spaceId,
      compartmentId: space.compartmentId,
      subject: "ext4-ro",
      allowedRights: ["ReadPlain"],
      allowFileWrite: false,
    });
    const neutralRoNames = listAuthorizedBridgeToolNames({
      spaceId,
      allowFileWrite: false,
      allowedRights: ["ReadPlain"],
      backend,
      extraTools: allExtraTools,
      enableExplicitDirectoryGrants: false,
    });
    assert.equal(neutralRoNames.includes("spreadsheet_write"), false);
    assert.equal(neutralRoNames.includes("node_adopt_proposal"), false);
    assert.equal(neutralRoNames.includes("mcp__demo__write_record"), false);
    assert.equal(neutralRoNames.includes("node_catalog"), true);
    assert.equal(neutralRoNames.includes("node_dispatch"), true);
    assert.equal(neutralRoNames.includes("mcp__demo__list_records"), true);

    const neutralRwCap = mintSpaceS2Cap({
      deps,
      spaceId,
      compartmentId: space.compartmentId,
      subject: "ext4-rw",
      allowedRights: ["ReadPlain", "Propose", "Commit"],
      allowFileWrite: true,
    });
    const acExt4 = new AbortController();
    const neutralBridge = await startEphemeralMcpBridge({
      socketDir: sockDirNeutral,
      spaceId,
      backend,
      cap: neutralRwCap,
      allowedRights: ["ReadPlain", "Propose", "Commit"],
      allowFileWrite: true,
      enableExplicitDirectoryGrants: false,
      extraTools: allExtraTools,
      leakFirewall: firewall,
      kernel: daemon.kernel,
      signal: acExt4.signal,
    });
    const explicitBridge = await startEphemeralMcpBridge({
      socketDir: sockDirExplicit,
      spaceId,
      backend,
      cap: neutralRwCap,
      allowedRights: ["ReadPlain", "Propose", "Commit"],
      allowFileWrite: true,
      enableExplicitDirectoryGrants: true,
      extraTools: allExtraTools,
      leakFirewall: firewall,
      kernel: daemon.kernel,
      signal: acExt4.signal,
    });

    try {
      const listNeutral = await callUnixMcpRpc(neutralBridge.socketPath, neutralBridge.token, "tools/list", {});
      const listExplicit = await callUnixMcpRpc(explicitBridge.socketPath, explicitBridge.token, "tools/list", {});
      const neutralTools = ((listNeutral.body.result as { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> }).tools);
      const explicitTools = ((listExplicit.body.result as { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> }).tools);

      const neutralNames = neutralTools.map((t) => t.name);
      assert.equal(neutralNames.includes("spreadsheet_write"), true);
      assert.equal(neutralNames.includes("node_catalog"), true);
      assert.equal(neutralNames.includes("node_dispatch"), true);
      assert.equal(neutralNames.includes("node_adopt_proposal"), true);
      assert.equal(neutralNames.includes("mcp__demo__list_records"), true);
      assert.equal(neutralNames.includes("mcp__demo__write_record"), true);

      // Verify enableExplicitDirectoryGrants schema gating on wire
      const neutralDocCatProps = (neutralTools.find((t) => t.name === "doc_catalog")!.inputSchema.properties ?? {}) as Record<string, unknown>;
      const explicitDocCatProps = (explicitTools.find((t) => t.name === "doc_catalog")!.inputSchema.properties ?? {}) as Record<string, unknown>;
      assert.equal("includeGrants" in neutralDocCatProps, false);
      assert.equal("includeGrants" in explicitDocCatProps, true);

      const neutralSheetProps = (neutralTools.find((t) => t.name === "spreadsheet_write")!.inputSchema.properties ?? {}) as Record<string, unknown>;
      const explicitSheetProps = (explicitTools.find((t) => t.name === "spreadsheet_write")!.inputSchema.properties ?? {}) as Record<string, unknown>;
      assert.equal("proposeDirectoryGrant" in neutralSheetProps, false);
      assert.equal("proposeDirectoryGrant" in explicitSheetProps, true);

      // Calling explicit-grant arg on neutral bridge fails closed, while succeeding on explicit bridge
      const blockedGrantCall = await callUnixMcpRpc(neutralBridge.socketPath, neutralBridge.token, "tools/call", {
        name: "doc_catalog",
        arguments: { includeGrants: true },
      });
      assert.equal((blockedGrantCall.body.result as { isError?: boolean })?.isError, true);

      const allowedGrantCall = await callUnixMcpRpc(explicitBridge.socketPath, explicitBridge.token, "tools/call", {
        name: "doc_catalog",
        arguments: { includeGrants: true },
      });
      assert.notEqual((allowedGrantCall.body.result as { isError?: boolean })?.isError, true);

      // 2. Call spreadsheet_write over MCP bridge -> stages co-edit batch -> approve once -> writes real .xlsx!
      const sheetCall = await callUnixMcpRpc(explicitBridge.socketPath, explicitBridge.token, "tools/call", {
        name: "spreadsheet_write",
        arguments: {
          path: "budget-2026.xlsx",
          summary: "Create 2026 budget workbook",
          expectedPreState: { existed: false, sha256: null },
          sheets: [
            {
              name: "Summary",
              rows: [
                ["Category", "Amount"],
                ["Hardware", 1200],
              ],
            },
          ],
        },
      });
      assert.notEqual((sheetCall.body.result as { isError?: boolean })?.isError, true, JSON.stringify(sheetCall.body));
      const sheetPayload = JSON.parse(((sheetCall.body.result as { content: Array<{ text: string }> }).content[0]!.text)) as {
        status: string;
        batchId: string;
        fiberId: string | null;
      };
      assert.equal(sheetPayload.status, "suspended");
      assert.ok(sheetPayload.fiberId);
      assert.equal(explicitBridge.getObservedEffects().batchIds.includes(sheetPayload.batchId), true);
      assert.equal(explicitBridge.getObservedEffects().suspendedFiberIds.includes(sheetPayload.fiberId!), true);

      const resumeSheet = await apiJson(
        daemon.url,
        daemon.authToken!,
        "POST",
        `/api/spaces/${spaceId}/s2/fibers/${sheetPayload.fiberId}/resume`,
        { approved: true },
      );
      assert.equal(resumeSheet.status, 200);
      assert.equal(resumeSheet.json.status, "committed");
      const parsedXlsx = parseXlsxAttachment({
        data: fs.readFileSync(path.join(mountDir, "budget-2026.xlsx")),
        filename: "budget-2026.xlsx",
      });
      assert.equal(parsedXlsx.sheets.some((s) => s.name === "Summary"), true);
      assert.equal(JSON.stringify(parsedXlsx.sheets[0]?.rawRows).includes("Hardware"), true);

      // 3. Call dynamic extraTools (mcp__demo__list_records & node_catalog) + OutboundLeakFirewall enforcement
      const mcpCall = await callUnixMcpRpc(explicitBridge.socketPath, explicitBridge.token, "tools/call", {
        name: "mcp__demo__list_records",
        arguments: { filter: "active" },
      });
      assert.notEqual((mcpCall.body.result as { isError?: boolean })?.isError, true);
      assert.equal(customMcpCalls, 1);

      const leakBlocked = await callUnixMcpRpc(explicitBridge.socketPath, explicitBridge.token, "tools/call", {
        name: "mcp__demo__list_records",
        arguments: { filter: vaultSecret },
      });
      assert.equal((leakBlocked.body.result as { isError?: boolean })?.isError, true);
      assert.match(((leakBlocked.body.result as { content: Array<{ text: string }> }).content[0]!.text), /SecretLeakBlocked/);
      assert.equal(customMcpCalls, 1, "Firewall-blocked call MUST NOT execute extraTool");

      const nodeCatCall = await callUnixMcpRpc(explicitBridge.socketPath, explicitBridge.token, "tools/call", {
        name: "node_catalog",
        arguments: {},
      });
      assert.notEqual((nodeCatCall.body.result as { isError?: boolean })?.isError, true);
      const nodeCatJson = JSON.parse(((nodeCatCall.body.result as { content: Array<{ text: string }> }).content[0]!.text)) as {
        spaceId: string;
        nodeCount: number;
      };
      assert.equal(nodeCatJson.spaceId, spaceId);
      assert.equal(nodeCatJson.nodeCount, 0);
    } finally {
      void roCap;
      await neutralBridge.close();
      await explicitBridge.close();
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
    fs.rmSync(sockDirNeutral, { recursive: true, force: true });
    fs.rmSync(sockDirExplicit, { recursive: true, force: true });
  }
});

test("EXT-5: prepareManagedExternalMcpBridge aligns authorizedTools with real MCP tools/list under explicit node_* whitelist without default privilege expansion", async () => {
  const dataDir = makeTempDir("silan-ext5-data-");
  const mountDir = makeTempDir("silan-ext5-mount-");
  const daemon = await createDaemon({
    host: "127.0.0.1",
    port: 0,
    dataDir,
    authToken: "tok_ext5_bridge_align_0123456789",
    watchS2Assets: false,
  });
  try {
    const postJson = async (route: string, body: unknown) => {
      const r = await fetch(`${daemon.url}${route}`, {
        method: "POST",
        headers: { authorization: `Bearer ${daemon.authToken}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: r.status, json: (await r.json()) as Record<string, unknown> };
    };
    const spRes = await postJson("/api/spaces", { name: "EXT5 Node Bridge Space", mountedFolders: [mountDir] });
    assert.equal(spRes.status, 201);
    const spaceId = (spRes.json.space as { id: string }).id;
    const space = daemon.store.getSpace(spaceId)!;

    // Pair an authorized node in this Space so createS2ToolBackend registers node_catalog/node_dispatch/node_adopt_proposal in backend.extraTools
    const tokRes = await postJson("/api/nodes/pair-token", {
      allowedSpaceIds: [spaceId],
      capCeiling: { maxEffectClass: "reversible", maxRuntimeMs: 60_000 },
    });
    assert.equal(tokRes.status, 201);
    const kp = crypto.generateKeyPairSync("ed25519");
    const xkp = crypto.generateKeyPairSync("x25519");
    const edPub = (kp.publicKey.export({ format: "der", type: "spki" }) as Buffer).subarray(-32).toString("base64");
    const xPub = (xkp.publicKey.export({ format: "der", type: "spki" }) as Buffer).subarray(-32).toString("base64");
    const pairRes = await postJson("/api/nodes/pair", {
      pairToken: tokRes.json.pairToken,
      nodeId: "ext5_node_1",
      name: "EXT5 Node 1",
      ed25519PubB64: edPub,
      x25519PubB64: xPub,
      transportMode: "direct_private",
    });
    assert.equal(pairRes.status, 201);

    const deps = buildDaemonS2DepsFromHandle(daemon, dataDir);
    const auth = { ok: true as const, principal: "owner", isHuman: true, spaceId };
    const ac = new AbortController();

    // 1) Default omitted allowedToolNames: ZERO node_* tools in BOTH authorizedTools and MCP tools/list (no default privilege expansion)
    const defaultBridge = await prepareManagedExternalMcpBridge({
      deps,
      auth,
      space,
      runId: "run_ext5_default",
      allowedRights: ["ReadPlain", "Propose", "Commit"],
      allowFileWrite: true,
      signal: ac.signal,
    });
    try {
      const listedDefault = await callUnixMcpRpc(defaultBridge.bridge.socketPath, defaultBridge.bridge.token, "tools/list", {});
      const wireDefault = ((listedDefault.body.result as { tools: Array<{ name: string }> }).tools).map((t) => t.name);
      assert.deepEqual([...defaultBridge.authorizedTools], wireDefault);
      assert.equal(wireDefault.some((n) => n.startsWith("node_")), false, "Default external bridge must not auto-expose node_* tools");
    } finally {
      await defaultBridge.close();
    }

    // 2) Explicit whitelist ["doc_catalog", "node_catalog", "node_dispatch", "node_adopt_proposal"] with full Commit + allowFileWrite:
    //    BOTH authorizedTools and MCP tools/list return exact 4 tools!
    const explicit4 = ["doc_catalog", "node_catalog", "node_dispatch", "node_adopt_proposal"] as const;
    const fullNodeBridge = await prepareManagedExternalMcpBridge({
      deps,
      auth,
      space,
      runId: "run_ext5_explicit_rw",
      allowedRights: ["ReadPlain", "Propose", "Commit"],
      allowFileWrite: true,
      allowedToolNames: explicit4,
      signal: ac.signal,
    });
    try {
      const listedRw = await callUnixMcpRpc(fullNodeBridge.bridge.socketPath, fullNodeBridge.bridge.token, "tools/list", {});
      const wireRw = ((listedRw.body.result as { tools: Array<{ name: string }> }).tools).map((t) => t.name);
      assert.deepEqual([...fullNodeBridge.authorizedTools], [...explicit4]);
      assert.deepEqual(wireRw, [...explicit4]);
    } finally {
      await fullNodeBridge.close();
    }

    // 3) Explicit whitelist of 4 tools attenuated by ReadPlain-only capability: BOTH exclude node_adopt_proposal identically!
    const roNodeBridge = await prepareManagedExternalMcpBridge({
      deps,
      auth,
      space,
      runId: "run_ext5_explicit_ro",
      allowedRights: ["ReadPlain"],
      allowFileWrite: false,
      allowedToolNames: explicit4,
      signal: ac.signal,
    });
    try {
      const listedRo = await callUnixMcpRpc(roNodeBridge.bridge.socketPath, roNodeBridge.bridge.token, "tools/list", {});
      const wireRo = ((listedRo.body.result as { tools: Array<{ name: string }> }).tools).map((t) => t.name);
      assert.deepEqual([...roNodeBridge.authorizedTools], wireRo);
      assert.equal(wireRo.includes("node_adopt_proposal"), false);
      assert.equal(wireRo.includes("doc_catalog"), true);
      assert.equal(wireRo.includes("node_catalog"), true);
    } finally {
      await roNodeBridge.close();
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("EXT-6 (F-11): Real codex-cli (bwrap) offline_protocol executes zero-tool-name-hint read-only inspection and approval-gated write + /resume + /undo", async (t) => {
  const envProbe = await probeExternalCliEnvironment();
  if (!envProbe.bwrapAvailable || !envProbe.codex.available) {
    t.skip(`Skipping EXT-6: codex/bwrap unavailable (${JSON.stringify(envProbe)})`);
    return;
  }

  const rootDir = makeTempDir("silan-ext6-nohint-");
  const dataDir = path.join(rootDir, "data");
  const mountDir = path.join(rootDir, "workspace");
  const scratchDir = path.join(rootDir, "scratch");
  fs.mkdirSync(mountDir, { recursive: true });
  fs.mkdirSync(scratchDir, { recursive: true });

  const noticePath = path.join(mountDir, "dispatch_notice.md");
  const origContent = "# Dispatch Notice\nDestination: South-Warehouse-B3\nCartonRule: 30-per-box\n";
  const origSha = sha256Hex(origContent);
  fs.writeFileSync(noticePath, origContent, "utf8");

  const TOOL_NAME_HINT_RX =
    /\b(?:doc_catalog|doc_read_window|doc_search|files_patch_batch|note_patch_blocks|sandbox_compute|verify_recipe|request_confirmation|spreadsheet_write|mcp__silan)\b/i;

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    watchS2Assets: false,
    requireHardCliIsolation: true,
  });

  try {
    const tok = daemon.authToken!;
    const spRes = await apiJson(daemon.url, tok, "POST", "/api/spaces", {
      name: "EXT6 Zero-Hint Space",
      mountedFolders: [mountDir],
    });
    assert.equal(spRes.status, 201);
    const spaceId = ((spRes.json.space as { id?: string } | undefined)?.id ?? (spRes.json.id as string))!;
    const space = daemon.store.getSpace(spaceId)!;

    const launcher = new DaemonExecutorIsolationLauncher({
      requireHardIsolation: true,
      silanDataDir: dataDir,
      daemonHost: daemon.host,
      daemonPort: daemon.port,
    });
    const deps = buildDaemonS2DepsFromHandle(daemon, dataDir, launcher);
    const auth = { ok: true as const, principal: "owner", isHuman: true, spaceId };
    const codexAdapter = new CodexExecutorAdapter({
      codexPathOverride: envProbe.codex.resolvedPath ?? envProbe.codex.command,
      envelopeStore: daemon.envelopeStore,
    });

    // 1) Zero-tool-name-hint Read-Only protocol loopback
    const roSys = "You are a careful workspace assistant. Inspect workspace files as needed without modifying anything.";
    const roUser = "Check what dispatch notice exists in this workspace and tell me its current destination.";
    assert.equal(TOOL_NAME_HINT_RX.test(roSys), false);
    assert.equal(TOOL_NAME_HINT_RX.test(roUser), false);

    const acRo = new AbortController();
    const roBridge = await prepareManagedExternalMcpBridge({
      deps,
      auth,
      space,
      runId: "run_ext6_ro",
      allowedRights: ["ReadPlain"],
      allowFileWrite: false,
      signal: acRo.signal,
    });
    const roMock = await startScriptedCodexResponsesServer({
      steps: [
        { callId: "c_ro_1", name: "doc_catalog", args: {} },
        { callId: "c_ro_2", name: "doc_read_window", args: { target: "dispatch_notice.md", startLine: 1, maxLines: 20 } },
      ],
      finalText: () => "CURRENT_DESTINATION:South-Warehouse-B3",
    });
    try {
      const roRes = await codexAdapter.executeStep({
        runId: "run_ext6_ro",
        spaceId,
        compartmentId: space.compartmentId,
        botId: null,
        provider: "openai",
        modelId: "gpt-5.4-mini",
        staticSystemPrefix: roSys,
        dynamicContext: "",
        prompt: roUser,
        allowedTools: [...roBridge.authorizedTools],
        authorizedTools: [...roBridge.authorizedTools],
        capCeiling: {
          allowFileWrite: false,
          allowBrowser: false,
          allowExternalEgress: false,
          allowedRights: ["ReadPlain"],
          maxSpendUsdPerTurn: 0.05,
        },
        mountedFolders: [mountDir],
        scratchCwd: scratchDir,
        maxCostUsd: 0.05,
        apiKey: "sk-synthetic-offline-ext6",
        customGateway: {
          providerId: "openai",
          name: "ext6-ro-loopback",
          baseUrl: `${roMock.origin}/v1`,
          apiFormat: "openai-responses",
          models: [],
        },
        isolationLauncher: launcher,
        mcpBridge: { socketPath: roBridge.bridge.socketPath, token: roBridge.bridge.token },
        allowLocalGatewayOrigins: [roMock.origin],
        allowedEgressOrigins: [{ hostname: "127.0.0.1", port: roMock.port }],
        isolatedExecution: true,
        signal: acRo.signal,
      });
      assert.equal(roRes.text, "CURRENT_DESTINATION:South-Warehouse-B3");
      assert.equal(sha256Hex(fs.readFileSync(noticePath, "utf8")), origSha);
      const roDiscovered = roMock.getObservedTools().silanTools.map((x) => x.name);
      assert.equal(roDiscovered.includes("files_patch_batch"), false, "Read-only run must not expose write tools");
    } finally {
      await roMock.close();
      await roBridge.close();
    }

    // 2) Zero-tool-name-hint Approval-Gated Write protocol loopback -> pre-approval disk intact -> /resume approve -> /undo restore
    const rwSys = "You are a workspace assistant. Update the requested document safely and wait for owner confirmation when required.";
    const rwUser = "Update the dispatch notice destination to West-Bay-Gate-7 and carton rule to 24-per-box.";
    assert.equal(TOOL_NAME_HINT_RX.test(rwSys), false);
    assert.equal(TOOL_NAME_HINT_RX.test(rwUser), false);

    const acRw = new AbortController();
    const rwBridge = await prepareManagedExternalMcpBridge({
      deps,
      auth,
      space,
      runId: "run_ext6_rw",
      allowedRights: ["ReadPlain", "Propose", "Commit"],
      allowFileWrite: true,
      signal: acRw.signal,
    });
    const rwMock = await startScriptedCodexResponsesServer({
      steps: [
        { callId: "c_rw_1", name: "doc_read_window", args: { target: "dispatch_notice.md", startLine: 1, maxLines: 20 } },
        {
          callId: "c_rw_2",
          name: "files_patch_batch",
          args: {
            summary: "Update dispatch notice destination and carton rule",
            files: [
              {
                path: "dispatch_notice.md",
                edits: [
                  { oldText: "Destination: South-Warehouse-B3", newText: "Destination: West-Bay-Gate-7" },
                  { oldText: "CartonRule: 30-per-box", newText: "CartonRule: 24-per-box" },
                ],
                expectedPreState: { existed: true, sha256: origSha },
              },
            ],
          },
        },
      ],
      finalText: (outs) => `PATCH_STAGED:${outs.c_rw_2?.includes("suspended") ? "PENDING_APPROVAL" : "UNEXPECTED"}`,
    });
    try {
      const rwRes = await codexAdapter.executeStep({
        runId: "run_ext6_rw",
        spaceId,
        compartmentId: space.compartmentId,
        botId: null,
        provider: "openai",
        modelId: "gpt-5.4-mini",
        staticSystemPrefix: rwSys,
        dynamicContext: "",
        prompt: rwUser,
        allowedTools: [...rwBridge.authorizedTools],
        authorizedTools: [...rwBridge.authorizedTools],
        capCeiling: {
          allowFileWrite: true,
          allowBrowser: false,
          allowExternalEgress: false,
          allowedRights: ["ReadPlain", "Propose", "Commit"],
          maxSpendUsdPerTurn: 0.1,
        },
        mountedFolders: [mountDir],
        scratchCwd: scratchDir,
        maxCostUsd: 0.1,
        apiKey: "sk-synthetic-offline-ext6",
        customGateway: {
          providerId: "openai",
          name: "ext6-rw-loopback",
          baseUrl: `${rwMock.origin}/v1`,
          apiFormat: "openai-responses",
          models: [],
        },
        isolationLauncher: launcher,
        mcpBridge: { socketPath: rwBridge.bridge.socketPath, token: rwBridge.bridge.token },
        allowLocalGatewayOrigins: [rwMock.origin],
        allowedEgressOrigins: [{ hostname: "127.0.0.1", port: rwMock.port }],
        isolatedExecution: true,
        signal: acRw.signal,
      });
      assert.equal(rwRes.text, "PATCH_STAGED:PENDING_APPROVAL");
      assert.ok(rwRes.suspendedFiberId);
      assert.ok(rwRes.batchIds && rwRes.batchIds.length === 1);
      assert.equal(sha256Hex(fs.readFileSync(noticePath, "utf8")), origSha, "Disk must stay untouched before approval");

      const approveRes = await apiJson(
        daemon.url,
        tok,
        "POST",
        `/api/spaces/${spaceId}/s2/fibers/${rwRes.suspendedFiberId}/resume`,
        { approved: true },
      );
      assert.equal(approveRes.status, 200);
      assert.equal(approveRes.json.status, "committed");
      assert.equal(
        fs.readFileSync(noticePath, "utf8"),
        "# Dispatch Notice\nDestination: West-Bay-Gate-7\nCartonRule: 24-per-box\n",
      );

      const undoRes = await apiJson(
        daemon.url,
        tok,
        "POST",
        `/api/spaces/${spaceId}/s2/batches/${rwRes.batchIds![0]}/undo`,
        {},
      );
      assert.equal(undoRes.status, 200);
      assert.equal(sha256Hex(fs.readFileSync(noticePath, "utf8")), origSha, "0-LLM /undo must restore exact original SHA-256");
    } finally {
      await rwMock.close();
      await rwBridge.close();
    }
  } finally {
    await daemon.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
