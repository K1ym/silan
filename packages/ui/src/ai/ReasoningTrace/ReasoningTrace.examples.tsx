import { ReasoningTrace } from "./ReasoningTrace.tsx";

export function ReasoningTraceExample() {
  return (
    <div className="max-w-md space-y-3">
      <ReasoningTrace
        content="先核对《冬季刊打样与印厂核对》第 4 版的最新日期：用户已手改为周一 10:00，并保留 105g 暖白纯质纸规格；因此回信草稿仅更新打样日期，不改动用户已确认的纸张参数。"
        durationMs={2400}
        defaultOpen
      />
      <ReasoningTrace content="正在交叉核对报价表与纸张档案…" isStreaming />
    </div>
  );
}
