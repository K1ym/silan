import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  scrubSecretPatterns,
  type OutputRedactor,
  type PreSendSecretScanner,
} from "../../../../packages/secrets/src/index.ts";
import { stripIpv6MappedPrefix } from "../http-bridge.ts";
import { scrubValueRecursive } from "../security/secret-scrub.ts";
import type { DaemonAuthContext, RouteSafeDaemonStore } from "../types.ts";

export const DESKTOP_BOOTSTRAP_TOKEN_PREFIX = "slnd_";
export const DESKTOP_BOOTSTRAP_TTL_MS = 60_000;
export const MAX_ACTIVE_DESKTOP_BOOTSTRAP_TOKENS = 16;

export const MAX_DIAGNOSTIC_ERROR_ENTRIES = 200;
export const DIAGNOSTIC_ERROR_WINDOW_MS = 10 * 60_000;
export const RECENT_DAEMON_EVENTS_WINDOW_MS = 3 * 60_000;
export const MAX_FEEDBACK_SCREENSHOT_BYTES = 8 * 1024 * 1024;
export const MAX_FEEDBACK_CLIENT_LOGS = 500;
export const MAX_STDERR_TAIL_BYTES = 64 * 1024;
export const MAX_STDERR_TAIL_LINES = 200;

const PNG_MAGIC_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IHDR_TAG = Buffer.from("IHDR", "ascii");
const JPEG_MAGIC_BYTES = Buffer.from([0xff, 0xd8, 0xff]);
const RIFF_MAGIC_BYTES = Buffer.from("RIFF", "ascii");
const WEBP_MAGIC_BYTES = Buffer.from("WEBP", "ascii");
const DESKTOP_BOOTSTRAP_TOKEN_RX = /^slnd_[A-Za-z0-9_-]{16,160}$/;
const IMAGE_DATA_URL_PREFIX_RX = /^data:image\/([a-z0-9.+-]+)(?:;[a-z0-9=+-]+)*;base64,/i;
const STRICT_BASE64_BODY_RX = /^[A-Za-z0-9+/]+={0,2}$/;

export const FeedbackClientLogEntrySchema = z
  .object({
    ts: z.number().finite(),
    level: z.string().trim().min(1).max(32),
    source: z.string().trim().min(1).max(128),
    message: z.string().max(8000),
  })
  .strict();

const CanonicalFeedbackBundleBodySchema = z
  .object({
    kind: z.enum(["bug", "feature_or_ux"]),
    summary: z.string().trim().min(1).max(16_000),
    routeModule: z.string().trim().max(256).optional(),
    includeLogs: z.boolean().optional(),
    screenshotDataUrl: z.string().nullable().optional(),
    clientLogs: z.array(FeedbackClientLogEntrySchema).max(MAX_FEEDBACK_CLIENT_LOGS).optional(),
    userAgent: z.string().trim().max(512).optional(),
  })
  .strict();

const UiFeedbackDialogBodySchema = z
  .object({
    kind: z.enum(["bug", "suggestion", "feature_or_ux"]),
    title: z.string().trim().min(1).max(512),
    description: z.string().max(15_000).optional(),
    routeTag: z.string().trim().max(256).optional(),
    includeDiagnostics: z.boolean().optional(),
    diagnostics: z
      .array(
        z.object({
          timestampMs: z.number().finite(),
          kind: z.string().trim().min(1).max(64),
          message: z.string().max(4000),
          detail: z.string().max(4000).optional(),
          route: z.string().max(256).optional(),
        }),
      )
      .max(MAX_FEEDBACK_CLIENT_LOGS)
      .optional(),
    screenshot: z
      .object({
        filename: z.string().max(256).optional(),
        mimeType: z.string().max(64),
        dataBase64: z.string(),
      })
      .nullable()
      .optional(),
    clientMeta: z
      .object({
        userAgent: z.string().max(512).optional(),
        viewport: z.string().max(64).optional(),
        timestampIso: z.string().max(64).optional(),
      })
      .optional(),
  })
  .strict();

export const CreateFeedbackBundleBodySchema = z.preprocess((val) => {
  if (val && typeof val === "object" && !Array.isArray(val) && "title" in val && !("summary" in val)) {
    const parsedUi = UiFeedbackDialogBodySchema.safeParse(val);
    if (!parsedUi.success) return val;
    const u = parsedUi.data;
    const combinedSummary = u.description?.trim()
      ? `${u.title.trim()}\n\n${u.description.trim()}`
      : u.title.trim();
    const screenshotDataUrl = (() => {
      if (!u.screenshot || !u.screenshot.dataBase64.trim()) return null;
      const rawMime = u.screenshot.mimeType.trim().toLowerCase();
      const normalizedMime = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
      return `data:${normalizedMime};base64,${u.screenshot.dataBase64.trim()}`;
    })();
    return {
      kind: u.kind === "suggestion" ? ("feature_or_ux" as const) : u.kind,
      summary: combinedSummary,
      ...(u.routeTag ? { routeModule: u.routeTag } : {}),
      ...(u.includeDiagnostics !== undefined ? { includeLogs: u.includeDiagnostics } : {}),
      ...(screenshotDataUrl ? { screenshotDataUrl } : {}),
      ...(u.diagnostics
        ? {
            clientLogs: u.diagnostics.map((d) => ({
              ts: d.timestampMs,
              level: d.kind.includes("warn") ? "warn" : "error",
              source: d.route ? `${d.kind}@${d.route}` : d.kind,
              message: d.detail ? `${d.message} — ${d.detail}` : d.message,
            })),
          }
        : {}),
      ...(u.clientMeta?.userAgent ? { userAgent: u.clientMeta.userAgent } : {}),
    };
  }
  return val;
}, CanonicalFeedbackBundleBodySchema);

export type CreateFeedbackBundleBody = z.infer<typeof CreateFeedbackBundleBodySchema>;

export class FeedbackBundleError extends Error {
  readonly status: 400 | 413;
  constructor(status: 400 | 413, message: string) {
    super(message);
    this.name = "FeedbackBundleError";
    this.status = status;
  }
}

export interface DiagnosticErrorEntry {
  readonly id: string;
  readonly timestampMs: number;
  readonly kind: "unhandled_error" | "http_5xx";
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly summary: string;
  readonly stack: string | null;
}

export interface SanitizeDiagnosticOptions {
  readonly redactor?: OutputRedactor | null;
  readonly scanner?: PreSendSecretScanner;
}

/**
 * Sanitizes diagnostic strings through any active vault `OutputRedactor`, `scrubSecretPatterns`,
 * and supplemental linear-time patterns for `slnd_*`, `slnc_*`, `sk-*`, `Bearer`, API keys, and sessions.
 */
export function sanitizeDiagnosticText(raw: string, opts?: SanitizeDiagnosticOptions): string {
  if (!raw) return raw;
  let out = opts?.redactor && opts.redactor.size() > 0 ? opts.redactor.redactText(raw) : raw;
  out = scrubSecretPatterns(out, opts?.scanner);
  out = out
    .replace(/\bslnd_[A-Za-z0-9_-]{8,256}\b/g, "[REDACTED:desktop_bootstrap_token]")
    .replace(/\bslnc_[A-Za-z0-9_-]{8,256}\b/g, "[REDACTED:cloud_bootstrap_token]")
    .replace(/(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{8,255}(?![A-Za-z0-9_-])/g, "[REDACTED:api_key]")
    .replace(/\b(Bearer\s+)(?!\[REDACTED)[A-Za-z0-9._~+/=-]{8,512}/gi, "$1[REDACTED:bearer_token]")
    .replace(
      /\b(x-silan-token|x-api-key|api[-_]?key)(\s*[:=]\s*["']?)(?!\[REDACTED)[A-Za-z0-9._~+/=-]{8,512}/gi,
      "$1$2[REDACTED:api_key]",
    )
    .replace(
      /\b(authorization\s*[:=]\s*["']?)(?!Bearer\b|\[REDACTED)[A-Za-z0-9._~+/=-]{8,512}/gi,
      "$1[REDACTED:authorization]",
    )
    .replace(/\bsilan_session=[A-Za-z0-9._~+/=-]{8,256}/g, "silan_session=[REDACTED:session]");
  return out;
}

export function sanitizeDiagnosticValue<T>(value: T, opts?: SanitizeDiagnosticOptions): T {
  const res = scrubValueRecursive(value, (s) => sanitizeDiagnosticText(s, opts));
  return res.value as T;
}

/**
 * Validates that an HTTP request arrived directly over a local loopback socket (`127.0.0.1` or `::1`)
 * without reverse-proxy / tunnel forwarding headers (`X-Forwarded-For`, `CF-Connecting-IP`, etc.).
 */
export function isStrictDesktopLoopbackRequest(params: {
  readonly remoteAddress: string | undefined;
  readonly requestUrl: URL;
  readonly getHeader: (name: string) => string | undefined;
}): boolean {
  const normalizedAddr = stripIpv6MappedPrefix(params.remoteAddress);
  if (normalizedAddr !== "127.0.0.1" && normalizedAddr !== "::1") {
    return false;
  }
  if (
    params.getHeader("x-forwarded-for") !== undefined ||
    params.getHeader("x-forwarded-host") !== undefined ||
    params.getHeader("forwarded") !== undefined ||
    params.getHeader("cf-connecting-ip") !== undefined ||
    params.getHeader("true-client-ip") !== undefined
  ) {
    return false;
  }
  const bareHost = params.requestUrl.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return bareHost === "127.0.0.1" || bareHost === "::1" || bareHost === "localhost";
}

interface DesktopBootstrapEntry {
  readonly tokenSha256: Buffer;
  readonly principal: string;
  readonly expiresAtMs: number;
}

/**
 * In-memory single-use 256-bit desktop loopback bootstrap token store (`slnd_<base64url>`).
 * Enforces a strict 60-second TTL and maximum of 16 active entries.
 */
export class DesktopBootstrapTokenStore {
  private readonly nowMs: () => number;
  private readonly entries = new Map<string, DesktopBootstrapEntry>();

  constructor(opts?: { readonly nowMs?: () => number }) {
    this.nowMs = opts?.nowMs ?? (() => Date.now());
  }

  private pruneExpired(now: number): void {
    for (const [key, entry] of this.entries) {
      if (now >= entry.expiresAtMs) {
        this.entries.delete(key);
      }
    }
  }

  size(): number {
    this.pruneExpired(this.nowMs());
    return this.entries.size;
  }

  mint(principal = "local-human"): { readonly token: string; readonly expiresAtMs: number } {
    const now = this.nowMs();
    this.pruneExpired(now);
    while (this.entries.size >= MAX_ACTIVE_DESKTOP_BOOTSTRAP_TOKENS) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }

    const token = `${DESKTOP_BOOTSTRAP_TOKEN_PREFIX}${crypto.randomBytes(32).toString("base64url")}`;
    const expiresAtMs = now + DESKTOP_BOOTSTRAP_TTL_MS;
    const tokenSha256 = crypto.createHash("sha256").update(token, "utf8").digest();
    this.entries.set(token, {
      tokenSha256,
      principal: principal.trim() || "local-human",
      expiresAtMs,
    });
    return { token, expiresAtMs };
  }

  consume(candidateToken: string): DaemonAuthContext | null {
    if (!DESKTOP_BOOTSTRAP_TOKEN_RX.test(candidateToken)) {
      return null;
    }
    const now = this.nowMs();
    this.pruneExpired(now);
    const entry = this.entries.get(candidateToken);
    if (!entry) {
      return null;
    }
    // Atomic single-use deletion prior to returning authority.
    this.entries.delete(candidateToken);
    const candidateSha = crypto.createHash("sha256").update(candidateToken, "utf8").digest();
    if (!crypto.timingSafeEqual(candidateSha, entry.tokenSha256) || now >= entry.expiresAtMs) {
      return null;
    }
    return {
      ok: true,
      principal: entry.principal,
      isHuman: true,
      authMethod: "header",
    };
  }
}

export interface DaemonDiagnosticsBufferOptions {
  readonly nowMs?: () => number;
  readonly maxEntries?: number;
  readonly windowMs?: number;
  readonly getRedactor?: () => OutputRedactor | null | undefined;
  readonly getScanner?: () => PreSendSecretScanner | undefined;
}

/**
 * Bounded in-memory ring buffer capturing sanitized daemon unhandled errors and 5xx HTTP responses
 * (last 200 entries / last 10 minutes).
 */
export class DaemonDiagnosticsBuffer {
  private readonly nowMs: () => number;
  private readonly maxEntries: number;
  private readonly windowMs: number;
  private readonly getRedactor?: () => OutputRedactor | null | undefined;
  private readonly getScanner?: () => PreSendSecretScanner | undefined;
  private readonly entries: DiagnosticErrorEntry[] = [];
  private seq = 0;

  constructor(opts?: DaemonDiagnosticsBufferOptions) {
    this.nowMs = opts?.nowMs ?? (() => Date.now());
    this.maxEntries = opts?.maxEntries ?? MAX_DIAGNOSTIC_ERROR_ENTRIES;
    this.windowMs = opts?.windowMs ?? DIAGNOSTIC_ERROR_WINDOW_MS;
    this.getRedactor = opts?.getRedactor;
    this.getScanner = opts?.getScanner;
  }

  private sanitize(text: string): string {
    return sanitizeDiagnosticText(text, {
      redactor: this.getRedactor?.() ?? null,
      scanner: this.getScanner?.(),
    });
  }

  private prune(now: number): void {
    const cutoff = now - this.windowMs;
    while (this.entries.length > 0 && this.entries[0]!.timestampMs < cutoff) {
      this.entries.shift();
    }
    while (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
  }

  recordUnhandledError(params: {
    readonly method: string;
    readonly path: string;
    readonly status?: number;
    readonly error: unknown;
  }): DiagnosticErrorEntry {
    const now = this.nowMs();
    this.prune(now);
    const rawSummary =
      params.error instanceof Error
        ? `${params.error.name || "Error"}: ${params.error.message}`
        : String(params.error ?? "UnhandledError");
    const rawStack = params.error instanceof Error && typeof params.error.stack === "string" ? params.error.stack : null;
    const entry: DiagnosticErrorEntry = {
      id: `derr_${now}_${++this.seq}`,
      timestampMs: now,
      kind: "unhandled_error",
      method: params.method.toUpperCase(),
      path: this.sanitize(params.path).slice(0, 512),
      status: params.status ?? 500,
      summary: this.sanitize(rawSummary).slice(0, 2000),
      stack: rawStack ? this.sanitize(rawStack).slice(0, 8000) : null,
    };
    this.entries.push(entry);
    this.prune(now);
    return entry;
  }

  recordHttp5xx(params: {
    readonly method: string;
    readonly path: string;
    readonly status: number;
    readonly summary: string;
    readonly stack?: string | null;
  }): DiagnosticErrorEntry {
    const now = this.nowMs();
    this.prune(now);
    const entry: DiagnosticErrorEntry = {
      id: `derr_${now}_${++this.seq}`,
      timestampMs: now,
      kind: "http_5xx",
      method: params.method.toUpperCase(),
      path: this.sanitize(params.path).slice(0, 512),
      status: params.status,
      summary: this.sanitize(params.summary || `HTTP ${params.status}`).slice(0, 2000),
      stack: params.stack ? this.sanitize(params.stack).slice(0, 8000) : null,
    };
    this.entries.push(entry);
    this.prune(now);
    return entry;
  }

  listRecentErrors(): DiagnosticErrorEntry[] {
    const now = this.nowMs();
    this.prune(now);
    return this.entries.map((e) => ({ ...e }));
  }
}

export interface DecodedFeedbackScreenshot {
  readonly format: "png" | "jpeg" | "webp";
  readonly mimeType: "image/png" | "image/jpeg" | "image/webp";
  readonly filename: "screenshot.png" | "screenshot.jpg" | "screenshot.webp";
  readonly buffer: Buffer;
}

/**
 * Validates and decodes a feedback screenshot data URL (`image/png`, `image/jpeg`, or `image/webp`),
 * enforcing strict base64 syntax, max decoded byte budget, and exact magic-byte signatures.
 */
export function decodeFeedbackScreenshot(dataUrl: string): DecodedFeedbackScreenshot {
  const prefixMatch = IMAGE_DATA_URL_PREFIX_RX.exec(dataUrl);
  if (!prefixMatch) {
    throw new FeedbackBundleError(
      400,
      "InvalidScreenshotDataUrl: expected data:image/(png|jpeg|webp);base64,...",
    );
  }
  const subtype = (prefixMatch[1] ?? "").toLowerCase();
  const declaredFormat: "png" | "jpeg" | "webp" | null =
    subtype === "png"
      ? "png"
      : subtype === "jpeg" || subtype === "jpg"
        ? "jpeg"
        : subtype === "webp"
          ? "webp"
          : null;
  if (!declaredFormat) {
    throw new FeedbackBundleError(
      400,
      `UnsupportedScreenshotMimeType: unsupported image/${subtype} (expected PNG, JPEG, or WebP)`,
    );
  }

  const rawBase64 = dataUrl.slice(prefixMatch[0].length).replace(/[\r\n\s]+/g, "");
  if (!rawBase64) {
    throw new FeedbackBundleError(400, "InvalidScreenshotDataUrl: empty image payload");
  }
  const maxEncodedChars = Math.ceil((MAX_FEEDBACK_SCREENSHOT_BYTES * 4) / 3) + 8;
  if (rawBase64.length > maxEncodedChars) {
    throw new FeedbackBundleError(
      413,
      `ScreenshotTooLarge: screenshot exceeds ${MAX_FEEDBACK_SCREENSHOT_BYTES} bytes`,
    );
  }
  if (rawBase64.length % 4 !== 0 || !STRICT_BASE64_BODY_RX.test(rawBase64)) {
    throw new FeedbackBundleError(400, "InvalidScreenshotDataUrl: malformed base64 encoding");
  }
  const buf = Buffer.from(rawBase64, "base64");
  if (buf.byteLength > MAX_FEEDBACK_SCREENSHOT_BYTES) {
    throw new FeedbackBundleError(
      413,
      `ScreenshotTooLarge: screenshot exceeds ${MAX_FEEDBACK_SCREENSHOT_BYTES} bytes`,
    );
  }

  if (declaredFormat === "png") {
    if (
      buf.byteLength < 24 ||
      !buf.subarray(0, 8).equals(PNG_MAGIC_BYTES) ||
      !buf.subarray(12, 16).equals(PNG_IHDR_TAG)
    ) {
      throw new FeedbackBundleError(400, "InvalidScreenshotPng: payload does not have a valid PNG header");
    }
    return { format: "png", mimeType: "image/png", filename: "screenshot.png", buffer: buf };
  }

  if (declaredFormat === "jpeg") {
    if (buf.byteLength < 4 || !buf.subarray(0, 3).equals(JPEG_MAGIC_BYTES)) {
      throw new FeedbackBundleError(400, "InvalidScreenshotJpeg: payload does not have a valid JPEG header");
    }
    return { format: "jpeg", mimeType: "image/jpeg", filename: "screenshot.jpg", buffer: buf };
  }

  if (
    buf.byteLength < 12 ||
    !buf.subarray(0, 4).equals(RIFF_MAGIC_BYTES) ||
    !buf.subarray(8, 12).equals(WEBP_MAGIC_BYTES)
  ) {
    throw new FeedbackBundleError(400, "InvalidScreenshotWebp: payload does not have a valid RIFF WEBP header");
  }
  return { format: "webp", mimeType: "image/webp", filename: "screenshot.webp", buffer: buf };
}

function readSanitizedStderrTail(dataDir: string, sanitizeOpts: SanitizeDiagnosticOptions): string[] {
  const logsDir = path.join(path.resolve(dataDir), "logs");
  const stderrPath = path.join(logsDir, "daemon-stderr.log");
  let st: fs.Stats;
  try {
    const dirSt = fs.lstatSync(logsDir);
    if (dirSt.isSymbolicLink() || !dirSt.isDirectory()) return [];
    st = fs.lstatSync(stderrPath);
  } catch {
    return [];
  }
  if (st.isSymbolicLink() || !st.isFile() || st.size <= 0) {
    return [];
  }

  const readLen = Math.min(st.size, MAX_STDERR_TAIL_BYTES);
  const startOffset = Math.max(0, st.size - readLen);
  const buf = Buffer.alloc(readLen);
  let fd: number | null = null;
  try {
    fd = fs.openSync(stderrPath, "r");
    const bytesRead = fs.readSync(fd, buf, 0, readLen, startOffset);
    let rawText = buf.subarray(0, bytesRead).toString("utf8");
    if (startOffset > 0) {
      const firstNl = rawText.indexOf("\n");
      if (firstNl !== -1) rawText = rawText.slice(firstNl + 1);
    }
    return rawText
      .split(/\r?\n/)
      .filter((line) => line.length > 0)
      .slice(-MAX_STDERR_TAIL_LINES)
      .map((line) => sanitizeDiagnosticText(line, sanitizeOpts));
  } catch {
    return [];
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close errors
      }
    }
  }
}

function formatUtcTimestampSlug(ms: number): string {
  const d = new Date(ms);
  const pad2 = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}` +
    `-${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}`
  );
}

export interface FeedbackBundleHealthSnapshot {
  readonly status: "ready";
  readonly version: string;
  readonly locked: boolean;
  readonly chainValid: boolean;
  readonly authorizationMode: string;
  readonly enableDetachedRuns: boolean;
  readonly activeBackgroundRunsCount: number;
}

export interface WriteFeedbackBundleParams {
  readonly dataDir: string;
  readonly nowMs: number;
  readonly input: CreateFeedbackBundleBody;
  readonly diagnosticsBuffer: DaemonDiagnosticsBuffer;
  readonly store: Pick<RouteSafeDaemonStore, "getLatestCursor" | "getEventsAfter">;
  readonly health: FeedbackBundleHealthSnapshot;
  readonly redactor?: OutputRedactor | null;
  readonly scanner?: PreSendSecretScanner;
}

export interface WriteFeedbackBundleResult {
  readonly ok: true;
  readonly bundleId: string;
  readonly bundleDir: string;
  readonly reportPath: string;
  readonly diagnosticsPath: string;
}

function ensureSafeFeedbackRoot(dataDir: string): string {
  const feedbackRoot = path.join(path.resolve(dataDir), "feedback");
  fs.mkdirSync(feedbackRoot, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(feedbackRoot);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new FeedbackBundleError(400, "InsecureFeedbackDir: feedback directory must not be a symlink");
  }
  return feedbackRoot;
}

/**
 * Sanitizes all diagnostic inputs and writes an agent-ready feedback bundle folder:
 * `<dataDir>/feedback/fb_<YYYYMMDD-HHmmss>_<shortId>/{report.md, diagnostics.json, [screenshot.{png,jpg,webp}]}`.
 */
export function writeFeedbackBundle(params: WriteFeedbackBundleParams): WriteFeedbackBundleResult {
  const sanitizeOpts: SanitizeDiagnosticOptions = {
    redactor: params.redactor ?? null,
    scanner: params.scanner,
  };
  const scrub = (s: string) => sanitizeDiagnosticText(s, sanitizeOpts);

  const screenshot =
    typeof params.input.screenshotDataUrl === "string" && params.input.screenshotDataUrl.trim().length > 0
      ? decodeFeedbackScreenshot(params.input.screenshotDataUrl.trim())
      : null;

  const includeLogs = params.input.includeLogs !== false;
  const safeSummary = scrub(params.input.summary);
  const safeRouteModule = params.input.routeModule ? scrub(params.input.routeModule) : null;
  const safeUserAgent = params.input.userAgent ? scrub(params.input.userAgent) : null;

  const safeClientLogs = includeLogs
    ? (params.input.clientLogs ?? []).map((entry) => ({
        ts: entry.ts,
        level: scrub(entry.level),
        source: scrub(entry.source),
        message: scrub(entry.message),
      }))
    : [];

  const safeDaemonErrors = includeLogs
    ? params.diagnosticsBuffer.listRecentErrors().map((entry) => sanitizeDiagnosticValue(entry, sanitizeOpts))
    : [];

  const recentDaemonEvents = includeLogs
    ? (() => {
        const latestCursor = params.store.getLatestCursor();
        const afterCursor = Math.max(0, latestCursor - 200);
        const batch = params.store.getEventsAfter(afterCursor, 200);
        const cutoff = params.nowMs - RECENT_DAEMON_EVENTS_WINDOW_MS;
        return batch.events
          .filter((ev) => ev.timestampMs >= cutoff)
          .map((ev) => sanitizeDiagnosticValue(ev, sanitizeOpts));
      })()
    : [];

  const safeStderrTail = includeLogs ? readSanitizedStderrTail(params.dataDir, sanitizeOpts) : [];

  const safeHealth = sanitizeDiagnosticValue(
    {
      ...params.health,
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      timestampMs: params.nowMs,
    },
    sanitizeOpts,
  );

  const shortId = crypto.randomBytes(4).toString("hex");
  const bundleId = `fb_${formatUtcTimestampSlug(params.nowMs)}_${shortId}`;
  const feedbackRoot = ensureSafeFeedbackRoot(params.dataDir);
  const bundleDir = path.join(feedbackRoot, bundleId);
  fs.mkdirSync(bundleDir, { recursive: false, mode: 0o700 });

  const createdAtIso = new Date(params.nowMs).toISOString();
  const reportPath = path.join(bundleDir, "report.md");
  const diagnosticsPath = path.join(bundleDir, "diagnostics.json");

  const errorLines =
    safeDaemonErrors.length > 0
      ? safeDaemonErrors.slice(-15).map((e) => {
          const tsIso = new Date(e.timestampMs).toISOString();
          return `- \`[${tsIso}]\` **${e.kind}** \`${e.method} ${e.path}\` (HTTP ${e.status}): ${e.summary}`;
        })
      : ["_No unhandled or 5xx daemon errors recorded in the last 10 minutes._"];

  const notableClientLogs = safeClientLogs.filter((l) => /error|warn/i.test(l.level)).slice(-15);
  const clientLogLines =
    notableClientLogs.length > 0
      ? notableClientLogs.map((l) => {
          const tsIso = new Date(l.ts).toISOString();
          return `- \`[${tsIso}]\` **[${l.level}]** \`${l.source}\`: ${l.message}`;
        })
      : ["_No client warning/error log entries attached._"];

  const reportMarkdown = [
    `# Silan Beta Feedback Report (\`${bundleId}\`)`,
    "",
    `- **Kind**: \`${params.input.kind}\``,
    `- **Timestamp**: \`${createdAtIso}\` (\`${params.nowMs}\`)`,
    `- **Route / Module**: \`${safeRouteModule || "unspecified"}\``,
    `- **Silan Version**: \`${safeHealth.version}\` (\`${safeHealth.platform}/${safeHealth.arch}\`, Node \`${safeHealth.nodeVersion}\`)`,
    `- **Runtime State**: status=\`${safeHealth.status}\`, locked=\`${safeHealth.locked}\`, chainValid=\`${safeHealth.chainValid}\`, authMode=\`${safeHealth.authorizationMode}\``,
    ...(safeUserAgent ? [`- **User-Agent**: \`${safeUserAgent}\``] : []),
    `- **Logs Included**: \`${includeLogs}\``,
    `- **Screenshot**: \`${screenshot ? screenshot.filename : "none"}\``,
    "",
    "## User Feedback Summary",
    "",
    safeSummary,
    "",
    "## Key Recent Daemon Errors",
    "",
    ...errorLines,
    "",
    "## Key Client Errors & Warnings",
    "",
    ...clientLogLines,
    "",
    "## Bundle Files",
    "",
    "- `report.md` — Structured Markdown brief ready for engineering / coding agent triage",
    "- `diagnostics.json` — Sanitized structured trace (client logs, 5xx ring buffer, recent daemon events, health, stderr tail)",
    ...(screenshot ? [`- \`${screenshot.filename}\` — Attached UI screenshot`] : []),
    "",
  ].join("\n");

  const diagnosticsPayload = {
    schemaVersion: 1,
    bundleId,
    createdAtMs: params.nowMs,
    createdAtIso,
    kind: params.input.kind,
    routeModule: safeRouteModule,
    summary: safeSummary,
    userAgent: safeUserAgent,
    logsIncluded: includeLogs,
    hasScreenshot: screenshot !== null,
    screenshotFilename: screenshot?.filename ?? null,
    health: safeHealth,
    clientLogs: safeClientLogs,
    daemonErrors: safeDaemonErrors,
    recentDaemonEvents,
    daemonStderrTail: safeStderrTail,
  };

  fs.writeFileSync(reportPath, reportMarkdown, { encoding: "utf8", mode: 0o600 });
  fs.writeFileSync(diagnosticsPath, `${JSON.stringify(diagnosticsPayload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  if (screenshot) {
    fs.writeFileSync(path.join(bundleDir, screenshot.filename), screenshot.buffer, { mode: 0o600 });
  }

  return {
    ok: true,
    bundleId,
    bundleDir,
    reportPath,
    diagnosticsPath,
  };
}
