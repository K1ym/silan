import { Check, Mic, Pause, Play, X } from "lucide-react";
import { useState } from "react";
import { cn } from "../../lib/utils.ts";

export type VoiceRecorderStatus = "idle" | "recording" | "paused" | "completed";

export interface VoiceRecorderBarProps {
  status?: VoiceRecorderStatus;
  defaultStatus?: VoiceRecorderStatus;
  onStatusChange?: (status: VoiceRecorderStatus) => void;
  durationSeconds?: number;
  levels?: readonly number[];
  transcript?: string;
  onFinish?: () => void;
  onCancel?: () => void;
  className?: string;
}

const DEFAULT_LEVELS = [
  0.26, 0.54, 0.82, 0.44, 0.68, 0.96, 0.58, 0.36, 0.78, 0.9,
  0.48, 0.62, 0.85, 0.4, 0.72, 0.52, 0.32, 0.6,
];

function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function VoiceRecorderBar({
  status: controlledStatus,
  defaultStatus = "recording",
  onStatusChange,
  durationSeconds = 84,
  levels = DEFAULT_LEVELS,
  transcript,
  onFinish,
  onCancel,
  className,
}: VoiceRecorderBarProps) {
  const [uncontrolledStatus, setUncontrolledStatus] = useState<VoiceRecorderStatus>(defaultStatus);
  const status = controlledStatus !== undefined ? controlledStatus : uncontrolledStatus;

  const setStatus = (next: VoiceRecorderStatus) => {
    if (controlledStatus === undefined) setUncontrolledStatus(next);
    onStatusChange?.(next);
  };

  const statusText =
    status === "recording"
      ? "正在录音并实时转写"
      : status === "paused"
        ? "已暂停录音"
        : status === "completed"
          ? "已完成语音纪要"
          : "点击开始语音记录";

  return (
    <div
      data-slot="voice-recorder-bar"
      data-status={status}
      className={cn(
        "flex flex-col overflow-hidden rounded-[14px] border border-border/80 bg-card text-card-foreground shadow-card",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden="true"
            className={cn(
              "inline-flex size-7 shrink-0 items-center justify-center rounded-full border",
              status === "recording"
                ? "border-destructive/30 bg-destructive/10 text-destructive-foreground"
                : "border-border bg-surface-subtle text-muted-foreground",
            )}
          >
            <Mic className="size-3.5" />
          </span>

          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-medium text-foreground">{statusText}</span>
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                {formatDuration(durationSeconds)}
              </span>
            </div>
            <div className="flex h-4 items-center gap-[3px]" aria-hidden="true">
              {levels.map((lv, i) => {
                const heightPct = status === "idle" ? 20 : Math.max(18, Math.round(lv * 100));
                return (
                  <span
                    key={i}
                    style={{ height: `${heightPct}%` }}
                    className={cn(
                      "w-[3px] rounded-full transition-[height,background-color] duration-200",
                      status === "recording" ? "bg-foreground/75" : "bg-muted-foreground/35",
                    )}
                  />
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {status === "recording" ? (
            <button
              type="button"
              aria-label="暂停录音"
              onClick={() => setStatus("paused")}
              className="inline-flex h-7.5 cursor-pointer items-center gap-1 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-foreground shadow-keycap-secondary transition-colors hover:bg-accent"
            >
              <Pause className="size-3.5" aria-hidden="true" />
              <span>暂停</span>
            </button>
          ) : (
            <button
              type="button"
              aria-label={status === "paused" ? "继续录音" : "开始录音"}
              onClick={() => setStatus("recording")}
              className="inline-flex h-7.5 cursor-pointer items-center gap-1 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-foreground shadow-keycap-secondary transition-colors hover:bg-accent"
            >
              <Play className="size-3.5" aria-hidden="true" />
              <span>{status === "paused" ? "继续" : "开始"}</span>
            </button>
          )}

          {status !== "completed" && status !== "idle" ? (
            <button
              type="button"
              aria-label="完成并生成纪要"
              onClick={() => {
                setStatus("completed");
                onFinish?.();
              }}
              className="inline-flex h-7.5 cursor-pointer items-center gap-1 rounded-md bg-keycap-primary px-2.5 text-xs font-medium text-primary-foreground shadow-keycap-primary transition-opacity hover:opacity-92"
            >
              <Check className="size-3.5" aria-hidden="true" />
              <span>完成</span>
            </button>
          ) : null}

          {onCancel ? (
            <button
              type="button"
              aria-label="取消录音"
              onClick={() => {
                setStatus("idle");
                onCancel();
              }}
              className="inline-flex size-7.5 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      {transcript ? (
        <div
          data-slot="voice-recorder-transcript"
          className="border-t border-border/65 bg-card-footer px-4 py-2.5 text-[13px] leading-relaxed text-muted-foreground"
        >
          <span className="mr-1.5 text-[11px] font-medium text-foreground/75">实时转写</span>
          <span>{transcript}</span>
        </div>
      ) : null}
    </div>
  );
}
