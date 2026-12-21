import { useCallback, useEffect, useState, type RefObject } from "react";
import type { ActiveAppView } from "@/types/domain";

const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform ?? "");

export type ViewportTier = "phone" | "tablet" | "desktop";
export type ThemeMode = "light" | "dark" | "system";

function readViewportTier(): ViewportTier {
  if (typeof window === "undefined") return "desktop";
  const w = window.innerWidth;
  if (w < 640) return "phone";
  if (w <= 960) return "tablet";
  return "desktop";
}

function readInitialThemeMode(): ThemeMode {
  if (typeof window === "undefined") return "light";
  try {
    const saved = window.localStorage?.getItem("silan-theme");
    if (saved === "light" || saved === "dark" || saved === "system") return saved;
  } catch { /* ignore */ }
  return typeof document !== "undefined" && document.documentElement.classList.contains("dark")
    ? "dark"
    : "light";
}

function resolveSystemDark(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches === true;
}

export function useViewportAndShortcuts({
  navSheetOpen,
  setNavSheetOpen,
  workbenchOpen,
  toggleWorkbench,
  extraModalOpen = false,
  commandOpen,
  setCommandOpen,
  settingsModalOpen,
  setSettingsModalOpen,
  setFocusTrigger,
  onNavigateView,
  onNewChat,
  onOpenShortcuts,
  mobileMenuBtnRef,
  railExpandBtnRef,
}: {
  navSheetOpen: boolean;
  setNavSheetOpen: (open: boolean) => void;
  workbenchOpen: boolean;
  toggleWorkbench: () => void;
  extraModalOpen?: boolean;
  commandOpen: boolean;
  setCommandOpen: (fn: (cur: boolean) => boolean) => void;
  settingsModalOpen: boolean;
  setSettingsModalOpen: (fn: (cur: boolean) => boolean) => void;
  setFocusTrigger: (fn: (n: number) => number) => void;
  onNavigateView?: (view: ActiveAppView) => void;
  onNewChat?: () => void;
  onOpenShortcuts?: () => void;
  mobileMenuBtnRef: RefObject<HTMLButtonElement | null>;
  railExpandBtnRef: RefObject<HTMLButtonElement | null>;
}) {
  const [tier, setTier] = useState<ViewportTier>(readViewportTier);
  const [themeMode, setThemeModeState] = useState<ThemeMode>(readInitialThemeMode);
  const [systemDark, setSystemDark] = useState<boolean>(resolveSystemDark);

  const dark = themeMode === "dark" || (themeMode === "system" && systemDark);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (ev: MediaQueryListEvent) => setSystemDark(ev.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => {
      const next = readViewportTier();
      setTier(next);
      if (next === "desktop") setNavSheetOpen(false);
    };
    window.addEventListener("resize", onResize, { passive: true });
    return () => window.removeEventListener("resize", onResize);
  }, [setNavSheetOpen]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    try {
      window.localStorage?.setItem("silan-theme", themeMode);
    } catch { /* ignore */ }
  }, [dark, themeMode]);

  const setThemeMode = useCallback((next: ThemeMode) => {
    const root = document.documentElement;
    root.classList.add("theme-switching");
    setThemeModeState(next);
    window.requestAnimationFrame(() => root.classList.remove("theme-switching"));
  }, []);

  const toggleDark = useCallback(() => {
    setThemeMode(dark ? "light" : "dark");
  }, [dark, setThemeMode]);

  const closeNavSheet = useCallback(() => {
    setNavSheetOpen(false);
    window.requestAnimationFrame(() => {
      const target = tier === "phone" ? mobileMenuBtnRef.current : railExpandBtnRef.current;
      target?.focus();
    });
  }, [setNavSheetOpen, tier, mobileMenuBtnRef, railExpandBtnRef]);

  const isDesktop = tier === "desktop";
  const isOverlayWorkbench = workbenchOpen && !isDesktop;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return;
      const mod = IS_MAC ? e.metaKey && !e.ctrlKey && !e.altKey : e.ctrlKey && !e.metaKey && !e.altKey;
      const modalBlocking = navSheetOpen || isOverlayWorkbench || extraModalOpen;
      const target = e.target as HTMLElement | null;
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        Boolean(target?.isContentEditable) ||
        Boolean(target?.closest?.(".cm-editor"));

      if (mod && e.key === ",") {
        e.preventDefault();
        if (!settingsModalOpen) {
          setCommandOpen(() => false);
          setNavSheetOpen(false);
        }
        setSettingsModalOpen((o) => !o);
        return;
      }

      if (mod && e.key === "/" && !isEditable && !modalBlocking && !commandOpen) {
        e.preventDefault();
        if (onOpenShortcuts) onOpenShortcuts();
        else {
          setCommandOpen(() => false);
          setNavSheetOpen(false);
          setSettingsModalOpen((o) => !o);
        }
        return;
      }

      if (mod && e.key.toLowerCase() === "k" && !modalBlocking && !settingsModalOpen) {
        e.preventDefault();
        setCommandOpen((o) => !o);
        return;
      }

      if (mod && e.shiftKey && e.key.toLowerCase() === "n" && !modalBlocking && !settingsModalOpen && !commandOpen) {
        e.preventDefault();
        onNewChat?.();
        return;
      }

      if (mod && !e.shiftKey && !modalBlocking && !settingsModalOpen && !commandOpen && onNavigateView) {
        const viewByDigit: Record<string, ActiveAppView> = {
          "1": "home",
          "2": "now",
          "3": "knowledge",
          "4": "bots",
          "5": "playbooks",
        };
        const targetView = viewByDigit[e.key];
        if (targetView) {
          e.preventDefault();
          onNavigateView(targetView);
          return;
        }
      }

      const isBackslash = e.key === "\\" || e.key === "|" || e.code === "Backslash";
      const wbShortcut = (mod && e.shiftKey && isBackslash) || (mod && !e.shiftKey && e.key === ".");
      if (wbShortcut && !extraModalOpen && !commandOpen && !settingsModalOpen && !navSheetOpen) {
        e.preventDefault();
        toggleWorkbench();
        return;
      }

      if (commandOpen || settingsModalOpen || modalBlocking) return;

      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey && !isEditable) {
        e.preventDefault();
        setFocusTrigger((n) => n + 1);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [
    commandOpen,
    settingsModalOpen,
    navSheetOpen,
    isOverlayWorkbench,
    extraModalOpen,
    setCommandOpen,
    setNavSheetOpen,
    setSettingsModalOpen,
    setFocusTrigger,
    onNavigateView,
    onNewChat,
    onOpenShortcuts,
    toggleWorkbench,
  ]);

  return {
    tier,
    isDesktop,
    isOverlayWorkbench,
    dark,
    themeMode,
    setThemeMode,
    toggleDark,
    closeNavSheet,
  };
}
