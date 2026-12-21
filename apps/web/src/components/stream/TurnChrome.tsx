import { useCallback } from "react";
import {
  AgentTurnHeader,
  TurnActionBar,
  UserMessageBubble,
  type AgentTurnHeaderProps,
  type TurnActionBarProps,
  type UserMessageBubbleProps,
  type UserMessageChip,
} from "@silan/ui/ai";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { ConversationTurn, TurnSaveMeta } from "@/types/domain";

export {
  AgentTurnHeader,
  TurnActionBar,
  UserMessageBubble,
  type AgentTurnHeaderProps,
  type TurnActionBarProps,
  type UserMessageBubbleProps,
  type UserMessageChip,
};

/** Thin domain adapter mapping an agent `ConversationTurn` into `@silan/ui/ai` `TurnActionBar`. */
export function TurnActions({
  turn,
  quoteSeed,
  hasAnswerText = true,
  isLatest = false,
  onSaveToNote,
  onRecordRuling,
  onRecordMemory,
  onInspectCitations,
  onMenuOpenChange,
  onNotify,
}: {
  turn: Extract<ConversationTurn, { role: "agent" }>;
  quoteSeed: string;
  hasAnswerText?: boolean;
  isLatest?: boolean;
  onSaveToNote: (turn: Extract<ConversationTurn, { role: "agent" }>) => Promise<boolean>;
  onRecordRuling: (chosen: string, flipCondition: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onRecordMemory: (quote: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onInspectCitations: (turnId: string) => void;
  onMenuOpenChange?: (open: boolean) => void;
  onNotify?: (msg: string) => void;
}) {
  const handleSaveToNote = useCallback(() => onSaveToNote(turn), [onSaveToNote, turn]);
  const handleRecordRuling = useCallback(
    (chosen: string, flipCondition: string) => onRecordRuling(chosen, flipCondition, { spaceId: turn.turnSpaceId }),
    [onRecordRuling, turn.turnSpaceId],
  );
  const handleRecordMemory = useCallback(
    (quote: string) =>
      onRecordMemory(quote, {
        spaceId: turn.turnSpaceId,
        botId: turn.speakerBotId,
        isRole: turn.isRole,
        speakerName: turn.speaker,
      }),
    [onRecordMemory, turn.isRole, turn.speaker, turn.speakerBotId, turn.turnSpaceId],
  );
  const handleInspectCitations = useCallback(() => onInspectCitations(turn.id), [onInspectCitations, turn.id]);

  return (
    <TurnActionBar
      copyContent={quoteSeed}
      hasAnswerText={hasAnswerText}
      citationCount={turn.citations.length}
      isLatest={isLatest}
      canSaveToNote={Boolean(turn.turnSpaceId)}
      canRecordRuling={Boolean(turn.turnSpaceId)}
      redactor={redactAllSecrets}
      onSaveToNote={handleSaveToNote}
      onRecordRuling={handleRecordRuling}
      onRecordMemory={handleRecordMemory}
      onInspectCitations={handleInspectCitations}
      onMenuOpenChange={onMenuOpenChange}
      onNotify={onNotify}
    />
  );
}
