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
