import { useEffect, useMemo, useState, type ClipboardEvent } from "react";
import {
  Badge,
  Button,
  Dialog,
  ErrorBanner,
  Icon,
  Input,
  Switch,
  Tabs,
  Textarea,
} from "@silan/ui/components";
import {
  getRecentDiagnostics,
  scrubDiagnosticText,
  type DiagnosticLogEntry,
} from "../lib/diagnostics-collector.ts";
import { silanApi } from "../transport/api.ts";

export type BetaFeedbackKind = "bug" | "suggestion";

interface FeedbackScreenshot {
  readonly filename: string;
  readonly mimeType: string;
  readonly dataBase64: string;
  readonly previewUrl: string;
}

export interface BetaFeedbackDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly currentRouteLabel: string;
  readonly onToast: (msg: string) => void;
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function normalizePngFilename(rawName: string): string {
  const base = (rawName || "screenshot").trim().replace(/\.[a-zA-Z0-9]+$/, "");
  return `${base || "screenshot"}.png`;
}

async function transcodeDataUrlToPng(rawDataUrl: string): Promise<string | null> {
  if (typeof document === "undefined" || typeof Image !== "function") return null;
  const probeCanvas = document.createElement("canvas");
  let probeCtx: CanvasRenderingContext2D | null = null;
  try {
    probeCtx = probeCanvas.getContext("2d");
  } catch {
    probeCtx = null;
  }
  if (!probeCtx) return null;

  return new Promise<string | null>((resolve) => {
    let settled = false;
    const finish = (val: string | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 150);
    const img = new Image();
    img.onload = () => {
      clearTimeout(timer);
      try {
        const w = Math.max(1, img.naturalWidth || img.width || 1);
        const h = Math.max(1, img.naturalHeight || img.height || 1);
        probeCanvas.width = w;
        probeCanvas.height = h;
        probeCtx!.drawImage(img, 0, 0, w, h);
        const pngUrl = probeCanvas.toDataURL("image/png");
        if (pngUrl.startsWith("data:image/png;base64,") && pngUrl.length > 32) {
          finish(pngUrl);
          return;
        }
      } catch {
        // Fall through to raw dataUrl fallback
      }
      finish(null);
    };
    img.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };
    img.src = rawDataUrl;
  });
}

export async function readScreenshotFile(file: File): Promise<FeedbackScreenshot | null> {
  if (!file.type.startsWith("image/") || file.size > 6 * 1024 * 1024) return null;
  const buf = await file.arrayBuffer();
  const rawBase64 = arrayBufferToBase64(buf);
  const rawDataUrl = `data:${file.type};base64,${rawBase64}`;
  const pngFilename = normalizePngFilename(file.name);

  if (file.type === "image/png") {
    return {
      filename: pngFilename,
      mimeType: "image/png",
      dataBase64: rawBase64,
      previewUrl: rawDataUrl,
    };
  }

  const transcodedPngUrl = await transcodeDataUrlToPng(rawDataUrl);
  if (transcodedPngUrl) {
    const pngBase64 = transcodedPngUrl.slice("data:image/png;base64,".length);
    return {
      filename: pngFilename,
      mimeType: "image/png",
      dataBase64: pngBase64,
      previewUrl: transcodedPngUrl,
    };
  }

  // Fallback for jsdom / happy-dom environments without canvas rasterizer
  return {
    filename: pngFilename,
    mimeType: "image/png",
    dataBase64: rawBase64,
    previewUrl: rawDataUrl,
  };
}

function pickScreenshotImperatively(): Promise<File | null> {
  return new Promise((resolve) => {
    if (typeof document === "undefined") {
      resolve(null);
      return;
    }
    const el = document.createElement("input");
    el.type = "file";
    el.accept = "image/png,image/jpeg,image/webp,image/gif";
    el.style.display = "none";
    const done = (file: File | null) => {
      el.remove();
      resolve(file);
    };
    el.addEventListener("change", () => done(el.files?.[0] ?? null), { once: true });
    el.addEventListener("cancel", () => done(null), { once: true });
    document.body.appendChild(el);
    el.click();
  });
}

function triggerLocalBundleDownload(input: {
  readonly kind: BetaFeedbackKind;
  readonly title: string;
  readonly description: string;
  readonly routeTag: string;
  readonly logs: readonly DiagnosticLogEntry[];
  readonly timestampIso: string;
}): string {
  const stamp = input.timestampIso.replace(/[:.]/g, "-");
  const baseName = `silan-feedback-${stamp}`;

  if (typeof document !== "undefined" && typeof URL.createObjectURL === "function") {
    const mdLines = [
      `# Silan 内测反馈 (${input.kind === "bug" ? "记录 Bug" : "功能建议 & UI 吐槽"})`,
      "",
      `- 时间：${input.timestampIso}`,
      `- 所在页面：${input.routeTag}`,
      `- 标题：${scrubDiagnosticText(input.title)}`,
      "",
      "## 详细说明",
      "",
      scrubDiagnosticText(input.description || "（未填写补充说明）"),
      "",
      `## 最近 3 分钟脱敏运行日志 (${input.logs.length} 条)`,
      "",
      ...input.logs.map(
        (l) => `- [${l.isoTime}] [${l.kind}] (${l.route ?? "-"}) ${l.message}${l.detail ? ` — ${l.detail}` : ""}`,
      ),
    ];

    const mdBlob = new Blob([mdLines.join("\n")], { type: "text/markdown;charset=utf-8" });
    const jsonBlob = new Blob(
      [
        JSON.stringify(
          {
            kind: input.kind,
            title: scrubDiagnosticText(input.title),
            description: scrubDiagnosticText(input.description),
            routeTag: input.routeTag,
            timestampIso: input.timestampIso,
            diagnostics: input.logs,
          },
          null,
          2,
        ),
      ],
      { type: "application/json;charset=utf-8" },
    );

    for (const [blob, ext] of [
      [mdBlob, ".md"],
      [jsonBlob, ".json"],
    ] as const) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${baseName}${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    }
  }

  return `~/Downloads/${baseName}.json`;
}

/**
 * Zero-Pollution Beta Feedback Dialog (`Ctrl+Shift+F` / Avatar Menu -> "内测反馈").
 * Never renders any floating ball on screen.
 */
export function BetaFeedbackDialog({
  open,
  onOpenChange,
  currentRouteLabel,
  onToast,
}: BetaFeedbackDialogProps) {
  const [kind, setKind] = useState<BetaFeedbackKind>("bug");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [includeLogs, setIncludeLogs] = useState(true);
  const [userToggledLogs, setUserToggledLogs] = useState(false);
  const [screenshot, setScreenshot] = useState<FeedbackScreenshot | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [savedBundlePath, setSavedBundlePath] = useState<string | null>(null);
  const [usedLocalFallback, setUsedLocalFallback] = useState(false);

  const recentLogs = useMemo(() => (open ? getRecentDiagnostics() : []), [open]);

  useEffect(() => {
    if (!open) return;
    setErrorText(null);
    setSavedBundlePath(null);
    setUsedLocalFallback(false);
  }, [open]);

  const handleKindChange = (nextRaw: string) => {
    const next = nextRaw === "suggestion" ? "suggestion" : "bug";
    setKind(next);
    if (!userToggledLogs) {
      setIncludeLogs(next === "bug");
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    const img = files.find((f) => f.type.startsWith("image/"));
    if (img) {
      e.preventDefault();
      void readScreenshotFile(img).then((shot) => {
        if (shot) setScreenshot(shot);
      });
    }
  };

  const handleResetAndClose = () => {
    setTitle("");
    setDescription("");
    setScreenshot(null);
    setSavedBundlePath(null);
    setUsedLocalFallback(false);
    setErrorText(null);
    onOpenChange(false);
  };

  const handleSubmit = async () => {
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setErrorText("请简要填写标题，方便我们快速定位");
      return;
    }

    setSubmitting(true);
    setErrorText(null);
    const timestampIso = new Date().toISOString();
    const logsToSend = includeLogs ? getRecentDiagnostics() : [];

    try {
      const res = await silanApi.submitFeedbackBundle({
        kind,
        title: scrubDiagnosticText(cleanTitle),
        description: scrubDiagnosticText(description.trim()),
        routeTag: currentRouteLabel,
        includeDiagnostics: includeLogs,
        diagnostics: logsToSend,
        screenshot: screenshot
          ? {
              filename: screenshot.filename,
              mimeType: screenshot.mimeType,
              dataBase64: screenshot.dataBase64,
            }
          : null,
        clientMeta: {
          userAgent: typeof navigator !== "undefined" ? navigator.userAgent : undefined,
          viewport:
            typeof window !== "undefined"
              ? `${window.innerWidth}x${window.innerHeight}`
              : undefined,
          timestampIso,
        },
      });
      setSavedBundlePath(res.savedPath || `~/.silan-data/feedback/${res.bundleId}`);
      setUsedLocalFallback(false);
      onToast("反馈与诊断信息已保存到本地");
    } catch {
      // Offline / unreachable local service fallback: download `.md` + `.json` locally
      const fallbackPath = triggerLocalBundleDownload({
        kind,
        title: cleanTitle,
        description: description.trim(),
        routeTag: currentRouteLabel,
        logs: logsToSend,
        timestampIso,
      });
      setSavedBundlePath(fallbackPath);
      setUsedLocalFallback(true);
      onToast("本地服务暂不可达，已为你直接导出脱敏反馈文件");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="内测反馈"
      width="sm"
    >
      <div className="p-5 space-y-4" onPaste={handlePaste}>
        {savedBundlePath ? (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-ui font-semibold text-ink">
                <Icon name="checkCircle" size="md" className="text-success shrink-0" />
                <span>
                  {usedLocalFallback
                    ? "已导出本地脱敏反馈文件（.md + .json）"
                    : "反馈与诊断信息已保存到本地"}
                </span>
              </div>
              <p className="text-caption text-ink-secondary">
                {usedLocalFallback
                  ? "当前未连接到本机服务，已将脱敏后的反馈与运行日志下载到本地。"
                  : "所有 API 密钥与访问令牌均已完成自动脱敏，你可以复制下方路径发送给团队。"}
              </p>
            </div>

            <div className="rounded-control border border-subtle bg-recessed px-3 h-9 flex items-center justify-between gap-2">
              <span className="font-mono text-micro text-ink truncate">{savedBundlePath}</span>
              <Button
                variant="secondary"
                size="xs"
                aria-label="复制路径"
                onClick={() => {
                  void navigator.clipboard?.writeText(savedBundlePath);
                  onToast("已复制保存路径");
                }}
              >
                <Icon name="copy" size="sm" />
                复制
              </Button>
            </div>

            <div className="flex items-center justify-end">
              <Button variant="primary" size="sm" onClick={handleResetAndClose}>
                完成
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Tabs
                variant="pill"
                size="sm"
                ariaLabel="反馈类型"
                value={kind}
                onValueChange={handleKindChange}
                items={[
                  { value: "bug", label: "记录 Bug" },
                  { value: "suggestion", label: "功能建议 & UI 吐槽" },
                ]}
              />
              <Badge tone="neutral" size="xs">
                当前页面 · {currentRouteLabel}
              </Badge>
            </div>

            {errorText ? (
              <ErrorBanner message={errorText} onDismiss={() => setErrorText(null)} />
            ) : null}

            <Input
              size="sm"
              variant="surface"
              label={kind === "bug" ? "问题简述" : "建议或吐槽主题"}
              value={title}
              onValueChange={setTitle}
              placeholder={
                kind === "bug"
                  ? "例如：切换模型后首次发送响应较慢"
                  : "例如：希望侧栏空间支持拖拽排序"
              }
              autoFocus
            />

            <Textarea
              variant="surface"
              label={kind === "bug" ? "现象与操作经过（选填）" : "详细想法（选填）"}
              rows={3}
              value={description}
              onValueChange={setDescription}
              placeholder={
                kind === "bug"
                  ? "刚才做了哪一步操作、期望看到什么结果？也可直接 Ctrl+V 粘贴截图…"
                  : "哪里让你觉得别扭、或者希望怎么改得更顺手？"
              }
            />

            {/* Auto-desensitized 3-minute diagnostic log toggle */}
            <div className="rounded-control border border-hairline bg-inspector px-3 py-2.5 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-caption font-medium text-ink">
                  附带最近 3 分钟运行日志（自动脱敏 API Key）
                </div>
                <div className="text-micro text-ink-muted">
                  当前缓存 {recentLogs.length} 条异常与网络记录，绝不包含明文密钥
                </div>
              </div>
              <Switch
                checked={includeLogs}
                onCheckedChange={(next) => {
                  setUserToggledLogs(true);
                  setIncludeLogs(next);
                }}
                ariaLabel="附带最近 3 分钟运行日志（自动脱敏 API Key）"
              />
            </div>

            {/* Optional Screenshot Picker / Paste Preview */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              {screenshot ? (
                <div className="inline-flex items-center gap-2 rounded-control bg-recessed px-3 py-1.5 text-micro text-ink">
                  <Icon name="image" size="sm" className="text-accent shrink-0" />
                  <span className="truncate max-w-[220px]">{screenshot.filename}</span>
                  <button
                    type="button"
                    aria-label="移除截图"
                    onClick={() => setScreenshot(null)}
                    className="text-ink-muted hover:text-ink cursor-pointer"
                  >
                    <Icon name="x" size="sm" />
                  </button>
                </div>
              ) : (
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => {
                    void pickScreenshotImperatively().then((file) => {
                      if (file) {
                        void readScreenshotFile(file).then((shot) => {
                          if (shot) setScreenshot(shot);
                        });
                      }
                    });
                  }}
                >
                  <Icon name="image" size="sm" />
                  添加截图（或直接粘贴）
                </Button>
              )}

              <div className="flex items-center gap-2 ml-auto">
                <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
                  取消
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={submitting}
                  onClick={() => void handleSubmit()}
                >
                  {submitting ? "正在打包…" : "提交反馈"}
                </Button>
              </div>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
