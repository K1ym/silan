import { z } from "zod";
import {
  CompartmentIdSchema,
  IdSchema,
  NonNegativeEpochMsSchema,
  Sha256HexSchema,
  SpaceIdSchema,
} from "./common.ts";
import { EXPLICIT_TURN_SPEND_CAP_MAX_USD, EXPLICIT_TURN_SPEND_CAP_MIN_USD } from "./v04-bots.ts";

// ============================================================================
// v0.4 Wave D2 Contracts — Email/Calendar Connectors & Multi-Machine E2EE Nodes
// ============================================================================

/**
 * Constrained to <= 80 chars so Space Vault keys (`conn_oauth_access.<id>`, `conn_oauth_refresh.<id>`,
 * `conn_oauth_client_secret.<id>`, `conn_app_password.<id>`) stay <= 105 <= 128 (`SafeNameSchema`).
 */
export const ConnectorAccountIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/, "Connector account ID must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$");
export type ConnectorAccountId = z.infer<typeof ConnectorAccountIdSchema>;

export const ConnectorKindSchema = z.enum(["email_imap_smtp", "calendar_caldav"]);
export type ConnectorKind = z.infer<typeof ConnectorKindSchema>;

export const ConnectorAuthModeSchema = z.enum(["oauth_pkce", "app_password"]);
export type ConnectorAuthMode = z.infer<typeof ConnectorAuthModeSchema>;

export const ConnectorAccountStatusSchema = z.enum(["active", "paused", "reauth_required", "revoked"]);
export type ConnectorAccountStatus = z.infer<typeof ConnectorAccountStatusSchema>;

export const ConnectorOAuthConfigSchema = z
  .object({
    issuerUrl: z.string().trim().min(1).max(1024),
    authorizationEndpoint: z.string().trim().min(1).max(1024).optional(),
    tokenEndpoint: z.string().trim().min(1).max(1024).optional(),
    clientId: z.string().trim().min(1).max(256),
    scopes: z.array(z.string().trim().min(1).max(128)).max(32).default([]),
    redirectUri: z.string().trim().min(1).max(1024).optional(),
    tokenEndpointAuthMethod: z.enum(["none", "client_secret_basic", "client_secret_post"]).default("none"),
  })
  .strict();
export type ConnectorOAuthConfig = z.infer<typeof ConnectorOAuthConfigSchema>;

/** Strictly non-secret transport/endpoint configuration (ZERO tokens/passwords in SQLite). */
export const ConnectorAccountConfigSchema = z
  .object({
    imapHost: z.string().trim().min(1).max(255).optional(),
    imapPort: z.number().int().min(1).max(65535).optional(),
    imapSecure: z.boolean().default(true),
    smtpHost: z.string().trim().min(1).max(255).optional(),
    smtpPort: z.number().int().min(1).max(65535).optional(),
    smtpSecure: z.boolean().default(true),
    mailbox: z.string().trim().min(1).max(128).default("INBOX"),
    caldavServerUrl: z.string().trim().min(1).max(1024).optional(),
    calendarUrl: z.string().trim().min(1).max(1024).optional(),
    username: z.string().trim().min(1).max(320).optional(),
    oauth: ConnectorOAuthConfigSchema.optional(),
    localAllowlist: z.array(z.string().trim().min(1).max(512)).max(16).optional(),
    tlsRejectUnauthorized: z.boolean().optional(),
  })
  .strict();
export type ConnectorAccountConfig = z.infer<typeof ConnectorAccountConfigSchema>;

export const ConnectorAccountSchema = z
  .object({
    id: ConnectorAccountIdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    kind: ConnectorKindSchema,
    label: z.string().trim().min(1).max(160),
    accountAddress: z.string().trim().min(1).max(320),
    config: ConnectorAccountConfigSchema,
    authMode: ConnectorAuthModeSchema,
    allowPrivateLan: z.boolean().default(false),
    status: ConnectorAccountStatusSchema,
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type ConnectorAccount = z.infer<typeof ConnectorAccountSchema>;

export const CreateConnectorAccountBodySchema = z
  .object({
    id: ConnectorAccountIdSchema.optional(),
    spaceId: SpaceIdSchema,
    kind: ConnectorKindSchema,
    label: z.string().trim().min(1).max(160),
    accountAddress: z.string().trim().min(1).max(320),
    config: ConnectorAccountConfigSchema,
    authMode: ConnectorAuthModeSchema,
    allowPrivateLan: z.boolean().default(false),
    appPassword: z.string().min(1).max(4096).optional(),
    oauthClientSecret: z.string().min(1).max(4096).optional(),
  })
  .strict();
export type CreateConnectorAccountBody = z.infer<typeof CreateConnectorAccountBodySchema>;

export const ConnectorSyncStateSchema = z
  .object({
    accountId: ConnectorAccountIdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    resourceKey: z.string().trim().min(1).max(512),
    uidValidity: z.string().max(128).nullable(),
    lastUid: z.number().int().nonnegative().nullable(),
    highestModseq: z.string().max(128).nullable(),
    syncToken: z.string().max(1024).nullable(),
    ctag: z.string().max(512).nullable(),
    lastSyncedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type ConnectorSyncState = z.infer<typeof ConnectorSyncStateSchema>;

export const ConnectorItemKindSchema = z.enum(["email_message", "calendar_event"]);
export type ConnectorItemKind = z.infer<typeof ConnectorItemKindSchema>;

export const ConnectorItemSchema = z
  .object({
    id: IdSchema,
    accountId: ConnectorAccountIdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    itemKind: ConnectorItemKindSchema,
    remoteUid: z.string().trim().min(1).max(512),
    remoteEtag: z.string().max(512).nullable(),
    summaryText: z.string().max(2000),
    bodyArtifactRel: z.string().max(512).nullable(),
    occurredAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type ConnectorItem = z.infer<typeof ConnectorItemSchema>;

export const ConnectorDraftKindSchema = z.enum([
  "email_send",
  "calendar_create",
  "calendar_update",
  "calendar_delete",
]);
export type ConnectorDraftKind = z.infer<typeof ConnectorDraftKindSchema>;

export const ConnectorDraftStatusSchema = z.enum(["draft", "prepared", "dispatched", "cancelled", "failed"]);
export type ConnectorDraftStatus = z.infer<typeof ConnectorDraftStatusSchema>;

export const ConnectorDraftSchema = z
  .object({
    id: IdSchema,
    accountId: ConnectorAccountIdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    draftKind: ConnectorDraftKindSchema,
    status: ConnectorDraftStatusSchema,
    targetEtag: z.string().max(512).nullable(),
    payloadSha256: Sha256HexSchema,
    envelopeRelPath: z.string().trim().min(1).max(512),
    kernelEffectId: IdSchema.nullable(),
    authorityEpoch: z.number().int().min(1),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type ConnectorDraft = z.infer<typeof ConnectorDraftSchema>;

export const ConnectorOAuthStartBodySchema = z
  .object({
    redirectUri: z.string().trim().min(1).max(1024).optional(),
    scopes: z.array(z.string().trim().min(1).max(128)).max(32).optional(),
    localAllowlist: z.array(z.string().trim().min(1).max(512)).max(16).optional(),
  })
  .strict();
export type ConnectorOAuthStartBody = z.infer<typeof ConnectorOAuthStartBodySchema>;

export const ConnectorOAuthCallbackBodySchema = z
  .object({
    code: z.string().trim().min(1).max(4096),
    state: z.string().trim().min(1).max(512),
    localAllowlist: z.array(z.string().trim().min(1).max(512)).max(16).optional(),
  })
  .strict();
export type ConnectorOAuthCallbackBody = z.infer<typeof ConnectorOAuthCallbackBodySchema>;

export const ConnectorSyncBodySchema = z
  .object({
    resourceKey: z.string().trim().min(1).max(512).optional(),
    maxItems: z.number().int().min(1).max(200).default(50),
    windowPastDays: z.number().int().min(1).max(90).default(30),
    windowFutureDays: z.number().int().min(1).max(365).default(180),
  })
  .strict();
export type ConnectorSyncBody = z.infer<typeof ConnectorSyncBodySchema>;

export const EmailDraftPayloadSchema = z
  .object({
    from: z.string().trim().min(1).max(320).optional(),
    to: z.array(z.string().trim().min(1).max(320)).min(1).max(32),
    cc: z.array(z.string().trim().min(1).max(320)).max(32).default([]),
    bcc: z.array(z.string().trim().min(1).max(320)).max(32).default([]),
    subject: z.string().max(998),
    text: z.string().max(500_000).default(""),
    html: z.string().max(500_000).optional(),
    attachments: z
      .array(
        z
          .object({
            filename: z.string().trim().min(1).max(255),
            content: z.string().max(2_000_000),
            encoding: z.enum(["utf8", "base64"]).default("utf8"),
            contentType: z.string().trim().min(1).max(128).optional(),
          })
          .strict(),
      )
      .max(10)
      .default([]),
  })
  .strict();
export type EmailDraftPayload = z.infer<typeof EmailDraftPayloadSchema>;

export const CalendarDraftPayloadSchema = z
  .object({
    calendarUrl: z.string().trim().min(1).max(1024).optional(),
    objectUrl: z.string().trim().min(1).max(1024).optional(),
    uid: z.string().trim().min(1).max(256).optional(),
    filename: z.string().trim().min(1).max(255).optional(),
    summary: z.string().max(512).optional(),
    description: z.string().max(100_000).optional(),
    location: z.string().max(512).optional(),
    startIso: z.string().trim().min(1).max(64).optional(),
    endIso: z.string().trim().min(1).max(64).optional(),
    targetEtag: z.string().max(512).optional(),
  })
  .strict();
export type CalendarDraftPayload = z.infer<typeof CalendarDraftPayloadSchema>;

export const StageConnectorDraftBodySchema = z
  .object({
    draftId: IdSchema.optional(),
    draftKind: ConnectorDraftKindSchema,
    email: EmailDraftPayloadSchema.optional(),
    calendar: CalendarDraftPayloadSchema.optional(),
  })
  .strict();
export type StageConnectorDraftBody = z.infer<typeof StageConnectorDraftBodySchema>;

export const DispatchConnectorDraftBodySchema = z
  .object({
    draftId: IdSchema,
    effectId: IdSchema,
  })
  .strict();
export type DispatchConnectorDraftBody = z.infer<typeof DispatchConnectorDraftBodySchema>;

// ============================================================================
// Multi-Machine Execution Nodes & Blind E2EE Standby Relay (`F-06.06`, `F-04.06`)
// ============================================================================

export const NodeTransportModeSchema = z.enum(["direct_private", "standby_relay"]);
export type NodeTransportMode = z.infer<typeof NodeTransportModeSchema>;

export const ExecutionNodeStatusSchema = z.enum(["active", "offline", "revoked"]);
export type ExecutionNodeStatus = z.infer<typeof ExecutionNodeStatusSchema>;

/** Decision 4 Option A: remote Execution Nodes strictly capped at `reversible`. */
export const NodeCapCeilingSchema = z
  .object({
    maxEffectClass: z.enum(["pure_read", "reversible"]).default("reversible"),
    maxCostUsdPerTask: z
      .number()
      .finite()
      .min(EXPLICIT_TURN_SPEND_CAP_MIN_USD)
      .max(EXPLICIT_TURN_SPEND_CAP_MAX_USD)
      .nullable()
      .default(null),
    maxRuntimeMs: z.number().int().min(1_000).max(600_000).default(60_000),
  })
  .strict();
export type NodeCapCeiling = z.infer<typeof NodeCapCeilingSchema>;

export const ExecutionNodeSchema = z
  .object({
    id: IdSchema,
    name: z.string().trim().min(1).max(160),
    ed25519PubB64: z.string().trim().min(16).max(256),
    x25519PubB64: z.string().trim().min(16).max(256),
    transportMode: NodeTransportModeSchema,
    endpointUrl: z.string().trim().min(1).max(1024).nullable().default(null),
    relayUrl: z.string().trim().min(1).max(1024).nullable().default(null),
    allowedSpaceIds: z.array(SpaceIdSchema).max(64).default([]),
    allowPrivateLan: z.boolean().default(false),
    localAllowlist: z.array(z.string().trim().min(1).max(512)).max(16).default([]),
    capCeiling: NodeCapCeilingSchema,
    status: ExecutionNodeStatusSchema,
    lastHeartbeatMs: NonNegativeEpochMsSchema.nullable().default(null),
    lastSeenEpoch: z.number().int().min(1),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type ExecutionNode = z.infer<typeof ExecutionNodeSchema>;

export const NodePairTokenBodySchema = z
  .object({
    allowedSpaceIds: z.array(SpaceIdSchema).min(1).max(64),
    capCeiling: NodeCapCeilingSchema.optional(),
    ttlSeconds: z.number().int().min(30).max(300).default(300),
    allowPrivateLan: z.boolean().default(false),
    localAllowlist: z.array(z.string().trim().min(1).max(512)).max(16).default([]),
  })
  .strict();
export type NodePairTokenBody = z.infer<typeof NodePairTokenBodySchema>;

export const NodePairBodySchema = z
  .object({
    pairToken: z.string().trim().min(16).max(256),
    nodeId: IdSchema.optional(),
    name: z.string().trim().min(1).max(160),
    ed25519PubB64: z.string().trim().min(16).max(256),
    x25519PubB64: z.string().trim().min(16).max(256),
    transportMode: NodeTransportModeSchema.default("direct_private"),
    endpointUrl: z.string().trim().min(1).max(1024).nullable().optional(),
    relayUrl: z.string().trim().min(1).max(1024).nullable().optional(),
  })
  .strict();
export type NodePairBody = z.infer<typeof NodePairBodySchema>;

export const NodeLeaseStatusSchema = z.enum([
  "leased",
  "running",
  "completed",
  "fenced_revoked",
  "expired",
  "failed",
]);
export type NodeLeaseStatus = z.infer<typeof NodeLeaseStatusSchema>;

export const NodeTaskLeaseSchema = z
  .object({
    leaseId: IdSchema,
    nodeId: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    fencingToken: z.number().int().min(1),
    authorityEpoch: z.number().int().min(1),
    status: NodeLeaseStatusSchema,
    leaseExpiresAtMs: NonNegativeEpochMsSchema,
    lastCursorSeq: z.number().int().nonnegative(),
    resultDigestSha256: Sha256HexSchema.nullable(),
    artifactRelPath: z.string().max(512).nullable(),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type NodeTaskLease = z.infer<typeof NodeTaskLeaseSchema>;

export const NodeDispatchTaskBodySchema = z
  .object({
    nodeId: IdSchema,
    taskKind: z.string().trim().min(1).max(64).default("compute"),
    effectClass: z.enum(["pure_read", "reversible", "compensatable", "irreversible"]).default("pure_read"),
    payload: z.record(z.string(), z.unknown()).default({}),
    leaseTtlMs: z.number().int().min(1_000).max(300_000).default(60_000),
    reassignLeaseId: IdSchema.optional(),
  })
  .strict();
export type NodeDispatchTaskBody = z.infer<typeof NodeDispatchTaskBodySchema>;

export const E2eeMsgTypeSchema = z.enum([
  "TASK_DISPATCH",
  "TASK_CHUNK",
  "TASK_RESULT",
  "HEARTBEAT",
  "RESUME",
  "REVOKE_LEASE",
  "SPACE_SYNC_DELTA",
  "SPACE_SYNC_ACK",
  "SPACE_KEY_ROTATE",
  "SPACE_TOMBSTONE",
  "SPACE_MEMBER_UPDATE",
  "STANDBY_MESSAGE",
  "STANDBY_STOP",
  "STANDBY_ACK",
]);
export type E2eeMsgType = z.infer<typeof E2eeMsgTypeSchema>;

export const E2eeEnvelopeV1Schema = z
  .object({
    version: z.literal(1),
    envelopeId: IdSchema,
    senderPubId: z.string().trim().min(8).max(128),
    recipientPubId: z.string().trim().min(8).max(128),
    msgType: E2eeMsgTypeSchema,
    leaseId: IdSchema.nullable().default(null),
    fencingToken: z.number().int().nonnegative(),
    authorityEpoch: z.number().int().min(1),
    seqNo: z.number().int().min(1),
    expiresAtMs: NonNegativeEpochMsSchema,
    ephemeralPubB64: z.string().trim().min(32).max(128),
    nonceB64: z.string().trim().min(24).max(64),
    ciphertextB64: z.string().trim().min(16).max(8_000_000),
    signatureB64: z.string().trim().min(64).max(160),
  })
  .strict();
export type E2eeEnvelopeV1 = z.infer<typeof E2eeEnvelopeV1Schema>;
