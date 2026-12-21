import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createModels, fauxAssistantMessage as msg, fauxProvider, fauxText as txt, fauxToolCall as tc, getCurrentSystemPrompt, type Context, type SystemMessage } from "@earendil-works/pi-ai";
import { runS2ExecutionLoop, S2_CHECKPOINT_MARKER, type S2ToolBackend } from "../../packages/cognition/src/index.ts";
import { S2SoftHarnessPolicySchema } from "../../packages/contracts/src/index.ts";
import { createDaemon } from "../../apps/daemon/src/index.ts";

export type BenchmarkDomainKey = "writer" | "shop_owner" | "developer" | "resilience";
export interface BenchmarkTaskResult { id: string; domain: BenchmarkDomainKey; title: string; passed: boolean; arithmeticVerified?: boolean; detail: string; }
export const sha256 = (text: string): string => crypto.createHash("sha256").update(text, "utf8").digest("hex");

export async function apiJson(
  baseUrl: string, token: string, method: string, urlPath: string, body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  try { return { status: res.status, json: (text ? JSON.parse(text) : {}) as Record<string, unknown> }; }
  catch { return { status: res.status, json: { raw: text } }; }
}

export function extractLastToolJson(ctx: Context): Record<string, unknown> {
  for (let i = ctx.messages.length - 1; i >= 0; i--) {
    const m = ctx.messages[i]!;
    if (m.role !== "toolResult") continue;
    const raw = Array.isArray(m.content) ? m.content.map((b) => ("text" in b ? b.text : "")).join("") : String(m.content);
    try { return JSON.parse(raw) as Record<string, unknown>; } catch { return { raw }; }
  }
  return {};
}

export function parseSseFrames(raw: string): Array<{ event: string; data: Record<string, unknown> }> {
  const frames: Array<{ event: string; data: Record<string, unknown> }> = [];
  for (const chunk of raw.split("\n\n")) {
    let event = "", dataStr = "";
    for (const line of chunk.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
    }
    if (!event || !dataStr) continue;
    try { frames.push({ event, data: JSON.parse(dataStr) as Record<string, unknown> }); }
    catch { frames.push({ event, data: { raw: dataStr } }); }
  }
  return frames;
}

export async function openSseAndReadMetaRunId(
  res: Response,
): Promise<{ runId: string; readRest: () => Promise<Array<{ event: string; data: Record<string, unknown> }>> }> {
  const runSse = async (res: Response) => {
    assert.equal(res.status, 200, `Expected SSE 200, got ${res.status}`);
    const reader = res.body!.getReader(), dec = new TextDecoder();
    const allFrames: Array<{ event: string; data: Record<string, unknown> }> = [];
    let buf = "", runId = "";
    const flush = () => {
      for (let idx = buf.indexOf("\n\n"); idx !== -1; idx = buf.indexOf("\n\n")) {
        const block = buf.slice(0, idx); buf = buf.slice(idx + 2);
        for (const f of parseSseFrames(`${block}\n\n`)) { allFrames.push(f); if (f.event === "meta" && typeof f.data.runId === "string") runId = f.data.runId; }
      }
    };
    while (!runId) { const r = await reader.read(); if (r.done) break; buf += dec.decode(r.value, { stream: true }); flush(); }
    assert.ok(runId, "SSE meta frame MUST include runId");
    return {
      runId,
      async readRest() {
        for (let r = await reader.read(); !r.done; r = await reader.read()) { buf += dec.decode(r.value, { stream: true }); flush(); }
        if (buf.trim()) flush();
        return allFrames;
      },
    };
  };
  return runSse(res);
}

export function generateTenMbLedgerCsv(filePath: string): {
  bytes: number; rows: number; revCents: number; costCents: number; netCents: number;
} {
  const rows = 210_000;
  let revCents = 0, costCents = 0;
  const fd = fs.openSync(filePath, "w");
  try {
    fs.writeSync(fd, "id,qty,unit_price_cents,unit_cost_cents,memo\n");
    const chunk: string[] = [];
    for (let i = 0; i < rows; i++) {
      const qty = (i % 7) + 1, up = 100 + (i % 97) * 5, uc = 40 + (i % 53) * 3;
      revCents += qty * up; costCents += qty * uc;
      chunk.push(`T${String(i).padStart(7, "0")},${qty},${up},${uc},ledger_entry_verified_record_pad\n`);
      if (chunk.length === 10_000) { fs.writeSync(fd, chunk.join("")); chunk.length = 0; }
    }
    if (chunk.length > 0) fs.writeSync(fd, chunk.join(""));
  } finally { fs.closeSync(fd); }
  const bytes = fs.statSync(filePath).size;
  assert.ok(bytes >= 10 * 1024 * 1024, `Expected >= 10MB CSV, got ${bytes}`);
  return { bytes, rows, revCents, costCents, netCents: revCents - costCents };
}

const defer = (): { promise: Promise<void>; resolve: () => void } => {
  let resolve!: () => void;
  return { promise: new Promise<void>((r) => { resolve = r; }), resolve };
};

/** Deterministic 8-task S2 Resilience & Hot-Reload Suite (`R1..R8`, Wave S2-W4). */
export async function runS2ResilienceSuite(): Promise<BenchmarkTaskResult[]> {
  const mkTmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
  const dataDir = mkTmp("silan-s2-res-data-"), mainDir = mkTmp("silan-s2-res-main-");
  const csvDir = mkTmp("silan-s2-res-csv-"), devDir = mkTmp("silan-s2-res-dev-");
  const tempDirs = [dataDir, mainDir, csvDir, devDir];

  fs.writeFileSync(path.join(mainDir, "r2.txt"), "alpha line 1\nbeta line 2\n", "utf8");
  fs.writeFileSync(path.join(mainDir, "r4_big.txt"), "ROW_DATA ".repeat(500), "utf8");
  fs.writeFileSync(path.join(devDir, "calc.mjs"), "export function addTax(a, b) { return a - b; }\n", "utf8");
  fs.writeFileSync(path.join(devDir, "helper.mjs"), 'export const VERSION = "v0";\n', "utf8");
  fs.writeFileSync(path.join(devDir, "calc.test.mjs"), "import assert from 'node:assert/strict'; import { addTax } from './calc.mjs'; import { VERSION } from './helper.mjs'; assert.equal(addTax(10, 5), 15); assert.equal(VERSION, 'v1'); console.log('R5_VERIFY_OK');\n", "utf8");

  const faux = fauxProvider({
    api: "openai-responses", provider: "faux-res", tokensPerSecond: 1_000_000,
    models: [{ id: "s2-res", name: "s2-res", contextWindow: 128_000, maxTokens: 4096, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 } }],
  });
  const models = createModels(); models.setProvider(faux.provider);
  const daemon = await createDaemon({ dataDir, port: 0, models, defaultModel: { provider: "faux-res", modelId: "s2-res" }, disableExternalHarnesses: true, watchS2Assets: false });
  const tok = daemon.authToken!;
  const results: BenchmarkTaskResult[] = [];
  const api = (method: string, urlPath: string, body?: unknown) => apiJson(daemon.url, tok, method, urlPath, body);
  const turn = (spaceId: string, prompt: string, extra?: Record<string, unknown>) => api("POST", "/api/runtime/turn", { spaceId, prompt, explicitWeight: "heavyweight", ...extra });
  const sseTurn = (spaceId: string, prompt: string, extra?: Record<string, unknown>) =>
    fetch(`${daemon.url}/api/runtime/turn`, { method: "POST", headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" }, body: JSON.stringify({ spaceId, prompt, explicitWeight: "heavyweight", stream: true, ...extra }) });
  const toolUse = (...calls: ReturnType<typeof tc>[]) => msg(calls, { stopReason: "toolUse" });
  const runTask = async (id: string, title: string, fn: () => Promise<{ passed: boolean; detail: string }>) => {
    try { results.push({ id, domain: "resilience", title, ...(await fn()) }); }
    catch (err) { results.push({ id, domain: "resilience", title, passed: false, detail: err instanceof Error ? err.message : String(err) }); }
  };

  try {
    const spMain = (await api("POST", "/api/spaces", { name: "Resilience Main", mountedFolders: [mainDir] })).json.space as { id: string; compartmentId: string };
    const spCsv = (await api("POST", "/api/spaces", { name: "Resilience CSV", mountedFolders: [csvDir] })).json.space as { id: string };
    const spDev = (await api("POST", "/api/spaces", {
      name: "Resilience Dev", mountedFolders: [devDir],
      capabilities: { verificationRecipes: [{ id: "r5_unit", label: "R5 Unit", kind: "sandbox_command", commandArgv: [fs.realpathSync(process.execPath), path.join(devDir, "calc.test.mjs")], requireHardSandbox: true, timeoutMs: 8000 }] },
    })).json.space as { id: string };

    for (const cli of ["codex", "claude", "pi", "acp"]) {
      assert.equal((await api("POST", "/api/runtime/turn", { spaceId: spMain.id, prompt: "probe", harness: cli })).status, 501);
    }

    // R1: stopReason === "length" truncated tool-call defense + clean recovery
    await runTask("R1", "Truncated tool-call defense + recovery", async () => {
      let sawTruncErr = false;
      faux.setResponses([
        () => msg([tc("files_patch_batch", { summary: "half", files: [{ path: "r1_never.txt", newContent: "BAD", expectedPreState: { existed: false, sha256: null } }], notes: [] }, { id: "r1_0" })], { stopReason: "length" }),
        (ctx) => { sawTruncErr = JSON.stringify(ctx.messages).includes("TruncatedToolCallOutputLimit"); return msg([txt("Recovered cleanly after truncation.")]); },
      ]);
      const res = await sseTurn(spMain.id, "Patch file safely");
      const frames = parseSseFrames(await res.text());
      const starts = frames.filter((f) => f.event === "tool_start"), ends = frames.filter((f) => f.event === "tool_end");
      const done = frames.find((f) => f.event === "done");
      const batches = (await api("GET", `/api/spaces/${spMain.id}/s2/batches`)).json.batches as unknown[];
      const execCalls = ((done?.data.modelResult as { toolCalls?: unknown[] } | undefined)?.toolCalls ?? []).length;
      const ok = res.status === 200 && sawTruncErr && starts.length === 1 && ends.length === 1 && ends[0]!.data.status === "error"
        && batches.length === 0 && !fs.existsSync(path.join(mainDir, "r1_never.txt")) && execCalls === 0 && String(done?.data.replyText ?? "").includes("Recovered cleanly");
      return { passed: ok, detail: `starts=${starts.length},errEnd=${String(ends[0]?.data.status)},batches=${batches.length}` };
    });

    // R2: Mid-run Step-2 soft Steering + Follow-Up over live SSE (zero aborts)
    await runTask("R2", "Mid-run Steering + Follow-Up over SSE", async () => {
      const seen: Context[] = [];
      const s1Ready = defer(), s1Gate = defer();
      faux.setResponses([
        (ctx) => { seen.push(ctx); return toolUse(tc("doc_catalog", {}, { id: "r2_0" })); },
        async (ctx) => { seen.push(ctx); s1Ready.resolve(); await s1Gate.promise; return toolUse(tc("doc_read_window", { targetKind: "file", path: "r2.txt" }, { id: "r2_1" })); },
        (ctx) => { seen.push(ctx); return msg([txt("Steered response.")]); },
        (ctx) => { seen.push(ctx); return msg([txt("Follow-up complete.")]); },
      ]);
      const sse = await openSseAndReadMetaRunId(await sseTurn(spMain.id, "Inspect workspace files"));
      await s1Ready.promise;
      const st = await api("POST", `/api/spaces/${spMain.id}/s2/runs/${sse.runId}/steer`, { message: "Switch to concise bullets" });
      const fu = await api("POST", `/api/spaces/${spMain.id}/s2/runs/${sse.runId}/follow-up`, { message: "Append final sign-off" });
      s1Gate.resolve();
      const frames = await sse.readRest();
      const done = frames.find((f) => f.event === "done");
      const tr = (done?.data.s2Trace ?? {}) as { steeringDeliveredCount?: number; followUpsDeliveredCount?: number };
      const sawSteer = frames.some((f) => f.event === "s2_status" && f.data.kind === "steering");
      const sawFup = frames.some((f) => f.event === "s2_status" && f.data.kind === "followup");
      const paired = seen.length === 4 && seen[2]!.messages.at(-1)?.role === "user" && seen[2]!.messages.at(-2)?.role === "toolResult";
      const ok = st.status === 202 && fu.status === 202 && sawSteer && sawFup && frames.every((f) => f.event !== "error")
        && paired && tr.steeringDeliveredCount === 1 && tr.followUpsDeliveredCount === 1 && done?.data.replyText === "Follow-up complete.";
      return { passed: ok, detail: `runId=${sse.runId.slice(0, 12)},steer=${tr.steeringDeliveredCount},fup=${tr.followUpsDeliveredCount}` };
    });

    // R3: Step-5 transient 503 + ECONNRESET single-step auto-retry preserving steps 1..4
    await runTask("R3", "Step-5 503+ECONNRESET single-step retry", async () => {
      assert.equal((await api("PUT", "/api/settings/s2-policy", { schemaVersion: 1, retry: { enabled: true, maxRetries: 3, baseDelayMs: 100, maxDelayMs: 250, jitterRatio: 0 } })).status, 200);
      faux.setResponses([
        () => toolUse(tc("doc_catalog", {}, { id: "r3_0" })),
        () => toolUse(tc("doc_read_window", { targetKind: "file", path: "r2.txt" }, { id: "r3_1" })),
        () => toolUse(tc("doc_search", { query: "alpha", sources: ["files"] }, { id: "r3_2" })),
        () => toolUse(tc("doc_catalog", {}, { id: "r3_3" })),
        () => msg([], { stopReason: "error", errorMessage: "503 Service Unavailable" }),
        () => msg([], { stopReason: "error", errorMessage: "ECONNRESET: socket hang up" }),
        () => msg([txt("Step 5 recovered with steps 1-4 intact.")]),
      ]);
      const res = await sseTurn(spMain.id, "Run 4-step inspection then summarize");
      const frames = parseSseFrames(await res.text());
      const retries = frames.filter((f) => f.event === "s2_status" && f.data.kind === "retry");
      const done = frames.find((f) => f.event === "done");
      const tr = (done?.data.s2Trace ?? {}) as { stepsExecuted?: number; retriesExecuted?: number; toolCalls?: Array<{ callId: string }> };
      const ids = (tr.toolCalls ?? []).map((t) => t.callId);
      const ok = res.status === 200 && retries.length === 2 && tr.stepsExecuted === 4 && tr.retriesExecuted === 2
        && ids.join(",") === "r3_0,r3_1,r3_2,r3_3" && String(done?.data.replyText ?? "").includes("Step 5 recovered");
      return { passed: ok, detail: `steps=${tr.stepsExecuted},retries=${tr.retriesExecuted},calls=${ids.length}` };
    });

    // R4: Context overflow L2 compaction auto-resume + S2CompactionLivelockGuard halt
    await runTask("R4", "Overflow L2 compaction + livelock halt", async () => {
      let sawCkpt = false;
      faux.setResponses([
        () => toolUse(tc("doc_read_window", { targetKind: "file", path: "r4_big.txt", startLine: 1, maxLines: 120 }, { id: "r4_0" })),
        () => toolUse(tc("doc_catalog", {}, { id: "r4_1" })),
        () => msg([], { stopReason: "error", errorMessage: "context_length_exceeded: prompt is too long" }),
        () => msg([txt("Summary: read r4_big.txt and catalog.")]),
        (ctx) => { const s = JSON.stringify(ctx.messages); sawCkpt = s.includes(S2_CHECKPOINT_MARKER) && s.includes("<read-files>") && s.includes("r4_big.txt"); return msg([txt("Overflow recovered.")]); },
      ]);
      const frames = parseSseFrames(await (await sseTurn(spMain.id, "Analyze r4_big.txt")).text());
      const tr = (frames.find((f) => f.event === "done")?.data.s2Trace ?? {}) as { overflowRecoveries?: number; l2CompactionsTriggered?: number };
      const sawStatus = frames.some((f) => f.event === "s2_status" && f.data.kind === "compaction");
      const now = daemon.kernel.clock.bootNowMs();
      const llBackend: S2ToolBackend = {
        docCatalog: async () => ({ files: [] }), docReadWindow: async () => ({ target: "huge.csv", existed: true, sha256: "c".repeat(64), content: "BIG ".repeat(1200) }),
        docSearch: async () => ({ hits: [] }), sandboxCompute: async () => ({ ok: true, stdout: "", stderr: "", exitCode: 0 }),
        notePatchBlocks: async () => ({ ok: true }), filesPatchBatch: async () => ({ status: "committed", batchId: "b", summary: "ok" }),
        verifyRecipe: async () => ({ ok: true }), requestConfirmation: async () => ({ suspended: true, fiberId: "f", summary: "c" }),
      };
      const llRes = await runS2ExecutionLoop({
        runId: "run_r4_ll", spaceId: spMain.id, compartmentId: spMain.compartmentId, kernel: daemon.kernel,
        cap: {
          id: "cap_r4_ll", issuer: "bench", subject: "brain", compartment: spMain.compartmentId,
          allowedActions: [{ right: "ReadPlain", target: `space:${spMain.id}`, purpose: "*", worldScope: "real" }],
          issuedEpoch: daemon.kernel.getAuthorityEpoch(), execExpiresBootMs: now + 60_000, kekExpiresBootMs: now + 60_000, worldScope: "real", maxDisclosureBits: 0,
        },
        allowedRights: ["ReadPlain"], allowFileWrite: false, initialHistory: [{ role: "user", content: `Inspect huge.csv ${"a".repeat(2500)}` }],
        policy: S2SoftHarnessPolicySchema.parse({ schemaVersion: 1, compaction: { enabled: true, reserveTokensRatio: 0.2, reserveTokensCap: 1024, keepRecentTokensRatio: 0.1, keepRecentTokensCap: 1024, maxOverflowRecoveryPerRun: 1, livelockRepeatThreshold: 2 } }),
        recovery: { contextWindow: 1800, estimatedBasePromptTokens: 200 }, backend: llBackend,
        callModel: async ({ stepIndex }) => ({ text: `Re-reading huge.csv (${stepIndex}) ${"z".repeat(3000)}`, thinking: "", stopReason: "toolUse", toolCalls: [{ id: `r4_ll_${stepIndex}`, name: "doc_read_window", arguments: { path: "huge.csv" } }] }),
      });
      const ok = sawStatus && sawCkpt && tr.overflowRecoveries === 1 && (tr.l2CompactionsTriggered ?? 0) >= 1 && llRes.stopReason === "compaction_livelock" && llRes.text.includes("huge.csv");
      return { passed: ok, detail: `overflow=${tr.overflowRecoveries},l2=${tr.l2CompactionsTriggered},ll=${llRes.stopReason}` };
    });

    // R5: Atomic 2-file + Dynamic Note co-edit -> resume(continueRun: true) -> verify_recipe pass
    await runTask("R5", "2-file+note True Resume + verify_recipe", async () => {
      const note = (await api("POST", `/api/spaces/${spDev.id}/notes`, { title: "Release Notes", markdown: "# Release Notes\n\nPending." })).json.note as { id: string; revision: number };
      const calcSha = sha256(fs.readFileSync(path.join(devDir, "calc.mjs"), "utf8"));
      const helperSha = sha256(fs.readFileSync(path.join(devDir, "helper.mjs"), "utf8"));
      faux.setResponses([() => toolUse(tc("files_patch_batch", {
        summary: "Fix calc & bump helper + release note",
        files: [
          { path: "calc.mjs", newContent: "export function addTax(a, b) { return a + b; }\n", expectedPreState: { existed: true, sha256: calcSha } },
          { path: "helper.mjs", newContent: 'export const VERSION = "v1";\n', expectedPreState: { existed: true, sha256: helperSha } },
        ],
        notes: [{ noteId: note.id, baseRevision: note.revision, operations: [{ op: "insert", kind: "paragraph", content: "Fixed addTax and bumped VERSION=v1." }] }],
      }, { id: "r5_patch" }))]);
      const stage = await turn(spDev.id, "Fix calc.mjs, helper.mjs and verify", { conversationId: "conv_r5" });
      const fiberId = String(stage.json.suspendedFiberId ?? "");
      let verifyPassed = false;
      faux.setResponses([
        (ctx) => { assert.ok(JSON.stringify(ctx.messages).includes("committed")); return toolUse(tc("verify_recipe", { recipeId: "r5_unit" }, { id: "r5_verify" })); },
        (ctx) => { verifyPassed = extractLastToolJson(ctx).passed === true; return msg([txt(`Verified=${verifyPassed}`)]); },
      ]);
      const res = await api("POST", `/api/spaces/${spDev.id}/s2/fibers/${fiberId}/resume`, { approved: true, continueRun: true });
      const ok = stage.status === 200 && fiberId.startsWith("fib_") && res.status === 200 && res.json.status === "committed"
        && res.json.continuationCompleted === true && verifyPassed && fs.readFileSync(path.join(devDir, "helper.mjs"), "utf8").includes("v1")
        && daemon.noteStore.getNote(note.id)!.blocks.some((b) => b.content.includes("Fixed addTax"));
      return { passed: ok, detail: `status=${String(res.json.status)},cont=${String(res.json.continuationCompleted)},verify=${verifyPassed}` };
    });

    // R6: 10MB CSV ledger via sandbox_compute(--ro-bind) + EROFS + .git/.env/.ssh/net blocks
    await runTask("R6", "10MB CSV bwrap --ro-bind + isolation", async () => {
      const ledger = generateTenMbLedgerCsv(path.join(csvDir, "ledger_10mb.csv"));
      const gitSentinel = ["SILAN", "R6", "GIT", "SENTINEL", "991122"].join("_");
      const envSentinel = ["SILAN", "R6", "ENV", "SENTINEL", "334455"].join("_");
      fs.mkdirSync(path.join(csvDir, ".git"), { recursive: true });
      fs.writeFileSync(path.join(csvDir, ".git", "config"), `[core]\n  token = ${gitSentinel}\n`, "utf8");
      fs.writeFileSync(path.join(csvDir, ".env"), `DB_PASS=${envSentinel}\n`, "utf8");
      const script = [
        'import fs from "node:fs"; import net from "node:net"; import path from "node:path";',
        'const m = process.env.SILAN_MOUNT_DIR || ""; if (!m) { console.log(JSON.stringify({ err: "NO_MOUNT_DIR" })); process.exit(0); }',
        'const raw = fs.readFileSync(path.join(m, "ledger_10mb.csv"), "utf8"); let rev = 0, cost = 0, rows = 0;',
        'for (const ln of raw.split("\\n").slice(1)) { if (!ln) continue; const p = ln.split(","); const q = +p[1]; rev += q * +p[2]; cost += q * +p[3]; rows++; }',
        'let writeErr = ""; try { fs.writeFileSync(path.join(m, "escape.txt"), "x"); } catch (e) { writeErr = e.code || String(e); }',
        'const rd = (p) => { try { return { ok: true, text: fs.readFileSync(p, "utf8") }; } catch (e) { return { ok: false, code: e.code || String(e) }; } };',
        `const gitCfg = rd(path.join(m, ".git", "config")), envFile = rd(path.join(m, ".env")), sshSbx = rd("/home/sandbox/.ssh"), sshHost = rd(${JSON.stringify(path.join(os.homedir(), ".ssh"))});`,
        'const netRes = await new Promise((r) => { const s = net.createConnection({ host: "1.1.1.1", port: 443 }); const t = setTimeout(() => { s.destroy(); r({ failed: true, code: "TIMEOUT" }); }, 1500); s.on("connect", () => { clearTimeout(t); s.destroy(); r({ failed: false, code: "OK" }); }); s.on("error", (e) => { clearTimeout(t); r({ failed: true, code: e.code || "ERR" }); }); });',
        'console.log(JSON.stringify({ bytes: Buffer.byteLength(raw, "utf8"), rows, revCents: rev, costCents: cost, netCents: rev - cost, writeErr, gitCfg, envFile, sshSbx, sshHost, netRes }));',
      ].join("\n");
      let toolOut: Record<string, unknown> = {};
      faux.setResponses([
        () => toolUse(tc("sandbox_compute", { language: "node", code: script, mountWorkspaceReadOnly: true, timeoutMs: 15_000 }, { id: "r6_sbx" })),
        (ctx) => { toolOut = extractLastToolJson(ctx); return msg([txt("R6 complete.")]); },
      ]);
      const res = await turn(spCsv.id, "Analyze 10MB ledger_10mb.csv");
      const stdout = String(toolOut.stdout ?? "").trim();
      const p = stdout ? (JSON.parse(stdout) as Record<string, unknown>) : {};
      type Probe = { ok?: boolean; text?: string; code?: string };
      const gitCfg = (p.gitCfg ?? {}) as Probe, envFile = (p.envFile ?? {}) as Probe;
      const sshSbx = (p.sshSbx ?? {}) as Probe, sshHost = (p.sshHost ?? {}) as Probe;
      const netRes = (p.netRes ?? {}) as { failed?: boolean; code?: string };
      const isBlockedRead = (pr: Probe): boolean =>
        (!pr.ok && (pr.code === "ENOENT" || pr.code === "EACCES" || pr.code === "EPERM" || pr.code === "EISDIR")) ||
        (pr.ok === true && pr.text === "");
      const gitBlk = Boolean(isBlockedRead(gitCfg) && !stdout.includes(gitSentinel));
      const envBlk = Boolean(isBlockedRead(envFile) && !stdout.includes(envSentinel));
      const sshBlk = Boolean(!sshSbx.ok && sshSbx.code === "ENOENT" && !sshHost.ok && sshHost.code === "ENOENT");
      const ok = Boolean(res.status === 200 && String(toolOut.isolationMode ?? "").includes("bwrap") && toolOut.verdict === "accept" && toolOut.exitCode === 0
        && Number(p.bytes) >= 10 * 1024 * 1024 && p.revCents === ledger.revCents && p.costCents === ledger.costCents && p.netCents === ledger.netCents
        && p.writeErr === "EROFS" && gitBlk && envBlk && sshBlk && netRes.failed === true);
      return { passed: ok, detail: `bytes=${String(p.bytes ?? 0)},erofs=${String(p.writeErr ?? p.err)},git=${gitBlk},env=${envBlk},net=${String(netRes.code)}` };
    });

    // R7: >300-line files patched via edits + lineEdits -> diff -> approve -> 1-click undo -> cross-turn recall_evidence
    await runTask("R7", "Large edits+lineEdits, 1-click undo, recall", async () => {
      const pA = path.join(mainDir, "large_edits.md"), pB = path.join(mainDir, "large_lines.md");
      const contentA = Array.from({ length: 320 }, (_, i) => {
        const n = String(i + 1).padStart(3, "0");
        return i + 1 === 40 ? `Line ${n}: draft fog phrase` : i + 1 === 180 ? `Line ${n}: R7_CROSS_TURN_MARKER_4488` : `Line ${n}: body paragraph alpha`;
      }).join("\r\n") + "\r\n";
      const contentB = Array.from({ length: 320 }, (_, i) => `Line ${String(i + 1).padStart(3, "0")}: section beta`).join("\n") + "\n";
      fs.writeFileSync(pA, contentA, "utf8"); fs.writeFileSync(pB, contentB, "utf8");
      const origShaA = sha256(contentA), origShaB = sha256(contentB);
      faux.setResponses([
        () => toolUse(tc("doc_read_window", { targetKind: "file", path: "large_edits.md", startLine: 1, maxLines: 200 }, { id: "r7_read" })),
        () => toolUse(tc("files_patch_batch", {
          summary: "Patch large files via edits & lineEdits",
          files: [
            { path: "large_edits.md", edits: [{ oldText: "Line 040: draft fog phrase", newText: "Line 040: polished mist phrase" }], expectedPreState: { existed: true, sha256: origShaA } },
            { path: "large_lines.md", lineEdits: [{ startLine: 250, endLine: 251, newText: "Line 250: revised range A\nLine 251: revised range B" }], expectedPreState: { existed: true, sha256: origShaB } },
          ],
          notes: [],
        }, { id: "r7_patch" })),
      ]);
      const t1 = await turn(spMain.id, "Read and patch large files", { conversationId: "conv_r7" });
      const fiberId = String(t1.json.suspendedFiberId ?? ""), batchId = String(((t1.json.batchIds as string[] | undefined) ?? [])[0] ?? "");
      const t1Calls = ((t1.json.s2Trace as { toolCalls?: Array<{ toolName: string; vaultResultId?: string }> } | undefined)?.toolCalls ?? []);
      const vaultResultId = String(t1Calls.find((c) => c.toolName === "doc_read_window")?.vaultResultId ?? "");
      const bRes = batchId ? await api("GET", `/api/spaces/${spMain.id}/s2/batches/${batchId}`) : { status: 404, json: {} };
      const diffs = ((bRes.json.batch as { files?: Array<{ unifiedDiff?: string }> } | undefined)?.files ?? []).map((f) => f.unifiedDiff ?? "").join("\n");
      const diffOk = diffs.includes("+Line 040: polished mist phrase") && diffs.includes("+Line 250: revised range A");
      const approve = fiberId ? await api("POST", `/api/spaces/${spMain.id}/s2/fibers/${fiberId}/resume`, { approved: true }) : { status: 400, json: {} };
      const afterA = fs.readFileSync(pA, "utf8"), afterB = fs.readFileSync(pB, "utf8");
      const patchOk = approve.status === 200 && afterA.includes("polished mist phrase") && afterA.includes("\r\n") && afterB.includes("Line 250: revised range A");
      const undo = batchId ? await api("POST", `/api/spaces/${spMain.id}/s2/batches/${batchId}/undo`) : { status: 400, json: {} };
      const undoOk = undo.status === 200 && undo.json.status === "undone" && sha256(fs.readFileSync(pA, "utf8")) === origShaA && sha256(fs.readFileSync(pB, "utf8")) === origShaB;
      let recalled = false;
      faux.setResponses([
        () => toolUse(tc("recall_evidence", { resultId: vaultResultId, unit: "chars", offset: 0, limit: 32_000 }, { id: "r7_rec" })),
        (ctx) => { recalled = String(extractLastToolJson(ctx).content ?? "").includes("R7_CROSS_TURN_MARKER_4488"); return msg([txt(`Recalled=${recalled}`)]); },
      ]);
      const t2 = vaultResultId ? await turn(spMain.id, "Recall turn 1 citation", { conversationId: "conv_r7" }) : { status: 400, json: {} };
      return { passed: t1.status === 200 && diffOk && patchOk && undoOk && t2.status === 200 && recalled, detail: `diff=${diffOk},patch=${patchOk},undo=${undoOk},recall=${recalled}` };
    });

    // R8: Runtime hot-reload (200 valid -> 422 rollback -> mid-run hash lock -> next turn picks up v3)
    await runTask("R8", "Hot-reload 200/422 rollback + mid-run lock", async () => {
      const promptsDir = path.join(dataDir, "prompts");
      fs.mkdirSync(promptsDir, { recursive: true });
      const hashV1 = String((await api("GET", "/api/settings/s2-assets")).json.promptBundleHash ?? "");
      fs.writeFileSync(path.join(promptsDir, "system-preamble.md"), "You are Silan R8 Hot-Reload Valid v2.\nFollow verified rules.\n", "utf8");
      const r2 = await api("POST", "/api/settings/s2-assets/reload");
      const hashV2 = String(r2.json.promptBundleHash ?? "");
      fs.writeFileSync(path.join(promptsDir, "system-preamble.md"), "You are Silan. Current time: 14:35 UTC\n", "utf8");
      const rBad = await api("POST", "/api/settings/s2-assets/reload");
      const captured: Context[] = [];
      const s0Ready = defer(), s0Gate = defer();
      faux.setResponses([
        async (ctx) => { captured.push(ctx); s0Ready.resolve(); await s0Gate.promise; return toolUse(tc("doc_catalog", {}, { id: "r8_0" })); },
        (ctx) => { captured.push(ctx); return msg([txt("R8 run1 done.")]); },
      ]);
      const sse = await openSseAndReadMetaRunId(await sseTurn(spMain.id, "Inspect files"));
      await s0Ready.promise;
      fs.writeFileSync(path.join(promptsDir, "system-preamble.md"), "You are Silan R8 Hot-Reload Valid v3.\nNext turn picks this up.\n", "utf8");
      const r3 = await api("POST", "/api/settings/s2-assets/reload");
      const hashV3 = String(r3.json.promptBundleHash ?? "");
      s0Gate.resolve();
      const done1 = (await sse.readRest()).find((f) => f.event === "done");
      const sys0 = captured[0]?.messages[0] as SystemMessage | undefined, sys1 = captured[1]?.messages[0] as SystemMessage | undefined;
      const samePrefix = Boolean(sys0 && sys1 && JSON.stringify(sys0.sections) === JSON.stringify(sys1.sections));
      const lockedHash = done1?.data.promptBundleHash === hashV2 && (done1?.data.s2Trace as { promptBundleHash?: string } | undefined)?.promptBundleHash === hashV2;
      let run2SawV3 = false;
      faux.setResponses([(ctx) => { run2SawV3 = getCurrentSystemPrompt(ctx.messages).includes("Hot-Reload Valid v3"); return msg([txt("R8 run2 done.")]); }]);
      const run2 = await turn(spMain.id, "Check updated preamble");
      const ok = r2.status === 200 && hashV2.length === 64 && hashV2 !== hashV1 && rBad.status === 422 && String(rBad.json.promptBundleHash) === hashV2
        && r3.status === 200 && hashV3 !== hashV2 && samePrefix && lockedHash && run2.status === 200 && run2.json.promptBundleHash === hashV3 && run2SawV3;
      return { passed: ok, detail: `r2=${r2.status},rBad=${rBad.status},locked=${lockedHash && samePrefix},v3=${run2SawV3}` };
    });

    return results;
  } finally {
    await daemon.close();
    for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
  }
}
