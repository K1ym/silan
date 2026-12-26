import { cjk } from "@streamdown/cjk";
import { createCodePlugin } from "@streamdown/code";
import { memo, useMemo } from "react";
import { Streamdown, type StreamdownProps } from "streamdown";
import { cn } from "../../lib/utils.ts";

const silanCodePlugin = createCodePlugin({
  themes: ["github-light", "github-dark"],
});

export interface MarkdownProps {
  children: string;
  id?: string;
  className?: string;
  isAnimating?: boolean;
  controls?: StreamdownProps["controls"];
}

function MarkdownComponent({
  children,
  id,
  className,
  isAnimating = false,
  controls,
}: MarkdownProps) {
  const plugins = useMemo(() => ({ cjk, code: silanCodePlugin }), []);

  return (
    <div
      id={id}
      data-slot="markdown"
      className={cn(
        "silan-streamdown prose-sm max-w-none break-words text-[var(--type-body-sm-size)] leading-relaxed text-foreground",
        "[&_h1]:mt-5 [&_h1]:mb-2 [&_h1]:text-lg [&_h1]:font-semibold [&_h1]:tracking-tight",
        "[&_h2]:mt-4 [&_h2]:mb-2 [&_h2]:text-base [&_h2]:font-semibold [&_h2]:tracking-tight",
        "[&_h3]:mt-3 [&_h3]:mb-1.5 [&_h3]:text-sm [&_h3]:font-semibold",
        "[&_p]:my-2.5 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0",
        "[&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5",
        "[&_li]:my-1 [&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-brand [&_blockquote]:pl-3.5 [&_blockquote]:text-muted-foreground",
        "[&_a]:text-brand-text [&_a]:underline [&_a]:underline-offset-4 hover:[&_a]:opacity-85",
        "[&_:not(pre)>code]:rounded-xs [&_:not(pre)>code]:bg-muted [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:text-[0.86em]",
        className,
      )}
    >
      <Streamdown
        plugins={plugins}
        isAnimating={isAnimating}
        controls={controls ?? { code: true, table: true }}
      >
        {children}
      </Streamdown>
    </div>
  );
}

export const Markdown = memo(MarkdownComponent);
Markdown.displayName = "Markdown";
