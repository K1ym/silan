import { Button, Icon } from "@silan/ui";
import type { ReadFileView } from "../transport/api.ts";

export interface FilePreviewViewProps {
  readonly file: ReadFileView | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly spaceName?: string;
  readonly onBack: () => void;
  readonly onCreateAnnotationNote: (file: ReadFileView) => void;
  readonly onAskSilanAboutFile: (file: ReadFileView) => void;
}

export function FilePreviewView({
  file,
  loading,
  error,
  spaceName,
  onBack,
  onCreateAnnotationNote,
  onAskSilanAboutFile,
}: FilePreviewViewProps) {
  const fileName = file?.path.split("/").pop() ?? "原件查看";

  return (
    <div className="h-full overflow-y-auto bg-studio">
      <div className="max-w-[784px] mx-auto px-4 sm:px-6 pt-3 pb-2 flex items-center justify-between gap-2">
        <Button variant="ghost" size="xs" onClick={onBack}>
          <Icon name="arrowLeft" size="sm" />
          <span>{spaceName ?? "返回空间"}</span>
        </Button>
        {file ? (
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="xs" onClick={() => onCreateAnnotationNote(file)}>
              <Icon name="filePlus" size="sm" />
              新建批注笔记
            </Button>
            <Button variant="primary" size="xs" onClick={() => onAskSilanAboutFile(file)}>
              在底部问 Silan
            </Button>
          </div>
        ) : null}
      </div>

      <div className="px-0 sm:px-6 pb-32 flex justify-center">
        <article
          className="w-full max-w-[744px] rounded-none sm:rounded-card bg-surface p-6 sm:p-8 space-y-4"
          style={{ boxShadow: "var(--shadow-paper)" }}
        >
          {loading ? (
            <div className="py-12 text-center text-caption text-ink-muted">正在读取原件…</div>
          ) : error ? (
            <div className="py-12 text-center space-y-2">
              <div className="text-ui font-medium text-danger">无法读取该原件</div>
              <p className="text-caption text-ink-muted">{error}</p>
            </div>
          ) : file ? (
            <>
              <div className="space-y-2 border-b border-hairline pb-4">
                <h1 className="text-title font-semibold text-ink">{fileName}</h1>
                <div className="flex flex-wrap items-center gap-3 text-micro text-ink-muted">
                  <span>{Math.max(1, Math.round(file.sizeBytes / 1024))} KB</span>
                  <span>摘要 {file.sha256.slice(0, 12)}</span>
                  <span className="h-6 px-2 inline-flex items-center rounded-pill bg-recessed text-ink-secondary">
                    本机只读原件 · 未上传或发送给模型
                  </span>
                </div>
              </div>

              <pre
                className="text-caption text-ink whitespace-pre-wrap break-words bg-recessed rounded-control p-4 overflow-x-auto"
                style={{ fontFamily: "var(--font-mono)" }}
              >
                {file.content}
              </pre>
            </>
          ) : null}
        </article>
      </div>
    </div>
  );
}
