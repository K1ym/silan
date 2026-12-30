import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import type { CommandPaletteItem } from "@silan/ui";
import type { GlobalSearchHit } from "../transport/api.ts";

export interface BuildCommandPaletteInput {
  readonly activeSpace: Space | null;
  readonly spaces: readonly Space[];
  readonly allNotes: readonly NoteDocument[];
  readonly allCanvases: readonly CanvasDocument[];
  readonly searchHits: readonly GlobalSearchHit[];
  readonly onCreateNote: () => void;
  readonly onCreateCanvas: () => void;
  readonly onSummonSilan: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenNote: (note: NoteDocument) => void;
  readonly onOpenNoteById: (noteId: string) => void;
  readonly onOpenCanvas: (canvas: CanvasDocument) => void;
  readonly onOpenToday: () => void;
}

export function buildCommandPaletteItems({
  activeSpace,
  spaces,
  allNotes,
  allCanvases,
  searchHits,
  onCreateNote,
  onCreateCanvas,
  onSummonSilan,
  onOpenSettings,
  onOpenNote,
  onOpenNoteById,
  onOpenCanvas,
  onOpenToday,
}: BuildCommandPaletteInput): CommandPaletteItem[] {
  const items: CommandPaletteItem[] = [
    {
      id: "cmd:new-note",
      label: "新建动态笔记",
      subtitle: activeSpace ? `在「${activeSpace.name}」中创建` : undefined,
      group: "常用操作",
      icon: "filePlus",
      onSelect: onCreateNote,
    },
    {
      id: "cmd:new-canvas",
      label: "新建无边画布",
      subtitle: activeSpace ? `在「${activeSpace.name}」中创建` : undefined,
      group: "常用操作",
      icon: "layers",
      onSelect: onCreateCanvas,
    },
    {
      id: "cmd:silan",
      label: "呼出 Silan",
      subtitle: "输入指令或展开对话队列（⌘J）",
      group: "常用操作",
      icon: "message",
      onSelect: onSummonSilan,
    },
    {
      id: "cmd:settings",
      label: "打开设置",
      subtitle: "模型路由、本机密钥与设备权限",
      group: "常用操作",
      icon: "settings",
      onSelect: onOpenSettings,
    },
  ];

  for (const hit of searchHits.slice(0, 8)) {
    items.push({
      id: `hit:${hit.kind}:${hit.id}`,
      label: hit.title,
      subtitle: hit.snippet ?? (hit.kind === "note" ? "动态笔记" : hit.kind === "memory" ? "记忆" : "跟进"),
      group: "搜索结果",
      icon: hit.kind === "note" ? "fileText" : "search",
      onSelect: () => {
        if (hit.kind === "note") onOpenNoteById(hit.id);
        else if (hit.kind === "commitment") onOpenToday();
      },
    });
  }

  for (const n of allNotes.slice(0, 12)) {
    items.push({
      id: `note:${n.id}`,
      label: n.title,
      subtitle: spaces.find((s) => s.id === n.spaceId)?.name,
      group: "动态笔记",
      icon: "fileText",
      onSelect: () => onOpenNote(n),
    });
  }

  for (const c of allCanvases.slice(0, 8)) {
    items.push({
      id: `canvas:${c.id}`,
      label: c.title,
      subtitle: spaces.find((s) => s.id === c.spaceId)?.name,
      group: "无边画布",
      icon: "layers",
      onSelect: () => onOpenCanvas(c),
    });
  }

  return items;
}
