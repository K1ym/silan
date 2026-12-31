import type {
  S2HistoryMessage,
  S2ModelStepResult,
} from "./s2-kernel-helpers.ts";

export interface S2AssistantThinkingFields {
  thinking?: string;
  thinkingSignature?: string;
}

export type S2TranscriptMessage = S2HistoryMessage & S2AssistantThinkingFields;

export type S2ReasoningStepResult = S2ModelStepResult & {
  readonly thinkingSignature?: string;
};
