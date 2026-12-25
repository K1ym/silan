import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import type { ExecutionNode, NodeTaskLease } from "../../../packages/contracts/src/index.ts";
import {
  createStandbyRelayServer,
  ExecutionNodeWorker,
  loadOrCreateNodeKeypair,
  type NodePublicIdentity,
} from "../../../packages/ports/src/index.ts";
import { CliUsageError } from "./argv.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import { formatKeyValues, formatTable } from "./format.ts";

const NODE_USAGE = [
  "Usage:",
  "  silan node pair-token --spaces <s1,s2> [--max-effect <pure_read|reversible>] [--ttl <sec>]",
  "  silan node start --name <n> --pair-token <tok> [--mode <direct_private|standby_relay>] [--relay <url>] [--key-file <p>] [--allowed-root <dir>] [--state-dir <dir>] [--once]",
  "  silan node list [--space <id>] [--include-revoked]",
  "  silan node status <spaceId>",
  "  silan node dispatch <spaceId> <nodeId> [--kind <k>] [--effect <pure_read|reversible>] [--payload '<json>'] [--ttl-ms <n>]",
  "  silan node revoke <nodeId>",
  "  silan node forget <nodeId>",
].join("\n");

const RELAY_USAGE = [
  "Usage:",
  "  silan relay start [--host 127.0.0.1] [--port <p>] [--once]",
  "  silan relay status",
].join("\n");

const GLOBAL_OPTS = {
  url: { type: "string" as const },
  "data-dir": { type: "string" as const },
  "token-file": { type: "string" as const },
  "allow-insecure-http": { type: "boolean" as const },
  json: { type: "boolean" as const },
  help: { type: "boolean" as const, short: "h" as const },
};

/** Normalizes a `--relay` HTTP(S)/WS(S) URL to its `/ws/relay` WebSocket endpoint without duplicating `/ws/relay`. */
export function normalizeRelayWsUrl(rawRelay: string): string {
  const parsed = new URL(rawRelay);
  if (parsed.protocol === "http:") parsed.protocol = "ws:";
  else if (parsed.protocol === "https:") parsed.protocol = "wss:";
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = cleanPath.endsWith("/ws/relay") ? cleanPath : `${cleanPath}/ws/relay`;
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

function buildDirectNodesWsUrl(rawBaseUrl: string): string {
  const parsed = new URL(rawBaseUrl);
  if (parsed.protocol === "http:") parsed.protocol = "ws:";
  else if (parsed.protocol === "https:") parsed.protocol = "wss:";
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = cleanPath.endsWith("/ws/nodes") ? cleanPath : `${cleanPath}/ws/nodes`;
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

/** Handles `silan node pair-token|start|list|status|dispatch|revoke|forget` strictly via `node:util` `parseArgs`. */
export async function handleNodeCommand(ctx: CommandContext, rawAfter: readonly string[]): Promise<CommandOutput> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...rawAfter],
      allowPositionals: true,
      strict: true,
      options: {
        ...GLOBAL_OPTS,
        spaces: { type: "string" },
        space: { type: "string" },
        "max-effect": { type: "string" },
        ttl: { type: "string" },
        "ttl-ms": { type: "string" },
        name: { type: "string" },
        "pair-token": { type: "string" },
        mode: { type: "string" },
        relay: { type: "string" },
        "key-file": { type: "string" },
        "allowed-root": { type: "string", multiple: true },
        "state-dir": { type: "string" },
        once: { type: "boolean", default: false },
        "include-revoked": { type: "boolean", default: false },
        kind: { type: "string" },
        effect: { type: "string" },
        payload: { type: "string" },
      },
    });
  } catch (err) {
    throw new CliUsageError(err instanceof Error ? err.message : "Invalid node arguments");
  }

  const { values, positionals } = parsed;
  const sub = positionals[0];
  if (!sub || values.help) return { data: { usage: NODE_USAGE }, text: `${NODE_USAGE}\n` };
  const client = ctx.getClient();

  if (sub === "pair-token") {
    const rawSpaces = values.spaces ?? values.space;
    if (!rawSpaces) throw new CliUsageError(NODE_USAGE);
    const allowedSpaceIds = rawSpaces.split(",").map((s) => s.trim()).filter(Boolean);
    const body: Record<string, unknown> = { allowedSpaceIds };
    if (values["max-effect"]) body.capCeiling = { maxEffectClass: values["max-effect"] };
    if (values.ttl) body.ttlSeconds = Number(values.ttl);
    const res = await client.requestJson<{ pairToken: string; expiresAtMs: number; allowedSpaceIds: string[] }>(
      "POST",
      "/api/nodes/pair-token",
      body,
    );
    return {
      data: res,
      text: formatKeyValues([
        ["一次性配对令牌", res.pairToken],
        ["授权 Spaces", res.allowedSpaceIds.join(", ")],
        ["过期时间", new Date(res.expiresAtMs).toISOString()],
      ]),
    };
  }

  if (sub === "start") {
    if (!values.name || !values["pair-token"]) throw new CliUsageError(NODE_USAGE);
    const mode = values.mode === "standby_relay" ? "standby_relay" : "direct_private";
    const defaultBaseDir = ctx.globalOpts.dataDir ?? path.join(os.homedir(), ".silan-data");
    const safeNodeSlug = values.name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64) || "node";
    const stateDir = path.resolve(values["state-dir"] ?? path.join(defaultBaseDir, "node-state"));
    const stateFilePath = path.join(stateDir, `${safeNodeSlug}.monotone-state.json`);
    const rawAllowedRoots = (values["allowed-root"] ?? [])
      .flatMap((entry) => entry.split(","))
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => path.resolve(s));
    let allowedRoots: string[];
    if (rawAllowedRoots.length > 0) {
      allowedRoots = rawAllowedRoots;
    } else {
      const defaultWorkspaceRoot = path.join(stateDir, "workspace");
      fs.mkdirSync(defaultWorkspaceRoot, { recursive: true, mode: 0o700 });
      allowedRoots = [defaultWorkspaceRoot];
    }

    const keyPath = values["key-file"] ?? path.join(defaultBaseDir, "secrets", `node-${safeNodeSlug}.key.json`);
    const identity = loadOrCreateNodeKeypair(keyPath);
    const pairRes = await client.requestJson<{ node: ExecutionNode; primaryIdentity: NodePublicIdentity }>(
      "POST",
      "/api/nodes/pair",
      {
        pairToken: values["pair-token"],
        name: values.name,
        ed25519PubB64: identity.ed25519PubB64,
        x25519PubB64: identity.x25519PubB64,
        transportMode: mode,
        ...(values.relay ? { relayUrl: values.relay } : {}),
      },
    );
    const directWsUrl = buildDirectNodesWsUrl(ctx.globalOpts.url);
    const relayWs = values.relay ? normalizeRelayWsUrl(values.relay) : undefined;
    const worker = new ExecutionNodeWorker({
      nodeId: pairRes.node.id,
      identity,
      primaryIdentity: pairRes.primaryIdentity,
      transportMode: mode,
      directWsUrl,
      relayWsUrl: relayWs,
      allowedRoots,
      stateFilePath,
    });
    await worker.connect();
    if (values.once) {
      await worker.close();
    } else {
      await new Promise<void>((resolve) => {
        const stop = () => { void worker.close().finally(resolve); };
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
      });
    }
    return {
      data: { node: pairRes.node, pubId: identity.pubId, connected: true, allowedRoots, stateFilePath },
      text: formatKeyValues([
        ["Node ID", pairRes.node.id],
        ["名称", pairRes.node.name],
        ["模式", mode],
        ["公钥 ID", identity.pubId],
        ["授权根目录", allowedRoots.join(", ")],
        ["单调状态文件", stateFilePath],
      ]),
    };
  }

  if (sub === "list") {
    const qs = new URLSearchParams();
    if (values.space) qs.set("spaceId", values.space);
    if (values["include-revoked"]) qs.set("includeRevoked", "true");
    const res = await client.requestJson<{ nodes: ExecutionNode[] }>("GET", `/api/nodes${qs.size ? `?${qs}` : ""}`);
    return {
      data: res,
      text: formatTable(
        ["ID", "名称", "传输", "状态", "权限上限", "Spaces"],
        res.nodes.map((n) => [n.id, n.name, n.transportMode, n.status, n.capCeiling.maxEffectClass, n.allowedSpaceIds.join(",") || "-"]),
      ),
    };
  }

  if (sub === "status") {
    const spaceId = positionals[1] ?? values.space;
    if (!spaceId) throw new CliUsageError("Usage: silan node status <spaceId>");
    const res = await client.requestJson<{ leases: NodeTaskLease[] }>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/nodes/leases`,
    );
    return {
      data: res,
      text: formatTable(
        ["Lease ID", "Node", "状态", "Fencing", "Epoch", "Cursor"],
        res.leases.map((l) => [l.leaseId, l.nodeId, l.status, String(l.fencingToken), String(l.authorityEpoch), String(l.lastCursorSeq)]),
      ),
    };
  }

  if (sub === "dispatch") {
    const spaceId = positionals[1] ?? values.space;
    const nodeId = positionals[2];
    if (!spaceId || !nodeId) throw new CliUsageError(NODE_USAGE);
    let payloadObj: Record<string, unknown> = {};
    if (values.payload) {
      try {
        payloadObj = JSON.parse(values.payload) as Record<string, unknown>;
      } catch {
        throw new CliUsageError("InvalidJsonFlag: --payload must be valid JSON");
      }
    }
    const res = await client.requestJson<{ lease: NodeTaskLease; delivery: string }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/nodes/dispatch`,
      {
        nodeId,
        taskKind: values.kind ?? "compute",
        effectClass: values.effect ?? "pure_read",
        payload: payloadObj,
        ...(values["ttl-ms"] ? { leaseTtlMs: Number(values["ttl-ms"]) } : {}),
      },
    );
    return {
      data: res,
      text: formatKeyValues([
        ["Lease ID", res.lease.leaseId],
        ["Node ID", res.lease.nodeId],
        ["Fencing Token", String(res.lease.fencingToken)],
        ["投递通道", res.delivery],
      ]),
    };
  }

  if (sub === "revoke") {
    const nodeId = positionals[1];
    if (!nodeId) throw new CliUsageError("Usage: silan node revoke <nodeId>");
    const res = await client.requestJson<{ node: ExecutionNode; revokedLeaseIds: string[] }>(
      "POST",
      `/api/nodes/${encodeURIComponent(nodeId)}/revoke`,
      {},
    );
    return {
      data: res,
      text: formatKeyValues([
        ["Node ID", res.node.id],
        ["状态", res.node.status],
        ["已撤销租约数", String(res.revokedLeaseIds.length)],
      ]),
    };
  }

  if (sub === "forget") {
    const nodeId = positionals[1];
    if (!nodeId) throw new CliUsageError("Usage: silan node forget <nodeId>");
    const res = await client.requestJson<{ forgotten: boolean; nodeId: string; purgedLeases: number; purgedArtifacts: number }>(
      "DELETE",
      `/api/nodes/${encodeURIComponent(nodeId)}`,
    );
    return {
      data: res,
      text: formatKeyValues([
        ["彻底遗忘 Node", res.nodeId],
        ["已清理租约", String(res.purgedLeases)],
        ["已清理产物", String(res.purgedArtifacts)],
      ]),
    };
  }

  throw new CliUsageError(NODE_USAGE);
}

/** Handles `silan relay start|status` strictly via `node:util` `parseArgs`. */
export async function handleRelayCommand(ctx: CommandContext, rawAfter: readonly string[]): Promise<CommandOutput> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...rawAfter],
      allowPositionals: true,
      strict: true,
      options: {
        ...GLOBAL_OPTS,
        host: { type: "string" },
        port: { type: "string" },
        once: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    throw new CliUsageError(err instanceof Error ? err.message : "Invalid relay arguments");
  }

  const { values, positionals } = parsed;
  const sub = positionals[0];
  if (!sub || values.help) return { data: { usage: RELAY_USAGE }, text: `${RELAY_USAGE}\n` };

  if (sub === "status") {
    const res = await ctx.getClient().requestJson<Record<string, unknown>>("GET", "/api/relay/status");
    return {
      data: res,
      text: formatKeyValues([
        ["主节点公钥 ID", String(res.primaryPubId ?? "-")],
        ["直连节点数", String(Array.isArray(res.connectedDirectNodes) ? res.connectedDirectNodes.length : 0)],
        ["待机中继订阅数", String(Array.isArray(res.activeRelaySubscriptions) ? res.activeRelaySubscriptions.length : 0)],
      ]),
    };
  }

  if (sub === "start") {
    const relay = await createStandbyRelayServer({
      host: values.host ?? "127.0.0.1",
      port: values.port ? Number(values.port) : 0,
    });
    const status = relay.getStatus();
    if (values.once) {
      await relay.close();
    } else {
      await new Promise<void>((resolve) => {
        const stop = () => { void relay.close().finally(resolve); };
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
      });
    }
    return {
      data: { url: relay.url, wsUrl: relay.wsUrl, status },
      text: formatKeyValues([
        ["盲加密待机中继", relay.url],
        ["WS 地址", relay.wsUrl],
        ["模式", status.mode],
      ]),
    };
  }

  throw new CliUsageError(RELAY_USAGE);
}
