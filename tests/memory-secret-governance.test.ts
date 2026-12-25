import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { DaemonEvent } from "../packages/contracts/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";

type ApiRes = { status: number; json: Record<string, unknown>; raw: string };

const syn = (parts: readonly string[], sep = ""): string => parts.join(sep);

async function apiJson(
  baseUrl: string,
  token: string,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<ApiRes> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const raw = await res.text();
  return { status: res.status, json: raw ? (JSON.parse(raw) as Record<string, unknown>) : {}, raw };
}

function assertBlocked(
  res: ApiRes,
  rawFragment: string,
  expectedKind: string,
  label: string,
  opts?: { maskedPreview?: string; forbidKind?: string },
): void {
  assert.equal(res.status, 400, `${label}: expected 400, got ${res.status}`);
  assert.equal(res.json.error, "SecretPasteBlocked", `${label}: expected SecretPasteBlocked`);
  assert.equal(res.json.clean, false, `${label}: expected clean=false`);
  assert.equal(res.raw.includes(rawFragment), false, `${label}: response leaked raw canary`);
  const findings = res.json.findings as Array<{ kind: string; maskedPreview?: string; secretName?: string }>;
  const hit = Array.isArray(findings) ? findings.find((f) => f.kind === expectedKind) : undefined;
  assert.ok(hit, `${label}: missing kind ${expectedKind} in ${JSON.stringify(findings)}`);
  if (opts?.maskedPreview) assert.equal(hit.maskedPreview, opts.maskedPreview, `${label}: unexpected preview`);
  if (opts?.forbidKind) {
    assert.equal(findings.some((f) => f.kind === opts.forbidKind), false, `${label}: duplicate ${opts.forbidKind}`);
  }
}

test("BUG04: /api/memory deterministic secret governance", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-bug04-"));
  const humanToken = "silan_bug04_human_token_0123456789";
  const workerBToken = "silan_bug04_worker_b_token_0123456";
  const daemon = await createDaemon({
    dataDir: dir,
    host: "127.0.0.1",
    port: 0,
    authenticator: (req) => {
      const bearer = req.authorization?.replace(/^Bearer\s+/i, "").trim();
      if (bearer === humanToken) return { ok: true, principal: "human", isHuman: true };
      if (bearer === workerBToken) return { ok: true, principal: "worker_b", isHuman: false, spaceId: "spc_b" };
      return { ok: false };
    },
  });

  try {
    for (const id of ["spc_det", "spc_neg", "spc_a", "spc_b"]) {
      assert.equal((await apiJson(daemon.url, humanToken, "POST", "/api/spaces", { id, name: id })).status, 201);
    }

    const plainSk = syn(["sk", "0123456789AbCdEf0123456789GhIjKl"], "-");
    const zwSkTail = "SyntheticZeroWidthCanary9876543210";
    const zwSkProj = syn(["sk", "\u200Bproj", zwSkTail], "-");
    const antSk = syn(["sk", "ant", "api03", "SyntheticAntCanary1234567890"], "-");
    const narrowSkTestSeg = syn(["sk-test-", "FAKE_1234_5678_9012"]);
    const narrowSkLiveUnder = syn(["sk-live_", "9a8B7c6D5e4F3g2H1i0J"]);
    const narrowSkOrgSeg = syn(["sk-org-", "a1b2c3d4-98765432-ef01"]);
    const narrowSkZwTail = "Z9y8X7w6V5u4T3s2R1q0";
    const narrowSkZw = syn(["sk-\u200Btest-", narrowSkZwTail]);
    const gitlabPat = syn(["glpat", "AbCdEf1234567890GhIjKl"], "-");
    const npmTok = syn(["npm", "aB1cD2eF3gH4iJ5kL6mN7oP8qR9sT0uV"], "_");
    const hfTok = syn(["hf", "zY9xW8vU7tS6rQ5pO4nM3lK2jI1hG0fE"], "_");
    const jwtTok = syn(["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJzeW50aGV0aWMifQ", "SyntheticSigCanary12345678"], ".");

    await t.test("BUG04-1: POST/PATCH blocks unregistered sk- and deterministic patterns across all writable fields", async () => {
      const base = { spaceId: "spc_det", title: "Clean", content: "Clean", evidenceQuote: "Clean" };
      const postCases: ReadonlyArray<
        [string, string, string, Record<string, unknown>, { maskedPreview?: string; forbidKind?: string }?]
      > = [
        ["POST content plain sk-", plainSk, "openai_api_key", { ...base, content: `Sample ${plainSk}` }, { forbidKind: "sk_prefixed_secret" }],
        ["POST title zero-width sk-proj-", zwSkTail, "openai_api_key", { ...base, title: `Key ${zwSkProj}` }, { forbidKind: "sk_prefixed_secret" }],
        ["POST content narrow sk-test- seg", narrowSkTestSeg, "sk_prefixed_secret", { ...base, content: `Note ${narrowSkTestSeg}` }, { maskedPreview: "sk-***" }],
        ["POST tags narrow sk-live_", narrowSkLiveUnder, "sk_prefixed_secret", { ...base, tags: ["cfg", narrowSkLiveUnder] }, { maskedPreview: "sk-***" }],
        ["POST title narrow zero-width sk-test-", narrowSkZwTail, "sk_prefixed_secret", { ...base, title: `Ref ${narrowSkZw}` }, { maskedPreview: "sk-***" }],
        ["POST tags gitlab_pat", gitlabPat, "gitlab_pat", { ...base, tags: ["ci", gitlabPat] }],
        ["POST sourceRef huggingface_token", hfTok, "huggingface_token", { ...base, sourceRef: `ref://${hfTok}` }],
        ["POST evidenceQuote jwt_token", jwtTok, "jwt_token", { ...base, evidenceQuote: `Bearer ${jwtTok}` }],
      ];
      for (const [label, frag, kind, body, opts] of postCases) {
        assertBlocked(await apiJson(daemon.url, humanToken, "POST", "/api/memory", body), frag, kind, label, opts);
      }

      const emptyList = await apiJson(daemon.url, humanToken, "GET", "/api/memory?spaceId=spc_det");
      assert.equal(emptyList.status, 200);
      assert.deepStrictEqual(emptyList.json.entries, []);
      assert.equal(emptyList.json.total, 0);

      const created = await apiJson(daemon.url, humanToken, "POST", "/api/memory", {
        ...base,
        sourceRef: "notes/winter.md",
        tags: ["winter"],
      });
      assert.equal(created.status, 201);
      const id = (created.json.entry as { id: string }).id;

      const patchCases: ReadonlyArray<
        [string, string, string, Record<string, unknown>, { maskedPreview?: string; forbidKind?: string }?]
      > = [
        ["PATCH content plain sk-", plainSk, "openai_api_key", { content: `Updated ${plainSk}` }, { forbidKind: "sk_prefixed_secret" }],
        ["PATCH content narrow sk-org-", narrowSkOrgSeg, "sk_prefixed_secret", { content: `Org ${narrowSkOrgSeg}` }, { maskedPreview: "sk-***" }],
        ["PATCH sourceRef narrow sk-test- zw", narrowSkZwTail, "sk_prefixed_secret", { sourceRef: `src/${narrowSkZw}` }, { maskedPreview: "sk-***" }],
        ["PATCH tags npm_access_token", npmTok, "npm_access_token", { tags: ["winter", npmTok] }],
        ["PATCH sourceRef sk-ant-", antSk, "anthropic_api_key", { sourceRef: `src/${antSk}` }, { forbidKind: "sk_prefixed_secret" }],
      ];
      for (const [label, frag, kind, patch, opts] of patchCases) {
        assertBlocked(await apiJson(daemon.url, humanToken, "PATCH", `/api/memory/${id}`, patch), frag, kind, label, opts);
      }

      const persisted = (await apiJson(daemon.url, humanToken, "GET", `/api/memory/${id}?spaceId=spc_det`)).json
        .entry as { revision: number; content: string; sourceRef: string; tags: string[] };
      assert.equal(persisted.revision, 1);
      assert.equal(persisted.content, "Clean");
      assert.equal(persisted.sourceRef, "notes/winter.md");
      assert.deepStrictEqual(persisted.tags, ["winter"]);

      const events = ((await apiJson(daemon.url, humanToken, "GET", "/api/events?afterCursor=0")).json
        .events as DaemonEvent[]).filter((e) => e.type === "secret.scan_blocked");
      assert.equal(events.length, postCases.length + patchCases.length);
      const sources = new Set(events.map((e) => (e.payload as { source?: string }).source));
      assert.deepStrictEqual(sources, new Set(["memory.upsert", "memory.update"]));
      const rawEvents = JSON.stringify(events);
      for (const frag of [plainSk, zwSkTail, antSk, narrowSkTestSeg, narrowSkLiveUnder, narrowSkOrgSeg, narrowSkZwTail, gitlabPat, npmTok, hfTok, jwtTok]) {
        assert.equal(rawEvents.includes(frag), false, "audit events leaked raw canary");
      }
    });

    await t.test("BUG04-2: requiresEntropy generic rules, short sk- examples, and normal slugs are not rejected", async () => {
      const highEntropy = "q8W3eR6tY9uI2oP5aS8dF1gH4jK7lZ0x";
      const safeSkInputs = [
        "sk-test-FAKE",
        "sk-test-FAKE...",
        "sk-test-FAKE…",
        "sk-SK",
        "sk-test-1234",
        "sk-winter-issue-cover-draft-final",
        "sk-Winter-Issue-Cover-Draft-Final",
        "sk-2026-12-24-meeting-notes-draft",
        "sk-report-Q4-2026-summary-final-v1",
        "sk-meeting-2026-12-24-Q4-Summary",
        "sk-invoice-20261224-client-draft",
        "sk-doc-SilanWorkspaceNote-final",
      ];
      const allowedBodies = [
        { content: `Authorization: Bearer ${highEntropy}` },
        { content: `api_key=${highEntropy}` },
        { content: `refresh_token: ${highEntropy}` },
        {
          title: "sk-doc-SilanWorkspaceNote-final",
          content: `commit fd0f6d0ff7bafe7d949298f35308070b58a7e0ff, id 550e8400-e29b-41d4-a716-446655440000, https://docs.example.org/handbook/v1 ${safeSkInputs.join(" ")}`,
          sourceRef: "sk-invoice-20261224-client-draft",
          tags: ["baseline", "sk-meeting-2026-12-24-Q4-Summary", "sk-SK"],
        },
      ];
      let lastId = "";
      for (const extra of allowedBodies) {
        const res = await apiJson(daemon.url, humanToken, "POST", "/api/memory", {
          spaceId: "spc_neg",
          title: "Neg",
          evidenceQuote: "Quote",
          ...extra,
        });
        assert.equal(res.status, 201, `expected allowed, got ${res.status}: ${res.raw}`);
        lastId = (res.json.entry as { id: string }).id;
      }
      const patchOk = await apiJson(daemon.url, humanToken, "PATCH", `/api/memory/${lastId}`, {
        content: `token=${highEntropy}`,
        sourceRef: null,
        pinned: true,
      });
      assert.equal(patchOk.status, 200);
    });

    await t.test("BUG04-3: registered vault blocking holds with zero cross-space vault oracle", async () => {
      const vaultCanary = syn(["vault", "canary", "alpha", "918273645"], "-");
      const sec = await apiJson(daemon.url, humanToken, "POST", "/api/secrets", {
        name: "SPACE_A_CANARY",
        spaceId: "spc_a",
        kind: "api_key",
        value: vaultCanary,
      });
      assert.equal(sec.status, 201);

      const humanBlocked = await apiJson(daemon.url, humanToken, "POST", "/api/memory", {
        spaceId: "spc_a",
        title: "Vault check",
        content: `Opaque ${vaultCanary}`,
        evidenceQuote: "Quote",
      });
      assertBlocked(humanBlocked, vaultCanary, "known_vault_secret", "human registered vault secret");
      assert.ok(
        (humanBlocked.json.findings as Array<{ secretName?: string }>).some(
          (f) => f.secretName === "SPACE_A_CANARY",
        ),
      );

      // Space-scoped non-human caller in spc_b gets no cross-space vault oracle for spc_a's secret
      const noOracle = await apiJson(daemon.url, workerBToken, "POST", "/api/memory", {
        spaceId: "spc_b",
        title: "Anti-oracle",
        content: `Opaque ${vaultCanary}`,
        evidenceQuote: "Quote",
      });
      assert.equal(noOracle.status, 201, `cross-space vault oracle leaked: ${noOracle.raw}`);

      // Same non-human caller IS blocked on public unregistered sk- pattern
      const patternBlocked = await apiJson(daemon.url, workerBToken, "POST", "/api/memory", {
        spaceId: "spc_b",
        title: "Public sk- pattern",
        content: `Synthetic ${plainSk}`,
        evidenceQuote: "Quote",
      });
      assertBlocked(patternBlocked, plainSk, "openai_api_key", "worker_b unregistered plain sk-");
    });
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
