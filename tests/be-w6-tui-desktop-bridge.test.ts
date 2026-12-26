import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { Hono } from "hono";
import { WebSocket } from "ws";
import { extractGlobalOptions, parseArgv } from "../apps/cli/src/argv.ts";
import { DaemonClient, resolveAuthToken } from "../apps/cli/src/client.ts";
import type { CommandContext } from "../apps/cli/src/commands-core.ts";
import { runTuiCommand, type TuiSessionSummary } from "../apps/cli/src/tui-workbench.ts";
import { createDaemon, createNodeHonoHandler, type ActiveS2RunAbort, type DaemonAuthContext, type DaemonVariables } from "../apps/daemon/src/index.ts";
import { authenticateAdminApiRequest } from "../apps/daemon/src/routes/auth.ts";
import { registerSystemDesktopRoutes } from "../apps/daemon/src/routes/system-desktop.ts";
import { WsHub } from "../apps/daemon/src/runtime/ws-hub.ts";
import { BrowserSessionManager } from "../apps/daemon/src/security/session-auth.ts";
import { createModelPort } from "../packages/ports/src/model/index.ts";
import { OutputRedactor } from "../packages/secrets/src/index.ts";

const HUMAN_TOKEN = "silan_w6b_human_token_0123456789";
const SCOPED_TOKEN = "silan_w6b_scoped_token_0123456789";
const AGENT_TOKEN = "silan_w6b_agent_token_0123456789";
const mkTmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

async function apiJson(baseUrl: string, token: string | null, method: string, pathname: string, body?: unknown) {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${baseUrl}${pathname}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const raw = await res.text();
  return { status: res.status, json: raw ? (JSON.parse(raw) as Record<string, unknown>) : {}, raw, headers: res.headers };
}

function buildTuiContext(argv: readonly string[], baseUrl: string, authToken?: string): CommandContext {
  const parsed = parseArgv(argv);
  const globalOpts = extractGlobalOptions(parsed, {}, { baseUrl });
  const redactor = new OutputRedactor();
  const deps = { baseUrl, ...(authToken ? { authToken } : {}), env: {} };
  let client: DaemonClient | null = null;
  return {
    parsed, globalOpts, deps, redactor, emit: () => {},
    getClient: () => {
      if (!client) client = new DaemonClient({ baseUrl: globalOpts.url, token: resolveAuthToken(globalOpts, deps, redactor) });
      return client;
    },
  };
}

test("BE-W6-B-1: /api/system/lock & /api/system/tray-summary enforce auth, zero RAM KEKs, short-circuit renewal, and broadcast sanitized system.locked over WS", async () => {
  const dataDir = mkTmp("silan-w6b-desk-");
  const mountDir = mkTmp("silan-w6b-desk-mnt-");
  const daemon = await createDaemon({
    dataDir, port: 0, authToken: HUMAN_TOKEN,
    authorizationMode: "explicit_default_b", enableDetachedRuns: true,
    watchS2Assets: false, disableExternalHarnesses: true,
  });
  const sessionManager = new BrowserSessionManager();
  const authenticator = (req: { authorization?: string }): DaemonAuthContext => {
    const raw = req.authorization?.replace(/^Bearer\s+/i, "").trim() ?? "";
    if (raw === HUMAN_TOKEN) return { ok: true, principal: "lev", isHuman: true, authMethod: "header" };
    if (raw === SCOPED_TOKEN) return { ok: true, principal: "scoped", isHuman: true, spaceId: "sp_desk", authMethod: "header" };
    if (raw === AGENT_TOKEN) return { ok: true, principal: "agent", isHuman: false, spaceId: "sp_desk", authMethod: "header" };
    return { ok: false };
  };
  const wsHub = new WsHub({ store: daemon.store, authenticator, getRedactorForAuth: () => daemon.redactor, sessionManager });
  const activeS2RunAborts = new Map<string, ActiveS2RunAbort>();
  const app = new Hono<{ Variables: DaemonVariables }>();
  app.use("/api/*", async (c, next) => {
    const authRes = await authenticateAdminApiRequest(c, { authenticator, baseAuthenticator: authenticator, sessionManager });
    if (!authRes.ok) return c.json({ error: authRes.error }, authRes.status);
    c.set("auth", authRes.auth);
    await next();
  });
  registerSystemDesktopRoutes(app, {
    dataDir, kernel: daemon.kernel, store: daemon.store, envelopeStore: daemon.envelopeStore,
    kekManager: daemon.kekManager, memoryStore: daemon.memoryStore, commitmentStore: daemon.commitmentStore,
    backgroundCognitionBudgetStore: daemon.backgroundCognitionBudgetStore, activeS2RunAborts,
    authorizationMode: "explicit_default_b", enableDetachedRuns: true, nowMs: () => Date.now(),
  }, { wsHub });

  const srv = http.createServer(createNodeHonoHandler({ app, bindHost: "127.0.0.1" }));
  srv.on("upgrade", (req, sock, head) => wsHub.handleUpgrade(req, sock, head));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const bridgePort = (srv.address() as AddressInfo).port;
  const bridgeUrl = `http://127.0.0.1:${bridgePort}`;
  let activeWs: WebSocket | undefined;

  try {
    const sp = (await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { id: "sp_desk", name: "Desktop Space", mountedFolders: [mountDir] })).json.space as { id: string; compartmentId: string };
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/commitments", { spaceId: sp.id, title: "Review release checklist" })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Stage pending file", forceAsk: true,
      files: [{ path: "pending.txt", newContent: "hello\n", expectedPreState: { existed: false, sha256: null } }],
    })).status, 202);
    activeS2RunAborts.set("run_bg_1", { spaceId: sp.id, botId: null, controller: new AbortController() });

    assert.equal((await apiJson(bridgeUrl, null, "POST", "/api/system/lock")).status, 401);
    assert.equal((await apiJson(bridgeUrl, null, "GET", "/api/system/tray-summary")).status, 401);
    assert.equal((await apiJson(bridgeUrl, SCOPED_TOKEN, "POST", "/api/system/lock")).status, 403);
    assert.equal((await apiJson(bridgeUrl, AGENT_TOKEN, "POST", "/api/system/lock")).status, 403);

    const before = await apiJson(bridgeUrl, HUMAN_TOKEN, "GET", "/api/system/tray-summary");
    assert.equal(before.status, 200);
    assert.deepStrictEqual(
      { ok: before.json.ok, status: before.json.status, locked: before.json.locked, mode: before.json.authorizationMode, detached: before.json.enableDetachedRuns, approvals: before.json.pendingApprovalsCount, bg: before.json.activeBackgroundRunsCount, today: before.json.todayPendingCount },
      { ok: true, status: "running", locked: false, mode: "explicit_default_b", detached: true, approvals: 1, bg: 1, today: 1 },
    );
    assert.equal(typeof before.json.timestampMs, "number");

    let resolveLockedMsg!: (msg: Record<string, unknown>) => void;
    const lockedMsgPromise = new Promise<Record<string, unknown>>((r) => { resolveLockedMsg = r; });
    const ws = new WebSocket(`ws://127.0.0.1:${bridgePort}/ws`, { headers: { authorization: `Bearer ${HUMAN_TOKEN}` } });
    activeWs = ws;
    await new Promise<void>((resolve, reject) => {
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
        if (msg.type === "synced") resolve();
        if (msg.type === "event" && (msg.event as { type?: string } | undefined)?.type === "system.locked") resolveLockedMsg(msg);
      });
      ws.once("error", reject);
    });

    const kekBuf = daemon.kernel.getActiveKekBuffer(sp.compartmentId);
    assert.equal(kekBuf.some((b) => b !== 0), true, "KEK should be active in RAM before lock");

    const lockRes = await apiJson(bridgeUrl, HUMAN_TOKEN, "POST", "/api/system/lock");
    assert.equal(lockRes.status, 200);
    assert.equal(lockRes.json.ok, true);
    assert.equal(lockRes.json.locked, true);
    assert.equal(Number(lockRes.json.lockEpoch) >= 1, true);
    assert.equal(daemon.kekManager.isLocked(), true);
    assert.equal(kekBuf.every((b) => b === 0), true, "POST /api/system/lock must zero all RAM KEK bytes");

    const renewAfterLock = daemon.renewUnlockedKeks({ sessionUnlocked: true, screenLocked: false, idleExpired: false });
    assert.deepStrictEqual({ renewed: renewAfterLock.renewed, locked: renewAfterLock.locked, reason: renewAfterLock.reason }, { renewed: false, locked: true, reason: "keychain_locked" });

    const wsLocked = await lockedMsgPromise;
    const rawWs = JSON.stringify(wsLocked);
    assert.equal((wsLocked.event as { type: string }).type, "system.locked");
    assert.equal(rawWs.includes(dataDir) || rawWs.includes(HUMAN_TOKEN) || rawWs.includes("master.key"), false);

    const after = await apiJson(bridgeUrl, HUMAN_TOKEN, "GET", "/api/system/tray-summary");
    assert.equal(after.status, 200);
    assert.equal(after.json.locked, true);
  } finally {
    activeWs?.close();
    await wsHub.closeAll();
    await new Promise<void>((r) => srv.close(() => r()));
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("BE-W6-B-2: runTuiCommand drives real daemon end-to-end (commands, SSE tool trace, inline 1/n approvals, cookie auth & Ctrl+C raw mode restore)", async () => {
  const dataDir = mkTmp("silan-w6b-tui-");
  const mountDir = mkTmp("silan-w6b-tui-mnt-");
  const faux = fauxProvider({
    provider: "openai",
    models: [
      { id: "gpt-4o-mini", contextWindow: 128_000, maxTokens: 4096 },
      { id: "gpt-4o", contextWindow: 128_000, maxTokens: 4096 },
    ],
  });
  const models = createModels();
  models.setProvider(faux.provider);
  const daemon = await createDaemon({
    dataDir, port: 0, authToken: HUMAN_TOKEN,
    modelPort: createModelPort({ models }),
    defaultModel: { provider: "openai", modelId: "gpt-4o-mini" },
    watchS2Assets: false, disableExternalHarnesses: true,
  });

  try {
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { id: "sp_alpha", name: "Alpha", mountedFolders: [mountDir] })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { id: "sp_beta", name: "Beta" })).status, 201);
    const noteRes = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces/sp_alpha/notes", {
      title: "Architecture Brief", blocks: [{ kind: "paragraph", content: "Native TUI talks directly to local daemon." }],
    });
    const noteId = (noteRes.json.note as { id: string }).id;
    const todayKey = new Date().toISOString().slice(0, 10);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "PUT", `/api/today/note/${todayKey}`, { markdown: "Daily focus: verify TUI bridge" })).status, 200);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/commitments", { spaceId: "sp_alpha", title: "Ship TUI workbench" })).status, 201);

    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("doc_catalog", {}, { id: "tc_cat" })], { stopReason: "toolUse" }),
      () => fauxAssistantMessage([fauxToolCall("files_patch_batch", {
        summary: "Write approved.txt",
        files: [{ path: "approved.txt", newContent: "Approved via TUI\n", expectedPreState: { existed: false, sha256: null } }],
      }, { id: "tc_ok" })], { stopReason: "toolUse" }),
      () => fauxAssistantMessage([fauxText("Done writing approved.txt.")]),
      () => fauxAssistantMessage([fauxToolCall("files_patch_batch", {
        summary: "Write rejected.txt",
        files: [{ path: "rejected.txt", newContent: "Should never write\n", expectedPreState: { existed: false, sha256: null } }],
      }, { id: "tc_rej" })], { stopReason: "toolUse" }),
    ]);

    const inp = new PassThrough();
    const out = new PassThrough();
    let stdout = "";
    out.on("data", (d: Buffer) => { stdout += d.toString("utf8"); });
    inp.end([
      "/help", "/space", "/space sp_beta", "/space sp_alpha", "/today",
      "/notes", `/notes ${noteId}`, "/model", "/model openai/gpt-4o",
      "Check files and write approved.txt", "2", "1",
      "Write rejected.txt", "n",
      "/clear", "/quit",
    ].join("\n") + "\n");

    const res = await runTuiCommand(buildTuiContext(["--space", "sp_alpha"], daemon.url, HUMAN_TOKEN), [], { input: inp, output: out, isTTY: false });
    const summary = res.data as TuiSessionSummary;
    assert.equal(summary.exitReason, "quit");
    assert.equal(summary.activeSpaceId, "sp_alpha");
    assert.equal(summary.conversationId, null, "/clear must reset conversationId");
    assert.equal(summary.turnsCompleted, 2);
    assert.equal(summary.approvalsResolved, 2);
    assert.ok(stdout.includes("Daily focus: verify TUI bridge") && stdout.includes("Ship TUI workbench") && stdout.includes("Native TUI talks directly to local daemon."));
    assert.ok(stdout.includes("Default model updated: openai/gpt-4o"));
    assert.ok(stdout.includes("· tool doc_catalog") && !stdout.includes("\"expectedPreState\""), "Tool traces must be quiet single-line without raw JSON");
    assert.ok(stdout.includes("Approval Required") && stdout.includes("not supported") && stdout.includes("Done writing approved.txt."));
    assert.equal(fs.readFileSync(path.join(mountDir, "approved.txt"), "utf8"), "Approved via TUI\n");
    assert.equal(fs.existsSync(path.join(mountDir, "rejected.txt")), false);

    // Cookie session auth + TTY Ctrl+C clean raw-mode & cursor restoration
    const login = await apiJson(daemon.url, null, "POST", "/api/auth/session", { token: HUMAN_TOKEN });
    assert.equal(login.status, 200);
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0]!;
    assert.ok(cookie.startsWith("silan_session="));

    const ttyIn = new PassThrough();
    const ttyOut = new PassThrough();
    let ttyText = "";
    ttyOut.on("data", (d: Buffer) => { ttyText += d.toString("utf8"); });
    const rawLog: boolean[] = [];
    ttyIn.write("/space\n\u0003");
    const ttyRes = await runTuiCommand(buildTuiContext([], daemon.url), [], {
      input: ttyIn, output: ttyOut, isTTY: true, setRawMode: (raw) => rawLog.push(raw), sessionCookie: cookie,
    });
    assert.equal((ttyRes.data as TuiSessionSummary).exitReason, "sigint");
    assert.deepStrictEqual(rawLog, [true, false], "TTY raw mode MUST be cleanly restored on Ctrl+C");
    assert.ok(ttyText.includes("sp_alpha") && ttyText.endsWith("\x1b[0m\x1b[?25h"));
    assert.equal(ttyText.includes(cookie), false, "Session cookie MUST never leak to terminal output");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});
