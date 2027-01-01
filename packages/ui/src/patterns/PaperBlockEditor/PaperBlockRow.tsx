import type { ReactNode } from "react";
import { Icon } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";
import {
  formatListBlockContent,
  parseListBlockContent,
} from "./markdown-inline.ts";
import {
  TiptapRichBlock,
  type RichBlockCallbacks,
} from "./PaperBlockContent.tsx";
import type { PaperBlockItem } from "./PaperBlockEditor.tsx";
import {
  BlockActionMenu,
  type BlockActionMenuItem,
} from "./PaperFloatingMenus.tsx";
import {
  PaperSurfaceBlockView,
  PaperTableBlockView,
} from "./PaperSpecialBlocks.tsx";

export interface PaperBlockRowProps {
  readonly block: PaperBlockItem;
  readonly index: number;
  readonly totalBlocks: number;
  readonly readOnly: boolean;
  readonly isMenuActive: boolean;
  readonly isMultiSelected: boolean;
  readonly isBeingDragged: boolean;
  readonly isTypingQuiet: boolean;
  readonly isEditingSurface: boolean;
  readonly isEditingTable: boolean;
  readonly numberedOrdinal: number;
  readonly containerRef: React.RefObject<HTMLDivElement | null>;
  readonly callbacksRef: React.RefObject<RichBlockCallbacks>;
  readonly menuItems: readonly BlockActionMenuItem[];
  readonly onFocusBlockRow: (blockId: string) => void;
  readonly onGutterPlusClick: () => void;
  readonly onGripPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => void;
  readonly onGripClickFallback: (e: React.MouseEvent<HTMLButtonElement>) => void;
  readonly onCloseMenu: () => void;
  readonly onToggleSurfaceEdit: () => void;
  readonly onToggleTableEdit: () => void;
  readonly onEditBlockContent: (nextContent: string) => void;
  readonly onCodeBackspaceAtStart: () => boolean;
}

function renderAuthorBadge(block: PaperBlockItem): ReactNode {
  if (block.author === "silan") {
    return (
      <span className="h-5 px-2 inline-flex items-center text-micro rounded-pill bg-accent-soft text-accent-text font-medium whitespace-nowrap shrink-0 opacity-0 group-hover/block:opacity-100 focus-within:opacity-100 transition-opacity select-none">
        Silan
      </span>
    );
  }
  if (block.author === "persona") {
    return (
      <span className="h-5 px-2 inline-flex items-center text-micro rounded-pill bg-recessed text-ink-secondary font-medium whitespace-nowrap shrink-0 opacity-0 group-hover/block:opacity-100 focus-within:opacity-100 transition-opacity select-none">
        协作者
      </span>
    );
  }
  return null;
}

export function PaperBlockRow({
  block,
  index,
  totalBlocks,
  readOnly,
  isMenuActive,
  isMultiSelected,
  isBeingDragged,
  isTypingQuiet,
  isEditingSurface,
  isEditingTable,
  numberedOrdinal,
  containerRef,
  callbacksRef,
  menuItems,
  onFocusBlockRow,
  onGutterPlusClick,
  onGripPointerDown,
  onGripClickFallback,
  onCloseMenu,
  onToggleSurfaceEdit,
  onToggleTableEdit,
  onEditBlockContent,
  onCodeBackspaceAtStart,
}: PaperBlockRowProps) {
  const isSilanBlock = block.author !== "user";
  const isCardBlock = block.kind === "table" || block.kind === "surface";
  const authorBadge = renderAuthorBadge(block);

  return (
    <div
      data-block-id={block.id}
      data-block-kind={block.kind}
      data-block-selected={isMultiSelected ? "true" : undefined}
      onFocusCapture={() => onFocusBlockRow(block.id)}
      className={cn(
        "group group/block relative rounded-sm py-1 transition-colors",
        isMenuActive && "bg-accent-soft",
        isMultiSelected && "bg-accent-soft/75",
        isBeingDragged && "opacity-45",
      )}
    >
      {!readOnly ? (
        <div
          data-testid="paper-block-gutter"
          className={cn(
            "hidden md:inline-flex items-center gap-0.5 absolute right-full mr-[8px] top-1 z-20 select-none transition-opacity",
            isMenuActive
              ? "opacity-100"
              : isTypingQuiet
                ? "opacity-0 pointer-events-none"
                : "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
          )}
        >
          <button
            type="button"
            data-gutter-plus="true"
            aria-label="在下方插入块"
            title="点击插入内容块"
            onClick={onGutterPlusClick}
            className="w-6 h-6 min-w-[24px] min-h-[24px] rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer"
          >
            <Icon name="plus" size="sm" />
          </button>
          <div className="relative">
            <button
              type="button"
              data-gutter-grip="true"
              aria-label="块操作菜单"
              aria-haspopup="menu"
              aria-expanded={isMenuActive}
              title="点击打开菜单 · 拖拽移动排序"
              onPointerDown={onGripPointerDown}
              onClick={onGripClickFallback}
              className={cn(
                "w-6 h-6 min-w-[24px] min-h-[24px] rounded-sm inline-flex items-center justify-center transition-colors cursor-grab active:cursor-grabbing",
                isMenuActive
                  ? "bg-accent-soft text-accent-text"
                  : "text-ink-muted hover:text-ink hover:bg-surface-hover",
              )}
            >
              <Icon name="gripVertical" size="sm" />
            </button>
            {isMenuActive ? (
              <BlockActionMenu items={menuItems} onClose={onCloseMenu} />
            ) : null}
          </div>
        </div>
      ) : null}

      {!isCardBlock && isSilanBlock ? (
        <div className="absolute right-1 top-1 z-10 pointer-events-none flex items-center">
          {authorBadge}
        </div>
      ) : null}

      {block.kind === "divider" ? (
        <div className="py-3">
          <hr className="border-t border-hairline" />
        </div>
      ) : block.kind === "surface" ? (
        <PaperSurfaceBlockView
          content={block.content}
          readOnly={readOnly}
          isEditing={isEditingSurface}
          authorBadge={authorBadge}
          onToggleEdit={onToggleSurfaceEdit}
          onChange={onEditBlockContent}
        />
      ) : block.kind === "table" ? (
        <PaperTableBlockView
          content={block.content}
          readOnly={readOnly}
          isEditingExplicit={isEditingTable}
          isSilanBlock={isSilanBlock}
          authorBadge={authorBadge}
          onToggleEdit={onToggleTableEdit}
          onChange={onEditBlockContent}
        />
      ) : block.kind === "heading" ? (
        <TiptapRichBlock
          blockId={block.id}
          value={block.content}
          placeholder={
            block.headingLevel === 1
              ? "一级标题"
              : block.headingLevel === 3
                ? "三级标题"
                : "二级标题"
          }
          readOnly={readOnly}
          containerRef={containerRef}
          callbacksRef={callbacksRef}
          onChange={onEditBlockContent}
          className={cn(
            "font-semibold text-ink text-pretty tracking-tight",
            block.headingLevel === 1
              ? "text-display pt-4 pb-1"
              : block.headingLevel === 3
                ? "text-heading pt-2"
                : "text-title pt-3",
          )}
        />
      ) : block.kind === "list" ? (
        (() => {
          const parsedList = parseListBlockContent(block.content);
          return (
            <div className="flex items-start gap-2">
              {parsedList.variant === "todo" ? (
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={parsedList.checked}
                  aria-label={parsedList.checked ? "标为未完成" : "标为已完成"}
                  disabled={readOnly}
                  onClick={() =>
                    onEditBlockContent(
                      formatListBlockContent("todo", parsedList.body, !parsedList.checked),
                    )
                  }
                  className="w-6 h-6 min-w-[24px] min-h-[24px] -ml-1 inline-flex items-center justify-center shrink-0 cursor-pointer disabled:cursor-default group/todo"
                >
                  <span
                    className={cn(
                      "w-[16px] h-[16px] rounded-xs border inline-flex items-center justify-center transition-colors",
                      parsedList.checked
                        ? "bg-accent border-accent text-accent-fg"
                        : "border-strong bg-surface group-hover/todo:border-accent",
                    )}
                  >
                    {parsedList.checked ? (
                      <Icon name="check" size={11} strokeWidth={2.25} />
                    ) : null}
                  </span>
                </button>
              ) : parsedList.variant === "numbered" ? (
                <span className="w-5 pt-0 text-body text-ink-muted tabular-nums text-right shrink-0 select-none">
                  {numberedOrdinal}.
                </span>
              ) : (
                <span className="w-4 pt-0 text-body text-ink-secondary text-center shrink-0 select-none">
                  •
                </span>
              )}
              <TiptapRichBlock
                blockId={block.id}
                value={parsedList.body}
                placeholder={
                  parsedList.variant === "todo"
                    ? "待办事项"
                    : parsedList.variant === "numbered"
                      ? "列表项"
                      : "要点"
                }
                readOnly={readOnly}
                containerRef={containerRef}
                callbacksRef={callbacksRef}
                onChange={(nextBody) =>
                  onEditBlockContent(
                    formatListBlockContent(
                      parsedList.variant,
                      nextBody,
                      parsedList.checked,
                      numberedOrdinal,
                    ),
                  )
                }
                className={cn(
                  "text-body text-pretty",
                  parsedList.variant === "todo" && parsedList.checked
                    ? "line-through text-ink-muted"
                    : "text-ink",
                )}
              />
            </div>
          );
        })()
      ) : block.kind === "code" ? (
        <div className="my-1 rounded-control bg-code border border-hairline p-3">
          <textarea
            value={block.content}
            readOnly={readOnly}
            aria-label="代码块内容"
            placeholder="输入代码…"
            onChange={(e) => onEditBlockContent(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Backspace" &&
                e.currentTarget.selectionStart === 0 &&
                e.currentTarget.selectionEnd === 0
              ) {
                if (onCodeBackspaceAtStart()) {
                  e.preventDefault();
                }
              }
            }}
            rows={Math.min(14, Math.max(3, block.content.split("\n").length))}
            className="w-full bg-transparent text-caption text-ink placeholder:text-ink-muted outline-none resize-y"
            style={{ fontFamily: "var(--font-mono)" }}
          />
        </div>
      ) : block.kind === "quote" ? (
        <div className="my-1 rounded-none border-l-2 border-quote-bar pl-3.5 py-1">
          <TiptapRichBlock
            blockId={block.id}
            value={block.content}
            placeholder="引述或重点摘要…"
            readOnly={readOnly}
            containerRef={containerRef}
            callbacksRef={callbacksRef}
            onChange={onEditBlockContent}
            className="w-full text-body text-ink-secondary text-pretty"
          />
        </div>
      ) : (
        <TiptapRichBlock
          blockId={block.id}
          value={block.content}
          placeholder={
            index === 0 && totalBlocks === 1
              ? "输入「/」呼出内容块命令，或直接开始书写…"
              : ""
          }
          readOnly={readOnly}
          containerRef={containerRef}
          callbacksRef={callbacksRef}
          onChange={onEditBlockContent}
          className="text-body text-ink text-pretty"
        />
      )}
    </div>
  );
}
