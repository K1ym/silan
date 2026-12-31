import { useEffect, useMemo, useRef, useState } from "react";
import type { CanvasDocument, NoteBlock, NoteBlockKind, NoteDocument } from "@silan/contracts";
import {
  Badge,
  Button,
  EmptyState,
  FloatingSidePanel,
  Icon,
  Input,
  SegmentedControl,
  SelectField,
  Switch,
  Tabs,
  Textarea,
  type SelectFieldOption,
} from "@silan/ui/components";
import type { InfiniteCanvasNode } from "@silan/ui/patterns";
import {
  DEGRADED_TRANSCLUSION_LABELS,
  type CanvasNodeCardData,
} from "../lib/canvas-adapter.ts";
import { silanApi } from "../transport/api.ts";
import {
  RightRailPortal,
  useIsRightRailPortaled,
  useRegisterRightRailTabs,
} from "./RightRailPortal.tsx";

type CanvasInspectorTab = "add" | "nodes" | "style" | "info";

const WHOLE_NOTE_OPTION = "__whole_note__";

const BLOCK_KIND_LABELS: Readonly<Record<NoteBlockKind, string>> = {
  paragraph: "段落",
  heading: "标题",
  list: "清单",
  quote: "引述",
  code: "代码",
  divider: "分隔线",
  table: "表格",
  surface: "工具",
};

interface PickerFileHandle { getFile(): Promise<File>; }
interface PickerCapableWindow {
  showOpenFilePicker?: (opts?: {
    multiple?: boolean;
    types?: Array<{ description?: string; accept: Record<string, string[]> }>;
  }) => Promise<PickerFileHandle[]>;
}

function pickCanvasFileImperatively(): Promise<File | null> {
  return new Promise((resolve) => {
    if (typeof document === "undefined") {
      resolve(null);
      return;
    }
    const el = document.createElement("input");
    el.type = "file";
    el.accept = ".canvas,application/json";
    el.style.display = "none";
    const done = (file: File | null) => {
      el.remove();
      resolve(file);
    };
    el.addEventListener("change", () => done(el.files?.[0] ?? null), { once: true });
    el.addEventListener("cancel", () => done(null), { once: true });
    document.body.appendChild(el);
    el.click();
  });
}

export interface CanvasInspectorPanelProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly canvas: CanvasDocument;
  readonly infiniteNodes: readonly InfiniteCanvasNode<CanvasNodeCardData>[];
  readonly notes: readonly NoteDocument[];
  readonly selectedNodeId: string | null;
  readonly showGrid: boolean;
  readonly saving: boolean;
  readonly onSelectNode: (nodeId: string) => void;
  readonly onAddTextNode: (text: string) => Promise<void>;
  readonly onAddGroup: (label: string) => Promise<void>;
  readonly onCiteNote: (
    note: NoteDocument,
    refBlock?: Pick<NoteBlock, "id" | "content"> | null,
  ) => Promise<void>;
  readonly onDeleteNode: (nodeId: string) => void;
  readonly onOpenNote: (noteId: string) => void;
  readonly onShowGridChange: (show: boolean) => void;
  readonly onExportCanvas: () => Promise<void>;
  readonly onImportCanvas?: (file: File) => Promise<void>;
  readonly onDeleteCanvas: () => Promise<void>;
}

export function CanvasInspectorPanel({
  open,
  onOpenChange,
  canvas,
  infiniteNodes,
  notes,
  selectedNodeId,
  showGrid,
  saving,
  onSelectNode,
  onAddTextNode,
  onAddGroup,
  onCiteNote,
  onDeleteNode,
  onOpenNote,
  onShowGridChange,
  onExportCanvas,
  onImportCanvas,
  onDeleteCanvas,
}: CanvasInspectorPanelProps) {
  const [inspectorTab, setInspectorTab] = useState<CanvasInspectorTab>("add");
  const [newCardText, setNewCardText] = useState("");
  const [newGroupLabel, setNewGroupLabel] = useState("");
  const [selectedNoteId, setSelectedNoteId] = useState<string>(() => notes[0]?.id ?? "");
  const [selectedBlockId, setSelectedBlockId] = useState<string>(WHOLE_NOTE_OPTION);
  const [fetchedBlocksByNote, setFetchedBlocksByNote] = useState<Record<string, NoteBlock[]>>({});
  const fetchedNoteIdsRef = useRef(new Set<string>());
  const [loadingBlocks, setLoadingBlocks] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setConfirmDelete(false);
  }, [canvas.id]);

  useEffect(() => {
    setSelectedNoteId((prev) =>
      notes.some((n) => n.id === prev) ? prev : (notes[0]?.id ?? ""),
    );
  }, [notes]);

  const activeNote = useMemo(
    () => notes.find((n) => n.id === selectedNoteId) ?? null,
    [notes, selectedNoteId],
  );

  useEffect(() => {
    setSelectedBlockId(WHOLE_NOTE_OPTION);
  }, [activeNote?.id]);

  useEffect(() => {
    if (!activeNote) return;
    if (activeNote.blocks.length > 0 || fetchedNoteIdsRef.current.has(activeNote.id)) return;
    let cancelled = false;
    fetchedNoteIdsRef.current.add(activeNote.id);
    setLoadingBlocks(true);
    void silanApi
      .getNote(canvas.spaceId, activeNote.id)
      .then((res) => {
        if (cancelled || !res?.note) return;
        setFetchedBlocksByNote((prev) => ({
          ...prev,
          [activeNote.id]: [...res.note.blocks],
        }));
      })
      .catch(() => {
        fetchedNoteIdsRef.current.delete(activeNote.id);
      })
      .finally(() => {
        if (!cancelled) setLoadingBlocks(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeNote, canvas.spaceId]);

  const activeNoteBlocks = useMemo(() => {
    if (!activeNote) return [];
    const list =
      activeNote.blocks.length > 0
        ? activeNote.blocks
        : (fetchedBlocksByNote[activeNote.id] ?? []);
    return [...list].sort((a, b) => a.position - b.position);
  }, [activeNote, fetchedBlocksByNote]);

  const noteSelectOptions = useMemo<SelectFieldOption[]>(
    () => notes.map((n) => ({ value: n.id, label: n.title })),
    [notes],
  );

  const blockSelectOptions = useMemo<SelectFieldOption[]>(
    () => [
      { value: WHOLE_NOTE_OPTION, label: "整篇笔记摘要卡片" },
      ...activeNoteBlocks.map((b, idx) => {
        const clean = b.content.replace(/\s+/g, " ").trim();
        const preview = clean.length > 26 ? `${clean.slice(0, 26)}…` : clean || "空白段落";
        return {
          value: b.id,
          label: `#${idx + 1} [${BLOCK_KIND_LABELS[b.kind]}] ${preview}`,
        };
      }),
    ],
    [activeNoteBlocks],
  );

  const closeOnNarrowScreen = () => {
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      onOpenChange(false);
    }
  };

  const handleAddText = async () => {
    await onAddTextNode(newCardText);
    setNewCardText("");
    closeOnNarrowScreen();
  };

  const handleAddGroup = async () => {
    await onAddGroup(newGroupLabel);
    setNewGroupLabel("");
    closeOnNarrowScreen();
  };

  const handleCiteSelected = async () => {
    if (!activeNote) return;
    const chosenBlock =
      selectedBlockId !== WHOLE_NOTE_OPTION
        ? (activeNoteBlocks.find((b) => b.id === selectedBlockId) ?? null)
        : null;
    await onCiteNote(activeNote, chosenBlock);
    closeOnNarrowScreen();
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      await onExportCanvas();
    } finally {
      setExporting(false);
    }
  };

  const handleImport = async () => {
    if (!onImportCanvas) return;
    const picker = typeof window !== "undefined" ? (window as PickerCapableWindow).showOpenFilePicker : undefined;
    let file: File | null = null;
    try {
      if (typeof picker === "function") {
        const handles = await picker({
          multiple: false,
          types: [{ description: "通用画布 (.canvas)", accept: { "application/json": [".canvas", ".json"] } }],
        });
        file = (await handles[0]?.getFile()) ?? null;
      } else {
        file = await pickCanvasFileImperatively();
      }
    } catch {
      return;
    }
    if (!file) return;
    setImporting(true);
    try {
      await onImportCanvas(file);
    } finally {
      setImporting(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await onDeleteCanvas();
    } finally {
      setDeleting(false);
    }
  };

  const isPortaled = useIsRightRailPortaled();
  const portalTabReg = useMemo(
    () =>
      isPortaled && open
        ? {
            items: [{ id: "nodes", label: "节点", count: infiniteNodes.length }] as const,
            activeId: "nodes",
            onSelect: () => {},
          }
        : null,
    [infiniteNodes.length, isPortaled, open],
  );
  useRegisterRightRailTabs(portalTabReg);

  return (
    <RightRailPortal>
      <FloatingSidePanel
        open={open}
        onOpenChange={onOpenChange}
        title="画布卡片与设置"
        width="sm"
      >
        <div className="h-full flex flex-col px-4 pt-4 pb-6 select-none overflow-y-auto">
          {!isPortaled ? (
            <div className="flex items-center justify-between gap-2 pb-1 shrink-0">
              <Tabs
                variant="underline"
                size="sm"
                ariaLabel="画布检查器"
                value={inspectorTab}
                onValueChange={(v) => setInspectorTab(v as CanvasInspectorTab)}
                items={[
                  { value: "add", label: "添加" },
                  { value: "nodes", label: "节点", count: infiniteNodes.length },
                  { value: "style", label: "样式" },
                  { value: "info", label: "信息" },
                ]}
              />
            </div>
          ) : (
            <div className="pb-2 shrink-0">
              <SegmentedControl
                ariaLabel="画布面板视图"
                value={inspectorTab}
                onValueChange={(v) => setInspectorTab(v as CanvasInspectorTab)}
                options={[
                  { value: "add", label: "添加" },
                  { value: "nodes", label: `节点 (${infiniteNodes.length})` },
                  { value: "style", label: "样式" },
                  { value: "info", label: "信息" },
                ]}
              />
            </div>
          )}

          <div className="pt-3 space-y-6">
            {inspectorTab === "add" ? (
              <>
                <div className="space-y-3">
                  <Textarea
                    label="新增文字卡片"
                    value={newCardText}
                    onValueChange={setNewCardText}
                    rows={3}
                    placeholder="记下一条想法或结论…"
                  />
                  <Button
                    variant="primary"
                    size="sm"
                    className="w-full justify-center"
                    disabled={saving || !newCardText.trim()}
                    onClick={() => void handleAddText()}
                  >
                    <Icon name="plus" size="sm" />
                    放到画布
                  </Button>
                </div>

                <div className="space-y-3 pt-4 border-t border-hairline">
                  <Input
                    label="添加分组框"
                    size="sm"
                    value={newGroupLabel}
                    onValueChange={setNewGroupLabel}
                    placeholder="例如：核心假设、待验证"
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    className="w-full justify-center"
                    disabled={saving}
                    onClick={() => void handleAddGroup()}
                  >
                    <Icon name="group" size="sm" />
                    添加分组框
                  </Button>
                </div>

                <div className="space-y-3 pt-4 border-t border-hairline">
                  <div className="text-caption font-medium text-ink-secondary">
                    引用笔记与实时段落
                  </div>
                  {notes.length === 0 ? (
                    <EmptyState
                      compact
                      icon="fileText"
                      title="本空间暂无笔记"
                    />
                  ) : (
                    <div className="space-y-2">
                      <SelectField
                        ariaLabel="选择要引用的笔记"
                        value={selectedNoteId}
                        onValueChange={setSelectedNoteId}
                        options={noteSelectOptions}
                      />
                      <SelectField
                        ariaLabel="选择引用范围或段落"
                        value={selectedBlockId}
                        onValueChange={setSelectedBlockId}
                        options={blockSelectOptions}
                        disabled={loadingBlocks}
                      />
                      {loadingBlocks ? (
                        <p className="text-micro text-ink-muted">正在读取笔记段落…</p>
                      ) : null}
                      <Button
                        variant="secondary"
                        size="sm"
                        className="w-full justify-center"
                        disabled={saving || !activeNote}
                        onClick={() => void handleCiteSelected()}
                      >
                        <Icon name={selectedBlockId === WHOLE_NOTE_OPTION ? "fileText" : "link"} size="sm" />
                        {selectedBlockId === WHOLE_NOTE_OPTION
                          ? "引用整篇笔记到画布"
                          : "嵌入实时段落卡片"}
                      </Button>
                    </div>
                  )}
                </div>
              </>
            ) : inspectorTab === "nodes" ? (
              <div className="space-y-2">
                {infiniteNodes.length === 0 ? (
                  <EmptyState
                    compact
                    icon="layers"
                    title="画布还没有节点"
                  />
                ) : (
                  infiniteNodes.map((node) => {
                    const data = node.data;
                    const isSelected = selectedNodeId === node.id;
                    const iconName =
                      node.kind === "group"
                        ? "group"
                        : node.kind === "note"
                          ? data?.refBlockId
                            ? "link"
                            : "fileText"
                          : node.kind === "file"
                            ? "file"
                            : node.kind === "link"
                              ? "link"
                              : node.kind === "surface"
                                ? "wrench"
                                : "layers";
                    const degradedStatus =
                      data?.transclusion && data.transclusion.status !== "resolved"
                        ? data.transclusion.status
                        : null;
                    return (
                      <div
                        key={node.id}
                        className={`w-full px-3 py-2 rounded-control flex items-center justify-between gap-2 text-caption transition-colors ${
                          isSelected
                            ? "bg-accent-soft text-accent-text font-medium"
                            : "bg-recessed text-ink hover:bg-surface-hover"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onSelectNode(node.id)}
                          className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
                        >
                          <Icon name={iconName} size="sm" className="text-ink-muted shrink-0" />
                          <span className="truncate">
                            {data?.title ?? data?.body ?? node.label ?? "卡片"}
                          </span>
                          {degradedStatus ? (
                            <Badge
                              tone={degradedStatus === "access_denied" ? "danger" : "confirm"}
                              size="xs"
                            >
                              {DEGRADED_TRANSCLUSION_LABELS[degradedStatus].badge}
                            </Badge>
                          ) : data?.refBlockId ? (
                            <Badge tone="accent" size="xs">
                              实时段落
                            </Badge>
                          ) : null}
                        </button>
                        <div className="flex items-center gap-1 shrink-0">
                          {data?.refNoteId && degradedStatus !== "access_denied" ? (
                            <button
                              type="button"
                              aria-label="打开原稿"
                              title="打开原稿"
                              onClick={() => onOpenNote(data.refNoteId!)}
                              className="size-6 rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-accent hover:bg-accent-soft transition-colors cursor-pointer"
                            >
                              <Icon name="externalLink" size="sm" />
                            </button>
                          ) : null}
                          <button
                            type="button"
                            aria-label="删除该节点"
                            onClick={() => onDeleteNode(node.id)}
                            className="size-6 rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-danger hover:bg-danger-surface transition-colors cursor-pointer"
                          >
                            <Icon name="trash" size="sm" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            ) : inspectorTab === "style" ? (
              <div className="flex items-center justify-between py-1">
                <span className="text-caption font-medium text-ink-secondary">显示细点网格</span>
                <Switch checked={showGrid} onCheckedChange={onShowGridChange} ariaLabel="显示细点网格" />
              </div>
            ) : (
              <div className="space-y-4">
                <div className="rounded-control bg-recessed p-4 space-y-3 text-caption">
                  <div className="flex justify-between">
                    <span className="text-ink-muted">当前版本</span>
                    <span className="text-ink font-medium">第 {canvas.revision} 版</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-ink-muted">节点数量</span>
                    <span className="text-ink font-medium tabular-nums">{canvas.nodes.length}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-ink-muted">连线数量</span>
                    <span className="text-ink font-medium tabular-nums">{canvas.edges.length}</span>
                  </div>
                </div>

                <div className="space-y-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    className="w-full justify-center"
                    disabled={exporting}
                    onClick={() => void handleExport()}
                  >
                    <Icon name="download" size="sm" />
                    {exporting ? "导出中…" : "导出通用画布（.canvas）"}
                  </Button>
                  {onImportCanvas ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      className="w-full justify-center"
                      disabled={importing}
                      onClick={() => void handleImport()}
                    >
                      <Icon name="folderOpen" size="sm" />
                      {importing ? "导入中…" : "导入通用画布（.canvas）"}
                    </Button>
                  ) : null}

                  {!confirmDelete ? (
                    <Button
                      variant="danger"
                      size="sm"
                      className="w-full justify-center"
                      onClick={() => setConfirmDelete(true)}
                    >
                      <Icon name="trash" size="sm" />
                      删除此画布
                    </Button>
                  ) : (
                    <div className="rounded-control bg-danger-surface p-3 space-y-2">
                      <p className="text-micro text-danger font-medium">
                        删除后将无法恢复此画布的排布与连线（引用的笔记不受影响）。
                      </p>
                      <div className="flex items-center gap-2">
                        <Button
                          variant="danger"
                          size="xs"
                          className="flex-1 justify-center"
                          disabled={deleting}
                          onClick={() => void handleDelete()}
                        >
                          {deleting ? "删除中…" : "确认删除"}
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => setConfirmDelete(false)}
                        >
                          取消
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </FloatingSidePanel>
    </RightRailPortal>
  );
}
