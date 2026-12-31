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
  SilanDockTurn,
  ToolCallStepItem,
} from "@silan/ui/ai";
import {
  deriveSubAgentFromToolStep,
  stripRawToolJsonFromProse,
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

function inferGrantHorizon(
  term: NonNullable<S2FiberDetail["grantProposal"]>["term"],
): ApprovalGrantHorizon {
  if (term.kind === "until_revoked") return "until_revoked";
  const remainingHours = (term.expiresAtMs - Date.now()) / 3_600_000;
  return remainingHours <= 36 ? "24h" : "7d";
}

function readCandidateScope(
  candidate: S2FiberDetail["entrustmentScopeCandidate"],
): { readonly mountRoot: string; readonly digest: string } | null {
  if (!candidate || typeof candidate !== "object") return null;
  const mountRoot =
    typeof candidate.canonicalMountRoot === "string" ? candidate.canonicalMountRoot.trim() : "";
  const digest =
    typeof candidate.scopeDigestSha256 === "string" ? candidate.scopeDigestSha256.trim() : "";
  if (!mountRoot || !digest) return null;
  return { mountRoot, digest };
}

function buildUiGrantProposal(detail: S2FiberDetail): ApprovalGrantProposal | undefined {
  if (detail.approvalHorizon?.kind === "irreversible_immediate" || detail.kind === "mcp_effect") {
    return undefined;
  }

  const mappedPresets: ApprovalGrantHorizon[] = [];
  if (detail.allowInPlaceTermOverride && detail.allowedTermOverridePresets?.length) {
    for (const rawPreset of detail.allowedTermOverridePresets) {
      const mapped = mapBackendPresetToHorizon(rawPreset);
      if (mapped && !mappedPresets.includes(mapped)) mappedPresets.push(mapped);
    }
  }

  if (detail.grantProposal) {
    const defaultHorizon = inferGrantHorizon(detail.grantProposal.term);
    let allowedPresets: ApprovalGrantHorizon[];
    if (mappedPresets.length > 0) {
      allowedPresets = mappedPresets.includes(defaultHorizon)
        ? mappedPresets
        : [...mappedPresets, defaultHorizon];
    } else {
      allowedPresets =
        detail.explicitOnceEligible === false
          ? [defaultHorizon]
          : ["once", defaultHorizon];
    }
    return {
      scopeLabel: detail.grantProposal.canonicalMountRoot,
      description: "允许 Silan 对此挂载目录执行可逆批量文件改稿，随时可在权限面板撤销。",
      defaultHorizon,
      allowedPresets,
    };
  }

  const candidate = detail.allowInPlaceTermOverride
    ? readCandidateScope(detail.entrustmentScopeCandidate)
    : null;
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
    return {
      mode: "revoke",
      proposalDigestSha256: approval.grantRevokeProposal.proposalDigestSha256,
    };
  }

  if (!decision) return undefined;

  const rawProposal = approval.rawGrantProposal;
  const candidate = readCandidateScope(approval.entrustmentScopeCandidate);

  if (decision.mode === "once") {
    if (!rawProposal) return undefined;
    return {
      mode: "once",
      proposalDigestSha256: rawProposal.proposalDigestSha256,
    };
  }

  const allowedPresets = approval.allowedTermOverridePresets;
  const hasPreset = (preset: WorkspaceGrantEntrustOverridePreset): boolean =>
    Boolean(allowedPresets && allowedPresets.includes(preset));

  const buildOverride = (): {
    readonly overrideTerm:
      | { readonly kind: "until_revoked" }
      | { readonly kind: "finite"; readonly expiresAtMs: number };
    readonly selectedPreset?: WorkspaceGrantEntrustOverridePreset;
  } => {
    if (decision.horizon === "until_revoked") {
      return {
        overrideTerm: { kind: "until_revoked" },
        ...(hasPreset("until_revoked") ? { selectedPreset: "until_revoked" } : {}),
      };
    }
    const durationMs = decision.horizon === "24h" ? 24 * 3_600_000 : 7 * 24 * 3_600_000;
    const preset: WorkspaceGrantEntrustOverridePreset =
      decision.horizon === "24h" ? "today" : "7d";
    return {
      overrideTerm: { kind: "finite", expiresAtMs: Date.now() + durationMs },
      ...(hasPreset(preset) ? { selectedPreset: preset } : {}),
    };
  };

  if (rawProposal) {
    const proposedHorizon = inferGrantHorizon(rawProposal.term);
    const sameAsProposal =
      (decision.horizon === "until_revoked" && rawProposal.term.kind === "until_revoked") ||
      (approval.allowInPlaceTermOverride !== true) ||
      decision.horizon === proposedHorizon;

    if (sameAsProposal) {
      return {
        mode: "entrust",
        proposalDigestSha256: rawProposal.proposalDigestSha256,
      };
    }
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

/**
 * Strips internal system context wrappers (`[SituationFrame ...]`, `<SituationFrame>...</SituationFrame>`,
 * `[CurrentViewContext: ...]`, and view-attachment prefixes) when hydrating persisted turns so internal
 * metadata blocks never leak into visible chat bubbles.
 */
export function stripInternalPromptFraming(raw: string): string {
  if (!raw) return "";
  let out = raw;
  out = out.replace(/^\s*<SituationFrame\b[^>]*>[\s\S]*?<\/SituationFrame>\s*/gi, "");
  out = out.replace(/^\s*\[SituationFrame\][\s\S]*?\[\/SituationFrame\]\s*/gi, "");
  out = out.replace(
    /^\s*\[(?:SituationFrame|CurrentViewContext|ViewContext|SystemContext)\b[^\n]*\n(?:[^\n]+\n)*?\n+(?=\S)/i,
    "",
  );
  out = out.replace(
    /^(?:\s*\[(?:SituationFrame|CurrentViewContext|ViewContext|SystemContext)\b[^\]]*\]\s*)+/gi,
    "",
  );
  out = out.replace(/^\s*\[当前正在(?:查看|只读浏览)[^\]]+\]\s*/g, "");
  const trimmed = out.trim();
  return trimmed.length > 0 ? trimmed : raw.trim();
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
    out.push({
      id: userId,
      renderKey: userId,
      role: "user",
      content: stripInternalPromptFraming(turn.userPrompt),
    });
    const isRecoveredTurn =
      recoveredApproval &&
      (recoveredApproval.turnId
        ? recoveredApproval.turnId === turn.id
        : idx === items.length - 1);
    const touchedNotes = turn.touchedNotes ?? [];
    const artifacts = touchedNotes.map((n) => {
      const noteRec = n as unknown as {
        readonly noteId: string;
        readonly title?: string;
        readonly spaceId?: string;
      };
      return {
        id: noteRec.noteId,
        kind: "note" as const,
        title: (typeof noteRec.title === "string" && noteRec.title.trim()) || "笔记",
        ...(typeof noteRec.spaceId === "string" && noteRec.spaceId.trim()
          ? { spaceId: noteRec.spaceId.trim() }
          : {}),
      };
    });
    const receipt: SilanDockReceipt | undefined =
      !isRecoveredTurn && artifacts.length > 0
        ? {
            id: `rcpt_${turn.id}`,
            status: "done",
            headline: `已更新 ${artifacts.length} 份内容`,
            detail: "已保存至本机。",
            artifactId: artifacts[0]!.id,
            artifactKind: "note",
            artifactSpaceId: artifacts[0]!.spaceId,
            artifactLabel: "打开",
            artifacts,
          }
        : undefined;

    let derivedSubAgents: DockSubAgentItem[] = [];
    if (ext.subAgents && ext.subAgents.length > 0) {
      for (const item of ext.subAgents) {
        derivedSubAgents = upsertDockSubAgent(derivedSubAgents, item);
      }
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
      ...(typeof ext.thinkingDurationMs === "number"
        ? { thinkingDurationMs: ext.thinkingDurationMs }
        : {}),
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
    const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    root.setAttribute("data-theme", prefersDark ? "dark" : "light");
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
  const mapped: ApprovalSlipDiff[] = rawDiffs.map((d) => ({
    path: d.path ?? d.target,
    diff: d.diff,
  }));
  return { ...approval, unifiedDiffs: mapped };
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
    return {
      label: `本机原件 · ${name}`,
      prefix: `[当前正在只读浏览本机挂载原件「${fileView.path}」]`,
    };
  }
  if (destination === "chat") {
    return {
      label: undefined,
      prefix: null,
    };
  }
  if (destination === "today") {
    return {
      label: "今天",
      prefix: null,
    };
  }
  if (destination === "artifacts") {
    return {
      label: "成果",
      prefix: null,
    };
  }
  if (destination === "knowledge") {
    return {
      label: "知识库",
      prefix: null,
    };
  }
  if (destination === "bots") {
    return {
      label: "协作",
      prefix: null,
    };
  }
  if (destination === "shared-spaces") {
    return {
      label: "共享空间",
      prefix: null,
    };
  }
  return {
    label: undefined,
    prefix: null,
  };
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
      payload: {
        kind: "image",
        mimeType: mime as RuntimeAllowedImageMime,
        dataBase64: arrayBufferToBase64(buf),
        filename: file.name,
      },
    };
  }
  if (mime === "application/pdf" || lowerName.endsWith(".pdf")) {
    const buf = await file.arrayBuffer();
    return {
      kind: "pdf",
      payload: { kind: "pdf", dataBase64: arrayBufferToBase64(buf), filename: file.name },
    };
  }
  if (lowerName.endsWith(".csv") || lowerName.endsWith(".tsv") || mime === "text/csv") {
    const text = await file.text();
    return {
      kind: "table",
      payload: {
        kind: "table",
        format: lowerName.endsWith(".tsv") ? "tsv" : "csv",
        text,
        filename: file.name,
      },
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
  const normalizedItem: DockSubAgentItem = {
    ...item,
    agentName: cleanCollaboratorName(item.agentName),
  };

  let idx = next.findIndex(
    (x) =>
      x.id === normalizedItem.id ||
      Boolean(
        normalizedItem.runId &&
          (x.id === normalizedItem.runId || x.runId === normalizedItem.runId),
      ) ||
      Boolean(x.runId && x.runId === normalizedItem.id),
  );

  // Correlate tool-call step (e.g. `call_sub_1`) with WS `collaboration.*` event (`sub_...` / `col_...`)
  // before `tool_end` reveals `runId`, preventing 2 duplicate cards for 1 collaborator run.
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
    agentName:
      normalizedItem.agentName !== "协作者" ? normalizedItem.agentName : prev.agentName,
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
  const payload =
    ev.payload && typeof ev.payload === "object" ? (ev.payload as Record<string, unknown>) : {};
  const runId =
    (typeof payload.runId === "string" && payload.runId.trim()) ||
    (typeof payload.subtaskId === "string" && payload.subtaskId.trim()) ||
    (typeof payload.collaborationId === "string" && payload.collaborationId.trim()) ||
    (typeof ev.entityId === "string" && ev.entityId.trim()) ||
    undefined;
  const id = runId || `collab_${ev.cursor}`;
  const agentName = cleanCollaboratorName(
    (typeof payload.botName === "string" && payload.botName) ||
      (typeof payload.agentName === "string" && payload.agentName) ||
      "协作者",
  );
  const objective =
    (typeof payload.objective === "string" && payload.objective) ||
    (typeof payload.goal === "string" && payload.goal) ||
    (typeof payload.topic === "string" && payload.topic) ||
    "执行协作任务";
  const status: DockSubAgentItem["status"] =
    ev.type === "collaboration.completed"
      ? "done"
      : ev.type === "collaboration.stalled" ||
          ev.type === "collaboration.cancelled" ||
          ev.type === "collaboration.revoked" ||
          ev.type === "collaboration.evidence_rejected"
        ? "error"
        : "running";
  const summary =
    (typeof payload.summary === "string" && payload.summary) ||
    (typeof payload.outcomeSummary === "string" && payload.outcomeSummary) ||
    undefined;
  return {
    id,
    ...(runId ? { runId } : {}),
    agentName,
    role: typeof payload.role === "string" ? payload.role : undefined,
    objective,
    status,
    summary,
  };
}

export function buildTurnExecutionReceipt(
  res: TurnExecutionResult,
  fallbackSpaceId?: string,
): SilanDockReceipt | null {
  const artifacts =
    res.touchedArtifacts && res.touchedArtifacts.length > 0
      ? res.touchedArtifacts.map((art) => ({
          id: art.id,
          kind: art.kind,
          title: art.title,
          ...(art.spaceId ?? fallbackSpaceId ? { spaceId: art.spaceId ?? fallbackSpaceId } : {}),
        }))
      : res.modifiedNoteIds.map((noteId) => ({
          id: noteId,
          kind: "note" as const,
          title: "笔记",
          ...(fallbackSpaceId ? { spaceId: fallbackSpaceId } : {}),
        }));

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
      artifactLabel: "打开",
      artifacts,
      undoable: Boolean(res.batchId),
    };
  }
  if (res.isLocalFallback) {
    return {
      id: `rcpt_${Date.now().toString(36)}`,
      status: "unknown",
      headline: "仅整理了本机上下文",
      detail: "未配置云端模型密钥，原稿未被修改。",
    };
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
  // Pure chat reply with 0 created/modified artifacts -> render ZERO gray disclaimer receipt box!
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
    const rec = n as unknown as {
      readonly noteId: string;
      readonly title?: string;
      readonly spaceId?: string;
    };
    return {
      id: rec.noteId,
      kind: "note" as const,
      title: (typeof rec.title === "string" && rec.title.trim()) || "笔记",
      ...(rec.spaceId ?? fallbackSpaceId ? { spaceId: rec.spaceId ?? fallbackSpaceId } : {}),
    };
  });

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
          artifactId: resumeArtifacts[0]?.id,
          artifactKind: resumeArtifacts[0]?.kind,
          artifactSpaceId: resumeArtifacts[0]?.spaceId,
          artifactLabel: resumeArtifacts[0] ? "打开" : undefined,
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
