import { z } from "zod";
import { IdSchema, NonNegativeEpochMsSchema, SpaceIdSchema } from "./common.ts";
import { ImeScopeSchema } from "./ime.ts";
import { LifecycleStateSchema } from "./v04-bots.ts";
import { NodeTransportModeSchema } from "./v04-waveD2.ts";

// ============================================================================
// Read-Only Privacy Device & Compute Node Authorization Inventory (Browser-Safe)
// ============================================================================

export const PRIVACY_DEVICE_ROLES = ["ime_session", "compute_node"] as const;
export const PrivacyDeviceRoleSchema = z.enum(PRIVACY_DEVICE_ROLES);
export type PrivacyDeviceRole = z.infer<typeof PrivacyDeviceRoleSchema>;

/**
 * Authorization state strictly separated from live online/connectivity evidence.
 * An authorization being `"active"` MUST NOT be interpreted as the device being online.
 */
export const PRIVACY_DEVICE_AUTHORIZATION_STATUSES = [
  "active",
  "revoked",
  "expired",
  "inactive",
] as const;
export const PrivacyDeviceAuthorizationStatusSchema = z.enum(PRIVACY_DEVICE_AUTHORIZATION_STATUSES);
export type PrivacyDeviceAuthorizationStatus = z.infer<typeof PrivacyDeviceAuthorizationStatusSchema>;

/**
 * Reliable live connection evidence observed by the primary daemon (never inferred from authorization status):
 * - `direct_ws_connected`: verified active `/ws/nodes` WebSocket currently open to the primary daemon.
 * - `not_connected`: no open direct `/ws/nodes` WebSocket right now (does NOT confirm remote power-off or remote stop).
 * - `unobservable`: transport is stateless HTTP (IME DPoP) or asynchronous blind relay (`standby_relay`);
 *   live online reachability cannot be reliably observed by the primary daemon.
 */
export const PRIVACY_DEVICE_LIVE_CONNECTION_STATES = [
  "direct_ws_connected",
  "not_connected",
  "unobservable",
] as const;
export const PrivacyDeviceLiveConnectionStateSchema = z.enum(PRIVACY_DEVICE_LIVE_CONNECTION_STATES);
export type PrivacyDeviceLiveConnectionState = z.infer<typeof PrivacyDeviceLiveConnectionStateSchema>;

export const PRIVACY_DEVICE_LAST_ACTIVITY_SOURCES = [
  "ime_session_last_seen",
  "node_last_heartbeat",
] as const;
export const PrivacyDeviceLastActivitySourceSchema = z.enum(PRIVACY_DEVICE_LAST_ACTIVITY_SOURCES);
export type PrivacyDeviceLastActivitySource = z.infer<typeof PrivacyDeviceLastActivitySourceSchema>;

export const PrivacyDeviceVisibleSpaceSchema = z
  .object({
    spaceId: SpaceIdSchema,
    spaceName: z.string().trim().min(1).max(160),
    lifecycleState: LifecycleStateSchema,
  })
  .strict();
export type PrivacyDeviceVisibleSpace = z.infer<typeof PrivacyDeviceVisibleSpaceSchema>;

/**
 * Entries are always keyed by source role and original source ID; same-label entries are never
 * correlated or merged into an inferred physical device.
 */
export const PrivacyDeviceIdentityCorrelationSchema = z.literal("separate_by_role_and_source_id");
export type PrivacyDeviceIdentityCorrelation = z.infer<typeof PrivacyDeviceIdentityCorrelationSchema>;

const PrivacyDeviceEntryKeySchema = z
  .string()
  .trim()
  .min(3)
  .max(160);

const PrivacyDeviceBaseSchema = z.object({
  /** Stable composite key `<role>:<sourceId>` ensuring distinct identity even for identical labels. */
  entryKey: PrivacyDeviceEntryKeySchema,
  /** Original source identifier (`deviceId` for IME sessions, `node.id` for compute nodes). */
  sourceId: IdSchema,
  /** User-facing label; NEVER used for physical device correlation or aggregate revocation. */
  label: z.string().trim().min(1).max(160),
  createdAtMs: NonNegativeEpochMsSchema,
  /** Persisted revocation timestamp when recorded by the backing store; null when unrevoked or not persisted. */
  revokedAtMs: NonNegativeEpochMsSchema.nullable(),
});

export const PrivacyImeDeviceEntrySchema = PrivacyDeviceBaseSchema.extend({
  role: z.literal("ime_session"),
  authorizationStatus: z.enum(["active", "revoked", "expired"]),
  visibleScope: z
    .object({
      /** Live non-forgotten spaces currently authorized for this session; empty when revoked or expired. */
      spaces: z.array(PrivacyDeviceVisibleSpaceSchema).max(32),
      /** Active narrow IME capability scopes; empty when revoked or expired. */
      scopes: z.array(ImeScopeSchema).max(3),
      /** True iff this active session can query non-sensitive global memory via `ime:assist`. */
      globalAssistMemory: z.boolean(),
    })
    .strict(),
  connectivity: z
    .object({
      /** IME sessions use stateless HTTP + DPoP; live online presence is not directly observable. */
      liveConnectionState: z.literal("unobservable"),
      lastActivityAtMs: NonNegativeEpochMsSchema,
      lastActivitySource: z.literal("ime_session_last_seen"),
    })
    .strict(),
  /** IME sessions do not hold compute task leases. */
  activeLeaseCount: z.null(),
})
  .strict()
  .superRefine((val, ctx) => {
    if (val.entryKey !== `ime_session:${val.sourceId}`) {
      ctx.addIssue({
        code: "custom",
        path: ["entryKey"],
        message: "entryKey must match 'ime_session:<sourceId>'",
      });
    }
  });
export type PrivacyImeDeviceEntry = z.infer<typeof PrivacyImeDeviceEntrySchema>;

export const PrivacyComputeNodeEntrySchema = PrivacyDeviceBaseSchema.extend({
  role: z.literal("compute_node"),
  authorizationStatus: z.enum(["active", "revoked", "inactive"]),
  visibleScope: z
    .object({
      /** Live non-forgotten spaces currently authorized for this compute node; empty when revoked or inactive. */
      spaces: z.array(PrivacyDeviceVisibleSpaceSchema).max(64),
      /** Effective maximum effect class ceiling while authorized; null when revoked or inactive. */
      maxEffectClass: z.enum(["pure_read", "reversible"]).nullable(),
      maxRuntimeMs: z.number().int().positive().nullable(),
      maxCostUsdPerTask: z.number().finite().positive().nullable(),
    })
    .strict(),
  connectivity: z
    .object({
      transportMode: NodeTransportModeSchema,
      liveConnectionState: PrivacyDeviceLiveConnectionStateSchema,
      lastActivityAtMs: NonNegativeEpochMsSchema.nullable(),
      lastActivitySource: z.literal("node_last_heartbeat").nullable(),
    })
    .strict(),
  /** Count of currently valid, unexpired, non-shredded active task leases (`leased`/`running`) for this node. */
  activeLeaseCount: z.number().int().nonnegative(),
})
  .strict()
  .superRefine((val, ctx) => {
    if (val.entryKey !== `compute_node:${val.sourceId}`) {
      ctx.addIssue({
        code: "custom",
        path: ["entryKey"],
        message: "entryKey must match 'compute_node:<sourceId>'",
      });
    }
    if ((val.connectivity.lastActivityAtMs === null) !== (val.connectivity.lastActivitySource === null)) {
      ctx.addIssue({
        code: "custom",
        path: ["connectivity"],
        message: "lastActivityAtMs and lastActivitySource must both be null or both be set",
      });
    }
  });
export type PrivacyComputeNodeEntry = z.infer<typeof PrivacyComputeNodeEntrySchema>;

export const PrivacyDeviceEntrySchema = z.discriminatedUnion("role", [
  PrivacyImeDeviceEntrySchema,
  PrivacyComputeNodeEntrySchema,
]);
export type PrivacyDeviceEntry = z.infer<typeof PrivacyDeviceEntrySchema>;

export const PrivacyDevicesSummarySchema = z
  .object({
    totalCount: z.number().int().nonnegative(),
    imeSessionCount: z.number().int().nonnegative(),
    activeImeSessionCount: z.number().int().nonnegative(),
    computeNodeCount: z.number().int().nonnegative(),
    activeComputeNodeCount: z.number().int().nonnegative(),
    directConnectedComputeNodeCount: z.number().int().nonnegative(),
    activeLeaseCount: z.number().int().nonnegative(),
  })
  .strict();
export type PrivacyDevicesSummary = z.infer<typeof PrivacyDevicesSummarySchema>;

export const PrivacyDevicesResponseSchema = z
  .object({
    observedAtMs: NonNegativeEpochMsSchema,
    includeRevoked: z.boolean(),
    identityCorrelation: PrivacyDeviceIdentityCorrelationSchema,
    summary: PrivacyDevicesSummarySchema,
    devices: z.array(PrivacyDeviceEntrySchema),
  })
  .strict();
export type PrivacyDevicesResponse = z.infer<typeof PrivacyDevicesResponseSchema>;
