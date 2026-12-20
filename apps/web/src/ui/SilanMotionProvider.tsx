import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { MotionConfig } from "motion/react";
import { prefersReducedMotion } from "@/hooks/storeDefaults";
import { useUiStore } from "@/stores/useUiStore";

const ReducedMotionContext = createContext<boolean>(false);

function readReduced(perfMode: string): boolean {
  if (perfMode === "smooth") return true;
  if (typeof document !== "undefined" && document.documentElement.getAttribute("data-perf-mode") === "smooth") return true;
  return prefersReducedMotion();
}

/** Unifies `<MotionConfig>`, `data-reduced-motion`, `data-perf-mode="smooth"`, and OS media query. */
export function SilanMotionProvider({ children }: { children: ReactNode }) {
  const perfMode = useUiStore((s) => s.perfMode);
  const [reduced, setReduced] = useState<boolean>(() => readReduced(perfMode));

  useEffect(() => {
    const sync = () => setReduced(readReduced(useUiStore.getState().perfMode));
    sync();
    const mq = typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    mq?.addEventListener?.("change", sync);
    let obs: MutationObserver | null = null;
    if (typeof document !== "undefined" && typeof MutationObserver !== "undefined") {
      obs = new MutationObserver(sync);
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-reduced-motion", "data-perf-mode"] });
    }
    const onStorage = (e: StorageEvent) => {
      if (e.key === "silan-reduced-motion" || e.key === "silan-perf-mode") sync();
    };
    const win = typeof window !== "undefined" ? window : null;
    win?.addEventListener?.("storage", onStorage);
    win?.addEventListener?.("silan-motion-pref-changed", sync);
    return () => {
      mq?.removeEventListener?.("change", sync);
      obs?.disconnect();
      win?.removeEventListener?.("storage", onStorage);
      win?.removeEventListener?.("silan-motion-pref-changed", sync);
    };
  }, [perfMode]);

  return (
    <ReducedMotionContext.Provider value={reduced}>
      <MotionConfig reducedMotion={reduced ? "always" : "user"}>{children}</MotionConfig>
    </ReducedMotionContext.Provider>
  );
}

export function useSilanReducedMotion(): boolean {
  return useContext(ReducedMotionContext);
}
