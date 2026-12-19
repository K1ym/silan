import type { ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  BotCapPreset,
  ExecutorCapabilities,
  ExecutorEvent,
} from "../../../contracts/src/index.ts";
import {
  getPatternOnlySecretScanner,
  scrubSecretPatterns,
  type OutputRedactor,
  type PreSendSecretScanner,
} from "../../../secrets/src/index.ts";

export type { ExecutorCapabilities, ExecutorEvent };

export interface ExecutorStepRequest {
  runId: string;
  spaceId: string;
  compartmentId: string;
  botId: string;
  botCompartmentId?: string;
  provider: string;
  modelId: string;
  staticSystemPrefix: string;
  dynamicContext: string;
  prompt: string;
  resumeSessionId?: string;
  outputSchema?: Record<string, unknown>;
  allowedTools: readonly string[];
  capCeiling: BotCapPreset;
  mountedFolders?: readonly string[];
  maxTokens?: number;
  maxCostUsd: number;
  apiKey?: string;
  onEvent?: (ev: ExecutorEvent) => void;
  signal: AbortSignal;
}

export interface ExecutorToolTranscript {
  toolName: string;
  status: "ok" | "error" | "blocked";
  outputSha256: string;
  excerpt: string;
}

export interface ExecutorStepResult {
  text: string;
  structuredPayload?: Record<string, unknown>;
  sessionId?: string;
  toolTranscripts: ExecutorToolTranscript[];
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    costUsd: number;
    durationMs?: number;
  };
  harness: string;
  provider: string;
  modelId: string;
}

export interface ExecutorPort {
  readonly capabilities: ExecutorCapabilities;
  isAvailable(): Promise<{ available: boolean; reason?: string }>;
  executeStep(req: ExecutorStepRequest): Promise<ExecutorStepResult>;
}

const ENV_ALLOWLIST = ["PATH", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TZ", "TMPDIR"] as const;

export function buildWhitelistedEnv(extra: Record<string, string | undefined> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ENV_ALLOWLIST) {
    const val = process.env[key];
    if (typeof val === "string" && val.length > 0) env[key] = val;
  }
  if (!env.PATH) env.PATH = "/usr/local/bin:/usr/bin:/bin";
  for (const [k, v] of Object.entries(extra)) {
    if (typeof v === "string") env[k] = v;
  }
  return env;
}

export function assertOutboundPromptClean(
  scanner: PreSendSecretScanner | undefined,
  req: Pick<ExecutorStepRequest, "staticSystemPrefix" | "dynamicContext" | "prompt">,
): void {
  const active = scanner ?? getPatternOnlySecretScanner();
  for (const segment of [req.staticSystemPrefix, req.dynamicContext, req.prompt]) {
    if (!segment) continue;
    const res = active.scan(segment);
    if (!res.clean) {
      const kinds = [...new Set(res.findings.map((f) => f.kind))].join(",");
      throw new Error(`PreSendSecretBlocked: outbound executor prompt contained secret pattern (${kinds})`);
    }
  }
}

export function redactExecutorText(text: string, redactor?: OutputRedactor): string {
  const afterVault = redactor && redactor.size() > 0 ? redactor.redactText(text) : text;
  return scrubSecretPatterns(afterVault);
}

export function emitRedactedExecutorEvent(
  onEvent: ((ev: ExecutorEvent) => void) | undefined,
  redactor: OutputRedactor | undefined,
  ev: ExecutorEvent,
): void {
  if (!onEvent) return;
  if (ev.type === "delta" || ev.type === "thinking") {
    onEvent({ ...ev, text: redactExecutorText(ev.text, redactor) });
  } else if (ev.type === "status") {
    onEvent({ ...ev, ...(ev.detail !== undefined ? { detail: redactExecutorText(ev.detail, redactor) } : {}) });
  } else if (ev.type === "permission_staged") {
    onEvent({ ...ev, summary: redactExecutorText(ev.summary, redactor) });
  } else {
    onEvent(ev);
  }
}

/** Resolves a validated mounted folder OR creates an isolated 0700 empty temp dir (never daemon process.cwd()). */
export function prepareIsolatedCwd(mountedFolders?: readonly string[]): { cwd: string; isTemp: boolean; cleanup: () => void } {
  for (const raw of mountedFolders ?? []) {
    if (!raw || !raw.trim()) continue;
    try {
      const st = fs.lstatSync(raw);
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
      return { cwd: fs.realpathSync(raw), isTemp: false, cleanup: () => {} };
    } catch {
      continue;
    }
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-exec-cwd-"));
  if (process.platform !== "win32") fs.chmodSync(tmpDir, 0o700);
  return {
    cwd: tmpDir,
    isTemp: true,
    cleanup: () => {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // best-effort cleanup
      }
    },
  };
}

export function createIsolatedTempDir(prefix: string): { dir: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  if (process.platform !== "win32") fs.chmodSync(dir, 0o700);
  return {
    dir,
    cleanup: () => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // best-effort wipe
      }
    },
  };
}

export function killChildBounded(child: ChildProcess, graceMs = 1500): void {
  if (child.exitCode !== null || child.killed) return;
  try {
    child.kill("SIGTERM");
  } catch {
    return;
  }
  const timer = setTimeout(() => {
    if (child.exitCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
  }, graceMs);
  timer.unref?.();
}

export function sha256Text(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

export function parseStructuredPayload(text: string): Record<string, unknown> | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Not structured JSON
  }
  return undefined;
}
