import { useCallback, useEffect, useRef, useState } from "react";
import type { CapabilityCell, CapabilityCellEvent, Space, WorkspaceGrant, WorkspaceGrantStatus } from "@silan/contracts";
import {
  Badge, Button, EmptyState, ErrorBanner, FloatingSidePanel, Icon, Input, SelectField, Tabs,
  type BadgeTone, type SelectFieldOption,
} from "@silan/ui/components";
import { formatRelativeTime } from "../lib/note-ops.ts";
import { SilanApiError } from "../transport/http.ts";
import {
  archiveSpace, freezeTrustCell, getSpaceLocalOnlyPolicy,
  listSpaceGrants, listSpaceTrustCells, listTrustCellEvents, resetTrustCell,
  revokeSpaceGrant, revokeTrustCell, updateSpaceLocalOnlyPolicy, updateTrustCellEnvelope,
  wakeSpace, type RevokeWorkspaceGrantResponse,
} from "../transport/space-governance-api.ts";
import {
  EXECUTION_POLICY_CHANGED_EVENT,
  notifyExecutionPolicyChanged,
  systemApi,
  type ApiHealthStatus,
  type ExecutionPolicySource,
} from "../transport/system-api.ts";

export type SpaceAuthorityTab = "trust_cells" | "grants" | "lifecycle";

export interface SpaceAuthorityDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly space: Space | null;
  readonly defaultTab?: SpaceAuthorityTab;
  readonly onSpaceUpdated?: (updatedSpace: Space) => void;
  readonly onToast?: (message: string) => void;
}

const CELL_STATE_META: Readonly<Record<CapabilityCell["state"], { readonly label: string; readonly tone: BadgeTone }>> = {
  learning: { label: "学习观察中", tone: "neutral" },
  amortized: { label: "已自动放行", tone: "success" },
  frozen_by_user: { label: "已冻结", tone: "confirm" },
  revoked: { label: "已吊销", tone: "danger" },
};

const CELL_EVENT_LABELS: Readonly<Record<CapabilityCellEvent["eventKind"], string>> = {
  human_confirm: "人工确认", human_reject: "人工拒绝 / 吊销", human_undo: "人工撤回",
  auto_exec: "自动执行", drift_revoked: "漂移失效", epoch_revoked: "权限代际失效",
  mandate_flip_revoked: "指令翻转失效", ttl_expired: "授权过期",
  user_freeze: "用户冻结", user_unfreeze: "解除冻结",
};

const GRANT_STATUS_META: Readonly<Record<WorkspaceGrantStatus, { readonly label: string; readonly tone: BadgeTone }>> = {
  active: { label: "生效中", tone: "success" },
  revoked: { label: "已撤销", tone: "danger" },
  expired: { label: "已过期", tone: "neutral" },
};

const GRANT_FILTER_OPTIONS: readonly SelectFieldOption[] = [
  { value: "all", label: "全部状态" },
  { value: "active", label: "仅生效中" },
  { value: "revoked", label: "已撤销" },
  { value: "expired", label: "已过期" },
];

type PendingCellConfirm = { readonly cellId: string; readonly action: "freeze" | "unfreeze" | "revoke" | "reset"; readonly reason: string };
interface EnvelopeDraft { readonly cellId: string; readonly maxFilesPerAction: string; readonly maxBytesChanged: string; readonly maxOpsPerHour: string }

const errMsg = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

function formatPolicySource(source?: ExecutionPolicySource): { readonly label: string; readonly tone: BadgeTone } | null {
  if (!source) return null;
  if (source === "cli_or_env") return { label: "CLI / 环境变量锁定", tone: "confirm" };
  if (source === "persisted_setting") return { label: "已持久化", tone: "accent" };
  return { label: "默认策略", tone: "neutral" };
}

function formatGrantTerm(grant: WorkspaceGrant): string {
  if (grant.term.kind === "until_revoked") return "持续有效，直至手动撤销";
  const d = new Date(grant.term.expiresAtMs);
  return `限时至 ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function SpaceAuthorityDrawer({
  open, onOpenChange, space, defaultTab = "trust_cells", onSpaceUpdated, onToast,
}: SpaceAuthorityDrawerProps) {
  const spaceId = space?.id ?? null;
  const [activeTab, setActiveTab] = useState<SpaceAuthorityTab>(defaultTab);
  const [cells, setCells] = useState<readonly CapabilityCell[]>([]);
  const [loadingCells, setLoadingCells] = useState(false);
  const [cellsError, setCellsError] = useState<string | null>(null);
  const [cellActionBusy, setCellActionBusy] = useState(false);
  const [pendingCellConfirm, setPendingCellConfirm] = useState<PendingCellConfirm | null>(null);
  const [expandedEventsCellId, setExpandedEventsCellId] = useState<string | null>(null);
  const [eventsMap, setEventsMap] = useState<Record<string, readonly CapabilityCellEvent[]>>({});
  const [loadingEventsId, setLoadingEventsId] = useState<string | null>(null);
  const [envelopeDraft, setEnvelopeDraft] = useState<EnvelopeDraft | null>(null);

  const [health, setHealth] = useState<ApiHealthStatus | null>(null);
  const [loadingHealth, setLoadingHealth] = useState(false);
  const [enablingDefaultB, setEnablingDefaultB] = useState(false);
  const [authModeLockedByError, setAuthModeLockedByError] = useState(false);
  const [grantsFilter, setGrantsFilter] = useState("all");
  const [grants, setGrants] = useState<readonly WorkspaceGrant[]>([]);
  const [loadingGrants, setLoadingGrants] = useState(false);
  const [grantsError, setGrantsError] = useState<string | null>(null);
  const [pendingGrantRevoke, setPendingGrantRevoke] = useState<{ readonly grantId: string; readonly reason: string } | null>(null);
  const [revokingGrant, setRevokingGrant] = useState(false);
  const [lastRevokeOutcome, setLastRevokeOutcome] = useState<RevokeWorkspaceGrantResponse | null>(null);
  const selfPolicyDispatchRef = useRef(false);

  const [localOnlyPaths, setLocalOnlyPaths] = useState<string[]>([]);
  const [policyUpdatedAtMs, setPolicyUpdatedAtMs] = useState(0);
  const [newRulePath, setNewRulePath] = useState("");
  const [loadingPolicy, setLoadingPolicy] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);
  const [lifecycleReason, setLifecycleReason] = useState("");
  const [confirmLifecycle, setConfirmLifecycle] = useState<"archive" | "wake" | null>(null);
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [lastLifecycleNote, setLastLifecycleNote] = useState<string | null>(null);

  const loadTrustCells = useCallback(async (targetSpaceId: string) => {
    setLoadingCells(true);
    setCellsError(null);
    try {
      setCells((await listSpaceTrustCells(targetSpaceId)).cells);
    } catch (err) {
      setCells([]);
      setCellsError(errMsg(err, "读取权限单元失败"));
    } finally {
      setLoadingCells(false);
    }
  }, []);

  const loadGrantsAndHealth = useCallback(async (targetSpaceId: string, statusFilter: string) => {
    setLoadingHealth(true);
    setGrantsError(null);
    try {
      const h = await systemApi.getApiHealth();
      setHealth(h);
      const authSource = h.executionPolicySources?.authorizationMode;
      if (authSource !== "cli_or_env") setAuthModeLockedByError(false);
      const grantsEnabled =
        h.authorizationMode === "explicit_default_b" &&
        (h.capabilities ? h.capabilities.workspaceGrantsEnabled : true);
      if (!grantsEnabled) {
        setGrants([]);
        return;
      }
      setLoadingGrants(true);
      const res = await listSpaceGrants(targetSpaceId, {
        status: statusFilter === "all" ? undefined : (statusFilter as WorkspaceGrantStatus),
      });
      setGrants(res.grants);
    } catch (err) {
      setGrants([]);
      setGrantsError(errMsg(err, "读取持续授权状态失败"));
    } finally {
      setLoadingHealth(false);
      setLoadingGrants(false);
    }
  }, []);

  const loadLocalOnlyPolicy = useCallback(async (targetSpaceId: string) => {
    setLoadingPolicy(true);
    setLifecycleError(null);
    try {
      const res = await getSpaceLocalOnlyPolicy(targetSpaceId);
      setLocalOnlyPaths([...res.localOnlyPaths]);
      setPolicyUpdatedAtMs(res.updatedAtMs);
    } catch (err) {
      setLifecycleError(errMsg(err, "读取本地路径边界策略失败"));
    } finally {
      setLoadingPolicy(false);
    }
  }, []);

  useEffect(() => {
    if (!open || !spaceId) return;
    if (activeTab === "trust_cells") void loadTrustCells(spaceId);
    else if (activeTab === "grants") void loadGrantsAndHealth(spaceId, grantsFilter);
    else void loadLocalOnlyPolicy(spaceId);
  }, [open, spaceId, activeTab, grantsFilter, loadTrustCells, loadGrantsAndHealth, loadLocalOnlyPolicy]);

  useEffect(() => {
    if (!open || !spaceId || typeof window === "undefined") return;
    const handlePolicyChanged = () => {
      if (selfPolicyDispatchRef.current) return;
      if (activeTab === "grants") void loadGrantsAndHealth(spaceId, grantsFilter);
    };
    window.addEventListener(EXECUTION_POLICY_CHANGED_EVENT, handlePolicyChanged);
    return () => window.removeEventListener(EXECUTION_POLICY_CHANGED_EVENT, handlePolicyChanged);
  }, [open, spaceId, activeTab, grantsFilter, loadGrantsAndHealth]);

  const handleToggleEvents = async (cellId: string) => {
    if (expandedEventsCellId === cellId) { setExpandedEventsCellId(null); return; }
    setExpandedEventsCellId(cellId);
    setLoadingEventsId(cellId);
    setCellsError(null);
    try {
      const res = await listTrustCellEvents(cellId, { limit: 30 });
      setEventsMap((prev) => ({ ...prev, [cellId]: res.events }));
    } catch (err) {
      setCellsError(errMsg(err, "读取权限事件记录失败"));
    } finally {
      setLoadingEventsId(null);
    }
  };

  const handleExecuteCellAction = async () => {
    if (!pendingCellConfirm || !spaceId) return;
    setCellActionBusy(true);
    setCellsError(null);
    try {
      const { cellId, action, reason } = pendingCellConfirm;
      const updated =
        action === "freeze" ? (await freezeTrustCell(cellId, { unfreeze: false })).cell :
        action === "unfreeze" ? (await freezeTrustCell(cellId, { unfreeze: true })).cell :
        action === "revoke" ? (await revokeTrustCell(cellId, { reason: reason.trim() || "由用户手动吊销" })).cell :
        (await resetTrustCell(cellId)).cell;
      if (updated) setCells((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      else await loadTrustCells(spaceId);
      setPendingCellConfirm(null);
      onToast?.(action === "freeze" ? "已冻结该权限边界" : action === "unfreeze" ? "已解除冻结" : action === "revoke" ? "已吊销该权限边界" : "已重置确认计数");
    } catch (err) {
      setCellsError(errMsg(err, "执行权限操作失败"));
    } finally {
      setCellActionBusy(false);
    }
  };

  const handleSaveEnvelope = async () => {
    if (!envelopeDraft) return;
    const patch: { maxFilesPerAction?: number; maxBytesChanged?: number; maxOpsPerHour?: number } = {};
    const maxFiles = Number(envelopeDraft.maxFilesPerAction);
    const maxBytes = Number(envelopeDraft.maxBytesChanged);
    const maxOps = Number(envelopeDraft.maxOpsPerHour);
    if (Number.isInteger(maxFiles) && maxFiles >= 1) patch.maxFilesPerAction = maxFiles;
    if (Number.isInteger(maxBytes) && maxBytes >= 1) patch.maxBytesChanged = maxBytes;
    if (Number.isInteger(maxOps) && maxOps >= 1) patch.maxOpsPerHour = maxOps;
    if (Object.keys(patch).length === 0) { setCellsError("请填写至少一项有效的正整数边界数值"); return; }
    setCellActionBusy(true);
    setCellsError(null);
    try {
      const res = await updateTrustCellEnvelope(envelopeDraft.cellId, patch);
      setCells((prev) => prev.map((c) => (c.id === res.cell.id ? res.cell : c)));
      setEnvelopeDraft(null);
      onToast?.(res.widened ? "已放宽边界并重新进入确认观察" : "已收紧权限边界");
    } catch (err) {
      setCellsError(errMsg(err, "更新权限边界失败"));
    } finally {
      setCellActionBusy(false);
    }
  };

  const handleEnableDefaultB = async () => {
    if (!spaceId) return;
    setEnablingDefaultB(true);
    setGrantsError(null);
    try {
      const updated = await systemApi.updateExecutionPolicy({ authorizationMode: "explicit_default_b" });
      selfPolicyDispatchRef.current = true;
      try {
        notifyExecutionPolicyChanged(updated);
      } finally {
        selfPolicyDispatchRef.current = false;
      }
      onToast?.("已开启持续托付模式（Default B）并持久化");
      await loadGrantsAndHealth(spaceId, grantsFilter);
    } catch (err) {
      if (err instanceof SilanApiError && err.status === 409) {
        setAuthModeLockedByError(true);
        setGrantsError("授权模式已由启动参数（CLI）或环境变量锁定，无法在界面直接开启持续托付。");
      } else if (err instanceof SilanApiError && err.status === 403) {
        setGrantsError("当前会话缺少不受限的本机人类主权权限，无法修改全局授权模式。");
      } else {
        setGrantsError(errMsg(err, "开启持续托付模式失败"));
      }
    } finally {
      setEnablingDefaultB(false);
    }
  };

  const handleConfirmRevokeGrant = async () => {
    if (!spaceId || !pendingGrantRevoke) return;
    setRevokingGrant(true);
    setGrantsError(null);
    try {
      const res = await revokeSpaceGrant(spaceId, pendingGrantRevoke.grantId, { reason: pendingGrantRevoke.reason.trim() || "user_revoked" });
      setLastRevokeOutcome(res);
      setPendingGrantRevoke(null);
      setGrants((prev) => prev.map((g) => (g.id === res.grant.id ? res.grant : g)));
      onToast?.("已撤销目录持续授权");
    } catch (err) {
      setGrantsError(errMsg(err, "撤销持续授权失败"));
    } finally {
      setRevokingGrant(false);
    }
  };

  const handleSaveLocalOnlyPolicy = async () => {
    if (!spaceId) return;
    setSavingPolicy(true);
    setLifecycleError(null);
    try {
      const res = await updateSpaceLocalOnlyPolicy(spaceId, localOnlyPaths);
      setLocalOnlyPaths([...res.localOnlyPaths]);
      setPolicyUpdatedAtMs(res.updatedAtMs);
      onToast?.(`已保存 ${res.localOnlyPaths.length} 条仅本地路径规则`);
    } catch (err) {
      setLifecycleError(errMsg(err, "保存仅本地路径策略失败"));
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleExecuteLifecycle = async () => {
    if (!spaceId || !confirmLifecycle) return;
    setLifecycleBusy(true);
    setLifecycleError(null);
    try {
      if (confirmLifecycle === "archive") {
        const res = await archiveSpace(spaceId, { reason: lifecycleReason.trim() || undefined });
        onSpaceUpdated?.(res.space);
        setLastLifecycleNote(`空间已归档，降权整理 ${res.archivedMemories} 条记忆。`);
        onToast?.("空间已归档");
      } else {
        const res = await wakeSpace(spaceId, { reason: lifecycleReason.trim() || undefined });
        onSpaceUpdated?.(res.space);
        setLastLifecycleNote(`空间已唤醒，恢复 ${res.wokenMemories} 条记忆权重。`);
        onToast?.("空间已唤醒");
      }
      setConfirmLifecycle(null);
      setLifecycleReason("");
    } catch (err) {
      setLifecycleError(errMsg(err, "切换空间生命周期失败"));
    } finally {
      setLifecycleBusy(false);
    }
  };

  const isDefaultBEnabled =
    health?.authorizationMode === "explicit_default_b" &&
    (health.capabilities ? health.capabilities.workspaceGrantsEnabled : true);
  const authFieldSource = health?.executionPolicySources?.authorizationMode;
  const policySourceBadge = formatPolicySource(authFieldSource ?? health?.executionPolicySource);
  const isAuthModeLocked =
    authModeLockedByError ||
    (authFieldSource !== undefined
      ? authFieldSource === "cli_or_env"
      : health?.executionPolicySource === "cli_or_env");
  const isArchived = space?.lifecycleState === "archived";

  return (
    <FloatingSidePanel open={open} onOpenChange={onOpenChange} title={space ? `${space.name} · 权限与边界` : "空间权限与边界"} width="lg">
      <div className="h-full flex flex-col min-h-0">
        <header className="px-4 py-3 border-b border-hairline flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <h2 className="text-heading font-semibold text-ink truncate">空间权限与边界</h2>
            {space ? <p className="text-micro text-ink-muted truncate">{space.name}</p> : null}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {spaceId ? (
              <Button
                variant="ghost" size="icon" aria-label="刷新权限数据"
                disabled={loadingCells || loadingHealth || loadingPolicy}
                onClick={() => {
                  if (activeTab === "trust_cells") void loadTrustCells(spaceId);
                  else if (activeTab === "grants") void loadGrantsAndHealth(spaceId, grantsFilter);
                  else void loadLocalOnlyPolicy(spaceId);
                }}
              >
                <Icon name="refresh" size="sm" />
              </Button>
            ) : null}
            <Button variant="ghost" size="icon" aria-label="关闭权限抽屉" onClick={() => onOpenChange(false)}>
              <Icon name="x" size="sm" />
            </Button>
          </div>
        </header>

        <div className="px-4 pt-2 shrink-0">
          <Tabs
            variant="underline" size="sm" ariaLabel="空间权限分组"
            value={activeTab} onValueChange={(v) => setActiveTab(v as SpaceAuthorityTab)}
            items={[
              { value: "trust_cells", label: "TrustCell 权限边界", count: cells.length || undefined },
              { value: "grants", label: "持续授权（Default B）" },
              { value: "lifecycle", label: "挂载边界与生命周期" },
            ]}
          />
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-4">
          {!space ? (
            <EmptyState compact icon="shield" title="未选择空间" description="选择空间后可管理其信任边界与生命周期。" />
          ) : activeTab === "trust_cells" ? (
            <div className="space-y-4">
              {cellsError ? <ErrorBanner title="权限边界操作失败" message={cellsError} onDismiss={() => setCellsError(null)} /> : null}
              {loadingCells && cells.length === 0 ? (
                <p className="text-caption text-ink-muted">正在加载 TrustCell 权限边界…</p>
              ) : cells.length === 0 ? (
                <EmptyState compact icon="shield" title="暂无 TrustCell 权限记录" description="当你在本空间多次确认同类可逆操作后，系统会在此记录并受控收敛其权限边界。" />
              ) : (
                <div className="divide-y divide-hairline">
                  {cells.map((cell) => {
                    const stateMeta = CELL_STATE_META[cell.state];
                    const isFrozen = cell.state === "frozen_by_user";
                    const isConfirming = pendingCellConfirm?.cellId === cell.id;
                    const isEditingEnv = envelopeDraft?.cellId === cell.id;
                    const isEventsOpen = expandedEventsCellId === cell.id;
                    const cellEvents = eventsMap[cell.id] ?? [];
                    return (
                      <div key={cell.id} className="py-4 space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 space-y-1">
                            <div className="text-caption font-semibold text-ink break-words">{cell.actionClass}</div>
                            <p className="text-micro text-ink-muted break-all">{cell.targetScope}</p>
                          </div>
                          <Badge tone={stateMeta.tone} size="xs">{stateMeta.label}</Badge>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Badge tone="neutral" size="xs">主体：{cell.actorScope}</Badge>
                          <Badge tone="neutral" size="xs" className="tabular-nums">连续确认 {cell.consecutiveConfirmations}/{cell.requiredConfirmations}</Badge>
                          <Badge tone="neutral" size="xs" className="tabular-nums">单次 ≤ {cell.envelope.maxFilesPerAction} 文件 · {cell.envelope.maxOpsPerHour} 次/时</Badge>
                        </div>
                        {cell.revokedReason ? <p className="text-micro text-danger break-words">吊销原因：{cell.revokedReason}</p> : null}
                        <div className="flex flex-wrap items-center gap-2">
                          <Button variant="secondary" size="xs" disabled={cellActionBusy} onClick={() => setPendingCellConfirm({ cellId: cell.id, action: isFrozen ? "unfreeze" : "freeze", reason: "" })}>
                            <Icon name="lock" size="sm" />
                            {isFrozen ? "解除冻结" : "冻结"}
                          </Button>
                          <Button variant="danger" size="xs" disabled={cellActionBusy || cell.state === "revoked"} onClick={() => setPendingCellConfirm({ cellId: cell.id, action: "revoke", reason: "" })}>吊销</Button>
                          <Button variant="ghost" size="xs" disabled={cellActionBusy} onClick={() => setPendingCellConfirm({ cellId: cell.id, action: "reset", reason: "" })}>重置</Button>
                          <Button variant="ghost" size="xs" onClick={() => setEnvelopeDraft(isEditingEnv ? null : { cellId: cell.id, maxFilesPerAction: String(cell.envelope.maxFilesPerAction), maxBytesChanged: String(cell.envelope.maxBytesChanged), maxOpsPerHour: String(cell.envelope.maxOpsPerHour) })}>边界上限</Button>
                          <Button variant="ghost" size="xs" onClick={() => void handleToggleEvents(cell.id)}>{isEventsOpen ? "收起记录" : "审计记录"}</Button>
                        </div>
                        {isConfirming && pendingCellConfirm ? (
                          <div className="rounded-control bg-recessed p-3 space-y-2">
                            <p className="text-caption font-medium text-ink">
                              {pendingCellConfirm.action === "freeze" ? "确认冻结该权限单元？冻结后将立即停止自动放行并中止匹配执行。" :
                                pendingCellConfirm.action === "unfreeze" ? "确认解除冻结？" :
                                pendingCellConfirm.action === "revoke" ? "确认吊销该权限单元？所有关联自动授权将立即失效。" :
                                "确认重置连续确认进度并重新开始观察？"}
                            </p>
                            {pendingCellConfirm.action === "revoke" ? (
                              <Input aria-label="吊销原因" size="sm" value={pendingCellConfirm.reason} onValueChange={(v) => setPendingCellConfirm({ ...pendingCellConfirm, reason: v })} placeholder="填写吊销原因（可选）" />
                            ) : null}
                            <div className="flex items-center gap-2">
                              <Button variant={pendingCellConfirm.action === "revoke" ? "danger" : "primary"} size="xs" disabled={cellActionBusy} onClick={() => void handleExecuteCellAction()}>
                                {cellActionBusy ? "执行中…" : "确认执行"}
                              </Button>
                              <Button variant="ghost" size="xs" onClick={() => setPendingCellConfirm(null)}>取消</Button>
                            </div>
                          </div>
                        ) : null}
                        {isEditingEnv && envelopeDraft ? (
                          <div className="rounded-control bg-recessed p-3 space-y-2">
                            <span className="block text-caption font-semibold text-ink">调整包络上限</span>
                            <Input label="单次最多修改文件数（1-10）" size="sm" value={envelopeDraft.maxFilesPerAction} onValueChange={(v) => setEnvelopeDraft({ ...envelopeDraft, maxFilesPerAction: v })} />
                            <Input label="单次最大改动字节数" size="sm" value={envelopeDraft.maxBytesChanged} onValueChange={(v) => setEnvelopeDraft({ ...envelopeDraft, maxBytesChanged: v })} />
                            <Input label="每小时最大操作次数" size="sm" value={envelopeDraft.maxOpsPerHour} onValueChange={(v) => setEnvelopeDraft({ ...envelopeDraft, maxOpsPerHour: v })} />
                            <div className="flex items-center gap-2">
                              <Button variant="primary" size="xs" disabled={cellActionBusy} onClick={() => void handleSaveEnvelope()}>保存上限</Button>
                              <Button variant="ghost" size="xs" onClick={() => setEnvelopeDraft(null)}>取消</Button>
                            </div>
                          </div>
                        ) : null}
                        {isEventsOpen ? (
                          <div className="rounded-control bg-recessed p-3 space-y-2">
                            <div className="text-micro font-medium text-ink-secondary">近期事件审计</div>
                            {loadingEventsId === cell.id ? (
                              <p className="text-micro text-ink-muted">正在加载事件…</p>
                            ) : cellEvents.length === 0 ? (
                              <p className="text-micro text-ink-muted">暂无审计事件。</p>
                            ) : (
                              <div className="divide-y divide-hairline">
                                {cellEvents.map((ev) => (
                                  <div key={ev.id} className="py-2 flex items-center justify-between gap-2 text-micro">
                                    <div className="min-w-0">
                                      <span className="font-medium text-ink">{CELL_EVENT_LABELS[ev.eventKind] ?? ev.eventKind}</span>
                                      <span className="text-ink-muted ml-2 tabular-nums">{ev.observedMetrics.filesCount} 文件 / {ev.observedMetrics.bytesChanged} B</span>
                                    </div>
                                    <span className="text-ink-muted shrink-0">{formatRelativeTime(ev.createdAtMs)}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : activeTab === "grants" ? (
            <div className="space-y-4">
              {grantsError ? <ErrorBanner title="读取或操作持续授权失败" message={grantsError} onDismiss={() => setGrantsError(null)} /> : null}
              {loadingHealth && !health ? (
                <p className="text-caption text-ink-muted">正在检查当前后台授权模式…</p>
              ) : !isDefaultBEnabled ? (
                <div className="rounded-control bg-recessed p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Icon name="info" size="sm" className="text-ink-secondary" />
                      <span className="text-caption font-semibold text-ink">当前守护进程未启用 Default B 持续授权</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="neutral" size="xs">{health?.authorizationMode ?? "未知模式"}</Badge>
                      {policySourceBadge ? <Badge tone={policySourceBadge.tone} size="xs">{policySourceBadge.label}</Badge> : null}
                      {health?.capabilities ? (
                        <Badge tone="neutral" size="xs" icon="minus">持续托付未启用</Badge>
                      ) : null}
                    </div>
                  </div>
                  <p className="text-caption text-ink-secondary">
                    当前后台以传统 TrustCell 逐次/收敛授权模式运行，目录级持续授权（Default B）未开启。你可以直接开启并持久化持续托付，或切换到「TrustCell 权限边界」查看已收敛权限。
                  </p>
                  {isAuthModeLocked ? (
                    <div className="rounded-sm bg-confirm-surface px-3 py-2 flex items-start gap-2 text-micro text-confirm">
                      <Icon name="lock" size="sm" className="shrink-0 mt-1" />
                      <span>授权模式当前由启动参数（CLI）或环境变量锁定，无法在界面一键开启。请移除相关覆盖配置并重启守护进程后再调整。</span>
                    </div>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2">
                    {!isAuthModeLocked ? (
                      <Button variant="primary" size="xs" disabled={enablingDefaultB || loadingHealth} onClick={() => void handleEnableDefaultB()}>
                        {enablingDefaultB ? "正在开启…" : "一键开启持续托付"}
                      </Button>
                    ) : null}
                    <Button variant="secondary" size="xs" disabled={loadingHealth || enablingDefaultB} onClick={() => void loadGrantsAndHealth(space.id, grantsFilter)}>
                      重新检测后台模式
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="success" size="xs" dot>Default B 已启用</Badge>
                      {policySourceBadge ? <Badge tone={policySourceBadge.tone} size="xs">{policySourceBadge.label}</Badge> : null}
                      {health?.capabilities?.workspaceGrantsEnabled ? (
                        <Badge tone="success" size="xs" icon="check">持续托付就绪</Badge>
                      ) : null}
                    </div>
                    <SelectField ariaLabel="按状态筛选持续授权" value={grantsFilter} onValueChange={setGrantsFilter} options={GRANT_FILTER_OPTIONS} />
                  </div>
                  {lastRevokeOutcome ? (
                    <div className="rounded-control bg-recessed p-3 space-y-1 text-micro text-ink-secondary">
                      <div className="font-semibold text-ink">最近撤销回执</div>
                      <p>
                        已撤销目录授权（版本 v{lastRevokeOutcome.grant.grantVersion}）：中止执行 {lastRevokeOutcome.abortedRunCount} 项，失效挂起确认 {lastRevokeOutcome.staledFiberIds.length} 项，同步吊销旧版单元 {lastRevokeOutcome.revokedTrustCellIds.length} 项。
                      </p>
                    </div>
                  ) : null}
                  {loadingGrants && grants.length === 0 ? (
                    <p className="text-caption text-ink-muted">正在加载目录持续授权…</p>
                  ) : grants.length === 0 ? (
                    <EmptyState compact icon="key" title="暂无目录持续授权" description="持续授权仅在你在对话确认卡中明确选择「持续授权该目录」时创建。" />
                  ) : (
                    <div className="divide-y divide-hairline">
                      {grants.map((grant) => {
                        const meta = GRANT_STATUS_META[grant.status];
                        const isConfirmingRevoke = pendingGrantRevoke?.grantId === grant.id;
                        return (
                          <div key={grant.id} className="py-4 space-y-2">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-caption font-semibold text-ink break-all">{grant.canonicalMountRoot}</div>
                                <p className="text-micro text-ink-muted mt-1">{formatGrantTerm(grant)}</p>
                              </div>
                              <Badge tone={meta.tone} size="xs">{meta.label}</Badge>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <Badge tone="neutral" size="xs" className="tabular-nums">v{grant.grantVersion}</Badge>
                              <Badge tone="neutral" size="xs">{grant.ownerActorId}</Badge>
                              <Badge tone="neutral" size="xs">{grant.actionClass}</Badge>
                            </div>
                            {grant.revokedReason ? <p className="text-micro text-danger break-words">撤销说明：{grant.revokedReason}</p> : null}
                            {grant.status === "active" ? (
                              isConfirmingRevoke && pendingGrantRevoke ? (
                                <div className="rounded-control bg-recessed p-3 space-y-2">
                                  <p className="text-caption font-medium text-ink">确认立即撤销该目录持续授权？正在进行的目录批量改动将同步中止。</p>
                                  <Input aria-label="撤销授权说明" size="sm" value={pendingGrantRevoke.reason} onValueChange={(v) => setPendingGrantRevoke({ ...pendingGrantRevoke, reason: v })} placeholder="填写撤销原因（可选）" />
                                  <div className="flex items-center gap-2">
                                    <Button variant="danger" size="xs" disabled={revokingGrant} onClick={() => void handleConfirmRevokeGrant()}>
                                      {revokingGrant ? "撤销中…" : "确认撤销"}
                                    </Button>
                                    <Button variant="ghost" size="xs" onClick={() => setPendingGrantRevoke(null)}>取消</Button>
                                  </div>
                                </div>
                              ) : (
                                <Button variant="danger" size="xs" onClick={() => setPendingGrantRevoke({ grantId: grant.id, reason: "" })}>撤销持续授权</Button>
                              )
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {lifecycleError ? <ErrorBanner title="边界或生命周期操作失败" message={lifecycleError} onDismiss={() => setLifecycleError(null)} /> : null}

              <section aria-label="仅本地路径策略" className="rounded-control bg-recessed p-3 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Icon name="hardDrive" size="sm" className="text-accent" />
                    <span className="text-caption font-semibold text-ink">仅本地路径围栏</span>
                  </div>
                  <Badge tone="neutral" size="xs" className="tabular-nums">{localOnlyPaths.length} 条</Badge>
                </div>
                <p className="text-micro text-ink-muted">列入此清单的相对路径或目录前缀将严格留在当前主机，禁止跨设备分发到远端执行节点。</p>
                {loadingPolicy ? (
                  <p className="text-micro text-ink-muted">正在读取策略…</p>
                ) : localOnlyPaths.length === 0 ? (
                  <p className="text-micro text-ink-muted">当前未配置额外的仅本地相对路径规则。</p>
                ) : (
                  <div className="divide-y divide-hairline">
                    {localOnlyPaths.map((rule) => (
                      <div key={rule} className="py-2 flex items-center justify-between gap-2">
                        <span className="text-caption text-ink break-all">{rule}</span>
                        <Button variant="ghost" size="xs" aria-label={`移除规则 ${rule}`} onClick={() => setLocalOnlyPaths((prev) => prev.filter((item) => item !== rule))}>移除</Button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <div className="flex-1 min-w-0">
                    <Input aria-label="新增仅本地路径规则" size="sm" value={newRulePath} onValueChange={setNewRulePath} placeholder="例如：private/ 或 finance/payroll.csv" />
                  </div>
                  <Button
                    variant="secondary" size="sm" disabled={!newRulePath.trim()}
                    onClick={() => {
                      const clean = newRulePath.trim();
                      if (clean && !localOnlyPaths.includes(clean)) setLocalOnlyPaths((p) => [...p, clean]);
                      setNewRulePath("");
                    }}
                  >
                    添加
                  </Button>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-micro text-ink-muted">{policyUpdatedAtMs > 0 ? `上次更新：${formatRelativeTime(policyUpdatedAtMs)}` : "尚未保存自定义规则"}</span>
                  <Button variant="primary" size="xs" disabled={savingPolicy || isArchived} onClick={() => void handleSaveLocalOnlyPolicy()}>
                    {savingPolicy ? "保存中…" : "保存路径策略"}
                  </Button>
                </div>
              </section>

              <section aria-label="空间归档与唤醒" className="rounded-control bg-recessed p-3 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-caption font-semibold text-ink">空间生命周期</span>
                  <Badge tone={isArchived ? "confirm" : "success"} size="xs" dot>{isArchived ? "已归档（休眠降权）" : "活跃中"}</Badge>
                </div>
                <p className="text-micro text-ink-secondary">
                  {isArchived
                    ? "该空间处于归档状态，其记忆已降权且不参与日常跨空间检索。随时可一键唤醒恢复。"
                    : "归档将对空间记忆温和降权并暂停外部连接，不会物理删除任何文件或文档，日后可随时唤醒。"}
                </p>
                {lastLifecycleNote ? <p className="text-micro text-success">{lastLifecycleNote}</p> : null}
                {confirmLifecycle ? (
                  <div className="pt-2 border-t border-hairline space-y-2">
                    <p className="text-caption font-medium text-ink">
                      {confirmLifecycle === "archive" ? `确认归档空间「${space.name}」？` : `确认唤醒空间「${space.name}」？`}
                    </p>
                    <Input aria-label="生命周期操作备注" size="sm" value={lifecycleReason} onValueChange={setLifecycleReason} placeholder="备注原因（可选）" />
                    <div className="flex items-center gap-2">
                      <Button variant={confirmLifecycle === "archive" ? "danger" : "primary"} size="xs" disabled={lifecycleBusy} onClick={() => void handleExecuteLifecycle()}>
                        {lifecycleBusy ? "处理中…" : confirmLifecycle === "archive" ? "确认归档" : "确认唤醒"}
                      </Button>
                      <Button variant="ghost" size="xs" onClick={() => setConfirmLifecycle(null)}>取消</Button>
                    </div>
                  </div>
                ) : isArchived ? (
                  <Button variant="primary" size="sm" className="w-full" onClick={() => setConfirmLifecycle("wake")}>唤醒空间</Button>
                ) : (
                  <Button variant="danger" size="sm" className="w-full" onClick={() => setConfirmLifecycle("archive")}>归档空间</Button>
                )}
              </section>
            </div>
          )}
        </div>
      </div>
    </FloatingSidePanel>
  );
}
