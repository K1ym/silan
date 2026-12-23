import { memo } from "react";
import { Badge } from "@silan/ui/core";
import { useS2Decision } from "@/hooks/useS2Decision";
import { useS2BatchQuery } from "@/hooks/useV05DomainQueries";
import { formatHarnessLabel } from "@/lib/s2TimelineSummary";
import type { ConversationTurn } from "@/types/domain";
import { S2BatchConfirmCard } from "@/ui/ai/S2BatchConfirmCard";
import { S2ExecutionTimeline } from "@/ui/ai/S2ExecutionTimeline";
import { S2GrantConfirmCard } from "@/ui/ai/S2GrantConfirmCard";

const MAX_FOLLOW_UP_DEPTH = 8;
const REENTRY_EXECUTED_BATCH_STATUSES = new Set(["committed", "undone", "undo_partial_conflict"]);

/**
 * Re-verifies real server manifest status before rendering a re-entered executed batch card:
 * guarantees pending (`staged`) or unknown (`ambiguous`) batches can NEVER resurrect confirm buttons.
 */
const S2ReentryExecutedBatchCard = memo(function S2ReentryExecutedBatchCard({
  spaceId,
  batchId,
  conversationInline,
  onNotify,
}: {
  spaceId: string;
  batchId: string;
  conversationInline: boolean;
  onNotify?: (msg: string) => void;
}) {
  const batchQuery = useS2BatchQuery(spaceId, batchId, { enabled: Boolean(spaceId && batchId) });
  const manifest = batchQuery.data;
  if (!manifest || !REENTRY_EXECUTED_BATCH_STATUSES.has(manifest.status) || manifest.ambiguousEffectIds.length > 0) {
    return null;
  }
  return (
    <S2BatchConfirmCard
      spaceId={spaceId}
      batchId={batchId}
      expectedFiberId={null}
      compact
      conversationInline={conversationInline}
      onNotify={onNotify}
    />
  );
});

const S2ContinuationFollowUp = memo(function S2ContinuationFollowUp({
  spaceId,
  fromFiberId,
  harness,
  conversationInline,
  seenFiberIds,
  seenBatchIds,
  depth,
  onNotify,
}: {
  spaceId: string;
  fromFiberId: string;
  harness: string;
  conversationInline: boolean;
  seenFiberIds: readonly string[];
  seenBatchIds: readonly string[];
  depth: number;
  onNotify?: (msg: string) => void;
}) {
  const { state } = useS2Decision(spaceId, fromFiberId);
  if (depth >= MAX_FOLLOW_UP_DEPTH || state?.phase !== "settled" || state.receipt?.continuation.kind !== "suspended_again") {
    return null;
  }
  const nextFiberId = state.receipt.continuation.nextSuspendedFiberId;
  if (!nextFiberId || seenFiberIds.includes(nextFiberId)) return null;

  const nextBatchIds: string[] = [];
  for (const bid of state.receipt.continuation.nextBatchIds) {
    if (bid && !seenBatchIds.includes(bid) && !nextBatchIds.includes(bid)) nextBatchIds.push(bid);
  }
  const nextSingleBatchId = nextBatchIds.length === 1 ? nextBatchIds[0] : null;
  const nextSeenFibers = [...seenFiberIds, nextFiberId];
  const nextSeenBatches = [...seenBatchIds, ...nextBatchIds];

  return (
    <>
      <S2ExecutionTimeline
        trace={state.nextTrace}
        harness={harness}
        spaceId={spaceId}
        suspendedFiberId={nextFiberId}
        batchId={nextSingleBatchId}
        batchIds={nextBatchIds}
        conversationInline={conversationInline}
        onNotify={onNotify}
      />
      {nextBatchIds.length > 0 ? (
        nextBatchIds.map((bid) => (
          <S2BatchConfirmCard
            key={bid}
            spaceId={spaceId}
            batchId={bid}
            expectedFiberId={nextFiberId}
            compact
            conversationInline={conversationInline}
            onNotify={onNotify}
          />
        ))
      ) : conversationInline ? (
        <S2GrantConfirmCard
          spaceId={spaceId}
          fiberId={nextFiberId}
          trace={state.nextTrace}
          onNotify={onNotify}
        />
      ) : null}
      <S2ContinuationFollowUp
        spaceId={spaceId}
        fromFiberId={nextFiberId}
        harness={harness}
        conversationInline={conversationInline}
        seenFiberIds={nextSeenFibers}
        seenBatchIds={nextSeenBatches}
        depth={depth + 1}
        onNotify={onNotify}
      />
    </>
  );
});

/** Compact S2 harness badge, timeline, batch cards, and chained follow-up pause items for committed agent turns. */
export const S2TurnAttachment = memo(function S2TurnAttachment({
  turn, onNotify,
}: {
  turn: Extract<ConversationTurn, { role: "agent" }>; onNotify?: (msg: string) => void;
}) {
  const initialFiberId = turn.suspendedFiberId ?? turn.s2Trace?.suspendedFiberId ?? null;
  const hasTimeline = Boolean(turn.s2Trace || initialFiberId);
  const batchIds = turn.batchIds ?? [];
  const reentryBatchIds = (turn.reentryBatchIds ?? []).filter((bid) => !batchIds.includes(bid));
  const grantFiberId =
    batchIds.length === 0 && reentryBatchIds.length === 0
      ? (initialFiberId ?? turn.reentryGrantFiberId ?? null)
      : null;
  const followUpFiberId = initialFiberId ?? grantFiberId;
  const hasHarness = Boolean(turn.executedHarness);
  if (!hasTimeline && batchIds.length === 0 && reentryBatchIds.length === 0 && !grantFiberId && !hasHarness) return null;

  const harness = turn.executedHarness ?? turn.speakerHarness ?? "s2";
  const singleBatchId = batchIds.length === 1 ? batchIds[0] : null;
  const isMainConversationTurn = Boolean(
    turn.turnSpaceId && !turn.isRole && !turn.speakerBotId && !turn.autoAttachedBot,
  );

  return (
    <div className="flex flex-col gap-2">
      {hasHarness && !hasTimeline && <Badge tone="neutral" mono>执行器 · {formatHarnessLabel(turn.executedHarness)}</Badge>}
      {hasTimeline && (
        <S2ExecutionTimeline
          trace={turn.s2Trace ?? null}
          harness={harness}
          spaceId={turn.turnSpaceId ?? null}
          suspendedFiberId={initialFiberId}
          batchId={singleBatchId}
          batchIds={batchIds}
          conversationInline={isMainConversationTurn}
          onNotify={onNotify}
        />
      )}
      {turn.turnSpaceId && batchIds.length > 0 &&
        batchIds.map((bid) => (
          <S2BatchConfirmCard
            key={bid}
            spaceId={turn.turnSpaceId!}
            batchId={bid}
            expectedFiberId={initialFiberId}
            compact
            conversationInline={isMainConversationTurn}
            onNotify={onNotify}
          />
        ))}
      {turn.turnSpaceId && reentryBatchIds.length > 0 &&
        reentryBatchIds.map((bid) => (
          <S2ReentryExecutedBatchCard
            key={bid}
            spaceId={turn.turnSpaceId!}
            batchId={bid}
            conversationInline={isMainConversationTurn}
            onNotify={onNotify}
          />
        ))}
      {turn.turnSpaceId && isMainConversationTurn && grantFiberId && (
        <S2GrantConfirmCard
          spaceId={turn.turnSpaceId}
          fiberId={grantFiberId}
          trace={turn.s2Trace ?? null}
          reentryOnly={!initialFiberId}
          onNotify={onNotify}
        />
      )}
      {turn.turnSpaceId && followUpFiberId && (
        <S2ContinuationFollowUp
          spaceId={turn.turnSpaceId}
          fromFiberId={followUpFiberId}
          harness={harness}
          conversationInline={isMainConversationTurn}
          seenFiberIds={[followUpFiberId]}
          seenBatchIds={[...batchIds, ...reentryBatchIds]}
          depth={0}
          onNotify={onNotify}
        />
      )}
    </div>
  );
});
