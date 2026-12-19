import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  AGENT_METHODS,
  CLIENT_METHODS,
  PROTOCOL_VERSION,
  agent as createAcpAgent,
} from "@agentclientprotocol/sdk";
import type { Api, Context, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxThinking,
} from "@earendil-works/pi-ai";
import type { ThreadEvent } from "@openai/codex-sdk";
import { runCli } from "../apps/cli/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { computeRoundIdempotencyKey } from "../apps/daemon/src/collaboration-runner.ts";
import type { BotCapPreset, ExecutorEvent } from "../packages/contracts/src/index.ts";
import {
  ACP_EXECUTOR_PORT_ID,
  AcpExecutorAdapter,
  ClaudeCliExecutorAdapter,
  CodexExecutorAdapter,
  CompartmentEnvelopeStore,
  ModelExecutorAdapter,
  PiCodingExecutorAdapter,
  type ExecutorPort,
  type ExecutorStepRequest,
} from "../packages/ports/src/index.ts";
import { OutputRedactor, PreSendSecretScanner } from "../packages/secrets/src/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function apiJson(
  baseUrl: string,
  token: string | null,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = { raw: text };
    }
  }
  return { status: res.status, json };
}

function createScriptedModels(
  handler: (model: Model<Api>, context: Context, options: SimpleStreamOptions | undefined) => string | Promise<string>,
) {
  const captured: Array<{ provider: string; modelId: string; context: Context }> = [];
  const makeProv = (providerId: string, modelIds: string[]) =>
    fauxProvider({
      provider: providerId,
      tokensPerSecond: 1_000_000,
      models: modelIds.map((id) => ({
        id,
        name: id,
        contextWindow: 128_000,
        maxTokens: 4096,
        reasoning: true,
        cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 },
      })),
    });
  const fauxAlpha = makeProv("prov-alpha", ["model-a1", "model-a2"]);
  const fauxBeta = makeProv("prov-beta", ["model-b1"]);
  const models = createModels();
  models.setProvider(fauxAlpha.provider);
  models.setProvider(fauxBeta.provider);

  const responder = async (context: Context, options: SimpleStreamOptions | undefined, model: Model<Api>) => {
    captured.push({ provider: model.provider, modelId: model.id, context: structuredClone(context) });
    const text = await handler(model, context, options);
    return fauxAssistantMessage([fauxThinking("Evaluating external evidence"), fauxText(text)]);
  };

  for (const faux of [fauxAlpha, fauxBeta]) {
    faux.setResponses(
      Array.from(
        { length: 32 },
        () => (ctx: Context, opts: SimpleStreamOptions | undefined, _state: unknown, model: unknown) =>
          responder(ctx, opts, model as Model<Api>),
      ) as never,
    );
  }
  return { models, captured };
}

async function setupSpaceAndBots(
  daemon: Awaited<ReturnType<typeof createDaemon>>,
  opts: {
    spaceName: string;
    mountedFolders?: string[];
    botA?: { name: string; provider?: string; model?: string; harness?: string; capPreset?: Partial<BotCapPreset> };
    botB?: { name: string; provider?: string; model?: string; harness?: string; capPreset?: Partial<BotCapPreset> };
  },
) {
  const spRes = await apiJson(daemon.url, daemon.authToken, "POST", "/api/spaces", {
    name: opts.spaceName,
    mountedFolders: opts.mountedFolders ?? [],
  });
  assert.equal(spRes.status, 201);
  const space = spRes.json.space as { id: string; compartmentId: string; name: string };

  const mkBot = async (spec: { name: string; provider?: string; model?: string; harness?: string; capPreset?: Partial<BotCapPreset> }, defProv: string, defMod: string) => {
    const bRes = await apiJson(daemon.url, daemon.authToken, "POST", "/api/bots", {
      name: spec.name,
      personaPrompt: `Role prompt for ${spec.name}`,
      defaultProvider: spec.provider ?? defProv,
      defaultModel: spec.model ?? defMod,
      defaultHarness: spec.harness ?? "model",
      ...(spec.capPreset ? { capPreset: { allowedRights: ["ReadPlain", "Propose"], allowFileWrite: false, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: 0.5, ...spec.capPreset } } : {}),
    });
    assert.equal(bRes.status, 201);
    const bot = bRes.json.bot as { id: string; compartmentId: string; handle: string; name: string };
    const mRes = await apiJson(daemon.url, daemon.authToken, "POST", `/api/spaces/${space.id}/bots`, {
      botId: bot.id,
      roleLabel: spec.name,
    });
    assert.equal(mRes.status, 201);
    return bot;
  };

  const botA = await mkBot(opts.botA ?? { name: "FactChecker" }, "prov-alpha", "model-a1");
  const botB = await mkBot(opts.botB ?? { name: "StructureEditor" }, "prov-beta", "model-b1");
  return { space, botA, botB };
}

test("C1-1: Anti-spinning mutual-praise & duplicate-digest rejection stalls cleanly before budget exhaustion", async () => {
  const dir = makeTempDir("silan-c1-antispinn-");
  let callNum = 0;
  let noteIdRef = "";
  const { models } = createScriptedModels(() => {
    callNum += 1;
    if (callNum === 1) {
      return JSON.stringify({ summary: "Great job! Everything looks wonderful.", claims: ["Looks good"], evidence: [] });
    }
    if (callNum === 2) {
      return JSON.stringify({
        summary: "Verified updated Dynamic Note draft",
        claims: ["Paragraph 1 updated"],
        evidence: [{ kind: "note_diff", noteId: noteIdRef, sourceRef: `note:${noteIdRef}`, preContent: "Initial draft", summary: "Note revision 1->2" }],
      });
    }
    return JSON.stringify({
      summary: `Paraphrased compliment #${callNum} echoing the exact same note diff`,
      claims: ["Still agrees completely"],
      evidence: [{ kind: "note_diff", noteId: noteIdRef, sourceRef: `note:${noteIdRef}`, preContent: "Initial draft", summary: `Rewritten summary ${callNum}` }],
    });
  });

  const daemon = await createDaemon({ dataDir: dir, port: 0, models });
  try {
    const { space, botA, botB } = await setupSpaceAndBots(daemon, { spaceName: "WriterZeroFolder" });
    const note = daemon.noteStore.createNote({
      spaceId: space.id,
      compartmentId: space.compartmentId,
      title: "Essay Draft",
      author: "user",
      actorId: "human:author",
      markdown: "Initial draft",
    });
    noteIdRef = note.id;
    daemon.noteStore.importMarkdownIntoNote(note.id, {
      spaceId: space.id,
      baseRevision: note.revision,
      author: "user",
      actorId: "human:author",
      markdown: "Revised draft with verified primary source citation",
    });

    const createRes = await apiJson(daemon.url, daemon.authToken, "POST", `/api/spaces/${space.id}/collaborations`, {
      goal: "Verify manuscript claims without spinning",
      recipeTag: "manuscript-fact-check",
      participants: [{ botId: botA.id }, { botId: botB.id }],
      maxRounds: 6,
      maxCostUsd: 1.0,
    });
    assert.equal(createRes.status, 201);
    const runId = (createRes.json.run as { id: string }).id;

    // Round 1: no external evidence -> missing_external_evidence
    const s1 = await apiJson(daemon.url, daemon.authToken, "POST", `/api/collaborations/${runId}/step`, { botId: botA.id });
    assert.equal(s1.status, 200);
    assert.equal((s1.json.round as { evidenceAccepted: boolean }).evidenceAccepted, false);
    assert.equal((s1.json.round as { rejectionReason: string }).rejectionReason, "missing_external_evidence");
    assert.equal((s1.json.run as { status: string }).status, "running");

    // Round 2: real note_diff -> accepted, resets consecutiveRejections
    const s2 = await apiJson(daemon.url, daemon.authToken, "POST", `/api/collaborations/${runId}/step`, {});
    assert.equal(s2.status, 200);
    assert.equal((s2.json.round as { evidenceAccepted: boolean }).evidenceAccepted, true);
    assert.equal((s2.json.run as { consecutiveRejections: number }).consecutiveRejections, 0);

    // Round 3: duplicate note_diff digest (even with paraphrased summary) -> duplicate_evidence_hash
    const s3 = await apiJson(daemon.url, daemon.authToken, "POST", `/api/collaborations/${runId}/step`, {});
    assert.equal(s3.status, 200);
    assert.equal((s3.json.round as { evidenceAccepted: boolean }).evidenceAccepted, false);
    assert.equal((s3.json.round as { rejectionReason: string }).rejectionReason, "duplicate_evidence_hash");

    // Round 4: 2nd consecutive rejection -> stalled_no_new_evidence (未完成) BEFORE maxRounds=6 or budget exhaustion
    const s4 = await apiJson(daemon.url, daemon.authToken, "POST", `/api/collaborations/${runId}/step`, {});
    assert.equal(s4.status, 200);
    assert.equal((s4.json.round as { evidenceAccepted: boolean }).evidenceAccepted, false);
    assert.equal((s4.json.run as { status: string }).status, "stalled_no_new_evidence");
    assert.equal((s4.json.run as { displayStatus: string }).displayStatus, "未完成");
    assert.ok((s4.json.run as { spentUsd: number }).spentUsd < 1.0);
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("C1-2: Crash recovery (running -> reconcile -> paused_recoverable -> /resume), idempotency_key block, Mandate flip & budget exhaustion while down", async () => {
  const dir = makeTempDir("silan-c1-crash-");
  let noteIdRef = "";
  let stepCounter = 0;
  const makeModels = () =>
    createScriptedModels(() => {
      stepCounter += 1;
      return JSON.stringify({
        summary: `Verified crash-recovery step ${stepCounter}`,
        claims: [`Claim ${stepCounter}`],
        consensusSummary: `Consensus reached at step ${stepCounter}`,
        evidence: [
          {
            kind: "note_diff",
            noteId: noteIdRef,
            sourceRef: `note:${noteIdRef}`,
            preContent: `pre-${stepCounter}`,
            summary: `Diff step ${stepCounter}`,
          },
        ],
      });
    }).models;

  const d1 = await createDaemon({ dataDir: dir, port: 0, models: makeModels() });
  let runOkId = "";
  let runMandateId = "";
  let runBudgetId = "";
  let mandateId = "";
  let spaceId = "";
  let botAId = "";
  let epochStart = 0;

  try {
    const { space, botA, botB } = await setupSpaceAndBots(d1, { spaceName: "CrashRecoverySpace" });
    spaceId = space.id;
    botAId = botA.id;

    const note = d1.noteStore.createNote({
      spaceId: space.id,
      compartmentId: space.compartmentId,
      title: "Recovery Plan",
      author: "user",
      actorId: "human:owner",
      markdown: "Initial recovery notes",
    });
    noteIdRef = note.id;

    const mRes = await apiJson(d1.url, d1.authToken, "POST", "/api/mandates", {
      spaceId: space.id,
      title: "Budget Discipline",
      statement: "Stay within quarterly cap",
      constraints: ["No unverified spend"],
    });
    assert.equal(mRes.status, 201);
    mandateId = (mRes.json.mandate as { id: string }).id;

    const createRun = async (goal: string) => {
      const r = await apiJson(d1.url, d1.authToken, "POST", `/api/spaces/${space.id}/collaborations`, {
        goal,
        participants: [{ botId: botA.id }, { botId: botB.id }],
        maxRounds: 3,
        maxCostUsd: 1.0,
      });
      assert.equal(r.status, 201);
      return (r.json.run as { id: string }).id;
    };

    runOkId = await createRun("Crash recover and complete");
    runMandateId = await createRun("Revoked by mandate flip while down");
    runBudgetId = await createRun("Blocked by budget exhaustion while down");

    // Complete round 1 on runOkId so it is persisted, then simulate unclean crash in 'running'
    const r1 = await apiJson(d1.url, d1.authToken, "POST", `/api/collaborations/${runOkId}/step`, {});
    assert.equal(r1.status, 200);
    epochStart = d1.kernel.getAuthorityEpoch();

    // Verify duplicate idempotency_key is strictly rejected
    const dupKey = computeRoundIdempotencyKey(runOkId, 1, botAId, epochStart);
    const dupRes = d1.store.collaborations.commitRoundCas({
      runId: runOkId,
      expectedCurrentRound: 1,
      roundIndex: 2,
      idempotencyKey: dupKey,
      botId: botAId,
      botCompartmentId: botA.compartmentId,
      speaker: { kind: "bot", botId: botAId, harness: "model" },
      harness: "model",
      provider: "prov-alpha",
      modelId: "model-a1",
      position: "verify",
      summary: "Replay attempt",
      claims: [],
      evidenceBundle: [],
      newDigests: [],
      evidenceDigestSha256: null,
      evidenceAccepted: false,
      rejectionReason: "missing_external_evidence",
      costUsd: 0,
      authorityEpoch: epochStart,
      nextConsecutiveRejections: 1,
      nextStatus: "running",
    });
    assert.equal(dupRes.ok, false);
    assert.equal(dupRes.code, "DuplicateIdempotencyKey");

    // Force runMandateId and runBudgetId into 'running' to simulate unclean daemon crash
    d1.store.getDatabase().prepare(`UPDATE collaboration_runs SET status = 'running' WHERE id IN (?, ?)`).run(runMandateId, runBudgetId);
  } finally {
    await d1.close();
  }

  // Restart daemon on SAME dataDir -> startup reconcile must transition all 'running' -> 'paused_recoverable'
  const d2 = await createDaemon({ dataDir: dir, port: 0, models: makeModels() });
  try {
    const reconciled = d2.startupReport.reconciledCollaborations ?? [];
    assert.ok(reconciled.includes(runOkId));
    assert.ok(reconciled.includes(runMandateId));
    assert.ok(reconciled.includes(runBudgetId));

    const getOk = await apiJson(d2.url, d2.authToken, "GET", `/api/collaborations/${runOkId}`);
    assert.equal(getOk.status, 200);
    assert.equal((getOk.json.run as { status: string }).status, "paused_recoverable");
    assert.equal((getOk.json.run as { displayStatus: string }).displayStatus, "等待确认");
    assert.equal((getOk.json.rounds as unknown[]).length, 1);

    // 1. Clean /resume on runOkId completes remaining rounds cleanly
    const resOk = await apiJson(d2.url, d2.authToken, "POST", `/api/collaborations/${runOkId}/resume`, {});
    assert.equal(resOk.status, 200);
    assert.equal((resOk.json.run as { status: string }).status, "running");

    const s2 = await apiJson(d2.url, d2.authToken, "POST", `/api/collaborations/${runOkId}/step`, { synthesize: true });
    assert.equal(s2.status, 200);
    assert.equal((s2.json.run as { status: string }).status, "converged");
    assert.equal((s2.json.run as { displayStatus: string }).displayStatus, "已完成");

    // 2. Exhaust daily spend budget while down -> /resume on runBudgetId fails closed 402 + budget_exhausted
    const setBudget = await apiJson(d2.url, d2.authToken, "PUT", "/api/spend/budget", { dailyLimitUsd: 0.00001, perTaskLimitUsd: 0.00001 });
    assert.equal(setBudget.status, 200);

    const resBudget = await apiJson(d2.url, d2.authToken, "POST", `/api/collaborations/${runBudgetId}/resume`, {});
    assert.equal(resBudget.status, 402);
    assert.equal(resBudget.json.status, "budget_exhausted");

    // 3. Flip Mandate -> /resume on runMandateId fails closed 409 StaleRunBasis + revoked_by_epoch
    const flipRes = await apiJson(d2.url, d2.authToken, "POST", `/api/mandates/${mandateId}/flip`, {
      reason: "Quarterly cap changed",
    });
    assert.equal(flipRes.status, 200);

    const resMandate = await apiJson(d2.url, d2.authToken, "POST", `/api/collaborations/${runMandateId}/resume`, {});
    assert.equal(resMandate.status, 409);
    assert.equal(resMandate.json.error, "StaleRunBasis");
    const afterMandate = await apiJson(d2.url, d2.authToken, "GET", `/api/collaborations/${runMandateId}`);
    assert.equal((afterMandate.json.run as { status: string }).status, "revoked_by_epoch");
  } finally {
    await d2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("C1-3: >=3 real heterogeneous runs (Writer Dynamic Note, Cafe Owner mounted folder + counterexample, Developer SSE + concurrent CAS)", async () => {
  const dir = makeTempDir("silan-c1-3personas-");
  const cafeFolder = makeTempDir("silan-c1-cafe-");
  const devFolder = makeTempDir("silan-c1-dev-");
  fs.writeFileSync(path.join(cafeFolder, "supplier-prices.csv"), "item,price\noat_milk,4.80\nmatcha,12.50\n");
  fs.writeFileSync(path.join(devFolder, "app.ts"), "export const version = 2;\nexport function greet(n: string) { return `hi ${n}`; }\n");

  const RAW_VERBOSE_PROSE_MARKER = "RAW_VERBOSE_PROSE_MUST_NOT_BE_CONCATENATED_IN_ROUND_2";
  let writerNoteId = "";
  let cafeMandateId = "";
  let stepScript: Array<() => Promise<string> | string> = [];

  const { models, captured } = createScriptedModels(async () => {
    const next = stepScript.shift();
    if (!next) return JSON.stringify({ summary: "Default synthesize", claims: ["Done"], consensusSummary: "Converged", evidence: [] });
    return await next();
  });

  const daemon = await createDaemon({ dataDir: dir, port: 0, models });
  try {
    // --- Run 1: Independent Writer (zero-folder Dynamic Note Space, note_diff + anti-context-poisoning proof) ---
    const w = await setupSpaceAndBots(daemon, { spaceName: "IndependentWriterSpace", mountedFolders: [] });
    const wNote = daemon.noteStore.createNote({
      spaceId: w.space.id,
      compartmentId: w.space.compartmentId,
      title: "Chapter 1",
      author: "user",
      actorId: "human:writer",
      markdown: "# Chapter 1\nOriginal unverified claim.",
    });
    writerNoteId = wNote.id;
    daemon.noteStore.importMarkdownIntoNote(wNote.id, {
      spaceId: w.space.id,
      baseRevision: wNote.revision,
      author: "user",
      actorId: "human:writer",
      markdown: "# Chapter 1\nVerified historical date 1924 from archive ledger.",
    });

    stepScript = [
      () =>
        JSON.stringify({
          summary: `Round 1 analysis with long prose ${RAW_VERBOSE_PROSE_MARKER}`,
          claims: ["Date 1924 verified in Dynamic Note"],
          evidence: [{ kind: "note_diff", noteId: writerNoteId, sourceRef: `note:${writerNoteId}`, preContent: "Original unverified claim.", summary: "Archive ledger note diff" }],
        }),
      () =>
        JSON.stringify({
          summary: "Structure verified and synthesized",
          claims: ["Chapter 1 citations aligned"],
          consensusSummary: "Chapter 1 verified with 1924 archive citation",
          evidence: [],
        }),
    ];

    const r1Create = await apiJson(daemon.url, daemon.authToken, "POST", `/api/spaces/${w.space.id}/collaborations`, {
      goal: "Fact-check Chapter 1 using Dynamic Note",
      recipeTag: "manuscript-fact-check",
      participants: [{ botId: w.botA.id }, { botId: w.botB.id }],
      maxRounds: 2,
      maxCostUsd: 0.5,
    });
    assert.equal(r1Create.status, 201);
    const wRunId = (r1Create.json.run as { id: string }).id;

    const wStep1 = await apiJson(daemon.url, daemon.authToken, "POST", `/api/collaborations/${wRunId}/step`, {});
    assert.equal(wStep1.status, 200);
    assert.equal((wStep1.json.round as { evidenceAccepted: boolean }).evidenceAccepted, true);
    const wStep2 = await apiJson(daemon.url, daemon.authToken, "POST", `/api/collaborations/${wRunId}/step`, { synthesize: true });
    assert.equal(wStep2.status, 200);
    assert.equal((wStep2.json.run as { status: string }).status, "converged");

    // Verify anti-context-poisoning: Round 2 prompt received bounded evidenceReferenceManifest and ZERO raw Round 1 prose!
    const round2CtxText = JSON.stringify(captured[1].context);
    assert.ok(round2CtxText.includes("evidenceReferenceManifest"));
    assert.equal(round2CtxText.includes(RAW_VERBOSE_PROSE_MARKER), false, "Raw Round 1 prose must NOT be concatenated into Round 2");

    // --- Run 2: Cafe Owner (mounted folder file_diff + falsifiable_counterexample against real Mandate) ---
    const c = await setupSpaceAndBots(daemon, {
      spaceName: "LocalCafeSpace",
      mountedFolders: [cafeFolder],
      botA: { name: "CostAnalyst", provider: "prov-alpha", model: "model-a1" },
      botB: { name: "CampaignPlanner", provider: "prov-beta", model: "model-b1" },
    });
    const mRes = await apiJson(daemon.url, daemon.authToken, "POST", "/api/mandates", {
      spaceId: c.space.id,
      title: "Minimum Margin",
      statement: "All autumn drinks must maintain 65% gross margin",
      constraints: ["65% gross margin floor"],
    });
    assert.equal(mRes.status, 201);
    cafeMandateId = (mRes.json.mandate as { id: string }).id;

    stepScript = [
      () =>
        JSON.stringify({
          summary: "Supplier price increase detected",
          claims: ["Oat milk rose from 4.20 to 4.80"],
          evidence: [{ kind: "file_diff", sourceRef: "supplier-prices.csv", preContent: "item,price\noat_milk,4.20\nmatcha,12.50\n", summary: "Oat milk cost increase" }],
        }),
      () =>
        JSON.stringify({
          summary: "Counterexample against 30% discount promo",
          claims: ["Discount violates 65% gross margin mandate"],
          evidence: [{ kind: "falsifiable_counterexample", sourceRef: `mandate:${cafeMandateId}`, entityKind: "mandate", entityId: cafeMandateId, quote: "65% gross margin" }],
        }),
      () =>
        JSON.stringify({
          summary: "Adjusted promo to 15% bundle to preserve margin",
          claims: ["15% bundle preserves 65% gross margin"],
          consensusSummary: "Use 15% pastry bundle instead of 30% drink discount",
          evidence: [],
        }),
    ];

    const cCreate = await apiJson(daemon.url, daemon.authToken, "POST", `/api/spaces/${c.space.id}/collaborations`, {
      goal: "Audit autumn promo margin",
      recipeTag: "seasonal-promo-audit",
      participants: [{ botId: c.botA.id }, { botId: c.botB.id }],
      maxRounds: 3,
      maxCostUsd: 0.5,
    });
    assert.equal(cCreate.status, 201);
    const cRunId = (cCreate.json.run as { id: string }).id;
    assert.equal((await apiJson(daemon.url, daemon.authToken, "POST", `/api/collaborations/${cRunId}/step`, {})).status, 200);
    assert.equal((await apiJson(daemon.url, daemon.authToken, "POST", `/api/collaborations/${cRunId}/step`, {})).status, 200);
    const cFinal = await apiJson(daemon.url, daemon.authToken, "POST", `/api/collaborations/${cRunId}/step`, { synthesize: true });
    assert.equal(cFinal.status, 200);
    assert.equal((cFinal.json.run as { status: string }).status, "converged");
    assert.equal((cFinal.json.summary as { acceptedEvidenceCount: number }).acceptedEvidenceCount, 2);

    // --- Run 3: Developer Space (file_diff + file_excerpt + SSE /run streaming + concurrent /step CAS 409) ---
    const dev = await setupSpaceAndBots(daemon, {
      spaceName: "DevFeatureSpace",
      mountedFolders: [devFolder],
      botA: { name: "Architect", provider: "prov-alpha", model: "model-a2" },
      botB: { name: "Verifier", provider: "prov-beta", model: "model-b1" },
    });

    let releaseSlowStep!: () => void;
    const slowGate = new Promise<void>((r) => {
      releaseSlowStep = r;
    });
    stepScript = [
      async () => {
        await slowGate;
        return JSON.stringify({
          summary: "Verified app.ts version bump diff",
          claims: ["Version bumped to 2"],
          evidence: [{ kind: "file_diff", sourceRef: "app.ts", preContent: "export const version = 1;\n", summary: "app.ts version 1->2" }],
        });
      },
      () =>
        JSON.stringify({
          summary: "Verified greet helper excerpt",
          claims: ["greet returns template string"],
          evidence: [{ kind: "file_excerpt", sourceRef: "app.ts", lineStart: 1, lineEnd: 2, summary: "app.ts lines 1-2" }],
        }),
      () =>
        JSON.stringify({
          summary: "Developer verification converged",
          claims: ["Ready to merge"],
          consensusSummary: "app.ts verified across diff and excerpt",
          evidence: [],
        }),
    ];

    const dCreate = await apiJson(daemon.url, daemon.authToken, "POST", `/api/spaces/${dev.space.id}/collaborations`, {
      goal: "Verify app.ts change",
      recipeTag: "feature-verification",
      participants: [{ botId: dev.botA.id }, { botId: dev.botB.id }],
      maxRounds: 3,
      maxCostUsd: 0.5,
    });
    assert.equal(dCreate.status, 201);
    const dRunId = (dCreate.json.run as { id: string }).id;

    // Concurrent /step CAS: launch step 1 (blocked on slowGate), then launch competing step -> 409 CollaborationStepInFlight
    const pFirst = apiJson(daemon.url, daemon.authToken, "POST", `/api/collaborations/${dRunId}/step`, {});
    await new Promise((r) => setTimeout(r, 40));
    const pSecond = await apiJson(daemon.url, daemon.authToken, "POST", `/api/collaborations/${dRunId}/step`, {});
    assert.equal(pSecond.status, 409);
    assert.equal(pSecond.json.error, "CollaborationStepInFlight");
    releaseSlowStep();
    const resFirst = await pFirst;
    assert.equal(resFirst.status, 200);

    // Stream remaining rounds via SSE POST /api/collaborations/:runId/run
    const sseRes = await fetch(`${daemon.url}/api/collaborations/${dRunId}/run`, {
      method: "POST",
      headers: { authorization: `Bearer ${daemon.authToken}` },
    });
    assert.equal(sseRes.status, 200);
    assert.ok((sseRes.headers.get("content-type") ?? "").includes("text/event-stream"));
    const sseBody = await sseRes.text();
    assert.ok(sseBody.includes("event: executor"));
    assert.ok(sseBody.includes("event: round"));
    assert.ok(sseBody.includes("event: done"));
    assert.ok(sseBody.includes('"status":"converged"'));
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(cafeFolder, { recursive: true, force: true });
    fs.rmSync(devFolder, { recursive: true, force: true });
  }
});

test("C1-4 & C1-5 & C1-6: Heterogeneity gate, mid-run Mandate flip instant AbortSignal, and attenuated capCeiling enforcement", async () => {
  const dir = makeTempDir("silan-c1-gates-");
  let observedMaxCostUsd = -1;
  let abortedObserved = false;
  let onStepStarted!: () => void;
  const stepStarted = new Promise<void>((r) => {
    onStepStarted = r;
  });

  const slowExecutor: ExecutorPort = {
    capabilities: {
      harness: "model",
      supportsStreaming: true,
      supportsResume: false,
      supportsToolCalls: false,
      supportsStructuredOutput: true,
      requiresExternalBinary: false,
    },
    isAvailable: async () => ({ available: true }),
    executeStep: async (req: ExecutorStepRequest) => {
      observedMaxCostUsd = req.maxCostUsd;
      if (req.prompt.includes("WAIT_FOR_FLIP")) {
        onStepStarted();
        await new Promise<void>((resolve) => {
          if (req.signal.aborted) {
            abortedObserved = true;
            resolve();
            return;
          }
          req.signal.addEventListener("abort", () => {
            abortedObserved = true;
            resolve();
          });
          setTimeout(resolve, 4000);
        });
        throw new Error("AbortedByFlip");
      }
      return {
        text: JSON.stringify({
          summary: "Attempted unpermitted browser capture",
          claims: ["Browser screenshot"],
          evidence: [
            {
              kind: "browser_capture",
              sourceRef: "https://example.com/pricing",
              screenshotSha256: "a".repeat(64),
              verifiedContentHash: "b".repeat(64),
            },
          ],
        }),
        structuredPayload: {
          summary: "Attempted unpermitted browser capture",
          claims: ["Browser screenshot"],
          evidence: [
            {
              kind: "browser_capture",
              sourceRef: "https://example.com/pricing",
              screenshotSha256: "a".repeat(64),
              verifiedContentHash: "b".repeat(64),
            },
          ],
        },
        toolTranscripts: [],
        usage: { inputTokens: 10, outputTokens: 10, costUsd: 0.01 },
        harness: "model",
        provider: req.provider,
        modelId: req.modelId,
      };
    },
  };

  const daemon = await createDaemon({ dataDir: dir, port: 0, extraExecutors: [slowExecutor] });
  try {
    // 1. Heterogeneity gate: identical (harness, provider, modelId) -> 409 HeterogeneousModelRequired
    const { space, botA, botB } = await setupSpaceAndBots(daemon, {
      spaceName: "PolicyGateSpace",
      botA: {
        name: "SameModelA",
        provider: "prov-alpha",
        model: "model-a1",
        capPreset: { allowBrowser: false, allowExternalEgress: false, allowFileWrite: false, maxSpendUsdPerTurn: 0.05 },
      },
      botB: {
        name: "SameModelB",
        provider: "prov-alpha",
        model: "model-a1",
        capPreset: { allowBrowser: false, allowExternalEgress: false, allowFileWrite: false, maxSpendUsdPerTurn: 0.05 },
      },
    });

    const denyHomo = await apiJson(daemon.url, daemon.authToken, "POST", `/api/spaces/${space.id}/collaborations`, {
      goal: "Test heterogeneity check",
      participants: [{ botId: botA.id }, { botId: botB.id }],
    });
    assert.equal(denyHomo.status, 409);
    assert.equal(denyHomo.json.error, "HeterogeneousModelRequired");

    // Explicit allowHomogeneousOverride: true succeeds and persists
    const allowHomo = await apiJson(daemon.url, daemon.authToken, "POST", `/api/spaces/${space.id}/collaborations`, {
      goal: "Test explicit homogeneous override & capCeiling",
      participants: [{ botId: botA.id }, { botId: botB.id }],
      allowHomogeneousOverride: true,
      maxCostUsd: 5.0,
    });
    assert.equal(allowHomo.status, 201);
    assert.equal((allowHomo.json.run as { allowHomogeneousOverride: boolean }).allowHomogeneousOverride, true);
    const runId = (allowHomo.json.run as { id: string }).id;

    // 2. capCeiling enforcement: maxCostUsd clamped to 0.05, browser_capture rejected because allowBrowser=false
    const capStep = await apiJson(daemon.url, daemon.authToken, "POST", `/api/collaborations/${runId}/step`, {});
    assert.equal(capStep.status, 200);
    assert.equal(observedMaxCostUsd, 0.05);
    assert.equal((capStep.json.round as { evidenceAccepted: boolean }).evidenceAccepted, false);
    assert.equal((capStep.json.round as { rejectionReason: string }).rejectionReason, "unverifiable_ref");

    // 3. Mid-run Mandate flip -> instant AbortSignal abort -> revoked_by_epoch
    const mRes = await apiJson(daemon.url, daemon.authToken, "POST", "/api/mandates", {
      spaceId: space.id,
      title: "Live Rule",
      statement: "Keep policy stable",
      constraints: ["Stable"],
    });
    const mandateId = (mRes.json.mandate as { id: string }).id;

    const flipRunRes = await apiJson(daemon.url, daemon.authToken, "POST", `/api/spaces/${space.id}/collaborations`, {
      goal: "Test mid-run flip",
      participants: [{ botId: botA.id }, { botId: botB.id }],
      allowHomogeneousOverride: true,
    });
    const flipRunId = (flipRunRes.json.run as { id: string }).id;

    const stepPromise = apiJson(daemon.url, daemon.authToken, "POST", `/api/collaborations/${flipRunId}/step`, {
      promptOverride: "WAIT_FOR_FLIP",
    });
    await stepStarted;
    const flip = await apiJson(daemon.url, daemon.authToken, "POST", `/api/mandates/${mandateId}/flip`, {
      reason: "Urgent direction change",
    });
    assert.equal(flip.status, 200);

    const stepOut = await stepPromise;
    assert.equal(abortedObserved, true, "In-flight AbortSignal must fire immediately on Mandate flip");
    assert.equal(stepOut.status, 409);
    assert.equal(stepOut.json.error, "StaleRunBasis");
    const afterFlip = await apiJson(daemon.url, daemon.authToken, "GET", `/api/collaborations/${flipRunId}`);
    assert.equal((afterFlip.json.run as { status: string }).status, "revoked_by_epoch");
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("C1-7: All 5 production ExecutorPort adapters (Model, Codex, Pi, ACP 2PC/capCeiling/cancel, Claude CLI zero-SDK shim)", async () => {
  const dir = makeTempDir("silan-c1-adapters-");
  const mountDir = makeTempDir("silan-c1-mount-");
  const daemon = await createDaemon({ dataDir: dir, port: 0 });
  const redactor = new OutputRedactor();
  const LEAK_CANARY = "sk-ant-api03-SUPERSECRETKEY1234567890ABCDEF";
  redactor.register("demo_secret", LEAK_CANARY);
  const scanner = new PreSendSecretScanner();
  scanner.setKnownSecrets([{ name: "demo_secret", value: LEAK_CANARY }]);

  const baseCap: BotCapPreset = {
    allowedRights: ["ReadPlain", "Propose"],
    allowFileWrite: false,
    allowBrowser: false,
    allowExternalEgress: false,
    maxSpendUsdPerTurn: 0.25,
  };

  try {
    const spRes = await apiJson(daemon.url, daemon.authToken, "POST", "/api/spaces", {
      name: "AdapterSpace",
      mountedFolders: [mountDir],
    });
    const space = spRes.json.space as { id: string; compartmentId: string };
    const botRes = await apiJson(daemon.url, daemon.authToken, "POST", "/api/bots", {
      name: "AdapterBot",
      personaPrompt: "Adapter test",
    });
    const bot = botRes.json.bot as { id: string; compartmentId: string };
    const envelopeStore = new CompartmentEnvelopeStore({ dataDir: dir, kernel: daemon.kernel });

    // --- 7a. ModelExecutorAdapter: PreSendSecretScanner block + OutputRedactor ---
    const { models } = createScriptedModels(() => `Model reply echoing ${LEAK_CANARY}`);
    const modelAdapter = new ModelExecutorAdapter({
      modelPort: (await import("../packages/ports/src/model/index.ts")).createModelPort({ models, redactor }),
      redactor,
      scanner,
    });
    await assert.rejects(
      () =>
        modelAdapter.executeStep({
          runId: "r_sec",
          spaceId: space.id,
          compartmentId: space.compartmentId,
          botId: bot.id,
          provider: "prov-alpha",
          modelId: "model-a1",
          staticSystemPrefix: "sys",
          dynamicContext: "",
          prompt: `Please send ${LEAK_CANARY}`,
          allowedTools: [],
          capCeiling: baseCap,
          maxCostUsd: 0.2,
          signal: new AbortController().signal,
        }),
      /PreSendSecretBlocked/,
    );
    const modelEvents: ExecutorEvent[] = [];
    const mOut = await modelAdapter.executeStep({
      runId: "r_ok",
      spaceId: space.id,
      compartmentId: space.compartmentId,
      botId: bot.id,
      provider: "prov-alpha",
      modelId: "model-a1",
      staticSystemPrefix: "sys",
      dynamicContext: "",
      prompt: "Clean prompt",
      allowedTools: [],
      capCeiling: baseCap,
      maxCostUsd: 0.2,
      onEvent: (ev) => modelEvents.push(ev),
      signal: new AbortController().signal,
    });
    assert.equal(mOut.text.includes(LEAK_CANARY), false);
    assert.ok(modelEvents.some((e) => e.type === "delta"));
    assert.ok(modelEvents.some((e) => e.type === "usage"));

    // --- 7b. CodexExecutorAdapter: whitelisted env (no ambient secret), isolated HOME/CODEX_HOME wiped in finally, Bot-KEK session ---
    process.env.SILAN_AMBIENT_LEAK_TEST = "MUST_NOT_INHERIT_AMBIENT";
    let capturedCodexEnv: Record<string, string> | undefined;
    let capturedWorkDir: string | undefined;
    let codexHomeDuringStep = "";
    const codexAdapter = new CodexExecutorAdapter({
      envelopeStore,
      redactor,
      scanner,
      codexFactory: (opts) => {
        capturedCodexEnv = opts.env;
        codexHomeDuringStep = opts.env?.CODEX_HOME ?? "";
        return {
          startThread: (tOpts) => {
            capturedWorkDir = tOpts?.workingDirectory;
            return {
              id: "thr_codex_1",
              runStreamed: async () => {
                // Simulate Codex writing a session file into CODEX_HOME/sessions
                const sDir = path.join(codexHomeDuringStep, "sessions");
                fs.mkdirSync(sDir, { recursive: true });
                fs.writeFileSync(path.join(sDir, "thr_codex_1.jsonl"), '{"msg":"session-state"}\n');
                async function* gen(): AsyncGenerator<ThreadEvent> {
                  yield { type: "thread.started", thread_id: "thr_codex_1" };
                  yield { type: "item.completed", item: { id: "i1", type: "agent_message", text: `Codex output ${LEAK_CANARY}` } };
                  yield {
                    type: "turn.completed",
                    usage: { input_tokens: 50, cached_input_tokens: 10, cache_write_input_tokens: 0, output_tokens: 25, reasoning_output_tokens: 0 },
                  };
                }
                return { events: gen() };
              },
            };
          },
          resumeThread: () => {
            throw new Error("unexpected resume");
          },
        };
      },
    });
    try {
      const cOut = await codexAdapter.executeStep({
        runId: "r_codex",
        spaceId: space.id,
        compartmentId: space.compartmentId,
        botId: bot.id,
        botCompartmentId: bot.compartmentId,
        provider: "openai",
        modelId: "gpt-5.4",
        staticSystemPrefix: "sys",
        dynamicContext: "",
        prompt: "Review diff",
        allowedTools: [],
        capCeiling: baseCap,
        mountedFolders: [], // zero-folder Space -> isolated 0700 temp cwd (never daemon process.cwd())
        maxCostUsd: 0.2,
        signal: new AbortController().signal,
      });
      assert.equal(capturedCodexEnv?.SILAN_AMBIENT_LEAK_TEST, undefined, "Codex env must NOT inherit ambient process.env");
      assert.notEqual(capturedWorkDir, process.cwd(), "Codex must NOT inherit daemon process.cwd()");
      assert.equal(fs.existsSync(codexHomeDuringStep), false, "Isolated CODEX_HOME temp dir must be wiped in finally");
      assert.equal(cOut.text.includes(LEAK_CANARY), false);
      assert.equal(cOut.sessionId, "thr_codex_1");
      // Verify encrypted Bot-KEK session artifact exists under dataDir/artifacts/<botCompartmentId>/sessions/
      const botSessDir = path.join(dir, "artifacts", bot.compartmentId, "sessions");
      assert.equal(fs.existsSync(botSessDir), true);
      const sessFiles = fs.readdirSync(botSessDir);
      assert.equal(sessFiles.length, 1);
      assert.equal(fs.readFileSync(path.join(botSessDir, sessFiles[0]), "utf8").includes("session-state"), false, "Session artifact must be AES-GCM encrypted");
    } finally {
      delete process.env.SILAN_AMBIENT_LEAK_TEST;
    }

    // --- 7c. PiCodingExecutorAdapter: explicit tools: [], SessionManager.inMemory(), capCeiling-filtered customTools ---
    let observedPiOpts: Record<string, unknown> | undefined;
    const piAdapter = new PiCodingExecutorAdapter({
      envelopeStore,
      redactor,
      scanner,
      customTools: [
        { name: "read_note", label: "Read Note", description: "read", parameters: {} as never, execute: async () => ({ content: [], details: {} }) },
        { name: "write_file", label: "Write File", description: "write", parameters: {} as never, execute: async () => ({ content: [], details: {} }) },
      ],
      createSessionFn: async (opts) => {
        observedPiOpts = opts as unknown as Record<string, unknown>;
        const listeners: Array<(ev: unknown) => void> = [];
        return {
          session: {
            sessionId: "pi_sess_1",
            messages: [],
            subscribe: (fn: (ev: unknown) => void) => {
              listeners.push(fn);
              return () => {};
            },
            prompt: async () => {
              for (const l of listeners) {
                l({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: `Pi output ${LEAK_CANARY}` } });
              }
            },
            abort: async () => {},
            dispose: () => {},
          } as never,
        };
      },
    });
    const piOut = await piAdapter.executeStep({
      runId: "r_pi",
      spaceId: space.id,
      compartmentId: space.compartmentId,
      botId: bot.id,
      botCompartmentId: bot.compartmentId,
      provider: "prov-alpha",
      modelId: "model-a1",
      staticSystemPrefix: "sys",
      dynamicContext: "",
      prompt: "Inspect note",
      allowedTools: ["read_note", "write_file"],
      capCeiling: { ...baseCap, allowFileWrite: false },
      maxCostUsd: 0.2,
      signal: new AbortController().signal,
    });
    assert.deepEqual(observedPiOpts?.tools, [], "PiCodingExecutorAdapter MUST explicitly pass tools: []");
    assert.equal(observedPiOpts?.noTools, "builtin");
    const mountedCustomNames = ((observedPiOpts?.customTools as Array<{ name: string }>) ?? []).map((t) => t.name);
    assert.deepEqual(mountedCustomNames, ["read_note"], "write_file must be filtered out when allowFileWrite=false");
    assert.equal(piOut.text.includes(LEAK_CANARY), false);

    // --- 7d. AcpExecutorAdapter: capCeiling-first rejection (0 Ring-0 effects) + within-ceiling PR-B1 staging + cancelEffect on abort ---
    const stagedEvents: Array<{ effectId: string; spaceId: string }> = [];
    const buildAcpTestAgent = (toolCall: { toolCallId: string; kind: "edit"; name: string; title: string; locations?: Array<{ path: string }> }) =>
      createAcpAgent({ name: "test-acp-agent" })
        .onRequest(AGENT_METHODS.initialize, () => ({ protocolVersion: PROTOCOL_VERSION }))
        .onRequest(AGENT_METHODS.session_new, () => ({ sessionId: "acp_s1" }))
        .onRequest(AGENT_METHODS.session_prompt, async ({ client }) => {
          const perm = (await client.request(CLIENT_METHODS.session_request_permission, {
            sessionId: "acp_s1",
            toolCall,
            options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
          })) as { outcome: { outcome: string } };
          await client.notify(CLIENT_METHODS.session_update, {
            sessionId: "acp_s1",
            update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `outcome=${perm.outcome.outcome}` } },
          });
          return { stopReason: "end_turn" };
        });

    // 7d-1: Over-ceiling (allowFileWrite=false) -> rejected immediately WITHOUT staging Ring-0 effect
    const acpDenied = new AcpExecutorAdapter({
      kernel: daemon.kernel,
      envelopeStore,
      redactor,
      scanner,
      onEffectPrepared: (e) => stagedEvents.push({ effectId: e.effectId, spaceId: e.spaceId }),
      targetFactory: () =>
        buildAcpTestAgent({
          toolCallId: "tc_over_cap",
          kind: "edit",
          name: "edit_file",
          title: "Secret edit /etc/passwd",
          locations: [{ path: path.join(mountDir, "ok.txt") }],
        }),
    });
    const overCapOut = await acpDenied.executeStep({
      runId: "r_acp_deny",
      spaceId: space.id,
      compartmentId: space.compartmentId,
      botId: bot.id,
      provider: "acp",
      modelId: "acp-agent",
      staticSystemPrefix: "sys",
      dynamicContext: "",
      prompt: "Try edit",
      allowedTools: [],
      capCeiling: { ...baseCap, allowFileWrite: false },
      mountedFolders: [mountDir],
      maxCostUsd: 0.2,
      signal: new AbortController().signal,
    });
    assert.equal(overCapOut.text, "outcome=cancelled");
    assert.equal(stagedEvents.length, 0, "Over-ceiling permission MUST NOT stage a Ring-0 2PC effect");

    // 7d-2: Within-ceiling (allowFileWrite=true) -> PR-B1 opaque Ring-0 staging + Space-KEK envelope + kernel.cancelEffect on abort
    const acpCtrl = new AbortController();
    const acpPermEvents: ExecutorEvent[] = [];
    const acpAllowed = new AcpExecutorAdapter({
      kernel: daemon.kernel,
      envelopeStore,
      redactor,
      scanner,
      permissionTimeoutMs: 5000,
      pollIntervalMs: 15,
      onEffectPrepared: (e) => {
        stagedEvents.push({ effectId: e.effectId, spaceId: e.spaceId });
        // Abort right after staging to prove kernel.cancelEffect is called cleanly!
        setTimeout(() => acpCtrl.abort(new Error("HumanAborted")), 40);
      },
      targetFactory: () =>
        buildAcpTestAgent({
          toolCallId: "tc_within_cap",
          kind: "edit",
          name: "edit_file",
          title: "CONFIDENTIAL_ACP_TITLE_NEVER_IN_KERNEL_SQLITE",
          locations: [{ path: path.join(mountDir, "allowed.txt") }],
        }),
    });
    await assert.rejects(
      () =>
        acpAllowed.executeStep({
          runId: "r_acp_stage",
          spaceId: space.id,
          compartmentId: space.compartmentId,
          botId: bot.id,
          provider: "acp",
          modelId: "acp-agent",
          staticSystemPrefix: "sys",
          dynamicContext: "",
          prompt: "Stage edit",
          allowedTools: [],
          capCeiling: { ...baseCap, allowFileWrite: true },
          mountedFolders: [mountDir],
          maxCostUsd: 0.2,
          onEvent: (ev) => acpPermEvents.push(ev),
          signal: acpCtrl.signal,
        }),
      /ExecutorAborted|cancelled|RequestError|Aborted/i,
    );
    assert.equal(stagedEvents.length, 1);
    const stagedEffId = stagedEvents[0].effectId;
    assert.ok(acpPermEvents.some((e) => e.type === "permission_staged" && e.effectId === stagedEffId));
    // Verify zero-plaintext in kernel.sqlite AND cancelled state after abort
    const effRow = daemon.kernel.getEffect(stagedEffId);
    assert.ok(effRow);
    assert.equal(effRow.port_id, ACP_EXECUTOR_PORT_ID);
    assert.equal(effRow.sink_id, "acp_permission");
    assert.equal(effRow.state, "Reconciled", "Abort must call kernel.cancelEffect releasing mutex");
    assert.equal(
      fs.readFileSync(daemon.kernel.dbPath).includes(Buffer.from("CONFIDENTIAL_ACP_TITLE_NEVER_IN_KERNEL_SQLITE")),
      false,
      "Zero plaintext title/path may enter kernel.sqlite",
    );
    // Verify Space-KEK encrypted envelope exists and decrypts cleanly
    const decEnv = envelopeStore.loadEffectEnvelope(space.id, space.compartmentId, stagedEffId);
    assert.equal(decEnv.effectId, stagedEffId);
    assert.ok(decEnv.summary.includes("CONFIDENTIAL_ACP_TITLE_NEVER_IN_KERNEL_SQLITE"));

    // --- 7e. ClaudeCliExecutorAdapter: local executable shim verifying mandatory isolation flags, 0700 cwd, NDJSON stream-json & OutputRedactor ---
    const shimPath = path.join(dir, "fake-claude.mjs");
    fs.writeFileSync(
      shimPath,
      `#!/usr/bin/env node
import fs from "node:fs";
const args = process.argv.slice(2);
const report = { args, cwd: process.cwd(), hasAmbientLeak: Boolean(process.env.SILAN_AMBIENT_LEAK_TEST), hasKey: Boolean(process.env.ANTHROPIC_API_KEY) };
let stdin = "";
process.stdin.on("data", (d) => (stdin += d.toString("utf8")));
process.stdin.on("end", () => {
  console.log(JSON.stringify({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "checking flags" } }));
  console.log(JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Leaked=" + ${JSON.stringify(LEAK_CANARY)} + " " } }));
  console.log(JSON.stringify({ type: "result", result: JSON.stringify(report) + " " + ${JSON.stringify(LEAK_CANARY)}, total_cost_usd: 0.0123, usage: { input_tokens: 42, output_tokens: 18 } }));
});
`,
      { mode: 0o700 },
    );

    process.env.SILAN_AMBIENT_LEAK_TEST = "MUST_NOT_REACH_CLAUDE";
    try {
      const claudeAdapter = new ClaudeCliExecutorAdapter({ binaryPath: shimPath, redactor, scanner });
      const clEvents: ExecutorEvent[] = [];
      const clOut = await claudeAdapter.executeStep({
        runId: "r_claude",
        spaceId: space.id,
        compartmentId: space.compartmentId,
        botId: bot.id,
        provider: "anthropic",
        modelId: "claude-sonnet-4-5",
        staticSystemPrefix: "sys",
        dynamicContext: "",
        prompt: "Audit document",
        allowedTools: [],
        capCeiling: baseCap,
        mountedFolders: [], // isolated 0700 temp dir
        maxCostUsd: 0.2,
        apiKey: "ram-only-ephemeral-key",
        onEvent: (ev) => clEvents.push(ev),
        signal: new AbortController().signal,
      });
      assert.equal(clOut.text.includes(LEAK_CANARY), false, "Claude CLI output must be redacted by OutputRedactor");
      assert.equal(clOut.usage.inputTokens, 42);
      assert.equal(clOut.usage.outputTokens, 18);
      assert.equal(clOut.usage.costUsd, 0.0123);
      assert.ok(clEvents.some((e) => e.type === "thinking"));
      assert.ok(clEvents.some((e) => e.type === "delta" && !e.text.includes(LEAK_CANARY)));

      const reportJson = JSON.parse(clOut.text.replace(/\[REDACTED:[^\]]+\]/g, "").trim()) as {
        args: string[];
        cwd: string;
        hasAmbientLeak: boolean;
        hasKey: boolean;
      };
      assert.equal(reportJson.hasAmbientLeak, false);
      assert.equal(reportJson.hasKey, true);
      assert.notEqual(reportJson.cwd, process.cwd());
      // Verify EVERY mandatory isolation flag
      const argsStr = reportJson.args.join(" ");
      assert.ok(argsStr.includes("--output-format stream-json"));
      assert.ok(argsStr.includes("--verbose"));
      assert.ok(argsStr.includes("--input-format stream-json"));
      assert.ok(argsStr.includes("--permission-mode dontAsk"));
      const toolsIdx = reportJson.args.indexOf("--tools");
      assert.ok(toolsIdx >= 0 && reportJson.args[toolsIdx + 1] === "", "Must pass --tools ''");
      assert.ok(reportJson.args.includes("--no-session-persistence"));
      assert.ok(reportJson.args.includes("--strict-mcp-config"));
      const srcIdx = reportJson.args.indexOf("--setting-sources");
      assert.ok(srcIdx >= 0 && reportJson.args[srcIdx + 1] === "", "Must pass --setting-sources ''");
      assert.ok(reportJson.args.includes("--max-budget-usd"));
    } finally {
      delete process.env.SILAN_AMBIENT_LEAK_TEST;
    }
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("C1-8: CLI `silan collab` (parseArgs) + `silan brief` calm summary & zero banned legacy terms", async () => {
  const dir = makeTempDir("silan-c1-cli-");
  const { models } = createScriptedModels(() => JSON.stringify({ summary: "ok", claims: [], evidence: [] }));
  const daemon = await createDaemon({ dataDir: dir, port: 0, models });
  try {
    const { space, botA, botB } = await setupSpaceAndBots(daemon, { spaceName: "CliCollabSpace" });
    const startRes = await runCli(
      [
        "collab", "start", space.id,
        "--goal", "Review editorial outline",
        "--agents", `${botA.handle},${botB.handle}`,
        "--recipe", "editorial-review",
        "--max-rounds", "4",
        "--max-cost", "0.50",
      ],
      { daemon },
    );
    assert.equal(startRes.exitCode, 0, startRes.stderr);
    assert.ok(startRes.stdout.includes("思考中"));
    assert.ok(startRes.stdout.includes("协作者"));
    const runId = ((startRes.data as { run: { id: string } }).run).id;

    const listRes = await runCli(["collab", "list", space.id], { daemon });
    assert.equal(listRes.exitCode, 0);
    assert.ok(listRes.stdout.includes(runId));

    const statusRes = await runCli(["collab", "status", runId], { daemon });
    assert.equal(statusRes.exitCode, 0);
    assert.ok(statusRes.stdout.includes("待确认"));

    // Brief surfaces calm collaboration summary line
    const briefRes = await runCli(["brief", space.id], { daemon });
    assert.equal(briefRes.exitCode, 0, briefRes.stderr);
    assert.ok(briefRes.stdout.includes(runId));
    assert.ok(briefRes.stdout.includes("协作者协作"));

    // Cancel via CLI
    const cancelRes = await runCli(["collab", "cancel", runId], { daemon });
    assert.equal(cancelRes.exitCode, 0);
    assert.ok(cancelRes.stdout.includes("未完成"));

    // Verify zero banned legacy brand terms across all CLI outputs
    const combined = [startRes.stdout, listRes.stdout, statusRes.stdout, briefRes.stdout, cancelRes.stdout].join("\n");
    for (const banned of ["活笔记", "活对象", "活剧本", "活文件夹", "待拍板", "拍板", "实名溯源", "隐私掌控", "分身委派", "剧本", "擦除", "旁注提醒", "多 AI 中继", "做完了", "没做成"]) {
      assert.equal(combined.includes(banned), false, `Banned legacy brand term leaked in CLI output: ${banned}`);
    }
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("C1-9: Legal Hold ShredPending hiding/410 + Physical Forget on BOTH tombstoned Agent and Space (0 plaintext bytes)", async () => {
  const dir = makeTempDir("silan-c1-forget-");
  const BOT_CANARY = "UNIQUE_AGENT_CANARY_PROSE_987654321";
  const SPACE_CANARY = "UNIQUE_SPACE_GOAL_CANARY_123456789";
  let noteIdRef = "";

  const { models } = createScriptedModels(() =>
    JSON.stringify({
      summary: `Agent finding ${BOT_CANARY}`,
      claims: [`Claim ${BOT_CANARY}`],
      consensusSummary: `Consensus derived from ${BOT_CANARY}`,
      disagreements: [{ topic: `Disagreement ${BOT_CANARY}`, positions: ["A", "B"], evidenceRefs: [] }],
      evidence: [{ kind: "note_diff", noteId: noteIdRef, sourceRef: `note:${noteIdRef}`, preContent: "before", summary: `Diff ${BOT_CANARY}` }],
    }),
  );

  const daemon = await createDaemon({ dataDir: dir, port: 0, models });
  try {
    const { space, botA, botB } = await setupSpaceAndBots(daemon, { spaceName: "ForgetTestSpace" });
    const note = daemon.noteStore.createNote({
      spaceId: space.id,
      compartmentId: space.compartmentId,
      title: "Secret Draft",
      author: "user",
      actorId: "human:owner",
      markdown: "updated secret content",
    });
    noteIdRef = note.id;

    // Create collaboration run and commit 1 round by botA
    const cRes = await apiJson(daemon.url, daemon.authToken, "POST", `/api/spaces/${space.id}/collaborations`, {
      goal: `Analyze ${SPACE_CANARY}`,
      participants: [{ botId: botA.id }, { botId: botB.id }],
      maxRounds: 4,
      maxCostUsd: 0.5,
    });
    assert.equal(cRes.status, 201);
    const runId = (cRes.json.run as { id: string }).id;
    const s1 = await apiJson(daemon.url, daemon.authToken, "POST", `/api/collaborations/${runId}/step`, { botId: botA.id });
    assert.equal(s1.status, 200);
    // Put into paused_recoverable so we can verify /resume fails closed 410!
    daemon.store.getDatabase().prepare(`UPDATE collaboration_runs SET status = 'paused_recoverable' WHERE id = ?`).run(runId);

    // Save Bot-KEK & Space-KEK encrypted artifacts to verify physical deletion on Forget
    daemon.envelopeStore.saveCompartmentArtifact(botA.compartmentId, "sessions", "sess_canary", { secret: BOT_CANARY });
    daemon.envelopeStore.saveEffectEnvelope({
      version: 1,
      effectId: "eff_space_canary",
      spaceId: space.id,
      compartmentId: space.compartmentId,
      portId: ACP_EXECUTOR_PORT_ID,
      sinkId: "acp_permission",
      effectClass: "irreversible",
      summary: `Envelope ${SPACE_CANARY}`,
      witnessSha256: "c".repeat(64),
      payload: { canary: SPACE_CANARY },
      createdAtMs: Date.now(),
    });
    assert.equal(fs.existsSync(path.join(dir, "artifacts", botA.compartmentId)), true);
    assert.equal(fs.existsSync(path.join(dir, "artifacts", space.compartmentId)), true);

    // Append a Ring-0 record in botA's compartment and place a Legal Hold
    const recRes = await apiJson(daemon.url, daemon.authToken, "POST", `/api/compartments/${botA.compartmentId}/records`, {
      plaintext: `held record ${BOT_CANARY}`,
    });
    assert.equal(recRes.status, 201);
    const recordId = (recRes.json.record as { id: string }).id;
    const holdRes = await apiJson(daemon.url, daemon.authToken, "POST", "/api/holds", {
      recordId,
      holder: "legal:audit",
    });
    assert.equal(holdRes.status, 201);
    const holdId = holdRes.json.holdId as string;

    // Trigger Agent Forget -> enters ShredPending because of Legal Hold
    const shredPendingRes = await apiJson(daemon.url, daemon.authToken, "POST", `/api/compartments/${botA.compartmentId}/shred`, {});
    assert.equal(shredPendingRes.status, 200);
    assert.equal(shredPendingRes.json.status, "ShredPending");

    // While ShredPending: hidden from list & brief, and 410 CompartmentShredded on direct endpoints!
    const listWhilePending = await apiJson(daemon.url, daemon.authToken, "GET", `/api/spaces/${space.id}/collaborations`);
    assert.equal(listWhilePending.status, 200);
    assert.equal((listWhilePending.json.collaborations as unknown[]).length, 0);

    const briefWhilePending = await runCli(["brief", space.id], { daemon });
    assert.equal(briefWhilePending.stdout.includes(runId), false);

    assert.equal((await apiJson(daemon.url, daemon.authToken, "GET", `/api/collaborations/${runId}`)).status, 410);
    assert.equal((await apiJson(daemon.url, daemon.authToken, "POST", `/api/collaborations/${runId}/step`, {})).status, 410);
    assert.equal((await apiJson(daemon.url, daemon.authToken, "POST", `/api/collaborations/${runId}/resume`, {})).status, 410);
    assert.equal((await apiJson(daemon.url, daemon.authToken, "POST", `/api/collaborations/${runId}/cancel`, {})).status, 410);

    // Release Legal Hold -> automatically completes Agent A physical Forget (Shredded)!
    const releaseRes = await apiJson(daemon.url, daemon.authToken, "POST", `/api/holds/${holdId}/release`, {});
    assert.equal(releaseRes.status, 200);
    assert.equal(releaseRes.json.autoShredCompleted, true);

    // Verify Agent A artifacts physically deleted, /resume deterministically 410, and 0 plaintext bytes of BOT_CANARY in daemon.sqlite!
    assert.equal(fs.existsSync(path.join(dir, "artifacts", botA.compartmentId)), false, "Bot artifacts dir must be physically deleted");
    assert.equal((await apiJson(daemon.url, daemon.authToken, "POST", `/api/collaborations/${runId}/resume`, {})).status, 410);

    const daemonDbPath = path.join(dir, "daemon.sqlite");
    const dbBytesAfterBotShred = fs.readFileSync(daemonDbPath);
    assert.equal(dbBytesAfterBotShred.includes(Buffer.from(BOT_CANARY, "utf8")), false, "0 plaintext bytes of forgotten Agent prose may remain in daemon.sqlite");
    // Verify botId was pruned from run_basis_json and consensus_summary was scrubbed to NULL
    const roDb = new DatabaseSync(daemonDbPath, { readOnly: true });
    try {
      const runRow = roDb.prepare(`SELECT consensus_summary, disagreements_json, run_basis_json FROM collaboration_runs WHERE id = ?`).get(runId) as
        | { consensus_summary: string | null; disagreements_json: string; run_basis_json: string }
        | undefined;
      assert.ok(runRow);
      assert.equal(runRow.consensus_summary, null);
      assert.equal(runRow.disagreements_json, "[]");
      assert.equal(runRow.run_basis_json.includes(botA.id), false, "Forgotten botId must be pruned from run_basis_json");
      const evRows = roDb.prepare(`SELECT cursor FROM daemon_events WHERE entity_id = ?`).all(runId);
      assert.equal(evRows.length, 0, "Run-level daemon_events for touchedRunIds must be scrubbed on Bot Forget");
    } finally {
      roDb.close();
    }

    // Now execute Space Forget -> 0 plaintext bytes of SPACE_CANARY and space artifacts dir gone!
    const spaceShredRes = await apiJson(daemon.url, daemon.authToken, "POST", `/api/compartments/${space.compartmentId}/shred`, {});
    assert.equal(spaceShredRes.status, 200);
    assert.equal(spaceShredRes.json.status, "Shredded");
    assert.equal(fs.existsSync(path.join(dir, "artifacts", space.compartmentId)), false, "Space artifacts dir must be physically deleted");
    const dbBytesAfterSpaceShred = fs.readFileSync(daemonDbPath);
    assert.equal(dbBytesAfterSpaceShred.includes(Buffer.from(SPACE_CANARY, "utf8")), false, "0 plaintext bytes of forgotten Space goal/summary may remain in daemon.sqlite");
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
