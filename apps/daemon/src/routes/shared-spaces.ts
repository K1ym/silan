import crypto from "node:crypto";
import type { Hono } from "hono";
import {
  CreateSharedSpaceInputSchema,
  CreateSharedSpaceInviteInputSchema,
  EvictSharedSpaceMemberInputSchema,
  isSystemPersonalInboxSpace,
  JoinSharedSpaceAsPeerInputSchema,
  JoinSharedSpaceInputSchema,
  PERSONAL_CHAT_SPACE_ALIAS,
  PromoteSharedSpaceHostInputSchema,
  SharedSpaceForgetReceiptSchema,
  SharedSpaceWithdrawalReceiptSchema,
  UpgradePersonalSpaceToSharedInputSchema,
  UpgradePersonalSpaceToSharedResponseSchema,
  WithdrawSharedSpaceBodySchema,
  type SharedSpaceMember,
} from "../../../../packages/contracts/src/index.ts";
import {
  deriveSharedSpaceCompartmentId,
  E2eeEnvelopeError,
  generateSharedSpaceKey,
  makeSharedSpaceRecordId,
  openE2eeEnvelope,
} from "../../../../packages/ports/src/index.ts";

function isValidSharedEndpointUrl(raw: string | null | undefined): boolean {
  if (raw === undefined || raw === null) return true;
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:" || u.protocol === "ws:" || u.protocol === "wss:";
  } catch {
    return false;
  }
}
import { zeroBuffer } from "../../../../packages/secrets/src/index.ts";
import { deriveActorId, isUnrestrictedHuman, parseJsonBody } from "./helpers.ts";
import { copyPersonalNotesAndCanvasesToSharedSpace } from "./workspace-bootstrap.ts";
import { isCompartmentShreddedAnywhere, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { markSharedSpaceResponse, PRE_REDACTED_SENTINEL_SPACE_ID, redactBySpaceScope } from "../security/shared-space-policy.ts";
import { buildCompartmentShredded410Body, buildCompartmentShreddedEventDraft } from "../stores/cursor-monotonic.ts";
import type {
  AuthSecurityDeps,
  DaemonVariables,
  RouteMemoryWikiDeps,
  RouteNotesDeps,
  RouteStorageCoreDeps,
  SpaceConversationDeps,
} from "../types.ts";

type SharedSpaceRouteDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "envelopeStore" | "nowMs"> &
  Pick<AuthSecurityDeps, "kekManager" | "getRedactorForAuth" | "getRedactorForSpace"> &
  Pick<SpaceConversationDeps, "sharedSpaces" | "sharedSpaceHub" | "shredCompartment"> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Partial<Pick<RouteNotesDeps, "noteStore">>;

function shareWithdrawnBody(spaceId: string, code: "share_withdrawn" | "share_already_withdrawn" = "share_withdrawn") {
  return {
    error: `ShareWithdrawn: incremental sync and shared access are blocked for '${spaceId}' after share withdrawal`,
    code,
    shareWithdrawn: true,
    incrementalSyncBlocked: true,
    previouslyDisclosedCannotBeRecalled: true,
  };
}

/** Registers 3–5 person Shared Space lifecycle, sync, host promotion, share withdrawal, and honest Forget routes (`F-07.03`). */
export function registerSharedSpaceRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: SharedSpaceRouteDeps,
): void {
  app.get("/api/shared-spaces", (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) return c.json({ error: "SovereignGateDenied" }, 403);
    c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
    return c.json({
      sharedSpaces: deps.sharedSpaces.listSharedSpaces().map((sp) => redactBySpaceScope(deps, auth, sp, sp.spaceId)),
      selfIdentity: deps.sharedSpaceHub.getPublicIdentity(),
    });
  });

  app.post("/api/shared-spaces", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) return c.json({ error: "SovereignGateDenied: creating shared spaces requires human authority" }, 403);
    const parsed = await parseJsonBody(c.req.raw, CreateSharedSpaceInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;
    if (!isValidSharedEndpointUrl(body.relayUrl) || !isValidSharedEndpointUrl(body.hostEndpointUrl)) {
      return c.json({ error: "InvalidEndpointUrl: relayUrl and hostEndpointUrl must use http(s) or ws(s)" }, 400);
    }
    const spaceId = body.spaceId ?? `shspc_${crypto.randomBytes(6).toString("hex")}`;
    const compartmentId = deriveSharedSpaceCompartmentId(spaceId);
    if (isCompartmentShreddedAnywhere(deps, compartmentId)) {
      return c.json(
        buildCompartmentShredded410Body({
          compartmentId,
          shreddedSpaceId: spaceId,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      );
    }
    if (deps.store.getSpace(spaceId)) return c.json({ error: "SpaceAlreadyExists" }, 409);

    const self = deps.sharedSpaceHub.getPublicIdentity();
    const now = deps.nowMs();
    const space = deps.store.createSpace(
      { id: spaceId, name: body.name, description: body.description, status: "active", mountedFolders: [], compartmentId, tags: ["shared-space"] },
      deps.kernel.getAuthorityEpoch(),
      { spaceKind: "shared" },
    );
    deps.kekManager.ensureCompartmentKek(deps.kernel, space.compartmentId);
    markSharedSpaceResponse(c, deps, space.id);

    const spaceKey = generateSharedSpaceKey();
    try {
      deps.sharedSpaces.saveSpaceKey(space.compartmentId, 1, spaceKey);
    } finally {
      zeroBuffer(spaceKey);
    }

    const hostMember: SharedSpaceMember = {
      pubId: self.pubId, displayName: body.displayName, ed25519PubB64: self.ed25519PubB64, x25519PubB64: self.x25519PubB64,
      role: "host", status: "active", keyEpochAck: 1, lastAckedSeq: 0,
      ...(body.hostEndpointUrl ? { endpointUrl: body.hostEndpointUrl } : {}),
      joinedAtMs: now, evictedAtMs: null,
    };
    const sharedSpace = deps.sharedSpaces.createSharedSpaceMeta({
      spaceId: space.id, compartmentId: space.compartmentId, name: body.name, description: body.description,
      hostPubId: self.pubId, keyEpoch: 1, maxMembers: body.maxMembers, maxSourceDisclosureUnits: body.maxSourceDisclosureUnits,
      relayUrl: body.relayUrl ?? null, allowPrivateLan: body.allowPrivateLan, localAllowlist: body.localAllowlist,
      members: [hostMember],
    });
    await deps.sharedSpaceHub.ensureRelaySubscription(sharedSpace);
    deps.store.emitEvent({
      type: "shared_space.created", spaceId: space.id, entityId: space.id, authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { compartmentId: space.compartmentId, hostPubId: self.pubId, keyEpoch: 1 },
    });
    return c.json({ space, sharedSpace, selfIdentity: self }, 201);
  });

  app.get("/api/shared-spaces/:id", (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) return c.json({ error: "SovereignGateDenied" }, 403);
    const spaceId = c.req.param("id");
    const sharedSpace = deps.sharedSpaces.getSharedSpace(spaceId);
    if (!sharedSpace) return c.json({ error: "SharedSpaceNotFound" }, 404);
    if (isCompartmentShreddedAnywhere(deps, sharedSpace.compartmentId)) {
      return c.json(
        buildCompartmentShredded410Body({
          compartmentId: sharedSpace.compartmentId,
          shreddedSpaceId: spaceId,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      );
    }
    if (sharedSpace.status === "tombstoned") {
      return c.json(shareWithdrawnBody(spaceId), 409);
    }
    c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
    return c.json({
      sharedSpace: redactBySpaceScope(deps, auth, sharedSpace, spaceId),
      records: deps.sharedSpaces.listSyncRecords(spaceId).map((r) => redactBySpaceScope(deps, auth, r, spaceId)),
      drafts: deps.sharedSpaces.listPrivateDrafts(spaceId).map((d) => redactBySpaceScope(deps, auth, d, null)),
      selfIdentity: deps.sharedSpaceHub.getPublicIdentity(),
    });
  });

  app.post("/api/shared-spaces/:id/invites", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) return c.json({ error: "SovereignGateDenied" }, 403);
    const spaceId = c.req.param("id");
    const shared = deps.sharedSpaces.getSharedSpace(spaceId);
    if (!shared) return c.json({ error: "SharedSpaceNotFound" }, 404);
    if (shared.status === "tombstoned") return c.json(shareWithdrawnBody(spaceId), 409);
    if (shared.hostPubId !== deps.sharedSpaceHub.selfIdentity.pubId) {
      return c.json({ error: "HostAuthorityRequired: only the current Host can issue invites" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, CreateSharedSpaceInviteInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const invite = deps.sharedSpaces.createInvite(spaceId, shared.hostPubId, parsed.data.ttlSeconds, parsed.data.displayNameHint);
    return c.json({ ...invite, spaceId, hostIdentity: deps.sharedSpaceHub.getPublicIdentity() }, 201);
  });

  app.post("/api/shared-spaces/:id/join", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) return c.json({ error: "SovereignGateDenied" }, 403);
    const spaceId = c.req.param("id");
    const shared = deps.sharedSpaces.getSharedSpace(spaceId);
    if (!shared) return c.json({ error: "SharedSpaceNotFound" }, 404);
    if (shared.status === "tombstoned") return c.json(shareWithdrawnBody(spaceId), 409);
    if (shared.hostPubId !== deps.sharedSpaceHub.selfIdentity.pubId) return c.json({ error: "HostAuthorityRequired" }, 403);
    const parsed = await parseJsonBody(c.req.raw, JoinSharedSpaceInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (!isValidSharedEndpointUrl(parsed.data.endpointUrl)) {
      return c.json({ error: "InvalidEndpointUrl: endpointUrl must use http(s) or ws(s)" }, 400);
    }
    const activeCount = shared.members.filter((m) => m.status === "active").length;
    const existing = shared.members.find((m) => m.pubId === parsed.data.pubId);
    if (!existing && activeCount >= shared.maxMembers) {
      return c.json({ error: `SharedSpaceMemberLimitExceeded: max ${shared.maxMembers} members` }, 409);
    }
    const inv = deps.sharedSpaces.consumeInvite(spaceId, parsed.data.inviteToken, parsed.data.pubId);
    if (!inv.ok) return c.json({ error: inv.error }, 403);

    const nextEpoch = shared.keyEpoch + 1;
    const newMember: SharedSpaceMember = {
      pubId: parsed.data.pubId, displayName: parsed.data.displayName,
      ed25519PubB64: parsed.data.ed25519PubB64, x25519PubB64: parsed.data.x25519PubB64,
      role: "member", status: "active", keyEpochAck: 0, lastAckedSeq: 0,
      ...(parsed.data.endpointUrl ? { endpointUrl: parsed.data.endpointUrl } : {}),
      joinedAtMs: deps.nowMs(), evictedAtMs: null,
    };
    const nextMembers = [...shared.members.filter((m) => m.pubId !== newMember.pubId), newMember];
    const spaceKey = generateSharedSpaceKey();
    let updated: typeof shared;
    let dist: Awaited<ReturnType<typeof deps.sharedSpaceHub.distributeRotatedKey>>;
    try {
      deps.sharedSpaces.saveSpaceKey(shared.compartmentId, nextEpoch, spaceKey);
      updated = deps.sharedSpaces.replaceMembersAndRotateEpoch(spaceId, { keyEpoch: nextEpoch, members: nextMembers });
      dist = await deps.sharedSpaceHub.distributeRotatedKey(updated, spaceKey, "member_joined");
    } finally {
      zeroBuffer(spaceKey);
    }
    deps.store.emitEvent({
      type: "shared_space.member_updated", spaceId, authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { action: "joined", pubId: newMember.pubId, keyEpoch: nextEpoch },
    });
    deps.store.emitEvent({
      type: "shared_space.key_rotated", spaceId, authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { keyEpoch: nextEpoch, reason: "member_joined" },
    });
    const joinerEnvelope = dist.wrappedEnvelopes.find((w) => w.recipientPubId === newMember.pubId)?.envelope ?? null;
    return c.json({ sharedSpace: updated, keyEpoch: nextEpoch, joinerEnvelope, deliveries: dist.deliveries }, 201);
  });

  app.post("/api/shared-spaces/join-peer", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) return c.json({ error: "SovereignGateDenied" }, 403);
    const parsed = await parseJsonBody(c.req.raw, JoinSharedSpaceAsPeerInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;
    if (!isValidSharedEndpointUrl(body.relayUrl) || !isValidSharedEndpointUrl(body.hostEndpointUrl) || body.members.some((m) => !isValidSharedEndpointUrl(m.endpointUrl))) {
      return c.json({ error: "InvalidEndpointUrl: relayUrl and member endpoints must use http(s) or ws(s)" }, 400);
    }
    const compartmentId = deriveSharedSpaceCompartmentId(body.spaceId);
    if (isCompartmentShreddedAnywhere(deps, compartmentId)) {
      return c.json(
        buildCompartmentShredded410Body({
          compartmentId,
          shreddedSpaceId: body.spaceId,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      );
    }
    const existingSpace = deps.store.getSpace(body.spaceId);
    if (existingSpace) {
      if (isSpaceCompartmentShredded(deps, existingSpace)) {
        return c.json(
          buildCompartmentShredded410Body({
            compartmentId: existingSpace.compartmentId,
            shreddedSpaceId: existingSpace.id,
            snapshotCursor: deps.store.getLatestCursor(),
          }),
          410,
        );
      }
      if (existingSpace.spaceKind !== "shared" || existingSpace.compartmentId !== compartmentId) {
        return c.json({ error: `SpaceKindConflict: space '${body.spaceId}' already exists as a non-shared space` }, 409);
      }
    }
    const existingShared = deps.sharedSpaces.getSharedSpace(body.spaceId);
    if (existingShared && existingShared.status === "tombstoned") {
      return c.json({ error: `SharedSpaceTombstoned: space '${body.spaceId}' was tombstoned` }, 409);
    }
    // Unwrap and validate key material BEFORE creating Space row or KEK (`RT-E3-R3-NB1`)
    let keyBytes: Buffer | null = null;
    if (body.wrappedSpaceKeyB64) {
      try {
        const rawEnv = JSON.parse(Buffer.from(body.wrappedSpaceKeyB64, "base64").toString("utf8")) as unknown;
        const opened = openE2eeEnvelope<{ spaceKeyB64?: unknown }>(rawEnv, {
          recipient: deps.sharedSpaceHub.selfIdentity,
          expectedSender: { pubId: body.hostPubId, ed25519PubB64: body.hostEd25519PubB64, x25519PubB64: body.hostX25519PubB64 },
          nowMs: deps.nowMs(),
        });
        if (typeof opened.payload?.spaceKeyB64 !== "string") {
          return c.json({ error: "InvalidSpaceKey: missing spaceKeyB64 in wrapped envelope" }, 400);
        }
        keyBytes = Buffer.from(opened.payload.spaceKeyB64, "base64");
      } catch (err) {
        if (err instanceof E2eeEnvelopeError) return c.json({ error: err.message, code: err.code }, 403);
        return c.json({ error: "InvalidWrappedSpaceKey: malformed wrappedSpaceKeyB64" }, 400);
      }
    } else if (body.spaceKeyHex) {
      keyBytes = Buffer.from(body.spaceKeyHex, "hex");
    }
    if (keyBytes && keyBytes.byteLength !== 32) {
      zeroBuffer(keyBytes);
      return c.json({ error: "InvalidSpaceKey: space key must be exactly 32 bytes" }, 400);
    }

    const space =
      existingSpace ??
      deps.store.createSpace(
        { id: body.spaceId, name: body.name, description: body.description, status: "active", mountedFolders: [], compartmentId, tags: ["shared-space"] },
        deps.kernel.getAuthorityEpoch(),
        { spaceKind: "shared" },
      );
    deps.kekManager.ensureCompartmentKek(deps.kernel, space.compartmentId);
    markSharedSpaceResponse(c, deps, space.id);

    if (keyBytes) {
      try {
        deps.sharedSpaces.saveSpaceKey(space.compartmentId, body.keyEpoch, keyBytes);
      } finally {
        zeroBuffer(keyBytes);
      }
    }
    const membersWithHostEndpoint = body.members.map((m) =>
      m.pubId === body.hostPubId && body.hostEndpointUrl && !m.endpointUrl ? { ...m, endpointUrl: body.hostEndpointUrl } : m,
    );
    const sharedSpace =
      deps.sharedSpaces.getSharedSpace(body.spaceId) ??
      deps.sharedSpaces.createSharedSpaceMeta({
        spaceId: space.id, compartmentId: space.compartmentId, name: body.name, description: body.description,
        hostPubId: body.hostPubId, keyEpoch: body.keyEpoch, maxMembers: 5, maxSourceDisclosureUnits: 64,
        relayUrl: body.relayUrl ?? null, allowPrivateLan: body.allowPrivateLan, localAllowlist: body.localAllowlist,
        members: membersWithHostEndpoint,
      });
    await deps.sharedSpaceHub.ensureRelaySubscription(sharedSpace);
    return c.json({ space, sharedSpace }, 201);
  });

  app.post("/api/shared-spaces/:id/evict", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) return c.json({ error: "SovereignGateDenied" }, 403);
    const spaceId = c.req.param("id");
    const shared = deps.sharedSpaces.getSharedSpace(spaceId);
    if (!shared) return c.json({ error: "SharedSpaceNotFound" }, 404);
    if (shared.status === "tombstoned") return c.json(shareWithdrawnBody(spaceId), 409);
    if (shared.hostPubId !== deps.sharedSpaceHub.selfIdentity.pubId) return c.json({ error: "HostAuthorityRequired" }, 403);
    const parsed = await parseJsonBody(c.req.raw, EvictSharedSpaceMemberInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (parsed.data.pubId === shared.hostPubId) return c.json({ error: "CannotEvictHost" }, 400);
    if (!shared.members.find((m) => m.pubId === parsed.data.pubId)) return c.json({ error: "MemberNotFound" }, 404);

    const now = deps.nowMs();
    const nextEpoch = shared.keyEpoch + 1;
    const nextMembers = shared.members.map((m) =>
      m.pubId === parsed.data.pubId ? { ...m, status: "evicted" as const, evictedAtMs: now } : m,
    );
    const spaceKey = generateSharedSpaceKey();
    let updated: typeof shared;
    let dist: Awaited<ReturnType<typeof deps.sharedSpaceHub.distributeRotatedKey>>;
    try {
      deps.sharedSpaces.saveSpaceKey(shared.compartmentId, nextEpoch, spaceKey);
      updated = deps.sharedSpaces.replaceMembersAndRotateEpoch(spaceId, { keyEpoch: nextEpoch, members: nextMembers });
      deps.sharedSpaceHub.disconnectPeer(spaceId, parsed.data.pubId, "MemberEvicted");
      dist = await deps.sharedSpaceHub.distributeRotatedKey(updated, spaceKey, parsed.data.reason ?? "member_evicted");
    } finally {
      zeroBuffer(spaceKey);
    }
    deps.store.emitEvent({
      type: "shared_space.member_updated", spaceId, authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { action: "evicted", pubId: parsed.data.pubId, keyEpoch: nextEpoch },
    });
    deps.store.emitEvent({
      type: "shared_space.key_rotated", spaceId, authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { keyEpoch: nextEpoch, reason: "member_evicted" },
    });
    const evictedPeers = updated.members.filter((m) => m.status === "evicted").map((m) => m.pubId);
    return c.json({
      sharedSpace: updated,
      keyEpoch: nextEpoch,
      deliveries: dist.deliveries,
      evictedWithoutRemoteRecall: evictedPeers,
      honestEvictionDisclosure:
        "Future deltas are encrypted under rotated keyEpoch and unreadable by evicted peers; copies already received prior to eviction cannot be cryptographically recalled.",
    });
  });

  app.post("/api/shared-spaces/:id/promote-host", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) return c.json({ error: "SovereignGateDenied" }, 403);
    const spaceId = c.req.param("id");
    const shared = deps.sharedSpaces.getSharedSpace(spaceId);
    if (!shared) return c.json({ error: "SharedSpaceNotFound" }, 404);
    if (shared.status === "tombstoned") return c.json(shareWithdrawnBody(spaceId), 409);
    const parsed = await parseJsonBody(c.req.raw, PromoteSharedSpaceHostInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const newHostPubId = parsed.data.newHostPubId ?? deps.sharedSpaceHub.selfIdentity.pubId;
    if (!shared.members.find((m) => m.pubId === newHostPubId && m.status === "active")) {
      return c.json({ error: "PromoteTargetMustBeActiveMember" }, 404);
    }

    const nextEpoch = shared.keyEpoch + 1;
    const nextMembers = shared.members.map((m) => ({
      ...m, role: m.pubId === newHostPubId ? ("host" as const) : ("member" as const),
    }));
    const isSelfNewHost = newHostPubId === deps.sharedSpaceHub.selfIdentity.pubId;
    let updated: typeof shared;
    let deliveries: Record<string, string> = {};
    if (isSelfNewHost) {
      const spaceKey = generateSharedSpaceKey();
      try {
        deps.sharedSpaces.saveSpaceKey(shared.compartmentId, nextEpoch, spaceKey);
        updated = deps.sharedSpaces.replaceMembersAndRotateEpoch(spaceId, {
          keyEpoch: nextEpoch, hostPubId: newHostPubId, members: nextMembers,
        });
        const dist = await deps.sharedSpaceHub.distributeRotatedKey(updated, spaceKey, parsed.data.reason ?? "host_promoted");
        deliveries = dist.deliveries;
      } finally {
        zeroBuffer(spaceKey);
      }
    } else {
      updated = deps.sharedSpaces.replaceMembersAndRotateEpoch(spaceId, {
        keyEpoch: shared.keyEpoch, hostPubId: newHostPubId, members: nextMembers,
      });
      await deps.sharedSpaceHub.pullFromRelay(spaceId).catch(() => {});
      await deps.sharedSpaceHub.sendResumeRequest(spaceId, 0, { needKeySync: true }).catch(() => {});
    }
    deps.store.emitEvent({
      type: "shared_space.host_promoted", spaceId, authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { previousHostPubId: shared.hostPubId, newHostPubId, keyEpoch: updated.keyEpoch },
    });
    return c.json({ sharedSpace: deps.sharedSpaces.getSharedSpace(spaceId) ?? updated, deliveries });
  });

  app.post("/api/shared-spaces/:id/sync/pull", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) return c.json({ error: "SovereignGateDenied" }, 403);
    const spaceId = c.req.param("id");
    const shared = deps.sharedSpaces.getSharedSpace(spaceId);
    if (!shared) return c.json({ error: "SharedSpaceNotFound" }, 404);
    if (isCompartmentShreddedAnywhere(deps, shared.compartmentId)) {
      return c.json(
        buildCompartmentShredded410Body({
          compartmentId: shared.compartmentId,
          shreddedSpaceId: spaceId,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      );
    }
    if (shared.status === "tombstoned") return c.json(shareWithdrawnBody(spaceId), 409);
    const pulled = await deps.sharedSpaceHub.pullFromRelay(spaceId);
    const records = deps.sharedSpaces.listSyncRecords(spaceId);
    const lastSeq = records.reduce((mx, r) => Math.max(mx, r.spaceSeq), 0);
    const resumeStatus = await deps.sharedSpaceHub.sendResumeRequest(spaceId, lastSeq);
    return c.json({ ...pulled, resumeStatus, localRecordCount: records.length });
  });

  app.post("/api/shared-spaces/:id/sync/ingest", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) return c.json({ error: "SovereignGateDenied" }, 403);
    const spaceId = c.req.param("id");
    const shared = deps.sharedSpaces.getSharedSpace(spaceId);
    if (shared?.status === "tombstoned") {
      return c.json(shareWithdrawnBody(spaceId), 403);
    }
    const raw = await c.req.json().catch(() => null);
    if (!raw || typeof raw !== "object") return c.json({ error: "InvalidJson" }, 400);
    if ((raw as { leaseId?: unknown }).leaseId !== spaceId) {
      return c.json({ error: "SpaceIdMismatch: envelope leaseId does not match route :id", code: "SpaceIdMismatch" }, 403);
    }
    const res = deps.sharedSpaceHub.ingestEnvelope(raw);
    if (!res.ok) return c.json({ error: res.error, code: res.code }, res.status);
    return c.json(res);
  });

  app.post("/api/shared-spaces/:id/withdraw-share", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: withdrawing shared space requires unrestricted human authority" }, 403);
    }
    const spaceId = c.req.param("id");
    const shared = deps.sharedSpaces.getSharedSpace(spaceId);
    if (!shared) return c.json({ error: "SharedSpaceNotFound" }, 404);
    if (isCompartmentShreddedAnywhere(deps, shared.compartmentId)) {
      return c.json(
        buildCompartmentShredded410Body({
          compartmentId: shared.compartmentId,
          shreddedSpaceId: spaceId,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      );
    }
    if (shared.status === "tombstoned") {
      return c.json(shareWithdrawnBody(spaceId, "share_already_withdrawn"), 409);
    }

    let rawBody: unknown = {};
    const rawText = await c.req.raw.text();
    if (rawText.trim().length > 0) {
      try {
        rawBody = JSON.parse(rawText);
      } catch {
        return c.json({ error: "InvalidJsonBody" }, 400);
      }
    }
    const parsed = WithdrawSharedSpaceBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }
    const body = parsed.data;
    const selfPubId = deps.sharedSpaceHub.selfIdentity.pubId;
    if (body.targetPubId !== undefined) {
      if (shared.hostPubId !== selfPubId) {
        return c.json({ error: "HostAuthorityRequired: only the Host can withdraw a specific member's share" }, 403);
      }
      if (body.targetPubId === shared.hostPubId) return c.json({ error: "CannotWithdrawHostAsTarget" }, 400);
      if (!shared.members.some((m) => m.pubId === body.targetPubId)) return c.json({ error: "MemberNotFound" }, 404);
    }

    const now = deps.nowMs();
    const nextEpoch = shared.keyEpoch + 1;
    let wholeSpaceWithdrawn = body.targetPubId === undefined || body.withdrawWholeSpace === true;
    let revokedMemberPubIds: string[] = [];
    let nextMembers: SharedSpaceMember[];

    if (!wholeSpaceWithdrawn && body.targetPubId !== undefined) {
      nextMembers = shared.members.map((m) =>
        m.pubId === body.targetPubId ? { ...m, status: "evicted" as const, evictedAtMs: now } : m,
      );
      revokedMemberPubIds = [body.targetPubId];
      const remainingActivePeers = nextMembers.filter((m) => m.status === "active" && m.pubId !== selfPubId);
      if (remainingActivePeers.length === 0) wholeSpaceWithdrawn = true;
    } else {
      revokedMemberPubIds = shared.members
        .filter((m) => m.pubId !== selfPubId && m.status === "active")
        .map((m) => m.pubId);
      nextMembers = shared.members.map((m) => {
        if (m.pubId === selfPubId) {
          return m.pubId === shared.hostPubId ? m : { ...m, status: "left" as const, evictedAtMs: m.evictedAtMs ?? now };
        }
        return { ...m, status: "evicted" as const, evictedAtMs: m.evictedAtMs ?? now };
      });
    }

    const freshSpaceKey = generateSharedSpaceKey();
    let updated: typeof shared;
    try {
      deps.sharedSpaces.saveSpaceKey(shared.compartmentId, nextEpoch, freshSpaceKey);
      updated = deps.sharedSpaces.replaceMembersAndRotateEpoch(spaceId, { keyEpoch: nextEpoch, members: nextMembers });
      if (wholeSpaceWithdrawn) {
        deps.sharedSpaces.markTombstoned(spaceId);
        deps.sharedSpaceHub.disconnectSpace(spaceId);
      } else {
        for (const revokedPubId of revokedMemberPubIds) {
          deps.sharedSpaceHub.disconnectPeer(spaceId, revokedPubId, "ShareWithdrawn");
        }
        await deps.sharedSpaceHub.distributeRotatedKey(updated, freshSpaceKey, body.reason ?? "share_withdrawn");
      }
    } finally {
      zeroBuffer(freshSpaceKey);
    }

    deps.store.emitEvent({
      type: "shared_space.member_updated",
      spaceId,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { action: "share_withdrawn", wholeSpaceWithdrawn, revokedMemberPubIds, keyEpoch: nextEpoch },
    });
    deps.store.emitEvent({
      type: "shared_space.key_rotated",
      spaceId,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { keyEpoch: nextEpoch, reason: body.reason ?? "share_withdrawn" },
    });

    const receipt = SharedSpaceWithdrawalReceiptSchema.parse({
      spaceId,
      compartmentId: shared.compartmentId,
      shareWithdrawn: true,
      wholeSpaceWithdrawn,
      newKeyEpoch: nextEpoch,
      revokedMemberPubIds,
      incrementalSyncBlocked: true,
      revokedMemberOrShareAtMs: now,
      previouslyDisclosedCannotBeRecalled: true,
      honestBoundaryNote:
        "Sharing withdrawn and keyEpoch rotated: all future incremental sync, pulls, and delta deliveries are blocked. Historical copies already disclosed to former peers prior to withdrawal cannot be remotely recalled or erased.",
    });
    return c.json({ receipt, sharedSpace: deps.sharedSpaces.getSharedSpace(spaceId) ?? updated });
  });

  app.post("/api/shared-spaces/:id/forget", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) return c.json({ error: "SovereignGateDenied" }, 403);
    const spaceId = c.req.param("id");
    const shared = deps.sharedSpaces.getSharedSpace(spaceId);
    if (!shared) return c.json({ error: "SharedSpaceNotFound" }, 404);
    const records = deps.sharedSpaces.listSyncRecords(spaceId);
    const recordIds = records.map((r) => r.recordId);
    const sentinelRecId = recordIds[0] ?? makeSharedSpaceRecordId(spaceId, "forget0001");
    const idsToTombstone = recordIds.length > 0 ? recordIds : [sentinelRecId];

    const activeOtherPeers = shared.members.filter((m) => m.status === "active" && m.pubId !== deps.sharedSpaceHub.selfIdentity.pubId);
    const allAcked = () => {
      const sets = idsToTombstone.map((rid) => new Set(deps.sharedSpaces.listTombstoneAckPeers(spaceId, rid)));
      return activeOtherPeers.every((m) => sets.every((s) => s.has(m.pubId)));
    };
    if (shared.hostPubId === deps.sharedSpaceHub.selfIdentity.pubId && activeOtherPeers.length > 0) {
      await deps.sharedSpaceHub.broadcastTombstone(shared, idsToTombstone, { tombstoneWholeSpace: true });
      const deadline = Date.now() + 600;
      while (Date.now() < deadline && !allAcked()) {
        await new Promise((r) => setTimeout(r, 25));
      }
    }

    const ackSets = idsToTombstone.map((rid) => new Set(deps.sharedSpaces.listTombstoneAckPeers(spaceId, rid)));
    const hasAckedAll = (pubId: string) => ackSets.every((s) => s.has(pubId));
    const acknowledgedPeerPurges = activeOtherPeers.filter((m) => hasAckedAll(m.pubId)).map((m) => m.pubId);
    const pendingOfflinePeers = activeOtherPeers.filter((m) => !hasAckedAll(m.pubId)).map((m) => m.pubId);
    const evictedWithoutRemoteRecall = shared.members.filter((m) => m.status === "evicted").map((m) => m.pubId);

    deps.store.emitEvent({
      type: "shared_space.tombstoned", spaceId, entityId: spaceId, authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { acknowledgedCount: acknowledgedPeerPurges.length, pendingOfflineCount: pendingOfflinePeers.length },
    });

    if (!deps.shredCompartment) return c.json({ error: "CompartmentShredUnavailable" }, 500);
    const shredOutcome = deps.shredCompartment(shared.compartmentId);
    const tombstonedAtMs = deps.nowMs();

    const localPurgeStatus = shredOutcome.status === "ShredPending" ? "ShredPending" : "Shredded";
    if (localPurgeStatus !== "ShredPending") {
      const authorityEpoch = deps.kernel.getAuthorityEpoch();
      deps.store.emitEvent({
        ...buildCompartmentShreddedEventDraft({
          compartmentId: shared.compartmentId,
          shreddedSpaceId: spaceId,
          shreddedAtMs: tombstonedAtMs,
          authorityEpoch,
        }),
        authorityEpoch,
      });
    }
    const receipt = SharedSpaceForgetReceiptSchema.parse({
      spaceId,
      compartmentId: shared.compartmentId,
      localPurgeStatus,
      acknowledgedPeerPurges,
      pendingOfflinePeers,
      evictedWithoutRemoteRecall,
      honestForgetDisclosure:
        "Local Ring-0 KEK and projections purged honestly; online peers received signed tombstones, offline peers will process tombstones on reconnect, and evicted peers cannot be cryptographically recalled for historical copies.",
      tombstonedAtMs,
    });
    return c.json({ receipt, shredOutcome });
  });

  app.post("/api/spaces/:id/upgrade-shared", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied: upgrading a space to shared requires unrestricted human authority" }, 403);
    }
    const spaceId = c.req.param("id");
    if (spaceId === PERSONAL_CHAT_SPACE_ALIAS) {
      return c.json({ error: "CannotUpgradePersonalInbox: global personal chat inbox cannot be shared" }, 400);
    }
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSystemPersonalInboxSpace(space)) {
      return c.json({ error: "CannotUpgradePersonalInbox: global personal chat inbox cannot be shared" }, 400);
    }
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json(
        buildCompartmentShredded410Body({
          compartmentId: space.compartmentId,
          shreddedSpaceId: space.id,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      );
    }
    if (space.lifecycleState === "archived" || space.status === "dropped") {
      return c.json({ error: `SpaceArchived: wake space '${space.id}' before sharing` }, 409);
    }

    let rawBody: unknown = {};
    const rawText = await c.req.raw.text();
    if (rawText.trim().length > 0) {
      try {
        rawBody = JSON.parse(rawText);
      } catch {
        return c.json({ error: "InvalidJsonBody" }, 400);
      }
    }
    const parsed = UpgradePersonalSpaceToSharedInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }
    const body = parsed.data;
    const ttlSeconds = body.ttlSeconds ?? 3600;
    const role = body.role ?? "editor";
    const inviteHint = body.inviteeLabel ? `${body.inviteeLabel} (${role})`.slice(0, 120) : undefined;
    const self = deps.sharedSpaceHub.getPublicIdentity();
    const authorityEpoch = deps.kernel.getAuthorityEpoch();

    // Check if `:id` is already a Shared Space or already bound to an active upgraded Shared Space
    const UPGRADE_TAG_PREFIX = "upgraded_shared:";
    const UPGRADE_TO_TAG_PREFIX = "upgraded_to_shared:";
    const existingBoundTag = space.tags.find(
      (t) => t.startsWith(UPGRADE_TO_TAG_PREFIX) || t.startsWith(UPGRADE_TAG_PREFIX),
    );
    const boundCandidateId =
      space.spaceKind === "shared"
        ? space.id
        : existingBoundTag
          ? existingBoundTag.startsWith(UPGRADE_TO_TAG_PREFIX)
            ? existingBoundTag.slice(UPGRADE_TO_TAG_PREFIX.length)
            : existingBoundTag.slice(UPGRADE_TAG_PREFIX.length)
          : null;
    const existingShared = boundCandidateId ? deps.sharedSpaces.getSharedSpace(boundCandidateId) : undefined;

    if (existingShared && existingShared.status === "active" && !isCompartmentShreddedAnywhere(deps, existingShared.compartmentId)) {
      if (existingShared.hostPubId !== self.pubId) {
        return c.json({ error: "HostAuthorityRequired: only the current Host can issue invites" }, 403);
      }
      const rawInvite = deps.sharedSpaces.createInvite(existingShared.spaceId, existingShared.hostPubId, ttlSeconds, inviteHint);
      const response = UpgradePersonalSpaceToSharedResponseSchema.parse({
        ok: true,
        spaceId: space.id,
        sharedSpaceId: existingShared.spaceId,
        invite: {
          ...rawInvite,
          role,
          inviteeLabel: body.inviteeLabel ?? null,
        },
        alreadyShared: true,
      });
      return c.json(response, 200);
    }

    if (space.spaceKind === "shared" && existingShared?.status === "tombstoned") {
      return c.json(shareWithdrawnBody(space.id), 409);
    }

    const sharedSpaceId = `shspc_${crypto.randomBytes(6).toString("hex")}`;
    const sharedCompartmentId = deriveSharedSpaceCompartmentId(sharedSpaceId);
    if (isCompartmentShreddedAnywhere(deps, sharedCompartmentId)) {
      return c.json(
        buildCompartmentShredded410Body({
          compartmentId: sharedCompartmentId,
          shreddedSpaceId: sharedSpaceId,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      );
    }

    const now = deps.nowMs();
    const sharedSpaceRow = deps.store.createSpace(
      {
        id: sharedSpaceId,
        name: space.name,
        description: space.description,
        status: "active",
        mountedFolders: [],
        compartmentId: sharedCompartmentId,
        tags: ["shared-space", `upgraded_from:${space.id}`],
      },
      authorityEpoch,
      { spaceKind: "shared" },
    );
    deps.kekManager.ensureCompartmentKek(deps.kernel, sharedSpaceRow.compartmentId);
    copyPersonalNotesAndCanvasesToSharedSpace({
      deps,
      sourceSpace: space,
      sharedSpaceRow,
      actorId: deriveActorId(auth),
      authorityEpoch,
    });

    const spaceKey = generateSharedSpaceKey();
    try {
      deps.sharedSpaces.saveSpaceKey(sharedSpaceRow.compartmentId, 1, spaceKey);
    } finally {
      zeroBuffer(spaceKey);
    }

    const hostMember: SharedSpaceMember = {
      pubId: self.pubId,
      displayName: "Host",
      ed25519PubB64: self.ed25519PubB64,
      x25519PubB64: self.x25519PubB64,
      role: "host",
      status: "active",
      keyEpochAck: 1,
      lastAckedSeq: 0,
      joinedAtMs: now,
      evictedAtMs: null,
    };
    const sharedMeta = deps.sharedSpaces.createSharedSpaceMeta({
      spaceId: sharedSpaceRow.id,
      compartmentId: sharedSpaceRow.compartmentId,
      name: space.name,
      description: space.description,
      hostPubId: self.pubId,
      keyEpoch: 1,
      maxMembers: 5,
      maxSourceDisclosureUnits: 64,
      relayUrl: null,
      allowPrivateLan: false,
      localAllowlist: [],
      members: [hostMember],
    });
    await deps.sharedSpaceHub.ensureRelaySubscription(sharedMeta);

    const nextPersonalTags = [
      ...space.tags.filter((t) => !t.startsWith(UPGRADE_TAG_PREFIX) && !t.startsWith(UPGRADE_TO_TAG_PREFIX)),
      `${UPGRADE_TAG_PREFIX}${sharedSpaceRow.id}`,
      `${UPGRADE_TO_TAG_PREFIX}${sharedSpaceRow.id}`,
    ].slice(0, 32);
    deps.store.updateSpace(space.id, { tags: nextPersonalTags }, authorityEpoch);

    const rawInvite = deps.sharedSpaces.createInvite(sharedSpaceRow.id, self.pubId, ttlSeconds, inviteHint);
    deps.store.emitEvent({
      type: "shared_space.created",
      spaceId: sharedSpaceRow.id,
      entityId: sharedSpaceRow.id,
      authorityEpoch,
      payload: {
        compartmentId: sharedSpaceRow.compartmentId,
        hostPubId: self.pubId,
        keyEpoch: 1,
        upgradedFromSpaceId: space.id,
      },
    });
    deps.store.emitEvent({
      type: "space.upgraded_to_shared",
      spaceId: space.id,
      entityId: sharedSpaceRow.id,
      authorityEpoch,
      payload: {
        spaceId: space.id,
        sharedSpaceId: sharedSpaceRow.id,
        inviteId: rawInvite.inviteId,
        role,
        ...(body.inviteeLabel ? { inviteeLabel: body.inviteeLabel } : {}),
      },
    });

    const response = UpgradePersonalSpaceToSharedResponseSchema.parse({
      ok: true,
      spaceId: space.id,
      sharedSpaceId: sharedSpaceRow.id,
      invite: {
        ...rawInvite,
        role,
        inviteeLabel: body.inviteeLabel ?? null,
      },
      alreadyShared: false,
    });
    return c.json(response, 201);
  });
}
