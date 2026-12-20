import type { RefObject } from "react";
import { CaretDown, Folder, Lock } from "@/ui/icons";
import { SpaceMenu } from "@/components/PromptMenus";
import { MAIN_BRAIN_PERSONA, type Persona, type SpaceItem } from "@/types/domain";
import { cn } from "@/lib/cn";

export function ComposerChin({
  compact,
  placement,
  persona,
  spaces,
  activeSpace,
  activeSpaceId,
  noteCount,
  mountedFolderCount,
  spaceMenuOpen,
  spaceBtnRef,
  onSelectPersona,
  onToggleSpaceMenu,
  onSelectSpace,
  onCloseSpaceMenu,
  onOpenDocuments,
}: {
  compact: boolean;
  placement: "below" | "above";
  persona: Persona;
  spaces: SpaceItem[];
  activeSpace: SpaceItem | null;
  activeSpaceId: string | null;
  noteCount: number;
  mountedFolderCount: number;
  spaceMenuOpen: boolean;
  spaceBtnRef: RefObject<HTMLButtonElement | null>;
  onSelectPersona: (persona: Persona) => void;
  onToggleSpaceMenu: () => void;
  onSelectSpace: (spaceId: string | null) => void;
  onCloseSpaceMenu: () => void;
  onOpenDocuments: () => void;
}) {
  const totalMaterials = noteCount + mountedFolderCount;
  const fanSheets = Math.min(3, totalMaterials);
  const materialParts: string[] = [];
  if (noteCount > 0) materialParts.push(`${noteCount} 文档`);
  if (mountedFolderCount > 0) materialParts.push(`${mountedFolderCount} 目录`);

  // Inside a Space with 0 mounted materials and no blind-review isolation hint: eliminate the chin shell completely.
  if (!persona.blindReview && activeSpace && totalMaterials === 0) {
    return null;
  }

  if (persona.blindReview) {
    return (
      <div
        className={cn(
          "relative mx-3 flex items-center justify-between gap-3 px-2 text-meta text-ink-3",
          compact ? "mt-1.5" : "mt-2",
        )}
      >
        <span className="inline-flex min-w-0 items-center gap-1.5 text-ink-2">
          <Lock size={12} className="shrink-0 text-amber" />
          <span className="truncate">独立盲审舱 · 遵循隔离披露策略</span>
        </span>
        <button
          type="button"
          onClick={() => onSelectPersona(MAIN_BRAIN_PERSONA)}
          className="inline-flex min-h-6 shrink-0 items-center rounded-control px-1.5 text-meta text-ink-3 transition-colors hover:bg-hover hover:text-ink max-sm:min-h-9"
        >
          切回 Silan
        </button>
      </div>
    );
  }

  if (activeSpace) {
    return (
      <div className={cn("relative flex items-center justify-end gap-2 px-1.5", compact ? "mt-1.5" : "mt-2")}>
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
      </div>
    );
  }

  return (
    <div
      className={cn(
        "relative flex items-center justify-between gap-3 px-1.5 text-meta text-ink-3",
        compact ? "mt-1.5" : "mt-2",
      )}
    >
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

        {spaceMenuOpen && (
          <SpaceMenu
            placement={placement}
            spaces={spaces}
            activeSpaceId={activeSpaceId}
            onSelect={onSelectSpace}
            onClose={onCloseSpaceMenu}
          />
        )}
      </div>

      <span className="text-meta text-ink-4">单次提问 · 不挂载空间</span>
    </div>
  );
}
