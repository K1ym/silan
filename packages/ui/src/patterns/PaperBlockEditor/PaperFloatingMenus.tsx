import { useEffect, useRef, useState } from "react";
import { Icon, type IconName } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";
import {
  SLASH_COMMAND_GROUP_LABELS,
  type PaperSlashCommandSpec,
  type SlashBlockPresetId,
  type SlashCommandGroupId,
} from "./markdown-inline.ts";

export interface BlockActionMenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: IconName;
  readonly badgeText?: string;
  readonly danger?: boolean;
  readonly separatorBefore?: boolean;
  readonly onSelect: () => void;
}

export function BlockActionMenu({
  items,
  onClose,
}: {
  readonly items: readonly BlockActionMenuItem[];
  readonly onClose: () => void;
}) {
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div
      role="menu"
      aria-label="块操作列表"
      data-testid="paper-block-menu"
      className="absolute left-0 top-full mt-1 z-50 w-[196px] max-h-[320px] overflow-y-auto rounded-control bg-surface p-1 select-none"
      style={{ boxShadow: "var(--shadow-popover)" }}
    >
      {items.map((item) => (
        <div key={item.id}>
          {item.separatorBefore ? <div className="my-1 border-t border-hairline" /> : null}
          <button
            type="button"
            role="menuitem"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              item.onSelect();
              onClose();
            }}
            className={cn(
              "w-full h-[30px] px-2 rounded-sm flex items-center gap-2 text-left text-caption transition-colors cursor-pointer",
              item.danger
                ? "text-danger hover:bg-danger-surface"
                : "text-ink hover:bg-surface-hover",
            )}
          >
            {item.icon ? (
              <Icon name={item.icon} size="sm" className="shrink-0" />
            ) : item.badgeText ? (
              <span
                aria-hidden="true"
                className="w-4 text-micro font-semibold text-ink-muted text-center shrink-0"
              >
                {item.badgeText}
              </span>
            ) : null}
            <span className="truncate">{item.label}</span>
          </button>
        </div>
      ))}
    </div>
  );
}

export interface SlashMenuAnchor {
  readonly offsetTop: number;
  readonly offsetLeft: number;
}

export interface SlashCommandMenuProps {
  readonly items: readonly PaperSlashCommandSpec[];
  readonly activeIndex: number;
  readonly anchor: SlashMenuAnchor;
  readonly query: string;
  readonly onHoverIndex: (idx: number) => void;
  readonly onSelect: (item: PaperSlashCommandSpec) => void;
}

export function SlashCommandMenu({
  items,
  activeIndex,
  anchor,
  query,
  onHoverIndex,
  onSelect,
}: SlashCommandMenuProps) {
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = listRef.current;
    if (!container) return;
    const activeNode = container.querySelector<HTMLElement>(`[data-slash-index="${activeIndex}"]`);
    activeNode?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex]);

  let lastGroup: SlashCommandGroupId | null = null;

  return (
    <div
      ref={listRef}
      role="listbox"
      aria-label="斜杠块命令菜单"
      data-testid="paper-slash-menu"
      className="absolute z-40 w-[232px] max-h-[336px] overflow-y-auto rounded-control bg-surface p-1 select-none"
      style={{
        top: `${anchor.offsetTop}px`,
        left: `${anchor.offsetLeft}px`,
        boxShadow: "var(--shadow-popover)",
      }}
    >
      {query ? (
        <div className="px-2 py-1 flex items-center justify-between text-micro text-ink-muted border-b border-hairline mb-0.5">
          <span>筛选命令</span>
          <span className="font-mono truncate max-w-[120px]">/{query}</span>
        </div>
      ) : null}

      {items.length === 0 ? (
        <div className="px-2.5 py-2 text-caption text-ink-muted">无匹配内容块</div>
      ) : (
        items.map((item, idx) => {
          const isActive = idx === activeIndex;
          const showGroupHeader = item.group !== lastGroup;
          lastGroup = item.group;

          return (
            <div key={item.id}>
              {showGroupHeader ? (
                <div
                  className={cn(
                    "px-2 pb-0.5 text-micro text-ink-muted font-medium",
                    idx === 0 ? "pt-1" : "pt-2",
                  )}
                >
                  {SLASH_COMMAND_GROUP_LABELS[item.group]}
                </div>
              ) : null}
              <button
                type="button"
                role="option"
                aria-selected={isActive}
                data-slash-index={idx}
                data-slash-id={item.id}
                onMouseEnter={() => onHoverIndex(idx)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSelect(item)}
                className={cn(
                  "w-full h-[30px] px-2 rounded-sm flex items-center justify-between gap-2 text-left transition-colors cursor-pointer",
                  isActive ? "bg-accent-soft text-accent-text" : "text-ink hover:bg-surface-hover",
                )}
              >
                <span className="min-w-0 inline-flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "w-[18px] h-[18px] inline-flex items-center justify-center shrink-0 text-micro font-semibold",
                      isActive ? "text-accent-text" : "text-ink-secondary",
                    )}
                  >
                    {item.icon ? <Icon name={item.icon} size={15} /> : item.badgeText}
                  </span>
                  <span className="text-caption font-medium truncate">{item.label}</span>
                </span>
                <span
                  aria-hidden="true"
                  className={cn(
                    "font-mono text-micro shrink-0",
                    isActive ? "text-accent-text" : "text-ink-muted",
                  )}
                >
                  {item.shortcutHint}
                </span>
              </button>
            </div>
          );
        })
      )}
    </div>
  );
}

export type InlineFormatAction = "bold" | "italic" | "strike" | "code";
export type QuickTurnIntoPreset = Extract<SlashBlockPresetId, "paragraph" | "h1" | "h2" | "h3" | "quote">;

const TURN_INTO_OPTIONS: ReadonlyArray<{ readonly id: QuickTurnIntoPreset; readonly label: string }> = [
  { id: "paragraph", label: "正文" },
  { id: "h1", label: "一级标题" },
  { id: "h2", label: "二级标题" },
  { id: "h3", label: "三级标题" },
  { id: "quote", label: "引用" },
];

export interface SelectionToolbarState {
  readonly blockId: string;
  readonly currentBlockLabel: string;
  readonly offsetTop: number;
  readonly offsetLeft: number;
  readonly activeMarks: {
    readonly bold: boolean;
    readonly italic: boolean;
    readonly strike: boolean;
    readonly code: boolean;
    readonly linkHref: string | null;
  };
}

export interface SelectionFormattingToolbarProps {
  readonly state: SelectionToolbarState;
  readonly onToggleMark: (mark: InlineFormatAction) => void;
  readonly onApplyLink: (href: string | null) => void;
  readonly onTurnInto: (preset: QuickTurnIntoPreset) => void;
  readonly onAskSilan?: () => void;
}

export function SelectionFormattingToolbar({
  state,
  onToggleMark,
  onApplyLink,
  onTurnInto,
  onAskSilan,
}: SelectionFormattingToolbarProps) {
  const [typeMenuOpen, setTypeMenuOpen] = useState(false);
  const [linkMode, setLinkMode] = useState(false);
  const [linkDraft, setLinkDraft] = useState(state.activeMarks.linkHref ?? "");

  useEffect(() => {
    setTypeMenuOpen(false);
    setLinkMode(false);
    setLinkDraft(state.activeMarks.linkHref ?? "");
  }, [state.blockId, state.activeMarks.linkHref]);

  return (
    <div
      role="toolbar"
      aria-label="文本格式工具栏"
      data-testid="paper-selection-toolbar"
      className="absolute z-40 rounded-control bg-surface px-1 py-1 inline-flex items-center gap-1 select-none"
      style={{
        top: `${state.offsetTop}px`,
        left: `${state.offsetLeft}px`,
        boxShadow: "var(--shadow-popover)",
      }}
    >
      {linkMode ? (
        <div className="flex items-center gap-1 px-1">
          <input
            type="url"
            aria-label="链接地址"
            value={linkDraft}
            onChange={(e) => setLinkDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onApplyLink(linkDraft.trim() || null);
                setLinkMode(false);
              } else if (e.key === "Escape") {
                e.preventDefault();
                setLinkMode(false);
              }
            }}
            placeholder="粘贴链接 https://..."
            autoFocus
            className="h-7 w-[184px] rounded-sm bg-recessed px-2 text-micro text-ink placeholder:text-ink-muted outline-none"
          />
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              onApplyLink(linkDraft.trim() || null);
              setLinkMode(false);
            }}
            className="h-7 px-2 rounded-sm bg-accent text-accent-fg text-micro font-medium cursor-pointer"
          >
            确认
          </button>
          {state.activeMarks.linkHref ? (
            <button
              type="button"
              aria-label="移除链接"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onApplyLink(null);
                setLinkMode(false);
              }}
              className="size-7 rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-danger hover:bg-danger-surface cursor-pointer"
            >
              <Icon name="trash" size="sm" />
            </button>
          ) : null}
          <button
            type="button"
            aria-label="取消链接编辑"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setLinkMode(false)}
            className="size-7 rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover cursor-pointer"
          >
            <Icon name="x" size="sm" />
          </button>
        </div>
      ) : (
        <>
          <div className="relative">
            <button
              type="button"
              aria-label="切换块类型"
              aria-expanded={typeMenuOpen}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setTypeMenuOpen((v) => !v)}
              className="h-7 px-2 rounded-sm inline-flex items-center gap-1 text-micro font-medium text-ink-secondary hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer whitespace-nowrap"
            >
              <span>{state.currentBlockLabel}</span>
              <Icon name="chevronDown" size="sm" />
            </button>
            {typeMenuOpen ? (
              <div
                role="menu"
                aria-label="转换为块类型"
                className="absolute left-0 top-full mt-1 z-50 w-[124px] rounded-control bg-surface p-1 space-y-1"
                style={{ boxShadow: "var(--shadow-popover)" }}
              >
                {TURN_INTO_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    role="menuitem"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      onTurnInto(opt.id);
                      setTypeMenuOpen(false);
                    }}
                    className="w-full px-2 py-1 rounded-sm text-left text-micro text-ink hover:bg-surface-hover transition-colors cursor-pointer"
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <span className="w-px h-4 bg-hairline shrink-0" aria-hidden="true" />

          <button
            type="button"
            aria-label="加粗"
            aria-pressed={state.activeMarks.bold}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onToggleMark("bold")}
            className={cn(
              "size-7 rounded-sm inline-flex items-center justify-center text-caption font-bold transition-colors cursor-pointer",
              state.activeMarks.bold
                ? "bg-accent-soft text-accent-text"
                : "text-ink-secondary hover:text-ink hover:bg-surface-hover",
            )}
          >
            B
          </button>

          <button
            type="button"
            aria-label="斜体"
            aria-pressed={state.activeMarks.italic}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onToggleMark("italic")}
            className={cn(
              "size-7 rounded-sm inline-flex items-center justify-center font-editorial italic text-body transition-colors cursor-pointer",
              state.activeMarks.italic
                ? "bg-accent-soft text-accent-text"
                : "text-ink-secondary hover:text-ink hover:bg-surface-hover",
            )}
          >
            I
          </button>

          <button
            type="button"
            aria-label="删除线"
            aria-pressed={state.activeMarks.strike}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onToggleMark("strike")}
            className={cn(
              "size-7 rounded-sm inline-flex items-center justify-center text-caption line-through transition-colors cursor-pointer",
              state.activeMarks.strike
                ? "bg-accent-soft text-accent-text"
                : "text-ink-secondary hover:text-ink hover:bg-surface-hover",
            )}
          >
            S
          </button>

          <button
            type="button"
            aria-label="行内代码"
            aria-pressed={state.activeMarks.code}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onToggleMark("code")}
            className={cn(
              "size-7 rounded-sm inline-flex items-center justify-center transition-colors cursor-pointer",
              state.activeMarks.code
                ? "bg-accent-soft text-accent-text"
                : "text-ink-secondary hover:text-ink hover:bg-surface-hover",
            )}
          >
            <Icon name="code" size="sm" />
          </button>

          <button
            type="button"
            aria-label="链接"
            aria-pressed={Boolean(state.activeMarks.linkHref)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setLinkDraft(state.activeMarks.linkHref ?? "");
              setLinkMode(true);
            }}
            className={cn(
              "size-7 rounded-sm inline-flex items-center justify-center transition-colors cursor-pointer",
              state.activeMarks.linkHref
                ? "bg-accent-soft text-accent-text"
                : "text-ink-secondary hover:text-ink hover:bg-surface-hover",
            )}
          >
            <Icon name="link" size="sm" />
          </button>

          {onAskSilan ? (
            <>
              <span className="w-px h-4 bg-hairline shrink-0" aria-hidden="true" />
              <button
                type="button"
                aria-label="问思岚"
                onMouseDown={(e) => e.preventDefault()}
                onClick={onAskSilan}
                className="h-7 px-2 rounded-sm inline-flex items-center gap-1 text-micro font-medium text-accent-text hover:bg-accent-soft transition-colors cursor-pointer whitespace-nowrap"
              >
                <Icon name="sparkles" size="sm" />
                <span>问思岚</span>
              </button>
            </>
          ) : null}
        </>
      )}
    </div>
  );
}
