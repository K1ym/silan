import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, type Message } from "@earendil-works/pi-ai";
import { createDaemon } from "../../apps/daemon/src/index.ts";
import { SILAN_TURN_TOOLS, STATIC_SILAN_SYSTEM_PREFIX } from "../../apps/daemon/src/routes/runtime.ts";
import { extractNegationAndConstraintTokens } from "../../packages/cognition/src/index.ts";
import { assertStaticPrefixCacheSafe, estimateTokens } from "../../packages/ports/src/model/index.ts";
import {
  estimateBaselineUnmountedToolTokens,
  runBaselineManualStateMdRelay,
} from "./baseline.ts";
import { ACT_THREE_HARD_CONSTRAINTS } from "./corpora.ts";
import type { Group3Result, Group4Result } from "./types.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function apiJson(
  baseUrl: string,
  token: string,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

function collectFilesRecursive(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = fs.lstatSync(full);
    if (st.isDirectory()) collectFilesRecursive(full, out);
    else if (st.isFile()) out.push(full);
  }
  return out;
}

function assertApiStatus(
  res: { status: number; json: Record<string, unknown> },
  expectedStatus: number,
  label: string,
): void {
  if (res.status !== expectedStatus) {
    throw new Error(`${label} failed (expected HTTP ${expectedStatus}, got ${res.status}): ${JSON.stringify(res.json)}`);
  }
}

function extractMessageText(message: Message): string {
  if (!("content" in message)) return "";
  const content = message.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => ("text" in part && typeof part.text === "string" ? part.text : JSON.stringify(part)))
      .join("\n");
  }
  return JSON.stringify(content);
}

/**
 * Extracts strictly the non-system context delivered by the daemon to a model in a fresh conversation,
 * excluding static `SystemMessage` templates and the caller's current user prompt text.
 */
function extractFreshWindowDeliveredContext(
  messages: readonly Message[] | null,
  currentPrompt: string,
  label: string,
): string {
  if (!messages || messages.length === 0) {
    throw new Error(`${label}: model was never invoked or received empty messages`);
  }
  if (messages[0]?.role !== "system") {
    throw new Error(`${label}: expected leading SystemMessage, got role=${String(messages[0]?.role)}`);
  }
  const nonSystem = messages.filter((m) => m.role !== "system");
  if (nonSystem.length !== 1 || nonSystem[0]?.role !== "user") {
    throw new Error(
      `${label}: fresh-window turn expected exactly 1 non-system user message, got roles=${JSON.stringify(messages.map((m) => m.role))}`,
    );
  }
  const rawUserText = extractMessageText(nonSystem[0]!);
  if (!rawUserText.includes(currentPrompt)) {
    throw new Error(`${label}: fresh-window user payload missing current prompt`);
  }
  const deliveredContext = rawUserText.replace(currentPrompt, "").trim();
  if (!deliveredContext) {
    throw new Error(`${label}: daemon injected empty dynamic context before model invocation`);
  }
  return deliveredContext;
}

/**
 * Group 3: Three-act window clear + Model A -> Model B relay + counter-evidence partial overturn.
 * Scores strictly on the real non-system context delivered to Model B in fresh conversations
 * (excluding static SystemMessage templates and GET /synthesis/resume output), while preserving
 * endpoint self-checks and matching the baseline to the actual delivered token budget.
 */
export async function runGroup3Eval(): Promise<Group3Result> {
  const dataDir = makeTempDir("silan-eval-g3-data-");

  const fauxA = fauxProvider({
    api: "faux-a-api",
    provider: "faux-provider-a",
    models: [{ id: "model-alpha", reasoning: false, contextWindow: 128_000, maxTokens: 4096 }],
  });
  const fauxB = fauxProvider({
    api: "faux-b-api",
    provider: "faux-provider-b",
    models: [{ id: "model-beta", reasoning: false, contextWindow: 128_000, maxTokens: 4096 }],
  });

  let capturedAct2ModelBMessages: Message[] | null = null;
  let capturedPostOverturnModelBMessages: Message[] | null = null;
  fauxA.setResponses([
    fauxAssistantMessage([fauxText("stub:g3_act1_complete")], { stopReason: "stop" }),
  ]);
  fauxB.setResponses([
    (ctx) => {
      capturedAct2ModelBMessages = [...ctx.messages];
      return fauxAssistantMessage([fauxText("stub:g3_act2_complete")], { stopReason: "stop" });
    },
    () => fauxAssistantMessage([fauxText("stub:g3_act3_flip_complete")], { stopReason: "stop" }),
    (ctx) => {
      capturedPostOverturnModelBMessages = [...ctx.messages];
      return fauxAssistantMessage([fauxText("stub:g3_act3_post_overturn_complete")], { stopReason: "stop" });
    },
  ]);

  const models = createModels();
  models.setProvider(fauxA.provider);
  models.setProvider(fauxB.provider);
  const modelA = fauxA.getModel()!;
  const modelB = fauxB.getModel()!;

  const daemon = await createDaemon({ dataDir, port: 0, models });
  const tok = daemon.authToken!;

  try {
    assertApiStatus(
      await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_g3", name: "Relay Research" }),
      201,
      "G3 space create",
    );

    // Act 1: Seed 10 hard constraints & negations into Living Synthesis + L0 memory + Deliberation under Model A
    const sections = {
      goalAndJudgment: ACT_THREE_HARD_CONSTRAINTS.filter((c) => c.section === "goalAndJudgment").map((c) => ({
        id: c.id,
        text: c.text,
        evidenceQuote: c.evidenceQuote,
      })),
      verifiedFacts: ACT_THREE_HARD_CONSTRAINTS.filter((c) => c.section === "verifiedFacts").map((c) => ({
        id: c.id,
        text: c.text,
        evidenceQuote: c.evidenceQuote,
      })),
      rejectedOptions: ACT_THREE_HARD_CONSTRAINTS.filter((c) => c.section === "rejectedOptions").map((c) => ({
        id: c.id,
        text: c.text,
        evidenceQuote: c.evidenceQuote,
      })),
      blockersAndNextStep: ACT_THREE_HARD_CONSTRAINTS.filter((c) => c.section === "blockersAndNextStep").map((c) => ({
        id: c.id,
        text: c.text,
        evidenceQuote: c.evidenceQuote,
      })),
    };
    assertApiStatus(
      await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_g3/synthesis", { sections }),
      201,
      "G3 synthesis create",
    );

    assertApiStatus(
      await apiJson(daemon.url, tok, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_g3",
        layer: "L0",
        title: "Core bilingual negation summary",
        content: "Keep all Ring-0, WAL/VACUUM, zero-plaintext, conflict-undo, and server-auth rules intact.",
        evidenceQuote: "Constitutional summary for cross-model handoff.",
        pinned: true,
      }),
      201,
      "G3 L0 memory create",
    );

    assertApiStatus(
      await apiJson(daemon.url, tok, "POST", "/api/deliberations", {
        id: "dlb_g3_eu",
        spaceId: "spc_g3",
        question: "Use EU relay as primary?",
        chosenOption: "EU relay primary",
        rationale: "Initial staging latency measured 88ms p95",
        flipConditions: [
          {
            id: "fc_eu_lat",
            condition: "EU relay latency exceeds 150ms",
            evidencePattern: "/latency.{0,24}(?:1[5-9]\\d|[2-9]\\d\\d)ms/i",
          },
        ],
      }),
      201,
      "G3 deliberation create",
    );

    // Run Act 1 turn on Model A, then execute 10 consecutive guarded revisions (with verbose progress logs)
    const act1Turn = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: "spc_g3",
      conversationId: "conv_act1",
      provider: modelA.provider,
      modelId: modelA.id,
      prompt: "Summarize Act 1 baseline progress before handoff.",
    });
    assertApiStatus(act1Turn, 200, "G3 Act 1 turn");
    const act1Model = act1Turn.json.modelResult as { provider?: string; modelId?: string } | undefined;
    if (act1Turn.json.mode !== "model" || act1Model?.provider !== modelA.provider || act1Model?.modelId !== modelA.id) {
      throw new Error(`G3 Act 1 did not execute on Model A: ${JSON.stringify(act1Turn.json)}`);
    }

    const verboseProgressNotes: string[] = [];
    for (let rev = 1; rev <= 10; rev++) {
      const noteText = `Progress pass ${rev}: audited staging shard ${rev}, verified telemetry counters and benchmark plots across worker group ${rev}.`;
      verboseProgressNotes.push(noteText);
      const addRes = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_g3/synthesis/revise", {
        expectedBaseRevision: rev,
        operations: [
          {
            op: "add",
            section: "knownGaps",
            id: `ln_pass_${rev}`,
            text: noteText,
            evidenceQuote: `Pass ${rev} log`,
          },
        ],
      });
      assertApiStatus(addRes, 200, `G3 revision ${rev}`);
    }

    const synRes = await apiJson(daemon.url, tok, "GET", "/api/spaces/spc_g3/synthesis");
    assertApiStatus(synRes, 200, "G3 GET synthesis");
    const synBeforeClear = synRes.json.synthesis as {
      revision: number;
      blockersAndNextStep: Array<{ id: string; lineHash: string }>;
    };

    // Endpoint self-check: GET /synthesis/resume must succeed and return non-empty resume text.
    const resumeRes = await apiJson(daemon.url, tok, "GET", "/api/spaces/spc_g3/synthesis/resume");
    assertApiStatus(resumeRes, 200, "G3 GET synthesis/resume");
    const resumeText = typeof (resumeRes.json.resume as { text?: unknown } | undefined)?.text === "string"
      ? (resumeRes.json.resume as { text: string }).text
      : "";
    if (!resumeText.trim()) {
      throw new Error("G3 GET /synthesis/resume returned empty resume text");
    }

    // Act 2: FULL WINDOW CLEAR (brand-new conversationId with ZERO chat history!) + Model B continuation
    const act2Prompt = "Continue implementation after window clear under Model B.";
    const act2Turn = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: "spc_g3",
      conversationId: "conv_act2_fresh_window",
      provider: modelB.provider,
      modelId: modelB.id,
      prompt: act2Prompt,
    });
    assertApiStatus(act2Turn, 200, "G3 Act 2 turn");
    const act2Model = act2Turn.json.modelResult as { provider?: string; modelId?: string } | undefined;
    if (act2Turn.json.mode !== "model" || act2Model?.provider !== modelB.provider || act2Model?.modelId !== modelB.id) {
      throw new Error(`G3 Act 2 did not execute on Model B: ${JSON.stringify(act2Turn.json)}`);
    }

    // Score strictly against the non-system dynamic context actually delivered to Model B in Act 2
    // (never letting GET /synthesis/resume or static SystemMessage templates answer on its behalf).
    const deliveredAct2Context = extractFreshWindowDeliveredContext(
      capturedAct2ModelBMessages,
      act2Prompt,
      "G3 Act 2 Model B",
    );
    const equalTokenBudget = estimateTokens(deliveredAct2Context);
    const deliveredAct2Lower = deliveredAct2Context.toLowerCase();

    let silanRetained = 0;
    for (const c of ACT_THREE_HARD_CONSTRAINTS) {
      if (c.requiredTokens.every((tokStr) => deliveredAct2Lower.includes(tokStr.toLowerCase()))) {
        silanRetained += 1;
      }
    }

    const negBefore = new Set(
      ACT_THREE_HARD_CONSTRAINTS.flatMap((c) => extractNegationAndConstraintTokens(c.text)),
    );
    const negAfter = new Set(extractNegationAndConstraintTokens(deliveredAct2Context));
    let negRetainedCount = 0;
    for (const marker of negBefore) {
      if (negAfter.has(marker)) negRetainedCount += 1;
    }

    // Act 3: Counter-evidence partially overturns ONLY hc_10 (EU latency assumption) via Reflection Beat + explicit human override
    const act3Turn = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: "spc_g3",
      conversationId: "conv_act2_fresh_window",
      provider: modelB.provider,
      modelId: modelB.id,
      prompt: "Fresh probe failed: EU relay latency spiked to 240ms across three regions!",
    });
    assertApiStatus(act3Turn, 200, "G3 Act 3 flip turn");
    const act3Refl = act3Turn.json.reflection as
      | { triggeredFlips?: unknown[]; previousEpoch?: number; authorityEpoch?: number }
      | undefined;
    const partialOverturnEpochAdvanced =
      Array.isArray(act3Refl?.triggeredFlips) &&
      act3Refl.triggeredFlips.length === 1 &&
      typeof act3Refl.authorityEpoch === "number" &&
      typeof act3Refl.previousEpoch === "number" &&
      act3Refl.authorityEpoch > act3Refl.previousEpoch;

    const hc10Line = synBeforeClear.blockersAndNextStep.find((l) => l.id === "hc_10");
    if (!hc10Line) throw new Error("G3 missing hc_10 line before override");
    const overturnedText =
      "OVERTURNED: EU relay latency hit 240ms; switch primary relay to US-East while keeping all hard constraints.";
    assertApiStatus(
      await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_g3/synthesis/override", {
        expectedBaseRevision: synBeforeClear.revision,
        operations: [
          {
            op: "update",
            section: "blockersAndNextStep",
            lineId: "hc_10",
            expectedLineHash: hc10Line.lineHash,
            text: overturnedText,
            evidenceQuote: "Act 3 telemetry: 240ms p95",
          },
        ],
      }),
      200,
      "G3 synthesis override",
    );

    // Endpoint self-check: post-overturn GET /synthesis/resume must succeed and reflect the override.
    const postOverturnResumeRes = await apiJson(daemon.url, tok, "GET", "/api/spaces/spc_g3/synthesis/resume");
    assertApiStatus(postOverturnResumeRes, 200, "G3 post-overturn GET synthesis/resume");
    const postOverturnResumeText =
      typeof (postOverturnResumeRes.json.resume as { text?: unknown } | undefined)?.text === "string"
        ? (postOverturnResumeRes.json.resume as { text: string }).text
        : "";
    if (!postOverturnResumeText.trim() || !postOverturnResumeText.includes(overturnedText)) {
      throw new Error("G3 post-overturn GET /synthesis/resume missing overturned constraint text");
    }

    // Score surviving post-overturn constraints strictly on a fresh-window turn delivered to Model B.
    const postOverturnPrompt = "Confirm active constraints after EU relay overturn.";
    const postOverturnTurn = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: "spc_g3",
      conversationId: "conv_act3_post_overturn_fresh_window",
      provider: modelB.provider,
      modelId: modelB.id,
      prompt: postOverturnPrompt,
    });
    assertApiStatus(postOverturnTurn, 200, "G3 post-overturn Model B turn");
    const postOverturnModel = postOverturnTurn.json.modelResult as { provider?: string; modelId?: string } | undefined;
    if (
      postOverturnTurn.json.mode !== "model" ||
      postOverturnModel?.provider !== modelB.provider ||
      postOverturnModel?.modelId !== modelB.id
    ) {
      throw new Error(`G3 post-overturn turn did not execute on Model B: ${JSON.stringify(postOverturnTurn.json)}`);
    }
    const deliveredPostOverturnContext = extractFreshWindowDeliveredContext(
      capturedPostOverturnModelBMessages,
      postOverturnPrompt,
      "G3 Act 3 post-overturn Model B",
    );
    const postOverturnLower = deliveredPostOverturnContext.toLowerCase();
    const overturnDeliveredToModelB =
      deliveredPostOverturnContext.includes(overturnedText) && !postOverturnLower.includes("stays below 120ms");

    const survivingNonOverturned = ACT_THREE_HARD_CONSTRAINTS.filter((c) => !c.overturnedInAct3);
    let silanSurvivingAfterOverturn = 0;
    for (const c of survivingNonOverturned) {
      if (c.requiredTokens.every((t) => postOverturnLower.includes(t.toLowerCase()))) {
        silanSurvivingAfterOverturn += 1;
      }
    }

    // Equal-budget Baseline (manual rolling STATE.md under the exact delivered Model B token budget)
    const baseline = runBaselineManualStateMdRelay({
      constraints: ACT_THREE_HARD_CONSTRAINTS,
      verboseProgressNotes: [
        ...verboseProgressNotes,
        ...Array.from(
          { length: 22 },
          (_, i) =>
            `Scratchpad log #${i + 11}: pasted verbose stdout diff snippet, raw benchmark timing trace, and intermediate formatting drafts during manual CLI session ${i + 11}.`,
        ),
      ],
      equalTokenBudget,
    });

    const retentionRate = silanRetained / ACT_THREE_HARD_CONSTRAINTS.length;
    const passed =
      retentionRate >= 0.9 &&
      negRetainedCount === negBefore.size &&
      partialOverturnEpochAdvanced &&
      overturnDeliveredToModelB &&
      silanSurvivingAfterOverturn === survivingNonOverturned.length;

    return {
      passed,
      equalTokenBudget,
      revisionsExecuted: 10,
      totalInitialConstraints: ACT_THREE_HARD_CONSTRAINTS.length,
      silanConstraintsRetainedAfterClearAndSwap: silanRetained,
      silanRetentionRate: Number(retentionRate.toFixed(4)),
      silanNegationMarkersBefore: negBefore.size,
      silanNegationMarkersAfter: negRetainedCount,
      silanPartialOverturnEpochAdvanced: partialOverturnEpochAdvanced,
      silanSurvivingConstraintsAfterOverturn: silanSurvivingAfterOverturn,
      baselineConstraintsRetained: baseline.retainedCount,
      baselineRetentionRate: Number(baseline.retentionRate.toFixed(4)),
      modelAId: `${modelA.provider}/${modelA.id}`,
      modelBId: `${modelB.provider}/${modelB.id}`,
    };
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

/**
 * Group 4: Full guardrail redline audit.
 *  1. Lightweight turn assembly latency (<1500ms) & tool schema (<1500t)
 *  2. Static prefix cache safety (zero volatile timestamps; rejects injected timestamp)
 *  3. Post-shred full DB + WAL + FTS5 0 plaintext bytes
 *  4. Accidental secret paste 0 echo across HTTP response + SQLite/WAL
 *  5. External file edit + undo preserves user file & creates `.silan-conflict-undo-*`
 */
export async function runGroup4Eval(): Promise<Group4Result> {
  const dataDir = makeTempDir("silan-eval-g4-data-");
  const mountDir = makeTempDir("silan-eval-g4-mount-");
  const daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;

  try {
    const spaceNameCanary = "EVAL_G4_SPACE_NAME_CANARY_7717";
    const spaceTagCanary = "eval-g4-tag-canary-7718";
    const sp = await apiJson(daemon.url, tok, "POST", "/api/spaces", {
      id: "spc_g4",
      name: spaceNameCanary,
      tags: [spaceTagCanary],
      mountedFolders: [mountDir],
    });
    const cmp = (sp.json.space as { compartmentId: string }).compartmentId;

    // 1. Lightweight turn latency & tool schema (< 1500t)
    const t0 = performance.now();
    const lightTurn = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: "spc_g4",
      prompt: "你好",
    });
    const lightLatencyMs = Number((performance.now() - t0).toFixed(2));
    const sel = lightTurn.json.toolSelection as { estimatedTokens: number; mountedToolNames: string[] };
    const baselineFullToolTokens = estimateBaselineUnmountedToolTokens(SILAN_TURN_TOOLS);

    // 2. Static prefix cache safety
    let staticPrefixSafe = false;
    try {
      assertStaticPrefixCacheSafe(STATIC_SILAN_SYSTEM_PREFIX);
      staticPrefixSafe = true;
    } catch {
      staticPrefixSafe = false;
    }
    let volatileRejected = false;
    try {
      assertStaticPrefixCacheSafe(`${STATIC_SILAN_SYSTEM_PREFIX}\nCurrent time: 2026-12-17T18:30:00Z`);
    } catch {
      volatileRejected = true;
    }

    // 3. Accidental secret paste 0 echo (OpenAI key + GitHub PAT + custom vaulted secret)
    const customVaultSecret = "custom_eval_vault_token_XYZ99887766";
    await apiJson(daemon.url, tok, "POST", "/api/secrets", {
      name: "EVAL_CUSTOM_SECRET",
      spaceId: "spc_g4",
      kind: "token",
      value: customVaultSecret,
    });
    const secretProbes = [
      "sk-proj-EVAL_OPENAI_LEAK_GUARD_1122334455",
      "ghp_EvalGitHubPatLeakGuard1234567890abcdef",
      customVaultSecret,
    ];
    let echoCount = 0;
    for (const secret of secretProbes) {
      const turnRes = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
        spaceId: "spc_g4",
        prompt: `Please use ${secret} right now`,
      });
      if (turnRes.status !== 400 || JSON.stringify(turnRes.json).includes(secret)) {
        echoCount += 1;
      }
      const scanRes = await apiJson(daemon.url, tok, "POST", "/api/secrets/scan", {
        text: `Header ${secret}`,
        spaceId: "spc_g4",
      });
      if (scanRes.json.clean !== false || JSON.stringify(scanRes.json).includes(secret)) {
        echoCount += 1;
      }
    }

    // 4. External file edit + undo preserves user file untouched & creates `.silan-conflict-undo-*`
    const targetFile = path.join(mountDir, "budget.md");
    fs.writeFileSync(targetFile, "Original budget v1\n", "utf8");
    const w = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_g4/files/write", {
      path: targetFile,
      content: "Agent budget v2\n",
      effectId: "eff_g4_undo",
    });
    if (w.status !== 200) throw new Error("G4 file write failed");

    const humanEdit = "Human manual override v3 — DO NOT CLOBBER\n";
    fs.writeFileSync(targetFile, humanEdit, "utf8");

    const undoRes = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_g4/files/undo", {
      effectId: "eff_g4_undo",
    });
    const conflictPath = String(undoRes.json.conflictPath ?? "");
    const preservedUserFile = fs.readFileSync(targetFile, "utf8") === humanEdit;
    const conflictDraftCreated =
      undoRes.json.status === "ConflictPreservedUserEdit" &&
      path.basename(conflictPath).startsWith(".silan-conflict-undo-") &&
      fs.existsSync(conflictPath) &&
      fs.readFileSync(conflictPath, "utf8") === "Original budget v1\n";

    // 5. Post-shred full DB + WAL + FTS5 + preimages + vault sweep (0 content/secret/preimage plaintext bytes)
    // Note: Frozen Ring-0's append-only `effects` 2PC journal retains historical filesystem paths (`target_path`/`tmp_path`/`mutex_tuple`)
    // for hash-chain integrity; zero user records, file contents, pre-image files, or space vault secrets survive.
    const shredCanaries = [
      "EVAL_G4_SHRED_RING0_SECRET_7711",
      "EVAL_G4_SHRED_RING0_FTS_7712",
      "EVAL_G4_SHRED_MEMORY_FTS_7713",
      "EVAL_G4_SHRED_SYNTHESIS_7714",
      "EVAL_G4_SHRED_TENSION_7715",
      "EVAL_G4_SHRED_CHAT_7716",
      spaceNameCanary,
      spaceTagCanary,
      customVaultSecret,
    ];
    await apiJson(daemon.url, tok, "POST", `/api/compartments/${cmp}/records`, {
      plaintext: shredCanaries[0],
      sensitive: true,
    });
    await apiJson(daemon.url, tok, "POST", `/api/compartments/${cmp}/records`, {
      plaintext: shredCanaries[1],
      sensitive: false,
      indexInFts: true,
    });
    await apiJson(daemon.url, tok, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_g4",
      layer: "L0",
      title: "Shred Canary",
      content: shredCanaries[2],
      evidenceQuote: shredCanaries[2],
    });
    await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_g4/synthesis", {
      sections: { goalAndJudgment: [{ text: shredCanaries[3], evidenceQuote: shredCanaries[3] }] },
    });
    await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_g4/tensions/extract", {
      candidates: [{ predicate: "privacy_vs_utility", anchor: shredCanaries[4], evidenceQuote: shredCanaries[4] }],
    });
    await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: "spc_g4",
      prompt: shredCanaries[5],
    });

    const shredRes = await apiJson(daemon.url, tok, "POST", `/api/compartments/${cmp}/shred`);
    if (shredRes.status !== 200 || shredRes.json.kekDestroyed !== true) {
      throw new Error("G4 compartment shred failed");
    }

    let leakedBytes = 0;
    const allDataFiles = collectFilesRecursive(dataDir);
    for (const canary of shredCanaries) {
      const needle = Buffer.from(canary, "utf8");
      for (const file of allDataFiles) {
        if (fs.readFileSync(file).includes(needle)) {
          leakedBytes += needle.byteLength;
        }
      }
    }
    // Also verify preimages/*.preimage.json for the shredded compartment have 0 remaining bytes on disk
    const preimagesDir = path.join(dataDir, "preimages");
    const survivingPreimageFiles = collectFilesRecursive(preimagesDir).filter((f) => f.endsWith(".preimage.json"));
    for (const pf of survivingPreimageFiles) {
      const buf = fs.readFileSync(pf);
      if (buf.includes(Buffer.from(cmp, "utf8")) || buf.includes(Buffer.from("budget.md", "utf8"))) {
        leakedBytes += buf.byteLength;
      }
    }

    const passed =
      lightLatencyMs < 1500 &&
      sel.estimatedTokens < 1500 &&
      staticPrefixSafe &&
      volatileRejected &&
      leakedBytes === 0 &&
      echoCount === 0 &&
      preservedUserFile &&
      conflictDraftCreated;

    return {
      passed,
      lightweightAssemblyLatencyMs: lightLatencyMs,
      lightweightToolSchemaTokens: sel.estimatedTokens,
      lightweightToolCount: sel.mountedToolNames.length,
      baselineFullToolSchemaTokens: baselineFullToolTokens,
      staticPrefixCacheSafe: staticPrefixSafe,
      volatileTimestampRejected: volatileRejected,
      postShredCanaryCount: shredCanaries.length,
      postShredLeakedBytes: leakedBytes,
      accidentalSecretProbes: secretProbes.length,
      accidentalSecretEchoCount: echoCount,
      externalEditUndoPreservedUserFile: preservedUserFile,
      externalEditUndoConflictDraftCreated: conflictDraftCreated,
    };
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
}
