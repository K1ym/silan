import { z } from "zod";
import { IdSchema, NonNegativeEpochMsSchema, Sha256HexSchema, SpaceIdSchema } from "./common.ts";

// ============================================================================
// Silan v1.0 Pre-Foundation (BE-W6-C): Browser-Safe Cross-Instance Federation
// Contracts (F-07.04 - F-07.06). 100% browser-safe, zero Node globals/imports.
// ============================================================================

const UTF8_ENCODER = new TextEncoder();

export const FEDERATION_PROTOCOL_VERSION = 1 as const;
export const MAX_FEDERATION_PAYLOAD_BYTES = 128 * 1024;
export const MAX_FEDERATION_ALLOWED_SPACES = 64;

const PRIVATE_KEY_PEM_MARKER_RX = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i;

export const FederationPublicKeySpkiPemSchema = z
  .string()
  .trim()
  .min(32)
  .max(2048)
  .refine(
    (s) =>
      s.startsWith("-----BEGIN PUBLIC KEY-----") &&
      s.endsWith("-----END PUBLIC KEY-----") &&
      !PRIVATE_KEY_PEM_MARKER_RX.test(s),
    "Expected SPKI PEM public key without private key material",
  );

export const FederationEndpointUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .refine((raw) => {
    try {
      const u = new URL(raw);
      return (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password && Boolean(u.hostname);
    } catch {
      return false;
    }
  }, "Expected http(s) endpoint URL without embedded credentials");

// --- 1. Local Instance Identity Card (Public Only, Zero Private Key) ---

export const FederationIdentityCardSchema = z
  .object({
    instanceId: IdSchema,
    displayName: z.string().trim().min(1).max(160),
    publicKeySpkiPem: FederationPublicKeySpkiPemSchema,
    keyFingerprintSha256: Sha256HexSchema,
    protocolVersion: z.literal(FEDERATION_PROTOCOL_VERSION),
  })
  .strict();
export type FederationIdentityCard = z.infer<typeof FederationIdentityCardSchema>;

// --- 2. Trusted Federation Peer Registry ---

export const FEDERATION_PEER_STATUSES = ["active", "revoked"] as const;
export const FederationPeerStatusSchema = z.enum(FEDERATION_PEER_STATUSES);
export type FederationPeerStatus = z.infer<typeof FederationPeerStatusSchema>;

export const FederationPeerSchema = z
  .object({
    peerId: IdSchema,
    instanceId: IdSchema,
    displayName: z.string().trim().min(1).max(160),
    publicKeySpkiPem: FederationPublicKeySpkiPemSchema,
    keyFingerprintSha256: Sha256HexSchema,
    endpointUrl: FederationEndpointUrlSchema.nullable().default(null),
    allowedSpaceIds: z.array(SpaceIdSchema).max(MAX_FEDERATION_ALLOWED_SPACES),
    status: FederationPeerStatusSchema,
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
    revokedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
  })
  .strict();
export type FederationPeer = z.infer<typeof FederationPeerSchema>;

export const RegisterFederationPeerRequestSchema = z
  .object({
    peerId: IdSchema.optional(),
    instanceId: IdSchema,
    displayName: z.string().trim().min(1).max(160),
    publicKeySpkiPem: FederationPublicKeySpkiPemSchema,
    keyFingerprintSha256: Sha256HexSchema.optional(),
    endpointUrl: FederationEndpointUrlSchema.nullable().optional(),
    allowedSpaceIds: z.array(SpaceIdSchema).max(MAX_FEDERATION_ALLOWED_SPACES).default([]),
  })
  .strict();
export type RegisterFederationPeerRequest = z.infer<typeof RegisterFederationPeerRequestSchema>;
export type RegisterFederationPeerRequestInput = z.input<typeof RegisterFederationPeerRequestSchema>;

// --- 3. Whitelist-Only Minimal-Disclosure Handoff Payload ---

export const FEDERATION_HANDOFF_KINDS = ["proposal", "deliverable", "receipt", "dispute"] as const;
export const FederationHandoffKindSchema = z.enum(FEDERATION_HANDOFF_KINDS);
export type FederationHandoffKind = z.infer<typeof FederationHandoffKindSchema>;

export const FederationDeliverableItemSchema = z
  .object({
    label: z.string().trim().min(1).max(200),
    content: z.string().max(32_000),
    mimeType: z.string().trim().min(1).max(128).optional(),
    contentDigestSha256: Sha256HexSchema.optional(),
  })
  .strict();
export type FederationDeliverableItem = z.infer<typeof FederationDeliverableItemSchema>;

const FederationMetadataScalarSchema = z.union([z.string().max(1000), z.number().finite(), z.boolean()]);

/**
 * Strict whitelist handoff payload: carries ONLY explicitly agreed deliverables and references.
 * Strictly forbids local paths, private keys, credentials, or private memory structures.
 */
export const FederationClaimPayloadSchema = z
  .object({
    subject: z.string().trim().min(1).max(300),
    summary: z.string().trim().min(1).max(4000),
    deliverableText: z.string().max(64_000).optional(),
    deliverables: z.array(FederationDeliverableItemSchema).max(16).optional(),
    referenceIds: z.array(IdSchema).max(32).default([]),
    inReplyToHandoffId: IdSchema.optional(),
    agreedMetadata: z
      .record(z.string().trim().min(1).max(64), FederationMetadataScalarSchema)
      .refine((rec) => Object.keys(rec).length <= 16, "agreedMetadata may contain at most 16 keys")
      .optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const serialized = JSON.stringify(val);
    if (UTF8_ENCODER.encode(serialized).length > MAX_FEDERATION_PAYLOAD_BYTES) {
      ctx.addIssue({
        code: "custom",
        message: `FederationClaimPayload exceeds max size (${MAX_FEDERATION_PAYLOAD_BYTES} UTF-8 bytes)`,
      });
    }
    if (PRIVATE_KEY_PEM_MARKER_RX.test(serialized)) {
      ctx.addIssue({
        code: "custom",
        message: "FederationClaimPayload must never contain private key PEM blocks",
      });
    }
  });
export type FederationClaimPayload = z.infer<typeof FederationClaimPayloadSchema>;
export type FederationClaimPayloadInput = z.input<typeof FederationClaimPayloadSchema>;

// --- 4. Ed25519 Signed Federation Envelope & Outbound Request ---

export const FederationNonceSchema = z
  .string()
  .trim()
  .min(16)
  .max(128)
  .regex(/^[A-Za-z0-9._-]+$/, "Nonce must be 16..128 URL-safe ASCII characters");

export const SignedFederationEnvelopeSchema = z
  .object({
    protocolVersion: z.literal(FEDERATION_PROTOCOL_VERSION),
    handoffId: IdSchema,
    kind: FederationHandoffKindSchema,
    senderInstanceId: IdSchema,
    senderPublicKeyFingerprint: Sha256HexSchema,
    recipientInstanceId: IdSchema,
    targetSpaceId: SpaceIdSchema,
    nonce: FederationNonceSchema,
    sequenceNumber: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    issuedAtMs: NonNegativeEpochMsSchema,
    expiresAtMs: NonNegativeEpochMsSchema,
    payload: FederationClaimPayloadSchema,
    payloadDigestSha256: Sha256HexSchema,
    signatureBase64: z.string().trim().min(32).max(512).regex(/^[A-Za-z0-9+/=_-]+$/),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.expiresAtMs <= val.issuedAtMs) {
      ctx.addIssue({
        code: "custom",
        path: ["expiresAtMs"],
        message: "expiresAtMs must be strictly greater than issuedAtMs",
      });
    }
  });
export type SignedFederationEnvelope = z.infer<typeof SignedFederationEnvelopeSchema>;

export const CreateFederationHandoffRequestSchema = z
  .object({
    peerId: IdSchema,
    sourceSpaceId: SpaceIdSchema.optional(),
    spaceId: SpaceIdSchema.optional(),
    targetSpaceId: SpaceIdSchema.optional(),
    kind: FederationHandoffKindSchema,
    payload: FederationClaimPayloadSchema,
    ttlMs: z.number().int().min(1_000).max(7 * 86_400_000).default(5 * 60_000),
    deliver: z.boolean().default(true),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!val.targetSpaceId && !val.spaceId && !val.sourceSpaceId) {
      ctx.addIssue({
        code: "custom",
        path: ["targetSpaceId"],
        message: "targetSpaceId (or spaceId) is required",
      });
    }
  });
export type CreateFederationHandoffRequest = z.infer<typeof CreateFederationHandoffRequestSchema>;
export type CreateFederationHandoffRequestInput = z.input<typeof CreateFederationHandoffRequestSchema>;

export const OutboundHandoffDeliveryStatusSchema = z.enum(["signed_only", "delivered", "delivery_failed"]);
export type OutboundHandoffDeliveryStatus = z.infer<typeof OutboundHandoffDeliveryStatusSchema>;

export const OutboundHandoffRecordSchema = z
  .object({
    handoffId: IdSchema,
    peerId: IdSchema,
    peerInstanceId: IdSchema,
    sourceSpaceId: SpaceIdSchema,
    targetSpaceId: SpaceIdSchema,
    kind: FederationHandoffKindSchema,
    sequenceNumber: z.number().int().positive(),
    deliveryStatus: OutboundHandoffDeliveryStatusSchema,
    remoteClaimId: IdSchema.nullable().default(null),
    remoteStatusCode: z.number().int().nullable().default(null),
    createdAtMs: NonNegativeEpochMsSchema,
    envelope: SignedFederationEnvelopeSchema,
  })
  .strict();
export type OutboundHandoffRecord = z.infer<typeof OutboundHandoffRecordSchema>;

// --- 5. Isolated Incoming Claim Queue (peer_asserted, Human Review Gate) ---

export const INCOMING_CLAIM_STATUSES = ["pending_review", "adopted", "rejected", "disputed"] as const;
export const IncomingClaimStatusSchema = z.enum(INCOMING_CLAIM_STATUSES);
export type IncomingClaimStatus = z.infer<typeof IncomingClaimStatusSchema>;

export const IncomingClaimSchema = z
  .object({
    claimId: IdSchema,
    handoffId: IdSchema,
    peerInstanceId: IdSchema,
    targetSpaceId: SpaceIdSchema,
    trustStatus: z.literal("peer_asserted"),
    status: IncomingClaimStatusSchema,
    receivedAtMs: NonNegativeEpochMsSchema,
    reviewedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
    reviewNote: z.string().max(2000).nullable().default(null),
    adoptedNoteId: IdSchema.nullable().default(null),
    envelope: SignedFederationEnvelopeSchema,
  })
  .strict();
export type IncomingClaim = z.infer<typeof IncomingClaimSchema>;

export const IncomingClaimDecisionActionSchema = z.enum(["adopt", "reject", "dispute"]);
export type IncomingClaimDecisionAction = z.infer<typeof IncomingClaimDecisionActionSchema>;

export const IncomingClaimDecisionSchema = z
  .object({
    decision: IncomingClaimDecisionActionSchema,
    reviewNote: z.string().trim().max(2000).optional(),
    targetSpaceId: SpaceIdSchema.optional(),
    noteTitle: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type IncomingClaimDecision = z.infer<typeof IncomingClaimDecisionSchema>;
