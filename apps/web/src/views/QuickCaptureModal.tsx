import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import type { Space, SupportedAudioMimeType } from "@silan/contracts";
import {
  Badge, Button, Combobox, Dialog, ErrorBanner, Icon, Input, Switch, Tabs, Textarea,
} from "@silan/ui/components";
import { silanApi } from "../transport/api.ts";
import {
  createSpaceAudioMemo, isAsrUnconfiguredError, parseMultimodalAttachments,
  type AllowedImageMimeType, type AudioMemoResponse, type ParseAttachmentsResponse,
  type RuntimeAttachmentInputPayload,
} from "../transport/space-governance-api.ts";

export type QuickCaptureTab = "voice" | "file";

export interface QuickCaptureModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly spaces: readonly Space[];
  readonly activeSpaceId?: string | null;
  readonly initialTab?: QuickCaptureTab;
  readonly onOpenNote?: (spaceId: string, noteId: string) => void;
  readonly onSendToSilan?: (text: string, spaceId?: string) => void;
  readonly onCaptureComplete?: (spaceId: string) => void;
  readonly onToast?: (msg: string) => void;
}

interface PickerFileHandle { getFile(): Promise<File>; }
interface PickerCapableWindow {
  showOpenFilePicker?: (opts?: {
    multiple?: boolean;
    types?: Array<{ description?: string; accept: Record<string, string[]> }>;
  }) => Promise<PickerFileHandle[]>;
}
interface CapturedAudioFile {
  readonly name: string; readonly mimeType: SupportedAudioMimeType;
  readonly base64: string; readonly sizeBytes: number;
}
interface CapturedAttachmentFile {
  readonly name: string; readonly sizeBytes: number;
  readonly kindLabel: string; readonly payload: RuntimeAttachmentInputPayload;
}

const AUDIO_ACCEPT = "audio/*,.webm,.wav,.mp3,.m4a,.ogg,.pcm";
const FILE_ACCEPT = ".csv,.tsv,.txt,.md,.markdown,.pdf,image/png,image/jpeg,image/webp,image/gif";
const AUDIO_PICKER_TYPES = [{ description: "音频文件", accept: { "audio/*": [".webm", ".wav", ".mp3", ".m4a", ".ogg", ".pcm"] } }];
const FILE_PICKER_TYPES = [{
  description: "文档、表格与图片",
  accept: {
    "text/csv": [".csv"], "text/tab-separated-values": [".tsv"], "text/markdown": [".md", ".markdown"],
    "text/plain": [".txt"], "application/pdf": [".pdf"],
    "image/png": [".png"], "image/jpeg": [".jpg", ".jpeg"], "image/webp": [".webp"], "image/gif": [".gif"],
  },
}];

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatElapsed(seconds: number): string {
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function resolveAudioMimeType(fileType: string, filename: string): SupportedAudioMimeType {
  const norm = fileType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (norm === "audio/wav" || norm === "audio/ogg" || norm === "audio/mpeg" || norm === "audio/mp4" || norm === "audio/webm" || norm === "audio/pcm") return norm;
  if (norm === "audio/x-wav" || norm === "audio/wave") return "audio/wav";
  if (norm === "audio/mp3") return "audio/mpeg";
  if (norm === "audio/m4a" || norm === "audio/x-m4a") return "audio/mp4";
  const lower = filename.toLowerCase();
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".ogg") || lower.endsWith(".oga")) return "audio/ogg";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".m4a") || lower.endsWith(".mp4")) return "audio/mp4";
  if (lower.endsWith(".pcm")) return "audio/pcm";
  return "audio/webm";
}

function resolveImageMimeType(fileType: string, filename: string): AllowedImageMimeType | null {
  const norm = fileType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (norm === "image/png" || norm === "image/jpeg" || norm === "image/webp" || norm === "image/gif") return norm;
  const lower = filename.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  return null;
}

async function readFileIntoAttachment(file: File): Promise<CapturedAttachmentFile> {
  const filename = file.name || "未命名文件";
  const lower = filename.toLowerCase();
  const imageMime = resolveImageMimeType(file.type, filename);
  if (imageMime) {
    return {
      name: filename, sizeBytes: file.size, kindLabel: "图片",
      payload: { kind: "image", mimeType: imageMime, dataBase64: arrayBufferToBase64(await file.arrayBuffer()), filename },
    };
  }
  if (file.type === "application/pdf" || lower.endsWith(".pdf")) {
    return {
      name: filename, sizeBytes: file.size, kindLabel: "PDF 文档",
      payload: { kind: "pdf", dataBase64: arrayBufferToBase64(await file.arrayBuffer()), filename },
    };
  }
  const text = await file.text();
  if (file.type === "text/csv" || lower.endsWith(".csv")) {
    return { name: filename, sizeBytes: file.size, kindLabel: "CSV 表格", payload: { kind: "table", format: "csv", text, filename } };
  }
  if (file.type === "text/tab-separated-values" || lower.endsWith(".tsv")) {
    return { name: filename, sizeBytes: file.size, kindLabel: "TSV 表格", payload: { kind: "table", format: "tsv", text, filename } };
  }
  const isMd = lower.endsWith(".md") || lower.endsWith(".markdown") || file.type === "text/markdown";
  return {
    name: filename, sizeBytes: file.size, kindLabel: isMd ? "Markdown 文档" : "文本文档",
    payload: { kind: "text", format: isMd ? "markdown" : "text", text, filename },
  };
}

async function pickLocalFile(
  opts: { readonly accept: string; readonly pickerTypes?: Array<{ description?: string; accept: Record<string, string[]> }> },
  onFile: (file: File) => Promise<void> | void,
): Promise<void> {
  const showOpenFilePicker = typeof window !== "undefined" ? (window as PickerCapableWindow).showOpenFilePicker : undefined;
  if (typeof showOpenFilePicker === "function") {
    try {
      const handles = await showOpenFilePicker({ multiple: false, ...(opts.pickerTypes ? { types: opts.pickerTypes } : {}) });
      const file = await handles[0]?.getFile();
      if (file) await onFile(file);
      return;
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
    }
  }
  if (typeof document === "undefined") return;
  const picker = document.createElement("input");
  picker.type = "file";
  picker.accept = opts.accept;
  picker.onchange = () => {
    const file = picker.files?.[0];
    if (file) void onFile(file);
  };
  picker.click();
}

export function QuickCaptureModal({
  open, onOpenChange, spaces, activeSpaceId, initialTab = "voice",
  onOpenNote, onSendToSilan, onCaptureComplete, onToast,
}: QuickCaptureModalProps) {
  const [activeTab, setActiveTab] = useState<QuickCaptureTab>(initialTab);
  const [targetSpaceId, setTargetSpaceId] = useState<string>(() =>
    activeSpaceId && spaces.some((s) => s.id === activeSpaceId) ? activeSpaceId : (spaces[0]?.id ?? ""),
  );

  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [capturedAudio, setCapturedAudio] = useState<CapturedAudioFile | null>(null);
  const [audioTitle, setAudioTitle] = useState("");
  const [persistNote, setPersistNote] = useState(true);
  const [createCommitments, setCreateCommitments] = useState(true);
  const [submittingAudio, setSubmittingAudio] = useState(false);
  const [audioResult, setAudioResult] = useState<AudioMemoResponse | null>(null);
  const [asrUnconfiguredMsg, setAsrUnconfiguredMsg] = useState<string | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const [draggingFile, setDraggingFile] = useState(false);
  const [capturedFile, setCapturedFile] = useState<CapturedAttachmentFile | null>(null);
  const [quickPasteText, setQuickPasteText] = useState("");
  const [parsingFile, setParsingFile] = useState(false);
  const [parsedResult, setParsedResult] = useState<ParseAttachmentsResponse | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [savingNote, setSavingNote] = useState(false);

  const spaceOptions = useMemo(() => spaces.map((sp) => ({ value: sp.id, label: sp.name })), [spaces]);
  const canRecordAudio =
    typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia) && typeof MediaRecorder !== "undefined";

  useEffect(() => { if (open) setActiveTab(initialTab); }, [initialTab, open]);
  useEffect(() => {
    if (targetSpaceId && spaces.some((s) => s.id === targetSpaceId)) return;
    setTargetSpaceId(activeSpaceId && spaces.some((s) => s.id === activeSpaceId) ? activeSpaceId : (spaces[0]?.id ?? ""));
  }, [activeSpaceId, spaces, targetSpaceId]);

  const stopMediaTracks = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
    recorderRef.current = null;
  }, []);

  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => setRecordSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [recording]);

  useEffect(() => {
    if (!open && recording) {
      recorderRef.current?.stop();
      stopMediaTracks();
      setRecording(false);
    }
  }, [open, recording, stopMediaTracks]);

  useEffect(() => () => stopMediaTracks(), [stopMediaTracks]);

  const handleLoadAudioFile = useCallback(async (file: File) => {
    setAudioError(null); setAsrUnconfiguredMsg(null); setAudioResult(null);
    try {
      const base64 = arrayBufferToBase64(await file.arrayBuffer());
      const mimeType = resolveAudioMimeType(file.type, file.name);
      setCapturedAudio({ name: file.name, mimeType, base64, sizeBytes: file.size });
      setAudioTitle((prev) => prev.trim() || file.name.replace(/\.[^.]+$/, ""));
    } catch (err) {
      setAudioError(err instanceof Error ? err.message : "读取音频文件失败");
    }
  }, []);

  const handleStartRecording = async () => {
    if (!canRecordAudio) return setAudioError("当前浏览器暂不支持麦克风录制，请直接选择本地音频文件。");
    setAudioError(null); setAsrUnconfiguredMsg(null); setAudioResult(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const preferred = typeof MediaRecorder.isTypeSupported === "function"
        ? (["audio/webm", "audio/ogg", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t)) ?? "")
        : "";
      const recorder = preferred ? new MediaRecorder(stream, { mimeType: preferred }) : new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (ev) => { if (ev.data?.size > 0) chunksRef.current.push(ev.data); };
      recorder.onstop = () => {
        const mimeType = resolveAudioMimeType(recorder.mimeType || preferred || "audio/webm", "recording.webm");
        const blob = new Blob(chunksRef.current, { type: mimeType });
        stopMediaTracks();
        setRecording(false);
        if (blob.size === 0) return;
        void blob.arrayBuffer().then((buf) => {
          setCapturedAudio({
            name: `语音快记_${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}.webm`,
            mimeType, base64: arrayBufferToBase64(buf), sizeBytes: blob.size,
          });
        });
      };
      recorderRef.current = recorder;
      setRecordSeconds(0);
      recorder.start();
      setRecording(true);
    } catch (err) {
      stopMediaTracks();
      setRecording(false);
      setAudioError(err instanceof Error ? `无法启动麦克风：${err.message}` : "无法访问麦克风，请检查浏览器权限或改选本地音频文件。");
    }
  };

  const handleStopRecording = () => {
    if (recorderRef.current && recorderRef.current.state !== "inactive") recorderRef.current.stop();
    else { stopMediaTracks(); setRecording(false); }
  };

  const handleSubmitVoiceMemo = async () => {
    if (!capturedAudio) return;
    if (!targetSpaceId) return setAudioError("请先选择一个目标空间再保存语音纪要。");
    setSubmittingAudio(true); setAudioError(null); setAsrUnconfiguredMsg(null);
    try {
      const res = await createSpaceAudioMemo(targetSpaceId, {
        audioBase64: capturedAudio.base64, mimeType: capturedAudio.mimeType, locale: "zh",
        ...(audioTitle.trim() ? { title: audioTitle.trim() } : {}),
        persistNote, createCommitments,
      });
      setAudioResult(res);
      onCaptureComplete?.(targetSpaceId);
      onToast?.("语音纪要已转写并整理完成");
    } catch (err) {
      if (isAsrUnconfiguredError(err)) {
        setAsrUnconfiguredMsg("当前后台尚未配置语音转写服务（ASR），暂时无法将音频转为文字。你可以在「设置 → 模型」配置语音转写提供方，或切换到「文件解析」直接整理文档与文本。");
      } else {
        setAudioError(err instanceof Error ? err.message : "语音纪要转写失败，请重试");
      }
    } finally { setSubmittingAudio(false); }
  };

  const handleLoadAttachmentFile = useCallback(async (file: File) => {
    setFileError(null); setParsedResult(null);
    try { setCapturedFile(await readFileIntoAttachment(file)); }
    catch (err) { setFileError(err instanceof Error ? err.message : "读取本地文件失败"); }
  }, []);

  const handleDropFile = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDraggingFile(false);
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    if (activeTab === "voice") void handleLoadAudioFile(file);
    else void handleLoadAttachmentFile(file);
  };

  const handleParseAttachment = async () => {
    const payload: RuntimeAttachmentInputPayload | null =
      capturedFile?.payload ??
      (quickPasteText.trim() ? { kind: "text", format: "text", text: quickPasteText.trim(), filename: "快记文本.txt" } : null);
    if (!payload) return;
    setParsingFile(true); setFileError(null);
    try {
      const res = await parseMultimodalAttachments([payload]);
      setParsedResult(res);
      onToast?.(`已解析 ${res.attachments.length} 份附件内容`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "附件解析失败";
      setFileError(msg.includes("SecretPasteBlocked") ? "检测到内容中包含疑似密钥或敏感凭据，已由本地防泄露检查拦截。请移除敏感信息后再解析。" : msg);
    } finally { setParsingFile(false); }
  };

  const handleSaveParsedToNote = async () => {
    if (!parsedResult?.dynamicContextBlock || !targetSpaceId) return;
    setSavingNote(true); setFileError(null);
    try {
      const title = capturedFile ? `解析 · ${capturedFile.name}` : "文件解析摘录";
      const created = await silanApi.createNote(targetSpaceId, {
        title, blocks: [{ kind: "paragraph", content: parsedResult.dynamicContextBlock }],
      });
      onCaptureComplete?.(targetSpaceId);
      onToast?.(`已存入空间笔记「${created.note.title}」`);
      onOpenNote?.(targetSpaceId, created.note.id);
    } catch (err) {
      setFileError(err instanceof Error ? err.message : "保存为空间笔记失败");
    } finally { setSavingNote(false); }
  };

  const copyText = (text: string, label: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(() => onToast?.(`已复制${label}`), () => onToast?.(`无法自动复制${label}`));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="快速收集" width="md">
      <div className="p-6 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <Tabs
            ariaLabel="快速收集模式" variant="pill" size="sm"
            value={activeTab} onValueChange={(next) => setActiveTab(next as QuickCaptureTab)}
            items={[
              { value: "voice", label: "语音快记", icon: "rss" },
              { value: "file", label: "文件解析", icon: "filePlus" },
            ]}
          />
          {spaceOptions.length > 0 ? (
            <div className="w-full sm:w-48 shrink-0">
              <Combobox
                ariaLabel="目标空间" size="sm" allowCustomValue={false} prefixIcon="folder"
                value={targetSpaceId} onValueChange={(next) => { if (next) setTargetSpaceId(next); }}
                options={spaceOptions} placeholder="选择目标空间" emptyMessage="无匹配空间"
              />
            </div>
          ) : null}
        </div>

        {activeTab === "voice" ? (
          <div className="space-y-4">
            {asrUnconfiguredMsg ? (
              <ErrorBanner tone="confirm" title="语音转写服务尚未配置" message={asrUnconfiguredMsg} retryLabel="改用文件解析" onRetry={() => setActiveTab("file")} onDismiss={() => setAsrUnconfiguredMsg(null)} />
            ) : null}
            {audioError ? <ErrorBanner title="语音收集提示" message={audioError} onDismiss={() => setAudioError(null)} /> : null}

            <div
              onDragOver={(e) => { e.preventDefault(); setDraggingFile(true); }}
              onDragLeave={() => setDraggingFile(false)}
              onDrop={handleDropFile}
              className={`rounded-control bg-recessed p-6 text-center space-y-4 border transition-colors ${draggingFile ? "border-accent" : "border-hairline"}`}
            >
              {recording ? (
                <div className="space-y-3">
                  <div className="inline-flex items-center gap-2">
                    <Badge tone="danger" size="sm" dot>正在录音</Badge>
                    <span className="font-mono text-ui font-semibold text-ink tabular-nums">{formatElapsed(recordSeconds)}</span>
                  </div>
                  <div>
                    <Button variant="danger" size="sm" onClick={handleStopRecording}><Icon name="stop" size="sm" />停止录音</Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <Button variant="primary" size="sm" disabled={!canRecordAudio} onClick={() => void handleStartRecording()}>
                      <Icon name="play" size="sm" />{canRecordAudio ? "开始录音" : "当前环境不支持麦克风"}
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => void pickLocalFile({ accept: AUDIO_ACCEPT, pickerTypes: AUDIO_PICKER_TYPES }, handleLoadAudioFile)}>
                      <Icon name="folderOpen" size="sm" />选择本地音频
                    </Button>
                  </div>
                  <p className="text-micro text-ink-muted">支持拖入 WebM / WAV / MP3 / M4A / OGG</p>
                </div>
              )}

              {capturedAudio ? (
                <div className="pt-3 border-t border-hairline flex items-center justify-between gap-2 text-left">
                  <div className="flex items-center gap-2 min-w-0">
                    <Badge tone="accent" size="xs">{capturedAudio.mimeType.replace("audio/", "").toUpperCase()}</Badge>
                    <span className="text-caption font-medium text-ink truncate">{capturedAudio.name}</span>
                    <span className="text-micro text-ink-muted tabular-nums shrink-0">{formatByteSize(capturedAudio.sizeBytes)}</span>
                  </div>
                  <Button variant="ghost" size="icon" aria-label="移除已选音频" onClick={() => setCapturedAudio(null)}><Icon name="x" size="sm" /></Button>
                </div>
              ) : null}
            </div>

            <Input label="纪要标题（可选）" aria-label="语音纪要标题" size="sm" value={audioTitle} onValueChange={setAudioTitle} placeholder="例如：与设计师沟通秋季封面方向" />

            <div className="rounded-control bg-recessed p-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-caption text-ink-secondary">自动沉淀为空间动态笔记</span>
                <Switch ariaLabel="自动沉淀为空间动态笔记" checked={persistNote} onCheckedChange={setPersistNote} />
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-caption text-ink-secondary">自动提取待跟进事项</span>
                <Switch ariaLabel="自动提取待跟进事项" checked={createCommitments} onCheckedChange={setCreateCommitments} />
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>取消</Button>
              <Button variant="primary" size="sm" disabled={submittingAudio || recording || !capturedAudio || !targetSpaceId} onClick={() => void handleSubmitVoiceMemo()}>
                <Icon name={submittingAudio ? "loader" : "sparkles"} size="sm" className={submittingAudio ? "animate-spin" : undefined} />
                {submittingAudio ? "转写整理中…" : "转写并整理"}
              </Button>
            </div>

            {audioResult ? (
              <div className="pt-4 border-t border-hairline space-y-3" aria-label="语音纪要结果">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="success" size="xs">转写完成</Badge>
                  <Badge tone="neutral" size="xs" className="tabular-nums">决议 {audioResult.decisions.length} 项</Badge>
                  <Badge tone="neutral" size="xs" className="tabular-nums">跟进 {audioResult.commitments.length} 项</Badge>
                </div>
                <Textarea aria-label="语音转写正文" rows={4} readOnly value={audioResult.cleanedText || audioResult.transcript} />
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="secondary" size="xs" onClick={() => copyText(audioResult.cleanedText || audioResult.transcript, "转写文字")}><Icon name="copy" size="sm" />复制文字</Button>
                  {audioResult.noteId && onOpenNote && targetSpaceId ? (
                    <Button variant="primary" size="xs" onClick={() => { onOpenNote(targetSpaceId, audioResult.noteId!); onOpenChange(false); }}>
                      打开生成的笔记<Icon name="arrowRight" size="sm" />
                    </Button>
                  ) : null}
                  {onSendToSilan ? (
                    <Button variant="ghost" size="xs" onClick={() => { onSendToSilan(audioResult.cleanedText || audioResult.transcript, targetSpaceId || undefined); onOpenChange(false); }}>
                      发给 Silan 整理
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="space-y-4">
            {fileError ? <ErrorBanner title="文件解析提示" message={fileError} onDismiss={() => setFileError(null)} /> : null}

            <div
              onDragOver={(e) => { e.preventDefault(); setDraggingFile(true); }}
              onDragLeave={() => setDraggingFile(false)}
              onDrop={handleDropFile}
              className={`rounded-control bg-recessed p-6 text-center space-y-3 border transition-colors ${draggingFile ? "border-accent" : "border-hairline"}`}
            >
              <div className="flex justify-center">
                <Button variant="secondary" size="sm" onClick={() => void pickLocalFile({ accept: FILE_ACCEPT, pickerTypes: FILE_PICKER_TYPES }, handleLoadAttachmentFile)}>
                  <Icon name="folderOpen" size="sm" />选择本地文件
                </Button>
              </div>
              <p className="text-micro text-ink-muted">支持拖入 CSV / TSV / PDF / Markdown / 图片</p>

              {capturedFile ? (
                <div className="pt-3 border-t border-hairline flex items-center justify-between gap-2 text-left">
                  <div className="flex items-center gap-2 min-w-0">
                    <Badge tone="accent" size="xs">{capturedFile.kindLabel}</Badge>
                    <span className="text-caption font-medium text-ink truncate">{capturedFile.name}</span>
                    <span className="text-micro text-ink-muted tabular-nums shrink-0">{formatByteSize(capturedFile.sizeBytes)}</span>
                  </div>
                  <Button variant="ghost" size="icon" aria-label="移除已选文件" onClick={() => { setCapturedFile(null); setParsedResult(null); }}><Icon name="x" size="sm" /></Button>
                </div>
              ) : null}
            </div>

            {!capturedFile ? (
              <Textarea label="或直接粘贴文本 / 表格内容" aria-label="待解析文本内容" rows={3} value={quickPasteText} onValueChange={setQuickPasteText} placeholder="可选：直接粘贴一段文字或 CSV 表格内容进行快速提取…" />
            ) : null}

            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>取消</Button>
              <Button variant="primary" size="sm" disabled={parsingFile || (!capturedFile && !quickPasteText.trim())} onClick={() => void handleParseAttachment()}>
                <Icon name={parsingFile ? "loader" : "sparkles"} size="sm" className={parsingFile ? "animate-spin" : undefined} />
                {parsingFile ? "正在解析…" : "开始解析"}
              </Button>
            </div>

            {parsedResult ? (
              <div className="pt-4 border-t border-hairline space-y-3" aria-label="附件解析结果">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="success" size="xs" className="tabular-nums">已解析 {parsedResult.attachments.length} 项</Badge>
                  {parsedResult.imageCount > 0 ? <Badge tone="neutral" size="xs" className="tabular-nums">图片 {parsedResult.imageCount} 张</Badge> : null}
                  {parsedResult.attachments.map((att, idx) =>
                    att.kind === "table" ? (
                      <Badge key={idx} tone="neutral" size="xs" className="tabular-nums">{att.rowCount} 行 × {att.columnCount} 列</Badge>
                    ) : att.kind === "pdf" && att.isScannedImageOnly ? (
                      <Badge key={idx} tone="confirm" size="xs">扫描版 PDF（建议 OCR 处理）</Badge>
                    ) : null,
                  )}
                </div>
                {parsedResult.dynamicContextBlock ? <Textarea aria-label="文件解析摘要" rows={5} readOnly value={parsedResult.dynamicContextBlock} /> : null}
                <div className="flex flex-wrap items-center gap-2">
                  {parsedResult.dynamicContextBlock ? (
                    <Button variant="secondary" size="xs" onClick={() => copyText(parsedResult.dynamicContextBlock, "解析摘要")}><Icon name="copy" size="sm" />复制摘要</Button>
                  ) : null}
                  {targetSpaceId && parsedResult.dynamicContextBlock ? (
                    <Button variant="primary" size="xs" disabled={savingNote} onClick={() => void handleSaveParsedToNote()}>{savingNote ? "保存中…" : "存入空间笔记"}</Button>
                  ) : null}
                  {onSendToSilan && parsedResult.dynamicContextBlock ? (
                    <Button variant="ghost" size="xs" onClick={() => { onSendToSilan(parsedResult.dynamicContextBlock, targetSpaceId || undefined); onOpenChange(false); }}>发给 Silan 继续处理</Button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </Dialog>
  );
}
