import { useState } from "react";
import { Icon, IconButton, Select } from "../../components/index.ts";
import {
  PromptBar,
  type PromptBarAttachmentItem,
  type PromptBarPhase,
  type PromptBarSlashCommand,
} from "./PromptBar.tsx";

const INITIAL_ATTACHMENTS: PromptBarAttachmentItem[] = [
  {
    id: "att-1",
    kind: "file",
    label: "厨房报价单.pdf",
    metaLabel: "942 KB",
    sourceIcon: { kind: "file_type", label: "PDF", iconNode: <Icon name="file-text" size="xs" /> },
  },
  {
    id: "att-2",
    kind: "note",
    label: "客厅预算表 · 第 4 版",
    sourceIcon: null,
  },
];

const SLASH_COMMANDS: PromptBarSlashCommand[] = [
  { id: "cmd-summary", command: "/总结", label: "总结笔记", description: "按结论优先整理当前空间要点" },
  { id: "cmd-compare", command: "/对比报价", label: "对比报价", description: "核对多份报价单的差异与工期风险" },
  { id: "cmd-draft", command: "/拟草稿", label: "拟定草稿", description: "仅保存本地草稿，不直接外发" },
];

export function InteractivePromptBar() {
  const [text, setText] = useState("对比完四家橱柜后，顺便按 28 ㎡ 复核地板预算并预留拆旧费");
  const [attachments, setAttachments] = useState<PromptBarAttachmentItem[]>(INITIAL_ATTACHMENTS);
  const [space, setSpace] = useState("living-room");
  const [route, setRoute] = useState("auto");
  const [running, setRunning] = useState(false);

  const phase: PromptBarPhase = running ? "streaming" : text.trim().length > 0 ? "ready" : "idle";

  return (
    <PromptBar
      phase={phase}
      value={text}
      onValueChange={setText}
      slashCommands={SLASH_COMMANDS}
      onSlashCommandSelect={(cmd) => setText(`${cmd.command} `)}
      onSubmit={() => setRunning(true)}
      onStop={() => setRunning(false)}
    >
      <PromptBar.Attachments
        items={attachments}
        onRemove={(id) => setAttachments((prev) => prev.filter((item) => item.id !== id))}
      />
      <PromptBar.Input />
      <PromptBar.Toolbar
        leadingSlot={
          <>
            <IconButton
              aria-label="添加附件或笔记"
              shape="circle"
              size="md"
              onClick={() =>
                setAttachments((prev) =>
                  prev.length < 3
                    ? [...prev, { id: `att-${prev.length + 1}`, kind: "note", label: "6 月施工排期" }]
                    : prev,
                )
              }
            >
              <Icon name="plus" size="md" />
            </IconButton>

            <Select.Root
              value={space}
              onValueChange={setSpace}
              items={{ "living-room": "客厅装修", reading: "读书笔记", flowers: "花店进货" }}
            >
              <Select.Trigger triggerVariant="inline-ghost" leading={<Icon name="folder" size="xs" />}>
                <Select.Value />
              </Select.Trigger>
              <Select.Portal>
                <Select.Content>
                  <Select.Item value="living-room">客厅装修</Select.Item>
                  <Select.Item value="reading">读书笔记</Select.Item>
                  <Select.Item value="flowers">花店进货</Select.Item>
                </Select.Content>
              </Select.Portal>
            </Select.Root>
          </>
        }
        trailingSlot={
          <>
            <Select.Root
              value={route}
              onValueChange={setRoute}
              items={{ auto: "自动路由", deep: "深度核对", fast: "快速整理" }}
            >
              <Select.Trigger triggerVariant="inline-ghost">
                <Select.Value />
              </Select.Trigger>
              <Select.Portal>
                <Select.Content align="end">
                  <Select.Item value="auto">自动路由</Select.Item>
                  <Select.Item value="deep">深度核对</Select.Item>
                  <Select.Item value="fast">快速整理</Select.Item>
                </Select.Content>
              </Select.Portal>
            </Select.Root>
            <IconButton aria-label="语音输入" shape="circle" size="md">
              <Icon name="mic" size="sm" />
            </IconButton>
            <PromptBar.SubmitOrStopButton />
          </>
        }
      />
    </PromptBar>
  );
}
