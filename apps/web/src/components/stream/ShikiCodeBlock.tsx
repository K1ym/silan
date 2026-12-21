import { memo, useMemo } from "react";
import {
  ShikiCodeBlock as UiShikiCodeBlock,
  type ShikiCodeBlockProps,
  type ShikiHighlightFn,
} from "@silan/ui/ai";
import { requestCodeHighlight } from "@/workers/shikiClient";

/** Host Shiki Web Worker adapter matching `@silan/ui/ai`'s `ShikiHighlightFn` contract. */
export const webShikiHighlighter: ShikiHighlightFn = async (code, lang, dark, options) => {
  const res = await requestCodeHighlight(code, lang, dark, Boolean(options?.streaming), options?.blockKey);
  return res ? res.lines : null;
};

export type WebShikiCodeBlockProps = ShikiCodeBlockProps & {
  isStreaming?: boolean;
  blockKey?: string;
};

/** Thin wrapper binding `@/workers/shikiClient` into `@silan/ui/ai` `ShikiCodeBlock`. */
export const ShikiCodeBlock = memo(function ShikiCodeBlock({
  streaming,
  isStreaming,
  blockKey,
  highlightCode,
  ...rest
}: WebShikiCodeBlockProps) {
  const baseHighlighter = highlightCode ?? webShikiHighlighter;
  const boundHighlighter = useMemo<ShikiHighlightFn>(
    () =>
      blockKey
        ? (code, lang, dark, opts) => baseHighlighter(code, lang, dark, { ...opts, blockKey })
        : baseHighlighter,
    [baseHighlighter, blockKey],
  );
  return (
    <UiShikiCodeBlock
      {...rest}
      streaming={streaming ?? isStreaming ?? false}
      highlightCode={boundHighlighter}
    />
  );
});
