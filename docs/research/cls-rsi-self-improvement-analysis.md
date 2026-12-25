# CLS-RSI 论文精读与对 Silan 长期自演化机制的启发分析

> **调研基线**：论文 *CLS-RSI: Complementary Learning Systems for Recursive Self-Improving Agents*（Ziyang Zhou 等，[arXiv:2612.35114v2](https://arxiv.org/abs/2612.35114v2)，2026-12-21 提交 v1、2026-12-22 修订 v2，基于 [HTML 全文](https://arxiv.org/html/2612.35114v2) 精读）；仓库对照基线为当前工作树后端源码（`packages/{vm,contracts,memory,notes,cognition}`、`apps/daemon`、`config/s2`）与六份活契约文档。本文仅提分析与建议供 Lev 决定，**不修改任何源码、Schema、路线图或冻结层**。

---

## 结论置顶

### 一段话结论

**CLS-RSI 的核心价值不在于其论文宣称的“9 基准均分领先 12 种基线 +8.76 分”（该幅度存在基线未本地重跑、评测集分母差异与推理 Token 近乎翻倍等可信度折扣），而在于它用统计语言证伪了“均分上升即系统变好”的默认假设，并给出了一套可工程化的防退化双速架构**：将局部快速修复（带作用域、只在“配对探针上修好多于弄坏”时准入）与全局慢速巩固（经离线复现剪枝、仅当留出任务退化不超过重测噪声时才升入常驻核心）解耦。对面向单人长期使用的 Silan 而言，我们**不应**照搬论文中自动改写工具/中间件代码、高成本在线多探针重跑或无人类确认改写全局提示词的做法；但应立即吸收其**配对负翻转率（NFR）门禁、单次例外默认局部化、睡眠期主动复现与降权剪枝、以及“先影子回归校验、后人类确认升级”**四项纪律——且 Silan 现有的 Ring-1 `runShadowTap`、Ring-1.5 Playbook V2 结构化演化、`LivingSynthesis` 保护机制与双时间/归档遗忘底座已具备低成本落地的最小实验条件，全程无需改动冻结的 Ring-0/1。

### 最重要的 5 条启发

1. **只看均分必然掩盖局部退化，Silan 必须把「配对负翻转率（NFR）」纳入评测与演化门禁**：论文证明均分上升 +2.6 分时，子集（如 yes/no 题）可退化高达 -9.1 分（Table 7）；对 Silan 而言，修好一类研究任务却把编辑的“本期例外 vs 长期偏好”或小店报价算错，是比“没修好新问题”更致命的信任破坏。
2. **「作用域扩展风险」解释了为何 Silan 必须区分快速局部适应与慢速常驻升级**：论文 Eq. (7) 指出，带触发条件的技能一旦升入常驻核心（always-on core），就会作用于原本不该触发的全部输入。对照 Silan 现状，偏好样本校准（[preference-samples.ts#L272-L286](../../packages/cognition/src/preference-samples.ts#L272-L286)）当前在用户单次选样后直接写入 `L0 + pinned`，而空间指令与 `LivingSynthesis` 同样全量常驻——缺少“先在局部/按需层试跑，复现稳定后再升常驻”的中间缓冲层。
3. **「遗忘与剪枝」是自演化的必需机制而非附属品，Silan 现有睡眠期只累积、不淘汰**：CLS-RSI 睡眠期完成了 91/95 次文件删除与 92/106 次记忆精简（§4.5），主动清理未复现或引发回归的技能以防提示词膨胀与规则冲突。Silan 现有的空闲整理（[consolidation.ts#L262-L486](../../packages/memory/src/consolidation.ts#L262-L486)）与个人 Wiki 编译（[personal-wiki-compiler.ts#L321-L488](../../packages/cognition/src/personal-wiki-compiler.ts#L321-L488)）目前只有“摘要/合并/新增”，缺少基于复现效用的自动降权与归档（形式化遗忘）。
4. **个人用户没有客观基准集，Silan 应以「确定性谓词 + 控制动作反馈 + 无副作用影子重放」替代，且保留人类为最终升级阀**：高噪声主观裁判会令论文噪声容限 $m(n)=\lceil z\sqrt{\rho n}\rceil$ 失效，且个人重放绝不允许重复外部副作用。Silan 已有天然解法：用用户**撤回（Undo）/手改覆盖/中途打断（Steer）/边注忽略/记忆纠正**作负翻转信号，用 Ring-1 零外发 `runShadowTap`（[packages/vm/src/index.ts#L175-L221](../../packages/vm/src/index.ts#L175-L221)）配合已加密落盘的 S2 轨迹与确定性 Playbook 谓词做只读回归预检，最后仍交由用户确认升级。
5. **最小可验证切入点在「Playbook V2 演化配对回归门禁」，而非通用提示词自改**：Playbook V2（[playbook-v2-reflector.ts#L42-L140](../../packages/cognition/src/playbook-v2-reflector.ts#L42-L140)）是 Silan 中唯一已具备防投毒结构化遥测（`telem_*`）、类型化补丁（`PlaybookPatchOp`）、版本快照与确定性验收谓词的演化链路，且目前恰好缺少“变更前对历史通过运行做无副作用配对回归检查”与“一键回退旧版本指针”。

---

## 1. 论文精读：CLS-RSI 的方法、实验与可信度评估

### 1.1 问题重述与模型编辑三准则（§3.1）

CLS-RSI 研究的是**模型权重冻结下的 Harness 级递归自改进（RSI）**：冻结目标模型 $M_{\text{target}}$ 运行 Harness 快照 $H$（包含三类可改组件：**常驻核心系统提示词**、**按需加载的带条件技能**、**工具与中间件代码**）；每轮由更强的 Worker 模型读取带分数的训练尝试，提出候选修改 $H'$。开发集 $D^{\mathrm{dev}}$ 对 Worker 不可见，仅作准入门禁；演化结束后将最终快照 $H_S$ 冻结评测于测试集 $D^{\mathrm{te}}$ 及未参与演化的近域/跨域基准。

作者将每次自修改形式化为**模型编辑（Model Editing）**问题，在任务集 $S$ 上以二值结果 $s(H,x)\in\{0,1\}$ 定义配对翻转（Eq. 1–2）：

- **正翻转（修复）**：$F^+_S(H',H)=\{x\in S: s(H,x)=0,\ s(H',x)=1\}$
- **负翻转（退化）**：$F^-_S(H',H)=\{x\in S: s(H,x)=1,\ s(H',x)=0\}$
- **均分变化与负翻转率**：$\mathrm{Acc}_S(H')-\mathrm{Acc}_S(H)=\frac{|F^+_S|-|F^-_S|}{|S|}$，$\mathrm{NFR}_S(H',H)=\frac{|F^-_S|}{|S|}$

由此引出三项检验维度，并论证**为何单一更新速度在数学上不成立**：

1. **有效性（Efficacy）**：在触发修改的失败批次 $B$ 上的修复率 $|F^+_B|/|B|$（可在快速阶段测得）。
2. **局部性（Locality）**：在原已解决任务上的不破坏率 $1-\mathrm{NFR}_{S_{\text{out}}}$（可在快速阶段通过配对探针初筛）。
3. **泛化性（Generality）**：在未参与提议与准入的留出任务与跨域任务上的净收益（**只能在慢速阶段测得**）。

作者给出两条关键统计论证：
- **均值回归偏差（Eq. 5）**：快速阶段若按现行快照 $H$ 的成败筛选探针 $P=B^-\cup B^+$ 并与其缓存历史分数比较，由于单任务重测存在双向随机翻转率 $\rho/2$，即使是一个**完全无效的空修改**，其期望净收益也严格为正：
  $$\mathbb{E}[g_P]=\frac{\rho}{2}\left(\frac{|B^-|}{1-p}-\frac{|B^+|}{p}\right)$$
  当通过率 $p=0.8$ 且 $|B^-|=|B^+|$ 时，$\mathbb{E}[g_P]\approx 0.94\rho|P|$。因此快速阶段必然是**宽松过滤器**，必须由不依赖现行快照成败的留出集在慢速阶段复核。
- **域扩展风险（Eq. 7）**：设技能 $p$ 仅在输入子集 $\Omega_p$（占比 $\pi$）加载，若将其升格为常驻核心规则，期望分数变化为：
  $$\mathbb{E}_x\Delta(x)=\pi\,\mathbb{E}[\Delta\mid x\in\Omega_p]+(1-\pi)\,\mathbb{E}[\Delta\mid x\notin\Omega_p]$$
  快速阶段只在 $\Omega_p$ 内计分，根本观察不到第二项 $(1-\pi)\mathbb{E}[\Delta\mid x\notin\Omega_p]$；只有慢速留出测试能检验该项是否为负。

### 1.2 双速机制细节（§3.2–§3.3、Algorithm 1、Table 5）

| 机制维度 | Wake 阶段（快速，每批次运行） | Sleep 阶段（慢速，每 $k=3$ 批短期运行 + 结尾全量运行） |
| :--- | :--- | :--- |
| **输入与产出** | Worker 读本批 $B_t$（QA $B=4$，Terminal-Bench $B=8$）的失败与成功样本，提议带适用条件的技能、提示词规则，或针对轮次耗尽等机械故障的受限工具/中间件代码修改。 | ① 复现消融窗口内新准入技能；② Worker 审视整窗，合并/剪枝技能、从正反例提炼过程性技能、至多新增 1 处主故障点代码；③ 结尾阶段做全量审计、收窄引发退化的技能、并尝试将高支持技能升入常驻核心。 |
| **探针与测试集** | 配对探针 $P = B_t^- \cup B_t^+$（本批失败 + **抽样的**本批成功样本；*注：论文未披露 $B_t^+$ 的精确抽样比例与规则*）。 | ① 复现检验：对窗口内至多 4 个新技能 $p$，从近期加载过 $p$ 的尝试中抽至多 $|R_p|\le 8$ 条重跑 $H\setminus p$；② 窗口重组与核心巩固：在留出开发集 $D^{\mathrm{dev}}$ 与窗口任务上联合计分。 |
| **记分归属（技能作用域）** | 技能附带自然语言适用条件，由目标模型运行时判断是否加载；**文本修改仅在加载了被改技能的探针上计入 $\tilde{F}^\pm$**，代码修改因全局生效而在全部探针计分。 | 结尾收窄（narrowing）会改写引发回归的技能适用边界；升入常驻核心的规则本身也可保留显式适用与排除条件（如 Appendix D.1 案例 `r1` 显式列出排除多工具链构建、非文本媒体、密钥清理与文本问答）。 |
| **准入门槛** | Eq. (4)：记分净增 $g=|\tilde{F}^+_P|-|\tilde{F}^-_P|\ge g_{\min}=1$；若含代码修改，还需在探针成功率上相对纯文本候选（或纯代码修改相对现行快照）提升 **$\ge 8\text{ pp}$**。 | ① 复现留存：移除 $p$ 须净丢 $\ge 1$ 题，否则删除（*但留有“或 Worker 决定保留/合并”的软出口*）；<br>② 窗口重组 Eq. (6)：各源任务净增 $g_c\ge -m(n_c)$，且总净增 $g\ge g_s$（新增技能/代码时 $g_s=1$，否则 $0$）**或**（$g\ge 0$ 且单题 Token $\kappa(H')\le \kappa(H)$）；新增代码须相对纯文本再多净增 $\ge 1$ 题；<br>③ 升入常驻核心资格：帮过减害过 $\ge 0$ 且在 $\ge 3$ 个已解决任务上被加载；通过门槛为 Eq. (6) 第一行（$g_c\ge -m(n_c)$）且（$g\ge 0$ **或** Token 不增）。 |
| **噪声估计** | 利用配对差分消除题目难度方差（以 $\rho=0.09, p=0.8$ 计，配对标准差约为非配对的 $0.53\times$），但承认存在 Eq. (5) 均值回归偏置。 | 通过**预先重跑未改动 Harness 的校准实验**测得单任务重测不一致率 $\rho=0.09$；在 $n_c$ 条无条件选取的任务上，无效果修改的净增方差为 $\rho n_c$，据此设容错边际 $m(n_c)=\lceil z\sqrt{\rho n_c}\rceil$（全基准统一 $z=1$）。 |
| **回滚与剪枝** | **不通过即丢弃候选快照 $H'$**，保持现行 $H$ 不变（原子提交语义，无在线半写态）。 | 同理采用候选快照验收制：任一步骤未过 Eq. (6) 或巩固门禁则保留旧核心/旧快照；若某技能未过核心巩固门禁，则**退回保持为按需作用域技能**（海马依赖型记忆）。此外睡眠期承担主要“遗忘/删除”职责（占全部文件删除的 91/95）。 |

### 1.3 实验设置、主结果与消融（§4、Appendix A–D）

- **模型与基准**：沿用 FlashRSI（Jin et al., 2026）协议，目标模型 `DeepSeek V4.1 Flash`（冻结），Worker 模型 `DeepSeek V4 Pro`；共 9 个基准：3 个源任务（SearchQA、HotpotQA、Terminal-Bench 2.0），4 个近域冻结迁移（NQ、TriviaQA、MuSiQue、SWE-bench Verified），2 个跨域冻结迁移（OfficeQA Pro、DeepSearchQA）。
- **主结果（Table 1）**：9 基准均分 **77.11**（初始 Harness 62.39；12 个已发表基线中最强为 RRSI 68.35、Evo-Harness 68.28、SkillOpt 67.26、GEPA 66.70、ACE 66.57、MetaHarness 65.72）。6/9 单项第一，**唯一在全部 9 个基准均高于初始 Harness 的方法**（对比：DeepSearchQA 上 10/12 个基线跌破初始值、SWE-bench Verified 上 7/12 个跌破初始值）。
- **QA 配对翻转（§4.2、Figure 3b）**：在 2 个源 QA 与 3 个近域 QA 基准上，修复 9.6%–17.5% 题目，仅破坏 0.3%–5.0% 题目（除 HotpotQA 5.0% 外，其余接近未改 Harness 双向约 3% 的重测噪声底）。
- **阶段消融（Table 2）**：`Wake + periodic sleep`（完整 CLS-RSI）在 HotpotQA（67.67 vs Wake-only 58.67 / Sleep-only 55.33 / 仅结尾 Sleep 60.33）、Terminal-Bench 2.0（83.33% vs 73.33% / 63.33% / 76.67%）与冻结 SWE-bench（85.00% vs 84.00% / 81.50% / 83.00%）均最佳；仅 SearchQA 上“仅结尾 Sleep”略高（84.93 vs 84.21）。
- **可改组件消融（§4.3、Figure 3c）**：QA 上文本修改（技能 80.83 / 64.33、核心提示词 81.17 / 62.00）优于代码修改（79.00 / 61.00）；编码上核心提示词（Terminal-Bench 80.00%）与代码修改（SWE-bench 83.77% vs 仅技能 70.16%）更关键。
- **批大小与 Worker 敏感性（§4.4、Figure 4、Table 3）**：$B=1$ 会过度针对单题写特例，反而使 HotpotQA 跌至 58.67（低于初始 59.00）；过大 $B$ 令更新步数过少，Terminal-Bench 跌至 63.33%。更换 4 种 Worker 模型（DeepSeek V4 Pro 83.33%、GPT 5.6 Sol 83.33%、GLM 5.3 76.67%、Kimi K3.1 Pro 73.33%）均高于初始 66.67%，但收益幅度随 Worker 能力波动达 10 pp。
- **Claude Code 迁移（Table 4）**：仅允许 Wake 新增技能、Sleep 修改常驻规则文件，SearchQA 提升 +13.65、OfficeQA Pro 提升 +13.21、SWE-bench Verified 提升 +6.67 且负翻转 0.0%。
- **成本与演化行为（§4.5、Figure 5–7、Table 3、Table 8）**：SearchQA 演化耗 1.66M tokens，HotpotQA 耗 2.03M tokens，**Terminal-Bench 单轮演化（含源测试）高达 527.39M 输入 + 11.32M 输出 tokens（耗时 $\le 15.2$ 小时）**；冻结推理期 QA 均耗从初始 `2.37k` 涨至 `4.56k` tokens/题（+92%，略高于 12 基线均值 `4.07k`）。无睡眠期时 Wake 70%–100% 修改直接写入核心提示词；引入睡眠期后 71%–89% 修改落在作用域技能上。

### 1.4 局限、作者承认的问题与可信度独立判断

**作者明确承认的局限（§5）**：
1. 强依赖二值可验证结果（EM / 单元测试）；若改为 LLM 分级裁判，重测不一致率 $\rho$ 会显著上升、拉宽睡眠期噪声容限。
2. 收益高度依赖 Worker 强弱（Terminal-Bench 增益区间 6.67–16.67 pp）。
3. 小基准上留出集样本少，导致睡眠门禁偏保守、技能滞留局部层。
4. 仅验证了单一目标模型（`DeepSeek V4.1 Flash`），换模型需重新标定 $\rho$。
5. 未像 Ding et al. (2026) 那样剥离“过拟合 vs 额外测试期算力（test-time compute）”的贡献；且基线直接援引已发表分数。

**独立研究者的可信度审计（超越作者自述的关键隐患）**：

| 审计维度 | 实证发现（来自论文正文与表格数字核对） | 对结论可信度的影响 |
| :--- | :--- | :--- |
| **对比公平性（本地 vs 发表基线环境漂移）** | Table 1 直接将 CLS-RSI 本地运行结果与 Jin et al. (2026) 的 12 个已发表基线并列；但 **Table 4（Claude Code）暴露了显著的环境基线漂移**：本地初始 Harness 在 SearchQA（68.40 vs 73.93）、NQ（43.83 vs 56.67，差 **-12.84 分**）、TriviaQA（61.33 vs 68.67）、Terminal-Bench（70.00 vs 63.33，差 **+6.67 分**）均与发表初始值差异悬殊。Table 1 却未报告本地重跑初始 Harness 的得分。 | **中—高风险**：Table 1 的绝对领先幅度（+8.76 均分）不能视为严格同环境 apples-to-apples 对照；Table 2 的内部消融与 Table 4 的相对增量（$\Delta$）可信度明显高于 Table 1 的横向绝对分。 |
| **评测集分母不一致（OfficeQA Pro）** | 核对 Table 1 与 Table 4 的 OfficeQA Pro 分数可反推出：**已发表基线行分母为 43 题**（`27.91=12/43`、`37.21=16/43`、`51.16=22/43`、`53.49=23/43`），而 **CLS-RSI 本地行分母为 53 题**（Table 1 `62.26=33/53`，Table 4 本地初始 `45.28=24/53`、CLS-RSI `58.49=31/53`）。此外 Appendix A Table 6 漏列了 DeepSearchQA 行。 | **高风险（局部）**：OfficeQA Pro 上“+8.77 分”的直接比较基于不同评测样本集，不宜作为强证据采信。 |
| **小样本离散性与高方差** | Terminal-Bench 2.0 仅 **44 训练 / 15 开发 / 30 测试**（单题 = **3.33 pp**），领先 EvoPrompt 6.66 pp 仅差 **2 题**；而 $n=30, \rho=0.09$ 时单次重测 1$\sigma$ 噪声即达 $\sqrt{2.7}\approx 1.64$ 题（~5.5 pp）。DeepSearchQA 得分皆为 2.00 整数倍（仅 50 题）。Appendix D.2 进一步披露：3 个随机种子演化出的 3 个 Terminal-Bench Harness **“共享零条相同修改（share no edit）”**，SWE-bench 配对分析仅覆盖 48 题（36–39 vs 34），且 Table 1 未给出多种子均值与标准差（Figure 4 明确为单次运行，Table 3 合并两次运行）。 | **高风险（幅度）**：说明编码与跨域单点大幅领先存在明显随机波动与路径依赖；但三种子在 Terminal-Bench 一致修复 3 题、SWE-bench 零一致破坏（Appendix D.2）说明**方向性有效成立**。 |
| **测试期额外算力混杂** | Table 8 显示冻结推理时 CLS-RSI 单题总 Token 为初始 Harness 的 **1.92 倍**（4.56k vs 2.37k），推理输出从 0.18k 增至 0.28k（+56%）；且 Appendix D.2 中三种子唯一一致破坏的 `extract-moves-from-video` 正是因额外检查导致撞上 100 轮/1 小时上限。 | **中等风险**：部分增益可能来自“更勤于校验的额外推理算力”，这在个人 OS 中意味着更高的延迟与账单，不能免费白拿。 |
| **细节透明度与门禁微瑕** | ① 论文无开源仓库链接，Worker 提示词、技能加载器提示词与 $B_t^+$ 抽样比例未披露；② 全局用 $\rho=0.09$，而 §4.2 描述 QA 双向重测不一致约各 3%（合计 ~6%）；③ 复现剪枝留有“或 Worker 决定保留/合并”的软口子，结尾核心巩固门禁（§3.3）写为“$g\ge 0$ **或** Token 不增”（弱于 Eq. 6 的“$g\ge 0$ **且** Token 不增”）；④ 重复门禁未做多重检验校正（虽单次 $z=1$ 对退化容忍更严，但反复候选测试会增加偶发通过概率）。 | **轻—中风险**：不影响双速理念成立，但提醒 Silan 若借鉴门禁必须自行做确定性/本地校准，不可照搬论文超参。 |

**总体可信度结论**：**核心诊断与架构原理（高可信）** $\gg$ **内部阶段消融方向（较高可信）** $\gg$ **横向领先 12 基线的绝对幅度（中低可信）**。Silan 应坚定吸收其方法论与防退化约束，而不押注其自动代码改写与无监督大涨分承诺。

---

## 2. 与 Silan 现有架构的逐项源码对照

Silan 的目标是面向单个个人用户、跨越数年的共同工作现场（[PRODUCT_DIRECTION.md#L16-L22](../PRODUCT_DIRECTION.md#L16-L22)），遵循严格的四环单向分层与 `kernel-v0.1.1` 冻结（[AGENTS.md](../../AGENTS.md)、[ARCHITECTURE.md#L23-L34](../architecture/ARCHITECTURE.md#L23-L34)）。逐行审计后端源码后，Silan 已具备大量与 CLS-RSI 同构的“快/慢”基础设施，但也存在清晰的结构断层。

### 2.1 现有机制映射表（全部锚定源码与行号）

| CLS-RSI 角色 | Silan 现有机制 | 源码 / 文档依据 | 当前实际状态（代码核实） |
| :--- | :--- | :--- | :--- |
| **快速更新 · 运行中即时纠偏** | S2 `S2MessageQueue`（`steer` / `follow_up`） | [s2-steering.ts#L40-L187](../../packages/cognition/src/s2-steering.ts#L40-L187)<br>[routes/s2.ts#L718-L875](../../apps/daemon/src/routes/s2.ts#L718-L875) | 纯内存队列（每类上限 8 条、单条 32 KiB），仅影响当前活跃运行，结束后不沉淀、不形成跨轮反馈信号。 |
| **快速更新 · 单次纠正与双时间改版** | 记忆修订 `PATCH /api/memory/:id`、抑制规则 `POST /api/memory/suppress`、双时间单头血缘（`is_head=1` / `superseded_at` / `valid_until` / `expires_at`） | [routes/memory.ts#L411-L482](../../apps/daemon/src/routes/memory.ts#L411-L482)<br>[routes/memory.ts#L751-L860](../../apps/daemon/src/routes/memory.ts#L751-L860)<br>[mutations.ts#L21-L232](../../packages/memory/src/mutations.ts#L21-L232)<br>[bitemporal.ts#L24-L79](../../packages/memory/src/bitemporal.ts#L24-L79) | 人类修改新建 `revision+1` 并关闭旧头、清旧 FTS5（防前摄干扰）；支持 `global / space / conversation / bot / botInSpace` 5 级作用域与 `valid_until`/`expires_at`。**断层**：底层支持时效与局部作用域，但缺少“将单次例外默认限缩为短期/对话局部、而非直接覆写长期规则”的自动分流机制。 |
| **快速更新 · 空间内风格偏好校准** | 单维对比样张 `buildComparisonSamples` + `createPreferenceRecorder`（`F-01.09`） | [preference-samples.ts#L81-L305](../../packages/cognition/src/preference-samples.ts#L81-L305)<br>[routes/cognition.ts#L70-L90](../../apps/daemon/src/routes/cognition.ts#L70-L90) | 严格单维变量控制（`density/directness/tone/structure`）+ 服务端验证人类身份，防伪造 `provenance`。**CLS-RSI 视角风险**：[preference-samples.ts#L272-L286](../../packages/cognition/src/preference-samples.ts#L272-L286) 默认直接以 **`layer: "L0"`、`pinned: true`** 写入常驻核心，跳过试跑与回归检查。 |
| **快速更新 · 回合后情景原子提炼** | `schedulePostTurnMemoryDistill` + `distillMemCells`（`MemCell`） | [memory-wiki.ts#L554-L628](../../apps/daemon/src/services/memory-wiki.ts#L554-L628)<br>[memory-distiller.ts#L363-L564](../../packages/cognition/src/memory-distiller.ts#L363-L564)<br>[routes/runtime.ts#L441](../../apps/daemon/src/routes/runtime.ts#L441) | 异步非阻塞（`setImmediate`），带 0-LLM 密钥扫描、低熵闲聊过滤、SHA-256 `ingest_watermarks` 幂等去重、数字/否定极性冲突入队 `memory_conflict_candidates`。**断层**：① 当前仅传入 `userPrompt`（[memory-wiki.ts#L563-L580](../../apps/daemon/src/services/memory-wiki.ts#L563-L580)），未利用 `assistantReply` 及用户随后的纠错/撤回信号；② 调用时未传 `extractWithModel`，当前为纯规则切句，写入 `L1`/`L2` 后无后续复现检验。 |
| **快速/分级配置 · S2 软策略与空间指令** | 5 级软策略覆写链（`default → global → space → bot → playbook → request`）、不可突破的 `S2_HARD_KERNEL_CEILINGS`、热重载资产注册表与空间指令文件 | [s2-policy.ts#L137-L233](../../packages/cognition/src/s2-policy.ts#L137-L233)<br>[v05-s2-policy.ts#L9-L26](../../packages/contracts/src/v05-s2-policy.ts#L9-L26)<br>[asset-loader.ts#L100-L525](../../apps/daemon/src/s2/asset-loader.ts#L100-L525)<br>[space-instructions.ts#L180-L300](../../apps/daemon/src/s2/space-instructions.ts#L180-L300)<br>[s2-prompt.ts#L105-L145](../../packages/cognition/src/s2-prompt.ts#L105-L145) | 已有缓存安全门禁（`assertStaticPrefixCacheSafe`）、密钥扫描门禁、运行时快照冻结与按需加载工具机制（`deferredTools` + `activate_tools`，[s2-kernel.ts#L98-L111](../../packages/cognition/src/s2-kernel.ts#L98-L111)）。**断层**：工具可按需加载，但**指令/规则尚无“带触发条件的按需技能层”**（`space_instructions` 每次运行全量注入）；`writeAndReloadPolicy`（[asset-loader.ts#L484-L513](../../apps/daemon/src/s2/asset-loader.ts#L484-L513)）原地原子覆盖 `harness-policy.json`，无历史版本回滚栈与回归门禁。 |
| **慢速巩固 · 空闲记忆整理** | `runIdleConsolidationInTx` + `undoConsolidationBatchInTx`（`F-02.07`） | [consolidation.ts#L262-L599](../../packages/memory/src/consolidation.ts#L262-L599)<br>[routes/memory-consolidation.ts#L50-L192](../../apps/daemon/src/routes/memory-consolidation.ts#L50-L192) | 具备 `<= 5%` 日预算封顶、单次 50 条上限、冲突分流与原子级一键撤销（保护后续新版本与已遗忘舱室）。**断层**：① 代码核实目前**仅经 `POST /api/memory/consolidate` 手动触发**，尚无守护进程空闲调度器；② 仅做摘要/合并/冲突标记，**不做效用复现与淘汰剪枝**，也不管理 `L2 → L1 → L0` 升级门禁。 |
| **慢速巩固 · 个人 Wiki 睡眠期编译** | `compilePersonalWiki` + `undoWikiCompileBatch` + `lintPersonalWiki` | [personal-wiki-compiler.ts#L130-L549](../../packages/cognition/src/personal-wiki-compiler.ts#L130-L549)<br>[routes/wiki.ts#L203-L337](../../apps/daemon/src/routes/wiki.ts#L203-L337)<br>[margin-notes.ts#L13-L14](../../packages/cognition/src/margin-notes.ts#L13-L14) | 严格遵守 `<= 5%` 日预算、0 触碰 `author: 'user'` 块、矛盾降级为安静边注（忽略 2 次自动归档）、`note_block_source_compartments` 溯源与一键撤销（遇人工手改报 `ConflictPreservedUserEdit` 保护手改）。**断层**：同样**仅经 `POST /api/wiki/compile` 手动触发**，尚无自动空闲调度，且未检验编译块是否真正提升后续问答或引发噪声。 |
| **慢速巩固 · 常驻核心（`LivingSynthesis` + `L0`）** | 6 段式 `LivingSynthesis` + 行哈希 CAS + `<= 25%` 淘汰上限 + `humanStated`/否定词保护 + `assembleL0WithinBudget` | [synthesis.ts#L17-L456](../../packages/cognition/src/synthesis.ts#L17-L456)<br>[budget.ts#L38-L123](../../packages/memory/src/budget.ts#L38-L123)<br>[routes/runtime.ts#L352-L356](../../apps/daemon/src/routes/runtime.ts#L352-L356) | 相当于 Silan 的 Space 级常驻核心，防静默篡改与防大幅遗忘设计非常扎实。**断层**：保护的是“既有文本不被乱删改”，但缺少“新增一条常驻规则后，是否对本空间其他场景产生负翻转”的准入验证（对应 CLS-RSI Eq. 7）。 |
| **慢速巩固 · Playbook V2 遥测反思与演进** | `proposePlaybookEvolutionFromTelemetry` + `applyPlaybookPatchOps` + `resolveProposalCas`（`F-07.02`） | [playbook-v2-reflector.ts#L42-L140](../../packages/cognition/src/playbook-v2-reflector.ts#L42-L140)<br>[playbook-v2-compiler.ts#L195-L236](../../packages/cognition/src/playbook-v2-compiler.ts#L195-L236)<br>[playbook-v2-store.ts#L143-L587](../../packages/cognition/src/playbook-v2-store.ts#L143-L587)<br>[routes/playbooks.ts#L303-L683](../../apps/daemon/src/routes/playbooks.ts#L303-L683) | **全仓最接近 CLS-RSI 的现有子系统**：只读服务端签发的不透明 `telem_*` 摩擦事件（防 AgentPoison/MINJA 提示词投毒），只生成 3 类类型化结构补丁，经人类 CAS 审批发布不可变 `vN+1`，内置 4 类验收谓词（含确定性断言、沙箱配方、洁净室 `isolated_rubric_review` 与人类签核）及 `playbook_contributing_compartments` 0 字节彻底遗忘。**断层**：① 只按历史摩擦计数提议，**未对历史成功运行做配对回归校验**；② 虽然历史版本不可变落库，但 `getLatestPlaybookBySlug`（[playbook-v2-store.ts#L268-L273](../../packages/cognition/src/playbook-v2-store.ts#L268-L273)）硬查 `ORDER BY version DESC LIMIT 1`，**缺少显式版本回滚/激活指针**。 |
| **慢速复盘与前提翻案** | `buildReflectionDigest`（`F-02.09`）+ 两遍人类优先 `evaluateReflectionDeliberations` | [reflection.ts#L48-L205](../../packages/cognition/src/reflection.ts#L48-L205)<br>[reflection-beat.ts#L46-L350](../../packages/cognition/src/reflection-beat.ts#L46-L350) | 能统计决策假设命中/翻案比、跟进履约率与去名词化 `TensionCard`；翻案可推进 `authorityEpoch`。**断层**：复盘摘要目前只读呈现，未反馈驱动旧偏好/旧 Playbook 的收窄或归档。 |
| **休眠基础设施 · 影子旁路与加密轨迹** | Ring-1 `runShadowTap` + `S2PersistedTurnTrajectory` + 洁净室 `cmp_isolated_*` | [packages/vm/src/index.ts#L175-L221](../../packages/vm/src/index.ts#L175-L221)<br>[trajectory-store.ts#L198-L285](../../apps/daemon/src/s2/trajectory-store.ts#L198-L285) | `runShadowTap` 原生剥离 `{Export, Propose, Commit}`、阻断 `L_secret` 外发、复用源 DEK，当前**生产零引用**（[ARCHITECTURE.md#L46](../architecture/ARCHITECTURE.md#L46) 与全仓检索核实），是 Silan 落地无副作用影子回归测试的现成王牌。 |

### 2.2 Silan 当前最缺的四块拼图

1. **「不把原本做对的改错」的配对回归检查（Locality / NFR 检查）**：当前记忆写入、偏好校准、Playbook V2 演化、S2 策略更新与 Wiki 编译均只在“局部触发点”工作，无一机制会反查“我刚引入的新规则/新偏好/新补丁，是否破坏了此前已经稳定做对的同空间任务或历史规则”。
2. **从“局部候选”到“常驻核心”的显式升级门槛（Promotion Gate）**：`preference-samples.ts` 直通 `L0 + pinned`、`LivingSynthesis` 缺新规则影响面评估、Playbook V2 提案缺升级前历史运行对照、S2 缺乏“带适用条件的按需技能”中间层（仅有全量常驻的 `space_instructions` / `L0` 与按需的 `activate_tools`）。
3. **显式作用域边界与“单次例外 vs 长期规则”区分**：虽然 `memory_entries` 数据模型支持 5 级作用域与 `valid_until`/`expires_at`，但缺少面向日常纠正的**结构化作用域契约**（例如自动识别并标注“仅本期/仅本任务有效”与“适用条件 + 排除条件”，对齐 [JOURNEYS.md#L34](../product/JOURNEYS.md#L34) 的 J2 冬季刊验收）。
4. **统一的回滚指针与“主动淘汰型遗忘”**：
   - 回滚方面：批改共编、记忆整理与 Wiki 编译已有一键撤回，但 **Playbook V2（缺激活版本指针回退）与 S2 软策略/提示词资产（`writeAndReloadPolicy` 原地覆写无版本历史）缺少一键回滚**；
   - 遗忘方面：Silan 在隐私销毁（彻底遗忘）与手动归档（形式化遗忘）上领先行业，但缺少 CLS-RSI 睡眠期那种**基于复现/使用效用的自动降级与裁剪**（目前仅 `MarginNote` 有“忽略 2 次自动归档”），长期使用 1–3 年后常驻上下文与记忆库仍存在膨胀与规则互相打架的风险。

---

## 3. 个人 Agentic OS 场景下的四大关键难点

CLS-RSI 运行在有标准答案、可无限重建 Docker 容器的学术基准上；Silan 服务的是**真实个人用户、真实私有文件与真实外部世界**。直接迁移会撞上四堵硬墙，必须逐一给出适配设计。

### 3.1 个人用户没有基准测试集：可用哪些信号替代？

既然个人用户不可能手写 `train/dev/test` 和单元测试，Silan 应构建**四层按噪声 $\rho$ 从低到高分级的个人信号谱系**，严禁把高噪声信号当硬真值：

| 信号层级 | 具体来源（对应 Silan 现有对象） | 估计噪声 $\rho$ | 适合承担的 CLS-RSI 角色 |
| :--- | :--- | :---: | :--- |
| **L1 · 确定性结构与执行器信号** | Playbook V2 `deterministic_assertion` / `sandbox_recipe`；S2 机械故障计数（`compaction_livelock`、`context_overflow`、截断工具调用、`PreStateMismatch`、`HumanBlockProtected`）；`SurfaceSpec` 数值重算校验；`lintPersonalWiki` 断链数。 | 极低（接近 0） | **最接近 CLS-RSI 的客观验证器**：可直接用于 Wake 摩擦记录与 Sleep 配对回归门禁。 |
| **L2 · 人类隐式控制与返工信号** | 批次撤回（`undoBatchCoEdit` / `undoWikiCompileBatch` / `undoConsolidationBatch`）；Silan 写完后短时间内用户对同块/同文件的手改覆盖；运行中 `/steer` 纠偏、主动 `Stop`、拒绝审批卡；`PATCH /api/memory/:id` 纠正记忆或添加 `suppression`；`MarginNote` 忽略 2 次自动归档；`PlaybookRunV2` 的 `interventionCount` / `humanActiveMs`。 | 低—中 | **最强个人“负翻转”代理信号**：用户撤回或立刻手改，说明刚应用的规则/流程大概率弄坏了预期；可直接驱动快速降权、收窄或标记待复核。 |
| **L3 · 人类显式确认与对比选样** | 单维对比样张选择（`preference-samples.ts`）；Playbook `human_signoff` 与演化提案 CAS 审批；用户明确标注“仅这次例外” vs “以后都这样”；`Deliberation` 翻案确认。 | 极低（高权威，但稀疏） | **慢速升入常驻核心（`L0`/`LivingSynthesis`/空间默认规则）的最终授权阀**。 |
| **L4 · 近期任务只读影子重放** | 从本 Space 加密保存的 `S2PersistedTurnTrajectory`、`chat_turns` 与 `PlaybookRunV2` 抽样构成小型“个人锚点集”（例如最近 3–5 次用户满意/未撤回的已解决任务 + 2–3 次曾被纠正/撤回的失败任务），在离线空闲期对比旧/新候选规则的输出差异（或经洁净室 `isolated_rubric_review` 盲审打分）。 | 中—高（主观裁判 $\rho$ 远高于 `0.09`） | **仅作“退化预警与候选排序”**：绝不凭单次高噪声 LLM 裁判分数自动升级常驻规则；用于帮用户挡掉明显弄坏旧任务的糟糕提案，并向用户展示配对差异摘要。 |

**关键统计警示**：在个人小样本（如 $n=6\text{–}10$ 条锚点任务）叠加主观裁判（设 $\rho \approx 0.20$）时，CLS-RSI 的噪声边际 $m(n)=\lceil\sqrt{0.20 \times 8}\rceil=2$ 题（占 25%！），统计检验力极弱。因此个人场景下，**确定性/行为信号负责自动否决（Fail-Closed Veto），人类轻确认负责最终晋升（Promote）**，才是稳健设计。

### 3.2 成本、延迟与 Prompt Cache 预算红线

论文中单轮 QA 演化耗 `1.66M–2.03M` tokens、Terminal-Bench 高达 `527M` tokens / `15.2h`，且冻结推理期单题 Token 近乎翻倍（`2.37k → 4.56k`，Table 8）。这与 Silan 的个人日用 SLA 存在数量级冲突（[memory-v2-personal-wiki-research.md#L307-L316](memory-v2-personal-wiki-research.md#L307-L316)）：

- **前台零阻塞**：在线上下文装配目标 `P95 <= 80 ms`，对话首字延迟额外开销必须为 `0 ms`——因此 Silan 的 **Wake 阶段必须 0 在线多探针重跑**，只做 0-LLM 摩擦记账、局部作用域落盘与轻量规则过滤。
- **后台严格 `<= 5%` 日预算封顶**：目前 Silan 的空闲记忆整理（[routes/memory-consolidation.ts#L94-L100](../../apps/daemon/src/routes/memory-consolidation.ts#L94-L100)）、安静边注（[margin-notes.ts#L13](../../packages/cognition/src/margin-notes.ts#L13)）与个人 Wiki 编译（[personal-wiki-compiler.ts#L18](../../packages/cognition/src/personal-wiki-compiler.ts#L18)）均采用 `<= 5%` 日预算封顶；任何未来的慢速影子重放或规则整理都必须**共享同一份可核对的后台预算池**（同时留意 [ARCHITECTURE.md#L49](../architecture/ARCHITECTURE.md#L49) 已指出的四张费用账本分散问题，避免再多造第五张隐形账本）。
- **守住 Prompt Cache `>= 70%` 命中红线**：`S2AssetRegistry` 通过 `assertStaticPrefixCacheSafe`（[asset-loader.ts#L105](../../apps/daemon/src/s2/asset-loader.ts#L105)）强守静态系统前缀不变。如果像普通 RSI 方法一样高频修改常驻系统提示词或 `L0`，会持续击穿缓存、推高个人账单。双速分离恰好与缓存友好天然吻合：**高频局部经验留在动态槽或按需加载技能中，低频慢速巩固才偶尔刷新 `L0`/`LivingSynthesis`**。

### 3.3 隐私、权限与「重放不得重复对外副作用」红线

在学术基准中重放只需重开容器；在 Silan 中，重放用户真实历史任务面临三大安全红线：

1. **零重复副作用（重放的硬底线）**：
   - 用户历史轨迹里往往包含写本地文件、改动态笔记、发邮件、填表或调用外部 MCP 写接口。若影子重放直接接通真实工具执行器，就会导致重复发信、覆盖用户最新手改或重复下单，直接违背 Default B 五类硬限制与内核 `at-most-once` 外部汇点承诺（[JOURNEYS.md#L65-L73](../product/JOURNEYS.md#L65-L73)、[KERNEL_LIMITS.md#L7](../architecture/KERNEL_LIMITS.md#L7)）。
   - **架构解法（不改 Ring-0/1）**：强制所有重放经由 Ring-1 **`runShadowTap`**（[packages/vm/src/index.ts#L185-L202](../../packages/vm/src/index.ts#L185-L202)），在能力令牌层直接剥离 `{Export, Propose, Commit}`，仅保留 `{ReadTelemetry, ReadPlain}`；工具调用一律对接**录制桩（来自 `S2PersistedTurnTrajectory` / `S2PersistedVaultSnapshot`）或只读无网沙箱**，任何写工具调用仅记录“提议的 diff / 参数”供比对，绝不落盘、绝不外发。
2. **舱室隔离与禁止跨 Space 隐式升格**：
   - 共享空间（Mode A `strictCompartmentId`）与洁净室盲审（`cmp_isolated_*`）绝不能参与全局或跨空间规则提炼，防止保密空间或他人消息中的专有实体渗入用户其他空间或全局核心提示词。
   - 跨 Space 的规律迁移必须复用 `TensionCard` 的**去名词化抽象骨架**（[reflection.ts#L134-L154](../../packages/cognition/src/reflection.ts#L134-L154)、[routes/runtime.ts#L358-L363](../../apps/daemon/src/routes/runtime.ts#L358-L363)）并由用户显式确认；同时遵守云模型外发隐私边界（[ARCHITECTURE.md#L71-L74](../architecture/ARCHITECTURE.md#L71-L74) 指出云模型外发目前未走内核 `Export` 审计，影子重放绝不可擅自将私有 Space 轨迹发给未经该 Space 允许的外部 Worker 模型）。
3. **防 AgentPoison / 外部内容投毒**：
   - [ARCHITECTURE.md#L46,L72](../architecture/ARCHITECTURE.md#L46) 已指出 S2 当前污点传播恒返回 `"L_public"`（[s2-kernel.ts#L252](../../packages/cognition/src/s2-kernel.ts#L252)）。在此断链补齐前，若允许外部网页剪藏、邮件或第三方 MCP 返回内容进入“从轨迹自动提炼提示词/技能”的闭环，攻击者即可通过单封恶意邮件在用户 Silan 里植入持久化恶意规则。
   - 因此，任何受外部不可信输入污染的回合，**禁止自动生成行为规则或技能**；沿用 `playbook-v2-reflector.ts` 的零自由文本结构化遥测范式，并在未来接通三态污点后作为硬门禁。

### 3.4 与 Silan「停止 / 撤权 / 撤回 / 遗忘」四分控制语义的耦合关系

对照 [PRODUCT_DIRECTION.md#L88-L93](../PRODUCT_DIRECTION.md#L88-L93) 与 [JOURNEYS.md#L75-L83](../product/JOURNEYS.md#L75-L83)，自演化机制必须严守以下四条不变量：

| 控制动作 | 对快速/慢速自演化机制的强制约束 | 现有底座与需补缺口 |
| :--- | :--- | :--- |
| **停止（Stop）** | 后台睡眠期巩固与影子重放必须响应 `AbortSignal` 与用户活跃让路（前台有交互即暂停），主动停止后不留半写规则或损坏配置。 | `asset-loader.ts` 已有 `tmp + fsync + rename` 原子写入；`memory-distiller.ts` 已有 `shouldContinue` 协作取消钩子（[memory-distiller.ts#L388-L392](../../packages/cognition/src/memory-distiller.ts#L388-L392)）。未来空闲调度器需统一接入显式取消信号。 |
| **撤权（Revoke）** | ① **演化永不扩权**：任何习得的技能、Playbook 补丁或软策略调整不得扩大目录范围、突破 `S2_HARD_KERNEL_CEILINGS`、提高预算或绕过 Default B 五类确认；<br>② **撤权即失效**：用户撤销 Space 托付、卸载 Bot 或吊销连接器后，依赖该权限的在跑重放立即中止，相关待审演化提案自动失效（借 `authorityEpoch` / `validateRunBasis` 校验）。 | `v05-s2-policy.ts` 已锁死硬上限；`memory-wiki.ts#L570` 已用 `validateRunBasis` 守卫后台提炼；但 [ARCHITECTURE.md#L108](../architecture/ARCHITECTURE.md#L108) 指出 `routes/trust-cells.ts` 撤权尚未全面联动中止在跑任务，自演化调度器须直接挂入统一中止链。 |
| **撤回（Undo）** | ① 每一批慢速巩固（记忆整理、Wiki 编译、Playbook 升版、S2 策略/技能变更）必须提供原子级一键撤回且**绝不覆盖撤回前的用户手改**；<br>② **双向闭环**：用户主动执行撤回本身就是高信噪比的“负翻转信号”，应自动记录到触发该动作的技能/Playbook 遥测中，阻止错误规则继续复发。 | 记忆整理与 Wiki 编译已实现保护手改的原子撤回；**需补缺口**：Playbook V2 缺显式回退旧版本激活指针，`S2AssetRegistry` 缺策略变更历史快照与一键回滚。 |
| **遗忘（Forget）** | ① **形式化遗忘（Archive/Wake）**：对应 CLS-RSI 的睡眠期裁剪与降级——把未复现、长期闲置或反复被忽略的技能/偏好/记忆自动降权归档，日常零干扰、按需可唤醒；<br>② **彻底遗忘（Crypto-Shred）**：一旦用户对某 Space 或某 Bot 执行彻底遗忘，**所有从该舱室派生出的技能、Playbook 补丁、影子重放记录与核心规则必须同事务 0 字节清零或剥离**，禁止通过“升格进全局常驻核心”形成绕过遗忘的侧信道残留！ | `playbook_contributing_compartments`、`margin_note_compartments`、`note_block_source_compartments` 与 `runShadowTap` 的 `reuseDekFromRecordId` 已给出标准范式；结合 [ARCHITECTURE.md#L116-L122](../architecture/ARCHITECTURE.md#L116-L122) 的跨源派生遗忘缺口，任何跨 Space/全局提升必须登记 `source_compartment_ids` 并接入统一遗忘清零链，否则默认只允许停留在源 Space 内。 |

---

## 4. 对 Silan 的分项建议（严守四环分层，供 Lev 决定）

> **四环合规声明**：以下全部建议均遵守 [AGENTS.md](../../AGENTS.md) 四环分层与 `kernel-v0.1.1` 冻结——**Ring-0（`packages/kernel`）与 Ring-1（`packages/vm`）零代码修改、零新增业务名词**；所有快速/慢速门禁、配对翻转统计、作用域控制均落在 Ring-1.5（认知/记忆/契约）与 Ring-2（守护进程调度、离线评测）。全部建议均为**可逆提案**，不引入不可逆 Schema 或数据迁移。

### 4.1 可立即借鉴的原则（低成本、高纪律收益）

1. **在离线评测中强制报告「配对正/负翻转（Fixes / Breaks / NFR）」与“未见迁移”切片**（涉及 **Ring-2 `evals/`**）
   - 以后评估任何记忆召回改进（如 Memory 2.0 混合检索）、提示词调整或 S2 策略调优时，不再只看均分；强制在 `evals/v0.2-brain-blind-eval`、`evals/v0.5-s2-benchmark`、`evals/v0.5.5-history-ablation` 中并列输出 `NFR` 与按场景切片（如“长期偏好 vs 单期例外”、三类人类画像）的配对退化，直接服务路线图 **B2 长期判断**验收。
2. **确立“单次纠正默认局部化、常驻核心须经慢速确认”的数据流规范**（涉及 **Ring-1.5 `packages/memory`、`packages/cognition`**）
   - 评审现有 `preference-samples.ts#L277`（单次对比选样即写 `L0 + pinned`）与未来对话自动纠错流：区分“单次例外（限定对话作用域或带 `valid_until` / `L1-L2` 试跑态）”与“空间常驻规则（`L0` / `LivingSynthesis`）”；未达复现条件或未经用户明确表达“以后都如此”前，不静默推入常驻核心。
3. **为所有可演化对象补齐「适用与排除范围 + 版本回滚句柄 + 来源舱室登记」三元组**（涉及 **Ring-1.5 `packages/contracts`、`packages/cognition`**）
   - 任何建议写入的偏好规则、按需技能或 Playbook 变更，都应显式记录适用条件与排除边界（如“仅适用报价核对，不适用自由写作”）、可逆回滚锚点以及 `source_compartment_ids`，确保演化可审计、可撤回、可彻底遗忘。
4. **把“睡眠期主动裁剪/降级”纳入后续空闲整理设计**（涉及 **Ring-1.5 `packages/memory`、`packages/cognition`**）
   - 延续 `MarginNote` “忽略 2 次自动归档”的克制哲学，对长期未被命中、或多次伴随用户撤回/手改的 `inferred` 记忆与自动编译块引入自动降权归档（形式化遗忘），而非无限堆积。
5. **保持 Ring-0/1 业务中立，优先盘活现有 Ring-1 `runShadowTap`**（涉及 **Ring-0/1 边界守卫、Ring-1.5/2 调用方**）
   - 离线影子评估直接复用 `runShadowTap` 的能力衰减（零外发/零提交）与源 DEK 复用特性，不新增任何内核概念，完全通过 `AGENTS.md` 闭包检验。

### 4.2 值得做的实验（最小可验证版本 · MVP）

#### 主推实验（MVP-1）：Playbook V2 演化的「无副作用配对回归门禁」离线对照实验

- **涉及环层**：**Ring-1.5**（`packages/cognition/src/playbook-v2-*` 只读辅助评估函数，不改落库 Schema）+ **Ring-2**（`evals/` 新增独立离线对照脚本，不改生产路由或数据库）。
- **为何作为首选**：
  1. Playbook V2 已自带防投毒 `telem_*` 遥测、确定性验收谓词（`deterministic_assertion` / `sandbox_recipe`，低噪声 $\rho$）、版本快照与彻底遗忘血缘，贴合路线图 **C1 个人软件成长**（J3 小店报价单、J1 开源评估框架）；
  2. 不依赖前端 UI，与当前“前端重来、后端独立推进”的节奏（[ROADMAP.md#direction-review](../architecture/ROADMAP.md#direction-review)）完全契合；
  3. 零外部副作用、零云模型必需开销（可纯确定性运行）。
- **最小实验设计**：
  1. 构造涵盖三类全人类画像（编辑稿件核对、小店报价重算、研究指标对比）的合成历史运行集：每条 Playbook 含 6–10 次历史 `PlaybookRunV2`（2–3 次失败/摩擦运行 $B^-$ + 4–7 次已通过运行 $B^+$）与 4–6 次留出验证样例 $D^{\mathrm{dev}}$，并刻意注入 3 类“修局部却伤全局”的过拟合候选补丁场景（例如为修特例收紧验证导致常规合法表格失败）。
  2. 在 `proposePlaybookEvolutionFromTelemetry` 产出候选 `vN+1` 后、呈交人类 CAS 审批前，增加一步**无副作用只读配对重放**（仅执行纯读 `runDeepReadRecalcPlaybook` / 只读沙箱配方，严禁写盘或外发），计算候选相对 `vN` 在 $B^-\cup B^+$ 与留出集上的 `(|F+|, |F-|, NFR)`，并生成面向人类的一行审阅证据（例如：“修复 2 条历史失败，在 6 条历史通过用例上 0 退化”或“检测到 2 条历史通过用例退化，已阻断升级”）。
  3. 同步验证**激活版本回退语义**（用户发布 `vN+1` 后发现不合适，可一键切回 `vN` 而不破坏历史记录与手改）。
- **可证伪通过标准与止损条件**：
  - **通过**：3 类注入过拟合补丁的配对门禁拦截率 `100%`（`NFR = 0`），合法有效补丁放行率 `>= 80%`，单次重放耗时 `< 5 s`、额外模型花费 `$0`（确定性路径）。
  - **止损/推翻**：若实测表明 Playbook V2 当前仅有的 3 种结构化 `PlaybookPatchOp` 空间过于保守、几乎不产生负翻转，则暂停扩写 Playbook 门禁，直接转向 **MVP-2**。

#### 可选二期实验（MVP-2，服务 B2 长期判断）：「单次例外 vs 长期偏好」双速记忆升级门禁评测

- **涉及环层**：**Ring-1.5**（`packages/memory`、`packages/cognition` 策略对照）+ **Ring-2**（扩展 `evals/v0.2-brain-blind-eval` 离线评测集，零生产策略切换）。
- **最小实验设计**：围绕 J2 冬季刊（“通常用哑光纸 / 本期例外用亮光纸 / 下期恢复哑光”）与 J1 研究（“方案淘汰依据 + 前提翻案”）构建 10 轮跨对话混合任务流，配对对比：
  - **基线（单速）**：单次纠正/选样直接写 `L0 + pinned` 或无作用域提升；
  - **实验组（双速）**：单次纠正默认落带作用域/时效标签的 `L1/L2` 试跑态，仅在跨 `>= 2` 次无冲突复现或用户显式确认时才升入 `L0`/`LivingSynthesis`；出现矛盾或撤回时自动降级/归档。
- **可证伪标准**：在单次纠正当轮生效（Efficacy `>= 90%`）的前提下，将跨期/跨任务负翻转率（NFR）控制在 `< 5%`，且 `L0` Token 占用零膨胀、Prompt Cache 命中率维持 `>= 70%`。

### 4.3 不建议照搬的部分（明确边界与否决理由）

| 论文做法 | 否决理由（结合 Silan 定位与约束） | 涉及环层与替代方向 |
| :--- | :--- | :--- |
| **1. 允许 Agent 自动改写工具/中间件代码（Code Edits）** | Silan 运行在个人真实文件系统与隐私舱室上，而非可销毁的刷榜容器；S2 的 `S2_HARD_KERNEL_CEILINGS`、两阶段提交、防泄密与 `HumanBlockProtectedError` 必须由确定性工程代码守卫。且论文消融（Figure 3c）本身也表明知识/QA 类任务文本技能优于代码修改。 | 守卫 **Ring-1.5 / Ring-2** 代码确定性；个人工具能力成长沿用声明式 `SurfaceSpec` + `Playbook`（[PRODUCT_DIRECTION.md#L55](../PRODUCT_DIRECTION.md#L55)）。 |
| **2. 无人类确认地自动改写全局常驻系统提示词或 `harness-policy.json`** | 个人任务高度主观、缺少低噪声开发集，自动改写全局核心既可能隐蔽破坏其他 Space 体验，又会击穿 Prompt Cache `>= 70%` 红线，还可能把单个 Space 的隐私特征带入全局提示词破坏彻底遗忘。 | **Ring-1.5 / Ring-2**：常驻核心与全局策略修改一律停在“待确认建议”，由用户一键采纳并保留一键回滚。 |
| **3. 日间在线运行多探针重跑循环（Wake Online Probing）** | 论文演化成本高昂（QA `1.66M–2.03M` tokens，Terminal-Bench `527M` tokens / `15h`），且推理期 Token 翻倍，直接违背 Silan “0 ms 首字开销、后台整理 `<= 5%` 日预算、单机轻快日用”的核心目标。 | **Ring-2**：Wake 阶段坚持 0-LLM 记账与局部记录，只把极轻量只读回归留给受 `<= 5%` 预算约束的空闲期或离线 `evals/`。 |
| **4. 照搬公式 $m(n)=\lceil z\sqrt{\rho n}\rceil$（$\rho=0.09, z=1$）作为线上自动放行阈值** | 该公式依赖同分布独立留出集与二值客观判分；个人场景样本小（$n<10$）且主观裁判 $\rho$ 高得多，直接套用会退化成“允许 20%–30% 退化仍放行”的虚假安全感。 | **Ring-2 `evals/`**：仅在离线研发评测中参考配对统计检验（如 McNemar / NFR 上界），线上升级仍以确定性否决 + 人类确认为准。 |
| **5. 在 S2 污点闭环未接通前，从外部网页/剪藏/第三方 MCP 轨迹自动蒸馏行为规则** | 当前 S2 污点恒为 `"L_public"`（[s2-kernel.ts#L252](../../packages/cognition/src/s2-kernel.ts#L252)），将未去污外部输入送入持久化规则学习会打开 AgentPoison 持久化后门。 | **Ring-1.5**：先沿用 `playbook-v2-reflector.ts` 零自由文本结构化遥测模式，待 S2 三态污点（[ARCHITECTURE.md#L74](../architecture/ARCHITECTURE.md#L74)）接通后再评估受控规则提炼。 |

---

## 5. 需要 Lev 决定的问题（无不可逆变更，待拍定方向）

1. **是否批准启动「MVP-1（Playbook V2 配对回归影子门禁）」离线实验，还是优先做「MVP-2（单次例外 vs 长期偏好双速门禁）」以直接推进路线图 B2？** 两者均可在 `evals/` 与只读沙箱内完成，零生产风险、零不可逆 Schema 变更；但考虑到当前后端主线在 A4/B1 与后续 B2，需由 Lev 排定先后次序。
2. **现有 `preference-samples.ts` 单次选样直写 `L0 + pinned` 的默认行为，是否需要调整为“先试跑或显式询问仅本次/长期”？** 这是产品交互体验取舍：直写 `L0` 体感“改一次立刻记住”，但存在单次冲动偏好长期污染整 Space 的风险；加一层确认或试跑期更稳健，但会增加一次轻量交互。
3. **未来若引入空闲睡眠期自动调度（运行记忆整理、Wiki 编译、未复现规则归档或极轻量影子回归），是否统一共享现有的 `<= 5%` 日预算总池并允许用户一键总开关？** 涉及多后台任务间的费用归口与用户预期透明度。
4. **跨 Space 规律迁移的隐私边界偏好**：当某条协作习惯/核对技巧在 Space A 多次验证有效时，是默认**严格留在 Space A 内**（彻底遗忘最干净、零跨区泄漏），还是允许睡眠期将其去名词化后以安静建议形式推荐给其他 Space（需用户显式采纳）？

---

## 6. 核验范围与未核实内容标注

- **已逐行核验**：
  - 论文 [arXiv:2612.35114v2](https://arxiv.org/abs/2612.35114v2) 元数据、Abstract、§1–§6 正文、Table 1–8、Figure 1–8 图注、Algorithm 1、Appendix A–D 全文。
  - Silan 文档：[AGENTS.md](../../AGENTS.md)、[PRODUCT_DIRECTION.md](../PRODUCT_DIRECTION.md)、[ROADMAP.md](../architecture/ROADMAP.md#direction-review)、[ARCHITECTURE.md](../architecture/ARCHITECTURE.md)、[WORKSTREAMS_AND_MEMORY_EVOLUTION.md](../architecture/WORKSTREAMS_AND_MEMORY_EVOLUTION.md)、[KERNEL_LIMITS.md](../architecture/KERNEL_LIMITS.md)、[JOURNEYS.md](../product/JOURNEYS.md)、[memory-v2-personal-wiki-research.md](memory-v2-personal-wiki-research.md)。
  - Silan 源码：[packages/vm/src/index.ts](../../packages/vm/src/index.ts)、[v05-s2-policy.ts](../../packages/contracts/src/v05-s2-policy.ts)、[v05-playbook.ts](../../packages/contracts/src/v05-playbook.ts)、[mutations.ts](../../packages/memory/src/mutations.ts)、[bitemporal.ts](../../packages/memory/src/bitemporal.ts)、[disclosure.ts](../../packages/memory/src/disclosure.ts)、[budget.ts](../../packages/memory/src/budget.ts)、[consolidation.ts](../../packages/memory/src/consolidation.ts)、[proposals.ts](../../packages/memory/src/proposals.ts)、[s2-kernel.ts](../../packages/cognition/src/s2-kernel.ts)、[s2-policy.ts](../../packages/cognition/src/s2-policy.ts)、[s2-prompt.ts](../../packages/cognition/src/s2-prompt.ts)、[s2-steering.ts](../../packages/cognition/src/s2-steering.ts)、[synthesis.ts](../../packages/cognition/src/synthesis.ts)、[preference-samples.ts](../../packages/cognition/src/preference-samples.ts)、[memory-distiller.ts](../../packages/cognition/src/memory-distiller.ts)、[personal-wiki-compiler.ts](../../packages/cognition/src/personal-wiki-compiler.ts)、[margin-notes.ts](../../packages/cognition/src/margin-notes.ts)、[playbook-v2-reflector.ts](../../packages/cognition/src/playbook-v2-reflector.ts)、[playbook-v2-compiler.ts](../../packages/cognition/src/playbook-v2-compiler.ts)、[playbook-v2-store.ts](../../packages/cognition/src/playbook-v2-store.ts)、[reflection.ts](../../packages/cognition/src/reflection.ts)、[reflection-beat.ts](../../packages/cognition/src/reflection-beat.ts)、[space-instructions.ts](../../apps/daemon/src/s2/space-instructions.ts)、[asset-loader.ts](../../apps/daemon/src/s2/asset-loader.ts)、[trajectory-store.ts](../../apps/daemon/src/s2/trajectory-store.ts)、[memory-wiki.ts](../../apps/daemon/src/services/memory-wiki.ts)、[compartment-shred.ts](../../apps/daemon/src/services/compartment-shred.ts)、[routes/runtime.ts](../../apps/daemon/src/routes/runtime.ts)、[routes/memory.ts](../../apps/daemon/src/routes/memory.ts)、[routes/memory-consolidation.ts](../../apps/daemon/src/routes/memory-consolidation.ts)、[routes/wiki.ts](../../apps/daemon/src/routes/wiki.ts)、[routes/playbooks.ts](../../apps/daemon/src/routes/playbooks.ts)、[routes/s2.ts](../../apps/daemon/src/routes/s2.ts)、[routes/cognition.ts](../../apps/daemon/src/routes/cognition.ts)、[config/s2/harness-policy.json](../../config/s2/harness-policy.json)、[config/s2/prompts/manifest.json](../../config/s2/prompts/manifest.json)、[config/s2/prompts/system-preamble.md](../../config/s2/prompts/system-preamble.md)、[scripts/brand-terms.ts](../../scripts/brand-terms.ts)。
- **明确标注未核实项**：
  1. **论文外部依赖与未公开细节**：未抓取或独立重跑 `Jin et al. (2026)`（FlashRSI 预印本）及 12 种基线的原始日志/代码；论文未公开 CLS-RSI 源码仓库、Worker 完整提示词模板、技能加载判断提示词以及 Wake 探针集 $B_t^+$ 的精确抽样比例，以上均标注为未核实。
  2. **论文图内原始数值**：Figure 3(b)/(c)、Figure 4、Figure 5 与 Figure 7 为矢量/图像图表，本文引用的数值均严格取自论文正文与图注中的文字陈述，未对位图柱状高度做目测外推。
  3. **仓库内未逐行细读与未实测项**：未逐行阅读 `evals/` 内具体评测脚本实现（仅核实目录清单与名称）、`packages/kernel/src/*` 与 `packages/cognition/src/s2-coedit-saga.ts`（相关结论系援引 [ARCHITECTURE.md](../architecture/ARCHITECTURE.md) 与已读调用方源码）；按任务边界，未运行任何调用云模型或产生外部副作用的实机脚本。
