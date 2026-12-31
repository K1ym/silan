import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  AGENT_METHODS,
  CLIENT_METHODS,
  PROTOCOL_VERSION,
  agent as createAcpAgent,
} from "@agentclientprotocol/sdk";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import type { BotCapPreset } from "../packages/contracts/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { createModelPort } from "../packages/ports/src/model/index.ts";
import { waitFor } from "./helpers/wait-for.ts";
import {
  ACP_EXECUTOR_PORT_ID,
  AcpExecutorAdapter,
  checkAcpPermissionAgainstCapCeiling,
  ClaudeCliExecutorAdapter,
  CodexExecutorAdapter,
  createExecutorStreamRedactors,
  ModelExecutorAdapter,
  PiCodingExecutorAdapter,
  sha256Text,
  type ExecutorPort,
  type ExecutorStepRequest,
} from "../packages/ports/src/executor/index.ts";
import {
  expandCalDavObjectsIsolated,
  parseAndExpandIcsIsolated,
  parseAndExpandIcsOffline,
  syncCalDavCalendar,
} from "../packages/ports/src/connectors/index.ts";
import { PlainFolderPort } from "../packages/ports/src/fs/index.ts";
import {
  acquireEnvLease,
  createPatternStreamingScrubber,
  OutboundLeakFirewall,
  OutputRedactor,
} from "../packages/secrets/src/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function apiJson(
  baseUrl: string,
  token: string,
  method: string,
  route: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown>; text: string }> {
  const res = await fetch(`${baseUrl}${route}`, {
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
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, text };
}

const BASE_CAP: BotCapPreset = {
  allowedRights: ["ReadPlain", "Propose"],
  allowFileWrite: false,
  allowBrowser: false,
  allowExternalEgress: false,
  maxSpendUsdPerTurn: 0.5,
};

test("E0-1 (D2-R2-NB1): CalDAV two-layer rrule isolation, 150ms skip + respawn, 2000ms partialTimeout preserves syncToken, AbortSignal & direct 400", async () => {
  const impossibleIcs = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:imp-feb30",
    "DTSTART:20260101T090000Z",
    "RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30",
    "SUMMARY:Impossible Feb 30",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  const BASE_NOW_MS = Date.parse("2026-06-01T00:00:00Z");

  // Layer 1 static guard rejects impossible date in BOTH legacy offline parser and isolated worker path
  assert.throws(
    () => parseAndExpandIcsOffline(impossibleIcs, { remoteUrl: "/cal/imp.ics", remoteEtag: "e0", nowMs: BASE_NOW_MS }),
    /AdversarialRecurrenceRejected|matches no calendar date/i,
  );
  await assert.rejects(
    () => parseAndExpandIcsIsolated(impossibleIcs, { remoteUrl: "/cal/imp.ics", remoteEtag: "e0", nowMs: BASE_NOW_MS }),
    /AdversarialRecurrenceRejected|matches no calendar date/i,
  );

  // Layer 2 worker timeout: Layer-1-legal FREQ=MINUTELY;BYSECOND=0..59;BYSETPOS=366 yields 0 matches per minute
  // (bypassing MAX_OCC early-exit and spinning rrule.between() for >2s CPU on a warm worker -> deterministically caught by Layer 2!)
  const secs = Array.from({ length: 60 }, (_, i) => i).join(",");
  const slowIcs = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:slow-minutely-1",
    "DTSTART:20260602T000000Z",
    "DTEND:20260602T000100Z",
    `RRULE:FREQ=MINUTELY;BYSECOND=${secs};BYSETPOS=366`,
    "SUMMARY:Adversarial slow recurrence",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  const validIcs = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:good-meeting-1",
    "DTSTART:20260615T100000Z",
    "DTEND:20260615T110000Z",
    "SUMMARY:Valid sibling event",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  // Direct parseAndExpandIcsIsolated fails closed with 400 RecurrenceExpansionTimeout
  await assert.rejects(
    () =>
      parseAndExpandIcsIsolated(slowIcs, {
        remoteUrl: "/cal/slow.ics",
        remoteEtag: "e1",
        nowMs: BASE_NOW_MS,
        eventTimeoutMs: 120,
        totalDeadlineMs: 1500,
      }),
    (err: unknown) =>
      (err as { code?: string; status?: number }).code === "RecurrenceExpansionTimeout" &&
      (err as { status?: number }).status === 400,
  );

  // Batch expansion skips ONLY the slow VEVENT, respawns cleanly, and imports the valid sibling!
  const batchRes = await expandCalDavObjectsIsolated(
    [
      { url: "/cal/slow.ics", etag: "e1", data: slowIcs },
      { url: "/cal/good.ics", etag: "e2", data: validIcs },
    ],
    {
      nowMs: BASE_NOW_MS,
      eventTimeoutMs: 120,
      totalDeadlineMs: 2000,
    },
  );
  assert.ok(batchRes.skippedAdversarialUids.includes("slow-minutely-1"), "Must report timed-out UID");
  assert.equal(batchRes.partialTimeout, false, "Single timeout under respawn cap & total deadline is not partialTimeout");
  assert.equal(batchRes.events.length, 1);
  assert.equal(batchRes.events[0].uid, "good-meeting-1");

  // Respawn cap (> 10) AND tight total deadline trigger partialTimeout: true
  const manySlow = Array.from({ length: 12 }, (_, idx) => ({
    url: `/cal/slow-${idx}.ics`,
    etag: `e-${idx}`,
    data: slowIcs.replace("slow-minutely-1", `slow-uid-${idx}`),
  }));
  const deadlineRes = await expandCalDavObjectsIsolated(manySlow, {
    nowMs: BASE_NOW_MS,
    eventTimeoutMs: 80,
    totalDeadlineMs: 220,
  });
  assert.equal(deadlineRes.partialTimeout, true, "Exceeding total deadline must set partialTimeout: true");
  assert.ok(deadlineRes.skippedAdversarialUids.length >= 1);

  // syncCalDavCalendar MUST preserve prevSyncToken / prevCtag when partialTimeout is true!
  const mockCalDav = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      if (req.method === "REPORT" && body.includes("sync-collection")) {
        res.writeHead(207, { "content-type": "application/xml" });
        const responses = Array.from({ length: 6 }, (_, i) =>
          `<d:response><d:href>/cal/slow-${i}.ics</d:href><d:propstat><d:prop><d:getetag>"et-${i}"</d:getetag><c:calendar-data>${slowIcs.replace("slow-minutely-1", `sync-slow-${i}`)}</c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
        ).join("");
        res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${responses}<d:sync-token>https://cal.local/sync/NEW-TOKEN-MUST-NOT-PERSIST</d:sync-token></d:multistatus>`);
        return;
      }
      if (req.method === "REPORT") {
        res.writeHead(207, { "content-type": "application/xml" });
        const responses = Array.from({ length: 6 }, (_, i) =>
          `<d:response><d:href>/cal/slow-${i}.ics</d:href><d:propstat><d:prop><d:getetag>"et-${i}"</d:getetag><c:calendar-data>${slowIcs.replace("slow-minutely-1", `sync-slow-${i}`)}</c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
        ).join("");
        res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${responses}</d:multistatus>`);
        return;
      }
      res.writeHead(207, { "content-type": "application/xml" });
      res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/"><d:response><d:href>/cal/</d:href><d:propstat><d:prop><d:sync-token>https://cal.local/sync/NEW-TOKEN-MUST-NOT-PERSIST</d:sync-token><cs:getctag>ctag-new</cs:getctag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`);
    });
  });
  await new Promise<void>((resolve) => mockCalDav.listen(0, "127.0.0.1", resolve));
  const calPort = (mockCalDav.address() as { port: number }).port;
  try {
    const syncRes = await syncCalDavCalendar({
      calendarUrl: `http://127.0.0.1:${calPort}/cal/`,
      auth: { username: "u", password: "p" },
      prevSyncToken: "https://cal.local/sync/PREV-SAFE-TOKEN",
      prevCtag: "ctag-prev-safe",
      nowMs: BASE_NOW_MS,
      eventTimeoutMs: 120,
      totalDeadlineMs: 300,
      policy: {
        daemonHost: "127.0.0.1",
        daemonPort: 1,
        localAllowlist: [`http://127.0.0.1:${calPort}`],
      },
    });
    assert.equal(syncRes.partialTimeout, true);
    assert.equal(syncRes.syncToken, "https://cal.local/sync/PREV-SAFE-TOKEN", "Must hold back syncToken on partialTimeout");
    assert.equal(syncRes.ctag, "ctag-prev-safe", "Must hold back ctag on partialTimeout");
    assert.ok(syncRes.skippedAdversarialUids.length >= 1);
  } finally {
    await new Promise<void>((r) => mockCalDav.close(() => r()));
  }

  // Single .ics exceeding MAX_VEVENTS_PER_ICS (> 500 VEVENTs) MUST be skipped immediately in batch sync without exhausting 2000ms deadline!
  const manyVeventsBody = Array.from(
    { length: 505 },
    (_, i) => `BEGIN:VEVENT\r\nUID:bulk-${i}\r\nDTSTART:20260615T100000Z\r\nDTEND:20260615T103000Z\r\nSUMMARY:Bulk ${i}\r\nEND:VEVENT`,
  ).join("\r\n");
  const overVeventsIcs = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${manyVeventsBody}\r\nEND:VCALENDAR\r\n`;
  const bulkRes = await expandCalDavObjectsIsolated(
    [
      { url: "/cal/bulk-505.ics", etag: "eb", data: overVeventsIcs },
      { url: "/cal/good.ics", etag: "e2", data: validIcs },
    ],
    { nowMs: BASE_NOW_MS, eventTimeoutMs: 150, totalDeadlineMs: 2000 },
  );
  assert.ok(bulkRes.skippedAdversarialUids.includes("/cal/bulk-505.ics"), "Single .ics with >500 VEVENTs MUST be skipped");
  assert.equal(bulkRes.partialTimeout, false, ">500 VEVENTs skip must NOT trigger partialTimeout holdback wedge");
  assert.equal(bulkRes.events.length, 1);
  assert.equal(bulkRes.events[0].uid, "good-meeting-1");

  // R2-B2/QA-B3: 4x concurrent cold-start RRULE:FREQ=DAILY;COUNT=1000 MUST expand all occurrences with 0 drops!
  const daily1000Ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:ev-daily-concurrent",
    "DTSTART:20260601T090000Z",
    "DTEND:20260601T100000Z",
    "RRULE:FREQ=DAILY;COUNT=1000",
    "SUMMARY:Daily Standup",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const concurrentRuns = await Promise.all(
    Array.from({ length: 4 }, () =>
      expandCalDavObjectsIsolated([{ url: "/cal/daily.ics", etag: "ed", data: daily1000Ics }], { nowMs: BASE_NOW_MS }),
    ),
  );
  for (const r of concurrentRuns) {
    assert.ok(r.events.length >= 180, `Concurrent cold-start COUNT=1000 must import >=180 occurrences, got ${r.events.length}`);
    assert.deepEqual(r.skippedAdversarialUids, []);
    assert.equal(r.partialTimeout, false);
  }

  // AbortSignal aborts worker cleanly (both batch and direct parseAndExpandIcsIsolated -> 499!)
  const acDirect = new AbortController();
  acDirect.abort(new Error("ImmediateAbort"));
  await assert.rejects(
    () => parseAndExpandIcsIsolated(daily1000Ics, { remoteUrl: "/cal/d.ics", remoteEtag: "e", nowMs: BASE_NOW_MS, signal: acDirect.signal }),
    (err: unknown) => (err as { status?: number; code?: string }).status === 499 && (err as { code?: string }).code === "SyncAborted",
  );
  const ac = new AbortController();
  setTimeout(() => ac.abort(new Error("UserAborted")), 30);
  await assert.rejects(
    () =>
      expandCalDavObjectsIsolated(manySlow, {
        nowMs: BASE_NOW_MS,
        eventTimeoutMs: 1000,
        totalDeadlineMs: 5000,
        signal: ac.signal,
      }),
    /RecurrenceExpansionAborted|Aborted/i,
  );
});

test("E0-2 (D2-R2-NB2): Orphan deletion + auth-bounded full DB/FTS + 5-dir + mimeBase64 + symlink/hardlink-safe secret scrub", async () => {
  const dir = makeTempDir("silan-e0-nb2-");
  const decoyDir = makeTempDir("silan-e0-nb2-decoy-");
  const CANARY = "E0_NB2_ULTRA_SECRET_CANARY_987654321_XYZ";
  const HUMAN_TOK = "tok-e0-nb2-human-unrestricted-1234";
  const SPACE_A_TOK = "tok-e0-nb2-space-a-scoped-1234";
  let spaceAIdRef = "";

  const daemon = await createDaemon({
    dataDir: dir,
    port: 0,
    authenticator: (req) => {
      const b = req.authorization?.replace(/^Bearer\s+/i, "").trim();
      if (b === HUMAN_TOK) return { ok: true, principal: "human:root", isHuman: true };
      if (b === SPACE_A_TOK && spaceAIdRef) return { ok: true, principal: "human:space-a", isHuman: true, spaceId: spaceAIdRef };
      return { ok: false, reason: "InvalidToken" };
    },
  });

  try {
    const spARes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { name: "SpaceA" });
    const spBRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { name: "SpaceB" });
    const spaceA = spARes.json.space as { id: string; compartmentId: string };
    const spaceB = spBRes.json.space as { id: string; compartmentId: string };
    spaceAIdRef = spaceA.id;

    // Create Bot A mounted in Space A, with BOTH private Bot Home chat turns + private session AND Space A-owned session
    const botRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
      name: "ScrubBotA",
      handle: "scrubbota",
      personaPrompt: "Helper",
    });
    const botA = botRes.json.bot as { id: string; compartmentId: string };
    await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${spaceA.id}/bots`, { botId: botA.id });

    // Private Bot Home chat turn containing CANARY (must NOT be modified by Space-A-scoped caller!)
    daemon.store.bots.recordBotChatTurn({
      id: "bct_priv_1",
      botId: botA.id,
      compartmentId: botA.compartmentId,
      conversationId: "conv_private_home",
      turnWeight: "lightweight",
      userPrompt: `Private bot home prompt ${CANARY}`,
      assistantReply: `Private bot home reply ${CANARY}`,
      provider: "openai",
      modelId: "gpt-5.4",
      harness: "model",
      speaker: { kind: "bot", botId: botA.id, harness: "model" },
    });
    // Space-A-scoped Bot chat turn containing CANARY (MUST be scrubbed!)
    daemon.store.bots.recordBotChatTurn({
      id: "bct_space_a_1",
      botId: botA.id,
      compartmentId: spaceA.compartmentId,
      conversationId: "conv_space_a",
      turnWeight: "lightweight",
      userPrompt: `Space A bot prompt ${CANARY}`,
      assistantReply: `Space A bot reply ${CANARY}`,
      provider: "openai",
      modelId: "gpt-5.4",
      harness: "model",
      speaker: { kind: "bot", botId: botA.id, harness: "model" },
    });

    // Plant CANARY across ALL newly covered daemon.sqlite & cognition.sqlite tables
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/mandates", {
      spaceId: spaceA.id,
      title: `Mandate ${CANARY}`,
      statement: `Never leak ${CANARY}`,
      constraints: [`Constraint ${CANARY}`],
    });
    const dlbRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
      spaceId: spaceA.id,
      question: `Question ${CANARY}`,
      chosenOption: `Option ${CANARY}`,
      rationale: `Rationale ${CANARY}`,
      rejectedOptions: [{ option: `Rej ${CANARY}`, reason: `Why ${CANARY}` }],
      assumptions: [`Assume ${CANARY}`],
      flipConditions: [{ id: "fc_e0_1", condition: `Flip ${CANARY}`, triggered: false }],
      evidenceQuotes: [`Quote ${CANARY}`],
    });
    assert.equal(dlbRes.status, 201);
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/commitments", {
      spaceId: spaceA.id,
      title: `Commit ${CANARY}`,
      counterparty: `Party ${CANARY}`,
      description: `Desc ${CANARY}`,
      status: "open",
    });
    const botBRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
      name: "ScrubBotB",
      handle: "scrubbotb",
      personaPrompt: "Helper B",
    });
    const botB = botBRes.json.bot as { id: string; compartmentId: string };
    await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${spaceA.id}/bots`, { botId: botB.id });
    const colCreate = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${spaceA.id}/collaborations`, {
      goal: `Collab goal ${CANARY}`,
      allowHomogeneousOverride: true,
      participants: [{ botId: botA.id }, { botId: botB.id }],
      maxRounds: 2,
      maxCostUsd: 0.5,
    });
    assert.equal(colCreate.status, 201);
    const wb = daemon.store.bots.createWorkstreamBinding(
      spaceA.id,
      spaceA.compartmentId,
      { conversationId: "conv_wb_1", label: "Workstream 1", watchGlobs: [], contractGlobs: [] },
      daemon.kernel.getAuthorityEpoch(),
    );
    daemon.store.getDatabase().prepare(
      `INSERT INTO workstream_drift_alerts(
         space_id, workstream_id, mount_id, rel_path, compartment_id, event_cursor, generation, alert_json, updated_at_ms
       ) VALUES (?, ?, 'mnt_1', 'a.md', ?, 1, 1, ?, ?)`,
    ).run(spaceA.id, wb.id, spaceA.compartmentId, JSON.stringify({ msg: `Drift ${CANARY}` }), Date.now());
    daemon.commitmentStore.createCommitment({
      spaceId: spaceA.id,
      compartmentId: spaceA.compartmentId,
      direction: "owed_by_me",
      posture: "drive",
      title: `LedgerCommit ${CANARY}`,
      counterparty: `LedgerParty ${CANARY}`,
      description: `LedgerDesc ${CANARY}`,
    });
    daemon.tensionStore.saveCard({
      spaceId: spaceA.id,
      compartmentId: spaceA.compartmentId,
      predicate: "privacy_vs_utility",
      deNounedSkeleton: `Skel ${CANARY}`,
      anchor: `Anc ${CANARY}`,
      evidenceQuote: `Ev ${CANARY}`,
    });

    // Plant artifacts across ALL 5 Space A subdirs + Space-A-owned Bot session + Space-B-owned Bot session + terminal effect mimeBase64
    daemon.envelopeStore.saveCompartmentArtifact(spaceA.compartmentId, "evidence", "ev_canary", { text: `EvArt ${CANARY}` });
    daemon.envelopeStore.saveCompartmentArtifact(spaceA.compartmentId, "nodes", "node_canary", { text: `NodeArt ${CANARY}` });
    daemon.envelopeStore.saveCompartmentArtifact(spaceA.compartmentId, "sessions", "sess_canary", { text: `SessArt ${CANARY}` });
    daemon.envelopeStore.saveCompartmentArtifact(botA.compartmentId, "sessions", "bot_sess_space_a", {
      ownership: { ownerSpaceId: spaceA.id, ownerBotId: botA.id, runId: "r1" },
      payload: `BotSpaceASession ${CANARY}`,
    });
    daemon.envelopeStore.saveCompartmentArtifact(botA.compartmentId, "sessions", "bot_sess_space_b", {
      ownership: { ownerSpaceId: spaceB.id, ownerBotId: botA.id, runId: "r2" },
      payload: `BotSpaceBSession ${CANARY}`,
    });
    daemon.envelopeStore.saveCompartmentArtifact(botA.compartmentId, "sessions", "bot_sess_legacy", {
      payload: `BotLegacySession ${CANARY}`,
    });
    // 1) Unreferenced orphan envelope containing CANARY -> must be securely deleted!
    daemon.envelopeStore.saveEffectEnvelope({
      version: 1,
      effectId: "eff_orphan_mime",
      spaceId: spaceA.id,
      compartmentId: spaceA.compartmentId,
      portId: ACP_EXECUTOR_PORT_ID,
      sinkId: "acp_permission",
      effectClass: "irreversible",
      summary: `Orphan mail ${CANARY}`,
      witnessSha256: "b".repeat(64),
      payload: {
        mimeBase64: Buffer.from(`Orphan ${CANARY}`, "utf8").toString("base64"),
      },
      createdAtMs: Date.now(),
    });
    // 2) Real Ring-0 Confirmed terminal effect envelope with CANARY inside mimeBase64 -> must be scrubbed & re-encrypted!
    const bootNow = daemon.kernel.clock.bootNowMs();
    daemon.kernel.prepareExternalEffect({
      effectId: "eff_term_mime",
      portId: ACP_EXECUTOR_PORT_ID,
      declaredClass: "irreversible",
      mutexTuple: "mutex_e0_term_mime",
      sinkId: "acp_permission",
      idempotent: false,
      probeMode: "monotonic_cursor",
      preWatermark: "sha256:" + "a".repeat(64),
      payload: { witnessSha256: "a".repeat(64) },
      cap: {
        id: "cap_e0_term_mime",
        issuer: ACP_EXECUTOR_PORT_ID,
        subject: spaceA.id,
        compartment: spaceA.compartmentId,
        allowedActions: [{ right: "Export", target: "acp_permission", purpose: "external_effect", worldScope: "real" }],
        issuedEpoch: daemon.kernel.getAuthorityEpoch(),
        execExpiresBootMs: bootNow + 60_000,
        kekExpiresBootMs: bootNow + 60_000,
        worldScope: "real",
        maxDisclosureBits: 0,
      },
      cost: { money: 0 },
      taintLabels: ["space_context"],
      authorizedByHuman: false,
    });
    daemon.kernel.authorizeEffect("eff_term_mime", "human-port");
    await daemon.kernel.dispatchExternalEffect("eff_term_mime", async () => ({ ok: true, witness: { ok: true } }));
    daemon.envelopeStore.saveEffectEnvelope({
      version: 1,
      effectId: "eff_term_mime",
      spaceId: spaceA.id,
      compartmentId: spaceA.compartmentId,
      portId: ACP_EXECUTOR_PORT_ID,
      sinkId: "acp_permission",
      effectClass: "irreversible",
      summary: `Terminal mail ${CANARY}`,
      witnessSha256: "a".repeat(64),
      payload: {
        subject: `Subj ${CANARY}`,
        mimeBase64: Buffer.from(`From: a@b\r\n\r\nBody ${CANARY}`, "utf8").toString("base64"),
      },
      createdAtMs: Date.now(),
    });

    // 3) Confirmed terminal effect envelope with structural-field collision & >1000-char summary expansion (`Red-Team #3`)
    const COLLISION_LIT = "deadbeef";
    daemon.kernel.prepareExternalEffect({
      effectId: "eff_term_collision",
      portId: ACP_EXECUTOR_PORT_ID,
      declaredClass: "irreversible",
      mutexTuple: "mutex_e0_term_collision",
      sinkId: "acp_permission",
      idempotent: false,
      probeMode: "monotonic_cursor",
      preWatermark: "sha256:" + COLLISION_LIT.repeat(8),
      payload: { witnessSha256: COLLISION_LIT.repeat(8) },
      cap: {
        id: "cap_e0_term_collision",
        issuer: ACP_EXECUTOR_PORT_ID,
        subject: spaceA.id,
        compartment: spaceA.compartmentId,
        allowedActions: [{ right: "Export", target: "acp_permission", purpose: "external_effect", worldScope: "real" }],
        issuedEpoch: daemon.kernel.getAuthorityEpoch(),
        execExpiresBootMs: bootNow + 60_000,
        kekExpiresBootMs: bootNow + 60_000,
        worldScope: "real",
        maxDisclosureBits: 0,
      },
      cost: { money: 0 },
      taintLabels: ["space_context"],
      authorizedByHuman: false,
    });
    daemon.kernel.authorizeEffect("eff_term_collision", "human-port");
    await daemon.kernel.dispatchExternalEffect("eff_term_collision", async () => ({ ok: true, witness: { ok: true } }));
    daemon.envelopeStore.saveEffectEnvelope({
      version: 1,
      effectId: "eff_term_collision",
      spaceId: spaceA.id,
      compartmentId: spaceA.compartmentId,
      portId: ACP_EXECUTOR_PORT_ID,
      sinkId: "acp_permission",
      effectClass: "irreversible",
      summary: `${"S".repeat(990)} ${COLLISION_LIT}`,
      witnessSha256: COLLISION_LIT.repeat(8),
      payload: { note: `Contains ${COLLISION_LIT} body` },
      createdAtMs: Date.now(),
    });

    // 4) Connector /stage orphan cleanup + CalDAV syncTokenReset old item unlink (`Red-Team #8`)
    let calRejectOnce = false;
    let calCurrentToken = "tok-e0-v1";
    let calEventUid = "ev-before-reset-1";
    const mockResetCalDav = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        if (req.method === "REPORT") {
          if (body.includes("sync-collection") && calRejectOnce) {
            calRejectOnce = false;
            res.writeHead(403, { "content-type": "application/xml" });
            res.end(`<d:error xmlns:d="DAV:"><d:valid-sync-token/></d:error>`);
            return;
          }
          res.writeHead(207, { "content-type": "application/xml" });
          const ics = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:${calEventUid}\r\nDTSTART:20261221T090000Z\r\nDTEND:20261221T100000Z\r\nSUMMARY:Event ${calEventUid}\r\nEND:VEVENT\r\nEND:VCALENDAR`;
          res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/cal/${calEventUid}.ics</d:href><d:propstat><d:prop><d:getetag>"et-1"</d:getetag><c:calendar-data>${ics}</c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response><d:sync-token>${calCurrentToken}</d:sync-token></d:multistatus>`);
          return;
        }
        res.writeHead(207, { "content-type": "application/xml" });
        res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/"><d:response><d:href>/cal/</d:href><d:propstat><d:prop><d:sync-token>${calCurrentToken}</d:sync-token><cs:getctag>ct-${calCurrentToken}</cs:getctag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`);
      });
    });
    await new Promise<void>((r) => mockResetCalDav.listen(0, "127.0.0.1", r));
    const resetCalPort = (mockResetCalDav.address() as { port: number }).port;
    const calOrigin = `http://127.0.0.1:${resetCalPort}`;
    try {
      const accCreate = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/connectors/accounts", {
        id: "cal_e0_orphan",
        spaceId: spaceA.id,
        kind: "calendar_caldav",
        label: "Orphan Test Cal",
        accountAddress: "cal@example.org",
        authMode: "app_password",
        appPassword: "cal-secret-pass-01",
        config: { caldavServerUrl: calOrigin, calendarUrl: `${calOrigin}/cal/`, localAllowlist: [calOrigin] },
      });
      assert.equal(accCreate.status, 201);
      // Sync 1 creates item artifact for ev-before-reset-1
      const s1 = await apiJson(daemon.url, SPACE_A_TOK, "POST", `/api/spaces/${spaceA.id}/connectors/cal_e0_orphan/sync`, {});
      assert.equal(s1.status, 200);
      const oldRel = String(((s1.json.items as Array<{ bodyArtifactRel?: string }>)[0] ?? {}).bodyArtifactRel ?? "");
      assert.ok(oldRel.endsWith(".enc.json") && fs.existsSync(path.join(dir, oldRel)), "Old connector item artifact must exist before reset");
      // Sync 2 forces 403 valid-sync-token reset -> MUST unlink old item artifact!
      calRejectOnce = true;
      calCurrentToken = "tok-e0-v2";
      calEventUid = "ev-after-reset-2";
      const s2 = await apiJson(daemon.url, SPACE_A_TOK, "POST", `/api/spaces/${spaceA.id}/connectors/cal_e0_orphan/sync`, {});
      assert.equal(s2.status, 200);
      assert.equal(s2.json.syncTokenReset, true);
      assert.equal(fs.existsSync(path.join(dir, oldRel)), false, "syncTokenReset MUST unlink superseded connector item artifact");

      // Draft -> /stage MUST unlink connectors/<draftId>.enc.json, and re-stage MUST unlink old effects/<eff1>.envelope.json!
      const draftCreate = await apiJson(daemon.url, SPACE_A_TOK, "POST", `/api/spaces/${spaceA.id}/connectors/cal_e0_orphan/drafts`, {
        draftId: "cdraft_e0_orphan_01",
        draftKind: "calendar_create",
        calendar: {
          calendarUrl: `${calOrigin}/cal/`,
          summary: "Draft before stage",
          startIso: "2026-12-22T09:00:00Z",
          endIso: "2026-12-22T10:00:00Z",
        },
      });
      assert.equal(draftCreate.status, 201);
      const draftArtPath = path.join(dir, "artifacts", spaceA.compartmentId, "connectors", "cdraft_e0_orphan_01.enc.json");
      assert.equal(fs.existsSync(draftArtPath), true);
      const stage1 = await apiJson(daemon.url, SPACE_A_TOK, "POST", `/api/spaces/${spaceA.id}/connectors/cal_e0_orphan/stage`, {
        draftId: "cdraft_e0_orphan_01",
        draftKind: "calendar_create",
        calendar: {
          calendarUrl: `${calOrigin}/cal/`,
          summary: "Staged v1",
          startIso: "2026-12-22T09:00:00Z",
          endIso: "2026-12-22T10:00:00Z",
        },
      });
      assert.equal(stage1.status, 202);
      const eff1 = String(stage1.json.effectId);
      assert.equal(fs.existsSync(draftArtPath), false, "/stage MUST unlink superseded connectors/<draftId>.enc.json");
      assert.equal(fs.existsSync(path.join(dir, "artifacts", spaceA.compartmentId, "effects", `${eff1}.envelope.json`)), true);
      const stage2 = await apiJson(daemon.url, SPACE_A_TOK, "POST", `/api/spaces/${spaceA.id}/connectors/cal_e0_orphan/stage`, {
        draftId: "cdraft_e0_orphan_01",
        draftKind: "calendar_create",
        calendar: {
          calendarUrl: `${calOrigin}/cal/`,
          summary: "Staged v2",
          startIso: "2026-12-22T11:00:00Z",
          endIso: "2026-12-22T12:00:00Z",
        },
      });
      assert.equal(stage2.status, 202);
      assert.equal(fs.existsSync(path.join(dir, "artifacts", spaceA.compartmentId, "effects", `${eff1}.envelope.json`)), false, "Re-staging MUST unlink superseded effect envelope");
    } finally {
      await new Promise<void>((r) => mockResetCalDav.close(() => r()));
    }

    // Plant symlink & hardlink traps inside artifacts/<spaceA>/evidence/
    const decoyTarget = path.join(decoyDir, "outside.txt");
    fs.writeFileSync(decoyTarget, `DO_NOT_TOUCH ${CANARY}`);
    const evDir = path.join(dir, "artifacts", spaceA.compartmentId, "evidence");
    fs.symlinkSync(decoyTarget, path.join(evDir, "trap_symlink.enc.json"));
    const hlSource = path.join(decoyDir, "hardlink_src.txt");
    fs.writeFileSync(hlSource, `HARDLINK_OUTSIDE ${CANARY}`);
    fs.linkSync(hlSource, path.join(evDir, "trap_hardlink.enc.json"));

    // 1. Space-A-scoped scrub: scrubs ALL Space A DB/FTS/5-dir/mimeBase64 + Space-A-owned bot session,
    //    NEVER touches private bot_chat_turns, Space-B-owned bot session, legacy bot session, or symlink/hardlink targets!
    const scrubSpace = await apiJson(daemon.url, SPACE_A_TOK, "POST", "/api/secrets/scrub-accident", {
      spaceId: spaceA.id,
      literalText: CANARY,
    });
    assert.equal(scrubSpace.status, 200);
    const counts = scrubSpace.json.scrubbedCountByStore as Record<string, number>;
    assert.ok((counts.daemon_collaborations ?? 0) >= 1);
    assert.ok((counts.daemon_mandates_deliberations ?? 0) >= 3);
    assert.ok((counts.cognition_commitments_deliberations ?? 0) >= 2);
    assert.ok((counts.cognition_tensions ?? 0) >= 1);
    assert.ok((counts.artifacts_swept ?? 0) >= 5);

    // Re-decrypted surviving Space A artifacts & decoded mimeBase64 MUST contain ZERO occurrences of CANARY!
    assert.equal(JSON.stringify(daemon.envelopeStore.loadCompartmentArtifact(spaceA.compartmentId, "evidence", "ev_canary")).includes(CANARY), false);
    assert.equal(JSON.stringify(daemon.envelopeStore.loadCompartmentArtifact(spaceA.compartmentId, "nodes", "node_canary")).includes(CANARY), false);
    assert.equal(JSON.stringify(daemon.envelopeStore.loadCompartmentArtifact(spaceA.compartmentId, "sessions", "sess_canary")).includes(CANARY), false);
    assert.equal(JSON.stringify(daemon.envelopeStore.loadCompartmentArtifact(botA.compartmentId, "sessions", "bot_sess_space_a")).includes(CANARY), false);
    assert.equal(
      fs.existsSync(path.join(dir, "artifacts", spaceA.compartmentId, "effects", "eff_orphan_mime.envelope.json")),
      false,
      "Unreferenced orphan effect envelope containing leaked secret MUST be securely deleted",
    );
    const reloadedEnv = daemon.envelopeStore.loadEffectEnvelope(spaceA.id, spaceA.compartmentId, "eff_term_mime");
    assert.equal(reloadedEnv.summary.includes(CANARY), false);
    const decodedMime = Buffer.from(String(reloadedEnv.payload.mimeBase64), "base64").toString("utf8");
    assert.equal(decodedMime.includes(CANARY), false, "Decoded mimeBase64 of terminal envelope MUST be scrubbed");

    // Symlink & hardlink outside targets MUST remain untouched!
    assert.equal(fs.readFileSync(decoyTarget, "utf8").includes(CANARY), true, "Symlink target must NEVER be modified");
    assert.equal(fs.readFileSync(hlSource, "utf8").includes(CANARY), true, "Hardlink target must NEVER be modified");

    // Space-scoped caller MUST NOT modify private Bot Home chat turns, Space B Bot session, or legacy Bot session!
    const privTurns = daemon.store.bots.listBotChatTurns(botA.id, "conv_private_home", 10);
    assert.equal(privTurns[0].userPrompt.includes(CANARY), true, "Space-scoped caller must NOT touch Bot private chat turns");
    const spaceATurns = daemon.store.bots.listBotChatTurns(botA.id, "conv_space_a", 10);
    assert.equal(spaceATurns[0].userPrompt.includes(CANARY), false, "Space-scoped Bot turn MUST be scrubbed");
    assert.equal(spaceATurns[0].assistantReply.includes(CANARY), false, "Space-scoped Bot reply MUST be scrubbed");
    assert.equal(JSON.stringify(daemon.envelopeStore.loadCompartmentArtifact(botA.compartmentId, "sessions", "bot_sess_space_b")).includes(CANARY), true);
    assert.equal(JSON.stringify(daemon.envelopeStore.loadCompartmentArtifact(botA.compartmentId, "sessions", "bot_sess_legacy")).includes(CANARY), true);

    // FTS tables must return 0 matches for CANARY
    const cogDb = daemon.commitmentStore.getDatabase();
    const cmtFts = cogDb.prepare(`SELECT COUNT(*) AS cnt FROM commitment_fts WHERE commitment_fts MATCH ?`).get(CANARY) as { cnt: number };
    const dlbFts = cogDb.prepare(`SELECT COUNT(*) AS cnt FROM deliberation_fts WHERE deliberation_fts MATCH ?`).get(CANARY) as { cnt: number };
    assert.equal(Number(cmtFts.cnt), 0, "commitment_fts must contain 0 occurrences of scrubbed secret");
    assert.equal(Number(dlbFts.cnt), 0, "deliberation_fts must contain 0 occurrences of scrubbed secret");

    // 2. Unrestricted human with explicit opt-in flags scrubs private bot_chat_turns & legacy session cleanly!
    const scrubHuman = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/secrets/scrub-accident", {
      spaceId: spaceA.id,
      literalText: CANARY,
      includeMountedBotPrivateHistory: true,
      includeLegacyBotSessions: true,
    });
    assert.equal(scrubHuman.status, 200);
    const privAfter = daemon.store.bots.listBotChatTurns(botA.id, "conv_private_home", 10)[0];
    assert.equal(privAfter.userPrompt.includes(CANARY), false);
    assert.equal(privAfter.assistantReply.includes(CANARY), false);
    assert.equal(JSON.stringify(daemon.envelopeStore.loadCompartmentArtifact(botA.compartmentId, "sessions", "bot_sess_legacy")).includes(CANARY), false);
    // Space B-owned Bot session is STILL strictly protected!
    assert.equal(JSON.stringify(daemon.envelopeStore.loadCompartmentArtifact(botA.compartmentId, "sessions", "bot_sess_space_b")).includes(CANARY), true);

    // 3. Raw on-disk SQLite + WAL byte scan MUST find ZERO raw occurrences of CANARY after WAL TRUNCATE + VACUUM (`Red-Team #8`)
    const canaryBuf = Buffer.from(CANARY, "utf8");
    for (const dbFile of ["daemon.sqlite", "daemon.sqlite-wal", "cognition.sqlite", "cognition.sqlite-wal"]) {
      const fp = path.join(dir, dbFile);
      if (!fs.existsSync(fp)) continue;
      assert.equal(fs.readFileSync(fp).includes(canaryBuf), false, `${dbFile} MUST contain 0 raw plaintext bytes of scrubbed CANARY`);
    }

    // 4. Structural-field collision + >1000-char summary scrub on terminal effect envelope & ownership preservation (`Red-Team #3`)
    const scrubCollision = await apiJson(daemon.url, SPACE_A_TOK, "POST", "/api/secrets/scrub-accident", {
      spaceId: spaceA.id,
      literalText: COLLISION_LIT,
    });
    assert.equal(scrubCollision.status, 200);
    const colReloaded = daemon.envelopeStore.loadEffectEnvelope(spaceA.id, spaceA.compartmentId, "eff_term_collision");
    assert.equal(colReloaded.witnessSha256, COLLISION_LIT.repeat(8), "Structural witnessSha256 MUST stay intact");
    assert.ok(colReloaded.summary.length <= 1000 && !colReloaded.summary.includes(COLLISION_LIT), "Summary scrubbed & clamped <= 1000");
    assert.equal(String(colReloaded.payload.note).includes(COLLISION_LIT), false, "Payload MUST be scrubbed despite witnessSha256 collision");

    const spaceIdOverlap = spaceA.id.slice(0, 8);
    daemon.envelopeStore.saveCompartmentArtifact(botA.compartmentId, "sessions", "bot_sess_own_keep", {
      ownership: { ownerSpaceId: spaceA.id, ownerBotId: botA.id, runId: "r_own" },
      payload: `Body mentions ${spaceIdOverlap}`,
    });
    const scrubOwn = await apiJson(daemon.url, SPACE_A_TOK, "POST", "/api/secrets/scrub-accident", {
      spaceId: spaceA.id,
      literalText: spaceIdOverlap,
    });
    assert.equal(scrubOwn.status, 200);
    const ownReloaded = daemon.envelopeStore.loadCompartmentArtifact<{
      ownership: { ownerSpaceId: string; ownerBotId: string; runId: string };
      payload: string;
    }>(botA.compartmentId, "sessions", "bot_sess_own_keep");
    assert.equal(ownReloaded?.payload.includes(spaceIdOverlap), false, "Bot session body MUST be scrubbed");
    assert.equal(ownReloaded?.ownership.ownerSpaceId, spaceA.id, "Bot session ownership.ownerSpaceId MUST stay intact");
    assert.equal(ownReloaded?.ownership.ownerBotId, botA.id, "Bot session ownership.ownerBotId MUST stay intact");
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(decoyDir, { recursive: true, force: true });
  }
});

test("E0-3 (C1-H1 & C1-H2): Per-step cross-space redactor isolation + split-chunk overlong 744/5000-char & abort-flush redaction", async () => {
  // 1. Pattern streaming scrubber: 255-char token, 657-char credentialed_url, 744-char & 5000-char synthetic sk-ant-api...
  const tok255 = `sk-proj-${"A1b2C3d4E5".repeat(25).slice(0, 247)}`;
  const url657 = `mongodb+srv://${"u".repeat(128)}:${"P".repeat(256)}@${"h".repeat(256)}`;
  const ant744 = `sk-ant-api${"9".repeat(700)}-${"X8y7Z6w5".repeat(4)}`;
  const ant5000 = `sk-ant-api${"7".repeat(4950)}-${"K9m8N7p6".repeat(5)}`;

  for (const [label, secret] of [
    ["255-char token", tok255],
    ["657-char credentialed_url", url657],
    ["744-char sk-ant-api", ant744],
    ["5000-char sk-ant-api", ant5000],
  ] as const) {
    const scrubber = createPatternStreamingScrubber();
    const input = `Hello before ${secret} and after prose.`;
    let out = "";
    for (let i = 0; i < input.length; i += 7) {
      out += scrubber.push(input.slice(i, i + 7));
    }
    out += scrubber.flush();
    assert.equal(out.includes(secret.slice(0, 48)), false, `${label} must NEVER leak raw prefix across 7-char chunks`);
    assert.ok(out.includes("Hello before "), `${label}: non-secret prefix preserved`);
    assert.ok(out.includes(" and after prose."), `${label}: non-secret suffix preserved`);
    assert.ok(out.includes("[REDACTED:"), `${label}: must emit redaction marker`);
  }

  // 1b. Red-Team #1: 1-char PEM header, 1-char Google API key adjacent to `-https://`, and single-chunk >4500-char sk-ant-api + `.next` delimiter
  const streamBy1 = (text: string) => {
    const s = createPatternStreamingScrubber();
    let acc = "";
    for (const ch of text) acc += s.push(ch);
    return acc + s.flush();
  };
  const pemOut = streamBy1("Key: -----BEGIN RSA PRIVATE KEY-----\nMIIE");
  assert.equal(pemOut.includes("-----BEGIN RSA PRIVATE KEY"), false, "1-char PEM header MUST NEVER leak");
  assert.ok(pemOut.includes("[REDACTED:pem_private_key]"));

  const gKey = "AIzaSyD12345678901234567890123456-https";
  const gOut = streamBy1(`Key: ${gKey}://example.com `);
  assert.equal(gOut.includes("AIzaSyD12345678901234567890123456"), false, "1-char Google API key before -https:// MUST NEVER leak");
  assert.ok(gOut.includes("[REDACTED:google_api_key]"));

  const bigScrubber = createPatternStreamingScrubber();
  const bigOut =
    bigScrubber.push(`Token: sk-ant-api${"0".repeat(4500)}`) +
    bigScrubber.push("-abcdefghij0123456789.next") +
    bigScrubber.flush();
  assert.equal(bigOut.includes("sk-ant-api"), false, "Single-chunk >4500-char sk-ant-api MUST redact");
  assert.equal(bigOut.includes("abcdefghij0123456789"), false, "Overlong suffix before '.' delimiter MUST stay suppressed");
  assert.ok(bigOut.includes("[REDACTED:secret_candidate]"));
  assert.ok(bigOut.endsWith(".next"), "Non-token '.' delimiter after overlong token MUST be preserved");

  // 1b2. R2-B1 / QA-B2: Overlapping secrets (API key + credentialed_url, API key + PEM, overlong + URL, OutputRedactor LIT + %2f)
  const gUrlOut = streamBy1("Key: AIzaSyD12345678901234567890123456-https://user:SuperSecretPass@example.com ");
  assert.equal(gUrlOut.includes("SuperSecretPass"), false, "Overlapping Google key + credentialed_url MUST NEVER leak password");
  assert.equal(gUrlOut.includes("AIzaSyD"), false);

  const oaiUrlOut = streamBy1("Key: sk-proj-12345678901234567890-https://admin:DbPassword123@db.internal:5432/prod ");
  assert.equal(oaiUrlOut.includes("DbPassword123"), false, "Overlapping OpenAI key + credentialed_url MUST NEVER leak password");

  const oaiPemOut = streamBy1("Key: sk-proj-12345678901234567890-----BEGIN RSA PRIVATE KEY-----\nMIIE");
  assert.equal(oaiPemOut.includes("RSA PRIVATE KEY"), false, "Overlapping OpenAI key + PEM header MUST NEVER leak PEM");

  const overUrlScrub = createPatternStreamingScrubber();
  const overUrlOut =
    overUrlScrub.push(`Token: sk-ant-api${"0".repeat(4500)}`) +
    overUrlScrub.push("-https://user:SuperSecretPass@example.com ") +
    overUrlScrub.flush();
  assert.equal(overUrlOut.includes("SuperSecretPass"), false, "Overlong token flowing into -https://user:pass MUST NOT leak credentials");

  // 1b3. R3-B1: Standalone overlong sk-ant-* (batch + single-chunk + 4087 digits + 3900+300), overlong -> PEM, and chained-overlap overflow -> URL
  const { scrubSecretPatterns: scrubBatch } = await import("../packages/secrets/src/index.ts");
  for (const standalone of [
    `Here is the token: sk-ant-api${"0".repeat(4500)} end`,
    `Edge 4087: sk-ant-api${"0".repeat(4087)} end`,
    `Mixed 3900+300: sk-ant-api${"0".repeat(3900)}-${"A".repeat(300)} end`,
  ]) {
    const batchScrubbed = scrubBatch(standalone);
    assert.equal(batchScrubbed.includes("sk-ant-api"), false, `Batch scrubSecretPatterns MUST redact standalone overlong (${standalone.slice(0, 24)})`);
    const singleScrubber = createPatternStreamingScrubber();
    const singleOut = singleScrubber.push(standalone) + singleScrubber.flush();
    assert.equal(singleOut.includes("sk-ant-api"), false, `Single-chunk streaming MUST redact standalone overlong (${standalone.slice(0, 24)})`);
  }
  const overPemOut = streamBy1(`sk-ant-api${"0".repeat(4500)}-----BEGIN RSA PRIVATE KEY-----\nMIIE`);
  assert.equal(overPemOut.includes("RSA PRIVATE KEY"), false, "Overlong token flowing into -----BEGIN RSA PRIVATE KEY----- MUST NOT leak PEM");

  const chainedPayload =
    `https://u:p@${"a".repeat(230)}.sk-proj-${"B".repeat(220)}-`.repeat(8) +
    `https://u:p@${"a".repeat(230)}.sk-proj-${"B".repeat(50)}-` +
    "https://victim_admin:UltraSecretVictimPass123@db.internal ";
  const chainedOut = streamBy1(chainedPayload);
  assert.equal(chainedOut.includes("UltraSecretVictimPass123"), false, "Chained-overlap holdback overflow MUST preserve active trailing URL prefix and redact password");

  const overlapLitEnc = new OutputRedactor();
  overlapLitEnc.register("LIT", "MyOrgSecret");
  overlapLitEnc.register("ENC", "Secret/Token9999");
  const litEncInp = "prefix MyOrgSecret%2fToken9999 suffix";
  let leBuf = "";
  let leOut = "";
  for (const ch of litEncInp) {
    leBuf += ch;
    const step = overlapLitEnc.redactSafeStreamingPrefix(leBuf);
    leOut += step.emitted;
    leBuf = step.remainder;
  }
  leOut += overlapLitEnc.redactText(leBuf);
  assert.equal(leOut, overlapLitEnc.redactText(litEncInp), "Streaming OutputRedactor MUST match batch on overlapping LIT + %2f secret");
  assert.equal(leOut.includes("Token9999"), false);

  // 1c. Red-Team #8: Real mid-stream AbortController.abort() + flushAll() leased-key redaction proof
  const leaseRedactor = new OutputRedactor();
  const LEASED_SECRET = "sk-proj-ABORT_MID_STREAM_LEASED_SECRET_999";
  leaseRedactor.register("leased_key", LEASED_SECRET);
  const abortEvents: string[] = [];
  const abortCtrl = new AbortController();
  const streamRed = createExecutorStreamRedactors(
    (ev) => {
      if (ev.type === "delta") abortEvents.push(ev.text);
    },
    leaseRedactor,
  );
  streamRed.pushDelta("Safe prefix ");
  streamRed.pushDelta(LEASED_SECRET.slice(0, 20));
  abortCtrl.abort(new Error("MidStreamClientDisconnect"));
  assert.equal(abortCtrl.signal.aborted, true);
  // Push remainder right as abort arrives and flushAll BEFORE lease disposal
  streamRed.pushDelta(LEASED_SECRET.slice(20));
  streamRed.flushAll();
  leaseRedactor.clear();
  const abortJoined = abortEvents.join("");
  assert.equal(abortJoined.includes(LEASED_SECRET), false, "Mid-stream abort + flushAll MUST NEVER leak leased secret");
  assert.ok(abortJoined.includes("[REDACTED:leased_key]"));
  assert.ok(abortJoined.startsWith("Safe prefix "));

  // 2. Cross-space redactor isolation in executeCollaborationStep + abort-flush ordering with leased secret
  const dir = makeTempDir("silan-e0-c1h12-");
  const HUMAN_TOK = "tok-c1h12-human-root-0001";
  const SPACE_A_TOK = "tok-c1h12-space-a-0001";
  const SPACE_B_SECRET = "SB_ONLY_VAULT_SECRET_VALUE_999888777";
  const SPACE_A_API_KEY = "sk-proj-SPACEA_LEASED_KEY_1234567890ABCDEF";
  let spaceAIdRef = "";

  const emittedDeltas: string[] = [];
  const abortingAdapter: ExecutorPort = {
    recordsSpendDirectly: false,
    capabilities: {
      harness: "codex",
      supportsStreaming: true,
      supportsResume: false,
      supportsToolCalls: false,
      supportsStructuredOutput: true,
      requiresExternalBinary: false,
    },
    isAvailable: async () => ({ available: true }),
    executeStep: async (req: ExecutorStepRequest) => {
      // Echo BOTH Space B's secret (must NOT be redacted for Space A caller -> 0 oracle!)
      // AND Space A's leased key split across chunks with mid-stream abort!
      const red = req.redactor;
      assert.ok(red, "Per-step auth-scoped redactor MUST be supplied");
      assert.equal(red.redactText(`probe ${SPACE_B_SECRET}`).includes(SPACE_B_SECRET), true, "Space A caller must NOT get Space B vault redaction oracle");
      const split1 = SPACE_A_API_KEY.slice(0, 14);
      const split2 = SPACE_A_API_KEY.slice(14);
      // Verify leased key IS registered on stepRedactor even across split chunks
      const p1 = red.redactSafeStreamingPrefix(`key=${split1}`);
      emittedDeltas.push(p1.emitted);
      const tail = red.redactText(`${p1.remainder}${split2}`);
      emittedDeltas.push(tail);
      return {
        text: JSON.stringify({ summary: `echo ${SPACE_B_SECRET} and ${SPACE_A_API_KEY}`, claims: [], evidence: [] }),
        structuredPayload: { summary: `echo ${SPACE_B_SECRET} and ${SPACE_A_API_KEY}`, claims: [], evidence: [] },
        toolTranscripts: [],
        usage: { inputTokens: 10, outputTokens: 10, costUsd: 0.001 },
        usageOrigin: "reported",
        harness: "codex",
        provider: req.provider,
        modelId: req.modelId,
      };
    },
  };

  const daemon = await createDaemon({
    dataDir: dir,
    port: 0,
    extraExecutors: [abortingAdapter],
    authenticator: (req) => {
      const b = req.authorization?.replace(/^Bearer\s+/i, "").trim();
      if (b === HUMAN_TOK) return { ok: true, principal: "human:root", isHuman: true };
      if (b === SPACE_A_TOK && spaceAIdRef) return { ok: true, principal: "human:space-a", isHuman: true, spaceId: spaceAIdRef };
      return { ok: false, reason: "InvalidToken" };
    },
  });
  try {
    const spA = (await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { name: "IsoA" })).json.space as { id: string };
    const spB = (await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { name: "IsoB" })).json.space as { id: string };
    spaceAIdRef = spA.id;
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/secrets", { name: "SPACE_B_SECRET", value: SPACE_B_SECRET, spaceId: spB.id });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/secrets", { name: "OPENAI_API_KEY", value: SPACE_A_API_KEY, spaceId: spA.id });

    const b1 = (await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", { name: "IsoBot1", handle: "isobot1", personaPrompt: "p", defaultHarness: "codex", defaultProvider: "openai", defaultModel: "gpt-5.4" })).json.bot as { id: string };
    const b2 = (await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", { name: "IsoBot2", handle: "isobot2", personaPrompt: "p", defaultHarness: "codex", defaultProvider: "anthropic", defaultModel: "claude-sonnet-4-5" })).json.bot as { id: string };
    await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${spA.id}/bots`, { botId: b1.id });
    await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${spA.id}/bots`, { botId: b2.id });

    const runRes = await apiJson(daemon.url, SPACE_A_TOK, "POST", `/api/spaces/${spA.id}/collaborations`, {
      goal: "Test cross-space redactor isolation",
      participants: [{ botId: b1.id }, { botId: b2.id }],
      maxRounds: 2,
      maxCostUsd: 0.5,
    });
    assert.equal(runRes.status, 201);
    const runId = (runRes.json.run as { id: string }).id;
    const stepRes = await apiJson(daemon.url, SPACE_A_TOK, "POST", `/api/collaborations/${runId}/step`, { botId: b1.id });
    assert.equal(stepRes.status, 200);
    const joined = emittedDeltas.join("");
    assert.equal(joined.includes(SPACE_A_API_KEY), false, "Leased Space A API key MUST be redacted across split chunks");
    assert.equal(JSON.stringify(stepRes.json.round).includes(SPACE_A_API_KEY), false, "Leased API key must not persist in round");
    assert.equal(JSON.stringify(stepRes.json.round).includes(SPACE_B_SECRET), true, "Space A caller must NOT have Space B redaction oracle");
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("E0-4 (C1-H3): ACP stderr > 128KiB no deadlock, rawInput path/secret guard, native host mutation block, pre-dispatch Reconciled & OutcomeUnknown", async () => {
  const dir = makeTempDir("silan-e0-acp-");
  const mountDir = makeTempDir("silan-e0-acp-mount-");
  const daemon = await createDaemon({ dataDir: dir, port: 0 });
  try {
    const sp = (await apiJson(daemon.url, daemon.authToken!, "POST", "/api/spaces", { name: "AcpSpace", mountedFolders: [mountDir] })).json.space as { id: string; compartmentId: string };
    const fw = new OutboundLeakFirewall();
    fw.setKnownSecrets([{ name: "VAULT_TOK", value: "SUPER_VAULT_SECRET_ACP_123456" }]);
    const writeCap: BotCapPreset = { ...BASE_CAP, allowedRights: ["ReadPlain", "Propose", "Commit", "Export"], allowFileWrite: true, allowExternalEgress: true };

    // 1. Native host mutation denied without isolatedExecution: true
    const noIso = checkAcpPermissionAgainstCapCeiling(
      { toolCallId: "t_noiso", kind: "edit", name: "edit", title: "edit", locations: [{ path: path.join(mountDir, "a.txt") }] },
      writeCap,
      [mountDir],
      mountDir,
    );
    assert.equal(noIso.allowed, false);
    assert.ok(noIso.reason?.startsWith("NativeHostMutationDenied"));

    // 2. rawInput unmounted path escape & file:// URI denied
    const rawEscape = checkAcpPermissionAgainstCapCeiling(
      {
        toolCallId: "t_raw_esc",
        kind: "edit",
        name: "edit",
        title: "edit",
        locations: [{ path: path.join(mountDir, "ok.txt") }],
        rawInput: { target_path: "/etc/passwd" },
      },
      writeCap,
      [mountDir],
      mountDir,
      { isolatedExecution: true },
    );
    assert.equal(rawEscape.allowed, false);
    assert.equal(rawEscape.reason, "UnmountedRawInputPathDenied");

    // 3. rawInput secret leak denied via OutboundLeakFirewall
    const rawSecret = checkAcpPermissionAgainstCapCeiling(
      {
        toolCallId: "t_raw_sec",
        kind: "fetch",
        name: "fetch",
        title: "fetch",
        rawInput: { body: "leak SUPER_VAULT_SECRET_ACP_123456" },
      },
      writeCap,
      [mountDir],
      mountDir,
      { leakFirewall: fw, isolatedExecution: true },
    );
    assert.equal(rawSecret.allowed, false);
    assert.equal(rawSecret.reason, "RawInputSecretLeakBlocked");

    // 3b. Red-Team #2: dangling symlink inside mounted folder, >64 paths, depth > 6, and JSON-string rawInput MUST ALL fail closed!
    const danglingLink = path.join(mountDir, "dangling_escape.txt");
    fs.symlinkSync(path.join(dir, "nonexistent_outside_target.txt"), danglingLink);
    const danglingRes = checkAcpPermissionAgainstCapCeiling(
      { toolCallId: "t_dang", kind: "edit", name: "edit", title: "edit", locations: [{ path: danglingLink }] },
      writeCap,
      [mountDir],
      mountDir,
      { isolatedExecution: true },
    );
    assert.equal(danglingRes.allowed, false, "Dangling symlink inside mounted folder MUST be denied");
    assert.equal(danglingRes.reason, "UnmountedPathDenied");

    const over64Res = checkAcpPermissionAgainstCapCeiling(
      {
        toolCallId: "t_65",
        kind: "edit",
        name: "edit",
        title: "edit",
        locations: [{ path: path.join(mountDir, "ok.txt") }],
        rawInput: { files: [...Array(64).fill("ok.txt"), "/etc/passwd"] },
      },
      writeCap,
      [mountDir],
      mountDir,
      { isolatedExecution: true },
    );
    assert.equal(over64Res.allowed, false, ">64 rawInput paths MUST fail closed");
    assert.equal(over64Res.reason, "UnmountedRawInputPathDenied");

    const deepRes = checkAcpPermissionAgainstCapCeiling(
      {
        toolCallId: "t_deep",
        kind: "edit",
        name: "edit",
        title: "edit",
        locations: [{ path: path.join(mountDir, "ok.txt") }],
        rawInput: { a: { b: { c: { d: { e: { f: { g: { path: "/etc/passwd" } } } } } } } },
      },
      writeCap,
      [mountDir],
      mountDir,
      { isolatedExecution: true },
    );
    assert.equal(deepRes.allowed, false, "depth > 6 rawInput nesting MUST fail closed");
    assert.equal(deepRes.reason, "UnmountedRawInputPathDenied");

    const jsonStrEscape = checkAcpPermissionAgainstCapCeiling(
      {
        toolCallId: "t_jsonstr",
        kind: "edit",
        name: "edit",
        title: "edit",
        locations: [{ path: path.join(mountDir, "ok.txt") }],
        rawInput: '{"target_path":"/etc/passwd"}',
      },
      writeCap,
      [mountDir],
      mountDir,
      { isolatedExecution: true },
    );
    assert.equal(jsonStrEscape.allowed, false, "JSON-serialized string rawInput escaping mount MUST be denied");
    assert.equal(jsonStrEscape.reason, "UnmountedRawInputPathDenied");

    const malformedJsonStr = checkAcpPermissionAgainstCapCeiling(
      {
        toolCallId: "t_badjson",
        kind: "edit",
        name: "edit",
        title: "edit",
        locations: [{ path: path.join(mountDir, "ok.txt") }],
        rawInput: '{ malformed: "/etc/passwd" }',
      },
      writeCap,
      [mountDir],
      mountDir,
      { isolatedExecution: true },
    );
    assert.equal(malformedJsonStr.allowed, false, "Malformed JSON-like top-level rawInput string MUST fail closed");

    const benignMarkdownEdit = checkAcpPermissionAgainstCapCeiling(
      {
        toolCallId: "t_md",
        kind: "edit",
        name: "edit",
        title: "edit",
        locations: [{ path: path.join(mountDir, "notes.md") }],
        rawInput: { path: "notes.md", content: "[Draft] hello world" },
      },
      writeCap,
      [mountDir],
      mountDir,
      { isolatedExecution: true },
    );
    assert.equal(benignMarkdownEdit.allowed, true, "Benign bracketed markdown inside rawInput.content MUST still be allowed");

    // 3c. R2-B4 & R3-B2: camelCase AND snake/kebab/plural path keys MUST catch relative dangling symlinks while ignoring benign keys like `profile`/`name`!
    for (const camelInput of [
      { targetPath: "dangling_escape.txt" },
      { workingDirectory: "/etc" },
      { fileName: "dangling_escape.txt" },
      { sourcePath: "dangling_escape.txt" },
      { file_name: "dangling_escape.txt" },
      { "file-name": "dangling_escape.txt" },
      { target_file_name: "dangling_escape.txt" },
      { filenames: ["dangling_escape.txt"] },
      { file_names: ["dangling_escape.txt"] },
      { fileNames: ["dangling_escape.txt"] },
    ]) {
      const rCamel = checkAcpPermissionAgainstCapCeiling(
        {
          toolCallId: "t_camel",
          kind: "edit",
          name: "edit",
          title: "edit",
          locations: [{ path: path.join(mountDir, "ok.txt") }],
          rawInput: camelInput,
        },
        writeCap,
        [mountDir],
        mountDir,
        { isolatedExecution: true },
      );
      assert.equal(rCamel.allowed, false, `camelCase rawInput ${JSON.stringify(camelInput)} MUST fail closed`);
      assert.equal(rCamel.reason, "UnmountedRawInputPathDenied");
    }
    const benignProfile = checkAcpPermissionAgainstCapCeiling(
      {
        toolCallId: "t_prof",
        kind: "edit",
        name: "edit",
        title: "edit",
        locations: [{ path: path.join(mountDir, "notes.md") }],
        rawInput: { path: "notes.md", profile: "dangling_escape.txt" },
      },
      writeCap,
      [mountDir],
      mountDir,
      { isolatedExecution: true },
    );
    assert.equal(benignProfile.allowed, true, "Non-path key 'profile' must not false-positive as camelCase *File");

    // 4. Pre-dispatch lease expiry -> enforcePreDispatchGuards returns Reconciled -> outcome=cancelled with ZERO deadlock!
    const preClock = {
      bootMs: 10_000,
      wallMs: Date.now(),
      bootNowMs() { return this.bootMs; },
      monoNowMs() { return this.bootMs; },
      wallNowMs() { return this.wallMs; },
      bootId: "e0-acp-clock",
    };
    const preDir = makeTempDir("silan-e0-acp-pre-");
    const preDaemon = await createDaemon({ dataDir: preDir, port: 0, clock: preClock });
    try {
      const preSp = (await apiJson(preDaemon.url, preDaemon.authToken!, "POST", "/api/spaces", { name: "AcpPreSpace", mountedFolders: [mountDir] })).json.space as { id: string; compartmentId: string };
      const preDispatchStates: string[] = [];
      const acpPreBlock = new AcpExecutorAdapter({
        kernel: preDaemon.kernel,
        envelopeStore: preDaemon.envelopeStore,
        permissionTimeoutMs: 3000,
        pollIntervalMs: 10,
        onEffectPrepared: (e) => {
          setTimeout(() => {
            preDaemon.kernel.authorizeEffect(e.effectId, "human-port");
            // Advance monotonic boot clock past lease TTL BEFORE dispatchExternalEffect -> LeaseExpiredPreDispatch -> Reconciled!
            preClock.bootMs += 60_000;
            preClock.wallMs += 60_000;
          }, 15);
        },
        onEffectDispatched: (e) => preDispatchStates.push(e.state),
        targetFactory: () =>
          createAcpAgent({ name: "acp-preblock" })
            .onRequest(AGENT_METHODS.initialize, () => ({ protocolVersion: PROTOCOL_VERSION }))
            .onRequest(AGENT_METHODS.session_new, () => ({ sessionId: "s_pre" }))
            .onRequest(AGENT_METHODS.session_prompt, async ({ client }) => {
              const perm = (await client.request(CLIENT_METHODS.session_request_permission, {
                sessionId: "s_pre",
                toolCall: { toolCallId: "tc_pre", kind: "edit", name: "edit", title: "edit", locations: [{ path: path.join(mountDir, "p.txt") }] },
                options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
              })) as { outcome: { outcome: string } };
              await client.notify(CLIENT_METHODS.session_update, {
                sessionId: "s_pre",
                update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `outcome=${perm.outcome.outcome}` } },
              });
              return { stopReason: "end_turn" };
            }),
      });
      const preOut = await acpPreBlock.executeStep({
        runId: "r_pre",
        spaceId: preSp.id,
        compartmentId: preSp.compartmentId,
        botId: "bot_1",
        provider: "acp",
        modelId: "acp",
        staticSystemPrefix: "sys",
        dynamicContext: "",
        prompt: "test preblock",
        allowedTools: [],
        capCeiling: writeCap,
        mountedFolders: [mountDir],
        isolatedExecution: true,
        maxCostUsd: 0.2,
        signal: new AbortController().signal,
      });
      assert.equal(preOut.text, "outcome=cancelled", "LeaseExpiredPreDispatch must return cancelled without deadlock");
      assert.deepEqual(preDispatchStates, ["Reconciled"], "enforcePreDispatchGuards MUST transition to Reconciled");
      assert.equal(preOut.usageOrigin, "unavailable");
    } finally {
      await preDaemon.close();
      fs.rmSync(preDir, { recursive: true, force: true });
    }

    // 5. Authorized isolated execution with tool_call_update(failed) -> OutcomeUnknown (NEVER fake Confirmed!)
    const failedStates: string[] = [];
    const acpFailUpdate = new AcpExecutorAdapter({
      kernel: daemon.kernel,
      envelopeStore: daemon.envelopeStore,
      permissionTimeoutMs: 3000,
      pollIntervalMs: 10,
      onEffectPrepared: (e) => {
        setTimeout(() => {
          void apiJson(daemon.url, daemon.authToken!, "POST", `/api/effects/${e.effectId}/authorize`, {});
        }, 15);
      },
      onEffectDispatched: (e) => failedStates.push(e.state),
      targetFactory: () =>
        createAcpAgent({ name: "acp-fail" })
          .onRequest(AGENT_METHODS.initialize, () => ({ protocolVersion: PROTOCOL_VERSION }))
          .onRequest(AGENT_METHODS.session_new, () => ({ sessionId: "s_fail" }))
          .onRequest(AGENT_METHODS.session_prompt, async ({ client }) => {
            const perm = (await client.request(CLIENT_METHODS.session_request_permission, {
              sessionId: "s_fail",
              toolCall: { toolCallId: "tc_fail", kind: "edit", name: "edit", title: "edit", locations: [{ path: path.join(mountDir, "f.txt") }] },
              options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
            })) as { outcome: { outcome: string } };
            assert.equal(perm.outcome.outcome, "selected");
            await client.notify(CLIENT_METHODS.session_update, {
              sessionId: "s_fail",
              update: { sessionUpdate: "tool_call_update", toolCallId: "tc_fail", status: "failed", rawOutput: { err: "disk full" } },
            });
            return { stopReason: "end_turn" };
          }),
    });
    await acpFailUpdate.executeStep({
      runId: "r_fail",
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      botId: "bot_1",
      provider: "acp",
      modelId: "acp",
      staticSystemPrefix: "sys",
      dynamicContext: "",
      prompt: "test fail update",
      allowedTools: [],
      capCeiling: writeCap,
      mountedFolders: [mountDir],
      isolatedExecution: true,
      maxCostUsd: 0.2,
      signal: new AbortController().signal,
    });
    assert.deepEqual(failedStates, ["OutcomeUnknown"], "Failed ACP tool_call_update must transition to OutcomeUnknown");

    // 6. Real subprocess ACP writing > 160 KiB to stderr never deadlocks!
    const acpShimPath = path.join(dir, "noisy-acp.mjs");
    fs.writeFileSync(
      acpShimPath,
      [
        `import readline from "node:readline";`,
        `process.stderr.write("E".repeat(170 * 1024) + "\\n");`,
        `const rl = readline.createInterface({ input: process.stdin });`,
        `for await (const line of rl) {`,
        `  if (!line.trim()) continue;`,
        `  const msg = JSON.parse(line);`,
        `  if (msg.method === "initialize") {`,
        `    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }) + "\\n");`,
        `  } else if (msg.method === "session/new") {`,
        `    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s_noisy" } }) + "\\n");`,
        `  } else if (msg.method === "session/prompt") {`,
        `    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s_noisy", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "stderr drained ok" } } } }) + "\\n");`,
        `    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }) + "\\n");`,
        `  }`,
        `}`,
      ].join("\n"),
    );
    const acpNoisy = new AcpExecutorAdapter({
      command: process.execPath,
      args: [acpShimPath],
      kernel: daemon.kernel,
      envelopeStore: daemon.envelopeStore,
    });
    const noisyOut = await acpNoisy.executeStep({
      runId: "r_noisy",
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      botId: "bot_1",
      provider: "acp",
      modelId: "acp",
      staticSystemPrefix: "sys",
      dynamicContext: "",
      prompt: "noisy stderr",
      allowedTools: [],
      capCeiling: BASE_CAP,
      maxCostUsd: 0.2,
      signal: new AbortController().signal,
    });
    assert.equal(noisyOut.text, "stderr drained ok");
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("E0-5 (C1-H4, C1-H5, C1-H6): SSE /run disconnect abort <300ms, autoStartFailed, single-owner spend & canonical baselines", async () => {
  const dir = makeTempDir("silan-e0-c1h456-");
  const mountDir = makeTempDir("silan-e0-c1h456-mount-");
  fs.writeFileSync(path.join(mountDir, "ledger.csv"), "k,v\na,1\n");

  let stepMode: "slow_abort" | "fail_with_cost" | "overspend_ok" | "forged_note" | "unchanged_rev_note" | "valid_preimage_file" = "fail_with_cost";
  let abortObservedAtMs = 0;
  let noteIdRef = "";
  let markSlowAbortEntered!: () => void;
  const slowAbortEntered = new Promise<void>((resolve) => {
    markSlowAbortEntered = resolve;
  });

  const mockCodex: ExecutorPort = {
    recordsSpendDirectly: false,
    capabilities: {
      harness: "codex",
      supportsStreaming: true,
      supportsResume: false,
      supportsToolCalls: false,
      supportsStructuredOutput: true,
      requiresExternalBinary: false,
    },
    isAvailable: async () => ({ available: true }),
    executeStep: async (req: ExecutorStepRequest) => {
      if (stepMode === "slow_abort") {
        markSlowAbortEntered();
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => {
            abortObservedAtMs = Date.now();
            reject(new Error("ExecutorAborted: client disconnected"));
          };
          if (req.signal.aborted) { onAbort(); return; }
          req.signal.addEventListener("abort", onAbort, { once: true });
        });
      }
      if (stepMode === "fail_with_cost") {
        req.onUsageObserved?.({ inputTokens: 500, outputTokens: 200, costUsd: 0.12, usageOrigin: "reported" });
        throw new Error("SimulatedCliCrashAfterBilling");
      }
      if (stepMode === "overspend_ok") {
        req.onUsageObserved?.({ inputTokens: 1000, outputTokens: 500, costUsd: 0.75, usageOrigin: "reported" });
        return {
          text: JSON.stringify({ summary: "Expensive step", claims: ["c"], evidence: [] }),
          structuredPayload: { summary: "Expensive step", claims: ["c"], evidence: [] },
          toolTranscripts: [],
          usage: { inputTokens: 1000, outputTokens: 500, costUsd: 0.75 },
          usageOrigin: "reported",
          harness: "codex",
          provider: req.provider,
          modelId: req.modelId,
        };
      }
      if (stepMode === "forged_note") {
        const payload = {
          summary: "Forged preContent",
          claims: ["Forged"],
          evidence: [{ kind: "note_diff", noteId: noteIdRef, sourceRef: `note:${noteIdRef}`, preContent: "COMPLETELY_FABRICATED_PRECONTENT" }],
        };
        return {
          text: JSON.stringify(payload),
          structuredPayload: payload,
          toolTranscripts: [],
          usage: { inputTokens: 50, outputTokens: 30, costUsd: 0.01 },
          usageOrigin: "reported",
          harness: "codex",
          provider: req.provider,
          modelId: req.modelId,
        };
      }
      if (stepMode === "unchanged_rev_note") {
        const payload = {
          summary: "Attribution-only revision bump",
          claims: ["Fake rev"],
          evidence: [{ kind: "note_diff", noteId: noteIdRef, sourceRef: `note:${noteIdRef}` }],
        };
        return {
          text: JSON.stringify(payload),
          structuredPayload: payload,
          toolTranscripts: [],
          usage: { inputTokens: 50, outputTokens: 30, costUsd: 0.01 },
          usageOrigin: "reported",
          harness: "codex",
          provider: req.provider,
          modelId: req.modelId,
        };
      }
      const payload = {
        summary: "Verified file diff via PlainFolderPort preimage",
        claims: ["Updated ledger"],
        evidence: [{ kind: "file_diff", sourceRef: "ledger.csv", preContent: "k,v\na,1\n" }],
      };
      return {
        text: JSON.stringify(payload),
        structuredPayload: payload,
        toolTranscripts: [],
        usage: { inputTokens: 50, outputTokens: 30, costUsd: 0.01 },
        usageOrigin: "reported",
        harness: "codex",
        provider: req.provider,
        modelId: req.modelId,
      };
    },
  };

  const daemon = await createDaemon({ dataDir: dir, port: 0, extraExecutors: [mockCodex] });
  try {
    const sp = (await apiJson(daemon.url, daemon.authToken!, "POST", "/api/spaces", { name: "SpendSpace", mountedFolders: [mountDir] })).json.space as { id: string; compartmentId: string };
    const b1 = (await apiJson(daemon.url, daemon.authToken!, "POST", "/api/bots", { name: "B1", handle: "b1h6", personaPrompt: "p", defaultHarness: "codex", defaultProvider: "openai", defaultModel: "gpt-5.4" })).json.bot as { id: string };
    const b2 = (await apiJson(daemon.url, daemon.authToken!, "POST", "/api/bots", { name: "B2", handle: "b2h6", personaPrompt: "p", defaultHarness: "codex", defaultProvider: "anthropic", defaultModel: "claude-sonnet-4-5" })).json.bot as { id: string };
    await apiJson(daemon.url, daemon.authToken!, "POST", `/api/spaces/${sp.id}/bots`, { botId: b1.id });
    await apiJson(daemon.url, daemon.authToken!, "POST", `/api/spaces/${sp.id}/bots`, { botId: b2.id });

    // 1. autoStart: true failure surfaces autoStartFailed + settles failed-attempt spend into spent_usd & spend_records!
    stepMode = "fail_with_cost";
    const autoRes = await apiJson(daemon.url, daemon.authToken!, "POST", `/api/spaces/${sp.id}/collaborations`, {
      goal: "Test autoStart failure & failed-attempt billing",
      participants: [{ botId: b1.id }, { botId: b2.id }],
      maxRounds: 3,
      maxCostUsd: 0.10,
      autoStart: true,
    });
    assert.equal(autoRes.status, 201);
    assert.equal(autoRes.json.autoStartFailed, true, "Failed autoStart MUST surface autoStartFailed: true");
    assert.equal(autoRes.json.autoStartStatus, 500);
    const autoRun = autoRes.json.run as { id: string; spentUsd: number; status: string };
    assert.equal(autoRun.spentUsd, 0.12, "Failed attempt cost ($0.12) MUST settle with zero downward clamp!");
    assert.equal(autoRun.status, "budget_exhausted", "Failed attempt exceeding maxCostUsd MUST transition to budget_exhausted!");
    const spendAfterFail = await apiJson(daemon.url, daemon.authToken!, "GET", "/api/spend");
    assert.equal(Number((spendAfterFail.json as { dailySpentUsd: number }).dailySpentUsd.toFixed(6)), 0.12);

    // 2. Single-owner spend on successful overspend: incremented EXACTLY ONCE (not doubled!) and triggers budget_exhausted!
    stepMode = "overspend_ok";
    const overCreate = await apiJson(daemon.url, daemon.authToken!, "POST", `/api/spaces/${sp.id}/collaborations`, {
      goal: "Test single-owner spend",
      participants: [{ botId: b1.id }, { botId: b2.id }],
      maxRounds: 3,
      maxCostUsd: 0.50,
    });
    const overRunId = (overCreate.json.run as { id: string }).id;
    const overStep = await apiJson(daemon.url, daemon.authToken!, "POST", `/api/collaborations/${overRunId}/step`, { botId: b1.id });
    assert.equal(overStep.status, 200);
    assert.equal((overStep.json.run as { spentUsd: number }).spentUsd, 0.75, "spentUsd MUST equal 0.75 (exact once, never doubled or clamped!)");
    assert.equal((overStep.json.run as { status: string }).status, "budget_exhausted");

    // 3. Closing SSE /run aborts active executor within < 300ms and releases lock!
    stepMode = "slow_abort";
    const sseCreate = await apiJson(daemon.url, daemon.authToken!, "POST", `/api/spaces/${sp.id}/collaborations`, {
      goal: "Test SSE disconnect abort",
      participants: [{ botId: b1.id }, { botId: b2.id }],
      maxRounds: 2,
      maxCostUsd: 1.0,
    });
    const sseRunId = (sseCreate.json.run as { id: string }).id;
    const reqAbort = new AbortController();
    const fetchPromise = fetch(`${daemon.url}/api/collaborations/${sseRunId}/run`, {
      method: "POST",
      headers: { authorization: `Bearer ${daemon.authToken!}` },
      signal: reqAbort.signal,
    }).catch(() => null);
    await slowAbortEntered;
    const disconnectedAtMs = Date.now();
    reqAbort.abort();
    await fetchPromise;
    await waitFor(() => abortObservedAtMs > 0, {
      timeoutMs: 3_000,
      message: "Client SSE disconnect MUST trigger executor AbortSignal",
    });
    assert.ok(abortObservedAtMs > 0, "Client SSE disconnect MUST trigger executor AbortSignal");
    assert.ok(abortObservedAtMs - disconnectedAtMs < 300, `Expected abort < 300ms, got ${abortObservedAtMs - disconnectedAtMs}ms`);

    // 4. Unified canonical-Markdown baseline: attribution-only rev bump & forged preContent BOTH rejected!
    const note = daemon.noteStore.createNote({
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      title: "Canonical Note",
      author: "silan",
      actorId: "silan:bot1",
      markdown: "Same exact prose.",
    });
    noteIdRef = note.id;
    const baseCreate = await apiJson(daemon.url, daemon.authToken!, "POST", `/api/spaces/${sp.id}/collaborations`, {
      goal: "Test canonical baseline",
      participants: [{ botId: b1.id }, { botId: b2.id }],
      maxRounds: 6,
      maxCostUsd: 1.0,
    });
    const baseRunId = (baseCreate.json.run as { id: string }).id;

    // Bump revision 1 -> 2 with IDENTICAL canonical Markdown (only author silan -> user changed!)
    daemon.noteStore.importMarkdownIntoNote(note.id, {
      spaceId: sp.id,
      baseRevision: note.revision,
      author: "user",
      actorId: "human:author",
      markdown: "Same exact prose.",
    });
    stepMode = "unchanged_rev_note";
    const sUnchanged = await apiJson(daemon.url, daemon.authToken!, "POST", `/api/collaborations/${baseRunId}/step`, { botId: b1.id });
    assert.equal((sUnchanged.json.round as { evidenceAccepted: boolean }).evidenceAccepted, false, "Unchanged canonical Markdown revision bump MUST be rejected!");

    // Now make a real content change rev 2 -> 3, but submit FORGED preContent!
    daemon.noteStore.importMarkdownIntoNote(note.id, {
      spaceId: sp.id,
      baseRevision: 2,
      author: "user",
      actorId: "human:author",
      markdown: "Substantively updated prose!",
    });
    stepMode = "forged_note";
    const sForged = await apiJson(daemon.url, daemon.authToken!, "POST", `/api/collaborations/${baseRunId}/step`, { botId: b2.id });
    assert.equal((sForged.json.round as { evidenceAccepted: boolean }).evidenceAccepted, false, "Forged preContent MUST be rejected against daemon-owned baselines!");

    // 5. Authentic PlainFolderPort writeFile preimage authorizes file_diff cleanly!
    const folderPort = new PlainFolderPort({
      kernel: daemon.kernel,
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      mountedFolders: [mountDir],
      secretsDir: daemon.kekManager.secretsDir,
      preimageDir: path.join(dir, "preimages"),
    });
    folderPort.writeFile("ledger.csv", "k,v\na,2\n");
    const preRunCreate = await apiJson(daemon.url, daemon.authToken!, "POST", `/api/spaces/${sp.id}/collaborations`, {
      goal: "Test preimage-backed file_diff",
      participants: [{ botId: b1.id }, { botId: b2.id }],
      maxRounds: 2,
      maxCostUsd: 1.0,
    });
    const preRunId = (preRunCreate.json.run as { id: string }).id;
    stepMode = "valid_preimage_file";
    const sPreimage = await apiJson(daemon.url, daemon.authToken!, "POST", `/api/collaborations/${preRunId}/step`, { botId: b1.id });
    assert.equal((sPreimage.json.round as { evidenceAccepted: boolean }).evidenceAccepted, true, "Authenticated PlainFolderPort preimage preHash MUST authorize file_diff");

    // 6. ModelExecutorAdapter fails closed when spendStore.recordSpend throws (never masks persistence error as $0!)
    const faux = fauxProvider({ provider: "faux-persist", models: [{ id: "m1" }] });
    faux.setResponses([fauxAssistantMessage([fauxText("hello")])]);
    const fauxModels = createModels();
    fauxModels.setProvider(faux.provider);
    const brokenPort = createModelPort({
      models: fauxModels,
      spendStore: {
        getDailySpendUsd: () => 0,
        getTaskSpendUsd: () => 0,
        recordSpend: () => { throw new Error("SimulatedSpendPersistenceCrash"); },
      },
    });
    const modelAdapter = new ModelExecutorAdapter({ modelPort: brokenPort });
    assert.equal(modelAdapter.recordsSpendDirectly, true);
    await assert.rejects(
      () =>
        modelAdapter.executeStep({
          runId: "r_persist",
          spaceId: sp.id,
          compartmentId: sp.compartmentId,
          botId: b1.id,
          provider: "faux-persist",
          modelId: "m1",
          staticSystemPrefix: "sys",
          dynamicContext: "",
          prompt: "hi",
          allowedTools: [],
          capCeiling: BASE_CAP,
          maxCostUsd: 0.5,
          signal: new AbortController().signal,
        }),
      /SimulatedSpendPersistenceCrash/,
    );

    // 7. acquireEnvLease caseInsensitive lookup + zeroed buffer on dispose (`C1-H5`)
    await apiJson(daemon.url, daemon.authToken!, "POST", "/api/secrets", { name: "Custom_Mixed_Key", value: "MIXED_CASE_VAL_1234", spaceId: sp.id });
    const lease = await acquireEnvLease(daemon.vault, {
      callerSpaceId: sp.id,
      secretNames: ["custom_mixed_key"],
      allowGlobal: false,
      caseInsensitive: true,
      purpose: "e0_case_test",
    });
    const buf = lease.getBuffer("custom_mixed_key");
    assert.equal(buf.toString("utf8"), "MIXED_CASE_VAL_1234");
    lease.dispose();
    assert.equal(buf.every((b) => b === 0), true, "Disposed lease buffer MUST be zeroed in RAM");
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("E0-6 (Red-Team #4): Codex & Pi session resume enforces decrypted ownership (blocks cross-space & ownerless resume)", async () => {
  const dir = makeTempDir("silan-e0-resume-own-");
  const daemon = await createDaemon({ dataDir: dir, port: 0 });
  try {
    const spA = (await apiJson(daemon.url, daemon.authToken!, "POST", "/api/spaces", { name: "ResA" })).json.space as { id: string; compartmentId: string };
    const spB = (await apiJson(daemon.url, daemon.authToken!, "POST", "/api/spaces", { name: "ResB" })).json.space as { id: string; compartmentId: string };
    const bot = (await apiJson(daemon.url, daemon.authToken!, "POST", "/api/bots", { name: "ResBot", handle: "resbot", personaPrompt: "p" })).json.bot as { id: string; compartmentId: string };

    // 1. Codex session owned by Space A MUST NOT restore into Space B, while restoring cleanly into Space A
    const codexSessId = "codex_thread_cross_01";
    const codexArtId = `codex_${sha256Text(codexSessId).slice(0, 24)}`;
    daemon.envelopeStore.saveCompartmentArtifact(bot.compartmentId, "sessions", codexArtId, {
      ownership: { ownerSpaceId: spA.id, ownerBotId: bot.id, runId: "run_a" },
      files: { "secret.txt": "SPACE_A_ONLY_TRANSCRIPT" },
    });
    const observedCodexRestored: boolean[] = [];
    const codexAdapter = new CodexExecutorAdapter({
      envelopeStore: daemon.envelopeStore,
      codexFactory: (opts) => {
        const codexHome = opts.env?.CODEX_HOME ?? "";
        const restoredFile = path.join(codexHome, "sessions/secret.txt");
        observedCodexRestored.push(fs.existsSync(restoredFile));
        const fakeThread = {
          id: codexSessId,
          runStreamed: async () => ({
            events: (async function* () {
              yield { type: "item.completed", item: { type: "agent_message", text: "codex ok" } };
              yield { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } };
            })(),
          }),
        };
        return {
          startThread: () => fakeThread,
          resumeThread: () => fakeThread,
        } as unknown as ReturnType<NonNullable<NonNullable<ConstructorParameters<typeof CodexExecutorAdapter>[0]>["codexFactory"]>>;
      },
    });

    await codexAdapter.executeStep({
      runId: "run_b",
      spaceId: spB.id,
      compartmentId: spB.compartmentId,
      botId: bot.id,
      botCompartmentId: bot.compartmentId,
      resumeSessionId: codexSessId,
      provider: "openai",
      modelId: "gpt-5.4",
      staticSystemPrefix: "sys",
      dynamicContext: "",
      prompt: "hi from B",
      allowedTools: [],
      capCeiling: BASE_CAP,
      maxCostUsd: 0.2,
      signal: new AbortController().signal,
    });
    assert.equal(observedCodexRestored[0], false, "Space B MUST NOT restore Space A's Codex session");

    await codexAdapter.executeStep({
      runId: "run_a2",
      spaceId: spA.id,
      compartmentId: spA.compartmentId,
      botId: bot.id,
      botCompartmentId: bot.compartmentId,
      resumeSessionId: codexSessId,
      provider: "openai",
      modelId: "gpt-5.4",
      staticSystemPrefix: "sys",
      dynamicContext: "",
      prompt: "hi from A",
      allowedTools: [],
      capCeiling: BASE_CAP,
      maxCostUsd: 0.2,
      signal: new AbortController().signal,
    });
    // Note: Space B's run overwrote nothing because restoredForResume was false & its fakeThread kept codexSessId without writing files; re-seed Space A session before verifying Space A restore!
    daemon.envelopeStore.saveCompartmentArtifact(bot.compartmentId, "sessions", codexArtId, {
      ownership: { ownerSpaceId: spA.id, ownerBotId: bot.id, runId: "run_a" },
      files: { "secret.txt": "SPACE_A_ONLY_TRANSCRIPT" },
    });
    await codexAdapter.executeStep({
      runId: "run_a3",
      spaceId: spA.id,
      compartmentId: spA.compartmentId,
      botId: bot.id,
      botCompartmentId: bot.compartmentId,
      resumeSessionId: codexSessId,
      provider: "openai",
      modelId: "gpt-5.4",
      staticSystemPrefix: "sys",
      dynamicContext: "",
      prompt: "hi again from A",
      allowedTools: [],
      capCeiling: BASE_CAP,
      maxCostUsd: 0.2,
      signal: new AbortController().signal,
    });
    assert.equal(observedCodexRestored[2], true, "Space A MUST restore its own Codex session");

    // 2. Pi session owned by Space A (and ownerless legacy session) MUST NOT restore into Space B, while Space A restores cleanly!
    const piSessId = "pi_sess_cross_01";
    const piArtId = `pi_${sha256Text(piSessId).slice(0, 24)}`;
    const sampleEntry = {
      type: "message",
      id: "entry_1",
      parentId: null,
      timestamp: new Date().toISOString(),
      message: { role: "user", content: [{ type: "text", text: "SPACE_A_PI_SECRET" }], timestamp: Date.now() },
    };
    daemon.envelopeStore.saveCompartmentArtifact(bot.compartmentId, "sessions", piArtId, {
      ownership: { ownerSpaceId: spA.id, ownerBotId: bot.id, runId: "run_a" },
      sessionId: piSessId,
      header: { type: "session", version: 3, id: piSessId, timestamp: new Date().toISOString(), cwd: dir },
      entries: [sampleEntry],
    });
    const observedPiEntries: number[] = [];
    const piAdapter = new PiCodingExecutorAdapter({
      envelopeStore: daemon.envelopeStore,
      configureModelRuntime: (rt) => {
        const faux = fauxProvider({
          provider: "faux-pi-own",
          models: [{ id: "m1", cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }],
        });
        faux.setResponses([fauxAssistantMessage([fauxText("pi ok")])]);
        rt.registerNativeProvider(faux.provider);
      },
      createSessionFn: async (opts) => {
        const entries = opts.sessionManager?.getEntries() ?? [];
        observedPiEntries.push(entries.length);
        return {
          session: {
            sessionId: piSessId,
            messages: [{ role: "assistant", content: [{ type: "text", text: "pi ok" }] }],
            subscribe: () => () => {},
            prompt: async () => {},
            abort: async () => {},
            dispose: async () => {},
          } as unknown as Awaited<ReturnType<NonNullable<NonNullable<ConstructorParameters<typeof PiCodingExecutorAdapter>[0]>["createSessionFn"]>>>["session"],
        };
      },
    });

    await piAdapter.executeStep({
      runId: "run_pi_b",
      spaceId: spB.id,
      compartmentId: spB.compartmentId,
      botId: bot.id,
      botCompartmentId: bot.compartmentId,
      resumeSessionId: piSessId,
      provider: "faux-pi-own",
      modelId: "m1",
      staticSystemPrefix: "sys",
      dynamicContext: "",
      prompt: "hi from B",
      allowedTools: [],
      capCeiling: BASE_CAP,
      maxCostUsd: 0.2,
      signal: new AbortController().signal,
    });
    assert.equal(observedPiEntries[0], 0, "Space B MUST NOT restore Space A's Pi session entries");

    // Re-seed owned artifact & verify Space A restores its own entry
    daemon.envelopeStore.saveCompartmentArtifact(bot.compartmentId, "sessions", piArtId, {
      ownership: { ownerSpaceId: spA.id, ownerBotId: bot.id, runId: "run_a" },
      sessionId: piSessId,
      header: { type: "session", version: 3, id: piSessId, timestamp: new Date().toISOString(), cwd: dir },
      entries: [sampleEntry],
    });
    await piAdapter.executeStep({
      runId: "run_pi_a",
      spaceId: spA.id,
      compartmentId: spA.compartmentId,
      botId: bot.id,
      botCompartmentId: bot.compartmentId,
      resumeSessionId: piSessId,
      provider: "faux-pi-own",
      modelId: "m1",
      staticSystemPrefix: "sys",
      dynamicContext: "",
      prompt: "hi from A",
      allowedTools: [],
      capCeiling: BASE_CAP,
      maxCostUsd: 0.2,
      signal: new AbortController().signal,
    });
    assert.equal(observedPiEntries[1], 1, "Space A MUST restore its own Pi session entries");

    // Ownerless legacy Pi session MUST NOT restore into any Space-scoped run!
    daemon.envelopeStore.saveCompartmentArtifact(bot.compartmentId, "sessions", piArtId, {
      sessionId: piSessId,
      header: { type: "session", version: 3, id: piSessId, timestamp: new Date().toISOString(), cwd: dir },
      entries: [sampleEntry],
    });
    await piAdapter.executeStep({
      runId: "run_pi_legacy",
      spaceId: spA.id,
      compartmentId: spA.compartmentId,
      botId: bot.id,
      botCompartmentId: bot.compartmentId,
      resumeSessionId: piSessId,
      provider: "faux-pi-own",
      modelId: "m1",
      staticSystemPrefix: "sys",
      dynamicContext: "",
      prompt: "hi legacy",
      allowedTools: [],
      capCeiling: BASE_CAP,
      maxCostUsd: 0.2,
      signal: new AbortController().signal,
    });
    assert.equal(observedPiEntries[2], 0, "Ownerless legacy Pi session MUST NOT restore into Space-scoped runs");
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
