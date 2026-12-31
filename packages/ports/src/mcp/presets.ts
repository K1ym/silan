import { McpCatalogEntrySchema, type McpCatalogEntry } from "../../../contracts/src/index.ts";

/**
 * Offline non-developer-first `modelcontextprotocol/registry` `server.json`-compatible curated catalog.
 * Universal human workflows (notes, calendar, shop ledger, documents, managed browser) come first.
 */
export const OFFLINE_MCP_CATALOG: readonly McpCatalogEntry[] = [
  {
    name: "io.silan/managed-browser",
    suggestedId: "managed-browser",
    title: "Managed Browser",
    description: "Built-in zero-IPC privacy-isolated browser with DNS-pinned proxy and last-inch confirmation.",
    version: "2.0.0-alpha.2",
    category: "web",
    transport: "stdio",
    trustTier: "builtin_verified",
    requiresOAuth: false,
    suggestedToolPolicy: "confirm_writes",
    remotes: [],
    packages: [{ registryType: "npm", identifier: "@playwright/mcp", transportType: "in-memory" }],
    source: "offline_curated",
  },
  {
    name: "io.modelcontextprotocol/knowledge-notes",
    suggestedId: "knowledge-notes",
    title: "Knowledge & Reference Workspace",
    description: "Read and organize notes, research pages, and shared documents via OAuth 2.1 PKCE.",
    version: "1.0.0",
    category: "knowledge",
    transport: "streamable_http",
    trustTier: "third_party",
    requiresOAuth: true,
    suggestedToolPolicy: "confirm_writes",
    remotes: [{ type: "streamable-http", url: "https://mcp.notes.example.com/mcp" }],
    packages: [],
    source: "offline_curated",
  },
  {
    name: "io.modelcontextprotocol/calendar-schedule",
    suggestedId: "calendar-schedule",
    title: "Calendar & Schedule",
    description: "Inspect upcoming events, check availability, and stage calendar invites behind confirmation.",
    version: "1.0.0",
    category: "planning",
    transport: "streamable_http",
    trustTier: "third_party",
    requiresOAuth: true,
    suggestedToolPolicy: "confirm_writes",
    remotes: [{ type: "streamable-http", url: "https://mcp.calendar.example.com/mcp" }],
    packages: [],
    source: "offline_curated",
  },
  {
    name: "io.modelcontextprotocol/spreadsheet-ledger",
    suggestedId: "spreadsheet-ledger",
    title: "Spreadsheets & Shop Ledger",
    description: "Read supplier price sheets, inventory tables, and budget workbooks with write confirmation.",
    version: "1.0.0",
    category: "operations",
    transport: "streamable_http",
    trustTier: "third_party",
    requiresOAuth: true,
    suggestedToolPolicy: "confirm_writes",
    remotes: [{ type: "streamable-http", url: "https://mcp.sheets.example.com/mcp" }],
    packages: [],
    source: "offline_curated",
  },
  {
    name: "io.modelcontextprotocol/document-drive",
    suggestedId: "document-drive",
    title: "Cloud Document Library",
    description: "Search and read manuscripts, invoices, and design assets stored in cloud folders.",
    version: "1.0.0",
    category: "documents",
    transport: "streamable_http",
    trustTier: "third_party",
    requiresOAuth: true,
    suggestedToolPolicy: "read_only",
    remotes: [{ type: "streamable-http", url: "https://mcp.drive.example.com/mcp" }],
    packages: [],
    source: "offline_curated",
  },
  {
    name: "io.modelcontextprotocol/project-tracker",
    suggestedId: "project-tracker",
    title: "Project & Issue Tracker",
    description: "Query project issues, milestones, and documentation with gated write actions.",
    version: "1.0.0",
    category: "collaboration",
    transport: "streamable_http",
    trustTier: "third_party",
    requiresOAuth: true,
    suggestedToolPolicy: "confirm_writes",
    remotes: [{ type: "streamable-http", url: "https://mcp.tracker.example.com/mcp" }],
    packages: [],
    source: "offline_curated",
  },
].map((e) => McpCatalogEntrySchema.parse(e));

function slugFromServerName(name: string): string {
  const cleaned = name
    .replace(/^.*\//, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 95);
  return cleaned || "mcp-connector";
}

function mapRegistryServerJson(raw: unknown): McpCatalogEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const server = (obj.server && typeof obj.server === "object" ? obj.server : obj) as Record<string, unknown>;
  const name = typeof server.name === "string" ? server.name.trim() : "";
  if (!name) return null;
  const remotesRaw = Array.isArray(server.remotes) ? server.remotes : [];
  const remotes = remotesRaw
    .map((r) => {
      if (!r || typeof r !== "object") return null;
      const rec = r as Record<string, unknown>;
      const type = typeof rec.type === "string" ? rec.type : "streamable-http";
      const url = typeof rec.url === "string" ? rec.url : "";
      return url ? { type, url } : null;
    })
    .filter((r): r is { type: string; url: string } => Boolean(r));
  const packagesRaw = Array.isArray(server.packages) ? server.packages : [];
  const packages = packagesRaw
    .map((p) => {
      if (!p || typeof p !== "object") return null;
      const rec = p as Record<string, unknown>;
      const identifier = typeof rec.identifier === "string" ? rec.identifier : "";
      if (!identifier) return null;
      const registryType = typeof rec.registryType === "string" ? rec.registryType : "npm";
      const transportObj = rec.transport && typeof rec.transport === "object" ? (rec.transport as Record<string, unknown>) : null;
      const transportType = typeof transportObj?.type === "string" ? transportObj.type : "stdio";
      return { registryType, identifier, transportType };
    })
    .filter((p): p is { registryType: string; identifier: string; transportType: string } => Boolean(p));

  const transport = remotes.length > 0 ? "streamable_http" : "stdio";
  const parsed = McpCatalogEntrySchema.safeParse({
    name,
    suggestedId: slugFromServerName(name),
    title: typeof server.title === "string" && server.title.trim() ? server.title.trim() : slugFromServerName(name),
    description: typeof server.description === "string" && server.description.trim() ? server.description.trim() : name,
    version: typeof server.version === "string" && server.version.trim() ? server.version.trim() : "1.0.0",
    category: "community",
    transport,
    trustTier: "third_party",
    requiresOAuth: transport === "streamable_http",
    suggestedToolPolicy: "confirm_writes",
    remotes,
    packages,
    source: "remote_registry",
  });
  return parsed.success ? parsed.data : null;
}

export async function searchMcpCatalog(opts: {
  query?: string;
  category?: string;
  registryUrl?: string;
  ssrfFetch?: (input: string | URL, init?: RequestInit) => Promise<Response>;
}): Promise<McpCatalogEntry[]> {
  const q = (opts.query ?? "").trim().toLowerCase();
  const cat = (opts.category ?? "").trim().toLowerCase();
  const offline = OFFLINE_MCP_CATALOG.filter((e) => {
    if (cat && e.category.toLowerCase() !== cat) return false;
    if (!q) return true;
    return (
      e.name.toLowerCase().includes(q) ||
      e.title.toLowerCase().includes(q) ||
      e.description.toLowerCase().includes(q) ||
      e.category.toLowerCase().includes(q)
    );
  });
  if (!opts.registryUrl || !opts.ssrfFetch) return offline;
  const target = new URL(opts.registryUrl);
  if (q) target.searchParams.set("search", q);
  const res = await opts.ssrfFetch(target, { method: "GET", headers: { accept: "application/json" } });
  if (!res.ok) return offline;
  const body = (await res.json()) as { servers?: unknown[] } | unknown[];
  const list = Array.isArray(body) ? body : Array.isArray(body?.servers) ? body.servers : [];
  const remoteEntries = list.map(mapRegistryServerJson).filter((e): e is McpCatalogEntry => Boolean(e));
  return [...offline, ...remoteEntries];
}
