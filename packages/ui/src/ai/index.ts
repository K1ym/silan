export { AiSourceIcon, resolveAiSourceIconState } from "./SourceIcon/AiSourceIcon.tsx";
export type {
  AiSourceIconKind,
  AiSourceIconProps,
  AiSourceIconSize,
  AiSourceIconSpec,
} from "./SourceIcon/AiSourceIcon.tsx";

export { AgentProse } from "./MessageTurn/AgentProse.tsx";
export type {
  AgentProseCitationProps,
  AgentProseCodeBlockProps,
  AgentProseProps,
  AgentProseStreamTailProps,
  AgentProseTableProps,
} from "./MessageTurn/AgentProse.tsx";

export { MessageTurn } from "./MessageTurn/MessageTurn.tsx";
export type {
  MessageTurnActionButtonProps,
  MessageTurnActionsProps,
  MessageTurnAssistantBodyProps,
  MessageTurnProps,
  MessageTurnRole,
  MessageTurnUserBubbleProps,
} from "./MessageTurn/MessageTurn.tsx";

export { ThinkingChain } from "./ThinkingChain/ThinkingChain.tsx";
export type {
  ThinkingChainMode,
  ThinkingChainProps,
  ThinkingChainReasoningTraceProps,
  ThinkingChainStatus,
  ThinkingChainTimelineProps,
  ThinkingChainTriggerProps,
} from "./ThinkingChain/ThinkingChain.tsx";

export { ToolProgress } from "./ThinkingChain/ToolProgress.tsx";
export type {
  ToolProgressProps,
  ToolProgressSourceChipItem,
  ToolProgressSourceChipProps,
  ToolProgressStepDetail,
  ToolProgressStepProps,
  ToolProgressStepStatus,
  ToolProgressStopActionProps,
} from "./ThinkingChain/ToolProgress.tsx";

export { PromptBar } from "./PromptBar/PromptBar.tsx";
export type {
  PromptBarAttachmentItem,
  PromptBarAttachmentsProps,
  PromptBarInputProps,
  PromptBarPhase,
  PromptBarProps,
  PromptBarSlashCommand,
  PromptBarSubmitKey,
  PromptBarSubmitOrStopButtonProps,
  PromptBarSubmitPayload,
  PromptBarToolbarProps,
  PromptBarVariant,
} from "./PromptBar/PromptBar.tsx";

export { HonestReceipt } from "./HonestReceipt/HonestReceipt.tsx";
export type {
  HonestReceiptArtifactAction,
  HonestReceiptKind,
  HonestReceiptProps,
  HonestReceiptRecoveryAction,
} from "./HonestReceipt/HonestReceipt.tsx";

export { PyramidReport } from "./HonestReceipt/PyramidReport.tsx";
export type {
  PyramidReportEvidenceBullet,
  PyramidReportEyebrowMeta,
  PyramidReportPendingDecision,
  PyramidReportProps,
} from "./HonestReceipt/PyramidReport.tsx";

export { ApprovalCard } from "./ApprovalCard/ApprovalCard.tsx";
export type {
  ApprovalCardProps,
  ApprovalCardVariant,
  ApprovalDecisionState,
  ApprovalIrreversibleActionKind,
  ApprovalRecurrence,
  ApprovalTermOverridePreset,
  ApprovalTimeHorizon,
} from "./ApprovalCard/ApprovalCard.tsx";

export { LiveActivityBar } from "./LiveActivityBar/LiveActivityBar.tsx";
export type {
  LiveActivityBarProps,
  LiveActivityDockMode,
  LiveActivityDockProps,
  LiveActivityPanelProps,
  LiveActivityQuickAction,
  LiveActivityStatus,
  LiveActivityStepItem,
  LiveActivityStepState,
} from "./LiveActivityBar/LiveActivityBar.tsx";

export { ArtifactRefCard } from "./ArtifactRefCard/ArtifactRefCard.tsx";
export type {
  ArtifactRefCardProps,
  ArtifactRefCardVariant,
  ArtifactRefKind,
} from "./ArtifactRefCard/ArtifactRefCard.tsx";

export { TakeoverBanner } from "./TakeoverBanner/TakeoverBanner.tsx";
export type {
  TakeoverBannerAction,
  TakeoverBannerMode,
  TakeoverBannerProps,
} from "./TakeoverBanner/TakeoverBanner.tsx";

// ── Plan A: coss ui Composer (MIT, pure @base-ui/react) ──
export {
  Composer,
  ComposerActionGroup,
  ComposerActions,
  ComposerInput,
  ComposerItem,
  ComposerList,
  ComposerPopup,
  ComposerStatus,
  ComposerSubmit,
  ComposerToken,
  getComposerText,
  useComposerContext,
  useComposerFilter,
} from "./Composer/Composer.tsx";
export type {
  ComposerChangeDetails,
  ComposerItemValue,
  ComposerPart,
  ComposerPopupProps,
  ComposerQuery,
  ComposerTokenPart,
  ComposerTokenVariant,
  ComposerTrigger,
  ComposerValue,
} from "./Composer/Composer.tsx";

// ── Plan A: prompt-kit (MIT) + Streamdown (Apache-2.0) ──
export {
  ChainOfThought,
  ChainOfThoughtContent,
  ChainOfThoughtItem,
  ChainOfThoughtStep,
  ChainOfThoughtTrigger,
} from "./prompt-kit/chain-of-thought.tsx";
export {
  ChatContainerContent,
  ChatContainerRoot,
  ChatContainerScrollAnchor,
} from "./prompt-kit/chat-container.tsx";
export { CodeBlock, CodeBlockCode, CodeBlockGroup } from "./prompt-kit/code-block.tsx";
export { FeedbackBar } from "./prompt-kit/feedback-bar.tsx";
export { Loader } from "./prompt-kit/loader.tsx";
export { Markdown } from "./prompt-kit/markdown.tsx";
export type { MarkdownProps } from "./prompt-kit/markdown.tsx";
export {
  Message,
  MessageAction,
  MessageActions,
  MessageAvatar,
  MessageContent,
} from "./prompt-kit/message.tsx";
export {
  PromptInput,
  PromptInputAction,
  PromptInputActions,
  PromptInputTextarea,
} from "./prompt-kit/prompt-input.tsx";
export { PromptSuggestion } from "./prompt-kit/prompt-suggestion.tsx";
export { Reasoning, ReasoningContent, ReasoningTrigger } from "./prompt-kit/reasoning.tsx";
export { ScrollButton } from "./prompt-kit/scroll-button.tsx";
export { Source, SourceContent, SourceTrigger } from "./prompt-kit/source.tsx";
export { Steps, StepsBar, StepsContent, StepsItem, StepsTrigger } from "./prompt-kit/steps.tsx";
export { SystemMessage } from "./prompt-kit/system-message.tsx";
export type { SystemMessageProps } from "./prompt-kit/system-message.tsx";
export { Tool, ToolGroup } from "./prompt-kit/tool.tsx";
export type { ToolGroupProps, ToolPart, ToolProps } from "./prompt-kit/tool.tsx";
export { ContextWindowRing } from "./ContextWindowRing/ContextWindowRing.tsx";
export type { ContextWindowRingProps } from "./ContextWindowRing/ContextWindowRing.tsx";

// ── Route A: ThinkingLoader, HumanEditCallout, InlineMergeStrip & DecisionQueue ──
export { ThinkingLoader, ThinkingRaySpinner } from "./ThinkingLoader/ThinkingLoader.tsx";
export type { ThinkingLoaderProps, ThinkingLoaderStatus } from "./ThinkingLoader/ThinkingLoader.tsx";
export { HumanEditCallout, InlineMergeStrip } from "./DiffPreview/CoWritingPrimitives.tsx";
export type {
  HumanEditCalloutProps,
  InlineMergeDecision,
  InlineMergeStripProps,
} from "./DiffPreview/CoWritingPrimitives.tsx";
export { DecisionQueue } from "./DecisionQueue/DecisionQueue.tsx";
export type {
  DecisionQueueItem,
  DecisionQueueOption,
  DecisionQueueProps,
} from "./DecisionQueue/DecisionQueue.tsx";

// ── Plan A v2.6: AI Co-Authoring, Voice, Artifact & Executor Routing ──
export { DiffPreview } from "./DiffPreview/DiffPreview.tsx";
export type { DiffHunk, DiffHunkDecision, DiffPreviewProps } from "./DiffPreview/DiffPreview.tsx";
export { VoiceRecorderBar } from "./VoiceRecorderBar/VoiceRecorderBar.tsx";
export type { VoiceRecorderBarProps, VoiceRecorderStatus } from "./VoiceRecorderBar/VoiceRecorderBar.tsx";
export { ArtifactCard } from "./ArtifactCard/ArtifactCard.tsx";
export type { ArtifactCardKind, ArtifactCardProps } from "./ArtifactCard/ArtifactCard.tsx";
export { DEFAULT_MODEL_EXECUTOR_GROUPS, ModelSelector } from "./ModelSelector/ModelSelector.tsx";
export type {
  ModelExecutorGroup,
  ModelExecutorOption,
  ModelSelectorProps,
} from "./ModelSelector/ModelSelector.tsx";
