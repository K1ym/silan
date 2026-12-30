import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type {
  ConnectorAccount, ConnectorAuthMode, ConnectorDraft, ConnectorItem, ConnectorKind,
  McpCatalogEntry, McpConnectorConfig, McpMemoryClient, McpMemoryScope, McpToolPolicy,
  McpTransport, MemoryExternalProposal, Space,
} from "@silan/contracts";
import {
  Badge, Button, EmptyState, ErrorBanner, Icon, Input, SelectField, Switch, Tabs, Textarea,
  type SelectFieldOption,
} from "@silan/ui/components";
import {
  connectorsApi, mcpApi, mcpMemoryApi,
  type McpInvokeResponse, type McpToolDescriptor, type PaymentActionKind,
  type PaymentApprovalRequestView, type PaymentBudgetSnapshotView, type PaymentRecurrence,
  type StagedEmailDraftPreviewView,
} from "../transport/connectors-shared-api.ts";
import { SilanApiError } from "../transport/http.ts";

export type ConnectorsMcpTab = "connectors" | "mcp" | "memory-mcp";

export interface ConnectorsMcpPanelProps {
  readonly spaces: readonly Space[];
  readonly activeSpaceId?: string | null;
  readonly open?: boolean;
  readonly defaultTab?: ConnectorsMcpTab;
  readonly onToast?: (msg: string) => void;
}

const CONNECTOR_KIND_OPTIONS: readonly SelectFieldOption[] = [{ value: "email_imap_smtp", label: "邮箱（IMAP / SMTP）" }, { value: "calendar_caldav", label: "日历（CalDAV）" }];
const CONNECTOR_AUTH_OPTIONS: readonly SelectFieldOption[] = [{ value: "app_password", label: "应用专用密码" }, { value: "oauth_pkce", label: "OAuth 2.1 PKCE" }];
const MCP_TRANSPORT_OPTIONS: readonly SelectFieldOption[] = [{ value: "streamable_http", label: "远程 HTTP（Streamable HTTP）" }, { value: "stdio", label: "本机进程（stdio）" }];
const MCP_POLICY_OPTIONS: readonly SelectFieldOption[] = [{ value: "confirm_writes", label: "写操作需确认" }, { value: "read_only", label: "仅允许只读" }, { value: "allowlist", label: "按白名单放行" }];
const PAYMENT_KIND_OPTIONS: readonly SelectFieldOption[] = [{ value: "payment", label: "单次付款（模拟）" }, { value: "subscription", label: "周期订阅（模拟）" }, { value: "budget_increase", label: "额度上调（模拟）" }];
const PROPOSAL_FILTER_OPTIONS: readonly SelectFieldOption[] = [{ value: "pending", label: "待人工确认" }, { value: "approved", label: "已批准写入" }, { value: "rejected", label: "已拒绝" }, { value: "all", label: "全部状态" }];
const MEMORY_MCP_SCOPES: readonly { value: McpMemoryScope; label: string }[] = [
  { value: "memory:read", label: "读取记忆" }, { value: "notes:read", label: "读取笔记" },
  { value: "synthesis:read", label: "读取综合摘要" }, { value: "commitments:read", label: "读取承诺事项" },
  { value: "memory:propose", label: "提交待审记忆提案" },
];
const PAYMENT_STATUS_LABEL: Readonly<Record<string, string>> = { prepared: "待人工确认", settling: "模拟结算中", settled: "已模拟确认", rejected: "已拒绝", failed: "已失败" };
const DRAFT_STATUS_LABEL: Readonly<Record<string, string>> = { draft: "本地草稿", prepared: "已暂存待发", dispatched: "已发送", cancelled: "已取消", failed: "发送失败" };
const POLICY_LABEL: Readonly<Record<McpToolPolicy, string>> = { read_only: "仅只读", confirm_writes: "写前确认", allowlist: "工具白名单" };

const errMsg = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);
const fmtUsd = (val: number) => (Number.isFinite(val) ? `$${val.toFixed(2)}` : "$0.00");
const is403 = (err: unknown) => err instanceof SilanApiError && err.status === 403;
const loopback403Text = (err: unknown) =>
  `后端安全边界拒绝访问（403）：对外 Memory MCP 仅限本机回环地址（127.0.0.1 / localhost / [::1]）与完整人工主权会话管理。原始返回：${err instanceof Error ? err.message : "403 Forbidden"}`;
const fmtTime = (ms: number | null | undefined): string => {
  if (!ms || ms <= 0) return "暂无";
  try { return new Date(ms).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }); }
  catch { return "近期"; }
};

function copyText(text: string, notify: (msg: string) => void, label: string): void {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).then(() => notify(`已复制${label}`), () => notify(`无法自动复制${label}`));
  }
}

const LabeledSelect = ({ label, ariaLabel, value, onValueChange, options }: { readonly label: string; readonly ariaLabel: string; readonly value: string; readonly onValueChange: (val: string) => void; readonly options: readonly SelectFieldOption[] }) => (
  <div className="space-y-1"><span className="block text-caption font-medium text-ink-secondary">{label}</span><SelectField ariaLabel={ariaLabel} value={value} onValueChange={onValueChange} options={options} /></div>
);
const SwitchRow = ({ checked, onCheckedChange, ariaLabel, label, disabled }: { readonly checked: boolean; readonly onCheckedChange: (v: boolean) => void; readonly ariaLabel: string; readonly label: string; readonly disabled?: boolean }) => (
  <div className="flex items-center gap-2"><Switch checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} ariaLabel={ariaLabel} /><span className="text-micro text-ink-secondary">{label}</span></div>
);
const DangerConfirmBar = ({ message, confirmLabel, busy, onConfirm, onCancel }: { readonly message: string; readonly confirmLabel: string; readonly busy?: boolean; readonly onConfirm: () => void; readonly onCancel: () => void }) => (
  <div className="rounded-sm bg-danger-surface px-3 py-2 flex flex-wrap items-center justify-between gap-2">
    <span className="text-micro text-danger">{message}</span>
    <div className="flex items-center gap-2"><Button variant="danger" size="xs" disabled={busy} onClick={onConfirm}>{confirmLabel}</Button><Button variant="ghost" size="xs" onClick={onCancel}>取消</Button></div>
  </div>
);
const ResolveActionRow = ({ inputAriaLabel, placeholder, value, onValueChange, approveLabel, busy, onApprove, onReject }: { readonly inputAriaLabel: string; readonly placeholder: string; readonly value: string; readonly onValueChange: (v: string) => void; readonly approveLabel: string; readonly busy: boolean; readonly onApprove: () => void; readonly onReject: () => void }) => (
  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
    <div className="flex-1 min-w-0"><Input size="sm" aria-label={inputAriaLabel} value={value} onValueChange={onValueChange} placeholder={placeholder} /></div>
    <div className="flex items-center gap-2 shrink-0"><Button variant="primary" size="xs" disabled={busy} onClick={onApprove}>{approveLabel}</Button><Button variant="danger" size="xs" disabled={busy} onClick={onReject}>拒绝</Button></div>
  </div>
);
const SectionHead = ({ title, description, badge, action }: { readonly title: string; readonly description?: string; readonly badge?: ReactNode; readonly action?: ReactNode }) => (
  <div className="flex flex-wrap items-center justify-between gap-2">
    <div className="space-y-1"><div className="flex flex-wrap items-center gap-2"><h3 className="text-ui font-semibold text-ink">{title}</h3>{badge}</div>{description ? <p className="text-micro text-ink-muted">{description}</p> : null}</div>
    {action}
  </div>
);

export function ConnectorsMcpPanel({ spaces, activeSpaceId, open = true, defaultTab = "connectors", onToast }: ConnectorsMcpPanelProps) {
  const notify = useCallback((msg: string) => onToast?.(msg), [onToast]);
  const [tab, setTab] = useState<ConnectorsMcpTab>(defaultTab);
  const [selectedSpaceId, setSelectedSpaceId] = useState<string>(() => activeSpaceId ?? spaces[0]?.id ?? "");

  useEffect(() => {
    if (activeSpaceId && spaces.some((s) => s.id === activeSpaceId)) setSelectedSpaceId(activeSpaceId);
    else if (!selectedSpaceId && spaces[0]) setSelectedSpaceId(spaces[0].id);
  }, [activeSpaceId, selectedSpaceId, spaces]);

  const spaceOptions = useMemo<SelectFieldOption[]>(() => spaces.map((s) => ({ value: s.id, label: s.name })), [spaces]);
  const spaceNameMap = useMemo(() => new Map(spaces.map((s) => [s.id, s.name])), [spaces]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <Tabs ariaLabel="连接器与外部工具分区" variant="underline" size="sm" value={tab} onValueChange={(v) => setTab(v as ConnectorsMcpTab)} items={[{ value: "connectors", label: "邮箱与日历连接器", icon: "inbox" }, { value: "mcp", label: "一键 MCP 工具", icon: "wrench" }, { value: "memory-mcp", label: "对外 Memory MCP", icon: "brain" }]} />
        {spaceOptions.length > 0 ? (
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-micro text-ink-muted">工作空间</span>
            <SelectField ariaLabel="选择当前连接器所属空间" value={selectedSpaceId} onValueChange={setSelectedSpaceId} options={spaceOptions} />
          </div>
        ) : null}
      </div>
      {tab === "connectors" ? <EmailCalendarPaymentsTab open={open} spaceId={selectedSpaceId} spaceNameMap={spaceNameMap} notify={notify} /> : tab === "mcp" ? <McpMarketTab open={open} spaceId={selectedSpaceId} spaceNameMap={spaceNameMap} notify={notify} /> : <MemoryMcpTab open={open} spaces={spaces} selectedSpaceId={selectedSpaceId} spaceNameMap={spaceNameMap} notify={notify} />}
    </div>
  );
}

// --- Tab 1: Email/CalDAV Connectors + Pre-Send Redaction Preview + Simulated 2PC Payments ---

const INIT_ACCT = {
  kind: "email_imap_smtp" as ConnectorKind, authMode: "app_password" as ConnectorAuthMode,
  label: "", address: "", imapHost: "", imapPort: "993", smtpHost: "", smtpPort: "465",
  caldavUrl: "", appPassword: "", allowPrivateLan: false,
};

function EmailCalendarPaymentsTab({ open, spaceId, spaceNameMap, notify }: {
  readonly open: boolean; readonly spaceId: string; readonly spaceNameMap: ReadonlyMap<string, string>; readonly notify: (msg: string) => void;
}) {
  const [data, setData] = useState<{ accounts: ConnectorAccount[]; payments: PaymentApprovalRequestView[]; budget: PaymentBudgetSnapshotView | null; items: ConnectorItem[]; drafts: ConnectorDraft[] }>({ accounts: [], payments: [], budget: null, items: [], drafts: [] });
  const { accounts, payments, budget, items, drafts } = data;
  const [loading, setLoading] = useState({ list: false, detail: false });
  const [errors, setErrors] = useState<{ acct: string | null; preview: string | null; pay: string | null }>({ acct: null, preview: null, pay: null });
  const [toggles, setToggles] = useState({ acct: false, draft: false, pay: false });
  const [acctForm, setAcctForm] = useState(INIT_ACCT);
  const [draftForm, setDraftForm] = useState({ to: "", subject: "", body: "" });
  const [payForm, setPayForm] = useState({ kind: "payment" as PaymentActionKind, target: "", amount: "12", memo: "" });
  const [payNotes, setPayNotes] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [preview, setPreview] = useState<StagedEmailDraftPreviewView | null>(null);

  const selectedAccount = useMemo(() => accounts.find((a) => a.id === selectedAccountId) ?? null, [accounts, selectedAccountId]);
  const setErr = (k: "acct" | "preview" | "pay", v: string | null) => setErrors((p) => ({ ...p, [k]: v }));

  const loadAll = useCallback(async () => {
    setLoading((p) => ({ ...p, list: true })); setErrors((p) => ({ ...p, acct: null, pay: null }));
    try {
      const [acctList, payRes] = await Promise.all([connectorsApi.listAccounts(spaceId || undefined), connectorsApi.listPayments({ spaceId: spaceId || undefined, limit: 50 })]);
      setData((p) => ({ ...p, accounts: acctList, payments: payRes.payments ?? [], budget: payRes.budget ?? null }));
      setSelectedAccountId((prev) => (prev && acctList.some((a) => a.id === prev) ? prev : (acctList[0]?.id ?? null)));
    } catch (err) {
      const msg = errMsg(err, "加载连接器与模拟确认队列失败");
      setErrors((p) => ({ ...p, acct: msg, pay: msg }));
    } finally { setLoading((p) => ({ ...p, list: false })); }
  }, [spaceId]);

  const loadWorkspace = useCallback(async (acct: ConnectorAccount) => {
    setLoading((p) => ({ ...p, detail: true })); setErr("preview", null);
    try {
      const [nextItems, nextDrafts] = await Promise.all([connectorsApi.listItems(acct.spaceId, acct.id, 50), connectorsApi.listDrafts(acct.spaceId, acct.id)]);
      setData((p) => ({ ...p, items: nextItems, drafts: nextDrafts }));
    } catch (err) { setErr("acct", errMsg(err, "读取已同步条目与草稿失败")); }
    finally { setLoading((p) => ({ ...p, detail: false })); }
  }, []);

  useEffect(() => { if (!open) return; setPreview(null); setConfirmDeleteId(null); void loadAll(); }, [open, loadAll]);
  useEffect(() => { if (!open || !selectedAccount) { setData((p) => ({ ...p, items: [], drafts: [] })); return; } setPreview(null); void loadWorkspace(selectedAccount); }, [open, selectedAccount, loadWorkspace]);

  const runAction = async (key: string, errSlot: "acct" | "preview" | "pay", fn: () => Promise<void>, fallback: string) => {
    setBusyKey(key); setErr(errSlot, null);
    try { await fn(); } catch (err) { setErr(errSlot, errMsg(err, fallback)); } finally { setBusyKey(null); }
  };

  const handleCreateAccount = () => {
    if (!spaceId) return setErr("acct", "请先选择一个有效的工作空间");
    if (!acctForm.label.trim() || !acctForm.address.trim()) return setErr("acct", "请填写连接器名称与账号地址");
    const config: Record<string, unknown> = { username: acctForm.address.trim() };
    if (acctForm.kind === "email_imap_smtp") {
      if (acctForm.imapHost.trim()) config.imapHost = acctForm.imapHost.trim();
      const ip = Number(acctForm.imapPort); if (Number.isInteger(ip) && ip > 0) config.imapPort = ip;
      if (acctForm.smtpHost.trim()) config.smtpHost = acctForm.smtpHost.trim();
      const sp = Number(acctForm.smtpPort); if (Number.isInteger(sp) && sp > 0) config.smtpPort = sp;
    } else if (acctForm.caldavUrl.trim()) { config.caldavServerUrl = acctForm.caldavUrl.trim(); config.calendarUrl = acctForm.caldavUrl.trim(); }
    void runAction("create-acct", "acct", async () => {
      const res = await connectorsApi.createAccount({
        spaceId, kind: acctForm.kind, label: acctForm.label.trim(), accountAddress: acctForm.address.trim(),
        authMode: acctForm.authMode, allowPrivateLan: acctForm.allowPrivateLan, config,
        ...(acctForm.authMode === "app_password" && acctForm.appPassword.trim() ? { appPassword: acctForm.appPassword.trim() } : {}),
      });
      setAcctForm(INIT_ACCT); setToggles((p) => ({ ...p, acct: false })); setSelectedAccountId(res.account.id);
      await loadAll(); notify(`已添加连接器「${res.account.label}」`);
    }, "创建连接器账号失败");
  };

  const handleStageEmailDraft = () => {
    if (!selectedAccount) return;
    const to = draftForm.to.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
    if (to.length === 0 || !draftForm.subject.trim()) return setErr("preview", "请至少填写一位收件人邮箱与邮件主题");
    void runAction("stage-draft", "preview", async () => {
      const res = await connectorsApi.stageDraft(selectedAccount.spaceId, selectedAccount.id, {
        draftKind: "email_send", email: { to, subject: draftForm.subject.trim(), text: draftForm.body },
      });
      setDraftForm({ to: "", subject: "", body: "" }); setToggles((p) => ({ ...p, draft: false }));
      await loadWorkspace(selectedAccount); notify(`草稿已暂存（${res.state}），可在下方预览脱敏结果`);
    }, "暂存邮件草稿失败");
  };

  const handleDraftAction = (draft: ConnectorDraft, action: "preview" | "dispatch" | "cancel") => {
    if (!selectedAccount) return;
    void runAction(`draft:${draft.id}`, "preview", async () => {
      if (action === "preview") setPreview((await connectorsApi.previewDraft(draft.id)).preview);
      else if (action === "dispatch" && draft.kernelEffectId) {
        const res = await connectorsApi.dispatchDraft(selectedAccount.spaceId, selectedAccount.id, { draftId: draft.id, effectId: draft.kernelEffectId });
        setPreview(null); await loadWorkspace(selectedAccount); notify(`草稿已发送（状态：${res.state}）`);
      } else if (action === "cancel") {
        await connectorsApi.cancelDraft(draft.id); if (preview?.draftId === draft.id) setPreview(null);
        await loadWorkspace(selectedAccount); notify("已取消草稿并释放内核待发状态");
      }
    }, action === "preview" ? "加载发送前脱敏预览失败" : action === "dispatch" ? "派发草稿失败" : "取消草稿失败");
  };

  const handleProposePayment = () => {
    if (!spaceId) return setErr("pay", "请先选择所属空间");
    const amt = Number(payForm.amount);
    if (!payForm.target.trim() || !Number.isFinite(amt) || amt <= 0) return setErr("pay", "请填写收款方/目标以及大于 0 的模拟金额");
    const recurrence: PaymentRecurrence = payForm.kind === "payment" ? "one_time" : payForm.kind === "subscription" ? "recurring" : "none";
    void runAction("propose-pay", "pay", async () => {
      await connectorsApi.proposePayment({
        spaceId, actionKind: payForm.kind, recipientOrTarget: payForm.target.trim(), amountUsd: amt,
        currency: "USD", amountDisplay: `$${amt.toFixed(2)} USD`, recurrence, memo: payForm.memo.trim(), budgetScope: "space",
      });
      setPayForm({ kind: "payment", target: "", amount: "12", memo: "" }); setToggles((p) => ({ ...p, pay: false }));
      await loadAll(); notify("已创建模拟 2PC 确认提案，等待人工裁决");
    }, "创建模拟确认提案失败");
  };

  return (
    <div className="space-y-6">
      <section className="space-y-4" aria-label="邮箱与日历连接器账号">
        <SectionHead
          title="邮箱与日历连接器" description="凭据隔离保存在当前空间保险库中；对外发信与日程写入均须经过发送前脱敏核查与人工确认。"
          action={<Button variant="primary" size="xs" onClick={() => { setErr("acct", null); setToggles((p) => ({ ...p, acct: !p.acct })); }}><Icon name={toggles.acct ? "x" : "plus"} size="sm" />{toggles.acct ? "收起表单" : "添加连接器"}</Button>}
        />
        {errors.acct ? <ErrorBanner title="连接器操作提示" message={errors.acct} onDismiss={() => setErr("acct", null)} /> : null}
        {toggles.acct ? (
          <div className="rounded-control bg-recessed p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <LabeledSelect label="连接器类型" ariaLabel="连接器类型" value={acctForm.kind} onValueChange={(v) => setAcctForm((p) => ({ ...p, kind: v as ConnectorKind }))} options={CONNECTOR_KIND_OPTIONS} />
              <LabeledSelect label="认证方式" ariaLabel="连接器认证方式" value={acctForm.authMode} onValueChange={(v) => setAcctForm((p) => ({ ...p, authMode: v as ConnectorAuthMode }))} options={CONNECTOR_AUTH_OPTIONS} />
              <Input label="名称备注" aria-label="连接器名称备注" size="sm" value={acctForm.label} onValueChange={(v) => setAcctForm((p) => ({ ...p, label: v }))} placeholder="例如：工作邮箱 / 家庭日历" />
              <Input label="账号地址" aria-label="连接器账号地址" size="sm" value={acctForm.address} onValueChange={(v) => setAcctForm((p) => ({ ...p, address: v }))} placeholder="name@example.com" />
            </div>
            {acctForm.kind === "email_imap_smtp" ? (
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <Input label="IMAP 主机" aria-label="IMAP 主机" size="sm" value={acctForm.imapHost} onValueChange={(v) => setAcctForm((p) => ({ ...p, imapHost: v }))} placeholder="imap.example.com" />
                <Input label="IMAP 端口" aria-label="IMAP 端口" size="sm" value={acctForm.imapPort} onValueChange={(v) => setAcctForm((p) => ({ ...p, imapPort: v }))} />
                <Input label="SMTP 主机" aria-label="SMTP 主机" size="sm" value={acctForm.smtpHost} onValueChange={(v) => setAcctForm((p) => ({ ...p, smtpHost: v }))} placeholder="smtp.example.com" />
                <Input label="SMTP 端口" aria-label="SMTP 端口" size="sm" value={acctForm.smtpPort} onValueChange={(v) => setAcctForm((p) => ({ ...p, smtpPort: v }))} />
              </div>
            ) : (
              <Input label="CalDAV 日历地址" aria-label="CalDAV 日历地址" size="sm" value={acctForm.caldavUrl} onValueChange={(v) => setAcctForm((p) => ({ ...p, caldavUrl: v }))} placeholder="https://caldav.example.com/calendars/user/main/" />
            )}
            {acctForm.authMode === "app_password" ? (
              <Input label="应用专用密码（写入保险库，绝不回显）" aria-label="应用专用密码" size="sm" type="password" revealable autoComplete="off" value={acctForm.appPassword} onValueChange={(v) => setAcctForm((p) => ({ ...p, appPassword: v }))} placeholder="输入应用专用密码" />
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <SwitchRow checked={acctForm.allowPrivateLan} onCheckedChange={(v) => setAcctForm((p) => ({ ...p, allowPrivateLan: v }))} ariaLabel="允许连接内网主机" label="允许连接局域网自建邮局 / 日历服务器" />
              <Button variant="primary" size="xs" disabled={busyKey === "create-acct"} onClick={handleCreateAccount}>{busyKey === "create-acct" ? "保存中…" : "保存连接器"}</Button>
            </div>
          </div>
        ) : null}

        {loading.list && accounts.length === 0 ? <p className="text-caption text-ink-muted py-2">正在加载连接器账号…</p> : accounts.length === 0 ? (
          <EmptyState compact icon="inbox" title="尚未配置邮箱或日历连接器" description="添加 IMAP/SMTP 邮箱或 CalDAV 日历后，可在本机同步条目并在发送前脱敏核查。" />
        ) : (
          <div className="divide-y divide-hairline border-t border-hairline">
            {accounts.map((acct) => (
              <div key={acct.id} className="py-3 space-y-2">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-caption font-semibold text-ink">{acct.label}</span>
                      <Badge tone={acct.kind === "email_imap_smtp" ? "accent" : "neutral"} size="xs">{acct.kind === "email_imap_smtp" ? "邮箱 IMAP/SMTP" : "日历 CalDAV"}</Badge>
                      <Badge tone={acct.status === "active" ? "success" : "confirm"} size="xs" dot={acct.status === "active"}>{acct.status === "active" ? "已就绪" : acct.status}</Badge>
                      <Badge tone="neutral" size="xs">{spaceNameMap.get(acct.spaceId) ?? acct.spaceId}</Badge>
                    </div>
                    <div className="font-mono text-micro text-ink-muted">{acct.accountAddress}</div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant={acct.id === selectedAccountId ? "primary" : "secondary"} size="xs" onClick={() => setSelectedAccountId(acct.id)}>{acct.id === selectedAccountId ? "当前查看中" : "条目与草稿"}</Button>
                    <Button variant="secondary" size="xs" disabled={busyKey === `sync:${acct.id}`} onClick={() => void runAction(`sync:${acct.id}`, "acct", async () => { const res = await connectorsApi.syncAccount(acct.spaceId, acct.id, {}); setSelectedAccountId(acct.id); setData((p) => ({ ...p, items: res.items })); notify(`同步完成：获取 ${res.items.length} 条记录`); }, "触发同步失败")}>
                      <Icon name="refresh" size="sm" className={busyKey === `sync:${acct.id}` ? "animate-spin" : undefined} />{busyKey === `sync:${acct.id}` ? "同步中…" : "同步"}
                    </Button>
                    <Button variant="danger" size="xs" onClick={() => setConfirmDeleteId(confirmDeleteId === acct.id ? null : acct.id)}>删除</Button>
                  </div>
                </div>
                {confirmDeleteId === acct.id ? (
                  <DangerConfirmBar message={`删除「${acct.label}」将同时清理本机缓存、未发草稿与空间保险库凭据。`} confirmLabel="确认删除" onCancel={() => setConfirmDeleteId(null)} onConfirm={() => void runAction(`del:${acct.id}`, "acct", async () => { const res = await connectorsApi.deleteAccount(acct.id); setConfirmDeleteId(null); await loadAll(); notify(`已移除连接器「${acct.label}」（清理 ${res.purgedArtifacts} 份本地缓存）`); }, "删除连接器失败")} />
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>

      {selectedAccount ? (
        <section className="pt-6 border-t border-hairline space-y-4" aria-label="已同步条目与外发草稿">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-caption font-semibold text-ink">{selectedAccount.label} · 同步条目（{items.length}）与外发草稿（{drafts.length}）</h4>
            {selectedAccount.kind === "email_imap_smtp" ? (
              <Button variant="secondary" size="xs" onClick={() => setToggles((p) => ({ ...p, draft: !p.draft }))}><Icon name={toggles.draft ? "x" : "plus"} size="sm" />{toggles.draft ? "收起草稿" : "新建待发邮件草稿"}</Button>
            ) : null}
          </div>
          {errors.preview ? <ErrorBanner title="草稿核查提示" message={errors.preview} onDismiss={() => setErr("preview", null)} /> : null}
          {toggles.draft && selectedAccount.kind === "email_imap_smtp" ? (
            <div className="rounded-control bg-recessed p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input label="收件人（多个用逗号分隔）" aria-label="草稿收件人" size="sm" value={draftForm.to} onValueChange={(v) => setDraftForm((p) => ({ ...p, to: v }))} placeholder="alice@example.com" />
                <Input label="邮件主题" aria-label="草稿主题" size="sm" value={draftForm.subject} onValueChange={(v) => setDraftForm((p) => ({ ...p, subject: v }))} placeholder="本周进度同步" />
              </div>
              <Textarea label="邮件正文" aria-label="草稿正文" rows={3} value={draftForm.body} onValueChange={(v) => setDraftForm((p) => ({ ...p, body: v }))} placeholder="输入邮件正文（暂存时自动经过外发泄露防火墙）" />
              <div className="flex justify-end"><Button variant="primary" size="xs" disabled={busyKey === "stage-draft"} onClick={handleStageEmailDraft}>{busyKey === "stage-draft" ? "暂存中…" : "暂存待核查草稿"}</Button></div>
            </div>
          ) : null}

          {loading.detail ? <p className="text-caption text-ink-muted">正在加载同步条目与草稿…</p> : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-control bg-recessed p-4 space-y-2">
                <div className="text-caption font-semibold text-ink">已同步条目</div>
                {items.length === 0 ? <p className="text-micro text-ink-muted">暂无同步条目，点击上方「同步」拉取最新邮件或日程。</p> : (
                  <div className="divide-y divide-hairline">
                    {items.slice(0, 8).map((item) => (
                      <div key={item.id} className="py-2 space-y-1">
                        <div className="text-caption text-ink break-words">{item.summaryText}</div>
                        <div className="text-micro text-ink-muted tabular-nums">{item.itemKind === "email_message" ? "邮件" : "日程"} · {fmtTime(item.occurredAtMs)}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="rounded-control bg-recessed p-4 space-y-2">
                <div className="text-caption font-semibold text-ink">外发草稿队列</div>
                {drafts.length === 0 ? <p className="text-micro text-ink-muted">当前账号没有待发送或历史草稿。</p> : (
                  <div className="divide-y divide-hairline">
                    {drafts.map((draft) => (
                      <div key={draft.id} className="py-2 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-micro text-ink">{draft.id}</span>
                            <Badge tone={draft.status === "dispatched" ? "success" : draft.status === "cancelled" ? "neutral" : "confirm"} size="xs">{DRAFT_STATUS_LABEL[draft.status] ?? draft.status}</Badge>
                          </div>
                          <span className="text-micro text-ink-muted tabular-nums">{fmtTime(draft.updatedAtMs)}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {draft.draftKind === "email_send" && draft.status !== "cancelled" ? <Button variant="secondary" size="xs" disabled={busyKey === `draft:${draft.id}`} onClick={() => handleDraftAction(draft, "preview")}><Icon name="eye" size="sm" />发送前脱敏预览</Button> : null}
                          {draft.status === "prepared" && draft.kernelEffectId ? <Button variant="primary" size="xs" disabled={busyKey === `draft:${draft.id}`} onClick={() => handleDraftAction(draft, "dispatch")}>确认派发</Button> : null}
                          {draft.status !== "dispatched" && draft.status !== "cancelled" ? <Button variant="ghost" size="xs" disabled={busyKey === `draft:${draft.id}`} onClick={() => handleDraftAction(draft, "cancel")}>取消草稿</Button> : null}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {preview ? (
            <div className="rounded-control bg-recessed p-4 space-y-2" aria-label="邮件发送前脱敏核查预览">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-caption font-semibold text-ink">发送前脱敏核查 · {preview.draftId}</span>
                  <Badge tone={preview.leakFirewall.safeToSend ? "success" : "danger"} size="xs" dot>{preview.leakFirewall.safeToSend ? "泄露防火墙放行" : "泄露防火墙拦截"}</Badge>
                  <Badge tone={preview.canDispatch ? "accent" : "neutral"} size="xs">{preview.canDispatch ? "已授权可派发" : `状态：${preview.effectState ?? preview.status}`}</Badge>
                </div>
                <Button variant="ghost" size="xs" onClick={() => setPreview(null)}>收起预览</Button>
              </div>
              <div className="text-caption"><span className="text-ink-muted">发件人：</span><span className="font-mono text-ink">{preview.from}</span> · <span className="text-ink-muted">收件人：</span><span className="font-mono text-ink">{preview.recipients.join(", ")}</span> · <span className="text-ink-muted">脱敏主题：</span><span className="text-ink font-medium">{preview.subject}</span></div>
              <p className="rounded-sm bg-surface p-3 text-caption text-ink-secondary whitespace-pre-wrap break-words">{preview.bodyPreview || "（无正文内容）"}</p>
              <div className="flex flex-wrap items-center gap-3 text-micro text-ink-muted font-mono"><span>MIME SHA-256: {preview.mimeSha256.slice(0, 16)}…</span><span>权限纪元一致：{preview.epochMatches ? "是" : "否"}</span><span>不可逆动作：发送后无法撤回</span></div>
              {preview.leakFirewall.findings.length > 0 ? <div className="rounded-sm bg-confirm-surface px-3 py-2 text-micro text-confirm">防火墙检出 {preview.leakFirewall.findings.length} 项敏感模式（{preview.leakFirewall.findings.map((f) => `${f.kind}:${f.maskedPreview}`).join("，")}）</div> : null}
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="pt-6 border-t border-hairline space-y-4" aria-label="模拟收款方 2PC 人工确认队列">
        <SectionHead
          title="模拟收款方 2PC 人工确认队列" badge={<Badge tone="confirm" size="xs">仅本地模拟 · 非真实银行通道</Badge>}
          description="用于验证付款、订阅与预算上调的不可逆人工确认流程（Ring-0 2PC）。当前后端为模拟收款方执行器，不连接真实银行卡或外部支付网络。"
          action={<Button variant="secondary" size="xs" onClick={() => setToggles((p) => ({ ...p, pay: !p.pay }))}><Icon name={toggles.pay ? "x" : "plus"} size="sm" />{toggles.pay ? "收起" : "发起模拟提案"}</Button>}
        />
        {budget ? (
          <div className="rounded-control bg-recessed p-3 flex flex-wrap items-center gap-2 text-micro tabular-nums">
            <Badge tone="neutral" size="xs">今日全局已用 {fmtUsd(budget.globalDailySpentUsd)} / {fmtUsd(budget.globalDailyLimitUsd)}</Badge>
            <Badge tone="neutral" size="xs">本月全局已用 {fmtUsd(budget.globalMonthlySpentUsd)} / {fmtUsd(budget.globalMonthlyLimitUsd)}</Badge>
            <Badge tone="accent" size="xs">当前有效余量 {fmtUsd(budget.effectiveRemainingUsd)}</Badge>
          </div>
        ) : null}
        {errors.pay ? <ErrorBanner title="模拟确认队列提示" message={errors.pay} onDismiss={() => setErr("pay", null)} /> : null}
        {toggles.pay ? (
          <div className="rounded-control bg-recessed p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <LabeledSelect label="动作类型" ariaLabel="模拟确认动作类型" value={payForm.kind} onValueChange={(v) => setPayForm((p) => ({ ...p, kind: v as PaymentActionKind }))} options={PAYMENT_KIND_OPTIONS} />
              <Input label="模拟收款方 / 目标" aria-label="模拟收款方" size="sm" value={payForm.target} onValueChange={(v) => setPayForm((p) => ({ ...p, target: v }))} placeholder="例如：模拟云存储月费" />
              <Input label="模拟金额（USD）" aria-label="模拟金额" size="sm" type="number" min="0.01" step="0.5" value={payForm.amount} onValueChange={(v) => setPayForm((p) => ({ ...p, amount: v }))} />
            </div>
            <Input label="备注说明（可选）" aria-label="模拟确认备注" size="sm" value={payForm.memo} onValueChange={(v) => setPayForm((p) => ({ ...p, memo: v }))} placeholder="说明用途，供人工审批核对" />
            <div className="flex justify-end"><Button variant="primary" size="xs" disabled={busyKey === "propose-pay"} onClick={handleProposePayment}>{busyKey === "propose-pay" ? "提交中…" : "提交模拟 2PC 提案"}</Button></div>
          </div>
        ) : null}
        {payments.length === 0 ? (
          <EmptyState compact icon="shield" title="暂无待确认的模拟付款或额度提案" description="所有资金类或预算上调动作都必须先在此处经人工明示确认，绝不静默执行。" />
        ) : (
          <div className="divide-y divide-hairline border-t border-hairline">
            {payments.map((req) => (
              <div key={req.id} className="py-3 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-caption font-semibold text-ink">{req.recipientOrTarget}</span>
                  <Badge tone="neutral" size="xs" className="tabular-nums">{req.amountDisplay}</Badge>
                  <Badge tone={req.status === "settled" ? "success" : req.status === "prepared" ? "confirm" : "danger"} size="xs">{PAYMENT_STATUS_LABEL[req.status] ?? req.status}</Badge>
                  <Badge tone="neutral" size="xs">模拟 2PC</Badge>
                </div>
                {req.memo ? <p className="text-micro text-ink-secondary">{req.memo}</p> : null}
                <div className="text-micro text-ink-muted tabular-nums">发起人：{req.proposedBy} · {fmtTime(req.createdAtMs)}{req.settlementTxId ? ` · 模拟回执 ${req.settlementTxId}` : ""}</div>
                {req.status === "prepared" ? (
                  <ResolveActionRow
                    inputAriaLabel={`模拟确认附言 ${req.id}`} placeholder="可选：填写批准或拒绝附言" value={payNotes[req.id] ?? ""}
                    onValueChange={(v) => setPayNotes((p) => ({ ...p, [req.id]: v }))} approveLabel="批准（模拟结算）" busy={busyKey === `pay:${req.id}`}
                    onApprove={() => void runAction(`pay:${req.id}`, "pay", async () => { const res = await connectorsApi.resolvePayment(req.id, { decision: "approve", note: payNotes[req.id] }); await loadAll(); notify(`已人工批准模拟结算（回执 ${res.settlement?.txId ?? "已记录"}）`); }, "处理模拟 2PC 提案失败")}
                    onReject={() => void runAction(`pay:${req.id}`, "pay", async () => { await connectorsApi.resolvePayment(req.id, { decision: "reject", note: payNotes[req.id] }); await loadAll(); notify("已拒绝该模拟确认提案并释放内核 2PC 锁定"); }, "处理模拟 2PC 提案失败")}
                  />
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

// --- Tab 2: One-Click MCP Tools Market & Connector Management ---

const INIT_MCP = { id: "", label: "", transport: "streamable_http" as McpTransport, endpointUrl: "", command: "", args: "", policy: "confirm_writes" as McpToolPolicy };

function McpMarketTab({ open, spaceId, spaceNameMap, notify }: {
  readonly open: boolean; readonly spaceId: string; readonly spaceNameMap: ReadonlyMap<string, string>; readonly notify: (msg: string) => void;
}) {
  const [mcpState, setMcpState] = useState<{ catalog: McpCatalogEntry[]; connectors: McpConnectorConfig[]; tools: McpToolDescriptor[]; toolsTargetId: string | null; invokeResult: McpInvokeResponse | null }>({ catalog: [], connectors: [], tools: [], toolsTargetId: null, invokeResult: null });
  const { catalog, connectors, tools, toolsTargetId, invokeResult } = mcpState;
  const [searchQ, setSearchQ] = useState("");
  const [loading, setLoading] = useState({ list: false, tools: false });
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [showCustom, setShowCustom] = useState(false);
  const [customForm, setCustomForm] = useState(INIT_MCP);
  const [connectedIds, setConnectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [invokeForm, setInvokeForm] = useState({ toolName: "", argsText: "{}" });

  const loadAll = useCallback(async (q = "") => {
    setLoading((p) => ({ ...p, list: true })); setError(null);
    try {
      const [entries, installed] = await Promise.all([mcpApi.listCatalog({ q: q || undefined }), mcpApi.listConnectors({ includeArchived: false })]);
      setMcpState((p) => ({ ...p, catalog: entries, connectors: installed }));
    } catch (err) { setError(errMsg(err, "加载 MCP 目录与已安装工具失败")); }
    finally { setLoading((p) => ({ ...p, list: false })); }
  }, []);

  useEffect(() => { if (!open) return; setConfirmRemoveId(null); void loadAll(""); }, [open, loadAll]);

  const runBusy = async (key: string, fn: () => Promise<void>, fallback: string) => {
    setBusyId(key); setError(null);
    try { await fn(); } catch (err) { setError(errMsg(err, fallback)); } finally { setBusyId(null); }
  };

  const handleInstallCatalog = (entry: McpCatalogEntry) => {
    if (!spaceId) return setError("请先选择一个空间后再安装 MCP 工具");
    void runBusy(`install:${entry.suggestedId}`, async () => {
      const pkg = entry.packages[0];
      await mcpApi.createConnector({
        id: entry.suggestedId, registryServerName: entry.name, label: entry.title, description: entry.description,
        transport: entry.transport, allowedSpaceIds: [spaceId], trustTier: entry.trustTier, toolPolicy: entry.suggestedToolPolicy,
        ...(entry.transport === "streamable_http" ? { endpointUrl: entry.remotes[0]?.url ?? "https://mcp.example.com/mcp" } : { command: "npx", args: pkg ? ["-y", pkg.identifier] : [] }),
      });
      await loadAll(searchQ); notify(`已安装 MCP 工具「${entry.title}」到当前空间`);
    }, "安装 MCP 工具失败");
  };

  const handleCreateCustom = () => {
    if (!spaceId) return setError("请先选择所属空间");
    if (!customForm.id.trim() || !customForm.label.trim()) return setError("请填写连接器标识与显示名称");
    if (customForm.transport === "streamable_http" && !customForm.endpointUrl.trim()) return setError("HTTP 模式需要填写 Endpoint URL");
    if (customForm.transport === "stdio" && !customForm.command.trim()) return setError("本机进程模式需要填写启动命令");
    void runBusy("__custom__", async () => {
      await mcpApi.createConnector({
        id: customForm.id.trim(), label: customForm.label.trim(), transport: customForm.transport,
        endpointUrl: customForm.transport === "streamable_http" ? customForm.endpointUrl.trim() : null,
        command: customForm.transport === "stdio" ? customForm.command.trim() : null,
        args: customForm.transport === "stdio" ? customForm.args.split(/\s+/).filter(Boolean) : [],
        allowedSpaceIds: [spaceId], toolPolicy: customForm.policy,
      });
      setCustomForm(INIT_MCP); setShowCustom(false); await loadAll(searchQ); notify("已添加自定义 MCP 连接器");
    }, "添加自定义 MCP 连接器失败");
  };

  const handleToggleConnection = (cn: McpConnectorConfig, connect: boolean) => {
    const targetSpace = spaceId || cn.allowedSpaceIds[0];
    if (!targetSpace) return setError("请先为该连接器绑定至少一个空间");
    void runBusy(cn.id, async () => {
      if (connect) {
        const res = await mcpApi.connectConnector(cn.id, targetSpace);
        setConnectedIds((prev) => new Set(prev).add(cn.id)); notify(`已连接「${cn.label}」，发现 ${res.toolCount} 个可用工具`);
      } else {
        await mcpApi.disconnectConnector(cn.id, targetSpace);
        setConnectedIds((prev) => { const n = new Set(prev); n.delete(cn.id); return n; });
        if (toolsTargetId === cn.id) setMcpState((p) => ({ ...p, toolsTargetId: null, tools: [] }));
        notify(`已断开「${cn.label}」`);
      }
    }, connect ? "连接 MCP 工具失败" : "断开 MCP 连接失败");
  };

  const handleInspectTools = async (cn: McpConnectorConfig) => {
    const targetSpace = spaceId || cn.allowedSpaceIds[0];
    if (!targetSpace) return setError("缺少空间上下文，无法读取工具列表");
    setMcpState((p) => ({ ...p, toolsTargetId: cn.id, invokeResult: null })); setLoading((p) => ({ ...p, tools: true })); setError(null);
    try {
      const res = await mcpApi.listTools(cn.id, targetSpace);
      setMcpState((p) => ({ ...p, tools: res.tools })); setInvokeForm({ toolName: res.tools[0]?.name ?? "", argsText: "{}" });
      setConnectedIds((prev) => new Set(prev).add(cn.id));
    } catch (err) { setMcpState((p) => ({ ...p, tools: [] })); setError(errMsg(err, "读取暴露工具列表失败（请确认已先建立连接）")); }
    finally { setLoading((p) => ({ ...p, tools: false })); }
  };

  const handleInvokeTool = () => {
    if (!toolsTargetId || !spaceId || !invokeForm.toolName.trim()) return;
    let parsedArgs: Record<string, unknown> = {};
    try {
      const raw = JSON.parse(invokeForm.argsText || "{}");
      if (raw && typeof raw === "object" && !Array.isArray(raw)) parsedArgs = raw as Record<string, unknown>;
    } catch { return setError("工具调用参数需为合法 JSON 对象"); }
    void runBusy(`invoke:${toolsTargetId}`, async () => {
      const res = await mcpApi.invokeTool(spaceId, toolsTargetId, { toolName: invokeForm.toolName.trim(), arguments: parsedArgs });
      setMcpState((p) => ({ ...p, invokeResult: res })); notify(res.staged ? "写操作已进入内核 2PC 待确认队列" : "工具调用已完成");
    }, "调用 MCP 工具失败");
  };

  const installedIds = useMemo(() => new Set(connectors.map((c) => c.id)), [connectors]);

  return (
    <div className="space-y-6">
      {error ? <ErrorBanner title="MCP 工具提示" message={error} onDismiss={() => setError(null)} /> : null}
      <section className="space-y-4" aria-label="已安装 MCP 连接器">
        <SectionHead
          title={`已安装 MCP 工具（${connectors.length}）`} description="每个连接器按空间严格隔离进程、会话与 OAuth 凭据，写操作默认经过 2PC 确认。"
          action={<Button variant="secondary" size="xs" onClick={() => setShowCustom((v) => !v)}><Icon name={showCustom ? "x" : "plus"} size="sm" />{showCustom ? "收起表单" : "自定义 MCP"}</Button>}
        />
        {showCustom ? (
          <div className="rounded-control bg-recessed p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Input label="连接器 ID" aria-label="自定义 MCP ID" size="sm" value={customForm.id} onValueChange={(v) => setCustomForm((p) => ({ ...p, id: v }))} placeholder="例如 my-notes-mcp" />
              <Input label="显示名称" aria-label="自定义 MCP 名称" size="sm" value={customForm.label} onValueChange={(v) => setCustomForm((p) => ({ ...p, label: v }))} placeholder="例如：团队文档库" />
              <LabeledSelect label="传输方式" ariaLabel="自定义 MCP 传输方式" value={customForm.transport} onValueChange={(v) => setCustomForm((p) => ({ ...p, transport: v as McpTransport }))} options={MCP_TRANSPORT_OPTIONS} />
            </div>
            {customForm.transport === "streamable_http" ? (
              <Input label="服务地址（Endpoint URL）" aria-label="自定义 MCP Endpoint" size="sm" value={customForm.endpointUrl} onValueChange={(v) => setCustomForm((p) => ({ ...p, endpointUrl: v }))} placeholder="https://mcp.example.com/mcp" />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input label="启动命令" aria-label="自定义 MCP 命令" size="sm" value={customForm.command} onValueChange={(v) => setCustomForm((p) => ({ ...p, command: v }))} placeholder="npx" />
                <Input label="命令参数（空格分隔）" aria-label="自定义 MCP 参数" size="sm" value={customForm.args} onValueChange={(v) => setCustomForm((p) => ({ ...p, args: v }))} placeholder="-y @example/mcp-server" />
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2"><span className="text-micro text-ink-secondary">默认工具策略</span><SelectField ariaLabel="自定义 MCP 工具策略" value={customForm.policy} onValueChange={(v) => setCustomForm((p) => ({ ...p, policy: v as McpToolPolicy }))} options={MCP_POLICY_OPTIONS} /></div>
              <Button variant="primary" size="xs" disabled={busyId === "__custom__"} onClick={handleCreateCustom}>安装连接器</Button>
            </div>
          </div>
        ) : null}

        {connectors.length === 0 ? (
          <EmptyState compact icon="wrench" title="尚未安装任何 MCP 工具" description="从下方一键目录挑选常用工具，或点击「自定义 MCP」接入私有服务。" />
        ) : (
          <div className="divide-y divide-hairline border-t border-hairline">
            {connectors.map((cn) => {
              const busy = busyId === cn.id;
              const connected = connectedIds.has(cn.id);
              return (
                <div key={cn.id} className="py-3 space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-caption font-semibold text-ink">{cn.label}</span>
                        <Badge tone={connected ? "success" : "neutral"} size="xs" dot={connected}>{connected ? "已连接" : "未连接"}</Badge>
                        <Badge tone={cn.trustTier === "builtin_verified" ? "accent" : "neutral"} size="xs">{cn.trustTier === "builtin_verified" ? "内置核验" : "第三方"}</Badge>
                        <Badge tone="neutral" size="xs">{POLICY_LABEL[cn.toolPolicy]}</Badge>
                      </div>
                      <div className="font-mono text-micro text-ink-muted break-all">{cn.id} · {cn.transport === "streamable_http" ? (cn.endpointUrl ?? "HTTP") : `${cn.command ?? "stdio"} ${cn.args.join(" ")}`.trim()}</div>
                      <div className="text-micro text-ink-muted">已授权空间：{cn.allowedSpaceIds.map((id) => spaceNameMap.get(id) ?? id).join("、") || "未绑定"}</div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <SelectField ariaLabel={`调整 ${cn.label} 工具策略`} value={cn.toolPolicy} options={MCP_POLICY_OPTIONS} onValueChange={(v) => void runBusy(cn.id, async () => { await mcpApi.updateConnector(cn.id, { toolPolicy: v as McpToolPolicy }); await loadAll(searchQ); notify(`已将「${cn.label}」策略更新为${POLICY_LABEL[v as McpToolPolicy]}`); }, "更新 MCP 策略失败")} />
                      <Button variant={connected ? "secondary" : "primary"} size="xs" disabled={busy} onClick={() => handleToggleConnection(cn, !connected)}>{connected ? "断开" : "连接"}</Button>
                      <Button variant="secondary" size="xs" disabled={busy} onClick={() => void handleInspectTools(cn)}>查看工具</Button>
                      <Button variant="danger" size="xs" disabled={busy} onClick={() => setConfirmRemoveId(confirmRemoveId === cn.id ? null : cn.id)}>移除</Button>
                    </div>
                  </div>
                  {confirmRemoveId === cn.id ? (
                    <DangerConfirmBar message={`移除「${cn.label}」将立即断开会话并清理关联 OAuth 凭据。`} confirmLabel="确认移除" busy={busy} onCancel={() => setConfirmRemoveId(null)} onConfirm={() => void runBusy(cn.id, async () => { await mcpApi.deleteConnector(cn.id); setConfirmRemoveId(null); if (toolsTargetId === cn.id) setMcpState((p) => ({ ...p, toolsTargetId: null, tools: [] })); await loadAll(searchQ); notify(`已移除 MCP 工具「${cn.label}」`); }, "移除 MCP 工具失败")} />
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        {toolsTargetId ? (
          <div className="rounded-control bg-recessed p-4 space-y-3" aria-label="已暴露 MCP 工具列表">
            <div className="flex items-center justify-between gap-2">
              <span className="text-caption font-semibold text-ink">暴露工具列表 · {toolsTargetId}（{tools.length}）</span>
              <Button variant="ghost" size="xs" onClick={() => setMcpState((p) => ({ ...p, toolsTargetId: null, tools: [], invokeResult: null }))}>关闭</Button>
            </div>
            {loading.tools ? <p className="text-micro text-ink-muted">正在查询该连接器暴露的工具…</p> : tools.length === 0 ? <p className="text-micro text-ink-muted">未返回任何工具，请先点击「连接」建立空间会话。</p> : (
              <div className="space-y-3">
                <div className="divide-y divide-hairline">
                  {tools.map((t) => (
                    <div key={t.name} className="py-2 flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1"><span className="font-mono text-caption font-medium text-ink">{t.name}</span>{t.description ? <p className="text-micro text-ink-secondary">{t.description}</p> : null}</div>
                      <Button variant="ghost" size="xs" onClick={() => setInvokeForm((p) => ({ ...p, toolName: t.name }))}>选用调试</Button>
                    </div>
                  ))}
                </div>
                <div className="pt-2 border-t border-hairline space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <Input label="调用工具名" aria-label="调用工具名" size="sm" value={invokeForm.toolName} onValueChange={(v) => setInvokeForm((p) => ({ ...p, toolName: v }))} />
                    <Input label="JSON 参数" aria-label="工具调用 JSON 参数" size="sm" value={invokeForm.argsText} onValueChange={(v) => setInvokeForm((p) => ({ ...p, argsText: v }))} placeholder="{}" />
                  </div>
                  <div className="flex justify-end"><Button variant="secondary" size="xs" disabled={busyId === `invoke:${toolsTargetId}` || !invokeForm.toolName.trim()} onClick={handleInvokeTool}>执行空间隔离调用</Button></div>
                  {invokeResult ? <div className="rounded-sm bg-surface p-3 text-micro font-mono text-ink-secondary break-all">{invokeResult.staged ? `已暂存待确认（2PC）：effectId=${invokeResult.effectId ?? ""} · ${invokeResult.summary ?? invokeResult.reason ?? ""}` : `执行结果：${JSON.stringify(invokeResult.result ?? invokeResult)}`}</div> : null}
                </div>
              </div>
            )}
          </div>
        ) : null}
      </section>

      <section className="pt-6 border-t border-hairline space-y-4" aria-label="一键 MCP 工具目录">
        <SectionHead title="一键 MCP 工具目录" action={<div className="flex items-center gap-2"><Input size="sm" prefixIcon="search" clearable aria-label="搜索 MCP 目录" value={searchQ} onValueChange={setSearchQ} placeholder="搜索文档、日程、表格或浏览器工具…" /><Button variant="secondary" size="xs" disabled={loading.list} onClick={() => void loadAll(searchQ)}>检索</Button></div>} />
        {loading.list && catalog.length === 0 ? <p className="text-caption text-ink-muted">正在加载 MCP 工具目录…</p> : catalog.length === 0 ? <EmptyState compact icon="search" title="未找到匹配的 MCP 工具" description="尝试更换关键词，或使用上方「自定义 MCP」接入任意兼容服务端。" /> : (
          <div className="divide-y divide-hairline border-t border-hairline">
            {catalog.map((entry) => {
              const installed = installedIds.has(entry.suggestedId);
              return (
                <div key={entry.name} className="py-3 flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-caption font-semibold text-ink">{entry.title}</span>
                      <Badge tone={entry.trustTier === "builtin_verified" ? "accent" : "neutral"} size="xs">{entry.trustTier === "builtin_verified" ? "内置核验" : entry.category}</Badge>
                      <Badge tone="neutral" size="xs">{entry.transport === "stdio" ? "本机进程" : "HTTP 远程"}</Badge>
                      {entry.requiresOAuth ? <Badge tone="confirm" size="xs">需 OAuth 授权</Badge> : null}
                    </div>
                    <p className="text-micro text-ink-secondary">{entry.description}</p>
                    <div className="font-mono text-micro text-ink-muted">{entry.name} · v{entry.version}</div>
                  </div>
                  <Button variant={installed ? "ghost" : "primary"} size="xs" disabled={installed || busyId === `install:${entry.suggestedId}`} onClick={() => handleInstallCatalog(entry)}>{installed ? "已安装" : busyId === `install:${entry.suggestedId}` ? "安装中…" : "一键安装"}</Button>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

// --- Tab 3: Loopback-Only External Memory MCP Clients & Proposals ---

function MemoryMcpTab({ open, spaces, selectedSpaceId, spaceNameMap, notify }: {
  readonly open: boolean; readonly spaces: readonly Space[]; readonly selectedSpaceId: string;
  readonly spaceNameMap: ReadonlyMap<string, string>; readonly notify: (msg: string) => void;
}) {
  const [memData, setMemData] = useState<{ clients: McpMemoryClient[]; proposals: MemoryExternalProposal[] }>({ clients: [], proposals: [] });
  const { clients, proposals } = memData;
  const [proposalFilter, setProposalFilter] = useState<"pending" | "approved" | "rejected" | "all">("pending");
  const [loading, setLoading] = useState(false);
  const [boundary403, setBoundary403] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", redirectUri: "", allowPropose: false, scopes: ["memory:read", "notes:read", "synthesis:read", "commitments:read"] as McpMemoryScope[] });
  const [createdToken, setCreatedToken] = useState<{ readonly clientName: string; readonly token: string } | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [proposalReasons, setProposalReasons] = useState<Record<string, string>>({});

  const runMem = async (key: string, fn: () => Promise<void>, fallback: string) => {
    setBusyId(key); setError(null);
    try { await fn(); } catch (err) { if (is403(err)) setBoundary403(loopback403Text(err)); else setError(errMsg(err, fallback)); } finally { setBusyId(null); }
  };

  const loadData = useCallback(async () => {
    setLoading(true); setError(null); setBoundary403(null);
    try {
      const [clientList, proposalList] = await Promise.all([mcpMemoryApi.listClients(), mcpMemoryApi.listProposals({ status: proposalFilter === "all" ? undefined : proposalFilter, limit: 100 })]);
      setMemData({ clients: clientList, proposals: proposalList });
    } catch (err) { if (is403(err)) setBoundary403(loopback403Text(err)); else setError(errMsg(err, "加载对外 Memory MCP 状态失败")); }
    finally { setLoading(false); }
  }, [proposalFilter]);

  useEffect(() => { if (!open) return; setConfirmRevokeId(null); void loadData(); }, [open, loadData]);

  const handleCreateClient = () => {
    const targetSpace = selectedSpaceId || spaces[0]?.id;
    if (!form.name.trim() || !targetSpace) return setError("请填写外部客户端名称并选择至少一个可访问空间");
    const scopes: McpMemoryScope[] = form.allowPropose && !form.scopes.includes("memory:propose") ? [...form.scopes, "memory:propose"] : form.scopes;
    void runMem("__create__", async () => {
      const res = await mcpMemoryApi.createClient({ name: form.name.trim(), allowedSpaceIds: [targetSpace], scopes, allowPropose: form.allowPropose, redirectUris: form.redirectUri.trim() ? [form.redirectUri.trim()] : [] });
      setCreatedToken({ clientName: res.client.name, token: res.token }); setForm((p) => ({ ...p, name: "", redirectUri: "" }));
      await loadData(); notify(`已签发本机回环客户端「${res.client.name}」的访问令牌`);
    }, "创建 Memory MCP 客户端失败");
  };

  return (
    <div className="space-y-6">
      <div className="rounded-control bg-recessed p-4 space-y-1">
        <div className="flex flex-wrap items-center gap-2"><Icon name="lock" size="sm" className="text-ink-secondary" /><span className="text-caption font-semibold text-ink">本机回环安全边界（Loopback-Only）</span><Badge tone="neutral" size="xs">127.0.0.1 / localhost / [::1]</Badge></div>
        <p className="text-micro text-ink-muted">对外 Memory MCP（/mcp/memory）严格禁止局域网与公网暴露，非回环请求或非人工主权会话会被后端直接以 403 拒绝；外部客户端无法直接写入正式记忆，只能提交提案等待你逐条裁决。</p>
      </div>
      {boundary403 ? <ErrorBanner tone="confirm" title="安全边界拦截（403）" message={boundary403} onRetry={() => void loadData()} /> : null}
      {error ? <ErrorBanner title="Memory MCP 操作提示" message={error} onDismiss={() => setError(null)} /> : null}

      <section className="space-y-4" aria-label="本机外部客户端授权">
        <h3 className="text-ui font-semibold text-ink">已授权本机客户端（{clients.length}）</h3>
        <div className="rounded-control bg-recessed p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="客户端名称" aria-label="Memory MCP 客户端名称" size="sm" value={form.name} onValueChange={(v) => setForm((p) => ({ ...p, name: v }))} placeholder="例如：本机桌面编辑器 / 本地 CLI" />
            <Input label="回环回调地址（可选，OAuth PKCE）" aria-label="回环回调地址" size="sm" value={form.redirectUri} onValueChange={(v) => setForm((p) => ({ ...p, redirectUri: v }))} placeholder="http://127.0.0.1:49152/callback" />
          </div>
          <div className="flex flex-wrap items-center gap-3">{MEMORY_MCP_SCOPES.map((sc) => <SwitchRow key={sc.value} checked={form.scopes.includes(sc.value)} ariaLabel={`授权范围 ${sc.label}`} label={sc.label} onCheckedChange={() => setForm((p) => ({ ...p, scopes: p.scopes.includes(sc.value) ? (p.scopes.length > 1 ? p.scopes.filter((s) => s !== sc.value) : p.scopes) : [...p.scopes, sc.value] }))} />)}</div>
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <SwitchRow checked={form.allowPropose} onCheckedChange={(v) => setForm((p) => ({ ...p, allowPropose: v }))} ariaLabel="允许提交待审记忆提案" label="允许提交待审记忆提案（仍需人工确认方可入账）" />
            <Button variant="primary" size="xs" disabled={busyId === "__create__" || !form.name.trim()} onClick={handleCreateClient}>{busyId === "__create__" ? "签发中…" : "创建客户端并签发令牌"}</Button>
          </div>
        </div>

        {createdToken ? (
          <div className="rounded-control bg-confirm-surface p-4 space-y-2" aria-label="一次性访问令牌">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-caption font-semibold text-confirm">已签发「{createdToken.clientName}」的一次性令牌（仅展示本次）</span>
              <div className="flex items-center gap-2"><Button variant="secondary" size="xs" onClick={() => copyText(createdToken.token, notify, "访问令牌")}><Icon name="copy" size="sm" />复制令牌</Button><Button variant="ghost" size="xs" onClick={() => setCreatedToken(null)}>我已保存</Button></div>
            </div>
            <div data-testid="mcp-memory-created-token" className="font-mono text-micro text-ink break-all">{createdToken.token}</div>
          </div>
        ) : null}

        {loading && clients.length === 0 ? <p className="text-caption text-ink-muted">正在加载外部客户端列表…</p> : clients.length === 0 ? (
          <EmptyState compact icon="key" title="尚未授权外部 Memory MCP 客户端" description="授权后可让本机其他工具以受控范围只读检索你的空间记忆。" />
        ) : (
          <div className="divide-y divide-hairline border-t border-hairline">
            {clients.map((cl) => (
              <div key={cl.id} className="py-3 space-y-2">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-caption font-semibold text-ink">{cl.name}</span>
                      <Badge tone={cl.status === "active" ? "success" : "danger"} size="xs" dot={cl.status === "active"}>{cl.status === "active" ? "有效" : "已吊销"}</Badge>
                      <span className="font-mono text-micro text-ink-muted">{cl.tokenPrefix}…</span>
                    </div>
                    <div className="text-micro text-ink-muted">空间：{cl.allowedSpaceIds.map((id) => spaceNameMap.get(id) ?? id).join("、")} · 权限：{cl.scopes.join(", ")}</div>
                  </div>
                  {cl.status === "active" ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <SwitchRow checked={cl.allowPropose} disabled={busyId === cl.id} ariaLabel={`允许 ${cl.name} 提交提案`} label="可提案" onCheckedChange={(v) => void runMem(cl.id, async () => { const nextScopes: McpMemoryScope[] = v ? [...new Set([...cl.scopes, "memory:propose" as const])] : cl.scopes.filter((s) => s !== "memory:propose"); await mcpMemoryApi.updateClient(cl.id, { allowPropose: v, scopes: nextScopes.length > 0 ? nextScopes : ["memory:read"] }); await loadData(); notify(v ? `已允许「${cl.name}」提交待审记忆提案` : `已将「${cl.name}」限制为只读`); }, "更新客户端权限失败")} />
                      <Button variant="danger" size="xs" disabled={busyId === cl.id} onClick={() => setConfirmRevokeId(confirmRevokeId === cl.id ? null : cl.id)}>吊销</Button>
                    </div>
                  ) : null}
                </div>
                {confirmRevokeId === cl.id ? (
                  <DangerConfirmBar message={`吊销「${cl.name}」后，该客户端的所有 Bearer 令牌立即失效。`} confirmLabel="确认吊销" busy={busyId === cl.id} onCancel={() => setConfirmRevokeId(null)} onConfirm={() => void runMem(cl.id, async () => { await mcpMemoryApi.revokeClient(cl.id); setConfirmRevokeId(null); await loadData(); notify(`已吊销客户端「${cl.name}」的所有令牌`); }, "吊销客户端失败")} />
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="pt-6 border-t border-hairline space-y-4" aria-label="外部记忆提案审核队列">
        <SectionHead title={`外部记忆提案审核（${proposals.length}）`} action={<SelectField ariaLabel="按状态筛选外部记忆提案" value={proposalFilter} onValueChange={(v) => setProposalFilter(v as "pending" | "approved" | "rejected" | "all")} options={PROPOSAL_FILTER_OPTIONS} />} />
        {proposals.length === 0 ? (
          <EmptyState compact icon="checkCircle" title="当前筛选下暂无外部记忆提案" description="外部客户端提交的记忆候选都会先隔离停留在审核队列，经你批准后才写入空间记忆。" />
        ) : (
          <div className="divide-y divide-hairline border-t border-hairline">
            {proposals.map((prop) => (
              <div key={prop.id} className="py-3 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-caption font-semibold text-ink">{prop.title}</span>
                  <Badge tone={prop.status === "approved" ? "success" : prop.status === "rejected" ? "danger" : "confirm"} size="xs">{prop.status === "pending" ? "待审核" : prop.status === "approved" ? "已批准" : "已拒绝"}</Badge>
                  <Badge tone="neutral" size="xs">{prop.layer}</Badge>
                  <Badge tone="neutral" size="xs">{spaceNameMap.get(prop.spaceId) ?? prop.spaceId}</Badge>
                </div>
                <p className="text-caption text-ink-secondary break-words">{prop.content}</p>
                <div className="rounded-sm bg-recessed px-3 py-2 text-micro text-ink-muted">原始依据：{prop.evidenceQuote}</div>
                {prop.status === "pending" ? (
                  <ResolveActionRow
                    inputAriaLabel={`提案审核说明 ${prop.id}`} placeholder="可选：填写审核意见" value={proposalReasons[prop.id] ?? ""}
                    onValueChange={(v) => setProposalReasons((p) => ({ ...p, [prop.id]: v }))} approveLabel="批准写入记忆" busy={busyId === prop.id}
                    onApprove={() => void runMem(prop.id, async () => { await mcpMemoryApi.resolveProposal(prop.id, { decision: "approve", reason: proposalReasons[prop.id] }); await loadData(); notify(`已批准将「${prop.title}」写入空间记忆`); }, "裁决外部记忆提案失败")}
                    onReject={() => void runMem(prop.id, async () => { await mcpMemoryApi.resolveProposal(prop.id, { decision: "reject", reason: proposalReasons[prop.id] }); await loadData(); notify(`已拒绝外部记忆提案「${prop.title}」`); }, "裁决外部记忆提案失败")}
                  />
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
