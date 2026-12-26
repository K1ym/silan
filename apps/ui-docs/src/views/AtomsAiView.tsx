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
  CodeBlock,
  CodeBlockCode,
  CodeBlockGroup,
  Composer,
  ComposerActionGroup,
  ComposerActions,
  ComposerInput,
  ComposerItem,
  ComposerList,
  ComposerPopup,
  ComposerSubmit,
  ContextWindowRing,
  FeedbackBar,
  HonestReceipt,
  LiveActivityBar,
  Loader,
  Markdown,
  Message,
  MessageAction,
  MessageActions,
  MessageAvatar,
  MessageContent,
  PromptBar,
  PromptSuggestion,
  PyramidReport,
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
  ScrollButton,
  Source,
  SourceContent,
  SourceTrigger,
  Steps,
  StepsContent,
  StepsItem,
  StepsTrigger,
  SystemMessage,
  Tool,
  getComposerText,
  type ApprovalDecisionState,
  type ApprovalTermOverridePreset,
  type ComposerItemValue,
  type ComposerTrigger,
  type ComposerValue,
  type LiveActivityStatus,
  type PromptBarPhase,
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
import { AtomicDocStage } from "../components/AtomicDocStage.tsx";
import { getAtomDoc } from "../docs/index.ts";
import { findNavItem, type AiAtomRouteId } from "../nav-catalog.ts";

const MENTION_ITEMS: readonly ComposerItemValue[] = [
  { id: "d1", label: "京都红叶季行程.md", description: "本机空间 · 5 日动线", type: "mention", kind: "file" },
  { id: "d2", label: "12 月家庭预算.md", description: "生活账本 · 月度汇总", type: "mention", kind: "file" },
  { id: "d3", label: "本周阅读摘录.md", description: "动态笔记 · 刚刚更新", type: "mention", kind: "note" },
];

const SLASH_ITEMS: readonly ComposerItemValue[] = [
  { id: "s1", label: "整理会议纪要", description: "提炼核心结论与 3 条待办", type: "action", kind: "command" },
  { id: "s2", label: "对比预算方案", description: "生成本地只读对比表格", type: "action", kind: "command" },
];

const STREAM_SAMPLE = `已汇总 **京都秋季 5 日行程草稿**，建议优先按「岚山清晨 → 东山慢逛」串联路线，总预算可稳定控制在 **¥8,600** 以内。

| 日期 | 上午行程 | 傍晚漫步 | 预估开销 |
| --- | --- | --- | --- |
| 第 1 天 | 岚山竹林与天龙寺 | 渡月桥河畔 | ¥1,450 |
| 第 2 天 | 哲学之道与南禅寺 | 鸭川西岸 | ¥1,680 |

\`\`\`ts
export const kyotoItinerary = {
  days: 5,
  dailyPace: "舒缓步行",
  budgetCny: 8600,
} as const;
\`\`\``;

const SHIKI_SAMPLE = `import { Composer, ContextWindowRing } from "@silan/ui/ai";

export function WorkspacePromptFooter() {
  return (
    <div className="flex items-center justify-between">
      <ContextWindowRing percent={34} usageLabel="43k / 128k" />
    </div>
  );
}`;

interface Props {
  route: AiAtomRouteId;
  theme: "light" | "dark";
}

export function AtomsAiView({ route, theme }: Props) {
  const meta = findNavItem(route);
  const doc = getAtomDoc(route);

  const [composerVal, setComposerVal] = useState<ComposerValue>([]);
  const [promptBarVal, setPromptBarVal] = useState("帮我把本周公开课笔记整理成 5 张复习卡片");
  const [promptPhase, setPromptPhase] = useState<PromptBarPhase>("ready");
  const [streamLen, setStreamLen] = useState(STREAM_SAMPLE.length);
  const [isStreaming, setIsStreaming] = useState(false);
  const [reasoningStreaming, setReasoningStreaming] = useState(false);
  const [contextPct, setContextPct] = useState(36);
  const [approvalMode, setApprovalMode] = useState<"finite" | "irreversible">("finite");
  const [approvalState, setApprovalState] = useState<ApprovalDecisionState>("pending");
  const [selectedPreset, setSelectedPreset] = useState<ApprovalTermOverridePreset>("7d");
  const [customExpiresAtMs, setCustomExpiresAtMs] = useState<number | undefined>(undefined);
  const [receiptTab, setReceiptTab] = useState<"receipt" | "report">("receipt");
  const [liveStatus, setLiveStatus] = useState<LiveActivityStatus>("working");
  const [liveExpanded, setLiveExpanded] = useState(true);
  const streamTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (streamTimerRef.current !== null) window.clearTimeout(streamTimerRef.current);
    };
  }, []);

  const composerTriggers = useMemo<readonly ComposerTrigger[]>(
    () => [
      { character: "@", items: MENTION_ITEMS },
      { character: "/", items: SLASH_ITEMS },
    ],
    [],
  );

  const replayStream = () => {
    if (streamTimerRef.current !== null) window.clearTimeout(streamTimerRef.current);
    setStreamLen(0);
    setIsStreaming(true);
    let cursor = 0;
    const tick = () => {
      cursor += 20;
      if (cursor >= STREAM_SAMPLE.length) {
        setStreamLen(STREAM_SAMPLE.length);
        setIsStreaming(false);
        streamTimerRef.current = null;
        return;
      }
      setStreamLen(cursor);
      streamTimerRef.current = window.setTimeout(tick, 30);
    };
    streamTimerRef.current = window.setTimeout(tick, 30);
  };

  if (route === "atom-promptbar") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        controls={
          <SegmentedControl
            aria-label="运行阶段"
            size="sm"
            value={promptPhase}
            onValueChange={(v) => setPromptPhase(v as PromptBarPhase)}
          >
            <SegmentedControl.Item value="ready">待发送</SegmentedControl.Item>
            <SegmentedControl.Item value="streaming">流式生成中</SegmentedControl.Item>
          </SegmentedControl>
        }
      >
        <div className="flex w-full max-w-2xl flex-col gap-6">
          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              01 · Composer（支持输入 @ 引用文档、输入 / 唤起快捷指令）
            </span>
            <Composer
              value={composerVal}
              onValueChange={setComposerVal}
              triggers={composerTriggers}
              onSubmit={() => {
                const text = getComposerText(composerVal).trim();
                if (!text) return;
                toastManager.add({ title: "Composer 已发送", description: text, type: "success" });
                setComposerVal([]);
              }}
              onAction={(item) =>
                toastManager.add({ title: `触发指令：${item.label}`, type: "info" })
              }
            >
              <ComposerInput placeholder="试试键入 @ 引用本地文档，或键入 / 选择快捷指令…" />
              <ComposerPopup>
                <ComposerList>
                  {(item) => (
                    <ComposerItem key={item.id} value={item}>
                      <div className="flex flex-col">
                        <span className="text-sm font-medium text-foreground">{item.label}</span>
                        {item.description ? (
                          <span className="text-xs text-muted-foreground">{item.description}</span>
                        ) : null}
                      </div>
                    </ComposerItem>
                  )}
                </ComposerList>
              </ComposerPopup>
              <ComposerActions>
                <ComposerActionGroup>
                  <Badge variant="soft" tone="neutral">
                    @ 文档提及
                  </Badge>
                  <Badge variant="soft" tone="neutral">
                    / 斜杠指令
                  </Badge>
                </ComposerActionGroup>
                <div className="flex items-center gap-2">
                  <ContextWindowRing percent={34} usageLabel="43k / 128k" />
                  <ComposerSubmit
                    render={
                      <IconButton size="sm" variant="primary" shape="circle" aria-label="发送">
                        <Icon name="arrow-up" size="xs" />
                      </IconButton>
                    }
                  />
                </div>
              </ComposerActions>
            </Composer>
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              02 · PromptBar（带附件芯片与流式停止态的完整底栏原语）
            </span>
            <PromptBar
              phase={promptPhase}
              value={promptBarVal}
              onValueChange={setPromptBarVal}
              onSubmit={(payload) =>
                toastManager.add({ title: "PromptBar 提交", description: payload.value, type: "success" })
              }
              onStop={() => {
                setPromptPhase("ready");
                toastManager.add({ title: "已停止当前生成", type: "info" });
              }}
            >
              <PromptBar.Attachments
                items={[
                  { id: "a1", kind: "note", label: "公开课第 4 讲.md", metaLabel: "本地笔记" },
                  { id: "a2", kind: "file", label: "期末复习大纲.pdf", metaLabel: "1.2 MB" },
                ]}
                onRemove={() => toastManager.add({ title: "已移除附件", type: "info" })}
              />
              <PromptBar.Input placeholder="继续补充要求…" />
              <PromptBar.Toolbar
                leadingSlot={
                  <span className="text-xs text-muted-foreground">仅读取已附带的 2 份文档</span>
                }
                trailingSlot={<PromptBar.SubmitOrStopButton />}
              />
            </PromptBar>
          </div>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-prompt-suggestion") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex w-full max-w-xl flex-col gap-6">
          <div className="flex flex-wrap gap-2">
            {[
              "梳理本周 3 篇阅读摘录的核心观点",
              "按顺路程度排一份京都 5 日行程",
              "检查 12 月家庭固定开支是否有遗漏",
            ].map((s) => (
              <PromptSuggestion
                key={s}
                size="sm"
                onClick={() => toastManager.add({ title: `已填入：${s}`, type: "info" })}
              >
                {s}
              </PromptSuggestion>
            ))}
          </div>

          <div className="flex flex-col gap-1 rounded-xl bg-background p-3 shadow-xs/5">
            <span className="px-2 pb-1 text-[11px] font-medium text-muted-foreground">
              关键字高亮列表模式（highlight=&quot;预算&quot;）
            </span>
            <PromptSuggestion highlight="预算">汇总 12 月家庭预算与固定开支</PromptSuggestion>
            <PromptSuggestion highlight="预算">对比京都秋季 5 日机酒预算方案</PromptSuggestion>
            <PromptSuggestion highlight="预算">生成下季度个人学习预算建议</PromptSuggestion>
          </div>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-chat-container") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="relative h-80 w-full max-w-xl overflow-hidden rounded-2xl border border-border bg-background">
          <ChatContainerRoot className="h-full px-5 py-4">
            <ChatContainerContent className="gap-4">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="flex flex-col gap-2">
                  <div className="flex justify-end">
                    <div className="rounded-2xl bg-surface-bubble px-3.5 py-2 text-xs text-foreground">
                      第 {i + 1} 轮：请汇总今天阅读笔记里的重点内容。
                    </div>
                  </div>
                  <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                    已完成第 {i + 1} 轮本机只读整理，向上滚动时右下角会自动浮现 ScrollButton 一键回到底部。
                  </p>
                </div>
              ))}
              <ChatContainerScrollAnchor />
            </ChatContainerContent>
            <div className="pointer-events-none sticky bottom-3 flex justify-end pr-1">
              <ScrollButton className="pointer-events-auto" />
            </div>
          </ChatContainerRoot>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-message") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex w-full max-w-xl flex-col gap-5 rounded-2xl bg-background p-6 shadow-xs/5">
          <div className="flex justify-end">
            <div className="max-w-md rounded-2xl bg-surface-bubble px-4 py-2.5 text-sm text-foreground">
              把本周 3 篇设计心理学摘录合并成一页复习笔记。
            </div>
          </div>

          <Message className="items-start gap-3">
            <MessageAvatar src="" alt="Silan" fallback="SL" />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <MessageContent markdown className="bg-transparent p-0">
                {"已整合 **3 篇设计心理学摘录**，提炼出「示能性」「心智模型」与「即时反馈」三条核心笔记。"}
              </MessageContent>
              <MessageActions>
                <MessageAction tooltip="复制 Markdown">
                  <IconButton
                    size="sm"
                    variant="ghost"
                    aria-label="复制"
                    onClick={() => toastManager.add({ title: "已复制内容", type: "success" })}
                  >
                    <Icon name="copy" size="xs" />
                  </IconButton>
                </MessageAction>
                <MessageAction tooltip="重新整理">
                  <IconButton
                    size="sm"
                    variant="ghost"
                    aria-label="重试"
                    onClick={() => toastManager.add({ title: "正在重新整理", type: "info" })}
                  >
                    <Icon name="refresh-cw" size="xs" />
                  </IconButton>
                </MessageAction>
              </MessageActions>
            </div>
          </Message>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-markdown") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        controls={
          <Button
            size="sm"
            variant="secondary"
            leading={<Icon name="refresh-cw" size="xs" />}
            onClick={replayStream}
          >
            {isStreaming ? "流式输出中…" : "重播流式 CJK 渲染"}
          </Button>
        }
      >
        <div className="w-full max-w-2xl rounded-2xl bg-background p-6 shadow-xs/5">
          <Markdown isAnimating={isStreaming}>{STREAM_SAMPLE.slice(0, streamLen)}</Markdown>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-codeblock") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="w-full max-w-xl">
          <CodeBlock>
            <CodeBlockGroup className="border-b border-border bg-muted/40 px-4 py-2 text-xs">
              <span className="font-mono text-muted-foreground">workspace-footer.tsx</span>
              <Button
                size="sm"
                variant="ghost"
                leading={<Icon name="copy" size="xs" />}
                onClick={() => {
                  void navigator.clipboard?.writeText(SHIKI_SAMPLE);
                  toastManager.add({ title: "已复制代码", type: "success" });
                }}
              >
                复制
              </Button>
            </CodeBlockGroup>
            <CodeBlockCode
              code={SHIKI_SAMPLE}
              language="tsx"
              theme={theme === "dark" ? "github-dark-default" : "github-light"}
              className="[&>pre]:!bg-transparent"
            />
          </CodeBlock>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-cot") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="w-full max-w-xl rounded-2xl bg-background p-6 shadow-xs/5">
          <ChainOfThought>
            <ChainOfThoughtStep defaultOpen>
              <ChainOfThoughtTrigger leftIcon={<Icon name="search" size="xs" />}>
                检索本机旅行空间文档（命中 3 篇）
              </ChainOfThoughtTrigger>
              <ChainOfThoughtContent>
                <ChainOfThoughtItem>读取「京都红叶季行程.md」与「秋季旅行预算表.md」</ChainOfThoughtItem>
                <ChainOfThoughtItem>过滤重复地点，保留清晨开放的岚山与东山路线</ChainOfThoughtItem>
              </ChainOfThoughtContent>
            </ChainOfThoughtStep>
            <ChainOfThoughtStep defaultOpen={false}>
              <ChainOfThoughtTrigger leftIcon={<Icon name="check-circle" size="xs" />}>
                核对总预算与每日步行强度
              </ChainOfThoughtTrigger>
              <ChainOfThoughtContent>
                <ChainOfThoughtItem>每日步行距离控制在 8 公里以内，总计 ¥8,600</ChainOfThoughtItem>
              </ChainOfThoughtContent>
            </ChainOfThoughtStep>
          </ChainOfThought>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-reasoning") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        controls={
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setReasoningStreaming((s) => !s)}
          >
            {reasoningStreaming ? "结束思考（自动折叠）" : "模拟流式思考（自动展开）"}
          </Button>
        }
      >
        <div className="w-full max-w-xl rounded-2xl bg-background p-6 shadow-xs/5">
          <Reasoning isStreaming={reasoningStreaming} open={reasoningStreaming ? true : undefined}>
            <ReasoningTrigger className="text-sm font-medium">
              {reasoningStreaming ? "正在思考交通与预算平衡…" : "查看深度思考摘要（耗时 1.6 秒）"}
            </ReasoningTrigger>
            <ReasoningContent markdown className="mt-2 text-xs leading-relaxed">
              {
                "优先比较 **关西周游券** 与单次 IC 卡扣费：5 天内跨城仅 2 次，直接刷 IC 卡比买周游券节省约 **¥320**，且不用受限指定路线。"
              }
            </ReasoningContent>
          </Reasoning>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-steps") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="w-full max-w-xl rounded-2xl bg-background p-6 shadow-xs/5">
          <Steps defaultOpen>
            <StepsTrigger leftIcon={<Icon name="list" size="xs" />}>
              已完成 3 步只读整理（未触发外部动作）
            </StepsTrigger>
            <StepsContent>
              <StepsItem>1. 扫描本机「学习资料」目录中的 4 篇课程笔记</StepsItem>
              <StepsItem>2. 抽取核心概念、公式与 5 条易错提醒</StepsItem>
              <StepsItem>3. 生成只读复习卡片草稿并留存本机快照</StepsItem>
            </StepsContent>
          </Steps>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-tool") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex w-full max-w-xl flex-col gap-3">
          <Tool
            defaultOpen
            toolPart={{
              type: "检索本地行程文档",
              state: "output-available",
              input: { 空间: "旅行规划", 关键字: "京都红叶" },
              output: { 命中文档: 3, 行程天数: 5, 预估预算: "¥8,600" },
            }}
          />
          <Tool
            toolPart={{
              type: "核对本机日历空闲时段",
              state: "input-streaming",
              input: { 月份: "2026-11" },
            }}
          />
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-source") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Source href="#kyoto-itinerary">
            <SourceTrigger label="1 · 京都红叶季行程.md" showFavicon />
            <SourceContent
              sourceLabel="本地文档"
              title="京都红叶季行程.md（本机）"
              description="岚山清晨步行、东山寺社开放时段与周边餐馆备选清单。"
            />
          </Source>
          <Source href="#family-budget">
            <SourceTrigger label="2 · 12 月家庭预算表.md" showFavicon />
            <SourceContent
              sourceLabel="本地文档"
              title="12 月家庭预算表.md（本机）"
              description="固定开支、储蓄目标与旅行专项预算汇总。"
            />
          </Source>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-feedback-bar") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <FeedbackBar
          title="这份行程与预算整理是否清晰？"
          onHelpful={() => toastManager.add({ title: "已记录正向反馈", type: "success" })}
          onNotHelpful={() => toastManager.add({ title: "已记录改进建议", type: "info" })}
          onClose={() => toastManager.add({ title: "已收起反馈条", type: "info" })}
        />
      </AtomicDocStage>
    );
  }

  if (route === "atom-loader") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="grid w-full max-w-xl gap-5 rounded-2xl bg-background p-6 shadow-xs/5 sm:grid-cols-2">
          <div className="flex items-center justify-between rounded-xl bg-surface-app/75 px-4 py-3">
            <span className="text-xs text-muted-foreground">流光文字</span>
            <Loader variant="text-shimmer" text="正在整理本地笔记…" />
          </div>
          <div className="flex items-center justify-between rounded-xl bg-surface-app/75 px-4 py-3">
            <span className="text-xs text-muted-foreground">输入三点</span>
            <Loader variant="typing" />
          </div>
          <div className="flex items-center justify-between rounded-xl bg-surface-app/75 px-4 py-3">
            <span className="text-xs text-muted-foreground">旋转细环</span>
            <Loader variant="circular" />
          </div>
          <div className="flex items-center justify-between rounded-xl bg-surface-app/75 px-4 py-3">
            <span className="text-xs text-muted-foreground">克制波纹</span>
            <Loader variant="wave" />
          </div>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-system-message") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex w-full max-w-xl flex-col gap-3">
          <SystemMessage
            variant="action"
            fill
            cta={{
              label: "查看摘要",
              variant: "outline",
              onClick: () => toastManager.add({ title: "已展开历史摘要", type: "info" }),
            }}
          >
            已自动压缩较早的 12 轮历史对话，核心结论与文档引用完整保留。
          </SystemMessage>
          <SystemMessage variant="warning" fill>
            当前空间为只读模式；若要写入新草稿，请先授予限时写入权限。
          </SystemMessage>
          <SystemMessage variant="error">
            外部邮件服务握手超时，已自动停止重试，避免重复投递。
          </SystemMessage>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-context-ring") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        controls={
          <SegmentedControl
            aria-label="占用级别"
            size="sm"
            value={String(contextPct)}
            onValueChange={(v) => setContextPct(Number(v))}
          >
            <SegmentedControl.Item value="36">充裕 36%</SegmentedControl.Item>
            <SegmentedControl.Item value="80">预警 80%</SegmentedControl.Item>
            <SegmentedControl.Item value="94">临限 94%</SegmentedControl.Item>
          </SegmentedControl>
        }
      >
        <div className="flex flex-col items-center gap-6">
          <div className="flex flex-wrap items-center justify-center gap-4">
            <ContextWindowRing
              percent={contextPct}
              usageLabel={`${Math.round((contextPct / 100) * 128)}k / 128k`}
              onClick={() => toastManager.add({ title: `当前上下文占用 ${contextPct}%`, type: "info" })}
            />
            <ContextWindowRing percent={24} usageLabel="31k / 128k" />
            <ContextWindowRing percent={78} usageLabel="100k / 128k" />
            <ContextWindowRing percent={95} usageLabel="122k / 128k" />
          </div>
          <p className="m-0 text-xs text-muted-foreground">
            75% 以下使用当前主题色；75%–89% 转为温和预警色；90% 以上提醒一键整理上下文。
          </p>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-approval-card") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        controls={
          <SegmentedControl
            aria-label="确认卡类型"
            size="sm"
            value={approvalMode}
            onValueChange={(v) => {
              setApprovalMode(v as "finite" | "irreversible");
              setApprovalState("pending");
            }}
          >
            <SegmentedControl.Item value="finite">限时授权</SegmentedControl.Item>
            <SegmentedControl.Item value="irreversible">不可撤回动作</SegmentedControl.Item>
          </SegmentedControl>
        }
      >
        <div className="flex w-full max-w-xl flex-col gap-4">
          {approvalMode === "finite" ? (
            <ApprovalCard
              fiberId="atom-approval-finite"
              decisionState={approvalState}
              horizon={{ kind: "finite", durationMs: 7 * 86_400_000 }}
              allowInPlaceTermOverride
              proposedPreset="7d"
              selectedPreset={selectedPreset}
              customExpiresAtMs={customExpiresAtMs}
              isTermEdited={selectedPreset !== "7d"}
              referenceDateIso="2026-12-26"
              question="允许自动整理「旅行规划」中的行程笔记并更新预算汇总？"
              detailsSlot={
                <p className="m-0 text-xs text-muted-foreground">
                  仅限读写本机「旅行规划」目录的 Markdown 文档，到期自动失效，随时可撤销。
                </p>
              }
              settledSummary="已按你选择的期限生效，可随时收回。"
              onTermOverrideChange={(preset, customMs) => {
                setSelectedPreset(preset);
                setCustomExpiresAtMs(customMs);
              }}
              onApprove={() => setApprovalState("settled")}
              onApproveOnceFallback={() => setApprovalState("settled")}
              onReject={() => setApprovalState("rejected")}
            />
          ) : (
            <ApprovalCard
              fiberId="atom-approval-irreversible"
              decisionState={approvalState}
              horizon={{
                kind: "irreversible_immediate",
                actionKind: "external_send",
                recipientOrTarget: "同行好友邮件组（friends@trip.example）",
                serviceLabel: "外部邮件",
                recurrence: "one_time",
                recurrenceLabel: "单次发送",
              }}
              question="将确认后的京都 5 日行程与预算明细发送给同行好友？"
              detailsSlot={
                <p className="m-0 text-xs text-muted-foreground">
                  发出后无法撤回。系统已锁定单次执行，禁止扩展为长期授权。
                </p>
              }
              settledSummary="已按你的确认发出邮件，并留存本机发送回执。"
              onApprove={() => setApprovalState("settled")}
              onReject={() => setApprovalState("rejected")}
            />
          )}
          {approvalState !== "pending" ? (
            <div className="flex justify-end">
              <Button size="sm" variant="ghost" onClick={() => setApprovalState("pending")}>
                重置为待确认
              </Button>
            </div>
          ) : null}
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-honest-receipt") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        controls={
          <SegmentedControl
            aria-label="回执与汇报切换"
            size="sm"
            value={receiptTab}
            onValueChange={(v) => setReceiptTab(v as "receipt" | "report")}
          >
            <SegmentedControl.Item value="receipt">HonestReceipt</SegmentedControl.Item>
            <SegmentedControl.Item value="report">PyramidReport</SegmentedControl.Item>
          </SegmentedControl>
        }
      >
        <div className="w-full max-w-xl">
          {receiptTab === "receipt" ? (
            <HonestReceipt
              receiptKind="partial"
              statusTag="已留存本地"
              committedLine="已更新本机「12 月家庭预算.md」并生成增量快照"
              remainingLine="提醒邮件尚未发出：网络握手超时，未发生重复投递"
              replayForbidden
              replayForbiddenLabel="自动重放已锁定"
              replayForbiddenReason="涉及外部投递，未经你再次确认不会自动重试"
              artifactAction={{
                label: "打开本地草稿",
                onOpen: () => toastManager.add({ title: "已打开家庭预算文档", type: "info" }),
              }}
            />
          ) : (
            <PyramidReport
              eyebrowMeta={{ label: "离页完成汇报", elapsedLabel: "耗时 00:36" }}
              headline="已整合 3 篇公开课摘录并生成 5 条核心复习卡片。"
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
                { id: "e1", lead: "概念归类", text: "提炼示能性、心智模型与反馈闭环三组要点。" },
                { id: "e2", lead: "原件保真", text: "每条卡片均附带原始课堂页码定位。" },
              ]}
            />
          )}
        </div>
      </AtomicDocStage>
    );
  }

  return (
    <AtomicDocStage
      category={meta.groupLabel}
      title={meta.title}
      subtitle={meta.subtitle}
      summary={meta.summary}
      doc={doc}
      theme={theme}
      controls={
        <SegmentedControl
          aria-label="运行状态"
          size="sm"
          value={liveStatus}
          onValueChange={(v) => setLiveStatus(v as LiveActivityStatus)}
        >
          <SegmentedControl.Item value="working">执行中</SegmentedControl.Item>
          <SegmentedControl.Item value="waiting">等待确认</SegmentedControl.Item>
          <SegmentedControl.Item value="done">已完成</SegmentedControl.Item>
        </SegmentedControl>
      }
    >
      <div className="w-full max-w-xl">
        <LiveActivityBar
          status={liveStatus}
          docked={false}
          expanded={liveExpanded}
          onExpandedChange={setLiveExpanded}
          stepLabel={
            liveStatus === "done"
              ? "已完成本周 3 篇公开课摘录整理"
              : liveStatus === "waiting"
                ? "等待你确认是否写入复习空间"
                : "正在提炼核心要点与复习问题…"
          }
          elapsedLabel="00:18"
          scopeLabel="仅读取本机「学习资料」空间"
        >
          <LiveActivityBar.Panel
            steps={[
              { id: "s1", label: "读取公开课第 4 讲.md", state: "done" },
              { id: "s2", label: "提炼 5 条核心复习要点", state: liveStatus === "working" ? "active" : "done" },
              { id: "s3", label: "生成可回滚笔记快照", state: liveStatus === "done" ? "done" : "queued" },
            ]}
            onStop={liveStatus === "working" ? () => setLiveStatus("waiting") : undefined}
          />
        </LiveActivityBar>
      </div>
    </AtomicDocStage>
  );
}
