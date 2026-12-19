import dns from "node:dns";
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

function normalizeOriginTuple(raw: string): { scheme: string; hostname: string; port: number; origin: string } | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const hostname = stripBrackets(u.hostname).toLowerCase();
    const port = u.port ? Number(u.port) : defaultPortForScheme(u.protocol);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { scheme: u.protocol, hostname, port, origin: `${u.protocol}//${hostname.includes(":") ? `[${hostname}]` : hostname}:${port}` };
  } catch {
    return null;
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

function isLoopbackOrDaemonIp(rawIp: string, daemonHost?: string): boolean {
  const clean = stripBrackets(rawIp).toLowerCase();
  if (daemonHost && clean === stripBrackets(daemonHost).toLowerCase()) return true;
  if (!ipaddr.isValid(clean)) return false;
  try {
    const r = ipaddr.process(clean).range();
    return r === "loopback" || r === "unspecified";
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
}): boolean {
  if (!params.allowlist || params.allowlist.length === 0) return false;
  const reqHost = stripBrackets(params.hostname).toLowerCase();
  const reqScheme = params.scheme === "wss:" ? "https:" : params.scheme === "ws:" ? "http:" : params.scheme;
  let matchedOrigin: string | null = null;
  for (const entry of params.allowlist) {
    const norm = normalizeOriginTuple(entry);
    if (norm && (reqScheme === "connect:" || norm.scheme === reqScheme) && norm.hostname === reqHost && norm.port === params.port) {
      matchedOrigin = norm.origin;
      break;
    }
  }
  if (!matchedOrigin) return false;
  const isTopLevelNav = params.secFetchMode === "navigate";
  const checks = isTopLevelNav ? [params.originHeader] : [params.originHeader, params.refererHeader];
  for (const hdr of checks) {
    if (!hdr || hdr === "null") continue;
    const hdrNorm = normalizeOriginTuple(hdr);
    if (!hdrNorm || hdrNorm.origin !== matchedOrigin) {
      throw new SsrfBlockedError("cross_origin_local_subresource", "cross-origin fetch to allowlisted local origin blocked");
    }
  }
  return true;
}

export async function resolveAndValidateHost(
  params: { scheme: string; hostname: string; port: number; originHeader?: string; refererHeader?: string; secFetchMode?: string } & SsrfPolicyOptions,
): Promise<ValidatedHostTarget> {
  const cleanHost = stripBrackets(params.hostname).toLowerCase();
  if (!cleanHost) throw new SsrfBlockedError("empty_host");
  if (BLOCKED_NON_WEB_PORTS.has(params.port)) throw new SsrfBlockedError("blocked_port", `port ${params.port}`);
  if (isDaemonSelfTarget(cleanHost, params.port, [], params.daemonHost, params.daemonPort)) {
    throw new SsrfBlockedError("daemon_self_port", "Silan daemon port is permanently blocked");
  }
  const allowlisted = matchesExactLocalAllowlist({ scheme: params.scheme, hostname: cleanHost, port: params.port, allowlist: params.localAllowlist, originHeader: params.originHeader, refererHeader: params.refererHeader, secFetchMode: params.secFetchMode });
  const records = ipaddr.isValid(cleanHost)
    ? [{ address: cleanHost, family: ipaddr.parse(cleanHost).kind() === "ipv6" ? 6 : 4 }]
    : await (params.dnsLookup ?? ((h: string) => dns.promises.lookup(h, { all: true, verbatim: true })))(cleanHost);
  if (!records || records.length === 0) throw new SsrfBlockedError("dns_empty", cleanHost);
  const allIps = records.map((r) => stripBrackets(r.address));
  if (isDaemonSelfTarget(cleanHost, params.port, allIps, params.daemonHost, params.daemonPort)) throw new SsrfBlockedError("daemon_self_port", "resolved IP targets Silan daemon port");
  if (!allowlisted && allIps.some((ip) => !isPublicUnicastIp(ip))) throw new SsrfBlockedError("non_unicast_ip", `blocked non-unicast destination (${allIps.join(",")})`);
  return { pinnedIp: stripBrackets(records[0].address), family: records[0].family === 6 ? 6 : 4, allIps, isAllowlistedLocal: allowlisted };
}

export function createSsrfSafeFetch(policy: SsrfPolicyOptions = {}): (input: string | URL, init?: RequestInit) => Promise<Response> {
  return async (input: string | URL, init?: RequestInit): Promise<Response> => {
    let cur = new URL(typeof input === "string" ? input : input.toString());
    let headers = new Headers(init?.headers ?? {});
    for (let hop = 0; hop <= 3; hop++) {
      if (cur.protocol !== "http:" && cur.protocol !== "https:") throw new SsrfBlockedError("disallowed_scheme", cur.protocol);
      const port = cur.port ? Number(cur.port) : defaultPortForScheme(cur.protocol);
      const resolved = await resolveAndValidateHost({ scheme: cur.protocol, hostname: cur.hostname, port, originHeader: headers.get("origin") ?? undefined, refererHeader: headers.get("referer") ?? undefined, ...policy });
      const agent = new Agent({
        connect: {
          lookup: (_h, opts, cb) => {
            if (opts && typeof opts === "object" && (opts as { all?: boolean }).all) (cb as (err: null, addrs: Array<{ address: string; family: number }>) => void)(null, [{ address: resolved.pinnedIp, family: resolved.family }]);
            else cb(null, resolved.pinnedIp, resolved.family);
          },
        },
      });
      let res: Awaited<ReturnType<typeof undiciFetch>>;
      try { res = await undiciFetch(cur, { ...(init as unknown as UndiciRequestInit), headers: [...headers.entries()], redirect: "manual", dispatcher: agent }); } catch (err) { void agent.destroy().catch(() => {}); throw err; }
      void agent.close().catch(() => {});
      if (res.status < 300 || res.status >= 400 || !res.headers.get("location")) return res as unknown as Response;
      await res.body?.cancel().catch(() => {});
      if (hop === 3) throw new SsrfBlockedError("too_many_redirects", "exceeded 3 validated hops");
      const next = new URL(res.headers.get("location")!, cur);
      if (cur.protocol === "https:" && next.protocol === "http:") throw new SsrfBlockedError("https_downgrade");
      if (next.origin !== cur.origin) {
        headers = new Headers(headers);
        headers.delete("authorization"); headers.delete("proxy-authorization"); headers.delete("cookie");
      }
      cur = next;
    }
    throw new SsrfBlockedError("too_many_redirects");
  };
}
