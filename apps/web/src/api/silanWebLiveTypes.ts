/**
 * v0.4 Web-Live Contract Types (`packages/contracts/src/v04-web-live.ts` & `apps/daemon/src/routes-*.ts`):
 * - Browser Auth Session & Single-Use WS Ticket
 * - Runtime Multi-Gateway Model Settings
 * - Persisted Space & Bot 1v1 Conversations & Turns
 * - Ring-0 Effects Listing & Paginated Memory CRUD
 * - Multi-Mount Space File Listing
 */

import type { ModelApiFormat, ThinkingEffort } from "../lib/v04Contracts.ts";
import type {
  BotHarness,
  DaemonDirEntry,
  DaemonMemoryEntry,
  EffectStateContract,
  MemoryScope,
  SpeakerAttribution,
} from "./silanTypes.ts";

export type AuthSessionResponse =
  | { authenticated: false }
  | {
      authenticated: true;
      principal: string;
      isHuman: boolean;
      spaceId: string | null;
    };

export type WsTicketResponse = {
  ticket: string;
  expiresAtMs: number;
};

export type DaemonEffectSummary = {
  effectId: string;
  spaceId: string | null;
  portId: string;
  declaredClass: string;
  effectiveClass: string;
  state: EffectStateContract;
  sinkId: string;
  targetPath: string | null;
  preHash: string | null;
  postHash: string | null;
  authorizeEpoch: number;
  execExpiresWallMs: number;
  outcomeDetail: string | null;
};

export type PaginatedMemoriesResponse = {
  entries: DaemonMemoryEntry[];
  total: number;
  limit: number;
  offset: number;
  hasMore?: boolean;
};

export type UpdateMemoryPayload = {
  title?: string;
  content?: string;
  layer?: "L0" | "L1" | "L2";
  evidenceQuote?: string;
  sourceRef?: string | null;
  confidence?: number;
  pinned?: boolean;
  tags?: string[];
};

export type ModelTurnUsageSummary = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
  cachedRatio: number;
  costUsd: number;
};

export type DaemonModelToolCall = {
  id?: string;
  name: string;
  arguments?: Record<string, unknown>;
  args?: Record<string, unknown>;
  status?: string;
  result?: unknown;
  error?: string;
};

export type DaemonModelTurnResult = {
  provider: string;
  modelId: string;
  text: string;
  thinking?: string;
  toolCalls?: DaemonModelToolCall[];
  stopReason?: string;
  usage: ModelTurnUsageSummary;
  contextWindow?: {
    tokens?: number;
    effectiveTokens?: number;
    source?: string;
  };
  latencyMs?: number;
};

export type RuntimeTurnModelResult = DaemonModelTurnResult;

export type TurnMemoryCitation = {
  id: string;
  title: string;
  scope: MemoryScope;
  evidenceQuote: string;
  compartmentId?: string;
  botId?: string;
};

export type ConversationSummary = {
  conversationId: string;
  turnCount: number;
  firstTurnAtMs: number;
  lastTurnAtMs: number;
  lastSpeaker: SpeakerAttribution | null;
  lastMode: string | null;
  preview: string;
};

export type PersistedSpaceTurn = {
  recovery?: { batchId: string; suspendedFiberId: string };
  id: string;
  conversationId: string;
  turnWeight: "lightweight" | "heavyweight";
  userPrompt: string;
  assistantReply: string;
  provider: string | null;
  modelId: string | null;
  speaker: SpeakerAttribution | null;
  mode: "model" | "local_context_only" | null;
  citations: TurnMemoryCitation[];
  createdAtMs: number;
};

export type PersistedBotTurn = PersistedSpaceTurn & {
  harness: BotHarness;
};

export type DetachedPublicRunStatus =
  | "running"
  | "suspended"
  | "completed"
  | "stopped"
  | "revoked"
  | "interrupted"
  | "failed_clean"
  | "failed_dirty";

export type DetachedRunCostState = "reported" | "estimated" | "unsettled" | "none";

export type ObservedBatchEffect = {
  batchId: string;
  status: string;
  summary: string;
  fiberId: string | null;
  filesCount: number;
  notesCount: number;
  undoable: boolean;
  conflictPaths: string[];
  ambiguousEffectIds: string[];
};

export type ObservedNoteEffect = {
  noteId: string;
  title: string;
  revision: number;
  updatedAtMs: number;
};

export type ObservedToolEffect = {
  callId?: string;
  toolName: string;
  status: "running" | "ok" | "error" | "blocked" | "suspended";
  stepIndex?: number;
};

export type DetachedRunCommittedTurnSummary = {
  id: string;
  conversationId: string;
  assistantReply: string;
  mode: string | null;
  createdAtMs: number;
};

export type DetachedRunStatusView = {
  runId: string;
  attemptId: string;
  attemptCount?: number;
  spaceId: string;
  conversationId: string | null;
  turnId: string | null;
  clientRequestId: string | null;
  attemptStatus: string;
  runStatus: DetachedPublicRunStatus;
  stopReason: string | null;
  suspendedFiberId: string | null;
  replayForbidden: boolean;
  startedAtMs: number;
  endedAtMs: number | null;
  knownCostUsd: number;
  costState: DetachedRunCostState;
  dispatchedEffectIds: string[];
  unknownEffectIds: string[];
  batches: ObservedBatchEffect[];
  notes: ObservedNoteEffect[];
  tools: ObservedToolEffect[];
  hasCommittedTurn: boolean;
  replyText: string | null;
  turn: DetachedRunCommittedTurnSummary | null;
};

export type ListSpaceTurnsResponse = {
  spaceId: string;
  conversationId: string | null;
  turns: PersistedSpaceTurn[];
  runs?: DetachedRunStatusView[];
};

export type SpaceMountEntry = {
  mountId: string;
  name: string;
  path: string;
  entries: DaemonDirEntry[];
  truncated: boolean;
};

export type SpaceFilesListResponse = {
  spaceId: string;
  dirPath: string | null;
  entries: DaemonDirEntry[];
  multiMount?: boolean;
  mounts?: SpaceMountEntry[];
};

export type SpaceFileReadResponse = {
  spaceId: string;
  path: string;
  sha256: string;
  sizeBytes: number;
  content: string;
};

export type GatewayModelCost = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
};

export type GatewayModelEntry = {
  id: string;
  name?: string;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  thinkingEfforts?: ThinkingEffort[];
  cost: GatewayModelCost;
};

export type ModelGatewayConfig = {
  id: string;
  providerId: string;
  label: string;
  baseUrl: string;
  apiFormat?: ModelApiFormat;
  secretName: string | null;
  models: GatewayModelEntry[];
  enabled: boolean;
};

export type RuntimeModelSettings = {
  defaultProvider: string | null;
  defaultModelId: string | null;
  defaultThinkingEffort?: ThinkingEffort;
  customGateways: ModelGatewayConfig[];
};

export type RuntimeModelSettingsResponse = {
  settings: RuntimeModelSettings;
  activeDefaultModel: { provider: string; modelId: string } | null;
};

export type CustomGatewayProbeSummary = {
  id: string;
  providerId: string;
  label: string;
  baseUrl: string;
  apiFormat?: ModelApiFormat;
  secretName: string | null;
  configured: boolean;
  enabled: boolean;
  modelIds: string[];
  reachable?: boolean;
  latencyMs?: number;
  errorCategory?: string;
  plainMessage?: string;
};

export type RuntimeTextAttachmentInput = {
  kind: "text";
  format?: "text" | "markdown";
  text: string;
  filename?: string;
  maxChars?: number;
};
