import { useEffect, useRef, useState } from "react";
import { PencilSimple } from "../icons";
import { cn } from "../lib/cn";
import { Input, type InputProps } from "./Input";

export type EditableTextProps = {
  value: string;
  onChange?: (next: string) => void;
  onCommit?: (next: string) => void;
  placeholder?: string;
  emptyFallback?: string;
  ariaLabel?: string;
  disabled?: boolean;
  trim?: boolean;
  mono?: boolean;
  uiSize?: InputProps["uiSize"];
  tone?: InputProps["tone"];
  className?: string;
  inputClassName?: string;
};

/**
 * Calm inline editable text that turns into `Input` on click/Enter,
 * commits on Enter/blur (IME-safe), and cancels cleanly on Escape.
 */
export function EditableText({
  value,
  onChange,
  onCommit,
  placeholder = "点击编辑…",
  emptyFallback,
  ariaLabel = "编辑文本",
  disabled = false,
  trim = true,
  mono = false,
  uiSize = "sm",
  tone = "surface",
  className,
  inputClassName,
}: EditableTextProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const canceledRef = useRef(false);

  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);

  useEffect(() => {
    if (!editing) return;
    const el = inputRef.current;
    if (el) {
      el.focus();
      el.select();
    }
  }, [editing]);

  const startEdit = () => {
    if (disabled) return;
    canceledRef.current = false;
    setDraft(value);
    setEditing(true);
  };

  const commit = () => {
    if (canceledRef.current) {
      canceledRef.current = false;
      return;
    }
    const next = trim ? draft.trim() : draft;
    setEditing(false);
    if (next !== value) {
      onChange?.(next);
      onCommit?.(next);
    }
  };

  const cancel = () => {
    canceledRef.current = true;
    setDraft(value);
    setEditing(false);
  };

  if (editing) {
    return (
      <Input
        ref={inputRef}
        value={draft}
        uiSize={uiSize}
        tone={tone}
        mono={mono}
        placeholder={placeholder}
        aria-label={ariaLabel}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            cancel();
          } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            commit();
          }
        }}
        className={cn("min-w-0", inputClassName)}
      />
    );
  }

  const display = value || emptyFallback || placeholder;
  const isPlaceholder = !value;

  if (disabled) {
    return (
      <span
        className={cn(
          "inline-flex min-w-0 items-center text-ui text-ink-3",
          mono && "font-mono font-normal text-meta",
          className,
        )}
      >
        <span className="truncate">{display}</span>
      </span>
    );
  }

  return (
    <button
      type="button"
      aria-label={ariaLabel}
      onClick={startEdit}
      className={cn(
        "group/editable inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-control px-1.5 py-0.5 text-left text-ui transition-colors duration-fast hover:bg-hover",
        isPlaceholder ? "text-ink-3" : "text-ink",
        mono && "font-mono font-normal text-meta",
        className,
      )}
    >
      <span className="min-w-0 truncate">{display}</span>
      <PencilSimple
        size={12}
        className="shrink-0 text-ink-3 opacity-0 transition-opacity duration-fast group-hover/editable:opacity-100 group-focus-visible/editable:opacity-100"
      />
    </button>
  );
}
