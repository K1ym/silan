import { z } from "zod";
import { IdSchema, NonNegativeEpochMsSchema, SpaceIdSchema } from "./common.ts";
import { isForbiddenSurfaceIdentifier } from "./v055-surface-formula.ts";

// ============================================================================
// Silan C-5 Standby Relay Contracts (Finalized in BE-W3-A) & C1 Surface Draft
// Preserves `*DraftSchema` aliases for 100% backward compatibility with G1/FE.
// ============================================================================

/** Standby relay session roles (`C-5`). */
export const RELAY_SESSION_ROLES = ["primary_host", "client", "node_worker"] as const;

export const RelaySessionRoleSchema = z.enum(RELAY_SESSION_ROLES);
export type RelaySessionRole = z.infer<typeof RelaySessionRoleSchema>;

/** Standby relay session states (`C-5`). */
export const RelaySessionStateSchema = z.enum(["active", "replaced"]);
export type RelaySessionState = z.infer<typeof RelaySessionStateSchema>;

/**
 * Single-active `primary_host` takeover control frame (`C-5`, Alma PM-266).
 * Enforces strictly increasing `replacedByFencingToken > fencingToken` whenever `state === "replaced"`,
 * and forbids `autoReconnectStopped === false` once replaced.
 */
export const RelaySessionControlSchema = z
  .object({
    role: RelaySessionRoleSchema,
    state: RelaySessionStateSchema,
    fencingToken: z.number().int().min(1),
    authorityEpoch: z.number().int().min(1),
    replacedByFencingToken: z.number().int().min(1).optional(),
    replacedByDeviceLabel: z.string().trim().min(1).max(160).optional(),
    autoReconnectStopped: z.boolean().optional(),
    sessionId: IdSchema.optional(),
    issuedAtMs: NonNegativeEpochMsSchema.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.state === "replaced") {
      if (v.replacedByFencingToken === undefined || v.replacedByFencingToken <= v.fencingToken) {
        ctx.addIssue({
          code: "custom",
          path: ["replacedByFencingToken"],
          message: "replaced state requires replacedByFencingToken > fencingToken",
        });
      }
      if (v.autoReconnectStopped === false) {
        ctx.addIssue({
          code: "custom",
          path: ["autoReconnectStopped"],
          message: "replaced state must not set autoReconnectStopped to false",
        });
      }
    } else {
      if (v.replacedByFencingToken !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["replacedByFencingToken"],
          message: "active state must not include replacedByFencingToken",
        });
      }
      if (v.replacedByDeviceLabel !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["replacedByDeviceLabel"],
          message: "active state must not include replacedByDeviceLabel",
        });
      }
    }
  });
export type RelaySessionControl = z.infer<typeof RelaySessionControlSchema>;

/** Standby E2EE message type extensions (`C-5`, aligned with `v04-waveD2.ts` `E2eeMsgTypeSchema`). */
export const STANDBY_E2EE_MSG_TYPES = [
  "STANDBY_MESSAGE",
  "STANDBY_STOP",
  "STANDBY_ACK",
] as const;

export const StandbyE2eeMsgTypeSchema = z.enum(STANDBY_E2EE_MSG_TYPES);
export type StandbyE2eeMsgType = z.infer<typeof StandbyE2eeMsgTypeSchema>;

/** Backward-compatible G1 draft aliases (`tests/g1-contracts-freeze.test.ts` & FE-W1/W2). */
export const RelaySessionRoleDraftSchema = RelaySessionRoleSchema;
export type RelaySessionRoleDraft = RelaySessionRole;
export const RelaySessionStateDraftSchema = RelaySessionStateSchema;
export type RelaySessionStateDraft = RelaySessionState;
export const RelaySessionControlDraftSchema = RelaySessionControlSchema;
export type RelaySessionControlDraft = RelaySessionControl;
export const STANDBY_E2EE_MSG_TYPE_DRAFTS = STANDBY_E2EE_MSG_TYPES;
export const StandbyE2eeMsgTypeDraftSchema = StandbyE2eeMsgTypeSchema;
export type StandbyE2eeMsgTypeDraft = StandbyE2eeMsgType;

const SAFE_BINDING_FIELD_RX = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/;
const JS_EXPRESSION_PATTERN_RX = /(?:=>|\b(?:eval|Function|new|return|import|window|globalThis)\b|[;{}()`]|https?:\/\/)/i;

const SafeBindingFieldSchema = z
  .string()
  .trim()
  .regex(SAFE_BINDING_FIELD_RX, "Binding field must be a simple identifier [a-zA-Z_][a-zA-Z0-9_]*")
  .refine((v) => !isForbiddenSurfaceIdentifier(v), "Forbidden identifier in binding field");

const SafeBindingScalarSchema = z.union([
  z
    .string()
    .max(200)
    .refine((v) => !JS_EXPRESSION_PATTERN_RX.test(v), "Arbitrary JavaScript expressions or URLs are forbidden in surface data bindings"),
  z.number().finite(),
  z.boolean(),
  z.null(),
  z
    .array(
      z
        .string()
        .max(128)
        .refine((v) => !JS_EXPRESSION_PATTERN_RX.test(v), "Arbitrary JavaScript expressions or URLs are forbidden in surface data bindings"),
    )
    .max(16),
]);

/**
 * @experimental Declarative read-only local data binding draft for `C1` personal software surfaces.
 * Explicitly prohibits arbitrary JS expressions, remote URLs, and mutation hooks.
 */
export const SurfaceDataBindingDraftSchema = z
  .object({
    source: z.enum([
      "commitments",
      "today_calendar",
      "wiki_stats",
      "space_notes",
      "space_memory_summary",
      "note_table",
    ]),
    readOnly: z.literal(true).default(true),
    allowArbitraryJsExpression: z.literal(false).default(false),
    spaceId: SpaceIdSchema.optional(),
    noteId: IdSchema.optional(),
    limit: z.number().int().min(1).max(100).optional(),
    refreshMode: z.enum(["manual", "on_open", "hourly"]).default("manual"),
    filters: z
      .array(
        z
          .object({
            field: SafeBindingFieldSchema,
            op: z.enum(["eq", "neq", "in", "gte", "lte", "contains"]),
            value: SafeBindingScalarSchema,
          })
          .strict(),
      )
      .max(16)
      .default([]),
    sortBy: z
      .object({
        field: SafeBindingFieldSchema,
        direction: z.enum(["asc", "desc"]).default("asc"),
      })
      .strict()
      .optional(),
  })
  .strict();
/** @experimental */
export type SurfaceDataBindingDraft = z.infer<typeof SurfaceDataBindingDraftSchema>;
