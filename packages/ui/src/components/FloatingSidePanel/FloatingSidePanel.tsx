import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { cn } from "../../lib/cn.ts";
import { BaseDrawer } from "../../primitives/BaseDrawer.tsx";
import { Button } from "../Button/Button.tsx";
import { Icon } from "../Icon/Icon.tsx";

export interface FloatingSidePanelProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly width?: "sm" | "md" | "lg";
  readonly children: ReactNode;
  readonly className?: string;
}

const WIDTH_CLASSES: Readonly<Record<"sm" | "md" | "lg", string>> = {
  sm: "w-[288px]",
  md: "w-[320px]",
  lg: "w-[368px]",
};

function useIsDesktopMd(): boolean {
  const [isDesktop, setIsDesktop] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
    return window.matchMedia("(min-width: 768px)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 768px)");
    const onChange = () => setIsDesktop(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return isDesktop;
}

export function FloatingSidePanel({
  open,
  onOpenChange,
  title,
  width = "md",
  children,
  className,
}: FloatingSidePanelProps) {
  const isDesktop = useIsDesktopMd();

  useEffect(() => {
    if (!isDesktop || !open || typeof window === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      e.stopPropagation();
      onOpenChange(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isDesktop, onOpenChange, open]);

  if (!isDesktop) {
    return (
      <BaseDrawer
        open={open}
        onOpenChange={onOpenChange}
        side="bottom"
        title={title}
        hideHandle
        popupClassName="w-full max-h-[82%] rounded-t-card bg-surface flex flex-col overflow-hidden outline-none"
      >
        <div className="px-4 pt-2 pb-1 flex items-center justify-between gap-2 shrink-0 select-none">
          <span className="size-8 shrink-0" aria-hidden="true" />
          <span
            aria-hidden="true"
            className="h-1 w-10 rounded-pill bg-strong"
          />
          <Button
            variant="ghost"
            size="icon"
            aria-label={`关闭${title}`}
            onClick={() => onOpenChange(false)}
          >
            <Icon name="x" size="md" />
          </Button>
        </div>
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden pb-[env(safe-area-inset-bottom)]">
          {children}
        </div>
      </BaseDrawer>
    );
  }

  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.aside
          key="floating-side-panel"
          aria-label={title}
          initial={{ opacity: 0, x: 20, scale: 0.985 }}
          animate={{ opacity: 1, x: 0, scale: 1 }}
          exit={{ opacity: 0, x: 20, scale: 0.985 }}
          transition={{ type: "spring", stiffness: 360, damping: 34, mass: 0.85 }}
          className={cn(
            "shrink-0 self-stretch ml-2 rounded-card bg-surface border border-hairline overflow-hidden flex flex-col",
            WIDTH_CLASSES[width],
            className,
          )}
          style={{ boxShadow: "var(--shadow-card)" }}
        >
          {children}
        </motion.aside>
      ) : null}
    </AnimatePresence>
  );
}
