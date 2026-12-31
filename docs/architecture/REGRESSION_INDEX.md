# Silan 回归事故索引（Regression Index）

> **机械门禁文档**：由 [regression-index.test.ts](../../tests/regression-index.test.ts) 与 [documentation.test.ts](../../tests/documentation.test.ts) 持续校验。
> 每条高危回归必须绑定 1 行根因摘要与至少 1 个真实存在的含断言回归测试相对链接，严禁引入 [BRAND_GUIDELINES.md §5](../brand/BRAND_GUIDELINES.md) 所列历史禁用词。

| 编号 | 故障域 / 回归标题 | 一行根因摘要 | 机械回归测试 |
| :--- | :--- | :--- | :--- |
| `REG-001` | A1 回执与动态笔记保真 | 直写或批写未统一发射单调版本 `note.updated` 事件，或相邻块保存时误降级 `surface` 块结构 | [a1-note-events.test.ts](../../tests/a1-note-events.test.ts) |
| `REG-002` | A2 单批只读恢复 | 刷新或重进后未能只读找回有效暂停点，或多入口重复提交导致同一暂停纤程被重复执行 | [a2-turn-recovery.test.ts](../../tests/a2-turn-recovery.test.ts) |
| `REG-003` | A3 单目录撤权即停与离页重启收敛 | 撤权未按 `activeMountRoots` 精准过滤目录（或漏掉未上报目录 fail-closed 中止），以及离页/主动停重启后错误续跑 | [a3-workspace-grants.test.ts](../../tests/a3-workspace-grants.test.ts) · [a3-detached-runs.test.ts](../../tests/a3-detached-runs.test.ts) · [a3-stop-run.test.ts](../../tests/a3-stop-run.test.ts) · [b3-taint-kek-shred-governance.test.ts](../../tests/b3-taint-kek-shred-governance.test.ts) |
| `REG-004` | A4 单笔记原件直达与手改保真 | 回执遗漏 `touchedNotes` 原件引用，导致人工手改后再次委托未重读最新修订版本 | [a4-note-refs.test.ts](../../tests/a4-note-refs.test.ts) |
| `REG-005` | B1 跨执行器有限历史接续 | `S2 ↔ Pi ↔ Codex` 跨执行器切换时缺少有界有限历史透传，造成上下文断片与重复发问 | [b1-executor-history.test.ts](../../tests/b1-executor-history.test.ts) |
| `REG-006` | 全路径敏感凭据写入与导出保护 | 仅凭裸 `scanner.scan()` 漏拦编码变体与窄 `sk-` 凭据，且笔记/剪藏/执行器输出/导出边界未统一接入真实 `OutboundLeakFirewall` | [memory-secret-governance.test.ts](../../tests/memory-secret-governance.test.ts) · [b3-taint-kek-shred-governance.test.ts](../../tests/b3-taint-kek-shred-governance.test.ts) |
| `REG-007` | `v05-s2` 浏览器契约 `Buffer` 泄露 | `packages/contracts/src/v05-s2.ts` 残留 Node 全局 `Buffer.byteLength`，破坏纯浏览器契约编译安全 | [g1-contracts-freeze.test.ts](../../tests/g1-contracts-freeze.test.ts) · [boundary.test.ts](../../tests/boundary.test.ts) |
| `REG-008` | Ring-1.5 二维正交污点折叠与外发升级 | 中间件与 S2 内核硬编码 `L_public` 且 MCP 硬编码 `["space_context"]`，同回合空间私有叠加外部不可信未能升级外发确认与 `egress_log` | [b3-taint-kek-shred-governance.test.ts](../../tests/b3-taint-kek-shred-governance.test.ts) |
| `REG-009` | KEK 24h 可控续租与锁屏清零 | 长会话超过 24h 触发 `LeaseExpired` 缺少受控续租路径，且锁屏或闲置超时若未调用 `kernel.zeroAllKeks()` 会残留内存密钥字节 | [b3-taint-kek-shred-governance.test.ts](../../tests/b3-taint-kek-shred-governance.test.ts) · [physical-edges.test.ts](../../tests/physical-edges.test.ts) |
| `REG-010` | 跨 Space 派生数据彻底遗忘 | 遗忘源 Space 后，存活空间内的派生对话与 FTS、跨区 S2 轨迹/恢复快照、`derived_from` 派生记忆向量及画布拷贝文本残留明文字节 | [b3-taint-kek-shred-governance.test.ts](../../tests/b3-taint-kek-shred-governance.test.ts) |
| `REG-011` | `/resume` 响应越界字段破坏冻结 `S2ResumeResponseSchema` | `buildResumeResponseEnrichment` 在 `/resume` 响应体错误附加 `pyramidSummary`，违背冻结 `.strict()` 契约 | [a4-detached-resume.test.ts](../../tests/a4-detached-resume.test.ts) · [be-w1-integration.test.ts](../../tests/be-w1-integration.test.ts) |
| `REG-012` | Outbox 60s 合批缺少生产定时/回合边界冲刷与紧急队头饥饿 | 开启 `enableDetachedRuns` 后未挂载 `.unref()` 周期冲刷与回合边界冲刷，且 `>64` 普通积压会拖慢 `immediate_approval` 0ms 直通 | [a3-outbox-delivery.test.ts](../../tests/a3-outbox-delivery.test.ts) · [be-w1-integration.test.ts](../../tests/be-w1-integration.test.ts) |
| `REG-013` | 网页剪藏先落盘后扫描导致非空空间明文凭据驻留 | 剪藏接口在入库后再扫描且仅在单条时删除，改为 `beforePersist` 落库前阻断并在读取路径清洗 URL 凭据 | [b3-taint-kek-shred-governance.test.ts](../../tests/b3-taint-kek-shred-governance.test.ts) |
| `REG-014` | 二维污点报错信道逃逸与 `space_private` 只读远程 MCP 静默外发 | 外部不可信工具抛错未并入污点且 `space_private` 经 `readOnlyHint: true` 远程 MCP 未升级 Ring-0 2PC 与 `egress_log` | [b3-taint-kek-shred-governance.test.ts](../../tests/b3-taint-kek-shred-governance.test.ts) · [be-w1-integration.test.ts](../../tests/be-w1-integration.test.ts) |
| `REG-015` | KEK 原地续租残留旧 32B 内存缓冲与 `sessionUnlocked: false` 未锁死 | 重复注册 KEK 未清零被覆盖的旧内存缓冲且 `sessionUnlocked: false` 未立即 `lock()`，并发续租缺少 `lockEpoch` 隔离 | [b3-taint-kek-shred-governance.test.ts](../../tests/b3-taint-kek-shred-governance.test.ts) |
| `REG-016` | S2 `/resume` 续跑回复绕过 `inspectExecutorOutputPayload` | 续跑回复与笔记 `sourceRef`/网关配置未统一接入凭据输出守卫，导致续跑路径凭据落库与回传 | [b3-taint-kek-shred-governance.test.ts](../../tests/b3-taint-kek-shred-governance.test.ts) |
| `REG-017` | 跨执行器水位锚点误判与 90/10 委派凭据租约顺序错位 | 子串匹配吞掉短指令续接增量且 Codex 续跑清空历史；协作 90/10 配模在租约/记账之后解析，且延迟粉碎漏发墓碑事件 | [b1-brain-sessions-active-work.test.ts](../../tests/b1-brain-sessions-active-work.test.ts) · [b1-delegation-guards.test.ts](../../tests/b1-delegation-guards.test.ts) · [b3-taint-kek-shred-governance.test.ts](../../tests/b3-taint-kek-shred-governance.test.ts) |
| `REG-018` | 记忆证据和生效区间 | 字面判断难以区分本人决定与引述，临时选择混入长期偏好。上下文在生效前和到期瞬间仍可能采用该约束 | [memory-distill-real-phrasing.test.ts](../../tests/memory-distill-real-phrasing.test.ts) · [memory-correction-journey.test.ts](../../tests/memory-correction-journey.test.ts) |
| `REG-019` | Markdown 往返破坏交互块 | 编辑相邻段落再导回时，解析器将未动的交互块渲染结果拆成标题和表格，丢失原始结构 | [artifact-continuity-journey.test.ts](../../tests/artifact-continuity-journey.test.ts) |
| `REG-020` | Wiki 改名后旧标题仍显示已解析 | 目标页更新时仅尝试连接悬空链接，未撤销已失效的标题匹配 | [artifact-continuity-journey.test.ts](../../tests/artifact-continuity-journey.test.ts) |
| `REG-021` | 未批准批次回执误报已保存 | 回执聚合将批次计划涉及的笔记计入已落盘成果，重启后仍误报 | [run-handoff-journey.test.ts](../../tests/run-handoff-journey.test.ts) |
| `REG-022` | 普通进度挤占长期约束 | 工作摘要的用户原文保护标记被同时当作约束依据，导致手写日志在上下文尾部重复出现 | [w2a-hysteresis-compaction.test.ts](../../tests/w2a-hysteresis-compaction.test.ts) |
| `REG-023` | S2 配方未执行却通过复核 | 评分只查调用名称与独立测试，漏查配方执行结果和最后一次批准写入后的复验 | [s2-v2-wave4.test.ts](../../tests/s2-v2-wave4.test.ts) |
| `REG-024` | 运行中更正跨轮丢失 | 会话记录和提炼只接收初始请求，实际送达的更正在近期轨迹退出后丢失，旧偏好仍被沿用 | [steer-followup-continuity.test.ts](../../tests/steer-followup-continuity.test.ts) |
| `REG-025` | 暂停后继续执行时沿用过时规则 | 恢复时复用暂停前的上下文，且再次压缩没有保留当前约束和任务局部附言 | [s2-resume-reliability.test.ts](../../tests/s2-resume-reliability.test.ts) |
| `REG-026` | 长会话无提示丢失早期依据 | 历史固定加载最近 12 轮，未按模型窗口分配预算，且动态上下文在预算中被重复计算 | [s2-prior-history-window.test.ts](../../tests/s2-prior-history-window.test.ts) · [model-profile-s2-budget.test.ts](../../tests/model-profile-s2-budget.test.ts) |
| `REG-027` | 将本地读取权限用于跨设备派发 | 仅检查空间访问权限无法判断调用者能否外发原件，也无法确定计算端收到的是用户指定的版本 | [storage-compute-journey.test.ts](../../tests/storage-compute-journey.test.ts) |
| `REG-028` | 未知费用误报免费 | 标成已知的缺失或全零费率被当成免费声明，掩盖了预算无法核实的事实 | [model-profile-s2-budget.test.ts](../../tests/model-profile-s2-budget.test.ts) |
| `REG-029` | 首次模型请求在压缩后丢图 | 一旦出现压缩检查点，即使本轮原消息仍在，执行器也不再给它附上图片 | [model-profile-s2-budget.test.ts](../../tests/model-profile-s2-budget.test.ts) |
| `REG-030` | 关闭附注后仍带出翻案理由 | 附注查询遵守开关，但活动条目额外追加原因时未检查同一开关 | [space-activity-journey.test.ts](../../tests/space-activity-journey.test.ts) |
| `REG-031` | 失败续跑将另一窗口手改归为助手成果 | 仅凭版本增长推断已提交，未检查本次实际写入证据 | [s2-resume-reliability.test.ts](../../tests/s2-resume-reliability.test.ts) |
| `REG-032` | 委派给不同接收方时误附父会话原话 | 网关按精确标识查找供应商，委派层却忽略大小写，比对结果与实际接收方不一致 | [s2-async-subtask-journey.test.ts](../../tests/s2-async-subtask-journey.test.ts) |
| `REG-033` | 长事件流漏掉空间新稿 | 取最新记录时从头扫描，到上限后把读取位置推进到尚未检查的末尾 | [space-activity-journey.test.ts](../../tests/space-activity-journey.test.ts) |
| `REG-034` | 续跑时附件片段丢失或与已撤回记忆混淆 | 快照把来源不同的内容拼成一段文字，仅凭正文标题无法确定哪部分属于附件 | [s2-resume-reliability.test.ts](../../tests/s2-resume-reliability.test.ts) |
| `REG-035` | 开轮过早截断或换模型时丢失上限 | 工作窗口重复折算，初次装载沿用压缩后目标，切换执行器时没有区分请求上限与主模型容量 | [model-profile-s2-budget.test.ts](../../tests/model-profile-s2-budget.test.ts) |
| `REG-036` | 暂停后扩大记忆范围或沿用旧脱敏结果 | 未保存显式请求上限，只比较新旧动态上下文，忽略实际历史消息 | [s2-resume-reliability.test.ts](../../tests/s2-resume-reliability.test.ts) |
| `REG-037` | 子任务超过数量或内存预算 | 将资源权重当作任务数量，不同执行器也未按实际预留量合计内存 | [s2-async-subtask-admission.test.ts](../../tests/s2-async-subtask-admission.test.ts) |
| `REG-038` | 跨轮压缩检查点失源或串主体读取 | 压缩产物丢失运行时来源标记后与用户原话混淆，且折叠工具输出未隔离同一会话中的不同协作者主体 | [s2-compaction-continuity.test.ts](../../tests/s2-compaction-continuity.test.ts) |
| `REG-039` | 单次请求上限下调模型全局工作窗口 | 调用方显式收紧单轮上下文触发压缩时，校准器误将调用方限额当作模型自身容量反馈并收窄后续默认预算 | [s2-resume-reliability.test.ts](../../tests/s2-resume-reliability.test.ts) · [model-budget-calibration-failover.test.ts](../../tests/model-budget-calibration-failover.test.ts) |
| `REG-040` | 外部执行器丢弃共享工具桥认证与只读提示 | 外部 CLI 默认剥离 MCP 子进程鉴权变量并将缺省注解视为破坏性工具，导致共享工具列表为空或无法调用 | [external-cli-shared-tools.test.ts](../../tests/external-cli-shared-tools.test.ts) |
| `REG-041` | 跨窗口活动暴露私有子任务或重复接回自回声 | 活动投影未按个人空间发起方过滤异步子任务标识，且恢复提交产生的事件在紧邻下一轮触发重复接回 | [space-activity-handoff-journey.test.ts](../../tests/space-activity-handoff-journey.test.ts) · [space-activity-journey.test.ts](../../tests/space-activity-journey.test.ts) |
| `REG-042` | 重启后混淆待执行队列与结果未知的在途子任务 | 未区分尚未派发的排队记录与已进入执行器的中断运行，可能遗漏已受理队列或错误重放未知副作用 | [s2-async-subtask-queue.test.ts](../../tests/s2-async-subtask-queue.test.ts) |
| `REG-043` | 跨节点受控写回覆盖采纳前手改或绕过主端提交 | 计算提案返回后原件在采纳前已被人修改，或外部直接调用节点内部版本读写任务绕过主端两阶段核验 | [storage-compute-writeback-journey.test.ts](../../tests/storage-compute-writeback-journey.test.ts) |
| `REG-044` | 受限沙箱内 Codex 包装脚本失联或出口桥连接复用报错 | 本地依赖路径优先命中 Node 包装脚本却未在沙箱内解析原生二进制，且沙箱代理复用半关闭的 Unix 套接字连接 | [external-cli-shared-tools.test.ts](../../tests/external-cli-shared-tools.test.ts) · [v05-waveE2-cli-handoff.test.ts](../../tests/v05-waveE2-cli-handoff.test.ts) |
| `REG-045` | 被拒超大工具参数或低令牌异常报错挤占后续上下文 | 校验失败的超大工具入参原样留在对话历史，且极低令牌报错把已知目录模型的工作窗口压至系统提示附近并折叠未读回查页 | [v05-waveE1-s2.test.ts](../../tests/v05-waveE1-s2.test.ts) · [s2-v2-wave4.test.ts](../../tests/s2-v2-wave4.test.ts) |
| `REG-046` | 开启全局价格上限后放行未知单价模型或子任务脱离父预算桶 | 遗留各处写死小额局部上限，开启预算时未在派发前拦截未知单价模型，且异步子任务未共享父回合 `taskId` 计费桶 | [a3-spend.test.ts](../../tests/a3-spend.test.ts) · [model-budget-calibration-failover.test.ts](../../tests/model-budget-calibration-failover.test.ts) · [s2-async-subtask-journey.test.ts](../../tests/s2-async-subtask-journey.test.ts) |
| `REG-047` | 暂停续跑期间更新空间规则或手工改盘未被续跑模型感知 | 续跑冻结暂停前 `spaceInstructions` 系统段且仅在拒绝分支按粗糙时间戳扫描挂载目录，遗漏暂停期规则变更与外部改稿 | [s2-resume-reliability.test.ts](../../tests/s2-resume-reliability.test.ts) |
| `REG-048` | 外部桥漏挂动态工具或跨节点暂存在主端留存原件副本且未拦本机专属路径 | 外部 MCP 桥缺少 `spreadsheet_write` 与动态扩展工具，主端拉取远端版本后未抹除完整原件副本且缺少 `localOnlyPaths` 前置围栏 | [external-cli-shared-tools.test.ts](../../tests/external-cli-shared-tools.test.ts) · [storage-compute-writeback-journey.test.ts](../../tests/storage-compute-writeback-journey.test.ts) |
| `REG-049` | 同块覆盖抹去历史作者归属或外部编辑器直改挂载盘漏入空间活动 | 活动投影依赖可变当前块归属并出现双重主体前缀，且绕过接口的挂载目录直改未与已确认效果去重后补记活动增量 | [space-activity-journey.test.ts](../../tests/space-activity-journey.test.ts) · [space-activity-handoff-journey.test.ts](../../tests/space-activity-handoff-journey.test.ts) |
| `REG-050` | 离线未配凭据的外部默认协作者启动失败或受限沙箱漏挂静态配置目录 | 未显式指定执行器时对无凭据默认宿主 CLI 跳过离线上下文降级，且 `bwrap` 桥接目录漏挂 `config/` 导致受限工作进程解析失败 | [v04-waveA-bots-disclosure.test.ts](../../tests/v04-waveA-bots-disclosure.test.ts) · [v05-waveE2-cli-handoff.test.ts](../../tests/v05-waveE2-cli-handoff.test.ts) · [model-budget-calibration-failover.test.ts](../../tests/model-budget-calibration-failover.test.ts) |
| `REG-051` | 大额全局预算被 `$100` 截断、并发外部子任务超支 `perTaskLimitUsd` 或续跑丢失 `taskId` 与跨供应商借价 | Ring-0 默认 `money=100` 与子任务/CLI 残留 `$100` 截断大额上限及无预算长期累计，并发无上限外部子任务未共享 `taskId` 预留且 `/resume` 漏存 `taskId`，Codex 跨供应商误套 OpenAI 目录单价 | [a3-spend.test.ts](../../tests/a3-spend.test.ts) |
| `REG-052` | 聊天回合正则猜记忆兜底与跨时区范围召回漂移 | 移除聊天回合 `planB2PostTurnDistillation` 正则兜底，确保暂停/禁用时 0 调用、0 写入，且跨时区日历与 `targetRef` 范围在续跑与压缩后保持隔离 | [memory-default-distill-recall.test.ts](../../tests/memory-default-distill-recall.test.ts) |
| `REG-053` | 多说话人记忆混淆与唯一支持记忆撤回残留派生副本 | 未按 `actor:*` 隔离说话人导致跨主体误报矛盾，或删除唯一支持记忆后未通过结构化溯源图级联清理 `LivingSynthesis`/Wiki/Playbook 及写入防复活墓碑 | [memory-p1-attribution-retraction-continuity.test.ts](../../tests/memory-p1-attribution-retraction-continuity.test.ts) |
| `REG-054` | 软策略补丁以结构合法冒充行为修复或引发负向翻转 | 单次暂停误触发提案或仅凭文本结构放行晋升，缺少零外部副作用三任务成对重放（`fixes >= 1 && breaks === 0`）与留出题零收益范围收窄 | [memory-p2-seams-rsi-replay.test.ts](../../tests/memory-p2-seams-rsi-replay.test.ts) |
| `REG-055` | 自主起草器越界修改硬锁、未定价网关污染状态或单臂 30s 硬超时截断 | 自主起草绕过服务端 `probeId` 租约/密钥扫描/同信任域锁定，或未定价网关 `402` 与硬编码 30s 超时污染提案状态并中断多步重放 | [memory-p25-seams-proposer.test.ts](../../tests/memory-p25-seams-proposer.test.ts) |
| `REG-056` | 多软组件冲突/膨胀失控、越权替代人类钉选锚点或回滚复活已删记忆 | 未拦截跨条款指令冲突与体积膨胀、`supersedesTargetIds` 覆盖 `pinned_by_human` 锚点，或回滚/Bot 遗忘复活失据旧修订与未脱敏遥测 | [memory-p3-seams-governance.test.ts](../../tests/memory-p3-seams-governance.test.ts) |
| `REG-057` | 跨模型退化泄漏、Failover 丢 `spaceBot.capCeiling`、`/verify-model` 遗忘复活或外部 CLI 轨迹 ReDoS | 切模与动态后台未跳过退化修订、Failover 丢权限上限/遥测错配、飞行中 `Forget` 重建 Ring-0/KEK、上游 `429/503` 误判 `breaks=1` 或路径清洗正则 $O(N^2)$ 回溯 | [memory-p4-cross-model-multikind-harness.test.ts](../../tests/memory-p4-cross-model-multikind-harness.test.ts) |
| `REG-058` | 笔记历史版本恢复降级人类块、泄露 Vault 密钥或遗忘残留快照字节 | 历史快照恢复绕过乐观锁与人类块保护、对非人类调用方返回未脱敏 Vault 密文，或 Bot/Space 遗忘未 0 字节粉碎 `note_revisions` 与来源关联 | [v059-note-revisions.test.ts](../../tests/v059-note-revisions.test.ts) |
| `REG-059` | 跨画布段落写穿绕过块级挂载隔离或漏发多画布 SSE 刷新 | `refBlockId` 引用投影/反查/写穿未按空间与块挂载边界隔离脱敏，或落库后未按空间隔离向多画布广播 `note.updated` | [v059-canvas-transclusion.test.ts](../../tests/v059-canvas-transclusion.test.ts) |
| `REG-060` | 执行策略热降级遗留活跃授权/在途任务或 `/api/health` 阻塞 SQLite | `explicit_default_b` 热降级未原子撤权与升纪元、热关闭离页未收尾在途尝试与队列，或 `/api/health` 退化为重查询而非 O(1) 内存读取 | [v059-execution-policy.test.ts](../../tests/v059-execution-policy.test.ts) |
| `REG-061` | 中文字体打包回退破坏 emoji 显示或引入外部网络字体依赖 | `@fontsource-variable/noto-serif-sc` CSS 转换范围失准影响非汉字字符回退或产生外部 CDN 字体请求 | [vite-cjk-fonts.test.ts](../../tests/vite-cjk-fonts.test.ts) |
| `REG-062` | Silan Connect 可选云接入绕过未绑定拒阻、重放 Relay 证明或明文泄漏隧道令牌 | 未绑定状态开放 `/api/t3-connect/*`、未拦截 `jti` 重放、通过 CLI 明文参数暴露 `cloudflared` 令牌、或破坏本地免登录闭环 | [v06-cloud-connect.test.ts](../../tests/v06-cloud-connect.test.ts) |
| `REG-063` | `@eremion/silan` npm 接管分发误降级覆盖旧版 `1.3.1` 或未拦截篡改压缩包 | 打包脚本放行 `< 2.0.0` 版本号、启动器引入外部依赖、未对 `SHA256SUMS.txt` 篡改 fail-closed 拒阻或放行 tar 路径穿越 | [v06-npm-release.test.ts](../../tests/v06-npm-release.test.ts) |
