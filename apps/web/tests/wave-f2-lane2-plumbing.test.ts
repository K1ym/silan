import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const srcRoot = path.resolve(import.meta.dirname, "../src");

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = path.join(srcRoot, specifier.slice(2));
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".tsx")) {
      const filePath = fileURLToPath(url);
      const raw = fs.readFileSync(filePath, "utf8");
      const out = ts.transpileModule(raw, {
        fileName: filePath,
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      });
      return { format: "module", source: out.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { QueryObserver } = await import("@tanstack/react-query");
const { createSilanQueryClient } = await import("../src/lib/queryClient.ts");
const { queryKeys } = await import("../src/lib/queryKeys.ts");
const { consumeSseStream, SilanApiError } = await import("../src/api/silanTransport.ts");
const { isValidBotHarness, WELL_KNOWN_BOT_HARNESSES } = await import("../src/api/silanTypes.ts");
const executionApi = await import("../src/api/executionApi.ts");
const governanceApi = await import("../src/api/governanceApi.ts");
const connectorsNodesApi = await import("../src/api/connectorsNodesApi.ts");
const { applyDaemonEventToQueryClient, planDaemonEventInvalidation, planFullDaemonEventInvalidation } =
  await import("../src/lib/wsQueryPatcher.ts");
const domainQueries = await import("../src/hooks/useV04DomainQueries.ts");
const {
  createSerializedSettingsQueue,
  invalidateProbeEntriesByProvider,
  makeProbeBindingKey,
  resolveProviderProbeTarget,
  shouldAcceptProbeResult,
} = await import("../src/features/settings/ModelRoutingSection.tsx");
const { mergeRecentSpaceItems, resolveNoteUpdatedAtMs } = await import("../src/features/space/SpaceHomeView.tsx");
const { PlaybookDefinitionSchema } = await import("../../../packages/contracts/src/v03-cognition.ts");
const { OutboundLeakVerdictSchema } = await import("../../../packages/contracts/src/v04-waveD1.ts");
const {
  CollaborationCreateBodySchema,
  CollaborationEvidenceItemSchema,
  CollaborationStepBodySchema,
} = await import("../../../packages/contracts/src/v04-waveC.ts");
const { BotHarnessSchema } = await import("../../../packages/contracts/src/v04-bots.ts");
const { STARTER_SPACE_RECIPES } = await import("../../../packages/ports/src/templates/space-recipes.ts");
const { PreSendSecretScanner } = await import("../../../packages/secrets/src/scanner.ts");
import type {
  CollaborationCreateBody,
  CollaborationEvidenceItem,
  CollaborationStepBody,
  OutboundLeakVerdict,
  PlaybookDefinition,
  ScanSecretResponse,
  StarterSpaceRecipeTemplate,
} from "../src/lib/v04Contracts.ts";

type RecordedCall = { method: string; path: string; body: unknown };

function createSpyRequester(responder?: (method: string, reqPath: string, body?: unknown) => unknown) {
  const calls: RecordedCall[] = [];
  const sseCalls: { path: string; body: unknown }[] = [];
  const requester = {
    async request<T>(method: string, reqPath: string, body?: unknown): Promise<T> {
      calls.push({ method, path: reqPath, body });
      if (responder) return (await responder(method, reqPath, body)) as T;
      return { ok: true } as T;
    },
    async streamSse(
      reqPath: string,
      body: unknown,
      onEvent: (ev: { type: "meta" | "done"; data: Record<string, unknown> }) => void,
    ): Promise<void> {
      sseCalls.push({ path: reqPath, body });
      onEvent({ type: "done", data: { ok: true } });
    },
  };
  return { calls, sseCalls, requester };
}

test("Lane2-ExecutionApi: verifies all 33 execution routes (methods, encoded paths, queries & payloads)", async () => {
  const { calls, sseCalls, requester } = createSpyRequester();

  // 1-4: Local files (4)
  await executionApi.writeSpaceFile(
    "sp/1",
    { path: "notes/a.md", content: "hello", requireApproval: true, confirm: false, sourceWorkstreamId: "ws-1", verifyHint: "check" },
    requester,
  );
  await executionApi.dispatchSpaceFile("sp/1", { effectId: "eff-1", content: "hello" }, requester);
  await executionApi.undoSpaceFile("sp/1", { effectId: "eff-1", undoEffectId: "ueff-1", confirm: true }, requester);
  await executionApi.undoDispatchSpaceFile("sp/1", { effectId: "eff-1", undoEffectId: "ueff-1" }, requester);

  // 5-12: Plans (8)
  await executionApi.createSpacePlan(
    "sp/1",
    { goal: "Ship v0.4", steps: [{ id: "s1", title: "Inspect", actionKind: "inspect" }] },
    requester,
  );
  await executionApi.listSpacePlans("sp/1", requester);
  await executionApi.getPlanRun("run/1", requester);
  await executionApi.dispatchPlanStep("run/1", "s/1", { kernelEffectId: "eff-2" }, requester);
  await executionApi.verifyPlanStep("run/1", "s/1", { outputRef: { ok: true } }, requester);
  await executionApi.falsifyPlanAssumption("run/1", "a/1", { reason: "Observed drift" }, requester);
  await executionApi.replanRun(
    "run/1",
    { replacementSteps: [{ id: "s2", title: "Retry", actionKind: "verify" }] },
    requester,
  );
  await executionApi.regroundPlanRun("run/1", { reason: "Re-sync", confirmCompensatingAction: true }, requester);

  // 13-16: Recipes & Playbooks (4)
  await executionApi.listRecipeTemplates(requester);
  await executionApi.runVerificationRecipe(
    "sp/1",
    "rec/1",
    { checkedAssertions: ["No leaks"], artifactText: "clean", timeoutMs: 5000 },
    requester,
  );
  await executionApi.listPlaybooks(requester);
  await executionApi.runDeepReadRecalcPlaybook(
    "sp/1",
    {
      sources: [{ id: "src-1", name: "Q1.md", content: "Revenue: 100" }],
      noteIds: ["note-1"],
      filePaths: ["report.md"],
      recalcRules: [{ id: "r1", label: "Total", operation: "sum", operandKeys: ["a", "b"], targetKey: "total" }],
      toleranceAbs: 0.01,
    },
    requester,
  );

  // 17-22: Isolated runs (6)
  await executionApi.createIsolatedRun(
    { spaceId: "sp-1", instruction: "Review", artifacts: [{ label: "draft", content: "text" }] },
    requester,
  );
  await executionApi.listIsolatedRuns({ spaceId: "sp/1" }, requester);
  await executionApi.getIsolatedRun("iso/1", requester);
  await executionApi.executeIsolatedRun("iso/1", { provider: "openai", modelId: "gpt-5" }, requester);
  await executionApi.revealIsolatedRun("iso/1", requester);
  await executionApi.shredIsolatedRun("iso/1", requester);

  // 23-29: Collaborations (7)
  await executionApi.createCollaboration(
    "sp/1",
    { goal: "Audit", participants: [{ botId: "b1" }, { botId: "b2" }] },
    requester,
  );
  await executionApi.listCollaborations("sp/1", requester);
  await executionApi.getCollaboration("col/1", requester);
  await executionApi.stepCollaboration("col/1", { synthesize: true }, requester);
  const sseReceived: unknown[] = [];
  await executionApi.runCollaboration("col/1", (ev) => sseReceived.push(ev), undefined, requester);
  await executionApi.resumeCollaboration("col/1", requester);
  await executionApi.cancelCollaboration("col/1", requester);

  // 30-33: Browser (4)
  await executionApi.createBrowserSession("sp/1", { viewport: { width: 1280, height: 720 } }, requester);
  await executionApi.executeBrowserAction("sp/1", { sessionId: "bs-1", action: "navigate", url: "https://example.com" }, requester);
  await executionApi.dispatchBrowserAction("sp/1", { effectId: "eff-b1", sessionId: "bs-1" }, requester);
  await executionApi.closeBrowserSession("sp/1", "bs/1", requester);

  assert.equal(calls.length + sseCalls.length, 33, "must cover all 33 execution routes");
  assert.equal(sseCalls.length, 1);
  assert.equal(sseCalls[0].path, "/api/collaborations/col%2F1/run");
  assert.equal(sseReceived.length, 1);

  const expectedSignatures = [
    "POST /api/spaces/sp%2F1/files/write",
    "POST /api/spaces/sp%2F1/files/dispatch",
    "POST /api/spaces/sp%2F1/files/undo",
    "POST /api/spaces/sp%2F1/files/undo-dispatch",
    "POST /api/spaces/sp%2F1/plans",
    "GET /api/spaces/sp%2F1/plans",
    "GET /api/plans/run%2F1",
    "POST /api/plans/run%2F1/steps/s%2F1/dispatch",
    "POST /api/plans/run%2F1/steps/s%2F1/verify",
    "POST /api/plans/run%2F1/assumptions/a%2F1/falsify",
    "POST /api/plans/run%2F1/replan",
    "POST /api/plans/run%2F1/reground",
    "GET /api/recipes/templates",
    "POST /api/spaces/sp%2F1/recipes/verify/rec%2F1/run",
    "GET /api/playbooks",
    "POST /api/spaces/sp%2F1/playbooks/deep-read-recalc/run",
    "POST /api/isolated-runs",
    "GET /api/isolated-runs?spaceId=sp%2F1",
    "GET /api/isolated-runs/iso%2F1",
    "POST /api/isolated-runs/iso%2F1/execute",
    "POST /api/isolated-runs/iso%2F1/reveal",
    "POST /api/isolated-runs/iso%2F1/shred",
    "POST /api/spaces/sp%2F1/collaborations",
    "GET /api/spaces/sp%2F1/collaborations",
    "GET /api/collaborations/col%2F1",
    "POST /api/collaborations/col%2F1/step",
    "POST /api/collaborations/col%2F1/resume",
    "POST /api/collaborations/col%2F1/cancel",
    "POST /api/spaces/sp%2F1/browser/session",
    "POST /api/spaces/sp%2F1/browser/action",
    "POST /api/spaces/sp%2F1/browser/dispatch",
    "DELETE /api/spaces/sp%2F1/browser/session/bs%2F1",
  ];
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.path}`),
    expectedSignatures,
  );
});

test("Lane2-FilesUndo: handles all 3 discriminated outcomes (Undone | PendingApproval | ConflictPreservedUserEdit)", async () => {
  const outcomes = [
    {
      status: "Undone" as const,
      effectId: "eff-1",
      undoEffectId: "ueff-1",
      targetPath: "/mount/a.md",
      restoredAction: "restored_content" as const,
      preHash: "a".repeat(64),
      postHash: "b".repeat(64),
    },
    {
      status: "PendingApproval" as const,
      effectId: "eff-2",
      undoEffectId: "ueff-2",
      targetPath: "/mount/b.md",
      state: "Prepared" as const,
      effectiveClass: "irreversible" as const,
    },
    {
      status: "ConflictPreservedUserEdit" as const,
      effectId: "eff-3",
      targetPath: "/mount/c.md",
      conflictPath: "/mount/.silan-conflict-undo-eff-3.md",
      expectedPostHash: "c".repeat(64),
      observedHash: "d".repeat(64),
      originalExisted: true,
    },
  ];

  let idx = 0;
  const { requester } = createSpyRequester(() => outcomes[idx++]);

  const r1 = await executionApi.undoSpaceFile("sp-1", { effectId: "eff-1" }, requester);
  assert.equal(r1.status, "Undone");
  if (r1.status === "Undone") assert.equal(r1.restoredAction, "restored_content");

  const r2 = await executionApi.undoSpaceFile("sp-1", { effectId: "eff-2" }, requester);
  assert.equal(r2.status, "PendingApproval");
  if (r2.status === "PendingApproval") assert.equal(r2.state, "Prepared");

  const r3 = await executionApi.undoSpaceFile("sp-1", { effectId: "eff-3" }, requester);
  assert.equal(r3.status, "ConflictPreservedUserEdit");
  if (r3.status === "ConflictPreservedUserEdit") {
    assert.match(r3.conflictPath, /\.silan-conflict-undo-/);
    assert.equal(r3.originalExisted, true);
  }
});

test("Lane2-GovernanceApi: verifies all 17 governance & security routes + strict body schemas", async () => {
  const { calls, requester } = createSpyRequester();

  // Secrets (2)
  await governanceApi.scanSecretText({ text: "hello", spaceId: "sp-1" }, requester);
  await governanceApi.scrubSecretAccident({ spaceId: "sp-1", literalText: "sk-test-1234", detectedKinds: ["openai"] }, requester);

  // Trust cells (6)
  await governanceApi.listSpaceTrustCells("sp/1", requester);
  await governanceApi.getTrustCell("cell/1", requester);
  await governanceApi.listTrustCellEvents("cell/1", { limit: 25 }, requester);
  await governanceApi.freezeTrustCell("cell/1", { unfreeze: true }, requester);
  await governanceApi.revokeTrustCell("cell/1", { reason: "Policy changed" }, requester);
  await governanceApi.resetTrustCell("cell/1", requester);

  // Mandates (4) & Deliberation flip (1)
  await governanceApi.createMandate({ spaceId: "sp-1", title: "Privacy", statement: "Keep local" }, requester);
  await governanceApi.listMandates({ spaceId: "sp/1" }, requester);
  await governanceApi.getMandate("m/1", requester);
  await governanceApi.flipMandate("m/1", { reason: "Superseded" }, requester);
  await governanceApi.flipDeliberation(
    "d/1",
    { flipConditionId: "fc-1", triggerEvidence: "Observed breach", flipLinkedMandate: true },
    requester,
  );

  // Workstreams drift (3) & Backup restore (1)
  await governanceApi.scanWorkstreamContracts("sp/1", { seedBaseline: true, maxDepth: 4 }, requester);
  await governanceApi.listWorkstreamDrift("sp/1", { workstreamId: "ws/1" }, requester);
  await governanceApi.ackWorkstreamDrift("sp/1", "ws/1", { generation: 2, cursor: 44 }, requester);
  await governanceApi.restoreEncryptedBackup(
    { archivePath: "/tmp/bak.slnbk", targetDir: "/tmp/restored", passphrase: "correct-horse-battery" },
    requester,
  );

  assert.equal(calls.length, 17, "must cover all 17 governance routes");
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.path}`),
    [
      "POST /api/secrets/scan",
      "POST /api/secrets/scrub-accident",
      "GET /api/spaces/sp%2F1/trust-cells",
      "GET /api/trust-cells/cell%2F1",
      "GET /api/trust-cells/cell%2F1/events?limit=25",
      "POST /api/trust-cells/cell%2F1/freeze",
      "POST /api/trust-cells/cell%2F1/revoke",
      "POST /api/trust-cells/cell%2F1/reset",
      "POST /api/mandates",
      "GET /api/mandates?spaceId=sp%2F1",
      "GET /api/mandates/m%2F1",
      "POST /api/mandates/m%2F1/flip",
      "POST /api/deliberations/d%2F1/flip",
      "POST /api/spaces/sp%2F1/workstreams/scan-contracts",
      "GET /api/spaces/sp%2F1/workstreams/drift?workstreamId=ws%2F1",
      "POST /api/spaces/sp%2F1/workstreams/ws%2F1/ack",
      "POST /api/backup/restore",
    ],
  );
  assert.deepEqual(calls[5].body, { unfreeze: true });
  assert.deepEqual(calls[6].body, { reason: "Policy changed" });
  assert.deepEqual(calls[16].body, {
    archivePath: "/tmp/bak.slnbk",
    targetDir: "/tmp/restored",
    passphrase: "correct-horse-battery",
  });
});

test("Lane2-ConnectorsNodesApi: verifies all 34 routes, { envelope } submit wrapper, and fetchUpstreamModels 404/405 legacy degradation", async () => {
  const { calls, requester } = createSpyRequester((_m, p) => {
    if (p === "/api/settings/model/fetch-models") {
      return { models: [{ id: "gpt-5", reasoning: true }], apiFormat: "openai-responses" };
    }
    return { ok: true };
  });

  // Connectors (12)
  await connectorsNodesApi.createConnectorAccount(
    { spaceId: "sp-1", kind: "email_imap_smtp", label: "Work", accountAddress: "a@b.com", config: { imapHost: "imap.b.com", imapPort: 993 }, authMode: "app_password" },
    requester,
  );
  await connectorsNodesApi.listConnectorAccounts({ spaceId: "sp/1" }, requester);
  await connectorsNodesApi.deleteConnectorAccount("acc/1", requester);
  await connectorsNodesApi.startConnectorOAuth("acc/1", { scopes: ["mail"] }, requester);
  await connectorsNodesApi.completeConnectorOAuthCallback("acc/1", { code: "c1", state: "s1" }, requester);
  await connectorsNodesApi.syncConnectorAccount("sp/1", "acc/1", { maxItems: 20 }, requester);
  await connectorsNodesApi.listConnectorItems("sp/1", "acc/1", { limit: 15 }, requester);
  await connectorsNodesApi.getConnectorItem("sp/1", "acc/1", "it/1", requester);
  await connectorsNodesApi.listConnectorDrafts("sp/1", "acc/1", requester);
  await connectorsNodesApi.saveConnectorDraft("sp/1", "acc/1", { draftKind: "email_send", email: { to: ["x@y.com"], subject: "Hi" } }, requester);
  await connectorsNodesApi.stageConnectorDraft("sp/1", "acc/1", { draftKind: "email_send", email: { to: ["x@y.com"], subject: "Hi" } }, requester);
  await connectorsNodesApi.dispatchConnectorDraft("sp/1", "acc/1", { draftId: "d1", effectId: "e1" }, requester);

  // MCP (12)
  await connectorsNodesApi.searchMcpCatalog({ q: "notes", category: "docs" }, requester);
  await connectorsNodesApi.listMcpConnectors({ spaceId: "sp/1", includeArchived: true }, requester);
  await connectorsNodesApi.createMcpConnector({ id: "mcp-1", label: "Docs", transport: "streamable_http", endpointUrl: "https://mcp.example.com" }, requester);
  await connectorsNodesApi.updateMcpConnector("mcp/1", { label: "Docs v2" }, requester);
  await connectorsNodesApi.deleteMcpConnector("mcp/1", requester);
  await connectorsNodesApi.connectMcpConnector("mcp/1", { spaceId: "sp-1" }, requester);
  await connectorsNodesApi.disconnectMcpConnector("mcp/1", { spaceId: "sp-1" }, requester);
  await connectorsNodesApi.startMcpOAuth("mcp/1", { spaceId: "sp-1" }, requester);
  await connectorsNodesApi.completeMcpOAuthCallback("mcp/1", { spaceId: "sp-1", code: "c2", state: "s2" }, requester);
  await connectorsNodesApi.listMcpConnectorTools("mcp/1", "sp/1", requester);
  await connectorsNodesApi.invokeMcpTool("sp/1", "mcp/1", { toolName: "read_doc", arguments: { id: "1" } }, requester);
  await connectorsNodesApi.dispatchMcpTool("sp/1", "mcp/1", { effectId: "e2" }, requester);

  // Nodes & Relay (9)
  await connectorsNodesApi.issueNodePairToken({ allowedSpaceIds: ["sp-1"], ttlSeconds: 180 }, requester);
  await connectorsNodesApi.pairExecutionNode(
    { pairToken: "tok_1234567890abcdef", name: "Mac mini", ed25519PubB64: "A".repeat(44), x25519PubB64: "B".repeat(44) },
    requester,
  );
  await connectorsNodesApi.listExecutionNodes({ spaceId: "sp/1", includeRevoked: true }, requester);
  await connectorsNodesApi.revokeExecutionNode("node/1", requester);
  await connectorsNodesApi.deleteExecutionNode("node/1", requester);
  await connectorsNodesApi.dispatchNodeTask("sp/1", { nodeId: "node-1", taskKind: "compute", effectClass: "reversible", payload: { x: 1 } }, requester);
  const env = {
    version: 1 as const,
    envelopeId: "env-1",
    senderPubId: "pub_sender_1234",
    recipientPubId: "pub_primary_1234",
    msgType: "TASK_RESULT" as const,
    leaseId: "lease-1",
    fencingToken: 7,
    authorityEpoch: 1,
    seqNo: 1,
    expiresAtMs: Date.now() + 60_000,
    ephemeralPubB64: "E".repeat(44),
    nonceB64: "N".repeat(32),
    ciphertextB64: "C".repeat(32),
    signatureB64: "S".repeat(88),
  };
  await connectorsNodesApi.submitNodeLeaseEnvelope("sp/1", "lease/1", { envelope: env }, requester);
  await connectorsNodesApi.listNodeLeases("sp/1", { includeResults: true }, requester);
  await connectorsNodesApi.getRelayStatus(requester);

  // Wave E0 fetchUpstreamModels (1)
  const fetched = await connectorsNodesApi.fetchUpstreamModels(
    { baseUrl: "https://api.example.com/v1", apiFormat: "openai-responses", secretName: "MY_KEY" },
    requester,
  );
  assert.equal(fetched.supported, true);
  assert.equal(fetched.models.length, 1);
  assert.equal(fetched.apiFormat, "openai-responses");

  assert.equal(calls.length, 34, "must cover all 34 connectors/MCP/nodes/E0 routes");
  const submitCall = calls.find((c) => c.path === "/api/spaces/sp%2F1/nodes/leases/lease%2F1/submit");
  assert.ok(submitCall, "submitNodeLeaseEnvelope call must exist");
  assert.deepEqual(submitCall.body, { envelope: env }, "must send exact { envelope } wrapper");

  // Legacy daemon 404 & 405 graceful degradation
  const legacy404 = createSpyRequester(() => {
    throw new SilanApiError(404, "NotFound", "Route not found");
  });
  const res404 = await connectorsNodesApi.fetchUpstreamModels({ baseUrl: "http://127.0.0.1:11434/v1" }, legacy404.requester);
  assert.deepEqual(res404, { supported: false, models: [], reason: "legacy_daemon_http_404" });

  const legacy405 = createSpyRequester(() => {
    throw new SilanApiError(405, "MethodNotAllowed", "Not allowed");
  });
  const res405 = await connectorsNodesApi.fetchUpstreamModels({ baseUrl: "http://127.0.0.1:11434/v1" }, legacy405.requester);
  assert.deepEqual(res405, { supported: false, models: [], reason: "legacy_daemon_http_405" });

  // Non-legacy errors (e.g. 401) must NOT be swallowed silently
  const auth401 = createSpyRequester(() => {
    throw new SilanApiError(401, "Unauthorized", "Login required");
  });
  await assert.rejects(
    () => connectorsNodesApi.fetchUpstreamModels({ baseUrl: "https://api.example.com/v1" }, auth401.requester),
    (err: unknown) => err instanceof SilanApiError && err.status === 401,
  );
});

test("Lane2-WSInvalidation & LOC caps: wsQueryPatcher <= 100 LOC, preserves legacy plan, and routes all 8 v0.4 WS families", () => {
  const caps: Record<string, number> = {
    "lib/v04Contracts.ts": 340,
    "api/executionApi.ts": 340,
    "api/governanceApi.ts": 320,
    "api/connectorsNodesApi.ts": 340,
    "lib/wsInvalidationMap.ts": 90,
    "lib/wsQueryPatcher.ts": 100,
    "hooks/useV04DomainQueries.ts": 260,
  };
  for (const [rel, maxLoc] of Object.entries(caps)) {
    const lines = fs.readFileSync(path.join(srcRoot, rel), "utf8").split("\n").length;
    assert.ok(lines <= maxLoc, `${rel} exceeds cap: ${lines} > ${maxLoc}`);
  }

  const cases: {
    type: string;
    spaceId: string | null;
    entityId?: string;
    payload?: Record<string, unknown>;
    mustInclude: readonly (readonly unknown[])[];
  }[] = [
    {
      type: "plan.step_verified",
      spaceId: "sp-1",
      entityId: "step-1",
      payload: { runId: "plan-9" },
      mustInclude: [queryKeys.spaceSnapshot("sp-1"), queryKeys.spacePlans("sp-1"), queryKeys.planRun("plan-9")],
    },
    {
      type: "trust_cell.auto_executed",
      spaceId: "sp-1",
      entityId: "cell-7",
      payload: { cellId: "cell-7" },
      mustInclude: [queryKeys.spaceSnapshot("sp-1"), queryKeys.trustCells("sp-1"), queryKeys.trustCellEvents("cell-7")],
    },
    {
      type: "connector.synced",
      spaceId: "sp-1",
      entityId: "acc-1",
      payload: {},
      mustInclude: [queryKeys.spaceSnapshot("sp-1"), queryKeys.connectorAccounts(), queryKeys.connectorItems("sp-1", "acc-1")],
    },
    {
      type: "connector.draft_staged",
      spaceId: "sp-1",
      entityId: "draft-1",
      payload: { accountId: "acc-1" },
      mustInclude: [queryKeys.spaceSnapshot("sp-1"), queryKeys.connectorAccounts(), queryKeys.connectorDrafts("sp-1", "acc-1")],
    },
    {
      type: "node.lease_dispatched",
      spaceId: "sp-1",
      entityId: "lease-1",
      payload: {},
      mustInclude: [queryKeys.workspaceBootstrap, queryKeys.spaceSnapshot("sp-1"), queryKeys.nodes(), queryKeys.nodeLeases("sp-1"), queryKeys.relayStatus],
    },
    {
      type: "isolated_run.executed",
      spaceId: "sp-1",
      entityId: "iso-1",
      payload: {},
      mustInclude: [queryKeys.spend, queryKeys.isolatedRuns(), queryKeys.isolatedRuns("sp-1")],
    },
    {
      type: "playbook.executed",
      spaceId: "sp-1",
      entityId: "pb-1",
      payload: {},
      mustInclude: [queryKeys.workspaceBootstrap, queryKeys.spend, queryKeys.memories, queryKeys.spaceSnapshot("sp-1"), queryKeys.playbooks],
    },
    {
      type: "contract.changed",
      spaceId: "sp-1",
      payload: {},
      mustInclude: [queryKeys.spaceSnapshot("sp-1"), queryKeys.workstreamDrift("sp-1")],
    },
    {
      type: "workstream.acked",
      spaceId: "sp-1",
      payload: {},
      mustInclude: [queryKeys.spaceSnapshot("sp-1"), queryKeys.workstreamDrift("sp-1")],
    },
  ];

  for (const tc of cases) {
    const ev = {
      cursor: 10,
      type: tc.type,
      spaceId: tc.spaceId,
      entityId: tc.entityId,
      authorityEpoch: 1,
      timestampMs: Date.now(),
      payload: tc.payload ?? {},
    };
    const invalidated: (readonly unknown[])[] = [];
    const fakeQc = {
      invalidateQueries: async (arg?: { queryKey?: readonly unknown[] }) => {
        if (arg?.queryKey) invalidated.push(arg.queryKey);
      },
    };
    const applied = applyDaemonEventToQueryClient(fakeQc, ev);
    const full = planFullDaemonEventInvalidation(ev);
    assert.deepEqual(applied, full);
    for (const expectedKey of tc.mustInclude) {
      assert.ok(
        invalidated.some((k) => JSON.stringify(k) === JSON.stringify(expectedKey)),
        `Event '${tc.type}' did not invalidate expected key ${JSON.stringify(expectedKey)}; got ${JSON.stringify(invalidated)}`,
      );
    }
  }

  // Legacy planDaemonEventInvalidation stays untouched for perf-and-bugs.test.ts compatibility
  assert.deepEqual(
    planDaemonEventInvalidation({
      cursor: 11,
      type: "plan.created",
      spaceId: "sp-1",
      authorityEpoch: 1,
      timestampMs: Date.now(),
      payload: {},
    }),
    { fullReset: false, keys: [queryKeys.spaceSnapshot("sp-1")] },
  );
});

test("Lane2-LazyQueries: all 12 domain hooks fire strictly ZERO requests when enabled=false or spaceId=null, and fetch on demand when enabled=true", async () => {
  const { calls, requester } = createSpyRequester((_m, reqPath) => {
    if (reqPath.includes("/plans")) return { plans: [{ id: "p1" }] };
    if (reqPath === "/api/playbooks") return { playbooks: [{ id: "pb1" }] };
    if (reqPath === "/api/recipes/templates") return { templates: [{ id: "t1" }] };
    if (reqPath.startsWith("/api/isolated-runs")) return { runs: [{ id: "i1" }] };
    if (reqPath.includes("/collaborations")) return { collaborations: [{ run: { id: "c1" } }] };
    if (reqPath.includes("/trust-cells")) return { cells: [{ id: "tc1" }] };
    if (reqPath.includes("/workstreams/drift")) return { spaceId: "sp-1", workstreamId: null, alerts: [{ relPath: "a.ts" }] };
    if (reqPath.startsWith("/api/connectors/accounts")) return { accounts: [{ id: "acc1" }] };
    if (reqPath.startsWith("/api/mcp/catalog")) return { entries: [{ name: "cat1" }] };
    if (reqPath.startsWith("/api/mcp/connectors")) return { connectors: [{ id: "mc1" }] };
    if (reqPath.startsWith("/api/nodes")) return { nodes: [{ id: "n1" }] };
    if (reqPath === "/api/relay/status") return { ok: true, activeRelaySubscriptions: [], connectedDirectNodes: [], primaryPubId: "p" };
    return {};
  });

  const qc = createSilanQueryClient();
  const unsubs: (() => void)[] = [];
  try {
    // 1. Cold boot simulation: ALL 12 observers mounted with enabled: false -> strictly 0 requests!
    const coldOptions = [
      domainQueries.spacePlansQueryOptions("sp-1", { enabled: false, requester }),
      domainQueries.playbooksQueryOptions({ enabled: false, requester }),
      domainQueries.recipeTemplatesQueryOptions({ enabled: false, requester }),
      domainQueries.isolatedRunsQueryOptions({ enabled: false, spaceId: "sp-1", requester }),
      domainQueries.collaborationsQueryOptions("sp-1", { enabled: false, requester }),
      domainQueries.trustCellsQueryOptions("sp-1", { enabled: false, requester }),
      domainQueries.workstreamDriftQueryOptions("sp-1", { enabled: false, requester }),
      domainQueries.connectorsQueryOptions({ enabled: false, spaceId: "sp-1", requester }),
      domainQueries.mcpCatalogQueryOptions({ enabled: false, q: "git", requester }),
      domainQueries.mcpConnectorsQueryOptions({ enabled: false, spaceId: "sp-1", requester }),
      domainQueries.nodesQueryOptions({ enabled: false, spaceId: "sp-1", requester }),
      domainQueries.relayStatusQueryOptions({ enabled: false, requester }),
      // Also space-scoped queries with null spaceId even when enabled: true -> strictly 0 requests!
      domainQueries.spacePlansQueryOptions(null, { enabled: true, requester }),
      domainQueries.collaborationsQueryOptions(null, { enabled: true, requester }),
      domainQueries.trustCellsQueryOptions(null, { enabled: true, requester }),
      domainQueries.workstreamDriftQueryOptions(null, { enabled: true, requester }),
    ];

    for (const opt of coldOptions) {
      const obs = new QueryObserver(qc, opt as never);
      unsubs.push(obs.subscribe(() => {}));
    }
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(calls.length, 0, `cold boot disabled observers must fire 0 requests, got ${calls.length}`);

    // 2. On-demand activation: each of the 12 queries fetches cleanly when enabled: true
    const activeOptions = [
      domainQueries.spacePlansQueryOptions("sp-1", { enabled: true, requester }),
      domainQueries.playbooksQueryOptions({ enabled: true, requester }),
      domainQueries.recipeTemplatesQueryOptions({ enabled: true, requester }),
      domainQueries.isolatedRunsQueryOptions({ enabled: true, spaceId: "sp-1", requester }),
      domainQueries.collaborationsQueryOptions("sp-1", { enabled: true, requester }),
      domainQueries.trustCellsQueryOptions("sp-1", { enabled: true, requester }),
      domainQueries.workstreamDriftQueryOptions("sp-1", { enabled: true, requester }),
      domainQueries.connectorsQueryOptions({ enabled: true, spaceId: "sp-1", requester }),
      domainQueries.mcpCatalogQueryOptions({ enabled: true, q: "git", requester }),
      domainQueries.mcpConnectorsQueryOptions({ enabled: true, spaceId: "sp-1", requester }),
      domainQueries.nodesQueryOptions({ enabled: true, spaceId: "sp-1", requester }),
      domainQueries.relayStatusQueryOptions({ enabled: true, requester }),
    ];

    const results = await Promise.all(activeOptions.map((opt) => qc.fetchQuery(opt as never)));
    assert.equal(calls.length, 12, "each of the 12 lazy queries must execute exactly 1 request on demand");
    assert.equal(results.length, 12);
  } finally {
    for (const u of unsubs) u();
    qc.clear();
  }
});

test("B9: runCollaboration ALWAYS consumes SSE (meta/executor/round/done/error), works without onEvent, rejects non-SSE transport before dispatch, and honors AbortSignal", async () => {
  const sseChunks = [
    'event: meta\ndata: {"runId":"col-1"}\n\n',
    'event: executor\ndata: {"type":"delta","botId":"bot-a","text":"step 1"}\n\n',
    'event: round\ndata: {"round":{"id":"r1","roundIndex":1},"run":{"id":"col-1","status":"running"},"summary":{"runId":"col-1"}}\n\n',
    'event: done\ndata: {"run":{"id":"col-1","status":"converged"},"summary":{"runId":"col-1","status":"converged"}}\n\n',
  ];

  const makeRealSseTransport = (chunks: readonly string[], onCancel?: () => void) => {
    const jsonCalls: string[] = [];
    const ssePaths: string[] = [];
    const requester = {
      async request<T>(_m: string, p: string): Promise<T> {
        jsonCalls.push(p);
        return {} as T;
      },
      async streamSse(
        reqPath: string,
        _body: unknown,
        onEvent: (ev: Parameters<typeof consumeSseStream>[1] extends (e: infer E) => void ? E : never) => void,
        signal?: AbortSignal,
      ): Promise<void> {
        ssePaths.push(reqPath);
        const enc = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const ch of chunks) controller.enqueue(enc.encode(ch));
            controller.close();
          },
          cancel() {
            onCancel?.();
          },
        });
        const res = new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        });
        await consumeSseStream(res, onEvent, signal);
      },
    };
    return { jsonCalls, ssePaths, requester };
  };

  // 1. With onEvent callback -> receives full collaboration vocabulary (meta, executor, round, done) + returns done payload
  const t1 = makeRealSseTransport(sseChunks);
  const seen: string[] = [];
  const done1 = await executionApi.runCollaboration("col/1", (ev) => seen.push(ev.type), undefined, t1.requester);
  assert.deepEqual(seen, ["meta", "executor", "round", "done"]);
  assert.equal(t1.jsonCalls.length, 0, "must NEVER fall back to JSON request");
  assert.deepEqual(t1.ssePaths, ["/api/collaborations/col%2F1/run"]);
  assert.equal((done1?.run as { status?: string })?.status, "converged");

  // 2. Without onEvent callback -> STILL consumes SSE (zero JSON fallback) and returns done payload cleanly
  const t2 = makeRealSseTransport(sseChunks);
  const done2 = await executionApi.runCollaboration("col/2", undefined, undefined, t2.requester);
  assert.equal(t2.jsonCalls.length, 0, "omitting onEvent must NEVER fall back to JSON request");
  assert.deepEqual(t2.ssePaths, ["/api/collaborations/col%2F2/run"]);
  assert.equal((done2?.summary as { runId?: string })?.runId, "col-1");

  // 3. SSE error event propagates as SilanApiError even when onEvent is omitted
  const tErr = makeRealSseTransport([
    'event: error\ndata: {"status":409,"error":"BudgetExhausted","message":"Run budget exceeded"}\n\n',
    'event: done\ndata: {"run":{"id":"col-err","status":"budget_exhausted"},"summary":{"runId":"col-err"}}\n\n',
  ]);
  await assert.rejects(
    () => executionApi.runCollaboration("col-err", undefined, undefined, tErr.requester),
    (err: unknown) => err instanceof SilanApiError && err.status === 409 && err.code === "BudgetExhausted",
  );

  // 4. Rejects incompatible transport lacking streamSse BEFORE issuing ANY network call
  let requestCalls = 0;
  const jsonOnlyTransport = {
    async request<T>(): Promise<T> {
      requestCalls += 1;
      return {} as T;
    },
  };
  await assert.rejects(
    () => executionApi.runCollaboration("col-bad", undefined, undefined, jsonOnlyTransport),
    /IncompatibleExecutionTransport|streamSse/,
  );
  assert.equal(requestCalls, 0, "must reject non-SSE transport BEFORE any network request");

  // 5. Honors AbortSignal (cancels underlying stream & stops dispatching further events)
  let cancelled = false;
  const ac = new AbortController();
  const abortEvents: string[] = [];
  const abortRequester = {
    async request<T>(): Promise<T> {
      throw new Error("should not call JSON request");
    },
    async streamSse(
      _p: string,
      _b: unknown,
      onEvent: Parameters<typeof consumeSseStream>[1],
      signal?: AbortSignal,
    ): Promise<void> {
      const enc = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode('event: meta\ndata: {"runId":"col-abort"}\n\n'));
          c.enqueue(enc.encode('event: round\ndata: {"round":{"id":"r2"}}\n\n'));
        },
        cancel() {
          cancelled = true;
        },
      });
      await consumeSseStream(
        new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }),
        onEvent,
        signal,
      );
    },
  };
  const abortedResult = await executionApi.runCollaboration(
    "col-abort",
    (ev) => {
      abortEvents.push(ev.type);
      if (ev.type === "meta") ac.abort();
    },
    { signal: ac.signal },
    abortRequester,
  );
  assert.equal(cancelled, true, "AbortSignal must cancel underlying SSE ReadableStream");
  assert.deepEqual(abortEvents, ["meta"], "events after abort must not be dispatched");
  assert.equal(abortedResult, null);
});

test("B10: Executable contract parity between v04Contracts/silanTypes fixtures and real daemon Zod schemas & scanner", () => {
  // 1. Starter templates match packages/ports/src/templates/space-recipes.ts (audience, summary, capabilities.verificationRecipes)
  assert.ok(STARTER_SPACE_RECIPES.length >= 4);
  for (const tpl of STARTER_SPACE_RECIPES) {
    const typed: StarterSpaceRecipeTemplate = tpl;
    assert.equal(typeof typed.audience, "string");
    assert.equal(typeof typed.summary, "string");
    assert.ok(Array.isArray(typed.capabilities.verificationRecipes));
    assert.equal("description" in typed, false);
    assert.equal("recipes" in typed, false);
  }

  // 2. PlaybookDefinition fixture (steps[].title) validates strictly against PlaybookDefinitionSchema
  const playbookFixture: PlaybookDefinition = {
    id: "pb_deep_read_recalc",
    version: "1.0.0",
    name: "Deep Read & Recalc",
    description: "Extract numeric claims and verify arithmetic consistency.",
    inputs: [{ name: "sources", description: "Source documents", required: true }],
    steps: [
      {
        id: "step_extract",
        title: "Extract numeric claims",
        description: "Collect all figures and units from source texts.",
        kind: "extract",
        requiredInputs: ["sources"],
      },
    ],
    acceptanceChecklist: [{ id: "chk_1", label: "All totals reconcile", required: true }],
    replanHints: ["Re-check unit conversions if mismatch > 1%"],
  };
  const parsedPlaybook = PlaybookDefinitionSchema.parse(playbookFixture);
  assert.equal(parsedPlaybook.steps[0].title, "Extract numeric claims");

  // 3. Secret scan findings (PreSendSecretScanner -> kind/start/end/maskedPreview) AND OutboundLeakVerdictSchema parity
  const scanner = new PreSendSecretScanner();
  const syntheticKey = ["sk", "proj", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"].join("-");
  const scanRes: ScanSecretResponse = scanner.scan(`token=${syntheticKey}`);
  assert.equal(scanRes.clean, false);
  assert.equal(scanRes.findings.length, 1);
  assert.equal(scanRes.findings[0].kind, "openai_api_key");
  assert.equal(typeof scanRes.findings[0].start, "number");
  assert.equal(typeof scanRes.findings[0].end, "number");
  assert.equal(typeof scanRes.findings[0].maskedPreview, "string");
  assert.equal("ruleId" in scanRes.findings[0], false);
  assert.equal("view" in scanRes.findings[0], false);
  assert.equal("confidence" in scanRes.findings[0], false);

  const leakVerdictFixture: OutboundLeakVerdict = {
    action: "block",
    findings: [
      {
        ruleId: "openai-api-key",
        kind: "openai_api_key",
        view: "raw",
        confidence: "high",
        maskedPreview: "sk-proj-***",
      },
    ],
    scrubbedText: "token=[REDACTED]",
  };
  assert.equal(OutboundLeakVerdictSchema.parse(leakVerdictFixture).action, "block");

  // 4. Collaboration evidence, evidenceHints & open BotHarness ("acp" + future slug) parity
  const evidenceFixture: CollaborationEvidenceItem = {
    id: "ev_1",
    kind: "file_diff",
    sourceRef: "apps/web/src/api/executionApi.ts",
    verifiedContentHash: "a".repeat(64),
    summary: "Updated runCollaboration to consume SSE unconditionally",
  };
  assert.equal(CollaborationEvidenceItemSchema.parse(evidenceFixture).kind, "file_diff");

  const stepFixture: CollaborationStepBody = {
    position: "verify",
    synthesize: false,
    evidenceHints: [
      { kind: "file_excerpt", sourceRef: "apps/web/src/api/sseStream.ts", lineStart: 1, lineEnd: 40 },
    ],
  };
  assert.equal(CollaborationStepBodySchema.parse(stepFixture).evidenceHints?.[0].sourceRef, "apps/web/src/api/sseStream.ts");

  const collabCreateFixture: CollaborationCreateBody = {
    goal: "Review streaming protocol",
    participants: [
      { botId: "bot_a", harness: "acp", provider: "openai", modelId: "gpt-5" },
      { botId: "bot_b", harness: "custom-harness:v2", provider: "anthropic", modelId: "claude-sonnet-4-5" },
    ],
  };
  const parsedCollab = CollaborationCreateBodySchema.parse(collabCreateFixture);
  assert.equal(parsedCollab.participants[0].harness, "acp");
  assert.equal(parsedCollab.participants[1].harness, "custom-harness:v2");

  // 5. BotHarness open slug helper & well-known list include "acp" and accept future slugs
  assert.ok(WELL_KNOWN_BOT_HARNESSES.includes("acp"));
  for (const h of ["acp", "model", "codex", "future-agent:2.0"]) {
    assert.equal(isValidBotHarness(h), true);
    assert.equal(BotHarnessSchema.parse(h), h);
  }
  assert.equal(isValidBotHarness("Invalid Harness!"), false);
});

test("B11: Parameterized React Query keys isolate filter variants (includeRevoked, registryUrl, includeArchived) AND prefix WS invalidation clears all variants", async () => {
  const { calls, requester } = createSpyRequester((_m, reqPath) => {
    if (reqPath.startsWith("/api/nodes")) {
      const revoked = reqPath.includes("includeRevoked=true");
      return { nodes: revoked ? [{ id: "n1" }, { id: "n-revoked" }] : [{ id: "n1" }] };
    }
    if (reqPath.startsWith("/api/mcp/catalog")) {
      return { entries: [{ name: reqPath }] };
    }
    if (reqPath.startsWith("/api/mcp/connectors")) {
      const archived = reqPath.includes("includeArchived=true");
      return { connectors: archived ? [{ id: "mc1" }, { id: "mc-arch" }] : [{ id: "mc1" }] };
    }
    if (reqPath.startsWith("/api/isolated-runs")) {
      return { runs: [{ id: "iso-1" }] };
    }
    return {};
  });

  const qc = createSilanQueryClient();
  try {
    // 1. nodes: includeRevoked=true then false (AND reverse order on sp-2) -> distinct keys & 2 distinct fetches
    const nTrueOpts = domainQueries.nodesQueryOptions({ enabled: true, spaceId: "sp-1", includeRevoked: true, requester });
    const nFalseOpts = domainQueries.nodesQueryOptions({ enabled: true, spaceId: "sp-1", includeRevoked: false, requester });
    assert.notDeepEqual(nTrueOpts.queryKey, nFalseOpts.queryKey);
    const rTrue = await qc.fetchQuery(nTrueOpts);
    const rFalse = await qc.fetchQuery(nFalseOpts);
    assert.equal(rTrue.nodes.length, 2);
    assert.equal(rFalse.nodes.length, 1);

    const nRevFalse = await qc.fetchQuery(domainQueries.nodesQueryOptions({ enabled: true, spaceId: "sp-2", includeRevoked: false, requester }));
    const nRevTrue = await qc.fetchQuery(domainQueries.nodesQueryOptions({ enabled: true, spaceId: "sp-2", includeRevoked: true, requester }));
    assert.equal(nRevFalse.nodes.length, 1);
    assert.equal(nRevTrue.nodes.length, 2);

    // 2. mcpCatalog: different registryUrl -> distinct keys & 2 distinct fetches
    const catA = domainQueries.mcpCatalogQueryOptions({ enabled: true, q: "git", registryUrl: "https://reg-a.test", requester });
    const catB = domainQueries.mcpCatalogQueryOptions({ enabled: true, q: "git", registryUrl: "https://reg-b.test", requester });
    assert.notDeepEqual(catA.queryKey, catB.queryKey);
    const resA = await qc.fetchQuery(catA);
    const resB = await qc.fetchQuery(catB);
    assert.notEqual(resA[0].name, resB[0].name);

    // 3. mcpConnectors & isolatedRuns: includeArchived=true vs false -> distinct keys & distinct fetches
    const mcTrue = domainQueries.mcpConnectorsQueryOptions({ enabled: true, spaceId: "sp-1", includeArchived: true, requester });
    const mcFalse = domainQueries.mcpConnectorsQueryOptions({ enabled: true, spaceId: "sp-1", includeArchived: false, requester });
    assert.notDeepEqual(mcTrue.queryKey, mcFalse.queryKey);
    assert.equal((await qc.fetchQuery(mcTrue)).length, 2);
    assert.equal((await qc.fetchQuery(mcFalse)).length, 1);

    const isoTrue = domainQueries.isolatedRunsQueryOptions({ enabled: true, spaceId: "sp-1", includeArchived: true, requester });
    const isoFalse = domainQueries.isolatedRunsQueryOptions({ enabled: true, spaceId: "sp-1", includeArchived: false, requester });
    assert.notDeepEqual(isoTrue.queryKey, isoFalse.queryKey);
    await qc.fetchQuery(isoTrue);
    await qc.fetchQuery(isoFalse);
    assert.equal(calls.length, 10, "each distinct filter variant must trigger its own fetch");

    // 4. Prefix WS invalidation marks BOTH filter variants stale/invalidated simultaneously
    applyDaemonEventToQueryClient(qc, {
      cursor: 100,
      type: "node.revoked",
      spaceId: "sp-1",
      authorityEpoch: 2,
      timestampMs: Date.now(),
      payload: {},
    });
    assert.equal(qc.getQueryState(nTrueOpts.queryKey)?.isInvalidated, true);
    assert.equal(qc.getQueryState(nFalseOpts.queryKey)?.isInvalidated, true);

    applyDaemonEventToQueryClient(qc, {
      cursor: 101,
      type: "mcp.updated",
      spaceId: "sp-1",
      authorityEpoch: 2,
      timestampMs: Date.now(),
      payload: {},
    });
    assert.equal(qc.getQueryState(catA.queryKey)?.isInvalidated, true);
    assert.equal(qc.getQueryState(catB.queryKey)?.isInvalidated, true);
    assert.equal(qc.getQueryState(mcTrue.queryKey)?.isInvalidated, true);
    assert.equal(qc.getQueryState(mcFalse.queryKey)?.isInvalidated, true);

    applyDaemonEventToQueryClient(qc, {
      cursor: 102,
      type: "isolated_run.executed",
      spaceId: "sp-1",
      authorityEpoch: 2,
      timestampMs: Date.now(),
      payload: {},
    });
    assert.equal(qc.getQueryState(isoTrue.queryKey)?.isInvalidated, true);
    assert.equal(qc.getQueryState(isoFalse.queryKey)?.isInvalidated, true);
  } finally {
    qc.clear();
  }
});

test("B12: ModelRoutingSection exact probe binding, enabled-only gateway selection, staleness guard & serialized gateway mutation queue", async () => {
  const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const gwOllamaDisabled = {
    id: "gw-1",
    providerId: "ollama-local",
    label: "Ollama A",
    baseUrl: "http://127.0.0.1:11434/v1",
    secretName: null,
    enabled: false,
    models: [{ id: "qwen2.5:14b", contextWindow: 32768, maxTokens: 16384, reasoning: false, cost: zeroCost }],
  };
  const gwOllamaEnabled = {
    id: "gw-2",
    providerId: "ollama-local-2",
    label: "Ollama B",
    baseUrl: "http://127.0.0.1:11435/v1/",
    secretName: null,
    enabled: true,
    models: [{ id: "deepseek-r1:14b", contextWindow: 32768, maxTokens: 16384, reasoning: true, cost: zeroCost }],
  };
  const ollamaSpec = {
    id: "ollama",
    kind: "local" as const,
    endpoint: "http://127.0.0.1:11434/v1",
    models: [{ id: "qwen2.5:14b", tier: "日常推荐" as const }],
  };

  // 1. Enabled-only gateway selection skips disabled gateway & resolves exact target
  const resolved = resolveProviderProbeTarget({
    spec: ollamaSpec,
    gateways: [gwOllamaDisabled, gwOllamaEnabled],
  });
  assert.equal(resolved.enabledLocalGateway?.id, "gw-2");
  assert.deepEqual(resolved.target, {
    providerId: "ollama-local-2",
    baseUrl: "http://127.0.0.1:11435/v1/",
    modelId: "deepseek-r1:14b",
  });

  // Lone disabled gateway MUST NOT match enabledLocalGateway
  const onlyDisabled = resolveProviderProbeTarget({ spec: ollamaSpec, gateways: [gwOllamaDisabled] });
  assert.equal(onlyDisabled.enabledLocalGateway, null);

  // 2. Exact (providerId, baseUrl, modelId) probe key binding & invalidation on mutation
  const kA = makeProbeBindingKey({ providerId: "ollama-local", baseUrl: "http://127.0.0.1:11434/v1", modelId: "qwen2.5:14b" });
  const kB = makeProbeBindingKey({ providerId: "ollama-local-2", baseUrl: "http://127.0.0.1:11435/v1/", modelId: "deepseek-r1:14b" });
  const kOpenAi = makeProbeBindingKey({ providerId: "openai", baseUrl: "https://api.openai.com/v1", modelId: "gpt-5" });
  assert.notEqual(kA, kB);
  assert.equal(kB, "ollama-local-2::http://127.0.0.1:11435/v1::deepseek-r1:14b");

  const evicted = invalidateProbeEntriesByProvider(
    { [kA]: "reachable", [kB]: "reachable", [kOpenAi]: "reachable" },
    ["ollama-local-2"],
  );
  assert.equal(evicted[kB], undefined, "mutated gateway probe entry must be evicted");
  assert.equal(evicted[kA], "reachable");
  assert.equal(evicted[kOpenAi], "reachable");

  // 3. Stale in-flight probe completion rejected if config generation or probe nonce advanced
  assert.equal(shouldAcceptProbeResult(1, 1, 2, 2), true);
  assert.equal(shouldAcceptProbeResult(1, 2, 2, 2), false, "config change during probe must reject stale result");
  assert.equal(shouldAcceptProbeResult(1, 1, 2, 3), false, "newer probe on same key must reject older completion");

  // 4. Serialized gateway mutation queue: rapidly disabling A then B NEVER restores A
  let state = {
    defaultProvider: "gw-a-prov" as string | null,
    defaultModelId: "m1" as string | null,
    customGateways: [
      { id: "gw-a", providerId: "gw-a-prov", label: "A", baseUrl: "https://a.test/v1", secretName: null, enabled: true, models: [{ id: "m1", contextWindow: 8192, maxTokens: 4096, reasoning: false, cost: zeroCost }] },
      { id: "gw-b", providerId: "gw-b-prov", label: "B", baseUrl: "https://b.test/v1", secretName: null, enabled: true, models: [{ id: "m2", contextWindow: 8192, maxTokens: 4096, reasoning: false, cost: zeroCost }] },
    ],
  };
  const queue = createSerializedSettingsQueue(() => state, (next) => { state = next; });
  const submittedPayloads: boolean[][] = [];
  const disableById = (id: string, delayMs: number) =>
    queue.enqueue(async (cur) => {
      const nextGateways = cur.customGateways.map((g) => (g.id === id ? { ...g, enabled: false } : g));
      await new Promise((r) => setTimeout(r, delayMs));
      submittedPayloads.push(nextGateways.map((g) => g.enabled));
      return { nextState: { ...cur, customGateways: nextGateways }, result: true };
    });

  // Fire both rapid toggles concurrently (A takes longer than B!)
  await Promise.all([disableById("gw-a", 30), disableById("gw-b", 5)]);
  assert.deepEqual(submittedPayloads, [
    [false, true],
    [false, false],
  ], "disabling B rapidly after A must read updated state and NEVER restore A");
  assert.deepEqual(state.customGateways.map((g) => g.enabled), [false, false]);
});

test("B13: SpaceHomeView mergeRecentSpaceItems surfaces a newer note ahead of 3 older threads (by updatedAtMs, rawBlocks, or relative updatedAt)", () => {
  const persona = { id: "silan", name: "Silan", roleLabel: "主脑", isRole: false };
  const mkThread = (id: string, title: string, updatedAtMs: number) => ({
    id,
    title,
    scopeKind: "space" as const,
    spaceId: "sp-1",
    persona,
    turns: [],
    updatedAtMs,
  });
  const now = 1_700_000_000_000;
  const threads = [
    mkThread("th-1", "旧对话 1", now - 300_000),
    mkThread("th-2", "旧对话 2", now - 200_000),
    mkThread("th-3", "旧对话 3", now - 100_000),
  ];

  // 1. Note with newer rawBlocks attribution timestamp beats all 3 older threads
  const newerNote = {
    id: "note-new",
    spaceId: "sp-1",
    title: "刚刚更新的动态笔记",
    summary: "正文",
    revision: 2,
    updatedAt: "刚刚",
    wordCount: "120 字",
    blocks: [],
    rawBlocks: [
      {
        id: "b1",
        kind: "paragraph" as const,
        content: "hello",
        author: "user" as const,
        attribution: { author: "user" as const, actorId: "u1", createdAtMs: now - 500_000, updatedAtMs: now - 10_000, revision: 2 },
      },
    ],
  };
  const merged1 = mergeRecentSpaceItems(threads, [newerNote], { limit: 3, nowMs: now });
  assert.equal(merged1.length, 3);
  assert.equal(merged1[0].kind, "note");
  assert.equal(merged1[0].id, "note-new");
  assert.deepEqual(merged1.map((i) => i.id), ["note-new", "th-3", "th-2"]);

  // 2. Note with only relative updatedAt string ("刚刚") also sorts ahead of older threads
  const relativeNote = {
    id: "note-rel",
    spaceId: "sp-1",
    title: "相对时间笔记",
    summary: "",
    revision: 1,
    updatedAt: "刚刚",
    wordCount: "20 字",
    blocks: [],
  };
  assert.equal(resolveNoteUpdatedAtMs(relativeNote, now), now);
  const merged2 = mergeRecentSpaceItems(threads, [relativeNote], { limit: 3, nowMs: now });
  assert.equal(merged2[0].kind, "note");
  assert.equal(merged2[0].id, "note-rel");
});
