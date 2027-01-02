import { useCallback, useEffect, useRef, useState } from "react";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import {
  buildWorkspaceRouteKey,
  persistWorkspaceRoute,
  type PersistedWorkspaceRoute,
} from "../lib/workspace-route.ts";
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
    readonly activeFilePath: string | null;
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
  const [initialBootSettled, setInitialBootSettled] = useState(false);
  const initialNormalizedRef = useRef(false);
  const popstateApplyingDepthRef = useRef(0);
  const lastCommittedKeyRef = useRef<string | null>(null);

  const openNote = useCallback(
    async (note: NoteDocument) => {
      workspace.clearActiveItems();
      setRightUpperTab("context");
      await editor.openNote(note);
    },
    [editor, setRightUpperTab, workspace],
  );

  const openNoteByIdAsync = useCallback(
    async (noteId: string, targetSpaceId?: string): Promise<void> => {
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
        await openNote(found);
        return;
      }
      const candidateSpaces = [
        ...new Set(
          [targetSpaceId, workspace.activeSpaceId, "personal"].filter(
            (s): s is string => typeof s === "string" && s.trim().length > 0,
          ),
        ),
      ];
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
    },
    [openNote, showToast, workspace],
  );

  const openNoteById = useCallback(
    (noteId: string, targetSpaceId?: string) => {
      void openNoteByIdAsync(noteId, targetSpaceId);
    },
    [openNoteByIdAsync],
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

  const openCanvasByIdAsync = useCallback(
    async (canvasId: string, targetSpaceId?: string): Promise<void> => {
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
    },
    [openCanvas, showToast, workspace],
  );

  const openCanvasById = useCallback(
    (canvasId: string, targetSpaceId?: string) => {
      void openCanvasByIdAsync(canvasId, targetSpaceId);
    },
    [openCanvasByIdAsync],
  );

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

  // Restore active Note / Canvas / File route once after bootstrap settles (so F5 reload reopens the Note).
  useEffect(() => {
    if (routeRestoredRef.current || !workspace.authReady || workspace.loadingSpace) return;
    routeRestoredRef.current = true;
    const init = initialRouteRef.current;
    if (!init || (!init.noteId && !init.canvasId && !init.filePath)) {
      setInitialBootSettled(true);
      return;
    }
    void (async () => {
      try {
        if (init.noteId) {
          await openNoteByIdAsync(init.noteId, init.spaceId ?? undefined);
        } else if (init.canvasId) {
          await openCanvasByIdAsync(init.canvasId, init.spaceId ?? undefined);
        } else if (init.filePath) {
          await openMountedFile(init.filePath);
        }
      } finally {
        setInitialBootSettled(true);
      }
    })();
  }, [
    openCanvasByIdAsync,
    openMountedFile,
    openNoteByIdAsync,
    workspace.authReady,
    workspace.loadingSpace,
  ]);

  // Synchronize URL & browser history (replaceState on initial boot, pushState on distinct navigations, suppressed during popstate).
  useEffect(() => {
    if (!workspace.authReady || !initialBootSettled) return;
    if (popstateApplyingDepthRef.current > 0) return;

    const nextRoute: PersistedWorkspaceRoute = {
      destination,
      spaceId: workspace.activeSpaceId,
      noteId: editor.note?.id ?? null,
      canvasId: workspace.activeCanvasId,
      filePath: workspace.activeFilePath,
    };
    const nextKey = buildWorkspaceRouteKey(nextRoute);

    if (!initialNormalizedRef.current) {
      initialNormalizedRef.current = true;
      lastCommittedKeyRef.current = nextKey;
      persistWorkspaceRoute(nextRoute, { replace: true });
      return;
    }

    if (lastCommittedKeyRef.current === nextKey) return;
    lastCommittedKeyRef.current = nextKey;
    persistWorkspaceRoute(nextRoute, { replace: false });
  }, [
    destination,
    editor.note?.id,
    initialBootSettled,
    workspace.activeCanvasId,
    workspace.activeFilePath,
    workspace.activeSpaceId,
    workspace.authReady,
  ]);

  const restoreRouteFromPopstate = useCallback(
    async (route: PersistedWorkspaceRoute) => {
      popstateApplyingDepthRef.current += 1;
      const targetDest = route.destination ?? "space";
      lastCommittedKeyRef.current = buildWorkspaceRouteKey({
        destination: targetDest,
        spaceId: route.spaceId ?? workspace.activeSpaceId,
        noteId: route.noteId ?? null,
        canvasId: route.canvasId ?? null,
        filePath: route.filePath ?? null,
      });
      try {
        setDestination(targetDest);
        if (
          route.spaceId &&
          route.spaceId !== workspace.activeSpaceId &&
          workspace.spaces.some((s) => s.id === route.spaceId)
        ) {
          workspace.selectSpace(route.spaceId);
        }
        if (route.noteId) {
          await openNoteByIdAsync(route.noteId, route.spaceId ?? undefined);
        } else if (route.canvasId) {
          await openCanvasByIdAsync(route.canvasId, route.spaceId ?? undefined);
        } else if (route.filePath) {
          await openMountedFile(route.filePath);
        } else {
          onExitSplitFromChat?.();
          clearStudioViews();
        }
      } finally {
        await Promise.resolve();
        popstateApplyingDepthRef.current = Math.max(0, popstateApplyingDepthRef.current - 1);
      }
    },
    [
      clearStudioViews,
      onExitSplitFromChat,
      openCanvasByIdAsync,
      openMountedFile,
      openNoteByIdAsync,
      setDestination,
      workspace,
    ],
  );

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
    restoreRouteFromPopstate,
    handleCreateSpace,
    handleSelectSpace,
    handleCreateNote,
    handleCreateCanvas,
    handleTogglePinNote,
    handleForgetSpace,
  };
}
