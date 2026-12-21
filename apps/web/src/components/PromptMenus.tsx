import { useCallback } from "react";
import {
  PROMPT_TEMPLATES,
  PersonaMenu,
  SpaceMenu,
  TokenPopover as UiTokenPopover,
  type PromptMentionItem,
  type PromptPersonaOption,
  type PromptSpaceOption,
  type PromptTemplateItem,
} from "@silan/ui/ai";
import type { Persona } from "@/types/domain";

export {
  PROMPT_TEMPLATES,
  PersonaMenu,
  SpaceMenu,
  type PromptMentionItem,
  type PromptPersonaOption,
  type PromptSpaceOption,
  type PromptTemplateItem,
};

export type RealMentionItem = {
  id: string;
  label: string;
  hint: string;
  group: "协作者" | "动态笔记";
  insertText?: string;
  persona?: Persona;
  noteId?: string;
};

/** Typed wrapper preserving `RealMentionItem` selection callbacks over `@silan/ui/ai` `TokenPopover`. */
export function TokenPopover({
  mentions,
  onPickMention,
  ...rest
}: {
  id?: string;
  placement: "below" | "above";
  kind: "at" | "slash";
  mentions: readonly RealMentionItem[];
  commands: readonly PromptTemplateItem[];
  activeIdx: number;
  onHoverIdx: (idx: number) => void;
  onPickMention: (item: RealMentionItem) => void;
  onPickSlash: (insert: string) => void;
  onClose?: () => void;
}) {
  const handlePickMention = useCallback(
    (picked: PromptMentionItem) => {
      const match = mentions.find((m) => m.id === picked.id);
      if (match) onPickMention(match);
    },
    [mentions, onPickMention],
  );
  return <UiTokenPopover {...rest} mentions={mentions} onPickMention={handlePickMention} />;
}
