/**
 * Zero-pollution client-side ring buffer for Beta Feedback diagnostics.
 * Captures the last 3 minutes (max 150 entries) of runtime errors, unhandled rejections,
 * console warnings/errors, HTTP API errors, and SSE stream errors while automatically
 * scrubbing Bearer tokens, API keys, and Silan session credentials client-side.
 */

export type DiagnosticEntryKind =
  | "window_error"
  | "unhandled_rejection"
  | "console_error"
  | "console_warn"
  | "http_error"
  | "stream_error";

export interface DiagnosticLogEntry {
  readonly id: string;
  readonly timestampMs: number;
  readonly isoTime: string;
  readonly kind: DiagnosticEntryKind;
  readonly message: string;
  readonly detail?: string;
  readonly route?: string;
  readonly status?: number;
}

const MAX_BUFFER_ENTRIES = 150;
const RETENTION_WINDOW_MS = 3 * 60 * 1000; // 3 minutes

const ringBuffer: DiagnosticLogEntry[] = [];
let seqCounter = 0;
let activeUninstall: (() => void) | null = null;
let currentRouteTag = "工作区";

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{10,}\b/g,
  /\bslnd_[A-Za-z0-9_-]{8,}\b/g,
  /\bslnc_[A-Za-z0-9_-]{8,}\b/g,
  /\bsln_[A-Za-z0-9_-]{8,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|secret|token|desktopBootstrap|cloudCredential)\s*([:=])\s*["']?[A-Za-z0-9._~+/-]{8,}["']?/gi,
  /(["'](?:apiKey|api_key|token|accessToken|secret|authorization|x-api-key)["']\s*:\s*["'])[^"']+(["'])/gi,
];

export function scrubDiagnosticText(raw: unknown): string {
  const str =
    typeof raw === "string"
      ? raw
      : raw instanceof Error
        ? `${raw.name}: ${raw.message}${raw.stack ? `\n${raw.stack}` : ""}`
        : (() => {
            try {
              return JSON.stringify(raw);
            } catch {
              return String(raw);
            }
          })();

  let out = str;
  out = out.replace(SECRET_PATTERNS[0]!, "Bearer [REDACTED]");
  out = out.replace(SECRET_PATTERNS[1]!, "sk-[REDACTED]");
  out = out.replace(SECRET_PATTERNS[2]!, "slnd_[REDACTED]");
  out = out.replace(SECRET_PATTERNS[3]!, "slnc_[REDACTED]");
  out = out.replace(SECRET_PATTERNS[4]!, "sln_[REDACTED]");
  out = out.replace(SECRET_PATTERNS[5]!, "AIza[REDACTED]");
  out = out.replace(SECRET_PATTERNS[6]!, (_m, sep: string) => `credential${sep}[REDACTED]`);
  out = out.replace(SECRET_PATTERNS[7]!, "$1[REDACTED]$2");
  return out.slice(0, 2400);
}

export function setDiagnosticsRouteTag(routeTag: string): void {
  if (routeTag.trim()) currentRouteTag = routeTag.trim();
}

export function getDiagnosticsRouteTag(): string {
  return currentRouteTag;
}

function pruneExpired(referenceNowMs: number): void {
  const cutoff = referenceNowMs - RETENTION_WINDOW_MS;
  for (let i = ringBuffer.length - 1; i >= 0; i -= 1) {
    if (ringBuffer[i]!.timestampMs < cutoff) {
      ringBuffer.splice(i, 1);
    }
  }
  while (ringBuffer.length > MAX_BUFFER_ENTRIES) {
    ringBuffer.shift();
  }
}

export function recordDiagnosticEntry(input: {
  readonly kind: DiagnosticEntryKind;
  readonly message: unknown;
  readonly detail?: unknown;
  readonly route?: string;
  readonly status?: number;
  readonly timestampMs?: number;
}): DiagnosticLogEntry {
  const wallNowMs = Date.now();
  const entryTsMs = input.timestampMs ?? wallNowMs;
  seqCounter += 1;
  const entry: DiagnosticLogEntry = {
    id: `diag_${entryTsMs.toString(36)}_${seqCounter}`,
    timestampMs: entryTsMs,
    isoTime: new Date(entryTsMs).toISOString(),
    kind: input.kind,
    message: scrubDiagnosticText(input.message),
    ...(input.detail !== undefined ? { detail: scrubDiagnosticText(input.detail) } : {}),
    route: input.route ?? currentRouteTag,
    ...(typeof input.status === "number" ? { status: input.status } : {}),
  };
  ringBuffer.push(entry);
  pruneExpired(Math.max(wallNowMs, entryTsMs));
  return entry;
}

export function recordDiagnosticHttpError(input: {
  readonly method: string;
  readonly url: string;
  readonly status: number;
  readonly message: string;
  readonly code?: string;
}): void {
  recordDiagnosticEntry({
    kind: "http_error",
    status: input.status,
    message: `${input.method.toUpperCase()} ${input.url} -> ${input.status} (${input.message})`,
    detail: input.code ? `code=${input.code}` : undefined,
  });
}

export function recordDiagnosticStreamError(input: {
  readonly url: string;
  readonly message: string;
  readonly code?: string;
  readonly status?: number;
}): void {
  recordDiagnosticEntry({
    kind: "stream_error",
    status: input.status,
    message: `SSE ${input.url}: ${input.message}`,
    detail: input.code ? `code=${input.code}` : undefined,
  });
}

export function getRecentDiagnostics(nowMs = Date.now()): readonly DiagnosticLogEntry[] {
  pruneExpired(nowMs);
  return [...ringBuffer];
}

export function clearDiagnosticsForTest(): void {
  ringBuffer.length = 0;
}

function formatConsoleArgs(args: readonly unknown[]): string {
  return args
    .map((arg) => (typeof arg === "string" ? arg : scrubDiagnosticText(arg)))
    .join(" ");
}

export function isBenignBrowserNoise(raw: unknown): boolean {
  const text =
    typeof raw === "string"
      ? raw
      : raw instanceof Error
        ? raw.message
        : "";
  return /ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)/i.test(
    text,
  );
}

export function installDiagnosticsCollector(): () => void {
  if (typeof window === "undefined") return () => {};
  if (activeUninstall) return activeUninstall;

  const origError = console.error;
  const origWarn = console.warn;

  console.error = (...args: unknown[]) => {
    try {
      const formatted = formatConsoleArgs(args);
      if (!isBenignBrowserNoise(formatted)) {
        recordDiagnosticEntry({
          kind: "console_error",
          message: formatted,
        });
      }
    } catch {
      // Never disrupt host console
    }
    origError.apply(console, args);
  };

  console.warn = (...args: unknown[]) => {
    try {
      const formatted = formatConsoleArgs(args);
      if (!isBenignBrowserNoise(formatted)) {
        recordDiagnosticEntry({
          kind: "console_warn",
          message: formatted,
        });
      }
    } catch {
      // Never disrupt host console
    }
    origWarn.apply(console, args);
  };

  const onWindowError = (ev: ErrorEvent) => {
    if (isBenignBrowserNoise(ev.message) || isBenignBrowserNoise(ev.error)) {
      return;
    }
    recordDiagnosticEntry({
      kind: "window_error",
      message: ev.message || "Uncaught window error",
      detail: ev.error ?? (ev.filename ? `${ev.filename}:${ev.lineno}:${ev.colno}` : undefined),
    });
  };

  const onUnhandledRejection = (ev: PromiseRejectionEvent) => {
    recordDiagnosticEntry({
      kind: "unhandled_rejection",
      message: ev.reason instanceof Error ? ev.reason.message : String(ev.reason ?? "Unhandled rejection"),
      detail: ev.reason,
    });
  };

  window.addEventListener("error", onWindowError);
  window.addEventListener("unhandledrejection", onUnhandledRejection);

  const uninstall = () => {
    console.error = origError;
    console.warn = origWarn;
    window.removeEventListener("error", onWindowError);
    window.removeEventListener("unhandledrejection", onUnhandledRejection);
    if (activeUninstall === uninstall) {
      activeUninstall = null;
    }
  };

  activeUninstall = uninstall;
  return uninstall;
}
