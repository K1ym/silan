import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { Extension, type Editor, type Range } from "@tiptap/core";
import { Suggestion, type SuggestionProps } from "@tiptap/suggestion";
import { autoUpdate, computePosition, flip, offset, shift, type VirtualElement } from "@floating-ui/dom";
import {
  CodeBlock, ListBullets, ListChecks, ListNumbers, Minus,
  Paragraph, Quotes, Table, TextHOne, TextHThree, TextHTwo,
} from "@/ui/icons";
import { cn } from "@/lib/cn";

export type SlashItem = {
  id: string;
  label: string;
  desc: string;
  keywords: string[];
  run: (editor: Editor, range: Range) => void;
};

export const SLASH_ITEMS: readonly SlashItem[] = [
  {
    id: "heading1",
    label: "一级标题",
    desc: "醒目的大章节标题（H1）",
    keywords: ["h1", "heading1", "title", "一级标题", "大标题", "标题"],
    run: (e, range) => e.chain().focus().deleteRange(range).setNode("heading", { level: 1 }).run(),
  },
  {
    id: "heading",
    label: "小节标题",
    desc: "二级标题划分结构（H2）",
    keywords: ["h2", "heading", "heading2", "小节", "二级标题", "标题"],
    run: (e, range) => e.chain().focus().deleteRange(range).setNode("heading", { level: 2 }).run(),
  },
  {
    id: "heading3",
    label: "三级标题",
    desc: "细分要点子标题（H3）",
    keywords: ["h3", "heading3", "三级标题", "子标题", "标题"],
    run: (e, range) => e.chain().focus().deleteRange(range).setNode("heading", { level: 3 }).run(),
  },
  {
    id: "paragraph",
    label: "正文",
    desc: "普通正文段落",
    keywords: ["p", "text", "paragraph", "正文", "段落"],
    run: (e, range) => e.chain().focus().deleteRange(range).setParagraph().run(),
  },
  {
    id: "bulletList",
    label: "无序列表",
    desc: "用圆点整理并列要点",
    keywords: ["ul", "bullet", "list", "无序", "列表"],
    run: (e, range) => e.chain().focus().deleteRange(range).toggleBulletList().run(),
  },
  {
    id: "orderedList",
    label: "有序列表",
    desc: "带序号的步骤或顺序清单",
    keywords: ["ol", "ordered", "number", "有序", "编号", "列表"],
    run: (e, range) => e.chain().focus().deleteRange(range).toggleOrderedList().run(),
  },
  {
    id: "task",
    label: "待办清单",
    desc: "可勾选的行动项清单",
    keywords: ["todo", "task", "check", "待办", "清单"],
    run: (e, range) => e.chain().focus().deleteRange(range).toggleTaskList().run(),
  },
  {
    id: "table",
    label: "表格",
    desc: "插入 3×3 对比表格，可增删行列",
    keywords: ["table", "grid", "表格", "对比"],
    run: (e, range) => e.chain().focus().deleteRange(range).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    id: "quote",
    label: "引用",
    desc: "记录摘录或关键依据",
    keywords: ["quote", "blockquote", "引用"],
    run: (e, range) => e.chain().focus().deleteRange(range).toggleBlockquote().run(),
  },
  {
    id: "code",
    label: "代码块",
    desc: "等宽文本或代码片段",
    keywords: ["code", "fence", "代码"],
    run: (e, range) => e.chain().focus().deleteRange(range).toggleCodeBlock().run(),
  },
  {
    id: "divider",
    label: "分割线",
    desc: "水平分割不同主题段落",
    keywords: ["hr", "divider", "line", "分割"],
    run: (e, range) => e.chain().focus().deleteRange(range).setHorizontalRule().run(),
  },
];

export type SlashMenuState = {
  open: boolean;
  items: SlashItem[];
  selectedIndex: number;
  rect: DOMRect | null;
  getClientRect?: () => DOMRect | null;
  command: (item: SlashItem) => void;
};

export function createSlashCommandExtension(
  isComposingRef: MutableRefObject<boolean>,
  onStateChange: (updater: (prev: SlashMenuState | null) => SlashMenuState | null) => void,
) {
  return Extension.create({
    name: "silanSlashCommand",
    addProseMirrorPlugins() {
      return [
        Suggestion<SlashItem>({
          editor: this.editor,
          char: "/",
          allow: ({ editor }) => !isComposingRef.current && !editor.view.composing,
          items: ({ query }) => {
            const q = query.trim().toLowerCase();
            if (!q) return [...SLASH_ITEMS];
            return SLASH_ITEMS.filter(
              (item) =>
                item.label.toLowerCase().includes(q) ||
                item.keywords.some((kw) => kw.includes(q)),
            );
          },
          command: ({ editor, range, props }) => {
            props.run(editor, range);
          },
          render: () => {
            let currentItems: SlashItem[] = [...SLASH_ITEMS];
            let currentIndex = 0;
            let currentCommand: (item: SlashItem) => void = () => {};

            const push = (props: SuggestionProps<SlashItem>, open: boolean) => {
              currentItems = props.items;
              currentCommand = (item) => props.command(item);
              if (currentIndex >= currentItems.length) currentIndex = 0;
              onStateChange(() =>
                open && currentItems.length > 0
                  ? {
                      open: true,
                      items: currentItems,
                      selectedIndex: currentIndex,
                      rect: props.clientRect?.() ?? null,
                      getClientRect: props.clientRect ?? undefined,
                      command: currentCommand,
                    }
                  : null,
              );
            };

            return {
              onStart: (props) => push(props, true),
              onUpdate: (props) => push(props, true),
              onKeyDown: ({ event }) => {
                if (isComposingRef.current || event.isComposing || event.keyCode === 229) return false;
                if (event.key === "Escape") {
                  onStateChange(() => null);
                  return true;
                }
                if (event.key === "ArrowDown") {
                  currentIndex = (currentIndex + 1) % Math.max(1, currentItems.length);
                  onStateChange((prev) => (prev ? { ...prev, selectedIndex: currentIndex } : prev));
                  return true;
                }
                if (event.key === "ArrowUp") {
                  currentIndex = (currentIndex - 1 + Math.max(1, currentItems.length)) % Math.max(1, currentItems.length);
                  onStateChange((prev) => (prev ? { ...prev, selectedIndex: currentIndex } : prev));
                  return true;
                }
                if (event.key === "Enter" && currentItems[currentIndex]) {
                  currentCommand(currentItems[currentIndex]);
                  onStateChange(() => null);
                  return true;
                }
                return false;
              },
              onExit: () => onStateChange(() => null),
            };
          },
        }),
      ];
    },
  });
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

export function NoteSlashMenuPopover({
  state,
  onSelect,
}: {
  state: SlashMenuState | null;
  onSelect: (item: SlashItem) => void;
}) {
  const floatingRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const el = floatingRef.current;
    if (!state || !state.open || !state.rect || !el) {
      setCoords(null);
      return;
    }
    let cancelled = false;
    const anchorRect = state.rect;
    const getLiveRect = state.getClientRect;
    const virtualRef: VirtualElement = {
      getBoundingClientRect: () => getLiveRect?.() ?? anchorRect,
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
  }, [state?.open, state?.rect, state?.getClientRect, state?.items.length]);

  useEffect(() => {
    if (!state?.open || !floatingRef.current) return;
    const selected = floatingRef.current.querySelector<HTMLElement>('[aria-selected="true"]');
    selected?.scrollIntoView({ block: "nearest" });
  }, [state?.open, state?.selectedIndex]);

  if (!state || !state.open || state.items.length === 0) return null;

  const fallbackLeft = state.rect ? Math.max(8, state.rect.left) : 48;
  const fallbackTop = state.rect ? state.rect.bottom + 6 : 120;

  return (
    <div
      ref={floatingRef}
      role="listbox"
      aria-label="插入内容块"
      style={{
        left: `${coords ? coords.x : fallbackLeft}px`,
        top: `${coords ? coords.y : fallbackTop}px`,
      }}
      className="mat-glass-chrome anim-pop-in fixed z-40 max-h-72 w-60 overflow-y-auto rounded-popover p-1.5"
    >
      <div className="px-2 py-1 text-micro font-medium text-ink-4">输入 / 插入区块</div>
      {state.items.map((item, idx) => (
        <button
          key={item.id}
          type="button"
          role="option"
          aria-selected={idx === state.selectedIndex}
          onMouseDown={(e) => { e.preventDefault(); onSelect(item); }}
          className={cn(
            "flex w-full items-center gap-2.5 rounded-row px-2 py-1.5 text-left transition-colors",
            idx === state.selectedIndex ? "bg-hover-2 text-ink" : "text-ink-2 hover:bg-hover hover:text-ink",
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
