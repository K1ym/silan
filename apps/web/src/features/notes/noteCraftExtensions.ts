import type { AnyExtension, JSONContent } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { SilanBlockMetaExtension, type CanonicalNoteBlock } from "@/features/notes/noteBlockAdapter";
import { NoteTableKit } from "@/features/notes/noteTableCodec";

export const NOTE_LINK_CONFIG = {
  openOnClick: false,
  autolink: true,
  linkOnPaste: true,
  HTMLAttributes: {
    rel: "noopener noreferrer nofollow",
    target: "_blank",
  },
} as const;

export function createNoteEditorExtensions(slashExtension: AnyExtension): AnyExtension[] {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      link: NOTE_LINK_CONFIG,
    }),
    Placeholder.configure({
      placeholder: "输入正文，或键入 / 插入标题、表格、待办清单…",
    }),
    TaskList,
    TaskItem.configure({ nested: true }),
    SilanBlockMetaExtension,
    NoteTableKit,
    slashExtension,
  ];
}

const CJK_CHAR_RX = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g;
const LATIN_WORD_RX = /[A-Za-z0-9]+(?:['’.-][A-Za-z0-9]+)*/g;

/** Counts CJK ideographs individually + Latin/numeric words for calm real-time prose stats. */
export function countNoteWords(text: string): number {
  if (!text) return 0;
  const cjk = text.match(CJK_CHAR_RX)?.length ?? 0;
  const stripped = text.replace(CJK_CHAR_RX, " ");
  const latin = stripped.match(LATIN_WORD_RX)?.length ?? 0;
  return cjk + latin;
}

export function formatNoteWordCount(text: string): string {
  return `${countNoteWords(text)} 字`;
}

export function extractPlainTextFromDoc(doc: JSONContent | null | undefined): string {
  if (!doc) return "";
  const parts: string[] = [];
  const visit = (node: JSONContent) => {
    if (node.type === "text" && node.text) {
      parts.push(node.text);
      return;
    }
    if (node.type === "hardBreak") {
      parts.push("\n");
      return;
    }
    if (node.content && node.content.length > 0) {
      for (const child of node.content) visit(child);
      if (
        node.type === "paragraph" ||
        node.type === "heading" ||
        node.type === "tableRow" ||
        node.type === "codeBlock"
      ) {
        parts.push("\n");
      }
    }
  };
  visit(doc);
  return parts.join(" ");
}

export function extractPlainTextFromBlocks(blocks: readonly CanonicalNoteBlock[]): string {
  return blocks.map((b) => b.content).join("\n");
}

const UNSAFE_SCHEME_RX = /^\s*(?:javascript|data|vbscript|file):/i;
const SAFE_SCHEME_RX = /^(?:https?:\/\/|mailto:|\/(?!\/)|#)/i;

/** Validates & normalizes a link URL entered in the selection BubbleMenu. */
export function sanitizeLinkHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || UNSAFE_SCHEME_RX.test(trimmed)) return null;
  if (SAFE_SCHEME_RX.test(trimmed)) return trimmed;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(?:[/?#].*)?$/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return null;
}

/** Synchronizes a multi-line `<textarea>` title height to its wrapped content without scrollbars. */
export function syncTitleTextareaHeight(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

/** Decides whether pressing Enter in the multi-line note title should jump focus to the note body. */
export function shouldTitleEnterFocusEditor(ev: {
  key: string;
  shiftKey: boolean;
  isComposing?: boolean;
}): boolean {
  return ev.key === "Enter" && !ev.shiftKey && !ev.isComposing;
}
