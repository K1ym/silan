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
