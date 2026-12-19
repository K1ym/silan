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

function readInitialPerfMode(): PerfMode {
  if (typeof document !== "undefined") {
    const attr = document.documentElement.getAttribute("data-perf-mode");
    if (attr === "smooth" || attr === "balanced") return attr;
  }
  try {
    if (typeof window !== "undefined" && window.localStorage?.getItem("silan-perf-mode") === "smooth") {
      return "smooth";
    }
  } catch {
    /* ignore storage errors */
  }
  return "balanced";
}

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
  perfMode: readInitialPerfMode(),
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
