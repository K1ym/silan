import type { ReactNode, RefObject } from "react";
import { CaretDown, FileText, Folder, Lock } from "../icons";
import { cn } from "../lib/cn";
import { SpaceMenu, type PromptSpaceOption } from "./PromptMenusView";

export interface ComposerChinViewProps {
  compact?: boolean;
  placement?: "below" | "above";
  /** Renders isolated blind-review posture with one-click return control. */
  blindReview?: boolean;
  blindReviewText?: string;
  exitBlindReviewLabel?: string;
  onExitBlindReview?: () => void;
  /** Space selection & mounted workspace materials. */
  spaces?: readonly PromptSpaceOption[];
  activeSpace?: PromptSpaceOption | null;
  activeSpaceId?: string | null;
  noteCount?: number;
  mountedFolderCount?: number;
  spaceMenuOpen?: boolean;
  spaceBtnRef?: RefObject<HTMLButtonElement | null>;
  onToggleSpaceMenu?: () => void;
  onSelectSpace?: (spaceId: string | null) => void;
  onCloseSpaceMenu?: () => void;
  onOpenDocuments?: () => void;
  /** Composable slots for standalone kit consumers (model/thinking controls, file attach, shortcuts, status). */
  thinkingEffortSlot?: ReactNode;
  onAttachFile?: () => void;
  attachFileLabel?: string;
  shortcutHint?: ReactNode;
  statusCopy?: string;
  className?: string;
}

const EMPTY_SPACES: readonly PromptSpaceOption[] = [];

/**
 * Pure Props-Only Composer Chin bar seated gently beneath the porcelain composer.
 * Preserves Silan's material-fan indicator, blind-review lock strip, space picker,
 * and zero-chrome elimination inside an empty Space when no extra slots are mounted.
 */
export function ComposerChinView({
  compact = false,
  placement = "above",
  blindReview = false,
  blindReviewText = "独立盲审舱 · 遵循隔离披露策略",
  exitBlindReviewLabel = "切回 Silan",
  onExitBlindReview,
  spaces = EMPTY_SPACES,
  activeSpace = null,
  activeSpaceId = null,
  noteCount = 0,
  mountedFolderCount = 0,
  spaceMenuOpen = false,
  spaceBtnRef,
  onToggleSpaceMenu,
  onSelectSpace,
  onCloseSpaceMenu,
  onOpenDocuments,
  thinkingEffortSlot,
  onAttachFile,
  attachFileLabel = "添加文件",
  shortcutHint,
  statusCopy,
  className,
}: ComposerChinViewProps) {
  const totalMaterials = noteCount + mountedFolderCount;
  const fanSheets = Math.min(3, totalMaterials);
  const materialParts: string[] = [];
  if (noteCount > 0) materialParts.push(`${noteCount} 文档`);
  if (mountedFolderCount > 0) materialParts.push(`${mountedFolderCount} 目录`);

  const hasExtras = Boolean(thinkingEffortSlot || onAttachFile || shortcutHint || statusCopy);

  // Inside a Space with 0 mounted materials, no blind-review isolation hint, and no extra slots: eliminate chin shell completely.
  if (!blindReview && activeSpace && totalMaterials === 0 && !hasExtras) {
    return null;
  }

  if (blindReview) {
    return (
      <div
        className={cn(
          "relative mx-3 flex items-center justify-between gap-3 px-2 text-meta text-ink-3",
          compact ? "mt-1.5" : "mt-2",
          className,
        )}
      >
        <span className="inline-flex min-w-0 items-center gap-1.5 text-ink-2">
          <Lock size={12} className="shrink-0 text-amber" />
          <span className="truncate">{blindReviewText}</span>
        </span>
        {onExitBlindReview && (
          <button
            type="button"
            onClick={onExitBlindReview}
            className="inline-flex min-h-6 shrink-0 items-center rounded-control px-1.5 text-meta text-ink-3 transition-colors hover:bg-hover hover:text-ink max-sm:min-h-9"
          >
            {exitBlindReviewLabel}
          </button>
        )}
      </div>
    );
  }

  const extraControls = hasExtras ? (
    <div className="flex flex-wrap items-center gap-2">
      {thinkingEffortSlot}
      {onAttachFile && (
        <button
          type="button"
          onClick={onAttachFile}
          className="inline-flex min-h-6 shrink-0 items-center gap-1 rounded-control px-1.5 text-meta text-ink-3 transition-colors hover:bg-hover hover:text-ink max-sm:min-h-9"
        >
          <FileText size={12.5} className="shrink-0" />
          <span>{attachFileLabel}</span>
        </button>
      )}
      {shortcutHint && <span className="text-micro text-ink-4">{shortcutHint}</span>}
    </div>
  ) : null;

  if (activeSpace) {
    return (
      <div
        className={cn(
          "relative flex items-center gap-2 px-1.5 text-meta text-ink-3",
          hasExtras ? "justify-between" : "justify-end",
          compact ? "mt-1.5" : "mt-2",
          className,
        )}
      >
        {extraControls}
        <div className="flex shrink-0 items-center gap-2">
          {statusCopy && <span className="text-meta text-ink-4">{statusCopy}</span>}
          {totalMaterials > 0 && (
            <button
              type="button"
              onClick={onOpenDocuments}
              className="group/fan inline-flex min-h-6 shrink-0 items-center gap-1.5 rounded-control px-1.5 text-meta text-ink-3 transition-colors hover:bg-hover hover:text-ink max-sm:min-h-9"
            >
              {fanSheets > 0 && (
                <span className="material-fan" aria-hidden>
                  {Array.from({ length: fanSheets }, (_, idx) => (
                    <span key={idx} className="material-fan-sheet" />
                  ))}
                </span>
              )}
              <span className="tabular-nums">{materialParts.join(" · ")}</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "relative flex items-center justify-between gap-3 px-1.5 text-meta text-ink-3",
        compact ? "mt-1.5" : "mt-2",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <div className="relative inline-flex min-w-0">
          <button
            ref={spaceBtnRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={spaceMenuOpen}
            onClick={onToggleSpaceMenu}
            className="inline-flex min-h-6 max-w-full items-center gap-1.5 rounded-control px-1.5 text-ink-3 transition-colors hover:bg-hover hover:text-ink max-sm:min-h-9"
          >
            <Folder size={13} className="shrink-0 text-ink-3" />
            <span className="truncate font-medium text-ink-2">无归属</span>
            <CaretDown size={11.5} className="shrink-0 text-ink-3" />
          </button>

          {spaceMenuOpen && onSelectSpace && onCloseSpaceMenu && (
            <SpaceMenu
              placement={placement}
              spaces={spaces}
              activeSpaceId={activeSpaceId}
              onSelect={onSelectSpace}
              onClose={onCloseSpaceMenu}
            />
          )}
        </div>
        {extraControls}
      </div>

      <span className="shrink-0 text-meta text-ink-4">{statusCopy ?? "单次提问 · 不挂载空间"}</span>
    </div>
  );
}
