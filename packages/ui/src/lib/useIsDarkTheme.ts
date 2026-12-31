import { useEffect, useState } from "react";

function readIsDarkTheme(): boolean {
  if (typeof document === "undefined" || !document.documentElement) return false;
  return document.documentElement.getAttribute("data-theme") === "dark";
}

export function useIsDarkTheme(): boolean {
  const [isDark, setIsDark] = useState<boolean>(readIsDarkTheme);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof document === "undefined" ||
      !document.documentElement
    ) {
      return;
    }
    setIsDark(readIsDarkTheme());
    if (typeof window.MutationObserver !== "function") return;

    const observer = new window.MutationObserver(() => {
      setIsDark(readIsDarkTheme());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);

  return isDark;
}
