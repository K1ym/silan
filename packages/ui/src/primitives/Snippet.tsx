import { cn } from "../lib/cn";
import { CopyButton } from "./CopyButton";

export type SnippetProps = {
  children?: string;
  code?: string;
  symbol?: string | null;
  label?: string;
  ariaLabel?: string;
  onCopied?: (ok: boolean) => void;
  className?: string;
};

/**
 * Monochrome porcelain snippet bar with optional prefix symbol and fixed-width `CopyButton`.
 */
export function Snippet({
  children,
  code,
  symbol,
  label,
  ariaLabel = "复制片段",
  onCopied,
  className,
}: SnippetProps) {
  const text = code ?? children ?? "";

  return (
    <div
      className={cn(
        "flex min-w-0 items-center justify-between gap-2 rounded-row border border-line bg-canvas px-3 py-1.5 text-meta text-ink",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto [scrollbar-width:none]">
        {label && <span className="shrink-0 text-micro text-ink-3">{label}</span>}
        {symbol && (
          <span aria-hidden="true" className="shrink-0 select-none font-mono font-normal text-ink-4">
            {symbol}
          </span>
        )}
        <code className="min-w-0 whitespace-nowrap font-mono font-normal text-meta text-ink">{text}</code>
      </div>
      <CopyButton text={text} size="xs" ariaLabel={ariaLabel} onCopied={onCopied} />
    </div>
  );
}
