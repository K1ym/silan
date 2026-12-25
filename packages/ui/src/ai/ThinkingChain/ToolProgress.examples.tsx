import { useState } from "react";
import { Icon } from "../../components/index.ts";
import { ToolProgress } from "./ToolProgress.tsx";

export function FramelessStepTimeline() {
  const [stopping, setStopping] = useState(false);

  return (
    <ToolProgress>
      <ToolProgress.Step
        status="complete"
        title="读取「客厅预算表」与「6 月施工排期」"
        durationLabel="0.4s"
        sourceIcon={{ kind: "file_type", label: "笔记", iconNode: <Icon name="file-text" size="xs" /> }}
        sourceChips={[
          { id: "s1", label: "客厅预算表 · 第 4 版", onClick: () => {} },
          { id: "s2", label: "6 月施工排期", onClick: () => {} },
        ]}
      />
      <ToolProgress.Step
        status="complete"
        title="核对 4 份报价单防潮层口径与交期"
        durationLabel="6.2s"
        detail={{
          inputSummary: "本地 4 份附件，只读核对",
          outputSummary: "松木工坊 ¥18,400（22 天含防潮层）最优",
        }}
      />
      <ToolProgress.Step
        status="active"
        title="生成最终核对表与待决定草稿"
        isLast
        actionSlot={<ToolProgress.StopAction stopping={stopping} onStop={() => setStopping(true)} />}
      />
    </ToolProgress>
  );
}
