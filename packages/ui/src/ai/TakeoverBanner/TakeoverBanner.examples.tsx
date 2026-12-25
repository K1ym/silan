import { useState } from "react";
import { Button } from "../../components/index.ts";
import { TakeoverBanner } from "./TakeoverBanner.tsx";

export function ThreeHonestTakeoverStates() {
  const [compareOpen, setCompareOpen] = useState(false);
  const [resumed, setResumed] = useState(false);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <TakeoverBanner
        mode="manual_edit_unread"
        title="你刚手动保存了「杭州两日行」（第 5 版）"
        description="Silan 尚未重读最新版本，不会覆盖你的手改段落。"
        secondaryAction={{ label: "先自己写", onClick: () => {} }}
        primaryAction={{ label: "按最新版继续", onClick: () => {} }}
      />

      <TakeoverBanner
        mode="revision_conflict"
        title="这份笔记刚才有新的修改，已为你保留两个版本"
        description="未自动覆盖你的手改内容，请逐段选择保留哪一版。"
        primaryAction={{
          label: compareOpen ? "收起对照" : "逐段对照",
          onClick: () => setCompareOpen((prev) => !prev),
        }}
        compareSlot={
          compareOpen ? (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10 }}>
              <div>
                <strong>你的手改版本（第 5 版）</strong>
                <p style={{ margin: "4px 0 8px 0" }}>周六上午 9:00 高铁出发，优先选西湖东岸含早民宿。</p>
                <Button size="sm" variant="secondary" onClick={() => setCompareOpen(false)}>
                  保留我的版本
                </Button>
              </div>
              <div>
                <strong>Silan 建议版本（保留快照）</strong>
                <p style={{ margin: "4px 0 8px 0" }}>周五晚间提前抵达，对比 3 家含早民宿的免费退改截止时间。</p>
                <Button size="sm" variant="secondary" onClick={() => setCompareOpen(false)}>
                  保留此版并存快照
                </Button>
              </div>
            </div>
          ) : undefined
        }
      />

      <TakeoverBanner
        mode="interrupted_restart"
        title={resumed ? "已按你的显式指令从断点继续" : "应用重启后任务已停在断点，未自动续跑"}
        description="此前已保存的 2 处修改完好保留。"
        secondaryAction={{ label: "查看已存进度", onClick: () => {} }}
        primaryAction={{
          label: resumed ? "已触发续跑" : "从断点继续",
          disabled: resumed,
          onClick: () => setResumed(true),
        }}
      />
    </div>
  );
}
