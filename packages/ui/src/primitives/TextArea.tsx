import {
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type TextareaHTMLAttributes,
} from "react";
import { X } from "../icons";
import { cn } from "../lib/cn";

export type TextAreaProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "children"> & {
  autoResize?: boolean;
  minRows?: number;
  maxRows?: number;
  showCount?: boolean;
  clearable?: boolean;
  onClear?: () => void;
  tone?: "field" | "surface";
  error?: boolean;
  wrapperClassName?: string;
};

/**
 * Unified Silan auto-growing TextArea primitive with porcelain/field framing,
 * optional live tabular-nums character counter, and accessible clear action.
 */
export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
  {
    autoResize = true,
    minRows = 3,
    maxRows = 8,
    showCount = false,
    maxLength,
    clearable = false,
    onClear,
    tone = "field",
    error = false,
    disabled = false,
    value,
    defaultValue,
    onChange,
    rows,
    className,
    wrapperClassName,
    ...props
  },
  forwardedRef,
) {
  const innerRef = useRef<HTMLTextAreaElement | null>(null);
  const isControlled = value !== undefined;
  const [uncontrolledText, setUncontrolledText] = useState<string>(() =>
    defaultValue != null ? String(defaultValue) : "",
  );

  const currentText = isControlled ? String(value ?? "") : uncontrolledText;
  const charCount = currentText.length;
  const showClearButton = clearable && !disabled && charCount > 0;
  const isOverLimit = maxLength != null && charCount > maxLength;

  const setRefs = useCallback(
    (node: HTMLTextAreaElement | null) => {
      innerRef.current = node;
      if (typeof forwardedRef === "function") {
        forwardedRef(node);
      } else if (forwardedRef) {
        forwardedRef.current = node;
      }
    },
    [forwardedRef],
  );

  const syncHeight = useCallback(() => {
    if (!autoResize) return;
    const el = innerRef.current;
    if (!el || typeof window === "undefined") return;
    const computed = window.getComputedStyle(el);
    const parsedLineHeight = Number.parseFloat(computed.lineHeight);
    const lineHeight = Number.isFinite(parsedLineHeight) ? parsedLineHeight : 20;
    const padY =
      (Number.parseFloat(computed.paddingTop) || 0) +
      (Number.parseFloat(computed.paddingBottom) || 0);
    const minHeight = Math.max(1, minRows) * lineHeight + padY;
    const maxHeight = Math.max(minRows, maxRows) * lineHeight + padY;

    el.style.height = "auto";
    const measured = el.scrollHeight;
    const clamped = Math.min(Math.max(measured, minHeight), maxHeight);
    el.style.height = `${clamped}px`;
    el.style.overflowY = measured > maxHeight ? "auto" : "hidden";
  }, [autoResize, minRows, maxRows]);

  useEffect(() => {
    syncHeight();
  }, [currentText, syncHeight]);

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    if (!isControlled) {
      setUncontrolledText(event.target.value);
    }
    onChange?.(event);
    syncHeight();
  };

  const handleClear = () => {
    const el = innerRef.current;
    if (!isControlled) {
      setUncontrolledText("");
      if (el) el.value = "";
    }
    onClear?.();
    if (el) {
      el.focus();
      syncHeight();
    }
  };

  return (
    <div
      data-silan-control="textarea"
      data-error={error || undefined}
      data-disabled={disabled || undefined}
      className={cn(
        "relative flex w-full flex-col rounded-control border transition-colors duration-fast",
        tone === "field" ? "bg-field" : "bg-surface",
        error
          ? "border-line-danger focus-within:border-red focus-within:ring-2 focus-within:ring-ring-accent"
          : "border-line focus-within:border-line-strong focus-within:ring-2 focus-within:ring-ring-accent",
        disabled && "opacity-50",
        wrapperClassName,
      )}
    >
      <textarea
        ref={setRefs}
        rows={rows ?? minRows}
        maxLength={maxLength}
        disabled={disabled}
        value={isControlled ? value : undefined}
        defaultValue={isControlled ? undefined : defaultValue}
        aria-invalid={error || isOverLimit || undefined}
        onChange={handleChange}
        className={cn(
          "w-full bg-transparent px-3 py-2 text-ui leading-composer text-ink placeholder:text-ink-3 outline-none disabled:cursor-not-allowed",
          autoResize ? "resize-none" : "resize-y",
          showClearButton && "pr-8",
          className,
        )}
        {...props}
      />

      {showClearButton && (
        <button
          type="button"
          aria-label="清空输入"
          onClick={handleClear}
          className="absolute top-2 right-2 inline-flex size-5 items-center justify-center rounded-full text-ink-3 transition-colors duration-fast hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-accent"
        >
          <X size={11.5} />
        </button>
      )}

      {showCount && (
        <div className="flex items-center justify-end px-2.5 pb-1.5 pt-0.5">
          <span
            aria-live="polite"
            className={cn(
              "select-none text-micro tabular-nums",
              isOverLimit || error ? "text-red" : "text-ink-4",
            )}
          >
            {maxLength != null ? `${charCount} / ${maxLength}` : charCount}
          </span>
        </div>
      )}
    </div>
  );
});
