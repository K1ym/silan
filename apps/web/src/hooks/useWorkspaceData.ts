import { useCallback, useEffect, useMemo, useState } from "react";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import {
  buildPromptCascadeProviders,
  deduplicateUpgradedArtifacts,
  resolveSupersededSpaceIds,
  type PromptCascadeModelItem,
  type PromptCascadeProviderItem,
} from "../lib/shell-layout.ts";
import {
  SilanApiError,
  cognitionApi,
  silanApi,
  spaceGovernanceApi,
  type BotItem,
  type CommitmentItem,
  type ModelCatalogEntry,
  type ReadFileView,
  type SpaceActivityViewModel,
  type SpaceContentsView,
  type TodayWidgetItem,
} from "../transport/api.ts";

export type { PromptCascadeModelItem, PromptCascadeProviderItem };

export function consumeDesktopBootstrapToken(): string | null {
  if (typeof window === "undefined") return null;
  const rawHash = window.location.hash.startsWith("#")
    ? window.location.hash.slice(1)
    : window.location.hash;
  if (!rawHash || !rawHash.includes("desktopBootstrap=")) return null;

  const params = new URLSearchParams(rawHash);
  const token = params.get("desktopBootstrap")?.trim() ?? "";
  if (!token) return null;

  params.delete("desktopBootstrap");
  const remaining = params.toString();
  const cleanUrl = `${window.location.pathname}${window.location.search}${remaining ? `#${remaining}` : ""}`;
  window.history.replaceState(null, "", cleanUrl);
  return token;
}

export interface CreateNotePreset {
  readonly spaceId?: string;
  readonly title?: string;
  readonly tags?: string[];
  readonly blocks?: Array<{ kind: string; content: string; headingLevel?: number | null }>;
}

export interface UseWorkspaceDataOptions {
  readonly onToast: (msg: string) => void;
  /** When true (hosted portal with no active bound device yet), skip probing same-origin daemon APIs. */
  readonly deferAuthProbe?: boolean;
  /** Optional preferred space ID restored from URL / session route on initial bootstrap. */
  readonly initialPreferredSpaceId?: string | null;
}

export function useWorkspaceData({
  onToast,
  deferAuthProbe = false,
  initialPreferredSpaceId,
}: UseWorkspaceDataOptions) {
  const [booting, setBooting] = useState(true);
  const [needsAuth, setNeedsAuth] = useState(false);
  const [sessionAuthenticated, setSessionAuthenticated] = useState(false);
  const [sessionPrincipal, setSessionPrincipal] = useState<string | null>(null);
  const [startupError, setStartupError] = useState<string | null>(null);

  const [spaces, setSpaces] = useState<Space[]>([]);
  const [archivedSpaces, setArchivedSpaces] = useState<Space[]>([]);
  const [activeSpaceId, setActiveSpaceId] = useState<string | null>(null);
  const [spaceNotes, setSpaceNotes] = useState<NoteDocument[]>([]);
  const [spaceCanvases, setSpaceCanvases] = useState<CanvasDocument[]>([]);
  const [allNotes, setAllNotes] = useState<NoteDocument[]>([]);
  const [allCanvases, setAllCanvases] = useState<CanvasDocument[]>([]);
  const [spaceContents, setSpaceContents] = useState<SpaceContentsView | null>(null);
  const [spaceActivity, setSpaceActivity] = useState<SpaceActivityViewModel | null>(null);
  const [spaceError, setSpaceError] = useState<string | null>(null);
  const [commitments, setCommitments] = useState<CommitmentItem[]>([]);
  const [todayWidgets, setTodayWidgets] = useState<TodayWidgetItem[]>([]);
  const [bots, setBots] = useState<BotItem[]>([]);
  const [modelLabel, setModelLabel] = useState<string>("本机上下文");
  const [modelConfigured, setModelConfigured] = useState<boolean>(false);
  const [modelDisplayMap, setModelDisplayMap] = useState<Record<string, string>>({});
  const [defaultProviderId, setDefaultProviderId] = useState<string | null>(null);
  const [defaultModelId, setDefaultModelId] = useState<string | null>(null);
  const [defaultThinkingEffort, setDefaultThinkingEffort] = useState<
    "off" | "low" | "medium" | "high"
  >("medium");
  const [promptProviders, setPromptProviders] = useState<PromptCascadeProviderItem[]>([]);
  const [loadingSpace, setLoadingSpace] = useState(false);

  const [activeCanvasId, setActiveCanvasId] = useState<string | null>(null);
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [fileView, setFileView] = useState<ReadFileView | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);

  const upsertNote = useCallback(
    (saved: NoteDocument) => {
      setSpaceNotes((prev) => {
        if (saved.spaceId !== activeSpaceId) {
          return prev.some((n) => n.id === saved.id) ? prev.filter((n) => n.id !== saved.id) : prev;
        }
        return prev.some((n) => n.id === saved.id)
          ? prev.map((n) => (n.id === saved.id ? saved : n))
          : [saved, ...prev];
      });
      setAllNotes((prev) =>
        prev.some((n) => n.id === saved.id)
          ? prev.map((n) => (n.id === saved.id ? saved : n))
          : [saved, ...prev],
      );
      setSpaceContents((prev) => {
        if (!prev) return prev;
        if (saved.spaceId !== activeSpaceId) {
          return prev.notes.some((n) => n.id === saved.id)
            ? { ...prev, notes: prev.notes.filter((n) => n.id !== saved.id) }
            : prev;
        }
        if (prev.notes.some((n) => n.id === saved.id)) {
          return { ...prev, notes: prev.notes.map((n) => (n.id === saved.id ? saved : n)) };
        }
        return { ...prev, notes: [saved, ...prev.notes] };
      });
    },
    [activeSpaceId],
  );

  const removeNote = useCallback((deletedId: string) => {
    setSpaceNotes((prev) => prev.filter((n) => n.id !== deletedId));
    setAllNotes((prev) => prev.filter((n) => n.id !== deletedId));
    setSpaceContents((prev) =>
      prev ? { ...prev, notes: prev.notes.filter((n) => n.id !== deletedId) } : prev,
    );
  }, []);

  const upsertCanvas = useCallback(
    (updated: CanvasDocument) => {
      setSpaceCanvases((prev) => {
        if (prev.some((c) => c.id === updated.id)) return prev.map((c) => (c.id === updated.id ? updated : c));
        return updated.spaceId === activeSpaceId ? [updated, ...prev] : prev;
      });
      setAllCanvases((prev) =>
        prev.some((c) => c.id === updated.id)
          ? prev.map((c) => (c.id === updated.id ? updated : c))
          : [updated, ...prev],
      );
      setSpaceContents((prev) => {
        if (!prev) return prev;
        if (prev.canvases.some((c) => c.id === updated.id)) {
          return { ...prev, canvases: prev.canvases.map((c) => (c.id === updated.id ? updated : c)) };
        }
        return updated.spaceId === activeSpaceId
          ? { ...prev, canvases: [updated, ...prev.canvases] }
          : prev;
      });
    },
    [activeSpaceId],
  );

  const removeCanvas = useCallback((deletedId: string) => {
    setSpaceCanvases((prev) => prev.filter((c) => c.id !== deletedId));
    setAllCanvases((prev) => prev.filter((c) => c.id !== deletedId));
    setSpaceContents((prev) =>
      prev ? { ...prev, canvases: prev.canvases.filter((c) => c.id !== deletedId) } : prev,
    );
    setActiveCanvasId((cur) => (cur === deletedId ? null : cur));
  }, []);

  const clearActiveItems = useCallback(() => {
    setActiveCanvasId(null);
    setActiveFilePath(null);
    setFileView(null);
  }, []);

  const closeMountedFile = useCallback(() => {
    setActiveFilePath(null);
    setFileView(null);
  }, []);

  const refreshBots = useCallback(async () => {
    const list = await silanApi.listBots();
    setBots(list);
  }, []);

  const refreshModelSummary = useCallback(async () => {
    const [res, catalog, probe, modelsStatus] = await Promise.all([
      silanApi.getModelSettings().catch(() => null),
      silanApi.getModelCatalog().catch(() => [] as ModelCatalogEntry[]),
      silanApi.getOnboardingProbe().catch(() => null),
      silanApi.getModelsStatus().catch(() => null),
    ]);
    const displayMap: Record<string, string> = {};
    for (const entry of catalog) {
      if (entry.displayName) displayMap[entry.id] = entry.displayName;
    }
    for (const gw of res?.settings?.customGateways ?? []) {
      for (const gm of gw.models) {
        if (gm.name) displayMap[gm.id] = gm.name;
      }
    }
    setModelDisplayMap(displayMap);

    const configuredMap: Record<string, boolean> = {};
    if (probe && typeof probe === "object") {
      const providersArr = (probe as unknown as { providers?: Array<{ provider?: string; configured?: boolean }> }).providers;
      if (Array.isArray(providersArr)) {
        for (const p of providersArr) {
          if (typeof p?.provider === "string") configuredMap[p.provider] = p.configured === true;
        }
      }
    }

    const cascade = buildPromptCascadeProviders({
      statusProviders: modelsStatus?.providers,
      catalog,
      customGateways: res?.settings?.customGateways ?? [],
      configuredMap,
    });
    setPromptProviders(cascade);

    const rawProvider =
      res?.activeDefaultModel?.provider ??
      res?.settings?.defaultProvider ??
      modelsStatus?.defaultProvider ??
      null;
    const rawId =
      res?.activeDefaultModel?.modelId ??
      res?.settings?.defaultModelId ??
      modelsStatus?.defaultModelId ??
      null;
    setDefaultProviderId(rawProvider);
    setDefaultModelId(rawId);
    const rawEffort = res?.settings?.defaultThinkingEffort;
    if (rawEffort === "low" || rawEffort === "medium" || rawEffort === "high") {
      setDefaultThinkingEffort(rawEffort);
    } else if (rawEffort === "off") {
      // Uninitialized backend settings default to "off" in legacy Zod schema;
      // keep conversational default at balanced "medium" unless user picks "off" in composer.
      setDefaultThinkingEffort("medium");
    }

    const configured =
      probe !== null
        ? probe.anyConfigured === true
        : Boolean(rawId || cascade.some((p) => p.configured));
    setModelConfigured(configured);
    if (!rawId) {
      setModelLabel("本机上下文");
      return;
    }
    setModelLabel(displayMap[rawId] ?? rawId);
  }, []);

  const resolveModelLabel = useCallback(
    (raw?: string) => (raw ? modelDisplayMap[raw] ?? raw : undefined),
    [modelDisplayMap],
  );

  const loadSpaceData = useCallback(async (space: Space) => {
    setLoadingSpace(true);
    setSpaceError(null);
    try {
      const [notesRes, canvasesRes, commitmentsRes, widgetsRes] = await Promise.all([
        silanApi.listNotes(space.id),
        silanApi.listCanvases(space.id),
        silanApi.listCommitments().catch(() => ({ commitments: [] as CommitmentItem[] })),
        silanApi.listTodayWidgets().catch(() => [] as TodayWidgetItem[]),
      ]);

      setSpaceNotes(notesRes.notes);
      setSpaceCanvases(canvasesRes.canvases);
      setCommitments(commitmentsRes.commitments);
      setTodayWidgets(widgetsRes);

      setAllNotes((prev) => [...notesRes.notes, ...prev.filter((n) => n.spaceId !== space.id)]);
      setAllCanvases((prev) => [...canvasesRes.canvases, ...prev.filter((c) => c.spaceId !== space.id)]);

      const [contentsResult, activityResult] = await Promise.allSettled([
        silanApi.getSpaceContents(space, notesRes.notes, canvasesRes.canvases),
        silanApi.getSpaceActivity(space.id, notesRes.notes),
      ]);

      if (contentsResult.status === "fulfilled") {
        setSpaceContents(contentsResult.value);
      } else {
        setSpaceError(
          contentsResult.reason instanceof Error
            ? contentsResult.reason.message
            : "读取空间目录失败",
        );
      }

      if (activityResult.status === "fulfilled") {
        setSpaceActivity(activityResult.value);
      } else if (contentsResult.status === "fulfilled") {
        setSpaceError(
          activityResult.reason instanceof Error
            ? activityResult.reason.message
            : "读取空间动态失败",
        );
      }
    } catch (err) {
      setSpaceError(err instanceof Error ? err.message : "加载空间内容失败，请重试");
    } finally {
      setLoadingSpace(false);
    }
  }, []);

  const bootstrapWorkspace = useCallback(
    async (preferredSpaceId?: string) => {
      try {
        const boot = await silanApi.getBootstrap(preferredSpaceId);
        setStartupError(null);
        const bootSpaces = boot.spaces ?? [];
        const activeSpaces = bootSpaces.filter((s) => s.lifecycleState !== "archived");
        setSpaces(activeSpaces);
        const bootArchived = bootSpaces.filter((s) => s.lifecycleState === "archived");
        if (bootArchived.length > 0) setArchivedSpaces(bootArchived);

        const chosen =
          activeSpaces.find((s) => s.id === preferredSpaceId) ??
          activeSpaces.find((s) => s.id === boot.activeSpaceSnapshot?.space.id) ??
          activeSpaces[0] ??
          null;

        setActiveSpaceId(chosen?.id ?? null);

        void Promise.all([
          refreshModelSummary(),
          silanApi.listBots().then(setBots).catch(() => undefined),
          cognitionApi
            .listSpaces(true)
            .then((all) => setArchivedSpaces(all.filter((s) => s.lifecycleState === "archived")))
            .catch(() => undefined),
        ]);

        if (chosen) {
          const supersededIds = resolveSupersededSpaceIds(activeSpaces);
          await loadSpaceData(chosen);
          // Load ALL remaining non-superseded spaces without silent truncation.
          const others = activeSpaces.filter((s) => s.id !== chosen.id && !supersededIds.has(s.id));
          if (others.length > 0) {
            void (async () => {
              const batchSize = 6;
              for (let i = 0; i < others.length; i += batchSize) {
                const slice = others.slice(i, i + batchSize);
                const results = await Promise.all(
                  slice.map(async (s) => {
                    const [nr, cr] = await Promise.all([
                      silanApi.listNotes(s.id).catch(() => ({ notes: [] as NoteDocument[] })),
                      silanApi.listCanvases(s.id).catch(() => ({ canvases: [] as CanvasDocument[] })),
                    ]);
                    return { notes: nr.notes, canvases: cr.canvases };
                  }),
                );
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
              }
            })();
          }
        } else {
          setSpaceNotes([]);
          setSpaceCanvases([]);
          setSpaceContents(null);
          setSpaceActivity(null);
          setSpaceError(null);
        }
      } catch (err) {
        if (err instanceof SilanApiError && err.status === 401) {
          setNeedsAuth(true);
          setSessionAuthenticated(false);
          setStartupError(null);
          return;
        }
        // NEVER clear existing `spaces` into `[]` on transient/network errors (avoids fake first-space onboarding!).
        const msg =
          err instanceof Error && err.message
            ? err.message
            : "暂时无法连接到 Silan 本地服务，请确认本机服务已开启后重试。";
        setStartupError(msg);
      }
    },
    [loadSpaceData, refreshModelSummary],
  );

  // Local / already-authenticated instances enter workspace immediately;
  // Tauri Desktop instances with `#desktopBootstrap=slnd_...` exchange session BEFORE probing auth so WelcomeView never flashes!
  useEffect(() => {
    if (deferAuthProbe) {
      setNeedsAuth(true);
      setSessionAuthenticated(false);
      setStartupError(null);
      setBooting(false);
      return;
    }
    const preferred = initialPreferredSpaceId ?? undefined;
    let cancelled = false;
    void (async () => {
      try {
        const desktopBootstrapToken = consumeDesktopBootstrapToken();
        if (desktopBootstrapToken) {
          const loginRes = await silanApi.loginSession(desktopBootstrapToken).catch(() => null);
          if (cancelled) return;
          if (loginRes?.authenticated) {
            setSessionAuthenticated(true);
            setNeedsAuth(false);
            await bootstrapWorkspace(preferred);
            return;
          }
        }

        const session = await silanApi.getAuthSession().catch(() => null);
        if (cancelled) return;
        if (session && typeof session.authenticated === "boolean") {
          if (!session.authenticated) {
            setNeedsAuth(true);
            setSessionAuthenticated(false);
            return;
          }
          setSessionAuthenticated(true);
          setSessionPrincipal(typeof session.principal === "string" ? session.principal : null);
          setNeedsAuth(false);
        }
        await bootstrapWorkspace(preferred);
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bootstrapWorkspace, deferAuthProbe, initialPreferredSpaceId]);

  const activeSpace = useMemo(
    () => spaces.find((s) => s.id === activeSpaceId) ?? null,
    [spaces, activeSpaceId],
  );

  const supersededSpaceIds = useMemo(() => resolveSupersededSpaceIds(spaces), [spaces]);

  const dedupedAllNotes = useMemo(
    () => deduplicateUpgradedArtifacts(allNotes, spaces, supersededSpaceIds),
    [allNotes, spaces, supersededSpaceIds],
  );

  const dedupedAllCanvases = useMemo(
    () => deduplicateUpgradedArtifacts(allCanvases, spaces, supersededSpaceIds),
    [allCanvases, spaces, supersededSpaceIds],
  );

  const activeCanvas = useMemo(
    () =>
      spaceCanvases.find((c) => c.id === activeCanvasId) ??
      dedupedAllCanvases.find((c) => c.id === activeCanvasId) ??
      null,
    [spaceCanvases, dedupedAllCanvases, activeCanvasId],
  );

  const notesBySpace = useMemo<Readonly<Record<string, readonly NoteDocument[]>>>(() => {
    const grouped: Record<string, NoteDocument[]> = {};
    for (const note of dedupedAllNotes) {
      (grouped[note.spaceId] ??= []).push(note);
    }
    return grouped;
  }, [dedupedAllNotes]);

  const canvasesBySpace = useMemo<Readonly<Record<string, readonly CanvasDocument[]>>>(() => {
    const grouped: Record<string, CanvasDocument[]> = {};
    for (const cv of dedupedAllCanvases) {
      (grouped[cv.spaceId] ??= []).push(cv);
    }
    return grouped;
  }, [dedupedAllCanvases]);

  const mountsBySpace = useMemo<Readonly<Record<string, readonly string[]>>>(() => {
    const grouped: Record<string, readonly string[]> = {};
    for (const sp of spaces) {
      if (sp.mountedFolders && sp.mountedFolders.length > 0) {
        grouped[sp.id] = sp.mountedFolders;
      }
    }
    return grouped;
  }, [spaces]);

  const openMountedFile = useCallback(
    async (filePath: string) => {
      if (!activeSpaceId) return;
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
    [activeSpaceId],
  );

  const createSpace = useCallback(
    async (name: string) => {
      const res = await silanApi.createSpace({ name });
      await bootstrapWorkspace(res.space.id);
      clearActiveItems();
      onToast(`已创建空间「${res.space.name}」`);
      return res.space;
    },
    [bootstrapWorkspace, clearActiveItems, onToast],
  );

  const selectSpace = useCallback(
    (spaceId: string) => {
      const next = spaces.find((s) => s.id === spaceId);
      if (!next) return false;
      setActiveSpaceId(spaceId);
      clearActiveItems();
      void loadSpaceData(next);
      return true;
    },
    [clearActiveItems, loadSpaceData, spaces],
  );

  const createNote = useCallback(
    async (preset?: CreateNotePreset): Promise<NoteDocument | null> => {
      const targetSpaceId = preset?.spaceId ?? activeSpace?.id;
      if (!targetSpaceId) {
        onToast("请先创建一个空间");
        return null;
      }
      try {
        const res = await silanApi.createNote(targetSpaceId, {
          title: preset?.title ?? "未命名笔记",
          ...(preset?.tags && preset.tags.length > 0 ? { tags: preset.tags } : {}),
          blocks: preset?.blocks ?? [{ kind: "paragraph", content: "" }],
        });
        if (targetSpaceId === activeSpace?.id) {
          setSpaceNotes((prev) => [res.note, ...prev]);
        }
        setAllNotes((prev) => [res.note, ...prev]);
        return res.note;
      } catch (err) {
        onToast(`新建笔记失败：${err instanceof Error ? err.message : "未知错误"}`);
        return null;
      }
    },
    [activeSpace, onToast],
  );

  const createCanvas = useCallback(
    async (spaceId?: string): Promise<CanvasDocument | null> => {
      const targetSpaceId = spaceId ?? activeSpace?.id;
      if (!targetSpaceId) {
        onToast("请先创建一个空间");
        return null;
      }
      try {
        const res = await silanApi.createCanvas(targetSpaceId, {
          title: "未命名画布",
          kind: "freeform",
        });
        if (targetSpaceId === activeSpace?.id) {
          setSpaceCanvases((prev) => [res.canvas, ...prev]);
        }
        setAllCanvases((prev) => [res.canvas, ...prev]);
        return res.canvas;
      } catch (err) {
        onToast(`新建画布失败：${err instanceof Error ? err.message : "未知错误"}`);
        return null;
      }
    },
    [activeSpace, onToast],
  );

  const togglePinNote = useCallback(
    async (spaceId: string, noteId: string, nextPinned?: boolean): Promise<NoteDocument | null> => {
      const applyPin = async (current: NoteDocument): Promise<NoteDocument> => {
        const currentlyPinned = Boolean(current.tags?.includes("pinned"));
        const wantPinned = nextPinned ?? !currentlyPinned;
        const baseTags = (current.tags ?? []).filter((t) => t !== "pinned");
        const nextTags = wantPinned ? [...baseTags, "pinned"] : baseTags;
        const firstBlock = [...current.blocks].sort((a, b) => a.position - b.position)[0];
        const res = await silanApi.editNote(current.spaceId, current.id, {
          baseRevision: current.revision,
          tags: nextTags,
          operations: [],
          anchorBlockId: firstBlock?.id ?? null,
        });
        upsertNote(res.note);
        return res.note;
      };

      const existing =
        spaceNotes.find((n) => n.id === noteId) ??
        allNotes.find((n) => n.id === noteId) ??
        (await silanApi.getNote(spaceId, noteId)).note;

      try {
        return await applyPin(existing);
      } catch (err) {
        if (err instanceof SilanApiError && err.isConflict) {
          const fresh = (await silanApi.getNote(spaceId, noteId)).note;
          return await applyPin(fresh);
        }
        throw err;
      }
    },
    [allNotes, spaceNotes, upsertNote],
  );

  const wakeArchivedSpace = useCallback(
    async (spaceId: string) => {
      try {
        const res = await spaceGovernanceApi.wakeSpace(spaceId);
        await bootstrapWorkspace(res.space.id);
        onToast(`已唤醒空间「${res.space.name}」`);
      } catch (err) {
        onToast(`唤醒空间失败：${err instanceof Error ? err.message : "未知错误"}`);
      }
    },
    [bootstrapWorkspace, onToast],
  );

  const mountFolder = useCallback(
    async (spaceId: string, folderPath: string) => {
      const targetSpace = spaces.find((s) => s.id === spaceId);
      if (!targetSpace) return;
      const nextFolders = [...new Set([...(targetSpace.mountedFolders ?? []), folderPath])];
      const res = await silanApi.patchSpace(spaceId, { mountedFolders: nextFolders });
      setSpaces((prev) => prev.map((s) => (s.id === spaceId ? res.space : s)));
      await loadSpaceData(res.space);
      onToast("已关联本地文件夹");
    },
    [loadSpaceData, onToast, spaces],
  );

  const renameSpace = useCallback(
    async (spaceId: string, nextName: string): Promise<Space | null> => {
      const clean = nextName.trim();
      if (!clean) return null;
      try {
        const res = await silanApi.patchSpace(spaceId, { name: clean });
        setSpaces((prev) => prev.map((s) => (s.id === spaceId ? res.space : s)));
        onToast(`已重命名空间为「${res.space.name}」`);
        return res.space;
      } catch (err) {
        onToast(`重命名空间失败：${err instanceof Error ? err.message : "未知错误"}`);
        return null;
      }
    },
    [onToast],
  );

  const archiveSpace = useCallback(
    async (spaceId: string): Promise<void> => {
      try {
        await spaceGovernanceApi.archiveSpace(spaceId);
        clearActiveItems();
        await bootstrapWorkspace();
        onToast("已归档该空间");
      } catch (err) {
        onToast(`归档空间失败：${err instanceof Error ? err.message : "未知错误"}`);
      }
    },
    [bootstrapWorkspace, clearActiveItems, onToast],
  );

  const forgetSpace = useCallback(
    async (spaceId: string) => {
      await silanApi.deleteSpace(spaceId);
      clearActiveItems();
      await bootstrapWorkspace();
      onToast("已彻底遗忘并销毁该空间数据");
    },
    [bootstrapWorkspace, clearActiveItems, onToast],
  );

  const createCommitment = useCallback(
    async (input: { title: string; direction: "owed_by_me" | "owed_to_me" }) => {
      if (!activeSpaceId) {
        onToast("请先创建一个空间");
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
        onToast(`添加失败：${err instanceof Error ? err.message : "未知错误"}`);
      }
    },
    [activeSpaceId, onToast],
  );

  const toggleCommitment = useCallback(
    async (item: CommitmentItem) => {
      const nextStatus = item.status === "fulfilled" ? "accepted" : "fulfilled";
      try {
        const res = await silanApi.patchCommitment(item.id, { status: nextStatus });
        setCommitments((prev) => prev.map((c) => (c.id === item.id ? res.commitment : c)));
      } catch (err) {
        onToast(`状态更新失败：${err instanceof Error ? err.message : "未知错误"}`);
      }
    },
    [onToast],
  );

  const handleSignedIn = useCallback(async () => {
    setNeedsAuth(false);
    setSessionAuthenticated(true);
    setStartupError(null);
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
    clearActiveItems();
    setSpaces([]);
    setArchivedSpaces([]);
    setActiveSpaceId(null);
    setSpaceNotes([]);
    setSpaceCanvases([]);
    setAllNotes([]);
    setAllCanvases([]);
    setStartupError(null);
    setSessionAuthenticated(false);
    setNeedsAuth(true);
  }, [clearActiveItems]);

  const lockWorkspace = useCallback(() => {
    clearActiveItems();
    setSpaces([]);
    setArchivedSpaces([]);
    setActiveSpaceId(null);
    setSpaceNotes([]);
    setSpaceCanvases([]);
    setAllNotes([]);
    setAllCanvases([]);
    setSpaceContents(null);
    setSpaceActivity(null);
    setStartupError(null);
    setSessionAuthenticated(false);
    setNeedsAuth(true);
  }, [clearActiveItems]);

  const retryBootstrap = useCallback(() => {
    setBooting(true);
    void bootstrapWorkspace().finally(() => setBooting(false));
  }, [bootstrapWorkspace]);

  const authReady = !booting && !needsAuth && !deferAuthProbe;

  return {
    booting,
    needsAuth,
    authReady,
    sessionAuthenticated,
    sessionPrincipal,
    startupError,
    setStartupError,
    spaces,
    archivedSpaces,
    activeSpaceId,
    activeSpace,
    spaceNotes,
    spaceCanvases,
    allNotes: dedupedAllNotes,
    allCanvases: dedupedAllCanvases,
    notesBySpace,
    canvasesBySpace,
    mountsBySpace,
    spaceContents,
    spaceActivity,
    spaceError,
    commitments,
    todayWidgets,
    bots,
    modelLabel,
    modelConfigured,
    defaultProviderId,
    defaultModelId,
    defaultThinkingEffort,
    promptProviders,
    resolveModelLabel,
    loadingSpace,
    activeCanvasId,
    activeCanvas,
    setActiveCanvasId,
    activeFilePath,
    fileView,
    fileLoading,
    fileError,
    upsertNote,
    removeNote,
    upsertCanvas,
    removeCanvas,
    clearActiveItems,
    closeMountedFile,
    refreshBots,
    refreshModelSummary,
    loadSpaceData,
    bootstrapWorkspace,
    openMountedFile,
    createSpace,
    selectSpace,
    createNote,
    createCanvas,
    togglePinNote,
    wakeArchivedSpace,
    renameSpace,
    archiveSpace,
    mountFolder,
    forgetSpace,
    createCommitment,
    toggleCommitment,
    handleSignedIn,
    handleLogout,
    lockWorkspace,
    retryBootstrap,
  };
}
