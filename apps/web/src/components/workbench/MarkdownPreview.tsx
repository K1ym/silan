import { memo, startTransition, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

const MD_CHUNK_BLOCKS = 16;
const MD_BATCH_CHUNKS = 5;
const CODE_BATCH_SIZE = 160;

function renderInlineSpans(line: string, keyPrefix: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let n = 0;
  while ((match = tokenRe.exec(line)) !== null) {
    if (match.index > lastIdx) {
      parts.push(line.slice(lastIdx, match.index));
    }
    const raw = match[0];
    const k = `${keyPrefix}-${n++}`;
    if (raw.startsWith("`")) {
      parts.push(
        <code
          key={k}
          className="rounded-badge bg-inset px-1.5 py-0.5 font-mono text-meta text-ink"
        >
          {raw.slice(1, -1)}
        </code>,
      );
    } else if (raw.startsWith("**")) {
      parts.push(
        <strong key={k} className="font-semibold text-ink">
          {raw.slice(2, -2)}
        </strong>,
      );
    } else {
      parts.push(
        <em key={k} className="italic text-ink-2">
          {raw.slice(1, -1)}
        </em>,
      );
    }
    lastIdx = tokenRe.lastIndex;
  }
  if (lastIdx < line.length) {
    parts.push(line.slice(lastIdx));
  }
  return parts;
}

function parseMarkdownNodes(content: string): ReactNode[] {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const nodes: ReactNode[] = [];
  let inCodeFence = false;
  let codeLines: string[] = [];
  let listItems: string[] = [];

  const flushList = (key: string) => {
    if (listItems.length === 0) return;
    const items = listItems;
    listItems = [];
    nodes.push(
      <ul key={key} className="my-2 flex flex-col gap-1.5 pl-4 text-base leading-prose text-ink-2">
        {items.map((item, idx) => (
          <li key={`${key}-${idx}`} className="list-disc marker:text-ink-4">
            {renderInlineSpans(item, `${key}-${idx}`)}
          </li>
        ))}
      </ul>,
    );
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim().startsWith("```")) {
      flushList(`ul-${i}`);
      if (inCodeFence) {
        nodes.push(
          <pre
            key={`code-${i}`}
            className="my-2.5 overflow-x-auto rounded-popover border border-line-soft bg-canvas px-3.5 py-2.5 font-mono text-meta leading-prose text-ink"
          >
            {codeLines.join("\n")}
          </pre>,
        );
        codeLines = [];
        inCodeFence = false;
      } else {
        inCodeFence = true;
      }
      continue;
    }

    if (inCodeFence) {
      codeLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      flushList(`ul-${i}`);
      continue;
    }

    if (/^[-*_]{3,}$/.test(trimmed)) {
      flushList(`ul-${i}`);
      nodes.push(<hr key={`hr-${i}`} className="my-4 border-line-soft" />);
      continue;
    }

    const bullet = /^[-*+]\s+(.*)$/.exec(trimmed);
    if (bullet) {
      listItems.push(bullet[1]);
      continue;
    }

    flushList(`ul-${i}`);

    if (trimmed.startsWith("### ")) {
      nodes.push(
        <h3 key={`h3-${i}`} className="mt-5 mb-1.5 font-display text-read font-heading text-ink">
          {renderInlineSpans(trimmed.slice(4), `h3-${i}`)}
        </h3>,
      );
    } else if (trimmed.startsWith("## ")) {
      nodes.push(
        <h2 key={`h2-${i}`} className="mt-6 mb-2 font-display text-subhead font-heading tracking-heading text-ink">
          {renderInlineSpans(trimmed.slice(3), `h2-${i}`)}
        </h2>,
      );
    } else if (trimmed.startsWith("# ")) {
      nodes.push(
        <h1 key={`h1-${i}`} className="mb-3 font-display text-title font-title tracking-display leading-heading text-ink">
          {renderInlineSpans(trimmed.slice(2), `h1-${i}`)}
        </h1>,
      );
    } else if (trimmed.startsWith("> ")) {
      nodes.push(
        <blockquote
          key={`bq-${i}`}
          className="mat-card-inset my-2 rounded-r-row border-l-2 border-line-accent px-3 py-2 text-ui leading-prose text-ink-2"
        >
          {renderInlineSpans(trimmed.slice(2), `bq-${i}`)}
        </blockquote>,
      );
    } else {
      nodes.push(
        <p key={`p-${i}`} className="my-2 text-base leading-prose text-ink-2">
          {renderInlineSpans(trimmed, `p-${i}`)}
        </p>,
      );
    }
  }

  flushList("ul-end");
  if (inCodeFence && codeLines.length > 0) {
    nodes.push(
      <pre
        key="code-end"
        className="my-2.5 overflow-x-auto rounded-popover border border-line-soft bg-canvas px-3.5 py-2.5 font-mono text-meta leading-prose text-ink"
      >
        {codeLines.join("\n")}
      </pre>,
    );
  }
  return nodes;
}

/**
 * Pure-React Craft-grade Markdown Reader (100% safe React nodes, zero innerHTML).
 * Groups blocks into coarse `content-visibility: auto` sections + transition-deferred progressive chunks.
 */
export const MarkdownPreview = memo(function MarkdownPreview({ content }: { content: string }) {
  const chunks = useMemo(() => {
    const all = parseMarkdownNodes(content);
    const out: ReactNode[][] = [];
    for (let i = 0; i < all.length; i += MD_CHUNK_BLOCKS) {
      out.push(all.slice(i, i + MD_CHUNK_BLOCKS));
    }
    return out;
  }, [content]);
  const [visibleChunks, setVisibleChunks] = useState(MD_BATCH_CHUNKS);
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setVisibleChunks(MD_BATCH_CHUNKS);
  }, [content]);

  useEffect(() => {
    if (visibleChunks >= chunks.length || typeof IntersectionObserver === "undefined") return;
    const el = sentinelRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          startTransition(() => {
            setVisibleChunks((c) => Math.min(chunks.length, c + MD_BATCH_CHUNKS));
          });
        }
      },
      { rootMargin: "320px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visibleChunks, chunks.length]);

  const remainingBlocks = chunks
    .slice(visibleChunks)
    .reduce((sum, ch) => sum + ch.length, 0);
  return (
    <div className="px-5 py-4">
      {chunks.slice(0, visibleChunks).map((chunk, idx) => (
        <div key={idx} className="cv-section">
          {chunk}
        </div>
      ))}
      {remainingBlocks > 0 && (
        <div ref={sentinelRef} className="mt-4 flex justify-center py-2">
          <button
            type="button"
            onClick={() =>
              startTransition(() => setVisibleChunks((c) => Math.min(chunks.length, c + MD_BATCH_CHUNKS)))
            }
            className="rounded-control border border-line bg-surface px-3 py-1.5 text-meta text-ink-2 transition-colors hover:bg-hover hover:text-ink"
          >
            继续加载剩余 {remainingBlocks} 段内容
          </button>
        </div>
      )}
    </div>
  );
});

/**
 * Codex-style Line-Numbered Read-Only Code Viewer (for `.ts`, `.json`, `.css`, etc.).
 */
export const CodeFilePreview = memo(function CodeFilePreview({ content }: { content: string }) {
  const lines = useMemo(() => content.replace(/\r\n/g, "\n").split("\n"), [content]);
  const [visibleCount, setVisibleCount] = useState(CODE_BATCH_SIZE);
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setVisibleCount(CODE_BATCH_SIZE);
  }, [content]);

  useEffect(() => {
    if (visibleCount >= lines.length || typeof IntersectionObserver === "undefined") return;
    const el = sentinelRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          startTransition(() => {
            setVisibleCount((c) => Math.min(lines.length, c + CODE_BATCH_SIZE));
          });
        }
      },
      { rootMargin: "320px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visibleCount, lines.length]);

  const remaining = Math.max(0, lines.length - visibleCount);
  return (
    <div className="overflow-x-auto py-3 font-mono text-meta leading-prose">
      <table className="w-full border-collapse">
        <tbody>
          {lines.slice(0, visibleCount).map((line, idx) => (
            <tr key={idx} className="hover:bg-hover">
              <td className="w-10 select-none pr-3 pl-3 text-right align-top text-micro text-ink-4 tabular-nums">
                {idx + 1}
              </td>
              <td className="pr-4 whitespace-pre text-ink">{line || " "}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {remaining > 0 && (
        <div ref={sentinelRef} className="mt-3 flex justify-center py-2">
          <button
            type="button"
            onClick={() => setVisibleCount((c) => Math.min(lines.length, c + CODE_BATCH_SIZE))}
            className="rounded-control border border-line bg-surface px-3 py-1.5 font-sans text-meta text-ink-2 transition-colors hover:bg-hover hover:text-ink"
          >
            继续显示剩余 {remaining} 行代码
          </button>
        </div>
      )}
    </div>
  );
});
