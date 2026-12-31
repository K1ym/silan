import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  CreatePlaybookV2Input, PlanEffectClass, PlanStepActionKind,
  PlaybookAcceptancePredicate, PlaybookDefinitionV2, PlaybookEvolutionProposal,
  PlaybookRunV2, Space, SpaceRecipePackage,
} from "@silan/contracts";
import {
  Badge, Button, CollapsibleSection, EmptyState, ErrorBanner, Icon, Input, SelectField, Tabs, Textarea,
} from "@silan/ui/components";
import {
  automationApi,
  type ExportSpaceRecipeResponse, type ImportSpaceRecipeResponse,
  type PlaybookShadowGateReportView, type PlaybookVersionInfoView, type SpaceRecipeTemplateView,
} from "../transport/automation-api.ts";

export interface PlaybooksRecipesPanelProps {
  readonly space: Space | null;
  readonly labMode?: boolean;
  readonly onToast?: (msg: string) => void;
  readonly onSpaceImported?: (space: Space) => void;
}

type PanelTab = "playbooks" | "recipes";
type PredicateKindOption = PlaybookAcceptancePredicate["kind"];
type DetExpr = "all_steps_verified" | "non_empty_output" | "zero_discrepancies" | "numeric_tolerance_pass" | "min_evidence_count";

interface CreateFormState {
  slug: string; name: string; description: string; status: "draft" | "published";
  stepTitle: string; stepDescription: string; actionKind: PlanStepActionKind;
  effectClass: PlanEffectClass; binding: string; predKind: PredicateKindOption;
  predLabel: string; predExpr: DetExpr; predDetail: string;
}

const EMPTY_CREATE_FORM: CreateFormState = {
  slug: "", name: "", description: "", status: "published",
  stepTitle: "", stepDescription: "", actionKind: "inspect",
  effectClass: "pure_read", binding: "deterministic", predKind: "deterministic_assertion",
  predLabel: "", predExpr: "all_steps_verified", predDetail: "",
};

const ACTION_KIND_OPTIONS = [
  { value: "inspect", label: "读取检视" }, { value: "compute", label: "确定性计算" },
  { value: "draft", label: "草稿整理" }, { value: "verify", label: "核验检查" },
  { value: "external_effect", label: "外部动作" },
];
const EFFECT_CLASS_OPTIONS = [
  { value: "pure_read", label: "仅读取" }, { value: "reversible", label: "可撤回" },
  { value: "compensatable", label: "可补偿" }, { value: "irreversible", label: "需确认不可逆" },
];
const BINDING_OPTIONS = [
  { value: "deterministic", label: "本机固定步骤执行" }, { value: "s2", label: "Silan 智能推理执行" },
];
const PRED_KIND_OPTIONS = [
  { value: "deterministic_assertion", label: "自动条件校验" }, { value: "human_signoff", label: "人工签核" },
  { value: "isolated_rubric_review", label: "独立评分复核" }, { value: "sandbox_recipe", label: "沙箱核验配方" },
];
const DET_EXPR_OPTIONS = [
  { value: "all_steps_verified", label: "全部步骤验证通过" }, { value: "non_empty_output", label: "输出结果非空" },
  { value: "zero_discrepancies", label: "核对零差异" }, { value: "numeric_tolerance_pass", label: "数值误差在允许范围内" },
  { value: "min_evidence_count", label: "满足最少证据数量" },
];
const STATUS_OPTIONS = [{ value: "published", label: "已发布" }, { value: "draft", label: "草稿" }];

const RUN_META: Readonly<Record<PlaybookRunV2["status"], { label: string; tone: "neutral" | "accent" | "confirm" | "success" | "danger" }>> = {
  running: { label: "执行中", tone: "accent" }, awaiting_signoff: { label: "等待人工签核", tone: "confirm" },
  completed: { label: "已完成", tone: "success" }, failed: { label: "未通过", tone: "danger" },
};
const PROP_META: Readonly<Record<PlaybookEvolutionProposal["status"], { label: string; tone: "neutral" | "confirm" | "success" | "danger" }>> = {
  pending: { label: "待裁决", tone: "confirm" }, approved: { label: "已批准发布", tone: "success" },
  rejected: { label: "已拒绝", tone: "danger" }, superseded: { label: "已被替代", tone: "neutral" },
};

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

function formatTime(epochMs: number | null | undefined): string {
  if (!epochMs || epochMs <= 0) return "暂无";
  try {
    return new Date(epochMs).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch {
    return "近期";
  }
}

function deriveSlugFromName(name: string): string {
  const ascii = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return ascii || `flow-${Date.now().toString(36)}`;
}

function buildRecipeFromTemplate(tpl: SpaceRecipeTemplateView): SpaceRecipePackage {
  return {
    schemaVersion: 1,
    name: tpl.label,
    description: tpl.summary,
    tags: [tpl.id],
    guidance: {
      purpose: tpl.summary,
      instructionFiles: tpl.capabilities.instructionFiles ?? [],
      starterChecklist: tpl.capabilities.verificationRecipes.flatMap((r) => r.assertions ?? []).slice(0, 24),
    },
    capabilities: {
      verificationRecipes: tpl.capabilities.verificationRecipes,
      reviewRecipes: tpl.capabilities.reviewRecipes,
      ...(tpl.capabilities.customInstructions ? { customInstructions: tpl.capabilities.customInstructions } : {}),
      ...(tpl.capabilities.instructionFiles?.length ? { instructionFiles: tpl.capabilities.instructionFiles } : {}),
    },
    playbooks: [],
    surfaceTemplates: [],
    proactiveDefaults: {
      enabled: false, emailReplyEnabled: false, calendarChangeEnabled: false, allowDraftReplies: false,
      allowMarginNotes: true, routineIntervalMs: 30 * 60_000, externalConnectorsEnabled: false, mountedFoldersCount: 0,
    },
  };
}

export function PlaybooksRecipesPanel({
  space,
  labMode = false,
  onToast,
  onSpaceImported,
}: PlaybooksRecipesPanelProps) {
  const [activeTab, setActiveTab] = useState<PanelTab>("playbooks");
  const [playbooks, setPlaybooks] = useState<PlaybookDefinitionV2[]>([]);
  const [loadingPlaybooks, setLoadingPlaybooks] = useState(false);
  const [playbooksError, setPlaybooksError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [runs, setRuns] = useState<PlaybookRunV2[]>([]);
  const [versions, setVersions] = useState<PlaybookVersionInfoView[]>([]);
  const [proposals, setProposals] = useState<PlaybookEvolutionProposal[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [showAdvancedCreate, setShowAdvancedCreate] = useState(labMode);
  const [form, setForm] = useState<CreateFormState>(EMPTY_CREATE_FORM);
  const [creating, setCreating] = useState(false);

  const [runInputsJson, setRunInputsJson] = useState("{}");
  const [runningId, setRunningId] = useState<string | null>(null);
  const [signingRunId, setSigningRunId] = useState<string | null>(null);
  const [rollingBackVersion, setRollingBackVersion] = useState<number | null>(null);
  const [evolutionRationale, setEvolutionRationale] = useState("");
  const [proposingEvolution, setProposingEvolution] = useState(false);
  const [lastShadowGate, setLastShadowGate] = useState<PlaybookShadowGateReportView | null>(null);
  const [lastEvolutionNote, setLastEvolutionNote] = useState<string | null>(null);
  const [resolvingProposalId, setResolvingProposalId] = useState<string | null>(null);

  const [exportedRecipe, setExportedRecipe] = useState<ExportSpaceRecipeResponse | null>(null);
  const [exporting, setExporting] = useState(false);
  const [recipeError, setRecipeError] = useState<string | null>(null);
  const [importSpaceName, setImportSpaceName] = useState("");
  const [importJsonText, setImportJsonText] = useState("");
  const [importing, setImporting] = useState(false);
  const [importReceipt, setImportReceipt] = useState<ImportSpaceRecipeResponse | null>(null);
  const [templates, setTemplates] = useState<SpaceRecipeTemplateView[]>([]);
  const [loadingTemplates, setLoadingTemplates] = useState(false);

  useEffect(() => {
    setShowAdvancedCreate(labMode);
  }, [labMode]);

  const selectedPlaybook = useMemo(
    () => playbooks.find((p) => p.id === selectedId) ?? playbooks[0] ?? null,
    [playbooks, selectedId],
  );

  const loadPlaybookDetail = useCallback(async (spaceId: string, pb: PlaybookDefinitionV2) => {
    setLoadingDetail(true);
    setDetailError(null);
    const [runsRes, versionsRes, detailRes] = await Promise.allSettled([
      automationApi.listPlaybookV2Runs(spaceId, pb.id),
      automationApi.listPlaybookV2Versions(spaceId, pb.slug),
      automationApi.getPlaybookV2Detail(spaceId, pb.id),
    ]);
    if (runsRes.status === "fulfilled") setRuns(runsRes.value.runs);
    else if (detailRes.status === "fulfilled") setRuns(detailRes.value.runs);
    else {
      setRuns([]);
      setDetailError(runsRes.reason instanceof Error ? runsRes.reason.message : "读取运行记录失败");
    }
    setVersions(versionsRes.status === "fulfilled" ? versionsRes.value.versions : []);
    setProposals(detailRes.status === "fulfilled" ? detailRes.value.proposals : []);
    setLoadingDetail(false);
  }, []);

  const loadPlaybooks = useCallback(async () => {
    if (!space) { setPlaybooks([]); return; }
    setLoadingPlaybooks(true);
    setPlaybooksError(null);
    try {
      const res = await automationApi.listPlaybooksV2(space.id);
      setPlaybooks(res.playbooks);
      setSelectedId((prev) => (prev && res.playbooks.some((p) => p.id === prev) ? prev : (res.playbooks[0]?.id ?? null)));
    } catch (err) {
      setPlaybooksError(err instanceof Error ? err.message : "读取常用流程列表失败");
    } finally {
      setLoadingPlaybooks(false);
    }
  }, [space]);

  const loadTemplates = useCallback(async () => {
    setLoadingTemplates(true);
    try {
      const res = await automationApi.listRecipeTemplates();
      setTemplates(res.templates);
    } catch (err) {
      setRecipeError(err instanceof Error ? err.message : "读取配方模板失败");
    } finally {
      setLoadingTemplates(false);
    }
  }, []);

  useEffect(() => {
    setExportedRecipe(null);
    setImportReceipt(null);
    setLastShadowGate(null);
    setLastEvolutionNote(null);
    void loadPlaybooks();
  }, [loadPlaybooks]);

  useEffect(() => {
    if (space && selectedPlaybook) void loadPlaybookDetail(space.id, selectedPlaybook);
    else { setRuns([]); setVersions([]); setProposals([]); }
  }, [loadPlaybookDetail, selectedPlaybook, space]);

  useEffect(() => {
    if (activeTab === "recipes") void loadTemplates();
  }, [activeTab, loadTemplates]);

  const handleCreatePlaybook = async () => {
    if (!space) return;
    const name = form.name.trim();
    const desc = form.description.trim();
    const stepTitle = form.stepTitle.trim();
    const slug = form.slug.trim().toLowerCase() || deriveSlugFromName(name);
    if (!name || !desc || !stepTitle) {
      setPlaybooksError("请完整填写流程名称、说明及首个步骤标题");
      return;
    }
    const label = form.predLabel.trim() || "核心验收条件";
    const predicate: PlaybookAcceptancePredicate =
      form.predKind === "human_signoff"
        ? { id: "pred_signoff_1", kind: "human_signoff", label, required: true, prompt: form.predDetail.trim() || "请复核本流程产出并确认签核" }
        : form.predKind === "isolated_rubric_review"
          ? { id: "pred_rubric_1", kind: "isolated_rubric_review", label, required: true, rubric: form.predDetail.trim() || "核查结论完整、清晰且有证据支撑", minPassScore: 0.75 }
          : form.predKind === "sandbox_recipe"
            ? { id: "pred_sandbox_1", kind: "sandbox_recipe", label, required: true, ...(form.predDetail.trim() ? { recipeName: form.predDetail.trim() } : {}) }
            : { id: "pred_assert_1", kind: "deterministic_assertion", label, required: true, expression: form.predExpr };

    const payload: CreatePlaybookV2Input = {
      slug, name, description: desc, status: form.status, inputs: [],
      steps: [{
        id: "step_1", title: stepTitle, description: form.stepDescription.trim() || stepTitle,
        actionKind: form.actionKind, effectClass: form.effectClass, executorBinding: form.binding,
        botId: null, requiredInputs: [], dependsOn: [],
      }],
      acceptancePredicates: [predicate], replanHints: [], contributorBotIds: [],
    };

    setCreating(true);
    setPlaybooksError(null);
    try {
      const res = await automationApi.createPlaybookV2(space.id, payload);
      setPlaybooks((prev) => [res.playbook, ...prev]);
      setSelectedId(res.playbook.id);
      setShowCreateForm(false);
      setForm(EMPTY_CREATE_FORM);
      onToast?.(`已创建常用流程「${res.playbook.name}」(v${res.playbook.version})`);
    } catch (err) {
      setPlaybooksError(err instanceof Error ? err.message : "创建常用流程失败");
    } finally {
      setCreating(false);
    }
  };

  const handleRunPlaybook = async (pb: PlaybookDefinitionV2) => {
    if (!space) return;
    let parsedInputs: Record<string, unknown> = {};
    if (labMode && runInputsJson.trim()) {
      try {
        const raw = JSON.parse(runInputsJson);
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          setDetailError("输入参数必须是合法的 JSON 对象");
          return;
        }
        parsedInputs = raw as Record<string, unknown>;
      } catch {
        setDetailError("输入参数 JSON 解析失败，请检查语法");
        return;
      }
    }
    setRunningId(pb.id);
    setDetailError(null);
    try {
      const res = await automationApi.runPlaybookV2(space.id, pb.id, { inputs: parsedInputs });
      setSelectedId(pb.id);
      setRuns((prev) => [res.run, ...prev.filter((r) => r.id !== res.run.id)]);
      onToast?.(res.run.status === "awaiting_signoff" ? "流程已执行，等待本人签核" : `流程执行结束：${RUN_META[res.run.status].label}`);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "执行常用流程失败");
    } finally {
      setRunningId(null);
    }
  };

  const handleSignoffRun = async (run: PlaybookRunV2) => {
    if (!space || !selectedPlaybook) return;
    const pendingIds = run.acceptanceResults.filter((r) => r.kind === "human_signoff" && !r.passed).map((r) => r.predicateId);
    const approvedIds = pendingIds.length > 0
      ? pendingIds
      : selectedPlaybook.acceptancePredicates.filter((p) => p.kind === "human_signoff").map((p) => p.id);
    if (approvedIds.length === 0) { setDetailError("当前运行记录没有待签核项"); return; }
    setSigningRunId(run.id);
    setDetailError(null);
    try {
      const res = await automationApi.signoffPlaybookV2Run(space.id, selectedPlaybook.id, run.id, approvedIds);
      setRuns((prev) => prev.map((item) => (item.id === res.run.id ? res.run : item)));
      onToast?.(`已完成人工签核，状态更新为「${RUN_META[res.run.status].label}」`);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "签核提交失败");
    } finally {
      setSigningRunId(null);
    }
  };

  const handleRollbackVersion = async (targetVersion: number) => {
    if (!space || !selectedPlaybook) return;
    setRollingBackVersion(targetVersion);
    setDetailError(null);
    try {
      const res = await automationApi.rollbackPlaybookV2(space.id, selectedPlaybook.slug, { targetVersion });
      setVersions(res.versions);
      await loadPlaybooks();
      setSelectedId(res.playbook.id);
      onToast?.(`已将流程从 v${res.previousVersion} 回滚至 v${res.activeVersion}`);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "版本回滚失败");
    } finally {
      setRollingBackVersion(null);
    }
  };

  const handleProposeEvolution = async () => {
    if (!space || !selectedPlaybook) return;
    setProposingEvolution(true);
    setDetailError(null);
    setLastEvolutionNote(null);
    try {
      const res = await automationApi.proposePlaybookV2Evolution(space.id, selectedPlaybook.id, {
        maxRunsToAnalyze: 10,
        ...(evolutionRationale.trim() ? { rationale: evolutionRationale.trim() } : {}),
      });
      setLastShadowGate(res.shadowGate);
      if (res.proposal) {
        const created = res.proposal;
        setProposals((prev) => [created, ...prev.filter((p) => p.id !== created.id)]);
      }
      if (!res.proposal && res.reason) setLastEvolutionNote(`当前记录未发现可改进的摩擦点（${res.reason}）`);
      else if (res.shadowGate && !res.shadowGate.passed) setLastEvolutionNote(`影子回归门控拦截：${res.shadowGate.evidenceLine}`);
      else if (res.proposal) {
        setLastEvolutionNote(`已生成优化提案 ${res.proposal.id}，影子门控已通过，等待本人批准发布`);
        onToast?.("优化提案已生成并通过影子回归门控");
      }
      setEvolutionRationale("");
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "生成优化提案失败");
    } finally {
      setProposingEvolution(false);
    }
  };

  const handleResolveProposal = async (proposalId: string, decision: "approve" | "reject") => {
    if (!space || !selectedPlaybook) return;
    setResolvingProposalId(proposalId);
    setDetailError(null);
    try {
      const res = await automationApi.resolvePlaybookV2Proposal(space.id, selectedPlaybook.id, proposalId, decision);
      setProposals((prev) => prev.map((p) => (p.id === res.proposal.id ? res.proposal : p)));
      if (res.publishedPlaybook) {
        await loadPlaybooks();
        setSelectedId(res.publishedPlaybook.id);
        onToast?.(`提案已批准并发布 v${res.publishedPlaybook.version}`);
      } else {
        onToast?.(decision === "approve" ? "已批准提案" : "已拒绝该提案");
      }
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "裁决提案失败");
    } finally {
      setResolvingProposalId(null);
    }
  };

  const handleExportRecipe = async () => {
    if (!space) return;
    setExporting(true);
    setRecipeError(null);
    try {
      const res = await automationApi.exportSpaceRecipe(space.id);
      setExportedRecipe(res);
      onToast?.(`已导出「${space.name}」配方，脱敏 ${res.audit.strippedHostPathsCount} 处路径`);
    } catch (err) {
      setRecipeError(err instanceof Error ? err.message : "导出空间配方失败");
    } finally {
      setExporting(false);
    }
  };

  const handleImportRecipe = async () => {
    const trimmed = importJsonText.trim();
    if (!trimmed) { setRecipeError("请先粘贴空间配方内容，或从下方模板载入草稿"); return; }
    let parsed: unknown;
    try { parsed = JSON.parse(trimmed); } catch { setRecipeError("配方 JSON 格式不正确，请检查语法"); return; }
    setImporting(true);
    setRecipeError(null);
    try {
      const payload = parsed && typeof parsed === "object" && !Array.isArray(parsed) && "recipe" in parsed
        ? { ...(parsed as { recipe: SpaceRecipePackage; spaceId?: string; spaceName?: string; targetSpaceId?: string }), ...(importSpaceName.trim() ? { spaceName: importSpaceName.trim() } : {}) }
        : { recipe: parsed as SpaceRecipePackage, ...(importSpaceName.trim() ? { spaceName: importSpaceName.trim() } : {}) };
      const res = await automationApi.importSpaceRecipe(payload);
      setImportReceipt(res);
      onSpaceImported?.(res.space);
      onToast?.(`已按安全静默模式导入空间「${res.space.name}」`);
    } catch (err) {
      setRecipeError(err instanceof Error ? err.message : "导入空间配方失败");
    } finally {
      setImporting(false);
    }
  };

  return (
    <section className="space-y-6 bg-surface p-4 rounded-card">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 overflow-x-auto pb-1">
          <Tabs
            value={activeTab}
            onValueChange={(v) => setActiveTab(v as PanelTab)}
            variant="underline"
            size="sm"
            className="shrink-0 whitespace-nowrap"
            ariaLabel="流程与配方切换"
            items={[
              { value: "playbooks", label: "常用流程", icon: "play", count: playbooks.length },
              { value: "recipes", label: "空间配方", icon: "layers", count: templates.length },
            ]}
          />
        </div>
        <Button variant="ghost" size="xs" className="shrink-0" onClick={() => void (activeTab === "playbooks" ? loadPlaybooks() : loadTemplates())}>
          <Icon name="refresh" size="sm" />
          刷新
        </Button>
      </div>

      {activeTab === "playbooks" ? (
        !space ? (
          <EmptyState compact icon="folder" title="尚未选择空间" />
        ) : (
          <div className="space-y-6">
            {playbooksError ? <ErrorBanner message={playbooksError} onRetry={() => void loadPlaybooks()} onDismiss={() => setPlaybooksError(null)} /> : null}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-ui font-semibold text-ink">空间常用流程</h3>
              <Button variant={showCreateForm ? "secondary" : "primary"} size="xs" onClick={() => setShowCreateForm((v) => !v)}>
                <Icon name={showCreateForm ? "x" : "plus"} size="sm" />
                {showCreateForm ? "收起表单" : "新建常用流程"}
              </Button>
            </div>

            {showCreateForm ? (
              <div className="rounded-control bg-recessed p-4 space-y-3">
                <Input label="流程名称" placeholder="例如：周报交叉核验与签核" value={form.name} onValueChange={(v) => setForm((f) => ({ ...f, name: v }))} variant="surface" />
                <Textarea label="流程说明" placeholder="说明适用场景与预期产出" value={form.description} onValueChange={(v) => setForm((f) => ({ ...f, description: v }))} variant="surface" rows={2} />
                <Input label="首个步骤标题" placeholder="例如：汇总证据并生成核对摘要" value={form.stepTitle} onValueChange={(v) => setForm((f) => ({ ...f, stepTitle: v }))} variant="surface" />
                <Input label="步骤说明" placeholder="留空默认同标题" value={form.stepDescription} onValueChange={(v) => setForm((f) => ({ ...f, stepDescription: v }))} variant="surface" />

                <CollapsibleSection
                  open={showAdvancedCreate}
                  onOpenChange={setShowAdvancedCreate}
                  triggerClassName="w-full py-2 flex items-center justify-between text-caption font-medium text-ink-secondary hover:text-ink border-t border-hairline cursor-pointer"
                  trigger={<span className="inline-flex items-center gap-2"><Icon name="sliders" size="sm" /><span>高级流程参数</span></span>}
                  panelClassName="pt-2 space-y-3"
                >
                  <Input label="流程标识" placeholder="留空将自动生成" value={form.slug} onValueChange={(v) => setForm((f) => ({ ...f, slug: v }))} variant="surface" />
                  <LabeledSelect label="发布状态" value={form.status} onChange={(v) => setForm((f) => ({ ...f, status: v as "draft" | "published" }))} options={STATUS_OPTIONS} />
                  <LabeledSelect label="执行方式" value={form.binding} onChange={(v) => setForm((f) => ({ ...f, binding: v }))} options={BINDING_OPTIONS} />
                  <LabeledSelect label="步骤动作类型" value={form.actionKind} onChange={(v) => setForm((f) => ({ ...f, actionKind: v as PlanStepActionKind }))} options={ACTION_KIND_OPTIONS} />
                  <LabeledSelect label="影响等级" value={form.effectClass} onChange={(v) => setForm((f) => ({ ...f, effectClass: v as PlanEffectClass }))} options={EFFECT_CLASS_OPTIONS} />
                  <LabeledSelect label="验收方式" value={form.predKind} onChange={(v) => setForm((f) => ({ ...f, predKind: v as PredicateKindOption }))} options={PRED_KIND_OPTIONS} />
                  <Input label="验收名称" placeholder="例如：全部步骤验证通过" value={form.predLabel} onValueChange={(v) => setForm((f) => ({ ...f, predLabel: v }))} variant="surface" />
                  {form.predKind === "deterministic_assertion" ? (
                    <LabeledSelect label="自动校验规则" value={form.predExpr} onChange={(v) => setForm((f) => ({ ...f, predExpr: v as DetExpr }))} options={DET_EXPR_OPTIONS} />
                  ) : (
                    <Input
                      label={form.predKind === "human_signoff" ? "人工签核提示语" : form.predKind === "isolated_rubric_review" ? "独立复核评分标准" : "沙箱核验配方名称（可选）"}
                      value={form.predDetail}
                      onValueChange={(v) => setForm((f) => ({ ...f, predDetail: v }))}
                      variant="surface"
                    />
                  )}
                </CollapsibleSection>

                <div className="flex justify-end gap-2 pt-2">
                  <Button variant="ghost" size="sm" onClick={() => setShowCreateForm(false)}>取消</Button>
                  <Button variant="primary" size="sm" disabled={creating} onClick={() => void handleCreatePlaybook()}>
                    {creating ? "创建中..." : "保存并发布流程"}
                  </Button>
                </div>
              </div>
            ) : null}

            {loadingPlaybooks ? (
              <p className="text-caption text-ink-muted py-4">正在读取常用流程列表...</p>
            ) : playbooks.length === 0 ? (
              <EmptyState compact icon="play" title="当前空间尚无常用流程" />
            ) : (
              <div className="divide-y divide-hairline border-t border-b border-hairline">
                {playbooks.map((pb) => {
                  const isSelected = selectedPlaybook?.id === pb.id;
                  return (
                    <div key={pb.id} className={`flex flex-wrap items-center justify-between gap-3 py-3 px-2 ${isSelected ? "bg-recessed rounded-sm" : ""}`}>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-ui font-semibold text-ink">{pb.name}</span>
                          <Badge tone="accent" size="xs">v{pb.version}</Badge>
                          <Badge tone={pb.status === "published" ? "success" : "neutral"} size="xs">
                            {pb.status === "published" ? "已发布" : pb.status === "draft" ? "草稿" : "已归档"}
                          </Badge>
                          {labMode ? <span className="font-mono text-micro text-ink-muted">{pb.slug}</span> : null}
                        </div>
                        <p className="text-caption text-ink-secondary">{pb.description}</p>
                        <p className="text-micro text-ink-muted">
                          {pb.steps.length} 步骤 · {pb.acceptancePredicates.length} 项验收 · 更新于 {formatTime(pb.updatedAtMs)}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Button variant={isSelected ? "solid" : "ghost"} size="xs" onClick={() => setSelectedId(pb.id)}>
                          {isSelected ? "当前检视" : "查看详情"}
                        </Button>
                        <Button variant="primary" size="xs" disabled={runningId === pb.id} onClick={() => void handleRunPlaybook(pb)}>
                          <Icon name="play" size="sm" />
                          {runningId === pb.id ? "执行中..." : "执行"}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {selectedPlaybook ? (
              <div className="space-y-6 pt-2">
                {detailError ? <ErrorBanner message={detailError} onDismiss={() => setDetailError(null)} /> : null}

                {labMode ? (
                  <div className="rounded-control bg-recessed p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-ui font-semibold text-ink">运行参数 · {selectedPlaybook.name} (v{selectedPlaybook.version})</h4>
                      <Button variant="primary" size="xs" disabled={runningId === selectedPlaybook.id} onClick={() => void handleRunPlaybook(selectedPlaybook)}>
                        <Icon name="play" size="sm" />
                        {runningId === selectedPlaybook.id ? "执行中..." : "带参数运行"}
                      </Button>
                    </div>
                    <Textarea label="输入参数 JSON" value={runInputsJson} onValueChange={setRunInputsJson} variant="surface" rows={2} textareaClassName="font-mono text-caption" />
                  </div>
                ) : null}

                <div className="space-y-3 border-t border-hairline pt-4">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-ui font-semibold text-ink">执行记录与人工签核</h4>
                    <span className="text-micro text-ink-muted">共 {runs.length} 条</span>
                  </div>
                  {loadingDetail ? (
                    <p className="text-caption text-ink-muted">正在加载运行与版本历史...</p>
                  ) : runs.length === 0 ? (
                    <p className="text-caption text-ink-muted">暂无执行记录。</p>
                  ) : (
                    <div className="divide-y divide-hairline">
                      {runs.map((run) => {
                        const meta = RUN_META[run.status];
                        const needsSignoff = run.status === "awaiting_signoff" || run.acceptanceResults.some((a) => a.kind === "human_signoff" && !a.passed);
                        return (
                          <div key={run.id} className="py-3 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <Badge tone={meta.tone} size="xs" dot>{meta.label}</Badge>
                                <span className="text-micro text-ink-muted">v{run.playbookVersion} · 介入 {run.interventionCount} 次</span>
                                {labMode ? <span className="font-mono text-micro text-ink-muted">{run.id}</span> : null}
                              </div>
                              {needsSignoff ? (
                                <Button variant="primary" size="xs" disabled={signingRunId === run.id} onClick={() => void handleSignoffRun(run)}>
                                  <Icon name="check" size="sm" />
                                  {signingRunId === run.id ? "签核中..." : "确认人工签核"}
                                </Button>
                              ) : null}
                            </div>
                            <p className="text-caption text-ink-secondary">{run.deliverableSummary}</p>
                            {run.acceptanceResults.length > 0 ? (
                              <div className="flex flex-wrap gap-2">
                                {run.acceptanceResults.map((acc) => (
                                  <Badge key={acc.predicateId} tone={acc.passed ? "success" : "confirm"} size="xs">
                                    {acc.passed ? "已通过" : "待确认"} · {acc.detail}
                                  </Badge>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="space-y-3 border-t border-hairline pt-4">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-ui font-semibold text-ink">版本历史与一键回滚</h4>
                    <span className="text-micro text-ink-muted">共 {versions.length} 个版本</span>
                  </div>
                  {versions.length === 0 ? (
                    <p className="text-caption text-ink-muted">暂无历史版本快照。</p>
                  ) : (
                    <div className="divide-y divide-hairline">
                      {versions.map((ver) => (
                        <div key={ver.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-ui font-semibold text-ink">v{ver.version}</span>
                            {ver.isActive ? <Badge tone="accent" size="xs" dot>当前生效</Badge> : null}
                            <span className="text-caption text-ink-secondary">{ver.name}</span>
                            <span className="text-micro text-ink-muted">更新于 {formatTime(ver.updatedAtMs)}</span>
                          </div>
                          {!ver.isActive ? (
                            <Button variant="secondary" size="xs" disabled={rollingBackVersion === ver.version} onClick={() => void handleRollbackVersion(ver.version)}>
                              <Icon name="undo" size="sm" />
                              {rollingBackVersion === ver.version ? "回滚中..." : `回滚至 v${ver.version}`}
                            </Button>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {labMode ? (
                  <div className="space-y-4 border-t border-hairline pt-4">
                    <h4 className="text-ui font-semibold text-ink">遥测演进提案与影子回归门控</h4>
                    <div className="space-y-3">
                      <Input label="演进动机备注（可选）" placeholder="留空自动归纳" value={evolutionRationale} onValueChange={setEvolutionRationale} />
                      <Button variant="secondary" size="sm" disabled={proposingEvolution} onClick={() => void handleProposeEvolution()}>
                        <Icon name="sparkles" size="sm" />
                        {proposingEvolution ? "分析遥测中..." : "提出演进提案"}
                      </Button>
                    </div>
                    {lastEvolutionNote ? <p className="text-caption text-ink-secondary">{lastEvolutionNote}</p> : null}
                    {lastShadowGate ? (
                      <div className="rounded-control bg-recessed p-4 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge tone={lastShadowGate.passed ? "success" : "danger"} size="xs" dot>
                            {lastShadowGate.passed ? "影子回归门控通过" : "影子回归门控拦截"}
                          </Badge>
                          <span className="font-mono text-micro text-ink-muted">{lastShadowGate.verificationStatus}</span>
                        </div>
                        <p className="text-caption text-ink">{lastShadowGate.evidenceLine}</p>
                        {lastShadowGate.pairedMetrics ? (
                          <p className="font-mono text-micro text-ink-muted">
                            fixes={lastShadowGate.pairedMetrics.fixes ?? 0} · breaks={lastShadowGate.pairedMetrics.breaks ?? 0} · NFR={lastShadowGate.pairedMetrics.negativeFlipRate ?? 0}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                    {proposals.length === 0 ? (
                      <p className="text-caption text-ink-muted">当前流程暂无待处理演进提案。</p>
                    ) : (
                      <div className="divide-y divide-hairline">
                        {proposals.map((prop) => {
                          const meta = PROP_META[prop.status];
                          return (
                            <div key={prop.id} className="py-3 space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  <Badge tone={meta.tone} size="xs">{meta.label}</Badge>
                                  <span className="font-mono text-micro text-ink-secondary">{prop.id}</span>
                                  <span className="text-micro text-ink-muted">
                                    基于 v{prop.baseVersion} · {prop.patchOps.length} 项补丁 · {prop.evidenceTelemetryIds.length} 条证据
                                  </span>
                                  {prop.publishedVersion ? <Badge tone="accent" size="xs">已发布 v{prop.publishedVersion}</Badge> : null}
                                </div>
                                {prop.status === "pending" ? (
                                  <div className="flex items-center gap-2">
                                    <Button variant="ghost" size="xs" disabled={resolvingProposalId === prop.id} onClick={() => void handleResolveProposal(prop.id, "reject")}>拒绝</Button>
                                    <Button variant="primary" size="xs" disabled={resolvingProposalId === prop.id} onClick={() => void handleResolveProposal(prop.id, "approve")}>
                                      {resolvingProposalId === prop.id ? "处理中..." : "批准并发布"}
                                    </Button>
                                  </div>
                                ) : null}
                              </div>
                              <p className="text-caption text-ink-secondary">{prop.rationale}</p>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        )
      ) : (
        <div className="space-y-6">
          {recipeError ? <ErrorBanner message={recipeError} onDismiss={() => setRecipeError(null)} /> : null}

          <div className="space-y-3">
            <h3 className="text-ui font-semibold text-ink">导出当前空间配方</h3>
            <Button variant="primary" size="sm" disabled={!space || exporting} onClick={() => void handleExportRecipe()}>
              <Icon name="download" size="sm" />
              {exporting ? "导出扫描中..." : "导出空间配方 JSON"}
            </Button>
            {exportedRecipe ? (
              <div className="rounded-control bg-recessed p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="success" size="xs" icon="shield">防泄密扫描通过</Badge>
                    <Badge tone="neutral" size="xs">已脱敏路径 {exportedRecipe.audit.strippedHostPathsCount} 处</Badge>
                    <Badge tone="neutral" size="xs">0 私密数据</Badge>
                  </div>
                  <Button variant="secondary" size="xs" onClick={() => { void navigator.clipboard?.writeText(JSON.stringify(exportedRecipe.recipe, null, 2)); onToast?.("已复制配方 JSON"); }}>
                    <Icon name="copy" size="sm" />
                    复制 JSON
                  </Button>
                </div>
                <Textarea label="导出的可移植配方 JSON" readOnly rows={6} variant="surface" value={JSON.stringify(exportedRecipe.recipe, null, 2)} textareaClassName="font-mono text-micro" />
              </div>
            ) : null}
          </div>

          <div className="space-y-3 border-t border-hairline pt-4">
            <h3 className="text-ui font-semibold text-ink">导入空间配方</h3>
            <Input label="新空间名称（可选，默认使用配方名称）" placeholder="例如：季度研究工作区" value={importSpaceName} onValueChange={setImportSpaceName} />
            <Textarea label="空间配方 JSON" placeholder="粘贴可移植空间配方 JSON..." rows={5} value={importJsonText} onValueChange={setImportJsonText} textareaClassName="font-mono text-caption" />
            <div className="flex justify-end">
              <Button variant="primary" size="sm" disabled={importing} onClick={() => void handleImportRecipe()}>
                <Icon name="plus" size="sm" />
                {importing ? "校验并导入中..." : "导入空间配方"}
              </Button>
            </div>
            {importReceipt ? (
              <div className="rounded-control bg-recessed p-4 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="success" size="xs" dot>导入成功：{importReceipt.space.name}</Badge>
                  <Badge tone="neutral" size="xs">常用流程 {importReceipt.importedPlaybooks.length} 个</Badge>
                  <Badge tone="neutral" size="xs">工具模板 {importReceipt.importedSurfaceCount} 个</Badge>
                  <Badge tone="confirm" size="xs">主动提醒默认关闭</Badge>
                </div>
                <ul className="space-y-1 text-caption text-ink-secondary">
                  {importReceipt.reviewChecklist.map((item) => <li key={item}>· {item}</li>)}
                </ul>
              </div>
            ) : null}
          </div>

          <div className="space-y-3 border-t border-hairline pt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-ui font-semibold text-ink">官方场景起步模板</h3>
              <span className="text-micro text-ink-muted">共 {templates.length} 套模板</span>
            </div>
            {loadingTemplates ? (
              <p className="text-caption text-ink-muted">正在加载起步配方模板...</p>
            ) : templates.length === 0 ? (
              <p className="text-caption text-ink-muted">暂无可用模板。</p>
            ) : (
              <div className="divide-y divide-hairline">
                {templates.map((tpl) => (
                  <div key={tpl.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-ui font-semibold text-ink">{tpl.label}</span>
                        <Badge tone="neutral" size="xs">{tpl.audience}</Badge>
                      </div>
                      <p className="text-caption text-ink-secondary">{tpl.summary}</p>
                      <p className="text-micro text-ink-muted">
                        核验配方 {tpl.capabilities.verificationRecipes.length} 条 · 复核模板 {tpl.capabilities.reviewRecipes.length} 条
                      </p>
                    </div>
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => {
                        setImportSpaceName(tpl.label);
                        setImportJsonText(JSON.stringify(buildRecipeFromTemplate(tpl), null, 2));
                        onToast?.(`已将模板「${tpl.label}」载入导入区`);
                      }}
                    >
                      载入导入区
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
