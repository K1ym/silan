import { useCallback, useEffect, useState, type MouseEvent } from "react";
import { Icon } from "@silan/ui/components";

interface TauriV2Internals {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}

interface TauriWindowHandle {
  minimize?: () => Promise<void> | void;
  toggleMaximize?: () => Promise<void> | void;
  isMaximized?: () => Promise<boolean> | boolean;
  close?: () => Promise<void> | void;
  startDragging?: () => Promise<void> | void;
}

interface TauriGlobalWindow extends Window {
  __TAURI_INTERNALS__?: TauriV2Internals;
  __TAURI__?: {
    window?: {
      getCurrentWindow?: () => TauriWindowHandle;
      appWindow?: TauriWindowHandle;
    };
  };
}

export function isTauriDesktopEnvironment(): boolean {
  if (typeof window === "undefined") return false;
  return "__TAURI_INTERNALS__" in window || "__TAURI__" in window;
}

function hasNativeTauriV2Internals(): boolean {
  if (typeof window === "undefined") return false;
  return "__TAURI_INTERNALS__" in window && Boolean((window as TauriGlobalWindow).__TAURI_INTERNALS__);
}

async function queryTauriWindowMaximized(): Promise<boolean | null> {
  if (typeof window === "undefined") return null;
  const win = window as TauriGlobalWindow;
  const handle = win.__TAURI__?.window?.getCurrentWindow?.() ?? win.__TAURI__?.window?.appWindow;
  try {
    if (handle && typeof handle.isMaximized === "function") {
      const val = await handle.isMaximized();
      return typeof val === "boolean" ? val : null;
    }
    const invoke = win.__TAURI_INTERNALS__?.invoke;
    if (typeof invoke === "function") {
      const val = await invoke("plugin:window|is_maximized", { label: "main" });
      return typeof val === "boolean" ? val : null;
    }
  } catch {
    // Ignore when mocked invoke doesn't implement is_maximized
  }
  return null;
}

async function invokeTauriWindowAction(
  action: "minimize" | "toggleMaximize" | "close" | "startDragging",
): Promise<void> {
  if (typeof window === "undefined") return;
  const win = window as TauriGlobalWindow;
  const handle = win.__TAURI__?.window?.getCurrentWindow?.() ?? win.__TAURI__?.window?.appWindow;

  try {
    if (handle && typeof handle[action] === "function") {
      await handle[action]!();
      return;
    }
    const invoke = win.__TAURI_INTERNALS__?.invoke;
    if (typeof invoke === "function") {
      const cmdMap: Readonly<Record<typeof action, string>> = {
        minimize: "plugin:window|minimize",
        toggleMaximize: "plugin:window|toggle_maximize",
        close: "plugin:window|close",
        startDragging: "plugin:window|start_dragging",
      };
      await invoke(cmdMap[action], { label: "main" });
    }
  } catch {
    // Graceful no-op in regular browser or restricted webview contexts
  }
}

export interface DesktopWindowControlsProps {
  /** Optional override for deterministic testing outside Tauri WebView. */
  readonly forceVisible?: boolean;
}

/**
 * Frameless borderless h-8 (32px) top safe-zone drag & control strip.
 * - Mounted as the top row of App.tsx's root flex-column shell (`relative z-[70] bg-studio`)
 *   above BaseDialog backdrops (`z-50`) and strictly above the workspace flex row -> 0% overlap
 *   with any sidebar, editor, or dialog button at 1440×900, 1280×800, and 960×640.
 * - Never renders on mobile viewports (`< 768px`, `hidden md:flex`) or outside Tauri.
 */
export function DesktopWindowControls({ forceVisible = false }: DesktopWindowControlsProps) {
  const [isTauri, setIsTauri] = useState(() => forceVisible || isTauriDesktopEnvironment());
  const [maximized, setMaximized] = useState(false);

  const syncMaximizedState = useCallback(() => {
    void queryTauriWindowMaximized().then((val) => {
      if (typeof val === "boolean") setMaximized(val);
    });
  }, []);

  useEffect(() => {
    const syncEnv = () => {
      const next = forceVisible || isTauriDesktopEnvironment();
      setIsTauri(next);
      if (next) syncMaximizedState();
    };
    syncEnv();
    if (typeof window === "undefined") return;
    window.addEventListener("load", syncEnv);
    window.addEventListener("hashchange", syncEnv);
    window.addEventListener("resize", syncMaximizedState);
    return () => {
      window.removeEventListener("load", syncEnv);
      window.removeEventListener("hashchange", syncEnv);
      window.removeEventListener("resize", syncMaximizedState);
    };
  }, [forceVisible, syncMaximizedState]);

  if (!isTauri) return null;

  const nativeV2Drag = hasNativeTauriV2Internals();

  const handleFallbackDragMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (e.detail === 2) {
      void invokeTauriWindowAction("toggleMaximize").then(syncMaximizedState);
      setMaximized((v) => !v);
      return;
    }
    void invokeTauriWindowAction("startDragging");
  };

  return (
    <div
      data-testid="desktop-window-controls-bar"
      className="hidden md:flex items-center justify-between h-[32px] min-h-[32px] w-full shrink-0 relative z-[70] bg-studio select-none"
    >
      {/* Left/Center frameless drag region — Tauri v2 handles [data-tauri-drag-region] natively without duplicate onMouseDown */}
      <div
        data-tauri-drag-region=""
        aria-label="桌面窗口拖拽区"
        onMouseDown={nativeV2Drag ? undefined : handleFallbackDragMouseDown}
        className="flex-1 h-full min-w-0"
      />

      {/* Flush minimal right window controls (—, □, ×) */}
      <div
        aria-label="桌面窗口控制"
        className="inline-flex items-center gap-1 pr-3 h-full shrink-0 pointer-events-auto"
      >
        <button
          type="button"
          aria-label="最小化"
          title="最小化"
          onClick={() => void invokeTauriWindowAction("minimize")}
          className="min-w-[28px] min-h-[28px] w-7 h-7 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
        >
          <Icon name="minus" size="sm" />
        </button>
        <button
          type="button"
          aria-label={maximized ? "还原" : "最大化"}
          title={maximized ? "还原" : "最大化"}
          onClick={() => {
            setMaximized((v) => !v);
            void invokeTauriWindowAction("toggleMaximize").then(syncMaximizedState);
          }}
          className="min-w-[28px] min-h-[28px] w-7 h-7 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
        >
          <Icon name={maximized ? "minimize" : "stop"} size="sm" />
        </button>
        <button
          type="button"
          aria-label="关闭窗口"
          title="关闭"
          onClick={() => void invokeTauriWindowAction("close")}
          className="min-w-[28px] min-h-[28px] w-7 h-7 rounded-sm text-ink-muted hover:bg-danger hover:text-solid-fg inline-flex items-center justify-center transition-colors cursor-pointer"
        >
          <Icon name="x" size="sm" />
        </button>
      </div>
    </div>
  );
}
