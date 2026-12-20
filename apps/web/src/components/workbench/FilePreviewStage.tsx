import type { ReactNode } from "react";
import { Check, Copy, FileCode, Folder } from "@/ui/icons";
import type { DaemonDirEntry, SpaceFileReadResponse, SpaceMountEntry } from "@/api/silanTypes";
import { StreamingMarkdown } from "@/components/stream/StreamingMarkdown";
import { copyText } from "@/lib/copyText";
import { cn } from "@/lib/cn";

export function shortFolderLabel(fullPath: string): string {
  const parts = fullPath.split("/").filter(Boolean);
  return parts.length <= 2 ? fullPath : parts.slice(-2).join("/");
}

export function parentDirectory(fullPath: string, roots: readonly string[]): string | null {
  if (roots.some((r) => r.replace(/\/+$/, "") === fullPath.replace(/\/+$/, ""))) return null;
  const idx = fullPath.lastIndexOf("/");
  return idx <= 0 ? null : fullPath.slice(0, idx);
}

function fileBadge(name: string): { label: string; tone: string } {
  const lower = name.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return { label: "MD", tone: "bg-accent-tint text-accent-ink" };
  if (lower.endsWith(".ts") || lower.endsWith(".tsx")) return { label: "TS", tone: "bg-inset text-ink-2" };
  if (lower.endsWith(".json") || lower.endsWith(".yaml") || lower.endsWith(".yml")) return { label: "CFG", tone: "bg-green-tint text-green" };
  return { label: "TXT", tone: "bg-inset text-ink-3" };
}

/**
 * Read-Only Local File Preview Stage extracted from `DocumentSurface.tsx` (`<= 180 LOC`).
 * Uses LAN-safe `copyText` and never toasts success on clipboard failure.
 */
export function FilePreviewStage({
  previewFile, fileLoading, renderCodeFile, onNotify,
}: {
  previewFile: SpaceFileReadResponse | null;
  fileLoading: boolean;
  renderCodeFile?: (file: { content: string; fileName: string }) => ReactNode;
  onNotify: (msg: string) => void;
}) {
  const isMarkdownFile = previewFile ? /\.(md|markdown)$/i.test(previewFile.path) : false;
  const fileName = previewFile ? (previewFile.path.split("/").pop() ?? previewFile.path) : "";

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-page">
      <div className={cn("flex min-h-0 flex-1 flex-col", isMarkdownFile || fileLoading || !previewFile ? "overflow-y-auto" : "overflow-hidden")}>
        {fileLoading || !previewFile ? (
          <div className="px-6 py-12 text-center text-ui text-ink-3">
            {fileLoading ? "正在只读加载本地文件…" : "未读取到文件内容"}
          </div>
        ) : isMarkdownFile ? (
          <div className="px-5 py-4"><StreamingMarkdown content={previewFile.content} /></div>
        ) : renderCodeFile ? (
          renderCodeFile({ content: previewFile.content, fileName })
        ) : (
          <pre className="silan-code-pre flex-1 overflow-auto">{previewFile.content}</pre>
        )}
      </div>

      {previewFile && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line-soft bg-canvas px-4 py-2 font-mono text-micro text-ink-3">
          <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
            <Check size={11.5} weight="bold" className="shrink-0 text-green" />
            <span className="truncate">本地只读预览 · 未披露给模型</span>
          </span>
          <div className="flex shrink-0 items-center gap-2 tabular-nums">
            <span>{previewFile.sizeBytes > 1024 ? `${(previewFile.sizeBytes / 1024).toFixed(1)} KB` : `${previewFile.sizeBytes} B`}</span>
            <span>sha256:{previewFile.sha256.slice(0, 8)}</span>
            <button
              type="button"
              aria-label="复制文件路径"
              title="复制文件路径"
              onClick={() => {
                void copyText(previewFile.path).then((ok) =>
                  onNotify(ok ? "已复制本地文件路径" : "当前环境无法写入剪贴板，请手动复制文件路径"),
                );
              }}
              className="flex size-6 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink"
            >
              <Copy size={12} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function FileDirectoryEntries({
  dirError, dirLoading, multiMountRoot, mounts, entries, onOpenDir, onOpenFile,
}: {
  dirError: string | null;
  dirLoading: boolean;
  multiMountRoot: boolean;
  mounts: SpaceMountEntry[];
  entries: DaemonDirEntry[];
  onOpenDir: (dirPath: string) => void;
  onOpenFile: (filePath: string) => void;
}) {
  const renderEntryRow = (entry: DaemonDirEntry) => {
    const badge = entry.kind === "file" ? fileBadge(entry.name) : null;
    return (
      <button
        key={entry.path}
        type="button"
        onClick={() => {
          if (entry.kind === "directory") onOpenDir(entry.path);
          else if (entry.kind === "file") onOpenFile(entry.path);
        }}
        className="flex h-8.5 w-full items-center gap-2.5 rounded-row px-2.5 text-left text-ui transition-colors hover:bg-hover"
      >
        {entry.kind === "directory" ? (
          <Folder size={14.5} className="shrink-0 text-accent-ink" />
        ) : (
          <FileCode size={14.5} className="shrink-0 text-ink-3" />
        )}
        <span className="min-w-0 flex-1 truncate font-medium text-ink">{entry.name}</span>
        {badge && <span className={cn("rounded-badge px-1.5 py-0.5 font-mono text-micro", badge.tone)}>{badge.label}</span>}
        {entry.sizeBytes !== null && (
          <span className="w-11 shrink-0 text-right font-mono text-micro text-ink-4 tabular-nums">
            {entry.sizeBytes > 1024 ? `${(entry.sizeBytes / 1024).toFixed(1)}K` : `${entry.sizeBytes}B`}
          </span>
        )}
      </button>
    );
  };

  if (dirError) return <p className="px-2.5 py-3 text-ui text-red">{dirError}</p>;
  if (multiMountRoot) {
    return (
      <div className="flex flex-col gap-3">
        {mounts.map((m) => (
          <div key={m.mountId}>
            <button
              type="button"
              onClick={() => onOpenDir(m.path)}
              className="flex w-full items-center justify-between gap-2 rounded-row px-2.5 py-1.5 text-left transition-colors hover:bg-hover"
            >
              <span className="flex min-w-0 items-center gap-1.5 text-meta font-medium text-ink">
                <Folder size={13.5} className="shrink-0 text-accent-ink" />
                <span className="truncate">{m.name}</span>
              </span>
              <span className="shrink-0 font-mono text-micro text-ink-4">
                {m.entries.length} 项{m.truncated ? "+" : ""}
              </span>
            </button>
            <div className="mt-0.5 pl-2">{m.entries.slice(0, 12).map(renderEntryRow)}</div>
          </div>
        ))}
      </div>
    );
  }
  if (entries.length === 0 && !dirLoading) return <p className="px-2.5 py-8 text-center text-ui text-ink-3">目录为空</p>;
  return <>{entries.map(renderEntryRow)}</>;
}
