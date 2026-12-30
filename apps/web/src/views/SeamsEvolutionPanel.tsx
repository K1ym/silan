import { useCallback, useEffect, useMemo, useState } from "react";
import {
  SEAMS_EVOLVABLE_TEMPLATE_SLOTS, SEAMS_EVOLVABLE_TOOL_NAMES, SEAMS_SOFT_POLICY_KNOB_KEYS,
  type SeamsActiveRevision, type SeamsAtomicTargetKind, type SeamsAtomicTargetPatch,
  type SeamsDiagnosisStage, type SeamsEvolutionProposal, type SeamsEvolvableTemplateSlot,
  type SeamsEvolvableToolName, type SeamsReplayTaskRole, type SeamsReplayTaskSpec,
  type SeamsScopeProbeResult, type SeamsSoftPolicyKnobKey, type SeamsTargetControlState,
  type SeamsThreeTaskReplayReport, type Space,
} from "@silan/contracts";
import {
  Badge, Button, EmptyState, ErrorBanner, Icon, Input, SelectField, Switch, Tabs, Textarea,
} from "@silan/ui/components";
import {
  automationApi, type SeamsRollbackEntry, type VerifySeamsModelSwitchResponse,
} from "../transport/automation-api.ts";

export interface SeamsEvolutionPanelProps {
  readonly space: Space | null;
  readonly onToast?: (msg: string) => void;
}

type SeamsTab = "state" | "propose" | "replay" | "model";

interface ReplaySlotDraft {
  taskId: string; prompt: string; mustInclude: string;
}

const DIAGNOSIS_OPTIONS: ReadonlyArray<{ value: SeamsDiagnosisStage; label: string }> = [
  { value: "extraction_miss", label: "提取遗漏 (extraction_miss)" },
  { value: "retrieval_miss", label: "检索未命中 (retrieval_miss)" },
  { value: "model_ignored", label: "模型未遵循指令 (model_ignored)" },
  { value: "action_failed", label: "工具调用受阻 (action_failed)" },
  { value: "adopted_and_succeeded", label: "已采纳并成功 (adopted_and_succeeded)" },
];
const PATCH_KIND_OPTIONS: ReadonlyArray<{ value: SeamsAtomicTargetKind; label: string }> = [
  { value: "playbook_clause", label: "Playbook 细则条款 (playbook_clause)" },
  { value: "tool_guideline", label: "工具使用准则 (tool_guideline)" },
  { value: "prompt_template", label: "提示词模板槽位 (prompt_template)" },
  { value: "soft_policy_knob", label: "软策略旋钮 (soft_policy_knob)" },
];
const TEMPLATE_OPT = [{ value: "__none__", label: "不指定模板槽位" }, ...SEAMS_EVOLVABLE_TEMPLATE_SLOTS.map((s) => ({ value: s, label: s }))];
const TEMPLATE_REQ = SEAMS_EVOLVABLE_TEMPLATE_SLOTS.map((s) => ({ value: s, label: s }));
const TOOL_OPTIONS = SEAMS_EVOLVABLE_TOOL_NAMES.map((t) => ({ value: t, label: t }));
const KNOB_OPTIONS = SEAMS_SOFT_POLICY_KNOB_KEYS.map((k) => ({ value: k, label: k }));

const MODE_META: Readonly<Record<SeamsTargetControlState["mode"], { label: string; tone: "neutral" | "accent" | "confirm" }>> = {
  editable: { label: "可编辑", tone: "neutral" },
  frozen: { label: "已冻结保护", tone: "accent" },
  cooldown: { label: "冷却隔离中", tone: "confirm" },
};
const PROP_META: Readonly<Record<SeamsEvolutionProposal["status"], { label: string; tone: "neutral" | "accent" | "confirm" | "success" | "danger" }>> = {
  pending_verification: { label: "待回放核验", tone: "confirm" },
  verified_ready: { label: "已验证可晋升", tone: "success" },
  promoted: { label: "已晋升生效", tone: "accent" },
  rejected: { label: "已拦截拒绝", tone: "danger" },
  rolled_back: { label: "已回滚", tone: "neutral" },
  superseded: { label: "已被替代", tone: "neutral" },
};

const REPLAY_ROLES: ReadonlyArray<{ role: SeamsReplayTaskRole; title: string; idLabel: string; promptLabel: string; kwLabel: string }> = [
  { role: "origin_failed", title: "1. 原失败用例 (origin_failed)", idLabel: "原失败任务 ID", promptLabel: "原失败任务提示词", kwLabel: "草稿必含关键词（逗号分隔）" },
  { role: "adjacent_healthy", title: "2. 邻近健康用例 (adjacent_healthy)", idLabel: "邻近健康任务 ID", promptLabel: "邻近健康任务提示词", kwLabel: "邻近草稿必含关键词" },
  { role: "holdout_transfer", title: "3. 留出泛化用例 (holdout_transfer)", idLabel: "留出泛化任务 ID", promptLabel: "留出泛化任务提示词", kwLabel: "泛化草稿必含关键词" },
];

const parseCsv = (raw: string): string[] => raw.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean);

function parseKnobValue(raw: string): number | boolean | string {
  const t = raw.trim();
  if (t === "true") return true;
  if (t === "false") return false;
  const n = Number(t);
  return t !== "" && Number.isFinite(n) ? n : t;
}

function LabeledSelect({
  label, value, onChange, options,
}: { label: string; value: string; onChange: (v: string) => void; options: readonly { value: string; label: string }[] }) {
  return (
    <div className="space-y-1">
      <span className="block text-caption font-medium text-ink-secondary">{label}</span>
      <SelectField ariaLabel={label} value={value} onValueChange={onChange} options={options} />
    </div>
  );
}

function ReplayReportCard({ report }: { readonly report: SeamsThreeTaskReplayReport }) {
  return (
    <div className="rounded-control bg-recessed p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={report.passed ? "success" : "danger"} size="sm" dot>
            {report.passed ? "三任务回放门控通过" : "三任务回放门控未通过"}
          </Badge>
          <span className="font-mono text-micro text-ink-secondary">{report.provider}/{report.modelId}</span>
          <Badge tone="neutral" size="xs">复用范围：{report.reuseScope.level}</Badge>
        </div>
        <span className="font-mono text-micro text-ink-muted">核验成本 ${report.totalVerificationCostUsd.toFixed(4)}</span>
      </div>
      <p className="text-caption text-ink">{report.evidenceLine}</p>
      <div className="flex flex-wrap gap-2 font-mono text-micro text-ink-secondary">
        <Badge tone="success" size="xs">fixes={report.fixes}</Badge>
        <Badge tone={report.breaks > 0 ? "danger" : "neutral"} size="xs">breaks={report.breaks}</Badge>
        <Badge tone={report.negativeFlipRate > 0 ? "danger" : "neutral"} size="xs">NFR={(report.negativeFlipRate * 100).toFixed(1)}%</Badge>
        <Badge tone="neutral" size="xs">netGain={report.netGain}</Badge>
        <Badge tone={report.holdoutGain ? "success" : "confirm"} size="xs">holdoutGain={report.holdoutGain ? "是" : "否"}</Badge>
        <Badge tone="neutral" size="xs">介入变化 {report.interventionDelta >= 0 ? `+${report.interventionDelta}` : report.interventionDelta}</Badge>
      </div>
      {report.violationCodes.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {report.violationCodes.map((code) => <Badge key={code} tone="danger" size="xs">{code}</Badge>)}
        </div>
      ) : null}
      <div className="divide-y divide-hairline border-t border-hairline">
        {report.taskComparisons.map((tc) => (
          <div key={tc.taskId} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="neutral" size="xs">{tc.role}</Badge>
              <span className="font-mono text-micro text-ink">{tc.taskId}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-micro text-ink-secondary">
              <span>基线：{tc.baseline.passed ? "通过" : "失败"}</span>
              <span>候选：{tc.candidate.passed ? "通过" : "失败"}</span>
              {tc.fixed ? <Badge tone="success" size="xs">已修复</Badge> : null}
              {tc.broken ? <Badge tone="danger" size="xs">负翻转</Badge> : null}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function SeamsEvolutionPanel({ space, onToast }: SeamsEvolutionPanelProps) {
  const [activeTab, setActiveTab] = useState<SeamsTab>("state");
  const [activeRevisions, setActiveRevisions] = useState<SeamsActiveRevision[]>([]);
  const [targetStates, setTargetStates] = useState<SeamsTargetControlState[]>([]);
  const [proposals, setProposals] = useState<SeamsEvolutionProposal[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [probeForm, setProbeForm] = useState({
    diagnosisStage: "model_ignored" as SeamsDiagnosisStage, playbookSlug: "", clauseKey: "",
    templateSlot: "__none__", failedTools: "", failureCount: "2",
  });
  const [probing, setProbing] = useState(false);
  const [lastProbe, setLastProbe] = useState<SeamsScopeProbeResult | null>(null);

  const [propForm, setPropForm] = useState({
    probeId: "", originTaskIds: "", rationale: "", patchKind: "prompt_template" as SeamsAtomicTargetKind,
    slug: "", clauseKey: "", clauseText: "", toolName: SEAMS_EVOLVABLE_TOOL_NAMES[0] as SeamsEvolvableToolName,
    guidelines: "", slotName: "rewriteAssist" as SeamsEvolvableTemplateSlot, templateContent: "",
    knobKey: SEAMS_SOFT_POLICY_KNOB_KEYS[0] as SeamsSoftPolicyKnobKey, knobValue: "12",
  });
  const [submittingProposal, setSubmittingProposal] = useState(false);

  const [selectedProposalId, setSelectedProposalId] = useState<string | null>(null);
  const [replayProvider, setReplayProvider] = useState("");
  const [replayModelId, setReplayModelId] = useState("");
  const [suiteDraft, setSuiteDraft] = useState<Record<SeamsReplayTaskRole, ReplaySlotDraft>>({
    origin_failed: { taskId: "task_origin_1", prompt: "", mustInclude: "" },
    adjacent_healthy: { taskId: "task_adjacent_1", prompt: "", mustInclude: "" },
    holdout_transfer: { taskId: "task_holdout_1", prompt: "", mustInclude: "" },
  });
  const [replaying, setReplaying] = useState(false);
  const [promotingId, setPromotingId] = useState<string | null>(null);
  const [latestReplayReport, setLatestReplayReport] = useState<SeamsThreeTaskReplayReport | null>(null);

  const [verifyForm, setVerifyForm] = useState({ provider: "", modelId: "", targetIds: "" });
  const [verifyingModel, setVerifyingModel] = useState(false);
  const [modelVerifyResult, setModelVerifyResult] = useState<VerifySeamsModelSwitchResponse | null>(null);

  const [rollbackTargetId, setRollbackTargetId] = useState("");
  const [rollbackReason, setRollbackReason] = useState("");
  const [rollingBackTarget, setRollingBackTarget] = useState<string | null>(null);
  const [reconcileTargetIdsText, setReconcileTargetIdsText] = useState("");
  const [restoreToBaseline, setRestoreToBaseline] = useState(false);
  const [keepCurrentActive, setKeepCurrentActive] = useState(true);
  const [reconciling, setReconciling] = useState(false);
  const [lastReconciled, setLastReconciled] = useState<SeamsRollbackEntry[] | null>(null);

  const selectedProposal = useMemo(
    () => proposals.find((p) => p.id === selectedProposalId) ?? proposals[0] ?? null,
    [proposals, selectedProposalId],
  );

  const loadState = useCallback(async () => {
    if (!space) { setActiveRevisions([]); setTargetStates([]); setProposals([]); return; }
    setLoading(true);
    setError(null);
    try {
      const res = await automationApi.getSeamsState(space.id);
      setActiveRevisions(res.activeRevisions);
      setTargetStates(res.targetStates);
      setProposals(res.proposals);
      setSelectedProposalId((prev) => (prev && res.proposals.some((p) => p.id === prev) ? prev : (res.proposals[0]?.id ?? null)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取 SEAMS 演进状态失败");
    } finally {
      setLoading(false);
    }
  }, [space]);

  useEffect(() => {
    setLastProbe(null);
    setLatestReplayReport(null);
    setModelVerifyResult(null);
    setLastReconciled(null);
    void loadState();
  }, [loadState]);

  const buildTasks = (): SeamsReplayTaskSpec[] | null => {
    const roles: SeamsReplayTaskRole[] = ["origin_failed", "adjacent_healthy", "holdout_transfer"];
    for (const r of roles) {
      if (!suiteDraft[r].taskId.trim() || !suiteDraft[r].prompt.trim()) return null;
    }
    return roles.map((role) => ({
      taskId: suiteDraft[role].taskId.trim(),
      role,
      profile: "general",
      temporalSlice: "general",
      prompt: suiteDraft[role].prompt.trim(),
      expectedDraftMustInclude: parseCsv(suiteDraft[role].mustInclude),
      expectedDraftMustExclude: [],
      expectedToolCalls: [],
      maxAllowedInterventions: 0,
    }));
  };

  const handleRunProbe = async () => {
    if (!space) return;
    const failedTools = parseCsv(probeForm.failedTools).filter((t): t is SeamsEvolvableToolName =>
      (SEAMS_EVOLVABLE_TOOL_NAMES as readonly string[]).includes(t),
    );
    const parsedCount = Number(probeForm.failureCount);
    setProbing(true);
    setError(null);
    try {
      const res = await automationApi.probeSeamsScope(space.id, {
        attribution: {
          diagnosisStage: probeForm.diagnosisStage,
          ...(probeForm.playbookSlug.trim() ? { playbookSlug: probeForm.playbookSlug.trim() } : {}),
          ...(probeForm.clauseKey.trim() ? { clauseKey: probeForm.clauseKey.trim() } : {}),
          failedToolNames: failedTools,
          ...(probeForm.templateSlot !== "__none__" ? { templateSlotInvolved: probeForm.templateSlot as SeamsEvolvableTemplateSlot } : {}),
          readWindowTruncated: false, stepLimitHit: false, budgetTruncated: false,
          distinctFailureCount: Number.isFinite(parsedCount) && parsedCount >= 0 ? Math.floor(parsedCount) : 2,
          isSinglePauseOnly: false,
        },
      });
      setLastProbe(res.probe);
      if (res.probe.probeId) setPropForm((f) => ({ ...f, probeId: res.probe.probeId ?? "" }));
      onToast?.(res.probe.actionable ? `探测完成：开放 ${res.probe.editableTargetIds.length} 个可演进目标` : `暂不可操作（${res.probe.reasonCode}）`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "作用域探测失败");
    } finally {
      setProbing(false);
    }
  };

  const handleCreateProposal = async () => {
    if (!space) return;
    const originIds = parseCsv(propForm.originTaskIds);
    if (originIds.length === 0 || !propForm.rationale.trim()) {
      setError("请填写来源任务 ID（至少一项）与演进理由");
      return;
    }
    let patch: SeamsAtomicTargetPatch;
    if (propForm.patchKind === "playbook_clause") {
      if (!propForm.slug.trim() || !propForm.clauseKey.trim() || !propForm.clauseText.trim()) {
        setError("playbook_clause 补丁需要填写 slug、clauseKey 与条款文本");
        return;
      }
      patch = {
        kind: "playbook_clause", targetId: `playbook_clause:${propForm.slug.trim()}:${propForm.clauseKey.trim()}`,
        slug: propForm.slug.trim(), clauseKey: propForm.clauseKey.trim(), clauseText: propForm.clauseText.trim(),
      };
    } else if (propForm.patchKind === "tool_guideline") {
      const guidelines = propForm.guidelines.split("\n").map((s) => s.trim()).filter(Boolean);
      if (guidelines.length === 0) { setError("tool_guideline 补丁至少需要一条准则"); return; }
      patch = { kind: "tool_guideline", targetId: `tool_guideline:${propForm.toolName}`, toolName: propForm.toolName, guidelines };
    } else if (propForm.patchKind === "prompt_template") {
      if (!propForm.templateContent.trim()) { setError("prompt_template 补丁需要填写模板内容"); return; }
      patch = { kind: "prompt_template", targetId: `prompt_template:${propForm.slotName}`, slotName: propForm.slotName, content: propForm.templateContent.trim() };
    } else {
      if (!propForm.knobValue.trim()) { setError("soft_policy_knob 补丁需要填写策略值"); return; }
      patch = { kind: "soft_policy_knob", targetId: `soft_policy_knob:${propForm.knobKey}`, knobKey: propForm.knobKey, value: parseKnobValue(propForm.knobValue) };
    }

    setSubmittingProposal(true);
    setError(null);
    try {
      const res = await automationApi.createSeamsProposal(space.id, {
        ...(propForm.probeId.trim() ? { probeId: propForm.probeId.trim() } : {}),
        originTaskIds: originIds,
        patches: [patch],
        rationale: propForm.rationale.trim(),
      });
      setProposals((prev) => [res.proposal, ...prev]);
      setSelectedProposalId(res.proposal.id);
      setActiveTab("replay");
      onToast?.(`已提交软框架提案 ${res.proposal.id}，请先通过三任务草稿回放门控`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建软框架提案失败");
    } finally {
      setSubmittingProposal(false);
    }
  };

  const handleRunReplay = async () => {
    if (!space || !selectedProposal) return;
    const tasks = buildTasks();
    if (!tasks) { setError("三任务草稿回放要求完整填写 origin_failed、adjacent_healthy 与 holdout_transfer 的任务 ID 和提示词"); return; }
    setReplaying(true);
    setError(null);
    try {
      const res = await automationApi.runSeamsProposalReplay(space.id, selectedProposal.id, {
        tasks,
        ...(replayProvider.trim() ? { provider: replayProvider.trim() } : {}),
        ...(replayModelId.trim() ? { modelId: replayModelId.trim() } : {}),
      });
      setLatestReplayReport(res.replayReport);
      setProposals((prev) => prev.map((p) => (p.id === res.proposal.id ? res.proposal : p)));
      if (res.updatedTargetStates.length > 0) {
        setTargetStates((prev) => {
          const map = new Map(prev.map((s) => [s.targetId, s]));
          for (const st of res.updatedTargetStates) map.set(st.targetId, st);
          return [...map.values()];
        });
      }
      onToast?.(res.replayReport.passed ? "三任务回放门控通过，现可晋升生效" : `三任务回放门控拦截：${res.replayReport.evidenceLine}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "执行三任务草稿回放失败");
    } finally {
      setReplaying(false);
    }
  };

  const handlePromoteProposal = async (proposal: SeamsEvolutionProposal) => {
    if (!space) return;
    setPromotingId(proposal.id);
    setError(null);
    try {
      const res = await automationApi.promoteSeamsProposal(space.id, proposal.id);
      setProposals((prev) => prev.map((p) => (p.id === res.proposal.id ? res.proposal : p)));
      await loadState();
      onToast?.(`提案 ${res.proposal.id} 已晋升生效（${res.revisions.length} 个目标修订并冻结保护）`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "晋升提案失败");
    } finally {
      setPromotingId(null);
    }
  };

  const handleVerifyModel = async () => {
    if (!space) return;
    if (!verifyForm.provider.trim() || !verifyForm.modelId.trim()) { setError("请填写目标提供方 (provider) 与模型标识 (modelId)"); return; }
    const tasks = buildTasks();
    if (!tasks) { setError("模型切换核验需要完整的三任务提示词"); return; }
    const targetIds = parseCsv(verifyForm.targetIds);
    setVerifyingModel(true);
    setError(null);
    try {
      const res = await automationApi.verifySeamsModelSwitch(space.id, {
        provider: verifyForm.provider.trim(), modelId: verifyForm.modelId.trim(),
        ...(targetIds.length > 0 ? { targetIds } : {}), tasks,
      });
      setModelVerifyResult(res);
      await loadState();
      onToast?.(res.compatible ? `模型 ${verifyForm.provider}/${verifyForm.modelId} 兼容验证通过` : `已自动回滚 ${res.rolledBackTargets.length} 个退化目标`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "模型切换核验失败");
    } finally {
      setVerifyingModel(false);
    }
  };

  const handleRollbackTarget = async (targetId: string) => {
    if (!space || !targetId.trim()) return;
    setRollingBackTarget(targetId);
    setError(null);
    try {
      const res = await automationApi.rollbackSeamsTarget(space.id, {
        targetId: targetId.trim(), ...(rollbackReason.trim() ? { reason: rollbackReason.trim() } : {}),
      });
      await loadState();
      onToast?.(`已将 ${targetId} 从 r${res.previousRevision} 回滚至 r${res.activeRevision}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "回滚目标修订失败");
    } finally {
      setRollingBackTarget(null);
    }
  };

  const handleReconcileCorrection = async () => {
    if (!space) return;
    const ids = parseCsv(reconcileTargetIdsText);
    if (ids.length === 0) { setError("请至少填写一个需要纠偏对账的 targetId"); return; }
    setReconciling(true);
    setError(null);
    try {
      const res = await automationApi.reconcileSeamsCorrection(space.id, {
        targetIds: ids, restoreToBaseline, keepCurrentActive: restoreToBaseline ? false : keepCurrentActive,
      });
      setLastReconciled(res.reconciled);
      await loadState();
      onToast?.(`已完成 ${res.reconciled.length} 个目标的人工纠偏对账`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "人工纠偏对账失败");
    } finally {
      setReconciling(false);
    }
  };

  const activeProposalReport = selectedProposal?.replayReport ?? latestReplayReport;
  const canPromoteSelected = Boolean(
    selectedProposal && selectedProposal.status === "verified_ready" &&
    selectedProposal.verificationStatus === "verified_behavioral_replay" && selectedProposal.replayReport?.passed === true,
  );

  return (
    <section className="space-y-6 bg-surface p-6 rounded-card">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h2 className="text-heading font-semibold text-ink">SEAMS 软框架演进工作台</h2>
          <p className="text-caption text-ink-muted">
            {space ? `当前空间：${space.name} · 硬核安全边界永久锁定，所有软框架变更须经三任务草稿回放门控后方可晋升。` : "请选择一个活跃空间以检视或演进该空间的 SEAMS 软框架配置。"}
          </p>
        </div>
        <Button variant="secondary" size="sm" disabled={!space || loading} onClick={() => void loadState()}>
          <Icon name="refresh" size="sm" />
          刷新状态
        </Button>
      </header>

      {!space ? (
        <EmptyState icon="sliders" title="尚未选择空间" description="选择一个空间后，即可查看活跃修订、执行作用域探测、运行三任务回放门控与一键回滚。" />
      ) : (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-3">
            <Badge tone="accent" size="sm">生效修订 {activeRevisions.length}</Badge>
            <Badge tone="neutral" size="sm">受控目标 {targetStates.length}</Badge>
            <Badge tone="confirm" size="sm">演进提案 {proposals.length}</Badge>
          </div>

          {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

          <Tabs
            value={activeTab}
            onValueChange={(v) => setActiveTab(v as SeamsTab)}
            variant="underline"
            size="md"
            ariaLabel="SEAMS 工作台分区"
            items={[
              { value: "state", label: "状态与回滚", icon: "shield", count: activeRevisions.length },
              { value: "propose", label: "探测与提案", icon: "scan" },
              { value: "replay", label: "三任务回放与晋升", icon: "play", count: proposals.length },
              { value: "model", label: "模型切换核验", icon: "cpu" },
            ]}
          />

          {activeTab === "state" ? (
            <div className="space-y-6">
              <div className="space-y-3">
                <h3 className="text-ui font-semibold text-ink">当前生效的软框架修订</h3>
                {loading ? (
                  <p className="text-caption text-ink-muted">正在加载 SEAMS 状态...</p>
                ) : activeRevisions.length === 0 ? (
                  <p className="text-caption text-ink-muted">当前空间尚无已晋升的软框架修订，全部使用默认基线。</p>
                ) : (
                  <div className="divide-y divide-hairline border-t border-b border-hairline">
                    {activeRevisions.map((rev) => (
                      <div key={rev.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-ui font-semibold text-ink">{rev.targetId}</span>
                            <Badge tone="accent" size="xs">r{rev.revision}</Badge>
                            <Badge tone="neutral" size="xs">{rev.reuseScope.level}</Badge>
                          </div>
                          <p className="text-micro text-ink-muted">
                            来源提案 {rev.proposalId} · 已验证模型 {rev.reuseScope.verifiedModels.length} 个 · 退化模型 {rev.reuseScope.degradedModels.length} 个
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <Button variant="ghost" size="xs" onClick={() => setReconcileTargetIdsText(rev.targetId)}>填入纠偏</Button>
                          <Button variant="danger" size="xs" disabled={rollingBackTarget === rev.targetId} onClick={() => void handleRollbackTarget(rev.targetId)}>
                            <Icon name="undo" size="sm" />
                            {rollingBackTarget === rev.targetId ? "回滚中..." : "立即回滚"}
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-3 border-t border-hairline pt-6">
                <h3 className="text-ui font-semibold text-ink">目标冻结与冷却状态</h3>
                {targetStates.length === 0 ? (
                  <p className="text-caption text-ink-muted">暂无冻结或冷却记录。</p>
                ) : (
                  <div className="divide-y divide-hairline">
                    {targetStates.map((st) => {
                      const meta = MODE_META[st.mode];
                      return (
                        <div key={st.targetId} className="flex flex-wrap items-center justify-between gap-2 py-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-caption text-ink">{st.targetId}</span>
                            <Badge tone={meta.tone} size="xs" dot>{meta.label}</Badge>
                            <span className="text-micro text-ink-muted">
                              当前 r{st.activeRevision} · 停滞计数 {st.stagnationCount}{st.cooldownReason ? ` · ${st.cooldownReason}` : ""}
                            </span>
                          </div>
                          <Button variant="secondary" size="xs" onClick={() => setRollbackTargetId(st.targetId)}>选为回滚目标</Button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-6 border-t border-hairline pt-6 lg:grid-cols-2">
                <div className="rounded-control bg-recessed p-4 space-y-3">
                  <h4 className="text-ui font-semibold text-ink">指定目标回滚</h4>
                  <Input label="目标 ID (targetId)" placeholder="例如：prompt_template:rewriteAssist" value={rollbackTargetId} onValueChange={setRollbackTargetId} variant="surface" />
                  <Input label="回滚原因（可选）" placeholder="例如：观察到输出风格偏离预期" value={rollbackReason} onValueChange={setRollbackReason} variant="surface" />
                  <Button variant="danger" size="sm" disabled={!rollbackTargetId.trim() || rollingBackTarget !== null} onClick={() => void handleRollbackTarget(rollbackTargetId)}>
                    <Icon name="undo" size="sm" />
                    执行回滚
                  </Button>
                </div>

                <div className="rounded-control bg-recessed p-4 space-y-3">
                  <h4 className="text-ui font-semibold text-ink">人工纠偏对账</h4>
                  <Input label="目标 ID 列表（逗号分隔）" placeholder="例如：prompt_template:rewriteAssist" value={reconcileTargetIdsText} onValueChange={setReconcileTargetIdsText} variant="surface" />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-caption text-ink-secondary">直接恢复到初始基线 (r0)</span>
                    <Switch ariaLabel="恢复到初始基线" checked={restoreToBaseline} onCheckedChange={setRestoreToBaseline} />
                  </div>
                  {!restoreToBaseline ? (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-caption text-ink-secondary">保留当前生效修订并解除冻结</span>
                      <Switch ariaLabel="保留当前生效修订并解除冻结" checked={keepCurrentActive} onCheckedChange={setKeepCurrentActive} />
                    </div>
                  ) : null}
                  <Button variant="secondary" size="sm" disabled={reconciling} onClick={() => void handleReconcileCorrection()}>
                    {reconciling ? "对账中..." : "提交人工纠偏对账"}
                  </Button>
                  {lastReconciled ? (
                    <p className="font-mono text-micro text-ink-secondary">
                      已对账：{lastReconciled.map((r) => `${r.targetId} (r${r.fromRevision}→r${r.toRevision})`).join("，")}
                    </p>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}

          {activeTab === "propose" ? (
            <div className="space-y-6">
              <div className="rounded-control bg-recessed p-4 space-y-4">
                <h3 className="text-ui font-semibold text-ink">作用域探测（签发服务端 probeId）</h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <LabeledSelect label="故障归因阶段" value={probeForm.diagnosisStage} onChange={(v) => setProbeForm((f) => ({ ...f, diagnosisStage: v as SeamsDiagnosisStage }))} options={DIAGNOSIS_OPTIONS} />
                  <LabeledSelect label="涉及模板槽位（可选）" value={probeForm.templateSlot} onChange={(v) => setProbeForm((f) => ({ ...f, templateSlot: v }))} options={TEMPLATE_OPT} />
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <Input label="Playbook Slug（可选）" value={probeForm.playbookSlug} onValueChange={(v) => setProbeForm((f) => ({ ...f, playbookSlug: v }))} variant="surface" />
                  <Input label="条款键 Clause Key（可选）" value={probeForm.clauseKey} onValueChange={(v) => setProbeForm((f) => ({ ...f, clauseKey: v }))} variant="surface" />
                  <Input label="独立失败次数" type="number" value={probeForm.failureCount} onValueChange={(v) => setProbeForm((f) => ({ ...f, failureCount: v }))} variant="surface" />
                </div>
                <Input label="受阻 S2 工具名（逗号分隔，可选）" placeholder="例如：doc_search, recall_evidence" value={probeForm.failedTools} onValueChange={(v) => setProbeForm((f) => ({ ...f, failedTools: v }))} variant="surface" />
                <div className="flex justify-end">
                  <Button variant="primary" size="sm" disabled={probing} onClick={() => void handleRunProbe()}>
                    <Icon name="scan" size="sm" />
                    {probing ? "探测中..." : "执行作用域探测"}
                  </Button>
                </div>
                {lastProbe ? (
                  <div className="border-t border-hairline pt-3 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={lastProbe.actionable ? "success" : "confirm"} size="xs" dot>{lastProbe.actionable ? "允许提出软框架变更" : "当前不可操作"}</Badge>
                      {lastProbe.probeId ? <span className="font-mono text-micro text-ink">probeId: {lastProbe.probeId}</span> : null}
                      <span className="font-mono text-micro text-ink-muted">{lastProbe.reasonCode}</span>
                    </div>
                    <p className="text-caption text-ink-secondary">{lastProbe.rationale}</p>
                    <p className="font-mono text-micro text-ink-muted">
                      可编辑目标：{lastProbe.editableTargetIds.join(", ") || "无"} · 冻结跳过：{lastProbe.frozenSkippedTargetIds.length} · 冷却跳过：{lastProbe.cooldownSkippedTargetIds.length}
                    </p>
                  </div>
                ) : null}
              </div>

              <div className="space-y-4 border-t border-hairline pt-6">
                <h3 className="text-ui font-semibold text-ink">提交原子软框架提案</h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Input label="服务端 probeId（由探测自动填入）" placeholder="seamsprobe_..." value={propForm.probeId} onValueChange={(v) => setPropForm((f) => ({ ...f, probeId: v }))} />
                  <Input label="来源失败任务 ID（逗号分隔）" placeholder="例如：task_origin_1" value={propForm.originTaskIds} onValueChange={(v) => setPropForm((f) => ({ ...f, originTaskIds: v }))} />
                </div>
                <Textarea label="演进理由" placeholder="说明针对哪类失败模式进行微调，以及预期改善效果" value={propForm.rationale} onValueChange={(v) => setPropForm((f) => ({ ...f, rationale: v }))} rows={2} />
                <LabeledSelect label="原子补丁类型" value={propForm.patchKind} onChange={(v) => setPropForm((f) => ({ ...f, patchKind: v as SeamsAtomicTargetKind }))} options={PATCH_KIND_OPTIONS} />

                {propForm.patchKind === "playbook_clause" ? (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Input label="Playbook Slug" value={propForm.slug} onValueChange={(v) => setPropForm((f) => ({ ...f, slug: v }))} />
                      <Input label="条款键 (clauseKey)" value={propForm.clauseKey} onValueChange={(v) => setPropForm((f) => ({ ...f, clauseKey: v }))} />
                    </div>
                    <Textarea label="条款内容" value={propForm.clauseText} onValueChange={(v) => setPropForm((f) => ({ ...f, clauseText: v }))} rows={3} />
                  </div>
                ) : propForm.patchKind === "tool_guideline" ? (
                  <div className="space-y-3">
                    <LabeledSelect label="目标工具名" value={propForm.toolName} onChange={(v) => setPropForm((f) => ({ ...f, toolName: v as SeamsEvolvableToolName }))} options={TOOL_OPTIONS} />
                    <Textarea label="工具使用准则（每行一条）" value={propForm.guidelines} onValueChange={(v) => setPropForm((f) => ({ ...f, guidelines: v }))} rows={3} />
                  </div>
                ) : propForm.patchKind === "prompt_template" ? (
                  <div className="space-y-3">
                    <LabeledSelect label="提示词模板槽位" value={propForm.slotName} onChange={(v) => setPropForm((f) => ({ ...f, slotName: v as SeamsEvolvableTemplateSlot }))} options={TEMPLATE_REQ} />
                    <Textarea label="模板内容" value={propForm.templateContent} onValueChange={(v) => setPropForm((f) => ({ ...f, templateContent: v }))} rows={3} />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <LabeledSelect label="软策略旋钮键" value={propForm.knobKey} onChange={(v) => setPropForm((f) => ({ ...f, knobKey: v as SeamsSoftPolicyKnobKey }))} options={KNOB_OPTIONS} />
                    <Input label="旋钮目标值" value={propForm.knobValue} onValueChange={(v) => setPropForm((f) => ({ ...f, knobValue: v }))} />
                  </div>
                )}

                <div className="flex justify-end">
                  <Button variant="primary" size="sm" disabled={submittingProposal} onClick={() => void handleCreateProposal()}>
                    <Icon name="plus" size="sm" />
                    {submittingProposal ? "提交中..." : "创建软框架提案"}
                  </Button>
                </div>
              </div>
            </div>
          ) : null}

          {activeTab === "replay" ? (
            <div className="space-y-6">
              {proposals.length === 0 ? (
                <EmptyState compact icon="play" title="暂无待核验提案" description="先在「探测与提案」中创建软框架提案，再执行三任务草稿回放门控。" />
              ) : (
                <>
                  <div className="divide-y divide-hairline border-t border-b border-hairline">
                    {proposals.map((prop) => {
                      const meta = PROP_META[prop.status];
                      const isSel = selectedProposal?.id === prop.id;
                      const propCanPromote = prop.status === "verified_ready" && prop.verificationStatus === "verified_behavioral_replay" && prop.replayReport?.passed === true;
                      return (
                        <div key={prop.id} className={`flex flex-wrap items-center justify-between gap-3 py-3 px-2 ${isSel ? "bg-recessed rounded-sm" : ""}`}>
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge tone={meta.tone} size="xs" dot>{meta.label}</Badge>
                              <span className="font-mono text-micro text-ink">{prop.id}</span>
                              <span className="text-micro text-ink-muted">补丁：{prop.patches.map((pt) => pt.targetId).join(", ")}</span>
                            </div>
                            <p className="text-caption text-ink-secondary">{prop.rationale}</p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <Button variant={isSel ? "solid" : "ghost"} size="xs" onClick={() => { setSelectedProposalId(prop.id); setLatestReplayReport(prop.replayReport ?? null); }}>
                              {isSel ? "当前选中" : "选中回放"}
                            </Button>
                            <Button variant="primary" size="xs" disabled={!propCanPromote || promotingId === prop.id} onClick={() => void handlePromoteProposal(prop)}>
                              {promotingId === prop.id ? "晋升中..." : "晋升生效"}
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {selectedProposal ? (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <h3 className="text-ui font-semibold text-ink">三任务草稿回放门控 · {selectedProposal.id}</h3>
                        <Button variant="primary" size="sm" disabled={!canPromoteSelected || promotingId === selectedProposal.id} onClick={() => void handlePromoteProposal(selectedProposal)}>
                          <Icon name="checkCircle" size="sm" />
                          {promotingId === selectedProposal.id ? "晋升中..." : "晋升当前提案"}
                        </Button>
                      </div>
                      {!canPromoteSelected ? (
                        <p className="text-caption text-ink-muted">晋升门控已锁定：必须先完成并展示通过的三任务草稿回放证据（breaks=0 且 fixes≥1）后方可晋升。</p>
                      ) : null}
                      {activeProposalReport ? <ReplayReportCard report={activeProposalReport} /> : null}

                      <div className="rounded-control bg-recessed p-4 space-y-4">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <Input label="指定模型提供方（可选）" placeholder="例如：openai" value={replayProvider} onValueChange={setReplayProvider} variant="surface" />
                          <Input label="指定模型 ID（可选）" placeholder="例如：gpt-5.4" value={replayModelId} onValueChange={setReplayModelId} variant="surface" />
                        </div>
                        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                          {REPLAY_ROLES.map(({ role, title, idLabel, promptLabel, kwLabel }) => (
                            <div key={role} className="space-y-2">
                              <span className="block text-caption font-semibold text-ink">{title}</span>
                              <Input label={idLabel} value={suiteDraft[role].taskId} onValueChange={(v) => setSuiteDraft((d) => ({ ...d, [role]: { ...d[role], taskId: v } }))} variant="surface" />
                              <Textarea label={promptLabel} value={suiteDraft[role].prompt} onValueChange={(v) => setSuiteDraft((d) => ({ ...d, [role]: { ...d[role], prompt: v } }))} variant="surface" rows={2} />
                              <Input label={kwLabel} value={suiteDraft[role].mustInclude} onValueChange={(v) => setSuiteDraft((d) => ({ ...d, [role]: { ...d[role], mustInclude: v } }))} variant="surface" />
                            </div>
                          ))}
                        </div>
                        <div className="flex justify-end">
                          <Button variant="primary" size="sm" disabled={replaying} onClick={() => void handleRunReplay()}>
                            <Icon name="play" size="sm" />
                            {replaying ? "三任务配对回放中..." : "运行三任务草稿回放门控"}
                          </Button>
                        </div>
                      </div>
                    </div>
                  ) : null}
                </>
              )}
            </div>
          ) : null}

          {activeTab === "model" ? (
            <div className="space-y-4">
              <div className="rounded-control bg-recessed p-4 space-y-4">
                <h3 className="text-ui font-semibold text-ink">环境 / 模型切换兼容性核验</h3>
                <p className="text-caption text-ink-muted">切换底层模型前执行三任务配对回放；若新模型发生负翻转，系统自动将退化目标回滚并记入退化列表。</p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <Input label="目标提供方 (provider)" placeholder="例如：anthropic" value={verifyForm.provider} onValueChange={(v) => setVerifyForm((f) => ({ ...f, provider: v }))} variant="surface" />
                  <Input label="目标模型 (modelId)" placeholder="例如：claude-sonnet-4" value={verifyForm.modelId} onValueChange={(v) => setVerifyForm((f) => ({ ...f, modelId: v }))} variant="surface" />
                  <Input label="限定目标 ID（可选，逗号分隔）" placeholder="留空核验全部生效目标" value={verifyForm.targetIds} onValueChange={(v) => setVerifyForm((f) => ({ ...f, targetIds: v }))} variant="surface" />
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  {REPLAY_ROLES.map(({ role, title }) => (
                    <Textarea
                      key={role}
                      label={`核验用例 · ${title}`}
                      value={suiteDraft[role].prompt}
                      onValueChange={(v) => setSuiteDraft((d) => ({ ...d, [role]: { ...d[role], prompt: v } }))}
                      variant="surface"
                      rows={2}
                    />
                  ))}
                </div>
                <div className="flex justify-end">
                  <Button variant="primary" size="sm" disabled={verifyingModel} onClick={() => void handleVerifyModel()}>
                    <Icon name="cpu" size="sm" />
                    {verifyingModel ? "核验模型中..." : "执行模型切换核验"}
                  </Button>
                </div>
              </div>
              {modelVerifyResult ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={modelVerifyResult.compatible ? "success" : "danger"} size="sm" dot>
                      {modelVerifyResult.compatible ? "模型兼容验证通过" : "检测到退化并已自动回滚"}
                    </Badge>
                    <span className="text-caption text-ink-secondary">
                      已验证目标 {modelVerifyResult.verifiedTargetIds.length} 个 · 自动回滚 {modelVerifyResult.rolledBackTargets.length} 个
                    </span>
                  </div>
                  {modelVerifyResult.rolledBackTargets.length > 0 ? (
                    <p className="font-mono text-micro text-danger">
                      回滚详情：{modelVerifyResult.rolledBackTargets.map((r) => `${r.targetId} (r${r.fromRevision}→r${r.toRevision})`).join("，")}
                    </p>
                  ) : null}
                  {modelVerifyResult.replayReport ? <ReplayReportCard report={modelVerifyResult.replayReport} /> : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
