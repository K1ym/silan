import type { DaemonEventFrame } from "@/api/silanTypes";
import type { AutoRuleReceiptEvent } from "@/components/AutoRuleReceiptToast";
import type { StreamingTurnState } from "@/stores/useStreamStore";
import type { AttachedChip, ConversationTurn, Persona } from "@/types/domain";

export function findUserPromptForRetry(
  turns: readonly ConversationTurn[],
  agentTurnId: string,
): { text: string; chips: AttachedChip[] } | null {
  const idx = turns.findIndex((t) => t.id === agentTurnId && t.role === "agent");
  if (idx <= 0) return null;
  for (let i = idx - 1; i >= 0; i -= 1) {
    const prev = turns[i];
    if (prev.role === "user") return { text: prev.text, chips: prev.chips ?? [] };
  }
  return null;
}

export function buildAbortedPartialTurn(
  buf: StreamingTurnState | undefined,
  inFlight: { speaker: Persona; spaceId: string | null },
  nowMs = Date.now(),
): Extract<ConversationTurn, { role: "agent" }> | null {
  if (!buf) return null;
  const text = buf.text.trim();
  const thinking = buf.thinking.trim();
  if (!text && !thinking && buf.toolCalls.length === 0) return null;
  return {
    id: `aborted-${nowMs}`,
    role: "agent",
    speaker: inFlight.speaker.name,
    speakerHandle: inFlight.speaker.handle,
    speakerBotId: inFlight.speaker.isRole ? (inFlight.speaker.botId ?? inFlight.speaker.id) : null,
    turnSpaceId: inFlight.spaceId,
    speakerHarness: inFlight.speaker.harness,
    liveMode: "model",
    isRole: inFlight.speaker.isRole,
    content: { kind: "answer", text: buf.text },
    thinking: thinking || undefined,
    toolCalls: buf.toolCalls.length > 0
      ? buf.toolCalls.map((tc) => ({
          id: tc.id,
          name: tc.name,
          arguments: tc.args,
          status: tc.status === "done" ? "completed" : tc.status === "error" ? "failed" : tc.status === "running" ? "running" : "requested",
          resultPreview: tc.resultPreview,
        }))
      : undefined,
    stopReason: "aborted",
    citations: [],
    l1Count: 0,
    createdAtMs: nowMs,
  };
}

export function extractAutoRuleReceipt(ev: DaemonEventFrame): AutoRuleReceiptEvent | null {
  if (ev.type !== "trust_cell.auto_executed") return null;
  const p = (ev.payload && typeof ev.payload === "object" ? ev.payload : {}) as Record<string, unknown>;
  const effectId = typeof p.effectId === "string" ? p.effectId : typeof ev.entityId === "string" ? ev.entityId : "";
  const spaceId = typeof ev.spaceId === "string" ? ev.spaceId : typeof p.spaceId === "string" ? p.spaceId : "";
  if (!effectId || !spaceId) return null;
  return {
    id: `auto-${ev.cursor ?? Date.now()}-${effectId}`,
    effectId,
    cellId: typeof p.cellId === "string" ? p.cellId : null,
    spaceId,
    targetPath: typeof p.targetPath === "string" ? p.targetPath : typeof p.path === "string" ? p.path : null,
    summary: typeof p.summary === "string" ? p.summary : undefined,
    receivedAtMs: Date.now(),
  };
}
