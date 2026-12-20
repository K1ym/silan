import { z } from "zod";
import {
  CompartmentIdSchema,
  IdSchema,
  NonNegativeEpochMsSchema,
  SpaceIdSchema,
} from "./common.ts";
import { MemoryLayerSchema } from "./cognition.ts";

export const MCP_MEMORY_SCOPES = [
  "memory:read",
  "notes:read",
  "synthesis:read",
  "commitments:read",
  "memory:propose",
] as const;

export const McpMemoryScopeSchema = z.enum(MCP_MEMORY_SCOPES);
export type McpMemoryScope = z.infer<typeof McpMemoryScopeSchema>;

export const DEFAULT_MCP_MEMORY_READ_SCOPES: McpMemoryScope[] = [
  "memory:read",
  "notes:read",
  "synthesis:read",
  "commitments:read",
];

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export function isLoopbackRedirectUri(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (!LOOPBACK_HOSTS.has(u.hostname.toLowerCase())) return false;
  if (u.username || u.password || u.hash) return false;
  return true;
}

export const LoopbackRedirectUriSchema = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine(isLoopbackRedirectUri, "redirectUri must be a loopback http(s) URL without credentials or fragments");

export const McpMemoryClientStatusSchema = z.enum(["active", "revoked"]);
export type McpMemoryClientStatus = z.infer<typeof McpMemoryClientStatusSchema>;

/** Redacted public view of an External Memory MCP client (NEVER exposes plaintext token or token hash). */
export const McpMemoryClientSchema = z
  .object({
    id: IdSchema,
    name: z.string().trim().min(1).max(120),
    allowedSpaceIds: z.array(SpaceIdSchema).max(32),
    scopes: z.array(McpMemoryScopeSchema).min(1).max(5),
    allowPropose: z.boolean().default(false),
    redirectUris: z.array(LoopbackRedirectUriSchema).max(8).default([]),
    tokenPrefix: z.string().min(4).max(24),
    status: McpMemoryClientStatusSchema,
    createdAtMs: NonNegativeEpochMsSchema,
    revokedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
    lastUsedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
  })
  .strict();
export type McpMemoryClient = z.infer<typeof McpMemoryClientSchema>;

export const CreateMcpMemoryClientInputSchema = z
  .object({
    id: IdSchema.optional(),
    name: z.string().trim().min(1).max(120),
    allowedSpaceIds: z.array(SpaceIdSchema).min(1).max(32),
    scopes: z.array(McpMemoryScopeSchema).min(1).max(5).default(DEFAULT_MCP_MEMORY_READ_SCOPES),
    allowPropose: z.boolean().default(false),
    redirectUris: z.array(LoopbackRedirectUriSchema).max(8).default([]),
  })
  .strict();
export type CreateMcpMemoryClientInput = z.infer<typeof CreateMcpMemoryClientInputSchema>;

export const UpdateMcpMemoryClientInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    allowedSpaceIds: z.array(SpaceIdSchema).max(32).optional(),
    scopes: z.array(McpMemoryScopeSchema).min(1).max(5).optional(),
    allowPropose: z.boolean().optional(),
    redirectUris: z.array(LoopbackRedirectUriSchema).max(8).optional(),
  })
  .strict();
export type UpdateMcpMemoryClientInput = z.infer<typeof UpdateMcpMemoryClientInputSchema>;

export const ExternalProposalStatusSchema = z.enum(["pending", "approved", "rejected"]);
export type ExternalProposalStatus = z.infer<typeof ExternalProposalStatusSchema>;

/** Isolated external memory proposal staged in `memory_external_proposals` (requires explicit human 待确认). */
export const MemoryExternalProposalSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    clientId: IdSchema,
    title: z.string().trim().min(1).max(240),
    content: z.string().trim().min(1).max(8000),
    evidenceQuote: z.string().trim().min(1).max(2000),
    sourceRef: z.string().trim().max(500).nullable().default(null),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
    layer: MemoryLayerSchema.default("L2"),
    status: ExternalProposalStatusSchema,
    linkedConflictIds: z.array(IdSchema).max(32).default([]),
    approvedMemoryId: IdSchema.nullable().default(null),
    createdAtMs: NonNegativeEpochMsSchema,
    resolvedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
    resolvedBy: z.string().max(128).nullable().default(null),
  })
  .strict();
export type MemoryExternalProposal = z.infer<typeof MemoryExternalProposalSchema>;

export const CreateExternalMemoryProposalInputSchema = z
  .object({
    spaceId: SpaceIdSchema,
    title: z.string().trim().min(1).max(240),
    content: z.string().trim().min(1).max(8000),
    evidenceQuote: z.string().trim().min(1).max(2000),
    sourceRef: z.string().trim().min(1).max(500).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
    layer: MemoryLayerSchema.default("L2"),
  })
  .strict();
export type CreateExternalMemoryProposalInput = z.infer<typeof CreateExternalMemoryProposalInputSchema>;

export const ResolveExternalMemoryProposalInputSchema = z
  .object({
    decision: z.enum(["approve", "reject"]),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();
export type ResolveExternalMemoryProposalInput = z.infer<typeof ResolveExternalMemoryProposalInputSchema>;
