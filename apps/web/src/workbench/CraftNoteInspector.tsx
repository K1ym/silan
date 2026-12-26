import {
  Icon,
  RightInspector,
  RightInspectorAction,
  RightInspectorBody,
  RightInspectorHeader,
  RightInspectorInsertCard,
  RightInspectorRow,
  RightInspectorSection,
  RightInspectorStylePreview,
  RightInspectorTabs,
  SegmentedControl,
  Separator,
  Switch,
  ToggleGroup,
  ToggleGroupItem,
} from "@silan/ui/components";
import { useState } from "react";

export type CraftInspectorTabId = "insert" | "format" | "style" | "info";
export type CraftPaperFont = "sans" | "serif" | "mono";
export type CraftPaperBackdrop = "mist" | "warm" | "slate";
export type CraftHeadingValue = "body" | "h1" | "h2" | "h3";
export type CraftInlineMark = "bold" | "italic" | "underline" | "code";
export type CraftFormatBlock = "bulletList" | "taskList" | "blockquote";

export const CRAFT_PAPER_BACKDROPS: readonly {
  readonly id: CraftPaperBackdrop;
  readonly label: string;
  readonly shortLabel: string;
  readonly className: string;
}[] = [
  { id: "mist", label: "晨雾白", shortLabel: "晨雾底", className: "silan-paper-backdrop-mist" },
  { id: "warm", label: "暖纸雾", shortLabel: "暖纸底", className: "silan-paper-backdrop-warm" },
  { id: "slate", label: "静谧蓝灰", shortLabel: "静谧底", className: "silan-paper-backdrop-slate" },
];

export interface CraftNoteInspectorProps {
  open: boolean;
  overlay?: boolean;
  onClose: () => void;
  paperWidth: "comfortable" | "wide";
  onPaperWidthChange: (width: "comfortable" | "wide") => void;
  paperFont: CraftPaperFont;
  onPaperFontChange: (font: CraftPaperFont) => void;
  paperBackdrop: CraftPaperBackdrop;
  onPaperBackdropChange: (backdrop: CraftPaperBackdrop) => void;
  showPathHeader: boolean;
  onShowPathHeaderChange: (show: boolean) => void;
  tabularNums: boolean;
  onTabularNumsChange: (enabled: boolean) => void;
  activeHeading: CraftHeadingValue;
  activeMarks: readonly CraftInlineMark[];
  onSetHeadingLevel: (level: CraftHeadingValue) => void;
  onToggleMark: (mark: CraftInlineMark) => void;
  onToggleBlock: (block: CraftFormatBlock) => void;
  revision: number;
  updatedAtLabel: string;
  locationLabel: string;
  stats: { chars: number; blocks: number; todos: number };
  onInsertBlock: (snippet: string, label: string) => void;
  onCopyMarkdown: () => void;
  onOpenHistory: () => void;
}

const INSPECTOR_TABS = [
  { id: "insert", label: "插入" },
  { id: "format", label: "格式" },
  { id: "style", label: "样式" },
  { id: "info", label: "信息" },
] as const;

const INSERT_BLOCKS = [
  {
    id: "heading",
    label: "二级标题段落",
    icon: "align-left" as const,
    snippet: "## 新增小节\n\n保持留白与清晰层次，补充当前重点。",
  },
  {
    id: "todo",
    label: "待办清单",
    icon: "check-circle" as const,
    snippet: "- [ ] 确认下周重点安排并核对时间",
  },
  {
    id: "callout",
    label: "静默引用卡",
    icon: "book-open" as const,
    snippet: "> 关键判断：所有变更均在本机留存快照，可随时回溯。",
  },
  {
    id: "subpage",
    label: "补充调研记录",
    icon: "file-text" as const,
    snippet: "### 补充调研记录\n\n- 关联背景资料与下一步行动",
  },
  {
    id: "code",
    label: "代码片段",
    icon: "code" as const,
    snippet: "```ts\nexport const ready = true;\n```",
  },
  {
    id: "attachment",
    label: "本地附件引用",
    icon: "paperclip" as const,
    snippet: "- 附件：本地参考资料（仅存于本机）",
  },
] as const;

const ALL_INLINE_MARKS: readonly CraftInlineMark[] = ["bold", "italic", "underline", "code"];

export function CraftNoteInspector({
  open,
  overlay = false,
  onClose,
  paperWidth,
  onPaperWidthChange,
  paperFont,
  onPaperFontChange,
  paperBackdrop,
  onPaperBackdropChange,
  showPathHeader,
  onShowPathHeaderChange,
  tabularNums,
  onTabularNumsChange,
  activeHeading,
  activeMarks,
  onSetHeadingLevel,
  onToggleMark,
  onToggleBlock,
  revision,
  updatedAtLabel,
  locationLabel,
  stats,
  onInsertBlock,
  onCopyMarkdown,
  onOpenHistory,
}: CraftNoteInspectorProps) {
  const [tab, setTab] = useState<CraftInspectorTabId>("insert");

  if (!open) return null;

  const activeBg =
    CRAFT_PAPER_BACKDROPS.find((b) => b.id === paperBackdrop) ?? CRAFT_PAPER_BACKDROPS[0]!;

  const handleMarksChange = (next: string[]) => {
    const prevSet = new Set<string>(activeMarks);
    const nextSet = new Set<string>(next);
    for (const mark of ALL_INLINE_MARKS) {
      if (prevSet.has(mark) !== nextSet.has(mark)) {
        onToggleMark(mark);
        break;
      }
    }
  };

  return (
    <RightInspector
      open={open}
      aria-label="纸面文档检查器"
      widthClassName={overlay ? "w-[256px] max-w-[88%]" : "w-[248px] xl:w-[260px]"}
      className={
        overlay
          ? "absolute inset-y-0 right-0 z-20 border-l border-border/80 bg-surface-app shadow-lg"
          : undefined
      }
      data-craft-inspector=""
      data-inspector-mode={overlay ? "overlay" : "docked"}
    >
      <RightInspectorHeader onClose={onClose} closeLabel="收起纸面检查器">
        <RightInspectorTabs
          items={INSPECTOR_TABS}
          value={tab}
          onValueChange={setTab}
          aria-label="纸面检查器页签"
        />
      </RightInspectorHeader>

      <RightInspectorBody>
        {tab === "insert" ? (
          <>
            <RightInspectorSection title="常用内容块">
              {INSERT_BLOCKS.slice(0, 4).map((item) => (
                <RightInspectorInsertCard
                  key={item.id}
                  icon={<Icon name={item.icon} size="xs" />}
                  label={item.label}
                  onClick={() => onInsertBlock(item.snippet, item.label)}
                />
              ))}
            </RightInspectorSection>

            <RightInspectorSection title="结构与引用" collapsible defaultOpen>
              {INSERT_BLOCKS.slice(4).map((item) => (
                <RightInspectorInsertCard
                  key={item.id}
                  icon={<Icon name={item.icon} size="xs" />}
                  label={item.label}
                  onClick={() => onInsertBlock(item.snippet, item.label)}
                />
              ))}
            </RightInspectorSection>
          </>
        ) : null}

        {tab === "format" ? (
          <>
            <RightInspectorSection title="段落层级">
              <div onMouseDown={(e) => e.preventDefault()}>
                <SegmentedControl
                  aria-label="段落标题层级"
                  size="sm"
                  value={activeHeading}
                  onValueChange={(v) => onSetHeadingLevel(v as CraftHeadingValue)}
                >
                  <SegmentedControl.Item value="body">正文</SegmentedControl.Item>
                  <SegmentedControl.Item value="h1">H1</SegmentedControl.Item>
                  <SegmentedControl.Item value="h2">H2</SegmentedControl.Item>
                  <SegmentedControl.Item value="h3">H3</SegmentedControl.Item>
                </SegmentedControl>
              </div>
            </RightInspectorSection>

            <RightInspectorSection title="行内格式">
              <div onMouseDown={(e) => e.preventDefault()}>
                <ToggleGroup
                  multiple
                  value={[...activeMarks]}
                  onValueChange={handleMarksChange}
                  className="w-full"
                >
                  <ToggleGroupItem
                    value="bold"
                    className="flex-1"
                    aria-label="加粗"
                    data-format-mark="bold"
                  >
                    <Icon name="bold" size="xs" />
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="italic"
                    className="flex-1"
                    aria-label="斜体"
                    data-format-mark="italic"
                  >
                    <Icon name="italic" size="xs" />
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="underline"
                    className="flex-1"
                    aria-label="下划线"
                    data-format-mark="underline"
                  >
                    <Icon name="underline" size="xs" />
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="code"
                    className="flex-1"
                    aria-label="行内代码"
                    data-format-mark="code"
                  >
                    <Icon name="code" size="xs" />
                  </ToggleGroupItem>
                </ToggleGroup>
              </div>
            </RightInspectorSection>

            <RightInspectorSection title="列表与引用">
              <div className="flex flex-col gap-0.5" onMouseDown={(e) => e.preventDefault()}>
                <RightInspectorAction
                  icon={<Icon name="list" size="xs" />}
                  label="切换无序清单"
                  trailing="-"
                  onClick={() => onToggleBlock("bulletList")}
                />
                <RightInspectorAction
                  icon={<Icon name="check-circle" size="xs" />}
                  label="切换待办清单"
                  trailing="[ ]"
                  onClick={() => onToggleBlock("taskList")}
                />
                <RightInspectorAction
                  icon={<Icon name="book-open" size="xs" />}
                  label="切换静默引用块"
                  trailing=">"
                  onClick={() => onToggleBlock("blockquote")}
                />
              </div>
            </RightInspectorSection>
          </>
        ) : null}

        {tab === "style" ? (
          <>
            <RightInspectorSection title="纸面外观">
              <RightInspectorStylePreview
                title={paperWidth === "wide" ? "宽幅纸面" : "标准纸面"}
                subtitle={
                  paperFont === "mono"
                    ? `等宽专注 · ${activeBg.shortLabel}`
                    : paperFont === "serif"
                      ? `阅读衬线 · ${activeBg.shortLabel}`
                      : `无衬线 · ${activeBg.shortLabel}`
                }
                backdropClassName={activeBg.className}
              />
            </RightInspectorSection>

            <RightInspectorSection title="氛围底纸">
              <div className="grid grid-cols-3 gap-1.5">
                {CRAFT_PAPER_BACKDROPS.map((bg) => {
                  const selected = bg.id === paperBackdrop;
                  return (
                    <button
                      key={bg.id}
                      type="button"
                      aria-pressed={selected}
                      data-craft-backdrop-btn={bg.id}
                      onClick={() => onPaperBackdropChange(bg.id)}
                      className={`flex cursor-pointer flex-col items-center gap-1 rounded-[8px] border p-1.5 text-[11px] transition-colors ${
                        selected
                          ? "border-foreground/50 bg-background font-medium text-foreground"
                          : "border-border/70 bg-background/70 text-muted-foreground hover:border-input hover:text-foreground"
                      }`}
                    >
                      <span
                        className={`h-5 w-full rounded-[5px] border border-border/50 ${bg.className}`}
                        aria-hidden="true"
                      />
                      <span>{bg.label}</span>
                    </button>
                  );
                })}
              </div>
            </RightInspectorSection>

            <RightInspectorSection title="排版字体">
              <SegmentedControl
                aria-label="纸面字体"
                size="sm"
                value={paperFont}
                onValueChange={(v) => onPaperFontChange(v as CraftPaperFont)}
              >
                <SegmentedControl.Item value="sans">无衬线</SegmentedControl.Item>
                <SegmentedControl.Item value="serif">阅读感</SegmentedControl.Item>
                <SegmentedControl.Item value="mono">等宽</SegmentedControl.Item>
              </SegmentedControl>
            </RightInspectorSection>

            <RightInspectorSection title="页面宽度与细节">
              <div className="flex flex-col gap-3 px-1">
                <Switch
                  size="sm"
                  labelPlacement="leading"
                  checked={paperWidth === "wide"}
                  onCheckedChange={(checked) =>
                    onPaperWidthChange(checked ? "wide" : "comfortable")
                  }
                  label="宽幅纸面布局"
                />
                <Switch
                  size="sm"
                  labelPlacement="leading"
                  checked={showPathHeader}
                  onCheckedChange={onShowPathHeaderChange}
                  label="显示顶部位置栏"
                />
                <Switch
                  size="sm"
                  labelPlacement="leading"
                  checked={tabularNums}
                  onCheckedChange={onTabularNumsChange}
                  data-craft-tabular-switch=""
                  label="等宽数字对齐"
                />
              </div>
            </RightInspectorSection>
          </>
        ) : null}

        {tab === "info" ? (
          <>
            <RightInspectorSection title="文档统计">
              <RightInspectorRow
                icon={<Icon name="file-text" size="xs" />}
                label="正文字符数"
                value={<span className="font-mono tabular-nums">{stats.chars}</span>}
              />
              <RightInspectorRow
                icon={<Icon name="align-left" size="xs" />}
                label="内容块数"
                value={<span className="font-mono tabular-nums">{stats.blocks}</span>}
              />
              <RightInspectorRow
                icon={<Icon name="check-circle" size="xs" />}
                label="待办条目"
                value={<span className="font-mono tabular-nums">{stats.todos}</span>}
              />
              <RightInspectorRow
                icon={<Icon name="clock" size="xs" />}
                label="当前版本"
                value={<span className="font-mono tabular-nums">第 {revision} 版</span>}
              />
            </RightInspectorSection>

            <Separator />

            <RightInspectorSection title="存放与保护">
              <RightInspectorRow
                icon={<Icon name="folder" size="xs" />}
                label="所在空间"
                value={locationLabel}
              />
              <RightInspectorRow
                icon={<Icon name="lock" size="xs" />}
                label="本地加密"
                value={<span className="text-foreground">已校验</span>}
              />
              <RightInspectorRow
                icon={<Icon name="clock" size="xs" />}
                label="最近更新"
                value={updatedAtLabel}
              />
            </RightInspectorSection>

            <Separator />

            <RightInspectorSection title="导出与快照">
              <RightInspectorAction
                icon={<Icon name="copy" size="xs" />}
                label="复制为 Markdown"
                trailing="⌘⇧C"
                onClick={onCopyMarkdown}
              />
              <RightInspectorAction
                icon={<Icon name="rotate-ccw" size="xs" />}
                label="查看版本历史与快照"
                onClick={onOpenHistory}
              />
            </RightInspectorSection>
          </>
        ) : null}
      </RightInspectorBody>
    </RightInspector>
  );
}
