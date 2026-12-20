import { parseArgs } from "node:util";
import type { McpCatalogEntry, McpConnectorConfig } from "../../../packages/contracts/src/index.ts";
import { CliUsageError } from "./argv.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import { formatKeyValues, formatTable } from "./format.ts";

const MCP_USAGE = [
  "Usage:",
  "  silan mcp list [--space <id>] [--include-archived]",
  "  silan mcp catalog [--query <q>] [--category <c>] [--registry-url <url>]",
  "  silan mcp add <id> --label <name> --transport <stdio|streamable_http> [--command <cmd>] [--arg <a>]... [--endpoint <url>] [--spaces <s1,s2>] [--trust <builtin_verified|third_party>] [--policy <read_only|confirm_writes|allowlist>]",
  "  silan mcp connect <id> --space <spaceId> [--allow-local <origin>]...",
  "  silan mcp disconnect <id> --space <spaceId>",
  "  silan mcp tools <id> --space <spaceId>",
  "  silan mcp invoke <id> --space <spaceId> --tool <name> [--args <json>]",
  "  silan mcp dispatch <id> --space <spaceId> --effect <effectId> [--args <json>]",
  "  silan mcp remove <id>",
].join("\n");

const BROWSER_USAGE = [
  "Usage:",
  "  silan browser open <spaceId> [--allow-local <origin>]... [--width <n>] [--height <n>]",
  "  silan browser act <spaceId> --session <sid> --action <kind> [--target <url>] [--selector <s>] [--label <l>] [--text <t>] [--secret-ref <name>] [--press-key <k>] [--submit] [--full-page]",
  "  silan browser dispatch <spaceId> --session <sid> --effect <effectId>",
  "  silan browser close <spaceId> --session <sid>",
].join("\n");

const GLOBAL_PASSTHROUGH = {
  url: { type: "string" as const },
  "data-dir": { type: "string" as const },
  "token-file": { type: "string" as const },
  "allow-insecure-http": { type: "boolean" as const },
  json: { type: "boolean" as const },
  help: { type: "boolean" as const, short: "h" as const },
};

function parseJsonArgObject(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new CliUsageError("InvalidFlag: --args must be a JSON object");
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof CliUsageError) throw err;
    throw new CliUsageError("InvalidFlag: --args must be valid JSON");
  }
}

/** Handles `silan mcp list|catalog|add|connect|disconnect|tools|invoke|dispatch|remove` via `node:util` `parseArgs`. */
export async function handleMcpCommand(ctx: CommandContext, rawAfterMcp: readonly string[]): Promise<CommandOutput> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...rawAfterMcp],
      allowPositionals: true,
      strict: true,
      options: {
        ...GLOBAL_PASSTHROUGH,
        space: { type: "string" },
        spaces: { type: "string" },
        "include-archived": { type: "boolean", default: false },
        query: { type: "string" },
        category: { type: "string" },
        "registry-url": { type: "string" },
        label: { type: "string" },
        transport: { type: "string" },
        command: { type: "string" },
        arg: { type: "string", multiple: true },
        endpoint: { type: "string" },
        trust: { type: "string" },
        policy: { type: "string" },
        tool: { type: "string" },
        args: { type: "string" },
        effect: { type: "string" },
        "allow-local": { type: "string", multiple: true },
      },
    });
  } catch (err) {
    throw new CliUsageError(err instanceof Error ? err.message : "Invalid mcp arguments");
  }

  const { values, positionals } = parsed;
  const sub = positionals[0];
  if (!sub || values.help) return { data: { usage: MCP_USAGE }, text: `${MCP_USAGE}\n` };
  const client = ctx.getClient();

  if (sub === "list") {
    const qs = new URLSearchParams();
    if (values.space) qs.set("spaceId", values.space);
    if (values["include-archived"]) qs.set("includeArchived", "true");
    const res = await client.requestJson<{ connectors: McpConnectorConfig[] }>("GET", `/api/mcp/connectors${qs.size ? `?${qs}` : ""}`);
    if (res.connectors.length === 0) return { data: res, text: "暂无已配置的 MCP 连接器。\n" };
    return {
      data: res,
      text: formatTable(
        ["ID", "名称", "传输", "信任级别", "策略", "绑定 Spaces"],
        res.connectors.map((c) => [c.id, c.label, c.transport, c.trustTier, c.toolPolicy, c.allowedSpaceIds.join(",") || "-"]),
      ),
    };
  }

  if (sub === "catalog") {
    const qs = new URLSearchParams();
    if (values.query) qs.set("q", values.query);
    if (values.category) qs.set("category", values.category);
    if (values["registry-url"]) qs.set("registryUrl", values["registry-url"]);
    const res = await client.requestJson<{ entries: McpCatalogEntry[] }>("GET", `/api/mcp/catalog${qs.size ? `?${qs}` : ""}`);
    return {
      data: res,
      text: formatTable(
        ["ID", "标题", "分类", "传输", "OAuth"],
        res.entries.map((e) => [e.suggestedId, e.title, e.category, e.transport, e.requiresOAuth ? "是" : "否"]),
      ),
    };
  }

  if (sub === "add") {
    const id = positionals[1];
    if (!id || !values.label || !values.transport) throw new CliUsageError(MCP_USAGE);
    const allowedSpaceIds = values.spaces ? values.spaces.split(",").map((s) => s.trim()).filter(Boolean) : values.space ? [values.space] : [];
    const res = await client.requestJson<{ connector: McpConnectorConfig }>("POST", "/api/mcp/connectors", {
      id, label: values.label, transport: values.transport, allowedSpaceIds,
      ...(values.command ? { command: values.command } : {}), ...(values.arg ? { args: values.arg } : {}),
      ...(values.endpoint ? { endpointUrl: values.endpoint } : {}), ...(values.trust ? { trustTier: values.trust } : {}),
      ...(values.policy ? { toolPolicy: values.policy } : {}),
    });
    return { data: res, text: formatKeyValues([["连接器 ID", res.connector.id], ["名称", res.connector.label], ["传输", res.connector.transport]]) };
  }

  if (sub === "connect" || sub === "disconnect") {
    const id = positionals[1];
    if (!id || !values.space) throw new CliUsageError(`Usage: silan mcp ${sub} <id> --space <spaceId>`);
    const body = { spaceId: values.space, ...(values["allow-local"]?.length ? { localAllowlist: values["allow-local"] } : {}) };
    const res = await client.requestJson<Record<string, unknown>>("POST", `/api/mcp/connectors/${encodeURIComponent(id)}/${sub}`, body);
    return { data: res, text: formatKeyValues([["连接器", id], ["Space", values.space], ["操作", sub]]) };
  }

  if (sub === "tools") {
    const id = positionals[1];
    if (!id || !values.space) throw new CliUsageError("Usage: silan mcp tools <id> --space <spaceId>");
    const res = await client.requestJson<{ tools: Array<{ name: string; description?: string }> }>(
      "GET",
      `/api/mcp/connectors/${encodeURIComponent(id)}/tools?spaceId=${encodeURIComponent(values.space)}`,
    );
    return { data: res, text: formatTable(["工具", "描述"], res.tools.map((t) => [t.name, (t.description ?? "-").slice(0, 60)])) };
  }

  if (sub === "invoke") {
    const id = positionals[1];
    if (!id || !values.space || !values.tool) throw new CliUsageError("Usage: silan mcp invoke <id> --space <spaceId> --tool <name> [--args <json>]");
    const res = await client.requestJson<Record<string, unknown>>(
      "POST",
      `/api/spaces/${encodeURIComponent(values.space)}/mcp/${encodeURIComponent(id)}/invoke`,
      { toolName: values.tool, arguments: parseJsonArgObject(values.args) },
    );
    return {
      data: res,
      text: res.staged
        ? formatKeyValues([["状态", "待确认 (Prepared)"], ["Effect ID", String(res.effectId)], ["Witness", String(res.witnessSha256)]])
        : formatKeyValues([["状态", "已完成"], ["工具", values.tool], ["结果摘要", String(res.resultSha256 ?? "-")]]),
    };
  }

  if (sub === "dispatch") {
    const id = positionals[1];
    if (!id || !values.space || !values.effect) throw new CliUsageError("Usage: silan mcp dispatch <id> --space <spaceId> --effect <effectId>");
    const res = await client.requestJson<Record<string, unknown>>(
      "POST",
      `/api/spaces/${encodeURIComponent(values.space)}/mcp/${encodeURIComponent(id)}/dispatch`,
      { effectId: values.effect, ...(values.args ? { arguments: parseJsonArgObject(values.args) } : {}) },
    );
    return { data: res, text: formatKeyValues([["Effect ID", String(res.effectId)], ["状态", String(res.state)]]) };
  }

  if (sub === "remove") {
    const id = positionals[1];
    if (!id) throw new CliUsageError("Usage: silan mcp remove <id>");
    const res = await client.requestJson<Record<string, unknown>>("DELETE", `/api/mcp/connectors/${encodeURIComponent(id)}`);
    return { data: res, text: formatKeyValues([["已移除连接器", id]]) };
  }
  throw new CliUsageError(`UnknownMcpSubcommand: '${sub}'\n${MCP_USAGE}`);
}
/** Handles `silan browser open|act|dispatch|close` via `node:util` `parseArgs`. */
export async function handleBrowserCommand(ctx: CommandContext, rawAfterBrowser: readonly string[]): Promise<CommandOutput> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...rawAfterBrowser],
      allowPositionals: true,
      strict: true,
      options: {
        ...GLOBAL_PASSTHROUGH,
        space: { type: "string" },
        session: { type: "string" },
        action: { type: "string" },
        target: { type: "string" },
        selector: { type: "string" },
        label: { type: "string" },
        text: { type: "string" },
        "secret-ref": { type: "string" },
        "press-key": { type: "string" },
        effect: { type: "string" },
        width: { type: "string" },
        height: { type: "string" },
        submit: { type: "boolean", default: false },
        "full-page": { type: "boolean", default: false },
        "allow-local": { type: "string", multiple: true },
      },
    });
  } catch (err) {
    throw new CliUsageError(err instanceof Error ? err.message : "Invalid browser arguments");
  }

  const { values, positionals } = parsed;
  const sub = positionals[0];
  if (!sub || values.help) return { data: { usage: BROWSER_USAGE }, text: `${BROWSER_USAGE}\n` };
  const client = ctx.getClient();
  const spaceId = positionals[1] ?? values.space;
  if (!spaceId) throw new CliUsageError(BROWSER_USAGE);

  if (sub === "open") {
    const viewport = values.width || values.height
      ? { width: Number(values.width ?? 1280), height: Number(values.height ?? 720) }
      : undefined;
    const res = await client.requestJson<{ session: { sessionId: string; proxyPort: number; authorityEpoch: number } }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/browser/session`,
      { localAllowlist: values["allow-local"] ?? [], ...(viewport ? { viewport } : {}) },
    );
    return {
      data: res,
      text: formatKeyValues([["会话 ID", res.session.sessionId], ["Space", spaceId], ["本地代理端口", res.session.proxyPort]]),
    };
  }

  if (sub === "act") {
    if (!values.session || !values.action) throw new CliUsageError(BROWSER_USAGE);
    const body: Record<string, unknown> = { sessionId: values.session, action: values.action };
    if (values.target) body.url = values.target;
    if (values.selector) body.selector = values.selector;
    if (values.label) body.elementLabel = values.label;
    if (values.text !== undefined) body.text = values.text;
    if (values["secret-ref"]) body.secretRef = values["secret-ref"];
    if (values["press-key"]) body.key = values["press-key"];
    if (values.submit) body.submit = true;
    if (values["full-page"]) body.fullPage = true;
    const res = await client.requestJson<Record<string, unknown>>("POST", `/api/spaces/${encodeURIComponent(spaceId)}/browser/action`, body);
    return {
      data: res,
      text: res.staged
        ? formatKeyValues([["状态", "待确认 (Prepared)"], ["Effect ID", String(res.effectId)], ["Witness", String(res.witnessSha256)]])
        : formatKeyValues([["操作", values.action], ["风险", String(res.risk ?? "pure_read")]]),
    };
  }

  if (sub === "dispatch") {
    if (!values.session || !values.effect) throw new CliUsageError("Usage: silan browser dispatch <spaceId> --session <sid> --effect <effectId>");
    const res = await client.requestJson<Record<string, unknown>>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/browser/dispatch`,
      { sessionId: values.session, effectId: values.effect },
    );
    return { data: res, text: formatKeyValues([["Effect ID", String(res.effectId)], ["状态", String(res.state)]]) };
  }

  if (sub === "close") {
    if (!values.session) throw new CliUsageError("Usage: silan browser close <spaceId> --session <sid>");
    const res = await client.requestJson<Record<string, unknown>>(
      "DELETE",
      `/api/spaces/${encodeURIComponent(spaceId)}/browser/session/${encodeURIComponent(values.session)}`,
    );
    return { data: res, text: formatKeyValues([["已关闭会话", values.session]]) };
  }

  throw new CliUsageError(`UnknownBrowserSubcommand: '${sub}'\n${BROWSER_USAGE}`);
}
