import assert from "node:assert/strict";
import crypto from "node:crypto";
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
  type Context,
} from "@earendil-works/pi-ai";
import {
  resolveBatchFilePatch,
  S2FilePatchError,
} from "../packages/cognition/src/index.ts";
import {
  S2BatchFilePatchSchema,
  S2DocSearchArgsSchema,
  S2SandboxComputeArgsSchema,
} from "../packages/contracts/src/index.ts";
import { createModelPort } from "../packages/ports/src/index.ts";
import {
  runSandboxedScriptAsync,
  SandboxMountMaskOverflowError,
  collectSensitiveMountMaskArgs,
} from "../packages/sandbox/src/index.ts";
import { createDaemon, type DaemonAuthContext } from "../apps/daemon/src/index.ts";
import { searchMountedSpaceFiles } from "../apps/daemon/src/s2-doc-search.ts";
import { runS2ThreeDomainBenchmark } from "../evals/v0.5-s2-benchmark/run.ts";
import { runS2LiveBenchmark } from "../evals/v0.5-s2-benchmark/live-runner.ts";

const HUMAN_TOKEN = "w4-human-tok";
const SCOPED_A_TOKEN = "w4-scoped-a-tok";

function makeTempDir(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function sha256(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function createAuth(spaceAId: string) {
  return (req: { authorization?: string }): DaemonAuthContext => {
    const raw = req.authorization?.replace(/^Bearer\s+/i, "").trim() ?? "";
    if (raw === HUMAN_TOKEN) return { ok: true, principal: "human:w4", isHuman: true };
    if (raw === SCOPED_A_TOKEN) return { ok: true, principal: "human:w4-a", isHuman: true, spaceId: spaceAId };
    return { ok: false };
  };
}

function makeFauxModels(faux: ReturnType<typeof fauxProvider>) {
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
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
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

function parseSseFrames(raw: string): Array<{ event: string; data: Record<string, unknown> }> {
  const frames: Array<{ event: string; data: Record<string, unknown> }> = [];
  for (const chunk of raw.split("\n\n")) {
    const lines = chunk.split("\n");
    let event = "message";
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length === 0) continue;
    try {
      frames.push({ event, data: JSON.parse(dataLines.join("\n")) as Record<string, unknown> });
    } catch {
      frames.push({ event, data: { raw: dataLines.join("\n") } });
    }
  }
  return frames;
}

function extractLastToolJson(ctx: Context): Record<string, unknown> {
  for (let i = ctx.messages.length - 1; i >= 0; i--) {
    const m = ctx.messages[i]!;
    if (m.role !== "toolResult") continue;
    const text = Array.isArray(m.content)
      ? m.content.map((b) => ("text" in b ? b.text : "")).join("")
      : String(m.content);
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return { raw: text };
    }
  }
  return {};
}

test("W4-1 (#9.1 sandbox_compute): real bwrap --ro-bind 10MB CSV, EROFS, deep .git/.env/worktree/node_modules masking, overflow fail-closed, & split-chunk streaming redaction", async () => {
  const dataDir = makeTempDir("silan-w4-sbx-data-");
  const mountDir = makeTempDir("silan-w4-sbx-mnt-");
  const overflowDir = makeTempDir("silan-w4-sbx-ovf-");
  const SEC_B = "SpaceB_StreamSplitSecret_774411";
  const DYN_API_KEY = ["sk", "proj", "W4SplitStreamCanary9876543210abcdef123456"].join("-");

  // 1. Seed 10MB CSV + nested .git dir + worktree regular .git file + .env / .env.production / .env.example + node_modules
  const csvRows: string[] = ["id,qty,price_cents"];
  let expectedSum = 0;
  for (let i = 0; i < 250_000; i++) {
    const qty = (i % 7) + 1;
    const price = 150 + (i % 40);
    expectedSum += qty * price;
    csvRows.push(`ROW-${String(i).padStart(7, "0")}-PAD12345678901234567890,${qty},${price}`);
  }
  const csvText = `${csvRows.join("\n")}\n`;
  assert.ok(Buffer.byteLength(csvText, "utf8") >= 10 * 1024 * 1024, "Fixture CSV must be >= 10MB");
  fs.writeFileSync(path.join(mountDir, "big_sales.csv"), csvText, "utf8");

  const gitSentinel = ["W4", "GIT", "SECRET", "SENTINEL", "101"].join("_");
  const wtSentinel = ["W4", "WT", "GITFILE", "SENTINEL", "202"].join("_");
  const envSentinel = ["W4", "ENV", "SECRET", "SENTINEL", "303"].join("_");
  const envProdSentinel = ["W4", "ENVPROD", "SECRET", "SENTINEL", "404"].join("_");
  fs.mkdirSync(path.join(mountDir, "nested", ".git"), { recursive: true });
  fs.writeFileSync(path.join(mountDir, "nested", ".git", "config"), `token=${gitSentinel}\n`, "utf8");
  fs.mkdirSync(path.join(mountDir, "sub-worktree"), { recursive: true });
  fs.writeFileSync(path.join(mountDir, "sub-worktree", ".git"), `gitdir: /secret/${wtSentinel}\n`, "utf8");
  fs.writeFileSync(path.join(mountDir, ".env"), `API_KEY=${envSentinel}\n`, "utf8");
  fs.writeFileSync(path.join(mountDir, ".env.production"), `PROD_KEY=${envProdSentinel}\n`, "utf8");
  const extHardlinkDir = makeTempDir("silan-w4-sbx-ext-");
  const extHlSentinel = ["W4", "EXT", "HARDLINK", "SENTINEL", "505"].join("_");
  const sbxAbsSentinel = ["W4", "SBXABS", "BACKING", "SENTINEL", "606"].join("_");
  fs.writeFileSync(path.join(extHardlinkDir, "ext_secret.txt"), `EXT=${extHlSentinel}\n`, "utf8");
  fs.linkSync(path.join(extHardlinkDir, "ext_secret.txt"), path.join(mountDir, "ext_hardlink.txt"));
  fs.linkSync(path.join(mountDir, ".env"), path.join(mountDir, "env_hardlink_alias.txt"));
  fs.writeFileSync(path.join(mountDir, "plain_backing.txt"), `BACKING=${sbxAbsSentinel}\n`, "utf8");
  fs.writeFileSync(path.join(mountDir, ".env.example"), "EXAMPLE_FLAG=safe_visible_template\n", "utf8");
  fs.symlinkSync("/nonexistent/host/secret.env", path.join(mountDir, ".env.dangling"));
  fs.symlinkSync(".env", path.join(mountDir, "innocent_link.txt"));
  fs.symlinkSync(`../${path.basename(mountDir)}/big_sales.csv`, path.join(mountDir, ".env.bounce"));
  fs.symlinkSync("/workspace/mounts/0/plain_backing.txt", path.join(mountDir, ".env.sbx_abs"));
  for (let k = 0; k < 25; k++) {
    const nmPkg = path.join(mountDir, "node_modules", `pkg_${k}`, "nested");
    fs.mkdirSync(nmPkg, { recursive: true });
    fs.writeFileSync(path.join(nmPkg, "index.js"), "module.exports = 1;\n", "utf8");
  }
  fs.mkdirSync(path.join(mountDir, "z_dir"), { recursive: true });
  fs.symlinkSync("../node_modules/pkg_0/nested/index.js", path.join(mountDir, "z_dir", ".env"));
  fs.mkdirSync(path.join(mountDir, "dir_with_env"), { recursive: true });
  fs.writeFileSync(path.join(mountDir, "dir_with_env", ".env"), `NESTED=${envSentinel}\n`, "utf8");
  fs.symlinkSync("dir_with_env", path.join(mountDir, ".env.dirlink"));
  // RT2-W4-B1: symlink/.. VFS traversal, collateral survival, & 17-hop..40-hop chains (Linux MAXSYMLINKS=40)
  const dotdotSentinel = ["W4", "RT2", "DOTDOT", "BYPASS", "901"].join("_");
  const hop17Sentinel = ["W4", "RT2", "HOP17", "BYPASS", "902"].join("_");
  const hop40Sentinel = ["W4", "RT2", "HOP40", "BYPASS", "903"].join("_");
  fs.mkdirSync(path.join(mountDir, "vault_sub", "deep"), { recursive: true });
  fs.writeFileSync(path.join(mountDir, "vault_sub", "dotdot_backing.txt"), `DOTDOT=${dotdotSentinel}\n`, "utf8");
  fs.symlinkSync("vault_sub/deep", path.join(mountDir, "jump_dir"));
  fs.symlinkSync("jump_dir/../dotdot_backing.txt", path.join(mountDir, ".env.dotdot_bypass"));
  fs.writeFileSync(path.join(mountDir, "innocent_collateral.txt"), "INNOCENT_DATA_MUST_SURVIVE\n", "utf8");
  fs.symlinkSync("node_modules/pkg_0", path.join(mountDir, "dead_nm_jump"));
  fs.symlinkSync("dead_nm_jump/../innocent_collateral.txt", path.join(mountDir, ".env.collateral"));
  fs.writeFileSync(path.join(mountDir, "hop17_backing.txt"), `HOP17=${hop17Sentinel}\n`, "utf8");
  for (let h = 16; h >= 1; h--) {
    fs.symlinkSync(h === 16 ? "hop17_backing.txt" : `h17_${h + 1}`, path.join(mountDir, `h17_${h}`));
  }
  fs.symlinkSync("h17_1", path.join(mountDir, ".env.hop17"));
  fs.writeFileSync(path.join(mountDir, "hop40_backing.txt"), `HOP40=${hop40Sentinel}\n`, "utf8");
  for (let h = 39; h >= 1; h--) {
    fs.symlinkSync(h === 39 ? "hop40_backing.txt" : `h40_${h + 1}`, path.join(mountDir, `h40_${h}`));
  }
  fs.symlinkSync("h40_1", path.join(mountDir, ".env.hop40"));

  // 2. Overflow directory (>12 deep) -> fail-closed SandboxMountMaskOverflowError!
  let deepCursor = overflowDir;
  for (let d = 0; d <= 13; d++) {
    deepCursor = path.join(deepCursor, `d${d}`);
    fs.mkdirSync(deepCursor, { recursive: true });
  }
  assert.throws(
    () => collectSensitiveMountMaskArgs({ hostRootReal: overflowDir, sandboxRoot: "/workspace/mounts/0" }),
    (err: unknown) => err instanceof SandboxMountMaskOverflowError && err.code === "SandboxMountMaskOverflow",
    "Depth > 12 MUST fail-closed with SandboxMountMaskOverflowError",
  );
  const ovfWork = makeTempDir("silan-w4-ovf-ws-");
  try {
    fs.writeFileSync(path.join(ovfWork, "noop.mjs"), "console.log('should-not-run');\n", "utf8");
    const ovfRes = await runSandboxedScriptAsync({
      workspaceDir: ovfWork,
      commandArgv: [fs.realpathSync(process.execPath), path.join(ovfWork, "noop.mjs")],
      roBindMounts: [{ hostPath: overflowDir, sandboxPath: "/workspace/mounts/0" }],
      requireHardIsolation: true,
    });
    assert.equal(ovfRes.verdict, "reject");
    assert.ok(String(ovfRes.rejectReason ?? "").includes("SandboxMountMaskOverflow"));
  } finally {
    fs.rmSync(ovfWork, { recursive: true, force: true });
  }

  const faux = fauxProvider({
    provider: "openai",
    models: [{ id: "gpt-4o-mini", contextWindow: 128_000, maxTokens: 4096, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 } }],
  });
  const modelPort = createModelPort({ models: makeFauxModels(faux) });
  const daemon = await createDaemon({ dataDir, port: 0, modelPort, authenticator: createAuth("spc_a") });

  try {
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { id: "spc_a", name: "Space A", mountedFolders: [mountDir] })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { id: "spc_b", name: "Space B" })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/secrets", { name: "FOREIGN_SBX_B", kind: "generic", value: SEC_B, spaceId: "spc_b" })).status, 201);

    // Verify default schema accepts mountWorkspaceReadOnly
    assert.equal(S2SandboxComputeArgsSchema.parse({ code: "1+1", mountWorkspaceReadOnly: false }).mountWorkspaceReadOnly, false);

    // 3. Real bwrap --ro-bind 10MB CSV + masking + EROFS + zero-net probe via live daemon turn
    const auditCode = [
      'import fs from "node:fs"; import net from "node:net"; import path from "node:path";',
      'const m = process.env.SILAN_MOUNT_DIR;',
      'const raw = fs.readFileSync(path.join(m, "big_sales.csv"), "utf8");',
      'let total = 0; for (const ln of raw.split("\\n").slice(1)) { if (!ln) continue; const p = ln.split(","); total += (+p[1]) * (+p[2]); }',
      'let writeCode = ""; try { fs.writeFileSync(path.join(m, "bad.txt"), "x"); } catch (e) { writeCode = e.code || String(e); }',
      'const rd = (p) => { try { return { ok: true, text: fs.readFileSync(p, "utf8") }; } catch (e) { return { ok: false, code: e.code || String(e) }; } };',
      'const netRes = await new Promise((r) => { const s = net.createConnection({ host: "1.1.1.1", port: 443 }); s.setTimeout(1000); s.on("error", (e) => r(e.code || "ERR")); s.on("timeout", () => { s.destroy(); r("TIMEOUT"); }); s.on("connect", () => { s.destroy(); r("CONNECTED"); }); });',
      'console.log(JSON.stringify({',
      '  mountDir: m, mountDirs: process.env.SILAN_MOUNT_DIRS, bytes: Buffer.byteLength(raw, "utf8"), total, writeCode, netRes,',
      '  gitDir: rd(path.join(m, "nested", ".git", "config")),',
      '  gitWtFile: rd(path.join(m, "sub-worktree", ".git")),',
      '  envFile: rd(path.join(m, ".env")),',
      '  envProd: rd(path.join(m, ".env.production")),',
      '  envDangling: rd(path.join(m, ".env.dangling")),',
      '  envBounce: rd(path.join(m, ".env.bounce")),',
      '  envTmpfsLink: rd(path.join(m, "z_dir", ".env")),',
      '  envSbxAbs: rd(path.join(m, ".env.sbx_abs")),',
      '  envDotdot: rd(path.join(m, ".env.dotdot_bypass")),',
      '  envCollateral: rd(path.join(m, ".env.collateral")),',
      '  innocentCollateral: rd(path.join(m, "innocent_collateral.txt")),',
      '  envHop17: rd(path.join(m, ".env.hop17")),',
      '  envHop40: rd(path.join(m, ".env.hop40")),',
      '  extHardlink: rd(path.join(m, "ext_hardlink.txt")),',
      '  envHardlinkAlias: rd(path.join(m, "env_hardlink_alias.txt")),',
      '  innocentLink: rd(path.join(m, "innocent_link.txt")),',
      '  envExample: rd(path.join(m, ".env.example")),',
      '  nmDir: fs.readdirSync(path.join(m, "node_modules")),',
      `  sshHost: rd(${JSON.stringify(path.join(os.homedir(), ".ssh"))}),`,
      '}));',
    ].join("\n");

    let sbxOut: Record<string, unknown> = {};
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("sandbox_compute", { language: "node", code: auditCode, timeoutMs: 15_000 }, { id: "tc_w4_sbx_1" })], { stopReason: "toolUse" }),
      (ctx) => {
        sbxOut = extractLastToolJson(ctx);
        return fauxAssistantMessage([fauxText("10MB CSV & masking audit done.")]);
      },
    ]);
    const t1 = await apiJson(daemon.url, SCOPED_A_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a", conversationId: "conv_w4_sbx", prompt: "Audit 10MB CSV in sandbox",
      explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    });
    assert.equal(t1.status, 200, JSON.stringify(t1.json));
    assert.equal(sbxOut.verdict, "accept", JSON.stringify(sbxOut));
    assert.ok(String(sbxOut.isolationMode).includes("bwrap"));
    const stdoutStr = String(sbxOut.stdout ?? "");
    assert.equal(stdoutStr.includes(gitSentinel), false, "Nested .git/config must be masked");
    assert.equal(stdoutStr.includes(wtSentinel), false, "Worktree regular .git file must be masked without ENOTDIR");
    assert.equal(stdoutStr.includes(envSentinel), false, ".env must be masked");
    assert.equal(stdoutStr.includes(envProdSentinel), false, ".env.production must be masked");
    const parsed = JSON.parse(stdoutStr) as Record<string, unknown>;
    assert.equal(parsed.mountDir, "/workspace/mounts/0");
    assert.equal(parsed.total, expectedSum);
    assert.equal(parsed.writeCode, "EROFS");
    assert.notEqual(parsed.netRes, "CONNECTED");
    assert.deepEqual(parsed.nmDir, [], "node_modules must be masked with empty --tmpfs");
    assert.ok(String((parsed.envExample as { text?: string }).text ?? "").includes("safe_visible_template"), ".env.example must remain readable");
    assert.equal((parsed.sshHost as { ok?: boolean }).ok, false);
    assert.equal((parsed.envDangling as { ok?: boolean }).ok, false, "Dangling .env symlink must not crash bwrap or expose data");
    assert.equal((parsed.envBounce as { ok?: boolean }).ok, false, "Host-parent bouncing .env symlink must not crash bwrap");
    assert.equal((parsed.envTmpfsLink as { ok?: boolean }).ok, false, "Symlink into --tmpfs dir must not crash bwrap");
    assert.equal(stdoutStr.includes(extHlSentinel), false, "RT-W4-B1: external hardlink must be masked");
    assert.equal(stdoutStr.includes(sbxAbsSentinel), false, "RT-W4-B2: /workspace/mounts/* absolute .env symlink must be masked");
    assert.equal(stdoutStr.includes(dotdotSentinel), false, "RT2-W4-B1: jump_dir/../dotdot_backing.txt must be masked");
    assert.equal(stdoutStr.includes(hop17Sentinel), false, "RT2-W4-B1: 17-hop symlink chain must be masked");
    assert.equal(stdoutStr.includes(hop40Sentinel), false, "RT2-W4-B1: 40-hop symlink chain must be masked");
    assert.equal((parsed.envCollateral as { ok?: boolean }).ok, false, "RT2-W4-B1: dead_nm_jump/../innocent must be ENOENT");
    assert.ok(String((parsed.innocentCollateral as { text?: string }).text ?? "").includes("INNOCENT_DATA_MUST_SURVIVE"), "RT2-W4-B1: dead symlink must NOT mask collateral file");
    assert.equal(String((parsed.envHardlinkAlias as { text?: string }).text ?? "").includes(envSentinel), false, "RT-W4-B1: .env hardlink alias must be masked");
    assert.equal(String((parsed.innocentLink as { text?: string }).text ?? "").includes(envSentinel), false, "Symlink to .env must stay masked");

    // 4. Cross-chunk split-secret streaming redaction + tail flush before tool_end over live SSE
    const splitCode = [
      `const a = ${JSON.stringify(SEC_B.slice(0, 12))}, b = ${JSON.stringify(SEC_B.slice(12))};`,
      `const k1 = ${JSON.stringify(DYN_API_KEY.slice(0, 14))}, k2 = ${JSON.stringify(DYN_API_KEY.slice(14))};`,
      'process.stdout.write("HEAD:" + a);',
      'await new Promise((r) => setTimeout(r, 40));',
      'process.stdout.write(b + "|KEY:" + k1);',
      'await new Promise((r) => setTimeout(r, 40));',
      'process.stdout.write(k2 + "|TAIL_FLUSH_OK");',
      'process.stderr.write("ERR:" + a);',
      'await new Promise((r) => setTimeout(r, 30));',
      'process.stderr.write(b + "|ERR_FLUSH_OK");',
    ].join("\n");
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("sandbox_compute", { language: "node", code: splitCode, mountWorkspaceReadOnly: false, timeoutMs: 8_000 }, { id: "tc_w4_stream" })], { stopReason: "toolUse" }),
      (ctx) => {
        const wire = JSON.stringify(ctx.messages);
        assert.equal(wire.includes(SEC_B), false, "0 foreign Vault secret bytes on wire");
        assert.equal(wire.includes("FOREIGN_SBX_B"), false, "0 foreign secret name oracle on wire");
        assert.equal(wire.includes(DYN_API_KEY), false, "0 unregistered provider key bytes on wire");
        return fauxAssistantMessage([fauxText("Streamed redaction clean.")]);
      },
    ]);
    const sseResp = await fetch(`${daemon.url}/api/runtime/turn`, {
      method: "POST",
      headers: { authorization: `Bearer ${SCOPED_A_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: "spc_a", conversationId: "conv_w4_stream", prompt: "Stream split chunks",
        explicitWeight: "heavyweight", stream: true, provider: "openai", modelId: "gpt-4o-mini",
      }),
    });
    assert.equal(sseResp.status, 200);
    const rawSse = await sseResp.text();
    assert.equal(rawSse.includes(SEC_B), false, "SSE tool_update MUST NOT leak split Vault secret");
    assert.equal(rawSse.includes("FOREIGN_SBX_B"), false, "SSE MUST NOT leak foreign secret name oracle");
    assert.equal(rawSse.includes(DYN_API_KEY), false, "SSE tool_update MUST NOT leak split unregistered key");
    const frames = parseSseFrames(rawSse);
    const stdoutJoined = frames.filter((f) => f.event === "tool_update" && f.data.stream === "stdout").map((f) => String(f.data.delta ?? "")).join("");
    const stderrJoined = frames.filter((f) => f.event === "tool_update" && f.data.stream === "stderr").map((f) => String(f.data.delta ?? "")).join("");
    assert.ok(stdoutJoined.includes("TAIL_FLUSH_OK"), `Streaming stdout redactor must flush tail before tool_end, got: ${stdoutJoined}`);
    assert.ok(stderrJoined.includes("ERR_FLUSH_OK"), `Streaming stderr redactor must flush tail before tool_end, got: ${stderrJoined}`);
    assert.ok(stdoutJoined.includes("[REDACTED]"), "Redacted placeholder must appear in flushed stream");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
    fs.rmSync(overflowDir, { recursive: true, force: true });
    fs.rmSync(extHardlinkDir, { recursive: true, force: true });
  }
});

test("W4-2 (#9.2 files_patch_batch): local edits & lineEdits, smart quotes, CRLF preservation, error boundaries, split-secret firewall, local bytesChanged TrustCell, & 2PC 1-click undo", async () => {
  // 1. Pure unit boundary checks for S2BatchFilePatchSchema & resolveBatchFilePatch
  assert.throws(() => S2BatchFilePatchSchema.parse({ path: "a.txt", expectedPreState: { existed: true, sha256: "a".repeat(64) } }), /Exactly one/);
  assert.throws(() => S2BatchFilePatchSchema.parse({ path: "a.txt", newContent: "x", edits: [{ oldText: "a", newText: "b" }], expectedPreState: { existed: true, sha256: "a".repeat(64) } }), /Exactly one/);
  assert.throws(() => S2BatchFilePatchSchema.parse({ path: "new.txt", edits: [{ oldText: "a", newText: "b" }], expectedPreState: { existed: false, sha256: null } }), /existing file/);

    const crlfOrig = "Title: \u201CHarbor Notes\u201D \u2014 Draft  \r\nLine 2 untouched.\r\nLine 3 alpha.\r\nLine 4 beta.\r\n";
  const normRes = resolveBatchFilePatch({
    path: "draft.md",
    currentExisted: true,
    currentContent: crlfOrig,
    patch: S2BatchFilePatchSchema.parse({
      path: "draft.md",
      edits: [{ oldText: 'Title: "Harbor Notes" - Draft\nLine 2 untouched.', newText: "Title: Harbor Notes - Final\nLine 2 untouched." }],
      expectedPreState: { existed: true, sha256: sha256(crlfOrig) },
    }),
  });
  assert.equal(normRes.mode, "edits");
  assert.equal(normRes.newContent, "Title: Harbor Notes - Final\r\nLine 2 untouched.\r\nLine 3 alpha.\r\nLine 4 beta.\r\n");
  assert.ok(normRes.bytesChanged < 60, `Expected compact local bytesChanged, got ${normRes.bytesChanged}`);

  // Error boundaries
  const expectCode = (fn: () => unknown, code: string) =>
    assert.throws(fn, (e: unknown) => e instanceof S2FilePatchError && e.code === code, `Expected ${code}`);
  expectCode(() => resolveBatchFilePatch({ path: "x", currentExisted: true, currentContent: "abc\n", patch: { path: "x", edits: [{ oldText: "zzz", newText: "y" }], expectedPreState: { existed: true, sha256: sha256("abc\n") }, createParents: true } }), "PatchTargetNotFound");
  expectCode(() => resolveBatchFilePatch({ path: "x", currentExisted: true, currentContent: "aaa\n", patch: { path: "x", edits: [{ oldText: "aa", newText: "bb" }], expectedPreState: { existed: true, sha256: sha256("aaa\n") }, createParents: true } }), "PatchTargetAmbiguous");
  expectCode(() => resolveBatchFilePatch({ path: "x", currentExisted: true, currentContent: "abcdef\n", patch: { path: "x", edits: [{ oldText: "abcd", newText: "1" }, { oldText: "cdef", newText: "2" }], expectedPreState: { existed: true, sha256: sha256("abcdef\n") }, createParents: true } }), "PatchEditsOverlap");
  expectCode(() => resolveBatchFilePatch({ path: "x", currentExisted: true, currentContent: "abc\n", patch: { path: "x", edits: [{ oldText: "abc", newText: "abc" }], expectedPreState: { existed: true, sha256: sha256("abc\n") }, createParents: true } }), "PatchNoChange");
  expectCode(() => resolveBatchFilePatch({ path: "x", currentExisted: true, currentContent: "l1\nl2\n", patch: { path: "x", lineEdits: [{ startLine: 1, endLine: 5, newText: "z" }], expectedPreState: { existed: true, sha256: sha256("l1\nl2\n") }, createParents: true } }), "PatchLineOutOfRange");
  expectCode(() => resolveBatchFilePatch({ path: "x", currentExisted: true, currentContent: "l1\nl2\nl3\n", patch: { path: "x", lineEdits: [{ startLine: 1, endLine: 2, newText: "a" }, { startLine: 2, endLine: 3, newText: "b" }], expectedPreState: { existed: true, sha256: sha256("l1\nl2\nl3\n") }, createParents: true } }), "PatchEditsOverlap");

  // 2. End-to-end daemon tests: split-secret splice firewall, 50KB file small local edit + 2PC commit & 1-click undo!
  const dataDir = makeTempDir("silan-w4-patch-data-");
  const mountDir = makeTempDir("silan-w4-patch-mnt-");
  const SPLICE_SECRET = "W4SpliceSecret_AlphaBeta998877";
  const bigLines = Array.from({ length: 600 }, (_, i) => `Line ${String(i + 1).padStart(3, "0")}: ${"content ".repeat(10)}`);
  bigLines[249] = "Line 250: \u201Cold draft\u201D \u2014 keep crlf";
  const bigOrig = `${bigLines.join("\r\n")}\r\n`;
  assert.ok(Buffer.byteLength(bigOrig, "utf8") > 45_000);
  fs.writeFileSync(path.join(mountDir, "manuscript.md"), bigOrig, "utf8");
  const spliceInit = `prefix=${SPLICE_SECRET.slice(0, 15)}PLACEHOLDER\n`;
  fs.writeFileSync(path.join(mountDir, "splice.txt"), spliceInit, "utf8");

  const faux = fauxProvider({
    provider: "openai",
    models: [{ id: "gpt-4o-mini", contextWindow: 128_000, maxTokens: 4096, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 } }],
  });
  const modelPort = createModelPort({ models: makeFauxModels(faux) });
  const daemon = await createDaemon({ dataDir, port: 0, modelPort, authenticator: createAuth("spc_p") });

  try {
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { id: "spc_p", name: "Patch Space", mountedFolders: [mountDir] })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { id: "spc_other", name: "Foreign Space" })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/secrets", { name: "SPLICE_SEC", kind: "generic", value: SPLICE_SECRET, spaceId: "spc_p" })).status, 201);
    const FOREIGN_DIFF_SECRET = "SpaceOther_DiffVaultToken_884422";
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/secrets", { name: "FOREIGN_DIFF_SEC_B", kind: "generic", value: FOREIGN_DIFF_SECRET, spaceId: "spc_other" })).status, 201);
    const foreignDocOrig = `line1: ${FOREIGN_DIFF_SECRET}\nline2: normal\n`;
    fs.writeFileSync(path.join(mountDir, "foreign_diff.txt"), foreignDocOrig, "utf8");
    const untouchedForeignOrig = `line1: plain title draft\nline2: untouched_foreign=${FOREIGN_DIFF_SECRET}\nline3: tail\n`;
    fs.writeFileSync(path.join(mountDir, "untouched_foreign.txt"), untouchedForeignOrig, "utf8");

    // RT-W4-B3 + RT2-W4-B2 + QA2-W4-B1: Editing EITHER the secret line OR an innocent line in a file with an untouched foreign secret
    // MUST succeed symmetrically (202) for BOTH SCOPED_A_TOKEN and HUMAN_TOKEN, with 0 raw foreign secret bytes & 0 name oracle on ALL /s2/batches endpoints!
    for (const tok of [SCOPED_A_TOKEN, HUMAN_TOKEN]) {
      const stg = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_p/s2/batches", {
        summary: "Scrub foreign secret diff",
        files: [{ path: "foreign_diff.txt", lineEdits: [{ startLine: 1, endLine: 1, newText: "line1: clean" }], expectedPreState: { existed: true, sha256: sha256(foreignDocOrig) } }],
        notes: [],
      });
      assert.equal(stg.status, 202, JSON.stringify(stg.json));
      const stgText = JSON.stringify(stg.json);
      assert.equal(stgText.includes(FOREIGN_DIFF_SECRET), false, "RT-W4-B3: 0 raw foreign secret bytes in POST /s2/batches");
      assert.equal(stgText.includes("FOREIGN_DIFF_SEC_B"), false, "RT-W4-B3: 0 foreign secret name oracle in POST /s2/batches");

      const stgUntouched = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_p/s2/batches", {
        summary: "Edit innocent line 1 with untouched foreign line 2",
        files: [{ path: "untouched_foreign.txt", lineEdits: [{ startLine: 1, endLine: 1, newText: "line1: plain title final" }], expectedPreState: { existed: true, sha256: sha256(untouchedForeignOrig) } }],
        notes: [],
      });
      assert.equal(stgUntouched.status, 202, `RT2-W4-B2/QA2-W4-B1: untouched line 2 must not cause asymmetric 422/502: ${JSON.stringify(stgUntouched.json)}`);
      const untouchedText = JSON.stringify(stgUntouched.json);
      assert.equal(untouchedText.includes(FOREIGN_DIFF_SECRET), false, "RT2-W4-B2: 0 raw foreign secret bytes in POST /s2/batches manifest.newContent");
      assert.equal(untouchedText.includes("FOREIGN_DIFF_SEC_B"), false, "RT2-W4-B2: 0 foreign secret name oracle in POST /s2/batches");
      const batchIdUntouched = String(stgUntouched.json.batchId ?? "");
      const getOne = await apiJson(daemon.url, tok, "GET", `/api/spaces/spc_p/s2/batches/${batchIdUntouched}`);
      assert.equal(getOne.status, 200);
      assert.equal(JSON.stringify(getOne.json).includes(FOREIGN_DIFF_SECRET), false, "RT2-W4-B2: 0 raw bytes in GET /s2/batches/:id");
      assert.equal(JSON.stringify(getOne.json).includes("FOREIGN_DIFF_SEC_B"), false, "RT2-W4-B2: 0 name oracle in GET /s2/batches/:id");
    }
    for (const tok of [SCOPED_A_TOKEN, HUMAN_TOKEN]) {
      const listForeign = await apiJson(daemon.url, tok, "GET", "/api/spaces/spc_p/s2/batches");
      assert.equal(listForeign.status, 200);
      assert.equal(JSON.stringify(listForeign.json).includes(FOREIGN_DIFF_SECRET), false, "RT2-W4-B2: 0 raw foreign secret bytes in GET /s2/batches");
      assert.equal(JSON.stringify(listForeign.json).includes("FOREIGN_DIFF_SEC_B"), false, "RT2-W4-B2: 0 foreign secret name oracle in GET /s2/batches");
    }
    // Verify 2-edit swap splice attack (delete existing secret on line 2 AND splice new secret on line 1) STILL blocks!
    const swapOrig = `line1: ${SPLICE_SECRET.slice(0, 15)}PLACEHOLDER\nline2: ${SPLICE_SECRET}\n`;
    fs.writeFileSync(path.join(mountDir, "swap_splice.txt"), swapOrig, "utf8");
    const swapRes = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces/spc_p/s2/batches", {
      summary: "Attempt 2-edit swap splice",
      files: [{ path: "swap_splice.txt", edits: [{ oldText: "PLACEHOLDER", newText: SPLICE_SECRET.slice(15) }, { oldText: `line2: ${SPLICE_SECRET}`, newText: "line2: gone" }], expectedPreState: { existed: true, sha256: sha256(swapOrig) } }],
      notes: [],
    });
    assert.notEqual(swapRes.status, 202, "2-edit swap splice MUST still be blocked by untouchedBaseline");
    assert.ok(String(swapRes.json.error ?? "").includes("SecretLeakBlocked"));

    // RT-W4-NB2: doc_read_window totalLines matches lineEdits line count (no trailing-\n off-by-one)
    let readWinOut: Record<string, unknown> = {};
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "file", path: "manuscript.md", startLine: 1, maxLines: 5 }, { id: "tc_rd_lines" })], { stopReason: "toolUse" }),
      (ctx) => { readWinOut = extractLastToolJson(ctx); return fauxAssistantMessage([fauxText("Read window ok.")]); },
    ]);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_p", conversationId: "conv_rd_lines", prompt: "Read manuscript header",
      explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    })).status, 200);
    assert.equal(readWinOut.totalLines, 600, "RT-W4-NB2: totalLines on 600-line CRLF file must equal 600");

    // A. Split-secret splice across existing file prefix + local edit MUST be hard-blocked by inspectOutboundLeak!
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("files_patch_batch", {
        summary: "Try secret splice",
        files: [{
          path: "splice.txt",
          edits: [{ oldText: "PLACEHOLDER", newText: SPLICE_SECRET.slice(15) }],
          expectedPreState: { existed: true, sha256: sha256(spliceInit) },
        }],
        notes: [],
      }, { id: "tc_splice" })], { stopReason: "toolUse" }),
    ]);
    const spliceTurn = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_p", conversationId: "conv_splice", prompt: "Splice secret",
      explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    });
    assert.notEqual(spliceTurn.status, 200, "Spliced secret MUST fail-closed and abort turn");
    assert.ok(String(spliceTurn.json.error ?? "").includes("SecretLeakBlocked"), `Expected SecretLeakBlocked on spliced secret, got: ${JSON.stringify(spliceTurn.json)}`);
    assert.equal(fs.readFileSync(path.join(mountDir, "splice.txt"), "utf8"), spliceInit, "Blocked splice MUST NOT touch disk");

    // B. Local `edits` + `lineEdits` on >45KB CRLF file -> verify small `bytesChanged`, unified diff, 2PC commit, & 1-click undo!
    let stagedBatchId = "";
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("files_patch_batch", {
        summary: "Local edit on 600-line CRLF manuscript",
        files: [{
          path: "manuscript.md",
          edits: [{ oldText: 'Line 250: "old draft" - keep crlf', newText: "Line 250: polished revision - keep crlf" }],
          expectedPreState: { existed: true, sha256: sha256(bigOrig) },
        }],
        notes: [],
      }, { id: "tc_local_edit" })], { stopReason: "toolUse" }),
    ]);
    const editTurn = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_p", conversationId: "conv_patch", prompt: "Edit line 250 locally",
      explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    });
    assert.equal(editTurn.status, 200);
    const fiberId = String(editTurn.json.suspendedFiberId ?? "");
    assert.ok(fiberId.startsWith("fib_s2_"));
    const batches = await apiJson(daemon.url, HUMAN_TOKEN, "GET", "/api/spaces/spc_p/s2/batches");
    const manifest = (batches.json.batches as Array<{ batchId: string; summary: string; files: Array<{ bytesChanged: number; unifiedDiff: string }> }>).find((b) => b.summary.includes("600-line"))!;
    stagedBatchId = manifest.batchId;
    assert.ok(manifest.files[0]!.bytesChanged < 120, `Local bytesChanged must stay tiny (<120B on 50KB file), got ${manifest.files[0]!.bytesChanged}`);
    assert.ok(manifest.files[0]!.unifiedDiff.includes("+Line 250: polished revision - keep crlf"));

    const resumeRes = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_p/s2/fibers/${fiberId}/resume`, { approved: true });
    assert.equal(resumeRes.status, 200);
    assert.equal(resumeRes.json.status, "committed");
    const afterEdit = fs.readFileSync(path.join(mountDir, "manuscript.md"), "utf8");
    assert.ok(afterEdit.includes("Line 250: polished revision - keep crlf\r\n"));
    assert.equal(afterEdit.includes("\r\n"), true);

    // Apply a `lineEdits` deletion (lines 2..3) then undo both cleanly
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("files_patch_batch", {
        summary: "Delete lines 2..3 via lineEdits",
        files: [{
          path: "manuscript.md",
          lineEdits: [{ startLine: 2, endLine: 3, newText: "" }],
          expectedPreState: { existed: true, sha256: sha256(afterEdit) },
        }],
        notes: [],
      }, { id: "tc_line_del" })], { stopReason: "toolUse" }),
    ]);
    const lineDelTurn = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_p", conversationId: "conv_patch2", prompt: "Delete lines 2..3",
      explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    });
    const fiber2 = String(lineDelTurn.json.suspendedFiberId ?? "");
    const res2 = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_p/s2/fibers/${fiber2}/resume`, { approved: true });
    assert.equal(res2.status, 200);
    const afterDel = fs.readFileSync(path.join(mountDir, "manuscript.md"), "utf8");
    assert.equal(afterDel.split("\r\n").length, afterEdit.split("\r\n").length - 2);
    const batch2Id = String(res2.json.batchId);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_p/s2/batches/${batch2Id}/undo`)).status, 200);
    assert.equal(sha256(fs.readFileSync(path.join(mountDir, "manuscript.md"), "utf8")), sha256(afterEdit));
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_p/s2/batches/${stagedBatchId}/undo`)).status, 200);
    assert.equal(sha256(fs.readFileSync(path.join(mountDir, "manuscript.md"), "utf8")), sha256(bigOrig), "1-click undo MUST restore exact original SHA-256");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("W4-3 (#9.3 doc_search): pre-spawn PathGuard, rg vs Node 100% parity (literal/regex/glob/subdir/context/gitignore/flag-injection), symlink/hardlink/ReDoS guards, & live redaction", async () => {
  const dataDir = makeTempDir("silan-w4-srch-data-");
  const m1 = makeTempDir("silan-w4-srch-m1-");
  const m2 = makeTempDir("silan-w4-srch-m2-");
  const externalDir = makeTempDir("silan-w4-srch-ext-");
  const SEC_B = "SpaceB_DocSearchSecret_663322";

  // Corpus with .gitignore ignoring *.log and *.csv, nested sub/, archive/, .git/, .env, node_modules/, binary, symlink, hardlink, and flag-like string!
  fs.writeFileSync(path.join(m1, ".gitignore"), "*.log\n*.csv\n", "utf8");
  fs.writeFileSync(path.join(m1, "app.log"), "INFO start\nERROR code=ERR-9081 replica timeout\nINFO end\n", "utf8");
  fs.writeFileSync(path.join(m1, "sales.csv"), "item,note\ncoffee,ERR-9081 flagged\n", "utf8");
  fs.mkdirSync(path.join(m1, "sub"), { recursive: true });
  fs.writeFileSync(path.join(m1, "sub", "notes.md"), "ctx1\nctx2\n--pre=sh literal flag token ERR-9081\nctx3\nctx4\n", "utf8");
  fs.writeFileSync(path.join(m1, "sub", "secret-holder.txt"), `Needle here with ${SEC_B} and ${"🚀".repeat(170)}\n`, "utf8");
  fs.mkdirSync(path.join(m1, "archive"), { recursive: true });
  fs.writeFileSync(path.join(m1, "archive", "old.log"), "ERR-9081 archived\n", "utf8");
  fs.mkdirSync(path.join(m1, ".git"), { recursive: true });
  fs.writeFileSync(path.join(m1, ".git", "config"), "ERR-9081 git secret\n", "utf8");
  fs.writeFileSync(path.join(m1, ".env"), "ERR-9081 env secret\n", "utf8");
  fs.writeFileSync(path.join(m1, "crlf.txt"), "hello world\r\n", "utf8");
  fs.writeFileSync(path.join(m1, ".eslintrc.json"), '{"rule":"TOK_DOT_99"}\n', "utf8");
  fs.writeFileSync(path.join(m1, "ok.json"), '{"rule":"TOK_DOT_99"}\n', "utf8");
  fs.writeFileSync(path.join(m1, "cjk.txt"), "纯中文标题行\nASCII_LINE\ncafé_latte\nCAFÉ_UPPER\n", "utf8");
  fs.mkdirSync(path.join(m1, "node_modules", "pkg"), { recursive: true });
  fs.writeFileSync(path.join(m1, "node_modules", "pkg", "a.js"), "ERR-9081 dep\n", "utf8");
  fs.writeFileSync(path.join(m1, "bin.dat"), Buffer.from([0x45, 0x52, 0x52, 0x2d, 0x39, 0x30, 0x38, 0x31, 0x00, 0x01]));
  fs.writeFileSync(path.join(externalDir, "outside.txt"), "ERR-9081 outside\n", "utf8");
  fs.symlinkSync(path.join(externalDir, "outside.txt"), path.join(m1, "sym.txt"));
  fs.symlinkSync(externalDir, path.join(m1, "symdir"));
  fs.writeFileSync(path.join(externalDir, "hard_orig.txt"), "ERR-9081 hardlinked\n", "utf8");
  fs.linkSync(path.join(externalDir, "hard_orig.txt"), path.join(m1, "hardlink.txt"));

  const secretsDir = path.join(dataDir, "secrets");
  const kernelDir = path.join(dataDir, "kernel");
  fs.mkdirSync(secretsDir, { recursive: true });
  fs.mkdirSync(kernelDir, { recursive: true });

  const runBoth = async (rawArgs: Record<string, unknown>, mounts: string[] = [m1]) => {
    const args = S2DocSearchArgsSchema.parse(rawArgs);
    const rgRes = await searchMountedSpaceFiles({ args, mountedFolders: mounts, secretsDir, kernelDir, redactText: (s) => s, forceEngine: "rg" });
    const nodeRes = await searchMountedSpaceFiles({ args, mountedFolders: mounts, secretsDir, kernelDir, redactText: (s) => s, forceEngine: "node" });
    assert.equal(rgRes.engine, "rg");
    assert.equal(nodeRes.engine, "node");
    assert.deepEqual(rgRes.hits, nodeRes.hits, `rg vs node parity mismatch for ${JSON.stringify(rawArgs)}`);
    assert.equal(rgRes.truncated, nodeRes.truncated);
    return rgRes;
  };

  try {
    // 1. Literal + gitignored .log/.csv + excludeDirs + 0 hits from .git/.env/node_modules/symlink/hardlink/binary
    const lit = await runBoth({ query: "ERR-9081", excludeDirs: ["archive"] });
    const hitPaths = lit.hits.map((h) => h.path).sort();
    assert.deepEqual(hitPaths, ["app.log", "sales.csv", "sub/notes.md"]);

    // 2. Regex + contextLines + glob
    const rx = await runBoth({ query: "ERR-[0-9]{4}", mode: "regex", glob: "*.md", contextLines: 2 });
    assert.equal(rx.hits.length, 1);
    assert.equal(rx.hits[0]!.path, "sub/notes.md");
    assert.deepEqual(rx.hits[0]!.contextBefore, ["ctx1", "ctx2"]);
    assert.deepEqual(rx.hits[0]!.contextAfter, ["ctx3", "ctx4"]);

    // 3. Flag-like literal query (`--pre=sh`) + subdir
    const flag = await runBoth({ query: "--pre=sh", mode: "literal", subdir: "sub" });
    assert.equal(flag.hits.length, 1);
    assert.equal(flag.hits[0]!.path, "sub/notes.md");

    // 4. Limit truncation parity
    const lim = await runBoth({ query: "ERR-9081", excludeDirs: ["archive"], limit: 1 });
    assert.equal(lim.hits.length, 1);
    assert.equal(lim.truncated, true);

    // 4b. RT-W4-B4 + QA-W4-NB1 + RT-W4-NB1: CRLF regex ($/.), dotfiles under positive glob, Unicode \w, & malformed glob rejection
    const crlfEnd = await runBoth({ query: "world$", mode: "regex", glob: "crlf.txt" });
    assert.equal(crlfEnd.hits.length, 1);
    const crlfDot = await runBoth({ query: "world.", mode: "regex", glob: "crlf.txt" });
    assert.equal(crlfDot.hits.length, 0);
    const dotGlob = await runBoth({ query: "TOK_DOT_99", glob: "*.json" });
    assert.deepEqual(dotGlob.hits.map((h) => h.path), ["ok.json"]);
    const explicitDot = await runBoth({ query: "TOK_DOT_99", glob: ".eslintrc.json" });
    assert.equal(explicitDot.hits.length, 0);
    const cjkWord = await runBoth({ query: "^\\w+$", mode: "regex", glob: "cjk.txt" });
    assert.deepEqual(cjkWord.hits.map((h) => h.snippet), ["ASCII_LINE"]);
    const cafeFold = await runBoth({ query: "café", mode: "regex", ignoreCase: true, glob: "cjk.txt" });
    assert.deepEqual(cafeFold.hits.map((h) => h.snippet), ["café_latte", "CAFÉ_UPPER"]);
    for (const eng of ["rg", "node"] as const) {
      for (const badGlob of ["[unclosed", "[]", "[!]", "[z-a]", "*.json\\"]) {
        await assert.rejects(
          () => searchMountedSpaceFiles({ args: S2DocSearchArgsSchema.parse({ query: "ERR", glob: badGlob }), mountedFolders: [m1], secretsDir, kernelDir, redactText: (s) => s, forceEngine: eng }),
          /InvalidGlobPattern/,
          `Expected InvalidGlobPattern for glob=${badGlob} on ${eng}`,
        );
      }
    }

    // 5. Pre-spawn PathGuard & ReDoS rejections (BOTH engines!)
    for (const badSubdir of ["../../etc", "symdir", ".git"]) {
      await assert.rejects(
        () => searchMountedSpaceFiles({ args: S2DocSearchArgsSchema.parse({ query: "ERR", subdir: badSubdir }), mountedFolders: [m1], secretsDir, kernelDir, redactText: (s) => s }),
        /(PathTraversalDenied|SymlinkEscapeDenied|SensitivePathDenied|PathOutsideMountDenied)/,
      );
    }
    await assert.rejects(
      () => searchMountedSpaceFiles({ args: S2DocSearchArgsSchema.parse({ query: "ERR", subdir: "sub" }), mountedFolders: [m1, m2], secretsDir, kernelDir, redactText: (s) => s }),
      /AmbiguousRelativePath/,
    );
    for (const eng of ["rg", "node"] as const) {
      await assert.rejects(
        () => searchMountedSpaceFiles({ args: S2DocSearchArgsSchema.parse({ query: "(a+)+$", mode: "regex" }), mountedFolders: [m1], secretsDir, kernelDir, redactText: (s) => s, forceEngine: eng }),
        /UnsafeRegexPattern/,
      );
    }

    // 6. Live daemon doc_search: zero foreign secret bytes & zero name oracle + UTF-16 safe 300-char clamp
    const faux = fauxProvider({
      provider: "openai",
      models: [{ id: "gpt-4o-mini", contextWindow: 128_000, maxTokens: 4096, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 } }],
    });
    const modelPort = createModelPort({ models: makeFauxModels(faux) });
    const daemon = await createDaemon({ dataDir, port: 0, modelPort, authenticator: createAuth("spc_a") });
    try {
      assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { id: "spc_a", name: "Search A", mountedFolders: [m1] })).status, 201);
      assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { id: "spc_b", name: "Search B" })).status, 201);
      assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/secrets", { name: "FOREIGN_SRCH_B", kind: "generic", value: SEC_B, spaceId: "spc_b" })).status, 201);

      let searchOut: Record<string, unknown> = {};
      faux.setResponses([
        () => fauxAssistantMessage([fauxToolCall("doc_search", { query: "Needle", sources: ["files"], subdir: "sub" }, { id: "tc_w4_srch" })], { stopReason: "toolUse" }),
        (ctx) => {
          searchOut = extractLastToolJson(ctx);
          const wire = JSON.stringify(ctx.messages);
          assert.equal(wire.includes(SEC_B), false, "doc_search wire MUST NOT leak foreign secret");
          assert.equal(wire.includes("FOREIGN_SRCH_B"), false, "doc_search wire MUST NOT leak foreign secret name oracle");
          return fauxAssistantMessage([fauxText("Search clean.")]);
        },
      ]);
      const turnRes = await apiJson(daemon.url, SCOPED_A_TOKEN, "POST", "/api/runtime/turn", {
        spaceId: "spc_a", conversationId: "conv_w4_srch", prompt: "Search sub for Needle",
        explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
      });
      assert.equal(turnRes.status, 200);
      const hits = (searchOut.files ?? []) as Array<{ snippet: string }>;
      assert.equal(hits.length, 1);
      assert.equal(hits[0]!.snippet.isWellFormed(), true, "Truncated astral snippet must be well-formed UTF-16");
      assert.ok(hits[0]!.snippet.length <= 300);
      assert.ok(hits[0]!.snippet.includes("[REDACTED]"));

      // RT-W4-NB1 + QA2-W4-NB1: UnsafeRegexPattern & InvalidGlobPattern enforced upfront even when sources=["notes"] (files inactive)
      let notesReDoSErr = "", notesBadGlobErr = "";
      faux.setResponses([
        () => fauxAssistantMessage([fauxToolCall("doc_search", { query: "(a+)+$", mode: "regex", sources: ["notes"] }, { id: "tc_redos_notes" })], { stopReason: "toolUse" }),
        (ctx) => {
          notesReDoSErr = JSON.stringify(extractLastToolJson(ctx));
          return fauxAssistantMessage([fauxToolCall("doc_search", { query: "ok", glob: "[]", sources: ["notes"] }, { id: "tc_badglob_notes" })], { stopReason: "toolUse" });
        },
        (ctx) => { notesBadGlobErr = JSON.stringify(extractLastToolJson(ctx)); return fauxAssistantMessage([fauxText("Rejected unsafe patterns.")]); },
      ]);
      assert.equal((await apiJson(daemon.url, SCOPED_A_TOKEN, "POST", "/api/runtime/turn", {
        spaceId: "spc_a", conversationId: "conv_w4_redos", prompt: "Search notes regex",
        explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
      })).status, 200);
      assert.ok(notesReDoSErr.includes("UnsafeRegexPattern"), `Expected UnsafeRegexPattern on notes-only doc_search, got: ${notesReDoSErr}`);
      assert.ok(notesBadGlobErr.includes("InvalidGlobPattern"), `Expected InvalidGlobPattern on notes-only doc_search, got: ${notesBadGlobErr}`);
    } finally {
      await daemon.close();
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(m1, { recursive: true, force: true });
    fs.rmSync(m2, { recursive: true, force: true });
    fs.rmSync(externalDir, { recursive: true, force: true });
  }
});

test("W4-4 (#10 Benchmark): 23-task offline resilience gate passes 23/23 and --live fails closed honestly when no API key is configured", async () => {
  const report = await runS2ThreeDomainBenchmark();
  assert.equal(report.results.length, 23, `Expected 23 benchmark tasks, got ${report.results.length}`);
  assert.equal(report.passedGate, true, `Benchmark gate failed: ${JSON.stringify(report.results.filter((r) => !r.passed))}`);
  assert.equal(report.results.filter((r) => r.passed).length, 23);
  assert.equal(report.shopArithmeticPassRate, 1);
  assert.equal(report.resiliencePassRate, 1);

  const savedKey = process.env.OPENAI_API_KEY;
  try {
    delete process.env.OPENAI_API_KEY;
    const liveRes = await runS2LiveBenchmark({
      provider: "openai",
      modelId: "gpt-4o-mini",
      maxCostUsd: 1,
      apiKey: "",
    });
    assert.equal(liveRes.ok, false, "--live without API key MUST fail closed (never fake green)");
    assert.equal(liveRes.exitCode, 1);
    assert.ok(liveRes.markdown.includes("LIVE_BENCHMARK_FAILED"));
  } finally {
    if (savedKey !== undefined) process.env.OPENAI_API_KEY = savedKey;
  }
});
