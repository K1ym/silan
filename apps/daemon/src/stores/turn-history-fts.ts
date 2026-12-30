import { performance } from "node:perf_hooks";
import type { DatabaseSync } from "node:sqlite";
import {
  getCompiledRegexSpec,
  runRegexExecOverClausesWithBudget,
  type CompiledPatternSpec,
} from "../../../../packages/cognition/src/regex-guard.ts";
import type { SpeakerAttribution } from "../../../../packages/contracts/src/index.ts";
import {
  buildTokenLikeFilter,
  codePointLength,
  ftsTableNeedsTrigramUpgrade,
  parseSearchQuery,
  quoteFtsTerm,
  runFtsMigrationInSavepoint,
  scoreTextMatch,
  type ParsedSearchQuery,
} from "../../../../packages/memory/src/index.ts";
import { safeParseJson } from "./mappers.ts";
import { collectDaemonExcludedState, isDaemonCompartmentShreddedInDb } from "./shred-purge.ts";

const MAX_REGEX_SCAN_TURNS = 1000;
const REGEX_BATCH_SIZE = 128;

export type RawTurnSearchScope =
  | { readonly kind: "space"; readonly spaceId: string; readonly compartmentId: string }
  | { readonly kind: "bot_home"; readonly botId: string; readonly compartmentId: string };

export interface RawConversationTurnRecord {
  readonly id: string;
  readonly sourceTable: "space" | "bot";
  readonly spaceId: string | null;
  readonly botId: string | null;
  readonly compartmentId: string;
  readonly conversationId: string;
  readonly userPrompt: string;
  readonly assistantReply: string;
  readonly speaker: SpeakerAttribution | null;
  readonly createdAtMs: number;
}

export interface RawConversationTurnSearchOptions {
  readonly query: string;
  readonly mode?: "literal" | "regex";
  readonly ignoreCase?: boolean;
  readonly limit?: number;
  readonly conversationId?: string;
  readonly sinceMs?: number;
  readonly untilMs?: number;
  readonly excludedBotIds?: ReadonlySet<string>;
  readonly excludedCompartmentIds?: ReadonlySet<string>;
  readonly regexSpec?: CompiledPatternSpec | null;
  readonly redactText?: (s: string) => string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface RawConversationTurnHit {
  readonly turn: RawConversationTurnRecord;
  readonly matchedField: "user" | "assistant" | "both";
  readonly matchKind: "fts5" | "substring" | "regex";
  readonly score: number;
}

export interface RawConversationTurnSearchResult {
  readonly hits: RawConversationTurnHit[];
  readonly truncated: boolean;
  readonly timedOut?: boolean;
}

interface RawTurnRow {
  id: string;
  space_id?: string | null;
  bot_id?: string | null;
  compartment_id: string;
  conversation_id: string;
  user_prompt: string;
  assistant_reply: string;
  speaker_json?: string | null;
  created_at_ms: number;
  bm25_rank?: number;
}

function hasTurnsFtsTable(db: DatabaseSync): boolean {
  const row = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'turns_fts'`)
    .get() as { name: string } | undefined;
  return Boolean(row);
}

function createTurnsFtsTable(db: DatabaseSync): void {
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS turns_fts USING fts5(
      turn_id UNINDEXED,
      source_table UNINDEXED,
      space_id UNINDEXED,
      bot_id UNINDEXED,
      compartment_id UNINDEXED,
      conversation_id UNINDEXED,
      user_prompt,
      assistant_reply,
      tokenize = 'trigram'
    );
  `);
}

function backfillTurnsFts(db: DatabaseSync): void {
  db.exec(`
    INSERT INTO turns_fts(turn_id, source_table, space_id, bot_id, compartment_id, conversation_id, user_prompt, assistant_reply)
    SELECT
      id,
      'space',
      space_id,
      CASE WHEN speaker_json IS NOT NULL AND json_valid(speaker_json) THEN COALESCE(json_extract(speaker_json, '$.botId'), '') ELSE '' END,
      compartment_id,
      conversation_id,
      user_prompt,
      assistant_reply
    FROM chat_turns;

    INSERT INTO turns_fts(turn_id, source_table, space_id, bot_id, compartment_id, conversation_id, user_prompt, assistant_reply)
    SELECT
      id,
      'bot',
      '',
      bot_id,
      compartment_id,
      conversation_id,
      user_prompt,
      assistant_reply
    FROM bot_chat_turns;
  `);
}

function createTurnsFtsTriggers(db: DatabaseSync): void {
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_chat_turns_fts_ai
    AFTER INSERT ON chat_turns
    BEGIN
      INSERT INTO turns_fts(turn_id, source_table, space_id, bot_id, compartment_id, conversation_id, user_prompt, assistant_reply)
      VALUES (
        NEW.id,
        'space',
        NEW.space_id,
        CASE WHEN NEW.speaker_json IS NOT NULL AND json_valid(NEW.speaker_json) THEN COALESCE(json_extract(NEW.speaker_json, '$.botId'), '') ELSE '' END,
        NEW.compartment_id,
        NEW.conversation_id,
        NEW.user_prompt,
        NEW.assistant_reply
      );
    END;

    CREATE TRIGGER IF NOT EXISTS trg_chat_turns_fts_au
    AFTER UPDATE OF user_prompt, assistant_reply, speaker_json ON chat_turns
    BEGIN
      DELETE FROM turns_fts WHERE turn_id = OLD.id AND source_table = 'space';
      INSERT INTO turns_fts(turn_id, source_table, space_id, bot_id, compartment_id, conversation_id, user_prompt, assistant_reply)
      VALUES (
        NEW.id,
        'space',
        NEW.space_id,
        CASE WHEN NEW.speaker_json IS NOT NULL AND json_valid(NEW.speaker_json) THEN COALESCE(json_extract(NEW.speaker_json, '$.botId'), '') ELSE '' END,
        NEW.compartment_id,
        NEW.conversation_id,
        NEW.user_prompt,
        NEW.assistant_reply
      );
    END;

    CREATE TRIGGER IF NOT EXISTS trg_chat_turns_fts_ad
    AFTER DELETE ON chat_turns
    BEGIN
      DELETE FROM turns_fts WHERE turn_id = OLD.id AND source_table = 'space';
    END;

    CREATE TRIGGER IF NOT EXISTS trg_bot_chat_turns_fts_ai
    AFTER INSERT ON bot_chat_turns
    BEGIN
      INSERT INTO turns_fts(turn_id, source_table, space_id, bot_id, compartment_id, conversation_id, user_prompt, assistant_reply)
      VALUES (
        NEW.id,
        'bot',
        '',
        NEW.bot_id,
        NEW.compartment_id,
        NEW.conversation_id,
        NEW.user_prompt,
        NEW.assistant_reply
      );
    END;

    CREATE TRIGGER IF NOT EXISTS trg_bot_chat_turns_fts_au
    AFTER UPDATE OF user_prompt, assistant_reply ON bot_chat_turns
    BEGIN
      DELETE FROM turns_fts WHERE turn_id = OLD.id AND source_table = 'bot';
      INSERT INTO turns_fts(turn_id, source_table, space_id, bot_id, compartment_id, conversation_id, user_prompt, assistant_reply)
      VALUES (
        NEW.id,
        'bot',
        '',
        NEW.bot_id,
        NEW.compartment_id,
        NEW.conversation_id,
        NEW.user_prompt,
        NEW.assistant_reply
      );
    END;

    CREATE TRIGGER IF NOT EXISTS trg_bot_chat_turns_fts_ad
    AFTER DELETE ON bot_chat_turns
    BEGIN
      DELETE FROM turns_fts WHERE turn_id = OLD.id AND source_table = 'bot';
    END;
  `);
}

/**
 * Ensures the trigram FTS5 index (`turns_fts`) and transactional sync triggers exist
 * over both `chat_turns` and `bot_chat_turns`, backfilling existing rows idempotently.
 */
export function ensureTurnsFtsSchema(db: DatabaseSync): void {
  const status = ftsTableNeedsTrigramUpgrade(db, "turns_fts");
  if (!status.exists || status.needsUpgrade) {
    runFtsMigrationInSavepoint(db, "sp_init_turns_fts_trigram", () => {
      if (status.needsUpgrade) {
        db.exec(`DROP TABLE turns_fts`);
      }
      createTurnsFtsTable(db);
      backfillTurnsFts(db);
    });
  } else {
    const ftsCount = Number(
      (db.prepare(`SELECT COUNT(*) AS cnt FROM turns_fts`).get() as { cnt: number }).cnt,
    );
    if (ftsCount === 0) {
      const turnCount =
        Number((db.prepare(`SELECT COUNT(*) AS cnt FROM chat_turns`).get() as { cnt: number }).cnt) +
        Number((db.prepare(`SELECT COUNT(*) AS cnt FROM bot_chat_turns`).get() as { cnt: number }).cnt);
      if (turnCount > 0) {
        runFtsMigrationInSavepoint(db, "sp_backfill_turns_fts", () => {
          backfillTurnsFts(db);
        });
      }
    }
  }
  createTurnsFtsTriggers(db);
}

/**
 * Explicitly purges matching `turns_fts` entries and runs FTS5 segment `'optimize'`
 * inside the active shred transaction so 0 raw bytes survive after WAL TRUNCATE + VACUUM.
 */
export function purgeTurnsFtsInTx(
  db: DatabaseSync,
  params: { compartmentId: string; spaceId?: string | null; botId?: string | null },
): void {
  if (!hasTurnsFtsTable(db)) return;
  if (params.spaceId) {
    db.prepare(`DELETE FROM turns_fts WHERE compartment_id = ? OR space_id = ?`).run(
      params.compartmentId,
      params.spaceId,
    );
  } else if (params.botId) {
    db.prepare(`DELETE FROM turns_fts WHERE compartment_id = ? OR bot_id = ?`).run(
      params.compartmentId,
      params.botId,
    );
  } else {
    db.prepare(`DELETE FROM turns_fts WHERE compartment_id = ?`).run(params.compartmentId);
  }
  db.exec(`INSERT INTO turns_fts(turns_fts) VALUES('optimize')`);
}

export function optimizeTurnsFtsIfExists(db: DatabaseSync): void {
  if (!hasTurnsFtsTable(db)) return;
  db.exec(`INSERT INTO turns_fts(turns_fts) VALUES('optimize')`);
}

function mapRawTurnRow(row: RawTurnRow, sourceTable: "space" | "bot"): RawConversationTurnRecord {
  const speaker = safeParseJson<SpeakerAttribution | null>(row.speaker_json, null);
  const botId =
    sourceTable === "bot"
      ? (row.bot_id ?? null)
      : speaker?.kind === "bot"
        ? (speaker.botId ?? null)
        : null;
  return {
    id: row.id,
    sourceTable,
    spaceId: sourceTable === "space" ? (row.space_id ?? null) : null,
    botId,
    compartmentId: row.compartment_id,
    conversationId: row.conversation_id,
    userPrompt: row.user_prompt,
    assistantReply: row.assistant_reply,
    speaker,
    createdAtMs: row.created_at_ms,
  };
}

function isScopeLiveInDb(
  db: DatabaseSync,
  scope: RawTurnSearchScope,
  excludedBotIds: ReadonlySet<string>,
  excludedCompartmentIds: ReadonlySet<string>,
): boolean {
  if (excludedCompartmentIds.has(scope.compartmentId) || isDaemonCompartmentShreddedInDb(db, scope.compartmentId)) {
    return false;
  }
  if (scope.kind === "space") {
    const sp = db
      .prepare(`SELECT id, compartment_id, status, lifecycle_state, name FROM spaces WHERE id = ?`)
      .get(scope.spaceId) as
      | { id: string; compartment_id: string; status: string; lifecycle_state: string; name: string }
      | undefined;
    if (!sp || sp.compartment_id !== scope.compartmentId) return false;
    if (sp.status === "dropped" || sp.lifecycle_state === "archived" || sp.name === "[shredded]") return false;
    return true;
  }
  if (excludedBotIds.has(scope.botId)) return false;
  const bot = db
    .prepare(`SELECT id, compartment_id, lifecycle_state, name, persona_prompt FROM bots WHERE id = ?`)
    .get(scope.botId) as
    | { id: string; compartment_id: string; lifecycle_state: string; name: string; persona_prompt: string }
    | undefined;
  if (!bot || bot.compartment_id !== scope.compartmentId) return false;
  if (bot.lifecycle_state === "archived" || (bot.name === "[shredded]" && bot.persona_prompt === "[shredded]")) {
    return false;
  }
  return true;
}

function buildScopeWhere(
  scope: RawTurnSearchScope,
  opts: {
    conversationId?: string;
    sinceMs?: number;
    untilMs?: number;
    excludedBotIds: ReadonlySet<string>;
    excludedCompartmentIds: ReadonlySet<string>;
  },
): { tableName: "chat_turns" | "bot_chat_turns"; sourceTable: "space" | "bot"; whereSql: string; params: Array<string | number> } {
  const isSpace = scope.kind === "space";
  const tableName = isSpace ? "chat_turns" : "bot_chat_turns";
  const sourceTable = isSpace ? "space" : "bot";
  const where: string[] = isSpace
    ? [`t.space_id = ?`, `t.compartment_id = ?`]
    : [`t.bot_id = ?`, `t.compartment_id = ?`];
  const params: Array<string | number> = isSpace
    ? [scope.spaceId, scope.compartmentId]
    : [scope.botId, scope.compartmentId];

  if (opts.conversationId) {
    where.push(`t.conversation_id = ?`);
    params.push(opts.conversationId);
  }
  if (opts.sinceMs !== undefined) {
    where.push(`t.created_at_ms >= ?`);
    params.push(opts.sinceMs);
  }
  if (opts.untilMs !== undefined) {
    where.push(`t.created_at_ms <= ?`);
    params.push(opts.untilMs);
  }
  if (isSpace && opts.excludedBotIds.size > 0) {
    const botArr = [...opts.excludedBotIds];
    const ph = botArr.map(() => "?").join(", ");
    where.push(
      `(t.speaker_json IS NULL OR NOT json_valid(t.speaker_json) OR COALESCE(json_extract(t.speaker_json, '$.botId'), '') NOT IN (${ph}))`,
    );
    params.push(...botArr);
  }
  if (opts.excludedCompartmentIds.size > 0) {
    const cmpArr = [...opts.excludedCompartmentIds];
    const ph = cmpArr.map(() => "?").join(", ");
    where.push(`t.compartment_id NOT IN (${ph})`);
    params.push(...cmpArr);
  }
  return { tableName, sourceTable, whereSql: where.join(" AND "), params };
}

function classifyMatchedField(
  userMatch: boolean,
  assistantMatch: boolean,
): "user" | "assistant" | "both" | null {
  if (userMatch && assistantMatch) return "both";
  if (userMatch) return "user";
  if (assistantMatch) return "assistant";
  return null;
}

function literalMatchedField(
  turn: RawConversationTurnRecord,
  parsed: ParsedSearchQuery,
  ignoreCase: boolean,
): { matchedField: "user" | "assistant" | "both"; exactPhraseHit: boolean } | null {
  const userText = ignoreCase ? turn.userPrompt.toLowerCase() : turn.userPrompt;
  const assistantText = ignoreCase ? turn.assistantReply.toLowerCase() : turn.assistantReply;
  const needle = ignoreCase ? parsed.raw.toLowerCase() : parsed.raw;

  const userExact = userText.includes(needle);
  const assistantExact = assistantText.includes(needle);
  if (userExact || assistantExact) {
    return {
      matchedField: classifyMatchedField(userExact, assistantExact)!,
      exactPhraseHit: true,
    };
  }
  if (!ignoreCase) return null;

  const combined = `${userText}\n${assistantText}`;
  let matchedTokenCount = 0;
  let userTokHit = false;
  let assistantTokHit = false;
  for (const tok of parsed.allTokens) {
    const low = tok.toLowerCase();
    const uHit = userText.includes(low);
    const aHit = assistantText.includes(low);
    if (uHit || aHit) {
      matchedTokenCount += 1;
      if (uHit) userTokHit = true;
      if (aHit) assistantTokHit = true;
    }
  }
  const allTokensMatched = parsed.allTokens.length > 0 && matchedTokenCount === parsed.allTokens.length;
  const strongMultiTokenOverlap =
    parsed.allTokens.length >= 2 &&
    matchedTokenCount >= 2 &&
    matchedTokenCount / parsed.allTokens.length >= 0.5;
  if (allTokensMatched || strongMultiTokenOverlap) {
    const field = classifyMatchedField(userTokHit, assistantTokHit);
    return field ? { matchedField: field, exactPhraseHit: false } : null;
  }

  if (parsed.cjkTrigrams.length > 0) {
    let hitTris = 0;
    let uTri = false;
    let aTri = false;
    for (const tri of parsed.cjkTrigrams) {
      const low = tri.toLowerCase();
      if (combined.includes(low)) {
        hitTris += 1;
        if (!uTri && userText.includes(low)) uTri = true;
        if (!aTri && assistantText.includes(low)) aTri = true;
      }
    }
    if (hitTris > 0 && hitTris / parsed.cjkTrigrams.length >= 0.5) {
      const field = classifyMatchedField(uTri, aTri);
      return field ? { matchedField: field, exactPhraseHit: false } : null;
    }
  }
  return null;
}

function applyOptionalRedact(
  turn: RawConversationTurnRecord,
  redactText?: (s: string) => string,
): RawConversationTurnRecord {
  if (!redactText) return turn;
  return {
    ...turn,
    userPrompt: redactText(turn.userPrompt),
    assistantReply: redactText(turn.assistantReply),
  };
}

/**
 * Strictly scoped, read-only lossless search over persisted raw conversation turns
 * (`chat_turns` for Spaces, `bot_chat_turns` for Bot Homes) backed by `turns_fts` trigram FTS5
 * with 1–2 char CJK/ASCII LIKE fallback and ReDoS-safe regex evaluation.
 */
export function searchRawConversationTurnsInDb(
  db: DatabaseSync,
  scope: RawTurnSearchScope,
  opts: RawConversationTurnSearchOptions,
): RawConversationTurnSearchResult {
  const rawQuery = opts.query.replace(/\u0000/g, "").trim();
  if (!rawQuery) return { hits: [], truncated: false };
  if (opts.signal?.aborted) return { hits: [], truncated: true };

  const limit = Math.min(100, Math.max(1, Math.floor(opts.limit ?? 20)));
  const mode = opts.mode ?? "literal";
  const ignoreCase = opts.ignoreCase ?? true;
  const redactText = opts.redactText;
  const timeoutMs = Math.min(15_000, Math.max(250, Math.floor(opts.timeoutMs ?? 4_000)));
  const deadlineMs = Date.now() + timeoutMs;

  const excluded = collectDaemonExcludedState(db, {
    excludedBotIds: opts.excludedBotIds,
    excludedCompartmentIds: opts.excludedCompartmentIds,
  });
  if (!isScopeLiveInDb(db, scope, excluded.botIds, excluded.compartmentIds)) {
    return { hits: [], truncated: false };
  }

  const { tableName, sourceTable, whereSql, params: baseParams } = buildScopeWhere(scope, {
    conversationId: opts.conversationId,
    sinceMs: opts.sinceMs,
    untilMs: opts.untilMs,
    excludedBotIds: excluded.botIds,
    excludedCompartmentIds: excluded.compartmentIds,
  });

  if (mode === "regex") {
    const regexSpec = opts.regexSpec ?? getCompiledRegexSpec(rawQuery, ignoreCase ? "i" : "");
    if (!regexSpec) {
      throw new Error("UnsafeRegexPattern: regex rejected by ReDoS safety guard");
    }
    const rows = db
      .prepare(
        `SELECT t.* FROM ${tableName} t
         WHERE ${whereSql}
         ORDER BY t.created_at_ms DESC, t.rowid DESC
         LIMIT ?`,
      )
      .all(...baseParams, MAX_REGEX_SCAN_TURNS + 1) as unknown as RawTurnRow[];
    let truncated = rows.length > MAX_REGEX_SCAN_TURNS;
    let timedOut = false;
    const scanRows = truncated ? rows.slice(0, MAX_REGEX_SCAN_TURNS) : rows;
    const budget = { remainingMs: Math.min(timeoutMs, 2_000), exhausted: false };
    const hits: RawConversationTurnHit[] = [];

    for (let i = 0; i < scanRows.length && hits.length < limit; i += REGEX_BATCH_SIZE) {
      if (opts.signal?.aborted) {
        truncated = true;
        break;
      }
      const leftMs = deadlineMs - Date.now();
      if (leftMs <= 0) {
        timedOut = true;
        truncated = true;
        break;
      }
      budget.remainingMs = Math.min(budget.remainingMs, leftMs);
      const batch = scanRows.slice(i, i + REGEX_BATCH_SIZE);
      const mappedBatch = batch.map((r) => applyOptionalRedact(mapRawTurnRow(r, sourceTable), redactText));
      const userMatches = runRegexExecOverClausesWithBudget(
        regexSpec,
        mappedBatch.map((t) => t.userPrompt),
        budget,
      );
      if (!userMatches) {
        truncated = true;
        if (budget.exhausted || budget.remainingMs <= 1) timedOut = true;
        break;
      }
      const assistantMatches = runRegexExecOverClausesWithBudget(
        regexSpec,
        mappedBatch.map((t) => t.assistantReply),
        budget,
      );
      if (!assistantMatches) {
        truncated = true;
        if (budget.exhausted || budget.remainingMs <= 1) timedOut = true;
        break;
      }
      for (let j = 0; j < mappedBatch.length; j += 1) {
        const field = classifyMatchedField(Boolean(userMatches[j]), Boolean(assistantMatches[j]));
        if (!field) continue;
        if (hits.length >= limit) {
          truncated = true;
          break;
        }
        hits.push({
          turn: mappedBatch[j]!,
          matchedField: field,
          matchKind: "regex",
          score: field === "both" ? 0.95 : 0.88,
        });
      }
    }
    return { hits, truncated, ...(timedOut ? { timedOut: true } : {}) };
  }

  // Literal mode: FTS5 trigram + 1-2 char LIKE fallback (+ zero-oracle post-redaction sweep when redactText is set)
  const parsed = parseSearchQuery(rawQuery);
  if (!parsed.raw) return { hits: [], truncated: false };
  const fetchLimit = Math.min(250, Math.max(limit * 4, 40));
  const hitMap = new Map<string, RawConversationTurnHit>();
  const evaluatedIds = new Set<string>();
  const ftsAvailable = hasTurnsFtsTable(db);
  const likeCols = ["t.user_prompt", "t.assistant_reply"] as const;
  const rawCodePoints = codePointLength(parsed.raw);
  // Deterministic matchKind when redactText is set (pure function of query + schema, never raw FTS hit path)
  const redactedMatchKind: "fts5" | "substring" = rawCodePoints >= 3 && ftsAvailable ? "fts5" : "substring";
  let scanCapped = false;

  const addCandidate = (row: RawTurnRow, matchKind: "fts5" | "substring", bm25Rank?: number): void => {
    if (evaluatedIds.has(row.id) && redactText) return;
    evaluatedIds.add(row.id);
    const turn = applyOptionalRedact(mapRawTurnRow(row, sourceTable), redactText);
    const fieldCheck = literalMatchedField(turn, parsed, ignoreCase);
    if (!fieldCheck) return;
    const baseScore = scoreTextMatch(
      { title: "", body: turn.userPrompt, extra: turn.assistantReply },
      parsed,
      // Omit raw SQLite BM25 when redactText is active to prevent raw TF & cross-compartment IDF side channels
      redactText ? undefined : { bm25Rank },
    );
    const boosted = fieldCheck.exactPhraseHit ? Math.min(1, Number((baseScore + 0.2).toFixed(6))) : baseScore;
    const effectiveKind = redactText ? redactedMatchKind : matchKind;
    const prev = hitMap.get(turn.id);
    if (!prev || boosted > prev.score || (prev.matchKind === "substring" && effectiveKind === "fts5")) {
      hitMap.set(turn.id, {
        turn,
        matchedField: fieldCheck.matchedField,
        matchKind: effectiveKind,
        score: boosted,
      });
    }
  };

  const runFts = (matchExpr: string, shortTokens?: readonly string[], shortMode: "AND" | "OR" = "AND"): void => {
    if (!ftsAvailable || opts.signal?.aborted || Date.now() >= deadlineMs) return;
    const like =
      shortTokens && shortTokens.length > 0 ? buildTokenLikeFilter(likeCols, shortTokens, shortMode) : null;
    const extraLike = like ? `AND ${like.clause}` : "";
    const sql = `
      SELECT t.*, bm25(turns_fts) AS bm25_rank
      FROM turns_fts
      JOIN ${tableName} t ON t.id = turns_fts.turn_id
      WHERE turns_fts MATCH ?
        AND turns_fts.source_table = ?
        AND ${whereSql}
        ${extraLike}
      ORDER BY bm25_rank ASC, t.created_at_ms DESC, t.rowid DESC
      LIMIT ?
    `;
    const rows = db
      .prepare(sql)
      .all(matchExpr, sourceTable, ...baseParams, ...(like?.params ?? []), fetchLimit) as unknown as RawTurnRow[];
    for (const r of rows) addCandidate(r, "fts5", r.bm25_rank);
  };

  const runLike = (tokens: readonly string[], modeCombinator: "AND" | "OR"): void => {
    if (tokens.length === 0 || opts.signal?.aborted || Date.now() >= deadlineMs) return;
    const like = buildTokenLikeFilter(likeCols, tokens, modeCombinator);
    const sql = `
      SELECT t.* FROM ${tableName} t
      WHERE ${whereSql} AND ${like.clause}
      ORDER BY t.created_at_ms DESC, t.rowid DESC
      LIMIT ?
    `;
    const rows = db.prepare(sql).all(...baseParams, ...like.params, fetchLimit) as unknown as RawTurnRow[];
    for (const r of rows) addCandidate(r, "substring");
  };

  if (redactText) {
    // Zero-oracle post-redaction path (R2-B1): when `redactText` is provided, NEVER pre-filter or rank
    // on unredacted SQLite/FTS5/LIKE text (which would otherwise create an oracle beyond MAX_REGEX_SCAN_TURNS
    // or under BM25 ranking). Evaluate strictly over the deterministic bounded scope window post-redaction.
    if (!opts.signal?.aborted && Date.now() < deadlineMs) {
      const recentRows = db
        .prepare(
          `SELECT t.* FROM ${tableName} t
           WHERE ${whereSql}
           ORDER BY t.created_at_ms DESC, t.rowid DESC
           LIMIT ?`,
        )
        .all(...baseParams, MAX_REGEX_SCAN_TURNS + 1) as unknown as RawTurnRow[];
      if (recentRows.length > MAX_REGEX_SCAN_TURNS) {
        scanCapped = true;
      }
      const boundedRows = scanCapped ? recentRows.slice(0, MAX_REGEX_SCAN_TURNS) : recentRows;
      for (const r of boundedRows) {
        if (opts.signal?.aborted || Date.now() >= deadlineMs) break;
        addCandidate(r, redactedMatchKind);
      }
    }
  } else {
    if (rawCodePoints >= 3) {
      // Tier 1: Exact literal substring via trigram FTS5
      runFts(quoteFtsTerm(parsed.raw));
    } else {
      // Pure 1-2 char literal (e.g. CJK "锁", "报价", ASCII "v2", "é")
      runLike([parsed.raw], "AND");
      if (
        ignoreCase &&
        hitMap.size < limit &&
        /[^\x00-\x7f]/.test(parsed.raw) &&
        parsed.raw.toLowerCase() !== parsed.raw.toUpperCase()
      ) {
        // Bounded scan for non-ASCII 1-2 char Unicode case folding (SQLite LIKE only folds ASCII)
        const recentRows = db
          .prepare(
            `SELECT t.* FROM ${tableName} t WHERE ${whereSql} ORDER BY t.created_at_ms DESC, t.rowid DESC LIMIT ?`,
          )
          .all(...baseParams, MAX_REGEX_SCAN_TURNS) as unknown as RawTurnRow[];
        for (const r of recentRows) addCandidate(r, "substring");
      }
    }

    if (ignoreCase) {
      // Tier 2: Multi-token AND intersection (handles tokens separated across prompt/reply)
      if (hitMap.size < limit && parsed.longTokens.length > 0 && (parsed.allTokens.length > 1 || parsed.raw !== parsed.longTokens[0])) {
        runFts(parsed.longTokens.map(quoteFtsTerm).join(" "), parsed.shortTokens, "AND");
      } else if (hitMap.size < limit && parsed.shortTokens.length > 1) {
        runLike(parsed.shortTokens, "AND");
      }

      // Tier 3: Relaxed OR fallback for multi-token queries or unspaced long CJK phrases
      if (hitMap.size < limit && parsed.longTokens.length > 1) {
        runFts(parsed.longTokens.map(quoteFtsTerm).join(" OR "));
      }
      if (hitMap.size < limit && parsed.cjkTrigrams.length > 0) {
        runFts(parsed.cjkTrigrams.map(quoteFtsTerm).join(" OR "));
      }
      if (hitMap.size === 0 && parsed.cjkBigrams.length > 0) {
        runLike(parsed.cjkBigrams, "OR");
      }
    }
  }

  const sorted = [...hitMap.values()].sort(
    (a, b) => b.score - a.score || b.turn.createdAtMs - a.turn.createdAtMs || a.turn.id.localeCompare(b.turn.id),
  );
  const timedOut = Date.now() >= deadlineMs;
  const truncated = sorted.length > limit || scanCapped || Boolean(opts.signal?.aborted) || timedOut;
  return {
    hits: sorted.slice(0, limit),
    truncated,
    ...(timedOut ? { timedOut: true } : {}),
  };
}

/**
 * Strictly scoped single-turn lookup for `doc_read_window({ targetKind: "history_turn", turnId })`.
 * Returns `null` when the turn does not exist in scope, belongs to an excluded Bot, or compartment is shredded.
 */
export function getRawConversationTurnForReadInDb(
  db: DatabaseSync,
  scope: RawTurnSearchScope,
  turnId: string,
  opts?: {
    conversationId?: string;
    excludedBotIds?: ReadonlySet<string>;
    excludedCompartmentIds?: ReadonlySet<string>;
  },
): RawConversationTurnRecord | null {
  const excluded = collectDaemonExcludedState(db, {
    excludedBotIds: opts?.excludedBotIds,
    excludedCompartmentIds: opts?.excludedCompartmentIds,
  });
  if (!isScopeLiveInDb(db, scope, excluded.botIds, excluded.compartmentIds)) {
    return null;
  }
  const { tableName, sourceTable, whereSql, params } = buildScopeWhere(scope, {
    conversationId: opts?.conversationId,
    excludedBotIds: excluded.botIds,
    excludedCompartmentIds: excluded.compartmentIds,
  });
  const row = db
    .prepare(`SELECT t.* FROM ${tableName} t WHERE t.id = ? AND ${whereSql} LIMIT 1`)
    .get(turnId, ...params) as RawTurnRow | undefined;
  return row ? mapRawTurnRow(row, sourceTable) : null;
}

/**
 * Event-loop-cooperative async counterpart to `searchRawConversationTurnsInDb` for `searchSovereignHistory`:
 * fetches the bounded SQLite row snapshot synchronously upfront (<2 ms, zero statement held across `await`),
 * then yields cooperatively every ~10 ms during post-redaction (`OutputRedactor` + literal/regex matching)
 * so concurrent daemon HTTP/WebSocket traffic (`GET /api/health`) stays responsive (<100 ms) at 1,000 turns.
 */
export async function searchRawConversationTurnsInDbAsync(
  db: DatabaseSync,
  scope: RawTurnSearchScope,
  opts: RawConversationTurnSearchOptions,
): Promise<RawConversationTurnSearchResult> {
  if (!opts.redactText) {
    return searchRawConversationTurnsInDb(db, scope, opts);
  }
  const rawQuery = opts.query.replace(/\u0000/g, "").trim();
  if (!rawQuery) return { hits: [], truncated: false };
  if (opts.signal?.aborted) return { hits: [], truncated: true };

  const limit = Math.min(100, Math.max(1, Math.floor(opts.limit ?? 20)));
  const mode = opts.mode ?? "literal";
  const ignoreCase = opts.ignoreCase ?? true;
  const redactText = opts.redactText;
  const timeoutMs = Math.min(15_000, Math.max(250, Math.floor(opts.timeoutMs ?? 4_000)));
  const deadlineMs = Date.now() + timeoutMs;

  const isLive = (): boolean => {
    try {
      const excl = collectDaemonExcludedState(db, {
        excludedBotIds: opts.excludedBotIds,
        excludedCompartmentIds: opts.excludedCompartmentIds,
      });
      return isScopeLiveInDb(db, scope, excl.botIds, excl.compartmentIds);
    } catch {
      return false;
    }
  };

  const excluded = collectDaemonExcludedState(db, {
    excludedBotIds: opts.excludedBotIds,
    excludedCompartmentIds: opts.excludedCompartmentIds,
  });
  if (!isScopeLiveInDb(db, scope, excluded.botIds, excluded.compartmentIds)) {
    return { hits: [], truncated: false };
  }

  const regexSpec =
    mode === "regex" ? (opts.regexSpec ?? getCompiledRegexSpec(rawQuery, ignoreCase ? "i" : "")) : null;
  if (mode === "regex" && !regexSpec) {
    throw new Error("UnsafeRegexPattern: regex rejected by ReDoS safety guard");
  }
  const parsed = mode === "literal" ? parseSearchQuery(rawQuery) : null;
  if (mode === "literal" && !parsed!.raw) return { hits: [], truncated: false };

  const { tableName, sourceTable, whereSql, params: baseParams } = buildScopeWhere(scope, {
    conversationId: opts.conversationId,
    sinceMs: opts.sinceMs,
    untilMs: opts.untilMs,
    excludedBotIds: excluded.botIds,
    excludedCompartmentIds: excluded.compartmentIds,
  });

  const idRows = db
    .prepare(
      `SELECT t.id FROM ${tableName} t
       WHERE ${whereSql}
       ORDER BY t.created_at_ms DESC, t.rowid DESC
       LIMIT ?`,
    )
    .all(...baseParams, MAX_REGEX_SCAN_TURNS + 1) as Array<{ id: string }>;
  const scanCapped = idRows.length > MAX_REGEX_SCAN_TURNS;
  const boundedIds = (scanCapped ? idRows.slice(0, MAX_REGEX_SCAN_TURNS) : idRows).map((r) => r.id);
  const ftsAvailable = mode === "literal" ? hasTurnsFtsTable(db) : false;

  let lastYieldMs = performance.now();
  const yieldFullPollCycle = async (): Promise<boolean> => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    lastYieldMs = performance.now();
    return !isLive();
  };
  const maybeYield = async (): Promise<boolean> => {
    if (performance.now() - lastYieldMs < 4) return false;
    return yieldFullPollCycle();
  };
  const loadChunkRows = (ids: readonly string[]): RawTurnRow[] => {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => "?").join(", ");
    const fetched = db
      .prepare(`SELECT t.* FROM ${tableName} t WHERE t.id IN (${placeholders})`)
      .all(...ids) as unknown as RawTurnRow[];
    const byId = new Map(fetched.map((r) => [r.id, r]));
    return ids.flatMap((id) => {
      const found = byId.get(id);
      return found ? [found] : [];
    });
  };

  if (mode === "regex") {
    let truncated = scanCapped;
    let timedOut = false;
    const budget = { remainingMs: Math.min(timeoutMs, 2_000), exhausted: false };
    const hits: RawConversationTurnHit[] = [];

    for (let i = 0; i < boundedIds.length && hits.length < limit; i += REGEX_BATCH_SIZE) {
      if (await maybeYield()) return { hits: [], truncated: false };
      if (opts.signal?.aborted) { truncated = true; break; }
      const leftMs = deadlineMs - Date.now();
      if (leftMs <= 0) { timedOut = true; truncated = true; break; }
      const batch = loadChunkRows(boundedIds.slice(i, i + REGEX_BATCH_SIZE));
      const mappedBatch: RawConversationTurnRecord[] = new Array(batch.length);
      for (let k = 0; k < batch.length; k += 1) {
        if (await maybeYield()) return { hits: [], truncated: false };
        if (opts.signal?.aborted) { truncated = true; break; }
        mappedBatch[k] = applyOptionalRedact(mapRawTurnRow(batch[k]!, sourceTable), redactText);
      }
      if (opts.signal?.aborted) { truncated = true; break; }
      const remMs = deadlineMs - Date.now();
      if (remMs <= 0) { timedOut = true; truncated = true; break; }
      budget.remainingMs = Math.min(budget.remainingMs, remMs);
      const userMatches = runRegexExecOverClausesWithBudget(regexSpec!, mappedBatch.map((t) => t.userPrompt), budget);
      if (!userMatches) {
        truncated = true;
        if (budget.exhausted || budget.remainingMs <= 1) timedOut = true;
        break;
      }
      const assistantMatches = runRegexExecOverClausesWithBudget(regexSpec!, mappedBatch.map((t) => t.assistantReply), budget);
      if (!assistantMatches) {
        truncated = true;
        if (budget.exhausted || budget.remainingMs <= 1) timedOut = true;
        break;
      }
      for (let j = 0; j < mappedBatch.length; j += 1) {
        const field = classifyMatchedField(Boolean(userMatches[j]), Boolean(assistantMatches[j]));
        if (!field) continue;
        if (hits.length >= limit) { truncated = true; break; }
        hits.push({
          turn: mappedBatch[j]!,
          matchedField: field,
          matchKind: "regex",
          score: field === "both" ? 0.95 : 0.88,
        });
      }
    }
    return { hits, truncated, ...(timedOut ? { timedOut: true } : {}) };
  }

  const redactedMatchKind: "fts5" | "substring" =
    codePointLength(parsed!.raw) >= 3 && ftsAvailable ? "fts5" : "substring";
  const hitMap = new Map<string, RawConversationTurnHit>();
  for (let c = 0; c < boundedIds.length; c += 32) {
    if (await maybeYield()) return { hits: [], truncated: false };
    if (opts.signal?.aborted || Date.now() >= deadlineMs) break;
    const chunkRows = loadChunkRows(boundedIds.slice(c, c + 32));
    for (let i = 0; i < chunkRows.length; i += 1) {
      if (await maybeYield()) return { hits: [], truncated: false };
      if (opts.signal?.aborted || Date.now() >= deadlineMs) break;
      const r = chunkRows[i]!;
      if (hitMap.has(r.id)) continue;
      const turn = applyOptionalRedact(mapRawTurnRow(r, sourceTable), redactText);
      const fieldCheck = literalMatchedField(turn, parsed!, ignoreCase);
      if (!fieldCheck) continue;
      const baseScore = scoreTextMatch({ title: "", body: turn.userPrompt, extra: turn.assistantReply }, parsed!);
      const boosted = fieldCheck.exactPhraseHit ? Math.min(1, Number((baseScore + 0.2).toFixed(6))) : baseScore;
      hitMap.set(turn.id, { turn, matchedField: fieldCheck.matchedField, matchKind: redactedMatchKind, score: boosted });
    }
  }
  const sorted = [...hitMap.values()].sort(
    (a, b) => b.score - a.score || b.turn.createdAtMs - a.turn.createdAtMs || a.turn.id.localeCompare(b.turn.id),
  );
  const timedOut = Date.now() >= deadlineMs;
  const truncated = sorted.length > limit || scanCapped || Boolean(opts.signal?.aborted) || timedOut;
  return { hits: sorted.slice(0, limit), truncated, ...(timedOut ? { timedOut: true } : {}) };
}
