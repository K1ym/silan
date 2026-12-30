#!/usr/bin/env node
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";

/**
 * Minimal zero-dep namespace-local HTTP/CONNECT egress forwarder shim (`<= 95 LOC`).
 * Runs INSIDE `bwrap --unshare-all` (`--unshare-net`), binds an ephemeral loopback port inside the
 * isolated network namespace, injects per-step `Proxy-Authorization` from `SILAN_EGRESS_PROXY_AUTH`
 * (stripped from child env), and tunnels traffic exclusively over `/run/silan/egress.sock`.
 */
async function main(): Promise<void> {
  const rawArgv = process.argv.slice(2);
  const sepIdx = rawArgv.indexOf("--");
  const childArgv = sepIdx >= 0 ? rawArgv.slice(sepIdx + 1) : rawArgv;
  if (childArgv.length === 0) {
    process.stderr.write("sandbox-exec-shim: missing child command after --\n");
    process.exit(2);
  }

  const egressSock = process.env.SILAN_EGRESS_SOCK?.trim() || "";
  const egressAuth = process.env.SILAN_EGRESS_PROXY_AUTH?.trim() || "";
  if (egressAuth && /[\r\n]/.test(egressAuth)) {
    process.stderr.write("sandbox-exec-shim: invalid egress proxy auth\n");
    process.exit(2);
  }
  const childEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v !== "string") continue;
    if (k === "SILAN_EGRESS_SOCK" || k === "SILAN_EGRESS_PROXY_AUTH") continue;
    childEnv[k] = v;
  }

  let server: http.Server | null = null;
  if (egressSock) {
    server = http.createServer((req, res) => {
      if (!req.url || /[\x00-\x1f\x7f]/.test(req.url)) {
        res.writeHead(400, { Connection: "close" });
        res.end("BadRequest");
        return;
      }
      const headers: http.OutgoingHttpHeaders = { ...req.headers, connection: "close" };
      delete headers["proxy-authorization"];
      delete headers["proxy-connection"];
      if (egressAuth) headers["proxy-authorization"] = egressAuth;
      const up = http.request({ socketPath: egressSock, agent: false, method: req.method, path: req.url, headers }, (upRes) => {
        res.writeHead(upRes.statusCode ?? 502, upRes.headers);
        upRes.pipe(res);
      });
      up.on("error", () => {
        if (!res.headersSent) res.writeHead(502, { Connection: "close" });
        res.end("EgressBridgeError");
      });
      req.pipe(up);
    });
    server.on("connect", (req, clientSock, head) => {
      if (!req.url || /[\x00-\x20\x7f]/.test(req.url)) {
        clientSock.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
        clientSock.destroy();
        return;
      }
      const upSock = net.connect({ path: egressSock }, () => {
        const authLine = egressAuth ? `Proxy-Authorization: ${egressAuth}\r\n` : "";
        upSock.write(`CONNECT ${req.url} HTTP/1.1\r\nHost: ${req.url}\r\n${authLine}\r\n`);
        if (head.byteLength > 0) upSock.write(head);
        upSock.pipe(clientSock);
        clientSock.pipe(upSock);
      });
      upSock.on("error", () => {
        if (!clientSock.destroyed) {
          clientSock.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
          clientSock.destroy();
        }
      });
      clientSock.on("error", () => upSock.destroy());
    });

    await new Promise<void>((resolve, reject) => {
      server!.once("error", reject);
      server!.listen(0, "127.0.0.1", () => {
        server!.off("error", reject);
        const addr = server!.address();
        const port = typeof addr === "object" && addr ? addr.port : 0;
        const url = `http://127.0.0.1:${port}`;
        childEnv.HTTP_PROXY = url;
        childEnv.HTTPS_PROXY = url;
        childEnv.ALL_PROXY = url;
        childEnv.http_proxy = url;
        childEnv.https_proxy = url;
        childEnv.NODE_USE_ENV_PROXY = "1";
        childEnv.NO_PROXY = `127.0.0.1:${port}`;
        childEnv.no_proxy = `127.0.0.1:${port}`;
        resolve();
      });
    });
  }

  const [cmd, ...args] = childArgv;
  const child = spawn(cmd, args, { env: childEnv, stdio: "inherit", shell: false });
  const forwardSig = (sig: NodeJS.Signals) => {
    try { child.kill(sig); } catch { /* ignore */ }
  };
  process.on("SIGTERM", () => forwardSig("SIGTERM"));
  process.on("SIGINT", () => forwardSig("SIGINT"));

  const code = await new Promise<number>((resolve) => {
    child.on("error", (err) => {
      process.stderr.write(`sandbox-exec-shim spawn error: ${err.message}\n`);
      resolve(127);
    });
    child.once("close", (exitCode, signal) => {
      resolve(typeof exitCode === "number" ? exitCode : signal ? 128 : 1);
    });
  });

  if (server) {
    await new Promise<void>((resolve) => {
      server!.closeAllConnections?.();
      server!.close(() => resolve());
    });
  }
  process.exit(code);
}

void main();
