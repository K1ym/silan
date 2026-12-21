import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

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
});

const { QueryObserver } = await import("@tanstack/react-query");
const { createSilanQueryClient } = await import("../src/lib/queryClient.ts");
const { queryKeys } = await import("../src/lib/queryKeys.ts");
const { SilanApiError, SilanHttpBase } = await import("../src/api/silanTransport.ts");
const { parseArgv, extractGlobalOptions } = await import("../../../apps/cli/src/argv.ts");
const { DAEMON_EVENT_TYPES } = await import("../../../packages/contracts/src/runtime.ts");
const { WELL_KNOWN_BOT_HARNESSES } = await import("../src/api/silanTypes.ts");
const { SilanCoreClient } = await import("../src/api/silanClientCore.ts");
const { mapDaemonSpace } = await import("../src/hooks/daemonMappers.ts");
const governanceApi = await import("../src/api/governanceApi.ts");
const s2Api = await import("../src/api/s2Api.ts");
const playbooksV2Api = await import("../src/api/playbooksV2Api.ts");
const sharedSpacesApi = await import("../src/api/sharedSpacesApi.ts");
const mcpMemoryApi = await import("../src/api/mcpMemoryApi.ts");
const v05Queries = await import("../src/hooks/useV05DomainQueries.ts");
const { applyDaemonEventToQueryClient, planFullDaemonEventInvalidation } =
  await import("../src/lib/wsQueryPatcher.ts");

// Real backend Zod schemas for B10 executable contract parity
const s2Zod = await import("../../../packages/contracts/src/v05-s2.ts");
const handoffZod = await import("../../../packages/contracts/src/v05-handoff.ts");
const playbookZod = await import("../../../packages/contracts/src/v05-playbook.ts");
const sharedZod = await import("../../../packages/contracts/src/v05-shared-space.ts");
const mcpZod = await import("../../../packages/contracts/src/v05-mcp-memory.ts");
const botsZod = await import("../../../packages/contracts/src/v04-bots.ts");
const spaceCapZod = await import("../../../packages/contracts/src/space-capabilities.ts");
const waveD2Zod = await import("../../../packages/contracts/src/v04-waveD2.ts");

import type { E2eeEnvelopeV1, SpaceCapabilities, WorktreeIsolationConfig } from "../src/lib/v04Contracts.ts";
import type {
  BatchCoEditManifest,
  CreateMcpMemoryClientInput,
  CreatePlaybookV2Input,
  CreateSharedSpaceInput,
  CreateSharedSpaceInviteInput,
  CreateSharedSpaceModeBDraftInput,
  EvictSharedSpaceMemberInput,
  ExecutorAttemptRecord,
  FailoverCandidate,
  HandoffBundleV1,
  JoinSharedSpaceAsPeerInput,
  JoinSharedSpaceInput,
  McpMemoryClient,
  MemoryExternalProposal,
  PlaybookDefinitionV2,
  PlaybookEvolutionProposal,
  PlaybookRunV2,
  PromoteSharedSpaceHostInput,
  PublishSharedSpaceExcerptInput,
  ReflectPlaybookInput,
  ResolveExternalMemoryProposalInput,
  ResolvePlaybookProposalInput,
  RunPlaybookV2Input,
  S2ExecutionTrace,
  S2FilesPatchBatchInput,
  S2SuspendedFiberState,
  SharedSpace,
  SharedSpaceConflictDraftCard,
  SharedSpaceForgetReceipt,
  SharedSpaceNoteEditInput,
  SharedSpacePrivateDraft,
  SharedSpaceSyncRecord,
  UpdateMcpMemoryClientInput,
  UpdateTrustCellEnvelopeInput,
} from "../src/lib/v05Contracts.ts";
import type { BotCapPreset, DaemonSpace, PrivacyAuditResponse } from "../src/api/silanTypes.ts";

type RecordedCall = { method: string; path: string; body: unknown };

function createSpyRequester(responder?: (method: string, reqPath: string, body?: unknown) => unknown) {
  const calls: RecordedCall[] = [];
  const requester = {
    async request<T>(method: string, reqPath: string, body?: unknown): Promise<T> {
      calls.push({ method, path: reqPath, body });
      if (responder) return (await responder(method, reqPath, body)) as T;
      return { ok: true } as T;
    },
  };
  return { calls, requester };
}

const SHA64 = "a".repeat(64);
const SHA64_B = "b".repeat(64);
const NOW = 1_750_000_000_000;

test("WaveE4-Lane2: S2 API (5 routes) + governance updateTrustCellEnvelope (1 route) + 409 wake_rejected parser", async () => {
  const { calls, requester } = createSpyRequester();

  await s2Api.listS2Batches("sp/1", requester);
  await s2Api.getS2Batch("sp/1", "batch/1", requester);
  await s2Api.stageS2Batch(
    "sp/1",
    {
      summary: "Update 2 docs",
      files: [{ path: "notes/a.md", newContent: "# Hi", expectedPreState: { existed: false, sha256: null }, createParents: true }],
      forceAsk: true,
    },
    requester,
  );
  await s2Api.resumeS2Fiber("sp/1", "fib/1", { approved: true, reason: "Verified diff" }, requester);
  await s2Api.undoS2Batch("sp/1", "batch/1", requester);
  await governanceApi.updateTrustCellEnvelope("cell/1", { maxFilesPerAction: 5, maxOpsPerHour: 20 }, requester);

  assert.equal(calls.length, 6);
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.path}`),
    [
      "GET /api/spaces/sp%2F1/s2/batches",
      "GET /api/spaces/sp%2F1/s2/batches/batch%2F1",
      "POST /api/spaces/sp%2F1/s2/batches",
      "POST /api/spaces/sp%2F1/s2/fibers/fib%2F1/resume",
      "POST /api/spaces/sp%2F1/s2/batches/batch%2F1/undo",
      "PATCH /api/trust-cells/cell%2F1/envelope",
    ],
  );
  assert.deepEqual(calls[3].body, { approved: true, reason: "Verified diff" });
  assert.deepEqual(calls[4].body, {});
  assert.deepEqual(calls[5].body, { maxFilesPerAction: 5, maxOpsPerHour: 20 });

  // 409 wake_rejected parser (daemon returns NO `error` key, so SilanApiError.code is "HTTP_409")
  const wakeErr = new SilanApiError(409, "HTTP_409", "Conflict", {
    status: "wake_rejected",
    fiberId: "fib_9",
    wakeState: "NeedsReauthorization",
    reason: "MandateFingerprintChanged",
  });
  assert.deepEqual(s2Api.extractS2WakeRejected(wakeErr), {
    status: "wake_rejected",
    fiberId: "fib_9",
    wakeState: "NeedsReauthorization",
    reason: "MandateFingerprintChanged",
  });
  assert.equal(s2Api.extractS2WakeRejected(new SilanApiError(409, "NoteRevisionConflict", "Conflict", {})), null);
  assert.equal(s2Api.extractS2WakeRejected(new SilanApiError(400, "HTTP_400", "Bad", { status: "wake_rejected", fiberId: "f", wakeState: "s" })), null);
  assert.equal(s2Api.extractS2WakeRejected(new Error("generic")), null);
});

test("WaveE4-Lane2: Playbooks V2 API (10 routes) + 409 PlaybookVersionConflict detector", async () => {
  const { calls, requester } = createSpyRequester();

  await playbooksV2Api.listSpacePlaybooksV2("sp/1", { allVersions: true, includeUpcastV1: true }, requester);
  await playbooksV2Api.createPlaybookV2(
    "sp/1",
    {
      slug: "weekly-check",
      name: "Weekly Check",
      description: "Verify figures",
      steps: [{ id: "st_1", title: "Inspect", description: "Read docs", actionKind: "inspect" }],
      acceptancePredicates: [{ id: "pr_1", kind: "human_signoff", label: "Sign off", prompt: "Approve?" }],
    },
    requester,
  );
  await playbooksV2Api.upcastPlaybookV1ToV2("sp/1", requester);
  await playbooksV2Api.getPlaybookV2Detail("sp/1", "pb/1", requester);
  await playbooksV2Api.listPlaybookV2Runs("sp/1", "pb/1", { limit: 15 }, requester);
  await playbooksV2Api.signoffPlaybookV2Run("sp/1", "pb/1", "run/1", { approvedPredicateIds: ["pr_1"] }, requester);
  await playbooksV2Api.runPlaybookV2("sp/1", "pb/1", { inputs: { notes: ["n1"] }, humanApprovedSignoffIds: ["pr_1"] }, requester);
  await playbooksV2Api.reflectPlaybookV2("sp/1", "pb/1", { maxRunsToAnalyze: 10 }, requester);
  await playbooksV2Api.approvePlaybookV2Proposal("sp/1", "pb/1", "prop/1", requester);
  await playbooksV2Api.resolvePlaybookV2Proposal("sp/1", "pb/1", "prop/1", { decision: "reject" }, requester);

  assert.equal(calls.length, 10);
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.path}`),
    [
      "GET /api/spaces/sp%2F1/playbooks/v2?allVersions=true&includeUpcastV1=true",
      "POST /api/spaces/sp%2F1/playbooks/v2",
      "POST /api/spaces/sp%2F1/playbooks/v2/upcast-v1",
      "GET /api/spaces/sp%2F1/playbooks/v2/pb%2F1",
      "GET /api/spaces/sp%2F1/playbooks/v2/pb%2F1/runs?limit=15",
      "POST /api/spaces/sp%2F1/playbooks/v2/pb%2F1/runs/run%2F1/signoff",
      "POST /api/spaces/sp%2F1/playbooks/v2/pb%2F1/run",
      "POST /api/spaces/sp%2F1/playbooks/v2/pb%2F1/reflect",
      "POST /api/spaces/sp%2F1/playbooks/v2/pb%2F1/proposals/prop%2F1/approve",
      "POST /api/spaces/sp%2F1/playbooks/v2/pb%2F1/proposals/prop%2F1/resolve",
    ],
  );
  assert.deepEqual(calls[5].body, { approvedPredicateIds: ["pr_1"] });
  assert.deepEqual(calls[9].body, { decision: "reject" });

  // 409 PlaybookVersionConflict detection
  const errByCode = new SilanApiError(409, "PlaybookVersionConflict: stale baseVersion", "Conflict", {
    error: "PlaybookVersionConflict: stale baseVersion",
  });
  const errByDetails = new SilanApiError(409, "HTTP_409", "Conflict", { error: "PlaybookVersionConflict: already approved" });
  const other409 = new SilanApiError(409, "SpaceArchived", "Conflict", { error: "SpaceArchived" });
  assert.equal(playbooksV2Api.isPlaybookVersionConflictError(errByCode), true);
  assert.equal(playbooksV2Api.isPlaybookVersionConflictError(errByDetails), true);
  assert.equal(playbooksV2Api.isPlaybookVersionConflictError(other409), false);
  assert.equal(playbooksV2Api.isPlaybookVersionConflictError(new SilanApiError(400, "PlaybookVersionConflict", "Bad")), false);
});

test("WaveE4-Lane2: Shared Spaces API (16 routes), bare E2eeEnvelopeV1 on sync/ingest & 409 conflictCard parser", async () => {
  const { calls, requester } = createSpyRequester();

  const env: E2eeEnvelopeV1 = {
    version: 1,
    envelopeId: "env_shared_1",
    senderPubId: "pub_sender_1234",
    recipientPubId: "pub_host_5678",
    msgType: "SPACE_SYNC_DELTA",
    leaseId: "shspc_1",
    fencingToken: 2,
    authorityEpoch: 1,
    seqNo: 1,
    expiresAtMs: NOW + 60_000,
    ephemeralPubB64: "E".repeat(44),
    nonceB64: "N".repeat(32),
    ciphertextB64: "C".repeat(32),
    signatureB64: "S".repeat(88),
  };

  await sharedSpacesApi.listSharedSpaces(requester);
  await sharedSpacesApi.createSharedSpace({ name: "Team Ops", displayName: "Alice" }, requester);
  await sharedSpacesApi.getSharedSpaceDetail("sh/1", requester);
  await sharedSpacesApi.createSharedSpaceInvite("sh/1", { ttlSeconds: 300 }, requester);
  await sharedSpacesApi.joinSharedSpace(
    "sh/1",
    {
      inviteToken: "slnsh_1234567890abcdef",
      pubId: "pub_peer_1234",
      displayName: "Bob",
      ed25519PubB64: "A".repeat(44),
      x25519PubB64: "B".repeat(44),
    },
    requester,
  );
  await sharedSpacesApi.joinSharedSpaceAsPeer(
    {
      spaceId: "shspc_1",
      name: "Team Ops",
      hostPubId: "pub_host_1234",
      hostEd25519PubB64: "A".repeat(44),
      hostX25519PubB64: "B".repeat(44),
      keyEpoch: 1,
      members: [
        {
          pubId: "pub_host_1234",
          displayName: "Alice",
          ed25519PubB64: "A".repeat(44),
          x25519PubB64: "B".repeat(44),
          role: "host",
          status: "active",
          keyEpochAck: 1,
          lastAckedSeq: 0,
          joinedAtMs: NOW,
          evictedAtMs: null,
        },
      ],
    },
    requester,
  );
  await sharedSpacesApi.evictSharedSpaceMember("sh/1", { pubId: "pub_peer_1234", reason: "Left project" }, requester);
  await sharedSpacesApi.promoteSharedSpaceHost("sh/1", { newHostPubId: "pub_peer_5678" }, requester);
  await sharedSpacesApi.pullSharedSpaceSync("sh/1", requester);
  await sharedSpacesApi.ingestSharedSpaceSync("sh/1", env, requester);
  await sharedSpacesApi.forgetSharedSpace("sh/1", requester);
  await sharedSpacesApi.createSharedSpaceModeBDraft("sh/1", { title: "Summary", excerptText: "Redacted excerpt" }, requester);
  await sharedSpacesApi.publishSharedSpaceExcerpt("sh/1", { draftId: "dr_1", humanApproved: true }, requester);
  await sharedSpacesApi.dispatchSharedSpaceEffect("sh/1", "eff/1", { noteId: "n1", baseRevision: 2 }, requester);
  await sharedSpacesApi.cancelSharedSpaceEffect("sh/1", "eff/1", requester);
  await sharedSpacesApi.editSharedSpaceNote("sh/1", "n/1", { baseRevision: 2, content: "Updated text" }, requester);

  assert.equal(calls.length, 16);
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.path}`),
    [
      "GET /api/shared-spaces",
      "POST /api/shared-spaces",
      "GET /api/shared-spaces/sh%2F1",
      "POST /api/shared-spaces/sh%2F1/invites",
      "POST /api/shared-spaces/sh%2F1/join",
      "POST /api/shared-spaces/join-peer",
      "POST /api/shared-spaces/sh%2F1/evict",
      "POST /api/shared-spaces/sh%2F1/promote-host",
      "POST /api/shared-spaces/sh%2F1/sync/pull",
      "POST /api/shared-spaces/sh%2F1/sync/ingest",
      "POST /api/shared-spaces/sh%2F1/forget",
      "POST /api/shared-spaces/sh%2F1/mode-b/drafts",
      "POST /api/shared-spaces/sh%2F1/publish-excerpt",
      "POST /api/shared-spaces/sh%2F1/effects/eff%2F1/dispatch",
      "POST /api/shared-spaces/sh%2F1/effects/eff%2F1/cancel",
      "POST /api/shared-spaces/sh%2F1/notes/n%2F1/edits",
    ],
  );

  // CRITICAL: sync/ingest sends BARE E2eeEnvelopeV1, NOT `{ envelope }`!
  const ingestBody = calls[9].body as Record<string, unknown>;
  assert.equal("envelope" in ingestBody, false, "sync/ingest must send bare E2eeEnvelopeV1, not { envelope }");
  assert.deepEqual(ingestBody, env);

  // 409 NoteRevisionConflict conflictCard extraction
  const card: SharedSpaceConflictDraftCard = {
    noteId: "note_1",
    spaceId: "shspc_1",
    expectedRevision: 2,
    actualRevision: 3,
    localProposedMarkdown: "Local edit",
    remoteCurrentMarkdown: "Remote latest",
    conflicts: [{ reason: "RevisionMismatch", expected: 2, actual: 3 }],
    createdAtMs: NOW,
  };
  const conflictErr = new SilanApiError(409, "NoteRevisionConflict", "Conflict", {
    error: "NoteRevisionConflict",
    conflictCard: card,
  });
  assert.deepEqual(sharedSpacesApi.extractSharedConflictCard(conflictErr), card);
  assert.equal(sharedSpacesApi.extractSharedConflictCard(new SilanApiError(409, "Other", "Conflict", {})), null);
  assert.equal(sharedSpacesApi.extractSharedConflictCard(new SilanApiError(400, "Bad", "Bad", { conflictCard: card })), null);
});

test("WaveE4-Lane2: MCP Memory API (7 routes) + pure connection snippet builder (zero token leak into URL/argv)", async () => {
  const { calls, requester } = createSpyRequester();

  await mcpMemoryApi.listMcpMemoryClients(requester);
  await mcpMemoryApi.createMcpMemoryClient({ name: "Claude Desktop", allowedSpaceIds: ["sp_1"], allowPropose: false }, requester);
  await mcpMemoryApi.updateMcpMemoryClient("cl/1", { allowPropose: true, allowedSpaceIds: ["sp_1", "sp_2"] }, requester);
  await mcpMemoryApi.revokeMcpMemoryClient("cl/1", requester);
  await mcpMemoryApi.deleteMcpMemoryClient("cl/1", requester);
  await mcpMemoryApi.listMcpMemoryProposals({ spaceId: "sp/1", status: "pending", limit: 50 }, requester);
  await mcpMemoryApi.resolveMcpMemoryProposal("pr/1", { decision: "approve", reason: "Looks accurate" }, requester);

  assert.equal(calls.length, 7);
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.path}`),
    [
      "GET /api/mcp-memory/clients",
      "POST /api/mcp-memory/clients",
      "PATCH /api/mcp-memory/clients/cl%2F1",
      "POST /api/mcp-memory/clients/cl%2F1/revoke",
      "DELETE /api/mcp-memory/clients/cl%2F1",
      "GET /api/mcp-memory/proposals?spaceId=sp%2F1&status=pending&limit=50",
      "POST /api/mcp-memory/proposals/pr%2F1/resolve",
    ],
  );

  // Snippet builder with token
  const secretToken = "slnmcp_deadbeef00112233445566778899aabbccddeeff0011";
  const snippets = mcpMemoryApi.buildMcpMemoryConnectionSnippets({
    origin: "http://127.0.0.1:4731/",
    token: secretToken,
    clientName: "Claude Desktop!",
  });
  assert.equal(snippets.serverKey, "silan-memory-claude-desktop");
  assert.equal(snippets.streamableHttpUrl, "http://127.0.0.1:4731/mcp/memory");
  assert.equal(snippets.streamableHttpUrl.includes(secretToken), false, "token must NEVER appear in URL");
  assert.equal(snippets.stdioCommand, "silan mcp-memory serve --url http://127.0.0.1:4731");
  assert.equal(snippets.stdioCommand.includes(secretToken), false, "token must NEVER appear in stdio command argv");

  const httpJson = JSON.parse(snippets.streamableHttpConfigJson);
  assert.equal(httpJson.mcpServers[snippets.serverKey].url, "http://127.0.0.1:4731/mcp/memory");
  assert.equal(httpJson.mcpServers[snippets.serverKey].headers.Authorization, `Bearer ${secretToken}`);

  const stdioJson = JSON.parse(snippets.stdioConfigJson);
  assert.equal(stdioJson.mcpServers[snippets.serverKey].command, "silan");
  assert.deepEqual(stdioJson.mcpServers[snippets.serverKey].args, ["mcp-memory", "serve", "--url", "http://127.0.0.1:4731"]);
  assert.equal(stdioJson.mcpServers[snippets.serverKey].env.SILAN_MCP_MEMORY_TOKEN, secretToken);

  // Snippet builder without token uses safe placeholder
  const noTok = mcpMemoryApi.buildMcpMemoryConnectionSnippets({});
  assert.equal(noTok.serverKey, "silan-memory");
  assert.ok(noTok.stdioConfigJson.includes("<PASTE_SLNMCP_TOKEN>"));
});

test("WaveE4-Lane2: SilanCoreClient updateSpaceBot, extended attachSpaceBot, turn harness/fallbackCandidates & mapDaemonSpace spaceKind", async () => {
  const client = new SilanCoreClient({ baseUrl: "http://127.0.0.1:4731" });
  const recorded: RecordedCall[] = [];
  const sseRecorded: { path: string; body: unknown }[] = [];

  (client as unknown as { request: typeof client.request }).request = async <T>(method: string, reqPath: string, body?: unknown) => {
    recorded.push({ method, path: reqPath, body });
    return { ok: true } as T;
  };
  (client as unknown as { streamSse: typeof client.streamSse }).streamSse = async (reqPath: string, body: unknown) => {
    sseRecorded.push({ path: reqPath, body });
  };

  const fallback: FailoverCandidate[] = [{ harness: "codex", provider: "openai", modelId: "gpt-5" }];
  const capCeiling: BotCapPreset = {
    allowedRights: ["ReadPlain", "Propose"],
    allowFileWrite: false,
    allowBrowser: false,
    allowExternalEgress: false,
    maxSpendUsdPerTurn: 1,
    allowedFallbackProviders: ["anthropic"],
  };

  await client.attachSpaceBot("sp/1", { botId: "b1", harnessOverride: "s2", capCeiling });
  await client.updateSpaceBot("sp/1", "b/1", { harnessOverride: "claude", capCeiling, status: "active" });
  await client.runtimeTurn({ spaceId: "sp_1", prompt: "Hi", harness: "s2", fallbackCandidates: fallback });
  await client.streamRuntimeTurn({ spaceId: "sp_1", prompt: "Hi", harness: "s2", fallbackCandidates: fallback }, () => {});
  await client.botDirectTurn("b/1", { prompt: "Direct", harness: "codex", fallbackCandidates: fallback });
  await client.streamBotDirectTurn("b/1", { prompt: "Direct", harness: "codex", fallbackCandidates: fallback }, () => {});

  assert.deepEqual(
    recorded.map((c) => `${c.method} ${c.path}`),
    [
      "POST /api/spaces/sp%2F1/bots",
      "PATCH /api/spaces/sp%2F1/bots/b%2F1",
      "POST /api/runtime/turn",
      "POST /api/bots/b%2F1/turn",
    ],
  );
  assert.deepEqual((recorded[2].body as Record<string, unknown>).fallbackCandidates, fallback);
  assert.equal((recorded[2].body as Record<string, unknown>).harness, "s2");
  assert.equal((recorded[3].body as Record<string, unknown>).harness, "codex");
  assert.deepEqual(sseRecorded.map((c) => c.path), ["/api/runtime/turn", "/api/bots/b%2F1/turn"]);
  assert.equal((sseRecorded[0].body as Record<string, unknown>).harness, "s2");
  assert.deepEqual((sseRecorded[1].body as Record<string, unknown>).fallbackCandidates, fallback);

  // DaemonSpace -> SpaceItem spaceKind mapping
  const baseSpace: DaemonSpace = {
    id: "sp_1", name: "Personal", status: "active", compartmentId: "cmp_sp_1",
    mountedFolders: [], isCodeSpace: false, tags: [], lifecycleState: "active",
    archivedAtMs: null, createdAtMs: NOW, updatedAtMs: NOW,
  };
  assert.equal(mapDaemonSpace(baseSpace).spaceKind, "personal");
  assert.equal(mapDaemonSpace({ ...baseSpace, spaceKind: "shared" }).spaceKind, "shared");
});

test("WaveE4-Lane2 B10: Executable Zod parity across all 5 v0.5 contract pillars + v04-bots + space-capabilities + v04-waveD2", () => {
  // 0. Harnesses parity (includes "s2")
  assert.deepEqual([...WELL_KNOWN_BOT_HARNESSES], [...botsZod.WELL_KNOWN_BOT_HARNESSES]);
  assert.ok(WELL_KNOWN_BOT_HARNESSES.includes("s2"));
  assert.equal(botsZod.BotHarnessSchema.parse("s2"), "s2");

  // 1. S2 contracts
  const batchInput: S2FilesPatchBatchInput = {
    summary: "Batch edit 1 file and 1 note",
    files: [{ path: "docs/a.md", newContent: "hello", expectedPreState: { existed: false, sha256: null }, createParents: true }],
    notes: [{ noteId: "note_1", baseRevision: 1, operations: [{ op: "insert", kind: "paragraph", content: "added" }] }],
  };
  s2Zod.S2FilesPatchBatchInputSchema.parse(batchInput);

  const manifest: BatchCoEditManifest = {
    manifestVersion: 1, batchId: "batch_1", spaceId: "sp_1", compartmentId: "cmp_sp_1",
    summary: "Batch edit", fiberId: "fib_1", fiberGeneration: 1, programHash: SHA64,
    actorScope: "silan:brain", noteAuthor: "silan", actorId: "human_1", botId: null, botCompartmentId: null,
    targetScope: "docs/**", manifestDigestSha256: SHA64, authorityEpoch: 1, mandateFingerprint: SHA64,
    trustCellEligible: true, trustCellId: "tc_1", status: "staged",
    files: [{
      path: "docs/a.md", canonicalPath: "/ws/docs/a.md", preassignedEffectId: "eff_1",
      expectedPreState: { existed: false, sha256: null }, newContent: "hello", createParents: true,
      unifiedDiff: "+hello", bytesChanged: 5, commitState: "pending",
    }],
    notes: [], priorNoteSnapshots: [], notesRestored: false, ambiguousEffectIds: [], conflictPaths: [],
    ownership: { ownerSpaceId: "sp_1", ownerBotId: null, runId: null }, createdAtMs: NOW, updatedAtMs: NOW,
  };
  s2Zod.BatchCoEditManifestSchema.parse(manifest);

  const fiber: S2SuspendedFiberState = {
    version: 1, fiberId: "fib_1", generation: 1, programHash: SHA64, spaceId: "sp_1", compartmentId: "cmp_sp_1",
    kind: "batch_coedit", batchId: "batch_1", summary: "Awaiting confirm", unifiedDiffs: [{ target: "docs/a.md", diff: "+hello" }],
    authorityEpoch: 1, mandateFingerprint: SHA64, status: "suspended",
    ownership: { ownerSpaceId: "sp_1", ownerBotId: null, runId: null }, createdAtMs: NOW, updatedAtMs: NOW,
  };
  s2Zod.S2SuspendedFiberStateSchema.parse(fiber);

  const trace: S2ExecutionTrace = {
    runId: "run_1", stepsExecuted: 2, modelCalls: 1, compactionsTriggered: 0, compactedResultCount: 0,
    suspendedFiberId: "fib_1", batchIds: ["batch_1"],
    toolCalls: [{ stepIndex: 0, callId: "tc_1", toolName: "doc_catalog", effectClass: "pure_read", status: "ok", durationMs: 12, compacted: false }],
    pcTaint: "L_public", remainingFuel: 18,
  };
  s2Zod.S2ExecutionTraceSchema.parse(trace);

  const envInput: UpdateTrustCellEnvelopeInput = { maxFilesPerAction: 4, maxOpsPerHour: 30 };
  s2Zod.UpdateTrustCellEnvelopeInputSchema.parse(envInput);

  // 2. Handoff + SpaceCapabilities + UpdateSpaceBot
  const cand: FailoverCandidate = { harness: "claude", provider: "anthropic", modelId: "claude-sonnet-4-5" };
  handoffZod.FailoverCandidateSchema.parse(cand);
  const bundle: HandoffBundleV1 = {
    version: 1, handoffId: "ho_1", runId: "run_1", spaceId: "sp_1", compartmentId: "cmp_sp_1",
    botId: null, sourceCompartmentIds: ["cmp_sp_1"], authorityEpoch: 1, mandateFingerprint: SHA64,
    fromHarness: "s2", fromProvider: "openai", fromModelId: "gpt-5",
    toHarness: "claude", toProvider: "anthropic", toModelId: "claude-sonnet-4-5",
    failoverReason: "quota_exhausted", livingSynthesisSummary: "", activeMandates: [], activeDeliberations: [],
    situationFrameSummary: "", frozenPlanStepOutputs: [], recentCheckpoints: [], recentToolSummaries: [],
    committedEffectIds: [], userStatedConstraintHash: SHA64, bundleDigestSha256: SHA64_B, createdAtMs: NOW,
  };
  handoffZod.HandoffBundleV1Schema.parse(bundle);
  const attempt: ExecutorAttemptRecord = {
    attemptId: "att_1", runId: "run_1", spaceId: "sp_1", botId: null, sourceCompartmentIds: ["cmp_sp_1"],
    handoffArtifactId: "ho_1", status: "failed_over", dispatchedEffectIds: [], startedAtMs: NOW, endedAtMs: NOW + 100,
  };
  handoffZod.ExecutorAttemptRecordSchema.parse(attempt);

  const wtCfg: WorktreeIsolationConfig = {
    enabled: true, allowNativeCliWorktreeWrite: false, strategy: "vcs_worktree",
    requireCleanDiffBeforeMerge: true, requireOutboundLeakFirewall: true,
  };
  const spaceCaps: SpaceCapabilities = {
    verificationRecipes: [], reviewRecipes: [], remoteComputeGates: [],
    worktreeIsolation: wtCfg, allowedFallbackProviders: ["anthropic", "google"],
  };
  spaceCapZod.WorktreeIsolationConfigSchema.parse(wtCfg);
  spaceCapZod.SpaceCapabilitiesSchema.parse(spaceCaps);
  botsZod.UpdateSpaceBotInputSchema.parse({
    harnessOverride: "s2",
    capCeiling: { allowedRights: ["ReadPlain"], allowFileWrite: false, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: 1, allowedFallbackProviders: ["anthropic"] },
  });

  // 3. Playbook V2
  const createPb: CreatePlaybookV2Input = {
    slug: "invoice-audit", name: "Invoice Audit", description: "Check totals", status: "published",
    inputs: [{ name: "docs", slotType: "source_bundle", description: "Invoices", required: true }],
    steps: [{ id: "st_1", title: "Extract", description: "Parse lines", actionKind: "compute", effectClass: "pure_read", executorBinding: "deterministic" }],
    acceptancePredicates: [
      { id: "p1", kind: "deterministic_assertion", label: "Zero diff", expression: "zero_discrepancies" },
      { id: "p2", kind: "human_signoff", label: "Confirm", prompt: "Approve?" },
    ],
  };
  playbookZod.CreatePlaybookV2InputSchema.parse(createPb);
  const pbDef: PlaybookDefinitionV2 = {
    id: "pbv2_1", spaceId: "sp_1", compartmentId: "cmp_sp_1", slug: "invoice-audit", version: 1, status: "published",
    name: "Invoice Audit", description: "Check totals",
    inputs: createPb.inputs!, steps: createPb.steps, acceptancePredicates: createPb.acceptancePredicates,
    replanHints: [], contributorBotIds: [], createdAtMs: NOW, updatedAtMs: NOW,
  };
  playbookZod.PlaybookDefinitionV2Schema.parse(pbDef);
  const runPbIn: RunPlaybookV2Input = { inputs: { docs: { noteIds: ["n1"] } }, humanApprovedSignoffIds: ["p2"] };
  playbookZod.RunPlaybookV2InputSchema.parse(runPbIn);
  const pbRun: PlaybookRunV2 = {
    id: "pbrun_1", playbookId: "pbv2_1", playbookVersion: 1, spaceId: "sp_1", compartmentId: "cmp_sp_1",
    planRunId: "prun_1", status: "completed", inputsDigestSha256: SHA64, humanActiveMs: 450, interventionCount: 0,
    telemetryEvents: [{ telemetryId: "telem_0123456789abcdef", stepIndex: 0, frictionKind: "slow_step", durationMs: 200, humanActiveMs: 450, interventionCount: 0, recordedAtMs: NOW }],
    acceptanceResults: [{ predicateId: "p1", kind: "deterministic_assertion", passed: true, detail: "discrepancies=0", isolatedRunId: null, score: 1, evaluatedAtMs: NOW }],
    deliverableSummary: "All verified", outputRef: {}, contributorBotIds: [], createdAtMs: NOW, completedAtMs: NOW + 50,
  };
  playbookZod.PlaybookRunV2Schema.parse(pbRun);
  const proposal: PlaybookEvolutionProposal = {
    id: "pbprop_1", playbookId: "pbv2_1", spaceId: "sp_1", compartmentId: "cmp_sp_1", baseVersion: 1, status: "pending",
    evidenceTelemetryIds: ["telem_0123456789abcdef"], rationale: "Reduce slow step",
    patchOps: [{ op: "add_replan_hint", stepIndex: 0, hintCode: "cache_intermediate_bundle" }],
    contributorBotIds: [], publishedVersion: null, createdAtMs: NOW, resolvedAtMs: null,
  };
  playbookZod.PlaybookEvolutionProposalSchema.parse(proposal);
  const refIn: ReflectPlaybookInput = { maxRunsToAnalyze: 5 };
  const resIn: ResolvePlaybookProposalInput = { decision: "approve" };
  playbookZod.ReflectPlaybookInputSchema.parse(refIn);
  playbookZod.ResolvePlaybookProposalInputSchema.parse(resIn);

  // 4. Shared Spaces + 5 SPACE_* E2eeMsgType
  for (const mt of ["SPACE_SYNC_DELTA", "SPACE_SYNC_ACK", "SPACE_KEY_ROTATE", "SPACE_TOMBSTONE", "SPACE_MEMBER_UPDATE"] as const) {
    assert.equal(waveD2Zod.E2eeMsgTypeSchema.parse(mt), mt);
  }
  const createShared: CreateSharedSpaceInput = { name: "Family Plan", displayName: "Host", maxMembers: 4 };
  sharedZod.CreateSharedSpaceInputSchema.parse(createShared);
  const invIn: CreateSharedSpaceInviteInput = { ttlSeconds: 180 };
  sharedZod.CreateSharedSpaceInviteInputSchema.parse(invIn);
  const joinIn: JoinSharedSpaceInput = {
    inviteToken: "slnsh_abcdef0123456789", pubId: "pub_peer_0001", displayName: "Peer",
    ed25519PubB64: "A".repeat(44), x25519PubB64: "B".repeat(44),
  };
  sharedZod.JoinSharedSpaceInputSchema.parse(joinIn);
  const member = {
    pubId: "pub_host_0001", displayName: "Host", ed25519PubB64: "A".repeat(44), x25519PubB64: "B".repeat(44),
    role: "host" as const, status: "active" as const, keyEpochAck: 1, lastAckedSeq: 0, joinedAtMs: NOW, evictedAtMs: null,
  };
  const joinPeerIn: JoinSharedSpaceAsPeerInput = {
    spaceId: "shspc_1", name: "Family Plan", hostPubId: "pub_host_0001", hostEd25519PubB64: "A".repeat(44),
    hostX25519PubB64: "B".repeat(44), keyEpoch: 1, spaceKeyHex: SHA64, members: [member],
  };
  sharedZod.JoinSharedSpaceAsPeerInputSchema.parse(joinPeerIn);
  const evictIn: EvictSharedSpaceMemberInput = { pubId: "pub_peer_0001", reason: "Done" };
  const promoteIn: PromoteSharedSpaceHostInput = { newHostPubId: "pub_peer_0001" };
  sharedZod.EvictSharedSpaceMemberInputSchema.parse(evictIn);
  sharedZod.PromoteSharedSpaceHostInputSchema.parse(promoteIn);
  const shSpace: SharedSpace = {
    spaceId: "shspc_1", compartmentId: "cmp_shared_shspc_1", name: "Family Plan", hostPubId: "pub_host_0001",
    keyEpoch: 1, maxMembers: 5, maxSourceDisclosureUnits: 64, relayUrl: null, allowPrivateLan: false,
    localAllowlist: [], status: "active", members: [member], createdAtMs: NOW, updatedAtMs: NOW,
  };
  sharedZod.SharedSpaceSchema.parse(shSpace);
  const draftIn: CreateSharedSpaceModeBDraftInput = { title: "Excerpt", excerptText: "Minimal share" };
  sharedZod.CreateSharedSpaceModeBDraftInputSchema.parse(draftIn);
  const draft: SharedSpacePrivateDraft = {
    id: "dr_1", sharedSpaceId: "shspc_1", personalCompartmentId: "cmp_global", title: "Excerpt",
    excerptText: "Minimal share", sourceCompartments: ["cmp_global"], status: "private", effectId: null,
    createdAtMs: NOW, updatedAtMs: NOW,
  };
  sharedZod.SharedSpacePrivateDraftSchema.parse(draft);
  const pubIn: PublishSharedSpaceExcerptInput = { draftId: "dr_1", humanApproved: true };
  sharedZod.PublishSharedSpaceExcerptInputSchema.parse(pubIn);
  const syncRec: SharedSpaceSyncRecord = {
    recordId: "shrec_shspc_1_0001", spaceId: "shspc_1", compartmentId: "cmp_shared_shspc_1", spaceSeq: 1,
    authorPubId: "pub_host_0001", kind: "excerpt", title: "Excerpt", body: "Minimal share", sha256: SHA64,
    keyEpoch: 1, createdAtMs: NOW,
  };
  sharedZod.SharedSpaceSyncRecordSchema.parse(syncRec);
  const forgetRec: SharedSpaceForgetReceipt = {
    spaceId: "shspc_1", compartmentId: "cmp_shared_shspc_1", localPurgeStatus: "Shredded",
    acknowledgedPeerPurges: ["pub_peer_0001"], pendingOfflinePeers: [], evictedWithoutRemoteRecall: [],
    honestForgetDisclosure: "Local purged; online peer acked.", tombstonedAtMs: NOW,
  };
  sharedZod.SharedSpaceForgetReceiptSchema.parse(forgetRec);
  const noteEdit: SharedSpaceNoteEditInput = { baseRevision: 1, content: "Hello shared note" };
  sharedZod.SharedSpaceNoteEditInputSchema.parse(noteEdit);

  // 5. MCP Memory + PrivacyAuditResponse v0.5 fields
  const createMcp: CreateMcpMemoryClientInput = { name: "Cursor", allowedSpaceIds: ["sp_1"], allowPropose: false };
  const updateMcp: UpdateMcpMemoryClientInput = { allowPropose: true };
  mcpZod.CreateMcpMemoryClientInputSchema.parse(createMcp);
  mcpZod.UpdateMcpMemoryClientInputSchema.parse(updateMcp);
  const mcpClient: McpMemoryClient = {
    id: "mcpmem_1", name: "Cursor", allowedSpaceIds: ["sp_1"], scopes: ["memory:read", "notes:read"],
    allowPropose: false, redirectUris: ["http://127.0.0.1:9999/cb"], tokenPrefix: "slnmcp_abcdef",
    status: "active", createdAtMs: NOW, revokedAtMs: null, lastUsedAtMs: null,
  };
  mcpZod.McpMemoryClientSchema.parse(mcpClient);
  const extProp: MemoryExternalProposal = {
    id: "extprop_1", spaceId: "sp_1", compartmentId: "cmp_sp_1", clientId: "mcpmem_1",
    title: "Prefers dark mode", content: "User stated dark mode preference", evidenceQuote: "I prefer dark mode",
    sourceRef: null, tags: ["pref"], layer: "L2", status: "pending", linkedConflictIds: [],
    approvedMemoryId: null, createdAtMs: NOW, resolvedAtMs: null, resolvedBy: null,
  };
  mcpZod.MemoryExternalProposalSchema.parse(extProp);
  const resolveExt: ResolveExternalMemoryProposalInput = { decision: "approve" };
  mcpZod.ResolveExternalMemoryProposalInputSchema.parse(resolveExt);

  const auditFixture: PrivacyAuditResponse = {
    auditedAtMs: NOW, ring0ChainValid: true, authorityEpoch: 1, imeAuthorityEpoch: 1, imeDevices: [],
    mcpMemoryClients: [mcpClient],
    memoryAccessLog: [{
      id: 42, tsMs: NOW, actorId: "mcp:mcpmem_1", operation: "mcp_memory_read", layer: "L2",
      callerSpaceId: "sp_1", targetSpaceId: "sp_1", crossSpace: false, allowed: true, resultCount: 3,
      clientId: "mcpmem_1", toolName: "memory_search", queryDigestSha256: SHA64, returnedIds: ["m1"],
      responseBytes: 512, latencyMs: 7,
    }],
    spend: { dailySpentUsd: 0, totalSpentUsd: 0, budget: { dailyLimitUsd: 10, perTaskLimitUsd: 2 } },
    fileEffects: [
      { effectId: "eff_1", state: "Prepared", effectiveClass: "reversible", sinkId: "local_fs", targetPath: "/tmp/a.md", authorizeEpoch: null, outcomeDetail: null },
      { effectId: "eff_2", state: "Confirmed", effectiveClass: "irreversible", sinkId: "shared_space:sh_1", targetPath: null, authorizeEpoch: 4, outcomeDetail: "ok" },
    ],
    pendingShredCompartments: [], compartments: [], botCompartments: [],
  };
  assert.equal(auditFixture.memoryAccessLog[0].id, 42);
  assert.equal(auditFixture.memoryAccessLog[0].toolName, "memory_search");
  assert.equal(auditFixture.fileEffects?.[0].authorizeEpoch, null);
  assert.equal(auditFixture.fileEffects?.[1].authorizeEpoch, 4);

  const conflictFixture: SharedSpaceConflictDraftCard = {
    noteId: "note_1", spaceId: "sh_1", expectedRevision: 3, actualRevision: 4,
    localProposedMarkdown: "local edit", remoteCurrentMarkdown: "remote edit",
    conflicts: [{ reason: "RevisionMismatch" }], createdAtMs: NOW,
  };
  sharedZod.SharedSpaceConflictDraftCardSchema.parse(conflictFixture);
  botsZod.AttachSpaceBotInputSchema.parse({
    botId: "bot_1", roleLabel: "核对", harnessOverride: "s2",
    capCeiling: { allowedRights: ["ReadPlain"], allowFileWrite: false, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: 1, allowedFallbackProviders: ["anthropic"] },
  });
});

test("WaveE4-Lane2 Real-Fetch 409 Extractors & CLI Argv/Loopback Snippet Parity (NB-3 & NB-4)", async () => {
  const origFetch = globalThis.fetch;
  const mockResponses: Response[] = [
    new Response(JSON.stringify({ status: "wake_rejected", fiberId: "fib_real", wakeState: "StaleEpoch", reason: "epoch_bumped" }), { status: 409, headers: { "content-type": "application/json" } }),
    new Response(JSON.stringify({ error: "NoteRevisionConflict", conflictCard: { noteId: "n1", spaceId: "sh_1", expectedRevision: 2, actualRevision: 3, localProposedMarkdown: "a", remoteCurrentMarkdown: "b", conflicts: [], createdAtMs: NOW } }), { status: 409, headers: { "content-type": "application/json" } }),
    new Response(JSON.stringify({ error: "PlaybookVersionConflict: baseVersion 1 is stale (latest v2)" }), { status: 409, headers: { "content-type": "application/json" } }),
  ];
  let idx = 0;
  globalThis.fetch = (async () => mockResponses[idx++]!) as typeof fetch;
  try {
    const http = new SilanHttpBase({ baseUrl: "http://127.0.0.1:4731" }) as unknown as {
      request<T>(method: string, reqPath: string, body?: unknown): Promise<T>;
    };
    await assert.rejects(() => s2Api.resumeS2Fiber("sp_1", "fib_real", { approved: true }, http), (err: unknown) => {
      const w = s2Api.extractS2WakeRejected(err);
      assert.deepEqual(w, { status: "wake_rejected", fiberId: "fib_real", wakeState: "StaleEpoch", reason: "epoch_bumped" });
      return true;
    });
    await assert.rejects(() => sharedSpacesApi.editSharedSpaceNote("sh_1", "n1", { baseRevision: 2, content: "a" }, http), (err: unknown) => {
      const c = sharedSpacesApi.extractSharedConflictCard(err);
      assert.equal(c?.noteId, "n1");
      assert.equal(c?.actualRevision, 3);
      return true;
    });
    await assert.rejects(() => playbooksV2Api.approvePlaybookV2Proposal("sp_1", "pb_1", "prop_1", http), (err: unknown) => {
      assert.equal(playbooksV2Api.isPlaybookVersionConflictError(err), true);
      return true;
    });
  } finally {
    globalThis.fetch = origFetch;
  }

  // Validate generated CLI stdio args against real apps/cli/src/argv.ts & loopback normalization
  const loopSnip = mcpMemoryApi.buildMcpMemoryConnectionSnippets({ origin: "http://127.0.0.1:4731/extra/path/", token: "slnmcp_tok_abc", clientName: "Claude Desktop" });
  assert.equal(loopSnip.isLoopbackOrigin, true);
  assert.equal(loopSnip.streamableHttpUrl, "http://127.0.0.1:4731/mcp/memory");
  const parsedStdio = JSON.parse(loopSnip.stdioConfigJson) as { mcpServers: Record<string, { args: string[]; env: Record<string, string> }> };
  const entry = parsedStdio.mcpServers[loopSnip.serverKey]!;
  const parsedArgv = parseArgv(entry.args);
  const globalOpts = extractGlobalOptions(parsedArgv, entry.env);
  assert.deepEqual(parsedArgv.positionals, ["mcp-memory", "serve"]);
  assert.equal(globalOpts.url, "http://127.0.0.1:4731");
  assert.equal(entry.env.SILAN_MCP_MEMORY_TOKEN, "slnmcp_tok_abc");

  const lanSnip = mcpMemoryApi.buildMcpMemoryConnectionSnippets({ origin: "http://10.144.144.1:4731", token: "slnmcp_tok_abc" });
  assert.equal(lanSnip.isLoopbackOrigin, false);
  assert.equal(lanSnip.streamableHttpUrl, "http://127.0.0.1:4731/mcp/memory");
});

test("WaveE4-Lane2 WS: lockstep 20 v0.5 DAEMON_EVENT_TYPES + real QueryClient prefix/slug/shred/coedit invalidations (B-2 & B-3)", () => {
  const cases: {
    type: string;
    spaceId: string | null;
    entityId?: string;
    payload?: Record<string, unknown>;
    mustInclude: readonly (readonly unknown[])[];
  }[] = [
    // S2 (2)
    { type: "s2.fiber_suspended", spaceId: "sp-1", entityId: "fib-1", payload: { batchId: "b-1" }, mustInclude: [queryKeys.effects, queryKeys.workspaceBootstrap, queryKeys.spaceSnapshot("sp-1"), queryKeys.s2Batches("sp-1"), queryKeys.s2Batch("sp-1", "b-1")] },
    { type: "s2.fiber_resumed", spaceId: "sp-1", entityId: "fib-1", payload: { batchId: "b-1" }, mustInclude: [queryKeys.effects, queryKeys.s2Batches("sp-1"), queryKeys.s2Batch("sp-1", "b-1")] },
    // Batch Co-Edit (3)
    { type: "batch_coedit.committed", spaceId: "sp-1", entityId: "b-2", payload: { batchId: "b-2", trustCellId: "tc-1" }, mustInclude: [queryKeys.spaceSnapshot("sp-1"), queryKeys.s2Batches("sp-1"), queryKeys.s2Batch("sp-1", "b-2"), queryKeys.trustCells("sp-1"), queryKeys.trustCellEvents("tc-1")] },
    { type: "batch_coedit.rolled_back", spaceId: "sp-1", entityId: "b-3", payload: {}, mustInclude: [queryKeys.spaceSnapshot("sp-1"), queryKeys.s2Batches("sp-1"), queryKeys.s2Batch("sp-1", "b-3")] },
    { type: "batch_coedit.undone", spaceId: "sp-1", entityId: "b-4", payload: { batchId: "b-4" }, mustInclude: [queryKeys.spaceSnapshot("sp-1"), queryKeys.s2Batches("sp-1"), queryKeys.s2Batch("sp-1", "b-4"), queryKeys.trustCells("sp-1"), ["trustCellEvents"]] },
    // Executor Failover (1)
    { type: "executor.failover", spaceId: "sp-1", payload: {}, mustInclude: [queryKeys.spend, queryKeys.spaceSnapshot("sp-1")] },
    // MCP Memory (4)
    { type: "mcp_memory.client_created", spaceId: "sp-1", entityId: "cl-1", payload: {}, mustInclude: [queryKeys.privacyAudit, queryKeys.mcpMemoryClients] },
    { type: "mcp_memory.client_revoked", spaceId: "sp-1", entityId: "cl-1", payload: {}, mustInclude: [queryKeys.privacyAudit, queryKeys.mcpMemoryClients] },
    { type: "mcp_memory.proposal_created", spaceId: "sp-1", entityId: "pr-1", payload: {}, mustInclude: [queryKeys.privacyAudit, queryKeys.memories, queryKeys.mcpMemoryProposals(), queryKeys.mcpMemoryProposals("sp-1")] },
    { type: "mcp_memory.proposal_resolved", spaceId: "sp-1", entityId: "pr-1", payload: {}, mustInclude: [queryKeys.privacyAudit, queryKeys.memories, queryKeys.mcpMemoryProposals(), queryKeys.mcpMemoryProposals("sp-1")] },
    // Playbooks V2 (4)
    { type: "playbook.v2_created", spaceId: "sp-1", entityId: "pb-1", payload: { playbookId: "pb-1" }, mustInclude: [queryKeys.spaceSnapshot("sp-1"), queryKeys.playbooks, queryKeys.playbooksV2("sp-1"), ["playbookV2Detail", "sp-1"]] },
    { type: "playbook.v2_run_completed", spaceId: "sp-1", entityId: "run-1", payload: { playbookId: "pb-1" }, mustInclude: [queryKeys.workspaceBootstrap, queryKeys.spend, queryKeys.memories, queryKeys.spaceSnapshot("sp-1"), queryKeys.playbooks, queryKeys.playbooksV2("sp-1"), ["playbookV2Detail", "sp-1"], ["playbookV2Runs", "sp-1"]] },
    { type: "playbook.proposal_created", spaceId: "sp-1", entityId: "prop-1", payload: { playbookId: "pb-1" }, mustInclude: [queryKeys.spaceSnapshot("sp-1"), queryKeys.playbooks, queryKeys.playbooksV2("sp-1"), ["playbookV2Detail", "sp-1"]] },
    { type: "playbook.version_published", spaceId: "sp-1", entityId: "pb-2", payload: { playbookId: "pb-2" }, mustInclude: [queryKeys.spaceSnapshot("sp-1"), queryKeys.playbooks, queryKeys.playbooksV2("sp-1"), ["playbookV2Detail", "sp-1"], ["playbookV2Runs", "sp-1"]] },
    // Shared Spaces (6)
    { type: "shared_space.created", spaceId: "sh-1", entityId: "sh-1", payload: {}, mustInclude: [queryKeys.workspaceBootstrap, queryKeys.spaceSnapshot("sh-1"), queryKeys.sharedSpaces, queryKeys.sharedSpaceDetail("sh-1")] },
    { type: "shared_space.member_updated", spaceId: "sh-1", payload: {}, mustInclude: [queryKeys.workspaceBootstrap, queryKeys.spaceSnapshot("sh-1"), queryKeys.sharedSpaces, queryKeys.sharedSpaceDetail("sh-1")] },
    { type: "shared_space.key_rotated", spaceId: "sh-1", payload: {}, mustInclude: [queryKeys.workspaceBootstrap, queryKeys.spaceSnapshot("sh-1"), queryKeys.sharedSpaces, queryKeys.sharedSpaceDetail("sh-1")] },
    { type: "shared_space.excerpt_published", spaceId: "sh-1", payload: {}, mustInclude: [queryKeys.workspaceBootstrap, queryKeys.privacyAudit, queryKeys.spaceSnapshot("sh-1"), queryKeys.sharedSpaces, queryKeys.sharedSpaceDetail("sh-1")] },
    { type: "shared_space.tombstoned", spaceId: "sh-1", payload: {}, mustInclude: [queryKeys.workspaceBootstrap, queryKeys.privacyAudit, queryKeys.spaceSnapshot("sh-1"), queryKeys.sharedSpaces, queryKeys.sharedSpaceDetail("sh-1"), queryKeys.mcpMemoryClients, queryKeys.mcpMemoryProposals()] },
    { type: "shared_space.host_promoted", spaceId: "sh-1", payload: {}, mustInclude: [queryKeys.workspaceBootstrap, queryKeys.spaceSnapshot("sh-1"), queryKeys.sharedSpaces, queryKeys.sharedSpaceDetail("sh-1")] },
  ];

  // Lockstep assertion with real backend DAEMON_EVENT_TYPES tail (all 20 v0.5 events)
  assert.deepEqual(cases.map((c) => c.type), [...DAEMON_EVENT_TYPES.slice(-20)]);

  for (const tc of cases) {
    const ev = {
      cursor: 100, type: tc.type, spaceId: tc.spaceId, entityId: tc.entityId,
      authorityEpoch: 1, timestampMs: NOW, payload: tc.payload ?? {},
    };
    const invalidated: (readonly unknown[])[] = [];
    const fakeQc = { invalidateQueries: async (arg?: { queryKey?: readonly unknown[] }) => { if (arg?.queryKey) invalidated.push(arg.queryKey); } };
    const applied = applyDaemonEventToQueryClient(fakeQc, ev);
    const full = planFullDaemonEventInvalidation(ev);
    assert.deepEqual(applied, full);
    for (const expectedKey of tc.mustInclude) {
      assert.ok(
        invalidated.some((k) => JSON.stringify(k) === JSON.stringify(expectedKey)),
        `Event '${tc.type}' missing expected key ${JSON.stringify(expectedKey)}; got ${JSON.stringify(invalidated)}`,
      );
    }
    // Null spaceId safety check
    const nullPlan = planFullDaemonEventInvalidation({ ...ev, spaceId: null });
    assert.equal(nullPlan.fullReset, false);
  }

  // Real QueryClient verification for B-2 (slug & cross-version playbook invalidation) & B-3 (shred/delete/coedit side-effects)
  const qc = createSilanQueryClient();
  try {
    const slugDetailKey = queryKeys.playbookV2Detail("sp-1", "invoice-audit");
    const v2DetailKey = queryKeys.playbookV2Detail("sp-1", "pbv2_v2");
    const slugRunsKey = queryKeys.playbookV2Runs("sp-1", "invoice-audit", { limit: 30 });
    const v2RunsKey = queryKeys.playbookV2Runs("sp-1", "pbv2_v2", { limit: 30 });
    const tcKey = queryKeys.trustCells("sp-1");
    const tcEvKey = queryKeys.trustCellEvents("tc-1", { limit: 50 });
    const mcpClientsKey = queryKeys.mcpMemoryClients;
    const mcpPropKey = queryKeys.mcpMemoryProposals("sp-1", "pending", { limit: 20 });
    const s2Key = queryKeys.s2Batches("sp-1");

    for (const k of [slugDetailKey, v2DetailKey, slugRunsKey, v2RunsKey, tcKey, tcEvKey, mcpClientsKey, mcpPropKey, s2Key]) {
      qc.setQueryData(k, { ok: true });
    }
    applyDaemonEventToQueryClient(qc, { cursor: 201, type: "playbook.v2_run_completed", spaceId: "sp-1", authorityEpoch: 1, timestampMs: NOW, payload: { playbookId: "pbv2_v1" } });
    assert.equal(qc.getQueryState(slugDetailKey)?.isInvalidated, true);
    assert.equal(qc.getQueryState(v2DetailKey)?.isInvalidated, true);
    assert.equal(qc.getQueryState(slugRunsKey)?.isInvalidated, true);
    assert.equal(qc.getQueryState(v2RunsKey)?.isInvalidated, true);

    applyDaemonEventToQueryClient(qc, { cursor: 202, type: "batch_coedit.committed", spaceId: "sp-1", authorityEpoch: 1, timestampMs: NOW, payload: { batchId: "b1", trustCellId: "tc-1" } });
    assert.equal(qc.getQueryState(tcKey)?.isInvalidated, true);
    assert.equal(qc.getQueryState(tcEvKey)?.isInvalidated, true);

    applyDaemonEventToQueryClient(qc, { cursor: 203, type: "compartment.shredded", spaceId: "sp-1", authorityEpoch: 1, timestampMs: NOW, payload: {} });
    assert.equal(qc.getQueryState(mcpClientsKey)?.isInvalidated, true);
    assert.equal(qc.getQueryState(mcpPropKey)?.isInvalidated, true);
    assert.equal(qc.getQueryState(s2Key)?.isInvalidated, true);
  } finally {
    qc.clear();
  }

  // Verify legacy playbook.executed still maps cleanly without swallowing v2 events
  const v1Plan = planFullDaemonEventInvalidation({
    cursor: 101, type: "playbook.executed", spaceId: "sp-1", authorityEpoch: 1, timestampMs: NOW, payload: {},
  });
  assert.ok(v1Plan.keys.some((k) => JSON.stringify(k) === JSON.stringify(queryKeys.playbooks)));
  assert.equal(v1Plan.keys.some((k) => JSON.stringify(k) === JSON.stringify(queryKeys.playbooksV2("sp-1"))), false);
});

test("WaveE4-Lane2 LazyQueries: all 8 v0.5 domain hooks fire 0 requests when disabled/null and fetch via QueryObserver when enabled (NB-2 & NB-4)", async () => {
  const { calls, requester } = createSpyRequester((_m, reqPath) => {
    if (reqPath.includes("/s2/batches")) return { batches: [{ batchId: "b1" }] };
    if (reqPath.endsWith("/playbooks/v2")) return { playbooks: [{ id: "pb1" }] };
    if (reqPath.includes("/playbooks/v2/") && reqPath.endsWith("/runs")) return { playbookId: "pb1", slug: "s", runs: [{ id: "r1" }] };
    if (reqPath.includes("/playbooks/v2/")) return { playbook: { id: "pb1" }, runs: [], proposals: [] };
    if (reqPath === "/api/shared-spaces") return { sharedSpaces: [], selfIdentity: { pubId: "p", ed25519PubB64: "e", x25519PubB64: "x" } };
    if (reqPath.startsWith("/api/shared-spaces/")) return { sharedSpace: { spaceId: "sh1" }, records: [], drafts: [], selfIdentity: { pubId: "p", ed25519PubB64: "e", x25519PubB64: "x" } };
    if (reqPath === "/api/mcp-memory/clients") return { clients: [{ id: "cl1" }] };
    if (reqPath.startsWith("/api/mcp-memory/proposals")) return { proposals: [{ id: "pr1" }] };
    return {};
  });

  // Verify limit separation in mcpMemoryProposals queryKey (NB-2)
  assert.notDeepEqual(
    v05Queries.mcpMemoryProposalsQueryOptions({ enabled: true, spaceId: "sp-1", limit: 10 }).queryKey,
    v05Queries.mcpMemoryProposalsQueryOptions({ enabled: true, spaceId: "sp-1", limit: 50 }).queryKey,
  );

  const qc = createSilanQueryClient();
  const unsubs: (() => void)[] = [];
  try {
    const coldOptions = [
      v05Queries.s2BatchesQueryOptions("sp-1", { enabled: false, requester }),
      v05Queries.spacePlaybooksV2QueryOptions("sp-1", { enabled: false, requester }),
      v05Queries.playbookV2DetailQueryOptions("sp-1", "pb-1", { enabled: false, requester }),
      v05Queries.playbookV2RunsQueryOptions("sp-1", "pb-1", { enabled: false, requester }),
      v05Queries.sharedSpacesQueryOptions({ enabled: false, requester }),
      v05Queries.sharedSpaceDetailQueryOptions("sh-1", { enabled: false, requester }),
      v05Queries.mcpMemoryClientsQueryOptions({ enabled: false, requester }),
      v05Queries.mcpMemoryProposalsQueryOptions({ enabled: false, spaceId: "sp-1", requester }),
      // Scoped queries with null IDs even when enabled: true -> strictly 0 requests!
      v05Queries.s2BatchesQueryOptions(null, { enabled: true, requester }),
      v05Queries.spacePlaybooksV2QueryOptions(null, { enabled: true, requester }),
      v05Queries.playbookV2DetailQueryOptions("sp-1", null, { enabled: true, requester }),
      v05Queries.playbookV2DetailQueryOptions(null, "pb-1", { enabled: true, requester }),
      v05Queries.playbookV2RunsQueryOptions("sp-1", null, { enabled: true, requester }),
      v05Queries.playbookV2RunsQueryOptions(null, "pb-1", { enabled: true, requester }),
      v05Queries.sharedSpaceDetailQueryOptions(null, { enabled: true, requester }),
    ];

    for (const opt of coldOptions) {
      const obs = new QueryObserver(qc, opt as never);
      unsubs.push(obs.subscribe(() => {}));
    }
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(calls.length, 0, `cold boot disabled/null v0.5 observers must fire 0 requests, got ${calls.length}`);

    const activeOptions = [
      v05Queries.s2BatchesQueryOptions("sp-1", { enabled: true, requester }),
      v05Queries.spacePlaybooksV2QueryOptions("sp-1", { enabled: true, requester }),
      v05Queries.playbookV2DetailQueryOptions("sp-1", "pb-1", { enabled: true, requester }),
      v05Queries.playbookV2RunsQueryOptions("sp-1", "pb-1", { enabled: true, requester }),
      v05Queries.sharedSpacesQueryOptions({ enabled: true, requester }),
      v05Queries.sharedSpaceDetailQueryOptions("sh-1", { enabled: true, requester }),
      v05Queries.mcpMemoryClientsQueryOptions({ enabled: true, requester }),
      v05Queries.mcpMemoryProposalsQueryOptions({ enabled: true, spaceId: "sp-1", limit: 25, requester }),
    ];

    for (const opt of activeOptions) {
      const obs = new QueryObserver(qc, opt as never);
      unsubs.push(obs.subscribe(() => {}));
    }
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(calls.length, 8, "each of the 8 v0.5 lazy QueryObservers must execute exactly 1 request when enabled");
  } finally {
    for (const u of unsubs) u();
    qc.clear();
  }
});

test("WaveE4-Lane2 LOC Ratchets: enforces exact split('\\n').length caps on all new and edited Lane 2 files", () => {
  const caps: Record<string, number> = {
    "lib/v05Contracts.ts": 340,
    "api/s2Api.ts": 130,
    "api/playbooksV2Api.ts": 180,
    "api/sharedSpacesApi.ts": 240,
    "api/mcpMemoryApi.ts": 130,
    "lib/v05WsInvalidationMap.ts": 75,
    "hooks/useV05DomainQueries.ts": 240,
    "api/governanceApi.ts": 320,
    "lib/v04Contracts.ts": 340,
    "api/silanTypes.ts": 600,
    "api/silanClientCore.ts": 600,
    "types/domain.ts": 600,
    "hooks/daemonMappers.ts": 600,
    "lib/queryKeys.ts": 600,
    "lib/wsInvalidationMap.ts": 90,
    "lib/wsQueryPatcher.ts": 100,
  };
  for (const [rel, maxLoc] of Object.entries(caps)) {
    const loc = fs.readFileSync(path.join(srcRoot, rel), "utf8").split("\n").length;
    assert.ok(loc <= maxLoc, `${rel} exceeds LOC cap: ${loc} > ${maxLoc}`);
  }
  assert.equal(fs.readFileSync(path.join(srcRoot, "lib/wsInvalidationMap.ts"), "utf8").split("\n").length, 81);
  assert.equal(fs.readFileSync(path.join(srcRoot, "lib/v04Contracts.ts"), "utf8").split("\n").length, 329);
});
