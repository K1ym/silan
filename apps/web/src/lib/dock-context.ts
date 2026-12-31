import type {
  CanvasDocument,
  ConversationTurnItem,
  DaemonEvent,
  NoteDocument,
  Space,
  WorkspaceGrantDecision,
  WorkspaceGrantEntrustOverridePreset,
} from "@silan/contracts";
import type {
  ApprovalGrantDecision,
  ApprovalGrantHorizon,
  ApprovalGrantProposal,
  ApprovalSlipDiff,
  SilanDockApproval,
  SilanDockProps,
  SilanDockReceipt,
  SilanDockReceiptArtifact,
  SilanDockTurn,
  ToolCallStepItem,
} from "@silan/ui/ai";
import {
  deriveSubAgentFromToolStep,
  stripRawToolJsonFromProse,
  type ExtendedTurnStreamEvent,
  type ReadFileView,
  type RuntimeAllowedImageMime,
  type RuntimeTurnAttachmentPayload,
  type S2FiberDetail,
  type S2ResumeResult,
  type TurnExecutionResult,
} from "../transport/api.ts";
import type { PrimaryDestination } from "../views/AppSidebar.tsx";
import type { ThemeChoice } from "../views/SettingsDialogView.tsx";

export interface SilanDockApprovalDetail extends SilanDockApproval {
  readonly batchId?: string | null;
  readonly kind?: S2FiberDetail["kind"];
  readonly unifiedDiffs?: S2FiberDetail["unifiedDiffs"];
  readonly rawGrantProposal?: S2FiberDetail["grantProposal"];
  readonly grantRevokeProposal?: S2FiberDetail["grantRevokeProposal"];
  readonly entrustmentScopeCandidate?: S2FiberDetail["entrustmentScopeCandidate"];
  readonly approvalHorizon?: S2FiberDetail["approvalHorizon"];
  readonly allowInPlaceTermOverride?: boolean;
  readonly allowedTermOverridePresets?: readonly string[];
}

function mapBackendPresetToHorizon(preset: string): ApprovalGrantHorizon | null {
  if (preset === "once_this_turn") return "once";
  if (preset === "until_revoked") return "until_revoked";
  if (preset === "today") return "24h";
  if (preset === "7d") return "7d";
  return null;
}

function inferGrantHorizon(term: NonNullable<S2FiberDetail["grantProposal"]>["term"]): ApprovalGrantHorizon {
  if (term.kind === "until_revoked") return "until_revoked";
  return (term.expiresAtMs - Date.now()) / 3_600_000 <= 36 ? "24h" : "7d";
}

function readCandidateScope(
  candidate: S2FiberDetail["entrustmentScopeCandidate"],
): { readonly mountRoot: string; readonly digest: string } | null {
  if (!candidate || typeof candidate !== "object") return null;
  const mountRoot = typeof candidate.canonicalMountRoot === "string" ? candidate.canonicalMountRoot.trim() : "";
  const digest = typeof candidate.scopeDigestSha256 === "string" ? candidate.scopeDigestSha256.trim() : "";
  return mountRoot && digest ? { mountRoot, digest } : null;
}

function buildUiGrantProposal(detail: S2FiberDetail): ApprovalGrantProposal | undefined {
  if (detail.approvalHorizon?.kind === "irreversible_immediate" || detail.kind === "mcp_effect") return undefined;

  const mappedPresets: ApprovalGrantHorizon[] = [];
  if (detail.allowInPlaceTermOverride && detail.allowedTermOverridePresets?.length) {
    for (const rawPreset of detail.allowedTermOverridePresets) {
      const mapped = mapBackendPresetToHorizon(rawPreset);
      if (mapped && !mappedPresets.includes(mapped)) mappedPresets.push(mapped);
    }
  }

  if (detail.grantProposal) {
    const defaultHorizon = inferGrantHorizon(detail.grantProposal.term);
    const allowedPresets: ApprovalGrantHorizon[] =
      mappedPresets.length > 0
        ? mappedPresets.includes(defaultHorizon)
          ? mappedPresets
          : [...mappedPresets, defaultHorizon]
        : detail.explicitOnceEligible === false
          ? [defaultHorizon]
          : ["once", defaultHorizon];
    return {
      scopeLabel: detail.grantProposal.canonicalMountRoot,
      description: "允许 Silan 对此挂载目录执行可逆批量文件改稿，随时可在权限面板撤销。",
      defaultHorizon,
      allowedPresets,
    };
  }

  const candidate = detail.allowInPlaceTermOverride ? readCandidateScope(detail.entrustmentScopeCandidate) : null;
  if (candidate) {
    const allowedPresets: ApprovalGrantHorizon[] =
      mappedPresets.length > 0
        ? mappedPresets.includes("once")
          ? mappedPresets
          : ["once", ...mappedPresets]
        : ["once", "24h", "7d", "until_revoked"];
    return {
      scopeLabel: candidate.mountRoot,
      description: "默认仅本次允许；若希望同目录后续改稿免重复确认，可就地切换为持续托付。",
      defaultHorizon: "once",
      allowedPresets,
    };
  }
  return undefined;
}

export function buildWorkspaceGrantDecision(
  approval: SilanDockApprovalDetail | null | undefined,
  decision?: ApprovalGrantDecision,
): WorkspaceGrantDecision | undefined {
  if (!approval) return undefined;
  if (approval.grantRevokeProposal) {
    return { mode: "revoke", proposalDigestSha256: approval.grantRevokeProposal.proposalDigestSha256 };
  }
  if (!decision) return undefined;

  const rawProposal = approval.rawGrantProposal;
  const candidate = readCandidateScope(approval.entrustmentScopeCandidate);
  if (decision.mode === "once") {
    return rawProposal ? { mode: "once", proposalDigestSha256: rawProposal.proposalDigestSha256 } : undefined;
  }

  const hasPreset = (preset: WorkspaceGrantEntrustOverridePreset): boolean =>
    Boolean(approval.allowedTermOverridePresets?.includes(preset));

  const buildOverride = () => {
    if (decision.horizon === "until_revoked") {
      return {
        overrideTerm: { kind: "until_revoked" as const },
        ...(hasPreset("until_revoked") ? { selectedPreset: "until_revoked" as const } : {}),
      };
    }
    const durationMs = decision.horizon === "24h" ? 24 * 3_600_000 : 7 * 24 * 3_600_000;
    const preset: WorkspaceGrantEntrustOverridePreset = decision.horizon === "24h" ? "today" : "7d";
    return {
      overrideTerm: { kind: "finite" as const, expiresAtMs: Date.now() + durationMs },
      ...(hasPreset(preset) ? { selectedPreset: preset } : {}),
    };
  };

  if (rawProposal) {
    const proposedHorizon = inferGrantHorizon(rawProposal.term);
    const sameAsProposal =
      (decision.horizon === "until_revoked" && rawProposal.term.kind === "until_revoked") ||
      approval.allowInPlaceTermOverride !== true ||
      decision.horizon === proposedHorizon;
    if (sameAsProposal) return { mode: "entrust", proposalDigestSha256: rawProposal.proposalDigestSha256 };
    const override = buildOverride();
    return {
      mode: "entrust",
      proposalDigestSha256: rawProposal.proposalDigestSha256,
      overrideTerm: override.overrideTerm,
      ...(override.selectedPreset ? { selectedPreset: override.selectedPreset } : {}),
    };
  }

  if (candidate && approval.allowInPlaceTermOverride) {
    const override = buildOverride();
    return {
      mode: "entrust",
      proposalDigestSha256: candidate.digest,
      overrideTerm: override.overrideTerm,
      ...(override.selectedPreset ? { selectedPreset: override.selectedPreset } : {}),
    };
  }
  return undefined;
}

export function fiberDetailToApproval(detail: S2FiberDetail): SilanDockApprovalDetail {
  const title =
    detail.kind === "batch_coedit"
      ? "批量改稿需要你确认"
      : detail.kind === "mcp_effect"
        ? "外部工具操作需要你确认"
        : "操作需要你确认";
  return {
    id: detail.fiberId,
    title,
    summary: detail.summary || "该操作在继续前需要你确认。",
    scopeText: detail.scopeText || "仅限本次明确授权的范围",
    status:
      detail.status === "resumed"
        ? "approved"
        : detail.status === "rejected"
          ? "rejected"
          : detail.status === "stale"
            ? "unknown"
            : "pending",
    batchId: detail.batchId,
    kind: detail.kind,
    unifiedDiffs: detail.unifiedDiffs,
    grantProposal: buildUiGrantProposal(detail),
    rawGrantProposal: detail.grantProposal,
    grantRevokeProposal: detail.grantRevokeProposal,
    entrustmentScopeCandidate: detail.entrustmentScopeCandidate,
    approvalHorizon: detail.approvalHorizon,
    allowInPlaceTermOverride: detail.allowInPlaceTermOverride,
    allowedTermOverridePresets: detail.allowedTermOverridePresets,
  };
}

export function stripInternalPromptFraming(raw: string): string {
  if (!raw) return "";
  const out = raw
    .replace(/^\s*<SituationFrame\b[^>]*>[\s\S]*?<\/SituationFrame>\s*/gi, "")
    .replace(/^\s*\[SituationFrame\][\s\S]*?\[\/SituationFrame\]\s*/gi, "")
    .replace(/^\s*\[(?:SituationFrame|CurrentViewContext|ViewContext|SystemContext)\b[^\n]*\n(?:[^\n]+\n)*?\n+(?=\S)/i, "")
    .replace(/^(?:\s*\[(?:SituationFrame|CurrentViewContext|ViewContext|SystemContext)\b[^\]]*\]\s*)+/gi, "")
    .replace(/^\s*\[当前正在(?:查看|只读浏览)[^\]]+\]\s*/g, "")
    .trim();
  return out.length > 0 ? out : raw.trim();
}

const CONV_TITLES_STORAGE_KEY = "silan.conv.titles.v1";

export function loadConversationTitleOverrides(): Record<string, string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(CONV_TITLES_STORAGE_KEY) ?? "null") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim()) out[k] = v.trim();
    }
    return out;
  } catch {
    return {};
  }
}

export function saveConversationTitleOverrides(overrides: Readonly<Record<string, string>>): void {
  try {
    localStorage.setItem(CONV_TITLES_STORAGE_KEY, JSON.stringify(overrides));
  } catch {
    /* ignore */
  }
}

export function resolvePersistedAnchorTurnId(slice: readonly SilanDockTurn[]): string | null {
  for (const turn of slice) {
    const rawId = turn.id.replace(/:user$/, "").trim();
    if (!rawId || rawId.startsWith("u_") || rawId.startsWith("a_") || rawId.startsWith("steer_")) {
      continue;
    }
    return rawId;
  }
  return null;
}

export function cleanConversationPreviewTitle(raw: string): string {
  const withoutInternal = stripInternalPromptFraming(raw);
  if (!withoutInternal) return "";
  const withoutMentions = withoutInternal
    .replace(/^(?:\s*\[引用(?:笔记|画布|文件|协作者)「[^」]+」(?:\s*\(id:\s*[^)]+\))?\]\s*)+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (withoutMentions.length > 0) return withoutMentions;
  const fallbackMention = /\[引用(?:笔记|画布|文件|协作者)「([^」]+)」/.exec(withoutInternal);
  return fallbackMention?.[1]?.trim() || withoutInternal.replace(/\s+/g, " ").trim();
}

const GENERIC_TITLES = new Set(["", "笔记", "画布", "协作者", "打开", "打开已更新笔记", "打开笔记", "已更新笔记"]);

function isGenericArtifactTitle(title: string | undefined): boolean {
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

function pickStr(rec: Record<string, unknown> | null | undefined, ...keys: string[]): string | undefined {
  if (!rec) return undefined;
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return undefined;
}

function nestedObj(parent: Record<string, unknown> | null, ...keys: string[]): Record<string, unknown> | null {
  for (const k of keys) {
    const val = parent?.[k];
    if (val && typeof val === "object" && !Array.isArray(val)) return val as Record<string, unknown>;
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
}): SilanDockReceiptArtifact[] {
  const { seedArtifacts = [], toolCalls = [], modifiedNoteIds = [], fallbackSpaceId } = params;
  const byKey = new Map<string, SilanDockReceiptArtifact>();

  const upsert = (cand: SilanDockReceiptArtifact) => {
    const key = `${cand.kind}:${cand.id}`;
    const prev = byKey.get(key);
    const spaceId = cand.spaceId ?? prev?.spaceId ?? (cand.kind !== "bot" ? fallbackSpaceId : undefined);
    const title = prev ? (!isGenericArtifactTitle(cand.title) ? cand.title : prev.title) : cand.title;
    byKey.set(key, { id: cand.id, kind: cand.kind, title, ...(spaceId ? { spaceId } : {}) });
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
    const id = pickStr(inner, idKey, "id") ?? pickStr(out, idKey, "id") ?? pickStr(args, idKey, "id");
    const realTitle =
      pickStr(inner, "title", "name", "noteTitle", "canvasTitle", "botName") ??
      pickStr(out, "title", "name", "noteTitle", "canvasTitle", "botName") ??
      pickStr(args, "title", "name", "noteTitle", "canvasTitle", "botName");
    const spaceId =
      pickStr(inner, "spaceId") ??
      pickStr(out, "spaceId") ??
      pickStr(args, "spaceId") ??
      (kind !== "bot" ? fallbackSpaceId : undefined);

    if (id) {
      upsert({
        id,
        kind,
        title: realTitle && !isGenericArtifactTitle(realTitle) ? realTitle : KIND_DEFAULT_TITLE[kind],
        ...(spaceId ? { spaceId } : {}),
      });
    } else if (kind === "note" && realTitle && !isGenericArtifactTitle(realTitle)) {
      orphanNoteTitles.push(realTitle);
    } else if ((kind === "canvas" || kind === "bot") && realTitle && !isGenericArtifactTitle(realTitle)) {
      upsert({
        id: `title:${realTitle}`,
        kind,
        title: realTitle,
        ...(spaceId ? { spaceId } : {}),
      });
    }
  }

  modifiedNoteIds.forEach((noteId, idx) => {
    if (!noteId) return;
    const title =
      (modifiedNoteIds.length === 1 && orphanNoteTitles.length === 1 ? orphanNoteTitles[0] : orphanNoteTitles[idx]) ??
      "笔记";
    upsert({ id: noteId, kind: "note", title, ...(fallbackSpaceId ? { spaceId: fallbackSpaceId } : {}) });
  });

  if (orphanNoteTitles.length === 1) {
    const notes = [...byKey.values()].filter((a) => a.kind === "note");
    if (notes.length === 1 && isGenericArtifactTitle(notes[0]!.title)) {
      upsert({ ...notes[0]!, title: orphanNoteTitles[0]! });
    }
  }

  return [...byKey.values()];
}

export function persistedTurnsToDockTurns(
  items: readonly ConversationTurnItem[],
  resolveModelLabel?: (raw?: string) => string | undefined,
  recoveredApproval?: { readonly turnId?: string; readonly approval: SilanDockApprovalDetail } | null,
): SilanDockTurn[] {
  const out: SilanDockTurn[] = [];
  items.forEach((turn, idx) => {
    const ext = turn as ConversationTurnItem & {
      readonly thinking?: string;
      readonly thinkingDurationMs?: number;
      readonly toolCalls?: readonly ToolCallStepItem[];
      readonly subAgents?: SilanDockTurn["subAgents"];
    };
    const userId = `${turn.id}:user`;
    out.push({ id: userId, renderKey: userId, role: "user", content: stripInternalPromptFraming(turn.userPrompt) });
    const isRecoveredTurn =
      recoveredApproval && (recoveredApproval.turnId ? recoveredApproval.turnId === turn.id : idx === items.length - 1);

    const seedArtifacts: SilanDockReceiptArtifact[] = (turn.touchedNotes ?? []).map((n) => {
      const rec = n as unknown as { readonly noteId: string; readonly title?: string; readonly spaceId?: string };
      return {
        id: rec.noteId,
        kind: "note" as const,
        title: typeof rec.title === "string" && !isGenericArtifactTitle(rec.title) ? rec.title.trim() : "笔记",
        ...(typeof rec.spaceId === "string" && rec.spaceId.trim() ? { spaceId: rec.spaceId.trim() } : {}),
      };
    });
    const artifacts = resolveTurnArtifactChips({ seedArtifacts, toolCalls: ext.toolCalls });
    const first = artifacts[0];
    const receipt: SilanDockReceipt | undefined =
      !isRecoveredTurn && first
        ? {
            id: `rcpt_${turn.id}`,
            status: "done",
            headline: `已更新 ${artifacts.length} 份内容`,
            detail: "已保存至本机。",
            artifactId: first.id,
            artifactKind: first.kind,
            artifactSpaceId: first.spaceId,
            artifactLabel: !isGenericArtifactTitle(first.title) ? first.title : "打开",
            artifacts,
          }
        : undefined;

    let derivedSubAgents: DockSubAgentItem[] = [];
    if (ext.subAgents && ext.subAgents.length > 0) {
      for (const item of ext.subAgents) derivedSubAgents = upsertDockSubAgent(derivedSubAgents, item);
    } else {
      for (const tc of ext.toolCalls ?? []) {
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

    out.push({
      id: turn.id,
      renderKey: turn.id,
      role: "assistant",
      content: stripRawToolJsonFromProse(stripInternalPromptFraming(turn.assistantReply)),
      ...(ext.thinking ? { thinking: ext.thinking } : {}),
      ...(typeof ext.thinkingDurationMs === "number" ? { thinkingDurationMs: ext.thinkingDurationMs } : {}),
      ...(ext.toolCalls && ext.toolCalls.length > 0 ? { toolCalls: ext.toolCalls } : {}),
      ...(derivedSubAgents.length > 0 ? { subAgents: derivedSubAgents } : {}),
      citations: (turn.citations ?? []).map((c) => ({
        id: c.id,
        title: c.title,
        scope: c.scope,
        evidenceQuote: c.evidenceQuote,
      })),
      modelLabel: resolveModelLabel?.(turn.modelId ?? undefined) ?? turn.modelId ?? undefined,
      isLocalFallback: turn.mode === "local_context_only",
      ...(isRecoveredTurn ? { approval: recoveredApproval.approval } : {}),
      ...(receipt ? { receipt } : {}),
    });
  });
  return out;
}

const THEME_STORAGE_KEY = "silan.theme.v1";

export function loadThemeChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY);
    if (v === "light" || v === "dark" || v === "system") return v;
  } catch {
    // Ignore storage access failures
  }
  return "light";
}

export function applyThemeChoice(theme: ThemeChoice): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage access failures
  }
  const root = document.documentElement;
  if (theme === "dark" || theme === "light") {
    root.setAttribute("data-theme", theme);
  } else {
    root.setAttribute("data-theme", window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  }
}

export function normalizeApprovalDiffs(
  approval: SilanDockApproval | SilanDockApprovalDetail | null | undefined,
): SilanDockApproval | null {
  if (!approval) return null;
  const rawDiffs = approval.unifiedDiffs as
    | readonly ({ readonly target?: string; readonly path?: string; readonly diff: string })[]
    | undefined;
  if (!rawDiffs || rawDiffs.length === 0) return approval;
  return {
    ...approval,
    unifiedDiffs: rawDiffs.map((d): ApprovalSlipDiff => ({ path: d.path ?? d.target, diff: d.diff })),
  };
}

export interface DockContextInput {
  readonly activeNote: NoteDocument | null;
  readonly activeNoteTitle: string;
  readonly activeCanvasId: string | null;
  readonly activeCanvas: CanvasDocument | null;
  readonly activeFilePath: string | null;
  readonly fileView: ReadFileView | null;
  readonly activeSpace: Space | null;
  readonly destination: PrimaryDestination;
}

export interface DockContextValue {
  readonly label?: string;
  readonly prefix: string | null;
}

export function buildDockContext({
  activeNote,
  activeNoteTitle,
  activeCanvasId,
  activeCanvas,
  activeFilePath,
  fileView,
  activeSpace: _activeSpace,
  destination,
}: DockContextInput): DockContextValue {
  if (activeNote) {
    const displayTitle = activeNoteTitle || activeNote.title;
    return {
      label: `当前笔记 · ${displayTitle}`,
      prefix: `[当前正在查看笔记「${displayTitle}」(id: ${activeNote.id})]`,
    };
  }
  if (activeCanvasId && activeCanvas) {
    return {
      label: `当前画布 · ${activeCanvas.title}`,
      prefix: `[当前正在查看画布「${activeCanvas.title}」(id: ${activeCanvas.id})，包含 ${(activeCanvas.nodes ?? []).length} 个节点]`,
    };
  }
  if (activeFilePath && fileView) {
    const name = fileView.path.split("/").pop() ?? fileView.path;
    return { label: `本机原件 · ${name}`, prefix: `[当前正在只读浏览本机挂载原件「${fileView.path}」]` };
  }
  const destLabel: Partial<Record<PrimaryDestination, string>> = {
    today: "今天",
    artifacts: "成果",
    knowledge: "知识库",
    bots: "协作",
    "shared-spaces": "共享空间",
  };
  return { label: destLabel[destination], prefix: null };
}

export type DockAttachmentChip = NonNullable<SilanDockProps["attachments"]>[number];
export type DockSubAgentItem = NonNullable<SilanDockTurn["subAgents"]>[number];

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function inferAttachmentKindFromFile(file: File): DockAttachmentChip["kind"] {
  if (file.type.startsWith("image/")) return "image";
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".csv") || lower.endsWith(".tsv") || file.type === "text/csv") return "table";
  return "text";
}

export async function fileToAttachmentPayload(file: File): Promise<{
  readonly kind: DockAttachmentChip["kind"];
  readonly payload: RuntimeTurnAttachmentPayload;
}> {
  const lowerName = file.name.toLowerCase();
  const mime = file.type.toLowerCase();
  if (mime === "image/png" || mime === "image/jpeg" || mime === "image/webp" || mime === "image/gif") {
    const buf = await file.arrayBuffer();
    return {
      kind: "image",
      payload: { kind: "image", mimeType: mime as RuntimeAllowedImageMime, dataBase64: arrayBufferToBase64(buf), filename: file.name },
    };
  }
  if (mime === "application/pdf" || lowerName.endsWith(".pdf")) {
    const buf = await file.arrayBuffer();
    return { kind: "pdf", payload: { kind: "pdf", dataBase64: arrayBufferToBase64(buf), filename: file.name } };
  }
  if (lowerName.endsWith(".csv") || lowerName.endsWith(".tsv") || mime === "text/csv") {
    const text = await file.text();
    return {
      kind: "table",
      payload: { kind: "table", format: lowerName.endsWith(".tsv") ? "tsv" : "csv", text, filename: file.name },
    };
  }
  const text = await file.text();
  return {
    kind: "text",
    payload: {
      kind: "text",
      format: lowerName.endsWith(".md") || lowerName.endsWith(".markdown") ? "markdown" : "text",
      text,
      filename: file.name,
    },
  };
}

export function upsertDockToolStep(
  list: readonly ToolCallStepItem[] | undefined,
  callId: string,
  patch: Partial<ToolCallStepItem> & { toolName: string },
): ToolCallStepItem[] {
  const next = [...(list ?? [])];
  const idx = next.findIndex((item) => item.callId === callId);
  if (idx === -1) next.push({ callId, status: "running", ...patch });
  else next[idx] = { ...next[idx]!, ...patch };
  return next;
}

export function applyStreamEventToAssistantTurn(cur: SilanDockTurn, ev: ExtendedTurnStreamEvent): SilanDockTurn {
  if (ev.type === "meta") {
    return ev.citations && ev.citations.length > 0 ? { ...cur, citations: ev.citations } : cur;
  }
  if (ev.type === "thinking_delta") {
    return { ...cur, thinking: `${cur.thinking ?? ""}${ev.delta}`, thinkingStreaming: true };
  }
  if (ev.type === "text_delta") {
    return { ...cur, thinkingStreaming: false, content: `${cur.content}${ev.delta}` };
  }
  if (ev.type === "tool_start") {
    return { ...cur, toolCalls: upsertDockToolStep(cur.toolCalls, ev.callId, { toolName: ev.toolName, status: "running" }) };
  }
  if (ev.type === "tool_call") {
    return { ...cur, toolCalls: upsertDockToolStep(cur.toolCalls, ev.callId, { toolName: ev.toolName, arguments: ev.arguments }) };
  }
  if (ev.type === "tool_update") {
    const existing = cur.toolCalls?.find((x) => x.callId === ev.callId);
    return {
      ...cur,
      toolCalls: upsertDockToolStep(cur.toolCalls, ev.callId, {
        toolName: ev.toolName,
        outputPreview: `${existing?.outputPreview ?? ""}${ev.delta}`.slice(0, 1200),
      }),
    };
  }
  if (ev.type === "tool_end") {
    return {
      ...cur,
      toolCalls: upsertDockToolStep(cur.toolCalls, ev.callId, {
        toolName: ev.toolName,
        status: ev.status,
        durationMs: ev.durationMs,
      }),
    };
  }
  if (ev.type === "subagent_update") {
    return {
      ...cur,
      subAgents: upsertDockSubAgent(cur.subAgents, {
        id: ev.id,
        runId: ev.runId,
        agentName: ev.agentName,
        role: ev.role,
        objective: ev.objective,
        status: ev.status,
        summary: ev.summary,
        durationMs: ev.durationMs,
      }),
    };
  }
  return cur;
}

function isRealtimeCollabId(id: string): boolean {
  return id.startsWith("sub_") || id.startsWith("col_") || id.startsWith("collab_");
}

function cleanCollaboratorName(raw: string | undefined): string {
  const cleaned = (raw ?? "")
    .replace(/\[(?:sub_[A-Za-z0-9_-]+|col_[A-Za-z0-9_-]+|S2|internal|subagent)\]/gi, "")
    .replace(/子智能体协作者|异步子代理|子智能体/g, "协作者")
    .trim();
  return cleaned || "协作者";
}

export function upsertDockSubAgent(
  list: readonly DockSubAgentItem[] | undefined,
  item: DockSubAgentItem,
): DockSubAgentItem[] {
  const next = [...(list ?? [])];
  const normalizedItem: DockSubAgentItem = { ...item, agentName: cleanCollaboratorName(item.agentName) };

  let idx = next.findIndex(
    (x) =>
      x.id === normalizedItem.id ||
      Boolean(normalizedItem.runId && (x.id === normalizedItem.runId || x.runId === normalizedItem.runId)) ||
      Boolean(x.runId && x.runId === normalizedItem.id),
  );

  if (idx === -1 && next.length > 0) {
    const incomingIsCollab = isRealtimeCollabId(normalizedItem.id);
    idx = next.findIndex((x) => {
      const existingIsCollab = isRealtimeCollabId(x.id);
      if (incomingIsCollab === existingIsCollab) return false;
      if (x.runId && normalizedItem.runId && x.runId !== normalizedItem.runId) return false;
      if (x.agentName === normalizedItem.agentName) return true;
      return next.length === 1 && (x.agentName === "协作者" || normalizedItem.agentName === "协作者");
    });
  }

  if (idx === -1) {
    next.push(normalizedItem);
    return next;
  }

  const prev = next[idx]!;
  const mergedStatus: DockSubAgentItem["status"] =
    prev.status === "done" && normalizedItem.status === "error" && Boolean(prev.summary)
      ? "done"
      : normalizedItem.status === "done"
        ? "done"
        : prev.status === "done" && normalizedItem.status === "running"
          ? "done"
          : normalizedItem.status;

  next[idx] = {
    ...prev,
    ...normalizedItem,
    id: prev.id,
    runId: normalizedItem.runId ?? prev.runId,
    agentName: normalizedItem.agentName !== "协作者" ? normalizedItem.agentName : prev.agentName,
    objective:
      normalizedItem.objective &&
      normalizedItem.objective !== "执行协作任务" &&
      normalizedItem.objective !== "执行多方协作任务"
        ? normalizedItem.objective
        : prev.objective,
    status: mergedStatus,
    summary: normalizedItem.summary ?? prev.summary,
    durationMs: normalizedItem.durationMs ?? prev.durationMs,
  };
  return next;
}

export function parseRealtimeCollaborationSubAgent(ev: DaemonEvent): DockSubAgentItem | null {
  if (!ev.type.startsWith("collaboration.")) return null;
  const payload = ev.payload && typeof ev.payload === "object" ? (ev.payload as Record<string, unknown>) : {};
  const runId =
    pickStr(payload, "runId", "subtaskId", "collaborationId") ??
    (typeof ev.entityId === "string" && ev.entityId.trim() ? ev.entityId.trim() : undefined);
  const id = runId || `collab_${ev.cursor}`;
  const status: DockSubAgentItem["status"] =
    ev.type === "collaboration.completed"
      ? "done"
      : ev.type === "collaboration.stalled" ||
          ev.type === "collaboration.cancelled" ||
          ev.type === "collaboration.revoked" ||
          ev.type === "collaboration.evidence_rejected"
        ? "error"
        : "running";
  return {
    id,
    ...(runId ? { runId } : {}),
    agentName: cleanCollaboratorName(pickStr(payload, "botName", "agentName") ?? "协作者"),
    role: typeof payload.role === "string" ? payload.role : undefined,
    objective: pickStr(payload, "objective", "goal", "topic") ?? "执行协作任务",
    status,
    summary: pickStr(payload, "summary", "outcomeSummary"),
  };
}

export function buildTurnExecutionReceipt(
  res: TurnExecutionResult,
  fallbackSpaceId?: string,
): SilanDockReceipt | null {
  const seedArtifacts: SilanDockReceiptArtifact[] = (res.touchedArtifacts ?? []).map((art) => {
    const resolvedSpaceId = art.spaceId ?? (art.kind !== "bot" ? fallbackSpaceId : undefined);
    return {
      id: art.id,
      kind: art.kind,
      title: art.title,
      ...(resolvedSpaceId ? { spaceId: resolvedSpaceId } : {}),
    };
  });

  const artifacts = resolveTurnArtifactChips({
    seedArtifacts,
    toolCalls: res.toolCalls,
    modifiedNoteIds: res.modifiedNoteIds,
    fallbackSpaceId,
  });

  if (artifacts.length > 0) {
    const first = artifacts[0]!;
    return {
      id: res.batchId ?? `rcpt_${Date.now().toString(36)}`,
      status: "done",
      headline: `已更新 ${artifacts.length} 份内容`,
      detail: "已保存至本机。",
      artifactId: first.id,
      artifactKind: first.kind,
      artifactSpaceId: first.spaceId,
      artifactLabel: !isGenericArtifactTitle(first.title) ? first.title : "打开",
      artifacts,
      undoable: Boolean(res.batchId),
    };
  }
  if (res.isLocalFallback) {
    return { id: `rcpt_${Date.now().toString(36)}`, status: "unknown", headline: "仅整理了本机上下文", detail: "未配置云端模型密钥，原稿未被修改。" };
  }
  if (res.status === "waiting") {
    return { id: `rcpt_${Date.now().toString(36)}`, status: "done", headline: "等待你确认后继续", detail: "确认前不会写入磁盘或外发。" };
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

  const resumeArtifacts = (res.touchedNotes ?? []).map((n) => {
    const rec = n as unknown as { readonly noteId: string; readonly title?: string; readonly spaceId?: string };
    const title = typeof rec.title === "string" && !isGenericArtifactTitle(rec.title) ? rec.title.trim() : "笔记";
    return {
      id: rec.noteId,
      kind: "note" as const,
      title,
      ...(rec.spaceId ?? fallbackSpaceId ? { spaceId: rec.spaceId ?? fallbackSpaceId } : {}),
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
          detail: res.twoLineReceipt?.remainingLine ?? "动作已提交并刷新原稿。",
          artifactId: first?.id,
          artifactKind: first?.kind,
          artifactSpaceId: first?.spaceId,
          artifactLabel: first ? (!isGenericArtifactTitle(first.title) ? first.title : "打开") : undefined,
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
            detail: res.twoLineReceipt?.actionLine ?? "动作已派发但尚未核实最终结果，未自动重放。",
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
