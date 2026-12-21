import { useState, type KeyboardEvent } from "react";
import { Keyboard, X } from "../icons";
import { cn } from "../lib/cn";
import { Hotkey } from "./Hotkey";

export interface HotkeyInputProps {
  value: readonly string[];
  onChange: (keys: string[]) => void;
  placeholder?: string;
  recordingHint?: string;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}

const MODIFIER_KEYS = new Set([
  "Meta",
  "Control",
  "Alt",
  "Shift",
  "AltGraph",
  "CapsLock",
  "OS",
]);

const SPECIAL_KEY_MAP: Readonly<Record<string, string>> = {
  " ": "Space",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Enter: "Enter",
  Escape: "Esc",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Delete",
};

function collectModifiers(event: KeyboardEvent<HTMLElement>): string[] {
  const mods: string[] = [];
  if (event.metaKey) mods.push("Meta");
  if (event.ctrlKey) mods.push("Ctrl");
  if (event.altKey) mods.push("Alt");
  if (event.shiftKey) mods.push("Shift");
  return mods;
}

function resolvePrimaryKey(event: KeyboardEvent<HTMLElement>): string | null {
  if (MODIFIER_KEYS.has(event.key) || event.key === "Unidentified" || event.key === "Dead") {
    return null;
  }
  const special = SPECIAL_KEY_MAP[event.key];
  if (special) return special;
  if (/^Key[A-Z]$/.test(event.code)) {
    return event.code.slice(3);
  }
  if (/^Digit[0-9]$/.test(event.code)) {
    return event.code.slice(5);
  }
  if (/^F([1-9]|1[0-2])$/i.test(event.key)) {
    return event.key.toUpperCase();
  }
  if (event.key.length === 1) {
    return event.key.toUpperCase();
  }
  return event.key;
}

/**
 * Interactive Silan keyboard shortcut recorder.
 * Click or focus to enter recording mode, captures modifier + key combos cleanly
 * across macOS/Windows/Linux, cancels on Escape, clears on Backspace or reset button,
 * and renders recorded shortcuts using monochrome `<Hotkey />` keycaps.
 */
export function HotkeyInput({
  value,
  onChange,
  placeholder = "点击设置快捷键",
  recordingHint = "请按下快捷键…",
  disabled = false,
  ariaLabel = "快捷键录入",
  className,
}: HotkeyInputProps) {
  const [recording, setRecording] = useState(false);
  const [pendingModifiers, setPendingModifiers] = useState<string[]>([]);

  const startRecording = () => {
    if (disabled) return;
    setRecording(true);
    setPendingModifiers([]);
  };

  const stopRecording = () => {
    setRecording(false);
    setPendingModifiers([]);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || !recording || event.nativeEvent.isComposing || event.key === "Process") {
      return;
    }

    const modifiers = collectModifiers(event);
    const hasModifiers = modifiers.length > 0;

    if (event.key === "Tab" && !hasModifiers) {
      stopRecording();
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    if (event.key === "Escape" && !hasModifiers) {
      stopRecording();
      return;
    }

    if ((event.key === "Backspace" || event.key === "Delete") && !hasModifiers) {
      onChange([]);
      stopRecording();
      return;
    }

    if (MODIFIER_KEYS.has(event.key)) {
      setPendingModifiers(modifiers);
      return;
    }

    const primaryKey = resolvePrimaryKey(event);
    if (!primaryKey) return;

    onChange([...modifiers, primaryKey]);
    stopRecording();
  };

  const handleKeyUp = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!recording) return;
    setPendingModifiers(collectModifiers(event));
  };

  const handleClear = () => {
    if (disabled) return;
    onChange([]);
    stopRecording();
  };

  return (
    <div
      data-silan-control="hotkey-input"
      data-recording={recording || undefined}
      className={cn(
        "inline-flex h-8.5 w-full items-center gap-1.5 rounded-control border px-2.5 transition-colors duration-fast max-sm:min-h-10",
        recording
          ? "border-line-accent bg-accent-tint ring-2 ring-ring-accent"
          : "border-line bg-field hover:border-line-strong",
        disabled && "pointer-events-none opacity-50",
        className,
      )}
    >
      <button
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-pressed={recording}
        onClick={startRecording}
        onFocus={startRecording}
        onBlur={stopRecording}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none disabled:cursor-not-allowed"
      >
        <Keyboard
          size={14}
          aria-hidden="true"
          className={cn(
            "shrink-0 transition-colors duration-fast",
            recording ? "text-accent-ink" : "text-ink-3",
          )}
        />

        {recording ? (
          pendingModifiers.length > 0 ? (
            <span className="inline-flex items-center gap-1.5">
              <Hotkey keys={pendingModifiers} size="xs" />
              <span className="text-meta text-accent-ink">+ …</span>
            </span>
          ) : (
            <span className="truncate text-ui text-accent-ink">{recordingHint}</span>
          )
        ) : value.length > 0 ? (
          <Hotkey keys={value} size="sm" />
        ) : (
          <span className="truncate text-ui text-ink-3">{placeholder}</span>
        )}
      </button>

      {value.length > 0 && !disabled && (
        <button
          type="button"
          aria-label="清除快捷键"
          onMouseDown={(event) => event.preventDefault()}
          onClick={handleClear}
          className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors duration-fast hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-accent"
        >
          <X size={11.5} />
        </button>
      )}
    </div>
  );
}
