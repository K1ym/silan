/**
 * Zustand v5 Transient UI State Store (`apps/web/src/stores/useUiStore.ts`).
 * Holds active route/space, workbench panel state, fluency mode (`data-perf-mode`), and active modal.
 */

import { create } from "zustand";
import type { ActiveAppView, WorkbenchTab } from "@/types/domain";

export type PerfMode = "balanced" | "smooth";
export type ActiveUiModal =
  | "none"
  | "command"
  | "all-spaces"
  | "create-space"
  | "create-bot"
  | "ime-pairing";

const MIN_WORKBENCH_WIDTH = 296;
const DEFAULT_WORKBENCH_WIDTH = 372;
const MAX_WORKBENCH_WIDTH = 560;

export function hydrateUiDomPreferences(
  doc: { documentElement: Pick<HTMLElement, "getAttribute" | "setAttribute" | "classList"> } | undefined =
    typeof document !== "undefined" ? document : undefined,
  win: { localStorage?: Pick<Storage, "getItem">; matchMedia?: Window["matchMedia"] } | undefined =
    typeof window !== "undefined" ? window : undefined,
): { perfMode: PerfMode; reducedMotion: boolean; dark: boolean } {
  let perfMode: PerfMode = "balanced";
  let reducedMotion = false;
  let dark = false;
  let savedTheme: string | null = null;
  try {
    const savedPerf = win?.localStorage?.getItem("silan-perf-mode");
    if (savedPerf === "smooth" || savedPerf === "balanced") {
      perfMode = savedPerf;
    } else {
      const attr = doc?.documentElement.getAttribute("data-perf-mode");
      if (attr === "smooth" || attr === "balanced") perfMode = attr;
    }
    const savedRm = win?.localStorage?.getItem("silan-reduced-motion");
    reducedMotion =
      savedRm === "true"
        ? true
        : savedRm === "false"
          ? false
          : doc?.documentElement.getAttribute("data-reduced-motion") === "true";
    savedTheme = win?.localStorage?.getItem("silan-theme") ?? null;
    const prefersDark = win?.matchMedia?.("(prefers-color-scheme: dark)").matches === true;
    dark = savedTheme === "dark" || ((!savedTheme || savedTheme === "system") && prefersDark);
  } catch {
    /* ignore storage errors */
  }
  if (doc?.documentElement) {
    doc.documentElement.setAttribute("data-perf-mode", perfMode);
    doc.documentElement.setAttribute("data-reduced-motion", String(reducedMotion));
    if (savedTheme === "dark" || savedTheme === "light" || savedTheme === "system") {
      doc.documentElement.classList.toggle("dark", dark);
    } else if (dark) {
      doc.documentElement.classList.add("dark");
    }
  }
  return { perfMode, reducedMotion, dark };
}

const initialDomPrefs = hydrateUiDomPreferences();

function applyPerfModeToDom(mode: PerfMode): void {
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-perf-mode", mode);
  }
  try {
    if (typeof window !== "undefined") {
      window.localStorage?.setItem("silan-perf-mode", mode);
    }
  } catch {
    /* ignore storage errors */
  }
}

export type UiStoreState = {
  activeView: ActiveAppView;
  activeSpaceId: string | null;
  workbenchOpen: boolean;
  workbenchTab: WorkbenchTab;
  workbenchWidth: number;
  perfMode: PerfMode;
  activeModal: ActiveUiModal;
  setActiveView: (view: ActiveAppView) => void;
  setActiveSpaceId: (spaceId: string | null) => void;
  setWorkbenchOpen: (open: boolean) => void;
  toggleWorkbench: () => void;
  setWorkbenchTab: (tab: WorkbenchTab) => void;
  setWorkbenchWidth: (width: number) => void;
  setPerfMode: (mode: PerfMode) => void;
  setActiveModal: (modal: ActiveUiModal) => void;
  resetUi: () => void;
};

export const useUiStore = create<UiStoreState>((set) => ({
  activeView: "home",
  activeSpaceId: null,
  workbenchOpen: false,
  workbenchTab: "document",
  workbenchWidth: DEFAULT_WORKBENCH_WIDTH,
  perfMode: initialDomPrefs.perfMode,
  activeModal: "none",

  setActiveView: (activeView) => set({ activeView }),
  setActiveSpaceId: (activeSpaceId) => set({ activeSpaceId }),
  setWorkbenchOpen: (workbenchOpen) => set({ workbenchOpen }),
  toggleWorkbench: () => set((s) => ({ workbenchOpen: !s.workbenchOpen })),
  setWorkbenchTab: (workbenchTab) => set({ workbenchTab }),
  setWorkbenchWidth: (width) =>
    set({
      workbenchWidth: Math.min(MAX_WORKBENCH_WIDTH, Math.max(MIN_WORKBENCH_WIDTH, Math.round(width))),
    }),
  setPerfMode: (perfMode) => {
    applyPerfModeToDom(perfMode);
    set({ perfMode });
  },
  setActiveModal: (activeModal) => set({ activeModal }),
  resetUi: () =>
    set({
      activeView: "home",
      activeSpaceId: null,
      workbenchOpen: false,
      workbenchTab: "document",
      workbenchWidth: DEFAULT_WORKBENCH_WIDTH,
      activeModal: "none",
    }),
}));
