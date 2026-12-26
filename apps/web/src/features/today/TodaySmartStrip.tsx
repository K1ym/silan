import { useState } from "react";
import { Button, Icon } from "@silan/ui";
import { describeDaemonError } from "../../transport/live-actions.ts";
import type { SilanW5W6Client } from "../../transport/w5w6-client.ts";
import type {
  FolderIcebreakerResponseView,
  PeriodicReviewResponseView,
} from "../../transport/w5w6-types.ts";
import type { WorkbenchSpaceItem } from "../../workbench/types.ts";

export interface TodaySmartStripProps {
  isLive: boolean;
  w5w6: SilanW5W6Client;
  activeSpace: WorkbenchSpaceItem | null;
  onAddCommitment: (title: string) => void;
  onError: (msg: string | null) => void;
}

/**
 * Ultra-light single-line on-demand BE-W6 smart strip:
 * - Periodic Review (F-02.09) via POST /api/spaces/:spaceId/periodic-review
 * - Folder Icebreaker 3 Suggestions (F-01.02) via POST /api/spaces/:spaceId/folder-icebreaker
 */
export function TodaySmartStrip({
  isLive,
  w5w6,
  activeSpace,
  onAddCommitment,
  onError,
}: TodaySmartStripProps) {
  const [drawer, setDrawer] = useState<"none" | "review" | "icebreaker">("none");
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewResult, setReviewResult] = useState<PeriodicReviewResponseView | null>(null);
  const [icebreakerLoading, setIcebreakerLoading] = useState(false);
  const [icebreakerResult, setIcebreakerResult] = useState<FolderIcebreakerResponseView | null>(
    null,
  );

  const handleTriggerPeriodicReview = async () => {
    if (drawer === "review" && reviewResult) {
      setDrawer("none");
      return;
    }
    setDrawer("review");
    if (!isLive || !activeSpace) {
      const now = Date.now();
      setReviewResult({
        spaceId: activeSpace?.id ?? "sp_travel_kyoto",
        budgetStatus: "completed",
        spentCostUsd: 0,
        autoDispatched: false,
        reviewWindow: {
          windowDays: 7,
          startMs: now - 7 * 86_400_000,
          endMs: now,
          generatedAtMs: now,
        },
        summary: "近 7 日稳步推进了京都 5 日慢逛手册定稿与认知科学第 4 讲摘录整理，预算留余 ¥600。",
        completedCommitments: [
          {
            id: "c_done_1",
            title: "确认往返航班与关西机场快线时刻",
            direction: "owed_by_me",
            updatedAtMs: now - 86_400_000,
          },
        ],
        openCommitments: [
          {
            id: "c_open_1",
            title: "林溪确认四条河原町酒店房型偏好",
            status: "accepted",
            direction: "owed_to_me",
            overdue: false,
          },
        ],
        deliberationShifts: [],
        preferenceTrialCandidates: [],
        touchedNotes: [],
        draftNoteId: null,
      });
      return;
    }
    setReviewLoading(true);
    onError(null);
    try {
      const res = await w5w6.runPeriodicReview(activeSpace.id, {
        windowDays: 7,
        createDraftNote: false,
        isManualOnDemand: true,
        locale: "zh",
      });
      setReviewResult(res);
    } catch (err) {
      onError(describeDaemonError(err, "触发周期复盘失败（请检查模型或本机服务状态）"));
    } finally {
      setReviewLoading(false);
    }
  };

  const handleTriggerFolderIcebreaker = async () => {
    if (drawer === "icebreaker" && icebreakerResult) {
      setDrawer("none");
      return;
    }
    setDrawer("icebreaker");
    if (!isLive || !activeSpace) {
      setIcebreakerResult({
        spaceId: activeSpace?.id ?? "sp_travel_kyoto",
        scannedRoots: [activeSpace?.mountedFolders[0] ?? "/Users/owner/京都秋季旅行"],
        totalFiles: 3,
        totalBytes: 42_000,
        truncated: false,
        ambiguities: [],
        savedSynthesis: false,
        suggestions: [
          {
            id: "sug_1",
            title: "生成逐日交通与预算核对清单",
            reason: "结合 IC 卡与单次车票测算，直接落成行前核对表",
            delegationPrompt: "根据目录中的攻略和预算文档，整理一份逐日交通与餐食核对清单。",
            targetFiles: ["京都红叶季行程.md", "12月家庭预算.csv"],
            category: "verify_numbers",
          },
          {
            id: "sug_2",
            title: "汇总清晨错峰景点开放时间",
            reason: "避免周三公休或团队高峰影响步行体验",
            delegationPrompt: "把岚山、东山与宇治各景点的最早入场时间与公休日整理成表格。",
            targetFiles: ["京都红叶季行程.md"],
            category: "organize",
          },
          {
            id: "sug_3",
            title: "梳理待同伴确认的 3 个关键决定",
            reason: "一次性同步给林溪，减少来回沟通",
            delegationPrompt: "列出出发前还需和同行朋友确认的房型、饮食与集合时间。",
            targetFiles: ["关西交通卡备忘.txt"],
            category: "review_plan",
          },
        ],
      });
      return;
    }
    setIcebreakerLoading(true);
    onError(null);
    try {
      const res = await w5w6.runFolderIcebreaker(activeSpace.id, {
        folderPath: activeSpace.mountedFolders[0],
        saveSynthesis: false,
        locale: "zh",
      });
      setIcebreakerResult(res);
    } catch (err) {
      onError(describeDaemonError(err, "文件夹破冰分析暂不可用（请先为空间挂载本机目录）"));
    } finally {
      setIcebreakerLoading(false);
    }
  };

  return (
    <section
      aria-label="按需复盘与目录破冰"
      data-today-smart-strip=""
      className="flex flex-col gap-2.5 rounded-2xl border border-border-hairline bg-card px-4 py-3 shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Icon name="star" size="xs" />
          <span>按需启发 · 仅在你点击时整理，平时零打扰</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={drawer === "review" ? "secondary" : "ghost"}
            loading={reviewLoading}
            data-today-periodic-review-btn=""
            onClick={() => void handleTriggerPeriodicReview()}
          >
            周期复盘
          </Button>
          <Button
            size="sm"
            variant={drawer === "icebreaker" ? "secondary" : "ghost"}
            loading={icebreakerLoading}
            data-today-icebreaker-btn=""
            onClick={() => void handleTriggerFolderIcebreaker()}
          >
            文件夹破冰 3 建议
          </Button>
        </div>
      </div>

      {drawer === "review" && reviewResult ? (
        <div
          data-today-periodic-review-panel=""
          className="flex flex-col gap-2 border-t border-border-hairline pt-3 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">
              近 {reviewResult.reviewWindow.windowDays} 日周期复盘摘要
            </span>
            <Button size="sm" variant="ghost" onClick={() => setDrawer("none")}>
              收起
            </Button>
          </div>
          {reviewResult.budgetStatus !== "completed" ? (
            <p className="m-0 text-muted-foreground">
              {reviewResult.budgetReason || "当前后台整理处于暂停或预算确认态，未自动消耗额度。"}
            </p>
          ) : (
            <>
              <p className="m-0 text-muted-foreground">{reviewResult.summary}</p>
              <div className="flex flex-wrap gap-3 text-[11px] text-foreground/80">
                <span>已完成承诺：{reviewResult.completedCommitments.length} 项</span>
                <span>待跟进承诺：{reviewResult.openCommitments.length} 项</span>
                <span>更新文档：{reviewResult.touchedNotes.length} 篇</span>
              </div>
            </>
          )}
        </div>
      ) : null}

      {drawer === "icebreaker" && icebreakerResult ? (
        <div
          data-today-icebreaker-panel=""
          className="flex flex-col gap-2.5 border-t border-border-hairline pt-3 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">
              已扫描目录中 {icebreakerResult.totalFiles} 份文档，为你挑出 3 个可立即开始的切入点：
            </span>
            <Button size="sm" variant="ghost" onClick={() => setDrawer("none")}>
              收起
            </Button>
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            {icebreakerResult.suggestions.slice(0, 3).map((sug) => (
              <div
                key={sug.id}
                className="flex flex-col justify-between gap-1.5 rounded-xl border border-border-hairline bg-muted/40 p-3"
              >
                <div className="font-medium text-foreground">{sug.title}</div>
                <p className="m-0 text-[11px] leading-relaxed text-muted-foreground">
                  {sug.reason}
                </p>
                <Button
                  size="sm"
                  variant="ghost"
                  className="self-start px-0 text-xs"
                  onClick={() => onAddCommitment(sug.title)}
                >
                  + 加入我来跟进
                </Button>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
