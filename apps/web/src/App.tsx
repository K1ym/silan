import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import {
  CommandPalette,
  Icon,
  SilanDock,
  type CommandPaletteItem,
} from "@silan/ui";
import { usePaperEditor } from "./hooks/usePaperEditor.ts";
import { useSilanDock } from "./hooks/useSilanDock.ts";
import { buildCommandPaletteItems } from "./lib/command-palette.ts";
import {
  DaemonApiError,
  silanApi,
  type BotItem,
  type CommitmentItem,
  type GlobalSearchHit,
  type ReadFileView,
  type SpaceActivityViewModel,
  type SpaceContentsView,
  type TodayWidgetItem,
} from "./transport/api.ts";
import { AppSidebar, type PrimaryDestination } from "./views/AppSidebar.tsx";
import { BotsView } from "./views/BotsView.tsx";
import { FilePreviewView } from "./views/FilePreviewView.tsx";
import { KnowledgeSpaceView } from "./views/KnowledgeSpaceView.tsx";
import { MobileBottomNav } from "./views/MobileBottomNav.tsx";
import { MobileHomeView } from "./views/MobileHomeView.tsx";
import { PaperStudioView } from "./views/PaperStudioView.tsx";
import { RightRailHostProvider } from "./views/RightRailPortal.tsx";
import { SettingsDialogView, type ThemeChoice } from "./views/SettingsDialogView.tsx";
import { SpaceHomeView } from "./views/SpaceHomeView.tsx";
import { TodayView } from "./views/TodayView.tsx";
import { FirstSpaceOnboarding, WelcomeView } from "./views/WelcomeView.tsx";

const LazyCanvasWorkspaceView = lazy(() =>
  import("./views/CanvasWorkspaceView.tsx").then((m) => ({ default: m.CanvasWorkspaceView })),
);

const THEME_STORAGE_KEY = "silan.theme.v1";

function loadThemeChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY);
    if (v === "light" || v === "dark" || v === "system") return v;
  } catch {
    // Ignore
  }
  return "light";
}

export function App() {
  const [booting, setBooting] = useState(true);
  const [needsAuth, setNeedsAuth] = useState(false);
  const [sessionAuthenticated, setSessionAuthenticated] = useState(false);
  const [theme, setTheme] = useState<ThemeChoice>(loadThemeChoice);

  const [spaces, setSpaces] = useState<Space[]>([]);
  const [activeSpaceId, setActiveSpaceId] = useState<string | null>(null);
  const [spaceNotes, setSpaceNotes] = useState<NoteDocument[]>([]);
  const [spaceCanvases, setSpaceCanvases] = useState<CanvasDocument[]>([]);
  const [allNotes, setAllNotes] = useState<NoteDocument[]>([]);
  const [allCanvases, setAllCanvases] = useState<CanvasDocument[]>([]);
  const [spaceContents, setSpaceContents] = useState<SpaceContentsView | null>(null);
  const [spaceActivity, setSpaceActivity] = useState<SpaceActivityViewModel | null>(null);
  const [commitments, setCommitments] = useState<CommitmentItem[]>([]);
  const [todayWidgets, setTodayWidgets] = useState<TodayWidgetItem[]>([]);
  const [bots, setBots] = useState<BotItem[]>([]);
  const [modelLabel, setModelLabel] = useState<string>("本机上下文");
  const [modelDisplayMap, setModelDisplayMap] = useState<Record<string, string>>({});
  const [loadingSpace, setLoadingSpace] = useState(false);

  const [destination, setDestination] = useState<PrimaryDestination>("space");
  const [returnDest, setReturnDest] = useState<PrimaryDestination>("space");
  const [mobileSpaceDrilled, setMobileSpaceDrilled] = useState(false);
  const [activeCanvasId, setActiveCanvasId] = useState<string | null>(null);
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [fileView, setFileView] = useState<ReadFileView | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [rightRailHost, setRightRailHost] = useState<HTMLDivElement | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [searchHits, setSearchHits] = useState<GlobalSearchHit[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const editor = usePaperEditor({
    onNoteSaved: useCallback((saved: NoteDocument) => {
      setSpaceNotes((prev) => prev.map((n) => (n.id === saved.id ? saved : n)));
      setAllNotes((prev) => prev.map((n) => (n.id === saved.id ? saved : n)));
    }, []),
    onNoteDeleted: useCallback((deletedId: string) => {
      setSpaceNotes((prev) => prev.filter((n) => n.id !== deletedId));
      setAllNotes((prev) => prev.filter((n) => n.id !== deletedId));
    }, []),
    onToast: showToast,
  });

  useEffect(() => {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore
    }
    const root = document.documentElement;
    if (theme === "dark" || theme === "light") {
      root.setAttribute("data-theme", theme);
    } else {
      const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      root.setAttribute("data-theme", prefersDark ? "dark" : "light");
    }
  }, [theme]);

  const refreshBots = useCallback(async () => {
    const list = await silanApi.listBots();
    setBots(list);
  }, []);

  const loadSpaceData = useCallback(async (space: Space) => {
    setLoadingSpace(true);
    try {
      const [notesRes, canvasesRes, commitmentsRes, widgetsRes] = await Promise.all([
        silanApi.listNotes(space.id).catch(() => ({ notes: [] as NoteDocument[] })),
        silanApi.listCanvases(space.id).catch(() => ({ canvases: [] as CanvasDocument[] })),
        silanApi.listCommitments().catch(() => ({ commitments: [] as CommitmentItem[] })),
        silanApi.listTodayWidgets(),
      ]);

      setSpaceNotes(notesRes.notes);
      setSpaceCanvases(canvasesRes.canvases);
      setCommitments(commitmentsRes.commitments);
      setTodayWidgets(widgetsRes);

      setAllNotes((prev) => [...notesRes.notes, ...prev.filter((n) => n.spaceId !== space.id)]);
      setAllCanvases((prev) => [...canvasesRes.canvases, ...prev.filter((c) => c.spaceId !== space.id)]);

      const [contents, activity] = await Promise.all([
        silanApi.getSpaceContents(space, notesRes.notes, canvasesRes.canvases),
        silanApi.getSpaceActivity(space.id, notesRes.notes),
      ]);
      setSpaceContents(contents);
      setSpaceActivity(activity);
    } finally {
      setLoadingSpace(false);
    }
  }, []);

  const bootstrapWorkspace = useCallback(
    async (preferredSpaceId?: string) => {
      try {
        const boot = await silanApi.getBootstrap(preferredSpaceId);
        const activeSpaces = (boot.spaces ?? []).filter((s) => s.lifecycleState !== "archived");
        setSpaces(activeSpaces);

        const chosen =
          activeSpaces.find((s) => s.id === preferredSpaceId) ??
          activeSpaces.find((s) => s.id === boot.activeSpaceSnapshot?.space.id) ??
          activeSpaces[0] ??
          null;

        setActiveSpaceId(chosen?.id ?? null);

        void Promise.all([
          silanApi.getModelSettings().catch(() => null),
          silanApi.getModelCatalog(),
          silanApi.listBots(),
        ]).then(([res, catalog, botList]) => {
          setBots(botList);
          const displayMap: Record<string, string> = {};
          for (const entry of catalog) {
            if (entry.displayName) displayMap[entry.id] = entry.displayName;
          }
          setModelDisplayMap(displayMap);
          const rawId = res?.activeDefaultModel?.modelId ?? res?.settings?.defaultModelId ?? null;
          if (!rawId) {
            setModelLabel("本机上下文");
            return;
          }
          setModelLabel(displayMap[rawId] ?? rawId);
        });

        if (chosen) {
          await loadSpaceData(chosen);
          const others = activeSpaces.filter((s) => s.id !== chosen.id).slice(0, 6);
          if (others.length > 0) {
            void Promise.all(
              others.map(async (s) => {
                const [nr, cr] = await Promise.all([
                  silanApi.listNotes(s.id).catch(() => ({ notes: [] as NoteDocument[] })),
                  silanApi.listCanvases(s.id).catch(() => ({ canvases: [] as CanvasDocument[] })),
                ]);
                return { notes: nr.notes, canvases: cr.canvases };
              }),
            ).then((results) => {
              setAllNotes((prev) => {
                const map = new Map(prev.map((n) => [n.id, n]));
                for (const n of results.flatMap((r) => r.notes)) map.set(n.id, n);
                return [...map.values()];
              });
              setAllCanvases((prev) => {
                const map = new Map(prev.map((c) => [c.id, c]));
                for (const c of results.flatMap((r) => r.canvases)) map.set(c.id, c);
                return [...map.values()];
              });
            });
          }
        } else {
          setSpaceNotes([]);
          setSpaceCanvases([]);
          setSpaceContents(null);
          setSpaceActivity(null);
        }
      } catch (err) {
        if (err instanceof DaemonApiError && err.status === 401) {
          setNeedsAuth(true);
          setSessionAuthenticated(false);
          return;
        }
        // Local fallback without blocking on transient errors
        setSpaces([]);
      }
    },
    [loadSpaceData],
  );

  // Local / already-authenticated instances enter workspace immediately;
  // Web instances (e.g. app.silan.io) without an active session show the editorial WelcomeView.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const session = await silanApi.getAuthSession().catch(() => null);
        if (cancelled) return;
        if (session && typeof session.authenticated === "boolean") {
          if (!session.authenticated) {
            setNeedsAuth(true);
            setSessionAuthenticated(false);
            return;
          }
          setSessionAuthenticated(true);
          setNeedsAuth(false);
        }
        await bootstrapWorkspace();
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bootstrapWorkspace]);

  const activeSpace = useMemo(
    () => spaces.find((s) => s.id === activeSpaceId) ?? null,
    [spaces, activeSpaceId],
  );

  const activeCanvas = useMemo(
    () =>
      spaceCanvases.find((c) => c.id === activeCanvasId) ??
      allCanvases.find((c) => c.id === activeCanvasId) ??
      null,
    [spaceCanvases, allCanvases, activeCanvasId],
  );

  const openNote = useCallback(
    async (note: NoteDocument) => {
      setActiveCanvasId(null);
      setActiveFilePath(null);
      await editor.openNote(note);
    },
    [editor],
  );

  const openNoteById = useCallback(
    (noteId: string) => {
      const found = spaceNotes.find((n) => n.id === noteId) ?? allNotes.find((n) => n.id === noteId);
      if (found) {
        void openNote(found);
      } else if (activeSpaceId) {
        void silanApi
          .getNote(activeSpaceId, noteId)
          .then((res) => void openNote(res.note))
          .catch(() => showToast("未找到该笔记"));
      }
    },
    [activeSpaceId, allNotes, openNote, showToast, spaceNotes],
  );

  const openCanvas = useCallback(
    (canvas: CanvasDocument) => {
      editor.closeNote();
      setActiveFilePath(null);
      setActiveCanvasId(canvas.id);
    },
    [editor],
  );

  const openCanvasById = useCallback(
    (canvasId: string) => {
      const found =
        spaceCanvases.find((c) => c.id === canvasId) ?? allCanvases.find((c) => c.id === canvasId);
      if (found) openCanvas(found);
    },
    [allCanvases, openCanvas, spaceCanvases],
  );

  const openMountedFile = useCallback(
    async (filePath: string) => {
      if (!activeSpaceId) return;
      editor.closeNote();
      setActiveCanvasId(null);
      setActiveFilePath(filePath);
      setFileView(null);
      setFileError(null);
      setFileLoading(true);
      try {
        const res = await silanApi.readSpaceFile(activeSpaceId, filePath);
        setFileView(res);
      } catch (err) {
        setFileError(err instanceof Error ? err.message : "无法读取该本机文件");
      } finally {
        setFileLoading(false);
      }
    },
    [activeSpaceId, editor],
  );

  const handleCreateSpace = async (name: string) => {
    const res = await silanApi.createSpace({ name });
    await bootstrapWorkspace(res.space.id);
    setDestination("space");
    editor.closeNote();
    setActiveCanvasId(null);
    setActiveFilePath(null);
    showToast(`已创建空间「${res.space.name}」`);
  };

  const handleSelectSpace = (spaceId: string) => {
    const next = spaces.find((s) => s.id === spaceId);
    if (!next) return;
    setActiveSpaceId(spaceId);
    editor.closeNote();
    setActiveCanvasId(null);
    setActiveFilePath(null);
    setDestination("space");
    void loadSpaceData(next);
  };

  const handleCreateNote = useCallback(
    async (preset?: {
      spaceId?: string;
      title?: string;
      pageKind?: "standard" | "daily" | "wiki";
      blocks?: Array<{ kind: string; content: string; headingLevel?: number | null }>;
    }) => {
      const targetSpaceId = preset?.spaceId ?? activeSpace?.id;
      if (!targetSpaceId) {
        showToast("请先创建一个空间");
        return;
      }
      try {
        const res = await silanApi.createNote(targetSpaceId, {
          title: preset?.title ?? "未命名动态笔记",
          pageKind: preset?.pageKind,
          blocks: preset?.blocks ?? [{ kind: "paragraph", content: "" }],
        });
        if (targetSpaceId === activeSpace?.id) {
          setSpaceNotes((prev) => [res.note, ...prev]);
        }
        setAllNotes((prev) => [res.note, ...prev]);
        await openNote(res.note);
      } catch (err) {
        showToast(`新建笔记失败：${err instanceof Error ? err.message : "未知错误"}`);
      }
    },
    [activeSpace, openNote, showToast],
  );

  const handleCreateCanvas = useCallback(async () => {
    if (!activeSpace) {
      showToast("请先创建一个空间");
      return;
    }
    try {
      const res = await silanApi.createCanvas(activeSpace.id, {
        title: "未命名无边画布",
        kind: "freeform",
      });
      setSpaceCanvases((prev) => [res.canvas, ...prev]);
      setAllCanvases((prev) => [res.canvas, ...prev]);
      openCanvas(res.canvas);
    } catch (err) {
      showToast(`新建画布失败：${err instanceof Error ? err.message : "未知错误"}`);
    }
  }, [activeSpace, openCanvas, showToast]);

  const handleMountFolder = async (spaceId: string, folderPath: string) => {
    const targetSpace = spaces.find((s) => s.id === spaceId);
    if (!targetSpace) return;
    const nextFolders = [...new Set([...(targetSpace.mountedFolders ?? []), folderPath])];
    const res = await silanApi.patchSpace(spaceId, { mountedFolders: nextFolders });
    setSpaces((prev) => prev.map((s) => (s.id === spaceId ? res.space : s)));
    await loadSpaceData(res.space);
    showToast("已零拷贝挂载本机目录");
  };

  const handleForgetSpace = async (spaceId: string) => {
    await silanApi.deleteSpace(spaceId);
    editor.closeNote();
    setActiveCanvasId(null);
    setActiveFilePath(null);
    await bootstrapWorkspace();
    showToast("已彻底遗忘并销毁该空间数据");
  };

  const handleCreateCommitment = async (input: {
    title: string;
    direction: "owed_by_me" | "owed_to_me";
  }) => {
    if (!activeSpaceId) {
      showToast("请先创建一个空间");
      return;
    }
    try {
      const res = await silanApi.createCommitment({
        spaceId: activeSpaceId,
        title: input.title,
        direction: input.direction,
      });
      setCommitments((prev) => [res.commitment, ...prev]);
    } catch (err) {
      showToast(`添加失败：${err instanceof Error ? err.message : "未知错误"}`);
    }
  };

  const handleToggleCommitment = async (item: CommitmentItem) => {
    const nextStatus = item.status === "fulfilled" ? "accepted" : "fulfilled";
    try {
      const res = await silanApi.patchCommitment(item.id, { status: nextStatus });
      setCommitments((prev) => prev.map((c) => (c.id === item.id ? res.commitment : c)));
    } catch (err) {
      showToast(`状态更新失败：${err instanceof Error ? err.message : "未知错误"}`);
    }
  };

  const dockContext = useMemo(() => {
    if (editor.note) {
      const displayTitle = editor.title || editor.note.title;
      return {
        label: `当前笔记 · ${displayTitle}`,
        prefix: `[当前正在查看动态笔记「${displayTitle}」(id: ${editor.note.id})]`,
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
  }, [activeCanvas, activeCanvasId, activeFilePath, activeSpace, destination, editor.note, editor.title, fileView]);

  const handleArtifactsChanged = useCallback(
    async (modifiedNoteIds: readonly string[]) => {
      if (activeSpace) await loadSpaceData(activeSpace);
      await editor.refreshActive(modifiedNoteIds);
    },
    [activeSpace, editor, loadSpaceData],
  );

  const resolveModelLabel = useCallback(
    (raw?: string) => (raw ? modelDisplayMap[raw] ?? raw : undefined),
    [modelDisplayMap],
  );

  const dock = useSilanDock({
    activeSpaceId,
    contextLabel: dockContext.label ?? null,
    contextPromptPrefix: dockContext.prefix,
    resolveModelLabel,
    onArtifactsChanged: handleArtifactsChanged,
    onToast: showToast,
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        dock.setMode(dock.mode === "pill" ? "sheet" : "pill");
      } else if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        setSidebarCollapsed((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dock]);

  const handlePaletteQueryChange = useCallback((q: string) => {
    if (!q.trim()) {
      setSearchHits([]);
      return;
    }
    void silanApi
      .globalSearch(q)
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
        onCreateNote: () => void handleCreateNote(),
        onCreateCanvas: () => void handleCreateCanvas(),
        onSummonSilan: () => dock.setMode("sheet"),
        onOpenSettings: () => setSettingsOpen(true),
        onOpenNote: (n) => void openNote(n),
        onOpenNoteById: openNoteById,
        onOpenCanvas: openCanvas,
        onOpenToday: () => {
          editor.closeNote();
          setActiveCanvasId(null);
          setActiveFilePath(null);
          setDestination("today");
        },
      }),
    [activeSpace, allCanvases, allNotes, dock, editor, handleCreateCanvas, handleCreateNote, openCanvas, openNote, openNoteById, searchHits, spaces],
  );

  const handleSignedIn = useCallback(async () => {
    setNeedsAuth(false);
    setSessionAuthenticated(true);
    setBooting(true);
    try {
      await bootstrapWorkspace();
    } finally {
      setBooting(false);
    }
  }, [bootstrapWorkspace]);

  const handleLogout = useCallback(async () => {
    try {
      await silanApi.logoutSession();
    } catch {
      // Clear local UI state even if session was already expired
    }
    editor.closeNote();
    setActiveCanvasId(null);
    setActiveFilePath(null);
    setSettingsOpen(false);
    setSpaces([]);
    setActiveSpaceId(null);
    setSpaceNotes([]);
    setSpaceCanvases([]);
    setAllNotes([]);
    setAllCanvases([]);
    setSessionAuthenticated(false);
    setNeedsAuth(true);
  }, [editor]);

  if (booting) {
    return (
      <div className="h-full w-full bg-studio flex items-center justify-center text-sm text-ink-muted">
        正在载入工作区…
      </div>
    );
  }

  if (needsAuth) {
    return <WelcomeView onSignedIn={handleSignedIn} />;
  }

  const pendingCount =
    (spaceActivity?.pendingApprovals.length ?? 0) + (dock.activeApproval ? 1 : 0);

  const handleCopySilanMessage = (content: string) => {
    void navigator.clipboard?.writeText(content);
    showToast("已复制回复内容");
  };

  const isStudioMode = Boolean(editor.note || activeCanvasId || activeFilePath);

  const sharedDockProps = {
    onModeChange: dock.setMode,
    status: dock.status,
    statusSummary: dock.statusSummary,
    contextLabel: dockContext.label,
    contextAttached: dock.contextAttached,
    onToggleContext: dock.toggleContext,
    draft: dock.draft,
    onDraftChange: dock.setDraft,
    modelLabel,
    thinkingEffort: dock.thinkingEffort,
    onThinkingEffortChange: dock.setThinkingEffort,
    turns: dock.turns,
    tasks: dock.tasks,
    activeApproval: dock.activeApproval,
    latestReceipt: dock.latestReceipt,
    busyAction: dock.busyAction,
    onSubmit: (p: string) => void dock.submitPrompt(p),
    onStop: dock.stop,
    onDecideApproval: (id: string, approve: boolean, note?: string) => void dock.decideApproval(id, approve, note),
    onUndoReceipt: (id: string) => void dock.undoReceipt(id),
    onOpenArtifact: (id: string) => openNoteById(id),
    onClearConversation: dock.clearConversation,
    onCopyMessage: handleCopySilanMessage,
  };

  const silanDockElement = (
    <SilanDock {...sharedDockProps} mode={dock.mode} hideMobileBar={!isStudioMode} />
  );

  return (
    <RightRailHostProvider value={rightRailHost}>
      <div className="h-full w-full flex overflow-hidden text-ink bg-surface md:bg-studio">
        {/* Column 1: Unified 3-Axis Left Sidebar — Consistent Across ALL Pages (Never Jumps!) */}
        <AppSidebar
        spaces={spaces}
        activeSpace={activeSpace}
        destination={destination}
        allNotes={allNotes}
        allCanvases={allCanvases}
        activeNoteId={editor.note?.id ?? null}
        activeCanvasId={activeCanvasId}
        botCount={bots.length}
        pendingCount={pendingCount}
        silanStatus={dock.status}
        modelLabel={modelLabel}
        theme={theme}
        collapsedDesktop={sidebarCollapsed}
        mobileOpen={mobileNavOpen}
        onMobileOpenChange={setMobileNavOpen}
        onToggleDesktopCollapse={() => setSidebarCollapsed((v) => !v)}
        onToggleTheme={() => setTheme((cur) => (cur === "dark" ? "light" : "dark"))}
        onSelectDestination={(dest) => {
          if (dest !== "chat") setReturnDest(dest);
          setDestination(dest);
          editor.closeNote();
          setActiveCanvasId(null);
          setActiveFilePath(null);
        }}
        onSelectSpace={handleSelectSpace}
        onCreateSpace={handleCreateSpace}
        onCreateNote={(spaceId) => void handleCreateNote(spaceId ? { spaceId } : undefined)}
        onOpenNote={openNoteById}
        onOpenCanvas={openCanvasById}
        onOpenSearch={() => setPaletteOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {/* Main Work Column: Title-Free Mobile Bar + Center Work Stage + Non-Floating Mobile Silan Footer */}
      <div className="flex-1 min-w-0 h-full flex flex-col relative overflow-hidden">
        {/* Tablet-Only (768..1023px) Quiet Drawer Bar — Mobile (< 768px) Uses Muse Bottom Switcher with ZERO Top Bar! */}
        {!isStudioMode ? (
          <header className="hidden md:flex lg:hidden h-12 px-3 bg-studio items-center justify-between shrink-0">
            <button
              type="button"
              aria-label="打开导航"
              onClick={() => setMobileNavOpen(true)}
              className="size-8 rounded-sm text-ink-secondary hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon name="menu" size="md" />
            </button>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                aria-label="搜索"
                onClick={() => setPaletteOpen(true)}
                className="size-8 rounded-sm text-ink-secondary hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                <Icon name="search" size="md" />
              </button>
              <button
                type="button"
                aria-label="设置"
                onClick={() => setSettingsOpen(true)}
                className="size-8 rounded-sm text-ink-secondary hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                <Icon name="settings" size="md" />
              </button>
            </div>
          </header>
        ) : null}

        <main className="flex-1 min-h-0 overflow-hidden relative">
          {editor.note ? (
            <PaperStudioView
              note={editor.note}
              spaceName={spaces.find((s) => s.id === editor.note?.spaceId)?.name}
              title={editor.title}
              blocks={editor.blocks}
              coverId={editor.coverId}
              saveState={editor.saveState}
              conflict={editor.conflict}
              hideRightRail={dock.mode === "docked"}
              onBack={editor.closeNote}
              onTitleChange={editor.updateTitle}
              onChangeBlock={editor.updateBlock}
              onAddBlock={editor.addBlock}
              onDeleteBlock={editor.deleteBlock}
              onChangeCover={(coverId) => editor.note && editor.setCover(editor.note.id, coverId)}
              onResolveConflict={(mode) => void editor.resolveConflict(mode)}
              onAskSilanAboutBlock={(blk) =>
                dock.askAboutSelection(`关于这一段：「${blk.content.slice(0, 60)}」，帮我`)
              }
              onEditorFocus={() => {
                if (dock.mode === "sheet" && dock.status === "idle") {
                  dock.setMode("pill");
                }
              }}
              onDeleteNote={() => void editor.deleteActiveNote()}
              onToast={showToast}
            />
          ) : activeCanvasId && activeCanvas ? (
            <Suspense
              fallback={
                <div className="h-full flex items-center justify-center text-sm text-ink-muted">
                  正在加载无边画布…
                </div>
              }
            >
              <LazyCanvasWorkspaceView
                spaceId={activeCanvas.spaceId}
                spaceName={spaces.find((s) => s.id === activeCanvas.spaceId)?.name}
                canvas={activeCanvas}
                notes={spaceNotes}
                hideRightRail={dock.mode === "docked"}
                onCanvasUpdated={(updated) => {
                  setSpaceCanvases((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
                  setAllCanvases((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
                }}
                onOpenNote={openNoteById}
                onBack={() => setActiveCanvasId(null)}
                onToast={showToast}
              />
            </Suspense>
          ) : activeFilePath ? (
            <FilePreviewView
              file={fileView}
              loading={fileLoading}
              error={fileError}
              spaceName={activeSpace?.name}
              onBack={() => {
                setActiveFilePath(null);
                setFileView(null);
              }}
              onCreateAnnotationNote={(f) => {
                const name = f.path.split("/").pop() ?? f.path;
                void handleCreateNote({
                  title: `批注 · ${name}`,
                  blocks: [
                    { kind: "quote", content: `关联本机原件：${f.path}` },
                    { kind: "paragraph", content: "" },
                  ],
                });
              }}
              onAskSilanAboutFile={(f) => {
                const name = f.path.split("/").pop() ?? f.path;
                dock.askAboutSelection(`请结合这份原件「${name}」，帮我`);
              }}
            />
          ) : destination === "chat" ? (
            <SilanDock
              {...sharedDockProps}
              mode="page"
              onMobileBack={() => setDestination(returnDest)}
            />
          ) : destination === "today" ? (
            <TodayView
              activeSpaceId={activeSpaceId}
              hideRightRail={dock.mode === "docked"}
              commitments={commitments}
              widgets={todayWidgets}
              onCreateCommitment={handleCreateCommitment}
              onToggleCommitment={handleToggleCommitment}
              onOpenNoteById={openNoteById}
              onToast={showToast}
            />
          ) : destination === "bots" ? (
            <BotsView
              bots={bots}
              onBotsRefresh={refreshBots}
              onSummonBot={(bot) => {
                dock.askAboutSelection(`@${bot.handle} `);
              }}
              onToast={showToast}
            />
          ) : destination === "knowledge" ? (
            <KnowledgeSpaceView
              allNotes={allNotes}
              spaces={spaces}
              onOpenNote={openNoteById}
              onCreateWikiNote={() => void handleCreateNote({ title: "未命名 Wiki 词条", pageKind: "wiki" })}
              onToast={showToast}
            />
          ) : activeSpace ? (
            <>
              <div className={mobileSpaceDrilled ? "h-full w-full" : "hidden md:block h-full w-full"}>
                <SpaceHomeView
                  space={activeSpace}
                  contents={spaceContents}
                  activity={spaceActivity}
                  loading={loadingSpace}
                  onOpenNote={(n) => void openNote(n)}
                  onOpenCanvas={openCanvas}
                  onOpenFile={(path) => void openMountedFile(path)}
                  onCreateNote={() => void handleCreateNote()}
                  onCreateCanvas={() => void handleCreateCanvas()}
                  onMountFolder={(folderPath) => handleMountFolder(activeSpace.id, folderPath)}
                  onRefresh={() => void loadSpaceData(activeSpace)}
                  onMobileBackHome={() => setMobileSpaceDrilled(false)}
                  onInspectApproval={() => {
                    if (typeof window !== "undefined" && window.innerWidth < 768) {
                      setReturnDest("space");
                      setDestination("chat");
                    } else {
                      dock.setMode("sheet");
                    }
                  }}
                />
              </div>
              {!mobileSpaceDrilled ? (
                <MobileHomeView
                  spaces={spaces}
                  allNotes={allNotes}
                  allCanvases={allCanvases}
                  pendingCount={pendingCount}
                  onSelectSpace={(spaceId) => {
                    handleSelectSpace(spaceId);
                    setMobileSpaceDrilled(true);
                  }}
                  onCreateSpace={handleCreateSpace}
                  onOpenKnowledge={() => setDestination("knowledge")}
                  onOpenNote={(n) => void openNote(n)}
                  onOpenCanvas={openCanvas}
                  onCreateNote={() => void handleCreateNote()}
                  onCreateCanvas={() => void handleCreateCanvas()}
                  onOpenSearch={() => setPaletteOpen(true)}
                  onOpenSettings={() => setSettingsOpen(true)}
                  onOpenPending={() => {
                    setReturnDest("space");
                    setDestination("chat");
                  }}
                />
              ) : null}
            </>
          ) : (
            <FirstSpaceOnboarding onCreateSpace={handleCreateSpace} />
          )}
        </main>

        {!isStudioMode && destination !== "chat" ? (
          <MobileBottomNav
            destination={destination}
            activeSpaceName={activeSpace?.name}
            pendingCount={pendingCount}
            silanStatus={dock.status}
            onSelectDestination={(dest) => {
              if (dest !== "chat") setReturnDest(dest);
              if (dest === "space") setMobileSpaceDrilled(false);
              setDestination(dest);
              editor.closeNote();
              setActiveCanvasId(null);
              setActiveFilePath(null);
            }}
            onOpenSpacesDrawer={() => setMobileSpaceDrilled(false)}
            onOpenSilan={() => {
              setReturnDest(destination);
              setDestination("chat");
              editor.closeNote();
              setActiveCanvasId(null);
              setActiveFilePath(null);
            }}
          />
        ) : null}
        {dock.mode !== "docked" && (isStudioMode || destination !== "chat") ? silanDockElement : null}
      </div>

      {/* Column 3: Desktop Detached Floating Right Companion Slot (Silan Docked OR Page FloatingSidePanel) */}
      {dock.mode === "docked" ? (
        silanDockElement
      ) : (
        <div ref={setRightRailHost} className="hidden lg:flex shrink-0 h-full" />
      )}

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        items={paletteItems}
        onQueryChange={handlePaletteQueryChange}
      />

      <SettingsDialogView
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        activeSpace={activeSpace}
        theme={theme}
        onThemeChange={setTheme}
        onMountFolder={handleMountFolder}
        onForgetSpace={handleForgetSpace}
        onLogout={sessionAuthenticated ? handleLogout : undefined}
        onToast={showToast}
      />

      {toast ? (
        <div
          role="status"
          className="fixed top-4 right-4 z-50 px-4 py-2 rounded-control bg-solid text-solid-fg text-caption font-medium"
          style={{ boxShadow: "var(--shadow-popover)" }}
        >
          {toast}
        </div>
      ) : null}
      </div>
    </RightRailHostProvider>
  );
}
