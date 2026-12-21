import { useCallback, useMemo } from "react";
import {
  AttachedChipRow as UiAttachedChipRow,
  type AttachedChipItem,
  type AttachedChipKind,
} from "@silan/ui/ai";
import type { AttachedChip } from "@/types/domain";

export type { AttachedChip };

export function inferAttachedChipKind(chip: AttachedChip): AttachedChipKind {
  if (chip.noteId) return "note";
  if (chip.filePath) return "file";
  return "mention";
}

export function toAttachedChipItem(chip: AttachedChip): AttachedChipItem {
  return {
    id: chip.id,
    label: chip.label,
    kind: inferAttachedChipKind(chip),
    secret: chip.secret,
    filePath: chip.filePath,
    noteId: chip.noteId,
  };
}

/** Thin domain adapter mapping `AttachedChip[]` -> pure `@silan/ui/ai` `AttachedChipRow`. */
export function AttachedChipRow({
  chips,
  secretHintCount,
  onRemoveChip,
}: {
  chips: readonly AttachedChip[];
  secretHintCount: number;
  onRemoveChip: (chip: AttachedChip) => void;
}) {
  const items = useMemo<AttachedChipItem[]>(() => chips.map(toAttachedChipItem), [chips]);
  const handleRemove = useCallback(
    (item: AttachedChipItem) => {
      const original = chips.find((c) => c.id === item.id);
      if (original) onRemoveChip(original);
    },
    [chips, onRemoveChip],
  );
  return <UiAttachedChipRow chips={items} secretHintCount={secretHintCount} onRemoveChip={handleRemove} />;
}
