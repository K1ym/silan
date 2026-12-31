import { useCallback, useEffect, useRef, useState } from "react";
import {
  Button,
  CollapsibleSection,
  ErrorBanner,
  Icon,
  Switch,
  toast,
} from "@silan/ui/components";
import { SilanApiError } from "../transport/http.ts";
import {
  EXECUTION_POLICY_CHANGED_EVENT,
  notifyExecutionPolicyChanged,
  systemApi,
  type ApiHealthCapabilities,
  type ApiHealthStatus,
  type ExecutionPolicyLockedConflictBody,
  type ExecutionPolicyState,
  type ExecutionPolicyTransitionReceipt,
} from "../transport/system-api.ts";

export interface ExecutionPolicySettingsCardProps {
  readonly open?: boolean;
  readonly onPolicyUpdated?: (state: ExecutionPolicyState) => void;
  readonly onToast?: (message: string) => void;
}

const CAPABILITY_ITEMS: ReadonlyArray<{
  readonly key: keyof ApiHealthCapabilities;
  readonly label: string;
}> = [
  { key: "noteRevisions", label: "笔记历史版本" },
  { key: "canvasBlockTransclusion", label: "画布段落引用" },
  { key: "workspaceGrantsEnabled", label: "持续托付" },
  { key: "detachedStorageEnabled", label: "后台续跑存储" },
  { key: "eventsSse", label: "实时状态推送" },
];

function isValidPolicyState(raw: unknown): raw is ExecutionPolicyState {
  if (!raw || typeof raw !== "object") return false;
  const rec = raw as Partial<ExecutionPolicyState>;
  return Boolean(
    rec.policy &&
      typeof rec.policy.enableDetachedRuns === "boolean" &&
      (rec.policy.authorizationMode === "legacy_trust_cell" ||
        rec.policy.authorizationMode === "explicit_default_b") &&
      rec.fieldSources &&
      rec.lockedFields &&
      rec.runtime,
  );
}

function isValidHealthStatus(raw: unknown): raw is ApiHealthStatus {
  if (!raw || typeof raw !== "object") return false;
  const rec = raw as Partial<ApiHealthStatus>;
  return typeof rec.ok === "boolean";
}

function extractConflictBody(body: unknown): ExecutionPolicyLockedConflictBody | null {
  if (!body || typeof body !== "object") return null;
  return body as ExecutionPolicyLockedConflictBody;
}

function describePolicyError(err: unknown, fallback: string): {
  readonly tone: "danger" | "confirm";
  readonly title: string;
  readonly message: string;
} {
  if (err instanceof SilanApiError) {
    if (err.status === 409 || err.code === "policy_locked_by_cli_or_env") {
      return {
        tone: "confirm",
        title: "该策略项已由启动配置固定",
        message:
          "当前后台服务通过启动配置固定了此项策略，界面无法直接修改。请移除对应启动覆盖项并重启服务后再调整。",
      };
    }
    if (err.status === 403) {
      return {
        tone: "danger",
        title: "当前会话无权访问或修改运行策略",
        message:
          "修改全局运行与托付策略需要不受限的本机完整会话，受限空间令牌无法执行此操作。",
      };
    }
    if (err.status === 503) {
      return {
        tone: "confirm",
        title: "运行策略服务暂未就绪",
        message: "后台服务尚未初始化运行策略控制器，请稍后重试。",
      };
    }
  }
  return {
    tone: "danger",
    title: fallback,
    message: err instanceof Error ? err.message : "请确认本机服务在线后重试。",
  };
}

function formatLockedSummary(locked: {
  readonly enableDetachedRuns: boolean;
  readonly authorizationMode: boolean;
}): string | null {
  if (locked.enableDetachedRuns && locked.authorizationMode) {
    return "「切换页面后在后台继续运行」与「持续托付模式」当前由本机启动配置固定；如需在界面调整，请移除启动覆盖项并重启服务。";
  }
  if (locked.enableDetachedRuns) {
    return "「切换页面后在后台继续运行」当前由本机启动配置固定；如需在界面调整，请移除启动覆盖项并重启服务。";
  }
  if (locked.authorizationMode) {
    return "「持续托付模式」当前由本机启动配置固定；如需在界面调整，请移除启动覆盖项并重启服务。";
  }
  return null;
}

/**
 * Calm hairline execution & standing-delegation policy card (`GET/PUT /api/settings/execution-policy`)
 * with collapsible live `/api/health` runtime capability disclosure.
 */
export function ExecutionPolicySettingsCard({
  open = true,
  onPolicyUpdated,
  onToast,
}: ExecutionPolicySettingsCardProps) {
  const [policyState, setPolicyState] = useState<ExecutionPolicyState | null>(null);
  const [health, setHealth] = useState<ApiHealthStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [savingField, setSavingField] = useState<"detached" | "auth" | null>(null);
  const [confirmDowngrade, setConfirmDowngrade] = useState(false);
  const [capabilitiesOpen, setCapabilitiesOpen] = useState(false);
  const [errorBanner, setErrorBanner] = useState<{
    readonly tone: "danger" | "confirm";
    readonly title: string;
    readonly message: string;
  } | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [lastTransition, setLastTransition] = useState<ExecutionPolicyTransitionReceipt | null>(
    null,
  );
  const selfDispatchingRef = useRef(false);

  const emitToast = useCallback(
    (msg: string) => {
      if (onToast) onToast(msg);
      else toast(msg);
    },
    [onToast],
  );

  const loadState = useCallback(async () => {
    setLoading(true);
    setErrorBanner(null);
    setHealthError(null);
    const [policyRes, healthRes] = await Promise.allSettled([
      systemApi.getExecutionPolicy(),
      systemApi.getApiHealth(),
    ]);

    if (policyRes.status === "fulfilled") {
      setPolicyState(isValidPolicyState(policyRes.value) ? policyRes.value : null);
    } else {
      setPolicyState(null);
      setErrorBanner(describePolicyError(policyRes.reason, "读取运行与托付策略失败"));
    }

    if (healthRes.status === "fulfilled") {
      setHealth(isValidHealthStatus(healthRes.value) ? healthRes.value : null);
    } else {
      setHealth(null);
      setHealthError(
        healthRes.reason instanceof Error ? healthRes.reason.message : "读取后台运行能力失败",
      );
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    setConfirmDowngrade(false);
    void loadState();
  }, [open, loadState]);

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const handleExternalChange = () => {
      if (selfDispatchingRef.current) return;
      void loadState();
    };
    window.addEventListener(EXECUTION_POLICY_CHANGED_EVENT, handleExternalChange);
    return () => window.removeEventListener(EXECUTION_POLICY_CHANGED_EVENT, handleExternalChange);
  }, [open, loadState]);

  const applyPolicyUpdate = async (
    field: "detached" | "auth",
    input: {
      readonly enableDetachedRuns?: boolean;
      readonly authorizationMode?: "legacy_trust_cell" | "explicit_default_b";
    },
    successToast: string,
  ) => {
    setSavingField(field);
    setErrorBanner(null);
    try {
      const updated = await systemApi.updateExecutionPolicy(input);
      setPolicyState(updated);
      setConfirmDowngrade(false);
      setLastTransition(updated.transition ?? null);

      const nextHealth = await systemApi.getApiHealth().catch(() => null);
      if (nextHealth && isValidHealthStatus(nextHealth)) setHealth(nextHealth);

      selfDispatchingRef.current = true;
      try {
        notifyExecutionPolicyChanged(updated);
      } finally {
        selfDispatchingRef.current = false;
      }
      onPolicyUpdated?.(updated);
      emitToast(successToast);
    } catch (err) {
      setConfirmDowngrade(false);
      if (err instanceof SilanApiError && err.status === 409) {
        const conflict = extractConflictBody(err.body);
        if (conflict) {
          setPolicyState((prev) =>
            prev
              ? {
                  ...prev,
                  policy: conflict.policy ?? prev.policy,
                  source: conflict.source ?? prev.source,
                  fieldSources: conflict.fieldSources ?? prev.fieldSources,
                  lockedFields: conflict.lockedFields ?? prev.lockedFields,
                }
              : prev,
          );
        }
      }
      const described = describePolicyError(err, "保存运行与托付策略失败");
      setErrorBanner(described);
      emitToast(described.title);
    } finally {
      setSavingField(null);
    }
  };

  const handleDetachedToggle = (next: boolean) => {
    if (!policyState || policyState.lockedFields.enableDetachedRuns || savingField !== null) return;
    void applyPolicyUpdate(
      "detached",
      { enableDetachedRuns: next },
      next ? "已开启切换页面后在后台继续运行" : "已关闭切换页面后在后台继续运行",
    );
  };

  const handleAuthorizationModeToggle = (nextEnabled: boolean) => {
    if (!policyState || policyState.lockedFields.authorizationMode || savingField !== null) return;
    if (nextEnabled) {
      setConfirmDowngrade(false);
      void applyPolicyUpdate(
        "auth",
        { authorizationMode: "explicit_default_b" },
        "已开启持续托付模式",
      );
    } else {
      setConfirmDowngrade(true);
    }
  };

  const handleConfirmDowngrade = () => {
    if (!policyState || policyState.lockedFields.authorizationMode || savingField !== null) return;
    void applyPolicyUpdate(
      "auth",
      { authorizationMode: "legacy_trust_cell" },
      "已切换为逐次确认并撤销全部活跃持续托付",
    );
  };

  const isContinuousDelegation = policyState?.policy.authorizationMode === "explicit_default_b";
  const lockedNote = policyState ? formatLockedSummary(policyState.lockedFields) : null;
  const capabilities = health?.capabilities ?? null;

  return (
    <section className="space-y-4" aria-label="运行与持续托付策略">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-ui font-semibold text-ink">运行与持续托付策略</h3>
        <Button
          variant="ghost"
          size="xs"
          aria-label="刷新运行与持续托付策略"
          disabled={loading || savingField !== null}
          onClick={() => void loadState()}
        >
          <Icon name="refresh" size="sm" className={loading ? "animate-spin" : undefined} />
          刷新
        </Button>
      </div>

      {errorBanner ? (
        <ErrorBanner
          tone={errorBanner.tone}
          title={errorBanner.title}
          message={errorBanner.message}
          onRetry={policyState === null ? () => void loadState() : undefined}
          onDismiss={() => setErrorBanner(null)}
        />
      ) : null}

      {lastTransition?.rolledBackFromDefaultB ? (
        <div className="rounded-control bg-confirm-surface px-4 py-3 flex items-start justify-between gap-3">
          <div className="space-y-1 text-micro text-confirm">
            <div className="font-semibold">已完成权限收束回执</div>
            <p className="tabular-nums">
              已撤销活跃持续托付 {lastTransition.revokedGrantCount} 项、失效待确认操作{" "}
              {lastTransition.staledFiberCount} 项、中止在途任务 {lastTransition.abortedRunCount}{" "}
              项（安全版本 #{lastTransition.authorityEpoch}）。
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label="关闭权限收束回执"
            onClick={() => setLastTransition(null)}
          >
            <Icon name="x" size="sm" />
          </Button>
        </div>
      ) : null}

      {loading && !policyState ? (
        <p className="text-caption text-ink-muted py-2">正在读取运行与托付策略…</p>
      ) : policyState ? (
        <div className="rounded-control border border-hairline bg-surface divide-y divide-hairline overflow-hidden">
          <div className="p-4 flex items-center justify-between gap-4">
            <div className="min-w-0 flex flex-wrap items-center gap-2">
              <span className="text-caption font-semibold text-ink">切换页面后在后台继续运行</span>
              {policyState.policy.enableDetachedRuns && policyState.runtime.detachedStorageEnabled ? (
                <span className="text-micro text-success">
                  {policyState.runtime.outboxSchedulerRunning ? "后台运行中" : "已就绪"}
                </span>
              ) : null}
            </div>
            <Switch
              ariaLabel="切换页面后在后台继续运行"
              checked={policyState.policy.enableDetachedRuns}
              disabled={savingField !== null || policyState.lockedFields.enableDetachedRuns}
              onCheckedChange={handleDetachedToggle}
            />
          </div>

          <div className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0 flex flex-wrap items-center gap-2">
                <span className="text-caption font-semibold text-ink">持续托付模式</span>
                <span className="text-micro text-ink-muted">
                  {isContinuousDelegation ? "已开启" : "逐次确认"}
                </span>
              </div>
              <Switch
                ariaLabel="持续托付模式"
                checked={isContinuousDelegation}
                disabled={savingField !== null || policyState.lockedFields.authorizationMode}
                onCheckedChange={handleAuthorizationModeToggle}
              />
            </div>

            {confirmDowngrade ? (
              <div role="alert" className="rounded-sm bg-confirm-surface p-3 space-y-3">
                <div className="flex items-start gap-2 text-caption text-confirm">
                  <Icon name="alertTriangle" size="sm" className="shrink-0 mt-1" />
                  <p className="font-medium">
                    关闭持续托付并切回逐次确认后，将立即撤销全部活跃持续托付、失效临时授权并中止进行中的托管任务。
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="danger"
                    size="xs"
                    disabled={savingField !== null}
                    onClick={handleConfirmDowngrade}
                  >
                    {savingField === "auth" ? "正在撤销…" : "确认切换并撤销活跃托付"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={savingField !== null}
                    onClick={() => setConfirmDowngrade(false)}
                  >
                    取消
                  </Button>
                </div>
              </div>
            ) : null}
          </div>

          {lockedNote ? (
            <div className="px-4 py-3 bg-recessed flex items-start gap-2 text-micro text-ink-secondary">
              <Icon name="lock" size="sm" className="shrink-0 mt-1 text-ink-muted" />
              <span>{lockedNote}</span>
            </div>
          ) : null}
        </div>
      ) : !errorBanner ? (
        <p className="text-micro text-ink-muted">暂无运行策略信息。</p>
      ) : null}

      <CollapsibleSection
        open={capabilitiesOpen}
        onOpenChange={setCapabilitiesOpen}
        className="rounded-control bg-recessed"
        triggerClassName="w-full px-4 py-3 flex items-center justify-between gap-2 text-left"
        trigger={
          <>
            <span className="inline-flex items-center gap-2 text-caption font-medium text-ink-secondary">
              <Icon name="cpu" size="sm" className="text-ink-muted" />
              <span>查看运行能力详情</span>
            </span>
            <span className="inline-flex items-center gap-2 text-micro text-ink-muted">
              {health?.version ? <span className="font-mono tabular-nums">v{health.version}</span> : null}
              <Icon name={capabilitiesOpen ? "chevronUp" : "chevronDown"} size="sm" />
            </span>
          </>
        }
        panelClassName="px-4 pb-3"
      >
        <div className="pt-2 border-t border-hairline">
          {healthError ? (
            <p className="text-micro text-danger">{healthError}</p>
          ) : capabilities ? (
            <div className="divide-y divide-hairline" aria-label="后台运行能力详情">
              {CAPABILITY_ITEMS.map((item) => {
                const enabled = capabilities[item.key] === true;
                return (
                  <div
                    key={item.key}
                    data-capability={item.key}
                    data-enabled={String(enabled)}
                    aria-label={`${item.label}：${enabled ? "已启用" : "未启用"}`}
                    className="py-2 flex items-center justify-between gap-3 text-micro"
                  >
                    <span className="text-ink-secondary">{item.label}</span>
                    <span className={enabled ? "text-success font-medium" : "text-ink-muted"}>
                      {enabled ? "已启用" : "未启用"}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : loading ? (
            <p className="text-micro text-ink-muted">正在读取运行能力…</p>
          ) : (
            <p className="text-micro text-ink-muted">暂未获取到运行能力状态。</p>
          )}
        </div>
      </CollapsibleSection>
    </section>
  );
}
