import { useCallback, useEffect, useRef, useState } from "react";
import {
  Badge,
  Button,
  ErrorBanner,
  Icon,
  Switch,
  toast,
  type BadgeTone,
} from "@silan/ui/components";
import { SilanApiError } from "../transport/http.ts";
import {
  EXECUTION_POLICY_CHANGED_EVENT,
  notifyExecutionPolicyChanged,
  systemApi,
  type ApiHealthCapabilities,
  type ApiHealthStatus,
  type ExecutionPolicyLockedConflictBody,
  type ExecutionPolicySource,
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
  { key: "noteRevisions", label: "笔记历史时间轴" },
  { key: "canvasBlockTransclusion", label: "跨画布段落引用" },
  { key: "workspaceGrantsEnabled", label: "持续托付" },
  { key: "detachedStorageEnabled", label: "离页续跑存储" },
  { key: "eventsSse", label: "SSE 事件流" },
];

function formatSourceBadge(source: ExecutionPolicySource): {
  readonly label: string;
  readonly tone: BadgeTone;
} {
  if (source === "cli_or_env") return { label: "CLI / 环境变量锁定", tone: "confirm" };
  if (source === "persisted_setting") return { label: "已持久化", tone: "accent" };
  return { label: "默认策略", tone: "neutral" };
}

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
        title: "该策略项已由启动参数或环境变量锁定",
        message:
          "当前守护进程通过启动参数（CLI）或环境变量固定了此策略，界面无法直接覆盖。请移除对应启动参数或环境变量并重启守护进程后再调整。",
      };
    }
    if (err.status === 403) {
      return {
        tone: "danger",
        title: "当前会话无权访问或修改运行策略",
        message:
          "修改全局运行与授权策略需要不受限的本机人类主权会话，受限空间令牌或非人类主体无法执行此操作。",
      };
    }
    if (err.status === 503) {
      return {
        tone: "confirm",
        title: "运行策略服务暂未就绪",
        message: "后台守护进程尚未初始化运行策略控制器，请稍后重试。",
      };
    }
  }
  return {
    tone: "danger",
    title: fallback,
    message: err instanceof Error ? err.message : "请确认本机守护进程在线后重试。",
  };
}

/**
 * Sovereign execution policy controls (`GET/PUT /api/settings/execution-policy`)
 * paired with live O(1) `/api/health` capability indicators.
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
      setErrorBanner(describePolicyError(policyRes.reason, "读取运行与授权策略失败"));
    }

    if (healthRes.status === "fulfilled") {
      setHealth(isValidHealthStatus(healthRes.value) ? healthRes.value : null);
    } else {
      setHealth(null);
      setHealthError(
        healthRes.reason instanceof Error ? healthRes.reason.message : "读取守护进程健康状态失败",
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
    input: { readonly enableDetachedRuns?: boolean; readonly authorizationMode?: "legacy_trust_cell" | "explicit_default_b" },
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
      const described = describePolicyError(err, "保存运行与授权策略失败");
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
      next ? "已开启离页后台续跑并持久化" : "已关闭离页后台续跑并持久化",
    );
  };

  const handleAuthorizationModeToggle = (nextEnabled: boolean) => {
    if (!policyState || policyState.lockedFields.authorizationMode || savingField !== null) return;
    if (nextEnabled) {
      setConfirmDowngrade(false);
      void applyPolicyUpdate(
        "auth",
        { authorizationMode: "explicit_default_b" },
        "已开启持续托付模式（Default B）并持久化",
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
      "已降级为单次确认（TrustCell）并撤销全部活跃持续授权",
    );
  };

  const overallSource = policyState ? formatSourceBadge(policyState.source) : null;
  const detachedSource = policyState
    ? formatSourceBadge(policyState.fieldSources.enableDetachedRuns)
    : null;
  const authSource = policyState
    ? formatSourceBadge(policyState.fieldSources.authorizationMode)
    : null;
  const isDefaultB = policyState?.policy.authorizationMode === "explicit_default_b";
  const capabilities = health?.capabilities ?? null;

  return (
    <section className="space-y-4" aria-label="运行与授权策略（持久化）">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-ui font-semibold text-ink">运行与授权策略（持久化）</h3>
          {overallSource ? (
            <Badge tone={overallSource.tone} size="xs">
              {overallSource.label}
            </Badge>
          ) : null}
        </div>
        <Button
          variant="ghost"
          size="xs"
          aria-label="刷新运行与授权策略"
          disabled={loading || savingField !== null}
          onClick={() => void loadState()}
        >
          <Icon name="refresh" size="sm" className={loading ? "animate-spin" : undefined} />
          刷新状态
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
            <div className="font-semibold">已完成原子降级回执</div>
            <p className="tabular-nums">
              已撤销活跃持续授权 {lastTransition.revokedGrantCount} 项、失效挂起确认{" "}
              {lastTransition.staledFiberCount} 项、中止在途批次 {lastTransition.abortedRunCount}{" "}
              项（权限纪元 #{lastTransition.authorityEpoch}）。
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label="关闭降级回执"
            onClick={() => setLastTransition(null)}
          >
            <Icon name="x" size="sm" />
          </Button>
        </div>
      ) : null}

      {loading && !policyState ? (
        <p className="text-caption text-ink-muted py-2">正在读取运行与授权策略…</p>
      ) : policyState ? (
        <div className="rounded-control bg-recessed px-4 py-1 divide-y divide-hairline">
          {/* Detached Runs Toggle */}
          <div className="py-3 space-y-2">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-caption font-semibold text-ink">离页后台续跑</span>
                  {detachedSource ? (
                    <Badge tone={detachedSource.tone} size="xs">
                      {detachedSource.label}
                    </Badge>
                  ) : null}
                  {policyState.policy.enableDetachedRuns && policyState.runtime.detachedStorageEnabled ? (
                    <Badge tone="success" size="xs" dot>
                      {policyState.runtime.outboxSchedulerRunning ? "后台队列运行中" : "后台存储就绪"}
                    </Badge>
                  ) : null}
                </div>
                <p className="text-micro text-ink-muted">
                  开启后，即使关闭或切换浏览器标签页，正在执行的任务也会继续在后台运行并将结果持久化到本机数据库，再次打开即可接续查看。
                </p>
              </div>
              <Switch
                ariaLabel="离页后台续跑"
                checked={policyState.policy.enableDetachedRuns}
                disabled={savingField !== null || policyState.lockedFields.enableDetachedRuns}
                onCheckedChange={handleDetachedToggle}
              />
            </div>

            {policyState.lockedFields.enableDetachedRuns ? (
              <div className="rounded-sm bg-confirm-surface px-3 py-2 flex items-start gap-2 text-micro text-confirm">
                <Icon name="lock" size="sm" className="shrink-0 mt-1" />
                <span>
                  离页后台续跑已由启动参数（CLI）或环境变量锁定，如需在界面切换请移除对应覆盖配置并重启守护进程。
                </span>
              </div>
            ) : null}
          </div>

          {/* Authorization Mode (Default B Standing Grants vs TrustCell) */}
          <div className="py-3 space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-caption font-semibold text-ink">持续托付模式</span>
                  <Badge tone={isDefaultB ? "success" : "neutral"} size="xs" dot={isDefaultB}>
                    {isDefaultB ? "Default B 已开启" : "单次确认（TrustCell）"}
                  </Badge>
                  {authSource ? (
                    <Badge tone={authSource.tone} size="xs">
                      {authSource.label}
                    </Badge>
                  ) : null}
                </div>
                <p className="text-micro text-ink-muted">
                  开启后支持按挂载目录授予持续或限时托付权限（可随时原子撤销），并持久化跨重启生效；关闭则退回单次/收敛确认模式（TrustCell）。
                </p>
              </div>
              <Switch
                ariaLabel="持续托付模式"
                checked={isDefaultB}
                disabled={savingField !== null || policyState.lockedFields.authorizationMode}
                onCheckedChange={handleAuthorizationModeToggle}
              />
            </div>

            {policyState.lockedFields.authorizationMode ? (
              <div className="rounded-sm bg-confirm-surface px-3 py-2 flex items-start gap-2 text-micro text-confirm">
                <Icon name="lock" size="sm" className="shrink-0 mt-1" />
                <span>
                  授权模式已由启动参数（CLI）或环境变量锁定，界面开关已禁用。请移除对应覆盖配置并重启守护进程后再变更。
                </span>
              </div>
            ) : null}

            {confirmDowngrade ? (
              <div
                role="alert"
                className="rounded-sm bg-confirm-surface p-3 space-y-3"
              >
                <div className="flex items-start gap-2 text-caption text-confirm">
                  <Icon name="alertTriangle" size="sm" className="shrink-0 mt-1" />
                  <p className="font-medium leading-snug">
                    降级为单次确认（TrustCell）将立即原子撤销全部活跃持续授权、失效临时租约并中止不合规在途批次
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="danger"
                    size="xs"
                    disabled={savingField !== null}
                    onClick={handleConfirmDowngrade}
                  >
                    {savingField === "auth" ? "正在降级撤销…" : "确认降级并撤销活跃授权"}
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
        </div>
      ) : !errorBanner ? (
        <p className="text-micro text-ink-muted">当前守护进程暂未返回运行策略信息。</p>
      ) : null}

      {/* Live /api/health Capabilities Strip */}
      <div className="rounded-control bg-recessed px-4 py-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Icon name="cpu" size="sm" className="text-ink-secondary" />
            <span className="text-caption font-medium text-ink">后台实时能力</span>
          </div>
          {health?.version ? (
            <span className="font-mono text-micro text-ink-muted tabular-nums">
              v{health.version}
            </span>
          ) : null}
        </div>

        {healthError ? (
          <p className="text-micro text-danger">{healthError}</p>
        ) : capabilities ? (
          <div className="flex flex-wrap items-center gap-2" aria-label="守护进程实时能力清单">
            {CAPABILITY_ITEMS.map((item) => {
              const enabled = capabilities[item.key] === true;
              return (
                <Badge
                  key={item.key}
                  size="xs"
                  tone={enabled ? "success" : "neutral"}
                  icon={enabled ? "check" : "minus"}
                  data-capability={item.key}
                  data-enabled={String(enabled)}
                  aria-label={`${item.label}：${enabled ? "已启用" : "未启用"}`}
                >
                  {item.label}
                </Badge>
              );
            })}
          </div>
        ) : loading ? (
          <p className="text-micro text-ink-muted">正在读取后台实时能力…</p>
        ) : (
          <p className="text-micro text-ink-muted">暂未获取到后台实时能力状态。</p>
        )}
      </div>
    </section>
  );
}
