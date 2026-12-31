import { useCallback, useEffect, useMemo, useRef } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import { flexRender } from "@tanstack/react-table";
import { getCoreRowModel, useLegacyTable, type LegacyColumnDef } from "@tanstack/react-table/legacy";
import { cn } from "../../lib/cn.ts";
import { inlineMarkdownToHtml, tiptapJsonToMarkdown } from "./markdown-inline.ts";

export interface ActiveSlashSession {
  readonly blockId: string;
  readonly query: string;
  readonly slashDocFrom: number | null;
  readonly slashDocTo: number | null;
  readonly offsetTop: number;
  readonly offsetLeft: number;
}

export interface RichBlockCallbacks {
  readonly onEnterSplit: (blockId: string, beforeMd: string, afterMd: string) => void;
  readonly onBackspaceAtStart: (blockId: string, currentMd: string) => boolean;
  readonly onFocusNeighbor: (blockId: string, direction: -1 | 1, edge: "start" | "end") => boolean;
  readonly onLiveInputRule: (
    blockId: string,
    nextMd: string,
    textBeforeCaret: string | null,
    prevMd: string,
  ) => boolean;
  readonly onSlashSessionChange: (session: ActiveSlashSession | null) => void;
  readonly onSlashKeyDown: (key: string) => boolean;
  readonly onSelectionChange: (blockId: string, editor: Editor | null) => void;
  readonly registerEditor: (blockId: string, editor: Editor | null) => void;
}

function detectTrailingSlashQuery(textBeforeCaret: string): { query: string; startOffset: number } | null {
  const match = /(?:^|\s)\/([^\s/]{0,24})$/.exec(textBeforeCaret);
  if (!match) return null;
  const query = match[1] ?? "";
  const slashPos = textBeforeCaret.lastIndexOf(`/${query}`);
  return slashPos >= 0 ? { query, startOffset: slashPos } : null;
}

export function TiptapRichBlock({
  blockId,
  value,
  placeholder,
  readOnly,
  className,
  containerRef,
  callbacksRef,
  onChange,
}: {
  readonly blockId: string;
  readonly value: string;
  readonly placeholder: string;
  readonly readOnly: boolean;
  readonly className?: string;
  readonly containerRef: React.RefObject<HTMLDivElement | null>;
  readonly callbacksRef: React.RefObject<RichBlockCallbacks>;
  readonly onChange: (next: string) => void;
}) {
  const lastEmittedRef = useRef(value);
  const blockIdRef = useRef(blockId);
  blockIdRef.current = blockId;

  const computeRelativeCoords = useCallback(
    (ed: Editor, pos: number): { offsetTop: number; offsetLeft: number } => {
      const host = containerRef.current;
      const hostRect = host?.getBoundingClientRect();
      try {
        const coords = ed.view.coordsAtPos(Math.max(1, Math.min(pos, ed.state.doc.content.size)));
        if (hostRect && (coords.top !== 0 || coords.left !== 0)) {
          return {
            offsetTop: Math.max(0, Math.round(coords.bottom - hostRect.top + 6)),
            offsetLeft: Math.max(
              0,
              Math.min(Math.round(coords.left - hostRect.left), Math.max(0, Math.round(hostRect.width - 272))),
            ),
          };
        }
      } catch {
        // Fallback in virtual test DOM where layout rects are zeroed
      }
      const blockEl = host?.querySelector<HTMLElement>(`[data-block-id="${blockIdRef.current}"]`);
      const blockRect = blockEl?.getBoundingClientRect();
      return {
        offsetTop: hostRect && blockRect ? Math.max(24, Math.round(blockRect.bottom - hostRect.top + 4)) : 32,
        offsetLeft: 0,
      };
    },
    [containerRef],
  );

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: false,
        codeBlock: false,
        blockquote: false,
        horizontalRule: false,
        bulletList: false,
        orderedList: false,
        listItem: false,
        link: {
          openOnClick: false,
          autolink: true,
        },
      }),
      Placeholder.configure({ placeholder }),
    ],
    content: inlineMarkdownToHtml(value),
    editable: !readOnly,
    editorProps: {
      handleKeyDown(view, event) {
        if (event.isComposing) return false;
        const cbs = callbacksRef.current;

        if (
          event.key === "ArrowDown" ||
          event.key === "ArrowUp" ||
          event.key === "Enter" ||
          event.key === "Escape"
        ) {
          if (cbs.onSlashKeyDown(event.key)) {
            event.preventDefault();
            return true;
          }
        }

        const { selection, doc } = view.state;
        if (event.key === "Enter" && !event.shiftKey) {
          const currentEditor = editorRef.current;
          if (!currentEditor) return false;
          event.preventDefault();
          const { from, to } = selection;
          const fullSize = doc.content.size;
          const beforeSlice = doc.cut(0, from);
          const afterSlice = doc.cut(to, fullSize);
          const beforeMd = tiptapJsonToMarkdown(beforeSlice.toJSON());
          const afterMd = tiptapJsonToMarkdown(afterSlice.toJSON());
          lastEmittedRef.current = beforeMd;
          cbs.onSlashSessionChange(null);
          cbs.onEnterSplit(blockIdRef.current, beforeMd, afterMd);
          return true;
        }

        if (event.key === "Backspace" && selection.empty && selection.from <= 1) {
          const currentEditor = editorRef.current;
          if (!currentEditor) return false;
          const currentMd = tiptapJsonToMarkdown(currentEditor.getJSON());
          if (cbs.onBackspaceAtStart(blockIdRef.current, currentMd)) {
            event.preventDefault();
            return true;
          }
        }

        if (event.key === "ArrowUp" && !event.altKey && selection.empty && selection.from <= 1) {
          if (cbs.onFocusNeighbor(blockIdRef.current, -1, "end")) {
            event.preventDefault();
            return true;
          }
        }

        if (
          event.key === "ArrowDown" &&
          !event.altKey &&
          selection.empty &&
          selection.to >= doc.content.size - 1
        ) {
          if (cbs.onFocusNeighbor(blockIdRef.current, 1, "start")) {
            event.preventDefault();
            return true;
          }
        }

        return false;
      },
    },
    onUpdate({ editor: ed }) {
      if (!ed || ed.isDestroyed || !ed.view || !ed.schema) return;
      const nextMd = tiptapJsonToMarkdown(ed.getJSON());
      const prevMd = lastEmittedRef.current;
      const { selection } = ed.state;
      const textBeforeCaret = selection.empty
        ? selection.$from.parent.textBetween(0, selection.$from.parentOffset, "\n", "\0")
        : null;

      if (nextMd !== prevMd) {
        if (callbacksRef.current.onLiveInputRule(blockIdRef.current, nextMd, textBeforeCaret, prevMd)) {
          callbacksRef.current.onSlashSessionChange(null);
          return;
        }
        lastEmittedRef.current = nextMd;
        onChange(nextMd);
      }

      if (selection.empty && textBeforeCaret !== null) {
        const hit = detectTrailingSlashQuery(textBeforeCaret);
        if (hit) {
          const slashDocTo = selection.from;
          const slashDocFrom = slashDocTo - (hit.query.length + 1);
          const pos = computeRelativeCoords(ed, slashDocFrom);
          callbacksRef.current.onSlashSessionChange({
            blockId: blockIdRef.current,
            query: hit.query,
            slashDocFrom,
            slashDocTo,
            offsetTop: pos.offsetTop,
            offsetLeft: pos.offsetLeft,
          });
          return;
        }
      }
      callbacksRef.current.onSlashSessionChange(null);
    },
    onSelectionUpdate({ editor: ed }) {
      if (!ed || ed.isDestroyed || !ed.view || !ed.schema) return;
      callbacksRef.current.onSelectionChange(blockIdRef.current, ed);
    },
  });

  const editorRef = useRef<Editor | null>(null);
  editorRef.current = editor;

  useEffect(() => {
    callbacksRef.current.registerEditor(blockId, editor);
    return () => {
      callbacksRef.current.registerEditor(blockId, null);
    };
  }, [blockId, callbacksRef, editor]);

  // Also listen to native DOM selectionchange inside this editor so tests & touch range changes trigger the floating pill reliably
  useEffect(() => {
    if (!editor || readOnly) return;
    const onNativeSelectionChange = () => {
      if (!editor || editor.isDestroyed || !editor.view) return;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
      const range = sel.getRangeAt(0);
      const domRoot = editor.view.dom;
      if (!domRoot.contains(range.commonAncestorContainer)) return;
      try {
        const from = editor.view.posAtDOM(range.startContainer, range.startOffset);
        const to = editor.view.posAtDOM(range.endContainer, range.endOffset);
        if (to > from && (editor.state.selection.from !== from || editor.state.selection.to !== to)) {
          editor.commands.setTextSelection({ from, to });
        }
        callbacksRef.current.onSelectionChange(blockIdRef.current, editor);
      } catch {
        // Ignore non-document DOM nodes
      }
    };
    document.addEventListener("selectionchange", onNativeSelectionChange);
    return () => document.removeEventListener("selectionchange", onNativeSelectionChange);
  }, [callbacksRef, editor, readOnly]);

  useEffect(() => {
    if (!editor || editor.isDestroyed || !editor.view || !editor.schema) return;
    editor.setEditable(!readOnly, false);
  }, [editor, readOnly]);

  useEffect(() => {
    if (!editor || editor.isDestroyed || !editor.view || !editor.schema) return;
    const current = tiptapJsonToMarkdown(editor.getJSON());
    if (value === current) {
      lastEmittedRef.current = value;
      return;
    }
    if (value !== lastEmittedRef.current) {
      lastEmittedRef.current = value;
      editor.commands.setContent(inlineMarkdownToHtml(value), { emitUpdate: false });
    }
  }, [editor, value]);

  return (
    <div className={cn("silan-tiptap w-full min-w-0", className)}>
      <EditorContent editor={editor} />
    </div>
  );
}

export function parseSurfaceSummary(raw: string): { title: string; kind: string; rows: Array<[string, string]> } | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const title = typeof parsed.title === "string" ? parsed.title : "交互工具块";
    const kind = typeof parsed.kind === "string" ? parsed.kind : "surface";
    const rows: Array<[string, string]> = [];
    if (Array.isArray(parsed.fields)) {
      for (const f of parsed.fields.slice(0, 6)) {
        if (f && typeof f === "object") {
          const rec = f as Record<string, unknown>;
          rows.push([String(rec.label ?? rec.key ?? "项"), String(rec.value ?? rec.defaultValue ?? "—")]);
        }
      }
    } else if (Array.isArray(parsed.columns)) {
      rows.push([
        "列定义",
        parsed.columns
          .map((c) => (typeof c === "string" ? c : String((c as Record<string, unknown>)?.label ?? "")))
          .join(" / "),
      ]);
    }
    if (typeof parsed.formula === "string") rows.push(["计算规则", parsed.formula]);
    return { title, kind, rows };
  } catch {
    return null;
  }
}

export function parseMarkdownTable(raw: string): string[][] | null {
  const lines = raw
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.includes("|"));
  if (lines.length < 2) return null;
  const rows = lines
    .filter((l) => !/^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/.test(l))
    .map((l) =>
      l
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((cell) => cell.trim()),
    );
  return rows.length > 0 ? rows : null;
}

function isNumericColumn(rows: readonly string[][], colIdx: number): boolean {
  const values = rows.slice(1).map((r) => (r[colIdx] ?? "").trim()).filter(Boolean);
  if (values.length === 0) return false;
  return values.every((v) => /^[¥$€£+\-.,0-9%\s/]+$/.test(v));
}

export function StructuredDataTable({ rows }: { readonly rows: readonly string[][] }) {
  const headerCells = rows[0] ?? [];
  const numericCols = useMemo(() => headerCells.map((_, idx) => isNumericColumn(rows, idx)), [rows, headerCells]);
  const data = useMemo(() => {
    return rows.slice(1).map((row) => {
      const rec: Record<string, string> = {};
      headerCells.forEach((_, idx) => {
        rec[`c_${idx}`] = row[idx] ?? "";
      });
      return rec;
    });
  }, [rows, headerCells]);

  const columns = useMemo<LegacyColumnDef<Record<string, string>>[]>(() => {
    return headerCells.map((label, idx) => ({
      accessorKey: `c_${idx}`,
      header: () => label,
      cell: (info) => String(info.getValue() ?? ""),
    }));
  }, [headerCells]);

  const table = useLegacyTable({ data, columns, getCoreRowModel: getCoreRowModel() });

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left border-collapse text-caption">
        <thead>
          {table.getHeaderGroups().map((hg) => (
            <tr key={hg.id} className="border-b border-hairline bg-recessed">
              {hg.headers.map((header, idx) => (
                <th
                  key={header.id}
                  className={cn("px-3 py-2 font-medium text-ink whitespace-nowrap", numericCols[idx] && "text-right")}
                >
                  {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                </th>
              ))}
            </tr>
          ))}
        </thead>
        <tbody>
          {table.getRowModel().rows.map((row) => (
            <tr key={row.id} className="border-t border-hairline hover:bg-surface-hover transition-colors">
              {row.getVisibleCells().map((cell, idx) => (
                <td
                  key={cell.id}
                  className={cn(
                    "px-3 py-3 text-ink-secondary align-top",
                    idx === 0 && "whitespace-nowrap text-ink font-medium",
                    numericCols[idx] && "text-right whitespace-nowrap tabular-nums text-ink",
                    idx !== 0 && !numericCols[idx] && "min-w-[144px] text-pretty",
                  )}
                >
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
