import { useCallback, useEffect, useState } from "react";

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

export function hasTauriInternals(): boolean {
  if (typeof window === "undefined") return false;
  const win = window as TauriGlobalWindow;
  return Boolean(
    ("__TAURI_INTERNALS__" in window && win.__TAURI_INTERNALS__) ||
      ("__TAURI__" in window && win.__TAURI__),
  );
}

export function isTauriDesktopRuntime(): boolean {
  return hasTauriInternals();
}

export function isTauriDesktopEnvironment(): boolean {
  return hasTauriInternals();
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
  action: "minimize" | "toggleMaximize" | "close",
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
 * Penetrating Windows 11 Native WCO Overlay (`3 × 46×32 = 138×32px`).
 * - Zero 32px dead top forehead strip: floats flush at `(maxX, 0)` (`fixed top-0 right-0 z-[80]`)
 *   so Close enjoys an infinite top-right Fitts's Law corner target while the Left Sidebar and
 *   Single Inset Sheet run uninterrupted from `y = 0` to `100%`.
 * - Active rightmost `40px` view/right-rail header reserves `pr-[140px]` via `isTauriDesktopRuntime()`.
 */
export function DesktopWindowControls({ forceVisible = false }: DesktopWindowControlsProps) {
  const [isTauri, setIsTauri] = useState(() => forceVisible || hasTauriInternals());
  const [maximized, setMaximized] = useState(false);

  const syncMaximizedState = useCallback(() => {
    void queryTauriWindowMaximized().then((val) => {
      if (typeof val === "boolean") setMaximized(val);
    });
  }, []);

  useEffect(() => {
    const syncEnv = () => {
      const next = forceVisible || hasTauriInternals();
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

  return (
    <div
      data-testid="desktop-window-controls-bar"
      aria-label="桌面窗口控制"
      className="fixed top-0 right-0 z-[80] hidden md:flex items-stretch h-8 w-[138px] select-none pointer-events-auto"
    >
      <button
        type="button"
        aria-label="最小化"
        title="最小化"
        onClick={() => void invokeTauriWindowAction("minimize")}
        className="w-[46px] h-8 rounded-none p-0 m-0 flex items-center justify-center text-ink-secondary hover:bg-win-hover hover:text-ink transition-colors cursor-pointer"
      >
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
          <path d="M1 5.5H9" stroke="currentColor" strokeWidth="1" shapeRendering="crispEdges" />
        </svg>
      </button>

      <button
        type="button"
        aria-label={maximized ? "还原" : "最大化"}
        title={maximized ? "还原" : "最大化"}
        onClick={() => {
          setMaximized((v) => !v);
          void invokeTauriWindowAction("toggleMaximize").then(syncMaximizedState);
        }}
        className="w-[46px] h-8 rounded-none p-0 m-0 flex items-center justify-center text-ink-secondary hover:bg-win-hover hover:text-ink transition-colors cursor-pointer"
      >
        {maximized ? (
          <svg
            data-testid="win11-restore-glyph"
            width="10"
            height="10"
            viewBox="0 0 10 10"
            fill="none"
            aria-hidden="true"
          >
            <rect
              x="1.5"
              y="3.5"
              width="5"
              height="5"
              stroke="currentColor"
              strokeWidth="1"
              shapeRendering="crispEdges"
            />
            <path
              d="M3.5 3.5V1.5H8.5V6.5H6.5"
              stroke="currentColor"
              strokeWidth="1"
              shapeRendering="crispEdges"
            />
          </svg>
        ) : (
          <svg
            data-testid="win11-maximize-glyph"
            width="10"
            height="10"
            viewBox="0 0 10 10"
            fill="none"
            aria-hidden="true"
          >
            <rect
              x="1.5"
              y="1.5"
              width="7"
              height="7"
              stroke="currentColor"
              strokeWidth="1"
              shapeRendering="crispEdges"
            />
          </svg>
        )}
      </button>

      <button
        type="button"
        aria-label="关闭窗口"
        title="关闭"
        onClick={() => void invokeTauriWindowAction("close")}
        className="w-[46px] h-8 rounded-none p-0 m-0 flex items-center justify-center text-ink-secondary hover:bg-win-close hover:text-win-close-fg transition-colors cursor-pointer"
      >
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
          <path d="M1.5 1.5L8.5 8.5M8.5 1.5L1.5 8.5" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
    </div>
  );
}
