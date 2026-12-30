# P2 Rust 运行时成本本地工程评估

[四环架构与约束](../../AGENTS.md) · [路线图](ROADMAP.md#direction-review) · [架构取舍](ARCHITECTURE.md) · [技术栈](TECH_STACK.md#rust-evaluation) · [后端反馈报告](BACKEND_REVIEW_2026-12-28.md) · [研发与验收](../DEV_WORKFLOW.md)

**评估授权与范围（2026-12-29）**　本轮仅授权对 P2 后端引入 Rust 的运行时收益与跨进程代价做本地可复现工程评估，**未批准任何整体改写、内核变更、新依赖或生产代码改动**。所有对比实验均在系统隔离临时目录（`/tmp/silan-rust-eval-*`）内以合成双语数据与合成测试凭据离线运行，使用本机已有 `rustc -O`（零外部 crate、零 `unsafe`、零联网）与当前 Node 运行时，执行后由 `finally` 100% 清理临时目录，未触碰任何真实密钥或私有数据。

---

## 1. 本轮结论与明确建议

**本轮建议：不推进后端或 S2 链路的 Rust 改写，也不为主权历史检索新增 Rust 子进程或常驻侧车。** 维持当前 `apps/daemon` + `packages/*` 的 TypeScript/Node 架构与 Ring-0/1 冻结状态，优先在纯 TypeScript 内落地本轮全链路拆解定位出的两项确定性算法优化（`OutputRedactor` 百分号门控与加密轨迹正则批处理），并继续仅在薄 Ring-2 端口后复用已有成熟原生/Rust 部件（`doc-search.ts` 默认调用的 `rg`、`node:sqlite` FTS5、`node:crypto` OpenSSL 硬件加速加解密，以及 `v0.6` 桌面薄壳候选 `Tauri v2`）。

核心实测依据（实机隔离、同语义、规范化输出 **SHA-256 逐字节一致校验**，主基准 `N = 1,000` 轮对话 + `200` 份 `AES-256-GCM` 密文轨迹信封 + `12` 组多编码合成密钥）：

1. **字面/CJK 双语检索热路径差距仅 `1.25x–1.30x`，且直译易反向退化**：在预热驻留路径上（`N = 1,000` 轮 / `3.38 MiB` UTF-8，4 组双语查询），针对 CJK/UTF-8 缓冲复用优化后的标准库 Rust（`24.57 ms`，范围 `24.22–25.78 ms`）仅比直接调用仓库现有 TS 函数的 Node（`30.96 ms`，范围 `29.92–39.44 ms`）快 **1.26x**（单次查询绝对节省约 **1.60 ms**）；朴素直译 `str::to_lowercase()` 的 Rust 版本耗时 **159.60 ms**，反比 Node 慢 **5.16x**（`0.19x`）。
2. **维度 A（正则检索与抗回溯自动机对比）：常规查询 V8 JIT `Irregexp` 快于零依赖 Rust `PikeVM`，线性自动机的真实价值仅在病态回溯兜底**：
   - 在 `128` 条批处理常规双语正则热路径上（4 组双语正则，SHA-256 `3cb0425c69110bc6...` 逐字节一致），Node 真实 `regex-guard.ts` + V8 `RegExp` 总耗时 **`25.77 ms`**（`24.15–29.70 ms`），**快于**纯标准库无 JIT/SIMD 的 Rust Thompson NFA / `PikeVM`（**`41.65 ms`**，`41.56–41.94 ms`，比值 **`0.62x`**）；其中命中静态线性快路径 `R4_casefold_linear` 时，V8 原生 JIT `Irregexp` 仅需 **`1.23 ms`**，比字节码解释型 `PikeVM`（`10.41 ms`）快 **8.46x**。
   - 在病态回溯压力输入上，Node 依赖 `regex-guard.ts` 双层守卫截断保命：嵌套量词 `([a-z0-9_]+)+@` 被静态守卫在 **`0.34 ms`** 拒绝（`UnsafeRegexPattern`），6 量词多项式回溯 `.*哑光.*哑光.*哑光.*哑光.*哑光.*终审签字` 在 **`10.10 ms`** 触发 `node:vm` 超时回退（返回 `0` 条截断结果）；而 Rust `PikeVM` 无回溯爆炸，分别在 **`0.32 ms`**（64 条）与 **`133.84 ms`**（全量 1,000 轮）线性扫完并精确召回全部命中。若未来确需放开复杂正则而不牺牲事件循环安全，应按[技术栈](TECH_STACK.md)在进程内端口后接入成熟线性引擎（如 `re2`），而非外挂慢于 V8 JIT 的跨进程自研侧车。
3. **维度 B（密文轨迹解密 + 多密钥 `OutputRedactor` + 字面/正则全链路五段拆解）：真正的本地 CPU 大头是 TS 侧两处未门控/未批处理循环，而非语言本身或加解密**：
   - **① 密文解密/读取（200 份 `AES-256-GCM` + `HKDF-SHA256` 信封，`1.75 MiB`）**：Node `node:crypto` 调用 OpenSSL ARMv8 硬件指令仅需 **`18.70 ms`**（仅占 Node 全链路 **`2.1%`**），比零外部 crate 纯软件实现的标准库 Rust（**`33.57 ms`**）**快 1.80x（`0.56x`）**。
   - **② 多密钥脱敏扫描（`12` 组多编码合成密钥 → Aho-Corasick + `%XX` 扫描，语料脱敏产物 SHA-256 `e2b4a66af0f0df59...` 逐字节一致）**：Node 现仓 `OutputRedactor` 耗时 **`310.41 ms`**（占全链路 **`34.1%`**），Rust Aho-Corasick DFA + `%XX` 扫描耗时 **`108.39 ms`**（快 **2.86x**）。但同语义对照诊断证明：仅对不含 `%` 字节的字符串跳过 `%XX` 模式循环（输出 SHA-256 100% 一致），Rust 脱敏耗时即从 `108.39 ms` 骤降至 **`15.45 ms`**（**7.0x** 加速），说明 **86%** 的脱敏开销来自对无 `%` 文本空跑百分号编码模式，在 TS `OutputRedactor` 加一行 `text.includes("%")` 门控即可消除。
   - **④ 密文轨迹正则匹配**：Node 全链路正则耗时从 1,000 轮对话的 `25.77 ms` 暴涨至含 200 份轨迹后的 **`529.11 ms`**（占全链路 **`58.1%`**），而 Rust `PikeVM` 仅需 **`58.14 ms`**（快 **9.10x**）。根因并非 V8 正则慢，而是 [history-search.ts](../../apps/daemon/src/s2/history-search.ts#L581-L597) 对每条轨迹消息逐条调用 `findRegexMatchInText` → `vm.Script.runInContext`（3 条非线性正则共触发约 `1,800` 次 V8 看门狗定时器跨上下文进出，单次固定税约 `0.27 ms`），而 [turn-history-fts.ts](../../apps/daemon/src/stores/turn-history-fts.ts#L530-L545) 已按 `128` 条批处理。将轨迹消息同样改为 `128` 条批处理后即可在纯 TS 内消除约 `490 ms` 的 `node:vm` 固定税。
   - **⑤ 跨进程 IPC 传输**：在保持 Ring-0 KEK 留驻 Node 宿主进程（Node OpenSSL 解密后经 stdio 管道流式传给常驻 Rust 工作进程）的混合形态下，单轮套件仅序列化、管道传输与解析即固定消耗 **`30.74 ms`**（占混合总耗时 `248.87 ms` 的 **`12.4%`**），接近 4 题字面/CJK 打分总和（`33.55 ms`）且高于 OpenSSL 解密本身（`19.68 ms`）。在单次默认字面主权检索场景下，跨进程传输税直接抵消语言切换收益，且扩大明文跨进程暴露面与彻底遗忘同步复杂度。
4. **冷启动、内存与端到端占比边界不变**：空载启动（`--noop`）Rust 约 **`3.50 ms` / `1.82 MiB`** vs Node 加载实仓模块 **`137.80 ms` / `90.11 MiB`**（启动快 **39.4x**）；主权全链路峰值 `VmHWM` Rust 为 **`21.66 MiB`** vs Node **`160.88 MiB`**（省 **7.4x**）。该优势仅在**无需 Node 常驻的独立 CLI、桌面薄壳（`Tauri v2`）或端侧轻量节点**中可兑现；对已常驻 Node 的 `apps/daemon` 而言，外挂侧车只会净增内存。同时在[后端反馈报告](BACKEND_REVIEW_2026-12-28.md#L107-L109)实测的 `47,476 ms`（4 题 S2 在线任务）端到端时延中，模型推理仍占绝对主导。

---

## 2. 当前真实后端 TS 链路盘点与评估覆盖

按源码核对后端与长对话、主权检索、文件/节点索引相关的真实热点分布及本轮实测覆盖范围：

| 真实后端链路 | 源码位置 | 当前执行机制 | 本轮实测覆盖与选型说明 |
| --- | --- | --- | --- |
| **长对话零预言机字面/CJK 检索与双语打分** | [turn-history-fts.ts](../../apps/daemon/src/stores/turn-history-fts.ts#L21)、[#L391](../../apps/daemon/src/stores/turn-history-fts.ts#L391)、[#L648](../../apps/daemon/src/stores/turn-history-fts.ts#L648)；[fts.ts](../../packages/memory/src/fts.ts#L55)、[#L134](../../packages/memory/src/fts.ts#L134) | `redactText` 开启时不可依赖未脱敏 FTS5/BM25，必须拉取最多 `MAX_REGEX_SCAN_TURNS = 1000` 条轮次在内存执行双语分词、字面/词项/CJK 三元组匹配、覆盖率打分与 300 字居中摘要 | **基础主基准（第 4.2–4.3 节）**：三档规模 `N = 200 / 1,000 / 3,000` + 五种跨进程 IPC 形态，SHA-256 逐字节一致校验 |
| **历史正则检索与 ReDoS 预算守卫** | [history-search.ts](../../apps/daemon/src/s2/history-search.ts#L207)、[#L434-L481](../../apps/daemon/src/s2/history-search.ts#L434-L481)；[turn-history-fts.ts](../../apps/daemon/src/stores/turn-history-fts.ts#L507-L565)；[regex-guard.ts](../../packages/cognition/src/regex-guard.ts#L53)、[#L236-L306](../../packages/cognition/src/regex-guard.ts#L236-L306) | 静态拒绝嵌套量词/高分支乘积正则；对仅含 `<=1` 有界量词与交替的线性正则直跑 `nativeRe.exec`，其余经 `node:vm` `10 ms` 单批超时沙箱执行 | **新增维度 A（第 4.4 节）**：实仓 V8 + ReDoS 守卫对比零依赖 Rust Thompson NFA / `PikeVM`，覆盖 4 组双语正则与 2 组病态回溯压力输入 |
| **多密钥脱敏（`OutputRedactor`）与密文轨迹信封扫描** | [output-redactor.ts](../../packages/secrets/src/output-redactor.ts#L116-L175)、[#L280-L322](../../packages/secrets/src/output-redactor.ts#L280-L322)；[envelope-store.ts](../../packages/ports/src/effects/envelope-store.ts#L28-L103)；[history-search.ts](../../apps/daemon/src/s2/history-search.ts#L532-L654) | 每次 `searchSovereignHistory` 用 `HKDF-SHA256` + `AES-256-GCM` 解密最多 `MAX_SCANNED_TRACES = 200` 份 `s2_trace_*.enc.json`，并对原始轮次与轨迹消息执行多编码（原文/JSON/URL `%XX`/`%25XX`/Base64/移位 Base64）脱敏后打分去重 | **新增维度 B（第 4.5 节）**：实仓 `CompartmentEnvelopeStore` 生成 200 份密文轨迹 + 12 组多编码合成密钥，完整拆解 ① 解密、② 脱敏、③ 字面、④ 正则、⑤ IPC 五段耗时与占比 |
| **挂载目录文件检索** | [doc-search.ts](../../apps/daemon/src/s2/doc-search.ts#L181)、[#L230](../../apps/daemon/src/s2/doc-search.ts#L230) | 默认直接调用成熟外部 Rust 二进制 `rg`（`runRgOnTarget`），仅在无 `rg` 时回退 `runNodeSearch` | 生产默认路径已采用 `rg`；受 VFS 与页缓存 I/O 影响，不重复造轮子 |
| **执行节点目录盘点与 CSV 聚合** | [sandboxed-artifact-handler.ts](../../packages/ports/src/nodes/sandboxed-artifact-handler.ts#L276) | 目录遍历 + OpenSSL 原生 SHA-256；`aggregate_csv_table` RFC-4180 解析 | 哈希已走原生 OpenSSL，调用频次低于对话与主权历史检索 |
| **S2 长对话滞回压缩与向量 Top-K** | [s2-compaction.ts](../../packages/cognition/src/s2-compaction.ts#L80)；[embeddings.ts](../../packages/memory/src/embeddings.ts#L363) | 压缩边界切点估算；4 路展开 Int8 余弦扫描 | 压缩属个位数毫秒低频路径；`>20k` 向量阶段按[技术栈](TECH_STACK.md)既有决策采用 `sqlite-vec` |

---

## 3. 可复现实验设计与同语义硬校验

全部复现代码位于 `evals/runtime-cost/`，单命令自动创建 `/tmp/silan-rust-eval-*` 隔离目录、生成确定性双语语料与 `AES-256-GCM` 密文信封、离线执行 `rustc -O` 编译、运行五部分基准并在 `finally` 中完整删除临时目录（附 `fs.existsSync(tmpDir) === false` 断言）：

- 编排与五段统计入口：[run-history-search-eval.ts](../../evals/runtime-cost/run-history-search-eval.ts)
- Node 实仓被测工作进程：[node-worker.ts](../../evals/runtime-cost/node-worker.ts)（直接导入实仓 [fts.ts](../../packages/memory/src/fts.ts)、[regex-guard.ts](../../packages/cognition/src/regex-guard.ts)、[output-redactor.ts](../../packages/secrets/src/output-redactor.ts) 与 `node:crypto` `hkdfSync`/`aes-256-gcm`，密文信封由实仓 [envelope-store.ts](../../packages/ports/src/effects/envelope-store.ts) `CompartmentEnvelopeStore.saveCompartmentArtifact` 落盘生成）
- Rust 零外部依赖对照实现（纯 `std`、零外部 crate、零 `unsafe`）：
  - 主入口与 CLI/IPC 协议：[history-search.rs](../../evals/runtime-cost/history-search.rs)
  - 线性时间 Thompson NFA / `PikeVM` 正则引擎：[pikevm.rs](../../evals/runtime-cost/pikevm.rs)（支持 `|`、`(...)`/`(?:...)`、字符类/范围/取反、`\d\D\s\S\w\W`、`.`、`^`/`$`、贪婪与非贪婪 `? * + {m,n}`、大小写不敏感与 UTF-8 Unicode 码点匹配，预计算初始 NFA ε-闭包）
  - 多编码 `OutputRedactor`（256 路展平 Aho-Corasick DFA + 大小写不敏感 `%XX`/`%25XX` 扫描 + 最左最长区间合并）：[redactor.rs](../../evals/runtime-cost/redactor.rs)
  - 标准库 `SHA-256` / `HMAC` / `HKDF-SHA256` / `AES-256-GCM`（含 4-bit Shoup `GHASH` 表与常量时间 16 字节认证标签校验）：[crypto_aes_gcm.rs](../../evals/runtime-cost/crypto_aes_gcm.rs)
  - 主权检索聚合去重与严格 JSON 编解码：[sovereign.rs](../../evals/runtime-cost/sovereign.rs)、[json_wire.rs](../../evals/runtime-cost/json_wire.rs)

**单命令离线复现：**

```bash
node evals/runtime-cost/run-history-search-eval.ts
```

**全维度 SHA-256 逐字节同语义校验清单（实测全部 `PASS`）：**

1. **字面/CJK 检索（4 组双语查询 `Q1..Q4`）**：`N = 200`（`034e39f204720b22...`，命中 `7/16/7/0`）、`N = 1,000`（`f3ec1f0aa61373a6...`，命中 `20/20/20/0`）、`N = 3,000`（`54e41831d78a2066...`，命中 `20/20/20/0`）及全部 5 种 IPC 模式输出逐字节一致。
2. **维度 A 正则检索（4 组双语正则 `R1..R4`，`N = 1,000`）**：
   - `R1_code_alternation`（`REF-[0-9]+|ORD-[0-9]+`）：编号交替 + 字符范围 + `+` 量词（`linear: false`）
   - `R2_bilingual_span`（`(哑光|亮光).*?(打样|封面)`）：双语捕获分组交替 + 非贪婪跨词 `.*?`（`linear: false`）
   - `R3_optional_affix`（`(?:关键记录|例外说明)：.*?替代方案（?编号 REF-[0-9]+）?`）：非捕获前缀交替 + 全角括号前后缀可选 `?`（`linear: false`）
   - `R4_casefold_linear`（`(?:批次|编号) ref-[0-9]{2,3}`）：大小写折叠 + 有界量词 `{2,3}`，命中 `regex-guard.ts` 静态证明线性快路径（`linear: true`）
   - Node 与 Rust `PikeVM` 输出 JSON SHA-256 完全一致（`3cb0425c69110bc6...`，命中 `20/20/1/20`）。
3. **维度 B 主权脱敏语料与全链路检索（`1,000` 轮 + `200` 份 `AES-256-GCM` 密文轨迹 + `12` 组多编码合成测试密钥）**：
   - 覆盖明文、JSON 转义（`\"`、`\\`、`\n`）、混合大小写单重/双重 URL 百分号编码（`%2b`/`%2F`/`%253a`）、RFC-3986（`! ' ( ) *`）、表单 `+` 空格、标准/无填充/URL-safe Base64 与 3 字节移位对齐 Base64；
   - **全量脱敏后语料摘要一致**：Node（`node:crypto` + `OutputRedactor`）与 Rust（`crypto_aes_gcm.rs` + `redactor.rs`）对 1,000 轮 + 200 份解密轨迹脱敏后的全文本 SHA-256 逐字节一致（`e2b4a66af0f0df59...`）；
   - **零预言机安全不变量（`R2-B1`）一致**：直接用字面或正则检索活跃合成密钥明文/编码片段（`ZO1_raw_secret`、`ZO2_encoded_secret`），Node 与 Rust 均严格返回 `0` 命中，且正常业务命中摘要内的凭据均替换为 `[REDACTED:<NAME>]`；
   - **8 题主权混合检索输出一致**：4 题字面 + 4 题正则跨轮次、`toolCall`、`toolResult` 去重排序后的规范化输出 SHA-256 在 Node 进程内、Rust 独立进程、Rust `%` 门控诊断及 Node→Rust 混合 IPC 四种形态下全部逐字节一致（`13dc397425ab6474...`）。

---

## 4. 实测数据（中位数、范围、IQR、内存峰值与五段拆解）

### 4.1 运行环境与跨批次负载噪音记录

- **硬件与系统**：`Linux aarch64`（ARM Neoverse-N1，4 vCPU，23 GiB RAM）。
- **工具链**：Node `v26.15.1`；`rustc 1.100.0 (0ef1bc386 2026-11-09)`；全功能零依赖 Rust 二进制 `rustc -O` 离线编译耗时 `2.84 s`，产物体积 `4,893.7 KiB`。
- **三次独立运行负载对照**：历史 Pass 1（高负载 `7.20 → 6.07`）、Pass 2（中负载 `4.49 → 3.79`）与本轮补齐维度 A/B 后的完整复跑 **Pass 3（低负载 `0.25 → 1.39`）** 对照如下：

| 指标（主规模 `N = 1,000` 字面检索） | Pass 1（高负载 `7.20 → 6.07`） | Pass 2（中负载 `4.49 → 3.79`） | Pass 3（低负载 `0.25 → 1.39`，本轮全集） | 稳定性观察 |
| --- | --- | --- | --- | --- |
| Node 热路径 4 题总耗时（27 轮） | `32.55 ms`（`30.67–47.08`） | `31.01 ms`（`30.02–38.91`） | `30.96 ms`（`29.92–39.44`） | 中低负载下中位数偏差 `<0.2%` |
| Rust 热路径 4 题总耗时（27 轮） | `27.66 ms`（`24.58–57.29`） | `24.41 ms`（`24.10–27.13`） | `24.57 ms`（`24.22–25.78`） | 比值稳定在 `1.26x–1.27x` |

### 4.2 进程启动 vs. 单次冷跑 vs. 字面/CJK 进程内热路径（Pass 3）

| 场景与规模 | Node 中位数（范围 / IQR） | Rust `-O` 中位数（范围 / IQR） | Node / Rust 比值 | 峰值内存 `VmHWM`（Node / Rust） |
| --- | --- | --- | --- | --- |
| **空载进程启动** `--noop`（加载 `fts`+`regex-guard`+`redactor`，21 轮） | `137.80 ms`（`132.56–144.68` / `136.83–139.39`） | `3.50 ms`（`3.15–4.64` / `3.38–3.60`） | **39.4x** | `90.11 MiB` / `1.82 MiB` |
| **`N = 200`（`0.68 MiB`）冷跑 `--once`**（7 轮） | `157.36 ms`（`154.55–167.02` / `156.98–162.10`） | `13.45 ms`（`12.92–14.14` / `13.31–13.71`） | **11.7x** | — |
| **`N = 200` 字面热路径 4 题合计**（27 轮） | `6.95 ms`（`6.68–8.92` / `6.84–7.51`） | `5.57 ms`（`5.54–6.07` / `5.56–5.58`） | **1.25x** | `99.40 MiB`（堆 `10.77`） / `4.87 MiB` |
| **`N = 1,000`（`3.38 MiB`）冷跑 `--once`**（11 轮） | `202.61 ms`（`200.24–215.48` / `201.83–206.78`） | `45.83 ms`（`45.10–53.95` / `45.63–46.51`） | **4.42x** | — |
| **`N = 1,000` 语料读取与 JSON 解析**（11 轮） | `13.59 ms`（`13.04–14.24` / `13.40–13.83`） | `16.77 ms`（`16.35–17.47` / `16.66–16.90`） | `0.81x` | — |
| **`N = 1,000` 字面热路径 4 题合计**（27 轮，**主基准**） | `30.96 ms`（`29.92–39.44` / `30.41–33.22`） | `24.57 ms`（`24.22–25.78` / `24.43–24.72`） | **1.26x** | `110.08 MiB`（堆 `16.54`） / `8.79 MiB` |
| *对照：`N = 1,000` 朴素直译 `str::to_lowercase()`*（9 轮） | `30.96 ms`（同上） | `159.60 ms`（`159.10–160.16` / `159.46–159.84`） | **0.19x**（Rust 慢 5.16x） | — |
| **`N = 3,000`（`10.15 MiB`）冷跑 `--once`**（7 轮） | `299.67 ms`（`296.52–323.26` / `298.61–310.43`） | `124.65 ms`（`124.25–128.84` / `124.36–125.15`） | **2.40x** | — |
| **`N = 3,000` 字面热路径 4 题合计**（27 轮） | `90.58 ms`（`89.41–106.54` / `89.94–91.00`） | `69.58 ms`（`69.30–70.28` / `69.47–69.73`） | **1.30x** | `130.61 MiB`（堆 `35.01`） / `18.07 MiB` |

### 4.3 字面检索跨进程调用开销（Node 宿主 → Rust 进程，`N = 1,000`，4 题合计，Pass 3）

| 集成形态 | 轮次 | 4 题总耗时中位数（范围 / IQR） | 相对 Node 进程内 | 关键构成 |
| --- | --- | --- | --- | --- |
| **Node 进程内基线**（直接调 `fts.ts`） | 21 | `29.93 ms`（`29.45–30.22` / `29.62–30.03`） | `1.00x`（基准） | 零跨进程、零序列化 |
| **IPC-1a**：每次查询拉起 Rust + `JSON.stringify` 传 1,000 轮 | 7 | `145.74 ms`（`142.00–153.97` / `144.96–148.54`） | **0.21x（慢 4.87x）** | 4 次进程拉起 + JS 序列化 + 管道拷贝 + Rust 解析 |
| **IPC-1b**：每次查询拉起 Rust + 预序列化缓冲区 | 7 | `117.88 ms`（`106.26–124.60` / `109.33–122.01`） | **0.25x（慢 3.94x）** | 去除 JS `JSON.stringify` 后仍慢近 4x |
| **IPC-2a**：常驻无状态 Rust 进程 + 每次 `JSON.stringify` 传语料 | 11 | `115.61 ms`（`114.17–131.57` / `114.93–124.76`） | **0.26x（慢 3.86x）** | 消除 spawn 后，3.38 MiB×4 序列化与解析仍吞噬收益 |
| **IPC-2b**：常驻无状态 Rust 进程 + 预序列化缓冲区 | 11 | `90.95 ms`（`89.40–103.95` / `90.20–91.36`） | **0.33x（慢 3.04x）** | 仅管道传输 + Rust JSON 解析即约 `66 ms` |
| **IPC-3**：常驻有状态 Rust 进程（仅传约 80B 查询，首载 `21.58 ms`） | 25 | `25.41 ms`（`25.18–25.73` / `25.32–25.49`） | **1.18x（省 4.52 ms）** | 单次仅省 `1.13 ms`，但引入双进程状态与彻底遗忘同步负担 |

### 4.4 维度 A：正则（Regex）检索与抗回溯线性自动机对比（`N = 1,000` 轮，`3.38 MiB`）

**（1）常规双语正则热路径与跨进程对比（27 轮热路径，SHA-256 `3cb0425c69110bc6...` 逐字节一致；峰值 `VmHWM`：Node `102.44 MiB` vs Rust `8.38 MiB`）：**

| 正则查询 / 形态 | Node 执行分支（`regex-guard.ts`） | Node 中位数（范围 / IQR） | Rust `PikeVM` 中位数（范围 / IQR） | Node / Rust 比值 |
| --- | --- | --- | --- | --- |
| `R1_code_alternation`：`REF-[0-9]+|ORD-[0-9]+`（20 命中） | `linear: false`（`128` 条/批 `node:vm` 预算沙箱） | `9.47 ms`（`8.66–11.59` / `9.21–9.94`） | `10.53 ms`（`10.51–10.59` / `10.52–10.55`） | `0.90x` |
| `R2_bilingual_span`：`(哑光|亮光).*?(打样|封面)`（20 命中） | `linear: false`（`128` 条/批 `node:vm` 预算沙箱） | `9.90 ms`（`9.23–10.96` / `9.75–10.15`） | `10.43 ms`（`10.39–10.54` / `10.42–10.44`） | `0.95x` |
| `R3_optional_affix`：`(?:关键记录|例外说明)：.*?替代方案（?编号 REF-[0-9]+）?`（1 命中） | `linear: false`（`128` 条/批 `node:vm` 预算沙箱） | `5.18 ms`（`4.81–5.95` / `5.04–5.30`） | `10.13 ms`（`10.10–10.20` / `10.11–10.15`） | `0.51x` |
| `R4_casefold_linear`：`(?:批次|编号) ref-[0-9]{2,3}`（20 命中） | `linear: true`（直跑 V8 JIT `nativeRe.exec`） | `1.23 ms`（`1.14–1.74` / `1.19–1.27`） | `10.41 ms`（`10.38–10.54` / `10.40–10.44`） | **0.12x（Node 快 8.46x）** |
| **4 题正则套件合计（进程内热路径）** | 3 题 `node:vm` 批处理 + 1 题 V8 原生直跑 | **`25.77 ms`**（`24.15–29.70` / `25.41–26.57`） | **`41.65 ms`**（`41.56–41.94` / `41.61–41.72`） | **0.62x（Node 快 1.62x）** |
| **Regex IPC-2a**（常驻无状态 Rust + `JSON.stringify`，11 轮） | — | `25.77 ms`（Node 进程内基线） | `133.78 ms`（`132.16–134.77` / `133.39–134.31`） | **0.19x（慢 5.19x）** |
| **Regex IPC-3**（常驻有状态 Rust 仅传查询，25 轮） | — | `25.77 ms`（Node 进程内基线） | `44.56 ms`（`42.82–51.09` / `43.40–45.44`） | **0.58x（慢 1.73x）** |

**（2）病态回溯压力输入对比（9 轮交替运行，验证 Node 双层 ReDoS 守卫回退 vs Rust `PikeVM` 线性时间完成）：**

| 病态压力场景 | Node（`regex-guard.ts` + V8 `RegExp`）行为与耗时 | Rust（Thompson NFA / `PikeVM`）行为与耗时 | 结构性结论 |
| --- | --- | --- | --- |
| `P1_nested_quantifier_exp`：`/([a-z0-9_]+)+@/i`（64 条对抗输入，含 1 条真实命中） | **静态守卫拦截**（`rejected_static_guard`，避免 V8 指数级挂死），耗时 **`0.34 ms`**（`0.31–0.38`），返回 `0` 命中 | **线性完成扫描**（`completed_linear_pikevm`），耗时 **`0.32 ms`**（`0.31–0.33`），精确召回 **`1`** 条命中 | `PikeVM` 每个码点每条 NFA 指令最多访问一次，无需拒绝合法嵌套量词 |
| `P2_poly_backtrack_1000_turns`：`/.*哑光.*哑光.*哑光.*哑光.*哑光.*终审签字/i`（通过静态校验，扫描 1,000 轮高密度重复词语料，含 5 条真实命中） | **动态 `node:vm` 预算超时回退**（`guard_vm_timeout_fallback`，首批评测即触碰 `10 ms` 上限截断），耗时 **`10.10 ms`**（`9.89–11.18`），返回 `0` 命中（`truncated: true`） | **全量线性完成扫描**（`completed_linear_pikevm`，前导 `.*` 全程并行推进 NFA 状态集），耗时 **`133.84 ms`**（`131.92–135.76`，IQR `133.48–134.50`），精确召回全部 **`5`** 条命中 | Node `regex-guard.ts` 成功把最坏主线程阻塞钳制在 `~10 ms` 内，但代价是对病态多项式模式截断召回；线性自动机兼具确定性时延上界与完整召回 |

### 4.5 维度 B：主权历史检索全链路五段开销拆解（密文轨迹 + 多密钥脱敏 + 字面/正则 + IPC）

测试配置严格对齐 [history-search.ts](../../apps/daemon/src/s2/history-search.ts#L48-L53) 生产上限：`1,000` 轮原始对话（`3.39 MiB`）+ `200` 份由实仓 `CompartmentEnvelopeStore` 加密落盘的 `s2_trace_*.enc.json`（`1.75 MiB` 密文信封，`HKDF-SHA256` + `AES-256-GCM`）+ `12` 组多编码合成测试密钥（展开约 150 条字面模式与约 45 条 `%XX`/`%25XX` 模式）+ `8` 题主权检索套件（4 题字面 + 4 题正则）。脱敏语料（SHA-256 `e2b4a66af0f0df59...`）与检索结果（SHA-256 `13dc397425ab6474...`）跨全部形态 100% 逐字节一致；峰值 `VmHWM`：Node **`160.88 MiB`** vs Rust **`21.66 MiB`**。

| 全链路阶段拆解 | Node 进程内实仓全链路（15 轮中位数 / IQR / 占比） | 纯标准库 Rust 独立进程（15 轮中位数 / IQR / 占比） | Node 宿主（持 KEK 解密）→ 常驻 Rust IPC 混合形态（11 轮中位数 / IQR / 占比） | 单阶段 Node / Rust 比值与根因 |
| --- | --- | --- | --- | --- |
| **① 密文解密/读取**（200 份 `AES-256-GCM` 信封） | **`18.70 ms`**（`17.99–20.59`）· **`2.1%`** | **`33.57 ms`**（`33.51–33.71`）· **`14.3%`** | **`19.68 ms`**（`18.51–21.92`）· **`7.9%`**（Node 侧执行） | **`0.56x`（Node 快 1.80x）**：`node:crypto` 直接走 OpenSSL ARMv8 硬件 AES/PMULL 指令，纯标准库 Rust 为零依赖软件实现 |
| **② 多密钥脱敏扫描**（Aho-Corasick + `%XX`） | **`310.41 ms`**（`310.06–312.20`）· **`34.1%`** | **`108.39 ms`**（`108.23–108.67`）· **`46.3%`**<br>*（含 `%` 门控诊断：**`15.45 ms`**，`15.40–15.58`）* | **`108.39 ms`**（`108.28–108.76`）· **`43.6%`** | **`2.86x`（`%` 门控后可达 `20.1x`）**：现仓 `OutputRedactor` 对不含 `%` 的 ~90% 文本仍逐条跑 ~45 个 `%XX` 正则；仅加 `'%'` 字节门控即削去 Rust 侧 **85.7%** 脱敏耗时 |
| **③ 字面/CJK 打分**（4 题双语脱敏后检索去重） | **`42.92 ms`**（`42.43–43.71`）· **`4.7%`** | **`33.70 ms`**（`33.64–33.78`）· **`14.4%`** | **`33.55 ms`**（`33.53–33.70`）· **`13.5%`** | **`1.27x`**：与第 4.2 节纯对话结论一致（仅占 Node 主权全链路的 `4.7%`） |
| **④ 正则匹配**（4 题双语脱敏后检索去重） | **`529.11 ms`**（`525.52–537.50`）· **`58.1%`** | **`58.14 ms`**（`58.01–58.39`）· **`24.8%`** | **`56.12 ms`**（`56.03–56.55`）· **`22.5%`** | **`9.10x`**：[history-search.ts](../../apps/daemon/src/s2/history-search.ts#L581-L597) 对轨迹消息逐条触发 `node:vm` 超时沙箱（约 `1,800` 次跨上下文调用耗掉 `~490 ms`），而非 V8 正则引擎本身慢 |
| **⑤ 跨进程 IPC 传输**（明文语料+解密轨迹管道往返） | **`0.00 ms`** · **`0.0%`** | **`0.00 ms`** · **`0.0%`** | **`30.74 ms`**（`29.15–32.96`）· **`12.4%`** | **净增 `+30.74 ms` 固定跨进程税**：高于 OpenSSL 密文解密耗时，且迫使解密后的隔间明文跨越进程边界 |
| **全链路套件总计**（1 次解密脱敏 + 8 题检索） | **`910.42 ms`**（`897.81–918.70`）· **`100.0%`** | **`234.18 ms`**（`233.60–234.50`）· **`100.0%`** | **`248.87 ms`**（`246.32–257.83`）· **`100.0%`** | 未优化 TS 基线下混合 IPC 快 `3.66x`，但超 `85%` 差距来自 TS 侧两处未门控/未批处理循环（见第 6 节） |

---

## 5. 结论边界与不可推断项

1. **不可由本地检索与脱敏基准推断整个 S2 或后端总体表现**：真实 S2 回合端到端延迟仍由远程模型推理主导（4 题在线任务耗时 `47,476 ms`，见[后端反馈报告](BACKEND_REVIEW_2026-12-28.md#L107-L109)），SQLite WAL 事务、审批暂停、网络连接器与工具契约可靠性均独立于本实验。
2. **零外部 crate 标准库约束对两边各有边界影响**：受离线零外部 crate 约束，Rust 侧 `AES-256-GCM` 为纯软件标准库实现（因此慢于 `node:crypto` OpenSSL 硬件指令 `1.80x`），`PikeVM` 为纯字节码 NFA 解释器（不含 `regex` crate 的 Teddy SIMD 前缀加速与懒惰 DFA，因此常规查询慢于 V8 JIT `Irregexp`）。引入外部 Rust 密码学与 SIMD 正则 crate 或 `napi-rs` 进程内绑定虽能补齐这两项，但同时会引入跨平台原生构建签名、C/ASM 供应链审计、Ring-0 KEK 跨语言内存清零（0 字节彻底遗忘）与进程崩溃域耦合成本。
3. **不影响独立客户端与工具二进制的 Rust 选型**：空载启动（`3.50 ms` vs `137.80 ms`）与峰值内存（`21.66 MiB` vs `160.88 MiB`）实测数据再次印证，Rust 的数量级优势集中在**无需 Node 共驻的独立薄壳（`v0.6` `Tauri v2`）、系统级快捷呼出或独立 CLI/端侧节点**，与 `apps/daemon` 内部逻辑保持正交。

---

## 6. 在引入 Rust 之前应优先落地的纯 TS / 既有组件优化

本轮维度 A 与维度 B 的五段耗时拆解将原本模糊的“主权检索慢”精确收敛为两项可在纯 TypeScript 内以极小改动解决的确定性瓶颈（评估阶段先在只读基线定位，随后已在洁净室验收修复轮落地并复验）：

1. **`OutputRedactor` 增加 `%XX` 十六进制转义前置门控**（对应阶段 ② `310.41 ms`）：[output-redactor.ts](../../packages/secrets/src/output-redactor.ts#L130) 编译出的所有百分号编码模式均必含 `%[0-9A-Fa-f]{2}`。在遍历 `this.regexPatterns` 前增加 `text.includes("%") && /%[0-9A-Fa-f]{2}/.test(text)` 门控，既跳过无 `%` 文本也跳过含普通百分比（如 `5%`、`38%`）的业务文本，12 组多编码密钥脱敏产物 SHA-256（`e2b4a66af0f0df59...`）逐字节一致。
2. **`history-search.ts` 密文轨迹与保险箱改为 `128` 行批处理调用 `runRegexExecOverClausesWithBudget` + `12 ms` 协作式事件循环让出**（对应阶段 ④ `529.11 ms`）：将 [history-search.ts](../../apps/daemon/src/s2/history-search.ts) 解密后的轨迹消息与工具调用收集为 `128` 行批次进入 `node:vm` 预算沙箱，并在长扫描周期内每 `12 ms` 通过 `setImmediate` 让出事件循环。
   - **落地后实测复验结果**：复跑 `node evals/runtime-cost/run-history-search-eval.ts`，阶段 ④ 受守卫正则匹配耗时从 **`529.11 ms` 降至 `53.44 ms`（提速 `9.90x`，快于纯标准库 Rust `PikeVM` 的 `56.06 ms`）**，8 题主权检索套件总耗时从 **`910.42 ms` 降至 `421.53 ms`**（输出 SHA-256 `13dc397425ab6474...` 100% 一致）；在隔离 `createDaemon` 满载 `1,000` 轮对话 + `200` 份 `AES-256-GCM` 密文轨迹 + `12` 组多编码密钥下并发探测 `GET /api/health`，P99 响应延迟保持 **`< 100 ms`**（[v055-s2-history-search.test.ts](../../tests/v055-s2-history-search.test.ts) `F-07`）。
3. **继续复用成熟原生部件与按需线性正则端口**：隔间信封加解密继续使用已快于纯软实现的 `node:crypto` OpenSSL；目录检索继续默认走 `rg`（[doc-search.ts](../../apps/daemon/src/s2/doc-search.ts#L181)）；`s2-compaction.ts` 滞回切点改为前缀和；仅当真实用户场景确需解除 `regex-guard.ts` 静态嵌套量词限制时，再按[技术栈](TECH_STACK.md)在薄端口后评估成熟许可的进程内线性正则库（如 `re2`）。

---

## 7. 何时重新评估

本次全维度对照未支持将 `apps/daemon` 或主权历史检索迁移至 Rust。未来仅在完成第 6 节两项纯 TS 门控与批处理优化后，若真实生产负载仍持续出现可复现的本地 CPU、内存或启动瓶颈，再按以下门槛重新立项评估：

- 先以剖析数据分离模型推理、网络、磁盘、OpenSSL 加解密与纯 JS 计算耗时，确认目标组件占真实用户端到端延迟显著比例；
- 将优化后的 TS 实现、Node Worker Threads 与成熟许可原生库纳入同输入 SHA-256 一致基准对比；
- 把跨进程传输税（本轮实测约 `30.74 ms`/轮）、隔间 KEK 边界、撤权、0 字节彻底遗忘、跨平台构建签名与回退路径一并计入总拥有成本；独立 CLI、桌面薄壳或边缘节点按各自独立进程启动与常驻内存目标单独评估。
