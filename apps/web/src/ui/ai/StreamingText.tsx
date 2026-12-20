import { memo } from "react";
import { StreamingMarkdown } from "@/components/stream/StreamingMarkdown";
import { usePacedText } from "@/lib/streamPacing";
import { useSilanReducedMotion } from "@/ui/SilanMotionProvider";

/**
 * Composes `StreamingMarkdown` + native VSync `usePacedText` + unified reduced-motion.
 * Behavioral reference to Beautiful UI `StreamingText`, strictly using Silan tokens.
 */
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
