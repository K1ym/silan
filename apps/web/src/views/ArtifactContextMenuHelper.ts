import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import { toast, type ContextMenuItem } from "@silan/ui/components";
import { noteToMarkdown } from "../lib/note-ops.ts";
import { SilanApiError, silanApi } from "../transport/api.ts";

export interface ArtifactMutationBridge {
  readonly spaces: readonly Space[];
  readonly upsertNote: (note: NoteDocument) => void;
  readonly removeNote: (noteId: string) => void;
  readonly upsertCanvas: (canvas: CanvasDocument) => void;
  readonly removeCanvas: (canvasId: string) => void;
  readonly togglePinNote: (
    spaceId: string,
    noteId: string,
    nextPinned?: boolean,
  ) => Promise<NoteDocument | null>;
  readonly onToast: (msg: string) => void;
}

export async function renameNoteTitle(
  note: NoteDocument,
  nextTitle: string,
  bridge: Pick<ArtifactMutationBridge, "upsertNote" | "onToast">,
): Promise<NoteDocument | null> {
  const clean = nextTitle.trim();
  if (!clean || clean === note.title.trim()) return null;

  const applyRename = async (current: NoteDocument) => {
    const firstBlock = [...current.blocks].sort((a, b) => a.position - b.position)[0];
    const res = await silanApi.editNote(current.spaceId, current.id, {
      baseRevision: current.revision,
      title: clean,
      operations: [],
      anchorBlockId: firstBlock?.id ?? null,
    });
    bridge.upsertNote(res.note);
    return res.note;
  };

  try {
    return await applyRename(note);
  } catch (err) {
    if (err instanceof SilanApiError && err.isConflict) {
      try {
        const fresh = await silanApi.getNote(note.spaceId, note.id);
        return await applyRename(fresh.note);
      } catch (retryErr) {
        bridge.onToast(`重命名失败：${retryErr instanceof Error ? retryErr.message : "冲突未解决"}`);
        return null;
      }
    }
    bridge.onToast(`重命名失败：${err instanceof Error ? err.message : "未知错误"}`);
    return null;
  }
}

export async function renameCanvasTitle(
  canvas: CanvasDocument,
  nextTitle: string,
  bridge: Pick<ArtifactMutationBridge, "upsertCanvas" | "onToast">,
): Promise<CanvasDocument | null> {
  const clean = nextTitle.trim();
  if (!clean || clean === canvas.title.trim()) return null;
  try {
    const res = await silanApi.patchCanvas(canvas.spaceId, canvas.id, {
      baseRevision: canvas.revision,
      operations: [{ op: "update_meta", title: clean }],
    });
    bridge.upsertCanvas(res.canvas);
    return res.canvas;
  } catch (err) {
    bridge.onToast(`重命名画布失败：${err instanceof Error ? err.message : "未知错误"}`);
    return null;
  }
}

async function resolveFullNote(note: NoteDocument): Promise<NoteDocument> {
  if (note.blocks && note.blocks.length > 0) return note;
  try {
    const res = await silanApi.getNote(note.spaceId, note.id);
    return res.note;
  } catch {
    return note;
  }
}

export async function duplicateNoteItem(
  note: NoteDocument,
  bridge: Pick<ArtifactMutationBridge, "upsertNote" | "onToast">,
): Promise<NoteDocument | null> {
  try {
    const full = await resolveFullNote(note);
    const sorted = [...(full.blocks ?? [])].sort((a, b) => a.position - b.position);
    const res = await silanApi.createNote(full.spaceId, {
      title: `${full.title || "未命名笔记"} (副本)`,
      tags: (full.tags ?? []).filter((t) => t !== "pinned"),
      blocks:
        sorted.length > 0
          ? sorted.map((b) => ({
              kind: b.kind,
              content: b.content,
              headingLevel: b.headingLevel,
            }))
          : [{ kind: "paragraph", content: "" }],
    });
    bridge.upsertNote(res.note);
    bridge.onToast(`已创建副本「${res.note.title}」`);
    return res.note;
  } catch (err) {
    bridge.onToast(`创建副本失败：${err instanceof Error ? err.message : "未知错误"}`);
    return null;
  }
}

export async function moveNoteToTargetSpace(
  note: NoteDocument,
  targetSpace: Space,
  bridge: Pick<ArtifactMutationBridge, "upsertNote" | "removeNote" | "onToast">,
): Promise<NoteDocument | null> {
  if (targetSpace.id === note.spaceId) return null;
  try {
    const full = await resolveFullNote(note);
    const sorted = [...(full.blocks ?? [])].sort((a, b) => a.position - b.position);
    const created = await silanApi.createNote(targetSpace.id, {
      title: full.title || "未命名笔记",
      tags: full.tags ?? [],
      blocks:
        sorted.length > 0
          ? sorted.map((b) => ({
              kind: b.kind,
              content: b.content,
              headingLevel: b.headingLevel,
            }))
          : [{ kind: "paragraph", content: "" }],
    });
    await silanApi.deleteNote(full.spaceId, full.id);
    bridge.removeNote(full.id);
    bridge.upsertNote(created.note);
    bridge.onToast(`已移至「${targetSpace.name}」`);
    return created.note;
  } catch (err) {
    bridge.onToast(`移动笔记失败：${err instanceof Error ? err.message : "未知错误"}`);
    return null;
  }
}

export async function deleteNoteWithUndoToast(
  note: NoteDocument,
  bridge: Pick<ArtifactMutationBridge, "upsertNote" | "removeNote" | "onToast">,
): Promise<void> {
  const full = await resolveFullNote(note);
  const sorted = [...(full.blocks ?? [])].sort((a, b) => a.position - b.position);
  try {
    await silanApi.deleteNote(full.spaceId, full.id);
    bridge.removeNote(full.id);
    toast({
      title: `已删除「${full.title || "未命名笔记"}」`,
      timeout: 5000,
      action: {
        label: "撤回",
        onClick: () => {
          void silanApi
            .createNote(full.spaceId, {
              title: full.title || "未命名笔记",
              tags: full.tags ?? [],
              blocks:
                sorted.length > 0
                  ? sorted.map((b) => ({
                      kind: b.kind,
                      content: b.content,
                      headingLevel: b.headingLevel,
                    }))
                  : [{ kind: "paragraph", content: "" }],
            })
            .then((res) => {
              bridge.upsertNote(res.note);
              bridge.onToast(`已撤回删除「${res.note.title}」`);
            })
            .catch(() => {
              bridge.onToast("撤回删除未完成");
            });
        },
      },
    });
  } catch (err) {
    bridge.onToast(`删除笔记失败：${err instanceof Error ? err.message : "未知错误"}`);
  }
}

export async function copyNoteAsMarkdown(
  note: NoteDocument,
  onToast: (msg: string) => void,
): Promise<void> {
  const full = await resolveFullNote(note);
  const md = noteToMarkdown(
    full.title,
    [...(full.blocks ?? [])]
      .sort((a, b) => a.position - b.position)
      .map((b) => ({
        id: b.id,
        kind: b.kind as "paragraph" | "heading" | "list" | "quote" | "code",
        headingLevel: b.headingLevel,
        content: b.content,
        author: b.author === "silan" ? "silan" : "user",
      })),
  );
  await navigator.clipboard?.writeText(md);
  onToast("已复制为 Markdown");
}

export async function duplicateCanvasItem(
  canvas: CanvasDocument,
  bridge: Pick<ArtifactMutationBridge, "upsertCanvas" | "onToast">,
): Promise<CanvasDocument | null> {
  try {
    const res = await silanApi.createCanvas(canvas.spaceId, {
      title: `${canvas.title || "未命名画布"} (副本)`,
      kind: canvas.kind,
      tags: canvas.tags,
      nodes: canvas.nodes,
      edges: canvas.edges,
    });
    bridge.upsertCanvas(res.canvas);
    bridge.onToast(`已创建画布副本「${res.canvas.title}」`);
    return res.canvas;
  } catch (err) {
    bridge.onToast(`创建画布副本失败：${err instanceof Error ? err.message : "未知错误"}`);
    return null;
  }
}

export async function moveCanvasToTargetSpace(
  canvas: CanvasDocument,
  targetSpace: Space,
  bridge: Pick<ArtifactMutationBridge, "upsertCanvas" | "removeCanvas" | "onToast">,
): Promise<CanvasDocument | null> {
  if (targetSpace.id === canvas.spaceId) return null;
  try {
    const created = await silanApi.createCanvas(targetSpace.id, {
      title: canvas.title || "未命名画布",
      kind: canvas.kind,
      tags: canvas.tags,
      nodes: canvas.nodes,
      edges: canvas.edges,
    });
    await silanApi.deleteCanvas(canvas.spaceId, canvas.id);
    bridge.removeCanvas(canvas.id);
    bridge.upsertCanvas(created.canvas);
    bridge.onToast(`已移至「${targetSpace.name}」`);
    return created.canvas;
  } catch (err) {
    bridge.onToast(`移动画布失败：${err instanceof Error ? err.message : "未知错误"}`);
    return null;
  }
}

export async function deleteCanvasWithUndoToast(
  canvas: CanvasDocument,
  bridge: Pick<ArtifactMutationBridge, "upsertCanvas" | "removeCanvas" | "onToast">,
): Promise<void> {
  try {
    await silanApi.deleteCanvas(canvas.spaceId, canvas.id);
    bridge.removeCanvas(canvas.id);
    toast({
      title: `已删除画布「${canvas.title || "未命名画布"}」`,
      timeout: 5000,
      action: {
        label: "撤回",
        onClick: () => {
          void silanApi
            .createCanvas(canvas.spaceId, {
              title: canvas.title || "未命名画布",
              kind: canvas.kind,
              tags: canvas.tags,
              nodes: canvas.nodes,
              edges: canvas.edges,
            })
            .then((res) => {
              bridge.upsertCanvas(res.canvas);
              bridge.onToast(`已撤回删除「${res.canvas.title}」`);
            })
            .catch(() => {
              bridge.onToast("撤回删除未完成");
            });
        },
      },
    });
  } catch (err) {
    bridge.onToast(`删除画布失败：${err instanceof Error ? err.message : "未知错误"}`);
  }
}

export function buildNoteContextMenuItems(input: {
  readonly note: NoteDocument;
  readonly bridge: ArtifactMutationBridge;
  readonly onOpen: () => void;
  readonly onOpenSplitWithSilan: () => void;
  readonly onStartRename: () => void;
}): ContextMenuItem[] {
  const { note, bridge, onOpen, onOpenSplitWithSilan, onStartRename } = input;
  const isPinned = Boolean(note.tags?.includes("pinned"));
  const otherSpaces = bridge.spaces.filter((s) => s.id !== note.spaceId);

  return [
    { id: "open", label: "打开", icon: "fileText", onSelect: onOpen },
    { id: "split-silan", label: "在右侧分屏协作", icon: "panelRight", onSelect: onOpenSplitWithSilan },
    { id: "rename", label: "重命名", icon: "pencil", shortcut: "F2", onSelect: onStartRename },
    {
      id: "pin",
      label: isPinned ? "取消置顶" : "置顶",
      icon: "pin",
      onSelect: () => {
        void bridge
          .togglePinNote(note.spaceId, note.id, !isPinned)
          .then((u) => {
            if (u) bridge.onToast(u.tags?.includes("pinned") ? "已置顶该笔记" : "已取消置顶");
          })
          .catch(() => bridge.onToast("更新置顶状态失败"));
      },
    },
    {
      id: "duplicate",
      label: "创建副本",
      icon: "copy",
      shortcut: "Ctrl+D",
      onSelect: () => void duplicateNoteItem(note, bridge),
    },
    {
      id: "move",
      label: "移至其他空间",
      icon: "folder",
      disabled: otherSpaces.length === 0,
      submenu:
        otherSpaces.length > 0
          ? otherSpaces.map((sp) => ({
              id: `move:${sp.id}`,
              label: sp.name,
              icon: sp.spaceKind === "shared" ? ("users" as const) : ("folder" as const),
              onSelect: () => void moveNoteToTargetSpace(note, sp, bridge),
            }))
          : undefined,
    },
    {
      id: "copy-md",
      label: "复制为 Markdown",
      icon: "code",
      onSelect: () => void copyNoteAsMarkdown(note, bridge.onToast),
    },
    {
      id: "delete",
      label: "删除",
      icon: "trash",
      shortcut: "Del",
      danger: true,
      separatorBefore: true,
      onSelect: () => void deleteNoteWithUndoToast(note, bridge),
    },
  ];
}

export function buildCanvasContextMenuItems(input: {
  readonly canvas: CanvasDocument;
  readonly isPinned: boolean;
  readonly onTogglePin?: () => void;
  readonly bridge: ArtifactMutationBridge;
  readonly onOpen: () => void;
  readonly onOpenSplitWithSilan: () => void;
  readonly onStartRename: () => void;
}): ContextMenuItem[] {
  const { canvas, isPinned, onTogglePin, bridge, onOpen, onOpenSplitWithSilan, onStartRename } = input;
  const otherSpaces = bridge.spaces.filter((s) => s.id !== canvas.spaceId);

  return [
    { id: "open", label: "打开", icon: "layers", onSelect: onOpen },
    { id: "split-silan", label: "在右侧分屏协作", icon: "panelRight", onSelect: onOpenSplitWithSilan },
    { id: "rename", label: "重命名", icon: "pencil", shortcut: "F2", onSelect: onStartRename },
    ...(onTogglePin
      ? [
          {
            id: "pin",
            label: isPinned ? "取消置顶" : "置顶",
            icon: "pin" as const,
            onSelect: onTogglePin,
          },
        ]
      : []),
    {
      id: "duplicate",
      label: "创建副本",
      icon: "copy",
      shortcut: "Ctrl+D",
      onSelect: () => void duplicateCanvasItem(canvas, bridge),
    },
    {
      id: "move",
      label: "移至其他空间",
      icon: "folder",
      disabled: otherSpaces.length === 0,
      submenu:
        otherSpaces.length > 0
          ? otherSpaces.map((sp) => ({
              id: `move:${sp.id}`,
              label: sp.name,
              icon: sp.spaceKind === "shared" ? ("users" as const) : ("folder" as const),
              onSelect: () => void moveCanvasToTargetSpace(canvas, sp, bridge),
            }))
          : undefined,
    },
    {
      id: "copy-md",
      label: "复制为 Markdown",
      icon: "code",
      onSelect: () => {
        const lines = [
          `# ${canvas.title || "未命名画布"}`,
          "",
          ...(canvas.nodes ?? []).map((n) => `- ${"text" in n && typeof n.text === "string" ? n.text : n.id}`),
        ];
        void navigator.clipboard?.writeText(lines.join("\n"));
        bridge.onToast("已复制为 Markdown");
      },
    },
    {
      id: "delete",
      label: "删除",
      icon: "trash",
      shortcut: "Del",
      danger: true,
      separatorBefore: true,
      onSelect: () => void deleteCanvasWithUndoToast(canvas, bridge),
    },
  ];
}

export function buildSpaceContextMenuItems(input: {
  readonly space: Space;
  readonly onCreateNote: () => void;
  readonly onCreateCanvas: () => void;
  readonly onStartRename: () => void;
  readonly onMountFolder: () => void;
  readonly onInviteMembers: () => void;
  readonly onArchiveOrForget: () => void;
}): ContextMenuItem[] {
  return [
    { id: "new-note", label: "新建笔记", icon: "filePlus", onSelect: input.onCreateNote },
    { id: "new-canvas", label: "新建画布", icon: "layers", onSelect: input.onCreateCanvas },
    { id: "rename", label: "重命名", icon: "pencil", shortcut: "F2", onSelect: input.onStartRename },
    { id: "mount", label: "关联本地文件夹…", icon: "folderOpen", onSelect: input.onMountFolder },
    { id: "invite", label: "邀请成员（升级共享）…", icon: "users", onSelect: input.onInviteMembers },
    {
      id: "archive",
      label: "归档/遗忘空间…",
      icon: "trash",
      danger: true,
      separatorBefore: true,
      onSelect: input.onArchiveOrForget,
    },
  ];
}
