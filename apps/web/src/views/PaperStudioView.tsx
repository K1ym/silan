import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import {
  SurfaceSpecV1Schema, type MarginNote, type NoteDocument, type Space, type SurfaceSpecV1,
} from "@silan/contracts";
import {
  Badge, Button, DropdownMenu, EmptyState, ErrorBanner, FloatingSidePanel, Icon, Input,
  MobileGlassButton, Switch, Tabs, type DropdownMenuItem,
} from "@silan/ui/components";
import {
  PaperBlockEditor, type PaperBlockItem, type PaperBlockKind, type PaperConflictItem,
} from "@silan/ui/patterns";
import {
  NOTE_VIEW_PREFS_EVENT, PAPER_TONE_OPTIONS, getLiveNoteBlocksBridge, loadNoteViewPrefs,
  saveNoteViewPrefs, type NoteViewPrefs, type PaperToneId,
} from "../hooks/usePaperEditor.ts";
import {
  DOCUMENT_COVER_OPTIONS, TONAL_COVER_OPTIONS, fetchCoverGallery, normalizeCustomCoverUrl,
  resolveDocumentCover, type DocumentCoverId, type DocumentCoverOption,
} from "../lib/covers.ts";
import { noteToMarkdown } from "../lib/note-ops.ts";
import { listMarginNotes } from "../transport/surface-today-api.ts";
import {
  RightRailPortal,
  useIsRightRailPortaled,
  useRegisterRightRailTabs,
} from "./RightRailPortal.tsx";
import { SurfaceSpecRunner } from "./SurfaceSpecRunner.tsx";

const LazyNoteCollabPanel = lazy(() =>
  import("./NoteCollabPanel.tsx").then((m) => ({ default: m.NoteCollabPanel })),
);
const LazyNoteRevisionsPanel = lazy(() =>
  import("./NoteRevisionsPanel.tsx").then((m) => ({ default: m.NoteRevisionsPanel })),
);

type InspectorTab = "outline" | "page" | "collab" | "history";
type CoverPickerTab = "gallery" | "tonal" | "custom";

const MARGIN_TRIGGER_LABELS: Readonly<Record<MarginNote["trigger"], string>> = {
  draft_closed: "成稿复核",
  folder_new_material: "新材料关联",
  commitment_due_soon: "临近跟进",
};

const MARGIN_STATUS_LABELS: Readonly<Record<MarginNote["status"], string>> = {
  open: "待看",
  accepted: "已采纳",
  dismissed: "已忽略",
  archived: "已归档",
};

function parseSurfaceSpecFromBlock(content: string): SurfaceSpecV1 | null {
  const trimmed = content.trim();
  if (!trimmed) return null;
  const unwrapped = trimmed.startsWith("```")
    ? trimmed.replace(/^```[^\n]*\n?/, "").replace(/\n?```$/, "").trim()
    : trimmed;
  try {
    const raw = JSON.parse(unwrapped) as unknown;
    const direct = SurfaceSpecV1Schema.safeParse(raw);
    if (direct.success) return direct.data;
    if (raw && typeof raw === "object" && "surfaceSpec" in raw) {
      const nested = SurfaceSpecV1Schema.safeParse((raw as Record<string, unknown>).surfaceSpec);
      if (nested.success) return nested.data;
    }
  } catch {
    return null;
  }
  return null;
}

export interface PaperStudioViewProps {
  readonly note: NoteDocument;
  readonly spaceName?: string;
  readonly spaces?: readonly Space[];
  readonly title: string;
  readonly blocks: readonly PaperBlockItem[];
  readonly saveState: "idle" | "saving" | "saved" | "error";
  readonly error?: string | null;
  readonly conflict: PaperConflictItem | null;
  readonly coverId: DocumentCoverId;
  readonly pinned?: boolean;
  readonly hideRightRail?: boolean;
  readonly onTogglePin?: () => void;
  readonly onChangeCover: (cover: DocumentCoverId) => void;
  readonly onTitleChange: (next: string) => void;
  readonly onChangeBlock: (blockId: string, content: string) => void;
  readonly onAddBlock: (kind: PaperBlockKind, afterBlockId?: string) => void;
  readonly onDeleteBlock: (blockId: string) => void;
  readonly onBlocksChange?: (nextBlocks: readonly PaperBlockItem[]) => void;
  readonly onSaveNow?: () => void;
  readonly onResolveConflict: (mode: "keep_mine" | "accept_agent" | "merge_both") => void;
  readonly onAskSilanAboutBlock: (block: PaperBlockItem) => void;
  readonly onEditorFocus?: () => void;
  readonly onReloadNote?: (updatedNote?: NoteDocument) => void;
  readonly onOpenNoteId?: (noteId: string) => void;
  readonly onOpenCanvas?: (spaceId: string, canvasId: string) => void;
  readonly onInsertTextToNote?: (markdown: string) => void;
  readonly onBack: () => void;
  readonly onDeleteNote: () => void;
  readonly onToast: (msg: string) => void;
}

export function PaperStudioView({
  note, spaceName, spaces = [], title, blocks, saveState, error, conflict, coverId,
  pinned = false, hideRightRail = false, onTogglePin, onChangeCover, onTitleChange,
  onChangeBlock, onAddBlock, onDeleteBlock, onBlocksChange, onSaveNow, onResolveConflict,
  onAskSilanAboutBlock, onEditorFocus, onReloadNote, onOpenNoteId, onInsertTextToNote,
  onBack, onDeleteNote, onToast,
}: PaperStudioViewProps) {
  const [rightOpen, setRightOpen] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 768 : true,
  );
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("outline");
  const [viewPrefs, setViewPrefs] = useState<NoteViewPrefs>(() => loadNoteViewPrefs(note.id));
  const [isDarkTheme, setIsDarkTheme] = useState(() =>
    typeof document !== "undefined"
      ? document.documentElement.getAttribute("data-theme") === "dark"
      : false,
  );

  const [galleryOptions, setGalleryOptions] = useState<readonly DocumentCoverOption[]>(DOCUMENT_COVER_OPTIONS);
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);
  const [coverPickerTab, setCoverPickerTab] = useState<CoverPickerTab>("gallery");
  const [customCoverInput, setCustomCoverInput] = useState("");
  const [customCoverError, setCustomCoverError] = useState<string | null>(null);
  const [loadedCoverSrc, setLoadedCoverSrc] = useState<string | null>(null);
  const [failedCoverSrc, setFailedCoverSrc] = useState<string | null>(null);

  const [marginNotes, setMarginNotes] = useState<MarginNote[]>([]);
  const [marginNotesLoading, setMarginNotesLoading] = useState(false);
  const [marginNotesError, setMarginNotesError] = useState<string | null>(null);
  const [readMarginIds, setReadMarginIds] = useState<ReadonlySet<string>>(() => new Set());
  const [dismissedMarginIds, setDismissedMarginIds] = useState<ReadonlySet<string>>(() => new Set());
  const [showDismissedMargins, setShowDismissedMargins] = useState(false);

  useEffect(() => {
    setViewPrefs(loadNoteViewPrefs(note.id));
    setCoverPickerOpen(false);
    setCustomCoverError(null);
    setLoadedCoverSrc(null);
    setFailedCoverSrc(null);
  }, [note.id]);

  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver !== "function") return;
    const root = document.documentElement;
    const sync = () => setIsDarkTheme(root.getAttribute("data-theme") === "dark");
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPrefsChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ noteId: string; prefs: NoteViewPrefs }>).detail;
      if (detail && detail.noteId === note.id) setViewPrefs(detail.prefs);
    };
    window.addEventListener(NOTE_VIEW_PREFS_EVENT, onPrefsChanged);
    return () => window.removeEventListener(NOTE_VIEW_PREFS_EVENT, onPrefsChanged);
  }, [note.id]);

  useEffect(() => {
    let active = true;
    void fetchCoverGallery().then((items) => { if (active) setGalleryOptions(items); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 768px)");
    const onChange = () => { if (!mq.matches) setRightOpen(false); };
    if (!mq.matches && window.innerWidth < 768) setRightOpen(false);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const loadMarginNotes = useCallback(async () => {
    setMarginNotesLoading(true);
    setMarginNotesError(null);
    try {
      const res = await listMarginNotes({ spaceId: note.spaceId, noteId: note.id });
      setMarginNotes(res.marginNotes ?? []);
    } catch (err) {
      setMarginNotes([]);
      setMarginNotesError(err instanceof Error ? err.message : "读取边注失败");
    } finally {
      setMarginNotesLoading(false);
    }
  }, [note.id, note.spaceId]);

  useEffect(() => {
    let active = true;
    setMarginNotesLoading(true);
    setMarginNotesError(null);
    setReadMarginIds(new Set());
    setDismissedMarginIds(new Set());
    setShowDismissedMargins(false);
    void listMarginNotes({ spaceId: note.spaceId, noteId: note.id })
      .then((res) => { if (active) setMarginNotes(res.marginNotes ?? []); })
      .catch((err) => {
        if (!active) return;
        setMarginNotes([]);
        setMarginNotesError(err instanceof Error ? err.message : "读取边注失败");
      })
      .finally(() => { if (active) setMarginNotesLoading(false); });
    return () => { active = false; };
  }, [note.id, note.spaceId]);

  const handleSetPaperTone = (tone: PaperToneId) => setViewPrefs(saveNoteViewPrefs(note.id, { paperTone: tone }));
  const handleSetWidePage = (wide: boolean) => setViewPrefs(saveNoteViewPrefs(note.id, { widePage: wide }));

  const handleApplyCustomCover = () => {
    const normalized = normalizeCustomCoverUrl(customCoverInput);
    if (!normalized) {
      setCustomCoverError("请输入以 https:// 或 http:// 开头的有效图片地址");
      return;
    }
    setCustomCoverError(null);
    setLoadedCoverSrc(null);
    setFailedCoverSrc(null);
    onChangeCover(normalized);
    setCustomCoverInput("");
    setCoverPickerOpen(false);
  };

  const handleBlocksChange = useCallback(
    (nextBlocks: readonly PaperBlockItem[]) => {
      if (onBlocksChange) return onBlocksChange(nextBlocks);
      const bridge = getLiveNoteBlocksBridge(note.id);
      if (bridge) return bridge.applyBlocks(nextBlocks);

      if (nextBlocks.length < blocks.length) {
        const nextSet = new Set(nextBlocks.map((b) => b.id));
        const removed = blocks.find((b) => !nextSet.has(b.id));
        if (removed) onDeleteBlock(removed.id);
        return;
      }
      if (nextBlocks.length > blocks.length) {
        const prevSet = new Set(blocks.map((b) => b.id));
        const addedIdx = nextBlocks.findIndex((b) => !prevSet.has(b.id));
        if (addedIdx !== -1) {
          onAddBlock(nextBlocks[addedIdx]!.kind, addedIdx > 0 ? nextBlocks[addedIdx - 1]?.id : undefined);
          return;
        }
      }
      for (const nb of nextBlocks) {
        const prev = blocks.find((b) => b.id === nb.id);
        if (prev && prev.content !== nb.content) onChangeBlock(nb.id, nb.content);
      }
    },
    [blocks, note.id, onAddBlock, onBlocksChange, onChangeBlock, onDeleteBlock],
  );

  const runnableSurfaces = useMemo(() => {
    const out: Array<{ readonly blockId: string; readonly spec: SurfaceSpecV1 }> = [];
    for (const blk of blocks) {
      if (blk.kind !== "surface") continue;
      const spec = parseSurfaceSpecFromBlock(blk.content);
      if (spec) out.push({ blockId: blk.id, spec });
    }
    return out;
  }, [blocks]);

  const resolvedCover = useMemo(() => resolveDocumentCover(coverId, galleryOptions), [coverId, galleryOptions]);
  const hasCover = resolvedCover.kind !== "none";
  const remoteGalleryItems = useMemo(() => galleryOptions.filter((opt) => opt.kind === "remote"), [galleryOptions]);
  const headings = useMemo(() => blocks.filter((b) => b.kind === "heading" && b.content.trim().length > 0), [blocks]);
  const visibleMarginNotes = useMemo(
    () => marginNotes.filter((mn) => showDismissedMargins || !dismissedMarginIds.has(mn.id)),
    [dismissedMarginIds, marginNotes, showDismissedMargins],
  );

  const handleCopyMarkdown = () => {
    void navigator.clipboard?.writeText(noteToMarkdown(title, blocks));
    onToast("已复制 Markdown 原文");
  };

  const scrollToBlock = (blockId: string) => {
    document.querySelector(`[data-block-id="${blockId}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    if (typeof window !== "undefined" && window.innerWidth < 768) setRightOpen(false);
  };

  const isPortaled = useIsRightRailPortaled();
  const showRight = (isPortaled || rightOpen) && !hideRightRail;
  const portalTabReg = useMemo(
    () =>
      isPortaled && showRight
        ? {
            items: [
              { id: "outline", label: "大纲" },
              { id: "page", label: "页面" },
            ] as const,
            activeId: inspectorTab,
            onSelect: (id: string) => setInspectorTab(id as InspectorTab),
            suppressSpaceTab: true,
          }
        : null,
    [inspectorTab, isPortaled, showRight],
  );
  useRegisterRightRailTabs(portalTabReg);

  const renderCoverPreviewChip = (opt: DocumentCoverOption) => {
    const bgStyle = opt.previewGradient
      ? { backgroundImage: opt.previewGradient }
      : opt.tonalCssVar
        ? { background: `var(${opt.tonalCssVar})` }
        : undefined;
    return (
      <span
        aria-hidden="true"
        className="w-8 h-5 min-w-[32px] min-h-[20px] rounded-sm border border-hairline bg-recessed shrink-0 overflow-hidden inline-block"
        style={bgStyle}
      />
    );
  };

  const moreMenuItems: DropdownMenuItem[] = [
    ...(onTogglePin
      ? [
          {
            id: "pin-note",
            label: pinned ? "取消置顶" : "置顶笔记",
            icon: "pin" as const,
            onSelect: onTogglePin,
          },
        ]
      : []),
    {
      id: "copy-md",
      label: "复制 Markdown",
      icon: "copy" as const,
      onSelect: handleCopyMarkdown,
    },
    ...(!hideRightRail
      ? [
          {
            id: "open-history",
            label: "版本历史",
            icon: "clock" as const,
            onSelect: () => {
              setInspectorTab("history");
              setRightOpen(true);
            },
          },
          {
            id: "open-collab",
            label: "协作与关联",
            icon: "users" as const,
            onSelect: () => {
              setInspectorTab("collab");
              setRightOpen(true);
            },
          },
        ]
      : []),
    ...(onDeleteNote
      ? [
          {
            id: "delete-note",
            label: "删除笔记",
            icon: "trash" as const,
            danger: true,
            onSelect: onDeleteNote,
          },
        ]
      : []),
  ];

  const renderCoverPickerPopover = () => (
    <div data-testid="note-cover-picker" className="rounded-control bg-surface border border-hairline p-4 space-y-3 select-none">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          variant="pill"
          size="sm"
          ariaLabel="封面来源"
          value={coverPickerTab}
          onValueChange={(v) => setCoverPickerTab(v as CoverPickerTab)}
          items={[
            { value: "gallery", label: "精选画廊" },
            { value: "tonal", label: "静谧色带" },
            { value: "custom", label: "图片链接" },
          ]}
        />
        <div className="flex items-center gap-1">
          {hasCover ? (
            <Button variant="ghost" size="xs" onClick={() => { onChangeCover("none"); setCoverPickerOpen(false); }}>
              移除封面
            </Button>
          ) : null}
          <Button variant="ghost" size="icon" aria-label="收起封面面板" onClick={() => setCoverPickerOpen(false)}>
            <Icon name="x" size="sm" />
          </Button>
        </div>
      </div>

      {coverPickerTab === "gallery" ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 py-3 pr-1 max-h-[224px] overflow-y-auto">
          {remoteGalleryItems.map((opt) => {
            const active = opt.id === coverId;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setLoadedCoverSrc(null);
                  setFailedCoverSrc(null);
                  onChangeCover(opt.id);
                  setCoverPickerOpen(false);
                }}
                className={`px-3 py-2 rounded-sm text-left transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                  active ? "bg-accent-soft text-accent-text font-medium" : "bg-recessed text-ink-secondary hover:bg-surface-hover hover:text-ink"
                }`}
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  {renderCoverPreviewChip(opt)}
                  <span className="text-caption truncate">{opt.label}</span>
                </span>
                <span className="text-micro text-ink-muted shrink-0">{opt.credit}</span>
              </button>
            );
          })}
        </div>
      ) : coverPickerTab === "tonal" ? (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 py-2">
          {TONAL_COVER_OPTIONS.map((opt) => {
            const active = opt.id === coverId;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => { onChangeCover(opt.id); setCoverPickerOpen(false); }}
                className={`p-2 rounded-sm text-left space-y-1 transition-colors cursor-pointer ${
                  active ? "bg-accent-soft text-accent-text font-medium" : "hover:bg-surface-hover text-ink-secondary"
                }`}
              >
                <span
                  className="block w-full h-8 rounded-sm border border-hairline"
                  style={opt.previewGradient ? { backgroundImage: opt.previewGradient } : undefined}
                />
                <span className="block text-micro truncate">{opt.label}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <div className="flex-1 min-w-0">
            <Input
              aria-label="自定义封面图片链接"
              size="sm"
              type="url"
              value={customCoverInput}
              onValueChange={(v) => { setCustomCoverInput(v); if (customCoverError) setCustomCoverError(null); }}
              placeholder="粘贴图片链接 https://..."
              error={customCoverError ?? undefined}
            />
          </div>
          <Button variant="primary" size="sm" disabled={!customCoverInput.trim()} onClick={handleApplyCustomCover}>
            应用封面
          </Button>
        </div>
      )}
    </div>
  );

  return (
    <div
      data-testid="paper-studio-stage"
      data-paper-tone={viewPrefs.paperTone}
      className="silan-paper-stage h-full w-full flex text-ink overflow-hidden transition-colors duration-200"
    >
      <div className="flex-1 min-w-0 h-full flex flex-col relative overflow-hidden">
        <header className={`hidden md:flex h-12 pl-4 ${isPortaled ? "pr-14" : "pr-4"} items-center justify-between gap-3 shrink-0 select-none`}>
          <nav aria-label="文档路径" className="min-w-0 flex items-center gap-1 text-caption">
            <button
              type="button"
              onClick={onBack}
              className="h-7 px-2 rounded-sm text-ink-secondary hover:text-ink hover:bg-surface-hover inline-flex items-center gap-1 font-medium transition-colors cursor-pointer shrink-0"
            >
              <Icon name="arrowLeft" size="sm" className="shrink-0" />
              <span className="truncate max-w-[160px]">{spaceName ?? "空间"}</span>
            </button>
            <span className="text-ink-muted" aria-hidden="true">/</span>
            <span className="px-1 text-ink-muted truncate max-w-[240px]">{title.trim() || "无标题"}</span>
          </nav>

          <div className="flex items-center gap-1 shrink-0">
            <span aria-live="polite" className={`px-2 text-micro tabular-nums ${saveState === "error" ? "text-danger" : "text-ink-muted"}`}>
              {saveState === "saving" ? "保存中…" : saveState === "error" ? "同步未完成" : `已保存 · v${note.revision}`}
            </span>
            {onTogglePin ? (
              <button
                type="button"
                aria-label={pinned ? "取消置顶" : "置顶笔记"}
                title={pinned ? "取消置顶" : "置顶笔记"}
                onClick={onTogglePin}
                className={`size-8 rounded-sm inline-flex items-center justify-center transition-colors cursor-pointer ${
                  pinned ? "bg-accent-soft text-accent-text" : "text-ink-muted hover:text-ink hover:bg-surface-hover"
                }`}
              >
                <Icon name="pin" size="sm" />
              </button>
            ) : null}
            <DropdownMenu
              align="end"
              items={moreMenuItems}
              trigger={
                <button
                  type="button"
                  aria-label="更多笔记操作"
                  title="更多笔记操作"
                  className="size-8 rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer"
                >
                  <Icon name="more" size="sm" />
                </button>
              }
            />
            {!hideRightRail && !isPortaled ? (
              <button
                type="button"
                aria-label="页面大纲与设置"
                title="页面大纲与设置"
                onClick={() => setRightOpen((v) => !v)}
                className={`size-8 rounded-sm inline-flex items-center justify-center transition-colors cursor-pointer ${
                  rightOpen ? "bg-surface-active text-ink" : "text-ink-muted hover:text-ink hover:bg-surface-hover"
                }`}
              >
                <Icon name="panelRight" size="md" />
              </button>
            ) : null}
          </div>
        </header>

        <div className="md:hidden pointer-events-none absolute inset-x-0 top-3 z-20 px-4 sm:px-6 flex items-center justify-between">
          <div className="pointer-events-auto">
            <MobileGlassButton ariaLabel="返回空间" onClick={onBack}>
              <Icon name="arrowLeft" size="md" />
            </MobileGlassButton>
          </div>
          <div className="pointer-events-auto flex items-center gap-2">
            <DropdownMenu
              align="end"
              items={moreMenuItems}
              trigger={
                <button
                  type="button"
                  aria-label="更多笔记操作"
                  className="w-10 h-10 min-w-[40px] min-h-[40px] rounded-pill bg-surface text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
                  style={{ boxShadow: "var(--shadow-island-dock)" }}
                >
                  <Icon name="more" size="md" />
                </button>
              }
            />
            {!hideRightRail ? (
              <MobileGlassButton ariaLabel="页面大纲与设置" onClick={() => setRightOpen((v) => !v)}>
                <Icon name="panelRight" size="md" />
              </MobileGlassButton>
            ) : null}
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-0 md:px-4 pt-0 md:pt-1 pb-20 md:pb-6">
          <div id="silan-paper-top" className="w-full min-h-full flex justify-center">
            <article
              data-testid="paper-studio-sheet"
              data-paper-tone={viewPrefs.paperTone}
              className={`silan-paper-sheet w-full min-h-[calc(100%-16px)] flex flex-col rounded-none md:rounded-card bg-surface transition-all duration-200 md:shadow-[var(--shadow-paper)] ${
                viewPrefs.widePage ? "max-w-[960px]" : "max-w-[820px]"
              }`}
            >
              {hasCover ? (
                <div
                  data-testid="paper-cover-banner"
                  className="group/cover w-full h-[156px] sm:h-[196px] overflow-hidden md:rounded-t-card bg-recessed relative shrink-0"
                  style={
                    resolvedCover.previewGradient
                      ? { backgroundImage: resolvedCover.previewGradient }
                      : resolvedCover.tonalCssVar
                        ? { background: `var(${resolvedCover.tonalCssVar})` }
                        : undefined
                  }
                >
                  {resolvedCover.src ? (
                    <img
                      ref={(el) => {
                        if (
                          el &&
                          el.complete &&
                          el.naturalWidth > 0 &&
                          loadedCoverSrc !== resolvedCover.src
                        ) {
                          setLoadedCoverSrc(resolvedCover.src);
                        }
                      }}
                      src={resolvedCover.src}
                      alt={`${resolvedCover.credit} · ${resolvedCover.label}`}
                      onLoad={() => setLoadedCoverSrc(resolvedCover.src)}
                      onError={() => setFailedCoverSrc(resolvedCover.src)}
                      className={`w-full h-full object-cover object-center transition-opacity duration-200 ${
                        loadedCoverSrc === resolvedCover.src && failedCoverSrc !== resolvedCover.src
                          ? "opacity-100"
                          : "opacity-0"
                      }`}
                    />
                  ) : null}
                  <div className="opacity-0 group-hover/cover:opacity-100 focus-within:opacity-100 transition-opacity absolute right-3 bottom-3 flex items-center gap-2">
                    <Button variant="secondary" size="xs" onClick={() => setCoverPickerOpen((v) => !v)}>
                      <Icon name="image" size="sm" />更换封面
                    </Button>
                    <Button variant="secondary" size="xs" onClick={() => { onChangeCover("none"); setCoverPickerOpen(false); }}>
                      移除封面
                    </Button>
                  </div>
                </div>
              ) : null}

              <div
                onFocusCapture={() => onEditorFocus?.()}
                className={`group/paper flex-1 flex flex-col w-full max-w-[660px] md:max-w-none mx-auto px-4 sm:px-12 md:px-20 pb-24 space-y-4 ${
                  hasCover ? "pt-6 sm:pt-8" : "pt-16 md:pt-8"
                }`}
              >
                {!hasCover ? (
                  <div className="h-7 flex items-center opacity-0 group-hover/paper:opacity-100 focus-within:opacity-100 transition-opacity">
                    <button
                      type="button"
                      onClick={() => setCoverPickerOpen((v) => !v)}
                      className="h-7 px-2 -ml-2 rounded-sm inline-flex items-center gap-1 text-micro text-ink-muted hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer"
                    >
                      <Icon name="image" size="sm" />
                      <span>添加封面</span>
                    </button>
                  </div>
                ) : null}

                {coverPickerOpen ? renderCoverPickerPopover() : null}

                {error && !conflict ? (
                  <ErrorBanner title="文档同步异常" message={error} onRetry={onSaveNow} retryLabel="立即重试保存" />
                ) : null}

                <PaperBlockEditor
                  title={title}
                  onTitleChange={onTitleChange}
                  blocks={blocks}
                  onChangeBlock={onChangeBlock}
                  onAddBlock={onAddBlock}
                  onDeleteBlock={onDeleteBlock}
                  onBlocksChange={handleBlocksChange}
                  conflict={conflict}
                  onResolveConflict={onResolveConflict}
                  onAskSilanAboutBlock={onAskSilanAboutBlock}
                />

                {runnableSurfaces.length > 0 ? (
                  <section aria-label="文档内嵌个人工具" className="pt-6 border-t border-hairline space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-2 text-caption font-medium text-ink-secondary">
                        <Icon name="wrench" size="sm" className="text-accent" />
                        <span>交互式个人工具</span>
                      </div>
                      <Badge tone="neutral" size="xs" className="tabular-nums">{runnableSurfaces.length} 项</Badge>
                    </div>
                    <div className="space-y-4">
                      {runnableSurfaces.map((item) => (
                        <SurfaceSpecRunner key={item.blockId} spaceId={note.spaceId} spec={item.spec} onToast={onToast} />
                      ))}
                    </div>
                  </section>
                ) : null}
              </div>
            </article>
          </div>
        </div>
      </div>

      <RightRailPortal>
        <FloatingSidePanel open={showRight} onOpenChange={setRightOpen} title="文档大纲与页面" width="md">
          <div className="h-full flex flex-col px-4 pt-4 pb-6 select-none overflow-y-auto">
            {!isPortaled ? (
              <div className="flex items-center justify-between gap-2 pb-1 shrink-0">
                <div className="min-w-0 overflow-x-auto">
                  <Tabs
                    variant="underline"
                    size="sm"
                    ariaLabel="文档检查器"
                    value={inspectorTab}
                    onValueChange={(v) => setInspectorTab(v as InspectorTab)}
                    items={[
                      { value: "outline", label: "大纲" },
                      { value: "page", label: "页面" },
                      { value: "collab", label: "协作" },
                      { value: "history", label: "历史" },
                    ]}
                  />
                </div>
              </div>
            ) : null}

            <div className={isPortaled ? "space-y-6" : "pt-4 space-y-6"}>
              {inspectorTab === "outline" ? (
                <>
                  <section aria-label="文档大纲" className="space-y-1">
                    <button
                      type="button"
                      onClick={() => {
                        document.getElementById("silan-paper-top")?.scrollIntoView({ behavior: "smooth" });
                        if (typeof window !== "undefined" && window.innerWidth < 768) setRightOpen(false);
                      }}
                      className="w-full px-3 py-2 rounded-sm bg-recessed text-left text-caption font-medium text-ink truncate cursor-pointer"
                    >
                      {title || "文档开头"}
                    </button>
                    {headings.length === 0 ? (
                      <EmptyState compact icon="list" title="暂无章节大纲" />
                    ) : (
                      headings.map((h) => (
                        <button
                          key={h.id}
                          type="button"
                          onClick={() => scrollToBlock(h.id)}
                          className={`w-full py-2 rounded-sm text-left text-caption text-ink-secondary hover:bg-surface-hover hover:text-ink truncate transition-colors cursor-pointer ${
                            h.headingLevel === 3 ? "pl-8 pr-3" : h.headingLevel === 2 ? "pl-6 pr-3" : "px-3 font-medium"
                          }`}
                        >
                          {h.content}
                        </button>
                      ))
                    )}
                  </section>

                  <section aria-label="边注" className="pt-4 border-t border-hairline space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-caption font-semibold text-ink">边注</span>
                        {visibleMarginNotes.length > 0 ? (
                          <Badge tone="neutral" size="xs" className="tabular-nums">{visibleMarginNotes.length}</Badge>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-1">
                        {dismissedMarginIds.size > 0 ? (
                          <Button variant="ghost" size="xs" onClick={() => setShowDismissedMargins((v) => !v)}>
                            {showDismissedMargins ? "隐藏已忽略" : `已忽略 ${dismissedMarginIds.size}`}
                          </Button>
                        ) : null}
                        <Button variant="ghost" size="icon" aria-label="刷新边注" disabled={marginNotesLoading} onClick={() => void loadMarginNotes()}>
                          <Icon name="refresh" size="sm" />
                        </Button>
                      </div>
                    </div>

                    {marginNotesError ? (
                      <ErrorBanner title="无法读取边注" message={marginNotesError} onRetry={() => void loadMarginNotes()} />
                    ) : marginNotesLoading && marginNotes.length === 0 ? (
                      <p className="text-caption text-ink-muted">正在读取边注…</p>
                    ) : visibleMarginNotes.length === 0 ? (
                      <EmptyState compact icon="message" title="暂无边注" />
                    ) : (
                      <div className="divide-y divide-hairline">
                        {visibleMarginNotes.map((mn) => {
                          const isRead = readMarginIds.has(mn.id);
                          const isDismissed = dismissedMarginIds.has(mn.id);
                          const statusLabel = isDismissed ? "已忽略" : isRead ? "已读" : MARGIN_STATUS_LABELS[mn.status];
                          return (
                            <div key={mn.id} className="py-3 space-y-2">
                              <div className="flex items-start justify-between gap-2">
                                <span className={`text-caption font-semibold ${isRead || isDismissed ? "text-ink-secondary" : "text-ink"}`}>{mn.title}</span>
                                <Badge tone={!isRead && !isDismissed && mn.status === "open" ? "accent" : "neutral"} size="xs" className="shrink-0">
                                  {statusLabel}
                                </Badge>
                              </div>
                              <p className="text-caption text-ink-secondary whitespace-pre-wrap break-words">{mn.body}</p>
                              {mn.evidenceQuote ? <div className="px-2 py-1 rounded-sm bg-recessed text-micro text-ink-muted">「{mn.evidenceQuote}」</div> : null}
                              <div className="flex flex-wrap items-center justify-between gap-2 text-micro text-ink-muted">
                                <span>{MARGIN_TRIGGER_LABELS[mn.trigger]}</span>
                                <div className="flex items-center gap-2">
                                  {mn.blockId ? (
                                    <button type="button" onClick={() => scrollToBlock(mn.blockId!)} className="text-accent-text hover:underline cursor-pointer">定位段落</button>
                                  ) : null}
                                  {!isDismissed ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => setReadMarginIds((prev) => { const next = new Set(prev); if (next.has(mn.id)) next.delete(mn.id); else next.add(mn.id); return next; })}
                                        className="text-ink-secondary hover:text-ink cursor-pointer"
                                      >
                                        {isRead ? "标为未读" : "已读"}
                                      </button>
                                      <button type="button" onClick={() => setDismissedMarginIds((prev) => new Set(prev).add(mn.id))} className="text-ink-muted hover:text-ink cursor-pointer">
                                        忽略
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setDismissedMarginIds((prev) => { const next = new Set(prev); next.delete(mn.id); return next; })}
                                      className="text-accent-text hover:underline cursor-pointer"
                                    >
                                      恢复显示
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                </>
              ) : inspectorTab === "page" ? (
                <div className="space-y-6">
                  <div className="space-y-2">
                    <div className="text-caption font-medium text-ink-secondary">纸背颜色</div>
                    <div className="grid grid-cols-2 gap-2">
                      {PAPER_TONE_OPTIONS.map((opt) => {
                        const active = opt.id === viewPrefs.paperTone;
                        const displayLabel = isDarkTheme ? opt.darkLabel : opt.label;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => handleSetPaperTone(opt.id)}
                            className={`flex items-center gap-2 p-2 rounded-control transition-colors cursor-pointer ${
                              active ? "bg-accent-soft text-accent-text font-medium" : "bg-recessed text-ink-secondary hover:bg-surface-hover hover:text-ink"
                            }`}
                          >
                            <span
                              data-paper-tone={opt.id}
                              className="silan-paper-swatch w-5 h-5 min-w-[20px] min-h-[20px] rounded-pill border border-subtle shrink-0"
                            />
                            <span className="text-caption truncate">{displayLabel}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-3 pt-4 border-t border-hairline">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-caption font-medium text-ink-secondary">页面封面</span>
                      {hasCover ? <Button variant="ghost" size="xs" onClick={() => onChangeCover("none")}>移除封面</Button> : null}
                    </div>
                    <div className="space-y-1 py-3 pr-1 max-h-[224px] overflow-y-auto">
                      {galleryOptions.map((opt) => {
                        const active = opt.id === coverId;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              setLoadedCoverSrc(null);
                              setFailedCoverSrc(null);
                              onChangeCover(opt.id);
                            }}
                            className={`w-full px-3 py-2 rounded-sm text-left text-caption transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                              active ? "bg-accent-soft text-accent-text font-medium" : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
                            }`}
                          >
                            <span className="inline-flex items-center gap-2 min-w-0">
                              {opt.kind !== "none" ? renderCoverPreviewChip(opt) : null}
                              <span className="truncate">{opt.label}</span>
                            </span>
                            <span className="inline-flex items-center gap-2 text-micro text-ink-muted shrink-0">
                              {opt.credit ? <span>{opt.credit}</span> : null}
                              {active ? <Icon name="check" size="sm" strokeWidth={2} className="text-accent" /> : null}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="flex items-center gap-2 pt-1">
                      <div className="flex-1 min-w-0">
                        <Input
                          aria-label="侧栏封面图片链接"
                          size="sm"
                          type="url"
                          value={customCoverInput}
                          onValueChange={(v) => { setCustomCoverInput(v); if (customCoverError) setCustomCoverError(null); }}
                          placeholder="自定义图片链接 https://..."
                          error={customCoverError ?? undefined}
                        />
                      </div>
                      <Button variant="secondary" size="sm" disabled={!customCoverInput.trim()} onClick={handleApplyCustomCover}>应用</Button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-4 border-t border-hairline">
                    <span className="text-caption font-medium text-ink-secondary">宽屏纸面</span>
                    <Switch checked={viewPrefs.widePage} onCheckedChange={handleSetWidePage} ariaLabel="宽屏纸面" />
                  </div>
                </div>
              ) : inspectorTab === "collab" ? (
                <Suspense fallback={<p className="text-caption text-ink-muted py-4">正在加载文档协作…</p>}>
                  <LazyNoteCollabPanel
                    spaceId={note.spaceId}
                    note={note}
                    availableSpaces={spaces}
                    onNoteUpdated={(updated) => onReloadNote?.(updated)}
                    onOpenNoteId={onOpenNoteId}
                    onInsertTextToNote={onInsertTextToNote}
                    onToast={onToast}
                  />
                </Suspense>
              ) : (
                <Suspense fallback={<p className="text-caption text-ink-muted py-4">正在加载版本历史…</p>}>
                  <LazyNoteRevisionsPanel
                    spaceId={note.spaceId}
                    note={note}
                    onNoteRestored={(updated) => onReloadNote?.(updated)}
                    onRefreshNote={() => onReloadNote?.()}
                    onToast={onToast}
                  />
                </Suspense>
              )}
            </div>
          </div>
        </FloatingSidePanel>
      </RightRailPortal>
    </div>
  );
}
