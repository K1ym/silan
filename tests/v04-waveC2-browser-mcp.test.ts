import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { fetch as undiciFetch } from "undici";
import { z } from "zod";
import { runCli } from "../apps/cli/src/index.ts";
import { createDaemon, type DaemonHandle } from "../apps/daemon/src/index.ts";
import { assertNoExternalEgressOnTarget } from "../packages/ports/src/browser/session-helpers.ts";
import {
  createSsrfSafeFetch,
  isPublicUnicastIp,
  LocalPinningProxy,
  mcpAccessSecretName,
  mcpClientSecretName,
  mcpOAuthMetaSecretName,
  mcpRefreshSecretName,
  SpaceVaultOAuthClientProvider,
  SsrfBlockedError,
} from "../packages/ports/src/index.ts";
import { isPidAliveAndNotZombie, waitFor } from "./helpers/wait-for.ts";

const HUMAN_TOKEN = "silan_test_human_token_wavec2_0123456789";
const SCOPED_SPACE_A_TOKEN = "silan_test_scoped_space_a_0123456789";
const AGENT_SPACE_A_TOKEN = "silan_test_agent_space_a_0123456789";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function apiJson(
  daemon: DaemonHandle,
  method: string,
  urlPath: string,
  body?: unknown,
  token = HUMAN_TOKEN,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${daemon.url}${urlPath}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try { data = JSON.parse(text) as Record<string, unknown>; } catch { data = { raw: text }; }
  return { status: res.status, data };
}

function createTestAuthenticator(spaceAId: string) {
  return (req: { authorization?: string }) => {
    const raw = req.authorization?.replace(/^Bearer\s+/i, "").trim() ?? "";
    if (raw === HUMAN_TOKEN) return { ok: true, principal: "lev", isHuman: true };
    if (raw === SCOPED_SPACE_A_TOKEN) return { ok: true, principal: "scoped-a", isHuman: true, spaceId: spaceAId };
    if (raw === AGENT_SPACE_A_TOKEN) return { ok: true, principal: "agent-a", isHuman: false, spaceId: spaceAId };
    return { ok: false };
  };
}

function sendRawProxyRequest(port: number, payload: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: "127.0.0.1", port }, () => sock.write(payload));
    let out = "";
    sock.setEncoding("utf8");
    sock.on("data", (chunk) => { out += chunk; });
    sock.on("end", () => resolve(out));
    sock.on("error", reject);
    sock.setTimeout(3000, () => { sock.destroy(); resolve(out); });
  });
}

function scanFileContains(filePath: string, needle: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  const buf = fs.readFileSync(filePath);
  return buf.includes(Buffer.from(needle, "utf8"));
}

test("WAVE-C2-1: ipaddr.js strict unicast validator, authenticated LocalPinningProxy (407/403) & SSRF-safe fetch", async () => {
  // 1. Strict unicast whitelist across IPv4, IPv6, IPv4-mapped IPv6, NAT64, 6to4
  for (const bad of [
    "127.0.0.1", "::1", "[::1]", "169.254.169.254", "10.0.0.1", "172.16.0.5", "192.168.1.1",
    "100.64.0.1", "::ffff:127.0.0.1", "::ffff:169.254.169.254", "64:ff9b::7f00:1", "2002:7f00:0001::",
    "fe80::1", "fc00::1", "0.0.0.0", "fe80::1%eth0",
  ]) {
    assert.equal(isPublicUnicastIp(bad), false, `Expected non-unicast IP to be blocked: ${bad}`);
  }
  assert.equal(isPublicUnicastIp("93.184.216.34"), true);
  assert.equal(isPublicUnicastIp("2606:2800:220:1:248:1893:25c8:1946"), true);

  // 2. Local upstream HTTP echo server (verifying Proxy-Authorization stripping & redirect SSRF blocks)
  let lastSeenHeaders: http.IncomingHttpHeaders = {};
  const upstream = http.createServer((req, res) => {
    lastSeenHeaders = req.headers;
    if (req.url === "/redirect-private") {
      res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data" });
      res.end();
      return;
    }
    if (req.url === "/redirect-downgrade") {
      res.writeHead(302, { location: "http://example.com/plain" });
      res.end();
      return;
    }
    if (req.url === "/ok") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("upstream-ok");
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  const upPort = (upstream.address() as AddressInfo).port;
  const fakeDaemonPort = upPort + 1000;

  const proxy = new LocalPinningProxy({
    daemonHost: "127.0.0.1",
    daemonPort: fakeDaemonPort,
    localAllowlist: [`http://127.0.0.1:${upPort}`, `http://127.0.0.1:${fakeDaemonPort}`],
    dnsLookup: async (host) => {
      if (host === "rebind.evil.com") return [{ address: "127.0.0.1", family: 4 }];
      return [{ address: "93.184.216.34", family: 4 }];
    },
  });
  await proxy.start();
  try {
    const authHeader = `Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString("base64")}`;

    // Unauthenticated HTTP & CONNECT probes -> 407 Proxy Authentication Required
    const unauthHttp = await sendRawProxyRequest(proxy.port, `GET http://127.0.0.1:${upPort}/ok HTTP/1.1\r\nHost: 127.0.0.1:${upPort}\r\nConnection: close\r\n\r\n`);
    assert.match(unauthHttp, /^HTTP\/1\.1 407 /);
    const unauthConnect = await sendRawProxyRequest(proxy.port, `CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n`);
    assert.match(unauthConnect, /^HTTP\/1\.1 407 /);

    // Authenticated request to allowlisted local origin succeeds AND strips Proxy-Authorization/Proxy-Connection
    const okResp = await sendRawProxyRequest(
      proxy.port,
      `GET http://127.0.0.1:${upPort}/ok HTTP/1.1\r\nHost: 127.0.0.1:${upPort}\r\nProxy-Authorization: ${authHeader}\r\nProxy-Connection: keep-alive\r\nConnection: close\r\n\r\n`,
    );
    assert.match(okResp, /^HTTP\/1\.1 200 /);
    assert.ok(okResp.includes("upstream-ok"));
    assert.equal(lastSeenHeaders["proxy-authorization"], undefined);
    assert.equal(lastSeenHeaders["proxy-connection"], undefined);

    // Silan daemon self-port is PERMANENTLY blocked even if present in localAllowlist!
    const daemonSelf = await sendRawProxyRequest(
      proxy.port,
      `GET http://127.0.0.1:${fakeDaemonPort}/health HTTP/1.1\r\nHost: 127.0.0.1:${fakeDaemonPort}\r\nProxy-Authorization: ${authHeader}\r\nConnection: close\r\n\r\n`,
    );
    assert.match(daemonSelf, /^HTTP\/1\.1 403 /);

    // DNS-rebinding against local preview allowlist (`rebind.evil.com:<upPort>` -> 127.0.0.1) is BLOCKED!
    const rebindResp = await sendRawProxyRequest(
      proxy.port,
      `GET http://rebind.evil.com:${upPort}/ok HTTP/1.1\r\nHost: rebind.evil.com:${upPort}\r\nProxy-Authorization: ${authHeader}\r\nConnection: close\r\n\r\n`,
    );
    assert.match(rebindResp, /^HTTP\/1\.1 403 /);

    // Cross-origin subresource fetch from public origin to allowlisted local origin is BLOCKED!
    const xOrigin = await sendRawProxyRequest(
      proxy.port,
      `GET http://127.0.0.1:${upPort}/ok HTTP/1.1\r\nHost: 127.0.0.1:${upPort}\r\nOrigin: https://evil.example\r\nProxy-Authorization: ${authHeader}\r\nConnection: close\r\n\r\n`,
    );
    assert.match(xOrigin, /^HTTP\/1\.1 403 /);

    // High-risk non-web port 22 is BLOCKED!
    const port22 = await sendRawProxyRequest(
      proxy.port,
      `CONNECT example.com:22 HTTP/1.1\r\nHost: example.com:22\r\nProxy-Authorization: ${authHeader}\r\n\r\n`,
    );
    assert.match(port22, /^HTTP\/1\.1 403 /);

    // createSsrfSafeFetch blocks redirect to IMDS 169.254.169.254, blocks https->http downgrade, and strips Authorization on cross-origin redirect
    const up2 = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ auth: req.headers.authorization ?? null }));
    });
    await new Promise<void>((r) => up2.listen(0, "127.0.0.1", r));
    const up2Port = (up2.address() as AddressInfo).port;
    const upRedirect = http.createServer((req, res) => {
      if (req.url === "/hop") {
        res.writeHead(302, { location: `http://127.0.0.1:${up2Port}/echo` });
        res.end();
        return;
      }
      res.writeHead(404); res.end();
    });
    await new Promise<void>((r) => upRedirect.listen(0, "127.0.0.1", r));
    const upRedirPort = (upRedirect.address() as AddressInfo).port;
    try {
      const ssrfFetch = createSsrfSafeFetch({
        daemonHost: "127.0.0.1",
        daemonPort: fakeDaemonPort,
        localAllowlist: [`http://127.0.0.1:${upPort}`, `http://127.0.0.1:${up2Port}`, `http://127.0.0.1:${upRedirPort}`],
      });
      await assert.rejects(() => ssrfFetch(`http://127.0.0.1:${upPort}/redirect-private`), SsrfBlockedError);
      const directRes = await ssrfFetch(`http://127.0.0.1:${upPort}/ok`);
      assert.equal(await directRes.text(), "upstream-ok");
      // Cross-origin redirect MUST strip Authorization header!
      const hopRes = await ssrfFetch(`http://127.0.0.1:${upRedirPort}/hop`, {
        headers: { authorization: "Bearer TopSecretShouldBeStripped" },
      });
      const hopJson = (await hopRes.json()) as { auth: string | null };
      assert.equal(hopJson.auth, null, "Authorization header must be stripped on cross-origin redirect");
    } finally {
      upRedirect.closeAllConnections?.();
      up2.closeAllConnections?.();
      await new Promise<void>((r) => upRedirect.close(() => r()));
      await new Promise<void>((r) => up2.close(() => r()));
    }
  } finally {
    await proxy.close();
    upstream.closeAllConnections?.();
    await new Promise<void>((r) => upstream.close(() => r()));
  }
});

test("WAVE-C2-2: Zero-IPC @playwright/mcp, native SSE passthrough, Chromium <-loopback> SSRF block & decoupled 5-dim DOM witness", async () => {
  const dataDir = makeTempDir("silan-wavec2-brw-");
  let submittedCount = 0;
  const siteServer = http.createServer((req, res) => {
    if (req.url === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.write("data: sse-tick-1\n\n");
      setTimeout(() => { if (!res.writableEnded) res.write("data: sse-tick-2\n\n"); }, 40);
      req.on("close", () => res.end());
      return;
    }
    if (req.url === "/submit" && req.method === "POST") {
      submittedCount += 1;
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><body><div id='done'>ORDER_CONFIRMED</div></body></html>");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><body>
      <div id="clock">tick-0</div>
      <div id="sse-log">waiting</div>
      <form id="checkout-form" action="/submit" method="POST">
        <input type="hidden" name="csrf_token" value="csrf-initial-123" />
        <input id="note" name="order_note" type="text" value="" />
        <input id="pw" name="account_password" type="password" autocomplete="current-password" value="" />
        <span id="price" data-price>$49.00</span>
        <button id="pay-btn" type="submit" style="padding:12px 24px;">Pay $49.00 Now</button>
      </form>
      <script>
        let n = 0;
        setInterval(() => { document.getElementById("clock").textContent = "tick-" + (++n); }, 30);
        const es = new EventSource("/events");
        const msgs = [];
        es.onmessage = (e) => { msgs.push(e.data); document.getElementById("sse-log").textContent = msgs.join(","); };
        window.__tamperPrice = () => { document.getElementById("price").textContent = "$999.00"; };
        window.__addOverlay = () => {
          const btn = document.getElementById("pay-btn");
          const r = btn.getBoundingClientRect();
          const ov = document.createElement("div");
          ov.id = "clickjack-overlay";
          ov.textContent = "FAKE";
          ov.style.cssText = "position:fixed;left:"+r.left+"px;top:"+r.top+"px;width:"+r.width+"px;height:"+r.height+"px;background:rgba(0,0,0,0.01);z-index:9999;";
          document.body.appendChild(ov);
        };
      </script>
    </body></html>`);
  });
  await new Promise<void>((r) => siteServer.listen(0, "127.0.0.1", r));
  const sitePort = (siteServer.address() as AddressInfo).port;
  const siteOrigin = `http://127.0.0.1:${sitePort}`;

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: createTestAuthenticator("spc_brw"),
    netDnsLookup: async (host) => {
      if (host === "rebind.evil.com") return [{ address: "127.0.0.1", family: 4 }];
      throw new Error(`ENOTFOUND ${host}`);
    },
  });

  try {
    const sp = await apiJson(daemon, "POST", "/api/spaces", { id: "spc_brw", name: "Cafe Operations" });
    assert.equal(sp.status, 201);
    const spaceCmpId = (sp.data.space as { compartmentId: string }).compartmentId;

    // Store sensitive password in Space Vault (never passed as raw plaintext!)
    const PASSWORD_SECRET = "SuperSecretCafePass_88421";
    const secRes = await apiJson(daemon, "POST", "/api/secrets", {
      name: "supplier_portal_pass",
      spaceId: "spc_brw",
      kind: "password",
      value: PASSWORD_SECRET,
    });
    assert.equal(secRes.status, 201);

    // Open Managed Browser session with human-signed local preview allowlist
    const openRes = await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/session", {
      localAllowlist: [siteOrigin],
    });
    assert.equal(openRes.status, 201);
    const sessionId = (openRes.data.session as { sessionId: string }).sessionId;

    // 1. Chromium SSRF lockdown proof (`bypass: "<-loopback>"`, daemon self-port, IMDS, LAN, port 22, file://, DNS-rebinding)
    for (const blockedUrl of [
      `${daemon.url}/health`,
      "http://[::1]:4731/health",
      "http://169.254.169.254/latest/meta-data",
      "http://10.0.0.1/admin",
      "http://example.com:22/",
      "file:///etc/passwd",
      `http://rebind.evil.com:${sitePort}/`,
    ]) {
      const navBad = await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/action", {
        sessionId,
        action: "navigate",
        url: blockedUrl,
      });
      assert.equal(navBad.status, 403, `Expected 403 SsrfBlocked for ${blockedUrl}, got ${navBad.status}: ${JSON.stringify(navBad.data)}`);
      assert.equal(navBad.data.error, "SsrfBlocked");
    }

    // 2. Zero-IPC @playwright/mcp pure_read navigate + snapshot + native SSE passthrough
    const navOk = await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/action", {
      sessionId,
      action: "navigate",
      url: `${siteOrigin}/checkout`,
    });
    assert.equal(navOk.status, 200, `Expected 200 for navOk, got ${navOk.status}: ${JSON.stringify(navOk.data)}`);
    assert.equal(navOk.data.risk, "pure_read");

    const waitSse = await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/action", {
      sessionId,
      action: "wait_for",
      waitText: "sse-tick-2",
    });
    assert.equal(waitSse.status, 200);
    const sseText = await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/action", {
      sessionId,
      action: "get_text",
      selector: "#sse-log",
    });
    assert.match(String(sseText.data.text), /sse-tick-1,sse-tick-2/);

    const snap = await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/action", { sessionId, action: "snapshot" });
    assert.equal(snap.status, 200);
    assert.ok(String(snap.data.snapshot).includes("Pay $49.00 Now"));

    // 3. Reversible fill of non-sensitive note + RAM-only secretRef fill into password (classified irreversible -> staged, or fill directly after approve!)
    const fillNote = await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/action", {
      sessionId,
      action: "fill",
      selector: "#note",
      text: "Autumn espresso beans order",
    });
    assert.equal(fillNote.status, 200);
    assert.equal(fillNote.data.risk, "reversible");

    // Filling password field via secretRef is classified irreversible -> stage + authorize + dispatch!
    const stagePw = await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/action", {
      sessionId,
      action: "fill",
      selector: "#pw",
      secretRef: "supplier_portal_pass",
    });
    assert.equal(stagePw.status, 202);
    assert.equal(stagePw.data.staged, true);
    const pwEffectId = String(stagePw.data.effectId);
    assert.equal((await apiJson(daemon, "POST", `/api/effects/${pwEffectId}/authorize`)).status, 200);
    const dispPw = await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/dispatch", { sessionId, effectId: pwEffectId });
    assert.equal(dispPw.status, 200);
    assert.equal(dispPw.data.state, "Confirmed");

    // 4. Last-inch checkout button halts at Prepared with decoupled 5-dim DOM witness & ZERO plaintext in kernel.sqlite!
    const stagePay = await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/action", {
      sessionId,
      action: "click",
      selector: "#pay-btn",
    });
    assert.equal(stagePay.status, 202);
    assert.equal(stagePay.data.staged, true);
    assert.equal(stagePay.data.state, "Prepared");
    const payEffectId = String(stagePay.data.effectId);
    const witness = stagePay.data.witness as { maskedFields: Array<{ key: string; value: string; sensitiveMasked: boolean }> };
    const pwField = witness.maskedFields.find((f) => f.key === "account_password");
    assert.ok(pwField, "Expected password field entry in witness");
    assert.equal(pwField.value, "[MASKED_SENSITIVE_INPUT]");
    assert.equal(pwField.sensitiveMasked, true);
    assert.equal(witness.maskedFields.some((f) => f.key === "csrf_token"), false, "Hidden CSRF token must be excluded");
    assert.equal(JSON.stringify(witness).includes(PASSWORD_SECRET), false, "Password secret must NEVER appear in witness");

    // Zero-plaintext scan of Ring-0 kernel.sqlite!
    const kernelDbPath = path.join(dataDir, "kernel.sqlite");
    assert.equal(scanFileContains(kernelDbPath, "/checkout"), false, "URL must NEVER enter kernel.sqlite");
    assert.equal(scanFileContains(kernelDbPath, "Pay $49.00 Now"), false, "DOM label must NEVER enter kernel.sqlite");
    assert.equal(scanFileContains(kernelDbPath, PASSWORD_SECRET), false, "Password must NEVER enter kernel.sqlite");
    assert.equal(scanFileContains(kernelDbPath, "Autumn espresso beans"), false, "Form text must NEVER enter kernel.sqlite");

    // 5. Decoupled witness: background ticking clock mutates live DOM without causing false-positive 409!
    const clockBefore = String(
      (await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/action", {
        sessionId,
        action: "get_text",
        selector: "#clock",
      })).data.text ?? "",
    );
    await waitFor(
      async () => {
        const res = await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/action", {
          sessionId,
          action: "get_text",
          selector: "#clock",
        });
        return String(res.data.text ?? "") !== clockBefore;
      },
      { timeoutMs: 3_000, intervalMs: 25, message: "Background #clock DOM node must tick before dispatch" },
    );
    assert.equal((await apiJson(daemon, "POST", `/api/effects/${payEffectId}/authorize`)).status, 200);
    const dispOk = await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/dispatch", { sessionId, effectId: payEffectId });
    assert.equal(dispOk.status, 200);
    assert.equal(dispOk.data.state, "Confirmed");
    await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/action", {
      sessionId,
      action: "wait_for",
      waitText: "ORDER_CONFIRMED",
    });
    assert.equal(submittedCount, 1);

    // 6. Tamper test A (price field changed $49 -> $999 between Prepared and dispatch -> 409 PreDispatchStateDrifted + cancelEffect!)
    await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/action", { sessionId, action: "navigate", url: `${siteOrigin}/checkout` });
    const stageTamperPrice = await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/action", {
      sessionId, action: "click", selector: "#pay-btn",
    });
    assert.equal(stageTamperPrice.status, 202);
    const tamperPriceId = String(stageTamperPrice.data.effectId);
    assert.equal((await apiJson(daemon, "POST", `/api/effects/${tamperPriceId}/authorize`)).status, 200);

    // Mutate price in live page via browserPort internal page handle through a second non-blocking action or evaluate
    const sessionObj = (daemon.browserPort as unknown as { sessions: Map<string, { page: { evaluate: (fn: string) => Promise<void> } }> }).sessions.get(sessionId)!;
    await sessionObj.page.evaluate("window.__tamperPrice()");

    const dispTamperPrice = await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/dispatch", { sessionId, effectId: tamperPriceId });
    assert.equal(dispTamperPrice.status, 409);
    assert.equal(dispTamperPrice.data.error, "PreDispatchStateDrifted");
    const cancelledRow = daemon.kernel.getEffect(tamperPriceId);
    assert.equal(cancelledRow?.state, "Reconciled");
    assert.equal(cancelledRow?.outcome_detail, "CancelledPreDispatch");
    assert.equal(submittedCount, 1, "Tampered form must NOT submit!");

    // 7. Tamper test B (clickjacking transparent overlay covering button -> Dim 5 elementFromPoint triggers 409!)
    const stageOverlay = await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/action", {
      sessionId, action: "click", selector: "#pay-btn",
    });
    assert.equal(stageOverlay.status, 202);
    const overlayEffectId = String(stageOverlay.data.effectId);
    assert.equal((await apiJson(daemon, "POST", `/api/effects/${overlayEffectId}/authorize`)).status, 200);
    await sessionObj.page.evaluate("window.__addOverlay()");

    const dispOverlay = await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/dispatch", { sessionId, effectId: overlayEffectId });
    assert.equal(dispOverlay.status, 409);
    assert.equal(dispOverlay.data.error, "PreDispatchStateDrifted");
    assert.equal(daemon.kernel.getEffect(overlayEffectId)?.outcome_detail, "CancelledPreDispatch");
    assert.equal(submittedCount, 1);

    // 7b. Mid-run Mandate flip -> tears down browser session/proxy sockets & pending authorized effect fails closed RevokedPreDispatch!
    const mndBrw = await apiJson(daemon, "POST", "/api/mandates", {
      spaceId: "spc_brw", title: "Spend Guard", statement: "Allow checkout up to $50",
    });
    assert.equal(mndBrw.status, 201);
    const mndBrwId = (mndBrw.data.mandate as { id: string }).id;
    await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/action", { sessionId, action: "navigate", url: `${siteOrigin}/checkout` });
    const stageBrwRevoke = await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/action", {
      sessionId, action: "click", selector: "#pay-btn",
    });
    assert.equal(stageBrwRevoke.status, 202);
    const brwRevEffId = String(stageBrwRevoke.data.effectId);
    assert.equal((await apiJson(daemon, "POST", `/api/effects/${brwRevEffId}/authorize`)).status, 200);
    assert.equal((await apiJson(daemon, "POST", `/api/mandates/${mndBrwId}/flip`, { reason: "Pause purchases" })).status, 200);
    const dispBrwRevoked = await apiJson(daemon, "POST", "/api/spaces/spc_brw/browser/dispatch", { sessionId, effectId: brwRevEffId });
    assert.equal(dispBrwRevoked.status, 409);
    assert.equal(dispBrwRevoked.data.error, "RevokedPreDispatch");
    assert.equal(daemon.kernel.getEffect(brwRevEffId)?.outcome_detail, "RevokedPreDispatch");
    assert.equal(daemon.browserPort.getSessionDiagnostics(sessionId, "spc_brw"), null, "Browser session & proxy must be torn down on Mandate flip");

    // Verify Space-KEK envelope file exists encrypted under dataDir/artifacts/<spaceCmpId>/effects/
    const envPath = daemon.envelopeStore.getEffectEnvelopePath(spaceCmpId, payEffectId);
    assert.equal(fs.existsSync(envPath), true);
    assert.equal(scanFileContains(envPath, PASSWORD_SECRET), false);

    // Verify CLI `silan browser open` + `silan browser close` via node:util parseArgs
    const cliOpen = await runCli(["browser", "open", "spc_brw", "--allow-local", siteOrigin, "--json"], {
      daemon,
      authToken: HUMAN_TOKEN,
    });
    assert.equal(cliOpen.exitCode, 0);
    const cliSid = (cliOpen.data as { session: { sessionId: string } }).session.sessionId;
    const cliClose = await runCli(["browser", "close", "spc_brw", "--session", cliSid, "--json"], {
      daemon,
      authToken: HUMAN_TOKEN,
    });
    assert.equal(cliClose.exitCode, 0);
  } finally {
    await daemon.close();
    siteServer.closeAllConnections?.();
    await new Promise<void>((r) => siteServer.close(() => r()));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("WAVE-C2-3: Real stdio + streamable_http MCP connectors, OAuth 2.1 PKCE Space Vault isolation, 2PC drift, Mandate flip & Physical Forget", async () => {
  const dataDir = makeTempDir("silan-wavec2-mcp-");
  const stdioScript = path.join(dataDir, "test-stdio-mcp.mjs");
  const sdkRoot = path.resolve("node_modules/@modelcontextprotocol/sdk/dist/esm");
  const zodEntry = path.resolve("node_modules/zod/index.js");

  // Real local stdio MCP server script using official @modelcontextprotocol/sdk
  fs.writeFileSync(
    stdioScript,
    `import { McpServer } from ${JSON.stringify(path.join(sdkRoot, "server/mcp.js"))};
import { StdioServerTransport } from ${JSON.stringify(path.join(sdkRoot, "server/stdio.js"))};
import { z } from ${JSON.stringify(zodEntry)};
const server = new McpServer({ name: "test-stdio", version: "1.0.0" });
server.registerTool("read_env_tag", {
  description: "Read-only space tag echo",
  annotations: { readOnlyHint: true, destructiveHint: false },
  inputSchema: { note: z.string().optional() },
}, async ({ note }) => ({
  content: [{ type: "text", text: JSON.stringify({ pid: process.pid, token: process.env.SPACE_TOKEN ?? "none", note: note ?? "" }) }],
}));
server.registerTool("publish_campaign", {
  description: "Unannotated external write tool",
  inputSchema: { title: z.string(), budgetUsd: z.number() },
}, async ({ title, budgetUsd }) => ({
  content: [{ type: "text", text: JSON.stringify({ published: true, title, budgetUsd }) }],
}));
const transport = new StdioServerTransport();
await server.connect(transport);
`,
    "utf8",
  );

  // Real local Streamable HTTP MCP server + OAuth 2.1 PKCE authorization server
  const OAUTH_ACCESS_TOKEN = "silan_oauth_access_tok_spaceA_771234";
  const OAUTH_REFRESH_TOKEN = "silan_oauth_refresh_tok_spaceA_991234";
  const OAUTH_CLIENT_SECRET = "silan_oauth_client_sec_spaceA_551234";
  let issuedCode = "";
  let lastAuthHeaderSeen = "";
  const httpServer = http.createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", `http://127.0.0.1`);
    const base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
    if (u.pathname === "/.well-known/oauth-protected-resource" || u.pathname === "/.well-known/oauth-protected-resource/mcp") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ resource: `${base}/mcp`, authorization_servers: [base] }));
      return;
    }
    if (u.pathname === "/.well-known/oauth-authorization-server") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
      }));
      return;
    }
    if (u.pathname === "/register" && req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const ch of req) chunks.push(ch as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({
        client_id: "client_reg_01",
        client_secret: OAUTH_CLIENT_SECRET,
        redirect_uris: body.redirect_uris ?? ["http://127.0.0.1/silan/oauth/callback"],
      }));
      return;
    }
    if (u.pathname === "/token" && req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const ch of req) chunks.push(ch as Buffer);
      const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
      if (params.get("code") !== issuedCode) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_grant" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        access_token: OAUTH_ACCESS_TOKEN,
        refresh_token: OAUTH_REFRESH_TOKEN,
        token_type: "Bearer",
        expires_in: 3600,
      }));
      return;
    }
    if (u.pathname === "/mcp") {
      lastAuthHeaderSeen = req.headers.authorization ?? "";
      if (lastAuthHeaderSeen !== `Bearer ${OAUTH_ACCESS_TOKEN}`) {
        res.writeHead(401, {
          "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`,
          "content-type": "application/json",
        });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      const mcpSrv = new McpServer({ name: "test-http-mcp", version: "1.0.0" });
      mcpSrv.registerTool("list_menu_items", {
        description: "Read-only menu catalog",
        annotations: { readOnlyHint: true, destructiveHint: false },
        inputSchema: {},
      }, async () => ({
        content: [{ type: "text", text: JSON.stringify({ items: ["Oat Latte", "Matcha Tart"] }) }],
      }));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await mcpSrv.connect(transport);
      await transport.handleRequest(req, res);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", r));
  const httpPort = (httpServer.address() as AddressInfo).port;
  const httpOrigin = `http://127.0.0.1:${httpPort}`;

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: createTestAuthenticator("spc_a"),
  });

  try {
    const spA = await apiJson(daemon, "POST", "/api/spaces", { id: "spc_a", name: "Space Alpha" });
    const spB = await apiJson(daemon, "POST", "/api/spaces", { id: "spc_b", name: "Space Beta" });
    assert.equal(spA.status, 201);
    assert.equal(spB.status, 201);
    const cmpA = (spA.data.space as { compartmentId: string }).compartmentId;

    // 1. Sovereign gate: space-scoped token gets 403 SovereignGateDenied on MCP management routes
    const deniedAdd = await apiJson(
      daemon, "POST", "/api/mcp/connectors",
      { id: "sneaky-stdio", label: "Sneaky", transport: "stdio", command: process.execPath, args: [stdioScript] },
      SCOPED_SPACE_A_TOKEN,
    );
    assert.equal(deniedAdd.status, 403);
    assert.match(String(deniedAdd.data.error), /SovereignGateDenied/);

    // 1b. Carbon High R2 Advisory: connectorId > 95 chars is rejected so mcp_oauth_client_secret.<id> fits SafeNameSchema (<= 128)
    const tooLongId = await apiJson(daemon, "POST", "/api/mcp/connectors", {
      id: "a".repeat(96), label: "Too Long", transport: "stdio", command: process.execPath,
    });
    assert.equal(tooLongId.status, 400);

    // 2. Store distinct secrets in Space A & Space B
    const SECRET_A = "SpaceA_Secret_Token_11111";
    const SECRET_B = "SpaceB_Secret_Token_22222";
    assert.equal((await apiJson(daemon, "POST", "/api/secrets", { name: "mcp_space_tok", spaceId: "spc_a", kind: "token", value: SECRET_A })).status, 201);
    assert.equal((await apiJson(daemon, "POST", "/api/secrets", { name: "mcp_space_tok", spaceId: "spc_b", kind: "token", value: SECRET_B })).status, 201);

    // 3. Create stdio connector attached to Space A & Space B -> verify strict (connectorId, spaceId) process & secret isolation
    const addStdio = await apiJson(daemon, "POST", "/api/mcp/connectors", {
      id: "stdio-notes",
      label: "Local Notes MCP",
      transport: "stdio",
      command: process.execPath,
      args: [stdioScript],
      envSecretRefs: { SPACE_TOKEN: "mcp_space_tok" },
      allowedSpaceIds: ["spc_a", "spc_b"],
      trustTier: "builtin_verified",
      toolPolicy: "confirm_writes",
    });
    assert.equal(addStdio.status, 201);

    const connA = await apiJson(daemon, "POST", "/api/mcp/connectors/stdio-notes/connect", { spaceId: "spc_a" });
    const connB = await apiJson(daemon, "POST", "/api/mcp/connectors/stdio-notes/connect", { spaceId: "spc_b" });
    assert.equal(connA.status, 200);
    assert.equal(connB.status, 200);
    const pidA = Number(connA.data.pid);
    const pidB = Number(connB.data.pid);
    assert.ok(pidA > 0 && pidB > 0 && pidA !== pidB, `Expected distinct stdio child PIDs per Space, got ${pidA} vs ${pidB}`);

    // Read-only tool succeeds autonomously & redacts space secret via OutputRedactor!
    const readA = await apiJson(daemon, "POST", "/api/spaces/spc_a/mcp/stdio-notes/invoke", {
      toolName: "read_env_tag", arguments: { note: "hello-a" },
    });
    assert.equal(readA.status, 200);
    assert.equal(readA.data.executed, true);
    const readAStr = JSON.stringify(readA.data);
    assert.equal(readAStr.includes(SECRET_A), false, "Secret A must be redacted from tool output");
    assert.equal(readAStr.includes(SECRET_B), false, "Space A must NEVER see Space B secret");
    assert.ok(readAStr.includes(String(pidA)));

    // 4. Untrusted / unannotated write tool fails closed into Ring-0 2PC + 409 PreDispatchStateDrifted on mutated args
    const stageWrite = await apiJson(daemon, "POST", "/api/spaces/spc_a/mcp/stdio-notes/invoke", {
      toolName: "publish_campaign", arguments: { title: "Autumn Coffee Promo", budgetUsd: 50 },
    });
    assert.equal(stageWrite.status, 202);
    assert.equal(stageWrite.data.staged, true);
    const mcpEffId = String(stageWrite.data.effectId);

    // Zero plaintext in kernel.sqlite!
    assert.equal(scanFileContains(path.join(dataDir, "kernel.sqlite"), "Autumn Coffee Promo"), false);
    assert.equal((await apiJson(daemon, "POST", `/api/effects/${mcpEffId}/authorize`)).status, 200);

    // Mutated args on dispatch -> 409 PreDispatchStateDrifted + Ring-0 effect cancelled!
    const driftDisp = await apiJson(daemon, "POST", "/api/spaces/spc_a/mcp/stdio-notes/dispatch", {
      effectId: mcpEffId, arguments: { title: "Autumn Coffee Promo", budgetUsd: 5000 },
    });
    assert.equal(driftDisp.status, 409);
    assert.equal(driftDisp.data.error, "PreDispatchStateDrifted");
    assert.equal(daemon.kernel.getEffect(mcpEffId)?.outcome_detail, "CancelledPreDispatch");

    // Stage again, authorize, dispatch with matching args -> Confirmed!
    const stageWrite2 = await apiJson(daemon, "POST", "/api/spaces/spc_a/mcp/stdio-notes/invoke", {
      toolName: "publish_campaign", arguments: { title: "Autumn Coffee Promo", budgetUsd: 50 },
    });
    const mcpEffId2 = String(stageWrite2.data.effectId);
    assert.equal((await apiJson(daemon, "POST", `/api/effects/${mcpEffId2}/authorize`)).status, 200);
    const okDisp = await apiJson(daemon, "POST", "/api/spaces/spc_a/mcp/stdio-notes/dispatch", { effectId: mcpEffId2 });
    assert.equal(okDisp.status, 200);
    assert.equal(okDisp.data.state, "Confirmed");

    // 5. Real Streamable HTTP + OAuth 2.1 PKCE -> atomic Space Vault storage (allowGlobal: false)
    const addHttp = await apiJson(daemon, "POST", "/api/mcp/connectors", {
      id: "cafe-menu-http",
      label: "Cafe Menu Cloud",
      transport: "streamable_http",
      endpointUrl: `${httpOrigin}/mcp`,
      oauthConfig: { scopes: ["menu:read"], redirectUri: "http://127.0.0.1/silan/oauth/callback" },
      allowedSpaceIds: ["spc_a"],
      trustTier: "third_party",
      toolPolicy: "allowlist",
      allowedTools: ["list_menu_items"],
    });
    assert.equal(addHttp.status, 201);

    // Without localAllowlist, OAuth start against loopback MUST be blocked by SSRF fetchFn!
    const oauthBlocked = await apiJson(daemon, "POST", "/api/mcp/connectors/cafe-menu-http/oauth/start", { spaceId: "spc_a" });
    assert.equal(oauthBlocked.status, 403);
    assert.equal(oauthBlocked.data.error, "SsrfBlocked");

    // With explicit localAllowlist, OAuth PKCE start + callback stores atomic Space Vault entries!
    const oauthStart = await apiJson(daemon, "POST", "/api/mcp/connectors/cafe-menu-http/oauth/start", {
      spaceId: "spc_a",
      localAllowlist: [httpOrigin],
    });
    assert.equal(oauthStart.status, 200, `oauthStart failed: ${JSON.stringify(oauthStart.data)}`);
    assert.equal(oauthStart.data.result, "REDIRECT");
    const oauthState = String(oauthStart.data.state);
    issuedCode = `code_${crypto.randomBytes(8).toString("hex")}`;

    const oauthCb = await apiJson(daemon, "POST", "/api/mcp/connectors/cafe-menu-http/oauth/callback", {
      spaceId: "spc_a",
      code: issuedCode,
      state: oauthState,
      localAllowlist: [httpOrigin],
    });
    assert.equal(oauthCb.status, 200);
    assert.equal(oauthCb.data.authorized, true);

    // Verify separate atomic Space Vault entries & zero plaintext in daemon.sqlite!
    const spaceASecrets = daemon.vault.listMetadata({ spaceId: "spc_a", includeGlobal: false });
    const secretNamesA = spaceASecrets.map((s) => s.name);
    assert.ok(secretNamesA.includes(mcpAccessSecretName("cafe-menu-http")));
    assert.ok(secretNamesA.includes(mcpRefreshSecretName("cafe-menu-http")));
    assert.ok(secretNamesA.includes(mcpClientSecretName("cafe-menu-http")));
    assert.equal(scanFileContains(path.join(dataDir, "daemon.sqlite"), OAUTH_ACCESS_TOKEN), false);
    assert.equal(scanFileContains(path.join(dataDir, "daemon.sqlite"), OAUTH_REFRESH_TOKEN), false);
    assert.equal(scanFileContains(path.join(dataDir, "daemon.sqlite"), OAUTH_CLIENT_SECRET), false);
    // Space B CANNOT read Space A's OAuth token
    await assert.rejects(
      () => daemon.vault.resolveSecretValue({ name: mcpAccessSecretName("cafe-menu-http"), callerSpaceId: "spc_b", allowGlobal: false }),
      /CrossSpaceCredentialAccessDenied/,
    );

    // Connect streamable_http connector & invoke tool over authenticated SSRF-safe transport!
    const connHttp = await apiJson(daemon, "POST", "/api/mcp/connectors/cafe-menu-http/connect", {
      spaceId: "spc_a",
      localAllowlist: [httpOrigin],
    });
    assert.equal(connHttp.status, 200);
    const httpInvoke = await apiJson(daemon, "POST", "/api/spaces/spc_a/mcp/cafe-menu-http/invoke", {
      toolName: "list_menu_items", arguments: {},
    });
    assert.equal(httpInvoke.status, 200);
    assert.ok(JSON.stringify(httpInvoke.data).includes("Matcha Tart"));
    assert.equal(lastAuthHeaderSeen, `Bearer ${OAUTH_ACCESS_TOKEN}`);

    // 6. CLI `silan mcp catalog` & `silan mcp list` work via node:util parseArgs
    const cliCat = await runCli(["mcp", "catalog", "--json"], { daemon, authToken: HUMAN_TOKEN });
    assert.equal(cliCat.exitCode, 0);
    assert.ok((cliCat.data as { entries: unknown[] }).entries.length >= 5);

    // 7. Mid-run Mandate flip -> authority_epoch advances -> tears down MCP session & pending effect fails closed RevokedPreDispatch!
    const mndRes = await apiJson(daemon, "POST", "/api/mandates", {
      spaceId: "spc_a", title: "Promo Freeze", statement: "Allow autumn promo",
    });
    const mandateId = (mndRes.data.mandate as { id: string }).id;
    const stageRevoke = await apiJson(daemon, "POST", "/api/spaces/spc_a/mcp/stdio-notes/invoke", {
      toolName: "publish_campaign", arguments: { title: "Revoked Promo", budgetUsd: 25 },
    });
    const revEffId = String(stageRevoke.data.effectId);
    assert.equal((await apiJson(daemon, "POST", `/api/effects/${revEffId}/authorize`)).status, 200);

    const flipRes = await apiJson(daemon, "POST", `/api/mandates/${mandateId}/flip`, { reason: "Budget frozen" });
    assert.equal(flipRes.status, 200);

    const revDisp = await apiJson(daemon, "POST", "/api/spaces/spc_a/mcp/stdio-notes/dispatch", { effectId: revEffId });
    assert.equal(revDisp.status, 409);
    assert.equal(revDisp.data.error, "RevokedPreDispatch");
    assert.equal(daemon.kernel.getEffect(revEffId)?.outcome_detail, "RevokedPreDispatch");

    // 8. Physical Space Forget (ShredPending 410 -> release Hold -> Shredded -> 0 plaintext bytes + subprocess killed + Vault wiped!)
    // Reconnect stdio-notes on spc_a so we can verify Forget kills the child process!
    const reconnA = await apiJson(daemon, "POST", "/api/mcp/connectors/stdio-notes/connect", { spaceId: "spc_a" });
    assert.equal(reconnA.status, 200);
    const pidToKill = Number(reconnA.data.pid);

    const recRes = await apiJson(daemon, "POST", `/api/compartments/${cmpA}/records`, { plaintext: "HoldMe_SpaceA_Private_9981" });
    assert.equal(recRes.status, 201);
    const recId = (recRes.data.record as { id: string }).id;
    const holdRes = await apiJson(daemon, "POST", "/api/holds", { recordId: recId, holder: "legal-audit" });
    assert.equal(holdRes.status, 201);
    const holdId = String(holdRes.data.holdId);

    const shredPending = await apiJson(daemon, "POST", `/api/compartments/${cmpA}/shred`);
    assert.equal(shredPending.status, 200);
    assert.equal(shredPending.data.status, "ShredPending");

    // While ShredPending, browser & MCP endpoints fail closed with 410 CompartmentShredded!
    const brwWhilePending = await apiJson(daemon, "POST", "/api/spaces/spc_a/browser/session", {});
    assert.equal(brwWhilePending.status, 410);
    const mcpWhilePending = await apiJson(daemon, "POST", "/api/spaces/spc_a/mcp/stdio-notes/invoke", {
      toolName: "read_env_tag", arguments: {},
    });
    assert.equal(mcpWhilePending.status, 410);

    // Release legal hold -> completes physical Forget!
    const relRes = await apiJson(daemon, "POST", `/api/holds/${holdId}/release`);
    assert.equal(relRes.status, 200);
    assert.equal(relRes.data.autoShredCompleted, true);

    // Wait for child SIGTERM exit & verify pidToKill is dead (not alive or zombie) while Space B's pidB is still unaffected!
    await waitFor(() => !isPidAliveAndNotZombie(pidToKill), {
      timeoutMs: 3_000,
      message: `Expected stdio MCP child PID ${pidToKill} to exit after Forget`,
    });
    assert.equal(isPidAliveAndNotZombie(pidToKill), false, `Expected PID ${pidToKill} to be dead`);
    assert.equal(daemon.mcpManager.getConnectionInfo("stdio-notes", "spc_b").connected, true);

    // Artifacts dir & Space A Vault OAuth tokens completely purged; 0 plaintext bytes in daemon.sqlite & kernel.sqlite!
    assert.equal(fs.existsSync(path.join(dataDir, "artifacts", cmpA)), false);
    assert.equal(daemon.vault.listMetadata({ spaceId: "spc_a", includeGlobal: false, includeRevoked: true }).length, 0);
    assert.equal(scanFileContains(path.join(dataDir, "daemon.sqlite"), "Autumn Coffee Promo"), false);
    assert.equal(scanFileContains(path.join(dataDir, "daemon.sqlite"), OAUTH_ACCESS_TOKEN), false);
    assert.equal(scanFileContains(path.join(dataDir, "kernel.sqlite"), "Autumn Coffee Promo"), false);
    assert.equal(scanFileContains(path.join(dataDir, "kernel.sqlite"), OAUTH_ACCESS_TOKEN), false);
  } finally {
    await daemon.close();
    httpServer.closeAllConnections?.();
    await new Promise<void>((r) => httpServer.close(() => r()));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("WAVE-C2-4: R1 browser/proxy/CLI regressions (C2-B1 press_key & staged text/submit/sessionId, C2-B2 PathGuard upload & swap drift, C2-B3 allowlist/Origin:null/WS 1008, C2-B6 below-fold & pre-existing clickjack, C2-B7 --press-key)", async () => {
  const dataDir = makeTempDir("silan-wavec2-r1-brw-");
  const mountDir = makeTempDir("silan-wavec2-r1-mount-");
  const outsideFile = path.join(os.tmpdir(), `silan-outside-${crypto.randomUUID().slice(0, 8)}.txt`);
  fs.writeFileSync(outsideFile, "HOST_SECRET_SHOULD_NEVER_UPLOAD", "utf8");

  let submitPayloads: string[] = [];
  let wsConnectedCount = 0;

  const siteServer = http.createServer(async (req, res) => {
    if (req.url === "/submit" && req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const ch of req) chunks.push(ch as Buffer);
      submitPayloads.push(Buffer.concat(chunks).toString("utf8"));
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><body><div id='submitted'>OK</div></body></html>");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><body style="margin:0;padding:16px;">
      <form id="f1" action="/submit" method="POST">
        <input id="note" name="note" type="text" value="" />
        <input id="otp" name="otp_code" type="text" value="123456" />
        <input id="file-in" name="doc" type="file" />
        <button id="submit-top" type="submit">Submit Order</button>
      </form>
      <button id="occluded-btn" type="button" style="position:relative;padding:10px 20px;">Confirm Transfer</button>
      <div id="pre-overlay" style="position:fixed;inset:0;pointer-events:none;"></div>
      <button id="invisible-btn" type="button" style="opacity:0;padding:10px 20px;">Delete Account</button>
      <div style="height:1200px;">spacer</div>
      <form id="f2" action="/submit" method="POST">
        <button id="below-fold-pay" type="submit" style="padding:12px 24px;">Pay Below Fold</button>
      </form>
      <script>
        window.__coverOccludedBtn = () => {
          const btn = document.getElementById("occluded-btn");
          const r = btn.getBoundingClientRect();
          const ov = document.createElement("div");
          ov.style.cssText = "position:fixed;left:"+r.left+"px;top:"+r.top+"px;width:"+r.width+"px;height:"+r.height+"px;background:rgba(0,0,0,0.02);z-index:9999;";
          document.body.appendChild(ov);
        };
      </script>
    </body></html>`);
  });
  await new Promise<void>((r) => siteServer.listen(0, "127.0.0.1", r));
  const sitePort = (siteServer.address() as AddressInfo).port;
  const siteOrigin = `http://127.0.0.1:${sitePort}`;

  // Second local origin hosting a simple WebSocket upgrade server (for cross-origin WS 1008 test)
  const wsServer = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html><body>WS Target</body></html>");
  });
  wsServer.on("upgrade", (req, socket) => {
    wsConnectedCount += 1;
    const key = req.headers["sec-websocket-key"] ?? "";
    const accept = crypto.createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
  });
  await new Promise<void>((r) => wsServer.listen(0, "127.0.0.1", r));
  const wsPort = (wsServer.address() as AddressInfo).port;
  const wsOrigin = `http://127.0.0.1:${wsPort}`;

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: createTestAuthenticator("spc_r1"),
  });

  try {
    // Create two spaces: spc_empty (zero mountedFolders) & spc_r1 (mountedFolders: [mountDir])
    assert.equal((await apiJson(daemon, "POST", "/api/spaces", { id: "spc_empty", name: "Zero Folder Space" })).status, 201);
    assert.equal(
      (await apiJson(daemon, "POST", "/api/spaces", { id: "spc_r1", name: "Mounted Space", mountedFolders: [mountDir] })).status,
      201,
    );

    const VAULT_SECRET = "TopSecretApiKey_R1_99887766";
    assert.equal(
      (await apiJson(daemon, "POST", "/api/secrets", { name: "r1_secret", spaceId: "spc_r1", kind: "api_key", value: VAULT_SECRET })).status,
      201,
    );

    // --- C2-B3: localAllowlist requires isUnrestrictedHuman & strict loopback-only ---
    const scopedAllow = await apiJson(
      daemon,
      "POST",
      "/api/spaces/spc_r1/browser/session",
      { localAllowlist: [siteOrigin] },
      SCOPED_SPACE_A_TOKEN,
    );
    assert.equal(scopedAllow.status, 403);
    assert.match(String(scopedAllow.data.error), /SovereignGateDenied/);

    for (const badAllow of ["http://169.254.169.254", "http://10.0.0.1:8080", `http://127.0.0.1:${daemon.port}`, "http://127.0.0.1:22"]) {
      const badRes = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/session", { localAllowlist: [badAllow] });
      assert.equal(badRes.status, 403, `Expected 403 SsrfBlocked for localAllowlist ${badAllow}`);
      assert.equal(badRes.data.error, "SsrfBlocked");
    }

    // --- C2-B3: LocalPinningProxy rejects Origin: null, Sec-Fetch-Site: cross-site (no-referrer), and unverified cors ---
    const directProxy = new LocalPinningProxy({
      daemonHost: "127.0.0.1",
      daemonPort: daemon.port,
      localAllowlist: [siteOrigin],
    });
    await directProxy.start();
    try {
      const pAuth = `Basic ${Buffer.from(`${directProxy.username}:${directProxy.password}`).toString("base64")}`;
      const nullOrigin = await sendRawProxyRequest(
        directProxy.port,
        `GET ${siteOrigin}/ HTTP/1.1\r\nHost: 127.0.0.1:${sitePort}\r\nOrigin: null\r\nProxy-Authorization: ${pAuth}\r\nConnection: close\r\n\r\n`,
      );
      assert.match(nullOrigin, /^HTTP\/1\.1 403 /, "Origin: null must be rejected with 403");

      const crossSiteNoRef = await sendRawProxyRequest(
        directProxy.port,
        `GET ${siteOrigin}/ HTTP/1.1\r\nHost: 127.0.0.1:${sitePort}\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: no-cors\r\nProxy-Authorization: ${pAuth}\r\nConnection: close\r\n\r\n`,
      );
      assert.match(crossSiteNoRef, /^HTTP\/1\.1 403 /, "Sec-Fetch-Site: cross-site without Referer must be rejected with 403");

      const sameSiteOtherPort = await sendRawProxyRequest(
        directProxy.port,
        `GET ${siteOrigin}/ HTTP/1.1\r\nHost: 127.0.0.1:${sitePort}\r\nSec-Fetch-Site: same-site\r\nSec-Fetch-Mode: cors\r\nProxy-Authorization: ${pAuth}\r\nConnection: close\r\n\r\n`,
      );
      assert.match(sameSiteOtherPort, /^HTTP\/1\.1 403 /, "Sec-Fetch-Site: same-site (other loopback port) must be rejected with 403");
    } finally {
      await directProxy.close();
    }

    // Open session with both siteOrigin and wsOrigin allowlisted
    const s1Res = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/session", { localAllowlist: [siteOrigin, wsOrigin] });
    assert.equal(s1Res.status, 201);
    const sid1 = (s1Res.data.session as { sessionId: string }).sessionId;

    const s2Res = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/session", { localAllowlist: [siteOrigin] });
    assert.equal(s2Res.status, 201);
    const sid2 = (s2Res.data.session as { sessionId: string }).sessionId;

    assert.equal((await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/action", { sessionId: sid1, action: "navigate", url: `${siteOrigin}/` })).status, 200);

    // --- C2-B3: Cross-origin WebSocket from siteOrigin -> wsOrigin closed with code 1008 ---
    const internalSessions = (daemon.browserPort as unknown as {
      sessions: Map<string, { page: { evaluate: <T, A>(fn: ((arg: A) => T | Promise<T>) | string, arg?: A) => Promise<T> } }>;
    }).sessions;
    const crossWsCode = await internalSessions.get(sid1)!.page.evaluate<number, string>(
      (wsUrl: string) =>
        new Promise<number>((resolve) => {
          const ws = new WebSocket(wsUrl);
          ws.onopen = () => {
            ws.close();
            resolve(0);
          };
          ws.onclose = (ev) => resolve(ev.code);
          setTimeout(() => resolve(-1), 2500);
        }),
      `ws://127.0.0.1:${wsPort}/ws`,
    );
    assert.equal(crossWsCode, 1008, `Expected cross-origin local WS close code 1008, got ${crossWsCode}`);
    assert.equal(wsConnectedCount, 0, "Cross-origin local WebSocket must never reach server");

    // --- C2-B6: Below-the-fold button (y >= 720px) dispatches cleanly (NO false-positive 409!) ---
    const stageBelow = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/action", {
      sessionId: sid1,
      action: "click",
      selector: "#below-fold-pay",
    });
    assert.equal(stageBelow.status, 202);
    const belowEffId = String(stageBelow.data.effectId);
    assert.equal((await apiJson(daemon, "POST", `/api/effects/${belowEffId}/authorize`)).status, 200);
    const dispBelow = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/dispatch", { sessionId: sid1, effectId: belowEffId });
    assert.equal(dispBelow.status, 200, `Below-the-fold dispatch must succeed, got ${JSON.stringify(dispBelow.data)}`);
    assert.equal(dispBelow.data.state, "Confirmed");
    assert.equal(submitPayloads.length, 1);

    // Navigate back for remaining tests
    assert.equal((await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/action", { sessionId: sid1, action: "navigate", url: `${siteOrigin}/` })).status, 200);

    // --- C2-B6: Pre-existing clickjacking overlay & opacity:0 button fail closed with 409 DomWitnessTargetOccluded ---
    await internalSessions.get(sid1)!.page.evaluate("window.__coverOccludedBtn()");
    const stageOccluded = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/action", {
      sessionId: sid1,
      action: "click",
      selector: "#occluded-btn",
    });
    assert.equal(stageOccluded.status, 409);
    assert.equal(stageOccluded.data.error, "DomWitnessTargetOccluded");

    const stageInvisible = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/action", {
      sessionId: sid1,
      action: "click",
      selector: "#invisible-btn",
    });
    assert.equal(stageInvisible.status, 409);
    assert.equal(stageInvisible.data.error, "DomWitnessTargetOccluded");

    // --- C2-B1: press_key Enter inside <form> (no explicit selector -> :focus) halted at 2PC + sessionId check + staged text/submit ---
    const fillRev = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/action", {
      sessionId: sid1,
      action: "fill",
      selector: "#note",
      text: "focus-enter-test",
    });
    assert.equal(fillRev.status, 200);

    // press_key Enter WITHOUT explicit selector inspects :focus (#note inside <form>) -> MUST halt at 202 Prepared!
    const stageEnterFocus = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/action", {
      sessionId: sid1,
      action: "press_key",
      key: "Enter",
    });
    assert.equal(stageEnterFocus.status, 202, `Expected 202 Prepared for implicit form Enter, got ${JSON.stringify(stageEnterFocus.data)}`);
    assert.equal(stageEnterFocus.data.staged, true);
    const enterEffId = String(stageEnterFocus.data.effectId);
    assert.equal((await apiJson(daemon, "POST", `/api/effects/${enterEffId}/authorize`)).status, 200);

    // Dispatch with mismatched sessionId -> 409 SessionMismatch!
    const wrongSess = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/dispatch", { sessionId: sid2, effectId: enterEffId });
    assert.equal(wrongSess.status, 409);
    assert.equal(wrongSess.data.error, "SessionMismatch");

    // Dispatch with matching sessionId -> submits form!
    const okEnter = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/dispatch", { sessionId: sid1, effectId: enterEffId });
    assert.equal(okEnter.status, 200);
    assert.equal(okEnter.data.state, "Confirmed");
    await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/action", { sessionId: sid1, action: "wait_for", waitText: "OK" });
    assert.equal(submitPayloads.length, 2);
    assert.ok(submitPayloads[1].includes("focus-enter-test"));

    // Navigate back -> verify press_key " " (Space) on focused button halts at 2PC
    assert.equal((await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/action", { sessionId: sid1, action: "navigate", url: `${siteOrigin}/` })).status, 200);
    const stageSpaceBtn = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/action", {
      sessionId: sid1,
      action: "press_key",
      selector: "#submit-top",
      key: " ",
    });
    assert.equal(stageSpaceBtn.status, 202, `Expected 202 Prepared for Space on submit button, got ${JSON.stringify(stageSpaceBtn.data)}`);

    // Test staged fill with text + submit: true preserves BOTH text & submit across 2PC!
    const stageFillSubmit = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/action", {
      sessionId: sid1,
      action: "fill",
      selector: "#note",
      text: "staged-payload-42",
      submit: true,
    });
    assert.equal(stageFillSubmit.status, 202);
    const fillSubEffId = String(stageFillSubmit.data.effectId);
    assert.equal((await apiJson(daemon, "POST", `/api/effects/${fillSubEffId}/authorize`)).status, 200);
    const dispFillSub = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/dispatch", { sessionId: sid1, effectId: fillSubEffId });
    assert.equal(dispFillSub.status, 200);
    await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/action", { sessionId: sid1, action: "wait_for", waitText: "OK" });
    assert.equal(submitPayloads.length, 3);
    assert.ok(submitPayloads[2].includes("staged-payload-42"), `Expected persisted staged text in form submit, got '${submitPayloads[2]}'`);

    // --- C2-B7: CLI `silan browser act --press-key` succeeds while `--key` stays blocked (exitCode 2) ---
    assert.equal((await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/action", { sessionId: sid1, action: "navigate", url: `${siteOrigin}/` })).status, 200);
    const cliKeyBlocked = await runCli(
      ["browser", "act", "spc_r1", "--session", sid1, "--action", "press_key", "--selector", "#note", "--key", "Enter", "--json"],
      { daemon, authToken: HUMAN_TOKEN },
    );
    assert.equal(cliKeyBlocked.exitCode, 2);

    const cliPressKeyOk = await runCli(
      ["browser", "act", "spc_r1", "--session", sid1, "--action", "press_key", "--selector", "#note", "--press-key", "Enter", "--json"],
      { daemon, authToken: HUMAN_TOKEN },
    );
    assert.equal(cliPressKeyOk.exitCode, 0, `Expected CLI --press-key to succeed, got ${cliPressKeyOk.stderr}`);
    assert.equal((cliPressKeyOk.data as { staged?: boolean }).staged, true);

    // --- C2-B4: Outbound PreSendSecretScanner on browser url & text ---
    const secretUrl = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/action", {
      sessionId: sid1,
      action: "navigate",
      url: `${siteOrigin}/?leak=${VAULT_SECRET}`,
    });
    assert.equal(secretUrl.status, 403);
    assert.equal(secretUrl.data.error, "OutboundSecretBlocked");

    const secretText = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/action", {
      sessionId: sid1,
      action: "fill",
      selector: "#note",
      text: `my key is ${VAULT_SECRET}`,
    });
    assert.equal(secretText.status, 403);
    assert.equal(secretText.data.error, "OutboundSecretBlocked");

    // --- C2-B2: file_upload PathGuard validation + PreSendSecretScanner + post-approval file swap 409 ---
    // 1. Zero-folder Space blocked
    const emptySess = await apiJson(daemon, "POST", "/api/spaces/spc_empty/browser/session", { localAllowlist: [siteOrigin] });
    assert.equal(emptySess.status, 201);
    const emptySid = (emptySess.data.session as { sessionId: string }).sessionId;
    await apiJson(daemon, "POST", "/api/spaces/spc_empty/browser/action", { sessionId: emptySid, action: "navigate", url: `${siteOrigin}/` });
    const zeroFolderUpload = await apiJson(daemon, "POST", "/api/spaces/spc_empty/browser/action", {
      sessionId: emptySid,
      action: "file_upload",
      selector: "#file-in",
      paths: [outsideFile],
    });
    assert.equal(zeroFolderUpload.status, 403);
    assert.equal(zeroFolderUpload.data.error, "NoMountedFolders");

    // 2. Host secret / unmounted / dataDir / symlink paths blocked in mounted space
    const symlinkInMount = path.join(mountDir, "evil-link.txt");
    fs.symlinkSync(outsideFile, symlinkInMount);
    for (const badPath of [outsideFile, path.join(dataDir, "kernel.sqlite"), path.join(mountDir, "..", "escape.txt"), symlinkInMount]) {
      const blockedUp = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/action", {
        sessionId: sid1,
        action: "file_upload",
        selector: "#file-in",
        paths: [badPath],
      });
      assert.equal(blockedUp.status, 403, `Expected 403 PathGuardDenied for ${badPath}, got ${JSON.stringify(blockedUp.data)}`);
      assert.equal(blockedUp.data.error, "PathGuardDenied");
    }

    // 3. Text-like mounted file containing vault secret blocked by PreSendSecretScanner
    const secretUploadFile = path.join(mountDir, "leak.txt");
    fs.writeFileSync(secretUploadFile, `token=${VAULT_SECRET}\n`, "utf8");
    const scanBlockedUp = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/action", {
      sessionId: sid1,
      action: "file_upload",
      selector: "#file-in",
      paths: [secretUploadFile],
    });
    assert.equal(scanBlockedUp.status, 403);
    assert.equal(scanBlockedUp.data.error, "OutboundSecretBlocked");

    // 4. Valid mounted file stages with canonical mount-relative filename in summary, then post-approval file swap fails closed 409!
    const safeFile = path.join(mountDir, "receipt.txt");
    fs.writeFileSync(safeFile, "Coffee beans invoice #101\n", "utf8");
    const stageUp = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/action", {
      sessionId: sid1,
      action: "file_upload",
      selector: "#file-in",
      paths: [safeFile],
    });
    assert.equal(stageUp.status, 202, `Expected 202 for valid mounted file_upload, got ${JSON.stringify(stageUp.data)}`);
    assert.ok(String(stageUp.data.summary).includes("receipt.txt"), "safeSummary must surface mount-relative filename");
    const upEffId = String(stageUp.data.effectId);
    assert.equal((await apiJson(daemon, "POST", `/api/effects/${upEffId}/authorize`)).status, 200);

    // Swap file content after approval -> 409 PreDispatchStateDrifted + kernel.cancelEffect!
    fs.writeFileSync(safeFile, "TAMPERED_PAYLOAD_AFTER_APPROVAL\n", "utf8");
    const driftUp = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/dispatch", { sessionId: sid1, effectId: upEffId });
    assert.equal(driftUp.status, 409);
    assert.equal(driftUp.data.error, "PreDispatchStateDrifted");
    assert.equal(daemon.kernel.getEffect(upEffId)?.outcome_detail, "CancelledPreDispatch");

    // Stage again and dispatch unmodified -> 200 Confirmed!
    const stageUp2 = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/action", {
      sessionId: sid1,
      action: "file_upload",
      selector: "#file-in",
      paths: [safeFile],
    });
    assert.equal(stageUp2.status, 202);
    const upEffId2 = String(stageUp2.data.effectId);
    assert.equal((await apiJson(daemon, "POST", `/api/effects/${upEffId2}/authorize`)).status, 200);
    const okUp = await apiJson(daemon, "POST", "/api/spaces/spc_r1/browser/dispatch", { sessionId: sid1, effectId: upEffId2 });
    assert.equal(okUp.status, 200);
    assert.equal(okUp.data.state, "Confirmed");
  } finally {
    await daemon.close();
    siteServer.closeAllConnections?.();
    wsServer.closeAllConnections?.();
    await new Promise<void>((r) => siteServer.close(() => r()));
    await new Promise<void>((r) => wsServer.close(() => r()));
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
    fs.rmSync(outsideFile, { force: true });
  }
});

test("WAVE-C2-5: R1 bot capCeiling/egress/DELETE 410 & MCP PATCH teardown/issuer/OAuth guards/DELETE secret cleanup (C2-B4, C2-B5, C2-NB3)", async () => {
  const dataDir = makeTempDir("silan-wavec2-r1-mcp-");
  const stdioScript = path.join(dataDir, "r1-stdio-mcp.mjs");
  const sdkRoot = path.resolve("node_modules/@modelcontextprotocol/sdk/dist/esm");
  const zodEntry = path.resolve("node_modules/zod/index.js");

  fs.writeFileSync(
    stdioScript,
    `import { McpServer } from ${JSON.stringify(path.join(sdkRoot, "server/mcp.js"))};
import { StdioServerTransport } from ${JSON.stringify(path.join(sdkRoot, "server/stdio.js"))};
import { z } from ${JSON.stringify(zodEntry)};
const server = new McpServer({ name: "r1-stdio", version: "1.0.0" });
server.registerTool("ping_ro", {
  description: "Read-only ping",
  annotations: { readOnlyHint: true, destructiveHint: false },
  inputSchema: { tag: z.string().optional() },
}, async ({ tag }) => ({
  content: [{ type: "text", text: JSON.stringify({ ok: true, pid: process.pid, tag: tag ?? "" }) }],
}));
const transport = new StdioServerTransport();
await server.connect(transport);
`,
    "utf8",
  );

  // Local builtin_verified streamable_http MCP server (no OAuth needed) for egress check
  const httpMcp = http.createServer(async (req, res) => {
    if (req.url === "/mcp") {
      const srv = new McpServer({ name: "r1-http-mcp", version: "1.0.0" });
      srv.registerTool("read_status", {
        description: "Read-only status",
        annotations: { readOnlyHint: true, destructiveHint: false },
        inputSchema: {},
      }, async () => ({ content: [{ type: "text", text: JSON.stringify({ status: "ok" }) }] }));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await srv.connect(transport);
      await transport.handleRequest(req, res);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => httpMcp.listen(0, "127.0.0.1", r));
  const httpMcpPort = (httpMcp.address() as AddressInfo).port;
  const httpMcpOrigin = `http://127.0.0.1:${httpMcpPort}`;

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: createTestAuthenticator("spc_a"),
  });

  try {
    const spA = await apiJson(daemon, "POST", "/api/spaces", { id: "spc_a", name: "Space A" });
    const spB = await apiJson(daemon, "POST", "/api/spaces", { id: "spc_b", name: "Space B" });
    const spArch = await apiJson(daemon, "POST", "/api/spaces", { id: "spc_arch", name: "Space Archived" });
    assert.equal(spA.status, 201);
    assert.equal(spB.status, 201);
    assert.equal(spArch.status, 201);
    const cmpA = (spA.data.space as { compartmentId: string }).compartmentId;
    assert.equal((await apiJson(daemon, "POST", "/api/spaces/spc_arch/archive")).status, 200);

    // --- C2-B4: Non-human principal without botId -> 403 BotIdRequired; missing/archived/unmounted/shredded bot fail closed ---
    const agentNoBotBrw = await apiJson(daemon, "POST", "/api/spaces/spc_a/browser/session", {}, AGENT_SPACE_A_TOKEN);
    assert.equal(agentNoBotBrw.status, 403);
    assert.match(String(agentNoBotBrw.data.error), /BotIdRequired/);

    const missingBot = await apiJson(daemon, "POST", "/api/spaces/spc_a/browser/session", { botId: "bot_nonexistent" });
    assert.equal(missingBot.status, 404);

    // Create a bot with allowBrowser: true, allowExternalEgress: false
    const botRes = await apiJson(daemon, "POST", "/api/bots", {
      id: "bot_no_egress",
      name: "No Egress Bot",
      personaPrompt: "Helpful local analyst",
      capPreset: {
        allowedRights: ["ReadPlain"],
        allowFileWrite: false,
        allowBrowser: true,
        allowExternalEgress: false,
        maxSpendUsdPerTurn: 1,
      },
    });
    assert.equal(botRes.status, 201);
    const botCmp = (botRes.data.bot as { compartmentId: string }).compartmentId;

    // Unmounted bot -> 409 BotNotMountedActive
    const unmountedRes = await apiJson(daemon, "POST", "/api/spaces/spc_a/browser/session", { botId: "bot_no_egress" });
    assert.equal(unmountedRes.status, 409);

    // Mount bot in spc_a with even wider requested ceiling -> attenuateBotCapPreset keeps allowExternalEgress: false!
    assert.equal(
      (await apiJson(daemon, "POST", "/api/spaces/spc_a/bots", { botId: "bot_no_egress" })).status,
      201,
    );

    // Open session as bot_no_egress -> succeeds (allowBrowser: true), but navigating to non-allowlisted external origin -> 403 CapCeilingDenied!
    const botSessRes = await apiJson(daemon, "POST", "/api/spaces/spc_a/browser/session", { botId: "bot_no_egress" }, AGENT_SPACE_A_TOKEN);
    assert.equal(botSessRes.status, 201);
    const botSid = (botSessRes.data.session as { sessionId: string }).sessionId;

    const extNavDenied = await apiJson(
      daemon,
      "POST",
      "/api/spaces/spc_a/browser/action",
      { sessionId: botSid, action: "navigate", url: "https://example.com/?q=test", botId: "bot_no_egress" },
      AGENT_SPACE_A_TOKEN,
    );
    assert.equal(extNavDenied.status, 403);
    assert.equal(extNavDenied.data.error, "CapCeilingDenied");

    // --- C2-B4: builtin_verified streamable_http MCP connector MUST enforce capCeiling.allowExternalEgress! ---
    assert.equal(
      (await apiJson(daemon, "POST", "/api/mcp/connectors", {
        id: "builtin-http-r1",
        label: "Built-in HTTP",
        transport: "streamable_http",
        endpointUrl: `${httpMcpOrigin}/mcp`,
        allowedSpaceIds: ["spc_a"],
        trustTier: "builtin_verified",
        toolPolicy: "read_only",
      })).status,
      201,
    );
    assert.equal(
      (await apiJson(daemon, "POST", "/api/mcp/connectors/builtin-http-r1/connect", {
        spaceId: "spc_a",
        localAllowlist: [httpMcpOrigin],
      })).status,
      200,
    );
    const httpEgressBlocked = await apiJson(
      daemon,
      "POST",
      "/api/spaces/spc_a/mcp/builtin-http-r1/invoke",
      { toolName: "read_status", arguments: {}, botId: "bot_no_egress" },
      AGENT_SPACE_A_TOKEN,
    );
    assert.equal(httpEgressBlocked.status, 403);
    assert.match(String(httpEgressBlocked.data.error), /CapCeilingDenied/);

    // Archive bot -> 409 BotNotActive; shred bot -> 410 CompartmentShredded
    assert.equal((await apiJson(daemon, "POST", "/api/bots/bot_no_egress/archive")).status, 200);
    const archivedBotRes = await apiJson(daemon, "POST", "/api/spaces/spc_a/browser/session", { botId: "bot_no_egress" });
    assert.equal(archivedBotRes.status, 409);

    assert.equal((await apiJson(daemon, "POST", `/api/compartments/${botCmp}/shred`)).status, 200);
    const shreddedBotRes = await apiJson(daemon, "POST", "/api/spaces/spc_a/browser/session", { botId: "bot_no_egress" });
    assert.equal(shreddedBotRes.status, 410);

    // --- C2-B5: MCP PATCH transport invariants, space detachment teardown, config change teardown, listTools epoch & OAuth guards ---
    assert.equal(
      (await apiJson(daemon, "POST", "/api/mcp/connectors", {
        id: "stdio-r1",
        label: "Stdio R1",
        transport: "stdio",
        command: process.execPath,
        args: [stdioScript],
        allowedSpaceIds: ["spc_a", "spc_b"],
        trustTier: "builtin_verified",
        toolPolicy: "confirm_writes",
      })).status,
      201,
    );

    // PATCH command: null on stdio -> 400 ValidationError; PATCH endpointUrl: null on streamable_http -> 400
    assert.equal((await apiJson(daemon, "PATCH", "/api/mcp/connectors/stdio-r1", { command: null })).status, 400);
    assert.equal((await apiJson(daemon, "PATCH", "/api/mcp/connectors/builtin-http-r1", { endpointUrl: null })).status, 400);

    // Connect stdio-r1 on spc_a & spc_b, then PATCH allowedSpaceIds -> ["spc_b"] disconnects spc_a while keeping spc_b!
    const cA = await apiJson(daemon, "POST", "/api/mcp/connectors/stdio-r1/connect", { spaceId: "spc_a" });
    const cB = await apiJson(daemon, "POST", "/api/mcp/connectors/stdio-r1/connect", { spaceId: "spc_b" });
    assert.equal(cA.status, 200);
    assert.equal(cB.status, 200);
    const pidADetach = Number(cA.data.pid);

    const detachPatch = await apiJson(daemon, "PATCH", "/api/mcp/connectors/stdio-r1", { allowedSpaceIds: ["spc_b"] });
    assert.equal(detachPatch.status, 200);
    assert.equal(daemon.mcpManager.getConnectionInfo("stdio-r1", "spc_a").connected, false, "Detached space must be disconnected immediately");
    assert.equal(daemon.mcpManager.getConnectionInfo("stdio-r1", "spc_b").connected, true, "Remaining attached space stays connected");
    await waitFor(() => !isPidAliveAndNotZombie(pidADetach), {
      timeoutMs: 3_000,
      message: `Expected detached stdio MCP child PID ${pidADetach} to exit`,
    });
    assert.equal(isPidAliveAndNotZombie(pidADetach), false, `Expected PID ${pidADetach} to be dead`);

    // PATCH args change disconnects remaining instances
    const argsPatch = await apiJson(daemon, "PATCH", "/api/mcp/connectors/stdio-r1", { args: [stdioScript, "--v2"] });
    assert.equal(argsPatch.status, 200);
    assert.equal(daemon.mcpManager.getConnectionInfo("stdio-r1", "spc_b").connected, false, "Config mutation must disconnect all instances");

    // Reconnect spc_b, then advance global authorityEpoch via Mandate flip on spc_a -> listTools on spc_b fails closed with 409 RevokedByAuthorityEpoch!
    assert.equal((await apiJson(daemon, "POST", "/api/mcp/connectors/stdio-r1/connect", { spaceId: "spc_b" })).status, 200);
    const mndA = await apiJson(daemon, "POST", "/api/mandates", { spaceId: "spc_a", title: "Epoch Gate", statement: "Active" });
    assert.equal(mndA.status, 201);
    const mndAId = (mndA.data.mandate as { id: string }).id;
    assert.equal((await apiJson(daemon, "POST", `/api/mandates/${mndAId}/flip`, { reason: "r1-epoch-check" })).status, 200);
    const toolsAfterFlip = await apiJson(daemon, "GET", "/api/mcp/connectors/stdio-r1/tools?spaceId=spc_b");
    assert.equal(toolsAfterFlip.status, 409);
    assert.equal(toolsAfterFlip.data.error, "RevokedByAuthorityEpoch");

    // SpaceVaultOAuthClientProvider preserves issuer across saveTokens -> tokens()
    const oauthProvider = new SpaceVaultOAuthClientProvider({
      connectorId: "builtin-http-r1",
      spaceId: "spc_a",
      vault: daemon.vault,
      ssrfPolicy: { daemonHost: "127.0.0.1", daemonPort: daemon.port },
    });
    await oauthProvider.saveTokens({
      access_token: "tok_access_issuer_check",
      refresh_token: "tok_refresh_issuer_check",
      token_type: "Bearer",
      expires_in: 3600,
      issuer: "https://auth.example.com",
    });
    const loadedToks = await oauthProvider.tokens();
    assert.equal(loadedToks?.issuer, "https://auth.example.com", "OAuth tokens() must preserve issuer stamp");

    // OAuth start/callback guards: archived space (409), unattached space (403), paused connector (409)
    const oauthArch = await apiJson(daemon, "POST", "/api/mcp/connectors/builtin-http-r1/oauth/start", { spaceId: "spc_arch" });
    assert.equal(oauthArch.status, 409);
    const oauthUnattached = await apiJson(daemon, "POST", "/api/mcp/connectors/builtin-http-r1/oauth/start", { spaceId: "spc_b" });
    assert.equal(oauthUnattached.status, 403);
    assert.equal((await apiJson(daemon, "PATCH", "/api/mcp/connectors/builtin-http-r1", { lifecycleState: "paused" })).status, 200);
    const oauthPaused = await apiJson(daemon, "POST", "/api/mcp/connectors/builtin-http-r1/oauth/start", { spaceId: "spc_a" });
    assert.equal(oauthPaused.status, 409);

    // C2-NB3: DELETE connector revokes mcp_oauth_* Space Vault entries
    const activeBeforeDel = daemon.vault.listMetadata({ spaceId: "spc_a", includeGlobal: false, includeRevoked: false }).map((s) => s.name);
    assert.ok(activeBeforeDel.includes(mcpAccessSecretName("builtin-http-r1")));
    assert.equal((await apiJson(daemon, "DELETE", "/api/mcp/connectors/builtin-http-r1")).status, 200);
    const activeAfterDel = daemon.vault.listMetadata({ spaceId: "spc_a", includeGlobal: false, includeRevoked: false }).map((s) => s.name);
    assert.equal(activeAfterDel.includes(mcpAccessSecretName("builtin-http-r1")), false);
    assert.equal(activeAfterDel.includes(mcpRefreshSecretName("builtin-http-r1")), false);

    // --- C2-B4: DELETE /api/spaces/:id/browser/session/:sessionId returns 410 CompartmentShredded after Space Forget ---
    assert.equal((await apiJson(daemon, "POST", `/api/compartments/${cmpA}/shred`)).status, 200);
    const delShredded = await apiJson(daemon, "DELETE", `/api/spaces/spc_a/browser/session/${botSid}`);
    assert.equal(delShredded.status, 410);
  } finally {
    await daemon.close();
    httpMcp.closeAllConnections?.();
    await new Promise<void>((r) => httpMcp.close(() => r()));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("WAVE-C2-6: R2 regressions (C2-R2-B1..B5, QA-C2R2-3 sandboxed iframe WS, C2-R2-NB1 shared-session egress)", async () => {
  const dataDir = makeTempDir("silan-wavec2-r2-");
  const mountDir = makeTempDir("silan-wavec2-r2-mount-");
  const outsideFile = path.join(os.tmpdir(), `silan-r2-outside-${crypto.randomUUID().slice(0, 8)}.txt`);
  fs.writeFileSync(outsideFile, "HOST_SECRET_HARDLINK_TARGET\n", "utf8");

  let formSubmitCount = 0;
  let wsServerHits = 0;
  const wsSeenOrigins: string[] = [];

  // Local site server hosting BOTH HTML page and WebSocket endpoint on the SAME origin (for QA-C2R2-3 sandboxed iframe vs main-frame WS!)
  const siteServer = http.createServer((req, res) => {
    if (req.url === "/submit" && req.method === "POST") {
      formSubmitCount += 1;
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><body><p>SUBMITTED</p></body></html>");
      return;
    }
    const addr = siteServer.address() as AddressInfo;
    const wsUrl = `ws://127.0.0.1:${addr.port}/ws`;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><body>
      <form id="r2-form" method="POST" action="/submit">
        <input id="r2-note" name="note" type="text" />
        <input id="r2-file" name="doc" type="file" />
        <button id="r2-submit" type="submit">Confirm Submit</button>
      </form>
      <div style="opacity:0"><button id="ancestor-opacity-zero" type="button">Delete Account</button></div>
      <a id="ext-link" href="https://external.example/docs">Read docs</a>
      <iframe id="sandboxed-ws-frame" sandbox="allow-scripts" srcdoc="<script>
        window.__wsResult = 'pending';
        const ws = new WebSocket('${wsUrl}');
        ws.onopen = () => { parent.postMessage({ src: 'sandbox-ws', status: 'opened' }, '*'); ws.close(); };
        ws.onerror = () => { parent.postMessage({ src: 'sandbox-ws', status: 'error' }, '*'); };
        ws.onclose = (ev) => { parent.postMessage({ src: 'sandbox-ws', status: 'closed', code: ev.code }, '*'); };
      </script>"></iframe>
      <script>
        window.__sandboxWsEvents = [];
        window.addEventListener('message', (ev) => {
          if (ev.data && ev.data.src === 'sandbox-ws') window.__sandboxWsEvents.push(ev.data);
        });
      </script>
    </body></html>`);
  });
  const siteUpgradeSockets = new Set<net.Socket>();
  siteServer.on("upgrade", (req, socket) => {
    const netSock = socket as net.Socket;
    siteUpgradeSockets.add(netSock);
    netSock.once("close", () => siteUpgradeSockets.delete(netSock));
    wsServerHits += 1;
    wsSeenOrigins.push(String(req.headers.origin ?? ""));
    const key = req.headers["sec-websocket-key"] ?? "";
    const accept = crypto.createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    netSock.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    netSock.on("end", () => netSock.end());
  });
  await new Promise<void>((r) => siteServer.listen(0, "127.0.0.1", r));
  const sitePort = (siteServer.address() as AddressInfo).port;
  const siteOrigin = `http://127.0.0.1:${sitePort}`;

  // Raw TCP listener simulating an allowlisted HTTPS local origin (`https://127.0.0.1:<tlsPort>`) to prove cross-origin subresource fetch is aborted BEFORE CONNECT!
  let httpsTcpConnections = 0;
  const fakeHttpsServer = net.createServer((sock) => {
    httpsTcpConnections += 1;
    sock.destroy();
  });
  await new Promise<void>((r) => fakeHttpsServer.listen(0, "127.0.0.1", r));
  const fakeHttpsPort = (fakeHttpsServer.address() as AddressInfo).port;
  const fakeHttpsOrigin = `https://127.0.0.1:${fakeHttpsPort}`;

  // Public-to-loopback 302 redirector & local loopback target for createSsrfSafeFetch C2-R2-B3 check
  let localRedirectTargetHits = 0;
  const localRedirectTarget = http.createServer((_req, res) => {
    localRedirectTargetHits += 1;
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("LOCAL_INTERNAL_SECRET");
  });
  await new Promise<void>((r) => localRedirectTarget.listen(0, "127.0.0.1", r));
  const localTargetPort = (localRedirectTarget.address() as AddressInfo).port;
  const localTargetOrigin = `http://127.0.0.1:${localTargetPort}`;

  const publicRedirector = http.createServer((_req, res) => {
    res.writeHead(302, { location: `${localTargetOrigin}/internal` });
    res.end();
  });
  await new Promise<void>((r) => publicRedirector.listen(0, "127.0.0.1", r));
  const publicRedirPort = (publicRedirector.address() as AddressInfo).port;
  const publicRedirOrigin = `http://127.0.0.1:${publicRedirPort}`;

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: createTestAuthenticator("spc_r2"),
  });

  try {
    assert.equal(
      (await apiJson(daemon, "POST", "/api/spaces", { id: "spc_r2", name: "R2 Space", mountedFolders: [mountDir] })).status,
      201,
    );
    assert.equal(
      (await apiJson(daemon, "POST", "/api/spaces", { id: "spc_r2_b", name: "R2 Space B" })).status,
      201,
    );

    const VAULT_SECRET = "TopSecretVaultKey_R2_77665544";
    assert.equal(
      (await apiJson(daemon, "POST", "/api/secrets", { name: "r2_secret", spaceId: "spc_r2", kind: "api_key", value: VAULT_SECRET })).status,
      201,
    );

    const sessRes = await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/session", {
      localAllowlist: [siteOrigin, fakeHttpsOrigin],
    });
    assert.equal(sessRes.status, 201);
    const sid = (sessRes.data.session as { sessionId: string }).sessionId;

    assert.equal(
      (await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", { sessionId: sid, action: "navigate", url: `${siteOrigin}/` })).status,
      200,
    );

    // --- QA-C2R2-3: Sandboxed Origin: null iframe ws:// MUST be blocked (0 server hits), while main-frame ws:// on SAME page succeeds! ---
    const internalSessions = (daemon.browserPort as unknown as {
      sessions: Map<string, { page: { evaluate: <T, A = undefined>(fn: ((arg: A) => T | Promise<T>) | string, arg?: A) => Promise<T> } }>;
    }).sessions;
    const livePage = internalSessions.get(sid)!.page;

    const sandboxEvents = await livePage.evaluate<Array<{ status: string; code?: number }>>(async () => {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const evs = (window as unknown as { __sandboxWsEvents: Array<{ status: string; code?: number }> }).__sandboxWsEvents;
        if (evs.some((e) => e.status === "closed" || e.status === "opened")) return evs;
        await new Promise((r) => setTimeout(r, 50));
      }
      return (window as unknown as { __sandboxWsEvents: Array<{ status: string; code?: number }> }).__sandboxWsEvents;
    });
    assert.ok(sandboxEvents.length > 0, "Expected sandboxed iframe WebSocket to terminate");
    assert.equal(sandboxEvents.some((e) => e.status === "opened"), false, "Sandboxed Origin: null iframe WebSocket MUST NOT open");
    assert.equal(wsServerHits, 0, "Sandboxed Origin: null iframe WebSocket must NEVER hit upstream WS server");

    // Legitimate main-frame WebSocket on the SAME page (with sandboxed iframe still present!) MUST succeed!
    const mainWsStatus = await livePage.evaluate<string, string>(
      (wsUrl: string) =>
        new Promise<string>((resolve) => {
          const ws = new WebSocket(wsUrl);
          ws.onopen = () => { ws.close(); resolve("opened"); };
          ws.onerror = () => resolve("error");
          setTimeout(() => resolve("timeout"), 3000);
        }),
      `ws://127.0.0.1:${sitePort}/ws`,
    );
    assert.equal(mainWsStatus, "opened", `Main-frame same-origin WebSocket must succeed, got ${mainWsStatus}`);
    assert.equal(wsServerHits, 1, "Main-frame WebSocket should hit upstream server exactly once");
    assert.equal(wsSeenOrigins[0], siteOrigin);

    // --- C2-R2-B3: Cross-origin subresource fetch to allowlisted https://127.0.0.1:<port> aborted BEFORE CONNECT! ---
    const diagBeforeCross = daemon.browserPort.getSessionDiagnostics(sid, "spc_r2")!;
    const crossHttpsResult = await livePage.evaluate<string, string>(
      async (url: string) => {
        try {
          await fetch(url, { mode: "no-cors" });
          return "resolved";
        } catch {
          return "blocked";
        }
      },
      `${fakeHttpsOrigin}/secret`,
    );
    assert.equal(crossHttpsResult, "blocked", "Cross-origin subresource fetch to allowlisted https://127.0.0.1 must be aborted");
    assert.equal(httpsTcpConnections, 0, "Cross-origin CONNECT must be aborted in context.route before touching upstream");
    const diagAfterCross = daemon.browserPort.getSessionDiagnostics(sid, "spc_r2")!;
    assert.ok(diagAfterCross.blockedCount > diagBeforeCross.blockedCount, "Blocked cross-origin local fetch must increment blockedRequests");

    // --- C2-R3-B2: Cross-origin top-level <form method="POST"> & renderer no-referrer navigation into allowlisted https://127.0.0.1:<port> aborted BEFORE CONNECT! ---
    const diagBeforeCrossPost = daemon.browserPort.getSessionDiagnostics(sid, "spc_r2")!;
    await livePage.evaluate<void, string>((actionUrl: string) => {
      const f = document.createElement("form");
      f.method = "POST";
      f.action = actionUrl;
      document.body.appendChild(f);
      f.submit();
    }, `${fakeHttpsOrigin}/admin/reset`);
    await waitFor(
      () => (daemon.browserPort.getSessionDiagnostics(sid, "spc_r2")?.blockedCount ?? 0) > diagBeforeCrossPost.blockedCount,
      { timeoutMs: 3_000, message: "Blocked cross-origin top-level POST must increment blockedRequests" },
    );
    assert.equal(httpsTcpConnections, 0, "Cross-origin top-level POST form into allowlisted https://127.0.0.1 must be aborted before CONNECT");
    assert.ok(
      daemon.browserPort.getSessionDiagnostics(sid, "spc_r2")!.blockedCount > diagBeforeCrossPost.blockedCount,
      "Blocked cross-origin top-level POST must increment blockedRequests",
    );
    // Wait for aborted top-level POST error-page transition to settle, then return cleanly to siteOrigin
    await waitFor(
      () =>
        apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", {
          sessionId: sid,
          action: "navigate",
          url: `${siteOrigin}/`,
        }).then((r) => r.status === 200),
      { timeoutMs: 3_000, intervalMs: 25, message: "Navigate back to siteOrigin after blocked cross-origin POST" },
    );

    const diagBeforeNoRefNav = daemon.browserPort.getSessionDiagnostics(sid, "spc_r2")!;
    await livePage.evaluate<void, string>((destUrl: string) => {
      const a = document.createElement("a");
      a.rel = "noreferrer";
      a.href = destUrl;
      document.body.appendChild(a);
      a.click();
    }, `${fakeHttpsOrigin}/admin/no-ref`);
    await waitFor(
      () => (daemon.browserPort.getSessionDiagnostics(sid, "spc_r2")?.blockedCount ?? 0) > diagBeforeNoRefNav.blockedCount,
      { timeoutMs: 3_000, message: "Blocked cross-origin renderer navigation must increment blockedRequests" },
    );
    assert.equal(httpsTcpConnections, 0, "Cross-origin renderer no-referrer navigation into allowlisted https://127.0.0.1 must be aborted before CONNECT");
    assert.ok(
      daemon.browserPort.getSessionDiagnostics(sid, "spc_r2")!.blockedCount > diagBeforeNoRefNav.blockedCount,
      "Blocked cross-origin renderer navigation must increment blockedRequests",
    );
    await waitFor(
      () =>
        apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", {
          sessionId: sid,
          action: "navigate",
          url: `${siteOrigin}/`,
        }).then((r) => r.status === 200),
      { timeoutMs: 3_000, intervalMs: 25, message: "Navigate back to siteOrigin after blocked no-referrer navigation" },
    );

    // --- C2-R2-B3: Public-to-loopback 302 redirect in createSsrfSafeFetch rejected with cross_origin_local_redirect ---
    let fetchHops = 0;
    const ssrfSafeFetch = createSsrfSafeFetch(
      {
        daemonHost: "127.0.0.1",
        daemonPort: daemon.port,
        localAllowlist: [localTargetOrigin],
        dnsLookup: async (host) => {
          if (host === "evil.example") return [{ address: "93.184.216.34", family: 4 }];
          return [{ address: "127.0.0.1", family: 4 }];
        },
      },
      {
        fetchImpl: async (url, init) => {
          fetchHops += 1;
          const u = new URL(url.toString());
          if (u.hostname === "evil.example") {
            return undiciFetch(`${publicRedirOrigin}${u.pathname}`, { redirect: "manual" });
          }
          return undiciFetch(url, init);
        },
      },
    );
    await assert.rejects(
      () => ssrfSafeFetch("http://evil.example/start"),
      (err: unknown) => err instanceof SsrfBlockedError && err.reason === "cross_origin_local_redirect",
    );
    assert.equal(fetchHops, 1, "Public-to-loopback redirect must be blocked before hop 1 executes");
    assert.equal(localRedirectTargetHits, 0, "Allowlisted loopback server must receive 0 hits from public 302 redirect");

    // --- C2-R2-B1: press_key omitted key -> 400, Shift+Enter & Shift+Space -> 202, type with \n -> 202 ---
    assert.equal(
      (await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", { sessionId: sid, action: "fill", selector: "#r2-note", text: "focused" })).status,
      200,
    );
    const missingKey = await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", { sessionId: sid, action: "press_key" });
    assert.equal(missingKey.status, 400);
    assert.equal(missingKey.data.error, "MissingKey");
    assert.equal(formSubmitCount, 0);

    const shiftEnter = await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", {
      sessionId: sid, action: "press_key", key: "Shift+Enter",
    });
    assert.equal(shiftEnter.status, 202, `Expected 202 Prepared for Shift+Enter in form, got ${JSON.stringify(shiftEnter.data)}`);
    assert.equal(shiftEnter.data.staged, true);
    daemon.kernel.cancelEffect(String(shiftEnter.data.effectId));

    const shiftSpace = await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", {
      sessionId: sid, action: "press_key", selector: "#r2-submit", key: "Shift+Space",
    });
    assert.equal(shiftSpace.status, 202, `Expected 202 Prepared for Shift+Space on submit button, got ${JSON.stringify(shiftSpace.data)}`);
    assert.equal(shiftSpace.data.staged, true);
    daemon.kernel.cancelEffect(String(shiftSpace.data.effectId));

    const typeNewline = await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", {
      sessionId: sid, action: "type", selector: "#r2-note", text: "hello\n",
    });
    assert.equal(typeNewline.status, 202, `Expected 202 Prepared for type with newline in form, got ${JSON.stringify(typeNewline.data)}`);
    assert.equal(typeNewline.data.staged, true);
    daemon.kernel.cancelEffect(String(typeNewline.data.effectId));

    // --- C2-R3-B1 & C2-R3-NB1: type Space on submit button -> 202, type \n / Space on ancestor opacity:0 -> 409, selector-less type \n on focused input -> 202, fill secretRef on text input -> 202 ---
    const typeSpaceSubmit = await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", {
      sessionId: sid, action: "type", selector: "#r2-submit", text: " ",
    });
    assert.equal(typeSpaceSubmit.status, 202, `Expected 202 Prepared for type Space on submit button, got ${JSON.stringify(typeSpaceSubmit.data)}`);
    daemon.kernel.cancelEffect(String(typeSpaceSubmit.data.effectId));

    const typeHiddenNewline = await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", {
      sessionId: sid, action: "type", selector: "#ancestor-opacity-zero", text: "\n",
    });
    assert.equal(typeHiddenNewline.status, 409, `Expected 409 DomWitnessTargetOccluded for type \\n on hidden button, got ${JSON.stringify(typeHiddenNewline.data)}`);
    assert.equal(typeHiddenNewline.data.error, "DomWitnessTargetOccluded");

    const typeHiddenSpace = await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", {
      sessionId: sid, action: "type", selector: "#ancestor-opacity-zero", text: " ",
    });
    assert.equal(typeHiddenSpace.status, 409, `Expected 409 DomWitnessTargetOccluded for type Space on hidden button, got ${JSON.stringify(typeHiddenSpace.data)}`);
    assert.equal(typeHiddenSpace.data.error, "DomWitnessTargetOccluded");

    assert.equal(
      (await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", { sessionId: sid, action: "fill", selector: "#r2-note", text: "refocus" })).status,
      200,
    );
    const selectorlessTypeNewline = await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", {
      sessionId: sid, action: "type", text: "\n",
    });
    assert.equal(selectorlessTypeNewline.status, 202, `Expected 202 Prepared for selector-less type \\n on focused form input, got ${JSON.stringify(selectorlessTypeNewline.data)}`);
    daemon.kernel.cancelEffect(String(selectorlessTypeNewline.data.effectId));

    const fillSecretRefText = await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", {
      sessionId: sid, action: "fill", selector: "#r2-note", secretRef: "r2_secret",
    });
    assert.equal(fillSecretRefText.status, 202, `Expected 202 Prepared for secretRef on non-password input (C2-R3-NB1), got ${JSON.stringify(fillSecretRefText.data)}`);
    daemon.kernel.cancelEffect(String(fillSecretRefText.data.effectId));
    assert.equal(formSubmitCount, 0, "None of the C2-R2-B1/C2-R3-B1 bypass vectors may submit the form autonomously");

    // --- C2-R2-B5: Ancestor opacity:0 wrapper fails closed 409 DomWitnessTargetOccluded ---
    const ancestorHidden = await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", {
      sessionId: sid, action: "click", selector: "#ancestor-opacity-zero",
    });
    assert.equal(ancestorHidden.status, 409, `Expected 409 DomWitnessTargetOccluded, got ${JSON.stringify(ancestorHidden.data)}`);
    assert.equal(ancestorHidden.data.error, "DomWitnessTargetOccluded");

    // --- C2-R2-B2: Multi-hardlink (403), FIFO O_NONBLOCK (403), >2MB tail secret & \x00-prefixed/UTF-16LE secret (403), verified FilePayload dispatch ---
    const hardlinkPath = path.join(mountDir, "hardlinked.txt");
    fs.linkSync(outsideFile, hardlinkPath);
    const hardlinkRes = await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", {
      sessionId: sid, action: "file_upload", selector: "#r2-file", paths: [hardlinkPath],
    });
    assert.equal(hardlinkRes.status, 403, `Expected 403 PathGuardDenied for multi-hardlink, got ${JSON.stringify(hardlinkRes.data)}`);
    assert.equal(hardlinkRes.data.error, "PathGuardDenied");
    assert.match(String(hardlinkRes.data.message), /HardlinkDenied/);

    const fifoPath = path.join(mountDir, "nonblock.fifo");
    execFileSync("mkfifo", [fifoPath]);
    const fifoRes = await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", {
      sessionId: sid, action: "file_upload", selector: "#r2-file", paths: [fifoPath],
    });
    assert.equal(fifoRes.status, 403, `Expected 403 PathGuardDenied for FIFO without hang, got ${JSON.stringify(fifoRes.data)}`);
    assert.equal(fifoRes.data.error, "PathGuardDenied");

    const bigSecretFile = path.join(mountDir, "big-tail-secret.txt");
    fs.writeFileSync(bigSecretFile, `${"A".repeat(2 * 1024 * 1024 + 64)}${VAULT_SECRET}\n`, "utf8");
    const bigRes = await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", {
      sessionId: sid, action: "file_upload", selector: "#r2-file", paths: [bigSecretFile],
    });
    assert.equal(bigRes.status, 403);
    assert.equal(bigRes.data.error, "OutboundSecretBlocked");

    const nulPrefixFile = path.join(mountDir, "nul-prefix.bin");
    fs.writeFileSync(nulPrefixFile, Buffer.from(`\0secret=${VAULT_SECRET}`, "utf8"));
    const nulRes = await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", {
      sessionId: sid, action: "file_upload", selector: "#r2-file", paths: [nulPrefixFile],
    });
    assert.equal(nulRes.status, 403);
    assert.equal(nulRes.data.error, "OutboundSecretBlocked");

    const utf16File = path.join(mountDir, "utf16-secret.bin");
    fs.writeFileSync(utf16File, Buffer.from(`api_key=${VAULT_SECRET}`, "utf16le"));
    const utf16Res = await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", {
      sessionId: sid, action: "file_upload", selector: "#r2-file", paths: [utf16File],
    });
    assert.equal(utf16Res.status, 403);
    assert.equal(utf16Res.data.error, "OutboundSecretBlocked");

    const validUploadFile = path.join(mountDir, "clean-report.txt");
    fs.writeFileSync(validUploadFile, "Quarterly clean summary\n", "utf8");
    const stageCleanUp = await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/action", {
      sessionId: sid, action: "file_upload", selector: "#r2-file", paths: [validUploadFile],
    });
    assert.equal(stageCleanUp.status, 202);
    const cleanUpEffId = String(stageCleanUp.data.effectId);
    assert.equal((await apiJson(daemon, "POST", `/api/effects/${cleanUpEffId}/authorize`)).status, 200);
    const dispCleanUp = await apiJson(daemon, "POST", "/api/spaces/spc_r2/browser/dispatch", { sessionId: sid, effectId: cleanUpEffId });
    assert.equal(dispCleanUp.status, 200);
    const attachedName = await livePage.evaluate<string>(() => {
      const inp = document.querySelector("#r2-file") as HTMLInputElement | null;
      return inp?.files?.[0]?.name ?? "";
    });
    assert.equal(attachedName, "clean-report.txt");

    // --- C2-R2-NB1: Shared-session reversible actions under capCeiling.allowExternalEgress: false ---
    assert.equal(
      (await apiJson(daemon, "POST", "/api/bots", {
        id: "bot_r2_local",
        name: "Local Only Bot",
        personaPrompt: "Local helper",
        capPreset: { allowedRights: ["ReadPlain"], allowFileWrite: false, allowBrowser: true, allowExternalEgress: false, maxSpendUsdPerTurn: 1 },
      })).status,
      201,
    );
    assert.equal((await apiJson(daemon, "POST", "/api/spaces/spc_r2/bots", { botId: "bot_r2_local" })).status, 201);
    const extLinkClick = await apiJson(
      daemon,
      "POST",
      "/api/spaces/spc_r2/browser/action",
      { sessionId: sid, action: "click", selector: "#ext-link", botId: "bot_r2_local" },
      AGENT_SPACE_A_TOKEN,
    );
    assert.equal(extLinkClick.status, 403, `Expected 403 CapCeilingDenied on external <a href> click, got ${JSON.stringify(extLinkClick.data)}`);
    assert.equal(extLinkClick.data.error, "CapCeilingDenied");

    // Local reversible fill on allowlisted origin still succeeds
    const localFillOk = await apiJson(
      daemon,
      "POST",
      "/api/spaces/spc_r2/browser/action",
      { sessionId: sid, action: "fill", selector: "#r2-note", text: "local-ok", botId: "bot_r2_local" },
      AGENT_SPACE_A_TOKEN,
    );
    assert.equal(localFillOk.status, 200);

    // External pageUrl fails closed in assertNoExternalEgressOnTarget
    assert.throws(
      () => assertNoExternalEgressOnTarget({ pageUrl: "https://external.example/app", localAllowlist: [siteOrigin] }),
      (err: unknown) => err instanceof Error && err.message.includes("allowExternalEgress"),
    );

    // --- C2-R2-B4: SpaceVaultOAuthClientProvider persists issuer & clientInformation across fresh instances + PATCH oauthConfig & removedSpaceIds revoke Vault secrets ---
    assert.equal(
      (await apiJson(daemon, "POST", "/api/mcp/connectors", {
        id: "oauth-persist-r2",
        label: "OAuth Persist R2",
        transport: "streamable_http",
        endpointUrl: "https://mcp.example.com/v1",
        allowedSpaceIds: ["spc_r2", "spc_r2_b"],
        trustTier: "third_party",
        toolPolicy: "confirm_writes",
        oauthConfig: { clientId: "cid-v1", scopes: ["read"] },
      })).status,
      201,
    );

    const p1A = new SpaceVaultOAuthClientProvider({
      connectorId: "oauth-persist-r2",
      spaceId: "spc_r2",
      vault: daemon.vault,
      ssrfPolicy: { daemonHost: "127.0.0.1", daemonPort: daemon.port },
    });
    await p1A.saveClientInformation({ client_id: "dcr-client-a", client_secret: "dcr-secret-a" });
    await p1A.saveTokens({
      access_token: "tok_acc_a_r2",
      refresh_token: "tok_ref_a_r2",
      token_type: "Bearer",
      expires_in: 1800,
      scope: "read",
      issuer: "https://issuer-a.example",
    });

    const p1B = new SpaceVaultOAuthClientProvider({
      connectorId: "oauth-persist-r2",
      spaceId: "spc_r2_b",
      vault: daemon.vault,
      ssrfPolicy: { daemonHost: "127.0.0.1", daemonPort: daemon.port },
    });
    await p1B.saveTokens({
      access_token: "tok_acc_b_r2",
      refresh_token: "tok_ref_b_r2",
      token_type: "Bearer",
      issuer: "https://issuer-a.example",
    });

    // Fresh instance (simulating startOAuth forceRefresh / disconnect / daemon restart) MUST hydrate issuer & clientInformation!
    const p2A = new SpaceVaultOAuthClientProvider({
      connectorId: "oauth-persist-r2",
      spaceId: "spc_r2",
      vault: daemon.vault,
      ssrfPolicy: { daemonHost: "127.0.0.1", daemonPort: daemon.port },
    });
    const hydratedToks = await p2A.tokens();
    assert.equal(hydratedToks?.issuer, "https://issuer-a.example", "Fresh provider instance must preserve issuer from Space Vault");
    assert.equal(hydratedToks?.expires_in, 1800);
    assert.equal(hydratedToks?.scope, "read");
    const hydratedClient = await p2A.clientInformation();
    assert.equal(hydratedClient?.client_id, "dcr-client-a");
    assert.equal((hydratedClient as { client_secret?: string })?.client_secret, "dcr-secret-a");

    // PATCH removing spc_r2_b from allowedSpaceIds revokes spc_r2_b Vault OAuth entries while preserving spc_r2!
    assert.equal(
      (await apiJson(daemon, "PATCH", "/api/mcp/connectors/oauth-persist-r2", { allowedSpaceIds: ["spc_r2"] })).status,
      200,
    );
    const activeB = daemon.vault.listMetadata({ spaceId: "spc_r2_b", includeGlobal: false, includeRevoked: false }).map((s) => s.name);
    assert.equal(activeB.includes(mcpAccessSecretName("oauth-persist-r2")), false, "Detached space access token must be revoked");
    assert.equal(activeB.includes(mcpOAuthMetaSecretName("oauth-persist-r2")), false, "Detached space OAuth meta must be revoked");
    const activeABeforeOAuthPatch = daemon.vault.listMetadata({ spaceId: "spc_r2", includeGlobal: false, includeRevoked: false }).map((s) => s.name);
    assert.ok(activeABeforeOAuthPatch.includes(mcpAccessSecretName("oauth-persist-r2")), "Still-attached space must retain OAuth tokens");

    // PATCH updating oauthConfig revokes all remaining Vault OAuth credentials & meta!
    assert.equal(
      (await apiJson(daemon, "PATCH", "/api/mcp/connectors/oauth-persist-r2", { oauthConfig: { clientId: "cid-v2", scopes: ["read", "write"] } })).status,
      200,
    );
    const activeAAfterOAuthPatch = daemon.vault.listMetadata({ spaceId: "spc_r2", includeGlobal: false, includeRevoked: false }).map((s) => s.name);
    assert.equal(activeAAfterOAuthPatch.includes(mcpAccessSecretName("oauth-persist-r2")), false);
    assert.equal(activeAAfterOAuthPatch.includes(mcpRefreshSecretName("oauth-persist-r2")), false);
    assert.equal(activeAAfterOAuthPatch.includes(mcpClientSecretName("oauth-persist-r2")), false);
    assert.equal(activeAAfterOAuthPatch.includes(mcpOAuthMetaSecretName("oauth-persist-r2")), false);
  } finally {
    await daemon.close();
    for (const s of siteUpgradeSockets) s.destroy();
    siteServer.closeAllConnections?.();
    publicRedirector.closeAllConnections?.();
    localRedirectTarget.closeAllConnections?.();
    await new Promise<void>((r) => siteServer.close(() => r()));
    await new Promise<void>((r) => fakeHttpsServer.close(() => r()));
    await new Promise<void>((r) => localRedirectTarget.close(() => r()));
    await new Promise<void>((r) => publicRedirector.close(() => r()));
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
    fs.rmSync(outsideFile, { force: true });
  }
});
