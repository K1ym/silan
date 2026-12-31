import type {
  CanvasDocument,
  ConversationTurnItem,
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
  SilanDockReceipt,
  SilanDockTurn,
} from "@silan/ui/ai";
import type { ReadFileView, S2FiberDetail } from "../transport/api.ts";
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

export function persistedTurnsToDockTurns(
  items: readonly ConversationTurnItem[],
  resolveModelLabel?: (raw?: string) => string | undefined,
  recoveredApproval?: { readonly turnId?: string; readonly approval: SilanDockApprovalDetail } | null,
): SilanDockTurn[] {
  const out: SilanDockTurn[] = [];
  items.forEach((turn, idx) => {
    out.push({
      id: `${turn.id}:user`,
      role: "user",
      content: turn.userPrompt,
    });
    const isRecoveredTurn =
      recoveredApproval &&
      (recoveredApproval.turnId
        ? recoveredApproval.turnId === turn.id
        : idx === items.length - 1);
    const touchedIds = (turn.touchedNotes ?? []).map((n) => n.noteId);
    const receipt: SilanDockReceipt | undefined =
      !isRecoveredTurn && touchedIds.length > 0
        ? {
            id: `rcpt_${turn.id}`,
            status: "done",
            headline: `已更新 ${touchedIds.length} 份成果`,
            detail: "已保存至本机。",
            artifactId: touchedIds[0],
            artifactLabel: "打开原稿",
          }
        : undefined;

    out.push({
      id: turn.id,
      role: "assistant",
      content: turn.assistantReply,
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
  activeSpace,
  destination,
}: DockContextInput): DockContextValue {
  if (activeNote) {
    const displayTitle = activeNoteTitle || activeNote.title;
    return {
      label: `当前笔记 · ${displayTitle}`,
      prefix: `[当前正在查看动态笔记「${displayTitle}」(id: ${activeNote.id})]`,
    };
  }
  if (activeCanvasId && activeCanvas) {
    return {
      label: `当前画布 · ${activeCanvas.title}`,
      prefix: `[当前正在查看无边画布「${activeCanvas.title}」(id: ${activeCanvas.id})，包含 ${(activeCanvas.nodes ?? []).length} 个节点]`,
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
      label: activeSpace ? `空间 · ${activeSpace.name}` : undefined,
      prefix: activeSpace ? `[当前所在空间「${activeSpace.name}」]` : null,
    };
  }
  if (destination === "today") {
    return {
      label: "今天",
      prefix: "[当前正在查看「今天」日历与双向跟进]",
    };
  }
  if (destination === "artifacts") {
    return {
      label: "成果",
      prefix: "[当前正在查看跨空间「成果」库]",
    };
  }
  if (destination === "knowledge") {
    return {
      label: "知识库",
      prefix: "[当前正在查看「知识库」个人总空间]",
    };
  }
  if (destination === "bots") {
    return {
      label: "协作者",
      prefix: "[当前正在查看具名协作者]",
    };
  }
  if (destination === "shared-spaces") {
    return {
      label: "共享空间",
      prefix: "[当前正在查看端到端加密共享空间]",
    };
  }
  return {
    label: activeSpace ? `空间 · ${activeSpace.name}` : undefined,
    prefix: activeSpace ? `[当前所在空间「${activeSpace.name}」]` : null,
  };
}
