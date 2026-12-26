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
  ContentCard,
  Icon,
  SegmentedControl,
  Textarea,
  formatCalendarDate,
  toastManager,
  type ContentCardTone,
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

const COLLECTIONS: readonly {
  readonly id: string;
  readonly tone: ContentCardTone;
  readonly title: string;
  readonly meta: string;
  readonly preview: string;
  readonly bullets: readonly string[];
  readonly count: string;
  readonly updated: string;
  readonly icon: "calendar" | "book-open" | "layers" | "bookmark";
}[] = [
  {
    id: "c1",
    tone: "warm",
    title: "每周复盘与计划",
    meta: "周期笔记 · 本周更新",
    preview: "本周重点推进纸面手感与分舱精修，下周聚焦空间权限联动。",
    bullets: ["完成设计系统卡片实测", "整理下周三项优先级"],
    count: "12 篇文档",
    updated: "刚刚",
    icon: "calendar",
  },
  {
    id: "c2",
    tone: "mist",
    title: "京都秋季旅行",
    meta: "行程规划 · 5 日慢逛",
    preview: "岚山清晨步行、东山寺社动线与餐宿交通预算一页汇总。",
    bullets: ["07:30 岚山竹林与渡月桥", "预算控制 ¥8,600 以内"],
    count: "6 篇文档",
    updated: "昨天",
    icon: "book-open",
  },
  {
    id: "c3",
    tone: "sage",
    title: "公开课学习资料",
    meta: "课程摘录 · 认知科学",
    preview: "第 4 讲：示能性、心智模型与即时反馈闭环核心复习卡片。",
    bullets: ["3 组核心概念对照", "5 条易错辨析提醒"],
    count: "9 篇文档",
    updated: "3 天前",
    icon: "layers",
  },
  {
    id: "c4",
    tone: "stone",
    title: "家庭月度预算",
    meta: "生活账本 · 12 月",
    preview: "固定开支、年度储蓄进度与冬季旅行专项预留明细记录。",
    bullets: ["固定支出核对完毕", "旅行专项余量 ¥600"],
    count: "14 篇文档",
    updated: "上周",
    icon: "bookmark",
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

          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between px-0.5">
              <h2 className="m-0 text-sm font-medium text-foreground">
                结构化合集 Collections
              </h2>
              <span className="text-xs text-muted-foreground">4 个活跃空间 · 本机实时索引</span>
            </div>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {COLLECTIONS.map((item) => (
                <ContentCard
                  key={item.id}
                  tone={item.tone}
                  icon={<Icon name={item.icon} size="xs" />}
                  title={item.title}
                  meta={item.meta}
                  onClick={() => toastManager.add({ title: `打开合集：${item.title}`, type: "info" })}
                  preview={
                    <div className="flex flex-col gap-2">
                      <p className="m-0 line-clamp-2 text-[12px] leading-relaxed text-muted-foreground">
                        {item.preview}
                      </p>
                      <div className="flex flex-col gap-1 rounded-[7px] bg-surface-subtle/85 px-2 py-1.5 text-[11px] text-foreground/80">
                        {item.bullets.map((line) => (
                          <span key={line} className="truncate">
                            · {line}
                          </span>
                        ))}
                      </div>
                    </div>
                  }
                  footer={
                    <>
                      <span>{item.count}</span>
                      <span>{item.updated}</span>
                    </>
                  }
                />
              ))}
            </div>
          </div>
        </section>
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
