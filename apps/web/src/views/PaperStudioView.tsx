import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MarginNote, NoteDocument, Space, SurfaceSpecV1 } from "@silan/contracts";
import {
  Badge, Button, DropdownMenu, ErrorBanner, FloatingSidePanel, Icon, Input,
  MobileGlassButton, SegmentedControl, Tabs, Tooltip, type DropdownMenuItem,
} from "@silan/ui/components";
import {
  PaperBlockEditor, type PaperBlockItem, type PaperBlockKind, type PaperConflictItem,
} from "@silan/ui/patterns";
import {
  NOTE_VIEW_PREFS_EVENT, PAPER_TONE_OPTIONS, getLiveNoteBlocksBridge, loadNoteViewPrefs,
  saveNoteViewPrefs, type NoteViewPrefs, type PaperToneId,
} from "../hooks/usePaperEditor.ts";
import {
  DOCUMENT_COVER_OPTIONS, MARGIN_NOTE_STATUS_LABELS, MARGIN_NOTE_TRIGGER_LABELS,
  TONAL_COVER_OPTIONS, buildCompactCoverTiles, fetchCoverGallery, getCuratedCoverArtworkDataUri,
  normalizeCustomCoverUrl, parseSurfaceSpecFromBlockContent, resolveActiveHeadingInScrollContainer,
  resolveDocumentCover, type DocumentCoverId, type DocumentCoverOption,
} from "../lib/covers.ts";
import { noteToMarkdown } from "../lib/note-ops.ts";
import { listMarginNotes } from "../transport/surface-today-api.ts";
import {
  RightRailPortal, useIsRightRailPortaled, useRegisterRightRailTabs, useRightRailShellChrome,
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
type InspectorCoverSourceMode = "gallery" | "link";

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
  const shellChrome = useRightRailShellChrome();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const [rightOpen, setRightOpen] = useState(() => (typeof window !== "undefined" ? window.innerWidth >= 768 : true));
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("outline");
  const [viewPrefs, setViewPrefs] = useState<NoteViewPrefs>(() => loadNoteViewPrefs(note.id));
  const [scrolledPastTop, setScrolledPastTop] = useState(false);
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [isDarkTheme, setIsDarkTheme] = useState(() =>
    typeof document !== "undefined" ? document.documentElement.getAttribute("data-theme") === "dark" : false,
  );

  const [galleryOptions, setGalleryOptions] = useState<readonly DocumentCoverOption[]>(DOCUMENT_COVER_OPTIONS);
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);
  const [coverPickerTab, setCoverPickerTab] = useState<CoverPickerTab>("gallery");
  const [inspectorCoverMode, setInspectorCoverMode] = useState<InspectorCoverSourceMode>("gallery");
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
    setScrolledPastTop(false);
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
      .catch((err) => { if (active) { setMarginNotes([]); setMarginNotesError(err instanceof Error ? err.message : "读取边注失败"); } })
      .finally(() => { if (active) setMarginNotesLoading(false); });
    return () => { active = false; };
  }, [note.id, note.spaceId]);

  const handleSetPaperTone = (tone: PaperToneId) => setViewPrefs(saveNoteViewPrefs(note.id, { paperTone: tone }));
  const handleSetWidePage = (wide: boolean) => setViewPrefs(saveNoteViewPrefs(note.id, { widePage: wide }));

  const handleApplyCustomCover = () => {
    const normalized = normalizeCustomCoverUrl(customCoverInput);
    if (!normalized) return setCustomCoverError("请输入以 https:// 或 http:// 开头的有效图片地址");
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
      const spec = parseSurfaceSpecFromBlockContent(blk.content);
      if (spec) out.push({ blockId: blk.id, spec });
    }
    return out;
  }, [blocks]);

  const resolvedCover = useMemo(() => resolveDocumentCover(coverId, galleryOptions), [coverId, galleryOptions]);
  const hasCover = resolvedCover.kind !== "none";
  const remoteGalleryItems = useMemo(() => galleryOptions.filter((opt) => opt.kind === "remote"), [galleryOptions]);
  const compactCoverTiles = useMemo(() => buildCompactCoverTiles(galleryOptions), [galleryOptions]);
  const headings = useMemo(() => blocks.filter((b) => b.kind === "heading" && b.content.trim().length > 0), [blocks]);
  const headingIds = useMemo(() => headings.map((h) => h.id), [headings]);
  const visibleMarginNotes = useMemo(
    () => marginNotes.filter((mn) => showDismissedMargins || !dismissedMarginIds.has(mn.id)),
    [dismissedMarginIds, marginNotes, showDismissedMargins],
  );

  const syncScrollSpy = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const nextScrolled = container.scrollTop > 8;
    setScrolledPastTop((prev) => (prev === nextScrolled ? prev : nextScrolled));
    setActiveHeadingId(resolveActiveHeadingInScrollContainer(container, headingIds));
  }, [headingIds]);

  useEffect(() => {
    if (headingIds.length === 0) return setActiveHeadingId(null);
    setActiveHeadingId((prev) => (prev && headingIds.includes(prev) ? prev : headingIds[0] ?? null));
    syncScrollSpy();
  }, [headingIds, syncScrollSpy]);

  const handleCopyMarkdown = () => {
    void navigator.clipboard?.writeText(noteToMarkdown(title, blocks));
    onToast("已复制 Markdown 原文");
  };

  const scrollToBlock = (blockId: string) => {
    setActiveHeadingId(blockId);
    document.querySelector(`[data-block-id="${blockId}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    if (typeof window !== "undefined" && window.innerWidth < 768) setRightOpen(false);
  };

  const isPortaled = useIsRightRailPortaled();
  const showRight = (isPortaled || rightOpen) && !hideRightRail;
  const portalTabReg = useMemo(
    () =>
      isPortaled && showRight
        ? {
            items: [{ id: "outline", label: "大纲" }, { id: "page", label: "页面" }] as const,
            activeId: inspectorTab,
            onSelect: (id: string) => setInspectorTab(id as InspectorTab),
            suppressSpaceTab: true,
          }
        : null,
    [inspectorTab, isPortaled, showRight],
  );
  useRegisterRightRailTabs(portalTabReg);

  const handleToggleRightInspector = () => (isPortaled ? shellChrome.toggleRightRail() : setRightOpen((v) => !v));

  const moreMenuItems: DropdownMenuItem[] = [
    ...(onTogglePin ? [{ id: "pin-note", label: pinned ? "取消置顶" : "置顶笔记", icon: "pin" as const, onSelect: onTogglePin }] : []),
    { id: "copy-md", label: "复制 Markdown", icon: "copy" as const, onSelect: handleCopyMarkdown },
    ...(!hideRightRail
      ? [
          {
            id: "open-history", label: "版本历史", icon: "clock" as const,
            onSelect: () => { setInspectorTab("history"); if (isPortaled) shellChrome.openRightRail({ upperTab: "context" }); else setRightOpen(true); },
          },
          {
            id: "open-collab", label: "协作与导出", icon: "users" as const,
            onSelect: () => { setInspectorTab("collab"); if (isPortaled) shellChrome.openRightRail({ upperTab: "context" }); else setRightOpen(true); },
          },
        ]
      : []),
    ...(onDeleteNote ? [{ id: "delete-note", label: "删除笔记", icon: "trash" as const, danger: true, onSelect: onDeleteNote }] : []),
  ];

  const renderArtworkOverlay = (artworkUri: string | null, testId?: string) =>
    artworkUri ? (
      <>
        <span
          data-testid={testId}
          aria-hidden="true"
          className="absolute inset-0 bg-cover bg-center opacity-30 pointer-events-none"
          style={{ backgroundImage: `url("${artworkUri}")` }}
        />
        <span
          aria-hidden="true"
          className="absolute inset-0 bg-win-close-fg opacity-30 pointer-events-none"
          style={{
            maskImage: `url("${artworkUri}")`, WebkitMaskImage: `url("${artworkUri}")`,
            maskSize: "cover", WebkitMaskSize: "cover",
          }}
        />
      </>
    ) : null;

  const renderCompactCoverTile = (opt: DocumentCoverOption, closePopoverOnSelect = false) => {
    const active = opt.id === coverId;
    const tileStyle = opt.previewGradient
      ? { backgroundImage: opt.previewGradient }
      : opt.tonalCssVar
        ? { background: `var(${opt.tonalCssVar})` }
        : undefined;

    return (
      <Tooltip key={opt.id} content={opt.kind === "none" ? opt.label : `${opt.label} · ${opt.credit}`}>
        <button
          type="button"
          aria-label={opt.label}
          aria-pressed={active}
          onClick={() => {
            setLoadedCoverSrc(null);
            setFailedCoverSrc(null);
            onChangeCover(opt.id);
            if (closePopoverOnSelect) setCoverPickerOpen(false);
          }}
          style={tileStyle}
          className={`relative h-[46px] aspect-[16/10] w-full rounded-sm overflow-hidden transition-shadow cursor-pointer flex items-center justify-center ${
            opt.kind === "none" ? "bg-recessed border border-subtle text-ink-muted hover:text-ink" : "border border-hairline"
          } ${active ? "ring-2 ring-accent ring-offset-1 ring-offset-surface" : ""}`}
        >
          {renderArtworkOverlay(getCuratedCoverArtworkDataUri(opt.id))}
          {opt.kind === "none" ? (
            <span className="text-micro font-medium">无封面</span>
          ) : active ? (
            <span className="relative z-10 w-5 h-5 rounded-pill bg-cover-scrim text-win-close-fg inline-flex items-center justify-center">
              <Icon name="check" size={11} strokeWidth={2.25} />
            </span>
          ) : null}
        </button>
      </Tooltip>
    );
  };

  const renderCoverPickerPopover = () => (
    <div data-testid="note-cover-picker" className="rounded-control bg-surface border border-hairline p-3 space-y-2.5 select-none">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          variant="pill"
          size="sm"
          ariaLabel="封面来源"
          value={coverPickerTab}
          onValueChange={(v) => setCoverPickerTab(v as CoverPickerTab)}
          items={[{ value: "gallery", label: "精选画廊" }, { value: "tonal", label: "静谧色带" }, { value: "custom", label: "图片链接" }]}
        />
        <div className="flex items-center gap-1">
          {hasCover ? <Button variant="ghost" size="xs" onClick={() => { onChangeCover("none"); setCoverPickerOpen(false); }}>移除封面</Button> : null}
          <Button variant="ghost" size="iconSm" aria-label="收起封面面板" onClick={() => setCoverPickerOpen(false)}><Icon name="x" size="sm" /></Button>
        </div>
      </div>

      {coverPickerTab === "gallery" ? (
        <div className="grid grid-cols-3 gap-1.5 pt-1">{remoteGalleryItems.map((opt) => renderCompactCoverTile(opt, true))}</div>
      ) : coverPickerTab === "tonal" ? (
        <div className="grid grid-cols-4 gap-1.5 pt-1">{TONAL_COVER_OPTIONS.map((opt) => renderCompactCoverTile(opt, true))}</div>
      ) : (
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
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
          <Button variant="primary" size="sm" disabled={!customCoverInput.trim()} onClick={handleApplyCustomCover}>应用封面</Button>
        </div>
      )}
    </div>
  );

  const rightRailToggleActive = isPortaled ? shellChrome.rightRailEffectiveOpen : rightOpen;

  return (
    <div
      data-testid="paper-studio-stage"
      data-paper-tone={viewPrefs.paperTone}
      className="silan-paper-sheet h-full w-full flex text-ink overflow-hidden transition-colors duration-200"
    >
      <div className="flex-1 min-w-0 h-full flex flex-col relative overflow-hidden">
        <header
          data-tauri-drag-region
          data-testid="paper-studio-topbar"
          className={`hidden md:flex h-10 ${
            shellChrome.reserveCenterWindowControlsInset ? "pl-3.5 pr-[140px]" : "px-3.5"
          } items-center justify-between gap-2 shrink-0 rounded-none select-none transition-colors ${
            scrolledPastTop ? "border-b border-hairline" : ""
          }`}
        >
          <div className="min-w-0 flex items-center gap-1.5">
            {shellChrome.splitFromChatActive && shellChrome.returnToFullChat ? (
              <Button variant="ghost" size="xs" onClick={shellChrome.returnToFullChat}>
                <Icon name="arrowLeft" size="sm" />
                <span>返回全屏对话</span>
              </Button>
            ) : (
              <nav aria-label="文档路径" className="min-w-0 flex items-center gap-1 text-caption">
                <Button variant="ghost" size="xs" onClick={onBack}>
                  <Icon name="arrowLeft" size="sm" className="shrink-0" />
                  <span className="truncate max-w-[144px]">{spaceName ?? "空间"}</span>
                </Button>
                <span className="text-ink-muted" aria-hidden="true">/</span>
                <span className="px-1 text-ink-secondary truncate max-w-[220px]">{title.trim() || "无标题笔记"}</span>
              </nav>
            )}

            <span
              aria-live="polite"
              className={`px-1.5 inline-flex items-center gap-1.5 text-micro tabular-nums shrink-0 ${
                saveState === "error" ? "text-danger" : "text-ink-muted"
              }`}
            >
              <span
                aria-hidden="true"
                className={`w-1.5 h-1.5 rounded-pill ${
                  saveState === "error" ? "bg-danger" : saveState === "saving" ? "bg-accent" : "bg-subtle"
                }`}
              />
              <span>{saveState === "saving" ? "保存中…" : saveState === "error" ? "同步未完成" : "已保存"}</span>
            </span>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            {onTogglePin ? (
              <Button variant="ghost" size="iconSm" active={pinned} aria-label={pinned ? "取消置顶" : "置顶笔记"} title={pinned ? "取消置顶" : "置顶笔记"} onClick={onTogglePin}>
                <Icon name="pin" size="sm" />
              </Button>
            ) : null}
            <Button variant="ghost" size="iconSm" aria-label="复制 Markdown" title="复制 Markdown" onClick={handleCopyMarkdown}>
              <Icon name="copy" size="sm" />
            </Button>
            <DropdownMenu
              align="end"
              items={moreMenuItems}
              trigger={<Button variant="ghost" size="iconSm" aria-label="更多笔记操作" title="更多笔记操作"><Icon name="more" size="sm" /></Button>}
            />
            {!hideRightRail ? (
              <Button variant="ghost" size="iconSm" active={rightRailToggleActive} aria-label="页面大纲与设置" title="页面大纲与设置" onClick={handleToggleRightInspector}>
                <Icon name="panelRight" size="sm" />
              </Button>
            ) : null}
          </div>
        </header>

        <div className="md:hidden pointer-events-none absolute inset-x-0 top-3 z-20 px-4 sm:px-6 flex items-center justify-between">
          <div className="pointer-events-auto">
            <MobileGlassButton ariaLabel="返回空间" onClick={onBack}><Icon name="arrowLeft" size="md" /></MobileGlassButton>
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
              <MobileGlassButton ariaLabel="页面大纲与设置" onClick={() => setRightOpen((v) => !v)}><Icon name="panelRight" size="md" /></MobileGlassButton>
            ) : null}
          </div>
        </div>

        <div ref={scrollContainerRef} onScroll={syncScrollSpy} data-paper-tone={viewPrefs.paperTone} className="@container silan-paper-sheet flex-1 min-h-0 overflow-y-auto">
          <article
            id="silan-paper-top"
            data-testid="paper-studio-sheet"
            data-paper-tone={viewPrefs.paperTone}
            className="silan-paper-sheet w-full min-h-[calc(100%-16px)] flex flex-col rounded-none bg-surface transition-colors duration-200"
          >
            {hasCover ? (
              <div
                data-testid="paper-cover-banner"
                className="group/cover mx-4 mt-2 h-[132px] sm:h-[160px] overflow-hidden rounded-card bg-recessed relative shrink-0"
                style={
                  resolvedCover.previewGradient
                    ? { backgroundImage: resolvedCover.previewGradient }
                    : resolvedCover.tonalCssVar
                      ? { background: `var(${resolvedCover.tonalCssVar})` }
                      : undefined
                }
              >
                {renderArtworkOverlay(resolvedCover.artworkDataUri, "paper-cover-artwork")}
                {resolvedCover.src ? (
                  <img
                    ref={(el) => {
                      if (el && el.complete && el.naturalWidth > 0 && loadedCoverSrc !== resolvedCover.src) setLoadedCoverSrc(resolvedCover.src);
                    }}
                    src={resolvedCover.src}
                    alt={`${resolvedCover.credit} · ${resolvedCover.label}`}
                    onLoad={() => setLoadedCoverSrc(resolvedCover.src)}
                    onError={() => setFailedCoverSrc(resolvedCover.src)}
                    className={`relative z-10 w-full h-full object-cover object-center transition-opacity duration-200 ${
                      loadedCoverSrc === resolvedCover.src && failedCoverSrc !== resolvedCover.src ? "opacity-100" : "opacity-0"
                    }`}
                  />
                ) : null}
                <div className="z-20 opacity-0 group-hover/cover:opacity-100 focus-within:opacity-100 transition-opacity absolute right-3 bottom-2.5 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCoverPickerOpen((v) => !v)}
                    className="bg-cover-scrim hover:bg-cover-scrim-hover text-win-close-fg rounded-sm h-7 px-2.5 text-micro font-medium inline-flex items-center gap-1 transition-colors cursor-pointer"
                  >
                    <Icon name="image" size="sm" />
                    <span>更换封面</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => { onChangeCover("none"); setCoverPickerOpen(false); }}
                    className="bg-cover-scrim hover:bg-cover-scrim-hover text-win-close-fg rounded-sm h-7 px-2.5 text-micro font-medium inline-flex items-center transition-colors cursor-pointer"
                  >
                    移除封面
                  </button>
                </div>
              </div>
            ) : null}

            <div
              onFocusCapture={() => onEditorFocus?.()}
              className={`group/paper flex-1 flex flex-col w-full mx-auto px-5 @[560px]:px-10 @[760px]:px-14 @[960px]:px-20 pb-24 space-y-4 ${
                viewPrefs.widePage ? "max-w-[880px]" : "max-w-[708px]"
              } ${hasCover ? "pt-6 sm:pt-7" : "pt-14 md:pt-7"}`}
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

              {error && !conflict ? <ErrorBanner title="文档同步异常" message={error} onRetry={onSaveNow} retryLabel="立即重试保存" /> : null}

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
                <section aria-label="文档内嵌个人工具" className="pt-6 border-t border-hairline rounded-none space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-2 text-caption font-medium text-ink-secondary">
                      <Icon name="wrench" size="sm" className="text-accent" />
                      <span>交互式个人工具</span>
                    </div>
                    <Badge tone="neutral" size="xs" className="tabular-nums">{runnableSurfaces.length} 项</Badge>
                  </div>
                  <div className="space-y-4">
                    {runnableSurfaces.map((item) => <SurfaceSpecRunner key={item.blockId} spaceId={note.spaceId} spec={item.spec} onToast={onToast} />)}
                  </div>
                </section>
              ) : null}
            </div>
          </article>
        </div>
      </div>

      <RightRailPortal>
        <FloatingSidePanel open={showRight} onOpenChange={setRightOpen} title="文档大纲与页面" width="md">
          <div className="h-full flex flex-col px-3.5 pt-3 pb-5 select-none overflow-y-auto">
            {!isPortaled ? (
              <div className="flex items-center justify-between gap-2 pb-1 shrink-0">
                <div className="min-w-0 overflow-x-auto">
                  <Tabs
                    variant="underline"
                    size="sm"
                    ariaLabel="文档检查器"
                    value={inspectorTab}
                    onValueChange={(v) => setInspectorTab(v as InspectorTab)}
                    items={[{ value: "outline", label: "大纲" }, { value: "page", label: "页面" }, { value: "collab", label: "协作" }, { value: "history", label: "历史" }]}
                  />
                </div>
              </div>
            ) : null}

            <div className={isPortaled ? "space-y-4" : "pt-3 space-y-4"}>
              {inspectorTab === "outline" ? (
                <>
                  <section aria-label="文档大纲" className="space-y-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                        document.getElementById("silan-paper-top")?.scrollIntoView({ behavior: "smooth" });
                        if (typeof window !== "undefined" && window.innerWidth < 768) setRightOpen(false);
                      }}
                      className="w-full h-7 px-2 rounded-sm text-left text-caption font-medium text-ink hover:bg-surface-hover truncate cursor-pointer transition-colors"
                    >
                      {title.trim() || "文档开头"}
                    </button>

                    {headings.length === 0 ? (
                      <p className="px-2 py-1 text-micro text-ink-muted">使用 H1 – H3 标题自动生成章节目录</p>
                    ) : (
                      headings.map((h) => {
                        const isActive = activeHeadingId === h.id;
                        return (
                          <button
                            key={h.id}
                            type="button"
                            data-outline-id={h.id}
                            data-outline-active={isActive ? "true" : undefined}
                            aria-current={isActive ? "location" : undefined}
                            onClick={() => scrollToBlock(h.id)}
                            className={`w-full h-7 pr-2 rounded-sm flex items-center gap-2 text-left text-caption transition-colors cursor-pointer ${
                              h.headingLevel === 3 ? "pl-6" : h.headingLevel === 2 ? "pl-4" : "pl-1.5"
                            } ${isActive ? "text-accent-text font-medium bg-accent-soft/60" : "text-ink-secondary hover:bg-surface-hover hover:text-ink"}`}
                          >
                            <span aria-hidden="true" className={`w-[2px] h-3.5 rounded-pill shrink-0 transition-colors ${isActive ? "bg-accent" : "bg-transparent"}`} />
                            <span className="truncate">{h.content}</span>
                          </button>
                        );
                      })
                    )}
                  </section>

                  <section aria-label="边注" className="pt-3 border-t border-hairline rounded-none space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="text-micro font-medium text-ink-secondary">边注</span>
                        {visibleMarginNotes.length > 0 ? <Badge tone="neutral" size="xs" className="tabular-nums">{visibleMarginNotes.length}</Badge> : null}
                      </div>
                      <div className="flex items-center gap-1">
                        {dismissedMarginIds.size > 0 ? (
                          <Button variant="ghost" size="xs" onClick={() => setShowDismissedMargins((v) => !v)}>
                            {showDismissedMargins ? "隐藏已忽略" : `已忽略 ${dismissedMarginIds.size}`}
                          </Button>
                        ) : null}
                        <Button variant="ghost" size="iconSm" aria-label="刷新边注" disabled={marginNotesLoading} onClick={() => void loadMarginNotes()}>
                          <Icon name="refresh" size="sm" />
                        </Button>
                      </div>
                    </div>

                    {marginNotesError ? (
                      <ErrorBanner title="无法读取边注" message={marginNotesError} onRetry={() => void loadMarginNotes()} />
                    ) : marginNotesLoading && marginNotes.length === 0 ? (
                      <p className="px-1 py-1 text-micro text-ink-muted">正在读取边注…</p>
                    ) : visibleMarginNotes.length === 0 ? (
                      <p className="px-1 py-1 text-micro text-ink-muted">思岚审阅文稿后的建议会静默附在此处</p>
                    ) : (
                      <div className="divide-y divide-hairline">
                        {visibleMarginNotes.map((mn) => {
                          const isRead = readMarginIds.has(mn.id);
                          const isDismissed = dismissedMarginIds.has(mn.id);
                          const statusLabel = isDismissed ? "已忽略" : isRead ? "已读" : MARGIN_NOTE_STATUS_LABELS[mn.status];
                          return (
                            <div key={mn.id} className="py-2.5 space-y-1.5">
                              <div className="flex items-start justify-between gap-2">
                                <span className={`text-caption font-semibold ${isRead || isDismissed ? "text-ink-secondary" : "text-ink"}`}>{mn.title}</span>
                                <Badge tone={!isRead && !isDismissed && mn.status === "open" ? "accent" : "neutral"} size="xs" className="shrink-0">{statusLabel}</Badge>
                              </div>
                              <p className="text-caption text-ink-secondary whitespace-pre-wrap break-words">{mn.body}</p>
                              {mn.evidenceQuote ? <div className="px-2 py-1 rounded-sm bg-recessed text-micro text-ink-muted">「{mn.evidenceQuote}」</div> : null}
                              <div className="flex flex-wrap items-center justify-between gap-2 text-micro text-ink-muted">
                                <span>{MARGIN_NOTE_TRIGGER_LABELS[mn.trigger]}</span>
                                <div className="flex items-center gap-2">
                                  {mn.blockId ? <button type="button" onClick={() => scrollToBlock(mn.blockId!)} className="text-accent-text hover:underline cursor-pointer">定位段落</button> : null}
                                  {!isDismissed ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => setReadMarginIds((prev) => { const next = new Set(prev); if (next.has(mn.id)) next.delete(mn.id); else next.add(mn.id); return next; })}
                                        className="text-ink-secondary hover:text-ink cursor-pointer"
                                      >
                                        {isRead ? "标为未读" : "已读"}
                                      </button>
                                      <button type="button" onClick={() => setDismissedMarginIds((prev) => new Set(prev).add(mn.id))} className="text-ink-muted hover:text-ink cursor-pointer">忽略</button>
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
                <div className="space-y-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-micro font-medium text-ink-secondary">纸张底色</span>
                    <div className="flex items-center gap-2">
                      {PAPER_TONE_OPTIONS.map((opt) => {
                        const active = opt.id === viewPrefs.paperTone;
                        const displayLabel = isDarkTheme ? opt.darkLabel : opt.label;
                        return (
                          <Tooltip key={opt.id} content={displayLabel}>
                            <button
                              type="button"
                              aria-label={displayLabel}
                              aria-pressed={active}
                              data-paper-tone={opt.id}
                              onClick={() => handleSetPaperTone(opt.id)}
                              className={`silan-paper-swatch w-[26px] h-[26px] min-w-[26px] min-h-[26px] rounded-pill border border-subtle transition-shadow cursor-pointer ${
                                active ? "ring-2 ring-accent ring-offset-2 ring-offset-surface" : "hover:border-strong"
                              }`}
                            />
                          </Tooltip>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-hairline rounded-none">
                    <span className="text-micro font-medium text-ink-secondary">页面版宽</span>
                    <SegmentedControl
                      ariaLabel="页面版宽"
                      value={viewPrefs.widePage ? "wide" : "standard"}
                      onValueChange={(val) => handleSetWidePage(val === "wide")}
                      options={[{ value: "standard", label: "标准阅读" }, { value: "wide", label: "宽幅展开" }]}
                    />
                  </div>

                  <div className="space-y-2.5 pt-2.5 border-t border-hairline rounded-none">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-micro font-medium text-ink-secondary">封面画廊</span>
                      <SegmentedControl
                        ariaLabel="侧栏封面来源"
                        value={inspectorCoverMode}
                        onValueChange={setInspectorCoverMode}
                        options={[{ value: "gallery", label: "精选" }, { value: "link", label: "链接" }]}
                      />
                    </div>

                    {inspectorCoverMode === "gallery" ? (
                      <div data-testid="inspector-cover-grid" className="grid grid-cols-3 gap-1.5">
                        {compactCoverTiles.map((opt) => renderCompactCoverTile(opt, false))}
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <div className="flex-1 min-w-0">
                          <Input
                            aria-label="侧栏封面图片链接"
                            size="sm"
                            type="url"
                            value={customCoverInput}
                            onValueChange={(v) => { setCustomCoverInput(v); if (customCoverError) setCustomCoverError(null); }}
                            placeholder="https://..."
                            error={customCoverError ?? undefined}
                          />
                        </div>
                        <Button variant="secondary" size="sm" disabled={!customCoverInput.trim()} onClick={handleApplyCustomCover}>应用</Button>
                      </div>
                    )}
                  </div>
                </div>
              ) : inspectorTab === "collab" ? (
                <Suspense fallback={<p className="text-caption text-ink-muted py-3">正在加载文档协作…</p>}>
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
                <Suspense fallback={<p className="text-caption text-ink-muted py-3">正在加载版本历史…</p>}>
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
