import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { createDaemon, type DaemonAuthContext } from "../apps/daemon/src/index.ts";
import { createS2ToolBackend, mintSpaceS2Cap } from "../apps/daemon/src/s2/tool-backend.ts";
import { extractGlobalOptions, parseArgv } from "../apps/cli/src/argv.ts";
import { DaemonClient } from "../apps/cli/src/client.ts";
import { ASR_UNCONFIGURED_GUIDANCE, handleAudioMemoCommand } from "../apps/cli/src/commands-v03-sovereignty.ts";
import { AsrUnconfiguredError, AudioMemoPort, createConfiguredAsrProvider, WhisperCppAsrProvider } from "../packages/ports/src/audio/index.ts";
import { parseXlsxAttachment, writeXlsxWorkbook } from "../packages/ports/src/model/index.ts";
import { CredentialVault, OutputRedactor } from "../packages/secrets/src/index.ts";

const HUMAN_TOK = "silan_w5b_human_token_0123456789abcdef";
const makeTempDir = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const humanAuth = (req: { authorization?: string }): DaemonAuthContext =>
  req.authorization === `Bearer ${HUMAN_TOK}` ? { ok: true, principal: "lev", isHuman: true } : { ok: false };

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

function buildMinimalWav(payloadBytes = 64): Buffer {
  const buf = Buffer.alloc(44 + payloadBytes, 0);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + payloadBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16_000, 24);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(payloadBytes, 40);
  return buf;
}

async function apiJson(baseUrl: string, method: string, urlPath: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { authorization: `Bearer ${HUMAN_TOK}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {}, text };
}

test("F-01.05: S2 mounted PDF/XLSX native read, path/secrets/symlink/firewall guards, reversible .xlsx write & 1-click undo", async () => {
  const dataDir = makeTempDir("silan-w5b-f0105-data-");
  const mountDir = makeTempDir("silan-w5b-f0105-mount-");
  const outsideDir = makeTempDir("silan-w5b-f0105-out-");
  const daemon = await createDaemon({ dataDir, port: 0, authenticator: humanAuth });

  try {
    assert.equal((await apiJson(daemon.url, "POST", "/api/spaces", { id: "spc_office", name: "Office", mountedFolders: [mountDir] })).status, 201);
    const space = daemon.store.getSpace("spc_office")!;

    const cnHex = encodeUtf16BeHex("季度预算核定：总计 12800 元");
    fs.writeFileSync(path.join(mountDir, "report.pdf"), buildFlatePdf(Buffer.from(`BT\n(Q4 Office Budget) Tj\n<${cnHex}> Tj\nET`, "latin1")));
    const imgData = zlib.deflateSync(Buffer.alloc(128, 0xbb));
    fs.writeFileSync(
      path.join(mountDir, "scanned.pdf"),
      Buffer.concat([Buffer.from(`%PDF-1.7\n2 0 obj << /Subtype /Image /Filter /FlateDecode /Length ${imgData.byteLength} >>\nstream\n`, "latin1"), imgData, Buffer.from("\nendstream\nendobj\n%%EOF", "latin1")]),
    );
    const origXlsxPath = path.join(mountDir, "budget.xlsx");
    const origXlsxBytes = writeXlsxWorkbook({
      sheets: [{ name: "Budget", rows: [["Item", "Cost", "Approved"], ["Server", 1200, true], ["Design", 800, false]] }],
    });
    fs.writeFileSync(origXlsxPath, origXlsxBytes);
    fs.writeFileSync(path.join(outsideDir, "escape.pdf"), buildFlatePdf(Buffer.from("BT (OUTSIDE) Tj ET", "latin1")));
    fs.writeFileSync(path.join(daemon.kekManager.secretsDir, "secret.pdf"), buildFlatePdf(Buffer.from("BT (SECRET) Tj ET", "latin1")));
    fs.symlinkSync(path.join(outsideDir, "escape.pdf"), path.join(mountDir, "link-escape.pdf"));

    const s2Deps = {
      ...daemon,
      dataDir,
      daemonHost: daemon.host,
      getDaemonPort: () => daemon.port,
      prestateBudgetBytes: 1024 * 1024,
      getRedactorForAuth: () => daemon.redactor,
      getRedactorForSpace: () => daemon.redactor,
      getLeakFirewallForAuth: () => daemon.leakFirewall,
      getLeakFirewallForSpace: () => daemon.leakFirewall,
      getScannerForSpace: () => daemon.scanner,
      nowMs: () => Date.now(),
    } as unknown as Parameters<typeof createS2ToolBackend>[0]["deps"];
    const backend = createS2ToolBackend({
      deps: s2Deps,
      auth: { ok: true, principal: "lev", isHuman: true },
      space, actorId: "human:lev", runId: "run_w5b_office",
    });
    const cap = mintSpaceS2Cap({
      deps: s2Deps,
      spaceId: space.id, compartmentId: space.compartmentId, subject: "human:lev",
      allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true,
    });
    const invCtx = { signal: new AbortController().signal, stepIndex: 1, callId: "c_office", cap };

    // 1. Native compressed PDF + scanned PDF honest metadata + .xlsx table read
    const pdfRead = (await backend.docReadWindow({ targetKind: "file", path: "report.pdf", startLine: 1, maxLines: 50 }, invCtx)) as {
      documentKind: string; content: string; metadata: { extracted: boolean; hasCompressedStreams: boolean };
    };
    assert.equal(pdfRead.documentKind, "pdf");
    assert.equal(pdfRead.metadata.extracted, true);
    assert.equal(pdfRead.metadata.hasCompressedStreams, true);
    assert.ok(pdfRead.content.includes("Q4 Office Budget") && pdfRead.content.includes("季度预算核定：总计 12800 元"));

    const scanRead = (await backend.docReadWindow({ targetKind: "file", path: "scanned.pdf", startLine: 1, maxLines: 20 }, invCtx)) as {
      content: string; metadata: { extracted: boolean; isScannedImageOnly: boolean; requiresExternalExtractor: boolean };
    };
    assert.equal(scanRead.metadata.extracted, false);
    assert.equal(scanRead.metadata.isScannedImageOnly, true);
    assert.equal(scanRead.metadata.requiresExternalExtractor, true);

    const xlsxRead = (await backend.docReadWindow({ targetKind: "file", path: "budget.xlsx", startLine: 1, maxLines: 50 }, invCtx)) as {
      documentKind: string; sha256: string; content: string; metadata: { sheetNames: string[] };
    };
    assert.equal(xlsxRead.documentKind, "xlsx");
    assert.deepEqual(xlsxRead.metadata.sheetNames, ["Budget"]);
    assert.ok(xlsxRead.content.includes("Server") && xlsxRead.content.includes("1200"));

    // 2. Hard security guards: traversal, outside mount, secretsDir, symlink escape & real OutboundLeakFirewall
    await assert.rejects(() => backend.docReadWindow({ targetKind: "file", path: "../escape.pdf", startLine: 1, maxLines: 10 }, invCtx), /PathTraversalDenied|PathOutsideMount/);
    await assert.rejects(() => backend.docReadWindow({ targetKind: "file", path: path.join(outsideDir, "escape.pdf"), startLine: 1, maxLines: 10 }, invCtx), /PathOutsideMountDenied/);
    await assert.rejects(() => backend.docReadWindow({ targetKind: "file", path: path.join(daemon.kekManager.secretsDir, "secret.pdf"), startLine: 1, maxLines: 10 }, invCtx), /SensitivePathDenied|PathOutsideMountDenied/);
    await assert.rejects(() => backend.docReadWindow({ targetKind: "file", path: "link-escape.pdf", startLine: 1, maxLines: 10 }, invCtx), /SymlinkEscapeDenied/);

    await assert.rejects(
      () => backend.spreadsheetWrite!({
        path: "budget.xlsx", summary: "Leak secret cell", createParents: true,
        operations: [{ op: "set_cells", sheet: "Budget", cells: [{ cell: "A2", value: "sk-ant-api03-SECRETLEAKBLOCKED1234567890abcdefghijklmnop" }] }],
      }, invCtx),
      /SecretLeakBlocked/,
    );
    assert.equal(Buffer.compare(fs.readFileSync(origXlsxPath), origXlsxBytes), 0);

    // 3. Revise existing .xlsx via S2 batch saga -> approve -> verify cells -> 1-click undo restores exact original bytes
    const revStage = await backend.spreadsheetWrite!({
      path: "budget.xlsx", summary: "Update Server cost & add QA row", createParents: true,
      expectedPreState: { existed: true, sha256: xlsxRead.sha256 },
      operations: [
        { op: "set_cells", sheet: "Budget", cells: [{ cell: "B2", value: 1550.5 }, { cell: "C3", value: true }] },
        { op: "append_rows", sheet: "Budget", rows: [["QA Audit", 450, "=SUM(B2:B3)"]] },
      ],
    }, invCtx);
    assert.equal(revStage.status, "suspended");
    const revApprove = await apiJson(daemon.url, "POST", `/api/spaces/${space.id}/s2/fibers/${revStage.fiberId}/resume`, { approved: true });
    assert.equal(revApprove.status, 200);
    assert.equal(revApprove.json.status, "committed");

    const reread = parseXlsxAttachment({ data: fs.readFileSync(origXlsxPath), filename: "budget.xlsx" });
    assert.equal(reread.sheets[0]!.rawRows[1]![1], 1550.5);
    assert.equal(reread.sheets[0]!.rawRows[2]![2], true);
    assert.equal(reread.sheets[0]!.rawRows[3]![1], 450);
    assert.equal(reread.sheets[0]!.rawRows[3]![2], "'=SUM(B2:B3)");

    const undoRev = await apiJson(daemon.url, "POST", `/api/spaces/${space.id}/s2/batches/${revStage.batchId}/undo`);
    assert.equal(undoRev.json.status, "undone");
    assert.equal(Buffer.compare(fs.readFileSync(origXlsxPath), origXlsxBytes), 0);

    // 4. Create new .xlsx -> undo deletes it; external manual edit conflict preserves user bytes
    const createStage = await backend.spreadsheetWrite!({
      path: "new-plan.xlsx", summary: "Create Q1 plan", createParents: true,
      sheets: [{ name: "Plan", rows: [["Task", "Hours"], ["Launch", 12]] }],
    }, invCtx);
    assert.equal((await apiJson(daemon.url, "POST", `/api/spaces/${space.id}/s2/fibers/${createStage.fiberId}/resume`, { approved: true })).status, 200);
    const newPath = path.join(mountDir, "new-plan.xlsx");
    assert.equal(fs.existsSync(newPath), true);
    assert.equal((await apiJson(daemon.url, "POST", `/api/spaces/${space.id}/s2/batches/${createStage.batchId}/undo`)).json.status, "undone");
    assert.equal(fs.existsSync(newPath), false);

    const conflictStage = await backend.spreadsheetWrite!({
      path: "budget.xlsx", summary: "Bump Design cost", createParents: true,
      operations: [{ op: "set_cells", cells: [{ cell: "B3", value: 999 }] }],
    }, invCtx);
    assert.equal((await apiJson(daemon.url, "POST", `/api/spaces/${space.id}/s2/fibers/${conflictStage.fiberId}/resume`, { approved: true })).status, 200);
    const manualBytes = writeXlsxWorkbook({ sheets: [{ name: "Budget", rows: [["Item", "Cost"], ["ManualEdit", 7777]] }] });
    fs.writeFileSync(origXlsxPath, manualBytes);
    const undoConflict = await apiJson(daemon.url, "POST", `/api/spaces/${space.id}/s2/batches/${conflictStage.batchId}/undo`);
    assert.equal(undoConflict.json.status, "undo_partial_conflict");
    assert.equal(Buffer.compare(fs.readFileSync(origXlsxPath), manualBytes), 0);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("F-03.02: Honest unconfigured ASR, Vault-backed OpenAI adapter, safe whisper.cpp execFile cleanup & full voice-to-minutes loop", async () => {
  const tmpRoot = makeTempDir("silan-w5b-asr-");
  const vault = new CredentialVault({ dataDir: path.join(tmpRoot, "vault") });
  const wavBytes = buildMinimalWav(96);
  const vaultApiKey = "sk-asr-vault-live-9876543210abcdef";
  let seenAuth = "";
  let seenMultipart = "";

  const asrServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seenAuth = String(req.headers.authorization ?? "");
      seenMultipart = Buffer.concat(chunks).toString("latin1");
      if (req.url === "/v1/audio/transcriptions") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          text: "嗯，那个那个，我们最终决定采用本地优先架构。然后呢，我明天发给你上线清单。Alice will send the vendor quote by Friday.",
          duration: 8.4, language: "zh",
        }));
        return;
      }
      res.writeHead(500, { "content-type": "text/plain" });
      res.end(`upstream failed for key ${vaultApiKey}`);
    });
  });
  await new Promise<void>((r) => asrServer.listen(0, "127.0.0.1", r));
  const asrPort = (asrServer.address() as AddressInfo).port;

  let unconfDaemon: Awaited<ReturnType<typeof createDaemon>> | null = null;
  let liveDaemon: Awaited<ReturnType<typeof createDaemon>> | null = null;
  try {
    // 1. Unconfigured factory returns undefined -> AudioMemoPort & CLI honestly report asr_unconfigured
    assert.equal(createConfiguredAsrProvider({ env: {}, vault }), undefined);
    const unconfPort = new AudioMemoPort({ provider: createConfiguredAsrProvider({ env: {}, vault }) ?? null });
    await assert.rejects(
      () => unconfPort.transcribeAndDistill({ audio: wavBytes, mimeType: "audio/wav" }),
      (err: unknown) => err instanceof AsrUnconfiguredError && err.code === "asr_unconfigured",
    );

    // 2. OpenAiCompatibleAsrProvider dynamically resolves key from real CredentialVault
    vault.storeSecret({ name: "openai_asr_api_key", spaceId: null, kind: "api_key", value: vaultApiKey });
    const openAiProvider = createConfiguredAsrProvider({
      provider: "openai", vault, env: {},
      openai: { baseUrl: `http://127.0.0.1:${asrPort}/v1`, model: "whisper-1", timeoutMs: 5_000 },
    });
    assert.ok(openAiProvider && openAiProvider.isConfigured());
    const directRes = await openAiProvider.transcribe({ audio: wavBytes, mimeType: "audio/wav", locale: "zh-CN" });
    assert.equal(seenAuth, `Bearer ${vaultApiKey}`);
    assert.ok(seenMultipart.includes('name="model"') && seenMultipart.includes("whisper-1"));
    assert.equal(directRes.durationMs, 8400);
    assert.ok(directRes.transcript.includes("本地优先架构"));

    // 3. WhisperCppAsrProvider safe execFile invocation + guaranteed temp-dir cleanup
    const binPath = path.join(tmpRoot, "whisper-stub.sh");
    const modelPath = path.join(tmpRoot, "ggml-tiny.bin");
    const observedTmpPathFile = path.join(tmpRoot, "observed-tmp.txt");
    fs.writeFileSync(modelPath, Buffer.from("FAKE_MODEL_WEIGHTS"));
    fs.writeFileSync(
      binPath,
      [
        "#!/bin/sh",
        'out_prefix=""; while [ "$#" -gt 0 ]; do if [ "$1" = "-of" ]; then shift; out_prefix="$1"; fi; shift; done',
        `printf "%s" "$(dirname "$out_prefix")" > "${observedTmpPathFile}"`,
        'printf "[00:00:00.000 --> 00:00:03.000] 会议决议：下周二发布版本。我周五前发给你测试报告。\\n" > "${out_prefix}.txt"',
      ].join("\n"),
      { mode: 0o700 },
    );
    const wcpp = new WhisperCppAsrProvider({ binaryPath: binPath, modelPath, language: "zh", timeoutMs: 5_000 });
    assert.equal(wcpp.isConfigured(), true);
    const wcppRes = await wcpp.transcribe({ audio: wavBytes, mimeType: "audio/wav", locale: "zh-CN" });
    assert.equal(wcppRes.transcript, "会议决议：下周二发布版本。我周五前发给你测试报告。");
    const usedTmpDir = fs.readFileSync(observedTmpPathFile, "utf8").trim();
    assert.ok(usedTmpDir.includes("silan-asr-wcpp-") && !fs.existsSync(usedTmpDir));

    // 4. Full daemon route + CLI voice-to-minutes loop (unconfigured guidance + Living Note + bidirectional commitments + leak block)
    const wavFile = path.join(tmpRoot, "standup.wav");
    fs.writeFileSync(wavFile, wavBytes);
    const makeCliCtx = (baseUrl: string, args: string[]) => {
      const parsed = parseArgv(args);
      return {
        parsed, globalOpts: extractGlobalOptions(parsed, {}, { baseUrl }),
        deps: { baseUrl, authToken: HUMAN_TOK }, redactor: new OutputRedactor(),
        getClient: () => new DaemonClient({ baseUrl, token: HUMAN_TOK }), emit: () => {},
      };
    };

    unconfDaemon = await createDaemon({ dataDir: path.join(tmpRoot, "d-unconf"), port: 0, authenticator: humanAuth });
    assert.equal((await apiJson(unconfDaemon.url, "POST", "/api/spaces", { id: "spc_u", name: "Unconf" })).status, 201);
    await assert.rejects(
      () => handleAudioMemoCommand(makeCliCtx(unconfDaemon!.url, ["audio", "memo", wavFile, "--space", "spc_u"]), ["memo", wavFile]),
      (err: unknown) => err instanceof Error && err.message === ASR_UNCONFIGURED_GUIDANCE,
    );

    liveDaemon = await createDaemon({ dataDir: path.join(tmpRoot, "d-live"), port: 0, asrProvider: openAiProvider, authenticator: humanAuth });
    assert.equal((await apiJson(liveDaemon.url, "POST", "/api/spaces", { id: "spc_voice", name: "Voice Space" })).status, 201);

    const cliOut = await handleAudioMemoCommand(
      makeCliCtx(liveDaemon.url, ["audio", "memo", wavFile, "--space", "spc_voice", "--locale", "zh-CN", "--title", "架构评审语音纪要"]),
      ["memo", wavFile],
    );
    const payload = cliOut.data as {
      transcript: string; cleanedText: string; decisions: Array<{ summary: string }>; noteId: string | null;
      commitments: Array<{ id: string; direction: string; sourceRef?: string }>;
    };
    assert.ok(payload.noteId);
    assert.equal(payload.cleanedText.includes("那个那个"), false);
    assert.ok(payload.decisions.length >= 1);
    assert.ok(payload.commitments.some((c) => c.direction === "owed_by_me"));
    assert.ok(payload.commitments.some((c) => c.direction === "owed_to_me"));
    assert.ok(payload.commitments.every((c) => c.sourceRef === `note:${payload.noteId}`));
    assert.ok(liveDaemon.noteStore.getNote(payload.noteId!) !== null);
    assert.equal(liveDaemon.commitmentStore.listCommitments({ spaceId: "spc_voice" }).length, payload.commitments.length);
    assert.ok(cliOut.text.includes(payload.noteId!) && cliOut.text.includes("owed_by_me") && cliOut.text.includes("owed_to_me"));

    // Secret-bearing transcript blocked by inspectSensitiveWritePayload with 0 persisted note/commitment
    liveDaemon.audioPort.setProvider({
      name: "secret-echo-stub", isConfigured: () => true,
      transcribe: async () => ({ transcript: "决定保存密钥 sk-ant-api03-SECRETTOKEN1234567890abcdefghijklmnopqrstuv" }),
    });
    const blocked = await apiJson(liveDaemon.url, "POST", "/api/spaces/spc_voice/audio/memo", {
      audioBase64: wavBytes.toString("base64"), mimeType: "audio/wav",
    });
    assert.equal(blocked.status, 400);
    assert.equal(blocked.json.error, "SecretPasteBlocked");
    assert.equal(liveDaemon.noteStore.listNotes({ spaceId: "spc_voice" }).length, 1);
  } finally {
    if (liveDaemon) await liveDaemon.close();
    if (unconfDaemon) await unconfDaemon.close();
    vault.close();
    await new Promise<void>((r) => asrServer.close(() => r()));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
