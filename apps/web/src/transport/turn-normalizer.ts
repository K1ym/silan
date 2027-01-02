import type {
  TurnCitationView,
  TurnExecutionResult,
  TurnToolCallView,
  TurnTouchedArtifactView,
} from "./types.ts";

export interface RuntimeSubAgentStreamUpdate {
  readonly type: "subagent_update";
  readonly id: string;
  readonly runId?: string;
  readonly agentName: string;
  readonly role?: string;
  readonly objective: string;
  readonly status: "running" | "done" | "error";
  readonly summary?: string;
  readonly durationMs?: number;
}

export function normalizeCitations(rawList: unknown): TurnCitationView[] {
  if (!Array.isArray(rawList)) return [];
  const out: TurnCitationView[] = [];
  rawList.forEach((entry, idx) => {
    if (typeof entry === "string" && entry.trim()) {
      out.push({ id: `cit_${idx}`, title: entry.trim() });
    } else if (entry && typeof entry === "object") {
      const rec = entry as Record<string, unknown>;
      const title =
        (typeof rec.title === "string" && rec.title) ||
        (typeof rec.label === "string" && rec.label) ||
        "";
      if (title) {
        out.push({
          id: typeof rec.id === "string" ? rec.id : `cit_${idx}`,
          title,
          scope: typeof rec.scope === "string" ? rec.scope : undefined,
          evidenceQuote: typeof rec.evidenceQuote === "string" ? rec.evidenceQuote : undefined,
        });
      }
    }
  });
  return out;
}

export function findMatchingStreamCallId(
  map: Map<string, TurnToolCallView>,
  rawCallId: unknown,
  toolName: string,
  preferRunningOnly: boolean,
): string {
  if (typeof rawCallId === "string" && rawCallId.trim()) {
    return rawCallId.trim();
  }
  const entries = [...map.values()];
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const item = entries[i]!;
    if (item.toolName === toolName && (!preferRunningOnly || item.status === "running")) {
      return item.callId;
    }
  }
  return `tc_${map.size}`;
}

function mergeToolCallArray(
  map: Map<string, TurnToolCallView>,
  rawList: unknown,
): void {
  if (!Array.isArray(rawList)) return;
  rawList.forEach((item, idx) => {
    if (!item || typeof item !== "object") return;
    const rec = item as Record<string, unknown>;
    const toolName =
      (typeof rec.toolName === "string" && rec.toolName.trim()) ||
      (typeof rec.name === "string" && rec.name.trim()) ||
      "tool";
    const explicitId =
      typeof rec.callId === "string" && rec.callId.trim()
        ? rec.callId.trim()
        : typeof rec.id === "string" && rec.id.trim()
          ? rec.id.trim()
          : null;
    const callId = explicitId ?? findMatchingStreamCallId(map, null, toolName, false) ?? `tc_${idx}`;
    const prev = map.get(callId);
    const statusRaw = typeof rec.status === "string" ? rec.status : prev?.status ?? "ok";
    const status: TurnToolCallView["status"] =
      statusRaw === "running" ||
      statusRaw === "ok" ||
      statusRaw === "error" ||
      statusRaw === "blocked" ||
      statusRaw === "suspended"
        ? statusRaw
        : "ok";
    const effectRaw = typeof rec.effectClass === "string" ? rec.effectClass : prev?.effectClass;
    const effectClass: TurnToolCallView["effectClass"] =
      effectRaw === "pure_read" || effectRaw === "reversible" || effectRaw === "irreversible"
        ? effectRaw
        : undefined;
    map.set(callId, {
      callId,
      toolName: toolName !== "tool" ? toolName : (prev?.toolName ?? "tool"),
      status,
      effectClass,
      durationMs: typeof rec.durationMs === "number" ? rec.durationMs : prev?.durationMs,
      arguments:
        rec.arguments && typeof rec.arguments === "object"
          ? (rec.arguments as Record<string, unknown>)
          : prev?.arguments,
      outputPreview:
        typeof rec.outputPreview === "string" ? rec.outputPreview : prev?.outputPreview,
      errorText: typeof rec.errorText === "string" ? rec.errorText : prev?.errorText,
    });
  });
}

function normalizeToolCalls(
  raw: Record<string, unknown>,
  modelResult: Record<string, unknown> | null,
  s2Trace: Record<string, unknown> | null,
  streamed?: readonly TurnToolCallView[],
): TurnToolCallView[] {
  const map = new Map<string, TurnToolCallView>();
  for (const tc of streamed ?? []) map.set(tc.callId, tc);

  mergeToolCallArray(map, modelResult?.toolCalls);
  mergeToolCallArray(map, raw.toolCalls);
  mergeToolCallArray(map, s2Trace?.toolCalls);

  return [...map.values()];
}

function extractModifiedNoteIds(
  raw: Record<string, unknown>,
  s2Trace: Record<string, unknown> | null,
): string[] {
  const ids = new Set<string>();
  if (Array.isArray(raw.modifiedNoteIds)) {
    for (const id of raw.modifiedNoteIds) {
      if (typeof id === "string" && id.trim()) ids.add(id.trim());
    }
  }
  if (Array.isArray(raw.touchedNotes)) {
    for (const item of raw.touchedNotes) {
      if (item && typeof item === "object") {
        const noteId = (item as Record<string, unknown>).noteId;
        if (typeof noteId === "string" && noteId.trim()) ids.add(noteId.trim());
      }
    }
  }
  if (Array.isArray(s2Trace?.toolCalls)) {
    for (const call of s2Trace.toolCalls) {
      if (!call || typeof call !== "object") continue;
      const rec = call as Record<string, unknown>;
      if (
        (rec.toolName === "note_patch_blocks" || rec.toolName === "note_create") &&
        rec.status === "ok" &&
        typeof rec.noteId === "string" &&
        rec.noteId.trim()
      ) {
        ids.add(rec.noteId.trim());
      }
    }
  }
  return [...ids];
}

function extractBatchIds(
  raw: Record<string, unknown>,
  s2Trace: Record<string, unknown> | null,
): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const push = (val: unknown) => {
    if (typeof val === "string" && val.trim() && !seen.has(val.trim())) {
      seen.add(val.trim());
      ids.push(val.trim());
    }
  };
  if (Array.isArray(raw.batchIds)) {
    for (const id of raw.batchIds) push(id);
  }
  if (Array.isArray(s2Trace?.batchIds)) {
    for (const id of s2Trace.batchIds) push(id);
  }
  push(raw.batchId);
  return ids;
}

const TOOL_RESULT_JSON_KEYS = [
  "activated",
  "toolName",
  "callId",
  "subtaskId",
  "collaborationId",
  "modifiedNoteIds",
  "updatedBlockIds",
] as const;

function looksLikeLeakedToolOutputObject(parsed: Record<string, unknown>): boolean {
  if (typeof parsed.ok === "boolean") {
    if (TOOL_RESULT_JSON_KEYS.some((k) => k in parsed)) return true;
    if (
      "noteId" in parsed ||
      "canvasId" in parsed ||
      "botId" in parsed ||
      "runId" in parsed ||
      "tools" in parsed
    ) {
      return true;
    }
  }
  if (typeof parsed.tool === "string" && ("arguments" in parsed || "result" in parsed)) {
    return true;
  }
  return false;
}

/**
 * Strips raw leaked tool output JSON lines (e.g. `{"ok":true,"activated":["note_create"]}`)
 * from assistant prose while preserving fenced Markdown code blocks untouched.
 */
export function stripRawToolJsonFromProse(raw: string): string {
  if (!raw || !raw.includes("{")) return raw;
  const lines = raw.split("\n");
  const kept: string[] = [];
  let inFence = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inFence = !inFence;
      kept.push(line);
      continue;
    }
    if (!inFence && trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          if (looksLikeLeakedToolOutputObject(parsed as Record<string, unknown>)) {
            continue;
          }
        }
      } catch {
        // Keep normal prose lines
      }
    }
    kept.push(line);
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function tryParseJsonRecord(text: string | undefined): Record<string, unknown> | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function readStringField(
  rec: Record<string, unknown> | null | undefined,
  ...keys: string[]
): string | undefined {
  if (!rec) return undefined;
  for (const k of keys) {
    const val = rec[k];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return undefined;
}

function extractTouchedArtifacts(
  raw: Record<string, unknown>,
  s2Trace: Record<string, unknown> | null,
  toolCalls: readonly TurnToolCallView[],
  modifiedNoteIds: readonly string[],
): TurnTouchedArtifactView[] {
  const byKey = new Map<string, TurnTouchedArtifactView>();
  const defaultSpaceId = readStringField(raw, "spaceId");

  const upsert = (art: TurnTouchedArtifactView) => {
    const key = `${art.kind}:${art.id}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, art);
      return;
    }
    byKey.set(key, {
      id: art.id,
      kind: art.kind,
      title:
        art.title && art.title !== "笔记" && art.title !== "画布" && art.title !== "协作者"
          ? art.title
          : prev.title,
      spaceId: art.spaceId ?? prev.spaceId,
      spaceName: art.spaceName ?? prev.spaceName,
    });
  };

  if (Array.isArray(raw.touchedNotes)) {
    for (const item of raw.touchedNotes) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const id = readStringField(rec, "noteId", "id");
      if (!id) continue;
      upsert({
        id,
        kind: "note",
        title: readStringField(rec, "title", "label") ?? "笔记",
        spaceId: readStringField(rec, "spaceId") ?? defaultSpaceId,
        spaceName: readStringField(rec, "spaceName"),
      });
    }
  }

  if (Array.isArray(raw.touchedCanvases)) {
    for (const item of raw.touchedCanvases) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const id = readStringField(rec, "canvasId", "id");
      if (!id) continue;
      upsert({
        id,
        kind: "canvas",
        title: readStringField(rec, "title", "label") ?? "画布",
        spaceId: readStringField(rec, "spaceId") ?? defaultSpaceId,
        spaceName: readStringField(rec, "spaceName"),
      });
    }
  }

  const scanToolEntry = (
    toolName: string,
    status: string,
    args?: Record<string, unknown>,
    outputPreview?: string,
    rawRec?: Record<string, unknown>,
  ) => {
    if (status !== "ok") return;
    const parsedOut = tryParseJsonRecord(outputPreview);
    const nestedNote =
      parsedOut?.note && typeof parsedOut.note === "object"
        ? (parsedOut.note as Record<string, unknown>)
        : null;
    const nestedCanvas =
      parsedOut?.canvas && typeof parsedOut.canvas === "object"
        ? (parsedOut.canvas as Record<string, unknown>)
        : null;
    const nestedBot =
      parsedOut?.bot && typeof parsedOut.bot === "object"
        ? (parsedOut.bot as Record<string, unknown>)
        : null;

    if (
      toolName === "note_create" ||
      toolName === "create_note" ||
      toolName === "note_patch_blocks" ||
      toolName === "note_append" ||
      toolName === "note_update" ||
      toolName === "edit_note"
    ) {
      const id =
        readStringField(rawRec, "noteId") ??
        readStringField(parsedOut, "noteId", "id") ??
        readStringField(nestedNote, "id", "noteId") ??
        readStringField(args, "noteId", "id");
      if (id) {
        upsert({
          id,
          kind: "note",
          title:
            readStringField(nestedNote, "title") ??
            readStringField(parsedOut, "title") ??
            readStringField(args, "title") ??
            "笔记",
          spaceId:
            readStringField(nestedNote, "spaceId") ??
            readStringField(parsedOut, "spaceId") ??
            readStringField(rawRec, "spaceId") ??
            readStringField(args, "spaceId") ??
            defaultSpaceId,
        });
      }
    } else if (
      toolName === "canvas_create" ||
      toolName === "create_canvas" ||
      toolName === "canvas_patch" ||
      toolName === "patch_canvas" ||
      toolName === "canvas_update"
    ) {
      const id =
        readStringField(rawRec, "canvasId") ??
        readStringField(parsedOut, "canvasId", "id") ??
        readStringField(nestedCanvas, "id", "canvasId") ??
        readStringField(args, "canvasId", "id");
      if (id) {
        upsert({
          id,
          kind: "canvas",
          title:
            readStringField(nestedCanvas, "title") ??
            readStringField(parsedOut, "title") ??
            readStringField(args, "title") ??
            "画布",
          spaceId:
            readStringField(nestedCanvas, "spaceId") ??
            readStringField(parsedOut, "spaceId") ??
            readStringField(rawRec, "spaceId") ??
            readStringField(args, "spaceId") ??
            defaultSpaceId,
        });
      }
    } else if (
      toolName === "bot_create" ||
      toolName === "create_bot" ||
      toolName === "bot_update"
    ) {
      const id =
        readStringField(rawRec, "botId") ??
        readStringField(parsedOut, "botId", "id") ??
        readStringField(nestedBot, "id", "botId") ??
        readStringField(args, "botId", "id");
      if (id) {
        upsert({
          id,
          kind: "bot",
          title:
            readStringField(nestedBot, "name", "title") ??
            readStringField(parsedOut, "name", "title") ??
            readStringField(args, "name", "title") ??
            "协作者",
        });
      }
    }
  };

  for (const tc of toolCalls) {
    scanToolEntry(tc.toolName, tc.status, tc.arguments, tc.outputPreview);
  }
  if (Array.isArray(s2Trace?.toolCalls)) {
    for (const item of s2Trace.toolCalls) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const tName = readStringField(rec, "toolName", "name");
      const tStatus = readStringField(rec, "status") ?? "ok";
      if (tName) {
        scanToolEntry(
          tName,
          tStatus,
          rec.arguments && typeof rec.arguments === "object"
            ? (rec.arguments as Record<string, unknown>)
            : undefined,
          typeof rec.outputPreview === "string" ? rec.outputPreview : undefined,
          rec,
        );
      }
    }
  }

  for (const noteId of modifiedNoteIds) {
    if (!byKey.has(`note:${noteId}`)) {
      upsert({
        id: noteId,
        kind: "note",
        title: "笔记",
        spaceId: defaultSpaceId,
      });
    }
  }

  return [...byKey.values()];
}

const SUBAGENT_POLL_TOOLS = new Set([
  "subtask_wait",
  "subtask_collect",
  "subtask_status",
  "subtask_result",
  "subagent_wait",
  "subagent_status",
]);

function extractSubAgentRunId(
  args?: Record<string, unknown>,
  parsedOut?: Record<string, unknown> | null,
  rawPreview?: string,
): string | undefined {
  const explicit =
    readStringField(args, "runId", "subtaskId", "collaborationId") ??
    readStringField(parsedOut, "runId", "subtaskId", "collaborationId");
  if (explicit) return explicit;
  if (rawPreview) {
    const match = rawPreview.match(/\b((?:sub|col)_[A-Za-z0-9_-]{4,})\b/);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

export function sanitizeSubAgentLabel(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(/\[(?:sub_[A-Za-z0-9_-]+|col_[A-Za-z0-9_-]+|S2|internal|subagent)\]/gi, "")
    .replace(/子智能体协作者|异步子代理|子智能体/g, "协作者")
    .trim();
  return cleaned || fallback;
}

export function isSubAgentToolName(toolName: string): boolean {
  return (
    toolName.startsWith("subtask_") ||
    toolName.startsWith("subagent_") ||
    toolName.startsWith("collaboration_") ||
    toolName === "bot_delegate" ||
    toolName === "delegate_subtask"
  );
}

export function deriveSubAgentFromToolStep(
  callId: string,
  toolName: string,
  status: TurnToolCallView["status"],
  args?: Record<string, unknown>,
  outputPreview?: string,
  durationMs?: number,
): RuntimeSubAgentStreamUpdate | null {
  if (!isSubAgentToolName(toolName)) return null;
  const parsedOut = tryParseJsonRecord(outputPreview);
  const runId = extractSubAgentRunId(args, parsedOut, outputPreview);

  if (SUBAGENT_POLL_TOOLS.has(toolName) && !runId) {
    return null;
  }

  const rawAgentName =
    readStringField(args, "botName", "agentName", "role") ||
    (typeof args?.handle === "string" && args.handle.trim() ? `@${args.handle.trim()}` : "") ||
    readStringField(parsedOut, "botName", "agentName") ||
    "协作者";
  const agentName = sanitizeSubAgentLabel(rawAgentName, "协作者");

  const role =
    readStringField(args, "role", "discipline") ??
    readStringField(parsedOut, "role", "discipline");

  const rawObjective =
    readStringField(args, "objective", "task", "prompt", "goal", "title") ??
    readStringField(parsedOut, "objective", "goal", "title") ??
    "执行协作任务";
  const objective = sanitizeSubAgentLabel(rawObjective, "执行协作任务");

  const outStatus = readStringField(parsedOut, "status");
  const mappedStatus: RuntimeSubAgentStreamUpdate["status"] =
    status === "running" || outStatus === "running" || outStatus === "pending"
      ? "running"
      : status === "ok" && outStatus !== "failed" && outStatus !== "error"
        ? "done"
        : "error";

  const cleanSummary = parsedOut
    ? readStringField(parsedOut, "summary", "resultSummary", "outcomeSummary", "result", "message")
    : outputPreview;

  return {
    type: "subagent_update",
    id: SUBAGENT_POLL_TOOLS.has(toolName) && runId ? runId : callId,
    ...(runId ? { runId } : {}),
    agentName,
    role,
    objective,
    status: mappedStatus,
    ...(cleanSummary ? { summary: cleanSummary } : {}),
    durationMs,
  };
}

export function normalizeTurnPayload(
  raw: Record<string, unknown>,
  fallbackConversationId: string | undefined,
  streamed?: {
    readonly reply?: string;
    readonly thinking?: string;
    readonly thinkingDurationMs?: number;
    readonly toolCalls?: readonly TurnToolCallView[];
    readonly citations?: readonly TurnCitationView[];
  },
): TurnExecutionResult {
  const modelResult =
    raw.modelResult && typeof raw.modelResult === "object"
      ? (raw.modelResult as Record<string, unknown>)
      : null;

  const s2Trace =
    raw.s2Trace && typeof raw.s2Trace === "object"
      ? (raw.s2Trace as Record<string, unknown>)
      : null;

  const speaker =
    raw.speaker && typeof raw.speaker === "object"
      ? (raw.speaker as Record<string, unknown>)
      : null;

  const rawReply =
    (typeof raw.replyText === "string" && raw.replyText) ||
    (typeof modelResult?.text === "string" && modelResult.text) ||
    (typeof raw.reply === "string" && raw.reply) ||
    (typeof raw.assistantText === "string" && raw.assistantText) ||
    (typeof raw.text === "string" && raw.text) ||
    (streamed?.reply && streamed.reply.length > 0 ? streamed.reply : "") ||
    "";
  const reply = stripRawToolJsonFromProse(rawReply);

  const thinking =
    (typeof modelResult?.thinking === "string" && modelResult.thinking) ||
    (typeof raw.thinkingText === "string" && raw.thinkingText) ||
    (typeof raw.thinking === "string" && raw.thinking) ||
    (streamed?.thinking && streamed.thinking.trim() ? streamed.thinking : undefined);

  const thinkingDurationMs =
    typeof raw.thinkingDurationMs === "number"
      ? raw.thinkingDurationMs
      : typeof s2Trace?.thinkingDurationMs === "number"
        ? s2Trace.thinkingDurationMs
        : streamed?.thinkingDurationMs;

  const conversationId =
    typeof raw.conversationId === "string"
      ? raw.conversationId
      : (fallbackConversationId ?? `conv_${Date.now()}`);

  const isLocalFallback =
    raw.mode === "local_context_only" ||
    raw.fallback === true ||
    raw.mode === "local_fallback";

  const spendRecord =
    modelResult?.spendRecord && typeof modelResult.spendRecord === "object"
      ? (modelResult.spendRecord as Record<string, unknown>)
      : null;
  const usageObj =
    modelResult?.usage && typeof modelResult.usage === "object"
      ? (modelResult.usage as Record<string, unknown>)
      : null;

  const pricingUnknown =
    spendRecord?.pricingStatus === "unknown" || spendRecord?.usageOrigin === "unavailable";

  let costUsd: number | null = null;
  let costKnown = false;
  let costLabel: string;

  if (isLocalFallback && !modelResult) {
    costUsd = 0;
    costKnown = true;
    costLabel = "未计费";
  } else if (
    !pricingUnknown &&
    typeof spendRecord?.costUsd === "number" &&
    Number.isFinite(spendRecord.costUsd)
  ) {
    costUsd = spendRecord.costUsd;
    costKnown = true;
    costLabel = `$${costUsd.toFixed(4)}`;
  } else if (
    !pricingUnknown &&
    typeof usageObj?.costUsd === "number" &&
    Number.isFinite(usageObj.costUsd)
  ) {
    costUsd = usageObj.costUsd;
    costKnown = true;
    costLabel = `$${costUsd.toFixed(4)}`;
  } else {
    costUsd = null;
    costKnown = false;
    costLabel = "费用未知";
  }

  const rawSuspendedFiberId =
    typeof raw.suspendedFiberId === "string" && raw.suspendedFiberId.trim().length > 0
      ? raw.suspendedFiberId.trim()
      : typeof s2Trace?.suspendedFiberId === "string" && s2Trace.suspendedFiberId.trim().length > 0
        ? s2Trace.suspendedFiberId.trim()
        : null;

  const batchIds = extractBatchIds(raw, s2Trace);
  const modifiedNoteIds = extractModifiedNoteIds(raw, s2Trace);

  const parsedCitations = [
    ...normalizeCitations(raw.citations),
    ...normalizeCitations(raw.memoryCitations),
  ];
  const citations = parsedCitations.length > 0 ? parsedCitations : [...(streamed?.citations ?? [])];
  const toolCalls = normalizeToolCalls(raw, modelResult, s2Trace, streamed?.toolCalls);
  const touchedArtifacts = extractTouchedArtifacts(raw, s2Trace, toolCalls, modifiedNoteIds);
  const allModifiedNoteIds = [
    ...new Set([
      ...modifiedNoteIds,
      ...touchedArtifacts.filter((a) => a.kind === "note").map((a) => a.id),
    ]),
  ];

  const modelLabel =
    (typeof modelResult?.modelId === "string" && modelResult.modelId) ||
    (typeof raw.modelId === "string" && raw.modelId) ||
    (typeof speaker?.model === "string" && speaker.model) ||
    undefined;

  const provider =
    (typeof modelResult?.provider === "string" && modelResult.provider) ||
    (typeof speaker?.provider === "string" && speaker.provider) ||
    undefined;

  const status: TurnExecutionResult["status"] = rawSuspendedFiberId
    ? "waiting"
    : raw.status === "interrupted" ||
        raw.status === "failed" ||
        raw.status === "aborted" ||
        raw.status === "failed_clean" ||
        raw.status === "failed_dirty"
      ? "interrupted"
      : raw.status === "unknown"
        ? "unknown"
        : "done";

  return {
    turnId: typeof raw.turnId === "string" ? raw.turnId : undefined,
    runId: typeof raw.runId === "string" ? raw.runId : undefined,
    conversationId,
    reply,
    thinking,
    thinkingDurationMs,
    toolCalls,
    provider,
    modelLabel,
    isLocalFallback,
    costUsd,
    costKnown,
    costLabel,
    citations,
    suspendedFiberId: rawSuspendedFiberId,
    suspendedFiber: rawSuspendedFiberId
      ? {
          fiberId: rawSuspendedFiberId,
          summary: "",
          scopeText: "",
        }
      : null,
    modifiedNoteIds: allModifiedNoteIds,
    touchedArtifacts,
    batchIds,
    batchId: batchIds[0],
    status,
  };
}
