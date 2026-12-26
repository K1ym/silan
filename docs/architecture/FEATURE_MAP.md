# Silan Feature Map（产品全景功能地图）

> **交付记录**　9 个产品域，63 项功能。2026-12-22 复核共同工作现场、记忆、执行与授权、跨设备接续、画布和工具的证据。保留原编号与版本归属。先查[本轮顺序](ROADMAP.md#direction-review)，再用[交接任务](../plans/agentic-os.md#先试一次交接)核对实际体验。
>
> 以下状态只描述对应行的能力和入口（**2026-12-26 同步 · `BE-W6 @ bf5901f` 合入：后端七波 `G1 + BE-W1..W6 @ bf5901f`〔`Carbon (High)` 独立务实评审 R2 `APPROVE` 0/0/0、根目录 `npm test` `557/557` PASS、累计 7 波 Ring-0/1 零行改动〕+ Web 基线 `FE-W1..W3b @ ef6eecf` 已合入；独立分支 `feat/fe-v2-coss-studio` 前端方案 A 重装推进中〔未合入 `main`〕**）：主干已合入 G1 浏览器安全 `@silan/contracts`（`123` 事件 + `v057-space-recipe.ts` + `v06-federation.ts`）、七层[设计系统](../design/DESIGN_SYSTEM.md) Gate v2（`schemaVersion: 2`，`assets = 6 / tokens = 232 / components = 50`）、`FE-W1..W3b @ ef6eecf`（`packages/ui` `65/65`、`apps/ui-docs` Studio `0 chunk warnings`、`apps/web` **`80/80` PASS** + `test:e2e:g2` PASS，隔离输出 `.silan/dist-next/` 首屏 `282.51 kB` + 懒加载 `246.44 kB` `@xyflow/react@13.1.0`，零改动 `apps/web/dist/`）以及后端 `G1 + BE-W1..W6 @ bf5901f`（`BE-W6` 交付 `F-02.04` 跨空间结构联想、`F-02.09` 周期复盘、`F-01.02` 文件夹破冰、`F-01.09` 偏好校准直通双速试跑层、零依赖交互式 `silan tui`、`v0.6` `Tauri v2` 锁屏/托盘安全桥接与 `v1.0` 跨实例联邦委托 Ed25519 安全协议基座；生产默认维持 `legacy_trust_cell` / `enableDetachedRuns=false` / 主动触发默认关闭 / 联邦默认禁用回环）；前端方案 A（`Tailwind CSS v4` + `coss ui` + `shadcn Base` + `Dice UI` 原生 Base UI + `Tiptap v3` + `prompt-kit` + `Streamdown/Shiki` + `SmoothUI / Motion Primitives`，不用 `Vercel AI Elements`、零 `@radix-ui/*`）正在独立分支推进中；方案 A 验收、单次真云模型冒烟、真机实测与 Lev 切流决策前，既有线上 staging `fd0f6d0`（`apps/web/dist/`、`:4731`、`/home/ubuntu/.silan-data`）原样保留，表中 Web 路径与“全栈交付”仍指向 `fd0f6d0` 历史交付面，旧 Web 测试与回归不得冒绿。版本发布、接口存在或局部测试通过，都不能单独证明跨入口的完整旅程。已证实的限制与尚未实测的范围分开记录。
>
> 主理人按编号调整版本和优先级，设计与研发按同一编号核对交互、关联 PR 和验收用例。
> **状态图例**：`[x]` 已按当前范围交付 · `[~]` 部分交付或用户旅程未验收（范围与缺口见对应行） · `[ ]` 规划待建 · `[⏸]` 数据门控长期任务
> **优先级图例**：`P0` 存活必做 · `P1` 核心护城河 · `P2` 进阶增强

---

## 总览：各版本功能落点分布（按原目标版归档，实际交付以下表状态为准）

| 产品域 | 功能数 | `v0.1/0.1.1` | `v0.2` | `v0.3` | `v0.4` | `v0.5` | `v0.6` | `v1.0` *(含 `S3` 筹备)* |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`F-01` 上手、空间与日常工作区** | 9 | — | 4 | 5 | — | — | — | — |
| **`F-02` 跨事大脑、记忆与认知成长** | 9 | — | 6 | 3 | — | — | — | — |
| **`F-03` 多模态、全域搜索与外部连接** | 7 | — | 1 | 4 | 2 | — | — | — |
| **`F-04` 移动端与 Silan 输入法生态** | 6 | 1 *(独立仓)* | — | 4 | 1 | — | — | — |
| **`F-05` 中立模型路由、深推理与协作者** | 8 | — | 3 | — | 5 | — | — | — |
| **`F-06` 重型执行、按需研发台与多机节点** | 7 | — | — | — | 5 | 2 | — | — |
| **`F-07` 承诺账本、流程与团队/跨人协作** | 6 | — | — | 1 | — | 2 | — | 3 |
| **`F-08` 隐私与权限、凭据、费用与数据归属** | 7 | 1 | 3 | 3 | — | — | — | — |
| **`F-09` 正式交付、跨平台与远期小模型** | 4 | — | — | — | — | — | 3 | 1 |
| **合计** | **63** | **2** | **17** | **20** | **13** | **4** | **3** | **4** |

*(注：部分能力在较早版本落底层或基础版，后续版本补齐前端或扩展能力。**`v0.5.1`** 强化 `F-06.01` `S2` 执行核后端，**`v0.5.5`** 推进前端手感、`Today`、记忆 2.0/个人 Wiki 与无边画布/`SurfaceSpec` 后端，对应 Web 交互与端到端用户旅程逐项标明实证与缺口。)*

---

## `F-01` · 上手、空间与日常工作区（Workspace & Dynamic Notes）

| ID | 功能名 | 用户体验描述 | 入口面 | 目标版 | 优先级 | 状态 | 底层依赖/护栏 |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `F-01.01` | 60 秒冷启动与模型探测 | 首次打开自动发现本机已有 CLI/Key 或一步配好第一个模型，降低配置门槛 | 首次引导 / 设置 | `v0.3–v0.5` | `P0` | `[x]` 全栈交付 | 模型探针 + 本机无密钥真探活 + 一键拉取模型列表 |
| `F-01.02` | 第 1 分钟文件夹破冰 | 导入任意本地文件夹，第一轮即生成结构化总览与可执行清单 | 主工作区 | `v0.3–v0.4` | `P0` | `[~]` 后端（含 `BE-W6` 3 条领域中立建议闭环）与 CLI 已交付，Web 入口未接入 | [破冰服务](../../apps/daemon/src/services/cognition-onboarding.ts) · [路由](../../apps/daemon/src/routes/cognition-onboarding.ts) · [CLI](../../apps/cli/src/commands-v03-cognition.ts#L449) · [单测](../../tests/be-w6-cognition-onboarding.test.ts) |
| `F-01.03` | 新一代 Agent OS 主工作区 | 将动态笔记、进行中的代理、待确认事项与对话按清晰主次组织在一屏 | 桌面/手机 Web | `v0.4–v0.5` *(手感与画布/动态 UI 增强 `v0.5.5`)* | `P0` | `[x]` 已交付工作区与 `Today` 的基础布局。重进接手与画布界面另验 | [执行页](../plans/agentic-os.md) · [工作台](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/space/FolderWorkbench.tsx#L65) · [历史映射](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/daemonMappers.ts#L385) |
| `F-01.04` | 空间（Space）全生命周期 | 为事项或长期任务建立文件夹式空间（无需代码目录），跟踪推进、暂停、完成与归档 | 主工作区 / CLI | `v0.2–v0.4` | `P0` | `[x]` 全栈交付 | 空间记忆、凭据隔离与归档/唤醒 |
| `F-01.05` | 本地文件夹挂载与直接读写 | 直接读取和修订本地 PDF/文档/表格/代码，产出直接落盘原文件夹 | 主工作区 / CLI | `v0.2–v0.4` | `P0` | `[~]` 后端/CLI/S2 文本及 `BE-W5` 原生 PDF/`.xlsx` 双向读写与可撤回批次已交付，Web 仍限只读预览 | 路径白名单 + 禁 `secretsDir` · [文件端口](../../packages/ports/src/fs/plain-folder-port.ts#L44) · [S2 办公文档工具](../../apps/daemon/src/s2/office-document-tools.ts) · [单测](../../tests/be-w5-s2-office-asr.test.ts) · [Web 预览](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/components/workbench/FilePreviewStage.tsx#L31) |
| `F-01.06` | 动态笔记原位共写 | 与 Silan 并排编辑同一篇动态笔记，改动边界清晰、不覆盖人工编辑，支持双向导出 Markdown | 主工作区 | `v0.3–v0.4` *(无边画布与活卡片融合 `v0.5.5`)* | `P0` | `[~]` 支持直接编辑和保护手改。交回后自动刷新待验，`surface` 块转换可能丢类型。画布与报价仅验证后端 | `base_revision` + Tiptap v3 · [笔记测试](../../tests/v03-notes.test.ts) · [画布接口](../../apps/daemon/src/routes/canvases.ts#L285) · [报价存储测试](../../tests/quote-tool-journey.test.ts) · [块适配](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/noteBlockAdapter.ts#L68) |
| `F-01.07` | 对内可逆先执行 + 一键安全撤回 | 在明确授权范围内直接改稿，标注改动，支持一键撤回且不覆盖外部手改 | 主工作区 / CLI | `v0.2–v0.5` | `P0` | `[~]` 可撤回并保留手改，默认单/双文件批改仍 5/6、6/6 暂停，显式范围授权与撤销未验收 | [新空间实测](../../tests/authorization-journey.test.ts) · [授权与续办计划](../plans/authorization-journey.md) |
| `F-01.08` | 对外/不可逆单卡确认 | 发邮件、付款、外发或修改公开仓库推至最后一步，落 1 张清晰确认卡，确认后收折为一行 | 主工作区 / 手机 | `v0.2–v0.4` | `P0` | `[~]` Ring-0 确认卡、外发暂存与 `BE-W3` 后端人类主权付款/订阅/提预算 Ring-0 `irreversible` 2PC 确认流已交付，新前端确认卡与真实支付渠道待验 | Ring-0 `Authorized` · [支付确认流](../../apps/daemon/src/connectors/payment-approval.ts) · [确认卡](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/ApprovalCard.tsx) · [派发返回](../../apps/daemon/src/s2/resume-runner.ts#L375) · [时间线回执](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/S2ExecutionTimeline.tsx#L136) |
| `F-01.09` | 偏好校准 · 单维对照小样 | 难以描述偏好时提供 2–3 组单维对照样本供选择，结果自动沉淀进该空间偏好 | 主工作区（偏好项） | `v0.3–v0.4` | `P2` | `[~]` 后端（含 `BE-W6` 直通 `BE-W2` 双速试跑层）与 CLI 已交付，Web 界面未接入 | [偏好校准服务](../../apps/daemon/src/services/cognition-onboarding.ts) · [路由](../../apps/daemon/src/routes/cognition-onboarding.ts) · [CLI](../../apps/cli/src/commands-v03-extra.ts#L148) · [单测](../../tests/be-w6-cognition-onboarding.test.ts) |

---

## `F-02` · 跨事大脑、记忆与认知成长（Brain, Memory & Cognitive Growth）

| ID | 功能名 | 用户能干什么（一句话体验） | 入口面 | 目标版 | 优先级 | 状态 | 底层依赖/护栏 |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `F-02.01` | 零配额处境感 | 每次开口她已知道你刚改过哪份文件、当前目标、卡点和临近到期项，免重述背景 | 全对话隐式生效 | `v0.2–v0.4` | `P0` | `[~]` 已组装文件变化、目标和承诺。普通对话未传入阻碍项，不能保证自动带回卡点 | [对话装配](../../apps/daemon/src/routes/runtime.ts#L231) · [阻碍项来源](../../packages/cognition/src/situation.ts#L407) |
| `F-02.02` | 清窗/换模型不掉智 | 长期研究清窗或切另一家大模型后 1 轮无缝接棒，不丢关键约束与否定词 | 全空间隐式/可看 | `v0.2–v0.4` | `P0` | `[~]` 已验证用显式摘要恢复上下文。新对话首轮曾漏掉例外与草稿，主动查证和换模型后的完整接续待验 | 六栏 `Living Synthesis` · [单测](../../tests/v02-cognition.test.ts#L187) · [跨对话实测](../../tests/decision-continuity.test.ts) · [上下文装入](../../apps/daemon/src/routes/runtime.ts#L281) |
| `F-02.03` | 判断史与翻案自动停旧单 | 记住“当初为何选 A 拒 B 及成立前提”；新事实推翻前提时提醒重审并作废旧审批 | 主工作区 / 复盘 | `v0.2–v0.4` | `P1` | `[x]` 全栈交付 | `Deliberation` + Ring-0 `authority_epoch` |
| `F-02.04` | 零共同词跨领域结构联想 | 不同空间哪怕没有任何共同关键词，也能认出底层同构问题并提示；不命中则静默 | 主工作区 / 便签 | `v0.2–v0.4` | `P1` | `[~]` 后端（含 `BE-W6` 跨空间结构映射 + 密级/遗忘硬隔离与 `OutboundLeakFirewall`）、对话隐式注入与 CLI 已交付，Web 展示入口未接入 | `TensionCard` 30 谓词 · [联想服务](../../apps/daemon/src/services/cognition-onboarding.ts) · [路由](../../apps/daemon/src/routes/cognition-onboarding.ts) · [对话注入](../../apps/daemon/src/routes/runtime.ts#L264) · [单测](../../tests/be-w6-cognition-onboarding.test.ts) |
| `F-02.05` | 五作用域白盒记忆与主脑披露治理 | 全局/空间/对话/协作者私有舱/协作者空间舱分层归属；Silan 主脑统筹向下最小披露，每轮回答附带清晰记忆引用 | 主工作区 / 协作者主页 / 记忆面 | `v0.2–v0.4` *(Memory 2.0 × 个人 Wiki `v0.5.5`)* | `P0` | `[x]` 五种作用域与披露控制已交付。混合检索与 Wiki 已有后端，Web 入口和换种说法后能否接续另验 | `L0/L1/L2` + `disclosure.ts` · [后台提炼](../../apps/daemon/src/services/memory-wiki.ts#L554) · [Wiki 路由](../../apps/daemon/src/routes/wiki.ts#L75) · [混合检索测试](../../tests/v055-memory-hybrid.test.ts) |
| `F-02.06` | 形式化遗忘（归档降权与按需唤醒） | 将旧记忆或已完结空间归档降权，退出日常活跃上下文以保持洁净，需要时仍可按需检索唤醒 | 记忆面 / 空间 / CLI | `v0.2–v0.4` | `P0` | `[x]` 全栈交付 | 归档态 + 权重衰减 + 活跃上下文过滤 + 按需唤醒 |
| `F-02.07` | 空闲自动整理与一键撤销 | 空闲期自动补摘要、合重复、沉经验（每日费用封顶），低风险可按批撤销，冲突进入待审队列 | 后台 / 记忆面 | `v0.3–v0.4` *(自动定时巡航 `v0.5.5`)* | `P1` | `[~]` 后端接口、CLI 与 `BE-W4` 低打扰空闲自动整理定时巡航（日花费硬封顶 + 按批撤销）已交付，Web 触发/撤销入口待实机验收 | Idle Consolidation + 成本硬上限 · [空闲巡航调度](../../apps/daemon/src/services/idle-cognition-scheduler.ts) · [接口](../../apps/daemon/src/routes/memory-consolidation.ts#L50) · [CLI](../../apps/cli/src/commands-memory.ts#L279) · [单测](../../tests/be-w4-idle-cognition-margins.test.ts) |
| `F-02.08` | 边注（Margin Note） | 合上草稿、目录新增材料或到期时静默复算或查漏，停留在页边不改正稿，忽略两次自动归档 | 动态笔记页边 | `v0.3–v0.4` *(手感打磨 `v0.5.5`)* | `P1` | `[~]` 手动触发、Wiki 冲突生成与 `BE-W4` 三类后端静默自动触发（草稿关闭、目录变动、承诺到期，`<=5%` 配额与忽略两次归档）已交付，新前端页边体验待实机验收 | 本地先碰撞 + 空闲 `<=5%` 配额 · [自动触发调度](../../apps/daemon/src/services/idle-cognition-scheduler.ts) · [触发接口](../../apps/daemon/src/routes/daily.ts#L489) · [Web 页边](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/NoteEdgeMargins.tsx#L100) · [单测](../../tests/be-w4-idle-cognition-margins.test.ts) |
| `F-02.09` | 周期复盘与认知成长视图 | 按周或按项目回顾关键判断、被印证或被推翻的前提与待跟进事项，沉淀长期判断力 | 复盘视图 | `v0.3–v0.4` | `P1` | `[~]` 后端（含 `BE-W6` 预算受控复盘草稿生成与 0 自动外发）与 CLI 已交付，Web 复盘视图未接入 | [复盘服务](../../apps/daemon/src/services/cognition-onboarding.ts) · [路由](../../apps/daemon/src/routes/cognition-onboarding.ts) · [CLI](../../apps/cli/src/commands-v03-cognition.ts#L425) · [单测](../../tests/be-w6-cognition-onboarding.test.ts) |

---

## `F-03` · 多模态、全域搜索与外部连接（Multimodal, Search & Connectors）

| ID | 功能名 | 用户能干什么（一句话体验） | 入口面 | 目标版 | 优先级 | 状态 | 底层依赖/护栏 |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `F-03.01` | 多模态原生解析与复算 | 直接丢进截图/图片、长 PDF 扫描件、Excel/CSV 表格，读原件、抓底表并核验数字 | 主工作区 / CLI | `v0.2–v0.5` | `P0` | `[~]` 后端图片/CSV/文本、`BE-W3` 压缩/UTF-16BE/扫描 PDF 与零依赖 OOXML `.xlsx` 线性解析及 S2 沙箱复算已双签，Web 文件上传界面待 `FE-W3` 接入 | [解析器](../../packages/ports/src/model/multimodal.ts#L313) · [表格端口](../../packages/ports/src/model/spreadsheet-port.ts) · [Web 附件发送](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/daemonTurnDispatch.ts#L271) |
| `F-03.02` | 语音备忘与会议录音成纪要 | 丢入语音或会议录音，自动转写清理口语、提炼核心决议与承诺项挂进空间 | 主工作区 / 手机 | `v0.3` | `P1` | `[~]` `BE-W5` 已交付开箱 `AsrProvider`（OpenAI 兼容 Vault 取 Key + 本机 `whisper.cpp` 安全 `execFile`）及语音成动态笔记/双向承诺后端与 CLI，真实云 ASR/本机实测与 Web 界面待验 | 可插拔 `AsrProvider`（未配诚实报 `asr_unconfigured`）· [ASR 适配器](../../packages/ports/src/audio/asr-providers.ts) · [单测](../../tests/be-w5-s2-office-asr.test.ts) |
| `F-03.03` | 全域搜索 `Cmd+K` | 一条搜索框毫秒级检索全部对话、动态笔记正文、文件摘要、记忆、承诺与判断史 | 全局快捷键 | `v0.3–v0.4` | `P0` | `[x]` 全栈交付 | SQLite CJK Trigram FTS5 + `cmdk` + 跨空间脱敏 |
| `F-03.04` | 桌面系统级全局呼出 | 在电脑任何软件里按快捷键呼出浮条：问一句、改选中文字、全局语音成文、扔剪贴板 | 桌面全局浮层 | `v0.3`(路由) / `v0.6`(桌面浮层) | `P1` | `[~]` `/api/quick-summon` 含 SSE 已交付(桌面热键待 `v0.6`) | `/api/quick-summon` SSE + `apps/desktop` 快捷键 |
| `F-03.05` | 网页与文章一键剪藏 | 浏览器一键把网页、长文、帖子连出处扔进指定空间成为只读素材 | 浏览器扩展 / 链接 | `v0.3`(服务端) / `v0.6`(扩展) | `P1` | `[~]` 后端与 CLI 已交付，Web 剪藏入口与浏览器扩展待 `v0.6` | 防 SSRF 抓取 + SHA-256 去重 · [接口](../../apps/daemon/src/routes/sovereignty.ts#L235) · [CLI](../../apps/cli/src/commands-v03-sovereignty.ts#L120) |
| `F-03.06` | 邮件与日历原生连接器 | 查真实日程空闲、盯对方回信变化、按上下文草拟回复停在发送前一步 | 连接器 / 空间 | `v0.4–v0.5` | `P1` | `[~]` 后端/CLI 同步与草拟确认、Web 连接管理与日历展示已交付，Web 草稿发送界面与实邮发信核对未验收 | `imapflow`/`tsdav`/`oauth4webapi` · [草稿派发](../../apps/daemon/src/routes/connectors.ts#L504) · [测试](../../tests/v04-waveD2-email-calendar.test.ts#L418) |
| `F-03.07` | 主流工具 MCP 一键挂载 | 挂载 GitHub / Linear / Notion / 飞书等 MCP 工具，读工具直通、写工具强制风控确认 | 设置 / 空间 | `v0.4` *(并入 S2 `v0.5.1` W3)* | `P1` | `[x]` 全栈交付 | `@modelcontextprotocol/sdk` + 写审批门 |

---

## `F-04` · 移动端与 Silan 输入法生态（Mobile & `silan-ime`）

| ID | 功能名 | 用户能干什么（一句话体验） | 入口面 | 目标版 | 优先级 | 状态 | 底层依赖/护栏 |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `F-04.01` | Silan 输入法独立离线可用 | 不连 Silan 也是好用的 Android 中英 Rime 拼音 + 端侧流式语音输入法 | `K1ym/silan-ime` | 已完(M1–M4) | `P0` | `[x]` | 独立仓 289 测试、38MB APK |
| `F-04.02` | 输入法窄权限扫码配对 | 扫码连接本地 Silan 服务，仅授予 `ime:*` 最小权限（不接触文件或终端），随时一键停用 | 输入法 + 隐私与权限 | `v0.3`(服务端) / `v0.6`(真机联调) | `P0` | `[~]` 服务端/CLI/Web二维码已交付(Android M5真机待 `v0.6`) | 硬件绑定 ES256 DPoP + Ring-0 衰减令牌 + 30天续期 |
| `F-04.03` | 输入法连脑四项 AI 能力 | 按当前 App 语气语音成文、上下文补全、选中改写、框内询问 Silan 并附记忆引用 | 全手机 App 输入框 | `v0.3`(服务端) / `v0.6`(真机联调) | `P1` | `[~]` 服务端SSE已交付(Android M5真机待 `v0.6`) | `POST /api/ime/assist` SSE + 30ms 记忆检索 |
| `F-04.04` | 档位 B 打字入记忆与承诺捕获 | 默认关闭由用户手动开启；硬排除密码与银行页面；日常对话中答应的事项自动记录到承诺账本 | 输入法 → Silan | `v0.3`(服务端) / `v0.6`(真机联调) | `P1` | `[~]` 服务端收件箱已交付(Android M5真机待 `v0.6`) | `POST/DELETE /api/ime/events` + 敏感页黑名单 |
| `F-04.05` | 手机浏览器自适应接续 | 手机直连同一 Silan 宿主：随时记录想法与图片、查看长任务进展、确认或暂停操作 | 手机 Web / PWA | `v0.4–v0.5` | `P0` | `[~]` `390px` 响应式 Web 与事件游标已交付，PWA 清单、对话传图与跨设备长任务接续未验收 | 单调投影游标 · [网页入口](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/index.html) · [流中断逻辑](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/useThreadStream.ts#L54) · [续办计划](../plans/authorization-journey.md#3-离开后能接续停止仍有效) |
| `F-04.06` | 电脑合盖/关机轻待命中继 | 电脑离线时由可选轻待命节点收消息、挂提醒、接暂停令，电脑上线后自动接手重活 | 后台基础设施 | `v0.4` | `P1` | `[~]` `BE-W3` 后端已双签零落盘盲中继单活 `replaced`（close `4001`）与离线盲密 `STANDBY_MESSAGE`/`STANDBY_STOP`/`STANDBY_ACK`，两台真机跨网唤醒接手待验 | `E2eeEnvelopeV1` · [中继服务](../../packages/ports/src/relay/standby-relay.ts#L73) · [CLI](../../apps/cli/src/commands-nodes.ts#L284) · [回环测试](../../tests/w3a-relay-takeover-node-artifacts.test.ts) |

---

## `F-05` · 中立模型路由、深推理与协作者（Model Routing, Reasoning & Agents）

| ID | 功能名 | 用户体验描述 | 入口面 | 目标版 | 优先级 | 状态 | 底层依赖/护栏 |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `F-05.01` | 中立模型路由与分层调度 | 自由接入 OpenAI、Anthropic、Gemini 及兼容接口，按任务复杂度自动选择轻量或主力模型，无厂商锁定 | 全局 / 设置 | `v0.2–v0.5` | `P0` | `[x]` 全栈交付 | `@earendil-works/pi-ai` + `ModelPort` + 4 类 `apiFormat` |
| `F-05.02` | 轻轮次低延迟护栏 | 简单问候与确认不挂载重工具、不破坏静态前缀缓存，1.5 秒内快速回应 | 全对话 | `v0.2–v0.5.1` | `P0` | `[x]` 全栈交付(`v0.5.1` W1 修复短句误裁 + `activate_tools`) | 分段保缓存 System Prompt + 按需工具展开 |
| `F-05.03` | 跨模型无损接续 | 模型 A 调研、模型 B 复核、模型 C 落地，额度用尽或切换模型直接延续上下文 | 主工作区 / CLI | `v0.2–v0.5` | `P1` | `[~]` 可在满足条件的检查点切换执行器。多模型连续调研、复核、落地的完整任务待验 | `HandoffBundleV1` + `Living Synthesis` · [切换实现](../../apps/daemon/src/runtime/executor-failover-runner.ts#L468) · [切换测试](../../tests/v05-waveE2-cli-handoff.test.ts#L555) · [跨对话测试](../../tests/decision-continuity.test.ts) |
| `F-05.04` | 协作者（Bot）一等公民、主页与空间挂载 | 与空间并列的具名协作者（拥有独立性格、私有记忆舱、默认模型/执行器与工具上限），支持 1v1 对话与空间内 `@` 召唤 | 侧栏 / 协作者主页 / 空间 `@` | `v0.4` | `P0` | `[x]` 全栈交付 | `bots` / `space_bots` + Ring-0 `cmp_bot_*` & 衰减 `CapToken` |
| `F-05.05` | 跨窗契约协同与多协作者证据分工 | 多工作线共享生效裁决并提示文件契约漂移（附域无关建议核验提示 `verifyHint`，不自动执行）；多协作者协同由外部真实证据、异构模型与预算门禁约束 | 空间 / CLI / 协作进展条 | `v0.3.1–v0.4` | `P1` | `[x]` 全栈交付 | `workstream_bindings` + `contract.changed`（`verifyHint`）+ `collaboration_runs` |
| `F-05.06` | 假设树证伪自动重规划 | 多步任务中查出新数据击穿原假设时，自动冻结失效下游换路、保住前序成果零重跑 | 长任务工作流 | `v0.4` | `P1` | `[x]` 全栈交付 | `plan_steps` 依赖图 + Ring-1 `handleTighten` |
| `F-05.07` | 内核级洁净室隔离执行原语（Kernel-Backed Clean-Room Isolated Run） | 通用 OS 原语：临时 Ring-0 隔离舱（`sensitive: true, indexInFts: false`）+ 全新 `attenuateCap` 只读闭包 + 可配置身份/路径脱敏 + 可选先封存后揭晓（揭晓默认自动碎毁原件与映射）+ 静默不广播计费 + 可恢复父子级联碎毁 + 字节级无干扰；**盲审 / 匿名简历初筛 / 魔鬼代言人 / 新鲜眼光读稿**均作为其上的用户可定制空间配方与引导模板，而非硬编码工程专属功能 | 任意空间配方 / CLI | `v0.4` | `P1` | `[x]` 全栈交付 | Ring-0 `cmp_isolated_*` + `sealed_runs` + `attenuateCap` + 级联碎毁 |
| `F-05.08` | 信任摊销与错误地形图 | 记录哪类任务曾出错；连续达标后自动降档核验省钱提速，出错立刻回高位重攒信任 | 后台自动 / 可审计 | `v0.4–v0.5` | `P2` | `[x]` 已交付（默认单文件上限，多文件默认批改见 `F-01.07`） | `capability_cells` + `TrustCell` · [单测](../../tests/v04-waveD1-trust-cells.test.ts#L34) · [复盘](../plans/authorization-journey.md#为什么以前的测试能通过) |

---

## `F-06` · 重型执行、按需研发工作台与多机节点（Execution, Dev Workbench & Nodes）

| ID | 功能名 | 用户能干什么（一句话体验） | 入口面 | 目标版 | 优先级 | 状态 | 底层依赖/护栏 |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `F-06.01` | `S2` 自有轻量执行核 | 拔掉全部外部编码 CLI 仍能独立跑通 80% 读长料、脚本复算与多文件共改闭环 | 后台核心循环 / 主工作区 | `v0.5` *(Harness v2 `v0.5.1`)* | `P1` | `[~]` `S2` 执行核后端与 23 项离线基准已交付(`b569b03`)，Web 暂停回执、重进恢复、离页续跑与真机人机接手未验收 | Ring-1 VM + 9 工具 ACI + 批量 2PC 撤回 · [续跑后端](../../apps/daemon/src/s2/resume-runner.ts#L155) · [Web 时间线](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/S2ExecutionTimeline.tsx#L39) · [W3/W4 测试](../../tests/s2-v2-wave3.test.ts#L830) · [离线基准](../../tests/s2-v2-wave4.test.ts#L732) |
| `F-06.02` | 托管浏览器与按需实时桌面协同 / 视觉测试 | `v0.4` 托管浏览器代跑腿；**`v0.7` 升维为按需调用的 Skydive 级跨应用实时桌面协同**（绝非 24/7 常驻监控）：Electron 内嵌浏览器一键接管 + 原生无障碍树/视觉双定位操作任意桌面软件 + 默认只读「看屏标注（Guide）」+ **前端/跨应用真实界面自动化视觉交互测试** + 动鼠标/双击 `Esc` 瞬时夺权，高危动作物理点击**待确认** | 空间 / 桌面悬浮标注 / 视觉测试 / 确认卡 | `v0.4`(基础) / `v0.7`(Skydive 级升维) | `P1` | `[~]` `v0.4` 托管浏览器基础已交付，`v0.7` 实时桌面协同与视觉测试待建 | `@playwright/mcp` + DOM 见证 + 风险门 · [Web 面板](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/components/workbench/ManagedBrowserPanel.tsx#L30) · [测试](../../tests/v04-waveC2-browser-mcp.test.ts#L224)（`v0.7` 桌面端口待建） |
| `F-06.03` | 代码空间按需辅助执行（仅代码空间可见） | 挂了代码仓才按需出现的轻量代码辅助：高亮 Diff、随时插话纠偏与同分支返工（不把 Silan 异化为重型 IDE 执行台） | 代码空间按需侧板 | `v0.4–v0.5` | `P1` | `[x]` 全栈交付 | 隔离 worktree + 二次确认持久化 + 持久化任务状态 |
| `F-06.04` | 空间可配置核验与洁净室评审配方 + 可插拔远端算力门禁 + 防泄密合入 | 按空间能力按需启用（保留 `isCodeSpace` 兼容字段并演进至可组合空间能力）：自由组合核验清单与 `F-05.07` 洁净室评审配方、接插任意远端算力门禁、过外发防泄密闸门一键快进合入 | 启用研发/算力能力的空间侧板 | `v0.4` | `P1` | `[~]` 核验清单、`bwrap` 沙箱、洁净室与 `BE-W5` 远端算力门禁执行 + 防泄密一键 `--ff-only` 合入后端/CLI 已交付，两台真机跨网与 Web 界面待验 | `sealed_runs` + `bwrap` + 防泄密门禁 · [远端门禁与合入](../../apps/daemon/src/services/remote-gate-merge.ts) · [核验路由](../../apps/daemon/src/routes/recipes.ts#L46) · [CLI](../../apps/cli/src/commands-remote-gate.ts) · [契约字段](../../packages/contracts/src/space-capabilities.ts#L102) |
| `F-06.05` | 多执行器自由混编 | 自由挂接并调度 Codex / Claude Code / Pi / Antigravity 作为重型执行器 | 代码空间 / 流程 | `v0.4–v0.5` | `P1` | `[x]` 全栈交付 | 薄 `ExecutorPort` + `--unshare-all` 隔离 + 零商业 SDK 硬绑定 |
| `F-06.06` | 多机算力执行节点 | 台式机、轻薄本与云 VPS 接入同一 Silan 实例，由高算力设备承接重型任务 | 节点调度 / 隐私与权限 | `v0.4` | `P1` | `[~]` 配对、租约派发、`BE-W3` 节点持久化单调硬拦/新令牌撤租与沙箱真实产物执行器已双签，Web 派发与两台物理真机跨网实测未验收 | [启动入口](../../apps/cli/src/commands-nodes.ts#L118) · [单调守卫](../../packages/ports/src/nodes/node-monotone-state.ts) · [沙箱产物执行器](../../packages/ports/src/nodes/sandboxed-artifact-handler.ts) · [单测](../../tests/w3a-relay-takeover-node-artifacts.test.ts) |
| `F-06.07` | 对外受控 Memory MCP | 允许外部工具（IDE/其他 Agent）经权限边界和访问审计按需读取指定空间记忆 | 外部 MCP 客户端 / 隐私与权限 | `v0.5` | `P2` | `[x]` 全栈交付 | `/mcp/memory` + 一次性 `slnmcp_*` 令牌 + `memory_access_log` 实时倒序审计 |

---

## `F-07` · 承诺账本、流程与团队/跨人协作（Commitments, Playbooks & Collaboration）

| ID | 功能名 | 用户体验描述 | 入口面 | 目标版 | 优先级 | 状态 | 底层依赖/护栏 |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `F-07.01` | 双向承诺账本（我来跟进 / 对方跟进） | 统一收纳「我来跟进」与「对方跟进」的双向承诺事项，区分四种跟进姿态，仅在真实变化时浮出 | 主工作区 / Today | `v0.3–v0.4` *(Today 主窗口升级 `v0.5.5`；联邦协议 `v1.0`)* | `P1` | `[x]` 全栈交付(单人态；`v0.5.5` 升入 `Today`) | `Commitment` 状态机 + 真实变化浮出门禁 |
| `F-07.02` | 高频高难可复用流程（Playbook） | 将周报复算、方案定制或发版巡检沉淀为可一键复用、自适应换路、带验收口径的流程 | 空间 / 流程库 | `v0.3`(首张) / `v0.5`(V2完整) | `P1` | `[x]` 全栈交付 | `PlaybookDefinitionV2` + 四类验收契约 + 反思提案 |
| `F-07.03` | 小团队共享空间（3–5 人协作） | 团队共享项目空间、流程、交付件与评审口径，但每个人的私人记忆与代理保持完全私有 | 共享空间 | `v0.5` | `P1` | `[x]` 全栈交付 | 共享/私有作用域硬隔离 + `E2eeEnvelopeV1` + 4 态诚实遗忘 |
| `F-07.04` | 跨主体个人 Silan 委托与交接 | 两位独立用户的 Silan 互相提议、交材料、确认收件、验收履行与标记争议 | 跨人交接视图 | `v1.0` | `P1` | `[~]` `BE-W6` 已交付后端 Ed25519 联邦委托协议基座与双真实 `createDaemon` 3 次 HTTP 交接，UI 与跨宿主物理机待 `v1.0` | [联邦契约](../../packages/contracts/src/v06-federation.ts) · [联邦服务](../../apps/daemon/src/services/federation-service.ts) · [路由](../../apps/daemon/src/routes/federation.ts) · [双实例测试](../../tests/be-w6-federation.test.ts) |
| `F-07.05` | 跨人入站主权防火墙 | 对方 Silan 发来的任何消息默认标为外部不可信声明，不能直接触发本地文件或命令 | 后台门禁 / 确认卡 | `v1.0` | `P0` | `[~]` Ring-0 底座与 `BE-W6` 入站验签/防重放/0 自动本地执行门禁已就绪（UI 与跨宿主实测待 `v1.0`） | Ring-0 `peer_asserted` + 能力门 · [联邦服务](../../apps/daemon/src/services/federation-service.ts) · [双实例测试](../../tests/be-w6-federation.test.ts) |
| `F-07.06` | 出站最小披露与隐私预算 | 跨人协作只披露约定的这一份交付物，私有底稿、内部权衡与报价底线零外泄 | 跨人发送确认 | `v1.0` | `P0` | `[~]` Ring-0 底座与 `BE-W6` `OutboundLeakFirewall` 出站最小披露 + 0 字节遗忘闭环已就绪（UI 与跨宿主实测待 `v1.0`） | Ring-0 `Export` 权 + 真实 `OutboundLeakFirewall` · [联邦服务](../../apps/daemon/src/services/federation-service.ts) · [双实例测试](../../tests/be-w6-federation.test.ts) |

---

## `F-08` · 隐私与权限、凭据、费用与数据归属（Privacy & Access, Cost & Sovereignty）

| ID | 功能名 | 用户体验描述 | 入口面 | 目标版 | 优先级 | 状态 | 底层依赖/护栏 |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `F-08.01` | 闭合微内核与四缝封底（`kernel-v0.1.1`） | 保障审批内容不可篡改、租约过期必停、终态不可重开、外部对账防重扣、崩溃自动对账 | 底层全站兜底 | `v0.1` + `v0.1.1` | `P0` | `[x]` 已封版 | `packages/kernel` 38 项 L2 + 红队 `APPROVE` |
| `F-08.02` | 零明文密钥库 | 独立安全凭据卡录入或外部密钥引用，原文不进入对话、大模型、SQLite 或同步，仅在执行时注入 | 对话卡 / 隐私与权限 | `v0.2–v0.4` | `P0` | `[x]` 全栈交付 | `0600` 原文库 + 内存临时租约注入 |
| `F-08.03` | 误贴密钥拦阻与全路径清扫 | 粘贴进输入框时自动拦截转存替换；若已误发，明确提醒前往平台轮换并清零本机残留 | 输入框 / 隐私与权限 | `v0.2–v0.5` | `P0` | `[x]` 全栈交付 | Aho-Corasick 扫描 + 流式脱敏 + 服务端原子清扫 |
| `F-08.04` | 隐私与权限中心 | 一屏看清已连接设备、输入法、协作者与 MCP 权限，以及记忆读取与文件改动审计，支持一键停用与显式彻底遗忘 | 隐私与权限 | `v0.3–v0.5` | `P0` | `[x]` 全栈交付 | `/api/privacy/audit`（默认倒序）+ 设备秒级吊销 + Ring-0 碎钥 |
| `F-08.05` | 透明费用账本与花费上限 | 按空间/任务实时查看 Token、缓存命中与花费，设置每日预算上限控制后台与代理开销 | 状态条 / 设置 | `v0.2–v0.4` | `P0` | `[x]` 全栈交付 | Ring-0 资源守恒配额 + `pi-ai` 计费 |
| `F-08.06` | 离线与限流优雅降级 | 断网时本地动态笔记、文件与记忆照常可读写；API 限流自动切备或给出清晰恢复指引 | 全站状态 | `v0.3–v0.4` | `P0` | `[x]` 全栈交付 | 本地优先存储 + 平实错误映射（0 堆栈/密钥泄漏） |
| `F-08.07` | 一键加密备份、换机恢复与开放导出 | 一键加密全量备份与换机无损恢复；随时导出开放 Markdown + JSON，数据完全归属本地 | 设置 / CLI | `v0.3–v0.4` | `P0` | `[x]` 全栈交付 | `VACUUM INTO` + `scrypt/AES-GCM` 归档 + 开放导出器（默认排除明文密钥） |

---

## `F-09` · 正式交付、跨平台与远期小模型（Delivery & Future `S3`）

| ID | 功能名 | 用户能干什么（一句话体验） | 入口面 | 目标版 | 优先级 | 状态 | 底层依赖/护栏 |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `F-09.01` | 桌面原生薄壳 | 双击即用的桌面 App（≤300 行壳载入同一 Web + 托管本地后台 + 托盘 + 全局语音键） | macOS/Win/Linux | `v0.6` | `P0` | `[ ]` | 评估 `Tauri v2` 替代 Electron（`BE-W6` 已交付锁屏/托盘安全桥接 [system-desktop.ts](../../apps/daemon/src/routes/system-desktop.ts) 与零依赖 `silan tui` [tui-workbench.ts](../../apps/cli/src/tui-workbench.ts)） |
| `F-09.03` | 多平台分发与数据安全自动更新 | 桌面安装包 + VPS 自部署 Docker，平滑自动更新且更新失败可无损回滚数据 | 发行链路 | `v0.6` | `P0` | `[ ]` | CI 打包签名 + 迁移前快照 |
| `F-09.04` | 全站双语与零黑话打磨 | 中英文文案全量对齐平实人话（0 数据库/分支黑话）、无障碍与全入口真机走查清零 | 全站 | `v0.6` | `P0` | `[ ]` | 全入口走查清单 + 禁词门禁 + 14 天主力门禁 |
| `F-09.05` | `S3` 本机小决策模型器官 | `v1.0` 起作为长期任务启动前置筹备（本地脱敏判卷数据收集与冻结回放集）；攒够稳定模式后挂入影子评估做分诊/张力抽取/类比预筛，不输云端才切主路 | 后台静默 | `v1.0` 起长期筹备 | `P2` | `[⏸]` | Ring-1 `ShadowTap` + 本地脱敏回放集（事实永不进权重） |

---

## 明确不做清单（Anti-Feature List · 防止需求回流膨胀）

以下事项明确**不在** Silan 产品版图内，未经 Lev 显式改判不得偷偷加回：
1. **不做重型 ERP 式配置后台与无外部真值的 AI 假群聊**——协作者以一等公民拥有克制的协作者主页、全域 `@` 召唤与白盒记忆披露规则；多协作者协同由外部真实事实、异构模型与预算门禁约束。
2. **不做微信 bot / 逆向协议抓取**——脆弱且存在封号风险；手机全 App 捕获统一走合规的 `silan-ime` M5。
3. **不做默认强制云账号登录与云端围墙花园**——本地优先、单机免登录全功能可用，中继与同步始终可选。
4. **不做在非代码空间里露出 Git / 分支 / 终端 / 门禁等工程界面**——研发工作台严格按需只在挂代码仓空间出现。
5. **不做字符级多人实时协同编辑（Google Docs 模式）与多主 P2P CRDT**——用单权威宿主 + 共享空间/流程解决真实协作。
6. **不做缺乏数据支撑的提前自训/部署本地小模型**——严格由真实判卷数据门触发。
7. **不做未经原型签字直接动工前端页面**——所有前端新增/改版一律先过 Lev 高保真原型确认。
