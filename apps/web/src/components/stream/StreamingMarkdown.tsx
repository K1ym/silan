import { memo } from "react";
import {
  CITATION_SCHEME,
  MemoryCitationChip,
  StreamingMarkdown as UiStreamingMarkdown,
  transformCitationTokens,
  type MemoryCitationChipProps,
  type StreamingMarkdownProps,
} from "@silan/ui/ai";
import { webShikiHighlighter } from "@/components/stream/ShikiCodeBlock";

export {
  CITATION_SCHEME,
  MemoryCitationChip,
  transformCitationTokens,
  type MemoryCitationChipProps,
  type StreamingMarkdownProps,
};

/** Thin wrapper wiring the web Shiki Web Worker highlighter into `@silan/ui/ai` `StreamingMarkdown`. */
export const StreamingMarkdown = memo(function StreamingMarkdown({
  highlightCode = webShikiHighlighter,
  ...props
}: StreamingMarkdownProps) {
  return <UiStreamingMarkdown {...props} highlightCode={highlightCode} />;
});
