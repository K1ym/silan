import { useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import { Popover } from "@base-ui/react/popover";
import {
  CodeBlock, Copy, DotsSixVertical, ListChecks, Paragraph,
  Plus, Quotes, TextHOne, TextHThree, TextHTwo, Trash,
} from "@/ui/icons";
import { copyText } from "@/lib/copyText";

export type HoveredBlockInfo = {
  pos: number;
  nodeType: string;
  nodeSize: number;
  textContent: string;
  editable: boolean;
  headingLevel: number | null;
};

/** Guards against deleting the last remaining block or a protected block (`editable === false`). */
export function canDeleteNoteBlock(opts: { docChildCount: number; editable?: unknown }): boolean {
  return opts.docChildCount > 1 && opts.editable !== false;
}

const CONVERTIBLE_TYPES = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "codeBlock",
  "bulletList",
  "orderedList",
  "taskList",
]);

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

  const runConvert = (fn: () => void) => {
    if (!block) return;
    if (!focusBlock(block.pos)) return;
    fn();
    setOpen(false);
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
    setOpen(false);
  };

  const copyBlockText = () => {
    if (!block) return;
    const current = editor.state.doc.nodeAt(block.pos);
    const text = current?.textContent ?? block.textContent;
    void copyText(text).then((ok) =>
      onNotify(ok ? "已复制区块文本" : "剪贴板写入不可用，请手动复制"),
    );
    setOpen(false);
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
    setOpen(false);
  };

  const canConvert = Boolean(block && CONVERTIBLE_TYPES.has(block.nodeType));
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
      <Popover.Root open={open} onOpenChange={(next) => setOpen(next && Boolean(block))}>
        <Popover.Trigger
          aria-label="拖动或打开区块菜单"
          title="拖动排序，点击打开区块菜单"
          className="silan-drag-handle-btn"
        >
          <DotsSixVertical size={14} />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner side="bottom" align="start" sideOffset={6} className="z-40">
            <Popover.Popup className="mat-glass-chrome anim-pop-in silan-block-menu w-48 rounded-popover p-1.5">
              {canConvert && (
                <>
                  <div className="px-2 py-1 text-micro font-medium text-ink-4">转换为</div>
                  <button
                    type="button"
                    onClick={() => runConvert(() => editor.chain().focus().setParagraph().run())}
                    className="silan-block-menu-item"
                  >
                    <Paragraph size={13.5} /><span>正文</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => runConvert(() => editor.chain().focus().setHeading({ level: 1 }).run())}
                    className="silan-block-menu-item"
                  >
                    <TextHOne size={13.5} /><span>一级标题</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => runConvert(() => editor.chain().focus().setHeading({ level: 2 }).run())}
                    className="silan-block-menu-item"
                  >
                    <TextHTwo size={13.5} /><span>小节标题</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => runConvert(() => editor.chain().focus().setHeading({ level: 3 }).run())}
                    className="silan-block-menu-item"
                  >
                    <TextHThree size={13.5} /><span>三级标题</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => runConvert(() => editor.chain().focus().toggleTaskList().run())}
                    className="silan-block-menu-item"
                  >
                    <ListChecks size={13.5} /><span>待办清单</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => runConvert(() => editor.chain().focus().toggleBlockquote().run())}
                    className="silan-block-menu-item"
                  >
                    <Quotes size={13.5} /><span>引用</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => runConvert(() => editor.chain().focus().toggleCodeBlock().run())}
                    className="silan-block-menu-item"
                  >
                    <CodeBlock size={13.5} /><span>代码块</span>
                  </button>
                  <div className="my-1 border-t border-line-soft" />
                </>
              )}

              <button type="button" onClick={insertBlockBelow} className="silan-block-menu-item">
                <Plus size={13.5} /><span>在下方插入新块</span>
              </button>
              <button type="button" onClick={copyBlockText} className="silan-block-menu-item">
                <Copy size={13.5} /><span>复制块文本</span>
              </button>
              <button
                type="button"
                disabled={!deleteAllowed}
                title={deleteReason || "删除此块"}
                onClick={deleteBlock}
                className="silan-block-menu-item silan-block-menu-danger"
              >
                <Trash size={13.5} />
                <span>{deleteReason || "删除此块"}</span>
              </button>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </DragHandle>
  );
}
