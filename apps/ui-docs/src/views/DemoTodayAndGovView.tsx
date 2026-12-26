import {
  ApprovalCard,
  ArtifactRefCard,
  HonestReceipt,
  PyramidReport,
  TakeoverBanner,
  type ApprovalDecisionState,
  type ApprovalTermOverridePreset,
  type TakeoverBannerMode,
} from "@silan/ui/ai";
import {
  Badge,
  Button,
  Calendar,
  Checkbox,
  CollectionView,
  SegmentedControl,
  Textarea,
  formatCalendarDate,
  toastManager,
  type CollectionGroupDef,
  type CollectionItem,
} from "@silan/ui/components";
import {
  IrreversibleForgetDialog,
  RemoteExecutionAttributionBar,
} from "@silan/ui/patterns";
import { useState } from "react";
import { findNavItem, type ComposedDemoRouteId } from "../nav-catalog.ts";

const WEEKDAYS_ZH = [
  "星期日",
  "星期一",
  "星期二",
  "星期三",
  "星期四",
  "星期五",
  "星期六",
] as const;

const COLLECTION_GROUPS: readonly CollectionGroupDef[] = [
  { id: "article", label: "文章", tone: "sage" },
  { id: "book", label: "书籍", tone: "amber" },
  { id: "course", label: "课程", tone: "mist" },
];

const INITIAL_COLLECTION_ITEMS: readonly CollectionItem[] = [
  {
    id: "c1",
    title: "慢思考与长期主义写作指南",
    topic: "个人表达",
    groupId: "article",
    creator: "林清玄",
    status: "done",
    summary: "如何通过每天 20 分钟无干扰纸面书写，沉淀可长期复用的个人思考与随笔。",
    updatedLabel: "刚刚",
  },
  {
    id: "c2",
    title: "京都秋季清晨步行路线备忘",
    topic: "旅行规划",
    groupId: "article",
    creator: "本机笔记",
    status: "in_progress",
    summary: "清晨 07:30 走岚山竹林与渡月桥，避开高峰客流并顺路串联东山寺社。",
    updatedLabel: "昨天",
  },
  {
    id: "c3",
    title: "掌控习惯（Atomic Habits）",
    topic: "效率与复盘",
    groupId: "book",
    creator: "James Clear",
    status: "done",
    summary: "用环境提示与微习惯回路代替意志力消耗，建立可持续的每日复盘节奏。",
    updatedLabel: "3 天前",
  },
  {
    id: "c4",
    title: "模式语言：城镇·建筑·构造",
    topic: "空间设计",
    groupId: "book",
    creator: "Christopher Alexander",
    status: "todo",
    summary: "探讨日常空间里的采光、尺度、留白与呼吸感，对工作台界面秩序很有启发。",
    updatedLabel: "上周",
  },
  {
    id: "c5",
    title: "认知科学公开课：心智模型与反馈",
    topic: "思维方法",
    groupId: "course",
    creator: "MIT OpenCourseWare",
    status: "in_progress",
    summary: "第 4 讲系统梳理示能性、心智模型与即时反馈闭环，已提炼 5 张复习卡片。",
    updatedLabel: "2 天前",
  },
  {
    id: "c6",
    title: "家庭长期预算与冬季出行梳理",
    topic: "生活账本",
    groupId: "course",
    creator: "本机专题",
    status: "todo",
    summary: "固定开支核对、年度储蓄目标与 12 月京都 5 日行程预算（¥8,600）一页汇总。",
    updatedLabel: "上周",
  },
];

export function DemoTodayAndGovView({
  route,
}: {
  route: Extract<ComposedDemoRouteId, "demo-today-collections" | "demo-governance-collab">;
}) {
  const meta = findNavItem(route);

  const [todayDate, setTodayDate] = useState<Date | undefined>(new Date(2026, 11, 26));
  const [todayTasks, setTodayTasks] = useState<string[]>(["t1"]);
  const [todayNote, setTodayNote] = useState(
    "上午集中完成设计系统评审，下午整理阅读笔记与下周行程安排。\n\n- 保持专注时间段零打扰\n- 晚间散步 30 分钟",
  );
  const [collectionItems, setCollectionItems] = useState<CollectionItem[]>(() => [
    ...INITIAL_COLLECTION_ITEMS,
  ]);

  const [approvalState, setApprovalState] = useState<ApprovalDecisionState>("pending");
  const [selectedPreset, setSelectedPreset] = useState<ApprovalTermOverridePreset>("7d");
  const [customMs, setCustomMs] = useState<number | undefined>(undefined);
  const [remoteStopped, setRemoteStopped] = useState(false);
  const [takeoverMode, setTakeoverMode] = useState<TakeoverBannerMode>("manual_edit_unread");
  const [forgetOpen, setForgetOpen] = useState(false);

  if (route === "demo-today-collections") {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-10 px-6 py-9 sm:px-10">
        <header className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{meta.groupLabel} / 03</span>
          <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground">
            {meta.title}
          </h1>
          <p className="m-0 text-sm text-muted-foreground">{meta.summary}</p>
        </header>

        <section
          data-demo-today-tray=""
          className="flex flex-col gap-7 rounded-[18px] border border-border/55 bg-card-tray p-5 sm:p-6"
        >
          <div className="grid gap-5 lg:grid-cols-[1fr_auto]">
            <div className="flex flex-col gap-5 rounded-[14px] border border-border/80 bg-card p-6 shadow-card sm:p-7">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex items-baseline gap-2.5">
                  <h2 className="m-0 text-2xl font-semibold tracking-tight text-foreground">
                    Today
                  </h2>
                  <span className="font-mono text-sm text-muted-foreground">
                    {formatCalendarDate(todayDate) || "2026-12-26"} ·{" "}
                    {WEEKDAYS_ZH[(todayDate ?? new Date(2026, 11, 26)).getDay()]}
                  </span>
                </div>
                <Badge variant="soft" tone="neutral">
                  已完成 {todayTasks.length} / 3
                </Badge>
              </div>

              <Checkbox.Group
                value={todayTasks}
                onValueChange={setTodayTasks}
                allValues={["t1", "t2", "t3"]}
              >
                <Checkbox value="t1" label="09:30 完成设计系统主题色对比评审" />
                <Checkbox value="t2" label="14:00 梳理京都 5 日行程与同行预算" />
                <Checkbox value="t3" label="19:30 归档本周公开课 3 篇摘录" />
              </Checkbox.Group>

              <div className="border-t border-border/60 pt-4">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">
                  今日随笔（Daily Note）
                </span>
                <Textarea
                  autoResize
                  variant="plain"
                  value={todayNote}
                  onChange={(e) => setTodayNote(e.target.value)}
                  aria-label="今日随笔"
                />
              </div>
            </div>

            <div className="flex flex-col items-center justify-start rounded-[14px] border border-border/80 bg-card p-3 shadow-card">
              <Calendar mode="single" selected={todayDate} onSelect={setTodayDate} />
            </div>
          </div>
        </section>

        <CollectionView
          title="个人知识与资料合集"
          subtitle="本机实时索引 · 支持分组折叠、多视图切换与行内新增"
          groups={COLLECTION_GROUPS}
          items={collectionItems}
          onItemsChange={setCollectionItems}
          onItemSelect={(item) =>
            toastManager.add({
              title: item.title,
              description: `${item.topic} · ${item.creator}`,
              type: "info",
            })
          }
          onCreateView={() =>
            toastManager.add({
              title: "新建自定义视图",
              description: "支持按标签、日期或状态保存专属筛选视图。",
              type: "info",
            })
          }
        />
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-6 py-9 sm:px-10">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{meta.groupLabel} / 04</span>
          <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground">{meta.title}</h1>
          <p className="m-0 max-w-2xl text-sm text-muted-foreground">{meta.summary}</p>
        </div>
        <Button size="sm" variant="danger-ghost" onClick={() => setForgetOpen(true)}>
          测试彻底遗忘确认弹窗
        </Button>
      </header>

      <section
        data-demo-governance-tray=""
        className="flex flex-col gap-5 rounded-[18px] border border-border/55 bg-card-tray p-5 sm:p-6"
      >
        <div className="grid gap-5 lg:grid-cols-2">
          <ApprovalCard
          fiberId="demo-gov-approval"
          decisionState={approvalState}
          horizon={{ kind: "finite", durationMs: 7 * 86_400_000 }}
          allowInPlaceTermOverride
          proposedPreset="7d"
          selectedPreset={selectedPreset}
          customExpiresAtMs={customMs}
          isTermEdited={selectedPreset !== "7d"}
          referenceDateIso="2026-12-26"
          question="允许后台自动整理「公开课学习资料」目录中的新增摘录并更新复习卡？"
          detailsSlot={
            <p className="m-0 text-xs text-muted-foreground">
              仅读写本机「公开课学习资料」空间，不访问外部网络；到期自动收回权限。
            </p>
          }
          settledSummary="授权已生效，随时可在空间设置中收回。"
          onTermOverrideChange={(preset, ms) => {
            setSelectedPreset(preset);
            setCustomMs(ms);
          }}
          onApprove={() => setApprovalState("settled")}
          onApproveOnceFallback={() => setApprovalState("settled")}
          onReject={() => setApprovalState("rejected")}
        />

        <HonestReceipt
          receiptKind="partial"
          statusTag="已留存本地"
          committedLine="已更新本机「12 月家庭预算」并保存增量回滚快照"
          remainingLine="周报同步邮件尚未发送：远端网络中断，系统已自动锁定防重放"
          replayForbidden
          replayForbiddenLabel="自动重放已锁定"
          replayForbiddenReason="外部投递前需人工二次确认，防止重复发送"
          artifactAction={{
            label: "打开本地文档",
            onOpen: () => toastManager.add({ title: "已打开家庭预算文档", type: "info" }),
          }}
        />
      </div>

        <div className="grid gap-5 lg:grid-cols-2">
          <PyramidReport
          eyebrowMeta={{ label: "离页完成汇报", elapsedLabel: "耗时 00:38" }}
          headline="已完成本周 3 篇公开课摘录整理，并生成 5 条核心复习卡片。"
          artifactRefsSlot={
            <ArtifactRefCard
              variant="compact"
              kind="note"
              title="认知科学第 4 讲复习卡片"
              metaLabel="动态笔记 · 刚刚更新"
              openLabel="打开笔记"
              onOpen={() => toastManager.add({ title: "已打开复习笔记", type: "info" })}
            />
          }
          evidenceBullets={[
            { id: "e1", lead: "重点提炼", text: "串联示能性、心智模型与反馈闭环 3 组核心概念。" },
            { id: "e2", lead: "安全留痕", text: "原始笔记完整保留，支持一键回退至整理前状态。" },
          ]}
        />

        <div className="flex flex-col gap-4">
          <RemoteExecutionAttributionBar
            executorDeviceName="书房 MacBook Pro"
            executorDeviceKind="laptop"
            runStatus={remoteStopped ? "done" : "working"}
            stopped={remoteStopped}
            taskSummary="正在本机整理本周阅读摘录，完成后同步摘要至当前设备。"
            elapsedLabel="00:24"
            dataLocalityNote="原始文档仅留在书房 MacBook Pro，不经第三方云端。"
            onInspectProgress={() => toastManager.add({ title: "查看远程实时进度", type: "info" })}
            onStopRemote={() => {
              setRemoteStopped(true);
              toastManager.add({ title: "已停止远端整理任务", type: "info" });
            }}
          />

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">协作接管状态</span>
            <SegmentedControl
              aria-label="接管状态切换"
              size="sm"
              value={takeoverMode}
              onValueChange={(v) => setTakeoverMode(v as TakeoverBannerMode)}
            >
              <SegmentedControl.Item value="manual_edit_unread">手改未重读</SegmentedControl.Item>
              <SegmentedControl.Item value="revision_conflict">双版本冲突</SegmentedControl.Item>
              <SegmentedControl.Item value="interrupted_restart">中断恢复</SegmentedControl.Item>
            </SegmentedControl>
          </div>

          <TakeoverBanner
            mode={takeoverMode}
            title={
              takeoverMode === "manual_edit_unread"
                ? "你刚修改了第 2 天京都行程"
                : takeoverMode === "revision_conflict"
                  ? "检测到并发修改，已完整保留双版本"
                  : "重启中断了上一轮预算汇总"
            }
            description="你的手改内容已安全保留，不会静默覆盖；随时可决定采纳方式。"
            primaryAction={{
              label: "让 Silan 重读最新内容",
              onClick: () => toastManager.add({ title: "已同步最新人工修改", type: "success" }),
            }}
          />
        </div>
      </div>
      </section>

      <IrreversibleForgetDialog
        open={forgetOpen}
        targetName="2025 个人体检 PDF 摘录"
        externalCopyBoundaryNote="此前已导出至本机下载目录或通过邮件发出的副本不受本次清理影响。"
        onArchiveInstead={() => {
          setForgetOpen(false);
          toastManager.add({ title: "已改为安全归档", type: "success" });
        }}
        onCancel={() => setForgetOpen(false)}
        onConfirmForget={() => {
          setForgetOpen(false);
          toastManager.add({ title: "演示模式：已触发彻底遗忘确认流程", type: "info" });
        }}
      />
    </div>
  );
}
