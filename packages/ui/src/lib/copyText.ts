/**
 * HTTP LAN-safe clipboard helper (`<= 45 LOC` glue).
 * Falls back from `navigator.clipboard.writeText` to a hidden `textarea` + `execCommand("copy")`
 * on non-HTTPS origins (e.g. `http://10.144.144.1:4731`) and honestly reports success/failure.
 */
export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy selection copy on non-secure / permission-restricted contexts.
    }
  }
  if (typeof document === "undefined" || !document.body) return false;
  const el = document.createElement("textarea");
  el.value = text;
  el.setAttribute("readonly", "");
  el.style.position = "fixed";
  el.style.top = "-9999px";
  el.style.left = "-9999px";
  el.style.opacity = "0";
  const prevFocus = document.activeElement as HTMLElement | null;
  document.body.appendChild(el);
  el.focus();
  el.select();
  el.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = typeof document.execCommand === "function" && document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(el);
    prevFocus?.focus?.();
  }
  return ok;
}
