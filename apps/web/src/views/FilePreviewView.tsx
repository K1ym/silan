import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Badge,
  Button,
  ErrorBanner,
  Icon,
  SegmentedControl,
  Tooltip,
} from "@silan/ui/components";
import type { ReadFileView } from "../transport/api.ts";
import { useRightRailShellChrome } from "./RightRailPortal.tsx";

export type FilePreviewMode = "rendered" | "source";

export interface FilePreviewViewProps {
  readonly file: ReadFileView | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly spaceName?: string;
  readonly onBack: () => void;
  readonly onRetry?: () => void;
  readonly onCreateAnnotationNote: (file: ReadFileView) => void;
  readonly onAskSilanAboutFile: (file: ReadFileView) => void;
}

function isMarkdownPath(filePath: string): boolean {
  return /\.(?:md|markdown|mdx)$/i.test(filePath.trim());
}

const INLINE_TOKEN_RX =
  /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|\*[^*\n]+\*|_[^_\n]+_|~~[^~]+~~|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\[\[([^\]|]+)(?:\|([^\]]+))?\]\])/g;

function renderInlineMarkdown(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIdx = 0;
  let keyIdx = 0;

  for (const match of text.matchAll(INLINE_TOKEN_RX)) {
    const start = match.index ?? 0;
    if (start > lastIdx) {
      nodes.push(text.slice(lastIdx, start));
    }
    const token = match[0] ?? "";
    const key = `inl_${keyIdx++}`;
    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (
      (token.startsWith("**") && token.endsWith("**")) ||
      (token.startsWith("__") && token.endsWith("__"))
    ) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("~~") && token.endsWith("~~")) {
      nodes.push(<del key={key}>{token.slice(2, -2)}</del>);
    } else if (
      (token.startsWith("*") && token.endsWith("*")) ||
      (token.startsWith("_") && token.endsWith("_"))
    ) {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else if (match[2] && match[3]) {
      nodes.push(
        <a key={key} href={match[3]} target="_blank" rel="noopener noreferrer">
          {match[2]}
        </a>,
      );
    } else if (match[4]) {
      nodes.push(
        <span key={key} className="text-accent-text font-medium">
          {(match[5] || match[4]).trim()}
        </span>,
      );
    } else {
      nodes.push(token);
    }
    lastIdx = start + token.length;
  }

  if (lastIdx < text.length) {
    nodes.push(text.slice(lastIdx));
  }
  return nodes;
}

function parseTableCells(row: string): string[] {
  return row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function EditorialMarkdownBody({ markdown }: { readonly markdown: string }) {
  const elements = useMemo<ReactNode[]>(() => {
    const lines = markdown.replace(/\r\n/g, "\n").split("\n");
    const out: ReactNode[] = [];
    let i = 0;

    // Optional YAML frontmatter stripping for .md / .mdx files
    if (lines[0]?.trim() === "---") {
      let endFm = 1;
      while (endFm < lines.length && lines[endFm]?.trim() !== "---") endFm += 1;
      if (endFm < lines.length) i = endFm + 1;
    }

    while (i < lines.length) {
      const raw = lines[i] ?? "";
      const trimmed = raw.trim();
      if (!trimmed) {
        i += 1;
        continue;
      }

      if (trimmed.startsWith("```")) {
        const lang = trimmed.slice(3).trim();
        const codeLines: string[] = [];
        i += 1;
        while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
          codeLines.push(lines[i] ?? "");
          i += 1;
        }
        if (i < lines.length) i += 1;
        out.push(
          <pre key={`code_${i}`} data-lang={lang || undefined}>
            <code>{codeLines.join("\n")}</code>
          </pre>,
        );
        continue;
      }

      const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
      if (headingMatch) {
        const level = headingMatch[1]!.length;
        const content = renderInlineMarkdown(headingMatch[2]!.trim());
        const key = `h_${i}`;
        if (level === 1) out.push(<h1 key={key}>{content}</h1>);
        else if (level === 2) out.push(<h2 key={key}>{content}</h2>);
        else if (level === 3) out.push(<h3 key={key}>{content}</h3>);
        else out.push(<h4 key={key}>{content}</h4>);
        i += 1;
        continue;
      }

      if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
        out.push(<hr key={`hr_${i}`} />);
        i += 1;
        continue;
      }

      if (
        trimmed.startsWith("|") &&
        i + 1 < lines.length &&
        /^\|?[\s:-]+\|[\s|:-]*$/.test((lines[i + 1] ?? "").trim())
      ) {
        const headerCells = parseTableCells(trimmed);
        i += 2;
        const bodyRows: string[][] = [];
        while (i < lines.length && (lines[i] ?? "").trim().startsWith("|")) {
          bodyRows.push(parseTableCells(lines[i] ?? ""));
          i += 1;
        }
        out.push(
          <table key={`tbl_${i}`}>
            <thead>
              <tr>
                {headerCells.map((cell, ci) => (
                  <th key={`th_${ci}`}>{renderInlineMarkdown(cell)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr key={`tr_${ri}`}>
                  {row.map((cell, ci) => (
                    <td key={`td_${ri}_${ci}`}>{renderInlineMarkdown(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>,
        );
        continue;
      }

      if (trimmed.startsWith(">")) {
        const quoteLines: string[] = [];
        while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
          quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
          i += 1;
        }
        out.push(
          <blockquote key={`bq_${i}`}>
            <p>{renderInlineMarkdown(quoteLines.join(" "))}</p>
          </blockquote>,
        );
        continue;
      }

      if (/^[-*+]\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^[-*+]\s+/.test((lines[i] ?? "").trim())) {
          items.push((lines[i] ?? "").trim().replace(/^[-*+]\s+/, ""));
          i += 1;
        }
        out.push(
          <ul key={`ul_${i}`}>
            {items.map((item, li) => {
              const taskMatch = /^\[([ xX])\]\s+(.+)$/.exec(item);
              if (taskMatch) {
                const checked = taskMatch[1]!.toLowerCase() === "x";
                return (
                  <li key={`li_${li}`} className="list-none -ml-5 flex items-start gap-2">
                    <span
                      aria-hidden="true"
                      className={`mt-1 size-4 rounded-xs border inline-flex items-center justify-center shrink-0 ${
                        checked
                          ? "bg-accent border-accent text-accent-fg"
                          : "border-strong bg-surface"
                      }`}
                    >
                      {checked ? <Icon name="check" size="sm" strokeWidth={2} /> : null}
                    </span>
                    <span>{renderInlineMarkdown(taskMatch[2]!)}</span>
                  </li>
                );
              }
              return <li key={`li_${li}`}>{renderInlineMarkdown(item)}</li>;
            })}
          </ul>,
        );
        continue;
      }

      if (/^\d+\.\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? "").trim())) {
          items.push((lines[i] ?? "").trim().replace(/^\d+\.\s+/, ""));
          i += 1;
        }
        out.push(
          <ol key={`ol_${i}`}>
            {items.map((item, li) => (
              <li key={`li_${li}`}>{renderInlineMarkdown(item)}</li>
            ))}
          </ol>,
        );
        continue;
      }

      const paraLines: string[] = [trimmed];
      i += 1;
      while (i < lines.length) {
        const next = (lines[i] ?? "").trim();
        if (
          !next ||
          next.startsWith("```") ||
          /^(#{1,4})\s+/.test(next) ||
          /^(?:---+|\*\*\*+|___+)$/.test(next) ||
          (next.startsWith("|") &&
            i + 1 < lines.length &&
            /^\|?[\s:-]+\|[\s|:-]*$/.test((lines[i + 1] ?? "").trim())) ||
          /^[-*+]\s+/.test(next) ||
          /^\d+\.\s+/.test(next) ||
          next.startsWith(">")
        ) {
          break;
        }
        paraLines.push(next);
        i += 1;
      }
      out.push(<p key={`p_${i}`}>{renderInlineMarkdown(paraLines.join(" "))}</p>);
    }

    return out;
  }, [markdown]);

  return (
    <div
      data-testid="file-markdown-preview"
      className="silan-prose-page rounded-card border border-hairline bg-surface p-6 md:p-8"
    >
      {elements.length > 0 ? (
        elements
      ) : (
        <p className="text-caption text-ink-muted">此 Markdown 文件暂无正文内容。</p>
      )}
    </div>
  );
}

export function FilePreviewView({
  file,
  loading,
  error,
  spaceName,
  onBack,
  onRetry,
  onCreateAnnotationNote,
  onAskSilanAboutFile,
}: FilePreviewViewProps) {
  const shellChrome = useRightRailShellChrome();
  const fileName = file?.path.split("/").pop() ?? "原件查看";
  const isMarkdown = Boolean(file && isMarkdownPath(file.path));
  const [previewMode, setPreviewMode] = useState<FilePreviewMode>("rendered");

  useEffect(() => {
    setPreviewMode("rendered");
  }, [file?.path]);

  return (
    <div className="h-full w-full flex flex-col bg-surface overflow-hidden">
      <div
        data-tauri-drag-region=""
        className={`h-10 px-4 border-b border-hairline flex items-center justify-between gap-2 shrink-0 select-none ${
          shellChrome.reserveCenterWindowControlsInset ? "md:pr-[140px]" : ""
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Button variant="ghost" size="xs" onClick={onBack}>
            <Icon name="arrowLeft" size="sm" />
            <span>{spaceName ?? "返回空间"}</span>
          </Button>
          <span className="text-ink-muted">/</span>
          <span className="text-caption font-medium text-ink truncate">{fileName}</span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {file && isMarkdown ? (
            <SegmentedControl
              ariaLabel="Markdown 预览模式"
              value={previewMode}
              onValueChange={(next) => setPreviewMode(next as FilePreviewMode)}
              options={[
                { value: "rendered", label: "排版预览" },
                { value: "source", label: "源码" },
              ]}
            />
          ) : null}
          {file ? (
            <>
              <Button variant="secondary" size="xs" onClick={() => onCreateAnnotationNote(file)}>
                <Icon name="filePlus" size="sm" />
                <span>新建批注笔记</span>
              </Button>
              <Button variant="primary" size="xs" onClick={() => onAskSilanAboutFile(file)}>
                问思岚
              </Button>
            </>
          ) : null}
          <Tooltip
            content={shellChrome.rightRailEffectiveOpen ? "收起右侧栏" : "展开右侧协作栏"}
            side="bottom"
          >
            <Button
              variant="ghost"
              size="iconSm"
              aria-label={
                shellChrome.rightRailEffectiveOpen ? "收起右侧协作栏" : "展开右侧协作栏"
              }
              onClick={shellChrome.toggleRightRail}
              className="hidden md:inline-flex"
            >
              <Icon name="panelRight" size="sm" />
            </Button>
          </Tooltip>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-6 md:px-10 pt-7 pb-12 flex justify-center">
        <article className="w-full max-w-[760px] space-y-5">
          {loading ? (
            <div className="py-12 text-center text-caption text-ink-muted">正在读取原件…</div>
          ) : error ? (
            <ErrorBanner title="无法读取该原件" message={error} onRetry={onRetry} />
          ) : file ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline pb-4">
                <div className="space-y-1.5 min-w-0">
                  <h1 className="font-editorial text-display font-semibold tracking-tight text-ink break-words">
                    {fileName}
                  </h1>
                  <div className="flex flex-wrap items-center gap-3 text-micro text-ink-muted">
                    <span className="tabular-nums">
                      {Math.max(1, Math.round((Number.isFinite(file.sizeBytes) ? file.sizeBytes : file.content.length) / 1024))} KB
                    </span>
                    <Badge tone="neutral" size="sm" icon="shield">
                      本机只读原件 · 未上传或发送给模型
                    </Badge>
                  </div>
                </div>
              </div>

              {isMarkdown && previewMode === "rendered" ? (
                <EditorialMarkdownBody markdown={file.content} />
              ) : (
                <pre
                  data-testid="file-source-preview"
                  className="font-mono text-caption text-ink whitespace-pre-wrap break-words bg-recessed border border-hairline rounded-control p-4 overflow-x-auto"
                >
                  {file.content}
                </pre>
              )}
            </>
          ) : null}
        </article>
      </div>
    </div>
  );
}
