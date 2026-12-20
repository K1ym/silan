import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { EncryptedPreimageStore } from "../packages/ports/src/fs/index.ts";
import {
  acquireEnvLease,
  CredentialVault,
  getPatternOnlyLeakFirewall,
  OutboundLeakFirewall,
  OutputRedactor,
} from "../packages/secrets/src/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  token: string,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

test("WAVE-D1-SECRETS-1: OutboundLeakFirewall blocks raw, zero-width, URL, Base64 & Hex secrets (Vault + unknown Gitleaks/entropy), preserves AKIAIOSFODNN7EXAMPLE & anti-oracle", () => {
  const fw = new OutboundLeakFirewall();
  const vaultVal = "my_private_vault_secret_alpha_9988";
  fw.setKnownSecrets([{ id: "s1", name: "DB_PASS", value: vaultVal }]);

  const unknownAnthropic = "sk-ant-api03-Zx9Qv7Lm2Np4Rt8Wy1Kb6Cd3Fg5Hj0Mn2Pq";
  const zwSmuggled = `s\u200Bk-ant-api03-Zx9Qv7Lm2Np4Rt8Wy1Kb6Cd3Fg5Hj0Mn2Pq`;
  const urlEncoded = encodeURIComponent(unknownAnthropic);
  const b64Unknown = Buffer.from(unknownAnthropic, "utf8").toString("base64");
  const hexUnknown = Buffer.from(unknownAnthropic, "utf8").toString("hex");
  const b64Vault = Buffer.from(vaultVal, "utf8").toString("base64");
  const hexVault = Buffer.from(vaultVal, "utf8").toString("hex");

  for (const [label, sample] of [
    ["raw-vault", `pass=${vaultVal}`],
    ["b64-vault", `payload=${b64Vault}`],
    ["hex-vault", `hex=${hexVault}`],
    ["raw-anthropic", `key=${unknownAnthropic}`],
    ["zero-width", `key=${zwSmuggled}`],
    ["url-encoded", `q=${urlEncoded}`],
    ["b64-unknown", `blob=${b64Unknown}`],
    ["hex-unknown", `blob=${hexUnknown}`],
    ["aws-example-preserved", "AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE"],
    ["high-entropy-generic", "api_key=9fK2mP7qW4xZ8vB1nR6tY3hJ5cL0dG2s"],
  ] as const) {
    const verdict = fw.inspect(sample);
    assert.equal(verdict.action, "block", `Expected block for ${label}, got ${JSON.stringify(verdict)}`);
    assert.ok(verdict.findings.length >= 1, `Expected findings for ${label}`);
  }

  // Generic placeholder & UUID must NOT false-positive
  assert.equal(fw.inspect("api_key=EXAMPLE_PLACEHOLDER_TOKEN_12345").action, "allow");
  assert.equal(fw.inspect("token=550e8400-e29b-41d4-a716-446655440000").action, "allow");

  // Anti-oracle: pattern-only firewall has ZERO vault knowledge
  const patternOnly = getPatternOnlyLeakFirewall();
  assert.equal(patternOnly.inspect(`pass=${vaultVal}`).action, "allow");
});

test("WAVE-D1-SECRETS-2: RuntimeCredentialLease injects RAM-only env, binds OutputRedactor & zeroes Buffers on finally, revoke & TTL", async () => {
  const dir = makeTempDir("silan-d1-lease-");
  const vault = new CredentialVault({ dataDir: dir });
  try {
    const meta = vault.storeSecret({
      name: "STRIPE_SECRET",
      spaceId: "sp_lease",
      kind: "api_key",
      value: "sk_live_LEASE_RAM_ONLY_1234567890abcdef",
    });

    // 1. withInjectedEnv binds OutputRedactor, never writes process.env, and zeroes buffer in finally
    const redactor = new OutputRedactor();
    const lease1 = await vault.acquireEnvLease({
      callerSpaceId: "sp_lease",
      secretNames: ["STRIPE_SECRET"],
      purpose: "payment_check",
      redactor,
    });
    const rawBufRef = lease1.getBuffer("STRIPE_SECRET");
    assert.equal(rawBufRef.toString("utf8"), "sk_live_LEASE_RAM_ONLY_1234567890abcdef");
    assert.equal(process.env.STRIPE_SECRET, undefined);

    let capturedEnvRef: Record<string, string | undefined> | null = null;
    await lease1.withInjectedEnv({ PATH: "/usr/bin" }, (env) => {
      capturedEnvRef = env;
      assert.equal(env.STRIPE_SECRET, "sk_live_LEASE_RAM_ONLY_1234567890abcdef");
      assert.equal(redactor.redactText(`out=${env.STRIPE_SECRET}`), "out=[REDACTED:STRIPE_SECRET]");
    });
    assert.equal(capturedEnvRef!.STRIPE_SECRET, undefined, "Injected env key must be cleared in finally");
    assert.equal(rawBufRef.every((b) => b === 0), true, "Buffer must be zeroed in finally");
    assert.equal(lease1.isDisposed(), true);
    assert.throws(() => lease1.getBuffer("STRIPE_SECRET"), /LeaseExpiredOrRevoked/);

    // 2. TTL expiry zeroes buffer automatically
    const leaseTtl = await acquireEnvLease(vault, {
      callerSpaceId: "sp_lease",
      secretNames: ["STRIPE_SECRET"],
      purpose: "ttl_test",
      ttlMs: 60,
    });
    const ttlBuf = leaseTtl.getBuffer("STRIPE_SECRET");
    await new Promise((r) => setTimeout(r, 110));
    assert.equal(ttlBuf.every((b) => b === 0), true, "Buffer must be zeroed on TTL expiry");
    assert.equal(leaseTtl.isDisposed(), true);

    // 3. vault.revokeSecret immediately zeroes active lease buffer
    const leaseRev = await acquireEnvLease(vault, {
      callerSpaceId: "sp_lease",
      secretNames: ["STRIPE_SECRET"],
      purpose: "revoke_test",
      ttlMs: 30_000,
    });
    const revBuf = leaseRev.getBuffer("STRIPE_SECRET");
    vault.revokeSecret(meta.id, "sp_lease");
    assert.equal(revBuf.every((b) => b === 0), true, "Buffer must be zeroed immediately on vault.revokeSecret");
    assert.equal(leaseRev.isDisposed(), true);
  } finally {
    vault.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("WAVE-D1-SECRETS-3: POST /api/secrets/scrub-accident wipes 0 bytes across daemon.sqlite, cognition.sqlite (incl. note_sections & checkpoints) & re-encrypts pre-image with intact preHash", async () => {
  const dataDir = makeTempDir("silan-d1-scrub-");
  const folder = makeTempDir("silan-d1-scrub-ws-");
  const token = "silan-d1-scrub-token-0123456789";
  const accidentSecret = "sk-ant-api03-ACCIDENT_LEAKED_TOKEN_9876543210XYZ";
  const daemon = await createDaemon({ dataDir, port: 0, authToken: token });
  try {
    const spRes = await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, token, "POST", "/api/spaces", {
      name: "Scrub Space",
      mountedFolders: [folder],
    });
    const space = spRes.data.space;

    // Seed accidentSecret across ALL stores:
    // 1. daemon.sqlite chat_turns & daemon_events
    daemon.store.recordChatTurn({
      spaceId: space.id,
      compartmentId: space.compartmentId,
      conversationId: "conv_scrub_1",
      turnWeight: "lightweight",
      userPrompt: `Oops I pasted ${accidentSecret}`,
      assistantReply: `Saw ${accidentSecret}`,
      provider: "test",
      modelId: "test",
    });
    daemon.store.emitEvent({
      type: "runtime.turn",
      spaceId: space.id,
      authorityEpoch: daemon.kernel.getAuthorityEpoch(),
      payload: { leaked: accidentSecret },
    });

    // 2. cognition.sqlite memory_entries + memory_fts + conversation_checkpoints
    daemon.memoryStore.upsertEntry({
      compartmentId: space.compartmentId,
      scope: "space",
      spaceId: space.id,
      layer: "L2",
      title: `Key note ${accidentSecret}`,
      content: `Leaked in memory: ${accidentSecret}`,
      provenance: "stated",
      worldScope: "real",
      evidenceQuote: `Quote ${accidentSecret}`,
      confidence: 0.9,
    });
    daemon.memoryStore.saveCheckpoint({
      conversationId: "conv_scrub_1",
      spaceId: space.id,
      summaryText: `Checkpoint mentions ${accidentSecret}`,
      snapshot: { key: accidentSecret },
      touchedCompartments: [space.compartmentId],
    });

    // 3. cognition.sqlite notes + note_blocks + note_sections + note_fts
    const note = daemon.noteStore.createNote({
      spaceId: space.id,
      compartmentId: space.compartmentId,
      title: `Note title ${accidentSecret}`,
      author: "user",
      actorId: "human:local",
      blocks: [
        { kind: "heading", headingLevel: 1, content: `Section ${accidentSecret}`, author: "user", actorId: "human:local" },
        { kind: "paragraph", content: `Body with ${accidentSecret}`, author: "user", actorId: "human:local" },
      ],
    });

    // 4. cognition.sqlite plan_runs.goal
    await apiJson(daemon.url, token, "POST", `/api/spaces/${space.id}/plans`, {
      goal: `Rotate ${accidentSecret}`,
      steps: [{ id: "st_1", title: `Scrub ${accidentSecret}`, actionKind: "inspect", effectClass: "pure_read", assumptionIds: [] }],
    });

    // 5. Encrypted pre-image: write file with accidentSecret, then overwrite so pre-image holds accidentSecret
    fs.writeFileSync(path.join(folder, "leak.txt"), `Before overwrite: ${accidentSecret}`);
    const wRes = await apiJson<{ effectId: string }>(daemon.url, token, "POST", `/api/spaces/${space.id}/files/write`, {
      path: "leak.txt",
      content: "Clean file content",
    });
    assert.equal(wRes.status, 200);

    // Execute POST /api/secrets/scrub-accident
    const scrubRes = await apiJson<{
      scrubbedCountByStore: Record<string, number>;
      fingerprintSha256: string;
      detectedKinds: string[];
      rotationWarning: string;
    }>(daemon.url, token, "POST", "/api/secrets/scrub-accident", {
      spaceId: space.id,
      literalText: accidentSecret,
    });
    assert.equal(scrubRes.status, 200);
    assert.ok(scrubRes.data.scrubbedCountByStore.daemon_chat_turns >= 1);
    assert.ok(scrubRes.data.scrubbedCountByStore.daemon_events >= 1);
    assert.ok(scrubRes.data.scrubbedCountByStore.cognition_memory >= 1);
    assert.ok(scrubRes.data.scrubbedCountByStore.cognition_notes >= 1);
    assert.ok(scrubRes.data.scrubbedCountByStore.cognition_checkpoints >= 1);
    assert.ok(scrubRes.data.scrubbedCountByStore.cognition_plans >= 1);
    assert.equal(scrubRes.data.scrubbedCountByStore.preimages, 1);
    assert.ok(scrubRes.data.detectedKinds.includes("anthropic_api_key"));
    assert.match(scrubRes.data.rotationWarning, /rotate this credential upstream immediately/i);

    // Verify 0 raw bytes on disk in daemon.sqlite & cognition.sqlite (+ WALs)
    const needle = Buffer.from(accidentSecret, "utf8");
    for (const file of ["daemon.sqlite", "daemon.sqlite-wal", "cognition.sqlite", "cognition.sqlite-wal"]) {
      const p = path.join(dataDir, file);
      if (fs.existsSync(p)) {
        assert.equal(fs.readFileSync(p).includes(needle), false, `Raw secret survived in ${file}!`);
      }
    }

    // Verify note_sections & note_blocks.content_hash stay consistent and scrubbed
    const scrubbedNote = daemon.noteStore.getNote(note.id, { spaceId: space.id });
    assert.ok(scrubbedNote);
    assert.equal(scrubbedNote.title.includes(accidentSecret), false);
    assert.ok(scrubbedNote.sections.every((s) => !s.title.includes(accidentSecret) && !s.summary.includes(accidentSecret)));

    // Verify EncryptedPreimageStore.loadSnapshot integrity (recomputed preHash passes!)
    const preStore = new EncryptedPreimageStore({
      kernel: daemon.kernel,
      spaceId: space.id,
      compartmentId: space.compartmentId,
      dir: path.join(dataDir, "preimages"),
    });
    const loaded = preStore.loadSnapshot(wRes.data.effectId);
    assert.equal(loaded.content.toString("utf8").includes(accidentSecret), false);
    assert.ok(loaded.content.toString("utf8").includes("[REDACTED:ACCIDENT]"));
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("WAVE-D1-SECRETS-R1: D1-B4 anti-stuffing/composite/mixed scrub, D1-B5 epoch-bump lease zeroing, D1-B6 linear zero-width scrub & undo_ref_json", async () => {
  // D1-B4: 2.7 KB identifier-stuffed Base64, git-SHA-stuffed Hex, URL-encoded/ZW Base64 & mixed Vault+Gitleaks scrubbedText
  const fw = new OutboundLeakFirewall();
  const vaultSec = "my_super_secret_vault_val_999";
  fw.setKnownSecrets([{ id: "v1", name: "VAULT_SEC", value: vaultSec }]);
  const anthropic = "sk-ant-api03-Zx9Qv7Lm2Np4Rt8Wy1Kb6Cd3Fg5Hj0Mn2Pq";
  const b64Anthropic = Buffer.from(anthropic, "utf8").toString("base64");
  const hexAnthropic = Buffer.from(anthropic, "utf8").toString("hex");

  const stuffedB64 = fw.inspect(`${"internationalization ".repeat(140)}${b64Anthropic}`);
  assert.equal(stuffedB64.action, "block", "Identifier-stuffed Base64 secret MUST be blocked");

  const fakeSha = "deadbeef0123456789abcdef0123456789abcdef";
  const stuffedHex = fw.inspect(`${`${fakeSha} `.repeat(140)}${hexAnthropic}`);
  assert.equal(stuffedHex.action, "block", "Git-SHA-stuffed Hex secret MUST be blocked");

  const urlEncodedB64 = fw.inspect(`q=${encodeURIComponent(`${b64Anthropic}==`).replace(/%3D/g, "%3D")}`);
  assert.equal(urlEncodedB64.action, "block", "URL-encoded Base64 secret MUST be blocked");

  const zwSplitB64 = fw.inspect(`q=${b64Anthropic.slice(0, 12)}\u200B${b64Anthropic.slice(12)}`);
  assert.equal(zwSplitB64.action, "block", "Zero-width-split Base64 secret MUST be blocked");

  const ghp = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456";
  const mixed = fw.inspect(`v=${vaultSec} ghp=${ghp}`);
  assert.equal(mixed.action, "block");
  assert.equal(mixed.scrubbedText.includes(vaultSec), false, "Vault secret must be scrubbed in mixed payload");
  assert.equal(mixed.scrubbedText.includes(ghp), false, "Gitleaks PAT must ALSO be scrubbed in mixed payload");

  // D1-B5 & D1-B6 against live Daemon
  const dataDir = makeTempDir("silan-d1-sec-r1-");
  const folder = makeTempDir("silan-d1-sec-r1-ws-");
  const token = "silan-d1-sec-r1-token-0123456789";
  const daemon = await createDaemon({ dataDir, port: 0, authToken: token });
  try {
    const spA = (await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, token, "POST", "/api/spaces", {
      name: "Lease Space A", mountedFolders: [folder],
    })).data.space;
    const spB = (await apiJson<{ space: { id: string } }>(daemon.url, token, "POST", "/api/spaces", { name: "Lease Space B" })).data.space;

    daemon.vault.storeSecret({ name: "API_KEY_A", spaceId: spA.id, kind: "api_key", value: "sk_live_SPACE_A_LEASE_SECRET_1234" });
    daemon.vault.storeSecret({ name: "API_KEY_B", spaceId: spB.id, kind: "api_key", value: "sk_live_SPACE_B_LEASE_SECRET_5678" });

    const leaseA = await daemon.vault.acquireEnvLease({
      callerSpaceId: spA.id, secretNames: ["API_KEY_A"], purpose: "run_a",
      getAuthorityEpoch: () => daemon.kernel.getAuthorityEpoch(),
    });
    const leaseB = await daemon.vault.acquireEnvLease({
      callerSpaceId: spB.id, secretNames: ["API_KEY_B"], purpose: "run_b",
    });
    const bufA = leaseA.getBuffer("API_KEY_A");
    const bufB = leaseB.getBuffer("API_KEY_B");

    const mndA = (await apiJson<{ mandate: { id: string } }>(daemon.url, token, "POST", "/api/mandates", {
      spaceId: spA.id, title: "M1", statement: "Original",
    })).data.mandate;
    const flipRes = await apiJson(daemon.url, token, "POST", `/api/mandates/${mndA.id}/flip`, { reason: "Revoked" });
    assert.equal(flipRes.status, 200);

    // Space A lease is immediately disposed & zeroed; Space B lease stays active
    assert.equal(leaseA.isDisposed(), true);
    assert.equal(bufA.every((b) => b === 0), true, "Space A lease buffer MUST be zeroed on Mandate flip");
    assert.throws(() => leaseA.getBuffer("API_KEY_A"), /LeaseExpiredOrRevoked/);
    assert.equal(leaseB.isDisposed(), false);
    assert.equal(bufB.toString("utf8"), "sk_live_SPACE_B_LEASE_SECRET_5678");
    leaseB.dispose();

    // D1-B6: Zero-width-only input rejected 400 in linear time; zero-width-tainted secret scrubs clean literal + undo_ref_json!
    const zwOnlyStart = performance.now();
    const zwOnly = await apiJson<{ error: string }>(daemon.url, token, "POST", "/api/secrets/scrub-accident", {
      spaceId: spA.id, literalText: `${"\u200B".repeat(40)}ab`,
    });
    assert.equal(zwOnly.status, 400);
    assert.ok(performance.now() - zwOnlyStart < 500);

    const cleanSecret = "sk-ant-api03-ZW_SCRUB_REGRESSION_9876543210ABC";
    const taintedSecret = `s\u200Bk\u200B-ant-api03-ZW_SCRUB_REGRESSION_9876543210ABC`;

    daemon.store.recordChatTurn({
      spaceId: spA.id, compartmentId: spA.compartmentId, conversationId: "c_zw", turnWeight: "lightweight",
      userPrompt: `clean=${cleanSecret}`, assistantReply: `hex=${Buffer.from(cleanSecret, "utf8").toString("hex")}`,
      provider: "test", modelId: "test",
    });
    const pRun = (await apiJson<{ run: { id: string } }>(daemon.url, token, "POST", `/api/spaces/${spA.id}/plans`, {
      goal: "Undo ref scrub",
      steps: [{ id: "U1", title: "Step", actionKind: "draft", effectClass: "reversible", assumptionIds: [] }],
    })).data.run;
    await apiJson(daemon.url, token, "POST", `/api/plans/${pRun.id}/steps/U1/dispatch`, {});
    await apiJson(daemon.url, token, "POST", `/api/plans/${pRun.id}/steps/U1/verify`, {
      undoRef: { leakedToken: cleanSecret },
    });

    const tScrub = performance.now();
    const scrubRes = await apiJson<{ scrubbedCountByStore: Record<string, number> }>(daemon.url, token, "POST", "/api/secrets/scrub-accident", {
      spaceId: spA.id, literalText: taintedSecret,
    });
    assert.equal(scrubRes.status, 200);
    assert.ok(performance.now() - tScrub < 2000);
    assert.ok(scrubRes.data.scrubbedCountByStore.daemon_chat_turns >= 1);
    assert.ok(scrubRes.data.scrubbedCountByStore.cognition_plans >= 1);
    assert.equal(fs.readFileSync(path.join(dataDir, "daemon.sqlite")).includes(Buffer.from(cleanSecret)), false);
    assert.equal(fs.readFileSync(path.join(dataDir, "cognition.sqlite")).includes(Buffer.from(cleanSecret)), false);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
