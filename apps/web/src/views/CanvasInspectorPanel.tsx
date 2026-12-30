import { useEffect, useState } from "react";
import type { CanvasDocument, NoteDocument } from "@silan/contracts";
import {
  Button,
  EmptyState,
  FloatingSidePanel,
  Icon,
  Input,
  Switch,
  Tabs,
  Textarea,
} from "@silan/ui/components";
import type { InfiniteCanvasNode } from "@silan/ui/patterns";
import type { CanvasNodeCardData } from "../lib/canvas-adapter.ts";
import { RightRailPortal } from "./RightRailPortal.tsx";

type CanvasInspectorTab = "add" | "nodes" | "style" | "info";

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
  readonly onCiteNote: (note: NoteDocument) => Promise<void>;
  readonly onDeleteNode: (nodeId: string) => void;
  readonly onOpenNote: (noteId: string) => void;
  readonly onShowGridChange: (show: boolean) => void;
  readonly onExportCanvas: () => Promise<void>;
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
  onDeleteCanvas,
}: CanvasInspectorPanelProps) {
  const [inspectorTab, setInspectorTab] = useState<CanvasInspectorTab>("add");
  const [newCardText, setNewCardText] = useState("");
  const [newGroupLabel, setNewGroupLabel] = useState("");
  const [exporting, setExporting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setConfirmDelete(false);
  }, [canvas.id]);

  const closeOnNarrowScreen = () => {
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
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

  const handleCite = async (note: NoteDocument) => {
    await onCiteNote(note);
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

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await onDeleteCanvas();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <RightRailPortal>
      <FloatingSidePanel
        open={open}
        onOpenChange={onOpenChange}
        title="画布卡片与设置"
        width="sm"
      >
        <div className="h-full flex flex-col px-4 pt-4 pb-6 select-none overflow-y-auto">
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
            <Button
              variant="ghost"
              size="icon"
              aria-label="关闭画布右侧栏"
              onClick={() => onOpenChange(false)}
            >
              <Icon name="x" size="sm" />
            </Button>
          </div>

          <div className="pt-4 space-y-6">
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

                <div className="space-y-2.5 pt-4 border-t border-hairline">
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

                <div className="space-y-2 pt-4 border-t border-hairline">
                  <div className="text-caption font-medium text-ink-secondary">引用本空间动态笔记</div>
                  {notes.length === 0 ? (
                    <EmptyState
                      compact
                      icon="fileText"
                      title="本空间暂无动态笔记"
                      description="先创建动态笔记，再一键引用到画布中建立关系。"
                    />
                  ) : (
                    <div className="space-y-2">
                      {notes.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => void handleCite(n)}
                          className="w-full px-3 py-2 rounded-control bg-recessed hover:bg-surface-hover flex items-center justify-between gap-2 text-left text-caption text-ink transition-colors cursor-pointer"
                        >
                          <span className="inline-flex items-center gap-2 min-w-0">
                            <Icon name="fileText" size="sm" className="text-ink-muted shrink-0" />
                            <span className="truncate">{n.title}</span>
                          </span>
                          <Icon name="plus" size="sm" className="text-accent shrink-0" />
                        </button>
                      ))}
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
                    description="切换到「添加」放置文字卡片、分组框或引用动态笔记。"
                  />
                ) : (
                  infiniteNodes.map((node) => {
                    const data = node.data;
                    const isSelected = selectedNodeId === node.id;
                    const iconName =
                      node.kind === "group"
                        ? "group"
                        : node.kind === "note"
                          ? "fileText"
                          : node.kind === "file"
                            ? "file"
                            : node.kind === "link"
                              ? "link"
                              : node.kind === "surface"
                                ? "wrench"
                                : "layers";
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
                          onClick={() => {
                            onSelectNode(node.id);
                            if (data?.refNoteId) onOpenNote(data.refNoteId);
                          }}
                          className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
                        >
                          <Icon name={iconName} size="sm" className="text-ink-muted shrink-0" />
                          <span className="truncate">{data?.title ?? data?.body ?? node.label ?? "卡片"}</span>
                        </button>
                        <button
                          type="button"
                          aria-label="删除该节点"
                          onClick={() => onDeleteNode(node.id)}
                          className="size-6 rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-danger hover:bg-danger-surface transition-colors cursor-pointer shrink-0"
                        >
                          <Icon name="trash" size="sm" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            ) : inspectorTab === "style" ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between py-1">
                  <span className="text-caption font-medium text-ink-secondary">显示细点网格</span>
                  <Switch checked={showGrid} onCheckedChange={onShowGridChange} ariaLabel="显示细点网格" />
                </div>
                <p className="text-caption text-ink-muted leading-relaxed">
                  拖动卡片或分组框调整二维排布；悬停卡片四边出现连接点，拖拽即可连线；选中节点或连线后按 Backspace / Delete 可删除，双击分组标题可直接改名。
                </p>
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
                  <div className="flex justify-between">
                    <span className="text-ink-muted">格式兼容</span>
                    <span className="text-ink">JSON Canvas 1.0</span>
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
                    {exporting ? "导出中…" : "导出 .canvas 文件"}
                  </Button>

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
                    <div className="rounded-control border border-hairline bg-danger-surface p-3 space-y-2">
                      <p className="text-micro text-danger font-medium">
                        删除后将无法恢复此画布的排布与连线（引用的动态笔记不受影响）。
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
