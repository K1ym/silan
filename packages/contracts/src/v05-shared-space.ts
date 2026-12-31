import { z } from "zod";
import { CompartmentIdSchema, IdSchema, NonNegativeEpochMsSchema, Sha256HexSchema, SpaceIdSchema } from "./common.ts";

export const SHARED_SPACE_MAX_MEMBERS = 5;
export const SHARED_SPACE_DEFAULT_DISCLOSURE_UNITS = 64;

export const SharedSpaceRoleSchema = z.enum(["host", "member"]);
export type SharedSpaceRole = z.infer<typeof SharedSpaceRoleSchema>;

export const SharedSpaceStatusSchema = z.enum(["active", "tombstoned"]);
export type SharedSpaceStatus = z.infer<typeof SharedSpaceStatusSchema>;

export const SharedSpaceMemberStatusSchema = z.enum(["active", "evicted", "left"]);
export type SharedSpaceMemberStatus = z.infer<typeof SharedSpaceMemberStatusSchema>;

export const SharedSpaceMemberSchema = z
  .object({
    pubId: z.string().trim().min(8).max(128),
    displayName: z.string().trim().min(1).max(120),
    ed25519PubB64: z.string().trim().min(16).max(256),
    x25519PubB64: z.string().trim().min(16).max(256),
    role: SharedSpaceRoleSchema,
    status: SharedSpaceMemberStatusSchema,
    keyEpochAck: z.number().int().nonnegative().default(0),
    lastAckedSeq: z.number().int().nonnegative().default(0),
    endpointUrl: z.string().trim().min(1).max(1024).nullable().optional(),
    joinedAtMs: NonNegativeEpochMsSchema,
    evictedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
  })
  .strict();
export type SharedSpaceMember = z.infer<typeof SharedSpaceMemberSchema>;

export const SharedSpaceSchema = z
  .object({
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    name: z.string().trim().min(1).max(160),
    description: z.string().max(2000).optional(),
    hostPubId: z.string().trim().min(8).max(128),
    keyEpoch: z.number().int().min(1),
    maxMembers: z.number().int().min(2).max(SHARED_SPACE_MAX_MEMBERS).default(SHARED_SPACE_MAX_MEMBERS),
    maxSourceDisclosureUnits: z.number().int().min(1).max(4096).default(SHARED_SPACE_DEFAULT_DISCLOSURE_UNITS),
    relayUrl: z.string().trim().min(1).max(1024).nullable().default(null),
    allowPrivateLan: z.boolean().default(false),
    localAllowlist: z.array(z.string().trim().min(1).max(256)).max(16).default([]),
    status: SharedSpaceStatusSchema,
    members: z.array(SharedSpaceMemberSchema).max(32),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type SharedSpace = z.infer<typeof SharedSpaceSchema>;

export const CreateSharedSpaceInputSchema = z
  .object({
    spaceId: SpaceIdSchema.optional(),
    name: z.string().trim().min(1).max(160),
    description: z.string().max(2000).optional(),
    displayName: z.string().trim().min(1).max(120).default("Host"),
    maxMembers: z.number().int().min(2).max(SHARED_SPACE_MAX_MEMBERS).default(SHARED_SPACE_MAX_MEMBERS),
    maxSourceDisclosureUnits: z.number().int().min(1).max(4096).default(SHARED_SPACE_DEFAULT_DISCLOSURE_UNITS),
    relayUrl: z.string().trim().min(1).max(1024).nullable().optional(),
    allowPrivateLan: z.boolean().default(false),
    localAllowlist: z.array(z.string().trim().min(1).max(256)).max(16).default([]),
    hostEndpointUrl: z.string().trim().min(1).max(1024).nullable().optional(),
  })
  .strict();
export type CreateSharedSpaceInput = z.infer<typeof CreateSharedSpaceInputSchema>;

export const CreateSharedSpaceInviteInputSchema = z
  .object({
    displayNameHint: z.string().trim().min(1).max(120).optional(),
    ttlSeconds: z.number().int().min(30).max(3600).default(300),
  })
  .strict();
export type CreateSharedSpaceInviteInput = z.infer<typeof CreateSharedSpaceInviteInputSchema>;

export const JoinSharedSpaceInputSchema = z
  .object({
    inviteToken: z.string().trim().min(16).max(256),
    pubId: z.string().trim().min(8).max(128),
    displayName: z.string().trim().min(1).max(120),
    ed25519PubB64: z.string().trim().min(16).max(256),
    x25519PubB64: z.string().trim().min(16).max(256),
    endpointUrl: z.string().trim().min(1).max(1024).nullable().optional(),
  })
  .strict();
export type JoinSharedSpaceInput = z.infer<typeof JoinSharedSpaceInputSchema>;

export const JoinSharedSpaceAsPeerInputSchema = z
  .object({
    spaceId: SpaceIdSchema,
    name: z.string().trim().min(1).max(160),
    description: z.string().max(2000).optional(),
    hostPubId: z.string().trim().min(8).max(128),
    hostEd25519PubB64: z.string().trim().min(16).max(256),
    hostX25519PubB64: z.string().trim().min(16).max(256),
    keyEpoch: z.number().int().min(1),
    wrappedSpaceKeyB64: z.string().trim().min(16).max(8192).optional(),
    spaceKeyHex: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
    members: z.array(SharedSpaceMemberSchema).min(1).max(SHARED_SPACE_MAX_MEMBERS),
    relayUrl: z.string().trim().min(1).max(1024).nullable().optional(),
    allowPrivateLan: z.boolean().default(false),
    localAllowlist: z.array(z.string().trim().min(1).max(256)).max(16).default([]),
    hostEndpointUrl: z.string().trim().min(1).max(1024).nullable().optional(),
  })
  .strict();
export type JoinSharedSpaceAsPeerInput = z.infer<typeof JoinSharedSpaceAsPeerInputSchema>;

export const EvictSharedSpaceMemberInputSchema = z
  .object({
    pubId: z.string().trim().min(8).max(128),
    reason: z.string().trim().min(1).max(400).optional(),
  })
  .strict();
export type EvictSharedSpaceMemberInput = z.infer<typeof EvictSharedSpaceMemberInputSchema>;

export const PromoteSharedSpaceHostInputSchema = z
  .object({
    newHostPubId: z.string().trim().min(8).max(128).optional(),
    reason: z.string().trim().min(1).max(400).optional(),
  })
  .strict();
export type PromoteSharedSpaceHostInput = z.infer<typeof PromoteSharedSpaceHostInputSchema>;

export const SharedSpaceDraftStatusSchema = z.enum(["private", "staged", "published", "cancelled"]);
export type SharedSpaceDraftStatus = z.infer<typeof SharedSpaceDraftStatusSchema>;

export const SharedSpacePrivateDraftSchema = z
  .object({
    id: IdSchema,
    sharedSpaceId: SpaceIdSchema,
    personalCompartmentId: CompartmentIdSchema,
    title: z.string().trim().min(1).max(240),
    excerptText: z.string().min(1).max(65_536),
    sourceCompartments: z.array(CompartmentIdSchema).min(1).max(32),
    status: SharedSpaceDraftStatusSchema,
    effectId: IdSchema.nullable().default(null),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type SharedSpacePrivateDraft = z.infer<typeof SharedSpacePrivateDraftSchema>;

export const CreateSharedSpaceModeBDraftInputSchema = z
  .object({
    title: z.string().trim().min(1).max(240),
    excerptText: z.string().min(1).max(65_536),
    sourceSpaceId: SpaceIdSchema.optional(),
    sourceMemoryIds: z.array(IdSchema).max(32).default([]),
  })
  .strict();
export type CreateSharedSpaceModeBDraftInput = z.infer<typeof CreateSharedSpaceModeBDraftInputSchema>;

export const PublishSharedSpaceExcerptInputSchema = z
  .object({
    draftId: IdSchema,
    effectId: IdSchema.optional(),
    humanApproved: z.boolean().default(false),
    cancelPreDispatch: z.boolean().default(false),
    leaseTtlMs: z.number().int().min(100).max(3_600_000).optional(),
    noteId: IdSchema.optional(),
    baseRevision: z.number().int().min(1).optional(),
  })
  .strict();
export type PublishSharedSpaceExcerptInput = z.infer<typeof PublishSharedSpaceExcerptInputSchema>;

export const SharedSpaceSyncRecordSchema = z
  .object({
    recordId: z.string().trim().min(8).max(256),
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    spaceSeq: z.number().int().min(1),
    authorPubId: z.string().trim().min(8).max(128),
    kind: z.enum(["excerpt", "note_patch", "memory", "decision"]),
    title: z.string().trim().min(1).max(240),
    body: z.string().min(1).max(65_536),
    sha256: Sha256HexSchema,
    keyEpoch: z.number().int().min(1),
    createdAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type SharedSpaceSyncRecord = z.infer<typeof SharedSpaceSyncRecordSchema>;

export const SharedSpaceForgetReceiptSchema = z
  .object({
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    localPurgeStatus: z.enum(["Shredded", "ShredPending"]),
    acknowledgedPeerPurges: z.array(z.string().trim().min(1).max(128)),
    pendingOfflinePeers: z.array(z.string().trim().min(1).max(128)),
    evictedWithoutRemoteRecall: z.array(z.string().trim().min(1).max(128)),
    honestForgetDisclosure: z.string().trim().min(1).max(1000),
    tombstonedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type SharedSpaceForgetReceipt = z.infer<typeof SharedSpaceForgetReceiptSchema>;

export const SharedSpaceConflictDraftCardSchema = z
  .object({
    noteId: IdSchema,
    spaceId: SpaceIdSchema,
    expectedRevision: z.number().int().min(1),
    actualRevision: z.number().int().min(1),
    localProposedMarkdown: z.string().max(128_000),
    remoteCurrentMarkdown: z.string().max(128_000),
    conflicts: z.array(z.record(z.string(), z.unknown())).max(64),
    createdAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type SharedSpaceConflictDraftCard = z.infer<typeof SharedSpaceConflictDraftCardSchema>;

export const SharedSpaceNoteEditInputSchema = z
  .object({
    baseRevision: z.number().int().min(1),
    blockId: IdSchema.optional(),
    content: z.string().min(1).max(65_536),
    title: z.string().trim().min(1).max(240).optional(),
  })
  .strict();
export type SharedSpaceNoteEditInput = z.infer<typeof SharedSpaceNoteEditInputSchema>;

export const UpgradePersonalSpaceRoleSchema = z.enum(["editor", "viewer"]);
export type UpgradePersonalSpaceRole = z.infer<typeof UpgradePersonalSpaceRoleSchema>;

export const UpgradePersonalSpaceToSharedInputSchema = z
  .object({
    inviteeLabel: z.string().trim().min(1).max(120).optional(),
    role: UpgradePersonalSpaceRoleSchema.default("editor"),
    ttlSeconds: z.number().int().min(30).max(86_400).default(3600).optional(),
  })
  .strict();
export type UpgradePersonalSpaceToSharedInput = z.infer<typeof UpgradePersonalSpaceToSharedInputSchema>;

export const UpgradePersonalSpaceInviteSummarySchema = z
  .object({
    inviteId: IdSchema,
    inviteToken: z.string().trim().min(16).max(256),
    expiresAtMs: NonNegativeEpochMsSchema,
    role: UpgradePersonalSpaceRoleSchema,
    inviteeLabel: z.string().trim().min(1).max(120).nullable().default(null),
  })
  .strict();
export type UpgradePersonalSpaceInviteSummary = z.infer<typeof UpgradePersonalSpaceInviteSummarySchema>;

export const UpgradePersonalSpaceToSharedResponseSchema = z
  .object({
    ok: z.literal(true),
    spaceId: SpaceIdSchema,
    sharedSpaceId: SpaceIdSchema,
    invite: UpgradePersonalSpaceInviteSummarySchema,
    alreadyShared: z.boolean(),
  })
  .strict();
export type UpgradePersonalSpaceToSharedResponse = z.infer<typeof UpgradePersonalSpaceToSharedResponseSchema>;
