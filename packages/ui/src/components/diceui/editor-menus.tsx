import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { useIsoLayoutEffect } from "@base-ui/utils/useIsoLayoutEffect";
import { useMergedRefs } from "@base-ui/utils/useMergedRefs";
import { useValueAsRef } from "@base-ui/utils/useValueAsRef";
import { autoUpdate, flip, hide, offset, shift, useFloating } from "@floating-ui/react-dom";
import { posToDOMRect, type Range, type Editor as TiptapEditor } from "@tiptap/core";
import { NodeSelection, PluginKey } from "@tiptap/pm/state";
import { useEditorState } from "@tiptap/react";
import { exitSuggestion, Suggestion } from "@tiptap/suggestion";
import * as React from "react";
import * as ReactDOM from "react-dom";
import { cn } from "../../lib/utils.ts";
import {
  BUBBLE_MENU_NAME,
  SLASH_MENU_NAME,
  SLASH_MENU_ITEM_NAME,
  BLOCKS,
  BLOCK_COMMANDS,
  EditorIcon,
  EditorContext,
  useEditorContext,
  Editor,
  useRovingFocus,
  type Side,
  type Align,
  type DivProps,
  type EditorLabels,
} from "./editor-core.tsx";

export interface FloatingOptions {
  side?: Side;
  sideOffset?: number;
  align?: Align;
  alignOffset?: number;
  avoidCollisions?: boolean;
  collisionPadding?: number;
  portalContainer?: Element | DocumentFragment | null;
}

export function useEditorFloating(
  open: boolean,
  editor: TiptapEditor | null,
  getRect: () => DOMRect | null,
  boundary: Element | null,
  {
    side = "top",
    sideOffset = 8,
    align = "center",
    alignOffset = 0,
    avoidCollisions = true,
    collisionPadding = 8,
  }: FloatingOptions,
) {
  const reference = React.useMemo(
    () =>
      open && editor
        ? {
            getBoundingClientRect: () =>
              getRect() ?? new DOMRect(-9999, -9999, 0, 0),
            contextElement: editor.view.dom,
          }
        : null,
    [open, editor, getRect],
  );

  const {
    refs: { setFloating },
    placement,
    floatingStyles,
    isPositioned,
    middlewareData,
    update,
  } = useFloating({
    open: !!reference,
    placement: align === "center" ? side : `${side}-${align}`,
    strategy: "fixed",
    middleware: [
      offset({ mainAxis: sideOffset, alignmentAxis: alignOffset }),
      avoidCollisions &&
        flip({ padding: collisionPadding, boundary: boundary ?? undefined }),
      avoidCollisions &&
        shift({ padding: collisionPadding, boundary: boundary ?? undefined }),
      hide({ strategy: "referenceHidden", boundary: boundary ?? undefined }),
    ],
    whileElementsMounted: autoUpdate,
    elements: { reference },
  });

  const placedSide = placement.split("-")[0] as Side;
  const hidden = !isPositioned || middlewareData.hide?.referenceHidden;

  return {
    setFloating,
    update,
    side: placedSide,
    style: {
      ...floatingStyles,
      visibility: hidden ? "hidden" : undefined,
    } satisfies React.CSSProperties,
  };
}

export interface EditorBubbleMenuProps extends DivProps, FloatingOptions {}

export function EditorBubbleMenu({
  side,
  sideOffset,
  align,
  alignOffset,
  avoidCollisions,
  collisionPadding,
  portalContainer,
  render,
  className,
  ref,
  ...props
}: EditorBubbleMenuProps) {
  const { editor, labels, editable } = useEditorContext(BUBBLE_MENU_NAME);
  const [hasFocus, setHasFocus] = React.useState(false);
  const state = useEditorState({
    editor,
    selector: () => {
      if (!editor) return null;
      const { selection, doc } = editor.state;
      const { from, to, empty } = selection;
      return {
        from,
        to,
        focused: editor.isFocused,
        visible:
          !empty &&
          !(selection instanceof NodeSelection) &&
          !editor.isActive("codeBlock") &&
          doc.textBetween(from, to, " ").trim().length > 0,
      };
    },
  });

  const open = editable && !!state?.visible && (state.focused || hasFocus);
  const contentElement = editor?.view.dom.parentElement ?? null;
  const getSelectionRect = React.useCallback(() => {
    if (!editor) return null;
    const { from, to, head } = editor.state.selection;
    const rect = posToDOMRect(editor.view, from, to);
    const headRect = posToDOMRect(editor.view, head, head);
    return rect.height > headRect.height * 1.5 ? headRect : rect;
  }, [editor]);
  const blurTimeoutRef = React.useRef<number | null>(null);

  if (!state?.visible && hasFocus) setHasFocus(false);

  React.useEffect(
    () => () => {
      if (blurTimeoutRef.current) window.clearTimeout(blurTimeoutRef.current);
    },
    [],
  );

  const {
    setFloating,
    update,
    side: placedSide,
    style,
  } = useEditorFloating(open, editor, getSelectionRect, contentElement, {
    side,
    sideOffset,
    align,
    alignOffset,
    avoidCollisions,
    collisionPadding,
  });

  React.useEffect(() => {
    if (open) update();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the menu follows the selection as it moves
  }, [open, update, state?.from, state?.to]);

  const menuRef = React.useRef<HTMLDivElement>(null);
  const composedRef = useMergedRefs(ref, menuRef);
  const { onFocus, onKeyDown } = useRovingFocus(menuRef, "horizontal", open);

  const onMenuFocus = React.useCallback(
    (event: React.FocusEvent<HTMLDivElement>) => {
      if (blurTimeoutRef.current) window.clearTimeout(blurTimeoutRef.current);
      setHasFocus(true);
      if (!event.defaultPrevented) onFocus(event);
    },
    [onFocus],
  );

  const onMenuBlur = React.useCallback(() => {
    blurTimeoutRef.current = window.setTimeout(() => setHasFocus(false));
  }, []);

  const element = useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      // oxlint-disable-next-line react/refs -- the focus handlers read the timeout ref in events, not during render
      {
        role: "toolbar",
        "aria-label": labels.toolbar,
        "aria-orientation": "horizontal",
        className: cn(
          "gap-0.5 rounded-lg border bg-popover p-1 text-popover-foreground shadow-md data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 cn-menu-target cn-menu-translucent flex items-center",
          className,
        ),
        onMouseDown: (event) => {
          if (!(event.target instanceof HTMLInputElement)) {
            event.preventDefault();
          }
        },
        onFocus: onMenuFocus,
        onBlur: onMenuBlur,
        onKeyDown: (event) => {
          if (event.defaultPrevented) return;
          if (event.key === "Escape") {
            event.preventDefault();
            editor?.commands.focus();
            return;
          }
          onKeyDown(event);
        },
      },
      props,
    ),
    render,
    ref: composedRef,
    state: {
      slot: "editor-bubble-menu",
      side: placedSide,
      state: "open",
    },
  });

  if (!open || typeof document === "undefined") return null;

  return ReactDOM.createPortal(
    <div
      ref={setFloating}
      data-slot="editor-bubble-menu-positioner"
      style={style}
      className="z-50"
    >
      {element}
    </div>,
    portalContainer ?? document.body,
  );
}

export interface EditorSlashMenuItemData {
  value: string;
  label: string;
  description?: string;
  keywords?: string[];
  icon?: React.ReactNode;
  onSelect: (props: { editor: TiptapEditor; range: Range }) => void;
}

export function getDefaultSlashMenuItems(
  labels: EditorLabels,
): EditorSlashMenuItemData[] {
  return [
    ...BLOCKS.map((block) => ({
      value: block,
      label: labels[block],
      icon: <EditorIcon name={block} />,
      onSelect: ({ editor, range }: { editor: TiptapEditor; range: Range }) => {
        BLOCK_COMMANDS[block]
          .set(editor.chain().focus().deleteRange(range))
          .run();
      },
    })),
    {
      value: "horizontalRule",
      label: labels.horizontalRule,
      keywords: ["hr", "separator", "line"],
      icon: <EditorIcon name="horizontalRule" />,
      onSelect: ({ editor, range }) => {
        editor.chain().focus().deleteRange(range).setHorizontalRule().run();
      },
    },
  ];
}

export function filterSlashMenuItems(items: EditorSlashMenuItemData[], query: string) {
  const search = query.trim().toLowerCase();
  if (!search) return items;
  return items.filter((item) =>
    [item.label, item.value, ...(item.keywords ?? [])].some((text) =>
      text.toLowerCase().includes(search),
    ),
  );
}

export interface SlashMenuContextValue {
  listboxId: string;
  highlightedValue?: string;
  getOptionId: (value: string) => string;
  onHighlight: (value: string) => void;
  onSelect: (item: EditorSlashMenuItemData) => void;
}

export const SlashMenuContext = React.createContext<SlashMenuContextValue | null>(
  null,
);

export interface SlashMenuState {
  open: boolean;
  query: string;
  highlightedIndex: number;
  clientRect: (() => DOMRect | null) | null;
}

export interface EditorSlashMenuProps
  extends Omit<DivProps, "children">, Omit<FloatingOptions, "side"> {
  items?:
    | EditorSlashMenuItemData[]
    | ((defaultItems: EditorSlashMenuItemData[]) => EditorSlashMenuItemData[]);
  char?: string;
  side?: "top" | "bottom";
  children?: (item: EditorSlashMenuItemData) => React.ReactNode;
}

export function EditorSlashMenu({
  items: itemsProp,
  char = "/",
  side = "bottom",
  sideOffset = 4,
  align = "start",
  alignOffset,
  avoidCollisions,
  collisionPadding,
  portalContainer,
  render,
  className,
  children,
  ...props
}: EditorSlashMenuProps) {
  const { editor, labels } = useEditorContext(SLASH_MENU_NAME);
  const [state, setState] = React.useState<SlashMenuState>({
    open: false,
    query: "",
    highlightedIndex: 0,
    clientRect: null,
  });
  const listboxId = React.useId();

  const allItems = React.useMemo(() => {
    const defaults = getDefaultSlashMenuItems(labels);
    if (!itemsProp) return defaults;
    return typeof itemsProp === "function" ? itemsProp(defaults) : itemsProp;
  }, [itemsProp, labels]);
  const items = React.useMemo(
    () => filterSlashMenuItems(allItems, state.query),
    [allItems, state.query],
  );
  const highlightedIndex = Math.min(
    state.highlightedIndex,
    Math.max(items.length - 1, 0),
  );
  const highlightedItem = items[highlightedIndex];

  const commandRef = React.useRef<
    ((item: EditorSlashMenuItemData) => void) | null
  >(null);
  const pluginKey = React.useMemo(
    () => new PluginKey(`editorSlashMenu${listboxId.replace(/[^\w]/g, "")}`),
    [listboxId],
  );

  const onSelect = React.useCallback((item: EditorSlashMenuItemData) => {
    commandRef.current?.(item);
  }, []);

  const keyDownRef = useValueAsRef((event: KeyboardEvent) => {
    if (!editor) return false;
    if (event.key === "Escape") {
      exitSuggestion(editor.view, pluginKey);
      return true;
    }
    if (!items.length) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setState((prev) => ({
        ...prev,
        highlightedIndex:
          (highlightedIndex + delta + items.length) % items.length,
      }));
      return true;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      if (highlightedItem) onSelect(highlightedItem);
      return true;
    }
    return false;
  });

  React.useEffect(() => {
    if (!editor || editor.isDestroyed) return;

    const plugin = Suggestion<EditorSlashMenuItemData, EditorSlashMenuItemData>(
      {
        editor,
        pluginKey,
        char,
        allow: ({ state, range }) =>
          state.doc.resolve(range.from).parent.type.name !== "codeBlock",
        command: ({ editor, range, props: item }) => {
          item.onSelect({ editor, range });
        },
        render: () => ({
          onStart: (props) => {
            commandRef.current = props.command;
            setState({
              open: true,
              query: props.query,
              highlightedIndex: 0,
              clientRect: props.clientRect ?? null,
            });
          },
          onUpdate: (props) => {
            commandRef.current = props.command;
            setState((prev) =>
              prev.query === props.query
                ? prev
                : { ...prev, query: props.query, highlightedIndex: 0 },
            );
          },
          onExit: () => {
            commandRef.current = null;
            setState({
              open: false,
              query: "",
              highlightedIndex: 0,
              clientRect: null,
            });
          },
          onKeyDown: ({ event }) => keyDownRef.current(event),
        }),
      },
    );

    editor.registerPlugin(plugin, (plugin, plugins) => [plugin, ...plugins]);
    return () => {
      if (!editor.isDestroyed) editor.unregisterPlugin(pluginKey);
    };
  }, [editor, char, pluginKey, keyDownRef]);

  const { clientRect } = state;
  const getTriggerRect = React.useCallback(
    () => clientRect?.() ?? null,
    [clientRect],
  );

  const getOptionId = React.useCallback(
    (value: string) => `${listboxId}-${value}`,
    [listboxId],
  );

  useIsoLayoutEffect(() => {
    if (!editor || !state.open) return;
    const dom = editor.view.dom;
    dom.setAttribute("aria-controls", listboxId);
    dom.setAttribute("aria-autocomplete", "list");
    if (highlightedItem) {
      dom.setAttribute(
        "aria-activedescendant",
        getOptionId(highlightedItem.value),
      );
    } else {
      dom.removeAttribute("aria-activedescendant");
    }
    return () => {
      for (const name of [
        "aria-controls",
        "aria-autocomplete",
        "aria-activedescendant",
      ]) {
        dom.removeAttribute(name);
      }
    };
  }, [editor, state.open, listboxId, highlightedItem, getOptionId]);

  const {
    setFloating,
    update,
    side: placedSide,
    style,
  } = useEditorFloating(state.open, editor, getTriggerRect, null, {
    side,
    sideOffset,
    align,
    alignOffset,
    avoidCollisions,
    collisionPadding,
  });

  React.useEffect(() => {
    if (state.open) update();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the menu follows the trigger as the query grows
  }, [state.open, state.query, update]);

  const contextValue = React.useMemo<SlashMenuContextValue>(
    () => ({
      listboxId,
      highlightedValue: highlightedItem?.value,
      getOptionId,
      onHighlight: (value) =>
        setState((prev) => ({
          ...prev,
          highlightedIndex: Math.max(
            items.findIndex((item) => item.value === value),
            0,
          ),
        })),
      onSelect,
    }),
    [listboxId, highlightedItem, getOptionId, items, onSelect],
  );

  const element = useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        id: listboxId,
        role: "listbox",
        "aria-label": labels.commands,
        className: cn(
          "max-h-80 w-64 rounded-lg border bg-popover p-1 text-popover-foreground shadow-md data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 cn-menu-target cn-menu-translucent flex flex-col overflow-y-auto",
          className,
        ),
        onMouseDown: (event) => event.preventDefault(),
        children: items.length ? (
          items.map((item) => (
            <React.Fragment key={item.value}>
              {children ? children(item) : <EditorSlashMenuItem item={item} />}
            </React.Fragment>
          ))
        ) : (
          <div
            data-slot="editor-slash-menu-empty"
            className="px-1.5 py-1 text-xs text-muted-foreground"
          >
            {labels.noResults}
          </div>
        ),
      },
      props,
    ),
    render,
    state: {
      slot: "editor-slash-menu",
      side: placedSide,
      state: "open",
    },
  });

  if (!state.open || typeof document === "undefined") return null;

  return ReactDOM.createPortal(
    <div
      ref={setFloating}
      data-slot="editor-slash-menu-positioner"
      style={style}
      className="z-50"
    >
      <SlashMenuContext.Provider value={contextValue}>
        {element}
      </SlashMenuContext.Provider>
    </div>,
    portalContainer ?? document.body,
  );
}

export interface EditorSlashMenuItemProps extends DivProps {
  item: EditorSlashMenuItemData;
}

export function EditorSlashMenuItem({
  item,
  render,
  className,
  children,
  ref,
  ...props
}: EditorSlashMenuItemProps) {
  const context = React.useContext(SlashMenuContext);
  if (!context) {
    throw new Error(
      `\`${SLASH_MENU_ITEM_NAME}\` must be used within \`${SLASH_MENU_NAME}\``,
    );
  }
  const { highlightedValue, getOptionId, onHighlight, onSelect } = context;
  const highlighted = highlightedValue === item.value;
  const itemRef = React.useRef<HTMLDivElement>(null);
  const composedRef = useMergedRefs(ref, itemRef);

  useIsoLayoutEffect(() => {
    if (highlighted) itemRef.current?.scrollIntoView({ block: "nearest" });
  }, [highlighted]);

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        id: getOptionId(item.value),
        role: "option",
        "aria-selected": highlighted,
        className: cn(
          "gap-1.5 rounded-md px-1.5 py-1 text-sm data-highlighted:bg-accent data-highlighted:text-accent-foreground [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground flex cursor-default items-center select-none",
          className,
        ),
        onPointerMove: (event) => {
          if (!event.defaultPrevented && !highlighted) onHighlight(item.value);
        },
        onClick: (event) => {
          if (!event.defaultPrevented) onSelect(item);
        },
        children: children ?? (
          <>
            {item.icon && (
              <span
                data-slot="editor-slash-menu-item-icon"
                className="size-8 rounded-lg border bg-background flex shrink-0 items-center justify-center"
              >
                {item.icon}
              </span>
            )}
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{item.label}</span>
              {item.description && (
                <span
                  data-slot="editor-slash-menu-item-description"
                  className="text-xs text-muted-foreground truncate"
                >
                  {item.description}
                </span>
              )}
            </span>
          </>
        ),
      },
      props,
    ),
    render,
    ref: composedRef,
    state: {
      slot: "editor-slash-menu-item",
      highlighted,
    },
  });
}

