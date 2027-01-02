import { useCallback, useEffect, useMemo, useState } from "react";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import type { CommandPaletteItem } from "@silan/ui/components";
import type { useSilanDock } from "../hooks/useSilanDock.ts";
import { buildCommandPaletteItems } from "../lib/command-palette.ts";
import { silanApi, type GlobalSearchHit } from "../transport/api.ts";
import type { PrimaryDestination } from "./AppSidebar.tsx";
import type { KnowledgeTab } from "./KnowledgeSpaceView.tsx";
import type { SettingsTab } from "./SettingsDialogView.tsx";
import type { SpaceDrawerKind } from "./SpaceGovernanceDrawers.tsx";
import type { TodayTab } from "./TodayView.tsx";

export interface UseShellCommandPaletteOptions {
  readonly activeSpace: Space | null;
  readonly spaces: readonly Space[];
  readonly allNotes: readonly NoteDocument[];
  readonly allCanvases: readonly CanvasDocument[];
  readonly labMode: boolean;
  readonly dock: ReturnType<typeof useSilanDock>;
  readonly onToggleSidebarCollapsed: () => void;
  readonly onToggleFeedbackOpen: () => void;
  readonly onClearSplitFromChat: () => void;
  readonly onClearStudioViews: () => void;
  readonly onSetDestination: (dest: PrimaryDestination) => void;
  readonly onSetArtifactsSpaceId: (spaceId: string | null) => void;
  readonly onSetTodayInitialTab: (tab: TodayTab) => void;
  readonly onSetKnowledgeInitialTab: (tab: KnowledgeTab) => void;
  readonly onSelectSpace: (spaceId: string) => void;
  readonly onCreateNote: () => void;
  readonly onCreateCanvas: () => void;
  readonly onOpenQuickCapture: () => void;
  readonly onOpenSpaceGovernance: (drawer: SpaceDrawerKind) => void;
  readonly onOpenSettings: (tab: SettingsTab) => void;
  readonly onOpenNote: (note: NoteDocument) => void;
  readonly onOpenNoteById: (noteId: string, spaceId?: string) => void;
  readonly onOpenCanvas: (canvas: CanvasDocument) => void;
  readonly showToast: (msg: string) => void;
}

export function useShellCommandPalette({
  activeSpace,
  spaces,
  allNotes,
  allCanvases,
  labMode,
  dock,
  onToggleSidebarCollapsed,
  onToggleFeedbackOpen,
  onClearSplitFromChat,
  onClearStudioViews,
  onSetDestination,
  onSetArtifactsSpaceId,
  onSetTodayInitialTab,
  onSetKnowledgeInitialTab,
  onSelectSpace,
  onCreateNote,
  onCreateCanvas,
  onOpenQuickCapture,
  onOpenSpaceGovernance,
  onOpenSettings,
  onOpenNote,
  onOpenNoteById,
  onOpenCanvas,
  showToast,
}: UseShellCommandPaletteOptions) {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [searchHits, setSearchHits] = useState<GlobalSearchHit[]>([]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        onToggleFeedbackOpen();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        dock.setMode(dock.mode === "pill" ? "sheet" : "pill");
      } else if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        onToggleSidebarCollapsed();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dock, onToggleFeedbackOpen, onToggleSidebarCollapsed]);

  const handlePaletteQueryChange = useCallback((q: string) => {
    setPaletteQuery(q);
    if (!q.trim()) {
      setSearchHits([]);
      return;
    }
    void silanApi
      .globalSearch(q, { allowCrossSpace: true, discloseCrossSpace: true })
      .then(setSearchHits)
      .catch(() => setSearchHits([]));
  }, []);

  const paletteItems = useMemo<CommandPaletteItem[]>(
    () =>
      buildCommandPaletteItems({
        activeSpace,
        spaces,
        allNotes,
        allCanvases,
        searchHits,
        query: paletteQuery,
        labMode,
        onSelectSpace: (id) => {
          onClearSplitFromChat();
          onSelectSpace(id);
        },
        onCreateNote,
        onCreateCanvas,
        onOpenQuickCapture,
        onOpenArtifacts: () => {
          onClearStudioViews();
          onClearSplitFromChat();
          onSetArtifactsSpaceId(null);
          onSetDestination("artifacts");
        },
        onOpenChat: () => {
          onClearStudioViews();
          onClearSplitFromChat();
          onSetDestination("chat");
        },
        onOpenBots: () => {
          onClearStudioViews();
          onClearSplitFromChat();
          onSetDestination("bots");
        },
        onSummonSilan: () => dock.setMode("sheet"),
        onOpenConversationHistory: () => {
          onClearStudioViews();
          onClearSplitFromChat();
          onSetDestination("chat");
        },
        onOpenSpaceCognition: () => onOpenSpaceGovernance("cognition"),
        onOpenSpaceAuthority: () => onOpenSpaceGovernance("authority"),
        onOpenSpaceAutomation: () => onOpenSpaceGovernance("automation"),
        onOpenConnectorsMcp: () => onOpenSettings("connectors"),
        onOpenSharedSpaces: () => {
          onClearStudioViews();
          onClearSplitFromChat();
          onSetDestination("shared-spaces");
        },
        onOpenSettings: () => onOpenSettings("models"),
        onOpenNote,
        onOpenNoteById,
        onOpenCanvas,
        onOpenToday: () => {
          onClearStudioViews();
          onClearSplitFromChat();
          onSetTodayInitialTab("calendar");
          onSetDestination("today");
        },
        onOpenCommitment: () => {
          onClearStudioViews();
          onClearSplitFromChat();
          onSetTodayInitialTab("followups");
          onSetDestination("today");
        },
        onOpenMemory: () => {
          onClearStudioViews();
          onClearSplitFromChat();
          onSetKnowledgeInitialTab("memory");
          onSetDestination("knowledge");
        },
        onOpenDeliberation: (hit) => {
          onClearStudioViews();
          onClearSplitFromChat();
          if (hit.spaceId && spaces.some((s) => s.id === hit.spaceId)) {
            onSelectSpace(hit.spaceId);
            showToast(`已定位决策推演「${hit.title}」所在空间`);
          } else {
            onSetKnowledgeInitialTab("memory");
            onSetDestination("knowledge");
          }
        },
        onOpenKnowledge: () => {
          onClearStudioViews();
          onClearSplitFromChat();
          onSetKnowledgeInitialTab("wiki");
          onSetDestination("knowledge");
        },
      }),
    [
      activeSpace,
      allCanvases,
      allNotes,
      dock,
      labMode,
      onClearSplitFromChat,
      onClearStudioViews,
      onCreateCanvas,
      onCreateNote,
      onOpenCanvas,
      onOpenNote,
      onOpenNoteById,
      onOpenQuickCapture,
      onOpenSettings,
      onOpenSpaceGovernance,
      onSelectSpace,
      onSetArtifactsSpaceId,
      onSetDestination,
      onSetKnowledgeInitialTab,
      onSetTodayInitialTab,
      paletteQuery,
      searchHits,
      showToast,
      spaces,
    ],
  );

  return {
    paletteOpen,
    setPaletteOpen,
    paletteItems,
    handlePaletteQueryChange,
  };
}
