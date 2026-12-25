import { useState } from "react";
import { Icon } from "../../components/index.ts";
import type { AiSourceIconSpec } from "../SourceIcon/AiSourceIcon.tsx";
import { ThinkingChain } from "./ThinkingChain.tsx";
import { ToolProgress } from "./ToolProgress.tsx";

const NOTE_ICON: AiSourceIconSpec = {
  kind: "file_type",
  label: "动态笔记",
  iconNode: <Icon name="file-text" size="xs" />,
};

const CALENDAR_ICON: AiSourceIconSpec = {
  kind: "provider",
  label: "日历",
  iconNode: <Icon name="calendar" size="xs" />,
};

export function LockedA1CleanCollapseAndReasoning() {
  const [stopped, setStopped] = useState(false);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Clean completion: locked #A1 = A defaults to collapsed single-line duration */}
      <ThinkingChain status="done" summaryLabel="已完成 3 步行程与民宿核对" elapsedLabel="用时 9 秒">
        <ThinkingChain.Trigger />
        <ThinkingChain.Timeline>
          <ToolProgress.Step
            status="complete"
            title="读取「杭州两日行」与「行李清单」当前版本"
            durationLabel="0.3s"
            sourceIcon={NOTE_ICON}
          />
          <ToolProgress.Step
            status="complete"
            title="核对周六上午出发排期并比对 3 家含早民宿退改条件"
            durationLabel="5.4s"
            sourceIcon={CALENDAR_ICON}
          />
          <ToolProgress.Step status="complete" title="更新 2 份笔记至最新版本" durationLabel="3.1s" isLast />
        </ThinkingChain.Timeline>
      </ThinkingChain>

      {/* Partial / error: locked #A1 = A remains expanded */}
      <ThinkingChain
        status="partial"
        hasFailures
        summaryLabel="已完成 4 步核对 · 1 项未能查验"
        elapsedLabel="用时 14 秒"
      >
        <ThinkingChain.Trigger />
        <ThinkingChain.Timeline>
          <ToolProgress.Step
            status="complete"
            title="对比 4 份橱柜报价附件的板材防潮层与交期"
            durationLabel="6.2s"
            sourceIcon={NOTE_ICON}
            defaultDetailOpen
            sourceChips={[
              { id: "c1", label: "客厅预算表 · 第 4 版", sourceIcon: NOTE_ICON, onClick: () => {} },
              { id: "c2", label: "无源图标芯片自动顺齐", onClick: () => {} },
            ]}
            detail={{
              inputSummary: "4 份本地报价单附件（第 2 页）· 只读核对，零外部写入",
              outputSummary: "提取 4 家延米价、防潮层加价与预计工期（22–35 天）",
            }}
          />
          <ToolProgress.Step
            status="error"
            title="查阅外部邮箱中松木工坊关于安装费的往来邮件"
            errorLead="未能查验最新安装费说明"
            errorDetail="网络暂时断开，已停用自动重试，暂按附件报价估算。"
          />
          <ToolProgress.Step
            status={stopped ? "suspended" : "active"}
            title={stopped ? "已于 0ms 停止整理最终对比结论" : "正在整理最终对比结论与待决定事项……"}
            isLast
            actionSlot={
              <ToolProgress.StopAction stopping={stopped} onStop={() => setStopped(true)} />
            }
          />
        </ThinkingChain.Timeline>
      </ThinkingChain>

      {/* Dual-track Reasoning continuous stream */}
      <ThinkingChain mode="reasoning" status="thinking" summaryLabel="思考中" elapsedLabel="6 秒">
        <ThinkingChain.Trigger />
        <ThinkingChain.ReasoningTrace>
          <p>先比对四家报价单里的延米单价与防潮层口径：只有松木工坊默认包含防潮层，其余三家需要额外加价 ¥800–¥1,200。</p>
          <p>再对照 5 月 12 日笔记中的 6 月 15 日完工期限，明远家居排期 35 天会超期，优先在首段提醒工期风险。</p>
        </ThinkingChain.ReasoningTrace>
      </ThinkingChain>
    </div>
  );
}
