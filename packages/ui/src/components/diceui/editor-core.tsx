import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { useIsoLayoutEffect } from "@base-ui/utils/useIsoLayoutEffect";
import { useMergedRefs } from "@base-ui/utils/useMergedRefs";
import { useValueAsRef } from "@base-ui/utils/useValueAsRef";
import {
  autoUpdate,
  flip,
  hide,
  offset,
  shift,
  useFloating,
} from "@floating-ui/react-dom";
import {
  type AnyExtension,
  type ChainedCommands,
  Extension,
  type JSONContent,
  posToDOMRect,
  type Range,
  type Editor as TiptapEditor,
} from "@tiptap/core";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { CharacterCount, Placeholder } from "@tiptap/extensions";
import { Markdown } from "@tiptap/markdown";
import {
  NodeSelection,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import {
  EditorContent as EditorContentPrimitive,
  useEditor,
  useEditorState,
} from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import { exitSuggestion, Suggestion } from "@tiptap/suggestion";
import { cn } from "../../lib/utils.ts";
import * as React from "react";
import * as ReactDOM from "react-dom";

import { Button } from "../coss/button.tsx";
import { Input } from "../coss/input.tsx";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../coss/popover.tsx";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../coss/select.tsx";
import { Separator } from "../coss/separator.tsx";
import { IconPlaceholder } from "./icon-placeholder.tsx";

export const ROOT_NAME = "Editor";
export const CONTENT_NAME = "EditorContent";
export const TOOLBAR_NAME = "EditorToolbar";
export const MARK_NAME = "EditorMark";
export const BLOCK_NAME = "EditorBlock";
export const BLOCK_SELECT_NAME = "EditorBlockSelect";
export const LINK_NAME = "EditorLink";
export const UNDO_NAME = "EditorUndo";
export const REDO_NAME = "EditorRedo";
export const BUBBLE_MENU_NAME = "EditorBubbleMenu";
export const SLASH_MENU_NAME = "EditorSlashMenu";
export const SLASH_MENU_ITEM_NAME = "EditorSlashMenuItem";
export const CHARACTER_COUNT_NAME = "EditorCharacterCount";

export const MARKS = ["bold", "italic", "underline", "strike", "code"] as const;
export const BLOCKS = [
  "paragraph",
  "heading1",
  "heading2",
  "heading3",
  "bulletList",
  "orderedList",
  "taskList",
  "blockquote",
  "codeBlock",
] as const;

export type EditorMarkType = (typeof MARKS)[number];
export type EditorBlockType = (typeof BLOCKS)[number];
export interface EditorValueMap {
  html: string;
  markdown: string;
  json: JSONContent;
}

export type EditorFormat = keyof EditorValueMap;
export type EditorValue = EditorValueMap[EditorFormat];
export type Side = "top" | "right" | "bottom" | "left";
export type Align = "start" | "center" | "end";

export interface DivProps
  extends React.ComponentProps<"div">, useRender.ComponentProps<"div"> {}

export const DEFAULT_LABELS = {
  content: "Editor",
  toolbar: "Formatting",
  bold: "Bold",
  italic: "Italic",
  underline: "Underline",
  strike: "Strikethrough",
  code: "Code",
  paragraph: "Text",
  heading1: "Heading 1",
  heading2: "Heading 2",
  heading3: "Heading 3",
  bulletList: "Bullet list",
  orderedList: "Numbered list",
  taskList: "Task list",
  blockquote: "Quote",
  codeBlock: "Code block",
  horizontalRule: "Divider",
  blockType: "Block type",
  link: "Link",
  linkUrl: "URL",
  linkPlaceholder: "Paste a link",
  applyLink: "Apply link",
  removeLink: "Remove link",
  undo: "Undo",
  redo: "Redo",
  commands: "Commands",
  noResults: "No results",
};

export type EditorLabels = typeof DEFAULT_LABELS;

export const BLOCK_COMMANDS: Record<
  EditorBlockType,
  {
    isActive: (editor: TiptapEditor) => boolean;
    toggle: (chain: ChainedCommands) => ChainedCommands;
    set: (chain: ChainedCommands) => ChainedCommands;
  }
> = {
  paragraph: {
    isActive: (editor) => editor.isActive("paragraph"),
    toggle: (chain) => chain.clearNodes(),
    set: (chain) => chain.clearNodes(),
  },
  heading1: {
    isActive: (editor) => editor.isActive("heading", { level: 1 }),
    toggle: (chain) => chain.toggleHeading({ level: 1 }),
    set: (chain) => chain.clearNodes().setHeading({ level: 1 }),
  },
  heading2: {
    isActive: (editor) => editor.isActive("heading", { level: 2 }),
    toggle: (chain) => chain.toggleHeading({ level: 2 }),
    set: (chain) => chain.clearNodes().setHeading({ level: 2 }),
  },
  heading3: {
    isActive: (editor) => editor.isActive("heading", { level: 3 }),
    toggle: (chain) => chain.toggleHeading({ level: 3 }),
    set: (chain) => chain.clearNodes().setHeading({ level: 3 }),
  },
  bulletList: {
    isActive: (editor) => editor.isActive("bulletList"),
    toggle: (chain) => chain.toggleBulletList(),
    set: (chain) => chain.clearNodes().toggleBulletList(),
  },
  orderedList: {
    isActive: (editor) => editor.isActive("orderedList"),
    toggle: (chain) => chain.toggleOrderedList(),
    set: (chain) => chain.clearNodes().toggleOrderedList(),
  },
  taskList: {
    isActive: (editor) => editor.isActive("taskList"),
    toggle: (chain) => chain.toggleTaskList(),
    set: (chain) => chain.clearNodes().toggleTaskList(),
  },
  blockquote: {
    isActive: (editor) => editor.isActive("blockquote"),
    toggle: (chain) => chain.toggleBlockquote(),
    set: (chain) => chain.clearNodes().setBlockquote(),
  },
  codeBlock: {
    isActive: (editor) => editor.isActive("codeBlock"),
    toggle: (chain) => chain.toggleCodeBlock(),
    set: (chain) => chain.clearNodes().setCodeBlock(),
  },
};

export const BLOCK_PRIORITY: EditorBlockType[] = [
  "codeBlock",
  "taskList",
  "orderedList",
  "bulletList",
  "blockquote",
  "heading1",
  "heading2",
  "heading3",
  "paragraph",
];

export const BYPASS_LIMIT_META = "editorBypassLimit";

export type LinkOpenResult = "opened" | "disabled" | "absent";

export function trimPasteOverflow(transaction: Transaction, overflow: number) {
  const to = transaction.selection.$head.pos;
  const ranges: [number, number][] = [];
  transaction.doc.nodesBetween(0, to, (node, pos) => {
    if (node.isText) ranges.push([pos, Math.min(pos + node.nodeSize, to)]);
    else if (node.isLeaf) ranges.push([pos, pos + node.nodeSize]);
  });
  let from = to;
  let remaining = overflow;
  for (let i = ranges.length - 1; i >= 0 && remaining > 0; i--) {
    const [start, end] = ranges[i] ?? [to, to];
    const size = end - start;
    from = size >= remaining ? end - remaining : start;
    remaining -= Math.min(size, remaining);
  }
  transaction.deleteRange(from, to);
}

export const LimitedCharacterCount = CharacterCount.extend({
  addProseMirrorPlugins() {
    const getSize = (node: ProseMirrorNode) =>
      this.storage.characters({ node });
    return (this.parent?.() ?? []).map(
      (plugin) =>
        new Plugin({
          ...plugin.spec,
          filterTransaction: (transaction, state) => {
            const limit = this.options.limit;
            if (
              transaction.getMeta(BYPASS_LIMIT_META) ||
              !transaction.docChanged ||
              !limit
            ) {
              return true;
            }
            const oldSize = getSize(state.doc);
            const newSize = getSize(transaction.doc);
            if (newSize <= limit) return true;
            if (oldSize > limit) return newSize <= oldSize;
            if (!transaction.getMeta("paste")) return false;
            trimPasteOverflow(transaction, newSize - limit);
            return getSize(transaction.doc) <= limit;
          },
        }),
    );
  },
});

export function relaxEntities(markdown: string) {
  return markdown.replace(
    /&(amp|lt|gt);/g,
    (match, name: string, offset: number) => {
      const rest = markdown.slice(offset + match.length);
      if (name === "amp") return /^#?\w+;/.test(rest) ? match : "&";
      if (name === "lt") return /^[a-z/!?]/i.test(rest) ? match : "<";
      return markdown.slice(0, offset).trim() ? ">" : match;
    },
  );
}

export interface MarkdownTextEncoder {
  encodeTextForMarkdown: (
    text: string,
    node: unknown,
    parentNode: unknown,
  ) => string;
}

export const EditorMarkdown = Markdown.extend({
  onBeforeCreate(event) {
    this.parent?.(event);
    // Tiptap encodes every `<`, `>` and `&` outside code; only the ones Markdown would misread need it.
    const manager = this.storage.manager as unknown as MarkdownTextEncoder;
    const encode = manager.encodeTextForMarkdown.bind(manager);
    manager.encodeTextForMarkdown = (text, node, parentNode) => {
      const encoded = encode(text, node, parentNode);
      const isCode = encode("&", node, parentNode) === "&";
      return isCode ? encoded : relaxEntities(encoded);
    };
  },
});

export function moveCaretPastLink({ tr }: { tr: Transaction }) {
  tr.setSelection(TextSelection.create(tr.doc, tr.selection.to));
  const link = tr.doc.type.schema.marks.link;
  if (link) tr.removeStoredMark(link);
  return true;
}

export function getCurrentBlock(editor: TiptapEditor) {
  return BLOCK_PRIORITY.find((block) => BLOCK_COMMANDS[block].isActive(editor));
}

export function getValue(editor: TiptapEditor, format: EditorFormat): EditorValue {
  if (format === "json") return editor.getJSON();
  if (format === "markdown") return editor.getMarkdown().replace(/\n+$/, "");
  return editor.isEmpty ? "" : editor.getHTML();
}

export function getIsSameValue(a: EditorValue | undefined, b: EditorValue) {
  if (a === b) return true;
  if (typeof a === "object" && typeof b === "object") {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

export function normalizeHref(href: string) {
  if (/^[^\s/:@]+@[^\s/:@]+\.[^\s/:@]+$/.test(href)) return `mailto:${href}`;
  if (/^(localhost|[\w-]+(\.[\w-]+)+):\d/i.test(href)) return `https://${href}`;
  return /^([a-z][\w+.-]*:|[/#?])/i.test(href) ? href : `https://${href}`;
}

export function EditorIcon({
  name,
  ...props
}: { name: EditorMarkType | EditorBlockType | "horizontalRule" } & Omit<
  React.ComponentProps<typeof IconPlaceholder>,
  "lucide"
>) {
  switch (name) {
    case "bold":
      return (
        <IconPlaceholder
          lucide="BoldIcon"
          tabler="IconBold"
          hugeicons="TextBoldIcon"
          phosphor="TextBIcon"
          remixicon="RiBold"
          {...props}
        />
      );
    case "italic":
      return (
        <IconPlaceholder
          lucide="ItalicIcon"
          tabler="IconItalic"
          hugeicons="TextItalicIcon"
          phosphor="TextItalicIcon"
          remixicon="RiItalic"
          {...props}
        />
      );
    case "underline":
      return (
        <IconPlaceholder
          lucide="UnderlineIcon"
          tabler="IconUnderline"
          hugeicons="TextUnderlineIcon"
          phosphor="TextUnderlineIcon"
          remixicon="RiUnderline"
          {...props}
        />
      );
    case "strike":
      return (
        <IconPlaceholder
          lucide="StrikethroughIcon"
          tabler="IconStrikethrough"
          hugeicons="TextStrikethroughIcon"
          phosphor="TextStrikethroughIcon"
          remixicon="RiStrikethrough"
          {...props}
        />
      );
    case "code":
      return (
        <IconPlaceholder
          lucide="CodeIcon"
          tabler="IconCode"
          hugeicons="SourceCodeIcon"
          phosphor="CodeIcon"
          remixicon="RiCodeLine"
          {...props}
        />
      );
    case "paragraph":
      return (
        <IconPlaceholder
          lucide="PilcrowIcon"
          tabler="IconPilcrow"
          hugeicons="ParagraphIcon"
          phosphor="ParagraphIcon"
          remixicon="RiParagraph"
          {...props}
        />
      );
    case "heading1":
      return (
        <IconPlaceholder
          lucide="Heading1Icon"
          tabler="IconH1"
          hugeicons="Heading01Icon"
          phosphor="TextHOneIcon"
          remixicon="RiH1"
          {...props}
        />
      );
    case "heading2":
      return (
        <IconPlaceholder
          lucide="Heading2Icon"
          tabler="IconH2"
          hugeicons="Heading02Icon"
          phosphor="TextHTwoIcon"
          remixicon="RiH2"
          {...props}
        />
      );
    case "heading3":
      return (
        <IconPlaceholder
          lucide="Heading3Icon"
          tabler="IconH3"
          hugeicons="Heading03Icon"
          phosphor="TextHThreeIcon"
          remixicon="RiH3"
          {...props}
        />
      );
    case "bulletList":
      return (
        <IconPlaceholder
          lucide="ListIcon"
          tabler="IconList"
          hugeicons="LeftToRightListBulletIcon"
          phosphor="ListBulletsIcon"
          remixicon="RiListUnordered"
          {...props}
        />
      );
    case "orderedList":
      return (
        <IconPlaceholder
          lucide="ListOrderedIcon"
          tabler="IconListNumbers"
          hugeicons="LeftToRightListNumberIcon"
          phosphor="ListNumbersIcon"
          remixicon="RiListOrdered"
          {...props}
        />
      );
    case "taskList":
      return (
        <IconPlaceholder
          lucide="ListTodoIcon"
          tabler="IconListCheck"
          hugeicons="CheckListIcon"
          phosphor="ListChecksIcon"
          remixicon="RiListCheck3"
          {...props}
        />
      );
    case "blockquote":
      return (
        <IconPlaceholder
          lucide="TextQuoteIcon"
          tabler="IconQuote"
          hugeicons="QuoteDownIcon"
          phosphor="QuotesIcon"
          remixicon="RiDoubleQuotesL"
          {...props}
        />
      );
    case "codeBlock":
      return (
        <IconPlaceholder
          lucide="SquareCodeIcon"
          tabler="IconSourceCode"
          hugeicons="CodeSquareIcon"
          phosphor="CodeBlockIcon"
          remixicon="RiCodeBoxLine"
          {...props}
        />
      );
    case "horizontalRule":
      return (
        <IconPlaceholder
          lucide="MinusIcon"
          tabler="IconSeparatorHorizontal"
          hugeicons="MinusSignIcon"
          phosphor="MinusIcon"
          remixicon="RiSeparator"
          {...props}
        />
      );
  }
}

export interface EditorContextValue {
  editor: TiptapEditor | null;
  instance: TiptapEditor | null;
  labels: EditorLabels;
  editable: boolean;
  limit?: number;
  linkOpeners: Set<() => LinkOpenResult>;
}

export const EditorContext = React.createContext<EditorContextValue | null>(null);

export function useEditorContext(consumerName: string) {
  const context = React.useContext(EditorContext);
  if (!context) {
    throw new Error(`\`${consumerName}\` must be used within \`${ROOT_NAME}\``);
  }
  return context;
}

export function useEditorInstance() {
  return useEditorContext("useEditorInstance").editor;
}

export interface EditorProps<TFormat extends EditorFormat = "html"> extends Omit<
  DivProps,
  "defaultValue"
> {
  format?: TFormat;
  value?: EditorValueMap[TFormat];
  defaultValue?: EditorValueMap[TFormat];
  onValueChange?: (value: EditorValueMap[TFormat]) => void;
  extensions?: AnyExtension[];
  placeholder?: string;
  limit?: number;
  autoFocus?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  labels?: Partial<EditorLabels>;
}

export function Editor<TFormat extends EditorFormat = "html">({
  format: formatProp,
  value: valueProp,
  defaultValue,
  onValueChange,
  extensions = [],
  placeholder,
  limit,
  autoFocus = false,
  disabled = false,
  readOnly = false,
  labels: labelsProp,
  render,
  className,
  ...props
}: EditorProps<TFormat>) {
  const format: EditorFormat = formatProp ?? "html";
  const editable = !disabled && !readOnly;
  const [initialValue] = React.useState(() => valueProp ?? defaultValue);
  const [isControlled] = React.useState(valueProp !== undefined);
  const [revision, setRevision] = React.useState(0);
  const valueRef = React.useRef<EditorValue | undefined>(initialValue);
  const linkOpeners = React.useMemo(() => new Set<() => LinkOpenResult>(), []);
  const [initialLimit] = React.useState(limit);
  const propsRef = useValueAsRef({
    format,
    onValueChange,
    placeholder,
    isControlled,
  });

  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          heading: { levels: [1, 2, 3] },
          trailingNode: false,
          link: {
            openOnClick: false,
            autolink: true,
            defaultProtocol: "https",
          },
        }),
        TaskList,
        TaskItem.configure({ nested: true }),
        // oxlint-disable-next-line react/refs -- read when tiptap draws the placeholder, not during render
        Placeholder.configure({
          placeholder: () => propsRef.current.placeholder ?? "",
        }),
        LimitedCharacterCount.configure({ limit: initialLimit }),
        EditorMarkdown,
        Extension.create({
          name: "editorLinkShortcut",
          addProseMirrorPlugins() {
            return [
              new Plugin({
                props: {
                  handleKeyDown: (view, event) => {
                    if (
                      !view.editable ||
                      !(event.metaKey || event.ctrlKey) ||
                      event.shiftKey ||
                      event.altKey ||
                      event.key.toLowerCase() !== "k"
                    ) {
                      return false;
                    }
                    let hasLink = false;
                    for (const open of [...linkOpeners].reverse()) {
                      const result = open();
                      if (result === "absent") continue;
                      hasLink = true;
                      if (result === "opened") break;
                    }
                    if (hasLink) event.stopPropagation();
                    return hasLink;
                  },
                },
              }),
            ];
          },
        }),
        ...extensions,
      ],
      content: initialValue,
      contentType: format,
      editable,
      autofocus: autoFocus,
      immediatelyRender: false,
      editorProps: {
        attributes: {
          role: "textbox",
          "aria-multiline": "true",
        },
      },
      onUpdate: ({ editor }) => {
        const { format, onValueChange, isControlled } = propsRef.current;
        if (!onValueChange && !isControlled) return;
        const value = getValue(editor, format);
        valueRef.current = value;
        onValueChange?.(value as EditorValueMap[TFormat]);
        if (isControlled) setRevision((prev) => prev + 1);
      },
    },
    [],
  );

  React.useEffect(() => {
    if (!editor || !isControlled || valueProp === undefined) return;
    if (getIsSameValue(valueRef.current, valueProp)) return;
    valueRef.current = valueProp;
    const { from, to } = editor.state.selection;
    editor
      .chain()
      .setMeta(BYPASS_LIMIT_META, true)
      .setContent(valueProp, { emitUpdate: false, contentType: format })
      .setTextSelection({ from, to })
      .run();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- restores the controlled value after an update the parent didn't accept
  }, [editor, isControlled, valueProp, format, revision]);

  const [createdEditor, setCreatedEditor] = React.useState<TiptapEditor | null>(
    null,
  );
  React.useEffect(() => {
    if (!editor) return;
    const onCreate = () => setCreatedEditor(editor);
    editor.on("create", onCreate);
    return () => {
      editor.off("create", onCreate);
    };
  }, [editor]);
  const isCreated =
    !!editor && (createdEditor === editor || editor.isInitialized);

  React.useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- redraws the placeholder when it changes
  }, [editor, placeholder]);

  React.useEffect(() => {
    if (!editor || editor.isEditable === editable) return;
    editor.setEditable(editable, false);
  }, [editor, editable]);

  const labels = React.useMemo<EditorLabels>(
    () => ({
      ...DEFAULT_LABELS,
      ...Object.fromEntries(
        Object.entries(labelsProp ?? {}).filter(
          ([, label]) => label !== undefined,
        ),
      ),
    }),
    [labelsProp],
  );

  const contextValue = React.useMemo<EditorContextValue>(
    () => ({
      editor: isCreated ? editor : null,
      instance: editor,
      labels,
      editable,
      limit: initialLimit,
      linkOpeners,
    }),
    [editor, isCreated, labels, editable, initialLimit, linkOpeners],
  );

  const element = useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      { className: cn("overflow-hidden rounded-lg border border-input bg-transparent transition-[color,box-shadow] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 has-aria-invalid:border-destructive has-aria-invalid:ring-destructive/20 data-disabled:cursor-not-allowed data-disabled:opacity-50 dark:bg-input/30 dark:has-aria-invalid:ring-destructive/40 flex flex-col", className) },
      props,
    ),
    render,
    state: {
      slot: "editor",
      pending: !isCreated,
      disabled,
      readonly: readOnly,
    },
  });

  return (
    <EditorContext.Provider value={contextValue}>
      {element}
    </EditorContext.Provider>
  );
}

export function EditorContent({
  className,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  ...props
}: React.ComponentProps<"div">) {
  const {
    editor: readyEditor,
    instance: editor,
    labels,
    editable,
  } = useEditorContext(CONTENT_NAME);

  useIsoLayoutEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const attributes: Record<string, string | undefined> = {
      "aria-label": ariaLabelledBy ? ariaLabel : (ariaLabel ?? labels.content),
      "aria-labelledby": ariaLabelledBy,
      "aria-describedby": ariaDescribedBy,
      "aria-invalid":
        ariaInvalid === undefined || ariaInvalid === false
          ? undefined
          : String(ariaInvalid),
      "aria-readonly": editable ? undefined : "true",
    };
    for (const [name, value] of Object.entries(attributes)) {
      if (value === undefined) dom.removeAttribute(name);
      else dom.setAttribute(name, value);
    }
  }, [
    editor,
    editable,
    labels.content,
    ariaLabel,
    ariaLabelledBy,
    ariaDescribedBy,
    ariaInvalid,
  ]);

  return (
    <EditorContentPrimitive
      editor={editor}
      data-slot="editor-content"
      data-pending={readyEditor ? undefined : ""}
      {...props}
      className={cn("min-h-0 flex-1 overflow-y-auto text-base md:text-sm *:min-h-24 *:px-3 *:py-2 *:outline-none [&_.tiptap>*:first-child]:mt-0 [&_.tiptap>*:last-child]:mb-0 [&_p]:my-2 [&_p]:leading-6 [&_h1]:mt-6 [&_h1]:mb-2 [&_h1]:text-2xl [&_h1]:font-medium [&_h1]:tracking-tight [&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:text-xl [&_h2]:font-medium [&_h2]:tracking-tight [&_h3]:mt-4 [&_h3]:mb-2 [&_h3]:text-base [&_h3]:font-medium [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-6 [&_li]:my-1 [&_li>p]:my-0 [&_li>div>p]:my-0 [&_ul[data-type=taskList]]:list-none [&_ul[data-type=taskList]]:pl-1 [&_ul[data-type=taskList]>li]:flex [&_ul[data-type=taskList]>li]:items-start [&_ul[data-type=taskList]>li]:gap-1.5 [&_ul[data-type=taskList]>li>label]:mt-1 [&_ul[data-type=taskList]>li>div]:flex-1 [&_li[data-checked=true]>div]:text-muted-foreground [&_li[data-checked=true]>div]:line-through [&_input[type=checkbox]]:size-4 [&_input[type=checkbox]]:accent-primary [&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:pl-4 [&_blockquote]:text-muted-foreground [&_blockquote]:italic [&_code]:rounded-md [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.85em] [&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-muted [&_pre]:p-2 [&_pre]:font-mono [&_pre]:text-xs [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_pre_code]:text-[1em] [&_hr]:my-4 [&_hr]:border-border [&_hr.ProseMirror-selectednode]:border-ring [&_a]:font-medium [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-4 [&_.is-editor-empty:first-child]:before:pointer-events-none [&_.is-editor-empty:first-child]:before:float-left [&_.is-editor-empty:first-child]:before:h-0 [&_.is-editor-empty:first-child]:before:text-muted-foreground [&_.is-editor-empty:first-child]:before:content-[attr(data-placeholder)]", className)}
    />
  );
}

export const TOOLBAR_ITEM_SELECTOR = "button, [role='combobox'], a[href]";

export function getToolbarItems(toolbar: HTMLElement | null) {
  if (!toolbar) return [];
  return [
    ...toolbar.querySelectorAll<HTMLElement>(TOOLBAR_ITEM_SELECTOR),
  ].filter((item) => !item.matches(":disabled, [aria-disabled='true']"));
}

export function useRovingFocus(
  ref: React.RefObject<HTMLElement | null>,
  orientation: "horizontal" | "vertical",
  mounted = true,
) {
  const activeRef = React.useRef<HTMLElement | null>(null);

  const sync = React.useCallback(() => {
    const items = getToolbarItems(ref.current);
    const active =
      activeRef.current && items.includes(activeRef.current)
        ? activeRef.current
        : items[0];
    for (const item of items) item.tabIndex = item === active ? 0 : -1;
  }, [ref]);

  useIsoLayoutEffect(() => {
    const toolbar = ref.current;
    if (!toolbar) return;
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(toolbar, {
      subtree: true,
      childList: true,
      attributeFilter: ["disabled", "aria-disabled"],
    });
    return () => observer.disconnect();
  }, [ref, sync, mounted]);

  const onFocus = React.useCallback(
    (event: React.FocusEvent<HTMLElement>) => {
      const items = getToolbarItems(ref.current);
      if (!items.includes(event.target)) return;
      activeRef.current = event.target;
      sync();
    },
    [ref, sync],
  );

  const onKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      const items = getToolbarItems(ref.current);
      const index = items.indexOf(event.target as HTMLElement);
      if (index === -1) return;

      const isRtl = getComputedStyle(event.currentTarget).direction === "rtl";
      const prevKey =
        orientation === "vertical"
          ? "ArrowUp"
          : isRtl
            ? "ArrowRight"
            : "ArrowLeft";
      const nextKey =
        orientation === "vertical"
          ? "ArrowDown"
          : isRtl
            ? "ArrowLeft"
            : "ArrowRight";

      let next: HTMLElement | undefined;
      if (event.key === nextKey) next = items[(index + 1) % items.length];
      else if (event.key === prevKey) {
        next = items[(index - 1 + items.length) % items.length];
      } else if (event.key === "Home") next = items[0];
      else if (event.key === "End") next = items[items.length - 1];
      if (!next) return;

      event.preventDefault();
      next.focus();
    },
    [ref, orientation],
  );

  return { onFocus, onKeyDown };
}
