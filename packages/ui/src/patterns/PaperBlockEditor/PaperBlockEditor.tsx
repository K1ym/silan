import { useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import { flexRender } from "@tanstack/react-table";
import { getCoreRowModel, useLegacyTable, type LegacyColumnDef } from "@tanstack/react-table/legacy";
import { Button } from "../../components/Button/Button.tsx";
import { DropdownMenu } from "../../components/DropdownMenu/DropdownMenu.tsx";
import { Icon } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";

export type PaperBlockKind =
  | "heading"
  | "paragraph"
  | "list"
  | "code"
  | "quote"
  | "table"
  | "divider"
  | "surface";

export type PaperBlockAuthor = "user" | "silan" | "persona";

export interface PaperBlockItem {
  readonly id: string;
  readonly kind: PaperBlockKind;
  readonly headingLevel: number | null;
  readonly content: string;
  readonly author: PaperBlockAuthor;
}

export interface PaperConflictItem {
  readonly blockId: string;
  readonly humanContent: string;
  readonly agentContent: string;
  readonly reason: string;
}

export interface PaperBlockEditorProps {
  readonly title: string;
  readonly onTitleChange: (title: string) => void;
  readonly blocks: readonly PaperBlockItem[];
  readonly onChangeBlock: (blockId: string, content: string) => void;
  readonly onAddBlock: (kind: PaperBlockKind, afterBlockId?: string) => void;
  readonly onDeleteBlock: (blockId: string) => void;
  readonly conflict?: PaperConflictItem | null;
  readonly onResolveConflict?: (mode: "keep_mine" | "accept_agent" | "merge_both") => void;
  readonly onAskSilanAboutBlock?: (block: PaperBlockItem) => void;
  readonly readOnly?: boolean;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function plainTextToHtml(text: string): string {
  if (!text) return "<p></p>";
  return text
    .split("\n")
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join("");
}

function TiptapRichBlock({
  value,
  placeholder,
  readOnly,
  className,
  onChange,
}: {
  readonly value: string;
  readonly placeholder: string;
  readonly readOnly: boolean;
  readonly className?: string;
  readonly onChange: (next: string) => void;
}) {
  const lastEmittedRef = useRef(value);
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: false,
        codeBlock: false,
        blockquote: false,
        horizontalRule: false,
      }),
      Placeholder.configure({
        placeholder,
      }),
    ],
    content: plainTextToHtml(value),
    editable: !readOnly,
    onUpdate({ editor: ed }) {
      if (!ed || ed.isDestroyed || !ed.view || !ed.schema) return;
      const nextText = ed.getText({ blockSeparator: "\n" });
      if (nextText !== lastEmittedRef.current) {
        lastEmittedRef.current = nextText;
        onChange(nextText);
      }
    },
  });

  useEffect(() => {
    if (!editor || editor.isDestroyed || !editor.view || !editor.schema) return;
    editor.setEditable(!readOnly, false);
  }, [editor, readOnly]);

  useEffect(() => {
    if (!editor || editor.isDestroyed || !editor.view || !editor.schema) return;
    const current = editor.getText({ blockSeparator: "\n" });
    if (value !== current && value !== lastEmittedRef.current) {
      lastEmittedRef.current = value;
      editor.commands.setContent(plainTextToHtml(value), { emitUpdate: false });
    }
  }, [editor, value]);

  return (
    <div className={cn("silan-tiptap w-full", className)}>
      <EditorContent editor={editor} />
    </div>
  );
}

function parseSurfaceSummary(raw: string): { title: string; kind: string; rows: Array<[string, string]> } | null {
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
          rows.push([
            String(rec.label ?? rec.key ?? "项"),
            String(rec.value ?? rec.defaultValue ?? "—"),
          ]);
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

function parseMarkdownTable(raw: string): string[][] | null {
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

function StructuredDataTable({ rows }: { readonly rows: readonly string[][] }) {
  const headerCells = rows[0] ?? [];
  const numericCols = useMemo(
    () => headerCells.map((_, idx) => isNumericColumn(rows, idx)),
    [rows, headerCells],
  );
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

  const table = useLegacyTable({
    data,
    columns,
    getCoreRowModel: getCoreRowModel(),
  });

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left border-collapse text-caption">
        <thead>
          {table.getHeaderGroups().map((hg) => (
            <tr key={hg.id} className="border-b border-hairline bg-recessed">
              {hg.headers.map((header, idx) => (
                <th
                  key={header.id}
                  className={cn(
                    "px-3 py-2 font-medium text-ink whitespace-nowrap",
                    numericCols[idx] && "text-right",
                  )}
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

export function PaperBlockEditor({
  title,
  onTitleChange,
  blocks,
  onChangeBlock,
  onAddBlock,
  onDeleteBlock,
  conflict,
  onResolveConflict,
  onAskSilanAboutBlock,
  readOnly = false,
}: PaperBlockEditorProps) {
  const [editingSurfaceId, setEditingSurfaceId] = useState<string | null>(null);
  const [editingTableId, setEditingTableId] = useState<string | null>(null);

  const renderAuthorBadge = (block: PaperBlockItem) => {
    if (block.author === "silan") {
      return (
        <span className="h-5 px-2 inline-flex items-center text-micro rounded-pill bg-accent-soft text-accent-text font-medium whitespace-nowrap shrink-0">
          Silan
        </span>
      );
    }
    if (block.author === "persona") {
      return (
        <span className="h-5 px-2 inline-flex items-center text-micro rounded-pill bg-recessed text-ink-secondary font-medium whitespace-nowrap shrink-0">
          协作者
        </span>
      );
    }
    return null;
  };

  const renderCardMoreMenu = (block: PaperBlockItem) => {
    if (readOnly) return null;
    const menuItems = [
      ...(onAskSilanAboutBlock
        ? [
            {
              id: "ask",
              label: "问 Silan",
              icon: "message" as const,
              onSelect: () => onAskSilanAboutBlock(block),
            },
          ]
        : []),
      ...(blocks.length > 1
        ? [
            {
              id: "delete",
              label: "删除此块",
              icon: "trash" as const,
              destructive: true,
              onSelect: () => onDeleteBlock(block.id),
            },
          ]
        : []),
    ];
    if (menuItems.length === 0) return null;
    return (
      <DropdownMenu
        align="end"
        trigger={
          <button
            type="button"
            aria-label="更多操作"
            className="size-7 rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer shrink-0"
          >
            <Icon name="more" size="sm" />
          </button>
        }
        items={menuItems}
      />
    );
  };

  const renderBlockMetaActions = (block: PaperBlockItem, inline: boolean) => {
    if (inline) return renderCardMoreMenu(block);
    const hasActions = !readOnly && (Boolean(onAskSilanAboutBlock) || blocks.length > 1);
    if (!hasActions) return null;
    return (
      <div
        className="flex opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto transition-opacity absolute right-1 -top-7 z-10 items-center gap-1 rounded-pill bg-surface px-2 py-1"
        style={{ boxShadow: "var(--shadow-popover)" }}
      >
        {!readOnly && onAskSilanAboutBlock ? (
          <button
            type="button"
            onClick={() => onAskSilanAboutBlock(block)}
            className="h-6 px-2 inline-flex items-center text-micro rounded-pill bg-recessed text-ink-secondary hover:text-accent cursor-pointer whitespace-nowrap shrink-0"
          >
            问 Silan
          </button>
        ) : null}
        {!readOnly && blocks.length > 1 ? (
          <button
            type="button"
            aria-label="删除此块"
            onClick={() => onDeleteBlock(block.id)}
            className="size-6 rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-danger hover:bg-danger-surface cursor-pointer shrink-0"
          >
            <Icon name="trash" size="sm" />
          </button>
        ) : null}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <textarea
        rows={1}
        value={title}
        readOnly={readOnly}
        onChange={(e) => onTitleChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
          }
        }}
        placeholder="无标题"
        aria-label="文档标题"
        className="w-full bg-transparent font-editorial text-display font-semibold tracking-tight text-ink placeholder:text-ink-muted outline-none resize-none overflow-hidden field-sizing-content"
      />

      {conflict && onResolveConflict ? (
        <div className="rounded-control bg-accent-soft p-4 space-y-3">
          <div className="flex items-center gap-2 text-caption font-semibold text-accent-text">
            <Icon name="alert" size="sm" />
            <span>检测到同步改写分歧 · 已保留你的手改</span>
          </div>
          <p className="text-caption text-ink-secondary">{conflict.reason}</p>
          <div className="grid sm:grid-cols-2 gap-3 text-caption">
            <div className="rounded-control bg-surface p-3 space-y-1" style={{ boxShadow: "var(--shadow-card)" }}>
              <div className="font-medium text-accent-text">你的版本</div>
              <div className="text-ink whitespace-pre-wrap">{conflict.humanContent}</div>
            </div>
            <div className="rounded-control bg-surface p-3 space-y-1" style={{ boxShadow: "var(--shadow-card)" }}>
              <div className="font-medium text-ink-secondary">Silan 建议</div>
              <div className="text-ink whitespace-pre-wrap">{conflict.agentContent}</div>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="secondary" size="xs" onClick={() => onResolveConflict("keep_mine")}>
              保留我的
            </Button>
            <Button variant="secondary" size="xs" onClick={() => onResolveConflict("accept_agent")}>
              采用 Silan
            </Button>
            <Button variant="primary" size="xs" onClick={() => onResolveConflict("merge_both")}>
              合并两版
            </Button>
          </div>
        </div>
      ) : null}

      <div className="space-y-4">
        {blocks.map((block) => {
          const isSilanBlock = block.author !== "user";
          const isCardBlock = block.kind === "table" || block.kind === "surface";

          return (
            <div
              key={block.id}
              data-block-id={block.id}
              data-block-kind={block.kind}
              className={cn(
                "group relative rounded-sm transition-colors",
                !isCardBlock && "px-2 py-1 -mx-2",
                !isSilanBlock && !isCardBlock && "hover:bg-surface-hover",
              )}
            >
              {!isCardBlock ? renderBlockMetaActions(block, false) : null}
              {!isCardBlock && block.kind !== "quote" && isSilanBlock ? (
                <div className="mb-1 flex items-center gap-2">
                  {renderAuthorBadge(block)}
                </div>
              ) : null}

              {block.kind === "divider" ? (
                <hr className="border-t border-dotted border-hairline my-4" />
              ) : block.kind === "surface" ? (
                (() => {
                  const parsed = parseSurfaceSummary(block.content);
                  const isEditing = editingSurfaceId === block.id;
                  return (
                    <div className="rounded-control bg-recessed p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <Icon name="wrench" size="sm" className="text-accent shrink-0" />
                          <span className="text-ui font-semibold text-ink truncate">
                            {parsed?.title ?? "个人工具"}
                          </span>
                          {renderAuthorBadge(block)}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {!readOnly ? (
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => setEditingSurfaceId(isEditing ? null : block.id)}
                            >
                              {isEditing ? "完成" : "编辑配置"}
                            </Button>
                          ) : null}
                          {renderCardMoreMenu(block)}
                        </div>
                      </div>
                      {!isEditing && parsed && parsed.rows.length > 0 ? (
                        <div className="divide-y divide-hairline">
                          {parsed.rows.map(([k, v]) => (
                            <div key={k} className="py-2 flex items-baseline justify-between gap-4 text-caption">
                              <span className="text-ink-muted shrink-0">{k}</span>
                              <span className="text-ink font-medium text-right tabular-nums">{v}</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <textarea
                          value={block.content}
                          readOnly={readOnly}
                          onChange={(e) => onChangeBlock(block.id, e.target.value)}
                          rows={Math.min(10, Math.max(3, block.content.split("\n").length))}
                          aria-label="交互工具块配置"
                          className="w-full rounded-sm bg-code p-3 text-micro text-ink outline-none resize-y"
                          style={{ fontFamily: "var(--font-mono)" }}
                        />
                      )}
                    </div>
                  );
                })()
              ) : block.kind === "table" ? (
                (() => {
                  const rows = parseMarkdownTable(block.content);
                  const isEditing = editingTableId === block.id || !rows;
                  return (
                    <div className="rounded-control bg-surface border border-hairline overflow-hidden">
                      {!readOnly || isSilanBlock ? (
                        <div className="px-3 py-1 flex items-center justify-between gap-2 text-micro text-ink-muted border-b border-hairline">
                          <div className="flex items-center gap-2">{renderAuthorBadge(block)}</div>
                          <div className="flex items-center gap-1 shrink-0">
                            {!readOnly && rows ? (
                              <button
                                type="button"
                                onClick={() => setEditingTableId(isEditing ? null : block.id)}
                                className="text-accent-text hover:underline cursor-pointer whitespace-nowrap px-2 py-1 shrink-0"
                              >
                                {isEditing ? "预览" : "编辑"}
                              </button>
                            ) : null}
                            {renderCardMoreMenu(block)}
                          </div>
                        </div>
                      ) : null}
                      {isEditing ? (
                        <textarea
                          value={block.content}
                          readOnly={readOnly}
                          onChange={(e) => onChangeBlock(block.id, e.target.value)}
                          rows={Math.min(10, Math.max(3, block.content.split("\n").length))}
                          aria-label="表格内容"
                          className="w-full p-3 text-micro text-ink bg-surface outline-none resize-y"
                          style={{ fontFamily: "var(--font-mono)" }}
                        />
                      ) : (
                        <StructuredDataTable rows={rows} />
                      )}
                    </div>
                  );
                })()
              ) : block.kind === "heading" ? (
                <TiptapRichBlock
                  value={block.content}
                  placeholder="小节标题"
                  readOnly={readOnly}
                  onChange={(next) => onChangeBlock(block.id, next)}
                  className={cn(
                    "font-semibold text-ink text-pretty",
                    block.headingLevel === 3 ? "text-heading" : "text-title",
                  )}
                />
              ) : block.kind === "code" ? (
                <textarea
                  value={block.content}
                  readOnly={readOnly}
                  onChange={(e) => onChangeBlock(block.id, e.target.value)}
                  rows={Math.min(12, Math.max(3, block.content.split("\n").length))}
                  className="w-full rounded-control bg-code p-3 text-micro text-ink outline-none resize-y"
                  style={{ fontFamily: "var(--font-mono)" }}
                />
              ) : block.kind === "quote" ? (
                <div className="rounded-control bg-callout p-4 space-y-2">
                  {isSilanBlock ? (
                    <div className="flex items-center gap-2">
                      {renderAuthorBadge(block)}
                      <span className="text-micro text-ink-muted">共写草稿</span>
                    </div>
                  ) : null}
                  <TiptapRichBlock
                    value={block.content}
                    placeholder="摘要或引述…"
                    readOnly={readOnly}
                    onChange={(next) => onChangeBlock(block.id, next)}
                    className="w-full text-ui text-ink-secondary text-pretty"
                  />
                </div>
              ) : (
                <TiptapRichBlock
                  value={block.content}
                  placeholder="继续书写，或随时呼出 Silan 协作…"
                  readOnly={readOnly}
                  onChange={(next) => onChangeBlock(block.id, next)}
                  className="text-body text-ink text-pretty"
                />
              )}
            </div>
          );
        })}
      </div>

      {!readOnly ? (
        <div className="pt-2">
          <DropdownMenu
            trigger={
              <Button variant="ghost" size="xs" className="text-ink-muted hover:text-ink">
                <Icon name="plus" size="sm" />
                添加内容块
              </Button>
            }
            items={[
              { id: "paragraph", label: "段落", icon: "plus", onSelect: () => onAddBlock("paragraph") },
              { id: "heading", label: "小节标题", icon: "fileText", onSelect: () => onAddBlock("heading") },
              { id: "list", label: "清单", icon: "list", onSelect: () => onAddBlock("list") },
              { id: "quote", label: "摘要块", icon: "quote", onSelect: () => onAddBlock("quote") },
              { id: "table", label: "结构化表格", icon: "table", onSelect: () => onAddBlock("table") },
              { id: "surface", label: "个人工具块", icon: "wrench", onSelect: () => onAddBlock("surface") },
            ]}
          />
        </div>
      ) : null}
    </div>
  );
}
