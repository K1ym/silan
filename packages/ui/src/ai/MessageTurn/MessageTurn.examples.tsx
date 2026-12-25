import { useState } from "react";
import { AgentProse } from "./AgentProse.tsx";
import { MessageTurn } from "./MessageTurn.tsx";

export function ConversationTurnExample() {
  const [copiedTurn, setCopiedTurn] = useState(false);

  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      <MessageTurn role="user" turnId="turn-u1" timestampLabel="14:18">
        <MessageTurn.UserBubble>
          帮我对比这 4 家厨房橱柜报价，顺便核对一下上周定好的完工日期和预算差额。
        </MessageTurn.UserBubble>
      </MessageTurn>

      <MessageTurn role="assistant" turnId="turn-a1" timestampLabel="14:19">
        <MessageTurn.AssistantBody
          proseSlot={
            <AgentProse>
              <p>
                已核对完 4 家橱柜报价，总价区间在 <strong>¥18,400–¥22,900</strong>，最低方案比你的预期预算低{" "}
                <strong>¥1,600</strong>。按你上周定下的 6 月 15 日前完工期限
                <AgentProse.Citation
                  label="记忆引用 · 5 月 12 日笔记"
                  sourceTitle="客厅与厨房装修排期（第 3 版）"
                  scopeLabel="客厅装修空间 · 动态笔记"
                  evidenceQuote="硬装与定制橱柜必须在 6 月 15 日前完成安装验收，避免影响后续家电进场。"
                  onOpenSource={() => {}}
                  onForgetCitation={() => {}}
                />
                ，「明远家居」排期需 35 天，时间上可能来不及。
              </p>

              <h4>四家橱柜报价核对</h4>
              <AgentProse.Table surfaceNote="纯文本兜底表格 · 结构化交互矩阵预留 Intelligence UI（SurfaceSpec）扩展槽">
                <table>
                  <thead>
                    <tr>
                      <th>门店</th>
                      <th>防潮层与工期</th>
                      <th data-numeric="true">预估总价</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>
                        <strong>松木工坊</strong>
                      </td>
                      <td>默认含防潮层 · 工期 22 天</td>
                      <td data-numeric="true">¥18,400</td>
                    </tr>
                    <tr>
                      <td>简筑木作</td>
                      <td>防潮层加 ¥800 · 工期 25 天</td>
                      <td data-numeric="true">¥19,600</td>
                    </tr>
                    <tr>
                      <td>明远家居</td>
                      <td>防潮层加 ¥1,200 · 工期 35 天（超期风险）</td>
                      <td data-numeric="true">¥22,900</td>
                    </tr>
                  </tbody>
                </table>
              </AgentProse.Table>
            </AgentProse>
          }
          actionsSlot={
            <MessageTurn.Actions compactIcons>
              <MessageTurn.ActionButton
                icon="copy"
                copied={copiedTurn}
                onClick={() => setCopiedTurn((prev) => !prev)}
              >
                {copiedTurn ? "已复制" : "复制"}
              </MessageTurn.ActionButton>
              <MessageTurn.ActionButton icon="external-link">打开原件</MessageTurn.ActionButton>
              <MessageTurn.ActionButton icon="bookmark">查看来源（3）</MessageTurn.ActionButton>
            </MessageTurn.Actions>
          }
        />
      </MessageTurn>
    </div>
  );
}
