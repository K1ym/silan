import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDaemon } from "../apps/daemon/src/index.ts";
import {
  SpaceSnapshotResponseSchema,
  WorkspaceBootstrapResponseSchema,
  type SpaceSnapshotResponse,
  type WorkspaceBootstrapResponse,
} from "../packages/contracts/src/index.ts";
import type { ClockSource } from "../packages/kernel/src/index.ts";

const T0 = 1_761_200_000_000;

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeMutableClock(startMs = T0): ClockSource & { advance(ms: number): void } {
  let now = startMs;
  let mono = 20_000;
  return {
    wallNowMs: () => now,
    bootNowMs: () => mono,
    monoNowMs: () => mono,
    advance(ms: number) {
      now += ms;
      mono += ms;
    },
  };
}

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  reqPath: string,
  opts: { method?: string; token?: string; authHeader?: string; body?: unknown } = {},
): Promise<{ status: number; json: T; raw: string }> {
  const headers: Record<string, string> = {};
  if (opts.authHeader) headers.authorization = opts.authHeader;
  else if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";

  const res = await fetch(`${baseUrl}${reqPath}`, {
    method: opts.method ?? "GET",
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const raw = await res.text();
  let json: T;
  try {
    json = JSON.parse(raw) as T;
  } catch {
    json = {} as T;
  }
  return { status: res.status, json, raw };
}

// ============================================================================
// P2-1 Regression: POST /api/memory/conflicts/:candidateId/resolve MUST return
// 410 CompartmentShredded when a linked botInSpace entry's Bot is ShredPending
// ============================================================================
test("V04B-P2-1: Resolving a conflict candidate linked to a ShredPending botInSpace memory returns 410 CompartmentShredded", async () => {
  const dataDir = makeTempDir("silan-p2-1-");
  const clock = makeMutableClock();
  const HUMAN_TOK = "tok_human_p2_1";
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    clock,
    authenticator: (ctx) =>
      ctx.authorization === `Bearer ${HUMAN_TOK}`
        ? { ok: true, principal: "lev", isHuman: true }
        : { ok: false },
  });

  try {
    const spRes = await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, "/api/spaces", {
      method: "POST",
      token: HUMAN_TOK,
      body: { id: "spc_p21", name: "Editorial Workspace" },
    });
    assert.equal(spRes.status, 201);
    const space = spRes.json.space;

    const botRes = await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, "/api/bots", {
      method: "POST",
      token: HUMAN_TOK,
      body: {
        id: "bot_p21",
        name: "Copy Editor",
        handle: "copy-editor",
        personaPrompt: "Careful manuscript editor",
      },
    });
    assert.equal(botRes.status, 201);
    const bot = botRes.json.bot;

    const attachRes = await apiJson(daemon.url, `/api/spaces/${space.id}/bots`, {
      method: "POST",
      token: HUMAN_TOK,
      body: { botId: bot.id },
    });
    assert.equal(attachRes.status, 201);

    // Create two conflicting botInSpace memories (one truth-bound so we can place a Ring-0 Legal Hold on it).
    const m1 = await apiJson<{ entry: { id: string; truthRecordId?: string } }>(daemon.url, "/api/memory", {
      method: "POST",
      token: HUMAN_TOK,
      body: {
        scope: "botInSpace",
        spaceId: space.id,
        botId: bot.id,
        title: "Chapter release cadence",
        content: "Always publish chapter drafts on Mondays with full glossary appendix.",
        evidenceQuote: "Always publish chapter drafts on Mondays",
        bindTruthRecord: true,
      },
    });
    assert.equal(m1.status, 201);
    assert.ok(m1.json.entry.truthRecordId, "Expected truthRecordId on botInSpace memory");

    const m2 = await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
      method: "POST",
      token: HUMAN_TOK,
      body: {
        scope: "botInSpace",
        spaceId: space.id,
        botId: bot.id,
        title: "Chapter release cadence",
        content: "Never publish chapter drafts on Mondays; wait until Friday review.",
        evidenceQuote: "Never publish chapter drafts on Mondays",
      },
    });
    assert.equal(m2.status, 201);

    // Trigger idle consolidation to materialize a pending conflict candidate linking m1 and m2.
    const consRes = await apiJson<{ conflictCandidates: Array<{ id: string }> }>(
      daemon.url,
      "/api/memory/consolidate",
      {
        method: "POST",
        token: HUMAN_TOK,
        body: { spaceId: space.id },
      },
    );
    assert.equal(consRes.status, 200);
    const listBefore = await apiJson<{ conflicts: Array<{ id: string; entryAId: string; entryBId: string }> }>(
      daemon.url,
      `/api/memory/conflicts?spaceId=${space.id}`,
      { token: HUMAN_TOK },
    );
    assert.equal(listBefore.status, 200);
    assert.ok(listBefore.json.conflicts.length >= 1, "Expected at least one conflict candidate");
    const candidateId = listBefore.json.conflicts[0].id;

    // Place a Ring-0 Legal Hold on the botInSpace truth record so shredding the Bot enters ShredPending.
    const holdRes = await apiJson(daemon.url, "/api/holds", {
      method: "POST",
      token: HUMAN_TOK,
      body: { holdId: "hold_p21_bot", recordId: m1.json.entry.truthRecordId, holder: "audit-hold" },
    });
    assert.equal(holdRes.status, 201);

    const shredPend = await apiJson<{ status: string }>(
      daemon.url,
      `/api/compartments/${bot.compartmentId}/shred`,
      { method: "POST", token: HUMAN_TOK },
    );
    assert.equal(shredPend.status, 200);
    assert.equal(shredPend.json.status, "ShredPending");

    // GET /api/memory/conflicts already hides it:
    const listWhilePending = await apiJson<{ conflicts: Array<{ id: string }> }>(
      daemon.url,
      `/api/memory/conflicts?spaceId=${space.id}`,
      { token: HUMAN_TOK },
    );
    assert.equal(listWhilePending.status, 200);
    assert.equal(
      listWhilePending.json.conflicts.some((c) => c.id === candidateId),
      false,
      "ShredPending bot conflict must be hidden from listing",
    );

    // P2-1 core assertion: direct resolve MUST return 410 CompartmentShredded!
    const resolvePending = await apiJson<{ error: string }>(
      daemon.url,
      `/api/memory/conflicts/${candidateId}/resolve`,
      {
        method: "POST",
        token: HUMAN_TOK,
        body: { status: "resolved" },
      },
    );
    assert.equal(resolvePending.status, 410, `Expected 410, got ${resolvePending.status}: ${resolvePending.raw}`);
    assert.match(resolvePending.json.error, /CompartmentShredded/);

    // Release hold -> Bot shred completes; candidate must still not be resolvable (404 or 410).
    const relRes = await apiJson<{ autoShredCompleted: boolean }>(
      daemon.url,
      "/api/holds/hold_p21_bot/release",
      { method: "POST", token: HUMAN_TOK, body: {} },
    );
    assert.equal(relRes.status, 200);
    assert.equal(relRes.json.autoShredCompleted, true);

    const resolveAfterShred = await apiJson(
      daemon.url,
      `/api/memory/conflicts/${candidateId}/resolve`,
      {
        method: "POST",
        token: HUMAN_TOK,
        body: { status: "dismissed" },
      },
    );
    assert.ok(
      resolveAfterShred.status === 404 || resolveAfterShred.status === 410,
      `Expected 404 or 410 post-shred, got ${resolveAfterShred.status}`,
    );
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// ============================================================================
// P2-2 Regression: POST /api/runtime/turn cross-space TensionCard retrieval
// MUST exclude shredded, pending-shred, archived, and isolated compartments
// ============================================================================
test("V04B-P2-2: POST /api/runtime/turn excludes shredded, pending-shred, archived, isolated, and unauthorized TensionCards", async () => {
  const dataDir = makeTempDir("silan-p2-2-");
  const clock = makeMutableClock();
  const HUMAN_TOK = "tok_human_p2_2";
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    clock,
    authenticator: (ctx) =>
      ctx.authorization === `Bearer ${HUMAN_TOK}`
        ? { ok: true, principal: "lev", isHuman: true }
        : { ok: false },
  });

  try {
    const createSpace = async (id: string, name: string) => {
      const res = await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, "/api/spaces", {
        method: "POST",
        token: HUMAN_TOK,
        body: { id, name },
      });
      assert.equal(res.status, 201);
      return res.json.space;
    };

    const spTarget = await createSpace("spc_turn_target", "Bakery Operations");
    const spArchived = await createSpace("spc_turn_arch", "Archived Seasonal Campaign");
    const spPending = await createSpace("spc_turn_pend", "Pending Shred Legal Matter");
    const spShredded = await createSpace("spc_turn_shred", "Shredded Supplier Audit");
    const spActiveOther = await createSpace("spc_turn_active", "Active Cafe Logistics");

    // Seed identical structural predicate across archived, pending-shred, shredded, and isolated compartments.
    const extractCard = async (spaceId: string, anchor: string, quote: string) => {
      const res = await apiJson(daemon.url, `/api/spaces/${spaceId}/tensions/extract`, {
        method: "POST",
        token: HUMAN_TOK,
        body: {
          candidates: [
            {
              predicate: "bottleneck_shift_after_optimization",
              anchor,
              evidenceQuote: quote,
              confidence: 0.96,
              silenceThreshold: 0.65,
            },
          ],
        },
      });
      assert.equal(res.status, 201);
    };

    await extractCard(spArchived.id, "ARCHIVED_ANCHOR_SECRET", "ARCHIVED_QUOTE_SECRET");
    await extractCard(spPending.id, "PENDING_SHRED_ANCHOR_SECRET", "PENDING_SHRED_QUOTE_SECRET");
    await extractCard(spShredded.id, "SHREDDED_ANCHOR_SECRET", "SHREDDED_QUOTE_SECRET");

    // Inject a synthetic isolated/clean-room TensionCard directly into tensionStore to prove defense-in-depth.
    daemon.tensionStore.saveCard({
      spaceId: "spc_isolated_fake",
      compartmentId: "cmp_isolated_cleanroom_999",
      predicate: "bottleneck_shift_after_optimization",
      anchor: "ISOLATED_CLEANROOM_ANCHOR_SECRET",
      evidenceQuote: "ISOLATED_CLEANROOM_QUOTE_SECRET",
      confidence: 0.99,
      silenceThreshold: 0.6,
    });

    // Archive spArchived
    assert.equal(
      (await apiJson(daemon.url, `/api/spaces/${spArchived.id}/archive`, { method: "POST", token: HUMAN_TOK, body: {} })).status,
      200,
    );

    // Put spPending into ShredPending via Legal Hold
    const recRes = await apiJson<{ record: { id: string } }>(
      daemon.url,
      `/api/compartments/${spPending.compartmentId}/records`,
      { method: "POST", token: HUMAN_TOK, body: { plaintext: "held tension witness" } },
    );
    assert.equal(recRes.status, 201);
    assert.equal(
      (
        await apiJson(daemon.url, "/api/holds", {
          method: "POST",
          token: HUMAN_TOK,
          body: { holdId: "hold_p22_pend", recordId: recRes.json.record.id, holder: "compliance" },
        })
      ).status,
      201,
    );
    const pendShred = await apiJson<{ status: string }>(
      daemon.url,
      `/api/compartments/${spPending.compartmentId}/shred`,
      { method: "POST", token: HUMAN_TOK },
    );
    assert.equal(pendShred.json.status, "ShredPending");

    // Fully shred spShredded
    const fullShred = await apiJson<{ status: string }>(
      daemon.url,
      `/api/compartments/${spShredded.compartmentId}/shred`,
      { method: "POST", token: HUMAN_TOK },
    );
    assert.equal(fullShred.json.status, "Shredded");

    const promptText =
      "Widening the upstream highway lane sped up commuters until the next unscaled toll booth backed up and clogged traffic.";

    // Turn 1: NO active other-space cards exist -> MUST return 0 tensionHits (zero leak from archived/pending/shredded/isolated!)
    const turnEmpty = await apiJson<{ tensionHits: Array<unknown> }>(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: HUMAN_TOK,
      body: { spaceId: spTarget.id, prompt: promptText, includeTensions: true },
    });
    assert.equal(turnEmpty.status, 200);
    assert.equal(turnEmpty.json.tensionHits.length, 0, `Leaked excluded tensions: ${turnEmpty.raw}`);
    for (const canary of [
      "ARCHIVED_ANCHOR_SECRET",
      "PENDING_SHRED_ANCHOR_SECRET",
      "SHREDDED_ANCHOR_SECRET",
      "ISOLATED_CLEANROOM_ANCHOR_SECRET",
    ]) {
      assert.equal(turnEmpty.raw.includes(canary), false, `Canary leaked: ${canary}`);
    }

    // Turn 2: Now add a valid active space TensionCard -> MUST recall exactly 1 redacted hit (not crowded out by excluded cards!)
    await extractCard(spActiveOther.id, "ACTIVE_CAFE_ANCHOR", "ACTIVE_CAFE_QUOTE");
    const turnActive = await apiJson<{
      tensionHits: Array<{ sourceDisclosed: boolean; sharedKeywords: string[]; card: { spaceId: string; predicate: string } }>;
    }>(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: HUMAN_TOK,
      body: { spaceId: spTarget.id, prompt: promptText, includeTensions: true },
    });
    assert.equal(turnActive.status, 200);
    assert.equal(turnActive.json.tensionHits.length, 1);
    assert.equal(turnActive.json.tensionHits[0].card.predicate, "bottleneck_shift_after_optimization");
    assert.equal(turnActive.json.tensionHits[0].card.spaceId, "[REDACTED_CROSS_SPACE]");
    assert.equal(turnActive.json.tensionHits[0].sourceDisclosed, false);
    assert.deepStrictEqual(turnActive.json.tensionHits[0].sharedKeywords, []);

    // Turn 3: Bot without allowCrossSpaceRecall MUST receive 0 cross-space tensionHits!
    const botRes = await apiJson<{ bot: { id: string } }>(daemon.url, "/api/bots", {
      method: "POST",
      token: HUMAN_TOK,
      body: {
        id: "bot_no_cross",
        name: "Local Steward",
        handle: "local-steward",
        personaPrompt: "Stay strictly inside this space.",
        disclosurePolicy: { allowCrossSpaceRecall: false },
      },
    });
    assert.equal(botRes.status, 201);
    const botTurn = await apiJson<{ tensionHits: Array<unknown> }>(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: HUMAN_TOK,
      body: {
        spaceId: spTarget.id,
        targetBotId: botRes.json.bot.id,
        prompt: promptText,
        includeTensions: true,
      },
    });
    assert.equal(botTurn.status, 200);
    assert.equal(botTurn.json.tensionHits.length, 0, "Bot with allowCrossSpaceRecall=false must not receive cross-space tensions");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// ============================================================================
// Workspace Bootstrap & Space Snapshot: Request Convergence + Full Isolation
// ============================================================================
test("V04B-BOOTSTRAP-1: GET /api/workspace/bootstrap & GET /api/spaces/:id/snapshot converge hydration with strict auth/archive/shred/isolated/secret gates", async () => {
  const dataDir = makeTempDir("silan-bootstrap-");
  const mountDir = makeTempDir("silan-bootstrap-mount-");
  const clock = makeMutableClock();

  // Populate mounted folder with a regular domain-neutral file + .git dir & symlink (blocked by PathGuard)
  fs.writeFileSync(path.join(mountDir, "chapter-outline.md"), "# Outline\nSection 1\n", "utf8");
  fs.mkdirSync(path.join(mountDir, ".git"));
  fs.symlinkSync("/etc/hosts", path.join(mountDir, "escape-link"));

  const HUMAN_TOK = "tok_human_boot";
  const SCOPED_HUMAN_A = "tok_scoped_human_a";
  const AGENT_A = "tok_agent_a";

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    clock,
    authenticator: (ctx) => {
      if (ctx.authorization === `Bearer ${HUMAN_TOK}`) {
        return { ok: true, principal: "lev", isHuman: true };
      }
      if (ctx.authorization === `Bearer ${SCOPED_HUMAN_A}`) {
        return { ok: true, principal: "editor-a", isHuman: true, spaceId: "spc_alpha" };
      }
      if (ctx.authorization === `Bearer ${AGENT_A}`) {
        return { ok: true, principal: "agent-a", isHuman: false, spaceId: "spc_alpha" };
      }
      return { ok: false };
    },
  });

  try {
    // 1. Create spaces: 2 active (spc_alpha with mounted folder, spc_beta), 1 archived, 1 ShredPending, 1 Shredded
    const mkSpace = async (body: Record<string, unknown>) => {
      const r = await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, "/api/spaces", {
        method: "POST",
        token: HUMAN_TOK,
        body,
      });
      assert.equal(r.status, 201, r.raw);
      return r.json.space;
    };

    const spAlpha = await mkSpace({ id: "spc_alpha", name: "Novel Manuscript", mountedFolders: [mountDir] });
    const spBeta = await mkSpace({ id: "spc_beta", name: "Cafe Marketing" });
    const spArchived = await mkSpace({ id: "spc_arch", name: "Archived 2025 Taxes" });
    const spPending = await mkSpace({ id: "spc_pend", name: "Pending Shred NDA" });
    const spShredded = await mkSpace({ id: "spc_shred", name: "Destroyed Secret Project" });

    // 2. Create bots: 1 active mounted in spAlpha, 1 active global (unmounted), 1 archived, 1 ShredPending
    const mkBot = async (body: Record<string, unknown>) => {
      const r = await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, "/api/bots", {
        method: "POST",
        token: HUMAN_TOK,
        body,
      });
      assert.equal(r.status, 201, r.raw);
      return r.json.bot;
    };

    const botWriter = await mkBot({
      id: "bot_writer",
      name: "Story Coach",
      handle: "story-coach",
      personaPrompt: "Helps structure chapters cleanly.",
    });
    const botMarketer = await mkBot({
      id: "bot_mkt",
      name: "Campaign Planner",
      handle: "campaign-planner",
      personaPrompt: "Plans local promotions.",
    });
    const botArchived = await mkBot({
      id: "bot_arch",
      name: "Dormant Historian",
      handle: "dormant-hist",
      personaPrompt: "Archived persona.",
    });
    const botPending = await mkBot({
      id: "bot_pend",
      name: "Pending Shred Bot",
      handle: "pending-shred-bot",
      personaPrompt: "BOT_PENDING_CANARY_PROMPT",
    });

    assert.equal(
      (await apiJson(daemon.url, `/api/spaces/${spAlpha.id}/bots`, { method: "POST", token: HUMAN_TOK, body: { botId: botWriter.id } })).status,
      201,
    );
    assert.equal(
      (await apiJson(daemon.url, `/api/spaces/${spAlpha.id}/bots`, { method: "POST", token: HUMAN_TOK, body: { botId: botPending.id } })).status,
      201,
    );

    // 3. Populate spAlpha with full rich data (note, synthesis, deliberation, mandate, commitments, memories, workstream, conversation, prepared effect, secret)
    const noteRes = await apiJson<{ note: { id: string } }>(daemon.url, `/api/spaces/${spAlpha.id}/notes`, {
      method: "POST",
      token: HUMAN_TOK,
      body: { title: "Chapter 1 Draft", markdown: "# Opening\nMorning rain on the harbor." },
    });
    assert.equal(noteRes.status, 201);

    assert.equal(
      (
        await apiJson(daemon.url, `/api/spaces/${spAlpha.id}/synthesis`, {
          method: "POST",
          token: HUMAN_TOK,
          body: {
            sections: {
              goalAndJudgment: [{ text: "Keep opening pace calm and atmospheric.", evidenceQuote: "Author note" }],
            },
          },
        })
      ).status,
      201,
    );

    assert.equal(
      (
        await apiJson(daemon.url, "/api/mandates", {
          method: "POST",
          token: HUMAN_TOK,
          body: { spaceId: spAlpha.id, title: "First-person narrator only", statement: "Never switch POV mid-chapter." },
        })
      ).status,
      201,
    );

    assert.equal(
      (
        await apiJson(daemon.url, "/api/deliberations", {
          method: "POST",
          token: HUMAN_TOK,
          body: {
            spaceId: spAlpha.id,
            question: "Should Chapter 1 start in winter?",
            chosenOption: "Late autumn rain",
            rationale: "Matches coastal light tone.",
            rejectedOptions: [{ option: "Midwinter blizzard", reason: "Too melodramatic" }],
            evidenceQuotes: ["Draft outline v1"],
            flipConditions: [{ id: "fc_1", condition: "Publisher requests winter theme" }],
          },
        })
      ).status,
      201,
    );

    const memActive = await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
      method: "POST",
      token: HUMAN_TOK,
      body: {
        spaceId: spAlpha.id,
        title: "Harbor lighting motif",
        content: "Use lantern reflections as recurring transition image.",
        evidenceQuote: "Harbor motif note",
      },
    });
    assert.equal(memActive.status, 201);

    const memToArchive = await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
      method: "POST",
      token: HUMAN_TOK,
      body: {
        spaceId: spAlpha.id,
        title: "Early discarded prologue",
        content: "Old prologue idea archived for later reference.",
        evidenceQuote: "Old draft",
      },
    });
    assert.equal(memToArchive.status, 201);
    assert.equal(
      (await apiJson(daemon.url, `/api/memory/${memToArchive.json.entry.id}/archive`, { method: "POST", token: HUMAN_TOK, body: {} })).status,
      200,
    );

    // Open + overdue commitments in spAlpha, plus one in spArchived & spBeta
    assert.equal(
      (
        await apiJson(daemon.url, `/api/spaces/${spAlpha.id}/commitments`, {
          method: "POST",
          token: HUMAN_TOK,
          body: { title: "Send chapter 1 to editor", status: "accepted", dueAtMs: T0 - 3_600_000 },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, `/api/spaces/${spBeta.id}/commitments`, {
          method: "POST",
          token: HUMAN_TOK,
          body: { title: "Print autumn menu flyers", status: "accepted", dueAtMs: T0 + 12 * 3_600_000 },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, `/api/spaces/${spArchived.id}/commitments`, {
          method: "POST",
          token: HUMAN_TOK,
          body: { title: "ARCHIVED_COMMITMENT_CANARY", status: "accepted" },
        })
      ).status,
      201,
    );

    // Workstream binding in spAlpha + trigger real contract drift alert via file write
    const wsRes = await apiJson<{ workstream: { id: string } }>(daemon.url, `/api/spaces/${spAlpha.id}/workstreams`, {
      method: "POST",
      token: HUMAN_TOK,
      body: {
        label: "Outline Watcher",
        contractGlobs: ["chapter-outline.md"],
        watchGlobs: ["chapter-outline.md"],
      },
    });
    assert.equal(wsRes.status, 201, wsRes.raw);
    assert.equal(
      (
        await apiJson(daemon.url, `/api/spaces/${spAlpha.id}/files/write`, {
          method: "POST",
          token: HUMAN_TOK,
          body: {
            path: path.join(mountDir, "chapter-outline.md"),
            content: "# Outline\nSection 1\nSection 2\n",
            verifyHint: "Verify chapter titles match glossary",
          },
        })
      ).status,
      200,
    );

    // Prepare an approval-gated file write (Ring-0 Prepared effect -> pending approval!)
    const prepEffect = await apiJson<{ state: string; effectId: string }>(
      daemon.url,
      `/api/spaces/${spAlpha.id}/files/write`,
      {
        method: "POST",
        token: HUMAN_TOK,
        body: {
          path: path.join(mountDir, "chapter-outline.md"),
          content: "# Outline\nPending approval edit\n",
          requireApproval: true,
        },
      },
    );
    assert.equal(prepEffect.status, 200);
    assert.equal(prepEffect.json.state, "Prepared");

    // Record a space conversation turn in spAlpha & a bot 1v1 turn for botWriter
    assert.equal(
      (
        await apiJson(daemon.url, "/api/runtime/turn", {
          method: "POST",
          token: HUMAN_TOK,
          body: { spaceId: spAlpha.id, prompt: "Review chapter 1 pacing", runReflect: false },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await apiJson(daemon.url, `/api/bots/${botWriter.id}/turn`, {
          method: "POST",
          token: HUMAN_TOK,
          body: { prompt: "Brainstorm chapter 2 transition" },
        })
      ).status,
      200,
    );

    // Store global + space secrets (plaintext MUST NEVER leak in bootstrap or snapshot!)
    const GLOBAL_SECRET_VAL = "sk-global-supersecret-canary-987654321";
    const SPACE_SECRET_VAL = "sk-alpha-supersecret-canary-123456789";
    assert.equal(
      (
        await apiJson(daemon.url, "/api/secrets", {
          method: "POST",
          token: HUMAN_TOK,
          body: { name: "GLOBAL_API_KEY", kind: "api_key", value: GLOBAL_SECRET_VAL, spaceId: null },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, "/api/secrets", {
          method: "POST",
          token: HUMAN_TOK,
          body: { name: "ALPHA_PUBLISHER_TOKEN", kind: "api_key", value: SPACE_SECRET_VAL, spaceId: spAlpha.id },
        })
      ).status,
      201,
    );

    // Create a clean-room isolated run + isolated spend to verify zero leakage into bootstrap/snapshot!
    const isoCreate = await apiJson<{ run: { id: string; isolatedCompartmentId: string } }>(
      daemon.url,
      "/api/isolated-runs",
      {
        method: "POST",
        token: HUMAN_TOK,
        body: {
          spaceId: spAlpha.id,
          recipeTag: "fresh-eyes-reader",
          instruction: "Evaluate opening chapter clarity with zero author bias.",
          artifacts: [{ label: "draft.md", content: "ISOLATED_CLEANROOM_BODY_CANARY" }],
        },
      },
    );
    assert.equal(isoCreate.status, 201);
    assert.equal(
      (
        await apiJson(daemon.url, "/api/spend", {
          method: "POST",
          token: HUMAN_TOK,
          body: {
            id: "spn_iso_1",
            spaceId: spAlpha.id,
            taskId: `isolated_run:${isoCreate.json.run.id}`,
            provider: "openai",
            model: "gpt-test",
            inputTokens: 100,
            outputTokens: 50,
            costUsd: 1.25,
            recordedAtMs: T0,
          },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, "/api/spend", {
          method: "POST",
          token: HUMAN_TOK,
          body: {
            id: "spn_norm_1",
            spaceId: spAlpha.id,
            provider: "openai",
            model: "gpt-test",
            inputTokens: 100,
            outputTokens: 50,
            costUsd: 0.25,
            recordedAtMs: T0,
          },
        })
      ).status,
      201,
    );

    // Archive spArchived & botArchived; put spPending & botPending into ShredPending; fully shred spShredded
    assert.equal(
      (await apiJson(daemon.url, `/api/spaces/${spArchived.id}/archive`, { method: "POST", token: HUMAN_TOK, body: {} })).status,
      200,
    );
    assert.equal(
      (await apiJson(daemon.url, `/api/bots/${botArchived.id}/archive`, { method: "POST", token: HUMAN_TOK, body: {} })).status,
      200,
    );

    const pendSpRec = await apiJson<{ record: { id: string } }>(
      daemon.url,
      `/api/compartments/${spPending.compartmentId}/records`,
      { method: "POST", token: HUMAN_TOK, body: { plaintext: "PENDING_SPACE_CANARY" } },
    );
    assert.equal(
      (
        await apiJson(daemon.url, "/api/holds", {
          method: "POST",
          token: HUMAN_TOK,
          body: { holdId: "hold_boot_sp", recordId: pendSpRec.json.record.id, holder: "legal" },
        })
      ).status,
      201,
    );
    assert.equal(
      (await apiJson<{ status: string }>(daemon.url, `/api/compartments/${spPending.compartmentId}/shred`, { method: "POST", token: HUMAN_TOK })).json.status,
      "ShredPending",
    );

    const pendBotRec = await apiJson<{ record: { id: string } }>(
      daemon.url,
      `/api/compartments/${botPending.compartmentId}/records`,
      { method: "POST", token: HUMAN_TOK, body: { plaintext: "PENDING_BOT_CANARY" } },
    );
    assert.equal(
      (
        await apiJson(daemon.url, "/api/holds", {
          method: "POST",
          token: HUMAN_TOK,
          body: { holdId: "hold_boot_bot", recordId: pendBotRec.json.record.id, holder: "legal" },
        })
      ).status,
      201,
    );
    assert.equal(
      (await apiJson<{ status: string }>(daemon.url, `/api/compartments/${botPending.compartmentId}/shred`, { method: "POST", token: HUMAN_TOK })).json.status,
      "ShredPending",
    );

    assert.equal(
      (await apiJson<{ status: string }>(daemon.url, `/api/compartments/${spShredded.compartmentId}/shred`, { method: "POST", token: HUMAN_TOK })).json.status,
      "Shredded",
    );

    // === A. Unrestricted Human: 1-call GET /api/workspace/bootstrap?activeSpaceId=spc_alpha ===
    const bootRes = await apiJson<WorkspaceBootstrapResponse>(
      daemon.url,
      `/api/workspace/bootstrap?activeSpaceId=${spAlpha.id}`,
      { token: HUMAN_TOK },
    );
    assert.equal(bootRes.status, 200, bootRes.raw);
    const boot = WorkspaceBootstrapResponseSchema.parse(bootRes.json);

    assert.equal(boot.includeArchived, false);
    assert.equal(boot.health.ok, true);
    assert.equal(boot.session.isHuman, true);
    assert.equal(boot.cursor > 0, true);
    assert.equal(boot.counts.activeSpaces, 2);
    assert.equal(boot.counts.archivedSpaces, 1);
    assert.equal(boot.counts.activeBots, 2);
    assert.equal(boot.counts.archivedBots, 1);
    assert.deepStrictEqual(boot.spaces.map((s) => s.id), [spAlpha.id, spBeta.id]);
    assert.deepStrictEqual(boot.bots.map((b) => b.id), [botWriter.id, botMarketer.id]);

    const alphaSummary = boot.spaces.find((s) => s.id === spAlpha.id)!;
    assert.equal(alphaSummary.counts.notes, 1);
    assert.equal(alphaSummary.counts.deliberations, 1);
    assert.equal(alphaSummary.counts.mandates, 1);
    assert.equal(alphaSummary.counts.workstreams, 1);
    assert.equal(alphaSummary.counts.bots, 1, "ShredPending bot must NOT be counted as mounted");
    assert.equal(alphaSummary.counts.openCommitments, 1);
    assert.equal(alphaSummary.counts.conversations, 1);
    assert.equal(alphaSummary.counts.unackedDriftAlerts, 1);
    assert.deepStrictEqual(alphaSummary.mountedBotIds, [botWriter.id]);

    assert.equal(boot.approvals.pendingCount, 1);
    assert.equal(boot.approvals.items[0].effectId, prepEffect.json.effectId);
    assert.equal("tmpPath" in (boot.approvals.items[0] as Record<string, unknown>), false);
    assert.equal(boot.commitments.openCount, 2);
    assert.equal(boot.commitments.overdueCount, 1);
    assert.equal(boot.commitments.dueSoonCount, 1);
    assert.equal(boot.notifications.unackedDriftAlertCount, 1);
    assert.equal(boot.recentThreads.length, 2, "Expected 1 space thread + 1 bot 1v1 thread");
    assert.equal(boot.spend.dailySpentUsd, 0.25, "Clean-room isolated run spend ($1.25) must be excluded");
    assert.equal(boot.vaultSummary.globalSecretCount, 1);
    assert.ok(boot.modelSettings !== null);

    // Embedded activeSpaceSnapshot populated in the SAME single request!
    assert.ok(boot.activeSpaceSnapshot !== null);
    assert.equal(boot.activeSpaceSnapshot.space.id, spAlpha.id);
    assert.equal(boot.activeSpaceSnapshot.notes.length, 1);
    assert.equal(boot.activeSpaceSnapshot.memories.entries.length, 1, "Archived memory hidden by default");
    assert.equal(boot.activeSpaceSnapshot.synthesis?.revision, 1);
    assert.equal(boot.activeSpaceSnapshot.deliberations.length, 1);
    assert.equal(boot.activeSpaceSnapshot.mandates.length, 1);
    assert.equal(boot.activeSpaceSnapshot.workstreams.length, 1);
    assert.equal(boot.activeSpaceSnapshot.driftAlerts.length, 1);

    // Zero leakage of secrets, isolated runs, archived commitments, ShredPending/Shredded entities
    for (const forbidden of [
      GLOBAL_SECRET_VAL,
      SPACE_SECRET_VAL,
      "TOP_SECRET_ENV_VALUE",
      "ISOLATED_CLEANROOM_BODY_CANARY",
      isoCreate.json.run.isolatedCompartmentId,
      "ARCHIVED_COMMITMENT_CANARY",
      "BOT_PENDING_CANARY_PROMPT",
      spPending.id,
      spShredded.id,
      botPending.id,
    ]) {
      assert.equal(bootRes.raw.includes(forbidden), false, `Bootstrap leaked forbidden token: ${forbidden}`);
    }

    // === B. Bootstrap with ?includeArchived=true includes archived summaries without expanding sub-resources ===
    const bootArchRes = await apiJson<WorkspaceBootstrapResponse>(
      daemon.url,
      "/api/workspace/bootstrap?includeArchived=true",
      { token: HUMAN_TOK },
    );
    assert.equal(bootArchRes.status, 200);
    assert.equal(bootArchRes.json.spaces.some((s) => s.id === spArchived.id), true);
    assert.equal(bootArchRes.json.bots.some((b) => b.id === botArchived.id), true);
    assert.equal(bootArchRes.json.spaces.some((s) => s.id === spPending.id || s.id === spShredded.id), false);
    assert.equal(bootArchRes.json.bots.some((b) => b.id === botPending.id), false);
    assert.equal(bootArchRes.json.activeSpaceSnapshot, null);

    // === C. On-demand GET /api/spaces/:id/snapshot (single call replaces 6+ requests) ===
    const snapRes = await apiJson<SpaceSnapshotResponse>(
      daemon.url,
      `/api/spaces/${spAlpha.id}/snapshot?includeArchived=true`,
      { token: HUMAN_TOK },
    );
    assert.equal(snapRes.status, 200, snapRes.raw);
    const snap = SpaceSnapshotResponseSchema.parse(snapRes.json);
    assert.equal(snap.files.included, true);
    assert.equal(snap.files.available, true);
    assert.equal(snap.files.mounts.length, 1);
    const entryNames = snap.files.mounts[0].entries.map((e) => e.name);
    assert.equal(entryNames.includes("chapter-outline.md"), true);
    assert.equal(entryNames.includes(".git"), false, "Sensitive .git must be filtered by PathGuard");
    assert.equal(entryNames.includes("escape-link"), false, "Symlinks must be filtered by PathGuard");
    assert.equal(snap.memories.entries.length, 2, "includeArchived=true surfaces archived memory too");
    assert.equal(snap.secrets.length, 1);
    assert.equal(snapRes.raw.includes(SPACE_SECRET_VAL), false, "Snapshot must never expose secret plaintext");
    assert.equal(snapRes.raw.includes(GLOBAL_SECRET_VAL), false);
    assert.equal(snapRes.raw.includes("BOT_PENDING_CANARY_PROMPT"), false);

    // ShredPending & Shredded spaces MUST return 410 on snapshot AND bootstrap activeSpaceId!
    for (const blockedSpace of [spPending.id, spShredded.id]) {
      assert.equal(
        (await apiJson(daemon.url, `/api/spaces/${blockedSpace}/snapshot`, { token: HUMAN_TOK })).status,
        410,
      );
      assert.equal(
        (await apiJson(daemon.url, `/api/workspace/bootstrap?activeSpaceId=${blockedSpace}`, { token: HUMAN_TOK })).status,
        410,
      );
    }

    // === D. Strict principal isolation: scoped human & non-human agent bound to spc_alpha ===
    const scopedHumanBoot = await apiJson<WorkspaceBootstrapResponse>(
      daemon.url,
      "/api/workspace/bootstrap",
      { token: SCOPED_HUMAN_A },
    );
    assert.equal(scopedHumanBoot.status, 200);
    assert.deepStrictEqual(scopedHumanBoot.json.spaces.map((s) => s.id), [spAlpha.id]);
    assert.deepStrictEqual(scopedHumanBoot.json.bots.map((b) => b.id), [botWriter.id]);
    assert.equal(scopedHumanBoot.json.modelSettings, null);
    assert.equal(scopedHumanBoot.json.vaultSummary.globalSecretCount, 0);
    assert.equal(scopedHumanBoot.json.counts.activePairedDevices, 0);
    assert.equal(scopedHumanBoot.json.approvals.pendingCount, 1);
    assert.equal(scopedHumanBoot.raw.includes(spBeta.id), false);
    assert.equal(scopedHumanBoot.raw.includes(botMarketer.id), false);
    assert.equal(scopedHumanBoot.raw.includes("GLOBAL_API_KEY"), false);

    const agentBoot = await apiJson<WorkspaceBootstrapResponse>(
      daemon.url,
      "/api/workspace/bootstrap",
      { token: AGENT_A },
    );
    assert.equal(agentBoot.status, 200);
    assert.equal(agentBoot.json.approvals.pendingCount, 0, "Non-human agent must not see Ring-0 effects");
    assert.equal(agentBoot.json.recentThreads.every((t) => t.scopeKind === "space" && t.spaceId === spAlpha.id), true);

    // Cross-space access attempts -> 403 CrossSpaceAccessDenied!
    assert.equal(
      (await apiJson(daemon.url, `/api/workspace/bootstrap?activeSpaceId=${spBeta.id}`, { token: SCOPED_HUMAN_A })).status,
      403,
    );
    assert.equal(
      (await apiJson(daemon.url, `/api/spaces/${spBeta.id}/snapshot`, { token: SCOPED_HUMAN_A })).status,
      403,
    );
    assert.equal(
      (await apiJson(daemon.url, `/api/spaces/${spBeta.id}/snapshot`, { token: AGENT_A })).status,
      403,
    );

    // Unauthenticated & IME DPoP rejected with 401!
    assert.equal((await apiJson(daemon.url, "/api/workspace/bootstrap")).status, 401);
    assert.equal(
      (await apiJson(daemon.url, "/api/workspace/bootstrap", { authHeader: "DPoP fake.jwt.token" })).status,
      401,
    );
    assert.equal((await apiJson(daemon.url, `/api/spaces/${spAlpha.id}/snapshot`)).status, 401);

    // Backward compatibility: existing standalone routes still work identically!
    assert.equal((await apiJson(daemon.url, "/api/spaces", { token: HUMAN_TOK })).status, 200);
    assert.equal((await apiJson(daemon.url, `/api/spaces/${spAlpha.id}/notes`, { token: HUMAN_TOK })).status, 200);
    assert.equal((await apiJson(daemon.url, "/api/bots", { token: HUMAN_TOK })).status, 200);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

// ============================================================================
// Red-Team Regression Suite: CR-B1..CR-B6 + NB-1/NB-2
// ============================================================================
test("V04B-CR-B1..B6: Red-Team fixes (ShredPending Bot workstream/drift, global tension archive/410, scoped bootstrap 410, >50 effects crowding & non-fs ShredPending effect, archived Bot mount hiding, conflict resolve fail-closed, conversation count & read-only mount isolation)", async () => {
  const dataDir = makeTempDir("silan-cr-b-");
  const mountGood = makeTempDir("silan-cr-mount-good-");
  const mountMissing = path.join(os.tmpdir(), `silan-cr-mount-missing-${Date.now()}`);
  fs.writeFileSync(path.join(mountGood, "shared-spec.md"), "# Shared v1\n", "utf8");
  fs.writeFileSync(path.join(mountGood, "bot-only.md"), "# Bot-only v1\n", "utf8");
  fs.writeFileSync(path.join(mountGood, "bulk.txt"), "0\n", "utf8");

  const clock = makeMutableClock();
  const HUMAN_TOK = "tok_cr_human";
  const SCOPED_PEND_TOK = "tok_cr_scoped_pend";
  const SCOPED_SHRED_TOK = "tok_cr_scoped_shred";

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    clock,
    authenticator: (ctx) => {
      if (ctx.authorization === `Bearer ${HUMAN_TOK}`) {
        return { ok: true, principal: "lev", isHuman: true };
      }
      if (ctx.authorization === `Bearer ${SCOPED_PEND_TOK}`) {
        return { ok: true, principal: "scoped-pend", isHuman: true, spaceId: "spc_cr_pend" };
      }
      if (ctx.authorization === `Bearer ${SCOPED_SHRED_TOK}`) {
        return { ok: true, principal: "scoped-shred", isHuman: true, spaceId: "spc_cr_shred" };
      }
      return { ok: false };
    },
  });

  try {
    const mkSpace = async (body: Record<string, unknown>) => {
      const r = await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, "/api/spaces", {
        method: "POST",
        token: HUMAN_TOK,
        body,
      });
      assert.equal(r.status, 201, r.raw);
      return r.json.space;
    };

    const spMain = await mkSpace({ id: "spc_cr_main", name: "Main Studio", mountedFolders: [mountMissing, mountGood] });
    const spArch = await mkSpace({ id: "spc_cr_arch", name: "Archived Studio" });
    const spPend = await mkSpace({ id: "spc_cr_pend", name: "Pending Shred Studio" });
    const spShred = await mkSpace({ id: "spc_cr_shred", name: "Shredded Studio" });

    // NB-2: Read-only snapshot with [missingMount, goodMount] MUST isolate missingMount error,
    // return goodMount entries, AND NOT create dataDir/preimages before any file write!
    const preimagesPath = path.join(dataDir, "preimages");
    assert.equal(fs.existsSync(preimagesPath), false, "preimages dir should not exist before writes");
    const roSnap = await apiJson<SpaceSnapshotResponse>(daemon.url, `/api/spaces/${spMain.id}/snapshot`, {
      token: HUMAN_TOK,
    });
    assert.equal(roSnap.status, 200, roSnap.raw);
    assert.equal(roSnap.json.files.available, true);
    assert.equal(roSnap.json.files.mounts.length, 2);
    assert.ok(roSnap.json.files.mounts[0].error, "Missing mount should report isolated error");
    assert.equal(roSnap.json.files.mounts[1].error, undefined);
    assert.equal(
      roSnap.json.files.mounts[1].entries.some((e) => e.name === "shared-spec.md"),
      true,
    );
    assert.equal(fs.existsSync(preimagesPath), false, "Read-only snapshot GET must NOT create preimages/ directory");

    // Re-point spMain to healthy mountGood only so PlainFolderPort writes below work cleanly.
    assert.equal(
      (
        await apiJson(daemon.url, `/api/spaces/${spMain.id}`, {
          method: "PATCH",
          token: HUMAN_TOK,
          body: { mountedFolders: [mountGood] },
        })
      ).status,
      200,
    );

    // Create 3 bots: live, archived (mounted into spMain before archiving!), and ShredPending
    const mkBot = async (body: Record<string, unknown>) => {
      const r = await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, "/api/bots", {
        method: "POST",
        token: HUMAN_TOK,
        body,
      });
      assert.equal(r.status, 201, r.raw);
      return r.json.bot;
    };
    const botLive = await mkBot({ id: "bot_cr_live", name: "Live Editor", handle: "cr-live", personaPrompt: "Live" });
    const botArch = await mkBot({ id: "bot_cr_arch", name: "Archived Editor", handle: "cr-arch", personaPrompt: "Archived" });
    const botPend = await mkBot({ id: "bot_cr_pend", name: "Pending Bot", handle: "cr-pend", personaPrompt: "Pend" });

    for (const b of [botLive, botArch, botPend]) {
      assert.equal(
        (await apiJson(daemon.url, `/api/spaces/${spMain.id}/bots`, { method: "POST", token: HUMAN_TOK, body: { botId: b.id } })).status,
        201,
      );
    }

    // CR-B1 setup: workstream bound to botLive + workstream bound to botPend (shared file) + botPend-only file
    const wsHuman = await apiJson<{ workstream: { id: string } }>(daemon.url, `/api/spaces/${spMain.id}/workstreams`, {
      method: "POST",
      token: HUMAN_TOK,
      body: { label: "Live Shared Watcher", botId: botLive.id, contractGlobs: ["shared-spec.md"], watchGlobs: ["shared-spec.md"] },
    });
    assert.equal(wsHuman.status, 201);
    const wsPendShared = await apiJson<{ workstream: { id: string } }>(daemon.url, `/api/spaces/${spMain.id}/workstreams`, {
      method: "POST",
      token: HUMAN_TOK,
      body: { label: "Pending Shared Watcher", botId: botPend.id, contractGlobs: ["shared-spec.md"], watchGlobs: ["shared-spec.md"] },
    });
    assert.equal(wsPendShared.status, 201);
    const wsPendOnly = await apiJson<{ workstream: { id: string } }>(daemon.url, `/api/spaces/${spMain.id}/workstreams`, {
      method: "POST",
      token: HUMAN_TOK,
      body: { label: "Pending Only Watcher", botId: botPend.id, contractGlobs: ["bot-only.md"], watchGlobs: ["bot-only.md"] },
    });
    assert.equal(wsPendOnly.status, 201);

    // Trigger drift on shared-spec.md (sourced by wsPendShared!) and bot-only.md (affects ONLY wsPendOnly!)
    assert.equal(
      (
        await apiJson(daemon.url, `/api/spaces/${spMain.id}/files/write`, {
          method: "POST",
          token: HUMAN_TOK,
          body: {
            path: path.join(mountGood, "shared-spec.md"),
            content: "# Shared v2\n",
            sourceWorkstreamId: wsPendShared.json.workstream.id,
          },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await apiJson(daemon.url, `/api/spaces/${spMain.id}/files/write`, {
          method: "POST",
          token: HUMAN_TOK,
          body: { path: path.join(mountGood, "bot-only.md"), content: "# Bot-only v2\n" },
        })
      ).status,
      200,
    );

    // CR-B4 setup A: prepare 1 approval-gated effect, then perform 55 Confirmed writes on a separate file after it!
    const oldPrep = await apiJson<{ effectId: string; state: string }>(daemon.url, `/api/spaces/${spMain.id}/files/write`, {
      method: "POST",
      token: HUMAN_TOK,
      body: { path: path.join(mountGood, "bulk.txt"), content: "pending-approval\n", requireApproval: true },
    });
    assert.equal(oldPrep.status, 200);
    assert.equal(oldPrep.json.state, "Prepared");
    for (let i = 1; i <= 55; i++) {
      const w = await apiJson(daemon.url, `/api/spaces/${spMain.id}/files/write`, {
        method: "POST",
        token: HUMAN_TOK,
        body: { path: path.join(mountGood, "bulk-confirmed.txt"), content: `confirmed-${i}\n` },
      });
      assert.equal(w.status, 200, w.raw);
    }

    // CR-B4 setup B: register a NON-plain-folder-port external effect tied to spPend via daemon_events
    daemon.kernel.registerPort({
      id: "custom-webhook-port",
      kind: "deterministic",
      trusted: true,
      externalEgress: true,
      physicalCeiling: "irreversible",
      allowedProvenance: ["stated"],
    });
    const capExt = {
      id: "cap_cr_ext_1",
      issuer: "human-port",
      subject: spPend.id,
      compartment: spPend.compartmentId,
      allowedActions: [
        { right: "Commit" as const, target: "webhook_sink", purpose: "external_effect", worldScope: "real" as const },
        { right: "Export" as const, target: "webhook_sink", purpose: "external_effect", worldScope: "real" as const },
      ],
      issuedEpoch: daemon.kernel.getAuthorityEpoch(),
      execExpiresBootMs: clock.bootNowMs() + 60_000,
      kekExpiresBootMs: clock.bootNowMs() + 60_000,
      worldScope: "real" as const,
      maxDisclosureBits: 0,
    };
    const extEffectId = "eff_cr_pend_nonfs";
    daemon.kernel.prepareExternalEffect({
      effectId: extEffectId,
      portId: "custom-webhook-port",
      declaredClass: "irreversible",
      sinkId: "webhook_sink",
      idempotent: false,
      probeMode: "monotonic_cursor",
      preWatermark: "sha256:opaque_digest_01",
      mutexTuple: "webhook_sink:cr_pend_1",
      cap: capExt,
      cost: {},
      payload: {},
    });
    daemon.store.emitEvent({
      type: "effect.prepared",
      spaceId: spPend.id,
      entityId: extEffectId,
      authorityEpoch: daemon.kernel.getAuthorityEpoch(),
      payload: { state: "Prepared", portId: "custom-webhook-port" },
    });

    // NB-1 setup: create 2 separate conversations in spMain so conversationLimit=1 truncates list while counts stays 2
    assert.equal(
      (
        await apiJson(daemon.url, "/api/runtime/turn", {
          method: "POST",
          token: HUMAN_TOK,
          body: { spaceId: spMain.id, conversationId: "conv_cr_1", prompt: "First thread", runReflect: false },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await apiJson(daemon.url, "/api/runtime/turn", {
          method: "POST",
          token: HUMAN_TOK,
          body: { spaceId: spMain.id, conversationId: "conv_cr_2", prompt: "Second thread", runReflect: false },
        })
      ).status,
      200,
    );

    // CR-B2 setup: extract TensionCards on spArch & spPend
    for (const [spId, anchor] of [
      [spArch.id, "CR_ARCHIVED_TENSION_ANCHOR"],
      [spPend.id, "CR_PENDING_TENSION_ANCHOR"],
    ] as const) {
      assert.equal(
        (
          await apiJson(daemon.url, `/api/spaces/${spId}/tensions/extract`, {
            method: "POST",
            token: HUMAN_TOK,
            body: {
              candidates: [{ predicate: "bottleneck_shift_after_optimization", anchor, evidenceQuote: anchor, confidence: 0.95 }],
            },
          })
        ).status,
        201,
      );
    }

    // Put spArch & botArch into archived; put spPend & botPend into ShredPending; fully shred spShred
    assert.equal((await apiJson(daemon.url, `/api/spaces/${spArch.id}/archive`, { method: "POST", token: HUMAN_TOK, body: {} })).status, 200);
    assert.equal((await apiJson(daemon.url, `/api/bots/${botArch.id}/archive`, { method: "POST", token: HUMAN_TOK, body: {} })).status, 200);

    const holdSpRec = await apiJson<{ record: { id: string } }>(daemon.url, `/api/compartments/${spPend.compartmentId}/records`, {
      method: "POST",
      token: HUMAN_TOK,
      body: { plaintext: "hold sp pend" },
    });
    assert.equal(
      (await apiJson(daemon.url, "/api/holds", { method: "POST", token: HUMAN_TOK, body: { holdId: "hold_cr_sp", recordId: holdSpRec.json.record.id, holder: "legal" } })).status,
      201,
    );
    assert.equal(
      (await apiJson<{ status: string }>(daemon.url, `/api/compartments/${spPend.compartmentId}/shred`, { method: "POST", token: HUMAN_TOK })).json.status,
      "ShredPending",
    );

    const holdBotRec = await apiJson<{ record: { id: string } }>(daemon.url, `/api/compartments/${botPend.compartmentId}/records`, {
      method: "POST",
      token: HUMAN_TOK,
      body: { plaintext: "hold bot pend" },
    });
    assert.equal(
      (await apiJson(daemon.url, "/api/holds", { method: "POST", token: HUMAN_TOK, body: { holdId: "hold_cr_bot", recordId: holdBotRec.json.record.id, holder: "legal" } })).status,
      201,
    );
    assert.equal(
      (await apiJson<{ status: string }>(daemon.url, `/api/compartments/${botPend.compartmentId}/shred`, { method: "POST", token: HUMAN_TOK })).json.status,
      "ShredPending",
    );

    assert.equal(
      (await apiJson<{ status: string }>(daemon.url, `/api/compartments/${spShred.compartmentId}/shred`, { method: "POST", token: HUMAN_TOK })).json.status,
      "Shredded",
    );

    // === Verify CR-B1, CR-B4, CR-B5 on GET /api/workspace/bootstrap ===
    const bootRes = await apiJson<WorkspaceBootstrapResponse>(
      daemon.url,
      `/api/workspace/bootstrap?activeSpaceId=${spMain.id}`,
      { token: HUMAN_TOK },
    );
    assert.equal(bootRes.status, 200, bootRes.raw);
    const boot = WorkspaceBootstrapResponseSchema.parse(bootRes.json);
    const mainSum = boot.spaces.find((s) => s.id === spMain.id)!;

    // CR-B1 assertions: ShredPending bot's workstreams & bot-only drift alert are gone; shared alert stripped cleanly!
    assert.equal(mainSum.counts.workstreams, 1, "ShredPending bot workstreams must not be counted");
    assert.equal(mainSum.counts.unackedDriftAlerts, 1, "bot-only drift alert must be dropped");
    assert.equal(boot.counts.unackedDriftAlerts, 1);
    assert.equal(boot.notifications.unackedDriftAlerts.length, 1);
    assert.equal(boot.notifications.unackedDriftAlerts[0].relPath, "shared-spec.md");
    assert.equal(boot.notifications.unackedDriftAlerts[0].sourceWorkstreamId, null, "ShredPending sourceWorkstreamId must be stripped");
    assert.deepStrictEqual(boot.notifications.unackedDriftAlerts[0].affectedWorkstreamIds, [wsHuman.json.workstream.id]);
    assert.deepStrictEqual(boot.notifications.unackedDriftAlerts[0].affectedBotIds, [botLive.id]);
    assert.equal(boot.activeSpaceSnapshot!.workstreams.length, 1);
    assert.equal(boot.activeSpaceSnapshot!.driftAlerts.length, 1);
    assert.equal(bootRes.raw.includes(botPend.id), false, "ShredPending bot ID must not leak anywhere in bootstrap");
    assert.equal(bootRes.raw.includes(wsPendShared.json.workstream.id), false);
    assert.equal(bootRes.raw.includes(wsPendOnly.json.workstream.id), false);

    // CR-B4 assertions: old Prepared approval survives >55 Confirmed writes, AND non-fs ShredPending effect is excluded!
    assert.equal(
      boot.approvals.items.some((e) => e.effectId === oldPrep.json.effectId),
      true,
      "Old Prepared approval must NOT be crowded out by >50 Confirmed writes",
    );
    assert.equal(
      boot.approvals.items.some((e) => e.effectId === extEffectId),
      false,
      "Non-plain-folder-port ShredPending effect must NOT leak into bootstrap.approvals",
    );
    const effApi = await apiJson<{ effects: Array<{ effectId: string }> }>(daemon.url, "/api/effects?limit=100", {
      token: HUMAN_TOK,
    });
    assert.equal(effApi.status, 200);
    assert.equal(
      effApi.json.effects.some((e) => e.effectId === extEffectId),
      false,
      "Non-plain-folder-port ShredPending effect must NOT leak into GET /api/effects",
    );

    // CR-B5 assertions: archived Bot hidden from mountedBotIds, counts.bots & snapshot.spaceBots when includeArchived=false
    assert.deepStrictEqual(mainSum.mountedBotIds, [botLive.id]);
    assert.equal(mainSum.counts.bots, 1);
    assert.deepStrictEqual(
      boot.activeSpaceSnapshot!.spaceBots.map((sb) => sb.botId),
      [botLive.id],
    );
    const snapArch = await apiJson<SpaceSnapshotResponse>(
      daemon.url,
      `/api/spaces/${spMain.id}/snapshot?includeArchived=true&conversationLimit=1`,
      { token: HUMAN_TOK },
    );
    assert.equal(snapArch.status, 200);
    assert.equal(snapArch.json.spaceBots.some((sb) => sb.botId === botArch.id), true, "includeArchived=true includes archived bot");
    assert.equal(snapArch.json.spaceBots.some((sb) => sb.botId === botPend.id), false, "ShredPending bot stays hidden even with includeArchived=true");
    // NB-1 assertion: counts.conversations reflects full count (2) even when conversationLimit=1 slices list to 1!
    assert.equal(snapArch.json.conversations.length, 1);
    assert.equal(snapArch.json.counts.conversations, 2);

    // === Verify CR-B2: global POST /api/tensions/retrieve excludes archived Space & scoped ShredPending returns 410 ===
    const globalTensions = await apiJson<{ hits: Array<{ card: { anchor: string } }> }>(
      daemon.url,
      "/api/tensions/retrieve",
      {
        method: "POST",
        token: HUMAN_TOK,
        body: { predicate: "bottleneck_shift_after_optimization", crossSpace: false },
      },
    );
    assert.equal(globalTensions.status, 200);
    assert.equal(globalTensions.raw.includes("CR_ARCHIVED_TENSION_ANCHOR"), false, "Global tension retrieve leaked archived space");
    assert.equal(globalTensions.raw.includes("CR_PENDING_TENSION_ANCHOR"), false, "Global tension retrieve leaked ShredPending space");

    const scopedPendTension = await apiJson(daemon.url, "/api/tensions/retrieve", {
      method: "POST",
      token: SCOPED_PEND_TOK,
      body: { predicate: "bottleneck_shift_after_optimization" },
    });
    assert.equal(scopedPendTension.status, 410, `Scoped ShredPending tension retrieve must return 410, got ${scopedPendTension.status}`);

    // === Verify CR-B3: scoped token bound to ShredPending or Shredded Space gets 410 on /api/workspace/bootstrap ===
    const pendBoot = await apiJson<{ error: string }>(daemon.url, "/api/workspace/bootstrap", { token: SCOPED_PEND_TOK });
    assert.equal(pendBoot.status, 410, `Scoped ShredPending bootstrap must return 410, got ${pendBoot.status}: ${pendBoot.raw}`);
    assert.match(pendBoot.json.error, /CompartmentShredded/);
    assert.equal(pendBoot.raw.includes("dailySpentUsd"), false, "Must not leak spend on 410");

    const shredBoot = await apiJson<{ error: string }>(daemon.url, "/api/workspace/bootstrap", { token: SCOPED_SHRED_TOK });
    assert.equal(shredBoot.status, 410, `Scoped Shredded bootstrap must return 410, got ${shredBoot.status}: ${shredBoot.raw}`);
    assert.match(shredBoot.json.error, /CompartmentShredded/);

    // === Verify CR-B6: POST /api/memory/conflicts/:id/resolve fails closed on !entry (404) and !bot (410) ===
    const cm1 = await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
      method: "POST",
      token: HUMAN_TOK,
      body: {
        scope: "botInSpace",
        spaceId: spMain.id,
        botId: botLive.id,
        title: "CR-B6 policy",
        content: "Always open shop at 7am sharp.",
        evidenceQuote: "Always open shop at 7am",
      },
    });
    const cm2 = await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
      method: "POST",
      token: HUMAN_TOK,
      body: {
        scope: "botInSpace",
        spaceId: spMain.id,
        botId: botLive.id,
        title: "CR-B6 policy",
        content: "Never open shop at 7am; open at 9am.",
        evidenceQuote: "Never open shop at 7am",
      },
    });
    assert.equal(cm1.status, 201);
    assert.equal(cm2.status, 201);
    assert.equal(
      (await apiJson(daemon.url, "/api/memory/consolidate", { method: "POST", token: HUMAN_TOK, body: { spaceId: spMain.id } })).status,
      200,
    );
    const conflictsList = await apiJson<{ conflicts: Array<{ id: string }> }>(
      daemon.url,
      `/api/memory/conflicts?spaceId=${spMain.id}`,
      { token: HUMAN_TOK },
    );
    assert.ok(conflictsList.json.conflicts.length >= 1);
    const candId = conflictsList.json.conflicts[0].id;

    // Test !bot -> 410 CompartmentShredded (simulate orphaned bot_id on entryA)
    const cogDb = daemon.memoryStore.getDatabase();
    cogDb.prepare(`UPDATE memory_entries SET bot_id = 'bot_deleted_ghost' WHERE id = ?`).run(cm1.json.entry.id);
    const resMissingBot = await apiJson<{ error: string }>(
      daemon.url,
      `/api/memory/conflicts/${candId}/resolve`,
      { method: "POST", token: HUMAN_TOK, body: { status: "resolved" } },
    );
    assert.equal(resMissingBot.status, 410, `Expected 410 when bot row missing, got ${resMissingBot.status}: ${resMissingBot.raw}`);
    assert.match(resMissingBot.json.error, /CompartmentShredded/);

    // Test !entry -> 404 ConflictCandidateNotFound (simulate missing entry row)
    cogDb.prepare(`DELETE FROM memory_entries WHERE id = ?`).run(cm1.json.entry.id);
    const resMissingEntry = await apiJson<{ error: string }>(
      daemon.url,
      `/api/memory/conflicts/${candId}/resolve`,
      { method: "POST", token: HUMAN_TOK, body: { status: "resolved" } },
    );
    assert.equal(resMissingEntry.status, 404, `Expected 404 when entry missing, got ${resMissingEntry.status}: ${resMissingEntry.raw}`);

    // === Verify CR-B1-R2 (ghost-alert kill on wsHuman ack while wsPend unacked) ===
    const liveAlert = boot.notifications.unackedDriftAlerts[0];
    const ackLive = await apiJson(
      daemon.url,
      `/api/spaces/${spMain.id}/workstreams/${wsHuman.json.workstream.id}/ack`,
      {
        method: "POST",
        token: HUMAN_TOK,
        body: { generation: liveAlert.generation, cursor: liveAlert.eventCursor },
      },
    );
    assert.equal(ackLive.status, 200, ackLive.raw);

    const bootAfterAck = await apiJson<WorkspaceBootstrapResponse>(
      daemon.url,
      `/api/workspace/bootstrap?activeSpaceId=${spMain.id}`,
      { token: HUMAN_TOK },
    );
    assert.equal(bootAfterAck.status, 200);
    assert.equal(bootAfterAck.json.counts.unackedDriftAlerts, 0, "ShredPending bot unacked alert must NOT remain as a ghost alert after wsHuman acks");
    assert.equal(bootAfterAck.json.notifications.unackedDriftAlerts.length, 0);
    assert.equal(bootAfterAck.json.activeSpaceSnapshot!.driftAlerts.length, 0);
    assert.equal(bootAfterAck.json.activeSpaceSnapshot!.counts.unackedDriftAlerts, 0);

    // Trigger a fresh drift alert on shared-spec.md while botPend is still ShredPending (embedding wsPendShared & botPend in alert_json)
    assert.equal(
      (
        await apiJson(daemon.url, `/api/spaces/${spMain.id}/files/write`, {
          method: "POST",
          token: HUMAN_TOK,
          body: {
            path: path.join(mountGood, "shared-spec.md"),
            content: "# Shared v3\n",
            sourceWorkstreamId: wsPendShared.json.workstream.id,
          },
        })
      ).status,
      200,
    );

    // === Verify CR-B1-R2 & CR-B4-R2: release hold_cr_bot & hold_cr_sp -> final Shredded -> 0 resurrection ===
    const relBot = await apiJson<{ autoShredCompleted: boolean }>(daemon.url, "/api/holds/hold_cr_bot/release", {
      method: "POST",
      token: HUMAN_TOK,
      body: {},
    });
    assert.equal(relBot.status, 200, relBot.raw);
    assert.equal(relBot.json.autoShredCompleted, true);

    const relSp = await apiJson<{ autoShredCompleted: boolean }>(daemon.url, "/api/holds/hold_cr_sp/release", {
      method: "POST",
      token: HUMAN_TOK,
      body: {},
    });
    assert.equal(relSp.status, 200, relSp.raw);
    assert.equal(relSp.json.autoShredCompleted, true);

    const bootAfterFinalShred = await apiJson<WorkspaceBootstrapResponse>(
      daemon.url,
      `/api/workspace/bootstrap?activeSpaceId=${spMain.id}`,
      { token: HUMAN_TOK },
    );
    assert.equal(bootAfterFinalShred.status, 200, bootAfterFinalShred.raw);
    assert.equal(bootAfterFinalShred.json.notifications.unackedDriftAlerts.length, 1);
    const postShredAlert = bootAfterFinalShred.json.notifications.unackedDriftAlerts[0];
    assert.equal(postShredAlert.sourceWorkstreamId, null, "Shredded bot sourceWorkstreamId must NOT resurrect");
    assert.deepStrictEqual(postShredAlert.affectedWorkstreamIds, [wsHuman.json.workstream.id]);
    assert.deepStrictEqual(postShredAlert.affectedBotIds, [botLive.id]);
    assert.equal(bootAfterFinalShred.raw.includes(wsPendShared.json.workstream.id), false, "Shredded workstreamId resurrected in bootstrap");
    assert.equal(bootAfterFinalShred.raw.includes(wsPendOnly.json.workstream.id), false);
    assert.equal(bootAfterFinalShred.raw.includes(botPend.id), false, "Shredded botId resurrected in bootstrap");
    assert.equal(
      bootAfterFinalShred.json.approvals.items.some((e) => e.effectId === extEffectId),
      false,
      "Non-fs Shredded Space external effect must NOT resurrect as spaceId: null in bootstrap.approvals",
    );

    const snapAfterFinalShred = await apiJson<SpaceSnapshotResponse>(
      daemon.url,
      `/api/spaces/${spMain.id}/snapshot`,
      { token: HUMAN_TOK },
    );
    assert.equal(snapAfterFinalShred.status, 200);
    assert.equal(snapAfterFinalShred.json.driftAlerts.length, 1);
    assert.equal(snapAfterFinalShred.raw.includes(wsPendShared.json.workstream.id), false, "Shredded workstreamId resurrected in snapshot");
    assert.equal(snapAfterFinalShred.raw.includes(botPend.id), false, "Shredded botId resurrected in snapshot");

    const effAfterFinalShred = await apiJson<{ effects: Array<{ effectId: string; spaceId: string | null }> }>(
      daemon.url,
      "/api/effects?limit=100",
      { token: HUMAN_TOK },
    );
    assert.equal(effAfterFinalShred.status, 200);
    assert.equal(
      effAfterFinalShred.json.effects.some((e) => e.effectId === extEffectId),
      false,
      "Non-fs Shredded Space external effect must NOT resurrect as spaceId: null in GET /api/effects",
    );
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountGood, { recursive: true, force: true });
  }
});
