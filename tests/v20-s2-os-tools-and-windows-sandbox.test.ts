import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
  getCurrentTools,
  type Context,
} from "@earendil-works/pi-ai";
import { WebSocket } from "ws";
import { createDaemon, type DaemonHandle } from "../apps/daemon/src/index.ts";
import {
  DaemonExecutorIsolationLauncher,
  HardSandboxUnavailableError,
} from "../apps/daemon/src/runtime/executor-isolation-launcher.ts";
import { createS2ToolBackend, mintSpaceS2Cap } from "../apps/daemon/src/s2/tool-backend.ts";
import { SpaceActivityViewSchema } from "../apps/daemon/src/services/space-activity.ts";
import { DEFAULT_S2_PROMPT_BUNDLE } from "../packages/cognition/src/index.ts";
import {
  PERSONAL_INBOX_SPACE_ID,
  PERSONAL_INBOX_SPACE_NAME,
  S2SuspendedFiberStateSchema,
  UpgradePersonalSpaceToSharedResponseSchema,
  WorkQueueResponseSchema,
  type DaemonEvent,
} from "../packages/contracts/src/index.ts";
import {
  resolveSandboxPythonCommand,
  runSandboxedScriptAsync,
  runWindowsRestrictedScriptAsync,
} from "../packages/sandbox/src/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  token: string,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: T; raw: string }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const raw = await res.text();
  let json: T;
  try {
    json = JSON.parse(raw) as T;
  } catch {
    json = { raw } as unknown as T;
  }
  return { status: res.status, json, raw };
}

async function waitFor<T>(
  fn: () => Promise<T | null | undefined> | T | null | undefined,
  timeoutMs = 6_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== null && val !== undefined) return val;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

async function connectWsCollector(baseUrl: string, token: string): Promise<{
  events: DaemonEvent[];
  close: () => Promise<void>;
}> {
  const wsUrl = `${baseUrl.replace(/^http/, "ws")}/ws`;
  const ws = new WebSocket(wsUrl, {
    headers: { authorization: `Bearer ${token}` },
  });
  const events: DaemonEvent[] = [];
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("WS connect timeout")), 4_000);
    ws.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    ws.on("message", (buf) => {
      try {
        const msg = JSON.parse(buf.toString("utf8")) as { type?: string; event?: DaemonEvent };
        if (msg.type === "synced") {
          clearTimeout(timer);
          resolve();
        } else if (msg.type === "event" && msg.event) {
          events.push(msg.event);
        }
      } catch {
        // ignore malformed frames
      }
    });
  });
  return {
    events,
    close: () =>
      new Promise<void>((resolve) => {
        if (ws.readyState === ws.CLOSED) {
          resolve();
          return;
        }
        ws.once("close", () => resolve());
        ws.close();
      }),
  };
}

function getWireToolNames(ctx: Context): string[] {
  const tools = getCurrentTools(ctx.messages);
  const active = tools.length > 0 ? tools : (ctx.tools ?? []);
  return active.map((t) => t.name);
}

function extractToolResultTexts(messages: Context["messages"]): string[] {
  const texts: string[] = [];
  for (const m of messages) {
    if (m.role !== "toolResult") continue;
    if (typeof m.content === "string") {
      texts.push(m.content);
    } else if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part && typeof part === "object" && "text" in part && typeof part.text === "string") {
          texts.push(part.text);
        }
      }
    }
  }
  return texts;
}

function makeS2Deps(daemon: DaemonHandle): Parameters<typeof createS2ToolBackend>[0]["deps"] {
  return {
    ...daemon,
    prestateBudgetBytes: 1024 * 1024,
    getRedactorForAuth: () => daemon.redactor,
    getRedactorForSpace: () => daemon.redactor,
    getLeakFirewallForAuth: () => daemon.leakFirewall,
    getLeakFirewallForSpace: () => daemon.leakFirewall,
    getScannerForSpace: () => daemon.scanner,
    nowMs: () => Date.now(),
  } as unknown as Parameters<typeof createS2ToolBackend>[0]["deps"];
}

test("V20-T2-1: S2 OS Creation Tools (note_create, canvas_create, bot_create) work with 0 mounted folders, emit live WS events, and enforce default-safe Bot capabilities", async () => {
  assert.match(
    DEFAULT_S2_PROMPT_BUNDLE.systemPreamble,
    /calm, natural human language/i,
    "S2 system preamble must guide plain human language instead of internal tool/ID jargon",
  );
  assert.match(DEFAULT_S2_PROMPT_BUNDLE.systemPreamble, /rather than exposing internal tool names/i);

  const dataDir = makeTempDir("silan-v20-t2-os-tools-");
  const seenWireToolSteps: string[][] = [];
  let step = 0;

  const faux = fauxProvider({
    models: [{ id: "deepseek-flash-faux", reasoning: true, contextWindow: 128_000, maxTokens: 4096 }],
  });
  faux.setResponses([
    (ctx) => {
      seenWireToolSteps.push(getWireToolNames(ctx));
      step += 1;
      return fauxAssistantMessage(
        [
          fauxToolCall("activate_tools", {
            toolNames: ["note_create", "canvas_create", "bot_create"],
          }),
        ],
        { stopReason: "toolUse" },
      );
    },
    (ctx) => {
      seenWireToolSteps.push(getWireToolNames(ctx));
      step += 1;
      return fauxAssistantMessage(
        [
          fauxToolCall("note_create", {
            title: "秋季读书计划",
            tags: ["reading", "autumn"],
            blocks: [
              { kind: "heading", content: "重点书单", headingLevel: 2 },
              { kind: "bullet", content: "《系统之美》" },
              { kind: "todo", content: "整理第一章笔记" },
              { kind: "quote", content: "慢即是快。" },
            ],
          }),
          fauxToolCall("canvas_create", {
            title: "灵感导图",
            nodes: [
              { id: "n_topic", label: "核心主题", content: "围绕长期个人知识沉淀" },
              { label: "输入渠道" },
              { label: "每周回顾", kind: "group" },
            ],
            edges: [
              { from: "n_topic", to: "输入渠道", label: "收集" },
              { from: "输入渠道", to: "每周回顾", label: "整理" },
            ],
          }),
          fauxToolCall("bot_create", {
            name: "读书伴侣",
            roleSummary: "帮我梳理阅读摘要与提问",
            systemInstructions: "请用温和、清晰的自然语言协助整理读书笔记与思考问题。",
            bindCurrentSpace: true,
          }),
        ],
        { stopReason: "toolUse" },
      );
    },
    () =>
      fauxAssistantMessage([
        fauxText("已经为你创建好「秋季读书计划」笔记、「灵感导图」白板，以及协作伙伴「读书伴侣」。"),
      ]),
  ]);

  const models = createModels();
  models.setProvider(faux.provider);
  const fauxModel = faux.getModel()!;
  const token = "tok_v20_t2_creation_secret_123456";
  const daemon = await createDaemon({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    authToken: token,
    authenticator: (req) => {
      const raw = req.authorization?.replace(/^Bearer\s+/i, "").trim() ?? "";
      return raw === token ? { ok: true, principal: "lev", isHuman: true } : { ok: false };
    },
    models,
    defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
  });
  const wsClient = await connectWsCollector(daemon.url, token);

  try {
    // Space with ZERO mounted folders!
    const createdSpaceRes = await apiJson<{ space: { id: string; mountedFolders: string[] } }>(
      daemon.url,
      token,
      "POST",
      "/api/spaces",
      { name: "零挂载创作空间" },
    );
    assert.equal(createdSpaceRes.status, 201);
    const spaceId = createdSpaceRes.json.space.id;
    assert.deepEqual(createdSpaceRes.json.space.mountedFolders, []);

    const turnRes = await apiJson<{
      replyText: string;
      turnId: string;
      conversationId: string;
    }>(daemon.url, token, "POST", "/api/runtime/turn", {
      spaceId,
      prompt: "帮我新建一篇秋季读书计划笔记、一张灵感导图白板，再创建一个读书伴侣协作伙伴。",
    });
    assert.equal(turnRes.status, 200, `turn failed: ${turnRes.raw}`);
    assert.equal(step, 2);
    assert.ok(seenWireToolSteps[0]?.includes("activate_tools"));
    assert.ok(seenWireToolSteps[1]?.includes("note_create"));
    assert.ok(seenWireToolSteps[1]?.includes("canvas_create"));
    assert.ok(seenWireToolSteps[1]?.includes("bot_create"));
    assert.match(turnRes.json.replyText, /秋季读书计划/);

    // 1. Verify Note created cleanly in NotesStore with Silan authorship & touchedNotes receipt
    const notes = daemon.noteStore.listNotes({ spaceId });
    assert.equal(notes.length, 1);
    const note = daemon.noteStore.getNote(notes[0]!.id)!;
    assert.equal(note.title, "秋季读书计划");
    assert.deepEqual(note.tags, ["reading", "autumn"]);
    assert.equal(note.blocks.length, 4);
    assert.equal(note.blocks[0]?.kind, "heading");
    assert.equal(note.blocks[0]?.attribution.author, "silan");
    assert.equal(note.blocks[1]?.kind, "list");
    assert.match(note.blocks[2]?.content ?? "", /^- \[ \]/);

    const persistedTurns = await apiJson<{
      turns: Array<{ id: string; touchedNotes?: Array<{ noteId: string; source: string }> }>;
    }>(
      daemon.url,
      token,
      "GET",
      `/api/spaces/${spaceId}/turns?includeRecovery=1&conversationId=${encodeURIComponent(turnRes.json.conversationId)}`,
    );
    const createdTurn = persistedTurns.json.turns.find((t) => t.id === turnRes.json.turnId);
    assert.equal(createdTurn?.touchedNotes?.[0]?.source, "note_create");
    assert.equal(createdTurn?.touchedNotes?.[0]?.noteId, note.id);

    // 2. Verify Canvas created cleanly with auto-grid coordinates and resolved edges
    const canvases = daemon.noteStore.listCanvases({ spaceId });
    assert.equal(canvases.length, 1);
    const canvas = daemon.noteStore.getCanvas(canvases[0]!.id)!;
    assert.equal(canvas.title, "灵感导图");
    assert.equal(canvas.nodes.length, 3);
    assert.equal(canvas.edges.length, 2);
    const coords = new Set(canvas.nodes.map((n) => `${n.x},${n.y}`));
    assert.equal(coords.size, 3, "Auto-grid layout must assign distinct coordinates when x/y are omitted");
    assert.equal(canvas.edges[0]?.fromNode, "n_topic");
    assert.equal(canvas.edges[0]?.toNode, canvas.nodes[1]?.id);

    // 3. Verify Bot created with closed/default-safe external permissions & bound to current Space
    const bots = daemon.store.bots.listBots();
    const bot = bots.find((b) => b.name === "读书伴侣");
    assert.ok(bot, "Expected bot_create to persist new Bot");
    assert.deepEqual(bot.capPreset.allowedRights, ["ReadPlain", "Propose"]);
    assert.equal(bot.capPreset.allowFileWrite, false);
    assert.equal(bot.capPreset.allowBrowser, false);
    assert.equal(bot.capPreset.allowExternalEgress, false);
    assert.deepEqual(bot.capPreset.allowedFallbackProviders, []);
    const spaceBots = daemon.store.bots.listSpaceBots(spaceId);
    assert.ok(spaceBots.some((sb) => sb.botId === bot.id && sb.status === "active"));

    // 4. Verify live WebSocket events arrived over /ws
    await waitFor(() =>
      wsClient.events.some((e) => e.type === "note.created") &&
      wsClient.events.some((e) => e.type === "canvas.created") &&
      wsClient.events.some((e) => e.type === "bot.created")
        ? true
        : null,
    );

    // 5. Verify mounted Bot cannot escalate to create another Bot
    const spaceObj = daemon.store.getSpace(spaceId)!;
    const s2DepsForBot = makeS2Deps(daemon);
    const mountedBotBackend = createS2ToolBackend({
      deps: s2DepsForBot,
      auth: { ok: true, principal: `bot:${bot.id}`, isHuman: false, spaceId },
      space: spaceObj,
      bot,
      actorId: `bot:${bot.id}`,
      runId: "run_bot_escalation_check",
    });
    const botCap = mintSpaceS2Cap({
      deps: s2DepsForBot,
      spaceId,
      compartmentId: spaceObj.compartmentId,
      subject: `bot:${bot.id}`,
      allowedRights: ["ReadPlain", "Propose"],
      allowFileWrite: false,
    });
    await assert.rejects(
      () =>
        mountedBotBackend.botCreate!(
          {
            name: "SubBot",
            systemInstructions: "Try nested bot creation",
            bindCurrentSpace: false,
          },
          { signal: new AbortController().signal, stepIndex: 1, callId: "tc_bot_esc", cap: botCap },
        ),
      /SovereignGateDenied/,
    );
  } finally {
    await wsClient.close();
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V20-T2-2: Windows Honest Restricted Sandbox (windows-restricted) enforces clean env, temp dir snapshot isolation, timeout kill, S2 human confirmation, and external CLI launch", async () => {
  const hostWorkDir = makeTempDir("silan-v20-win-work-");
  const hostMountDir = makeTempDir("silan-v20-win-mount-");
  const hostDataDir = makeTempDir("silan-v20-win-data-");

  fs.writeFileSync(path.join(hostMountDir, "report.txt"), "quarterly-revenue=4200\n", "utf8");
  fs.writeFileSync(path.join(hostMountDir, ".env"), "OPENAI_API_KEY=sk-secret-do-not-copy-1234567890\n", "utf8");
  fs.writeFileSync(path.join(hostMountDir, "secrets.json"), '{"token":"top-secret"}', "utf8");

  const prevSecret = process.env.OPENAI_API_KEY;
  const prevProxy = process.env.HTTPS_PROXY;
  const prevCustom = process.env.SILAN_TEST_HOST_SECRET;
  process.env.OPENAI_API_KEY = "sk-host-env-secret-should-be-stripped-999999";
  process.env.HTTPS_PROXY = "http://evil-proxy.example.invalid:8080";
  process.env.SILAN_TEST_HOST_SECRET = "super-sensitive-user-env";

  try {
    // 1. Fail-closed on win32 when allowWindowsRestricted is NOT granted
    const blocked = await runSandboxedScriptAsync({
      workspaceDir: hostWorkDir,
      commandArgv: ["node", "-e", "console.log('should-not-run')"],
      requireHardIsolation: true,
      platformOverride: "win32",
      silanDataDir: hostDataDir,
    });
    assert.equal(blocked.verdict, "reject");
    assert.equal(blocked.rejectReason, "HardSandboxUnavailable");

    // 2. Honest windows-restricted execution: isolated temp dir, stripped env, read-only input snapshot, masked .env/secrets
    const probeScript = path.join(hostWorkDir, "probe.mjs");
    fs.writeFileSync(
      probeScript,
      [
        `import fs from "node:fs";`,
        `import path from "node:path";`,
        `const mountDir = process.env.SILAN_MOUNT_DIR;`,
        `const files = mountDir ? fs.readdirSync(mountDir).sort() : [];`,
        `const report = mountDir ? fs.readFileSync(path.join(mountDir, "report.txt"), "utf8").trim() : "";`,
        `fs.writeFileSync("local-mutation.txt", "only-in-temp", "utf8");`,
        `console.log(JSON.stringify({`,
        `  cwd: process.cwd(),`,
        `  hasOpenAiKey: Boolean(process.env.OPENAI_API_KEY),`,
        `  hasHttpsProxy: Boolean(process.env.HTTPS_PROXY),`,
        `  hasCustomSecret: Boolean(process.env.SILAN_TEST_HOST_SECRET),`,
        `  noProxy: process.env.NO_PROXY,`,
        `  files,`,
        `  report,`,
        `}));`,
      ].join("\n"),
      "utf8",
    );

    const allowed = await runSandboxedScriptAsync({
      workspaceDir: hostWorkDir,
      scriptPath: probeScript,
      requireHardIsolation: true,
      allowWindowsRestricted: true,
      platformOverride: "win32",
      silanDataDir: hostDataDir,
      roBindMounts: [{ hostPath: hostMountDir, sandboxPath: "/workspace/mounts/0" }],
    });
    assert.equal(allowed.verdict, "accept", `stderr=${allowed.stderr}`);
    assert.equal(allowed.isolationMode, "windows-restricted");
    const probeOut = JSON.parse(allowed.stdout.trim()) as {
      cwd: string;
      hasOpenAiKey: boolean;
      hasHttpsProxy: boolean;
      hasCustomSecret: boolean;
      noProxy: string;
      files: string[];
      report: string;
    };
    assert.match(path.basename(path.dirname(probeOut.cwd)), /^silan-win-sbx-/);
    assert.equal(fs.existsSync(path.dirname(probeOut.cwd)), false, "Isolated temp root must be cleaned up on exit");
    assert.equal(fs.existsSync(path.join(hostWorkDir, "local-mutation.txt")), false, "Live workspace must never be mutated");
    assert.equal(probeOut.hasOpenAiKey, false);
    assert.equal(probeOut.hasHttpsProxy, false);
    assert.equal(probeOut.hasCustomSecret, false);
    assert.equal(probeOut.noProxy, "*");
    assert.deepEqual(probeOut.files, ["report.txt"], "Sensitive .env and secrets.json must be excluded from snapshot");
    assert.equal(probeOut.report, "quarterly-revenue=4200");

    // 3. Python resolution on Windows restricted sandbox
    const pyCmd = resolveSandboxPythonCommand("win32");
    assert.ok(["python", "python3", "py"].includes(pyCmd.command));
    const pyScript = path.join(hostWorkDir, "calc.py");
    fs.writeFileSync(pyScript, "print(6 * 7)\n", "utf8");
    const pyRes = await runWindowsRestrictedScriptAsync({
      workspaceDir: hostWorkDir,
      commandArgv: ["python3", pyScript],
      platformOverride: "win32",
      silanDataDir: hostDataDir,
    });
    assert.equal(pyRes.isolationMode, "windows-restricted");
    if (pyRes.verdict === "accept") {
      assert.equal(pyRes.stdout.trim(), "42");
    }

    // 4. Hard timeout enforcement terminates hung script cleanly
    const hangScript = path.join(hostWorkDir, "hang.mjs");
    fs.writeFileSync(hangScript, "setInterval(() => {}, 1000);\n", "utf8");
    const timedOut = await runWindowsRestrictedScriptAsync({
      workspaceDir: hostWorkDir,
      scriptPath: hangScript,
      timeoutMs: 250,
      platformOverride: "win32",
      silanDataDir: hostDataDir,
    });
    assert.equal(timedOut.isolationMode, "windows-restricted");
    assert.equal(timedOut.verdict, "reject");
    assert.equal(timedOut.rejectReason, "SandboxTimeout");

    // 5. S2 sandboxCompute on win32 pauses for human confirmation before first run, then runs windows-restricted
    const faux = fauxProvider({
      models: [{ id: "win-sbx-faux", reasoning: false, contextWindow: 64_000, maxTokens: 2048 }],
    });
    const models = createModels();
    models.setProvider(faux.provider);
    const fauxModel = faux.getModel()!;
    const daemonDir = makeTempDir("silan-v20-win-daemon-");
    const token = "tok_v20_win_sbx_secret_123456";
    const daemon = await createDaemon({
      dataDir: daemonDir,
      host: "127.0.0.1",
      port: 0,
      authToken: token,
      models,
      defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
    });
    try {
      const spRes = await apiJson<{ space: { id: string } }>(daemon.url, token, "POST", "/api/spaces", {
        name: "Windows 计算空间",
      });
      const space = daemon.store.getSpace(spRes.json.space.id)!;
      const deps = makeS2Deps(daemon);
      const backend = createS2ToolBackend({
        deps,
        auth: { ok: true, principal: "lev", isHuman: true },
        space,
        bot: null,
        actorId: "human:lev",
        runId: "run_win_confirm_1",
        platform: "win32",
      });
      const cap = mintSpaceS2Cap({
        deps,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        subject: "brain",
        allowedRights: ["ReadPlain", "Propose", "Commit"],
        allowFileWrite: false,
      });

      const firstAttempt = (await backend.sandboxCompute(
        { language: "node", code: "console.log(21 + 21)", timeoutMs: 5_000 },
        { signal: new AbortController().signal, stepIndex: 1, callId: "tc_win_sbx_1", cap },
      )) as { status?: string; suspended?: boolean; fiberId?: string; isolationMode?: string };
      assert.equal(firstAttempt.status, "suspended");
      assert.equal(firstAttempt.suspended, true);
      assert.equal(firstAttempt.isolationMode, "windows-restricted");
      assert.ok(firstAttempt.fiberId);

      // Approve the Windows restricted confirmation fiber through the real HTTP 2PC fiber resume endpoint
      const resumeRes = await apiJson<{ status?: string }>(
        daemon.url,
        token,
        "POST",
        `/api/spaces/${space.id}/s2/fibers/${firstAttempt.fiberId}/resume`,
        { approved: true, continueRun: false },
      );
      assert.equal(resumeRes.status, 200, resumeRes.raw);

      const confirmedAttempt = (await backend.sandboxCompute(
        { language: "node", code: "console.log(21 + 21)", timeoutMs: 5_000 },
        { signal: new AbortController().signal, stepIndex: 2, callId: "tc_win_sbx_2", cap },
      )) as { isolationMode?: string; verdict?: string; stdout?: string };
      assert.equal(confirmedAttempt.isolationMode, "windows-restricted");
      assert.equal(confirmedAttempt.verdict, "accept");
      assert.equal(confirmedAttempt.stdout?.trim(), "42");
    } finally {
      await daemon.close();
      fs.rmSync(daemonDir, { recursive: true, force: true });
    }

    // 6. DaemonExecutorIsolationLauncher on win32: requires confirmation, then prepares clean-env temp workspace
    const unconfirmedLauncher = new DaemonExecutorIsolationLauncher({
      silanDataDir: hostDataDir,
      platform: "win32",
    });
    await assert.rejects(
      () =>
        unconfirmedLauncher.prepareLaunch({
          harness: "codex",
          commandArgv: [process.execPath, "-e", "console.log('denied')"],
          scratchCwd: hostWorkDir,
          mcpSocketPath: path.join(hostWorkDir, "mcp.sock"),
          signal: new AbortController().signal,
        }),
      (err) => err instanceof HardSandboxUnavailableError,
    );

    const confirmedLauncher = new DaemonExecutorIsolationLauncher({
      silanDataDir: hostDataDir,
      platform: "win32",
      allowWindowsRestricted: true,
    });
    const prepared = await confirmedLauncher.prepareLaunch({
      harness: "codex",
      commandArgv: [
        process.execPath,
        "-e",
        "console.log(JSON.stringify({ cwd: process.cwd(), secret: Boolean(process.env.OPENAI_API_KEY) }))",
      ],
      scratchCwd: hostWorkDir,
      mcpSocketPath: path.join(hostWorkDir, "mcp.sock"),
      signal: new AbortController().signal,
    });
    assert.equal(String(prepared.isolationMode), "windows-restricted");
    assert.equal(Boolean(prepared.env.OPENAI_API_KEY), false);
    assert.match(path.basename(path.dirname(prepared.cwd)), /^silan-cli-iso-codex-/);
    const cliChild = spawn(prepared.command, prepared.args, {
      cwd: prepared.cwd,
      env: prepared.env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let cliStdout = "";
    cliChild.stdout?.on("data", (chunk: Buffer | string) => {
      cliStdout += chunk.toString();
    });
    await new Promise<void>((resolve) => cliChild.once("close", () => resolve()));
    const parsedCli = JSON.parse(cliStdout.trim()) as { cwd: string; secret: boolean };
    assert.equal(parsedCli.secret, false);
    const isolatedCliRoot = path.dirname(prepared.cwd);
    await prepared.cleanup();
    assert.equal(fs.existsSync(isolatedCliRoot), false);
  } finally {
    if (prevSecret === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevSecret;
    if (prevProxy === undefined) delete process.env.HTTPS_PROXY;
    else process.env.HTTPS_PROXY = prevProxy;
    if (prevCustom === undefined) delete process.env.SILAN_TEST_HOST_SECRET;
    else process.env.SILAN_TEST_HOST_SECRET = prevCustom;
    fs.rmSync(hostWorkDir, { recursive: true, force: true });
    fs.rmSync(hostMountDir, { recursive: true, force: true });
    fs.rmSync(hostDataDir, { recursive: true, force: true });
  }
});

test("V20-T2-3: Interactive supervised S2 sessions run subtask_start/status/result/cancel with enableDetachedRuns=false and stream live collaboration.* events over /ws", async () => {
  const dataDir = makeTempDir("silan-v20-t2-subagent-");
  let startedRunId = "";
  let cancelTargetRunId = "";
  let parentTurnStep = 0;

  const faux = fauxProvider({
    models: [{ id: "subagent-live-faux", reasoning: false, contextWindow: 128_000, maxTokens: 4096 }],
  });
  let fastChildStep = 0;
  const routeSubagentTurn = async (ctx: Context) => {
    const firstUserMsg = ctx.messages.find((m) => m.role === "user");
    const firstUserStr = JSON.stringify(firstUserMsg?.content ?? "");
    if (firstUserStr.includes("SUBTASK_SLOW_FOR_CANCEL")) {
      await new Promise((r) => setTimeout(r, 800));
      return fauxAssistantMessage([
        fauxText(
          JSON.stringify({
            summary: "Slow subtask finished",
            claims: ["Checked slow path"],
            disagreements: [],
            evidenceCandidates: [],
          }),
        ),
      ]);
    }
    if (firstUserStr.includes("SUBTASK_FAST_SUMMARY")) {
      fastChildStep += 1;
      if (fastChildStep === 1) {
        return fauxAssistantMessage([fauxToolCall("doc_catalog", {})], { stopReason: "toolUse" });
      }
      return fauxAssistantMessage([
        fauxText(
          JSON.stringify({
            summary: "子代理已完成空间目录核查。",
            claims: ["空间当前包含 1 篇欢迎摘要。"],
            disagreements: [],
            evidenceCandidates: [],
          }),
        ),
      ]);
    }

    parentTurnStep += 1;
    if (parentTurnStep === 1) {
      return fauxAssistantMessage(
        [
          fauxToolCall("activate_tools", {
            toolNames: ["subtask_start", "subtask_status", "subtask_result", "subtask_cancel"],
          }),
        ],
        { stopReason: "toolUse" },
      );
    }
    if (parentTurnStep === 2) {
      return fauxAssistantMessage(
        [
          fauxToolCall("subtask_start", {
            goal: "SUBTASK_FAST_SUMMARY: 核查当前空间笔记概况",
            allowWorkspaceRead: true,
          }),
          fauxToolCall("subtask_start", {
            goal: "SUBTASK_SLOW_FOR_CANCEL: 次要背景检索",
            allowWorkspaceRead: false,
          }),
        ],
        { stopReason: "toolUse" },
      );
    }
    if (parentTurnStep === 3) {
      const seenRunIds: string[] = [];
      for (const txt of extractToolResultTexts(ctx.messages)) {
        try {
          const parsed = JSON.parse(txt) as { runId?: string };
          if (parsed.runId && !seenRunIds.includes(parsed.runId)) {
            seenRunIds.push(parsed.runId);
          }
        } catch {
          // ignore non-json tool outputs
        }
      }
      startedRunId = seenRunIds[0] ?? "";
      cancelTargetRunId = seenRunIds[1] ?? "";
      // Cancel slow subtask immediately while still in-flight, and wait briefly for fast subtask to finish
      await new Promise((r) => setTimeout(r, 250));
      return fauxAssistantMessage(
        [
          fauxToolCall("subtask_cancel", {
            runId: cancelTargetRunId,
            reason: "主任务已获得足够结论",
          }),
          fauxToolCall("subtask_status", { runId: startedRunId }),
          fauxToolCall("subtask_result", { runId: startedRunId }),
        ],
        { stopReason: "toolUse" },
      );
    }
    return fauxAssistantMessage([fauxText("子代理核查已完成，并取消了多余的背景检索。")]);
  };
  faux.setResponses(Array.from({ length: 16 }, () => routeSubagentTurn));

  const models = createModels();
  models.setProvider(faux.provider);
  const fauxModel = faux.getModel()!;
  const token = "tok_v20_subagent_live_secret_123456";
  // Default daemon: enableDetachedRuns is NOT set (remains false!)
  const daemon = await createDaemon({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    authToken: token,
    authenticator: (req) => {
      const raw = req.authorization?.replace(/^Bearer\s+/i, "").trim() ?? "";
      return raw === token ? { ok: true, principal: "lev", isHuman: true } : { ok: false };
    },
    models,
    defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
  });
  const wsClient = await connectWsCollector(daemon.url, token);

  try {
    const health = await apiJson<{ enableDetachedRuns: boolean }>(
      daemon.url,
      token,
      "GET",
      "/api/health",
    );
    assert.equal(health.json.enableDetachedRuns, false);

    const spRes = await apiJson<{ space: { id: string } }>(daemon.url, token, "POST", "/api/spaces", {
      name: "子代理实时协作空间",
    });
    const spaceId = spRes.json.space.id;

    // Interactive streaming SSE turn (`stream: true`) registers supervised interactive subtask session
    const sseRes = await fetch(`${daemon.url}/api/runtime/turn`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        spaceId,
        prompt: "请派子代理核查当前空间目录并返回结果。",
        stream: true,
      }),
    });
    assert.equal(sseRes.status, 200);
    const sseText = await sseRes.text();
    assert.match(sseText, /子代理核查已完成/);
    assert.ok(startedRunId.length > 0, "Expected subtask_start to return a real runId");
    assert.ok(cancelTargetRunId.length > 0, "Expected second subtask_start to return a cancelable runId");
    assert.equal(parentTurnStep, 4);

    await waitFor(() => {
      const types = new Set(wsClient.events.map((e) => e.type));
      return types.has("collaboration.running") &&
        types.has("collaboration.step_progress") &&
        types.has("collaboration.completed") &&
        types.has("collaboration.cancelled")
        ? true
        : null;
    });

    const progressEv = wsClient.events.find(
      (e) => e.type === "collaboration.step_progress" && e.entityId === startedRunId,
    );
    assert.ok(progressEv, "Expected live collaboration.step_progress WS event for active sub-agent");
  } finally {
    await wsClient.close();
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V20-T2-4: Space-less 'personal' chat auto-provisions hidden spc_personal_inbox, honors providerId/gatewayId/modelId/thinkingEffort overrides, and populates GET /api/work-queue without raw chat spam", async () => {
  const dataDir = makeTempDir("silan-v20-t2-personal-wq-");
  const seenOptions: Array<Record<string, unknown>> = [];

  const faux = fauxProvider({
    models: [
      { id: "default-chat-m1", reasoning: true, contextWindow: 128_000, maxTokens: 4096 },
      { id: "override-reasoner-m2", reasoning: true, contextWindow: 128_000, maxTokens: 4096 },
    ],
  });
  faux.setResponses([
    (_ctx, opts) => {
      seenOptions.push((opts ?? {}) as Record<string, unknown>);
      return fauxAssistantMessage([fauxText("你好！这里是思岚全局对话。")]);
    },
    (_ctx, opts) => {
      seenOptions.push((opts ?? {}) as Record<string, unknown>);
      return fauxAssistantMessage([fauxText("已通过指定模型与深度思考模式回复。")]);
    },
    () =>
      fauxAssistantMessage(
        [fauxToolCall("activate_tools", { toolNames: ["request_confirmation"] })],
        { stopReason: "toolUse" },
      ),
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall("request_confirmation", {
            summary: "确认归档上周草稿并整理周报摘要",
          }),
        ],
        { stopReason: "toolUse" },
      ),
  ]);

  const models = createModels();
  models.setProvider(faux.provider);
  const defaultModel = faux.models[0]!;
  const token = "tok_v20_personal_wq_secret_123456";
  const daemon = await createDaemon({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    authToken: token,
    models,
    defaultModel: { provider: defaultModel.provider, modelId: defaultModel.id },
  });

  try {
    // 1. Omitted spaceId defaults to "personal" -> lazily provisions hidden "spc_personal_inbox" ("思岚对话")
    const omittedTurn = await apiJson<{ spaceId: string; conversationId: string; replyText: string }>(
      daemon.url,
      token,
      "POST",
      "/api/runtime/turn",
      { prompt: "你好，思岚！" },
    );
    assert.equal(omittedTurn.status, 200, omittedTurn.raw);
    assert.equal(omittedTurn.json.spaceId, PERSONAL_INBOX_SPACE_ID);
    assert.match(omittedTurn.json.replyText, /思岚全局对话/);

    // Excluded from default GET /api/spaces folder listing, included when ?includeSystem=1
    const defaultSpaces = await apiJson<{ spaces: Array<{ id: string; name: string }> }>(
      daemon.url,
      token,
      "GET",
      "/api/spaces",
    );
    assert.equal(defaultSpaces.status, 200);
    assert.equal(defaultSpaces.json.spaces.length, 0, "spc_personal_inbox must never pollute default GET /api/spaces");

    const systemSpaces = await apiJson<{ spaces: Array<{ id: string; name: string }> }>(
      daemon.url,
      token,
      "GET",
      "/api/spaces?includeSystem=1",
    );
    assert.equal(systemSpaces.status, 200);
    assert.equal(systemSpaces.json.spaces.length, 1);
    assert.equal(systemSpaces.json.spaces[0]?.id, PERSONAL_INBOX_SPACE_ID);
    assert.equal(systemSpaces.json.spaces[0]?.name, PERSONAL_INBOX_SPACE_NAME);

    // 2. Personal conversation & turns endpoints
    const newConvRes = await apiJson<{ conversation: { id: string; spaceId: string; title: string } }>(
      daemon.url,
      token,
      "POST",
      "/api/spaces/personal/conversations",
      { title: "随手记对话" },
    );
    assert.equal(newConvRes.status, 201);
    assert.equal(newConvRes.json.conversation.spaceId, PERSONAL_INBOX_SPACE_ID);

    // 3. Per-turn providerId + modelId + thinkingEffort override & validation
    const badGateway = await apiJson<{ error: string }>(
      daemon.url,
      token,
      "POST",
      "/api/runtime/turn",
      {
        spaceId: "personal",
        gatewayId: "gw_nonexistent",
        prompt: "测试无效网关",
      },
    );
    assert.equal(badGateway.status, 400);
    assert.match(badGateway.json.error, /GatewayNotConfigured/);

    const overrideTurn = await apiJson<{
      replyText: string;
      modelResult: { modelId: string; provider: string };
    }>(
      daemon.url,
      token,
      "POST",
      "/api/runtime/turn",
      {
        spaceId: "personal",
        conversationId: newConvRes.json.conversation.id,
        providerId: defaultModel.provider,
        modelId: "override-reasoner-m2",
        thinkingEffort: "high",
        prompt: "用深度思考帮我规划本周目标",
      },
    );
    assert.equal(overrideTurn.status, 200, overrideTurn.raw);
    assert.equal(overrideTurn.json.modelResult.modelId, "override-reasoner-m2");
    assert.equal(seenOptions[1]?.reasoning, "high");

    const listConvs = await apiJson<{ conversations: Array<{ id: string }> }>(
      daemon.url,
      token,
      "GET",
      "/api/spaces/personal/conversations",
    );
    assert.equal(listConvs.status, 200);
    assert.equal(listConvs.json.conversations.length, 2);

    const listTurns = await apiJson<{ turns: Array<{ id: string }> }>(
      daemon.url,
      token,
      "GET",
      "/api/spaces/personal/turns",
    );
    assert.equal(listTurns.status, 200);
    assert.equal(listTurns.json.turns.length, 2);

    // 4. Suspend a confirmation fiber + complete a collaboration, then query GET /api/work-queue
    const suspendTurn = await apiJson<{ suspendedFiberId?: string | null }>(
      daemon.url,
      token,
      "POST",
      "/api/runtime/turn",
      {
        spaceId: "personal",
        prompt: "归档上周草稿前请先让我确认",
      },
    );
    assert.equal(suspendTurn.status, 200, suspendTurn.raw);
    assert.ok(suspendTurn.json.suspendedFiberId);

    // Create a user Space + Bot + Collaboration (1 planned, 1 cancelled/completed) to verify cross-space aggregation
    const workSp = (
      await apiJson<{ space: { id: string } }>(daemon.url, token, "POST", "/api/spaces", {
        name: "产品企画空间",
      })
    ).json.space;
    const botA = (
      await apiJson<{ bot: { id: string } }>(daemon.url, token, "POST", "/api/bots", {
        name: "调研助手",
        handle: "research-helper",
        personaPrompt: "Research helper",
      })
    ).json.bot;
    const botB = (
      await apiJson<{ bot: { id: string } }>(daemon.url, token, "POST", "/api/bots", {
        name: "审校助手",
        handle: "review-helper",
        personaPrompt: "Review helper",
      })
    ).json.bot;
    await apiJson(daemon.url, token, "POST", `/api/spaces/${workSp.id}/bots`, { botId: botA.id });
    await apiJson(daemon.url, token, "POST", `/api/spaces/${workSp.id}/bots`, { botId: botB.id });

    const queuedCollabRes = await apiJson<{ run: { id: string } }>(
      daemon.url,
      token,
      "POST",
      `/api/spaces/${workSp.id}/collaborations`,
      {
        goal: "对比三款竞品的上手流程",
        requireHeterogeneous: false,
        allowHomogeneousOverride: true,
        participants: [
          { botId: botA.id, roleLabel: "调研" },
          { botId: botB.id, roleLabel: "审校" },
        ],
      },
    );
    assert.equal(queuedCollabRes.status, 201, queuedCollabRes.raw);
    const queuedCollab = queuedCollabRes.json.run;

    const settledCollabRes = await apiJson<{ run: { id: string } }>(
      daemon.url,
      token,
      "POST",
      `/api/spaces/${workSp.id}/collaborations`,
      {
        goal: "整理用户访谈提纲",
        requireHeterogeneous: false,
        allowHomogeneousOverride: true,
        participants: [
          { botId: botA.id, roleLabel: "调研" },
          { botId: botB.id, roleLabel: "审校" },
        ],
      },
    );
    assert.equal(settledCollabRes.status, 201, settledCollabRes.raw);
    const settledCollab = settledCollabRes.json.run;
    await apiJson(daemon.url, token, "POST", `/api/collaborations/${settledCollab.id}/cancel`, {
      reason: "已完成大纲定稿",
    });

    const wqRes = await apiJson(daemon.url, token, "GET", "/api/work-queue");
    assert.equal(wqRes.status, 200, wqRes.raw);
    const wq = WorkQueueResponseSchema.parse(wqRes.json);

    assert.ok(
      wq.pendingConfirmations.some(
        (p) =>
          p.id === suspendTurn.json.suspendedFiberId &&
          p.spaceId === PERSONAL_INBOX_SPACE_ID &&
          p.spaceName === PERSONAL_INBOX_SPACE_NAME,
      ),
      "Expected suspended S2 confirmation in pendingConfirmations",
    );
    assert.ok(
      wq.activeRuns.some((r) => r.id === queuedCollab.id && r.kind === "collaboration" && r.status === "queued"),
      "Expected planned collaboration in activeRuns with status='queued'",
    );
    assert.ok(
      wq.recentCompleted.some((c) => c.id === settledCollab.id && c.kind === "collaboration"),
      "Expected terminal collaboration in recentCompleted",
    );
    assert.equal(
      wq.recentCompleted.some((c) => c.kind === "chat"),
      false,
      "Raw synchronous chat history turns must NEVER pollute recentCompleted",
    );
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V20-T2-5: POST /api/spaces/:id/upgrade-shared upgrades Personal Space with real invite & event, and Space Activity excludes runtime.turn / turn:model spam", async () => {
  const dataDir = makeTempDir("silan-v20-t2-upgrade-activity-");
  const faux = fauxProvider({
    models: [{ id: "activity-clean-m1", reasoning: false, contextWindow: 128_000, maxTokens: 4096 }],
  });
  faux.setResponses([
    () => fauxAssistantMessage([fauxText("第一轮普通对话回复。")]),
    () =>
      fauxAssistantMessage(
        [fauxToolCall("activate_tools", { toolNames: ["note_create"] })],
        { stopReason: "toolUse" },
      ),
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall("note_create", {
            title: "共享旅行清单",
            blocks: [{ kind: "todo", content: "预订高铁票" }],
          }),
        ],
        { stopReason: "toolUse" },
      ),
    () => fauxAssistantMessage([fauxText("已创建共享旅行清单。")]),
  ]);

  const models = createModels();
  models.setProvider(faux.provider);
  const fauxModel = faux.getModel()!;
  const token = "tok_v20_upgrade_act_secret_123456";
  const daemon = await createDaemon({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    authToken: token,
    authenticator: (req) => {
      const raw = req.authorization?.replace(/^Bearer\s+/i, "").trim() ?? "";
      return raw === token ? { ok: true, principal: "lev", isHuman: true } : { ok: false };
    },
    models,
    defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
  });
  const wsClient = await connectWsCollector(daemon.url, token);

  try {
    const spRes = await apiJson<{ space: { id: string; name: string } }>(
      daemon.url,
      token,
      "POST",
      "/api/spaces",
      {
        name: "端午家庭出游",
        description: "行程与预算协同",
      },
    );
    const spaceId = spRes.json.space.id;

    // Run 2 chat turns (one pure chat, one creating a note) + emit a collaboration.step_progress micro-event
    const t1 = await apiJson(daemon.url, token, "POST", "/api/runtime/turn", {
      spaceId,
      prompt: "我们先聊聊去哪里玩",
    });
    assert.equal(t1.status, 200, t1.raw);

    const t2 = await apiJson(daemon.url, token, "POST", "/api/runtime/turn", {
      spaceId,
      prompt: "帮我建一篇共享旅行清单笔记",
    });
    assert.equal(t2.status, 200, t2.raw);

    daemon.store.emitEvent({
      type: "collaboration.step_progress",
      spaceId,
      entityId: "col_progress_noise",
      authorityEpoch: daemon.kernel.getAuthorityEpoch(),
      payload: { runId: "col_progress_noise", eventKind: "tool_update", toolName: "doc_search" },
    });

    // 1. Verify Space Activity contains note.created and ZERO runtime.turn / turn:model / collaboration.step_progress spam
    const actRes = await apiJson(daemon.url, token, "GET", `/api/spaces/${spaceId}/activity`);
    assert.equal(actRes.status, 200, actRes.raw);
    const actView = SpaceActivityViewSchema.parse(actRes.json);
    const actions = actView.items.map((item) => item.action);
    assert.ok(actions.includes("note.created"), "Expected real note.created activity");
    assert.equal(actions.includes("runtime.turn"), false, "runtime.turn must be excluded from Space Activity");
    assert.equal(
      actions.includes("collaboration.step_progress"),
      false,
      "collaboration.step_progress must be excluded from Space Activity",
    );
    assert.equal(
      actView.items.some(
        (item) => (item.target.id ?? "").includes("turn:model") || JSON.stringify(item).includes("runtime.turn"),
      ),
      false,
      "Raw turn:model spam must never appear in Space Activity",
    );

    // 2. Upgrade Personal Space -> Shared Space
    const upgrade1 = await apiJson(
      daemon.url,
      token,
      "POST",
      `/api/spaces/${spaceId}/upgrade-shared`,
      { inviteeLabel: "小周", role: "editor" },
    );
    assert.equal(upgrade1.status, 201, upgrade1.raw);
    const parsedUpgrade1 = UpgradePersonalSpaceToSharedResponseSchema.parse(upgrade1.json);
    assert.equal(parsedUpgrade1.ok, true);
    assert.equal(parsedUpgrade1.spaceId, spaceId);
    assert.equal(parsedUpgrade1.alreadyShared, false);
    assert.match(parsedUpgrade1.sharedSpaceId, /^shspc_/);
    assert.equal(parsedUpgrade1.invite.role, "editor");
    assert.equal(parsedUpgrade1.invite.inviteeLabel, "小周");
    assert.ok(parsedUpgrade1.invite.inviteToken.length >= 16);

    await waitFor(() =>
      wsClient.events.some(
        (e) =>
          e.type === "space.upgraded_to_shared" &&
          e.spaceId === spaceId &&
          (e.payload as { sharedSpaceId?: string }).sharedSpaceId === parsedUpgrade1.sharedSpaceId,
      )
        ? true
        : null,
    );

    // 3. Second call is idempotent (reuses bound Shared Space and mints a fresh invite)
    const upgrade2 = await apiJson(
      daemon.url,
      token,
      "POST",
      `/api/spaces/${spaceId}/upgrade-shared`,
      { inviteeLabel: "阿林", role: "viewer" },
    );
    assert.equal(upgrade2.status, 200, upgrade2.raw);
    const parsedUpgrade2 = UpgradePersonalSpaceToSharedResponseSchema.parse(upgrade2.json);
    assert.equal(parsedUpgrade2.alreadyShared, true);
    assert.equal(parsedUpgrade2.sharedSpaceId, parsedUpgrade1.sharedSpaceId);
    assert.equal(parsedUpgrade2.invite.role, "viewer");

    // 4. Hidden personal inbox cannot be upgraded to a Shared Space
    await apiJson(daemon.url, token, "POST", "/api/runtime/turn", {
      spaceId: "personal",
      prompt: "ping",
    }).catch(() => undefined);
    const blockedPersonalUpgrade = await apiJson<{ error: string }>(
      daemon.url,
      token,
      "POST",
      "/api/spaces/personal/upgrade-shared",
      { role: "viewer" },
    );
    assert.equal(blockedPersonalUpgrade.status, 400);
  } finally {
    await wsClient.close();
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
