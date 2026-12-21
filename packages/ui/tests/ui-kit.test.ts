import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  ActionIcon,
  ActionIconGroup,
  Alert,
  AmbientBackdrop,
  AnimatedNumber,
  Avatar,
  AvatarGroup,
  BackBottom,
  Badge,
  Breadcrumb,
  Button,
  Checkbox,
  CheckboxGroup,
  CodeDiff,
  Combobox,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  CopyButton,
  Descriptions,
  DiffStat,
  Divider,
  DotGrid,
  EditableText,
  ElapsedTime,
  FileTypeIcon,
  FrostedPanel,
  GlideHighlight,
  Hotkey,
  HotkeyInput,
  IconButton,
  Input,
  MetricStrip,
  OpticalSurface,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Progress,
  ProgressiveBlur,
  QrCodeSvg,
  RadioGroup,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  ScrollShadow,
  SearchBar,
  SelectField,
  ShowcaseHero,
  SilanMotionProvider,
  SimpleTabs,
  Skeleton,
  Slider,
  Snippet,
  SpotlightCard,
  StatCard,
  Switch,
  TextArea,
  TextShimmer,
  Toc,
  TokenTag,
  Tooltip,
  buildQrSvgPath,
  cn,
  computeLineDiff,
} from "../src/core.ts";
import { AgentTotem, Empty, EmptyStateIllustration, SILAN_UI_ICON_IDS, SilanLogo, SilanUiIcon } from "../src/brand.ts";
import {
  ApprovalCard,
  BatchConfirmCard,
  ChainOfThought,
  ChainOfThoughtContent,
  ChainOfThoughtHeader,
  ChainOfThoughtSearchResults,
  ChainOfThoughtStep,
  ChannelFailoverNotice,
  CitationPill,
  ExecutionStepList,
  ExecutionTimeline,
  FollowUpList,
  LoadingState,
  MarginNoteCard,
  PasteSecretCardView,
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
  ThinkingState,
  ToolChips,
  applyRedactor,
} from "../src/ai.ts";
import {
  Block,
  ConnectorCard,
  SettingsRow,
  SettingsSection,
  TodayCalendarView,
  TuckedTrayView,
} from "../src/workspace.ts";

test("Wave U1 @silan/ui core, brand, ai & workspace primitives SSR cleanly", () => {
  assert.equal(cn("text-ui", "text-meta"), "text-meta");
  assert.equal(SILAN_UI_ICON_IDS.length, 18);
  assert.ok(buildQrSvgPath("https://127.0.0.1:4731/pair#test").path.startsWith("M4 4"));

  const diff = computeLineDiff("line-a\nline-b", "line-a\nline-c");
  assert.ok(diff.some((l) => l.kind === "del" && l.text === "line-b"));
  assert.ok(diff.some((l) => l.kind === "add" && l.text === "line-c"));

  const red = applyRedactor("secret-token.txt", (s) => ({
    cleaned: s.replace("secret-token", ""),
    redactedCount: s.includes("secret-token") ? 1 : 0,
  }));
  assert.equal(red.redactedCount, 1);

  const html = renderToStaticMarkup(
    React.createElement(
      SilanMotionProvider,
      { perfMode: "balanced", reducedMotion: false },
      React.createElement(Block, { surface: "porcelain" },
        React.createElement(Button, { variant: "primary", size: "sm" }, "确认执行"),
        React.createElement(IconButton, { size: "sm", "aria-label": "操作" }, "×"),
        React.createElement(ActionIconGroup, null, React.createElement(ActionIcon, { label: "复制", tooltip: "复制" }, "C")),
        React.createElement(Badge, { tone: "accent" }, "思考中"),
        React.createElement(Input, { placeholder: "输入名称" }),
        React.createElement(Switch, { checked: true, onChange: () => {}, label: "启用" }),
        React.createElement(SelectField, { ariaLabel: "选择", value: "", onValueChange: () => {}, options: [{ value: "", label: "全部" }] }),
        React.createElement(Tooltip, { content: "提示" }, React.createElement("button", { type: "button" }, "查看")),
        React.createElement(ScrollShadow, null, "内容"),
        React.createElement(Hotkey, { keys: ["⌘", "K"] }),
        React.createElement(CopyButton, { text: "hello" }),
        React.createElement(ElapsedTime, { elapsedMs: 1400 }),
        React.createElement(AnimatedNumber, { value: 42 }),
        React.createElement(CodeDiff, { before: "a\nb", after: "a\nc", mode: "unified" }),
        React.createElement(Descriptions, { items: [{ label: "状态", value: "正常" }] }),
        React.createElement(TokenTag, { tone: "accent" }, "本地优先"),
        React.createElement(EditableText, { value: "标题", onCommit: () => {} }),
        React.createElement(Snippet, { code: "npm i @silan/ui" }),
        React.createElement(QrCodeSvg, { value: "silan://pair" }),
        React.createElement(SilanLogo, { variant: "quarter-glass", state: "idle" }),
        React.createElement(AgentTotem, { seed: "steward" }),
        React.createElement(SilanUiIcon, { name: "memory", active: true }),
        React.createElement(EmptyStateIllustration, { kind: "welcome" }),
        React.createElement(Empty, { kind: "approval-gate", title: "等待确认" }),
        React.createElement(LoadingState, { label: "正在处理…" }),
        React.createElement(ThinkingState, { thinking: "分析报价单", isStreaming: true, showElapsed: true, elapsedMs: 1200 }),
        React.createElement(ApprovalCard, {
          item: { id: "e1", statusLabel: "待确认", statusTone: "amber", actionable: true, title: "发送邮件", subtitle: "外部动作" },
          onAuthorize: () => {},
        }),
        React.createElement(ChannelFailoverNotice, {
          item: { id: "f1", fromLabel: "Codex", toLabel: "Claude", reasonCopy: "quota_exhausted" },
        }),
        React.createElement(ToolChips, {
          items: [{ key: "t1", name: "read_file", label: "读取文件 notes.md", status: "completed", isReadKind: true }],
        }),
        React.createElement(ExecutionStepList, {
          steps: [{ id: "s1", title: "浏览目录", status: "done", statusLabel: "已完成", statusTone: "green", durationMs: 120 }],
        }),
        React.createElement(ExecutionTimeline, {
          summaryLine: "读取 1 份资料",
          statusLabel: "已完成",
          statusTone: "green",
          steps: [{ id: "s1", title: "浏览目录", status: "done", statusLabel: "已完成", statusTone: "green", durationMs: 120 }],
        }),
        React.createElement(BatchConfirmCard, {
          item: {
            batchId: "b1",
            summary: "批量更新 1 份笔记",
            totalTargets: 1,
            status: "staged",
            statusLabel: "等待确认",
            statusTone: "amber",
            canDecide: true,
            canUndo: false,
            tabs: [{ id: "n1", label: "动态笔记", diff: "+新内容", bytesChanged: 9 }],
          },
        }),
        React.createElement(CitationPill, { id: "c1", label: "来源：周报笔记" }),
        React.createElement(MarginNoteCard, {
          id: "m1",
          body: "建议补充季度数据",
          status: "pending",
          onAccept: () => {},
          onDismiss: () => {},
        }),
        React.createElement(FollowUpList, {
          items: [{ id: "fu1", title: "发确认邮件", direction: "mine", status: "open" }],
          onToggle: () => {},
        }),
        React.createElement(PasteSecretCardView, {
          intercept: {
            maskedHint: "sk-••••9876",
            redactedCount: 1,
            cleanedText: "测试",
            start: 0,
            end: 0,
            prevDraft: "",
          },
          activeSpaceId: "sp-1",
          consumeRawSecret: () => "sk-fake",
          onInsertVaultRef: () => {},
          onInsertRedacted: () => {},
          onCancel: () => {},
        }),
        React.createElement(TodayCalendarView, {
          selectedDate: new Date(2026, 9, 18),
          todayDate: new Date(2026, 9, 18),
          mode: "week",
          onSelectDate: () => {},
          onChangeMode: () => {},
        }),
        React.createElement(TuckedTrayView, {
          mode: {
            kind: "quote",
            quote: "核心结论引用",
          },
        }),
        React.createElement(
          SettingsSection,
          { title: "已连接" },
          React.createElement(SettingsRow, { title: "外观", description: "瓷白 / 曜石" }),
          React.createElement(ConnectorCard, { title: "本地文档 MCP", statusLabel: "已连接", statusTone: "green" }),
        ),
        React.createElement(TextShimmer, { active: true }, "思考中"),
        React.createElement(ProgressiveBlur, { edge: "bottom" }),
        React.createElement(BackBottom, { visible: true, onClick: () => {} }),
        React.createElement(DotGrid, null, React.createElement(GlideHighlight, { layoutId: "test-glide" })),
        React.createElement(OpticalSurface, { variant: "refraction" }, "日光折射"),
        React.createElement(FrostedPanel, null, "磨砂玻璃"),
        React.createElement(AmbientBackdrop, { tone: "cobalt" }, React.createElement(SpotlightCard, { variant: "frosted" }, "镜面高光卡")),
        React.createElement(ShowcaseHero, { title: "Silan Design System", subtitle: "本地优先设计语言" }),
        React.createElement(Divider, { label: "分隔" }),
        React.createElement(
          ResizablePanelGroup,
          { orientation: "horizontal" },
          React.createElement(ResizablePanel, { defaultSize: 50 }, "左栏"),
          React.createElement(ResizableHandle, { withGrip: true }),
          React.createElement(ResizablePanel, { defaultSize: 50 }, "右栏"),
        ),
        React.createElement(SimpleTabs, {
          defaultValue: "a",
          items: [{ value: "a", label: "标签 A", content: "内容 A" }],
        }),
        React.createElement(
          Accordion,
          { defaultValue: ["i1"] },
          React.createElement(
            AccordionItem,
            { value: "i1" },
            React.createElement(AccordionTrigger, null, "折叠标题"),
            React.createElement(AccordionContent, null, "折叠内容"),
          ),
        ),
        React.createElement(Breadcrumb, { items: [{ label: "空间" }, { label: "动态笔记" }] }),
        React.createElement(
          ContextMenu,
          null,
          React.createElement(ContextMenuTrigger, null, "右键区"),
          React.createElement(ContextMenuContent, null, React.createElement(ContextMenuItem, null, "复制")),
        ),
        React.createElement(Toc, { items: [{ id: "h1", text: "大纲标题", level: 1 }], activeId: "h1" }),
        React.createElement(TextArea, { value: "内容", onChange: () => {}, showCount: true, maxLength: 100 }),
        React.createElement(CheckboxGroup, { value: ["a"] }, React.createElement(Checkbox, { value: "a", label: "选项 A" })),
        React.createElement(RadioGroup, { value: "r1", options: [{ value: "r1", label: "单选一" }] }),
        React.createElement(Slider, { value: 40, min: 0, max: 100, label: "圆角", showValue: true }),
        React.createElement(SearchBar, { value: "", onChange: () => {}, shortcut: ["⌘", "K"] }),
        React.createElement(Combobox, { multiple: true, value: ["sp1"], options: [{ value: "sp1", label: "设计室" }], placeholder: "挂载空间" }),
        React.createElement(HotkeyInput, { value: ["⌘", "K"], onChange: () => {} }),
        React.createElement(Popover, null, React.createElement(PopoverTrigger, null, "浮层"), React.createElement(PopoverContent, null, "说明")),
        React.createElement(Alert, { tone: "accent", title: "提示", description: "本地存储已就绪" }),
        React.createElement(Skeleton, { variant: "text", lines: 2 }),
        React.createElement(Progress, { value: 64, label: "索引进度", showValue: true }),
        React.createElement(AvatarGroup, { items: [{ name: "林岚" }, { name: "周明" }], max: 2 }),
        React.createElement(Avatar, { name: "Silan" }),
        React.createElement(FileTypeIcon, { name: "notes.md" }),
        React.createElement(DiffStat, { added: 14, removed: 3 }),
        React.createElement(StatCard, { label: "今日笔记", value: 12, animated: true, delta: "+3" }),
        React.createElement(MetricStrip, { items: [{ label: "记忆条目", value: 48 }, { label: "待确认", value: 1 }] }),
        React.createElement(
          Reasoning,
          { defaultOpen: true, isStreaming: true, elapsedMs: 2400 },
          React.createElement(ReasoningTrigger, null),
          React.createElement(ReasoningContent, { markdown: "正在核对 **两份动态笔记** 的修订历史。" }),
        ),
        React.createElement(
          ChainOfThought,
          { defaultOpen: true },
          React.createElement(ChainOfThoughtHeader, { status: "thinking", label: "多步推理链路" }),
          React.createElement(
            ChainOfThoughtContent,
            null,
            React.createElement(
              ChainOfThoughtStep,
              { status: "done", title: "检索空间记忆", durationMs: 320 },
              React.createElement(ChainOfThoughtSearchResults, { items: [{ id: "cit-1", label: "季度复盘" }] }),
            ),
          ),
        ),
      ),
    ),
  );

  assert.match(html, /data-silan-control="button"/);
  assert.match(html, /data-silan-control="icon-button"/);
  assert.match(html, /data-silan-control="select-trigger"/);
  assert.match(html, /确认执行/);
  assert.match(html, /批量更新 1 份笔记/);
  assert.match(html, /本地文档 MCP/);
  assert.match(html, /sk-••••9876/);
  assert.match(html, /多步推理链路/);
  assert.match(html, /日光折射/);
  assert.match(html, /镜面高光卡/);
  assert.match(html, /Silan Design System/);
  assert.doesNotMatch(html, /role="status"[^>]*正在处理/);
});
