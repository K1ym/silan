import { useEffect, useRef, useState } from "react";
import { EditorState } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLineGutter, lineNumbers } from "@codemirror/view";
import { MergeView } from "@codemirror/merge";
import { Check, Copy, GitDiff } from "@/ui/icons";
import { copyText } from "@/lib/copyText";

const READONLY_THEME = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--page)", color: "var(--ink)" },
  ".cm-scroller": { overflow: "auto", fontFamily: "var(--font-mono)", fontSize: "var(--text-meta)", lineHeight: "var(--leading-prose)" },
  ".cm-content": { padding: "12px 0" },
  ".cm-line": { padding: "0 14px" },
  ".cm-gutters": { backgroundColor: "var(--canvas)", color: "var(--ink-4)", borderRight: "var(--border-hairline) solid var(--line-soft)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--hover)" },
  ".cm-changedLine": { backgroundColor: "var(--accent-tint)" },
  ".cm-deletedChunk": { backgroundColor: "var(--red-tint)" },
});

function buildReadOnlyExtensions() {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    drawSelection(),
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    READONLY_THEME,
  ];
}

export type LazyCodeDiffSurfaceProps = {
  content: string;
  originalContent?: string;
  fileName?: string;
  onNotify?: (msg: string) => void;
};

/**
 * Strictly Lazy-Loaded CodeMirror 6 Read-Only File & Diff Inspector (`@codemirror/state` + `view` + `merge`).
 * Loaded exclusively via `React.lazy(() => import("./LazyCodeDiffSurface"))` when inspecting mounted code files.
 */
export default function LazyCodeDiffSurface({
  content,
  originalContent,
  fileName,
  onNotify,
}: LazyCodeDiffSurfaceProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [diffMode, setDiffMode] = useState(Boolean(originalContent !== undefined && originalContent !== content));
  const [copied, setCopied] = useState(false);

  const hasDiff = originalContent !== undefined;
  const lineCount = content ? content.split("\n").length : 0;

  useEffect(() => {
    const parent = hostRef.current;
    if (!parent) return;

    if (diffMode && originalContent !== undefined) {
      const merge = new MergeView({
        parent,
        a: { doc: originalContent, extensions: buildReadOnlyExtensions() },
        b: { doc: content, extensions: buildReadOnlyExtensions() },
        highlightChanges: true,
        gutter: true,
        collapseUnchanged: { margin: 3, minSize: 6 },
      });
      return () => merge.destroy();
    }

    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: content,
        extensions: buildReadOnlyExtensions(),
      }),
    });
    return () => view.destroy();
  }, [content, originalContent, diffMode]);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-page">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-line-soft bg-canvas px-3.5 text-micro text-ink-3">
        <div className="flex min-w-0 items-center gap-2">
          {fileName && <span className="truncate font-mono text-ink-2">{fileName}</span>}
          <span className="font-mono tabular-nums text-ink-4">{lineCount} 行</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {hasDiff && (
            <button
              type="button"
              onClick={() => setDiffMode((v) => !v)}
              className="inline-flex h-6 items-center gap-1 rounded-control px-2 text-micro text-ink-2 transition-colors hover:bg-hover hover:text-ink"
            >
              <GitDiff size={12} />
              <span>{diffMode ? "单栏查看" : "对照差异"}</span>
            </button>
          )}
          <button
            type="button"
            aria-label="复制文件内容"
            onClick={() => {
              void copyText(content).then((ok) => {
                if (ok) {
                  setCopied(true);
                  onNotify?.("已复制文件内容");
                  window.setTimeout(() => setCopied(false), 1400);
                } else {
                  onNotify?.("当前环境无法写入剪贴板，请手动复制");
                }
              });
            }}
            className="inline-flex h-6 items-center gap-1 rounded-control px-2 text-micro text-ink-2 transition-colors hover:bg-hover hover:text-ink"
          >
            {copied ? <Check size={11.5} weight="bold" className="text-green" /> : <Copy size={11.5} />}
            <span>{copied ? "已复制" : "复制"}</span>
          </button>
        </div>
      </div>
      <div ref={hostRef} className="silan-cm-host min-h-0 flex-1 overflow-hidden" />
    </div>
  );
}
