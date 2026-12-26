import type { IconName } from "@silan/ui/components";

export type StudioGroupId =
  | "overview"
  | "foundation"
  | "atoms-general"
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

export type NavigationAtomRouteId =
  | "atom-sidebar"
  | "atom-right-inspector"
  | "atom-resizable";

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
  | "atom-live-activity";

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
  | "atom-virtual-list";

export type ComposedDemoRouteId =
  | "demo-workbench"
  | "demo-craft-doc"
  | "demo-today-collections"
  | "demo-governance-collab";

export type FoundationRouteId =
  | "foundation-colors"
  | "foundation-typography"
  | "foundation-elevation"
  | "foundation-motion";

export type StudioRouteId =
  | "overview"
  | FoundationRouteId
  | GeneralAtomRouteId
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
    label: "概览",
    items: [
      {
        id: "overview",
        group: "overview",
        groupLabel: "概览",
        title: "设计系统总览",
        summary: "冷润纸面美学、6 套旗舰主题色实时切换、54 枚原子组件与 4 套高保真组合场景",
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
        title: "色彩与主题色实验室",
        summary: "6 套 2026 旗舰候选主题色同屏对比、12 阶矿物中性色与明暗双态语义变量",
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
    id: "atoms-navigation",
    label: "原子组件 · 导航与侧栏",
    items: [
      {
        id: "atom-sidebar",
        group: "atoms-navigation",
        groupLabel: "原子组件 · 导航与侧栏",
        title: "Sidebar",
        subtitle: "可收起主侧边栏",
        summary: "展开态 / 极细图标轨收起态、悬停 Tooltip、折叠空间子树与 ⌘B 快捷键",
        icon: "panel-left",
        keywords: ["sidebar", "nav", "rail", "collapse", "侧边栏", "导航", "图标轨"],
      },
      {
        id: "atom-right-inspector",
        group: "atoms-navigation",
        groupLabel: "原子组件 · 导航与侧栏",
        title: "RightInspector",
        subtitle: "Craft 级右侧检查器",
        summary: "纯文本无框 4 页签（插入 / 格式 / 样式 / 信息）、纯白插入胶囊与一键收起",
        icon: "panel-right",
        keywords: ["rightinspector", "inspector", "craft", "右侧边栏", "检查器"],
      },
      {
        id: "atom-resizable",
        group: "atoms-navigation",
        groupLabel: "原子组件 · 导航与侧栏",
        title: "ResizablePanels",
        subtitle: "可拖拽多栏布局",
        summary: "丝滑发丝拖拽手柄与键盘方向键微调的水平 / 垂直多栏容器",
        icon: "layers",
        keywords: ["resizable", "split", "panels", "分栏", "拖拽"],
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
        subtitle: "灵感提示胶囊",
        summary: "空白页冷启动建议胶囊与关键字匹配高亮列表模式",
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
        subtitle: "工具调用检视卡",
        summary: "中文化状态标识与结构化输入输出参数展开视图",
        icon: "sliders",
        keywords: ["tool", "call", "mcp", "工具调用"],
      },
      {
        id: "atom-source",
        group: "atoms-ai",
        groupLabel: "原子组件 · AI 原生",
        title: "Source",
        subtitle: "本机引用来源胶囊",
        summary: "零外网请求的本地文档与网页来源芯片，悬停展示原文摘要",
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
        summary: "执行中 / 等待确认 / 已完成三态底栏胶囊与步骤抽屉",
        icon: "clock",
        keywords: ["liveactivity", "activity", "status", "运行条", "进度"],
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
    ],
  },
  {
    id: "demos",
    label: "组合场景 Demo",
    items: [
      {
        id: "demo-workbench",
        group: "demos",
        groupLabel: "组合场景 Demo",
        title: "主工作台完整装配",
        summary: "可收起 Sidebar + 静默对话流 & PromptBar + 对话上下文与产物面板",
        icon: "monitor",
        keywords: ["demo", "workbench", "workspace", "主工作台", "完整装配"],
      },
      {
        id: "demo-craft-doc",
        group: "demos",
        groupLabel: "组合场景 Demo",
        title: "Craft 纸面文档 + 检查器",
        summary: "纯白圆角纸面、右侧 4 页签检查器与零遮挡无缝切换助手模式",
        icon: "book-open",
        keywords: ["demo", "craft", "doc", "inspector", "纸面文档", "检查器", "助手"],
      },
      {
        id: "demo-today-collections",
        group: "demos",
        groupLabel: "组合场景 Demo",
        title: "今日日程与结构化合集",
        summary: "Craft 风格 Today 随笔与多视图可折叠结构化合集（表格 / 画廊 / 看板）",
        icon: "calendar",
        keywords: ["demo", "today", "daily", "collections", "今日日程", "合集"],
      },
      {
        id: "demo-governance-collab",
        group: "demos",
        groupLabel: "组合场景 Demo",
        title: "授权审批与跨设备协作",
        summary: "限时授权确认、诚实回执、跨设备远程执行与版本冲突接管全流程",
        icon: "shield-check",
        keywords: ["demo", "governance", "approval", "crossdevice", "授权", "跨设备"],
      },
    ],
  },
];

export const STUDIO_ALL_ITEMS: readonly StudioNavItem[] = STUDIO_NAV_GROUPS.flatMap((g) => g.items);

export function findNavItem(id: StudioRouteId): StudioNavItem {
  return STUDIO_ALL_ITEMS.find((item) => item.id === id) ?? STUDIO_ALL_ITEMS[0]!;
}
