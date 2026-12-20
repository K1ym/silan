import { memo, useEffect, useId, useRef, useState } from "react";
import { Check, Copy, Warning } from "@/ui/icons";
import { getCachedCodeHighlight, requestCodeHighlight } from "@/workers/shikiClient";
import type { ShikiTokenLines } from "@/workers/shikiWorker";
import { copyText } from "@/lib/copyText";
import { useDarkTheme } from "@/lib/themeObserver";

type CopyState = "idle" | "copied" | "failed";

/**
 * Quiet editorial Shiki code block: 10px radius, single hairline border, zero shadow,
 * 34px header with 12px mono language label (original case) & fixed-width copy button.
 */
export const ShikiCodeBlock = memo(function ShikiCodeBlock({
  code, lang, streaming, onNotify,
}: {
  code: string; lang: string; streaming: boolean; onNotify?: (msg: string) => void;
}) {
  const blockKey = useId();
  const dark = useDarkTheme();
  const timerRef = useRef<number | null>(null);
  const [tokState, setTokState] = useState<{ code: string; res: ShikiTokenLines } | null>(() => {
    const cached = getCachedCodeHighlight(code, lang, dark);
    return cached ? { code, res: cached } : null;
  });
  const [copyState, setCopyState] = useState<CopyState>("idle");

  useEffect(() => {
    let active = true;
    const cached = getCachedCodeHighlight(code, lang, dark);
    if (cached) { setTokState({ code, res: cached }); return; }
    void requestCodeHighlight(code, lang, dark, streaming, blockKey).then((res) => {
      if (active && res) setTokState({ code, res });
    });
    return () => { active = false; };
  }, [code, lang, dark, streaming, blockKey]);

  useEffect(() => () => { if (timerRef.current !== null) window.clearTimeout(timerRef.current); }, []);

  const handleCopy = () => {
    void copyText(code).then((ok) => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      setCopyState(ok ? "copied" : "failed");
      if (!ok) onNotify?.("复制失败，请手动选中代码复制");
      timerRef.current = window.setTimeout(() => { timerRef.current = null; setCopyState("idle"); }, 1500);
    });
  };

  const canReuseTokens = Boolean(tokState && (code.startsWith(tokState.code) || streaming));
  const tail = tokState && code.startsWith(tokState.code) && code.length > tokState.code.length
    ? code.slice(tokState.code.length) : "";
  const tailLines = tail ? tail.split("\n") : [];

  return (
    <div className="silan-code-block">
      <div className="silan-code-header">
        <span className="truncate font-mono text-ink-3">{lang || "text"}</span>
        <button
          type="button"
          aria-label="复制代码"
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
              {tokState.res.lines.map((line, li) => (
                <span key={li} className="block">
                  {line.length === 0 && !(li === tokState.res.lines.length - 1 && tailLines[0])
                    ? "\n"
                    : line.map((t, ti) => <span key={ti} style={t.color ? { color: t.color } : undefined}>{t.content}</span>)}
                  {li === tokState.res.lines.length - 1 && tailLines[0] ? tailLines[0] : null}
                </span>
              ))}
              {tailLines.slice(1).map((line, idx) => <span key={`t-${idx}`} className="block">{line || "\n"}</span>)}
            </>
          ) : code}
        </code>
      </pre>
    </div>
  );
});
