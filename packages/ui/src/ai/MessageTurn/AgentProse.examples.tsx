import { useState } from "react";
import { Button } from "../../components/index.ts";
import { AgentProse } from "./AgentProse.tsx";

const SAMPLE_STREAM =
  "四份报价均未包含旧橱柜拆除费，建议先按 ¥600 预留；给两家候选门店的补充询问邮件已放进草稿箱，核对后随时发出。";

export function StreamingCodeAndCitation() {
  const [streaming, setStreaming] = useState(true);
  const [lastCopied, setLastCopied] = useState("");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Button size="sm" variant="secondary" onClick={() => setStreaming((prev) => !prev)}>
          {streaming ? "切至落定态" : "切至零模糊流式态"}
        </Button>
        {lastCopied ? <span>已回调复制（{lastCopied.length} 字符）</span> : null}
      </div>

      <AgentProse
        streaming={streaming}
        streamText={SAMPLE_STREAM}
        completedAnnouncement="回答生成完成"
      >
        <p>
          核价口径已同步至预算表
          <AgentProse.Citation
            label="记忆引用 · 预算约定"
            sourceTitle="客厅预算表 · 第 4 版"
            scopeLabel="本地只读引用"
            evidenceQuote="旧橱柜拆除与清运单独预留 ¥600，不计入门店基础延米报价。"
            onOpenSource={() => {}}
          />
          ：
        </p>
        <AgentProse.CodeBlock
          caption="核价口径（已同步至预算表）"
          languageLabel="formula"
          code="预估总价 = 延米单价 × 4.2m + 防潮层加价 + 旧橱柜拆旧预留(¥600)"
          onCopy={(text) => setLastCopied(text)}
        />
      </AgentProse>
    </div>
  );
}
