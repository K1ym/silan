import { Bold, Heading2, Italic, Link2, MessageSquareText } from "lucide-react";
import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "../../lib/utils.ts";

export type FormatActionId = "bold" | "italic" | "heading2" | "link" | "comment";

export interface FloatingFormatAction {
  readonly id: FormatActionId | string;
  readonly label: string;
  readonly active?: boolean;
  readonly icon?: ReactNode;
}

export interface FloatingFormatToolbarProps extends Omit<HTMLAttributes<HTMLDivElement>, "onSelect"> {
  ref?: Ref<HTMLDivElement>;
  actions?: readonly FloatingFormatAction[];
  activeIds?: readonly string[];
  askSilanLabel?: string;
  onAction?: (actionId: string) => void;
  onAskSilan?: () => void;
}

const DEFAULT_FORMAT_ACTIONS: readonly FloatingFormatAction[] = [
  { id: "bold", label: "加粗" },
  { id: "italic", label: "斜体" },
  { id: "heading2", label: "二级标题" },
  { id: "link", label: "插入链接" },
  { id: "comment", label: "添加批注" },
];

function renderDefaultActionGlyph(id: string, icon?: ReactNode) {
  if (icon) return icon;
  if (id === "bold") return <Bold className="size-3.5" aria-hidden="true" />;
  if (id === "italic") return <Italic className="size-3.5" aria-hidden="true" />;
  if (id === "heading2") return <Heading2 className="size-4" aria-hidden="true" />;
  if (id === "link") return <Link2 className="size-3.5" aria-hidden="true" />;
  if (id === "comment") return <MessageSquareText className="size-3.5" aria-hidden="true" />;
  return null;
}

/**
 * Route A C3 Floating Text-Selection Format Toolbar.
 * Restrained Apple HIG frosted control pill (`B / I / H2 / 链接 / 批注 | 问 Silan`),
 * zero cliché AI sparkle icons.
 */
export function FloatingFormatToolbar({
  ref,
  actions = DEFAULT_FORMAT_ACTIONS,
  activeIds = [],
  askSilanLabel = "问 Silan",
  onAction,
  onAskSilan,
  className,
  ...rest
}: FloatingFormatToolbarProps) {
  const activeSet = new Set(activeIds);

  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label={rest["aria-label"] ?? "划选文本格式与协作操作"}
      data-slot="floating-format-toolbar"
      className={cn(
        "silan-liquid-glass-pill inline-flex items-center gap-0.5 rounded-full px-1.5 py-1 text-foreground",
        className,
      )}
      {...rest}
    >
      {actions.map((action) => {
        const isActive = Boolean(action.active || activeSet.has(action.id));
        const glyph = renderDefaultActionGlyph(action.id, action.icon);
        return (
          <button
            key={action.id}
            type="button"
            aria-label={action.label}
            aria-pressed={isActive}
            title={action.label}
            data-format-action={action.id}
            onClick={() => onAction?.(action.id)}
            className={cn(
              "inline-flex h-7 min-w-7 cursor-pointer items-center justify-center rounded-full px-2 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
              isActive
                ? "bg-brand-soft font-semibold text-brand-text"
                : "text-foreground/85 hover:bg-accent hover:text-foreground",
            )}
          >
            {glyph ?? <span>{action.label}</span>}
          </button>
        );
      })}

      {onAskSilan || askSilanLabel ? (
        <>
          <span aria-hidden="true" className="mx-1 h-4 w-px bg-border-strong/70" />
          <button
            type="button"
            data-format-action="ask-silan"
            onClick={onAskSilan}
            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold text-brand-text transition-colors hover:bg-brand-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span
              aria-hidden="true"
              className="inline-block size-1.5 rounded-full bg-brand"
            />
            <span>{askSilanLabel}</span>
          </button>
        </>
      ) : null}
    </div>
  );
}
