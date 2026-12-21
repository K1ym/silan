import crypto from "node:crypto";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { buildSituationFrame } from "../../../../packages/cognition/src/index.ts";
import {
  CreateExternalMemoryProposalInputSchema,
  DEFAULT_MCP_MEMORY_READ_SCOPES,
  IdSchema,
  type McpMemoryClient,
  type McpMemoryScope,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import { scrubSecretPatterns } from "../../../../packages/secrets/src/index.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { listSharedSpaceCompartmentIds } from "../security/shared-space-policy.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import type { VerifiedMcpMemoryToken } from "../stores/mcp-memory.ts";
import {
  isIsolatedCompartmentId,
  type AuthSecurityDeps,
  type RouteMemoryWikiDeps,
  type RouteNotesDeps,
  type RouteStorageCoreDeps,
} from "../types.ts";

type McpMemoryToolsDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Pick<AuthSecurityDeps, "getRedactorForSpace" | "getLeakFirewallForSpace"> &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "cognitionQueries" | "commitmentStore" | "synthesisStore"> &
  Pick<RouteNotesDeps, "noteStore">;

const sha256Hex = (s: string): string => crypto.createHash("sha256").update(s, "utf8").digest("hex");

function redactForSpace(deps: McpMemoryToolsDeps, spaceId: string, raw: string): string {
  const redactor = deps.getRedactorForSpace(spaceId);
  const afterVault = redactor.size() > 0 ? redactor.redactText(raw) : raw;
  return scrubSecretPatterns(afterVault);
}

type RequiredMcpScope = McpMemoryScope | "any_read";

function resolveLiveClientAuth(
  deps: McpMemoryToolsDeps,
  auth: VerifiedMcpMemoryToken,
): { ok: true; client: McpMemoryClient; effectiveScopes: McpMemoryScope[] } | { ok: false; code: string; message: string } {
  const liveClient = deps.store.mcpMemory.getClient(auth.client.id);
  if (!liveClient || liveClient.status !== "active") {
    return { ok: false, code: "ClientRevoked", message: `Client '${auth.client.id}' is revoked or no longer active` };
  }
  const effectiveScopes = auth.scopes.filter((s) => liveClient.scopes.includes(s));
  return { ok: true, client: liveClient, effectiveScopes };
}

function hasRequiredScope(effectiveScopes: readonly McpMemoryScope[], requiredScope: RequiredMcpScope): boolean {
  if (requiredScope === "any_read") {
    return DEFAULT_MCP_MEMORY_READ_SCOPES.some((s) => effectiveScopes.includes(s));
  }
  return effectiveScopes.includes(requiredScope);
}

function getActiveAuthorizedSpace(
  deps: McpMemoryToolsDeps,
  auth: VerifiedMcpMemoryToken,
  spaceId: string,
  requiredScope: RequiredMcpScope,
): { ok: true; space: Space; client: McpMemoryClient; effectiveScopes: McpMemoryScope[] } | { ok: false; code: string; message: string } {
  const live = resolveLiveClientAuth(deps, auth);
  if (!live.ok) return live;
  if (!hasRequiredScope(live.effectiveScopes, requiredScope)) {
    return {
      ok: false,
      code: requiredScope === "memory:propose" ? "ProposalPermissionDisabled" : "InsufficientScope",
      message: `Client '${auth.client.id}' lacks required scope '${requiredScope}'`,
    };
  }
  if (requiredScope === "memory:propose" && !live.client.allowPropose) {
    return {
      ok: false,
      code: "ProposalPermissionDisabled",
      message: `Client '${auth.client.id}' has memory_propose disabled by default`,
    };
  }
  if (!live.client.allowedSpaceIds.includes(spaceId)) {
    return { ok: false, code: "SpaceAccessDenied", message: `Client '${auth.client.id}' is not authorized for space '${spaceId}'` };
  }
  const space = deps.store.getSpace(spaceId);
  if (!space || space.status !== "active" || space.lifecycleState !== "active" || isIsolatedCompartmentId(space.compartmentId)) {
    return { ok: false, code: "SpaceUnavailable", message: `Space '${spaceId}' is unavailable or restricted` };
  }
  if (isSpaceCompartmentShredded(deps, space)) {
    return { ok: false, code: "CompartmentShredded", message: `Space '${spaceId}' compartment has been forgotten` };
  }
  return { ok: true, space, client: live.client, effectiveScopes: live.effectiveScopes };
}

function listAuthorizedSpaces(
  deps: McpMemoryToolsDeps,
  auth: VerifiedMcpMemoryToken,
  requiredScope: RequiredMcpScope,
): { ok: true; spaces: Space[] } | { ok: false; code: string; message: string } {
  const live = resolveLiveClientAuth(deps, auth);
  if (!live.ok) return live;
  if (!hasRequiredScope(live.effectiveScopes, requiredScope)) {
    return {
      ok: false,
      code: requiredScope === "memory:propose" ? "ProposalPermissionDisabled" : "InsufficientScope",
      message: `Client '${auth.client.id}' lacks required scope '${requiredScope}'`,
    };
  }
  const out: Space[] = [];
  for (const sid of live.client.allowedSpaceIds) {
    const check = getActiveAuthorizedSpace(deps, auth, sid, requiredScope);
    if (check.ok) out.push(check.space);
  }
  return { ok: true, spaces: out };
}

function finalizeSpaceDisclosure(
  deps: McpMemoryToolsDeps,
  auth: VerifiedMcpMemoryToken,
  space: Space,
  toolName: string,
  queryRaw: string,
  payload: unknown,
  returnedIds: string[],
  startMs: number,
  requiredScope: McpMemoryScope,
  operation: "mcp_memory_read" | "mcp_memory_propose" = "mcp_memory_read",
): { content: Array<{ type: "text"; text: string }>; isError?: boolean } {
  // Mid-request stale-client, live-PATCH scope/propose, & compartment-shred guard BEFORE emitting any response
  const recheck = getActiveAuthorizedSpace(deps, auth, space.id, requiredScope);
  if (!recheck.ok) {
    return { content: [{ type: "text", text: `${recheck.code}: ${recheck.message}` }], isError: true };
  }
  const safeText = redactForSpace(deps, space.id, JSON.stringify(payload));
  const fw = deps.getLeakFirewallForSpace(space.id);
  const fwCheck = fw.inspect(safeText);
  if (fwCheck.action === "block") {
    return { content: [{ type: "text", text: "SecretLeakBlocked: disclosure blocked by OutboundLeakFirewall" }], isError: true };
  }
  const latencyMs = Math.max(0, deps.nowMs() - startMs);
  const responseBytes = Buffer.byteLength(safeText, "utf8");
  resolveCognitionQueries(deps).recordAccessLog(deps.nowMs(), {
    actorId: `mcp_client:${auth.client.id}`,
    operation,
    layer: "L1",
    callerSpaceId: space.id,
    callerConversationId: null,
    targetMemoryId: returnedIds[0] ?? null,
    targetSpaceId: space.id,
    targetCompartmentId: space.compartmentId,
    crossSpace: false,
    allowed: true,
    resultCount: returnedIds.length,
    clientId: auth.client.id,
    toolName,
    queryDigestSha256: sha256Hex(queryRaw),
    returnedIds: returnedIds.slice(0, 64),
    responseBytes,
    latencyMs,
  });
  return { content: [{ type: "text", text: safeText }] };
}

function buildBriefPayload(
  deps: McpMemoryToolsDeps,
  space: Space,
  effectiveScopes: readonly McpMemoryScope[],
): Record<string, unknown> {
  const canReadCommitments = effectiveScopes.includes("commitments:read");
  const canReadSynthesis = effectiveScopes.includes("synthesis:read");
  const mandates = deps.store.listMandates(space.id).filter((m) => m.status === "active");
  const deliberations = deps.store.listDeliberations(space.id).filter((d) => d.status === "active");
  const commitments = canReadCommitments ? deps.commitmentStore.listCommitments({ spaceId: space.id }) : [];
  const synthesis = canReadSynthesis ? deps.synthesisStore.getLatest(space.id) : null;
  const situationFrame = buildSituationFrame({
    spaceId: space.id,
    mandates,
    deliberations,
    commitments,
    nowMs: deps.nowMs(),
  });
  return {
    space: { id: space.id, name: space.name, description: space.description, updatedAtMs: space.updatedAtMs },
    authorityEpoch: deps.kernel.getAuthorityEpoch(),
    situationFrame,
    activeMandates: mandates.map((m) => ({ id: m.id, title: m.title, statement: m.statement, constraints: m.constraints })),
    ...(canReadCommitments
      ? {
          openCommitments: commitments
            .filter((c) => c.status !== "fulfilled" && c.status !== "cancelled" && c.status !== "released")
            .slice(0, 20),
        }
      : {}),
    ...(canReadSynthesis ? { latestSynthesisRevision: synthesis?.revision ?? null } : {}),
  };
}

/** Registers all 9 audited Memory MCP tools + 3 resources for a verified external client (`<= 310 LOC`). */
export function registerExternalMcpMemoryTools(
  mcp: McpServer,
  deps: McpMemoryToolsDeps,
  auth: VerifiedMcpMemoryToken,
): void {
  const errRes = (code: string, msg: string) => ({ content: [{ type: "text" as const, text: `${code}: ${msg}` }], isError: true });

  mcp.registerTool("spaces_list", { description: "List Spaces explicitly authorized for this external MCP client", inputSchema: z.object({}) }, async () => {
    const startMs = deps.nowMs();
    const listed = listAuthorizedSpaces(deps, auth, "any_read");
    if (!listed.ok) return errRes(listed.code, listed.message);
    const items: Array<{ id: string; name: string; description?: string; updatedAtMs: number }> = [];
    for (const sp of listed.spaces) {
      const safeName = redactForSpace(deps, sp.id, sp.name);
      const safeDesc = sp.description ? redactForSpace(deps, sp.id, sp.description) : undefined;
      const item = { id: sp.id, name: safeName, ...(safeDesc ? { description: safeDesc } : {}), updatedAtMs: sp.updatedAtMs };
      const encoded = JSON.stringify(item);
      if (deps.getLeakFirewallForSpace(sp.id).inspect(encoded).action === "block") continue;
      if (!getActiveAuthorizedSpace(deps, auth, sp.id, "any_read").ok) continue;
      resolveCognitionQueries(deps).recordAccessLog(deps.nowMs(), {
        actorId: `mcp_client:${auth.client.id}`, operation: "mcp_memory_read", layer: "L0",
        callerSpaceId: sp.id, callerConversationId: null, targetSpaceId: sp.id, targetCompartmentId: sp.compartmentId,
        crossSpace: false, allowed: true, resultCount: 1, clientId: auth.client.id, toolName: "spaces_list",
        queryDigestSha256: sha256Hex("spaces_list"), returnedIds: [sp.id], responseBytes: Buffer.byteLength(encoded, "utf8"),
        latencyMs: Math.max(0, deps.nowMs() - startMs),
      });
      items.push(item);
    }
    return { content: [{ type: "text", text: JSON.stringify({ spaces: items }) }] };
  });

  mcp.registerTool(
    "memory_search",
    {
      description: "Search authorized Space memories with optional bitemporal validAtMs filter",
      inputSchema: z.object({
        query: z.string().trim().min(1).max(500),
        spaceId: IdSchema.optional(),
        validAtMs: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(30).default(10),
      }),
    },
    async (rawArgs) => {
      const startMs = deps.nowMs();
      const args = rawArgs as { query: string; spaceId?: string; validAtMs?: number; limit?: number };
      const targetSpaces = args.spaceId
        ? (() => {
            const c = getActiveAuthorizedSpace(deps, auth, args.spaceId!, "memory:read");
            return c.ok ? [c.space] : c;
          })()
        : (() => {
            const listed = listAuthorizedSpaces(deps, auth, "memory:read");
            return listed.ok ? listed.spaces : listed;
          })();
      if (!Array.isArray(targetSpaces)) return errRes(targetSpaces.code, targetSpaces.message);
      const limit = Math.min(30, Math.max(1, args.limit ?? 10));
      const allHits: Array<Record<string, unknown>> = [];
      const pendingShreds = deps.store.listPendingShredCompartments().map((p) => p.compartmentId);
      for (const sp of targetSpaces) {
        const hits = deps.memoryStore.searchMemory(
          {
            query: args.query,
            scopes: ["space"],
            validAtMs: args.validAtMs,
            includeArchived: false,
            limit,
          },
          {
            actorId: `mcp_client:${auth.client.id}`,
            spaceId: sp.id,
            allowCrossSpace: false,
            includeArchived: false,
            includeAllBots: false,
            excludedCompartmentIds: pendingShreds,
            ...(sp.spaceKind === "shared" ? { strictCompartmentId: sp.compartmentId } : {}),
          },
        );
        const spaceHits = hits
          .filter((h) => h.entry.scope === "space" && h.entry.spaceId === sp.id && h.entry.compartmentId === sp.compartmentId)
          .map((h) => ({
            id: h.entry.id, spaceId: sp.id, layer: h.entry.layer, title: h.entry.title,
            content: h.entry.content, evidenceQuote: h.entry.evidenceQuote, provenance: h.entry.provenance,
            validFromMs: h.entry.validFromMs, validToMs: h.entry.validToMs, tags: h.entry.tags, score: h.score,
          }));
        const checked = finalizeSpaceDisclosure(
          deps, auth, sp, "memory_search", `${args.query}|${args.validAtMs ?? ""}`,
          { hits: spaceHits }, spaceHits.map((h) => h.id), startMs, "memory:read",
        );
        if (checked.isError) return checked;
        allHits.push(...((JSON.parse(checked.content[0].text) as { hits: Array<Record<string, unknown>> }).hits));
      }
      return { content: [{ type: "text", text: JSON.stringify({ hits: allHits.slice(0, limit) }) }] };
    },
  );

  mcp.registerTool(
    "memory_get",
    { description: "Get one authorized Space memory by ID", inputSchema: z.object({ spaceId: IdSchema, memoryId: IdSchema }) },
    async (rawArgs) => {
      const startMs = deps.nowMs();
      const args = rawArgs as { spaceId: string; memoryId: string };
      const check = getActiveAuthorizedSpace(deps, auth, args.spaceId, "memory:read");
      if (!check.ok) return errRes(check.code, check.message);
      const pendingShreds = deps.store.listPendingShredCompartments().map((p) => p.compartmentId);
      const entry = deps.memoryStore.openMemory(args.memoryId, {
        actorId: `mcp_client:${auth.client.id}`,
        spaceId: check.space.id,
        allowCrossSpace: false,
        includeArchived: false,
        includeAllBots: false,
        excludedCompartmentIds: pendingShreds,
        ...(check.space.spaceKind === "shared" ? { strictCompartmentId: check.space.compartmentId } : {}),
      });
      if (!entry || entry.scope !== "space" || entry.spaceId !== check.space.id || entry.compartmentId !== check.space.compartmentId) {
        return errRes("MemoryNotFound", `Memory '${args.memoryId}' not found in space '${check.space.id}'`);
      }
      return finalizeSpaceDisclosure(deps, auth, check.space, "memory_get", args.memoryId, { entry }, [entry.id], startMs, "memory:read");
    },
  );

  mcp.registerTool(
    "note_list",
    { description: "List active Living Notes in an authorized Space", inputSchema: z.object({ spaceId: IdSchema }) },
    async (rawArgs) => {
      const startMs = deps.nowMs();
      const args = rawArgs as { spaceId: string };
      const check = getActiveAuthorizedSpace(deps, auth, args.spaceId, "notes:read");
      if (!check.ok) return errRes(check.code, check.message);
      const notes = deps.noteStore.listNotes({ spaceId: check.space.id })
        .filter((n) => n.compartmentId === check.space.compartmentId)
        .map((n) => ({ id: n.id, title: n.title, revision: n.revision, updatedAtMs: n.updatedAtMs, tags: n.tags }));
      return finalizeSpaceDisclosure(deps, auth, check.space, "note_list", args.spaceId, { notes }, notes.map((n) => n.id), startMs, "notes:read");
    },
  );

  mcp.registerTool(
    "note_read_section",
    { description: "Read a Living Note or specific section in an authorized Space", inputSchema: z.object({ spaceId: IdSchema, noteId: IdSchema, sectionId: z.string().trim().min(1).max(256).optional() }) },
    async (rawArgs) => {
      const startMs = deps.nowMs();
      const args = rawArgs as { spaceId: string; noteId: string; sectionId?: string };
      const check = getActiveAuthorizedSpace(deps, auth, args.spaceId, "notes:read");
      if (!check.ok) return errRes(check.code, check.message);
      const note = deps.noteStore.getNote(args.noteId, { spaceId: check.space.id });
      if (!note || note.compartmentId !== check.space.compartmentId) {
        return errRes("NoteNotFound", `Note '${args.noteId}' not found in space '${check.space.id}'`);
      }
      const blocks = args.sectionId
        ? note.blocks.filter(
            (b) =>
              b.id === args.sectionId ||
              b.sectionId === args.sectionId ||
              (b.kind === "heading" && b.content.toLowerCase().includes(args.sectionId!.toLowerCase())),
          )
        : note.blocks;
      return finalizeSpaceDisclosure(
        deps, auth, check.space, "note_read_section", `${args.noteId}:${args.sectionId ?? "*"}`,
        { note: { id: note.id, title: note.title, revision: note.revision, blocks } }, [note.id], startMs, "notes:read",
      );
    },
  );

  mcp.registerTool(
    "synthesis_get",
    { description: "Read latest Living Synthesis for an authorized Space", inputSchema: z.object({ spaceId: IdSchema }) },
    async (rawArgs) => {
      const startMs = deps.nowMs();
      const args = rawArgs as { spaceId: string };
      const check = getActiveAuthorizedSpace(deps, auth, args.spaceId, "synthesis:read");
      if (!check.ok) return errRes(check.code, check.message);
      const synthesis = deps.synthesisStore.getLatest(check.space.id);
      return finalizeSpaceDisclosure(deps, auth, check.space, "synthesis_get", args.spaceId, { synthesis }, synthesis ? [synthesis.id] : [], startMs, "synthesis:read");
    },
  );

  mcp.registerTool(
    "commitments_list",
    { description: "List commitments in an authorized Space", inputSchema: z.object({ spaceId: IdSchema }) },
    async (rawArgs) => {
      const startMs = deps.nowMs();
      const args = rawArgs as { spaceId: string };
      const check = getActiveAuthorizedSpace(deps, auth, args.spaceId, "commitments:read");
      if (!check.ok) return errRes(check.code, check.message);
      const commitments = deps.commitmentStore.listCommitments({ spaceId: check.space.id });
      return finalizeSpaceDisclosure(deps, auth, check.space, "commitments_list", args.spaceId, { commitments }, commitments.map((c) => c.id), startMs, "commitments:read");
    },
  );

  mcp.registerTool(
    "brief_get",
    { description: "Get deterministic SituationFrame and Space brief", inputSchema: z.object({ spaceId: IdSchema }) },
    async (rawArgs) => {
      const startMs = deps.nowMs();
      const args = rawArgs as { spaceId: string };
      const check = getActiveAuthorizedSpace(deps, auth, args.spaceId, "memory:read");
      if (!check.ok) return errRes(check.code, check.message);
      return finalizeSpaceDisclosure(deps, auth, check.space, "brief_get", args.spaceId, buildBriefPayload(deps, check.space, check.effectiveScopes), [check.space.id], startMs, "memory:read");
    },
  );

  mcp.registerTool(
    "memory_propose",
    {
      description: "Stage an external memory proposal into Silan human confirmation queue (default-OFF)",
      inputSchema: CreateExternalMemoryProposalInputSchema,
    },
    async (rawArgs) => {
      const startMs = deps.nowMs();
      const parsed = CreateExternalMemoryProposalInputSchema.parse(rawArgs);
      const check = getActiveAuthorizedSpace(deps, auth, parsed.spaceId, "memory:propose");
      if (!check.ok) return errRes(check.code, check.message);
      const fw = deps.getLeakFirewallForSpace(check.space.id);
      const leakCheck = fw.inspect(`${parsed.title}\n${parsed.content}\n${parsed.evidenceQuote}`);
      if (leakCheck.action === "block") return errRes("SecretLeakBlocked", "Proposal rejected by OutboundLeakFirewall");

      try {
        const proposal = resolveCognitionQueries(deps).createExternalMemoryProposal({
          input: parsed,
          compartmentId: check.space.compartmentId,
          clientId: auth.client.id,
          nowMs: deps.nowMs(),
          strictCompartmentIds: new Set(listSharedSpaceCompartmentIds(deps)),
          assertClientStillAuthorized: () => {
            const live = getActiveAuthorizedSpace(deps, auth, check.space.id, "memory:propose");
            if (!live.ok) throw new Error(`${live.code}: ${live.message}`);
          },
        });
        deps.store.emitEvent({
          type: "mcp_memory.proposal_created",
          spaceId: check.space.id,
          entityId: proposal.id,
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          payload: { proposalId: proposal.id, clientId: auth.client.id, linkedConflictCount: proposal.linkedConflictIds.length },
        });
        return finalizeSpaceDisclosure(
          deps, auth, check.space, "memory_propose", `${parsed.spaceId}:${parsed.title}`,
          { proposal }, [proposal.id], startMs, "memory:propose", "mcp_memory_propose",
        );
      } catch (err) {
        return errRes("ProposalRejected", err instanceof Error ? err.message : String(err));
      }
    },
  );

  const registerSpaceResource = (
    name: string,
    uriPattern: string,
    requiredScope: McpMemoryScope,
    loader: (space: Space, vars: Record<string, string>, effectiveScopes: readonly McpMemoryScope[]) => { payload: unknown; ids: string[] },
  ) => {
    mcp.registerResource(name, new ResourceTemplate(uriPattern, { list: undefined }), { mimeType: "application/json" }, async (uri, variables) => {
      const startMs = deps.nowMs();
      const spaceId = String(variables.spaceId ?? "");
      const check = getActiveAuthorizedSpace(deps, auth, spaceId, requiredScope);
      if (!check.ok) throw new Error(`${check.code}: ${check.message}`);
      const vars: Record<string, string> = {};
      for (const [k, v] of Object.entries(variables)) vars[k] = Array.isArray(v) ? String(v[0] ?? "") : String(v ?? "");
      const { payload, ids } = loader(check.space, vars, check.effectiveScopes);
      const out = finalizeSpaceDisclosure(deps, auth, check.space, `resource:${name}`, uri.href, payload, ids, startMs, requiredScope);
      if (out.isError) throw new Error(out.content[0].text);
      return { contents: [{ uri: uri.href, mimeType: "application/json", text: out.content[0].text }] };
    });
  };

  registerSpaceResource("space_brief", "silan://spaces/{spaceId}/brief", "memory:read", (sp, _vars, effectiveScopes) => ({
    payload: buildBriefPayload(deps, sp, effectiveScopes),
    ids: [sp.id],
  }));
  registerSpaceResource("space_synthesis", "silan://spaces/{spaceId}/synthesis", "synthesis:read", (sp) => {
    const synthesis = deps.synthesisStore.getLatest(sp.id);
    return { payload: { synthesis }, ids: synthesis ? [synthesis.id] : [] };
  });
  registerSpaceResource("space_note", "silan://spaces/{spaceId}/notes/{noteId}", "notes:read", (sp, vars) => {
    const note = deps.noteStore.getNote(vars.noteId ?? "", { spaceId: sp.id });
    if (!note || note.compartmentId !== sp.compartmentId) throw new Error("NoteNotFound");
    return { payload: { note }, ids: [note.id] };
  });
}
