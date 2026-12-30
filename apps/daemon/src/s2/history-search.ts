import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type { S2DocReadWindowArgs } from "../../../../packages/cognition/src/index.ts";
import {
  getCompiledRegexSpec,
  runRegexExecOverClausesWithBudget,
  type CompiledPatternSpec,
  type RegexTimeBudget,
} from "../../../../packages/cognition/src/regex-guard.ts";
import {
  S2PersistedTurnTrajectorySchema,
  S2PersistedVaultSnapshotSchema,
  S2_HARD_KERNEL_CEILINGS,
  type Bot,
  type S2DocSearchArgs,
  type S2PersistedHistoryMessage,
  type S2PersistedTurnTrajectory,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import {
  parseSearchQuery,
  scoreTextMatch,
  type MemoryAccessContext,
  type ParsedSearchQuery,
} from "../../../../packages/memory/src/index.ts";
import {
  CompartmentEnvelopeStore,
  assertArtifactsDirIntegrity,
} from "../../../../packages/ports/src/effects/index.ts";
import {
  isBotCompartmentShredded,
  isCompartmentShreddedAnywhere,
  isSpaceCompartmentShredded,
} from "../runtime/basis.ts";
import { resolveMemoryReadAccess } from "../runtime/bot-turn.ts";
import type { RawTurnSearchScope } from "../stores/daemon-store.ts";
import type {
  DaemonAuthContext,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
} from "../types.ts";

export type HistorySearchDeps = Pick<RouteStorageCoreDeps, "dataDir" | "kernel" | "store"> &
  Pick<RouteMemoryWikiDeps, "memoryStore">;
import {
  buildTraceArtifactId,
  buildVaultArtifactId,
  isPersistedOriginExcluded,
} from "./trajectory-store.ts";
import { collectShreddedExclusions } from "./turn-persistence.ts";

const MAX_SCANNED_TRACES = 200;
const MAX_SCANNED_VAULTS = 64;
const MAX_ENTRY_SCAN_CHARS = 256 * 1024;
const SUPERSEDED_SCORE_MULTIPLIER = 0.35;
const MAX_SNIPPET_CHARS = 300;
const REGEX_LINE_BATCH_SIZE = 128;
const EVENT_LOOP_YIELD_BUDGET_MS = 4;

export interface S2DocSearchHistoryHit {
  readonly kind: "turn" | "trace" | "vault";
  readonly turnId: string | null;
  readonly conversationId: string;
  readonly timestampMs: number;
  readonly role: "user" | "assistant" | "toolCall" | "toolResult" | "vault";
  readonly toolName?: string;
  readonly resultId?: string;
  readonly matchSource: "fts5" | "substring" | "regex" | "trace" | "vault";
  readonly score: number;
  readonly snippet: string;
  readonly speakerLabel?: string;
  readonly superseded?: boolean;
}

export interface SearchSovereignHistoryParams {
  readonly deps: HistorySearchDeps;
  readonly auth: DaemonAuthContext;
  readonly space: Space | null;
  readonly bot: Bot | null;
  readonly memoryCtx?: MemoryAccessContext;
  readonly args: S2DocSearchArgs;
  readonly redactText: (s: string) => string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface SearchSovereignHistoryResult {
  readonly hits: S2DocSearchHistoryHit[];
  readonly truncated: boolean;
  readonly timedOut?: boolean;
}

export interface ReadSovereignHistoryTurnWindowParams {
  readonly deps: HistorySearchDeps;
  readonly auth: DaemonAuthContext;
  readonly space: Space | null;
  readonly bot: Bot | null;
  readonly memoryCtx?: MemoryAccessContext;
  readonly args: S2DocReadWindowArgs;
  readonly redactText: (s: string) => string;
}

export interface ReadSovereignHistoryTurnWindowResult {
  readonly targetKind: "history_turn";
  readonly turnId: string;
  readonly conversationId: string;
  readonly timestampMs: number;
  readonly hasTrace: boolean;
  readonly traceMessageCount: number;
  readonly totalLines: number;
  readonly startLine: number;
  readonly linesReturned: number;
  readonly hasMore: boolean;
  readonly content: string;
}

interface ResolvedHistoryAccess {
  readonly scope: RawTurnSearchScope;
  readonly compartmentId: string;
  readonly spaceId: string | null;
  readonly botId: string | null;
  readonly isSharedSpace: boolean;
  readonly excludedBotIds: ReadonlySet<string>;
  readonly excludedCompartmentIds: ReadonlySet<string>;
}

function truncateUtf16Safe(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const cut =
    text.charCodeAt(maxChars - 1) >= 0xd800 && text.charCodeAt(maxChars - 1) <= 0xdbff
      ? maxChars - 1
      : maxChars;
  return text.slice(0, cut);
}

function sliceUtf16Safe(text: string, start: number, end: number): string {
  let s = Math.max(0, start);
  let e = Math.min(text.length, end);
  if (s > 0 && s < text.length && text.charCodeAt(s) >= 0xdc00 && text.charCodeAt(s) <= 0xdfff) {
    s += 1;
  }
  if (e > s && e < text.length && text.charCodeAt(e - 1) >= 0xd800 && text.charCodeAt(e - 1) <= 0xdbff) {
    e -= 1;
  }
  return text.slice(s, e);
}

function extractCenteredSnippet(text: string, matchIndex: number): string {
  const flat = text.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
  if (flat.length <= MAX_SNIPPET_CHARS) return truncateUtf16Safe(flat, MAX_SNIPPET_CHARS);
  const flatIdx = text
    .slice(0, Math.max(0, Math.min(text.length, matchIndex)))
    .replace(/\r?\n/g, " ")
    .replace(/\s+/g, " ")
    .trimStart().length;
  const safeIdx = Math.max(0, Math.min(flat.length - 1, flatIdx));
  const half = Math.floor(MAX_SNIPPET_CHARS / 2);
  let start = Math.max(0, safeIdx - half);
  let end = Math.min(flat.length, start + MAX_SNIPPET_CHARS);
  if (end - start < MAX_SNIPPET_CHARS) {
    start = Math.max(0, end - MAX_SNIPPET_CHARS);
  }
  const hasPrefix = start > 0;
  const hasSuffix = end < flat.length;
  const innerBudget = MAX_SNIPPET_CHARS - (hasPrefix ? 3 : 0) - (hasSuffix ? 3 : 0);
  const body = sliceUtf16Safe(flat, start, start + innerBudget);
  return truncateUtf16Safe(`${hasPrefix ? "..." : ""}${body}${hasSuffix ? "..." : ""}`, MAX_SNIPPET_CHARS);
}

function findLiteralMatch(
  redactedText: string,
  parsed: ParsedSearchQuery,
  ignoreCase: boolean,
): { matched: boolean; matchIndex: number; score: number } {
  if (!redactedText) return { matched: false, matchIndex: -1, score: 0 };
  const hay = ignoreCase ? redactedText.toLowerCase() : redactedText;
  const needle = ignoreCase ? parsed.raw.toLowerCase() : parsed.raw;
  const exactIdx = hay.indexOf(needle);
  if (exactIdx >= 0) {
    return { matched: true, matchIndex: exactIdx, score: 0.96 };
  }
  if (!ignoreCase) return { matched: false, matchIndex: -1, score: 0 };

  let firstIdx = -1;
  let hits = 0;
  for (const tok of parsed.allTokens) {
    const idx = hay.indexOf(tok.toLowerCase());
    if (idx >= 0) {
      hits += 1;
      if (firstIdx < 0 || idx < firstIdx) firstIdx = idx;
    }
  }
  const allTokensMatched = parsed.allTokens.length > 0 && hits === parsed.allTokens.length;
  const strongMultiTokenOverlap =
    parsed.allTokens.length >= 2 && hits >= 2 && hits / parsed.allTokens.length >= 0.5;
  if (allTokensMatched || strongMultiTokenOverlap) {
    const sc = scoreTextMatch({ title: "", body: redactedText }, parsed);
    return { matched: true, matchIndex: firstIdx, score: sc };
  }
  if (parsed.cjkTrigrams.length > 0) {
    let triHits = 0;
    let triIdx = -1;
    for (const tri of parsed.cjkTrigrams) {
      const idx = hay.indexOf(tri.toLowerCase());
      if (idx >= 0) {
        triHits += 1;
        if (triIdx < 0 || idx < triIdx) triIdx = idx;
      }
    }
    if (triHits > 0 && triHits / parsed.cjkTrigrams.length >= 0.5) {
      const sc = scoreTextMatch({ title: "", body: redactedText }, parsed);
      return { matched: true, matchIndex: triIdx, score: sc };
    }
  }
  return { matched: false, matchIndex: -1, score: 0 };
}

function resolveSovereignHistoryAccess(params: {
  deps: HistorySearchDeps;
  auth: DaemonAuthContext;
  space: Space | null;
  bot: Bot | null;
  memoryCtx?: MemoryAccessContext;
}): ResolvedHistoryAccess | null {
  const { deps, auth, space, bot, memoryCtx } = params;
  const shredExcl = collectShreddedExclusions(deps);
  const excludedBotIds = new Set<string>(shredExcl.excludedBotIds);
  const excludedCompartmentIds = new Set<string>(shredExcl.excludedCompartmentIds);

  for (const b of memoryCtx?.excludedBotIds ?? []) excludedBotIds.add(b);
  for (const c of memoryCtx?.excludedCompartmentIds ?? []) excludedCompartmentIds.add(c);

  if (space !== null) {
    const liveSpace = deps.store.getSpace(space.id);
    if (
      !liveSpace ||
      isSpaceCompartmentShredded(deps, liveSpace) ||
      isCompartmentShreddedAnywhere(deps, liveSpace.compartmentId)
    ) {
      throw new Error(`CompartmentShredded: space '${space.id}' was crypto-shredded or is pending shred`);
    }
    if (liveSpace.lifecycleState === "archived" || liveSpace.status === "dropped") {
      throw new Error(`SpaceArchived: space '${space.id}' is not active`);
    }
    if (liveSpace.spaceKind === "shared" && bot !== null) {
      throw new Error("SharedSpacePersonalBotBlocked: personal bots cannot access Shared Space history");
    }
    if (bot !== null) {
      const liveBot = deps.store.bots.getBot(bot.id);
      if (
        !liveBot ||
        isBotCompartmentShredded(deps, liveBot) ||
        isCompartmentShreddedAnywhere(deps, liveBot.compartmentId)
      ) {
        throw new Error(`CompartmentShredded: bot '${bot.id}' was crypto-shredded or is pending shred`);
      }
      if (liveBot.lifecycleState === "archived") {
        throw new Error(`BotArchived: bot '${bot.id}' is archived`);
      }
    }
    // Fail-closed Ring-0 active KEK check
    deps.kernel.getActiveKekBuffer(liveSpace.compartmentId);

    const access = resolveMemoryReadAccess(deps, auth, {
      spaceId: liveSpace.id,
      botId: bot?.id ?? null,
      callerMode: bot ? "bot" : undefined,
    });
    if (!access.ok) {
      throw new Error(access.error);
    }
    for (const b of access.ctx.excludedBotIds ?? []) excludedBotIds.add(b);
    for (const c of access.ctx.excludedCompartmentIds ?? []) excludedCompartmentIds.add(c);
    if (liveSpace.spaceKind === "personal" && bot === null) {
      for (const cmpId of deps.store.bots.getExcludedBotCompartmentIds()) {
        excludedCompartmentIds.add(cmpId);
      }
    }
    return {
      scope: { kind: "space", spaceId: liveSpace.id, compartmentId: liveSpace.compartmentId },
      compartmentId: liveSpace.compartmentId,
      spaceId: liveSpace.id,
      botId: bot?.id ?? null,
      isSharedSpace: liveSpace.spaceKind === "shared",
      excludedBotIds,
      excludedCompartmentIds,
    };
  }

  if (bot !== null) {
    if (auth.spaceId) {
      throw new Error("BotAccessDenied: space-scoped principal cannot access Bot Home history");
    }
    if (!auth.isHuman && auth.principal !== `bot:${bot.id}`) {
      throw new Error("BotAccessDenied: unauthorized principal for Bot Home history");
    }
    const liveBot = deps.store.bots.getBot(bot.id);
    if (
      !liveBot ||
      isBotCompartmentShredded(deps, liveBot) ||
      isCompartmentShreddedAnywhere(deps, liveBot.compartmentId)
    ) {
      throw new Error(`CompartmentShredded: bot '${bot.id}' was crypto-shredded or is pending shred`);
    }
    if (liveBot.lifecycleState === "archived") {
      throw new Error(`BotArchived: bot '${bot.id}' is archived`);
    }
    // Fail-closed Ring-0 active KEK check
    deps.kernel.getActiveKekBuffer(liveBot.compartmentId);

    if (auth.isHuman) {
      const access = resolveMemoryReadAccess(deps, auth, {
        spaceId: null,
        botId: liveBot.id,
        callerMode: "bot",
      });
      if (!access.ok) {
        throw new Error(access.error);
      }
      for (const b of access.ctx.excludedBotIds ?? []) excludedBotIds.add(b);
      for (const c of access.ctx.excludedCompartmentIds ?? []) excludedCompartmentIds.add(c);
    }
    return {
      scope: { kind: "bot_home", botId: liveBot.id, compartmentId: liveBot.compartmentId },
      compartmentId: liveBot.compartmentId,
      spaceId: null,
      botId: liveBot.id,
      isSharedSpace: false,
      excludedBotIds,
      excludedCompartmentIds,
    };
  }

  return null;
}

function listArtifactIdsNewestFirst(
  envStore: CompartmentEnvelopeStore,
  dataDir: string,
  compartmentId: string,
  prefix: string,
  cap: number,
): { ids: string[]; capped: boolean } {
  let rawIds: string[];
  try {
    rawIds = envStore.listCompartmentArtifactIds(compartmentId, "sessions", prefix);
  } catch {
    return { ids: [], capped: false };
  }
  if (rawIds.length === 0) return { ids: [], capped: false };
  const sessionsDir = path.join(path.resolve(dataDir), "artifacts", compartmentId, "sessions");
  const withMtime: Array<{ id: string; mtimeMs: number }> = [];
  for (const id of rawIds) {
    try {
      const st = fs.lstatSync(path.join(sessionsDir, `${id}.enc.json`));
      if (st.isSymbolicLink() || !st.isFile()) continue;
      withMtime.push({ id, mtimeMs: st.mtimeMs });
    } catch {
      continue;
    }
  }
  withMtime.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  const capped = withMtime.length > cap;
  return { ids: withMtime.slice(0, cap).map((x) => x.id), capped };
}

function matchesTimeWindow(tsMs: number, sinceMs?: number, untilMs?: number): boolean {
  if (sinceMs !== undefined && tsMs < sinceMs) return false;
  if (untilMs !== undefined && tsMs > untilMs) return false;
  return true;
}

function isTrajectoryInAccessScope(traj: S2PersistedTurnTrajectory, access: ResolvedHistoryAccess): boolean {
  if (traj.compartmentId !== access.compartmentId) return false;
  if (access.scope.kind === "space") {
    if (traj.spaceId !== access.spaceId) return false;
  } else {
    if (traj.spaceId !== null || traj.botId !== access.botId) return false;
  }
  if (
    isPersistedOriginExcluded(
      { producerBotId: traj.botId, producerCompartmentId: traj.botCompartmentId },
      access.excludedBotIds,
      access.excludedCompartmentIds,
    )
  ) {
    return false;
  }
  return true;
}

/**
 * Ring-0-filtered, read-only lossless history search across raw conversation turns (`turns_fts`)
 * and encrypted compartment S2 traces (`s2_trace_*.enc.json`) / vaults (`s2_vault_*.enc.json`).
 * Enforces strict Space / Shared Space / Bot Home isolation, excluded/shredded Bot filtering,
 * ReDoS-safe regex guards, and mandatory secret redaction before snippet extraction.
 */
export async function searchSovereignHistory(
  params: SearchSovereignHistoryParams,
): Promise<SearchSovereignHistoryResult> {
  const { deps, args, redactText, signal } = params;
  const access = resolveSovereignHistoryAccess(params);
  if (!access) return { hits: [], truncated: false };
  if (signal?.aborted) return { hits: [], truncated: true };

  const limit = Math.max(1, Math.min(S2_HARD_KERNEL_CEILINGS.absoluteMaxDocSearchLimit, Math.floor(args.limit)));
  const sinceMs = args.sinceIso !== undefined ? Date.parse(args.sinceIso) : undefined;
  const untilMs = args.untilIso !== undefined ? Date.parse(args.untilIso) : undefined;
  const timeoutMs = Math.min(
    S2_HARD_KERNEL_CEILINGS.absoluteMaxDocSearchTimeoutMs,
    Math.max(500, Math.floor(params.timeoutMs ?? 5_000)),
  );
  const deadlineMs = Date.now() + timeoutMs;
  const regexSpec =
    args.mode === "regex" ? getCompiledRegexSpec(args.query, args.ignoreCase ? "i" : "") : null;
  if (args.mode === "regex" && !regexSpec) {
    throw new Error("UnsafeRegexPattern: regex rejected by ReDoS safety guard");
  }
  const parsedQuery = args.mode === "literal" ? parseSearchQuery(args.query) : null;
  const budget: RegexTimeBudget = { remainingMs: Math.min(timeoutMs, 2_000), exhausted: false };

  const collected: S2DocSearchHistoryHit[] = [];
  let truncated = false;
  let timedOut = false;

  const excludeSuperseded = args.excludeSuperseded === true;
  const supersededQuotes = deps.memoryStore
    .listSupersededEvidenceQuotes(access.compartmentId, {
      excludedBotIds: access.excludedBotIds,
      excludedCompartmentIds: access.excludedCompartmentIds,
      callerBotId: access.botId,
      conversationId: args.conversationId,
    })
    .map((q) => redactText(q).replace(/\s+/g, " ").trim().toLowerCase())
    .filter((q) => q.length >= 3 && !/^\[redacted(?::[^\]]+)?\]$/.test(q));
  const isTextSuperseded = (safeText: string): boolean => {
    if (supersededQuotes.length === 0 || !safeText) return false;
    const norm = safeText.replace(/\s+/g, " ").toLowerCase();
    return supersededQuotes.some((q) => norm.includes(q));
  };

  let lastYieldMs = performance.now();
  const maybeYieldEventLoop = async (): Promise<boolean> => {
    if (performance.now() - lastYieldMs < EVENT_LOOP_YIELD_BUDGET_MS) return false;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    lastYieldMs = performance.now();
    if (signal?.aborted) {
      truncated = true;
      return true;
    }
    if (Date.now() >= deadlineMs || budget.exhausted || timedOut) {
      timedOut = true;
      truncated = true;
      return true;
    }
    return false;
  };

  const toRedactedBoundedText = (rawText: string, alreadyRedacted = false): string => {
    // Redact the intact string FIRST (persisted trace/vault entries are already size-capped and
    // OutputRedactor is linear Aho-Corasick) before clamping to MAX_ENTRY_SCAN_CHARS, preventing
    // any outer-cut secret bisection even when earlier redactions shrink string length (R2-B1).
    const redactedFull = alreadyRedacted ? rawText : redactText(rawText);
    return redactedFull.length > MAX_ENTRY_SCAN_CHARS
      ? truncateUtf16Safe(redactedFull, MAX_ENTRY_SCAN_CHARS)
      : redactedFull;
  };

  interface PendingRedactedCandidate {
    readonly rawText: string;
    readonly alreadyRedacted?: boolean;
    readonly onMatched: (m: { snippet: string; score: number; safeText: string }) => void;
  }

  const evaluateCandidateBatch = async (candidates: readonly PendingRedactedCandidate[]): Promise<void> => {
    if (candidates.length === 0) return;
    const safeTexts: string[] = new Array(candidates.length);
    for (let i = 0; i < candidates.length; i += 1) {
      if (await maybeYieldEventLoop()) return;
      if (signal?.aborted) { truncated = true; return; }
      if (Date.now() >= deadlineMs || budget.exhausted || timedOut) { timedOut = true; truncated = true; return; }
      const c = candidates[i]!;
      safeTexts[i] = toRedactedBoundedText(c.rawText, Boolean(c.alreadyRedacted));
    }

    if (args.mode === "literal") {
      for (let i = 0; i < candidates.length; i += 1) {
        if (await maybeYieldEventLoop()) return;
        const safeText = safeTexts[i]!;
        if (!safeText) continue;
        const m = findLiteralMatch(safeText, parsedQuery!, args.ignoreCase);
        if (!m.matched) continue;
        candidates[i]!.onMatched({ snippet: extractCenteredSnippet(safeText, m.matchIndex), score: m.score, safeText });
      }
      return;
    }

    const matchOffsets = new Int32Array(candidates.length).fill(-1);
    const splitLines: Array<readonly string[]> = safeTexts.map((s) => (s ? s.split(/\r?\n/) : []));
    let entryCursor = 0;
    let lineCursor = 0;
    let lineOffset = 0;
    let abortedOrTimedOut = false;

    while (entryCursor < candidates.length) {
      if (await maybeYieldEventLoop()) { abortedOrTimedOut = true; break; }
      if (signal?.aborted) { abortedOrTimedOut = true; break; }
      const leftMs = deadlineMs - Date.now();
      if (leftMs <= 0) {
        budget.exhausted = true;
        abortedOrTimedOut = true;
        break;
      }

      const batch: Array<{ entryIdx: number; offset: number; text: string }> = [];
      while (entryCursor < candidates.length && batch.length < REGEX_LINE_BATCH_SIZE) {
        const lines = splitLines[entryCursor]!;
        if (matchOffsets[entryCursor]! >= 0 || lineCursor >= lines.length) {
          entryCursor += 1;
          lineCursor = 0;
          lineOffset = 0;
          continue;
        }
        const lineText = lines[lineCursor]!;
        batch.push({ entryIdx: entryCursor, offset: lineOffset, text: lineText });
        lineOffset += lineText.length + 1;
        lineCursor += 1;
      }
      if (batch.length === 0) break;

      budget.remainingMs = Math.min(budget.remainingMs, leftMs);
      const matches = runRegexExecOverClausesWithBudget(
        regexSpec!,
        batch.map((b) => b.text),
        budget,
      );
      if (!matches) {
        abortedOrTimedOut = true;
        break;
      }
      for (let j = 0; j < batch.length; j += 1) {
        const m = matches[j];
        const item = batch[j]!;
        if (m && matchOffsets[item.entryIdx]! < 0) {
          matchOffsets[item.entryIdx] = item.offset + m[0];
        }
      }
    }

    if (abortedOrTimedOut) {
      truncated = true;
      if (budget.exhausted || Date.now() >= deadlineMs) timedOut = true;
    }
    for (let i = 0; i < candidates.length; i += 1) {
      const matchIdx = matchOffsets[i]!;
      if (matchIdx < 0) continue;
      const safeText = safeTexts[i]!;
      candidates[i]!.onMatched({
        snippet: extractCenteredSnippet(safeText, matchIdx),
        score: 0.9,
        safeText,
      });
    }
  };

  // 1. Raw conversation turns (`chat_turns` or `bot_chat_turns` via `turns_fts`, zero-oracle post-redaction)
  const turnQueryLimit = Math.min(100, Math.max(limit * 2, 20));
  const turnRes = await deps.store.searchRawConversationTurnsAsync(access.scope, {
    query: args.query,
    mode: args.mode,
    ignoreCase: args.ignoreCase,
    limit: turnQueryLimit,
    conversationId: args.conversationId,
    sinceMs,
    untilMs,
    excludedBotIds: access.excludedBotIds,
    excludedCompartmentIds: access.excludedCompartmentIds,
    regexSpec,
    redactText,
    timeoutMs: Math.max(250, deadlineMs - Date.now()),
    signal,
  });
  if (turnRes.timedOut) {
    timedOut = true;
    truncated = true;
  } else if (turnRes.truncated) {
    truncated = true;
  }
  await maybeYieldEventLoop();

  const turnCandidates: PendingRedactedCandidate[] = [];
  for (const h of turnRes.hits) {
    if (signal?.aborted) { truncated = true; break; }
    if (budget.exhausted || timedOut) { timedOut = true; truncated = true; break; }
    const turnSuperseded = isTextSuperseded(`${h.turn.userPrompt}\n${h.turn.assistantReply}`);
    if (turnSuperseded && excludeSuperseded) continue;
    const rawSpeaker = h.turn.speaker?.botName ?? h.turn.speaker?.botHandle ?? h.turn.speaker?.kind;
    const speakerLabel = rawSpeaker ? redactText(rawSpeaker) : undefined;
    const fieldsToCheck: Array<{ role: "user" | "assistant"; text: string }> =
      h.matchedField === "both"
        ? [
            { role: "user", text: h.turn.userPrompt },
            { role: "assistant", text: h.turn.assistantReply },
          ]
        : h.matchedField === "user"
          ? [{ role: "user", text: h.turn.userPrompt }]
          : [{ role: "assistant", text: h.turn.assistantReply }];

    for (const f of fieldsToCheck) {
      turnCandidates.push({
        rawText: f.text,
        alreadyRedacted: true,
        onMatched: (m) => {
          const finalScore = turnSuperseded ? m.score * SUPERSEDED_SCORE_MULTIPLIER : m.score;
          collected.push({
            kind: "turn",
            turnId: h.turn.id,
            conversationId: h.turn.conversationId,
            timestampMs: h.turn.createdAtMs,
            role: f.role,
            matchSource: h.matchKind,
            score: Number(finalScore.toFixed(6)),
            snippet: m.snippet,
            ...(speakerLabel ? { speakerLabel } : {}),
            ...(turnSuperseded ? { superseded: true } : {}),
          });
        },
      });
    }
  }
  if (turnCandidates.length > 0 && !signal?.aborted && !budget.exhausted && !timedOut) {
    await evaluateCandidateBatch(turnCandidates);
  }

  // 2. Encrypted compartment S2 traces (`s2_trace_*.enc.json`) & vaults (`s2_vault_*.enc.json`)
  const includeTraces = args.includeTraces ?? true;
  let dirIntact = false;
  if (includeTraces) {
    if (signal?.aborted) {
      truncated = true;
    } else if (budget.exhausted || timedOut || Date.now() >= deadlineMs) {
      timedOut = true;
      truncated = true;
    } else {
      try {
        assertArtifactsDirIntegrity(deps.dataDir, access.compartmentId);
        dirIntact = true;
      } catch {
        dirIntact = false;
      }
    }
  }

  if (includeTraces && dirIntact) {
    const envStore = new CompartmentEnvelopeStore({ dataDir: deps.dataDir, kernel: deps.kernel });

    // 2a. Scan encrypted turn trajectories
    const traceListing = listArtifactIdsNewestFirst(
      envStore,
      deps.dataDir,
      access.compartmentId,
      "s2_trace_",
      MAX_SCANNED_TRACES,
    );
    if (traceListing.capped) truncated = true;

    const traceCandidates: PendingRedactedCandidate[] = [];
    for (const artifactId of traceListing.ids) {
      if (await maybeYieldEventLoop()) break;
      if (signal?.aborted) { truncated = true; break; }
      if (Date.now() >= deadlineMs || budget.exhausted || timedOut) { timedOut = true; truncated = true; break; }
      let raw: unknown;
      try {
        raw = envStore.loadCompartmentArtifact(access.compartmentId, "sessions", artifactId);
      } catch {
        continue;
      }
      const parsed = S2PersistedTurnTrajectorySchema.safeParse(raw);
      if (!parsed.success) continue;
      const traj = parsed.data;
      if (!isTrajectoryInAccessScope(traj, access)) continue;
      if (args.conversationId && traj.conversationId !== args.conversationId) continue;
      if (!matchesTimeWindow(traj.createdAtMs, sinceMs, untilMs)) continue;

      for (const msg of traj.messages) {
        if (msg.role === "system") continue;
        if (isPersistedOriginExcluded(msg, access.excludedBotIds, access.excludedCompartmentIds)) continue;
        const msgTs = msg.timestampMs ?? traj.createdAtMs;
        if (!matchesTimeWindow(msgTs, sinceMs, untilMs)) continue;

        if (msg.content) {
          const capturedToolName = msg.toolName;
          const role: S2DocSearchHistoryHit["role"] =
            msg.role === "toolResult" ? "toolResult" : msg.role === "user" ? "user" : "assistant";
          traceCandidates.push({
            rawText: msg.content,
            onMatched: (m) => {
              const msgSuperseded = isTextSuperseded(m.safeText);
              if (msgSuperseded && excludeSuperseded) return;
              const baseScore = m.score * (role === "toolResult" ? 0.99 : 0.95);
              collected.push({
                kind: "trace",
                turnId: traj.turnId,
                conversationId: traj.conversationId,
                timestampMs: msgTs,
                role,
                ...(capturedToolName ? { toolName: redactText(capturedToolName) } : {}),
                matchSource: "trace",
                score: Number((msgSuperseded ? baseScore * SUPERSEDED_SCORE_MULTIPLIER : baseScore).toFixed(6)),
                snippet: m.snippet,
                ...(msgSuperseded ? { superseded: true } : {}),
              });
            },
          });
        }
        if (msg.toolCalls && msg.toolCalls.length > 0) {
          for (const tc of msg.toolCalls) {
            const callText = `${tc.name} ${JSON.stringify(tc.arguments)}`;
            traceCandidates.push({
              rawText: callText,
              onMatched: (m) => {
                const callSuperseded = isTextSuperseded(m.safeText);
                if (callSuperseded && excludeSuperseded) return;
                const baseScore = m.score * 0.96;
                collected.push({
                  kind: "trace",
                  turnId: traj.turnId,
                  conversationId: traj.conversationId,
                  timestampMs: msgTs,
                  role: "toolCall",
                  toolName: redactText(tc.name),
                  matchSource: "trace",
                  score: Number((callSuperseded ? baseScore * SUPERSEDED_SCORE_MULTIPLIER : baseScore).toFixed(6)),
                  snippet: m.snippet,
                  ...(callSuperseded ? { superseded: true } : {}),
                });
              },
            });
          }
        }
      }
      if (traceCandidates.length >= REGEX_LINE_BATCH_SIZE) {
        await evaluateCandidateBatch(traceCandidates);
        traceCandidates.length = 0;
      }
    }
    if (traceCandidates.length > 0 && !signal?.aborted && !budget.exhausted && !timedOut) {
      await evaluateCandidateBatch(traceCandidates);
      traceCandidates.length = 0;
    }

    // 2b. Scan encrypted conversation vaults (`s2_vault_*.enc.json`)
    const vaultIds: string[] = args.conversationId
      ? [buildVaultArtifactId(args.conversationId)]
      : (() => {
          const listing = listArtifactIdsNewestFirst(
            envStore,
            deps.dataDir,
            access.compartmentId,
            "s2_vault_",
            MAX_SCANNED_VAULTS,
          );
          if (listing.capped) truncated = true;
          return listing.ids;
        })();

    const vaultCandidates: PendingRedactedCandidate[] = [];
    for (const artifactId of vaultIds) {
      if (await maybeYieldEventLoop()) break;
      if (signal?.aborted) { truncated = true; break; }
      if (Date.now() >= deadlineMs || budget.exhausted || timedOut) { timedOut = true; truncated = true; break; }
      let raw: unknown;
      try {
        raw = envStore.loadCompartmentArtifact(access.compartmentId, "sessions", artifactId);
      } catch {
        continue;
      }
      const parsed = S2PersistedVaultSnapshotSchema.safeParse(raw);
      if (!parsed.success) continue;
      const snap = parsed.data;
      if (snap.compartmentId !== access.compartmentId) continue;
      if (access.scope.kind === "space") {
        if (snap.spaceId !== access.spaceId) continue;
      } else {
        if (snap.spaceId !== null || (snap.botId !== null && snap.botId !== access.botId)) continue;
      }
      if (args.conversationId && snap.conversationId !== args.conversationId) continue;
      if (snap.botId && access.excludedBotIds.has(snap.botId)) continue;

      for (const entry of snap.entries) {
        if (
          isPersistedOriginExcluded(
            {
              producerBotId: entry.producerBotId,
              producerCompartmentId: entry.producerCompartmentId,
            },
            access.excludedBotIds,
            access.excludedCompartmentIds,
          )
        ) {
          continue;
        }
        if (!matchesTimeWindow(entry.recordedAtMs, sinceMs, untilMs)) continue;
        vaultCandidates.push({
          rawText: `${entry.toolName}\n${entry.rawContent}`,
          onMatched: (m) => {
            const vaultSuperseded = isTextSuperseded(m.safeText);
            if (vaultSuperseded && excludeSuperseded) return;
            const baseScore = m.score * 0.98;
            collected.push({
              kind: "vault",
              turnId: null,
              conversationId: snap.conversationId,
              timestampMs: entry.recordedAtMs,
              role: "vault",
              toolName: redactText(entry.toolName),
              resultId: entry.resultId,
              matchSource: "vault",
              score: Number((vaultSuperseded ? baseScore * SUPERSEDED_SCORE_MULTIPLIER : baseScore).toFixed(6)),
              snippet: m.snippet,
              ...(vaultSuperseded ? { superseded: true } : {}),
            });
          },
        });
      }
      if (vaultCandidates.length >= REGEX_LINE_BATCH_SIZE) {
        await evaluateCandidateBatch(vaultCandidates);
        vaultCandidates.length = 0;
      }
    }
    if (vaultCandidates.length > 0 && !signal?.aborted && !budget.exhausted && !timedOut) {
      await evaluateCandidateBatch(vaultCandidates);
      vaultCandidates.length = 0;
    }
  }

  // Deduplicate & rank deterministically (collapse duplicate trace user/assistant echoes of the same raw turn)
  const dedup = new Map<string, S2DocSearchHistoryHit>();
  for (const hit of collected) {
    const key = `${hit.turnId ?? ""}\0${hit.resultId ?? ""}\0${hit.role}\0${hit.snippet}`;
    const prev = dedup.get(key);
    if (!prev || hit.score > prev.score || (hit.score === prev.score && prev.kind === "trace" && hit.kind === "turn")) {
      dedup.set(key, hit);
    }
  }
  const ranked = [...dedup.values()].sort(
    (a, b) =>
      b.score - a.score ||
      b.timestampMs - a.timestampMs ||
      (a.turnId ?? a.resultId ?? "").localeCompare(b.turnId ?? b.resultId ?? ""),
  );
  if (ranked.length > limit) truncated = true;

  return {
    hits: ranked.slice(0, limit),
    truncated,
    ...(timedOut ? { timedOut: true } : {}),
  };
}

function formatTraceMessageForWindow(msg: S2PersistedHistoryMessage, stepIdx: number): string[] {
  const out: string[] = [];
  if (msg.toolCalls && msg.toolCalls.length > 0) {
    for (const tc of msg.toolCalls) {
      out.push(`[trace #${stepIdx} | toolCall: ${tc.name}] ${JSON.stringify(tc.arguments)}`);
    }
  }
  if (msg.role === "toolResult") {
    out.push(`[trace #${stepIdx} | toolResult: ${msg.toolName ?? "tool"}${msg.isError ? " ERROR" : ""}]`);
    if (msg.content) out.push(msg.content);
  } else if (msg.content.trim().length > 0) {
    out.push(`[trace #${stepIdx} | ${msg.role}]`);
    out.push(msg.content);
  }
  return out;
}

/**
 * Bounded, Ring-0-filtered lossless read window over a single historical conversation turn
 * and its paired encrypted S2 trace excerpts (`doc_read_window({ targetKind: "history_turn" })`).
 */
export async function readSovereignHistoryTurnWindow(
  params: ReadSovereignHistoryTurnWindowParams,
): Promise<ReadSovereignHistoryTurnWindowResult> {
  const { deps, args, redactText } = params;
  const access = resolveSovereignHistoryAccess(params);
  if (!access) {
    throw new Error("HistoryAccessDenied: reading history_turn requires an active Space or Bot Home");
  }
  const turnId = args.turnId!;
  const rawTurn = deps.store.getRawConversationTurnForRead(access.scope, turnId, {
    conversationId: args.conversationId,
    excludedBotIds: access.excludedBotIds,
    excludedCompartmentIds: access.excludedCompartmentIds,
  });

  const includeTraces = args.includeTraces ?? true;
  let validTrace: S2PersistedTurnTrajectory | null = null;
  let filteredTraceMessages: S2PersistedHistoryMessage[] = [];
  if (includeTraces) {
    try {
      assertArtifactsDirIntegrity(deps.dataDir, access.compartmentId);
      const envStore = new CompartmentEnvelopeStore({ dataDir: deps.dataDir, kernel: deps.kernel });
      const raw = envStore.loadCompartmentArtifact(
        access.compartmentId,
        "sessions",
        buildTraceArtifactId(turnId),
      );
      const parsed = S2PersistedTurnTrajectorySchema.safeParse(raw);
      if (
        parsed.success &&
        isTrajectoryInAccessScope(parsed.data, access) &&
        (!args.conversationId || parsed.data.conversationId === args.conversationId)
      ) {
        filteredTraceMessages = parsed.data.messages.filter(
          (m) =>
            m.role !== "system" &&
            !isPersistedOriginExcluded(m, access.excludedBotIds, access.excludedCompartmentIds),
        );
        // NB1: Never fall back to an excluded/empty trace (prevents metadata header leak when rawTurn is absent)
        if (rawTurn !== null || filteredTraceMessages.length > 0) {
          validTrace = parsed.data;
        }
      }
    } catch {
      validTrace = null;
    }
  }

  if (!rawTurn && !validTrace) {
    throw new Error(`HistoryTurnNotFound: '${turnId}'`);
  }

  const conversationId = rawTurn?.conversationId ?? validTrace!.conversationId;
  const timestampMs = rawTurn?.createdAtMs ?? validTrace!.createdAtMs;
  const sections: string[] = [
    `[TURN ${turnId} | conversation=${conversationId} | timestamp=${new Date(timestampMs).toISOString()}]`,
  ];

  if (rawTurn) {
    sections.push("--- USER ---", rawTurn.userPrompt, "--- ASSISTANT ---", rawTurn.assistantReply);
  } else {
    const basicMsgs = filteredTraceMessages.filter((m) => m.role === "user" || (m.role === "assistant" && !m.toolCalls?.length));
    for (const m of basicMsgs) {
      sections.push(`--- ${m.role.toUpperCase()} ---`, m.content);
    }
  }

  const traceExcerptMsgs = rawTurn
    ? filteredTraceMessages.filter(
        (m) =>
          m.role === "toolResult" ||
          Boolean(m.toolCalls?.length) ||
          (m.role === "assistant" && m.content.trim().length > 0 && m.content !== rawTurn.assistantReply),
      )
    : filteredTraceMessages.filter((m) => m.role === "toolResult" || Boolean(m.toolCalls?.length));

  if (traceExcerptMsgs.length > 0) {
    sections.push("--- S2 TRACE EXCERPTS ---");
    traceExcerptMsgs.forEach((m, idx) => {
      sections.push(...formatTraceMessageForWindow(m, idx + 1));
    });
  }

  // Redact full formatted payload BEFORE line slicing so secrets spanning window boundaries never leak
  const fullSafeText = redactText(sections.join("\n"));
  const lines = fullSafeText.length === 0 ? [] : fullSafeText.split(/\r?\n/);
  const maxLines = Math.max(
    1,
    Math.min(S2_HARD_KERNEL_CEILINGS.absoluteMaxDocReadLines, Math.floor(args.maxLines)),
  );
  const startIdx = Math.max(0, Math.floor(args.startLine) - 1);
  const slice = lines.slice(startIdx, startIdx + maxLines);

  return {
    targetKind: "history_turn",
    turnId,
    conversationId,
    timestampMs,
    hasTrace: traceExcerptMsgs.length > 0,
    traceMessageCount: traceExcerptMsgs.length,
    totalLines: lines.length,
    startLine: startIdx + 1,
    linesReturned: slice.length,
    hasMore: startIdx + slice.length < lines.length,
    content: slice.join("\n"),
  };
}
