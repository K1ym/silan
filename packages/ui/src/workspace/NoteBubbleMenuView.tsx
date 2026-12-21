import { useEffect, useState } from "react";
import {
  Check,
  Code,
  Columns,
  LinkBreak,
  LinkSimple,
  Minus,
  Paragraph,
  Plus,
  Rows,
  TextB,
  TextHOne,
  TextHThree,
  TextHTwo,
  TextItalic,
  TextStrikethrough,
  Trash,
  X,
} from "../icons";
import { cn } from "../lib/cn";

export type NoteBubbleHeadingLevel = 1 | 2 | 3;

export type NoteBubbleActiveMarks = {
  paragraph?: boolean;
  h1?: boolean;
  h2?: boolean;
  h3?: boolean;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  link?: boolean;
};

const UNSAFE_SCHEME_RX = /^\s*(?:javascript|data|vbscript|file):/i;
const SAFE_SCHEME_RX = /^(?:https?:\/\/|mailto:|\/(?!\/)|#)/i;

/** Validates and normalizes a link URL entered in the selection formatting toolbar. */
export function sanitizeNoteLinkHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || UNSAFE_SCHEME_RX.test(trimmed)) return null;
  if (SAFE_SCHEME_RX.test(trimmed)) return trimmed;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(?:[/?#].*)?$/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return null;
}

export type NoteBubbleMenuViewProps = {
  hasSelection: boolean;
  inTable: boolean;
  activeMarks: NoteBubbleActiveMarks;
  currentLinkHref?: string;
  sanitizeHref?: (raw: string) => string | null;
  linkOpen?: boolean;
  onLinkOpenChange?: (open: boolean) => void;
  onSetParagraph?: () => void;
  onToggleHeading?: (level: NoteBubbleHeadingLevel) => void;
  onToggleBold?: () => void;
  onToggleItalic?: () => void;
  onToggleStrike?: () => void;
  onToggleCode?: () => void;
  onApplyLink?: (href: string) => void;
  onUnsetLink?: () => void;
  onAddRow?: () => void;
  onDeleteRow?: () => void;
  onAddColumn?: () => void;
  onDeleteColumn?: () => void;
  onDeleteTable?: () => void;
  onFocusEditor?: () => void;
  className?: string;
};

/**
 * Pure Props-only floating formatting & table toolbar for dynamic notes.
 * Preserves `.mat-glass-chrome .anim-pop-in .silan-bubble-menu` chrome and local link-editing state.
 */
export function NoteBubbleMenuView({
  hasSelection,
  inTable,
  activeMarks,
  currentLinkHref = "",
  sanitizeHref,
  linkOpen: controlledLinkOpen,
  onLinkOpenChange,
  onSetParagraph,
  onToggleHeading,
  onToggleBold,
  onToggleItalic,
  onToggleStrike,
  onToggleCode,
  onApplyLink,
  onUnsetLink,
  onAddRow,
  onDeleteRow,
  onAddColumn,
  onDeleteColumn,
  onDeleteTable,
  onFocusEditor,
  className,
}: NoteBubbleMenuViewProps) {
  const [internalLinkOpen, setInternalLinkOpen] = useState(false);
  const [linkDraft, setLinkDraft] = useState("");
  const isLinkOpen = controlledLinkOpen ?? internalLinkOpen;
  const hasLink = Boolean(activeMarks.link);

  const setLinkOpen = (next: boolean) => {
    if (controlledLinkOpen === undefined) {
      setInternalLinkOpen(next);
    }
    onLinkOpenChange?.(next);
  };

  useEffect(() => {
    if (isLinkOpen && !hasSelection) {
      if (controlledLinkOpen === undefined) {
        setInternalLinkOpen(false);
      }
      onLinkOpenChange?.(false);
    }
  }, [controlledLinkOpen, hasSelection, isLinkOpen, onLinkOpenChange]);

  const openLinkEditor = () => {
    setLinkDraft(currentLinkHref);
    setLinkOpen(true);
  };

  const applyLink = () => {
    const normalize = sanitizeHref ?? sanitizeNoteLinkHref;
    const clean = normalize(linkDraft);
    if (!clean) {
      if (!linkDraft.trim()) {
        onUnsetLink?.();
        setLinkOpen(false);
      }
      return;
    }
    onApplyLink?.(clean);
    setLinkOpen(false);
  };

  return (
    <div
      role="toolbar"
      aria-label={inTable && !hasSelection ? "表格操作工具栏" : "文本格式工具栏"}
      className={cn("mat-glass-chrome anim-pop-in silan-bubble-menu", className)}
    >
      {isLinkOpen ? (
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
                onFocusEditor?.();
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
                onUnsetLink?.();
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
              onFocusEditor?.();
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
                    data-active={Boolean(activeMarks.paragraph)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onSetParagraph?.()}
                    className="silan-bubble-btn"
                  >
                    <Paragraph size={13.5} />
                  </button>
                  <button
                    type="button"
                    title="一级标题"
                    aria-label="一级标题"
                    data-active={Boolean(activeMarks.h1)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onToggleHeading?.(1)}
                    className="silan-bubble-btn"
                  >
                    <TextHOne size={13.5} />
                  </button>
                  <button
                    type="button"
                    title="二级标题"
                    aria-label="二级标题"
                    data-active={Boolean(activeMarks.h2)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onToggleHeading?.(2)}
                    className="silan-bubble-btn"
                  >
                    <TextHTwo size={13.5} />
                  </button>
                  <button
                    type="button"
                    title="三级标题"
                    aria-label="三级标题"
                    data-active={Boolean(activeMarks.h3)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onToggleHeading?.(3)}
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
                data-active={Boolean(activeMarks.bold)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onToggleBold?.()}
                className="silan-bubble-btn"
              >
                <TextB size={13.5} />
              </button>
              <button
                type="button"
                title="斜体"
                aria-label="斜体"
                data-active={Boolean(activeMarks.italic)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onToggleItalic?.()}
                className="silan-bubble-btn"
              >
                <TextItalic size={13.5} />
              </button>
              <button
                type="button"
                title="删除线"
                aria-label="删除线"
                data-active={Boolean(activeMarks.strike)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onToggleStrike?.()}
                className="silan-bubble-btn"
              >
                <TextStrikethrough size={13.5} />
              </button>
              <button
                type="button"
                title="行内代码"
                aria-label="行内代码"
                data-active={Boolean(activeMarks.code)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onToggleCode?.()}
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
                  onClick={() => onUnsetLink?.()}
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
                onClick={() => onAddRow?.()}
                className="silan-bubble-btn silan-bubble-btn-label"
              >
                <Rows size={13} />
                <Plus size={10} />
                <span>增行</span>
              </button>
              <button
                type="button"
                title="删除当前行"
                aria-label="删行"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onDeleteRow?.()}
                className="silan-bubble-btn silan-bubble-btn-label"
              >
                <Rows size={13} />
                <Minus size={10} />
                <span>删行</span>
              </button>
              <button
                type="button"
                title="右侧增列"
                aria-label="增列"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onAddColumn?.()}
                className="silan-bubble-btn silan-bubble-btn-label"
              >
                <Columns size={13} />
                <Plus size={10} />
                <span>增列</span>
              </button>
              <button
                type="button"
                title="删除当前列"
                aria-label="删列"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onDeleteColumn?.()}
                className="silan-bubble-btn silan-bubble-btn-label"
              >
                <Columns size={13} />
                <Minus size={10} />
                <span>删列</span>
              </button>
              <button
                type="button"
                title="删除表格"
                aria-label="删除表格"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onDeleteTable?.()}
                className="silan-bubble-btn silan-bubble-btn-danger"
              >
                <Trash size={13} />
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
}
