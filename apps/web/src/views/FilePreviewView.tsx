import { Badge, Button, ErrorBanner, Icon, Tooltip } from "@silan/ui/components";
import type { ReadFileView } from "../transport/api.ts";
import { useRightRailShellChrome } from "./RightRailPortal.tsx";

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

      <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-8 pt-6 pb-28 flex justify-center">
        <article className="w-full max-w-[744px] space-y-4">
          {loading ? (
            <div className="py-12 text-center text-caption text-ink-muted">正在读取原件…</div>
          ) : error ? (
            <ErrorBanner title="无法读取该原件" message={error} onRetry={onRetry} />
          ) : file ? (
            <>
              <div className="space-y-2 border-b border-hairline pb-4">
                <h1 className="text-title font-semibold text-ink">{fileName}</h1>
                <div className="flex flex-wrap items-center gap-3 text-micro text-ink-muted">
                  <span>{Math.max(1, Math.round(file.sizeBytes / 1024))} KB</span>
                  <span>摘要 {file.sha256.slice(0, 12)}</span>
                  <Badge tone="neutral" size="sm" icon="shield">
                    本机只读原件 · 未上传或发送给模型
                  </Badge>
                </div>
              </div>

              <pre className="font-mono text-caption text-ink whitespace-pre-wrap break-words bg-recessed border border-hairline rounded-control p-4 overflow-x-auto">
                {file.content}
              </pre>
            </>
          ) : null}
        </article>
      </div>
    </div>
  );
}
