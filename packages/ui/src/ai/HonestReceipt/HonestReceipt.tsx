import { Button } from "../../components/Button/Button.tsx";
import { Icon } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";

export interface HonestReceiptProps {
  readonly status: "done" | "interrupted" | "unknown";
  readonly headline: string;
  readonly detail: string;
  readonly artifactLabel?: string;
  readonly onOpenArtifact?: () => void;
  readonly onUndo?: () => void;
}

export function HonestReceipt({
  status,
  headline,
  detail,
  artifactLabel,
  onOpenArtifact,
  onUndo,
}: HonestReceiptProps) {
  return (
    <div className="rounded-card bg-recessed px-4 py-3 space-y-1">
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
          {onOpenArtifact && artifactLabel ? (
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
      <p className="text-caption text-ink-secondary pl-6">{detail}</p>
    </div>
  );
}
