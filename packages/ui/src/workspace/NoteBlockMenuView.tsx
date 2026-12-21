import { useState } from "react";
import { Popover } from "@base-ui/react/popover";
import {
  CodeBlock,
  Copy,
  DotsSixVertical,
  ListChecks,
  Paragraph,
  Plus,
  Quotes,
  TextHOne,
  TextHThree,
  TextHTwo,
  Trash,
} from "../icons";
import { cn } from "../lib/cn";

export type NoteBlockConvertTarget =
  | "paragraph"
  | "h1"
  | "h2"
  | "h3"
  | "taskList"
  | "blockquote"
  | "codeBlock";

export const NOTE_BLOCK_CONVERTIBLE_TYPES: ReadonlySet<string> = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "codeBlock",
  "bulletList",
  "orderedList",
  "taskList",
]);

/** Guards against deleting the last remaining block or a protected block (`editable === false`). */
export function canDeleteNoteBlock(opts: { docChildCount: number; editable?: unknown }): boolean {
  return opts.docChildCount > 1 && opts.editable !== false;
}

export type NoteBlockMenuViewProps = {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  canConvert?: boolean;
  deleteAllowed?: boolean;
  deleteReason?: string;
  onConvert?: (target: NoteBlockConvertTarget) => void;
  onInsertBelow?: () => void;
  onCopyText?: () => void;
  onDelete?: () => void;
  triggerAriaLabel?: string;
  triggerTitle?: string;
  className?: string;
};

const CONVERT_OPTIONS: readonly {
  target: NoteBlockConvertTarget;
  label: string;
}[] = [
  { target: "paragraph", label: "正文" },
  { target: "h1", label: "一级标题" },
  { target: "h2", label: "小节标题" },
  { target: "h3", label: "三级标题" },
  { target: "taskList", label: "待办清单" },
  { target: "blockquote", label: "引用" },
  { target: "codeBlock", label: "代码块" },
];

function ConvertTargetIcon({ target }: { target: NoteBlockConvertTarget }) {
  if (target === "h1") return <TextHOne size={13.5} />;
  if (target === "h2") return <TextHTwo size={13.5} />;
  if (target === "h3") return <TextHThree size={13.5} />;
  if (target === "taskList") return <ListChecks size={13.5} />;
  if (target === "blockquote") return <Quotes size={13.5} />;
  if (target === "codeBlock") return <CodeBlock size={13.5} />;
  return <Paragraph size={13.5} />;
}

/**
 * Pure Props-only Base UI Popover block handle & action menu for dynamic notes.
 */
export function NoteBlockMenuView({
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  disabled = false,
  canConvert = true,
  deleteAllowed = true,
  deleteReason = "",
  onConvert,
  onInsertBelow,
  onCopyText,
  onDelete,
  triggerAriaLabel = "拖动或打开区块菜单",
  triggerTitle = "拖动排序，点击打开区块菜单",
  className,
}: NoteBlockMenuViewProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const isOpen = controlledOpen ?? internalOpen;

  const setMenuOpen = (next: boolean) => {
    const resolved = next && !disabled;
    if (controlledOpen === undefined) {
      setInternalOpen(resolved);
    }
    onOpenChange?.(resolved);
  };

  const runAndClose = (fn?: () => void) => {
    fn?.();
    setMenuOpen(false);
  };

  return (
    <Popover.Root open={isOpen} onOpenChange={setMenuOpen}>
      <Popover.Trigger
        aria-label={triggerAriaLabel}
        title={triggerTitle}
        className="silan-drag-handle-btn"
      >
        <DotsSixVertical size={14} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={6} className="z-40">
          <Popover.Popup
            className={cn(
              "mat-glass-chrome anim-pop-in silan-block-menu w-48 rounded-popover p-1.5",
              className,
            )}
          >
            {canConvert && (
              <>
                <div className="px-2 py-1 text-micro font-medium text-ink-4">转换为</div>
                {CONVERT_OPTIONS.map((opt) => (
                  <button
                    key={opt.target}
                    type="button"
                    onClick={() => runAndClose(() => onConvert?.(opt.target))}
                    className="silan-block-menu-item"
                  >
                    <ConvertTargetIcon target={opt.target} />
                    <span>{opt.label}</span>
                  </button>
                ))}
                <div className="my-1 border-t border-line-soft" />
              </>
            )}

            <button
              type="button"
              onClick={() => runAndClose(onInsertBelow)}
              className="silan-block-menu-item"
            >
              <Plus size={13.5} />
              <span>在下方插入新块</span>
            </button>
            <button
              type="button"
              onClick={() => runAndClose(onCopyText)}
              className="silan-block-menu-item"
            >
              <Copy size={13.5} />
              <span>复制块文本</span>
            </button>
            <button
              type="button"
              disabled={!deleteAllowed}
              title={deleteReason || "删除此块"}
              onClick={() => {
                if (!deleteAllowed) return;
                runAndClose(onDelete);
              }}
              className="silan-block-menu-item silan-block-menu-danger"
            >
              <Trash size={13.5} />
              <span>{deleteReason || "删除此块"}</span>
            </button>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
