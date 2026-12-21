import { useEffect, useRef, useState } from "react";
import { autoUpdate, computePosition, flip, offset, shift, type VirtualElement } from "@floating-ui/dom";
import {
  CodeBlock,
  ListBullets,
  ListChecks,
  ListNumbers,
  Minus,
  Paragraph,
  Quotes,
  Table,
  TextHOne,
  TextHThree,
  TextHTwo,
} from "../icons";
import { cn } from "../lib/cn";

export type NoteSlashMenuItem = {
  id: string;
  label: string;
  desc: string;
  keywords?: readonly string[];
};

export const NOTE_SLASH_MENU_ITEMS: readonly NoteSlashMenuItem[] = [
  {
    id: "heading1",
    label: "一级标题",
    desc: "醒目的大章节标题（H1）",
    keywords: ["h1", "heading1", "title", "一级标题", "大标题", "标题"],
  },
  {
    id: "heading",
    label: "小节标题",
    desc: "二级标题划分结构（H2）",
    keywords: ["h2", "heading", "heading2", "小节", "二级标题", "标题"],
  },
  {
    id: "heading3",
    label: "三级标题",
    desc: "细分要点子标题（H3）",
    keywords: ["h3", "heading3", "三级标题", "子标题", "标题"],
  },
  {
    id: "paragraph",
    label: "正文",
    desc: "普通正文段落",
    keywords: ["p", "text", "paragraph", "正文", "段落"],
  },
  {
    id: "bulletList",
    label: "无序列表",
    desc: "用圆点整理并列要点",
    keywords: ["ul", "bullet", "list", "无序", "列表"],
  },
  {
    id: "orderedList",
    label: "有序列表",
    desc: "带序号的步骤或顺序清单",
    keywords: ["ol", "ordered", "number", "有序", "编号", "列表"],
  },
  {
    id: "task",
    label: "待办清单",
    desc: "可勾选的行动项清单",
    keywords: ["todo", "task", "check", "待办", "清单"],
  },
  {
    id: "table",
    label: "表格",
    desc: "插入 3×3 对比表格，可增删行列",
    keywords: ["table", "grid", "表格", "对比"],
  },
  {
    id: "quote",
    label: "引用",
    desc: "记录摘录或关键依据",
    keywords: ["quote", "blockquote", "引用"],
  },
  {
    id: "code",
    label: "代码块",
    desc: "等宽文本或代码片段",
    keywords: ["code", "fence", "代码"],
  },
  {
    id: "divider",
    label: "分割线",
    desc: "水平分割不同主题段落",
    keywords: ["hr", "divider", "line", "分割"],
  },
];

export function filterNoteSlashItems(
  query: string,
  items: readonly NoteSlashMenuItem[] = NOTE_SLASH_MENU_ITEMS,
): NoteSlashMenuItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  return items.filter(
    (item) =>
      item.label.toLowerCase().includes(q) ||
      item.desc.toLowerCase().includes(q) ||
      (item.keywords?.some((kw) => kw.toLowerCase().includes(q)) ?? false),
  );
}

function SlashItemIcon({ id }: { id: string }) {
  if (id === "heading1") return <TextHOne size={14} />;
  if (id === "heading") return <TextHTwo size={14} />;
  if (id === "heading3") return <TextHThree size={14} />;
  if (id === "bulletList") return <ListBullets size={14} />;
  if (id === "orderedList") return <ListNumbers size={14} />;
  if (id === "task") return <ListChecks size={14} />;
  if (id === "table") return <Table size={14} />;
  if (id === "quote") return <Quotes size={14} />;
  if (id === "code") return <CodeBlock size={14} />;
  if (id === "divider") return <Minus size={14} />;
  return <Paragraph size={14} />;
}

export type NoteSlashMenuViewProps = {
  open?: boolean;
  items?: readonly NoteSlashMenuItem[];
  selectedIndex?: number;
  rect?: DOMRect | null;
  getClientRect?: () => DOMRect | null;
  inline?: boolean;
  headerLabel?: string;
  onSelect: (item: NoteSlashMenuItem) => void;
  onHighlight?: (index: number) => void;
  className?: string;
};

/**
 * Pure Props-only `/` slash command popover.
 * Positions via `@floating-ui/dom` when `rect` is supplied, or renders directly inline when `inline` is true.
 */
export function NoteSlashMenuView({
  open = true,
  items = NOTE_SLASH_MENU_ITEMS,
  selectedIndex = 0,
  rect = null,
  getClientRect,
  inline = false,
  headerLabel = "输入 / 插入区块",
  onSelect,
  onHighlight,
  className,
}: NoteSlashMenuViewProps) {
  const floatingRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const el = floatingRef.current;
    if (inline || !open || !rect || !el) {
      setCoords(null);
      return;
    }
    let cancelled = false;
    const anchorRect = rect;
    const virtualRef: VirtualElement = {
      getBoundingClientRect: () => getClientRect?.() ?? anchorRect,
    };
    const update = () => {
      void computePosition(virtualRef, el, {
        strategy: "fixed",
        placement: "bottom-start",
        middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })],
      }).then(({ x, y }) => {
        if (!cancelled) setCoords({ x: Math.round(x), y: Math.round(y) });
      });
    };
    update();
    const stop = autoUpdate(virtualRef, el, update);
    return () => {
      cancelled = true;
      stop();
    };
  }, [inline, open, rect, getClientRect, items.length]);

  useEffect(() => {
    if (inline || !open || !floatingRef.current) return;
    const selected = floatingRef.current.querySelector<HTMLElement>('[aria-selected="true"]');
    selected?.scrollIntoView({ block: "nearest" });
  }, [inline, open, selectedIndex]);

  if (!open || items.length === 0) return null;

  const fallbackLeft = rect ? Math.max(8, rect.left) : 48;
  const fallbackTop = rect ? rect.bottom + 6 : 120;

  return (
    <div
      ref={floatingRef}
      role="listbox"
      aria-label="插入内容块"
      style={
        inline
          ? undefined
          : {
              left: `${coords ? coords.x : fallbackLeft}px`,
              top: `${coords ? coords.y : fallbackTop}px`,
            }
      }
      className={cn(
        "mat-glass-chrome anim-pop-in max-h-72 w-60 overflow-y-auto rounded-popover p-1.5",
        inline ? "relative" : "fixed z-40",
        className,
      )}
    >
      <div className="px-2 py-1 text-micro font-medium text-ink-4">{headerLabel}</div>
      {items.map((item, idx) => (
        <button
          key={item.id}
          type="button"
          role="option"
          aria-selected={idx === selectedIndex}
          onMouseEnter={() => onHighlight?.(idx)}
          onMouseDown={(e) => {
            e.preventDefault();
            onSelect(item);
          }}
          className={cn(
            "flex w-full items-center gap-2.5 rounded-row px-2 py-1.5 text-left transition-colors",
            idx === selectedIndex ? "bg-hover-2 text-ink" : "text-ink-2 hover:bg-hover hover:text-ink",
          )}
        >
          <span className="flex size-6 shrink-0 items-center justify-center rounded-control bg-canvas text-ink-3">
            <SlashItemIcon id={item.id} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-ui font-medium">{item.label}</span>
            <span className="block truncate text-micro text-ink-4">{item.desc}</span>
          </span>
        </button>
      ))}
    </div>
  );
}
