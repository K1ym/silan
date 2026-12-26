import {
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  FileText,
  Headphones,
  Image as ImageIcon,
  Maximize2,
} from "lucide-react";
import type { KeyboardEvent } from "react";
import { useState } from "react";
import { cn } from "../../lib/utils.ts";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../coss/dialog.tsx";

export type AttachmentKind = "image" | "pdf" | "sheet" | "audio";
export type AttachmentTone = "mist" | "warm" | "sage" | "stone";

export interface AttachmentItem {
  readonly id: string;
  readonly name: string;
  readonly kind: AttachmentKind;
  readonly sizeLabel: string;
  readonly metaLabel?: string;
  readonly summary?: string;
  readonly previewLines?: readonly string[];
  readonly thumbnailSrc?: string;
  readonly tone?: AttachmentTone;
}

export interface AttachmentGalleryProps {
  items: readonly AttachmentItem[];
  columns?: 2 | 3 | 4;
  onSelect?: (item: AttachmentItem) => void;
  className?: string;
}

const KIND_LABEL: Readonly<Record<AttachmentKind, string>> = {
  image: "图片",
  pdf: "PDF 文档",
  sheet: "数据表格",
  audio: "语音记录",
};

const TONE_CLASS: Readonly<Record<AttachmentTone, string>> = {
  mist: "silan-cover-mist",
  warm: "silan-cover-warm",
  sage: "silan-cover-sage",
  stone: "silan-cover-stone",
};

function KindIcon({ kind, className }: { kind: AttachmentKind; className?: string }) {
  if (kind === "image") return <ImageIcon className={className} aria-hidden="true" />;
  if (kind === "pdf") return <FileText className={className} aria-hidden="true" />;
  if (kind === "sheet") return <FileSpreadsheet className={className} aria-hidden="true" />;
  return <Headphones className={className} aria-hidden="true" />;
}

function AttachmentVisual({ item, large = false }: { item: AttachmentItem; large?: boolean }) {
  const toneClass = TONE_CLASS[item.tone ?? "mist"];

  if (item.kind === "image" && item.thumbnailSrc) {
    return (
      <img
        src={item.thumbnailSrc}
        alt={item.name}
        className={cn("w-full object-cover", large ? "h-60 rounded-lg" : "h-24")}
      />
    );
  }

  return (
    <div
      className={cn(
        "relative flex w-full items-center justify-center overflow-hidden",
        toneClass,
        large ? "h-56 rounded-xl border border-border/60 p-6" : "h-24 p-3",
      )}
    >
      {item.kind === "image" ? (
        <div className={cn("flex w-full max-w-44 flex-col gap-1.5 rounded-lg border border-border/60 bg-card/90 p-2.5 shadow-xs", large && "max-w-72 p-4")}>
          <div className="flex items-center justify-between text-[10px] text-muted-foreground">
            <span>图像原件</span>
            <ImageIcon className="size-3.5" aria-hidden="true" />
          </div>
          <div className={cn("w-full rounded-md bg-muted/80 flex items-end justify-between p-2 gap-1", large ? "h-24" : "h-9")}>
            <span className="h-3/5 w-1/3 rounded-sm bg-foreground/15" />
            <span className="h-4/5 w-1/3 rounded-sm bg-foreground/22" />
            <span className="h-2/5 w-1/3 rounded-sm bg-foreground/12" />
          </div>
        </div>
      ) : item.kind === "sheet" ? (
        <div className={cn("w-full max-w-48 overflow-hidden rounded-lg border border-border/70 bg-card shadow-xs", large && "max-w-md")}>
          <div className="grid grid-cols-3 gap-1.5 border-b border-border/60 bg-card-footer px-2 py-1 text-[10px] font-medium text-muted-foreground">
            <span>项目</span>
            <span>分类</span>
            <span className="text-right">数值</span>
          </div>
          {(item.previewLines ?? ["机票预订 · 交通 · ¥3,420", "町屋住宿 · 住宿 · ¥2,680"]).slice(0, large ? 4 : 2).map((line, i) => {
            const cols = line.split("·").map((s) => s.trim());
            return (
              <div key={i} className="grid grid-cols-3 gap-1.5 border-b border-border/40 px-2 py-1 text-[10px] text-foreground last:border-b-0">
                <span className="truncate">{cols[0] ?? line}</span>
                <span className="truncate text-muted-foreground">{cols[1] ?? "—"}</span>
                <span className="truncate text-right font-mono tabular-nums">{cols[2] ?? "—"}</span>
              </div>
            );
          })}
        </div>
      ) : item.kind === "audio" ? (
        <div className={cn("flex w-full max-w-44 flex-col items-center gap-2 rounded-lg border border-border/70 bg-card px-3 py-2.5 shadow-xs", large && "max-w-sm py-5")}>
          <div className="flex h-8 items-center gap-1" aria-hidden="true">
            {[35, 65, 90, 50, 80, 100, 60, 45, 75, 55, 40, 70].map((h, i) => (
              <span
                key={i}
                style={{ height: `${h}%` }}
                className="w-1 rounded-full bg-foreground/65"
              />
            ))}
          </div>
          <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
            {item.metaLabel ?? "03:42 · 本机转写就绪"}
          </span>
        </div>
      ) : (
        <div className={cn("flex w-full max-w-44 flex-col gap-1 rounded-lg border border-border/70 bg-card p-2.5 shadow-xs", large && "max-w-md p-4 gap-2")}>
          {(item.previewLines ?? ["本地归档原件预览", "支持原文摘录与页码定位"]).slice(0, large ? 4 : 2).map((line, i) => (
            <p key={i} className={cn("m-0 truncate text-foreground/85", large ? "text-xs leading-relaxed" : "text-[10px]")}>
              {line}
            </p>
          ))}
          <span className="h-1.5 w-2/3 rounded-full bg-muted" aria-hidden="true" />
        </div>
      )}
    </div>
  );
}

export function AttachmentGallery({
  items,
  columns = 4,
  onSelect,
  className,
}: AttachmentGalleryProps) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const activeItem = activeIndex !== null ? items[activeIndex] ?? null : null;

  const goPrev = () => {
    setActiveIndex((idx) => (idx === null ? null : (idx - 1 + items.length) % items.length));
  };

  const goNext = () => {
    setActiveIndex((idx) => (idx === null ? null : (idx + 1) % items.length));
  };

  const handlePopupKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      goPrev();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      goNext();
    }
  };

  const gridClass =
    columns === 2
      ? "grid-cols-1 sm:grid-cols-2"
      : columns === 3
        ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"
        : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4";

  return (
    <>
      <div
        data-slot="attachment-gallery"
        className={cn("grid gap-3", gridClass, className)}
      >
        {items.map((item, idx) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              setActiveIndex(idx);
              onSelect?.(item);
            }}
            data-slot="attachment-card"
            className="group flex cursor-pointer flex-col overflow-hidden rounded-[12px] border border-border/80 bg-card text-left shadow-card transition-[transform,box-shadow,border-color] duration-200 hover:-translate-y-0.5 hover:border-border-strong hover:shadow-card-lifted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <div className="relative w-full overflow-hidden border-b border-border/60">
              <AttachmentVisual item={item} />
              <span className="pointer-events-none absolute right-2 top-2 inline-flex size-6 items-center justify-center rounded-md border border-border/70 bg-card/90 text-muted-foreground opacity-0 shadow-xs transition-opacity group-hover:opacity-100">
                <Maximize2 className="size-3" aria-hidden="true" />
              </span>
            </div>
            <div className="flex flex-col gap-0.5 px-3 py-2.5">
              <div className="flex items-center gap-1.5">
                <KindIcon kind={item.kind} className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate text-[13px] font-medium text-foreground">{item.name}</span>
              </div>
              <div className="flex items-center justify-between gap-2 text-[11.5px] text-muted-foreground">
                <span>{KIND_LABEL[item.kind]}</span>
                <span className="font-mono tabular-nums">{item.sizeLabel}</span>
              </div>
            </div>
          </button>
        ))}
      </div>

      <Dialog
        open={activeIndex !== null}
        onOpenChange={(open) => {
          if (!open) setActiveIndex(null);
        }}
      >
        <DialogPopup
          className="max-w-2xl"
          closeProps={{ "aria-label": "关闭附件预览" }}
          onKeyDown={handlePopupKeyDown}
        >
          {activeItem ? (
            <>
              <DialogHeader className="pb-3">
                <DialogTitle className="flex items-center gap-2 text-base">
                  <KindIcon kind={activeItem.kind} className="size-4 text-muted-foreground" />
                  <span className="truncate">{activeItem.name}</span>
                </DialogTitle>
                <DialogDescription>
                  {KIND_LABEL[activeItem.kind]} · {activeItem.sizeLabel}
                  {activeItem.metaLabel ? ` · ${activeItem.metaLabel}` : ""}
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-col gap-3 px-6 pb-4">
                <AttachmentVisual item={activeItem} large />
                {activeItem.summary ? (
                  <p className="m-0 text-[13px] leading-relaxed text-muted-foreground">
                    {activeItem.summary}
                  </p>
                ) : null}
              </div>
              <DialogFooter className="items-center justify-between sm:justify-between">
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  {(activeIndex ?? 0) + 1} / {items.length} · 方向键切换 · Esc 关闭
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label="上一个附件"
                    onClick={goPrev}
                    className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-foreground shadow-xs transition-colors hover:bg-accent"
                  >
                    <ChevronLeft className="size-3.5" aria-hidden="true" />
                    <span>上一个</span>
                  </button>
                  <button
                    type="button"
                    aria-label="下一个附件"
                    onClick={goNext}
                    className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-foreground shadow-xs transition-colors hover:bg-accent"
                  >
                    <span>下一个</span>
                    <ChevronRight className="size-3.5" aria-hidden="true" />
                  </button>
                </div>
              </DialogFooter>
            </>
          ) : null}
        </DialogPopup>
      </Dialog>
    </>
  );
}
