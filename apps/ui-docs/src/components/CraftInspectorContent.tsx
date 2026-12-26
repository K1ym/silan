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
  toastManager,
} from "@silan/ui/components";
import { useState } from "react";

export type CraftInspectorTabId = "insert" | "format" | "style" | "info";
export type CraftPaperFont = "sans" | "serif" | "mono";
export type CraftPaperBackdrop = "mist" | "warm" | "slate";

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

export interface CraftInspectorPanelProps {
  open?: boolean;
  onClose?: () => void;
  activeTab?: CraftInspectorTabId;
  onTabChange?: (tab: CraftInspectorTabId) => void;
  paperWidth?: "comfortable" | "wide";
  onPaperWidthChange?: (width: "comfortable" | "wide") => void;
  paperFont?: CraftPaperFont;
  onPaperFontChange?: (font: CraftPaperFont) => void;
  paperBackdrop?: CraftPaperBackdrop;
  onPaperBackdropChange?: (backdrop: CraftPaperBackdrop) => void;
  showOutline?: boolean;
  onShowOutlineChange?: (show: boolean) => void;
  stats?: { chars: number; lines: number; todos: number };
  locationLabel?: string;
  onInsertBlock?: (snippet: string, label: string) => void;
  onCopyMarkdown?: () => void;
  onResetNote?: () => void;
  widthClassName?: string;
  className?: string;
}

const INSPECTOR_TABS = [
  { id: "insert", label: "插入" },
  { id: "format", label: "格式" },
  { id: "style", label: "样式" },
  { id: "info", label: "信息" },
] as const;

const INSERT_BLOCKS = [
  {
    id: "text",
    label: "二级标题段落",
    icon: "align-left" as const,
    snippet: "## 新增小节\n\n保持留白与清晰层次，补充当前重点。",
  },
  {
    id: "subpage",
    label: "子页面",
    icon: "file-text" as const,
    snippet: "### 子页：补充调研记录\n\n- 关联背景资料与下一步跟进人",
  },
  {
    id: "todo",
    label: "待办清单",
    icon: "check-circle" as const,
    snippet: "- [ ] 确认下周重点安排并同步日历",
  },
  {
    id: "callout",
    label: "静默引用卡",
    icon: "book-open" as const,
    snippet: "> 关键判断：所有变更均在本机留存快照，可随时回溯。",
  },
  {
    id: "code",
    label: "代码片段",
    icon: "code" as const,
    snippet: "```ts\nexport const ready = true;\n```",
  },
  {
    id: "collection",
    label: "结构化合集",
    icon: "table-2" as const,
    snippet: "| 项目 | 进度 | 备注 |\n| --- | --- | --- |\n| 秋季行程 | 已确认 | 5 日慢逛 |",
  },
  {
    id: "attachment",
    label: "本地附件引用",
    icon: "paperclip" as const,
    snippet: "- 附件：`参考资料汇总.pdf`（仅存于本机）",
  },
] as const;

export function CraftInspectorPanel({
  open = true,
  onClose,
  activeTab: controlledTab,
  onTabChange,
  paperWidth = "comfortable",
  onPaperWidthChange,
  paperFont = "sans",
  onPaperFontChange,
  paperBackdrop = "mist",
  onPaperBackdropChange,
  showOutline = true,
  onShowOutlineChange,
  stats = { chars: 268, lines: 11, todos: 3 },
  locationLabel = "本机空间 / 阅读与计划",
  onInsertBlock,
  onCopyMarkdown,
  onResetNote,
  widthClassName = "w-75",
  className,
}: CraftInspectorPanelProps) {
  const [internalTab, setInternalTab] = useState<CraftInspectorTabId>("insert");
  const [headingLevel, setHeadingLevel] = useState("body");
  const [inlineMarks, setInlineMarks] = useState<string[]>(["bold"]);
  const [alignMode, setAlignMode] = useState("left");
  const [tabularNums, setTabularNums] = useState(true);
  const [infoSubTab, setInfoSubTab] = useState<"page" | "actions">("page");

  const tab = controlledTab ?? internalTab;
  const setTab = (next: CraftInspectorTabId) => {
    setInternalTab(next);
    onTabChange?.(next);
  };

  return (
    <RightInspector open={open} widthClassName={widthClassName} className={className}>
      <RightInspectorHeader onClose={onClose}>
        <RightInspectorTabs items={INSPECTOR_TABS} value={tab} onValueChange={setTab} />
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
                  onClick={() => {
                    if (onInsertBlock) {
                      onInsertBlock(item.snippet, item.label);
                    } else {
                      toastManager.add({ title: `已插入「${item.label}」`, type: "info" });
                    }
                  }}
                />
              ))}
            </RightInspectorSection>

            <RightInspectorSection title="结构与媒体" collapsible defaultOpen>
              {INSERT_BLOCKS.slice(4).map((item) => (
                <RightInspectorInsertCard
                  key={item.id}
                  icon={<Icon name={item.icon} size="xs" />}
                  label={item.label}
                  onClick={() => {
                    if (onInsertBlock) {
                      onInsertBlock(item.snippet, item.label);
                    } else {
                      toastManager.add({ title: `已插入「${item.label}」`, type: "info" });
                    }
                  }}
                />
              ))}
            </RightInspectorSection>
          </>
        ) : null}

        {tab === "format" ? (
          <>
            <RightInspectorSection title="段落层级">
              <SegmentedControl
                aria-label="段落标题层级"
                size="sm"
                value={headingLevel}
                onValueChange={(v) => {
                  setHeadingLevel(v);
                  toastManager.add({ title: `段落层级切换为 ${v.toUpperCase()}`, type: "info" });
                }}
              >
                <SegmentedControl.Item value="body">正文</SegmentedControl.Item>
                <SegmentedControl.Item value="h1">H1</SegmentedControl.Item>
                <SegmentedControl.Item value="h2">H2</SegmentedControl.Item>
                <SegmentedControl.Item value="h3">H3</SegmentedControl.Item>
              </SegmentedControl>
            </RightInspectorSection>

            <RightInspectorSection title="文本强调">
              <ToggleGroup
                multiple
                value={inlineMarks}
                onValueChange={setInlineMarks}
                className="w-full"
              >
                <ToggleGroupItem value="bold" className="flex-1">
                  <Icon name="bold" size="xs" />
                </ToggleGroupItem>
                <ToggleGroupItem value="italic" className="flex-1">
                  <Icon name="italic" size="xs" />
                </ToggleGroupItem>
                <ToggleGroupItem value="underline" className="flex-1">
                  <Icon name="underline" size="xs" />
                </ToggleGroupItem>
                <ToggleGroupItem value="code" className="flex-1">
                  <Icon name="code" size="xs" />
                </ToggleGroupItem>
              </ToggleGroup>
            </RightInspectorSection>

            <RightInspectorSection title="列表与对齐">
              <SegmentedControl
                aria-label="段落对齐"
                size="sm"
                value={alignMode}
                onValueChange={setAlignMode}
              >
                <SegmentedControl.Item value="left">左对齐</SegmentedControl.Item>
                <SegmentedControl.Item value="center">居中</SegmentedControl.Item>
                <SegmentedControl.Item value="justify">两端</SegmentedControl.Item>
              </SegmentedControl>
              <div className="pt-1">
                <RightInspectorAction
                  icon={<Icon name="list" size="xs" />}
                  label="转为无序清单"
                  trailing="⌘⇧8"
                  onClick={() => toastManager.add({ title: "已应用无序清单格式", type: "info" })}
                />
                <RightInspectorAction
                  icon={<Icon name="check-circle" size="xs" />}
                  label="转为待办清单"
                  trailing="⌘⇧9"
                  onClick={() => toastManager.add({ title: "已应用待办清单格式", type: "info" })}
                />
                <RightInspectorAction
                  icon={<Icon name="book-open" size="xs" />}
                  label="套用静默引用块"
                  trailing=">"
                  onClick={() => toastManager.add({ title: "已套用静默引用块", type: "info" })}
                />
              </div>
            </RightInspectorSection>
          </>
        ) : null}

        {tab === "style" ? (
          <>
            <RightInspectorSection title="纸面外观">
              {(() => {
                const activeBg =
                  CRAFT_PAPER_BACKDROPS.find((b) => b.id === paperBackdrop) ??
                  CRAFT_PAPER_BACKDROPS[0]!;
                return (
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
                );
              })()}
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
                      onClick={() => onPaperBackdropChange?.(bg.id)}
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
                onValueChange={(v) => onPaperFontChange?.(v as CraftPaperFont)}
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
                    onPaperWidthChange?.(checked ? "wide" : "comfortable")
                  }
                  label="宽幅纸面布局"
                />
                <Switch
                  size="sm"
                  labelPlacement="leading"
                  checked={showOutline}
                  onCheckedChange={(checked) => onShowOutlineChange?.(checked)}
                  label="顶部显示子页导航"
                />
                <Switch
                  size="sm"
                  labelPlacement="leading"
                  checked={tabularNums}
                  onCheckedChange={setTabularNums}
                  label="等宽数字对齐"
                />
              </div>
            </RightInspectorSection>
          </>
        ) : null}

        {tab === "info" ? (
          <>
            <SegmentedControl
              aria-label="文档信息子页签"
              size="sm"
              value={infoSubTab}
              onValueChange={(v) => setInfoSubTab(v as "page" | "actions")}
            >
              <SegmentedControl.Item value="page">页面信息</SegmentedControl.Item>
              <SegmentedControl.Item value="actions">快捷操作</SegmentedControl.Item>
            </SegmentedControl>

            {infoSubTab === "page" ? (
              <>
                <RightInspectorSection title="文档统计">
                  <RightInspectorRow
                    icon={<Icon name="file-text" size="xs" />}
                    label="正文字符数"
                    value={<span className="font-mono tabular-nums">{stats.chars}</span>}
                  />
                  <RightInspectorRow
                    icon={<Icon name="align-left" size="xs" />}
                    label="有效段落"
                    value={<span className="font-mono tabular-nums">{stats.lines}</span>}
                  />
                  <RightInspectorRow
                    icon={<Icon name="check-circle" size="xs" />}
                    label="待办条目"
                    value={<span className="font-mono tabular-nums">{stats.todos}</span>}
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
                </RightInspectorSection>
              </>
            ) : (
              <>
                <RightInspectorSection title="导出与维护">
                  <RightInspectorAction
                    icon={<Icon name="copy" size="xs" />}
                    label="复制为 Markdown"
                    trailing="⌘⇧C"
                    onClick={() => {
                      if (onCopyMarkdown) {
                        onCopyMarkdown();
                      } else {
                        toastManager.add({ title: "已复制 Markdown 正文", type: "success" });
                      }
                    }}
                  />
                  <RightInspectorAction
                    icon={<Icon name="download" size="xs" />}
                    label="导出离线档案"
                    onClick={() => toastManager.add({ title: "已生成离线文档快照", type: "info" })}
                  />
                  <RightInspectorAction
                    icon={<Icon name="rotate-ccw" size="xs" />}
                    label="恢复初始范例"
                    onClick={() => {
                      if (onResetNote) {
                        onResetNote();
                      } else {
                        toastManager.add({ title: "已恢复示例正文", type: "info" });
                      }
                    }}
                  />
                </RightInspectorSection>

                <Separator />

                <RightInspectorSection title="危险区域">
                  <RightInspectorAction
                    tone="danger"
                    icon={<Icon name="trash-2" size="xs" />}
                    label="移至废纸篓"
                    onClick={() =>
                      toastManager.add({
                        title: "仅演示模式",
                        description: "正式工作台将先弹出二次确认。",
                        type: "warning",
                      })
                    }
                  />
                </RightInspectorSection>
              </>
            )}
          </>
        ) : null}
      </RightInspectorBody>
    </RightInspector>
  );
}
