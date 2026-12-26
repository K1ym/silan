import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Dialog, Icon, Input } from "@silan/ui";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import { DaemonApiError } from "../../transport/types.ts";
import { createW3bClient, type SilanW3bClient, type W3bShredded410Handler } from "../../transport/w3b-client.ts";
import type {
  PaymentApprovalRequestView,
  PaymentBudgetSnapshotView,
} from "../../transport/w3b-types.ts";
import type { ConnectionMode } from "../../workbench/types.ts";
import { createDemoPaymentBundle } from "./connectors-backup-helpers.ts";

export interface PaymentApprovalPanelProps {
  readonly connectionMode: ConnectionMode;
  readonly daemonClient?: SilanDaemonClient;
  readonly w3bClient?: SilanW3bClient;
  readonly onShredded410?: W3bShredded410Handler;
  readonly activeSpaceId: string;
  readonly activeSpaceName: string;
  readonly onNotify: (message: string) => void;
}

/**
 * Payment 2PC Human Secondary Confirmation & Spending Limits Panel:
 * 1:1 wired to BE-W3 `/api/connectors/payments`, `/api/connectors/payments/propose`,
 * and `/api/connectors/payments/:id/resolve`.
 *
 * - Strictly enforces human explicit confirmation: never pre-authorizes auto-debit.
 * - Rejection guarantees 0 external dispatch and 0 debit.
 * - Single focus Silan Cerulean primary CTA, zero traffic-light pill clutter.
 */
export function PaymentApprovalPanel({
  connectionMode,
  daemonClient,
  w3bClient: injectedW3bClient,
  onShredded410,
  activeSpaceId,
  activeSpaceName,
  onNotify,
}: PaymentApprovalPanelProps) {
  const isLive = connectionMode === "live";
  const onShredded410Ref = useRef(onShredded410);
  onShredded410Ref.current = onShredded410;
  const w3bClient = useMemo(
    () =>
      injectedW3bClient ??
      createW3bClient(daemonClient!, {
        onShredded410: (s, h) => onShredded410Ref.current?.(s, h),
      }),
    [daemonClient, injectedW3bClient],
  );
  const [payments, setPayments] = useState<readonly PaymentApprovalRequestView[]>(() =>
    isLive ? [] : createDemoPaymentBundle(activeSpaceId || "sp_travel_kyoto").payments,
  );
  const [budget, setBudget] = useState<PaymentBudgetSnapshotView | null>(() =>
    isLive ? null : createDemoPaymentBundle(activeSpaceId || "sp_travel_kyoto").budget,
  );
  const [loading, setLoading] = useState(isLive);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [receiptBanner, setReceiptBanner] = useState<string | null>(null);

  const [proposeOpen, setProposeOpen] = useState(false);
  const [proposeKind, setProposeKind] = useState<"payment" | "budget_increase">("payment");
  const [recipientDraft, setRecipientDraft] = useState(() => (isLive ? "" : "示例合作方服务"));
  const [amountDraft, setAmountDraft] = useState(() => (isLive ? "" : "15"));
  const [memoDraft, setMemoDraft] = useState(() => (isLive ? "" : "日常配送与杂项费用"));
  const [dailyCapDraft, setDailyCapDraft] = useState(() => (isLive ? "" : "80"));
  const [monthlyCapDraft, setMonthlyCapDraft] = useState(() => (isLive ? "" : "1800"));
  const [submitting, setSubmitting] = useState(false);

  const syncBudgetErrorPayload = (err: unknown) => {
    if (!(err instanceof DaemonApiError) || err.status !== 402) return;
    if (!err.body || typeof err.body !== "object" || Array.isArray(err.body)) return;
    const body = err.body as {
      readonly budget?: PaymentBudgetSnapshotView;
      readonly request?: PaymentApprovalRequestView;
    };
    if (body.budget && typeof body.budget.globalDailyLimitUsd === "number") {
      setBudget(body.budget);
    }
    if (body.request && typeof body.request.id === "string") {
      const updatedReq = body.request;
      setPayments((prev) => prev.map((item) => (item.id === updatedReq.id ? updatedReq : item)));
    }
  };

  const loadPayments = useCallback(async () => {
    if (!isLive) {
      const demo = createDemoPaymentBundle(activeSpaceId || "sp_travel_kyoto");
      setPayments(demo.payments);
      setBudget(demo.budget);
      setErrorMsg(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await w3bClient.listPayments({ spaceId: activeSpaceId || undefined, limit: 30 });
      setPayments(res.payments);
      setBudget(res.budget);
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "读取付款待确认与限额信息失败"));
    } finally {
      setLoading(false);
    }
  }, [activeSpaceId, isLive, w3bClient]);

  useEffect(() => {
    void loadPayments();
  }, [loadPayments]);

  const handleResolve = async (req: PaymentApprovalRequestView, decision: "approve" | "reject") => {
    if (busyId) return;
    setBusyId(req.id);
    setErrorMsg(null);
    try {
      if (!isLive) {
        const now = Date.now();
        setPayments((prev) =>
          prev.map((item) =>
            item.id === req.id
              ? {
                  ...item,
                  status: decision === "approve" ? "settled" : "rejected",
                  resolvedBy: "human:local",
                  settlementTxId: decision === "approve" ? `sim_demo_${now.toString(36)}` : null,
                  settledAtMs: decision === "approve" ? now : null,
                  updatedAtMs: now,
                }
              : item,
          ),
        );
        if (decision === "approve" && budget) {
          if (req.actionKind === "budget_increase") {
            const nextDaily = req.targetDailyLimitUsd ?? req.amountUsd;
            const nextMonthly = req.targetMonthlyLimitUsd ?? budget.globalMonthlyLimitUsd;
            setBudget({
              ...budget,
              globalDailyLimitUsd: nextDaily,
              globalMonthlyLimitUsd: nextMonthly,
              globalRemainingDailyUsd: Math.max(0, nextDaily - budget.globalDailySpentUsd),
              globalRemainingMonthlyUsd: Math.max(0, nextMonthly - budget.globalMonthlySpentUsd),
            });
          } else {
            const nextSpent = Number((budget.globalDailySpentUsd + req.amountUsd).toFixed(2));
            setBudget({
              ...budget,
              globalDailySpentUsd: nextSpent,
              globalRemainingDailyUsd: Math.max(0, Number((budget.globalDailyLimitUsd - nextSpent).toFixed(2))),
            });
          }
        }
        const msg =
          decision === "reject"
            ? `已拒绝「${req.recipientOrTarget}」（${req.amountDisplay}）：零外发、零扣款。`
            : `已人工确认并完成「${req.recipientOrTarget}」（${req.amountDisplay}）。`;
        setReceiptBanner(msg);
        onNotify(msg);
        return;
      }

      const res = await w3bClient.resolvePayment(
        req.id,
        { decision },
        undefined,
        { spaceId: req.spaceId },
      );
      setPayments((prev) => prev.map((item) => (item.id === res.request.id ? res.request : item)));
      if (res.budget) setBudget(res.budget);
      const msg =
        decision === "reject"
          ? `已拒绝「${res.request.recipientOrTarget}」：零外发、零扣款，待确认锁已释放。`
          : `已人工确认「${res.request.recipientOrTarget}」（${res.request.amountDisplay}）。`;
      setReceiptBanner(msg);
      onNotify(msg);
    } catch (err) {
      syncBudgetErrorPayload(err);
      const msg = describeDaemonError(err, decision === "approve" ? "确认付款失败" : "拒绝付款失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setBusyId(null);
    }
  };

  const handlePropose = async () => {
    if (submitting) return;
    if (isLive && !activeSpaceId) {
      setErrorMsg("请先选择一个有效空间后再发起付款或限额提案。");
      return;
    }
    const targetSpaceId = activeSpaceId || "sp_travel_kyoto";
    if (proposeKind === "payment" && !recipientDraft.trim()) {
      setErrorMsg("请填写收款方名称。");
      return;
    }
    const parsedAmount = Number(proposeKind === "budget_increase" ? dailyCapDraft : amountDraft);
    const parsedMonthly = Number(monthlyCapDraft);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setErrorMsg("请输入大于 0 的有效金额。");
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const payload =
        proposeKind === "budget_increase"
          ? {
              spaceId: targetSpaceId,
              actionKind: "budget_increase" as const,
              recipientOrTarget: `${activeSpaceName} · 付款限额调整`,
              amountUsd: parsedAmount,
              currency: "USD",
              amountDisplay: `单日限额 $${parsedAmount} / 月限额 $${Number.isFinite(parsedMonthly) && parsedMonthly > 0 ? parsedMonthly : parsedAmount * 30}`,
              recurrence: "none" as const,
              memo: "由你发起的付款限额调整提案，确认后生效",
              budgetScope: "space" as const,
              targetDailyLimitUsd: parsedAmount,
              targetMonthlyLimitUsd:
                Number.isFinite(parsedMonthly) && parsedMonthly > 0 ? parsedMonthly : parsedAmount * 30,
            }
          : {
              spaceId: targetSpaceId,
              actionKind: "payment" as const,
              recipientOrTarget: recipientDraft.trim() || "收款方",
              amountUsd: parsedAmount,
              currency: "USD",
              amountDisplay: `$${parsedAmount.toFixed(2)}`,
              recurrence: "one_time" as const,
              memo: memoDraft.trim(),
              budgetScope: "space" as const,
            };

      if (!isLive) {
        const now = Date.now();
        const mockReq: PaymentApprovalRequestView = {
          id: `pay_demo_${now}`,
          spaceId: targetSpaceId,
          compartmentId: "cmp_flower_shop",
          actionKind: payload.actionKind,
          recipientOrTarget: payload.recipientOrTarget,
          amountUsd: payload.amountUsd,
          currency: payload.currency,
          amountDisplay: payload.amountDisplay,
          recurrence: payload.recurrence,
          memo: payload.memo,
          budgetScope: payload.budgetScope,
          targetDailyLimitUsd: payload.actionKind === "budget_increase" ? payload.targetDailyLimitUsd : null,
          targetMonthlyLimitUsd: payload.actionKind === "budget_increase" ? payload.targetMonthlyLimitUsd : null,
          approvalHorizon: {
            kind: "irreversible_immediate",
            actionKind: payload.actionKind,
            revocable: false,
            recipientOrTarget: payload.recipientOrTarget,
            amountDisplay: payload.amountDisplay,
            recurrence: payload.recurrence,
          },
          tier: "irreversible_immediate",
          status: "prepared",
          kernelEffectId: `eff_pay_${now}`,
          authorityEpoch: 1,
          proposalSha256: "d".repeat(64),
          proposedBy: "human:local",
          resolvedBy: null,
          resolutionNote: null,
          settlementTxId: null,
          createdAtMs: now,
          updatedAtMs: now,
          settledAtMs: null,
        };
        setPayments((prev) => [mockReq, ...prev]);
        setProposeOpen(false);
        onNotify("已生成待确认付款提案，请由你本人核对后决定确认或拒绝。");
        return;
      }

      const res = await w3bClient.proposePayment(payload);
      setPayments((prev) => [res.request, ...prev]);
      setBudget(res.budget);
      setProposeOpen(false);
      onNotify("已生成待确认提案，未确认前不会发生任何扣款。");
    } catch (err) {
      syncBudgetErrorPayload(err);
      const msg = describeDaemonError(err, "发起付款或限额提案失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const dailyPct =
    budget && budget.globalDailyLimitUsd > 0
      ? Math.min(100, Math.round((budget.globalDailySpentUsd / budget.globalDailyLimitUsd) * 100))
      : 0;
  const pendingPayments = payments.filter((p) => p.status === "prepared");
  const historyPayments = payments.filter((p) => p.status !== "prepared");

  return (
    <section
      className="wb-section-card"
      aria-label="付款二次确认与消费限额"
      data-payment-approval-panel=""
    >
      <div className="w3a-row">
        <div>
          <h2 className="w3a-card-title">付款确认与消费限额</h2>
          <p className="w3a-card-sub">
            每笔付款、订阅或限额调整均需你本人逐次确认；绝不预授权自动扣款。
          </p>
        </div>
        <div className="w3b-action-group">
          <Button
            size="sm"
            variant="secondary"
            data-payment-propose-open=""
            onClick={() => {
              setProposeKind("payment");
              if (isLive) {
                setRecipientDraft("");
                setAmountDraft("");
                setMemoDraft("");
              }
              setProposeOpen(true);
            }}
          >
            发起待确认单
          </Button>
          <Button
            size="sm"
            variant="ghost"
            data-payment-budget-open=""
            onClick={() => {
              setProposeKind("budget_increase");
              if (isLive) {
                setDailyCapDraft(budget ? String(budget.spaceDailyLimitUsd ?? budget.globalDailyLimitUsd) : "");
                setMonthlyCapDraft(budget ? String(budget.spaceMonthlyLimitUsd ?? budget.globalMonthlyLimitUsd) : "");
              }
              setProposeOpen(true);
            }}
          >
            调整限额
          </Button>
        </div>
      </div>

      <div className="w3b-boundary-note" data-payment-boundary-note="">
        <Icon name="shield-check" size="xs" />
        <span>
          安全边界：绝不预授权或静默自动扣款。拒绝后确认 0 外发、0 扣款，并立即释放本次付款请求。
        </span>
      </div>

      {errorMsg ? (
        <div className="w3a-banner w3a-banner-danger" role="alert" data-payment-error="">
          <div className="w3a-banner-left">
            <Icon name="alert-circle" size="xs" />
            <span>{errorMsg}</span>
          </div>
        </div>
      ) : null}

      {receiptBanner ? (
        <div className="w3a-banner w3a-banner-success" role="status" data-payment-receipt="">
          <div className="w3a-banner-left">
            <Icon name="check-circle" size="xs" />
            <span>{receiptBanner}</span>
          </div>
        </div>
      ) : null}

      {/* Budget Cap Overview */}
      {budget ? (
        <div className="w3b-subcard" data-payment-budget-card="">
          <div className="w3a-row">
            <span className="w3a-card-title">当前付款安全限额</span>
            <span className="w3a-muted w3a-tabular">
              今日剩余 ${budget.effectiveRemainingUsd.toFixed(2)}
            </span>
          </div>
          <div className="w3b-meter-bar" aria-hidden="true">
            <div className="w3b-meter-fill" style={{ width: `${dailyPct}%` }} />
          </div>
          <div className="w3b-kv-list">
            <div className="w3b-kv-row">
              <span className="w3b-kv-key">单日总限额</span>
              <span className="w3b-kv-val">
                已用 ${budget.globalDailySpentUsd.toFixed(2)} / ${budget.globalDailyLimitUsd.toFixed(2)}
              </span>
            </div>
            <div className="w3b-kv-row">
              <span className="w3b-kv-key">月度总限额</span>
              <span className="w3b-kv-val">
                已用 ${budget.globalMonthlySpentUsd.toFixed(2)} / ${budget.globalMonthlyLimitUsd.toFixed(2)}
              </span>
            </div>
            {budget.spaceDailyLimitUsd !== null ? (
              <div className="w3b-kv-row">
                <span className="w3b-kv-key">本空间日限额</span>
                <span className="w3b-kv-val">
                  已用 ${budget.spaceDailySpentUsd.toFixed(2)} / ${budget.spaceDailyLimitUsd.toFixed(2)}
                </span>
              </div>
            ) : null}
            {budget.spaceMonthlyLimitUsd !== null ? (
              <div className="w3b-kv-row">
                <span className="w3b-kv-key">本空间月限额</span>
                <span className="w3b-kv-val">
                  已用 ${budget.spaceMonthlySpentUsd.toFixed(2)} / ${budget.spaceMonthlyLimitUsd.toFixed(2)}
                </span>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Pending Human Confirmations */}
      {loading && payments.length === 0 ? (
        <div className="w3a-empty-box">正在读取待确认付款清单…</div>
      ) : pendingPayments.length === 0 ? (
        <div className="w3a-empty-box" data-payment-empty="">
          <span>当前没有等待你确认的付款或限额请求。</span>
        </div>
      ) : (
        <div className="w3b-panel-stack">
          {pendingPayments.map((req) => (
            <article key={req.id} className="w3b-elevated-card" data-payment-card={req.id}>
              <div className="w3a-row">
                <span className="w3a-card-title">{req.recipientOrTarget}</span>
                <Badge variant="outline">
                  {req.actionKind === "budget_increase"
                    ? "限额调整 · 待确认"
                    : req.recurrence === "recurring"
                      ? "周期订阅 · 待确认"
                      : "单次付款 · 待确认"}
                </Badge>
              </div>

              <div className="w3b-amount-hero">{req.amountDisplay}</div>
              {req.memo ? <p className="w3a-muted">{req.memo}</p> : null}

              <div className="w3b-action-bar">
                <span className="w3a-muted">需要你本人明确确认后才会执行</span>
                <div className="w3b-action-group">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busyId !== null}
                    data-payment-reject-btn={req.id}
                    onClick={() => void handleResolve(req, "reject")}
                  >
                    拒绝（0 扣款）
                  </Button>
                  <Button
                    size="sm"
                    variant="accent"
                    loading={busyId === req.id}
                    disabled={busyId !== null && busyId !== req.id}
                    data-payment-approve-btn={req.id}
                    onClick={() => void handleResolve(req, "approve")}
                  >
                    {req.actionKind === "budget_increase" ? "确认调整限额" : "本人确认付款"}
                  </Button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {/* Historical Resolved Decisions */}
      {historyPayments.length > 0 ? (
        <div className="w3b-subcard" data-payment-history="">
          <span className="w3a-card-title">最近确认与拒绝记录</span>
          <div className="w3b-kv-list">
            {historyPayments.slice(0, 4).map((item) => (
              <div key={item.id} className="w3b-kv-row" data-payment-history-row={item.id}>
                <span className="w3b-kv-key">
                  {item.recipientOrTarget} · {item.amountDisplay}
                </span>
                <span className="w3b-kv-val">
                  {item.status === "settled"
                    ? "已人工确认"
                    : item.status === "rejected"
                      ? "已拒绝（0 扣款）"
                      : "未完成"}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Propose Payment / Budget Increase Dialog */}
      <Dialog.Root open={proposeOpen} onOpenChange={setProposeOpen}>
        <Dialog.Portal>
          <Dialog.Content
            aria-label={proposeKind === "budget_increase" ? "发起限额调整提案" : "发起待确认付款单"}
            data-payment-propose-dialog=""
          >
            <Dialog.Header>
              <div>
                <Dialog.Title>
                  {proposeKind === "budget_increase" ? "调整空间付款安全限额" : "发起一笔待确认付款"}
                </Dialog.Title>
                <Dialog.Description>
                  提交后仅生成待确认草单，不会立即扣款；仍需你在列表中明确点击确认。
                </Dialog.Description>
              </div>
            </Dialog.Header>
            <Dialog.Body>
              <div className="w3b-panel-stack">
                {proposeKind === "budget_increase" ? (
                  <div className="w3b-form-grid">
                    <div className="w3b-field-col">
                      <label className="w3b-field-label" htmlFor="pay-daily-cap">
                        目标单日限额 (USD)
                      </label>
                      <Input
                        id="pay-daily-cap"
                        size="sm"
                        value={dailyCapDraft}
                        onValueChange={setDailyCapDraft}
                        placeholder="例如：50"
                      />
                    </div>
                    <div className="w3b-field-col">
                      <label className="w3b-field-label" htmlFor="pay-monthly-cap">
                        目标月度限额 (USD)
                      </label>
                      <Input
                        id="pay-monthly-cap"
                        size="sm"
                        value={monthlyCapDraft}
                        onValueChange={setMonthlyCapDraft}
                        placeholder="例如：500"
                      />
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="w3b-field-col">
                      <label className="w3b-field-label" htmlFor="pay-recipient">
                        收款方
                      </label>
                      <Input
                        id="pay-recipient"
                        size="sm"
                        value={recipientDraft}
                        onValueChange={setRecipientDraft}
                        placeholder="例如：云存储服务 / 合作方名称"
                      />
                    </div>
                    <div className="w3b-form-grid">
                      <div className="w3b-field-col">
                        <label className="w3b-field-label" htmlFor="pay-amount">
                          金额 (USD)
                        </label>
                        <Input
                          id="pay-amount"
                          size="sm"
                          value={amountDraft}
                          onValueChange={setAmountDraft}
                          placeholder="例如：15.00"
                        />
                      </div>
                      <div className="w3b-field-col">
                        <label className="w3b-field-label" htmlFor="pay-memo">
                          用途备注
                        </label>
                        <Input
                          id="pay-memo"
                          size="sm"
                          value={memoDraft}
                          onValueChange={setMemoDraft}
                          placeholder="说明用途，便于核对"
                        />
                      </div>
                    </div>
                  </>
                )}
              </div>
            </Dialog.Body>
            <Dialog.Footer split>
              <Button variant="secondary" onClick={() => setProposeOpen(false)}>
                取消
              </Button>
              <Button
                variant="primary"
                loading={submitting}
                data-confirm-propose-payment-btn=""
                onClick={() => void handlePropose()}
              >
                生成待确认单
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}

export default PaymentApprovalPanel;
