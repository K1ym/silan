import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SupportedAudioMimeType } from "../../../contracts/src/v03-sovereignty.ts";
import type { CredentialVault } from "../../../secrets/src/index.ts";
import { AsrUnconfiguredError } from "./types.ts";
import type { AsrProvider, AsrTranscriptionRequest, AsrTranscriptionResult } from "./types.ts";

export const DEFAULT_OPENAI_ASR_BASE_URL = "https://api.openai.com/v1";
export const DEFAULT_OPENAI_ASR_MODEL = "whisper-1";
export const DEFAULT_OPENAI_ASR_SECRET_NAMES = ["openai_asr_api_key", "asr_api_key", "openai_api_key"] as const;

const DEDICATED_ASR_SECRET_NAMES = ["openai_asr_api_key", "asr_api_key"] as const;
const CONTROL_CHAR_RX = /[\u0000-\u001f\u007f]/;
const SAFE_LANG_RX = /^(?:auto|[a-z]{2,3})$/i;
const WHISPER_TIMESTAMP_RX = /^\s*\[\d{2}:\d{2}:\d{2}(?:\.\d+)?\s*-->\s*\d{2}:\d{2}:\d{2}(?:\.\d+)?\]\s*/gm;
const AUDIO_MIME_EXT: Readonly<Record<SupportedAudioMimeType, string>> = {
  "audio/wav": "wav", "audio/ogg": "ogg", "audio/mpeg": "mp3",
  "audio/mp4": "m4a", "audio/webm": "webm", "audio/pcm": "pcm",
};

const clampInt = (val: number | undefined, fallback: number, min: number, max: number): number =>
  val === undefined || !Number.isFinite(val) ? fallback : Math.max(min, Math.min(max, Math.floor(val)));

function normalizeHttpBaseUrl(raw: string): string | null {
  try {
    const trimmed = raw.trim();
    if (!trimmed || CONTROL_CHAR_RX.test(trimmed)) return null;
    const u = new URL(trimmed);
    if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username !== "" || u.password !== "") return null;
    return trimmed.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function extractLanguageSubtag(locale?: string): string | undefined {
  const primary = locale?.trim().split(/[-_]/)[0]?.toLowerCase();
  return primary && SAFE_LANG_RX.test(primary) ? primary : undefined;
}

function validateSafeLocalFile(rawPath: string, requireExecutable: boolean): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.startsWith("-") || CONTROL_CHAR_RX.test(trimmed)) return null;
  try {
    const real = fs.realpathSync(path.resolve(trimmed));
    if (real.startsWith("-") || CONTROL_CHAR_RX.test(real) || !fs.statSync(real).isFile()) return null;
    if (requireExecutable && process.platform !== "win32") fs.accessSync(real, fs.constants.X_OK);
    return real;
  } catch {
    return null;
  }
}

export interface VaultAsrKeyResolverOptions {
  readonly vault: Pick<CredentialVault, "listMetadata" | "resolveSecretValue">;
  readonly secretNames?: readonly string[];
  readonly callerSpaceId?: string | null;
  readonly env?: NodeJS.ProcessEnv;
  readonly envVars?: readonly string[];
}

/** Dynamically resolves an ASR API key from `CredentialVault` at call time (zero plaintext cached/persisted). */
export function createVaultAsrKeyResolver(opts: VaultAsrKeyResolverOptions): {
  readonly hasApiKeyConfigured: () => boolean;
  readonly resolveApiKey: () => Promise<string | undefined>;
} {
  const secretNames = (opts.secretNames ?? DEFAULT_OPENAI_ASR_SECRET_NAMES).map((s) => s.trim()).filter(Boolean);
  const envVars = (opts.envVars ?? []).map((v) => v.trim()).filter(Boolean);
  const callerSpaceId = opts.callerSpaceId ?? null;
  const env = opts.env ?? {};

  const hasApiKeyConfigured = (): boolean => {
    try {
      const active = new Set(
        opts.vault
          .listMetadata({ spaceId: callerSpaceId, includeGlobal: true, includeRevoked: false })
          .filter((s) => !s.revoked)
          .map((s) => s.name.toLowerCase()),
      );
      if (secretNames.some((n) => active.has(n.toLowerCase()))) return true;
    } catch { /* fall through to env */ }
    return envVars.some((v) => (env[v]?.trim().length ?? 0) > 0);
  };

  const resolveApiKey = async (): Promise<string | undefined> => {
    for (const name of secretNames) {
      try {
        const res = await opts.vault.resolveSecretValue({ name, callerSpaceId, allowGlobal: true, caseInsensitive: true });
        if (res.value.trim()) return res.value.trim();
      } catch { continue; }
    }
    return envVars.map((envName) => env[envName]?.trim()).find((v) => Boolean(v));
  };
  return { hasApiKeyConfigured, resolveApiKey };
}

export interface OpenAiCompatibleAsrProviderOptions {
  readonly name?: string;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly responseFormat?: "json" | "verbose_json";
  readonly resolveApiKey: (ctx?: { signal?: AbortSignal }) => Promise<string | null | undefined> | string | null | undefined;
  readonly hasApiKeyConfigured?: () => boolean;
  readonly allowKeyless?: boolean;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

/** OpenAI-compatible `/audio/transcriptions` adapter using Node native `FormData` + `Blob` + `fetch`. */
export class OpenAiCompatibleAsrProvider implements AsrProvider {
  readonly name: string;
  private readonly normalizedBaseUrl: string | null;
  private readonly model: string;
  private readonly responseFormat: "json" | "verbose_json";
  private readonly resolveApiKeyFn: OpenAiCompatibleAsrProviderOptions["resolveApiKey"];
  private readonly hasApiKeyConfiguredFn?: () => boolean;
  private readonly allowKeyless: boolean;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: OpenAiCompatibleAsrProviderOptions) {
    this.name = opts.name?.trim() || "openai-compatible-asr";
    this.normalizedBaseUrl = normalizeHttpBaseUrl(opts.baseUrl ?? DEFAULT_OPENAI_ASR_BASE_URL);
    this.model = opts.model?.trim() || DEFAULT_OPENAI_ASR_MODEL;
    this.responseFormat = opts.responseFormat ?? "json";
    this.resolveApiKeyFn = opts.resolveApiKey;
    this.hasApiKeyConfiguredFn = opts.hasApiKeyConfigured;
    this.allowKeyless = opts.allowKeyless === true;
    this.timeoutMs = clampInt(opts.timeoutMs, 60_000, 1_000, 300_000);
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  }

  isConfigured(): boolean {
    if (!this.normalizedBaseUrl) return false;
    return this.allowKeyless || (this.hasApiKeyConfiguredFn ? Boolean(this.hasApiKeyConfiguredFn()) : true);
  }

  async transcribe(req: AsrTranscriptionRequest): Promise<AsrTranscriptionResult> {
    if (!this.isConfigured() || !this.normalizedBaseUrl) {
      throw new AsrUnconfiguredError("OpenAI-compatible ASR provider is not configured.");
    }
    if (req.signal?.aborted) throw new Error("AsrTranscriptionAborted: request aborted before dispatch");

    const rawKey = await this.resolveApiKeyFn({ signal: req.signal });
    const apiKey = typeof rawKey === "string" ? rawKey.trim() : "";
    if (!this.allowKeyless && !apiKey) {
      throw new AsrUnconfiguredError("OpenAI-compatible ASR API key is missing from CredentialVault.");
    }

    const endpoint = this.normalizedBaseUrl.endsWith("/audio/transcriptions")
      ? this.normalizedBaseUrl
      : `${this.normalizedBaseUrl}/audio/transcriptions`;
    const audioCopy = new Uint8Array(req.audio.byteLength);
    audioCopy.set(req.audio);
    const form = new FormData();
    form.append("file", new Blob([audioCopy], { type: req.mimeType }), `audio.${AUDIO_MIME_EXT[req.mimeType]}`);
    form.append("model", this.model);
    form.append("response_format", this.responseFormat);
    const lang = extractLanguageSubtag(req.locale);
    if (lang && lang !== "auto") form.append("language", lang);

    const timeoutCtrl = new AbortController();
    const timer = setTimeout(() => timeoutCtrl.abort(new Error(`AsrRequestTimeout: exceeded ${this.timeoutMs}ms`)), this.timeoutMs);
    const signal = req.signal ? AbortSignal.any([req.signal, timeoutCtrl.signal]) : timeoutCtrl.signal;

    try {
      const headers: Record<string, string> = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
      const res = await this.fetchImpl(endpoint, { method: "POST", headers, body: form, signal });
      if (!res.ok) throw new Error(`AsrUpstreamHttpError: HTTP ${res.status}`);
      if ((res.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
        const body = (await res.json()) as { text?: unknown; transcript?: unknown; duration?: unknown; durationMs?: unknown; language?: unknown };
        const transcript = typeof body.text === "string" ? body.text.trim() : typeof body.transcript === "string" ? body.transcript.trim() : "";
        const durationMs =
          typeof body.durationMs === "number" && Number.isFinite(body.durationMs)
            ? Math.max(0, Math.round(body.durationMs))
            : typeof body.duration === "number" && Number.isFinite(body.duration)
              ? Math.max(0, Math.round(body.duration * 1000))
              : undefined;
        const language = typeof body.language === "string" && body.language.trim() ? body.language.trim() : undefined;
        return { transcript, ...(durationMs !== undefined ? { durationMs } : {}), ...(language ? { language } : {}) };
      }
      return { transcript: (await res.text()).trim() };
    } finally {
      clearTimeout(timer);
    }
  }
}

export interface WhisperCppAsrProviderOptions {
  readonly name?: string;
  readonly binaryPath: string;
  readonly modelPath: string;
  readonly language?: string;
  readonly threads?: number;
  readonly extraArgs?: readonly string[];
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
}

/** Local `whisper.cpp` CLI adapter via `execFile(bin, argsArray, { shell: false })` with guaranteed tmp cleanup. */
export class WhisperCppAsrProvider implements AsrProvider {
  readonly name: string;
  private readonly binaryPath: string;
  private readonly modelPath: string;
  private readonly defaultLanguage?: string;
  private readonly threads?: number;
  private readonly extraArgs: readonly string[];
  private readonly timeoutMs: number;
  private readonly maxOutputBytes: number;

  constructor(opts: WhisperCppAsrProviderOptions) {
    this.name = opts.name?.trim() || "whisper-cpp-local";
    this.binaryPath = opts.binaryPath.trim();
    this.modelPath = opts.modelPath.trim();
    this.defaultLanguage = extractLanguageSubtag(opts.language);
    this.threads = opts.threads !== undefined ? clampInt(opts.threads, 4, 1, 32) : undefined;
    this.extraArgs = (opts.extraArgs ?? []).filter((a) => typeof a === "string" && !CONTROL_CHAR_RX.test(a));
    this.timeoutMs = clampInt(opts.timeoutMs, 120_000, 1_000, 600_000);
    this.maxOutputBytes = clampInt(opts.maxOutputBytes, 4 * 1024 * 1024, 65_536, 16 * 1024 * 1024);
  }

  private resolveValidatedPaths(): { bin: string; model: string } | null {
    const bin = validateSafeLocalFile(this.binaryPath, true);
    const model = bin ? validateSafeLocalFile(this.modelPath, false) : null;
    return bin && model ? { bin, model } : null;
  }

  isConfigured(): boolean { return this.resolveValidatedPaths() !== null; }

  async transcribe(req: AsrTranscriptionRequest): Promise<AsrTranscriptionResult> {
    const paths = this.resolveValidatedPaths();
    if (!paths) throw new AsrUnconfiguredError("Local whisper.cpp binary or model path is missing or invalid.");
    if (req.signal?.aborted) throw new Error("AsrTranscriptionAborted: request aborted before whisper.cpp execution");

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-asr-wcpp-"));
    if (process.platform !== "win32") fs.chmodSync(tmpDir, 0o700);
    const inputPath = path.join(tmpDir, `input.${AUDIO_MIME_EXT[req.mimeType]}`);
    const outPrefix = path.join(tmpDir, "transcript");
    const lang = extractLanguageSubtag(req.locale) ?? this.defaultLanguage;
    try {
      fs.writeFileSync(inputPath, req.audio, { mode: 0o600 });
      const args: string[] = ["-m", paths.model, "-f", inputPath, "-otxt", "-of", outPrefix, "--no-timestamps"];
      if (lang) args.push("-l", lang);
      if (this.threads !== undefined) args.push("-t", String(this.threads));
      args.push(...this.extraArgs);
      const stdout = await new Promise<string>((resolve, reject) => {
        execFile(
          paths.bin, args,
          { timeout: this.timeoutMs, maxBuffer: this.maxOutputBytes, signal: req.signal, shell: false, windowsHide: true, encoding: "utf8" },
          (err, out) =>
            err
              ? reject(new Error(`${(err as NodeJS.ErrnoException & { killed?: boolean }).killed ? "AsrWhisperTimeout" : "AsrWhisperExecFailed"}: whisper.cpp process exited with error`))
              : resolve(out ?? ""),
        );
      });
      const raw = fs.existsSync(`${outPrefix}.txt`) ? fs.readFileSync(`${outPrefix}.txt`, "utf8") : stdout;
      return { transcript: raw.replace(WHISPER_TIMESTAMP_RX, "").trim(), ...(lang && lang !== "auto" ? { language: lang } : {}) };
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
    }
  }
}

export interface ConfiguredAsrProviderOptions {
  readonly provider?: "openai" | "whisper_cpp" | "auto" | "none";
  readonly vault?: Pick<CredentialVault, "listMetadata" | "resolveSecretValue">;
  readonly callerSpaceId?: string | null;
  readonly env?: NodeJS.ProcessEnv;
  readonly openai?: Omit<OpenAiCompatibleAsrProviderOptions, "resolveApiKey" | "hasApiKeyConfigured"> & {
    readonly secretNames?: readonly string[];
    readonly envVars?: readonly string[];
  };
  readonly whisperCpp?: Partial<WhisperCppAsrProviderOptions>;
}

/**
 * Factory for out-of-the-box ASR wiring (`apps/daemon/src/index.ts`): returns a configured local
 * `whisper.cpp` or `CredentialVault`-backed OpenAI-compatible provider, or `undefined` when unconfigured.
 */
export function createConfiguredAsrProvider(opts: ConfiguredAsrProviderOptions = {}): AsrProvider | undefined {
  const env = opts.env ?? process.env;
  const mode = (opts.provider ?? env.SILAN_ASR_PROVIDER?.trim().toLowerCase() ?? "auto") as string;
  if (mode === "none" || mode === "disabled" || mode === "off") return undefined;

  if (mode === "whisper_cpp" || mode === "auto") {
    const binaryPath = opts.whisperCpp?.binaryPath?.trim() || env.SILAN_WHISPER_CPP_BIN?.trim() || "";
    const modelPath = opts.whisperCpp?.modelPath?.trim() || env.SILAN_WHISPER_CPP_MODEL?.trim() || "";
    if (binaryPath && modelPath) {
      const local = new WhisperCppAsrProvider({
        ...opts.whisperCpp,
        binaryPath,
        modelPath,
        language: opts.whisperCpp?.language ?? env.SILAN_WHISPER_CPP_LANGUAGE,
        threads: opts.whisperCpp?.threads ?? (env.SILAN_WHISPER_CPP_THREADS ? Number(env.SILAN_WHISPER_CPP_THREADS) : undefined),
      });
      if (local.isConfigured()) return local;
    }
    if (mode === "whisper_cpp") return undefined;
  }

  if (mode === "openai" || mode === "auto") {
    const explicitOpenAi =
      mode === "openai" || opts.openai !== undefined || Boolean(env.SILAN_ASR_BASE_URL?.trim()) || Boolean(env.SILAN_ASR_SECRET_NAME?.trim());
    const envSecret = env.SILAN_ASR_SECRET_NAME?.trim();
    const secretNames = opts.openai?.secretNames ?? (envSecret ? [envSecret] : explicitOpenAi ? DEFAULT_OPENAI_ASR_SECRET_NAMES : DEDICATED_ASR_SECRET_NAMES);
    const envVars = opts.openai?.envVars ?? (explicitOpenAi ? ["SILAN_ASR_API_KEY", "OPENAI_ASR_API_KEY", "OPENAI_API_KEY"] : ["SILAN_ASR_API_KEY", "OPENAI_ASR_API_KEY"]);
    const allowKeyless = opts.openai?.allowKeyless ?? (env.SILAN_ASR_ALLOW_KEYLESS === "true" || env.SILAN_ASR_ALLOW_KEYLESS === "1");
    const keyResolver = opts.vault
      ? createVaultAsrKeyResolver({ vault: opts.vault, secretNames, callerSpaceId: opts.callerSpaceId ?? null, env, envVars })
      : {
          hasApiKeyConfigured: () => envVars.some((k) => (env[k]?.trim().length ?? 0) > 0),
          resolveApiKey: async () => envVars.map((k) => env[k]?.trim()).find((v) => Boolean(v)),
        };
    if (!allowKeyless && !keyResolver.hasApiKeyConfigured()) return undefined;
    const cloud = new OpenAiCompatibleAsrProvider({
      ...opts.openai,
      baseUrl: opts.openai?.baseUrl?.trim() || env.SILAN_ASR_BASE_URL?.trim() || DEFAULT_OPENAI_ASR_BASE_URL,
      model: opts.openai?.model?.trim() || env.SILAN_ASR_MODEL?.trim() || DEFAULT_OPENAI_ASR_MODEL,
      resolveApiKey: () => keyResolver.resolveApiKey(),
      hasApiKeyConfigured: () => keyResolver.hasApiKeyConfigured(),
      allowKeyless,
    });
    if (cloud.isConfigured()) return cloud;
  }

  return undefined;
}
