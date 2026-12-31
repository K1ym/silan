import { useCallback, useEffect, useState } from "react";
import type {
  ContractDriftAlert, FederationIdentityCard, FederationPeer, IncomingClaim,
  IncomingClaimDecisionAction, IncomingClaimStatus, PlanRun,
  ProactiveTriggerConfig, ProactiveTriggerRunRecord, ScanContractsResult, Space,
} from "@silan/contracts";
import {
  Badge, Button, EmptyState, ErrorBanner, Icon, Input, SelectField, Switch, Tabs, Textarea,
} from "@silan/ui/components";
import {
  automationApi, type CollaborationListItemView, type PlanRunBundleView,
} from "../transport/automation-api.ts";

export interface ProactivePlansPanelProps {
  readonly space: Space | null;
  readonly labMode?: boolean;
  readonly onToast?: (msg: string) => void;
}

type ProactivePanelTab = "proactive" | "plans" | "federation";

const INBOX_STATUS_OPTIONS = [
  { value: "__all__", label: "全部状态" },
  { value: "pending_review", label: "待人工审阅" },
  { value: "adopted", label: "已采纳" },
  { value: "disputed", label: "已提出异议" },
  { value: "rejected", label: "已拒绝" },
];
const PLAN_META: Readonly<Record<PlanRun["status"], { label: string; tone: "neutral" | "accent" | "confirm" | "success" | "danger" }>> = {
  draft: { label: "草稿", tone: "neutral" },
  running: { label: "执行中", tone: "accent" },
  replanning: { label: "调整计划中", tone: "confirm" },
  paused_epoch_flip: { label: "权限变更已暂停", tone: "confirm" },
  hysteresis_blocked: { label: "需确认补救动作", tone: "danger" },
  completed: { label: "已完成", tone: "success" },
  abandoned: { label: "已终止", tone: "neutral" },
};
const STEP_ACTION_LABELS: Readonly<Record<string, string>> = {
  inspect: "检视",
  compute: "计算",
  draft: "草稿",
  verify: "核验",
  external_effect: "外部操作",
};
const STEP_STATUS_LABELS: Readonly<Record<string, string>> = {
  pending: "待开始",
  ready: "就绪",
  running: "进行中",
  verified: "已完成",
  failed: "未通过",
  skipped: "已跳过",
};
const CLAIM_META: Readonly<Record<IncomingClaimStatus, { label: string; tone: "neutral" | "confirm" | "success" | "danger" }>> = {
  pending_review: { label: "待人工审阅", tone: "confirm" },
  adopted: { label: "已采纳入笔记", tone: "success" },
  disputed: { label: "已提出异议", tone: "danger" },
  rejected: { label: "已拒绝", tone: "neutral" },
};
const TRIGGER_RUN_META: Readonly<Record<ProactiveTriggerRunRecord["status"], { label: string; tone: "neutral" | "confirm" | "success" | "danger" }>> = {
  completed: { label: "已完成", tone: "success" },
  skipped_disabled: { label: "未启用跳过", tone: "neutral" },
  skipped_foreground_active: { label: "前台活跃退让", tone: "neutral" },
  skipped_budget: { label: "预算上限跳过", tone: "confirm" },
  skipped_no_match: { label: "无匹配事件", tone: "neutral" },
  blocked_leak_firewall: { label: "防泄密拦截", tone: "danger" },
  aborted: { label: "已中止", tone: "neutral" },
};

function formatTime(epochMs: number | null | undefined): string {
  if (!epochMs || epochMs <= 0) return "暂无";
  try {
    return new Date(epochMs).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch {
    return "近期";
  }
}

function SwitchRow({
  title, checked, disabled, onChange,
}: { title: string; checked: boolean; disabled?: boolean; onChange: (next: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <span className="text-ui text-ink">{title}</span>
      <Switch ariaLabel={title} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}

export function ProactivePlansPanel({ space, labMode = false, onToast }: ProactivePlansPanelProps) {
  const [activeTab, setActiveTab] = useState<ProactivePanelTab>("proactive");
  const effectiveTab: ProactivePanelTab = !labMode && activeTab === "federation" ? "proactive" : activeTab;

  const [triggerConfig, setTriggerConfig] = useState<ProactiveTriggerConfig | null>(null);
  const [triggerRuns, setTriggerRuns] = useState<ProactiveTriggerRunRecord[]>([]);
  const [intervalMinutes, setIntervalMinutes] = useState("30");
  const [maxActionsText, setMaxActionsText] = useState("3");
  const [loadingTriggers, setLoadingTriggers] = useState(false);
  const [savingTriggers, setSavingTriggers] = useState(false);
  const [triggerError, setTriggerError] = useState<string | null>(null);

  const [plans, setPlans] = useState<PlanRun[]>([]);
  const [selectedPlanBundle, setSelectedPlanBundle] = useState<PlanRunBundleView | null>(null);
  const [collaborations, setCollaborations] = useState<CollaborationListItemView[]>([]);
  const [driftAlerts, setDriftAlerts] = useState<ContractDriftAlert[]>([]);
  const [lastScanResult, setLastScanResult] = useState<ScanContractsResult | null>(null);
  const [loadingPlansTab, setLoadingPlansTab] = useState(false);
  const [plansError, setPlansError] = useState<string | null>(null);

  const [newPlanGoal, setNewPlanGoal] = useState("");
  const [newPlanStepTitle, setNewPlanStepTitle] = useState("");
  const [creatingPlan, setCreatingPlan] = useState(false);
  const [replanStepTitle, setReplanStepTitle] = useState("");
  const [regroundReason, setRegroundReason] = useState("");
  const [confirmCompensating, setConfirmCompensating] = useState(false);
  const [busyPlanAction, setBusyPlanAction] = useState(false);
  const [busyCollabId, setBusyCollabId] = useState<string | null>(null);
  const [scanningDrift, setScanningDrift] = useState(false);
  const [ackingKey, setAckingKey] = useState<string | null>(null);

  const [identity, setIdentity] = useState<FederationIdentityCard | null>(null);
  const [peers, setPeers] = useState<FederationPeer[]>([]);
  const [includeRevokedPeers, setIncludeRevokedPeers] = useState(false);
  const [claims, setClaims] = useState<IncomingClaim[]>([]);
  const [inboxStatusFilter, setInboxStatusFilter] = useState<string>("__all__");
  const [loadingFederation, setLoadingFederation] = useState(false);
  const [federationError, setFederationError] = useState<string | null>(null);

  const [showPeerForm, setShowPeerForm] = useState(false);
  const [peerForm, setPeerForm] = useState({ instanceId: "", displayName: "", publicKeyPem: "", endpointUrl: "", allowedSpaces: "" });
  const [registeringPeer, setRegisteringPeer] = useState(false);
  const [revokingPeerId, setRevokingPeerId] = useState<string | null>(null);
  const [claimReviewNotes, setClaimReviewNotes] = useState<Record<string, string>>({});
  const [decidingClaimId, setDecidingClaimId] = useState<string | null>(null);

  const loadProactiveTriggers = useCallback(async () => {
    if (!space) { setTriggerConfig(null); setTriggerRuns([]); return; }
    if (space.spaceKind === "shared") {
      setTriggerConfig(null); setTriggerRuns([]);
      setTriggerError("共享空间不支持启用个人主动提醒。");
      return;
    }
    setLoadingTriggers(true);
    setTriggerError(null);
    try {
      const [cfgRes, runsRes] = await Promise.all([
        automationApi.getProactiveTriggers(space.id),
        automationApi.listProactiveTriggerRuns(space.id, 30),
      ]);
      setTriggerConfig(cfgRes.config);
      setIntervalMinutes(String(Math.max(1, Math.round(cfgRes.config.routineIntervalMs / 60_000))));
      setMaxActionsText(String(cfgRes.config.maxActionsPerTick));
      setTriggerRuns(runsRes.runs);
    } catch (err) {
      setTriggerError(err instanceof Error ? err.message : "读取主动提醒配置失败");
    } finally {
      setLoadingTriggers(false);
    }
  }, [space]);

  const loadPlansAndDrift = useCallback(async () => {
    if (!space) { setPlans([]); setCollaborations([]); setDriftAlerts([]); setSelectedPlanBundle(null); return; }
    setLoadingPlansTab(true);
    setPlansError(null);
    try {
      const [plansRes, collabsRes, driftRes] = await Promise.all([
        automationApi.listSpacePlans(space.id),
        automationApi.listSpaceCollaborations(space.id),
        labMode ? automationApi.listWorkstreamDrift(space.id) : Promise.resolve({ alerts: [] as ContractDriftAlert[] }),
      ]);
      setPlans(plansRes.plans);
      setCollaborations(collabsRes.collaborations);
      setDriftAlerts(driftRes.alerts);
    } catch (err) {
      setPlansError(err instanceof Error ? err.message : "读取执行计划与协作记录失败");
    } finally {
      setLoadingPlansTab(false);
    }
  }, [labMode, space]);

  const loadFederation = useCallback(async () => {
    if (!labMode) return;
    setLoadingFederation(true);
    setFederationError(null);
    try {
      const [idRes, peersRes, inboxRes] = await Promise.all([
        automationApi.getFederationIdentity(),
        automationApi.listFederationPeers(includeRevokedPeers),
        automationApi.listFederationInbox({
          status: inboxStatusFilter === "__all__" ? undefined : (inboxStatusFilter as IncomingClaimStatus),
        }),
      ]);
      setIdentity(idRes.identity);
      setPeers(peersRes.peers);
      setClaims(inboxRes.claims);
    } catch (err) {
      setFederationError(err instanceof Error ? err.message : "读取联邦身份与收件箱失败");
    } finally {
      setLoadingFederation(false);
    }
  }, [inboxStatusFilter, includeRevokedPeers, labMode]);

  useEffect(() => {
    if (effectiveTab === "proactive") void loadProactiveTriggers();
    else if (effectiveTab === "plans") void loadPlansAndDrift();
    else void loadFederation();
  }, [effectiveTab, loadFederation, loadPlansAndDrift, loadProactiveTriggers]);

  const handleSaveProactiveConfig = async () => {
    if (!space || !triggerConfig) return;
    const mins = Math.max(1, Math.min(10_080, Math.floor(Number(intervalMinutes) || 30)));
    const maxActions = Math.max(1, Math.min(10, Math.floor(Number(maxActionsText) || 3)));
    setSavingTriggers(true);
    setTriggerError(null);
    try {
      const res = await automationApi.updateProactiveTriggers(space.id, {
        enabled: triggerConfig.enabled, emailReplyEnabled: triggerConfig.emailReplyEnabled,
        calendarChangeEnabled: triggerConfig.calendarChangeEnabled, allowDraftReplies: triggerConfig.allowDraftReplies,
        allowMarginNotes: triggerConfig.allowMarginNotes, routineIntervalMs: mins * 60_000, maxActionsPerTick: maxActions,
      });
      setTriggerConfig(res.config);
      onToast?.(res.config.enabled ? `已开启「${space.name}」主动提醒` : `已保存「${space.name}」提醒设置（关闭态）`);
    } catch (err) {
      setTriggerError(err instanceof Error ? err.message : "保存主动提醒配置失败");
    } finally {
      setSavingTriggers(false);
    }
  };

  const handleCreatePlan = async () => {
    if (!space || !newPlanGoal.trim() || !newPlanStepTitle.trim()) {
      setPlansError("请填写计划目标与初始步骤标题");
      return;
    }
    setCreatingPlan(true);
    setPlansError(null);
    try {
      const bundle = await automationApi.createSpacePlan(space.id, {
        goal: newPlanGoal.trim(),
        steps: [{ id: "step_1", title: newPlanStepTitle.trim(), actionKind: "inspect", effectClass: "pure_read", executorBinding: "s2", assumptionIds: [] }],
        assumptions: [], edges: [],
      });
      setPlans((prev) => [bundle.run, ...prev]);
      setSelectedPlanBundle(bundle);
      setNewPlanGoal("");
      setNewPlanStepTitle("");
      onToast?.("已创建多步执行计划");
    } catch (err) {
      setPlansError(err instanceof Error ? err.message : "创建计划失败");
    } finally {
      setCreatingPlan(false);
    }
  };

  const handleInspectPlan = async (runId: string) => {
    setPlansError(null);
    try {
      setSelectedPlanBundle(await automationApi.getPlanBundle(runId));
    } catch (err) {
      setPlansError(err instanceof Error ? err.message : "读取计划详情失败");
    }
  };

  const handleReplan = async () => {
    if (!selectedPlanBundle || !replanStepTitle.trim()) { setPlansError("请填写调整后的步骤标题"); return; }
    setBusyPlanAction(true);
    setPlansError(null);
    try {
      const nextBundle = await automationApi.replanRun(selectedPlanBundle.run.id, {
        replacementSteps: [{ id: `step_replan_${Date.now().toString(36)}`, title: replanStepTitle.trim(), actionKind: "draft", effectClass: "reversible", executorBinding: "s2", assumptionIds: [] }],
        edges: [], newAssumptions: [],
      });
      setSelectedPlanBundle(nextBundle);
      setPlans((prev) => prev.map((p) => (p.id === nextBundle.run.id ? nextBundle.run : p)));
      setReplanStepTitle("");
      onToast?.(`已调整计划（第 ${nextBundle.run.replanCount} 次）`);
    } catch (err) {
      setPlansError(err instanceof Error ? err.message : "调整计划失败");
    } finally {
      setBusyPlanAction(false);
    }
  };

  const handleReground = async () => {
    if (!selectedPlanBundle) return;
    setBusyPlanAction(true);
    setPlansError(null);
    try {
      const res = await automationApi.regroundPlanRun(selectedPlanBundle.run.id, {
        ...(regroundReason.trim() ? { reason: regroundReason.trim() } : {}),
        confirmCompensatingAction: confirmCompensating,
      });
      setPlans((prev) => prev.map((p) => (p.id === res.run.id ? res.run : p)));
      setSelectedPlanBundle((prev) => (prev ? { ...prev, run: res.run } : null));
      setRegroundReason("");
      onToast?.("已重新核对计划前提并恢复就绪");
    } catch (err) {
      setPlansError(err instanceof Error ? err.message : "重新核对前提失败");
    } finally {
      setBusyPlanAction(false);
    }
  };

  const handleCollaborationAction = async (runId: string, action: "resume" | "cancel") => {
    setBusyCollabId(runId);
    setPlansError(null);
    try {
      const res = action === "resume" ? await automationApi.resumeCollaboration(runId) : await automationApi.cancelCollaboration(runId);
      setCollaborations((prev) => prev.map((item) => (item.run.id === runId ? { ...item, run: res.run, summary: res.summary } : item)));
      onToast?.(action === "resume" ? "已恢复协作任务" : "已取消该协作任务");
    } catch (err) {
      setPlansError(err instanceof Error ? err.message : "更新协作状态失败");
    } finally {
      setBusyCollabId(null);
    }
  };

  const handleScanDrift = async (seedBaseline: boolean) => {
    if (!space) return;
    setScanningDrift(true);
    setPlansError(null);
    try {
      const res = await automationApi.scanWorkstreamContracts(space.id, { seedBaseline });
      setLastScanResult(res);
      const driftRes = await automationApi.listWorkstreamDrift(space.id);
      setDriftAlerts(driftRes.alerts);
      onToast?.(seedBaseline ? `基线扫描完成：已记录 ${res.seededCount} 项基线` : `漂移扫描完成：发现 ${res.driftEvents.length} 条新漂移`);
    } catch (err) {
      setPlansError(err instanceof Error ? err.message : "扫描工作流契约漂移失败");
    } finally {
      setScanningDrift(false);
    }
  };

  const handleAckDrift = async (bindingId: string, alert: ContractDriftAlert) => {
    if (!space) return;
    const key = `${bindingId}:${alert.eventCursor}`;
    setAckingKey(key);
    setPlansError(null);
    try {
      const res = await automationApi.ackWorkstreamDrift(space.id, bindingId, { generation: alert.generation, cursor: alert.eventCursor });
      const driftRes = await automationApi.listWorkstreamDrift(space.id);
      setDriftAlerts(driftRes.alerts);
      onToast?.(`已确认 ${bindingId} 契约漂移（游标 #${res.ackedCursor}）`);
    } catch (err) {
      setPlansError(err instanceof Error ? err.message : "确认契约漂移失败");
    } finally {
      setAckingKey(null);
    }
  };

  const handleRegisterPeer = async () => {
    if (!peerForm.instanceId.trim() || !peerForm.displayName.trim() || !peerForm.publicKeyPem.trim()) {
      setFederationError("请填写对端实例 ID、显示名称与 Ed25519 公钥 PEM");
      return;
    }
    const allowedSpaceIds = peerForm.allowedSpaces.split(/[,，\s]/).map((s) => s.trim()).filter(Boolean);
    setRegisteringPeer(true);
    setFederationError(null);
    try {
      const res = await automationApi.registerFederationPeer({
        instanceId: peerForm.instanceId.trim(), displayName: peerForm.displayName.trim(),
        publicKeySpkiPem: peerForm.publicKeyPem.trim(),
        ...(peerForm.endpointUrl.trim() ? { endpointUrl: peerForm.endpointUrl.trim() } : {}),
        allowedSpaceIds,
      });
      setPeers((prev) => [res.peer, ...prev]);
      setShowPeerForm(false);
      setPeerForm({ instanceId: "", displayName: "", publicKeyPem: "", endpointUrl: "", allowedSpaces: "" });
      onToast?.(`已注册可信联邦对端「${res.peer.displayName}」`);
    } catch (err) {
      setFederationError(err instanceof Error ? err.message : "注册联邦对端失败");
    } finally {
      setRegisteringPeer(false);
    }
  };

  const handleRevokePeer = async (peerId: string) => {
    setRevokingPeerId(peerId);
    setFederationError(null);
    try {
      const res = await automationApi.revokeFederationPeer(peerId);
      setPeers((prev) => (includeRevokedPeers ? prev.map((p) => (p.peerId === peerId ? res.peer : p)) : prev.filter((p) => p.peerId !== peerId)));
      onToast?.(`已吊销联邦对端「${res.peer.displayName}」`);
    } catch (err) {
      setFederationError(err instanceof Error ? err.message : "吊销联邦对端失败");
    } finally {
      setRevokingPeerId(null);
    }
  };

  const handleDecideClaim = async (claimId: string, decision: IncomingClaimDecisionAction) => {
    setDecidingClaimId(claimId);
    setFederationError(null);
    try {
      const reviewNote = claimReviewNotes[claimId]?.trim();
      const res = await automationApi.decideFederationClaim(claimId, { decision, ...(reviewNote ? { reviewNote } : {}) });
      setClaims((prev) => prev.map((c) => (c.claimId === claimId ? res.claim : c)));
      onToast?.(decision === "adopt" ? `已采纳交接声明${res.adoptedNote ? `并生成笔记「${res.adoptedNote.title}」` : ""}` : decision === "dispute" ? "已标记异议" : "已拒绝交接声明");
    } catch (err) {
      setFederationError(err instanceof Error ? err.message : "处理联邦收件箱声明失败");
    } finally {
      setDecidingClaimId(null);
    }
  };

  const panelTabs = labMode
    ? [
        { value: "proactive", label: "主动提醒", icon: "bell" as const, count: triggerRuns.length || undefined },
        { value: "plans", label: "计划与漂移", icon: "gitCompare" as const, count: driftAlerts.length || undefined },
        { value: "federation", label: "联邦收件箱", icon: "inbox" as const, count: claims.filter((c) => c.status === "pending_review").length || undefined },
      ]
    : [
        { value: "proactive", label: "主动提醒", icon: "bell" as const, count: triggerRuns.length || undefined },
        { value: "plans", label: "执行计划", icon: "gitCompare" as const, count: plans.length || undefined },
      ];

  return (
    <section className="space-y-6 bg-surface p-4 rounded-card">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 overflow-x-auto pb-1">
          <Tabs
            value={effectiveTab}
            onValueChange={(v) => setActiveTab(v as ProactivePanelTab)}
            variant="underline"
            size="sm"
            className="shrink-0 whitespace-nowrap"
            ariaLabel="主动提醒与计划分区"
            items={panelTabs}
          />
        </div>
        <Button
          variant="ghost"
          size="xs"
          className="shrink-0"
          onClick={() => void (effectiveTab === "proactive" ? loadProactiveTriggers() : effectiveTab === "plans" ? loadPlansAndDrift() : loadFederation())}
        >
          <Icon name="refresh" size="sm" />
          刷新
        </Button>
      </div>

      {effectiveTab === "proactive" ? (
        !space ? (
          <EmptyState compact icon="bell" title="尚未选择空间" />
        ) : (
          <div className="space-y-6">
            {triggerError ? <ErrorBanner message={triggerError} onDismiss={() => setTriggerError(null)} /> : null}
            {loadingTriggers ? (
              <p className="text-caption text-ink-muted">正在读取空间主动提醒配置...</p>
            ) : triggerConfig ? (
              <div className="rounded-control bg-recessed p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
                    <h3 className="text-ui font-semibold text-ink">本空间主动提醒开关</h3>
                    <Badge tone={triggerConfig.enabled ? "success" : "confirm"} size="xs" dot>
                      {triggerConfig.enabled ? "已显式启用" : "默认关闭（未启用）"}
                    </Badge>
                  </div>
                  <Switch ariaLabel="启用本空间主动提醒" checked={triggerConfig.enabled} onCheckedChange={(checked) => setTriggerConfig((p) => (p ? { ...p, enabled: checked } : p))} />
                </div>

                <div className="divide-y divide-hairline border-t border-hairline">
                  <SwitchRow title="邮件回复提醒" checked={triggerConfig.emailReplyEnabled} disabled={!triggerConfig.enabled} onChange={(v) => setTriggerConfig((p) => (p ? { ...p, emailReplyEnabled: v } : p))} />
                  <SwitchRow title="日程变更提醒" checked={triggerConfig.calendarChangeEnabled} disabled={!triggerConfig.enabled} onChange={(v) => setTriggerConfig((p) => (p ? { ...p, calendarChangeEnabled: v } : p))} />
                  <SwitchRow title="准备回复草稿（不自动发送）" checked={triggerConfig.allowDraftReplies} disabled={!triggerConfig.enabled} onChange={(v) => setTriggerConfig((p) => (p ? { ...p, allowDraftReplies: v } : p))} />
                  <SwitchRow title="生成文档边注" checked={triggerConfig.allowMarginNotes} disabled={!triggerConfig.enabled} onChange={(v) => setTriggerConfig((p) => (p ? { ...p, allowMarginNotes: v } : p))} />
                </div>

                <div className="space-y-3">
                  <Input label="例行巡检间隔（分钟）" type="number" value={intervalMinutes} onValueChange={setIntervalMinutes} variant="surface" />
                  <Input label="单次巡检最大动作数 (1–10)" type="number" value={maxActionsText} onValueChange={setMaxActionsText} variant="surface" />
                </div>

                <div className="flex justify-end">
                  <Button variant="primary" size="sm" disabled={savingTriggers} onClick={() => void handleSaveProactiveConfig()}>
                    {savingTriggers ? "保存中..." : "保存提醒配置"}
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="space-y-3 border-t border-hairline pt-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-ui font-semibold text-ink">最近主动巡检记录</h3>
                <span className="text-micro text-ink-muted">共 {triggerRuns.length} 条</span>
              </div>
              {triggerRuns.length === 0 ? (
                <p className="text-caption text-ink-muted">当前空间尚无巡检记录。</p>
              ) : (
                <div className="divide-y divide-hairline">
                  {triggerRuns.map((run) => {
                    const meta = TRIGGER_RUN_META[run.status];
                    return (
                      <div key={run.id} className="py-3 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge tone={meta.tone} size="xs" dot>{meta.label}</Badge>
                            {labMode ? <Badge tone="neutral" size="xs">{run.triggerKind}</Badge> : null}
                          </div>
                          <span className="font-mono text-micro text-ink-muted">
                            {run.spentCostUsd > 0 ? `$${run.spentCostUsd.toFixed(4)} · ` : ""}{formatTime(run.createdAtMs)}
                          </span>
                        </div>
                        <p className="text-caption text-ink-secondary">{run.summary}</p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )
      ) : null}

      {effectiveTab === "plans" ? (
        !space ? (
          <EmptyState compact icon="gitCompare" title="尚未选择空间" />
        ) : (
          <div className="space-y-6">
            {plansError ? <ErrorBanner message={plansError} onDismiss={() => setPlansError(null)} /> : null}

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-ui font-semibold text-ink">多步执行计划</h3>
                <span className="text-micro text-ink-muted">{plans.length} 个计划</span>
              </div>
              <div className="rounded-control bg-recessed p-4 space-y-3">
                <Input label="新计划目标" placeholder="例如：完成季度材料核对" value={newPlanGoal} onValueChange={setNewPlanGoal} variant="surface" />
                <Input label="首步任务标题" placeholder="例如：收集原始文档" value={newPlanStepTitle} onValueChange={setNewPlanStepTitle} variant="surface" />
                <Button variant="primary" size="sm" className="w-full" disabled={creatingPlan} onClick={() => void handleCreatePlan()}>
                  <Icon name="plus" size="sm" />
                  {creatingPlan ? "创建中..." : "创建计划"}
                </Button>
              </div>
              {loadingPlansTab ? (
                <p className="text-caption text-ink-muted">正在加载计划与协作...</p>
              ) : plans.length === 0 ? (
                <p className="text-caption text-ink-muted">当前空间尚无活跃多步计划。</p>
              ) : (
                <div className="divide-y divide-hairline">
                  {plans.map((plan) => {
                    const meta = PLAN_META[plan.status];
                    return (
                      <div key={plan.id} className="space-y-2 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge tone={meta.tone} size="xs" dot>{meta.label}</Badge>
                          <span className="text-ui font-medium text-ink">{plan.goal}</span>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-micro text-ink-muted">
                            已调整 {plan.replanCount}/{plan.maxReplans} 次{labMode ? ` · ${plan.id} · 纪元 #${plan.authorityEpoch}` : ""}
                          </span>
                          <Button variant="secondary" size="xs" onClick={() => void handleInspectPlan(plan.id)}>查看步骤与操作</Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {selectedPlanBundle ? (
                <div className="rounded-control bg-recessed p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-ui font-semibold text-ink">计划详情：{selectedPlanBundle.run.goal}</h4>
                    <span className="text-micro text-ink-muted">{selectedPlanBundle.steps.length} 步骤 · {selectedPlanBundle.assumptions.length} 项前提</span>
                  </div>
                  <div className="divide-y divide-hairline">
                    {selectedPlanBundle.steps.map((st) => (
                      <div key={st.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <span className="text-caption text-ink">{st.title}</span>
                        <div className="flex items-center gap-2">
                          <Badge tone="neutral" size="xs">{STEP_ACTION_LABELS[st.actionKind] ?? st.actionKind}</Badge>
                          <Badge tone={st.status === "verified" ? "success" : "confirm"} size="xs">{STEP_STATUS_LABELS[st.status] ?? st.status}</Badge>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="space-y-4 border-t border-hairline pt-3">
                    <div className="space-y-2">
                      <Input label="调整后的步骤标题" placeholder="输入新的替代步骤" value={replanStepTitle} onValueChange={setReplanStepTitle} variant="surface" />
                      <Button variant="secondary" size="xs" disabled={busyPlanAction} onClick={() => void handleReplan()}>调整计划</Button>
                    </div>
                    <div className="space-y-2 border-t border-hairline pt-3">
                      <Input label="核对说明（可选）" placeholder="权限或前提变动后补充核对说明" value={regroundReason} onValueChange={setRegroundReason} variant="surface" />
                      {selectedPlanBundle.run.status === "hysteresis_blocked" ? (
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-micro text-ink-secondary">确认已核查不可逆步骤的补救方案</span>
                          <Switch ariaLabel="确认补偿动作" checked={confirmCompensating} onCheckedChange={setConfirmCompensating} />
                        </div>
                      ) : null}
                      <Button variant="primary" size="xs" disabled={busyPlanAction} onClick={() => void handleReground()}>重新核对前提</Button>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>

            <div className="space-y-3 border-t border-hairline pt-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-ui font-semibold text-ink">多协作者联合任务</h3>
                <span className="text-micro text-ink-muted">{collaborations.length} 个会话</span>
              </div>
              {collaborations.length === 0 ? (
                <p className="text-caption text-ink-muted">当前空间尚无联合协作记录。</p>
              ) : (
                <div className="divide-y divide-hairline">
                  {collaborations.map(({ run, participants, summary }) => {
                    const canResume = run.status === "paused_recoverable";
                    const canCancel = run.status === "planned" || run.status === "running" || run.status === "paused_recoverable";
                    return (
                      <div key={run.id} className="py-3 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge tone={run.status === "converged" ? "success" : run.status === "paused_recoverable" ? "confirm" : run.status === "running" ? "accent" : "neutral"} size="xs" dot>
                              {run.displayStatus}
                            </Badge>
                            <span className="text-ui font-medium text-ink">{run.goal}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            {canResume ? <Button variant="primary" size="xs" disabled={busyCollabId === run.id} onClick={() => void handleCollaborationAction(run.id, "resume")}>恢复协作</Button> : null}
                            {canCancel ? <Button variant="danger" size="xs" disabled={busyCollabId === run.id} onClick={() => void handleCollaborationAction(run.id, "cancel")}>取消协作</Button> : null}
                          </div>
                        </div>
                        <p className="text-micro text-ink-muted">
                          第 {run.currentRound}/{run.maxRounds} 轮 · 参与者 {participants.map((p) => p.roleLabel).join(" / ")} · 采纳证据 {summary.acceptedEvidenceCount} 条
                        </p>
                        {summary.consensusSummary ? <p className="text-caption text-ink-secondary">{summary.consensusSummary}</p> : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {labMode ? (
              <div className="space-y-3 border-t border-hairline pt-4">
                <div className="space-y-2">
                  <h3 className="text-ui font-semibold text-ink">工作流契约漂移检测</h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="secondary" size="xs" disabled={scanningDrift} onClick={() => void handleScanDrift(true)}>建立基线扫描</Button>
                    <Button variant="primary" size="xs" disabled={scanningDrift} onClick={() => void handleScanDrift(false)}>
                      <Icon name="scan" size="sm" />
                      {scanningDrift ? "扫描中..." : "扫描契约漂移"}
                    </Button>
                  </div>
                </div>
                {lastScanResult ? (
                  <div className="rounded-control bg-recessed p-3 flex flex-wrap items-center gap-3 text-micro text-ink-secondary font-mono">
                    <span>扫描文件 {lastScanResult.scannedFiles}</span>
                    <span>匹配契约 {lastScanResult.matchedContracts}</span>
                    <span>新增漂移 {lastScanResult.driftEvents.length}</span>
                    <span>耗时 {lastScanResult.durationMs}ms</span>
                    {lastScanResult.partialScan ? <Badge tone="confirm" size="xs">部分扫描</Badge> : null}
                  </div>
                ) : null}
                {driftAlerts.length === 0 ? (
                  <p className="text-caption text-ink-muted">当前无待确认的工作流契约漂移告警。</p>
                ) : (
                  <div className="divide-y divide-hairline">
                    {driftAlerts.map((alert) => (
                      <div key={`${alert.mountId}:${alert.relPath}:${alert.eventCursor}`} className="py-3 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge tone="confirm" size="xs" dot>{alert.diffstat.kind}</Badge>
                          <span className="font-mono text-caption text-ink break-all">{alert.relPath}</span>
                          <span className="font-mono text-micro text-ink-muted">gen={alert.generation} · cursor={alert.eventCursor}</span>
                        </div>
                        <p className="text-micro text-ink-muted">
                          挂载 {alert.mountId}{alert.diffstat.addedLines !== null ? ` · +${alert.diffstat.addedLines}` : ""}{alert.diffstat.removedLines !== null ? ` / -${alert.diffstat.removedLines}` : ""}{alert.verifyHint ? ` · 建议核验：${alert.verifyHint}` : ""}
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          {alert.affectedWorkstreamIds.map((bindingId) => {
                            const key = `${bindingId}:${alert.eventCursor}`;
                            return (
                              <Button key={bindingId} variant="primary" size="xs" disabled={ackingKey === key} onClick={() => void handleAckDrift(bindingId, alert)}>
                                <Icon name="check" size="sm" />
                                {ackingKey === key ? "确认中..." : `确认漂移 (${bindingId})`}
                              </Button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        )
      ) : null}

      {effectiveTab === "federation" && labMode ? (
        <div className="space-y-6">
          {federationError ? <ErrorBanner message={federationError} onDismiss={() => setFederationError(null)} /> : null}

          <div className="rounded-control bg-recessed p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-ui font-semibold text-ink">本机联邦公开身份名片</h3>
              {identity ? <Badge tone="accent" size="xs">协议 v{identity.protocolVersion}</Badge> : null}
            </div>
            {loadingFederation && !identity ? (
              <p className="text-caption text-ink-muted">正在读取本机联邦身份...</p>
            ) : identity ? (
              <div className="space-y-1 text-caption text-ink-secondary">
                <p>实例名称：<span className="font-medium text-ink">{identity.displayName}</span> · ID：<span className="font-mono text-micro">{identity.instanceId}</span></p>
                <p className="font-mono text-micro text-ink-muted break-all">Ed25519 公钥指纹：{identity.keyFingerprintSha256}</p>
              </div>
            ) : (
              <p className="text-caption text-ink-muted">暂未获取到本机联邦身份信息。</p>
            )}
          </div>

          <div className="space-y-3 border-t border-hairline pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-ui font-semibold text-ink">可信联邦对端</h3>
                <Switch ariaLabel="显示已吊销对端" checked={includeRevokedPeers} onCheckedChange={setIncludeRevokedPeers} />
                <span className="text-micro text-ink-muted">含已吊销</span>
              </div>
              <Button variant={showPeerForm ? "secondary" : "primary"} size="xs" onClick={() => setShowPeerForm((v) => !v)}>
                <Icon name={showPeerForm ? "x" : "plus"} size="sm" />
                {showPeerForm ? "收起表单" : "注册可信对端"}
              </Button>
            </div>

            {showPeerForm ? (
              <div className="rounded-control bg-recessed p-4 space-y-3">
                <Input label="对端实例 ID (instanceId)" placeholder="inst_partner_01" value={peerForm.instanceId} onValueChange={(v) => setPeerForm((f) => ({ ...f, instanceId: v }))} variant="surface" />
                <Input label="对端显示名称" placeholder="合作编辑部工作站" value={peerForm.displayName} onValueChange={(v) => setPeerForm((f) => ({ ...f, displayName: v }))} variant="surface" />
                <Input label="接收端点 URL（可选）" placeholder="https://peer.example.com/api/federation/inbox/receive" value={peerForm.endpointUrl} onValueChange={(v) => setPeerForm((f) => ({ ...f, endpointUrl: v }))} variant="surface" />
                <Input label="允许投递的空间 ID（逗号分隔）" placeholder={space ? space.id : "sp_alpha"} value={peerForm.allowedSpaces} onValueChange={(v) => setPeerForm((f) => ({ ...f, allowedSpaces: v }))} variant="surface" />
                <Textarea label="对端 Ed25519 公钥 (SPKI PEM)" placeholder="-----BEGIN PUBLIC KEY-----" value={peerForm.publicKeyPem} onValueChange={(v) => setPeerForm((f) => ({ ...f, publicKeyPem: v }))} variant="surface" rows={3} textareaClassName="font-mono text-micro" />
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" size="xs" onClick={() => setShowPeerForm(false)}>取消</Button>
                  <Button variant="primary" size="xs" disabled={registeringPeer} onClick={() => void handleRegisterPeer()}>{registeringPeer ? "注册中..." : "确认注册对端"}</Button>
                </div>
              </div>
            ) : null}

            {peers.length === 0 ? (
              <p className="text-caption text-ink-muted">当前尚未注册任何可信联邦对端。</p>
            ) : (
              <div className="divide-y divide-hairline">
                {peers.map((peer) => (
                  <div key={peer.peerId} className="space-y-2 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-ui font-medium text-ink">{peer.displayName}</span>
                        <Badge tone={peer.status === "active" ? "success" : "danger"} size="xs">{peer.status === "active" ? "活跃可信" : "已吊销"}</Badge>
                        <span className="font-mono text-micro text-ink-muted">{peer.instanceId}</span>
                      </div>
                      {peer.status === "active" ? (
                        <Button variant="danger" size="xs" disabled={revokingPeerId === peer.peerId} onClick={() => void handleRevokePeer(peer.peerId)}>
                          {revokingPeerId === peer.peerId ? "吊销中..." : "吊销对端"}
                        </Button>
                      ) : null}
                    </div>
                    <p className="font-mono text-micro text-ink-muted break-all">允许空间：{peer.allowedSpaceIds.join(", ") || "无"}{peer.endpointUrl ? ` · ${peer.endpointUrl}` : ""}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-3 border-t border-hairline pt-4">
            <div className="space-y-2">
              <h3 className="text-ui font-semibold text-ink">联邦收件箱交接声明</h3>
              <SelectField ariaLabel="收件箱状态筛选" value={inboxStatusFilter} onValueChange={setInboxStatusFilter} options={INBOX_STATUS_OPTIONS} />
            </div>
            {claims.length === 0 ? (
              <EmptyState compact icon="inbox" title="收件箱暂无交接声明" />
            ) : (
              <div className="divide-y divide-hairline">
                {claims.map((claim) => {
                  const statusMeta = CLAIM_META[claim.status];
                  return (
                    <div key={claim.claimId} className="py-4 space-y-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge tone={statusMeta.tone} size="xs" dot>{statusMeta.label}</Badge>
                          <Badge tone="neutral" size="xs">{claim.envelope.kind}</Badge>
                          <Badge tone="confirm" size="xs">对端声明 ({claim.trustStatus})</Badge>
                        </div>
                        <div className="text-ui font-semibold text-ink">{claim.envelope.payload.subject}</div>
                        <div className="font-mono text-micro text-ink-muted break-all">来自 {claim.peerInstanceId} → {claim.targetSpaceId} · {formatTime(claim.receivedAtMs)}</div>
                      </div>
                      <p className="text-caption text-ink-secondary">{claim.envelope.payload.summary}</p>
                      {claim.envelope.payload.deliverableText ? (
                        <div className="rounded-sm bg-recessed p-3 text-caption text-ink whitespace-pre-wrap">{claim.envelope.payload.deliverableText}</div>
                      ) : null}
                      {claim.status === "pending_review" ? (
                        <div className="space-y-2">
                          <Input label="审阅批注（可选）" placeholder="记录采纳、异议或拒绝原因" value={claimReviewNotes[claim.claimId] ?? ""} onValueChange={(v) => setClaimReviewNotes((p) => ({ ...p, [claim.claimId]: v }))} />
                          <div className="flex flex-wrap items-center gap-2">
                            <Button variant="ghost" size="xs" disabled={decidingClaimId === claim.claimId} onClick={() => void handleDecideClaim(claim.claimId, "reject")}>拒绝</Button>
                            <Button variant="secondary" size="xs" disabled={decidingClaimId === claim.claimId} onClick={() => void handleDecideClaim(claim.claimId, "dispute")}>提出异议</Button>
                            <Button variant="primary" size="xs" disabled={decidingClaimId === claim.claimId} onClick={() => void handleDecideClaim(claim.claimId, "adopt")}>
                              {decidingClaimId === claim.claimId ? "处理中..." : "采纳为笔记"}
                            </Button>
                          </div>
                        </div>
                      ) : claim.reviewNote ? (
                        <p className="text-micro text-ink-muted">审阅批注：{claim.reviewNote}</p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}
