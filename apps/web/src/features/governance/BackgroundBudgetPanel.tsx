import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Icon, Input, SegmentedControl, Select, Switch } from "@silan/ui";
import { describeDaemonError } from "../../transport/live-actions.ts";
import type { SilanW3aClient } from "../../transport/w3a-client.ts";
import type {
  BackgroundBudgetResponseView,
  BackgroundCognitionBillingSource,
  BackgroundCognitionRouteMode,
  UpdateBackgroundBudgetInput,
} from "../../transport/w3a-types.ts";
import type { ConnectionMode } from "../../workbench/types.ts";
import {
  BILLING_SOURCE_OPTIONS,
  ROUTE_MODE_OPTIONS,
  SCHEDULE_LABELS,
  createDemoGovernanceBundle,
  formatPromptStateLabel,
  formatUsdAmount,
} from "./governance-helpers.ts";

export interface BackgroundBudgetPanelProps {
  readonly connectionMode: ConnectionMode;
  readonly client: SilanW3aClient;
  readonly onNotify: (message: string) => void;
}

interface BudgetDraftState {
  enabled: boolean;
  runSchedule: "idle_auto" | "on_demand_only";
  routeMode: BackgroundCognitionRouteMode;
  billingSource: BackgroundCognitionBillingSource;
  exemptMeteredRatioCapForSubscriptionOrLocal: boolean;
  dailyLimitText: string;
  monthlyLimitText: string;
}

function draftFromBudget(data: BackgroundBudgetResponseView): BudgetDraftState {
  return {
    enabled: data.policy.enabled,
    runSchedule: data.policy.runSchedule,
    routeMode: data.policy.routeMode,
    billingSource: data.policy.billingSource,
    exemptMeteredRatioCapForSubscriptionOrLocal: data.policy.exemptMeteredRatioCapForSubscriptionOrLocal,
    dailyLimitText:
      data.policy.dailyReminderLimitUsd !== null && data.policy.dailyReminderLimitUsd !== undefined
        ? String(data.policy.dailyReminderLimitUsd)
        : "",
    monthlyLimitText:
      data.policy.monthlyReminderLimitUsd !== null && data.policy.monthlyReminderLimitUsd !== undefined
        ? String(data.policy.monthlyReminderLimitUsd)
        : "",
  };
}

const MAX_DAILY_LIMIT_USD = 10_000;
const MAX_MONTHLY_LIMIT_USD = 100_000;

function parseOptionalPositiveLimit(
  raw: string,
  label: string,
  maxUsd: number,
): { ok: true; value: number | null } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return { ok: false, message: `${label}必须为有效数字，或留空表示不设限。` };
  }
  const rounded = Math.round(parsed * 100) / 100;
  if (rounded <= 0) {
    return { ok: false, message: `${label}必须大于 0（至少 $0.01），或留空表示不设限。` };
  }
  if (rounded > maxUsd) {
    return { ok: false, message: `${label}不能超过 $${maxUsd.toLocaleString("en-US")}。` };
  }
  return { ok: true, value: rounded };
}

/**
 * D3③ Background Cognition Budget & Execution Governance Panel.
 * 1:1 wired to GET/PATCH `/api/memory/background-budget`.
 * Note: Budget limits & usage are intentionally disclosed ONLY inside this governance panel and Settings.
 */
export function BackgroundBudgetPanel({
  connectionMode,
  client,
  onNotify,
}: BackgroundBudgetPanelProps) {
  const isLive = connectionMode === "live";
  const [loading, setLoading] = useState(isLive);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [data, setData] = useState<BackgroundBudgetResponseView | null>(() =>
    isLive ? null : createDemoGovernanceBundle().budget,
  );
  const [draft, setDraft] = useState<BudgetDraftState>(() =>
    draftFromBudget(createDemoGovernanceBundle().budget),
  );

  const loadBudget = useCallback(async () => {
    if (!isLive) {
      const demo = createDemoGovernanceBundle().budget;
      setData(demo);
      setDraft(draftFromBudget(demo));
      setErrorMsg(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await client.getBackgroundBudget();
      setData(res);
      setDraft(draftFromBudget(res));
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "读取后台整理预算策略失败"));
    } finally {
      setLoading(false);
    }
  }, [client, isLive]);

  useEffect(() => {
    void loadBudget();
  }, [loadBudget]);

  const applyMutation = async (payload: UpdateBackgroundBudgetInput, successToast: string) => {
    setSaving(true);
    setErrorMsg(null);
    try {
      if (!isLive) {
        setData((prev) => {
          const base = prev ?? createDemoGovernanceBundle().budget;
          const nextPaused =
            payload.action === "pause"
              ? true
              : payload.action === "resume" || payload.action === "confirm_enable"
                ? false
                : payload.paused ?? base.policy.paused;
          const nextEnabled =
            payload.action === "confirm_enable" ? true : payload.enabled ?? base.policy.enabled;
          const nextPromptState =
            payload.action === "pause"
              ? "paused_by_user"
              : payload.action === "confirm_enable" || payload.action === "resume" || payload.action === "acknowledge_threshold"
                ? "confirmed_active"
                : base.policy.promptState;
          const updated: BackgroundBudgetResponseView = {
            ...base,
            customized: true,
            policy: {
              ...base.policy,
              enabled: nextEnabled,
              paused: nextPaused,
              runSchedule: payload.runSchedule ?? base.policy.runSchedule,
              routeMode: payload.routeMode ?? base.policy.routeMode,
              billingSource: payload.billingSource ?? base.policy.billingSource,
              dailyReminderLimitUsd:
                payload.dailyReminderLimitUsd !== undefined
                  ? payload.dailyReminderLimitUsd
                  : base.policy.dailyReminderLimitUsd,
              monthlyReminderLimitUsd:
                payload.monthlyReminderLimitUsd !== undefined
                  ? payload.monthlyReminderLimitUsd
                  : base.policy.monthlyReminderLimitUsd,
              exemptMeteredRatioCapForSubscriptionOrLocal:
                payload.exemptMeteredRatioCapForSubscriptionOrLocal ??
                base.policy.exemptMeteredRatioCapForSubscriptionOrLocal,
              promptState: nextPromptState,
            },
          };
          setDraft(draftFromBudget(updated));
          return updated;
        });
        onNotify(successToast);
        return;
      }

      const updated = await client.updateBackgroundBudget(payload);
      setData(updated);
      setDraft(draftFromBudget(updated));
      onNotify(successToast);
    } catch (err) {
      const msg = describeDaemonError(err, "保存后台整理预算策略失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleSavePolicy = async () => {
    const dailyParsed = parseOptionalPositiveLimit(draft.dailyLimitText, "日度提醒上限", MAX_DAILY_LIMIT_USD);
    if (!dailyParsed.ok) {
      setErrorMsg(dailyParsed.message);
      return;
    }
    const monthlyParsed = parseOptionalPositiveLimit(draft.monthlyLimitText, "月度提醒上限", MAX_MONTHLY_LIMIT_USD);
    if (!monthlyParsed.ok) {
      setErrorMsg(monthlyParsed.message);
      return;
    }
    if (
      dailyParsed.value !== null &&
      monthlyParsed.value !== null &&
      monthlyParsed.value < dailyParsed.value
    ) {
      setErrorMsg("月度提醒上限不能低于日度提醒上限，请调整后再保存。");
      return;
    }

    const activating =
      draft.enabled &&
      (!data?.policy.enabled ||
        data.policy.promptState === "unprompted" ||
        data.policy.promptState === "awaiting_first_enable");
    await applyMutation(
      {
        enabled: draft.enabled,
        paused: activating ? false : data?.policy.paused ?? false,
        runSchedule: draft.runSchedule,
        routeMode: draft.routeMode,
        billingSource: draft.billingSource,
        dailyReminderLimitUsd: dailyParsed.value,
        monthlyReminderLimitUsd: monthlyParsed.value,
        exemptMeteredRatioCapForSubscriptionOrLocal: draft.exemptMeteredRatioCapForSubscriptionOrLocal,
        action: activating ? "confirm_enable" : "update",
      },
      "后台整理预算与执行策略已保存。",
    );
  };

  const statusMeta = data
    ? data.policy.paused
      ? formatPromptStateLabel(
          data.policy.promptState === "awaiting_threshold_decision"
            ? "awaiting_threshold_decision"
            : "paused_by_user",
        )
      : data.policy.enabled
        ? formatPromptStateLabel(data.policy.promptState)
        : { label: "未开启", tone: "neutral" as const }
    : { label: "读取中", tone: "neutral" as const };

  return (
    <section
      className="wb-section-card"
      aria-label="后台整理预算与执行策略"
      data-d3-budget-panel=""
    >
      <div className="w3a-row">
        <div>
          <h2 className="w3a-card-title">后台整理预算与执行策略</h2>
          <p className="w3a-card-sub">
            由你自主设定个人知识编译与空闲整理的提醒上限和运行方式，到达阈值自动停下询问，绝不静默超支。
          </p>
        </div>
        <div className="w3a-page-actions">
          <Badge variant="soft" tone={statusMeta.tone} data-budget-status-badge="">
            {statusMeta.label}
          </Badge>
          {data?.policy.paused ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={saving}
              data-budget-resume-btn=""
              onClick={() => void applyMutation({ action: "resume", paused: false }, "已恢复后台整理。")}
            >
              恢复整理
            </Button>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              disabled={saving || !data?.policy.enabled}
              data-budget-pause-btn=""
              onClick={() => void applyMutation({ action: "pause", paused: true }, "已一键暂停后台整理。")}
            >
              一键暂停
            </Button>
          )}
        </div>
      </div>

      {errorMsg ? (
        <div className="w3a-banner w3a-banner-danger" role="alert" data-budget-error="">
          <div className="w3a-banner-left">
            <Icon name="alert-circle" size="xs" />
            <span>{errorMsg}</span>
          </div>
          <Button size="sm" variant="ghost" onClick={() => void loadBudget()}>
            重新读取
          </Button>
        </div>
      ) : null}

      {data?.policy.promptState === "awaiting_threshold_decision" ? (
        <div className="w3a-banner w3a-banner-warn" role="status">
          <div className="w3a-banner-left">
            <Icon name="alert-triangle" size="xs" />
            <span>后台整理已触达你设置的提醒上限并自动暂停，确认后方可继续运行。</span>
          </div>
          <Button
            size="sm"
            variant="secondary"
            disabled={saving}
            onClick={() =>
              void applyMutation({ action: "acknowledge_threshold", paused: false }, "已确认预算提醒并恢复后台整理。")
            }
          >
            已知悉并继续
          </Button>
        </div>
      ) : null}

      {loading && !data ? (
        <p className="w3a-muted">正在读取后台整理预算与用量…</p>
      ) : data ? (
        <>
          <div className="w3a-grid-3" data-budget-metrics="">
            <div className="w3a-metric-box">
              <span className="w3a-metric-label">今日后台用量 / 日提醒上限</span>
              <span className="w3a-metric-val">
                {formatUsdAmount(data.spend.dailySpentUsd)} / {formatUsdAmount(data.policy.dailyReminderLimitUsd)}
              </span>
            </div>
            <div className="w3a-metric-box">
              <span className="w3a-metric-label">本月后台用量 / 月提醒上限</span>
              <span className="w3a-metric-val">
                {formatUsdAmount(data.spend.monthlySpentUsd)} / {formatUsdAmount(data.policy.monthlyReminderLimitUsd)}
              </span>
            </div>
            <div className="w3a-metric-box">
              <span className="w3a-metric-label">当前执行节奏与计费方式</span>
              <span className="w3a-metric-val">
                {SCHEDULE_LABELS[data.policy.runSchedule]}
              </span>
              <span className="w3a-muted">
                {BILLING_SOURCE_OPTIONS.find((b) => b.value === data.policy.billingSource)?.label ?? "按量计费账号"}
              </span>
            </div>
          </div>

          <div className="w3a-divider" />

          <div className="w3a-stack">
            <Switch
              checked={draft.enabled}
              onCheckedChange={(checked) => setDraft((prev) => ({ ...prev, enabled: checked }))}
              label="启用后台整理与个人知识编译"
              description="开启后，Silan 可在你的预算与执行策略内提炼记忆、更新反向链接与整理随手记。"
              data-budget-enabled-switch=""
            />

            <div className="w3a-field-grid">
              <div className="w3a-field-col">
                <span className="w3a-field-label">运行方式</span>
                <SegmentedControl
                  size="sm"
                  value={draft.runSchedule}
                  onValueChange={(val) =>
                    setDraft((prev) => ({
                      ...prev,
                      runSchedule: val === "idle_auto" ? "idle_auto" : "on_demand_only",
                    }))
                  }
                  aria-label="后台整理运行方式"
                >
                  <SegmentedControl.Item value="on_demand_only">按需手动运行</SegmentedControl.Item>
                  <SegmentedControl.Item value="idle_auto">空闲自动整理</SegmentedControl.Item>
                </SegmentedControl>
              </div>

              <div className="w3a-field-col">
                <span className="w3a-field-label">模型与助手执行策略</span>
                <Select.Root
                  value={draft.routeMode}
                  onValueChange={(val) =>
                    setDraft((prev) => ({
                      ...prev,
                      routeMode: val as BackgroundCognitionRouteMode,
                    }))
                  }
                  items={ROUTE_MODE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
                >
                  <Select.Trigger size="sm" aria-label="模型与助手执行策略" data-budget-route-select="">
                    <Select.Value />
                  </Select.Trigger>
                  <Select.Portal>
                    <Select.Content>
                      {ROUTE_MODE_OPTIONS.map((opt) => (
                        <Select.Item key={opt.value} value={opt.value} description={opt.description}>
                          {opt.label}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select.Portal>
                </Select.Root>
              </div>

              <div className="w3a-field-col">
                <label className="w3a-field-label" htmlFor="w3a-budget-daily">
                  日度提醒上限（美元，留空不设限）
                </label>
                <Input
                  id="w3a-budget-daily"
                  size="sm"
                  type="number"
                  step="0.01"
                  min="0.01"
                  max={String(MAX_DAILY_LIMIT_USD)}
                  value={draft.dailyLimitText}
                  onValueChange={(val) => setDraft((prev) => ({ ...prev, dailyLimitText: val }))}
                  placeholder="例如 1.50"
                  data-budget-daily-input=""
                />
              </div>

              <div className="w3a-field-col">
                <label className="w3a-field-label" htmlFor="w3a-budget-monthly">
                  月度提醒上限（美元，留空不设限）
                </label>
                <Input
                  id="w3a-budget-monthly"
                  size="sm"
                  type="number"
                  step="0.5"
                  min="0.01"
                  max={String(MAX_MONTHLY_LIMIT_USD)}
                  value={draft.monthlyLimitText}
                  onValueChange={(val) => setDraft((prev) => ({ ...prev, monthlyLimitText: val }))}
                  placeholder="例如 15.00"
                  data-budget-monthly-input=""
                />
              </div>

              <div className="w3a-field-col">
                <span className="w3a-field-label">账号计费方式</span>
                <Select.Root
                  value={draft.billingSource}
                  onValueChange={(val) =>
                    setDraft((prev) => ({
                      ...prev,
                      billingSource: val as BackgroundCognitionBillingSource,
                    }))
                  }
                  items={BILLING_SOURCE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
                >
                  <Select.Trigger size="sm" aria-label="账号计费方式">
                    <Select.Value />
                  </Select.Trigger>
                  <Select.Portal>
                    <Select.Content>
                      {BILLING_SOURCE_OPTIONS.map((opt) => (
                        <Select.Item key={opt.value} value={opt.value} description={opt.description}>
                          {opt.label}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select.Portal>
                </Select.Root>
              </div>
            </div>

            <Switch
              checked={draft.exemptMeteredRatioCapForSubscriptionOrLocal}
              onCheckedChange={(checked) =>
                setDraft((prev) => ({ ...prev, exemptMeteredRatioCapForSubscriptionOrLocal: checked }))
              }
              label="订阅套餐或本机离线模型免受按量比例限制"
              description="仅当使用已购订阅额度或本机模型时生效；按量计费账号始终严格执行提醒上限。"
            />

            <div className="w3a-row">
              <span className="w3a-muted">
                {data.customized ? "当前运行为你自定义的预算策略" : "当前为系统默认保底策略"}
              </span>
              <Button
                size="sm"
                variant="primary"
                loading={saving}
                data-budget-save-btn=""
                onClick={() => void handleSavePolicy()}
              >
                保存预算策略
              </Button>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}
