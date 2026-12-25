import { useState } from "react";
import { MessageTurn, type ApprovalDecisionState } from "../../ai/index.ts";
import { Button } from "../../components/index.ts";
import { C3RevokeConfirmationCard } from "./C3RevokeConfirmationCard.tsx";

export function ConversationalC3RevokeCard() {
  const [state, setState] = useState<ApprovalDecisionState>("pending");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {state !== "pending" ? (
        <div>
          <Button size="sm" variant="secondary" onClick={() => setState("pending")}>
            复位撤权确认卡
          </Button>
        </div>
      ) : null}

      <MessageTurn role="user" turnId="turn-revoke-u1">
        <MessageTurn.UserBubble>
          先别再自动改「花店进货单」目录了，把目录权限收回来。
        </MessageTurn.UserBubble>
      </MessageTurn>

      <C3RevokeConfirmationCard
        fiberId="fiber-c3-revoke-1"
        decisionState={state}
        folderDisplayName="花店进货单"
        currentTermSummary="原持续至 1 月 1 日"
        activeRunCount={1}
        savedFilesPreservedHint="此前已保存的 4 份报价单会原样保留，不会被删除。"
        scopeDetailsSlot="目录范围：「花店进货单」本地挂载目录 · 当前在跑任务 1 项（收回后立即中止并清理待确认卡）· 此前已落盘的 4 份报价单完整保留。"
        onConfirmRevoke={() => setState("settled")}
        onKeepCurrent={() => setState("rejected")}
      />
    </div>
  );
}
