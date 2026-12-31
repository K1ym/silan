import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { cn } from "../../lib/cn.ts";
import { BaseInput } from "../../primitives/BaseInput.tsx";

export interface InlineRenameInputProps {
  readonly value: string;
  readonly onCommit: (nextValue: string) => void;
  readonly onCancel: () => void;
  readonly ariaLabel?: string;
  readonly placeholder?: string;
  readonly className?: string;
}

export function InlineRenameInput({
  value,
  onCommit,
  onCancel,
  ariaLabel = "重命名",
  placeholder,
  className,
}: InlineRenameInputProps) {
  const [draft, setDraft] = useState(value);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const settledRef = useRef(false);
  const composingRef = useRef(false);

  useEffect(() => {
    setDraft(value);
    settledRef.current = false;
    const raf = window.requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.select();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [value]);

  const finishCommit = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    const trimmed = draft.trim();
    if (!trimmed || trimmed === value.trim()) {
      onCancel();
      return;
    }
    onCommit(trimmed);
  };

  const finishCancel = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    onCancel();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (composingRef.current || e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      finishCommit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      finishCancel();
    }
  };

  return (
    <BaseInput
      ref={inputRef}
      value={draft}
      aria-label={ariaLabel}
      placeholder={placeholder}
      onValueChange={setDraft}
      onCompositionStart={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={() => {
        composingRef.current = false;
      }}
      onKeyDown={handleKeyDown}
      onBlur={() => {
        if (!composingRef.current) finishCommit();
      }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className={cn(
        "w-full min-w-0 bg-surface text-ink rounded-xs px-1.5 py-0 text-caption font-medium outline-none ring-1 ring-accent",
        className,
      )}
    />
  );
}
