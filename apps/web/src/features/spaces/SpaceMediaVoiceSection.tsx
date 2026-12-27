import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Icon } from "@silan/ui";
import { VoiceRecorderBar, type VoiceRecorderStatus } from "@silan/ui/ai";
import {
  AttachmentGallery,
  type AttachmentItem,
  type AttachmentKind,
  type AttachmentTone,
} from "@silan/ui/components";
import { describeDaemonError } from "../../transport/live-actions.ts";
import { DaemonApiError } from "../../transport/types.ts";
import type { SilanW5W6Client } from "../../transport/w5w6-client.ts";
import type { ConnectionMode, WorkbenchFileItem, WorkbenchSpaceItem } from "../../workbench/types.ts";

export interface SpaceMediaVoiceSectionProps {
  connectionMode: ConnectionMode;
  w5w6Client: SilanW5W6Client;
  activeSpace: WorkbenchSpaceItem | null;
  files: readonly WorkbenchFileItem[];
  mode?: "voice" | "attachments" | "both";
  onNotify: (message: string) => void;
}

const TONES: readonly AttachmentTone[] = ["mist", "warm", "sage", "stone"];

function inferAttachmentKind(name: string): AttachmentKind {
  const lower = name.toLowerCase();
  if (/\.(png|jpg|jpeg|webp|gif|svg)$/.test(lower)) return "image";
  if (/\.(csv|xlsx|xls|tsv)$/.test(lower)) return "sheet";
  if (/\.(mp3|wav|m4a|webm|ogg)$/.test(lower)) return "audio";
  return "pdf";
}

function normalizeAudioMime(
  raw: string,
): "audio/flac" | "audio/mp4" | "audio/mpeg" | "audio/ogg" | "audio/wav" | "audio/webm" {
  const base = raw.toLowerCase().split(";", 1)[0]?.trim() ?? "";
  if (base === "audio/wav" || base === "audio/x-wav") return "audio/wav";
  if (base === "audio/mpeg" || base === "audio/mp3") return "audio/mpeg";
  if (base === "audio/mp4" || base === "audio/m4a" || base === "audio/x-m4a") return "audio/mp4";
  if (base === "audio/ogg") return "audio/ogg";
  if (base === "audio/flac") return "audio/flac";
  return "audio/webm";
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error("读取音频数据失败"));
    reader.readAsDataURL(blob);
  });
}

/**
 * [M4] Real Audio Capture & Local Audio File Upload + Attachment Preview:
 * - Uses genuine browser MediaRecorder when microphone is available, or lets user pick a real audio file.
 * - NEVER fabricates an empty 44-byte silent WAV header!
 * - Handles HTTP 503 speech-to-text unconfigured with calm honest Chinese guidance.
 */
export function SpaceMediaVoiceSection({
  connectionMode,
  w5w6Client,
  activeSpace,
  files,
  mode = "both",
  onNotify,
}: SpaceMediaVoiceSectionProps) {
  const isLive = connectionMode === "live";
  const [voiceStatus, setVoiceStatus] = useState<VoiceRecorderStatus>("idle");
  const [durationSec, setDurationSec] = useState(0);
  const [transcript, setTranscript] = useState<string | undefined>(undefined);
  const [asrNotice, setAsrNotice] = useState<string | null>(null);
  const [selectedAudioFile, setSelectedAudioFile] = useState<File | null>(null);
  const [uploadingFile, setUploadingFile] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    if (voiceStatus !== "recording") return;
    const timer = window.setInterval(() => {
      setDurationSec((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [voiceStatus]);

  useEffect(() => {
    return () => {
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
      mediaRecorderRef.current = null;
    };
  }, []);

  const attachments = useMemo<AttachmentItem[]>(() => {
    return files.slice(0, 6).map((f, idx) => ({
      id: f.id,
      name: f.name,
      kind: inferAttachmentKind(f.name),
      sizeLabel: f.sizeLabel,
      metaLabel: f.updatedLabel,
      summary: f.path,
      previewLines: f.previewText
        ? f.previewText.split(/\r?\n/).filter(Boolean).slice(0, 4)
        : undefined,
      tone: TONES[idx % TONES.length],
    }));
  }, [files]);

  const stopTracks = () => {
    mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    mediaStreamRef.current = null;
    mediaRecorderRef.current = null;
  };

  const startLiveRecording = async () => {
    setAsrNotice(null);
    setTranscript(undefined);
    chunksRef.current = [];
    if (!isLive) {
      setDurationSec(0);
      setVoiceStatus("recording");
      return;
    }
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setAsrNotice("当前浏览器不支持直接麦克风录音，请点击下方「选择音频」上传本地真实录音。");
      setVoiceStatus("idle");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      mediaStreamRef.current = stream;
      mediaRecorderRef.current = recorder;
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.start();
      setDurationSec(0);
      setVoiceStatus("recording");
    } catch {
      setAsrNotice("未获得麦克风访问权限，请允许麦克风或直接选择本地音频文件上传。");
      setVoiceStatus("idle");
    }
  };

  const uploadRealAudioBlob = async (blob: Blob) => {
    if (!activeSpace) {
      setAsrNotice("请先选择一个空间后再上传语音。");
      setVoiceStatus("idle");
      return;
    }
    if (blob.size === 0) {
      setAsrNotice("未采集到有效音频内容，请重新录制或选择本地音频文件。");
      setVoiceStatus("idle");
      return;
    }
    setAsrNotice(null);
    try {
      const audioBase64 = await blobToBase64(blob);
      const mimeType = normalizeAudioMime(blob.type);
      const res = await w5w6Client.transcribeAudioMemo(activeSpace.id, {
        audioBase64,
        mimeType,
        locale: "zh-CN",
        title: `${activeSpace.name} 语音备忘`,
        persistNote: true,
        createCommitments: false,
      });
      const text = res.memo.cleanedTranscript || res.memo.rawTranscript;
      setTranscript(text || "已完成转写并保存到当前空间。");
      setVoiceStatus("completed");
      setSelectedAudioFile(null);
      onNotify("语音已转写并保存到当前空间。");
    } catch (err) {
      if (err instanceof DaemonApiError && err.status === 503) {
        setVoiceStatus("idle");
        setTranscript(undefined);
        setAsrNotice("本机尚未配置语音转写服务。可在「设置 → 连接与扩展」完成配置后再试。");
        onNotify("本机尚未配置语音转写服务。");
      } else {
        const msg = describeDaemonError(err, "语音转写失败");
        setVoiceStatus("idle");
        setAsrNotice(msg);
        onNotify(msg);
      }
    }
  };

  const handleFinishVoice = async () => {
    setAsrNotice(null);
    if (!isLive) {
      setVoiceStatus("completed");
      setTranscript("下周优先整理阅读清单与行程确认，完成后同步到今日待办。");
      onNotify("语音备忘已整理（预览模式）。");
      return;
    }
    const recorder = mediaRecorderRef.current;
    if (!recorder) {
      if (selectedAudioFile) {
        await uploadRealAudioBlob(selectedAudioFile);
        return;
      }
      setVoiceStatus("idle");
      setAsrNotice("未检测到正在进行的真实录音，请开启麦克风录制或选择本地音频文件。");
      return;
    }
    const recordedBlob = await new Promise<Blob>((resolve) => {
      recorder.onstop = () => {
        const mime = recorder.mimeType || "audio/webm";
        resolve(new Blob(chunksRef.current, { type: mime }));
      };
      if (recorder.state !== "inactive") {
        recorder.stop();
      } else {
        resolve(new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" }));
      }
    });
    stopTracks();
    await uploadRealAudioBlob(recordedBlob);
  };

  const handleUploadSelectedFile = async () => {
    if (!selectedAudioFile || uploadingFile) return;
    if (!isLive) {
      setTranscript(`已载入「${selectedAudioFile.name}」（预览模式）。`);
      setVoiceStatus("completed");
      return;
    }
    setUploadingFile(true);
    try {
      await uploadRealAudioBlob(selectedAudioFile);
    } finally {
      setUploadingFile(false);
    }
  };

  return (
    <div data-space-media-voice="" className="flex flex-col gap-4">
      {mode === "attachments" || mode === "both" ? (
        <div className="flex flex-col gap-2">
          {attachments.length === 0 ? (
            <p className="m-0 rounded-xl border border-dashed border-border-hairline px-4 py-8 text-center text-xs text-muted-foreground">
              当前空间暂无附件。
            </p>
          ) : (
            <AttachmentGallery items={attachments} columns={3} />
          )}
        </div>
      ) : null}

      {mode === "voice" || mode === "both" ? (
        <div className="flex flex-col gap-3">
          <VoiceRecorderBar
            status={voiceStatus}
            durationSeconds={durationSec}
            transcript={transcript}
            onStatusChange={(next: VoiceRecorderStatus) => {
              if (next === "recording" && voiceStatus === "idle") {
                void startLiveRecording();
                return;
              }
              if (next === "paused" && mediaRecorderRef.current?.state === "recording") {
                mediaRecorderRef.current.pause();
              } else if (next === "recording" && mediaRecorderRef.current?.state === "paused") {
                mediaRecorderRef.current.resume();
              }
              setVoiceStatus(next);
            }}
            onFinish={() => void handleFinishVoice()}
            onCancel={() => {
              stopTracks();
              chunksRef.current = [];
              setVoiceStatus("idle");
              setDurationSec(0);
              setTranscript(undefined);
            }}
          />

          {/* Real local audio file fallback — never sends fake empty bytes */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-hairline bg-muted/30 px-3 py-2 text-xs">
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*"
              className="hidden"
              data-voice-audio-file-input=""
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                setSelectedAudioFile(file);
                setAsrNotice(null);
              }}
            />
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              {selectedAudioFile
                ? `已选择：${selectedAudioFile.name}`
                : "或上传本地音频文件（MP3 / M4A / WAV / WebM）"}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button size="sm" variant="ghost" onClick={() => fileInputRef.current?.click()}>
                选择音频
              </Button>
              {selectedAudioFile ? (
                <Button
                  size="sm"
                  variant="primary"
                  loading={uploadingFile}
                  data-voice-upload-file-btn=""
                  onClick={() => void handleUploadSelectedFile()}
                >
                  转写
                </Button>
              ) : null}
            </div>
          </div>

          {asrNotice ? (
            <div
              role="status"
              data-asr-unconfigured-notice=""
              className="flex items-start gap-2 rounded-xl border border-warning-border bg-warning-bg px-3.5 py-2.5 text-xs leading-relaxed text-warning-text"
            >
              <Icon name="info" size="xs" className="mt-0.5 shrink-0" />
              <span>{asrNotice}</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
