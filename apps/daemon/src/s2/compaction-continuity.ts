import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  DEFAULT_S2_PROMPT_FRAGMENTS,
  estimateS2MixedTokens,
  renderSafePromptTemplate,
  S2_CHECKPOINT_MARKER,
  S2_COMPACTION_HISTORY_RECOVERY_HINT,
  type S2HistoryMessage,
  type S2PromptFragments,
} from "../../../../packages/cognition/src/index.ts";
import type {
  Bot,
  S2PersistedHistoryMessage,
  S2PersistedVaultEntry,
  S2PromptBundle,
  Space,
} from "../../../../packages/contracts/src/index.ts";
import type { MemoryAccessContext } from "../../../../packages/memory/src/index.ts";
import {
  CompartmentEnvelopeStore,
  assertArtifactsDirIntegrity,
  assertSafeArtifactSegment,
} from "../../../../packages/ports/src/effects/index.ts";
import { redactOutboundWireText, type ExecutorStepResult } from "../../../../packages/ports/src/executor/index.ts";
import type { ModelTurnMessage } from "../../../../packages/ports/src/model/index.ts";
import { secureDeleteFile, type OutputRedactor } from "../../../../packages/secrets/src/index.ts";
import { deriveActorId } from "../routes/helpers.ts";
import { isBotCompartmentShredded, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { resolveMemoryReadAccess } from "../runtime/bot-turn.ts";
import { inspectExecutorOutputPayload } from "../security/sensitive-write-guard.ts";
import { computeSpaceMandateFingerprint } from "../services/trust-cells.ts";
import type { DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";
import {
  buildOmittedHistoryContextBlock,
  estimateModelHistoryTokens,
  type AvailableVaultRecallRef,
  type SelectedPriorHistoryWindow,
} from "./prior-history.ts";
import {
  buildCompactionCheckpointArtifactId,
  isPersistedOriginExcluded,
} from "./trajectory-store.ts";

const MAX_CHECKPOINT_REUSE_TOKENS = 1_200;
const MIN_CHECKPOINT_BODY_TOKENS = 48;
const MAX_CHECKPOINT_TURN_PROBE = 200;
const MAX_VAULT_RECALL_REFS = 8;

const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);
const IdStr = z.string().trim().min(1).max(200);

export const S2CompactionCheckpointArtifactSchema = z
  .object({
    version: z.literal(1),
    kind: z.literal("s2_compaction_checkpoint"),
    spaceId: IdStr.nullable(),
    compartmentId: IdStr,
    conversationId: IdStr,
    actorId: IdStr,
    actorScope: z.string().trim().min(1).max(160),
    botId: IdStr.nullable(),
    botCompartmentId: IdStr.nullable(),
    sourceTurnId: IdStr,
    sourceRunId: IdStr,
    coveredPriorTurnIds: z.array(IdStr).max(MAX_CHECKPOINT_TURN_PROBE),
    coveredPriorTurnsSha256: Sha256Hex,
    requiresSourceTurnInline: z.boolean(),
    authorityEpoch: z.number().int().min(1),
    mandateFingerprint: Sha256Hex.nullable(),
    deliberationFingerprint: Sha256Hex.nullable(),
    memoryBasisFingerprint: Sha256Hex.nullable(),
    botDisclosureFingerprint: Sha256Hex.nullable(),
    contributingBotIds: z.array(IdStr).max(64),
    contributingCompartmentIds: z.array(IdStr).max(64),
    summaryBody: z.string().trim().min(1).max(8_000),
    evidenceRefs: z
      .object({
        readFiles: z.array(z.string().trim().min(1).max(512)).max(64),
        modifiedFiles: z.array(z.string().trim().min(1).max(512)).max(64),
        touchedNotes: z.array(IdStr).max(64),
        vaultRefs: z.array(z.string().trim().min(1).max(128)).max(64),
      })
      .strict(),
    checkpointDigestSha256: Sha256Hex,
    createdAtMs: z.number().int().nonnegative(),
  })
  .strict();

export type S2CompactionCheckpointArtifact = z.infer<typeof S2CompactionCheckpointArtifactSchema>;

export type CompactionCheckpointInvalidationReason =
  | "corrupt_or_tampered"
  | "scope_mismatch"
  | "access_revoked"
  | "contributor_excluded"
  | "authority_epoch_changed"
  | "mandate_changed"
  | "deliberation_changed"
  | "bot_disclosure_changed"
  | "memory_basis_changed"
  | "source_turn_uncommitted_or_deleted"
  | "covered_turns_changed"
  | "source_turn_updates_omitted"
  | "post_checkpoint_turns_omitted"
  | "budget_too_tight";

export interface CrossTurnCompactionContinuityResult {
  readonly contextBlock?: string;
  readonly status: "reused" | "invalidated" | "none";
  readonly invalidationReason?: CompactionCheckpointInvalidationReason;
}

const sha256Hex = (value: string): string => crypto.createHash("sha256").update(value, "utf8").digest("hex");

export function buildCompactionScopeKey(params: {
  readonly spaceId: string | null;
  readonly botId: string | null;
  readonly actorId: string;
  readonly actorScope: string;
}): string {
  return `${params.spaceId ?? "bot_home"}\0${params.botId ?? "owner"}\0${params.actorId}\0${params.actorScope}`;
}

function computeCheckpointDigest(core: Omit<S2CompactionCheckpointArtifact, "checkpointDigestSha256">): string {
  return sha256Hex(JSON.stringify(core));
}

function extractXmlLines(content: string, tag: string, maxItems = 64): string[] {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(content);
  if (!match?.[1]) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of match[1].split("\n")) {
    const line = raw.trim();
    if (!line || line === "(none)" || seen.has(line)) continue;
    seen.add(line);
    out.push(line);
    if (out.length >= maxItems) break;
  }
  return out;
}

/** Parses a runtime-emitted L2 checkpoint message ONLY when `l2CompactionsTriggered >= 1`. */
function parseRuntimeCheckpointMessage(content: string): {
  readonly summaryBody: string;
  readonly readFiles: string[];
  readonly modifiedFiles: string[];
  readonly touchedNotes: string[];
  readonly vaultRefs: string[];
} | null {
  const prefix = `${S2_CHECKPOINT_MARKER}\n`;
  if (!content.startsWith(prefix) || !content.includes(S2_COMPACTION_HISTORY_RECOVERY_HINT)) return null;
  const manifestIdx = content.indexOf("\n\n<read-files>");
  if (manifestIdx <= prefix.length) return null;
  const summaryBody = content.slice(prefix.length, manifestIdx).trim().slice(0, 8_000);
  if (!summaryBody) return null;
  return {
    summaryBody,
    readFiles: extractXmlLines(content, "read-files"),
    modifiedFiles: extractXmlLines(content, "modified-files"),
    touchedNotes: extractXmlLines(content, "touched-notes"),
    vaultRefs: extractXmlLines(content, "vault-refs"),
  };
}

function computeTurnsDigest(turns: ReadonlyArray<{ id: string; userPrompt: string; assistantReply: string }>): string {
  const hash = crypto.createHash("sha256");
  for (const t of turns) hash.update(`${t.id}\0${t.userPrompt}\0${t.assistantReply}\n`);
  return hash.digest("hex");
}

function computeDeliberationFingerprint(deps: RouteSafeDaemonDeps, space: Space | null): string | null {
  if (!space) return null;
  const delibs = [...deps.store.listDeliberations(space.id)].sort((a, b) => a.id.localeCompare(b.id));
  const hash = crypto.createHash("sha256");
  for (const d of delibs) hash.update(`${d.id}\0${d.status}\0${d.chosenOption}\0${d.updatedAtMs}\n`);
  return hash.digest("hex");
}

function computeBotDisclosureFingerprint(deps: RouteSafeDaemonDeps, space: Space | null, bot: Bot | null): string | null {
  if (!bot) return null;
  const liveBot = deps.store.bots.getBot(bot.id);
  if (!liveBot || liveBot.lifecycleState === "archived" || isBotCompartmentShredded(deps, liveBot)) return "__unavailable__";
  const mount = space ? deps.store.bots.listSpaceBots(space.id).find((sb) => sb.botId === liveBot.id) : null;
  if (space && (!mount || mount.status !== "active")) return "__unavailable__";
  return sha256Hex(JSON.stringify({
    botId: liveBot.id,
    compartmentId: liveBot.compartmentId,
    lifecycleState: liveBot.lifecycleState,
    capPreset: liveBot.capPreset,
    disclosurePolicy: liveBot.disclosurePolicy,
    toolWhitelist: liveBot.toolWhitelist ?? [],
    mountStatus: mount?.status ?? null,
    capCeiling: mount?.capCeiling ?? null,
    disclosureOverride: mount?.disclosureOverride ?? null,
  }));
}

function buildCheckpointMemoryBasisContext(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space | null;
  readonly bot: Bot | null;
  readonly conversationId: string;
  readonly actorId: string;
  readonly actorScope: string;
  readonly excludedBotIds: ReadonlySet<string>;
  readonly excludedCompartmentIds: ReadonlySet<string>;
  readonly nowMs: number;
  readonly memoryCtx?: Pick<MemoryAccessContext, "validAtMs" | "targetRef"> | null;
}): MemoryAccessContext | null {
  const { deps, space, bot, conversationId, actorId, actorScope, nowMs } = params;
  const effectiveValidAtMs = params.memoryCtx?.validAtMs ?? nowMs;
  const targetRefExtra =
    params.memoryCtx?.targetRef !== undefined && params.memoryCtx.targetRef !== null
      ? { targetRef: params.memoryCtx.targetRef }
      : {};
  const isShared = space?.spaceKind === "shared";
  if (isShared && bot !== null) return null;
  const excludedBotIds = [...params.excludedBotIds];
  const excludedCompartmentIds = [...params.excludedCompartmentIds];
  if (space !== null) {
    if (bot !== null) {
      const mount = deps.store.bots.listSpaceBots(space.id).find((sb) => sb.botId === bot.id && sb.status === "active");
      if (!mount) return null;
      const shareOwnPrivate = mount.disclosureOverride?.shareOwnPrivateInSpaces ?? bot.disclosurePolicy.shareOwnPrivateInSpaces;
      return {
        actorId, spaceId: space.id, conversationId, botId: bot.id, callerMode: "bot",
        shareOwnPrivateInSpaces: shareOwnPrivate, excludedBotIds, excludedCompartmentIds,
        asOfMs: nowMs, validAtMs: effectiveValidAtMs, ...targetRefExtra,
      };
    }
    if (isShared) {
      return {
        actorId, spaceId: space.id, conversationId, strictCompartmentId: space.compartmentId,
        excludedBotIds, excludedCompartmentIds, asOfMs: nowMs, validAtMs: effectiveValidAtMs, ...targetRefExtra,
      };
    }
    const isSilanBrain = actorScope === "silan:brain";
    return {
      actorId, spaceId: space.id, conversationId,
      ...(isSilanBrain ? { callerMode: "silan_brain" as const, includeAllBots: true } : {}),
      excludedBotIds, excludedCompartmentIds, asOfMs: nowMs, validAtMs: effectiveValidAtMs, ...targetRefExtra,
    };
  }
  if (bot !== null) {
    return {
      actorId, spaceId: null, conversationId, botId: bot.id, callerMode: "bot",
      excludedBotIds, excludedCompartmentIds, asOfMs: nowMs, validAtMs: effectiveValidAtMs, ...targetRefExtra,
    };
  }
  return null;
}

function listLiveCommittedTurns(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space | null;
  readonly bot: Bot | null;
  readonly conversationId: string;
  readonly excludedBotIds: ReadonlySet<string>;
  readonly excludedCompartmentIds: ReadonlySet<string>;
}): Array<{ id: string; userPrompt: string; assistantReply: string; speakerBotId: string | null }> {
  const { deps, space, bot, conversationId, excludedBotIds, excludedCompartmentIds } = params;
  const rows = space
    ? deps.store.listSpaceTurnsPaginated(space.id, { conversationId, limit: MAX_CHECKPOINT_TURN_PROBE, excludedBotIds, excludedCompartmentIds })
    : bot
      ? deps.store.listBotTurnsPaginated(bot.id, { conversationId, limit: MAX_CHECKPOINT_TURN_PROBE, excludedBotIds, excludedCompartmentIds })
      : [];
  return rows.map((t) => ({
    id: t.id,
    userPrompt: t.userPrompt,
    assistantReply: t.assistantReply,
    speakerBotId: t.speaker?.kind === "bot" ? (t.speaker.botId ?? null) : null,
  }));
}

function secureDeleteCheckpointQuietly(dataDir: string, compartmentId: string, artifactId: string): void {
  try {
    assertSafeArtifactSegment(compartmentId, "CompartmentId");
    assertSafeArtifactSegment(artifactId, "ArtifactId");
    assertArtifactsDirIntegrity(dataDir, compartmentId);
    const filePath = path.join(path.resolve(dataDir), "artifacts", compartmentId, "sessions", `${artifactId}.enc.json`);
    const st = fs.lstatSync(filePath);
    if (!st.isSymbolicLink() && st.isFile() && st.nlink === 1) {
      if (process.platform !== "win32" && (st.mode & 0o777) !== 0o600) fs.chmodSync(filePath, 0o600);
      secureDeleteFile(filePath);
    } else if (st.isSymbolicLink() || st.isFile()) {
      fs.unlinkSync(filePath);
    }
  } catch { /* best-effort cleanup */ }
}

function truncateTextToTokens(text: string, maxTokens: number): string {
  if (maxTokens <= 0) return "";
  if (estimateS2MixedTokens(text) <= maxTokens) return text;
  const chars = Array.from(text);
  let lo = 1;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (estimateS2MixedTokens(`${chars.slice(0, mid).join("")}…`) <= maxTokens) lo = mid;
    else hi = mid - 1;
  }
  return `${chars.slice(0, lo).join("").trimEnd()}…`;
}

function mergeTurnEvidenceRefs(params: {
  readonly parsed: {
    readonly readFiles: readonly string[];
    readonly modifiedFiles: readonly string[];
    readonly touchedNotes: readonly string[];
    readonly vaultRefs: readonly string[];
  };
  readonly tailHistory: readonly S2HistoryMessage[];
  readonly stepResult: ExecutorStepResult;
}): {
  readonly readFiles: string[];
  readonly modifiedFiles: string[];
  readonly touchedNotes: string[];
  readonly vaultRefs: string[];
} {
  const readFiles = new Set<string>(params.parsed.readFiles);
  const modifiedFiles = new Set<string>(params.parsed.modifiedFiles);
  const touchedNotes = new Set<string>(params.parsed.touchedNotes);
  const vaultRefs = new Set<string>(params.parsed.vaultRefs);

  const errorCallIds = new Set<string>();
  for (const m of params.tailHistory) {
    if (m.role === "toolResult" && m.toolCallId) {
      if (m.isError) errorCallIds.add(m.toolCallId);
      else {
        for (const hit of m.content.matchAll(/\b((?:tr|vr)_[a-zA-Z0-9_-]{4,64})\b/g)) {
          if (hit[1]) vaultRefs.add(hit[1]);
        }
      }
    }
  }
  for (const m of params.tailHistory) {
    if (m.role !== "assistant" || !m.toolCalls?.length) continue;
    for (const tc of m.toolCalls) {
      if (errorCallIds.has(tc.id)) continue;
      const args = tc.arguments;
      const pathVal = typeof args.path === "string" && args.path.trim() ? args.path.trim() : null;
      const noteVal = typeof args.noteId === "string" && args.noteId.trim() ? args.noteId.trim() : null;
      if (tc.name === "doc_read_window") {
        if (pathVal) readFiles.add(pathVal);
        if (noteVal) touchedNotes.add(noteVal);
      } else if (tc.name === "note_patch_blocks" && noteVal) {
        touchedNotes.add(noteVal);
      } else if (tc.name === "files_patch_batch") {
        if (Array.isArray(args.files)) {
          for (const f of args.files) {
            if (f && typeof f === "object" && typeof (f as { path?: unknown }).path === "string") {
              const p = String((f as { path: string }).path).trim();
              if (p) modifiedFiles.add(p);
            }
          }
        }
        if (Array.isArray(args.notes)) {
          for (const n of args.notes) {
            if (n && typeof n === "object" && typeof (n as { noteId?: unknown }).noteId === "string") {
              const id = String((n as { noteId: string }).noteId).trim();
              if (id) touchedNotes.add(id);
            }
          }
        }
      }
    }
  }
  for (const tc of params.stepResult.s2Trace?.toolCalls ?? []) {
    if (tc.status !== "ok") continue;
    if (typeof tc.vaultResultId === "string" && tc.vaultResultId.trim()) vaultRefs.add(tc.vaultResultId.trim());
    if (typeof tc.noteId === "string" && tc.noteId.trim()) touchedNotes.add(tc.noteId.trim());
  }
  return {
    readFiles: [...readFiles].sort(),
    modifiedFiles: [...modifiedFiles].sort(),
    touchedNotes: [...touchedNotes].sort(),
    vaultRefs: [...vaultRefs].sort(),
  };
}

/**
 * Persists a typed, scope-bound, integrity-signed cross-turn compaction checkpoint ONLY when a settled
 * non-suspended S2 turn genuinely executed L2 compaction (`l2CompactionsTriggered >= 1`).
 */
export function persistCompactionCheckpointFromTurn(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space | null;
  readonly bot: Bot | null;
  readonly compartmentId: string;
  readonly conversationId: string;
  readonly turnId: string;
  readonly runId: string;
  readonly actorId: string;
  readonly actorScope: string;
  readonly fullHistory: readonly S2HistoryMessage[];
  readonly persistedFull: readonly S2PersistedHistoryMessage[];
  readonly stepResult: ExecutorStepResult;
  readonly excludedBotIds: ReadonlySet<string>;
  readonly excludedCompartmentIds: ReadonlySet<string>;
  readonly redactor?: OutputRedactor;
  readonly memoryCtx?: Pick<MemoryAccessContext, "validAtMs" | "targetRef"> | null;
  readonly validateRunBasis: () => { ok: true } | { ok: false; reason: string };
  readonly nowMs: number;
}): boolean {
  const { deps, space, bot, compartmentId, stepResult } = params;
  if (
    stepResult.harness !== "s2" ||
    stepResult.suspendedFiberId != null ||
    (stepResult.s2Trace?.l2CompactionsTriggered ?? 0) < 1 ||
    !params.validateRunBasis().ok
  ) {
    return false;
  }
  const head = params.persistedFull[0];
  if (!head || head.role !== "user") return false;
  const parsed = parseRuntimeCheckpointMessage(head.content);
  if (!parsed) return false;

  const fw = space ? deps.getLeakFirewallForSpace(space.id) : deps.leakFirewall;
  const scrubField = (raw: string): string => {
    const red = redactOutboundWireText(raw, params.redactor, deps.redactor);
    const guard = inspectExecutorOutputPayload({ firewall: fw, texts: [red] });
    return (guard.action !== "allow" ? guard.scrubbedText : red).trim();
  };
  const safeSummaryBody = scrubField(parsed.summaryBody).slice(0, 8_000);
  if (!safeSummaryBody) return false;

  const priorCommitted = listLiveCommittedTurns({
    deps, space, bot, conversationId: params.conversationId,
    excludedBotIds: params.excludedBotIds, excludedCompartmentIds: params.excludedCompartmentIds,
  }).filter((t) => t.id !== params.turnId);

  const contribBots = new Set<string>(head.contributingBotIds ?? []);
  const contribCmps = new Set<string>(head.contributingCompartmentIds ?? []);
  if (head.producerBotId) contribBots.add(head.producerBotId);
  if (head.producerCompartmentId) contribCmps.add(head.producerCompartmentId);
  if (bot) { contribBots.add(bot.id); contribCmps.add(bot.compartmentId); }
  for (const t of priorCommitted) {
    if (t.speakerBotId) {
      contribBots.add(t.speakerBotId);
      const b = deps.store.bots.getBot(t.speakerBotId);
      if (b) contribCmps.add(b.compartmentId);
    }
  }
  if (isPersistedOriginExcluded({ contributingBotIds: [...contribBots], contributingCompartmentIds: [...contribCmps] }, params.excludedBotIds, params.excludedCompartmentIds)) {
    return false;
  }

  const memCtx = buildCheckpointMemoryBasisContext({
    deps, space, bot, conversationId: params.conversationId, actorId: params.actorId, actorScope: params.actorScope,
    excludedBotIds: params.excludedBotIds, excludedCompartmentIds: params.excludedCompartmentIds, nowMs: params.nowMs,
    memoryCtx: params.memoryCtx,
  });
  const memoryBasisFingerprint = memCtx ? deps.memoryStore.computeVisibleMemoryBasisFingerprint(memCtx) : null;
  const botDisclosureFingerprint = computeBotDisclosureFingerprint(deps, space, bot);
  if (botDisclosureFingerprint === "__unavailable__") return false;

  const requiresSourceTurnInline =
    (stepResult.s2Trace?.steeringDeliveredCount ?? 0) > 0 ||
    (stepResult.s2Trace?.followUpsDeliveredCount ?? 0) > 0 ||
    params.fullHistory.slice(1).some((m) => m.role === "user");

  const mergedRefs = mergeTurnEvidenceRefs({
    parsed,
    tailHistory: params.fullHistory.slice(1),
    stepResult,
  });
  const core: Omit<S2CompactionCheckpointArtifact, "checkpointDigestSha256"> = {
    version: 1,
    kind: "s2_compaction_checkpoint",
    spaceId: space?.id ?? null,
    compartmentId,
    conversationId: params.conversationId,
    actorId: params.actorId,
    actorScope: params.actorScope,
    botId: bot?.id ?? null,
    botCompartmentId: bot?.compartmentId ?? null,
    sourceTurnId: params.turnId,
    sourceRunId: params.runId,
    coveredPriorTurnIds: priorCommitted.map((t) => t.id),
    coveredPriorTurnsSha256: computeTurnsDigest(priorCommitted),
    requiresSourceTurnInline,
    authorityEpoch: deps.kernel.getAuthorityEpoch(),
    mandateFingerprint: space ? computeSpaceMandateFingerprint(deps.store, space.id) : null,
    deliberationFingerprint: computeDeliberationFingerprint(deps, space),
    memoryBasisFingerprint,
    botDisclosureFingerprint,
    contributingBotIds: [...contribBots].sort().slice(0, 64),
    contributingCompartmentIds: [...contribCmps].sort().slice(0, 64),
    summaryBody: safeSummaryBody,
    evidenceRefs: {
      readFiles: mergedRefs.readFiles.map(scrubField).filter(Boolean).slice(0, 64),
      modifiedFiles: mergedRefs.modifiedFiles.map(scrubField).filter(Boolean).slice(0, 64),
      touchedNotes: mergedRefs.touchedNotes.slice(0, 64),
      vaultRefs: mergedRefs.vaultRefs.slice(0, 64),
    },
    createdAtMs: params.nowMs,
  };
  const artifact = S2CompactionCheckpointArtifactSchema.parse({
    ...core,
    checkpointDigestSha256: computeCheckpointDigest(core),
  });
  assertArtifactsDirIntegrity(deps.dataDir, compartmentId);
  const scopeKey = buildCompactionScopeKey({ spaceId: space?.id ?? null, botId: bot?.id ?? null, actorId: params.actorId, actorScope: params.actorScope });
  const artId = buildCompactionCheckpointArtifactId(params.conversationId, scopeKey);
  new CompartmentEnvelopeStore({ dataDir: deps.dataDir, kernel: deps.kernel }).saveCompartmentArtifact(
    compartmentId, "sessions", artId, artifact, params.nowMs,
  );
  return true;
}

/**
 * Resolves cross-turn compaction continuity for Turn N+1 (including after daemon restart):
 * verifies live permissions, subject/window isolation, authority/mandate/memory/disclosure freshness,
 * turn coverage without hiding newer user corrections, and tight-window budgets; falls back to
 * explicit authorized active recall entrypoints whenever a checkpoint is unavailable or invalidated.
 */
export function resolveCrossTurnCompactionContinuity(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly auth: DaemonAuthContext;
  readonly space: Space | null;
  readonly bot: Bot | null;
  readonly compartmentId: string;
  readonly conversationId: string;
  readonly priorHistoryWindow?: SelectedPriorHistoryWindow;
  readonly enrichedHistory: readonly ModelTurnMessage[];
  readonly initialVaultEntries: readonly S2PersistedVaultEntry[];
  readonly usingLegacyToolSet: boolean;
  readonly authorizedTools: readonly string[];
  readonly initialMountedTools: readonly string[];
  readonly canActivateTools: boolean;
  readonly promptBundle?: S2PromptBundle;
  readonly promptFragments?: S2PromptFragments;
  readonly redactor?: OutputRedactor;
  readonly memoryCtx?: Pick<MemoryAccessContext, "validAtMs" | "targetRef"> | null;
  readonly excludedBotIds: ReadonlySet<string>;
  readonly excludedCompartmentIds: ReadonlySet<string>;
}): CrossTurnCompactionContinuityResult {
  const { deps, auth, space, bot, compartmentId, conversationId } = params;
  const fragments = params.promptFragments ?? DEFAULT_S2_PROMPT_FRAGMENTS;
  const ccFrags = fragments.compactionContinuity;
  const authSet = new Set(params.authorizedTools);
  const mountedSet = new Set(params.initialMountedTools);
  const recallEvidenceReachable =
    !params.usingLegacyToolSet &&
    authSet.has("recall_evidence") &&
    (params.canActivateTools || mountedSet.has("recall_evidence"));

  const liveVaultRefs: AvailableVaultRecallRef[] = recallEvidenceReachable
    ? params.initialVaultEntries.slice(-MAX_VAULT_RECALL_REFS).reverse().map((e) => ({
        resultId: e.resultId,
        toolName: redactOutboundWireText(e.toolName, params.redactor, deps.redactor),
        totalLines: e.totalLines,
      }))
    : [];
  const liveVaultIdSet = new Set(params.initialVaultEntries.map((e) => e.resultId));

  const omittedBlock =
    params.priorHistoryWindow && params.priorHistoryWindow.omittedEarlierTurnCount > 0 && params.promptBundle
      ? buildOmittedHistoryContextBlock({
          conversationId,
          inlineTurnCount: params.priorHistoryWindow.priorTurns.length,
          omittedEarlierTurnCount: params.priorHistoryWindow.omittedEarlierTurnCount,
          hasMoreOmittedTurns: params.priorHistoryWindow.hasMoreOmittedTurns,
          oldestInlineTurnId: params.priorHistoryWindow.oldestInlineTurnId,
          usingLegacyToolSet: params.usingLegacyToolSet,
          authorizedTools: params.authorizedTools,
          initialMountedTools: params.initialMountedTools,
          canActivateTools: params.canActivateTools,
          promptBundle: params.promptBundle,
          promptFragments: fragments,
          ...(liveVaultRefs.length > 0 ? { availableVaultRefs: liveVaultRefs } : {}),
        })
      : "";

  const actorId = deriveActorId(auth);
  const actorScope = bot ? `bot:${bot.id}` : auth.isHuman ? "silan:brain" : `agent:${auth.principal?.trim() || "unknown"}`;
  const scopeKey = buildCompactionScopeKey({ spaceId: space?.id ?? null, botId: bot?.id ?? null, actorId, actorScope });
  const artId = buildCompactionCheckpointArtifactId(conversationId, scopeKey);

  let rawCkpt: unknown = null;
  try {
    assertArtifactsDirIntegrity(deps.dataDir, compartmentId);
    rawCkpt = new CompartmentEnvelopeStore({ dataDir: deps.dataDir, kernel: deps.kernel }).loadCompartmentArtifact(
      compartmentId, "sessions", artId,
    );
  } catch {
    rawCkpt = null;
  }
  if (!rawCkpt) {
    return { ...(omittedBlock ? { contextBlock: omittedBlock } : {}), status: "none" };
  }

  const buildInvalidatedResult = (reason: CompactionCheckpointInvalidationReason): CrossTurnCompactionContinuityResult => {
    const sections: string[] = [
      [
        ccFrags.checkpointInvalidatedHeader,
        renderSafePromptTemplate(ccFrags.checkpointInvalidatedNote, { reason }),
      ].join("\n"),
    ];
    if (omittedBlock) {
      sections.push(omittedBlock);
    } else if (params.promptBundle) {
      const recallFallback = buildOmittedHistoryContextBlock({
        conversationId,
        inlineTurnCount: params.priorHistoryWindow?.priorTurns.length ?? Math.floor(params.enrichedHistory.length / 2),
        omittedEarlierTurnCount: Math.max(1, params.priorHistoryWindow?.omittedEarlierTurnCount ?? 1),
        hasMoreOmittedTurns: params.priorHistoryWindow?.hasMoreOmittedTurns ?? false,
        oldestInlineTurnId: params.priorHistoryWindow?.oldestInlineTurnId ?? null,
        usingLegacyToolSet: params.usingLegacyToolSet,
        authorizedTools: params.authorizedTools,
        initialMountedTools: params.initialMountedTools,
        canActivateTools: params.canActivateTools,
        promptBundle: params.promptBundle,
        promptFragments: fragments,
        ...(liveVaultRefs.length > 0 ? { availableVaultRefs: liveVaultRefs } : {}),
      });
      if (recallFallback) sections.push(recallFallback);
    }
    return { contextBlock: sections.join("\n\n"), status: "invalidated", invalidationReason: reason };
  };

  const parsed = S2CompactionCheckpointArtifactSchema.safeParse(rawCkpt);
  if (!parsed.success) return buildInvalidatedResult("corrupt_or_tampered");
  const ckpt = parsed.data;
  const { checkpointDigestSha256, ...core } = ckpt;
  if (computeCheckpointDigest(core) !== checkpointDigestSha256) return buildInvalidatedResult("corrupt_or_tampered");
  if (
    ckpt.spaceId !== (space?.id ?? null) ||
    ckpt.compartmentId !== compartmentId ||
    ckpt.conversationId !== conversationId ||
    ckpt.actorId !== actorId ||
    ckpt.actorScope !== actorScope ||
    ckpt.botId !== (bot?.id ?? null) ||
    ckpt.botCompartmentId !== (bot?.compartmentId ?? null)
  ) {
    return buildInvalidatedResult("scope_mismatch");
  }
  if (isPersistedOriginExcluded({ contributingBotIds: ckpt.contributingBotIds, contributingCompartmentIds: ckpt.contributingCompartmentIds }, params.excludedBotIds, params.excludedCompartmentIds)) {
    secureDeleteCheckpointQuietly(deps.dataDir, compartmentId, artId);
    return buildInvalidatedResult("contributor_excluded");
  }

  const nowMs = (deps.nowMs ?? Date.now)();
  const liveSpace = space ? deps.store.getSpace(space.id) : null;
  if (space && (!liveSpace || liveSpace.lifecycleState === "archived" || liveSpace.status !== "active" || isSpaceCompartmentShredded(deps, liveSpace))) {
    return buildInvalidatedResult("access_revoked");
  }
  const readAccess = resolveMemoryReadAccess(deps, auth, {
    spaceId: space?.id ?? null, conversationId, botId: bot?.id ?? null,
    callerMode: bot ? "bot" : undefined,
    validAtMs: params.memoryCtx?.validAtMs ?? nowMs,
    ...(params.memoryCtx?.targetRef ? { targetRef: params.memoryCtx.targetRef } : {}),
  });
  if (!readAccess.ok) return buildInvalidatedResult("access_revoked");
  if (ckpt.authorityEpoch !== deps.kernel.getAuthorityEpoch()) return buildInvalidatedResult("authority_epoch_changed");
  if (ckpt.mandateFingerprint !== (space ? computeSpaceMandateFingerprint(deps.store, space.id) : null)) return buildInvalidatedResult("mandate_changed");
  if (ckpt.deliberationFingerprint !== computeDeliberationFingerprint(deps, space)) return buildInvalidatedResult("deliberation_changed");
  if (ckpt.botDisclosureFingerprint !== computeBotDisclosureFingerprint(deps, space, bot)) return buildInvalidatedResult("bot_disclosure_changed");

  const memCtx = buildCheckpointMemoryBasisContext({
    deps, space, bot, conversationId, actorId, actorScope,
    excludedBotIds: params.excludedBotIds, excludedCompartmentIds: params.excludedCompartmentIds, nowMs,
    memoryCtx: params.memoryCtx,
  });
  const liveMemFp = memCtx ? deps.memoryStore.computeVisibleMemoryBasisFingerprint(memCtx) : null;
  if (ckpt.memoryBasisFingerprint !== liveMemFp) return buildInvalidatedResult("memory_basis_changed");

  const liveTurns = listLiveCommittedTurns({
    deps, space, bot, conversationId, excludedBotIds: params.excludedBotIds, excludedCompartmentIds: params.excludedCompartmentIds,
  });
  const sourceIdx = liveTurns.findIndex((t) => t.id === ckpt.sourceTurnId);
  if (sourceIdx < 0) return buildInvalidatedResult("source_turn_uncommitted_or_deleted");
  const priorSlice = liveTurns.slice(0, sourceIdx);
  if (
    priorSlice.length !== ckpt.coveredPriorTurnIds.length ||
    priorSlice.some((t, i) => t.id !== ckpt.coveredPriorTurnIds[i]) ||
    computeTurnsDigest(priorSlice) !== ckpt.coveredPriorTurnsSha256
  ) {
    return buildInvalidatedResult("covered_turns_changed");
  }

  const inlineTurnIds = new Set<string>(params.priorHistoryWindow?.priorTurns.map((t) => t.id) ?? liveTurns.map((t) => t.id));
  if (ckpt.requiresSourceTurnInline && !inlineTurnIds.has(ckpt.sourceTurnId)) {
    return buildInvalidatedResult("source_turn_updates_omitted");
  }
  const postCheckpointTurns = liveTurns.slice(sourceIdx + 1);
  if (postCheckpointTurns.some((t) => !inlineTurnIds.has(t.id))) {
    return buildInvalidatedResult("post_checkpoint_turns_omitted");
  }

  // Re-verify evidence pointers under current permissions & re-redact summary body
  const fw = space ? deps.getLeakFirewallForSpace(space.id) : deps.leakFirewall;
  const scrub = (s: string): string => {
    const r = redactOutboundWireText(s, params.redactor, deps.redactor);
    const g = inspectExecutorOutputPayload({ firewall: fw, texts: [r] });
    return (g.action !== "allow" ? g.scrubbedText : r).trim();
  };
  const safeBody = scrub(ckpt.summaryBody);
  if (!safeBody) return buildInvalidatedResult("corrupt_or_tampered");

  const mountedRoots = (liveSpace?.mountedFolders ?? []).map((m) => path.resolve(m));
  const isUnderLiveMount = (rawPath: string): boolean => {
    if (mountedRoots.length === 0) return false;
    if (!path.isAbsolute(rawPath)) return !rawPath.split(/[\\/]/).includes("..");
    const resolved = path.resolve(rawPath);
    return mountedRoots.some((root) => resolved === root || resolved.startsWith(root.endsWith(path.sep) ? root : `${root}${path.sep}`));
  };
  const verifiedReadFiles = ckpt.evidenceRefs.readFiles.filter(isUnderLiveMount).map(scrub).filter(Boolean).slice(0, 12);
  const verifiedModifiedFiles = ckpt.evidenceRefs.modifiedFiles.filter(isUnderLiveMount).map(scrub).filter(Boolean).slice(0, 12);
  const verifiedNotes: string[] = [];
  if (space && deps.noteStore) {
    for (const nid of ckpt.evidenceRefs.touchedNotes) {
      try {
        const n = deps.noteStore.getNote(nid, { spaceId: space.id });
        if (n && n.spaceId === space.id && n.compartmentId === space.compartmentId && n.wikiStatus !== "archived") {
          verifiedNotes.push(`${n.id} (rev=${n.revision})`);
        }
      } catch { /* drop invisible note */ }
      if (verifiedNotes.length >= 12) break;
    }
  }
  const verifiedVaultRefs = recallEvidenceReachable
    ? ckpt.evidenceRefs.vaultRefs.filter((rid) => liveVaultIdSet.has(rid)).slice(0, MAX_VAULT_RECALL_REFS)
    : [];

  const effectiveCoveredThroughId =
    ckpt.requiresSourceTurnInline && ckpt.coveredPriorTurnIds.length > 0
      ? ckpt.coveredPriorTurnIds[ckpt.coveredPriorTurnIds.length - 1]!
      : ckpt.sourceTurnId;
  const headerLines = [
    ccFrags.checkpointHeader,
    renderSafePromptTemplate(ccFrags.checkpointAuthorityNote, { coveredThroughTurnId: effectiveCoveredThroughId }),
    '<compaction_checkpoint authority="context_only">',
  ];
  const refLines: string[] = [];
  if (verifiedReadFiles.length > 0) refLines.push(`- readFiles: ${verifiedReadFiles.join(", ")}`);
  if (verifiedModifiedFiles.length > 0) refLines.push(`- modifiedFiles: ${verifiedModifiedFiles.join(", ")}`);
  if (verifiedNotes.length > 0) refLines.push(`- touchedNotes: ${verifiedNotes.join(", ")}`);
  if (verifiedVaultRefs.length > 0) refLines.push(`- vaultRefs (recall_evidence): ${verifiedVaultRefs.join(", ")}`);
  const footerLines = [
    ...(refLines.length > 0 ? [ccFrags.evidenceRefsHeader, ...refLines] : []),
    "</compaction_checkpoint>",
  ];

  // Enforce tight-window budget strictly so reusing a checkpoint NEVER causes Step-0 L2 compaction churn!
  const remainingInlineBudget = params.priorHistoryWindow
    ? Math.max(0, params.priorHistoryWindow.effectiveInlineBudgetTokens - estimateModelHistoryTokens(params.enrichedHistory))
    : MAX_CHECKPOINT_REUSE_TOKENS;
  const maxReuseTokens = Math.min(MAX_CHECKPOINT_REUSE_TOKENS, remainingInlineBudget);
  const shellTokens = estimateS2MixedTokens(`${headerLines.join("\n")}\n\n${footerLines.join("\n")}`) + 8;
  const maxBodyTokens = maxReuseTokens - shellTokens;
  if (maxBodyTokens < MIN_CHECKPOINT_BODY_TOKENS) {
    return buildInvalidatedResult("budget_too_tight");
  }
  const boundedBody = truncateTextToTokens(safeBody, maxBodyTokens);
  const checkpointBlock = [...headerLines, boundedBody, ...footerLines].join("\n");

  const sections: string[] = [];
  if (omittedBlock) sections.push(omittedBlock);
  sections.push(checkpointBlock);
  return { contextBlock: sections.join("\n\n"), status: "reused" };
}
