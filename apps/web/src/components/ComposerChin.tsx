import { useCallback, type RefObject } from "react";
import { ComposerChinView } from "@silan/ui/ai";
import { MAIN_BRAIN_PERSONA, type Persona, type SpaceItem } from "@/types/domain";

/** Thin domain adapter wiring `Persona` & `SpaceItem` into `@silan/ui/ai` `ComposerChinView`. */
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
  const handleExitBlindReview = useCallback(() => onSelectPersona(MAIN_BRAIN_PERSONA), [onSelectPersona]);
  return (
    <ComposerChinView
      compact={compact}
      placement={placement}
      blindReview={Boolean(persona.blindReview)}
      onExitBlindReview={handleExitBlindReview}
      spaces={spaces}
      activeSpace={activeSpace}
      activeSpaceId={activeSpaceId}
      noteCount={noteCount}
      mountedFolderCount={mountedFolderCount}
      spaceMenuOpen={spaceMenuOpen}
      spaceBtnRef={spaceBtnRef}
      onToggleSpaceMenu={onToggleSpaceMenu}
      onSelectSpace={onSelectSpace}
      onCloseSpaceMenu={onCloseSpaceMenu}
      onOpenDocuments={onOpenDocuments}
    />
  );
}
