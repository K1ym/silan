import type { IconName } from "@silan/ui/components";

export type StudioGroupId =
  | "overview"
  | "foundation"
  | "components"
  | "ai"
  | "craft";

export type StudioRouteId =
  | "overview"
  | "foundation-colors"
  | "foundation-typography"
  | "foundation-elevation"
  | "foundation-motion"
  | "comp-button"
  | "comp-input"
  | "comp-select"
  | "comp-controls"
  | "comp-dialogs"
  | "comp-overlays"
  | "comp-surfaces"
  | "comp-feedback"
  | "comp-data"
  | "comp-rich"
  | "comp-command"
  | "ai-stream"
  | "ai-governance"
  | "craft-paper"
  | "craft-workspace";

export interface StudioNavItem {
  readonly id: StudioRouteId;
  readonly group: StudioGroupId;
  readonly groupLabel: string;
  readonly title: string;
  readonly summary: string;
  readonly icon: IconName;
  readonly keywords: readonly string[];
}

export interface StudioNavGroup {
  readonly id: StudioGroupId;
  readonly label: string;
  readonly items: readonly StudioNavItem[];
}

export const STUDIO_NAV_GROUPS: readonly StudioNavGroup[] = [
  {
    id: "overview",
    label: "概览",
    items: [
      {
        id: "overview",
        group: "overview",
        groupLabel: "概览",
        title: "设计系统总览",
        summary: "冷润矿物灰纸面、霁青蓝焦点与三组可交互活展台",
        icon: "home",
        keywords: ["overview", "home", "silan", "总览", "首页"],
      },
    ],
  },
  {
    id: "foundation",
    label: "视觉基础",
    items: [
      {
        id: "foundation-colors",
        group: "foundation",
        groupLabel: "视觉基础",
        title: "色彩与对比度",
        summary: "12 阶矿物中性色、霁青蓝主色与明暗双色语义变量",
        icon: "sun",
        keywords: ["color", "token", "palette", "色彩", "色板", "对比度"],
      },
      {
        id: "foundation-typography",
        group: "foundation",
        groupLabel: "视觉基础",
        title: "字体与排印标尺",
        summary: "内置 Inter、JetBrains Mono 与中文字阶等宽数字规范",
        icon: "file-text",
        keywords: ["font", "typography", "inter", "mono", "字体", "排版"],
      },
      {
        id: "foundation-elevation",
        group: "foundation",
        groupLabel: "视觉基础",
        title: "圆角、层次与高光",
        summary: "同心圆角阶梯、实体扩散阴影与暗态 0.5px 顶高光",
        icon: "layers",
        keywords: ["radius", "shadow", "elevation", "圆角", "阴影", "层次"],
      },
      {
        id: "foundation-motion",
        group: "foundation",
        groupLabel: "视觉基础",
        title: "克制动效",
        summary: "流光、文字变形、面板切换与快速浮层变形",
        icon: "refresh-cw",
        keywords: ["motion", "shimmer", "morph", "动效", "微动效"],
      },
    ],
  },
  {
    id: "components",
    label: "基础组件",
    items: [
      {
        id: "comp-button",
        group: "components",
        groupLabel: "基础组件",
        title: "按钮与快捷键",
        summary: "Button、IconButton 与 Kbd 快捷键徽标",
        icon: "circle-dot",
        keywords: ["button", "kbd", "按钮", "快捷键"],
      },
      {
        id: "comp-input",
        group: "components",
        groupLabel: "基础组件",
        title: "输入框与表单",
        summary: "Input、Textarea、Field 标签与计数反馈",
        icon: "pencil",
        keywords: ["input", "textarea", "field", "表单", "输入"],
      },
      {
        id: "comp-select",
        group: "components",
        groupLabel: "基础组件",
        title: "选择器与检索",
        summary: "Select 下拉与 Combobox 多项检索",
        icon: "chevrons-up-down",
        keywords: ["select", "combobox", "选择", "下拉"],
      },
      {
        id: "comp-controls",
        group: "components",
        groupLabel: "基础组件",
        title: "开关、勾选与分段",
        summary: "Switch、Checkbox、SegmentedControl 与 ToggleGroup",
        icon: "sliders",
        keywords: ["switch", "checkbox", "segmented", "toggle", "开关", "分段"],
      },
      {
        id: "comp-dialogs",
        group: "components",
        groupLabel: "基础组件",
        title: "对话框与抽屉",
        summary: "Dialog、AlertDialog 安全确认与 Sheet 侧滑抽屉",
        icon: "panel-right",
        keywords: ["dialog", "alert", "sheet", "modal", "弹窗", "抽屉"],
      },
      {
        id: "comp-overlays",
        group: "components",
        groupLabel: "基础组件",
        title: "浮层、菜单与通知",
        summary: "Popover、Menu、HoverCard、Tooltip 与 Toast",
        icon: "bell",
        keywords: ["popover", "menu", "tooltip", "toast", "hover", "菜单", "浮层"],
      },
      {
        id: "comp-surfaces",
        group: "components",
        groupLabel: "基础组件",
        title: "卡片、容器与页签",
        summary: "Card、Frame、Tabs、Accordion 与 Collapsible",
        icon: "grid",
        keywords: ["card", "frame", "tabs", "accordion", "卡片", "页签"],
      },
      {
        id: "comp-feedback",
        group: "components",
        groupLabel: "基础组件",
        title: "徽章、状态与空态",
        summary: "Badge、StatusDot、Avatar、Progress、Skeleton 与 Empty",
        icon: "info",
        keywords: ["badge", "avatar", "skeleton", "progress", "empty", "徽章", "状态"],
      },
      {
        id: "comp-data",
        group: "components",
        groupLabel: "基础组件",
        title: "日历与数据表格",
        summary: "Calendar 日期选择与可排序 DataTable 数据表",
        icon: "calendar",
        keywords: ["calendar", "table", "datatable", "日历", "表格"],
      },
      {
        id: "comp-rich",
        group: "components",
        groupLabel: "基础组件",
        title: "标签、上传与排序",
        summary: "TagsInput、Mention、FileUpload 与 Sortable 拖拽",
        icon: "upload",
        keywords: ["tags", "upload", "mention", "sortable", "标签", "上传", "拖拽"],
      },
      {
        id: "comp-command",
        group: "components",
        groupLabel: "基础组件",
        title: "命令面板",
        summary: "Command 快捷检索与键盘直达面板",
        icon: "search",
        keywords: ["command", "cmdk", "search", "命令", "搜索"],
      },
    ],
  },
  {
    id: "ai",
    label: "AI 原生体验",
    items: [
      {
        id: "ai-stream",
        group: "ai",
        groupLabel: "AI 原生体验",
        title: "对话流与流式排版",
        summary: "思维链、步骤工具、CJK 流式 Markdown、代码高亮与 Composer",
        icon: "message-square",
        keywords: ["ai", "chat", "streamdown", "composer", "markdown", "prompt", "思维链", "对话"],
      },
      {
        id: "ai-governance",
        group: "ai",
        groupLabel: "AI 原生体验",
        title: "确认卡与诚实回执",
        summary: "分级授权确认卡、两行执行回执与金字塔成果汇报",
        icon: "shield-check",
        keywords: ["approval", "receipt", "pyramid", "确认", "回执", "授权"],
      },
    ],
  },
  {
    id: "craft",
    label: "Craft 纸面与协作",
    items: [
      {
        id: "craft-paper",
        group: "craft",
        groupLabel: "Craft 纸面与协作",
        title: "无框纸面动态笔记",
        summary: "无固定工具栏、选中气泡条、斜杠菜单、无框检查器与轻浮助手",
        icon: "book-open",
        keywords: ["craft", "editor", "tiptap", "note", "markdown", "笔记", "纸面", "编辑器"],
      },
      {
        id: "craft-workspace",
        group: "craft",
        groupLabel: "Craft 纸面与协作",
        title: "集合视图与拖拽分栏",
        summary: "柔底文档画廊、可拖拽三栏工作台与跨设备协作状态",
        icon: "folder",
        keywords: ["collections", "resizable", "split", "workspace", "集合", "分栏", "跨设备"],
      },
    ],
  },
];

export const STUDIO_ALL_ITEMS: readonly StudioNavItem[] = STUDIO_NAV_GROUPS.flatMap((g) => g.items);

export function findNavItem(id: StudioRouteId): StudioNavItem {
  return STUDIO_ALL_ITEMS.find((item) => item.id === id) ?? STUDIO_ALL_ITEMS[0]!;
}
