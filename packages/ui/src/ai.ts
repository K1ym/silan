export { LoadingState } from "./ai/LoadingState.tsx";
export {
  ThinkingState,
  Reasoning,
  ReasoningTrigger,
  ReasoningContent,
  type ThinkingStateProps,
  type ReasoningProps,
  type ReasoningTriggerProps,
  type ReasoningContentProps,
} from "./ai/ThinkingState.tsx";
export {
  CHAIN_OF_THOUGHT_STATUS_LABELS,
  ChainOfThought,
  ChainOfThoughtHeader,
  ChainOfThoughtContent,
  ChainOfThoughtStep,
  ChainOfThoughtSearchResults,
  type ChainOfThoughtStepStatus,
  type ChainOfThoughtProps,
  type ChainOfThoughtHeaderProps,
  type ChainOfThoughtContentProps,
  type ChainOfThoughtStepProps,
  type ChainOfThoughtSearchResultItem,
  type ChainOfThoughtSearchResultsProps,
} from "./ai/ChainOfThought.tsx";
export { ApprovalCard, type ApprovalCardProps } from "./ai/ApprovalCard.tsx";
export { ChannelFailoverNotice, describeFailoverReason, type ChannelFailoverNoticeProps } from "./ai/ChannelFailoverNotice.tsx";
export { ToolChips, applyRedactor, type ToolChipsProps } from "./ai/ToolChips.tsx";
export { ExecutionStepList, formatRuntimeNoticeLabel, type ExecutionStepListProps } from "./ai/ExecutionStepList.tsx";
export { ExecutionTimeline, type ExecutionTimelineProps, type SettledTimelineCopy } from "./ai/ExecutionTimeline.tsx";
export { BatchConfirmCard, type BatchConfirmCardProps, type BatchConfirmAction } from "./ai/BatchConfirmCard.tsx";

export {
  AttachedChipRow,
  type AttachedChipKind,
  type AttachedChipItem,
  type AttachedChipRowProps,
} from "./ai/AttachedChipRow.tsx";
export { ComposerChinView, type ComposerChinViewProps } from "./ai/ComposerChinView.tsx";
export {
  PROMPT_TEMPLATES,
  TokenPopover,
  PersonaMenu,
  SpaceMenu,
  type PromptPersonaOption,
  type PromptSpaceOption,
  type PromptMentionItem,
  type PromptTemplateItem,
  type TokenPopoverProps,
  type PersonaMenuProps,
  type SpaceMenuProps,
} from "./ai/PromptMenusView.tsx";
export {
  parseTokenAtCaret,
  PromptBarView,
  type PromptTokenMatch,
  type PromptBarSubmitPayload,
  type PromptSteerResult,
  type PromptBarViewProps,
} from "./ai/PromptBarView.tsx";
export {
  redactAllSecrets,
  maskSecretSafely,
  extractSecretSegment,
  buildMaskedSecretPreview,
  maskSecretPreview,
  detectPastedSecret,
  formatRedactedPasteInsertion,
  normalizeSecretKeyName,
  validateSecretKeyName,
  validateVaultKeyName,
  nextDefaultSecretName,
  PasteSecretCardView,
  type PendingSecretMeta,
  type VaultKeySummary,
  type SaveVaultSecretPayload,
  type DetectedPastedSecret,
  type PasteSecretCardLabels,
  type PasteSecretCardViewProps,
} from "./ai/PasteSecretCardView.tsx";
export {
  THINKING_EFFORT_LABELS,
  resolveThinkingOptions,
  ThinkingEffortPopover,
  type ThinkingEffort,
  type ThinkingCapability,
  type ThinkingEffortOption,
  type ThinkingMenuOption,
  type ThinkingEffortPopoverProps,
} from "./ai/ThinkingEffortPopover.tsx";
export {
  CitationPill,
  CitationPillGroup,
  type CitationPillProps,
  type CitationItem,
} from "./ai/CitationPill.tsx";
export {
  MarginNoteCard,
  type MarginNoteStatus,
  type MarginNoteCardProps,
} from "./ai/MarginNoteCard.tsx";
export {
  FOLLOW_UP_DIRECTION_LABELS,
  FollowUpPill,
  FollowUpList,
  type FollowUpDirection,
  type FollowUpStatus,
  type FollowUpItem,
  type FollowUpPillProps,
  type FollowUpListProps,
} from "./ai/FollowUpPill.tsx";

export {
  registerDefaultCodeHighlighter,
  getDefaultCodeHighlighter,
  ShikiCodeBlock,
  type ShikiCodeToken,
  type ShikiHighlightOptions,
  type ShikiHighlightFn,
  type ShikiCodeBlockProps,
} from "./ai/ShikiCodeBlock.tsx";
export {
  CITATION_SCHEME,
  transformCitationTokens,
  MemoryCitationChip,
  StreamingMarkdown,
  type MemoryCitationChipProps,
  type StreamingMarkdownProps,
} from "./ai/StreamingMarkdown.tsx";
export { StreamingText, type StreamingTextProps } from "./ai/StreamingText.tsx";
export {
  UserMessageBubble,
  AgentTurnHeader,
  TurnActionBar,
  type UserMessageChip,
  type UserMessageBubbleProps,
  type AgentTurnHeaderProps,
  type TurnActionBarProps,
} from "./ai/TurnChromeView.tsx";
export {
  thinkingFingerprint,
  getThinkingExpanded,
  setThinkingExpanded,
  markTurnStreamed,
  wasTurnRecentlyStreamed,
  AgentTurnBody,
  type AgentTurnProseMeta,
  type AgentTurnExecutionTimelineInput,
  type AgentTurnBodyProps,
} from "./ai/AgentTurnBody.tsx";
export {
  isValidSelectionText,
  SelectionActions,
  type SelectionProseMeta,
  type SelectionActionContext,
  type SelectionActionsProps,
} from "./ai/SelectionActions.tsx";
export {
  STOP_REASON_HINTS,
  emptyReplyHint,
  EmptyReplyNotice,
  type EmptyReplyNoticeProps,
} from "./ai/EmptyReplyNotice.tsx";
export {
  ChatTurnFrame,
  type ChatTurnUserFrameProps,
  type ChatTurnAgentFrameProps,
  type ChatTurnFrameProps,
} from "./ai/ChatTurnFrame.tsx";

export type {
  ApprovalItem,
  FailoverNoticeItem,
  ToolCallStatus,
  ToolCallDisplayItem,
  ExecutionStepItem,
  ExecutionNoticeItem,
  BatchDiffTab,
  BatchConfirmItem,
  SecretRedactor,
} from "./lib/types.ts";
