import { z } from "zod";
import {
  IdSchema,
  NonNegativeEpochMsSchema,
  Sha256HexSchema,
  SpaceIdSchema,
} from "./common.ts";
import { BotCapPresetSchema, BotIdSchema, LifecycleStateSchema } from "./v04-bots.ts";

// ============================================================================
// v0.4 Wave C2 Contracts — Zero-IPC Managed Browser Port & 1-Click MCP Connectors
// ============================================================================

/**
 * Carbon High R2 Advisory: max 95 chars so `mcp_oauth_client_secret.<connectorId>` (24 + 95 = 119)
 * ALWAYS fits `SafeNameSchema`'s 128-char limit with zero colons or unsafe chars.
 */
export const McpConnectorIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(95)
  .regex(/^[A-Za-z0-9._-]{1,95}$/, "Connector ID must be 1..95 chars matching [A-Za-z0-9._-]");
export type McpConnectorId = z.infer<typeof McpConnectorIdSchema>;

export const McpTransportSchema = z.enum(["stdio", "streamable_http"]);
export type McpTransport = z.infer<typeof McpTransportSchema>;

export const McpTrustTierSchema = z.enum(["builtin_verified", "third_party"]);
export type McpTrustTier = z.infer<typeof McpTrustTierSchema>;

export const McpToolPolicySchema = z.enum(["read_only", "confirm_writes", "allowlist"]);
export type McpToolPolicy = z.infer<typeof McpToolPolicySchema>;

export const McpConnectorLifecycleSchema = z.enum(["active", "paused", "archived"]);
export type McpConnectorLifecycle = z.infer<typeof McpConnectorLifecycleSchema>;

/** Non-secret OAuth 2.1 PKCE client metadata (tokens & client_secret live ONLY in Space Vault). */
export const McpOAuthMetadataSchema = z
  .object({
    clientId: z.string().trim().min(1).max(256).optional(),
    scopes: z.array(z.string().trim().min(1).max(128)).max(32).default([]),
    redirectUri: z.string().trim().min(1).max(1024).optional(),
    authorizationServerUrl: z.string().trim().min(1).max(1024).optional(),
    resourceMetadataUrl: z.string().trim().min(1).max(1024).optional(),
    tokenEndpointAuthMethod: z.enum(["none", "client_secret_basic", "client_secret_post"]).optional(),
  })
  .strict();
export type McpOAuthMetadata = z.infer<typeof McpOAuthMetadataSchema>;

export const McpConnectorConfigSchema = z
  .object({
    id: McpConnectorIdSchema,
    registryServerName: z.string().trim().min(1).max(256).nullable().default(null),
    label: z.string().trim().min(1).max(160),
    description: z.string().max(2000).nullable().default(null),
    transport: McpTransportSchema,
    command: z.string().trim().min(1).max(512).nullable().default(null),
    args: z.array(z.string().max(1024)).max(64).default([]),
    endpointUrl: z.string().trim().min(1).max(2048).nullable().default(null),
    oauthConfig: McpOAuthMetadataSchema.nullable().default(null),
    envSecretRefs: z.record(z.string().trim().min(1).max(128), z.string().trim().min(1).max(128)).default({}),
    allowedSpaceIds: z.array(SpaceIdSchema).max(64).default([]),
    trustTier: McpTrustTierSchema.default("third_party"),
    toolPolicy: McpToolPolicySchema.default("confirm_writes"),
    allowedTools: z.array(z.string().trim().min(1).max(160)).max(128).default([]),
    lifecycleState: McpConnectorLifecycleSchema.default("active"),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type McpConnectorConfig = z.infer<typeof McpConnectorConfigSchema>;

export const CreateMcpConnectorBodySchema = z
  .object({
    id: McpConnectorIdSchema,
    registryServerName: z.string().trim().min(1).max(256).nullable().optional(),
    label: z.string().trim().min(1).max(160),
    description: z.string().max(2000).nullable().optional(),
    transport: McpTransportSchema,
    command: z.string().trim().min(1).max(512).nullable().optional(),
    args: z.array(z.string().max(1024)).max(64).default([]),
    endpointUrl: z.string().trim().min(1).max(2048).nullable().optional(),
    oauthConfig: McpOAuthMetadataSchema.nullable().optional(),
    envSecretRefs: z.record(z.string().trim().min(1).max(128), z.string().trim().min(1).max(128)).default({}),
    allowedSpaceIds: z.array(SpaceIdSchema).max(64).default([]),
    trustTier: McpTrustTierSchema.default("third_party"),
    toolPolicy: McpToolPolicySchema.default("confirm_writes"),
    allowedTools: z.array(z.string().trim().min(1).max(160)).max(128).default([]),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.transport === "stdio" && !val.command) {
      ctx.addIssue({ code: "custom", path: ["command"], message: "stdio transport requires command" });
    }
    if (val.transport === "streamable_http" && !val.endpointUrl) {
      ctx.addIssue({ code: "custom", path: ["endpointUrl"], message: "streamable_http transport requires endpointUrl" });
    }
  });
export type CreateMcpConnectorBody = z.infer<typeof CreateMcpConnectorBodySchema>;

export const UpdateMcpConnectorBodySchema = z
  .object({
    label: z.string().trim().min(1).max(160).optional(),
    description: z.string().max(2000).nullable().optional(),
    command: z.string().trim().min(1).max(512).nullable().optional(),
    args: z.array(z.string().max(1024)).max(64).optional(),
    endpointUrl: z.string().trim().min(1).max(2048).nullable().optional(),
    oauthConfig: McpOAuthMetadataSchema.nullable().optional(),
    envSecretRefs: z.record(z.string().trim().min(1).max(128), z.string().trim().min(1).max(128)).optional(),
    allowedSpaceIds: z.array(SpaceIdSchema).max(64).optional(),
    trustTier: McpTrustTierSchema.optional(),
    toolPolicy: McpToolPolicySchema.optional(),
    allowedTools: z.array(z.string().trim().min(1).max(160)).max(128).optional(),
    lifecycleState: McpConnectorLifecycleSchema.optional(),
  })
  .strict();
export type UpdateMcpConnectorBody = z.infer<typeof UpdateMcpConnectorBodySchema>;

/** `modelcontextprotocol/registry` `server.json`-compatible catalog descriptor (domain-neutral). */
export const McpCatalogEntrySchema = z
  .object({
    name: z.string().trim().min(1).max(256),
    suggestedId: McpConnectorIdSchema,
    title: z.string().trim().min(1).max(160),
    description: z.string().trim().min(1).max(2000),
    version: z.string().trim().min(1).max(64),
    category: z.string().trim().min(1).max(64),
    transport: McpTransportSchema,
    trustTier: McpTrustTierSchema,
    requiresOAuth: z.boolean().default(false),
    suggestedToolPolicy: McpToolPolicySchema.default("confirm_writes"),
    remotes: z
      .array(
        z
          .object({
            type: z.string().trim().min(1).max(64),
            url: z.string().trim().min(1).max(2048),
          })
          .strict(),
      )
      .max(8)
      .default([]),
    packages: z
      .array(
        z
          .object({
            registryType: z.string().trim().min(1).max(64),
            identifier: z.string().trim().min(1).max(256),
            transportType: z.string().trim().min(1).max(64),
          })
          .strict(),
      )
      .max(8)
      .default([]),
    source: z.enum(["offline_curated", "remote_registry"]).default("offline_curated"),
  })
  .strict();
export type McpCatalogEntry = z.infer<typeof McpCatalogEntrySchema>;

export const McpConnectBodySchema = z
  .object({
    spaceId: SpaceIdSchema,
    localAllowlist: z.array(z.string().trim().min(1).max(512)).max(16).optional(),
  })
  .strict();
export type McpConnectBody = z.infer<typeof McpConnectBodySchema>;

export const McpOAuthStartBodySchema = z
  .object({
    spaceId: SpaceIdSchema,
    redirectUri: z.string().trim().min(1).max(1024).optional(),
    scope: z.string().trim().min(1).max(512).optional(),
    localAllowlist: z.array(z.string().trim().min(1).max(512)).max(16).optional(),
  })
  .strict();
export type McpOAuthStartBody = z.infer<typeof McpOAuthStartBodySchema>;

export const McpOAuthCallbackBodySchema = z
  .object({
    spaceId: SpaceIdSchema,
    code: z.string().trim().min(1).max(2048),
    state: z.string().trim().min(1).max(512),
    localAllowlist: z.array(z.string().trim().min(1).max(512)).max(16).optional(),
  })
  .strict();
export type McpOAuthCallbackBody = z.infer<typeof McpOAuthCallbackBodySchema>;

export const McpInvokeBodySchema = z
  .object({
    toolName: z.string().trim().min(1).max(160),
    arguments: z.record(z.string(), z.unknown()).default({}),
    botId: BotIdSchema.optional(),
    capCeiling: BotCapPresetSchema.optional(),
  })
  .strict();
export type McpInvokeBody = z.infer<typeof McpInvokeBodySchema>;

export const McpDispatchBodySchema = z
  .object({
    effectId: IdSchema,
    arguments: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type McpDispatchBody = z.infer<typeof McpDispatchBodySchema>;

// ============================================================================
// Managed Browser Contracts & 5-Dimension Anti-Tamper DOM Witness
// ============================================================================

export const BrowserActionRiskSchema = z.enum(["pure_read", "reversible", "irreversible"]);
export type BrowserActionRisk = z.infer<typeof BrowserActionRiskSchema>;

export const DomWitnessFieldSchema = z
  .object({
    key: z.string().trim().min(1).max(160),
    value: z.string().max(1000),
    sensitiveMasked: z.boolean().default(false),
  })
  .strict();
export type DomWitnessField = z.infer<typeof DomWitnessFieldSchema>;

export const DomWitnessSchema = z
  .object({
    canonicalUrl: z.string().trim().min(1).max(2048),
    ariaRole: z.string().max(128),
    accessibleName: z.string().max(512),
    locatorSignature: z.string().max(512),
    formAction: z.string().max(2048),
    formMethod: z.string().max(32),
    maskedFields: z.array(DomWitnessFieldSchema).max(64).default([]),
    controlCropSha256: Sha256HexSchema,
    topHitSignature: z.string().max(512),
    domWitnessSha256: Sha256HexSchema,
  })
  .strict();
export type DomWitness = z.infer<typeof DomWitnessSchema>;

export const BrowserSessionCreateBodySchema = z
  .object({
    localAllowlist: z.array(z.string().trim().min(1).max(512)).max(16).default([]),
    viewport: z
      .object({
        width: z.number().int().min(320).max(3840).default(1280),
        height: z.number().int().min(240).max(2160).default(720),
      })
      .strict()
      .optional(),
    botId: BotIdSchema.optional(),
  })
  .strict();
export type BrowserSessionCreateBody = z.infer<typeof BrowserSessionCreateBodySchema>;

export const BrowserActionKindSchema = z.enum([
  "navigate",
  "snapshot",
  "screenshot",
  "scroll",
  "wait_for",
  "get_text",
  "list_tabs",
  "close_tab",
  "click",
  "fill",
  "type",
  "select_option",
  "hover",
  "press_key",
  "file_upload",
]);
export type BrowserActionKind = z.infer<typeof BrowserActionKindSchema>;

export const BrowserActionBodySchema = z
  .object({
    sessionId: IdSchema,
    action: BrowserActionKindSchema,
    url: z.string().trim().min(1).max(2048).optional(),
    selector: z.string().trim().min(1).max(512).optional(),
    ref: z.string().trim().min(1).max(256).optional(),
    elementLabel: z.string().trim().min(1).max(512).optional(),
    text: z.string().max(20_000).optional(),
    secretRef: z.string().trim().min(1).max(128).optional(),
    key: z.string().min(1).max(64).refine((v) => v === " " || v.trim().length > 0, "key must be non-empty").optional(),
    values: z.array(z.string().max(512)).max(32).optional(),
    paths: z.array(z.string().trim().min(1).max(1024)).max(16).optional(),
    submit: z.boolean().optional(),
    deltaY: z.number().int().min(-10000).max(10000).optional(),
    waitMs: z.number().int().min(0).max(30_000).optional(),
    waitText: z.string().max(512).optional(),
    fullPage: z.boolean().optional(),
    botId: BotIdSchema.optional(),
    capCeiling: BotCapPresetSchema.optional(),
  })
  .strict();
export type BrowserActionBody = z.infer<typeof BrowserActionBodySchema>;

export const BrowserDispatchBodySchema = z
  .object({
    effectId: IdSchema,
    sessionId: IdSchema,
  })
  .strict();
export type BrowserDispatchBody = z.infer<typeof BrowserDispatchBodySchema>;

export const BrowserSessionLifecycleSchema = LifecycleStateSchema;
