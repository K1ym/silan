import type * as React from "react";
import { createContext, useContext, useId, useRef, useState } from "react";
import { cn } from "../../lib/utils.ts";

interface InputOTPContextValue {
  value: string;
  maxLength: number;
  disabled: boolean;
  activeIndex: number | null;
  focusInput: () => void;
}

const InputOTPContext = createContext<InputOTPContextValue | null>(null);

export interface InputOTPProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "onChange"> {
  maxLength: number;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  pattern?: RegExp;
  "aria-label"?: string;
}

export function InputOTP({
  maxLength,
  value: valueProp,
  defaultValue = "",
  onValueChange,
  disabled = false,
  pattern = /^[0-9]*$/,
  className,
  children,
  "aria-label": ariaLabel = "验证码输入",
  ...props
}: InputOTPProps): React.ReactElement {
  const [uncontrolled, setUncontrolled] = useState(defaultValue.slice(0, maxLength));
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const isControlled = valueProp !== undefined;
  const value = (isControlled ? valueProp : uncontrolled).slice(0, maxLength);

  const updateValue = (raw: string) => {
    const next = raw.slice(0, maxLength);
    if (!pattern.test(next)) return;
    if (!isControlled) setUncontrolled(next);
    onValueChange?.(next);
  };

  const activeIndex = focused ? Math.min(value.length, maxLength - 1) : null;

  return (
    <InputOTPContext.Provider
      value={{
        value,
        maxLength,
        disabled,
        activeIndex,
        focusInput: () => inputRef.current?.focus(),
      }}
    >
      <div
        data-slot="input-otp"
        className={cn(
          "relative inline-flex items-center gap-2 select-none",
          disabled && "pointer-events-none opacity-60",
          className,
        )}
        onClick={() => inputRef.current?.focus()}
        {...props}
      >
        <input
          ref={inputRef}
          id={id}
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          aria-label={ariaLabel}
          disabled={disabled}
          maxLength={maxLength}
          value={value}
          onChange={(e) => updateValue(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          className="sr-only"
        />
        {children}
      </div>
    </InputOTPContext.Provider>
  );
}

export function InputOTPGroup({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.ReactElement {
  return (
    <div
      data-slot="input-otp-group"
      className={cn("inline-flex items-center -space-x-px", className)}
      {...props}
    />
  );
}

export function InputOTPSlot({
  index,
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { index: number }): React.ReactElement {
  const ctx = useContext(InputOTPContext);
  const char = ctx?.value[index] ?? "";
  const isActive = ctx?.activeIndex === index;

  return (
    <div
      data-slot="input-otp-slot"
      data-active={isActive ? "true" : undefined}
      className={cn(
        "relative flex h-10 w-9 items-center justify-center border border-input bg-background font-mono text-sm font-medium tabular-nums text-foreground shadow-xs/5 transition-all",
        "first:rounded-l-md last:rounded-r-md",
        isActive && "z-10 border-ring ring-[3px] ring-ring/20",
        className,
      )}
      {...props}
    >
      {char ? (
        <span>{char}</span>
      ) : isActive ? (
        <span className="h-4 w-px animate-pulse bg-brand" aria-hidden="true" />
      ) : null}
    </div>
  );
}

export function InputOTPSeparator({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.ReactElement {
  return (
    <div
      role="separator"
      data-slot="input-otp-separator"
      className={cn("text-muted-foreground px-0.5 text-sm", className)}
      {...props}
    >
      –
    </div>
  );
}
