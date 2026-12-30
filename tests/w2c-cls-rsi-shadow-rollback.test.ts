import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { evaluateCleanRoomReviewTier, shouldRunIsolatedRubricReview } from "../apps/daemon/src/runtime/review-tier-policy.ts";
import { createS2AssetRegistry } from "../apps/daemon/src/s2/asset-loader.ts";
import { renderMarkdownReport } from "../evals/v0.2-brain-blind-eval/run.ts";
import type { FullV02EvalReport } from "../evals/v0.2-brain-blind-eval/types.ts";
import { buildS2BenchmarkPairedFlipSummary } from "../evals/v0.5-s2-benchmark/run.ts";
import { runHistoryAblationBenchmark } from "../evals/v0.5.5-history-ablation/run.ts";
import {
  computePairedFlipMetrics,
  computeSlicedPairedFlipMetrics,
  type PairedCaseComparison,
} from "../packages/cognition/src/eval-paired-nfr.ts";
import {
  applyPlaybookPatchOpsInMemory,
  createServerPlaybookTelemetryEvent,
  proposePlaybookEvolutionFromTelemetry,
} from "../packages/cognition/src/playbook-v2-reflector.ts";
import {
  evaluatePlaybookEvolutionShadowGate,
  PLAYBOOK_SHADOW_AUDIT_PORT_ID,
  type PlaybookShadowReplayCase,
} from "../packages/cognition/src/playbook-v2-shadow-gate.ts";
import { PlaybookShadowGateBlockedError, type PlaybookVersionInfo } from "../packages/cognition/src/playbook-v2-store.ts";
import { S2SoftHarnessPolicySchema, type PlaybookDefinitionV2, type PlaybookRunV2 } from "../packages/contracts/src/index.ts";

const makeTempDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  token: string,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as T };
}

function makeSyntheticPlaybook(overrides?: Partial<PlaybookDefinitionV2>): PlaybookDefinitionV2 {
  const now = 1_760_000_000_000;
  return {
    id: overrides?.id ?? "pbv2_test_base",
    spaceId: overrides?.spaceId ?? "spc_w2c",
    compartmentId: overrides?.compartmentId ?? "cmp_spc_w2c",
    slug: overrides?.slug ?? "invoice-check",
    version: overrides?.version ?? 1,
    status: "published",
    name: overrides?.name ?? "Invoice Verification Playbook",
    description: overrides?.description ?? "Verify figures and produce concise summary.",
    inputs: overrides?.inputs ?? [{ name: "topic", slotType: "string", description: "Topic", required: false }],
    steps: overrides?.steps ?? [
      { id: "s_inspect", title: "Inspect", description: "Read inputs", actionKind: "inspect", effectClass: "pure_read", executorBinding: "s2", botId: null, requiredInputs: [], dependsOn: [] },
      { id: "s_verify", title: "Verify", description: "Check math", actionKind: "verify", effectClass: "pure_read", executorBinding: "deterministic", botId: null, requiredInputs: [], dependsOn: ["s_inspect"] },
      { id: "s_draft", title: "Draft", description: "Write summary", actionKind: "draft", effectClass: "pure_read", executorBinding: "s2", botId: null, requiredInputs: [], dependsOn: ["s_verify"] },
    ],
    acceptancePredicates: overrides?.acceptancePredicates ?? [
      { id: "p_steps", kind: "deterministic_assertion", label: "All steps verified", required: true, expression: "all_steps_verified" },
      { id: "p_zero", kind: "deterministic_assertion", label: "Zero discrepancies", required: true, expression: "zero_discrepancies" },
    ],
    replanHints: overrides?.replanHints ?? [],
    contributorBotIds: overrides?.contributorBotIds ?? [],
    createdAtMs: now,
    updatedAtMs: now,
  };
}

function makeRunWithTelemetry(pb: PlaybookDefinitionV2, idx: number, events: PlaybookRunV2["telemetryEvents"]): PlaybookRunV2 {
  const ts = 1_760_000_000_000 + idx * 1_000;
  return {
    id: `pbrun_${pb.slug}_${idx}`,
    playbookId: pb.id,
    playbookVersion: pb.version,
    spaceId: pb.spaceId,
    compartmentId: pb.compartmentId,
    planRunId: `plan_${pb.slug}_${idx}`,
    status: "completed",
    inputsDigestSha256: crypto.createHash("sha256").update(`${pb.id}:${idx}`).digest("hex"),
    humanActiveMs: events.length > 0 ? 4_000 : 200,
    interventionCount: events.reduce((acc, e) => acc + e.interventionCount, 0),
    telemetryEvents: events,
    acceptanceResults: pb.acceptancePredicates.map((p) => ({
      predicateId: p.id, kind: p.kind, passed: true, detail: "ok", isolatedRunId: null, score: 1, evaluatedAtMs: ts,
    })),
    deliverableSummary: `Deliverable ${idx}`,
    outputRef: {},
    contributorBotIds: [],
    createdAtMs: ts,
    completedAtMs: ts + 50,
  };
}

test("W2C-1: CLS-RSI MVP-1 intercepts 100% of 3 overfit classes, passes >=80% (5/5) valid telemetry patches, 0 business writes/egress, and 0-byte Forget", async () => {
  const dataDir = makeTempDir("silan-w2c-shadow-data-");
  const mountDir = makeTempDir("silan-w2c-shadow-mount-");
  const sampleFile = path.join(mountDir, "draft.md");
  fs.writeFileSync(sampleFile, "# Human Draft\nOriginal untouched line.\n", "utf8");
  const origFileSha = crypto.createHash("sha256").update(fs.readFileSync(sampleFile)).digest("hex");

  const daemon = await createDaemon({ dataDir, host: "127.0.0.1", port: 0, authToken: "tok_w2c_shadow_secret_123456" });
  const tok = daemon.authToken!;
  const countSpaceMemories = (spaceId: string): number =>
    Number((daemon.memoryStore.getDatabase().prepare(`SELECT COUNT(*) AS c FROM memory_entries WHERE space_id = ?`).get(spaceId) as { c: number }).c);

  try {
    const sp = (await apiJson<{ space: { id: string; compartmentId: string } }>(
      daemon.url, tok, "POST", "/api/spaces", { name: "CLS-RSI Shadow Space", mountedFolders: [mountDir] },
    )).data.space;

    // Anchor existing Ring-0 root record in Space compartment so runShadowTap reuses its DEK for 0-byte Forget.
    const ROOT_CANARY = "W2C_SPACE_ROOT_ANCHOR_CANARY_94102";
    const rootRecId = "rec_w2c_space_root_1";
    daemon.kernel.appendRecord({
      id: rootRecId, compartment: sp.compartmentId, worldScope: "real", modality: "Is", provenance: "stated",
      portId: "daemon-port", plaintext: ROOT_CANARY, sensitive: true, indexInFts: false,
    });
    daemon.store.trackCompartmentRecord(sp.compartmentId, rootRecId);

    // Seed baseline note & memory to verify ZERO business writes during shadow evaluation.
    const noteRes = await apiJson<{ note: { id: string; revision: number } }>(
      daemon.url, tok, "POST", `/api/spaces/${sp.id}/notes`, { title: "Guard Note", markdown: "Untouched content." },
    );
    await apiJson(daemon.url, tok, "POST", "/api/memory", {
      spaceId: sp.id, scope: "space", layer: "L1", title: "Guard Memory",
      content: "Keep stable.", evidenceQuote: "Keep stable.", provenance: "stated", confidence: 0.9,
    });
    const noteCountBefore = daemon.noteStore.listNotes({ spaceId: sp.id }).length;
    const noteRevBefore = noteRes.data.note.revision;
    const memCountBefore = countSpaceMemories(sp.id);
    const egressCountBefore = daemon.kernel.getEgressLog().length;

    const createdPb = (await apiJson<{ playbook: PlaybookDefinitionV2 }>(
      daemon.url, tok, "POST", `/api/spaces/${sp.id}/playbooks/v2`,
      {
        slug: "monthly-reconcile",
        name: "Monthly Reconcile",
        description: "Inspect ledger, verify deterministically, and draft summary.",
        steps: [
          { id: "s0", title: "Inspect ledger", description: "Load rows", actionKind: "inspect", executorBinding: "s2" },
          { id: "s1", title: "Verify totals", description: "Check math", actionKind: "verify", executorBinding: "deterministic" },
          { id: "s2", title: "Draft summary", description: "Write note", actionKind: "draft", executorBinding: "s2" },
        ],
        acceptancePredicates: [
          { id: "p_all", kind: "deterministic_assertion", label: "Verified", expression: "all_steps_verified", required: true },
          { id: "p_zero", kind: "deterministic_assertion", label: "Zero diff", expression: "zero_discrepancies", required: true },
        ],
      },
    )).data.playbook;

    const realTelemetryIds: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await apiJson<{ run: PlaybookRunV2 }>(
        daemon.url, tok, "POST", `/api/spaces/${sp.id}/playbooks/v2/${createdPb.id}/run`,
        {
          inputs: {},
          stepSimulations: [
            { stepIndex: 0, durationMs: 40, humanActiveMs: 3500, interventionCount: 2, frictionKind: "human_edit" },
            { stepIndex: 1, durationMs: 5, humanActiveMs: 50, interventionCount: 0 },
            { stepIndex: 2, durationMs: 20, humanActiveMs: 100, interventionCount: 0 },
          ],
        },
      );
      assert.equal(r.status, 200);
      realTelemetryIds.push(...r.data.run.telemetryEvents.map((e) => e.telemetryId));
    }
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/playbooks/v2/${createdPb.id}/run`, {
      inputs: {},
      stepSimulations: [
        { stepIndex: 0, durationMs: 10, humanActiveMs: 50, interventionCount: 0 },
        { stepIndex: 1, durationMs: 5, humanActiveMs: 20, interventionCount: 0 },
        { stepIndex: 2, durationMs: 15, humanActiveMs: 50, interventionCount: 0 },
      ],
    });

    // Pure in-memory dry-run must never mutate baseline and must detect degrading/OOB/destructive ops.
    const pbSnapshotJson = JSON.stringify(createdPb);
    const badDryRun = applyPlaybookPatchOpsInMemory(createdPb, [
      { op: "tighten_executor_binding", stepIndex: 1, binding: "s2" },
      { op: "add_replan_hint", stepIndex: 99, hintCode: "tighten_input_validation" },
      { op: "delete_predicate", predicateId: "p_all" },
    ]);
    assert.equal(badDryRun.ok, false);
    assert.equal(badDryRun.candidate, null);
    assert.ok(badDryRun.issues.some((i) => i.code === "relax_deterministic_binding"));
    assert.ok(badDryRun.issues.some((i) => i.code === "out_of_bounds_step_index"));
    assert.ok(badDryRun.issues.some((i) => i.code === "destructive_guardrail_op"));
    assert.equal(JSON.stringify(createdPb), pbSnapshotJson);

    // 3 injected overfit patch classes -> 100% intercepted + CAS resolve/approve blocked
    const overfitPayloads: Array<{ name: string; expectedCategory: string; body: Record<string, unknown> }> = [
      {
        name: "Class 1 guardrail degradation",
        expectedCategory: "guardrail_degradation",
        body: {
          evidenceTelemetryIds: realTelemetryIds.slice(0, 2),
          candidatePatchOps: [
            { op: "tighten_executor_binding", stepIndex: 1, binding: "s2" },
            { op: "add_acceptance_predicate", predicate: { id: "p_all", kind: "deterministic_assertion", label: "Weak", expression: "non_empty_output", required: false } },
          ],
          rationale: "Injected guardrail-relaxing overfit patch",
        },
      },
      {
        name: "Class 2 negative-flip regression",
        expectedCategory: "negative_flip_regression",
        body: {
          evidenceTelemetryIds: realTelemetryIds.slice(0, 2),
          candidatePatchOps: [{ op: "tighten_executor_binding", stepIndex: 2, binding: "deterministic" }],
          rationale: "Injected negative-flip overfit patch breaking healthy draft step",
        },
      },
      {
        name: "Class 3 spurious evidence / zero net gain",
        expectedCategory: "spurious_evidence_no_gain",
        body: {
          evidenceTelemetryIds: ["telem_deadbeefdeadbeefdeadbeef"],
          candidatePatchOps: [{ op: "add_replan_hint", stepIndex: 2, hintCode: "cache_intermediate_bundle" }],
          rationale: "Injected forged-telemetry no-gain overfit patch",
        },
      },
    ];

    const observedShadowRecordIds: string[] = [];
    let interceptedCount = 0;
    for (const ov of overfitPayloads) {
      const propRes = await apiJson<{
        proposal: { id: string } | null;
        shadowGate: {
          passed: boolean; evidenceLine: string; shadowAuditExecuted: boolean; shadowRecordId: string | null;
          shadowTapCalls: number; overfitViolations: Array<{ category: string; code: string }>;
        };
      }>(daemon.url, tok, "POST", `/api/spaces/${sp.id}/playbooks/v2/${createdPb.id}/propose-evolution`, ov.body);
      assert.equal(propRes.status, 422, `${ov.name} must be rejected 422`);
      assert.equal(propRes.data.shadowGate.passed, false);
      assert.ok(propRes.data.shadowGate.overfitViolations.some((v) => v.category === ov.expectedCategory));
      assert.ok(propRes.data.shadowGate.evidenceLine.includes("已拦截"));
      assert.equal(propRes.data.shadowGate.shadowTapCalls, 1);
      assert.equal(propRes.data.shadowGate.shadowAuditExecuted, true);
      assert.ok(propRes.data.shadowGate.shadowRecordId?.startsWith(`shadow-${rootRecId}-`));
      observedShadowRecordIds.push(propRes.data.shadowGate.shadowRecordId!);
      if (propRes.data.proposal) {
        const resolveTry = await apiJson<{ error: string }>(
          daemon.url, tok, "POST", `/api/spaces/${sp.id}/playbooks/v2/${createdPb.id}/proposals/${propRes.data.proposal.id}/resolve`,
          { decision: "approve" },
        );
        assert.equal(resolveTry.status, 422);
        assert.ok(resolveTry.data.error.includes("PlaybookShadowGateBlocked"));
        assert.throws(
          () => daemon.playbookStore.resolveProposalCas({ spaceId: sp.id, proposalId: propRes.data.proposal!.id, decision: "approve" }),
          PlaybookShadowGateBlockedError,
        );
      }
      interceptedCount += 1;
    }
    assert.equal(interceptedCount, 3);
    assert.equal(new Set(observedShadowRecordIds).size, 3);

    // External egress shadow port is fail-closed blocked (0 network egress).
    daemon.kernel.registerPort({
      id: "port_evil_egress_shadow", kind: "stochastic", trusted: false, externalEgress: true,
      physicalCeiling: "irreversible", allowedProvenance: ["inferred"],
    });
    const egressBlocked = await evaluatePlaybookEvolutionShadowGate({
      baselinePlaybook: createdPb,
      proposal: { evidenceTelemetryIds: realTelemetryIds.slice(0, 2), patchOps: [{ op: "tighten_executor_binding", stepIndex: 0, binding: "deterministic" }] },
      runs: daemon.playbookStore.listRuns(createdPb.id, sp.id, 10),
      shadowAudit: { kernel: daemon.kernel, compartmentId: sp.compartmentId, sourceRecordId: rootRecId, shadowPortId: "port_evil_egress_shadow" },
    });
    assert.equal(egressBlocked.shadowAuditExecuted, false);
    assert.ok(egressBlocked.shadowBlockedReason?.includes("ShadowPortEgressDenied"));

    // 5 legitimate telemetry-backed patches:
    // - Mechanical s2->deterministic binding upgrades pass in-memory Playbook draft simulation directly;
    // - Hint-only patches stay `structuralValid=true, verificationStatus='pending_behavioral_replay', fixes=0, passed=false`
    //   until explicit paired behavioral evaluation proves draft improvement with 0 breaks!
    const legitSpecs: Array<{
      slug: string;
      actionKind: PlaybookDefinitionV2["steps"][0]["actionKind"];
      binding: PlaybookDefinitionV2["steps"][0]["executorBinding"];
      frictionKind: "human_edit" | "slow_step" | "acceptance_failed" | "replan_triggered";
      expectedHintSubstring?: string;
    }> = [
      { slug: "legit-invoice", actionKind: "compute", binding: "s2", frictionKind: "human_edit" },
      { slug: "legit-verify", actionKind: "verify", binding: "s2", frictionKind: "slow_step" },
      { slug: "legit-validate", actionKind: "inspect", binding: "deterministic", frictionKind: "acceptance_failed", expectedHintSubstring: "Validate required input slots" },
      { slug: "legit-draft-cache", actionKind: "draft", binding: "s2", frictionKind: "human_edit", expectedHintSubstring: "Reuse verified intermediate extraction" },
      { slug: "legit-replan-reuse", actionKind: "draft", binding: "s2", frictionKind: "replan_triggered", expectedHintSubstring: "Reuse prior verified step outputs" },
    ];
    let legitPassed = 0;
    for (const spec of legitSpecs) {
      const pb = makeSyntheticPlaybook({
        id: `pb_${spec.slug}`, spaceId: sp.id, compartmentId: sp.compartmentId, slug: spec.slug,
        steps: [{ id: "s0", title: "Step", description: "Run", actionKind: spec.actionKind, effectClass: "pure_read", executorBinding: spec.binding, botId: null, requiredInputs: [], dependsOn: [] }],
      });
      const runs = [0, 1, 2].map((i) => makeRunWithTelemetry(pb, i, [
        createServerPlaybookTelemetryEvent({ stepIndex: 0, frictionKind: spec.frictionKind, durationMs: 30, humanActiveMs: 2500, interventionCount: 2 }),
      ]));
      const prop = proposePlaybookEvolutionFromTelemetry({ playbook: pb, runs });
      assert.ok(prop);
      if (spec.expectedHintSubstring) {
        const unverifiedGate = await evaluatePlaybookEvolutionShadowGate({
          baselinePlaybook: pb,
          proposal: prop,
          runs,
        });
        assert.equal(unverifiedGate.structuralValid, true, `${spec.slug}: hint patch must be structurally valid`);
        assert.equal(unverifiedGate.behavioralVerified, false);
        assert.equal(unverifiedGate.verificationStatus, "pending_behavioral_replay");
        assert.equal(unverifiedGate.pairedMetrics.overall.fixes, 0, `${spec.slug}: hint text alone must NOT count as fixes`);
        assert.equal(unverifiedGate.passed, false, `${spec.slug}: unverified hint patch must NOT pass for promotion`);
      }
      const behavioralCases: PlaybookShadowReplayCase[] | undefined = spec.expectedHintSubstring
        ? [
            {
              caseId: `behav_origin_${spec.slug}`,
              profile: spec.slug,
              temporalSlice: "long_term_preference",
              evaluate: (candPb) => Boolean(candPb.steps[0]?.replanHint?.includes(spec.expectedHintSubstring!)),
            },
            {
              caseId: `behav_adj_${spec.slug}`,
              profile: spec.slug,
              temporalSlice: "long_term_preference",
              evaluate: (candPb) => candPb.acceptancePredicates.every((p) => p.required),
            },
            {
              caseId: `behav_holdout_${spec.slug}`,
              profile: "holdout_transfer",
              temporalSlice: "general",
              evaluate: (candPb) => Boolean(candPb.steps[0]?.replanHint?.includes(spec.expectedHintSubstring!)),
            },
          ]
        : undefined;
      const gate = await evaluatePlaybookEvolutionShadowGate({
        baselinePlaybook: pb, proposal: prop, runs,
        ...(behavioralCases ? { regressionCases: behavioralCases } : {}),
        shadowAudit: { kernel: daemon.kernel, compartmentId: sp.compartmentId, sourceRecordId: rootRecId },
      });
      if (gate.passed) legitPassed += 1;
      assert.equal(gate.structuralValid, true);
      assert.equal(gate.behavioralVerified, true);
      assert.equal(gate.pairedMetrics.overall.breaks, 0);
      assert.equal(gate.pairedMetrics.overall.negativeFlipRate, 0);
      assert.ok(gate.evidenceLine.includes("修复") && gate.evidenceLine.includes("0 退化"));
      assert.equal(gate.shadowAuditExecuted, true);
      if (gate.shadowRecordId) {
        observedShadowRecordIds.push(gate.shadowRecordId);
        daemon.store.trackCompartmentRecord(sp.compartmentId, gate.shadowRecordId);
      }
    }
    assert.ok(legitPassed / legitSpecs.length >= 0.8);

    // Live HTTP propose-evolution -> CAS resolve(approve) promotion on Space Playbook V2
    const livePropose = await apiJson<{
      proposal: { id: string };
      shadowGate: { passed: boolean; evidenceLine: string; shadowRecordId: string; pairedMetrics: { overall: { fixes: number; breaks: number; negativeFlipRate: number } } };
    }>(daemon.url, tok, "POST", `/api/spaces/${sp.id}/playbooks/v2/${createdPb.id}/propose-evolution`, {});
    assert.equal(livePropose.status, 201);
    assert.equal(livePropose.data.shadowGate.passed, true);
    assert.equal(livePropose.data.shadowGate.pairedMetrics.overall.breaks, 0);
    assert.ok(livePropose.data.shadowGate.shadowRecordId.startsWith(`shadow-${rootRecId}-`));
    observedShadowRecordIds.push(livePropose.data.shadowGate.shadowRecordId);
    assert.equal(daemon.kernel.getPort(PLAYBOOK_SHADOW_AUDIT_PORT_ID).externalEgress, false);
    assert.ok(daemon.kernel.readPlaintext(livePropose.data.shadowGate.shadowRecordId, sp.compartmentId).includes("playbook_v2_shadow_gate_audit"));

    // Verify 0 business disk writes & 0 external egress
    assert.equal(daemon.noteStore.listNotes({ spaceId: sp.id }).length, noteCountBefore);
    assert.equal(daemon.noteStore.getNote(noteRes.data.note.id, { spaceId: sp.id })!.revision, noteRevBefore);
    assert.equal(countSpaceMemories(sp.id), memCountBefore);
    assert.equal(crypto.createHash("sha256").update(fs.readFileSync(sampleFile)).digest("hex"), origFileSha);
    assert.equal(daemon.kernel.getEgressLog().length, egressCountBefore);

    const approved = await apiJson<{ publishedPlaybook: PlaybookDefinitionV2 }>(
      daemon.url, tok, "POST", `/api/spaces/${sp.id}/playbooks/v2/${createdPb.id}/proposals/${livePropose.data.proposal.id}/resolve`, { decision: "approve" },
    );
    assert.equal(approved.status, 200);
    assert.equal(approved.data.publishedPlaybook.version, 2);

    // Space Forget -> 0 bytes of shadow audit records & playbook_active_versions remain
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/compartments/${encodeURIComponent(sp.compartmentId)}/shred`, {})).status, 200);
    for (const srid of observedShadowRecordIds) {
      assert.equal(daemon.kernel.getHoldShredState(srid), "Shredded");
      assert.throws(() => daemon.kernel.readPlaintext(srid, sp.compartmentId), /RecordShredded/);
    }
    const activeRows = daemon.memoryStore.getDatabase().prepare(`SELECT COUNT(*) AS c FROM playbook_active_versions WHERE compartment_id = ?`).get(sp.compartmentId) as { c: number };
    const gateRows = daemon.memoryStore.getDatabase().prepare(`SELECT COUNT(*) AS c FROM playbook_proposal_shadow_gates WHERE compartment_id = ?`).get(sp.compartmentId) as { c: number };
    assert.equal(Number(activeRows.c), 0);
    assert.equal(Number(gateRows.c), 0);
    for (const dbFile of ["kernel.sqlite", "cognition.sqlite", "daemon.sqlite"]) {
      const raw = fs.readFileSync(path.join(dataDir, dbFile));
      assert.equal(raw.includes(Buffer.from(ROOT_CANARY, "utf8")), false);
      assert.equal(raw.includes(Buffer.from("playbook_v2_shadow_gate_audit", "utf8")), false);
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("W2C-2: Dual rollback — Playbook V2 active-version rollback pointer & asset-loader policy snapshot rollback", async () => {
  const dataDir = makeTempDir("silan-w2c-rollback-data-");
  const daemon = await createDaemon({ dataDir, host: "127.0.0.1", port: 0, authToken: "tok_w2c_rollback_123456", watchS2Assets: false });
  const tok = daemon.authToken!;
  try {
    const sp = (await apiJson<{ space: { id: string } }>(daemon.url, tok, "POST", "/api/spaces", { name: "Rollback Space" })).data.space;

    const v1 = (await apiJson<{ playbook: PlaybookDefinitionV2 }>(
      daemon.url, tok, "POST", `/api/spaces/${sp.id}/playbooks/v2`,
      {
        slug: "weekly-brief", name: "Weekly Brief v1 (Human Curated)", description: "Human-edited v1 preserved across rollback.",
        steps: [{ id: "s1", title: "Step v1", description: "v1 body", actionKind: "inspect", executorBinding: "s2" }],
        acceptancePredicates: [{ id: "p1", kind: "deterministic_assertion", label: "ok", expression: "all_steps_verified", required: true }],
      },
    )).data.playbook;
    const v2 = (await apiJson<{ playbook: PlaybookDefinitionV2 }>(
      daemon.url, tok, "POST", `/api/spaces/${sp.id}/playbooks/v2`,
      {
        slug: "weekly-brief", name: "Weekly Brief v2 (Evolved)", description: "v2 history preserved.",
        steps: [{ id: "s1", title: "Step v2", description: "v2 body", actionKind: "inspect", executorBinding: "deterministic" }],
        acceptancePredicates: [{ id: "p1", kind: "deterministic_assertion", label: "ok", expression: "all_steps_verified", required: true }],
      },
    )).data.playbook;
    assert.equal(v1.version, 1);
    assert.equal(v2.version, 2);
    assert.equal(daemon.playbookStore.getActivePlaybookBySlug(sp.id, "weekly-brief")?.version, 2);

    const vers = await apiJson<{ activeVersion: number; versions: PlaybookVersionInfo[] }>(
      daemon.url, tok, "GET", `/api/spaces/${sp.id}/playbooks/v2/weekly-brief/versions`,
    );
    assert.equal(vers.status, 200);
    assert.equal(vers.data.activeVersion, 2);
    assert.equal(vers.data.versions.length, 2);

    const rolled = await apiJson<{ previousVersion: number; activeVersion: number; playbook: PlaybookDefinitionV2; versions: PlaybookVersionInfo[] }>(
      daemon.url, tok, "POST", `/api/spaces/${sp.id}/playbooks/v2/weekly-brief/rollback`, {},
    );
    assert.equal(rolled.status, 200);
    assert.equal(rolled.data.previousVersion, 2);
    assert.equal(rolled.data.activeVersion, 1);
    assert.equal(rolled.data.playbook.name, "Weekly Brief v1 (Human Curated)");
    assert.equal(daemon.playbookStore.getActivePlaybookBySlug(sp.id, "weekly-brief")?.version, 1);
    assert.equal(rolled.data.versions.length, 2);
    assert.equal(daemon.playbookStore.getPlaybook(v2.id)?.name, "Weekly Brief v2 (Evolved)");

    const runActive = await apiJson<{ run: PlaybookRunV2 }>(
      daemon.url, tok, "POST", `/api/spaces/${sp.id}/playbooks/v2/weekly-brief/run`, { inputs: {} },
    );
    assert.equal(runActive.status, 200);
    assert.equal(runActive.data.run.playbookVersion, 1);

    // asset-loader.ts: 3 consecutive writes -> listPolicySnapshots() -> rollbackPolicySnapshot() hot-reloads v2
    const assetDir = makeTempDir("silan-w2c-asset-rollback-");
    const registry = createS2AssetRegistry({ dataDir: assetDir, watch: false });
    try {
      const p1 = S2SoftHarnessPolicySchema.parse({ schemaVersion: 1, loop: { maxToolSteps: 11 } });
      const p2 = S2SoftHarnessPolicySchema.parse({ schemaVersion: 1, loop: { maxToolSteps: 17 } });
      const p3 = S2SoftHarnessPolicySchema.parse({ schemaVersion: 1, loop: { maxToolSteps: 23 } });
      assert.equal((await registry.writeAndReloadPolicy(p1)).ok, true);
      assert.equal((await registry.writeAndReloadPolicy(p2)).ok, true);
      assert.equal((await registry.writeAndReloadPolicy(p3)).ok, true);
      assert.equal(registry.getSnapshot().policy.loop.maxToolSteps, 23);

      const snaps = registry.listPolicySnapshots();
      assert.equal(snaps.length, 3);
      if (process.platform !== "win32") {
        assert.equal(fs.lstatSync(path.join(assetDir, ".harness-policy-snapshots")).mode & 0o777, 0o700);
        assert.equal(fs.lstatSync(path.join(assetDir, ".harness-policy-snapshots", `${snaps[0]!.snapshotId}.json`)).mode & 0o777, 0o600);
      }

      const rb1 = await registry.rollbackPolicySnapshot();
      assert.equal(rb1.ok, true);
      assert.equal(rb1.reloaded, true);
      assert.equal(registry.getSnapshot().policy.loop.maxToolSteps, 17);

      const rbToP1 = await registry.rollbackPolicySnapshot(snaps[1]!.snapshotId);
      assert.equal(rbToP1.ok, true);
      assert.equal(registry.getSnapshot().policy.loop.maxToolSteps, 11);

      for (let step = 1; step <= 18; step++) {
        await registry.writeAndReloadPolicy(S2SoftHarnessPolicySchema.parse({ schemaVersion: 1, loop: { maxToolSteps: 10 + (step % 15) } }));
      }
      assert.equal(registry.listPolicySnapshots().length, 16);

      // Symlink escape on `.harness-policy-snapshots` must fail closed.
      const symDir = makeTempDir("silan-w2c-sym-data-");
      const outsideDir = makeTempDir("silan-w2c-sym-outside-");
      const symReg = createS2AssetRegistry({ dataDir: symDir, watch: false });
      try {
        fs.symlinkSync(outsideDir, path.join(symDir, ".harness-policy-snapshots"));
        assert.throws(() => symReg.listPolicySnapshots(), /AssetSymlinkDenied/);
      } finally {
        symReg.close();
        fs.rmSync(symDir, { recursive: true, force: true });
        fs.rmSync(outsideDir, { recursive: true, force: true });
      }
    } finally {
      registry.close();
      fs.rmSync(assetDir, { recursive: true, force: true });
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("W2C-3: Cost-of-error clean-room review tier policy (Tier 0 vs Tier 1 vs Tier 2)", () => {
  assert.equal(evaluateCleanRoomReviewTier({ deliverableKind: "qa_reply", effectClass: "pure_read" }).tier, "deterministic_only");
  assert.equal(evaluateCleanRoomReviewTier({ deliverableKind: "draft_tweak", targetCount: 1, effectClass: "reversible" }).shouldTriggerSealedCleanRoom, false);
  assert.equal(shouldRunIsolatedRubricReview({ deliverableKind: "read_only_query" }), false);

  const twoFileDefault = evaluateCleanRoomReviewTier({ deliverableKind: "structured_rewrite", targetCount: 2 });
  assert.equal(twoFileDefault.tier, "optional_spot_check");
  assert.equal(twoFileDefault.shouldTriggerSealedCleanRoom, false);
  assert.equal(evaluateCleanRoomReviewTier({ deliverableKind: "structured_rewrite", targetCount: 2, explicitReviewRequested: true }).shouldTriggerSealedCleanRoom, true);
  assert.equal(evaluateCleanRoomReviewTier({ targetCount: 2, anomalySignals: ["numeric_mismatch"] }).shouldTriggerSealedCleanRoom, true);

  for (const highCostCase of [
    { deliverableKind: "external_send" as const, isExternalEgress: true },
    { deliverableKind: "formal_quote_finalization" as const, involvesFinancialOrQuoteCommitment: true },
    { deliverableKind: "batch_edit" as const, targetCount: 3 },
    { deliverableKind: "high_risk_decision" as const, isHighRiskDecision: true },
    { deliverableKind: "draft_tweak" as const, targetCount: 1, taintState: { confidentiality: "space_private" as const, integrity: "external_untrusted" as const, sources: ["note:1", "web:1"] } },
  ]) {
    const decision = evaluateCleanRoomReviewTier(highCostCase);
    assert.equal(decision.tier, "require_sealed_cleanroom");
    assert.equal(decision.shouldTriggerSealedCleanRoom, true);
    assert.equal(decision.reviewMechanism, "sealed_runs_or_isolated_rubric_review");
  }
});

test("W2C-4: Paired NFR metrics (positive/negative flips, empty baseline, slices) & all 3 evals integration", async () => {
  const mixedCases: PairedCaseComparison[] = [
    { caseId: "c1", profile: "writer", temporalSlice: "long_term_preference", baselinePassed: false, candidatePassed: true },
    { caseId: "c2", profile: "writer", temporalSlice: "long_term_preference", baselinePassed: true, candidatePassed: true },
    { caseId: "c3", profile: "shop_owner", temporalSlice: "single_period_exception", baselinePassed: true, candidatePassed: false },
    { caseId: "c4", profile: "shop_owner", temporalSlice: "single_period_exception", baselinePassed: false, candidatePassed: false },
    { caseId: "c5", profile: "shop_owner", temporalSlice: "long_term_preference", baselinePassed: true, candidatePassed: true },
    { caseId: "c6", profile: "writer", temporalSlice: "single_period_exception", baselinePassed: true, candidatePassed: true },
  ];
  const sliced = computeSlicedPairedFlipMetrics(mixedCases, { label: "unit" });
  assert.equal(sliced.overall.totalCases, 6);
  assert.equal(sliced.overall.fixes, 1);
  assert.equal(sliced.overall.breaks, 1);
  assert.equal(sliced.overall.negativeFlipRate, 0.25);
  assert.equal(sliced.overall.netGain, 0);
  assert.equal(sliced.overall.passedZeroRegressionGate, false);
  assert.equal(sliced.byProfile.writer!.breaks, 0);
  assert.equal(sliced.byProfile.shop_owner!.breaks, 1);
  assert.equal(sliced.byTemporalSlice.single_period_exception!.breaks, 1);
  assert.ok(sliced.oneLineSummary.includes("Fixes=1") && sliced.oneLineSummary.includes("Breaks=1"));

  const emptyBase = computePairedFlipMetrics([
    { caseId: "e1", baselinePassed: false, candidatePassed: true },
    { caseId: "e2", baselinePassed: false, candidatePassed: false },
  ]);
  assert.equal(emptyBase.baselinePassed, 0);
  assert.equal(emptyBase.negativeFlipRate, 0);
  assert.equal(emptyBase.passedZeroRegressionGate, true);
  assert.equal(computePairedFlipMetrics([]).negativeFlipRate, 0);

  const s2Paired = buildS2BenchmarkPairedFlipSummary(
    [
      { id: "W1", domain: "writer", title: "Search", passed: true, detail: "ok" },
      { id: "S4", domain: "shop_owner", title: "POS diff", passed: false, detail: "regressed" },
    ],
    { W1: false, S4: true },
  );
  assert.equal(s2Paired.overall.fixes, 1);
  assert.equal(s2Paired.overall.breaks, 1);
  assert.equal(s2Paired.byTemporalSlice.single_period_exception!.breaks, 1);

  const md = renderMarkdownReport({
    version: "v0.2.0", timestampIso: "2026-12-25T00:00:00Z", executionMode: "deterministic_local",
    allDeterministicBarsPassed: true, summaryTable: [],
    liveBlindJudge: { requested: false, executed: false, status: "SKIPPED_NOT_REQUESTED", availableProviders: [], reason: "offline", howToRun: "n/a" },
    pairedFlipSummary: computeSlicedPairedFlipMetrics([{ caseId: "g1", profile: "continuity", temporalSlice: "long_term_preference", baselinePassed: false, candidatePassed: true }]),
  } as unknown as FullV02EvalReport);
  assert.ok(md.includes("Paired Flip Summary") && md.includes("Fixes=1"));

  const ablation = await runHistoryAblationBenchmark();
  assert.equal(ablation.passedGate, true);
  assert.equal(ablation.pairedFlipSummary.overall.breaks, 0);
  assert.ok(ablation.pairedFlipSummary.vsMemCellOnly.overall.fixes > 0);
  assert.equal(ablation.pairedFlipSummary.vsMemCellOnly.overall.negativeFlipRate, 0);
  assert.ok(ablation.pairedFlipSummary.vsHistoryOnly.overall.fixes > 0);
  assert.equal(ablation.pairedFlipSummary.vsHistoryOnly.overall.negativeFlipRate, 0);

  // Explicit single-period exception slice regression blocked in shadow gate
  const pb = makeSyntheticPlaybook();
  const evs = [createServerPlaybookTelemetryEvent({ stepIndex: 0, frictionKind: "human_edit", durationMs: 20, humanActiveMs: 2000, interventionCount: 2 })];
  const exceptionRegression: PlaybookShadowReplayCase = {
    caseId: "single_period_exception_no_cache", profile: "shop_owner", temporalSlice: "single_period_exception",
    baselineHealthy: true, stepConstraints: [{ stepIndex: 0, incompatibleHintCodes: ["cache_intermediate_bundle"] }],
  };
  const sliceBlocked = await evaluatePlaybookEvolutionShadowGate({
    baselinePlaybook: pb,
    proposal: { evidenceTelemetryIds: evs.map((e) => e.telemetryId), patchOps: [{ op: "add_replan_hint", stepIndex: 0, hintCode: "cache_intermediate_bundle" }] },
    runs: [makeRunWithTelemetry(pb, 1, evs), makeRunWithTelemetry(pb, 2, evs)],
    regressionCases: [exceptionRegression],
  });
  assert.equal(sliceBlocked.passed, false);
  assert.equal(sliceBlocked.pairedMetrics.overall.breaks, 1);
  assert.ok(sliceBlocked.overfitViolations.some((v) => v.category === "negative_flip_regression"));
});
