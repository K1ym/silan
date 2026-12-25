# Silan 交互模式规范 · 共写交接与托付控制（Co-Author & Delegation）

[模式总纲](README.md) · [离页接续与跨设备中继](detached-cross-device.md) · [智能体组件总纲](../ai/README.md) · [诚实回执与审批卡](../ai/receipts-approval-live.md) · [操作与输入](../components/actions-inputs.md) · [浮层、导航与列表](../components/overlays-navigation.md) · [颜色](../foundations/color.md) · [形状与层次](../foundations/shape-elevation.md) · [文案与语气](../foundations/voice-copy.md)

> **本册范围（模式 1–2 · 2026-12-25 Lev 已锁定 `#P1 = A / #P2 = A`，备选 B 已退役/历史对照，不采用）**：**模式 1 · 回执直达原件与共写笔记交接**（`ReceiptToArtifactBridge` + `NoteCoAuthorHeader` + `ThreeWayConflictPanel`） · **模式 2 · 托付生命周期与四分控制联动**（`DelegationControlPattern`）。  
> 严格遵守 Ring-2 `patterns` 层纯组合边界（纯 Props + Slots + 回调，零路由/Store/WS/权限裁决），100% 承接阶段 1–3 已锁定基线（零暖壁纸、零正文蓝竖线/色块归属、零红绿灯胶囊、零日常模型运行费用、源图标零写死缺失静默隐去 `null`）。

---

## 1. 模式 1 · 回执直达原件与共写笔记交接

### 1.1 定位、2026 四区对标与核心防线
承接 [JOURNEYS.md](../../product/JOURNEYS.md) **`J1`（修订决策稿再委托）**、**`J2`（改日期后按最新版继续）** 与 **`J3`（演化核价工具不毁手改、不降级相邻 `surface` 块）** 的完整「人机共用同一份原件」交接闭环，严格对标 **2026-12 Craft 3.7.4** 冷润轻质文档纸面 + **Linear Dec/Aug/Nov 2026** Documents & Before/After 精密对照 + **Notion 2026** Suggested Edits：
- **绝不把成果锁死在聊天黑洞里**：对话回执直连同一份动态笔记，自动消费 `note.updated` 单调版本原位刷新；
- **绝不污染正文纸面**：正常共写正文严禁使用蓝色竖线（`2px`）或浅色底块标注「哪段是人写的 / 哪段是 Silan 写的」，保持 Craft 级冷润纯白（`#FFFFFF`）/ 净墨玄炭（`#17181B`）写作呼吸；
- **绝不假装已重读手改、绝不降级相邻 `surface` 块、绝不因 409 冲突要求刷新页面冲掉手改**。

### 1.2 三段式结构解剖与真实面差层次

```
① ReceiptToArtifactBridge（回执直达同源原件）
╭────────────────────────────────────────────────────────────────────────────╮ ← bg-subtle, R12, 0.5px hairline
│ ✓ [可选16px源图标,缺失隐去] 已更新「花材进货核价单」并保留上期记录。 打开原件 › │ ← Row 1: 已落盘动作 + 原件直达
│ ────────────────────────────────────────────────────────────────────────── │
│ — 供货商确认邮件留在草稿箱，等待你核对后再发。                    [未发送] │ ← Row 2: 诚实剩余/未执行态
╰────────────────────────────────────────────────────────────────────────────╯
                       ↓ 点击「打开原件」直达同源动态笔记（自动同步最新版本）

② NoteCoAuthorHeader + 纯净共写纸面（Canvas Level 0）+ 内嵌可运行块（Elevated Level 1）
╭────────────────────────────────────────────────────────────────────────────╮ ← bg-canvas (#FFF / #17181B)
│ [📄] 花材进货核价单  [第 5 版]                         正文  历史  详情  ···│ ← 48px 顶栏, Craft plain 页签
│ ────────────────────────────────────────────────────────────────────────── │
│ ┌────────────────────────────────────────────────────────────────────────┐ │ ← bg-subtle, R8 诚实交接条
│ │ ✎ 你刚手动保存了第 5 版                  [先自己写] [按最新版让 Silan 继续] │   绝不凭本地草稿假称已重读
│ │   Silan 尚未重读最新版本，不会覆盖你的手改段落。                       │
│ └────────────────────────────────────────────────────────────────────────┘ │
│                                                                            │
│ 配送与核验说明 · 刚刚由你更新                                              │ ← 11.5px tertiary
│ 本周玫瑰与洋桔梗改为周一早间送达，到货后先按实际枝数复核损耗再结算……      │ ← 15px/24px 纯净纸面，0 蓝竖线
│                                                                            │
│ ┌────────────────────────────────────────────────────────────────────────┐ │ ← Level 1 elevated (#FFF / #26282D)
│ │ [⊞] 核价计算器 [离线可用]                            ✓ 相邻模块完整保留│   暗态 0.5px specular 顶高光
│ │   上期留存（5 月 18 日）· 12 扎 × ¥20                           ¥240.00│   tabular-nums
│ │   本期草稿（含运费 ¥15）· 12 扎 × ¥30 + ¥15                     ¥375.00│   编辑正文保存后 100% 零降级
│ └────────────────────────────────────────────────────────────────────────┘ │
╰────────────────────────────────────────────────────────────────────────────╯

③ ThreeWayConflictPanel（409 同块并发冲突 · 逐段三方对照条，已锁定 #P1 = A 原位内嵌双栏）
╭────────────────────────────────────────────────────────────────────────────╮ ← Level 2 elevated, R16, shadow-md
│ ⇄ 这段文字有两处同时改动，已为你保留两个版本                 [第 5 版 ↔ 提议版]│ ← 琥珀纯字眉标（零彩底条）
│ 其余 3 个无冲突段落及相邻核价模块已自动保真，只需为这一段选择保留哪一版。  │
│ ┌──────────────────────────────────┐  ┌──────────────────────────────────┐ │ ← <600px 自动上下堆叠
│ │ 你刚手改的段落         14:21 保存 │  │ Silan 提议版本          基于第 4 版│
│ │ 本周玫瑰与洋桔梗 改为周一早间送达 │  │ 本周玫瑰与洋桔梗 改为周五午后送达 │ ← 柔底 + 1px 底细线双通道标差异
│ │ ……                                │  │ ……                                │
│ │       [    保留我的版本    ]      │  │       [     采纳此版本     ]      │ ← 左 primary / 右 secondary
│ └──────────────────────────────────┘  └──────────────────────────────────┘ │
│ [✎ 手动合并两版文字]                        绝不自动覆盖人工手改 · 无需刷新│
╰────────────────────────────────────────────────────────────────────────────╯
```

### 1.3 视觉材质与状态精准契约

| 组成部件 | 表面与层级（亮 / 暗） | 关键交互与诚实语义 |
| :--- | :--- | :--- |
| **`ReceiptToArtifactBridge`** | 复用 `ai/HonestReceipt`（`--color-bg-subtle`, `R12`）与 `打开原件 ›`（`--color-accent-text`） | 仅派发 `onOpenTarget(artifactId)` 回调，由上层 `application` 定位至同一份原笔记并监听 `note.updated`；当 `sourceIcon` 缺失时静默隐去（`null`），首字自然左齐。 |
| **`NoteCoAuthorHeader`** | 纸面底座锁定 `--color-bg-canvas`（亮 `#FFFFFF` / 暗 `#17181B`），高 `48px`，顶栏右侧采用 Craft `Tabs variant="plain"`（`0ms` 切换，伪元素防 `600` 字重横跳） | 三态同步条：① `synced` 静默无条保持纸面纯净；② `manual_edit_unread` 浮现冷静 `--color-bg-subtle` 手改保护条（`先自己写` + 中性墨黑/珠白 `按最新版让 Silan 继续`），**仅在后端真实返回新修订读回后才可撤除**；③ `conflict_pending` 显示琥珀纯字冲突入口（`1 处段落待对照`）。 |
| **纯净共写纸面 + 相邻 `surface` 块** | 正文 `15px / 24px / 400` 直落 `--color-bg-canvas`（`border-left: 0; background: transparent;`）；内嵌 `SurfaceSpec` 块抬升至 **Level 1 `--color-bg-elevated`** + `--shadow-sm`（暗态 `#26282D` + `0.5px` `--color-border-specular` 顶高光） | 亮/暗均产生清晰面差（暗态 `#17181B → #26282D`），清晰标示 `离线可用` 与 `相邻模块完整保留`，绝不在编辑上方正文保存后将 `surface` 块降级为普通文本。 |
| **`ThreeWayConflictPanel`** | **Level 2 `--color-bg-elevated`** + `R16` + `--shadow-md`（暗态顶高光，零假毛玻璃）；内部左右两栏用 `--color-bg-subtle` + `R8` + `0.5px` 发丝环 | **多通道差异标示**：冲突短语使用极柔和底色（人工段 `--color-accent-soft` + `1px` `--color-accent-border` 底细线；提议段 `--color-warning-soft` + `1px` 柔和琥珀底细线），色弱/静音下仍清晰可辨；**绝不铺满整段大红大绿**。单段操作：`保留我的版本`（`primary sm`）、`采纳此版本`（`secondary sm`）、`手动合并两版文字`（`ghost sm`）。<br>**已锁定 `#P1 = A`**：在冲突段落**原位内嵌双栏对照条**（`< 600px` 自动上下堆叠），保留上下文与相邻 `surface` 块可见性；~~选项 B（独立大抽屉/模态对照面板）~~已退役/仅作历史对照，不采用。 |

### 1.4 纯 Props / Slots 契约（概念接口，零路由/Store/I/O）

```ts
export interface ReceiptToArtifactBridgeProps {
  readonly receiptSlot: ReactNode; // 组合 ai/HonestReceipt
  readonly targetArtifact: {
    readonly kind: "note" | "file" | "canvas" | "surface";
    readonly id: string;
    readonly title: string;
    readonly revision?: number;
    readonly sourceIcon?: AiSourceIconSpec; // 缺失或失败静默隐去 null
  };
  readonly isTargetCurrentlyOpen?: boolean;
  readonly onOpenTarget: (artifactId: string) => void;
}

export interface NoteCoAuthorHeaderProps {
  readonly title: string;
  readonly revision: number;
  readonly sourceIcon?: AiSourceIconSpec;
  readonly activeTab: "body" | "history" | "info";
  readonly onTabChange: (tab: "body" | "history" | "info") => void;
  readonly syncState:
    | { readonly kind: "synced"; readonly updatedLabel: string }
    | { readonly kind: "manual_edit_unread"; readonly savedRevision: number; readonly savedAtLabel: string }
    | { readonly kind: "conflict_pending"; readonly conflictCount: number };
  readonly onContinueWithLatest?: () => void;
  readonly onKeepWritingAlone?: () => void;
  readonly onJumpToConflict?: () => void;
  readonly overflowMenuSlot?: ReactNode;
}

export interface ThreeWayConflictBlockItem {
  readonly blockId: string;
  readonly conflictKind: "modified" | "deleted" | "added" | "human_protected" | "revision_stale";
  readonly humanVersion: { readonly text: string; readonly savedAtLabel: string; readonly highlightRange?: readonly [number, number] };
  readonly agentProposal: { readonly text: string; readonly baseRevision: number; readonly highlightRange?: readonly [number, number] };
  readonly resolutionState: "unresolved" | "kept_human" | "accepted_agent" | "merged_manually";
}

export interface ThreeWayConflictPanelProps {
  readonly presentation?: "inline"; // 已锁定 #P1 = A（原位内嵌双栏，<600px 堆叠；独立大抽屉备选 B 已退役）
  readonly baseRevision: number;
  readonly currentRevision: number;
  readonly preservedCleanBlockCount: number;
  readonly adjacentSurfaceIntact: boolean;
  readonly conflicts: readonly ThreeWayConflictBlockItem[];
  readonly onKeepHuman: (blockId: string) => void;
  readonly onAcceptAgent: (blockId: string) => void;
  readonly onOpenManualMerge: (blockId: string) => void;
}
```

### 1.5 无障碍、响应与 Do / Don't
- **无障碍**：手改保护条与冲突条通过 `role="region"` + 清晰 `aria-label`（如 `第 5 版手改交接提示`、`段落并发冲突对照`）标识；解决冲突后通过 `aria-live="polite"` 轻声播报「已保留你的版本」并将焦点稳妥落回对应段落或下一未决冲突；
- **响应（`1280 / 728 / 390`）**：`< 600px` 移动端下 `NoteCoAuthorHeader` 顶栏副操作折入 `···` 溢出菜单，手改保护条按钮自动换行成满宽 `44px` 触控行，`ThreeWayConflictPanel` 双栏自动切上下堆叠；
- **Do**：纸面始终保持冷润纯白/玄炭、内嵌 `surface` 块抬升一级清晰保真、冲突保留双方原文；
- **Don't**：严禁在正文段落画蓝竖线或浅蓝底块标归属；严禁在 409 冲突时提示「刷新页面重试」；严禁凭客户端草稿移除 `manual_edit_unread` 提示。

---

## 2. 模式 2 · 托付生命周期与四分控制联动

### 2.1 定位、单焦点霁青蓝纪律与四分控制边界
完整串联 [JOURNEYS.md](../../product/JOURNEYS.md) **`J2`（未托付单次 → 明确持续目录托付 → C3 撤权即停）**、**`J3`（报价整理与撤回保留手改）** 及 **`J4.3`（停止 / 撤权 / 撤回 / 彻底遗忘四分控制）**，严格对接冻结契约 **`C-3`**（[`v055-workspace-grants.ts`](../../../packages/contracts/src/v055-workspace-grants.ts)）：
- **零设置页前置、零隐式权限升级**：未托付目录默认按需在当前对话浮出单次确认；重复同意「仅本次」绝不自动升格为长期权限；只有用户明确表达持续托付意图后，才浮出显式 `finite`（优先）或 `until_revoked` 持续托付卡；
- **任意激活单焦点 `ApprovalCard` 主确认钮严守唯一品牌色霁青蓝（`#1D689E` / `#226DA3`）**：严格遵守 `color.md` `#2 = B` 与阶段 3 `#A2 = A`；在展示多阶段托付演进时采用**单卡切换或明确标出当前唯一激活焦点卡**，避免并排多卡时误让卡 1 或卡 3 退回黑钮；
- **日常卡片零模型运行费用**：所有托付卡、撤权卡与停止回执一律隐藏「单次上限 ¥5.00」「本次已产生费用 ¥0.12」等模型运行花费数字。

### 2.2 完整人机权限闭环解剖

```
① 托付生命周期单焦点演进（交互切换：一次确认 ↔ 有限期 finite ↔ 无固定期 until_revoked）
[ 1. 未托付默认（仅限本次） ]  [ 2. 有限期托付（finite · 优先） ]  [ 3. 无固定期（until_revoked） ]
╭────────────────────────────────────────────────────────────────────────────╮ ← 当前唯一激活 ApprovalCard (Level 2, R16)
│ 📅 7 天内有效 · 至 1 月 1 日到期 ⌄                                         │ ← 纯字眉标 + 6 档同心 R12-6=R6 原位改期
│ 允许 Silan 直接整理「花店进货单」目录？                                    │ ← 15px / 600
│ 至 2027-01-01 自动恢复询问，不含对外发送或付款，可随时撤销。查看详情       │ ← 零模型运行费用数字
│ [仅本次]                                            [取消 Esc] [授权 7 天] │ ← 唯一品牌色霁青蓝 #1D689E / #226DA3
╰────────────────────────────────────────────────────────────────────────────╯

② 对话内自然语言 C3 撤权确认卡（撤权即停 · 不删已写文件 · 已锁定 #P2 = A 中性高对比主钮）
                                    ┌──────────────────────────────────────┐
                                    │ 先别再自动改「花店进货单」目录了，把 │ ← 极淡霁蓝气泡 (#D7EBF8 / #1D3446)
                                    │ 目录权限收回来。                     │
                                    └──────────────────────────────────────┘
╭────────────────────────────────────────────────────────────────────────────╮ ← Level 2, R16, shadow-md, 暗态顶高光
│ ⊘ 收回目录权限 · 立即中止在跑任务                         [原持续至 1 月 1 日]│ ← 琥珀纯字眉标（零彩底横幅）
│ 收回 Silan 对「花店进货单」目录的持续整理权限？                            │
│ 将立即中止正在进行的目录整理，后续写入需重新请你确认；此前已保存的 4 份报  │
│ 价单会原样保留，不会被删除。查看目录范围                                   │
│ 📁 花店进货单                               [保持现状 Esc] [立即收回权限]  │ ← 已锁定 #P2=A 中性 primary（红钮 B 已退役）
╰────────────────────────────────────────────────────────────────────────────╯

③ 四分控制语义边界对照（绝不混为一谈，零模型运行费用）
┌────────────────────────────────────┐  ┌────────────────────────────────────┐
│ ■ 停止任务                [0ms 即时]│  │ ⊘ 收回权限                [撤权即停]│
│ 中止后续步骤，已保存的 2 处改动完好 │  │ 停掉在跑任务并阻断未来目录修改。   │
│ 边界：切页、刷新或断网不会触发停止。│  │ 边界：只管未来，不自动回滚已存文件。│
└────────────────────────────────────┘  └────────────────────────────────────┘
┌────────────────────────────────────┐  ┌────────────────────────────────────┐
│ ↺ 撤回本次修改            [保护手改]│  │ 🗑 彻底遗忘                 [不可逆]│
│ 恢复第 1 份；第 2 份含手改原样保留。│  │ 物理清理受控范围原件、索引与快照。 │
│ 边界：不对不可逆外发假装撤回。      │  │ 边界：区分「归档」，不含已外发副本。│
└────────────────────────────────────┘  └────────────────────────────────────┘

④ 不可逆「彻底遗忘」安全焦点弹窗（AlertDialog · Level 3, z:59/60, 零模糊）
╭────────────────────────────────────────────────────────────────────────────╮
│ ⚠ 立即生效 · 不可逆物理清理                                                │ ← 静默红纯字眉标（零红底胶囊）
│ 彻底遗忘「个人体检记录」？                                                 │ ← 17px / 600
│ 将物理清理此空间内的全部笔记、对话、记忆索引与本地恢复快照，重启后亦无法找 │
│ 回。若只是暂时不想看到，可选择「归档」。此前已发送给他人或导出的副本不受影 │
│ 响。                                                                       │
│ [🗄 改为归档]                          [  取消*  ]    [  彻底遗忘此空间  ] │ ← *初始焦点锁「取消」，禁默认回车
╰────────────────────────────────────────────────────────────────────────────╯
```

### 2.3 四分控制精确语义与视觉阶梯矩阵

| 控制动作 | 响应速度 | 触发界面与主钮色阶 | 必须成立的效果 | 必须明示的诚实边界 |
| :--- | :---: | :--- | :--- | :--- |
| **停止（Stop）** | **`0ms` 即时**（无需弹窗） | 实时面板 / 思考行内中性 `暂停 / 停止任务` | 立即锁入 `stopping` 丢弃迟到流片段，保留已落盘成果 | 切页、刷新或断网绝不触发停止；**回执不展示模型运行费用** |
| **撤权（Revoke）** | **单步确认 · 撤权即停** | 对话内 `C3RevokeConfirmationCard` 或「隐私与权限」清单；**已锁定 `#P2 = A`：中性高对比主钮（`primary` 墨黑/珠白）+ 琥珀纯字眉标**（~~危险红主钮备选 B~~已退役，不采用） | 对应目录/设备/协作者权限立即失效，同步中止目标目录在跑任务并失效旧暂停卡 | 撤权只阻断未来动作，**不会自动删除或回滚此前已保存的文件** |
| **撤回（Undo）** | **`0ms` 触发** | 回执或批次行内 `撤回本次修改`（`secondary` / `ghost`） | 补偿可恢复的本地批次改动；若目标文件含外部人工手改，**原样保留手改并逐条报告冲突** | 绝不对不可逆外部发送/付款假装撤回；文件批次撤回不误套至独立保存笔记 |
| **彻底遗忘（Forget）** | **强制二次 `AlertDialog`** | 仅在安全 `AlertDialog` 内使用实心危险红 **`--color-danger-solid`**（`#C9353B` / `#C2383E`），初始焦点强制锁 `取消`、禁默认回车 | 在受控范围 0 字节物理清理原件、索引、派生记忆与本地恢复快照，并经 `410 compartment_shredded` 墓碑清出前端缓存防回魂 | 显式提供安全替代 `改为归档`，诚实告知**已外发给他人或导出的副本不受影响** |

### 2.4 纯 Props / Slots 契约（概念接口）

```ts
export interface DelegationLifecycleStageProps {
  readonly activeStage: "once_this_turn" | "finite" | "until_revoked";
  readonly onStageChange?: (stage: "once_this_turn" | "finite" | "until_revoked") => void;
  readonly approvalCardSlot: ReactNode; // 组合 ai/ApprovalCard，主确认钮恒为唯一霁青蓝焦点
}

export interface C3RevokeConfirmationCardProps {
  readonly fiberId: string;
  readonly decisionState: "pending" | "in_flight" | "settled" | "stale" | "rejected";
  readonly confirmButtonTone?: "primary"; // 已锁定 #P2 = A（中性墨黑/珠白；红钮备选 B 已退役，实心红严守彻底遗忘）
  readonly folderDisplayName: string;
  readonly currentTermSummary: string;
  readonly activeRunCount: number;
  readonly savedFilesPreservedHint: string;
  readonly onConfirmRevoke: () => void; // 0ms 切 in_flight，不直发网络请求
  readonly onKeepCurrent: () => void;
  readonly scopeDetailsSlot?: ReactNode;
}

export type FourControlKind = "stop" | "revoke" | "undo" | "forget";

export interface FourControlActionDescriptor {
  readonly kind: FourControlKind;
  readonly label: string;
  readonly timingBadge: string;
  readonly effectSummary: string; // 严禁出现模型运行费用
  readonly boundaryNote: string;
  readonly enabled: boolean;
  readonly disabledReason?: string;
  readonly onTrigger: () => void;
}

export interface IrreversibleForgetDialogProps {
  readonly open: boolean;
  readonly targetName: string;
  readonly externalCopyBoundaryNote: string;
  readonly submitting?: boolean;
  readonly onArchiveInstead: () => void;
  readonly onCancel: () => void; // 初始焦点强制锁此项，禁默认回车触发销毁
  readonly onConfirmForget: () => void;
}
```

### 2.5 无障碍、响应与 Do / Don't
- **无障碍**：`IrreversibleForgetDialog` 严格复用阶段 2 `AlertDialog`（`role="alertdialog" aria-modal="true"`、背景 `inert`、`z: 59 / 60`、禁用点击暗幕误关、初始焦点锁定「取消」按钮并显示 `:focus-visible` 霁青蓝外偏环、禁用全局回车提交危险动作、关闭后 100% 归还焦点）；
- **响应（`1280 / 728 / 390`）**：四分控制矩阵在桌面采用 2×2 清晰对照，`< 600px` 移动端切单列纵向堆叠，弹窗底栏按钮满宽可触（`≥ 44px`）；
- **Do**：单焦点 `ApprovalCard` 主确认钮始终使用唯一霁青蓝；清晰区分「归档」与「彻底遗忘」；撤回冲突时明示哪些文件已恢复、哪些因手改已原样保留；
- **Don't**：严禁在未托付单次卡中预选长期权限；严禁在任何日常权限/停止卡中显示模型运行费用或单次额度上限；严禁使用红绿灯四重彩框胶囊。
