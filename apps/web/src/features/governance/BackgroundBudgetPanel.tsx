import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Icon, Input, SegmentedControl, Select, Switch } from "@silan/ui";
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
  QuotaMeter,
  SettingsRow,
} from "@silan/ui/components";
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
    exemptMeteredRatioCapForSubscriptionOrLocal:
      data.policy.exemptMeteredRatioCapForSubscriptionOrLocal,
    dailyLimitText:
      data.policy.dailyReminderLimitUsd !== null && data.policy.dailyReminderLimitUsd !== undefined
        ? String(data.policy.dailyReminderLimitUsd)
        : "",
    monthlyLimitText:
      data.policy.monthlyReminderLimitUsd !== null &&
      data.policy.monthlyReminderLimitUsd !== undefined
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
 * D3③ Background Cognition Budget & Execution Governance Panel (Demo 06 Frame + QuotaMeter + SettingsRow).
 * 1:1 wired to GET/PATCH `/api/memory/background-budget`.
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
              : payload.action === "confirm_enable" ||
                  payload.action === "resume" ||
                  payload.action === "acknowledge_threshold"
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
    const dailyParsed = parseOptionalPositiveLimit(
      draft.dailyLimitText,
      "日度提醒上限",
      MAX_DAILY_LIMIT_USD,
    );
    if (!dailyParsed.ok) {
      setErrorMsg(dailyParsed.message);
      return;
    }
    const monthlyParsed = parseOptionalPositiveLimit(
      draft.monthlyLimitText,
      "月度提醒上限",
      MAX_MONTHLY_LIMIT_USD,
    );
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
        exemptMeteredRatioCapForSubscriptionOrLocal:
          draft.exemptMeteredRatioCapForSubscriptionOrLocal,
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

  const dailyPct =
    data && data.policy.dailyReminderLimitUsd && data.policy.dailyReminderLimitUsd > 0
      ? Math.min(100, Math.round((data.spend.dailySpentUsd / data.policy.dailyReminderLimitUsd) * 100))
      : 0;
  const monthlyPct =
    data && data.policy.monthlyReminderLimitUsd && data.policy.monthlyReminderLimitUsd > 0
      ? Math.min(
          100,
          Math.round((data.spend.monthlySpentUsd / data.policy.monthlyReminderLimitUsd) * 100),
        )
      : 0;

  return (
    <Frame aria-label="后台整理预算与执行策略" data-d3-budget-panel="">
      <FrameHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <div>
          <FrameTitle>自主认知预算与运行策略</FrameTitle>
          <FrameDescription>
            设定个人知识编译与空闲整理的提醒上限，到达阈值自动停下询问，绝不静默超支。
          </FrameDescription>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="soft" tone={statusMeta.tone} data-budget-status-badge="">
            {statusMeta.label}
          </Badge>
          {data?.policy.paused ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={saving}
              data-budget-resume-btn=""
              onClick={() =>
                void applyMutation({ action: "resume", paused: false }, "已恢复后台整理。")
              }
            >
              恢复整理
            </Button>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              disabled={saving || !data?.policy.enabled}
              data-budget-pause-btn=""
              onClick={() =>
                void applyMutation({ action: "pause", paused: true }, "已一键暂停后台整理。")
              }
            >
              一键暂停
            </Button>
          )}
        </div>
      </FrameHeader>

      {errorMsg ? (
        <FramePanel className="bg-danger-bg px-4 py-2.5">
          <div
            role="alert"
            data-budget-error=""
            className="flex items-center justify-between gap-3 text-xs text-danger-text"
          >
            <div className="flex items-center gap-2">
              <Icon name="alert-circle" size="xs" />
              <span>{errorMsg}</span>
            </div>
            <Button size="sm" variant="ghost" onClick={() => void loadBudget()}>
              重新读取
            </Button>
          </div>
        </FramePanel>
      ) : null}

      {data?.policy.promptState === "awaiting_threshold_decision" ? (
        <FramePanel className="bg-warning-bg px-4 py-2.5">
          <div role="status" className="flex flex-wrap items-center justify-between gap-2 text-xs text-warning-text">
            <div className="flex items-center gap-2">
              <Icon name="alert-triangle" size="xs" />
              <span>后台整理已触达你设置的提醒上限并自动暂停，确认后方可继续运行。</span>
            </div>
            <Button
              size="sm"
              variant="secondary"
              disabled={saving}
              onClick={() =>
                void applyMutation(
                  { action: "acknowledge_threshold", paused: false },
                  "已确认预算提醒并恢复后台整理。",
                )
              }
            >
              已知悉并继续
            </Button>
          </div>
        </FramePanel>
      ) : null}

      {loading && !data ? (
        <FramePanel className="p-4 text-xs text-muted-foreground">
          正在读取后台整理预算与用量…
        </FramePanel>
      ) : data ? (
        <>
          {/* Three-tier lightness QuotaMeter bars */}
          <FramePanel className="flex flex-col gap-4 p-4" data-budget-metrics="">
            <QuotaMeter
              label="今日自主整理用量"
              usedLabel={formatUsdAmount(data.spend.dailySpentUsd)}
              totalLabel={formatUsdAmount(data.policy.dailyReminderLimitUsd)}
              percent={dailyPct}
              segments={[
                {
                  id: "daily-used",
                  label: "今日已用",
                  percent: dailyPct,
                  valueLabel: formatUsdAmount(data.spend.dailySpentUsd),
                  tone: "primary",
                },
                {
                  id: "daily-rem",
                  label: "剩余缓冲",
                  percent: Math.max(0, 100 - dailyPct),
                  valueLabel: SCHEDULE_LABELS[data.policy.runSchedule],
                  tone: "neutral",
                },
              ]}
            />
            <div className="h-px bg-border-hairline" />
            <QuotaMeter
              label="本月累计认知预算"
              usedLabel={formatUsdAmount(data.spend.monthlySpentUsd)}
              totalLabel={formatUsdAmount(data.policy.monthlyReminderLimitUsd)}
              percent={monthlyPct}
              hint={`当前计费方式：${BILLING_SOURCE_OPTIONS.find((b) => b.value === data.policy.billingSource)?.label ?? "按量计费账号"} · 到达阈值自动停下询问。`}
            />
          </FramePanel>

          <FramePanel className="divide-y divide-border-hairline p-0">
            <div className="px-4">
              <SettingsRow
                title="启用后台整理与个人知识编译"
                description="在预算策略内自动提炼记忆、更新双向关联与整理今日随手记。"
                control={
                  <Switch
                    checked={draft.enabled}
                    onCheckedChange={(checked) => setDraft((prev) => ({ ...prev, enabled: checked }))}
                    aria-label="启用后台整理与个人知识编译"
                    data-budget-enabled-switch=""
                  />
                }
              />
            </div>

            <div className="px-4">
              <SettingsRow
                title="运行节奏"
                description="空闲自动整理仅在设备空闲且未达提醒阈值时低噪执行。"
                control={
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
                    <SegmentedControl.Item value="on_demand_only">按需手动</SegmentedControl.Item>
                    <SegmentedControl.Item value="idle_auto">空闲自动</SegmentedControl.Item>
                  </SegmentedControl>
                }
              />
            </div>

            <div className="px-4">
              <SettingsRow
                title="模型与助手执行策略"
                description="选择后台认知任务路由的本地或低成本模型方案。"
                control={
                  <div className="w-56">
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
                      <Select.Trigger
                        size="sm"
                        aria-label="模型与助手执行策略"
                        data-budget-route-select=""
                      >
                        <Select.Value />
                      </Select.Trigger>
                      <Select.Portal>
                        <Select.Content>
                          {ROUTE_MODE_OPTIONS.map((opt) => (
                            <Select.Item
                              key={opt.value}
                              value={opt.value}
                              description={opt.description}
                            >
                              {opt.label}
                            </Select.Item>
                          ))}
                        </Select.Content>
                      </Select.Portal>
                    </Select.Root>
                  </div>
                }
              />
            </div>

            <div className="px-4">
              <SettingsRow
                title="日度 / 月度提醒上限（美元）"
                description="留空表示不设限；月度上限不能低于日度上限。"
                control={
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="w-28">
                      <Input
                        id="w3a-budget-daily"
                        size="sm"
                        type="number"
                        step="0.01"
                        min="0.01"
                        max={String(MAX_DAILY_LIMIT_USD)}
                        value={draft.dailyLimitText}
                        onValueChange={(val) =>
                          setDraft((prev) => ({ ...prev, dailyLimitText: val }))
                        }
                        placeholder="日限 1.50"
                        aria-label="日度提醒上限（美元，留空不设限）"
                        data-budget-daily-input=""
                      />
                    </div>
                    <span className="text-xs text-muted-foreground">/</span>
                    <div className="w-28">
                      <Input
                        id="w3a-budget-monthly"
                        size="sm"
                        type="number"
                        step="0.5"
                        min="0.01"
                        max={String(MAX_MONTHLY_LIMIT_USD)}
                        value={draft.monthlyLimitText}
                        onValueChange={(val) =>
                          setDraft((prev) => ({ ...prev, monthlyLimitText: val }))
                        }
                        placeholder="月限 15.00"
                        aria-label="月度提醒上限（美元，留空不设限）"
                        data-budget-monthly-input=""
                      />
                    </div>
                  </div>
                }
              />
            </div>

            <div className="px-4">
              <SettingsRow
                title="账号计费方式"
                description="区分按量 API 计费、固定订阅或本机离线模型。"
                control={
                  <div className="w-56">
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
                            <Select.Item
                              key={opt.value}
                              value={opt.value}
                              description={opt.description}
                            >
                              {opt.label}
                            </Select.Item>
                          ))}
                        </Select.Content>
                      </Select.Portal>
                    </Select.Root>
                  </div>
                }
              />
            </div>

            <div className="px-4">
              <SettingsRow
                title="订阅套餐或本机模型免受按量比例限制"
                description="按量计费账号始终严格执行提醒上限。"
                control={
                  <Switch
                    checked={draft.exemptMeteredRatioCapForSubscriptionOrLocal}
                    onCheckedChange={(checked) =>
                      setDraft((prev) => ({
                        ...prev,
                        exemptMeteredRatioCapForSubscriptionOrLocal: checked,
                      }))
                    }
                    aria-label="订阅套餐或本机模型免受按量比例限制"
                  />
                }
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/25 px-4 py-3">
              <span className="text-xs text-muted-foreground">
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
          </FramePanel>
        </>
      ) : null}
    </Frame>
  );
}
