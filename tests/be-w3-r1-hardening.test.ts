import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { normalizeRelayWsUrl } from "../apps/cli/src/commands-nodes.ts";
import { createDaemon, DaemonStore } from "../apps/daemon/src/index.ts";
import { setPaymentGatewayExecutor } from "../apps/daemon/src/connectors/payment-approval.ts";
import { getDefaultShredParticipantRegistry } from "../apps/daemon/src/services/shred-participants.ts";
import type { DaemonAuthContext, DaemonAuthRequest } from "../apps/daemon/src/types.ts";
import { SurfaceRuleEvolutionProposalSchema, SurfaceSpecV1Schema } from "../packages/contracts/src/index.ts";
import {
  getPersonalAppLayersInDb,
  previewRuleEvolutionInDb,
  resolveRuleEvolutionInDb,
  savePersonalAppRecordInDb,
} from "../packages/notes/src/index.ts";
import {
  buildRelaySenderHeaders,
  createSandboxedArtifactTaskHandler,
  createStandbyRelayServer,
  ExecutionNodeWorker,
  generateNodeIdentityKeypair,
  parsePdfAttachment,
  parseXlsxAttachment,
  sealE2eeEnvelope,
  type NodePublicIdentity,
} from "../packages/ports/src/index.ts";
import {
  applyPendingUpgradeRollbackIfPresent,
  createPreUpgradeSnapshot,
  listPreUpgradeSnapshots,
  PENDING_ROLLBACK_FILE_NAME,
  rollbackToPreUpgradeSnapshot,
  UPGRADE_SNAPSHOTS_DIR_NAME,
  UpgradeSnapshotError,
} from "../packages/ports/src/backup/index.ts";
import { acquireEnvLease } from "../packages/secrets/src/index.ts";

const ADMIN_TOK = "silan-r1-admin-human-0123456789abcdef";
const SCOPED_HUMAN_TOK = "silan-r1-scoped-human-0123456789abcdef";
const BOT_TOK = "silan-r1-bot-agent-0123456789abcdef";

const makeTempDir = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function makeAuth(opts: { scopedSpaceId?: string; botPrincipal?: string; botSpaceId?: string } = {}) {
  return (req: DaemonAuthRequest): DaemonAuthContext => {
    const raw = req.authorization?.replace(/^Bearer\s+/i, "") ?? req.tokenHeader ?? "";
    if (raw === ADMIN_TOK) return { ok: true, principal: "owner", isHuman: true };
    if (raw === SCOPED_HUMAN_TOK) {
      return { ok: true, principal: "scoped_owner", isHuman: true, spaceId: opts.scopedSpaceId ?? "sp_a" };
    }
    if (raw === BOT_TOK) {
      return {
        ok: true,
        principal: opts.botPrincipal ?? "bot:r1_fin",
        isHuman: false,
        spaceId: opts.botSpaceId ?? opts.scopedSpaceId ?? "sp_a",
      };
    }
    return { ok: false };
  };
}

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  token: string,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<{ status: number; data: T; rawText: string }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const rawText = await res.text();
  return { status: res.status, data: (rawText ? JSON.parse(rawText) : {}) as T, rawText };
}

async function waitFor<T>(fn: () => Promise<T | null> | T | null, timeoutMs = 4_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== null) return val;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("Timed out waiting for R1 condition");
}

function scanSqliteFamily(dataDir: string, dbBase: string, canary: string): number {
  const needle = Buffer.from(canary, "utf8");
  let hits = 0;
  for (const suffix of ["", "-wal", "-shm"]) {
    const fp = path.join(dataDir, `${dbBase}${suffix}`);
    if (!fs.existsSync(fp)) continue;
    const buf = fs.readFileSync(fp);
    for (let idx = buf.indexOf(needle); idx !== -1; idx = buf.indexOf(needle, idx + 1)) hits += 1;
  }
  return hits;
}

function buildRawZip(files: ReadonlyArray<{ name: string; data: Buffer; deflate?: boolean }>): Buffer {
  const locals: Buffer[] = [];
  const cds: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, "utf8");
    const crc = zlib.crc32(f.data) >>> 0;
    const method = f.deflate ? 8 : 0;
    const payload = f.deflate ? zlib.deflateRawSync(f.data, { level: 9 }) : f.data;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(payload.byteLength, 18); lh.writeUInt32LE(f.data.byteLength, 22); lh.writeUInt16LE(nameBuf.byteLength, 26);
    locals.push(lh, nameBuf, payload);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(payload.byteLength, 20); cd.writeUInt32LE(f.data.byteLength, 24); cd.writeUInt16LE(nameBuf.byteLength, 28); cd.writeUInt32LE(offset, 42);
    cds.push(cd, nameBuf);
    offset += lh.byteLength + nameBuf.byteLength + payload.byteLength;
  }
  const cdBuf = Buffer.concat(cds);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.byteLength, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

async function createSmtpStub() {
  const received: string[] = [];
  const server = net.createServer((sock) => {
    sock.write("220 r1-smtp ESMTP\r\n");
    let buf = "", inData = false, dataBuf = "";
    sock.on("data", (c) => {
      buf += c.toString("utf8");
      while (buf.includes("\r\n")) {
        const i = buf.indexOf("\r\n");
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (inData) {
          if (line === ".") { inData = false; received.push(dataBuf); dataBuf = ""; sock.write("250 OK\r\n"); }
          else dataBuf += `${line}\r\n`;
          continue;
        }
        const up = line.toUpperCase();
        if (up.startsWith("EHLO") || up.startsWith("HELO")) sock.write("250-r1\r\n250 AUTH PLAIN\r\n");
        else if (up.startsWith("AUTH ")) sock.write("235 OK\r\n");
        else if (up === "DATA") { inData = true; sock.write("354 Data\r\n"); }
        else if (up === "QUIT") { sock.write("221 Bye\r\n"); sock.end(); }
        else sock.write("250 OK\r\n");
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { port: (server.address() as net.AddressInfo).port, received, close: () => new Promise<void>((r) => server.close(() => r())) };
}

// ============================================================================
// R1-B1 + R1-B3: Unrestricted Human Sovereign Gate + Cross-Midnight TOCTOU +
//                Ring-0 Prepared 2PC Cancellation on BudgetExhausted
// ============================================================================
test("R1-B1 & R1-B3: Scoped human denied global budget/payment resolve; cross-UTC-midnight TOCTOU cancels losing Ring-0 2PC effect", async (t) => {
  const dataDir = makeTempDir("silan-r1-b1b3-");
  let fakeNow = Date.parse("2026-12-25T23:59:50.000Z");
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    clock: { wallNowMs: () => fakeNow, bootNowMs: () => fakeNow, monoNowMs: () => fakeNow },
    spendBudget: { dailyLimitUsd: 50, perTaskLimitUsd: 50 },
    authenticator: makeAuth({ scopedSpaceId: "sp_a" }),
  });
  let charged = 0;
  setPaymentGatewayExecutor(daemon, async ({ request }) => {
    await new Promise((r) => setTimeout(r, 25));
    charged += 1;
    return { ok: true, txId: `tx_r1_${charged}`, settledAmountUsd: request.amountUsd };
  });
  t.after(async () => { await daemon.close().catch(() => {}); fs.rmSync(dataDir, { recursive: true, force: true }); });

  assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces", { id: "sp_a", name: "Space A" })).status, 201);

  // R1-B1: Scoped human token cannot propose global budget_increase or resolve payments
  const scopedGlobal = await apiJson(daemon.url, SCOPED_HUMAN_TOK, "POST", "/api/connectors/payments/propose", {
    spaceId: "sp_a", actionKind: "budget_increase", recipientOrTarget: "global", amountUsd: 500,
    amountDisplay: "$500", recurrence: "none", budgetScope: "global", targetDailyLimitUsd: 500,
  });
  assert.equal(scopedGlobal.status, 403);
  assert.match(String(scopedGlobal.data.error), /SovereignGateDenied/);

  // Propose $40 at D0 23:59:50
  const p0 = await apiJson<{ request: { id: string }; effectId: string }>(
    daemon.url, BOT_TOK, "POST", "/api/connectors/payments/propose",
    { spaceId: "sp_a", actionKind: "payment", recipientOrTarget: "Vendor-D0", amountUsd: 40, amountDisplay: "$40", recurrence: "one_time" },
  );
  assert.equal(p0.status, 202);

  // Scoped human denied resolving (approve & reject) -> 403, global limit untouched
  assert.equal((await apiJson(daemon.url, SCOPED_HUMAN_TOK, "POST", `/api/connectors/payments/${p0.data.request.id}/resolve`, { decision: "approve" })).status, 403);
  assert.equal((await apiJson(daemon.url, SCOPED_HUMAN_TOK, "POST", `/api/connectors/payments/${p0.data.request.id}/resolve`, { decision: "reject" })).status, 403);
  const metaRow = daemon.store.getDatabase().prepare(`SELECT value FROM daemon_meta WHERE key = 'daily_limit_usd'`).get() as { value: string } | undefined;
  assert.equal(Number(metaRow?.value ?? 50), 50);

  // R1-B3: Advance across UTC midnight to D1 00:00:05 and propose second $40
  const p0Day = daemon.store.getDatabase().prepare(`SELECT utc_day FROM payment_approval_requests WHERE id = ?`).get(p0.data.request.id) as { utc_day: string };
  assert.equal(p0Day.utc_day, "2026-12-25");
  fakeNow = Date.parse("2026-12-26T00:00:05.000Z");
  const p1 = await apiJson<{ request: { id: string }; effectId: string }>(
    daemon.url, BOT_TOK, "POST", "/api/connectors/payments/propose",
    { spaceId: "sp_a", actionKind: "payment", recipientOrTarget: "Vendor-D1", amountUsd: 40, amountDisplay: "$40", recurrence: "one_time" },
  );
  assert.equal(p1.status, 202);
  const p1Day = daemon.store.getDatabase().prepare(`SELECT utc_day FROM payment_approval_requests WHERE id = ?`).get(p1.data.request.id) as { utc_day: string };
  assert.equal(p1Day.utc_day, "2026-12-26");

  // Concurrently approve both at D1 00:00:10 -> strictly 1 succeeds (200), other gets 402 AND releases Ring-0 2PC effect!
  fakeNow = Date.parse("2026-12-26T00:00:10.000Z");
  const [r0, r1] = await Promise.all([
    apiJson(daemon.url, ADMIN_TOK, "POST", `/api/connectors/payments/${p0.data.request.id}/resolve`, { decision: "approve" }),
    apiJson(daemon.url, ADMIN_TOK, "POST", `/api/connectors/payments/${p1.data.request.id}/resolve`, { decision: "approve" }),
  ]);
  assert.deepEqual([r0.status, r1.status].sort((a, b) => a - b), [200, 402]);
  assert.equal(charged, 1);

  const loserEffectId = r0.status === 402 ? p0.data.effectId : p1.data.effectId;
  const loserReqId = r0.status === 402 ? p0.data.request.id : p1.data.request.id;
  const loserEff = daemon.kernel.getEffect(loserEffectId);
  assert.equal(loserEff?.state, "Reconciled", "BudgetExhausted loser must cancel its Ring-0 Prepared 2PC effect");
  assert.equal(Number(loserEff?.request_out ?? 0), 0);
  assert.equal(daemon.paymentApprovalStore.getRequest(loserReqId)?.status, "failed");
});

// ============================================================================
// R1-B2 + Minors 1/5/6: Revoke Older Lease Past Monotone Watermark, Out-of-Order
//                       REVOKE_LEASE Guard, Standby Space Auth & CLI URL Norm
// ============================================================================
test("R1-B2 & Minors 1/5/6: pushRevokeLease fresh fencingToken aborts Lease1 after Lease2; out-of-order guard; standby inbox & URL checks", async (t) => {
  assert.equal(normalizeRelayWsUrl("http://127.0.0.1:9999/ws/relay"), "ws://127.0.0.1:9999/ws/relay");
  assert.equal(normalizeRelayWsUrl("https://relay.example.com/v1/ws/relay/?x=1"), "wss://relay.example.com/v1/ws/relay");
  assert.equal(normalizeRelayWsUrl("http://127.0.0.1:9999/"), "ws://127.0.0.1:9999/ws/relay");

  const dataDir = makeTempDir("silan-r1-b2-d-");
  const stateDir = makeTempDir("silan-r1-b2-s-");
  const relay = await createStandbyRelayServer({ host: "127.0.0.1", port: 0 });
  const daemon = await createDaemon({ dataDir, port: 0, authenticator: makeAuth({ scopedSpaceId: "sp_b2" }) });
  let worker: ExecutionNodeWorker | null = null;
  t.after(async () => {
    await worker?.close().catch(() => {});
    await daemon.close().catch(() => {});
    await relay.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  });

  assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces", { id: "sp_b2", name: "B2 Space" })).status, 201);

  // Minor 6: GET /api/nodes/standby-inbox declares persistence: "in_memory_ephemeral"
  const inboxResp = await apiJson<{ persistence: string }>(daemon.url, ADMIN_TOK, "GET", "/api/nodes/standby-inbox");
  assert.equal(inboxResp.status, 200);
  assert.equal(inboxResp.data.persistence, "in_memory_ephemeral");

  // Minor 1: allowedSpaceIds=[] and omitted spaceId rejected fail-closed with 403
  const emptyClientKp = generateNodeIdentityKeypair();
  const restrictedClientKp = generateNodeIdentityKeypair();
  daemon.nodeHub.registerStandbyClient(emptyClientKp, { label: "Empty", allowedSpaceIds: [] });
  daemon.nodeHub.registerStandbyClient(restrictedClientKp, { label: "Scoped", allowedSpaceIds: ["sp_b2"] });
  const envEmpty = sealE2eeEnvelope({
    sender: emptyClientKp, recipient: daemon.nodeHub.getPublicIdentity(), msgType: "STANDBY_MESSAGE",
    leaseId: null, fencingToken: 1, authorityEpoch: 1, seqNo: 1, expiresAtMs: Date.now() + 60_000,
    payload: { spaceId: "sp_b2", text: "blocked" },
  });
  const envNoSpace = sealE2eeEnvelope({
    sender: restrictedClientKp, recipient: daemon.nodeHub.getPublicIdentity(), msgType: "STANDBY_MESSAGE",
    leaseId: null, fencingToken: 1, authorityEpoch: 1, seqNo: 1, expiresAtMs: Date.now() + 60_000,
    payload: { text: "missing spaceId" },
  });
  assert.equal(daemon.nodeHub.ingestStandbyEnvelope(envEmpty).status, 403);
  assert.equal(daemon.nodeHub.ingestStandbyEnvelope(envNoSpace).status, 403);

  // R1-B2: Lease1 (fencing=1) running while Lease2 (fencing=2) completes, then revoke Lease1 -> accepted & aborted!
  const pairTok = await apiJson<{ pairToken: string }>(daemon.url, ADMIN_TOK, "POST", "/api/nodes/pair-token", {
    allowedSpaceIds: ["sp_b2"], localAllowlist: [relay.url],
  });
  const nodeKp = generateNodeIdentityKeypair();
  const paired = await apiJson<{ primaryIdentity: NodePublicIdentity }>(daemon.url, ADMIN_TOK, "POST", "/api/nodes/pair", {
    pairToken: pairTok.data.pairToken, nodeId: "node_r1_b2", name: "B2Node",
    ed25519PubB64: nodeKp.ed25519PubB64, x25519PubB64: nodeKp.x25519PubB64,
    transportMode: "standby_relay", relayUrl: relay.url,
  });

  const startedLeases = new Set<string>();
  const abortedLeases = new Set<string>();
  worker = new ExecutionNodeWorker({
    nodeId: "node_r1_b2",
    identity: nodeKp,
    primaryIdentity: paired.data.primaryIdentity,
    transportMode: "standby_relay",
    relayWsUrl: relay.wsUrl,
    stateFilePath: path.join(stateDir, "b2.monotone.json"),
    heartbeatIntervalMs: 60_000,
    taskHandler: async (task, ctx) => {
      startedLeases.add(task.leaseId);
      if (task.taskKind === "hold_open") {
        await new Promise<void>((res, rej) => {
          const tm = setTimeout(res, 15_000);
          ctx.signal.addEventListener("abort", () => { clearTimeout(tm); abortedLeases.add(task.leaseId); rej(new Error("Aborted")); }, { once: true });
        });
      }
      return { done: task.leaseId };
    },
  });
  await worker.connect();

  const d1 = await apiJson<{ lease: { leaseId: string; fencingToken: number } }>(
    daemon.url, ADMIN_TOK, "POST", "/api/spaces/sp_b2/nodes/dispatch",
    { nodeId: "node_r1_b2", taskKind: "hold_open", effectClass: "reversible", payload: {} },
  );
  const d2 = await apiJson<{ lease: { leaseId: string; fencingToken: number } }>(
    daemon.url, ADMIN_TOK, "POST", "/api/spaces/sp_b2/nodes/dispatch",
    { nodeId: "node_r1_b2", taskKind: "quick_task", effectClass: "pure_read", payload: {} },
  );
  assert.ok(d2.data.lease.fencingToken > d1.data.lease.fencingToken);
  await waitFor(() => (startedLeases.has(d1.data.lease.leaseId) && startedLeases.has(d2.data.lease.leaseId) ? true : null));

  const nodeRec = daemon.store.nodes.getNode("node_r1_b2")!;
  const lease1Rec = daemon.store.nodes.getLease(d1.data.lease.leaseId)!;
  const t0 = Date.now();
  await daemon.nodeHub.pushRevokeLease(nodeRec, lease1Rec, daemon.kernel.getAuthorityEpoch(), "revoke_lease1_after_lease2");
  await waitFor(() => (abortedLeases.has(d1.data.lease.leaseId) && worker!.revokedLeaseIds.includes(d1.data.lease.leaseId) ? true : null), 1_500);
  assert.ok(Date.now() - t0 < 1_500);

  // Out-of-order REVOKE_LEASE followed by delayed TASK_DISPATCH -> task MUST NOT start
  const oooLeaseId = "lease_ooo_r1_b2";
  const highToken = daemon.kernel.nextFencingToken() + 10;
  const revOoo = sealE2eeEnvelope({
    sender: daemon.nodeHub.primaryIdentity, recipient: nodeKp, msgType: "REVOKE_LEASE",
    leaseId: oooLeaseId, fencingToken: highToken, authorityEpoch: daemon.kernel.getAuthorityEpoch(),
    seqNo: 1, expiresAtMs: Date.now() + 60_000, payload: { leaseId: oooLeaseId, reason: "pre_revoked" },
  });
  const dispOoo = sealE2eeEnvelope({
    sender: daemon.nodeHub.primaryIdentity, recipient: nodeKp, msgType: "TASK_DISPATCH",
    leaseId: oooLeaseId, fencingToken: highToken + 1, authorityEpoch: daemon.kernel.getAuthorityEpoch(),
    seqNo: 2, expiresAtMs: Date.now() + 60_000,
    payload: { leaseId: oooLeaseId, spaceId: "sp_b2", taskKind: "quick_task", effectClass: "pure_read", payload: {}, leaseExpiresAtMs: Date.now() + 60_000, maxRuntimeMs: 5_000 },
  });
  for (const env of [revOoo, dispOoo]) {
    await fetch(`${relay.url}/v1/envelopes`, {
      method: "POST", headers: { "content-type": "application/json", ...buildRelaySenderHeaders(daemon.nodeHub.primaryIdentity) }, body: JSON.stringify(env),
    });
  }
  await waitFor(() => (worker!.revokedLeaseIds.includes(oooLeaseId) ? true : null));
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(startedLeases.has(oooLeaseId), false, "Out-of-order TASK_DISPATCH for already revoked lease must never launch");
});

// ============================================================================
// R1-M1 + Minor 3: PDF Linear DoS & >70k UTF-16BE + .xlsx OOM / Self-Closing
//                  <row/> + CSV Prototype-Pollution Safety
// ============================================================================
test("R1-M1 & Minor 3: PDF O(N) DoS & >70k UTF-16BE, .xlsx XlsxCellLimitExceeded & self-closing <row/>, CSV __proto__ guard", async (t) => {
  // Unclosed '(' DoS & escaped '\(' DoS finish in milliseconds AND still extract valid trailing text
  const dosPdf = Buffer.from(`%PDF-1.7\n${"(".repeat(80_000)}(LinearScanSurvived) Tj\n${"<".repeat(40_000)}${"[".repeat(40_000)}\n%%EOF`, "latin1");
  const t0 = Date.now();
  const dosParsed = await parsePdfAttachment({ data: dosPdf, maxChars: 200_000 });
  assert.ok(Date.now() - t0 < 500, "Unclosed PDF tokens must execute in O(N) milliseconds");
  assert.ok(dosParsed.text.includes("LinearScanSurvived"));

  const escapedParenPdf = Buffer.from(`%PDF-1.7\n${"\\(".repeat(30_000)}(x) Tj\n%%EOF`, "latin1");
  const tEsc = Date.now();
  const escParsed = await parsePdfAttachment({ data: escapedParenPdf, maxChars: 200_000 });
  assert.ok(Date.now() - tEsc < 500, `Escaped '\\(' PDF took ${Date.now() - tEsc}ms (must be < 500ms)`);
  assert.ok(escParsed.text.includes("x"));

  // >70,000 UTF-16BE chars (would overflow String.fromCharCode(...units))
  const bigHex = `FEFF${"0041".repeat(72_000)}`;
  const utf16Pdf = Buffer.from(`%PDF-1.7\nBT <${bigHex}> Tj ET\n%%EOF`, "latin1");
  const utf16Parsed = await parsePdfAttachment({ data: utf16Pdf, maxChars: 80_000 });
  assert.equal(utf16Parsed.extracted, true);
  assert.equal(utf16Parsed.text.length, 72_000);

  // Sparse XFD1 + A2..A100 -> throws XlsxCellLimitExceeded before dense allocation
  const wbXml = Buffer.from(`<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Bomb" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  const relsXml = Buffer.from(`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`);
  const bombRows = [`<row r="1"><c r="XFD1"><v>1</v></c></row>`];
  for (let r = 2; r <= 120; r += 1) bombRows.push(`<row r="${r}"><c r="A${r}"><v>${r}</v></c></row>`);
  const sparseBombZip = buildRawZip([
    { name: "xl/workbook.xml", data: wbXml },
    { name: "xl/_rels/workbook.xml.rels", data: relsXml },
    { name: "xl/worksheets/sheet1.xml", data: Buffer.from(`<worksheet><sheetData>${bombRows.join("")}</sheetData></worksheet>`) },
  ]);
  assert.throws(() => parseXlsxAttachment({ data: sparseBombZip }), /XlsxCellLimitExceeded/);

  // Self-closing <row r="3"/> must NOT swallow row 4
  const selfCloseZip = buildRawZip([
    { name: "xl/workbook.xml", data: wbXml },
    { name: "xl/_rels/workbook.xml.rels", data: relsXml },
    {
      name: "xl/worksheets/sheet1.xml",
      data: Buffer.from(
        `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>RowTwo</t></is></c></row><row r="3" ht="18" customHeight="1"/><row r="4"><c r="A4" t="inlineStr"><is><t>RowFour</t></is></c></row></sheetData></worksheet>`,
      ),
    },
  ]);
  const scParsed = parseXlsxAttachment({ data: selfCloseZip });
  assert.deepEqual(scParsed.sheets[0]!.rows, [["RowTwo"], ["RowFour"]]);

  // R2-M1: Unclosed repeated <row>, <c>, and <si> tags must finish in strictly linear O(N) time (< 500ms)
  const unclosedRowZip = buildRawZip([
    { name: "xl/workbook.xml", data: wbXml },
    { name: "xl/_rels/workbook.xml.rels", data: relsXml },
    { name: "xl/worksheets/sheet1.xml", data: Buffer.from(`<worksheet><sheetData>${"<row>".repeat(30_000)}</sheetData></worksheet>`) },
  ]);
  const unclosedCellZip = buildRawZip([
    { name: "xl/workbook.xml", data: wbXml },
    { name: "xl/_rels/workbook.xml.rels", data: relsXml },
    { name: "xl/worksheets/sheet1.xml", data: Buffer.from(`<worksheet><sheetData><row>${"<c>".repeat(30_000)}</row></sheetData></worksheet>`) },
  ]);
  const unclosedSiZip = buildRawZip([
    { name: "xl/workbook.xml", data: wbXml },
    { name: "xl/_rels/workbook.xml.rels", data: relsXml },
    { name: "xl/sharedStrings.xml", data: Buffer.from(`<sst>${"<si>".repeat(30_000)}</sst>`) },
    { name: "xl/worksheets/sheet1.xml", data: Buffer.from(`<worksheet><sheetData/></worksheet>`) },
  ]);
  for (const [label, zipBuf] of [["unclosed <row>", unclosedRowZip], ["unclosed <c>", unclosedCellZip], ["unclosed <si>", unclosedSiZip]] as const) {
    const ts = Date.now();
    const out = parseXlsxAttachment({ data: zipBuf });
    const elapsed = Date.now() - ts;
    assert.ok(elapsed < 500, `XLSX ${label} took ${elapsed}ms (must be < 500ms O(N))`);
    assert.equal(out.sheets[0]!.rowCount, 0);
  }

  // R3-M1: Remaining 5 O(N^2) regex payloads (<numFmt, <Relationship, <sheet, formatCode [/", PDF trailing-space) must all finish < 150ms
  const emptySheetXml = Buffer.from(`<worksheet><sheetData/></worksheet>`);
  const r3XlsxCases: ReadonlyArray<readonly [string, Buffer]> = [
    [
      "unclosed <numFmt",
      buildRawZip([
        { name: "xl/workbook.xml", data: wbXml },
        { name: "xl/_rels/workbook.xml.rels", data: relsXml },
        { name: "xl/styles.xml", data: Buffer.from(`<styleSheet>${"<numFmt ".repeat(30_000)}</styleSheet>`) },
        { name: "xl/worksheets/sheet1.xml", data: emptySheetXml },
      ]),
    ],
    [
      "unclosed <Relationship",
      buildRawZip([
        { name: "xl/workbook.xml", data: wbXml },
        { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(`<Relationships>${"<Relationship ".repeat(30_000)}</Relationships>`) },
        { name: "xl/worksheets/sheet1.xml", data: emptySheetXml },
      ]),
    ],
    [
      "unclosed <sheet",
      buildRawZip([
        { name: "xl/workbook.xml", data: Buffer.from(`<workbook><sheets>${"<sheet ".repeat(30_000)}</sheets></workbook>`) },
        { name: "xl/_rels/workbook.xml.rels", data: relsXml },
        { name: "xl/worksheets/sheet1.xml", data: emptySheetXml },
      ]),
    ],
    [
      "unclosed formatCode [ and \"",
      buildRawZip([
        { name: "xl/workbook.xml", data: wbXml },
        { name: "xl/_rels/workbook.xml.rels", data: relsXml },
        {
          name: "xl/styles.xml",
          data: Buffer.from(
            `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="${"[".repeat(30_000)}"/><numFmt numFmtId="165" formatCode='${'"'.repeat(30_000)}'/></numFmts><cellXfs><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>`,
          ),
        },
        { name: "xl/worksheets/sheet1.xml", data: emptySheetXml },
      ]),
    ],
  ];
  for (const [label, zipBuf] of r3XlsxCases) {
    const ts = Date.now();
    const out = parseXlsxAttachment({ data: zipBuf });
    const elapsed = Date.now() - ts;
    assert.ok(elapsed < 150, `R3-M1 XLSX ${label} took ${elapsed}ms (must be < 150ms O(N))`);
    assert.equal(out.sheets[0]!.rowCount, 0);
  }
  const spaceLinePdf = Buffer.from(`%PDF-1.7\n(${" ".repeat(50_000)}x) Tj\n%%EOF`, "latin1");
  const tSpace = Date.now();
  const spaceParsed = await parsePdfAttachment({ data: spaceLinePdf, maxChars: 60_000 });
  const spaceElapsed = Date.now() - tSpace;
  assert.ok(spaceElapsed < 150, `R3-M1 PDF trailing-space line took ${spaceElapsed}ms (must be < 150ms O(N))`);
  assert.equal(spaceParsed.text, "x");

  // Minor 3: sandboxed-artifact-handler CSV with __proto__/constructor headers safe
  const tmpDir = makeTempDir("silan-r1-csv-");
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(tmpDir, "evil.csv"), "__proto__,constructor,prototype,amount\npollute,bad,x,42\n", "utf8");
  const handler = createSandboxedArtifactTaskHandler({ allowedRoots: [tmpDir], nodeId: "n_csv" });
  const res = (await handler(
    { leaseId: "l1", spaceId: "sp_1", taskKind: "aggregate_csv_table", effectClass: "pure_read", payload: { path: "evil.csv" }, leaseExpiresAtMs: Date.now() + 5_000, maxRuntimeMs: 5_000 },
    { nodeId: "n_csv", leaseId: "l1", fencingToken: 1, authorityEpoch: 1, signal: new AbortController().signal, emitChunk: () => {} },
  )) as { artifact: { columnStats: Record<string, { sum: number }>; sampleRows: Array<Record<string, string>> } };
  assert.equal(res.artifact.columnStats.amount?.sum, 42);
  assert.equal(Object.prototype.hasOwnProperty.call(res.artifact.sampleRows[0]!, "__proto__"), false);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

// ============================================================================
// R1-M2: Email Draft Preview Subject/Attachment Redaction + Live Dispatch Block
// ============================================================================
test("R1-M2: Email /preview redacts subject & attachment filenames; Vault secret added after stage blocks dispatch (422, 0 sent)", async (t) => {
  const dataDir = makeTempDir("silan-r1-m2-");
  const smtp = await createSmtpStub();
  const daemon = await createDaemon({
    dataDir, port: 0, authenticator: makeAuth({ scopedSpaceId: "sp_m2" }),
    netDnsLookup: async () => [{ address: "127.0.0.1", family: 4 }],
  });
  t.after(async () => { await daemon.close().catch(() => {}); await smtp.close().catch(() => {}); fs.rmSync(dataDir, { recursive: true, force: true }); });

  assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces", { id: "sp_m2", name: "Mail M2" })).status, 201);
  assert.equal(
    (await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/connectors/accounts", {
      id: "mail_m2", spaceId: "sp_m2", kind: "email_imap_smtp", label: "M2 Mail", accountAddress: "lev@example.org",
      authMode: "app_password", appPassword: "smtp-password-r1m2",
      config: { smtpHost: "127.0.0.1", smtpPort: smtp.port, smtpSecure: false, localAllowlist: [`http://127.0.0.1:${smtp.port}`] },
    })).status,
    201,
  );

  // Stage clean draft BEFORE secret is stored in Vault
  const lateSecret = "LATE_VAULT_SECRET_R1M2_99441188";
  const staged = await apiJson<{ draft: { id: string }; effectId: string }>(
    daemon.url, ADMIN_TOK, "POST", "/api/spaces/sp_m2/connectors/mail_m2/stage",
    {
      draftKind: "email_send",
      email: {
        to: ["peer@example.org"],
        subject: `Report ref ${lateSecret}`,
        text: `See attached ${lateSecret}`,
        attachments: [{ filename: `doc_${lateSecret}.txt`, content: "hello", encoding: "utf8", contentType: "text/plain" }],
      },
    },
  );
  assert.equal(staged.status, 202);
  const { draft, effectId } = staged.data;

  // Store lateSecret into Space Vault AFTER staging
  const storedSec = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/secrets", {
    name: "late_vault_key_m2", spaceId: "sp_m2", kind: "api_key", value: lateSecret,
  });
  assert.equal(storedSec.status, 201);

  // Preview MUST redact subject AND attachment filename AND mark unsafe to send
  const prev = await apiJson<{
    preview: { subject: string; bodyPreview: string; attachments: Array<{ filename: string }>; canDispatch: boolean; leakFirewall: { action: string } };
  }>(daemon.url, ADMIN_TOK, "GET", `/api/connectors/drafts/${draft.id}/preview`);
  assert.equal(prev.status, 200);
  assert.equal(prev.data.preview.subject.includes(lateSecret), false, "preview subject must be redacted");
  assert.equal(prev.data.preview.attachments[0]!.filename.includes(lateSecret), false, "preview attachment filename must be redacted");
  assert.equal(prev.data.preview.canDispatch, false);
  assert.equal(prev.data.preview.leakFirewall.action, "block");

  // Even after Ring-0 effect is authorized, dispatch MUST re-run OutboundLeakFirewall -> 422, 0 SMTP sends, Ring-0 effect cancelled!
  assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/effects/${effectId}/authorize`, {})).status, 200);
  const disp = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/sp_m2/connectors/mail_m2/dispatch", { draftId: draft.id, effectId });
  assert.equal(disp.status, 422);
  assert.equal(disp.data.error, "SecretLeakBlocked");
  assert.equal(smtp.received.length, 0);
  assert.equal(daemon.kernel.getEffect(effectId)?.state, "Reconciled");
  assert.equal(daemon.store.connectors.getDraft(draft.id)?.status, "cancelled");

  // Unstored secret pattern (e.g. sk-ant-api03-...) in draft subject & attachment filename MUST be scrubbed in /preview
  const patSecret = "sk-ant-api03-PATTERNSECRETVALUE0123456789ABCDEFGHIJKLMN";
  const spM2 = daemon.store.getSpace("sp_m2")!;
  daemon.envelopeStore.saveCompartmentArtifact(spM2.compartmentId, "connectors", "cdraft_pat_m2", {
    draftKind: "email_send",
    email: {
      to: ["peer@example.org"], cc: [], bcc: [],
      subject: `Unstored ${patSecret}`,
      text: "body ok",
      attachments: [{ filename: `${patSecret}.txt`, content: "hi", encoding: "utf8", contentType: "text/plain" }],
    },
  });
  daemon.store.connectors.upsertDraft({
    id: "cdraft_pat_m2", accountId: "mail_m2", spaceId: "sp_m2", compartmentId: spM2.compartmentId,
    draftKind: "email_send", status: "draft", targetEtag: null, payloadSha256: "a".repeat(64),
    envelopeRelPath: `artifacts/${spM2.compartmentId}/connectors/cdraft_pat_m2.enc.json`,
    kernelEffectId: null, authorityEpoch: daemon.kernel.getAuthorityEpoch(),
  });
  const patPrev = await apiJson<{ preview: { subject: string; attachments: Array<{ filename: string }>; leakFirewall: { action: string } } }>(
    daemon.url, ADMIN_TOK, "GET", "/api/connectors/drafts/cdraft_pat_m2/preview",
  );
  assert.equal(patPrev.status, 200);
  assert.equal(patPrev.data.preview.subject.includes(patSecret), false, "unstored pattern in subject must be scrubbed");
  assert.equal(patPrev.data.preview.attachments[0]!.filename.includes(patSecret), false, "unstored pattern in filename must be scrubbed");
  assert.equal(patPrev.data.preview.leakFirewall.action, "block");
});

// ============================================================================
// R1-M3: Bot Forget in Surviving Space + Today Pin Cross-Space Ownership Check
//        + Deduplicated ShredParticipant
// ============================================================================
test("R1-M3: Bot Forget erases payment_approval_requests & surface_app_records in surviving Space; Today rejects cross-space canvas/note", async (t) => {
  assert.equal(getDefaultShredParticipantRegistry().has("payment-approval-requests"), false);

  const dataDir = makeTempDir("silan-r1-m3-");
  const botId = "bot_r1_m3";
  const daemon = await createDaemon({
    dataDir, port: 0, authenticator: makeAuth({ scopedSpaceId: "sp_keep", botPrincipal: botId, botSpaceId: "sp_keep" }),
  });
  t.after(async () => { await daemon.close().catch(() => {}); fs.rmSync(dataDir, { recursive: true, force: true }); });

  const spKeep = (await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, ADMIN_TOK, "POST", "/api/spaces", { id: "sp_keep", name: "Surviving Space" })).data.space;
  const spOther = (await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, ADMIN_TOK, "POST", "/api/spaces", { id: "sp_other", name: "Other Space" })).data.space;
  const botRes = await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, ADMIN_TOK, "POST", "/api/bots", {
    id: botId, name: "Finance Bot", personaPrompt: "You assist with personal budgeting and quotes.",
  });
  assert.equal(botRes.status, 201);

  const spec = SurfaceSpecV1Schema.parse({
    version: 1, id: "surf_m3", title: "Quote",
    primitive: { kind: "parameter_tuner", inputs: [{ id: "x", label: "X", value: 10, min: 1, max: 100 }], derived: [{ id: "y", label: "Y", formula: "x * 2" }] },
  });
  const cnvKeep = (await apiJson<{ canvas: { id: string } }>(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${spKeep.id}/canvases`, {
    title: "Keep Canvas", nodes: [{ id: "n1", type: "text", x: 0, y: 0, width: 200, height: 150, text: "", silan: { surfaceSpec: spec } }], edges: [],
  })).data.canvas;
  const cnvOther = (await apiJson<{ canvas: { id: string } }>(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${spOther.id}/canvases`, {
    title: "Other Canvas", nodes: [{ id: "n2", type: "text", x: 0, y: 0, width: 200, height: 150, text: "", silan: { surfaceSpec: spec } }], edges: [],
  })).data.canvas;
  const OTHER_NOTE_CANARY = "R2M2_OTHER_SPACE_NOTE_SECRET_4433";
  const noteOther = daemon.noteStore.createNote({
    spaceId: spOther.id, compartmentId: spOther.compartmentId, title: OTHER_NOTE_CANARY, author: "user", actorId: "human:owner",
    blocks: [{ kind: "paragraph", content: OTHER_NOTE_CANARY }],
  });

  // Cross-space canvasId / noteId / binding.noteId rejected on Today pin
  assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/today/widgets", { spaceId: spKeep.id, canvasId: cnvOther.id, title: "CrossCnv", surfaceSpec: spec })).status, 403);
  assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/today/widgets", { spaceId: spKeep.id, noteId: noteOther.id, title: "CrossNote", surfaceSpec: spec })).status, 403);
  assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/today/widgets", { spaceId: spKeep.id, binding: { source: "note_table", noteId: noteOther.id }, title: "CrossBind", surfaceSpec: spec })).status, 403);
  assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/today/widgets", { spaceId: spKeep.id, canvasId: "cnv_missing_999", title: "MissingCnv", surfaceSpec: spec })).status, 404);

  // R2-M2: PATCH /api/today/widgets/:widgetId rejects cross-space binding.spaceId / surfaceSpec.binding.spaceId / noteId
  const pinKeep = await apiJson<{ widget: { id: string } }>(daemon.url, ADMIN_TOK, "POST", "/api/today/widgets", {
    spaceId: spKeep.id, canvasId: cnvKeep.id, title: "Keep Widget", surfaceSpec: spec,
  });
  assert.equal(pinKeep.status, 201);
  assert.equal((await apiJson(daemon.url, ADMIN_TOK, "PATCH", `/api/today/widgets/${pinKeep.data.widget.id}`, { binding: { source: "note_table", noteId: noteOther.id } })).status, 403);
  assert.equal((await apiJson(daemon.url, ADMIN_TOK, "PATCH", `/api/today/widgets/${pinKeep.data.widget.id}`, { surfaceSpec: { ...spec, binding: { source: "note_table", noteId: noteOther.id } } })).status, 403);
  assert.equal((await apiJson(daemon.url, ADMIN_TOK, "PATCH", `/api/today/widgets/${pinKeep.data.widget.id}`, { binding: { source: "space_notes", spaceId: spOther.id } })).status, 403);
  assert.equal((await apiJson(daemon.url, ADMIN_TOK, "PATCH", `/api/today/widgets/${pinKeep.data.widget.id}`, { surfaceSpec: { ...spec, binding: { source: "space_notes", spaceId: spOther.id } } })).status, 403);
  assert.equal((await apiJson(daemon.url, ADMIN_TOK, "PATCH", `/api/today/widgets/${pinKeep.data.widget.id}`, { binding: { source: "note_table", noteId: "note_missing_r2m2" } })).status, 404);

  // Pin widget referencing cnvOther in spOther, then shred spOther -> cleaned via sourceCanvasIds
  const pinOther = await apiJson<{ widget: { id: string } }>(daemon.url, ADMIN_TOK, "POST", "/api/today/widgets", {
    spaceId: spOther.id, canvasId: cnvOther.id, title: "CANVAS_SHRED_WIDGET_9988", surfaceSpec: spec,
  });
  assert.equal(pinOther.status, 201);
  assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/compartments/${encodeURIComponent(spOther.compartmentId)}/shred`, {})).status, 200);
  const widgetsAfter = await apiJson<{ widgets: Array<{ id: string }> }>(daemon.url, ADMIN_TOK, "GET", "/api/today/widgets");
  assert.equal(widgetsAfter.data.widgets.some((w) => w.id === pinOther.data.widget.id), false);

  // Bot proposes payment (Ring-0 2PC Prepared) & saves personal-software record in surviving Space spKeep
  const PAY_CANARY = "R1M3_BOT_PAY_CANARY_551199";
  const REC_CANARY = "R1M3_BOT_REC_CANARY_662288";
  const payProp = await apiJson<{ effectId: string }>(daemon.url, BOT_TOK, "POST", "/api/connectors/payments/propose", {
    spaceId: spKeep.id, actionKind: "payment", recipientOrTarget: PAY_CANARY, amountUsd: 12, amountDisplay: "$12", recurrence: "one_time", memo: PAY_CANARY,
  });
  assert.equal(payProp.status, 202);
  const botRec = await apiJson(daemon.url, BOT_TOK, "POST", `/api/spaces/${spKeep.id}/canvases/${cnvKeep.id}/nodes/n1/records`, {
    label: REC_CANARY, note: REC_CANARY,
  });
  assert.equal(botRec.status, 201);

  // Execute Bot Forget -> surviving Space intact, Ring-0 2PC cancelled, 0-byte residue across both SQLite DBs!
  const shredBot = await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/compartments/${encodeURIComponent(botRes.data.bot.compartmentId)}/shred`, {});
  assert.equal(shredBot.status, 200);
  assert.equal(daemon.store.getSpace(spKeep.id)?.name, "Surviving Space");
  assert.equal(daemon.kernel.getEffect(payProp.data.effectId)?.state, "Reconciled");
  assert.equal(daemon.paymentApprovalStore.listRequests({ spaceId: spKeep.id }).length, 0);

  await daemon.close();
  assert.equal(scanSqliteFamily(dataDir, "daemon.sqlite", PAY_CANARY), 0);
  assert.equal(scanSqliteFamily(dataDir, "cognition.sqlite", REC_CANARY), 0);
  assert.equal(scanSqliteFamily(dataDir, "cognition.sqlite", "CANVAS_SHRED_WIDGET_9988"), 0);
  assert.equal(scanSqliteFamily(dataDir, "cognition.sqlite", OTHER_NOTE_CANARY), 0);
  assert.equal(scanSqliteFamily(dataDir, "cognition.sqlite", noteOther.id), 0);
});

// ============================================================================
// R1-M4: Sidecar Symlink Fail-Closed + Live HTTP Rollback restartRequired +
//        Post-Restart Ring-0 Hash Chain & Vault Secret Consistency
// ============================================================================
test("R1-M4: Sidecar symlink fails closed (symlink_blocked); HTTP rollback returns restartRequired and restores cleanly after restart", async (t) => {
  const dataDir = makeTempDir("silan-r1-m4-");
  const outsideFile = path.join(makeTempDir("silan-r1-m4-out-"), "victim.txt");
  fs.writeFileSync(outsideFile, "DO_NOT_DELETE", "utf8");
  let daemon = await createDaemon({ dataDir, port: 0, authenticator: makeAuth() });
  t.after(async () => {
    await daemon.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(path.dirname(outsideFile), { recursive: true, force: true });
  });

  const beforeSp = (await apiJson<{ space: { id: string } }>(daemon.url, ADMIN_TOK, "POST", "/api/spaces", { id: "sp_before", name: "Before Rollback" })).data.space;
  assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/secrets", { name: "rb_secret_m4", spaceId: null, kind: "api_key", value: "RB_SECRET_VAL_M4_12345" })).status, 201);

  const snap = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/system/upgrade-snapshots", {
    fromVersion: "0.5.6", toVersion: "0.6.0", snapshotId: "r1_m4_live_snap",
  });
  assert.equal(snap.status, 201);

  // Mutate after snapshot
  assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces", { id: "sp_after", name: "After Snapshot" })).status, 201);

  // HTTP rollback stages pending-rollback.json without mutating open SQLite -> close -> offline apply -> restart!
  const rbHttp = await apiJson<{ ok: boolean; staged: boolean; restartRequired: boolean; snapshotId: string; rollback: { sqliteIntegrityChecked: number } }>(
    daemon.url, ADMIN_TOK, "POST", "/api/system/upgrade-snapshots/r1_m4_live_snap/rollback", {},
  );
  assert.equal(rbHttp.status, 200);
  assert.equal(rbHttp.data.ok, true);
  assert.equal(rbHttp.data.staged, true);
  assert.equal(rbHttp.data.restartRequired, true);
  assert.equal(rbHttp.data.snapshotId, "r1_m4_live_snap");
  assert.ok(rbHttp.data.rollback.sqliteIntegrityChecked >= 2);
  assert.equal(fs.existsSync(path.join(dataDir, UPGRADE_SNAPSHOTS_DIR_NAME, PENDING_ROLLBACK_FILE_NAME)), true);

  await daemon.close();
  const preRollbackStore = new DaemonStore({ dataDir });
  try {
    assert.equal(preRollbackStore.getSpace("sp_after")?.name, "After Snapshot", "Live SQLite handles must remain untouched before offline rollback apply");
  } finally {
    preRollbackStore.close();
  }
  const applied = await applyPendingUpgradeRollbackIfPresent(dataDir);
  assert.equal(applied.applied, true);
  assert.equal(applied.snapshotId, "r1_m4_live_snap");
  assert.ok((applied.result?.sqliteIntegrityChecked ?? 0) >= 2);
  assert.equal(fs.existsSync(path.join(dataDir, UPGRADE_SNAPSHOTS_DIR_NAME, PENDING_ROLLBACK_FILE_NAME)), false);
  daemon = await createDaemon({ dataDir, port: 0, authenticator: makeAuth() });
  assert.equal(daemon.startupReport.chainValid, true);
  assert.equal(daemon.store.getSpace(beforeSp.id)?.name, "Before Rollback");
  assert.equal(daemon.store.getSpace("sp_after"), undefined);
  const lease = await acquireEnvLease(daemon.vault, {
    callerSpaceId: null, secretNames: ["rb_secret_m4"], allowGlobal: true, ttlMs: 10_000, purpose: "verify_m4",
  });
  try { assert.equal(lease.getBuffer("rb_secret_m4").toString("utf8"), "RB_SECRET_VAL_M4_12345"); } finally { lease.dispose(); }
  await daemon.close();

  // Offline sidecar symlink fail-closed + R2-m1 pre-flight zero-partial-rollback check:
  // entries[0] is mutated to sentinel while a later SQLite entry's -wal is a symlink -> rollback fails closed
  // BEFORE touching entries[0] (entries[0] stays untouched & symlink target is NOT deleted).
  createPreUpgradeSnapshot({ dataDir, fromVersion: "0.5.6", toVersion: "0.6.1", snapshotId: "r1_m4_sym_snap" });
  const symSnap = listPreUpgradeSnapshots({ dataDir }).find((s) => s.snapshotId === "r1_m4_sym_snap")!;
  assert.ok(symSnap.manifest.entries.length >= 2);
  const firstEntry = symSnap.manifest.entries[0]!;
  const laterSqliteEntry = symSnap.manifest.entries.slice(1).find((e) => e.kind === "sqlite") ?? symSnap.manifest.entries[1]!;
  const firstEntryPath = path.join(dataDir, ...firstEntry.relativePath.split("/"));
  const sentinelBytes = Buffer.from("PREFLIGHT_UNTOUCHED_SENTINEL_R2M1");
  fs.writeFileSync(firstEntryPath, sentinelBytes);
  const walSidecar = `${path.join(dataDir, ...laterSqliteEntry.relativePath.split("/"))}-wal`;
  if (fs.existsSync(walSidecar)) fs.unlinkSync(walSidecar);
  fs.symlinkSync(outsideFile, walSidecar);
  assert.throws(
    () => rollbackToPreUpgradeSnapshot({ dataDir, snapshotId: "r1_m4_sym_snap" }),
    (err: unknown) => err instanceof UpgradeSnapshotError && err.code === "symlink_blocked",
  );
  assert.deepEqual(fs.readFileSync(firstEntryPath), sentinelBytes, "Pre-flight must prevent partial rollback of earlier entries");
  assert.equal(fs.readFileSync(outsideFile, "utf8"), "DO_NOT_DELETE");

  // Pre-flight symlink under artifacts/ also fails closed with zero partial rollback
  fs.unlinkSync(walSidecar);
  const artDir = path.join(dataDir, "artifacts", "cmp_sym");
  fs.mkdirSync(artDir, { recursive: true });
  fs.symlinkSync(outsideFile, path.join(artDir, "evil.enc.json"));
  assert.throws(
    () => rollbackToPreUpgradeSnapshot({ dataDir, snapshotId: "r1_m4_sym_snap" }),
    (err: unknown) => err instanceof UpgradeSnapshotError && err.code === "symlink_blocked",
  );
  assert.deepEqual(fs.readFileSync(firstEntryPath), sentinelBytes);
  assert.equal(fs.readFileSync(outsideFile, "utf8"), "DO_NOT_DELETE");
});

// ============================================================================
// R1-M5: Unified 3-Layer Precedence & Same-Timestamp Non-Pollution
// ============================================================================
test("R1-M5: Human manualOverrides strictly beat transient activeInputValues across preview/spec/markdown and are never polluted on same-ms adopt", async (t) => {
  const dataDir = makeTempDir("silan-r1-m5-");
  const fixedNow = 1_766_000_000_000;
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    clock: { wallNowMs: () => fixedNow, bootNowMs: () => fixedNow, monoNowMs: () => fixedNow },
    authenticator: makeAuth(),
  });
  t.after(async () => { await daemon.close().catch(() => {}); fs.rmSync(dataDir, { recursive: true, force: true }); });

  const sp = (await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, ADMIN_TOK, "POST", "/api/spaces", { id: "sp_m5", name: "M5 Space" })).data.space;
  const spec = SurfaceSpecV1Schema.parse({
    version: 1, id: "surf_m5", title: "报价单",
    primitive: {
      kind: "parameter_tuner",
      inputs: [
        { id: "price", label: "单价", value: 10, min: 1, max: 500, unit: "元" },
        { id: "qty", label: "数量", value: 20, min: 1, max: 500, unit: "份" },
      ],
      derived: [{ id: "total", label: "合计", formula: "price * qty", unit: "元" }],
    },
  });
  const cnv = (await apiJson<{ canvas: { id: string } }>(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/canvases`, {
    title: "M5 Canvas",
    nodes: [
      { id: "n_both", type: "text", x: 0, y: 0, width: 200, height: 150, text: "", silan: { surfaceSpec: spec } },
      { id: "n_price_only", type: "text", x: 240, y: 0, width: 200, height: 150, text: "", silan: { surfaceSpec: spec } },
    ],
    edges: [],
  })).data.canvas;

  const db = daemon.memoryStore.getDatabase();
  const prop = SurfaceRuleEvolutionProposalSchema.parse({
    summary: "加 15 元运费",
    addInputs: [{ id: "shipping", label: "运费", value: 15, min: 0, max: 200, unit: "元" }],
    updateDerived: [{ id: "total", label: "合计", formula: "price * qty + shipping", unit: "元" }],
  });

  // Case A: Lock price=12, qty=30; preview & adopt with transient activeInputValues={ qty: 50 }
  savePersonalAppRecordInDb(db, {
    canvasId: cnv.id, nodeId: "n_both", spaceId: sp.id, label: "锁定基线",
    inputOverrides: { price: 12, qty: 30 }, lockManualOverrides: true, actorId: "human:owner", isHuman: true, nowMs: fixedNow,
  }, () => fixedNow);

  const preview = previewRuleEvolutionInDb(db, {
    canvasId: cnv.id, nodeId: "n_both", spaceId: sp.id, proposal: prop, activeInputValues: { qty: 50, price: 99 },
  });
  assert.equal(preview.activeBeforeOutputs.total, 360);
  assert.equal(preview.activeAfterOutputs.total, 375);
  assert.equal(preview.previewSpec.state?.price, 12);
  assert.equal(preview.previewSpec.state?.qty, 30);
  assert.match(preview.previewMarkdown, /\*\*375 元\*\*/);

  const adoptedBoth = resolveRuleEvolutionInDb(db, {
    canvasId: cnv.id, nodeId: "n_both", spaceId: sp.id, decision: "adopt", proposal: prop,
    activeInputValues: { qty: 50 }, applyToActiveRecord: true, activeRecordLabel: "采纳记录",
    actorId: "human:owner", isHuman: true, nowMs: fixedNow,
  }, () => fixedNow);
  assert.equal(adoptedBoth.activeOutputs.total, 375);
  assert.equal(adoptedBoth.savedActiveRecord?.derivedOutputs.total, 375);

  // Case B: Lock ONLY price=12; adopt in SAME millisecond with transient activeInputValues={ qty: 50 }
  // -> manualOverrides MUST stay { price: 12 } and NEVER absorb unlocked qty=50!
  savePersonalAppRecordInDb(db, {
    canvasId: cnv.id, nodeId: "n_price_only", spaceId: sp.id, label: "仅锁单价",
    inputOverrides: { price: 12 }, lockManualOverrides: true, actorId: "human:owner", isHuman: true, nowMs: fixedNow,
  }, () => fixedNow);
  resolveRuleEvolutionInDb(db, {
    canvasId: cnv.id, nodeId: "n_price_only", spaceId: sp.id, decision: "adopt", proposal: prop,
    activeInputValues: { qty: 50 }, actorId: "human:owner", isHuman: true, nowMs: fixedNow,
  }, () => fixedNow);

  const layers = getPersonalAppLayersInDb(db, cnv.id, "n_price_only", { spaceId: sp.id });
  assert.deepEqual(layers.humanOverrideLayer.manualOverrides, { price: 12 });
});

// ============================================================================
// Minor 2: SharedSpaceHub.disconnectPeer on single-member withdraw-share / evict
// ============================================================================
test("R1-Minor2: SharedSpaceHub.disconnectPeer actively closes target peer WS on single-member withdraw-share/evict", async (t) => {
  const dataDir = makeTempDir("silan-r1-m2peer-");
  const daemon = await createDaemon({ dataDir, port: 0, authenticator: makeAuth() });
  t.after(async () => { await daemon.close().catch(() => {}); fs.rmSync(dataDir, { recursive: true, force: true }); });

  const sh = (await apiJson<{ sharedSpace: { spaceId: string } }>(
    daemon.url, ADMIN_TOK, "POST", "/api/shared-spaces", { name: "Peer Disconnect Space", displayName: "Host" },
  )).data.sharedSpace;
  const inv1 = (await apiJson<{ inviteToken: string }>(daemon.url, ADMIN_TOK, "POST", `/api/shared-spaces/${sh.spaceId}/invites`, {})).data.inviteToken;
  const inv2 = (await apiJson<{ inviteToken: string }>(daemon.url, ADMIN_TOK, "POST", `/api/shared-spaces/${sh.spaceId}/invites`, {})).data.inviteToken;
  const kp1 = generateNodeIdentityKeypair();
  const kp2 = generateNodeIdentityKeypair();
  for (const [inv, kp, name] of [[inv1, kp1, "Peer1"], [inv2, kp2, "Peer2"]] as const) {
    assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/shared-spaces/${sh.spaceId}/join`, {
      inviteToken: inv, pubId: kp.pubId, displayName: name, ed25519PubB64: kp.ed25519PubB64, x25519PubB64: kp.x25519PubB64,
    })).status, 201);
  }

  let closed1 = false;
  let closed2 = false;
  const peerSockets = (daemon.sharedSpaceHub as unknown as { peerSockets: Map<string, { close(code?: number, reason?: string): void; terminate(): void }> }).peerSockets;
  peerSockets.set(`${sh.spaceId}:${kp1.pubId}`, { close: () => { closed1 = true; }, terminate: () => { closed1 = true; } });
  peerSockets.set(`${sh.spaceId}:${kp2.pubId}`, { close: () => { closed2 = true; }, terminate: () => { closed2 = true; } });

  const wdOne = await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/shared-spaces/${sh.spaceId}/withdraw-share`, {
    targetPubId: kp1.pubId, withdrawWholeSpace: false,
  });
  assert.equal(wdOne.status, 200);
  assert.equal(closed1, true, "Target withdrawn peer WS must be disconnected immediately");
  assert.equal(closed2, false, "Remaining active peer WS must stay connected");
});

