import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { useMergedRefs } from "@base-ui/utils/useMergedRefs";
import { useValueAsRef } from "@base-ui/utils/useValueAsRef";
import type { Editor as TiptapEditor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import * as React from "react";
import { cn } from "../../lib/utils.ts";
import { Button } from "../coss/button.tsx";
import { Input } from "../coss/input.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "../coss/popover.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../coss/select.tsx";
import { Separator } from "../coss/separator.tsx";
import { IconPlaceholder } from "./icon-placeholder.tsx";
import {
  TOOLBAR_NAME,
  MARK_NAME,
  BLOCK_NAME,
  BLOCK_SELECT_NAME,
  LINK_NAME,
  UNDO_NAME,
  REDO_NAME,
  CHARACTER_COUNT_NAME,
  BLOCKS,
  BLOCK_COMMANDS,
  moveCaretPastLink,
  getCurrentBlock,
  normalizeHref,
  EditorIcon,
  EditorContext,
  useEditorContext,
  Editor,
  useRovingFocus,
  type EditorMarkType,
  type EditorBlockType,
  type DivProps,
  type LinkOpenResult,
} from "./editor-core.tsx";

export interface EditorToolbarProps extends DivProps {
  orientation?: "horizontal" | "vertical";
}

export function EditorToolbar({
  orientation = "horizontal",
  render,
  className,
  ref,
  ...props
}: EditorToolbarProps) {
  const { editor, labels } = useEditorContext(TOOLBAR_NAME);
  const toolbarRef = React.useRef<HTMLDivElement>(null);
  const composedRef = useMergedRefs(ref, toolbarRef);
  const { onFocus, onKeyDown } = useRovingFocus(toolbarRef, orientation);

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        role: "toolbar",
        "aria-label": labels.toolbar,
        "aria-orientation": orientation,
        className: cn(
          "flex-wrap gap-0.5 p-1 not-last:border-b last:not-first:border-t flex items-center data-[orientation=vertical]:flex-col",
          className,
        ),
        onFocus: (event) => {
          if (!event.defaultPrevented) onFocus(event);
        },
        onKeyDown: (event) => {
          if (event.defaultPrevented) return;
          if (
            event.key === "Escape" &&
            event.currentTarget.contains(event.target as Node)
          ) {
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
      slot: "editor-toolbar",
      orientation,
    },
  });
}

export function EditorToolbarSeparator({
  orientation = "vertical",
  className,
  ...props
}: React.ComponentProps<typeof Separator>) {
  return (
    <Separator
      data-slot="editor-toolbar-separator"
      orientation={orientation}
      {...props}
      className={cn("mx-0.5 data-vertical:h-5 data-vertical:self-center", className)}
    />
  );
}

export interface EditorButtonProps extends React.ComponentProps<typeof Button> {
  pressed?: boolean;
}

export function EditorButton({
  pressed,
  variant = "ghost",
  size = "icon-sm",
  className,
  onMouseDown,
  ...props
}: EditorButtonProps) {
  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      aria-pressed={pressed}
      {...props}
      className={cn("aria-pressed:bg-accent aria-pressed:text-accent-foreground", className)}
      onMouseDown={(event) => {
        onMouseDown?.(event);
        if (!event.defaultPrevented) event.preventDefault();
      }}
    />
  );
}

export interface EditorMarkProps extends React.ComponentProps<typeof Button> {
  mark: EditorMarkType;
}

export function EditorMark({
  mark,
  disabled,
  children,
  onClick,
  ...props
}: EditorMarkProps) {
  const { editor, labels, editable } = useEditorContext(MARK_NAME);
  const state = useEditorState({
    editor,
    selector: () =>
      editor
        ? {
            active: editor.isActive(mark),
            can: editor.can().chain().toggleMark(mark).run(),
          }
        : null,
  });

  return (
    <EditorButton
      aria-label={labels[mark]}
      pressed={state?.active ?? false}
      data-mark={mark}
      disabled={disabled || !editable || !state?.can}
      {...props}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        editor?.chain().focus().toggleMark(mark).run();
      }}
    >
      {children ?? <EditorIcon name={mark} />}
    </EditorButton>
  );
}

export interface EditorBlockProps extends React.ComponentProps<typeof Button> {
  block: EditorBlockType;
}

export function EditorBlock({
  block,
  disabled,
  children,
  onClick,
  ...props
}: EditorBlockProps) {
  const { editor, labels, editable } = useEditorContext(BLOCK_NAME);
  const state = useEditorState({
    editor,
    selector: () =>
      editor
        ? {
            active: getCurrentBlock(editor) === block,
            can: BLOCK_COMMANDS[block].toggle(editor.can().chain()).run(),
          }
        : null,
  });

  return (
    <EditorButton
      aria-label={labels[block]}
      pressed={state?.active ?? false}
      data-block={block}
      disabled={disabled || !editable || !state?.can}
      {...props}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented || !editor) return;
        BLOCK_COMMANDS[block].toggle(editor.chain().focus()).run();
      }}
    >
      {children ?? <EditorIcon name={block} />}
    </EditorButton>
  );
}

export interface EditorBlockSelectProps extends React.ComponentProps<
  typeof SelectTrigger
> {
  blocks?: EditorBlockType[];
}

export function EditorBlockSelect({
  blocks = [...BLOCKS],
  disabled,
  size = "sm",
  className,
  ...props
}: EditorBlockSelectProps) {
  const { editor, labels, editable } = useEditorContext(BLOCK_SELECT_NAME);
  const current = useEditorState({
    editor,
    selector: () => (editor ? getCurrentBlock(editor) : undefined),
  });
  const focusEditorOnCloseRef = React.useRef(false);

  return (
    <Select
      items={blocks.map((block) => ({ value: block, label: labels[block] }))}
      value={current && blocks.includes(current) ? current : null}
      onValueChange={(value) => {
        if (!editor || !value) return;
        focusEditorOnCloseRef.current = true;
        BLOCK_COMMANDS[value].set(editor.chain()).run();
      }}
      onOpenChange={(open, details) => {
        if (!open && details.reason === "escape-key") {
          focusEditorOnCloseRef.current = true;
        }
      }}
      disabled={disabled || !editable || !editor}
    >
      <SelectTrigger
        size={size}
        aria-label={labels.blockType}
        data-slot="editor-block-select"
        {...props}
        className={cn("w-36 border-transparent bg-transparent shadow-none hover:bg-accent dark:bg-transparent dark:hover:bg-accent/50", className)}
      >
        <SelectValue placeholder={labels.blockType} />
      </SelectTrigger>
      <SelectContent
        align="start"
        alignItemWithTrigger={false}
        finalFocus={() => {
          if (!focusEditorOnCloseRef.current) return true;
          focusEditorOnCloseRef.current = false;
          return editor?.view.dom ?? true;
        }}
      >
        {blocks.map((block) => (
          <SelectItem key={block} value={block}>
            {labels[block]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export interface EditorLinkProps extends React.ComponentProps<typeof Button> {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function EditorLink({
  open: openProp,
  onOpenChange,
  disabled,
  children,
  ...props
}: EditorLinkProps) {
  const { editor, labels, editable, linkOpeners } = useEditorContext(LINK_NAME);
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(false);
  const open = openProp ?? uncontrolledOpen;
  const [url, setUrl] = React.useState("");
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const focusEditorOnCloseRef = React.useRef(false);
  const outsidePressRef = React.useRef(false);
  const [invalid, setInvalid] = React.useState(false);
  const inputId = React.useId();

  const state = useEditorState({
    editor,
    selector: () =>
      editor
        ? {
            active: editor.isActive("link"),
            can: editor.can().chain().setLink({ href: "#" }).run(),
          }
        : null,
  });
  const isDisabled = disabled || !editable || !state?.can;

  const [prevSync, setPrevSync] = React.useState<{
    open: boolean;
    editor: TiptapEditor | null;
  }>({ open: false, editor: null });
  if (open !== prevSync.open || editor !== prevSync.editor) {
    setPrevSync({ open, editor });
    if (open) {
      setUrl((editor?.getAttributes("link").href as string | undefined) ?? "");
      setInvalid(false);
    }
  }

  const onOpenChangeRef = useValueAsRef(onOpenChange);
  const setOpen = React.useCallback(
    (next: boolean) => {
      if (next) focusEditorOnCloseRef.current = false;
      if (openProp === undefined) setUncontrolledOpen(next);
      onOpenChangeRef.current?.(next);
    },
    [openProp, onOpenChangeRef],
  );

  const isDisabledRef = useValueAsRef(isDisabled);
  React.useEffect(() => {
    const opener = (): LinkOpenResult => {
      if (!triggerRef.current?.isConnected) return "absent";
      if (isDisabledRef.current) return "disabled";
      setOpen(true);
      focusEditorOnCloseRef.current = true;
      return "opened";
    };
    linkOpeners.add(opener);
    return () => {
      linkOpeners.delete(opener);
    };
  }, [isDisabledRef, linkOpeners, setOpen]);

  const onApply = React.useCallback(
    (href: string) => {
      if (!editor) return;
      const trimmed = href.trim();
      const normalized = normalizeHref(trimmed);
      if (
        trimmed &&
        (/\s/.test(trimmed) || !editor.can().setLink({ href: normalized }))
      ) {
        setInvalid(true);
        return;
      }
      const chain = editor.chain().focus().extendMarkRange("link");
      if (!trimmed) {
        chain.unsetLink().run();
      } else if (editor.state.selection.empty && !editor.isActive("link")) {
        chain
          .insertContent({
            type: "text",
            text: trimmed,
            marks: [{ type: "link", attrs: { href: normalized } }],
          })
          .command(moveCaretPastLink)
          .run();
      } else {
        chain.setLink({ href: normalized }).command(moveCaretPastLink).run();
      }
      focusEditorOnCloseRef.current = true;
      setOpen(false);
    },
    [editor, setOpen],
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next, details) => {
        outsidePressRef.current = !next && details.reason === "outside-press";
        setOpen(next);
        if (!next && details.reason === "escape-key") {
          focusEditorOnCloseRef.current = true;
        }
      }}
    >
      <PopoverTrigger
        ref={triggerRef}
        render={
          <EditorButton
            aria-label={labels.link}
            pressed={state?.active ?? false}
            disabled={isDisabled}
            data-slot="editor-link"
            {...props}
          />
        }
      >
        {children ?? (
          <IconPlaceholder
            lucide="LinkIcon"
            tabler="IconLink"
            hugeicons="Link01Icon"
            phosphor="LinkIcon"
            remixicon="RiLink"
          />
        )}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        data-slot="editor-link-content"
        className="w-80 p-1"
        initialFocus={inputRef}
        finalFocus={() => {
          const focusEditor = focusEditorOnCloseRef.current;
          focusEditorOnCloseRef.current = false;
          if (outsidePressRef.current) return false;
          return focusEditor ? (editor?.view.dom ?? true) : true;
        }}
      >
        <form
          className="gap-1 flex items-center"
          onSubmit={(event) => {
            event.preventDefault();
            onApply(url);
          }}
        >
          <label htmlFor={inputId} className="sr-only">
            {labels.linkUrl}
          </label>
          <Input
            ref={inputRef}
            id={inputId}
            inputMode="url"
            autoComplete="off"
            placeholder={labels.linkPlaceholder}
            value={url}
            aria-invalid={invalid || undefined}
            onChange={(event) => {
              setUrl(event.target.value);
              setInvalid(false);
            }}
            className="h-7 flex-1 border-0 bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent"
          />
          <Button
            type="submit"
            variant="ghost"
            size="icon-sm"
            aria-label={labels.applyLink}
          >
            <IconPlaceholder
              lucide="CornerDownLeftIcon"
              tabler="IconCornerDownLeft"
              hugeicons="ArrowTurnBackwardIcon"
              phosphor="ArrowElbowDownLeftIcon"
              remixicon="RiCornerDownLeftLine"
            />
          </Button>
          {state?.active && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={labels.removeLink}
              onClick={() => onApply("")}
            >
              <IconPlaceholder
                lucide="UnlinkIcon"
                tabler="IconUnlink"
                hugeicons="Unlink01Icon"
                phosphor="LinkBreakIcon"
                remixicon="RiLinkUnlink"
              />
            </Button>
          )}
        </form>
      </PopoverContent>
    </Popover>
  );
}

export function EditorUndo({
  disabled,
  children,
  onClick,
  ...props
}: React.ComponentProps<typeof Button>) {
  const { editor, labels, editable } = useEditorContext(UNDO_NAME);
  const can = useEditorState({
    editor,
    selector: () => editor?.can().undo() ?? false,
  });

  return (
    <EditorButton
      aria-label={labels.undo}
      disabled={disabled || !editable || !can}
      data-slot="editor-undo"
      {...props}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        editor?.chain().focus().undo().run();
      }}
    >
      {children ?? (
        <IconPlaceholder
          lucide="Undo2Icon"
          tabler="IconArrowBackUp"
          hugeicons="Undo02Icon"
          phosphor="ArrowUUpLeftIcon"
          remixicon="RiArrowGoBackLine"
          className="cn-rtl-flip"
        />
      )}
    </EditorButton>
  );
}

export function EditorRedo({
  disabled,
  children,
  onClick,
  ...props
}: React.ComponentProps<typeof Button>) {
  const { editor, labels, editable } = useEditorContext(REDO_NAME);
  const can = useEditorState({
    editor,
    selector: () => editor?.can().redo() ?? false,
  });

  return (
    <EditorButton
      aria-label={labels.redo}
      disabled={disabled || !editable || !can}
      data-slot="editor-redo"
      {...props}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        editor?.chain().focus().redo().run();
      }}
    >
      {children ?? (
        <IconPlaceholder
          lucide="Redo2Icon"
          tabler="IconArrowForwardUp"
          hugeicons="Redo02Icon"
          phosphor="ArrowUUpRightIcon"
          remixicon="RiArrowGoForwardLine"
          className="cn-rtl-flip"
        />
      )}
    </EditorButton>
  );
}


export interface EditorCharacterCountProps
  extends
    Omit<React.ComponentProps<"div">, "children">,
    Omit<useRender.ComponentProps<"div">, "children"> {
  mode?: "characters" | "words";
  children?: (count: {
    characters: number;
    words: number;
    limit?: number;
  }) => React.ReactNode;
}

export function EditorCharacterCount({
  mode = "characters",
  render,
  className,
  children,
  ...props
}: EditorCharacterCountProps) {
  const { editor, limit } = useEditorContext(CHARACTER_COUNT_NAME);
  const count = useEditorState({
    editor,
    selector: () => ({
      characters: editor?.storage.characterCount.characters() ?? 0,
      words: editor?.storage.characterCount.words() ?? 0,
    }),
  }) ?? { characters: 0, words: 0 };
  const isLimit =
    mode === "characters" && limit !== undefined && count.characters >= limit;

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        className: cn("text-xs text-muted-foreground data-limit:text-destructive tabular-nums", className),
        children: children
          ? children({ ...count, limit })
          : mode === "words"
            ? count.words
            : limit !== undefined
              ? `${count.characters}/${limit}`
              : count.characters,
      },
      props,
    ),
    render,
    state: {
      slot: "editor-character-count",
      limit: isLimit,
    },
  });
}

