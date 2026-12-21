import type { ReactNode } from "react";
import { cn } from "../lib/cn";

const KEY_SYMBOL_MAP: Readonly<Record<string, string>> = {
  mod: "⌘",
  cmd: "⌘",
  command: "⌘",
  meta: "⌘",
  ctrl: "Ctrl",
  control: "Ctrl",
  alt: "⌥",
  option: "⌥",
  shift: "⇧",
  enter: "↵",
  return: "↵",
  esc: "Esc",
  escape: "Esc",
  space: "Space",
  tab: "Tab",
  backspace: "⌫",
  delete: "⌦",
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
};

function formatKeyToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const mapped = KEY_SYMBOL_MAP[trimmed.toLowerCase()];
  if (mapped) return mapped;
  return trimmed.length === 1 ? trimmed.toUpperCase() : trimmed;
}

function normalizeKeys(keys?: string | readonly string[]): string[] {
  if (!keys) return [];
  const list = typeof keys === "string"
    ? (keys.length > 1 && keys.includes("+") ? keys.split("+") : [keys])
    : keys;
  return list.map(formatKeyToken).filter(Boolean);
}

export type HotkeyProps = {
  keys?: string | readonly string[];
  children?: ReactNode;
  size?: "xs" | "sm";
  className?: string;
};

export type KbdProps = HotkeyProps;

const KEYCAP_BASE =
  "inline-flex shrink-0 select-none items-center justify-center rounded-badge border border-line bg-canvas font-mono font-normal leading-none text-ink-3 shadow-keycap";

/**
 * Monochrome IBM Plex Mono (weight 400) keyboard shortcut keycap chips.
 */
export function Hotkey({ keys, children, size = "sm", className }: HotkeyProps) {
  const sizeClass = size === "xs" ? "h-4.5 min-w-4.5 px-1 text-micro" : "h-5 min-w-5 px-1.5 text-micro";
  const tokens = normalizeKeys(keys);

  if (tokens.length > 0) {
    return (
      <span className={cn("inline-flex items-center gap-1", className)}>
        {tokens.map((token, idx) => (
          <kbd key={`${token}-${idx}`} className={cn(KEYCAP_BASE, sizeClass)}>
            {token}
          </kbd>
        ))}
      </span>
    );
  }

  return <kbd className={cn(KEYCAP_BASE, sizeClass, className)}>{children}</kbd>;
}

export const Kbd = Hotkey;
