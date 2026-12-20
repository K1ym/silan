import { Extension, type Editor, type Range } from "@tiptap/core";
import { Suggestion, type SuggestionProps } from "@tiptap/suggestion";
import type { MutableRefObject } from "react";
import { CheckSquare, CodeBlock, Minus, Paragraph, Quotes, TextH } from "@/ui/icons";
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
    id: "heading",
    label: "小节标题",
    desc: "插入二级标题划分结构",
    keywords: ["h2", "heading", "title", "标题", "小节"],
    run: (e, range) => e.chain().focus().deleteRange(range).setNode("heading", { level: 2 }).run(),
  },
  {
    id: "paragraph",
    label: "正文",
    desc: "普通正文段落",
    keywords: ["p", "text", "paragraph", "正文", "段落"],
    run: (e, range) => e.chain().focus().deleteRange(range).setParagraph().run(),
  },
  {
    id: "quote",
    label: "引用",
    desc: "记录摘录或关键依据",
    keywords: ["quote", "blockquote", "引用"],
    run: (e, range) => e.chain().focus().deleteRange(range).toggleBlockquote().run(),
  },
  {
    id: "task",
    label: "待办清单",
    desc: "可勾选的行动项清单",
    keywords: ["todo", "task", "check", "待办", "清单"],
    run: (e, range) => e.chain().focus().deleteRange(range).toggleTaskList().run(),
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
  if (id === "heading") return <TextH size={14} />;
  if (id === "quote") return <Quotes size={14} />;
  if (id === "task") return <CheckSquare size={14} />;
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
  if (!state || !state.open || state.items.length === 0) return null;
  const top = state.rect ? state.rect.bottom + 6 : 120;
  const left = state.rect ? Math.min(state.rect.left, (typeof window !== "undefined" ? window.innerWidth : 800) - 248) : 48;

  return (
    <div
      role="listbox"
      aria-label="插入内容块"
      style={{ top: `${top}px`, left: `${Math.max(12, left)}px` }}
      className="mat-glass-chrome anim-pop-in fixed z-40 w-56 rounded-popover p-1.5"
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
