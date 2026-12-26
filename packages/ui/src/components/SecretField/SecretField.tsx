import { Check, Copy, Eye, EyeOff, KeyRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "../../lib/utils.ts";

export interface SecretFieldProps {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  readOnly?: boolean;
  placeholder?: string;
  defaultRevealed?: boolean;
  allowCopy?: boolean;
  onCopy?: (value: string) => void;
  "aria-label"?: string;
  className?: string;
}

export interface CopyFieldProps {
  value: string;
  mono?: boolean;
  copyLabel?: string;
  copiedLabel?: string;
  onCopy?: (value: string) => void;
  "aria-label"?: string;
  className?: string;
}

function writeClipboardSafe(text: string): void {
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    void navigator.clipboard.writeText(text).catch(() => {});
  }
}

function maskSecretValue(raw: string): string {
  if (!raw) return "";
  if (raw.length <= 6) return "••••••••";
  return `${raw.slice(0, 3)}••••••••${raw.slice(-4)}`;
}

export function SecretField({
  value: controlled,
  defaultValue = "",
  onValueChange,
  readOnly = false,
  placeholder = "输入密钥或令牌",
  defaultRevealed = false,
  allowCopy = true,
  onCopy,
  "aria-label": ariaLabel = "密钥字段",
  className,
}: SecretFieldProps) {
  const [uncontrolled, setUncontrolled] = useState(defaultValue);
  const [revealed, setRevealed] = useState(defaultRevealed);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const current = controlled !== undefined ? controlled : uncontrolled;

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = () => {
    if (!current) return;
    writeClipboardSafe(current);
    onCopy?.(current);
    setCopied(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div
      data-slot="secret-field"
      className={cn(
        "flex h-9 w-full items-center gap-1.5 rounded-md border border-input bg-background pl-2.5 pr-1.5 shadow-keycap-secondary transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20",
        className,
      )}
    >
      <KeyRound className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      {readOnly ? (
        <span
          aria-label={ariaLabel}
          data-slot="secret-field-value"
          className="min-w-0 flex-1 truncate font-mono text-[13px] text-foreground select-all"
        >
          {revealed ? current : maskSecretValue(current)}
        </span>
      ) : (
        <input
          type={revealed ? "text" : "password"}
          aria-label={ariaLabel}
          value={current}
          placeholder={placeholder}
          onChange={(e) => {
            if (controlled === undefined) setUncontrolled(e.target.value);
            onValueChange?.(e.target.value);
          }}
          className="min-w-0 flex-1 bg-transparent font-mono text-[13px] text-foreground placeholder:font-sans placeholder:text-muted-foreground/75 outline-none"
        />
      )}
      <button
        type="button"
        aria-label={revealed ? "隐藏密钥" : "显示密钥"}
        onClick={() => setRevealed((prev) => !prev)}
        className="inline-flex size-6.5 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {revealed ? <EyeOff className="size-3.5" aria-hidden="true" /> : <Eye className="size-3.5" aria-hidden="true" />}
      </button>
      {allowCopy ? (
        <button
          type="button"
          aria-label={copied ? "已复制密钥" : "复制密钥"}
          onClick={handleCopy}
          disabled={!current}
          className="inline-flex size-6.5 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45"
        >
          {copied ? (
            <Check className="size-3.5 text-success-foreground" aria-hidden="true" />
          ) : (
            <Copy className="size-3.5" aria-hidden="true" />
          )}
        </button>
      ) : null}
    </div>
  );
}

export function CopyField({
  value,
  mono = true,
  copyLabel = "复制",
  copiedLabel = "已复制",
  onCopy,
  "aria-label": ariaLabel = "可复制内容",
  className,
}: CopyFieldProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = () => {
    writeClipboardSafe(value);
    onCopy?.(value);
    setCopied(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div
      data-slot="copy-field"
      className={cn(
        "flex h-9 w-full items-center justify-between gap-2 rounded-md border border-border/85 bg-surface-subtle/65 pl-3 pr-1.5 shadow-xs",
        className,
      )}
    >
      <span
        aria-label={ariaLabel}
        className={cn(
          "min-w-0 flex-1 truncate text-[13px] text-foreground select-all",
          mono && "font-mono tracking-[0.02em]",
        )}
      >
        {value}
      </span>
      <button
        type="button"
        onClick={handleCopy}
        className="inline-flex h-6.5 shrink-0 cursor-pointer items-center gap-1 rounded-[5px] border border-border/80 bg-card px-2 text-xs font-medium text-foreground shadow-xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {copied ? (
          <>
            <Check className="size-3 text-success-foreground" aria-hidden="true" />
            <span>{copiedLabel}</span>
          </>
        ) : (
          <>
            <Copy className="size-3 text-muted-foreground" aria-hidden="true" />
            <span>{copyLabel}</span>
          </>
        )}
      </button>
    </div>
  );
}
