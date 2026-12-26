import {
  ApprovalCard,
  ArtifactRefCard,
  ChainOfThought,
  ChainOfThoughtContent,
  ChainOfThoughtItem,
  ChainOfThoughtStep,
  ChainOfThoughtTrigger,
  ChatContainerContent,
  ChatContainerRoot,
  ChatContainerScrollAnchor,
  Composer,
  ComposerActionGroup,
  ComposerActions,
  ComposerInput,
  ComposerItem,
  ComposerList,
  ComposerPopup,
  ComposerSubmit,
  FeedbackBar,
  HonestReceipt,
  LiveActivityBar,
  Loader,
  Markdown,
  Message,
  MessageContent,
  PyramidReport,
  Source,
  SourceContent,
  SourceTrigger,
  Steps,
  StepsContent,
  StepsItem,
  StepsTrigger,
  Tool,
  getComposerText,
  type ApprovalDecisionState,
  type ApprovalTermOverridePreset,
  type ComposerItemValue,
  type ComposerTrigger,
  type ComposerValue,
  type LiveActivityStatus,
} from "@silan/ui/ai";
import {
  Badge,
  Button,
  Icon,
  IconButton,
  SegmentedControl,
  toastManager,
} from "@silan/ui/components";
import { useEffect, useMemo, useRef, useState } from "react";
import { findNavItem, type StudioRouteId } from "../nav-catalog.ts";

interface AiNativeViewProps {
  route: Extract<StudioRouteId, "ai-stream" | "ai-governance">;
}

const FULL_STREAM_MARKDOWN = `已整理本地 **3 份京都秋季行程笔记**，建议优先按「岚山清晨 → 东山慢逛」串联 5 日路线，总预算可稳定控制在 **¥8,600** 以内。

\`\`\`ts
export const kyotoItinerary = {
  days: 5,
  season: "深秋红叶",
  dailyPace: "舒缓步行",
  budgetCny: 8600,
} as const;
\`\`\``;

const MENTION_ITEMS: readonly ComposerItemValue[] = [
  {
    id: "doc-itinerary",
    label: "京都红叶季行程.md",
    description: "本机空间 · 5 日动线与寺社开放时间",
    type: "mention",
    kind: "file",
  },
  {
    id: "doc-budget",
    label: "秋季旅行预算表.md",
    description: "本机空间 · 机酒与交通费用预估",
    type: "mention",
    kind: "file",
  },
  {
    id: "doc-checklist",
    label: "出发前行装清单.md",
    description: "动态笔记 · 今日更新",
    type: "mention",
    kind: "note",
  },
];

const SLASH_ITEMS: readonly ComposerItemValue[] = [
  {
    id: "cmd-compare",
    label: "对比交通方案",
    description: "生成周游券与单次购票费用对比表",
    type: "action",
    kind: "command",
  },
  {
    id: "cmd-draft",
    label: "整理行程摘要",
    description: "仅生成本地草稿，分享前由你最终确认",
    type: "action",
    kind: "command",
  },
  {
    id: "cmd-summary",
    label: "提炼行前待办",
    description: "从对话中提取 3 条可执行准备事项",
    type: "action",
    kind: "command",
  },
];

interface UserExtraTurn {
  readonly id: string;
  readonly prompt: string;
  readonly reply: string;
}

export function AiNativeView({ route }: AiNativeViewProps) {
  const meta = findNavItem(route);

  // ── Stream Showcase State ──
  const [streamLen, setStreamLen] = useState(FULL_STREAM_MARKDOWN.length);
  const [isStreaming, setIsStreaming] = useState(false);
  const [composerValue, setComposerValue] = useState<ComposerValue>([]);
  const [extraTurns, setExtraTurns] = useState<readonly UserExtraTurn[]>([]);
  const [feedbackOpen, setFeedbackOpen] = useState(true);
  const streamTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (streamTimerRef.current !== null) {
        window.clearTimeout(streamTimerRef.current);
      }
    };
  }, []);

  const replayStream = () => {
    if (streamTimerRef.current !== null) {
      window.clearTimeout(streamTimerRef.current);
      streamTimerRef.current = null;
    }
    setStreamLen(0);
    setIsStreaming(true);
    let cursor = 0;
    const tick = () => {
      cursor += 18;
      if (cursor >= FULL_STREAM_MARKDOWN.length) {
        setStreamLen(FULL_STREAM_MARKDOWN.length);
        setIsStreaming(false);
        streamTimerRef.current = null;
        return;
      }
      setStreamLen(cursor);
      streamTimerRef.current = window.setTimeout(tick, 35);
    };
    streamTimerRef.current = window.setTimeout(tick, 35);
  };

  const composerTriggers = useMemo<readonly ComposerTrigger[]>(
    () => [
      { character: "@", items: MENTION_ITEMS },
      { character: "/", items: SLASH_ITEMS },
    ],
    [],
  );

  const handleComposerSubmit = () => {
    const text = getComposerText(composerValue).trim();
    if (!text) return;
    setExtraTurns((prev) => [
      ...prev,
      {
        id: `turn-${prev.length + 1}`,
        prompt: text,
        reply: `已收到你的要求「${text}」。已在本机草拟对应清单，所有外部发送均需你再次确认后才会执行。`,
      },
    ]);
    setComposerValue([]);
  };

  // ── Governance Showcase State ──
  const [govTab, setGovTab] = useState("approval");
  const [approvalMode, setApprovalMode] = useState("finite");
  const [approvalState, setApprovalState] = useState<ApprovalDecisionState>("pending");
  const [selectedPreset, setSelectedPreset] = useState<ApprovalTermOverridePreset>("7d");
  const [customExpiresAtMs, setCustomExpiresAtMs] = useState<number | undefined>(undefined);
  const [receiptMode, setReceiptMode] = useState<"partial" | "outcome_unknown">("partial");
  const [liveStatus, setLiveStatus] = useState<LiveActivityStatus>("working");
  const [liveExpanded, setLiveExpanded] = useState(true);

  if (route === "ai-stream") {
    const visibleMarkdown = FULL_STREAM_MARKDOWN.slice(0, streamLen);

    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-8 py-7">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-brand-text">{meta.groupLabel}</span>
            <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground">
              {meta.title}
            </h1>
            <p className="m-0 max-w-2xl text-sm text-muted-foreground">
              {meta.summary}
            </p>
          </div>

          <Button
            size="sm"
            variant="secondary"
            leading={<Icon name="refresh-cw" size="xs" />}
            onClick={replayStream}
          >
            {isStreaming ? "正在流式输出…" : "重播流式输出"}
          </Button>
        </header>

        {/* Single focused conversation stage (zero nested cards) */}
        <section className="flex flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-xs/5">
          <ChatContainerRoot className="px-6 py-5 sm:px-8">
            <ChatContainerContent className="mx-auto max-w-2xl gap-4">
              {/* User turn */}
              <div className="flex justify-end">
                <div className="max-w-lg rounded-2xl bg-surface-bubble px-4 py-2.5 text-sm leading-relaxed text-foreground">
                  帮我整合本地 3 份京都秋季行程笔记，排出一份步调舒缓的 5 日预算结构。
                </div>
              </div>

              {/* Assistant turn */}
              <Message className="flex-col gap-3">
                <ChainOfThought>
                  <ChainOfThoughtStep defaultOpen={false}>
                    <ChainOfThoughtTrigger leftIcon={<Icon name="search" size="xs" />}>
                      检索本机 3 份旅行笔记与预算表（已完成 2 步）
                    </ChainOfThoughtTrigger>
                    <ChainOfThoughtContent>
                      <ChainOfThoughtItem>
                        已读取「京都红叶季行程.md」与「秋季旅行预算表.md」
                      </ChainOfThoughtItem>
                      <ChainOfThoughtItem>
                        按区域合并岚山、东山与宇治动线，避免重复折返
                      </ChainOfThoughtItem>
                    </ChainOfThoughtContent>
                  </ChainOfThoughtStep>
                </ChainOfThought>

                <Steps defaultOpen={false}>
                  <StepsTrigger leftIcon={<Icon name="list" size="xs" />}>
                    查看执行步骤（仅只读整理，未触发外部动作）
                  </StepsTrigger>
                  <StepsContent>
                    <StepsItem>1. 读取本地行程文档与预算清单（耗时 0.14s）</StepsItem>
                    <StepsItem>2. 生成只读结构化草案，未发起任何外部预订</StepsItem>
                  </StepsContent>
                </Steps>

                <Tool
                  className="mt-0"
                  defaultOpen={false}
                  toolPart={{
                    type: "检索本地行程文档",
                    state: "output-available",
                    input: {
                      空间: "旅行规划",
                      文档: ["京都红叶季行程.md", "秋季旅行预算表.md"],
                    },
                    output: {
                      行程天数: 5,
                      预估总预算: "¥8,600",
                      节奏建议: "舒缓步行",
                    },
                  }}
                />

                {isStreaming ? (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Loader variant="text-shimmer" size="sm" text="正在流式排版 CJK 与代码块" />
                  </div>
                ) : null}

                <MessageContent
                  markdown
                  isAnimating={isStreaming}
                  className="bg-transparent p-0"
                >
                  {visibleMarkdown}
                </MessageContent>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Source href="#kyoto-itinerary">
                    <SourceTrigger label="1 · 京都红叶季行程.md" showFavicon />
                    <SourceContent
                      sourceLabel="本地文档"
                      title="京都红叶季行程.md（本地）"
                      description="岚山清晨步行、东山寺社开放时段与周边餐馆备选清单。"
                    />
                  </Source>
                  <Source href="#kyoto-budget">
                    <SourceTrigger label="2 · 秋季旅行预算表.md" showFavicon />
                    <SourceContent
                      sourceLabel="本地文档"
                      title="秋季旅行预算表.md（本地）"
                      description="机酒、交通周游券与 5 日餐饮明细，合计预估 ¥8,600。"
                    />
                  </Source>
                </div>

                {feedbackOpen ? (
                  <div className="pt-1">
                    <FeedbackBar
                      title="这份行程与预算整理是否清晰？"
                      onHelpful={() =>
                        toastManager.add({ title: "已记录正向反馈", type: "success" })
                      }
                      onNotHelpful={() =>
                        toastManager.add({ title: "已记录改进建议", type: "info" })
                      }
                      onClose={() => setFeedbackOpen(false)}
                    />
                  </div>
                ) : null}
              </Message>

              {extraTurns.map((turn) => (
                <div key={turn.id} className="flex flex-col gap-4">
                  <div className="flex justify-end">
                    <div className="max-w-lg rounded-2xl bg-surface-bubble px-4 py-2.5 text-sm text-foreground">
                      {turn.prompt}
                    </div>
                  </div>
                  <div className="text-sm leading-relaxed text-foreground">
                    <Markdown>{turn.reply}</Markdown>
                  </div>
                </div>
              ))}

              <ChatContainerScrollAnchor />
            </ChatContainerContent>
          </ChatContainerRoot>

          {/* Bottom Composer bar */}
          <div className="border-t border-border bg-muted/25 px-6 py-4 sm:px-8">
            <div className="mx-auto max-w-2xl">
              <Composer
                value={composerValue}
                onValueChange={setComposerValue}
                onSubmit={handleComposerSubmit}
                triggers={composerTriggers}
                onAction={(item) => {
                  toastManager.add({
                    title: `已触发指令：${item.label}`,
                    description: item.description,
                    type: "info",
                  });
                }}
              >
                <ComposerInput placeholder="继续追问，输入 @ 引用本地文档或 / 唤起快捷指令…" />
                <ComposerPopup>
                  <ComposerList>
                    {(item) => (
                      <ComposerItem key={item.id} value={item}>
                        <div className="flex flex-col">
                          <span className="text-sm font-medium text-foreground">{item.label}</span>
                          {item.description ? (
                            <span className="text-xs text-muted-foreground">
                              {item.description}
                            </span>
                          ) : null}
                        </div>
                      </ComposerItem>
                    )}
                  </ComposerList>
                </ComposerPopup>
                <ComposerActions>
                  <ComposerActionGroup>
                    <Badge variant="soft" tone="neutral">
                      输入 @ 引用文档
                    </Badge>
                    <Badge variant="soft" tone="neutral">
                      输入 / 快捷指令
                    </Badge>
                  </ComposerActionGroup>
                  <ComposerSubmit
                    render={
                      <IconButton
                        size="sm"
                        variant="primary"
                        shape="circle"
                        aria-label="发送对话"
                      >
                        <Icon name="arrow-up" size="xs" />
                      </IconButton>
                    }
                  />
                </ComposerActions>
              </Composer>
            </div>
          </div>
        </section>
      </div>
    );
  }

  // ── Governance Patterns Stage (one focused showcase at a time) ──
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-8 py-12">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-brand-text">{meta.groupLabel}</span>
          <h1 className="m-0 text-3xl font-semibold tracking-tight text-foreground">
            {meta.title}
          </h1>
          <p className="m-0 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            {meta.summary}
          </p>
        </div>

        <SegmentedControl aria-label="治理组件切换" value={govTab} onValueChange={setGovTab}>
          <SegmentedControl.Item value="approval">授权确认卡</SegmentedControl.Item>
          <SegmentedControl.Item value="receipt">诚实回执</SegmentedControl.Item>
          <SegmentedControl.Item value="report">成果汇报</SegmentedControl.Item>
          <SegmentedControl.Item value="activity">底栏运行条</SegmentedControl.Item>
        </SegmentedControl>
      </header>

      <section className="flex min-h-96 flex-col items-center justify-center rounded-2xl border border-border bg-surface-app/70 p-8 sm:p-12">
        {govTab === "approval" ? (
          <div className="flex w-full max-w-xl flex-col gap-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <SegmentedControl
                aria-label="确认卡类型"
                size="sm"
                value={approvalMode}
                onValueChange={(next) => {
                  setApprovalMode(next);
                  setApprovalState("pending");
                }}
              >
                <SegmentedControl.Item value="finite">限时授权（可原地改期）</SegmentedControl.Item>
                <SegmentedControl.Item value="irreversible">不可撤回外部发送</SegmentedControl.Item>
              </SegmentedControl>

              {approvalState !== "pending" ? (
                <Button size="sm" variant="ghost" onClick={() => setApprovalState("pending")}>
                  重置为待确认
                </Button>
              ) : null}
            </div>

            {approvalMode === "finite" ? (
              <ApprovalCard
                fiberId="fiber-studio-finite"
                decisionState={approvalState}
                horizon={{ kind: "finite", durationMs: 7 * 24 * 60 * 60 * 1000 }}
                allowInPlaceTermOverride
                proposedPreset="7d"
                selectedPreset={selectedPreset}
                customExpiresAtMs={customExpiresAtMs}
                isTermEdited={selectedPreset !== "7d"}
                referenceDateIso="2026-04-12"
                question="允许自动整理「春季冷链备货」中的新增报价单并同步摘要？"
                detailsSlot={
                  <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                    仅读取并写入本机「春季冷链备货」空间内的 Markdown 笔记，不连接外部邮箱或支付通道；到期自动失效，也可随时在设置中收回。
                  </p>
                }
                settledSummary="已按你选择的期限生效，可在空间权限页随时收回。"
                onTermOverrideChange={(preset, customMs) => {
                  setSelectedPreset(preset);
                  setCustomExpiresAtMs(customMs);
                }}
                onApprove={() => {
                  setApprovalState("settled");
                  toastManager.add({ title: "已确认本次授权", type: "success" });
                }}
                onApproveOnceFallback={() => {
                  setApprovalState("settled");
                  toastManager.add({ title: "已改为仅限本次执行", type: "info" });
                }}
                onReject={() => {
                  setApprovalState("rejected");
                  toastManager.add({ title: "已拒绝本次请求", type: "info" });
                }}
              />
            ) : (
              <ApprovalCard
                fiberId="fiber-studio-irreversible"
                decisionState={approvalState}
                horizon={{
                  kind: "irreversible_immediate",
                  actionKind: "external_send",
                  recipientOrTarget: "青禾花艺订单邮箱（orders@qinghe-floral.example）",
                  serviceLabel: "外部邮件",
                  amountDisplay: "¥4,360",
                  recurrence: "one_time",
                  recurrenceLabel: "单次试单",
                }}
                question="向青禾花艺发送春季首单采购确认邮件（含 20 扎花材明细）？"
                detailsSlot={
                  <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                    发出后外部收件方会立刻收到邮件，无法撤回。系统已锁定单次执行，禁止扩展为长期授权。
                  </p>
                }
                settledSummary="已按你的确认发出邮件，并在本机留存发送回执。"
                onApprove={() => {
                  setApprovalState("settled");
                  toastManager.add({ title: "已确认并执行发送", type: "success" });
                }}
                onReject={() => {
                  setApprovalState("rejected");
                  toastManager.add({ title: "已取消外部发送", type: "info" });
                }}
              />
            )}
          </div>
        ) : null}

        {govTab === "receipt" ? (
          <div className="flex w-full max-w-xl flex-col gap-5">
            <div className="flex justify-start">
              <SegmentedControl
                aria-label="回执状态"
                size="sm"
                value={receiptMode}
                onValueChange={(v) => setReceiptMode(v as "partial" | "outcome_unknown")}
              >
                <SegmentedControl.Item value="partial">部分完成（禁用重放）</SegmentedControl.Item>
                <SegmentedControl.Item value="outcome_unknown">外部结果待核验</SegmentedControl.Item>
              </SegmentedControl>
            </div>

            {receiptMode === "partial" ? (
              <HonestReceipt
                receiptKind="partial"
                statusTag="已留存本地"
                committedLine="已更新本机「春季花材报价.md」并生成试单草稿（20 扎）"
                remainingLine="外部邮件尚未发出：发件服务连接超时，未发生重复投递"
                replayForbidden
                replayForbiddenLabel="自动重放已锁定"
                replayForbiddenReason="涉及外部投递，系统不会在未经确认时自动重试"
                artifactAction={{
                  label: "查看本地草稿",
                  onOpen: () => toastManager.add({ title: "已定位到试单草稿", type: "info" }),
                }}
                recoveryActions={[
                  {
                    id: "inspect",
                    label: "查看失败原因",
                    variant: "secondary",
                    onSelect: () => toastManager.add({ title: "SMTP 握手超时（3.2s）", type: "info" }),
                  },
                ]}
              />
            ) : (
              <HonestReceipt
                receiptKind="outcome_unknown"
                statusTag="需人工核对"
                committedLine="已将发货通知请求提交至物流接口"
                remainingLine="网络中断导致未收到对方确认回执，无法判定是否已受理"
                replayForbidden
                replayForbiddenLabel="禁止自动重发"
                replayForbiddenReason="请先核对对方后台记录，避免重复下单"
                recoveryActions={[
                  {
                    id: "check-status",
                    label: "查询对方状态",
                    variant: "primary",
                    onSelect: () => toastManager.add({ title: "正在只读查询受理记录", type: "info" }),
                  },
                ]}
              />
            )}
          </div>
        ) : null}

        {govTab === "report" ? (
          <div className="flex w-full max-w-xl flex-col gap-4">
            <PyramidReport
              eyebrowMeta={{ label: "离页完成汇报", elapsedLabel: "耗时 00:42" }}
              headline="已整理 3 家花材商报价并形成试单方案，建议优先选择青禾花艺。"
              artifactRefsSlot={
                <ArtifactRefCard
                  variant="compact"
                  kind="note"
                  title="春季花材报价与冷链对比"
                  metaLabel="动态笔记 · 刚刚更新 · 3 家供应商明细"
                  openLabel="打开笔记"
                  onOpen={() => toastManager.add({ title: "已打开动态笔记", type: "info" })}
                />
              }
              evidenceBullets={[
                { id: "e1", lead: "价格最优", text: "白玫瑰 ¥240 / 扎，较均价低 8.5%。" },
                { id: "e2", lead: "冷链稳定", text: "冷链一号车 07:15 准点直达，近 30 天损耗率 1.8%。" },
              ]}
              pendingDecision={{
                label: "待你决定（1）",
                prompt: "是否按 20 扎试单标准草拟发送给青禾花艺的确认邮件？",
                urgency: "when_convenient",
                actionSlot: (
                  <>
                    <Button
                      size="sm"
                      variant="accent"
                      onClick={() => toastManager.add({ title: "已生成邮件草稿", type: "success" })}
                    >
                      草拟试单邮件
                    </Button>
                    <Button size="sm" variant="ghost">
                      稍后处理
                    </Button>
                  </>
                ),
              }}
            />
          </div>
        ) : null}

        {govTab === "activity" ? (
          <div className="flex w-full max-w-xl flex-col gap-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl
                aria-label="运行条状态"
                size="sm"
                value={liveStatus}
                onValueChange={(v) => setLiveStatus(v as LiveActivityStatus)}
              >
                <SegmentedControl.Item value="working">执行中</SegmentedControl.Item>
                <SegmentedControl.Item value="waiting">等待确认</SegmentedControl.Item>
                <SegmentedControl.Item value="done">已完成</SegmentedControl.Item>
              </SegmentedControl>
              <Button size="sm" variant="ghost" onClick={() => setLiveExpanded((e) => !e)}>
                {liveExpanded ? "收起详情" : "展开详情"}
              </Button>
            </div>

            <LiveActivityBar
              status={liveStatus}
              docked={false}
              expanded={liveExpanded}
              onExpandedChange={setLiveExpanded}
              stepLabel={
                liveStatus === "done"
                  ? "已完成 3 份春季报价单整理"
                  : liveStatus === "waiting"
                    ? "等待你确认试单邮件内容"
                    : "正在核对冷链一号车卸货排班…"
              }
              elapsedLabel="00:18"
              scopeLabel="仅读取本机「春季冷链备货」空间"
              quickAction={
                liveStatus === "done"
                  ? {
                      label: "打开原件",
                      onClick: () => toastManager.add({ title: "已定位成果原件", type: "info" }),
                    }
                  : undefined
              }
            >
              <LiveActivityBar.Panel
                steps={[
                  { id: "s1", label: "读取春季花材报价.md", state: "done" },
                  {
                    id: "s2",
                    label: "核对冷链一号车排班.md",
                    state: liveStatus === "working" ? "active" : "done",
                  },
                  {
                    id: "s3",
                    label: "汇总推荐供应商与试单明细",
                    state: liveStatus === "done" ? "done" : "queued",
                  },
                ]}
                onStop={
                  liveStatus === "working"
                    ? () => setLiveStatus("waiting")
                    : undefined
                }
                onOpenArtifact={
                  liveStatus === "done"
                    ? () => toastManager.add({ title: "已打开对比笔记", type: "info" })
                    : undefined
                }
              />
            </LiveActivityBar>
          </div>
        ) : null}
      </section>
    </div>
  );
}
