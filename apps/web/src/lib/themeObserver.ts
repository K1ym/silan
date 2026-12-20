import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let observer: MutationObserver | null = null;
let cachedDark = false;

const readDark = (): boolean =>
  typeof document !== "undefined" && document.documentElement.classList.contains("dark");

function notify(): void {
  const next = readDark();
  if (next === cachedDark) return;
  cachedDark = next;
  for (const fn of listeners) fn();
}

export function subscribeDarkTheme(listener: () => void): () => void {
  if (listeners.size === 0) {
    cachedDark = readDark();
    if (typeof document !== "undefined" && typeof MutationObserver !== "undefined") {
      observer = new MutationObserver(notify);
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    }
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && observer) {
      observer.disconnect();
      observer = null;
    }
  };
}

export const isDarkTheme = (): boolean => (listeners.size > 0 ? cachedDark : readDark());
export const useDarkTheme = (): boolean => useSyncExternalStore(subscribeDarkTheme, isDarkTheme, () => false);
