import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDaemon } from "../apps/daemon/src/index.ts";
import type { DaemonAuthContext, DaemonAuthRequest } from "../apps/daemon/src/types.ts";
import {
  SurfaceDataBindingSchema,
  SurfaceSpecV1Schema,
  surfaceSpecToCleanMarkdown,
} from "../packages/contracts/src/v055-surface.ts";
import {
  PersonalSoftwareArtifactLayersSchema,
  RECOMMENDED_MAX_TODAY_WIDGETS,
  SharedSpaceWithdrawalReceiptSchema,
  SurfaceRuleEvolutionProposalSchema,
  TodayWidgetListResponseSchema,
} from "../packages/contracts/src/v056-personal-software.ts";
import { encryptSharedSpacePayload, makeSharedSpaceRecordId, sealE2eeEnvelope } from "../packages/ports/src/index.ts";

const HUMAN_TOKEN = "tok_w3b_human_sovereign_123456";
const AGENT_TOKEN = "tok_w3b_agent_nonhuman_123456";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeDualRoleAuthenticator(getAgentSpaceId?: () => string | null) {
  return (req: DaemonAuthRequest): DaemonAuthContext => {
    const raw = req.authorization?.replace(/^Bearer\s+/i, "") ?? req.tokenHeader ?? "";
    if (raw === HUMAN_TOKEN) return { ok: true, principal: "human:owner", isHuman: true };
    if (raw === AGENT_TOKEN) {
      const spaceId = getAgentSpaceId?.() ?? null;
      return { ok: true, principal: "agent:silan", isHuman: false, ...(spaceId ? { spaceId } : {}) };
    }
    return { ok: false };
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

function scanDbBytesForCanary(dataDir: string, dbBase: string, canary: string): number {
  const needle = Buffer.from(canary, "utf8");
  let hits = 0;
  for (const suffix of ["", "-wal", "-shm"]) {
    const fp = path.join(dataDir, `${dbBase}${suffix}`);
    if (!fs.existsSync(fp)) continue;
    const buf = fs.readFileSync(fp);
    let idx = buf.indexOf(needle);
    while (idx !== -1) {
      hits += 1;
      idx = buf.indexOf(needle, idx + 1);
    }
  }
  return hits;
}

// ============================================================================
// 1. C1 End-to-End Quote Tool Journey (Offline Reopen, 3-Layer Separation,
//    Zero-Privilege-Escalation Rule Evolution, Adversarial Rejection)
// ============================================================================

test("W3B-C1-1: Quote tool full HTTP lifecycle — 240/360 frozen records, non-human 403, forged privilege/JS 400, reject->360, adopt->375 keeping 240 & price=12", async (t) => {
  const dataDir = makeTempDir("silan-w3b-quote-");
  let activeSpaceId: string | null = null;
  let daemon = await createDaemon({
    dataDir, host: "127.0.0.1", port: 0, authenticator: makeDualRoleAuthenticator(() => activeSpaceId),
  });
  t.after(async () => {
    await daemon.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const spRes = await apiJson<{ space: { id: string; compartmentId: string } }>(
    daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { name: "社区印刷小店" },
  );
  assert.equal(spRes.status, 201);
  const spaceId = spRes.data.space.id;
  activeSpaceId = spaceId;

  const specV1 = SurfaceSpecV1Schema.parse({
    version: 1, id: "surf_print_quote", title: "印刷报价单",
    primitive: {
      kind: "parameter_tuner",
      inputs: [
        { id: "price", label: "单价", value: 10, min: 1, max: 200, unit: "元" },
        { id: "qty", label: "数量", value: 20, min: 1, max: 2000, unit: "份" },
      ],
      derived: [{ id: "total", label: "合计", formula: "price * qty", unit: "元" }],
    },
  });

  // Agent creates canvas with initial quote tool
  const cnvRes = await apiJson<{ canvas: { id: string; revision: number } }>(
    daemon.url, AGENT_TOKEN, "POST", `/api/spaces/${spaceId}/canvases`,
    {
      title: "印刷报价看板",
      nodes: [{ id: "node_quote", type: "text", x: 0, y: 0, width: 380, height: 260, text: "", silan: { surfaceSpec: specV1 } }],
      edges: [],
    },
  );
  assert.equal(cnvRes.status, 201);
  const canvasId = cnvRes.data.canvas.id;

  // Human owner manually sets price=12 -> 240元
  const p1 = await apiJson<{ canvas: { revision: number } }>(
    daemon.url, HUMAN_TOKEN, "PATCH", `/api/spaces/${spaceId}/canvases/${canvasId}`,
    {
      baseRevision: cnvRes.data.canvas.revision,
      operations: [{
        op: "upsert_node",
        node: { id: "node_quote", type: "text", x: 0, y: 0, width: 380, height: 260, text: "", silan: { surfaceSpec: { ...specV1, state: { price: 12 } } } },
      }],
    },
  );
  assert.equal(p1.status, 200);

  // Close & reopen daemon (offline reopen survival)
  await daemon.close();
  daemon = await createDaemon({
    dataDir, host: "127.0.0.1", port: 0, authenticator: makeDualRoleAuthenticator(() => activeSpaceId),
  });

  // Save immutable Record #1 (240元) and Record #2 (360元 with qty=30)
  const r1 = await apiJson<{ record: { recordId: string; ruleVersionUsed: number; derivedOutputs: Record<string, number | null> } }>(
    daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/${spaceId}/canvases/${canvasId}/nodes/node_quote/records`,
    { label: "第一份报价" },
  );
  assert.equal(r1.status, 201);
  assert.equal(r1.data.record.derivedOutputs.total, 240);
  assert.equal(r1.data.record.ruleVersionUsed, 1);

  const p2 = await apiJson<{ canvas: { revision: number } }>(
    daemon.url, HUMAN_TOKEN, "PATCH", `/api/spaces/${spaceId}/canvases/${canvasId}`,
    {
      baseRevision: p1.data.canvas.revision,
      operations: [{
        op: "upsert_node",
        node: { id: "node_quote", type: "text", x: 0, y: 0, width: 380, height: 260, text: "", silan: { surfaceSpec: { ...specV1, state: { price: 12, qty: 30 } } } },
      }],
    },
  );
  assert.equal(p2.status, 200);

  const r2 = await apiJson<{ record: { recordId: string; derivedOutputs: Record<string, number | null> } }>(
    daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/${spaceId}/canvases/${canvasId}/nodes/node_quote/records`,
    { label: "第二份报价（初始v1）" },
  );
  assert.equal(r2.status, 201);
  assert.equal(r2.data.record.derivedOutputs.total, 360);

  const shippingProposal = SurfaceRuleEvolutionProposalSchema.parse({
    summary: "加入 15 元运费规则",
    addInputs: [{ id: "shipping_fee", label: "运费", value: 15, min: 0, max: 500, unit: "元" }],
    updateDerived: [{ id: "total", label: "合计", formula: "price * qty + shipping_fee", unit: "元" }],
  });

  // Adversarial 1: Non-human agent attempting to resolve/adopt evolution -> 403
  const nonHumanRes = await apiJson<{ error: string }>(
    daemon.url, AGENT_TOKEN, "POST", `/api/spaces/${spaceId}/canvases/${canvasId}/nodes/node_quote/evolve-rules/resolve`,
    { decision: "adopt", proposal: shippingProposal },
  );
  assert.equal(nonHumanRes.status, 403);

  // Adversarial 2: Forged privilege escalation & arbitrary JS formula -> 400
  for (const badProposal of [
    { ...shippingProposal, privilegeDelta: "write_directory" },
    { ...shippingProposal, grantedNewCapabilities: ["fs:write"] },
    { ...shippingProposal, requestsDirectoryAccess: true },
    { ...shippingProposal, requestsExternalEgress: true },
    { ...shippingProposal, requestsScriptExecution: true },
    { ...shippingProposal, updateDerived: [{ id: "total", label: "合计", formula: "eval('price * qty')" }] },
    { ...shippingProposal, updateDerived: [{ id: "total", label: "合计", formula: "price.constructor('return 1')()" }] },
  ]) {
    const badPrev = await apiJson(
      daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/${spaceId}/canvases/${canvasId}/nodes/node_quote/evolve-rules/preview`,
      { proposal: badProposal },
    );
    assert.equal(badPrev.status, 400, `Preview must reject forged/unsafe proposal: ${JSON.stringify(badProposal)}`);
    const badRes = await apiJson(
      daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/${spaceId}/canvases/${canvasId}/nodes/node_quote/evolve-rules/resolve`,
      { decision: "adopt", proposal: badProposal },
    );
    assert.equal(badRes.status, 400, `Resolve must reject forged/unsafe proposal: ${JSON.stringify(badProposal)}`);
  }

  // Valid preview: zero disk writes, 360 -> 375, price=12 preserved, frozen records untouched
  const prevRes = await apiJson<{
    preview: {
      persistedToDisk: boolean;
      activeBeforeOutputs: Record<string, number | null>;
      activeAfterOutputs: Record<string, number | null>;
      preservedHumanOverrides: Record<string, unknown>;
      untouchedHistoricalRecordIds: string[];
      privilegeDelta: string;
      grantedNewCapabilities: unknown[];
    };
  }>(
    daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/${spaceId}/canvases/${canvasId}/nodes/node_quote/evolve-rules/preview`,
    { proposal: shippingProposal },
  );
  assert.equal(prevRes.status, 200);
  assert.equal(prevRes.data.preview.persistedToDisk, false);
  assert.equal(prevRes.data.preview.activeBeforeOutputs.total, 360);
  assert.equal(prevRes.data.preview.activeAfterOutputs.total, 375);
  assert.equal(prevRes.data.preview.preservedHumanOverrides.price, 12);
  assert.deepStrictEqual(prevRes.data.preview.untouchedHistoricalRecordIds, [r1.data.record.recordId, r2.data.record.recordId]);
  assert.equal(prevRes.data.preview.privilegeDelta, "none");
  assert.deepStrictEqual(prevRes.data.preview.grantedNewCapabilities, []);

  // Reject keeps active=360 and first record=240
  const rejRes = await apiJson<{ result: { applied: boolean; ruleVersion: number; activeOutputs: Record<string, number | null> } }>(
    daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/${spaceId}/canvases/${canvasId}/nodes/node_quote/evolve-rules/resolve`,
    { decision: "reject", proposal: shippingProposal },
  );
  assert.equal(rejRes.status, 200);
  assert.equal(rejRes.data.result.applied, false);
  assert.equal(rejRes.data.result.ruleVersion, 1);
  assert.equal(rejRes.data.result.activeOutputs.total, 360);

  // Adopt upgrades rule to v2, active=375, price=12 preserved, frozen Record #1 stays 240, 0 new privileges
  const adoptRes = await apiJson<{
    result: {
      applied: boolean;
      ruleVersion: number;
      privilegeDelta: string;
      grantedNewCapabilities: unknown[];
      preservedHumanOverrides: Record<string, unknown>;
      activeOutputs: Record<string, number | null>;
      savedActiveRecord: { derivedOutputs: Record<string, number | null>; ruleVersionUsed: number } | null;
    };
  }>(
    daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/${spaceId}/canvases/${canvasId}/nodes/node_quote/evolve-rules/resolve`,
    { decision: "adopt", proposal: shippingProposal, applyToActiveRecord: true, activeRecordLabel: "第二份报价（含运费v2）" },
  );
  assert.equal(adoptRes.status, 200);
  assert.equal(adoptRes.data.result.applied, true);
  assert.equal(adoptRes.data.result.ruleVersion, 2);
  assert.equal(adoptRes.data.result.privilegeDelta, "none");
  assert.deepStrictEqual(adoptRes.data.result.grantedNewCapabilities, []);
  assert.equal(adoptRes.data.result.preservedHumanOverrides.price, 12);
  assert.equal(adoptRes.data.result.activeOutputs.total, 375);
  assert.equal(adoptRes.data.result.savedActiveRecord?.derivedOutputs.total, 375);

  const layersRes = await apiJson<{ layers: unknown }>(
    daemon.url, HUMAN_TOKEN, "GET", `/api/spaces/${spaceId}/canvases/${canvasId}/nodes/node_quote/records`,
  );
  assert.equal(layersRes.status, 200);
  const layers = PersonalSoftwareArtifactLayersSchema.parse(layersRes.data.layers);
  assert.equal(layers.ruleLayer.ruleVersion, 2);
  assert.equal(layers.humanOverrideLayer.manualOverrides.price, 12);
  assert.equal(layers.historicalRecordsLayer.records[0]!.derivedOutputs.total, 240);
  assert.equal(layers.historicalRecordsLayer.records[1]!.derivedOutputs.total, 360);
  assert.equal(layers.historicalRecordsLayer.records[2]!.derivedOutputs.total, 375);

  // Clean Markdown degradation preserves manual overrides & all frozen records with zero raw JSON
  const cnvAfter = await apiJson<{ canvas: { nodes: Array<{ id: string; silan?: { surfaceSpec?: unknown } }> } }>(
    daemon.url, HUMAN_TOKEN, "GET", `/api/spaces/${spaceId}/canvases/${canvasId}`,
  );
  const adoptedSpec = SurfaceSpecV1Schema.parse(cnvAfter.data.canvas.nodes[0]!.silan!.surfaceSpec);
  const degradedMd = surfaceSpecToCleanMarkdown(adoptedSpec, {
    ruleVersion: layers.ruleLayer.ruleVersion,
    manualOverrides: layers.humanOverrideLayer.manualOverrides,
    historicalRecords: layers.historicalRecordsLayer.records,
  });
  assert.match(degradedMd, /\*\*375 元\*\*/);
  assert.match(degradedMd, /total=240/);
  assert.match(degradedMd, /price \| 12 \| locked_by_human/);
  assert.equal(degradedMd.includes('"primitive"'), false);

  // Real compartment shred erases surface_app_records & surface_app_meta to 0 bytes
  const shredQuoteRes = await apiJson(
    daemon.url, HUMAN_TOKEN, "POST", `/api/compartments/${encodeURIComponent(spRes.data.space.compartmentId)}/shred`, {},
  );
  assert.equal(shredQuoteRes.status, 200);
  assert.equal(scanDbBytesForCanary(dataDir, "cognition.sqlite", "第二份报价（含运费v2）"), 0);
});

// ============================================================================
// 2. Read-Only SurfaceDataBinding Evaluation & Adversarial Rejection
// ============================================================================

test("W3B-C1-2: Read-only SurfaceDataBinding filters/sorts local data and blocks eval, URLs, __proto__, readOnly:false, and cross-space access", async (t) => {
  const dataDir = makeTempDir("silan-w3b-binding-");
  const daemon = await createDaemon({ dataDir, host: "127.0.0.1", port: 0, authenticator: makeDualRoleAuthenticator() });
  t.after(async () => {
    await daemon.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const spA = (await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { name: "Space A" })).data.space;
  const spB = (await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { name: "Space B" })).data.space;

  const noteA = daemon.noteStore.createNote({
    spaceId: spA.id, compartmentId: spA.compartmentId, title: "供货清单", author: "user", actorId: "human:owner",
    blocks: [{ kind: "table", content: "| item | cost | status |\n| :--- | ---: | :--- |\n| 铜版纸 | 120 | open |\n| 哑光纸 | 85 | open |\n| 特种纸 | 240 | closed |" }],
  });
  const noteB = daemon.noteStore.createNote({
    spaceId: spB.id, compartmentId: spB.compartmentId, title: "私密空间B", author: "user", actorId: "human:owner",
    blocks: [{ kind: "table", content: "| item | cost |\n| :--- | ---: |\n| SECRET_B | 999 |" }],
  });

  // Valid local note_table binding with filters + sort
  const okEval = await apiJson<{
    evaluation: { readOnly: boolean; allowArbitraryJsExpression: boolean; items: Array<{ item: string; cost: number }> };
  }>(
    daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/${spA.id}/surfaces/evaluate-binding`,
    {
      binding: {
        source: "note_table", noteId: noteA.id, readOnly: true, allowArbitraryJsExpression: false,
        filters: [{ field: "status", op: "eq", value: "open" }, { field: "cost", op: "gte", value: 80 }],
        sortBy: { field: "cost", direction: "asc" }, limit: 10,
      },
    },
  );
  assert.equal(okEval.status, 200);
  assert.equal(okEval.data.evaluation.readOnly, true);
  assert.equal(okEval.data.evaluation.allowArbitraryJsExpression, false);
  assert.deepStrictEqual(okEval.data.evaluation.items.map((r) => r.item), ["哑光纸", "铜版纸"]);

  // Adversarial schema rejections (400)
  for (const badBinding of [
    { source: "space_notes", readOnly: false },
    { source: "space_notes", allowArbitraryJsExpression: true },
    { source: "space_notes", filters: [{ field: "title", op: "contains", value: "eval('1+1')" }] },
    { source: "space_notes", filters: [{ field: "title", op: "eq", value: "https://evil.example/leak" }] },
    { source: "space_notes", filters: [{ field: "__proto__", op: "eq", value: "admin" }] },
    { source: "space_notes", sortBy: { field: "constructor", direction: "asc" } },
    { source: "space_notes", filters: [{ field: "title", op: "eq", value: "() => process.env" }] },
  ]) {
    assert.equal(SurfaceDataBindingSchema.safeParse(badBinding).success, false);
    const res = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/${spA.id}/surfaces/evaluate-binding`, { binding: badBinding });
    assert.equal(res.status, 400, `Binding must be rejected 400: ${JSON.stringify(badBinding)}`);
  }

  // Cross-Space binding.spaceId and cross-Space noteId -> 403
  const crossSpaceRes = await apiJson(
    daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/${spA.id}/surfaces/evaluate-binding`,
    { binding: { source: "space_notes", spaceId: spB.id } },
  );
  assert.equal(crossSpaceRes.status, 403);

  const crossNoteRes = await apiJson(
    daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/${spA.id}/surfaces/evaluate-binding`,
    { binding: { source: "note_table", noteId: noteB.id } },
  );
  assert.equal(crossNoteRes.status, 403);

  // DEF-05: space_memory_summary uses governed memoryStore read (excludes conversation, expired validToMs & suppressed)
  const now = Date.now();
  const baseMem = { compartmentId: spA.compartmentId, spaceId: spA.id, layer: "L1" as const, provenance: "stated" as const, evidenceQuote: "q", confidence: 0.9, validFromMs: now - 60_000 };
  daemon.memoryStore.upsertEntry({ ...baseMem, id: "mem_ok", scope: "space", title: "Active Fact", content: "Allowed summary" });
  daemon.memoryStore.upsertEntry({ ...baseMem, id: "mem_conv", scope: "conversation", conversationId: "conv_priv_1", title: "Private Conv", content: "Must exclude conv" });
  daemon.memoryStore.upsertEntry({ ...baseMem, id: "mem_exp", scope: "space", title: "Expired Fact", content: "Must exclude expired", validFromMs: now - 120_000, validToMs: now - 1_000 });
  daemon.memoryStore.upsertEntry({ ...baseMem, id: "mem_sup", scope: "space", title: "Suppressed SecretTopic", content: "Suppressed body" });
  daemon.memoryStore.addSuppression({ compartmentId: spA.compartmentId, scope: "space", spaceId: spA.id, topicPattern: "SecretTopic", reason: "user_suppress", createdBy: "human:owner", blockAllProvenance: true });
  const memBindRes = await apiJson<{ evaluation: { items: Array<{ id: string }> } }>(
    daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/${spA.id}/surfaces/evaluate-binding`,
    { binding: { source: "space_memory_summary" } },
  );
  assert.equal(memBindRes.status, 200);
  assert.deepStrictEqual(memBindRes.data.evaluation.items.map((i) => i.id), ["mem_ok"]);
  assert.deepStrictEqual(daemon.noteStore.evaluateReadOnlySurfaceBinding({ binding: { source: "space_memory_summary", readOnly: true, allowArbitraryJsExpression: false, refreshMode: "manual" }, targetSpaceId: spA.id }).items, []);

  // DEF-08: canvases & today block narrow sk- keys and Base64-encoded PATs via inspectSensitiveWritePayload
  const narrowSk = "sk-org-A1b2C3d4E5f6G7h8I9j0";
  const b64Pat = Buffer.from("ghp_1234567890abcdefghijklmnopqrstuvwxyz1234", "utf8").toString("base64");
  const cleanSpec = SurfaceSpecV1Schema.parse({ version: 1, id: "surf_sec", title: "Safe", primitive: { kind: "metric_strip", metrics: [{ id: "m1", label: "K", value: 1 }] } });
  for (const secretSample of [narrowSk, b64Pat]) {
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/${spA.id}/canvases`, { title: secretSample, nodes: [], edges: [] })).status, 400);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "PUT", "/api/today/note/2026-12-26", { markdown: `ref ${secretSample}` })).status, 400);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/today/widgets", { spaceId: spA.id, title: secretSample, surfaceSpec: cleanSpec })).status, 400);
  }
});

// ============================================================================
// 3. Today Pinned Widgets Persistence, Soft Cap (=4) & 0-Byte Forget
// ============================================================================

test("W3B-C1-3: Today pinned widgets survive restart, emit gentle hint past 4, enforce human-only access, and shred to 0 bytes", async (t) => {
  const dataDir = makeTempDir("silan-w3b-today-");
  let daemon = await createDaemon({ dataDir, host: "127.0.0.1", port: 0, authenticator: makeDualRoleAuthenticator() });
  t.after(async () => {
    await daemon.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const spA = (await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { name: "Space Keep" })).data.space;
  const spShred = (await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { name: "Space Shred" })).data.space;

  // Non-human denied 403
  assert.equal((await apiJson(daemon.url, AGENT_TOKEN, "GET", "/api/today/widgets")).status, 403);

  const makeWidgetSpec = (idx: number, title: string) => SurfaceSpecV1Schema.parse({
    version: 1, id: `surf_w_${idx}`, title,
    primitive: { kind: "metric_strip", metrics: [{ id: `m_${idx}`, label: "指标", value: idx * 10 }] },
  });

  const CANARY = "TODAY_WIDGET_ZERO_BYTE_SHRED_CANARY_773311";
  let pinnedShredWidgetId = "";
  for (let i = 1; i <= 5; i++) {
    const isShredTarget = i === 5;
    const title = isShredTarget ? `机密卡片 ${CANARY}` : `常用卡片 ${i}`;
    const pinRes = await apiJson<{
      widget: { id: string; position: number };
      totalPinned: number;
      recommendedMaxWidgets: number;
      exceedsRecommendedCap: boolean;
      softCapHint: string | null;
    }>(daemon.url, HUMAN_TOKEN, "POST", "/api/today/widgets", {
      spaceId: isShredTarget ? spShred.id : spA.id,
      title,
      surfaceSpec: makeWidgetSpec(i, title),
    });
    assert.equal(pinRes.status, 201);
    assert.equal(pinRes.data.recommendedMaxWidgets, RECOMMENDED_MAX_TODAY_WIDGETS);
    assert.equal(pinRes.data.exceedsRecommendedCap, i > 4);
    assert.equal(pinRes.data.softCapHint !== null, i > 4);
    if (isShredTarget) pinnedShredWidgetId = pinRes.data.widget.id;
  }

  // Reorder widget & verify persistence across daemon restart
  const patchRes = await apiJson<{ widget: { position: number } }>(
    daemon.url, HUMAN_TOKEN, "PATCH", `/api/today/widgets/${pinnedShredWidgetId}`, { position: 0 },
  );
  assert.equal(patchRes.status, 200);
  assert.equal(patchRes.data.widget.position, 0);

  await daemon.close();
  daemon = await createDaemon({ dataDir, host: "127.0.0.1", port: 0, authenticator: makeDualRoleAuthenticator() });

  const afterRestart = await apiJson(daemon.url, HUMAN_TOKEN, "GET", "/api/today/widgets");
  assert.equal(afterRestart.status, 200);
  const parsedList = TodayWidgetListResponseSchema.parse(afterRestart.data);
  assert.equal(parsedList.widgets.length, 5);
  assert.equal(parsedList.widgets[0]!.id, pinnedShredWidgetId);
  assert.equal(parsedList.exceedsRecommendedCap, true);

  // Shred source Space spShred via real Ring-0 compartment shred -> widget gone AND 0 bytes of CANARY in cognition.sqlite / -wal / -shm
  const shredRes = await apiJson(
    daemon.url,
    HUMAN_TOKEN,
    "POST",
    `/api/compartments/${encodeURIComponent(spShred.compartmentId)}/shred`,
    {},
  );
  assert.equal(shredRes.status, 200);

  const afterShred = TodayWidgetListResponseSchema.parse((await apiJson(daemon.url, HUMAN_TOKEN, "GET", "/api/today/widgets")).data);
  assert.equal(afterShred.widgets.length, 4);
  assert.equal(afterShred.exceedsRecommendedCap, false);
  assert.equal(afterShred.widgets.some((w) => w.id === pinnedShredWidgetId), false);
  assert.equal(scanDbBytesForCanary(dataDir, "cognition.sqlite", CANARY), 0, "Shredded space Today widget must leave 0 bytes on disk");

  // Unpin one remaining widget via DELETE /api/today/widgets/:widgetId
  const delRes = await apiJson<{ deleted: boolean }>(
    daemon.url, HUMAN_TOKEN, "DELETE", `/api/today/widgets/${afterShred.widgets[0]!.id}`,
  );
  assert.equal(delRes.status, 200);
  assert.equal(delRes.data.deleted, true);
  assert.equal(TodayWidgetListResponseSchema.parse((await apiJson(daemon.url, HUMAN_TOKEN, "GET", "/api/today/widgets")).data).widgets.length, 3);
});

// ============================================================================
// 4. Scoped Shared Space Honest Share Withdrawal & Incremental Sync Block
// ============================================================================

test("W3B-C1-4: Shared space withdraw-share blocks incremental sync & reads (403/409) and honestly states historical copies cannot be recalled", async (t) => {
  const dirA = makeTempDir("silan-w3b-share-a-");
  const dirB = makeTempDir("silan-w3b-share-b-");
  let daemonA = await createDaemon({ dataDir: dirA, host: "127.0.0.1", port: 0, authenticator: makeDualRoleAuthenticator() });
  const daemonB = await createDaemon({ dataDir: dirB, host: "127.0.0.1", port: 0, authenticator: makeDualRoleAuthenticator() });
  t.after(async () => {
    await daemonA.close().catch(() => {});
    await daemonB.close().catch(() => {});
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  });

  const idA = daemonA.sharedSpaceHub.getPublicIdentity();
  const idB = daemonB.sharedSpaceHub.getPublicIdentity();
  const allowlist = [new URL(daemonA.url).origin, new URL(daemonB.url).origin];

  const created = (await apiJson<{ sharedSpace: { spaceId: string; compartmentId: string } }>(
    daemonA.url, HUMAN_TOKEN, "POST", "/api/shared-spaces",
    { name: "限范围共创空间", displayName: "HostA", hostEndpointUrl: daemonA.url, allowPrivateLan: true, localAllowlist: allowlist },
  )).data.sharedSpace;
  const spaceId = created.spaceId;

  const inv = (await apiJson<{ inviteToken: string }>(daemonA.url, HUMAN_TOKEN, "POST", `/api/shared-spaces/${spaceId}/invites`, {})).data;
  const joined = (await apiJson<{ sharedSpace: { members: unknown[] }; keyEpoch: number; joinerEnvelope: unknown }>(
    daemonA.url, HUMAN_TOKEN, "POST", `/api/shared-spaces/${spaceId}/join`,
    { inviteToken: inv.inviteToken, pubId: idB.pubId, displayName: "PeerB", endpointUrl: daemonB.url, ed25519PubB64: idB.ed25519PubB64, x25519PubB64: idB.x25519PubB64 },
  )).data;

  assert.equal((await apiJson(daemonB.url, HUMAN_TOKEN, "POST", "/api/shared-spaces/join-peer", {
    spaceId, name: "限范围共创空间", hostPubId: idA.pubId, hostEd25519PubB64: idA.ed25519PubB64, hostX25519PubB64: idA.x25519PubB64,
    hostEndpointUrl: daemonA.url, keyEpoch: joined.keyEpoch,
    wrappedSpaceKeyB64: Buffer.from(JSON.stringify(joined.joinerEnvelope), "utf8").toString("base64"),
    members: joined.sharedSpace.members, allowPrivateLan: true, localAllowlist: allowlist,
  })).status, 201);

  // Publish one historical excerpt synced to Peer B before withdrawal
  const draft = (await apiJson<{ draft: { id: string } }>(
    daemonA.url, HUMAN_TOKEN, "POST", `/api/shared-spaces/${spaceId}/mode-b/drafts`,
    { title: "历史已外发摘要", excerptText: "HISTORICAL_DISCLOSED_COPY_V1" },
  )).data.draft;
  assert.equal((await apiJson(daemonA.url, HUMAN_TOKEN, "POST", `/api/shared-spaces/${spaceId}/publish-excerpt`, { draftId: draft.id, humanApproved: true })).status, 201);
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(daemonB.sharedSpaces.listSyncRecords(spaceId).some((r) => r.body === "HISTORICAL_DISCLOSED_COPY_V1"));

  // Non-human cannot withdraw sharing -> 403
  assert.equal((await apiJson(daemonA.url, AGENT_TOKEN, "POST", `/api/shared-spaces/${spaceId}/withdraw-share`, {})).status, 403);

  // Human withdraws sharing -> honest receipt with incrementalSyncBlocked & previouslyDisclosedCannotBeRecalled
  const withdrawRes = await apiJson<{ receipt: unknown }>(
    daemonA.url, HUMAN_TOKEN, "POST", `/api/shared-spaces/${spaceId}/withdraw-share`, { reason: "合作结束" },
  );
  assert.equal(withdrawRes.status, 200);
  const receipt = SharedSpaceWithdrawalReceiptSchema.parse(withdrawRes.data.receipt);
  assert.equal(receipt.shareWithdrawn, true);
  assert.equal(receipt.wholeSpaceWithdrawn, true);
  assert.equal(receipt.incrementalSyncBlocked, true);
  assert.equal(receipt.previouslyDisclosedCannotBeRecalled, true);
  assert.equal(receipt.newKeyEpoch, joined.keyEpoch + 1);
  assert.ok(receipt.revokedMemberPubIds.includes(idB.pubId));
  assert.match(receipt.honestBoundaryNote, /cannot be remotely recalled/i);

  // Immediate read/sync/publish/invite/ingest blocked (403/409)
  const readBlocked = await apiJson<{ previouslyDisclosedCannotBeRecalled: boolean; incrementalSyncBlocked: boolean }>(
    daemonA.url, HUMAN_TOKEN, "GET", `/api/shared-spaces/${spaceId}`,
  );
  assert.equal(readBlocked.status, 409);
  assert.equal(readBlocked.data.incrementalSyncBlocked, true);
  assert.equal(readBlocked.data.previouslyDisclosedCannotBeRecalled, true);

  assert.equal((await apiJson(daemonA.url, HUMAN_TOKEN, "POST", `/api/shared-spaces/${spaceId}/sync/pull`, {})).status, 409);
  assert.equal((await apiJson(daemonA.url, HUMAN_TOKEN, "POST", `/api/shared-spaces/${spaceId}/invites`, {})).status, 409);

  // Peer B attempting to push a new delta into withdrawn space -> 403 blocked!
  const oldKey = daemonB.sharedSpaces.loadSpaceKey(created.compartmentId, joined.keyEpoch)!;
  const lateRecId = makeSharedSpaceRecordId(spaceId, "postwithdraw01");
  const enc = encryptSharedSpacePayload({
    spaceKey: oldKey, spaceId, keyEpoch: joined.keyEpoch, spaceSeq: 99, recordId: lateRecId,
    payload: { kind: "excerpt", title: "Late", body: "SHOULD_BE_BLOCKED", sha256: "b".repeat(64), authorPubId: idB.pubId },
  });
  const lateEnv = sealE2eeEnvelope({
    sender: daemonB.sharedSpaceHub.selfIdentity, recipient: idA, msgType: "SPACE_SYNC_DELTA",
    leaseId: spaceId, fencingToken: joined.keyEpoch, authorityEpoch: daemonB.kernel.getAuthorityEpoch(),
    seqNo: daemonB.sharedSpaces.allocateOutboundSeq(spaceId, idA.pubId), expiresAtMs: Date.now() + 60_000,
    payload: { spaceId, spaceSeq: 99, recordId: lateRecId, recordKind: "excerpt", keyEpoch: joined.keyEpoch, nonceB64: enc.nonceB64, ciphertextB64: enc.ciphertextB64, createdAtMs: Date.now() },
  });
  const ingestBlocked = await apiJson<{ incrementalSyncBlocked: boolean; previouslyDisclosedCannotBeRecalled: boolean }>(
    daemonA.url, HUMAN_TOKEN, "POST", `/api/shared-spaces/${spaceId}/sync/ingest`, lateEnv,
  );
  assert.equal(ingestBlocked.status, 403);
  assert.equal(ingestBlocked.data.incrementalSyncBlocked, true);
  assert.equal(ingestBlocked.data.previouslyDisclosedCannotBeRecalled, true);

  // Withdrawal persists across daemon restart AND honest boundary holds (Peer B keeps pre-withdrawal copy)
  await daemonA.close();
  daemonA = await createDaemon({ dataDir: dirA, host: "127.0.0.1", port: 0, authenticator: makeDualRoleAuthenticator() });
  assert.equal((await apiJson(daemonA.url, HUMAN_TOKEN, "POST", `/api/shared-spaces/${spaceId}/sync/pull`, {})).status, 409);
  assert.equal((await apiJson(daemonA.url, HUMAN_TOKEN, "GET", `/api/shared-spaces/${spaceId}`)).status, 409);
  assert.ok(daemonB.sharedSpaces.listSyncRecords(spaceId).some((r) => r.body === "HISTORICAL_DISCLOSED_COPY_V1"));
});
