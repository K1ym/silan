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
import { isTauriDesktopRuntime } from "./DesktopWindowControls.tsx";

export type SpaceAuthorityTab = "trust_cells" | "grants" | "lifecycle";

export interface SpaceAuthorityDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly space: Space | null;
  readonly defaultTab?: SpaceAuthorityTab;
  readonly onSpaceUpdated?: (updatedSpace: Space) => void;
  readonly onForgetSpace?: (spaceId: string) => Promise<void>;
  readonly onToast?: (message: string) => void;
}

const CELL_STATE_META: Readonly<Record<CapabilityCell["state"], { readonly label: string; readonly tone: BadgeTone }>> = {
  learning: { label: "学习观察中", tone: "neutral" },
  amortized: { label: "已自动放行", tone: "success" },
  frozen_by_user: { label: "已冻结", tone: "confirm" },
  revoked: { label: "已吊销", tone: "danger" },
};

const CELL_EVENT_LABELS: Readonly<Record<CapabilityCellEvent["eventKind"], string>> = {
  human_confirm: "人工确认",
  human_reject: "人工拒绝",
  human_undo: "人工撤回",
  auto_exec: "自动执行",
  drift_revoked: "超出单次限额（转为人工确认）",
  epoch_revoked: "权限版本更新（转为人工确认）",
  mandate_flip_revoked: "空间约定变更（转为人工确认）",
  ttl_expired: "授权有效期结束",
  user_freeze: "手动冻结",
  user_unfreeze: "解除冻结",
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

export interface TranslatedAuthorityReason {
  readonly kind: "single_use" | "limit_fallback" | "expired" | "user_revoked";
  readonly text: string;
}

export function translateAuthorityReason(rawReason: string | null | undefined): TranslatedAuthorityReason | null {
  const clean = rawReason?.trim();
  if (!clean) return null;

  if (/\b(once|once_this_turn|single_use|single-use|one_time|one-time|consumed)\b|单次授权|单次放行/i.test(clean)) {
    return { kind: "single_use", text: "单次授权已完成本次操作" };
  }
  if (/Files count\s*\(\d+\)\s*exceeded cell limit\s*\(\d+\)/i.test(clean)) {
    return { kind: "limit_fallback", text: "超出单次自动放行文件数上限，已转为人工确认" };
  }
  if (/Changed bytes\s*\(\d+\)\s*exceeded cell limit\s*\(\d+\)/i.test(clean)) {
    return { kind: "limit_fallback", text: "超出单次自动放行改动大小上限，已转为人工确认" };
  }
  if (/Cost\s*\([^)]+\)\s*exceeded cell limit\s*\([^)]+\)/i.test(clean)) {
    return { kind: "limit_fallback", text: "超出单次自动放行费用上限，已转为人工确认" };
  }
  if (/Hourly ops\s*\(\d+\)\s*exceeded cell limit\s*\(\d+\)/i.test(clean)) {
    return { kind: "limit_fallback", text: "超出每小时自动放行次数上限，已转为人工确认" };
  }
  if (/exceeded cell limit/i.test(clean)) {
    return { kind: "limit_fallback", text: "超出单次自动放行安全上限，已转为人工确认" };
  }
  if (/Authority epoch advanced/i.test(clean)) {
    return { kind: "limit_fallback", text: "空间权限版本已更新，已转为人工确认" };
  }
  if (/Space mandates changed/i.test(clean)) {
    return { kind: "limit_fallback", text: "空间约定已变更，已转为人工确认" };
  }
  if (/^(ttl_expired|expired)$/i.test(clean)) {
    return { kind: "expired", text: "授权有效期已结束，后续操作需重新确认" };
  }
  if (/^(Frozen by user)$/i.test(clean)) {
    return { kind: "limit_fallback", text: "已由你手动暂停自动放行" };
  }
  if (/^(Revoked by user|user_revoked|Revoked)$/i.test(clean)) {
    return { kind: "user_revoked", text: "已由你手动撤销" };
  }
  return { kind: "user_revoked", text: clean };
}

export function resolveTrustCellStatusDisplay(cell: CapabilityCell): {
  readonly label: string;
  readonly tone: BadgeTone;
  readonly reasonPrefix: string;
  readonly reasonText: string | null;
  readonly isCalmFallback: boolean;
} {
  const translated = translateAuthorityReason(cell.revokedReason);
  if (cell.state === "revoked" && translated) {
    if (translated.kind === "single_use") {
      return {
        label: "已使用（单次授权）",
        tone: "neutral",
        reasonPrefix: "说明：",
        reasonText: translated.text,
        isCalmFallback: true,
      };
    }
    if (translated.kind === "limit_fallback") {
      return {
        label: "已转为人工确认",
        tone: "confirm",
        reasonPrefix: "状态说明：",
        reasonText: translated.text,
        isCalmFallback: true,
      };
    }
    if (translated.kind === "expired") {
      return {
        label: "已到期",
        tone: "neutral",
        reasonPrefix: "状态说明：",
        reasonText: translated.text,
        isCalmFallback: true,
      };
    }
  }
  const base = CELL_STATE_META[cell.state];
  return {
    label: base.label,
    tone: base.tone,
    reasonPrefix: "吊销原因：",
    reasonText: translated?.text ?? null,
    isCalmFallback: false,
  };
}

export function resolveWorkspaceGrantStatusDisplay(grant: WorkspaceGrant): {
  readonly label: string;
  readonly tone: BadgeTone;
  readonly reasonText: string | null;
  readonly isCalmFallback: boolean;
} {
  const translated = translateAuthorityReason(grant.revokedReason);
  if ((grant.status === "revoked" || grant.status === "expired") && translated?.kind === "single_use") {
    return {
      label: "已使用（单次授权）",
      tone: "neutral",
      reasonText: translated.text,
      isCalmFallback: true,
    };
  }
  if (grant.status === "revoked" && translated?.kind === "limit_fallback") {
    return {
      label: "已转为人工确认",
      tone: "confirm",
      reasonText: translated.text,
      isCalmFallback: true,
    };
  }
  const base = GRANT_STATUS_META[grant.status];
  return {
    label: base.label,
    tone: base.tone,
    reasonText: translated?.text ?? null,
    isCalmFallback: false,
  };
}

function formatActorScopeLabel(actorScope: string): string {
  if (actorScope === "silan" || actorScope === "silan:brain") return "思岚";
  if (actorScope === "human" || actorScope === "human:owner" || actorScope === "human:local-session") {
    return "本机本人";
  }
  if (actorScope.startsWith("bot:")) return `AI 助手 · ${actorScope.slice(4)}`;
  return actorScope;
}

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
  open, onOpenChange, space, defaultTab = "trust_cells", onSpaceUpdated, onForgetSpace, onToast,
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
  const [confirmForget, setConfirmForget] = useState(false);
  const [forgettingSpace, setForgettingSpace] = useState(false);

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
    setConfirmForget(false);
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
      onToast?.("已开启持续托付模式并保存");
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

  const handleConfirmForgetSpace = async () => {
    if (!spaceId || !onForgetSpace) return;
    setForgettingSpace(true);
    setLifecycleError(null);
    try {
      await onForgetSpace(spaceId);
      setConfirmForget(false);
      onOpenChange(false);
    } catch (err) {
      setLifecycleError(errMsg(err, "彻底遗忘空间失败"));
    } finally {
      setForgettingSpace(false);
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
        <header
          className={`px-4 py-3 border-b border-hairline flex items-center justify-between gap-2 shrink-0 ${
            isTauriDesktopRuntime() ? "md:pr-[140px]" : ""
          }`}
        >
          <h2 className="text-heading font-semibold text-ink truncate">空间权限与边界</h2>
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

        <div className="px-4 pt-2 shrink-0 overflow-x-auto">
          <Tabs
            variant="underline" size="sm" className="shrink-0 whitespace-nowrap" ariaLabel="空间权限分组"
            value={activeTab} onValueChange={(v) => setActiveTab(v as SpaceAuthorityTab)}
            items={[
              { value: "trust_cells", label: "操作权限", count: cells.length || undefined },
              { value: "grants", label: "持续托付" },
              { value: "lifecycle", label: "目录与归档" },
            ]}
          />
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-4">
          {!space ? (
            <EmptyState compact icon="shield" title="未选择空间" />
          ) : activeTab === "trust_cells" ? (
            <div className="space-y-4">
              {cellsError ? <ErrorBanner title="常规操作权限操作失败" message={cellsError} onDismiss={() => setCellsError(null)} /> : null}
              {loadingCells && cells.length === 0 ? (
                <p className="text-caption text-ink-muted">正在加载常规操作权限…</p>
              ) : cells.length === 0 ? (
                <EmptyState compact icon="shield" title="暂无常规操作权限记录" />
              ) : (
                <div className="divide-y divide-hairline">
                  {cells.map((cell) => {
                    const stateMeta = resolveTrustCellStatusDisplay(cell);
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
                          <Badge tone="neutral" size="xs">主体：{formatActorScopeLabel(cell.actorScope)}</Badge>
                          <Badge tone="neutral" size="xs" className="tabular-nums">连续确认 {cell.consecutiveConfirmations}/{cell.requiredConfirmations}</Badge>
                          <Badge tone="neutral" size="xs" className="tabular-nums">单次 ≤ {cell.envelope.maxFilesPerAction} 文件 · {cell.envelope.maxOpsPerHour} 次/时</Badge>
                        </div>
                        {stateMeta.reasonText ? (
                          <p className={`text-micro break-words ${stateMeta.isCalmFallback ? "text-ink-secondary" : "text-danger"}`}>
                            {stateMeta.reasonPrefix}{stateMeta.reasonText}
                          </p>
                        ) : null}
                        <div className="flex flex-wrap items-center gap-2">
                          <Button variant="secondary" size="xs" disabled={cellActionBusy} onClick={() => setPendingCellConfirm({ cellId: cell.id, action: isFrozen ? "unfreeze" : "freeze", reason: "" })}>
                            <Icon name="lock" size="sm" />
                            {isFrozen ? "解除冻结" : "冻结"}
                          </Button>
                          <Button variant="danger" size="xs" disabled={cellActionBusy || cell.state === "revoked"} onClick={() => setPendingCellConfirm({ cellId: cell.id, action: "revoke", reason: "" })}>吊销</Button>
                          <Button variant="ghost" size="xs" disabled={cellActionBusy} onClick={() => setPendingCellConfirm({ cellId: cell.id, action: "reset", reason: "" })}>重置</Button>
                          <Button variant="ghost" size="xs" onClick={() => setEnvelopeDraft(isEditingEnv ? null : { cellId: cell.id, maxFilesPerAction: String(cell.envelope.maxFilesPerAction), maxBytesChanged: String(cell.envelope.maxBytesChanged), maxOpsPerHour: String(cell.envelope.maxOpsPerHour) })}>安全限额</Button>
                          <Button variant="ghost" size="xs" onClick={() => void handleToggleEvents(cell.id)}>{isEventsOpen ? "收起记录" : "审计记录"}</Button>
                        </div>
                        {isConfirming && pendingCellConfirm ? (
                          <div className="rounded-control bg-recessed p-3 space-y-2">
                            <p className="text-caption font-medium text-ink">
                              {pendingCellConfirm.action === "freeze" ? "确认冻结该常规操作权限？冻结后将立即停止自动放行并中止匹配执行。" :
                                pendingCellConfirm.action === "unfreeze" ? "确认解除冻结？" :
                                pendingCellConfirm.action === "revoke" ? "确认吊销该常规操作权限？所有关联自动授权将立即失效。" :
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
                            <span className="block text-caption font-semibold text-ink">调整单次安全限额</span>
                            <Input label="单次最多修改文件数（1-10）" size="sm" value={envelopeDraft.maxFilesPerAction} onValueChange={(v) => setEnvelopeDraft({ ...envelopeDraft, maxFilesPerAction: v })} />
                            <Input label="单次最大改动字节数" size="sm" value={envelopeDraft.maxBytesChanged} onValueChange={(v) => setEnvelopeDraft({ ...envelopeDraft, maxBytesChanged: v })} />
                            <Input label="每小时最大操作次数" size="sm" value={envelopeDraft.maxOpsPerHour} onValueChange={(v) => setEnvelopeDraft({ ...envelopeDraft, maxOpsPerHour: v })} />
                            <div className="flex items-center gap-2">
                              <Button variant="primary" size="xs" disabled={cellActionBusy} onClick={() => void handleSaveEnvelope()}>保存限额</Button>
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
                      <span className="text-caption font-semibold text-ink">当前未启用持续托付模式</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="neutral" size="xs">
                        {health?.authorizationMode === "legacy_trust_cell"
                          ? "常规单次确认"
                          : health?.authorizationMode === "explicit_default_b"
                            ? "持续托付"
                            : "默认模式"}
                      </Badge>
                      {policySourceBadge ? <Badge tone={policySourceBadge.tone} size="xs">{policySourceBadge.label}</Badge> : null}
                    </div>
                  </div>
                  {isAuthModeLocked ? (
                    <div className="rounded-sm bg-confirm-surface px-3 py-2 flex items-start gap-2 text-micro text-confirm">
                      <Icon name="lock" size="sm" className="shrink-0 mt-1" />
                      <span>授权模式当前由启动参数（CLI）或环境变量锁定，无法在界面一键开启。请移除相关覆盖配置并重启本机服务后再调整。</span>
                    </div>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2">
                    {!isAuthModeLocked ? (
                      <Button variant="primary" size="xs" disabled={enablingDefaultB || loadingHealth} onClick={() => void handleEnableDefaultB()}>
                        {enablingDefaultB ? "正在开启…" : "一键开启持续托付"}
                      </Button>
                    ) : null}
                    <Button variant="secondary" size="xs" disabled={loadingHealth || enablingDefaultB} onClick={() => void loadGrantsAndHealth(space.id, grantsFilter)}>
                      重新检测模式
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="success" size="xs" dot>持续托付已启用</Badge>
                      {policySourceBadge ? <Badge tone={policySourceBadge.tone} size="xs">{policySourceBadge.label}</Badge> : null}
                    </div>
                    <SelectField ariaLabel="按状态筛选持续托付" value={grantsFilter} onValueChange={setGrantsFilter} options={GRANT_FILTER_OPTIONS} />
                  </div>
                  {lastRevokeOutcome ? (
                    <div className="rounded-control bg-recessed p-3 space-y-1 text-micro text-ink-secondary">
                      <div className="font-semibold text-ink">最近撤销回执</div>
                      <p>
                        已撤销目录授权（版本 v{lastRevokeOutcome.grant.grantVersion}）：中止执行 {lastRevokeOutcome.abortedRunCount} 项，失效挂起确认 {lastRevokeOutcome.staledFiberIds.length} 项，同步失效关联单元 {lastRevokeOutcome.revokedTrustCellIds.length} 项。
                      </p>
                    </div>
                  ) : null}
                  {loadingGrants && grants.length === 0 ? (
                    <p className="text-caption text-ink-muted">正在加载目录持续授权…</p>
                  ) : grants.length === 0 ? (
                    <EmptyState compact icon="key" title="暂无目录持续授权" />
                  ) : (
                    <div className="divide-y divide-hairline">
                      {grants.map((grant) => {
                        const meta = resolveWorkspaceGrantStatusDisplay(grant);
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
                              <Badge tone="neutral" size="xs">{formatActorScopeLabel(grant.ownerActorId)}</Badge>
                              <Badge tone="neutral" size="xs">{grant.actionClass}</Badge>
                            </div>
                            {meta.reasonText ? (
                              <p className={`text-micro break-words ${meta.isCalmFallback ? "text-ink-secondary" : "text-danger"}`}>
                                {meta.isCalmFallback ? "说明：" : "撤销说明："}{meta.reasonText}
                              </p>
                            ) : null}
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
                {loadingPolicy ? (
                  <p className="text-micro text-ink-muted">正在读取策略…</p>
                ) : localOnlyPaths.length === 0 ? (
                  <p className="text-micro text-ink-muted">暂无路径规则。</p>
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
                  <Badge tone={isArchived ? "confirm" : "success"} size="xs" dot>{isArchived ? "已归档" : "活跃"}</Badge>
                </div>
                {lastLifecycleNote ? <p className="text-micro text-success">{lastLifecycleNote}</p> : null}
                {confirmLifecycle ? (
                  <div className="pt-2 border-t border-hairline space-y-2">
                    <p className="text-caption font-medium text-ink">
                      {confirmLifecycle === "archive" ? `确认归档空间「${space.name}」？` : `确认唤醒空间「${space.name}」？`}
                    </p>
                    {confirmLifecycle === "archive" ? (
                      <p className="text-micro text-ink-muted">归档将暂停外部连接并降权记忆，不删除文件，随时可唤醒。</p>
                    ) : null}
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

              {onForgetSpace ? (
                <section aria-label="彻底遗忘当前空间" className="rounded-control bg-recessed p-3 space-y-2.5">
                  <div>
                    <div className="text-caption font-semibold text-danger">彻底遗忘当前空间</div>
                    <p className="text-micro text-ink-muted mt-0.5">
                      销毁「{space.name}」的加密密钥并清除关联记忆，不可恢复。关联的本地文件夹原文件不会被删除。
                    </p>
                  </div>
                  {!confirmForget ? (
                    <Button variant="danger" size="xs" onClick={() => setConfirmForget(true)}>
                      <Icon name="trash" size="sm" />
                      彻底遗忘
                    </Button>
                  ) : (
                    <div className="flex items-center gap-2">
                      <Button
                        variant="danger"
                        size="xs"
                        disabled={forgettingSpace}
                        onClick={() => void handleConfirmForgetSpace()}
                      >
                        {forgettingSpace ? "销毁中…" : "确认彻底销毁"}
                      </Button>
                      <Button variant="ghost" size="xs" disabled={forgettingSpace} onClick={() => setConfirmForget(false)}>
                        取消
                      </Button>
                    </div>
                  )}
                </section>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </FloatingSidePanel>
  );
}
