import {
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ChangeEventHandler,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
} from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/cn.ts";
import { BaseInput } from "../../primitives/BaseInput.tsx";
import { Icon, type IconName } from "../Icon/Icon.tsx";

const inputFrameVariants = cva(
  [
    "flex items-center w-full gap-2 transition-colors",
    "focus-within:outline-none",
  ].join(" "),
  {
    variants: {
      variant: {
        recessed:
          "rounded-control bg-recessed border border-hairline focus-within:bg-surface focus-within:border-accent",
        surface:
          "rounded-control bg-surface border border-subtle focus-within:border-accent",
        ghost:
          "rounded-control bg-transparent border border-transparent hover:bg-surface-hover focus-within:bg-surface focus-within:border-accent",
        underline:
          "rounded-none bg-transparent border-b border-subtle px-0 focus-within:border-accent",
      },
      size: {
        sm: "h-8 px-2.5 text-caption",
        md: "h-10 px-3 text-ui",
        lg: "h-11 px-3.5 text-body",
      },
    },
    compoundVariants: [
      { variant: "underline", size: "sm", className: "px-0" },
      { variant: "underline", size: "md", className: "px-0" },
      { variant: "underline", size: "lg", className: "px-0" },
    ],
    defaultVariants: {
      variant: "recessed",
      size: "md",
    },
  },
);

export type InputVariant = NonNullable<VariantProps<typeof inputFrameVariants>["variant"]>;
export type InputSize = NonNullable<VariantProps<typeof inputFrameVariants>["size"]>;

export interface InputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "size" | "onChange"> {
  readonly ref?: Ref<HTMLInputElement>;
  readonly variant?: InputVariant;
  readonly size?: InputSize;
  readonly prefixIcon?: IconName;
  readonly suffix?: ReactNode;
  readonly clearable?: boolean;
  readonly revealable?: boolean;
  readonly label?: string;
  readonly hint?: string;
  readonly error?: string;
  readonly onChange?: ChangeEventHandler<HTMLInputElement>;
  readonly onValueChange?: (value: string) => void;
  readonly inputClassName?: string;
}

export function Input({
  ref,
  variant = "recessed",
  size = "md",
  prefixIcon,
  suffix,
  clearable = false,
  revealable = false,
  label,
  hint,
  error,
  value,
  defaultValue,
  onChange,
  onValueChange,
  type,
  disabled = false,
  id,
  className,
  inputClassName,
  ...rest
}: InputProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const helperId = hint || error ? `${inputId}-helper` : undefined;
  const localRef = useRef<HTMLInputElement | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [uncontrolledText, setUncontrolledText] = useState(() =>
    defaultValue !== undefined ? String(defaultValue) : "",
  );

  const isControlled = value !== undefined;
  const currentText = isControlled ? String(value) : uncontrolledText;

  const resolvedType = revealable
    ? revealed
      ? "text"
      : "password"
    : (type ?? "text");

  const handleInputRef = (node: HTMLInputElement | null) => {
    localRef.current = node;
    if (typeof ref === "function") {
      ref(node);
    } else if (ref && "current" in ref) {
      ref.current = node;
    }
  };

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (!isControlled) setUncontrolledText(e.target.value);
    onChange?.(e);
  };

  const handleValueChange = (next: string) => {
    if (!isControlled) setUncontrolledText(next);
    onValueChange?.(next);
  };

  const handleClear = () => {
    if (!isControlled) {
      setUncontrolledText("");
      if (localRef.current) localRef.current.value = "";
    }
    onValueChange?.("");
    if (onChange && localRef.current) {
      const synthetic = {
        target: Object.assign(localRef.current, { value: "" }),
        currentTarget: Object.assign(localRef.current, { value: "" }),
      } as ChangeEvent<HTMLInputElement>;
      onChange(synthetic);
    }
    localRef.current?.focus();
  };

  const hasClear = clearable && currentText.length > 0 && !disabled;

  return (
    <div className={cn("w-full space-y-1.5", className)}>
      {label ? (
        <label
          htmlFor={inputId}
          className="block text-caption font-medium text-ink-secondary select-none"
        >
          {label}
        </label>
      ) : null}

      <div
        className={cn(
          inputFrameVariants({ variant, size }),
          error && "border-danger focus-within:border-danger",
          disabled && "opacity-50 cursor-not-allowed",
        )}
      >
        {prefixIcon ? (
          <Icon name={prefixIcon} size="sm" className="shrink-0 text-ink-muted" />
        ) : null}

        <BaseInput
          ref={handleInputRef}
          id={inputId}
          type={resolvedType}
          value={value}
          defaultValue={defaultValue}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={helperId}
          onChange={handleChange}
          onValueChange={handleValueChange}
          className={cn(
            "flex-1 min-w-0 bg-transparent text-ink placeholder:text-ink-muted outline-none disabled:cursor-not-allowed",
            inputClassName,
          )}
          {...rest}
        />

        {hasClear ? (
          <button
            type="button"
            aria-label="清空输入"
            onClick={handleClear}
            className="shrink-0 size-5 rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer"
          >
            <Icon name="x" size="sm" />
          </button>
        ) : null}

        {revealable ? (
          <button
            type="button"
            aria-label={revealed ? "隐藏内容" : "显示内容"}
            disabled={disabled}
            onClick={() => setRevealed((v) => !v)}
            className="shrink-0 size-6 rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            <Icon name={revealed ? "eyeOff" : "eye"} size="sm" />
          </button>
        ) : null}

        {suffix ? <span className="shrink-0 flex items-center text-ink-muted">{suffix}</span> : null}
      </div>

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
