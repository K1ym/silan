import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { BubbleMenu } from "@tiptap/react/menus";
import {
  Check, Code, Columns, LinkBreak, LinkSimple, Minus, Paragraph,
  Plus, Rows, TextB, TextHOne, TextHThree, TextHTwo, TextItalic,
  TextStrikethrough, Trash, X,
} from "@/ui/icons";
import { sanitizeLinkHref } from "@/features/notes/noteCraftExtensions";

export function NoteBubbleMenu({ editor }: { editor: Editor }) {
  const [, setTick] = useState(0);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkDraft, setLinkDraft] = useState("");
  const linkOpenRef = useRef(false);
  linkOpenRef.current = linkOpen;

  useEffect(() => {
    const sync = () => {
      setTick((t) => (t + 1) % 100000);
      if (linkOpenRef.current && editor.state.selection.empty) {
        setLinkOpen(false);
      }
    };
    editor.on("selectionUpdate", sync);
    editor.on("transaction", sync);
    return () => {
      editor.off("selectionUpdate", sync);
      editor.off("transaction", sync);
    };
  }, [editor]);

  const inTable = editor.isActive("table");
  const hasSelection = !editor.state.selection.empty;
  const hasLink = editor.isActive("link");

  const openLinkEditor = () => {
    const currentHref = String(editor.getAttributes("link")?.href ?? "");
    setLinkDraft(currentHref);
    setLinkOpen(true);
  };

  const applyLink = () => {
    const clean = sanitizeLinkHref(linkDraft);
    if (!clean) {
      if (!linkDraft.trim()) {
        editor.chain().focus().extendMarkRange("link").unsetLink().run();
        setLinkOpen(false);
      }
      return;
    }
    editor.chain().focus().extendMarkRange("link").setLink({ href: clean }).run();
    setLinkOpen(false);
  };

  return (
    <BubbleMenu
      editor={editor}
      pluginKey="silanNoteBubbleMenu"
      updateDelay={90}
      options={{ placement: "top", offset: 8, flip: { padding: 8 }, shift: { padding: 8 } }}
      shouldShow={({ editor: ed, state, from, to }) => {
        if (!ed.isEditable || ed.view.composing || ed.isActive("codeBlock")) return false;
        if (linkOpenRef.current) return true;
        if (ed.isActive("table")) return true;
        return !state.selection.empty && state.doc.textBetween(from, to).trim().length > 0;
      }}
    >
      <div
        role="toolbar"
        aria-label={inTable && !hasSelection ? "表格操作工具栏" : "文本格式工具栏"}
        className="mat-glass-chrome anim-pop-in silan-bubble-menu"
      >
        {linkOpen ? (
          <form
            className="flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              applyLink();
            }}
          >
            <input
              type="text"
              value={linkDraft}
              autoFocus
              aria-label="链接地址"
              placeholder="输入链接，例如 https://..."
              onChange={(e) => setLinkDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setLinkOpen(false);
                  editor.commands.focus();
                }
              }}
              className="silan-bubble-input"
            />
            <button type="submit" title="应用链接" aria-label="应用链接" className="silan-bubble-btn">
              <Check size={13} weight="bold" />
            </button>
            {hasLink && (
              <button
                type="button"
                title="移除链接"
                aria-label="移除链接"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  editor.chain().focus().extendMarkRange("link").unsetLink().run();
                  setLinkOpen(false);
                }}
                className="silan-bubble-btn"
              >
                <LinkBreak size={13} />
              </button>
            )}
            <button
              type="button"
              title="取消"
              aria-label="取消链接编辑"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setLinkOpen(false);
                editor.commands.focus();
              }}
              className="silan-bubble-btn"
            >
              <X size={13} />
            </button>
          </form>
        ) : (
          <>
            {hasSelection && (
              <>
                {!inTable && (
                  <>
                    <button
                      type="button"
                      title="正文"
                      aria-label="正文"
                      data-active={editor.isActive("paragraph") && !editor.isActive("heading")}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => editor.chain().focus().setParagraph().run()}
                      className="silan-bubble-btn"
                    >
                      <Paragraph size={13.5} />
                    </button>
                    <button
                      type="button"
                      title="一级标题"
                      aria-label="一级标题"
                      data-active={editor.isActive("heading", { level: 1 })}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
                      className="silan-bubble-btn"
                    >
                      <TextHOne size={13.5} />
                    </button>
                    <button
                      type="button"
                      title="二级标题"
                      aria-label="二级标题"
                      data-active={editor.isActive("heading", { level: 2 })}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
                      className="silan-bubble-btn"
                    >
                      <TextHTwo size={13.5} />
                    </button>
                    <button
                      type="button"
                      title="三级标题"
                      aria-label="三级标题"
                      data-active={editor.isActive("heading", { level: 3 })}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
                      className="silan-bubble-btn"
                    >
                      <TextHThree size={13.5} />
                    </button>
                    <span className="silan-bubble-sep" aria-hidden="true" />
                  </>
                )}

                <button
                  type="button"
                  title="加粗"
                  aria-label="加粗"
                  data-active={editor.isActive("bold")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().toggleBold().run()}
                  className="silan-bubble-btn"
                >
                  <TextB size={13.5} />
                </button>
                <button
                  type="button"
                  title="斜体"
                  aria-label="斜体"
                  data-active={editor.isActive("italic")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().toggleItalic().run()}
                  className="silan-bubble-btn"
                >
                  <TextItalic size={13.5} />
                </button>
                <button
                  type="button"
                  title="删除线"
                  aria-label="删除线"
                  data-active={editor.isActive("strike")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().toggleStrike().run()}
                  className="silan-bubble-btn"
                >
                  <TextStrikethrough size={13.5} />
                </button>
                <button
                  type="button"
                  title="行内代码"
                  aria-label="行内代码"
                  data-active={editor.isActive("code")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().toggleCode().run()}
                  className="silan-bubble-btn"
                >
                  <Code size={13.5} />
                </button>
                <button
                  type="button"
                  title={hasLink ? "编辑链接" : "添加链接"}
                  aria-label={hasLink ? "编辑链接" : "添加链接"}
                  data-active={hasLink}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={openLinkEditor}
                  className="silan-bubble-btn"
                >
                  <LinkSimple size={13.5} />
                </button>
                {hasLink && (
                  <button
                    type="button"
                    title="移除链接"
                    aria-label="移除链接"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => editor.chain().focus().extendMarkRange("link").unsetLink().run()}
                    className="silan-bubble-btn"
                  >
                    <LinkBreak size={13.5} />
                  </button>
                )}
              </>
            )}

            {inTable && (
              <>
                {hasSelection && <span className="silan-bubble-sep" aria-hidden="true" />}
                <button
                  type="button"
                  title="下方增行"
                  aria-label="增行"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().addRowAfter().run()}
                  className="silan-bubble-btn silan-bubble-btn-label"
                >
                  <Rows size={13} /><Plus size={10} />
                  <span>增行</span>
                </button>
                <button
                  type="button"
                  title="删除当前行"
                  aria-label="删行"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().deleteRow().run()}
                  className="silan-bubble-btn silan-bubble-btn-label"
                >
                  <Rows size={13} /><Minus size={10} />
                  <span>删行</span>
                </button>
                <button
                  type="button"
                  title="右侧增列"
                  aria-label="增列"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().addColumnAfter().run()}
                  className="silan-bubble-btn silan-bubble-btn-label"
                >
                  <Columns size={13} /><Plus size={10} />
                  <span>增列</span>
                </button>
                <button
                  type="button"
                  title="删除当前列"
                  aria-label="删列"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().deleteColumn().run()}
                  className="silan-bubble-btn silan-bubble-btn-label"
                >
                  <Columns size={13} /><Minus size={10} />
                  <span>删列</span>
                </button>
                <button
                  type="button"
                  title="删除表格"
                  aria-label="删除表格"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().deleteTable().run()}
                  className="silan-bubble-btn silan-bubble-btn-danger"
                >
                  <Trash size={13} />
                </button>
              </>
            )}
          </>
        )}
      </div>
    </BubbleMenu>
  );
}
