import dns from "node:dns";
import type net from "node:net";
import os from "node:os";
import ipaddr from "ipaddr.js";
import { Agent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from "undici";

export const BLOCKED_NON_WEB_PORTS = new Set([22, 25, 465, 587, 3306, 5432, 6379]);
export type NetDnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export class SsrfBlockedError extends Error {
  readonly code = "SsrfBlocked";
  readonly status = 403;
  readonly reason: string;
  constructor(reason: string, detail?: string) {
    super(detail ? `SsrfBlocked(${reason}): ${detail}` : `SsrfBlocked(${reason})`);
    this.name = "SsrfBlockedError";
    this.reason = reason;
  }
}

export interface SsrfPolicyOptions {
  daemonHost?: string;
  daemonPort?: number;
  localAllowlist?: readonly string[];
  allowPrivateLan?: boolean;
  allowGatewayCgnat?: boolean;
  maxRedirects?: number;
  dnsLookup?: NetDnsLookupFn;
}

export interface ValidatedHostTarget {
  pinnedIp: string;
  family: 4 | 6;
  allIps: string[];
  isAllowlistedLocal: boolean;
}

const stripBrackets = (raw: string): string => {
  const s = raw.trim();
  return s.startsWith("[") && s.endsWith("]") ? s.slice(1, -1) : s;
};

const defaultPortForScheme = (scheme: string): number => (scheme === "https:" || scheme === "wss:" ? 443 : 80);

export function normalizeOriginTuple(raw: string): { scheme: string; hostname: string; port: number; origin: string } | null {
  try {
    const u = new URL(raw);
    const scheme = u.protocol === "wss:" ? "https:" : u.protocol === "ws:" ? "http:" : u.protocol;
    if (scheme !== "http:" && scheme !== "https:") return null;
    const hostname = stripBrackets(u.hostname).toLowerCase();
    const port = u.port ? Number(u.port) : defaultPortForScheme(scheme);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { scheme, hostname, port, origin: `${scheme}//${hostname.includes(":") ? `[${hostname}]` : hostname}:${port}` };
  } catch {
    return null;
  }
}

/** Strict loopback-only check for human-configured `localAllowlist` entries (`127.0.0.1`, `[::1]`, `localhost`). */
export function isStrictLoopbackHost(hostname: string): boolean {
  const h = stripBrackets(hostname).toLowerCase();
  return h === "127.0.0.1" || h === "::1" || h === "localhost";
}

/** Validates human-supplied `localAllowlist` entries strictly to loopback hosts on unblocked non-daemon ports. */
export function assertValidLocalAllowlist(
  entries: readonly string[] | undefined,
  opts?: { daemonHost?: string; daemonPort?: number },
): void {
  if (!entries || entries.length === 0) return;
  for (const raw of entries) {
    let parsedScheme: string;
    try {
      parsedScheme = new URL(raw).protocol;
    } catch {
      throw new SsrfBlockedError("invalid_local_allowlist", `invalid allowlist origin '${raw}'`);
    }
    if (parsedScheme !== "http:" && parsedScheme !== "https:") {
      throw new SsrfBlockedError("invalid_local_allowlist", `allowlist origin must use http: or https: ('${raw}')`);
    }
    const norm = normalizeOriginTuple(raw);
    if (!norm) {
      throw new SsrfBlockedError("invalid_local_allowlist", `invalid allowlist origin '${raw}'`);
    }
    if (!isStrictLoopbackHost(norm.hostname)) {
      throw new SsrfBlockedError(
        "non_loopback_allowlist",
        `localAllowlist entry '${raw}' must target loopback (127.0.0.1, [::1], or localhost)`,
      );
    }
    if (BLOCKED_NON_WEB_PORTS.has(norm.port)) {
      throw new SsrfBlockedError("blocked_port", `localAllowlist port ${norm.port} is blocked`);
    }
    if (isDaemonSelfTarget(norm.hostname, norm.port, [], opts?.daemonHost, opts?.daemonPort)) {
      throw new SsrfBlockedError("daemon_self_port", `localAllowlist cannot target Silan daemon port ${norm.port}`);
    }
  }
}

/** Shared `ipaddr.js` strict `unicast` whitelist: unwraps IPv4-mapped IPv6 via `ipaddr.process()` and checks NAT64/6to4. */
export function isPublicUnicastIp(rawIp: string): boolean {
  const clean = stripBrackets(rawIp);
  if (!clean || clean.includes("%") || !ipaddr.isValid(clean)) return false;
  try {
    const rawParsed = ipaddr.parse(clean);
    if (rawParsed.kind() === "ipv6") {
      const b = (rawParsed as ipaddr.IPv6).toByteArray();
      if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && new ipaddr.IPv4(b.slice(12, 16)).range() !== "unicast") return false;
      if (b[0] === 0x20 && b[1] === 0x02 && new ipaddr.IPv4(b.slice(2, 6)).range() !== "unicast") return false;
    }
    return ipaddr.process(clean).range() === "unicast";
  } catch {
    return false;
  }
}

/** Permanently blocks cloud IMDS IPs (IPv4 169.254.169.254, Alibaba 100.100.100.200, AWS IPv6 fd00:ec2::254). */
export function isBlockedCloudMetadataIp(rawIp: string): boolean {
  const clean = stripBrackets(rawIp.split("%")[0] ?? "").toLowerCase();
  if (!clean || !ipaddr.isValid(clean)) return false;
  try {
    const processed = ipaddr.process(clean);
    if (processed.kind() === "ipv4") {
      const s = processed.toString();
      return s === "169.254.169.254" || s === "100.100.100.200";
    }
    const norm = processed.toNormalizedString();
    return norm === "fd00:0ec2:0000:0000:0000:0000:0000:0254" || norm === "fd00:ec2:0:0:0:0:0:254";
  } catch {
    return false;
  }
}

/** Private RFC1918 / RFC4193 LAN check (strictly excludes loopback, linkLocal/IMDS 169.254.169.254, fd00:ec2::254, unspecified). */
export function isPrivateLanIp(rawIp: string): boolean {
  const clean = stripBrackets(rawIp);
  if (!clean || clean.includes("%") || !ipaddr.isValid(clean) || isBlockedCloudMetadataIp(clean)) return false;
  try {
    const r = ipaddr.process(clean).range();
    return r === "private" || r === "uniqueLocal";
  } catch {
    return false;
  }
}

export function isAllowedDestinationIp(rawIp: string, allowPrivateLan = false, allowGatewayCgnat = false): boolean {
  if (isBlockedCloudMetadataIp(rawIp)) return false;
  if (isPublicUnicastIp(rawIp)) return true;
  if (allowPrivateLan && isPrivateLanIp(rawIp)) return true;
  if (allowGatewayCgnat) {
    const clean = stripBrackets(rawIp);
    if (clean && !clean.includes("%") && ipaddr.isValid(clean)) {
      try {
        return ipaddr.process(clean).range() === "carrierGradeNat";
      } catch {
        return false;
      }
    }
  }
  return false;
}

function getLocalInterfaceNormalizedIps(): Set<string> {
  const out = new Set<string>();
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      const clean = stripBrackets(entry.address.split("%")[0] ?? "").toLowerCase();
      if (!clean || !ipaddr.isValid(clean)) continue;
      try {
        out.add(ipaddr.parse(clean).toNormalizedString());
        out.add(ipaddr.process(clean).toNormalizedString());
      } catch {
        // Ignore unparseable interface addresses
      }
    }
  }
  return out;
}

function isLoopbackOrDaemonIp(rawIp: string, daemonHost?: string): boolean {
  const clean = stripBrackets(rawIp.split("%")[0] ?? "").toLowerCase();
  const cleanDh = daemonHost ? stripBrackets(daemonHost.split("%")[0] ?? "").toLowerCase() : "";
  if (cleanDh && clean === cleanDh) return true;
  if (!ipaddr.isValid(clean)) return false;
  try {
    const parsed = ipaddr.parse(clean);
    const processed = ipaddr.process(clean);
    const r = processed.range();
    if (r === "loopback" || r === "unspecified") return true;
    const normParsed = parsed.toNormalizedString();
    const normProcessed = processed.toNormalizedString();
    if (cleanDh && ipaddr.isValid(cleanDh)) {
      const dhProcessed = ipaddr.process(cleanDh).toNormalizedString();
      if (normProcessed === dhProcessed) return true;
    }
    const localIps = getLocalInterfaceNormalizedIps();
    return localIps.has(normParsed) || localIps.has(normProcessed);
  } catch {
    return false;
  }
}

export function isDaemonSelfTarget(
  hostname: string,
  port: number,
  resolvedIps: readonly string[],
  daemonHost?: string,
  daemonPort?: number,
): boolean {
  if (!daemonPort || port !== daemonPort) return false;
  const h = stripBrackets(hostname).toLowerCase();
  const dh = daemonHost ? stripBrackets(daemonHost).toLowerCase() : "";
  if (h === "localhost" || h.endsWith(".localhost") || (dh && h === dh) || isLoopbackOrDaemonIp(h, dh)) return true;
  return resolvedIps.some((ip) => isLoopbackOrDaemonIp(ip, dh));
}

export function matchesExactLocalAllowlist(params: {
  scheme: string;
  hostname: string;
  port: number;
  allowlist?: readonly string[];
  originHeader?: string;
  refererHeader?: string;
  secFetchMode?: string;
  secFetchSite?: string;
}): boolean {
  if (!params.allowlist || params.allowlist.length === 0) return false;
  const reqHost = stripBrackets(params.hostname).toLowerCase();
  const reqScheme = params.scheme === "wss:" ? "https:" : params.scheme === "ws:" ? "http:" : params.scheme;
  let matchedOrigin: string | null = null;
  for (const entry of params.allowlist) {
    const norm = normalizeOriginTuple(entry);
    if (
      norm &&
      isStrictLoopbackHost(norm.hostname) &&
      !BLOCKED_NON_WEB_PORTS.has(norm.port) &&
      (reqScheme === "connect:" || norm.scheme === reqScheme) &&
      norm.hostname === reqHost &&
      norm.port === params.port
    ) {
      matchedOrigin = norm.origin;
      break;
    }
  }
  if (!matchedOrigin) return false;
  const sfs = params.secFetchSite?.trim().toLowerCase();
  const sfm = params.secFetchMode?.trim().toLowerCase();
  if (sfs && sfs !== "same-origin" && sfs !== "none") {
    throw new SsrfBlockedError("cross_origin_local_subresource", `cross-origin Sec-Fetch-Site '${sfs}' to allowlisted local origin blocked`);
  }
  const isTopLevelNav = sfm === "navigate";
  const checks = isTopLevelNav ? [params.originHeader] : [params.originHeader, params.refererHeader];
  let hasVerifiedSameOriginHeader = false;
  for (const hdr of checks) {
    if (hdr === undefined) continue;
    const trimmed = hdr.trim();
    if (!trimmed || trimmed.toLowerCase() === "null") {
      throw new SsrfBlockedError("cross_origin_local_subresource", "opaque null origin/referer to allowlisted local origin blocked");
    }
    const hdrNorm = normalizeOriginTuple(trimmed);
    if (!hdrNorm || hdrNorm.origin !== matchedOrigin) {
      throw new SsrfBlockedError("cross_origin_local_subresource", "cross-origin fetch to allowlisted local origin blocked");
    }
    hasVerifiedSameOriginHeader = true;
  }
  if (sfm || sfs) {
    const allowedNav = isTopLevelNav && (sfs === "none" || sfs === "same-origin");
    const allowedSubresource = !isTopLevelNav && ((hasVerifiedSameOriginHeader && (!sfs || sfs === "same-origin")) || sfs === "same-origin");
    if (!allowedNav && !allowedSubresource) {
      throw new SsrfBlockedError("cross_origin_local_subresource", "unverified cross-origin request to allowlisted local origin blocked");
    }
  }
  return true;
}

export async function resolveAndValidateHost(
  params: {
    scheme: string;
    hostname: string;
    port: number;
    originHeader?: string;
    refererHeader?: string;
    secFetchMode?: string;
    secFetchSite?: string;
  } & SsrfPolicyOptions,
): Promise<ValidatedHostTarget> {
  const cleanHost = stripBrackets(params.hostname).toLowerCase();
  if (!cleanHost) throw new SsrfBlockedError("empty_host");
  if (BLOCKED_NON_WEB_PORTS.has(params.port)) throw new SsrfBlockedError("blocked_port", `port ${params.port}`);
  if (isDaemonSelfTarget(cleanHost, params.port, [], params.daemonHost, params.daemonPort)) {
    throw new SsrfBlockedError("daemon_self_port", "Silan daemon port is permanently blocked");
  }
  const allowlisted = matchesExactLocalAllowlist({
    scheme: params.scheme,
    hostname: cleanHost,
    port: params.port,
    allowlist: params.localAllowlist,
    originHeader: params.originHeader,
    refererHeader: params.refererHeader,
    secFetchMode: params.secFetchMode,
    secFetchSite: params.secFetchSite,
  });
  const records = ipaddr.isValid(cleanHost)
    ? [{ address: ipaddr.parse(cleanHost).toNormalizedString(), family: ipaddr.parse(cleanHost).kind() === "ipv6" ? 6 : 4 }]
    : await (params.dnsLookup ?? ((h: string) => dns.promises.lookup(h, { all: true, verbatim: true })))(cleanHost);
  if (!records || records.length === 0) throw new SsrfBlockedError("dns_empty", cleanHost);
  const allIps = records.map((r) => stripBrackets(r.address));
  if (isDaemonSelfTarget(cleanHost, params.port, allIps, params.daemonHost, params.daemonPort)) throw new SsrfBlockedError("daemon_self_port", "resolved IP targets Silan daemon port");
  if (allIps.some((ip) => isBlockedCloudMetadataIp(ip))) {
    throw new SsrfBlockedError("blocked_metadata_ip", `blocked cloud metadata IP (${allIps.join(",")})`);
  }
  if (allowlisted) {
    if (allIps.some((ip) => !ipaddr.isValid(ip) || ipaddr.process(ip).range() !== "loopback")) {
      throw new SsrfBlockedError("non_loopback_allowlist_resolution", `allowlisted loopback host resolved to non-loopback IP (${allIps.join(",")})`);
    }
  } else if (allIps.some((ip) => !isAllowedDestinationIp(ip, params.allowPrivateLan, params.allowGatewayCgnat))) {
    throw new SsrfBlockedError("non_unicast_ip", `blocked non-unicast destination (${allIps.join(",")})`);
  }
  return { pinnedIp: stripBrackets(records[0].address), family: records[0].family === 6 ? 6 : 4, allIps, isAllowlistedLocal: allowlisted };
}

/**
 * Single-lookup `ipaddr.js` strict unicast/LAN DNS-pinned resolver for raw TCP protocols (IMAP/SMTP).
 * Permanently blocks Silan's own `daemonPort` even when `allowPrivateLan: true` or `localAllowlist` is set,
 * permanently blocks IMDS `169.254.169.254` / `linkLocal`, and pins a single resolved IP so zero DNS-rebinding TOCTOU occurs.
 */
export async function resolveAndPinTcpTarget(
  params: {
    hostname: string;
    port: number;
  } & SsrfPolicyOptions,
): Promise<ValidatedHostTarget> {
  const cleanHost = stripBrackets(params.hostname).toLowerCase();
  if (!cleanHost) throw new SsrfBlockedError("empty_host");
  if (!Number.isInteger(params.port) || params.port < 1 || params.port > 65535) {
    throw new SsrfBlockedError("invalid_port", `port ${params.port}`);
  }
  if (isDaemonSelfTarget(cleanHost, params.port, [], params.daemonHost, params.daemonPort)) {
    throw new SsrfBlockedError("daemon_self_port", "Silan daemon port is permanently blocked");
  }
  let allowlistedLocal = false;
  for (const entry of params.localAllowlist ?? []) {
    const norm = normalizeOriginTuple(entry);
    if (norm && isStrictLoopbackHost(norm.hostname) && norm.hostname === cleanHost && norm.port === params.port) {
      allowlistedLocal = true;
      break;
    }
  }
  const records = ipaddr.isValid(cleanHost)
    ? [{ address: ipaddr.parse(cleanHost).toNormalizedString(), family: ipaddr.parse(cleanHost).kind() === "ipv6" ? 6 : 4 }]
    : await (params.dnsLookup ?? ((h: string) => dns.promises.lookup(h, { all: true, verbatim: true })))(cleanHost);
  if (!records || records.length === 0) throw new SsrfBlockedError("dns_empty", cleanHost);
  const allIps = records.map((r) => stripBrackets(r.address));
  if (isDaemonSelfTarget(cleanHost, params.port, allIps, params.daemonHost, params.daemonPort)) {
    throw new SsrfBlockedError("daemon_self_port", "resolved IP targets Silan daemon port");
  }
  if (allIps.some((ip) => isBlockedCloudMetadataIp(ip))) {
    throw new SsrfBlockedError("blocked_metadata_ip", `blocked cloud metadata TCP destination (${allIps.join(",")})`);
  }
  if (allowlistedLocal) {
    if (allIps.some((ip) => !ipaddr.isValid(ip) || ipaddr.process(ip).range() !== "loopback")) {
      throw new SsrfBlockedError("non_loopback_allowlist_resolution", `allowlisted loopback TCP host resolved to non-loopback IP (${allIps.join(",")})`);
    }
  } else if (allIps.some((ip) => !isAllowedDestinationIp(ip, params.allowPrivateLan, params.allowGatewayCgnat))) {
    throw new SsrfBlockedError("non_unicast_ip", `blocked non-unicast TCP destination (${allIps.join(",")})`);
  }
  return {
    pinnedIp: stripBrackets(records[0].address),
    family: records[0].family === 6 ? 6 : 4,
    allIps,
    isAllowlistedLocal: allowlistedLocal,
  };
}

export function createSsrfSafeFetch(
  policy: SsrfPolicyOptions = {},
  internalOpts?: { fetchImpl?: typeof undiciFetch },
): (input: string | URL, init?: RequestInit) => Promise<Response> {
  const doFetch = internalOpts?.fetchImpl ?? undiciFetch;
  return async (input: string | URL, init?: RequestInit): Promise<Response> => {
    let cur = new URL(typeof input === "string" ? input : input.toString());
    let headers = new Headers(init?.headers ?? {});
    let prevWasAllowlistedLocal = false;
    const maxRedirects = policy.maxRedirects !== undefined ? Math.max(0, Math.min(3, Math.floor(policy.maxRedirects))) : 3;
    for (let hop = 0; hop <= maxRedirects; hop++) {
      if (cur.protocol !== "http:" && cur.protocol !== "https:") throw new SsrfBlockedError("disallowed_scheme", cur.protocol);
      const port = cur.port ? Number(cur.port) : defaultPortForScheme(cur.protocol);
      const resolved = await resolveAndValidateHost({ scheme: cur.protocol, hostname: cur.hostname, port, originHeader: headers.get("origin") ?? undefined, refererHeader: headers.get("referer") ?? undefined, ...policy });
      if (hop > 0 && !prevWasAllowlistedLocal && resolved.isAllowlistedLocal) {
        throw new SsrfBlockedError("cross_origin_local_redirect", `redirect from non-local origin to allowlisted local origin (${cur.origin}) blocked`);
      }
      prevWasAllowlistedLocal = resolved.isAllowlistedLocal;
      const agent = new Agent({
        connect: {
          lookup: (_h, opts, cb) => {
            if (opts && typeof opts === "object" && (opts as { all?: boolean }).all) (cb as (err: null, addrs: Array<{ address: string; family: number }>) => void)(null, [{ address: resolved.pinnedIp, family: resolved.family }]);
            else cb(null, resolved.pinnedIp, resolved.family);
          },
        },
      });
      let res: Awaited<ReturnType<typeof undiciFetch>>;
      try { res = await doFetch(cur, { ...(init as unknown as UndiciRequestInit), headers: [...headers.entries()], redirect: "manual", dispatcher: agent }); } catch (err) { void agent.destroy().catch(() => {}); throw err; }
      void agent.close().catch(() => {});
      if (res.status < 300 || res.status >= 400 || !res.headers.get("location")) return res as unknown as Response;
      await res.body?.cancel().catch(() => {});
      if (hop >= maxRedirects) throw new SsrfBlockedError("too_many_redirects", `exceeded ${maxRedirects} validated hops`);
      const next = new URL(res.headers.get("location")!, cur);
      if (cur.protocol === "https:" && next.protocol === "http:") throw new SsrfBlockedError("https_downgrade");
      if (next.origin !== cur.origin) {
        headers = new Headers(headers);
        headers.delete("authorization"); headers.delete("proxy-authorization"); headers.delete("cookie");
        headers.delete("x-api-key"); headers.delete("x-goog-api-key"); headers.delete("api-key");
      }
      cur = next;
    }
    throw new SsrfBlockedError("too_many_redirects");
  };
}

const MAX_CONNECT_PEEK_BYTES = 16 * 1024;
const HTTP_METHOD_PREFIX_RX = /^(?:GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS|TRACE|CONNECT) /;
const HTTP_METHOD_PARTIAL_RX = /^(?:G|GE|GET|P|PO|POS|POST|PU|PUT|PA|PAT|PATC|PATCH|D|DE|DEL|DELE|DELET|DELETE|H|HE|HEA|HEAD|O|OP|OPT|OPTI|OPTIO|OPTION|OPTIONS|T|TR|TRA|TRAC|TRACE|C|CO|CON|CONN|CONNE|CONNEC|CONNECT)$/;

/**
 * Peeks the first bytes sent inside an allowlisted local `CONNECT` tunnel after `200 Connection Established`:
 * - Non-HTTP / TLS payloads (e.g., TLS ClientHello `0x16 ...`) pass through immediately.
 * - Plaintext HTTP / WebSocket Upgrade requests are buffered up to `\r\n\r\n` (max 16 KB) and rejected if `Origin`
 *   is missing, `"null"`, or does not match an allowlisted origin for `(hostname, port)`.
 */
export function peekAllowlistedConnectTunnel(params: {
  clientSocket: net.Socket;
  head: Buffer;
  hostname: string;
  port: number;
  allowlist?: readonly string[];
}): Promise<{ allowed: true; buffered: Buffer } | { allowed: false; reason: string }> {
  const { clientSocket, head, hostname, port, allowlist } = params;
  const cleanHost = stripBrackets(hostname).toLowerCase();
  const allowedOrigins = new Set<string>();
  for (const entry of allowlist ?? []) {
    const norm = normalizeOriginTuple(entry);
    if (norm && norm.hostname === cleanHost && norm.port === port) allowedOrigins.add(norm.origin);
  }

  return new Promise((resolve) => {
    const chunks: Buffer[] = head.byteLength > 0 ? [head] : [];
    let totalBytes = head.byteLength;
    let settled = false;

    const finish = (res: { allowed: true; buffered: Buffer } | { allowed: false; reason: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clientSocket.off("data", onData);
      clientSocket.off("end", onEndOrError);
      clientSocket.off("close", onEndOrError);
      clientSocket.off("error", onEndOrError);
      if (res.allowed) clientSocket.pause();
      resolve(res);
    };

    const evaluate = () => {
      if (totalBytes === 0) return;
      const buf = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, totalBytes);
      if (buf[0] < 0x41 || buf[0] > 0x5a) return finish({ allowed: true, buffered: buf });
      const headStr = buf.subarray(0, Math.min(buf.byteLength, 16)).toString("latin1");
      if (!headStr.includes(" ")) {
        if (buf.byteLength < 8 && HTTP_METHOD_PARTIAL_RX.test(headStr)) return;
        return finish({ allowed: true, buffered: buf });
      }
      if (!HTTP_METHOD_PREFIX_RX.test(headStr)) return finish({ allowed: true, buffered: buf });
      const headerEnd = buf.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        if (totalBytes > MAX_CONNECT_PEEK_BYTES) return finish({ allowed: false, reason: "connect_header_too_large" });
        return;
      }
      const headerLines = buf.subarray(0, headerEnd).toString("latin1").split("\r\n").slice(1);
      let originVal: string | undefined;
      let secFetchSite: string | undefined;
      for (const line of headerLines) {
        const colon = line.indexOf(":");
        if (colon <= 0) continue;
        const name = line.slice(0, colon).trim().toLowerCase();
        const val = line.slice(colon + 1).trim();
        if (name === "origin") originVal = val;
        else if (name === "sec-fetch-site") secFetchSite = val.toLowerCase();
      }
      if (!originVal || originVal.toLowerCase() === "null") return finish({ allowed: false, reason: "cross_origin_local_ws" });
      const originNorm = normalizeOriginTuple(originVal);
      if (!originNorm || !allowedOrigins.has(originNorm.origin)) return finish({ allowed: false, reason: "cross_origin_local_ws" });
      if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") return finish({ allowed: false, reason: "cross_origin_local_ws" });
      return finish({ allowed: true, buffered: buf });
    };

    const onData = (chunk: Buffer) => {
      chunks.push(chunk);
      totalBytes += chunk.byteLength;
      evaluate();
    };
    const onEndOrError = () => finish({ allowed: false, reason: "connect_closed_before_headers" });
    const timer = setTimeout(() => finish({ allowed: false, reason: "connect_peek_timeout" }), 5_000);
    timer.unref?.();

    clientSocket.on("data", onData);
    clientSocket.once("end", onEndOrError);
    clientSocket.once("close", onEndOrError);
    clientSocket.once("error", onEndOrError);
    if (head.byteLength > 0) evaluate();
  });
}
