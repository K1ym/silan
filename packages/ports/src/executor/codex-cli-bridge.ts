import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { probeExecutableAvailable } from "./types.ts";

export type CodexConfigValue = string | number | boolean | CodexConfigValue[] | CodexConfigObject;
export type CodexConfigObject = {
  [key: string]: CodexConfigValue;
};

export interface CodexOptions {
  codexPathOverride?: string;
  baseUrl?: string;
  apiKey?: string;
  config?: CodexConfigObject;
  configOverrides?: string[];
  env?: Record<string, string>;
}

export type ApprovalMode = "never" | "on-request" | "on-failure" | "untrusted";
export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access";
export type WebSearchMode = "disabled" | "cached" | "indexed" | "live";

export interface ThreadOptions {
  model?: string;
  threadSource?: string;
  sandboxMode?: SandboxMode;
  workingDirectory?: string;
  skipGitRepoCheck?: boolean;
  modelReasoningEffort?: string;
  networkAccessEnabled?: boolean;
  webSearchMode?: WebSearchMode;
  webSearchEnabled?: boolean;
  approvalPolicy?: ApprovalMode;
  additionalDirectories?: string[];
}

export interface CodexUsage {
  input_tokens: number;
  cached_input_tokens: number;
  cache_write_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens?: number;
}

export type CodexThreadItem =
  | { id: string; type: "agent_message"; text: string; phase?: string }
  | { id: string; type: "reasoning"; text: string }
  | {
      id: string;
      type: "command_execution";
      command: string;
      aggregated_output: string;
      exit_code?: number;
      status: "in_progress" | "completed" | "failed";
    }
  | {
      id: string;
      type: "file_change";
      changes: Array<{ path: string; kind: "add" | "delete" | "update" }>;
      status: "completed" | "failed";
    }
  | {
      id: string;
      type: "mcp_tool_call";
      server: string;
      tool: string;
      arguments: unknown;
      result?: { content: unknown[]; _meta?: unknown; structured_content?: unknown };
      error?: { message: string };
      status: "in_progress" | "completed" | "failed";
    }
  | { id: string; type: "tool_call"; tool: string }
  | { id: string; type: "web_search"; call_id?: string; query: string }
  | { id: string; type: "todo_list"; items: Array<{ text: string; completed: boolean }> }
  | { id: string; type: "error"; message: string; severity?: "warning" };

export type ThreadEvent =
  | { type: "thread.started"; thread_id: string }
  | { type: "turn.started" }
  | { type: "turn.completed"; usage: CodexUsage }
  | { type: "turn.failed"; error: { message: string } }
  | { type: "item.started"; item: CodexThreadItem }
  | { type: "item.updated"; item: CodexThreadItem }
  | { type: "item.completed"; item: CodexThreadItem }
  | { type: "error"; message: string };

const INTERNAL_ORIGINATOR_ENV = "CODEX_INTERNAL_ORIGINATOR_OVERRIDE";
const SILAN_ORIGINATOR_VALUE = "silan_codex_bridge";
const TOML_BARE_KEY_RX = /^[A-Za-z0-9_-]+$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatTomlKey(key: string): string {
  return TOML_BARE_KEY_RX.test(key) ? key : JSON.stringify(key);
}

function toTomlValue(value: unknown, keyPath: string): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`Codex config override at ${keyPath} must be a finite number`);
    }
    return `${value}`;
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) {
    return `[${value.map((item, idx) => toTomlValue(item, `${keyPath}[${idx}]`)).join(", ")}]`;
  }
  if (isPlainObject(value)) {
    const parts: string[] = [];
    for (const [k, child] of Object.entries(value)) {
      if (!k) throw new Error("Codex config override keys must be non-empty strings");
      if (child === undefined) continue;
      parts.push(`${formatTomlKey(k)} = ${toTomlValue(child, `${keyPath}.${k}`)}`);
    }
    return `{${parts.join(", ")}}`;
  }
  throw new Error(`Unsupported Codex config override value at ${keyPath}: ${value === null ? "null" : typeof value}`);
}

function serializeConfigOverrides(configOverrides: CodexConfigObject): string[] {
  const overrides: string[] = [];
  const walk = (value: unknown, prefix: string): void => {
    if (!isPlainObject(value)) {
      if (!prefix) throw new Error("Codex config overrides must be a plain object");
      overrides.push(`${prefix}=${toTomlValue(value, prefix)}`);
      return;
    }
    const entries = Object.entries(value);
    if (!prefix && entries.length === 0) return;
    if (prefix && entries.length === 0) {
      overrides.push(`${prefix}={}`);
      return;
    }
    for (const [key, child] of entries) {
      if (!key) throw new Error("Codex config override keys must be non-empty strings");
      if (child === undefined) continue;
      const nextPrefix = prefix ? `${prefix}.${key}` : key;
      if (isPlainObject(child)) walk(child, nextPrefix);
      else overrides.push(`${nextPrefix}=${toTomlValue(child, nextPrefix)}`);
    }
  };
  walk(configOverrides, "");
  return overrides;
}

function createOutputSchemaFile(schema: unknown): { schemaPath?: string; cleanup: () => void } {
  if (schema === undefined) return { cleanup: () => {} };
  if (!isPlainObject(schema)) throw new Error("outputSchema must be a plain JSON object");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-codex-schema-"));
  if (process.platform !== "win32") fs.chmodSync(dir, 0o700);
  const schemaPath = path.join(dir, "schema.json");
  const cleanup = () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // best-effort cleanup
    }
  };
  try {
    fs.writeFileSync(schemaPath, JSON.stringify(schema), { encoding: "utf8", mode: 0o600 });
    return { schemaPath, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

class CodexCliThread {
  private _id: string | null;
  private readonly options: CodexOptions;
  private readonly threadOptions: ThreadOptions;

  constructor(options: CodexOptions, threadOptions: ThreadOptions, id: string | null = null) {
    this.options = options;
    this.threadOptions = threadOptions;
    this._id = id;
  }

  get id(): string | null {
    return this._id;
  }

  async runStreamed(
    input: string,
    turnOpts: { outputSchema?: unknown; signal?: AbortSignal } = {},
  ): Promise<{ events: AsyncIterable<ThreadEvent> }> {
    return { events: this.streamEvents(input, turnOpts) };
  }

  private async *streamEvents(
    input: string,
    turnOpts: { outputSchema?: unknown; signal?: AbortSignal },
  ): AsyncGenerator<ThreadEvent> {
    const executablePath = this.resolveExecutable();
    const { schemaPath, cleanup } = createOutputSchemaFile(turnOpts.outputSchema);
    const opts = this.threadOptions;

    const commandArgs: string[] = ["exec", "--experimental-json"];
    if (this.options.config) {
      for (const override of serializeConfigOverrides(this.options.config)) {
        commandArgs.push("--config", override);
      }
    }
    if (this.options.configOverrides) {
      for (const override of this.options.configOverrides) {
        commandArgs.push("--config", override);
      }
    }
    if (this.options.baseUrl) {
      commandArgs.push("--config", `openai_base_url=${toTomlValue(this.options.baseUrl, "openai_base_url")}`);
    }
    if (opts.model) commandArgs.push("--model", opts.model);
    if (opts.threadSource !== undefined && !this._id) commandArgs.push("--thread-source", opts.threadSource);
    if (opts.sandboxMode) commandArgs.push("--sandbox", opts.sandboxMode);
    if (opts.workingDirectory) commandArgs.push("--cd", opts.workingDirectory);
    if (opts.additionalDirectories?.length) {
      for (const dir of opts.additionalDirectories) commandArgs.push("--add-dir", dir);
    }
    if (opts.skipGitRepoCheck) commandArgs.push("--skip-git-repo-check");
    if (schemaPath) commandArgs.push("--output-schema", schemaPath);
    if (opts.modelReasoningEffort) {
      commandArgs.push("--config", `model_reasoning_effort=${JSON.stringify(opts.modelReasoningEffort)}`);
    }
    if (opts.networkAccessEnabled !== undefined) {
      commandArgs.push("--config", `sandbox_workspace_write.network_access=${opts.networkAccessEnabled ? "true" : "false"}`);
    }
    if (opts.webSearchMode) {
      commandArgs.push("--config", `web_search=${JSON.stringify(opts.webSearchMode)}`);
    } else if (opts.webSearchEnabled === true) {
      commandArgs.push("--config", 'web_search="live"');
    } else if (opts.webSearchEnabled === false) {
      commandArgs.push("--config", 'web_search="disabled"');
    }
    if (opts.approvalPolicy) {
      commandArgs.push("--config", `approval_policy=${JSON.stringify(opts.approvalPolicy)}`);
    }
    if (this._id) {
      commandArgs.push("resume", "--", this._id);
    }

    const env: Record<string, string> = {};
    if (this.options.env) {
      Object.assign(env, this.options.env);
    } else {
      for (const [k, v] of Object.entries(process.env)) {
        if (v !== undefined) env[k] = v;
      }
    }
    if (!env[INTERNAL_ORIGINATOR_ENV]) env[INTERNAL_ORIGINATOR_ENV] = SILAN_ORIGINATOR_VALUE;
    if (this.options.apiKey) env.CODEX_API_KEY = this.options.apiKey;

    const child = spawn(executablePath, commandArgs, {
      env,
      signal: turnOpts.signal,
      shell: false,
    });

    let spawnError: Error | null = null;
    child.once("error", (err) => {
      spawnError = err;
    });
    if (!child.stdin || !child.stdout) {
      try {
        child.kill();
      } catch {
        // ignore
      }
      cleanup();
      throw new Error("CodexCliSpawnFailed: child process missing stdin or stdout");
    }

    child.stdin.write(input);
    child.stdin.end();

    const stderrChunks: Buffer[] = [];
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });

    const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.once("exit", (code, signal) => resolve({ code, signal }));
    });

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    try {
      for await (const rawLine of rl) {
        const line = rawLine.trim();
        if (!line) continue;
        let parsed: ThreadEvent;
        try {
          parsed = JSON.parse(line) as ThreadEvent;
        } catch (err) {
          throw new Error(`Failed to parse codex NDJSON event: ${line.slice(0, 200)}`, { cause: err });
        }
        if (parsed.type === "thread.started") {
          this._id = parsed.thread_id;
        } else if (parsed.type === "turn.completed") {
          parsed.usage.cache_write_input_tokens ??= 0;
        }
        yield parsed;
      }
      if (spawnError) throw spawnError;
      const { code, signal } = await exitPromise;
      if (code !== 0 || signal) {
        const stderrText = Buffer.concat(stderrChunks).toString("utf8");
        const detail = signal ? `signal ${signal}` : `code ${code ?? 1}`;
        throw new Error(`Codex Exec exited with ${detail}: ${stderrText}`);
      }
    } finally {
      rl.close();
      child.removeAllListeners();
      try {
        if (!child.killed) child.kill();
      } catch {
        // ignore
      }
      cleanup();
    }
  }

  private resolveExecutable(): string {
    if (this.options.codexPathOverride) return this.options.codexPathOverride;
    const probed = probeExecutableAvailable("codex");
    if (!probed.available || !probed.resolvedPath) {
      throw new Error(
        `CodexBinaryUnavailable: ${probed.reason ?? "codex CLI not found (install on demand via 'npm i -g @openai/codex')"}`,
      );
    }
    return probed.resolvedPath;
  }
}

/**
 * Zero-SDK subprocess client for a user-installed `codex` CLI binary (`codex exec --experimental-json`).
 * Never bundles `@openai/codex` binaries inside Silan; discovers user-installed `codex` on demand.
 */
export class CodexCliClient {
  private readonly options: CodexOptions;

  constructor(options: CodexOptions = {}) {
    this.options = options;
  }

  startThread(options: ThreadOptions = {}): CodexCliThread {
    return new CodexCliThread(this.options, options, null);
  }

  resumeThread(id: string, options: ThreadOptions = {}): CodexCliThread {
    return new CodexCliThread(this.options, options, id);
  }
}
