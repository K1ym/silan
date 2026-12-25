# Silan 交互模式规范 · 离页接续与跨设备中继（Detached & Cross-Device）

[模式总纲](README.md) · [共写交接与托付控制](coauthor-delegation.md) · [智能体组件总纲](../ai/README.md) · [诚实回执与审批卡](../ai/receipts-approval-live.md) · [操作与输入](../components/actions-inputs.md) · [浮层、导航与列表](../components/overlays-navigation.md) · [颜色](../foundations/color.md) · [形状与层次](../foundations/shape-elevation.md) · [动效](../foundations/motion.md) · [文案与语气](../foundations/voice-copy.md)

> **本册范围（模式 3–4 · 2026-12-25 Lev 已锁定 `#P3 = A / #P4 = A`，备选 B 已退役/历史对照，不采用）**：**模式 3 · 离页继续、多入口单一决定与右侧接续预留**（`DetachedContinuationPattern`） · **模式 4 · 跨设备接续、轻待命中继与单设备撤权**（`CrossDeviceRelayPattern`）。  
> 严格遵守 `patterns` 纯组合边界（零 WS/SSE 订阅、零重连定时器、零路由/Store），**严禁在本阶段拼装完整三栏主窗口原型**（整页留待阶段 5），面向普通个人用户彻底消除网络与运维黑话。

---

## 1. 模式 3 · 离页继续、多入口单一决定与右侧接续预留

### 1.1 定位、2026 对标与核心契约映射
直接承接后端冻结契约 **`C-1`**（[`v056-reconcile.ts`](../../../packages/contracts/src/v056-reconcile.ts) 规则 `R4_SINGLE_DECISION_PER_FIBER`、`R5_CONFLICT_409_ROUTING`、`R6_DISCONNECT_DETACH_ONLY`）与 **`C-2`**（[`v056-detached-outbox.ts`](../../../packages/contracts/src/v056-detached-outbox.ts) 离页运行状态与 Outbox `immediate_approval` `0ms` 直通），对标 **Manus 2.0（`28/29/30`）**、**Raycast v2.18 Agents 多入口同步**、**Codex 2026-12 静默重连提示** 与 **Linear Oct 2026 顶栏轻展开图标**：
- **观察断开 ≠ 停止任务**：切页、刷新或网络断连只标记观察连接断开，**绝不调用 `/stop`、绝不误报任务已停、绝不弹出红色恐慌大框**；
- **多入口单一决定（`0ms` 同步锁）**：对话内审批卡、等宽一体 `LiveActivityBar` 与侧栏任务行共享同一 `suspendedFiberId`；任一入口点击瞬间全入口 `0ms` 同步锁定为 `in_flight`，另一标签页或设备并发触发 `409 already_settled` 时冷静收敛为「已在刚才完成，无需重复操作」；
- **等宽一体实时面板 + 预留右侧停靠轻接口**：严格延续阶段 3 已锁定的 `100%` 等宽一体 `LiveActivityBar` + `PromptBar` 无缝咬合构造，同时以克制中性的 `停靠右侧` 轻接口为阶段 5 主窗口右侧成果区停靠预留承接能力（**仅局部模式示意，不画三栏整页**）。

### 1.2 四部件协作解剖

```
① ObserverDetachedBanner（断连 / 切页观察断开温和条 · R6）
╭────────────────────────────────────────────────────────────────────────────╮ ← bg-subtle, R12, 0.5px hairline
│ ⊘ 暂时断开连接 · 后台整理仍在继续                       ● 重连中 [立即重连] │ ← 零红框、零旋转圈、绝无「已停止」
│   切页、刷新或网络波动不会中止本机任务，恢复连接后自动接回进展。           │
╰────────────────────────────────────────────────────────────────────────────╯

② MultiEntryDecisionSyncGroup（同一 suspendedFiberId 多入口 0ms 同步锁 + 409 已决收敛 · R4/R5）
┌─────────────────────────────────────────┐  ┌───────────────────────────────┐
│ 入口 A · 对话内确认卡          0ms 锁态 │  │ 入口 B · 侧栏任务项   同源联动│
│ 允许 Silan 更新「客厅预算表」与 2 份附表│  │ ┌───────────────────────────┐ │
│                  [取消] [● 提交决定中]  │  │ │ ● 客厅装修报价核对 [处理中]│ │ ← 立即摘除「等待确认」标
│                  ↑ 锁宽防跳、焦点不丢   │  │ └───────────────────────────┘ │
└─────────────────────────────────────────┘  └───────────────────────────────┘
╭────────────────────────────────────────────────────────────────────────────╮ ← 入口 C（并发窗口 409 already_settled）
│ ✓ 这项确认已在刚才完成，无需重复操作。                        查看进展 ›   │   冷静收敛，零红色报错
╰────────────────────────────────────────────────────────────────────────────╯

③ DockableLiveActivityShell（等宽一体 LiveActivityBar 展开 + 预留右侧停靠轻接口 · 已锁定 #P3 = A 显式切换）
╭────────────────────────────────────────────────────────────────────────────╮ ← 与下方 PromptBar 100% 等宽 (0px 差)
│ ● 正在整理「客厅装修」3 份报价单               02:14  [◫ 停靠右侧]   ⌄     │ ← Level 3 纯实底 + 暗态顶高光
│ ────────────────────────────────────────────────────────────────────────── │   停靠钮用克制中性微按钮（非蓝胶囊）
│ ┌────────────────────────────────────────────────────────────────────────┐ │
│ │ [📄] 厨房报价对比 · 动态笔记            实时更新 · 松木工坊 ¥18,400    │ │ ← 实时成果微预览
│ └────────────────────────────────────────────────────────────────────────┘ │
│  ✓  读取「客厅预算表」当前版本并核对工期约定                        0.4s   │ ← 节点轴心 0.5px 竖导轨
│  │                                                                         │   模型直出自然步骤（零硬转译表）
│  ●  按你刚改的 28 ㎡ 重算地板与橱柜总价                           进行中   │
│ ────────────────────────────────────────────────────────────────────────── │
│ 仅限「客厅装修」空间 · 切页不中断               [暂停] [接管] [直达原件]   │ ← 严禁显示模型运行费用
├════════════════════════════════════════════════════════════════════════════┤ ← 底缘 -14px 无缝咬合 PromptBar
│ 继续告诉 Silan 下一步安排……                                         ( ↑ )  │ ← 100% 同宽 PromptBar
╰────────────────────────────────────────────────────────────────────────────╯
  ┄┄ [ inline_expanded（等宽一体展开） ] ── onDockModeChange ──▶ [ docked_right（阶段 5 右侧边栏槽位预留） ] ┄┄

④ AwayReturnPyramidBridge（离页回归三层金字塔汇报直达原件 · C-2）
╭────────────────────────────────────────────────────────────────────────────╮ ← Level 1 elevated, R12
│ 离页完成汇报 · 按复杂度自然展开（无字数硬上限）                耗时 2m 14s │ ← tabular-nums，零运行费用
│ 已核对完 4 家橱柜报价，总价区间 ¥18,400–¥22,900，比预算低 ¥1,600……         │
│ ┌────────────────────────────────────────────────────────────────────────┐ │
│ │ [可选源图标] 厨房报价对比 · 动态笔记 · 第 4 版 · 2 分钟前   打开原件 › │ │ ← 嵌入 ArtifactRefCard compact
│ └────────────────────────────────────────────────────────────────────────┘ │
╰────────────────────────────────────────────────────────────────────────────╯
```

### 1.3 状态矩阵与已锁定 `#P3 = A` 右侧停靠轻接口规则

| 状态 / 触发情境 | 组合模式精确表现 | 严禁越界 |
| :--- | :--- | :--- |
| **`observerConnected: false`**（网络断连 / 切页回归中） | `ObserverDetachedBanner` 温和提示「暂时断开连接 · 后台整理仍在继续」；使用单枚 `6px` 霁青蓝轻呼吸点（Reduce Motion 静止）+ `立即重连` 按钮 | 严禁渲染「任务已停止」、严禁自动触发 `onStop`、严禁使用旋转圈 |
| **同一 `suspendedFiberId` 任一入口点击决定** | **`0ms`** 将该组全部入口同步切入 `in_flight`：对话卡主钮保持原宽锁死并呈 `6px` 微点（不丢 DOM 焦点）；侧栏 `ListRow` 立即摘除「等待确认」琥珀点切换为中性/霁青运行态；`LiveActivityBar` 收起「前往确认卡」提示 | 严禁允许用户在动画或请求途中二次双击，严禁残留失效的侧栏待确认角标 |
| **并发 `409 already_settled`** vs **`409 wake_rejected / stale_run_basis`** | `already_settled` 冷静收敛为静默绿勾 `✓ 这项确认已在刚才完成，无需重复操作` + `查看进展 ›`；`wake_rejected` / `stale_run_basis` 则撤除失效审批卡并提示「授权或上下文已更新，请查看最新状态」 | 严禁把 `already_settled` 报成红色系统故障，严禁保留可再次点击的失效旧卡 |
| **`DockableLiveActivityShell` 右侧停靠轻接口（已锁定 `#P3 = A`）** | 容器暴露纯受控 `dockMode: "collapsed" \| "inline_expanded" \| "docked_right"` 与 `onDockModeChange`；展开态顶栏右置克制中性 `停靠右侧` 轻按钮（`--color-text-secondary` + `--color-fill-hover` + 发丝环，不抢单焦点霁青蓝）；`< 1024px` 自动隐藏停靠钮维持等宽原地展开。<br>**已锁定 `#P3 = A`**：默认 `inline_expanded` 等宽原地展开，**仅由用户显式点击 `停靠右侧` 切换**，绝不自动打断用户正在右侧手改原笔记；~~选项 B（长任务超阈值自动抢占停靠右侧）~~已退役/仅作历史对照，不采用 | 阶段 4 严禁提前拼装完整三栏主窗口；停靠态仅由受控 `dockedRightAnchorSlot` 轻结构预留，由阶段 5 主窗口装配 |
| **离页回归 `OutboxDeliveryBatch`** | 普通完成按 `PyramidReport` 三层金字塔 + `ArtifactRefCard compact` 直达原件；若含 `disposition: "immediate_approval"` 则 `0ms` 豁免 60s 合批窗口优先呈现待确认卡 | 严禁在离页汇报中透出模型运行花费或套用 450 字机械截断 |

### 1.4 纯 Props / Slots 契约（概念接口）

```ts
export interface ObserverDetachedBannerProps {
  readonly connectionState: "reconnecting" | "offline" | "restored";
  readonly backgroundStillRunning: true; // 类型级锁定：观察断开绝不宣称已停止
  readonly onRetryConnect: () => void;   // 严禁暴露 onStop 混淆语义
}

export interface SharedFiberDecisionView {
  readonly suspendedFiberId: string;
  readonly decisionState: "pending" | "in_flight" | "settled" | "stale" | "rejected";
  readonly settledByOtherEntry?: boolean; // 409 already_settled 冷静收敛
  readonly staleReasonLabel?: string;     // 409 wake_rejected / stale_run_basis
}

export interface MultiEntryDecisionSyncProps {
  readonly decision: SharedFiberDecisionView;
  readonly chatCardSlot: ReactNode;
  readonly sidebarRowSlot?: ReactNode;
  readonly liveBarSlot?: ReactNode;
  readonly onViewLatestProgress?: () => void;
}

export type LiveActivityDockMode = "collapsed" | "inline_expanded" | "docked_right";

export interface DockableLiveActivityShellProps {
  readonly dockMode: LiveActivityDockMode;
  readonly dockPolicy?: "manual_only"; // 已锁定 #P3 = A（显式点击停靠，默认等宽原地展开；自动抢占停靠 B 已退役）
  readonly canDockRight?: boolean;                       // < 1024px 自动 false
  readonly onDockModeChange: (next: LiveActivityDockMode) => void;
  readonly liveBarSlot: ReactNode;                       // 100% 同宽一体展开内容
  readonly promptBarSlot: ReactNode;                     // 紧密咬合底缘
  readonly dockedRightAnchorSlot?: ReactNode;            // 阶段 5 右侧停靠轻预留槽
}
```

### 1.5 无障碍、响应与 Do / Don't
- **无障碍**：多入口锁态期间保留焦点在当前点击按钮（使用 `aria-busy="true"` + `aria-disabled="true"` 替代移除焦点的原生 `disabled`）；`ObserverDetachedBanner` 用 `role="status" aria-live="polite"`；`DockableLiveActivityShell` 切换停靠后经 `aria-live="polite"` 播报并平滑归还焦点；
- **响应（`1280 / 728 / 390`）**：`< 1024px`（含 `728 / 390`）隐藏 `停靠右侧` 轻按钮，保持 `100%` 等宽原地展开；多入口同步演示区 `< 600px` 由双列转为单列；
- **Do**：保证 `LiveActivityBar` 与 `PromptBar` 宽度误差 `0px`；并发 `409 already_settled` 冷静收敛；
- **Don't**：严禁在断连条中把重连做成红色报错框；严禁在阶段 4 画完整三栏工作台；严禁在 `LiveActivityBar` 底部显示模型运行花费。

---

## 2. 模式 4 · 跨设备接续、轻待命中继与单设备撤权

### 2.1 定位、2026 对标与「零运维黑话」铁律
直接面向 [JOURNEYS.md](../../product/JOURNEYS.md) **`J4`（普通个人用户的跨设备日常委托、合盖暂存、双机接管与单设备秒级撤权）** 与 **`C-5`**（[`v056-draft-placeholders.ts`](../../../packages/contracts/src/v056-draft-placeholders.ts) 轻待命中继控制草案），对标 **2026 Apple macOS Tahoe 26 Handoff**、**macOS 27 / iOS 27 Account Devices**（`/tmp/silan-refs-s4/s4-apple-*.png`）、**Linear / Raycast v2.18** 克制设备态与 **Tailscale** 移除撤权流程：
- **面向所有普通个人用户，彻底清零运维黑话**：用户只需要清楚四件事——**① 任务正在哪台自己的设备上跑**、**② 电脑合盖时消息是否真的开始执行了**、**③ 另一台电脑接管时为什么本机停了同步**、**④ 丢了手机或换电脑怎么一秒收回权限**；
- **底层协议字段绝不裸露**：`primary_host`、`node_worker`、`WSS`、`IP`、`fencingToken`、`authorityEpoch`、`DPoP`、`XChaCha20-Poly1305` 一律留在 `application` 层与深层技术诊断面板中，日常工作面全部转译为自然中文。

### 2.2 四大跨设备状态解剖

```
① RemoteExecutionAttributionBar（跨设备任务归属 · Apple Handoff 心智）
╭────────────────────────────────────────────────────────────────────────────╮ ← Level 1 elevated, R12, shadow-sm
│ 🖥 正在「家用电脑」上处理                                  ● 处理中  01:08 │ ← 自然设备名 + 6px 霁青蓝点 + tabular-nums
│ 正在按月份整理「2026 家庭相册」中的 48 张原图，完成后结果会直接回到本机。  │
│ ────────────────────────────────────────────────────────────────────────── │
│ 🔒 仅你的设备可解密 · 原图保留在家用电脑本地       [停止任务]  [查看进展]  │ ← 明确资料归属，零运行费用
╰────────────────────────────────────────────────────────────────────────────╯

② StandbyOfflineQueueCard（电脑合盖期离线加密暂存 · STANDBY_MESSAGE 诚实态）
╭────────────────────────────────────────────────────────────────────────────╮ ← bg-subtle, R12, 0.5px hairline
│ ☽ 家用电脑当前已合盖或离线                                 [尚未开始执行] │ ← 琥珀纯字，绝不伪装「已派发执行中」
│ 你的请求已加密暂存；等家用电脑唤醒上线后会自动接手，在此之前不会执行。     │
│ ┌────────────────────────────────────────────────────────────────────────┐ │ ← Level 1 elevated, R8
│ │ ◷ 整理「2026 家庭相册」并挑出旅行合影  14:22 暂存           [取消暂存] │ │
│ └────────────────────────────────────────────────────────────────────────┘ │
╰────────────────────────────────────────────────────────────────────────────╯

③ RelayTakeoverNoticeCard（双桌面接管 replaced 诚实态 · 停止自动重连 · 已锁定 #P4 = A 非阻塞诚实条）
╭────────────────────────────────────────────────────────────────────────────╮ ← Level 2 elevated, R16, shadow-md
│ 💻 连接已由另一台电脑接管 · 本机已停止自动重连                             │ ← 琥珀纯字眉标（#P4=A 非阻塞诚实条）
│ 「书房台式机」刚才接管了你的主工作连接                                     │ ← 15px / 600
│ 为避免两台电脑同时改写同一份笔记，本机已暂停同步且不自动抢回连接，你仍可阅 │
│ 读本地笔记。                                                               │
│ 接管时间 · 14:28                       [保持只读查看]  [切换回本机接管]    │ ← secondary pill + primary pill
╰────────────────────────────────────────────────────────────────────────────╯

④ AuthorizedDeviceListPanel（Apple macOS 27 分组设备清单 + 秒级单机吊销）
╭────────────────────────────────────────────────────────────────────────────╮ ← Level 1 elevated, R12, shadow-sm
│ 已授权设备（3）                                 资料仅存于你授权的个人设备 │
│ ────────────────────────────────────────────────────────────────────────── │
│ [💻] MacBook Air  [本机]                                          ✓ 使用中 │ ← 28×28 设备图标盒 + 内缩 52px 发丝线
│      在线 · 当前主工作设备                                                 │
│      ───────────────────────────────────────────────────────────────────── │
│ [🖥] 家用电脑（客厅 iMac）                                        移除授权 │ ← danger-ghost sm（#P4=A 单步轻确认）
│      在线 · 正在处理相册整理 · 刚刚活跃                                    │
│      ───────────────────────────────────────────────────────────────────── │
│ [📱] iPhone 17 Pro                                                移除授权 │
│      上次连接 18 分钟前 · 可远程查看与确认                                 │
│ ┌────────────────────────────────────────────────────────────────────────┐ │ ← 撤权后诚实回执（bg-subtle, R8）
│ │ ⊘ 已立即移除「旧工作电脑」的设备授权：该机正在进行的任务已中止，后续无 │
│ │   法再接收同步或新指令（此前已存至该机的本地副本需在原机清理）。       │
│ └────────────────────────────────────────────────────────────────────────┘ │
╰────────────────────────────────────────────────────────────────────────────╯
```

### 2.3 跨设备日常语言转译纪律（零运维黑话自检）

| 后端契约事实（`C-5` / `J4`） | ❌ 禁止出现在模式界面中的运维黑话 | ✅ 模式 4 标准个人用户日常表达 |
| :--- | :--- | :--- |
| 远端 `node_worker` 执行中 | `node_worker 192.168.1.8:8443` 正在跑任务 | `正在「家用电脑」上处理 · 仅你的设备可解密，原图保留在家用电脑本地` |
| `STANDBY_MESSAGE` 入离线盲密文信箱 | 已投递至 `StandbyRelay` WSS 离线队列 | `家用电脑当前已合盖或离线 · 尚未开始执行 · 请求已加密暂存，上线后自动接手` |
| `RelaySessionControlDraft.state === "replaced"` | 收到 `replaced` 控制帧，`fencingToken` 已递增，退避循环已停 | `「书房台式机」刚才接管了你的主工作连接 · 本机已停止自动重连` |
| 单设备 DPoP / 租约吊销 | 已吊销设备 `CapToken` 与 `authorityEpoch` | `已立即移除「旧工作电脑」的设备授权：在跑任务已中止，后续无法同步（此前已存至该机的本地副本需在原机清理）` |

### 2.4 纯 Props / Slots 契约（概念接口）

```ts
export type PersonalDeviceKind = "laptop" | "desktop" | "phone" | "tablet";

export interface RemoteExecutionAttributionBarProps {
  readonly executorDeviceName: string;
  readonly executorDeviceKind: PersonalDeviceKind;
  readonly runStatus: "thinking" | "working" | "waiting" | "done" | "error";
  readonly taskSummary: string;
  readonly elapsedLabel?: string; // tabular-nums，隐藏模型运行费用
  readonly dataLocalityNote: string;
  readonly onStopRemote?: () => void;
  readonly onInspectProgress?: () => void;
}

export interface StandbyOfflineQueueCardProps {
  readonly targetDeviceName: string;
  readonly queuedItems: ReadonlyArray<{
    readonly id: string;
    readonly summary: string;
    readonly queuedAtLabel: string;
    readonly canCancel: boolean;
  }>;
  readonly onCancelQueuedItem: (itemId: string) => void;
}

export interface RelayTakeoverNoticeCardProps {
  readonly presentation?: "banner"; // 已锁定 #P4 = A（非阻塞诚实条允许离线只读；阻塞弹窗备选 B 已退役）
  readonly replacedByDeviceName: string;
  readonly replacedAtLabel: string;
  readonly autoReconnectStopped: true;        // 类型级诚实锁：replaced 后停自动重连
  readonly onKeepReadOnly: () => void;
  readonly onReclaimThisDevice: () => void;
}

export interface AuthorizedDeviceItem {
  readonly deviceId: string;
  readonly name: string;
  readonly kind: PersonalDeviceKind;
  readonly isCurrentDevice: boolean;
  readonly presence: "online" | "busy" | "offline";
  readonly statusDetail: string; // 日常中文，零 IP/端口/协议词
  readonly revoking?: boolean;
}

export interface AuthorizedDeviceListPanelProps {
  readonly revokeConfirmationMode?: "light_confirm"; // 已锁定 #P4 = A（单步轻确认、焦点锁取消；零确认直撤备选 B 已退役）
  readonly devices: readonly AuthorizedDeviceItem[];
  readonly recentlyRevokedReceipt?: {
    readonly deviceName: string;
    readonly stoppedRunningWork: boolean;
    readonly localCopyDisclaimer: string;
  } | null;
  readonly onRequestRevokeDevice: (deviceId: string) => void;
}
```

### 2.5 已锁定 `#P4 = A` 决策说明、无障碍与响应规则
- **已锁定 `#P4 = A`（2026-12-25 Lev 锁定）**：
  - **锁定结论（选项 A）**：`replaced` 接管采用**非阻塞诚实条**（允许用户立即点「保持只读查看」离线阅读本地笔记，或一键「切换回本机接管」）；设备清单点「移除授权」弹出**单步轻量 `AlertDialog`**（初始焦点锁定「取消」防手机误触掉家用电脑，确认后秒级生效并展示诚实回执）；
  - **已退役 / 历史对照（不采用）**：~~选项 B（`replaced` 全屏阻塞弹窗强制二选一，或设备移除零二次确认点击即刻吊销）~~已退役，不采用。
- **无障碍与三端响应（`1280 / 728 / 390`）**：
  - 设备列表行在 `< 600px` 移动端维持 `≥ 44px` 行高与 `≥ 44×44px` 的「移除授权」触控热区，长设备名自然省略不挤掉操作按钮；
  - `RelayTakeoverNoticeCard` 底部按钮在窄屏自动换行对齐；状态切换经 `aria-live="polite"` 播报（如「已移除旧工作电脑授权」），移除后焦点平稳归还至列表顶或回执区；
  - **Do**：始终清晰区分「本机」与其他设备、合盖暂存态诚实标明「尚未开始执行」、撤权回执说明已下载本地副本的物理边界；
  - **Don't**：严禁在合盖离线期间谎报「已派发执行中」；严禁暴露 IP/端口/WSS/令牌代号；严禁使用普通 CSS `backdrop-filter: blur()` 仿制 Apple Handoff 玻璃底。
