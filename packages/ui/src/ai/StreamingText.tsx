import { memo } from "react";
import { usePacedText } from "../lib/streamPacing";
import { useSilanReducedMotion } from "../primitives/SilanMotionProvider";
import type { ShikiHighlightFn } from "./ShikiCodeBlock";
import { StreamingMarkdown } from "./StreamingMarkdown";

export type StreamingTextProps = {
  content: string;
  isStreaming?: boolean;
  className?: string;
  highlightCode?: ShikiHighlightFn;
  showLineNumbers?: boolean;
  dark?: boolean;
  onSelectCitation?: (citationId: string) => void;
  onNotify?: (msg: string) => void;
};

/** Composes VSync-paced `usePacedText` + reduced-motion policy + `StreamingMarkdown`. */
export const StreamingText = memo(function StreamingText({
  content,
  isStreaming = false,
  className,
  highlightCode,
  showLineNumbers,
  dark,
  onSelectCitation,
  onNotify,
}: StreamingTextProps) {
  const reducedMotion = useSilanReducedMotion();
  const visibleContent = usePacedText(content, isStreaming, reducedMotion);
  if (!visibleContent) return null;
  return (
    <StreamingMarkdown
      content={visibleContent}
      isStreaming={isStreaming}
      className={className}
      highlightCode={highlightCode}
      showLineNumbers={showLineNumbers}
      dark={dark}
      onSelectCitation={onSelectCitation}
      onNotify={onNotify}
    />
  );
});
