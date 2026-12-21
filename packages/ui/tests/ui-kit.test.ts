import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ActionIcon,
  ActionIconGroup,
  AnimatedNumber,
  Badge,
  Button,
  CodeDiff,
  CopyButton,
  Descriptions,
  EditableText,
  ElapsedTime,
  Hotkey,
  IconButton,
  Input,
  QrCodeSvg,
  ScrollShadow,
  SelectField,
  SilanMotionProvider,
  Snippet,
  Switch,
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
  ChannelFailoverNotice,
  CitationPill,
  ExecutionStepList,
  ExecutionTimeline,
  FollowUpList,
  LoadingState,
  MarginNoteCard,
  PasteSecretCardView,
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
  assert.doesNotMatch(html, /role="status"[^>]*正在处理/);
});
