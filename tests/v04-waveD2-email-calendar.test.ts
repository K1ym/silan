import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { runCli } from "../apps/cli/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { ConnectorAccountIdSchema } from "../packages/contracts/src/index.ts";
import { parseAndExpandIcsOffline } from "../packages/ports/src/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function apiJson(
  baseUrl: string,
  token: string,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, data: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

/** Real local TCP IMAP stub server supporting UIDVALIDITY, CONDSTORE CHANGEDSINCE, and RFC 822 FETCH. */
async function createImapStubServer() {
  let uidValidity = 1001;
  let highestModseq = 50;
  let messages: Array<{ uid: number; modseq: number; flags: string[]; raw: Buffer; oversize?: number }> = [
    {
      uid: 1,
      modseq: 50,
      flags: ["\\Seen"],
      raw: Buffer.from(
        "From: vendor@example.org\r\nTo: owner@example.org\r\nSubject: Invoice April\r\nMessage-ID: <m1@example.org>\r\nDate: Fri, 18 Dec 2026 10:00:00 +0000\r\n\r\nTotal due: 420 USD.\r\n",
        "utf8",
      ),
    },
  ];
  let condstoreQueries = 0;

  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.write("* OK [CAPABILITY IMAP4rev1 UIDPLUS ENABLE CONDSTORE AUTH=PLAIN AUTH=XOAUTH2] SilanTestIMAP ready\r\n");
    let buf = "";
    socket.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      while (buf.includes("\r\n")) {
        const idx = buf.indexOf("\r\n");
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (!line.trim()) continue;
        const firstSp = line.indexOf(" ");
        if (firstSp < 0) continue;
        const tag = line.slice(0, firstSp);
        const rest = line.slice(firstSp + 1);
        const upper = rest.toUpperCase();

        if (upper.startsWith("CAPABILITY")) {
          socket.write("* CAPABILITY IMAP4rev1 UIDPLUS ENABLE CONDSTORE AUTH=PLAIN AUTH=XOAUTH2\r\n");
          socket.write(`${tag} OK CAPABILITY completed\r\n`);
        } else if (upper.startsWith("LOGIN ") || upper.startsWith("AUTHENTICATE ")) {
          socket.write(`${tag} OK [CAPABILITY IMAP4rev1 UIDPLUS ENABLE CONDSTORE] LOGIN completed\r\n`);
        } else if (upper.startsWith("ENABLE ")) {
          socket.write("* ENABLED CONDSTORE\r\n");
          socket.write(`${tag} OK ENABLE completed\r\n`);
        } else if (upper.startsWith("ID ")) {
          socket.write("* ID NIL\r\n");
          socket.write(`${tag} OK ID completed\r\n`);
        } else if (upper.startsWith("SELECT ") || upper.startsWith("EXAMINE ")) {
          const nextUid = messages.length > 0 ? messages[messages.length - 1].uid + 1 : 1;
          socket.write(`* ${messages.length} EXISTS\r\n`);
          socket.write(`* OK [UIDVALIDITY ${uidValidity}] UIDs valid\r\n`);
          socket.write(`* OK [UIDNEXT ${nextUid}] Predicted next UID\r\n`);
          socket.write(`* OK [HIGHESTMODSEQ ${highestModseq}] Highest\r\n`);
          socket.write(`${tag} OK [READ-WRITE] SELECT completed\r\n`);
        } else if (upper.startsWith("UID FETCH ")) {
          const csMatch = /CHANGEDSINCE\s+(\d+)/i.exec(rest);
          const rangeMatch = /^UID FETCH\s+(\d+):(\*|\d+)/i.exec(rest);
          const startUid = rangeMatch ? Number(rangeMatch[1]) : 1;
          const endUid = rangeMatch && rangeMatch[2] !== "*" ? Number(rangeMatch[2]) : Number.MAX_SAFE_INTEGER;
          const wantBody = /BODY/i.test(rest);
          if (csMatch) {
            condstoreQueries += 1;
            const since = Number(csMatch[1]);
            for (let i = 0; i < messages.length; i++) {
              const m = messages[i];
              if (m.uid >= startUid && m.uid <= endUid && m.modseq > since) {
                socket.write(`* ${i + 1} FETCH (UID ${m.uid} MODSEQ (${m.modseq}) FLAGS (${m.flags.join(" ")}))\r\n`);
              }
            }
          } else {
            for (let i = 0; i < messages.length; i++) {
              const m = messages[i];
              if (m.uid < startUid || m.uid > endUid) continue;
              const size = m.oversize ?? m.raw.byteLength;
              if (wantBody) {
                socket.write(
                  `* ${i + 1} FETCH (UID ${m.uid} RFC822.SIZE ${size} MODSEQ (${m.modseq}) FLAGS (${m.flags.join(" ")}) BODY[] {${m.raw.byteLength}}\r\n`,
                );
                socket.write(m.raw);
                socket.write(")\r\n");
              } else {
                socket.write(`* ${i + 1} FETCH (UID ${m.uid} RFC822.SIZE ${size} MODSEQ (${m.modseq}) FLAGS (${m.flags.join(" ")}))\r\n`);
              }
            }
          }
          socket.write(`${tag} OK UID FETCH completed\r\n`);
        } else if (upper.startsWith("LOGOUT")) {
          socket.write("* BYE SilanTestIMAP closing\r\n");
          socket.write(`${tag} OK LOGOUT completed\r\n`);
          socket.end();
        } else {
          socket.write(`${tag} OK ignored\r\n`);
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  return {
    port,
    getCondstoreQueries: () => condstoreQueries,
    addMessage(m: { uid: number; modseq: number; flags?: string[]; raw: Buffer; oversize?: number }) {
      messages.push({ uid: m.uid, modseq: m.modseq, flags: m.flags ?? [], raw: m.raw, oversize: m.oversize });
      if (m.modseq > highestModseq) highestModseq = m.modseq;
    },
    bumpFlagModseq(uid: number, newModseq: number, flags: string[]) {
      const target = messages.find((m) => m.uid === uid);
      if (target) {
        target.modseq = newModseq;
        target.flags = flags;
        if (newModseq > highestModseq) highestModseq = newModseq;
      }
    },
    resetUidValidity(newVal: number, newMsgs: Array<{ uid: number; modseq: number; raw: Buffer }>) {
      uidValidity = newVal;
      messages = newMsgs.map((m) => ({ ...m, flags: [] }));
      highestModseq = newMsgs.reduce((acc, m) => Math.max(acc, m.modseq), 1);
    },
    close: () => new Promise<void>((resolve) => { for (const s of sockets) s.destroy(); server.close(() => resolve()); }),
  };
}

/** Real local TCP SMTP stub server capturing raw RFC 822 messages. */
async function createSmtpStubServer() {
  const received: Array<{ from: string; to: string[]; data: string }> = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.write("220 silan-test-smtp ESMTP\r\n");
    let buf = "";
    let inData = false;
    let dataBuf = "";
    let curFrom = "";
    let curTo: string[] = [];
    let expectingAuthLine = 0;

    socket.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      while (buf.includes("\r\n")) {
        const idx = buf.indexOf("\r\n");
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            received.push({ from: curFrom, to: [...curTo], data: dataBuf });
            dataBuf = "";
            curFrom = "";
            curTo = [];
            socket.write("250 2.0.0 OK queued as <smtp-test-id@silan.local>\r\n");
          } else {
            dataBuf += `${line}\r\n`;
          }
          continue;
        }
        if (expectingAuthLine > 0) {
          expectingAuthLine -= 1;
          socket.write(expectingAuthLine > 0 ? "334 UGFzc3dvcmQ6\r\n" : "235 2.7.0 Authentication successful\r\n");
          continue;
        }
        const upper = line.toUpperCase();
        if (upper.startsWith("EHLO") || upper.startsWith("HELO")) {
          socket.write("250-silan-test-smtp\r\n250 AUTH PLAIN LOGIN XOAUTH2\r\n");
        } else if (upper.startsWith("AUTH PLAIN ") || upper.startsWith("AUTH XOAUTH2 ")) {
          socket.write("235 2.7.0 Authentication successful\r\n");
        } else if (upper.startsWith("AUTH LOGIN")) {
          expectingAuthLine = 2;
          socket.write("334 VXNlcm5hbWU6\r\n");
        } else if (upper.startsWith("MAIL FROM:")) {
          curFrom = line.slice(10).trim();
          socket.write("250 2.1.0 OK\r\n");
        } else if (upper.startsWith("RCPT TO:")) {
          curTo.push(line.slice(8).trim());
          socket.write("250 2.1.5 OK\r\n");
        } else if (upper === "DATA") {
          inData = true;
          socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
        } else if (upper === "QUIT") {
          socket.write("221 2.0.0 Bye\r\n");
          socket.end();
        } else if (upper === "RSET" || upper === "NOOP") {
          socket.write("250 OK\r\n");
        } else {
          socket.write("250 OK\r\n");
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  return {
    port,
    received,
    close: () => new Promise<void>((resolve) => { for (const s of sockets) s.destroy(); server.close(() => resolve()); }),
  };
}

/** Real local HTTP CalDAV + OAuth 2.1 PKCE (`S256`) stub server. */
async function createCalDavAndOAuthStubServer() {
  let port = 0;
  let syncToken = "tok-v1";
  let ctag = "ctag-v1";
  let rejectSyncTokenOnce = false;
  let force412OnPut = false;
  const items = new Map<string, { etag: string; ics: string }>();
  const oauthCodes = new Map<string, { challenge: string }>();
  const writeLog: Array<{ method: string; url: string; ifMatch: string | undefined; body: string }> = [];

  items.set(
    "/cal/ev1.ics",
    {
      etag: '"etag-1"',
      ics: [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "BEGIN:VEVENT",
        "UID:ev-daily-1",
        "DTSTART:20261220T090000Z",
        "DTEND:20261220T100000Z",
        "SUMMARY:Morning Standup",
        "RRULE:FREQ=DAILY;COUNT=1000",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    },
  );

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const ch of req) chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
    const body = Buffer.concat(chunks).toString("utf8");
    const u = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);

    // OAuth 2.1 Discovery & Token endpoints
    if (u.pathname === "/.well-known/oauth-authorization-server") {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          issuer: `http://127.0.0.1:${port}`,
          authorization_endpoint: `http://127.0.0.1:${port}/authorize`,
          token_endpoint: `http://127.0.0.1:${port}/token`,
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
        }),
      );
      return;
    }
    if (u.pathname === "/token" && req.method === "POST") {
      const form = new URLSearchParams(body);
      const code = form.get("code") ?? "";
      const verifier = form.get("code_verifier") ?? "";
      const entry = oauthCodes.get(code);
      if (!entry) {
        res.statusCode = 400;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: "invalid_grant" }));
        return;
      }
      const computedChallenge = crypto.createHash("sha256").update(verifier, "utf8").digest("base64url");
      if (computedChallenge !== entry.challenge) {
        res.statusCode = 400;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: "invalid_grant", error_description: "PKCE mismatch" }));
        return;
      }
      oauthCodes.delete(code);
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          access_token: "oauth_access_token_secret_987654321",
          refresh_token: "oauth_refresh_token_secret_123456789",
          token_type: "Bearer",
          expires_in: 3600,
          scope: "mail.read cal.write",
        }),
      );
      return;
    }

    // CalDAV PROPFIND / REPORT / HEAD / PUT / DELETE
    if (req.method === "PROPFIND" && u.pathname.startsWith("/cal")) {
      res.statusCode = 207;
      res.setHeader("content-type", "application/xml; charset=utf-8");
      res.end(
        `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/"><d:response><d:href>/cal/</d:href><d:propstat><d:prop><d:sync-token>${syncToken}</d:sync-token><cs:getctag>${ctag}</cs:getctag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`,
      );
      return;
    }
    if (req.method === "REPORT" && u.pathname.startsWith("/cal")) {
      if (body.includes("sync-collection") && rejectSyncTokenOnce) {
        rejectSyncTokenOnce = false;
        res.statusCode = 403;
        res.setHeader("content-type", "application/xml");
        res.end(`<d:error xmlns:d="DAV:"><d:valid-sync-token/></d:error>`);
        return;
      }
      const responses = [...items.entries()]
        .map(
          ([href, item]) =>
            `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:getetag>${item.etag}</d:getetag><c:calendar-data>${item.ics}</c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
        )
        .join("");
      res.statusCode = 207;
      res.setHeader("content-type", "application/xml; charset=utf-8");
      res.end(
        `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${responses}<d:sync-token>${syncToken}</d:sync-token></d:multistatus>`,
      );
      return;
    }
    if ((req.method === "HEAD" || req.method === "GET") && items.has(u.pathname)) {
      const it = items.get(u.pathname)!;
      res.statusCode = 200;
      res.setHeader("etag", it.etag);
      res.setHeader("content-type", "text/calendar; charset=utf-8");
      res.end(req.method === "HEAD" ? "" : it.ics);
      return;
    }
    if (req.method === "PUT" && u.pathname.startsWith("/cal/")) {
      const ifMatch = typeof req.headers["if-match"] === "string" ? req.headers["if-match"] : undefined;
      writeLog.push({ method: "PUT", url: u.pathname, ifMatch, body });
      if (force412OnPut) {
        force412OnPut = false;
        res.statusCode = 412;
        res.end("Precondition Failed");
        return;
      }
      const existing = items.get(u.pathname);
      if (ifMatch && existing && existing.etag !== ifMatch) {
        res.statusCode = 412;
        res.end("Precondition Failed");
        return;
      }
      const nextEtag = `"etag-${Date.now()}"`;
      items.set(u.pathname, { etag: nextEtag, ics: body });
      res.statusCode = existing ? 204 : 201;
      res.setHeader("etag", nextEtag);
      res.end();
      return;
    }
    if (req.method === "DELETE" && u.pathname.startsWith("/cal/")) {
      const ifMatch = typeof req.headers["if-match"] === "string" ? req.headers["if-match"] : undefined;
      writeLog.push({ method: "DELETE", url: u.pathname, ifMatch, body });
      const existing = items.get(u.pathname);
      if (ifMatch && existing && existing.etag !== ifMatch) {
        res.statusCode = 412;
        res.end("Precondition Failed");
        return;
      }
      items.delete(u.pathname);
      res.statusCode = 204;
      res.end();
      return;
    }
    res.statusCode = 404;
    res.end("Not Found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as net.AddressInfo).port;
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    calendarUrl: `http://127.0.0.1:${port}/cal/`,
    registerAuthCode: (code: string, challenge: string) => oauthCodes.set(code, { challenge }),
    setSyncToken: (t: string) => { syncToken = t; },
    setCtag: (c: string) => { ctag = c; },
    setRejectSyncTokenOnce: (v: boolean) => { rejectSyncTokenOnce = v; },
    setForce412OnPut: (v: boolean) => { force412OnPut = v; },
    setItemEtag: (href: string, etag: string) => {
      const cur = items.get(href);
      if (cur) cur.etag = etag;
    },
    items,
    writeLog,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}

test("Wave D2 Part 1: Email/Calendar OAuth PKCE, IMAP/CalDAV sync, rrule caps, Ring-0 2PC, ETag drift/412, SSRF, scrub, Forget & CLI", async () => {
  // 1. Contract boundary check: ConnectorAccountIdSchema <= 80 chars
  assert.equal(ConnectorAccountIdSchema.safeParse("a".repeat(80)).success, true);
  assert.equal(ConnectorAccountIdSchema.safeParse("a".repeat(81)).success, false);
  assert.equal(ConnectorAccountIdSchema.safeParse("../evil").success, false);

  // 2. Offline node-ical + rrule FREQ=SECONDLY rejection & <= 500 occurrence cap
  assert.throws(
    () =>
      parseAndExpandIcsOffline(
        "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:bad\r\nDTSTART:20261220T000000Z\r\nDTEND:20261220T000100Z\r\nSUMMARY:Dos\r\nRRULE:FREQ=SECONDLY;COUNT=99999\r\nEND:VEVENT\r\nEND:VCALENDAR",
        { remoteUrl: "http://example.test/bad.ics", remoteEtag: null },
      ),
    /FREQ=SECONDLY/,
  );
  const hourly = parseAndExpandIcsOffline(
    "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:hourly\r\nDTSTART:20261201T000000Z\r\nDTEND:20261201T003000Z\r\nSUMMARY:Hourly\r\nRRULE:FREQ=HOURLY;COUNT=9999\r\nEND:VEVENT\r\nEND:VCALENDAR",
    { remoteUrl: "http://example.test/hourly.ics", remoteEtag: '"e1"', nowMs: Date.parse("2026-12-20T00:00:00Z") },
  );
  assert.equal(hourly.length, 500, "Per-event rrule expansion must be strictly capped at 500 occurrences");

  const dataDir = makeTempDir("silan-d2-mailcal-");
  const imap = await createImapStubServer();
  const smtp = await createSmtpStubServer();
  const caldav = await createCalDavAndOAuthStubServer();
  const adminToken = "silan-d2-admin-token-0123456789abcdef";
  const scopedToken = "silan-d2-scoped-token-0123456789abcdef";
  let dnsOverride: Record<string, string> = {};

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: (req) => {
      const hdr = req.authorization ?? "";
      if (hdr === `Bearer ${adminToken}`) return { ok: true, principal: "owner", isHuman: true };
      if (hdr === `Bearer ${scopedToken}`) return { ok: true, principal: "scoped-user", isHuman: true, spaceId: "sp_work" };
      return { ok: false };
    },
    netDnsLookup: async (hostname) => {
      if (dnsOverride[hostname]) return [{ address: dnsOverride[hostname], family: 4 }];
      if (hostname === "127.0.0.1" || hostname === "localhost") return [{ address: "127.0.0.1", family: 4 }];
      return [{ address: "93.184.216.34", family: 4 }];
    },
  });

  try {
    // Create Space sp_work
    const spRes = await apiJson(daemon.url, adminToken, "POST", "/api/spaces", { id: "sp_work", name: "Work Space" });
    assert.equal(spRes.status, 201);
    const space = spRes.data.space as { id: string; compartmentId: string };

    // 3. Management gate: space-scoped principal CANNOT create connector accounts
    const deniedAcc = await apiJson(daemon.url, scopedToken, "POST", "/api/connectors/accounts", {
      id: "mail_denied",
      spaceId: space.id,
      kind: "email_imap_smtp",
      label: "Blocked",
      accountAddress: "a@example.org",
      authMode: "app_password",
      config: { imapHost: "127.0.0.1", imapPort: imap.port, imapSecure: false },
    });
    assert.equal(deniedAcc.status, 403);

    // 4. Create Email account (OAuth PKCE) + run oauth4webapi PKCE S256 flow
    const mailAccRes = await apiJson(daemon.url, adminToken, "POST", "/api/connectors/accounts", {
      id: "mail_primary",
      spaceId: space.id,
      kind: "email_imap_smtp",
      label: "Primary Mail",
      accountAddress: "owner@example.org",
      authMode: "oauth_pkce",
      config: {
        imapHost: "127.0.0.1",
        imapPort: imap.port,
        imapSecure: false,
        smtpHost: "127.0.0.1",
        smtpPort: smtp.port,
        smtpSecure: false,
        mailbox: "INBOX",
        oauth: {
          issuerUrl: caldav.origin,
          clientId: "silan-mail-client",
          scopes: ["mail.read", "mail.send"],
        },
        localAllowlist: [
          caldav.origin,
          `http://127.0.0.1:${imap.port}`,
          `http://127.0.0.1:${smtp.port}`,
        ],
      },
    });
    assert.equal(mailAccRes.status, 201);

    // Space-scoped human CANNOT start OAuth
    const deniedOauth = await apiJson(daemon.url, scopedToken, "POST", "/api/connectors/accounts/mail_primary/oauth/start", {});
    assert.equal(deniedOauth.status, 403);

    const oauthStart = await apiJson(daemon.url, adminToken, "POST", "/api/connectors/accounts/mail_primary/oauth/start", {});
    assert.equal(oauthStart.status, 200);
    assert.equal(oauthStart.data.codeChallengeMethod, "S256");
    const authUrl = new URL(String(oauthStart.data.authorizationUrl));
    const challenge = authUrl.searchParams.get("code_challenge")!;
    const state = String(oauthStart.data.state);
    caldav.registerAuthCode("code-pkce-ok", challenge);

    const oauthCb = await apiJson(daemon.url, adminToken, "POST", "/api/connectors/accounts/mail_primary/oauth/callback", {
      code: "code-pkce-ok",
      state,
    });
    assert.equal(oauthCb.status, 200);
    assert.equal(oauthCb.data.connected, true);
    assert.equal(oauthCb.data.hasRefreshToken, true);

    // Verify 0 OAuth tokens in daemon.sqlite & stored atomically in Space Vault
    const daemonRawBytes = fs.readFileSync(path.join(dataDir, "daemon.sqlite"));
    assert.equal(daemonRawBytes.includes(Buffer.from("oauth_access_token_secret_987654321")), false);
    assert.equal(daemonRawBytes.includes(Buffer.from("oauth_refresh_token_secret_123456789")), false);
    const vaultKeys = daemon.vault.listMetadata({ spaceId: space.id, includeGlobal: false }).map((m) => m.name);
    assert.ok(vaultKeys.includes("conn_oauth_access.mail_primary"));
    assert.ok(vaultKeys.includes("conn_oauth_refresh.mail_primary"));

    // 5. IMAP incremental sync (initial -> CONDSTORE flag delta -> oversize skip -> UIDVALIDITY reset)
    const sync1 = await apiJson(daemon.url, scopedToken, "POST", `/api/spaces/${space.id}/connectors/mail_primary/sync`, {});
    assert.equal(sync1.status, 200);
    assert.equal((sync1.data.items as unknown[]).length, 1);

    imap.bumpFlagModseq(1, 60, ["\\Seen", "\\Flagged"]);
    imap.addMessage({
      uid: 2,
      modseq: 61,
      raw: Buffer.from("From: boss@example.org\r\nSubject: Second Msg\r\n\r\nHello world\r\n"),
    });
    imap.addMessage({
      uid: 3,
      modseq: 62,
      raw: Buffer.from("From: big@example.org\r\nSubject: Huge\r\n\r\nBody\r\n"),
      oversize: 6 * 1024 * 1024,
    });
    const sync2 = await apiJson(daemon.url, scopedToken, "POST", `/api/spaces/${space.id}/connectors/mail_primary/sync`, {});
    assert.equal(sync2.status, 200);
    assert.ok(imap.getCondstoreQueries() >= 1, "Expected CONDSTORE CHANGEDSINCE query");
    assert.deepEqual(sync2.data.changedFlagUids, [1]);
    assert.deepEqual(sync2.data.skippedOversizeUids, [3]);
    assert.equal((sync2.data.items as unknown[]).length, 1);

    // UIDVALIDITY mismatch triggers clean resync
    imap.resetUidValidity(2002, [
      { uid: 1, modseq: 5, raw: Buffer.from("From: reset@example.org\r\nSubject: Fresh Mailbox\r\n\r\nFresh body ACCIDENT_SECRET_XYZ987654\r\n") },
    ]);
    const sync3 = await apiJson(daemon.url, scopedToken, "POST", `/api/spaces/${space.id}/connectors/mail_primary/sync`, {});
    assert.equal(sync3.status, 200);
    assert.equal(sync3.data.uidValidityReset, true);

    // 6. Outbound Email: OutboundLeakFirewall blocks secret (422), clean email halts at Ring-0 Prepared (0 plaintext in kernel.sqlite!), authorizes & dispatches
    const leakBlock = await apiJson(daemon.url, scopedToken, "POST", `/api/spaces/${space.id}/connectors/mail_primary/stage`, {
      draftKind: "email_send",
      email: {
        to: ["ext@example.org"],
        subject: "Oops key",
        text: "Here is my Anthropic key: sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      },
    });
    assert.equal(leakBlock.status, 422);
    assert.equal(leakBlock.data.error, "SecretLeakBlocked");

    const uniqueSubject = "Confidential-Quarterly-Proposal-778899";
    const stageEmail = await apiJson(daemon.url, scopedToken, "POST", `/api/spaces/${space.id}/connectors/mail_primary/stage`, {
      draftKind: "email_send",
      email: { to: ["partner@example.org"], subject: uniqueSubject, text: "Clean proposal body without secrets." },
    });
    assert.equal(stageEmail.status, 202);
    assert.equal(stageEmail.data.state, "Prepared");
    const emailEffectId = String(stageEmail.data.effectId);
    const emailDraftId = String((stageEmail.data.draft as { id: string }).id);

    // Assert ZERO plaintext email addresses, subjects, or bodies in kernel.sqlite!
    const kernelBytes = fs.readFileSync(path.join(dataDir, "kernel.sqlite"));
    assert.equal(kernelBytes.includes(Buffer.from(uniqueSubject)), false, "kernel.sqlite must contain 0 email subject plaintext");
    assert.equal(kernelBytes.includes(Buffer.from("partner@example.org")), false, "kernel.sqlite must contain 0 email recipient plaintext");

    // Dispatch BEFORE human authorize must fail with 409
    const preAuthDispatch = await apiJson(daemon.url, scopedToken, "POST", `/api/spaces/${space.id}/connectors/mail_primary/dispatch`, {
      draftId: emailDraftId,
      effectId: emailEffectId,
    });
    assert.equal(preAuthDispatch.status, 409);

    // Human authorizes Ring-0 effect, then dispatch succeeds
    const authEff = await apiJson(daemon.url, adminToken, "POST", `/api/effects/${emailEffectId}/authorize`, {});
    assert.equal(authEff.status, 200);
    const dispatchEmail = await apiJson(daemon.url, scopedToken, "POST", `/api/spaces/${space.id}/connectors/mail_primary/dispatch`, {
      draftId: emailDraftId,
      effectId: emailEffectId,
    });
    assert.equal(dispatchEmail.status, 200);
    assert.equal(dispatchEmail.data.dispatched, true);
    assert.equal(smtp.received.length, 1);
    assert.ok(smtp.received[0].data.includes(uniqueSubject));

    // 7. CalDAV account + sync-token + 403 valid-sync-token reset + pre-flight ETag drift (cancelEffect) + in-flight 412 (OutcomeUnknown) + authorized write
    const calAccRes = await apiJson(daemon.url, adminToken, "POST", "/api/connectors/accounts", {
      id: "cal_primary",
      spaceId: space.id,
      kind: "calendar_caldav",
      label: "Primary Cal",
      accountAddress: "caluser@example.org",
      authMode: "app_password",
      appPassword: "cal-app-pass-secret-value",
      config: {
        caldavServerUrl: caldav.origin,
        calendarUrl: caldav.calendarUrl,
        localAllowlist: [caldav.origin],
      },
    });
    assert.equal(calAccRes.status, 201);

    const calSync1 = await apiJson(daemon.url, scopedToken, "POST", `/api/spaces/${space.id}/connectors/cal_primary/sync`, {});
    assert.equal(calSync1.status, 200);
    assert.ok(Number(calSync1.data.expandedInstanceCount) > 10 && Number(calSync1.data.expandedInstanceCount) <= 500);

    // Trigger 403 valid-sync-token clean resync
    caldav.setRejectSyncTokenOnce(true);
    caldav.setSyncToken("tok-v2");
    const calSync2 = await apiJson(daemon.url, scopedToken, "POST", `/api/spaces/${space.id}/connectors/cal_primary/sync`, {});
    assert.equal(calSync2.status, 200);
    assert.equal(calSync2.data.syncTokenReset, true);

    // Stage calendar_update with targetEtag "etag-1", then mutate remote ETag BEFORE dispatch -> pre-flight drift calls kernel.cancelEffect -> Reconciled + 409!
    const stageCalDrift = await apiJson(daemon.url, scopedToken, "POST", `/api/spaces/${space.id}/connectors/cal_primary/stage`, {
      draftKind: "calendar_update",
      calendar: {
        calendarUrl: caldav.calendarUrl,
        objectUrl: `${caldav.origin}/cal/ev1.ics`,
        summary: "Updated Standup",
        startIso: "2026-12-20T09:00:00Z",
        endIso: "2026-12-20T10:00:00Z",
        targetEtag: '"etag-1"',
      },
    });
    assert.equal(stageCalDrift.status, 202);
    const driftEffId = String(stageCalDrift.data.effectId);
    const driftDraftId = String((stageCalDrift.data.draft as { id: string }).id);
    await apiJson(daemon.url, adminToken, "POST", `/api/effects/${driftEffId}/authorize`, {});
    caldav.setItemEtag("/cal/ev1.ics", '"etag-drifted"');

    const driftDispatch = await apiJson(daemon.url, scopedToken, "POST", `/api/spaces/${space.id}/connectors/cal_primary/dispatch`, {
      draftId: driftDraftId,
      effectId: driftEffId,
    });
    assert.equal(driftDispatch.status, 409);
    assert.equal(driftDispatch.data.error, "PreDispatchStateDrifted");
    assert.equal(driftDispatch.data.phase, "pre_flight");
    assert.equal(daemon.kernel.getEffect(driftEffId)?.state, "Reconciled");
    assert.equal(daemon.store.connectors.getDraft(driftDraftId)?.status, "cancelled");

    // Narrow-race HTTP 412 inside dispatchExternalEffect -> Ring-0 OutcomeUnknown + draft failed + 409!
    const stageCal412 = await apiJson(daemon.url, scopedToken, "POST", `/api/spaces/${space.id}/connectors/cal_primary/stage`, {
      draftKind: "calendar_update",
      calendar: {
        calendarUrl: caldav.calendarUrl,
        objectUrl: `${caldav.origin}/cal/ev1.ics`,
        summary: "Race Update",
        startIso: "2026-12-20T11:00:00Z",
        endIso: "2026-12-20T12:00:00Z",
        targetEtag: '"etag-drifted"',
      },
    });
    const raceEffId = String(stageCal412.data.effectId);
    const raceDraftId = String((stageCal412.data.draft as { id: string }).id);
    await apiJson(daemon.url, adminToken, "POST", `/api/effects/${raceEffId}/authorize`, {});
    caldav.setForce412OnPut(true);
    const raceDispatch = await apiJson(daemon.url, scopedToken, "POST", `/api/spaces/${space.id}/connectors/cal_primary/dispatch`, {
      draftId: raceDraftId,
      effectId: raceEffId,
    });
    assert.equal(raceDispatch.status, 409);
    assert.equal(raceDispatch.data.error, "PreDispatchStateDrifted");
    assert.equal(raceDispatch.data.phase, "in_flight_412");
    assert.equal(daemon.kernel.getEffect(raceEffId)?.state, "OutcomeUnknown");
    assert.equal(daemon.store.connectors.getDraft(raceDraftId)?.status, "failed");

    // Authorized clean calendar_update succeeds with If-Match
    const stageCalOk = await apiJson(daemon.url, scopedToken, "POST", `/api/spaces/${space.id}/connectors/cal_primary/stage`, {
      draftKind: "calendar_update",
      calendar: {
        calendarUrl: caldav.calendarUrl,
        objectUrl: `${caldav.origin}/cal/ev1.ics`,
        summary: "Final Standup",
        startIso: "2026-12-20T13:00:00Z",
        endIso: "2026-12-20T14:00:00Z",
        targetEtag: '"etag-drifted"',
      },
    });
    const okEffId = String(stageCalOk.data.effectId);
    const okDraftId = String((stageCalOk.data.draft as { id: string }).id);
    await apiJson(daemon.url, adminToken, "POST", `/api/effects/${okEffId}/authorize`, {});
    const okDispatch = await apiJson(daemon.url, scopedToken, "POST", `/api/spaces/${space.id}/connectors/cal_primary/dispatch`, {
      draftId: okDraftId,
      effectId: okEffId,
    });
    assert.equal(okDispatch.status, 200);
    assert.equal(caldav.writeLog.some((w) => w.method === "PUT" && w.ifMatch === '"etag-drifted"'), true);

    // 8. SSRF Probes (127.0.0.1 non-allowlisted, 169.254.169.254 IMDS, daemon self-port even with allowPrivateLan=true, file://, DNS rebinding)
    const ssrfCases = [
      { id: "ssrf_loop", kind: "calendar_caldav", url: "http://127.0.0.1:9999/cal/", allowPrivateLan: false },
      { id: "ssrf_imds", kind: "calendar_caldav", url: "http://169.254.169.254/latest/meta-data/", allowPrivateLan: true },
      { id: "ssrf_daemon", kind: "calendar_caldav", url: `http://127.0.0.1:${daemon.port}/health`, allowPrivateLan: true },
      { id: "ssrf_file", kind: "calendar_caldav", url: "file:///etc/passwd", allowPrivateLan: true },
    ] as const;
    for (const sc of ssrfCases) {
      const acc = await apiJson(daemon.url, adminToken, "POST", "/api/connectors/accounts", {
        id: sc.id,
        spaceId: space.id,
        kind: sc.kind,
        label: sc.id,
        accountAddress: "u@example.org",
        authMode: "app_password",
        allowPrivateLan: sc.allowPrivateLan,
        appPassword: "pw",
        config: { calendarUrl: sc.url },
      });
      assert.equal(acc.status, 201);
      const syncErr = await apiJson(daemon.url, adminToken, "POST", `/api/spaces/${space.id}/connectors/${sc.id}/sync`, {});
      assert.equal(syncErr.status, 403, `Expected 403 SsrfBlocked for ${sc.id}, got ${syncErr.status}`);
      assert.equal(syncErr.data.error, "SsrfBlocked");
    }

    // Raw TCP IMAP DNS rebinding to daemon self-port even with allowPrivateLan=true -> 403 SsrfBlocked
    dnsOverride = { "rebind.example": "127.0.0.1" };
    await apiJson(daemon.url, adminToken, "POST", "/api/connectors/accounts", {
      id: "ssrf_imap_daemon",
      spaceId: space.id,
      kind: "email_imap_smtp",
      label: "Rebind IMAP",
      accountAddress: "u@example.org",
      authMode: "app_password",
      allowPrivateLan: true,
      appPassword: "pw",
      config: { imapHost: "rebind.example", imapPort: daemon.port, imapSecure: false },
    });
    const imapSsrf = await apiJson(daemon.url, adminToken, "POST", `/api/spaces/${space.id}/connectors/ssrf_imap_daemon/sync`, {});
    assert.equal(imapSsrf.status, 403);
    assert.equal(imapSsrf.data.error, "SsrfBlocked");

    // 9. scrub-accident scrubs connector_items summary_text -> 0 raw bytes in daemon.sqlite
    daemon.store.connectors.upsertItem({
      accountId: "mail_primary",
      spaceId: space.id,
      compartmentId: space.compartmentId,
      itemKind: "email_message",
      remoteUid: "scrub-target-1",
      summaryText: "Leaked line sk_live_accident_99887766554433221100",
      occurredAtMs: Date.now(),
    });
    const scrubRes = await apiJson(daemon.url, adminToken, "POST", "/api/secrets/scrub-accident", {
      spaceId: space.id,
      literalText: "sk_live_accident_99887766554433221100",
    });
    assert.equal(scrubRes.status, 200);
    assert.ok(Number((scrubRes.data.scrubbedCountByStore as Record<string, number>).daemon_connectors) >= 1);
    assert.equal(fs.readFileSync(path.join(dataDir, "daemon.sqlite")).includes(Buffer.from("sk_live_accident_99887766554433221100")), false);

    // 10. Real CLI `silan mail` & `silan cal`
    const cliDeps = { baseUrl: daemon.url, authToken: adminToken };
    const mailAccCli = await runCli(["mail", "accounts", "--space", space.id, "--json"], cliDeps);
    assert.equal(mailAccCli.exitCode, 0, mailAccCli.stderr);
    const mailListCli = await runCli(["mail", "list", space.id, "mail_primary", "--json"], cliDeps);
    assert.equal(mailListCli.exitCode, 0, mailListCli.stderr);
    const mailDraftCli = await runCli(
      ["mail", "draft", space.id, "mail_primary", "--to", "cli@example.org", "--subject", "CLI Draft", "--text", "Hi", "--json"],
      cliDeps,
    );
    assert.equal(mailDraftCli.exitCode, 0, mailDraftCli.stderr);
    const calListCli = await runCli(["cal", "list", space.id, "cal_primary", "--json"], cliDeps);
    assert.equal(calListCli.exitCode, 0, calListCli.stderr);

    // 11. Space ShredPending (410) & Forget (0 bytes in daemon.sqlite, artifacts/<cmp>/connectors/, Vault)
    const recRes = await apiJson(daemon.url, adminToken, "POST", `/api/compartments/${space.compartmentId}/records`, {
      plaintext: "held-record-for-shred-pending-test",
    });
    const recId = String((recRes.data.record as { id: string }).id);
    const holdRes = await apiJson(daemon.url, adminToken, "POST", "/api/holds", { recordId: recId, holder: "audit" });
    const holdId = String(holdRes.data.holdId);
    const pendingShred = await apiJson(daemon.url, adminToken, "POST", `/api/compartments/${space.compartmentId}/shred`, {});
    assert.equal(pendingShred.status, 200);
    assert.equal(pendingShred.data.status, "ShredPending");

    const blocked410 = await apiJson(daemon.url, adminToken, "GET", `/api/spaces/${space.id}/connectors/mail_primary/items`);
    assert.equal(blocked410.status, 410);

    // Release hold -> auto-completes Forget purge to 0 bytes
    const relRes = await apiJson(daemon.url, adminToken, "POST", `/api/holds/${holdId}/release`, {});
    assert.equal(relRes.status, 200);
    assert.equal(relRes.data.autoShredCompleted, true);

    const connDir = path.join(dataDir, "artifacts", space.compartmentId, "connectors");
    assert.equal(fs.existsSync(connDir), false, "Connector artifacts dir must be purged on Forget");
    assert.equal(daemon.vault.listMetadata({ spaceId: space.id, includeGlobal: false, includeRevoked: true }).length, 0);
    const roDb = new DatabaseSync(path.join(dataDir, "daemon.sqlite"), { readOnly: true });
    try {
      const cnt = (roDb.prepare(`SELECT COUNT(*) AS c FROM connector_items WHERE compartment_id = ?`).get(space.compartmentId) as { c: number }).c;
      assert.equal(cnt, 0);
    } finally {
      roDb.close();
    }
  } finally {
    await daemon.close();
    await imap.close();
    await smtp.close();
    await caldav.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
