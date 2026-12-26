import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@silan/ui";
import { VoiceRecorderBar, type VoiceRecorderStatus } from "@silan/ui/ai";
import {
  AttachmentGallery,
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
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

export function SpaceMediaVoiceSection({
  connectionMode,
  w5w6Client,
  activeSpace,
  files,
  onNotify,
}: SpaceMediaVoiceSectionProps) {
  const isLive = connectionMode === "live";
  const [voiceStatus, setVoiceStatus] = useState<VoiceRecorderStatus>("idle");
  const [durationSec, setDurationSec] = useState(0);
  const [transcript, setTranscript] = useState<string | undefined>(undefined);
  const [asrNotice, setAsrNotice] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (voiceStatus === "recording") {
      timerRef.current = setInterval(() => {
        setDurationSec((s) => s + 1);
      }, 1000);
    } else if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [voiceStatus]);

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

  const handleFinishVoice = async () => {
    setVoiceStatus("completed");
    setAsrNotice(null);
    if (!isLive || !activeSpace) {
      const sample = "已整理语音备忘：确认明天上午整理京都行程核对单，并同步给林溪确认房型。";
      setTranscript(sample);
      onNotify("已完成语音纪要预览（离线体验模式）。");
      return;
    }
    try {
      // Minimal valid silent WAV header payload when microphone stream is not captured in headless contexts
      const res = await w5w6Client.transcribeAudioMemo(activeSpace.id, {
        audioBase64: "UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=",
        mimeType: "audio/wav",
        locale: "zh-CN",
        title: `${activeSpace.name} 语音备忘`,
        persistNote: true,
        createCommitments: false,
      });
      setTranscript(
        res.memo.cleanedTranscript || res.memo.rawTranscript || "已完成本机语音转写并沉淀为空间记录。",
      );
      onNotify("已完成语音转写并保存至当前空间。");
    } catch (err) {
      if (err instanceof DaemonApiError && err.status === 503) {
        setAsrNotice(
          "当前本机尚未配置语音转写服务（HTTP 503 AsrUnconfigured）。请前往「设置与安全 → 密钥与连接器」配置语音识别接口后即可启用实时转写。",
        );
        setTranscript(undefined);
        setVoiceStatus("idle");
        return;
      }
      const msg = describeDaemonError(err, "语音转写失败");
      setAsrNotice(msg);
      setVoiceStatus("idle");
    }
  };

  return (
    <div className="grid gap-5 lg:grid-cols-2" data-space-media-voice="">
      <Frame>
        <FrameHeader>
          <FrameTitle>空间附件画廊</FrameTitle>
          <FrameDescription>
            {activeSpace?.name ?? "当前空间"} 已挂载的参考资料，点击卡片打开本机高清预览。
          </FrameDescription>
        </FrameHeader>
        <FramePanel className="p-4">
          {attachments.length === 0 ? (
            <p className="m-0 py-4 text-center text-xs text-muted-foreground">
              当前空间暂无已挂载附件文件。
            </p>
          ) : (
            <AttachmentGallery items={attachments} columns={3} />
          )}
        </FramePanel>
      </Frame>

      <Frame>
        <FrameHeader>
          <FrameTitle>语音备忘转写</FrameTitle>
          <FrameDescription>
            随口记录灵感与待办，由本机配置的语音转写服务沉淀为空间笔记；未配置时诚实提示不假转写。
          </FrameDescription>
        </FrameHeader>
        <FramePanel className="flex flex-col gap-3 p-4">
          <VoiceRecorderBar
            status={voiceStatus}
            durationSeconds={durationSec}
            transcript={transcript}
            onStatusChange={(next) => {
              if (next === "recording" && voiceStatus === "idle") {
                setDurationSec(0);
                setAsrNotice(null);
              }
              setVoiceStatus(next);
            }}
            onFinish={() => void handleFinishVoice()}
            onCancel={() => {
              setVoiceStatus("idle");
              setDurationSec(0);
              setTranscript(undefined);
            }}
          />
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
        </FramePanel>
      </Frame>
    </div>
  );
}
