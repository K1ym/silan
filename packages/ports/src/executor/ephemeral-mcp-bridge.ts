import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type net from "node:net";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  S2DocCatalogArgsSchema,
  S2DocReadWindowArgsSchema,
  S2DocSearchArgsSchema,
  S2NotePatchBlocksArgsSchema,
  S2RequestConfirmationArgsSchema,
  S2SandboxComputeArgsSchema,
  S2VerifyRecipeArgsSchema,
  filterS2ToolsForCapabilities,
  type S2ToolBackend,
} from "../../../cognition/src/index.ts";
import { S2FilesPatchBatchInputSchema } from "../../../contracts/src/index.ts";
import type { z } from "zod";
import type { CapToken, Right } from "../../../kernel/src/index.ts";
import type { OutputRedactor } from "../../../secrets/src/index.ts";
import { redactOutboundWireText, sha256Text, type ExecutorToolTranscript } from "./types.ts";

export interface EphemeralMcpBridgeOptions {
  socketDir: string;
  spaceId: string | null;
  backend: S2ToolBackend;
  cap: CapToken;
  allowedRights: readonly Right[];
  allowFileWrite: boolean;
  allowedToolNames?: readonly string[];
  redactor?: OutputRedactor;
  /** Full-Vault redactor for anonymous scrubbing of foreign-space / global secrets on MCP tool results (`RT3-W2-B1`). */
  outboundRedactor?: OutputRedactor;
  signal: AbortSignal;
  onDispatchedEffect?: (effectId: string) => void;
}

export interface EphemeralMcpBridgeHandle {
  readonly socketPath: string;
  readonly token: string;
  getToolTranscripts(): ExecutorToolTranscript[];
  close(): Promise<void>;
}

const sha256Buf = (s: string): Buffer => crypto.createHash("sha256").update(s, "utf8").digest();

function registerBridgeTools(
  mcp: McpServer,
  opts: EphemeralMcpBridgeOptions,
  enabledNames: Set<string>,
  transcripts: ExecutorToolTranscript[],
): void {
  const MUTATING_MCP_TOOLS = new Set(["files_patch_batch", "note_patch_blocks", "request_confirmation"]);
  let callSeq = 0;
  const runTool = async <T>(
    toolName: string,
    fn: () => Promise<T>,
  ): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> => {
    if (opts.signal.aborted) {
      throw new Error("ExecutorAborted: step MCP bridge closed");
    }
    if (!enabledNames.has(toolName)) {
      const errText =
        opts.spaceId === null && MUTATING_MCP_TOOLS.has(toolName)
          ? `SpaceRequiredForEffectClass: '${toolName}' is disabled in Bot Home (spaceId=null)`
          : `ToolUnavailable: '${toolName}' is disabled for this capability ceiling`;
      transcripts.push({ toolName, status: "blocked", outputSha256: sha256Text(errText), excerpt: errText.slice(0, 400) });
      return { content: [{ type: "text", text: errText }], isError: true };
    }
    if (MUTATING_MCP_TOOLS.has(toolName)) {
      opts.onDispatchedEffect?.(`mcp_pre:${toolName}:${callSeq + 1}`);
    }
    try {
      const out = await fn();
      const raw = JSON.stringify(out);
      const safe = redactOutboundWireText(raw, opts.redactor, opts.outboundRedactor);
      if (MUTATING_MCP_TOOLS.has(toolName)) {
        const parsed = out as { batchId?: string; noteId?: string; fiberId?: string } | null;
        if (parsed?.batchId) opts.onDispatchedEffect?.(parsed.batchId);
        if (parsed?.fiberId) opts.onDispatchedEffect?.(`fiber:${parsed.fiberId}`);
        else if (parsed?.noteId) opts.onDispatchedEffect?.(`note:${parsed.noteId}`);
      }
      transcripts.push({ toolName, status: "ok", outputSha256: sha256Text(safe), excerpt: safe.slice(0, 400) });
      return { content: [{ type: "text", text: safe }] };
    } catch (err) {
      const msg = redactOutboundWireText(err instanceof Error ? err.message : String(err), opts.redactor, opts.outboundRedactor);
      transcripts.push({ toolName, status: "error", outputSha256: sha256Text(msg), excerpt: msg.slice(0, 400) });
      return { content: [{ type: "text", text: msg }], isError: true };
    }
  };

  const nextCtx = () => {
    callSeq += 1;
    return { signal: opts.signal, cap: opts.cap, stepIndex: callSeq, callId: `mcp_${callSeq}` };
  };
  const tools: Array<{
    name: string;
    desc: string;
    schema: z.ZodObject<z.ZodRawShape>;
    handler: (a: Record<string, unknown>) => Promise<unknown>;
  }> = [
    { name: "doc_catalog", desc: "List mounted files and Living Notes", schema: S2DocCatalogArgsSchema, handler: (a) => opts.backend.docCatalog(S2DocCatalogArgsSchema.parse(a), nextCtx()) },
    { name: "doc_read_window", desc: "Read bounded line window of a file or note", schema: S2DocReadWindowArgsSchema, handler: (a) => opts.backend.docReadWindow(S2DocReadWindowArgsSchema.parse(a), nextCtx()) },
    { name: "doc_search", desc: "Search files, notes, and authorized memory", schema: S2DocSearchArgsSchema, handler: (a) => opts.backend.docSearch(S2DocSearchArgsSchema.parse(a), nextCtx()) },
    { name: "sandbox_compute", desc: "Execute offline deterministic script in bwrap", schema: S2SandboxComputeArgsSchema, handler: (a) => opts.backend.sandboxCompute(S2SandboxComputeArgsSchema.parse(a), nextCtx()) },
    { name: "verify_recipe", desc: "Run declared Space verification recipe", schema: S2VerifyRecipeArgsSchema, handler: (a) => opts.backend.verifyRecipe(S2VerifyRecipeArgsSchema.parse(a), nextCtx()) },
    { name: "note_patch_blocks", desc: "Patch Living Note blocks with baseRevision", schema: S2NotePatchBlocksArgsSchema, handler: (a) => opts.backend.notePatchBlocks(S2NotePatchBlocksArgsSchema.parse(a), nextCtx()) },
    { name: "files_patch_batch", desc: "Atomic multi-file and note co-edit Saga", schema: S2FilesPatchBatchInputSchema, handler: (a) => opts.backend.filesPatchBatch(S2FilesPatchBatchInputSchema.parse(a), nextCtx()) },
    { name: "request_confirmation", desc: "Suspend execution for human confirmation", schema: S2RequestConfirmationArgsSchema, handler: (a) => opts.backend.requestConfirmation(S2RequestConfirmationArgsSchema.parse(a), nextCtx()) },
  ];

  for (const t of tools) {
    if (!enabledNames.has(t.name)) continue;
    mcp.registerTool(
      t.name,
      { description: t.desc, inputSchema: t.schema },
      async (args: Record<string, unknown>) =>
        runTool(t.name, () => t.handler((args ?? {}) as Record<string, unknown>)),
    );
  }
}

/**
 * Starts a step-scoped, `0600` Unix-socket HTTP MCP server authenticated by a 256-bit Bearer token
 * (`timingSafeEqual`), exposing only capability-filtered Ring-1.5/Ring-0-mediated Silan tools (`<= 220 LOC`).
 */
export async function startEphemeralMcpBridge(opts: EphemeralMcpBridgeOptions): Promise<EphemeralMcpBridgeHandle> {
  const token = crypto.randomBytes(32).toString("hex");
  const expectedAuthHash = sha256Buf(`Bearer ${token}`);
  const socketPath = path.join(opts.socketDir, "silan-mcp.sock");
  const enabledDescriptors = filterS2ToolsForCapabilities({
    spaceId: opts.spaceId,
    allowFileWrite: opts.allowFileWrite && opts.spaceId !== null,
    allowedRights: opts.allowedRights,
    allowedToolNames: opts.allowedToolNames,
  });
  const enabledNames = new Set(enabledDescriptors.map((d) => d.name));
  const transcripts: ExecutorToolTranscript[] = [];
  const sockets = new Set<net.Socket>();
  let closed = false;

  const server = http.createServer((req, res) => {
    void (async () => {
      if (closed || opts.signal.aborted) {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "BridgeClosed" }));
        return;
      }
      const supplied = typeof req.headers.authorization === "string" ? req.headers.authorization.trim() : "";
      if (!crypto.timingSafeEqual(expectedAuthHash, sha256Buf(supplied))) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.byteLength;
        if (total > 2 * 1024 * 1024) {
          res.writeHead(413, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "PayloadTooLarge" }));
          return;
        }
        chunks.push(buf);
      }
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
      }
      const webReq = new Request(`http://localhost${req.url ?? "/mcp"}`, {
        method: req.method ?? "POST",
        headers,
        body: body && body.byteLength > 0 ? new Uint8Array(body) : undefined,
      });

      const mcp = new McpServer({ name: "silan-step-mcp-bridge", version: "0.5.0" });
      registerBridgeTools(mcp, opts, enabledNames, transcripts);
      const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
      await mcp.connect(transport);
      try {
        const webRes = await transport.handleRequest(webReq);
        const resHeaders: Record<string, string> = {};
        webRes.headers.forEach((val, key) => { resHeaders[key] = val; });
        res.writeHead(webRes.status, resHeaders);
        const out = Buffer.from(await webRes.arrayBuffer());
        res.end(out);
      } finally {
        await transport.close().catch(() => {});
        await mcp.close().catch(() => {});
      }
    })().catch((err) => {
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : "BridgeError" }));
    });
  });

  server.on("connection", (sock) => {
    if (closed) { sock.destroy(); return; }
    sockets.add(sock);
    sock.once("close", () => sockets.delete(sock));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.off("error", reject);
      if (process.platform !== "win32") fs.chmodSync(socketPath, 0o600);
      resolve();
    });
  });

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    for (const s of [...sockets]) { try { s.destroy(); } catch { /* ignore */ } }
    sockets.clear();
    if (server.listening) {
      await new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    }
    try { fs.unlinkSync(socketPath); } catch { /* already gone */ }
  };

  const onAbort = () => { void close(); };
  opts.signal.addEventListener("abort", onAbort, { once: true });

  return {
    socketPath,
    token,
    getToolTranscripts: () => [...transcripts],
    close: async () => {
      opts.signal.removeEventListener("abort", onAbort);
      await close();
    },
  };
}
