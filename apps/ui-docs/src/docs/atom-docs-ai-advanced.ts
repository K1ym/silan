import type { AtomDocMeta } from "../components/AtomicDocStage.tsx";
import type { AdvancedAtomRouteId, AiAtomRouteId } from "../nav-catalog.ts";
import type { V26AtomRouteId } from "./atom-docs-v26.ts";

export const AI_AND_ADVANCED_ATOM_DOCS: Record<
  Exclude<AiAtomRouteId | AdvancedAtomRouteId, V26AtomRouteId>,
  AtomDocMeta
> = {
  "atom-promptbar": {
    importPath: 'import { Composer, ComposerActions, ComposerInput, ComposerSubmit, PromptBar } from "@silan/ui/ai";',
    sourceTag: "coss Composer + Silan PromptBar",
    code: `import {
  Composer,
  ComposerActions,
  ComposerInput,
  ComposerSubmit,
  ContextWindowRing,
} from "@silan/ui/ai";
import { Icon, IconButton } from "@silan/ui/components";

export function PromptBarExample() {
  return (
    <Composer
      triggers={[
        {
          character: "@",
          items: [{ id: "d1", label: "京都红叶季行程", type: "mention" }],
        },
        {
          character: "/",
          items: [{ id: "c1", label: "提炼今日待办", type: "action" }],
        },
      ]}
    >
      <ComposerInput placeholder="输入 @ 引用文档，输入 / 唤起快捷指令…" />
      <ComposerActions>
        <ContextWindowRing percent={34} usageLabel="43k / 128k" />
        <ComposerSubmit
          render={
            <IconButton
              size="sm"
              variant="primary"
              shape="circle"
              aria-label="发送"
            >
              <Icon name="arrow-up" size="xs" />
            </IconButton>
          }
        />
      </ComposerActions>
    </Composer>
  );
}`,
    props: [
      { name: "triggers", type: "readonly ComposerTrigger[]", description: "配置 @ 提及与 / 斜杠指令数据源，自动弹出无障碍浮层列表" },
      { name: "value / onValueChange", type: "ComposerValue", description: "富结构化输入值，保留文档令牌芯片与纯文本" },
      { name: "PromptBar[phase]", type: '"idle" | "ready" | "streaming" | "stopping" | "disabled"', defaultValue: '"idle"', description: "完整工作台底栏状态，支持流式停止按钮与附件预览条" },
    ],
  },
  "atom-prompt-suggestion": {
    importPath: 'import { PromptSuggestion } from "@silan/ui/ai";',
    sourceTag: "prompt-kit · MIT",
    code: `import { PromptSuggestion } from "@silan/ui/ai";

export function PromptSuggestionExample() {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <PromptSuggestion>帮我整理本周公开课摘录</PromptSuggestion>
        <PromptSuggestion>按顺路度排好京都 5 日行程</PromptSuggestion>
      </div>
      <PromptSuggestion layout="list" highlight="预算">
        汇总 12 月家庭预算与固定开支
      </PromptSuggestion>
    </div>
  );
}`,
    props: [
      { name: "layout", type: '"chip" | "list"', defaultValue: '"chip"', description: "chip 为无描边柔底提示条；list 为 Craft 助手无框建议行" },
      { name: "highlight", type: "string", description: "传入搜索词时自动高亮匹配词段" },
    ],
  },
  "atom-chat-container": {
    importPath: 'import { ChatContainerContent, ChatContainerRoot, ChatContainerScrollAnchor, ScrollButton } from "@silan/ui/ai";',
    sourceTag: "prompt-kit + use-stick-to-bottom",
    code: `import {
  ChatContainerContent,
  ChatContainerRoot,
  ChatContainerScrollAnchor,
  ScrollButton,
} from "@silan/ui/ai";

export function ChatContainerExample() {
  return (
    <div className="relative h-72 rounded-2xl border bg-card">
      <ChatContainerRoot className="h-full p-5">
        <ChatContainerContent className="gap-4">
          <div>自动吸底对话内容…</div>
          <ChatContainerScrollAnchor />
        </ChatContainerContent>
        <div className="pointer-events-none sticky bottom-3 flex justify-end">
          <ScrollButton className="pointer-events-auto" />
        </div>
      </ChatContainerRoot>
    </div>
  );
}`,
    props: [
      { name: "ChatContainerRoot", type: "StickToBottom", description: "流式输出自动跟随底部，用户向上滚动即立即让权" },
      { name: "ScrollButton", type: "Button", description: "离开底部时平滑浮现的一键回底悬浮圆钮" },
    ],
  },
  "atom-message": {
    importPath: 'import { Message, MessageAction, MessageActions, MessageContent } from "@silan/ui/ai";',
    sourceTag: "prompt-kit · MIT",
    code: `import {
  Message,
  MessageAction,
  MessageActions,
  MessageContent,
} from "@silan/ui/ai";
import { Icon, IconButton } from "@silan/ui/components";

export function MessageExample() {
  return (
    <Message className="flex-col items-stretch gap-2">
      <MessageContent markdown className="bg-transparent p-0">
        已按时间顺序汇总 **3 份本周阅读笔记**。
      </MessageContent>
      <MessageActions>
        <MessageAction tooltip="复制内容">
          <IconButton size="sm" variant="ghost" aria-label="复制">
            <Icon name="copy" size="xs" />
          </IconButton>
        </MessageAction>
      </MessageActions>
    </Message>
  );
}`,
    props: [
      { name: "MessageContent[markdown]", type: "boolean", defaultValue: "false", description: "设为 true 时内置交由 Streamdown 进行流式 Markdown 渲染" },
      { name: "MessageAction[tooltip]", type: "ReactNode", description: "为底部微操作按钮附带 Base UI Tooltip 提示" },
    ],
  },
  "atom-markdown": {
    importPath: 'import { Markdown } from "@silan/ui/ai";',
    sourceTag: "Streamdown + Shiki",
    code: `import { Markdown } from "@silan/ui/ai";

interface Props {
  text: string;
  streaming: boolean;
}

export function MarkdownExample({ text, streaming }: Props) {
  return <Markdown isAnimating={streaming}>{text}</Markdown>;
}`,
    props: [
      { name: "children", type: "string", description: "Markdown 原文，支持未闭合语法块平滑流式渲染" },
      { name: "isAnimating", type: "boolean", defaultValue: "false", description: "流式输出中启用防抖断行与平滑字符过渡" },
    ],
  },
  "atom-codeblock": {
    importPath: 'import { CodeBlock, CodeBlockCode, CodeBlockGroup } from "@silan/ui/ai";',
    sourceTag: "prompt-kit + Shiki",
    code: `import {
  CodeBlock,
  CodeBlockCode,
  CodeBlockGroup,
} from "@silan/ui/ai";

export function CodeBlockExample() {
  return (
    <CodeBlock>
      <CodeBlockGroup className="border-b px-4 py-2 text-xs">
        <span>kyoto-plan.ts</span>
      </CodeBlockGroup>
      <CodeBlockCode language="ts" code={"export const days = 5;"} />
    </CodeBlock>
  );
}`,
    props: [
      { name: "code", type: "string", description: "待语法高亮的源码字符串" },
      { name: "language", type: "string", defaultValue: '"tsx"', description: "Shiki 支持的语言标识（ts / tsx / json / bash 等）" },
      { name: "theme", type: "string", defaultValue: '"github-light"', description: "可随亮暗态切换 github-light / github-dark-default" },
    ],
  },
  "atom-cot": {
    importPath: 'import { ChainOfThought, ChainOfThoughtContent, ChainOfThoughtItem, ChainOfThoughtStep, ChainOfThoughtTrigger } from "@silan/ui/ai";',
    sourceTag: "prompt-kit · Base UI",
    code: `import {
  ChainOfThought,
  ChainOfThoughtContent,
  ChainOfThoughtItem,
  ChainOfThoughtStep,
  ChainOfThoughtTrigger,
} from "@silan/ui/ai";

export function ChainOfThoughtExample() {
  return (
    <ChainOfThought>
      <ChainOfThoughtStep defaultOpen>
        <ChainOfThoughtTrigger>
          核对本机 3 篇行程攻略与预算表
        </ChainOfThoughtTrigger>
        <ChainOfThoughtContent>
          <ChainOfThoughtItem>读取「京都红叶季行程」</ChainOfThoughtItem>
          <ChainOfThoughtItem>
            按片区合并步行路线，避开早高峰
          </ChainOfThoughtItem>
        </ChainOfThoughtContent>
      </ChainOfThoughtStep>
    </ChainOfThought>
  );
}`,
    props: [
      { name: "ChainOfThoughtStep[defaultOpen]", type: "boolean", defaultValue: "false", description: "单个推理节点的默认展开状态，尾部常驻轻量展开箭头" },
      { name: "ChainOfThoughtTrigger[leftIcon]", type: "ReactNode", description: "步骤左侧淡灰线性图标，与下方 1px 竖线精准对齐" },
    ],
  },
  "atom-reasoning": {
    importPath: 'import { Reasoning, ReasoningContent, ReasoningTrigger } from "@silan/ui/ai";',
    sourceTag: "prompt-kit · MIT",
    code: `import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from "@silan/ui/ai";

export function ReasoningExample({ streaming }: { streaming: boolean }) {
  return (
    <Reasoning isStreaming={streaming}>
      <ReasoningTrigger>查看思考过程（耗时 1.8 秒）</ReasoningTrigger>
      <ReasoningContent markdown>
        先对比直达车与周游券价格，再依据住宿位置筛选最顺路的上午行程。
      </ReasoningContent>
    </Reasoning>
  );
}`,
    props: [
      { name: "isStreaming", type: "boolean", defaultValue: "false", description: "开启时自动展开展示流式思考，结束后自动折叠收起" },
      { name: "ReasoningContent[markdown]", type: "boolean", defaultValue: "false", description: "支持将思考正文以 Markdown 排版渲染" },
    ],
  },
  "atom-steps": {
    importPath: 'import { Steps, StepsContent, StepsItem, StepsTrigger } from "@silan/ui/ai";',
    sourceTag: "prompt-kit · Base UI",
    code: `import {
  Steps,
  StepsContent,
  StepsItem,
  StepsTrigger,
} from "@silan/ui/ai";

export function StepsExample() {
  return (
    <Steps defaultOpen>
      <StepsTrigger>已完成 3 步只读整理</StepsTrigger>
      <StepsContent>
        <StepsItem>1. 读取本机公开课笔记目录</StepsItem>
        <StepsItem>2. 提取 5 条核心概念与例题</StepsItem>
        <StepsItem>3. 生成只读复习卡片草稿</StepsItem>
      </StepsContent>
    </Steps>
  );
}`,
    props: [
      { name: "defaultOpen", type: "boolean", defaultValue: "true", description: "步骤折叠面板初始展开状态" },
      { name: "StepsContent[bar]", type: "ReactNode", description: "自定义左侧纵向连接指示线" },
    ],
  },
  "atom-tool": {
    importPath: 'import { Tool } from "@silan/ui/ai";',
    sourceTag: "prompt-kit · Base UI",
    code: `import { Tool } from "@silan/ui/ai";

export function ToolExample() {
  return (
    <Tool
      toolPart={{
        type: "已检索 3 份京都旅行笔记",
        state: "output-available",
        input: { 空间: "旅行规划", 关键字: "京都" },
        output: { 命中文档: 3, 预估预算: "¥8,600" },
      }}
    />
  );
}`,
    props: [
      { name: "toolPart.type", type: "string", description: "自然语言动词短语，无框行内静默展示，点击按需展开" },
      { name: "toolPart.state", type: '"input-streaming" | "input-available" | "output-available" | "output-error"', description: "流式态自动扫光，错误态温和标红，原始参数收于二级折叠" },
    ],
  },
  "atom-source": {
    importPath: 'import { Source, SourceContent, SourceTrigger } from "@silan/ui/ai";',
    sourceTag: "prompt-kit · Local-First",
    code: `import { Source, SourceContent, SourceTrigger } from "@silan/ui/ai";

export function SourceExample() {
  return (
    <Source href="#kyoto-itinerary">
      <SourceTrigger label="1 · 京都红叶季行程" showFavicon />
      <SourceContent
        sourceLabel="本地文档"
        title="京都红叶季行程"
        description="岚山清晨步行、东山寺社开放时段与餐宿预算。"
      />
    </Source>
  );
}`,
    props: [
      { name: "SourceTrigger[label]", type: "string | number", description: "6px 圆角轻标签，内置零外网请求的本地文档图标" },
      { name: "SourceContent[sourceLabel]", type: "string", description: "本地锚点时的干净来源标签，不暴露原始 #hash" },
    ],
  },
  "atom-feedback-bar": {
    importPath: 'import { FeedbackBar } from "@silan/ui/ai";',
    sourceTag: "prompt-kit · MIT",
    code: `import { FeedbackBar } from "@silan/ui/ai";

export function FeedbackBarExample() {
  return (
    <FeedbackBar
      onCopy={() => {}}
      onRetry={() => {}}
      onHelpful={() => {}}
      onNotHelpful={() => {}}
    />
  );
}`,
    props: [
      { name: "variant", type: '"inline" | "card"', defaultValue: '"inline"', description: "默认无框单行微动作条，与正文左边缘光学校齐" },
      { name: "onCopy / onRetry / onHelpful / onNotHelpful", type: "() => void", description: "复制、重试、正向反馈与改进建议回调" },
    ],
  },
  "atom-loader": {
    importPath: 'import { Loader } from "@silan/ui/ai";',
    sourceTag: "prompt-kit + Motion",
    code: `import { Loader } from "@silan/ui/ai";

export function LoaderExample() {
  return (
    <div className="flex flex-wrap items-center gap-6">
      <Loader variant="text-shimmer" text="正在整理本机笔记…" />
      <Loader variant="typing" />
      <Loader variant="circular" />
      <Loader variant="wave" />
    </div>
  );
}`,
    props: [
      { name: "variant", type: '"circular" | "typing" | "wave" | "bars" | "pulse-dot" | "text-shimmer" | "loading-dots"', defaultValue: '"circular"', description: "根据场景选择克制无噪加载形态" },
      { name: "size", type: '"sm" | "md" | "lg"', defaultValue: '"md"', description: "视觉尺寸阶梯" },
    ],
  },
  "atom-system-message": {
    importPath: 'import { SystemMessage } from "@silan/ui/ai";',
    sourceTag: "prompt-kit · MIT",
    code: `import { SystemMessage } from "@silan/ui/ai";

export function SystemMessageExample() {
  return (
    <div className="flex flex-col gap-3">
      <SystemMessage
        variant="action"
        fill
        cta={{ label: "查看摘要", variant: "outline" }}
      >
        已自动压缩较早的 12 轮历史消息，核心结论完整保留。
      </SystemMessage>
      <SystemMessage variant="warning" fill>
        当前仅授予只读权限，若需导出文件请先确认授权。
      </SystemMessage>
    </div>
  );
}`,
    props: [
      { name: "variant", type: '"action" | "warning" | "error"', defaultValue: '"action"', description: "对话系统提示的语义级别" },
      { name: "fill", type: "boolean", defaultValue: "false", description: "浅柔底面填充或发丝边框样式" },
      { name: "cta", type: "{ label, onClick?, variant? }", description: "可选内联操作按钮" },
    ],
  },
  "atom-context-ring": {
    importPath: 'import { ContextWindowRing } from "@silan/ui/ai";',
    sourceTag: "Silan AI Atom",
    code: `import { ContextWindowRing } from "@silan/ui/ai";

export function ContextWindowRingExample() {
  return (
    <div className="flex items-center gap-3">
      <ContextWindowRing percent={32} usageLabel="41k / 128k" />
      <ContextWindowRing percent={80} usageLabel="102k / 128k" />
      <ContextWindowRing percent={94} usageLabel="120k / 128k" />
    </div>
  );
}`,
    props: [
      { name: "percent", type: "number", description: "上下文占用百分比（0–100）；>=75% 自动预警，>=90% 提示临限" },
      { name: "usageLabel", type: "string", description: "可选 Token 用量说明（如 41k / 128k）" },
      { name: "showPercent", type: "boolean", defaultValue: "false", description: "常态隐藏数字仅悬停提示；>=75% 预警或显式开启时显示" },
    ],
  },
  "atom-approval-card": {
    importPath: 'import { ApprovalCard } from "@silan/ui/ai";',
    sourceTag: "Silan Governance",
    code: `import { ApprovalCard } from "@silan/ui/ai";

export function ApprovalCardExample() {
  return (
    <ApprovalCard
      fiberId="fiber-01"
      decisionState="pending"
      horizon={{ kind: "finite", durationMs: 7 * 86_400_000 }}
      allowInPlaceTermOverride
      proposedPreset="7d"
      selectedPreset="7d"
      question="允许自动整理「旅行规划」中的行程笔记并更新预算汇总？"
      onApprove={() => {}}
      onReject={() => {}}
    />
  );
}`,
    props: [
      { name: "horizon", type: 'ApprovalTimeHorizon ("once" | "finite" | "irreversible_immediate")', description: "决定单次、限时原地改期或不可撤回严格锁定模式" },
      { name: "decisionState", type: '"pending" | "settling" | "settled" | "rejected"', description: "多入口同步的授权状态机" },
    ],
  },
  "atom-honest-receipt": {
    importPath: 'import { ArtifactRefCard, HonestReceipt, PyramidReport } from "@silan/ui/ai";',
    sourceTag: "Silan Governance",
    code: `import { HonestReceipt } from "@silan/ui/ai";

export function HonestReceiptExample() {
  return (
    <HonestReceipt
      receiptKind="partial"
      statusTag="已留存本地"
      committedLine="已更新本机「12 月家庭预算」并保存增量快照"
      remainingLine="提醒邮件尚未发送：网络连接中断，未发生重复投递"
      replayForbidden
      replayForbiddenLabel="自动重放已锁定"
    />
  );
}`,
    props: [
      { name: "receiptKind", type: '"committed" | "partial" | "outcome_unknown" | "failed"', description: "诚实呈现已生效与未确认边界，杜绝静默失败" },
      { name: "replayForbidden", type: "boolean", defaultValue: "false", description: "涉及外部副作用时显式禁用自动重放" },
    ],
  },
  "atom-live-activity": {
    importPath: 'import { LiveActivityBar } from "@silan/ui/ai";',
    sourceTag: "Silan Governance",
    code: `import { LiveActivityBar } from "@silan/ui/ai";

export function LiveActivityExample() {
  return (
    <LiveActivityBar
      status="working"
      docked={false}
      stepLabel="正在核对本周公开课摘录…"
      elapsedLabel="00:14"
      scopeLabel="仅读取本机「学习资料」空间"
    />
  );
}`,
    props: [
      { name: "status", type: '"working" | "waiting" | "done" | "error"', description: "底栏运行胶囊实时状态" },
      { name: "docked", type: "boolean", defaultValue: "true", description: "与 PromptBar 顶部无缝停靠或独立展示" },
    ],
  },
  "atom-editor": {
    importPath: 'import { Editor, EditorBubbleMenu, EditorContent, EditorMark, EditorSlashMenu } from "@silan/ui/components";',
    sourceTag: "Dice UI + Tiptap v3",
    code: `import {
  Editor,
  EditorBubbleMenu,
  EditorContent,
  EditorMark,
  EditorSlashMenu,
} from "@silan/ui/components";

export function EditorExample() {
  return (
    <Editor
      format="markdown"
      defaultValue={"# 今日思考\\n\\n输入 / 唤起斜杠菜单。"}
      className="border-0 bg-transparent shadow-none"
    >
      <EditorContent className="silan-editor-prose min-h-48" />
      <EditorBubbleMenu>
        <EditorMark mark="bold" />
        <EditorMark mark="italic" />
        <EditorMark mark="code" />
      </EditorBubbleMenu>
      <EditorSlashMenu />
    </Editor>
  );
}`,
    props: [
      { name: "format", type: '"markdown" | "html" | "json"', defaultValue: '"markdown"', description: "原生双向 Markdown 读写，零冗余格式脏数据" },
      { name: "labels", type: "Partial<EditorLabels>", description: "传入中文本地化标签，覆盖气泡条与斜杠命令面板" },
    ],
  },
  "atom-collection-view": {
    importPath: 'import { CollectionTag, CollectionView } from "@silan/ui/components";',
    sourceTag: "Silan Craft Collection",
    code: `import { CollectionView } from "@silan/ui/components";
import { useState } from "react";

export function CollectionViewExample() {
  const [items, setItems] = useState([
    {
      id: "1",
      title: "慢思考与长期主义写作指南",
      topic: "个人表达",
      groupId: "article",
      creator: "林清玄",
      status: "done" as const,
    },
    {
      id: "2",
      title: "掌控习惯（Atomic Habits）",
      topic: "效率与复盘",
      groupId: "book",
      creator: "James Clear",
      status: "todo" as const,
    },
  ]);

  return (
    <CollectionView
      title="个人知识与资料合集"
      groups={[
        { id: "article", label: "文章", tone: "sage" },
        { id: "book", label: "书籍", tone: "amber" },
        { id: "course", label: "课程", tone: "mist" },
      ]}
      items={items}
      onItemsChange={setItems}
    />
  );
}`,
    props: [
      { name: "groups", type: "readonly CollectionGroupDef[]", description: "定义分组名称与极柔属性标签色系（sage / amber / mist / stone）" },
      { name: "items / onItemsChange", type: "CollectionItem[]", description: "结构化条目数据源，支持按组行内 + 快速新增条目" },
      { name: "defaultLayout / layout", type: '"table" | "gallery" | "kanban"', defaultValue: '"table"', description: "默认 Craft 分组折叠白卡表格，支持一键切换画廊与看板视图" },
      { name: "filterTabs / defaultTabId", type: "readonly CollectionFilterTab[]", defaultValue: '"by-type"', description: "轻量视图与筛选页签（全部条目 / 待开始 / 按类型分组）" },
    ],
  },
  "atom-datatable": {
    importPath: 'import { DataTable } from "@silan/ui/components";',
    sourceTag: "TanStack Table",
    code: `import { DataTable } from "@silan/ui/components";

export function DataTableExample() {
  return (
    <DataTable
      columns={[
        { accessorKey: "name", header: "文档名称" },
        { accessorKey: "space", header: "空间" },
        { accessorKey: "updated", header: "更新时间" },
      ]}
      data={[
        { name: "京都 5 日行程", space: "旅行规划", updated: "5 分钟前" },
      ]}
    />
  );
}`,
    props: [
      { name: "columns", type: "ColumnDef<TData, TValue>[]", description: "TanStack Table 标准列定义，自动支持表头点击排序" },
      { name: "data", type: "TData[]", description: "强类型数据行数组" },
    ],
  },
  "atom-kanban": {
    importPath: 'import { Kanban, KanbanBoard, KanbanColumn, KanbanItem, KanbanOverlay } from "@silan/ui/components";',
    sourceTag: "Dice UI · Base UI + dnd-kit",
    code: `import {
  Kanban,
  KanbanBoard,
  KanbanColumn,
  KanbanItem,
} from "@silan/ui/components";
import { useState } from "react";

export function KanbanExample() {
  const [cols, setCols] = useState({
    todo: [{ id: "1", title: "预订往返车票" }],
    done: [{ id: "2", title: "整理京都 5 日攻略" }],
  });
  return (
    <Kanban
      value={cols}
      onValueChange={setCols}
      getItemValue={(item) => item.id}
    >
      <KanbanBoard>
        {Object.entries(cols).map(([col, items]) => (
          <KanbanColumn
            key={col}
            value={col}
            className="w-60 rounded-xl bg-muted/60 p-3"
          >
            {items.map((item) => (
              <KanbanItem
                key={item.id}
                value={item.id}
                asHandle
                className="rounded-lg bg-background p-3 shadow-xs"
              >
                {item.title}
              </KanbanItem>
            ))}
          </KanbanColumn>
        ))}
      </KanbanBoard>
    </Kanban>
  );
}`,
    props: [
      { name: "value / onValueChange", type: "Record<UniqueIdentifier, T[]>", description: "按列键组织的看板任务映射表，拖拽后自动返回更新结果" },
      { name: "getItemValue", type: "(item: T) => UniqueIdentifier", description: "从对象任务条目中提取稳定唯一 ID" },
    ],
  },
  "atom-fileupload": {
    importPath: 'import { FileUpload, FileUploadDropzone, FileUploadItem, FileUploadList, FileUploadTrigger } from "@silan/ui/components";',
    sourceTag: "Dice UI · Base UI",
    code: `import {
  Button,
  FileUpload,
  FileUploadDropzone,
  FileUploadList,
  FileUploadTrigger,
} from "@silan/ui/components";
import { useState } from "react";

export function FileUploadExample() {
  const [files, setFiles] = useState<File[]>([]);
  return (
    <FileUpload value={files} onValueChange={setFiles} maxFiles={3}>
      <FileUploadDropzone>
        <FileUploadTrigger
          render={
            <Button size="sm" variant="secondary">
              选择本地文件
            </Button>
          }
        />
      </FileUploadDropzone>
      <FileUploadList />
    </FileUpload>
  );
}`,
    props: [
      { name: "maxFiles / maxSize", type: "number", description: "本地附件数量与单文件体积上限校验" },
      { name: "accept", type: "string", description: "允许选取的文件 MIME 或后缀列表" },
    ],
  },
  "atom-tags-input": {
    importPath: 'import { TagsInput, TagsInputInput, TagsInputItem, TagsInputList } from "@silan/ui/components";',
    sourceTag: "Dice UI · Base UI",
    code: `import {
  TagsInput,
  TagsInputInput,
  TagsInputItem,
  TagsInputList,
} from "@silan/ui/components";
import { useState } from "react";

export function TagsInputExample() {
  const [tags, setTags] = useState(["旅行清单", "长期记忆"]);
  return (
    <TagsInput value={tags} onValueChange={setTags}>
      <TagsInputList>
        {tags.map((t) => (
          <TagsInputItem key={t} value={t}>
            {t}
          </TagsInputItem>
        ))}
        <TagsInputInput placeholder="输入标签后回车…" />
      </TagsInputList>
    </TagsInput>
  );
}`,
    props: [
      { name: "value / onValueChange", type: "string[]", description: "标签数组，支持回车新增与退格删除末项" },
      { name: "max", type: "number", description: "最多可添加的标签个数" },
    ],
  },
  "atom-mention": {
    importPath: 'import { Mention, MentionContent, MentionInput, MentionItem } from "@silan/ui/components";',
    sourceTag: "Dice UI · Base UI",
    code: `import {
  Mention,
  MentionContent,
  MentionInput,
  MentionItem,
} from "@silan/ui/components";

export function MentionExample() {
  return (
    <Mention>
      <MentionInput placeholder="输入 @ 提及空间文档…" />
      <MentionContent>
        <MentionItem value="京都秋季行程清单">
          京都秋季行程清单
        </MentionItem>
        <MentionItem value="12 月家庭预算">12 月家庭预算</MentionItem>
      </MentionContent>
    </Mention>
  );
}`,
    props: [
      { name: "trigger", type: "string", defaultValue: '"@"', description: "触发候选浮层的引导字符" },
      { name: "onFilter", type: "(options, term) => string[]", description: "自定义中文拼音或模糊匹配规则" },
    ],
  },
  "atom-sortable": {
    importPath: 'import { Sortable, SortableContent, SortableItem, SortableItemHandle } from "@silan/ui/components";',
    sourceTag: "Dice UI · dnd-kit",
    code: `import {
  Sortable,
  SortableContent,
  SortableItem,
  SortableItemHandle,
} from "@silan/ui/components";
import { useState } from "react";

export function SortableExample() {
  const [items, setItems] = useState([
    { id: "1", title: "确认往返航班" },
    { id: "2", title: "整理复习要点" },
  ]);
  return (
    <Sortable
      value={items}
      onValueChange={setItems}
      getItemValue={(i) => i.id}
    >
      <SortableContent className="flex flex-col gap-2">
        {items.map((item) => (
          <SortableItem
            key={item.id}
            value={item.id}
            className="flex justify-between rounded-xl border px-3 py-2"
          >
            <span>{item.title}</span>
            <SortableItemHandle>⋮</SortableItemHandle>
          </SortableItem>
        ))}
      </SortableContent>
    </Sortable>
  );
}`,
    props: [
      { name: "value / onValueChange", type: "T[]", description: "拖拽重排后的有序数组" },
      { name: "SortableItemHandle", type: "Handle Element", description: "限定仅通过手柄触发拖拽，避免干扰文本划选" },
    ],
  },
  "atom-timeline": {
    importPath: 'import { Timeline, TimelineConnector, TimelineContent, TimelineDescription, TimelineDot, TimelineHeader, TimelineItem, TimelineTime, TimelineTitle } from "@silan/ui/components";',
    sourceTag: "Dice UI · Base UI",
    code: `import {
  Timeline,
  TimelineConnector,
  TimelineContent,
  TimelineDescription,
  TimelineDot,
  TimelineHeader,
  TimelineItem,
  TimelineTime,
  TimelineTitle,
} from "@silan/ui/components";

export function TimelineExample() {
  return (
    <Timeline activeIndex={1}>
      <TimelineItem>
        <TimelineDot />
        <TimelineConnector />
        <TimelineContent className="flex flex-col gap-1">
          <TimelineHeader>
            <TimelineTime>09:15</TimelineTime>
            <TimelineTitle>整理旅行预算初稿</TimelineTitle>
          </TimelineHeader>
          <TimelineDescription>
            已核对交通卡与住宿明细。
          </TimelineDescription>
        </TimelineContent>
      </TimelineItem>
      <TimelineItem>
        <TimelineDot />
        <TimelineContent className="flex flex-col gap-1">
          <TimelineHeader>
            <TimelineTime>10:30</TimelineTime>
            <TimelineTitle>等待人工确认最终行程</TimelineTitle>
          </TimelineHeader>
          <TimelineDescription>
            确认第 3 天宇治行程安排。
          </TimelineDescription>
        </TimelineContent>
      </TimelineItem>
    </Timeline>
  );
}`,
    props: [
      { name: "activeIndex", type: "number", description: "当前所处阶段索引，自动区分已完成 / 进行中 / 待处理样式" },
      { name: "orientation", type: '"vertical" | "horizontal"', defaultValue: '"vertical"', description: "纵向记录流或横向里程碑" },
    ],
  },
  "atom-color-picker": {
    importPath: 'import { ColorPicker, ColorPickerAlphaSlider, ColorPickerArea, ColorPickerFormatSelect, ColorPickerHueSlider, ColorPickerInput, ColorPickerSwatch } from "@silan/ui/components";',
    sourceTag: "Dice UI · Base UI",
    code: `import {
  ColorPicker,
  ColorPickerArea,
  ColorPickerFormatSelect,
  ColorPickerHueSlider,
  ColorPickerInput,
  ColorPickerSwatch,
} from "@silan/ui/components";
import { useState } from "react";

export function ColorPickerExample() {
  const [color, setColor] = useState("#0066D6");
  return (
    <ColorPicker
      value={color}
      onValueChange={setColor}
      inline
      className="w-80"
    >
      <ColorPickerArea />
      <ColorPickerHueSlider />
      <div className="flex items-center gap-2">
        <ColorPickerSwatch />
        <ColorPickerFormatSelect />
        <ColorPickerInput />
      </div>
    </ColorPicker>
  );
}`,
    props: [
      { name: "value / onValueChange", type: "string", description: "受控色值字符串，支持 HEX / RGB / HSL / HSB" },
      { name: "inline", type: "boolean", defaultValue: "false", description: "直接内嵌展开画板，或搭配 ColorPickerTrigger 弹出浮层" },
    ],
  },
  "atom-virtual-list": {
    importPath: 'import { Scroller, VirtualList } from "@silan/ui/components";',
    sourceTag: "TanStack Virtual + Dice UI",
    code: `import { VirtualList } from "@silan/ui/components";

export function VirtualListExample() {
  const rows = Array.from({ length: 500 }, (_, i) => ({
    id: i,
    title: \`本地历史快照 #\${i + 1}\`,
  }));
  return (
    <VirtualList
      items={rows}
      estimateSize={44}
      className="h-64 w-full rounded-xl border bg-background"
      renderItem={(row) => (
        <div className="border-b px-4 py-2.5 text-sm">{row.title}</div>
      )}
    />
  );
}`,
    props: [
      { name: "items", type: "readonly T[]", description: "任意长度记录数组，仅渲染可视窗口内的 DOM 节点" },
      { name: "estimateSize", type: "number", description: "单行预估像素高度，用于平滑滚动条计算" },
      { name: "Scroller[hideScrollbar]", type: "boolean", defaultValue: "false", description: "自动在滚动边界呈现柔和渐隐遮罩" },
    ],
  },
};
