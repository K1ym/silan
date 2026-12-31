import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export interface RightRailPortalTabItem {
  readonly id: string;
  readonly label: string;
  readonly count?: number;
}

export interface RightRailPortalRegistration {
  readonly items: readonly RightRailPortalTabItem[];
  readonly activeId: string;
  readonly onSelect: (id: string) => void;
  readonly suppressSpaceTab?: boolean;
}

const RightRailHostContext = createContext<HTMLDivElement | null>(null);
const RightRailTabsSetterContext = createContext<
  ((reg: RightRailPortalRegistration | null) => void) | null
>(null);

export const RightRailHostProvider = RightRailHostContext.Provider;
export const RightRailTabsRegistryProvider = RightRailTabsSetterContext.Provider;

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

export function useIsRightRailPortaled(): boolean {
  const host = useContext(RightRailHostContext);
  const isDesktop = useIsDesktopMd();
  return Boolean(isDesktop && host);
}

export function useRegisterRightRailTabs(
  registration: RightRailPortalRegistration | null,
): void {
  const setter = useContext(RightRailTabsSetterContext);
  useEffect(() => {
    if (!setter) return;
    setter(registration);
    return () => setter(null);
  }, [registration, setter]);
}

/**
 * Portals a desktop detached right panel into the 3rd column of the app shell
 * (>= 768px, including 960×640 desktop windows) so the center stage always stays
 * strictly centered relative to the active work sheet (Note / Canvas / Today).
 * On mobile (< 768px), renders inline so Base UI Drawer portals itself.
 */
export function RightRailPortal({ children }: { readonly children: ReactNode }) {
  const host = useContext(RightRailHostContext);
  const isDesktop = useIsDesktopMd();

  if (isDesktop && host) {
    return createPortal(children, host);
  }
  return <>{children}</>;
}
