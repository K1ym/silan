import { useEffect, useState, type MouseEvent } from "react";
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
 * Frameless immersive desktop drag strip + ultra-clean minimal top-right window controls.
 * Renders ONLY when running inside the Tauri desktop shell (or when `forceVisible` is set),
 * keeping regular browser viewports 100% free of redundant chrome.
 */
export function DesktopWindowControls({ forceVisible = false }: DesktopWindowControlsProps) {
  const [isTauri, setIsTauri] = useState(() => forceVisible || isTauriDesktopEnvironment());
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    setIsTauri(forceVisible || isTauriDesktopEnvironment());
  }, [forceVisible]);

  if (!isTauri) return null;

  const handleDragMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (e.detail === 2) {
      void invokeTauriWindowAction("toggleMaximize");
      setMaximized((v) => !v);
      return;
    }
    void invokeTauriWindowAction("startDragging");
  };

  return (
    <>
      {/* Invisible frameless top window-drag strip */}
      <div
        data-tauri-drag-region=""
        aria-label="桌面窗口拖拽区"
        onMouseDown={handleDragMouseDown}
        className="fixed inset-x-0 top-0 h-3 z-40 select-none"
      />

      {/* Minimal top-right window controls (—, □, ×) */}
      <div
        aria-label="桌面窗口控制"
        className="fixed top-2 right-3 z-50 inline-flex items-center gap-1 rounded-pill bg-surface/90 px-1 py-0.5 select-none"
        style={{ boxShadow: "var(--shadow-card)" }}
      >
        <button
          type="button"
          aria-label="最小化"
          title="最小化"
          onClick={() => void invokeTauriWindowAction("minimize")}
          className="size-7 rounded-pill text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
        >
          <Icon name="minus" size="sm" />
        </button>
        <button
          type="button"
          aria-label={maximized ? "还原" : "最大化"}
          title={maximized ? "还原" : "最大化"}
          onClick={() => {
            void invokeTauriWindowAction("toggleMaximize");
            setMaximized((v) => !v);
          }}
          className="size-7 rounded-pill text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
        >
          <Icon name={maximized ? "minimize" : "stop"} size="sm" />
        </button>
        <button
          type="button"
          aria-label="关闭窗口"
          title="关闭"
          onClick={() => void invokeTauriWindowAction("close")}
          className="size-7 rounded-pill text-ink-muted hover:bg-danger hover:text-solid-fg inline-flex items-center justify-center transition-colors cursor-pointer"
        >
          <Icon name="x" size="sm" />
        </button>
      </div>
    </>
  );
}
