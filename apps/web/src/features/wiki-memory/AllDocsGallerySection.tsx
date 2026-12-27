import { useEffect, useMemo, useState } from "react";
import {
  Button,
  Checkbox,
  Dialog,
  Editor,
  EditorBubbleMenu,
  EditorContent,
  EditorMark,
  EditorSlashMenu,
  EditorToolbarSeparator,
  Icon,
  IconButton,
  Input,
  Menu,
  type EditorLabels,
} from "@silan/ui";
import {
  ContentCard,
  DocumentOutline,
  FloatingDock,
  type ContentCardTone,
  type OutlineHeading,
} from "@silan/ui/components";
import type { NoteEditOperationInput } from "../../transport/types.ts";
import {
  buildInitialDraftMap,
  buildNoteEditOperations,
  normalizeMd,
  partitionNoteBlocks,
} from "../../workbench/note-markdown-codec.ts";
import type { WorkbenchNoteItem, WorkbenchSpaceItem } from "../../workbench/types.ts";

export interface AllDocsGallerySectionProps {
  notes: Readonly<Record<string, WorkbenchNoteItem>>;
  spaces: readonly WorkbenchSpaceItem[];
  activeSpace: WorkbenchSpaceItem | null;
  onOpenNoteInSidepane?: (noteId: string) => void;
  onSaveNoteOperations?: (
    noteId: string,
    operations: readonly NoteEditOperationInput[],
    baseRevision?: number,
  ) => void;
  onCreateQuickNote?: (title: string, spaceId?: string) => Promise<string | null>;
  onNotify: (message: string) => void;
}

const CARD_TONES: readonly ContentCardTone[] = ["none", "mist", "warm", "sage", "stone"];

const EDITOR_LABELS: Partial<EditorLabels> = {
  content: "纸面文档编辑器",
  toolbar: "文本格式工具栏",
  bold: "加粗",
  italic: "斜体",
  underline: "下划线",
  strike: "删除线",
  code: "行内代码",
  paragraph: "正文",
  heading1: "一级标题",
  heading2: "二级标题",
  heading3: "三级标题",
  bulletList: "无序列表",
  orderedList: "有序列表",
  taskList: "待办清单",
  blockquote: "引用块",
  codeBlock: "代码块",
  horizontalRule: "分割线",
  blockType: "块类型",
  link: "链接",
  undo: "撤销",
  redo: "重做",
  commands: "斜杠命令",
  noResults: "没有匹配的块类型",
};

interface ChecklistPreview {
  readonly text: string;
  readonly done: boolean;
}

function extractNotePreview(note: WorkbenchNoteItem): {
  lines: string[];
  checklist: ChecklistPreview[];
} {
  const lines: string[] = [];
  const checklist: ChecklistPreview[] = [];

  for (const blk of note.blocks) {
    if (blk.kind === "surface") continue;
    if (blk.kind === "list") {
      for (const rawLine of blk.content.split(/\r?\n/)) {
        const m = rawLine.trim().match(/^[-*]\s+\[([ xX])\]\s+(.+)$/);
        if (m) {
          checklist.push({ done: m[1]?.toLowerCase() === "x", text: m[2] ?? "" });
        } else if (rawLine.trim()) {
          lines.push(rawLine.trim().replace(/^[-*]\s+/, ""));
        }
      }
      continue;
    }
    const clean = blk.content.replace(/^>\s*/, "").trim();
    if (clean && blk.kind === "paragraph") {
      lines.push(clean);
    }
  }

  return {
    lines: lines.slice(0, 3),
    checklist: checklist.slice(0, 3),
  };
}

function buildOutlineForNote(note: WorkbenchNoteItem): OutlineHeading[] {
  const headings: OutlineHeading[] = [{ id: "doc-top", label: note.title, level: 1 }];
  for (const blk of note.blocks) {
    if (blk.kind === "heading") {
      const lvl = blk.headingLevel === 1 ? 1 : blk.headingLevel === 3 ? 3 : 2;
      headings.push({ id: blk.id, label: blk.content.trim() || "未命名小节", level: lvl });
    } else if (blk.kind === "surface" && blk.surfaceMeta) {
      headings.push({
        id: blk.id,
        label: blk.surfaceMeta.title,
        level: 2,
        kind: "subpage",
      });
    }
  }
  return headings;
}

interface CraftPaperReaderProps {
  note: WorkbenchNoteItem;
  spaceName: string;
  relatedNotes: readonly WorkbenchNoteItem[];
  onBack: () => void;
  onSelectRelatedNote: (noteId: string) => void;
  onOpenInSidepane?: () => void;
  onSaveOperations?: (
    noteId: string,
    operations: readonly NoteEditOperationInput[],
    baseRevision?: number,
  ) => void;
  onNotify: (message: string) => void;
}

function CraftPaperReader({
  note,
  spaceName,
  relatedNotes,
  onBack,
  onSelectRelatedNote,
  onOpenInSidepane,
  onSaveOperations,
  onNotify,
}: CraftPaperReaderProps) {
  const segments = useMemo(() => partitionNoteBlocks(note.blocks), [note.blocks]);
  const initialDrafts = useMemo(() => buildInitialDraftMap(segments), [segments]);
  const [drafts, setDrafts] = useState<Record<string, string>>(initialDrafts);
  const [activeOutlineId, setActiveOutlineId] = useState<string>("doc-top");

  const outlineItems = useMemo(() => buildOutlineForNote(note), [note]);

  const isDirty = useMemo(
    () =>
      Object.keys(initialDrafts).some(
        (key) => normalizeMd(drafts[key] ?? "") !== normalizeMd(initialDrafts[key] ?? ""),
      ),
    [drafts, initialDrafts],
  );

  const handleSelectOutline = (headingId: string) => {
    setActiveOutlineId(headingId);
    const target = document.getElementById(`doc-anchor-${headingId}`);
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    // Fallback: match heading text inside rendered Tiptap prose for multi-block markdown segments
    const heading = outlineItems.find((item) => item.id === headingId);
    if (!heading) return;
    const article = document.querySelector<HTMLElement>(`[data-docs-paper-reader="${note.id}"] article`);
    if (!article) return;
    const match = Array.from(article.querySelectorAll("h1, h2, h3")).find(
      (el) => el.textContent?.trim() === heading.label,
    );
    match?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const handleSave = () => {
    const ops = buildNoteEditOperations(segments, drafts, initialDrafts);
    if (ops.length === 0) {
      onNotify("内容已是最新版本。");
      return;
    }
    if (onSaveOperations) {
      onSaveOperations(note.id, ops, note.revision);
    } else {
      onNotify(`已保存「${note.title}」最新修改。`);
    }
  };

  return (
    <div data-docs-paper-reader={note.id} className="flex flex-col gap-5">
      {/* Ultra-minimal paper top bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <Button
            size="sm"
            variant="ghost"
            leading={<Icon name="arrow-left" size="xs" />}
            data-docs-back-to-gallery=""
            onClick={onBack}
          >
            全部文档
          </Button>
          <span aria-hidden="true">/</span>
          <span className="truncate">{spaceName}</span>
        </div>

        <div className="flex items-center gap-2">
          {isDirty ? (
            <Button size="sm" variant="primary" data-docs-paper-save="" onClick={handleSave}>
              保存
            </Button>
          ) : null}
          {onOpenInSidepane ? (
            <Button
              size="sm"
              variant="ghost"
              data-docs-open-sidepane=""
              onClick={onOpenInSidepane}
            >
              在右侧栏打开
            </Button>
          ) : null}
        </div>
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[204px_minmax(0,1fr)]">
        {outlineItems.length > 1 ? (
          <aside className="hidden lg:sticky lg:top-4 lg:block">
            <DocumentOutline
              title="大纲"
              items={outlineItems}
              activeId={activeOutlineId}
              onSelect={handleSelectOutline}
            />
          </aside>
        ) : (
          <div className="hidden lg:block" aria-hidden="true" />
        )}

        <article className="mx-auto w-full max-w-[760px] rounded-2xl border border-border-hairline bg-card px-6 py-8 shadow-xs sm:px-11 sm:py-10">
          <div id="doc-anchor-doc-top" className="mb-7 flex flex-col gap-1.5">
            <span className="text-xs text-muted-foreground">
              {spaceName} · {note.updatedAtLabel}
            </span>
            <h2 className="m-0 text-2xl font-semibold tracking-tight text-foreground sm:text-[26px]">
              {note.title}
            </h2>
          </div>

          <div className="flex flex-col gap-5">
            {segments.map((seg) => {
              if (seg.type === "surface") {
                const meta = seg.block.surfaceMeta;
                return (
                  <div
                    key={seg.block.id}
                    id={`doc-anchor-${seg.block.id}`}
                    className="rounded-xl border border-border-hairline bg-muted/35 px-4 py-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-foreground">
                        {meta?.title ?? "嵌入式小工具"}
                      </span>
                      {meta?.totalLabel ? (
                        <span className="font-mono text-sm font-semibold text-foreground tabular-nums">
                          {meta.totalLabel}
                        </span>
                      ) : null}
                    </div>
                    {meta?.formulaSummary ? (
                      <p className="mt-1 mb-0 text-xs text-muted-foreground">{meta.formulaSummary}</p>
                    ) : null}
                  </div>
                );
              }

              const firstHeading = seg.blocks.find((b) => b.kind === "heading");
              return (
                <div
                  key={seg.key}
                  id={firstHeading ? `doc-anchor-${firstHeading.id}` : undefined}
                  className="min-w-0"
                >
                  <Editor
                    defaultValue={initialDrafts[seg.key] ?? ""}
                    format="markdown"
                    onValueChange={(md) => setDrafts((prev) => ({ ...prev, [seg.key]: md }))}
                    placeholder="直接书写内容，输入 / 插入结构块…"
                    labels={EDITOR_LABELS}
                    className="border-0 bg-transparent shadow-none"
                  >
                    <EditorContent className="min-h-[120px] px-0 py-0 text-[15px] leading-[1.78]" />
                    <EditorBubbleMenu>
                      <EditorMark mark="bold" />
                      <EditorMark mark="italic" />
                      <EditorMark mark="underline" />
                      <EditorMark mark="strike" />
                      <EditorToolbarSeparator />
                      <EditorMark mark="code" />
                    </EditorBubbleMenu>
                    <EditorSlashMenu />
                  </Editor>
                </div>
              );
            })}
          </div>

          {relatedNotes.length > 0 ? (
            <footer
              data-docs-related-footer=""
              className="mt-10 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border-hairline/70 pt-4 text-xs text-muted-foreground"
            >
              <span>相关文档</span>
              {relatedNotes.map((rel) => (
                <button
                  key={rel.id}
                  type="button"
                  onClick={() => onSelectRelatedNote(rel.id)}
                  className="cursor-pointer rounded px-1 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  · {rel.title}
                </button>
              ))}
            </footer>
          ) : null}
        </article>
      </div>
    </div>
  );
}

export function AllDocsGallerySection({
  notes,
  spaces,
  activeSpace,
  onOpenNoteInSidepane,
  onSaveNoteOperations,
  onCreateQuickNote,
  onNotify,
}: AllDocsGallerySectionProps) {
  const [docView, setDocView] = useState<"gallery" | "list">("gallery");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [spaceFilterId, setSpaceFilterId] = useState<string>("all");
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [openedNoteId, setOpenedNoteId] = useState<string | null>(null);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [creating, setCreating] = useState(false);

  // Clear deleted note selections if notes dictionary shrinks
  useEffect(() => {
    setSelectedDocIds((prev) => prev.filter((id) => Boolean(notes[id])));
  }, [notes]);

  const spaceNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const sp of spaces) map.set(sp.id, sp.name);
    return map;
  }, [spaces]);

  const docEntries = useMemo(() => {
    return Object.values(notes).map((note, idx) => {
      const preview = extractNotePreview(note);
      return {
        note,
        spaceLabel: spaceNameMap.get(note.spaceId) ?? activeSpace?.name ?? "个人空间",
        tone: CARD_TONES[idx % CARD_TONES.length] ?? "none",
        ...preview,
      };
    });
  }, [activeSpace?.name, notes, spaceNameMap]);

  const visibleDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return docEntries.filter((entry) => {
      if (spaceFilterId !== "all" && entry.note.spaceId !== spaceFilterId) return false;
      if (q) {
        const hay = `${entry.note.title} ${entry.lines.join(" ")} ${entry.spaceLabel}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [docEntries, searchQuery, spaceFilterId]);

  const toggleDocSelect = (noteId: string) => {
    setSelectedDocIds((prev) =>
      prev.includes(noteId) ? prev.filter((id) => id !== noteId) : [...prev, noteId],
    );
  };

  const handleCopySelectedMarkdown = () => {
    const selectedNotes = selectedDocIds
      .map((id) => notes[id])
      .filter((n): n is WorkbenchNoteItem => Boolean(n));
    if (selectedNotes.length === 0) return;
    const md = selectedNotes
      .map(
        (n) =>
          `# ${n.title}\n\n${n.blocks
            .filter((b) => b.kind !== "surface")
            .map((b) => b.content)
            .join("\n\n")}`,
      )
      .join("\n\n---\n\n");
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(md).catch(() => {});
    }
    onNotify(`已复制 ${selectedNotes.length} 篇文档。`);
  };

  const handleCreateDoc = async () => {
    const clean = newTitle.trim();
    if (!clean || creating) return;
    setCreating(true);
    try {
      const createdId = await onCreateQuickNote?.(clean, activeSpace?.id);
      setNewTitle("");
      setCreateDialogOpen(false);
      if (createdId) {
        setOpenedNoteId(createdId);
      }
    } finally {
      setCreating(false);
    }
  };

  const openedNote = openedNoteId ? notes[openedNoteId] ?? null : null;
  if (openedNote) {
    const relatedNotes = Object.values(notes)
      .filter((n) => n.id !== openedNote.id && n.spaceId === openedNote.spaceId)
      .slice(0, 4);
    return (
      <CraftPaperReader
        key={`${openedNote.id}:${openedNote.revision}`}
        note={openedNote}
        spaceName={spaceNameMap.get(openedNote.spaceId) ?? activeSpace?.name ?? "个人空间"}
        relatedNotes={relatedNotes}
        onBack={() => setOpenedNoteId(null)}
        onSelectRelatedNote={(nextId) => setOpenedNoteId(nextId)}
        onOpenInSidepane={
          onOpenNoteInSidepane ? () => onOpenNoteInSidepane(openedNote.id) : undefined
        }
        onSaveOperations={onSaveNoteOperations}
        onNotify={onNotify}
      />
    );
  }

  const activeFilterSpaceName =
    spaceFilterId !== "all" ? spaceNameMap.get(spaceFilterId) ?? null : null;

  return (
    <div data-all-docs-gallery="" className="relative flex flex-col gap-5 pb-16">
      {/* 1:1 Craft All Docs Header — ONLY title + view toggle + New + ··· menu */}
      <header className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <h1 className="wb-page-title">全部文档</h1>
          {activeFilterSpaceName ? (
            <button
              type="button"
              onClick={() => setSpaceFilterId("all")}
              className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-accent px-2.5 py-0.5 text-xs text-foreground transition-colors hover:bg-accent/80"
            >
              <span>{activeFilterSpaceName}</span>
              <Icon name="x" size="xs" />
            </button>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div
            role="group"
            aria-label="视图方式"
            className="inline-flex items-center rounded-lg border border-border-hairline bg-card p-0.5"
          >
            <IconButton
              size="sm"
              variant="ghost"
              aria-label="画廊视图"
              aria-pressed={docView === "gallery"}
              data-docs-view-gallery=""
              className={docView === "gallery" ? "bg-fill-active text-foreground" : ""}
              onClick={() => setDocView("gallery")}
            >
              <Icon name="grid" size="xs" />
            </IconButton>
            <IconButton
              size="sm"
              variant="ghost"
              aria-label="列表视图"
              aria-pressed={docView === "list"}
              data-docs-view-list=""
              className={docView === "list" ? "bg-fill-active text-foreground" : ""}
              onClick={() => setDocView("list")}
            >
              <Icon name="align-left" size="xs" />
            </IconButton>
          </div>

          <Button
            size="sm"
            variant="primary"
            leading={<Icon name="plus" size="xs" />}
            data-all-docs-new-btn=""
            onClick={() => setCreateDialogOpen(true)}
          >
            新建
          </Button>

          <Menu.Root>
            <Menu.Trigger
              render={
                <IconButton
                  size="sm"
                  variant="ghost"
                  aria-label="更多文档选项"
                  data-all-docs-more-btn=""
                >
                  <Icon name="more-horizontal" size="xs" />
                </IconButton>
              }
            />
            <Menu.Portal>
              <Menu.Content align="end" sideOffset={6} className="w-48">
                <Menu.Item
                  leading={<Icon name="search" size="xs" />}
                  onSelect={() => setSearchOpen((prev) => !prev)}
                >
                  {searchOpen ? "收起搜索栏" : "筛选文档…"}
                </Menu.Item>
                <Menu.Separator />
                <Menu.Group>
                  <Menu.GroupLabel>按空间查看</Menu.GroupLabel>
                  <Menu.Item
                    shortcut={spaceFilterId === "all" ? "✓" : undefined}
                    onSelect={() => setSpaceFilterId("all")}
                  >
                    全部空间
                  </Menu.Item>
                  {spaces
                    .filter((s) => !s.archived)
                    .map((sp) => (
                      <Menu.Item
                        key={sp.id}
                        shortcut={spaceFilterId === sp.id ? "✓" : undefined}
                        onSelect={() => setSpaceFilterId(sp.id)}
                      >
                        {sp.name}
                      </Menu.Item>
                    ))}
                </Menu.Group>
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>
        </div>
      </header>

      {/* On-demand search bar — hidden by default (zero permanent inputs!) */}
      {searchOpen ? (
        <div className="flex items-center gap-2">
          <div className="w-full max-w-sm">
            <Input
              size="sm"
              value={searchQuery}
              onValueChange={setSearchQuery}
              placeholder="输入标题或关键词…"
              leading={<Icon name="search" size="xs" />}
              clearable
              aria-label="搜索全部文档"
            />
          </div>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setSearchQuery("");
              setSearchOpen(false);
            }}
          >
            收起
          </Button>
        </div>
      ) : null}

      {visibleDocs.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-border-hairline bg-card/60 px-6 py-14 text-center">
          <Icon name="file-text" size="md" />
          <p className="m-0 text-sm font-medium text-foreground">这里还没有文档</p>
          <p className="m-0 text-xs text-muted-foreground">点击右上角「新建」写下第一篇。</p>
        </div>
      ) : docView === "gallery" ? (
        <div
          data-docs-gallery-grid=""
          className="grid grid-cols-2 gap-3.5 sm:gap-4 lg:grid-cols-3"
        >
          {visibleDocs.map(({ note, spaceLabel, tone, lines, checklist }) => {
            const selected = selectedDocIds.includes(note.id);
            return (
              <div
                key={note.id}
                data-doc-gallery-card={note.id}
                className="group/card relative flex min-w-0 flex-col"
              >
                <ContentCard
                  tone={tone}
                  title={note.title}
                  meta={note.updatedAtLabel}
                  badge={<span aria-hidden="true" className="block size-5 shrink-0" />}
                  fadePreview
                  preview={
                    <div className="flex flex-col gap-2 text-[12px] leading-[1.65] text-muted-foreground">
                      {lines.map((line, i) => (
                        <p key={i} className="m-0 line-clamp-3">
                          {line}
                        </p>
                      ))}
                      {checklist.length > 0 ? (
                        <div className="flex flex-col gap-1.5 pt-0.5">
                          {checklist.map((item, i) => (
                            <div key={i} className="flex items-center gap-1.5 text-[11.5px]">
                              <span
                                aria-hidden="true"
                                className={`inline-flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border ${
                                  item.done
                                    ? "border-primary bg-primary text-primary-foreground"
                                    : "border-border-strong bg-transparent"
                                }`}
                              >
                                {item.done ? (
                                  <Icon
                                    name="check"
                                    size="xs"
                                    className="size-2.5 text-primary-foreground"
                                  />
                                ) : null}
                              </span>
                              <span
                                className={`truncate ${
                                  item.done ? "line-through opacity-60" : "text-foreground/85"
                                }`}
                              >
                                {item.text}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  }
                  footer={<span className="truncate text-[11px] opacity-80">{spaceLabel}</span>}
                  onClick={() => setOpenedNoteId(note.id)}
                  className={selected ? "h-full ring-2 ring-foreground/45" : "h-full"}
                />

                {/* [m1] Accessible & touch-discoverable multi-select circle */}
                <button
                  type="button"
                  data-doc-select-btn={note.id}
                  aria-label={selected ? `取消选中 ${note.title}` : `选中 ${note.title}`}
                  aria-pressed={selected}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleDocSelect(note.id);
                  }}
                  className={`absolute right-3 top-3 z-10 inline-flex size-5 cursor-pointer items-center justify-center rounded-full border transition-all focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    selected
                      ? "border-primary bg-primary text-primary-foreground opacity-100"
                      : "border-border-strong/80 bg-card/90 text-transparent opacity-65 hover:border-foreground/50 md:opacity-0 md:group-hover/card:opacity-100"
                  }`}
                >
                  <Icon name="check" size="xs" />
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-border-hairline bg-card shadow-xs">
          <div className="divide-y divide-border/60">
            {visibleDocs.map(({ note, spaceLabel }) => {
              const selected = selectedDocIds.includes(note.id);
              return (
                <div
                  key={note.id}
                  data-doc-list-row={note.id}
                  className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/35"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <Checkbox
                      checked={selected}
                      onCheckedChange={() => toggleDocSelect(note.id)}
                      aria-label={`选中 ${note.title}`}
                    />
                    <button
                      type="button"
                      onClick={() => setOpenedNoteId(note.id)}
                      className="flex min-w-0 flex-1 cursor-pointer flex-col text-left"
                    >
                      <span className="truncate text-sm font-medium text-foreground">
                        {note.title}
                      </span>
                      <span className="truncate text-xs text-muted-foreground">{spaceLabel}</span>
                    </button>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {note.updatedAtLabel}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Batch FloatingDock */}
      {selectedDocIds.length > 0 ? (
        <div className="sticky bottom-3 z-20 flex justify-center">
          <FloatingDock
            data-docs-floating-dock=""
            count={selectedDocIds.length}
            onClear={() => setSelectedDocIds([])}
            actions={[
              ...(selectedDocIds.length === 1
                ? [
                    {
                      id: "open",
                      label: "打开阅读",
                      icon: <Icon name="book-open" size="xs" />,
                      onClick: () => {
                        const id = selectedDocIds[0];
                        if (id) {
                          setSelectedDocIds([]);
                          setOpenedNoteId(id);
                        }
                      },
                    },
                  ]
                : []),
              ...(onOpenNoteInSidepane && selectedDocIds[0]
                ? [
                    {
                      id: "sidepane",
                      label: "侧栏打开",
                      icon: <Icon name="panel-right" size="xs" />,
                      onClick: () => {
                        const id = selectedDocIds[0];
                        if (id) onOpenNoteInSidepane(id);
                      },
                    },
                  ]
                : []),
              {
                id: "copy",
                label: "复制文本",
                icon: <Icon name="copy" size="xs" />,
                onClick: handleCopySelectedMarkdown,
              },
            ]}
          />
        </div>
      ) : null}

      {/* New Document Dialog */}
      <Dialog.Root open={createDialogOpen} onOpenChange={setCreateDialogOpen}>
        <Dialog.Portal>
          <Dialog.Content aria-label="新建文档" data-all-docs-create-dialog="">
            <Dialog.Header>
              <div>
                <Dialog.Title>新建文档</Dialog.Title>
                <Dialog.Description>保存于「{activeSpace?.name ?? "当前空间"}」。</Dialog.Description>
              </div>
            </Dialog.Header>
            <Dialog.Body>
              <Input
                size="sm"
                value={newTitle}
                onValueChange={setNewTitle}
                placeholder="输入文档标题…"
                aria-label="新文档标题"
                data-all-docs-title-input=""
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleCreateDoc();
                  }
                }}
              />
            </Dialog.Body>
            <Dialog.Footer>
              <Button size="sm" variant="ghost" onClick={() => setCreateDialogOpen(false)}>
                取消
              </Button>
              <Button
                size="sm"
                variant="primary"
                loading={creating}
                disabled={newTitle.trim().length === 0}
                data-all-docs-create-confirm=""
                onClick={() => void handleCreateDoc()}
              >
                创建
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
