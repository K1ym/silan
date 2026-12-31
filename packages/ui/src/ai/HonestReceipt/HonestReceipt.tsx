import { Button } from "../../components/Button/Button.tsx";
import { Icon, type IconName } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";

export interface HonestReceiptArtifactChip {
  readonly id: string;
  readonly kind: "note" | "canvas" | "bot";
  readonly title: string;
  readonly spaceId?: string;
}

export interface HonestReceiptProps {
  readonly status: "done" | "interrupted" | "unknown";
  readonly headline: string;
  readonly detail: string;
  readonly artifactLabel?: string;
  readonly artifacts?: readonly HonestReceiptArtifactChip[];
  readonly onOpenArtifact?: () => void;
  readonly onSelectArtifact?: (artifact: HonestReceiptArtifactChip) => void;
  readonly onUndo?: () => void;
}

function artifactChipIcon(kind: HonestReceiptArtifactChip["kind"]): IconName {
  if (kind === "canvas") return "layoutGrid";
  if (kind === "bot") return "bot";
  return "fileText";
}

export function HonestReceipt({
  status,
  headline,
  detail,
  artifactLabel,
  artifacts,
  onOpenArtifact,
  onSelectArtifact,
  onUndo,
}: HonestReceiptProps) {
  if (status === "done" && artifacts && artifacts.length > 0 && !onUndo) {
    return (
      <div className="flex flex-wrap items-center gap-2" aria-label="已生成或更新的内容">
        {artifacts.map((art) => {
          const clickable = Boolean(onSelectArtifact || onOpenArtifact);
          const chipInner = (
            <>
              <Icon name={artifactChipIcon(art.kind)} size="sm" className="text-accent shrink-0" />
              <span className="font-medium text-ink truncate max-w-[240px]">{art.title}</span>
              {clickable && art.kind !== "bot" ? (
                <span className="text-micro text-accent-text shrink-0">· 打开</span>
              ) : null}
            </>
          );
          return clickable && art.kind !== "bot" ? (
            <button
              key={`${art.kind}:${art.id}`}
              type="button"
              onClick={() => {
                if (onSelectArtifact) onSelectArtifact(art);
                else onOpenArtifact?.();
              }}
              className="h-8 px-3 rounded-control bg-surface border border-hairline hover:bg-surface-hover inline-flex items-center gap-2 text-caption transition-colors cursor-pointer"
            >
              {chipInner}
            </button>
          ) : (
            <span
              key={`${art.kind}:${art.id}`}
              className="h-8 px-3 rounded-control bg-recessed inline-flex items-center gap-2 text-caption"
            >
              {chipInner}
            </span>
          );
        })}
      </div>
    );
  }

  return (
    <div className="rounded-card bg-recessed px-4 py-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Icon
            name={status === "done" ? "checkCircle" : "alert"}
            size="sm"
            className={cn(
              "shrink-0",
              status === "done" ? "text-accent" : "text-confirm",
            )}
          />
          <span className="text-caption font-medium text-ink truncate">{headline}</span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {(!artifacts || artifacts.length === 0) && onOpenArtifact && artifactLabel ? (
            <Button variant="ghost" size="xs" onClick={onOpenArtifact}>
              {artifactLabel}
            </Button>
          ) : null}
          {onUndo ? (
            <Button variant="ghost" size="xs" onClick={onUndo}>
              <Icon name="undo" size="sm" />
              撤回
            </Button>
          ) : null}
        </div>
      </div>
      {detail ? <p className="text-caption text-ink-secondary pl-6">{detail}</p> : null}
      {artifacts && artifacts.length > 0 ? (
        <div className="pl-6 pt-1 flex flex-wrap items-center gap-2">
          {artifacts.map((art) => (
            <button
              key={`${art.kind}:${art.id}`}
              type="button"
              onClick={() => {
                if (onSelectArtifact) onSelectArtifact(art);
                else onOpenArtifact?.();
              }}
              className="h-7 px-2.5 rounded-sm bg-surface border border-hairline hover:bg-surface-hover inline-flex items-center gap-1.5 text-micro font-medium text-ink transition-colors cursor-pointer"
            >
              <Icon name={artifactChipIcon(art.kind)} size="sm" className="text-accent shrink-0" />
              <span className="truncate max-w-[200px]">{art.title}</span>
              {art.kind !== "bot" ? <span className="text-accent-text shrink-0">· 打开</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
