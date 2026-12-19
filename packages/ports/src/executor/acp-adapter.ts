import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import {
  AGENT_METHODS,
  CLIENT_METHODS,
  PROTOCOL_VERSION,
  client as createAcpClient,
  ndJsonStream,
  type AgentApp,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type Stream,
  type ToolCallUpdate,
} from "@agentclientprotocol/sdk";
import type { BotCapPreset } from "../../../contracts/src/index.ts";
import type { CapToken, Microkernel } from "../../../kernel/src/index.ts";
import type { OutputRedactor, PreSendSecretScanner } from "../../../secrets/src/index.ts";
import type { CompartmentEnvelopeStore } from "../effects/envelope-store.ts";
import {
  assertOutboundPromptClean,
  buildWhitelistedEnv,
  createIsolatedExecHome,
  emitRedactedExecutorEvent,
  killAndWaitChildBounded,
  killChildBounded,
  parseStructuredPayload,
  prepareIsolatedCwd,
  redactExecutorText,
  sha256Text,
  type ExecutorCapabilities,
  type ExecutorPort,
  type ExecutorStepRequest,
  type ExecutorStepResult,
  type ExecutorToolTranscript,
} from "./types.ts";

export const ACP_EXECUTOR_PORT_ID = "acp-executor-port";

export interface AcpExecutorAdapterOptions {
  command?: string;
  args?: readonly string[];
  kernel: Microkernel;
  envelopeStore: CompartmentEnvelopeStore;
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
  permissionTimeoutMs?: number;
  pollIntervalMs?: number;
  onEffectPrepared?: (ev: { effectId: string; spaceId: string; portId: string; sinkId: string; witnessSha256: string }) => void;
  onEffectDispatched?: (ev: { effectId: string; spaceId: string; portId: string; sinkId: string; state: string }) => void;
  targetFactory?: (req: ExecutorStepRequest, cwd: string) => Stream | AgentApp;
  nowMs?: () => number;
}

function canonicalizeWithDeepestAncestor(absPath: string): string | null {
  try {
    if (fs.existsSync(absPath)) {
      const st = fs.lstatSync(absPath);
      if (st.isSymbolicLink()) return null;
      return fs.realpathSync(absPath);
    }
  } catch {
    return null;
  }
  const tail: string[] = [];
  let cur = absPath;
  while (true) {
    const parent = path.dirname(cur);
    tail.unshift(path.basename(cur));
    if (parent === cur) return null;
    cur = parent;
    try {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) return null;
      const realAncestor = fs.realpathSync(cur);
      return path.join(realAncestor, ...tail);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      return null;
    }
  }
}

function isPathInsideMounts(rawPath: string, sessionCwd: string, mounts: readonly string[]): boolean {
  if (mounts.length === 0 || !rawPath.trim()) return false;
  const abs = path.resolve(sessionCwd, rawPath);
  const candidate = canonicalizeWithDeepestAncestor(abs);
  if (!candidate) return false;
  return mounts.some((m) => {
    try {
      const st = fs.lstatSync(m);
      if (st.isSymbolicLink() || !st.isDirectory()) return false;
      const root = fs.realpathSync(m);
      return candidate === root || candidate.startsWith(`${root}${path.sep}`);
    } catch {
      return false;
    }
  });
}

export function checkAcpPermissionAgainstCapCeiling(
  toolCall: ToolCallUpdate,
  cap: BotCapPreset,
  mountedFolders: readonly string[],
  sessionCwd?: string,
): { allowed: boolean; requiresStaging: boolean; reason?: string } {
  const kind = toolCall.kind ?? "other";
  const baseCwd = sessionCwd ?? mountedFolders[0] ?? "";
  const locs = (toolCall.locations ?? []).filter((l) => typeof l.path === "string" && l.path.trim().length > 0);
  for (const loc of locs) {
    if (!baseCwd || !isPathInsideMounts(loc.path, baseCwd, mountedFolders)) {
      return { allowed: false, requiresStaging: false, reason: "UnmountedPathDenied" };
    }
  }

  if (kind === "think") {
    return { allowed: true, requiresStaging: false };
  }

  if (kind === "read" || kind === "search") {
    if (mountedFolders.length === 0 || locs.length === 0) {
      return { allowed: false, requiresStaging: false, reason: "UnmountedPathDenied" };
    }
    if (!cap.allowedRights.includes("ReadPlain")) {
      return { allowed: false, requiresStaging: false, reason: "CapCeilingDenied:ReadPlain" };
    }
    return { allowed: true, requiresStaging: false };
  }

  if (kind === "edit" || kind === "delete" || kind === "move") {
    if (!cap.allowFileWrite || !cap.allowedRights.includes("Commit")) {
      return { allowed: false, requiresStaging: false, reason: "CapCeilingDenied:allowFileWrite" };
    }
    if (mountedFolders.length === 0 || locs.length === 0) {
      return { allowed: false, requiresStaging: false, reason: "UnmountedPathDenied" };
    }
    return { allowed: true, requiresStaging: true };
  }

  if (kind === "fetch") {
    if (!cap.allowExternalEgress || !cap.allowedRights.includes("Export")) {
      return { allowed: false, requiresStaging: false, reason: "CapCeilingDenied:allowExternalEgress" };
    }
    return { allowed: true, requiresStaging: true };
  }

  // `execute` or any unknown / other kind: fail closed unless BOTH egress + write + Export are explicitly granted.
  if (!cap.allowExternalEgress || !cap.allowFileWrite || !cap.allowedRights.includes("Export")) {
    return { allowed: false, requiresStaging: false, reason: `CapCeilingDenied:${kind}` };
  }
  return { allowed: true, requiresStaging: true };
}

function mintAcpEffectCap(kernel: Microkernel, req: ExecutorStepRequest, sinkId: string, ttlMs: number): CapToken {
  const bootNow = kernel.clock.bootNowMs();
  return {
    id: `cap_acp_${crypto.randomUUID().slice(0, 12)}`,
    issuer: ACP_EXECUTOR_PORT_ID,
    subject: req.spaceId,
    compartment: req.compartmentId,
    allowedActions: [{ right: "Export", target: sinkId, purpose: "external_effect", worldScope: "real" }],
    issuedEpoch: kernel.getAuthorityEpoch(),
    execExpiresBootMs: bootNow + Math.max(10_000, ttlMs),
    kekExpiresBootMs: bootNow + Math.max(10_000, ttlMs),
    worldScope: "real",
    maxDisclosureBits: 0,
  };
}

/**
 * Production ExecutorPort over @agentclientprotocol/sdk (Apache-2.0).
 * Enforces capCeiling BEFORE staging Ring-0 2PC, uses PR-B1 opaque-digest Ring-0 staging + Space-KEK envelopes,
 * and cancels pending Ring-0 effects + kills subprocess immediately on AbortSignal / authority_epoch flip / timeout.
 */
export class AcpExecutorAdapter implements ExecutorPort {
  readonly capabilities: ExecutorCapabilities = {
    harness: "acp",
    supportsStreaming: true,
    supportsResume: false,
    supportsToolCalls: true,
    supportsStructuredOutput: true,
    requiresExternalBinary: true,
  };

  private readonly opts: AcpExecutorAdapterOptions;
  private readonly nowMs: () => number;

  constructor(opts: AcpExecutorAdapterOptions) {
    this.opts = opts;
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  async isAvailable(): Promise<{ available: boolean; reason?: string }> {
    if (this.opts.targetFactory) return { available: true };
    if (!this.opts.command) return { available: false, reason: "ACP command not configured" };
    return { available: true };
  }

  async executeStep(req: ExecutorStepRequest): Promise<ExecutorStepResult> {
    assertOutboundPromptClean(this.opts.scanner, req);
    if (req.signal.aborted) throw new Error("ExecutorAborted: signal already aborted before ACP dispatch");

    const startMs = this.nowMs();
    const startEpoch = this.opts.kernel.getAuthorityEpoch();
    const isolatedCwd = prepareIsolatedCwd(req.mountedFolders);
    const isolatedHome = this.opts.targetFactory ? null : createIsolatedExecHome("silan-exec-home-");
    const pendingEffects = new Set<string>();
    const toolTranscripts: ExecutorToolTranscript[] = [];
    const chunks: string[] = [];
    let child: ChildProcess | null = null;
    let spawnError: Error | null = null;
    let rejectSpawn: ((err: Error) => void) | null = null;
    const spawnErrorPromise = new Promise<never>((_resolve, reject) => {
      rejectSpawn = reject;
    });
    spawnErrorPromise.catch(() => {});

    const cancelAllPending = () => {
      for (const effId of pendingEffects) {
        try {
          this.opts.kernel.cancelEffect(effId);
        } catch {
          // already resolved/cancelled
        }
      }
      pendingEffects.clear();
      if (child) killChildBounded(child);
    };

    const onAbort = () => cancelAllPending();
    req.signal.addEventListener("abort", onAbort, { once: true });

    try {
      emitRedactedExecutorEvent(req.onEvent, this.opts.redactor, { type: "status", state: "thinking" });
      let target: Stream | AgentApp;
      if (this.opts.targetFactory) {
        target = this.opts.targetFactory(req, isolatedCwd.cwd);
      } else {
        if (!this.opts.command) throw new Error("AcpUnavailable: no ACP command configured");
        const env = buildWhitelistedEnv(isolatedHome!.envVars);
        child = spawn(this.opts.command, [...(this.opts.args ?? [])], {
          shell: false,
          detached: process.platform !== "win32",
          cwd: isolatedCwd.cwd,
          env,
          stdio: ["pipe", "pipe", "pipe"],
        });
        child.on("error", (err) => {
          spawnError = err;
          rejectSpawn?.(new Error(`AcpSpawnFailed: ${err.message}`));
        });
        child.stdin?.on("error", () => {});
        const stdin = Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>;
        const stdout = Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>;
        target = ndJsonStream(stdin, stdout);
      }

      const app = createAcpClient({ name: "silan-acp-client" })
        .onRequest(CLIENT_METHODS.session_request_permission, async ({ params }): Promise<RequestPermissionResponse> => {
          return this.handlePermissionRequest(params, req, isolatedCwd.cwd, startEpoch, pendingEffects);
        })
        .onNotification(CLIENT_METHODS.session_update, ({ params }) => {
          const u = params.update;
          if (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text") {
            const safe = redactExecutorText(u.content.text, this.opts.redactor);
            chunks.push(safe);
            emitRedactedExecutorEvent(req.onEvent, this.opts.redactor, { type: "delta", text: safe });
          } else if (u.sessionUpdate === "agent_thought_chunk" && u.content.type === "text") {
            emitRedactedExecutorEvent(req.onEvent, this.opts.redactor, { type: "thinking", text: u.content.text });
          } else if (u.sessionUpdate === "tool_call") {
            emitRedactedExecutorEvent(req.onEvent, this.opts.redactor, {
              type: "tool_start",
              toolName: u.name ?? u.title ?? u.kind ?? "tool",
              callId: u.toolCallId,
            });
          } else if (u.sessionUpdate === "tool_call_update" && (u.status === "completed" || u.status === "failed")) {
            const excerpt = redactExecutorText(JSON.stringify(u.rawOutput ?? u.title ?? ""), this.opts.redactor).slice(0, 400);
            const outputSha256 = sha256Text(excerpt);
            const status = u.status === "failed" ? "error" : "ok";
            const toolName = u.name ?? u.title ?? u.kind ?? "tool";
            emitRedactedExecutorEvent(req.onEvent, this.opts.redactor, { type: "tool_end", toolName, callId: u.toolCallId, status, outputSha256 });
            toolTranscripts.push({ toolName, status, outputSha256, excerpt });
          }
        });

      const fullPrompt = [
        req.staticSystemPrefix,
        req.dynamicContext ? `\n[Context Manifest]\n${req.dynamicContext}` : "",
        `\n[Task]\n${req.prompt}`,
      ].join("\n");

      const connectPromise = app.connectWith(target, async (ctx) => {
        await ctx.request(AGENT_METHODS.initialize, { protocolVersion: PROTOCOL_VERSION });
        await ctx.buildSession({ cwd: isolatedCwd.cwd, mcpServers: [] }).withSession(async (session) => {
          await session.prompt(fullPrompt, { cancellationSignal: req.signal, stopWaitingOnCancel: true });
        });
      });
      await (child ? Promise.race([connectPromise, spawnErrorPromise]) : connectPromise);
      if (spawnError) throw new Error(`AcpSpawnFailed: ${(spawnError as Error).message}`);

      if (req.signal.aborted) throw new Error("ExecutorAborted: ACP session aborted");
      const finalText = redactExecutorText(chunks.join("").trim(), this.opts.redactor);
      const structuredPayload = parseStructuredPayload(finalText);
      emitRedactedExecutorEvent(req.onEvent, this.opts.redactor, { type: "status", state: "done" });

      return {
        text: finalText,
        ...(structuredPayload ? { structuredPayload } : {}),
        toolTranscripts,
        usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, durationMs: Math.max(0, this.nowMs() - startMs) },
        harness: "acp",
        provider: req.provider,
        modelId: req.modelId,
      };
    } finally {
      req.signal.removeEventListener("abort", onAbort);
      cancelAllPending();
      if (child) await killAndWaitChildBounded(child);
      isolatedHome?.cleanup();
      isolatedCwd.cleanup();
    }
  }

  private async handlePermissionRequest(
    params: RequestPermissionRequest,
    req: ExecutorStepRequest,
    sessionCwd: string,
    startEpoch: number,
    pendingEffects: Set<string>,
  ): Promise<RequestPermissionResponse> {
    const check = checkAcpPermissionAgainstCapCeiling(params.toolCall, req.capCeiling, req.mountedFolders ?? [], sessionCwd);
    if (!check.allowed) {
      return { outcome: { outcome: "cancelled" } };
    }
    const allowOpt = params.options.find((o) => o.kind === "allow_once");
    if (!allowOpt) {
      return { outcome: { outcome: "cancelled" } };
    }
    if (!check.requiresStaging) {
      return { outcome: { outcome: "selected", optionId: allowOpt.optionId } };
    }

    const effectId = `eff_acp_${crypto.randomUUID().slice(0, 12)}`;
    const sinkId = "acp_permission";
    const witnessSha256 = sha256Text(
      JSON.stringify({
        toolCallId: params.toolCall.toolCallId,
        kind: params.toolCall.kind ?? "other",
        name: params.toolCall.name ?? "",
        locations: params.toolCall.locations ?? [],
      }),
    );
    const timeoutMs = this.opts.permissionTimeoutMs ?? 30_000;
    const pollMs = this.opts.pollIntervalMs ?? 25;

    this.opts.kernel.prepareExternalEffect({
      effectId,
      portId: ACP_EXECUTOR_PORT_ID,
      declaredClass: "irreversible",
      mutexTuple: sha256Text(`${req.spaceId}:${sinkId}:${params.toolCall.toolCallId}`),
      sinkId,
      idempotent: false,
      probeMode: "monotonic_cursor",
      preWatermark: `sha256:${witnessSha256}`,
      payload: { witnessSha256, kind: params.toolCall.kind ?? "other" },
      cap: mintAcpEffectCap(this.opts.kernel, req, sinkId, timeoutMs + 5_000),
      cost: { money: 0 },
      taintLabels: ["space_context"],
      authorizedByHuman: false,
    });
    pendingEffects.add(effectId);

    const summary = redactExecutorText(
      `ACP permission requested: ${params.toolCall.title ?? params.toolCall.name ?? params.toolCall.kind ?? "action"}`,
      this.opts.redactor,
    ).slice(0, 400);

    this.opts.envelopeStore.saveEffectEnvelope({
      version: 1,
      effectId,
      spaceId: req.spaceId,
      compartmentId: req.compartmentId,
      portId: ACP_EXECUTOR_PORT_ID,
      sinkId,
      effectClass: "irreversible",
      summary,
      witnessSha256,
      payload: {
        toolCallId: params.toolCall.toolCallId,
        kind: params.toolCall.kind ?? "other",
        name: params.toolCall.name ?? null,
        title: redactExecutorText(params.toolCall.title ?? "", this.opts.redactor),
      },
      createdAtMs: this.nowMs(),
    });
    this.opts.onEffectPrepared?.({ effectId, spaceId: req.spaceId, portId: ACP_EXECUTOR_PORT_ID, sinkId, witnessSha256 });
    emitRedactedExecutorEvent(req.onEvent, this.opts.redactor, { type: "permission_staged", effectId, summary });

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (req.signal.aborted || this.opts.kernel.getAuthorityEpoch() !== startEpoch) {
        try { this.opts.kernel.cancelEffect(effectId); } catch { /* ignore */ }
        pendingEffects.delete(effectId);
        return { outcome: { outcome: "cancelled" } };
      }
      const eff = this.opts.kernel.getEffect(effectId);
      if (!eff || eff.state === "Reconciled" || eff.state === "Confirmed") {
        pendingEffects.delete(effectId);
        return { outcome: { outcome: "cancelled" } };
      }
      if (eff.state === "Authorized") {
        pendingEffects.delete(effectId);
        const disp = await this.opts.kernel.dispatchExternalEffect(effectId, async () => ({
          ok: true,
          witness: { witnessSha256 },
        }));
        this.opts.onEffectDispatched?.({
          effectId,
          spaceId: req.spaceId,
          portId: ACP_EXECUTOR_PORT_ID,
          sinkId,
          state: disp.state,
        });
        if (disp.state === "Confirmed") {
          return { outcome: { outcome: "selected", optionId: allowOpt.optionId } };
        }
        return { outcome: { outcome: "cancelled" } };
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }

    try { this.opts.kernel.cancelEffect(effectId); } catch { /* ignore */ }
    pendingEffects.delete(effectId);
    return { outcome: { outcome: "cancelled" } };
  }
}
