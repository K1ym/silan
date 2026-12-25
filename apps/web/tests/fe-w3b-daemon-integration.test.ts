import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDefaultPricingSurfaceSpec,
  buildFreightTierEvolutionProposal,
} from "../src/features/personal-software/personal-software-helpers.ts";
import { createThreadStateLedger } from "../src/state/index.ts";
import {
  DaemonApiError,
  SilanDaemonClient,
  createW3aClient,
  createW3bClient,
} from "../src/transport/index.ts";

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const DAEMON_URL = env.SILAN_W3B_DAEMON_URL;
const DAEMON_TOKEN = env.SILAN_W3B_DAEMON_TOKEN;
const SPACE_ID = env.SILAN_W3B_SPACE_ID;

function makeClients() {
  assert.ok(DAEMON_URL && DAEMON_TOKEN && SPACE_ID, "Isolated FE-W3b daemon env vars required");
  assert.ok(!DAEMON_URL.includes(":4731"), "Isolated test daemon must NEVER touch production port :4731");
  const ledger = createThreadStateLedger();
  const daemon = new SilanDaemonClient({
    baseUrl: DAEMON_URL,
    getAuthToken: () => DAEMON_TOKEN,
  });
  const shreddedCalls: Array<{ spaceId?: string; compartmentId?: string }> = [];
  const w3b = createW3bClient(daemon, {
    onShredded410: (shredded, hint) => {
      shreddedCalls.push({ spaceId: hint?.spaceId, compartmentId: shredded.compartmentId });
      ledger.reconcileShredded410(shredded, hint);
    },
  });
  const w3a = createW3aClient(daemon);
  return { daemon, w3b, w3a, ledger, shreddedCalls, spaceId: SPACE_ID };
}

function buildMinimalValidPdfBase64(text: string): string {
  const safe = text.replace(/[()\\]/g, "");
  const streamBody = `BT /F1 12 Tf 72 720 Td (${safe}) Tj ET`;
  const pdf = [
    "%PDF-1.4",
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >> endobj",
    `4 0 obj << /Length ${Buffer.byteLength(streamBody, "utf8")} >> stream\n${streamBody}\nendstream endobj`,
    "%%EOF",
  ].join("\n");
  return Buffer.from(pdf, "utf8").toString("base64");
}

test("[FE-W3b · Today Pinned Widgets] persists GET/POST/PATCH/DELETE, enforces <=4 soft cap hint, and blocks Mode A Shared Space pinning", async () => {
  const { w3b, w3a, spaceId } = makeClients();

  const initial = await w3b.listTodayWidgets();
  assert.equal(initial.recommendedMaxWidgets, 4);
  assert.equal(initial.exceedsRecommendedCap, false);

  const createdIds: string[] = [];
  for (let i = 1; i <= 5; i += 1) {
    const pinned = await w3b.pinTodayWidget({
      title: `今日测算卡片 #${i}`,
      spaceId,
      surfaceSpec: {
        ...buildDefaultPricingSurfaceSpec(`surf_w_${i}`),
        title: `今日测算卡片 #${i}`,
      },
    });
    createdIds.push(pinned.widget.id);
    if (i <= 4) {
      assert.equal(pinned.exceedsRecommendedCap, false);
    } else {
      assert.equal(pinned.exceedsRecommendedCap, true);
      assert.ok(pinned.softCapHint && pinned.softCapHint.length > 0);
    }
  }

  // Reorder 2nd widget to position 0 & rename
  const moved = await w3b.updateTodayWidget(createdIds[1]!, {
    title: "置顶冷链核价器",
    position: 0,
  });
  assert.equal(moved.widget.title, "置顶冷链核价器");

  const listed = await w3b.listTodayWidgets();
  assert.equal(listed.widgets[0]?.id, createdIds[1]);
  assert.equal(listed.exceedsRecommendedCap, true);

  // Unpin excess so <= 4
  const unpinned = await w3b.unpinTodayWidget(createdIds[4]!);
  assert.equal(unpinned.deleted, true);

  const afterUnpin = await w3b.listTodayWidgets();
  assert.equal(afterUnpin.widgets.length, 4);
  assert.equal(afterUnpin.exceedsRecommendedCap, false);

  // Mode A Shared Space MUST be rejected (403 SharedSpaceTodayWidgetBlocked)
  const shared = await w3a.createSharedSpace({
    name: "共享空间隔离测试",
    description: "验证 Mode A 共享空间小组件不可钉选至个人今日",
  });
  await assert.rejects(
    () =>
      w3b.pinTodayWidget({
        title: "违规跨界卡片",
        spaceId: shared.space.id,
        surfaceSpec: buildDefaultPricingSurfaceSpec("surf_shared_block"),
      }),
    (err: unknown) => err instanceof DaemonApiError && err.status === 403,
  );
});

test("[FE-W3b · Infinite Canvas & C1 Personal Software] creates/patches canvas, round-trips .canvas export/import, and evolves rules while preserving historical records & manualOverrides", async () => {
  const { w3b, spaceId } = makeClients();
  const initialSpec = buildDefaultPricingSurfaceSpec("surf_evolve_e2e");

  const validRes = await w3b.validateSurfaceSpec(initialSpec);
  assert.equal(validRes.valid, true);
  assert.ok(validRes.markdown && validRes.markdown.includes("鲜花冷链补货核价器"));

  const created = await w3b.createCanvas(spaceId, {
    title: "冷链采购排期画布",
    kind: "evidence_board",
    nodes: [
      {
        id: "node_intro",
        type: "text",
        x: 40,
        y: 40,
        width: 260,
        height: 140,
        text: "白玫瑰进货要点",
      },
      {
        id: "node_calc",
        type: "text",
        x: 360,
        y: 40,
        width: 300,
        height: 190,
        text: initialSpec.title,
        silan: { surfaceSpec: initialSpec },
      },
    ],
    edges: [{ id: "edge_1", fromNode: "node_intro", toNode: "node_calc", label: "输入参数" }],
  });
  assert.equal(created.canvas.revision, 1);

  // Move node & add edge via PATCH
  const patched = await w3b.patchCanvas(spaceId, created.canvas.id, {
    baseRevision: 1,
    operations: [
      { op: "move_node", nodeId: "node_calc", x: 420, y: 95 },
      {
        op: "upsert_node",
        node: {
          id: "node_supplier",
          type: "text",
          x: 420,
          y: 320,
          width: 260,
          height: 120,
          text: "森屿洋桔梗备选",
        },
      },
      {
        op: "upsert_edge",
        edge: { id: "edge_2", fromNode: "node_calc", toNode: "node_supplier", label: "比价" },
      },
    ],
  });
  assert.equal(patched.canvas.revision, 2);
  assert.equal(patched.canvas.nodes.length, 3);
  assert.equal(patched.canvas.edges.length, 2);

  // Obsidian .canvas export -> import round-trip
  const exported = await w3b.exportJsonCanvas(spaceId, created.canvas.id);
  assert.equal(exported.nodes.length, 3);
  assert.equal(exported.edges.length, 2);

  const imported = await w3b.importJsonCanvas(spaceId, {
    title: "导入核验画布",
    canvas: exported,
  });
  assert.equal(imported.canvas.nodes.length, 3);

  const listedCanvases = await w3b.listCanvases(spaceId);
  assert.ok(listedCanvases.canvases.length >= 2);

  // C1 Three-layer separation: save frozen record #1 (v1), then lock human manualOverrides unit_price = 235
  const rec1 = await w3b.savePersonalAppRecord(spaceId, created.canvas.id, "node_calc", {
    label: "历史账单 #1",
    inputOverrides: { unit_price: 240, qty: 10, loss_rate: 0.03 },
    lockManualOverrides: false,
  });
  assert.equal(rec1.record.ruleVersionUsed, 1);
  assert.equal(rec1.record.immutable, true);

  await w3b.savePersonalAppRecord(spaceId, created.canvas.id, "node_calc", {
    label: "店主手改单价记录",
    inputOverrides: { unit_price: 235 },
    lockManualOverrides: true,
  });

  const proposal = buildFreightTierEvolutionProposal(68);
  const previewRes = await w3b.previewSurfaceRuleEvolution(spaceId, created.canvas.id, "node_calc", {
    proposal,
  });
  assert.equal(previewRes.preview.privilegeDelta, "none");
  assert.deepEqual(previewRes.preview.grantedNewCapabilities, []);
  assert.equal(previewRes.preview.persistedToDisk, false);
  assert.equal(previewRes.preview.preservedHumanOverrides.unit_price, 235);
  assert.equal(previewRes.preview.untouchedHistoricalRecordIds.length, 2);

  // Reject leaves ruleVersion = 1
  const rejected = await w3b.resolveSurfaceRuleEvolution(spaceId, created.canvas.id, "node_calc", {
    decision: "reject",
    proposal,
    applyToActiveRecord: false,
  });
  assert.equal(rejected.result.applied, false);
  assert.equal(rejected.result.ruleVersion, 1);

  // Adopt upgrades to ruleVersion = 2 while strictly preserving manualOverrides & historical records
  const adopted = await w3b.resolveSurfaceRuleEvolution(spaceId, created.canvas.id, "node_calc", {
    decision: "adopt",
    proposal,
    applyToActiveRecord: false,
  });
  assert.equal(adopted.result.applied, true);
  assert.equal(adopted.result.ruleVersion, 2);
  assert.equal(adopted.result.privilegeDelta, "none");
  assert.equal(adopted.result.preservedHumanOverrides.unit_price, 235);
  assert.equal(adopted.result.untouchedHistoricalRecordCount, 2);

  const afterLayers = await w3b.getPersonalAppRecords(spaceId, created.canvas.id, "node_calc");
  assert.equal(afterLayers.ruleVersion, 2);
  assert.equal(afterLayers.manualOverrides.unit_price, 235);
  assert.equal(afterLayers.records.length, 2);
  assert.equal(afterLayers.records[0]?.ruleVersionUsed, 1);
  assert.equal(afterLayers.records[0]?.derivedOutputs.subtotal, rec1.record.derivedOutputs.subtotal);
});

test("[FE-W3b · Multimodal, Email Drafts & Payments 2PC] parses PDF/CSV attachments, previews/cancels email draft, and enforces payment 2PC reject=0 debit + budget limit update", async () => {
  const { daemon, w3b, spaceId } = makeClients();

  // 1. Multimodal CSV + PDF parsing via /api/attachments/parse
  const parsed = await w3b.parseAttachments([
    {
      kind: "table",
      format: "csv",
      filename: "flowers.csv",
      text: "flower,supplier,price\nWhite Rose,Qinghe,240\nLisianthus,Senyu,185\n",
    },
    {
      kind: "pdf",
      filename: "coldchain.pdf",
      dataBase64: buildMinimalValidPdfBase64("ColdChain Schedule 0715"),
    },
  ]);
  assert.equal(parsed.attachments.length, 2);
  assert.equal(parsed.attachments[0]?.kind, "table");
  assert.equal(parsed.attachments[1]?.kind, "pdf");
  assert.match(parsed.dynamicContextBlock, /Qinghe/);
  assert.match(parsed.dynamicContextBlock, /ColdChain Schedule 0715/);

  // 2. Email connector draft pre-send verification & cancel (0 external send)
  const accRes = await daemon.sendJson<{ account: { id: string } }>("POST", "/api/connectors/accounts", {
    body: {
      spaceId,
      kind: "email_imap_smtp",
      label: "门店工作邮箱",
      accountAddress: "shop@linxi.example",
      authMode: "app_password",
      appPassword: "mock-app-password-for-stage-only",
      config: {
        imapHost: "imap.linxi.example",
        imapPort: 993,
        imapSecure: true,
        smtpHost: "smtp.linxi.example",
        smtpPort: 465,
        smtpSecure: true,
        mailbox: "INBOX",
      },
    },
  });

  const stagedDraft = await w3b.stageConnectorDraft(spaceId, accRes.account.id, {
    draftKind: "email_send",
    email: {
      to: ["dispatch@qinghe.example"],
      cc: [],
      bcc: [],
      subject: "确认明早冷链到货 12 扎",
      text: "请于明早 07:15 抵达门店冷库二号位，谢谢。",
      attachments: [],
    },
  });
  assert.equal(stagedDraft.staged, true);

  const previewRes = await w3b.previewEmailDraft(stagedDraft.draft.id);
  assert.equal(previewRes.preview.subject, "确认明早冷链到货 12 扎");
  assert.deepEqual(previewRes.preview.to, ["dispatch@qinghe.example"]);
  assert.equal(previewRes.preview.leakFirewall.safeToSend, true);

  const cancelled = await w3b.cancelConnectorDraft(stagedDraft.draft.id);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.effectReleased, true);

  // 3. Payment 2PC: reject guarantees 0 debit; budget_increase approval updates space limits
  const proposedPay = await w3b.proposePayment({
    spaceId,
    actionKind: "payment",
    recipientOrTarget: "青禾冷链物流",
    amountUsd: 16.5,
    currency: "USD",
    amountDisplay: "$16.50",
    recurrence: "one_time",
    memo: "早班冷链配送费",
    budgetScope: "space",
  });
  assert.equal(proposedPay.staged, true);
  assert.equal(proposedPay.request.status, "prepared");

  const rejectedPay = await w3b.resolvePayment(proposedPay.request.id, {
    decision: "reject",
    note: "改由到店自提",
  });
  assert.equal(rejectedPay.decision, "reject");
  assert.equal(rejectedPay.request.status, "rejected");
  assert.equal(rejectedPay.effectCancelled?.released, true);

  const afterRejectList = await w3b.listPayments({ spaceId });
  assert.equal(afterRejectList.budget?.spaceDailySpentUsd, 0, "Rejected payment MUST result in 0 debit");

  const budgetProp = await w3b.proposePayment({
    spaceId,
    actionKind: "budget_increase",
    recipientOrTarget: "本空间付款限额调整",
    amountUsd: 120,
    currency: "USD",
    amountDisplay: "单日 $120 / 月度 $2400",
    recurrence: "none",
    memo: "旺季备货临时提升限额",
    budgetScope: "space",
    targetDailyLimitUsd: 120,
    targetMonthlyLimitUsd: 2400,
  });
  const approvedBudget = await w3b.resolvePayment(budgetProp.request.id, { decision: "approve" });
  assert.equal(approvedBudget.request.status, "settled");
  assert.equal(approvedBudget.budget?.spaceDailyLimitUsd, 120);
  assert.equal(approvedBudget.budget?.spaceMonthlyLimitUsd, 2400);
});

test("[FE-W3b · B3 Nodes, 410 Tombstone Closure & Upgrade Snapshots] lists/revokes nodes, reconciles 410 tombstone on shredded space, and creates/verifies upgrade snapshots", async () => {
  const { daemon, w3b, ledger, shreddedCalls, spaceId } = makeClients();

  // 1. Relay status, standby inbox, and pair + revoke real execution node
  const relayStatus = await w3b.getRelayStatus();
  assert.equal(relayStatus.ok, true);
  assert.ok(Array.isArray(relayStatus.relaySessions));

  const standby = await w3b.listStandbyInbox({ spaceId });
  assert.equal(standby.ok, true);
  assert.equal(standby.persistence, "in_memory_ephemeral");

  const pairTok = await daemon.sendJson<{ pairToken: string }>("POST", "/api/nodes/pair-token", {
    body: { allowedSpaceIds: [spaceId] },
  });
  const randomBase64 = (len: number): string => {
    const bytes = new Uint8Array(len);
    globalThis.crypto.getRandomValues(bytes);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]!);
    return btoa(bin);
  };
  const fakeEd25519 = randomBase64(32);
  const fakeX25519 = randomBase64(32);
  const paired = await daemon.sendJson<{ node: { id: string; name: string } }>("POST", "/api/nodes/pair", {
    body: {
      pairToken: pairTok.pairToken,
      name: "门店副机 MacBook",
      ed25519PubB64: fakeEd25519,
      x25519PubB64: fakeX25519,
      transportMode: "direct_private",
    },
  });

  const nodesBefore = await w3b.listNodes();
  assert.ok(nodesBefore.nodes.some((n) => n.id === paired.node.id));

  const revoked = await w3b.revokeNode(paired.node.id);
  assert.equal(revoked.node.status, "revoked");

  const nodesAfter = await w3b.listNodes({ includeRevoked: false });
  assert.equal(nodesAfter.nodes.some((n) => n.id === paired.node.id), false);

  // 2. 410 CompartmentShredded tombstone closure through w3b-client -> ThreadStateLedger
  const ephemeralSpace = await daemon.sendJson<{ space: { id: string; compartmentId: string } }>(
    "POST",
    "/api/spaces",
    { body: { name: "即将彻底遗忘的空间", description: "验证 w3b-client 410 墓碑闭环" } },
  );
  ledger.registerThread(ephemeralSpace.space.id, "conv_shred_test", {
    compartmentId: ephemeralSpace.space.compartmentId,
    initialCursor: 0,
  });
  await daemon.sendJson("POST", `/api/compartments/${encodeURIComponent(ephemeralSpace.space.compartmentId)}/shred`);

  await assert.rejects(
    () => w3b.listCanvases(ephemeralSpace.space.id),
    (err: unknown) => err instanceof DaemonApiError && err.status === 410,
  );
  assert.ok(
    shreddedCalls.some((c) => c.spaceId === ephemeralSpace.space.id),
    "w3b-client MUST route HTTP 410 CompartmentShredded into onShredded410 -> ledger.reconcileShredded410",
  );
  assert.ok(
    ledger.getSnapshot().shreddedSpaceIds.includes(ephemeralSpace.space.id),
    "ThreadStateLedger MUST tombstone the shredded space upon w3b 410 response",
  );

  // 3. Atomic pre-upgrade snapshot creation, listing & rollback verification
  const snapCreated = await w3b.createUpgradeSnapshot({
    fromVersion: "0.5.6",
    toVersion: "0.5.7",
  });
  assert.ok(snapCreated.snapshot.snapshotId.length > 0);
  assert.ok(snapCreated.snapshot.entriesCount >= 1);

  const snapList = await w3b.listUpgradeSnapshots();
  assert.ok(snapList.snapshots.some((s) => s.snapshotId === snapCreated.snapshot.snapshotId));

  const rolledBack = await w3b.rollbackUpgradeSnapshot(snapCreated.snapshot.snapshotId);
  assert.equal(rolledBack.restartRequired, true);
  assert.equal(rolledBack.rollback.snapshotId, snapCreated.snapshot.snapshotId);
  assert.ok(rolledBack.rollback.verifiedChecksums >= 1);
});
