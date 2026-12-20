import fs from "node:fs";
import readline from "node:readline";
import { DEFAULT_MCP_MEMORY_READ_SCOPES, MCP_MEMORY_SCOPES, type McpMemoryScope } from "../../../packages/contracts/src/index.ts";
import { CliUsageError, getMultiFlag, getStringFlag, hasBoolFlag } from "./argv.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import { formatTable } from "./format.ts";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

function assertLoopbackDaemonUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new CliUsageError(`InvalidUrl: '${rawUrl}'`);
  }
  const bare = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!LOOPBACK_HOSTS.has(bare)) {
    throw new CliUsageError(`NonLoopbackMcpDenied: 'silan mcp-memory serve' may only target loopback daemon URL (got '${parsed.hostname}')`);
  }
  return parsed;
}

function loadMcpMemoryTokenStrict(env: NodeJS.ProcessEnv): string {
  const tokenFile = env.SILAN_MCP_MEMORY_TOKEN_FILE?.trim();
  if (tokenFile) {
    if (!fs.existsSync(tokenFile)) {
      throw new CliUsageError(`TokenFileMissing: SILAN_MCP_MEMORY_TOKEN_FILE '${tokenFile}' does not exist`);
    }
    const raw = fs.readFileSync(tokenFile, "utf8").trim();
    if (!raw.startsWith("slnmcp_")) {
      throw new CliUsageError("InvalidMcpMemoryToken: token file must contain a scoped 'slnmcp_*' token (never daemon admin token)");
    }
    return raw;
  }
  const envTok = env.SILAN_MCP_MEMORY_TOKEN?.trim();
  if (envTok) {
    if (!envTok.startsWith("slnmcp_")) {
      throw new CliUsageError("InvalidMcpMemoryToken: SILAN_MCP_MEMORY_TOKEN must be a scoped 'slnmcp_*' token (never daemon admin token)");
    }
    return envTok;
  }
  throw new CliUsageError(
    "MissingMcpMemoryToken: set SILAN_MCP_MEMORY_TOKEN_FILE (0600 file) or SILAN_MCP_MEMORY_TOKEN env var (never pass tokens in argv)",
  );
}

/**
 * Pure loopback HTTP proxy bridging stdio JSON-RPC <-> `POST /mcp/memory` (`F-06.07`).
 * Strictly NEVER touches SQLite directly, NEVER accepts tokens in argv, NEVER reads daemon admin token.
 */
async function runStdioLoopbackProxy(ctx: CommandContext): Promise<CommandOutput> {
  if (getStringFlag(ctx.parsed, "token") !== undefined) {
    throw new CliUsageError("TokenInArgvForbidden: pass slnmcp_* via SILAN_MCP_MEMORY_TOKEN_FILE or SILAN_MCP_MEMORY_TOKEN");
  }
  const env = ctx.deps.env ?? process.env;
  const baseUrl = assertLoopbackDaemonUrl(ctx.globalOpts.url);
  const endpoint = new URL("/mcp/memory", baseUrl).toString();
  const token = loadMcpMemoryTokenStrict(env);
  ctx.redactor.register("mcp_memory_token", token);
  const fetchFn = ctx.deps.fetchImpl ?? fetch;

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let reqId: unknown = undefined;
    try { reqId = (JSON.parse(trimmed) as { id?: unknown }).id; } catch { /* ignore */ }
    try {
      const res = await fetchFn(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
        },
        body: trimmed,
      });
      if (res.status === 202) continue;
      const body = await res.text();
      if (!res.ok) {
        if (reqId !== undefined) {
          ctx.emit(`${JSON.stringify({ jsonrpc: "2.0", id: reqId, error: { code: -32001, message: `HTTP ${res.status}: ${body.slice(0, 200)}` } })}\n`);
        }
        continue;
      }
      const ct = res.headers.get("content-type") ?? "";
      if (ct.includes("text/event-stream")) {
        for (const sseLine of body.split(/\r?\n/)) {
          if (sseLine.startsWith("data:")) {
            const payload = sseLine.slice(5).trim();
            if (payload) ctx.emit(`${payload}\n`);
          }
        }
      } else if (body.trim()) {
        ctx.emit(`${body.trim()}\n`);
      }
    } catch (err) {
      if (reqId !== undefined) {
        ctx.emit(`${JSON.stringify({ jsonrpc: "2.0", id: reqId, error: { code: -32000, message: err instanceof Error ? err.message : "ProxyError" } })}\n`);
      }
    }
  }
  return { data: { ok: true }, text: "", alreadyEmitted: true };
}

export async function handleMcpMemoryCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const sub = rest[0];
  if (!sub || sub === "help" || ctx.globalOpts.help) {
    const text = [
      "Usage: silan mcp-memory <serve|clients|proposals>",
      "  silan mcp-memory serve [--url http://127.0.0.1:4731]  Stdio JSON-RPC loopback proxy (SILAN_MCP_MEMORY_TOKEN_FILE / env)",
      "  silan mcp-memory clients list|create|revoke           Manage external audited memory MCP clients",
      "  silan mcp-memory proposals list|approve|reject        Review queued external memory proposals",
    ].join("\n") + "\n";
    return { data: { help: text }, text };
  }

  if (sub === "serve") return runStdioLoopbackProxy(ctx);

  const client = ctx.getClient();
  if (sub === "clients") {
    const action = rest[1] ?? "list";
    if (action === "list") {
      const data = await client.requestJson<{ clients: Array<{ id: string; name: string; status: string; allowPropose: boolean; allowedSpaceIds: string[] }> }>("GET", "/api/mcp-memory/clients");
      const rows = data.clients.map((c) => [c.id, c.name, c.status, c.allowPropose ? "yes" : "no", c.allowedSpaceIds.join(",")]);
      return { data, text: `${formatTable(["ID", "NAME", "STATUS", "PROPOSE", "SPACES"], rows)}\n` };
    }
    if (action === "create") {
      const name = getStringFlag(ctx.parsed, "name") ?? rest[2];
      const allowedSpaceIds = getMultiFlag(ctx.parsed, "space");
      if (!name || allowedSpaceIds.length === 0) {
        throw new CliUsageError("Usage: silan mcp-memory clients create --name <name> --space <spaceId> [--allow-propose]");
      }
      const allowPropose = hasBoolFlag(ctx.parsed, "allow-propose");
      const rawScopes = getMultiFlag(ctx.parsed, "scope");
      const scopes: McpMemoryScope[] =
        rawScopes.length > 0
          ? rawScopes.map((s) => {
              if (!(MCP_MEMORY_SCOPES as readonly string[]).includes(s)) {
                throw new CliUsageError(`InvalidScope: '${s}' (expected one of ${MCP_MEMORY_SCOPES.join(", ")})`);
              }
              return s as McpMemoryScope;
            })
          : [...DEFAULT_MCP_MEMORY_READ_SCOPES];
      if (allowPropose && !scopes.includes("memory:propose")) scopes.push("memory:propose");
      const data = await client.requestJson<{ client: { id: string; name: string }; token: string }>("POST", "/api/mcp-memory/clients", {
        name,
        allowedSpaceIds,
        scopes,
        allowPropose,
      });
      return { data, text: `Created client ${data.client.id} (${data.client.name})\nToken (shown once): ${data.token}\n` };
    }
    if (action === "revoke") {
      const id = rest[2];
      if (!id) throw new CliUsageError("Usage: silan mcp-memory clients revoke <clientId>");
      const data = await client.requestJson("POST", `/api/mcp-memory/clients/${encodeURIComponent(id)}/revoke`, {});
      return { data, text: `Revoked client ${id}\n` };
    }
    throw new CliUsageError(`Unknown clients action '${action}'`);
  }

  if (sub === "proposals") {
    const action = rest[1] ?? "list";
    if (action === "list") {
      const spaceId = getStringFlag(ctx.parsed, "space");
      const qs = spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : "";
      const data = await client.requestJson<{ proposals: Array<{ id: string; spaceId: string; clientId: string; status: string; title: string }> }>("GET", `/api/mcp-memory/proposals${qs}`);
      const rows = data.proposals.map((p) => [p.id, p.spaceId, p.clientId, p.status, p.title]);
      return { data, text: `${formatTable(["ID", "SPACE", "CLIENT", "STATUS", "TITLE"], rows)}\n` };
    }
    if (action === "approve" || action === "reject") {
      const id = rest[2];
      if (!id) throw new CliUsageError(`Usage: silan mcp-memory proposals ${action} <proposalId>`);
      const data = await client.requestJson("POST", `/api/mcp-memory/proposals/${encodeURIComponent(id)}/resolve`, { decision: action });
      return { data, text: `Proposal ${id} ${action}d\n` };
    }
    throw new CliUsageError(`Unknown proposals action '${action}'`);
  }

  throw new CliUsageError(`Unknown mcp-memory subcommand '${sub}'`);
}
