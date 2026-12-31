import type {
  CloudConnectProbeResponse,
  CloudConnectStatusResponse,
} from "../../../packages/contracts/src/index.ts";
import { CliUsageError, getStringFlag, hasBoolFlag } from "./argv.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";

async function readStdinText(ctx: CommandContext): Promise<string> {
  if (typeof ctx.deps.stdin === "string") return ctx.deps.stdin;
  if (typeof ctx.deps.stdin === "function") return await ctx.deps.stdin();
  const chunks: Buffer[] = [];
  for await (const ch of process.stdin) {
    chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readClerkTokenInput(ctx: CommandContext): Promise<string | undefined> {
  if (hasBoolFlag(ctx.parsed, "stdin")) {
    const raw = (await readStdinText(ctx)).trim();
    return raw.length > 0 ? raw : undefined;
  }
  const envTok = (ctx.deps.env?.SILAN_CLERK_TOKEN ?? process.env.SILAN_CLERK_TOKEN)?.trim();
  return envTok && envTok.length > 0 ? envTok : undefined;
}

function formatCloudStatus(s: CloudConnectStatusResponse): string {
  const lines = [
    `Silan Connect:  ${s.linked ? "linked" : "not linked (local-only)"}`,
    `Environment ID: ${s.environmentId}`,
    `Label:          ${s.environmentLabel}`,
    `Relay URL:      ${s.relayUrl}`,
    `Clerk Issuer:   ${s.clerkIssuer}`,
    `Cloud User:     ${s.cloudUserId ?? "-"}`,
    `Public URL:     ${s.endpoint?.httpBaseUrl ?? "-"}`,
    `Tunnel Status:  ${s.tunnelStatus} (cloudflared: ${s.tunnelBinaryFound ? "found" : "missing"})`,
  ];
  if (s.lastError) lines.push(`Last Error:     ${s.lastError}`);
  return `${lines.join("\n")}\n`;
}

function formatCloudProbe(p: CloudConnectProbeResponse): string {
  const lines = [
    `Silan Connect Probe: ${p.ok ? "OK" : "DEGRADED"} (${p.latencyMs}ms)`,
    `  Relay (${p.relayUrl}): health=${p.relayHealthy ? "ok" : "fail"} openapi=${p.relayOpenApiReachable ? "ok" : "fail"}`,
    `  Clerk (${p.clerkIssuer}): oidc=${p.clerkOidcReachable ? "ok" : "fail"} jwks=${p.clerkJwksReachable ? "ok" : "fail"}`,
    `  cloudflared: ${p.tunnelBinaryFound ? p.tunnelBinaryPath : "not found"}`,
  ];
  for (const err of p.errors) lines.push(`  Error: ${err}`);
  return `${lines.join("\n")}\n`;
}

/**
 * Handles `silan cloud status|probe|link|unlink|tunnel`.
 * Never accepts Clerk tokens as CLI flags (reads from `--stdin` or `SILAN_CLERK_TOKEN`).
 */
export async function handleCloudCommand(
  ctx: CommandContext,
  rest: readonly string[],
): Promise<CommandOutput> {
  const sub = rest[0] ?? "status";
  const client = ctx.getClient();

  if (sub === "status") {
    const data = await client.requestJson<CloudConnectStatusResponse>("GET", "/api/cloud-connect/status");
    return { data, text: formatCloudStatus(data) };
  }

  if (sub === "probe") {
    const relayUrl = getStringFlag(ctx.parsed, "relay-url");
    const clerkIssuer = getStringFlag(ctx.parsed, "clerk-issuer");
    const data = await client.requestJson<CloudConnectProbeResponse>("POST", "/api/cloud-connect/probe", {
      ...(relayUrl ? { relayUrl } : {}),
      ...(clerkIssuer ? { clerkIssuer } : {}),
    });
    return { data, text: formatCloudProbe(data) };
  }

  if (sub === "link") {
    const clerkToken = await readClerkTokenInput(ctx);
    const flowId = getStringFlag(ctx.parsed, "flow-id");
    if (!clerkToken && !flowId) {
      throw new CliUsageError(
        "MissingClerkToken: pipe Clerk token via --stdin, set SILAN_CLERK_TOKEN, or pass --flow-id <id>",
      );
    }
    const relayUrl = getStringFlag(ctx.parsed, "relay-url");
    const clerkIssuer = getStringFlag(ctx.parsed, "clerk-issuer");
    const environmentLabel = getStringFlag(ctx.parsed, "label");
    const startTunnel = !hasBoolFlag(ctx.parsed, "no-tunnel");
    const data = await client.requestJson<CloudConnectStatusResponse>("POST", "/api/cloud-connect/link", {
      ...(clerkToken ? { clerkToken } : {}),
      ...(flowId ? { deviceAuthFlowId: flowId } : {}),
      ...(relayUrl ? { relayUrl } : {}),
      ...(clerkIssuer ? { clerkIssuer } : {}),
      ...(environmentLabel ? { environmentLabel } : {}),
      startTunnel,
    });
    return { data, text: formatCloudStatus(data) };
  }

  if (sub === "unlink") {
    const clerkToken = await readClerkTokenInput(ctx);
    const localOnly = hasBoolFlag(ctx.parsed, "local-only");
    const data = await client.requestJson<CloudConnectStatusResponse>("DELETE", "/api/cloud-connect/link", {
      ...(clerkToken ? { clerkToken } : {}),
      ...(localOnly ? { localOnly: true } : {}),
    });
    return { data, text: formatCloudStatus(data) };
  }

  if (sub === "tunnel") {
    const action = rest[1];
    if (action !== "start" && action !== "stop") {
      throw new CliUsageError("Usage: silan cloud tunnel start|stop");
    }
    const data = await client.requestJson<CloudConnectStatusResponse>(
      "POST",
      `/api/cloud-connect/tunnel/${action}`,
      {},
    );
    return { data, text: formatCloudStatus(data) };
  }

  throw new CliUsageError("Usage: silan cloud status|probe|link|unlink|tunnel [start|stop]");
}
