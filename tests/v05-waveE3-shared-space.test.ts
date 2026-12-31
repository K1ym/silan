import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { runCli } from "../apps/cli/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import type { ClockSource } from "../packages/kernel/src/index.ts";
import {
  createStandbyRelayServer,
  makeSharedSpaceRecordId,
  parseSharedSpaceRecordId,
  sealE2eeEnvelope,
} from "../packages/ports/src/index.ts";
import { waitFor } from "./helpers/wait-for.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeManualClock(startMs = 1_750_000_000_000): ClockSource & { advance(ms: number): void } {
  let wall = startMs;
  let boot = 100_000;
  return {
    wallNowMs: () => wall,
    bootNowMs: () => boot,
    monoNowMs: () => boot,
    bootSessionId: () => "boot-e3-test",
    advance(ms: number) {
      wall += ms;
      boot += ms;
    },
  };
}

async function apiJson<T>(
  baseUrl: string,
  token: string,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}

test("E3-SS1 & SS2: Legacy cmp_shared_* personal compat, new personal block, and Mode A 0-leak isolation across ALL endpoints (R4-01)", async () => {
  const dataDir = makeTempDir("silan-e3-ss-modea-");
  const faux = fauxProvider({
    models: [{ id: "faux-m1", reasoning: false, contextWindow: 128_000, maxTokens: 4096 }],
  });
  faux.setResponses([
    fauxAssistantMessage("Shared Mode A response only.", { stopReason: "stop" }),
    fauxAssistantMessage("Quick summon shared response.", { stopReason: "stop" }),
    fauxAssistantMessage("Shared runtime turn response.", { stopReason: "stop" }),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);
  const fauxModel = faux.getModel()!;

  const daemon = await createDaemon({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    authToken: "tok_e3_modea_secret_123456",
    models,
    defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
  });
  const tok = daemon.authToken!;
  try {
    // 1. Legacy pre-v0.5 personal Space with cmp_shared_* prefix stays personal & works
    const now = Date.now();
    daemon.store
      .getDatabase()
      .prepare(
        `INSERT INTO spaces(id, name, description, status, space_kind, compartment_id, mounted_folders_json, is_code_space, tags_json, created_at_ms, updated_at_ms)
         VALUES ('spc_legacy', 'Legacy Shared Name Personal', NULL, 'active', 'personal', 'cmp_shared_legacy_01', '[]', 0, '[]', ?, ?)`,
      )
      .run(now, now);
    const legacyGet = await apiJson<{ space: { id: string; spaceKind: string; compartmentId: string } }>(
      daemon.url, tok, "GET", "/api/spaces/spc_legacy",
    );
    assert.equal(legacyGet.status, 200);
    assert.equal(legacyGet.data.space.spaceKind, "personal");

    // New personal POST /api/spaces MUST reject cmp_shared_*
    const newPersonalBlocked = await apiJson<{ error: string }>(daemon.url, tok, "POST", "/api/spaces", {
      name: "Blocked Personal",
      compartmentId: "cmp_shared_blocked_new",
    });
    assert.equal(newPersonalBlocked.status, 403);
    assert.ok(newPersonalBlocked.data.error.includes("ReservedCompartmentId"));

    // 2. Seed personal Space P, global memory, personal Bot private memory, TensionCard, and Shared Space S
    const pSpace = (await apiJson<{ space: { id: string; compartmentId: string } }>(
      daemon.url, tok, "POST", "/api/spaces", { name: "Personal Private Space" },
    )).data.space;

    const pBot = (await apiJson<{ bot: { id: string; compartmentId: string } }>(
      daemon.url, tok, "POST", "/api/bots", { name: "PersonalAdvisor", handle: "personal-advisor", personaPrompt: "Personal advisor.", disclosurePolicy: { shareWithBrain: true } },
    )).data.bot;

    const CANARY_GLOBAL = "MODEA_CANARY_GLOBAL_TAX_4411";
    const CANARY_PERSONAL = "MODEA_CANARY_PERSONAL_BANK_5522";
    const CANARY_BOT = "MODEA_CANARY_BOT_PRIVATE_6633";
    const CANARY_SHARED = "MODEA_SHARED_ALLOWED_7744";

    const gMem = (await apiJson<{ entry: { id: string } }>(daemon.url, tok, "POST", "/api/memory", {
      scope: "global", layer: "L0", title: "Global Tax", content: CANARY_GLOBAL, evidenceQuote: CANARY_GLOBAL, provenance: "stated", confidence: 0.95,
    })).data.entry;
    const pMem = (await apiJson<{ entry: { id: string } }>(daemon.url, tok, "POST", "/api/memory", {
      spaceId: pSpace.id, scope: "space", layer: "L0", title: "Personal Bank", content: CANARY_PERSONAL, evidenceQuote: CANARY_PERSONAL, provenance: "stated", confidence: 0.95,
    })).data.entry;
    const bMem = (await apiJson<{ entry: { id: string } }>(daemon.url, tok, "POST", "/api/memory", {
      botId: pBot.id, scope: "bot", layer: "L0", title: "Bot Secret", content: CANARY_BOT, evidenceQuote: CANARY_BOT, provenance: "stated", confidence: 0.95,
    })).data.entry;

    daemon.tensionStore.extractAndSaveWrapUp({
      spaceId: pSpace.id,
      compartmentId: pSpace.compartmentId,
      nowMs: Date.now(),
      candidates: [{
        predicate: "speed_vs_reversibility",
        deNounedSkeleton: "Personal tension analogy skeleton MODEA_CANARY_TENSION",
        evidenceQuote: "Personal tension evidence MODEA_CANARY_TENSION",
        spaceId: pSpace.id,
        compartmentId: pSpace.compartmentId,
        confidence: 0.9,
      }],
    });

    const shRes = await apiJson<{ space: { id: string; spaceKind: string; compartmentId: string } }>(
      daemon.url, tok, "POST", "/api/shared-spaces", { name: "Team Shared Space" },
    );
    assert.equal(shRes.status, 201);
    assert.equal(shRes.data.space.spaceKind, "shared");
    const shId = shRes.data.space.id;

    await apiJson(daemon.url, tok, "POST", "/api/memory", {
      spaceId: shId, scope: "space", layer: "L0", title: "Shared Team Note", content: CANARY_SHARED, evidenceQuote: CANARY_SHARED, provenance: "stated", confidence: 0.9,
    });
    const synRes = await apiJson(daemon.url, tok, "POST", `/api/spaces/${shId}/synthesis`, { sections: {} });
    assert.equal(synRes.status, 201);

    const assertNoCanaries = (label: string, payload: unknown) => {
      const text = JSON.stringify(payload);
      for (const c of [CANARY_GLOBAL, CANARY_PERSONAL, CANARY_BOT, "MODEA_CANARY_TENSION"]) {
        assert.equal(text.includes(c), false, `${label} leaked personal canary '${c}'`);
      }
    };

    // Endpoint 1: GET /api/memory?spaceId=shId
    const memList = await apiJson(daemon.url, tok, "GET", `/api/memory?spaceId=${shId}&allowCrossSpace=true&callerMode=silan_brain`);
    assert.equal(memList.status, 200);
    assertNoCanaries("GET /api/memory", memList.data);

    // Endpoint 2: POST /api/memory/search (even with allowCrossSpace + disclosedMemoryIds!)
    const memSearch = await apiJson(daemon.url, tok, "POST", "/api/memory/search", {
      spaceId: shId, query: "MODEA_CANARY", allowCrossSpace: true, disclosedMemoryIds: [gMem.id, pMem.id, bMem.id], disclosedCompartmentIds: [pSpace.compartmentId, pBot.compartmentId],
    });
    assert.equal(memSearch.status, 200);
    assertNoCanaries("POST /api/memory/search", memSearch.data);

    // Endpoint 3: GET /api/memory/window?spaceId=shId
    const memWin = await apiJson(daemon.url, tok, "GET", `/api/memory/window?spaceId=${shId}&allowCrossSpace=true`);
    assert.equal(memWin.status, 200);
    assertNoCanaries("GET /api/memory/window", memWin.data);
    assert.ok(JSON.stringify(memWin.data).includes(CANARY_SHARED));

    // Endpoint 4: Direct-ID GET /api/memory/:id?spaceId=shId
    for (const badId of [gMem.id, pMem.id, bMem.id]) {
      const direct = await apiJson(daemon.url, tok, "GET", `/api/memory/${badId}?spaceId=${shId}&allowCrossSpace=true`);
      assert.equal(direct.status, 404, `Direct-ID read of ${badId} in Shared Space must fail closed 404`);
    }

    // Endpoint 5: POST /api/memory with non-`space` scopes OR cross-compartment lineage links targeting Shared Space MUST fail closed (`RT-E3-B3` + `QA-E3-B4`)
    const globalWrite = await apiJson<{ error: string }>(daemon.url, tok, "POST", "/api/memory", {
      spaceId: shId, scope: "global", layer: "L1", title: "Bad", content: "bad", evidenceQuote: "bad", provenance: "stated", confidence: 0.9,
    });
    assert.equal(globalWrite.status, 403);
    assert.ok(globalWrite.data.error.includes("SharedSpaceGlobalWriteBlocked"));

    const botInSpaceWrite = await apiJson<{ error: string }>(daemon.url, tok, "POST", "/api/memory", {
      spaceId: shId, botId: pBot.id, scope: "botInSpace", layer: "L1", title: "BadBot", content: "bad", evidenceQuote: "bad", provenance: "stated", confidence: 0.9,
    });
    assert.equal(botInSpaceWrite.status, 403);
    assert.ok(botInSpaceWrite.data.error.includes("SharedSpacePersonalBotBlocked"));

    const crossLinkWrite = await apiJson<{ error: string }>(daemon.url, tok, "POST", "/api/memory", {
      spaceId: shId, scope: "space", layer: "L1", title: "CrossLink", content: "bad", evidenceQuote: "bad",
      provenance: "stated", confidence: 0.9, links: [{ targetMemoryId: pMem.id, relation: "supports", andGroup: 0 }],
    });
    assert.equal(crossLinkWrite.status, 404, "Shared Space memory cannot link to Personal Space memory");

    // Global personal suppression must NOT block/leak into Shared Space writes (`RT-E3-B3`)
    await apiJson(daemon.url, tok, "POST", "/api/memory/suppress", {
      scope: "global", topicPattern: "SHARED_SUPPRESSION_ISOLATION_TOKEN", reason: "Personal suppression only", blockAllProvenance: true,
    });
    const sharedSupProbe = await apiJson(daemon.url, tok, "POST", "/api/memory", {
      spaceId: shId, scope: "space", layer: "L1", title: "Shared Topic",
      content: "SHARED_SUPPRESSION_ISOLATION_TOKEN allowed in Shared Space",
      evidenceQuote: "SHARED_SUPPRESSION_ISOLATION_TOKEN", provenance: "stated", confidence: 0.9,
    });
    assert.equal(sharedSupProbe.status, 201, "Personal cmp_global suppression must not leak into Shared Space");

    // Personal Vault secret must NOT trigger 400 scanner oracle OR [REDACTED:<name>] response oracle inside Shared Space (`RT-E3-B3` + `QA-E3-R2-B2`)
    const personalVaultSecret = "MY_PERSONAL_VAULT_SECRET_NON_REGEX_998877";
    const storeSecRes = await apiJson(daemon.url, tok, "POST", "/api/secrets", {
      name: "personal_custom_secret", spaceId: pSpace.id, kind: "api_key", value: personalVaultSecret,
    });
    assert.equal(storeSecRes.status, 201);
    const sharedMemVaultProbe = await apiJson<{ entry: { content: string } }>(daemon.url, tok, "POST", "/api/memory", {
      spaceId: shId, scope: "space", layer: "L1", title: "Vault Oracle Check",
      content: `Neutral token ${personalVaultSecret}`, evidenceQuote: `Neutral token ${personalVaultSecret}`, provenance: "stated", confidence: 0.9,
    });
    assert.equal(sharedMemVaultProbe.status, 201);
    assert.equal(JSON.stringify(sharedMemVaultProbe.data).includes("[REDACTED:personal_custom_secret]"), false, "Shared Space response must NOT leak personal Vault secret name oracle");
    const sharedTurnVaultProbe = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: shId, prompt: `Discuss token ${personalVaultSecret} neutrally`,
    });
    assert.equal(sharedTurnVaultProbe.status, 200, "Personal Vault secret must not create scanner oracle in Shared Space");
    assert.equal(JSON.stringify(sharedTurnVaultProbe.data).includes("[REDACTED:personal_custom_secret]"), false);

    // join-peer MUST reject hijacking an existing Personal Space (`QA-E3-R2-B3`)
    const idSelf = daemon.sharedSpaceHub.getPublicIdentity();
    const hijackRes = await apiJson<{ error: string }>(daemon.url, tok, "POST", "/api/shared-spaces/join-peer", {
      spaceId: pSpace.id, name: "Hijack", hostPubId: idSelf.pubId, hostEd25519PubB64: idSelf.ed25519PubB64, hostX25519PubB64: idSelf.x25519PubB64,
      keyEpoch: 1, members: [{ pubId: idSelf.pubId, displayName: "H", ed25519PubB64: idSelf.ed25519PubB64, x25519PubB64: idSelf.x25519PubB64, role: "host", status: "active", keyEpochAck: 1, lastAckedSeq: 0, joinedAtMs: now, evictedAtMs: null }],
    });
    assert.equal(hijackRes.status, 409);
    assert.ok(hijackRes.data.error.includes("SpaceKindConflict"));

    // Shared Space Playbooks/Plans MUST reject personal Bot bindings (`QA-E3-R2-NB1`)
    const shPbBot = await apiJson<{ error: string }>(daemon.url, tok, "POST", `/api/spaces/${shId}/playbooks/v2`, {
      slug: "blocked-sh-bot", name: "Blocked", description: "No personal bots",
      contributorBotIds: [pBot.id],
      steps: [{ id: "s1", title: "Step", description: "Step", actionKind: "inspect", executorBinding: "s2", botId: pBot.id }],
      acceptancePredicates: [{ id: "p1", kind: "deterministic_assertion", label: "ok", expression: "all_steps_verified", required: true }],
    });
    assert.equal(shPbBot.status, 403);
    assert.ok(shPbBot.data.error.includes("SharedSpacePersonalBotBlocked"));

    // Endpoint 6: GET /api/search?spaceId=shId (both without and with allowCrossSpace=true&discloseCrossSpace=true)
    const gs1 = await apiJson(daemon.url, tok, "GET", `/api/search?q=MODEA_CANARY&spaceId=${shId}`);
    const gs2 = await apiJson(daemon.url, tok, "GET", `/api/search?q=MODEA_CANARY&spaceId=${shId}&allowCrossSpace=true&discloseCrossSpace=true`);
    assert.equal(gs1.status, 200);
    assert.equal(gs2.status, 200);
    assertNoCanaries("GET /api/search", gs1.data);
    assertNoCanaries("GET /api/search?allowCrossSpace=true", gs2.data);

    // Ambient personal cross-space search & unscoped reflection MUST exclude Shared Space entries (`RT-E3-NB3`)
    const ambientPersonal = await apiJson<{ hits: unknown[]; totalMatched: number }>(
      daemon.url, tok, "GET", `/api/search?q=${CANARY_SHARED}&allowCrossSpace=true&discloseCrossSpace=true`,
    );
    assert.equal(ambientPersonal.status, 200);
    assert.equal(ambientPersonal.data.hits.length, 0, "Ambient personal search must return 0 hits from Shared Space");
    assert.equal(JSON.stringify(ambientPersonal.data.hits).includes(CANARY_SHARED), false, "Ambient personal search hits must exclude Shared Space");
    const reflDigest = await apiJson(daemon.url, tok, "GET", "/api/reflection");
    assert.equal(reflDigest.status, 200);
    assert.equal(JSON.stringify(reflDigest.data).includes(shId), false, "Unscoped /api/reflection must exclude Shared Spaces");

    // Endpoint 7: GET /api/spaces/:id/synthesis/resume
    const resume = await apiJson(daemon.url, tok, "GET", `/api/spaces/${shId}/synthesis/resume`);
    assert.equal(resume.status, 200);
    assertNoCanaries("GET /api/spaces/:id/synthesis/resume", resume.data);

    // Endpoint 8: POST /api/quick-summon (mode: "ask")
    const qs = await apiJson(daemon.url, tok, "POST", "/api/quick-summon", {
      mode: "ask", spaceId: shId, text: "MODEA_CANARY",
    });
    assert.equal(qs.status, 200);
    assertNoCanaries("POST /api/quick-summon", qs.data);

    // Endpoint 9: Store-level IME lookup path (`spaceId: null, allowCrossSpace: true, targetSpaceIds: [shId]`)
    const imeLikeHits = daemon.memoryStore.searchMemory(
      { query: "MODEA_CANARY", limit: 10 },
      { actorId: "ime:dev1", spaceId: null, allowCrossSpace: true, targetSpaceIds: [shId] },
    );
    assert.equal(imeLikeHits.length, 0, "IME-style single-Shared-Space targetSpaceIds must auto-enforce Mode A");

    // Endpoint 10: Lineage search (`expandLineage: true`)
    const linSearch = await apiJson(daemon.url, tok, "POST", "/api/memory/search", {
      spaceId: shId, query: "MODEA_CANARY", expandLineage: true, allowCrossSpace: true,
    });
    assert.equal(linSearch.status, 200);
    assertNoCanaries("Lineage search", linSearch.data);

    // Endpoint 11: Runtime turn (blocks personal @Bot auto-attach, blocks tensions, 0 canary leaks)
    const turnRes = await apiJson<{ speaker: { kind: string }; citations: unknown[]; tensionHits?: unknown[] }>(
      daemon.url, tok, "POST", "/api/runtime/turn",
      {
        spaceId: shId,
        prompt: "@PersonalAdvisor summarize MODEA_CANARY tradeoff speed accuracy",
        allowCrossSpace: true,
        includeTensions: true,
      },
    );
    assert.equal(turnRes.status, 200);
    assert.equal(turnRes.data.speaker.kind, "silan", "Personal @Bot must NOT auto-attach inside Shared Space");
    assertNoCanaries("POST /api/runtime/turn", turnRes.data);

    const explicitBotTurn = await apiJson<{ error: string }>(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: shId, prompt: "hi", targetBotId: pBot.id,
    });
    assert.equal(explicitBotTurn.status, 403);
    assert.ok(explicitBotTurn.data.error.includes("SharedSpacePersonalBotBlocked"));

    // Endpoint 12: Collaboration blocked in Shared Space
    const collab = await apiJson<{ error: string }>(daemon.url, tok, "POST", `/api/spaces/${shId}/collaborations`, {
      topic: "Blocked", participants: [{ botId: pBot.id }],
    });
    assert.equal(collab.status, 403);
    assert.ok(collab.data.error.includes("SharedSpacePersonalBotBlocked"));

    // Endpoint 13: External Memory MCP client authorized for Shared Space S returns 0 personal/global canaries
    const mcpClient = (await apiJson<{ client: { id: string }; token: string }>(
      daemon.url, tok, "POST", "/api/mcp-memory/clients",
      { name: "SharedClient", allowedSpaceIds: [shId], scopes: ["memory:read"] },
    )).data;
    const mcpInit = await fetch(`${daemon.url}/mcp/memory`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${mcpClient.token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "memory_search", arguments: { spaceId: shId, query: "MODEA_CANARY" } },
      }),
    });
    const mcpText = await mcpInit.text();
    assertNoCanaries("External Memory MCP", mcpText);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("E3-SS3: Mode B non-exporting Ring-1 CapToken, pre-dispatch cancel/revoke/expiry 0-drift, and crash recovery on both sides of transportFn", async () => {
  const dataDir = makeTempDir("silan-e3-ss-modeb-");
  const clock = makeManualClock();
  const daemon = await createDaemon({ dataDir, host: "127.0.0.1", port: 0, authToken: "tok_e3_modeb_secret_123456", clock });
  const tok = daemon.authToken!;
  try {
    const pSpace = (await apiJson<{ space: { id: string; compartmentId: string } }>(
      daemon.url, tok, "POST", "/api/spaces", { name: "Personal Source" },
    )).data.space;
    const pMem = (await apiJson<{ entry: { id: string } }>(daemon.url, tok, "POST", "/api/memory", {
      spaceId: pSpace.id, scope: "space", layer: "L1", title: "Source Fact", content: "Personal insight for excerpt", evidenceQuote: "Personal insight", provenance: "stated", confidence: 0.9,
    })).data.entry;
    const sh = (await apiJson<{ sharedSpace: { spaceId: string; compartmentId: string } }>(
      daemon.url, tok, "POST", "/api/shared-spaces", { name: "Mode B Target", maxSourceDisclosureUnits: 4 },
    )).data.sharedSpace;
    const discKey = `shared_disclosure:${pSpace.compartmentId}:${sh.spaceId}`;

    const makePrivateDraft = async (title: string, excerptText: string) => {
      const r = await apiJson<{ draft: { id: string; sourceCompartments: string[] }; modeBNonExportingVerified: boolean; pcTaint: string }>(
        daemon.url, tok, "POST", `/api/shared-spaces/${sh.spaceId}/mode-b/drafts`,
        { title, excerptText, sourceSpaceId: pSpace.id, sourceMemoryIds: [pMem.id] },
      );
      assert.equal(r.status, 201);
      return r.data;
    };

    // 0. Missing sourceMemoryIds fail closed 404 (`RT-E3-B6`)
    const badSrcDraft = await apiJson(daemon.url, tok, "POST", `/api/shared-spaces/${sh.spaceId}/mode-b/drafts`, {
      title: "Missing Src", excerptText: "bad", sourceSpaceId: pSpace.id, sourceMemoryIds: ["mem_does_not_exist_999"],
    });
    assert.equal(badSrcDraft.status, 404);

    // 1. Mode B private draft runs under tightened positive non-exporting CapToken
    const draftRes = await makePrivateDraft("Sanitized Summary", "Approved public excerpt without personal secrets.");
    assert.equal(draftRes.modeBNonExportingVerified, true);
    assert.equal(draftRes.pcTaint, "L_secret");
    assert.deepEqual(draftRes.draft.sourceCompartments, [pSpace.compartmentId]);
    assert.equal(daemon.sharedSpaces.listSyncRecords(sh.spaceId).length, 0);

    // 2. Pre-dispatch cancel -> 0 Ring-0 drift, AND re-publishing cancelled draft fails closed 409 DraftNotPrivate (`RT-E3-B6`)
    const cancelRes = await apiJson<{ status: string; disclosureChargedUnits: number }>(
      daemon.url, tok, "POST", `/api/shared-spaces/${sh.spaceId}/publish-excerpt`,
      { draftId: draftRes.draft.id, cancelPreDispatch: true },
    );
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.status, "Cancelled");
    assert.equal(daemon.kernel.getSourceDisclosure(discKey), 0);
    const replayCancelled = await apiJson<{ error: string }>(
      daemon.url, tok, "POST", `/api/shared-spaces/${sh.spaceId}/publish-excerpt`,
      { draftId: draftRes.draft.id, humanApproved: false },
    );
    assert.equal(replayCancelled.status, 409);
    assert.ok(replayCancelled.data.error.includes("DraftNotPrivate"));

    // 3. Pre-dispatch RevokedPreDispatch (Mandate flip advances authority_epoch) -> 0 Ring-0 drift
    const mnd = (await apiJson<{ mandate: { id: string } }>(daemon.url, tok, "POST", "/api/mandates", {
      spaceId: pSpace.id, title: "Disclosure Guard", statement: "Require approval", constraints: ["No raw leaks"],
    })).data.mandate;
    const revDraft = (await makePrivateDraft("Revoke Test", "Excerpt revoked pre-dispatch")).draft;
    const staged1 = await apiJson<{ effectId: string }>(
      daemon.url, tok, "POST", `/api/shared-spaces/${sh.spaceId}/publish-excerpt`,
      { draftId: revDraft.id, humanApproved: false },
    );
    assert.equal(staged1.status, 202);
    await apiJson(daemon.url, tok, "POST", `/api/mandates/${mnd.id}/flip`, { reason: "Pause export" });
    const revDisp = await apiJson<{ state: string; outcomeDetail: string; disclosureChargedUnits: number }>(
      daemon.url, tok, "POST", `/api/shared-spaces/${sh.spaceId}/effects/${staged1.data.effectId}/dispatch`, {},
    );
    assert.equal(revDisp.status, 200);
    assert.equal(revDisp.data.state, "Reconciled");
    assert.ok(revDisp.data.outcomeDetail.includes("RevokedPreDispatch"));
    assert.equal(daemon.kernel.getSourceDisclosure(discKey), 0);

    // 4. Pre-dispatch LeaseExpiredPreDispatch -> 0 Ring-0 drift
    const expDraft = (await makePrivateDraft("Expiry Test", "Excerpt expired pre-dispatch")).draft;
    const staged2 = await apiJson<{ effectId: string }>(
      daemon.url, tok, "POST", `/api/shared-spaces/${sh.spaceId}/publish-excerpt`,
      { draftId: expDraft.id, humanApproved: false, leaseTtlMs: 250 },
    );
    assert.equal(staged2.status, 202);
    clock.advance(500);
    const expDisp = await apiJson<{ state: string; outcomeDetail: string; disclosureChargedUnits: number }>(
      daemon.url, tok, "POST", `/api/shared-spaces/${sh.spaceId}/effects/${staged2.data.effectId}/dispatch`, {},
    );
    assert.equal(expDisp.status, 200);
    assert.equal(expDisp.data.state, "Reconciled");
    assert.ok(expDisp.data.outcomeDetail.includes("LeaseExpiredPreDispatch"));
    assert.equal(daemon.kernel.getSourceDisclosure(discKey), 0);

    // 5. Crash recovery BEFORE request_out=1 (Prepared + reserved -> released, 0 drift)
    const preCrashDraft = (await makePrivateDraft("Pre-Crash", "Excerpt before request_out")).draft;
    const stagedPreCrash = await apiJson<{ effectId: string }>(
      daemon.url, tok, "POST", `/api/shared-spaces/${sh.spaceId}/publish-excerpt`,
      { draftId: preCrashDraft.id, humanApproved: false },
    );
    assert.equal(stagedPreCrash.status, 202);
    const recPre = daemon.sharedSpaces.recoverDisclosureLedgerOnBoot(daemon.kernel);
    assert.equal(recPre.released, 1);
    assert.equal(daemon.kernel.getSourceDisclosure(discKey), 0);

    // 6. Real human-approved publish (2 units -> committed), duplicate dispatch/cancel fail closed 409 (`RT-E3-B6`), exceeding 4-unit budget fails closed 403
    const draft2 = (await makePrivateDraft("Two KiB Excerpt", "A".repeat(1500))).draft;
    const pubOk = await apiJson<{ effectId: string; state: string; disclosureChargedUnits: number }>(
      daemon.url, tok, "POST", `/api/shared-spaces/${sh.spaceId}/publish-excerpt`,
      { draftId: draft2.id, humanApproved: true },
    );
    assert.equal(pubOk.status, 201);
    assert.equal(pubOk.data.state, "Confirmed");
    assert.equal(pubOk.data.disclosureChargedUnits, 2);
    assert.equal(daemon.kernel.getSourceDisclosure(discKey), 2);
    const dupDisp = await apiJson<{ error: string }>(
      daemon.url, tok, "POST", `/api/shared-spaces/${sh.spaceId}/effects/${pubOk.data.effectId}/dispatch`, {},
    );
    assert.equal(dupDisp.status, 409);
    const lateCancel = await apiJson<{ error: string }>(
      daemon.url, tok, "POST", `/api/shared-spaces/${sh.spaceId}/effects/${pubOk.data.effectId}/cancel`, {},
    );
    assert.equal(lateCancel.status, 409);
    assert.equal(daemon.sharedSpaces.getPrivateDraft(draft2.id)?.status, "published");

    // 7. Crash recovery AFTER request_out=1 (simulated mid-transport crash -> conservatively promoted to 'dispatched')
    const postCrashDraft = (await makePrivateDraft("Post-Crash", "Excerpt after request_out")).draft;
    const stagedPostCrash = await apiJson<{ effectId: string }>(
      daemon.url, tok, "POST", `/api/shared-spaces/${sh.spaceId}/publish-excerpt`,
      { draftId: postCrashDraft.id, humanApproved: false },
    );
    assert.equal(stagedPostCrash.status, 202);
    const fakeKernel = {
      getEffect: (id: string) => (id === stagedPostCrash.data.effectId ? { state: "Dispatched", request_out: 1 } : daemon.kernel.getEffect(id)),
      cancelEffect: (id: string) => daemon.kernel.cancelEffect(id),
      getSourceDisclosure: (k: string) => daemon.kernel.getSourceDisclosure(k),
      chargeSourceDisclosure: (k: string, b: number, m: number) => daemon.kernel.chargeSourceDisclosure(k, b, m),
    };
    const recPost = daemon.sharedSpaces.recoverDisclosureLedgerOnBoot(fakeKernel as never);
    assert.equal(recPost.promotedToDispatched, 1);
    assert.equal(daemon.kernel.getSourceDisclosure(discKey), 3);

    // Now 3/4 units are used -> trying to publish a fresh 2-unit draft MUST fail closed 403!
    const overDraft = (await makePrivateDraft("Over Budget Draft", "B".repeat(1500))).draft;
    const overBudget = await apiJson<{ error: string }>(
      daemon.url, tok, "POST", `/api/shared-spaces/${sh.spaceId}/publish-excerpt`,
      { draftId: overDraft.id, humanApproved: true },
    );
    assert.equal(overBudget.status, 403);
    assert.ok(overBudget.data.error.includes("SharedSpaceDisclosureBudgetExceeded"));

    // 8. Forgetting Personal Space P via /api/compartments/:cmp/shred purges Mode B private drafts + disclosure ledger (`RT-E3-B4` + `QA-E3-B3`)
    const MODEB_DRAFT_CANARY = "PERSONAL_MODEB_DRAFT_SHRED_CANARY_445566";
    await makePrivateDraft("Shred Canary Draft", MODEB_DRAFT_CANARY);
    const shredPersonal = await apiJson(daemon.url, tok, "POST", `/api/compartments/${encodeURIComponent(pSpace.compartmentId)}/shred`, {});
    assert.equal(shredPersonal.status, 200);
    for (const dbName of ["daemon.sqlite", "cognition.sqlite"]) {
      const raw = fs.readFileSync(path.join(dataDir, dbName));
      assert.equal(raw.includes(Buffer.from(MODEB_DRAFT_CANARY, "utf8")), false, `${dbName} leaked Mode B draft after Personal Space Forget`);
    }
    const ledgerCount = daemon.memoryStore
      .getDatabase()
      .prepare(`SELECT COUNT(*) AS c FROM shared_space_disclosure_ledger WHERE source_compartment_id = ?`)
      .get(pSpace.compartmentId) as { c: number };
    assert.equal(Number(ledgerCount.c), 0, "Disclosure ledger rows must be purged on Personal Space Forget");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("E3-SS4: Real 3-daemon /ws/shared + Blind StandbyRelay, replay-after-restart block, forged control block, eviction forward secrecy, 409 conflict card, promote-host, out-of-order tombstone + spc.team+1 + Legal Hold + 4-state Forget", async () => {
  const dirA = makeTempDir("silan-e3-host-a-");
  const dirB = makeTempDir("silan-e3-peer-b-");
  const dirC = makeTempDir("silan-e3-peer-c-");
  const relay = await createStandbyRelayServer({ host: "127.0.0.1", port: 0 });
  const tokA = "tok_e3_host_a_secret_1234";
  const tokB = "tok_e3_peer_b_secret_1234";
  const tokC = "tok_e3_peer_c_secret_1234";

  let daemonA = await createDaemon({ dataDir: dirA, host: "127.0.0.1", port: 0, authToken: tokA });
  let daemonB = await createDaemon({ dataDir: dirB, host: "127.0.0.1", port: 0, authToken: tokB });
  const daemonC = await createDaemon({ dataDir: dirC, host: "127.0.0.1", port: 0, authToken: tokC });

  try {
    const relayOrigin = new URL(relay.url).origin;
    const allowlist = [relayOrigin, new URL(daemonA.url).origin, new URL(daemonB.url).origin, new URL(daemonC.url).origin];
    const idA = daemonA.sharedSpaceHub.getPublicIdentity();
    const idB = daemonB.sharedSpaceHub.getPublicIdentity();
    const idC = daemonC.sharedSpaceHub.getPublicIdentity();

    // 1. Host A rejects unsafe relayUrl schemes (`RT-E3-NB2`) and creates Shared Space backed by Blind StandbyRelay
    const badRelay = await apiJson<{ error: string }>(daemonA.url, tokA, "POST", "/api/shared-spaces", {
      name: "Bad Relay", relayUrl: "javascript:alert(1)",
    });
    assert.equal(badRelay.status, 400);
    assert.ok(badRelay.data.error.includes("InvalidEndpointUrl"));

    const created = (await apiJson<{ sharedSpace: { spaceId: string; compartmentId: string; keyEpoch: number; members: unknown[] } }>(
      daemonA.url, tokA, "POST", "/api/shared-spaces",
      { name: "3-Person Ops Space", displayName: "Alice (Host)", relayUrl: relay.url, allowPrivateLan: true, localAllowlist: allowlist },
    )).data.sharedSpace;
    const spaceId = created.spaceId;

    // 2. Invite & join Member B and Member C (keyEpoch 1 -> 2 -> 3)
    const invB = (await apiJson<{ inviteToken: string }>(daemonA.url, tokA, "POST", `/api/shared-spaces/${spaceId}/invites`, {})).data;
    const joinB = (await apiJson<{ sharedSpace: { members: unknown[] }; keyEpoch: number; joinerEnvelope: unknown }>(
      daemonA.url, tokA, "POST", `/api/shared-spaces/${spaceId}/join`,
      { inviteToken: invB.inviteToken, pubId: idB.pubId, displayName: "Bob", ed25519PubB64: idB.ed25519PubB64, x25519PubB64: idB.x25519PubB64 },
    )).data;
    await apiJson(daemonB.url, tokB, "POST", "/api/shared-spaces/join-peer", {
      spaceId, name: "3-Person Ops Space", hostPubId: idA.pubId, hostEd25519PubB64: idA.ed25519PubB64, hostX25519PubB64: idA.x25519PubB64,
      keyEpoch: joinB.keyEpoch, wrappedSpaceKeyB64: Buffer.from(JSON.stringify(joinB.joinerEnvelope), "utf8").toString("base64"),
      members: joinB.sharedSpace.members, relayUrl: relay.url, allowPrivateLan: true, localAllowlist: allowlist,
    });

    const invC = (await apiJson<{ inviteToken: string }>(daemonA.url, tokA, "POST", `/api/shared-spaces/${spaceId}/invites`, {})).data;
    const joinC = (await apiJson<{ sharedSpace: { members: unknown[] }; keyEpoch: number; joinerEnvelope: unknown }>(
      daemonA.url, tokA, "POST", `/api/shared-spaces/${spaceId}/join`,
      { inviteToken: invC.inviteToken, pubId: idC.pubId, displayName: "Carol", ed25519PubB64: idC.ed25519PubB64, x25519PubB64: idC.x25519PubB64 },
    )).data;
    await apiJson(daemonC.url, tokC, "POST", "/api/shared-spaces/join-peer", {
      spaceId, name: "3-Person Ops Space", hostPubId: idA.pubId, hostEd25519PubB64: idA.ed25519PubB64, hostX25519PubB64: idA.x25519PubB64,
      keyEpoch: joinC.keyEpoch, wrappedSpaceKeyB64: Buffer.from(JSON.stringify(joinC.joinerEnvelope), "utf8").toString("base64"),
      members: joinC.sharedSpace.members, relayUrl: relay.url, allowPrivateLan: true, localAllowlist: allowlist,
    });

    // Pull rotated key on B so B is synced to epoch 3
    await apiJson(daemonB.url, tokB, "POST", `/api/shared-spaces/${spaceId}/sync/pull`, {});
    await waitFor(
      () => daemonB.sharedSpaces.getSharedSpace(spaceId)?.keyEpoch === joinC.keyEpoch,
      { timeoutMs: 3_000, message: `Member B must sync to rotated keyEpoch ${joinC.keyEpoch}` },
    );

    // 3. Host A publishes Mode B excerpt -> verify Blind Relay holds 0 plaintext bytes, B & C both decrypt
    const EXCERPT_SECRET_TEXT = "BLIND_RELAY_E2EE_PLAINTEXT_CANARY_2026";
    const draftA = (await apiJson<{ draft: { id: string } }>(
      daemonA.url, tokA, "POST", `/api/shared-spaces/${spaceId}/mode-b/drafts`,
      { title: "Team Plan", excerptText: EXCERPT_SECRET_TEXT },
    )).data.draft;
    const pubA = await apiJson<{ state: string; recordId: string }>(
      daemonA.url, tokA, "POST", `/api/shared-spaces/${spaceId}/publish-excerpt`,
      { draftId: draftA.id, humanApproved: true },
    );
    assert.equal(pubA.status, 201);

    // Blind relay ZERO plaintext check BEFORE pulling
    const relayDump = JSON.stringify(relay.inspectOpaqueQueues());
    assert.equal(relayDump.includes(EXCERPT_SECRET_TEXT), false, "Blind StandbyRelay MUST hold 0 plaintext bytes");
    assert.equal(relayDump.includes("Team Plan"), false, "Blind StandbyRelay MUST hold 0 title plaintext bytes");

    // Capture a live envelope destined for B to test persisted replay protection across restart!
    const bMailbox = relay.inspectOpaqueQueues()[idB.pubId] ?? [];
    const capturedEnvForB = bMailbox.find((r) => r.envelope.msgType === "SPACE_SYNC_DELTA")?.envelope;

    await apiJson(daemonB.url, tokB, "POST", `/api/shared-spaces/${spaceId}/sync/pull`, {});
    await apiJson(daemonC.url, tokC, "POST", `/api/shared-spaces/${spaceId}/sync/pull`, {});
    await waitFor(
      () =>
        daemonB.sharedSpaces.listSyncRecords(spaceId).some((r) => r.body === EXCERPT_SECRET_TEXT) &&
        daemonC.sharedSpaces.listSyncRecords(spaceId).some((r) => r.body === EXCERPT_SECRET_TEXT),
      { timeoutMs: 3_000, message: "Members B and C must both decrypt synced excerpt" },
    );

    const recB = daemonB.sharedSpaces.listSyncRecords(spaceId);
    const recC = daemonC.sharedSpaces.listSyncRecords(spaceId);
    assert.ok(recB.some((r) => r.body === EXCERPT_SECRET_TEXT), "Member B must decrypt synced excerpt");
    assert.ok(recC.some((r) => r.body === EXCERPT_SECRET_TEXT), "Member C must decrypt synced excerpt");

    // 4. Persisted Replay Block across Daemon B restart
    await daemonB.close();
    daemonB = await createDaemon({ dataDir: dirB, host: "127.0.0.1", port: 0, authToken: tokB });
    if (capturedEnvForB) {
      const replayRes = await apiJson<{ code: string }>(
        daemonB.url, tokB, "POST", `/api/shared-spaces/${spaceId}/sync/ingest`, capturedEnvForB,
      );
      assert.equal(replayRes.status, 409);
      assert.ok(replayRes.data.code === "ReplayNonceDetected" || replayRes.data.code === "ReorderedOrReplayedSeq");
    }

    // 5. Member-forged SPACE_KEY_ROTATE & SPACE_TOMBSTONE rejected with HostSignatureRequired (403)
    const forgedRotate = sealE2eeEnvelope({
      sender: daemonB.sharedSpaceHub.selfIdentity,
      recipient: idC,
      msgType: "SPACE_KEY_ROTATE",
      leaseId: spaceId,
      fencingToken: 99,
      authorityEpoch: 1,
      seqNo: 999,
      expiresAtMs: Date.now() + 60_000,
      payload: { spaceId, keyEpoch: 99, spaceKeyB64: crypto.randomBytes(32).toString("base64"), hostPubId: idB.pubId, members: [] },
    });
    const forgedRotateRes = await apiJson<{ code: string }>(
      daemonC.url, tokC, "POST", `/api/shared-spaces/${spaceId}/sync/ingest`, forgedRotate,
    );
    assert.equal(forgedRotateRes.status, 403);
    assert.equal(forgedRotateRes.data.code, "HostSignatureRequired");

    const forgedTomb = sealE2eeEnvelope({
      sender: daemonB.sharedSpaceHub.selfIdentity,
      recipient: idC,
      msgType: "SPACE_TOMBSTONE",
      leaseId: spaceId,
      fencingToken: 3,
      authorityEpoch: 1,
      seqNo: 1000,
      expiresAtMs: Date.now() + 60_000,
      payload: { spaceId, recordIds: [pubA.data.recordId], remoteEpoch: 1 },
    });
    const forgedTombRes = await apiJson<{ code: string }>(
      daemonC.url, tokC, "POST", `/api/shared-spaces/${spaceId}/sync/ingest`, forgedTomb,
    );
    assert.equal(forgedTombRes.status, 403);
    assert.equal(forgedTombRes.data.code, "HostSignatureRequired");

    // 6. Evict Member C -> forward secrecy (rotated keyEpoch unreadable by C, readable by B)
    const evictRes = await apiJson<{ keyEpoch: number; evictedWithoutRemoteRecall: string[] }>(
      daemonA.url, tokA, "POST", `/api/shared-spaces/${spaceId}/evict`, { pubId: idC.pubId, reason: "Left project" },
    );
    assert.equal(evictRes.status, 200);
    assert.ok(evictRes.data.evictedWithoutRemoteRecall.includes(idC.pubId));
    await apiJson(daemonB.url, tokB, "POST", `/api/shared-spaces/${spaceId}/sync/pull`, {});
    await waitFor(
      () => daemonB.sharedSpaces.getSharedSpace(spaceId)?.keyEpoch === evictRes.data.keyEpoch,
      { timeoutMs: 3_000, message: `Active Member B must sync to post-eviction keyEpoch ${evictRes.data.keyEpoch}` },
    );

    const POST_EVICT_SECRET = "POST_EVICTION_FORWARD_SECRET_999";
    const draftAfterEvict = (await apiJson<{ draft: { id: string } }>(
      daemonA.url, tokA, "POST", `/api/shared-spaces/${spaceId}/mode-b/drafts`,
      { title: "After Evict", excerptText: POST_EVICT_SECRET },
    )).data.draft;
    await apiJson(daemonA.url, tokA, "POST", `/api/shared-spaces/${spaceId}/publish-excerpt`, {
      draftId: draftAfterEvict.id, humanApproved: true,
    });
    await apiJson(daemonB.url, tokB, "POST", `/api/shared-spaces/${spaceId}/sync/pull`, {});
    await apiJson(daemonC.url, tokC, "POST", `/api/shared-spaces/${spaceId}/sync/pull`, {});
    await waitFor(
      () => daemonB.sharedSpaces.listSyncRecords(spaceId).some((r) => r.body === POST_EVICT_SECRET),
      { timeoutMs: 3_000, message: "Active Member B must decrypt post-eviction delta" },
    );

    assert.ok(daemonB.sharedSpaces.listSyncRecords(spaceId).some((r) => r.body === POST_EVICT_SECRET), "Active Member B must decrypt post-eviction delta");
    assert.equal(daemonC.sharedSpaces.listSyncRecords(spaceId).some((r) => r.body === POST_EVICT_SECRET), false, "Evicted Member C MUST NOT decrypt post-eviction delta");

    // 7. Strict baseRevision 409 2-Column Conflict Draft Card
    const note = daemonA.noteStore.createNote({
      spaceId, compartmentId: created.compartmentId, title: "Shared Doc", author: "user", actorId: "human:alice",
      blocks: [{ kind: "paragraph", content: "Remote v1 content" }],
    });
    const okEdit = await apiJson<{ note: { revision: number }; effectId: string }>(
      daemonA.url, tokA, "POST", `/api/shared-spaces/${spaceId}/notes/${note.id}/edits`,
      { baseRevision: 1, content: "Remote v2 content" },
    );
    assert.equal(okEdit.status, 200);
    assert.equal(okEdit.data.note.revision, 2);
    assert.ok(okEdit.data.effectId, "Shared note edit must be mediated via Ring-0 external effect (RT-E3-B6)");

    // Shared note edit containing a personal secret MUST be blocked 403 by OutboundLeakFirewall (`RT-E3-B6`)
    const aliceSec = await apiJson(daemonA.url, tokA, "POST", "/api/secrets", {
      name: "alice_private_secret", kind: "api_key", value: "ALICE_PRIVATE_NOTE_EDIT_SECRET_777",
    });
    assert.equal(aliceSec.status, 201);
    const secretEdit = await apiJson<{ error: string }>(
      daemonA.url, tokA, "POST", `/api/shared-spaces/${spaceId}/notes/${note.id}/edits`,
      { baseRevision: 2, content: "Oops ALICE_PRIVATE_NOTE_EDIT_SECRET_777" },
    );
    assert.equal(secretEdit.status, 403);
    assert.ok(secretEdit.data.error.includes("SecretLeakBlocked"));

    const staleEdit = await apiJson<{ error: string; conflictCard: { expectedRevision: number; actualRevision: number; localProposedMarkdown: string; remoteCurrentMarkdown: string } }>(
      daemonA.url, tokA, "POST", `/api/shared-spaces/${spaceId}/notes/${note.id}/edits`,
      { baseRevision: 1, content: "Stale concurrent edit" },
    );
    assert.equal(staleEdit.status, 409);
    assert.equal(staleEdit.data.conflictCard.expectedRevision, 1);
    assert.equal(staleEdit.data.conflictCard.actualRevision, 2);
    assert.equal(staleEdit.data.conflictCard.localProposedMarkdown, "Stale concurrent edit");
    assert.ok(staleEdit.data.conflictCard.remoteCurrentMarkdown.includes("Remote v2 content"));

    // 8. Manual promote-host when Host A goes offline -> Member B takes over & re-syncs Host A upon return
    await daemonA.close();
    const promoteB = await apiJson<{ sharedSpace: { hostPubId: string; keyEpoch: number } }>(
      daemonB.url, tokB, "POST", `/api/shared-spaces/${spaceId}/promote-host`, { reason: "Host A offline" },
    );
    assert.equal(promoteB.status, 200);
    assert.equal(promoteB.data.sharedSpace.hostPubId, idB.pubId);

    const PROMOTED_TEXT = "AFTER_HOST_PROMOTION_BY_BOB_777";
    const draftB = (await apiJson<{ draft: { id: string } }>(
      daemonB.url, tokB, "POST", `/api/shared-spaces/${spaceId}/mode-b/drafts`,
      { title: "New Host Update", excerptText: PROMOTED_TEXT },
    )).data.draft;
    await apiJson(daemonB.url, tokB, "POST", `/api/shared-spaces/${spaceId}/publish-excerpt`, { draftId: draftB.id, humanApproved: true });

    // Host A comes back online, explicitly accepts manual promotion of Member B, and pulls/resumes!
    daemonA = await createDaemon({ dataDir: dirA, host: "127.0.0.1", port: 0, authToken: tokA });
    await apiJson(daemonA.url, tokA, "POST", `/api/shared-spaces/${spaceId}/promote-host`, { newHostPubId: idB.pubId });
    await apiJson(daemonA.url, tokA, "POST", `/api/shared-spaces/${spaceId}/sync/pull`, {});
    await waitFor(
      () => daemonA.sharedSpaces.listSyncRecords(spaceId).some((r) => r.body === PROMOTED_TEXT),
      { timeoutMs: 3_000, message: "Returned Host A must sync cleanly from promoted Host B" },
    );
    assert.ok(daemonA.sharedSpaces.listSyncRecords(spaceId).some((r) => r.body === PROMOTED_TEXT), "Returned Host A must sync cleanly from promoted Host B");

    // 9. Out-of-order Tombstone dominance + regex-metacharacter spaceId (`spc.team+1`) + Legal Hold preservation
    const metaSpaceId = "spc.team+1";
    assert.ok(parseSharedSpaceRecordId(metaSpaceId, "shrec:spc.team+1:outoforder01"));
    assert.equal(parseSharedSpaceRecordId(metaSpaceId, "shrec:spcXteam1:outoforder01"), null, "Literal prefix parser must NOT treat '.' or '+' as regex metacharacters");

    const metaCreated = (await apiJson<{ sharedSpace: { spaceId: string; compartmentId: string } }>(
      daemonA.url, tokA, "POST", "/api/shared-spaces",
      { spaceId: metaSpaceId, name: "Meta Char Space", relayUrl: relay.url, allowPrivateLan: true, localAllowlist: allowlist },
    )).data.sharedSpace;
    assert.equal(metaCreated.compartmentId, "cmp_shared_spc.team+1");

    const invMetaB = (await apiJson<{ inviteToken: string }>(daemonA.url, tokA, "POST", `/api/shared-spaces/${encodeURIComponent(metaSpaceId)}/invites`, {})).data;
    const joinMetaB = (await apiJson<{ sharedSpace: { members: unknown[] }; keyEpoch: number; joinerEnvelope: unknown }>(
      daemonA.url, tokA, "POST", `/api/shared-spaces/${encodeURIComponent(metaSpaceId)}/join`,
      { inviteToken: invMetaB.inviteToken, pubId: idB.pubId, displayName: "Bob", ed25519PubB64: idB.ed25519PubB64, x25519PubB64: idB.x25519PubB64 },
    )).data;
    await apiJson(daemonB.url, tokB, "POST", "/api/shared-spaces/join-peer", {
      spaceId: metaSpaceId, name: "Meta Char Space", hostPubId: idA.pubId, hostEd25519PubB64: idA.ed25519PubB64, hostX25519PubB64: idA.x25519PubB64,
      keyEpoch: joinMetaB.keyEpoch, wrappedSpaceKeyB64: Buffer.from(JSON.stringify(joinMetaB.joinerEnvelope), "utf8").toString("base64"),
      members: joinMetaB.sharedSpace.members, relayUrl: relay.url, allowPrivateLan: true, localAllowlist: allowlist,
    });

    // Out-of-order: send SPACE_TOMBSTONE BEFORE SPACE_SYNC_DELTA arrives at Member B!
    const futureRecId = makeSharedSpaceRecordId(metaSpaceId, "outoforder001");
    const oooTombEnv = sealE2eeEnvelope({
      sender: daemonA.sharedSpaceHub.selfIdentity,
      recipient: idB,
      msgType: "SPACE_TOMBSTONE",
      leaseId: metaSpaceId,
      fencingToken: joinMetaB.keyEpoch,
      authorityEpoch: daemonA.kernel.getAuthorityEpoch(),
      seqNo: daemonA.sharedSpaces.allocateOutboundSeq(metaSpaceId, idB.pubId),
      expiresAtMs: Date.now() + 60_000,
      payload: { spaceId: metaSpaceId, recordIds: [futureRecId], remoteEpoch: 1 },
    });
    const tombApply = await apiJson<{ status: string }>(
      daemonB.url, tokB, "POST", `/api/shared-spaces/${encodeURIComponent(metaSpaceId)}/sync/ingest`, oooTombEnv,
    );
    assert.equal(tombApply.status, 200);
    assert.equal(tombApply.data.status, "tombstone_applied");

    // Now send the late SPACE_SYNC_DELTA for futureRecId -> MUST be suppressed permanently!
    const metaKey = daemonA.sharedSpaces.loadSpaceKey(metaCreated.compartmentId, joinMetaB.keyEpoch)!;
    const { encryptSharedSpacePayload } = await import("../packages/ports/src/index.ts");
    const lateEnc = encryptSharedSpacePayload({
      spaceKey: metaKey, spaceId: metaSpaceId, keyEpoch: joinMetaB.keyEpoch, spaceSeq: 1, recordId: futureRecId,
      payload: { kind: "excerpt", title: "Zombie", body: "MUST_NEVER_RESURRECT", sha256: "a".repeat(64), authorPubId: idA.pubId },
    });
    const lateDeltaEnv = sealE2eeEnvelope({
      sender: daemonA.sharedSpaceHub.selfIdentity,
      recipient: idB,
      msgType: "SPACE_SYNC_DELTA",
      leaseId: metaSpaceId,
      fencingToken: joinMetaB.keyEpoch,
      authorityEpoch: daemonA.kernel.getAuthorityEpoch(),
      seqNo: daemonA.sharedSpaces.allocateOutboundSeq(metaSpaceId, idB.pubId),
      expiresAtMs: Date.now() + 60_000,
      payload: {
        spaceId: metaSpaceId, spaceSeq: 1, recordId: futureRecId, recordKind: "excerpt",
        keyEpoch: joinMetaB.keyEpoch, nonceB64: lateEnc.nonceB64, ciphertextB64: lateEnc.ciphertextB64, createdAtMs: Date.now(),
      },
    });
    const lateApply = await apiJson<{ status: string }>(
      daemonB.url, tokB, "POST", `/api/shared-spaces/${encodeURIComponent(metaSpaceId)}/sync/ingest`, lateDeltaEnv,
    );
    assert.equal(lateApply.status, 200);
    assert.equal(lateApply.data.status, "suppressed_by_tombstone");
    assert.equal(daemonB.sharedSpaces.listSyncRecords(metaSpaceId).some((r) => r.recordId === futureRecId), false);

    // Real synced Mode B excerpts -> remote SPACE_TOMBSTONE (unheld 0-byte purge + held ShredPending -> Hold release 0-byte purge, `RT-E3-R2-B1`)
    const UNHELD_TOMB_CANARY = "REMOTE_TOMB_UNHELD_SYNCED_CANARY_918273";
    const HELD_TOMB_CANARY = "REMOTE_TOMB_HELD_SYNCED_CANARY_645342";
    const dUnheld = (await apiJson<{ draft: { id: string } }>(daemonA.url, tokA, "POST", `/api/shared-spaces/${encodeURIComponent(metaSpaceId)}/mode-b/drafts`, {
      title: "Unheld Synced", excerptText: UNHELD_TOMB_CANARY,
    })).data.draft;
    const pubUnheld = (await apiJson<{ recordId: string }>(daemonA.url, tokA, "POST", `/api/shared-spaces/${encodeURIComponent(metaSpaceId)}/publish-excerpt`, {
      draftId: dUnheld.id, humanApproved: true,
    })).data;
    const dHeld = (await apiJson<{ draft: { id: string } }>(daemonA.url, tokA, "POST", `/api/shared-spaces/${encodeURIComponent(metaSpaceId)}/mode-b/drafts`, {
      title: "Held Synced", excerptText: HELD_TOMB_CANARY,
    })).data.draft;
    const pubHeld = (await apiJson<{ recordId: string }>(daemonA.url, tokA, "POST", `/api/shared-spaces/${encodeURIComponent(metaSpaceId)}/publish-excerpt`, {
      draftId: dHeld.id, humanApproved: true,
    })).data;
    await apiJson(daemonB.url, tokB, "POST", `/api/shared-spaces/${encodeURIComponent(metaSpaceId)}/sync/pull`, {});
    assert.ok(daemonB.sharedSpaces.listSyncRecords(metaSpaceId).some((r) => r.recordId === pubUnheld.recordId));
    assert.ok(daemonB.sharedSpaces.listSyncRecords(metaSpaceId).some((r) => r.recordId === pubHeld.recordId));

    // Tombstone unheld synced record -> MUST succeed 200 (entity_provenance_edges) and scrub BOTH daemon.sqlite & cognition.sqlite to 0 bytes!
    const unheldTombEnv = sealE2eeEnvelope({
      sender: daemonA.sharedSpaceHub.selfIdentity, recipient: idB, msgType: "SPACE_TOMBSTONE",
      leaseId: metaSpaceId, fencingToken: joinMetaB.keyEpoch, authorityEpoch: daemonA.kernel.getAuthorityEpoch(),
      seqNo: daemonA.sharedSpaces.allocateOutboundSeq(metaSpaceId, idB.pubId), expiresAtMs: Date.now() + 60_000,
      payload: { spaceId: metaSpaceId, recordIds: [pubUnheld.recordId], remoteEpoch: 1 },
    });
    const unheldTombRes = await apiJson<{ status: string }>(
      daemonB.url, tokB, "POST", `/api/shared-spaces/${encodeURIComponent(metaSpaceId)}/sync/ingest`, unheldTombEnv,
    );
    assert.equal(unheldTombRes.status, 200);
    assert.equal(unheldTombRes.data.status, "tombstone_applied");
    assert.equal(daemonB.sharedSpaces.listSyncRecords(metaSpaceId).some((r) => r.recordId === pubUnheld.recordId), false);
    for (const dbName of ["daemon.sqlite", "cognition.sqlite"]) {
      const raw = fs.readFileSync(path.join(dirB, dbName));
      assert.equal(raw.includes(Buffer.from(UNHELD_TOMB_CANARY, "utf8")), false, `${dbName} leaked UNHELD_TOMB_CANARY after remote tombstone`);
    }

    // Legal hold preservation on synced record -> ShredPending preserves projections until POST /api/holds/:holdId/release purges to 0 bytes!
    const placeHoldRes = await apiJson<{ holdId: string }>(daemonB.url, tokB, "POST", "/api/holds", {
      recordId: pubHeld.recordId, holder: "compliance",
    });
    assert.equal(placeHoldRes.status, 201);
    const heldTombEnv = sealE2eeEnvelope({
      sender: daemonA.sharedSpaceHub.selfIdentity, recipient: idB, msgType: "SPACE_TOMBSTONE",
      leaseId: metaSpaceId, fencingToken: joinMetaB.keyEpoch, authorityEpoch: daemonA.kernel.getAuthorityEpoch(),
      seqNo: daemonA.sharedSpaces.allocateOutboundSeq(metaSpaceId, idB.pubId), expiresAtMs: Date.now() + 60_000,
      payload: { spaceId: metaSpaceId, recordIds: [pubHeld.recordId], remoteEpoch: 1 },
    });
    await apiJson(daemonB.url, tokB, "POST", `/api/shared-spaces/${encodeURIComponent(metaSpaceId)}/sync/ingest`, heldTombEnv);
    assert.equal(daemonB.kernel.getHoldShredState(pubHeld.recordId), "ShredPending", "Legal hold must preserve ShredPending on remote tombstone");
    assert.ok(daemonB.sharedSpaces.listSyncRecords(metaSpaceId).some((r) => r.recordId === pubHeld.recordId), "Held projection must survive until hold release");
    const relHoldRes = await apiJson<{ state: string }>(daemonB.url, tokB, "POST", `/api/holds/${placeHoldRes.data.holdId}/release`, {});
    assert.equal(relHoldRes.status, 200);
    assert.equal(relHoldRes.data.state, "Shredded");
    assert.equal(daemonB.sharedSpaces.listSyncRecords(metaSpaceId).some((r) => r.recordId === pubHeld.recordId), false, "Held projection must purge upon hold release");
    for (const dbName of ["daemon.sqlite", "cognition.sqlite"]) {
      const raw = fs.readFileSync(path.join(dirB, dbName));
      assert.equal(raw.includes(Buffer.from(HELD_TOMB_CANARY, "utf8")), false, `${dbName} leaked HELD_TOMB_CANARY after hold release`);
    }

    // Stale keyEpoch SPACE_KEY_ROTATE rollback & mismatched route :id MUST fail closed (`RT-E3-B5`)
    const rollbackEnv = sealE2eeEnvelope({
      sender: daemonA.sharedSpaceHub.selfIdentity,
      recipient: idB,
      msgType: "SPACE_KEY_ROTATE",
      leaseId: metaSpaceId,
      fencingToken: 1,
      authorityEpoch: daemonA.kernel.getAuthorityEpoch(),
      seqNo: daemonA.sharedSpaces.allocateOutboundSeq(metaSpaceId, idB.pubId),
      expiresAtMs: Date.now() + 60_000,
      payload: {
        spaceId: metaSpaceId, keyEpoch: 1, spaceKeyB64: Buffer.alloc(32, 9).toString("base64"),
        hostPubId: idA.pubId, members: joinMetaB.sharedSpace.members,
      },
    });
    const wrongRoute = await apiJson<{ error: string }>(
      daemonB.url, tokB, "POST", `/api/shared-spaces/${encodeURIComponent(spaceId)}/sync/ingest`, rollbackEnv,
    );
    assert.equal(wrongRoute.status, 403, "Mismatched :id vs envelope leaseId must fail closed 403");
    const rollbackRes = await apiJson<{ code: string }>(
      daemonB.url, tokB, "POST", `/api/shared-spaces/${encodeURIComponent(metaSpaceId)}/sync/ingest`, rollbackEnv,
    );
    assert.equal(rollbackRes.status, 409);
    assert.equal(rollbackRes.data.code, "StaleKeyEpoch");

    // 10. Honest 4-State Forget Receipt + Zero-byte SQLite scrub + CLI `silan shared-space`
    const cliShow = await runCli(["shared-space", "show", spaceId, "--json"], { daemon: daemonB });
    assert.equal(cliShow.exitCode, 0, cliShow.stderr);

    const forgetRes = await apiJson<{
      receipt: {
        localPurgeStatus: string;
        acknowledgedPeerPurges: string[];
        pendingOfflinePeers: string[];
        evictedWithoutRemoteRecall: string[];
        honestForgetDisclosure: string;
      };
    }>(daemonB.url, tokB, "POST", `/api/shared-spaces/${spaceId}/forget`, {});
    assert.equal(forgetRes.status, 200);
    assert.equal(forgetRes.data.receipt.localPurgeStatus, "Shredded");
    assert.ok(forgetRes.data.receipt.evictedWithoutRemoteRecall.includes(idC.pubId));
    assert.ok(forgetRes.data.receipt.honestForgetDisclosure.length > 20);
    for (const dbName of ["daemon.sqlite", "cognition.sqlite"]) {
      const raw = fs.readFileSync(path.join(dirB, dbName));
      assert.equal(raw.includes(Buffer.from("3-Person Ops Space", "utf8")), false, `${dbName} leaked Shared Space name after Forget`);
      assert.equal(raw.includes(Buffer.from(PROMOTED_TEXT, "utf8")), false, `${dbName} leaked Shared Space delta body after Forget`);
    }

    // Re-joining an already-shredded Shared Space MUST fail closed 410 CompartmentShredded (`QA-E3-R2-B3`)
    const resurrectPeer = await apiJson<{ error: string }>(daemonB.url, tokB, "POST", "/api/shared-spaces/join-peer", {
      spaceId, name: "Resurrected", hostPubId: idA.pubId, hostEd25519PubB64: idA.ed25519PubB64, hostX25519PubB64: idA.x25519PubB64,
      keyEpoch: 9, members: joinB.sharedSpace.members,
    });
    assert.equal(resurrectPeer.status, 410);
  } finally {
    await daemonA.close();
    await daemonB.close();
    await daemonC.close();
    await relay.close();
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
    fs.rmSync(dirC, { recursive: true, force: true });
  }
});

test("E3-SS5: R3 Hardening Regressions (RT-E3-R3-B1..B3, NB1..NB2, QA-E3-R3-NB1..NB2)", async () => {
  const dirA = makeTempDir("silan-e3-r3-a-");
  const dirB = makeTempDir("silan-e3-r3-b-");
  const relay = await createStandbyRelayServer({ host: "127.0.0.1", port: 0 });
  const tokA = "tok_e3_r3_host_secret_9876";
  const tokB = "tok_e3_r3_peer_secret_9876";

  const daemonA = await createDaemon({ dataDir: dirA, host: "127.0.0.1", port: 0, authToken: tokA });
  const daemonB = await createDaemon({ dataDir: dirB, host: "127.0.0.1", port: 0, authToken: tokB });

  try {
    const idA = daemonA.sharedSpaceHub.getPublicIdentity();
    const idB = daemonB.sharedSpaceHub.getPublicIdentity();
    const allowlist = [new URL(relay.url).origin, new URL(daemonA.url).origin, new URL(daemonB.url).origin];

    // 1. RT-E3-R3-NB1: Malformed wrappedSpaceKeyB64 on join-peer fails closed 400 with ZERO orphaned spaces row
    const badJoin = await apiJson<{ error: string }>(daemonB.url, tokB, "POST", "/api/shared-spaces/join-peer", {
      spaceId: "shspc_orphan_test_01",
      name: "Orphan Test",
      hostPubId: idA.pubId,
      hostEd25519PubB64: idA.ed25519PubB64,
      hostX25519PubB64: idA.x25519PubB64,
      keyEpoch: 1,
      wrappedSpaceKeyB64: Buffer.from("not-valid-json{{{", "utf8").toString("base64"),
      members: [],
    });
    assert.equal(badJoin.status, 400);
    assert.equal(daemonB.store.getSpace("shspc_orphan_test_01"), undefined, "Malformed join-peer must leave 0 orphan spaces");

    // 2. RT-E3-R3-B2 + QA-E3-R3-NB2: Personal/Global Vault custom secret must NOT leak as redaction/scan oracle on ID-routed & body Shared Space endpoints
    const ORACLE_SECRET = "ALPHA_BRAVO_PERSONAL_ORACLE_9911";
    const pSpace = (await apiJson<{ space: { id: string; compartmentId: string } }>(daemonA.url, tokA, "POST", "/api/spaces", {
      name: "Personal Oracle Space",
    })).data.space;
    assert.equal(
      (await apiJson(daemonA.url, tokA, "POST", "/api/secrets", {
        name: "personal_custom_secret", kind: "generic", value: ORACLE_SECRET, spaceId: null,
      })).status,
      201,
    );

    const shared = (await apiJson<{ sharedSpace: { spaceId: string; compartmentId: string } }>(
      daemonA.url, tokA, "POST", "/api/shared-spaces",
      {
        name: "R3 Shared Ops",
        description: `Shared desc ${ORACLE_SECRET}`,
        displayName: `HostA ${ORACLE_SECRET}`,
        hostEndpointUrl: daemonA.url,
        relayUrl: relay.url,
        allowPrivateLan: true,
        localAllowlist: allowlist,
      },
    )).data.sharedSpace;
    const sharedId = shared.spaceId;

    // RT-E3-R4-B2: GET /api/shared-spaces, GET /api/spaces, GET /api/events, and GET /api/workspace/bootstrap?activeSpaceId=<sharedId> must NOT leak personal Vault redaction oracle!
    const listSharedRes = await apiJson(daemonA.url, tokA, "GET", "/api/shared-spaces");
    assert.equal(listSharedRes.status, 200);
    assert.equal(JSON.stringify(listSharedRes.data).includes("[REDACTED:personal_custom_secret]"), false, "GET /api/shared-spaces leaked personal Vault oracle");
    assert.equal(JSON.stringify(listSharedRes.data).includes(ORACLE_SECRET), true);

    const listSpacesRes = await apiJson(daemonA.url, tokA, "GET", "/api/spaces");
    assert.equal(listSpacesRes.status, 200);
    assert.equal(JSON.stringify(listSpacesRes.data).includes("[REDACTED:personal_custom_secret]"), false, "GET /api/spaces leaked personal Vault oracle on Shared Space");

    const bootSharedRes = await apiJson(daemonA.url, tokA, "GET", `/api/workspace/bootstrap?activeSpaceId=${sharedId}`);
    assert.equal(bootSharedRes.status, 200);
    assert.equal(JSON.stringify(bootSharedRes.data).includes("[REDACTED:personal_custom_secret]"), false, "GET /api/workspace/bootstrap?activeSpaceId=<sharedId> leaked personal Vault oracle");

    const eventsRes = await apiJson(daemonA.url, tokA, "GET", "/api/events?afterCursor=0&limit=100");
    assert.equal(eventsRes.status, 200);
    assert.equal(JSON.stringify(eventsRes.data).includes("[REDACTED:personal_custom_secret]"), false, "GET /api/events leaked personal Vault oracle on Shared Space events");

    // RT-E3-R5-B1: Appending ?spaceId=<sharedId> MUST NOT bypass personal Vault OutputRedactor on path-routed or body-routed Personal Space endpoints!
    const persNote = daemonA.noteStore.createNote({
      spaceId: pSpace.id, compartmentId: pSpace.compartmentId, title: `Personal Note ${ORACLE_SECRET}`,
      markdown: `Secret line ${ORACLE_SECRET}`, author: "user", actorId: "human",
    });
    const persMem = daemonA.memoryStore.upsertEntry({
      compartmentId: pSpace.compartmentId, scope: "space", spaceId: pSpace.id, layer: "L1",
      title: `Personal Mem ${ORACLE_SECRET}`, content: `Body ${ORACLE_SECRET}`, provenance: "stated",
      worldScope: "real", evidenceQuote: ORACLE_SECRET, confidence: 0.9,
    });
    const noteBypass = await apiJson(daemonA.url, tokA, "GET", `/api/notes/${persNote.id}?spaceId=${sharedId}`);
    assert.equal(noteBypass.status, 200);
    assert.equal(JSON.stringify(noteBypass.data).includes(ORACLE_SECRET), false, "GET /api/notes/<pers>?spaceId=<shared> bypassed personal Vault redactor");
    assert.equal(JSON.stringify(noteBypass.data).includes("[REDACTED:personal_custom_secret]"), true);
    const snapBypass = await apiJson(daemonA.url, tokA, "GET", `/api/spaces/${pSpace.id}/snapshot?spaceId=${sharedId}`);
    assert.equal(snapBypass.status, 200);
    assert.equal(JSON.stringify(snapBypass.data).includes(ORACLE_SECRET), false, "GET /api/spaces/<pers>/snapshot?spaceId=<shared> bypassed personal Vault redactor");
    const winBypass = await apiJson(daemonA.url, tokA, "POST", `/api/memory/window?spaceId=${sharedId}`, { spaceId: pSpace.id });
    assert.equal(winBypass.status, 200);
    assert.equal(JSON.stringify(winBypass.data).includes(ORACLE_SECRET), false, "POST /api/memory/window?spaceId=<shared> bypassed personal Vault redactor");
    assert.ok(persMem.id.length > 0);

    // RT-E3-R5-B2: Unscoped /api/memory/consolidate, /api/memory/conflicts, and /api/memory/suppressions must isolate Shared Space vs Personal Vault redaction
    daemonA.memoryStore.upsertEntry({
      compartmentId: shared.compartmentId, scope: "space", spaceId: sharedId, layer: "L1",
      title: `ConflictTopic ${ORACLE_SECRET}`, content: `Budget is 100 ${ORACLE_SECRET}`, provenance: "peer",
      worldScope: "real", evidenceQuote: `Budget is 100 ${ORACLE_SECRET}`, confidence: 0.8,
    });
    daemonA.memoryStore.upsertEntry({
      compartmentId: shared.compartmentId, scope: "space", spaceId: sharedId, layer: "L1",
      title: `ConflictTopic ${ORACLE_SECRET}`, content: `Budget is 250 ${ORACLE_SECRET}`, provenance: "peer",
      worldScope: "real", evidenceQuote: `Budget is 250 ${ORACLE_SECRET}`, confidence: 0.8,
    });
    const consByCmp = await apiJson(daemonA.url, tokA, "POST", "/api/memory/consolidate", { compartmentId: shared.compartmentId });
    assert.equal(consByCmp.status, 200);
    assert.equal(JSON.stringify(consByCmp.data).includes("[REDACTED:personal_custom_secret]"), false, "POST /api/memory/consolidate {compartmentId} leaked personal Vault oracle");
    const conflictsList = await apiJson(daemonA.url, tokA, "GET", "/api/memory/conflicts");
    assert.equal(conflictsList.status, 200);
    assert.equal(JSON.stringify(conflictsList.data).includes("[REDACTED:personal_custom_secret]"), false, "GET /api/memory/conflicts leaked personal Vault oracle");
    assert.equal(
      (await apiJson(daemonA.url, tokA, "POST", "/api/memory/suppress", {
        spaceId: sharedId, scope: "space", topicPattern: `Mute ${ORACLE_SECRET}`, reason: `Reason ${ORACLE_SECRET}`,
      })).status,
      201,
    );
    const supList = await apiJson(daemonA.url, tokA, "GET", "/api/memory/suppressions");
    assert.equal(supList.status, 200);
    assert.equal(JSON.stringify(supList.data).includes("[REDACTED:personal_custom_secret]"), false, "GET /api/memory/suppressions leaked personal Vault oracle");

    // RT-E3-R6-B1 / QA-E3-R6-B1: Mixed [personal, shared] MCP connector with ?spaceId=<shared> MUST NOT bypass personal Vault redactor!
    assert.equal(
      (await apiJson(daemonA.url, tokA, "POST", "/api/mcp/connectors", {
        id: "mcp_r6_mixed",
        label: `Mixed MCP ${ORACLE_SECRET}`,
        transport: "stdio",
        command: "/bin/echo",
        args: ["ok"],
        allowedSpaceIds: [pSpace.id, sharedId],
      })).status,
      201,
    );
    const mcpFiltered = await apiJson(daemonA.url, tokA, "GET", `/api/mcp/connectors?spaceId=${sharedId}`);
    assert.equal(mcpFiltered.status, 200);
    assert.equal(JSON.stringify(mcpFiltered.data).includes(ORACLE_SECRET), false, "GET /api/mcp/connectors?spaceId=<shared> leaked personal Vault secret on mixed connector");
    assert.equal(JSON.stringify(mcpFiltered.data).includes("[REDACTED:personal_custom_secret]"), true);

    // RT-E3-R6-B2: GET /api/shared-spaces/:id must redact Mode B personal `drafts` while keeping `sharedSpace`/`records` oracle-free
    assert.equal(
      (await apiJson(daemonA.url, tokA, "POST", `/api/shared-spaces/${sharedId}/mode-b/drafts`, {
        title: `Personal ModeB Draft ${ORACLE_SECRET}`,
        excerptText: `Secret draft ${ORACLE_SECRET}`,
      })).status,
      201,
    );
    const getSharedDetail = await apiJson<{ sharedSpace: unknown; drafts: unknown[] }>(daemonA.url, tokA, "GET", `/api/shared-spaces/${sharedId}`);
    assert.equal(getSharedDetail.status, 200);
    assert.equal(JSON.stringify(getSharedDetail.data.sharedSpace).includes("[REDACTED:personal_custom_secret]"), false, "GET /api/shared-spaces/:id leaked personal oracle in sharedSpace");
    assert.equal(JSON.stringify(getSharedDetail.data.drafts).includes(ORACLE_SECRET), false, "GET /api/shared-spaces/:id leaked personal Vault secret in Mode B drafts");
    assert.equal(JSON.stringify(getSharedDetail.data.drafts).includes("[REDACTED:personal_custom_secret]"), true);

    // RT-E3-R6-NB1 / QA-E3-R6-B2: Shared Space named "__silan_pre_redacted__" must NOT collide with NUL-prefixed sentinel and MUST redact its own Space Vault secret
    const OWN_SHARED_SECRET = "OWN_SHARED_VAULT_SECRET_554433";
    const sentinelSh = await apiJson<{ sharedSpace: { spaceId: string } }>(daemonA.url, tokA, "POST", "/api/shared-spaces", {
      spaceId: "__silan_pre_redacted__",
      name: "Collision Test",
      description: `Contains ${OWN_SHARED_SECRET}`,
      displayName: "Host",
    });
    assert.equal(sentinelSh.status, 201);
    assert.equal(
      (await apiJson(daemonA.url, tokA, "POST", "/api/secrets", {
        name: "shared_own_sec", kind: "generic", value: OWN_SHARED_SECRET, spaceId: "__silan_pre_redacted__",
      })).status,
      201,
    );
    const getCollidingSpace = await apiJson(daemonA.url, tokA, "GET", "/api/spaces/__silan_pre_redacted__");
    assert.equal(getCollidingSpace.status, 200);
    assert.equal(JSON.stringify(getCollidingSpace.data).includes(OWN_SHARED_SECRET), false, "Shared Space '__silan_pre_redacted__' must not bypass its own Vault redactor");
    assert.equal(JSON.stringify(getCollidingSpace.data).includes("[REDACTED:shared_own_sec]"), true);
    const getCollidingShared = await apiJson(daemonA.url, tokA, "GET", "/api/shared-spaces/__silan_pre_redacted__");
    assert.equal(getCollidingShared.status, 200);
    assert.equal(JSON.stringify(getCollidingShared.data).includes(OWN_SHARED_SECRET), false);
    assert.equal(JSON.stringify(getCollidingShared.data).includes("[REDACTED:shared_own_sec]"), true);

    // RT-E3-R6-NB2: Unscoped GET /api/spend must isolate Shared Space SpendRecords from Personal/Global Vault redaction
    assert.equal(
      (await apiJson(daemonA.url, tokA, "POST", "/api/spend", {
        id: "spnd_r6_shared", spaceId: sharedId, provider: "mock", model: "mock-1",
        taskId: `task_${ORACLE_SECRET}`, inputTokens: 10, outputTokens: 10, costUsd: 0.001, recordedAtMs: Date.now(),
      })).status,
      201,
    );
    const spendList = await apiJson(daemonA.url, tokA, "GET", "/api/spend");
    assert.equal(spendList.status, 200);
    assert.equal(JSON.stringify(spendList.data).includes("[REDACTED:personal_custom_secret]"), false, "Unscoped GET /api/spend leaked personal Vault oracle on Shared Space SpendRecord");

    // Create Shared Space note & test ID-routed GET, POST /edits, DELETE (preSharedScopeId survives DELETE!)
    const noteRes = await apiJson<{ note: { id: string; revision: number; blocks: Array<{ id: string }> } }>(
      daemonA.url, tokA, "POST", `/api/spaces/${sharedId}/notes`,
      { title: `Shared Note ${ORACLE_SECRET}`, markdown: `Body with ${ORACLE_SECRET}` },
    );
    assert.equal(noteRes.status, 201);
    assert.equal(JSON.stringify(noteRes.data).includes("[REDACTED:personal_custom_secret]"), false);
    const noteId = noteRes.data.note.id;

    const getNote = await apiJson(daemonA.url, tokA, "GET", `/api/notes/${noteId}`);
    assert.equal(getNote.status, 200);
    assert.equal(JSON.stringify(getNote.data).includes("[REDACTED:personal_custom_secret]"), false, "GET /api/notes/:id leaked personal Vault oracle");
    assert.equal(JSON.stringify(getNote.data).includes(ORACLE_SECRET), true);

    const editNote = await apiJson(daemonA.url, tokA, "POST", `/api/notes/${noteId}/edits`, {
      baseRevision: noteRes.data.note.revision,
      operations: [{ op: "update", blockId: noteRes.data.note.blocks[0]!.id, content: `Edited ${ORACLE_SECRET}` }],
    });
    assert.equal(editNote.status, 200);
    assert.equal(JSON.stringify(editNote.data).includes("[REDACTED:personal_custom_secret]"), false, "POST /api/notes/:id/edits leaked personal Vault oracle");

    // Memory checkpoint + memory entry ID-routed GET/archive/wake + commitments + mandates + secrets/scan
    const cpPost = await apiJson(daemonA.url, tokA, "POST", "/api/memory/checkpoints", {
      conversationId: "conv_r3_shared_cp",
      spaceId: sharedId,
      summaryText: `Checkpoint ${ORACLE_SECRET}`,
      snapshot: { note: ORACLE_SECRET },
    });
    assert.equal(cpPost.status, 201);
    assert.equal(JSON.stringify(cpPost.data).includes("[REDACTED:personal_custom_secret]"), false);
    const cpGet = await apiJson(daemonA.url, tokA, "GET", "/api/memory/checkpoints/conv_r3_shared_cp");
    assert.equal(cpGet.status, 200);
    assert.equal(JSON.stringify(cpGet.data).includes("[REDACTED:personal_custom_secret]"), false);

    const memPost = await apiJson<{ entry: { id: string } }>(daemonA.url, tokA, "POST", "/api/memory", {
      spaceId: sharedId, scope: "space", layer: "L1", title: `Mem ${ORACLE_SECRET}`,
      content: `Content ${ORACLE_SECRET}`, evidenceQuote: ORACLE_SECRET,
    });
    assert.equal(memPost.status, 201);
    const memId = memPost.data.entry.id;
    const memGetUnscoped = await apiJson(daemonA.url, tokA, "GET", `/api/memory/${memId}`);
    assert.equal(memGetUnscoped.status, 404, "Unscoped GET /api/memory/:id must hide Shared Space memory (Mode A)");
    const memGet = await apiJson(daemonA.url, tokA, "GET", `/api/memory/${memId}?spaceId=${sharedId}`);
    assert.equal(memGet.status, 200);
    assert.equal(JSON.stringify(memGet.data).includes("[REDACTED:personal_custom_secret]"), false);
    const memPatch = await apiJson<{ entry: { id: string } }>(daemonA.url, tokA, "PATCH", `/api/memory/${memId}`, { title: `Updated ${ORACLE_SECRET}` });
    assert.equal(memPatch.status, 200);
    assert.equal(JSON.stringify(memPatch.data).includes("[REDACTED:personal_custom_secret]"), false);
    const headMemId = memPatch.data.entry.id;
    const memArch = await apiJson(daemonA.url, tokA, "POST", `/api/memory/${headMemId}/archive`, {});
    assert.equal(memArch.status, 200);
    assert.equal(JSON.stringify(memArch.data).includes("[REDACTED:personal_custom_secret]"), false);
    assert.equal((await apiJson(daemonA.url, tokA, "POST", `/api/memory/${headMemId}/wake`, {})).status, 200);

    const cmtPost = await apiJson<{ commitment: { id: string } }>(daemonA.url, tokA, "POST", "/api/commitments", {
      spaceId: sharedId, title: `Commit ${ORACLE_SECRET}`, description: `Desc ${ORACLE_SECRET}`,
    });
    assert.equal(cmtPost.status, 201, "POST /api/commitments on Shared Space must not block on personal Vault secret (QA-E3-R3-NB2)");
    assert.equal(JSON.stringify(cmtPost.data).includes("[REDACTED:personal_custom_secret]"), false);
    const cmtGet = await apiJson(daemonA.url, tokA, "GET", `/api/commitments/${cmtPost.data.commitment.id}`);
    assert.equal(cmtGet.status, 200);
    assert.equal(JSON.stringify(cmtGet.data).includes("[REDACTED:personal_custom_secret]"), false);

    const mndPost = await apiJson<{ mandate: { id: string } }>(daemonA.url, tokA, "POST", "/api/mandates", {
      spaceId: sharedId, title: `Mandate ${ORACLE_SECRET}`, statement: `Stmt ${ORACLE_SECRET}`, constraints: [ORACLE_SECRET],
    });
    assert.equal(mndPost.status, 201);
    assert.equal(JSON.stringify(mndPost.data).includes("[REDACTED:personal_custom_secret]"), false);
    const mndGet = await apiJson(daemonA.url, tokA, "GET", `/api/mandates/${mndPost.data.mandate.id}`);
    assert.equal(mndGet.status, 200);
    assert.equal(JSON.stringify(mndGet.data).includes("[REDACTED:personal_custom_secret]"), false);

    const scanShared = await apiJson<{ clean: boolean }>(daemonA.url, tokA, "POST", "/api/secrets/scan", {
      spaceId: sharedId, text: `Shared text ${ORACLE_SECRET}`,
    });
    assert.equal(scanShared.status, 200);
    assert.equal(scanShared.data.clean, true, "POST /api/secrets/scan for Shared Space must not oracle personal Vault secrets");

    const delNote = await apiJson(daemonA.url, tokA, "DELETE", `/api/notes/${noteId}`);
    assert.equal(delNote.status, 200);
    assert.equal(JSON.stringify(delNote.data).includes("[REDACTED:personal_custom_secret]"), false, "DELETE /api/notes/:id must keep preSharedScopeId");

    // 3. RT-E3-R3-NB2: Legacy personal cmp_shared_* Space STILL honors cmp_global suppression while true Shared Space ignores it
    daemonA.store.createSpace(
      { id: "spc_legacy_sup", name: "Legacy Personal", compartmentId: "cmp_shared_legacy_sup", status: "active", mountedFolders: [], tags: [] },
      daemonA.kernel.getAuthorityEpoch(),
      { spaceKind: "personal" },
    );
    const legMem = await apiJson<{ entry: { id: string } }>(daemonA.url, tokA, "POST", "/api/memory", {
      spaceId: "spc_legacy_sup", scope: "space", layer: "L1", title: "Legacy Sup Topic", content: "LEGACY_SUP_TOKEN_7788", evidenceQuote: "LEGACY_SUP_TOKEN_7788",
    });
    assert.equal(legMem.status, 201);
    const shMemSup = await apiJson<{ entry: { id: string } }>(daemonA.url, tokA, "POST", "/api/memory", {
      spaceId: sharedId, scope: "space", layer: "L1", title: "Shared Sup Topic", content: "LEGACY_SUP_TOKEN_7788", evidenceQuote: "LEGACY_SUP_TOKEN_7788",
    });
    assert.equal(shMemSup.status, 201);
    assert.equal(
      (await apiJson(daemonA.url, tokA, "POST", "/api/memory/suppress", {
        scope: "global", topicPattern: "LEGACY_SUP_TOKEN_7788", reason: "Global personal mute", blockAllProvenance: true,
      })).status,
      201,
    );
    const legOpen = await apiJson(daemonA.url, tokA, "GET", `/api/memory/${legMem.data.entry.id}?spaceId=spc_legacy_sup`);
    assert.equal(legOpen.status, 404, "Legacy personal cmp_shared_* Space must still honor cmp_global suppression");
    const shOpen = await apiJson(daemonA.url, tokA, "GET", `/api/memory/${shMemSup.data.entry.id}?spaceId=${sharedId}`);
    assert.equal(shOpen.status, 200, "True Shared Space must ignore personal cmp_global suppression");

    // 4. RT-E3-R3-B3 + QA-E3-R3-NB1: Plans create/replan & Playbook /reflect enforce Bot lifecycle & Shared Space block
    const botRes = await apiJson<{ bot: { id: string } }>(daemonA.url, tokA, "POST", "/api/bots", {
      name: "Personal Planner Bot", personaPrompt: "Planner specialist", defaultHarness: "s2",
    });
    assert.equal(botRes.status, 201);
    const botId = botRes.data.bot.id;

    const badSharedPlan = await apiJson<{ error: string }>(daemonA.url, tokA, "POST", `/api/spaces/${sharedId}/plans`, {
      goal: "Try personal bot in shared space",
      steps: [{ id: "st1", title: "Step 1", actionKind: "inspect", executorBinding: "s2", botId }],
    });
    assert.equal(badSharedPlan.status, 403);
    assert.ok(badSharedPlan.data.error.includes("SharedSpacePersonalBotBlocked"));

    const goodSharedPlan = await apiJson<{ run: { id: string } }>(daemonA.url, tokA, "POST", `/api/spaces/${sharedId}/plans`, {
      goal: "Clean shared plan",
      steps: [{ id: "st1", title: "Step 1", actionKind: "inspect", executorBinding: "s2" }],
    });
    assert.equal(goodSharedPlan.status, 201);
    const badSharedReplan = await apiJson<{ error: string }>(daemonA.url, tokA, "POST", `/api/plans/${goodSharedPlan.data.run.id}/replan`, {
      replacementSteps: [{ id: "st2", replacesStepId: "st1", title: "Step 2", actionKind: "inspect", executorBinding: "s2", botId }],
    });
    assert.equal(badSharedReplan.status, 403);
    assert.ok(badSharedReplan.data.error.includes("SharedSpacePersonalBotBlocked"));

    // Create playbook using botId in personal space, run 3 friction runs -> reflect -> proposal, then archive botId -> /plans, /reflect, AND /proposals/:id/approve MUST fail closed 409 BotArchived (`RT-E3-R4-NB1`)!
    const pbRes = await apiJson<{ playbook: { id: string } }>(daemonA.url, tokA, "POST", `/api/spaces/${pSpace.id}/playbooks/v2`, {
      slug: "bot-lifecycle-pb",
      name: "Bot Lifecycle PB",
      description: "Verify bot lifecycle gating",
      contributorBotIds: [botId],
      steps: [{ id: "s1", title: "Run", description: "Run inspect step", actionKind: "inspect", executorBinding: "s2", botId }],
      acceptancePredicates: [{ id: "acc1", kind: "deterministic_assertion", label: "All steps verified", expression: "all_steps_verified" }],
    });
    assert.equal(pbRes.status, 201);
    for (let i = 0; i < 3; i++) {
      assert.equal(
        (await apiJson(daemonA.url, tokA, "POST", `/api/spaces/${pSpace.id}/playbooks/v2/${pbRes.data.playbook.id}/run`, {
          stepSimulations: [{ stepIndex: 0, frictionKind: "slow_step" }],
        })).status,
        200,
      );
    }
    const reflProp = await apiJson<{ proposal: { id: string } }>(
      daemonA.url, tokA, "POST", `/api/spaces/${pSpace.id}/playbooks/v2/${pbRes.data.playbook.id}/reflect`,
      { maxRunsToAnalyze: 5 },
    );
    assert.equal(reflProp.status, 201);
    assert.equal((await apiJson(daemonA.url, tokA, "POST", `/api/bots/${botId}/archive`, {})).status, 200);
    const archPlan = await apiJson<{ error: string }>(daemonA.url, tokA, "POST", `/api/spaces/${pSpace.id}/plans`, {
      goal: "Archived bot plan",
      steps: [{ id: "st1", title: "Step 1", actionKind: "inspect", executorBinding: "s2", botId }],
    });
    assert.equal(archPlan.status, 409);
    assert.ok(archPlan.data.error.includes("BotArchived"));
    const archReflect = await apiJson<{ error: string }>(daemonA.url, tokA, "POST", `/api/spaces/${pSpace.id}/playbooks/v2/${pbRes.data.playbook.id}/reflect`, {
      maxRunsToAnalyze: 5,
    });
    assert.equal(archReflect.status, 409);
    assert.ok(archReflect.data.error.includes("BotArchived"));
    const archApprove = await apiJson<{ error: string }>(
      daemonA.url, tokA, "POST", `/api/spaces/${pSpace.id}/playbooks/v2/${pbRes.data.playbook.id}/proposals/${reflProp.data.proposal.id}/approve`, {},
    );
    assert.equal(archApprove.status, 409, "Approving Playbook proposal with archived Bot must fail closed 409 BotArchived");
    assert.ok(archApprove.data.error.includes("BotArchived"));

    // 5. RT-E3-R3-B1: CJK FTS5 trigram 0-byte purge (unheld + held) AND online whole-space Forget ACK + full Peer B shred!
    const invB = (await apiJson<{ inviteToken: string }>(daemonA.url, tokA, "POST", `/api/shared-spaces/${sharedId}/invites`, {})).data;
    const joinB = (await apiJson<{ sharedSpace: { members: unknown[] }; keyEpoch: number; joinerEnvelope: unknown }>(
      daemonA.url, tokA, "POST", `/api/shared-spaces/${sharedId}/join`,
      { inviteToken: invB.inviteToken, pubId: idB.pubId, displayName: "PeerB", endpointUrl: daemonB.url, ed25519PubB64: idB.ed25519PubB64, x25519PubB64: idB.x25519PubB64 },
    )).data;
    const joinPeerRes = await apiJson(daemonB.url, tokB, "POST", "/api/shared-spaces/join-peer", {
      spaceId: sharedId, name: "R3 Shared Ops", hostPubId: idA.pubId, hostEd25519PubB64: idA.ed25519PubB64, hostX25519PubB64: idA.x25519PubB64,
      hostEndpointUrl: daemonA.url, keyEpoch: joinB.keyEpoch,
      wrappedSpaceKeyB64: Buffer.from(JSON.stringify(joinB.joinerEnvelope), "utf8").toString("base64"),
      members: joinB.sharedSpace.members, relayUrl: relay.url, allowPrivateLan: true, localAllowlist: allowlist,
    });
    assert.equal(joinPeerRes.status, 201);

    // Peer B also creates a local Shared Space note to verify full whole-space shred destroys peer-side notes & KEK too!
    const PEER_LOCAL_NOTE_CANARY = "PEER_B_LOCAL_SHARED_NOTE_998877";
    assert.equal(
      (await apiJson(daemonB.url, tokB, "POST", `/api/spaces/${sharedId}/notes`, { title: "Peer Note", markdown: PEER_LOCAL_NOTE_CANARY })).status,
      201,
    );

    const CJK_UNHELD = "绝密收购目标星辰科技";
    const CJK_HELD = "保留法律冻结量子芯片";
    const d1 = (await apiJson<{ draft: { id: string } }>(daemonA.url, tokA, "POST", `/api/shared-spaces/${sharedId}/mode-b/drafts`, { title: "机密一", excerptText: CJK_UNHELD })).data.draft;
    const p1 = (await apiJson<{ recordId: string }>(daemonA.url, tokA, "POST", `/api/shared-spaces/${sharedId}/publish-excerpt`, { draftId: d1.id, humanApproved: true })).data;
    const d2 = (await apiJson<{ draft: { id: string } }>(daemonA.url, tokA, "POST", `/api/shared-spaces/${sharedId}/mode-b/drafts`, { title: "机密二", excerptText: CJK_HELD })).data.draft;
    const p2 = (await apiJson<{ recordId: string }>(daemonA.url, tokA, "POST", `/api/shared-spaces/${sharedId}/publish-excerpt`, { draftId: d2.id, humanApproved: true })).data;

    await apiJson(daemonB.url, tokB, "POST", `/api/shared-spaces/${sharedId}/sync/pull`, {});
    await waitFor(
      () => daemonB.sharedSpaces.listSyncRecords(sharedId).length === 2,
      { timeoutMs: 3_000, message: "Peer B must sync both CJK records" },
    );
    assert.equal(daemonB.sharedSpaces.listSyncRecords(sharedId).length, 2);

    // Place legal hold on p2 on Peer B, send single-record tombstone for [p1, p2] (NOT whole-space yet) to verify CJK FTS5 optimize + hold release
    const holdP2 = (await apiJson<{ holdId: string }>(daemonB.url, tokB, "POST", "/api/holds", { recordId: p2.recordId, holder: "r3-cjk-audit" })).data;
    const tombBoth = sealE2eeEnvelope({
      sender: daemonA.sharedSpaceHub.selfIdentity, recipient: idB, msgType: "SPACE_TOMBSTONE",
      leaseId: sharedId, fencingToken: joinB.keyEpoch, authorityEpoch: daemonA.kernel.getAuthorityEpoch(),
      seqNo: daemonA.sharedSpaces.allocateOutboundSeq(sharedId, idB.pubId), expiresAtMs: Date.now() + 60_000,
      payload: { spaceId: sharedId, recordIds: [p1.recordId, p2.recordId], remoteEpoch: daemonA.kernel.getAuthorityEpoch() },
    });
    assert.equal((await apiJson(daemonB.url, tokB, "POST", `/api/shared-spaces/${sharedId}/sync/ingest`, tombBoth)).status, 200);
    for (const dbName of ["cognition.sqlite", "daemon.sqlite", "kernel.sqlite"]) {
      const raw = fs.readFileSync(path.join(dirB, dbName));
      assert.equal(raw.includes(Buffer.from("星辰科", "utf8")), false, `${dbName} leaked CJK trigram after unheld remote tombstone`);
      assert.equal(raw.includes(Buffer.from(CJK_UNHELD, "utf8")), false, `${dbName} leaked CJK_UNHELD after unheld remote tombstone`);
    }
    assert.equal(daemonB.kernel.getHoldShredState(p2.recordId), "ShredPending");
    assert.equal((await apiJson(daemonB.url, tokB, "POST", `/api/holds/${holdP2.holdId}/release`, {})).status, 200);
    for (const dbName of ["cognition.sqlite", "daemon.sqlite", "kernel.sqlite"]) {
      const raw = fs.readFileSync(path.join(dirB, dbName));
      assert.equal(raw.includes(Buffer.from("量子芯", "utf8")), false, `${dbName} leaked CJK trigram after hold release`);
      assert.equal(raw.includes(Buffer.from(CJK_HELD, "utf8")), false, `${dbName} leaked CJK_HELD after hold release`);
    }

    // Now publish a fresh excerpt p3, sync to online Peer B, and invoke Host A `/forget` -> Peer B MUST land in `acknowledgedPeerPurges` AND fully shred local notes/KEK!
    const d3 = (await apiJson<{ draft: { id: string } }>(daemonA.url, tokA, "POST", `/api/shared-spaces/${sharedId}/mode-b/drafts`, { title: "终审清除", excerptText: "最终销毁验证内容" })).data.draft;
    const p3 = (await apiJson<{ recordId: string }>(daemonA.url, tokA, "POST", `/api/shared-spaces/${sharedId}/publish-excerpt`, { draftId: d3.id, humanApproved: true })).data;
    await apiJson(daemonB.url, tokB, "POST", `/api/shared-spaces/${sharedId}/sync/pull`, {});
    await waitFor(
      () => daemonB.sharedSpaces.listSyncRecords(sharedId).some((r) => r.recordId === p3.recordId),
      { timeoutMs: 3_000, message: "Peer B must sync p3 before host forget" },
    );
    assert.ok(daemonB.sharedSpaces.listSyncRecords(sharedId).some((r) => r.recordId === p3.recordId));

    const hostForget = await apiJson<{
      receipt: { localPurgeStatus: string; acknowledgedPeerPurges: string[]; pendingOfflinePeers: string[] };
    }>(daemonA.url, tokA, "POST", `/api/shared-spaces/${sharedId}/forget`, {});
    assert.equal(hostForget.status, 200);
    assert.equal(hostForget.data.receipt.localPurgeStatus, "Shredded");
    assert.ok(
      hostForget.data.receipt.acknowledgedPeerPurges.includes(idB.pubId),
      `Online Peer B must be in acknowledgedPeerPurges, got ${JSON.stringify(hostForget.data.receipt)}`,
    );
    assert.equal(hostForget.data.receipt.pendingOfflinePeers.includes(idB.pubId), false);
    const peerMetaAfter = daemonB.sharedSpaces.getSharedSpace(sharedId);
    assert.equal(peerMetaAfter?.status, "tombstoned", "Online Peer B shared_spaces row must be tombstoned");
    assert.equal(peerMetaAfter?.name, "[shredded]", "Online Peer B shared_spaces name must be scrubbed");
    assert.equal(peerMetaAfter?.members.length, 0, "Online Peer B shared_spaces members must be purged");
    assert.equal(daemonB.store.isCompartmentShredded(shared.compartmentId), true, "Online Peer B compartment must be marked shredded");
    for (const dbName of ["cognition.sqlite", "daemon.sqlite", "kernel.sqlite"]) {
      const raw = fs.readFileSync(path.join(dirB, dbName));
      assert.equal(raw.includes(Buffer.from(PEER_LOCAL_NOTE_CANARY, "utf8")), false, `Peer B ${dbName} leaked local note after whole-space remote tombstone`);
      assert.equal(raw.includes(Buffer.from("最终销", "utf8")), false, `Peer B ${dbName} leaked CJK trigram after whole-space remote tombstone`);
    }

    // 6. RT-E3-R4-B1: Peer B entering ShredPending via local/unsynced compartment Hold MUST NOT send false whole-space purge ACK!
    const shHold = (await apiJson<{ sharedSpace: { spaceId: string; compartmentId: string } }>(
      daemonA.url, tokA, "POST", "/api/shared-spaces",
      { name: "Local Hold Space", displayName: "HostA", hostEndpointUrl: daemonA.url, relayUrl: relay.url, allowPrivateLan: true, localAllowlist: allowlist },
    )).data.sharedSpace;
    const invH = (await apiJson<{ inviteToken: string }>(daemonA.url, tokA, "POST", `/api/shared-spaces/${shHold.spaceId}/invites`, {})).data;
    const joinH = (await apiJson<{ sharedSpace: { members: unknown[] }; keyEpoch: number; joinerEnvelope: unknown }>(
      daemonA.url, tokA, "POST", `/api/shared-spaces/${shHold.spaceId}/join`,
      { inviteToken: invH.inviteToken, pubId: idB.pubId, displayName: "PeerB", endpointUrl: daemonB.url, ed25519PubB64: idB.ed25519PubB64, x25519PubB64: idB.x25519PubB64 },
    )).data;
    assert.equal(
      (await apiJson(daemonB.url, tokB, "POST", "/api/shared-spaces/join-peer", {
        spaceId: shHold.spaceId, name: "Local Hold Space", hostPubId: idA.pubId, hostEd25519PubB64: idA.ed25519PubB64, hostX25519PubB64: idA.x25519PubB64,
        hostEndpointUrl: daemonA.url, keyEpoch: joinH.keyEpoch,
        wrappedSpaceKeyB64: Buffer.from(JSON.stringify(joinH.joinerEnvelope), "utf8").toString("base64"),
        members: joinH.sharedSpace.members, relayUrl: relay.url, allowPrivateLan: true, localAllowlist: allowlist,
      })).status,
      201,
    );
    // Peer B appends a local Ring-0 record in the Shared Space compartment & places a Hold on it (unknown to Host A!)
    const localRec = await apiJson<{ record: { id: string } }>(
      daemonB.url, tokB, "POST", `/api/compartments/${encodeURIComponent(shHold.compartmentId)}/records`,
      { plaintext: "PEER_LOCAL_HELD_RECORD_9900" },
    );
    assert.equal(localRec.status, 201);
    const localHold = await apiJson<{ holdId: string }>(daemonB.url, tokB, "POST", "/api/holds", { recordId: localRec.data.record.id, holder: "r4-local-hold" });
    assert.equal(localHold.status, 201);
    const forgetHoldRes = await apiJson<{
      receipt: { acknowledgedPeerPurges: string[]; pendingOfflinePeers: string[] };
    }>(daemonA.url, tokA, "POST", `/api/shared-spaces/${shHold.spaceId}/forget`, {});
    assert.equal(forgetHoldRes.status, 200);
    assert.equal(
      forgetHoldRes.data.receipt.acknowledgedPeerPurges.includes(idB.pubId),
      false,
      "Peer B in ShredPending via local compartment Hold MUST NOT appear in acknowledgedPeerPurges (RT-E3-R4-B1)",
    );
    assert.ok(forgetHoldRes.data.receipt.pendingOfflinePeers.includes(idB.pubId));
    assert.ok(daemonB.store.getPendingShredCompartment(shHold.compartmentId) !== null, "Peer B must record pending_shred_compartments");
    // Releasing the local Hold auto-completes Peer B's Shared Space compartment shred!
    const relLocalHold = await apiJson<{ state: string; autoShredCompleted?: boolean }>(daemonB.url, tokB, "POST", `/api/holds/${localHold.data.holdId}/release`, {});
    assert.equal(relLocalHold.status, 200);
    assert.equal(daemonB.store.isCompartmentShredded(shHold.compartmentId), true);
  } finally {
    await daemonA.close();
    await daemonB.close();
    await relay.close();
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});
