import type { AtomDocMeta } from "../components/AtomicDocStage.tsx";
import type { FormSettingsAtomRouteId } from "../nav-catalog.ts";

export type V26AtomRouteId =
  | FormSettingsAtomRouteId
  | "atom-topbar"
  | "atom-document-outline"
  | "atom-floating-dock"
  | "atom-diff-preview"
  | "atom-voice-recorder"
  | "atom-artifact-card"
  | "atom-model-selector"
  | "atom-tree-view"
  | "atom-attachment-gallery";

export const V26_ATOM_DOCS: Record<V26AtomRouteId, AtomDocMeta> = {
  "atom-datepicker": {
    importPath: 'import { DatePicker, DateRangePicker } from "@silan/ui/components";',
    sourceTag: "coss Popover + Calendar · MIT",
    code: `import { useState } from "react";
import {
  DatePicker,
  DateRangePicker,
  type DateRangeValue,
} from "@silan/ui/components";

export function DatePickerExample() {
  const [date, setDate] = useState<Date | undefined>(new Date(2026, 11, 26));
  const [range, setRange] = useState<DateRangeValue | undefined>({
    from: new Date(2026, 11, 20),
    to: new Date(2026, 11, 26),
  });

  return (
    <div className="flex flex-wrap gap-3">
      <DatePicker value={date} onValueChange={setDate} />
      <DateRangePicker value={range} onValueChange={setRange} />
    </div>
  );
}`,
    props: [
      { name: "value / defaultValue", type: "Date | DateRangeValue", description: "受控或非受控日期/日期区间值" },
      { name: "onValueChange", type: "(next) => void", description: "用户选择日期或点击快捷区间时触发" },
      { name: "showPresets", type: "boolean", defaultValue: "true", description: "顶部展示今天 / 近 7 天 / 本月快捷按钮" },
    ],
  },
  "atom-stepper": {
    importPath: 'import { Stepper } from "@silan/ui/components";',
    sourceTag: "Silan / Dice UI 风格 · MIT",
    code: `import { useState } from "react";
import { Stepper } from "@silan/ui/components";

export function StepperExample() {
  const [step, setStep] = useState(1);

  return (
    <Stepper
      activeIndex={step}
      onStepChange={setStep}
      steps={[
        { id: "s1", title: "选择加密快照", description: "定位最近本机备份" },
        { id: "s2", title: "校验恢复口令", description: "本机离线解封验证" },
        { id: "s3", title: "确认还原空间", description: "保留现有草稿可回滚" },
      ]}
    />
  );
}`,
    props: [
      { name: "steps", type: "readonly StepperStep[]", description: "步进数组，每项可携带 title、description 与 content 面板" },
      { name: "activeIndex", type: "number", description: "当前激活步骤索引（从 0 开始）" },
      { name: "orientation", type: '"horizontal" | "vertical"', defaultValue: '"horizontal"', description: "水平顶部步进或垂直侧栏步进" },
    ],
  },
  "atom-settings-row": {
    importPath: 'import { Frame, FramePanel, PropertyList, SettingsRow, Switch } from "@silan/ui/components";',
    sourceTag: "Silan Desktop Primitive · MIT",
    code: `import {
  Frame,
  FramePanel,
  PropertyList,
  SettingsRow,
  Switch,
} from "@silan/ui/components";

export function SettingsRowExample() {
  return (
    <Frame>
      <FramePanel className="divide-y divide-border/70">
        <SettingsRow
          title="夜间自动本地快照"
          description="每日 23:30 自动加密归档变更文档，不上传外部服务器。"
          control={<Switch defaultChecked aria-label="夜间自动本地快照" />}
        />
        <PropertyList
          items={[
            { id: "enc", label: "加密方式", value: "AES-256-GCM", mono: true },
            { id: "loc", label: "快照目录", value: "~/.silan/backups", mono: true },
          ]}
        />
      </FramePanel>
    </Frame>
  );
}`,
    props: [
      { name: "title / description", type: "ReactNode", description: "左侧主标题与柔和辅助说明" },
      { name: "control", type: "ReactNode", description: "右侧贴齐的开关、选择器、按钮或等宽数值" },
      { name: "PropertyList[items]", type: "readonly PropertyItem[]", description: "只读键值属性表，支持 mono 等宽展示" },
    ],
  },
  "atom-filter-bar": {
    importPath: 'import { FilterBar, type ActiveFilter } from "@silan/ui/components";',
    sourceTag: "Linear / Craft 风格 · MIT",
    code: `import { useState } from "react";
import { FilterBar, type ActiveFilter } from "@silan/ui/components";

export function FilterBarExample() {
  const [filters, setFilters] = useState<ActiveFilter[]>([
    { key: "space", value: "travel" },
  ]);

  return (
    <FilterBar
      value={filters}
      onValueChange={setFilters}
      fields={[
        {
          key: "space",
          label: "空间",
          options: [
            { value: "travel", label: "旅行计划" },
            { value: "reading", label: "阅读摘录" },
          ],
        },
      ]}
    />
  );
}`,
    props: [
      { name: "fields", type: "readonly FilterField[]", description: "可筛选维度与枚举选项定义" },
      { name: "value / onValueChange", type: "readonly ActiveFilter[]", description: "已激活筛选条件芯片集合" },
      { name: "trailing", type: "ReactNode", description: "右侧可选附加控件插槽（如视图切换器）" },
    ],
  },
  "atom-secret-field": {
    importPath: 'import { CopyField, SecretField } from "@silan/ui/components";',
    sourceTag: "Silan Vault Primitive · MIT",
    code: `import { CopyField, SecretField } from "@silan/ui/components";

export function SecretFieldExample() {
  return (
    <div className="flex flex-col gap-3">
      <SecretField
        defaultValue="sk-silan-vault-9f2a8c4e"
        readOnly
        aria-label="本机连接器令牌"
      />
      <CopyField
        value="PAIR-8492-K7M4"
        aria-label="跨设备一次性配对码"
      />
    </div>
  );
}`,
    props: [
      { name: "defaultRevealed", type: "boolean", defaultValue: "false", description: "默认掩码脱敏，点击眼睛图标临时显隐" },
      { name: "readOnly", type: "boolean", defaultValue: "false", description: "只读模式自动保留首尾特征位并掩码中间字符" },
      { name: "onCopy", type: "(value: string) => void", description: "复制成功后触发，内置对勾动效反馈" },
    ],
  },
  "atom-quota-meter": {
    importPath: 'import { QuotaMeter } from "@silan/ui/components";',
    sourceTag: "Silan Governance Primitive · MIT",
    code: `import { QuotaMeter } from "@silan/ui/components";

export function QuotaMeterExample() {
  return (
    <QuotaMeter
      label="本机加密存储空间"
      usedLabel="6.4 GB"
      totalLabel="20 GB"
      percent={32}
      segments={[
        { id: "docs", label: "文档笔记", percent: 14, valueLabel: "2.8 GB" },
        {
          id: "media",
          label: "原件附件",
          percent: 12,
          valueLabel: "2.4 GB",
          tone: "secondary",
        },
        { id: "snap", label: "加密快照", percent: 6, valueLabel: "1.2 GB", tone: "neutral" },
      ]}
    />
  );
}`,
    props: [
      { name: "percent", type: "number", description: "总体占比（0–100）；>=75% 温和预警，>=90% 提示临限" },
      { name: "segments", type: "readonly QuotaSegment[]", description: "可选多段分布与自动图例" },
      { name: "usedLabel / totalLabel", type: "string", description: "右侧等宽数值用量与总额文案" },
    ],
  },
  "atom-topbar": {
    importPath: 'import { Button, PageHeader, TopBar } from "@silan/ui/components";',
    sourceTag: "Craft / Linear Shell · MIT",
    code: `import { Button, PageHeader, TopBar } from "@silan/ui/components";

export function TopBarExample() {
  return (
    <div className="flex flex-col gap-4">
      <TopBar
        breadcrumbs={[
          { id: "all", label: "全部文档" },
          { id: "kyoto", label: "秋季京都行程" },
        ]}
        onSearchClick={() => {}}
        right={<Button size="sm">新建文档</Button>}
      />
      <PageHeader
        eyebrow="空间总览"
        title="全部文档与合集"
        description="按时间、空间与多维筛选快速定位本机资料。"
      />
    </div>
  );
}`,
    props: [
      { name: "breadcrumbs", type: "readonly TopBarBreadcrumb[]", description: "左侧层级路径面包屑，支持点击返回上级" },
      { name: "onSearchClick", type: "() => void", description: "提供时在通栏居中渲染 Craft 式 ⌘K 检索触发条" },
      { name: "left / center / right", type: "ReactNode", description: "三段式插槽，适配侧栏触发钮与右侧动作区" },
    ],
  },
  "atom-document-outline": {
    importPath: 'import { DocumentOutline } from "@silan/ui/components";',
    sourceTag: "Craft TOC Primitive · MIT",
    code: `import { useState } from "react";
import { DocumentOutline } from "@silan/ui/components";

export function DocumentOutlineExample() {
  const [active, setActive] = useState("sec-2");

  return (
    <DocumentOutline
      activeId={active}
      onSelect={setActive}
      items={[
        { id: "sec-1", label: "一、行程总览", level: 1 },
        { id: "sec-2", label: "二、出发前核对清单", level: 1 },
        { id: "sec-2-1", label: "岚山清晨路线", level: 2 },
        { id: "sub-1", label: "京都咖啡馆清单", level: 2, kind: "subpage" },
      ]}
    />
  );
}`,
    props: [
      { name: "items", type: "readonly OutlineHeading[]", description: "支持 level 1/2/3 缩进与 kind='subpage' 子页节点" },
      { name: "activeId", type: "string", description: "当前聚焦章节 ID，显示中性底与左侧细轨" },
      { name: "onSelect", type: "(id: string) => void", description: "点击大纲项触发平滑滚动跳转" },
    ],
  },
  "atom-floating-dock": {
    importPath: 'import { FloatingDock } from "@silan/ui/components";',
    sourceTag: "Craft / Linear Batch Bar · MIT",
    code: `import { Archive, FolderInput, Trash2 } from "lucide-react";
import { FloatingDock } from "@silan/ui/components";

export function FloatingDockExample() {
  return (
    <FloatingDock
      count={3}
      actions={[
        { id: "archive", label: "归档", icon: <Archive className="size-3.5" />, onClick: () => {} },
        { id: "move", label: "移动", icon: <FolderInput className="size-3.5" />, onClick: () => {} },
        {
          id: "delete",
          label: "删除",
          icon: <Trash2 className="size-3.5" />,
          variant: "destructive",
          onClick: () => {},
        },
      ]}
      onClear={() => {}}
    />
  );
}`,
    props: [
      { name: "count", type: "number", description: "当前选中项数量；为 0 时自动隐藏不占位" },
      { name: "actions", type: "readonly FloatingDockAction[]", description: "批量动作按钮列表，支持 default 与 destructive 语义" },
      { name: "onClear", type: "() => void", description: "点击末尾「取消」清空当前多选状态" },
    ],
  },
  "atom-diff-preview": {
    importPath: 'import { DiffPreview } from "@silan/ui/ai";',
    sourceTag: "Silan Co-Authoring Primitive · MIT",
    code: `import { DiffPreview } from "@silan/ui/ai";

export function DiffPreviewExample() {
  return (
    <DiffPreview
      title="京都行程 · 409 冲突三方合并"
      hunks={[
        {
          id: "h-1",
          heading: "第二天上午 · 岚山路线",
          beforeLines: ["09:30 从市区出发，乘坐岚电前往渡月桥。"],
          afterLines: ["07:15 搭乘早班岚电避开人潮，先逛竹林小径。"],
        },
      ]}
    />
  );
}`,
    props: [
      { name: "hunks", type: "readonly DiffHunk[]", description: "按段落组织的修订差异块，支持逐段采纳或保留原稿" },
      { name: "defaultView", type: '"inline" | "split"', defaultValue: '"inline"', description: "默认行内视图，可一键切换双栏并排对比" },
      { name: "onDecision", type: '(id: string, d: "accepted" | "kept") => void', description: "单段采纳修改或保留原稿回调" },
    ],
  },
  "atom-voice-recorder": {
    importPath: 'import { VoiceRecorderBar } from "@silan/ui/ai";',
    sourceTag: "Silan ASR Voice Loop · MIT",
    code: `import { VoiceRecorderBar } from "@silan/ui/ai";

export function VoiceRecorderExample() {
  return (
    <VoiceRecorderBar
      defaultStatus="recording"
      durationSeconds={84}
      transcript="把刚才讨论的周三采买清单和下周读书会主题整理成两条待办。"
      onFinish={() => {}}
    />
  );
}`,
    props: [
      { name: "status / defaultStatus", type: '"idle" | "recording" | "paused" | "completed"', defaultValue: '"recording"', description: "录音状态机，支持暂停、继续与完成生成纪要" },
      { name: "durationSeconds", type: "number", defaultValue: "84", description: "等宽计时显示（mm:ss）" },
      { name: "transcript", type: "string", description: "底部轻分隔实时转写预览文本" },
    ],
  },
  "atom-artifact-card": {
    importPath: 'import { ArtifactCard } from "@silan/ui/ai";',
    sourceTag: "Claude Artifacts / Codex 风格 · MIT",
    code: `import { ArtifactCard } from "@silan/ui/ai";

export function ArtifactCardExample() {
  return (
    <ArtifactCard
      title="京都 5 日错峰行程与预算清单"
      kind="plan"
      statusLabel="v2 草稿"
      updatedLabel="已同步至本地笔记"
      excerpt="涵盖岚山清晨步行、南禅寺红叶动线与 4 晚住宿费用拆解。"
      onOpen={() => {}}
    />
  );
}`,
    props: [
      { name: "kind", type: '"document" | "table" | "plan" | "code" | "note"', defaultValue: '"document"', description: "自动匹配对应线性图标与类型标签" },
      { name: "active", type: "boolean", defaultValue: "false", description: "在右侧草稿栏打开时呈现轻边界聚焦态" },
      { name: "onOpen", type: "() => void", description: "点击打开右侧产物面板或跳转动态文档" },
    ],
  },
  "atom-model-selector": {
    importPath: 'import { ModelSelector } from "@silan/ui/ai";',
    sourceTag: "Base UI Menu + BE-W5 路由 · MIT",
    code: `import { useState } from "react";
import { ModelSelector } from "@silan/ui/ai";

export function ModelSelectorExample() {
  const [executor, setExecutor] = useState("s2-local");

  return (
    <ModelSelector
      value={executor}
      onValueChange={setExecutor}
      side="top"
    />
  );
}`,
    props: [
      { name: "groups", type: "readonly ModelExecutorGroup[]", description: "默认内置 S2 本机 / Pi / Claude Code / Codex / ACP 分组" },
      { name: "value / onValueChange", type: "string", description: "当前选中的执行器 ID" },
      { name: "side", type: '"top" | "bottom"', defaultValue: '"top"', description: "嵌入底部 PromptBar 时默认向上弹出" },
    ],
  },
  "atom-tree-view": {
    importPath: 'import { TreeView } from "@silan/ui/components";',
    sourceTag: "Craft / Notion Tree · MIT",
    code: `import { TreeView } from "@silan/ui/components";

export function TreeViewExample() {
  return (
    <TreeView
      defaultExpandedIds={["travel"]}
      defaultSelectedId="plan"
      nodes={[
        {
          id: "travel",
          label: "秋季京都旅行",
          badge: "2",
          children: [
            { id: "plan", label: "五日路线总览" },
            { id: "cafe", label: "清晨咖啡馆清单" },
          ],
        },
      ]}
      onAddChild={() => {}}
    />
  );
}`,
    props: [
      { name: "nodes", type: "readonly TreeNode[]", description: "递归空间与文档树节点数据" },
      { name: "selectedId / expandedIds", type: "string / readonly string[]", description: "受控或非受控选中态与展开节点集合" },
      { name: "onAddChild / onMoreAction", type: "(id: string) => void", description: "提供后仅在悬停行时淡入 + 与 ··· 轻量动作" },
    ],
  },
  "atom-attachment-gallery": {
    importPath: 'import { AttachmentGallery } from "@silan/ui/components";',
    sourceTag: "Base UI Dialog Lightbox · MIT",
    code: `import { AttachmentGallery } from "@silan/ui/components";

export function AttachmentGalleryExample() {
  return (
    <AttachmentGallery
      columns={2}
      items={[
        { id: "1", name: "京都枫叶路线图.png", kind: "image", sizeLabel: "1.8 MB" },
        { id: "2", name: "秋季出行预算表.xlsx", kind: "sheet", sizeLabel: "84 KB" },
        { id: "3", name: "机票确认单.pdf", kind: "pdf", sizeLabel: "420 KB" },
        { id: "4", name: "晚间语音复盘.m4a", kind: "audio", sizeLabel: "3.2 MB" },
      ]}
    />
  );
}`,
    props: [
      { name: "items", type: "readonly AttachmentItem[]", description: "支持 image / pdf / sheet / audio 四类多模态附件" },
      { name: "columns", type: "2 | 3 | 4", defaultValue: "4", description: "桌面端网格列数，内置点击灯箱与方向键切换" },
      { name: "onSelect", type: "(item: AttachmentItem) => void", description: "点击附件卡片打开灯箱时同步通知" },
    ],
  },
};
