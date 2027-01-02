import type {
  ConversationTurnItem,
  ConversationTurnsResponse,
  S2TouchedNoteSource,
  WorkspaceConversationSummary,
} from "@silan/contracts";
import { buildQueryString, defaultHttpClient, type SilanHttpClient } from "./http.ts";
import type { TurnToolCallView } from "./types.ts";

export interface PersistedTouchedNoteRef {
  readonly noteId: string;
  readonly title?: string;
  readonly spaceId?: string;
  readonly spaceName?: string;
  readonly revision?: number;
  readonly source?: S2TouchedNoteSource | string;
}

export interface PersistedTurnHistoryItem
  extends Omit<ConversationTurnItem, "touchedNotes" | "toolCalls"> {
  readonly thinking?: string;
  readonly thinkingDurationMs?: number;
  readonly toolCalls?: readonly TurnToolCallView[];
  readonly isError?: boolean;
  readonly errorMessage?: string | null;
  readonly runId?: string | null;
  readonly runStatus?: string | null;
  readonly touchedNotes?: readonly PersistedTouchedNoteRef[];
}

export interface PersistedConversationTurnsResponse
  extends Omit<ConversationTurnsResponse, "turns" | "touchedNotes"> {
  readonly turns: PersistedTurnHistoryItem[];
  readonly touchedNotes?: readonly PersistedTouchedNoteRef[];
}

export interface ListConversationTurnsOptions {
  readonly includeRecovery?: boolean;
  readonly includeRunStatus?: boolean;
  readonly limit?: number;
  readonly beforeMs?: number;
}

export function createConversationsApi(http: SilanHttpClient = defaultHttpClient) {
  return {
    listConversations(spaceId: string): Promise<{
      spaceId: string;
      conversations: WorkspaceConversationSummary[];
    }> {
      return http.fetchJson(`/api/spaces/${encodeURIComponent(spaceId)}/conversations`);
    },

    listTurns(
      spaceId: string,
      conversationId?: string,
      opts?: ListConversationTurnsOptions,
    ): Promise<PersistedConversationTurnsResponse> {
      const qs = buildQueryString({
        conversationId,
        includeRecovery: opts?.includeRecovery ? "1" : undefined,
        includeRunStatus: opts?.includeRunStatus ? "1" : undefined,
        limit: opts?.limit,
        beforeMs: opts?.beforeMs,
      });
      return http.fetchJson<PersistedConversationTurnsResponse>(
        `/api/spaces/${encodeURIComponent(spaceId)}/turns${qs}`,
      );
    },

    deleteConversation(
      spaceId: string,
      conversationId: string,
    ): Promise<{ deleted: true; spaceId: string; conversationId: string; deletedTurns: number }> {
      return http.fetchJson(
        `/api/spaces/${encodeURIComponent(spaceId)}/conversations/${encodeURIComponent(conversationId)}`,
        { method: "DELETE" },
      );
    },

    truncateConversationTurns(
      spaceId: string,
      conversationId: string,
      fromTurnId: string,
    ): Promise<{
      truncated: true;
      spaceId: string;
      conversationId: string;
      fromTurnId: string;
      deletedTurns: number;
      remainingTurns: number;
    }> {
      const qs = buildQueryString({ fromTurnId: fromTurnId.replace(/:user$/, "").trim() });
      return http.fetchJson(
        `/api/spaces/${encodeURIComponent(spaceId)}/conversations/${encodeURIComponent(conversationId)}/turns${qs}`,
        { method: "DELETE" },
      );
    },
  };
}

export const conversationsApi = createConversationsApi(defaultHttpClient);
