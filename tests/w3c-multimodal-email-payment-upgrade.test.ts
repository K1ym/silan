import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { DaemonStore } from "../apps/daemon/src/stores/daemon-store.ts";
import { PaymentApprovalStore, setPaymentGatewayExecutor } from "../apps/daemon/src/connectors/payment-approval.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";
import {
  applyPendingUpgradeRollbackIfPresent,
  createPreUpgradeSnapshot,
  listPreUpgradeSnapshots,
  PENDING_ROLLBACK_FILE_NAME,
  rollbackToPreUpgradeSnapshot,
  runUpgradeWithAutoRollback,
  UPGRADE_SNAPSHOTS_DIR_NAME,
  verifyPreUpgradeSnapshot,
} from "../packages/ports/src/backup/upgrade-snapshot.ts";
import { parsePdfAttachment } from "../packages/ports/src/model/multimodal.ts";
import { parseXlsxAttachment, writeXlsxWorkbook } from "../packages/ports/src/model/spreadsheet-port.ts";
import { acquireEnvLease, CredentialVault, KekManager } from "../packages/secrets/src/index.ts";

const makeTempDir = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

async function apiJson(
  baseUrl: string,
  token: string,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; data: Record<string, unknown>; rawText: string }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const rawText = await res.text();
  return { status: res.status, data: rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {}, rawText };
}

function encodeUtf16BeHex(text: string): string {
  let out = "FEFF";
  for (let i = 0; i < text.length; i += 1) out += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  return out;
}

function buildFlatePdf(ops: Buffer): Buffer {
  const compressed = zlib.deflateSync(ops);
  return Buffer.concat([
    Buffer.from(`%PDF-1.7\n1 0 obj << /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`, "latin1"),
    compressed,
    Buffer.from("\nendstream\nendobj\n%%EOF", "latin1"),
  ]);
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

async function createSmtpStubServer() {
  const received: Array<{ from: string; to: string[]; data: string }> = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.write("220 silan-w3c-smtp ESMTP\r\n");
    let buf = "", inData = false, dataBuf = "", curFrom = "", curTo: string[] = [];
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
            dataBuf = ""; curFrom = ""; curTo = [];
            socket.write("250 2.0.0 OK queued\r\n");
          } else dataBuf += `${line}\r\n`;
          continue;
        }
        const upper = line.toUpperCase();
        if (upper.startsWith("EHLO") || upper.startsWith("HELO")) socket.write("250-silan-w3c-smtp\r\n250 AUTH PLAIN\r\n");
        else if (upper.startsWith("AUTH ")) socket.write("235 2.7.0 OK\r\n");
        else if (upper.startsWith("MAIL FROM:")) { curFrom = line.slice(10).trim(); socket.write("250 OK\r\n"); }
        else if (upper.startsWith("RCPT TO:")) { curTo.push(line.slice(8).trim()); socket.write("250 OK\r\n"); }
        else if (upper === "DATA") { inData = true; socket.write("354 End data with <CR><LF>.<CR><LF>\r\n"); }
        else if (upper === "QUIT") { socket.write("221 Bye\r\n"); socket.end(); }
        else socket.write("250 OK\r\n");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    received,
    close: () => new Promise<void>((resolve) => { for (const s of sockets) s.destroy(); server.close(() => resolve()); }),
  };
}

test("W3C-1: Compressed FlateDecode + UTF-16BE PDF, scanned image OCR hook, and decompression bomb guard", async () => {
  const cnHex = encodeUtf16BeHex("季度财报汇总：营收增长 28%");
  const cnTagHex = encodeUtf16BeHex("核准通过");
  const flatePdf = buildFlatePdf(
    Buffer.from(`BT\n(Quarterly Summary: Q4 2026) Tj\n[(Hello) -220 (World) -220 <${cnTagHex}>] TJ\n<${cnHex}> Tj\nET`, "latin1"),
  );
  const parsed = await parsePdfAttachment({ data: flatePdf, filename: "q4-report.pdf" });
  assert.equal(parsed.extracted, true);
  assert.equal(parsed.isScannedImageOnly, false);
  assert.equal(parsed.requiresExternalExtractor, false);
  assert.equal(parsed.hasCompressedStreams, true);
  assert.equal(parsed.extractedVia, "native");
  assert.ok(parsed.text.includes("Quarterly Summary: Q4 2026"));
  assert.ok(parsed.text.includes("Hello World 核准通过"));
  assert.ok(parsed.text.includes("季度财报汇总：营收增长 28%"));

  // Pure scanned image PDF without OCR -> honest flag, zero fake green
  const imgPayload = zlib.deflateSync(Buffer.alloc(256, 0xaa));
  const scannedPdf = Buffer.concat([
    Buffer.from(`%PDF-1.7\n2 0 obj << /Type /XObject /Subtype /Image /Width 16 /Height 16 /Filter /FlateDecode /Length ${imgPayload.byteLength} >>\nstream\n`, "latin1"),
    imgPayload,
    Buffer.from("\nendstream\nendobj\n%%EOF", "latin1"),
  ]);
  const noOcr = await parsePdfAttachment({ data: scannedPdf, filename: "receipt-scan.pdf" });
  assert.equal(noOcr.extracted, false);
  assert.equal(noOcr.isScannedImageOnly, true);
  assert.equal(noOcr.requiresExternalExtractor, true);

  // With pluggable ocrExtractor -> extracts text cleanly
  const withOcr = await parsePdfAttachment({
    data: scannedPdf, filename: "receipt-scan.pdf",
    ocrExtractor: async () => "扫描件发票号：INV-2026-0042 金额 ¥1,280.00",
  });
  assert.equal(withOcr.extracted, true);
  assert.equal(withOcr.isScannedImageOnly, true);
  assert.equal(withOcr.requiresExternalExtractor, false);
  assert.equal(withOcr.extractedVia, "ocr");
  assert.ok(withOcr.text.includes("INV-2026-0042"));

  // Decompression bomb PDF -> fail-closed rejection
  const bombPdf = buildFlatePdf(Buffer.alloc(256 * 1024, 0x41));
  await assert.rejects(() => parsePdfAttachment({ data: bombPdf, maxStreamUncompressedBytes: 32 * 1024 }), /PdfDecompressionLimitExceeded/);
});

test("W3C-2: Native .xlsx multi-sheet round-trip, formula-injection neutralization, sparse cells & ZIP-bomb/XXE guards", () => {
  const xlsxBuf = writeXlsxWorkbook({
    sheets: [
      {
        name: "报价单",
        rows: [
          ["项目", "单价", "启用", "日期", "备注"],
          ["设计方案", 1280.5, true, new Date("2026-12-25T00:00:00.000Z"), "=CMD|'/C calc'!A0"],
          ["实施交付", 3600, false, new Date("2026-12-31T00:00:00.000Z"), "+SUM(B2:B3)"],
        ],
      },
      { name: "Summary", rows: [["Metric", "Value"], ["Total", 4880.5]] },
    ],
  });

  const parsed = parseXlsxAttachment({ data: xlsxBuf, filename: "quote.xlsx" });
  assert.equal(parsed.sheetCount, 2);
  assert.equal(parsed.sheets[0]!.name, "报价单");
  assert.deepEqual(parsed.sheets[0]!.headers, ["项目", "单价", "启用", "日期", "备注"]);
  assert.equal(parsed.sheets[0]!.columnTypes["单价"], "number");
  assert.equal(parsed.sheets[0]!.columnTypes["启用"], "boolean");
  assert.equal(parsed.sheets[0]!.columnTypes["日期"], "date");
  assert.equal(parsed.sheets[0]!.rows[0]![3], "2026-12-25");
  assert.equal(parsed.sheets[0]!.rows[0]![4], "'=CMD|'/C calc'!A0");
  assert.equal(parsed.sheets[0]!.rows[1]![4], "'+SUM(B2:B3)");
  assert.ok(parsed.markdownPreview.includes("### 报价单"));
  assert.equal(parsed.sheets[1]!.rows[0]![1], "4880.5");

  // Direct OOXML: inlineStr + formula cached value + sparse AA1..AA2
  const sparseXlsx = buildRawZip([
    { name: "xl/workbook.xml", data: Buffer.from(`<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sparse" sheetId="1" r:id="rId1"/></sheets></workbook>`) },
    { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`) },
    { name: "xl/worksheets/sheet1.xml", data: Buffer.from(`<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>ColA</t></is></c><c r="AA1" t="inlineStr"><is><t>ColAA</t></is></c></row><row r="2"><c r="A2"><f>SUM(1,2)</f><v>42</v></c><c r="AA2" t="inlineStr"><is><t>远列值</t></is></c></row></sheetData></worksheet>`) },
  ]);
  const sparseParsed = parseXlsxAttachment({ data: sparseXlsx });
  assert.equal(sparseParsed.sheets[0]!.columnCount, 27);
  assert.equal(sparseParsed.sheets[0]!.rawRows[1]![0], 42);
  assert.equal(sparseParsed.sheets[0]!.rawRows[1]![26], "远列值");

  // ZIP bomb, path traversal, and XXE -> fail closed
  const zipBomb = buildRawZip([{ name: "xl/worksheets/sheet1.xml", data: Buffer.alloc(512 * 1024, 0x20), deflate: true }]);
  assert.throws(() => parseXlsxAttachment({ data: zipBomb, maxEntryUncompressedBytes: 32 * 1024 }), /XlsxZipBombDetected/);
  const traversalZip = buildRawZip([{ name: "../../etc/passwd", data: Buffer.from("root:x:0:0") }]);
  assert.throws(() => parseXlsxAttachment({ data: traversalZip }), /XlsxPathTraversalDenied/);
  const xxeZip = buildRawZip([{ name: "xl/workbook.xml", data: Buffer.from(`<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><workbook/>`) }]);
  assert.throws(() => parseXlsxAttachment({ data: xxeZip }), /XlsxXxeBlocked/);
});

test("W3C-3: Real email draft OutboundLeakFirewall block, pre-send preview, and cancel releasing Ring-0 2PC with 0 send", async () => {
  const dataDir = makeTempDir("silan-w3c-email-");
  const smtp = await createSmtpStubServer();
  const humanToken = "silan-w3c-human-token-0123456789abcdef";
  const botToken = "silan-w3c-bot-token-0123456789abcdef";

  const daemon = await createDaemon({
    dataDir, port: 0,
    authenticator: (req) => {
      if (req.authorization === `Bearer ${humanToken}`) return { ok: true, principal: "owner", isHuman: true };
      if (req.authorization === `Bearer ${botToken}`) return { ok: true, principal: "bot:assistant", isHuman: false, spaceId: "sp_mail" };
      return { ok: false };
    },
    netDnsLookup: async () => [{ address: "127.0.0.1", family: 4 }],
  });

  try {
    assert.equal((await apiJson(daemon.url, humanToken, "POST", "/api/spaces", { id: "sp_mail", name: "Mail Space" })).status, 201);
    assert.equal(
      (await apiJson(daemon.url, humanToken, "POST", "/api/connectors/accounts", {
        id: "mail_w3c", spaceId: "sp_mail", kind: "email_imap_smtp", label: "W3C Mail", accountAddress: "lev@example.org",
        authMode: "app_password", appPassword: "mail-app-password-secret-xyz",
        config: { smtpHost: "127.0.0.1", smtpPort: smtp.port, smtpSecure: false, localAllowlist: [`http://127.0.0.1:${smtp.port}`] },
      })).status,
      201,
    );

    // Real OutboundLeakFirewall blocks secret-bearing email
    const blocked = await apiJson(daemon.url, humanToken, "POST", "/api/spaces/sp_mail/connectors/mail_w3c/stage", {
      draftKind: "email_send",
      email: { to: ["partner@example.org"], subject: "Leaked key", text: "Key: sk-ant-api03-ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ" },
    });
    assert.equal(blocked.status, 422);
    assert.equal(blocked.data.error, "SecretLeakBlocked");

    // Stage legitimate email with To/Cc/Bcc
    const staged = await apiJson(daemon.url, humanToken, "POST", "/api/spaces/sp_mail/connectors/mail_w3c/stage", {
      draftKind: "email_send",
      email: { to: ["alice@example.org"], cc: ["finance@example.org"], bcc: ["audit@example.org"], subject: "合同终稿确认", text: "请核对附件中的报价单，确认无误后回复。" },
    });
    assert.equal(staged.status, 202);
    const draftId = String((staged.data.draft as { id: string }).id);
    const effectId = String(staged.data.effectId);

    // Bot denied preview (403); human gets full verification preview (200)
    assert.equal((await apiJson(daemon.url, botToken, "GET", `/api/connectors/drafts/${draftId}/preview`)).status, 403);
    const previewRes = await apiJson(daemon.url, humanToken, "GET", `/api/connectors/drafts/${draftId}/preview`);
    assert.equal(previewRes.status, 200);
    const pv = previewRes.data.preview as Record<string, unknown>;
    assert.equal(pv.from, "lev@example.org");
    assert.deepEqual(pv.to, ["alice@example.org"]);
    assert.deepEqual(pv.cc, ["finance@example.org"]);
    assert.deepEqual(pv.bcc, ["audit@example.org"]);
    assert.equal(pv.subject, "合同终稿确认");
    assert.match(String(pv.mimeSha256), /^[a-f0-9]{64}$/);
    assert.equal((pv.leakFirewall as { safeToSend: boolean }).safeToSend, true);
    assert.equal(pv.effectId, effectId);
    assert.equal(pv.effectState, "Prepared");
    const horizon = pv.approvalHorizon as { kind: string; actionKind: string; revocable: boolean; recipientOrTarget: string };
    assert.equal(horizon.kind, "irreversible_immediate");
    assert.equal(horizon.actionKind, "external_send");
    assert.equal(horizon.revocable, false);

    // Reject/cancel -> 0 sent & Ring-0 2PC effect released
    const cancelRes = await apiJson(daemon.url, humanToken, "POST", `/api/connectors/drafts/${draftId}/cancel`, {});
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.cancelled, true);
    assert.equal(cancelRes.data.effectReleased, true);
    assert.equal(daemon.kernel.getEffect(effectId)?.state, "Reconciled");
    assert.equal(Number(daemon.kernel.getEffect(effectId)?.request_out ?? 0), 0);
    assert.equal((await apiJson(daemon.url, humanToken, "POST", "/api/spaces/sp_mail/connectors/mail_w3c/dispatch", { draftId, effectId })).status, 409);
    assert.equal(smtp.received.length, 0);
  } finally {
    await daemon.close();
    await smtp.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("W3C-4: Payment/subscription/budget-increase human gate, reject=0 charge, TOCTOU budget cap, replay=409 & Forget 0-byte", async () => {
  const dataDir = makeTempDir("silan-w3c-pay-");
  const humanToken = "silan-w3c-pay-human-0123456789abcdef";
  const botToken = "silan-w3c-pay-bot-0123456789abcdef";
  const payeeInvocations: Array<{ id: string; amountUsd: number }> = [];

  const daemon = await createDaemon({
    dataDir, port: 0, spendBudget: { dailyLimitUsd: 100, perTaskLimitUsd: 100 },
    authenticator: (req) => {
      if (req.authorization === `Bearer ${humanToken}`) return { ok: true, principal: "owner", isHuman: true };
      if (req.authorization === `Bearer ${botToken}`) return { ok: true, principal: "bot:finance", isHuman: false, spaceId: "sp_pay" };
      return { ok: false };
    },
  });
  setPaymentGatewayExecutor(daemon, async ({ request }) => {
    await new Promise((r) => setTimeout(r, 20));
    payeeInvocations.push({ id: request.id, amountUsd: request.amountUsd });
    return { ok: true, txId: `sim_payee_${request.id}`, settledAmountUsd: request.amountUsd };
  });

  try {
    assert.equal((await apiJson(daemon.url, humanToken, "POST", "/api/spaces", { id: "sp_pay", name: "Finance Space" })).status, 201);

    // 1. Standing grant / reschedule / non-irreversible horizon rejected fail-closed (400)
    assert.equal(
      (await apiJson(daemon.url, botToken, "POST", "/api/connectors/payments/propose", {
        spaceId: "sp_pay", actionKind: "payment", recipientOrTarget: "Acme", amountUsd: 25, amountDisplay: "$25", recurrence: "one_time",
        grantProposal: { term: { kind: "until_revoked" } },
      })).status,
      400,
    );
    assert.equal(
      (await apiJson(daemon.url, botToken, "POST", "/api/connectors/payments/propose", {
        spaceId: "sp_pay", actionKind: "payment", recipientOrTarget: "Acme", amountUsd: 25, amountDisplay: "$25", recurrence: "one_time",
        approvalHorizon: { kind: "until_revoked" },
      })).status,
      400,
    );

    // 2. Real OutboundLeakFirewall blocks secret in memo (422)
    const leakPay = await apiJson(daemon.url, botToken, "POST", "/api/connectors/payments/propose", {
      spaceId: "sp_pay", actionKind: "payment", recipientOrTarget: "Vendor", amountUsd: 10, amountDisplay: "$10", recurrence: "one_time",
      memo: "key=sk-ant-api03-YYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYY",
    });
    assert.equal(leakPay.status, 422);
    assert.equal(leakPay.data.error, "SecretLeakBlocked");

    // 3. Reject subscription -> 0 dispatch, 0 charge, Ring-0 2PC cancelled; Bot resolve -> 403
    const subProp = await apiJson(daemon.url, botToken, "POST", "/api/connectors/payments/propose", {
      spaceId: "sp_pay", actionKind: "subscription", recipientOrTarget: "CloudPro Monthly", amountUsd: 30,
      amountDisplay: "$30.00 / month", recurrence: "recurring", memo: "UniqueForgetPayeeMarker9911 sub",
    });
    assert.equal(subProp.status, 202);
    const subId = String((subProp.data.request as { id: string }).id);
    assert.equal((await apiJson(daemon.url, botToken, "POST", `/api/connectors/payments/${subId}/resolve`, { decision: "approve" })).status, 403);
    assert.equal((await apiJson(daemon.url, botToken, "POST", `/api/connectors/payments/${subId}/resolve`, { decision: "reject" })).status, 403);
    const subRej = await apiJson(daemon.url, humanToken, "POST", `/api/connectors/payments/${subId}/resolve`, { decision: "reject", note: "Declined" });
    assert.equal(subRej.status, 200);
    assert.equal((subRej.data.request as { status: string }).status, "rejected");
    assert.equal(daemon.kernel.getEffect(String(subProp.data.effectId))?.state, "Reconciled");
    assert.equal(payeeInvocations.length, 0);

    // 4. Budget exhausted at propose -> 402 BudgetExhausted
    const overBudget = await apiJson(daemon.url, botToken, "POST", "/api/connectors/payments/propose", {
      spaceId: "sp_pay", actionKind: "payment", recipientOrTarget: "Over", amountUsd: 150, amountDisplay: "$150", recurrence: "one_time",
    });
    assert.equal(overBudget.status, 402);
    assert.equal(overBudget.data.error, "BudgetExhausted");

    // 5. Concurrent TOCTOU race: dailyLimit=100, two $60 payments approved in parallel -> one 200, one 402
    const p1 = await apiJson(daemon.url, botToken, "POST", "/api/connectors/payments/propose", {
      spaceId: "sp_pay", actionKind: "payment", recipientOrTarget: "Payee Alpha UniqueForgetPayeeMarker9911", amountUsd: 60, amountDisplay: "$60", recurrence: "one_time",
    });
    const p2 = await apiJson(daemon.url, botToken, "POST", "/api/connectors/payments/propose", {
      spaceId: "sp_pay", actionKind: "payment", recipientOrTarget: "Payee Beta", amountUsd: 60, amountDisplay: "$60", recurrence: "one_time",
    });
    assert.equal(p1.status, 202);
    assert.equal(p2.status, 202);
    const p1Id = String((p1.data.request as { id: string }).id);
    const p2Id = String((p2.data.request as { id: string }).id);
    const [r1, r2] = await Promise.all([
      apiJson(daemon.url, humanToken, "POST", `/api/connectors/payments/${p1Id}/resolve`, { decision: "approve" }),
      apiJson(daemon.url, humanToken, "POST", `/api/connectors/payments/${p2Id}/resolve`, { decision: "approve" }),
    ]);
    assert.deepEqual([r1.status, r2.status].sort((a, b) => a - b), [200, 402]);
    assert.equal(payeeInvocations.length, 1);

    // 6. Replay already-settled -> 409 AlreadySettled; budget_increase requires human approval
    const winnerId = r1.status === 200 ? p1Id : p2Id;
    const replay = await apiJson(daemon.url, humanToken, "POST", `/api/connectors/payments/${winnerId}/resolve`, { decision: "approve" });
    assert.equal(replay.status, 409);
    assert.equal(replay.data.error, "AlreadySettled");
    assert.equal(payeeInvocations.length, 1);

    const botGlobalInc = await apiJson(daemon.url, botToken, "POST", "/api/connectors/payments/propose", {
      spaceId: "sp_pay", actionKind: "budget_increase", recipientOrTarget: "global", amountUsd: 200,
      amountDisplay: "Raise global daily cap to $200", recurrence: "none", budgetScope: "global", targetDailyLimitUsd: 200,
    });
    assert.equal(botGlobalInc.status, 403);
    const incProp = await apiJson(daemon.url, humanToken, "POST", "/api/connectors/payments/propose", {
      spaceId: "sp_pay", actionKind: "budget_increase", recipientOrTarget: "global", amountUsd: 200,
      amountDisplay: "Raise global daily cap to $200", recurrence: "none", budgetScope: "global", targetDailyLimitUsd: 200,
    });
    assert.equal(incProp.status, 202);
    const incApprove = await apiJson(daemon.url, humanToken, "POST", `/api/connectors/payments/${String((incProp.data.request as { id: string }).id)}/resolve`, { decision: "approve" });
    assert.equal(incApprove.status, 200);
    assert.equal((incApprove.data.budget as { globalDailyLimitUsd: number }).globalDailyLimitUsd, 200);

    // 7. Space Forget purges payment_approval_requests with 0 residual bytes in daemon.sqlite / WAL
    assert.equal((await apiJson(daemon.url, humanToken, "DELETE", "/api/spaces/sp_pay")).status, 200);
    assert.equal(new PaymentApprovalStore({ db: daemon.store.getDatabase() }).listRequests({ spaceId: "sp_pay" }).length, 0);
    assert.equal(fs.readFileSync(path.join(dataDir, "daemon.sqlite")).includes(Buffer.from("UniqueForgetPayeeMarker9911")), false);
    const walPath = path.join(dataDir, "daemon.sqlite-wal");
    if (fs.existsSync(walPath)) assert.equal(fs.readFileSync(walPath).includes(Buffer.from("UniqueForgetPayeeMarker9911")), false);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("W3C-5: Pre-upgrade atomic snapshot, retention <= 5, tamper rejection, auto-rollback on DB corruption & HTTP routes", async () => {
  const dataDir = makeTempDir("silan-w3c-upgrade-");
  const secretVal = "sk-live-UPGRADE_ROLLBACK_SECRET_VALUE_887766";

  try {
    const kernel = new Microkernel({ dir: dataDir, ballastBytes: 8192 });
    kernel.registerPort({ id: "human:lev", kind: "human", trusted: true, externalEgress: false, physicalCeiling: "pure_read", allowedProvenance: ["stated", "verified"] });
    const kekMgr = new KekManager({ dataDir });
    kekMgr.ensureCompartmentKek(kernel, "cmp_up");
    kernel.appendRecord({ id: "rec_up_1", compartment: "cmp_up", worldScope: "real", modality: "Is", provenance: "stated", portId: "human:lev", plaintext: "Pre-upgrade truth" });
    const vault = new CredentialVault({ secretsDir: kekMgr.secretsDir });
    vault.storeSecret({ name: "upgrade_test_key", spaceId: null, kind: "api_key", value: secretVal });
    const store = new DaemonStore({ dataDir });
    store.createSpace({ id: "sp_up", name: "Pre-Upgrade Space", status: "active", compartmentId: "cmp_up", mountedFolders: [], tags: ["v05"] }, 1);
    store.close(); vault.close(); kekMgr.close(); kernel.close();
    const artifactDir = path.join(dataDir, "artifacts", "cmp_up", "effects");
    fs.mkdirSync(artifactDir, { recursive: true });
    fs.writeFileSync(path.join(artifactDir, "eff_pre.enc.json"), JSON.stringify({ v: 1, tag: "pre-upgrade" }), "utf8");
    fs.writeFileSync(path.join(artifactDir, ".tmp-ignore.enc.json"), "ignore", "utf8");

    // 1. Retention <= 5 + no recursive .upgrade-snapshots + 0700/0600 modes
    let clock = 1_766_000_000_000;
    for (let i = 1; i <= 6; i += 1) {
      clock += 1000;
      createPreUpgradeSnapshot({ dataDir, fromVersion: "0.5.0", toVersion: `0.6.0-rc${i}`, snapshotId: `snap_${i}`, nowMs: () => clock });
    }
    const listed = listPreUpgradeSnapshots({ dataDir });
    assert.equal(listed.length, 5);
    assert.equal(listed.some((s) => s.snapshotId === "snap_1"), false);
    assert.equal(listed[0]!.manifest.entries.some((e) => e.relativePath === "artifacts/cmp_up/effects/eff_pre.enc.json" && e.kind === "artifact"), true);
    assert.equal(listed[0]!.manifest.entries.some((e) => e.relativePath.includes(".tmp-ignore")), false);
    for (const entry of listed[0]!.manifest.entries) assert.equal(entry.relativePath.includes(UPGRADE_SNAPSHOTS_DIR_NAME), false);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(path.join(dataDir, UPGRADE_SNAPSHOTS_DIR_NAME)).mode & 0o777, 0o700);
      assert.equal(fs.statSync(path.join(dataDir, UPGRADE_SNAPSHOTS_DIR_NAME, "snap_6", "manifest.json")).mode & 0o777, 0o600);
    }

    // 2. runUpgradeWithAutoRollback restores SQLite & secrets 100% after mid-upgrade DB corruption + throw
    const masterKeyBefore = fs.readFileSync(path.join(dataDir, "secrets", "master.key"));
    const outcome = await runUpgradeWithAutoRollback({
      dataDir, fromVersion: "0.5.5", toVersion: "0.6.0",
      applyUpgrade: async ({ dataDir: d }) => {
        fs.writeFileSync(path.join(d, "daemon.sqlite"), Buffer.from("CORRUPT_DB_BYTES_MID_UPGRADE"));
        fs.writeFileSync(path.join(d, "daemon.sqlite-wal"), Buffer.from("STALE_DIRTY_WAL"));
        fs.writeFileSync(path.join(d, "secrets", "master.key"), Buffer.alloc(32, 0xff));
        fs.writeFileSync(path.join(d, "secrets", "rogue-new.sec"), Buffer.from("rogue"));
        fs.writeFileSync(path.join(d, "artifacts", "cmp_up", "effects", "eff_pre.enc.json"), "MUTATED_ARTIFACT");
        fs.writeFileSync(path.join(d, "artifacts", "cmp_up", "effects", "eff_dangling.enc.json"), "DANGLING_ARTIFACT");
        throw new Error("SimulatedMigrationCrash");
      },
    });
    assert.equal(outcome.ok, false);
    assert.equal(outcome.rolledBack, true);
    assert.equal(outcome.error, "SimulatedMigrationCrash");
    assert.equal(fs.existsSync(path.join(dataDir, "daemon.sqlite-wal")), false);
    assert.equal(fs.existsSync(path.join(dataDir, "secrets", "rogue-new.sec")), false);
    assert.equal(fs.existsSync(path.join(dataDir, "artifacts", "cmp_up", "effects", "eff_dangling.enc.json")), false);
    assert.equal(fs.readFileSync(path.join(dataDir, "artifacts", "cmp_up", "effects", "eff_pre.enc.json"), "utf8"), JSON.stringify({ v: 1, tag: "pre-upgrade" }));
    assert.deepEqual(fs.readFileSync(path.join(dataDir, "secrets", "master.key")), masterKeyBefore);

    const restoredKernel = new Microkernel({ dir: dataDir, ballastBytes: 0 });
    const restoredStore = new DaemonStore({ dataDir });
    const restoredVault = new CredentialVault({ secretsDir: path.join(dataDir, "secrets") });
    try {
      assert.equal(restoredKernel.validateChain().valid, true);
      assert.equal(restoredStore.getSpace("sp_up")?.name, "Pre-Upgrade Space");
      assert.equal(restoredVault.listMetadata({ spaceId: null, includeGlobal: true }).some((m) => m.name === "upgrade_test_key"), true);
      const lease = await acquireEnvLease(restoredVault, { callerSpaceId: null, secretNames: ["upgrade_test_key"], allowGlobal: true, ttlMs: 10_000, purpose: "verify_rollback" });
      try { assert.equal(lease.getBuffer("upgrade_test_key").toString("utf8"), secretVal); } finally { lease.dispose(); }
    } finally {
      restoredVault.close(); restoredStore.close(); restoredKernel.close();
    }

    // 3. Tampered snapshot file fails verification and rollback fail-closed
    const snapFile = path.join(dataDir, UPGRADE_SNAPSHOTS_DIR_NAME, outcome.snapshotId, "files", "daemon.sqlite");
    fs.chmodSync(snapFile, 0o600);
    const origBytes = fs.readFileSync(snapFile);
    origBytes[0] ^= 0xff;
    fs.writeFileSync(snapFile, origBytes);
    assert.equal(verifyPreUpgradeSnapshot({ dataDir, snapshotId: outcome.snapshotId }).valid, false);
    assert.throws(() => rollbackToPreUpgradeSnapshot({ dataDir, snapshotId: outcome.snapshotId }), /integrity/i);

    // 4. HTTP routes enforce isUnrestrictedHuman, zero raw echo on invalid snapshotId, 422 on tamper & 200 on valid rollback
    const adminTok = "silan-w3c-up-admin-0123456789abcdef";
    const scopedTok = "silan-w3c-up-scoped-0123456789abcdef";
    const daemon = await createDaemon({
      dataDir, port: 0,
      authenticator: (req) => {
        if (req.authorization === `Bearer ${adminTok}`) return { ok: true, principal: "owner", isHuman: true };
        if (req.authorization === `Bearer ${scopedTok}`) return { ok: true, principal: "scoped", isHuman: true, spaceId: "sp_up" };
        return { ok: false };
      },
    });
    try {
      assert.equal((await apiJson(daemon.url, scopedTok, "GET", "/api/system/upgrade-snapshots")).status, 403);
      assert.equal((await apiJson(daemon.url, scopedTok, "POST", "/api/system/upgrade-snapshots", { toVersion: "0.6.1" })).status, 403);
      assert.equal((await apiJson(daemon.url, adminTok, "POST", "/api/system/upgrade-snapshots", { fromVersion: "0.5.5", toVersion: "0.6.1", snapshotId: "http_snap_1" })).status, 201);
      const listRes = await apiJson(daemon.url, adminTok, "GET", "/api/system/upgrade-snapshots");
      assert.equal(listRes.status, 200);
      assert.ok((listRes.data.snapshots as Array<{ snapshotId: string }>).some((s) => s.snapshotId === "http_snap_1"));

      const badId = "bad!snap@echo_probe_777";
      const badRb = await apiJson(daemon.url, adminTok, "POST", `/api/system/upgrade-snapshots/${badId}/rollback`, {});
      assert.equal(badRb.status, 400);
      assert.equal(badRb.data.error, "InvalidSnapshotId");
      assert.equal(badRb.rawText.includes(badId), false);
      assert.equal((await apiJson(daemon.url, adminTok, "POST", `/api/system/upgrade-snapshots/${outcome.snapshotId}/rollback`, {})).status, 422);
      const okRb = await apiJson(daemon.url, adminTok, "POST", "/api/system/upgrade-snapshots/http_snap_1/rollback", {});
      assert.equal(okRb.status, 200);
      assert.equal(okRb.data.ok, true);
      assert.equal(okRb.data.staged, true);
      assert.equal(okRb.data.restartRequired, true);
      assert.equal(okRb.data.snapshotId, "http_snap_1");
      assert.ok(((okRb.data.rollback as { verifiedChecksums: number }).verifiedChecksums) >= 4);
      const pendingPath = path.join(dataDir, UPGRADE_SNAPSHOTS_DIR_NAME, PENDING_ROLLBACK_FILE_NAME);
      assert.equal(fs.existsSync(pendingPath), true);
      if (process.platform !== "win32") assert.equal(fs.statSync(pendingPath).mode & 0o777, 0o600);
    } finally {
      await daemon.close();
    }

    // 5. Offline startup hook applies staged rollback, removes dangling post-snapshot artifact & clears marker; corrupt marker fails closed
    const postArtifact = path.join(dataDir, "artifacts", "cmp_up", "effects", "post_stage_dangling.enc.json");
    fs.writeFileSync(postArtifact, "POST_STAGE_ARTIFACT", "utf8");
    const applied = await applyPendingUpgradeRollbackIfPresent(dataDir);
    assert.equal(applied.applied, true);
    assert.equal(applied.snapshotId, "http_snap_1");
    assert.equal(applied.result?.removedExtraArtifactFiles, 1);
    assert.equal(fs.existsSync(postArtifact), false);
    assert.equal((await applyPendingUpgradeRollbackIfPresent(dataDir)).applied, false);

    fs.writeFileSync(path.join(dataDir, UPGRADE_SNAPSHOTS_DIR_NAME, PENDING_ROLLBACK_FILE_NAME), "{corrupt", "utf8");
    await assert.rejects(() => applyPendingUpgradeRollbackIfPresent(dataDir), /corrupt_pending_rollback|corrupted/i);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
