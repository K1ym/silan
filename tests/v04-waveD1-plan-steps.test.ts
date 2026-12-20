import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { runCli } from "../apps/cli/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { PlanStore } from "../packages/cognition/src/index.ts";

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

test("WAVE-D1-PLAN-1: 5-step diamond DAG selective invalidation, zero re-run (executionCount=1), Prepared/Authorized cancel, cycle rejection & CLI", async () => {
  const dataDir = makeTempDir("silan-d1-plan-");
  const folder = makeTempDir("silan-d1-plan-ws-");
  const token = "silan-d1-plan-token-0123456789";
  const daemon = await createDaemon({ dataDir, port: 0, authToken: token });
  try {
    const spRes = await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, token, "POST", "/api/spaces", {
      name: "Book Chapter Research",
      mountedFolders: [folder],
    });
    assert.equal(spRes.status, 201);
    const space = spRes.data.space;

    // Create Deliberation linked to Assumption A1 (must NEVER be silently mutated by falsify!)
    const dlbRes = await apiJson<{ deliberation: { id: string; status: string } }>(daemon.url, token, "POST", "/api/deliberations", {
      spaceId: space.id,
      question: "Does primary archive confirm 1924 date?",
      chosenOption: "Use 1924 date",
      rationale: "Initial catalog entry lists 1924",
      flipConditions: [{ id: "fc_1924", condition: "Original ledger shows different year" }],
    });
    assert.equal(dlbRes.status, 201);
    const dlbId = dlbRes.data.deliberation.id;

    // Cycle rejection on create (400 PlanCycleDetected)
    const cycCreate = await apiJson<{ error: string }>(daemon.url, token, "POST", `/api/spaces/${space.id}/plans`, {
      goal: "Invalid cyclic plan",
      steps: [
        { id: "c1", title: "C1", actionKind: "inspect", effectClass: "pure_read", assumptionIds: [] },
        { id: "c2", title: "C2", actionKind: "compute", effectClass: "pure_read", assumptionIds: [] },
      ],
      edges: [
        { fromStepId: "c1", toStepId: "c2", edgeKind: "causal" },
        { fromStepId: "c2", toStepId: "c1", edgeKind: "causal" },
      ],
    });
    assert.equal(cycCreate.status, 400);
    assert.match(cycCreate.data.error, /PlanCycleDetected/);

    // Stage two real Ring-0 effects: one Prepared (for S4) and one Authorized with request_out=0 (for S2)
    const effPrepRes = await apiJson<{ effectId: string; state: string }>(daemon.url, token, "POST", `/api/spaces/${space.id}/files/write`, {
      path: "chapter-s4.md",
      content: "Draft depending on A1",
      requireApproval: true,
    });
    assert.equal(effPrepRes.data.state, "Prepared");
    const s4EffectId = effPrepRes.data.effectId;

    const effAuthPrep = await apiJson<{ effectId: string; state: string }>(daemon.url, token, "POST", `/api/spaces/${space.id}/files/write`, {
      path: "chapter-s2.md",
      content: "Authorized draft depending on A1",
      requireApproval: true,
    });
    assert.equal(effAuthPrep.data.state, "Prepared");
    const s2AuthEffectId = effAuthPrep.data.effectId;
    const authRes = await apiJson(daemon.url, token, "POST", `/api/effects/${s2AuthEffectId}/authorize`);
    assert.equal(authRes.status, 200);
    assert.equal(daemon.kernel.getEffect(s2AuthEffectId)?.state, "Authorized");

    // Create 5-step diamond DAG: S1 -> S2 -> S4, S1 -> S3 -> S5 (A1 bound to S2 & S4 only)
    const createRes = await apiJson<{ run: { id: string }; steps: Array<{ id: string; status: string }> }>(
      daemon.url, token, "POST", `/api/spaces/${space.id}/plans`,
      {
        goal: "Draft Chapter 4 from archival sources",
        assumptions: [{ id: "A1", statement: "Archive dates letter to 1924", provenance: "declared", linkedDeliberationId: dlbId }],
        steps: [
          { id: "S1", title: "Catalog primary sources", actionKind: "inspect", effectClass: "pure_read", assumptionIds: [] },
          { id: "S2", title: "Build 1924 timeline", actionKind: "compute", effectClass: "reversible", assumptionIds: ["A1"], kernelEffectId: s2AuthEffectId },
          { id: "S3", title: "Extract biographical notes", actionKind: "inspect", effectClass: "pure_read", assumptionIds: [] },
          { id: "S4", title: "Write timeline section", actionKind: "draft", effectClass: "reversible", assumptionIds: ["A1"], kernelEffectId: s4EffectId },
          { id: "S5", title: "Write biography section", actionKind: "draft", effectClass: "reversible", assumptionIds: [] },
        ],
        edges: [
          { fromStepId: "S1", toStepId: "S2", edgeKind: "causal" },
          { fromStepId: "S2", toStepId: "S4", edgeKind: "data" },
          { fromStepId: "S1", toStepId: "S3", edgeKind: "causal" },
          { fromStepId: "S3", toStepId: "S5", edgeKind: "data" },
        ],
      },
    );
    assert.equal(createRes.status, 201);
    const runId = createRes.data.run.id;

    // Execute & verify S1, S2, S3 (executionCount === 1 each)
    for (const sid of ["S1", "S2", "S3"]) {
      const d = await apiJson(daemon.url, token, "POST", `/api/plans/${runId}/steps/${sid}/dispatch`, {});
      assert.equal(d.status, 200);
      const v = await apiJson(daemon.url, token, "POST", `/api/plans/${runId}/steps/${sid}/verify`, { outputRef: { step: sid } });
      assert.equal(v.status, 200);
    }

    // Falsify A1 -> ONLY S2 & S4 invalidated; S1 & S3 stay verified (executionCount === 1); S5 stays ready; both Prepared & Authorized effects cancelled!
    const falsifyRes = await apiJson<{
      closure: { mode: string; affectedStepIds: string[] };
      cancelledEffectIds: string[];
    }>(daemon.url, token, "POST", `/api/plans/${runId}/assumptions/A1/falsify`, {
      reason: "Primary ledger proved date is 1926",
    });
    assert.equal(falsifyRes.status, 200);
    assert.equal(falsifyRes.data.closure.mode, "selective_repair");
    assert.deepEqual([...falsifyRes.data.closure.affectedStepIds].sort(), ["S2", "S4"]);
    assert.deepEqual([...falsifyRes.data.cancelledEffectIds].sort(), [s2AuthEffectId, s4EffectId].sort());
    assert.equal(daemon.kernel.getEffect(s4EffectId)?.state, "Reconciled");
    assert.equal(daemon.kernel.getEffect(s2AuthEffectId)?.state, "Reconciled");

    // Deliberation must NOT be silently mutated, and flip candidate event must be emitted
    const dlbAfter = await apiJson<{ deliberation: { status: string } }>(daemon.url, token, "GET", `/api/deliberations/${dlbId}`);
    assert.equal(dlbAfter.data.deliberation.status, "active");
    const evs = daemon.store.getEventsAfter(0, 500).events;
    assert.ok(evs.some((e) => e.type === "plan.deliberation_flip_candidate" && e.entityId === dlbId));

    // Replan introducing cycle MUST fail closed with 400 PlanCycleDetected
    const cycReplan = await apiJson<{ error: string }>(daemon.url, token, "POST", `/api/plans/${runId}/replan`, {
      replacementSteps: [
        { id: "S2_bad", replacesStepId: "S2", title: "Bad", actionKind: "compute", effectClass: "pure_read", assumptionIds: [] },
        { id: "S4_bad", replacesStepId: "S4", title: "Bad2", actionKind: "draft", effectClass: "reversible", assumptionIds: [] },
      ],
      edges: [
        { fromStepId: "S2_bad", toStepId: "S4_bad", edgeKind: "causal" },
        { fromStepId: "S4_bad", toStepId: "S2_bad", edgeKind: "causal" },
      ],
    });
    assert.equal(cycReplan.status, 400);
    assert.match(cycReplan.data.error, /PlanCycleDetected/);

    // Valid selective replan -> revision=2 on S2_v2/S4_v2; S1 & S3 untouched with executionCount === 1; S5 still ready!
    const replanRes = await apiJson<{
      run: { replanCount: number; status: string };
      steps: Array<{ id: string; status: string; executionCount: number; revision: number }>;
    }>(daemon.url, token, "POST", `/api/plans/${runId}/replan`, {
      replacementSteps: [
        { id: "S2_v2", replacesStepId: "S2", title: "Build 1926 timeline", actionKind: "compute", effectClass: "pure_read", assumptionIds: [] },
        { id: "S4_v2", replacesStepId: "S4", title: "Write 1926 section", actionKind: "draft", effectClass: "reversible", assumptionIds: [] },
      ],
      edges: [
        { fromStepId: "S1", toStepId: "S2_v2", edgeKind: "causal" },
        { fromStepId: "S2_v2", toStepId: "S4_v2", edgeKind: "data" },
      ],
    });
    assert.equal(replanRes.status, 200);
    assert.equal(replanRes.data.run.replanCount, 1);
    const byId = new Map(replanRes.data.steps.map((s) => [s.id, s]));
    assert.equal(byId.get("S1")?.executionCount, 1);
    assert.equal(byId.get("S1")?.status, "verified");
    assert.equal(byId.get("S3")?.executionCount, 1);
    assert.equal(byId.get("S3")?.status, "verified");
    assert.equal(byId.get("S5")?.status, "ready");
    assert.equal(byId.get("S2")?.status, "superseded");
    assert.equal(byId.get("S4")?.status, "superseded");
    assert.equal(byId.get("S2_v2")?.revision, 2);
    assert.equal(byId.get("S2_v2")?.status, "ready");
    assert.equal(byId.get("S4_v2")?.revision, 2);

    // CLI `silan plan list|show` check
    const cliList = await runCli(["plan", "list", space.id, "--json"], { baseUrl: daemon.url, authToken: token });
    assert.equal(cliList.exitCode, 0);
    const cliShow = await runCli(["plan", "show", runId, "--json"], { baseUrl: daemon.url, authToken: token });
    assert.equal(cliShow.exitCode, 0);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("WAVE-D1-PLAN-2: Mandate flip pauses plan (paused_epoch_flip), 409 StaleRunBasis, Ring-1 handleTighten reground, Bot/Space Forget 0-byte & 410 ShredPending", async () => {
  const dataDir = makeTempDir("silan-d1-plan-flip-");
  const folder = makeTempDir("silan-d1-plan-flip-ws-");
  const token = "silan-d1-plan-flip-token-012345";
  const daemon = await createDaemon({ dataDir, port: 0, authToken: token });
  try {
    const spRes = await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, token, "POST", "/api/spaces", {
      name: "Epoch Flip Space",
      mountedFolders: [folder],
    });
    const space = spRes.data.space;

    const mndRes = await apiJson<{ mandate: { id: string } }>(daemon.url, token, "POST", "/api/mandates", {
      spaceId: space.id,
      title: "Budget Policy",
      statement: "Keep costs below $100",
    });
    const mandateId = mndRes.data.mandate.id;

    const botRes = await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, token, "POST", "/api/bots", {
      name: "Plan Worker",
      handle: "plan-worker",
      personaPrompt: "Executes assigned plan steps carefully.",
    });
    const bot = botRes.data.bot;

    const stagedEff = await apiJson<{ effectId: string }>(daemon.url, token, "POST", `/api/spaces/${space.id}/files/write`, {
      path: "epoch-test.md",
      content: "Pending effect",
      requireApproval: true,
    });
    const effId = stagedEff.data.effectId;

    const planRes = await apiJson<{ run: { id: string } }>(daemon.url, token, "POST", `/api/spaces/${space.id}/plans`, {
      goal: "Execute mandate-bound steps UNIQUE_PLAN_SECRET_MARKER_77",
      mandateIds: [mandateId],
      steps: [
        { id: "E1", title: "Step 1 UNIQUE_STEP_MARKER_77", actionKind: "inspect", effectClass: "pure_read", botId: bot.id, assumptionIds: [], kernelEffectId: effId },
      ],
    });
    assert.equal(planRes.status, 201);
    const runId = planRes.data.run.id;

    // Flip Mandate -> pauses run, cancels Prepared effect, rejects dispatch with 409 StaleRunBasis
    const flipRes = await apiJson<{ authorityEpoch: number }>(daemon.url, token, "POST", `/api/mandates/${mandateId}/flip`, {
      reason: "Budget policy revised",
    });
    assert.equal(flipRes.status, 200);
    assert.equal(daemon.kernel.getEffect(effId)?.state, "Reconciled");

    const showPaused = await apiJson<{ run: { status: string } }>(daemon.url, token, "GET", `/api/plans/${runId}`);
    assert.equal(showPaused.data.run.status, "paused_epoch_flip");

    const staleDispatch = await apiJson<{ error: string }>(daemon.url, token, "POST", `/api/plans/${runId}/steps/E1/dispatch`, {});
    assert.equal(staleDispatch.status, 409);
    assert.equal(staleDispatch.data.error, "StaleRunBasis");

    // Human re-ground via Ring-1 handleTighten restores running at new authorityEpoch
    const regroundRes = await apiJson<{ run: { status: string; authorityEpoch: number }; tightenedCapId: string }>(
      daemon.url, token, "POST", `/api/plans/${runId}/reground`, { reason: "Aligned with revised mandate" },
    );
    assert.equal(regroundRes.status, 200);
    assert.equal(regroundRes.data.run.status, "running");
    assert.equal(regroundRes.data.run.authorityEpoch, flipRes.data.authorityEpoch);
    assert.ok(regroundRes.data.tightenedCapId.startsWith("cap_plan_reground_"));

    const resumedDispatch = await apiJson<{ step: { status: string; executionCount: number } }>(
      daemon.url, token, "POST", `/api/plans/${runId}/steps/E1/dispatch`, {},
    );
    assert.equal(resumedDispatch.status, 200);
    assert.equal(resumedDispatch.data.step.executionCount, 1);

    // Place Ring-0 legal hold on space compartment -> Shred returns ShredPending -> Plan endpoints return 410 CompartmentShredded!
    const recRes = await apiJson<{ record: { id: string } }>(
      daemon.url, token, "POST", `/api/compartments/${space.compartmentId}/records`,
      { plaintext: "held plan context" },
    );
    const holdRes = await apiJson<{ holdId: string }>(daemon.url, token, "POST", "/api/holds", {
      recordId: recRes.data.record.id,
      holder: "legal-counsel",
    });
    const shredPending = await apiJson<{ status: string }>(daemon.url, token, "POST", `/api/compartments/${space.compartmentId}/shred`);
    assert.equal(shredPending.data.status, "ShredPending");

    const getWhilePending = await apiJson<{ error: string }>(daemon.url, token, "GET", `/api/plans/${runId}`);
    assert.equal(getWhilePending.status, 410);
    const listWhilePending = await apiJson<{ error: string }>(daemon.url, token, "GET", `/api/spaces/${space.id}/plans`);
    assert.equal(listWhilePending.status, 410);

    // Release legal hold -> auto-shred completes -> 0 plaintext bytes of plan marker remain in cognition.sqlite!
    const relRes = await apiJson<{ autoShredCompleted: boolean }>(daemon.url, token, "POST", `/api/holds/${holdRes.data.holdId}/release`);
    assert.equal(relRes.data.autoShredCompleted, true);
    const cogBytes = fs.readFileSync(path.join(dataDir, "cognition.sqlite"));
    assert.equal(cogBytes.includes(Buffer.from("UNIQUE_PLAN_SECRET_MARKER_77")), false);
    assert.equal(cogBytes.includes(Buffer.from("UNIQUE_STEP_MARKER_77")), false);

    // Bot Forget explicitly purges Bot-owned plan_steps & Bot-linked plan.* daemon_events
    const sp2Res = await apiJson<{ space: { id: string } }>(daemon.url, token, "POST", "/api/spaces", { name: "Bot Plan Space" });
    const bot2Res = await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, token, "POST", "/api/bots", {
      name: "Temp Bot", handle: "temp-plan-bot", personaPrompt: "Runs one step.",
    });
    const bPlan = await apiJson<{ run: { id: string } }>(daemon.url, token, "POST", `/api/spaces/${sp2Res.data.space.id}/plans`, {
      goal: "Bot owned plan",
      steps: [{ id: "BSTEP_1", title: "BOT_STEP_SECRET_MARKER_99", actionKind: "inspect", effectClass: "pure_read", botId: bot2Res.data.bot.id, assumptionIds: [] }],
    });
    assert.equal(bPlan.status, 201);
    const botShred = await apiJson<{ status: string; purgedPlanSteps: number }>(
      daemon.url, token, "POST", `/api/compartments/${bot2Res.data.bot.compartmentId}/shred`,
    );
    assert.equal(botShred.data.status, "Shredded");
    assert.ok(botShred.data.purgedPlanSteps >= 1);
    assert.equal(fs.readFileSync(path.join(dataDir, "cognition.sqlite")).includes(Buffer.from("BOT_STEP_SECRET_MARKER_99")), false);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("WAVE-D1-PLAN-R1: D1-B1 cross-space effect/mandate/delib isolation, D1-B3 composite PKs & /replan immutability, D1-NB1 ShredPending bot & D1-NB5 FK pragma", async () => {
  const dataDir = makeTempDir("silan-d1-plan-r1-");
  const folderA = makeTempDir("silan-d1-plan-r1-a-");
  const folderB = makeTempDir("silan-d1-plan-r1-b-");
  const humanToken = "silan-d1-r1-human-token-01234567";
  const agentBToken = "silan-d1-r1-agentB-token-0123456";
  let spaceBId = "";

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: (req) => {
      const auth = req.authorization ?? "";
      if (auth === `Bearer ${humanToken}`) return { ok: true, principal: "human:local", isHuman: true };
      if (auth === `Bearer ${agentBToken}` && spaceBId) return { ok: true, principal: "agent_b", isHuman: false, spaceId: spaceBId };
      return { ok: false };
    },
  });
  try {
    const spA = (await apiJson<{ space: { id: string } }>(daemon.url, humanToken, "POST", "/api/spaces", { name: "Space A", mountedFolders: [folderA] })).data.space;
    const spB = (await apiJson<{ space: { id: string } }>(daemon.url, humanToken, "POST", "/api/spaces", { name: "Space B", mountedFolders: [folderB] })).data.space;
    spaceBId = spB.id;

    // D1-B1: Stage Prepared effect, Mandate, and Deliberation in Space A
    const effA = (await apiJson<{ effectId: string }>(daemon.url, humanToken, "POST", `/api/spaces/${spA.id}/files/write`, {
      path: "secret-a.md", content: "Space A draft", requireApproval: true,
    })).data.effectId;
    const mndA = (await apiJson<{ mandate: { id: string } }>(daemon.url, humanToken, "POST", "/api/mandates", {
      spaceId: spA.id, title: "A Rule", statement: "Only for A",
    })).data.mandate.id;
    const dlbA = (await apiJson<{ deliberation: { id: string } }>(daemon.url, humanToken, "POST", "/api/deliberations", {
      spaceId: spA.id, question: "A Q?", chosenOption: "Yes", rationale: "Because A",
      flipConditions: [{ id: "fc_a", condition: "Changed" }],
    })).data.deliberation.id;

    // Agent scoped to Space B CANNOT smuggle Space A's kernelEffectId into a Space B plan!
    const smuggleCreate = await apiJson<{ error: string }>(daemon.url, agentBToken, "POST", `/api/spaces/${spB.id}/plans`, {
      goal: "Smuggle effA",
      assumptions: [{ id: "A1", statement: "x", provenance: "declared" }],
      steps: [{ id: "S1", title: "Hijack", actionKind: "draft", effectClass: "reversible", assumptionIds: ["A1"], kernelEffectId: effA }],
    });
    assert.equal(smuggleCreate.status, 403);
    assert.match(smuggleCreate.data.error, /CrossSpaceEffectDenied/);

    // Nonexistent kernelEffectId rejected 404
    const missingEff = await apiJson<{ error: string }>(daemon.url, agentBToken, "POST", `/api/spaces/${spB.id}/plans`, {
      goal: "Missing eff",
      steps: [{ id: "S1", title: "Missing", actionKind: "draft", effectClass: "reversible", assumptionIds: [], kernelEffectId: "eff_does_not_exist" }],
    });
    assert.equal(missingEff.status, 404);
    assert.match(missingEff.data.error, /EffectNotFound/);

    // Cross-space mandateIds / deliberationIds / linkedMandateId / linkedDeliberationId rejected 403
    const badMnd = await apiJson<{ error: string }>(daemon.url, agentBToken, "POST", `/api/spaces/${spB.id}/plans`, {
      goal: "Bad mandate", mandateIds: [mndA],
      steps: [{ id: "S1", title: "Step", actionKind: "inspect", effectClass: "pure_read", assumptionIds: [] }],
    });
    assert.equal(badMnd.status, 403);
    const badDlb = await apiJson<{ error: string }>(daemon.url, agentBToken, "POST", `/api/spaces/${spB.id}/plans`, {
      goal: "Bad delib", assumptions: [{ id: "A1", statement: "x", provenance: "declared", linkedDeliberationId: dlbA }],
      steps: [{ id: "S1", title: "Step", actionKind: "inspect", effectClass: "pure_read", assumptionIds: ["A1"] }],
    });
    assert.equal(badDlb.status, 403);

    // Valid Space B plan cannot attach Space A's kernelEffectId on /dispatch or /verify either
    const planB = (await apiJson<{ run: { id: string } }>(daemon.url, agentBToken, "POST", `/api/spaces/${spB.id}/plans`, {
      goal: "Legit B plan",
      steps: [{ id: "S1", title: "Step 1", actionKind: "draft", effectClass: "reversible", assumptionIds: [] }],
    })).data.run;
    const badDisp = await apiJson<{ error: string }>(daemon.url, agentBToken, "POST", `/api/plans/${planB.id}/steps/S1/dispatch`, { kernelEffectId: effA });
    assert.equal(badDisp.status, 403);
    assert.equal((await apiJson(daemon.url, agentBToken, "POST", `/api/plans/${planB.id}/steps/S1/dispatch`, {})).status, 200);
    const badVerify = await apiJson<{ error: string }>(daemon.url, agentBToken, "POST", `/api/plans/${planB.id}/steps/S1/verify`, { kernelEffectId: effA });
    assert.equal(badVerify.status, 403);

    // Space A's effect remains Prepared and visible ONLY to Space A
    assert.equal(daemon.kernel.getEffect(effA)?.state, "Prepared");
    const effListA = await apiJson<{ effects: Array<{ effectId: string; spaceId: string }> }>(daemon.url, humanToken, "GET", `/api/effects?spaceId=${spA.id}`);
    assert.ok(effListA.data.effects.some((e) => e.effectId === effA && e.spaceId === spA.id));

    // D1-B3: Repeat CLI `silan plan create` using default `step_1` succeeds twice, and cross-space `S1`/`A1` work without collision!
    const cli1 = await runCli(["plan", "create", spA.id, "--goal", "First CLI plan", "--json"], { baseUrl: daemon.url, authToken: humanToken });
    assert.equal(cli1.exitCode, 0);
    const cli2 = await runCli(["plan", "create", spA.id, "--goal", "Second CLI plan", "--json"], { baseUrl: daemon.url, authToken: humanToken });
    assert.equal(cli2.exitCode, 0);

    // D1-B3: /replan refuses replacing verified irreversible/reversible steps or colliding IDs
    const immPlan = (await apiJson<{ run: { id: string } }>(daemon.url, humanToken, "POST", `/api/spaces/${spA.id}/plans`, {
      goal: "Irreversible guard",
      assumptions: [{ id: "A1", statement: "Holds", provenance: "declared" }],
      steps: [
        { id: "IR_1", title: "Committed send", actionKind: "external_effect", effectClass: "irreversible", assumptionIds: [] },
        { id: "REV_1", title: "Reversible check", actionKind: "inspect", effectClass: "pure_read", assumptionIds: ["A1"] },
      ],
    })).data.run;
    await apiJson(daemon.url, humanToken, "POST", `/api/plans/${immPlan.id}/steps/IR_1/dispatch`, {});
    await apiJson(daemon.url, humanToken, "POST", `/api/plans/${immPlan.id}/steps/IR_1/verify`, {});

    const replanIrrev = await apiJson<{ error: string }>(daemon.url, humanToken, "POST", `/api/plans/${immPlan.id}/replan`, {
      replacementSteps: [{ id: "IR_1_v2", replacesStepId: "IR_1", title: "Overwrite", actionKind: "external_effect", effectClass: "irreversible", assumptionIds: [] }],
    });
    assert.equal(replanIrrev.status, 409);
    assert.match(replanIrrev.data.error, /PlanHysteresisBlocked/);

    const replanCollide = await apiJson<{ error: string }>(daemon.url, humanToken, "POST", `/api/plans/${immPlan.id}/replan`, {
      replacementSteps: [{ id: "REV_1", title: "Collide", actionKind: "inspect", effectClass: "pure_read", assumptionIds: [] }],
    });
    assert.equal(replanCollide.status, 400);
    assert.match(replanCollide.data.error, /PlanReferenceError/);

    const replanBadRef = await apiJson<{ error: string }>(daemon.url, humanToken, "POST", `/api/plans/${immPlan.id}/replan`, {
      replacementSteps: [{ id: "NEW_1", replacesStepId: "NO_SUCH_STEP", title: "Bad", actionKind: "inspect", effectClass: "pure_read", assumptionIds: [] }],
    });
    assert.equal(replanBadRef.status, 400);
    assert.match(replanBadRef.data.error, /PlanReferenceError/);

    // D1-NB1: Participating Bot in ShredPending is hidden from list AND returns 410 on /reground
    const bot = (await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, humanToken, "POST", "/api/bots", {
      name: "Held Bot", handle: "held-plan-bot", personaPrompt: "Works on plans.",
    })).data.bot;
    const botPlan = (await apiJson<{ run: { id: string } }>(daemon.url, humanToken, "POST", `/api/spaces/${spA.id}/plans`, {
      goal: "Held bot plan",
      steps: [{ id: "BP1", title: "Bot step", actionKind: "inspect", effectClass: "pure_read", botId: bot.id, assumptionIds: [] }],
    })).data.run;
    const botRec = (await apiJson<{ record: { id: string } }>(daemon.url, humanToken, "POST", `/api/compartments/${bot.compartmentId}/records`, {
      plaintext: "held bot evidence",
    })).data.record;
    await apiJson(daemon.url, humanToken, "POST", "/api/holds", { recordId: botRec.id, holder: "audit" });
    const botShredPend = await apiJson<{ status: string }>(daemon.url, humanToken, "POST", `/api/compartments/${bot.compartmentId}/shred`);
    assert.equal(botShredPend.data.status, "ShredPending");

    const listedA = await apiJson<{ plans: Array<{ id: string }> }>(daemon.url, humanToken, "GET", `/api/spaces/${spA.id}/plans`);
    assert.equal(listedA.status, 200);
    assert.equal(listedA.data.plans.some((p) => p.id === botPlan.id), false);
    const regroundHeld = await apiJson<{ error: string }>(daemon.url, humanToken, "POST", `/api/plans/${botPlan.id}/reground`, { reason: "try" });
    assert.equal(regroundHeld.status, 410);

    // D1-NB5: Standalone PlanStore enables PRAGMA foreign_keys = ON and cascades deletes
    const standaloneDb = new DatabaseSync(":memory:");
    const standalonePlan = new PlanStore({ db: standaloneDb });
    const fkOn = (standaloneDb.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys;
    assert.equal(fkOn, 1);
    standalonePlan.createPlanRun({
      spaceId: "sp_s", compartmentId: "cmp_s", authorityEpoch: 1, runBasisJson: "{}",
      input: {
        goal: "FK test",
        assumptions: [{ id: "A1", statement: "S", provenance: "declared" }],
        steps: [
          { id: "S1", title: "1", actionKind: "inspect", effectClass: "pure_read", assumptionIds: ["A1"] },
          { id: "S2", title: "2", actionKind: "inspect", effectClass: "pure_read", assumptionIds: [] },
        ],
        edges: [{ fromStepId: "S1", toStepId: "S2", edgeKind: "causal" }],
        mandateIds: [], deliberationIds: [], maxReplans: 3,
      },
    });
    standalonePlan.purgeCompartment("cmp_s");
    assert.equal((standaloneDb.prepare("SELECT COUNT(*) AS c FROM plan_steps").get() as { c: number }).c, 0);
    assert.equal((standaloneDb.prepare("SELECT COUNT(*) AS c FROM plan_step_edges").get() as { c: number }).c, 0);
    assert.equal((standaloneDb.prepare("SELECT COUNT(*) AS c FROM plan_step_assumptions").get() as { c: number }).c, 0);
    standaloneDb.close();
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(folderA, { recursive: true, force: true });
    fs.rmSync(folderB, { recursive: true, force: true });
  }
});
