import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import zlib from "node:zlib";
import { Hono } from "hono";
import { createDaemon, type DaemonAuthContext, type DaemonVariables } from "../apps/daemon/src/index.ts";
import { registerPublicAuthRoutes } from "../apps/daemon/src/routes/auth.ts";
import {
  DaemonDiagnosticsBuffer,
  decodeFeedbackScreenshot,
  DesktopBootstrapTokenStore,
} from "../apps/daemon/src/services/diagnostics-buffer.ts";
import { BrowserSessionManager } from "../apps/daemon/src/security/session-auth.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.byteLength, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function buildValid1x1PngBuffer(): Buffer {
  const magic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0); // width = 1
  ihdr.writeUInt32BE(1, 4); // height = 1
  ihdr[8] = 8; // bit depth = 8
  ihdr[9] = 2; // color type = RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const rawScanline = Buffer.from([0x00, 0x16, 0x4c, 0xe0]); // filter 0 + Velvet Cobalt pixel
  const idat = zlib.deflateSync(rawScanline);
  return Buffer.concat([
    magic,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function buildValidMinimalJpegBuffer(): Buffer {
  // Valid JFIF JPEG SOI (FF D8) + APP0 JFIF header (FF E0) + minimal DQT/SOF0/SOS/EOI (FF D9)
  return Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
    0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
  ]);
}

function buildValidMinimalWebpBuffer(): Buffer {
  // Valid RIFF....WEBP VP8L 1x1 lossless container
  const vp8lChunkPayload = Buffer.from([0x2f, 0x00, 0x00, 0x00, 0x00, 0x88, 0x88, 0x08]);
  const vp8lHeader = Buffer.alloc(8);
  vp8lHeader.write("VP8L", 0, "ascii");
  vp8lHeader.writeUInt32LE(vp8lChunkPayload.byteLength, 4);
  const riffBody = Buffer.concat([Buffer.from("WEBP", "ascii"), vp8lHeader, vp8lChunkPayload]);
  const riffHeader = Buffer.alloc(8);
  riffHeader.write("RIFF", 0, "ascii");
  riffHeader.writeUInt32LE(riffBody.byteLength, 4);
  return Buffer.concat([riffHeader, riffBody]);
}

function extractSessionCookiePair(setCookieHeader: string | null): string {
  assert.ok(setCookieHeader, "Expected Set-Cookie header on POST /api/auth/session");
  assert.match(setCookieHeader, /\bHttpOnly\b/i);
  assert.match(setCookieHeader, /\bSameSite=Strict\b/i);
  const match = /(silan_session=[^;\s]+)/.exec(setCookieHeader);
  assert.ok(match, `Missing silan_session cookie in Set-Cookie: ${setCookieHeader}`);
  return match[1]!;
}

test("V20-DESKTOP-AUTH-1: Loopback desktop bootstrap minting, 60s TTL, max-16 cap, atomic single-use slnd_ exchange, and non-loopback rejection", async () => {
  const dataDir = makeTempDir("silan-v20-desk-auth-");
  const ADMIN_TOKEN = "silan_v20_admin_daemon_token_0123456789abcdef";
  const SCOPED_TOKEN = "silan_v20_scoped_space_token_0123456789abcdef";

  let nowMs = 1_767_160_800_000;
  const clock = {
    wallNowMs: () => nowMs,
    bootNowMs: () => nowMs,
    monoNowMs: () => nowMs,
  };

  const authenticator = (req: { authorization?: string }): DaemonAuthContext => {
    const raw = req.authorization?.replace(/^Bearer\s+/i, "").trim() ?? "";
    if (raw === ADMIN_TOKEN) {
      return { ok: true, principal: "local-human", isHuman: true, authMethod: "header" };
    }
    if (raw === SCOPED_TOKEN) {
      return { ok: true, principal: "scoped-user", isHuman: true, spaceId: "spc_scoped", authMethod: "header" };
    }
    return { ok: false };
  };

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    clock,
    authenticator,
    watchS2Assets: false,
    disableExternalHarnesses: true,
  });

  try {
    // 1. Unauthenticated & space-scoped tokens cannot mint desktop bootstrap tokens
    const unauthMint = await fetch(`${daemon.url}/api/system/desktop-bootstrap`, { method: "POST" });
    assert.equal(unauthMint.status, 401);

    const scopedMint = await fetch(`${daemon.url}/api/system/desktop-bootstrap`, {
      method: "POST",
      headers: { authorization: `Bearer ${SCOPED_TOKEN}` },
    });
    assert.equal(scopedMint.status, 403);

    // 2. Reverse-proxied / tunnelled requests (X-Forwarded-For / CF-Connecting-IP) fail closed
    const proxiedMint = await fetch(`${daemon.url}/api/system/desktop-bootstrap`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ADMIN_TOKEN}`,
        "x-forwarded-for": "203.0.113.42",
      },
    });
    assert.equal(proxiedMint.status, 403);

    // 3. Direct loopback admin Bearer token mints a 256-bit single-use slnd_<base64url> token (60s TTL)
    const mintRes = await fetch(`${daemon.url}/api/system/desktop-bootstrap`, {
      method: "POST",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    assert.equal(mintRes.status, 200);
    const minted = (await mintRes.json()) as { ok: boolean; token: string; expiresAtMs: number };
    assert.equal(minted.ok, true);
    assert.match(minted.token, /^slnd_[A-Za-z0-9_-]{43}$/);
    assert.equal(minted.expiresAtMs, nowMs + 60_000);

    // 4. Forwarded/tunnelled session exchange fails closed without burning the token
    const proxiedExchange = await fetch(`${daemon.url}/api/auth/session`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": "198.51.100.24",
      },
      body: JSON.stringify({ token: minted.token }),
    });
    assert.equal(proxiedExchange.status, 403);

    // 5. Direct loopback POST /api/auth/session exchanges slnd_ token for HttpOnly silan_session cookie
    const loginRes = await fetch(`${daemon.url}/api/auth/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: minted.token }),
    });
    assert.equal(loginRes.status, 200);
    const loginBody = (await loginRes.json()) as {
      authenticated: boolean;
      principal: string;
      isHuman: boolean;
      spaceId: string | null;
    };
    assert.equal(loginBody.authenticated, true);
    assert.equal(loginBody.isHuman, true);
    assert.equal(loginBody.spaceId, null);
    const cookiePair = extractSessionCookiePair(loginRes.headers.get("set-cookie"));

    // 6. Replaying the same single-use slnd_ token immediately fails with 401
    const replayRes = await fetch(`${daemon.url}/api/auth/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: minted.token }),
    });
    assert.equal(replayRes.status, 401);

    // 7. Resulting silan_session cookie has full unrestricted human authority,
    //    but cookie-only callers STILL cannot mint new slnd_ bootstrap tokens
    const trayRes = await fetch(`${daemon.url}/api/system/tray-summary`, {
      headers: { cookie: cookiePair },
    });
    assert.equal(trayRes.status, 200);

    const cookieMintAttempt = await fetch(`${daemon.url}/api/system/desktop-bootstrap`, {
      method: "POST",
      headers: {
        cookie: cookiePair,
        origin: daemon.url,
      },
    });
    assert.equal(cookieMintAttempt.status, 403);

    // 8. 60-second TTL expiry enforcement
    const expiringMint = (await (
      await fetch(`${daemon.url}/api/system/desktop-bootstrap`, {
        method: "POST",
        headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      })
    ).json()) as { token: string };
    nowMs += 60_001;
    const expiredLogin = await fetch(`${daemon.url}/api/auth/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: expiringMint.token }),
    });
    assert.equal(expiredLogin.status, 401);

    // 9. Max 16 active entries FIFO eviction enforcement
    const mintedBatch: string[] = [];
    for (let i = 0; i < 17; i++) {
      const r = await fetch(`${daemon.url}/api/system/desktop-bootstrap`, {
        method: "POST",
        headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      });
      assert.equal(r.status, 200);
      const j = (await r.json()) as { token: string };
      mintedBatch.push(j.token);
    }
    // 1st token was evicted when 17th was minted; 17th remains valid
    const evictedLogin = await fetch(`${daemon.url}/api/auth/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: mintedBatch[0] }),
    });
    assert.equal(evictedLogin.status, 401);

    const newestLogin = await fetch(`${daemon.url}/api/auth/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: mintedBatch[16] }),
    });
    assert.equal(newestLogin.status, 200);

    // 10. Non-loopback socket remoteAddress (missing/non-loopback) fails closed with 403 on public auth route
    const store = new DesktopBootstrapTokenStore({ nowMs: () => nowMs });
    const isolatedToken = store.mint("local-human").token;
    const bareApp = new Hono<{ Variables: DaemonVariables }>();
    const sessionManager = new BrowserSessionManager({ nowMs: () => nowMs });
    registerPublicAuthRoutes(
      bareApp,
      {
        authenticator: () => ({ ok: false }),
        baseAuthenticator: () => ({ ok: false }),
        sessionManager,
      },
      { desktopBootstrapStore: store },
    );
    const nonSocketReq = await bareApp.request("http://127.0.0.1:4731/api/auth/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: isolatedToken }),
    });
    assert.equal(nonSocketReq.status, 403, "Requests without verified loopback socket address must fail closed");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V20-FEEDBACK-DIAG-1: 5xx/onError ring buffer, comprehensive secret scrubbing, and POST /api/system/feedback-bundle writer", async () => {
  // 1. Unit-verify ring buffer 200-entry cap & 10-minute pruning + app.onError scrubbing
  let bufNow = 1_767_161_000_000;
  const ring = new DaemonDiagnosticsBuffer({ nowMs: () => bufNow });
  for (let i = 0; i < 210; i++) {
    ring.recordHttp5xx({
      method: "POST",
      path: `/api/probe/${i}`,
      status: 503,
      summary: `Upstream error ${i} with sk-testLeakKey1234567890abcdef and Bearer secretBearerTok_${i}_987654`,
    });
  }
  const capped = ring.listRecentErrors();
  assert.equal(capped.length, 200, "Ring buffer must cap at 200 entries");
  assert.equal(capped[0]!.path, "/api/probe/10");
  assert.ok(!JSON.stringify(capped).includes("sk-testLeakKey1234567890abcdef"));
  assert.ok(!JSON.stringify(capped).includes("secretBearerTok_"));

  bufNow += 10 * 60_000 + 1;
  assert.equal(ring.listRecentErrors().length, 0, "Entries older than 10 minutes must prune automatically");

  // 2. End-to-end integration test against real createDaemon
  const dataDir = makeTempDir("silan-v20-feedback-");
  let nowMs = 1_767_162_000_000;
  const clock = {
    wallNowMs: () => nowMs,
    bootNowMs: () => nowMs,
    monoNowMs: () => nowMs,
  };

  const RAW_OPENAI_KEY = "sk-proj-LiveOpenAiSecretKey0123456789ABCDEFGH";
  const RAW_SHORT_SK = "sk-shortBetaKey987654321";
  const RAW_SLNC = "slnc_0123456789abcdef0123456789abcdef0123456789abcdef";
  const RAW_SLND = "slnd_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde";
  const RAW_BEARER = "rawBearerAdminCredential_998877665544332211";
  const RAW_VAULT_SECRET = "vault_custom_super_secret_value_2026";

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    clock,
    authToken: RAW_BEARER,
    watchS2Assets: false,
    disableExternalHarnesses: true,
  });

  try {
    daemon.redactor.register("VAULT_TEST", RAW_VAULT_SECRET, "vault:custom");

    // Emit an older event (> 3 minutes ago) and a recent event (< 3 minutes ago)
    daemon.store.emitEvent({
      type: "space.updated",
      spaceId: null,
      authorityEpoch: daemon.kernel.getAuthorityEpoch(),
      payload: { note: `old-event-outside-window ${RAW_SHORT_SK}` },
    });
    nowMs += 4 * 60_000; // advance 4 minutes so previous event falls outside 3-minute window
    daemon.store.emitEvent({
      type: "space.updated",
      spaceId: null,
      authorityEpoch: daemon.kernel.getAuthorityEpoch(),
      payload: { note: `recent-event-inside-window token=${RAW_SLNC} key=${RAW_OPENAI_KEY}` },
    });

    // Seed <dataDir>/logs/daemon-stderr.log with raw leaks to verify daemon tail scrubbing
    const logsDir = path.join(dataDir, "logs");
    fs.mkdirSync(logsDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      path.join(logsDir, "daemon-stderr.log"),
      [
        `[warn] retry header Authorization: Bearer ${RAW_BEARER}`,
        `[error] failed model call with ${RAW_OPENAI_KEY} and ${RAW_SLND} and ${RAW_VAULT_SECRET}`,
      ].join("\n") + "\n",
      { encoding: "utf8", mode: 0o600 },
    );

    // Trigger a real 5xx response on the daemon (Silan Connect not linked => 503 on /api/t3-connect/health)
    const errProbeRes = await fetch(`${daemon.url}/api/t3-connect/health`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${RAW_OPENAI_KEY}`,
      },
      body: JSON.stringify({ proof: "unlinked-probe" }),
    });
    assert.equal(errProbeRes.status, 503);

    // Verify includeLogs: false omits logs cleanly while still producing a valid bundle
    const noLogsRes = await fetch(`${daemon.url}/api/system/feedback-bundle`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${RAW_BEARER}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        kind: "feature_or_ux",
        summary: "Minimalist window drag bar feels crisp",
        includeLogs: false,
      }),
    });
    assert.equal(noLogsRes.status, 200);
    const noLogsBundle = (await noLogsRes.json()) as { diagnosticsPath: string };
    const noLogsDiag = JSON.parse(fs.readFileSync(noLogsBundle.diagnosticsPath, "utf8")) as {
      logsIncluded: boolean;
      clientLogs: unknown[];
      daemonErrors: unknown[];
      recentDaemonEvents: unknown[];
      daemonStderrTail: unknown[];
    };
    assert.equal(noLogsDiag.logsIncluded, false);
    assert.equal(noLogsDiag.clientLogs.length, 0);
    assert.equal(noLogsDiag.daemonErrors.length, 0);
    assert.equal(noLogsDiag.recentDaemonEvents.length, 0);
    assert.equal(noLogsDiag.daemonStderrTail.length, 0);

    // Verify invalid screenshotDataUrl fails closed with 400
    const badPngRes = await fetch(`${daemon.url}/api/system/feedback-bundle`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${RAW_BEARER}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        kind: "bug",
        summary: "Invalid screenshot test",
        screenshotDataUrl: "data:image/png;base64,bm90LWEtcG5nLWltYWdl",
      }),
    });
    assert.equal(badPngRes.status, 400);

    // Submit a complete bug report with valid PNG screenshot + secret-laden logs
    const validPngBuf = buildValid1x1PngBuffer();
    const validPngDataUrl = `data:image/png;base64,${validPngBuf.toString("base64")}`;

    const fbRes = await fetch(`${daemon.url}/api/system/feedback-bundle`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${RAW_BEARER}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        kind: "bug",
        summary: `Save failed after pasting ${RAW_OPENAI_KEY}, ${RAW_SHORT_SK}, Bearer ${RAW_BEARER}, and ${RAW_VAULT_SECRET}`,
        routeModule: "paper-studio/editor",
        includeLogs: true,
        screenshotDataUrl: validPngDataUrl,
        userAgent: `SilanDesktop/2.0.0-alpha.3 (${RAW_SLND})`,
        clientLogs: [
          {
            ts: nowMs - 1500,
            level: "error",
            source: "transport/http",
            message: `POST failed with ${RAW_SLNC}, ${RAW_SLND}, and x-api-key: ${RAW_SHORT_SK}`,
          },
        ],
      }),
    });
    assert.equal(fbRes.status, 200);
    const fbJson = (await fbRes.json()) as {
      ok: boolean;
      bundleId: string;
      bundleDir: string;
      reportPath: string;
      diagnosticsPath: string;
    };
    assert.equal(fbJson.ok, true);
    assert.match(fbJson.bundleId, /^fb_\d{8}-\d{6}_[0-9a-f]{8}$/);
    assert.equal(fbJson.bundleDir, path.join(dataDir, "feedback", fbJson.bundleId));
    assert.equal(fs.existsSync(fbJson.reportPath), true);
    assert.equal(fs.existsSync(fbJson.diagnosticsPath), true);

    const screenshotPath = path.join(fbJson.bundleDir, "screenshot.png");
    assert.equal(fs.existsSync(screenshotPath), true);
    assert.ok(fs.readFileSync(screenshotPath).equals(validPngBuf));

    const reportMd = fs.readFileSync(fbJson.reportPath, "utf8");
    const diagnosticsRaw = fs.readFileSync(fbJson.diagnosticsPath, "utf8");
    const diagnostics = JSON.parse(diagnosticsRaw) as {
      bundleId: string;
      kind: string;
      routeModule: string;
      logsIncluded: boolean;
      hasScreenshot: boolean;
      clientLogs: Array<{ message: string }>;
      daemonErrors: Array<{ status: number; summary: string }>;
      recentDaemonEvents: Array<{ payload: { note?: string } }>;
      daemonStderrTail: string[];
    };

    assert.ok(reportMd.includes(`# Silan Beta Feedback Report (\`${fbJson.bundleId}\`)`));
    assert.ok(reportMd.includes("`paper-studio/editor`"));
    assert.equal(diagnostics.bundleId, fbJson.bundleId);
    assert.equal(diagnostics.kind, "bug");
    assert.equal(diagnostics.logsIncluded, true);
    assert.equal(diagnostics.hasScreenshot, true);
    assert.equal(diagnostics.clientLogs.length, 1);
    assert.equal(diagnostics.daemonStderrTail.length, 2);

    // Recent events include only events within the last 3 minutes (excluding the 4-minute-old event)
    assert.ok(
      diagnostics.recentDaemonEvents.some((ev) => (ev.payload.note ?? "").includes("recent-event-inside-window")),
    );
    assert.ok(
      !diagnostics.recentDaemonEvents.some((ev) => (ev.payload.note ?? "").includes("old-event-outside-window")),
    );

    // ZERO secret bytes may survive in either report.md or diagnostics.json
    const combinedBundleText = `${reportMd}\n${diagnosticsRaw}`;
    for (const forbiddenSecret of [
      RAW_OPENAI_KEY,
      RAW_SHORT_SK,
      RAW_SLNC,
      RAW_SLND,
      RAW_BEARER,
      RAW_VAULT_SECRET,
    ]) {
      assert.equal(
        combinedBundleText.includes(forbiddenSecret),
        false,
        `Leaked unredacted secret '${forbiddenSecret}' into feedback bundle`,
      );
    }

    // Verify JPEG (screenshot.jpg) and WebP (screenshot.webp) screenshots work via both canonical dataUrl and UI dialog payloads
    const validJpegBuf = buildValidMinimalJpegBuffer();
    const validWebpBuf = buildValidMinimalWebpBuffer();

    const decodedJpeg = decodeFeedbackScreenshot(`data:image/jpeg;base64,${validJpegBuf.toString("base64")}`);
    assert.equal(decodedJpeg.filename, "screenshot.jpg");
    const decodedWebp = decodeFeedbackScreenshot(`data:image/webp;base64,${validWebpBuf.toString("base64")}`);
    assert.equal(decodedWebp.filename, "screenshot.webp");

    // Spoofed MIME / non-image payloads MUST fail closed with 400
    for (const badPayload of [
      {
        kind: "bug",
        summary: "Mismatched JPEG header with PNG bytes",
        screenshotDataUrl: `data:image/jpeg;base64,${validPngBuf.toString("base64")}`,
      },
      {
        kind: "bug",
        summary: "Unsupported GIF data URL",
        screenshotDataUrl: `data:image/gif;base64,${Buffer.from("GIF89a1234567890").toString("base64")}`,
      },
      {
        kind: "bug",
        title: "UI dialog spoofed non-image attachment",
        screenshot: {
          filename: "exploit.html",
          mimeType: "text/html",
          dataBase64: Buffer.from("<script>alert(1)</script>").toString("base64"),
        },
      },
    ]) {
      const badRes = await fetch(`${daemon.url}/api/system/feedback-bundle`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${RAW_BEARER}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(badPayload),
      });
      assert.equal(badRes.status, 400);
    }

    // UI dialog JPEG submission -> saves screenshot.jpg
    const jpegUiRes = await fetch(`${daemon.url}/api/system/feedback-bundle`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${RAW_BEARER}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        kind: "bug",
        title: "JPEG screenshot via BetaFeedbackDialog",
        description: "Uploaded camera photo",
        routeTag: "settings/connection",
        includeDiagnostics: false,
        screenshot: {
          filename: "capture.jpeg",
          mimeType: "image/jpeg",
          dataBase64: validJpegBuf.toString("base64"),
        },
      }),
    });
    assert.equal(jpegUiRes.status, 200);
    const jpegUiBundle = (await jpegUiRes.json()) as { bundleDir: string; reportPath: string };
    const savedJpegPath = path.join(jpegUiBundle.bundleDir, "screenshot.jpg");
    assert.equal(fs.existsSync(savedJpegPath), true);
    assert.ok(fs.readFileSync(savedJpegPath).equals(validJpegBuf));
    assert.ok(fs.readFileSync(jpegUiBundle.reportPath, "utf8").includes("`screenshot.jpg`"));

    // UI dialog + canonical WebP submission -> saves screenshot.webp
    const webpUiRes = await fetch(`${daemon.url}/api/system/feedback-bundle`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${RAW_BEARER}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        kind: "suggestion",
        title: "WebP screenshot via BetaFeedbackDialog",
        includeDiagnostics: false,
        screenshot: {
          filename: "cover.webp",
          mimeType: "image/webp",
          dataBase64: validWebpBuf.toString("base64"),
        },
      }),
    });
    assert.equal(webpUiRes.status, 200);
    const webpUiBundle = (await webpUiRes.json()) as { bundleDir: string; reportPath: string };
    const savedWebpPath = path.join(webpUiBundle.bundleDir, "screenshot.webp");
    assert.equal(fs.existsSync(savedWebpPath), true);
    assert.ok(fs.readFileSync(savedWebpPath).equals(validWebpBuf));
    assert.ok(fs.readFileSync(webpUiBundle.reportPath, "utf8").includes("`screenshot.webp`"));
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V20-LOCAL-TOKEN-SHUTDOWN-1: GET/POST /api/system/local-token(/rotate) loopback/remote safety and POST /api/system/shutdown SQLite lock release", async () => {
  const dataDir = makeTempDir("silan-v20-local-tok-");
  let nowMs = 1_767_170_000_000;
  const clock = {
    wallNowMs: () => nowMs,
    bootNowMs: () => nowMs,
    monoNowMs: () => nowMs,
  };

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    clock,
    allowedOrigins: ["https://app.silan.io"],
    watchS2Assets: false,
    disableExternalHarnesses: true,
  });

  let closedByShutdownEndpoint = false;
  try {
    const tokenFile = path.join(dataDir, "secrets", "daemon.token");
    const initialToken = fs.readFileSync(tokenFile, "utf8").trim();
    assert.equal(initialToken, daemon.authToken);
    assert.ok(initialToken.length >= 32);

    // 1. Unauthenticated GET /api/system/local-token -> 401
    const unauthGet = await fetch(`${daemon.url}/api/system/local-token`);
    assert.equal(unauthGet.status, 401);

    // 2. Establish a browser session cookie (simulating WebView / local browser UI)
    const loginRes = await fetch(`${daemon.url}/api/auth/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: initialToken }),
    });
    assert.equal(loginRes.status, 200);
    const cookiePair = extractSessionCookiePair(loginRes.headers.get("set-cookie"));

    // 3. Direct loopback GET /api/system/local-token returns raw token + maskedToken + rotatable: true
    const localGetRes = await fetch(`${daemon.url}/api/system/local-token`, {
      headers: { cookie: cookiePair },
    });
    assert.equal(localGetRes.status, 200);
    const localInfo = (await localGetRes.json()) as {
      ok: boolean;
      configured: boolean;
      token: string | null;
      maskedToken: string | null;
      updatedAtMs: number | null;
      rotatable: boolean;
    };
    assert.equal(localInfo.ok, true);
    assert.equal(localInfo.configured, true);
    assert.equal(localInfo.token, initialToken);
    assert.equal(localInfo.maskedToken, `${initialToken.slice(0, 4)}••••••••${initialToken.slice(-4)}`);
    assert.equal(typeof localInfo.updatedAtMs, "number");
    assert.equal(localInfo.rotatable, true);

    // 4. Non-loopback / tunnelled GET /api/system/local-token returns 200 with redacted token: null & rotatable: false
    const remoteGetHeaderCases: ReadonlyArray<Record<string, string>> = [
      { authorization: `Bearer ${initialToken}`, "x-forwarded-for": "203.0.113.77" },
      { authorization: `Bearer ${initialToken}`, "cf-connecting-ip": "198.51.100.12" },
      { authorization: `Bearer ${initialToken}`, origin: "https://app.silan.io" },
    ];
    for (const remoteHeaders of remoteGetHeaderCases) {
      const remoteGet = await fetch(`${daemon.url}/api/system/local-token`, {
        headers: remoteHeaders,
      });
      assert.equal(remoteGet.status, 200);
      const remoteBody = (await remoteGet.json()) as {
        ok: boolean;
        configured: boolean;
        token: string | null;
        maskedToken: string | null;
        rotatable: boolean;
      };
      assert.equal(remoteBody.ok, true);
      assert.equal(remoteBody.configured, true);
      assert.equal(remoteBody.token, null, "Remote/tunnel callers must never receive raw daemon.token");
      assert.equal(remoteBody.maskedToken, "••••••••••••", "Remote/tunnel callers must not leak token prefix/suffix");
      assert.equal(remoteBody.rotatable, false);
    }

    // 5. Non-loopback / tunnelled POST /api/system/local-token/rotate fails closed with 403
    const remoteRotateHeaderCases: ReadonlyArray<Record<string, string>> = [
      { authorization: `Bearer ${initialToken}`, "x-forwarded-for": "203.0.113.77" },
      { cookie: cookiePair, origin: "https://app.silan.io" },
    ];
    for (const remoteRotateHeaders of remoteRotateHeaderCases) {
      const remoteRotate = await fetch(`${daemon.url}/api/system/local-token/rotate`, {
        method: "POST",
        headers: remoteRotateHeaders,
      });
      assert.equal(remoteRotate.status, 403);
    }
    assert.equal(fs.readFileSync(tokenFile, "utf8").trim(), initialToken);

    // 6. Direct loopback POST /api/system/local-token/rotate rotates token atomically on disk & in memory,
    //    invalidates old Bearer token, and keeps current silan_session cookie alive!
    nowMs += 5_000;
    const rotateRes = await fetch(`${daemon.url}/api/system/local-token/rotate`, {
      method: "POST",
      headers: {
        cookie: cookiePair,
        origin: daemon.url,
      },
    });
    assert.equal(rotateRes.status, 200);
    const rotated = (await rotateRes.json()) as {
      ok: boolean;
      token: string;
      maskedToken: string;
      updatedAtMs: number;
    };
    assert.equal(rotated.ok, true);
    assert.notEqual(rotated.token, initialToken);
    assert.match(rotated.token, /^[0-9a-f]{64}$/);
    assert.equal(rotated.updatedAtMs, nowMs);
    assert.equal(fs.readFileSync(tokenFile, "utf8").trim(), rotated.token);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
    }
    assert.equal(daemon.authToken, rotated.token);

    // Old Bearer token immediately fails with 401; new Bearer token and existing cookie succeed!
    const oldBearerProbe = await fetch(`${daemon.url}/api/system/tray-summary`, {
      headers: { authorization: `Bearer ${initialToken}` },
    });
    assert.equal(oldBearerProbe.status, 401);

    const newBearerProbe = await fetch(`${daemon.url}/api/system/tray-summary`, {
      headers: { authorization: `Bearer ${rotated.token}` },
    });
    assert.equal(newBearerProbe.status, 200);

    const existingCookieProbe = await fetch(`${daemon.url}/api/system/tray-summary`, {
      headers: { cookie: cookiePair },
    });
    assert.equal(existingCookieProbe.status, 200);

    // 7. POST /api/system/shutdown rejects unauthenticated (401), cookie-only (403), and forwarded non-loopback (403)
    const unauthShutdown = await fetch(`${daemon.url}/api/system/shutdown`, { method: "POST" });
    assert.equal(unauthShutdown.status, 401);

    const cookieShutdown = await fetch(`${daemon.url}/api/system/shutdown`, {
      method: "POST",
      headers: {
        cookie: cookiePair,
        origin: daemon.url,
      },
    });
    assert.equal(cookieShutdown.status, 403);

    const proxiedShutdown = await fetch(`${daemon.url}/api/system/shutdown`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${rotated.token}`,
        "x-forwarded-for": "203.0.113.88",
      },
    });
    assert.equal(proxiedShutdown.status, 403);

    // 8. Direct loopback POST /api/system/shutdown with Authorization: Bearer <rotated.token> cleanly shuts down
    //    the daemon and releases <dataDir>/daemon.lock.sqlite!
    const shutdownRes = await fetch(`${daemon.url}/api/system/shutdown`, {
      method: "POST",
      headers: { authorization: `Bearer ${rotated.token}` },
    });
    assert.equal(shutdownRes.status, 200);
    const shutdownBody = (await shutdownRes.json()) as { ok: boolean; shuttingDown: boolean };
    assert.equal(shutdownBody.ok, true);
    assert.equal(shutdownBody.shuttingDown, true);

    const lockPath = path.join(dataDir, "daemon.lock.sqlite");
    const deadline = Date.now() + 4_000;
    let lockReleased = false;
    while (Date.now() < deadline) {
      let portDown = false;
      try {
        await fetch(`${daemon.url}/health`);
      } catch {
        portDown = true;
      }
      if (portDown) {
        const probeDb = new DatabaseSync(lockPath);
        try {
          probeDb.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE; ROLLBACK;");
          lockReleased = true;
        } catch {
          // still releasing
        } finally {
          probeDb.close();
        }
        if (lockReleased) break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(lockReleased, true, "POST /api/system/shutdown must release HTTP listener and daemon.lock.sqlite");
    closedByShutdownEndpoint = true;
  } finally {
    if (!closedByShutdownEndpoint) {
      await daemon.close();
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V20-COVER-GALLERY-1: GET /api/system/cover-gallery serves 0-raster online catalog with SILAN_COVER_GALLERY_BASE_URL override", async () => {
  const dataDir = makeTempDir("silan-v20-covers-");
  const TOKEN = "silan_v20_cover_gallery_token_0123456789";
  const prevEnv = process.env.SILAN_COVER_GALLERY_BASE_URL;
  delete process.env.SILAN_COVER_GALLERY_BASE_URL;

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authToken: TOKEN,
    watchS2Assets: false,
    disableExternalHarnesses: true,
  });

  try {
    const unauth = await fetch(`${daemon.url}/api/system/cover-gallery`);
    assert.equal(unauth.status, 401);

    const defaultRes = await fetch(`${daemon.url}/api/system/cover-gallery`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(defaultRes.status, 200);
    const defaultBody = (await defaultRes.json()) as {
      covers: Array<{
        id: string;
        title: string;
        subtitle?: string;
        imageUrl: string;
        previewGradient: string;
      }>;
    };
    assert.ok(defaultBody.covers.length >= 8);
    for (const cover of defaultBody.covers) {
      assert.ok(cover.id.length > 0);
      assert.ok(cover.title.length > 0);
      assert.equal(cover.imageUrl, `https://silan.io/covers/${cover.id}.webp`);
      assert.ok(!cover.imageUrl.startsWith("data:"), "Cover gallery must carry 0 inline raster bytes");
      assert.match(cover.previewGradient, /^linear-gradient\(/);
    }

    process.env.SILAN_COVER_GALLERY_BASE_URL = "https://gallery.silan.example/v2/art/";
    const customRes = await fetch(`${daemon.url}/api/system/cover-gallery`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(customRes.status, 200);
    const customBody = (await customRes.json()) as {
      covers: Array<{ id: string; imageUrl: string }>;
    };
    assert.equal(
      customBody.covers[0]!.imageUrl,
      `https://gallery.silan.example/v2/art/${customBody.covers[0]!.id}.webp`,
    );
  } finally {
    if (prevEnv === undefined) {
      delete process.env.SILAN_COVER_GALLERY_BASE_URL;
    } else {
      process.env.SILAN_COVER_GALLERY_BASE_URL = prevEnv;
    }
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
