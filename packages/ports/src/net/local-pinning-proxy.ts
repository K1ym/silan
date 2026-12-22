import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { peekAllowlistedConnectTunnel, resolveAndValidateHost, SsrfBlockedError, type SsrfPolicyOptions } from "./ssrf-dispatcher.ts";

export interface LocalPinningProxyOptions extends SsrfPolicyOptions {
  onBlocked?: (ev: { target: string; reason: string }) => void;
  canConnectAllowlistedTarget?: (target: { hostname: string; port: number }) => boolean;
  /**
   * Unconditional `(hostname, port)` allowlist enforced across BOTH `handleHttpRequest` AND `handleConnect`
   * (including public unicast targets, not only `isAllowlistedLocal`). Empty array `[]` denies all egress.
   */
  allowedOrigins?: ReadonlyArray<{ hostname: string; port: number }>;
  /**
   * Set `false` for non-browser OS-confined CLI egress proxies so Node.js `fetch` default
   * `sec-fetch-mode: cors` is not misclassified as an unverified browser subresource (`QA-E2-B1`).
   * Default `true` (strict browser SSRF Fetch-Metadata enforcement).
   */
  enforceBrowserFetchMetadata?: boolean;
}

const stripHostBrackets = (raw: string): string => {
  const s = raw.trim().toLowerCase();
  return s.startsWith("[") && s.endsWith("]") ? s.slice(1, -1) : s;
};

const sha256Buf = (text: string): Buffer => crypto.createHash("sha256").update(text, "utf8").digest();

function writeRawHttpError(socket: net.Socket, status: number, reason: string, extraHeaders = ""): void {
  if (socket.destroyed) return;
  socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\n${extraHeaders}\r\n`);
  socket.end();
}

/**
 * Per-session authenticated loopback HTTP/CONNECT forward proxy (`<= 220 LOC` security boundary).
 * Constant-time `sha256` `Proxy-Authorization` (`407`), single-lookup DNS pinning via `ssrf-dispatcher.ts`,
 * direct `net.connect({ host: pinnedIp, port })` (native SSE/HTTP2/WSS), and instant `Set<net.Socket>` teardown.
 */
export class LocalPinningProxy {
  readonly username: string;
  readonly password: string;
  private readonly expectedAuthHash: Buffer;
  private readonly policy: LocalPinningProxyOptions;
  private readonly sockets = new Set<net.Socket>();
  private readonly server: http.Server;
  private boundPort = 0;
  private boundSocketPath: string | null = null;
  private closed = false;

  constructor(policy: LocalPinningProxyOptions = {}) {
    this.policy = policy;
    this.username = `slp_${crypto.randomBytes(12).toString("hex")}`;
    this.password = crypto.randomBytes(24).toString("hex");
    this.expectedAuthHash = sha256Buf(`Basic ${Buffer.from(`${this.username}:${this.password}`, "utf8").toString("base64")}`);
    this.server = http.createServer((req, res) => { void this.handleHttpRequest(req, res); });
    this.server.on("connection", (sock) => this.trackSocket(sock));
    this.server.on("connect", (req, sock, head) => { void this.handleConnect(req, sock as net.Socket, head); });
  }

  get port(): number { return this.boundPort; }
  get proxyUrl(): string { return `http://127.0.0.1:${this.boundPort}`; }
  get activeSocketCount(): number { return this.sockets.size; }

  private trackSocket(sock: net.Socket): void {
    if (this.closed) { sock.destroy(); return; }
    this.sockets.add(sock);
    sock.once("close", () => this.sockets.delete(sock));
  }

  private isAuthorized(headerVal: string | string[] | undefined): boolean {
    const supplied = typeof headerVal === "string" ? headerVal.trim() : "";
    return crypto.timingSafeEqual(this.expectedAuthHash, sha256Buf(supplied));
  }

  private isOriginAllowed(hostname: string, port: number): boolean {
    if (this.policy.allowedOrigins === undefined) return true;
    const normHost = stripHostBrackets(hostname);
    return this.policy.allowedOrigins.some((o) => stripHostBrackets(o.hostname) === normHost && o.port === port);
  }

  get socketPath(): string | null { return this.boundSocketPath; }

  async startOnUnixSocket(socketPath: string): Promise<{ socketPath: string; username: string; password: string }> {
    if (!this.boundSocketPath) {
      try { fs.unlinkSync(socketPath); } catch { /* ignore */ }
      await new Promise<void>((resolve, reject) => {
        this.server.once("error", reject);
        this.server.listen(socketPath, () => {
          this.server.off("error", reject);
          if (process.platform !== "win32") fs.chmodSync(socketPath, 0o600);
          this.boundSocketPath = socketPath;
          resolve();
        });
      });
    }
    return { socketPath: this.boundSocketPath!, username: this.username, password: this.password };
  }

  async start(): Promise<{ host: string; port: number; proxyUrl: string; username: string; password: string }> {
    if (this.boundPort === 0) {
      await new Promise<void>((resolve, reject) => {
        this.server.once("error", reject);
        this.server.listen(0, "127.0.0.1", () => {
          this.server.off("error", reject);
          this.boundPort = (this.server.address() as AddressInfo).port;
          resolve();
        });
      });
    }
    return { host: "127.0.0.1", port: this.boundPort, proxyUrl: this.proxyUrl, username: this.username, password: this.password };
  }

  private async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (this.closed) { res.writeHead(503, { Connection: "close" }); res.end(); return; }
    if (!this.isAuthorized(req.headers["proxy-authorization"])) {
      res.writeHead(407, { "Proxy-Authenticate": 'Basic realm="silan-browser"', Connection: "close" });
      res.end("Proxy Authentication Required");
      return;
    }
    let targetUrl: URL;
    try { targetUrl = new URL(req.url ?? ""); } catch { res.writeHead(400, { Connection: "close" }); res.end("Bad URL"); return; }
    if (targetUrl.protocol !== "http:" && targetUrl.protocol !== "https:") {
      this.policy.onBlocked?.({ target: targetUrl.protocol, reason: "disallowed_scheme" });
      res.writeHead(403, { Connection: "close" }); res.end("SsrfBlocked"); return;
    }
    const port = targetUrl.port ? Number(targetUrl.port) : targetUrl.protocol === "https:" ? 443 : 80;
    if (!this.isOriginAllowed(targetUrl.hostname, port)) {
      this.policy.onBlocked?.({ target: `${targetUrl.hostname}:${port}`, reason: "origin_not_allowlisted" });
      res.writeHead(403, { Connection: "close" }); res.end("EgressOriginDenied"); return;
    }
    let validated;
    const checkFetchMeta = this.policy.enforceBrowserFetchMetadata !== false;
    try {
      validated = await resolveAndValidateHost({
        scheme: targetUrl.protocol, hostname: targetUrl.hostname, port,
        originHeader: typeof req.headers.origin === "string" ? req.headers.origin : undefined,
        refererHeader: typeof req.headers.referer === "string" ? req.headers.referer : undefined,
        secFetchMode: checkFetchMeta && typeof req.headers["sec-fetch-mode"] === "string" ? req.headers["sec-fetch-mode"] : undefined,
        secFetchSite: checkFetchMeta && typeof req.headers["sec-fetch-site"] === "string" ? req.headers["sec-fetch-site"] : undefined,
        ...this.policy,
      });
    } catch (err) {
      this.policy.onBlocked?.({ target: `${targetUrl.hostname}:${port}`, reason: err instanceof SsrfBlockedError ? err.reason : "resolve_failed" });
      res.writeHead(403, { Connection: "close" }); res.end(err instanceof Error ? err.message : "SsrfBlocked"); return;
    }
    const forwardHeaders: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) {
      const low = k.toLowerCase();
      if (low === "proxy-authorization" || low === "proxy-connection") continue;
      forwardHeaders[k] = v;
    }
    forwardHeaders.host = targetUrl.host;
    const upstream = http.request({
      host: validated.pinnedIp, family: validated.family, port, method: req.method,
      path: `${targetUrl.pathname}${targetUrl.search}`, headers: forwardHeaders,
      createConnection: (_opts, cb) => {
        const sock = net.connect({ host: validated.pinnedIp, port, family: validated.family });
        this.trackSocket(sock);
        if (cb) cb(null, sock);
        return sock;
      },
    });
    upstream.on("response", (upRes) => {
      if (res.writableEnded) return;
      res.writeHead(upRes.statusCode ?? 502, upRes.headers);
      upRes.pipe(res);
    });
    upstream.on("error", () => { if (!res.headersSent) res.writeHead(502, { Connection: "close" }); res.end("Bad Gateway"); });
    req.on("aborted", () => upstream.destroy());
    req.pipe(upstream);
  }

  private async handleConnect(req: http.IncomingMessage, clientSocket: net.Socket, head: Buffer): Promise<void> {
    this.trackSocket(clientSocket);
    if (this.closed) return writeRawHttpError(clientSocket, 503, "Service Unavailable");
    if (!this.isAuthorized(req.headers["proxy-authorization"])) {
      return writeRawHttpError(clientSocket, 407, "Proxy Authentication Required", 'Proxy-Authenticate: Basic realm="silan-browser"\r\n');
    }
    const rawTarget = (req.url ?? "").trim();
    const lastColon = rawTarget.lastIndexOf(":");
    if (lastColon <= 0) return writeRawHttpError(clientSocket, 400, "Bad Request");
    const hostname = rawTarget.slice(0, lastColon);
    const port = Number(rawTarget.slice(lastColon + 1));
    if (!Number.isInteger(port) || port < 1 || port > 65535) return writeRawHttpError(clientSocket, 400, "Bad Request");
    if (!this.isOriginAllowed(hostname, port)) {
      this.policy.onBlocked?.({ target: rawTarget, reason: "origin_not_allowlisted" });
      return writeRawHttpError(clientSocket, 403, "Forbidden");
    }
    const checkFetchMeta = this.policy.enforceBrowserFetchMetadata !== false;
    let validated;
    try {
      validated = await resolveAndValidateHost({
        scheme: "connect:", hostname, port,
        originHeader: typeof req.headers.origin === "string" ? req.headers.origin : undefined,
        refererHeader: typeof req.headers.referer === "string" ? req.headers.referer : undefined,
        secFetchMode: checkFetchMeta && typeof req.headers["sec-fetch-mode"] === "string" ? req.headers["sec-fetch-mode"] : undefined,
        secFetchSite: checkFetchMeta && typeof req.headers["sec-fetch-site"] === "string" ? req.headers["sec-fetch-site"] : undefined,
        ...this.policy,
      });
    } catch (err) {
      this.policy.onBlocked?.({ target: rawTarget, reason: err instanceof SsrfBlockedError ? err.reason : "resolve_failed" });
      return writeRawHttpError(clientSocket, 403, "Forbidden");
    }
    let initialPayload = head;
    let establishedSent = false;
    if (validated.isAllowlistedLocal) {
      if (this.policy.canConnectAllowlistedTarget && !this.policy.canConnectAllowlistedTarget({ hostname, port })) {
        this.policy.onBlocked?.({ target: rawTarget, reason: "cross_origin_local_connect" });
        return writeRawHttpError(clientSocket, 403, "Forbidden");
      }
      if (checkFetchMeta) {
        if (this.closed || clientSocket.destroyed) return;
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        establishedSent = true;
        const peek = await peekAllowlistedConnectTunnel({ clientSocket, head, hostname, port, allowlist: this.policy.localAllowlist });
        if (!peek.allowed) {
          this.policy.onBlocked?.({ target: rawTarget, reason: peek.reason });
          writeRawHttpError(clientSocket, 403, "Forbidden");
          clientSocket.once("finish", () => clientSocket.destroy());
          return;
        }
        initialPayload = peek.buffered;
      }
    }
    const upstream = net.connect({ host: validated.pinnedIp, port, family: validated.family }, () => {
      if (this.closed || clientSocket.destroyed) { upstream.destroy(); return; }
      if (!establishedSent) clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (initialPayload.byteLength > 0) upstream.write(initialPayload);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
      if (establishedSent) clientSocket.resume();
    });
    this.trackSocket(upstream);
    upstream.on("error", () => { if (!clientSocket.destroyed) clientSocket.destroy(); });
    clientSocket.on("error", () => { if (!upstream.destroyed) upstream.destroy(); });
  }

  destroyAllSockets(): void {
    for (const sock of [...this.sockets]) {
      try { sock.destroy(); } catch { /* ignore */ }
    }
    this.sockets.clear();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.destroyAllSockets();
    if (this.server.listening) {
      await new Promise<void>((resolve) => {
        this.server.closeAllConnections?.();
        this.server.close(() => resolve());
      });
    }
    if (this.boundSocketPath) {
      try { fs.unlinkSync(this.boundSocketPath); } catch { /* ignore */ }
      this.boundSocketPath = null;
    }
  }
}
