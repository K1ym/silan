import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  BackgroundCognitionBillingSource, BackgroundCognitionRouteMode, HybridMemorySearchResult,
  MemoryConflictCandidate, MemoryLayer, MemoryScope, Space,
} from "@silan/contracts";
import {
  Badge, Button, CollapsibleSection, Dialog, DiffView, Drawer, EmptyState, ErrorBanner,
  Icon, Input, SelectField, Switch, Tabs, Textarea, type SelectFieldOption,
} from "@silan/ui/components";
import { formatRelativeTime } from "../lib/note-ops.ts";
import {
  cognitionApi, type BackgroundBudgetResponse, type BotDetail, type ConsolidateMemoryResponse,
  type MemoryAccessLogEntryView, type MemoryEvidenceView, type MemorySuppressionView,
} from "../transport/cognition-api.ts";
import type { MemoryItemView } from "../transport/types.ts";

export interface MemoryGovernancePanelProps {
  readonly spaces: readonly Space[];
  readonly activeSpaceId?: string | null;
  readonly onToast: (msg: string) => void;
  readonly onMemoryCountChange?: (count: number) => void;
}

type MemorySubTab = "ledger" | "conflicts" | "suppressions" | "consolidation";
type ScopeFilterValue = "all" | MemoryScope;
type LayerFilterValue = "all" | MemoryLayer;
type StatusFilterValue = "active_only" | "include_archived";

interface MemoryFormDraft {
  readonly scope: MemoryScope; readonly spaceId: string; readonly botId: string; readonly convId: string;
  readonly layer: MemoryLayer; readonly title: string; readonly content: string; readonly evidence: string;
  readonly sourceRef: string; readonly tags: string; readonly pinned: boolean;
}

const SCOPE_LABELS: Readonly<Record<MemoryScope, string>> = {
  global: "全局", space: "空间", conversation: "对话", bot: "助手私有", botInSpace: "助手空间",
};
const SCOPE_OPTIONS = Object.entries(SCOPE_LABELS).map(([value, label]) => ({ value, label }));
const LAYER_LABELS: Readonly<Record<MemoryLayer, string>> = {
  L0: "核心",
  L1: "常用",
  L2: "归档",
};
const LAYER_OPTIONS = [
  { value: "L0", label: "核心 · 始终生效" },
  { value: "L1", label: "常用 · 按需参考" },
  { value: "L2", label: "归档 · 历史留存" },
];
const PROVENANCE_LABELS: Readonly<Record<string, string>> = {
  stated: "明确告知",
  self_stated: "明确告知",
  inferred: "自动归纳",
  observed: "交互观察",
  imported: "外部导入",
  consolidated: "整理合并",
};
const formatProvenance = (raw: string) => PROVENANCE_LABELS[raw] ?? raw;
const ROUTE_MODE_OPTIONS = [
  { value: "deterministic_only", label: "仅本机自动整理（不产生模型费用）" },
  { value: "direct_model", label: "调用模型辅助整理" },
  { value: "controlled_harness", label: "隔离执行器整理" },
];
const BILLING_SOURCE_OPTIONS = [
  { value: "none", label: "无费用（仅本机）" },
  { value: "metered_api", label: "按量 API 计费" },
  { value: "subscription_harness", label: "订阅额度" },
  { value: "local_model", label: "本机模型" },
];
const RUN_SCHEDULE_OPTIONS = [{ value: "on_demand_only", label: "仅按需手动运行" }, { value: "idle_auto", label: "空闲时自动整理" }];
const PROMPT_STATE_LABEL: Readonly<Record<string, string>> = {
  unprompted: "未确认启用", awaiting_first_enable: "等待首次确认", confirmed_active: "已启用",
  awaiting_threshold_decision: "已达提醒阈值（已暂停）", paused_by_user: "已由用户暂停",
};

const parseTags = (raw: string) => raw.split(/[,，]/).map((t) => t.trim()).filter(Boolean);
const errMsg = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);
const makeEmptyDraft = (spaceId: string, botId: string): MemoryFormDraft => ({
  scope: "space", spaceId, botId, convId: "", layer: "L1", title: "", content: "", evidence: "", sourceRef: "", tags: "", pinned: false,
});

function LabeledSelect({
  label, ariaLabel, value, onValueChange, options,
}: {
  readonly label: string; readonly ariaLabel: string; readonly value: string;
  readonly onValueChange: (val: string) => void; readonly options: readonly SelectFieldOption[];
}) {
  return (
    <div className="space-y-1">
      <span className="block text-caption font-medium text-ink-secondary">{label}</span>
      <SelectField ariaLabel={ariaLabel} value={value} onValueChange={onValueChange} options={options} />
    </div>
  );
}

export function MemoryGovernancePanel({ spaces, activeSpaceId, onToast, onMemoryCountChange }: MemoryGovernancePanelProps) {
  const defaultSpaceId = activeSpaceId ?? spaces[0]?.id ?? "";
  const [subTab, setSubTab] = useState<MemorySubTab>("ledger");
  const [scopeFilter, setScopeFilter] = useState<ScopeFilterValue>("all");
  const [layerFilter, setLayerFilter] = useState<LayerFilterValue>("all");
  const [includeArchived, setIncludeArchived] = useState(false);

  const [memories, setMemories] = useState<MemoryItemView[]>([]);
  const [loadingLedger, setLoadingLedger] = useState(false);
  const [ledgerError, setLedgerError] = useState<string | null>(null);
  const [confirmingForgetId, setConfirmingForgetId] = useState<string | null>(null);
  const [forgettingIds, setForgettingIds] = useState<ReadonlySet<string>>(() => new Set());

  const [searchInput, setSearchInput] = useState("");
  const [searching, setSearching] = useState(false);
  const [hybridResult, setHybridResult] = useState<HybridMemorySearchResult | null>(null);

  const [bots, setBots] = useState<BotDetail[]>([]);
  const [conflicts, setConflicts] = useState<MemoryConflictCandidate[]>([]);
  const [conflictEntries, setConflictEntries] = useState<Record<string, MemoryItemView>>({});
  const [loadingConflicts, setLoadingConflicts] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  const [suppressions, setSuppressions] = useState<MemorySuppressionView[]>([]);
  const [loadingSuppressions, setLoadingSuppressions] = useState(false);
  const [supForm, setSupForm] = useState({ scope: "global" as MemoryScope, spaceId: defaultSpaceId, botId: "", topic: "", reason: "", blockAll: false });
  const [savingSup, setSavingSup] = useState(false);

  const [budgetInfo, setBudgetInfo] = useState<BackgroundBudgetResponse | null>(null);
  const [budgetForm, setBudgetForm] = useState({
    daily: "", monthly: "", schedule: "on_demand_only" as "idle_auto" | "on_demand_only",
    routeMode: "deterministic_only" as BackgroundCognitionRouteMode, billing: "none" as BackgroundCognitionBillingSource, exempt: true,
  });
  const [savingBudget, setSavingBudget] = useState(false);

  const [consolidateSpaceId, setConsolidateSpaceId] = useState("__all__");
  const [consolidating, setConsolidating] = useState(false);
  const [lastConsolidate, setLastConsolidate] = useState<ConsolidateMemoryResponse | null>(null);
  const [undoingBatchId, setUndoingBatchId] = useState<string | null>(null);

  const [accessLogOpen, setAccessLogOpen] = useState(false);
  const [accessCrossOnly, setAccessCrossOnly] = useState(false);
  const [accessLog, setAccessLog] = useState<MemoryAccessLogEntryView[]>([]);
  const [loadingLog, setLoadingLog] = useState(false);

  const [evidenceTarget, setEvidenceTarget] = useState<MemoryItemView | null>(null);
  const [evidenceData, setEvidenceData] = useState<MemoryEvidenceView | null>(null);
  const [loadingEvidence, setLoadingEvidence] = useState(false);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);

  const [editorMode, setEditorMode] = useState<"closed" | "create" | "edit">("closed");
  const [editingEntry, setEditingEntry] = useState<MemoryItemView | null>(null);
  const [draft, setDraft] = useState<MemoryFormDraft>(() => makeEmptyDraft(defaultSpaceId, ""));
  const [savingEditor, setSavingEditor] = useState(false);

  const spaceNameMap = useMemo(() => new Map(spaces.map((s) => [s.id, s.name])), [spaces]);
  const botNameMap = useMemo(() => new Map(bots.map((b) => [b.id, b.name])), [bots]);
  const spaceOptions = useMemo(() => spaces.map((s) => ({ value: s.id, label: s.name })), [spaces]);
  const botOptions = useMemo(() => bots.map((b) => ({ value: b.id, label: `${b.name} (@${b.handle})` })), [bots]);

  const loadMemories = useCallback(async () => {
    setLoadingLedger(true);
    setLedgerError(null);
    try {
      const page = await cognitionApi.listMemories({
        allowCrossSpace: true,
        includeArchived,
        scope: scopeFilter === "all" ? undefined : scopeFilter,
        layer: layerFilter === "all" ? undefined : layerFilter,
        limit: 100,
      });
      const entries = Array.isArray(page?.entries) ? page.entries : [];
      setMemories(entries);
      if (scopeFilter === "all" && layerFilter === "all" && !includeArchived) {
        onMemoryCountChange?.(typeof page?.total === "number" ? page.total : entries.length);
      }
    } catch (err) { setLedgerError(errMsg(err, "读取记忆账本失败")); }
    finally { setLoadingLedger(false); }
  }, [includeArchived, layerFilter, onMemoryCountChange, scopeFilter]);

  const loadGovernanceMeta = useCallback(async () => {
    setLoadingConflicts(true);
    setLoadingSuppressions(true);
    try {
      const [conflictList, supList, budget, botList] = await Promise.all([
        cognitionApi.listConflicts({ status: "pending" }).catch(() => []),
        cognitionApi.listSuppressions(false).catch(() => []),
        cognitionApi.getBackgroundBudget().catch(() => null),
        cognitionApi.listBots(false).catch(() => []),
      ]);
      setConflicts(conflictList);
      setSuppressions(supList);
      setBots(botList);
      if (botList[0]) {
        const firstId = botList[0].id;
        setDraft((p) => (p.botId ? p : { ...p, botId: firstId }));
        setSupForm((p) => (p.botId ? p : { ...p, botId: firstId }));
      }
      if (budget?.policy) {
        setBudgetInfo(budget);
        setBudgetForm({
          daily: budget.policy.dailyReminderLimitUsd !== null ? String(budget.policy.dailyReminderLimitUsd) : "",
          monthly: budget.policy.monthlyReminderLimitUsd !== null ? String(budget.policy.monthlyReminderLimitUsd) : "",
          schedule: budget.policy.runSchedule,
          routeMode: budget.policy.routeMode,
          billing: budget.policy.billingSource,
          exempt: budget.policy.exemptMeteredRatioCapForSubscriptionOrLocal,
        });
      }
    } finally { setLoadingConflicts(false); setLoadingSuppressions(false); }
  }, []);

  useEffect(() => { void loadMemories(); }, [loadMemories]);
  useEffect(() => { void loadGovernanceMeta(); }, [loadGovernanceMeta]);

  useEffect(() => {
    if (subTab !== "conflicts" || conflicts.length === 0) return;
    const known = new Set(memories.map((m) => m.id));
    const needed = new Set<string>();
    for (const c of conflicts) {
      if (!known.has(c.entryAId) && !conflictEntries[c.entryAId]) needed.add(c.entryAId);
      if (!known.has(c.entryBId) && !conflictEntries[c.entryBId]) needed.add(c.entryBId);
    }
    if (needed.size === 0) return;
    let alive = true;
    void Promise.all([...needed].map((id) => cognitionApi.getMemory(id, { allowCrossSpace: true, includeArchived: true }).catch(() => null))).then((rows) => {
      if (!alive) return;
      const patch: Record<string, MemoryItemView> = {};
      for (const item of rows) if (item) patch[item.id] = item;
      if (Object.keys(patch).length > 0) setConflictEntries((p) => ({ ...p, ...patch }));
    });
    return () => { alive = false; };
  }, [conflictEntries, conflicts, memories, subTab]);

  const loadAccessLog = useCallback(async () => {
    setLoadingLog(true);
    try { setAccessLog(await cognitionApi.getAccessLog({ crossSpaceOnly: accessCrossOnly, limit: 30 })); }
    catch (err) { onToast(`读取访问日志失败：${errMsg(err, "请重试")}`); }
    finally { setLoadingLog(false); }
  }, [accessCrossOnly, onToast]);

  useEffect(() => { if (accessLogOpen) void loadAccessLog(); }, [accessLogOpen, loadAccessLog]);

  const handleHybridSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchInput.trim();
    if (!q) { setHybridResult(null); return; }
    setSearching(true);
    try {
      setHybridResult(await cognitionApi.hybridSearchMemory({
        query: q, allowCrossSpace: true, includeArchived, scopes: scopeFilter === "all" ? undefined : [scopeFilter], limit: 30,
      }));
    } catch (err) { onToast(`混合检索失败：${errMsg(err, "请重试")}`); }
    finally { setSearching(false); }
  };

  const openCreateDialog = () => { setEditingEntry(null); setDraft(makeEmptyDraft(defaultSpaceId, bots[0]?.id ?? "")); setEditorMode("create"); };
  const openEditDialog = (item: MemoryItemView) => {
    setEditingEntry(item);
    setDraft({
      scope: item.scope, spaceId: item.spaceId ?? defaultSpaceId, botId: item.botId ?? bots[0]?.id ?? "", convId: item.conversationId ?? "",
      layer: item.layer, title: item.title, content: item.content, evidence: item.evidenceQuote, sourceRef: item.sourceRef ?? "", tags: (item.tags ?? []).join(", "), pinned: item.pinned,
    });
    setEditorMode("edit");
  };

  const handleSaveEditor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.title.trim() || !draft.content.trim() || !draft.evidence.trim()) { onToast("请填写记忆标题、内容以及来源依据"); return; }
    if (editorMode === "create") {
      if ((draft.scope === "space" || draft.scope === "botInSpace") && !draft.spaceId) { onToast("当前作用域需要选择归属空间"); return; }
      if ((draft.scope === "bot" || draft.scope === "botInSpace") && !draft.botId) { onToast("当前作用域需要选择归属 Bot"); return; }
      if (draft.scope === "conversation" && !draft.convId.trim()) { onToast("对话作用域需要填写对话 ID"); return; }
    }
    setSavingEditor(true);
    try {
      if (editorMode === "edit" && editingEntry) {
        const { entry, previousMemoryId } = await cognitionApi.updateMemory(editingEntry.id, {
          title: draft.title.trim(), content: draft.content.trim(), layer: draft.layer, evidenceQuote: draft.evidence.trim(),
          sourceRef: draft.sourceRef.trim() ? draft.sourceRef.trim() : null, tags: parseTags(draft.tags), pinned: draft.pinned,
        });
        setMemories((prev) => prev.map((m) => (m.id === previousMemoryId || m.id === editingEntry.id ? entry : m)));
        setEditorMode("closed");
        setEditingEntry(null);
        onToast(`已修订记忆并生成第 ${entry.revision ?? 2} 版`);
      } else {
        const created = await cognitionApi.createMemory({
          scope: draft.scope,
          spaceId: draft.scope === "space" || draft.scope === "botInSpace" ? draft.spaceId : undefined,
          botId: draft.scope === "bot" || draft.scope === "botInSpace" ? draft.botId : undefined,
          conversationId: draft.scope === "conversation" ? draft.convId.trim() : undefined,
          layer: draft.layer, title: draft.title.trim(), content: draft.content.trim(), evidenceQuote: draft.evidence.trim(),
          sourceRef: draft.sourceRef.trim() || undefined, tags: parseTags(draft.tags), pinned: draft.pinned,
        });
        setMemories((prev) => [created, ...prev]);
        setEditorMode("closed");
        onToast("已写入本机记忆账本");
      }
    } catch (err) { onToast(`${editorMode === "edit" ? "修订" : "创建"}记忆失败：${errMsg(err, "请重试")}`); }
    finally { setSavingEditor(false); }
  };

  const handleArchiveToggle = async (item: MemoryItemView) => {
    try {
      if (item.lifecycleState === "archived") {
        const woken = await cognitionApi.wakeMemory(item.id);
        setMemories((prev) => prev.map((m) => (m.id === item.id ? woken : m)));
        onToast("已唤醒该条记忆");
      } else {
        const archived = await cognitionApi.archiveMemory(item.id);
        setMemories((prev) => (includeArchived ? prev.map((m) => (m.id === item.id ? archived : m)) : prev.filter((m) => m.id !== item.id)));
        onToast("已归档该条记忆（常规检索将自动降权）");
      }
    } catch (err) { onToast(`操作失败：${errMsg(err, "请重试")}`); }
  };

  const handleForgetMemory = async (memoryId: string) => {
    setConfirmingForgetId(null);
    setForgettingIds((prev) => new Set(prev).add(memoryId));
    try {
      await cognitionApi.deleteMemory(memoryId);
      window.setTimeout(() => {
        setMemories((prev) => prev.filter((m) => m.id !== memoryId));
        setHybridResult((prev) => (prev ? { ...prev, hits: prev.hits.filter((h) => h.memoryId !== memoryId) } : null));
        setForgettingIds((prev) => { const n = new Set(prev); n.delete(memoryId); return n; });
      }, 280);
      onToast("已从本机彻底遗忘该条记忆");
    } catch (err) {
      setForgettingIds((prev) => { const n = new Set(prev); n.delete(memoryId); return n; });
      onToast(`遗忘失败：${errMsg(err, "请重试")}`);
    }
  };

  const openEvidenceViewer = async (item: MemoryItemView) => {
    setEvidenceTarget(item); setEvidenceData(null); setEvidenceError(null); setLoadingEvidence(true);
    try { setEvidenceData(await cognitionApi.getMemoryEvidence(item.id, { allowCrossSpace: true, includeArchived: true })); }
    catch (err) { setEvidenceError(errMsg(err, "读取来源依据失败")); }
    finally { setLoadingEvidence(false); }
  };

  const handleResolveConflict = async (candidateId: string, status: "resolved" | "dismissed") => {
    setResolvingId(candidateId);
    try {
      await cognitionApi.resolveConflict(candidateId, status);
      setConflicts((prev) => prev.filter((c) => c.id !== candidateId));
      onToast(status === "resolved" ? "已标记冲突已裁决" : "已忽略该冲突候选");
    } catch (err) { onToast(`冲突处理失败：${errMsg(err, "请重试")}`); }
    finally { setResolvingId(null); }
  };

  const handleCreateSuppression = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supForm.topic.trim() || !supForm.reason.trim()) { onToast("请填写要屏蔽的主题关键词与原因"); return; }
    setSavingSup(true);
    try {
      const created = await cognitionApi.createSuppression({
        scope: supForm.scope,
        spaceId: supForm.scope === "space" || supForm.scope === "botInSpace" ? supForm.spaceId : undefined,
        botId: supForm.scope === "bot" || supForm.scope === "botInSpace" ? supForm.botId : undefined,
        topicPattern: supForm.topic.trim(), reason: supForm.reason.trim(), blockAllProvenance: supForm.blockAll,
      });
      setSuppressions((prev) => [created, ...prev]);
      setSupForm((p) => ({ ...p, topic: "", reason: "", blockAll: false }));
      onToast("已新增记忆屏蔽规则");
    } catch (err) { onToast(`创建屏蔽规则失败：${errMsg(err, "请重试")}`); }
    finally { setSavingSup(false); }
  };

  const handleDeleteSuppression = async (id: string) => {
    try {
      await cognitionApi.deleteSuppression(id);
      setSuppressions((prev) => prev.filter((s) => s.id !== id));
      onToast("已移除该屏蔽规则");
    } catch (err) { onToast(`移除屏蔽规则失败：${errMsg(err, "请重试")}`); }
  };

  const handleConsolidate = async () => {
    setConsolidating(true);
    try {
      const res = await cognitionApi.consolidateMemory(consolidateSpaceId === "__all__" ? undefined : { spaceId: consolidateSpaceId });
      setLastConsolidate(res);
      if ("skipped" in res && res.skipped) onToast(res.reason);
      else {
        onToast(`整理完成：摘要 ${res.batch.summarizedCount} 条，合并 ${res.batch.mergedClusterCount} 组，新冲突 ${res.batch.conflictCandidateCount} 条`);
        await Promise.all([loadMemories(), loadGovernanceMeta()]);
      }
    } catch (err) { onToast(`记忆整理失败：${errMsg(err, "请重试")}`); }
    finally { setConsolidating(false); }
  };

  const handleUndoConsolidation = async (batchId: string) => {
    setUndoingBatchId(batchId);
    try {
      const undone = await cognitionApi.undoConsolidation(batchId);
      setLastConsolidate(null);
      onToast(`已撤回整理批次：恢复 ${undone.restoredEntryIds.length} 条记忆`);
      await Promise.all([loadMemories(), loadGovernanceMeta()]);
    } catch (err) { onToast(`撤回整理失败：${errMsg(err, "请重试")}`); }
    finally { setUndoingBatchId(null); }
  };

  const handleSaveBudget = async (action?: "update" | "confirm_enable" | "pause" | "resume") => {
    const dailyNum = budgetForm.daily.trim() ? Number(budgetForm.daily.trim()) : null;
    const monthlyNum = budgetForm.monthly.trim() ? Number(budgetForm.monthly.trim()) : null;
    if ((dailyNum !== null && (!Number.isFinite(dailyNum) || dailyNum <= 0)) || (monthlyNum !== null && (!Number.isFinite(monthlyNum) || monthlyNum <= 0))) {
      onToast("提醒上限须为大于 0 的数字");
      return;
    }
    setSavingBudget(true);
    try {
      const updated = await cognitionApi.updateBackgroundBudget({
        action: action ?? "update", runSchedule: budgetForm.schedule, routeMode: budgetForm.routeMode, billingSource: budgetForm.billing,
        dailyReminderLimitUsd: dailyNum, monthlyReminderLimitUsd: monthlyNum, exemptMeteredRatioCapForSubscriptionOrLocal: budgetForm.exempt,
      });
      setBudgetInfo(updated);
      onToast(action === "pause" ? "已暂停后台整理" : action === "confirm_enable" || action === "resume" ? "已启用后台整理预算策略" : "已保存后台整理预算设置");
    } catch (err) { onToast(`更新预算策略失败：${errMsg(err, "请重试")}`); }
    finally { setSavingBudget(false); }
  };

  const memoryLookup = useMemo(() => {
    const map = new Map<string, MemoryItemView>(memories.map((m) => [m.id, m]));
    for (const [k, v] of Object.entries(conflictEntries)) map.set(k, v);
    return map;
  }, [conflictEntries, memories]);

  const displayedMemories: MemoryItemView[] = useMemo(() => {
    const base = !hybridResult
      ? memories
      : hybridResult.hits.map((h) => ({
          id: h.memoryId, title: h.title, content: h.content, scope: h.scope, layer: h.layer, spaceId: h.spaceId,
          evidenceQuote: h.evidenceQuote, provenance: h.provenance, lifecycleState: "active" as const, pinned: h.pinned,
          updatedAtMs: h.recordedAtMs, createdAtMs: h.recordedAtMs, recordedAtMs: h.recordedAtMs, tags: h.tags, confidence: h.confidence, sourceRef: h.sourceRef,
        }));
    return layerFilter === "all" ? base : base.filter((m) => m.layer === layerFilter);
  }, [hybridResult, layerFilter, memories]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0 overflow-x-auto pb-1">
          <Tabs
            ariaLabel="记忆治理分区"
            variant="underline"
            size="sm"
            className="shrink-0 whitespace-nowrap"
            value={subTab}
            onValueChange={(v) => setSubTab(v as MemorySubTab)}
            items={[
              { value: "ledger", label: "全部", icon: "brain", count: memories.length },
              { value: "conflicts", label: "冲突", icon: "gitCompare", count: conflicts.length },
              { value: "suppressions", label: "屏蔽", icon: "shield", count: suppressions.length },
              { value: "consolidation", label: "整理", icon: "sliders" },
            ]}
          />
        </div>
        <Button variant="primary" size="sm" className="shrink-0 self-start sm:self-auto" onClick={openCreateDialog}>
          <Icon name="plus" size="sm" />新建记忆
        </Button>
      </div>

      {subTab === "ledger" ? (
        <div className="space-y-4">
          {/* Single-row compact filter toolbar: search input + scope + layer + status dropdowns */}
          <form
            onSubmit={(e) => void handleHybridSearch(e)}
            data-testid="memory-filter-toolbar"
            className="flex flex-wrap lg:flex-nowrap items-center gap-2"
          >
            <div className="flex-1 min-w-[200px] flex items-center gap-2">
              <div className="flex-1 min-w-0">
                <Input
                  size="sm"
                  prefixIcon="search"
                  clearable
                  aria-label="搜索记忆内容"
                  value={searchInput}
                  onValueChange={(val) => {
                    setSearchInput(val);
                    if (!val.trim()) setHybridResult(null);
                  }}
                  placeholder="搜索记忆内容…"
                />
              </div>
              <Button type="submit" variant="secondary" size="sm" disabled={searching || !searchInput.trim()}>
                {searching ? "搜索中…" : "搜索记忆"}
              </Button>
              {hybridResult ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setSearchInput("");
                    setHybridResult(null);
                  }}
                >
                  返回全部
                </Button>
              ) : null}
            </div>

            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
              <div className="w-[132px]">
                <SelectField
                  ariaLabel="选择记忆作用域"
                  value={scopeFilter}
                  onValueChange={(v) => {
                    setScopeFilter(v as ScopeFilterValue);
                    setHybridResult(null);
                  }}
                  options={[{ value: "all", label: "全部作用域" }, ...SCOPE_OPTIONS]}
                />
              </div>
              <div className="w-[124px]">
                <SelectField
                  ariaLabel="按层级筛选记忆"
                  value={layerFilter}
                  onValueChange={(v) => setLayerFilter(v as LayerFilterValue)}
                  options={[
                    { value: "all", label: "全部层级" },
                    { value: "L0", label: "核心（L0）" },
                    { value: "L1", label: "常用（L1）" },
                    { value: "L2", label: "归档（L2）" },
                  ]}
                />
              </div>
              <div className="w-[128px]">
                <SelectField
                  ariaLabel="按状态筛选记忆"
                  value={includeArchived ? "include_archived" : "active_only"}
                  onValueChange={(v) =>
                    setIncludeArchived((v as StatusFilterValue) === "include_archived")
                  }
                  options={[
                    { value: "active_only", label: "仅活跃记忆" },
                    { value: "include_archived", label: "包含已归档" },
                  ]}
                />
              </div>
            </div>
          </form>

          {hybridResult ? (
            <div className="flex flex-wrap items-center gap-2 text-micro text-ink-muted">
              <Badge tone="accent" size="xs">搜索结果</Badge>
              <span>找到 {hybridResult.hits.length} 条相关记忆</span>
            </div>
          ) : null}

          {ledgerError ? <ErrorBanner title="加载记忆列表失败" message={ledgerError} onRetry={() => void loadMemories()} /> : null}

          {loadingLedger && displayedMemories.length === 0 ? (
            <div className="py-12 text-center text-caption text-ink-muted">正在加载记忆…</div>
          ) : displayedMemories.length === 0 ? (
            <EmptyState icon="brain" title={hybridResult ? "没有找到匹配的记忆" : "记忆清净如初"} />
          ) : (
            <div className="divide-y divide-hairline border-t border-hairline">
              {displayedMemories.map((m) => {
                const isForgetting = forgettingIds.has(m.id);
                const isConfirmingForget = confirmingForgetId === m.id;
                const scopeText = m.spaceId && spaceNameMap.get(m.spaceId) ? `${SCOPE_LABELS[m.scope]} · ${spaceNameMap.get(m.spaceId)}` : SCOPE_LABELS[m.scope] ?? m.scope;
                return (
                  <div key={m.id} data-forgetting={isForgetting ? "true" : "false"} className="silan-forget-row py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-ui font-semibold text-ink">{m.title || "未命名记忆"}</span>
                        <Badge tone="neutral" size="xs">{scopeText}</Badge>
                        <Badge tone="accent" size="xs">{LAYER_LABELS[m.layer] ?? m.layer}</Badge>
                        {m.lifecycleState === "archived" ? <Badge tone="confirm" size="xs">已归档</Badge> : null}
                        {m.pinned ? <Badge tone="confirm" size="xs" icon="pin">置顶</Badge> : null}
                      </div>
                      <p className="text-caption text-ink-secondary line-clamp-3 break-words">{m.content}</p>
                      <div className="flex flex-wrap items-center gap-2 text-micro text-ink-muted">
                        <span>来源：{formatProvenance(m.provenance)}</span>
                        {m.botId ? <span>· AI 助手：{botNameMap.get(m.botId) ?? m.botId}</span> : null}
                        {m.revision ? <span>· 第 {m.revision} 版</span> : null}
                        {m.updatedAtMs > 0 ? <span>· {formatRelativeTime(m.updatedAtMs)}</span> : null}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {isConfirmingForget ? (
                        <div className="flex flex-wrap items-center gap-2 rounded-control border border-hairline bg-danger-surface px-3 py-1.5">
                          <span className="text-micro font-medium text-danger">永久销毁且不可恢复？</span>
                          <Button
                            variant="danger"
                            size="xs"
                            disabled={isForgetting}
                            onClick={() => void handleForgetMemory(m.id)}
                          >
                            确认永久遗忘
                          </Button>
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled={isForgetting}
                            onClick={() => setConfirmingForgetId(null)}
                          >
                            取消
                          </Button>
                        </div>
                      ) : (
                        <>
                          <Button variant="ghost" size="xs" onClick={() => void openEvidenceViewer(m)}><Icon name="quote" size="sm" />依据</Button>
                          {m.lifecycleState !== "archived" ? <Button variant="ghost" size="xs" onClick={() => openEditDialog(m)}><Icon name="pencil" size="sm" />修订</Button> : null}
                          <Button variant="secondary" size="xs" onClick={() => void handleArchiveToggle(m)}>{m.lifecycleState === "archived" ? "唤醒" : "归档"}</Button>
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled={isForgetting}
                            onClick={() => setConfirmingForgetId(m.id)}
                            className="text-danger hover:text-danger hover:bg-danger-surface"
                          >
                            <Icon name="trash" size="sm" />
                            彻底遗忘
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : subTab === "conflicts" ? (
        <div className="space-y-4">
          {loadingConflicts && conflicts.length === 0 ? (
            <div className="py-12 text-center text-caption text-ink-muted">正在加载待裁决冲突…</div>
          ) : conflicts.length === 0 ? (
            <EmptyState icon="checkCircle" title="没有待裁决的记忆冲突" />
          ) : (
            <div className="divide-y divide-hairline border-t border-hairline">
              {conflicts.map((c) => {
                const entryA = memoryLookup.get(c.entryAId);
                const entryB = memoryLookup.get(c.entryBId);
                return (
                  <div key={c.id} className="py-4 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="space-y-1 min-w-0">
                        <span className="text-ui font-semibold text-ink">{c.topicKey}</span>
                        <p className="text-caption text-ink-secondary">{c.reason}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Button variant="primary" size="xs" disabled={resolvingId === c.id} onClick={() => void handleResolveConflict(c.id, "resolved")}>标记已解决</Button>
                        <Button variant="ghost" size="xs" disabled={resolvingId === c.id} onClick={() => void handleResolveConflict(c.id, "dismissed")}>忽略候选</Button>
                      </div>
                    </div>
                    {entryA && entryB ? (
                      <DiffView before={`${entryA.title}\n${entryA.content}`} after={`${entryB.title}\n${entryB.content}`} beforeLabel={`条目 A（${formatProvenance(entryA.provenance)}）`} afterLabel={`条目 B（${formatProvenance(entryB.provenance)}）`} mode="split" />
                    ) : (
                      <div className="rounded-control bg-recessed p-3 text-micro font-mono text-ink-muted">条目 A：{c.entryAId} · 条目 B：{c.entryBId}</div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : subTab === "suppressions" ? (
        <div className="space-y-6">
          <form onSubmit={(e) => void handleCreateSuppression(e)} className="rounded-control bg-recessed p-4 space-y-3">
            <h3 className="text-heading font-semibold text-ink">新增屏蔽规则</h3>
            <div className="grid sm:grid-cols-2 gap-3">
              <Input label="主题匹配词" value={supForm.topic} onValueChange={(v) => setSupForm((p) => ({ ...p, topic: v }))} placeholder="例如：旧版报价单 / 测试账号" />
              <Input label="屏蔽原因" value={supForm.reason} onValueChange={(v) => setSupForm((p) => ({ ...p, reason: v }))} placeholder="说明为何不再召回或记录该主题" />
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-[152px]"><SelectField ariaLabel="屏蔽规则作用域" value={supForm.scope} onValueChange={(v) => setSupForm((p) => ({ ...p, scope: v as MemoryScope }))} options={SCOPE_OPTIONS.filter((o) => o.value !== "conversation")} /></div>
              {supForm.scope === "space" || supForm.scope === "botInSpace" ? <div className="w-[180px]"><SelectField ariaLabel="屏蔽规则归属空间" value={supForm.spaceId} onValueChange={(v) => setSupForm((p) => ({ ...p, spaceId: v }))} options={spaceOptions} /></div> : null}
              {supForm.scope === "bot" || supForm.scope === "botInSpace" ? <div className="w-[180px]"><SelectField ariaLabel="屏蔽规则归属 Bot" value={supForm.botId} onValueChange={(v) => setSupForm((p) => ({ ...p, botId: v }))} options={botOptions} /></div> : null}
              <div className="flex items-center gap-2 h-10"><Switch checked={supForm.blockAll} onCheckedChange={(v) => setSupForm((p) => ({ ...p, blockAll: v }))} ariaLabel="阻断全部来源写入" /><span className="text-caption text-ink-secondary">阻断全部来源</span></div>
              <Button type="submit" variant="primary" size="sm" disabled={savingSup}>{savingSup ? "保存中…" : "添加屏蔽"}</Button>
            </div>
          </form>

          {loadingSuppressions && suppressions.length === 0 ? (
            <div className="py-8 text-center text-caption text-ink-muted">正在加载屏蔽规则…</div>
          ) : suppressions.length === 0 ? (
            <EmptyState icon="shield" title="暂无记忆屏蔽规则" />
          ) : (
            <div className="divide-y divide-hairline border-t border-hairline">
              {suppressions.map((sup) => (
                <div key={sup.id} className="py-4 flex items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-ui font-semibold text-ink">{sup.topicPattern}</span>
                      <Badge tone="neutral" size="xs">{SCOPE_LABELS[sup.scope] ?? sup.scope}</Badge>
                      {sup.blockAllProvenance ? <Badge tone="confirm" size="xs">全来源阻断</Badge> : null}
                    </div>
                    <p className="text-caption text-ink-secondary">{sup.reason}</p>
                    <div className="text-micro text-ink-muted">创建于 {formatRelativeTime(sup.createdAtMs)}</div>
                  </div>
                  <Button variant="ghost" size="xs" onClick={() => void handleDeleteSuppression(sup.id)} className="text-ink-muted hover:text-danger hover:bg-danger-surface">解除屏蔽</Button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          <section className="rounded-control bg-recessed p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h3 className="text-heading font-semibold text-ink">手动记忆整理</h3>
              <div className="flex items-center gap-2 shrink-0">
                <div className="w-[168px]"><SelectField ariaLabel="选择整理范围" value={consolidateSpaceId} onValueChange={setConsolidateSpaceId} options={[{ value: "__all__", label: "全部空间" }, ...spaceOptions]} /></div>
                <Button variant="primary" size="sm" disabled={consolidating} onClick={() => void handleConsolidate()}>{consolidating ? "整理中…" : "立即整理"}</Button>
              </div>
            </div>
            {lastConsolidate ? (
              "skipped" in lastConsolidate && lastConsolidate.skipped ? (
                <div className="rounded-sm bg-surface p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <span className="text-caption text-confirm">{lastConsolidate.reason}</span>
                  {lastConsolidate.requiresInquiry ? <Button variant="primary" size="xs" disabled={savingBudget} onClick={() => void handleSaveBudget("confirm_enable")}>确认启用策略</Button> : null}
                </div>
              ) : (
                <div className="rounded-sm bg-surface p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="text-caption text-ink-secondary">
                    批次 <span className="font-mono">{lastConsolidate.batch.batchId}</span> · 处理 {lastConsolidate.batch.processedItems} 条 · 摘要 {lastConsolidate.batch.summarizedCount} · 合并 {lastConsolidate.batch.mergedClusterCount} · 新冲突 {lastConsolidate.batch.conflictCandidateCount}
                  </div>
                  <Button variant="secondary" size="xs" disabled={undoingBatchId === lastConsolidate.batch.batchId} onClick={() => void handleUndoConsolidation(lastConsolidate.batch.batchId)}>
                    <Icon name="undo" size="sm" />{undoingBatchId === lastConsolidate.batch.batchId ? "撤回中…" : "撤回本次整理"}
                  </Button>
                </div>
              )
            ) : null}
          </section>

          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-heading font-semibold text-ink">后台认知预算策略</h3>
              {budgetInfo ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={budgetInfo.policy.paused ? "confirm" : budgetInfo.policy.enabled ? "success" : "neutral"} size="sm">{PROMPT_STATE_LABEL[budgetInfo.policy.promptState] ?? budgetInfo.policy.promptState}</Badge>
                  <span className="text-micro font-mono text-ink-muted">今日 ${budgetInfo.spend.dailySpentUsd.toFixed(4)} / 本月 ${budgetInfo.spend.monthlySpentUsd.toFixed(4)}</span>
                </div>
              ) : null}
            </div>
            <div className="grid sm:grid-cols-3 gap-3">
              <LabeledSelect label="运行方式" ariaLabel="后台整理运行方式" value={budgetForm.schedule} onValueChange={(v) => setBudgetForm((p) => ({ ...p, schedule: v as "idle_auto" | "on_demand_only" }))} options={RUN_SCHEDULE_OPTIONS} />
              <LabeledSelect label="推理路由" ariaLabel="后台整理推理路由" value={budgetForm.routeMode} onValueChange={(v) => setBudgetForm((p) => ({ ...p, routeMode: v as BackgroundCognitionRouteMode }))} options={ROUTE_MODE_OPTIONS} />
              <LabeledSelect label="计费来源" ariaLabel="后台整理计费来源" value={budgetForm.billing} onValueChange={(v) => setBudgetForm((p) => ({ ...p, billing: v as BackgroundCognitionBillingSource }))} options={BILLING_SOURCE_OPTIONS} />
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <Input label="每日提醒上限（USD，留空不限）" value={budgetForm.daily} onValueChange={(v) => setBudgetForm((p) => ({ ...p, daily: v }))} placeholder="例如：0.50" />
              <Input label="每月提醒上限（USD，留空不限）" value={budgetForm.monthly} onValueChange={(v) => setBudgetForm((p) => ({ ...p, monthly: v }))} placeholder="例如：5.00" />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <div className="flex items-center gap-2">
                <Switch checked={budgetForm.exempt} onCheckedChange={(v) => setBudgetForm((p) => ({ ...p, exempt: v }))} ariaLabel="订阅与本机模型豁免按量比例限制" />
                <span className="text-caption text-ink-secondary">订阅与本机模型豁免按量比例上限</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {budgetInfo?.policy.paused ? <Button variant="secondary" size="sm" disabled={savingBudget} onClick={() => void handleSaveBudget("resume")}>恢复后台整理</Button>
                  : budgetInfo?.policy.enabled ? <Button variant="ghost" size="sm" disabled={savingBudget} onClick={() => void handleSaveBudget("pause")}>一键暂停</Button>
                    : <Button variant="secondary" size="sm" disabled={savingBudget} onClick={() => void handleSaveBudget("confirm_enable")}>确认启用</Button>}
                <Button variant="primary" size="sm" disabled={savingBudget} onClick={() => void handleSaveBudget("update")}>{savingBudget ? "保存中…" : "保存预算策略"}</Button>
              </div>
            </div>
          </section>

          <CollapsibleSection
            open={accessLogOpen}
            onOpenChange={setAccessLogOpen}
            triggerClassName="w-full py-3 flex items-center justify-between text-ui font-medium text-ink-secondary hover:text-ink border-t border-hairline cursor-pointer"
            trigger={<span className="inline-flex items-center gap-2"><Icon name="clock" size="sm" /><span>记忆访问审计日志</span></span>}
            panelClassName="pt-3 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2"><Switch checked={accessCrossOnly} onCheckedChange={setAccessCrossOnly} ariaLabel="仅显示跨空间访问记录" /><span className="text-caption text-ink-secondary">仅看跨空间读取</span></div>
              <Button variant="ghost" size="xs" disabled={loadingLog} onClick={() => void loadAccessLog()}>刷新日志</Button>
            </div>
            {loadingLog ? <div className="py-4 text-caption text-ink-muted">正在加载审计记录…</div>
              : accessLog.length === 0 ? <div className="py-4 text-caption text-ink-muted">暂无访问记录。</div> : (
                <div className="divide-y divide-hairline border-t border-hairline">
                  {accessLog.map((entry) => (
                    <div key={entry.id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-micro">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={entry.crossSpace ? "confirm" : "neutral"} size="xs">{entry.operation}</Badge>
                        <span className="text-ink-secondary">{entry.actorId}</span>
                        <span className="font-mono text-ink-muted">{entry.layer} · 命中 {entry.resultCount}</span>
                      </div>
                      <span className="text-ink-muted">{formatRelativeTime(entry.tsMs)}</span>
                    </div>
                  ))}
                </div>
              )}
          </CollapsibleSection>
        </div>
      )}

      <Drawer open={Boolean(evidenceTarget)} onOpenChange={(open) => { if (!open) setEvidenceTarget(null); }} side="right" title={evidenceTarget ? `来源依据 · ${evidenceTarget.title}` : "来源依据"}>
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-hairline shrink-0">
          <h2 className="text-heading font-semibold text-ink truncate">{evidenceTarget ? `来源依据 · ${evidenceTarget.title}` : "来源依据"}</h2>
          <Button variant="ghost" size="icon" aria-label="关闭" onClick={() => setEvidenceTarget(null)}><Icon name="x" size="md" /></Button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
          {evidenceError ? <ErrorBanner title="读取依据失败" message={evidenceError} /> : loadingEvidence ? <div className="py-8 text-center text-caption text-ink-muted">正在加载来源依据…</div> : evidenceData ? (
            <>
              <div className="rounded-control bg-recessed p-4 space-y-2">
                <div className="flex items-center gap-2 text-caption font-medium text-ink-secondary"><Icon name="quote" size="sm" /><span>原始依据摘录</span></div>
                <p className="text-ui text-ink whitespace-pre-wrap break-words">{evidenceData.evidenceQuote}</p>
              </div>
              <div className="divide-y divide-hairline text-caption">
                <div className="py-2 flex justify-between gap-3"><span className="text-ink-muted">记忆来源</span><span className="text-ink">{formatProvenance(evidenceData.provenance)}</span></div>
                <div className="py-2 flex justify-between gap-3"><span className="text-ink-muted">作用域 / 版本</span><span className="text-ink">{SCOPE_LABELS[evidenceData.scope] ?? evidenceData.scope} · 第 {evidenceData.revision} 版</span></div>
                <div className="py-2 flex justify-between gap-3"><span className="text-ink-muted">记录时间</span><span className="text-ink font-mono">{new Date(evidenceData.recordedAtMs).toLocaleString()}</span></div>
                {evidenceData.sourceRef ? <div className="py-2 flex justify-between gap-3"><span className="text-ink-muted">来源引用</span><span className="text-ink font-mono break-all text-right">{evidenceData.sourceRef}</span></div> : null}
                <div className="py-2 flex justify-between gap-3"><span className="text-ink-muted">谱系标识</span><span className="text-ink font-mono">{evidenceData.lineageId}</span></div>
              </div>
            </>
          ) : null}
        </div>
      </Drawer>

      <Dialog open={editorMode !== "closed"} onOpenChange={(open) => { if (!open) { setEditorMode("closed"); setEditingEntry(null); } }} title={editorMode === "edit" ? "修订记忆条目" : "新建记忆条目"}>
        <form onSubmit={(e) => void handleSaveEditor(e)} className="p-6 space-y-4">
          {editorMode === "create" ? (
            <>
              <div className="grid sm:grid-cols-2 gap-3">
                <LabeledSelect label="作用域" ariaLabel="选择记忆作用域" value={draft.scope} onValueChange={(v) => setDraft((p) => ({ ...p, scope: v as MemoryScope }))} options={SCOPE_OPTIONS} />
                <LabeledSelect label="层级" ariaLabel="选择记忆层级" value={draft.layer} onValueChange={(v) => setDraft((p) => ({ ...p, layer: v as MemoryLayer }))} options={LAYER_OPTIONS} />
              </div>
              {draft.scope === "space" || draft.scope === "botInSpace" ? <LabeledSelect label="归属空间" ariaLabel="选择记忆归属空间" value={draft.spaceId} onValueChange={(v) => setDraft((p) => ({ ...p, spaceId: v }))} options={spaceOptions} /> : null}
              {draft.scope === "bot" || draft.scope === "botInSpace" ? <LabeledSelect label="归属 Bot" ariaLabel="选择记忆归属 Bot" value={draft.botId} onValueChange={(v) => setDraft((p) => ({ ...p, botId: v }))} options={botOptions} /> : null}
              {draft.scope === "conversation" ? <Input label="对话 ID" value={draft.convId} onValueChange={(v) => setDraft((p) => ({ ...p, convId: v }))} placeholder="例如：conv_01" /> : null}
            </>
          ) : <LabeledSelect label="层级" ariaLabel="修改记忆层级" value={draft.layer} onValueChange={(v) => setDraft((p) => ({ ...p, layer: v as MemoryLayer }))} options={LAYER_OPTIONS} />}
          <Input label="标题" value={draft.title} onValueChange={(v) => setDraft((p) => ({ ...p, title: v }))} placeholder="简洁概括这条事实或偏好" />
          <Textarea label="记忆正文" value={draft.content} onValueChange={(v) => setDraft((p) => ({ ...p, content: v }))} rows={3} placeholder="写下准确、可核查的内容…" />
          <Textarea label="来源依据摘录（必填）" value={draft.evidence} onValueChange={(v) => setDraft((p) => ({ ...p, evidence: v }))} rows={2} placeholder="粘贴原话或明确来源依据…" />
          <div className="grid sm:grid-cols-2 gap-3">
            <Input label="来源引用（可选）" value={draft.sourceRef} onValueChange={(v) => setDraft((p) => ({ ...p, sourceRef: v }))} placeholder="例如：note:note_01" />
            <Input label="标签（逗号分隔，可选）" value={draft.tags} onValueChange={(v) => setDraft((p) => ({ ...p, tags: v }))} placeholder="例如：偏好, 合同" />
          </div>
          <div className="flex items-center justify-between pt-2">
            <div className="flex items-center gap-2"><Switch checked={draft.pinned} onCheckedChange={(v) => setDraft((p) => ({ ...p, pinned: v }))} ariaLabel="置顶此条记忆" /><span className="text-caption text-ink-secondary">置顶保护</span></div>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => setEditorMode("closed")}>取消</Button>
              <Button type="submit" variant="primary" size="sm" disabled={savingEditor}>{savingEditor ? "保存中…" : editorMode === "edit" ? "保存修订" : "保存记忆"}</Button>
            </div>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
