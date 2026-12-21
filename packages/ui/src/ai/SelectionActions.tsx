import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { autoUpdate, computePosition, flip, inline, offset, shift } from "@floating-ui/dom";
import { Copy, Quotes, SilanUiIcon } from "../icons";
import { cn } from "../lib/cn";
import { copyText } from "../lib/copyText";

export type SelectionProseMeta = {
  spaceId: string | null;
  botId: string | null;
  isRole?: boolean;
  speakerName?: string;
};

export type SelectionActionContext = {
  text: string;
  meta?: SelectionProseMeta;
  dismiss: () => void;
};

export type SelectionActionsProps = {
  containerRef: RefObject<HTMLElement | null>;
  onQuoteSelection?: (quote: string, meta?: SelectionProseMeta) => void;
  onRecordMemory?: (quote: string, meta?: SelectionProseMeta) => Promise<boolean> | boolean | void;
  onCopy?: (quote: string, ok: boolean) => void;
  onNotify?: (msg: string) => void;
  extraActions?: (ctx: SelectionActionContext) => ReactNode;
  className?: string;
};

type ActiveSelection = {
  text: string;
  range: Range;
  proseEl: HTMLElement;
  meta?: SelectionProseMeta;
};

export function isValidSelectionText(raw: string): boolean {
  return raw.trim().length >= 2;
}

function readProseMeta(el: HTMLElement): SelectionProseMeta {
  return {
    spaceId: el.getAttribute("data-turn-space-id") || null,
    botId: el.getAttribute("data-turn-bot-id") || null,
    isRole: el.getAttribute("data-turn-is-role") === "true",
    speakerName: el.getAttribute("data-turn-speaker") || undefined,
  };
}

function closestProseRoot(node: Node | null, container: HTMLElement): HTMLElement | null {
  const el = node instanceof HTMLElement ? node : node?.parentElement ?? null;
  const prose = el?.closest<HTMLElement>('[data-silan-prose="true"], [data-agent-prose="true"]') ?? null;
  return prose && container.contains(prose) ? prose : null;
}

/**
 * Floating inline-prose selection toolbar powered strictly by `@floating-ui/dom`
 * (`computePosition`, `inline`, `offset`, `flip`, `shift`, `autoUpdate`).
 */
export function SelectionActions({
  containerRef,
  onQuoteSelection,
  onRecordMemory,
  onCopy,
  onNotify,
  extraActions,
  className,
}: SelectionActionsProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<ActiveSelection | null>(null);
  const [coords, setCoords] = useState<{ x: number; y: number } | null>(null);
  const posSeqRef = useRef(0);

  const dismiss = useCallback(() => {
    setSelection(null);
    setCoords(null);
  }, []);

  const syncSelection = useCallback(() => {
    const container = containerRef.current;
    if (!container || typeof window === "undefined") {
      dismiss();
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      dismiss();
      return;
    }
    const text = sel.toString().trim();
    if (!isValidSelectionText(text)) {
      dismiss();
      return;
    }
    const range = sel.getRangeAt(0);
    const startProse = closestProseRoot(range.startContainer, container);
    const endProse = closestProseRoot(range.endContainer, container);
    if (!startProse || startProse !== endProse) {
      dismiss();
      return;
    }
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      dismiss();
      return;
    }
    setSelection({ text, range: range.cloneRange(), proseEl: startProse, meta: readProseMeta(startProse) });
  }, [containerRef, dismiss]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof window === "undefined") return;
    const scheduleSync = () => window.requestAnimationFrame(syncSelection);
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !isValidSelectionText(sel.toString())) dismiss();
      else syncSelection();
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!barRef.current?.contains(e.target as Node)) dismiss();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss();
    };

    container.addEventListener("pointerup", scheduleSync);
    container.addEventListener("keyup", scheduleSync);
    container.addEventListener("scroll", dismiss, { passive: true, capture: true });
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", dismiss, { passive: true });
    return () => {
      container.removeEventListener("pointerup", scheduleSync);
      container.removeEventListener("keyup", scheduleSync);
      container.removeEventListener("scroll", dismiss, true);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", dismiss);
    };
  }, [containerRef, dismiss, syncSelection]);

  useLayoutEffect(() => {
    const barEl = barRef.current;
    if (!selection || !barEl) {
      setCoords(null);
      return;
    }
    const virtualEl = {
      getBoundingClientRect: () => selection.range.getBoundingClientRect(),
      getClientRects: () => selection.range.getClientRects(),
      contextElement: selection.proseEl,
    };
    const updatePosition = () => {
      const seq = ++posSeqRef.current;
      void computePosition(virtualEl, barEl, {
        strategy: "fixed",
        placement: "top",
        middleware: [inline(), offset(8), flip(), shift({ padding: 10 })],
      }).then(({ x, y }) => {
        if (posSeqRef.current === seq) setCoords({ x, y });
      });
    };
    return autoUpdate(virtualEl, barEl, updatePosition);
  }, [selection]);

  if (!selection) return null;

  const clearAndDismiss = () => {
    window.getSelection()?.removeAllRanges();
    dismiss();
  };

  const btnCls =
    "inline-flex h-7 items-center gap-1 rounded-control px-2.5 text-meta font-medium text-ink-2 transition-colors hover:bg-hover hover:text-ink";

  return (
    <div
      ref={barRef}
      role="toolbar"
      aria-label="选区操作"
      style={coords ? { left: `${coords.x}px`, top: `${coords.y}px` } : { left: "-9999px", top: "-9999px", opacity: 0 }}
      className={cn(
        "silan-selection-bar anim-pop-in fixed z-50 inline-flex items-center gap-0.5 rounded-row border border-line-strong bg-surface p-0.5 shadow-raised",
        className,
      )}
    >
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          const { text, meta } = selection;
          clearAndDismiss();
          onQuoteSelection?.(text, meta);
        }}
        className={btnCls}
      >
        <Quotes size={12.5} />
        <span>引用追问</span>
      </button>
      {onRecordMemory && (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const { text, meta } = selection;
            clearAndDismiss();
            void onRecordMemory(text, meta);
          }}
          className={btnCls}
        >
          <SilanUiIcon name="memory" size={13} />
          <span>记为记忆</span>
        </button>
      )}
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          const text = selection.text;
          clearAndDismiss();
          void copyText(text).then((ok) => {
            onCopy?.(text, ok);
            onNotify?.(ok ? "已复制选中内容" : "剪贴板写入不可用，请手动复制");
          });
        }}
        className={btnCls}
      >
        <Copy size={12.5} />
        <span>复制</span>
      </button>
      {extraActions?.({ text: selection.text, meta: selection.meta, dismiss: clearAndDismiss })}
    </div>
  );
}
