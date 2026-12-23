import { useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import {
  canDeleteNoteBlock,
  NOTE_BLOCK_CONVERTIBLE_TYPES,
  NoteBlockMenuView,
  type NoteBlockConvertTarget,
} from "@silan/ui/workspace";
import { copyText } from "@/lib/copyText";

export { canDeleteNoteBlock };

export type HoveredBlockInfo = {
  pos: number;
  nodeType: string;
  nodeSize: number;
  textContent: string;
  editable: boolean;
  headingLevel: number | null;
};

/** Thin Tiptap `<DragHandle>` wrapper rendering `@silan/ui/workspace` `NoteBlockMenuView`. */
export function NoteBlockMenu({
  editor,
  onNotify,
}: {
  editor: Editor;
  onNotify: (msg: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [block, setBlock] = useState<HoveredBlockInfo | null>(null);
  const openRef = useRef(false);
  openRef.current = open;

  const focusBlock = (pos: number): boolean => {
    const resolved = editor.state.doc.nodeAt(pos);
    if (!resolved) return false;
    const innerPos = Math.min(pos + 1, editor.state.doc.content.size);
    editor.chain().focus().setTextSelection(innerPos).run();
    return true;
  };

  const handleConvert = (target: NoteBlockConvertTarget) => {
    if (!block || !block.editable || !focusBlock(block.pos)) return;
    if (target === "paragraph") editor.chain().focus().setParagraph().run();
    else if (target === "h1") editor.chain().focus().setHeading({ level: 1 }).run();
    else if (target === "h2") editor.chain().focus().setHeading({ level: 2 }).run();
    else if (target === "h3") editor.chain().focus().setHeading({ level: 3 }).run();
    else if (target === "taskList") editor.chain().focus().toggleTaskList().run();
    else if (target === "blockquote") editor.chain().focus().toggleBlockquote().run();
    else if (target === "codeBlock") editor.chain().focus().toggleCodeBlock().run();
  };

  const insertBlockBelow = () => {
    if (!block) return;
    const current = editor.state.doc.nodeAt(block.pos);
    if (!current) return;
    const afterPos = block.pos + current.nodeSize;
    editor
      .chain()
      .focus()
      .insertContentAt(afterPos, { type: "paragraph" })
      .setTextSelection(afterPos + 1)
      .run();
  };

  const copyBlockText = () => {
    if (!block) return;
    const current = editor.state.doc.nodeAt(block.pos);
    const text = current?.textContent ?? block.textContent;
    void copyText(text).then((ok) =>
      onNotify(ok ? "已复制区块文本" : "剪贴板写入不可用，请手动复制"),
    );
  };

  const deleteBlock = () => {
    if (!block) return;
    const current = editor.state.doc.nodeAt(block.pos);
    if (!current) return;
    if (!canDeleteNoteBlock({ docChildCount: editor.state.doc.childCount, editable: current.attrs?.editable })) {
      return;
    }
    editor
      .chain()
      .focus()
      .deleteRange({ from: block.pos, to: block.pos + current.nodeSize })
      .run();
  };

  const canConvert = Boolean(block && block.editable && NOTE_BLOCK_CONVERTIBLE_TYPES.has(block.nodeType));
  const deleteAllowed = Boolean(
    block && canDeleteNoteBlock({ docChildCount: editor.state.doc.childCount, editable: block.editable }),
  );
  const deleteReason = !block
    ? ""
    : block.editable === false
      ? "受保护区块不可删除"
      : editor.state.doc.childCount <= 1
        ? "最后一块不可删除"
        : "";

  return (
    <DragHandle
      editor={editor}
      className="silan-drag-handle"
      onElementDragStart={() => setOpen(false)}
      onNodeChange={({ node, pos }) => {
        if (openRef.current) return;
        if (!node || pos < 0) {
          setBlock(null);
          return;
        }
        setBlock({
          pos,
          nodeType: node.type.name,
          nodeSize: node.nodeSize,
          textContent: node.textContent,
          editable: node.attrs?.editable !== false,
          headingLevel: typeof node.attrs?.level === "number" ? node.attrs.level : null,
        });
      }}
    >
      <NoteBlockMenuView
        open={open}
        onOpenChange={(next) => setOpen(next && Boolean(block))}
        disabled={!block}
        canConvert={canConvert}
        deleteAllowed={deleteAllowed}
        deleteReason={deleteReason}
        onConvert={handleConvert}
        onInsertBelow={insertBlockBelow}
        onCopyText={copyBlockText}
        onDelete={deleteBlock}
      />
    </DragHandle>
  );
}
