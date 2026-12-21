import { isValidElement, memo, useMemo, type ReactNode } from "react";
import { Streamdown, defaultUrlTransform, type Components, type UrlTransform } from "streamdown";
import { cjk } from "@streamdown/cjk";
import { CITATION_SCHEME, transformCitationTokens } from "../lib/citationTokens";
import { cn } from "../lib/cn";
import { useSilanReducedMotion } from "../primitives/SilanMotionProvider";
import { CitationPill } from "./CitationPill";
import { ShikiCodeBlock, type ShikiHighlightFn } from "./ShikiCodeBlock";

export { CITATION_SCHEME, transformCitationTokens };

const STREAMDOWN_PLUGINS = { cjk };
const urlTransform: UrlTransform = (url, key, node) =>
  url.startsWith(CITATION_SCHEME) ? url : defaultUrlTransform(url, key, node);

function extractText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return extractText(node.props.children);
  return "";
}

export type MemoryCitationChipProps = {
  citationId: string;
  label: string;
  active?: boolean;
  onSelect?: (id: string) => void;
  className?: string;
};

export function MemoryCitationChip({
  citationId,
  label,
  active,
  onSelect,
  className,
}: MemoryCitationChipProps) {
  return (
    <CitationPill
      id={citationId}
      label={label}
      title={`记忆引用：${label}`}
      active={active}
      onSelect={onSelect}
      className={className}
    />
  );
}

export type StreamingMarkdownProps = {
  content: string;
  isStreaming?: boolean;
  className?: string;
  highlightCode?: ShikiHighlightFn;
  showLineNumbers?: boolean;
  dark?: boolean;
  onSelectCitation?: (citationId: string) => void;
  onNotify?: (msg: string) => void;
};

export const StreamingMarkdown = memo(function StreamingMarkdown({
  content,
  isStreaming = false,
  className,
  highlightCode,
  showLineNumbers = false,
  dark,
  onSelectCitation,
  onNotify,
}: StreamingMarkdownProps) {
  const reducedMotion = useSilanReducedMotion();
  const prepared = useMemo(() => transformCitationTokens(content), [content]);

  const components = useMemo<Components>(
    () => ({
      pre: ({ children }) => {
        if (isValidElement<{ className?: string; children?: ReactNode }>(children)) {
          const lang = /language-([^\s]+)/.exec(children.props.className ?? "")?.[1] ?? "text";
          return (
            <ShikiCodeBlock
              code={extractText(children.props.children).replace(/\n$/, "")}
              lang={lang}
              streaming={isStreaming}
              dark={dark}
              showLineNumbers={showLineNumbers}
              highlightCode={highlightCode}
              onNotify={onNotify}
            />
          );
        }
        return <pre className="silan-code-pre">{children}</pre>;
      },
      code: ({ children, className: codeClass }) => (
        <code className={cn("rounded-badge bg-inset px-1.5 py-0.5 font-mono text-meta text-ink", codeClass)}>
          {children}
        </code>
      ),
      a: ({ href, children }) =>
        href?.startsWith(CITATION_SCHEME) ? (
          <MemoryCitationChip
            citationId={decodeURIComponent(href.slice(CITATION_SCHEME.length))}
            label={extractText(children) || "记忆引用"}
            onSelect={onSelectCitation}
          />
        ) : (
          <a href={href} target="_blank" rel="noreferrer noopener">
            {children}
          </a>
        ),
      img: ({ src, alt }) => {
        const safeSrc = typeof src === "string" && /^https?:\/\//i.test(src.trim()) ? src.trim() : null;
        return safeSrc ? (
          <a
            href={safeSrc}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-1 rounded-badge bg-inset px-2 py-0.5 text-meta text-accent-ink underline"
          >
            {alt?.trim() ? `外链图片：${alt.trim()}（点击打开）` : "外链图片（点击打开）"}
          </a>
        ) : (
          <span className="text-meta text-ink-3">{alt?.trim() || "图片已拦截"}</span>
        );
      },
    }),
    [dark, highlightCode, isStreaming, onNotify, onSelectCitation, showLineNumbers],
  );

  return (
    <div className={cn("silan-prose", className)}>
      <Streamdown
        mode={isStreaming ? "streaming" : "static"}
        isAnimating={isStreaming}
        animated={false}
        className={cn("space-y-0 silan-streamdown", isStreaming && !reducedMotion && "silan-stream-caret")}
        plugins={STREAMDOWN_PLUGINS}
        components={components}
        urlTransform={urlTransform}
        linkSafety={{ enabled: false }}
      >
        {prepared}
      </Streamdown>
    </div>
  );
});
