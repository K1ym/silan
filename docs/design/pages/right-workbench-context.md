# Silan 页面与工作台规范 · 上下文浮窗与右侧多内容工作台（Context Window & Right Workbench）

[页面规范总纲](README.md) · [主窗口三栏与底栏实况联动](main-workbench.md) · [设计系统](../DESIGN_SYSTEM.md) · [共写交接与托付控制](../patterns/coauthor-delegation.md) · [离页接续与跨设备中继](../patterns/detached-cross-device.md) · [诚实回执与审批卡](../ai/receipts-approval-live.md) · [浮层、导航与列表](../components/overlays-navigation.md) · [颜色](../foundations/color.md) · [形状与层次](../foundations/shape-elevation.md) · [文案与语气](../foundations/voice-copy.md)

> **本册范围（2026-12-25 Lev 已锁定 `#S1–#S4 = A / A / A / A` + Meta Muse 轻盈融合）**：**① 中栏顶栏 Context Window 协作与上下文浮窗（对标 2026 Codex / T3 Code + Meta Muse 官方源图标任务与服务记录，去开发黑话、零模型运行费用）** · **② Craft 3.7.4 风格冷润右侧多内容工作台（纯文字 `plain` 多页签 + MRU 回退 + 5 类一等公民内容容器 + `@container (max-width: 460px)` 窄宽自适护底）**。  
> 严格锁定三项视觉与安全铁律：① **95 / 4 / 1 单焦点纪律**（浮窗「收回权限」用中性/柔和琥珀纯字、右栏页脚「查看历史」用次级中性字，绝不抢唯一霁青蓝焦点）；② **暗态浏览器外部网页提示条**锁定 `#26282D` + `0.5px` `--color-border-hairline` + 柔和琥珀图标/字（零橙底块）；③ **本地优先与四分控制不妥协**（不引全局权限大开关，全线对齐 `87db37b` 真源 Token）。

---

## 1. Context Window 协作与上下文浮窗（Codex / T3 Code + Muse 源标对标）

### 1.1 定位与「严格 2 枚顶栏控件」定位关系

中栏 `48px` 顶栏右上角始终仅留 2 枚轻控件，Context Window 触发钮位列左一（紧邻右侧工作台开关 `PanelRight`）。它将协作成员、活跃智能体、当前上下文与记忆延续、以及当前生效的目录权限与已连服务/任务源标统一收束在一枚静息零打扰、点击即展开的 **Level 3 纯实底轻浮窗**内（已锁定 `#C3 = A` **无小三角箭头**、**零 `backdrop-filter: blur()`**）。

### 1.2 触发钮双态（已锁定 `#S3 = A`）

| 视觉状态 | 已锁定形态（`#S3 = A` · 2026-12-25 定稿） | 已退役历史备选（`#S3 = B`） | 无障碍与交互规则 |
| :--- | :--- | :--- | :--- |
| **常态（`< 80%`）** | `28×28px` 透明轻钮，内嵌 **`16×16px` 单色细进度圆环**（底轨 `--color-border-strong` `1.65px`，已用弧 `--color-accent-solid` `1.85px`）；无常驻数字，悬停 Tooltip 读出 `当前上下文 38% · 查看协作与权限` | ~~常驻 `15px` 圆环 + `38%` 轻数字~~（退役，仅作原型历史对照） | `aria-haspopup="dialog"`、`aria-expanded`、`aria-label="当前上下文 38%，打开协作与权限浮窗"`；移动端热区 `≥ 44×44px` |
| **高占比警戒（`≥ 80%`）** | 圆环弧段温和切入 `--color-warning-solid` 并在右侧自动浮现轻数字 `84%`（`--color-warning-text` `tabular-nums`），提醒按需整理并延续至新对话 | 同左 | 绝不使用刺眼红底闪烁或强制弹窗打断打字 |
| **展开激活态** | 按钮底面轻切 `--color-fill-active`，浮窗锚定于触发钮下方 `6px`、右缘与触发钮精准齐平 | 同左 | `Esc` 或点击外部关闭并 100% 归还焦点至触发钮；`< 600px` 移动端自动降级为底抽屉（`#C4 = A`） |

### 1.3 四块个人向浮窗解剖（含官方源图标 · 零模型运行费用 · 严守 95/4/1）

```
╭──────────────────────────────────────────────────────────────╮ ← width: 326px, R12, pad: 14px 16px
│ 当前协作的人                                            2 人 │   Level 3 bg-elevated (#FFF / #26282D)
│  (我) 店主（本机）                                空间所有者 │   --shadow-lg + 暗态单源 0.5px 顶高光
│  (林) 林溪 ●                                共享协作者 · 共写 │   零 backdrop-filter · 零小三角箭头
│  仅共享约定交付物，你的私人进货底价与个人记忆默认隔离。      │
│ ──────────────────────────────────────────────────────────── │ ← 0.5px --color-border-hairline
│ 正在协作的智能体                                1 活跃 · 1 待命 │
│  ● Silan  原生主智能体                                处理中 │ ← 6px 霁青蓝运行点（零运维黑话）
│  • 核价协作者  本机目录只读核对                         待命 │
│ ──────────────────────────────────────────────────────────── │
│ 当前对话上下文                                      38% 已用 │ ← ≥80% 转琥珀 --color-warning-text
│ ━━━━━━━━━━━─────────────────────────────                     │ ← 5px 圆角细轨，单色非彩虹条
│ 已承接 3 份进货单与 2 条长期约定 · 尚未触发压缩              │   （≥80% 附轻操作：整理并开新对话）
│ ──────────────────────────────────────────────────────────── │
│ 当前生效权限范围与关联任务                      持续托付 · 1 项 │
│ ┌──────────────────────────────────────────────────────────┐ │ ← bg-subtle, R8, 0.5px hairline
│ │ 📁 花店进货单                       7 天内 · 至 1 月 1 日 │ │   时效纯字（零红绿灯胶囊）
│ │ 仅整理此目录，不含外发或付款               查看  收回权限 │ │ ←「收回权限」用中性/柔和琥珀纯字
│ └──────────────────────────────────────────────────────────┘ │   （严禁染霁青蓝抢唯一主焦点！）
│  近期触达记录（官方源标 · 缺失静默隐去）：                    │ ← 吸收 Muse 清晰源标任务记录
│  [M] 核对青禾花艺报价回复 · Gmail 仅只读                14:12 │   16px 真实缓存源标，无源标自然左齐
│  [📄] 更新「花材进货核价单」第 5 版 · 本机笔记           14:18 │
╰──────────────────────────────────────────────────────────────╯
```

| 浮窗区块 | 面向普通用户的精确信息内容 | 视觉与 95 / 4 / 1 防漂移纪律 |
| :--- | :--- | :--- |
| **区块 1 · 当前协作的人** | 列出本机所有者与共享空间内实时/受邀协作者（如 `店主（本机）`、`林溪 · 共享协作者 · 可共写`），用一句静灰副文写清**可见范围边界**（`仅共享约定交付物，私人底价与个人记忆默认隔离`，对齐 `J3.4`） | `20×20px` 极克制单色字首圆标（无花哨彩虹头像），在线仅以 `6px` 静默绿点轻标 |
| **区块 2 · 正在协作的智能体 / 执行器** | 清晰列出当前参与本线程的原生智能体（`Silan`）及按需挂载的具名协作者（如 `核价协作者`）及其当前五态与职责范围（如 `本机目录只读核对`） | **彻底屏蔽底层执行器与技术字段**（不暴露 `Pi` / `S2` / `worker_id` / 模型运行费用）；`处理中` 使用克制文字，绝不堆叠彩底胶囊 |
| **区块 3 · 实时上下文用量与延续记忆** | 右置 `tabular-nums` 百分比（`38% 已用`）+ 单条 `5px` 细圆角进度轨（常态单色 `--color-accent-solid`，`≥ 80%` 转 `--color-warning-solid`）+ 一句日常人话概览（支线独立上下文、自动延续个人长期记忆；高占比提供中性轻入口 `整理并开启新对话`） | **严禁**照搬开发工具 7 色彩虹分段条制造认知噪音与花哨感；保持单色澄澈直观 |
| **区块 4 · 生效权限范围与带官方源图标的触达记录** | ① 收于 `--color-bg-subtle` + `R8` + `0.5px` 发丝框内：展示每个生效的 `WorkspaceGrant` 目录名、显式到期/直到撤销纯字说明与排除项，提供 `查看` 与 **`收回权限`**（点击唤起模式 2 `C3RevokeConfirmationCard`，绝不妥协为全局一刀切总开关）；<br>② **官方源图标近期触达/关联服务行（吸收 Meta Muse 任务记录可读性）**：简明列出本线程最近触达的外部服务或本地文档（如 `Gmail · 仅只读`、`本机动态笔记`），前置 **`16×16px` 真实缓存官方源图标**（遵循 `ai/README.md` §2.2：**零写死服务表、缺失或加载失败直接静默返回 `null`，相邻文字自然左齐、零空框与破图占位**） | **单焦点收口铁律（承接 `#P2 = A`）**：`查看` 用 `--color-text-secondary`，**`收回权限` 必须使用次级中性文字 `--color-text-secondary` 或柔和琥珀文字 `--color-warning-text`**，**严禁染 `--color-accent-text` / `--color-accent-solid` 霁青蓝**与中栏激活审批卡抢焦点；无持续权限时安静显示 `当前仅按次确认，未开启目录持续权限` |

---

## 2. Craft 3.7.4 风格右侧多内容工作台（5 类一等公民容器）

右侧工作台对标 **2026-12 最新版 Craft 3.7.4** 的轻盈文档框架与留白秩序，**100% 锁定冷润矿物中性纸面（亮 `#FFFFFF` / 暗 `#17181B`），严禁引入 Craft 营销图中的暖米/节日暖棕壁纸**。默认宽 `400px`（左缘可拖拽调宽 `340–640px`，受中栏 `≥ 520px` 护底约束），容器本体声明 **`container-type: inline-size; container-name: right-workbench;`** 以支持精准窄宽自适。

### 2.1 Craft 纯文字 `plain` 多页签顶栏契约（`48px` 高 · 已锁定 `#S2 = A`）

```
┌─────────────────────────────────────────────────────────────────────────┐ ← 48px（与左/中栏精确齐平）
│  📄 核价单 ×   ⊞ 比价矩阵   📁 文件   🌐 浏览器   ● 实况      +  ···  ◫ │
│  ━━━━━━━━━━                                                             │ ← 2px 墨黑/珠白底部游标
└─────────────────────────────────────────────────────────────────────────┘
```

- **彻底去重型浏览器铬框**：复用阶段 2 `Tabs` `variant="plain"`——零灰底选项卡槽、零梯形边框；激活页签 `13px / 600` `--color-text-primary` + 底部 `2px` 墨黑（亮 `#141619`）/ 珠白（暗 `#F2F3F6`）游标（伪元素预占 `600` 宽度防切签横跳）；未选页签 `13px / 400` `--color-text-tertiary`，内容切换严格 **`0ms`**。
- **已锁定自由多页签动态并存 + MRU 关闭回退（`#S2 = A`）**：
  - 每个页签前置 `13px` 轻量类型图标（实况运行态切为 `6px` 霁青蓝运行点）区分 5 类内容，直接展示真实内容名（如 `核价单`、`比价矩阵`、`青禾花艺`）；
  - 未激活页签隐藏关闭 `×` 不占空（仅激活页签或悬停时呈现 `14×14px` `×`），确保 `400px` 宽下多枚页签完整可读零裁切，激活页签自动平滑滚入可视区；
  - 顶栏右侧固定 `+`（同心 `R12 − 6 = R6` 轻菜单新建笔记/打开文件/新开网页）、溢出 `···`（按需显现）与 `PanelRightClose`（收起右栏）；
  - **MRU 关闭焦点回退**：关闭当前页签优先回到上一次查看的页签；关闭最后一枚页签自动收起右栏并将焦点归还中栏 `PanelRight` 钮。*(注：原 `#S2 = B` 固定 5 槽方案已退役，原型仅保留历史对照。)*

### 2.2 五类一等公民内容容器精确规范

全部 5 类内容在右侧 `48px` 顶栏之下共享 `16–20px` 水平内距呼吸，严格领域中立、面向所有个人用户：

#### ① 页面 / 动态笔记（Pages & Dynamic Notes · 含 `@container` 窄宽护底）
- **定位**：人机共用同一份原件的核心落点（承接 `J1` / `J2` / `J3` 与模式 1）。
- **结构与材质**：
  - 顶行复用 `patterns/NoteCoAuthorHeader`（标题 `17–20px / 600` + `第 N 版` 无框柔底微标 + 右侧极轻 `正文 · 历史` 切换）；
  - 当用户刚手改保存但 Silan 尚未重读时，展示冷静 `--color-bg-subtle` 手改交接条（`✎ 你刚保存第 5 版 · Silan 尚未重读` + 中性高对比 `按最新版继续`），**绝不凭本地草稿假称已重读**；
  - 正文直落 `--color-bg-canvas`（`14.5–15px / 23–24px`，**绝对零蓝竖线、零底块归属标示**）；
  - 内嵌可运行 `SurfaceSpec` 块抬升至 **Level 1 `--color-bg-elevated`**（亮 `#FFFFFF` + `--shadow-sm`；暗 `#26282D` + 单源 `0.5px` `--color-border-specular` 顶高光），明示 `离线可用` 与 `✓ 模块完好`，编辑正文保存后相邻模块 100% 零降级；
  - **`409 revision_conflict` 与 `@container (max-width: 460px)` 窄宽自动单列堆叠规则**：发生并发冲突时按已锁定 `#P1 = A` 在冲突段落原位展开 `ThreeWayConflictPanel`。当右侧工作台宽 `> 460px`（如用户拖宽至 `480–640px` 专注对照）时呈双栏左右对照；**当右侧工作台宽度 `≤ 460px`（含默认 `400px` 与用户拖窄至 `340px` 窄态）或移动端 `< 600px` 时，由 `@container right-workbench (max-width: 460px)` 自动切为清晰的单列上下堆叠**，彻底杜绝窄右栏下双栏文字每行仅剩 6–8 字的拥挤折行，且绝不要求刷新页面覆盖手改；
  - 底部协作者信息条右侧 **`查看历史` 锁定使用次级中性文字 `--color-text-secondary`**（悬停升 `--color-text-primary`），严守 95 / 4 / 1 单焦点收口，绝不染霁青蓝。

#### ② 成果 / Artifacts（含 Intelligence UI 展示槽）
- **定位**：承接结构化方案、可调口径比价矩阵、核价单、决策权重表与可演化个人工具（对应 `ai/stream-tools-prompt.md` 的 **Intelligence UI** 专项升级槽）。
- **结构与材质**：顶部成果标题 + 中性 `secondary` 轻动作（`写回笔记` / `导出`）；可交互口径切换轻胶囊（`--color-fill-active` vs `--color-bg-subtle`，零彩虹药丸）；核心数据矩阵装入 **Level 1 洁净发丝卡**（表头 `--color-table-header-bg`，仅水平 `0.5px` 发丝分隔，数值列 `tabular-nums` 右对齐，最优点仅以极轻纯文字 `--color-accent-text` 轻标）；底部保留可跳转的出处依据行。

#### ③ 文件（Files）
- **定位**：呈现当前空间挂载目录的轻量树与即点即看只读预览，让人无需离开主窗口核对原附件（承接 `J1` / `J2` / `J3`）。
- **结构与材质**：顶行展示挂载目录名、文件数与托付期限纯字（未托付显 `仅只读查看`）；列表行复用 `ListRow`（`34px` 高、触控 `44px`、`tabular-nums` 大小/版本）；**严格遵守 `AiSourceIcon` 零写死、缺失静默隐去硬红线**——有真实缓存类型/源图标时呈 `16×16px` 槽位，缺失或加载失败直接返回 `null` 静默隐去，文件名自然左齐零空框；底部配 `--color-bg-subtle` 只读快速预览卡与中性 `在访达中打开` 轻入口。

#### ④ 浏览器（Browser）
- **定位**：承接智能体或用户打开的实时网页只读预览与一键人工接管视图。
- **结构与材质**：极简 `30px` 地址栏（`--color-bg-subtle` + `R8` + `0.5px` 发丝环）+ 右侧中性 `secondary` **`接管`** 钮；**外部网页污点安全提示条（`taint: external_untrusted` · 暗态克制收口）**：冷静陈述 `外部网页内容 · 仅作参考读取，发单或改文件前仍会请你确认`——亮态采用 `--color-bg-subtle`（`#F7F8FA`）+ `0.5px` `--color-border-hairline` + `--color-warning-text`（`#8C5000`），**暗态严格锁定 `--color-bg-elevated`（`#26282D`）+ `0.5px` `--color-border-hairline`（`rgba(242, 243, 246, 0.055)`）+ 柔和琥珀图标与文字（`--color-warning-text` `#F0B454`），严禁使用高饱和橙/棕实底块**。

#### ⑤ 实况电脑 / 终端（Live Computer View & Terminal · 已锁定 `#S4 = A`）
- **定位**：直接承接从底部 `LiveActivityBar` 点击 `↗ 停靠右侧` 放大过来的 Manus 2.0 实况运行视图，兼顾所有个人用户可读性与专业用户按需排障深度。
- **结构与材质（已锁定 `#S4 = A`）**：
  - 顶行左侧呈 `6px` 霁青蓝运行点 + 自然设备归属与任务标题（如 `Silan 正在处理 · 本机工作区` 或 `正在「家用电脑」上处理`，零 IP/端口/WSS 黑话）；右侧置同心轻分段切换 **`步骤实况 | 原始终端`**（`R8 − 2 = R6`）；
  - **默认层（`步骤实况`）**：Level 1 可视化操作画面预览卡 + `prompt-kit` 节点轴心 `0.5px` 竖导轨（支持 `16px` 真实官方源图标、缺失静默隐去 `null`），**严禁默认将普通用户扔进黑框命令行**；
  - **按需层（`原始终端`）**：默认在底端收折为单行静灰折叠条（`>_ 按需展开原始终端记录（默认收起，不打扰阅读） ⌄`），用户手动切到 `原始终端` 或点开折叠条时再以洁净 `--font-mono` 只读呈现（原 `#S4 = B` 默认上下双分屏已退役，仅在原型保留历史对照）；
  - 底栏操作条左置 **`↙ 放回底栏`**，右置 **`接管控制`**（`secondary sm`）与 **`暂停任务`**（`primary sm`，`0ms` 即时急停），全程零模型运行费用。

---

## 3. 页面装配纯 Props / 视图模型概念契约（供 `FE-W2` 参考）

`application` 层（`apps/web/src/workbench/`）通过下述精简视图模型驱动整页装配，严禁把网络客户端、Store 引用或权限裁决塞入 `@silan/ui`：

```ts
export type PrimaryNavTabId = "chat" | "feed" | "memory" | "tasks" | "spaces";
export type RightWorkbenchTabKind = "note" | "artifact" | "files" | "browser" | "live_view";

export interface RightWorkbenchTabItem {
  readonly id: string;
  readonly kind: RightWorkbenchTabKind;
  readonly title: string;
  readonly dirty?: boolean;
  readonly liveActive?: boolean;
  readonly closable?: boolean;
}

export interface ContextWindowSnapshot {
  readonly humans: ReadonlyArray<{
    readonly id: string;
    readonly displayName: string;
    readonly roleLabel: string;
    readonly online?: boolean;
  }>;
  readonly isolationBoundaryNote: string;
  readonly agents: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly roleSummary: string;
    readonly status: "thinking" | "working" | "waiting" | "idle";
  }>;
  readonly usagePercent: number;       // 0..100, ≥80 自动切琥珀并显数字 (#S3 = A)
  readonly memorySummary: string;      // 日常人话，严禁透出底层 prompt/MCP 拆解黑话与模型费用
  readonly activeGrants: ReadonlyArray<{
    readonly grantId: string;
    readonly scopeName: string;
    readonly termLabel: string;        // 显式到期或「持续有效 · 直到你撤销」
    readonly exclusionNote: string;
  }>;
  readonly recentSourceTouches: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly timeLabel: string;
    readonly sourceIcon?: AiSourceIconSpec; // 零写死，缺失或加载失败静默隐去 null
  }>;
}

export interface MainWorkbenchShellState {
  readonly activePrimaryTab: PrimaryNavTabId; // 桌面 48px 图标轨与移动底部 5-Tab 100% 同构
  readonly leftListOpen: boolean;             // 216px 轻列表栏开关（桌面 48px 轨始终保留）
  readonly activeThreadKind: "main_inbox" | "sidechat" | "space_thread";
  readonly rightWorkbenchOpen: boolean;       // #S1 = A 静息默认 false
  readonly rightWorkbenchWidthPx: number;     // 340..640（≤460px @container 切 409 单列）
  readonly rightTabs: readonly RightWorkbenchTabItem[];
  readonly activeRightTabId: string | null;
  readonly rightTabMruOrder: readonly string[]; // #S2 = A 关闭按 MRU 回退
  readonly liveDockMode: "collapsed" | "inline_expanded" | "docked_right";
  readonly liveViewLayer: "visual_steps" | "raw_terminal"; // #S4 = A 默认 visual_steps
  readonly contextPopoverOpen: boolean;
}
```

---

## 4. 视觉与交互终检清单（定稿验收红线）

1. **底栏极致减法**：静息 `PromptBar` 是否已收简为单行极轻胶囊（`+   继续告诉 Silan……   🎙 / 发送`），常驻三连下拉已彻底移入 `+` Level 3 纯实底轻浮层，且与 `LiveActivityBar` 保持单一连续 `R20` 外壳零双尖耳？
2. **双端同构导航**：桌面最左 `48px` 极细 5-Tab 图标轨（对话 / 动态回执 / 灵感记忆 / 待办托付 / 空间与协作者）+ `216px` 轻列表栏（主对话 + 已连通道 + 支线与空间）是否与移动端 `390px` 底部悬浮 5-Tab 胶囊 100% 一一对应，且移动端热区全部 `≥ 44×44px`、零假毛玻璃？
3. **双密度自然呼吸与护城河**：轻问轻答是否清爽无重卡片冗余，深度任务是否完整承接无框思考链、两行诚实回执、唯一霁青蓝 6 档原位改期确认卡与 Manus 停靠右侧，且绝无 Muse 式全局权限大开关？
4. **窄宽容器与三项收口**：右侧工作台是否配置 `@container (max-width: 460px)` 保护 `340–400px` 下 `409` 冲突自动单列堆叠？浮窗「收回权限」（中性/柔和琥珀）与右栏「查看历史」（次级中性）是否严守 95/4/1 单焦点？暗态浏览器外部网页提示条是否锁定 `#26282D` + `0.5px` 发丝边 + 柔和琥珀零橙块？官方源图标缺失是否静默返回 `null` 零空框？
5. **`AAAA` 锁定与门禁洁净**：三份规范是否已明确锁定 `#S1–#S4 = A / A / A / A` + Meta Muse 融合，且 `verify-prototype.mjs` + `documentation` / `brand-boundary` / `design-system` 全部绿灯？
