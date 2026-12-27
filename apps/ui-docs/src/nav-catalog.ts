import type { IconName } from "@silan/ui/components";

export type StudioGroupId =
  | "overview"
  | "foundation"
  | "atoms-general"
  | "atoms-form-settings"
  | "atoms-navigation"
  | "atoms-ai"
  | "atoms-advanced"
  | "demos";

export type GeneralAtomRouteId =
  | "atom-button"
  | "atom-input"
  | "atom-textarea"
  | "atom-select"
  | "atom-switch"
  | "atom-checkbox-radio"
  | "atom-slider-progress"
  | "atom-number-otp"
  | "atom-dialog"
  | "atom-sheet-drawer"
  | "atom-popover-hover"
  | "atom-menu"
  | "atom-tooltip"
  | "atom-tabs"
  | "atom-card-frame"
  | "atom-badge-avatar"
  | "atom-alert-toast"
  | "atom-accordion"
  | "atom-table-pagination"
  | "atom-breadcrumb-empty"
  | "atom-calendar"
  | "atom-command-toolbar";

export type FormSettingsAtomRouteId =
  | "atom-datepicker"
  | "atom-stepper"
  | "atom-settings-row"
  | "atom-filter-bar"
  | "atom-secret-field"
  | "atom-quota-meter";

export type NavigationAtomRouteId =
  | "atom-sidebar"
  | "atom-right-inspector"
  | "atom-resizable"
  | "atom-topbar"
  | "atom-document-outline"
  | "atom-floating-dock";

export type AiAtomRouteId =
  | "atom-promptbar"
  | "atom-prompt-suggestion"
  | "atom-chat-container"
  | "atom-message"
  | "atom-markdown"
  | "atom-codeblock"
  | "atom-cot"
  | "atom-reasoning"
  | "atom-steps"
  | "atom-tool"
  | "atom-source"
  | "atom-feedback-bar"
  | "atom-loader"
  | "atom-system-message"
  | "atom-context-ring"
  | "atom-approval-card"
  | "atom-honest-receipt"
  | "atom-live-activity"
  | "atom-diff-preview"
  | "atom-voice-recorder"
  | "atom-artifact-card"
  | "atom-model-selector";

export type AdvancedAtomRouteId =
  | "atom-editor"
  | "atom-collection-view"
  | "atom-datatable"
  | "atom-kanban"
  | "atom-fileupload"
  | "atom-tags-input"
  | "atom-mention"
  | "atom-sortable"
  | "atom-timeline"
  | "atom-color-picker"
  | "atom-virtual-list"
  | "atom-tree-view"
  | "atom-attachment-gallery";

export type ComposedDemoRouteId =
  | "demo-g1-chat"
  | "demo-g2-living-doc"
  | "demo-g3-docs-today"
  | "demo-g4-canvas-settings"
  | "demo-g5-mobile-thumb"
  | "demo-workbench"
  | "demo-craft-doc"
  | "demo-today-collections"
  | "demo-governance-collab"
  | "demo-all-docs"
  | "demo-settings-security";

export type FoundationRouteId =
  | "foundation-colors"
  | "foundation-typography"
  | "foundation-elevation"
  | "foundation-motion";

export type StudioRouteId =
  | "overview"
  | FoundationRouteId
  | GeneralAtomRouteId
  | FormSettingsAtomRouteId
  | NavigationAtomRouteId
  | AiAtomRouteId
  | AdvancedAtomRouteId
  | ComposedDemoRouteId;

export interface StudioNavItem {
  readonly id: StudioRouteId;
  readonly group: StudioGroupId;
  readonly groupLabel: string;
  readonly title: string;
  readonly subtitle?: string;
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
    label: "路线 A 总览",
    items: [
      {
        id: "overview",
        group: "overview",
        groupLabel: "路线 A 总览",
        title: "路线 A · 珠光磨砂总览板",
        subtitle: "Studio Blueprint",
        summary: "1:1 复刻 B6 图纸四栏结构：表面景深阶梯、核心控件、AI 与共写原语、水彩封面卡与底置拇指坞透射实景",
        icon: "home",
        keywords: ["overview", "blueprint", "route a", "总览", "珠光磨砂", "首页"],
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
        title: "色彩与主题色实验室",
        summary: "纯中性架构灰与 96% 无彩色墨黑秩序，搭配 6 套外科手术式微点缀色同屏对比",
        icon: "sun",
        keywords: ["color", "accent", "theme", "token", "色彩", "主题色", "对比度"],
      },
      {
        id: "foundation-typography",
        group: "foundation",
        groupLabel: "视觉基础",
        title: "字体与排印标尺",
        summary: "内置 Inter Variable、JetBrains Mono Variable 与中文字阶等宽数字规范",
        icon: "file-text",
        keywords: ["font", "typography", "inter", "mono", "字体", "排版"],
      },
      {
        id: "foundation-elevation",
        group: "foundation",
        groupLabel: "视觉基础",
        title: "圆角、层次与高光",
        summary: "同心圆角阶梯、四级实体扩散阴影与暗态 0.5px 顶高光",
        icon: "layers",
        keywords: ["radius", "shadow", "elevation", "圆角", "阴影", "层次"],
      },
      {
        id: "foundation-motion",
        group: "foundation",
        groupLabel: "视觉基础",
        title: "克制动效",
        summary: "思考流光、字符级状态变形、面板切换与胶囊原地展开",
        icon: "refresh-cw",
        keywords: ["motion", "shimmer", "morph", "动效", "微动效"],
      },
    ],
  },
  {
    id: "atoms-general",
    label: "原子组件 · 通用原语",
    items: [
      {
        id: "atom-button",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Button & Kbd",
        subtitle: "按钮与快捷键",
        summary: "主次强调危险按钮、图标按钮、加载态与键盘快捷键徽标",
        icon: "circle-dot",
        keywords: ["button", "iconbutton", "kbd", "按钮", "快捷键"],
      },
      {
        id: "atom-input",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Input & InputGroup",
        subtitle: "单行输入与组合框",
        summary: "基础单行输入、前后缀组合框、校验提示与字数统计",
        icon: "pencil",
        keywords: ["input", "inputgroup", "field", "form", "输入", "表单"],
      },
      {
        id: "atom-textarea",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Textarea & Editable",
        subtitle: "多行文本与行内编辑",
        summary: "自适应增高多行文本与点击即改的 Dice UI 行内编辑原语",
        icon: "align-left",
        keywords: ["textarea", "editable", "inline", "多行", "行内编辑"],
      },
      {
        id: "atom-select",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Select & Combobox",
        subtitle: "下拉选择与检索补全",
        summary: "单项下拉选择器、可检索 Combobox 与 Autocomplete 自动补全",
        icon: "chevrons-up-down",
        keywords: ["select", "combobox", "autocomplete", "下拉", "选择", "检索"],
      },
      {
        id: "atom-switch",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Switch",
        subtitle: "即时开关",
        summary: "主题色联动的布尔开关，支持主副标题与明暗高对比拇指",
        icon: "sliders",
        keywords: ["switch", "toggle", "开关"],
      },
      {
        id: "atom-checkbox-radio",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Checkbox & Radio",
        subtitle: "多选与单选组",
        summary: "支持半选态的层级复选组与纯血 Base UI 单选按钮组",
        icon: "check-circle",
        keywords: ["checkbox", "radio", "radiogroup", "复选", "单选"],
      },
      {
        id: "atom-slider-progress",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Slider & Progress",
        subtitle: "滑块、进度与计量条",
        summary: "连续滑块 Slider、任务进度条 Progress 与容量计量 Meter",
        icon: "sliders",
        keywords: ["slider", "progress", "meter", "滑块", "进度条", "计量"],
      },
      {
        id: "atom-number-otp",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "NumberField & InputOTP",
        subtitle: "数值步进与验证码",
        summary: "带滚轮拖拽与加减按钮的数值框，以及分段验证码输入槽",
        icon: "hash",
        keywords: ["numberfield", "otp", "inputotp", "数字", "验证码"],
      },
      {
        id: "atom-dialog",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Dialog & AlertDialog",
        subtitle: "标准与安全确认弹窗",
        summary: "焦点陷阱标准对话框与默认聚焦安全取消项的危险确认弹窗",
        icon: "square",
        keywords: ["dialog", "alertdialog", "modal", "弹窗", "对话框"],
      },
      {
        id: "atom-sheet-drawer",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Sheet & Drawer",
        subtitle: "侧滑与底部抽屉",
        summary: "桌面端右侧属性抽屉 Sheet 与支持手势拖拽的 Drawer 面板",
        icon: "panel-right",
        keywords: ["sheet", "drawer", "抽屉", "侧滑"],
      },
      {
        id: "atom-popover-hover",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Popover & HoverCard",
        subtitle: "锚点浮层与悬停预览",
        summary: "点击唤起的轻量锚点浮层与悬停延迟展示的文档摘要卡",
        icon: "layers",
        keywords: ["popover", "hovercard", "previewcard", "浮层", "预览"],
      },
      {
        id: "atom-menu",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Menu & ContextMenu",
        subtitle: "下拉与右键菜单",
        summary: "分组动作菜单、勾选项、快捷键提示与区域右键上下文菜单",
        icon: "more-horizontal",
        keywords: ["menu", "contextmenu", "dropdown", "菜单", "右键"],
      },
      {
        id: "atom-tooltip",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Tooltip",
        subtitle: "轻量悬停提示",
        summary: "面向图标按钮与收起态侧栏的极速悬停提示与快捷键胶囊",
        icon: "info",
        keywords: ["tooltip", "hint", "提示"],
      },
      {
        id: "atom-tabs",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Tabs & Segmented",
        subtitle: "页签、分段与切换组",
        summary: "底线页签 Tabs、柔底分段控制器 SegmentedControl 与 ToggleGroup",
        icon: "grid",
        keywords: ["tabs", "segmented", "togglegroup", "toggle", "页签", "分段"],
      },
      {
        id: "atom-card-frame",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Card & Frame & Group",
        subtitle: "卡片、外框与组合条",
        summary: "分舱实体卡 Card、Craft 实物文档卡 ContentCard、柔底容器 Frame 与按钮组 Group",
        icon: "layers",
        keywords: ["card", "contentcard", "frame", "group", "fieldset", "卡片", "容器"],
      },
      {
        id: "atom-badge-avatar",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Badge & Avatar",
        subtitle: "徽标、状态点与头像",
        summary: "多语义轻徽标、实时运行呼吸灯 StatusDot 与字符头像 Avatar",
        icon: "tag",
        keywords: ["badge", "avatar", "statusdot", "spinner", "徽标", "头像", "状态"],
      },
      {
        id: "atom-alert-toast",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Alert & Toast",
        subtitle: "横幅提示与轻通知",
        summary: "页面内联语义横幅 Alert 与无干扰底部堆叠 Toast 通知",
        icon: "bell",
        keywords: ["alert", "toast", "notification", "提示", "通知"],
      },
      {
        id: "atom-accordion",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Accordion & Collapsible",
        subtitle: "手风琴与折叠面板",
        summary: "多项展开折叠手风琴与单区块平顺折叠原语 Collapsible",
        icon: "chevron-down",
        keywords: ["accordion", "collapsible", "折叠", "手风琴"],
      },
      {
        id: "atom-table-pagination",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Table & Pagination",
        subtitle: "基础表格与分页器",
        summary: "发丝分隔线数据表格与清爽页码导航分页组件",
        icon: "table-2",
        keywords: ["table", "pagination", "表格", "分页"],
      },
      {
        id: "atom-breadcrumb-empty",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Breadcrumb & Empty",
        subtitle: "面包屑、空态与骨架",
        summary: "层级路径面包屑、温和引导空态 Empty 与加载骨架 Skeleton",
        icon: "folder-open",
        keywords: ["breadcrumb", "empty", "skeleton", "面包屑", "空态", "骨架"],
      },
      {
        id: "atom-calendar",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Calendar",
        subtitle: "中文日期选择器",
        summary: "中文本地化单选与区间日期选择日历，支持时区安全格式化",
        icon: "calendar",
        keywords: ["calendar", "date", "daypicker", "日历", "日期"],
      },
      {
        id: "atom-command-toolbar",
        group: "atoms-general",
        groupLabel: "原子组件 · 通用原语",
        title: "Command & Toolbar",
        subtitle: "命令面板与工具条",
        summary: "键盘直达检索面板 Command 与纯血 Base UI 键盘漫游 Toolbar",
        icon: "search",
        keywords: ["command", "toolbar", "cmdk", "命令", "工具栏"],
      },
    ],
  },
  {
    id: "atoms-form-settings",
    label: "原子组件 · 表单与设置",
    items: [
      {
        id: "atom-datepicker",
        group: "atoms-form-settings",
        groupLabel: "原子组件 · 表单与设置",
        title: "DatePicker",
        subtitle: "日期与区间选择器",
        summary: "基于 Popover + Calendar 的中文单日与区间选择器，内置快捷区间预设",
        icon: "calendar",
        keywords: ["datepicker", "daterangepicker", "date", "日期选择", "区间"],
      },
      {
        id: "atom-stepper",
        group: "atoms-form-settings",
        groupLabel: "原子组件 · 表单与设置",
        title: "Stepper",
        subtitle: "多步骤流程引导",
        summary: "水平与垂直步进条，支持已完成 / 当前 / 待处理状态与步进面板切换",
        icon: "list",
        keywords: ["stepper", "wizard", "onboarding", "步骤", "向导", "恢复"],
      },
      {
        id: "atom-settings-row",
        group: "atoms-form-settings",
        groupLabel: "原子组件 · 表单与设置",
        title: "SettingsRow & PropertyList",
        subtitle: "高密度设置与属性行",
        summary: "Apple / Linear 风格双列设置项与只读键值属性表，无缝嵌入 Frame 容器",
        icon: "sliders",
        keywords: ["settingsrow", "propertylist", "settings", "设置行", "属性列表"],
      },
      {
        id: "atom-filter-bar",
        group: "atoms-form-settings",
        groupLabel: "原子组件 · 表单与设置",
        title: "FilterBar",
        subtitle: "轻量多维筛选条",
        summary: "支持按维度弹层勾选、6px 可移除条件芯片与一键重置的工作区筛选条",
        icon: "filter",
        keywords: ["filterbar", "filter", "chips", "筛选条", "多维筛选"],
      },
      {
        id: "atom-secret-field",
        group: "atoms-form-settings",
        groupLabel: "原子组件 · 表单与设置",
        title: "SecretField & CopyField",
        subtitle: "脱敏密钥与复制条",
        summary: "默认脱敏掩码、一键显隐与一键复制反馈的 Vault 密钥与配对码原语",
        icon: "lock",
        keywords: ["secretfield", "copyfield", "vault", "token", "密钥", "配对码"],
      },
      {
        id: "atom-quota-meter",
        group: "atoms-form-settings",
        groupLabel: "原子组件 · 表单与设置",
        title: "QuotaMeter",
        subtitle: "多段配额与预算计量",
        summary: "支持多段占比、温和预警阈值与图例说明的本机存储与认知预算计量条",
        icon: "clock",
        keywords: ["quotameter", "quota", "storage", "budget", "配额", "预算", "存储"],
      },
    ],
  },
  {
    id: "atoms-navigation",
    label: "原子组件 · 导航与布局",
    items: [
      {
        id: "atom-sidebar",
        group: "atoms-navigation",
        groupLabel: "原子组件 · 导航与布局",
        title: "Sidebar",
        subtitle: "可收起主侧边栏",
        summary: "展开态 / 极细图标轨收起态、悬停 Tooltip、折叠空间子树与 ⌘B 快捷键",
        icon: "panel-left",
        keywords: ["sidebar", "nav", "rail", "collapse", "侧边栏", "导航", "图标轨"],
      },
      {
        id: "atom-right-inspector",
        group: "atoms-navigation",
        groupLabel: "原子组件 · 导航与布局",
        title: "RightInspector",
        subtitle: "Craft 级右侧检查器",
        summary: "纯文本无框 4 页签（插入 / 格式 / 样式 / 信息）、32px 纯白插入条与一键收起",
        icon: "panel-right",
        keywords: ["rightinspector", "inspector", "craft", "右侧边栏", "检查器"],
      },
      {
        id: "atom-resizable",
        group: "atoms-navigation",
        groupLabel: "原子组件 · 导航与布局",
        title: "ResizablePanels",
        subtitle: "可拖拽多栏布局",
        summary: "丝滑发丝拖拽手柄与键盘方向键微调的水平 / 垂直多栏容器",
        icon: "layers",
        keywords: ["resizable", "split", "panels", "分栏", "拖拽"],
      },
      {
        id: "atom-topbar",
        group: "atoms-navigation",
        groupLabel: "原子组件 · 导航与布局",
        title: "TopBar & PageHeader",
        subtitle: "48px 通栏与页面头",
        summary: "左侧面包屑、居中 ⌘K 快速打开检索条与建筑感编辑排版的页面头原语",
        icon: "monitor",
        keywords: ["topbar", "pageheader", "header", "顶栏", "通栏", "页头"],
      },
      {
        id: "atom-document-outline",
        group: "atoms-navigation",
        groupLabel: "原子组件 · 导航与布局",
        title: "DocumentOutline",
        subtitle: "Craft 左侧文档大纲",
        summary: "支持 H1–H3 缩进、子页节点与中性聚焦指示轨的左侧目录树原语",
        icon: "align-left",
        keywords: ["documentoutline", "toc", "outline", "大纲", "目录"],
      },
      {
        id: "atom-floating-dock",
        group: "atoms-navigation",
        groupLabel: "原子组件 · 导航与布局",
        title: "FloatingDock",
        subtitle: "多选批量操作浮条",
        summary: "选中条目后浮现的 40px 物理轻影批量动作栏，支持归档、移动与取消",
        icon: "layers",
        keywords: ["floatingdock", "dock", "batch", "selection", "批量操作", "浮条"],
      },
    ],
  },
  {
    id: "atoms-ai",
    label: "原子组件 · AI 原生",
    items: [
      {
        id: "atom-promptbar",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "PromptBar & Composer",
        subtitle: "对话指令输入栏",
        summary: "支持 @ 引用文档、/ 快捷指令、附件条与流式停止的双轨输入原语",
        icon: "send",
        keywords: ["promptbar", "composer", "promptinput", "输入框", "提问栏"],
      },
      {
        id: "atom-prompt-suggestion",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "PromptSuggestion",
        subtitle: "轻量灵感建议",
        summary: "无描边柔底提示条与 Craft 助手式无框关键字高亮建议列表",
        icon: "star",
        keywords: ["promptsuggestion", "suggestion", "建议", "提示词"],
      },
      {
        id: "atom-chat-container",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "ChatContainer & Scroll",
        subtitle: "吸底对话容器与回底钮",
        summary: "自动贴底跟随流式输出、上滑即停并浮现 ScrollButton 回底按钮",
        icon: "message-square",
        keywords: ["chatcontainer", "scrollbutton", "stick", "对话容器", "滚动"],
      },
      {
        id: "atom-message",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "Message",
        subtitle: "对话消息与动作条",
        summary: "用户柔底气泡、助手纯纸面正文、头像与底部复制 / 重试动作栏",
        icon: "message-square",
        keywords: ["message", "bubble", "turn", "消息", "气泡"],
      },
      {
        id: "atom-markdown",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "Markdown (Streamdown)",
        subtitle: "流式 CJK 富文本",
        summary: "专为流式生成优化的 CJK 断行、表格、引用与双色代码块排版",
        icon: "file-text",
        keywords: ["markdown", "streamdown", "cjk", "流式", "排版"],
      },
      {
        id: "atom-codeblock",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "CodeBlock (Shiki)",
        subtitle: "双色语法高亮代码块",
        summary: "单层发丝边 Shiki 语法高亮容器，内置语言标签与一键复制头部",
        icon: "code",
        keywords: ["codeblock", "shiki", "code", "代码块", "高亮"],
      },
      {
        id: "atom-cot",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "ChainOfThought",
        subtitle: "多步思维链",
        summary: "可逐条展开收起的步骤推理树，清晰呈现检索与判断过程",
        icon: "list",
        keywords: ["chainofthought", "cot", "thinking", "思维链"],
      },
      {
        id: "atom-reasoning",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "Reasoning",
        subtitle: "深度思考折叠块",
        summary: "流式思考时自动展开、完成后优雅收起的深度推理摘要面板",
        icon: "eye",
        keywords: ["reasoning", "thought", "深度思考", "推理"],
      },
      {
        id: "atom-steps",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "Steps",
        subtitle: "执行步骤清单",
        summary: "纵向指示线串联的工具调用与阶段检查步骤折叠块",
        icon: "list",
        keywords: ["steps", "progress", "步骤"],
      },
      {
        id: "atom-tool",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "Tool",
        subtitle: "静默工具调用轨迹",
        summary: "无框单行自然语言轨迹与左侧 1px 竖线展开详情，原始参数按需折叠",
        icon: "sliders",
        keywords: ["tool", "call", "mcp", "工具调用", "轨迹"],
      },
      {
        id: "atom-source",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "Source",
        subtitle: "本机引用来源轻标",
        summary: "零外网请求的 6px 紧凑文档来源标签，悬停展示原文摘要",
        icon: "link",
        keywords: ["source", "citation", "来源", "引用"],
      },
      {
        id: "atom-feedback-bar",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "FeedbackBar",
        subtitle: "质量反馈轻条",
        summary: "极轻赞/踩交互反馈栏，不打断阅读节奏",
        icon: "heart",
        keywords: ["feedback", "feedbackbar", "反馈", "评价"],
      },
      {
        id: "atom-loader",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "Loader & TextShimmer",
        subtitle: "流式加载与流光字",
        summary: "多形态克制加载器（流光字、跃动点、旋转环、波纹条）",
        icon: "refresh-cw",
        keywords: ["loader", "shimmer", "loading", "加载", "流光"],
      },
      {
        id: "atom-system-message",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "SystemMessage",
        subtitle: "对话系统提示条",
        summary: "嵌入对话流中的上下文整理、权限边界或异常恢复提示卡片",
        icon: "info",
        keywords: ["systemmessage", "system", "系统消息", "提示"],
      },
      {
        id: "atom-context-ring",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "ContextWindowRing",
        subtitle: "上下文容量环",
        summary: "紧凑环形 SVG 令牌占用指示器，支持正常 / 预警 / 临限三态提示",
        icon: "circle-dot",
        keywords: ["context", "ring", "token", "上下文", "容量"],
      },
      {
        id: "atom-approval-card",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "ApprovalCard",
        subtitle: "分级授权确认卡",
        summary: "限时原地改期授权与不可撤回外部动作锁定的核心治理原语",
        icon: "shield-check",
        keywords: ["approval", "approvalcard", "mandate", "授权", "确认卡"],
      },
      {
        id: "atom-honest-receipt",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "HonestReceipt & Report",
        subtitle: "诚实回执与成果汇报",
        summary: "清晰区分已提交与未完成动作的防重放回执，以及金字塔成果卡片",
        icon: "shield",
        keywords: ["receipt", "honestreceipt", "pyramid", "回执", "汇报"],
      },
      {
        id: "atom-live-activity",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "LiveActivityBar",
        subtitle: "底部实时运行条",
        summary: "执行中 / 等待确认 / 已完成三态底栏浮条与步骤抽屉",
        icon: "clock",
        keywords: ["liveactivity", "activity", "status", "运行条", "进度"],
      },
      {
        id: "atom-diff-preview",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "DiffPreview",
        subtitle: "修订对比与冲突合并",
        summary: "低饱和纸面对比原语，支持行内 / 双栏切换与单段采纳修改或保留原稿",
        icon: "code",
        keywords: ["diff", "diffpreview", "merge", "conflict", "对比", "冲突合并"],
      },
      {
        id: "atom-voice-recorder",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "VoiceRecorderBar",
        subtitle: "语音记录与实时转写",
        summary: "声波柱、等宽计时、暂停/继续/完成控制与下方轻量实时转写预览条",
        icon: "bell",
        keywords: ["voice", "recorder", "asr", "audio", "语音", "转写", "纪要"],
      },
      {
        id: "atom-artifact-card",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "ArtifactCard",
        subtitle: "对话内嵌产物直达卡",
        summary: "对标 Claude Artifacts 的物理实体产物卡，点击联动右侧草稿或文档视图",
        icon: "file-text",
        keywords: ["artifact", "artifactcard", "draft", "产物卡", "动态文档"],
      },
      {
        id: "atom-model-selector",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "ModelSelector",
        subtitle: "五执行器轻量路由菜单",
        summary: "面向 S2 本机 / Claude Code / Codex / Pi / ACP 的无框底栏执行器选择器",
        icon: "sliders",
        keywords: ["model", "modelselector", "executor", "router", "执行器", "模型选择"],
      },
    ],
  },
  {
    id: "atoms-advanced",
    label: "原子组件 · 高阶与文档",
    items: [
      {
        id: "atom-editor",
        group: "atoms-advanced",
        groupLabel: "原子组件 · 高阶与文档",
        title: "Editor (Tiptap v3)",
        subtitle: "无框纸面笔记编辑器",
        summary: "无固定工具栏、划选气泡条、/ 斜杠菜单与 Markdown 双向读写",
        icon: "book-open",
        keywords: ["editor", "tiptap", "markdown", "craft", "编辑器", "笔记"],
      },
      {
        id: "atom-collection-view",
        group: "atoms-advanced",
        groupLabel: "原子组件 · 高阶与文档",
        title: "CollectionView",
        subtitle: "Craft 结构化合集",
        summary: "多视图筛选页签、表格/画廊/看板三态切换、可折叠白卡分组表与行内新增",
        icon: "layers",
        keywords: ["collection", "collections", "craft", "table", "gallery", "kanban", "结构化合集", "合集"],
      },
      {
        id: "atom-datatable",
        group: "atoms-advanced",
        groupLabel: "原子组件 · 高阶与文档",
        title: "DataTable",
        subtitle: "可排序结构化数据表",
        summary: "基于 TanStack Table 的列排序、状态徽章与高密度文档清单表格",
        icon: "table-2",
        keywords: ["datatable", "tanstack", "sort", "数据表", "排序"],
      },
      {
        id: "atom-kanban",
        group: "atoms-advanced",
        groupLabel: "原子组件 · 高阶与文档",
        title: "Kanban",
        subtitle: "多列拖拽看板",
        summary: "支持跨列拖拽、列内重排与键盘无障碍移动的 Dice UI 看板",
        icon: "grid",
        keywords: ["kanban", "board", "dnd", "看板", "拖拽"],
      },
      {
        id: "atom-fileupload",
        group: "atoms-advanced",
        groupLabel: "原子组件 · 高阶与文档",
        title: "FileUpload",
        subtitle: "拖拽上传与附件清单",
        summary: "本地拖放区、文件元数据预览、数量限制与单项移除",
        icon: "upload",
        keywords: ["fileupload", "upload", "dropzone", "上传", "附件"],
      },
      {
        id: "atom-tags-input",
        group: "atoms-advanced",
        groupLabel: "原子组件 · 高阶与文档",
        title: "TagsInput",
        subtitle: "多标签键盘输入",
        summary: "回车即建、退格删除与防重校验的主题标签录入原语",
        icon: "tag",
        keywords: ["tags", "tagsinput", "chip", "标签"],
      },
      {
        id: "atom-mention",
        group: "atoms-advanced",
        groupLabel: "原子组件 · 高阶与文档",
        title: "Mention",
        subtitle: "@ 语义提及检索",
        summary: "输入 @ 实时筛选并嵌入空间、文档或协作者引用的输入框",
        icon: "file-text",
        keywords: ["mention", "@", "提及", "引用"],
      },
      {
        id: "atom-sortable",
        group: "atoms-advanced",
        groupLabel: "原子组件 · 高阶与文档",
        title: "Sortable",
        subtitle: "手柄拖拽重排列表",
        summary: "带拖拽手柄、键盘排序与微浮起反馈的清单排序原语",
        icon: "list",
        keywords: ["sortable", "reorder", "drag", "排序", "列表"],
      },
      {
        id: "atom-timeline",
        group: "atoms-advanced",
        groupLabel: "原子组件 · 高阶与文档",
        title: "Timeline",
        subtitle: "阶段进展时间轴",
        summary: "清晰呈现已完成、进行中与待处理节点的时间轴组件",
        icon: "clock",
        keywords: ["timeline", "history", "时间轴", "里程碑"],
      },
      {
        id: "atom-color-picker",
        group: "atoms-advanced",
        groupLabel: "原子组件 · 高阶与文档",
        title: "ColorPicker",
        subtitle: "空间色标拾色器",
        summary: "饱和度画板、色相/透明度滑块与 HEX/RGB/HSL 多格式同步",
        icon: "sun",
        keywords: ["colorpicker", "swatch", "palette", "拾色器", "选色"],
      },
      {
        id: "atom-virtual-list",
        group: "atoms-advanced",
        groupLabel: "原子组件 · 高阶与文档",
        title: "VirtualList & Scroller",
        subtitle: "虚拟长列表与渐隐滚动",
        summary: "万级记录流畅渲染的虚拟列表与边缘渐隐 Scroller 容器",
        icon: "layers",
        keywords: ["virtuallist", "scroller", "virtual", "虚拟列表", "长列表"],
      },
      {
        id: "atom-tree-view",
        group: "atoms-advanced",
        groupLabel: "原子组件 · 高阶与文档",
        title: "TreeView",
        subtitle: "空间与文件夹层级树",
        summary: "丝滑展开折叠、单中性高亮与悬停淡入新建子页动作的侧栏文件树",
        icon: "folder",
        keywords: ["treeview", "tree", "folder", "files", "目录树", "文件夹"],
      },
      {
        id: "atom-attachment-gallery",
        group: "atoms-advanced",
        groupLabel: "原子组件 · 高阶与文档",
        title: "AttachmentGallery",
        subtitle: "多模态附件网格与灯箱",
        summary: "图片 / PDF / 表格 / 音频四类原件画廊，支持点击预览灯箱与方向键切换",
        icon: "book-open",
        keywords: ["attachment", "gallery", "lightbox", "media", "附件", "画廊", "预览"],
      },
    ],
  },
  {
    id: "demos",
    label: "路线 A · 1:1 样板间",
    items: [
      {
        id: "demo-g1-chat",
        group: "demos",
        groupLabel: "路线 A · 1:1 样板间",
        title: "G1 · 主对话与内嵌签收",
        subtitle: "B1",
        summary: "ChatGPT/Codex × 路线 A：浮起用户气泡、无框工具轨迹、内嵌签收条、单行撤回回执与磨砂输入岛",
        icon: "message-square",
        keywords: ["g1", "b1", "chat", "slip", "receipt", "主对话", "内嵌签收"],
      },
      {
        id: "demo-g2-living-doc",
        group: "demos",
        groupLabel: "路线 A · 1:1 样板间",
        title: "G2 · 活文档共写与轻透检查器",
        subtitle: "A1 / C3 / B4",
        summary: "Craft/Notion × 路线 A：实色纸面、磨砂划选气泡条、手改保留块、双选合并条、决策队列与浮岛检查器",
        icon: "book-open",
        keywords: ["g2", "a1", "c3", "b4", "living doc", "inspector", "活文档", "共写", "检查器"],
      },
      {
        id: "demo-g3-docs-today",
        group: "demos",
        groupLabel: "路线 A · 1:1 样板间",
        title: "G3 · 水彩文档画廊与今日概览",
        subtitle: "A3 / C1",
        summary: "Craft/Things 3 × 路线 A：4 套水彩与等高线无框雕塑文档卡画廊 + 今日圆框待办与快捷提问胶囊",
        icon: "folder-open",
        keywords: ["g3", "a3", "c1", "docs", "gallery", "today", "水彩画廊", "今日概览"],
      },
      {
        id: "demo-g4-canvas-settings",
        group: "demos",
        groupLabel: "路线 A · 1:1 样板间",
        title: "G4 · 无边画布 & 模型密钥/记忆",
        subtitle: "B3 / B2 / C2",
        summary: "无边点阵画布活卡片（预算测算器/茶室清单）与极简 2 栏设置（Anthropic/OpenAI/Gemini 密钥卡 + 纯行记忆）",
        icon: "layers",
        keywords: ["g4", "b3", "b2", "c2", "canvas", "settings", "memory", "无边画布", "模型密钥", "记忆"],
      },
      {
        id: "demo-g5-mobile-thumb",
        group: "demos",
        groupLabel: "路线 A · 1:1 样板间",
        title: "G5 · 折叠屏/手机底置拇指坞",
        subtitle: "C6",
        summary: "700×1120 折叠屏与 390×844 手机实机沙盒：顶部清爽空间切换 + 底部双层磨砂拇指横栏现场切换四景",
        icon: "smartphone",
        keywords: ["g5", "c6", "mobile", "foldable", "thumb dock", "折叠屏", "手机", "底部拇指横栏"],
      },
      {
        id: "demo-workbench",
        group: "demos",
        groupLabel: "路线 A · 1:1 样板间",
        title: "经典装配 · 三栏主工作台",
        summary: "可收起 Sidebar + 静默对话流、ArtifactCard & ModelSelector + 上下文面板",
        icon: "monitor",
        keywords: ["demo", "workbench", "workspace", "主工作台", "完整装配"],
      },
      {
        id: "demo-craft-doc",
        group: "demos",
        groupLabel: "路线 A · 1:1 样板间",
        title: "经典装配 · Tiptap 纸面编辑器",
        summary: "左侧可展开 DocumentOutline + Tiptap 实时富文本纸面 + 右侧检查器",
        icon: "file-text",
        keywords: ["demo", "craft", "doc", "inspector", "纸面文档", "检查器"],
      },
    ],
  },
];

export const STUDIO_ALL_ITEMS: readonly StudioNavItem[] = STUDIO_NAV_GROUPS.flatMap((g) => g.items);

export function findNavItem(id: StudioRouteId): StudioNavItem {
  return STUDIO_ALL_ITEMS.find((item) => item.id === id) ?? STUDIO_ALL_ITEMS[0]!;
}
