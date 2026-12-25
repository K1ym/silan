# 历史索引

这些材料保留当时的决定、实验与验收样例。旧排期、权限提议、行数限制和开工指令只描述当时的版本。归档不表示每项都已交付，也不授予新的执行权限。

要接手工作，先查[产品方向](../PRODUCT_DIRECTION.md)、[当前可用](../product/NOW.md)和[下一步](../architecture/ROADMAP.md#direction-review)。按[功能编号](../architecture/FEATURE_MAP.md)确认遗留问题，再查[现行计划](../plans/agentic-os.md)与[验收门禁](../DEV_WORKFLOW.md)。旧文件中的命令、源码位置和版本如有差异，可在 `930c732` 按原路径复查，例如 `git show 930c732:docs/plans/v0.5-web-plan.md`。

旧源码已迁移或拆分时，以 `提交:文件#行号` 标出历史定位。用 `git show 提交:文件` 打开对应快照，数字指该快照内的行号。

## 计划与依据

| 主题 | 原始材料 | 今天从哪里继续 |
| --- | --- | --- |
| 内核冻结、认知与笔记 | [v0.1.1](plans/v0.1.1-plan.md) · [v0.2](plans/v0.2-plan.md) · [v0.3](plans/v0.3-backend-plan.md) | [内核限制](../architecture/KERNEL_LIMITS.md)与[架构](../architecture/ARCHITECTURE.md) |
| Bot、来源与协作 | [Wave B](plans/v0.4-waveB-plan.md) · [Wave C](plans/v0.4-waveC-plan.md) · [后半程](plans/v0.4-second-half-plan.md) | [工作流与记忆](../architecture/WORKSTREAMS_AND_MEMORY_EVOLUTION.md) |
| Web 体验 | [接线](plans/v0.4-web-live-plan.md) · [第二阶段](plans/v0.4-frontend-phase2-plan.md) · [性能](plans/v0.4-web-closure-perf-plan.md) · [v0.5 Web](plans/v0.5-web-plan.md) | [交接验收](../plans/agentic-os.md#先试一次交接) |
| S2 与治理 | [v0.5 后端](plans/v0.5-backend-plan.md) · [S2 v2](plans/s2-harness-v2-plan.md) · [后端治理](plans/backend-global-elegance-plan.md) | [未授权对照](../plans/authorization-journey.md#可复查的基线)与[恢复实验](../research/execution-recovery.md) |
| v0.5.5 已有阶段 | [Today V1](plans/v0.5.5-web-w1-plan.md) · [记忆与 Wiki](plans/v0.5.5-memory-wiki-plan.md) · [组件库](plans/silan-ui-system-plan.md) | [当前入口与未接通项](../product/NOW.md) |
| 旧设计与品牌视觉（2026-12-24/25 归档，不约束新设计） | [旧设计原则](design/DESIGN_PRINCIPLES.md) · [旧品牌规范完整快照](brand/BRAND_GUIDELINES-fd0f6d0-visual.md) · [第一版颜色规范](design/color-v1-rejected.md) · [旧视觉方向调研](research/visual-direction-references.md) · [基础样张对标评审](research/foundation-specimen-critique.md) · 未采纳的原型 `design/prototypes/*-rejected.html`（视觉方向、工作台 v2、基础样张、两版颜色样张） | [设计系统](../design/DESIGN_SYSTEM.md)、阶段 `1a` [颜色](../design/foundations/color.md)与[字体](../design/foundations/typography.md)规范及[品牌规范](../brand/BRAND_GUIDELINES.md)（仅 Logo 几何与产品用语） |
| 产品承诺 | [旧能力说明](architecture/PRODUCT_CAPABILITIES.md) | 任务与验收迁至[用户旅程](../product/JOURNEYS.md#核对承诺时看什么)，能力证据归[现状](../product/NOW.md)与功能地图 |

## 版本调研

[v0.4 选型](research/v0.4-opensource-adoption-guide.md) · [v0.4 后半程](research/v0.4-second-half-research.md) · [v0.5](research/v0.5-research.md) · [S2 v2](research/s2-harness-v2-research.md)。采纳状态以[技术栈](../architecture/TECH_STACK.md)和当前依赖清单为准。持续使用的[记忆研究](../research/memory-v2-personal-wiki-research.md)与[画布研究](../research/v055-craft-canvas-surface-oss-research.md)仍在研究目录。
