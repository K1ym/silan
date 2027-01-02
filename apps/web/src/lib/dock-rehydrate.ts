import type {
  ConversationTurnItem,
  DetachedRunStatusView,
  WorkspaceConversationSummary,
} from "@silan/contracts";
import type {
  SilanDockApproval,
  SilanDockReceipt,
  SilanDockReceiptArtifact,
  SilanDockTurn,
  ToolCallStepItem,
} from "@silan/ui/ai";
import {
  deriveSubAgentFromToolStep,
  stripRawToolJsonFromProse,
  type PersistedTouchedNoteRef,
  type PersistedTurnHistoryItem,
  type S2ResumeResult,
  type TurnExecutionResult,
} from "../transport/api.ts";
import {
  stripInternalPromptFraming,
  upsertDockSubAgent,
  type DockSubAgentItem,
  type SilanDockApprovalDetail,
} from "./dock-context.ts";

const GENERIC_TITLES = new Set([
  "",
  "笔记",
  "画布",
  "协作者",
  "打开",
  "打开已更新笔记",
  "打开笔记",
  "已更新笔记",
]);

export function isGenericArtifactTitle(title: string | undefined): boolean {
  return !title || GENERIC_TITLES.has(title.trim());
}

function parseJsonRecord(raw: string | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const tryParse = (str: string) => {
    try {
      const parsed = JSON.parse(str) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  };
  const direct = tryParse(trimmed);
  if (direct) return direct;
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  return firstBrace !== -1 && lastBrace > firstBrace
    ? tryParse(trimmed.slice(firstBrace, lastBrace + 1))
    : null;
}

function pickStr(
  rec: Record<string, unknown> | null | undefined,
  ...keys: string[]
): string | undefined {
  if (!rec) return undefined;
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return undefined;
}

function nestedObj(
  parent: Record<string, unknown> | null,
  ...keys: string[]
): Record<string, unknown> | null {
  for (const k of keys) {
    const val = parent?.[k];
    if (val && typeof val === "object" && !Array.isArray(val)) {
      return val as Record<string, unknown>;
    }
  }
  return null;
}

const TOOL_ARTIFACT_KIND: Readonly<Record<string, "note" | "canvas" | "bot">> = {
  note_create: "note",
  create_note: "note",
  note_patch_blocks: "note",
  note_append: "note",
  note_update: "note",
  edit_note: "note",
  batch_coedit: "note",
  canvas_create: "canvas",
  create_canvas: "canvas",
  canvas_patch: "canvas",
  patch_canvas: "canvas",
  canvas_update: "canvas",
  bot_create: "bot",
  create_bot: "bot",
  bot_update: "bot",
};

const KIND_DEFAULT_TITLE: Readonly<Record<"note" | "canvas" | "bot", string>> = {
  note: "笔记",
  canvas: "画布",
  bot: "协作者",
};

export function resolveTurnArtifactChips(params: {
  readonly seedArtifacts?: readonly SilanDockReceiptArtifact[];
  readonly toolCalls?: readonly ToolCallStepItem[];
  readonly modifiedNoteIds?: readonly string[];
  readonly fallbackSpaceId?: string;
  readonly spaceNameById?: ReadonlyMap<string, string>;
}): SilanDockReceiptArtifact[] {
  const {
    seedArtifacts = [],
    toolCalls = [],
    modifiedNoteIds = [],
    fallbackSpaceId,
    spaceNameById,
  } = params;
  const byKey = new Map<string, SilanDockReceiptArtifact>();

  const resolveSpaceName = (spaceId?: string, explicitName?: string): string | undefined => {
    const cleanExplicit = explicitName?.trim();
    if (cleanExplicit) return cleanExplicit;
    if (spaceId && spaceNameById) return spaceNameById.get(spaceId);
    return undefined;
  };

  const upsert = (cand: SilanDockReceiptArtifact) => {
    const key = `${cand.kind}:${cand.id}`;
    const prev = byKey.get(key);
    const spaceId =
      cand.spaceId ?? prev?.spaceId ?? (cand.kind !== "bot" ? fallbackSpaceId : undefined);
    const spaceName = resolveSpaceName(spaceId, cand.spaceName ?? prev?.spaceName);
    const title = prev
      ? !isGenericArtifactTitle(cand.title)
        ? cand.title
        : prev.title
      : cand.title;
    byKey.set(key, {
      id: cand.id,
      kind: cand.kind,
      title,
      ...(spaceId ? { spaceId } : {}),
      ...(spaceName ? { spaceName } : {}),
    });
  };

  for (const seed of seedArtifacts) {
    if (seed.id) upsert(seed);
  }

  const orphanNoteTitles: string[] = [];
  for (const tc of toolCalls) {
    const kind = tc.status === "ok" ? TOOL_ARTIFACT_KIND[tc.toolName] : undefined;
    if (!kind) continue;
    const args = tc.arguments;
    const out = parseJsonRecord(tc.outputPreview);
    const inner = nestedObj(out, kind, "data", "result");
    const idKey = kind === "note" ? "noteId" : kind === "canvas" ? "canvasId" : "botId";
    const id =
      pickStr(inner, idKey, "id") ?? pickStr(out, idKey, "id") ?? pickStr(args, idKey, "id");
    const realTitle =
      pickStr(inner, "title", "name", "noteTitle", "canvasTitle", "botName") ??
      pickStr(out, "title", "name", "noteTitle", "canvasTitle", "botName") ??
      pickStr(args, "title", "name", "noteTitle", "canvasTitle", "botName");
    const spaceId =
      pickStr(inner, "spaceId") ??
      pickStr(out, "spaceId") ??
      pickStr(args, "spaceId") ??
      (kind !== "bot" ? fallbackSpaceId : undefined);
    const spaceName =
      pickStr(inner, "spaceName") ?? pickStr(out, "spaceName") ?? pickStr(args, "spaceName");

    if (id) {
      upsert({
        id,
        kind,
        title:
          realTitle && !isGenericArtifactTitle(realTitle) ? realTitle : KIND_DEFAULT_TITLE[kind],
        ...(spaceId ? { spaceId } : {}),
        ...(spaceName ? { spaceName } : {}),
      });
    } else if (kind === "note" && realTitle && !isGenericArtifactTitle(realTitle)) {
      orphanNoteTitles.push(realTitle);
    } else if (
      (kind === "canvas" || kind === "bot") &&
      realTitle &&
      !isGenericArtifactTitle(realTitle)
    ) {
      upsert({
        id: `title:${realTitle}`,
        kind,
        title: realTitle,
        ...(spaceId ? { spaceId } : {}),
        ...(spaceName ? { spaceName } : {}),
      });
    }
  }

  modifiedNoteIds.forEach((noteId, idx) => {
    if (!noteId) return;
    const title =
      (modifiedNoteIds.length === 1 && orphanNoteTitles.length === 1
        ? orphanNoteTitles[0]
        : orphanNoteTitles[idx]) ?? "笔记";
    upsert({
      id: noteId,
      kind: "note",
      title,
      ...(fallbackSpaceId ? { spaceId: fallbackSpaceId } : {}),
    });
  });

  if (orphanNoteTitles.length === 1) {
    const notes = [...byKey.values()].filter((a) => a.kind === "note");
    if (notes.length === 1 && isGenericArtifactTitle(notes[0]!.title)) {
      upsert({ ...notes[0]!, title: orphanNoteTitles[0]! });
    }
  }

  return [...byKey.values()];
}

export function normalizePersistedToolCalls(rawList: unknown): ToolCallStepItem[] {
  if (!Array.isArray(rawList)) return [];
  const out: ToolCallStepItem[] = [];
  rawList.forEach((entry, idx) => {
    if (!entry || typeof entry !== "object") return;
    const rec = entry as Record<string, unknown>;
    const toolName =
      pickStr(rec, "toolName", "name") ?? "tool";
    const callId =
      pickStr(rec, "callId", "id") ?? `tc_${idx}`;
    const rawStatus = typeof rec.status === "string" ? rec.status : "ok";
    const status: ToolCallStepItem["status"] =
      rawStatus === "running" ||
      rawStatus === "ok" ||
      rawStatus === "error" ||
      rawStatus === "blocked" ||
      rawStatus === "suspended"
        ? rawStatus
        : "ok";
    const rawEffect = rec.effectClass;
    const effectClass: ToolCallStepItem["effectClass"] =
      rawEffect === "pure_read" || rawEffect === "reversible" || rawEffect === "irreversible"
        ? rawEffect
        : undefined;
    out.push({
      callId,
      toolName,
      status,
      ...(effectClass ? { effectClass } : {}),
      ...(typeof rec.durationMs === "number" ? { durationMs: rec.durationMs } : {}),
      ...(rec.arguments && typeof rec.arguments === "object" && !Array.isArray(rec.arguments)
        ? { arguments: rec.arguments as Record<string, unknown> }
        : {}),
      ...(typeof rec.outputPreview === "string" ? { outputPreview: rec.outputPreview } : {}),
      ...(typeof rec.errorText === "string" ? { errorText: rec.errorText } : {}),
    });
  });
  return out;
}

function detectPersistedTurnError(
  turn: PersistedTurnHistoryItem,
  runs?: readonly DetachedRunStatusView[],
): boolean {
  if (turn.isError === true) return true;
  if (typeof turn.errorMessage === "string" && turn.errorMessage.trim().length > 0) return true;
  if (
    turn.runStatus === "failed" ||
    turn.runStatus === "failed_clean" ||
    turn.runStatus === "failed_dirty"
  ) {
    return true;
  }
  if (runs && runs.length > 0) {
    const matchedRun = runs.find(
      (r) =>
        (turn.runId && r.runId === turn.runId) ||
        (r as DetachedRunStatusView & { readonly turnId?: string | null }).turnId === turn.id,
    );
    if (
      matchedRun &&
      (matchedRun.runStatus === "failed_clean" ||
        matchedRun.runStatus === "failed_dirty" ||
        matchedRun.attemptStatus === "failed_clean" ||
        matchedRun.attemptStatus === "failed_dirty")
    ) {
      return true;
    }
  }
  const reply = (turn.assistantReply ?? "").trim();
  if (
    reply.startsWith("请求未完成（") ||
    reply.startsWith("连接中断，本次处理未完成") ||
    reply.startsWith("[错误]") ||
    /^Error:\s+\S/i.test(reply)
  ) {
    return true;
  }
  return false;
}

export interface PersistedTurnsToDockOptions {
  readonly runs?: readonly DetachedRunStatusView[];
  readonly fallbackSpaceId?: string;
  readonly spaceNameById?: ReadonlyMap<string, string>;
  readonly responseTouchedNotes?: readonly PersistedTouchedNoteRef[];
}

export function persistedTurnsToDockTurns(
  items: readonly (ConversationTurnItem | PersistedTurnHistoryItem)[],
  resolveModelLabel?: (raw?: string) => string | undefined,
  recoveredApproval?: { readonly turnId?: string; readonly approval: SilanDockApprovalDetail } | null,
  options?: PersistedTurnsToDockOptions,
): SilanDockTurn[] {
  const out: SilanDockTurn[] = [];
  const spaceNameById = options?.spaceNameById;
  const fallbackSpaceId =
    options?.fallbackSpaceId && options.fallbackSpaceId !== "personal"
      ? options.fallbackSpaceId
      : undefined;

  items.forEach((rawTurn, idx) => {
    const ext = rawTurn as PersistedTurnHistoryItem & {
      readonly subAgents?: SilanDockTurn["subAgents"];
    };
    const userId = `${ext.id}:user`;
    out.push({
      id: userId,
      renderKey: userId,
      role: "user",
      content: stripInternalPromptFraming(ext.userPrompt),
    });
    const isRecoveredTurn =
      recoveredApproval &&
      (recoveredApproval.turnId ? recoveredApproval.turnId === ext.id : idx === items.length - 1);

    const normalizedToolCalls = normalizePersistedToolCalls(ext.toolCalls);
    const turnTouchedNotes =
      ext.touchedNotes && ext.touchedNotes.length > 0
        ? ext.touchedNotes
        : items.length === 1 && options?.responseTouchedNotes
          ? options.responseTouchedNotes
          : [];

    const seedArtifacts: SilanDockReceiptArtifact[] = turnTouchedNotes.map((n) => {
      const spId =
        typeof n.spaceId === "string" && n.spaceId.trim() ? n.spaceId.trim() : fallbackSpaceId;
      const spName =
        typeof n.spaceName === "string" && n.spaceName.trim()
          ? n.spaceName.trim()
          : spId
            ? spaceNameById?.get(spId)
            : undefined;
      return {
        id: n.noteId,
        kind: "note" as const,
        title:
          typeof n.title === "string" && !isGenericArtifactTitle(n.title)
            ? n.title.trim()
            : "笔记",
        ...(spId ? { spaceId: spId } : {}),
        ...(spName ? { spaceName: spName } : {}),
      };
    });

    const artifacts = resolveTurnArtifactChips({
      seedArtifacts,
      toolCalls: normalizedToolCalls,
      fallbackSpaceId,
      spaceNameById,
    });
    const first = artifacts[0];
    const receipt: SilanDockReceipt | undefined =
      !isRecoveredTurn && first
        ? {
            id: `rcpt_${ext.id}`,
            status: "done",
            headline: `已更新 ${artifacts.length} 份内容`,
            detail: first.spaceName ? `已存到「${first.spaceName}」` : "已保存至本机。",
            artifactId: first.id,
            artifactKind: first.kind,
            artifactSpaceId: first.spaceId,
            artifactSpaceName: first.spaceName,
            artifactLabel: !isGenericArtifactTitle(first.title) ? first.title : "打开",
            artifacts,
          }
        : undefined;

    let derivedSubAgents: DockSubAgentItem[] = [];
    if (ext.subAgents && ext.subAgents.length > 0) {
      for (const item of ext.subAgents) derivedSubAgents = upsertDockSubAgent(derivedSubAgents, item);
    } else {
      for (const tc of normalizedToolCalls) {
        const sub = deriveSubAgentFromToolStep(
          tc.callId,
          tc.toolName,
          tc.status,
          tc.arguments,
          tc.outputPreview,
          tc.durationMs,
        );
        if (sub) {
          derivedSubAgents = upsertDockSubAgent(derivedSubAgents, {
            id: sub.id,
            runId: sub.runId,
            agentName: sub.agentName,
            role: sub.role,
            objective: sub.objective,
            status: sub.status,
            summary: sub.summary,
            durationMs: sub.durationMs,
          });
        }
      }
    }

    const isError = detectPersistedTurnError(ext, options?.runs);
    const cleanedReply = stripRawToolJsonFromProse(stripInternalPromptFraming(ext.assistantReply));
    const displayContent =
      cleanedReply ||
      (isError && typeof ext.errorMessage === "string" ? ext.errorMessage.trim() : "");

    out.push({
      id: ext.id,
      renderKey: ext.id,
      role: "assistant",
      content: displayContent,
      ...(isError ? { isError: true } : {}),
      ...(typeof ext.thinking === "string" && ext.thinking.trim()
        ? { thinking: ext.thinking }
        : {}),
      ...(typeof ext.thinkingDurationMs === "number"
        ? { thinkingDurationMs: ext.thinkingDurationMs }
        : {}),
      ...(normalizedToolCalls.length > 0 ? { toolCalls: normalizedToolCalls } : {}),
      ...(derivedSubAgents.length > 0 ? { subAgents: derivedSubAgents } : {}),
      citations: (ext.citations ?? []).map((c) => ({
        id: c.id,
        title: c.title,
        scope: c.scope,
        evidenceQuote: c.evidenceQuote,
      })),
      modelLabel: resolveModelLabel?.(ext.modelId ?? undefined) ?? ext.modelId ?? undefined,
      isLocalFallback: ext.mode === "local_context_only",
      ...(isRecoveredTurn ? { approval: recoveredApproval.approval } : {}),
      ...(receipt ? { receipt } : {}),
    });
  });
  return out;
}

export function buildTurnExecutionReceipt(
  res: TurnExecutionResult,
  fallbackSpaceId?: string,
  spaceNameById?: ReadonlyMap<string, string>,
): SilanDockReceipt | null {
  const seedArtifacts: SilanDockReceiptArtifact[] = (res.touchedArtifacts ?? []).map((art) => {
    const resolvedSpaceId = art.spaceId ?? (art.kind !== "bot" ? fallbackSpaceId : undefined);
    const resolvedSpaceName =
      art.spaceName ?? (resolvedSpaceId ? spaceNameById?.get(resolvedSpaceId) : undefined);
    return {
      id: art.id,
      kind: art.kind,
      title: art.title,
      ...(resolvedSpaceId ? { spaceId: resolvedSpaceId } : {}),
      ...(resolvedSpaceName ? { spaceName: resolvedSpaceName } : {}),
    };
  });

  const artifacts = resolveTurnArtifactChips({
    seedArtifacts,
    toolCalls: res.toolCalls,
    modifiedNoteIds: res.modifiedNoteIds,
    fallbackSpaceId,
    spaceNameById,
  });

  if (artifacts.length > 0) {
    const first = artifacts[0]!;
    return {
      id: res.batchId ?? `rcpt_${Date.now().toString(36)}`,
      status: "done",
      headline: `已更新 ${artifacts.length} 份内容`,
      detail: first.spaceName ? `已存到「${first.spaceName}」` : "已保存至本机。",
      artifactId: first.id,
      artifactKind: first.kind,
      artifactSpaceId: first.spaceId,
      artifactSpaceName: first.spaceName,
      artifactLabel: !isGenericArtifactTitle(first.title) ? first.title : "打开",
      artifacts,
      undoable: Boolean(res.batchId),
    };
  }
  // Avoid redundant 3x nag on 0-key local fallback (turn.isLocalFallback + reply already communicate state).
  if (res.isLocalFallback) {
    return null;
  }
  if (res.status === "waiting") {
    return {
      id: `rcpt_${Date.now().toString(36)}`,
      status: "done",
      headline: "等待你确认后继续",
      detail: "确认前不会写入磁盘或外发。",
    };
  }
  if (res.status === "interrupted" || res.status === "unknown") {
    return {
      id: `rcpt_${Date.now().toString(36)}`,
      status: res.status === "interrupted" ? "interrupted" : "unknown",
      headline: res.status === "interrupted" ? "处理已中断" : "结果待核实",
      detail: "本次处理未完成，原稿保持不变。",
    };
  }
  return null;
}

export function buildFiberResumeOutcome(
  approve: boolean,
  res: S2ResumeResult,
  fallbackSpaceId?: string,
  spaceNameById?: ReadonlyMap<string, string>,
): {
  readonly receipt: SilanDockReceipt;
  readonly approvalStatus: SilanDockApproval["status"];
} {
  const failedStatus =
    res.status === "action_failed" ||
    res.status === "rolled_back" ||
    res.status === "wake_rejected" ||
    res.actionStatus === "failed" ||
    res.actionStatus === "revoked";

  const resumeArtifacts: SilanDockReceiptArtifact[] = (res.touchedNotes ?? []).map((n) => {
    const rec = n as unknown as {
      readonly noteId: string;
      readonly title?: string;
      readonly spaceId?: string;
      readonly spaceName?: string;
    };
    const title =
      typeof rec.title === "string" && !isGenericArtifactTitle(rec.title)
        ? rec.title.trim()
        : "笔记";
    const spId = rec.spaceId ?? fallbackSpaceId;
    const spName = rec.spaceName ?? (spId ? spaceNameById?.get(spId) : undefined);
    return {
      id: rec.noteId,
      kind: "note" as const,
      title,
      ...(spId ? { spaceId: spId } : {}),
      ...(spName ? { spaceName: spName } : {}),
    };
  });

  const first = resumeArtifacts[0];
  const receipt: SilanDockReceipt = !approve
    ? {
        id: `res_${Date.now().toString(36)}`,
        status: "interrupted",
        headline: "已暂缓该操作",
        detail: res.twoLineReceipt?.actionLine ?? "未写入或外发，原稿保持不变。",
      }
    : res.applied
      ? {
          id: res.batchId ?? `res_${Date.now().toString(36)}`,
          status: "done",
          headline: res.twoLineReceipt?.actionLine ?? "已按确认执行",
          detail:
            res.twoLineReceipt?.remainingLine ??
            (first?.spaceName ? `已存到「${first.spaceName}」` : "动作已提交并刷新原稿。"),
          artifactId: first?.id,
          artifactKind: first?.kind,
          artifactSpaceId: first?.spaceId,
          artifactSpaceName: first?.spaceName,
          artifactLabel: first
            ? !isGenericArtifactTitle(first.title)
              ? first.title
              : "打开"
            : undefined,
          ...(resumeArtifacts.length > 0 ? { artifacts: resumeArtifacts } : {}),
          undoable: Boolean(res.batchId),
        }
      : failedStatus
        ? {
            id: `res_${Date.now().toString(36)}`,
            status: "interrupted",
            headline: "确认执行未完成",
            detail: res.actionError ?? res.error ?? res.reason ?? "操作未能完成，请检查最新状态。",
          }
        : {
            id: `res_${Date.now().toString(36)}`,
            status: "unknown",
            headline: "已提交确认（结果待核实）",
            detail:
              res.twoLineReceipt?.actionLine ?? "动作已派发但尚未核实最终结果，未自动重放。",
          };

  const approvalStatus: SilanDockApproval["status"] = !approve
    ? "rejected"
    : res.applied
      ? "approved"
      : failedStatus
        ? "rejected"
        : "unknown";

  return { receipt, approvalStatus };
}

export function patchReceiptArtifactSpace(
  receipt: SilanDockReceipt,
  artifactId: string,
  targetSpaceId: string,
  targetSpaceName?: string,
): SilanDockReceipt {
  let touched = false;
  const nextArtifacts = receipt.artifacts?.map((art) => {
    if (art.id !== artifactId) return art;
    touched = true;
    return {
      ...art,
      spaceId: targetSpaceId,
      ...(targetSpaceName ? { spaceName: targetSpaceName } : {}),
    };
  });
  const matchesPrimary = receipt.artifactId === artifactId;
  if (!touched && !matchesPrimary) return receipt;
  return {
    ...receipt,
    ...(matchesPrimary
      ? {
          artifactSpaceId: targetSpaceId,
          ...(targetSpaceName ? { artifactSpaceName: targetSpaceName } : {}),
        }
      : {}),
    ...(targetSpaceName ? { detail: `已移至「${targetSpaceName}」` } : {}),
    ...(nextArtifacts ? { artifacts: nextArtifacts } : {}),
  };
}

export function mergeUnifiedConversationSummaries(
  personalList: readonly WorkspaceConversationSummary[],
  extraList: readonly WorkspaceConversationSummary[],
): WorkspaceConversationSummary[] {
  if (extraList.length === 0) return [...personalList];
  if (personalList.length === 0) return [...extraList];
  const byId = new Map<string, WorkspaceConversationSummary>();
  for (const item of personalList) byId.set(item.conversationId, item);
  for (const item of extraList) {
    if (!byId.has(item.conversationId)) byId.set(item.conversationId, item);
  }
  return [...byId.values()].sort((a, b) => (b.lastTurnAtMs ?? 0) - (a.lastTurnAtMs ?? 0));
}
