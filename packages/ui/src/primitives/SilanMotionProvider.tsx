import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { MotionConfig } from "motion/react";
import type { PerfMode } from "../lib/types.ts";

const ReducedMotionContext = createContext<boolean>(false);

export function prefersReducedMotion(): boolean {
  if (typeof document !== "undefined" && document.documentElement.getAttribute("data-reduced-motion") === "true") return true;
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

function readReduced(perfMode?: PerfMode, reducedMotion: boolean | "auto" = "auto"): boolean {
  if (typeof reducedMotion === "boolean") return reducedMotion;
  if (perfMode === "smooth") return true;
  if (typeof document !== "undefined" && document.documentElement.getAttribute("data-perf-mode") === "smooth") return true;
  return prefersReducedMotion();
}

export type SilanMotionProviderProps = { children: ReactNode; perfMode?: PerfMode; reducedMotion?: boolean | "auto" };

/** Unifies `<MotionConfig>`, `data-reduced-motion`, `data-perf-mode="smooth"`, and OS media query. */
export function SilanMotionProvider({ children, perfMode, reducedMotion = "auto" }: SilanMotionProviderProps) {
  const [reduced, setReduced] = useState<boolean>(() => readReduced(perfMode, reducedMotion));

  useEffect(() => {
    const sync = () => setReduced(readReduced(perfMode, reducedMotion));
    sync();
    const mq = typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    mq?.addEventListener?.("change", sync);
    let obs: MutationObserver | null = null;
    if (typeof document !== "undefined" && typeof MutationObserver !== "undefined") {
      obs = new MutationObserver(sync);
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-reduced-motion", "data-perf-mode"] });
    }
    const onStorage = (e: StorageEvent) => { if (e.key === "silan-reduced-motion" || e.key === "silan-perf-mode") sync(); };
    const win = typeof window !== "undefined" ? window : null;
    win?.addEventListener?.("storage", onStorage);
    win?.addEventListener?.("silan-motion-pref-changed", sync);
    return () => {
      mq?.removeEventListener?.("change", sync);
      obs?.disconnect();
      win?.removeEventListener?.("storage", onStorage);
      win?.removeEventListener?.("silan-motion-pref-changed", sync);
    };
  }, [perfMode, reducedMotion]);

  const effective = typeof reducedMotion === "boolean" ? reducedMotion : perfMode === "smooth" ? true : reduced;
  return (
    <ReducedMotionContext.Provider value={effective}>
      <MotionConfig reducedMotion={effective ? "always" : "user"}>{children}</MotionConfig>
    </ReducedMotionContext.Provider>
  );
}

export function useSilanReducedMotion(): boolean { return useContext(ReducedMotionContext); }
