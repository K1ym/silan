import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { BwrapRoBindMount } from "./mount-mask.ts";

export type SandboxIsolationMode =
  | "bwrap-minroot-seccomp"
  | "bwrap-minroot-unshare-all"
  | "windows-restricted"
  | "degraded-audit-only";

export interface SandboxResult {
  isolationMode: SandboxIsolationMode;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  nodeModulesIntact: boolean;
  verdict: "accept" | "reject";
  rejectReason?: string;
}

export interface RunSandboxedScriptParams {
  workspaceDir: string;
  scriptPath?: string;
  commandArgv?: readonly string[];
  args?: readonly string[];
  /** Optional bounded UTF-8 stdin payload (<= 256 KiB) piped to child process (`Wave E1`). */
  stdinText?: string;
  maliciousEnvInjectAttempt?: Record<string, string>;
  baselineHarnessHash?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  requireHardIsolation?: boolean;
  silanDataDir?: string;
  writableWorktree?: boolean;
  bwrapBinary?: string;
  roBindMounts?: ReadonlyArray<BwrapRoBindMount>;
  mountMaskMaxDepth?: number;
  mountMaskMaxDirs?: number;
  onStdoutChunk?: (chunk: string) => void;
  onStderrChunk?: (chunk: string) => void;
  /** Explicit opt-in for honest Windows restricted temp-dir/clean-env execution (`Plan A`). */
  allowWindowsRestricted?: boolean;
  /** Optional explicit read-only snapshot inputs copied into the isolated Windows temp workspace. */
  readOnlyInputSnapshots?: ReadonlyArray<{ hostPath: string; targetRelPath?: string }>;
  /** Optional platform override for deterministic cross-platform verification tests. */
  platformOverride?: NodeJS.Platform;
}

export const MAX_PIPE_BYTES = 64 * 1024;
export const DEFAULT_TIMEOUT_MS = 10_000;
export const MAX_TIMEOUT_MS = 300_000;

function walkFilesSorted(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const st = fs.lstatSync(full);
    if (st.isDirectory()) walkFilesSorted(full, out);
    else if (st.isFile()) out.push(full);
  }
  return out;
}

export function fingerprintDirectory(dir: string): string {
  const hash = crypto.createHash("sha256");
  for (const file of walkFilesSorted(dir)) {
    hash.update(path.relative(dir, file));
    hash.update("\0");
    hash.update(fs.readFileSync(file));
    hash.update("\0");
  }
  return hash.digest("hex");
}

/**
 * Computes HarnessClosureHash over *.test.*, *testkit*, __mocks__, tsconfig*, vitest.config*, package.json.
 */
export function computeHarnessClosureHash(workspaceDir: string): string {
  const hash = crypto.createHash("sha256");
  for (const full of walkFilesSorted(workspaceDir)) {
    const rel = path.relative(workspaceDir, full);
    const base = path.basename(rel);
    const isHarnessFile =
      /\.test\.[cm]?[jt]sx?$/.test(base) ||
      /testkit/i.test(base) ||
      rel.includes("__mocks__") ||
      /^tsconfig.*\.json$/.test(base) ||
      /^vitest\.config\./.test(base) ||
      base === "package.json";
    if (!isHarnessFile) continue;
    hash.update(rel);
    hash.update("\0");
    if (base === "package.json") {
      try {
        const pkg = JSON.parse(fs.readFileSync(full, "utf8")) as Record<string, unknown>;
        hash.update(
          JSON.stringify({
            scripts: pkg.scripts ?? {},
            dependencies: pkg.dependencies ?? {},
            devDependencies: pkg.devDependencies ?? {},
          }),
        );
      } catch {
        hash.update(fs.readFileSync(full));
      }
    } else {
      hash.update(fs.readFileSync(full));
    }
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function resolveCommandArgv(params: RunSandboxedScriptParams, workspaceReal: string): string[] {
  if (params.commandArgv && params.commandArgv.length > 0) {
    return [...params.commandArgv];
  }
  if (!params.scriptPath) {
    throw new Error("SandboxInvalidInput: either scriptPath or commandArgv is required");
  }
  const absScript = path.isAbsolute(params.scriptPath)
    ? fs.realpathSync(params.scriptPath)
    : path.resolve(workspaceReal, params.scriptPath);
  return [fs.realpathSync(process.execPath), absScript, ...(params.args ?? [])];
}

export function clampTimeout(timeoutMs?: number): number {
  const raw = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return Math.max(100, Math.min(MAX_TIMEOUT_MS, Math.floor(raw)));
}

export function attachCappedStream(
  stream: NodeJS.ReadableStream | null,
  maxBytes: number,
  onChunk?: (chunk: string) => void,
): { read(): string } {
  const decoder = new StringDecoder("utf8");
  const parts: string[] = [];
  let collected = 0;
  let emittedBytes = 0;
  let truncated = false;
  let flushed = false;
  const emit = (text: string) => {
    if (text.length === 0) return;
    emittedBytes += Buffer.byteLength(text, "utf8");
    parts.push(text);
    if (onChunk) {
      try {
        onChunk(text);
      } catch {
        // observer failures must never crash child execution
      }
    }
  };
  const flush = () => {
    if (flushed) return;
    flushed = true;
    if (truncated) return;
    const tail = decoder.end();
    if (tail.length > 0 && emittedBytes + Buffer.byteLength(tail, "utf8") <= maxBytes) {
      emit(tail);
    }
  };
  stream?.on("data", (chunk: Buffer | string) => {
    if (collected >= maxBytes) {
      truncated = true;
      return;
    }
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    const remaining = maxBytes - collected;
    const slice = buf.byteLength > remaining ? ((truncated = true), buf.subarray(0, remaining)) : buf;
    collected += slice.byteLength;
    emit(decoder.write(slice));
  });
  stream?.once("end", flush);
  return {
    read: () => {
      flush();
      return parts.join("");
    },
  };
}
