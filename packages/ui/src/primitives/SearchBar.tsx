import { forwardRef, useCallback, useRef, type KeyboardEvent } from "react";
import { MagnifyingGlass, X } from "../icons";
import { cn } from "../lib/cn";
import { Hotkey } from "./Hotkey";

export interface SearchBarProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: (value: string) => void;
  onClear?: () => void;
  placeholder?: string;
  shortcut?: string | readonly string[];
  loading?: boolean;
  size?: "sm" | "md";
  tone?: "field" | "surface";
  disabled?: boolean;
  autoFocus?: boolean;
  id?: string;
  ariaLabel?: string;
  className?: string;
}

/**
 * Unified Silan SearchBar primitive with leading magnifier/loader,
 * Escape/Enter keyboard ergonomics, clear action when non-empty,
 * and monochrome shortcut keycaps when empty.
 */
export const SearchBar = forwardRef<HTMLInputElement, SearchBarProps>(function SearchBar(
  {
    value,
    onChange,
    onSubmit,
    onClear,
    placeholder = "搜索…",
    shortcut,
    loading = false,
    size = "md",
    tone = "field",
    disabled = false,
    autoFocus = false,
    id,
    ariaLabel = "搜索",
    className,
  },
  forwardedRef,
) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  const setRefs = useCallback(
    (node: HTMLInputElement | null) => {
      inputRef.current = node;
      if (typeof forwardedRef === "function") {
        forwardedRef(node);
      } else if (forwardedRef) {
        forwardedRef.current = node;
      }
    },
    [forwardedRef],
  );

  const hasValue = value.length > 0;

  const handleClear = () => {
    onChange("");
    onClear?.();
    inputRef.current?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      onSubmit?.(value);
    } else if (event.key === "Escape" && hasValue) {
      event.preventDefault();
      handleClear();
    }
  };

  return (
    <div
      data-silan-control="search-bar"
      data-size={size}
      data-loading={loading || undefined}
      className={cn(
        "relative flex w-full items-center gap-2 rounded-control border border-line transition-colors duration-fast",
        "focus-within:border-line-strong focus-within:ring-2 focus-within:ring-ring-accent",
        tone === "field" ? "bg-field" : "bg-surface",
        size === "sm"
          ? "h-7.5 px-2.5 max-sm:min-h-10"
          : "h-8.5 px-3 max-sm:min-h-10",
        disabled && "pointer-events-none opacity-50",
        className,
      )}
    >
      {loading ? (
        <span
          aria-hidden="true"
          className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-line-strong border-t-ink-2"
        />
      ) : (
        <MagnifyingGlass
          size={size === "sm" ? 13 : 14}
          aria-hidden="true"
          className="shrink-0 text-ink-3"
        />
      )}

      <input
        ref={setRefs}
        id={id}
        type="text"
        role="searchbox"
        enterKeyHint="search"
        autoFocus={autoFocus}
        disabled={disabled}
        value={value}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-busy={loading || undefined}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
        className={cn(
          "min-w-0 flex-1 bg-transparent text-ink placeholder:text-ink-3 outline-none disabled:cursor-not-allowed",
          size === "sm" ? "text-meta" : "text-ui",
        )}
      />

      {hasValue ? (
        <button
          type="button"
          aria-label="清空搜索"
          onClick={handleClear}
          className="-mr-1 inline-flex size-5 shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors duration-fast hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-accent"
        >
          <X size={11.5} />
        </button>
      ) : shortcut ? (
        <Hotkey keys={shortcut} size="xs" className="pointer-events-none shrink-0" />
      ) : null}
    </div>
  );
});
