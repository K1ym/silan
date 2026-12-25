import { z } from "zod";
import { IdSchema, NonNegativeEpochMsSchema, SpaceIdSchema } from "./common.ts";
import { isForbiddenSurfaceIdentifier } from "./v055-surface-formula.ts";

// ============================================================================
// Silan G1 Draft Placeholders (`@experimental` — Deferred for BE-W3 / G3–G4 Freeze)
// Reserved type names & draft schemas only; existing `v04-waveD2.ts` and
// `v055-surface.ts` production contracts remain untouched.
// ============================================================================

/**
 * @experimental Reserved for `BE-W3` / `G4` standby relay single-active takeover (`C-5`).
 * Final wire framing will be locked after two-machine live relay integration.
 */
export const RELAY_SESSION_ROLES = ["primary_host", "client", "node_worker"] as const;

/**
 * @experimental Reserved for `BE-W3` / `G4` standby relay session control (`C-5`).
 */
export const RelaySessionRoleDraftSchema = z.enum(RELAY_SESSION_ROLES);
/** @experimental */
export type RelaySessionRoleDraft = z.infer<typeof RelaySessionRoleDraftSchema>;

/**
 * @experimental Reserved for `BE-W3` / `G4` standby relay session state (`C-5`).
 */
export const RelaySessionStateDraftSchema = z.enum(["active", "replaced"]);
/** @experimental */
export type RelaySessionStateDraft = z.infer<typeof RelaySessionStateDraftSchema>;

/**
 * @experimental Draft placeholder for single-active `primary_host` takeover control frame (`C-5`).
 * Enforces strictly increasing `replacedByFencingToken > fencingToken` whenever `state === "replaced"`.
 */
export const RelaySessionControlDraftSchema = z
  .object({
    role: RelaySessionRoleDraftSchema,
    state: RelaySessionStateDraftSchema,
    fencingToken: z.number().int().min(1),
    authorityEpoch: z.number().int().min(1),
    replacedByFencingToken: z.number().int().min(1).optional(),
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
    } else if (v.replacedByFencingToken !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["replacedByFencingToken"],
        message: "active state must not include replacedByFencingToken",
      });
    }
  });
/** @experimental */
export type RelaySessionControlDraft = z.infer<typeof RelaySessionControlDraftSchema>;

/**
 * @experimental Reserved standby E2EE message type extensions (`C-5`).
 * Kept separate from `v04-waveD2.ts` `E2eeMsgTypeSchema` until `BE-W3` live relay wiring
 * so existing exhaustive switches remain unbroken.
 */
export const STANDBY_E2EE_MSG_TYPE_DRAFTS = [
  "STANDBY_MESSAGE",
  "STANDBY_STOP",
  "STANDBY_ACK",
] as const;

/** @experimental */
export const StandbyE2eeMsgTypeDraftSchema = z.enum(STANDBY_E2EE_MSG_TYPE_DRAFTS);
/** @experimental */
export type StandbyE2eeMsgTypeDraft = z.infer<typeof StandbyE2eeMsgTypeDraftSchema>;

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
