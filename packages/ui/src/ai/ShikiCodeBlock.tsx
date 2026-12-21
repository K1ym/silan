import { memo, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Check, Copy, Warning } from "../icons";
import { cn } from "../lib/cn";
import { copyText } from "../lib/copyText";

export interface ShikiCodeToken {
  content: string;
  color?: string;
  fontStyle?: number;
}

export interface ShikiHighlightOptions {
  streaming?: boolean;
  blockKey?: string;
}

export type ShikiHighlightFn = (
  code: string,
  lang: string,
  dark: boolean,
  options?: ShikiHighlightOptions,
) => Promise<ShikiCodeToken[][] | null>;

type CopyState = "idle" | "copied" | "failed";

const MAX_CACHE_ENTRIES = 120;
let defaultHighlighter: ShikiHighlightFn | null = null;
const cacheByHighlighter = new WeakMap<ShikiHighlightFn, Map<string, ShikiCodeToken[][]>>();

/**
 * Registers a host-provided syntax highlighter (e.g. a Shiki Web Worker adapter)
 * once at app bootstrap so `@silan/ui` stays decoupled from worker bundling.
 */
export function registerDefaultCodeHighlighter(fn: ShikiHighlightFn | null): void {
  defaultHighlighter = fn;
}

export function getDefaultCodeHighlighter(): ShikiHighlightFn | null {
  return defaultHighlighter;
}

function getCacheFor(fn: ShikiHighlightFn): Map<string, ShikiCodeToken[][]> {
  let map = cacheByHighlighter.get(fn);
  if (!map) {
    map = new Map<string, ShikiCodeToken[][]>();
    cacheByHighlighter.set(fn, map);
  }
  return map;
}

function cacheKey(code: string, lang: string, dark: boolean): string {
  return `${dark ? "d" : "l"}:${lang}:${code}`;
}

function readCached(fn: ShikiHighlightFn | null, code: string, lang: string, dark: boolean): ShikiCodeToken[][] | null {
  if (!fn) return null;
  return getCacheFor(fn).get(cacheKey(code, lang, dark)) ?? null;
}

function writeCached(fn: ShikiHighlightFn, code: string, lang: string, dark: boolean, lines: ShikiCodeToken[][]): void {
  const map = getCacheFor(fn);
  const key = cacheKey(code, lang, dark);
  if (map.size >= MAX_CACHE_ENTRIES && !map.has(key)) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, lines);
}

const darkListeners = new Set<() => void>();
let darkObserver: MutationObserver | null = null;
let cachedDark = false;

const readDocumentDark = (): boolean =>
  typeof document !== "undefined" && document.documentElement.classList.contains("dark");

function notifyDarkListeners(): void {
  const next = readDocumentDark();
  if (next === cachedDark) return;
  cachedDark = next;
  for (const fn of darkListeners) fn();
}

function subscribeDocumentDark(listener: () => void): () => void {
  if (darkListeners.size === 0) {
    cachedDark = readDocumentDark();
    if (typeof document !== "undefined" && typeof MutationObserver !== "undefined") {
      darkObserver = new MutationObserver(notifyDarkListeners);
      darkObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    }
  }
  darkListeners.add(listener);
  return () => {
    darkListeners.delete(listener);
    if (darkListeners.size === 0 && darkObserver) {
      darkObserver.disconnect();
      darkObserver = null;
    }
  };
}

function useDocumentDarkTheme(): boolean {
  return useSyncExternalStore(
    subscribeDocumentDark,
    () => (darkListeners.size > 0 ? cachedDark : readDocumentDark()),
    () => false,
  );
}

function tokenStyle(token: ShikiCodeToken): { color?: string; fontStyle?: "italic"; textDecoration?: "underline" } | undefined {
  const italic = Boolean(token.fontStyle && (token.fontStyle & 1));
  const underline = Boolean(token.fontStyle && (token.fontStyle & 4));
  if (!token.color && !italic && !underline) return undefined;
  return {
    ...(token.color ? { color: token.color } : null),
    ...(italic ? { fontStyle: "italic" as const } : null),
    ...(underline ? { textDecoration: "underline" as const } : null),
  };
}

export type ShikiCodeBlockProps = {
  code: string;
  lang?: string;
  streaming?: boolean;
  dark?: boolean;
  showLineNumbers?: boolean;
  showLineCount?: boolean;
  highlightCode?: ShikiHighlightFn;
  onNotify?: (msg: string) => void;
  className?: string;
};

/**
 * Quiet editorial code block: concentric popover radius, hairline border, zero shadow,
 * 34px header with mono language label & fixed-width copy control, and pluggable Shiki token highlighting.
 */
export const ShikiCodeBlock = memo(function ShikiCodeBlock({
  code,
  lang = "text",
  streaming = false,
  dark,
  showLineNumbers = false,
  showLineCount = false,
  highlightCode,
  onNotify,
  className,
}: ShikiCodeBlockProps) {
  const blockKey = useId();
  const docDark = useDocumentDarkTheme();
  const isDark = dark ?? docDark;
  const activeHighlighter = highlightCode ?? defaultHighlighter;
  const timerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);

  const [tokState, setTokState] = useState<{ code: string; lines: ShikiCodeToken[][] } | null>(() => {
    const cached = readCached(activeHighlighter, code, lang, isDark);
    return cached ? { code, lines: cached } : null;
  });
  const [copyState, setCopyState] = useState<CopyState>("idle");

  useEffect(() => {
    if (!activeHighlighter) {
      setTokState(null);
      return;
    }
    const cached = readCached(activeHighlighter, code, lang, isDark);
    if (cached) {
      setTokState({ code, lines: cached });
      return;
    }
    let active = true;
    void Promise.resolve(activeHighlighter(code, lang, isDark, { streaming, blockKey }))
      .then((lines) => {
        if (!active || !lines) return;
        if (!streaming) writeCached(activeHighlighter, code, lang, isDark, lines);
        setTokState({ code, lines });
      })
      .catch(() => {
        /* fall back cleanly to plain monospace render */
      });
    return () => {
      active = false;
    };
  }, [activeHighlighter, code, lang, isDark, streaming, blockKey]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) globalThis.clearTimeout(timerRef.current);
    },
    [],
  );

  const handleCopy = () => {
    void copyText(code).then((ok) => {
      if (timerRef.current !== null) globalThis.clearTimeout(timerRef.current);
      setCopyState(ok ? "copied" : "failed");
      if (!ok) onNotify?.("复制失败，请手动选中内容复制");
      timerRef.current = globalThis.setTimeout(() => {
        timerRef.current = null;
        setCopyState("idle");
      }, 1500);
    });
  };

  const canReuseTokens = Boolean(tokState && (code.startsWith(tokState.code) || streaming));
  const tail =
    tokState && code.startsWith(tokState.code) && code.length > tokState.code.length
      ? code.slice(tokState.code.length)
      : "";
  const tailLines = tail ? tail.split("\n") : [];
  const plainLines = showLineNumbers ? code.split("\n") : null;
  const lineCount = showLineCount ? (code ? code.split("\n").length : 0) : 0;

  return (
    <div className={cn("silan-code-block", className)}>
      <div className="silan-code-header">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-ink-3">{lang || "text"}</span>
          {showLineCount && lineCount > 0 && (
            <span className="shrink-0 font-mono text-micro text-ink-4 tabular-nums">{lineCount} 行</span>
          )}
        </div>
        <button
          type="button"
          aria-label="复制内容"
          onClick={handleCopy}
          className="inline-flex h-6 w-17 shrink-0 items-center justify-center gap-1 rounded-control text-meta text-ink-3 transition-colors hover:bg-hover hover:text-ink"
        >
          {copyState === "copied" ? (
            <Check size={12} weight="bold" className="text-green" />
          ) : copyState === "failed" ? (
            <Warning size={12} className="text-red" />
          ) : (
            <Copy size={12} />
          )}
          <span className={copyState === "failed" ? "text-red" : undefined}>
            {copyState === "copied" ? "已复制" : copyState === "failed" ? "复制失败" : "复制"}
          </span>
        </button>
      </div>
      <pre className="silan-code-pre">
        <code>
          {canReuseTokens && tokState ? (
            <>
              {tokState.lines.map((line, li) => (
                <span key={li} className={showLineNumbers ? "flex gap-3" : "block"}>
                  {showLineNumbers && (
                    <span aria-hidden className="w-6 shrink-0 select-none text-right text-ink-4 tabular-nums">
                      {li + 1}
                    </span>
                  )}
                  <span className={showLineNumbers ? "min-w-0 flex-1" : undefined}>
                    {line.length === 0 && !(li === tokState.lines.length - 1 && tailLines[0])
                      ? "\n"
                      : line.map((t, ti) => (
                          <span key={ti} style={tokenStyle(t)}>
                            {t.content}
                          </span>
                        ))}
                    {li === tokState.lines.length - 1 && tailLines[0] ? tailLines[0] : null}
                  </span>
                </span>
              ))}
              {tailLines.slice(1).map((line, idx) => (
                <span key={`t-${idx}`} className={showLineNumbers ? "flex gap-3" : "block"}>
                  {showLineNumbers && (
                    <span aria-hidden className="w-6 shrink-0 select-none text-right text-ink-4 tabular-nums">
                      {tokState.lines.length + idx + 1}
                    </span>
                  )}
                  <span className={showLineNumbers ? "min-w-0 flex-1" : undefined}>{line || "\n"}</span>
                </span>
              ))}
            </>
          ) : plainLines ? (
            plainLines.map((line, idx) => (
              <span key={idx} className="flex gap-3">
                <span aria-hidden className="w-6 shrink-0 select-none text-right text-ink-4 tabular-nums">
                  {idx + 1}
                </span>
                <span className="min-w-0 flex-1">{line || "\n"}</span>
              </span>
            ))
          ) : (
            code
          )}
        </code>
      </pre>
    </div>
  );
});
