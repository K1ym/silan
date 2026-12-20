import { isValidElement, memo, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { Streamdown, defaultUrlTransform, type Components, type UrlTransform } from "streamdown";
import { cjk } from "@streamdown/cjk";
import { Check, Copy } from "@/ui/icons";
import { useSilanReducedMotion } from "@/ui/SilanMotionProvider";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import { getCachedCodeHighlight, requestCodeHighlight } from "@/workers/shikiClient";
import type { ShikiTokenLines } from "@/workers/shikiWorker";
import { CITATION_SCHEME, transformCitationTokens } from "@/lib/citationTokens";
import { copyText } from "@/lib/copyText";
import { useDarkTheme } from "@/lib/themeObserver";
import { cn } from "@/lib/cn";

export { transformCitationTokens };
const STREAMDOWN_PLUGINS = { cjk };
const urlTransform: UrlTransform = (url, key, node) =>
  url.startsWith(CITATION_SCHEME) ? url : defaultUrlTransform(url, key, node);

function extractText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return extractText(node.props.children);
  return "";
}

export function MemoryCitationChip({ citationId, label, onSelect }: { citationId: string; label: string; onSelect?: (id: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onSelect?.(citationId)}
      title={`记忆引用：${label}`}
      className="mx-0.5 inline-flex items-center gap-1 rounded-badge bg-accent-tint px-1.5 py-0.5 align-baseline text-meta text-accent-ink transition-opacity hover:opacity-85"
    >
      <SilanUiIcon name="citation" size={11.5} />
      <span className="max-w-[160px] truncate">{label}</span>
    </button>
  );
}

const ShikiCodeBlock = memo(function ShikiCodeBlock({ code, lang, streaming }: { code: string; lang: string; streaming: boolean }) {
  const blockKey = useId();
  const dark = useDarkTheme();
  const [tokState, setTokState] = useState<{ code: string; res: ShikiTokenLines } | null>(() => {
    const cached = getCachedCodeHighlight(code, lang, dark);
    return cached ? { code, res: cached } : null;
  });
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    const cached = getCachedCodeHighlight(code, lang, dark);
    if (cached) { setTokState({ code, res: cached }); return; }
    void requestCodeHighlight(code, lang, dark, streaming, blockKey).then((res) => {
      if (active && res) setTokState({ code, res });
    });
    return () => { active = false; };
  }, [code, lang, dark, streaming, blockKey]);

  const canReuseTokens = Boolean(tokState && (code.startsWith(tokState.code) || streaming));
  const tail = tokState && code.startsWith(tokState.code) && code.length > tokState.code.length ? code.slice(tokState.code.length) : "";
  const tailLines = tail ? tail.split("\n") : [];

  return (
    <div className="silan-code-block">
      <div className="flex items-center justify-between border-b border-line-soft px-3 py-1.5 text-micro text-ink-3">
        <span className="font-mono uppercase">{lang || "text"}</span>
        <button
          type="button"
          aria-label="复制内容"
          onClick={() => {
            void copyText(code).then((ok) => {
              if (!ok) return;
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1400);
            });
          }}
          className="inline-flex items-center gap-1 rounded-control px-1.5 py-0.5 text-micro text-ink-3 transition-colors hover:bg-hover hover:text-ink"
        >
          {copied ? <Check size={11.5} weight="bold" className="text-green" /> : <Copy size={11.5} />}
          <span>{copied ? "已复制" : "复制"}</span>
        </button>
      </div>
      <pre className="silan-code-pre">
        <code>
          {canReuseTokens && tokState ? (
            <>
              {tokState.res.lines.map((line, li) => (
                <span key={li} className="block">
                  {line.length === 0 && !(li === tokState.res.lines.length - 1 && tailLines[0]) ? "\n" : line.map((t, ti) => <span key={ti} style={t.color ? { color: t.color } : undefined}>{t.content}</span>)}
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

export const StreamingMarkdown = memo(function StreamingMarkdown({
  content, isStreaming = false, className, onSelectCitation,
}: {
  content: string; isStreaming?: boolean; className?: string; onSelectCitation?: (citationId: string) => void;
}) {
  const reducedMotion = useSilanReducedMotion();
  const prepared = useMemo(() => transformCitationTokens(content), [content]);
  const components = useMemo<Components>(
    () => ({
      pre: ({ children }) => {
        if (isValidElement<{ className?: string; children?: ReactNode }>(children)) {
          const lang = /language-([^\s]+)/.exec(children.props.className ?? "")?.[1] ?? "text";
          return <ShikiCodeBlock code={extractText(children.props.children).replace(/\n$/, "")} lang={lang} streaming={isStreaming} />;
        }
        return <pre className="silan-code-pre">{children}</pre>;
      },
      code: ({ children, className: codeClass }) => (
        <code className={cn("rounded-badge bg-inset px-1.5 py-0.5 font-mono text-meta text-ink", codeClass)}>{children}</code>
      ),
      a: ({ href, children }) =>
        href?.startsWith(CITATION_SCHEME) ? (
          <MemoryCitationChip citationId={decodeURIComponent(href.slice(CITATION_SCHEME.length))} label={extractText(children) || "记忆引用"} onSelect={onSelectCitation} />
        ) : (
          <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>
        ),
      img: ({ src, alt }) => {
        const safeSrc = typeof src === "string" && /^https?:\/\//i.test(src.trim()) ? src.trim() : null;
        return safeSrc ? (
          <a href={safeSrc} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 rounded-badge bg-inset px-2 py-0.5 text-meta text-accent-ink underline">
            {alt?.trim() ? `外链图片：${alt.trim()}（点击打开）` : "外链图片（点击打开）"}
          </a>
        ) : (
          <span className="text-meta text-ink-3">{alt?.trim() || "图片已拦截"}</span>
        );
      },
    }),
    [isStreaming, onSelectCitation],
  );

  return (
    <div className={cn("silan-prose", className)}>
      <Streamdown mode={isStreaming ? "streaming" : "static"} isAnimating={isStreaming} animated={false} caret={!reducedMotion && isStreaming ? "block" : undefined} plugins={STREAMDOWN_PLUGINS} components={components} urlTransform={urlTransform} linkSafety={{ enabled: false }}>
        {prepared}
      </Streamdown>
    </div>
  );
});
