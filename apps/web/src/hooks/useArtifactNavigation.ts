import { useCallback, useEffect, useRef } from "react";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import { persistWorkspaceRoute, type PersistedWorkspaceRoute } from "../lib/workspace-route.ts";
import { silanApi } from "../transport/api.ts";
import type { PrimaryDestination } from "../views/AppSidebar.tsx";
import type { UnifiedRightUpperTab } from "../views/UnifiedRightSidebar.tsx";
import type { CreateNotePreset } from "./useWorkspaceData.ts";

export interface UseArtifactNavigationOptions {
  readonly initialRoute: PersistedWorkspaceRoute | null;
  readonly destination: PrimaryDestination;
  readonly setDestination: (dest: PrimaryDestination) => void;
  readonly setRightUpperTab: (tab: UnifiedRightUpperTab) => void;
  readonly onEnterSplitFromChat?: () => void;
  readonly onExitSplitFromChat?: () => void;
  readonly isSplitFromChat?: boolean;
  readonly showToast: (msg: string) => void;
  readonly workspace: {
    readonly authReady: boolean;
    readonly loadingSpace: boolean;
    readonly spaces: readonly Space[];
    readonly activeSpaceId: string | null;
    readonly activeCanvasId: string | null;
    readonly spaceNotes: readonly NoteDocument[];
    readonly allNotes: readonly NoteDocument[];
    readonly spaceCanvases: readonly CanvasDocument[];
    readonly allCanvases: readonly CanvasDocument[];
    readonly clearActiveItems: () => void;
    readonly closeMountedFile: () => void;
    readonly setActiveCanvasId: (id: string | null) => void;
    readonly selectSpace: (spaceId: string) => boolean;
    readonly upsertCanvas: (canvas: CanvasDocument) => void;
    readonly openMountedFile: (filePath: string) => Promise<void>;
    readonly createSpace: (name: string) => Promise<Space>;
    readonly createNote: (preset?: CreateNotePreset) => Promise<NoteDocument | null>;
    readonly createCanvas: (spaceId?: string) => Promise<CanvasDocument | null>;
    readonly togglePinNote: (
      spaceId: string,
      noteId: string,
      nextPinned?: boolean,
    ) => Promise<NoteDocument | null>;
    readonly forgetSpace: (spaceId: string) => Promise<void>;
  };
  readonly editor: {
    readonly note: NoteDocument | null;
    readonly openNote: (note: NoteDocument) => Promise<void>;
    readonly closeNote: () => void;
    readonly refreshActive: (noteIds: readonly string[]) => Promise<void>;
  };
}

export function useArtifactNavigation({
  initialRoute,
  destination,
  setDestination,
  setRightUpperTab,
  onEnterSplitFromChat,
  onExitSplitFromChat,
  isSplitFromChat = false,
  showToast,
  workspace,
  editor,
}: UseArtifactNavigationOptions) {
  const initialRouteRef = useRef(initialRoute);
  const routeRestoredRef = useRef(false);

  const openNote = useCallback(
    async (note: NoteDocument) => {
      workspace.clearActiveItems();
      setRightUpperTab("context");
      await editor.openNote(note);
    },
    [editor, setRightUpperTab, workspace],
  );

  const openNoteById = useCallback(
    (noteId: string, targetSpaceId?: string) => {
      const found =
        workspace.spaceNotes.find((n) => n.id === noteId) ??
        workspace.allNotes.find((n) => n.id === noteId);
      if (found) {
        if (
          found.spaceId !== workspace.activeSpaceId &&
          workspace.spaces.some((s) => s.id === found.spaceId)
        ) {
          workspace.selectSpace(found.spaceId);
        }
        void openNote(found);
        return;
      }
      const candidateSpaces = [
        ...new Set(
          [targetSpaceId, workspace.activeSpaceId, "personal"].filter(
            (s): s is string => typeof s === "string" && s.trim().length > 0,
          ),
        ),
      ];
      void (async () => {
        for (const spId of candidateSpaces) {
          try {
            const res = await silanApi.getNote(spId, noteId);
            if (
              res.note.spaceId !== workspace.activeSpaceId &&
              workspace.spaces.some((s) => s.id === res.note.spaceId)
            ) {
              workspace.selectSpace(res.note.spaceId);
            }
            await openNote(res.note);
            return;
          } catch {
            // Try next space fallback
          }
        }
        showToast("未找到该笔记");
      })();
    },
    [openNote, showToast, workspace],
  );

  const openCanvas = useCallback(
    (canvas: CanvasDocument) => {
      editor.closeNote();
      workspace.closeMountedFile();
      setRightUpperTab("context");
      workspace.setActiveCanvasId(canvas.id);
    },
    [editor, setRightUpperTab, workspace],
  );

  const openCanvasById = useCallback(
    (canvasId: string, targetSpaceId?: string) => {
      const found =
        workspace.spaceCanvases.find((c) => c.id === canvasId) ??
        workspace.allCanvases.find((c) => c.id === canvasId);
      if (found) {
        if (
          found.spaceId !== workspace.activeSpaceId &&
          workspace.spaces.some((s) => s.id === found.spaceId)
        ) {
          workspace.selectSpace(found.spaceId);
        }
        openCanvas(found);
        return;
      }
      const candidateSpaces = [
        ...new Set(
          [targetSpaceId, workspace.activeSpaceId, "personal"].filter(
            (s): s is string => typeof s === "string" && s.trim().length > 0,
          ),
        ),
      ];
      void (async () => {
        for (const spId of candidateSpaces) {
          try {
            const res = await silanApi.getCanvas(spId, canvasId);
            workspace.upsertCanvas(res.canvas);
            if (
              res.canvas.spaceId !== workspace.activeSpaceId &&
              workspace.spaces.some((s) => s.id === res.canvas.spaceId)
            ) {
              workspace.selectSpace(res.canvas.spaceId);
            }
            openCanvas(res.canvas);
            return;
          } catch {
            // Try next space fallback
          }
        }
        showToast("未找到该画布");
      })();
    },
    [openCanvas, showToast, workspace],
  );

  const handleOpenArtifact = useCallback(
    (artifactId: string, kind?: "note" | "canvas" | "bot", spaceId?: string) => {
      if (kind === "bot") {
        onExitSplitFromChat?.();
        setDestination("bots");
        return;
      }
      const inFullChat =
        (destination === "chat" && !editor.note && !workspace.activeCanvasId) || isSplitFromChat;
      if (inFullChat) {
        onEnterSplitFromChat?.();
      }
      if (kind === "canvas") {
        if (artifactId.startsWith("title:")) {
          const targetTitle = artifactId.slice("title:".length).trim();
          const matchedCanvas =
            workspace.spaceCanvases.find((c) => c.title.trim() === targetTitle) ??
            workspace.allCanvases.find((c) => c.title.trim() === targetTitle);
          if (matchedCanvas) {
            openCanvasById(matchedCanvas.id, matchedCanvas.spaceId);
            return;
          }
        }
        openCanvasById(artifactId, spaceId);
        return;
      }
      if (artifactId.startsWith("title:")) {
        const targetTitle = artifactId.slice("title:".length).trim();
        const matchedNote =
          workspace.spaceNotes.find((n) => n.title.trim() === targetTitle) ??
          workspace.allNotes.find((n) => n.title.trim() === targetTitle);
        if (matchedNote) {
          openNoteById(matchedNote.id, matchedNote.spaceId);
          return;
        }
      }
      openNoteById(artifactId, spaceId);
    },
    [
      destination,
      editor.note,
      isSplitFromChat,
      onEnterSplitFromChat,
      onExitSplitFromChat,
      openCanvasById,
      openNoteById,
      setDestination,
      workspace.activeCanvasId,
      workspace.allCanvases,
      workspace.allNotes,
      workspace.spaceCanvases,
      workspace.spaceNotes,
    ],
  );

  // Restore active Note / Canvas route once after bootstrap settles (so F5 reload reopens the Note).
  useEffect(() => {
    if (routeRestoredRef.current || !workspace.authReady || workspace.loadingSpace) return;
    routeRestoredRef.current = true;
    const init = initialRouteRef.current;
    if (!init) return;
    if (init.noteId) {
      openNoteById(init.noteId, init.spaceId ?? undefined);
    } else if (init.canvasId) {
      openCanvasById(init.canvasId, init.spaceId ?? undefined);
    }
  }, [openCanvasById, openNoteById, workspace.authReady, workspace.loadingSpace]);

  // Keep URL query & sessionStorage synchronized with active route after bootstrap settles.
  useEffect(() => {
    if (!workspace.authReady || !routeRestoredRef.current) return;
    persistWorkspaceRoute({
      destination,
      spaceId: workspace.activeSpaceId,
      noteId: editor.note?.id ?? null,
      canvasId: workspace.activeCanvasId,
    });
  }, [destination, editor.note?.id, workspace.activeCanvasId, workspace.activeSpaceId, workspace.authReady]);

  const openMountedFile = useCallback(
    async (filePath: string) => {
      editor.closeNote();
      await workspace.openMountedFile(filePath);
    },
    [editor, workspace],
  );

  const clearStudioViews = useCallback(() => {
    editor.closeNote();
    workspace.clearActiveItems();
  }, [editor, workspace]);

  const handleCreateSpace = useCallback(
    async (name: string) => {
      await workspace.createSpace(name);
      setDestination("space");
      editor.closeNote();
    },
    [editor, setDestination, workspace],
  );

  const handleSelectSpace = useCallback(
    (spaceId: string) => {
      if (!workspace.selectSpace(spaceId)) return;
      editor.closeNote();
      setDestination("space");
    },
    [editor, setDestination, workspace],
  );

  const handleCreateNote = useCallback(
    async (preset?: CreateNotePreset) => {
      const created = await workspace.createNote(preset);
      if (created) await openNote(created);
    },
    [openNote, workspace],
  );

  const handleCreateCanvas = useCallback(
    async (spaceId?: string) => {
      const created = await workspace.createCanvas(spaceId);
      if (created) openCanvas(created);
    },
    [openCanvas, workspace],
  );

  const handleTogglePinNote = useCallback(
    async (spaceId: string, noteId: string, nextPinned?: boolean) => {
      const updated = await workspace.togglePinNote(spaceId, noteId, nextPinned);
      if (updated && editor.note?.id === updated.id) await editor.refreshActive([updated.id]);
      return updated;
    },
    [editor, workspace],
  );

  const handleForgetSpace = useCallback(
    async (spaceId: string) => {
      editor.closeNote();
      await workspace.forgetSpace(spaceId);
    },
    [editor, workspace],
  );

  return {
    openNote,
    openNoteById,
    openCanvas,
    openCanvasById,
    handleOpenArtifact,
    openMountedFile,
    clearStudioViews,
    handleCreateSpace,
    handleSelectSpace,
    handleCreateNote,
    handleCreateCanvas,
    handleTogglePinNote,
    handleForgetSpace,
  };
}
