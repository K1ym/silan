import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createDaemon, type DaemonAuthContext, type DaemonConfig } from "../apps/daemon/src/index.ts";
import {
  S2_COEDIT_ACTION_CLASS,
  WORKSPACE_GRANT_MAX_SHORT_LIVED_CAP_TTL_MS,
  hasWorkspaceGrantsTable,
} from "../packages/cognition/src/index.ts";
import {
  S2SuspendedFiberStateSchema,
  type WorkspaceGrantProposal,
  type WorkspaceGrantRevokeProposal,
} from "../packages/contracts/src/index.ts";

const sha256 = (text: string) => crypto.createHash("sha256").update(text, "utf8").digest("hex");

function createManualClock(initialWallMs = 1_700_000_000_000) {
  let wallMs = initialWallMs;
  let bootMs = 10_000;
  return {
    clock: {
      wallNowMs: () => wallMs,
      bootNowMs: () => bootMs,
      monoNowMs: () => bootMs,
    },
    advance(ms: number) {
      wallMs += ms;
      bootMs += ms;
    },
    get wallMs() {
      return wallMs;
    },
    get bootMs() {
      return bootMs;
    },
  };
}

function createGrantHarness(
  t: test.TestContext,
  opts?: {
    authorizationMode?: DaemonConfig["authorizationMode"];
    kernelConfig?: DaemonConfig["kernelConfig"];
    kekTtlMs?: number;
  },
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a3-wg-"));
  const mountA = fs.realpathSync(fs.mkdtempSync(path.join(dir, "dir-a-")));
  const mountB = fs.realpathSync(fs.mkdtempSync(path.join(dir, "dir-b-")));
  const dataDir = path.join(dir, "data");
  const clockCtrl = createManualClock();
  const faux = fauxProvider({
    api: "openai-responses",
    provider: "faux-wg",
    models: [{ id: "faux-1", cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }],
  });
  const models = createModels();
  models.setProvider(faux.provider);

  const open = (modeOverride?: DaemonConfig["authorizationMode"]) =>
    createDaemon({
      dataDir,
      port: 0,
      models,
      clock: clockCtrl.clock,
      kekTtlMs: opts?.kekTtlMs ?? 48 * 3_600_000,
      disableExternalHarnesses: true,
      watchS2Assets: false,
      authorizationMode: modeOverride ?? opts?.authorizationMode,
      kernelConfig: opts?.kernelConfig,
      defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
      authenticator({ authorization }): DaemonAuthContext {
        if (authorization === "Bearer owner") return { ok: true, principal: "editor", isHuman: true };
        if (authorization === "Bearer scoped") return { ok: true, principal: "editor", isHuman: true, spaceId: "winter" };
        if (authorization === "Bearer anon") return { ok: true, principal: "anonymous", isHuman: true };
        if (authorization === "Bearer bot") return { ok: true, principal: "bot:helper", isHuman: false, spaceId: "winter" };
        return { ok: false };
      },
    });

  let daemon: Awaited<ReturnType<typeof open>>;
  t.after(async () => {
    try {
      await daemon?.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const start = async (modeOverride?: DaemonConfig["authorizationMode"]) => {
    daemon = await open(modeOverride);
    return daemon;
  };
  const restart = async (modeOverride?: DaemonConfig["authorizationMode"]) => {
    await daemon.close();
    daemon = await open(modeOverride);
    return daemon;
  };

  async function rawApi(method: "GET" | "POST" | "PATCH" | "DELETE", route: string, body?: unknown, token = "owner") {
    const res = await fetch(daemon.url + route, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    });
    return { status: res.status, ok: res.ok, json: (await res.json()) as Record<string, unknown> };
  }
  async function api(route: string, body?: unknown, token = "owner", expectedStatus?: number) {
    const res = await rawApi(body !== undefined ? "POST" : "GET", route, body, token);
    assert.ok(expectedStatus === undefined ? res.ok : res.status === expectedStatus, JSON.stringify(res));
    return res.json;
  }

  return {
    dir,
    dataDir,
    mountA,
    mountB,
    clockCtrl,
    faux,
    start,
    restart,
    rawApi,
    api,
    get daemon() {
      return daemon;
    },
  };
}

test("A3 S2/S3: C1 until_revoked entrustment, 6-round single & 2-file zero-prompt execution, undo preserves grant, and hard boundaries", async (t) => {
  const h = createGrantHarness(t, {
    authorizationMode: "explicit_default_b",
    kernelConfig: { prestateBudgetBytes: 128 },
  });
  const daemon = await h.start();
  fs.writeFileSync(path.join(h.mountA, "a.md"), "a-0", "utf8");
  fs.writeFileSync(path.join(h.mountA, "b.md"), "b-0", "utf8");
  fs.writeFileSync(path.join(h.mountB, "other.md"), "other-0", "utf8");

  const { space } = (await h.api("/api/spaces", {
    id: "winter",
    name: "冬季刊",
    mountedFolders: [h.mountA, h.mountB],
  })) as { space: { id: string; compartmentId: string } };
  const base = `/api/spaces/${space.id}`;

  // 1. Anti-implicit-upgrade: missing requestedTerm or omitted proposeDirectoryGrant NEVER produces a grantProposal
  const noProposalStage = await h.api(`${base}/s2/batches`, {
    summary: "Single task without grant proposal",
    files: [{ path: path.join(h.mountA, "a.md"), newContent: "a-x", expectedPreState: { existed: true, sha256: sha256("a-0") } }],
  });
  assert.equal(noProposalStage.status, "suspended");
  assert.equal(noProposalStage.explicitOnceEligible, true);
  assert.equal((noProposalStage.manifest as Record<string, unknown>).explicitOnceEligible, true);
  assert.equal((noProposalStage.manifest as Record<string, unknown>).grantProposal, undefined);

  // Sending grantDecision when no server grantProposal exists fails closed without consuming wake
  const fakeDigest = "f".repeat(64);
  const badDecision = await h.rawApi("POST", `${base}/s2/fibers/${String(noProposalStage.fiberId)}/resume`, {
    approved: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: fakeDigest },
  });
  assert.equal(badDecision.status, 400);
  assert.match(String(badDecision.json.error ?? ""), /GrantProposalMissing/);
  // Reject with grantDecision is blocked by schema
  const rejectWithDecision = await h.rawApi("POST", `${base}/s2/fibers/${String(noProposalStage.fiberId)}/resume`, {
    approved: false,
    grantDecision: { mode: "entrust", proposalDigestSha256: fakeDigest },
  });
  assert.equal(rejectWithDecision.status, 400);
  // Plain rejection succeeds cleanly
  assert.equal((await h.api(`${base}/s2/fibers/${String(noProposalStage.fiberId)}/resume`, { approved: false })).status, "rejected");

  // proposeDirectoryGrant=true WITHOUT requestedTerm fails closed to ordinary single-task pause (NO grantProposal!)
  const missingTermStage = await h.api(`${base}/s2/batches`, {
    summary: "Missing requestedTerm must fail closed",
    files: [{ path: path.join(h.mountA, "a.md"), newContent: "a-y", expectedPreState: { existed: true, sha256: sha256("a-0") } }],
    proposeDirectoryGrant: true,
  });
  assert.equal(missingTermStage.status, "suspended");
  assert.equal((missingTermStage.manifest as Record<string, unknown>).grantProposal, undefined);
  await h.api(`${base}/s2/fibers/${String(missingTermStage.fiberId)}/resume`, { approved: false });

  // 2. C1 conversation entrustment: explicit proposeDirectoryGrant=true + requestedTerm={ kind: "until_revoked" }
  let calls = 0;
  h.faux.setResponses([
    () => {
      calls++;
      return fauxAssistantMessage(
        [
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "改写首稿并申请持续整理目录 A",
              files: [
                {
                  path: path.join(h.mountA, "a.md"),
                  newContent: "a-1",
                  expectedPreState: { existed: true, sha256: sha256("a-0") },
                  createParents: true,
                },
              ],
              notes: [],
              proposeDirectoryGrant: true,
              requestedTerm: { kind: "until_revoked" },
            },
            { id: "tc_c1" },
          ),
        ],
        { stopReason: "toolUse" },
      );
    },
    () => {
      calls++;
      return fauxAssistantMessage([fauxText("已改完首稿，后续目录 A 会直接为你整理。")]);
    },
  ]);

  const c1Turn = await h.api("/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_c1",
    prompt: "把 a.md 改成 a-1，以后目录 A 也交给你整理",
    explicitWeight: "heavyweight",
  });
  const c1FiberId = String(c1Turn.suspendedFiberId);
  const c1BatchId = String((c1Turn.batchIds as string[])[0]);
  assert.ok(c1FiberId && c1BatchId);
  assert.equal(fs.readFileSync(path.join(h.mountA, "a.md"), "utf8"), "a-0", "chat alone grants zero writes or standing authority");

  // Verify C1 read-back via BOTH GET /batches/:batchId AND read-only GET /fibers/:fiberId
  const batchRead = (await h.api(`${base}/s2/batches/${c1BatchId}`)).batch as {
    explicitOnceEligible?: boolean;
    grantProposal?: WorkspaceGrantProposal;
  };
  const fiberRead = (await h.api(`${base}/s2/fibers/${c1FiberId}`)).fiber as {
    fiberId: string;
    kind: string;
    status: string;
    explicitOnceEligible?: boolean;
    grantProposal?: WorkspaceGrantProposal;
  };
  assert.equal(batchRead.explicitOnceEligible, true);
  assert.equal(fiberRead.explicitOnceEligible, true);
  assert.ok(batchRead.grantProposal);
  assert.deepEqual(fiberRead.grantProposal, batchRead.grantProposal);
  assert.deepEqual(batchRead.grantProposal.term, { kind: "until_revoked" });
  assert.equal(batchRead.grantProposal.canonicalMountRoot, h.mountA);

  // Non-owner / scoped / anonymous / bot callers cannot read grants or confirm entrustment
  for (const principal of ["scoped", "anon", "bot"]) {
    assert.equal((await h.rawApi("GET", `${base}/grants`, undefined, principal)).status, 403);
    assert.equal(
      (
        await h.rawApi(
          "POST",
          `${base}/s2/fibers/${c1FiberId}/resume`,
          { approved: true, grantDecision: { mode: "entrust", proposalDigestSha256: batchRead.grantProposal.proposalDigestSha256 } },
          principal,
        )
      ).status,
      403,
    );
  }

  // Tampered proposalDigestSha256 rejected 409 BEFORE consuming wake
  const wrongDigestRes = await h.rawApi("POST", `${base}/s2/fibers/${c1FiberId}/resume`, {
    approved: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: "e".repeat(64) },
  });
  assert.equal(wrongDigestRes.status, 409);
  assert.match(String(wrongDigestRes.json.error ?? ""), /GrantProposalDigestMismatch/);

  // Explicit single-request confirm + entrust + continueRun=true
  const c1Resume = await h.api(`${base}/s2/fibers/${c1FiberId}/resume`, {
    approved: true,
    continueRun: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: batchRead.grantProposal.proposalDigestSha256 },
  });
  assert.equal(c1Resume.status, "committed");
  assert.equal(c1Resume.continuationCompleted, true);
  assert.equal(c1Resume.replyText, "已改完首稿，后续目录 A 会直接为你整理。");
  assert.equal(calls, 2);
  assert.equal(fs.readFileSync(path.join(h.mountA, "a.md"), "utf8"), "a-1");
  const grantOutcome = c1Resume.grantOutcome as { status: string; grantId: string; grantVersion: number; term: { kind: string } };
  assert.equal(grantOutcome.status, "created");
  assert.equal(grantOutcome.grantVersion, 1);
  assert.deepEqual(grantOutcome.term, { kind: "until_revoked" });
  const grantId = grantOutcome.grantId;

  const grantsList = (await h.api(`${base}/grants?activeOnly=1`)).grants as Array<{ id: string; term: { kind: string } }>;
  assert.equal(grantsList.length, 1);
  assert.equal(grantsList[0]!.id, grantId);

  // 3. 6 consecutive rounds of 1-file AND 6 consecutive rounds of 2-file edits in mountA -> 0/12 repeat confirmations!
  let aCur = "a-1";
  let bCur = "b-0";
  for (let r = 1; r <= 6; r++) {
    const aNext = `a-single-${r}`;
    const res = await h.api(`${base}/s2/batches`, {
      summary: `Single round ${r}`,
      files: [{ path: path.join(h.mountA, "a.md"), newContent: aNext, expectedPreState: { existed: true, sha256: sha256(aCur) } }],
    });
    assert.equal(res.status, "committed", `1-file round ${r} must auto-execute with 0 prompts`);
    assert.equal((res.manifest as { grantId?: string }).grantId, grantId);
    assert.equal(fs.readFileSync(path.join(h.mountA, "a.md"), "utf8"), aNext);
    aCur = aNext;
  }

  let lastTwoFileBatchId = "";
  let prevACur = aCur;
  for (let r = 1; r <= 6; r++) {
    prevACur = aCur;
    const aNext = `a-pair-${r}`;
    const bNext = `b-pair-${r}`;
    const res = await h.api(`${base}/s2/batches`, {
      summary: `Pair round ${r}`,
      files: [
        { path: path.join(h.mountA, "a.md"), newContent: aNext, expectedPreState: { existed: true, sha256: sha256(aCur) } },
        { path: path.join(h.mountA, "b.md"), newContent: bNext, expectedPreState: { existed: true, sha256: sha256(bCur) } },
      ],
    });
    assert.equal(res.status, "committed", `2-file round ${r} must auto-execute with 0 prompts`);
    assert.equal(fs.readFileSync(path.join(h.mountA, "a.md"), "utf8"), aNext);
    assert.equal(fs.readFileSync(path.join(h.mountA, "b.md"), "utf8"), bNext);
    lastTwoFileBatchId = String(res.batchId);
    aCur = aNext;
    bCur = bNext;
  }
  assert.equal(daemon.trustCellStore.listCells(space.id).length, 0, "standing grant never increments TrustCells");

  // 4. Undo round 6 after hand edit on b.md -> undo_partial_conflict, hand edit preserved, grant STAYS active (undo != revoke!)
  fs.writeFileSync(path.join(h.mountA, "b.md"), "hand-edited-b", "utf8");
  const undoRes = await h.api(`${base}/s2/batches/${lastTwoFileBatchId}/undo`, {});
  assert.equal(undoRes.status, "undo_partial_conflict");
  assert.equal(fs.readFileSync(path.join(h.mountA, "a.md"), "utf8"), prevACur);
  assert.equal(fs.readFileSync(path.join(h.mountA, "b.md"), "utf8"), "hand-edited-b");
  assert.equal(((await h.api(`${base}/grants?activeOnly=1`)).grants as unknown[]).length, 1, "undo must never revoke grant");
  aCur = prevACur;

  // 5. Hard boundaries under active grant on mountA: notes, cross-mount, unentrusted mountB, forceAsk, oversize -> ALL suspend!
  const { note } = (await h.api(`${base}/notes`, {
    title: "核对说明",
    blocks: [{ kind: "paragraph", content: "周五打样" }],
  })) as { note: { id: string; revision: number } };

  const noteMix = await h.api(`${base}/s2/batches`, {
    summary: "Mixed note batch",
    files: [{ path: path.join(h.mountA, "a.md"), newContent: "a-mix", expectedPreState: { existed: true, sha256: sha256(aCur) } }],
    notes: [{ noteId: note.id, baseRevision: note.revision, operations: [{ op: "insert", kind: "paragraph", content: "追加" }] }],
  });
  assert.equal(noteMix.status, "suspended");
  assert.equal(noteMix.explicitOnceEligible, false);

  const crossMount = await h.api(`${base}/s2/batches`, {
    summary: "Cross-mount batch",
    files: [
      { path: path.join(h.mountA, "a.md"), newContent: "a-cm", expectedPreState: { existed: true, sha256: sha256(aCur) } },
      { path: path.join(h.mountB, "other.md"), newContent: "o-cm", expectedPreState: { existed: true, sha256: sha256("other-0") } },
    ],
  });
  assert.equal(crossMount.status, "suspended");

  const unentrustedB = await h.api(`${base}/s2/batches`, {
    summary: "Unentrusted mountB",
    files: [{ path: path.join(h.mountB, "other.md"), newContent: "o-1", expectedPreState: { existed: true, sha256: sha256("other-0") } }],
  });
  assert.equal(unentrustedB.status, "suspended");

  const forcedAsk = await h.api(`${base}/s2/batches`, {
    summary: "Forced ask",
    files: [{ path: path.join(h.mountA, "a.md"), newContent: "a-fa", expectedPreState: { existed: true, sha256: sha256(aCur) } }],
    forceAsk: true,
  });
  assert.equal(forcedAsk.status, "suspended");

  const oversize = await h.api(`${base}/s2/batches`, {
    summary: "Oversize > 128B",
    files: [{ path: path.join(h.mountA, "a.md"), newContent: "X".repeat(256), expectedPreState: { existed: true, sha256: sha256(aCur) } }],
  });
  assert.equal(oversize.status, "suspended");

  // 6. Advance clock past 10m short-lived Cap window -> until_revoked grant still works on a new turn with fresh short-lived Cap (never permanent)
  h.clockCtrl.advance(WORKSPACE_GRANT_MAX_SHORT_LIVED_CAP_TTL_MS + 60_000);
  const after10m = await h.api(`${base}/s2/batches`, {
    summary: "Fresh short-lived Cap after 10m under until_revoked",
    files: [{ path: path.join(h.mountA, "a.md"), newContent: "a-after-10m", expectedPreState: { existed: true, sha256: sha256(aCur) } }],
  });
  assert.equal(after10m.status, "committed");
  assert.equal(fs.readFileSync(path.join(h.mountA, "a.md"), "utf8"), "a-after-10m");
});

test("A3 S2/S3: C2 pure entrustment (no dummy batch, non-suspended clarification), finite <30s Cap attenuation, and expiry fallback", async (t) => {
  const h = createGrantHarness(t, { authorizationMode: "explicit_default_b" });
  await h.start();
  fs.writeFileSync(path.join(h.mountB, "price.md"), "price-0", "utf8");
  const { space } = (await h.api("/api/spaces", {
    id: "winter",
    name: "冬季刊",
    mountedFolders: [h.mountA, h.mountB],
  })) as { space: { id: string } };
  const base = `/api/spaces/${space.id}`;

  // 1. C2 non-suspended clarifications: missing requestedTerm, ambiguous multi-mount, subdirectory instead of exact mount root
  const subDir = path.join(h.mountB, "sub");
  fs.mkdirSync(subDir, { recursive: true });
  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "request_confirmation",
            { summary: "持续整理目录", proposeDirectoryGrant: true },
            { id: "tc_c2_missing_term" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "request_confirmation",
            { summary: "持续整理目录", proposeDirectoryGrant: true, requestedTerm: { kind: "until_revoked" } },
            { id: "tc_c2_ambig" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "request_confirmation",
            {
              summary: "持续整理子目录",
              proposeDirectoryGrant: true,
              requestedTerm: { kind: "until_revoked" },
              entrustmentTargetPath: subDir,
            },
            { id: "tc_c2_sub" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    () => fauxAssistantMessage([fauxText("请明确要托付哪一个已挂载目录以及期限。")]),
  ]);

  const clarifyTurn = await h.api("/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_c2_clarify",
    prompt: "以后交给你整理",
    explicitWeight: "heavyweight",
  });
  assert.equal(clarifyTurn.suspendedFiberId ?? null, null, "clarification cases must NOT create suspended fibers");
  assert.match(String(clarifyTurn.replyText ?? ""), /明确/);
  assert.equal(((await h.api(`${base}/s2/batches`)).batches as unknown[]).length, 0, "C2 must never fabricate dummy batches");

  // 2. Ordinary request_confirmation (no proposeDirectoryGrant) remains 100% unchanged
  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [fauxToolCall("request_confirmation", { summary: "发送前请确认" }, { id: "tc_plain_confirm" })],
        { stopReason: "toolUse" },
      ),
    () => fauxAssistantMessage([fauxText("普通确认已通过。")]),
  ]);
  const plainTurn = await h.api("/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_plain_confirm",
    prompt: "先确认一下",
    explicitWeight: "heavyweight",
  });
  assert.ok(plainTurn.suspendedFiberId);
  const plainFiber = (await h.api(`${base}/s2/fibers/${String(plainTurn.suspendedFiberId)}`)).fiber as {
    kind: string;
    batchId: string | null;
    grantProposal?: unknown;
  };
  assert.equal(plainFiber.kind, "confirmation");
  assert.equal(plainFiber.batchId, null);
  assert.equal(plainFiber.grantProposal, undefined);
  const plainConfirm = await h.api(`${base}/s2/fibers/${String(plainTurn.suspendedFiberId)}/resume`, {
    approved: true,
    continueRun: true,
  });
  assert.equal(plainConfirm.status, "confirmed");
  assert.equal(plainConfirm.grantOutcome, undefined);

  // 3. Valid C2 finite entrustment (15s < 30s) on exact mountB -> GET /fibers/:fiberId -> /resume -> auto-execute -> expire!
  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "request_confirmation",
            {
              summary: "授权未来 15 秒整理目录 B",
              proposeDirectoryGrant: true,
              requestedTerm: { kind: "finite", durationMs: 15_000 },
              entrustmentTargetPath: h.mountB,
            },
            { id: "tc_c2_finite" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    () => fauxAssistantMessage([fauxText("已获得目录 B 的 15 秒有限期托付。")]),
  ]);

  const c2Turn = await h.api("/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_c2_finite",
    prompt: "接下来 15 秒把目录 B 交给你整理",
    explicitWeight: "heavyweight",
  });
  const c2FiberId = String(c2Turn.suspendedFiberId);
  assert.ok(c2FiberId);
  assert.equal(((await h.api(`${base}/s2/batches`)).batches as unknown[]).length, 0, "C2 must not fabricate any batch");

  const c2Fiber = (await h.api(`${base}/s2/fibers/${c2FiberId}`)).fiber as {
    kind: string;
    batchId: string | null;
    grantProposal: WorkspaceGrantProposal;
  };
  assert.equal(c2Fiber.kind, "confirmation");
  assert.equal(c2Fiber.batchId, null);
  assert.equal(c2Fiber.grantProposal.canonicalMountRoot, h.mountB);
  assert.equal(c2Fiber.grantProposal.term.kind, "finite");
  assert.equal(c2Fiber.grantProposal.term.expiresAtMs, h.clockCtrl.wallMs + 15_000);

  const c2Confirm = await h.api(`${base}/s2/fibers/${c2FiberId}/resume`, {
    approved: true,
    continueRun: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: c2Fiber.grantProposal.proposalDigestSha256 },
  });
  assert.equal(c2Confirm.status, "confirmed");
  assert.equal(c2Confirm.continuationCompleted, true);
  assert.equal((c2Confirm.grantOutcome as { status: string }).status, "created");

  // Capture prepared Cap expiration during auto-execution to prove < 30s finite attenuation!
  let observedExecExpiresBootMs: number | null = null;
  const origPrepare = h.daemon.kernel.prepareFileEffect.bind(h.daemon.kernel);
  h.daemon.kernel.prepareFileEffect = ((spec: Parameters<typeof origPrepare>[0]) => {
    observedExecExpiresBootMs = spec.cap.execExpiresBootMs;
    return origPrepare(spec);
  }) as typeof origPrepare;
  try {
    const bootBefore = h.clockCtrl.bootMs;
    const withinFinite = await h.api(`${base}/s2/batches`, {
      summary: "Auto-execute within 15s finite grant",
      files: [{ path: path.join(h.mountB, "price.md"), newContent: "price-1", expectedPreState: { existed: true, sha256: sha256("price-0") } }],
    });
    assert.equal(withinFinite.status, "committed");
    assert.equal(fs.readFileSync(path.join(h.mountB, "price.md"), "utf8"), "price-1");
    assert.ok(observedExecExpiresBootMs !== null);
    assert.ok(
      observedExecExpiresBootMs <= bootBefore + 15_000,
      `finite grant batch Cap (${observedExecExpiresBootMs}) must stay <= bootNow + 15_000 (${bootBefore + 15_000})`,
    );
  } finally {
    h.daemon.kernel.prepareFileEffect = origPrepare;
  }

  // Advance clock past finite expiresAtMs -> MUST fall back to ASK (never auto-renew!)
  h.clockCtrl.advance(16_000);
  const afterExpiry = await h.api(`${base}/s2/batches`, {
    summary: "After finite grant expiry",
    files: [{ path: path.join(h.mountB, "price.md"), newContent: "price-2", expectedPreState: { existed: true, sha256: sha256("price-1") } }],
  });
  assert.equal(afterExpiry.status, "suspended", "expired finite grant must return ASK");
  assert.equal(fs.readFileSync(path.join(h.mountB, "price.md"), "utf8"), "price-1");
});

test("A3 S2/S3: 3-step revocation, live per-file check, directory isolation, unmount/remount, legacy switchback zero-revival, and Forget", async (t) => {
  // 0. Default legacy_trust_cell performs zero workspace_grants DDL
  const legacyCheck = createGrantHarness(t);
  const legacyDaemon = await legacyCheck.start();
  assert.equal(hasWorkspaceGrantsTable(legacyDaemon.memoryStore.getDatabase()), false, "legacy default must create zero workspace_grants DDL");

  const h = createGrantHarness(t, { authorizationMode: "explicit_default_b" });
  const daemon = await h.start();
  const subA = path.join(h.mountA, "nested");
  fs.mkdirSync(subA, { recursive: true });
  fs.writeFileSync(path.join(h.mountA, "f1.md"), "f1-0", "utf8");
  fs.writeFileSync(path.join(h.mountA, "f2.md"), "f2-0", "utf8");
  fs.writeFileSync(path.join(h.mountB, "b1.md"), "b1-0", "utf8");

  const { space } = (await h.api("/api/spaces", {
    id: "winter",
    name: "冬季刊",
    mountedFolders: [h.mountA, h.mountB],
  })) as { space: { id: string; compartmentId: string } };
  const base = `/api/spaces/${space.id}`;

  // Seed legacy TrustCell in a subdirectory of mountA to verify single-tx revocation prevents switchback revival
  const legacySubCell = daemon.trustCellStore.recordHumanConfirm({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    actorScope: "silan:brain",
    actionClass: S2_COEDIT_ACTION_CLASS,
    targetScope: subA,
    effectClass: "reversible",
    authorityEpoch: daemon.kernel.getAuthorityEpoch(),
    mandateFingerprint: "0".repeat(64),
    requiredConfirmations: 3,
    metrics: { bytesChanged: 10, filesCount: 1, costUsd: 0, opsInWindow: 1 },
  });

  // Grant mountA (until_revoked) and mountB (until_revoked) via C1
  const entrustDir = async (dirPath: string, fileName: string, oldVal: string, newVal: string) => {
    const st = await h.api(`${base}/s2/batches`, {
      summary: `Entrust ${fileName}`,
      files: [{ path: path.join(dirPath, fileName), newContent: newVal, expectedPreState: { existed: true, sha256: sha256(oldVal) } }],
      proposeDirectoryGrant: true,
      requestedTerm: { kind: "until_revoked" },
    });
    const prop = (st.manifest as { grantProposal: WorkspaceGrantProposal }).grantProposal;
    const res = await h.api(`${base}/s2/fibers/${String(st.fiberId)}/resume`, {
      approved: true,
      grantDecision: { mode: "entrust", proposalDigestSha256: prop.proposalDigestSha256 },
    });
    assert.equal(res.status, "committed");
    return (res.grantOutcome as { grantId: string }).grantId;
  };

  const grantA = await entrustDir(h.mountA, "f1.md", "f1-0", "f1-1");
  const grantB = await entrustDir(h.mountB, "b1.md", "b1-0", "b1-1");

  // 1. Live per-file (grantId, grantVersion) check mid-batch: revoke grantA between file 0 and file 1 -> rolls back file 0, never writes file 1!
  const origDispatch = daemon.kernel.dispatchFileEffect.bind(daemon.kernel);
  let revokedMidBatch = false;
  daemon.kernel.dispatchFileEffect = ((...args: Parameters<typeof origDispatch>) => {
    const res = origDispatch(...args);
    if (!revokedMidBatch && args[0].endsWith("_f0")) {
      revokedMidBatch = true;
      daemon.workspaceGrantStore.revokeGrant({
        spaceId: space.id,
        grantId: grantA,
        authorityEpoch: daemon.kernel.getAuthorityEpoch(),
        reason: "mid_batch_revoke",
      });
    }
    return res;
  }) as typeof origDispatch;
  try {
    const midRes = await h.api(`${base}/s2/batches`, {
      summary: "2-file batch interrupted by live revoke",
      files: [
        { path: path.join(h.mountA, "f1.md"), newContent: "f1-mid", expectedPreState: { existed: true, sha256: sha256("f1-1") } },
        { path: path.join(h.mountA, "f2.md"), newContent: "f2-mid", expectedPreState: { existed: true, sha256: sha256("f2-0") } },
      ],
    });
    assert.equal(midRes.status, "rolled_back", "mid-batch revocation must roll back file 0 and skip file 1");
    assert.equal(fs.readFileSync(path.join(h.mountA, "f1.md"), "utf8"), "f1-1");
    assert.equal(fs.readFileSync(path.join(h.mountA, "f2.md"), "utf8"), "f2-0");
  } finally {
    daemon.kernel.dispatchFileEffect = origDispatch;
  }

  // Re-grant mountA cleanly, then test full HTTP 3-step revocation with directory isolation & cross-mount stale cleanup
  const grantA2 = await entrustDir(h.mountA, "f1.md", "f1-1", "f1-2");
  const pausedA = await h.api(`${base}/s2/batches`, {
    summary: "Paused on mountA",
    files: [{ path: path.join(h.mountA, "f2.md"), newContent: "f2-paused", expectedPreState: { existed: true, sha256: sha256("f2-0") } }],
    forceAsk: true,
  });
  const pausedCross = await h.api(`${base}/s2/batches`, {
    summary: "Paused cross-mount touching A and B",
    files: [
      { path: path.join(h.mountA, "f2.md"), newContent: "f2-cross", expectedPreState: { existed: true, sha256: sha256("f2-0") } },
      { path: path.join(h.mountB, "b1.md"), newContent: "b1-cross", expectedPreState: { existed: true, sha256: sha256("b1-1") } },
    ],
  });
  const pausedB = await h.api(`${base}/s2/batches`, {
    summary: "Paused on mountB only",
    files: [{ path: path.join(h.mountB, "b1.md"), newContent: "b1-paused", expectedPreState: { existed: true, sha256: sha256("b1-1") } }],
    forceAsk: true,
  });

  const revokeOut = await h.api(`${base}/grants/${grantA2}/revoke`, { reason: "user_revoked_dir_a" });
  assert.equal(revokeOut.changed, true);
  assert.equal((revokeOut.grant as { status: string; grantVersion: number }).status, "revoked");
  assert.equal((revokeOut.grant as { grantVersion: number }).grantVersion, 2);
  assert.ok((revokeOut.revokedTrustCellIds as string[]).includes(legacySubCell.id), "must revoke legacy subdir TrustCell in same tx");
  assert.equal(daemon.trustCellStore.getCell(legacySubCell.id)?.state, "revoked");
  const staled = revokeOut.staledFiberIds as string[];
  assert.ok(staled.includes(String(pausedA.fiberId)));
  assert.ok(staled.includes(String(pausedCross.fiberId)), "cross-mount staged batch touching mountA must be staled");
  assert.equal(staled.includes(String(pausedB.fiberId)), false, "unrelated mountB suspended fiber must NOT be staled");

  // Staled fibers return 409 wake_rejected GrantRevoked; mountB fiber still commits cleanly!
  for (const fid of [String(pausedA.fiberId), String(pausedCross.fiberId)]) {
    const staleRes = await h.rawApi("POST", `${base}/s2/fibers/${fid}/resume`, { approved: true });
    assert.equal(staleRes.status, 409);
    assert.equal(staleRes.json.status, "wake_rejected");
    assert.equal(staleRes.json.reason, "GrantRevoked");
    const persisted = S2SuspendedFiberStateSchema.parse(
      daemon.envelopeStore.loadCompartmentArtifact<unknown>(space.compartmentId, "sessions", `s2_fiber_${fid}`),
    );
    assert.equal(persisted.staleReason, "GrantRevoked");
  }
  assert.equal((await h.api(`${base}/s2/fibers/${String(pausedB.fiberId)}/resume`, { approved: true })).status, "committed");
  assert.equal(fs.readFileSync(path.join(h.mountB, "b1.md"), "utf8"), "b1-paused");

  // 2. Restart persistence & legacy_trust_cell switchback zero-revival
  await h.restart("explicit_default_b");
  const afterRestartA = await h.api(`${base}/s2/batches`, {
    summary: "MountA post-restart stays revoked",
    files: [{ path: path.join(h.mountA, "f2.md"), newContent: "f2-post", expectedPreState: { existed: true, sha256: sha256("f2-0") } }],
  });
  assert.equal(afterRestartA.status, "suspended");
  const afterRestartB = await h.api(`${base}/s2/batches`, {
    summary: "MountB post-restart stays active",
    files: [{ path: path.join(h.mountB, "b1.md"), newContent: "b1-post", expectedPreState: { existed: true, sha256: sha256("b1-paused") } }],
  });
  assert.equal(afterRestartB.status, "committed");

  await h.restart("legacy_trust_cell");
  assert.equal(h.daemon.trustCellStore.getCell(legacySubCell.id)?.state, "revoked", "legacy switchback must not revive revoked TrustCell");
  assert.equal(h.daemon.workspaceGrantStore.getGrant(grantB)?.status, "revoked", "mode rollback must revoke active WorkspaceGrant");
  assert.equal(h.daemon.workspaceGrantStore.getGrant(grantB)?.revokedReason, "authorization_mode_rollback");

  // 3. Re-enabling explicit_default_b must NOT revive grantB; fresh grantB2 revoked on unmount & stays revoked on remount!
  await h.restart("explicit_default_b");
  assert.equal(h.daemon.workspaceGrantStore.getGrant(grantB)?.status, "revoked", "re-enabling explicit_default_b must never revive rolled-back grant");
  const grantB2 = await entrustDir(h.mountB, "b1.md", "b1-post", "b1-reentrusted");
  const unmountRes = await h.rawApi("PATCH", base, { mountedFolders: [h.mountA] });
  assert.equal(unmountRes.status, 200);
  const gBAfterUnmount = h.daemon.workspaceGrantStore.getGrant(grantB2);
  assert.equal(gBAfterUnmount?.status, "revoked");
  assert.equal(gBAfterUnmount?.revokedReason, "mount_removed");

  const remountRes = await h.rawApi("PATCH", base, { mountedFolders: [h.mountA, h.mountB] });
  assert.equal(remountRes.status, 200);
  const afterRemountB = await h.api(`${base}/s2/batches`, {
    summary: "Remounted mountB must require fresh entrustment",
    files: [{ path: path.join(h.mountB, "b1.md"), newContent: "b1-remount", expectedPreState: { existed: true, sha256: sha256("b1-reentrusted") } }],
  });
  assert.equal(afterRemountB.status, "suspended");

  // 4. Space Forget physically purges workspace_grants and workspace_grant.* daemon_events
  const delRes = await h.rawApi("DELETE", base);
  assert.equal(delRes.status, 200);
  assert.ok(Number((delRes.json.shred as { purgedWorkspaceGrants?: number }).purgedWorkspaceGrants ?? 0) >= 3);
  assert.deepEqual(h.daemon.workspaceGrantStore.listGrants(space.id), []);
  const remainingEvents = h.daemon.store
    .getEventsAfter(0, 500)
    .events.filter((e) => e.spaceId === space.id && e.type.startsWith("workspace_grant."));
  assert.equal(remainingEvents.length, 0, "Forget must purge workspace_grant.* daemon_events");
});

test("A3 Review #3: initial turn, direct batch, and continuation share identical owner identity & space-scoped isolation", async (t) => {
  const h = createGrantHarness(t, { authorizationMode: "explicit_default_b" });
  const daemon = await h.start();

  const WINTER_OWN_VAL = "WinterOwnSecret_Alpha9911";
  const OTHER_SPACE_VAL = "OtherSpaceSecret_Beta8822";
  const GLOBAL_VAULT_VAL = "GlobalVaultSecret_Gamma7733";

  fs.writeFileSync(
    path.join(h.mountA, "probe.md"),
    `own=${WINTER_OWN_VAL}\nother=${OTHER_SPACE_VAL}\nglobal=${GLOBAL_VAULT_VAL}\n`,
    "utf8",
  );
  fs.writeFileSync(path.join(h.mountA, "work.md"), "work-0", "utf8");

  const { space: winter } = (await h.api("/api/spaces", {
    id: "winter",
    name: "冬季刊",
    mountedFolders: [h.mountA],
  })) as { space: { id: string; compartmentId: string } };
  const { space: other } = (await h.api("/api/spaces", {
    id: "other",
    name: "其他空间",
    mountedFolders: [h.mountB],
  })) as { space: { id: string; compartmentId: string } };
  const { space: shared } = (await h.api("/api/shared-spaces", {
    name: "共享讨论室",
  })) as { space: { id: string; compartmentId: string } };

  await h.api("/api/secrets", { name: "WINTER_OWN_SEC", kind: "generic", value: WINTER_OWN_VAL, spaceId: winter.id }, "owner", 201);
  await h.api("/api/secrets", { name: "OTHER_SPACE_SEC", kind: "generic", value: OTHER_SPACE_VAL, spaceId: other.id }, "owner", 201);
  await h.api("/api/secrets", { name: "GLOBAL_VAULT_SEC", kind: "generic", value: GLOBAL_VAULT_VAL, spaceId: null }, "owner", 201);

  daemon.store.recordChatTurn({
    id: "turn_winter_hist",
    spaceId: winter.id,
    compartmentId: winter.compartmentId,
    conversationId: "conv_hist_w",
    turnWeight: "heavyweight",
    userPrompt: "HIST_CANARY_WINTER_ONLY",
    assistantReply: "winter ack",
    provider: "faux-wg",
    modelId: "m1",
    createdAtMs: h.clockCtrl.wallMs - 5000,
  });
  daemon.store.recordChatTurn({
    id: "turn_other_hist",
    spaceId: other.id,
    compartmentId: other.compartmentId,
    conversationId: "conv_hist_o",
    turnWeight: "heavyweight",
    userPrompt: "HIST_CANARY_OTHER_ONLY",
    assistantReply: "other ack",
    provider: "faux-wg",
    modelId: "m1",
    createdAtMs: h.clockCtrl.wallMs - 4000,
  });

  const base = `/api/spaces/${winter.id}`;
  const assertSpaceScopedRedactionAndHistory = (wire: string, label: string) => {
    assert.equal(wire.includes(WINTER_OWN_VAL), false, `${label}: zero own secret bytes`);
    assert.equal(wire.includes(OTHER_SPACE_VAL), false, `${label}: zero foreign secret bytes`);
    assert.equal(wire.includes(GLOBAL_VAULT_VAL), false, `${label}: zero global secret bytes`);
    assert.equal(wire.includes("OTHER_SPACE_SEC"), false, `${label}: zero foreign secret name oracle`);
    assert.equal(wire.includes("GLOBAL_VAULT_SEC"), false, `${label}: zero global secret name oracle`);
    assert.ok(wire.includes("[REDACTED:WINTER_OWN_SEC]"), `${label}: own space secret keeps space-scoped name`);
    assert.ok(wire.includes("[REDACTED]"), `${label}: foreign/global secrets scrubbed anonymously`);
    assert.ok(wire.includes("HIST_CANARY_WINTER_ONLY"), `${label}: own space history visible`);
    assert.equal(wire.includes("HIST_CANARY_OTHER_ONLY"), false, `${label}: foreign space history isolated`);
  };

  // 1. Initial turn + continuation parity for verified owner:
  //    - Both use space-scoped redaction, leak firewall, and space-scoped history search
  //    - Both recognize verified ownerGrantEligible: C1 entrusts on /resume, and continuation immediately auto-commits work-2!
  let initialWire = "";
  let continuationWire = "";
  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall("doc_read_window", { targetKind: "file", path: "probe.md", startLine: 1, maxLines: 10 }, { id: "tc_init_rd" }),
          fauxToolCall("doc_search", { query: "HIST_CANARY", sources: ["history"] }, { id: "tc_init_hist" }),
        ],
        { stopReason: "toolUse" },
      ),
    (ctx) => {
      initialWire = JSON.stringify(ctx.messages);
      return fauxAssistantMessage(
        [
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "首轮改稿并申请持续托付目录 A",
              files: [
                {
                  path: path.join(h.mountA, "work.md"),
                  newContent: "work-1",
                  expectedPreState: { existed: true, sha256: sha256("work-0") },
                  createParents: true,
                },
              ],
              notes: [],
              proposeDirectoryGrant: true,
              requestedTerm: { kind: "until_revoked" },
            },
            { id: "tc_init_c1" },
          ),
        ],
        { stopReason: "toolUse" },
      );
    },
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall("doc_read_window", { targetKind: "file", path: "probe.md", startLine: 1, maxLines: 10 }, { id: "tc_cont_rd" }),
          fauxToolCall("doc_search", { query: "HIST_CANARY", sources: ["history"] }, { id: "tc_cont_hist" }),
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "续跑内复用刚生效的目录托付写第二版",
              files: [
                {
                  path: path.join(h.mountA, "work.md"),
                  newContent: "work-2",
                  expectedPreState: { existed: true, sha256: sha256("work-1") },
                  createParents: true,
                },
              ],
              notes: [],
            },
            { id: "tc_cont_auto" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    (ctx) => {
      continuationWire = JSON.stringify(ctx.messages);
      return fauxAssistantMessage([fauxText("首轮与续跑均按同目录空间隔离完成。")]);
    },
  ]);

  const initTurn = await h.api("/api/runtime/turn", {
    spaceId: winter.id,
    conversationId: "conv_r3_parity",
    prompt: "读取 probe.md，查历史，改 work.md 并持续托付目录 A",
    explicitWeight: "heavyweight",
  });
  const c1FiberId = String(initTurn.suspendedFiberId);
  const c1BatchId = String((initTurn.batchIds as string[])[0]);
  assert.ok(c1FiberId && c1BatchId);
  assertSpaceScopedRedactionAndHistory(initialWire, "initial turn wire");
  assert.equal(JSON.stringify(initTurn).includes("OTHER_SPACE_SEC"), false);
  assert.equal(JSON.stringify(initTurn).includes("GLOBAL_VAULT_SEC"), false);

  const c1Fiber = (await h.api(`${base}/s2/fibers/${c1FiberId}`)).fiber as {
    explicitOnceEligible?: boolean;
    grantProposal?: WorkspaceGrantProposal;
  };
  assert.equal(c1Fiber.explicitOnceEligible, true);
  assert.ok(c1Fiber.grantProposal);

  // Non-owner (scoped / anon / bot) CANNOT approve OR reject owner's C1 fiber even when omitting grantDecision!
  for (const principal of ["scoped", "anon", "bot"]) {
    assert.equal(
      (await h.rawApi("POST", `${base}/s2/fibers/${c1FiberId}/resume`, { approved: true, continueRun: true }, principal)).status,
      403,
      `${principal} must not approve owner explicit confirmation without grantDecision`,
    );
    assert.equal(
      (await h.rawApi("POST", `${base}/s2/fibers/${c1FiberId}/resume`, { approved: false }, principal)).status,
      403,
      `${principal} must not reject owner C1 confirmation`,
    );
  }
  assert.equal(fs.readFileSync(path.join(h.mountA, "work.md"), "utf8"), "work-0", "denied resumes must leave disk untouched");

  // Verified owner confirms C1 with continueRun=true -> commits work-1, creates grant, continuation auto-commits work-2!
  const contRes = await h.api(`${base}/s2/fibers/${c1FiberId}/resume`, {
    approved: true,
    continueRun: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: c1Fiber.grantProposal.proposalDigestSha256 },
  });
  assert.equal(contRes.status, "committed");
  assert.equal(contRes.continuationCompleted, true);
  assert.equal(contRes.suspendedFiberId, null, "continuation second batch must auto-commit under newly created grant");
  assert.equal(fs.readFileSync(path.join(h.mountA, "work.md"), "utf8"), "work-2");
  assertSpaceScopedRedactionAndHistory(continuationWire, "resumed continuation wire");

  // Own-space leak firewall still blocks leaking WINTER_OWN_VAL on direct batch AND initial turn,
  // while foreign OTHER_SPACE_VAL does NOT act as a cross-space firewall oracle.
  const ownLeakDirect = await h.rawApi("POST", `${base}/s2/batches`, {
    summary: "Leak own secret",
    files: [{ path: path.join(h.mountA, "work.md"), newContent: `leak ${WINTER_OWN_VAL}`, expectedPreState: { existed: true, sha256: sha256("work-2") } }],
  });
  assert.equal(ownLeakDirect.status, 422);
  assert.match(String(ownLeakDirect.json.error ?? ""), /SecretLeakBlocked/);

  // 2. Space-scoped human (`Bearer scoped`) CANNOT spoof ownerGrantEligible on direct batch OR initial turn (C1 / C2)!
  const scopedDirect = await h.rawApi(
    "POST",
    `${base}/s2/batches`,
    {
      summary: "Scoped direct batch must not reuse owner grant",
      files: [{ path: path.join(h.mountA, "work.md"), newContent: "work-scoped", expectedPreState: { existed: true, sha256: sha256("work-2") } }],
      proposeDirectoryGrant: true,
      requestedTerm: { kind: "until_revoked" },
    },
    "scoped",
  );
  assert.equal(scopedDirect.status, 202, "scoped caller must suspend and never use owner's active grant");
  assert.equal(scopedDirect.json.explicitOnceEligible, false);
  assert.equal((scopedDirect.json.manifest as Record<string, unknown>).grantProposal, undefined);

  let scopedC2ToolResult = "";
  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "request_confirmation",
            {
              summary: "Scoped C2 attempt",
              proposeDirectoryGrant: true,
              requestedTerm: { kind: "until_revoked" },
              entrustmentTargetPath: h.mountA,
            },
            { id: "tc_scoped_c2" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    (ctx) => {
      scopedC2ToolResult = JSON.stringify(ctx.messages);
      return fauxAssistantMessage([fauxText("当前会话无法开启长期目录托付。")]);
    },
  ]);
  const scopedC2Turn = await h.api(
    "/api/runtime/turn",
    {
      spaceId: winter.id,
      conversationId: "conv_scoped_c2",
      prompt: "把目录 A 长期交给你",
      explicitWeight: "heavyweight",
    },
    "scoped",
  );
  assert.equal(scopedC2Turn.suspendedFiberId ?? null, null);
  assert.match(scopedC2ToolResult, /standing_grant_not_eligible/);

  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "Scoped initial turn batch",
              files: [
                {
                  path: path.join(h.mountA, "work.md"),
                  newContent: "work-scoped-turn",
                  expectedPreState: { existed: true, sha256: sha256("work-2") },
                  createParents: true,
                },
              ],
              notes: [],
              proposeDirectoryGrant: true,
              requestedTerm: { kind: "until_revoked" },
            },
            { id: "tc_scoped_c1" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
  ]);
  const scopedC1Turn = await h.api(
    "/api/runtime/turn",
    {
      spaceId: winter.id,
      conversationId: "conv_scoped_c1",
      prompt: "改一下 work.md 并长期托付",
      explicitWeight: "heavyweight",
    },
    "scoped",
  );
  assert.ok(scopedC1Turn.suspendedFiberId, "scoped caller on initial turn must suspend and never reuse owner's grant");
  const scopedFiber = (await h.api(`${base}/s2/fibers/${String(scopedC1Turn.suspendedFiberId)}`, undefined, "scoped")).fiber as {
    explicitOnceEligible?: boolean;
    grantProposal?: unknown;
  };
  assert.equal(scopedFiber.explicitOnceEligible, false);
  assert.equal(scopedFiber.grantProposal, undefined);
  assert.equal(fs.readFileSync(path.join(h.mountA, "work.md"), "utf8"), "work-2");

  // 3. Shared Space isolation: verified owner in Shared Space gets standing_grant_not_eligible & zero personal secret oracle
  let sharedC2ToolResult = "";
  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "request_confirmation",
            {
              summary: "Shared space C2 attempt",
              proposeDirectoryGrant: true,
              requestedTerm: { kind: "until_revoked" },
            },
            { id: "tc_shared_c2" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    (ctx) => {
      sharedC2ToolResult = JSON.stringify(ctx.messages);
      return fauxAssistantMessage([fauxText("共享空间不支持长期目录托付。")]);
    },
  ]);
  const sharedTurn = await h.api("/api/runtime/turn", {
    spaceId: shared.id,
    conversationId: "conv_shared_c2",
    prompt: "在共享空间开启长期目录托付",
    explicitWeight: "heavyweight",
  });
  assert.equal(sharedTurn.suspendedFiberId ?? null, null);
  assert.match(sharedC2ToolResult, /standing_grant_not_eligible/);
  assert.equal(sharedC2ToolResult.includes("WINTER_OWN_SEC"), false);
  assert.equal(sharedC2ToolResult.includes("GLOBAL_VAULT_SEC"), false);
});

test("A3 S3-C3: natural-language directory grant revocation e2e, fail-closed guards, zero-tool continuation, and post-restart re-confirm", async (t) => {
  const h = createGrantHarness(t, { authorizationMode: "explicit_default_b" });
  await h.start();
  const draftPath = path.join(h.mountA, "draft.md");
  fs.writeFileSync(draftPath, "draft-v0", "utf8");

  await h.api("/api/spaces", {
    id: "winter",
    name: "冬季刊",
    mountedFolders: [h.mountA],
  });

  // 1. Entrust mountA via C2 and confirm auto-commit writes draft-v1 without prompting.
  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "request_confirmation",
            {
              summary: "持续整理冬季刊目录",
              proposeDirectoryGrant: true,
              requestedTerm: { kind: "until_revoked" },
            },
            { id: "tc_c3_setup_entrust" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
  ]);
  const setupTurn = await h.api("/api/runtime/turn", {
    spaceId: "winter",
    conversationId: "conv_c3_setup",
    prompt: "这个目录以后都可以直接帮我整理",
    explicitWeight: "heavyweight",
  });
  const setupFiberId = String(setupTurn.suspendedFiberId);
  const setupFiber = (await h.api(`/api/spaces/winter/s2/fibers/${setupFiberId}`)).fiber as {
    grantProposal: WorkspaceGrantProposal;
  };
  const entrustRes = await h.api(`/api/spaces/winter/s2/fibers/${setupFiberId}/resume`, {
    approved: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: setupFiber.grantProposal.proposalDigestSha256 },
  });
  const grantId = (entrustRes.grantOutcome as { grantId: string }).grantId;
  assert.ok(grantId);

  const autoEdit = await h.api("/api/spaces/winter/s2/batches", {
    summary: "自动写稿 v1",
    files: [{ path: draftPath, newContent: "draft-v1", expectedPreState: { existed: true, sha256: sha256("draft-v0") } }],
  });
  assert.equal(autoEdit.status, "committed");
  const draftV1Sha = sha256(fs.readFileSync(draftPath, "utf8"));
  assert.equal(draftV1Sha, sha256("draft-v1"));

  // 2. Natural-language revoke turn: doc_catalog({ includeGrants: true }) -> request_confirmation({ proposeDirectoryRevoke: true })
  let catalogToolResult = "";
  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [fauxToolCall("doc_catalog", { includeGrants: true }, { id: "tc_c3_cat" })],
        { stopReason: "toolUse" },
      ),
    (ctx) => {
      catalogToolResult = JSON.stringify(ctx.messages);
      return fauxAssistantMessage(
        [
          fauxToolCall(
            "request_confirmation",
            { summary: "收回冬季刊目录持续托付", proposeDirectoryRevoke: true },
            { id: "tc_c3_revoke_card" },
          ),
        ],
        { stopReason: "toolUse" },
      );
    },
  ]);
  const revokeTurn = await h.api("/api/runtime/turn", {
    spaceId: "winter",
    conversationId: "conv_c3_revoke",
    prompt: "收回冬季刊目录的权限，以后改动前再问我",
    explicitWeight: "heavyweight",
  });
  const revokeFiberId = String(revokeTurn.suspendedFiberId);
  assert.ok(revokeFiberId);
  assert.match(catalogToolResult, new RegExp(grantId));

  // Before human confirms: grant MUST stay active (zero direct model revocation).
  const grantsBefore = (await h.api("/api/spaces/winter/grants?activeOnly=1")).grants as Array<{ id: string; status: string }>;
  assert.equal(grantsBefore.length, 1);
  assert.equal(grantsBefore[0]!.id, grantId);

  const fiberView = (await h.api(`/api/spaces/winter/s2/fibers/${revokeFiberId}`)).fiber as {
    kind: string;
    batchId: string | null;
    explicitOnceEligible?: boolean;
    grantProposal?: WorkspaceGrantProposal | null;
    grantRevokeProposal?: WorkspaceGrantRevokeProposal | null;
    targetMountRoot?: string | null;
  };
  assert.equal(fiberView.kind, "confirmation");
  assert.equal(fiberView.batchId, null);
  assert.equal(fiberView.explicitOnceEligible, true);
  assert.equal(fiberView.grantProposal ?? null, null);
  assert.ok(fiberView.grantRevokeProposal);
  const revokeProposal = fiberView.grantRevokeProposal!;
  assert.equal(revokeProposal.grantId, grantId);
  assert.equal(revokeProposal.expectedGrantVersion, 1);
  assert.equal(revokeProposal.canonicalMountRoot, h.mountA);
  assert.deepEqual(revokeProposal.term, { kind: "until_revoked" });

  // 3. Fail-closed pre-wake guards (none consume wake or revoke grant).
  const missingDecision = await h.rawApi("POST", `/api/spaces/winter/s2/fibers/${revokeFiberId}/resume`, { approved: true });
  assert.equal(missingDecision.status, 400);
  assert.match(String(missingDecision.json.error), /GrantRevokeDecisionRequired/);

  const wrongMode = await h.rawApi("POST", `/api/spaces/winter/s2/fibers/${revokeFiberId}/resume`, {
    approved: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: revokeProposal.proposalDigestSha256 },
  });
  assert.equal(wrongMode.status, 400);
  assert.match(String(wrongMode.json.error), /GrantDecisionModeMismatch/);

  const wrongDigest = await h.rawApi("POST", `/api/spaces/winter/s2/fibers/${revokeFiberId}/resume`, {
    approved: true,
    grantDecision: { mode: "revoke", proposalDigestSha256: "0".repeat(64) },
  });
  assert.equal(wrongDigest.status, 409);
  assert.match(String(wrongDigest.json.error), /GrantProposalDigestMismatch/);

  for (const tok of ["scoped", "anon", "bot"]) {
    const nonOwner = await h.rawApi(
      "POST",
      `/api/spaces/winter/s2/fibers/${revokeFiberId}/resume`,
      { approved: true, grantDecision: { mode: "revoke", proposalDigestSha256: revokeProposal.proposalDigestSha256 } },
      tok,
    );
    assert.equal(nonOwner.status, 403, `expected 403 for ${tok}: ${JSON.stringify(nonOwner)}`);
  }
  assert.equal(((await h.api("/api/spaces/winter/grants?activeOnly=1")).grants as unknown[]).length, 1);

  // 4. Confirm C3 revocation with continueRun=true: strictly read-only zero-tool continuation.
  let continuationTools: string[] = ["unset"];
  let continuationSystemText = "";
  h.faux.setResponses([
    (ctx) => {
      const liveTools = new Set<string>();
      const sysParts: string[] = [];
      for (const m of ctx.messages) {
        if (m.role !== "system") continue;
        if (typeof m.content === "string" && m.content) sysParts.push(m.content);
        if (m.sections) {
          for (const v of Object.values(m.sections)) {
            if (typeof v === "string") sysParts.push(v);
          }
        }
        for (const t of m.toolsAdded ?? []) liveTools.add(t.name);
        for (const t of m.toolsRemoved ?? []) liveTools.delete(t.name);
      }
      continuationTools = [...liveTools];
      continuationSystemText = sysParts.join("\n");
      // Even if a rogue model hallucinates a write tool call during revoke continuation,
      // maxToolSteps=0 + empty toolset MUST ignore it and never touch disk.
      return fauxAssistantMessage(
        [
          fauxText("已收回冬季刊目录持续托付，已写稿件完好保留，后续改动前会重新请你确认。"),
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "非法续跑写入",
              files: [{ path: draftPath, newContent: "MUTATED", expectedPreState: { existed: true, sha256: draftV1Sha } }],
            },
            { id: "tc_rogue_write_after_revoke" },
          ),
        ],
        { stopReason: "toolUse" },
      );
    },
  ]);

  const confirmed = await h.api(`/api/spaces/winter/s2/fibers/${revokeFiberId}/resume`, {
    approved: true,
    continueRun: true,
    grantDecision: { mode: "revoke", proposalDigestSha256: revokeProposal.proposalDigestSha256 },
  });
  assert.equal("pendingRevokeProposal" in confirmed, false);
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.continuationCompleted, true);
  assert.match(String(confirmed.replyText), /已收回冬季刊目录持续托付/);
  assert.deepEqual(confirmed.grantRevokeOutcome, {
    status: "revoked",
    grantId,
    grantVersion: 2,
    canonicalMountRoot: h.mountA,
    abortedRunCount: 0,
    staledFiberIds: [],
  });
  assert.deepEqual(continuationTools, []);
  assert.equal(continuationSystemText.includes("proposeDirectoryRevoke"), false);
  assert.equal((confirmed.s2Trace as { toolCalls: unknown[] }).toolCalls.length, 0);
  // Existing written file MUST remain byte-identical (revoke != undo).
  assert.equal(sha256(fs.readFileSync(draftPath, "utf8")), draftV1Sha);
  assert.equal(((await h.api("/api/spaces/winter/grants?activeOnly=1")).grants as unknown[]).length, 0);

  // Replay MUST return 409 FiberAlreadySettled.
  const replay = await h.rawApi("POST", `/api/spaces/winter/s2/fibers/${revokeFiberId}/resume`, {
    approved: true,
    grantDecision: { mode: "revoke", proposalDigestSha256: revokeProposal.proposalDigestSha256 },
  });
  assert.equal(replay.status, 409);

  // 5. After daemon restart, final reply persists AND next edit on mountA pauses for fresh confirmation.
  await h.restart("explicit_default_b");
  const turnsAfterRestart = (await h.api("/api/spaces/winter/turns?conversationId=conv_c3_revoke")).turns as Array<{
    assistantReply: string;
  }>;
  assert.equal(turnsAfterRestart.length, 1);
  assert.match(turnsAfterRestart[0]!.assistantReply, /已收回冬季刊目录持续托付/);

  const postRestartEdit = await h.rawApi("POST", "/api/spaces/winter/s2/batches", {
    summary: "撤权后再次写稿",
    files: [{ path: draftPath, newContent: "draft-v2", expectedPreState: { existed: true, sha256: draftV1Sha } }],
  });
  assert.equal(postRestartEdit.status, 202);
  assert.equal(postRestartEdit.json.status, "suspended");
  assert.equal(postRestartEdit.json.explicitOnceEligible, true);
  assert.equal(sha256(fs.readFileSync(draftPath, "utf8")), draftV1Sha);
});

test("A3 S3-C3: clarification on empty/ambiguous grants, cancel preserves grant, re-entrust immunity, and already_revoked", async (t) => {
  const h = createGrantHarness(t, { authorizationMode: "explicit_default_b" });
  const daemon = await h.start();
  const fileA = path.join(h.mountA, "a.md");
  fs.writeFileSync(fileA, "a-0", "utf8");
  fs.writeFileSync(path.join(h.mountB, "b.md"), "b-0", "utf8");

  await h.api("/api/spaces", {
    id: "winter",
    name: "冬季刊",
    mountedFolders: [h.mountA, h.mountB],
  });

  // 1. No active grant -> non-suspended clarification (no fiber).
  let noGrantRes = "";
  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [fauxToolCall("request_confirmation", { summary: "收回权限", proposeDirectoryRevoke: true }, { id: "tc_no_grant" })],
        { stopReason: "toolUse" },
      ),
    (ctx) => {
      noGrantRes = JSON.stringify(ctx.messages);
      return fauxAssistantMessage([fauxText("当前没有活跃的目录持续托付。")]);
    },
  ]);
  const t1 = await h.api("/api/runtime/turn", {
    spaceId: "winter",
    conversationId: "conv_c3_edge1",
    prompt: "收回目录权限",
    explicitWeight: "heavyweight",
  });
  assert.equal(t1.suspendedFiberId ?? null, null);
  assert.match(noGrantRes, /no_active_directory_grant/);

  // Helper to entrust a specific mount root with explicit term.
  const entrustMount = async (mountRoot: string, requestedTerm: { kind: "until_revoked" } | { kind: "finite"; durationMs: number }) => {
    h.faux.setResponses([
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall(
              "request_confirmation",
              { summary: `持续托付 ${mountRoot}`, proposeDirectoryGrant: true, requestedTerm, entrustmentTargetPath: mountRoot },
              { id: `tc_entrust_${crypto.randomBytes(3).toString("hex")}` },
            ),
          ],
          { stopReason: "toolUse" },
        ),
    ]);
    const turn = await h.api("/api/runtime/turn", {
      spaceId: "winter",
      conversationId: `conv_entrust_${crypto.randomBytes(3).toString("hex")}`,
      prompt: `托付 ${mountRoot}`,
      explicitWeight: "heavyweight",
    });
    const fibId = String(turn.suspendedFiberId);
    const fib = (await h.api(`/api/spaces/winter/s2/fibers/${fibId}`)).fiber as { grantProposal: WorkspaceGrantProposal };
    const res = await h.api(`/api/spaces/winter/s2/fibers/${fibId}/resume`, {
      approved: true,
      grantDecision: { mode: "entrust", proposalDigestSha256: fib.grantProposal.proposalDigestSha256 },
    });
    return (res.grantOutcome as { grantId: string }).grantId;
  };

  const gA1 = await entrustMount(h.mountA, { kind: "finite", durationMs: 10_000 });
  const gB1 = await entrustMount(h.mountB, { kind: "until_revoked" });

  // 2. Two active grants + omitted target path -> ambiguous_active_grant clarification (no fiber).
  let ambigRes = "";
  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [fauxToolCall("request_confirmation", { summary: "收回目录权限", proposeDirectoryRevoke: true }, { id: "tc_ambig" })],
        { stopReason: "toolUse" },
      ),
    (ctx) => {
      ambigRes = JSON.stringify(ctx.messages);
      return fauxAssistantMessage([fauxText("当前有两个目录有持续托付，请确认要收回哪一个。")]);
    },
  ]);
  const t2 = await h.api("/api/runtime/turn", {
    spaceId: "winter",
    conversationId: "conv_c3_edge2",
    prompt: "收回目录权限",
    explicitWeight: "heavyweight",
  });
  assert.equal(t2.suspendedFiberId ?? null, null);
  assert.match(ambigRes, /ambiguous_active_grant/);
  assert.ok(ambigRes.includes(h.mountA) && ambigRes.includes(h.mountB));

  // 3. Targeted C3 revoke + cancel (approved: false) leaves both grants active.
  const proposeRevoke = async (mountRoot: string) => {
    h.faux.setResponses([
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall(
              "request_confirmation",
              { summary: `收回 ${mountRoot}`, proposeDirectoryRevoke: true, entrustmentTargetPath: mountRoot },
              { id: `tc_prop_rev_${crypto.randomBytes(3).toString("hex")}` },
            ),
          ],
          { stopReason: "toolUse" },
        ),
    ]);
    const turn = await h.api("/api/runtime/turn", {
      spaceId: "winter",
      conversationId: `conv_rev_${crypto.randomBytes(3).toString("hex")}`,
      prompt: `收回 ${mountRoot} 权限`,
      explicitWeight: "heavyweight",
    });
    const fibId = String(turn.suspendedFiberId);
    const fib = (await h.api(`/api/spaces/winter/s2/fibers/${fibId}`)).fiber as {
      grantRevokeProposal: WorkspaceGrantRevokeProposal;
    };
    return { fiberId: fibId, proposal: fib.grantRevokeProposal };
  };

  const c3Cancel = await proposeRevoke(h.mountA);
  assert.equal(c3Cancel.proposal.grantId, gA1);
  const cancelled = await h.api(`/api/spaces/winter/s2/fibers/${c3Cancel.fiberId}/resume`, { approved: false });
  assert.equal(cancelled.status, "rejected");
  assert.equal(((await h.api("/api/spaces/winter/grants?activeOnly=1")).grants as unknown[]).length, 2);

  // 4. Re-entrust protection: old C3 card MUST NOT revoke new grant G_A2 on mountA,
  // AND lockless !changed revoke on old expired G_A1 MUST NOT stale G_A2's suspended fibers.
  const c3OldA = await proposeRevoke(h.mountA);
  assert.equal(c3OldA.proposal.grantId, gA1);
  h.clockCtrl.advance(15_000); // gA1 (10s finite) expires naturally without staling c3OldA
  const gA2 = await entrustMount(h.mountA, { kind: "until_revoked" });
  assert.notEqual(gA2, gA1);

  const staleByReentrust = await h.rawApi("POST", `/api/spaces/winter/s2/fibers/${c3OldA.fiberId}/resume`, {
    approved: true,
    grantDecision: { mode: "revoke", proposalDigestSha256: c3OldA.proposal.proposalDigestSha256 },
  });
  assert.equal(staleByReentrust.status, 409);
  assert.equal(staleByReentrust.json.status, "wake_rejected");
  assert.equal(staleByReentrust.json.reason, "GrantSupersededByReentrust");

  // Create a fresh C3 fiber targeting G_A2, then call HTTP revoke on OLD expired gA1 (!changed):
  // Boundary #2 guarantees Step 2/3 are skipped so G_A2 and its fresh fiber remain intact!
  const c3FreshA2 = await proposeRevoke(h.mountA);
  assert.equal(c3FreshA2.proposal.grantId, gA2);
  const oldRevokeResp = await h.api(`/api/spaces/winter/grants/${gA1}/revoke`, { reason: "late_retry" });
  assert.equal(oldRevokeResp.changed, false);
  assert.equal(oldRevokeResp.abortedRunCount, 0);
  assert.deepEqual(oldRevokeResp.staledFiberIds, []);
  const freshFiberStillSuspended = (await h.api(`/api/spaces/winter/s2/fibers/${c3FreshA2.fiberId}`)).fiber as {
    status: string;
  };
  assert.equal(freshFiberStillSuspended.status, "suspended");
  const activeIds = ((await h.api("/api/spaces/winter/grants?activeOnly=1")).grants as Array<{ id: string }>).map(
    (g) => g.id,
  );
  assert.ok(activeIds.includes(gA2) && activeIds.includes(gB1));

  // 5. Already-revoked without re-entrust returns already_revoked cleanly.
  daemon.workspaceGrantStore.revokeGrant({
    spaceId: "winter",
    grantId: gA2,
    authorityEpoch: daemon.kernel.getAuthorityEpoch(),
    reason: "direct_step1_only",
  });
  const alreadyRevokedRes = await h.api(`/api/spaces/winter/s2/fibers/${c3FreshA2.fiberId}/resume`, {
    approved: true,
    grantDecision: { mode: "revoke", proposalDigestSha256: c3FreshA2.proposal.proposalDigestSha256 },
  });
  assert.equal(alreadyRevokedRes.status, "confirmed");
  assert.deepEqual(alreadyRevokedRes.grantRevokeOutcome, {
    status: "already_revoked",
    grantId: gA2,
    grantVersion: 2,
    canonicalMountRoot: h.mountA,
  });

  // 6. mode="revoke" is rejected on batch_coedit fibers with 400 GrantRevokeProposalMissing.
  const stagedBatch = await h.rawApi("POST", "/api/spaces/winter/s2/batches", {
    summary: "普通单次批次",
    files: [{ path: fileA, newContent: "a-1", expectedPreState: { existed: true, sha256: sha256("a-0") } }],
  });
  assert.equal(stagedBatch.status, 202);
  const batchFiberId = String(stagedBatch.json.fiberId);
  const revokeOnBatch = await h.rawApi("POST", `/api/spaces/winter/s2/fibers/${batchFiberId}/resume`, {
    approved: true,
    grantDecision: { mode: "revoke", proposalDigestSha256: "a".repeat(64) },
  });
  assert.equal(revokeOnBatch.status, 400);
  assert.match(String(revokeOnBatch.json.error), /GrantRevokeProposalMissing/);
});

test("A3 S3-C3: tool-schema & guideline mode gating (zero leakage when disabled/scoped/bot/shared) + ordinary confirmation compatibility", async (t) => {
  const EXPLICIT_PARAMS = [
    "includeGrants",
    "proposeDirectoryGrant",
    "proposeDirectoryRevoke",
    "requestedTerm",
    "entrustmentTargetPath",
  ] as const;

  const inspectWire = (ctx: {
    messages: ReadonlyArray<{
      role: string;
      content?: unknown;
      sections?: Record<string, string | null>;
      toolsAdded?: ReadonlyArray<{ name: string; parameters?: unknown }>;
      toolsRemoved?: ReadonlyArray<{ name: string }>;
    }>;
  }) => {
    const activeTools = new Map<string, { name: string; parameters?: unknown }>();
    const sysParts: string[] = [];
    for (const m of ctx.messages) {
      if (m.role !== "system") continue;
      if (typeof m.content === "string" && m.content) sysParts.push(m.content);
      if (m.sections) {
        for (const v of Object.values(m.sections)) {
          if (typeof v === "string") sysParts.push(v);
        }
      }
      for (const t of m.toolsAdded ?? []) activeTools.set(t.name, t);
      for (const t of m.toolsRemoved ?? []) activeTools.delete(t.name);
    }
    const toolJson = JSON.stringify([...activeTools.values()]);
    const sys = sysParts.join("\n");
    const presentParams = EXPLICIT_PARAMS.filter((p) => toolJson.includes(`"${p}"`));
    const hasGuideline = sys.includes("proposeDirectoryRevoke") || sys.includes("includeGrants");
    return { presentParams, hasGuideline };
  };

  // Part 1: explicit_default_b enabled -> owner personal YES; scoped / shared / bot ZERO leakage.
  const h = createGrantHarness(t, { authorizationMode: "explicit_default_b" });
  await h.start();
  await h.api("/api/spaces", { id: "winter", name: "个人空间", mountedFolders: [h.mountA] });
  const shared = (
    await h.api("/api/shared-spaces", { name: "共享空间" })
  ).space as { id: string };
  const bot = (
    await h.api("/api/bots", {
      name: "helper",
      handle: "helper",
      personaPrompt: "你是空间协作者助手。",
      capPreset: { allowFileWrite: true, allowExternalEgress: false, allowedRights: ["ReadPlain", "Propose", "Commit"], maxSpendUsdPerTurn: 1 },
    })
  ).bot as { id: string };
  await h.api(`/api/spaces/winter/bots`, { botId: bot.id });

  const captureForTurn = async (body: Record<string, unknown>, token = "owner") => {
    let observed = { presentParams: [] as string[], hasGuideline: false };
    h.faux.setResponses([
      (ctx) => {
        observed = inspectWire(ctx);
        return fauxAssistantMessage([fauxText("ok")]);
      },
    ]);
    await h.api("/api/runtime/turn", { explicitWeight: "heavyweight", ...body }, token);
    return observed;
  };

  const ownerPersonal = await captureForTurn({ spaceId: "winter", conversationId: "c_gate_1", prompt: "你好" }, "owner");
  assert.deepEqual([...ownerPersonal.presentParams].sort(), [...EXPLICIT_PARAMS].sort());
  assert.equal(ownerPersonal.hasGuideline, true);

  const scopedPersonal = await captureForTurn({ spaceId: "winter", conversationId: "c_gate_2", prompt: "你好" }, "scoped");
  assert.deepEqual(scopedPersonal.presentParams, []);
  assert.equal(scopedPersonal.hasGuideline, false);

  const ownerShared = await captureForTurn({ spaceId: shared.id, conversationId: "c_gate_3", prompt: "你好" }, "owner");
  assert.deepEqual(ownerShared.presentParams, []);
  assert.equal(ownerShared.hasGuideline, false);

  const botTurn = await captureForTurn(
    { spaceId: "winter", conversationId: "c_gate_4", prompt: "你好", targetBotId: bot.id },
    "owner",
  );
  assert.deepEqual(botTurn.presentParams, []);
  assert.equal(botTurn.hasGuideline, false);

  // Part 2: default legacy_trust_cell mode -> ZERO leakage, fail-closed hallucinated revoke, ordinary confirmation preserved.
  const hLegacy = createGrantHarness(t);
  await hLegacy.start();
  await hLegacy.api("/api/spaces", { id: "legacy_sp", name: "默认空间", mountedFolders: [hLegacy.mountA] });

  let legacyWire = { presentParams: [] as string[], hasGuideline: false };
  let legacyCatalogPayload = "";
  let legacyRevokePayload = "";
  hLegacy.faux.setResponses([
    (ctx) => {
      legacyWire = inspectWire(ctx);
      return fauxAssistantMessage(
        [fauxToolCall("doc_catalog", { includeGrants: true }, { id: "tc_leg_cat" })],
        { stopReason: "toolUse" },
      );
    },
    (ctx) => {
      legacyCatalogPayload = JSON.stringify(ctx.messages);
      return fauxAssistantMessage(
        [fauxToolCall("request_confirmation", { summary: "尝试撤权", proposeDirectoryRevoke: true }, { id: "tc_leg_rev" })],
        { stopReason: "toolUse" },
      );
    },
    (ctx) => {
      legacyRevokePayload = JSON.stringify(ctx.messages);
      return fauxAssistantMessage(
        [fauxToolCall("request_confirmation", { summary: "普通高影响操作确认" }, { id: "tc_leg_ord" })],
        { stopReason: "toolUse" },
      );
    },
  ]);
  const legacyTurn = await hLegacy.api("/api/runtime/turn", {
    spaceId: "legacy_sp",
    conversationId: "c_leg_1",
    prompt: "检查并执行普通确认",
    explicitWeight: "heavyweight",
  });
  assert.deepEqual(legacyWire.presentParams, []);
  assert.equal(legacyWire.hasGuideline, false);
  assert.equal(legacyCatalogPayload.includes('"grants"'), false);
  assert.match(legacyRevokePayload, /standing_grant_not_eligible/);

  const ordFiberId = String(legacyTurn.suspendedFiberId);
  assert.ok(ordFiberId);
  const ordRes = await hLegacy.api(`/api/spaces/legacy_sp/s2/fibers/${ordFiberId}/resume`, { approved: true });
  assert.equal(ordRes.status, "confirmed");
  assert.equal(ordRes.batchId, null);
});
