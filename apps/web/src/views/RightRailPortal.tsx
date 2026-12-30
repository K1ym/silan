import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

const RightRailHostContext = createContext<HTMLDivElement | null>(null);

export const RightRailHostProvider = RightRailHostContext.Provider;

function useIsDesktopLg(): boolean {
  const [isDesktop, setIsDesktop] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
    return window.matchMedia("(min-width: 1024px)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 1024px)");
    const onChange = () => setIsDesktop(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return isDesktop;
}

/**
 * Portals a desktop detached right panel into the 3rd column of the app shell
 * so the center stage (and Silan PromptBar / Dynamic Island) always stay
 * strictly centered relative to the active work sheet (Note / Canvas / Today).
 * On mobile/tablet (< 1024px), renders inline so Base UI Drawer portals itself.
 */
export function RightRailPortal({ children }: { readonly children: ReactNode }) {
  const host = useContext(RightRailHostContext);
  const isDesktop = useIsDesktopLg();

  if (isDesktop && host) {
    return createPortal(children, host);
  }
  return <>{children}</>;
}
