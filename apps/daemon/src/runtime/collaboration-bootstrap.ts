import path from "node:path";
import type { Microkernel } from "../../../../packages/kernel/src/index.ts";
import {
  ACP_EXECUTOR_PORT_ID,
  AcpExecutorAdapter,
  ClaudeCliExecutorAdapter,
  CodexExecutorAdapter,
  CompartmentEnvelopeStore,
  ExecutorRegistry,
  ModelExecutorAdapter,
  PiCodingExecutorAdapter,
  S2ExecutorAdapter,
  type ExecutorIsolationLauncher,
  type ExecutorPort,
  type ExecutorStepRequest,
} from "../../../../packages/ports/src/index.ts";
import type { S2ToolBackend } from "../../../../packages/cognition/src/index.ts";
import type { CapToken, Right } from "../../../../packages/kernel/src/index.ts";
import type { ModelPort } from "../../../../packages/ports/src/model/index.ts";
import {
  getPatternOnlySecretScanner,
  OutputRedactor,
  type PreSendSecretScanner,
} from "../../../../packages/secrets/src/index.ts";
import { DaemonExecutorIsolationLauncher } from "./executor-isolation-launcher.ts";
import type { DaemonStore } from "../stores/daemon-store.ts";
import type { ActiveCollaborationAbort } from "../types.ts";

/** Registers the Ring-0 untrusted external-egress port for ACP executor permission staging (`PR-B1`). */
export function registerAcpExecutorPort(kernel: Microkernel): void {
  kernel.registerPort({
    id: ACP_EXECUTOR_PORT_ID,
    kind: "stochastic",
    trusted: false,
    externalEgress: true,
    physicalCeiling: "irreversible",
    allowedProvenance: ["claimed", "inferred", "peer"],
  });
}

/** Instantiates Space-KEK envelope store, CLI isolation launcher, and all 6 production ExecutorPort adapters (including Antigravity). */
export function createWaveC1Runtime(params: {
  dataDir: string;
  kernel: Microkernel;
  store: DaemonStore;
  modelPort: ModelPort;
  /** Retained optional for caller compatibility; adapters bind pattern-only defaults and receive per-step auth-scoped redactor/scanner (`C1-H1`). */
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
  nowMs: () => number;
  extraExecutors?: readonly ExecutorPort[];
  executorIsolationLauncher?: ExecutorIsolationLauncher;
  requireHardCliIsolation?: boolean;
  daemonHost?: string;
  getDaemonPort?: () => number;
  antigravityCommand?: string;
  antigravityArgs?: readonly string[];
  antigravityAuthProfileDir?: string;
  s2BackendFactory?: (req: ExecutorStepRequest) => S2ToolBackend;
  s2CapFactory?: (req: ExecutorStepRequest) => CapToken;
  s2CapCeilingResolver?: (req: ExecutorStepRequest) => { allowedRights: Right[]; allowFileWrite: boolean };
}): {
  envelopeStore: CompartmentEnvelopeStore;
  executorRegistry: ExecutorRegistry;
  executorIsolationLauncher: ExecutorIsolationLauncher;
  reconciledCollaborations: string[];
} {
  const envelopeStore = new CompartmentEnvelopeStore({ dataDir: params.dataDir, kernel: params.kernel });
  const patternOnlyRedactor = new OutputRedactor();
  const patternOnlyScanner = getPatternOnlySecretScanner();
  const executorIsolationLauncher =
    params.executorIsolationLauncher ??
    new DaemonExecutorIsolationLauncher({
      requireHardIsolation: params.requireHardCliIsolation ?? true,
      silanDataDir: params.dataDir,
      daemonHost: params.daemonHost,
      getDaemonPort: params.getDaemonPort,
    });
  const onEffectPrepared = (ev: { effectId: string; spaceId: string; portId: string; sinkId: string; witnessSha256: string }) => {
    params.store.emitEvent({
      type: "effect.prepared",
      spaceId: ev.spaceId,
      entityId: ev.effectId,
      authorityEpoch: params.kernel.getAuthorityEpoch(),
      payload: { portId: ev.portId, sinkId: ev.sinkId, witnessSha256: ev.witnessSha256 },
    });
  };
  const onEffectDispatched = (ev: { effectId: string; spaceId: string; portId: string; sinkId: string; state: string }) => {
    params.store.emitEvent({
      type: "effect.dispatched",
      spaceId: ev.spaceId,
      entityId: ev.effectId,
      authorityEpoch: params.kernel.getAuthorityEpoch(),
      payload: { portId: ev.portId, sinkId: ev.sinkId, state: ev.state },
    });
  };
  const executorRegistry = new ExecutorRegistry([
    new S2ExecutorAdapter({
      modelPort: params.modelPort,
      kernel: params.kernel,
      backendFactory: params.s2BackendFactory,
      capFactory: params.s2CapFactory,
      capCeilingResolver: params.s2CapCeilingResolver,
      redactor: patternOnlyRedactor,
      scanner: patternOnlyScanner,
      nowMs: params.nowMs,
    }),
    new ModelExecutorAdapter({
      modelPort: params.modelPort,
      redactor: patternOnlyRedactor,
      scanner: patternOnlyScanner,
      nowMs: params.nowMs,
    }),
    new CodexExecutorAdapter({
      envelopeStore,
      redactor: patternOnlyRedactor,
      scanner: patternOnlyScanner,
      nowMs: params.nowMs,
    }),
    new PiCodingExecutorAdapter({
      envelopeStore,
      redactor: patternOnlyRedactor,
      scanner: patternOnlyScanner,
      nowMs: params.nowMs,
    }),
    new AcpExecutorAdapter({
      harness: "acp",
      kernel: params.kernel,
      envelopeStore,
      redactor: patternOnlyRedactor,
      scanner: patternOnlyScanner,
      nowMs: params.nowMs,
      onEffectPrepared,
      onEffectDispatched,
    }),
    new AcpExecutorAdapter({
      harness: "antigravity",
      command: params.antigravityCommand ?? "agy",
      args: params.antigravityArgs ?? ["acp"],
      authProfileDir: params.antigravityAuthProfileDir ?? path.join(params.dataDir, "runtime-auth", "antigravity"),
      kernel: params.kernel,
      envelopeStore,
      redactor: patternOnlyRedactor,
      scanner: patternOnlyScanner,
      nowMs: params.nowMs,
      onEffectPrepared,
      onEffectDispatched,
    }),
    new ClaudeCliExecutorAdapter({
      envelopeStore,
      redactor: patternOnlyRedactor,
      scanner: patternOnlyScanner,
      nowMs: params.nowMs,
    }),
    ...(params.extraExecutors ?? []),
  ]);
  const reconciledCollaborations = params.store.collaborations.reconcileRunningOnStartup(
    params.kernel.getAuthorityEpoch(),
  );
  return { envelopeStore, executorRegistry, executorIsolationLauncher, reconciledCollaborations };
}

export type CollaborationAbortTarget = { readonly spaceId?: string; readonly botId?: string };
type CollaborationAbortListener = (target: CollaborationAbortTarget, reason: string) => void;

const collaborationAbortListeners = new WeakMap<
  Map<string, ActiveCollaborationAbort>,
  Set<CollaborationAbortListener>
>();

/** Registers a daemon-scoped observer invoked whenever collaborations for a Space or Bot are aborted/revoked. */
export function onCollaborationTargetAborted(
  aborts: Map<string, ActiveCollaborationAbort>,
  listener: CollaborationAbortListener,
): () => void {
  let set = collaborationAbortListeners.get(aborts);
  if (!set) {
    set = new Set();
    collaborationAbortListeners.set(aborts, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
  };
}

export function abortCollaborationsForTarget(
  aborts: Map<string, ActiveCollaborationAbort> | undefined,
  target: CollaborationAbortTarget,
  reason: string,
): void {
  if (!aborts) return;
  const hasFilter = target.spaceId !== undefined || target.botId !== undefined;
  if (!hasFilter) return;
  for (const entry of aborts.values()) {
    const matchSpace = target.spaceId === undefined || entry.spaceId === target.spaceId;
    const matchBot = target.botId === undefined || entry.botIds.includes(target.botId);
    if (matchSpace && matchBot && !entry.controller.signal.aborted) {
      entry.controller.abort(new Error(reason));
    }
  }
  const listeners = collaborationAbortListeners.get(aborts);
  if (listeners) {
    for (const listener of listeners) {
      try {
        listener(target, reason);
      } catch {
        // Observer failure must never block abort propagation
      }
    }
  }
}
