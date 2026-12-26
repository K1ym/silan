import { ArrowUpRight, Code2, FileText, KanbanSquare, NotebookPen, Table2 } from "lucide-react";
import type { ButtonHTMLAttributes } from "react";
import { cn } from "../../lib/utils.ts";

export type ArtifactCardKind = "document" | "table" | "plan" | "code" | "note";

export interface ArtifactCardProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "onClick"> {
  title: string;
  kind?: ArtifactCardKind;
  kindLabel?: string;
  statusLabel?: string;
  updatedLabel?: string;
  excerpt?: string;
  actionLabel?: string;
  active?: boolean;
  onOpen?: () => void;
}

const KIND_DEFAULTS: Readonly<Record<ArtifactCardKind, string>> = {
  document: "动态文档",
  table: "结构化合集",
  plan: "行程草案",
  code: "代码片段",
  note: "研究笔记",
};

function ArtifactKindIcon({ kind }: { kind: ArtifactCardKind }) {
  const cls = "size-4 text-foreground/80";
  if (kind === "table") return <Table2 className={cls} aria-hidden="true" />;
  if (kind === "plan") return <KanbanSquare className={cls} aria-hidden="true" />;
  if (kind === "code") return <Code2 className={cls} aria-hidden="true" />;
  if (kind === "note") return <NotebookPen className={cls} aria-hidden="true" />;
  return <FileText className={cls} aria-hidden="true" />;
}

export function ArtifactCard({
  title,
  kind = "document",
  kindLabel,
  statusLabel,
  updatedLabel = "刚刚更新",
  excerpt,
  actionLabel = "在右侧打开",
  active = false,
  onOpen,
  className,
  ...rest
}: ArtifactCardProps) {
  return (
    <button
      type="button"
      onClick={onOpen}
      data-slot="artifact-card"
      data-active={active ? "true" : undefined}
      className={cn(
        "group flex w-full cursor-pointer flex-col overflow-hidden rounded-[14px] border bg-card text-left text-card-foreground shadow-card transition-[transform,box-shadow,border-color] duration-200 hover:-translate-y-0.5 hover:border-border-strong hover:shadow-card-lifted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        active ? "border-border-strong ring-1 ring-foreground/15" : "border-border/80",
        className,
      )}
      {...rest}
    >
      <div className="flex items-start gap-3 px-4 py-3.5">
        <span className="mt-0.5 inline-flex size-8.5 shrink-0 items-center justify-center rounded-[9px] border border-border/75 bg-surface-subtle">
          <ArtifactKindIcon kind={kind} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-[14px] font-semibold leading-snug text-foreground">
              {title}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-muted-foreground">
            <span>{kindLabel ?? KIND_DEFAULTS[kind]}</span>
            {statusLabel ? (
              <>
                <span aria-hidden="true">·</span>
                <span>{statusLabel}</span>
              </>
            ) : null}
          </div>
          {excerpt ? (
            <p className="m-0 mt-0.5 line-clamp-2 text-[12.5px] leading-relaxed text-muted-foreground">
              {excerpt}
            </p>
          ) : null}
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border/65 bg-card-footer px-4 py-2 text-xs">
        <span className="truncate text-muted-foreground">{updatedLabel}</span>
        <span className="inline-flex shrink-0 items-center gap-1 font-medium text-foreground/85 transition-colors group-hover:text-foreground">
          <span>{actionLabel}</span>
          <ArrowUpRight className="size-3.5 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" aria-hidden="true" />
        </span>
      </div>
    </button>
  );
}
