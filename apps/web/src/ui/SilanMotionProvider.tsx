import type { ReactNode } from "react";
import { SilanMotionProvider as UiMotionProvider, useSilanReducedMotion } from "@silan/ui/motion";
import { useUiStore } from "@/stores/useUiStore";

/** Thin app-store bridge feeding `useUiStore.perfMode` into pure `@silan/ui/motion`. */
export function SilanMotionProvider({ children }: { children: ReactNode }) {
  const perfMode = useUiStore((s) => s.perfMode);
  return <UiMotionProvider perfMode={perfMode}>{children}</UiMotionProvider>;
}

export { useSilanReducedMotion };
