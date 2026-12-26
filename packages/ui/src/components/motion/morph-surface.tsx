import { Sparkles, X } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { prefersReducedMotion } from "../../foundation/index.ts";
import { cn } from "../../lib/utils.ts";

/**
 * Adapted from SmoothUI MorphSurface (MIT, educlopez/smoothui) to Silan's cool mineral tokens
 * and dual-track reduced-motion contract.
 */
export interface MorphSurfaceProps {
  triggerLabel?: string;
  title?: string;
  placeholder?: string;
  submitLabel?: string;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  onSubmit?: (value: string) => void;
  className?: string;
  children?: ReactNode;
}

export function MorphSurface({
  triggerLabel = "快速记录",
  title = "快速记一笔",
  placeholder = "写下一条想法、待办或交给 Silan 的指令……",
  submitLabel = "记录",
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  onSubmit,
  className,
  children,
}: MorphSurfaceProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isOpen = controlledOpen !== undefined ? controlledOpen : uncontrolledOpen;
  const [draft, setDraft] = useState("");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const reduced = prefersReducedMotion();

  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && containerRef.current && !containerRef.current.contains(target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    const id = window.setTimeout(() => textareaRef.current?.focus(), 40);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.clearTimeout(id);
    };
  }, [isOpen]);

  const handleSubmit = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    onSubmit?.(trimmed);
    setDraft("");
    setOpen(false);
  };

  return (
    <div ref={containerRef} data-slot="morph-surface" className={cn("relative inline-flex", className)}>
      <motion.div
        layout={!reduced}
        transition={
          reduced
            ? { duration: 0 }
            : { type: "spring", stiffness: 420, damping: 34, mass: 0.7 }
        }
        className={cn(
          "overflow-hidden border border-border bg-card text-card-foreground shadow-md",
          isOpen ? "w-[360px] rounded-2xl" : "rounded-full",
        )}
      >
        {!isOpen ? (
          <button
            key="closed"
            type="button"
            onClick={() => setOpen(true)}
            className="inline-flex h-10 cursor-pointer items-center gap-2 px-4 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            <Sparkles className="size-4 text-brand" />
            <span>{triggerLabel}</span>
          </button>
        ) : (
          <div
            key="open"
            className="flex flex-col p-3.5"
          >
            <div className="mb-2 flex items-center justify-between">
              <div className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <Sparkles className="size-3.5 text-brand" />
                <span>{title}</span>
              </div>
              <button
                type="button"
                aria-label="关闭快速记录"
                onClick={() => setOpen(false)}
                className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            </div>
            {children ?? (
              <>
                <textarea
                  ref={textareaRef}
                  rows={3}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      handleSubmit();
                    }
                  }}
                  placeholder={placeholder}
                  className="w-full resize-none rounded-lg border border-border bg-muted/45 px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70 focus:border-ring focus:outline-none"
                />
                <div className="mt-2.5 flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">⌘↵ 发送</span>
                  <button
                    type="button"
                    disabled={!draft.trim()}
                    onClick={handleSubmit}
                    className="inline-flex h-7 cursor-pointer items-center rounded-md bg-brand px-3 text-xs font-medium text-brand-foreground transition-opacity hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {submitLabel}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </motion.div>
    </div>
  );
}
