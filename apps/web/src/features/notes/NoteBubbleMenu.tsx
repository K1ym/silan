import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { BubbleMenu } from "@tiptap/react/menus";
import { NoteBubbleMenuView } from "@silan/ui/workspace";
import { sanitizeLinkHref } from "@/features/notes/noteCraftExtensions";

/** Thin Tiptap `<BubbleMenu>` adapter rendering `@silan/ui/workspace` `NoteBubbleMenuView`. */
export function NoteBubbleMenu({ editor }: { editor: Editor }) {
  const [, setTick] = useState(0);
  const [linkOpen, setLinkOpen] = useState(false);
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
      <NoteBubbleMenuView
        hasSelection={!editor.state.selection.empty}
        inTable={editor.isActive("table")}
        activeMarks={{
          paragraph: editor.isActive("paragraph") && !editor.isActive("heading"),
          h1: editor.isActive("heading", { level: 1 }),
          h2: editor.isActive("heading", { level: 2 }),
          h3: editor.isActive("heading", { level: 3 }),
          bold: editor.isActive("bold"),
          italic: editor.isActive("italic"),
          strike: editor.isActive("strike"),
          code: editor.isActive("code"),
          link: editor.isActive("link"),
        }}
        currentLinkHref={String(editor.getAttributes("link")?.href ?? "")}
        sanitizeHref={sanitizeLinkHref}
        linkOpen={linkOpen}
        onLinkOpenChange={setLinkOpen}
        onSetParagraph={() => editor.chain().focus().setParagraph().run()}
        onToggleHeading={(level) => editor.chain().focus().toggleHeading({ level }).run()}
        onToggleBold={() => editor.chain().focus().toggleBold().run()}
        onToggleItalic={() => editor.chain().focus().toggleItalic().run()}
        onToggleStrike={() => editor.chain().focus().toggleStrike().run()}
        onToggleCode={() => editor.chain().focus().toggleCode().run()}
        onApplyLink={(href) => editor.chain().focus().extendMarkRange("link").setLink({ href }).run()}
        onUnsetLink={() => editor.chain().focus().extendMarkRange("link").unsetLink().run()}
        onAddRow={() => editor.chain().focus().addRowAfter().run()}
        onDeleteRow={() => editor.chain().focus().deleteRow().run()}
        onAddColumn={() => editor.chain().focus().addColumnAfter().run()}
        onDeleteColumn={() => editor.chain().focus().deleteColumn().run()}
        onDeleteTable={() => editor.chain().focus().deleteTable().run()}
        onFocusEditor={() => editor.commands.focus()}
      />
    </BubbleMenu>
  );
}
