import { memo } from "react";
import { usePacedText } from "@silan/ui/core";
import { useSilanReducedMotion } from "@silan/ui/motion";
import { StreamingMarkdown } from "@/components/stream/StreamingMarkdown";

/** Composes `StreamingMarkdown` + VSync `usePacedText` from `@silan/ui/core`. */
export const StreamingText = memo(function StreamingText({
  content,
  isStreaming = false,
  className,
  onSelectCitation,
}: {
  content: string;
  isStreaming?: boolean;
  className?: string;
  onSelectCitation?: (citationId: string) => void;
}) {
  const reducedMotion = useSilanReducedMotion();
  const visibleContent = usePacedText(content, isStreaming, reducedMotion);
  if (!visibleContent) return null;
  return (
    <StreamingMarkdown
      content={visibleContent}
      isStreaming={isStreaming}
      className={className}
      onSelectCitation={onSelectCitation}
    />
  );
});
