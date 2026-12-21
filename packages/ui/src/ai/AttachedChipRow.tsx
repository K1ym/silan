import { ShieldCheck, X } from "../icons";
import { cn } from "../lib/cn";

export type AttachedChipKind = "note" | "file" | "folder" | "image" | "mention" | "space";

export interface AttachedChipItem {
  id: string;
  label: string;
  kind: AttachedChipKind;
  badge?: string;
  removable?: boolean;
  secret?: boolean;
  filePath?: string;
  noteId?: string;
}

export interface AttachedChipRowProps {
  chips: readonly AttachedChipItem[];
  secretHintCount?: number;
  secretNoticeText?: string;
  onRemoveChip?: (chip: AttachedChipItem) => void;
  className?: string;
}

const DEFAULT_SECRET_NOTICE = "已拦截明文凭据并替换为占位符（绝不落盘或外发）";

/**
 * Pure Props-Only composer attachment chip strip.
 * Preserves Silan porcelain hairline badges, secret-redaction indicator, and accessible removal controls.
 */
export function AttachedChipRow({
  chips,
  secretHintCount = 0,
  secretNoticeText = DEFAULT_SECRET_NOTICE,
  onRemoveChip,
  className,
}: AttachedChipRowProps) {
  if (chips.length === 0 && secretHintCount <= 0) return null;

  return (
    <div className={cn("mb-2 flex flex-wrap items-center gap-1.5", className)}>
      {chips.map((chip) => {
        const canRemove = chip.removable !== false && Boolean(onRemoveChip);
        return (
          <span
            key={chip.id}
            data-chip-kind={chip.kind}
            className={cn(
              "anim-pop-in inline-flex h-6 items-center gap-1.5 rounded-badge bg-surface text-meta text-ink-2 shadow-hairline",
              canRemove ? "pr-1 pl-2" : "px-2",
            )}
          >
            {chip.secret && <ShieldCheck size={12.5} weight="duotone" className="shrink-0 text-green" />}
            <span className="max-w-48 truncate">{chip.label}</span>
            {chip.badge && (
              <span className="shrink-0 rounded-badge bg-inset px-1 text-micro text-ink-3">
                {chip.badge}
              </span>
            )}
            {canRemove && onRemoveChip && (
              <button
                type="button"
                aria-label={`移除 ${chip.label}`}
                onClick={() => onRemoveChip(chip)}
                className="flex size-5 items-center justify-center rounded-badge text-ink-3 hover:bg-hover hover:text-ink max-sm:size-7"
              >
                <X size={11} />
              </button>
            )}
          </span>
        );
      })}
      {secretHintCount > 0 && (
        <span role="status" className="text-meta text-ink-3">
          {secretNoticeText}
        </span>
      )}
    </div>
  );
}
