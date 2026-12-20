import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { computePosition, flip, inline, offset, shift } from "@floating-ui/dom";
import { Copy, Quotes } from "@/ui/icons";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import { copyText } from "@/lib/copyText";
import type { TurnSaveMeta } from "@/types/domain";

type ActiveSelection = { text: string; range: Range; meta?: TurnSaveMeta };

export function isValidSelectionText(raw: string): boolean {
  return raw.trim().length >= 2;
}

function readProseMeta(el: HTMLElement): TurnSaveMeta {
  return {
    spaceId: el.getAttribute("data-turn-space-id") || null,
    botId: el.getAttribute("data-turn-bot-id") || null,
    isRole: el.getAttribute("data-turn-is-role") === "true",
    speakerName: el.getAttribute("data-turn-speaker") || undefined,
  };
}

function closestAgentProse(node: Node | null, container: HTMLElement): HTMLElement | null {
  const el = node instanceof HTMLElement ? node : node?.parentElement ?? null;
  const prose = el?.closest<HTMLElement>('[data-agent-prose="true"]') ?? null;
  return prose && container.contains(prose) ? prose : null;
}

export function SelectionActions({
  containerRef, onQuoteSelection, onRecordMemory, onNotify,
}: {
  containerRef: RefObject<HTMLElement | null>;
  onQuoteSelection?: (quote: string) => void;
  onRecordMemory: (quote: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onNotify?: (msg: string) => void;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<ActiveSelection | null>(null);
  const [coords, setCoords] = useState<{ x: number; y: number } | null>(null);
  const posSeqRef = useRef(0);

  const dismiss = useCallback(() => { setSelection(null); setCoords(null); }, []);

  const syncSelection = useCallback(() => {
    const container = containerRef.current;
    if (!container || typeof window === "undefined") { dismiss(); return; }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) { dismiss(); return; }
    const text = sel.toString().trim();
    if (!isValidSelectionText(text)) { dismiss(); return; }
    const range = sel.getRangeAt(0);
    const startProse = closestAgentProse(range.startContainer, container);
    const endProse = closestAgentProse(range.endContainer, container);
    if (!startProse || startProse !== endProse) { dismiss(); return; }
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) { dismiss(); return; }
    setSelection({ text, range: range.cloneRange(), meta: readProseMeta(startProse) });
  }, [containerRef, dismiss]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const scheduleSync = () => window.requestAnimationFrame(syncSelection);
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !isValidSelectionText(sel.toString())) dismiss();
      else syncSelection();
    };
    const onPointerDown = (e: PointerEvent) => { if (!barRef.current?.contains(e.target as Node)) dismiss(); };
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") dismiss(); };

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
    if (!selection || !barRef.current) { setCoords(null); return; }
    const seq = ++posSeqRef.current;
    const virtualEl = {
      getBoundingClientRect: () => selection.range.getBoundingClientRect(),
      getClientRects: () => selection.range.getClientRects(),
    };
    void computePosition(virtualEl, barRef.current, {
      strategy: "fixed",
      placement: "top",
      middleware: [inline(), offset(8), flip(), shift({ padding: 10 })],
    }).then(({ x, y }) => { if (posSeqRef.current === seq) setCoords({ x, y }); });
  }, [selection]);

  if (!selection) return null;

  const clearAndDismiss = () => { window.getSelection()?.removeAllRanges(); dismiss(); };
  const btnCls = "inline-flex h-7 items-center gap-1 rounded-control px-2.5 text-meta font-medium text-ink-2 transition-colors hover:bg-hover hover:text-ink";

  return (
    <div
      ref={barRef}
      role="toolbar"
      aria-label="选区操作"
      style={coords ? { left: `${coords.x}px`, top: `${coords.y}px` } : { left: "-9999px", top: "-9999px", opacity: 0 }}
      className="silan-selection-bar anim-pop-in"
    >
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => { const t = selection.text; clearAndDismiss(); onQuoteSelection?.(t); }}
        className={btnCls}
      >
        <Quotes size={12.5} /><span>引用追问</span>
      </button>
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => { const { text, meta } = selection; clearAndDismiss(); void onRecordMemory(text, meta); }}
        className={btnCls}
      >
        <SilanUiIcon name="memory" size={13} /><span>记为记忆</span>
      </button>
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          const t = selection.text;
          clearAndDismiss();
          void copyText(t).then((ok) => onNotify?.(ok ? "已复制选中内容" : "剪贴板写入不可用，请手动复制"));
        }}
        className={btnCls}
      >
        <Copy size={12.5} /><span>复制</span>
      </button>
    </div>
  );
}
