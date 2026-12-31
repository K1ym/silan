import {
  useId,
  useLayoutEffect,
  useRef,
  type ChangeEvent,
  type Ref,
  type TextareaHTMLAttributes,
} from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/cn.ts";

const textareaVariants = cva(
  [
    "w-full rounded-control px-3 py-2.5 text-ui text-ink placeholder:text-ink-muted outline-none transition-colors",
    "disabled:opacity-50 disabled:cursor-not-allowed",
  ].join(" "),
  {
    variants: {
      variant: {
        recessed:
          "bg-recessed border border-hairline focus:bg-surface focus:border-accent",
        surface:
          "bg-surface border border-subtle focus:border-accent",
        ghost:
          "bg-transparent border border-transparent hover:bg-surface-hover focus:bg-surface focus:border-accent",
      },
    },
    defaultVariants: {
      variant: "recessed",
    },
  },
);

export type TextareaVariant = NonNullable<VariantProps<typeof textareaVariants>["variant"]>;

export interface TextareaProps
  extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  readonly ref?: Ref<HTMLTextAreaElement>;
  readonly variant?: TextareaVariant;
  readonly label?: string;
  readonly hint?: string;
  readonly error?: string;
  readonly autoGrow?: boolean;
  readonly onValueChange?: (value: string) => void;
  readonly textareaClassName?: string;
}

export function Textarea({
  ref,
  variant = "recessed",
  label,
  hint,
  error,
  rows = 3,
  autoGrow = false,
  value,
  onChange,
  onValueChange,
  id,
  className,
  textareaClassName,
  ...rest
}: TextareaProps) {
  const autoId = useId();
  const textareaId = id ?? autoId;
  const helperId = hint || error ? `${textareaId}-helper` : undefined;
  const localRef = useRef<HTMLTextAreaElement | null>(null);

  const syncHeight = (el: HTMLTextAreaElement | null) => {
    if (!autoGrow || !el) return;
    el.style.height = "auto";
    if (el.scrollHeight > 0) {
      el.style.height = `${el.scrollHeight}px`;
    }
  };

  useLayoutEffect(() => {
    syncHeight(localRef.current);
  }, [value, autoGrow]);

  const handleRef = (node: HTMLTextAreaElement | null) => {
    localRef.current = node;
    syncHeight(node);
    if (typeof ref === "function") {
      ref(node);
    } else if (ref && "current" in ref) {
      ref.current = node;
    }
  };

  const handleChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    if (autoGrow) syncHeight(e.currentTarget);
    onChange?.(e);
    onValueChange?.(e.target.value);
  };

  return (
    <div className={cn("w-full space-y-1.5", className)}>
      {label ? (
        <label
          htmlFor={textareaId}
          className="block text-caption font-medium text-ink-secondary select-none"
        >
          {label}
        </label>
      ) : null}

      <textarea
        ref={handleRef}
        id={textareaId}
        rows={rows}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={helperId}
        onChange={handleChange}
        className={cn(
          textareaVariants({ variant }),
          autoGrow ? "resize-none overflow-hidden field-sizing-content" : "resize-y",
          error && "border-danger focus:border-danger",
          textareaClassName,
        )}
        {...rest}
      />

      {error ? (
        <p id={helperId} role="alert" className="text-micro text-danger">
          {error}
        </p>
      ) : hint ? (
        <p id={helperId} className="text-micro text-ink-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
