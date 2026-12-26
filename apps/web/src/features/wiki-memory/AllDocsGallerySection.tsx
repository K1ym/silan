import { useMemo, useState } from "react";
import {
  Badge,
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
  Input,
  SegmentedControl,
  type EditorLabels,
} from "@silan/ui";
import {
  ContentCard,
  DocumentOutline,
  FilterBar,
  FloatingDock,
  type ActiveFilter,
  type ContentCardTone,
  type FilterField,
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
  kindKey: "note" | "collection";
  kindLabel: string;
} {
  const lines: string[] = [];
  const checklist: ChecklistPreview[] = [];
  let hasSurface = false;

  for (const blk of note.blocks) {
    if (blk.kind === "surface") {
      hasSurface = true;
      continue;
    }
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
    lines: lines.slice(0, 2),
    checklist: checklist.slice(0, 2),
    kindKey: hasSurface ? "collection" : "note",
    kindLabel: hasSurface ? "结构化合集" : "动态笔记",
  };
}

function buildOutlineForNote(note: WorkbenchNoteItem): OutlineHeading[] {
  const headings: OutlineHeading[] = [
    { id: "doc-top", label: note.title, level: 1, meta: `v${note.revision}` },
  ];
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
        meta: blk.surfaceMeta.totalLabel,
      });
    }
  }
  return headings;
}

interface CraftPaperReaderProps {
  note: WorkbenchNoteItem;
  spaceName: string;
  onBack: () => void;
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
  onBack,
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
    <div data-docs-paper-reader={note.id} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border-hairline bg-card px-4 py-2.5 shadow-xs">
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
          <span aria-hidden="true">/</span>
          <span className="truncate font-medium text-foreground">{note.title}</span>
        </div>

        <div className="flex items-center gap-2">
          <Badge variant="outline" className="tabular-nums">
            第 {note.revision} 版
          </Badge>
          {isDirty ? (
            <Button size="sm" variant="primary" data-docs-paper-save="" onClick={handleSave}>
              保存修改
            </Button>
          ) : null}
          {onOpenInSidepane ? (
            <Button size="sm" variant="secondary" onClick={onOpenInSidepane}>
              在右侧栏打开
            </Button>
          ) : null}
        </div>
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[216px_minmax(0,1fr)]">
        <aside className="rounded-2xl border border-border-hairline bg-card p-3 shadow-xs lg:sticky lg:top-4">
          <DocumentOutline
            title="文档大纲"
            items={outlineItems}
            activeId={activeOutlineId}
            onSelect={(id) => setActiveOutlineId(id)}
          />
        </aside>

        <article className="mx-auto w-full max-w-[780px] rounded-2xl border border-border-hairline bg-card px-6 py-7 shadow-xs sm:px-10 sm:py-9">
          <div className="mb-6 flex flex-col gap-1.5 border-b border-border-hairline pb-4">
            <span className="text-xs text-muted-foreground">
              {spaceName} · {note.updatedAtLabel}更新 · 无框纸面协同编辑
            </span>
            <h2 className="m-0 text-2xl font-semibold tracking-tight text-foreground">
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
                    className="rounded-xl border border-border-hairline bg-muted/40 p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-foreground">
                        {meta?.title ?? seg.block.content}
                      </span>
                      <Badge variant="soft" tone="neutral" className="tabular-nums">
                        {meta?.totalLabel ?? "声明式测算模块"}
                      </Badge>
                    </div>
                    {meta?.formulaSummary ? (
                      <p className="mt-1 text-xs text-muted-foreground">{meta.formulaSummary}</p>
                    ) : null}
                  </div>
                );
              }

              const value = drafts[seg.key] ?? "";
              return (
                <Editor
                  key={`${note.id}-${note.revision}-${seg.key}`}
                  defaultValue={value}
                  format="markdown"
                  labels={EDITOR_LABELS}
                  placeholder="直接输入正文，输入 / 插入标题、待办或引用块，划选文字呼出轻格式条…"
                  onValueChange={(nextMd) => {
                    setDrafts((prev) => ({ ...prev, [seg.key]: nextMd }));
                  }}
                  className="border-0 bg-transparent shadow-none"
                >
                  <EditorBubbleMenu>
                    <EditorMark mark="bold" />
                    <EditorMark mark="italic" />
                    <EditorMark mark="underline" />
                    <EditorToolbarSeparator />
                    <EditorMark mark="code" />
                  </EditorBubbleMenu>
                  <EditorSlashMenu />
                  <EditorContent className="min-h-[120px] p-0 text-[15px] leading-relaxed" />
                </Editor>
              );
            })}
          </div>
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
  const [searchQuery, setSearchQuery] = useState("");
  const [docFilters, setDocFilters] = useState<ActiveFilter[]>([]);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [openedNoteId, setOpenedNoteId] = useState<string | null>(null);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [creating, setCreating] = useState(false);

  const spaceNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of spaces) map.set(s.id, s.name);
    return map;
  }, [spaces]);

  const filterFields = useMemo<FilterField[]>(
    () => [
      {
        key: "space",
        label: "空间",
        options: spaces.map((s) => ({ value: s.id, label: s.name })),
      },
      {
        key: "kind",
        label: "形态",
        options: [
          { value: "note", label: "动态笔记" },
          { value: "collection", label: "结构化合集" },
        ],
      },
    ],
    [spaces],
  );

  const noteCards = useMemo(() => {
    return Object.values(notes).map((note, idx) => {
      const preview = extractNotePreview(note);
      const spaceLabel = spaceNameMap.get(note.spaceId) ?? activeSpace?.name ?? "个人空间";
      return {
        note,
        spaceLabel,
        tone: CARD_TONES[idx % CARD_TONES.length] ?? "none",
        ...preview,
      };
    });
  }, [activeSpace?.name, notes, spaceNameMap]);

  const visibleDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return noteCards.filter((item) => {
      if (q) {
        const hitTitle = item.note.title.toLowerCase().includes(q);
        const hitBody = item.note.blocks.some((b) => b.content.toLowerCase().includes(q));
        if (!hitTitle && !hitBody) return false;
      }
      return docFilters.every((f) =>
        f.key === "space" ? item.note.spaceId === f.value : item.kindKey === f.value,
      );
    });
  }, [docFilters, noteCards, searchQuery]);

  const toggleDocSelect = (id: string) => {
    setSelectedDocIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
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
    return (
      <CraftPaperReader
        note={openedNote}
        spaceName={spaceNameMap.get(openedNote.spaceId) ?? activeSpace?.name ?? "个人空间"}
        onBack={() => setOpenedNoteId(null)}
        onOpenInSidepane={
          onOpenNoteInSidepane ? () => onOpenNoteInSidepane(openedNote.id) : undefined
        }
        onSaveOperations={onSaveNoteOperations}
        onNotify={onNotify}
      />
    );
  }

  return (
    <div data-all-docs-gallery="" className="relative flex flex-col gap-5 pb-14">
      {/* Demo 05 Toolbar: Search + FilterBar + Gallery/List SegmentedControl + New Doc */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="w-56 sm:w-64">
            <Input
              size="sm"
              value={searchQuery}
              onValueChange={setSearchQuery}
              placeholder="搜索文档标题或正文…"
              leading={<Icon name="search" size="xs" />}
              clearable
              aria-label="搜索全部文档"
            />
          </div>
          <FilterBar
            fields={filterFields}
            value={docFilters}
            onValueChange={setDocFilters}
          />
        </div>

        <div className="flex items-center gap-2">
          <span className="hidden font-mono text-xs text-muted-foreground tabular-nums sm:inline">
            {visibleDocs.length} 篇本机文档
          </span>
          <SegmentedControl
            size="sm"
            aria-label="文档视图切换"
            value={docView}
            onValueChange={(v) => setDocView(v === "list" ? "list" : "gallery")}
          >
            <SegmentedControl.Item value="gallery">画廊</SegmentedControl.Item>
            <SegmentedControl.Item value="list">列表</SegmentedControl.Item>
          </SegmentedControl>
          <Button
            size="sm"
            variant="primary"
            leading={<Icon name="plus" size="xs" />}
            data-all-docs-new-btn=""
            onClick={() => setCreateDialogOpen(true)}
          >
            新建
          </Button>
        </div>
      </div>

      {visibleDocs.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-border-hairline bg-card/60 px-6 py-12 text-center">
          <Icon name="file-text" size="md" />
          <p className="text-sm font-medium text-foreground">当前筛选条件下暂无文档</p>
          <p className="text-xs text-muted-foreground">点击右上角「新建」即可创建一篇无框纸面文档。</p>
        </div>
      ) : docView === "gallery" ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {visibleDocs.map(({ note, spaceLabel, tone, lines, checklist, kindLabel }) => {
            const selected = selectedDocIds.includes(note.id);
            return (
              <div
                key={note.id}
                data-doc-gallery-card={note.id}
                className="group/card relative flex flex-col"
              >
                <ContentCard
                  tone={tone}
                  title={note.title}
                  meta={`${kindLabel} · ${note.updatedAtLabel}`}
                  badge={<span aria-hidden="true" className="block size-5 shrink-0" />}
                  fadePreview
                  preview={
                    <div className="flex flex-col gap-2 text-[11.5px] leading-[1.6] text-muted-foreground">
                      {lines.map((line, i) => (
                        <p key={i} className="m-0 line-clamp-3">
                          {line}
                        </p>
                      ))}
                      {checklist.length > 0 ? (
                        <div className="flex flex-col gap-1.5 pt-0.5">
                          {checklist.map((item, i) => (
                            <div key={i} className="flex items-center gap-1.5 text-[11px]">
                              <span
                                aria-hidden="true"
                                className={`inline-flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border ${
                                  item.done
                                    ? "border-primary bg-primary text-primary-foreground"
                                    : "border-border-strong bg-transparent"
                                }`}
                              >
                                {item.done ? (
                                  <Icon name="check" size="xs" className="size-2.5 text-primary-foreground" />
                                ) : null}
                              </span>
                              <span
                                className={`truncate ${
                                  item.done ? "line-through opacity-65" : "text-foreground/85"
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
                  footer={
                    <>
                      <span className="truncate">{spaceLabel}</span>
                      <span className="shrink-0 font-mono tabular-nums">
                        v{note.revision} · {note.blocks.length} 段
                      </span>
                    </>
                  }
                  onClick={() => setOpenedNoteId(note.id)}
                  className={selected ? "h-full ring-2 ring-foreground/45" : "h-full"}
                />

                <button
                  type="button"
                  data-doc-select-btn={note.id}
                  aria-label={selected ? `取消选中 ${note.title}` : `选中 ${note.title}`}
                  aria-pressed={selected}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleDocSelect(note.id);
                  }}
                  className={`absolute right-3.5 top-3.5 z-10 inline-flex size-5 cursor-pointer items-center justify-center rounded-full border transition-all ${
                    selected
                      ? "border-primary bg-primary text-primary-foreground opacity-100"
                      : "border-border-strong bg-card/90 text-transparent opacity-0 group-hover/card:opacity-100"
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
            {visibleDocs.map(({ note, spaceLabel, kindLabel }) => {
              const selected = selectedDocIds.includes(note.id);
              return (
                <div
                  key={note.id}
                  data-doc-list-row={note.id}
                  onClick={() => setOpenedNoteId(note.id)}
                  className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-accent/45"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        checked={selected}
                        onCheckedChange={() => toggleDocSelect(note.id)}
                        aria-label={`选择 ${note.title}`}
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="truncate text-[13.5px] font-medium text-foreground">
                        {note.title}
                      </div>
                      <div className="truncate text-xs text-muted-foreground">
                        {kindLabel} · {note.updatedAtLabel}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-4 text-xs text-muted-foreground">
                    <span>{spaceLabel}</span>
                    <span className="font-mono tabular-nums">v{note.revision}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Demo 05 FloatingDock Bulk Actions Bar */}
      {selectedDocIds.length > 0 ? (
        <div className="sticky bottom-3 z-20 flex justify-center">
          <FloatingDock
            data-docs-floating-dock=""
            count={selectedDocIds.length}
            actions={[
              {
                id: "open",
                label: "打开阅读",
                icon: <Icon name="book-open" size="xs" />,
                onClick: () => {
                  const first = selectedDocIds[0];
                  if (first) setOpenedNoteId(first);
                },
              },
              {
                id: "sidepane",
                label: "侧栏对照",
                icon: <Icon name="panel-right" size="xs" />,
                onClick: () => {
                  const first = selectedDocIds[0];
                  if (first && onOpenNoteInSidepane) onOpenNoteInSidepane(first);
                  else onNotify(`已选中 ${selectedDocIds.length} 篇文档。`);
                },
              },
              {
                id: "export",
                label: "复制 Markdown",
                icon: <Icon name="copy" size="xs" />,
                onClick: () => {
                  const md = selectedDocIds
                    .map((id) => notes[id])
                    .filter((n): n is WorkbenchNoteItem => Boolean(n))
                    .map((n) => `# ${n.title}\n\n${n.blocks.map((b) => b.content).join("\n\n")}`)
                    .join("\n\n---\n\n");
                  if (typeof navigator !== "undefined" && navigator.clipboard) {
                    void navigator.clipboard.writeText(md).catch(() => {});
                  }
                  onNotify(`已复制 ${selectedDocIds.length} 篇文档的 Markdown 内容。`);
                  setSelectedDocIds([]);
                },
              },
            ]}
            onClear={() => setSelectedDocIds([])}
          />
        </div>
      ) : null}

      <Dialog.Root open={createDialogOpen} onOpenChange={setCreateDialogOpen}>
        <Dialog.Portal>
          <Dialog.Content aria-label="新建无框纸面文档">
            <Dialog.Header>
              <div>
                <Dialog.Title>新建文档</Dialog.Title>
                <Dialog.Description>
                  将在「{activeSpace?.name ?? "当前空间"}」中创建一篇无框纸面动态笔记。
                </Dialog.Description>
              </div>
            </Dialog.Header>
            <Dialog.Body>
              <Input
                size="sm"
                value={newTitle}
                onValueChange={setNewTitle}
                placeholder="例如：周末阅读清单、旅行行前核对…"
                aria-label="新文档标题"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleCreateDoc();
                  }
                }}
              />
            </Dialog.Body>
            <Dialog.Footer split>
              <Button variant="secondary" onClick={() => setCreateDialogOpen(false)}>
                取消
              </Button>
              <Button
                variant="primary"
                loading={creating}
                disabled={newTitle.trim().length === 0}
                onClick={() => void handleCreateDoc()}
              >
                创建并编辑
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
