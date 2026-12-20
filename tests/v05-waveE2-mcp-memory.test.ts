import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { createNodeHonoHandler } from "../apps/daemon/src/http-bridge.ts";
import { runCli } from "../apps/cli/src/index.ts";

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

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
  try { json = JSON.parse(text) as Record<string, unknown>; } catch { json = { raw: text }; }
  return { status: res.status, json };
}

async function mcpRpc(
  baseUrl: string,
  bearerToken: string | null,
  method: string,
  params: Record<string, unknown> = {},
  id = 1,
): Promise<{ status: number; headers: Headers; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/mcp/memory`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(bearerToken ? { authorization: `Bearer ${bearerToken}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try { json = JSON.parse(text) as Record<string, unknown>; } catch { json = { raw: text }; }
  return { status: res.status, headers: res.headers, json };
}

function sendRawLoopbackHttp(
  port: number,
  method: string,
  reqPath: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: reqPath, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (d: Buffer) => chunks.push(d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

test("E2-M1: External Memory MCP perimeter (non-loopback socket 403, DNS-rebinding Host/Origin 403, early 256 KiB 413, RFC 9728 401 challenge)", async () => {
  // 1. Socket-level non-loopback check directly on createNodeHonoHandler (simulating 0.0.0.0 bind receiving LAN peer!)
  const handler = createNodeHonoHandler({
    app: { fetch: async () => new Response("SHOULD_NOT_REACH", { status: 200 }) },
    bindHost: "0.0.0.0",
  });
  const nonLoopbackStatus = await new Promise<{ status: number; body: string }>((resolve) => {
    let status = 0;
    let body = "";
    const fakeReq = {
      url: "/mcp/memory",
      method: "POST",
      headers: { host: "127.0.0.1:4731", "content-type": "application/json" },
      socket: { remoteAddress: "192.168.1.42", localPort: 4731 },
      on: () => {},
    } as unknown as http.IncomingMessage;
    const fakeResObj = {
      statusCode: 200,
      setHeader: () => {},
      once: () => {},
      end(chunk?: string) {
        status = fakeResObj.statusCode;
        body = String(chunk ?? "");
        resolve({ status, body });
      },
    };
    const fakeRes = fakeResObj as unknown as http.ServerResponse;
    handler(fakeReq, fakeRes);
  });
  assert.equal(nonLoopbackStatus.status, 403);
  assert.ok(nonLoopbackStatus.body.includes("NonLoopbackMcpDenied"));

  // 2. Live daemon Host/Origin DNS rebinding, 256 KiB cap, and RFC 9728 WWW-Authenticate
  const dataDir = makeTempDir("silan-e2-m1-data-");
  const daemon = await createDaemon({ dataDir, port: 0 });
  try {
    const badHost = await sendRawLoopbackHttp(daemon.port, "POST", "/mcp/memory", {
      host: "evil.rebind.attacker:4731",
      "content-type": "application/json",
    }, "{}");
    assert.equal(badHost.status, 403);
    assert.ok(badHost.body.includes("DnsRebindingDenied"));

    const badOrigin = await sendRawLoopbackHttp(daemon.port, "POST", "/mcp/memory", {
      host: `127.0.0.1:${daemon.port}`,
      origin: "https://evil.attacker.com",
      "content-type": "application/json",
    }, "{}");
    assert.equal(badOrigin.status, 403);
    assert.ok(badOrigin.body.includes("DnsRebindingDenied"));

    const hugePayload = "A".repeat(260 * 1024);
    const overLimit = await sendRawLoopbackHttp(daemon.port, "POST", "/mcp/memory", {
      host: `127.0.0.1:${daemon.port}`,
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(hugePayload)),
    }, hugePayload);
    assert.equal(overLimit.status, 413);

    const unauth = await mcpRpc(daemon.url, null, "tools/list");
    assert.equal(unauth.status, 401);
    const wwwAuth = unauth.headers.get("www-authenticate") ?? "";
    assert.ok(wwwAuth.includes("resource_metadata="), `Expected RFC 9728 WWW-Authenticate challenge, got '${wwwAuth}'`);
    assert.ok(wwwAuth.includes("/.well-known/oauth-protected-resource/mcp/memory"));
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("E2-M2: Adopted @modelcontextprotocol/sdk OAuth 2.1 PKCE (S256) + RFC 9728 + RFC 8707 + atomic CAS code + SHA-256-only SQLite", async () => {
  const dataDir = makeTempDir("silan-e2-m2-data-");
  const daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;
  try {
    const sp = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "OAuthSpace" })).json.space as { id: string };

    // 1. Metadata endpoints (no registration_endpoint; rewritten /oauth/mcp-memory/* endpoints)
    const prm = await fetch(`${daemon.url}/.well-known/oauth-protected-resource/mcp/memory`);
    assert.equal(prm.status, 200);
    const prmJson = (await prm.json()) as { resource: string; authorization_servers: string[] };
    assert.ok(prmJson.resource.endsWith("/mcp/memory"));

    const asm = await fetch(`${daemon.url}/.well-known/oauth-authorization-server`);
    assert.equal(asm.status, 200);
    const asmJson = (await asm.json()) as { authorization_endpoint: string; token_endpoint: string; registration_endpoint?: string };
    assert.ok(asmJson.authorization_endpoint.endsWith("/oauth/mcp-memory/authorize"));
    assert.ok(asmJson.token_endpoint.endsWith("/oauth/mcp-memory/token"));
    assert.equal(asmJson.registration_endpoint, undefined, "Open DCR MUST stay disabled");

    // 2. Register pre-registered client with exact loopback redirect_uri
    const redirectUri = "http://127.0.0.1:49876/callback";
    const createClient = await apiJson(daemon.url, tok, "POST", "/api/mcp-memory/clients", {
      name: "OAuthTestClient",
      allowedSpaceIds: [sp.id],
      scopes: ["memory:read"],
      allowPropose: false,
      redirectUris: [redirectUri],
    });
    assert.equal(createClient.status, 201);
    const client = createClient.json.client as { id: string };
    const initialToken = String(createClient.json.token);
    assert.ok(initialToken.startsWith("slnmcp_"));

    // 3. Unauthenticated authorize fails closed (401/403)
    const unauthAuthz = await fetch(`${daemon.url}/oauth/mcp-memory/authorize?client_id=${client.id}&response_type=code`);
    assert.equal(unauthAuthz.status, 401);

    // 4. Full PKCE S256 authorize -> 302 code -> wrong verifier fails -> valid verifier succeeds -> replay fails!
    const codeVerifier = crypto.randomBytes(32).toString("base64url");
    const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
    const resourceUrl = `${daemon.url}/mcp/memory`;
    const authzUrl = new URL("/oauth/mcp-memory/authorize", daemon.url);
    authzUrl.searchParams.set("response_type", "code");
    authzUrl.searchParams.set("client_id", client.id);
    authzUrl.searchParams.set("redirect_uri", redirectUri);
    authzUrl.searchParams.set("code_challenge", codeChallenge);
    authzUrl.searchParams.set("code_challenge_method", "S256");
    authzUrl.searchParams.set("scope", "memory:read");
    authzUrl.searchParams.set("state", "st_e2_123");
    authzUrl.searchParams.set("resource", resourceUrl);

    const authzRes = await fetch(authzUrl, {
      method: "GET",
      headers: { authorization: `Bearer ${tok}` },
      redirect: "manual",
    });
    assert.equal(authzRes.status, 302);
    const loc = new URL(authzRes.headers.get("location")!);
    const code = loc.searchParams.get("code")!;
    assert.ok(code.startsWith("slncode_"));
    assert.equal(loc.searchParams.get("state"), "st_e2_123");

    // Wrong verifier MUST fail
    const badExchange = await fetch(`${daemon.url}/oauth/mcp-memory/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.id,
        code,
        code_verifier: "wrong_verifier_1234567890",
        redirect_uri: redirectUri,
        resource: resourceUrl,
      }),
    });
    assert.equal(badExchange.status, 400);

    // Valid verifier MUST succeed and return slnmcp_* bearer token
    const goodExchange = await fetch(`${daemon.url}/oauth/mcp-memory/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.id,
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
        resource: resourceUrl,
      }),
    });
    assert.equal(goodExchange.status, 200);
    const tokenJson = (await goodExchange.json()) as { access_token: string; token_type: string };
    assert.ok(tokenJson.access_token.startsWith("slnmcp_"));

    // Replaying consumed code MUST fail (single-use atomic CAS)
    const replayExchange = await fetch(`${daemon.url}/oauth/mcp-memory/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.id,
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
        resource: resourceUrl,
      }),
    });
    assert.equal(replayExchange.status, 400, "Replaying single-use OAuth code must fail closed");

    // Issued OAuth bearer token works on /mcp/memory
    const listSpacesRes = await mcpRpc(daemon.url, tokenJson.access_token, "tools/call", { name: "spaces_list", arguments: {} });
    assert.equal(listSpacesRes.status, 200);
    const textPayload = ((listSpacesRes.json.result as { content: Array<{ text: string }> }).content[0]!).text;
    assert.ok(textPayload.includes(sp.id));

    // Zero plaintext tokens or codes in SQLite / WAL!
    const rawDb = fs.readFileSync(path.join(dataDir, "daemon.sqlite"));
    const walPath = path.join(dataDir, "daemon.sqlite-wal");
    const rawWal = fs.existsSync(walPath) ? fs.readFileSync(walPath) : Buffer.alloc(0);
    const combined = Buffer.concat([rawDb, rawWal]);
    assert.equal(combined.includes(Buffer.from(initialToken)), false, "Initial slnmcp_* plaintext MUST NEVER appear in SQLite");
    assert.equal(combined.includes(Buffer.from(tokenJson.access_token)), false, "OAuth slnmcp_* plaintext MUST NEVER appear in SQLite");
    assert.equal(combined.includes(Buffer.from(code)), false, "OAuth slncode_* plaintext MUST NEVER appear in SQLite");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("E2-M3, E2-M4 & E2-M5: Full tools/resources, silan mcp-memory serve stdio proxy, default-OFF propose, conflict linking, audit log, revocation, & crash-safe Space Forget", async () => {
  const dataDir = makeTempDir("silan-e2-m3-data-");
  const daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;
  const tokFileDir = makeTempDir("silan-e2-tokfile-");

  try {
    const spA = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "SpaceAlpha" })).json.space as { id: string; compartmentId: string };
    const spB = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "SpaceBeta" })).json.space as { id: string; compartmentId: string };
    const spArchived = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "SpaceArchived" })).json.space as { id: string };
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${spArchived.id}/archive`, {});

    // Plant memory first, then register Space A vault secret so MCP live redaction scrubs it before disclosure
    const VAULT_SECRET = "MCP_VAULT_SECRET_NEVER_DISCLOSE_442211";
    const CANARY_A = "ALPHA_MEMORY_UNIQUE_CANARY_881122";
    const CANARY_B = "BETA_MEMORY_UNIQUE_CANARY_993344";

    const memARes = await apiJson(daemon.url, tok, "POST", "/api/memory", {
      compartmentId: spA.compartmentId,
      scope: "space",
      spaceId: spA.id,
      layer: "L1",
      title: "Architecture Release Policy",
      content: `Release policy uses ${CANARY_A} and references ${VAULT_SECRET}`,
      provenance: "stated",
      worldScope: "real",
      evidenceQuote: "Release policy evidence",
      confidence: 0.95,
      tags: ["architecture", "release"],
    });
    assert.equal(memARes.status, 201);
    const memAId = (memARes.json.entry as { id: string }).id;
    await apiJson(daemon.url, tok, "POST", "/api/secrets", { name: "ALPHA_KEY", value: VAULT_SECRET, spaceId: spA.id });

    await apiJson(daemon.url, tok, "POST", "/api/memory", {
      compartmentId: spB.compartmentId,
      scope: "space",
      spaceId: spB.id,
      layer: "L1",
      title: "Beta Design Rule",
      content: `Beta uses ${CANARY_B}`,
      provenance: "stated",
      worldScope: "real",
      evidenceQuote: "Beta evidence",
      confidence: 0.95,
      tags: ["beta"],
    });

    const noteA = (await apiJson(daemon.url, tok, "POST", `/api/spaces/${spA.id}/notes`, {
      title: "Alpha Spec",
      markdown: "# Goals\n\nBuild calm local OS.",
    })).json.note as { id: string };

    const comRes = await apiJson(daemon.url, tok, "POST", `/api/spaces/${spA.id}/commitments`, {
      title: "Ship Wave E2",
      counterparty: "human",
      posture: "drive",
    });
    assert.equal(comRes.status, 201);

    // Record an internal conversation checkpoint reading Space A so we verify Forget keeps checkpoint invalidation intact!
    daemon.memoryStore.saveCheckpoint({
      conversationId: "conv_internal_e2",
      spaceId: spA.id,
      summaryText: "Internal summary reading Space A",
      touchedCompartments: [spA.compartmentId],
    });
    daemon.memoryStore.openMemory(memAId, {
      actorId: "human:lev",
      spaceId: spA.id,
      conversationId: "conv_internal_e2",
      allowCrossSpace: false,
    });

    // 1. Create read-only client scoped ONLY to Space A (allowPropose=false default!)
    const roClientRes = await apiJson(daemon.url, tok, "POST", "/api/mcp-memory/clients", {
      name: "ReadOnlyAlpha",
      allowedSpaceIds: [spA.id],
    });
    assert.equal(roClientRes.status, 201);
    const roClient = roClientRes.json.client as { id: string; allowPropose: boolean };
    const roToken = String(roClientRes.json.token);
    assert.equal(roClient.allowPropose, false);

    // 2. Test all read tools + vault redaction + unauthorized Space B denial + archived denial + default-OFF propose!
    const RAW_SECRET_QUERY = "Architecture Release Policy";
    const searchRes = await mcpRpc(daemon.url, roToken, "tools/call", {
      name: "memory_search",
      arguments: { query: RAW_SECRET_QUERY, spaceId: spA.id },
    });
    assert.equal(searchRes.status, 200);
    const searchText = ((searchRes.json.result as { content: Array<{ text: string }> }).content[0]!).text;
    assert.ok(searchText.includes(CANARY_A));
    assert.equal(searchText.includes(VAULT_SECRET), false, "Space vault secret MUST be redacted before MCP disclosure");

    const getRes = await mcpRpc(daemon.url, roToken, "tools/call", { name: "memory_get", arguments: { spaceId: spA.id, memoryId: memAId } });
    assert.equal(getRes.status, 200);
    assert.ok(((getRes.json.result as { content: Array<{ text: string }> }).content[0]!).text.includes(CANARY_A));

    const noteRes = await mcpRpc(daemon.url, roToken, "tools/call", { name: "note_read_section", arguments: { spaceId: spA.id, noteId: noteA.id } });
    assert.ok(((noteRes.json.result as { content: Array<{ text: string }> }).content[0]!).text.includes("Build calm local OS"));

    const briefRes = await mcpRpc(daemon.url, roToken, "tools/call", { name: "brief_get", arguments: { spaceId: spA.id } });
    assert.ok(((briefRes.json.result as { content: Array<{ text: string }> }).content[0]!).text.includes("Ship Wave E2"));

    const resRead = await mcpRpc(daemon.url, roToken, "resources/read", { uri: `silan://spaces/${spA.id}/brief` });
    assert.equal(resRead.status, 200);
    assert.ok(((resRead.json.result as { contents: Array<{ text: string }> }).contents[0]!).text.includes("SpaceAlpha"));

    // Unauthorized Space B and Archived Space MUST fail closed
    const denyB = await mcpRpc(daemon.url, roToken, "tools/call", { name: "brief_get", arguments: { spaceId: spB.id } });
    assert.equal((denyB.json.result as { isError?: boolean }).isError, true);
    const denyArch = await mcpRpc(daemon.url, roToken, "tools/call", { name: "brief_get", arguments: { spaceId: spArchived.id } });
    assert.equal((denyArch.json.result as { isError?: boolean }).isError, true);

    // Default-OFF memory_propose MUST fail with ProposalPermissionDisabled!
    const denyPropose = await mcpRpc(daemon.url, roToken, "tools/call", {
      name: "memory_propose",
      arguments: { spaceId: spA.id, title: "Injected", content: "Attempted write", evidenceQuote: "quote" },
    });
    assert.equal((denyPropose.json.result as { isError?: boolean }).isError, true);
    assert.ok(((denyPropose.json.result as { content: Array<{ text: string }> }).content[0]!).text.includes("ProposalPermissionDisabled"));

    // 3. Test `silan mcp-memory serve` stdio proxy: rejects argv token, admin token, non-loopback URL; works via 0600 token file!
    const rejectArgv = await runCli(["mcp-memory", "serve", "--token", roToken], { baseUrl: daemon.url });
    assert.notEqual(rejectArgv.exitCode, 0);
    const rejectAdminTok = await runCli(["mcp-memory", "serve"], { baseUrl: daemon.url, env: { SILAN_MCP_MEMORY_TOKEN: tok } });
    assert.notEqual(rejectAdminTok.exitCode, 0);
    const rejectNonLoopback = await runCli(["mcp-memory", "serve", "--url", "http://192.168.1.9:4731"], { env: { SILAN_MCP_MEMORY_TOKEN: roToken } });
    assert.notEqual(rejectNonLoopback.exitCode, 0);

    const tokFilePath = path.join(tokFileDir, "mcp.token");
    fs.writeFileSync(tokFilePath, `${roToken}\n`, { mode: 0o600 });
    const stdioOut = await new Promise<string>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ["-e", `import { runCli } from "./apps/cli/src/index.ts"; await runCli(["mcp-memory", "serve", "--url", process.env.TEST_URL], { stdout: (s) => process.stdout.write(s), stderr: (s) => process.stderr.write(s) });`],
        {
          cwd: process.cwd(),
          env: { ...process.env, TEST_URL: daemon.url, SILAN_MCP_MEMORY_TOKEN_FILE: tokFilePath },
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      let stdout = "";
      child.stdout.on("data", (d: Buffer) => { stdout += d.toString("utf8"); });
      child.on("error", reject);
      child.once("close", () => resolve(stdout));
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "spaces_list", arguments: {} } })}\n`);
      child.stdin.end();
    });
    assert.ok(stdioOut.includes("SpaceAlpha"), `silan mcp-memory serve stdio proxy must return SpaceAlpha (got: ${stdioOut})`);

    // 4. Create 2-space client WITH allowPropose=true -> stages proposal, blocks secret leak, links conflict, human approves!
    const rwRes = await apiJson(daemon.url, tok, "POST", "/api/mcp-memory/clients", {
      name: "DualSpaceProposer",
      allowedSpaceIds: [spA.id, spB.id],
      scopes: ["memory:read", "memory:propose"],
      allowPropose: true,
    });
    const rwClient = rwRes.json.client as { id: string };
    const rwToken = String(rwRes.json.token);

    // Access Space B too so Space B has audit rows that MUST survive Space A Forget
    await mcpRpc(daemon.url, rwToken, "tools/call", { name: "memory_search", arguments: { query: "Beta Design", spaceId: spB.id } });

    // Proposal containing Space A vault secret MUST be rejected by OutboundLeakFirewall
    const leakProp = await mcpRpc(daemon.url, rwToken, "tools/call", {
      name: "memory_propose",
      arguments: { spaceId: spA.id, title: "Leaky", content: `Secret ${VAULT_SECRET}`, evidenceQuote: "leak" },
    });
    assert.equal((leakProp.json.result as { isError?: boolean }).isError, true);
    assert.ok(((leakProp.json.result as { content: Array<{ text: string }> }).content[0]!).text.includes("SecretLeakBlocked"));

    // Valid overlapping proposal stages into memory_external_proposals + auto-links conflict candidate!
    const PROP_CANARY = "EXTERNAL_PROPOSAL_CANARY_556677";
    const propRes = await mcpRpc(daemon.url, rwToken, "tools/call", {
      name: "memory_propose",
      arguments: {
        spaceId: spA.id,
        title: "Architecture Release Policy Update",
        content: `Updated policy ${PROP_CANARY}`,
        evidenceQuote: "Observed in external IDE",
        tags: ["architecture", "release"],
      },
    });
    assert.equal(propRes.status, 200);
    const propObj = JSON.parse(((propRes.json.result as { content: Array<{ text: string }> }).content[0]!).text).proposal as {
      id: string;
      status: string;
      linkedConflictIds: string[];
    };
    assert.equal(propObj.status, "pending");
    assert.ok(propObj.linkedConflictIds.length >= 1, "Overlapping proposal must auto-link memory_conflict_candidates");

    // Proposal MUST NOT appear in memory_entries before human approval
    const preApproveHits = daemon.memoryStore.searchMemory({ query: PROP_CANARY, scopes: ["space"] }, { actorId: "human:lev", spaceId: spA.id, allowCrossSpace: false });
    assert.equal(preApproveHits.length, 0);

    // Human approves proposal -> promotes to memory_entries with provenance: "peer"
    const resolveRes = await apiJson(daemon.url, tok, "POST", `/api/mcp-memory/proposals/${propObj.id}/resolve`, { decision: "approve" });
    assert.equal(resolveRes.status, 200);
    assert.equal((resolveRes.json.createdMemory as { provenance: string }).provenance, "peer");

    // 5. Verify GET /api/privacy/audit returns extended per-Space rows with queryDigestSha256 (0 raw query plaintext!)
    const auditRes = await apiJson(daemon.url, tok, "GET", "/api/privacy/audit?limit=100");
    assert.equal(auditRes.status, 200);
    const auditLog = auditRes.json.memoryAccessLog as Array<{ clientId?: string | null; toolName?: string | null; queryDigestSha256?: string | null; responseBytes?: number | null }>;
    const extRows = auditLog.filter((r) => r.clientId === roClient.id || r.clientId === rwClient.id);
    assert.ok(extRows.length >= 4, "Privacy audit must surface extended external MCP rows");
    assert.ok(extRows.every((r) => typeof r.queryDigestSha256 === "string" && r.queryDigestSha256.length === 64 && typeof r.responseBytes === "number"));

    // 6. Mid-request / immediate revocation blocks client right away
    const revokeRes = await apiJson(daemon.url, tok, "POST", `/api/mcp-memory/clients/${roClient.id}/revoke`, {});
    assert.equal(revokeRes.status, 200);
    const postRevoke = await mcpRpc(daemon.url, roToken, "tools/call", { name: "spaces_list", arguments: {} });
    assert.equal(postRevoke.status, 401, "Revoked client bearer token must immediately return 401");

    // 7. Create a second Space-A-only client to test auto-revocation on Space A Forget!
    const soloRes = await apiJson(daemon.url, tok, "POST", "/api/mcp-memory/clients", {
      name: "SoloAlphaClient",
      allowedSpaceIds: [spA.id],
    });
    const soloClientId = (soloRes.json.client as { id: string }).id;
    const soloToken = String(soloRes.json.token);

    // Trigger Space A 彻底遗忘!
    const forgetRes = await apiJson(daemon.url, tok, "POST", `/api/compartments/${spA.compartmentId}/shred`, {});
    assert.equal(forgetRes.status, 200);

    // Solo client auto-revoked -> 401; Dual client stripped of Space A -> stays active for Space B, denies Space A!
    assert.equal((await mcpRpc(daemon.url, soloToken, "tools/call", { name: "spaces_list", arguments: {} })).status, 401);
    assert.equal(daemon.store.mcpMemory.getClient(soloClientId)?.status, "revoked");
    const dualAfter = daemon.store.mcpMemory.getClient(rwClient.id)!;
    assert.equal(dualAfter.status, "active");
    assert.deepEqual(dualAfter.allowedSpaceIds, [spB.id]);

    const dualAskA = await mcpRpc(daemon.url, rwToken, "tools/call", { name: "brief_get", arguments: { spaceId: spA.id } });
    assert.equal((dualAskA.json.result as { isError?: boolean }).isError, true);
    const dualAskB = await mcpRpc(daemon.url, rwToken, "tools/call", { name: "brief_get", arguments: { spaceId: spB.id } });
    assert.equal(dualAskB.status, 200);
    assert.ok(((dualAskB.json.result as { content: Array<{ text: string }> }).content[0]!).text.includes("SpaceBeta"));

    // External MCP audit rows for Space A MUST be hard-deleted while Space B's rows & internal checkpoint invalidation survive!
    const postAudit = daemon.memoryStore.queryAccessLog({ limit: 500 });
    assert.equal(postAudit.filter((r) => r.clientId !== null && r.targetCompartmentId === spA.compartmentId).length, 0);
    assert.ok(postAudit.filter((r) => r.clientId === rwClient.id && r.targetCompartmentId === spB.compartmentId).length >= 1);
    assert.ok(
      ((forgetRes.json.invalidatedConversationIds as string[] | undefined) ?? []).includes("conv_internal_e2"),
      "Internal conversation_checkpoints invalidation MUST remain intact alongside external MCP row deletion",
    );

    // Zero plaintext canary bytes on disk across SQLite + WALs!
    for (const dbName of ["daemon.sqlite", "cognition.sqlite"]) {
      const p = path.join(dataDir, dbName);
      const raw = fs.existsSync(p) ? fs.readFileSync(p) : Buffer.alloc(0);
      const wal = fs.existsSync(`${p}-wal`) ? fs.readFileSync(`${p}-wal`) : Buffer.alloc(0);
      const buf = Buffer.concat([raw, wal]);
      assert.equal(buf.includes(Buffer.from(CANARY_A)), false, `${dbName} must contain 0 bytes of Space A memory canary`);
      assert.equal(buf.includes(Buffer.from(PROP_CANARY)), false, `${dbName} must contain 0 bytes of Space A proposal canary`);
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(tokFileDir, { recursive: true, force: true });
  }
});

test("E2-M6: R1 MCP Memory regressions (percent-encoded perimeter bypass, granular scopes & brief_get redaction, live mid-request PATCH, OAuth redirect_uri required, & multi-space Space B event scrub)", async () => {
  // 1. RT-E2-B1: Percent-encoded /mcp/%6demory & /oauth/mcp-%6demory/token blocked at perimeter (403/413/400)
  const handler = createNodeHonoHandler({
    app: { fetch: async () => new Response("SHOULD_NOT_REACH", { status: 200 }) },
    bindHost: "0.0.0.0",
  });
  const encodedNonLoopback = await new Promise<{ status: number; body: string }>((resolve) => {
    let status = 0;
    let body = "";
    const fakeReq = {
      url: "/oauth/mcp-%6demory/token",
      method: "POST",
      headers: { host: "127.0.0.1:4731", "content-type": "application/x-www-form-urlencoded" },
      socket: { remoteAddress: "10.0.0.9", localPort: 4731 },
      on: () => {},
    } as unknown as http.IncomingMessage;
    const fakeResObj = {
      statusCode: 200,
      setHeader: () => {},
      once: () => {},
      end(chunk?: string) { status = fakeResObj.statusCode; body = String(chunk ?? ""); resolve({ status, body }); },
    };
    handler(fakeReq, fakeResObj as unknown as http.ServerResponse);
  });
  assert.equal(encodedNonLoopback.status, 403);
  assert.ok(encodedNonLoopback.body.includes("NonLoopbackMcpDenied"));

  const dataDir = makeTempDir("silan-e2-m6-data-");
  const daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;
  try {
    const encodedBadHost = await sendRawLoopbackHttp(daemon.port, "POST", "/mcp/%6demory", {
      host: "evil.attacker:4731",
      "content-type": "application/json",
    }, "{}");
    assert.equal(encodedBadHost.status, 403);
    assert.ok(encodedBadHost.body.includes("DnsRebindingDenied"));

    const huge = "B".repeat(260 * 1024);
    const encodedHuge = await sendRawLoopbackHttp(daemon.port, "POST", "/mcp/%6demory", {
      host: `127.0.0.1:${daemon.port}`,
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(huge)),
    }, huge);
    assert.equal(encodedHuge.status, 413);

    const malformedPct = await sendRawLoopbackHttp(daemon.port, "GET", "/mcp/%ZZ", {
      host: `127.0.0.1:${daemon.port}`,
    });
    assert.equal(malformedPct.status, 400);

    // 2. RT-E2-B5 & QA-E2-B2: Fine-grained scopes + brief_get field filtering + live PATCH + CLI default 4 read scopes
    const spA = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "ScopeSpaceA" })).json.space as { id: string; compartmentId: string };
    const spB = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "ScopeSpaceB" })).json.space as { id: string; compartmentId: string };
    const noteA = (await apiJson(daemon.url, tok, "POST", `/api/spaces/${spA.id}/notes`, { title: "SecretNote", markdown: "# Top\n\nBody." })).json.note as { id: string };
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${spA.id}/commitments`, { title: "CommitCanary", counterparty: "human", posture: "drive" });

    // Memory-only client MUST be denied notes/synthesis/commitments tools & resources and brief_get MUST omit openCommitments/latestSynthesisRevision!
    const memOnlyRes = await apiJson(daemon.url, tok, "POST", "/api/mcp-memory/clients", {
      name: "MemOnly",
      allowedSpaceIds: [spA.id],
      scopes: ["memory:read"],
      allowPropose: false,
    });
    const memOnlyTok = String(memOnlyRes.json.token);

    const denyNoteList = await mcpRpc(daemon.url, memOnlyTok, "tools/call", { name: "note_list", arguments: { spaceId: spA.id } });
    assert.equal((denyNoteList.json.result as { isError?: boolean }).isError, true);
    assert.ok(((denyNoteList.json.result as { content: Array<{ text: string }> }).content[0]!).text.includes("InsufficientScope"));

    const denySynth = await mcpRpc(daemon.url, memOnlyTok, "tools/call", { name: "synthesis_get", arguments: { spaceId: spA.id } });
    assert.equal((denySynth.json.result as { isError?: boolean }).isError, true);

    const denyCommitments = await mcpRpc(daemon.url, memOnlyTok, "tools/call", { name: "commitments_list", arguments: { spaceId: spA.id } });
    assert.equal((denyCommitments.json.result as { isError?: boolean }).isError, true);

    const denyNoteRes = await mcpRpc(daemon.url, memOnlyTok, "resources/read", { uri: `silan://spaces/${spA.id}/notes/${noteA.id}` });
    assert.ok(denyNoteRes.json.error, "Resource silan://spaces/:id/notes/:noteId must reject client lacking notes:read");

    const memOnlyBrief = await mcpRpc(daemon.url, memOnlyTok, "tools/call", { name: "brief_get", arguments: { spaceId: spA.id } });
    const briefObj = JSON.parse(((memOnlyBrief.json.result as { content: Array<{ text: string }> }).content[0]!).text) as Record<string, unknown>;
    assert.equal("openCommitments" in briefObj, false, "brief_get MUST omit openCommitments without commitments:read");
    assert.equal("latestSynthesisRevision" in briefObj, false, "brief_get MUST omit latestSynthesisRevision without synthesis:read");
    assert.equal(JSON.stringify(briefObj).includes("CommitCanary"), false, "brief_get SituationFrame MUST NOT leak commitments without commitments:read");

    // Notes-only client CAN call spaces_list + note_list, DENIED memory_search (even without spaceId!)
    const notesOnlyRes = await apiJson(daemon.url, tok, "POST", "/api/mcp-memory/clients", {
      name: "NotesOnly",
      allowedSpaceIds: [spA.id],
      scopes: ["notes:read"],
      allowPropose: false,
    });
    const notesOnlyTok = String(notesOnlyRes.json.token);
    const okSpaces = await mcpRpc(daemon.url, notesOnlyTok, "tools/call", { name: "spaces_list", arguments: {} });
    assert.ok(((okSpaces.json.result as { content: Array<{ text: string }> }).content[0]!).text.includes(spA.id));
    const okNotes = await mcpRpc(daemon.url, notesOnlyTok, "tools/call", { name: "note_list", arguments: { spaceId: spA.id } });
    assert.ok(((okNotes.json.result as { content: Array<{ text: string }> }).content[0]!).text.includes(noteA.id));
    const denySearch = await mcpRpc(daemon.url, notesOnlyTok, "tools/call", { name: "memory_search", arguments: { query: "test" } });
    assert.equal((denySearch.json.result as { isError?: boolean }).isError, true);

    // CLI `clients create` defaults to all 4 read scopes (no memory:propose)
    const cliCreate = await runCli(["mcp-memory", "clients", "create", "--name", "CliDefaults", "--space", spA.id], {
      baseUrl: daemon.url,
      env: { SILAN_TOKEN: tok },
    });
    assert.equal(cliCreate.exitCode, 0);
    const cliClient = (cliCreate.data as { client: { scopes: string[]; allowPropose: boolean } }).client;
    assert.deepEqual(cliClient.scopes.sort(), ["commitments:read", "memory:read", "notes:read", "synthesis:read"]);
    assert.equal(cliClient.allowPropose, false);

    // 3. RT-E2-NB2: OAuth token exchange missing redirect_uri MUST fail (400)
    const redirectUri = "http://127.0.0.1:49877/cb";
    const oClient = (await apiJson(daemon.url, tok, "POST", "/api/mcp-memory/clients", {
      name: "OAuthStrict",
      allowedSpaceIds: [spA.id],
      scopes: ["memory:read"],
      redirectUris: [redirectUri],
    })).json.client as { id: string };
    const verifier = crypto.randomBytes(32).toString("base64url");
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    const azUrl = new URL("/oauth/mcp-memory/authorize", daemon.url);
    azUrl.searchParams.set("response_type", "code");
    azUrl.searchParams.set("client_id", oClient.id);
    azUrl.searchParams.set("redirect_uri", redirectUri);
    azUrl.searchParams.set("code_challenge", challenge);
    azUrl.searchParams.set("code_challenge_method", "S256");
    const azRes = await fetch(azUrl, { method: "GET", headers: { authorization: `Bearer ${tok}` }, redirect: "manual" });
    const code = new URL(azRes.headers.get("location")!).searchParams.get("code")!;
    const missingRedirectRes = await fetch(`${daemon.url}/oauth/mcp-memory/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", client_id: oClient.id, code, code_verifier: verifier }),
    });
    assert.equal(missingRedirectRes.status, 400, "OAuth token exchange omitting redirect_uri must fail closed");

    // 4. RT-E2-B6 & RT-E2-NB2: Multi-space client -> forget SECOND space (spB) scrubs spB from daemon_events & PATCH adding spB returns 410!
    const dualRes = await apiJson(daemon.url, tok, "POST", "/api/mcp-memory/clients", {
      name: "DualEventsClient",
      allowedSpaceIds: [spA.id, spB.id],
      scopes: ["memory:read", "memory:propose"],
      allowPropose: true,
    });
    const dualClientId = (dualRes.json.client as { id: string }).id;
    const dualTok = String(dualRes.json.token);
    // Live PATCH disabling allowPropose takes effect immediately on existing token
    const patchOff = await apiJson(daemon.url, tok, "PATCH", `/api/mcp-memory/clients/${dualClientId}`, { allowPropose: false });
    assert.equal(patchOff.status, 200);
    const blockedProp = await mcpRpc(daemon.url, dualTok, "tools/call", {
      name: "memory_propose",
      arguments: { spaceId: spA.id, title: "Blocked", content: "No longer allowed", evidenceQuote: "q" },
    });
    assert.equal((blockedProp.json.result as { isError?: boolean }).isError, true);

    const shredB = await apiJson(daemon.url, tok, "POST", `/api/compartments/${spB.compartmentId}/shred`, {});
    assert.equal(shredB.status, 200);

    // PATCH targeting forgotten spB must return 410 CompartmentShredded
    const patchShredded = await apiJson(daemon.url, tok, "PATCH", `/api/mcp-memory/clients/${dualClientId}`, {
      allowedSpaceIds: [spA.id, spB.id],
    });
    assert.equal(patchShredded.status, 410);

    // Verify 0 bytes of spB.id remain in mcp_memory.* daemon_events (even though mcp_memory.client_created had space_id = spA.id!)
    const mcpEvents = daemon.store.getEventsAfter(0, 500).events.filter((e) => e.type.startsWith("mcp_memory."));
    assert.ok(mcpEvents.length >= 1, "Space A mcp_memory.client_created event should remain");
    assert.equal(
      mcpEvents.some((e) => JSON.stringify(e).includes(spB.id)),
      false,
      "Forgotten second space ID MUST be scrubbed from multi-space mcp_memory.client_created daemon_events",
    );
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
