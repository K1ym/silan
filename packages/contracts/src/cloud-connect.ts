import { z } from "zod";

export const DEFAULT_CLOUD_RELAY_URL = "https://relay.silan.io";
export const DEFAULT_CLOUD_CLERK_ISSUER = "https://clerk.silan.io";
export const DEFAULT_CLOUD_APP_ORIGIN = "https://app.silan.io";

export const CloudConnectProviderKindSchema = z.enum([
  "manual",
  "cloudflare_tunnel",
  "t3_relay",
]);
export type CloudConnectProviderKind = z.infer<typeof CloudConnectProviderKindSchema>;

export const CloudConnectManagedEndpointSchema = z
  .object({
    httpBaseUrl: z.string().url(),
    wsBaseUrl: z.string().min(1),
    providerKind: CloudConnectProviderKindSchema,
  })
  .strict();
export type CloudConnectManagedEndpoint = z.infer<typeof CloudConnectManagedEndpointSchema>;

export const CloudConnectTunnelStateSchema = z.enum([
  "stopped",
  "starting",
  "running",
  "error",
]);
export type CloudConnectTunnelState = z.infer<typeof CloudConnectTunnelStateSchema>;

export const CloudConnectStatusResponseSchema = z
  .object({
    linked: z.boolean(),
    relayUrl: z.string().min(1),
    clerkIssuer: z.string().min(1),
    clerkClientIdConfigured: z.boolean(),
    environmentId: z.string().min(1),
    environmentLabel: z.string().min(1),
    environmentPublicKeyPem: z.string().min(1),
    cloudUserId: z.string().nullable(),
    endpoint: CloudConnectManagedEndpointSchema.nullable(),
    tunnelStatus: CloudConnectTunnelStateSchema,
    tunnelId: z.string().nullable(),
    tunnelName: z.string().nullable(),
    tunnelBinaryFound: z.boolean(),
    lastCheckedAtMs: z.number().int().nullable(),
    lastError: z.string().nullable(),
    allowedCloudOrigins: z.array(z.string()),
    pendingDeviceAuthFlowId: z.string().nullable(),
    hasAuthorizedDeviceToken: z.boolean(),
  })
  .strict();
export type CloudConnectStatusResponse = z.infer<typeof CloudConnectStatusResponseSchema>;

export const CloudConnectProbeRequestSchema = z
  .object({
    relayUrl: z.string().url().optional(),
    clerkIssuer: z.string().url().optional(),
  })
  .strict();
export type CloudConnectProbeRequest = z.infer<typeof CloudConnectProbeRequestSchema>;

export const CloudConnectProbeResponseSchema = z
  .object({
    ok: z.boolean(),
    relayUrl: z.string().min(1),
    relayHealthy: z.boolean(),
    relayOpenApiReachable: z.boolean(),
    clerkIssuer: z.string().min(1),
    clerkOidcReachable: z.boolean(),
    clerkJwksReachable: z.boolean(),
    tunnelBinaryFound: z.boolean(),
    tunnelBinaryPath: z.string().nullable(),
    latencyMs: z.number().int().nonnegative(),
    checkedAtMs: z.number().int(),
    errors: z.array(z.string()),
  })
  .strict();
export type CloudConnectProbeResponse = z.infer<typeof CloudConnectProbeResponseSchema>;

export const CloudConnectDeviceAuthStartRequestSchema = z
  .object({
    clerkIssuer: z.string().url().optional(),
    clientId: z.string().min(1).max(256).optional(),
    scope: z.string().min(1).max(256).optional(),
  })
  .strict();
export type CloudConnectDeviceAuthStartRequest = z.infer<typeof CloudConnectDeviceAuthStartRequestSchema>;

export const CloudConnectDeviceAuthStartResponseSchema = z
  .object({
    flowId: z.string().min(1),
    userCode: z.string().min(1),
    verificationUri: z.string().url(),
    verificationUriComplete: z.string().url().nullable(),
    expiresAtMs: z.number().int(),
    intervalSec: z.number().int().positive(),
  })
  .strict();
export type CloudConnectDeviceAuthStartResponse = z.infer<typeof CloudConnectDeviceAuthStartResponseSchema>;

export const CloudConnectDeviceAuthPollRequestSchema = z
  .object({
    flowId: z.string().min(1).max(128),
  })
  .strict();
export type CloudConnectDeviceAuthPollRequest = z.infer<typeof CloudConnectDeviceAuthPollRequestSchema>;

export const CloudConnectDeviceAuthPollResponseSchema = z
  .object({
    flowId: z.string().min(1),
    status: z.enum(["pending", "slow_down", "authorized", "expired", "denied"]),
    readyToLink: z.boolean(),
    error: z.string().nullable(),
  })
  .strict();
export type CloudConnectDeviceAuthPollResponse = z.infer<typeof CloudConnectDeviceAuthPollResponseSchema>;

export const CloudConnectLinkRequestSchema = z
  .object({
    clerkToken: z.string().min(1).max(8192).optional(),
    deviceAuthFlowId: z.string().min(1).max(128).optional(),
    relayUrl: z.string().url().optional(),
    clerkIssuer: z.string().url().optional(),
    environmentLabel: z.string().min(1).max(120).optional(),
    managedTunnelsEnabled: z.boolean().optional(),
    notificationsEnabled: z.boolean().optional(),
    liveActivitiesEnabled: z.boolean().optional(),
    deviceId: z.string().min(1).max(128).optional(),
    startTunnel: z.boolean().optional(),
    manualEndpoint: CloudConnectManagedEndpointSchema.optional(),
  })
  .strict();
export type CloudConnectLinkRequest = z.infer<typeof CloudConnectLinkRequestSchema>;

export const CloudConnectUnlinkRequestSchema = z
  .object({
    clerkToken: z.string().min(1).max(8192).optional(),
    deviceAuthFlowId: z.string().min(1).max(128).optional(),
    localOnly: z.boolean().optional(),
  })
  .strict();
export type CloudConnectUnlinkRequest = z.infer<typeof CloudConnectUnlinkRequestSchema>;

export const CloudConnectEnvironmentSummarySchema = z
  .object({
    environmentId: z.string().min(1),
    label: z.string().min(1),
    endpoint: CloudConnectManagedEndpointSchema,
    linkedAt: z.string().min(1),
  })
  .strict();
export type CloudConnectEnvironmentSummary = z.infer<typeof CloudConnectEnvironmentSummarySchema>;

export const CloudConnectEnvironmentsResponseSchema = z
  .object({
    relayUrl: z.string().min(1),
    environments: z.array(CloudConnectEnvironmentSummarySchema),
  })
  .strict();
export type CloudConnectEnvironmentsResponse = z.infer<typeof CloudConnectEnvironmentsResponseSchema>;

export const AuthMethodsResponseSchema = z
  .object({
    localToken: z.literal(true),
    cloudConnect: z
      .object({
        available: z.boolean(),
        linked: z.boolean(),
        cloudAppUrl: z.string().url(),
        relayUrl: z.string().url(),
      })
      .strict(),
  })
  .strict();
export type AuthMethodsResponse = z.infer<typeof AuthMethodsResponseSchema>;
