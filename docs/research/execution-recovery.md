# 执行与恢复实验 · 2026-12-22

**建议先验证扩展 S2，暂缓引入 Pi Env 与 Pi Durable。** 两者具备有用的终端和恢复能力。当前证据仍要求 Silan 自己维护授权、撤权、效果对账、手改保护和派生数据清理。尚无降低总维护成本的证据。此结论不批准替换引擎、改内核、分库或删除 VM。

## 对照条件

基线 `930c732`。原实验使用 Linux arm64、Node 26.13.1、候选包 `@earendil-works/pi-durable` 与 `@earendil-works/pi-env` 1.11.0。隔离目录内准备两份冬季刊稿件和一份核对说明，以本地追加记录模拟印厂通知。模型响应由脚本指定，实际运行进程、SQLite、文件写入与强制中断。不同方案的故障点各自注入，不能用来排名整体任务成功率。

[内置 S2](../../packages/ports/src/executor/s2-adapter.ts#L66)经 ModelPort 使用 pi-ai。禁用外部执行器后 S2 仍可暂停待确认，[外部 Pi](../../packages/ports/src/executor/pi-adapter.ts#L116)则被拒绝。两条路径独立。

| 路径 | 直接观察 | 另加逻辑与未解问题 |
| --- | --- | --- |
| S2 | 确认后断开续跑 SSE，落盘改动还在，模型调用取消。挂起期间强杀再重启，确认只写一次，重复答复被拒。单独的内核外部效果样例经对账确认一次 | 实验把订阅取消与任务停止分开后，重连可补 12 条事件。此扩展未进生产。内核版本失效能拦截写入，不能证明显式托付、续租与运行中撤权 |
| 局部 Pi Env | 保留终端可重连。仅关闭连接，250 ms 内写入计数从 2 到 6。守护进程中断后返回未知结果，磁盘已有一次写入 | 显式关闭终端后计数保持 6。仍需按授权关联进程、处理临时输出、保存可撤回的旧版本。远程设备未验 |
| Pi Durable + Pi Env | 取消观察后任务继续。挂起强杀后再次打开仍等待，重复信号去重。已写未回执的重放结果见下表 | 暂停信号不能替代授权重验。需同时约束模型调用与工具、主动取消运行。撤出还要导出历史、核对费用和未决效果 |

## 已写未回执

[精简复现](pi-replay.mjs)只测试 Durable 的本地重放。脚本创建临时 SQLite 与一份记录文件，子进程在追加后、返回工具结果前自行中断。重开同一提交，按下表规则继续，逐次计数。没有真实外发。

| 配置 | 恢复动作 | 最终记录数 |
| --- | --- | --- |
| `unsafe` | 中断结果返回给脚本模型，脚本明确请求重试一次 | 2 |
| `safe` | 运行时自动重放 | 2 |
| `safe` + 额外记录 | 以 `api.memo` 保存效果键，写前查同一份记录 | 1 |

第三行仅覆盖串行重放，未验证并发原子性或真实收款方的幂等支持。第一行的第二次执行由脚本触发。未知结果应先查询凭据。

在仓库根运行。只在临时目录安装实验依赖，需要可访问 npm 的隔离环境。完整三方案结果来自原实验，此脚本只复核上表。

```sh
experiment=$(mktemp -d)
cp docs/research/pi-replay.mjs "$experiment/"
(
  cd "$experiment" || exit 1
  npm install --no-save --ignore-scripts @earendil-works/pi-durable@1.11.0 @earendil-works/pi-ai@1.11.0 @earendil-works/pi-schema@1.11.0 @earendil-works/chord@1.11.0 &&
  node pi-replay.mjs
)
```

## 数据与退出

原实验在 S2 单空间清理后，指定数据目录未检出样本明文。Pi Env 的超长输出可产生临时明文。Durable 的 SQLite 在 reset 后仍能从 WAL 检出样本。按 Space 整库清理不能证明单个 Bot、跨来源摘要、索引及快照能选择性遗忘。未测试物理介质恢复。

重新考虑接入的条件是同一授权、预算和正常入口下，真实跨机完成任务，能核对未知结果，撤权后无新增写入或外发，删除一个来源后派生副本不再可读，移除组件后仍能打开成果、撤回并恢复。记录升级、适配和测试成本。生产浏览器、真实云模型、SSH、实付与长周期运行均未验收。

参见[选型条件](../architecture/TECH_STACK.md#33-pi-components-and-s2-evaluation)、[交接样例](../plans/agentic-os.md#先试一次交接)与[下一步](../architecture/ROADMAP.md#direction-review)。

## A3 运行中任务现状实测补遗 · 2026-12-23

**实测范围与可复现步骤（真实运行）**：基线 `930c732` 加当前工作区，Linux arm64、Node `v26.15.1`。在独立 `mktemp -d` 隔离 `HOME` 与 `--data-dir` 内，经正常本地入口 [bin.ts](../../apps/cli/src/bin.ts) 启动真实 daemon 进程（`daemon start --data-dir <tmp> --port 0 --json`），通过 `PUT /api/settings/model` 注册本地回环受控 OpenAI 兼容流式模型（`local-scripted/scripted-a3`，计价 `$10/$30` 每百万输入/输出 token，不改生产代码、不接真实云模型）。每个对照新建独立个人空间与合成动态笔记《工作核对说明》（初始 `revision: 1`），经 `POST /api/runtime/turn`（`stream: true`、`explicitWeight: "heavyweight"`、显式 `conversationId`/`taskId`）执行同一件三步任务：步骤 1 调 `note_patch_blocks` 落盘 `rev 1 → 2`（上报 `1000/200` tokens、`$0.016`）；步骤 2 先流式输出首段 `text_delta` 后保持在途，再写 `rev 2 → 3`（`$0.0225`）；步骤 3 输出结案答复（`$0.021`）。所有中断均精确发生在步骤 1 已落盘且步骤 2 已发首块 `text_delta` 的在途窗口。

| 对照场景 | 实测身份（`turnId` / `runId` / `attemptId`） | 落盘笔记版本 | `turns` / 轨迹 / `executor_attempts` | `spend_records` 与记录缺口 | 是否重复与结果 |
| --- | --- | --- | --- | --- | --- |
| 正常完成 | `turn_74c5647e-…` / `run_turn_74c5647e-…` / `att_4ce22ce8…`（`task_normal`） | `1 → 2 → 3` | `turns=1`、`s2_trace_*.enc.json` 存在、`completed` | 3 条（`$0.0595`），`runtime.turn` 已落盘 | 0 次中断、0 重复 |
| 仅中断 SSE 观察（销毁客户端 TCP 套接字，未调停止接口） | `turn_a1967ea0-…` / `run_turn_a1967ea0-…` / `att_8e85e110…`（`task_drop_sse`） | 停在 `rev 2`（步骤 1 留盘） | `turns=0`、`conversations=[]`、无 `s2_trace`、无 `runtime.turn`；仅内部表记 `failed_dirty` | 2 条：步骤 1 `$0.016` + 步骤 2 活动估算 `$0.02621`（`2606/5` tokens，缺 `usage_origin` 列） | 断连 4 ms 后上游模型即被中止；以同参数重发产生新 `turn_3b2254ef-…` 无去重，仅靠 `baseRevision: 1` 冲突挡住重插，总费用升至 5 条（`$0.10171`） |
| 用户显式停止（在途探针） | `turn_8c0311cb-…` / `run_turn_8c0311cb-…` / `att_c08f378d…`（`task_stop_probe`） | 放行后 `1 → 2 → 3` | 同正常完成 | 正常落盘（探针额外入队 1 条 `follow-up` 触发第 4 次模型调用） | **无独立服务端停止操作**：在途探测 `POST /api/spaces/:id/s2/runs/:runId/{stop,cancel}` 与 `/api/runtime/{runs,turns}/:id/stop` 均 `404`，同时 `/follow-up` 返回 `202` 证实运行态仍活跃 |
| 进程重启 · `SIGKILL`（PID `2080970 → 2081043`） | `turn_f8e40208-…` / `run_turn_f8e40208-…` / `att_8397243f…`（`task_sigkill`） | 停在 `rev 2` | `turns=0`、无 `s2_trace`；**重启后 `executor_attempts` 永久残留 `status='running'` 且 `ended_at_ms=null`** | **仅 1 条（`$0.016`）；已流式收包的步骤 2 费用完全漏记** | 重启后未自动续跑、0 重复；`steer` 返回 `404 RunNotActive` |
| 进程重启 · `SIGTERM`（PID `2081105 → 2081219`） | `turn_b5355c07-…` / `run_turn_b5355c07-…` / `att_4b18069b…`（`task_sigterm`） | 停在 `rev 2` | `turns=0`、无 `s2_trace`、`daemon.close()` 收敛为 `failed_dirty` | 2 条（`$0.016` + 估算 `$0.02621`，仍缺 `usage_origin`） | 重启后未自动续跑、0 重复；用户面历史仍不可见已落盘改稿 |

**首个因果断点与源码核对（实测 + 源码推断）**：
1. **观察断开直接杀死执行**：[http-bridge.ts#L459-L463](../../apps/daemon/src/http-bridge.ts#L459-L463) 与 [#L505-L508](../../apps/daemon/src/http-bridge.ts#L505-L508) 在响应流关闭时中止 `ac` 并取消 SSE reader，经 [runtime.ts#L450](../../apps/daemon/src/routes/runtime.ts#L450)、[#L535](../../apps/daemon/src/routes/runtime.ts#L535) 与 [single-turn-fallback.ts#L449-L455](../../apps/daemon/src/runtime/single-turn-fallback.ts#L449-L455) 触发 `turnAbort.controller.abort()`，使“离页断线”在 4 ms 内终止 S2 执行。
2. **缺少独立停止原语**：[routes/s2.ts#L583-L586](../../apps/daemon/src/routes/s2.ts#L583-L586) 仅提供 `/steer` 与 `/follow-up`；前端 [useThreadStream.ts#L57-L63](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/useThreadStream.ts#L57-L63) 与 [#L180-L188](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/useThreadStream.ts#L180-L188) 的切页、卸载与点击停止共用 `clearActiveStream()` 取消客户端请求，服务端无法区分观察断开与用户显式停止。
3. **成败落盘不对称与重启孤儿**：[executor-turn-bridge.ts#L500-L508](../../apps/daemon/src/runtime/executor-turn-bridge.ts#L500-L508) 与 [runtime.ts#L531-L535](../../apps/daemon/src/routes/runtime.ts#L531-L535) 仅在正常完成时写入 `s2_trace`、`chat_turns` 与 `runtime.turn`；[attempts.ts#L50-L61](../../apps/daemon/src/stores/attempts.ts#L50-L61) 既无 HTTP 查询路由也无启动对账，`SIGKILL` 后既残留 `running` 僵死记录，也丢失在途步骤的 [model-port.ts#L316-L368](../../packages/ports/src/model/model-port.ts#L316-L368) 费用结算；[mappers.ts#L410-L425](../../apps/daemon/src/stores/mappers.ts#L410-L425) 的 `spend_records` 未区分实报与估算且不绑定 `runId`/`turnId`；[basis.ts#L50-L76](../../apps/daemon/src/runtime/basis.ts#L50-L76) 的 `RuntimeTurnBodySchema` 无请求幂等键。

**A3 后台运行最小约束**：① 执行生命周期与 HTTP/SSE 观察解耦，断连只退订不中止，重连按游标补齐状态与产物版本；② 新增独立 `stop` 接口，与观察断连、撤权、撤回及遗忘严格分离，且显式停止保留已落盘版本与明确中断态；③ `/api/runtime/turn` 支持客户端幂等键并持久化运行态记录，禁止盲重放；④ 启动阶段对孤立 `running` 运行态执行对账标记 `interrupted` 并关联已落盘效果与账本；⑤ 在途模型调用记账保留预占/估算来源标识（`reported`/`estimated`/`unsettled`）与 `runId`/`turnId` 关联，供重启后诚实披露费用缺口。

**未测范围**：真实浏览器切页/锁屏/休眠行为、真实云端模型与流式计费、挂载文件 `files_patch_batch` 写入中段硬杀、显式目录托付/到期续租/运行中撤权传播、以及外部不可逆动作结果未知对账，均未在本补遗实测。
