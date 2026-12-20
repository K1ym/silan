import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Frame, type Page, type Route } from "playwright-core";
import type { DomWitnessField } from "../../../contracts/src/index.ts";
import type { CapToken, Microkernel } from "../../../kernel/src/index.ts";
import { zeroBuffer, type CredentialVault, type PreSendSecretScanner } from "../../../secrets/src/index.ts";
import { PathGuard } from "../fs/index.ts";
import {
  BLOCKED_NON_WEB_PORTS,
  isDaemonSelfTarget,
  isPublicUnicastIp,
  isStrictLoopbackHost,
  matchesExactLocalAllowlist,
  normalizeOriginTuple,
  SsrfBlockedError,
} from "../net/index.ts";
import { resolveActiveTargetLocator, type TargetLocatorSpec } from "./dom-witness.ts";

export interface ValidatedUploadFile {
  canonicalPath: string;
  mountRelativePath: string;
  sha256: string;
  byteLength: number;
  bytes: Buffer;
}

const MAX_UPLOAD_HASH_BYTES = 50 * 1024 * 1024;
const SCAN_WINDOW_BYTES = 1024 * 1024;
const SCAN_OVERLAP_BYTES = 1024;

function stripNullBytes(buf: Buffer): Buffer {
  let count = 0;
  for (let i = 0; i < buf.byteLength; i++) if (buf[i] !== 0) count++;
  const out = Buffer.allocUnsafe(count);
  let j = 0;
  for (let i = 0; i < buf.byteLength; i++) if (buf[i] !== 0) out[j++] = buf[i];
  return out;
}

/**
 * Scans the entire upload buffer via overlapping 1 MB windows (1 KB overlap) across both UTF-8
 * and NUL-stripped ASCII/UTF-16LE projections so secrets never fail open past size or NUL gates.
 */
export function scanBufferForSecrets(bytes: Buffer, scanner: PreSendSecretScanner): void {
  if (bytes.byteLength === 0) return;
  const step = SCAN_WINDOW_BYTES - SCAN_OVERLAP_BYTES;
  for (let offset = 0; offset < bytes.byteLength; offset += step) {
    const end = Math.min(bytes.byteLength, offset + SCAN_WINDOW_BYTES);
    const slice = bytes.subarray(offset, end);
    if (!scanner.scan(slice.toString("utf8")).clean) {
      throw new BrowserPortError("OutboundSecretBlocked", "Upload file contains a detected secret", 403);
    }
    if (slice.includes(0)) {
      const stripped = stripNullBytes(slice);
      if (stripped.byteLength > 0 && !scanner.scan(stripped.toString("utf8")).clean) {
        throw new BrowserPortError("OutboundSecretBlocked", "Upload file contains a detected secret", 403);
      }
    }
    if (end >= bytes.byteLength) break;
  }
}

/**
 * Validates every upload path strictly via `PathGuard.resolveAndValidate` + `PathGuard.readRegularFileChecked`
 * (enforcing `O_NONBLOCK` FIFO safety, `st.nlink === 1` `HardlinkDenied`, and parent `(dev, ino)` TOCTOU checks),
 * computes SHA-256, and scans the full buffer via overlapping 1 MB windows.
 */
export function validateAndHashUploadFiles(params: {
  rawPaths?: readonly string[] | null;
  mountedFolders: readonly string[];
  dataDir: string;
  secretsDir: string;
  preimageDir: string;
  scanner?: PreSendSecretScanner;
}): ValidatedUploadFile[] {
  const { rawPaths, mountedFolders, dataDir, secretsDir, preimageDir, scanner } = params;
  if (!rawPaths || rawPaths.length === 0) {
    throw new BrowserPortError("MissingUploadPaths", "file_upload requires at least one file path", 400);
  }
  if (mountedFolders.length === 0) {
    throw new BrowserPortError("NoMountedFolders", "file_upload blocked: space has no mounted folders configured", 403);
  }
  let guard: PathGuard;
  try {
    guard = new PathGuard({ mountedFolders, secretsDir, preimageDir, kernelDir: dataDir });
  } catch (err) {
    throw new BrowserPortError("PathGuardDenied", err instanceof Error ? err.message : "Invalid mounted folder configuration", 403);
  }
  const results: ValidatedUploadFile[] = [];
  for (const raw of rawPaths) {
    let resolved;
    try {
      resolved = guard.resolveAndValidate(raw);
    } catch (err) {
      throw new BrowserPortError("PathGuardDenied", err instanceof Error ? err.message : "Upload path blocked by PathGuard", 403);
    }
    if (!resolved.exists || !resolved.existingStat) {
      throw new BrowserPortError("UploadFileNotFound", "Upload file does not exist", 404);
    }
    let readRes;
    try {
      readRes = guard.readRegularFileChecked(resolved, MAX_UPLOAD_HASH_BYTES);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Refused to read upload target";
      const isTooLarge = msg.startsWith("FileSizeLimitExceeded");
      throw new BrowserPortError(isTooLarge ? "UploadFileTooLarge" : "PathGuardDenied", msg, isTooLarge ? 400 : 403);
    }
    if (!readRes.existed) {
      throw new BrowserPortError("UploadFileNotFound", "Upload file does not exist", 404);
    }
    const bytes = readRes.content;
    if (scanner) scanBufferForSecrets(bytes, scanner);
    const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    const mountRelativePath = path.relative(resolved.mount.canonical, resolved.canonicalTarget).split(path.sep).join("/");
    results.push({
      canonicalPath: resolved.canonicalTarget,
      mountRelativePath: mountRelativePath || path.basename(resolved.canonicalTarget),
      sha256,
      byteLength: bytes.byteLength,
      bytes,
    });
  }
  return results;
}

/**
 * Browser-context route guard executed BEFORE `CONNECT`/network send:
 * blocks disallowed schemes, daemon self-port, non-allowlisted loopback/non-unicast targets,
 * and cross-origin / opaque-origin subresource/iframe requests into allowlisted local origins.
 */
export function handleBrowserContextRoute(params: {
  route: Route;
  localAllowlist: readonly string[];
  daemonHost: string;
  daemonPort: number;
  blockedRequests: Array<{ target: string; reason: string }>;
  getExplicitNavigateOrigin?: () => string | null;
}): void {
  const { route, localAllowlist, daemonHost, daemonPort, blockedRequests } = params;
  const req = route.request();
  const rawUrl = req.url();
  try {
    if (BLOCKED_BROWSER_SCHEMES.has(new URL(rawUrl).protocol)) return void route.abort("blockedbyclient");
  } catch {
    return void route.abort("blockedbyclient");
  }
  const targetNorm = normalizeOriginTuple(rawUrl);
  if (!targetNorm) return void route.abort("blockedbyclient");

  const recordBlock = (reason: string) => {
    if (blockedRequests.length < 64) {
      const hostFmt = targetNorm.hostname.includes(":") ? `[${targetNorm.hostname}]` : targetNorm.hostname;
      blockedRequests.push({ target: `${hostFmt}:${targetNorm.port}`, reason });
    }
    return void route.abort("blockedbyclient");
  };

  if (isDaemonSelfTarget(targetNorm.hostname, targetNorm.port, [], daemonHost, daemonPort)) {
    return recordBlock("daemon_self_port");
  }
  const isAllowlisted = matchesExactLocalAllowlist({
    scheme: targetNorm.scheme,
    hostname: targetNorm.hostname,
    port: targetNorm.port,
    allowlist: localAllowlist,
  });
  const isIpLiteral = targetNorm.hostname.includes(":") || /^\d+(?:\.\d+){3}$/.test(targetNorm.hostname);
  const isLocalOrNonPublic =
    isStrictLoopbackHost(targetNorm.hostname) ||
    targetNorm.hostname.endsWith(".localhost") ||
    (isIpLiteral && !isPublicUnicastIp(targetNorm.hostname)) ||
    isAllowlisted;

  if (isLocalOrNonPublic) {
    if (!isAllowlisted) return recordBlock("non_unicast_ip");
    let frame: Frame | null = null;
    try { frame = req.frame(); } catch { frame = null; }
    if (!frame) return recordBlock("cross_origin_local_subresource");
    const headers = req.headers();
    if (req.isNavigationRequest() && frame === frame.page().mainFrame()) {
      const prevReq = req.redirectedFrom();
      if (prevReq) {
        const prevNorm = normalizeOriginTuple(prevReq.url());
        const prevAllowlisted = prevNorm
          ? matchesExactLocalAllowlist({
              scheme: prevNorm.scheme, hostname: prevNorm.hostname, port: prevNorm.port, allowlist: localAllowlist,
            })
          : false;
        if (!prevAllowlisted) return recordBlock("cross_origin_local_redirect");
      }
      const originHdr = headers["origin"]?.trim();
      const refererHdr = headers["referer"]?.trim();
      const sfs = (headers["sec-fetch-site"] ?? "").trim().toLowerCase();
      const method = req.method().toUpperCase();
      if (originHdr && (originHdr.toLowerCase() === "null" || normalizeOriginTuple(originHdr)?.origin !== targetNorm.origin)) {
        return recordBlock("cross_origin_local_navigation");
      }
      if (refererHdr && (refererHdr.toLowerCase() === "null" || normalizeOriginTuple(refererHdr)?.origin !== targetNorm.origin)) {
        return recordBlock("cross_origin_local_navigation");
      }
      if (sfs && sfs !== "same-origin" && sfs !== "none") {
        return recordBlock("cross_origin_local_navigation");
      }
      if (method !== "GET" && method !== "HEAD" && (!originHdr || normalizeOriginTuple(originHdr)?.origin !== targetNorm.origin)) {
        return recordBlock("cross_origin_local_navigation");
      }
      const curFrameUrl = frame.url();
      const curFrameNorm = curFrameUrl && !/^(about:|data:|blob:)/i.test(curFrameUrl) ? normalizeOriginTuple(curFrameUrl) : null;
      const explicitOrigin = params.getExplicitNavigateOrigin?.() ?? null;
      if (!prevReq && curFrameNorm && curFrameNorm.origin !== targetNorm.origin && explicitOrigin !== targetNorm.origin) {
        return recordBlock("cross_origin_local_navigation");
      }
      return void route.continue();
    }
    const frameUrl = frame.url();
    const frameOrigin = normalizeOriginTuple(frameUrl)?.origin;
    const sfs = (headers["sec-fetch-site"] ?? "").toLowerCase();
    const allowedSub =
      frameOrigin === targetNorm.origin &&
      headers["origin"] !== "null" &&
      sfs !== "cross-site" &&
      sfs !== "same-site" &&
      !/^(about:|data:|blob:)/i.test(frameUrl);
    if (!allowedSub) return recordBlock("cross_origin_local_subresource");
  }
  return void route.continue();
}

/** Verifies an allowlisted local `CONNECT` target matches either an active `browser_navigate` origin or an open same-host/port page. */
export function isAllowlistedConnectAuthorized(params: {
  hostname: string;
  port: number;
  explicitNavOrigin: string | null;
  pageUrls: readonly string[];
}): boolean {
  const targetHost = params.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const matches = (raw: string | null): boolean => {
    const norm = raw ? normalizeOriginTuple(raw) : null;
    return Boolean(norm && norm.hostname === targetHost && norm.port === params.port);
  };
  return matches(params.explicitNavOrigin) || params.pageUrls.some((u) => matches(u));
}

/** Enforces `capCeiling.allowExternalEgress === false` on shared-session page URL and target `<a href>`. */
export function assertNoExternalEgressOnTarget(params: {
  pageUrl: string;
  targetHref?: string;
  localAllowlist: readonly string[];
}): void {
  const { pageUrl, targetHref, localAllowlist } = params;
  if (pageUrl && pageUrl !== "about:blank") {
    const pageNorm = normalizeOriginTuple(pageUrl);
    const pageAllowed = pageNorm
      ? matchesExactLocalAllowlist({
          scheme: pageNorm.scheme, hostname: pageNorm.hostname, port: pageNorm.port, allowlist: localAllowlist,
        })
      : false;
    if (!pageAllowed) {
      throw new BrowserPortError("CapCeilingDenied", "External browser action denied by capCeiling.allowExternalEgress", 403);
    }
  }
  if (targetHref && targetHref.trim()) {
    const hrefNorm = normalizeOriginTuple(targetHref);
    const hrefAllowed = hrefNorm
      ? matchesExactLocalAllowlist({
          scheme: hrefNorm.scheme, hostname: hrefNorm.hostname, port: hrefNorm.port, allowlist: localAllowlist,
        })
      : false;
    if (!hrefAllowed) {
      throw new BrowserPortError("CapCeilingDenied", "External link activation denied by capCeiling.allowExternalEgress", 403);
    }
  }
}

export function buildUploadWitnessFields(files: readonly ValidatedUploadFile[]): DomWitnessField[] {
  return files.map((f, idx) => ({
    key: `upload:${idx}:${f.mountRelativePath}`.slice(0, 160),
    value: `path=${sha256Hex(f.canonicalPath)}|sha256=${f.sha256}`,
    sensitiveMasked: false,
  }));
}

export const MANAGED_BROWSER_PORT_ID = "managed-browser-port";
export const BROWSER_EXTERNAL_SINK_ID = "browser_external_action";
export const BLOCKED_BROWSER_SCHEMES = new Set(["file:", "chrome:", "chrome-extension:", "javascript:", "data:", "ftp:"]);

export const sha256Hex = (text: string): string => crypto.createHash("sha256").update(text, "utf8").digest("hex");

export class BrowserPortError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "BrowserPortError";
    this.code = code;
    this.status = status;
  }
}

export function resolveChromiumExecutablePath(explicit?: string): string | undefined {
  for (const c of [explicit, process.env.SILAN_CHROME_BIN]) {
    if (c && c.trim() && fs.existsSync(c)) return c;
  }
  const cacheRoot = path.join(os.homedir(), ".cache", "ms-playwright");
  if (fs.existsSync(cacheRoot)) {
    const dirs = fs.readdirSync(cacheRoot).filter((d) => d.startsWith("chromium-")).sort().reverse();
    for (const d of dirs) {
      for (const sub of [
        path.join(cacheRoot, d, "chrome-linux-arm64", "chrome"),
        path.join(cacheRoot, d, "chrome-linux", "chrome"),
        path.join(cacheRoot, d, "chrome-linux64", "chrome"),
      ]) {
        if (fs.existsSync(sub)) return sub;
      }
    }
  }
  try {
    const p = chromium.executablePath();
    if (p && fs.existsSync(p)) return p;
  } catch { /* ignore */ }
  return undefined;
}

export function assertAllowedNavigationScheme(rawUrl: string): URL {
  let u: URL;
  try { u = new URL(rawUrl); } catch { throw new BrowserPortError("InvalidUrl", "Malformed URL", 400); }
  if (BLOCKED_BROWSER_SCHEMES.has(u.protocol) || (u.protocol !== "http:" && u.protocol !== "https:")) {
    throw new SsrfBlockedError("disallowed_scheme", `blocked navigation scheme ${u.protocol}`);
  }
  const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
  if (BLOCKED_NON_WEB_PORTS.has(port)) {
    throw new SsrfBlockedError("blocked_port", `port ${port} is blocked`);
  }
  return u;
}

export function mintBrowserEffectCap(kernel: Microkernel, spaceId: string, compartmentId: string, ttlMs = 300_000): CapToken {
  const bootNow = kernel.clock.bootNowMs();
  return {
    id: `cap_brw_${crypto.randomUUID().slice(0, 12)}`,
    issuer: MANAGED_BROWSER_PORT_ID,
    subject: spaceId,
    compartment: compartmentId,
    allowedActions: [{ right: "Export", target: BROWSER_EXTERNAL_SINK_ID, purpose: "external_effect", worldScope: "real" }],
    issuedEpoch: kernel.getAuthorityEpoch(),
    execExpiresBootMs: bootNow + ttlMs,
    kekExpiresBootMs: bootNow + ttlMs,
    worldScope: "real",
    maxDisclosureBits: 0,
  };
}

export async function performBrowserDomMutation(params: {
  page: Page;
  vault: CredentialVault;
  spaceId: string;
  action: string;
  targetSpec: TargetLocatorSpec;
  text?: string;
  secretRef?: string;
  key?: string;
  values?: string[];
  uploadFiles?: Array<{ name: string; mimeType: string; buffer: Buffer }>;
  submit?: boolean;
}): Promise<void> {
  const { page, vault, spaceId, action, targetSpec } = params;
  const locator = await resolveActiveTargetLocator(page, targetSpec);
  if (action === "click") {
    await locator.click({ timeout: 5_000 });
  } else if (action === "fill" || action === "type") {
    if (params.secretRef) {
      const resolved = await vault.resolveSecretValue({ name: params.secretRef, callerSpaceId: spaceId, allowGlobal: false });
      const buf = Buffer.from(resolved.value, "utf8");
      try {
        if (action === "fill") await locator.fill(buf.toString("utf8"));
        else await locator.pressSequentially(buf.toString("utf8"));
      } finally {
        zeroBuffer(buf);
      }
    } else {
      const txt = params.text ?? "";
      if (action === "fill") await locator.fill(txt);
      else await locator.pressSequentially(txt);
    }
    if (params.submit) await locator.press("Enter");
  } else if (action === "select_option") {
    await locator.selectOption(params.values ?? []);
  } else if (action === "hover") {
    await locator.hover();
  } else if (action === "press_key") {
    if (!params.key) {
      throw new BrowserPortError("MissingKey", "press_key requires key", 400);
    }
    const hasExplicitTarget = Boolean(targetSpec.selector || targetSpec.elementLabel || targetSpec.ref);
    if (hasExplicitTarget) {
      await locator.press(params.key);
    } else {
      await page.keyboard.press(params.key);
    }
  } else if (action === "file_upload") {
    if (!params.uploadFiles || params.uploadFiles.length === 0) {
      throw new BrowserPortError("MissingUploadPaths", "file_upload requires validated upload payloads", 400);
    }
    await locator.setInputFiles(params.uploadFiles);
  }
}
