import { useState } from "react";
import { ApprovalCard, type ApprovalDecisionState } from "../../ai/index.ts";
import { Badge, Button, ListRow, StatusDot } from "../../components/index.ts";
import {
  MultiEntryDecisionSyncGroup,
  type SharedFiberDecisionView,
} from "./MultiEntryDecisionSyncGroup.tsx";

export function SynchronizedMultiEntryDecision() {
  const [decision, setDecision] = useState<SharedFiberDecisionView>({
    suspendedFiberId: "fiber-living-room-1",
    decisionState: "pending",
  });

  const setState = (
    decisionState: ApprovalDecisionState,
    extra?: Pick<SharedFiberDecisionView, "settledByOtherEntry" | "staleReasonLabel">,
  ) => {
    setDecision({
      suspendedFiberId: "fiber-living-room-1",
      decisionState,
      ...extra,
    });
  };

  const isPending = decision.decisionState === "pending";
  const isInFlight = decision.decisionState === "in_flight";

  const sidebarStatus =
    decision.decisionState === "pending"
      ? "waiting"
      : decision.decisionState === "in_flight" || decision.decisionState === "settled"
        ? "working"
        : "done";

  const sidebarBadge =
    decision.decisionState === "pending"
      ? "等待确认"
      : decision.decisionState === "in_flight"
        ? "提交中"
        : decision.decisionState === "settled"
          ? "处理中"
          : decision.decisionState === "stale"
            ? "已失效"
            : "已取消";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Button size="sm" variant="secondary" onClick={() => setState("in_flight")}>
          模拟即时锁态
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => setState("settled", { settledByOtherEntry: true })}
        >
          模拟另一窗口已决
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            setState("stale", {
              staleReasonLabel: "授权或上下文已更新，旧确认卡已失效，请查看最新状态。",
            })
          }
        >
          模拟上下文变更失效
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setState("pending")}>
          复位
        </Button>
      </div>

      <MultiEntryDecisionSyncGroup
        decision={decision}
        onViewLatestProgress={() => {}}
        chatCardSlot={
          <ApprovalCard
            fiberId={decision.suspendedFiberId}
            decisionState={decision.decisionState}
            horizon={{ kind: "once_this_turn", scopeLabel: "客厅装修", targetCount: 3 }}
            question="允许 Silan 更新「客厅预算表」与 2 份附表？"
            settledSummary={
              decision.settledByOtherEntry
                ? "这项确认已在刚才完成，无需重复操作。"
                : undefined
            }
            onApprove={() => setState("settled")}
            onReject={() => setState("rejected")}
          />
        }
        sidebarRowSlot={
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <ListRow
              density="compact"
              selected
              interactive={false}
              leading={<StatusDot status={sidebarStatus} showLabel={false} />}
              meta={<Badge variant="outline">{sidebarBadge}</Badge>}
            >
              <ListRow.Content>
                <ListRow.Title>客厅装修报价核对</ListRow.Title>
              </ListRow.Content>
            </ListRow>

            {isPending ? (
              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <Button size="sm" variant="secondary" onClick={() => setState("settled")}>
                  从侧栏快捷同意
                </Button>
              </div>
            ) : (
              <p style={{ margin: 0, fontSize: 12, color: "var(--color-text-tertiary)" }}>
                {isInFlight
                  ? "已即时摘除「等待确认」提醒，防止从侧栏二次点击。"
                  : "侧栏任务行已与对话内确认卡同步收敛。"}
              </p>
            )}
          </div>
        }
      />
    </div>
  );
}
