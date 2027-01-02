import crypto from "node:crypto";
import type { S2BatchSagaBackend } from "../../../../packages/cognition/src/index.ts";
import {
  BotCapPresetSchema,
  DEFAULT_BOT_CAP_PRESET,
  S2SuspendedFiberStateSchema,
  WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
  type Bot,
  type CanvasEdgeInput,
  type CanvasNodeInput,
  type NoteBlockKind,
  type S2BotCreateArgs,
  type S2CanvasCreateArgs,
  type S2NoteCreateArgs,
  type S2SuspendedFiberState,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import type { OutboundLeakFirewall } from "../../../../packages/secrets/src/index.ts";
import { isBotCompartmentShredded, isCompartmentShreddedAnywhere, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { collectLiveMemoryExclusions } from "../runtime/bot-turn.ts";
import { inspectSensitiveWritePayload } from "../security/sensitive-write-guard.ts";
import { computeSpaceMandateFingerprint } from "../services/trust-cells.ts";
import { deriveBotHandle } from "../stores/bots.ts";
import type { DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";
import { S2_CONFIRM_PROGRAM_HASH, isS2FiberShredded } from "./saga-backend.ts";

export interface S2CreationToolEnv {
  readonly deps: RouteSafeDaemonDeps;
  readonly effectiveAuth: DaemonAuthContext;
  readonly space: Space | null;
  readonly preferredDestinationSpaceId?: string | null;
  readonly bot: Bot | null;
  readonly actorId: string;
  readonly verifiedInitiatedBy: string | null;
  readonly firewall: OutboundLeakFirewall;
  readonly redactText: (s: string) => string;
  readonly onBeforeMutatingEffect?: (target: string) => void;
  readonly onNotePatchCommitted?: (params: { noteId: string; revision: number }) => void;
}

function resolveArtifactDestinationSpace(env: S2CreationToolEnv): Space {
  const { deps, space, effectiveAuth, preferredDestinationSpaceId } = env;
  if (!space) throw new Error("SpaceRequiredForEffectClass: artifact creation requires a Space");
  const isPersonalInbox =
    space.id === "spc_personal_inbox" || space.tags.includes("system:personal-inbox");
  if (
    isPersonalInbox &&
    effectiveAuth.isHuman &&
    (!effectiveAuth.spaceId || effectiveAuth.spaceId === space.id)
  ) {
    const allActive = deps.store
      .listSpaces({ includeArchived: false })
      .filter(
        (s) =>
          s.id !== "spc_personal_inbox" &&
          !s.tags.includes("system:personal-inbox") &&
          s.lifecycleState === "active" &&
          s.status !== "dropped" &&
          s.archivedAtMs === null &&
          !isSpaceCompartmentShredded(deps, s),
      );
    const activeIds = new Set(allActive.map((s) => s.id));
    const visibleUserSpaces = allActive.filter((s) => {
      const upgradeTag = s.tags.find((t) => t.startsWith("upgraded_to_shared:"));
      if (!upgradeTag) return true;
      const targetSharedId = upgradeTag.slice("upgraded_to_shared:".length);
      return !activeIds.has(targetSharedId);
    });
    if (preferredDestinationSpaceId && preferredDestinationSpaceId !== "spc_personal_inbox") {
      const preferred =
        visibleUserSpaces.find((s) => s.id === preferredDestinationSpaceId) ??
        allActive.find((s) => s.id === preferredDestinationSpaceId);
      if (preferred) {
        deps.kekManager.ensureCompartmentKek(deps.kernel, preferred.compartmentId);
        return preferred;
      }
    }
    if (visibleUserSpaces.length > 0) {
      const chosen = [...visibleUserSpaces].sort((a, b) => b.updatedAtMs - a.updatedAtMs)[0]!;
      deps.kekManager.ensureCompartmentKek(deps.kernel, chosen.compartmentId);
      return chosen;
    }
  }
  return space;
}

export function executeS2NoteCreate(env: S2CreationToolEnv, args: S2NoteCreateArgs): Record<string, unknown> {
  const { deps, bot, verifiedInitiatedBy, firewall, redactText } = env;
  const space = resolveArtifactDestinationSpace(env);
  if (isSpaceCompartmentShredded(deps, space)) {
    throw new Error(`CompartmentShredded: space '${space.id}' was crypto-shredded`);
  }
  if (space.lifecycleState === "archived" || space.status === "dropped") {
    throw new Error(`SpaceArchived: wake space '${space.id}' first`);
  }
  const leakTexts = [
    args.title,
    ...(args.tags ?? []),
    ...(args.blocks ?? []).map((b) => b.content),
  ];
  const verdict = inspectSensitiveWritePayload({ firewall, texts: leakTexts, sourceKind: "note" });
  if (verdict.action !== "allow") {
    throw new Error(
      `SecretLeakBlocked: ${verdict.findings.map((f) => f.kind).join(",") || "secret detected in note_create"}`,
    );
  }

  const createAuthor: "silan" | "persona" = bot ? "persona" : "silan";
  const createActorId = bot ? `bot:${bot.id}` : "silan:brain";
  const mappedBlocks = (args.blocks ?? []).map((b) => {
    const rawKind = b.kind ?? "paragraph";
    let kind: NoteBlockKind = "paragraph";
    let headingLevel: number | null = null;
    let content = b.content;
    if (rawKind === "heading") {
      kind = "heading";
      headingLevel = b.headingLevel ?? 2;
    } else if (rawKind === "bullet") {
      kind = "list";
      content = /^[-*+]\s/.test(b.content.trim()) ? b.content : `- ${b.content}`;
    } else if (rawKind === "todo") {
      kind = "list";
      content = /^[-*+]\s*\[[ xX]\]/.test(b.content.trim()) ? b.content : `- [ ] ${b.content}`;
    } else if (rawKind === "quote") {
      kind = "quote";
    } else if (rawKind === "code") {
      kind = "code";
    }
    return {
      kind,
      headingLevel,
      content,
      author: createAuthor,
      actorId: createActorId,
    };
  });

  env.onBeforeMutatingEffect?.("note:create");
  const created = deps.noteStore.createNote({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    title: args.title,
    author: createAuthor,
    actorId: createActorId,
    ...(mappedBlocks.length > 0 ? { blocks: mappedBlocks } : {}),
    tags: args.tags,
  });
  env.onNotePatchCommitted?.({ noteId: created.id, revision: created.revision });
  deps.store.emitEvent({
    type: "note.created",
    spaceId: space.id,
    entityId: created.id,
    authorityEpoch: deps.kernel.getAuthorityEpoch(),
    payload: {
      title: created.title,
      revision: created.revision,
      blockCount: created.blocks.length,
      author: createAuthor,
      actorKind: "assistant",
      actorId: createActorId,
      actorCertainty: "verified",
      botId: bot?.id ?? null,
      initiatedByActorId: verifiedInitiatedBy,
    },
  });
  return {
    ok: true,
    spaceId: space.id,
    spaceName: redactText(space.name),
    noteId: created.id,
    title: redactText(created.title),
    revision: created.revision,
  };
}

export function executeS2CanvasCreate(env: S2CreationToolEnv, args: S2CanvasCreateArgs): Record<string, unknown> {
  const { deps, bot, verifiedInitiatedBy, firewall, redactText } = env;
  const space = resolveArtifactDestinationSpace(env);
  if (isSpaceCompartmentShredded(deps, space)) {
    throw new Error(`CompartmentShredded: space '${space.id}' was crypto-shredded`);
  }
  if (space.lifecycleState === "archived" || space.status === "dropped") {
    throw new Error(`SpaceArchived: wake space '${space.id}' first`);
  }
  const leakTexts = [
    args.title,
    ...(args.nodes ?? []).flatMap((n) => [n.id, n.label, n.kind, n.content]),
    ...(args.edges ?? []).flatMap((e) => [e.from, e.to, e.label]),
  ];
  const verdict = inspectSensitiveWritePayload({ firewall, texts: leakTexts, sourceKind: "note" });
  if (verdict.action !== "allow") {
    throw new Error(
      `SecretLeakBlocked: ${verdict.findings.map((f) => f.kind).join(",") || "secret detected in canvas_create"}`,
    );
  }

  const rawNodes = args.nodes ?? [];
  const cols = Math.max(1, Math.ceil(Math.sqrt(Math.max(1, rawNodes.length))));
  const usedNodeIds = new Set<string>();
  const labelToNodeId = new Map<string, string>();
  const canvasNodes: CanvasNodeInput[] = rawNodes.map((n, idx) => {
    let nodeId = n.id?.trim() || `node_${idx + 1}`;
    while (usedNodeIds.has(nodeId)) {
      nodeId = `${nodeId}_${crypto.randomBytes(2).toString("hex")}`;
    }
    usedNodeIds.add(nodeId);
    if (!labelToNodeId.has(n.label)) labelToNodeId.set(n.label, nodeId);

    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = n.x !== undefined ? n.x : col * 320;
    const y = n.y !== undefined ? n.y : row * 220;
    if (n.kind?.trim().toLowerCase() === "group") {
      return {
        id: nodeId,
        type: "group" as const,
        label: n.label,
        x,
        y,
        width: 360,
        height: 260,
      };
    }
    const textBody =
      n.content && n.content.trim().length > 0 ? `### ${n.label}\n\n${n.content.trim()}` : n.label;
    return {
      id: nodeId,
      type: "text" as const,
      text: textBody,
      x,
      y,
      width: 260,
      height: n.content && n.content.trim().length > 0 ? 160 : 120,
    };
  });

  const usedEdgeIds = new Set<string>();
  const resolveEndpoint = (ref: string): string => {
    if (usedNodeIds.has(ref)) return ref;
    const byLabel = labelToNodeId.get(ref);
    if (byLabel) return byLabel;
    return ref;
  };
  const canvasEdges: CanvasEdgeInput[] = (args.edges ?? []).map((e, idx) => {
    let edgeId = `edge_${idx + 1}`;
    while (usedEdgeIds.has(edgeId)) {
      edgeId = `${edgeId}_${crypto.randomBytes(2).toString("hex")}`;
    }
    usedEdgeIds.add(edgeId);
    return {
      id: edgeId,
      fromNode: resolveEndpoint(e.from),
      toNode: resolveEndpoint(e.to),
      toEnd: "arrow" as const,
      ...(e.label ? { label: e.label } : {}),
    };
  });

  const createAuthor: "silan" | "persona" = bot ? "persona" : "silan";
  const createActorId = bot ? `bot:${bot.id}` : "silan:brain";
  const strictCompartmentId = space.spaceKind === "shared" ? space.compartmentId : null;
  env.onBeforeMutatingEffect?.("canvas:create");
  const canvas = deps.noteStore.createCanvas({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    title: args.title,
    nodes: canvasNodes,
    edges: canvasEdges,
    author: createAuthor,
    actorId: createActorId,
    strictCompartmentId,
    excludedCompartmentIds: collectLiveMemoryExclusions(deps).excludedCompartmentIds,
  });
  deps.store.emitEvent({
    type: "canvas.created",
    spaceId: space.id,
    entityId: canvas.id,
    authorityEpoch: deps.kernel.getAuthorityEpoch(),
    payload: {
      title: canvas.title,
      kind: canvas.kind,
      revision: canvas.revision,
      nodeCount: canvas.nodes.length,
      edgeCount: canvas.edges.length,
      author: createAuthor,
      actorKind: "assistant",
      actorId: createActorId,
      actorCertainty: "verified",
      botId: bot?.id ?? null,
      initiatedByActorId: verifiedInitiatedBy,
      source: "s2.canvas_create",
    },
  });
  return {
    ok: true,
    spaceId: space.id,
    spaceName: redactText(space.name),
    canvasId: canvas.id,
    title: redactText(canvas.title),
    nodeCount: canvas.nodes.length,
    edgeCount: canvas.edges.length,
  };
}

export function executeS2BotCreate(env: S2CreationToolEnv, args: S2BotCreateArgs): Record<string, unknown> {
  const { deps, effectiveAuth, space, bot, actorId, firewall, redactText } = env;
  if (bot) {
    throw new Error("SovereignGateDenied: mounted Bots cannot create other Bots");
  }
  if (!effectiveAuth.isHuman && actorId !== "silan:brain") {
    throw new Error("SovereignGateDenied: bot_create requires human-initiated Silan authority");
  }
  const verdict = inspectSensitiveWritePayload({
    firewall,
    texts: [args.name, args.roleSummary, args.systemInstructions],
    sourceKind: "note",
  });
  if (verdict.action !== "allow") {
    throw new Error(
      `SecretLeakBlocked: ${verdict.findings.map((f) => f.kind).join(",") || "secret detected in bot_create"}`,
    );
  }

  // Closed/default-safe capability ceiling: zero file writes, zero browser, zero external egress, zero fallback escalation.
  const safeCapPreset = BotCapPresetSchema.parse({
    ...DEFAULT_BOT_CAP_PRESET,
    allowedRights: ["ReadPlain", "Propose"],
    allowFileWrite: false,
    allowBrowser: false,
    allowExternalEgress: false,
    maxSpendUsdPerTurn: null,
    allowedFallbackProviders: [],
  });

  const baseHandle = deriveBotHandle(args.name);
  let candidateHandle = baseHandle;
  if (deps.store.bots.getBotByHandle(candidateHandle)) {
    const suffix = crypto.randomBytes(2).toString("hex");
    candidateHandle = deriveBotHandle(`${baseHandle.slice(0, 58)}-${suffix}`);
  }

  const botId = `bot_${crypto.randomUUID()}`;
  const botCompartmentId = `cmp_bot_${botId}`;
  if (isCompartmentShreddedAnywhere(deps, botCompartmentId)) {
    throw new Error("CompartmentAlreadyShredded");
  }

  env.onBeforeMutatingEffect?.(`bot:${botId}`);
  const authorityEpoch = deps.kernel.getAuthorityEpoch();
  const createdBot = deps.store.bots.createBot(
    {
      id: botId,
      name: args.name,
      handle: candidateHandle,
      ...(args.roleSummary ? { description: args.roleSummary } : {}),
      personaPrompt: args.systemInstructions,
      compartmentId: botCompartmentId,
      defaultHarness: "s2",
      toolWhitelist: [],
      capPreset: safeCapPreset,
      tags: [],
    },
    authorityEpoch,
  );
  deps.kekManager.ensureCompartmentKek(deps.kernel, createdBot.compartmentId);

  let boundToSpace = false;
  if (
    args.bindCurrentSpace === true &&
    space !== null &&
    space.spaceKind === "personal" &&
    space.lifecycleState === "active" &&
    space.status === "active" &&
    !isSpaceCompartmentShredded(deps, space) &&
    !isBotCompartmentShredded(deps, createdBot)
  ) {
    deps.store.bots.attachBotToSpace(
      space.id,
      {
        botId: createdBot.id,
        ...(args.roleSummary ? { roleLabel: args.roleSummary.slice(0, 120) } : {}),
        status: "active",
        capCeiling: safeCapPreset,
        autoAttached: true,
      },
      authorityEpoch,
    );
    boundToSpace = true;
  }

  return {
    ok: true,
    botId: createdBot.id,
    name: redactText(createdBot.name),
    boundToSpace,
  };
}

export function checkOrSuspendWindowsRestrictedSandboxCompute(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space | null;
  readonly bot: Bot | null;
  readonly actorId: string;
  readonly effectiveActorScope: string;
  readonly resolvedOwnerGrantEligible: boolean;
  readonly runId: string | null;
  readonly callId: string;
  readonly sagaBackend: S2BatchSagaBackend | null;
  readonly onBeforeMutatingEffect?: (target: string) => void;
}): Record<string, unknown> | null {
  const {
    deps,
    space,
    bot,
    actorId,
    effectiveActorScope,
    resolvedOwnerGrantEligible,
    runId,
    callId,
    sagaBackend,
    onBeforeMutatingEffect,
  } = params;

  const isAuthorized = (): boolean => {
    if (!space) return false;
    const currentEpoch = deps.kernel.getAuthorityEpoch();
    const currentMandateFp = computeSpaceMandateFingerprint(deps.store, space.id);
    if (deps.trustCellStore) {
      const cells = deps.trustCellStore.listCells(space.id);
      if (
        cells.some(
          (cell) =>
            cell.state === "amortized" &&
            cell.authorityEpoch === currentEpoch &&
            cell.mandateFingerprint === currentMandateFp &&
            cell.actorScope === effectiveActorScope,
        )
      ) {
        return true;
      }
    }
    if (
      deps.authorizationMode === "explicit_default_b" &&
      resolvedOwnerGrantEligible &&
      deps.workspaceGrantStore?.hasSchema() === true
    ) {
      const activeGrants = deps.workspaceGrantStore.listGrants(space.id, { activeOnly: true });
      if (
        activeGrants.some(
          (g) => g.ownerActorId === actorId && g.actorScope === WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
        )
      ) {
        return true;
      }
    }
    try {
      const fiberIds = deps.envelopeStore.listCompartmentArtifactIds(space.compartmentId, "sessions", "s2_fiber_");
      for (const artId of fiberIds) {
        const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(space.compartmentId, "sessions", artId);
        const parsed = S2SuspendedFiberStateSchema.safeParse(raw);
        if (!parsed.success) continue;
        const f = parsed.data;
        if (
          f.spaceId === space.id &&
          f.compartmentId === space.compartmentId &&
          f.kind === "confirmation" &&
          f.toolName === "sandbox_compute" &&
          f.status === "resumed" &&
          f.authorityEpoch === currentEpoch &&
          f.mandateFingerprint === currentMandateFp &&
          !isS2FiberShredded(deps.store, space.id, f.fiberId) &&
          (f.ownership.ownerBotId ?? null) === (bot?.id ?? null)
        ) {
          return true;
        }
      }
    } catch {
      // fail closed if envelope store unreadable
    }
    return false;
  };

  if (isAuthorized()) return null;

  if (!space || !sagaBackend) {
    return {
      isolationMode: "windows-restricted",
      verdict: "reject",
      exitCode: null,
      stdout: "",
      stderr: "",
      mountedDirs: [],
      rejectReason:
        "WindowsRestrictedConfirmationRequired: sandbox_compute on Windows requires an active Space for human confirmation",
    };
  }

  const fiberId = `fib_s2_${crypto.randomBytes(8).toString("hex")}`;
  const ts = deps.nowMs();
  const epoch = deps.kernel.getAuthorityEpoch();
  const summary =
    "需要确认：Windows 环境下无 Linux bwrap 内核命名空间，将在受限隔离模式（windows-restricted：清空环境变量、独立临时目录、只读快照输入）下运行计算脚本";
  onBeforeMutatingEffect?.(`fiber:${fiberId}`);
  deps.kernel.suspendFiber(fiberId, 1, S2_CONFIRM_PROGRAM_HASH);
  const fiberState: S2SuspendedFiberState = S2SuspendedFiberStateSchema.parse({
    version: 1,
    fiberId,
    generation: 1,
    programHash: S2_CONFIRM_PROGRAM_HASH,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    kind: "confirmation",
    batchId: null,
    toolName: "sandbox_compute",
    pendingToolCallId: callId,
    summary,
    unifiedDiffs: [],
    authorityEpoch: epoch,
    mandateFingerprint: computeSpaceMandateFingerprint(deps.store, space.id),
    status: "suspended",
    ownership: {
      ownerSpaceId: space.id,
      ownerBotId: bot?.id ?? null,
      runId,
    },
    createdAtMs: ts,
    updatedAtMs: ts,
  });
  sagaBackend.saveSuspendedFiber(fiberState);
  sagaBackend.emitDaemonEvent?.("s2.fiber_suspended", {
    spaceId: space.id,
    fiberId,
    batchId: null,
    kind: "confirmation",
    toolName: "sandbox_compute",
    isolationMode: "windows-restricted",
    summary,
    ...(bot ? { botId: bot.id, botCompartmentId: bot.compartmentId } : {}),
  });
  return {
    status: "suspended",
    suspended: true,
    fiberId,
    isolationMode: "windows-restricted",
    summary,
  };
}
