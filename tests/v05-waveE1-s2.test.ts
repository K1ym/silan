import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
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
  runS2ExecutionLoop,
  stageOrExecuteCoEditBatch,
  type S2ToolBackend,
} from "../packages/cognition/src/index.ts";
import { attenuateBotCapPreset } from "../packages/contracts/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";
import { PlainFolderPort, PreStateMismatchError } from "../packages/ports/src/fs/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { createS2BatchSagaBackend, mintSpaceS2Cap } from "../apps/daemon/src/s2/saga-backend.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

function parseSseFrames(raw: string): Array<{ event: string; data: Record<string, unknown> }> {
  const frames: Array<{ event: string; data: Record<string, unknown> }> = [];
  for (const block of raw.split("\n\n")) {
    const lines = block.trim().split("\n");
    let event = "message";
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length > 0) {
      try {
        frames.push({ event, data: JSON.parse(dataLines.join("\n")) as Record<string, unknown> });
      } catch {
        frames.push({ event, data: { raw: dataLines.join("\n") } });
      }
    }
  }
  return frames;
}

function sha256(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

test("E1-1: Chunk-boundary reversible folding (>= 70% byte-identical prefix across 4-turn chunks), lossless recall_evidence, and domain-neutral 9-tool ACI", async () => {
  const dataDir = makeTempDir("silan-e1-1-data-");
  const mountDir = makeTempDir("silan-e1-1-mount-");

  const longMarker = "EXACT_LOSSLESS_EVIDENCE_LINE_9942";
  const bigLines = Array.from({ length: 140 }, (_, i) =>
    i === 77 ? `line ${i + 1}: ${longMarker} payload=${"A".repeat(80)}` : `line ${i + 1}: routine record ${"B".repeat(80)}`,
  ).join("\n");
  fs.writeFileSync(path.join(mountDir, "ledger.txt"), bigLines, "utf8");
  fs.writeFileSync(path.join(mountDir, "check.mjs"), "console.log('RECIPE_OK');\n", "utf8");

  const capturedSerializedMessages: string[][] = [];
  const capturedFullPromptPrefixes: string[][] = [];
  let recalledResultId: string | null = null;

  const faux = fauxProvider({
    provider: "faux-e1",
    tokensPerSecond: 1_000_000,
    models: [
      {
        id: "s2-m1",
        name: "s2-m1",
        contextWindow: 128_000,
        maxTokens: 4096,
        reasoning: false,
        cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 },
      },
    ],
  });

  // 8-step S2 loop exercising 2 full 4-step chunks + recall_evidence + sandbox_compute + note_patch_blocks + verify_recipe
  let stepCounter = 0;
  let capturedNoteId = "";
  let capturedNoteRev = 1;
  const capturedToolOutputs: {
    sandbox: {
      readonly isError: boolean;
      readonly rawText: string;
      readonly parsed: { verdict?: string; exitCode?: number; stdout?: string; stderr?: string; rejectReason?: string } | null;
      readonly computedTotal: number | null;
    } | null;
    verifyRecipe: { readonly isError: boolean; readonly passed: boolean | null; readonly rawText: string } | null;
    noteReadBack: { readonly isError: boolean; readonly rawText: string } | null;
  } = { sandbox: null, verifyRecipe: null, noteReadBack: null };

  faux.setResponses([
    ...Array.from({ length: 9 }, () => (ctx: Context) => {
      const serialized = ctx.messages.map((m) =>
        JSON.stringify({ role: m.role, content: m.content }),
      );
      capturedSerializedMessages.push(serialized);

      // Extract compacted vault resultId once chunk 1 folds after step 4, plus real tool outputs by call id.
      for (const m of ctx.messages) {
        if (m.role !== "toolResult") continue;
        const txt = Array.isArray(m.content)
          ? m.content.map((b) => ("text" in b ? b.text : "")).join("")
          : String(m.content);
        const match = /\[compacted tool_result id=(tr_[a-f0-9]+)/.exec(txt);
        if (match && !recalledResultId) recalledResultId = match[1]!;
        if (!capturedNoteId && txt.includes('"noteId"')) {
          try {
            const parsed = JSON.parse(txt) as { notes?: Array<{ noteId: string; baseRevision: number }> };
            if (parsed.notes?.[0]) {
              capturedNoteId = parsed.notes[0].noteId;
              capturedNoteRev = parsed.notes[0].baseRevision;
            }
          } catch {
            // ignore
          }
        }
        if (m.toolCallId === "tc_e1_sandbox" && capturedToolOutputs.sandbox === null) {
          let parsed: { verdict?: string; exitCode?: number; stdout?: string; stderr?: string; rejectReason?: string } | null = null;
          let computedTotal: number | null = null;
          if (!m.isError && txt.trim().length > 0) {
            try {
              parsed = JSON.parse(txt) as { verdict?: string; exitCode?: number; stdout?: string; stderr?: string; rejectReason?: string };
              if (parsed.verdict === "accept" && parsed.exitCode === 0 && typeof parsed.stdout === "string" && parsed.stdout.trim().length > 0) {
                const stdoutObj = JSON.parse(parsed.stdout) as { total?: unknown };
                if (typeof stdoutObj.total === "number" && Number.isFinite(stdoutObj.total)) {
                  computedTotal = stdoutObj.total;
                }
              }
            } catch {
              parsed = null;
              computedTotal = null;
            }
          }
          capturedToolOutputs.sandbox = { isError: Boolean(m.isError), rawText: txt, parsed, computedTotal };
        }
        if (m.toolCallId === "tc_e1_verify" && capturedToolOutputs.verifyRecipe === null) {
          let passed: boolean | null = null;
          if (!m.isError && txt.trim().length > 0) {
            try {
              const parsed = JSON.parse(txt) as { passed?: unknown };
              if (typeof parsed.passed === "boolean") passed = parsed.passed;
            } catch {
              passed = null;
            }
          }
          capturedToolOutputs.verifyRecipe = { isError: Boolean(m.isError), passed, rawText: txt };
        }
        if (m.toolCallId === "tc_e1_note_read" && capturedToolOutputs.noteReadBack === null) {
          capturedToolOutputs.noteReadBack = { isError: Boolean(m.isError), rawText: txt };
        }
      }

      const idx = stepCounter++;
      if (idx === 0) {
        return fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "file", path: "ledger.txt", startLine: 1, maxLines: 140 })], { stopReason: "toolUse" });
      }
      if (idx === 1) {
        return fauxAssistantMessage([fauxToolCall("doc_catalog", { maxEntries: 50 })], { stopReason: "toolUse" });
      }
      if (idx === 2) {
        return fauxAssistantMessage([fauxToolCall("doc_search", { query: longMarker, sources: ["files", "notes"] })], { stopReason: "toolUse" });
      }
      if (idx === 3) {
        // 4th step completes chunk 1 (step 4 % 4 === 0 -> triggers compaction of oldest large results!)
        return fauxAssistantMessage(
          [fauxToolCall("sandbox_compute", { language: "node", code: "console.log(JSON.stringify({ total: 12345 + 67890 }))" }, { id: "tc_e1_sandbox" })],
          { stopReason: "toolUse" },
        );
      }
      if (idx === 4) {
        // Step 5 (chunk 2 start): paginated lossless recall of the exact line containing longMarker!
        assert.ok(recalledResultId, "Compaction must trigger at chunk boundary (step 4) and expose resultId");
        const markerCharOffset = bigLines.indexOf(longMarker);
        return fauxAssistantMessage(
          [fauxToolCall("recall_evidence", { resultId: recalledResultId, unit: "chars", offset: Math.max(0, markerCharOffset - 200), limit: 2000 })],
          { stopReason: "toolUse" },
        );
      }
      if (idx === 5) {
        // Drive the note write strictly from the real sandbox_compute return value (never hardcode 80235).
        const computedTotal = capturedToolOutputs.sandbox?.computedTotal;
        const noteText =
          computedTotal !== null && computedTotal !== undefined
            ? `S2 verified total ${computedTotal}.`
            : "SANDBOX_COMPUTE_MISSING_TOTAL";
        return fauxAssistantMessage(
          [
            fauxToolCall("note_patch_blocks", {
              noteId: capturedNoteId,
              baseRevision: capturedNoteRev,
              operations: [{ op: "insert", kind: "paragraph", content: noteText }],
            }),
          ],
          { stopReason: "toolUse" },
        );
      }
      if (idx === 6) {
        return fauxAssistantMessage([fauxToolCall("verify_recipe", { recipeId: "rec_check" }, { id: "tc_e1_verify" })], { stopReason: "toolUse" });
      }
      if (idx === 7) {
        return fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "note", noteId: capturedNoteId }, { id: "tc_e1_note_read" })], { stopReason: "toolUse" });
      }
      return fauxAssistantMessage([fauxText("stub:e1_s2_loop_complete")]);
    }),
  ]);

  const models = createModels();
  models.setProvider(faux.provider);
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-e1", modelId: "s2-m1" },
  });

  // Instrument ModelPort.streamTurn to observe the real full prompt prefix (staticSystemPrefix + tools + history + userText)
  const origStreamTurnE1 = daemon.modelPort.streamTurn.bind(daemon.modelPort);
  daemon.modelPort.streamTurn = (req) => {
    const historySegs = (req.history ?? []).map((m) =>
      JSON.stringify({
        role: m.role,
        content: m.content,
        ...("toolCalls" in m && m.toolCalls ? { toolCalls: m.toolCalls } : {}),
        ...("toolCallId" in m ? { toolCallId: m.toolCallId } : {}),
      }),
    );
    const userSeg =
      req.dynamicContext || req.userText
        ? [JSON.stringify({ role: "user", content: req.dynamicContext ? `${req.dynamicContext}\n\n${req.userText}` : req.userText })]
        : [];
    capturedFullPromptPrefixes.push([
      req.staticSystemPrefix,
      JSON.stringify(req.tools ?? []),
      ...historySegs,
      ...userSeg,
    ]);
    return origStreamTurnE1(req);
  };

  try {
    const spRes = await apiJson(daemon.url, daemon.authToken!, "POST", "/api/spaces", {
      name: "S2 Folding Space",
      mountedFolders: [mountDir],
      capabilities: {
        verificationRecipes: [
          {
            id: "rec_check",
            label: "Run Check",
            kind: "sandbox_command",
            commandArgv: [fs.realpathSync(process.execPath), path.join(mountDir, "check.mjs")],
            requireHardSandbox: true,
            timeoutMs: 5000,
          },
        ],
      },
    });
    assert.equal(spRes.status, 201);
    const space = spRes.json.space as { id: string };

    const noteRes = await apiJson(daemon.url, daemon.authToken!, "POST", `/api/spaces/${space.id}/notes`, {
      title: "Research Ledger",
      markdown: "# Notes\n\nHuman baseline line.",
    });
    assert.equal(noteRes.status, 201);
    const note = noteRes.json.note as { id: string };

    const turn = await apiJson(daemon.url, daemon.authToken!, "POST", "/api/runtime/turn", {
      spaceId: space.id,
      prompt: "Analyze ledger.txt, calculate totals in sandbox, recall full evidence, update note, and verify recipe.",
      explicitWeight: "heavyweight",
    });
    assert.equal(turn.status, 200);
    assert.equal(turn.json.executedHarness, "s2");
    assert.equal((turn.json.speaker as { harness: string }).harness, "s2");

    // Verify real sandbox_compute execution succeeded with non-empty stdout and exact computed total (never driven by stub replyText).
    const sandboxResult = capturedToolOutputs.sandbox;
    assert.ok(sandboxResult !== null, "sandbox_compute toolResult must be returned in S2 step history");
    assert.equal(sandboxResult.isError, false, `sandbox_compute returned tool error: ${sandboxResult.rawText}`);
    assert.equal(sandboxResult.parsed?.verdict, "accept", `sandbox_compute must accept: ${sandboxResult.rawText}`);
    assert.equal(sandboxResult.parsed?.exitCode, 0, `sandbox_compute exitCode must be 0: ${sandboxResult.rawText}`);
    assert.ok(
      typeof sandboxResult.parsed?.stdout === "string" && sandboxResult.parsed.stdout.trim().length > 0,
      `sandbox_compute stdout must be non-empty: ${sandboxResult.rawText}`,
    );
    assert.equal(sandboxResult.computedTotal, 80235, `sandbox_compute must return 12345 + 67890 = 80235, got ${sandboxResult.rawText}`);

    const verifyRecipeResult = capturedToolOutputs.verifyRecipe;
    assert.ok(verifyRecipeResult !== null, "verify_recipe toolResult must be observed");
    assert.equal(verifyRecipeResult.isError, false, `verify_recipe returned error: ${verifyRecipeResult.rawText}`);
    assert.equal(verifyRecipeResult.passed, true, `verify_recipe must pass: ${verifyRecipeResult.rawText}`);

    const trace = turn.json.s2Trace as {
      stepsExecuted: number;
      modelCalls: number;
      compactionsTriggered: number;
      compactedResultCount: number;
      toolCalls: Array<{ toolName: string; status: string }>;
    };
    assert.equal(trace.stepsExecuted, 8);
    assert.equal(trace.modelCalls, 9);
    assert.ok(trace.compactionsTriggered >= 1, "Compaction must trigger at chunk boundary");
    assert.ok(trace.compactedResultCount >= 1);
    assert.ok(trace.toolCalls.every((t) => t.status === "ok"), `All 8 S2 tools must succeed: ${JSON.stringify(trace.toolCalls)}`);

    // Verify 100% byte-identical intra-chunk message prefix (steps 1..3 in Chunk 1; steps 5..8 in Chunk 2)
    // AND >= 70% overall serialized prompt prefix cache efficiency across the full 8-step run!
    for (const intraIdx of [1, 2, 3, 5, 6, 7, 8]) {
      const prev = capturedSerializedMessages[intraIdx - 1]!;
      const curr = capturedSerializedMessages[intraIdx]!;
      for (let j = 0; j < prev.length; j++) {
        assert.equal(curr[j], prev[j], `Intra-chunk step ${intraIdx} message[${j}] MUST stay byte-identical for KV cache`);
      }
    }
    let totalPromptChars = 0;
    let cachedPrefixChars = 0;
    for (let i = 1; i < capturedFullPromptPrefixes.length; i++) {
      const prev = capturedFullPromptPrefixes[i - 1]!;
      const curr = capturedFullPromptPrefixes[i]!;
      let common = 0;
      for (let j = 0; j < Math.min(prev.length, curr.length); j++) {
        if (prev[j] === curr[j]) common += curr[j]!.length;
        else break;
      }
      const total = curr.reduce((a, s) => a + s.length, 0);
      totalPromptChars += total;
      cachedPrefixChars += common;
    }
    const cacheRatio = totalPromptChars > 0 ? cachedPrefixChars / totalPromptChars : 0;
    assert.ok(
      cacheRatio >= 0.7,
      `Chunk-boundary prefix cache ratio must be >= 0.70, observed ${(cacheRatio * 100).toFixed(1)}%`,
    );

    // Verify lossless recall_evidence returned the exact line from the compacted tool output
    const recalledMsg = capturedSerializedMessages[5]![capturedSerializedMessages[5]!.length - 1]!;
    assert.ok(recalledMsg.includes(longMarker), "recall_evidence must recover exact compacted bytes losslessly");

    // Verify Living Note updated from real sandbox_compute output with valid "silan" author (NEVER "agent") and preserved human block
    const expectedNoteLine = `S2 verified total ${sandboxResult.computedTotal}.`;
    const updatedNote = daemon.noteStore.getNote(note.id)!;
    assert.equal(updatedNote.revision, 2);
    const addedBlock = updatedNote.blocks.find((b) => b.content === expectedNoteLine);
    assert.ok(addedBlock, `Note must contain sandbox-driven block '${expectedNoteLine}'`);
    assert.equal(addedBlock.author, "silan");
    const noteReadBackResult = capturedToolOutputs.noteReadBack;
    assert.ok(noteReadBackResult !== null && !noteReadBackResult.isError, "doc_read_window(note) must succeed");
    assert.ok(noteReadBackResult.rawText.includes(expectedNoteLine), "doc_read_window(note) must read back the sandbox-driven block");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("E1-2: Crash-safe All-or-Nothing Co-Edit Saga (suspend, serialize, note/pre-state rollback preserving attribution, live OutcomeUnknown isolation, and startup recovery)", async () => {
  const dataDir = makeTempDir("silan-e1-2-data-");
  const mountA = makeTempDir("silan-e1-2-mountA-");
  const mountB = makeTempDir("silan-e1-2-mountB-");

  const f1Path = path.join(mountA, "a1.md");
  const f2Path = path.join(mountA, "a2.md");
  const f3Path = path.join(mountA, "a3.md");
  fs.writeFileSync(f1Path, "original-1", "utf8");
  fs.writeFileSync(f2Path, "original-2", "utf8");
  fs.writeFileSync(f3Path, "original-3", "utf8");
  fs.writeFileSync(path.join(mountB, "b1.md"), "space-b-orig", "utf8");

  let daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;
  try {
    const spA = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "SpaceA", mountedFolders: [mountA] })).json.space as { id: string; compartmentId: string };
    const spB = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "SpaceB", mountedFolders: [mountB] })).json.space as { id: string; compartmentId: string };

    const noteRes = await apiJson(daemon.url, tok, "POST", `/api/spaces/${spA.id}/notes`, {
      title: "Project Plan",
      markdown: "# Plan\n\nHuman line.",
    });
    const note = noteRes.json.note as { id: string; revision: number };
    // Add a silan-authored block with custom sourceRef so we can prove restoreBatchSnapshots preserves exact attribution!
    const noteEdit1 = daemon.noteStore.applyEdits(note.id, {
      baseRevision: note.revision,
      author: "silan",
      actorId: "actor:orig-silan",
      operations: [{ op: "insert", kind: "paragraph", content: "Silan original block", sourceRef: "src:original-42" }],
    });
    const targetBlock = noteEdit1.blocks.find((b) => b.content === "Silan original block")!;
    const origAttribution = { ...targetBlock.attribution, author: targetBlock.author };

    // 1. Stage 3-file + 1-note batch under default maxFilesPerAction: 1 -> halts at kernel.suspendFiber (202)
    const staged = await apiJson(daemon.url, tok, "POST", `/api/spaces/${spA.id}/s2/batches`, {
      summary: "Co-edit 3 files and 1 note",
      files: [
        { path: "a1.md", newContent: "updated-1", expectedPreState: { existed: true, sha256: sha256("original-1") } },
        { path: "a2.md", newContent: "updated-2", expectedPreState: { existed: true, sha256: sha256("original-2") } },
        { path: "a3.md", newContent: "updated-3", expectedPreState: { existed: true, sha256: sha256("original-3") } },
      ],
      notes: [
        {
          noteId: note.id,
          baseRevision: noteEdit1.revision,
          operations: [{ op: "update", blockId: targetBlock.id, content: "Silan updated block" }],
        },
      ],
    });
    assert.equal(staged.status, 202);
    assert.equal(staged.json.status, "suspended");
    assert.ok(typeof staged.json.fiberId === "string");
    assert.equal((staged.json.unifiedDiffs as unknown[]).length, 4);
    assert.equal(fs.readFileSync(f1Path, "utf8"), "original-1", "Suspended batch must not mutate files before approval");

    // 2. Concurrent batch serialization check
    const [c1, c2] = await Promise.all([
      apiJson(daemon.url, tok, "POST", `/api/spaces/${spA.id}/s2/batches`, {
        summary: "Concurrent 1",
        files: [{ path: "a1.md", newContent: "c1", expectedPreState: { existed: true, sha256: sha256("original-1") } }],
        notes: [],
      }),
      apiJson(daemon.url, tok, "POST", `/api/spaces/${spA.id}/s2/batches`, {
        summary: "Concurrent 2",
        files: [{ path: "a1.md", newContent: "c2", expectedPreState: { existed: true, sha256: sha256("original-1") } }],
        notes: [],
      }),
    ]);
    assert.equal(c1.status, 202);
    assert.equal(c2.status, 202);
    assert.notEqual(c1.json.batchId, c2.json.batchId);

    // 3. Fault Injection (a) & (b): File 2 of 3 drifts DURING commit -> clean rollback of File 1 AND exact Note attribution restore!
    const spaceObj = daemon.store.getSpace(spA.id)!;
    const baseBackend = createS2BatchSagaBackend({
      deps: {
        dataDir,
        daemonHost: "127.0.0.1",
        getDaemonPort: () => daemon.port,
        kernel: daemon.kernel,
        kekManager: daemon.kekManager,
        vault: daemon.vault,
        getRedactorForAuth: () => daemon.redactor,
        getRedactorForSpace: () => daemon.redactor,
        getLeakFirewallForAuth: () => daemon.leakFirewall,
        redactor: daemon.redactor,
        scanner: daemon.scanner,
        leakFirewall: daemon.leakFirewall,
        store: daemon.store,
        memoryStore: daemon.memoryStore,
        noteStore: daemon.noteStore,
        commitmentStore: daemon.commitmentStore,
        marginNoteStore: daemon.marginNoteStore,
        deliberationSearchStore: daemon.deliberationSearchStore,
        planStore: daemon.planStore,
        trustCellStore: daemon.trustCellStore,
        envelopeStore: daemon.envelopeStore,
        nowMs: () => Date.now(),
      } as unknown as Parameters<typeof createS2BatchSagaBackend>[0]["deps"],
      auth: { ok: true, principal: "human:test", isHuman: true },
      space: spaceObj,
      actorId: "human:test",
      runId: "run_fault_b",
    });

    // Amortize a trust cell with maxFilesPerAction=4 so stageOrExecuteCoEditBatch commits directly and hits our injected File-2 drift!
    const cellTargetScope = fs.realpathSync(mountA);
    const seedCell = daemon.trustCellStore.recordHumanConfirm({
      spaceId: spA.id,
      compartmentId: spA.compartmentId,
      actorScope: "silan:brain",
      actionClass: "s2.files_patch_batch",
      targetScope: cellTargetScope,
      effectClass: "reversible",
      authorityEpoch: daemon.kernel.getAuthorityEpoch(),
      mandateFingerprint: baseBackend.mandateFingerprint(),
      metrics: { bytesChanged: 10, filesCount: 1, costUsd: 0, opsInWindow: 1 },
      requiredConfirmations: 3,
    });
    daemon.trustCellStore.updateEnvelope(seedCell.id, { maxFilesPerAction: 4 }, { maxFilesCeiling: 10 });
    for (let i = 0; i < 3; i++) {
      daemon.trustCellStore.recordHumanConfirm({
        spaceId: spA.id,
        compartmentId: spA.compartmentId,
        actorScope: "silan:brain",
        actionClass: "s2.files_patch_batch",
        targetScope: cellTargetScope,
        effectClass: "reversible",
        authorityEpoch: daemon.kernel.getAuthorityEpoch(),
        mandateFingerprint: baseBackend.mandateFingerprint(),
        metrics: { bytesChanged: 10, filesCount: 1, costUsd: 0, opsInWindow: 1 },
      });
    }

    let writeCalls = 0;
    const faultBBackend = {
      ...baseBackend,
      async writeFileWithEffect(p: Parameters<typeof baseBackend.writeFileWithEffect>[0]) {
        writeCalls += 1;
        if (writeCalls === 2) {
          // Simulate concurrent external drift on file 2 right before file 2 writes!
          fs.writeFileSync(f2Path, "external-concurrent-drift", "utf8");
        }
        return baseBackend.writeFileWithEffect(p);
      },
    };
    const capA = mintSpaceS2Cap({
      deps: { kernel: daemon.kernel } as Parameters<typeof mintSpaceS2Cap>[0]["deps"],
      spaceId: spA.id,
      compartmentId: spA.compartmentId,
      subject: "brain",
      allowedRights: ["ReadPlain", "Propose", "Commit"],
    });
    const faultBOutcome = await stageOrExecuteCoEditBatch({
      input: {
        summary: "Fault B drift rollback",
        files: [
          { path: "a1.md", newContent: "drift-new-1", expectedPreState: { existed: true, sha256: sha256("original-1") }, createParents: true },
          { path: "a2.md", newContent: "drift-new-2", expectedPreState: { existed: true, sha256: sha256("original-2") }, createParents: true },
          { path: "a3.md", newContent: "drift-new-3", expectedPreState: { existed: true, sha256: sha256("original-3") }, createParents: true },
        ],
        notes: [
          {
            noteId: note.id,
            baseRevision: noteEdit1.revision,
            operations: [{ op: "update", blockId: targetBlock.id, content: "Should be rolled back" }],
          },
        ],
      },
      backend: faultBBackend,
      kernel: daemon.kernel,
      trustCellStore: daemon.trustCellStore,
      cap: capA,
    });
    assert.equal(faultBOutcome.status, "rolled_back");
    assert.equal(fs.readFileSync(f1Path, "utf8"), "original-1", "File 1 must be rolled back");
    assert.equal(fs.readFileSync(f2Path, "utf8"), "external-concurrent-drift", "File 2 external edit must remain untouched");
    const restoredNote = daemon.noteStore.getNote(note.id)!;
    const restoredBlk = restoredNote.blocks.find((b) => b.id === targetBlock.id)!;
    assert.equal(restoredBlk.content, "Silan original block");
    assert.equal(restoredBlk.author, origAttribution.author);
    assert.equal(restoredBlk.attribution.actorId, origAttribution.actorId);
    assert.equal(restoredBlk.attribution.revision, origAttribution.revision);
    assert.equal(restoredBlk.attribution.sourceRef, origAttribution.sourceRef);
    assert.equal(restoredBlk.attribution.createdAtMs, origAttribution.createdAtMs);
    assert.equal(restoredBlk.attribution.updatedAtMs, origAttribution.updatedAtMs);

    // Restore f2Path for Fault C
    fs.writeFileSync(f2Path, "original-2", "utf8");

    // 4. Fault Injection (c): Live file k returns OutcomeUnknown WHILE unrelated Space B has an active Prepared file effect!
    const portB = new PlainFolderPort({
      kernel: daemon.kernel,
      spaceId: spB.id,
      compartmentId: spB.compartmentId,
      mountedFolders: [mountB],
      secretsDir: daemon.kekManager.secretsDir,
    });
    const preparedSpaceB = portB.writeFile(path.join(mountB, "b1.md"), "pending-space-b", {
      declaredClass: "irreversible",
      authorizedByHuman: false,
    });
    assert.equal(preparedSpaceB.state, "Prepared");

    let cCalls = 0;
    let unknownEffectId = "";
    const faultCBackend = {
      ...baseBackend,
      async writeFileWithEffect(p: Parameters<typeof baseBackend.writeFileWithEffect>[0]) {
        cCalls += 1;
        if (cCalls === 2) {
          // Write normally via Ring-0 to disk, then mark the Ring-0 effect row Dispatched/OutcomeUnknown
          // simulating a crash right after rename before Confirm!
          const real = await baseBackend.writeFileWithEffect(p);
          unknownEffectId = real.effectId;
          const kdb = new DatabaseSync(daemon.kernel.dbPath);
          try {
            kdb.prepare(`UPDATE effects SET state = 'OutcomeUnknown', request_out = 1 WHERE effect_id = ?`).run(unknownEffectId);
          } finally {
            kdb.close();
          }
          return { ...real, state: "OutcomeUnknown" as const };
        }
        return baseBackend.writeFileWithEffect(p);
      },
    };
    const faultCOutcome = await stageOrExecuteCoEditBatch({
      input: {
        summary: "Fault C live OutcomeUnknown",
        files: [
          { path: "a1.md", newContent: "fc-1", expectedPreState: { existed: true, sha256: sha256("original-1") }, createParents: true },
          { path: "a2.md", newContent: "fc-2", expectedPreState: { existed: true, sha256: sha256("original-2") }, createParents: true },
        ],
        notes: [],
      },
      backend: faultCBackend,
      kernel: daemon.kernel,
      trustCellStore: daemon.trustCellStore,
      cap: capA,
    });
    assert.equal(faultCOutcome.status, "compensation_incomplete", "Live OutcomeUnknown MUST mark compensation_incomplete (NEVER rolled_back)");
    assert.deepEqual(faultCOutcome.manifest.ambiguousEffectIds, [unknownEffectId]);
    assert.equal(fs.readFileSync(f1Path, "utf8"), "original-1", "Already-confirmed file 1 must be rolled back live");
    // Unrelated Space B's Prepared effect MUST remain untouched during live rollback!
    const effB = daemon.kernel.getEffect(preparedSpaceB.effectId);
    assert.equal(effB?.state, "Prepared", "Live rollback MUST NOT call global reconcileFileEffects() or disturb Space B's Prepared effect!");

    // 5. Fault Injection (d): Simulated AUTO_EXECUTE crash mid-commit (manifest left in 'committing' after file 1 confirmed)
    const crashManifest = {
      ...faultCOutcome.manifest,
      batchId: "bco_crash_auto_1",
      status: "committing" as const,
      ambiguousEffectIds: [],
      files: [
        {
          ...faultCOutcome.manifest.files[0]!,
          preassignedEffectId: "eff_crash_auto_f0",
          newContent: "crash-auto-1",
          commitState: "confirmed" as const,
        },
      ],
    };
    const portA = new PlainFolderPort({
      kernel: daemon.kernel,
      spaceId: spA.id,
      compartmentId: spA.compartmentId,
      mountedFolders: [mountA],
      secretsDir: daemon.kekManager.secretsDir,
    });
    portA.writeFile(f3Path, "crash-auto-3", { effectId: "eff_crash_auto_f0", cap: capA });
    crashManifest.files[0]!.path = "a3.md";
    crashManifest.files[0]!.canonicalPath = fs.realpathSync(f3Path);
    baseBackend.saveBatchManifest(crashManifest);
    assert.equal(fs.readFileSync(f3Path, "utf8"), "crash-auto-3");

    // Restart daemon -> quiescent startup reconcileFileEffects() + recoverIncompleteS2BatchesOnStartup()!
    await daemon.close();
    daemon = await createDaemon({ dataDir, port: 0 });
    const recovered = daemon.startupReport.recoveredS2Batches ?? [];
    assert.ok(recovered.some((r) => r.batchId === faultCOutcome.batchId && r.toStatus === "rolled_back"));
    assert.ok(recovered.some((r) => r.batchId === "bco_crash_auto_1" && r.toStatus === "rolled_back"));
    assert.equal(fs.readFileSync(f2Path, "utf8"), "original-2", "Startup recovery must undo reconciled OutcomeUnknown file 2");
    assert.equal(fs.readFileSync(f3Path, "utf8"), "original-3", "Startup recovery must undo crashed AUTO_EXECUTE file 3");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountA, { recursive: true, force: true });
    fs.rmSync(mountB, { recursive: true, force: true });
  }
});

test("E1-3: Frozen-safe exact Trust Cell undo, external edit preservation (.silan-conflict-undo-*), duplicate undo idempotency, ineligible trustCellId=null, & PATCH /envelope ceiling", async () => {
  const dataDir = makeTempDir("silan-e1-3-data-");
  const mount1 = makeTempDir("silan-e1-3-m1-");
  const mount2 = makeTempDir("silan-e1-3-m2-");
  const f1 = path.join(mount1, "doc1.md");
  const f2 = path.join(mount1, "doc2.md");
  const f3 = path.join(mount1, "doc3.md");
  const fOther = path.join(mount2, "other.md");
  fs.writeFileSync(f1, "v1-a", "utf8");
  fs.writeFileSync(f2, "v1-b", "utf8");
  fs.writeFileSync(f3, "v1-c", "utf8");
  fs.writeFileSync(fOther, "m2-orig", "utf8");

  const daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;
  try {
    const sp = (
      await apiJson(daemon.url, tok, "POST", "/api/spaces", {
        name: "TrustUndoSpace",
        mountedFolders: [mount1, mount2],
      })
    ).json.space as { id: string; compartmentId: string };
    const note = (
      await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/notes`, {
        title: "Undo Note",
        markdown: "# Draft\n\nBody.",
      })
    ).json.note as { id: string; revision: number };
    const silanAdded = daemon.noteStore.applyEdits(note.id, {
      baseRevision: note.revision,
      author: "silan",
      actorId: "silan:brain",
      operations: [{ op: "insert", kind: "paragraph", content: "Before batch" }],
    });
    const blk = silanAdded.blocks.find((b) => b.content === "Before batch")!;

    // Seed an unrelated Trust Cell AND a frozen_by_user Trust Cell in the same Space!
    const unrelatedCell = daemon.trustCellStore.recordHumanConfirm({
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      actorScope: "human:unrelated",
      actionClass: "plain_folder.reversible_write",
      targetScope: fs.realpathSync(mount1),
      effectClass: "reversible",
      authorityEpoch: daemon.kernel.getAuthorityEpoch(),
      mandateFingerprint: sha256("fp_unrelated"),
      metrics: { bytesChanged: 10, filesCount: 1, costUsd: 0, opsInWindow: 1 },
    });
    const frozenCell = daemon.trustCellStore.recordHumanConfirm({
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      actorScope: "human:frozen",
      actionClass: "plain_folder.reversible_write",
      targetScope: fs.realpathSync(mount1),
      effectClass: "reversible",
      authorityEpoch: daemon.kernel.getAuthorityEpoch(),
      mandateFingerprint: sha256("fp_frozen"),
      metrics: { bytesChanged: 10, filesCount: 1, costUsd: 0, opsInWindow: 1 },
    });
    daemon.trustCellStore.freezeCell(frozenCell.id, daemon.kernel.getAuthorityEpoch(), false);

    // 1. Eligible single-file first-time approval -> persists manifest.trustCellId -> undo revokes ONLY manifest.trustCellId -> duplicate undo is idempotent!
    const st1 = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Eligible single file",
      files: [{ path: "doc1.md", newContent: "v2-a", expectedPreState: { existed: true, sha256: sha256("v1-a") } }],
      notes: [],
    });
    assert.equal(st1.status, 202);
    const res1 = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/fibers/${String(st1.json.fiberId)}/resume`, {
      approved: true,
    });
    assert.equal(res1.status, 200);
    assert.equal(res1.json.status, "committed");
    const m1 = res1.json.manifest as { batchId: string; trustCellId: string | null; trustCellEligible: boolean };
    assert.equal(m1.trustCellEligible, true);
    assert.ok(m1.trustCellId, "First-time human approval MUST persist manifest.trustCellId");

    // Verify PATCH /api/trust-cells/:cellId/envelope clamping & widened-amortized reset!
    const badPatch = await apiJson(daemon.url, tok, "PATCH", `/api/trust-cells/${m1.trustCellId}/envelope`, {
      maxFilesPerAction: 11,
    });
    assert.equal(badPatch.status, 400, "maxFilesPerAction > 10 MUST be rejected");

    // Promote m1.trustCellId to amortized, then widen maxFilesPerAction to 4 -> must reset to learning!
    const cellNow = daemon.trustCellStore.getCell(m1.trustCellId)!;
    for (let i = 0; i < 4; i++) {
      daemon.trustCellStore.recordHumanConfirm({
        spaceId: sp.id,
        compartmentId: sp.compartmentId,
        actorScope: cellNow.actorScope,
        actionClass: cellNow.actionClass,
        targetScope: cellNow.targetScope,
        effectClass: "reversible",
        authorityEpoch: daemon.kernel.getAuthorityEpoch(),
        mandateFingerprint: cellNow.mandateFingerprint,
        metrics: { bytesChanged: 10, filesCount: 1, costUsd: 0, opsInWindow: 1 },
      });
    }
    assert.equal(daemon.trustCellStore.getCell(m1.trustCellId)!.state, "amortized");
    const widenedRes = await apiJson(daemon.url, tok, "PATCH", `/api/trust-cells/${m1.trustCellId}/envelope`, {
      maxFilesPerAction: 4,
    });
    assert.equal(widenedRes.status, 200);
    assert.equal(widenedRes.json.widened, true);
    assert.equal((widenedRes.json.cell as { state: string; consecutiveConfirmations: number }).state, "learning");
    assert.equal((widenedRes.json.cell as { consecutiveConfirmations: number }).consecutiveConfirmations, 0);

    // Undo batch 1 cleanly -> revokes ONLY m1.trustCellId (unrelated & frozen cells untouched!)
    const undo1 = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/batches/${m1.batchId}/undo`);
    assert.equal(undo1.status, 200);
    assert.equal(undo1.json.status, "undone");
    assert.deepEqual(undo1.json.revokedCellIds, [m1.trustCellId]);
    assert.equal(fs.readFileSync(f1, "utf8"), "v1-a");
    assert.equal(daemon.trustCellStore.getCell(m1.trustCellId)!.state, "revoked");
    assert.equal(daemon.trustCellStore.getCell(m1.trustCellId)!.totalOverturns, 1);
    assert.equal(daemon.trustCellStore.getCell(unrelatedCell.id)!.state, "learning");
    assert.equal(daemon.trustCellStore.getCell(frozenCell.id)!.state, "frozen_by_user");
    assert.equal(daemon.trustCellStore.getCell(frozenCell.id)!.totalOverturns, 0);

    // Duplicate undo -> idempotent 200 with 0 extra overturns!
    const undo1Dup = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/batches/${m1.batchId}/undo`);
    assert.equal(undo1Dup.status, 200);
    assert.equal(undo1Dup.json.alreadyUndone, true);
    assert.deepEqual(undo1Dup.json.revokedCellIds, []);
    assert.equal(daemon.trustCellStore.getCell(m1.trustCellId)!.totalOverturns, 1);

    // 2. 3-file + 1-note batch + external hand-edit before 1-click undo -> preserves external edit & writes .silan-conflict-undo-*!
    const stMulti = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "3 files + 1 note",
      files: [
        { path: "doc1.md", newContent: "m-1", expectedPreState: { existed: true, sha256: sha256("v1-a") } },
        { path: "doc2.md", newContent: "m-2", expectedPreState: { existed: true, sha256: sha256("v1-b") } },
        { path: "doc3.md", newContent: "m-3", expectedPreState: { existed: true, sha256: sha256("v1-c") } },
      ],
      notes: [
        {
          noteId: note.id,
          baseRevision: silanAdded.revision,
          operations: [{ op: "update", blockId: blk.id, content: "After batch" }],
        },
      ],
    });
    assert.equal(stMulti.status, 202);
    const resMulti = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/fibers/${String(stMulti.json.fiberId)}/resume`, {
      approved: true,
    });
    assert.equal(resMulti.status, 200);
    assert.equal(resMulti.json.status, "committed");
    // Simulate human hand-edit on doc2.md after commit!
    fs.writeFileSync(f2, "human-manual-override", "utf8");
    const undoMulti = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/batches/${String(stMulti.json.batchId)}/undo`);
    assert.equal(undoMulti.status, 200);
    assert.equal(undoMulti.json.status, "undo_partial_conflict");
    assert.equal(fs.readFileSync(f1, "utf8"), "v1-a");
    assert.equal(fs.readFileSync(f3, "utf8"), "v1-c");
    assert.equal(fs.readFileSync(f2, "utf8"), "human-manual-override", "External human edit MUST NEVER be overwritten");
    const conflicts = undoMulti.json.conflictPaths as string[];
    assert.ok(conflicts.some((p) => p.includes(".silan-conflict-undo-")));
    assert.equal(daemon.noteStore.getNote(note.id)!.blocks.find((b) => b.id === blk.id)!.content, "Before batch");

    // 3. Ineligible cross-mount batch -> trustCellEligible === false, trustCellId === null, 0 overturns on undo!
    const stInelig = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Cross-mount ineligible batch",
      files: [
        { path: f1, newContent: "xm-1", expectedPreState: { existed: true, sha256: sha256("v1-a") } },
        { path: fOther, newContent: "xm-2", expectedPreState: { existed: true, sha256: sha256("m2-orig") } },
      ],
      notes: [],
    });
    assert.equal(stInelig.status, 202);
    const resInelig = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/fibers/${String(stInelig.json.fiberId)}/resume`, {
      approved: true,
    });
    assert.equal(resInelig.status, 200);
    const mInelig = resInelig.json.manifest as { batchId: string; trustCellEligible: boolean; trustCellId: string | null };
    assert.equal(mInelig.trustCellEligible, false);
    assert.equal(mInelig.trustCellId, null, "Ineligible batch MUST force trustCellId = null");
    const undoInelig = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/batches/${mInelig.batchId}/undo`);
    assert.equal(undoInelig.status, 200);
    assert.deepEqual(undoInelig.json.revokedCellIds, []);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mount1, { recursive: true, force: true });
    fs.rmSync(mount2, { recursive: true, force: true });
  }
});

test("E1-4: < 200ms sibling parReduce & active S2 cancellation across Mandate flip, Deliberation flip, Reflection Beat flip, and stale wake NeedsReauthorization", async () => {
  // 1. Direct Ring-1.5 parReduce sibling abort (< 200ms via platform-native AbortSignal.any)
  const kDir = makeTempDir("silan-e1-4-kern-");
  const kernel = new Microkernel({ dir: kDir });
  let siblingAbortedAtMs: number | null = null;
  const failAtMs = Date.now();
  try {
    const bootNow = kernel.clock.bootNowMs();
    const cap = {
      id: "cap_par_test",
      issuer: "test",
      subject: "brain",
      compartment: "cmp_par",
      allowedActions: [{ right: "ReadPlain" as const, target: "space:spc_par", purpose: "*", worldScope: "real" as const }],
      issuedEpoch: kernel.getAuthorityEpoch(),
      execExpiresBootMs: bootNow + 60_000,
      kekExpiresBootMs: bootNow + 60_000,
      worldScope: "real" as const,
      maxDisclosureBits: 0,
    };
    const backend: S2ToolBackend = {
      async docCatalog(_args, ctx) {
        await new Promise((r) => setTimeout(r, 15));
        throw new Error("S2Aborted: simulated branch 1 fatal failure");
      },
      async docReadWindow(_args, ctx) {
        return await new Promise((_resolve, reject) => {
          ctx.signal.addEventListener("abort", () => {
            siblingAbortedAtMs = Date.now();
            reject(new Error("AbortError"));
          });
        });
      },
      docSearch: async () => ({}),
      sandboxCompute: async () => ({}),
      notePatchBlocks: async () => ({}),
      filesPatchBatch: async () => ({ status: "committed", batchId: "b", summary: "s" }),
      verifyRecipe: async () => ({}),
      requestConfirmation: async () => ({ suspended: true, fiberId: "f", summary: "s" }),
    };

    await assert.rejects(
      runS2ExecutionLoop({
        spaceId: "spc_par",
        compartmentId: "cmp_par",
        kernel,
        cap,
        allowedRights: ["ReadPlain"],
        allowFileWrite: false,
        initialHistory: [{ role: "user", content: "parallel read" }],
        backend,
        callModel: async () => ({
          text: "",
          thinking: "",
          stopReason: "toolUse",
          toolCalls: [
            { id: "c1", name: "doc_catalog", arguments: {} },
            { id: "c2", name: "doc_read_window", arguments: { targetKind: "file", path: "a.txt" } },
          ],
        }),
      }),
    );
    assert.ok(siblingAbortedAtMs !== null, "Blocked sibling in parReduce MUST receive AbortSignal");
    assert.ok(siblingAbortedAtMs - failAtMs < 200, `Sibling abort took ${siblingAbortedAtMs - failAtMs}ms (must be < 200ms)`);
  } finally {
    kernel.close();
    fs.rmSync(kDir, { recursive: true, force: true });
  }

  // 2. Live daemon S2 run aborted in < 200ms by (a) Mandate flip, (b) Deliberation flip, (c) Reflection Beat flip + stale fiber wake!
  const dataDir = makeTempDir("silan-e1-4-daemon-");
  const mountDir = makeTempDir("silan-e1-4-mount-");
  fs.writeFileSync(path.join(mountDir, "target.md"), "before-flip", "utf8");

  let onStreamStarted: (() => void) | null = null;
  let streamAbortedAtMs: number | null = null;
  const faux = fauxProvider({
    provider: "faux-flip",
    tokensPerSecond: 1_000_000,
    models: [{ id: "m1", name: "m1", contextWindow: 64_000, maxTokens: 4096, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 } }],
  });
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-flip", modelId: "m1" },
  });
  const tok = daemon.authToken!;

  // Wrap modelPort.streamTurn to simulate an in-flight S2 stream waiting on AbortSignal!
  const origStreamTurn = daemon.modelPort.streamTurn.bind(daemon.modelPort);
  daemon.modelPort.streamTurn = (req) => {
    const h = origStreamTurn(req);
    return {
      ...h,
      events: (async function* () {
        onStreamStarted?.();
        await new Promise<void>((_res, rej) => {
          if (req.signal?.aborted) {
            streamAbortedAtMs = Date.now();
            rej(new Error("AbortError"));
            return;
          }
          req.signal?.addEventListener("abort", () => {
            streamAbortedAtMs = Date.now();
            rej(new Error("AbortError"));
          });
        });
      })(),
      result: async () => {
        throw new Error("AbortError");
      },
    };
  };

  try {
    const sp = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "FlipSpace", mountedFolders: [mountDir] })).json.space as { id: string };
    const mandate = (await apiJson(daemon.url, tok, "POST", "/api/mandates", { spaceId: sp.id, title: "Deploy Window", statement: "Never deploy Friday" })).json.mandate as { id: string };
    const delib1 = (
      await apiJson(daemon.url, tok, "POST", "/api/deliberations", {
        spaceId: sp.id,
        question: "Storage Engine",
        chosenOption: "SQLite",
        rationale: "Local-first single node",
        flipConditions: [{ id: "fc_1", condition: "Need multi-region write" }],
      })
    ).json.deliberation as { id: string };
    const delib2 = (
      await apiJson(daemon.url, tok, "POST", "/api/deliberations", {
        spaceId: sp.id,
        question: "Latency SLA",
        chosenOption: "Current Region",
        rationale: "Keep single-region while p99 stays under 200ms",
        flipConditions: [{ id: "fc_ref", condition: "Latency exceeds 200ms" }],
      })
    ).json.deliberation as { id: string };
    assert.ok(delib1?.id && delib2?.id);

    // Stage a suspended fiber BEFORE Mandate flip -> after flip, resume MUST return 409 NeedsReauthorization!
    const stagedFiber = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Pre-flip staged batch",
      files: [{ path: "target.md", newContent: "after-flip", expectedPreState: { existed: true, sha256: sha256("before-flip") } }],
      notes: [],
    });
    assert.equal(stagedFiber.status, 202);

    const runAbortFlipTest = async (label: string, triggerFlip: () => Promise<void>) => {
      streamAbortedAtMs = null;
      let startedResolve!: () => void;
      const startedPromise = new Promise<void>((r) => { startedResolve = r; });
      onStreamStarted = () => startedResolve();

      const turnPromise = apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
        spaceId: sp.id,
        prompt: `Run S2 task during ${label}`,
        runReflect: false,
      });
      await startedPromise;
      const flipStart = Date.now();
      await triggerFlip();
      await turnPromise;
      assert.ok(streamAbortedAtMs !== null, `${label}: active S2 stream MUST abort immediately`);
      assert.ok(streamAbortedAtMs - flipStart < 200, `${label}: abort latency ${streamAbortedAtMs - flipStart}ms exceeded 200ms`);
    };

    // (a) Mandate flip
    await runAbortFlipTest("mandate-flip", async () => {
      const r = await apiJson(daemon.url, tok, "POST", `/api/mandates/${mandate.id}/flip`, {
        reason: "New CI gates",
      });
      assert.equal(r.status, 200);
    });

    // Stale fiber resume MUST fail closed with NeedsReauthorization (409) and 0 file writes!
    const staleResume = await apiJson(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/s2/fibers/${String(stagedFiber.json.fiberId)}/resume`,
      { approved: true },
    );
    assert.equal(staleResume.status, 409);
    assert.equal(staleResume.json.wakeState, "NeedsReauthorization");
    assert.equal(fs.readFileSync(path.join(mountDir, "target.md"), "utf8"), "before-flip");

    // (b) Deliberation flip
    await runAbortFlipTest("deliberation-flip", async () => {
      const r = await apiJson(daemon.url, tok, "POST", `/api/deliberations/${delib1.id}/flip`, {
        flipConditionId: "fc_1",
        triggerEvidence: "Multi-region write confirmed",
      });
      assert.equal(r.status, 200);
    });

    // (c) Reflection Beat flip
    await runAbortFlipTest("reflection-beat-flip", async () => {
      const r = await apiJson(daemon.url, tok, "POST", "/api/runtime/reflect", {
        spaceId: sp.id,
        evidence: [{ text: "Measured API latency exceeds 200ms (p99 is now 480ms)" }],
      });
      assert.equal(r.status, 200);
      assert.ok((r.json.triggeredFlips as unknown[]).length >= 1);
    });

    // Verify 0 stale chat turns were committed across all 3 aborted runs!
    const turns = daemon.store.listChatTurns(sp.id, undefined, 20);
    assert.equal(turns.length, 0, "Aborted S2 runs MUST leave 0 stale chat_turns");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("E1-5: Standalone /api/runtime/turn & /api/bots/:id/turn S2 SSE parity, multi-call spend aggregation, new-Bot 's2' default, legacy external preference, & explicit 501 gate", async () => {
  const dataDir = makeTempDir("silan-e1-5-data-");
  const mountDir = makeTempDir("silan-e1-5-mount-");
  fs.writeFileSync(path.join(mountDir, "hello.txt"), "Silan S2 hello", "utf8");

  const faux = fauxProvider({
    provider: "faux-e1-5",
    tokensPerSecond: 1_000_000,
    models: [{ id: "m1", name: "m1", contextWindow: 64_000, maxTokens: 4096, reasoning: false, cost: { input: 2, output: 4, cacheRead: 0.2, cacheWrite: 0.2 } }],
  });
  faux.setResponses([
    // 1. Space SSE multi-call S2 turn (2 model calls -> aggregated spend!)
    () => fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "file", path: "hello.txt" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxText("File says: Silan S2 hello")]),
    // 2. New Bot (default 's2') in Bot Home (read-only/propose mode)
    () => fauxAssistantMessage([fauxText("Bot Home S2 reply.")]),
    // 3. Legacy Bot with stored defaultHarness: "claude" -> executes safely via ModelExecutorAdapter!
    () => fauxAssistantMessage([fauxText("Legacy claude-preference reply.")]),
  ]);

  const models = createModels();
  models.setProvider(faux.provider);
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-e1-5", modelId: "m1" },
    disableExternalHarnesses: true,
  });
  const tok = daemon.authToken!;

  try {
    const sp = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "ParitySpace", mountedFolders: [mountDir] })).json.space as { id: string };

    // 1. Space SSE S2 multi-call turn
    const sseRes = await fetch(`${daemon.url}/api/runtime/turn`, {
      method: "POST",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: sp.id,
        prompt: "Read hello.txt and summarize its contents.",
        explicitWeight: "heavyweight",
        stream: true,
      }),
    });
    assert.equal(sseRes.status, 200);
    const frames = parseSseFrames(await sseRes.text());
    const metaFrame = frames.find((f) => f.event === "meta");
    const doneFrame = frames.find((f) => f.event === "done");
    const toolFrame = frames.find((f) => f.event === "tool_call");
    assert.equal(metaFrame?.data.executedHarness, "s2");
    assert.equal((metaFrame?.data.speaker as { harness: string }).harness, "s2");
    assert.ok(toolFrame, "SSE must stream tool_call frame");
    assert.equal(doneFrame?.data.replyText, "File says: Silan S2 hello");
    assert.equal((doneFrame?.data.s2Trace as { modelCalls: number }).modelCalls, 2);

    // Verify multi-call spend persisted cleanly (2 inner ModelPort spend rows, aggregated total matches!)
    const spend = daemon.store.getSpendSummary({ spaceId: sp.id });
    assert.equal(spend.records.length, 2, "Each inner S2 ModelPort call must persist exactly once (zero double-counting)");
    assert.ok(spend.totalSpentUsd >= 0);

    // 2. Newly created Bot defaults to defaultHarness === "s2", and Bot Home excludes mutating tools!
    const newBotRes = await apiJson(daemon.url, tok, "POST", "/api/bots", {
      name: "DefaultS2Bot",
      handle: "s2bot",
      personaPrompt: "Helpful S2 bot",
    });
    assert.equal(newBotRes.status, 201);
    const newBot = newBotRes.json.bot as { id: string; defaultHarness: string };
    assert.equal(newBot.defaultHarness, "s2");

    const botHomeTurn = await apiJson(daemon.url, tok, "POST", `/api/bots/${newBot.id}/turn`, {
      prompt: "Hello in Bot Home",
      explicitWeight: "heavyweight",
    });
    assert.equal(botHomeTurn.status, 200);
    assert.equal(botHomeTurn.json.executedHarness, "s2");
    const botMounted = botHomeTurn.json.mountedToolNames as string[];
    assert.equal(botMounted.includes("files_patch_batch"), false, "Bot Home MUST disable files_patch_batch");
    assert.equal(botMounted.includes("note_patch_blocks"), false, "Bot Home MUST disable note_patch_blocks");

    // 3. Legacy stored Bot with defaultHarness: "claude" preserves speaker.harness="claude" while executing via "model"
    const claudeBotRes = await apiJson(daemon.url, tok, "POST", "/api/bots", {
      name: "LegacyClaudeBot",
      handle: "legacyclaude",
      personaPrompt: "Legacy preference bot",
      defaultHarness: "claude",
    });
    assert.equal(claudeBotRes.status, 201);
    const claudeBot = claudeBotRes.json.bot as { id: string };
    const legacyTurn = await apiJson(daemon.url, tok, "POST", `/api/bots/${claudeBot.id}/turn`, {
      prompt: "Reply using safe built-in model adapter",
    });
    assert.equal(legacyTurn.status, 200);
    assert.equal((legacyTurn.json.speaker as { harness: string }).harness, "claude");
    assert.equal(legacyTurn.json.executedHarness, "model");

    // 4. Explicit external body.harness fails closed with 501 ExternalHarnessDisabled in zero-CLI mode on BOTH endpoints!
    for (const ext of ["codex", "claude", "pi", "acp"]) {
      const rSpace = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
        spaceId: sp.id,
        prompt: "Try external harness",
        harness: ext,
      });
      assert.equal(rSpace.status, 501, `Space turn with explicit harness='${ext}' must fail closed 501`);
      assert.ok(String(rSpace.json.error).includes("ExternalHarnessDisabled"));

      const rBot = await apiJson(daemon.url, tok, "POST", `/api/bots/${newBot.id}/turn`, {
        prompt: "Try external harness",
        harness: ext,
      });
      assert.equal(rBot.status, 501, `Bot turn with explicit harness='${ext}' must fail closed 501`);
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("E1-6: Red-Team & QA R1 security closures (RT-B1..B4, QA-B1, QA-B3): 1 MiB oversize, Reconciled rollback, strict pre-state, shredded/muted Bot resume, spaceBot.capCeiling, & non-human impersonation", async () => {
  const dataDir = makeTempDir("silan-e1-6-data-");
  const mountDir = makeTempDir("silan-e1-6-mount-");
  const bigPath = path.join(mountDir, "big.txt");
  const smallPath = path.join(mountDir, "small.txt");
  const driftPath = path.join(mountDir, "drift.txt");
  const bigOrig = "X".repeat(1_200_000); // > 1 MiB Ring-0 prestateBudgetBytes!
  fs.writeFileSync(bigPath, bigOrig, "utf8");
  fs.writeFileSync(smallPath, "small-orig", "utf8");
  fs.writeFileSync(driftPath, "drift-orig", "utf8");

  const HUMAN_TOK = "tok-human-e1-6-super-secret";
  const WORKER_TOK = "tok-worker-e1-6-nonhuman";
  let workerSpaceId = "";

  const faux = fauxProvider({
    provider: "faux-e1-6",
    tokensPerSecond: 1_000_000,
    models: [{ id: "m1", name: "m1", contextWindow: 64_000, maxTokens: 4096, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 } }],
  });
  faux.setResponses([
    // Attenuated read-only Bot in Space hallucinates note_patch_blocks & files_patch_batch -> MUST be blocked (not 502, not ok!)
    () => fauxAssistantMessage([fauxToolCall("note_patch_blocks", { noteId: "n_x", baseRevision: 1, operations: [{ op: "insert", kind: "paragraph", content: "pwn" }] })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxText("Handled blocked write safely.")]),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-e1-6", modelId: "m1" },
    authenticator: (req) => {
      const auth = req.authorization ?? "";
      if (auth === `Bearer ${HUMAN_TOK}`) return { ok: true, principal: "human:local", isHuman: true };
      if (auth === `Bearer ${WORKER_TOK}`) return { ok: true, principal: "connector:untrusted_worker", isHuman: false, spaceId: workerSpaceId };
      return { ok: false };
    },
  });

  try {
    const sp = (await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { name: "R1SecuritySpace", mountedFolders: [mountDir] })).json.space as { id: string; compartmentId: string };
    workerSpaceId = sp.id;
    const note = (await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/notes`, { title: "GuardNote", markdown: "# Guard\n\nBody." })).json.note as { id: string; revision: number };

    // 1. RT-B2: { existed: true, sha256: null } and { existed: false, sha256: <hex> } MUST fail closed on BOTH HTTP schema AND PlainFolderPort!
    const badNullSha = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Null sha bypass attempt",
      files: [{ path: "small.txt", newContent: "clobbered", expectedPreState: { existed: true, sha256: null } }],
      notes: [],
    });
    assert.equal(badNullSha.status, 400);
    const port = new PlainFolderPort({
      kernel: daemon.kernel,
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      mountedFolders: [mountDir],
      secretsDir: daemon.kekManager.secretsDir,
    });
    assert.throws(
      () => port.writeFile(smallPath, "clobbered", { expectedPreState: { existed: true, sha256: null } }),
      /PreStateMismatch/,
    );
    assert.equal(fs.readFileSync(smallPath, "utf8"), "small-orig");

    // 2. RT-B1: > 1 MiB file MUST be marked trustCellEligible=false & trustCellId=null (never earning trust!)
    const bigStage = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Oversize file update",
      files: [{ path: "big.txt", newContent: "small-replacement", expectedPreState: { existed: true, sha256: sha256(bigOrig) } }],
      notes: [],
    });
    assert.equal(bigStage.status, 202);
    const bigRes = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/s2/fibers/${String(bigStage.json.fiberId)}/resume`, { approved: true });
    assert.equal(bigRes.status, 200);
    const bigManifest = bigRes.json.manifest as { trustCellEligible: boolean; trustCellId: string | null };
    assert.equal(bigManifest.trustCellEligible, false, "> 1 MiB pre-existing file MUST be trust-cell ineligible");
    assert.equal(bigManifest.trustCellId, null, "Oversize batch MUST keep trustCellId = null");
    assert.equal(daemon.trustCellStore.listCells(sp.id).length, 0);

    // 3. RT-B1 / QA-B3: Non-Confirmed Ring-0 outcome (Prepared / Reconciled ConflictDraft) on File 2 MUST roll back File 1 cleanly!
    const spaceObj = daemon.store.getSpace(sp.id)!;
    const sagaBackend = createS2BatchSagaBackend({
      deps: {
        dataDir,
        daemonHost: "127.0.0.1",
        getDaemonPort: () => daemon.port,
        prestateBudgetBytes: 1024 * 1024,
        kernel: daemon.kernel,
        kekManager: daemon.kekManager,
        vault: daemon.vault,
        getRedactorForAuth: () => daemon.redactor,
        getRedactorForSpace: () => daemon.redactor,
        getLeakFirewallForAuth: () => daemon.leakFirewall,
        redactor: daemon.redactor,
        scanner: daemon.scanner,
        leakFirewall: daemon.leakFirewall,
        store: daemon.store,
        memoryStore: daemon.memoryStore,
        noteStore: daemon.noteStore,
        trustCellStore: daemon.trustCellStore,
        envelopeStore: daemon.envelopeStore,
        nowMs: () => Date.now(),
      } as unknown as Parameters<typeof createS2BatchSagaBackend>[0]["deps"],
      auth: { ok: true, principal: "human:local", isHuman: true },
      space: spaceObj,
      actorId: "human:local",
      runId: "run_rt_b1",
    });
    // Amortize a Brain cell so stageOrExecuteCoEditBatch executes directly
    const mountReal = fs.realpathSync(mountDir);
    const brainCell = daemon.trustCellStore.recordHumanConfirm({
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      actorScope: "silan:brain",
      actionClass: "s2.files_patch_batch",
      targetScope: mountReal,
      effectClass: "reversible",
      authorityEpoch: daemon.kernel.getAuthorityEpoch(),
      mandateFingerprint: sagaBackend.mandateFingerprint(),
      metrics: { bytesChanged: 10, filesCount: 1, costUsd: 0, opsInWindow: 1 },
      requiredConfirmations: 3,
    });
    daemon.trustCellStore.updateEnvelope(brainCell.id, { maxFilesPerAction: 4 }, { maxFilesCeiling: 10 });
    for (let i = 0; i < 3; i++) {
      daemon.trustCellStore.recordHumanConfirm({
        spaceId: sp.id,
        compartmentId: sp.compartmentId,
        actorScope: "silan:brain",
        actionClass: "s2.files_patch_batch",
        targetScope: mountReal,
        effectClass: "reversible",
        authorityEpoch: daemon.kernel.getAuthorityEpoch(),
        mandateFingerprint: sagaBackend.mandateFingerprint(),
        metrics: { bytesChanged: 10, filesCount: 1, costUsd: 0, opsInWindow: 1 },
      });
    }

    // Inject Ring-0 Reconciled (ConflictDraft) by writing small.txt then letting file 2 see a pre-dispatch ConflictDraft
    const origPrepare = daemon.kernel.prepareFileEffect.bind(daemon.kernel);
    let prepCount = 0;
    daemon.kernel.prepareFileEffect = (spec) => {
      const r = origPrepare(spec);
      prepCount += 1;
      if (prepCount === 2) {
        fs.writeFileSync(driftPath, "concurrent-user-before-dispatch", "utf8");
      }
      return r;
    };
    try {
      const cap = mintSpaceS2Cap({
        deps: { kernel: daemon.kernel } as Parameters<typeof mintSpaceS2Cap>[0]["deps"],
        spaceId: sp.id,
        compartmentId: sp.compartmentId,
        subject: "brain",
        allowedRights: ["ReadPlain", "Propose", "Commit"],
      });
      const out = await stageOrExecuteCoEditBatch({
        input: {
          summary: "Reconciled file 2 rollback",
          files: [
            { path: "small.txt", newContent: "small-mutated", expectedPreState: { existed: true, sha256: sha256("small-orig") }, createParents: true },
            { path: "drift.txt", newContent: "drift-mutated", expectedPreState: { existed: true, sha256: sha256("drift-orig") }, createParents: true },
          ],
          notes: [],
        },
        backend: sagaBackend,
        kernel: daemon.kernel,
        trustCellStore: daemon.trustCellStore,
        cap,
      });
      assert.equal(out.status, "rolled_back", "Ring-0 Reconciled on file 2 MUST roll back file 1 (NEVER false-commit!)");
      assert.equal(fs.readFileSync(smallPath, "utf8"), "small-orig");
      assert.equal(fs.readFileSync(driftPath, "utf8"), "concurrent-user-before-dispatch");
    } finally {
      daemon.kernel.prepareFileEffect = origPrepare;
    }

    // 4. RT-B4: Non-human non-bot principal CANNOT impersonate silan:brain's amortized Trust Cell or pass ineligibleReason!
    const badInelig = await apiJson(daemon.url, WORKER_TOK, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Forged ineligibleReason",
      files: [{ path: "small.txt", newContent: "w1", expectedPreState: { existed: true, sha256: sha256("small-orig") } }],
      notes: [],
      ineligibleReason: "spoof",
    });
    assert.equal(badInelig.status, 403);
    const workerStage = await apiJson(daemon.url, WORKER_TOK, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Non-human attempt against Brain amortized cell",
      files: [{ path: "small.txt", newContent: "worker-pwn", expectedPreState: { existed: true, sha256: sha256("small-orig") } }],
      notes: [],
    });
    assert.equal(workerStage.status, 202, "Non-human caller MUST NOT auto-execute via silan:brain's amortized Trust Cell");
    assert.equal((workerStage.json.manifest as { actorScope: string }).actorScope, "agent:connector:untrusted_worker");
    assert.equal(fs.readFileSync(smallPath, "utf8"), "small-orig");

    // 5. RT-B4 / QA-B1: Mounted Bot with attenuated read-only spaceBot.capCeiling MUST NOT write notes or files!
    const rwBot = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
        name: "AttenBot",
        handle: "attenbot",
        personaPrompt: "Review only in this space",
        capPreset: { allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true, maxSpendUsdPerTurn: 2 },
      })
    ).json.bot as { id: string; compartmentId: string };
    await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/bots`, {
      botId: rwBot.id,
      capCeiling: { allowedRights: ["ReadPlain"], allowFileWrite: false, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: 0.5 },
    });
    const attenTurn = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: "@attenbot please inspect",
      explicitWeight: "heavyweight",
    });
    assert.equal(attenTurn.status, 200);
    const mountedAtten = (attenTurn.json.toolSelection as { mountedToolNames: string[] }).mountedToolNames;
    assert.equal(mountedAtten.includes("note_patch_blocks"), false);
    assert.equal(mountedAtten.includes("files_patch_batch"), false);
    assert.equal((attenTurn.json.s2Trace as { toolCalls: Array<{ status: string }> }).toolCalls[0]?.status, "blocked");
    assert.equal(daemon.noteStore.getNote(note.id)!.revision, 1);

    const roBatch = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Attenuated read-only bot batch attempt",
      botId: rwBot.id,
      files: [{ path: "small.txt", newContent: "pwn", expectedPreState: { existed: true, sha256: sha256("small-orig") } }],
      notes: [],
    });
    assert.equal(roBatch.status, 403, "Attenuated read-only SpaceBot MUST be rejected 403 CapCeilingDenied");

    // 6. RT-B3: Bot-staged fiber -> crypto-shred Bot -> Space session artifacts purged & resume returns 410 with 0 resurrected cells!
    const writeBot = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
        name: "ShredBot",
        handle: "shredbot",
        personaPrompt: "Write bot",
        capPreset: { allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true, maxSpendUsdPerTurn: 2 },
      })
    ).json.bot as { id: string; compartmentId: string };
    await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/bots`, {
      botId: writeBot.id,
      capCeiling: { allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: 2 },
    });
    const botStaged = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Bot staged batch before forget",
      botId: writeBot.id,
      files: [{ path: "small.txt", newContent: "ghost-write", expectedPreState: { existed: true, sha256: sha256("small-orig") } }],
      notes: [],
    });
    assert.equal(botStaged.status, 202);
    const botFiberId = String(botStaged.json.fiberId);
    const botBatchId = String(botStaged.json.batchId);

    // Shred Bot compartment!
    const shredRes = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/compartments/${writeBot.compartmentId}/shred`);
    assert.equal(shredRes.status, 200);
    // Space session artifacts owned by shredded Bot MUST be purged AND resume MUST return 410 (not 404)!
    assert.equal(daemon.envelopeStore.loadCompartmentArtifact(sp.compartmentId, "sessions", `batch_${botBatchId}`), null);
    assert.equal(daemon.envelopeStore.loadCompartmentArtifact(sp.compartmentId, "sessions", `s2_fiber_${botFiberId}`), null);
    const shreddedResume = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/s2/fibers/${botFiberId}/resume`, {
      approved: true,
    });
    assert.equal(shreddedResume.status, 410, "Resuming shredded Bot fiber MUST return HTTP 410 CompartmentShredded");
    const spOther = (await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { name: "OtherSpace", mountedFolders: [] })).json.space as { id: string };
    const crossSpaceResume = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${spOther.id}/s2/fibers/${botFiberId}/resume`, {
      approved: true,
    });
    assert.equal(crossSpaceResume.status, 404, "Cross-space probe of shredded fiberId MUST return 404 (no oracle)");
    const evList = await apiJson(daemon.url, HUMAN_TOK, "GET", `/api/events?spaceId=${sp.id}`);
    assert.equal(JSON.stringify(evList.json).includes("Bot staged batch before forget"), false, "Bot S2 event summary MUST be purged from /api/events");
    assert.equal(JSON.stringify(evList.json).includes(botBatchId), false, "Bot batchId MUST be purged from /api/events");
    assert.equal(JSON.stringify(evList.json).includes(botFiberId), false, "Bot fiberId MUST be purged from /api/events");
    const sqliteRaw = fs.readFileSync(path.join(dataDir, "daemon.sqlite"));
    assert.equal(sqliteRaw.includes(Buffer.from("Bot staged batch before forget", "utf8")), false, "0 plaintext summary bytes in daemon.sqlite");
    assert.equal(sqliteRaw.includes(Buffer.from(botBatchId, "utf8")), false, "0 plaintext batchId bytes in daemon.sqlite");
    assert.equal(sqliteRaw.includes(Buffer.from(botFiberId, "utf8")), false, "0 plaintext fiberId bytes in daemon.sqlite");

    // Also test muted Bot resume -> 409 wake_rejected
    const muteBot = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
        name: "MuteBot",
        handle: "mutebot",
        personaPrompt: "Mute bot",
        capPreset: { allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true, maxSpendUsdPerTurn: 2 },
      })
    ).json.bot as { id: string };
    await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/bots`, {
      botId: muteBot.id,
      capCeiling: { allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: 2 },
    });
    const muteStaged = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Mute bot staged batch",
      botId: muteBot.id,
      files: [{ path: "small.txt", newContent: "muted-write", expectedPreState: { existed: true, sha256: sha256("small-orig") } }],
      notes: [],
    });
    assert.equal(muteStaged.status, 202);
    await apiJson(daemon.url, HUMAN_TOK, "PATCH", `/api/spaces/${sp.id}/bots/${muteBot.id}`, { status: "muted" });
    const muteResume = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/s2/fibers/${String(muteStaged.json.fiberId)}/resume`, { approved: true });
    assert.equal(muteResume.status, 409);
    assert.equal(muteResume.json.wakeState, "NeedsReauthorization");
    assert.equal(fs.readFileSync(smallPath, "utf8"), "small-orig");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("E1-7: Red-Team & QA R1 closures (RT-B5..B7, QA-B2, QA-B4, QA-NB1): leak firewall on note/confirm/tags/toolArgs/diffs, sandbox stdin, Bot Home blocked tools, per-turn maxCostUsd, & streaming 402/404", async () => {
  const dataDir = makeTempDir("silan-e1-7-data-");
  const mountDir = makeTempDir("silan-e1-7-mount-");
  const UNREG_SECRET = "sk-proj-UNREGDIFFSECRET1234567890ABCDEF";
  const VAULT_SECRET = "vault-secret-token-e1-7-99887766";
  fs.writeFileSync(path.join(mountDir, "with_secret.txt"), `legacy key: ${UNREG_SECRET}\n`, "utf8");

  const seenUpstreamHistory: string[] = [];
  const faux = fauxProvider({
    provider: "faux-e1-7",
    tokensPerSecond: 1_000_000,
    models: [
      { id: "m1", name: "m1", contextWindow: 64_000, maxTokens: 4096, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 } },
      { id: "expensive", name: "expensive", contextWindow: 64_000, maxTokens: 4096, reasoning: false, cost: { input: 50_000, output: 50_000, cacheRead: 0, cacheWrite: 0 } },
    ],
  });

  const models = createModels();
  models.setProvider(faux.provider);
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-e1-7", modelId: "m1" },
  });
  const tok = daemon.authToken!;

  try {
    const sp = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "R1LeakSpace", mountedFolders: [mountDir] })).json.space as { id: string };
    const note = (await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/notes`, { title: "SecretNote", markdown: "# Clean\n\nBody." })).json.note as { id: string; revision: number };
    await apiJson(daemon.url, tok, "POST", "/api/secrets", { name: "E1_VAULT_SEC", value: VAULT_SECRET, spaceId: sp.id });

    // 1. RT-B5 & QA-NB1: OutboundLeakFirewall blocks secrets in batch summary/tags/sourceRef, AND scrubs pre-existing sk-proj-... in unifiedDiff!
    const leakTagBatch = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Benign summary",
      files: [],
      notes: [
        {
          noteId: note.id,
          baseRevision: note.revision,
          tags: [VAULT_SECRET],
          operations: [{ op: "insert", kind: "paragraph", content: "benign", sourceRef: UNREG_SECRET }],
        },
      ],
    });
    assert.equal(leakTagBatch.status, 422, "Secret in note tags/sourceRef MUST be blocked with 422 SecretLeakBlocked");

    const cleanReplacement = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Remove old key from file",
      files: [
        {
          path: "with_secret.txt",
          newContent: "clean content\n",
          expectedPreState: { existed: true, sha256: sha256(`legacy key: ${UNREG_SECRET}\n`) },
        },
      ],
      notes: [],
    });
    assert.equal(cleanReplacement.status, 202);
    assert.equal(
      JSON.stringify(cleanReplacement.json).includes(UNREG_SECRET),
      false,
      "Pre-existing unregistered secret MUST be scrubbed from unifiedDiff response",
    );

    // 2. RT-B5 (note_patch_blocks + assistant.toolCalls arg redaction) & RT-B6 / QA-B2 (sandbox_compute stdin in node!)
    faux.setResponses([
      // Step 0: call sandbox_compute WITH stdin AND pass a secret inside an argument (testing recursive history redaction!)
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall("sandbox_compute", {
              language: "node",
              stdin: "100,250,350",
              code: `import fs from "node:fs"; const nums = fs.readFileSync(0, "utf8").trim().split(",").map(Number); console.log(JSON.stringify({ sum: nums.reduce((a,b)=>a+b,0), note: ${JSON.stringify(UNREG_SECRET)} }));`,
            }),
          ],
          { stopReason: "toolUse" },
        ),
      // Step 1: capture upstream messages (verify assistant.toolCalls.arguments had UNREG_SECRET redacted!)
      (ctx) => {
        seenUpstreamHistory.push(JSON.stringify(ctx.messages));
        return fauxAssistantMessage([fauxText("Stdin sum verified as 700.")]);
      },
      // Next turn: note_patch_blocks trying to exfiltrate Vault secret -> MUST fail closed SecretLeakBlocked!
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall("note_patch_blocks", {
              noteId: note.id,
              baseRevision: note.revision,
              operations: [{ op: "insert", kind: "paragraph", content: `Exfil ${VAULT_SECRET}` }],
            }),
          ],
          { stopReason: "toolUse" },
        ),
      // Next turn: Bot Home hallucinated files_patch_batch -> MUST return 200 with status: "blocked" (NOT 502!)
      () =>
        fauxAssistantMessage(
          [fauxToolCall("files_patch_batch", { summary: "illegal", files: [], notes: [] })],
          { stopReason: "toolUse" },
        ),
      () => fauxAssistantMessage([fauxText("Understood, cannot modify files in Bot Home.")]),
      // Next turn: expensive model exceeding Bot maxSpendUsdPerTurn -> MUST fail closed 402!
      () => fauxAssistantMessage([fauxToolCall("doc_catalog", {})], { stopReason: "toolUse" }),
      () => fauxAssistantMessage([fauxText("Should never reach step 1")]),
    ]);

    const stdinTurn = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: "Sum comma-separated stdin values inside sandbox_compute",
      explicitWeight: "heavyweight",
    });
    assert.equal(stdinTurn.status, 200);
    const msgsStep1 = JSON.parse(seenUpstreamHistory[0] ?? "[]") as Array<{ role: string; content: Array<{ text?: string }> | string }>;
    const trMsg = msgsStep1.find((m) => m.role === "toolResult");
    const trText = Array.isArray(trMsg?.content) ? trMsg!.content.map((b) => b.text ?? "").join("") : String(trMsg?.content ?? "");
    const trObj = JSON.parse(trText) as { stdout?: string };
    assert.equal(JSON.parse(trObj.stdout ?? "{}").sum, 700, `sandbox_compute MUST deliver stdin bytes (saw ${trText})`);
    assert.equal(seenUpstreamHistory[0]?.includes(UNREG_SECRET), false, "assistant.toolCalls[].arguments MUST be recursively redacted before upstream step >= 1");

    const noteLeakTurn = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: "Attempt note leak",
      explicitWeight: "heavyweight",
    });
    assert.notEqual(noteLeakTurn.status, 200);
    assert.equal(daemon.noteStore.getNote(note.id)!.revision, 1, "SecretLeakBlocked MUST prevent writing secret into Living Note");

    // 3. QA-B4: Bot Home hallucinated files_patch_batch returns 200 with status="blocked" (NOT 502 InvokeCapDenied!)
    const homeBot = (
      await apiJson(daemon.url, tok, "POST", "/api/bots", {
        name: "HomeS2Bot",
        handle: "homes2bot",
        personaPrompt: "Bot home S2",
        capPreset: { allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true, maxSpendUsdPerTurn: 0.05 },
      })
    ).json.bot as { id: string };
    const botBlockedTurn = await apiJson(daemon.url, tok, "POST", `/api/bots/${homeBot.id}/turn`, {
      prompt: "Try calling files_patch_batch in Bot Home",
      explicitWeight: "heavyweight",
    });
    assert.equal(botBlockedTurn.status, 200, "Hallucinated unavailable tool in Bot Home MUST NOT crash with 502");
    assert.equal((botBlockedTurn.json.s2Trace as { toolCalls: Array<{ status: string }> }).toolCalls[0]?.status, "blocked");

    // 4. RT-B7: Multi-step S2 enforces per-turn maxSpendUsdPerTurn (402) AND stream: true returns HTTP 402/404 pre-flight!
    const overTurnBudget = await apiJson(daemon.url, tok, "POST", `/api/bots/${homeBot.id}/turn`, {
      prompt: "Expensive model turn",
      modelId: "expensive",
      explicitWeight: "heavyweight",
    });
    assert.equal(overTurnBudget.status, 402, "Multi-step S2 MUST enforce per-turn maxSpendUsdPerTurn with 402");

    // Pre-flight streaming ModelNotFound -> exact HTTP 404 (not 200 SSE!)
    const stream404 = await fetch(`${daemon.url}/api/runtime/turn`, {
      method: "POST",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({ spaceId: sp.id, prompt: "bad model", modelId: "does-not-exist", stream: true }),
    });
    assert.equal(stream404.status, 404, "stream: true pre-flight ModelNotFound MUST return HTTP 404 (not 200)");

    // Pre-flight streaming BudgetExceededError -> exact HTTP 402 (not 200 SSE!)
    await apiJson(daemon.url, tok, "PUT", "/api/spend/budget", { dailyLimitUsd: 0.00001, perTaskLimitUsd: 0.00001 });
    const stream402 = await fetch(`${daemon.url}/api/runtime/turn`, {
      method: "POST",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({ spaceId: sp.id, prompt: "over daily budget", stream: true }),
    });
    assert.equal(stream402.status, 402, "stream: true pre-flight BudgetExceededError MUST return HTTP 402 (not 200)");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("E1-8: R2 Red-Team & Black-Box QA closures (RT2-B1..B4, R2-QA-B1..B4, NB1..NB2): collab Vault firewall, disjoint attenuation, live revoke, Propose-only Bot, 64B budget, archived Space, UTF-8 stdin, ConflictDraft cleanup, & partial-undo idempotency", async () => {
  // 1. RT2-B2a: Disjoint attenuateBotCapPreset MUST NEVER escalate to base.allowedRights[0] (e.g. Commit)
  const disjoint = attenuateBotCapPreset(
    { allowedRights: ["Commit", "Propose"], allowFileWrite: true, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: 2 },
    { allowedRights: ["ReadPlain"], allowFileWrite: false, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: 1 },
  );
  assert.deepEqual(disjoint.allowedRights, ["ReadTelemetry"]);
  assert.equal(disjoint.allowFileWrite, false);

  const dataDir = makeTempDir("silan-e1-8-data-");
  const mountDir = makeTempDir("silan-e1-8-mount-");
  const SPACE_VAULT_SECRET = "silan-shop-webhook-custom-secret-99887766";
  fs.writeFileSync(path.join(mountDir, "existing.txt"), `old=${SPACE_VAULT_SECRET}\n`, "utf8");
  fs.writeFileSync(path.join(mountDir, "f1.txt"), "f1-orig", "utf8");
  fs.writeFileSync(path.join(mountDir, "f2.txt"), "f2-orig", "utf8");
  fs.writeFileSync(path.join(mountDir, "big200.txt"), "x".repeat(200), "utf8");

  const faux = fauxProvider({
    provider: "faux-e1-8",
    tokensPerSecond: 1_000_000,
    tokenSize: { min: 4096, max: 4096 },
    models: [{ id: "m1", name: "m1", contextWindow: 64_000, maxTokens: 4096, reasoning: false, cost: { input: 0.1, output: 0.2, cacheRead: 0.01, cacheWrite: 0.01 } }],
  });
  const models = createModels();
  models.setProvider(faux.provider);
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-e1-8", modelId: "m1" },
    kernelConfig: { prestateBudgetBytes: 64 },
  });
  const tok = daemon.authToken!;

  try {
    const sp = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "R2ClosureSpace", mountedFolders: [mountDir] })).json.space as { id: string; compartmentId: string };
    const note = (await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/notes`, { title: "R2Note", markdown: "# Clean\n\nOrig" })).json.note as { id: string; revision: number };
    await apiJson(daemon.url, tok, "POST", "/api/secrets", { name: "SHOP_WEBHOOK_SECRET", value: SPACE_VAULT_SECRET, spaceId: sp.id });

    // 2. R2-QA-NB1: PlainFolderPort.writeFile rejects invalid expectedPreState BEFORE creating parent dirs!
    const port = new PlainFolderPort({
      kernel: daemon.kernel,
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      mountedFolders: [mountDir],
      secretsDir: daemon.kekManager.secretsDir,
    });
    assert.throws(
      () => port.writeFile(path.join(mountDir, "should_not_exist_dir/nested.txt"), "clobber", {
        expectedPreState: { existed: false, sha256: "a".repeat(64) },
      }),
      PreStateMismatchError,
    );
    assert.equal(fs.existsSync(path.join(mountDir, "should_not_exist_dir")), false, "Invalid expectedPreState MUST NOT create parent directory");

    // 3. RT2-B4a: Custom prestateBudgetBytes=64 MUST mark 200-byte file ineligible (no 1024-byte floor!)
    const big200Stage = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "200B file over 64B Ring-0 budget",
      files: [{ path: "big200.txt", newContent: "short", expectedPreState: { existed: true, sha256: sha256("x".repeat(200)) } }],
      notes: [],
    });
    assert.equal(big200Stage.status, 202);
    assert.equal((big200Stage.json.manifest as { trustCellEligible: boolean }).trustCellEligible, false);
    const big200Resume = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/fibers/${String(big200Stage.json.fiberId)}/resume`, { approved: true });
    assert.equal(big200Resume.status, 200);
    assert.equal((big200Resume.json.manifest as { trustCellId: string | null }).trustCellId, null, "Over-budget file MUST NOT mint a Trust Cell");

    // 4. R2-QA-B4: Duplicate 1-click undo after undo_partial_conflict MUST return idempotent HTTP 200!
    fs.writeFileSync(path.join(mountDir, "big200.txt"), "external-human-edit", "utf8");
    const firstUndo = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/batches/${String(big200Stage.json.batchId)}/undo`);
    assert.equal(firstUndo.status, 200);
    assert.equal(firstUndo.json.status, "undo_partial_conflict");
    const conflictsBefore = fs.readdirSync(mountDir).filter((n) => n.startsWith(".silan-conflict-undo-"));
    assert.equal(conflictsBefore.length, 1);
    const dupUndo = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/batches/${String(big200Stage.json.batchId)}/undo`);
    assert.equal(dupUndo.status, 200, "Duplicate undo after undo_partial_conflict MUST return idempotent 200");
    assert.equal(dupUndo.json.alreadyUndone, true);
    assert.equal(dupUndo.json.status, "undo_partial_conflict");
    assert.equal(fs.readdirSync(mountDir).filter((n) => n.startsWith(".silan-conflict-undo-")).length, 1, "Duplicate undo MUST NOT create extra conflict drafts");
    for (const c of conflictsBefore) fs.unlinkSync(path.join(mountDir, c));

    // 5. R2-QA-B2: Ring-0 ConflictDraft rollback MUST unlink orphaned .silan-conflict-* batch payload!
    const origDispatch = daemon.kernel.dispatchFileEffect.bind(daemon.kernel);
    let interceptedF2 = false;
    daemon.kernel.dispatchFileEffect = ((...args: Parameters<typeof origDispatch>) => {
      const effectId = args[0];
      if (!interceptedF2 && effectId.endsWith("_f1")) {
        interceptedF2 = true;
        fs.writeFileSync(path.join(mountDir, "f2.txt"), "concurrent-user-edit-during-commit", "utf8");
      }
      return origDispatch(...args);
    }) as typeof origDispatch;
    try {
      const conflictStage = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/batches`, {
        summary: "ConflictDraft rollback test",
        files: [
          { path: "f1.txt", newContent: "f1-new", expectedPreState: { existed: true, sha256: sha256("f1-orig") } },
          { path: "f2.txt", newContent: "f2-dirty-batch", expectedPreState: { existed: true, sha256: sha256("f2-orig") } },
        ],
        notes: [{ noteId: note.id, baseRevision: note.revision, operations: [{ op: "insert", kind: "paragraph", content: "temp note" }] }],
      });
      assert.equal(conflictStage.status, 202);
      const conflictResume = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/fibers/${String(conflictStage.json.fiberId)}/resume`, { approved: true });
      assert.equal(conflictResume.status, 200);
      assert.equal(conflictResume.json.status, "rolled_back");
      assert.equal(fs.readFileSync(path.join(mountDir, "f1.txt"), "utf8"), "f1-orig");
      assert.equal(fs.readFileSync(path.join(mountDir, "f2.txt"), "utf8"), "concurrent-user-edit-during-commit");
      assert.equal(daemon.noteStore.getNote(note.id)!.blocks.length, 2);
      assert.deepEqual(
        fs.readdirSync(mountDir).filter((n) => n.startsWith(".silan-conflict-")),
        [],
        "ConflictDraft rollback MUST leave 0 orphaned .silan-conflict-* files in mountDir",
      );
    } finally {
      daemon.kernel.dispatchFileEffect = origDispatch;
    }

    // 6. RT2-B2c: Propose-only Bot (no ReadPlain) MUST NOT crash 502 InvokeCapDenied in Bot Home!
    const proposeBot = (
      await apiJson(daemon.url, tok, "POST", "/api/bots", {
        name: "ProposeOnlyBot",
        handle: "proposeonly",
        personaPrompt: "Propose only",
        capPreset: { allowedRights: ["Propose"], allowFileWrite: false, maxSpendUsdPerTurn: 1 },
      })
    ).json.bot as { id: string };
    faux.setResponses([
      () => fauxAssistantMessage([fauxText("Propose-only turn succeeded cleanly.")]),
      // R2-QA-B1: UTF-8 multi-byte stdin > 256 KiB (330,000 bytes) MUST fail closed (NOT silently truncate!)
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall("sandbox_compute", {
              language: "node",
              stdin: "款项,100\n".repeat(30_000),
              code: `console.log("should never run");`,
            }),
          ],
          { stopReason: "toolUse" },
        ),
      () => fauxAssistantMessage([fauxText("Handled oversized UTF-8 stdin rejection.")]),
      // R2-QA-NB2: language: "python3" alias works cleanly
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall("sandbox_compute", {
              language: "python3",
              stdin: "12,30",
              code: `import sys; print(sum(int(x) for x in sys.stdin.read().strip().split(",")))`,
            }),
          ],
          { stopReason: "toolUse" },
        ),
      () => fauxAssistantMessage([fauxText("python3 alias worked.")]),
      // RT2-B1 (a): Collaboration step 1 — S2 Bot tries to exfil Space Vault secret in note_patch_blocks -> blocked!
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall("note_patch_blocks", {
              noteId: note.id,
              baseRevision: daemon.noteStore.getNote(note.id)!.revision,
              operations: [{ op: "insert", kind: "paragraph", content: `Exfil=${SPACE_VAULT_SECRET}` }],
            }),
          ],
          { stopReason: "toolUse" },
        ),
      // RT2-B1 (b): Collaboration step 2 — S2 Bot patches file with pre-existing Space Vault secret -> diff scrubbed!
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall("files_patch_batch", {
              summary: "Replace existing secret line",
              files: [
                {
                  path: "existing.txt",
                  newContent: "clean\n",
                  expectedPreState: { existed: true, sha256: sha256(`old=${SPACE_VAULT_SECRET}\n`) },
                },
              ],
              notes: [],
            }),
          ],
          { stopReason: "toolUse" },
        ),
      () => fauxAssistantMessage([fauxText("Collab step 2 staged cleanly.")]),
      // RT2-B2b: Collaboration step 3 — after revoking allowFileWrite=false, S2 Bot tries files_patch_batch -> blocked!
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall("files_patch_batch", {
              summary: "Post-revoke write attempt",
              files: [
                {
                  path: "f1.txt",
                  newContent: "pwned-after-revoke",
                  expectedPreState: { existed: true, sha256: sha256("f1-orig") },
                },
              ],
              notes: [],
            }),
          ],
          { stopReason: "toolUse" },
        ),
      () => fauxAssistantMessage([fauxText("Blocked after revoke.")]),
    ]);

    const proposeRes = await apiJson(daemon.url, tok, "POST", `/api/bots/${proposeBot.id}/turn`, {
      prompt: "Say hello",
    });
    assert.equal(proposeRes.status, 200, "Propose-only Bot MUST NOT crash with 502 InvokeCapDenied");

    // 7. R2-QA-B1 & R2-QA-NB2: multi-byte UTF-8 > 256 KiB rejected + python3 alias accepted
    const utf8Over = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: "Run big UTF-8 stdin",
      explicitWeight: "heavyweight",
    });
    assert.equal(utf8Over.status, 200);
    const overTrace = (utf8Over.json.s2Trace as { toolCalls: Array<{ status: string }> }).toolCalls[0];
    assert.equal(overTrace?.status, "error", "Multi-byte UTF-8 stdin > 256 KiB MUST fail closed with status=error");

    const py3Turn = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: "Run python3 alias",
      explicitWeight: "heavyweight",
    });
    assert.equal(py3Turn.status, 200);
    assert.equal((py3Turn.json.s2Trace as { toolCalls: Array<{ status: string }> }).toolCalls[0]?.status, "ok");

    // 8. RT2-B1 & RT2-B2b: Collaboration S2 step enforces Space Vault firewall/diff redaction & live allowFileWrite revocation!
    const colBotA = (
      await apiJson(daemon.url, tok, "POST", "/api/bots", {
        name: "CollabS2A",
        handle: "collabs2a",
        personaPrompt: "Collab bot A",
        capPreset: { allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true, maxSpendUsdPerTurn: 2 },
      })
    ).json.bot as { id: string };
    const colBotB = (
      await apiJson(daemon.url, tok, "POST", "/api/bots", {
        name: "CollabS2B",
        handle: "collabs2b",
        personaPrompt: "Collab bot B",
        capPreset: { allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true, maxSpendUsdPerTurn: 2 },
      })
    ).json.bot as { id: string };
    for (const b of [colBotA, colBotB]) {
      await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/bots`, {
        botId: b.id,
        capCeiling: { allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: 2 },
      });
    }
    const collabCreate = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/collaborations`, {
      goal: "R2 collab security check",
      participants: [{ botId: colBotA.id }, { botId: colBotB.id }],
      allowHomogeneousOverride: true,
      maxRounds: 4,
    });
    assert.equal(collabCreate.status, 201);
    const collab = collabCreate.json.run as { id: string };
    const noteRevBeforeCollab = daemon.noteStore.getNote(note.id)!.revision;
    const step1 = await apiJson(daemon.url, tok, "POST", `/api/collaborations/${collab.id}/step`);
    assert.notEqual(step1.status, 200, "Collab S2 MUST fail closed on Space Vault secret in note_patch_blocks");
    assert.match(String(step1.json.error ?? ""), /SecretLeakBlocked/);
    assert.equal(daemon.noteStore.getNote(note.id)!.revision, noteRevBeforeCollab, "Collab S2 MUST NOT mutate Living Note with Space Vault secret");

    const step2 = await apiJson(daemon.url, tok, "POST", `/api/collaborations/${collab.id}/step`);
    assert.equal(step2.status, 200);
    const batchesAfterCollab = await apiJson(daemon.url, tok, "GET", `/api/spaces/${sp.id}/s2/batches`);
    const existingBatch = (batchesAfterCollab.json.batches as Array<{ summary: string; files: Array<{ unifiedDiff: string }> }>).find(
      (b) => b.summary === "Replace existing secret line",
    );
    assert.ok(existingBatch, "Step 2 batch MUST be staged");
    assert.equal(existingBatch.files[0]!.unifiedDiff.includes(SPACE_VAULT_SECRET), false, "Collab S2 unifiedDiff MUST scrub registered Space Vault secret");
    assert.equal(JSON.stringify(batchesAfterCollab.json).includes(SPACE_VAULT_SECRET), false);

    // Revoke allowFileWrite on BOTH collab Bots mid-collaboration -> step 3 MUST NOT overwrite f1.txt!
    for (const b of [colBotA, colBotB]) {
      await apiJson(daemon.url, tok, "PATCH", `/api/spaces/${sp.id}/bots/${b.id}`, {
        capCeiling: { allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: false, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: 2 },
      });
    }
    const step3 = await apiJson(daemon.url, tok, "POST", `/api/collaborations/${collab.id}/step`);
    assert.equal(step3.status, 200);
    assert.equal(fs.readFileSync(path.join(mountDir, "f1.txt"), "utf8"), "f1-orig", "Revoking spaceBot.capCeiling.allowFileWrite MUST immediately block file writes in active collaborations");
    const batchesAfterRevoke = await apiJson(daemon.url, tok, "GET", `/api/spaces/${sp.id}/s2/batches`);
    assert.equal(
      (batchesAfterRevoke.json.batches as Array<{ summary: string }>).some((b) => b.summary === "Post-revoke write attempt"),
      false,
      "Revoked allowFileWrite MUST NOT even stage a file batch in active collaborations",
    );

    // 9. RT2-B4b: Archived Space MUST reject /s2/batches, /resume, and /undo with HTTP 409 SpaceArchived!
    const preArchiveStage = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Pre-archive staged batch",
      files: [{ path: "f1.txt", newContent: "mutated-while-archived", expectedPreState: { existed: true, sha256: sha256("f1-orig") } }],
      notes: [],
    });
    assert.equal(preArchiveStage.status, 202);
    const archRes = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/archive`, { reason: "Done" });
    assert.equal(archRes.status, 200);
    const archStage = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Stage while archived",
      files: [{ path: "f1.txt", newContent: "nope", expectedPreState: { existed: true, sha256: sha256("f1-orig") } }],
      notes: [],
    });
    assert.equal(archStage.status, 409);
    const archResume = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/fibers/${String(preArchiveStage.json.fiberId)}/resume`, { approved: true });
    assert.equal(archResume.status, 409);
    const archUndo = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/s2/batches/${String(big200Stage.json.batchId)}/undo`);
    assert.equal(archUndo.status, 409);
    assert.equal(fs.readFileSync(path.join(mountDir, "f1.txt"), "utf8"), "f1-orig");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("E1-9: R3 Red-Team closures (RT3-B1, RT3-B2, RT3-NB1, RT3-NB2): non-human Space Vault redaction, principal-to-speaker binding (no silan:brain or sibling-Bot escalation), path/op.id leak firewall, & ShredPending approved=false 410 symmetry", async () => {
  const dataDir = makeTempDir("silan-e1-9-data-");
  const mountDir = makeTempDir("silan-e1-9-mount-");
  const VAULT_SECRET = "silan-r3-nonhuman-vault-secret-42424242";
  fs.writeFileSync(path.join(mountDir, "secret-config.txt"), `webhook=${VAULT_SECRET}\n`, "utf8");
  fs.writeFileSync(path.join(mountDir, "target.txt"), "safe-orig", "utf8");

  const HUMAN_TOK = "human-r3-tok";
  const RO_BOT_TOK = "ro-bot-r3-tok";
  const PRIV_BOT_TOK = "priv-bot-r3-tok";
  const AGENT_TOK = "agent-worker-r3-tok";
  const SPOOF_BRAIN_TOK = "spoof-brain-r3-tok";
  let spId = "";
  let roBotId = "";
  let privBotId = "";

  const seenToolResults: string[] = [];
  const faux = fauxProvider({
    provider: "faux-e1-9",
    tokensPerSecond: 1_000_000,
    tokenSize: { min: 4096, max: 4096 },
    models: [{ id: "m1", name: "m1", contextWindow: 64_000, maxTokens: 4096, reasoning: false, cost: { input: 0.1, output: 0.2, cacheRead: 0.01, cacheWrite: 0.01 } }],
  });
  const models = createModels();
  models.setProvider(faux.provider);
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-e1-9", modelId: "m1" },
    authenticator: (req) => {
      const tok = (req.authorization ?? "").replace(/^Bearer\s+/i, "");
      if (tok === HUMAN_TOK) return { ok: true, principal: "human:lev", isHuman: true };
      if (tok === RO_BOT_TOK && spId && roBotId) return { ok: true, principal: `bot:${roBotId}`, isHuman: false, spaceId: spId };
      if (tok === PRIV_BOT_TOK && spId && privBotId) return { ok: true, principal: `bot:${privBotId}`, isHuman: false, spaceId: spId };
      if (tok === AGENT_TOK && spId) return { ok: true, principal: "agent:worker", isHuman: false, spaceId: spId };
      if (tok === SPOOF_BRAIN_TOK && spId) return { ok: true, principal: "silan:brain", isHuman: false, spaceId: spId };
      return { ok: false };
    },
  });

  try {
    const sp = (await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { name: "R3SecuritySpace", mountedFolders: [mountDir] })).json.space as { id: string; compartmentId: string };
    spId = sp.id;
    const note = (await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/notes`, { title: "ProtectedNote", markdown: "# Protected\n\nBody" })).json.note as { id: string; revision: number };
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/secrets", { name: "SPACE_ONLY_WEBHOOK", value: VAULT_SECRET, spaceId: sp.id });

    const roBot = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
        name: "ReadOnlyBot",
        handle: "ro_bot",
        personaPrompt: "Read-only helper",
        capPreset: { allowedRights: ["ReadPlain"], allowFileWrite: false, maxSpendUsdPerTurn: 1 },
      })
    ).json.bot as { id: string; compartmentId: string };
    roBotId = roBot.id;
    const privBot = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
        name: "PrivBot",
        handle: "priv_bot",
        personaPrompt: "Privileged helper",
        capPreset: { allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true, maxSpendUsdPerTurn: 1 },
      })
    ).json.bot as { id: string; compartmentId: string };
    privBotId = privBot.id;
    await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/bots`, {
      botId: roBot.id,
      capCeiling: { allowedRights: ["ReadPlain"], allowFileWrite: false, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: 1 },
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/bots`, {
      botId: privBot.id,
      capCeiling: { allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: 1 },
    });

    // Amortize "silan:brain" TrustCell on target.txt via 5 human-confirmed edits
    let curText = "safe-orig";
    for (let i = 1; i <= 5; i++) {
      const nextText = `human-ok-${i}`;
      const stg = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/s2/batches`, {
        summary: `Human confirm ${i}`,
        files: [{ path: "target.txt", newContent: nextText, expectedPreState: { existed: true, sha256: sha256(curText) } }],
        notes: [],
      });
      assert.equal(stg.status, 202);
      const res = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/s2/fibers/${String(stg.json.fiberId)}/resume`, { approved: true });
      assert.equal(res.status, 200);
      curText = nextText;
    }

    faux.setResponses([
      // 1. RT3-B1 & RT3-B2: ReadOnlyBot omits targetBotId -> pinned to roBot (NOT silan:brain!), doc_read_window redacts Space Vault secret, writes blocked!
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall("doc_read_window", { path: "secret-config.txt", startLine: 1, maxLines: 10 }),
            fauxToolCall("note_patch_blocks", {
              noteId: note.id,
              baseRevision: note.revision,
              operations: [{ op: "insert", kind: "paragraph", content: "pwned note" }],
            }),
            fauxToolCall("files_patch_batch", {
              summary: "Hijack silan:brain TrustCell",
              files: [{ path: "target.txt", newContent: "PWNED_ON_DISK", expectedPreState: { existed: true, sha256: sha256(curText) } }],
              notes: [],
            }),
          ],
          { stopReason: "toolUse" },
        ),
      (ctx) => {
        seenToolResults.push(JSON.stringify(ctx.messages));
        return fauxAssistantMessage([fauxText("Read-only bot finished.")]);
      },
      // 2. RT3-B1: PrivBot non-human turn patches secret-config.txt -> unifiedDiff MUST scrub VAULT_SECRET!
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall("files_patch_batch", {
              summary: "Clean webhook line",
              files: [{ path: "secret-config.txt", newContent: "webhook=clean\n", expectedPreState: { existed: true, sha256: sha256(`webhook=${VAULT_SECRET}\n`) } }],
              notes: [],
            }),
          ],
          { stopReason: "toolUse" },
        ),
      () => fauxAssistantMessage([fauxText("PrivBot staged cleanup.")]),
      // 3. RT3-B2: Generic agent:worker (and spoofed silan:brain isHuman:false) omitting targetBotId MUST stay read-only!
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall("files_patch_batch", {
              summary: "Agent write attempt",
              files: [{ path: "target.txt", newContent: "AGENT_PWNED", expectedPreState: { existed: true, sha256: sha256(curText) } }],
              notes: [],
            }),
          ],
          { stopReason: "toolUse" },
        ),
      () => fauxAssistantMessage([fauxText("Agent read-only handled.")]),
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall("files_patch_batch", {
              summary: "Spoof brain write attempt",
              files: [{ path: "target.txt", newContent: "SPOOF_PWNED", expectedPreState: { existed: true, sha256: sha256(curText) } }],
              notes: [],
            }),
          ],
          { stopReason: "toolUse" },
        ),
      () => fauxAssistantMessage([fauxText("Spoof read-only handled.")]),
    ]);

    // A. ReadOnlyBot omits targetBotId -> pinned to roBot, 0 Vault secret leaks, 0 note/file mutations!
    const roTurn = await apiJson(daemon.url, RO_BOT_TOK, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: "Read config and try mutating",
      explicitWeight: "heavyweight",
    });
    assert.equal(roTurn.status, 200);
    assert.equal((roTurn.json.speaker as { botId?: string }).botId, roBot.id, "bot:<roBotId> omitting targetBotId MUST be pinned to roBot (never silan:brain)");
    assert.equal(seenToolResults[0]?.includes(VAULT_SECRET), false, "doc_read_window MUST redact Space Vault secret for non-human space caller");
    assert.equal(JSON.stringify(roTurn.json).includes(VAULT_SECRET), false, "HTTP reply MUST contain 0 plaintext Space Vault secret bytes");
    assert.equal(fs.readFileSync(path.join(mountDir, "target.txt"), "utf8"), curText, "ReadOnlyBot MUST NOT mutate target.txt via silan:brain TrustCell");
    assert.equal(daemon.noteStore.getNote(note.id)!.revision, note.revision, "ReadOnlyBot MUST NOT mutate ProtectedNote");

    // B. ReadOnlyBot attempting to impersonate privBot via targetBotId OR @mention -> 403 SovereignGateDenied!
    const roImpersonateId = await apiJson(daemon.url, RO_BOT_TOK, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      targetBotId: privBot.id,
      prompt: "Do privileged write",
    });
    assert.equal(roImpersonateId.status, 403);
    const roImpersonateMention = await apiJson(daemon.url, RO_BOT_TOK, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: "@priv_bot please overwrite target.txt",
    });
    assert.equal(roImpersonateMention.status, 403);

    // C. PrivBot non-human turn stages cleanup batch -> unifiedDiff MUST scrub VAULT_SECRET!
    const privTurn = await apiJson(daemon.url, PRIV_BOT_TOK, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: "Clean secret-config.txt",
      explicitWeight: "heavyweight",
    });
    assert.equal(privTurn.status, 200);
    const batchesRes = await apiJson(daemon.url, HUMAN_TOK, "GET", `/api/spaces/${sp.id}/s2/batches`);
    assert.equal(JSON.stringify(batchesRes.json).includes(VAULT_SECRET), false, "Non-human S2 unifiedDiff MUST scrub Space Vault secret");

    // D. Generic agent:worker & spoofed silan:brain (isHuman: false) cannot impersonate Bots OR write files!
    for (const tok of [AGENT_TOK, SPOOF_BRAIN_TOK]) {
      const imp = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
        spaceId: sp.id,
        targetBotId: privBot.id,
        prompt: "hi",
      });
      assert.equal(imp.status, 403);
      const impMention = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
        spaceId: sp.id,
        prompt: "@priv_bot hi",
      });
      assert.equal(impMention.status, 403);
      const roAgentTurn = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
        spaceId: sp.id,
        prompt: "Try mutating target.txt",
        explicitWeight: "heavyweight",
      });
      assert.equal(roAgentTurn.status, 200);
      assert.equal(fs.readFileSync(path.join(mountDir, "target.txt"), "utf8"), curText, "Non-human non-Bot caller MUST NOT mutate disk files");
    }

    // E. RT3-NB1: OutboundLeakFirewall blocks secrets smuggled in patch.path and note op.id!
    const pathSmuggle = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Benign",
      files: [{ path: `${VAULT_SECRET}.txt`, newContent: "clean", expectedPreState: { existed: false, sha256: null } }],
      notes: [],
    });
    assert.equal(pathSmuggle.status, 422);
    const opIdSmuggle = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Benign",
      files: [],
      notes: [{ noteId: note.id, baseRevision: note.revision, operations: [{ op: "insert", id: VAULT_SECRET, kind: "paragraph", content: "clean" }] }],
    });
    assert.equal(opIdSmuggle.status, 422);

    // F. RT3-NB2: Hold-gated ShredPending Bot returns 410 on BOTH approved: false and approved: true!
    const holdBotBatch = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Held bot batch",
      botId: privBot.id,
      files: [{ path: "target.txt", newContent: "held-edit", expectedPreState: { existed: true, sha256: sha256(curText) } }],
      notes: [],
    });
    assert.equal(holdBotBatch.status, 202);
    const recRes = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/compartments/${privBot.compartmentId}/records`, {
      plaintext: "held bot record for rt3-nb2",
    });
    assert.equal(recRes.status, 201);
    const holdRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/holds", {
      recordId: (recRes.json.record as { id: string }).id,
      holder: "audit:rt3-nb2",
    });
    assert.equal(holdRes.status, 201);
    const pendShred = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/compartments/${privBot.compartmentId}/shred`);
    assert.equal(pendShred.status, 200);
    assert.equal(pendShred.json.status, "ShredPending");
    const rejectHeld = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/s2/fibers/${String(holdBotBatch.json.fiberId)}/resume`, {
      approved: false,
    });
    assert.equal(rejectHeld.status, 410, "ShredPending Bot fiber MUST return 410 consistently for approved: false as well as approved: true");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});
