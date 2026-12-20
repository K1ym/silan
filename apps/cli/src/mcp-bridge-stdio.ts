#!/usr/bin/env node
import fs from "node:fs";
import http from "node:http";
import readline from "node:readline";

/**
 * Zero-dep stdio JSON-RPC <-> Unix-socket HTTP MCP bridge (`<= 80 LOC`).
 * Reads step Bearer token strictly from `SILAN_MCP_BRIDGE_TOKEN` or `SILAN_MCP_BRIDGE_TOKEN_FILE`
 * (NEVER from argv) and forwards each JSON-RPC line to `/run/silan/mcp.sock`.
 */
function resolveBridgeArgs(argv: readonly string[]): { socketPath: string; token: string } {
  let socketPath = "/run/silan/mcp.sock";
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--socket" && argv[i + 1]) {
      socketPath = argv[i + 1];
      i += 1;
    }
  }
  let token = process.env.SILAN_MCP_BRIDGE_TOKEN?.trim() || "";
  if (!token && process.env.SILAN_MCP_BRIDGE_TOKEN_FILE) {
    token = fs.readFileSync(process.env.SILAN_MCP_BRIDGE_TOKEN_FILE, "utf8").trim();
  }
  return { socketPath, token };
}

function sendJsonRpcOverSocket(socketPath: string, token: string, payload: string): Promise<{ status: number; body: string; contentType: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath,
        path: "/mcp",
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          "content-length": Buffer.byteLength(payload, "utf8"),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (d: Buffer) => chunks.push(Buffer.isBuffer(d) ? d : Buffer.from(d)));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 500,
            body: Buffer.concat(chunks).toString("utf8"),
            contentType: String(res.headers["content-type"] ?? ""),
          });
        });
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}

async function main(): Promise<void> {
  const { socketPath, token } = resolveBridgeArgs(process.argv.slice(2));
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let reqId: unknown = undefined;
    try { reqId = (JSON.parse(trimmed) as { id?: unknown }).id; } catch { /* ignore */ }
    try {
      const res = await sendJsonRpcOverSocket(socketPath, token, trimmed);
      if (res.status === 202 || !res.body.trim()) continue;
      if (res.contentType.includes("text/event-stream")) {
        for (const sseLine of res.body.split(/\r?\n/)) {
          if (sseLine.startsWith("data:")) {
            const data = sseLine.slice(5).trim();
            if (data) process.stdout.write(`${data}\n`);
          }
        }
      } else {
        process.stdout.write(`${res.body.trim()}\n`);
      }
    } catch (err) {
      if (reqId !== undefined) {
        process.stdout.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: reqId, error: { code: -32000, message: err instanceof Error ? err.message : "McpBridgeTransportError" } })}\n`,
        );
      }
    }
  }
}

void main();
