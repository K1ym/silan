import { useMemo, useRef, useState } from "react";
import { Badge, Button, Dialog, Icon, Textarea } from "@silan/ui";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import { createW3bClient, type SilanW3bClient, type W3bShredded410Handler } from "../../transport/w3b-client.ts";
import type {
  AllowedAttachmentImageMime,
  ParseAttachmentsResponseView,
  RuntimeAttachmentInputView,
} from "../../transport/w3b-types.ts";
import type { ConnectionMode } from "../../workbench/types.ts";
import { arrayBufferToBase64, formatBytesCompact } from "./connectors-backup-helpers.ts";

export interface MultimodalUploadDialogProps {
  readonly open: boolean;
  readonly connectionMode: ConnectionMode;
  readonly daemonClient?: SilanDaemonClient;
  readonly w3bClient?: SilanW3bClient;
  readonly onShredded410?: W3bShredded410Handler;
  readonly onClose: () => void;
  readonly onInsertIntoPrompt: (summaryText: string) => void;
  readonly onWriteToNote: (title: string, summaryText: string) => void;
  readonly onNotify: (message: string) => void;
}

const IMAGE_MIMES = new Set<AllowedAttachmentImageMime>([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

const IMAGE_EXT_TO_MIME: Readonly<Record<string, AllowedAttachmentImageMime>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const TEXT_EXTENSIONS = [".txt", ".md", ".markdown", ".json", ".log"] as const;
const MAX_PDF_BYTES = 25 * 1024 * 1024;
const MAX_TABLE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_BYTES = 500 * 1024;

function resolveAllowedImageMime(file: File, lowerName: string): AllowedAttachmentImageMime | null {
  if (IMAGE_MIMES.has(file.type as AllowedAttachmentImageMime)) {
    return file.type as AllowedAttachmentImageMime;
  }
  for (const [ext, mime] of Object.entries(IMAGE_EXT_TO_MIME)) {
    if (lowerName.endsWith(ext)) return mime;
  }
  return null;
}

function isAllowedTextFile(file: File, lowerName: string): boolean {
  if (file.type === "text/plain" || file.type === "text/markdown" || file.type === "application/json") {
    return true;
  }
  return TEXT_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
}

function simulateOfflineParse(input: RuntimeAttachmentInputView): ParseAttachmentsResponseView {
  if (input.kind === "table") {
    const lines = input.text.trim().split(/\r?\n/).filter(Boolean);
    const delim = input.format === "tsv" ? "\t" : ",";
    const headers = (lines[0] ?? "").split(delim).map((s) => s.trim());
    const previewRows = lines.slice(1, 6).map((l) => l.split(delim).map((s) => s.trim()));
    const mdLines = [
      `| ${headers.join(" | ")} |`,
      `| ${headers.map(() => "---").join(" | ")} |`,
      ...previewRows.map((r) => `| ${r.join(" | ")} |`),
    ];
    const markdownSummary = mdLines.join("\n");
    return {
      attachments: [
        {
          kind: "table",
          format: input.format ?? "csv",
          filename: input.filename,
          headers,
          rowCount: Math.max(0, lines.length - 1),
          columnCount: headers.length,
          columnTypes: Object.fromEntries(headers.map((h) => [h || "col", "string"])),
          previewRows,
          truncatedRows: Math.max(0, lines.length - 6),
          markdownSummary,
        },
      ],
      imageCount: 0,
      dynamicContextBlock: `# 表格解析摘要（${input.filename ?? "table.csv"}）\n${markdownSummary}`,
    };
  }
  if (input.kind === "pdf") {
    return {
      attachments: [
        {
          kind: "pdf",
          filename: input.filename ?? "document.pdf",
          byteLength: Math.floor((input.dataBase64.length * 3) / 4),
          sha256: "offline-preview",
          extracted: true,
          isScannedImageOnly: false,
          requiresExternalExtractor: false,
          text: `已读取 PDF 文件「${input.filename ?? "document.pdf"}」的离线预览摘要（连接本机服务后将执行完整本机 PDF 文本提取）。`,
          truncated: false,
          omittedChars: 0,
          extractedVia: "native",
        },
      ],
      imageCount: 0,
      dynamicContextBlock: `# PDF 文档摘要（${input.filename ?? "document.pdf"}）\n连接本机服务后将由本机引擎直接提取完整正文，绝不上传至第三方解析服务器。`,
    };
  }
  if (input.kind === "image") {
    return {
      attachments: [
        {
          kind: "image",
          filename: input.filename ?? "image.png",
          mimeType: input.mimeType,
          byteLength: Math.floor((input.dataBase64.length * 3) / 4),
          sha256: "offline-preview",
        },
      ],
      imageCount: 1,
      dynamicContextBlock: `# 图片附件（${input.filename ?? "image"} · ${input.mimeType}）\n已就绪，可直接带入对话或记录到动态笔记。`,
    };
  }
  return {
    attachments: [
      {
        kind: "text",
        format: input.format ?? "text",
        filename: input.filename,
        text: input.text,
        originalChars: input.text.length,
        truncated: false,
        omittedChars: 0,
      },
    ],
    imageCount: 0,
    dynamicContextBlock: `# 文本附件（${input.filename ?? "note.txt"}）\n${input.text.slice(0, 800)}`,
  };
}

/**
 * Multimodal File Upload & Parse Dialog (`POST /api/attachments/parse`):
 * - Triggered directly from BottomCommandDock `+` menu ("上传 PDF / 表格 / 图片").
 * - Parses PDF, CSV/TSV tables, PNG/JPEG/WebP/GIF images, and plain text locally via BE-W3.
 * - Returns structured summary with one-click "带入对话" or "写入笔记".
 */
export function MultimodalUploadDialog({
  open,
  connectionMode,
  daemonClient,
  w3bClient: injectedW3bClient,
  onShredded410,
  onClose,
  onInsertIntoPrompt,
  onWriteToNote,
  onNotify,
}: MultimodalUploadDialogProps) {
  const isLive = connectionMode === "live";
  const onShredded410Ref = useRef(onShredded410);
  onShredded410Ref.current = onShredded410;
  const w3bClient = useMemo(
    () =>
      injectedW3bClient ??
      createW3bClient(daemonClient!, {
        onShredded410: (s, h) => onShredded410Ref.current?.(s, h),
      }),
    [daemonClient, injectedW3bClient],
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pasteCsvDraft, setPasteCsvDraft] = useState("");
  const [parsing, setParsing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [parsedResult, setParsedResult] = useState<ParseAttachmentsResponseView | null>(null);
  const [lastFilename, setLastFilename] = useState<string>("上传附件");

  const runParsePayload = async (input: RuntimeAttachmentInputView, label: string) => {
    setParsing(true);
    setErrorMsg(null);
    setLastFilename(label);
    try {
      const res = isLive
        ? await w3bClient.parseAttachments([input])
        : simulateOfflineParse(input);
      setParsedResult(res);
    } catch (err) {
      const msg = describeDaemonError(err, "解析上传文件失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setParsing(false);
    }
  };

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    setErrorMsg(null);
    const lower = file.name.toLowerCase();

    if (lower.endsWith(".xlsx") || lower.endsWith(".xls")) {
      setErrorMsg(
        "当前本机解析器直接支持 PDF、CSV/TSV 表格、PNG/JPG/WebP/GIF 图片与文本文件；Excel (.xlsx/.xls) 工作簿请先另存为 CSV 后上传，或直接粘贴表格行。",
      );
      return;
    }

    if (lower.endsWith(".pdf") || file.type === "application/pdf") {
      if (file.size > MAX_PDF_BYTES) {
        setErrorMsg(
          `PDF 文件超出 25 MB 上限（当前 ${formatBytesCompact(file.size)}），请拆分或压缩后再上传。`,
        );
        return;
      }
      const buf = await file.arrayBuffer();
      await runParsePayload(
        { kind: "pdf", dataBase64: arrayBufferToBase64(buf), filename: file.name },
        file.name,
      );
      return;
    }

    if (
      lower.endsWith(".csv") ||
      lower.endsWith(".tsv") ||
      file.type === "text/csv" ||
      file.type === "text/tab-separated-values"
    ) {
      if (file.size > MAX_TABLE_BYTES) {
        setErrorMsg(
          `表格文件超出 10 MB 上限（当前 ${formatBytesCompact(file.size)}），请精简或分批上传。`,
        );
        return;
      }
      const text = await file.text();
      await runParsePayload(
        {
          kind: "table",
          format: lower.endsWith(".tsv") ? "tsv" : "csv",
          text,
          filename: file.name,
        },
        file.name,
      );
      return;
    }

    const imageMime = resolveAllowedImageMime(file, lower);
    if (imageMime) {
      if (file.size > MAX_IMAGE_BYTES) {
        setErrorMsg(
          `图片文件超出 10 MB 上限（当前 ${formatBytesCompact(file.size)}），请压缩后再上传。`,
        );
        return;
      }
      const buf = await file.arrayBuffer();
      await runParsePayload(
        {
          kind: "image",
          mimeType: imageMime,
          dataBase64: arrayBufferToBase64(buf),
          filename: file.name,
        },
        file.name,
      );
      return;
    }

    if (!isAllowedTextFile(file, lower)) {
      setErrorMsg(
        `暂不支持「${file.name}」格式；当前仅支持 PDF、CSV/TSV 表格、PNG/JPG/WebP/GIF 图片以及纯文本 / Markdown 文件。`,
      );
      return;
    }

    if (file.size > MAX_TEXT_BYTES) {
      setErrorMsg(
        `文本文件超出 500 KB 上限（当前 ${formatBytesCompact(file.size)}），请分段上传。`,
      );
      return;
    }

    const text = await file.text();
    await runParsePayload(
      {
        kind: "text",
        format: lower.endsWith(".md") || lower.endsWith(".markdown") ? "markdown" : "text",
        text,
        filename: file.name,
      },
      file.name,
    );
  };

  const handleParsePastedTable = async () => {
    const trimmed = pasteCsvDraft.trim();
    if (!trimmed || parsing) return;
    const byteLength = new TextEncoder().encode(trimmed).byteLength;
    if (byteLength > MAX_TABLE_BYTES) {
      setErrorMsg(`粘贴的表格内容超出 10 MB 上限（当前 ${formatBytesCompact(byteLength)}），请精简后再解析。`);
      return;
    }
    const isTsv = trimmed.includes("\t");
    await runParsePayload(
      {
        kind: "table",
        format: isTsv ? "tsv" : "csv",
        text: trimmed,
        filename: isTsv ? "粘贴表格.tsv" : "粘贴表格.csv",
      },
      isTsv ? "粘贴表格.tsv" : "粘贴表格.csv",
    );
  };

  const summaryBlock = parsedResult?.dynamicContextBlock ?? "";

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Content aria-label="上传 PDF、表格或图片" data-multimodal-upload-dialog="">
          <Dialog.Header>
            <div>
              <Dialog.Title>上传 PDF / 表格 / 图片</Dialog.Title>
              <Dialog.Description>
                文件在本机解析为结构化摘要（并自动拦截私密口令），确认后一键带入对话或写入动态笔记。
              </Dialog.Description>
            </div>
          </Dialog.Header>

          <Dialog.Body>
            <div className="flex flex-col gap-3">
              <div
                role="button"
                tabIndex={0}
                data-upload-dropzone=""
                onClick={() => fileInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-border-strong bg-muted/35 px-4 py-6 text-center transition-colors hover:bg-muted/60"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.csv,.tsv,.png,.jpg,.jpeg,.webp,.gif,.txt,.md,.xlsx,.xls"
                  aria-label="选择要上传的 PDF、表格或图片文件"
                  className="hidden"
                  data-upload-file-input=""
                  onChange={(e) => {
                    void handleFileChange(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
                <Icon name="upload" size="md" />
                <span className="text-sm font-semibold text-foreground">点击选择本地文件</span>
                <span className="text-xs text-muted-foreground">
                  支持 PDF 文档 · CSV / TSV 表格 · PNG / JPG / WebP / GIF 图片 · 文本
                </span>
              </div>

              <div className="flex flex-col gap-2 rounded-xl border border-border-hairline bg-muted/30 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    或直接粘贴 CSV / 表格内容快速解析
                  </span>
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={parsing}
                    disabled={pasteCsvDraft.trim().length === 0}
                    data-parse-pasted-table-btn=""
                    onClick={() => void handleParsePastedTable()}
                  >
                    本机解析表格
                  </Button>
                </div>
                <Textarea
                  aria-label="粘贴表格内容"
                  value={pasteCsvDraft}
                  onValueChange={setPasteCsvDraft}
                  rows={3}
                  placeholder={"项目,分类,单价,数量\n办公用品,采购,120,5"}
                  data-paste-table-textarea=""
                />
              </div>

              {errorMsg ? (
                <div
                  role="alert"
                  data-upload-error=""
                  className="flex items-center gap-2 rounded-xl border border-danger-border bg-danger-bg px-3.5 py-2.5 text-xs text-danger-text"
                >
                  <Icon name="alert-circle" size="xs" />
                  <span>{errorMsg}</span>
                </div>
              ) : null}

              {parsedResult ? (
                <div
                  data-upload-parsed-result=""
                  className="flex flex-col gap-2.5 rounded-xl border border-border-hairline bg-card p-3.5 shadow-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-foreground">
                      解析结果 · {lastFilename}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {parsedResult.attachments.map((att, idx) => (
                        <Badge key={`${att.kind}_${idx}`} variant="soft" tone="accent">
                          {att.kind === "table"
                            ? `表格 ${att.rowCount} 行 × ${att.columnCount} 列`
                            : att.kind === "pdf"
                              ? att.extracted
                                ? `PDF · ${formatBytesCompact(att.byteLength)}`
                                : "PDF（扫描件未提取到纯文本）"
                              : att.kind === "image"
                                ? `图片 ${att.width && att.height ? `${att.width}×${att.height}` : formatBytesCompact(att.byteLength)}`
                                : `文本 ${att.originalChars} 字`}
                        </Badge>
                      ))}
                    </div>
                  </div>

                  <pre
                    data-upload-summary-preview=""
                    className="max-h-44 overflow-auto rounded-lg border border-border-hairline bg-muted/40 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-foreground"
                  >
                    {summaryBlock}
                  </pre>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="primary"
                      data-upload-to-prompt-btn=""
                      onClick={() => {
                        onInsertIntoPrompt(summaryBlock);
                        onClose();
                      }}
                    >
                      带入对话输入框
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      data-upload-to-note-btn=""
                      onClick={() => {
                        onWriteToNote(lastFilename, summaryBlock);
                        onClose();
                      }}
                    >
                      写入当前动态笔记
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          </Dialog.Body>

          <Dialog.Footer>
            <Button variant="secondary" onClick={onClose}>
              关闭
            </Button>
          </Dialog.Footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export default MultimodalUploadDialog;
