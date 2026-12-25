import { useState } from "react";
import { Button, Textarea } from "../../components/index.ts";
import {
  ThreeWayConflictPanel,
  type ThreeWayConflictBlockItem,
  type ThreeWayConflictResolutionState,
} from "./ThreeWayConflictPanel.tsx";

const INITIAL_CONFLICT: ThreeWayConflictBlockItem = {
  blockId: "blk-delivery",
  conflictKind: "human_protected",
  humanVersion: {
    text: "本周玫瑰与洋桔梗改为周一早间送达，到货后先按实际枝数复核损耗再结算。",
    savedAtLabel: "14:21 保存",
    highlightRange: [8, 16],
  },
  agentProposal: {
    text: "本周玫瑰与洋桔梗改为周五午后送达，按装箱清单统一入库结算。",
    baseRevision: 4,
    highlightRange: [8, 16],
  },
  resolutionState: "unresolved",
};

export function InlineThreeWayConflictResolution() {
  const [resolution, setResolution] = useState<ThreeWayConflictResolutionState>("unresolved");
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergedText, setMergedText] = useState(
    "本周玫瑰与洋桔梗改为周一早间送达，到货后先按实际枝数复核损耗，再按装箱清单统一入库结算。",
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {resolution !== "unresolved" ? (
        <div>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setResolution("unresolved");
              setMergeOpen(false);
            }}
          >
            再次演示并发冲突
          </Button>
        </div>
      ) : null}

      <ThreeWayConflictPanel
        baseRevision={4}
        currentRevision={5}
        preservedCleanBlockCount={3}
        adjacentSurfaceIntact
        adjacentSurfaceLabel="相邻核价计算器模块"
        conflicts={[{ ...INITIAL_CONFLICT, resolutionState: resolution }]}
        onKeepHuman={() => {
          setResolution("kept_human");
          setMergeOpen(false);
        }}
        onAcceptAgent={() => {
          setResolution("accepted_agent");
          setMergeOpen(false);
        }}
        onOpenManualMerge={() => setMergeOpen((prev) => !prev)}
        manualMergeSlot={
          mergeOpen && resolution === "unresolved" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <Textarea
                aria-label="手动合并两版文字"
                value={mergedText}
                onValueChange={setMergedText}
                rows={3}
              />
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <Button size="sm" variant="ghost" onClick={() => setMergeOpen(false)}>
                  取消
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => {
                    setResolution("merged_manually");
                    setMergeOpen(false);
                  }}
                >
                  保存合并结果
                </Button>
              </div>
            </div>
          ) : undefined
        }
      />
    </div>
  );
}
