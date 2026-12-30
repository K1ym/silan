import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import type { ApprovalSlipDiff, SilanDockApproval } from "@silan/ui/ai";
import type { SilanDockApprovalDetail } from "../hooks/useSilanDock.ts";
import type { ReadFileView } from "../transport/api.ts";
import type { PrimaryDestination } from "../views/AppSidebar.tsx";
import type { ThemeChoice } from "../views/SettingsDialogView.tsx";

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
  if (destination === "knowledge") {
    return {
      label: "知识库",
      prefix: "[当前正在查看「知识库」个人总空间]",
    };
  }
  if (destination === "bots") {
    return {
      label: "Bot 协作者",
      prefix: "[当前正在查看具名协作者（Bot）]",
    };
  }
  return {
    label: activeSpace ? `空间 · ${activeSpace.name}` : undefined,
    prefix: activeSpace ? `[当前所在空间「${activeSpace.name}」]` : null,
  };
}
