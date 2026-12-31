import { useCallback, useEffect, useState } from "react";

const LAB_MODE_STORAGE_KEY = "silan:lab-mode";

export const LAB_MODE_CHANGED_EVENT = "silan:lab-mode-changed" as const;

export function getLabMode(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(LAB_MODE_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function setLabMode(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LAB_MODE_STORAGE_KEY, enabled ? "true" : "false");
  } catch {
    // Ignore storage access failures in restricted environments
  }
  window.dispatchEvent(new CustomEvent<boolean>(LAB_MODE_CHANGED_EVENT, { detail: enabled }));
}

export function useLabMode(): readonly [boolean, (enabled: boolean) => void] {
  const [enabled, setEnabled] = useState<boolean>(getLabMode);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleCustom = (ev: Event) => {
      const detail = (ev as CustomEvent<boolean | undefined>).detail;
      setEnabled(typeof detail === "boolean" ? detail : getLabMode());
    };
    const handleStorage = (ev: StorageEvent) => {
      if (ev.key === null || ev.key === LAB_MODE_STORAGE_KEY) {
        setEnabled(getLabMode());
      }
    };
    window.addEventListener(LAB_MODE_CHANGED_EVENT, handleCustom);
    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener(LAB_MODE_CHANGED_EVENT, handleCustom);
      window.removeEventListener("storage", handleStorage);
    };
  }, []);

  const update = useCallback((next: boolean) => {
    setLabMode(next);
  }, []);

  return [enabled, update] as const;
}
