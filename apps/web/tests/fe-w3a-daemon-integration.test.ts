import assert from "node:assert/strict";
import test from "node:test";
import { extractTrialPreferenceFromMemory } from "../src/features/wiki-memory/wiki-memory-helpers.ts";
import {
  DaemonApiError,
  SilanDaemonClient,
  createW3aClient,
  isShareWithdrawn409,
} from "../src/transport/index.ts";

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const DAEMON_URL = env.SILAN_W3A_DAEMON_URL;
const DAEMON_TOKEN = env.SILAN_W3A_DAEMON_TOKEN;
const SPACE_ID = env.SILAN_W3A_SPACE_ID;

function makeClients() {
  assert.ok(DAEMON_URL && DAEMON_TOKEN && SPACE_ID, "Isolated FE-W3a daemon env vars required");
  assert.ok(!DAEMON_URL.includes(":4731"), "Isolated test daemon must NEVER touch production port :4731");
  const daemon = new SilanDaemonClient({
    baseUrl: DAEMON_URL,
    getAuthToken: () => DAEMON_TOKEN,
  });
  return { daemon, w3a: createW3aClient(daemon), spaceId: SPACE_ID };
}

test("[FE-W3a · Today] reads calendar/daily note, writes & rereads quick notes, and creates/toggles commitments on real isolated daemon", async () => {
  const { w3a, spaceId } = makeClients();
  const dateKey = "2026-05-18";
  const monthKey = "2026-05";

  const initialCal = await w3a.getTodayCalendar(monthKey);
  assert.equal(initialCal.month, monthKey);
  assert.ok(Array.isArray(initialCal.days), "Calendar days response must be an array");

  const initialSnap = await w3a.getTodayNote(dateKey);
  assert.equal(initialSnap.date, dateKey);
  assert.equal(initialSnap.note, null, "Unwritten date must honestly return null note");

  const saved = await w3a.upsertTodayNote(dateKey, {
    title: "2026-05-18 今日随手记",
    blocks: [
      { kind: "paragraph", content: "上午确认冷链二号车到货时间" },
      { kind: "paragraph", content: "下午整理新一批白玫瑰保鲜温度笔记" },
    ],
  });
  assert.equal(saved.note.revision, 1);
  assert.equal(saved.note.blocks.length, 2);

  const reread = await w3a.getTodayNote(dateKey);
  assert.ok(reread.note);
  assert.equal(reread.note.id, saved.note.id);
  assert.match(reread.note.blocks[0]?.content ?? "", /冷链二号车/);

  const calAfter = await w3a.getTodayCalendar(monthKey);
  const dayEntry = calAfter.days.find((d) => d.date === dateKey);
  assert.equal(dayEntry?.hasNote, true);

  // Create and toggle 我来跟进 / 对方跟进 commitments
  const mineCreated = await w3a.createCommitment({
    spaceId,
    direction: "owed_by_me",
    title: "发给客户本周鲜花配色清单",
    counterparty: "林溪",
  });
  const theirsCreated = await w3a.createCommitment({
    spaceId,
    direction: "owed_to_me",
    title: "确认周三上午送货门禁单",
    counterparty: "物业管家",
  });

  const listed = await w3a.listCommitments({ spaceId });
  assert.ok(listed.commitments.some((c) => c.id === mineCreated.commitment.id));
  assert.ok(listed.commitments.some((c) => c.id === theirsCreated.commitment.id));

  const fulfilled = await w3a.patchCommitment(mineCreated.commitment.id, { status: "fulfilled" });
  assert.equal(fulfilled.commitment.status, "fulfilled");

  const reopened = await w3a.patchCommitment(mineCreated.commitment.id, { status: "accepted" });
  assert.equal(reopened.commitment.status, "accepted");

  const surfacing = await w3a.getSurfacingCommitments({ spaceId, markSurfaced: false });
  assert.ok(Array.isArray(surfacing.items));
});

test("[FE-W3a · Wiki & Memory 2.0] verifies bidirectional wikilinks, retrieval availability, memory single-item permanent delete, and preference promotion", async () => {
  const { daemon, w3a, spaceId } = makeClients();

  // Create two linked notes in space so Wiki backlinks resolve cleanly
  const targetNote = await daemon.sendJson<{ note: { id: string; title: string } }>(
    "POST",
    `/api/spaces/${encodeURIComponent(spaceId)}/notes`,
    {
      body: {
        title: "冷链保鲜手册",
        tags: ["wiki"],
        blocks: [{ kind: "paragraph", content: "白玫瑰入库温度保持在 4 摄氏度左右，换水前斜剪花茎。" }],
      },
    },
  );
  const sourceNote = await daemon.sendJson<{ note: { id: string; title: string } }>(
    "POST",
    `/api/spaces/${encodeURIComponent(spaceId)}/notes`,
    {
      body: {
        title: "本周进货复盘",
        tags: ["wiki"],
        blocks: [{ kind: "paragraph", content: "具体处理步骤参见 [[冷链保鲜手册]] 中的预处理清单。" }],
      },
    },
  );

  const backlinks = await w3a.getWikiBacklinks(targetNote.note.id);
  assert.ok(backlinks.incoming.length >= 1, "Backlinks must detect incoming [[冷链保鲜手册]] reference");

  const lint = await w3a.getWikiLint(spaceId);
  assert.ok(typeof lint.scannedPages === "number");

  // Memory 2.0 retrieval availability & best-embedding honest status
  const avail = await w3a.getRetrievalAvailability({ spaceId });
  assert.ok(avail.retrievalMode === "hybrid" || avail.retrievalMode === "lexical_only");
  assert.ok(typeof avail.reason === "string" && avail.reason.length > 0);

  const bestEmb = await w3a.getBestEmbedding();
  assert.ok(bestEmb.retrievalMode === "hybrid" || bestEmb.retrievalMode === "lexical_only");

  // Create a memory entry, compile personal Wiki page from memory, inspect listWikiPages, then verify permanent memory deletion
  const createdMem = await daemon.sendJson<{ entry: { id: string; content: string } }>("POST", "/api/memory", {
    body: {
      spaceId,
      layer: "L1",
      scope: "space",
      title: "门店周末备货规律",
      content: "周五下午 16:00 前完成周末主花材预冷入库，避免周六早高峰缺货。",
      evidenceQuote: "周五下午 16:00 前完成周末主花材预冷入库",
      tags: ["备货"],
    },
  });

  const compileRes = await w3a.compileWiki({ spaceId });
  assert.ok(compileRes.batch.batchId.length > 0);
  const wikiPages = await w3a.listWikiPages({ spaceId });
  assert.ok(Array.isArray(wikiPages.pages));
  if (compileRes.batch.createdNoteIds.length > 0 || compileRes.batch.updatedNoteIds.length > 0) {
    assert.ok(wikiPages.pages.length >= 1, "Compiled wiki pages must appear in /api/wiki/pages");
    const undoRes = await w3a.undoWikiBatch(compileRes.batch.batchId);
    assert.equal(undoRes.batchId, compileRes.batch.batchId);
  }

  const memList = await w3a.listMemories({ spaceId, limit: 20 });
  assert.ok(memList.entries.some((e) => e.id === createdMem.entry.id));

  const searchRes = await w3a.hybridSearchMemories({
    query: "预冷入库",
    spaceId,
    limit: 10,
  });
  assert.ok(searchRes.hits.some((h) => h.memoryId === createdMem.entry.id));

  const deleted = await w3a.deleteMemoryPermanently(createdMem.entry.id);
  assert.equal(deleted.deleted, true);
  assert.ok(deleted.deletedRevisions >= 1);

  const memListAfter = await w3a.listMemories({ spaceId, limit: 20 });
  assert.equal(
    memListAfter.entries.some((e) => e.id === createdMem.entry.id),
    false,
    "Permanently deleted memory must no longer appear in listMemories",
  );

  // Preference trial sample generation & promotion to L0
  const sampleRes = await w3a.createPreferenceSamples(spaceId, {
    dimension: "density",
    promptContext: "给客户写一段简短清爽的到货通知",
    sampleCount: 2,
    locale: "zh",
  });
  assert.ok(sampleRes.sampleSet.samples.length >= 2);
  const firstSample = sampleRes.sampleSet.samples[0]!;

  const promoted = await w3a.promotePreferenceSample(spaceId, {
    dimension: sampleRes.sampleSet.dimension,
    level: firstSample.level,
    explicitPermanentConfirm: true,
    userRemark: "到货通知保持三句话以内",
  });
  assert.equal(promoted.promoted, true);
  assert.equal(promoted.status, "promoted");

  // [B-2] Re-reading memories after promotion MUST NOT classify the promoted L0 entry as a pending trial item
  const memAfterPromote = await w3a.listMemories({ spaceId, limit: 50 });
  const promotedRecord = memAfterPromote.entries.find((e) => e.id === promoted.memoryEntry.id);
  assert.ok(promotedRecord, "Promoted preference L0 memory must exist in space memory list");
  assert.equal(
    extractTrialPreferenceFromMemory(promotedRecord),
    null,
    "Promoted L0 preference entry must be excluded from pending trial preference list",
  );

  // Reflection digest
  const digest = await w3a.getReflectionDigest({ spaceId, windowKind: "weekly" });
  assert.equal(digest.digest.windowKind, "weekly");
});

test("[FE-W3a · D3③ Budget Governance] persists background budget policy and honestly rejects invalid limits without fake success", async () => {
  const { w3a } = makeClients();

  const initial = await w3a.getBackgroundBudget();
  assert.equal(initial.policy.allowSilentOverThresholdSpend, false);
  assert.ok(typeof initial.spend.dailySpentUsd === "number");

  // Enable & save custom budget policy
  const updated = await w3a.updateBackgroundBudget({
    enabled: true,
    paused: false,
    runSchedule: "idle_auto",
    routeMode: "direct_model",
    billingSource: "metered_api",
    dailyReminderLimitUsd: 2.5,
    monthlyReminderLimitUsd: 25,
    exemptMeteredRatioCapForSubscriptionOrLocal: true,
    action: "confirm_enable",
  });
  assert.equal(updated.policy.enabled, true);
  assert.equal(updated.policy.paused, false);
  assert.equal(updated.policy.dailyReminderLimitUsd, 2.5);
  assert.equal(updated.policy.monthlyReminderLimitUsd, 25);
  assert.equal(updated.policy.promptState, "confirmed_active");

  // Verify persistence across fresh GET
  const reloaded = await w3a.getBackgroundBudget();
  assert.equal(reloaded.customized, true);
  assert.equal(reloaded.policy.dailyReminderLimitUsd, 2.5);
  assert.equal(reloaded.policy.monthlyReminderLimitUsd, 25);
  assert.equal(reloaded.policy.routeMode, "direct_model");

  // Pause and resume
  const paused = await w3a.updateBackgroundBudget({ action: "pause", paused: true });
  assert.equal(paused.policy.paused, true);
  assert.equal(paused.policy.promptState, "paused_by_user");

  const resumed = await w3a.updateBackgroundBudget({ action: "resume", paused: false });
  assert.equal(resumed.policy.paused, false);

  // Honest error handling: monthlyReminderLimitUsd < dailyReminderLimitUsd MUST reject with 400 and NEVER mutate saved state
  await assert.rejects(
    () =>
      w3a.updateBackgroundBudget({
        dailyReminderLimitUsd: 30,
        monthlyReminderLimitUsd: 5,
        action: "update",
      }),
    (err: unknown) => err instanceof DaemonApiError && err.status === 400,
  );

  const afterRejected = await w3a.getBackgroundBudget();
  assert.equal(afterRejected.policy.dailyReminderLimitUsd, 2.5, "Rejected PATCH must not corrupt persisted policy");
  assert.equal(afterRejected.policy.monthlyReminderLimitUsd, 25);
});

test("[FE-W3a · Playbook/Policy Rollback & Shared Spaces] reads Playbook V2 versions, S2 policy snapshots, and manages personal & shared spaces", async () => {
  const { w3a, spaceId } = makeClients();

  // Playbook V2 upcast + version listing
  const upcasted = await w3a.upcastBuiltinPlaybookV1(spaceId);
  assert.ok(upcasted.playbook.slug.length > 0);

  const pbList = await w3a.listPlaybooksV2(spaceId, { allVersions: true, includeUpcastV1: true });
  assert.ok(pbList.playbooks.some((p) => p.slug === upcasted.playbook.slug));

  const pbVersions = await w3a.listPlaybookVersions(spaceId, upcasted.playbook.slug);
  assert.equal(pbVersions.slug, upcasted.playbook.slug);
  assert.ok(pbVersions.versions.length >= 1);

  // S2 Policy snapshots read
  const snapshots = await w3a.listS2PolicySnapshots();
  assert.ok(typeof snapshots.activePolicyHash === "string" && snapshots.activePolicyHash.length > 0);
  assert.ok(Array.isArray(snapshots.snapshots));

  // Personal space creation & list
  const createdPersonal = await w3a.createPersonalSpace({
    name: "书单与摘录空间",
    description: "本机个人阅读与思考笔记",
  });
  const spacesRes = await w3a.listSpaces(true);
  assert.ok(spacesRes.spaces.some((s) => s.id === createdPersonal.space.id));

  // 3-5 person shared space create, inspect, invite, and honest withdraw/forget
  const createdShared = await w3a.createSharedSpace({
    name: "周末市集筹备共享空间",
    description: "仅共享陈列与排班交付物",
    maxMembers: 5,
  });
  assert.equal(createdShared.sharedSpace.maxMembers, 5);

  const sharedList = await w3a.listSharedSpacesFull();
  assert.ok(sharedList.sharedSpaces.some((s) => s.spaceId === createdShared.sharedSpace.spaceId));

  const detail = await w3a.getSharedSpaceDetail(createdShared.sharedSpace.spaceId);
  assert.equal(detail.sharedSpace.spaceId, createdShared.sharedSpace.spaceId);
  assert.ok(detail.sharedSpace.members.length >= 1);

  const invite = await w3a.createSharedSpaceInvite(createdShared.sharedSpace.spaceId, { ttlSeconds: 300 });
  assert.ok(invite.inviteToken.length >= 16);

  const forgot = await w3a.forgetSharedSpace(createdShared.sharedSpace.spaceId);
  assert.equal(forgot.receipt.spaceId, createdShared.sharedSpace.spaceId);
  assert.ok(forgot.receipt.honestForgetDisclosure.length > 0);

  // [M-1] BE-W3 withdraw-share: blocks incremental sync while keeping local copy + second withdraw returns 409 share_already_withdrawn
  const withdrawable = await w3a.createSharedSpace({
    name: "可撤回共享测试空间",
    description: "验证 BE-W3 withdraw-share 与本地副本保留",
    maxMembers: 4,
  });
  const withdrawn = await w3a.withdrawSharedSpace(withdrawable.sharedSpace.spaceId, {
    withdrawWholeSpace: true,
    reason: "联调撤回共享验证",
  });
  assert.equal(withdrawn.receipt.spaceId, withdrawable.sharedSpace.spaceId);
  assert.equal(withdrawn.receipt.shareWithdrawn, true);
  assert.equal(withdrawn.receipt.wholeSpaceWithdrawn, true);
  assert.equal(withdrawn.receipt.incrementalSyncBlocked, true);
  assert.equal(withdrawn.receipt.previouslyDisclosedCannotBeRecalled, true);
  assert.ok(withdrawn.receipt.honestBoundaryNote.length > 0);
  assert.ok(withdrawn.receipt.newKeyEpoch >= 2);

  await assert.rejects(
    () =>
      w3a.withdrawSharedSpace(withdrawable.sharedSpace.spaceId, {
        withdrawWholeSpace: true,
      }),
    (err: unknown) => isShareWithdrawn409(err),
  );
});
