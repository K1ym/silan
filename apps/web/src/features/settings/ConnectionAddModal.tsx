import { useEffect, useState } from "react";
import { ArrowLeft, ArrowsClockwise, CaretRight, Copy, Lock, X } from "@/ui/icons";
import {
  createConnectorAccount, createMcpConnector, issueNodePairToken, startConnectorOAuth,
} from "@/api/connectorsNodesApi";
import { silanClient } from "@/api/silanClient";
import { useMcpCatalogQuery } from "@/hooks/useV04DomainQueries";
import { copyText } from "@/lib/copyText";
import type { ConnectorAuthMode, ConnectorKind, McpCatalogEntry } from "@/lib/v04Contracts";
import type { SpaceItem } from "@/types/domain";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { OverlayModal } from "@/ui/OverlayModal";
import { QrCodeSvg } from "@/ui/QrCodeSvg";
import { cn } from "@/lib/cn";

export type ConnectionAddView = "picker" | "mail" | "mcp" | "pair";

function extractAuthUrl(res: Record<string, unknown>): string | null {
  for (const key of ["authorizationUrl", "authUrl", "url"]) {
    if (typeof res[key] === "string" && (res[key] as string).startsWith("http")) return res[key] as string;
  }
  return null;
}

export function ConnectionAddModal({
  open,
  initialView = "picker",
  daemonReady,
  spaces,
  activeSpaceId,
  onClose,
  onCreated,
  onNotify,
}: {
  open: boolean;
  initialView?: ConnectionAddView;
  daemonReady: boolean;
  spaces: SpaceItem[];
  activeSpaceId?: string | null;
  onClose: () => void;
  onCreated: () => Promise<void> | void;
  onNotify: (msg: string) => void;
}) {
  const activeSpaces = spaces.filter((s) => s.lifecycleState !== "archived");
  const defaultSpaceId = activeSpaceId && activeSpaces.some((s) => s.id === activeSpaceId)
    ? activeSpaceId
    : (activeSpaces[0]?.id ?? "");

  const [view, setView] = useState<ConnectionAddView>(initialView);
  const [spaceId, setSpaceId] = useState(defaultSpaceId);
  const [busy, setBusy] = useState(false);
  const [connKind, setConnKind] = useState<ConnectorKind>("email_imap_smtp");
  const [authMode, setAuthMode] = useState<ConnectorAuthMode>("oauth_pkce");
  const [connLabel, setConnLabel] = useState(""); const [connAddr, setConnAddr] = useState("");
  const [serverHost, setServerHost] = useState(""); const [imapPort, setImapPort] = useState("993");
  const [smtpHost, setSmtpHost] = useState(""); const [smtpPort, setSmtpPort] = useState("465");
  const [oauthIssuerUrl, setOauthIssuerUrl] = useState("https://accounts.google.com"); const [oauthClientId, setOauthClientId] = useState("");
  const [appPassword, setAppPassword] = useState(""); const [oauthUrl, setOauthUrl] = useState<string | null>(null);
  const [mcpQuery, setMcpQuery] = useState(""); const [customMcpOpen, setCustomMcpOpen] = useState(false);
  const [customMcpLabel, setCustomMcpLabel] = useState(""); const [customMcpTarget, setCustomMcpTarget] = useState("");
  const [pairMode, setPairMode] = useState<"ime" | "node">("ime"); const [pairLabel, setPairLabel] = useState("Silan 输入法");
  const [qrValue, setQrValue] = useState<string | null>(null); const [pairTtlSec, setPairTtlSec] = useState(0);

  const catalogQuery = useMcpCatalogQuery({
    enabled: open && view === "mcp" && daemonReady,
    q: mcpQuery.trim() || undefined,
  });

  useEffect(() => {
    if (open) {
      setView(initialView); setSpaceId(defaultSpaceId); setConnKind("email_imap_smtp"); setAuthMode("oauth_pkce");
      setConnLabel(""); setConnAddr(""); setServerHost(""); setImapPort("993"); setSmtpHost(""); setSmtpPort("465");
      setOauthIssuerUrl("https://accounts.google.com"); setOauthClientId(""); setAppPassword(""); setOauthUrl(null);
      setMcpQuery(""); setCustomMcpOpen(false); setCustomMcpLabel(""); setCustomMcpTarget(""); setQrValue(null); setPairTtlSec(0);
    } else { setAppPassword(""); setQrValue(null); setPairTtlSec(0); }
  }, [defaultSpaceId, initialView, open]);
  useEffect(() => () => { setAppPassword(""); }, []);
  useEffect(() => {
    if (!qrValue || pairTtlSec <= 0) return;
    const t = window.setInterval(() => setPairTtlSec((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearInterval(t);
  }, [qrValue, pairTtlSec]);
  const handleClose = () => { setAppPassword(""); onClose(); };

  const handleSaveConnector = async () => {
    const targetSpace = spaceId || defaultSpaceId;
    const addr = connAddr.trim();
    if (!daemonReady || !targetSpace || !addr) { onNotify("请先选择空间并填写账号地址"); return; }
    const pwCopy = appPassword;
    setAppPassword("");
    setBusy(true);
    try {
      const label = connLabel.trim() || (connKind === "email_imap_smtp" ? "工作邮箱" : "日历账号");
      const parsedImapPort = Math.max(1, Math.min(65535, Math.trunc(Number(imapPort)) || 993));
      const parsedSmtpPort = Math.max(1, Math.min(65535, Math.trunc(Number(smtpPort)) || 465));
      const cleanHost = serverHost.trim();
      const derivedSmtpHost = smtpHost.trim() || (cleanHost.startsWith("imap.") ? `smtp.${cleanHost.slice(5)}` : cleanHost || "smtp.example.com");
      const cleanIssuer = oauthIssuerUrl.trim() || "https://accounts.google.com";
      const config = connKind === "email_imap_smtp"
        ? authMode === "oauth_pkce"
          ? { imapHost: cleanHost || "imap.example.com", imapPort: parsedImapPort, imapSecure: true, smtpHost: derivedSmtpHost, smtpPort: parsedSmtpPort, smtpSecure: parsedSmtpPort === 465, username: addr, oauth: { issuerUrl: cleanIssuer, clientId: oauthClientId.trim() || "silan-local-client" } }
          : { imapHost: cleanHost || "imap.example.com", imapPort: parsedImapPort, imapSecure: true, smtpHost: derivedSmtpHost, smtpPort: parsedSmtpPort, smtpSecure: parsedSmtpPort === 465, username: addr }
        : authMode === "oauth_pkce"
          ? { caldavServerUrl: cleanHost || "https://caldav.icloud.com", username: addr, oauth: { issuerUrl: cleanIssuer, clientId: oauthClientId.trim() || "silan-local-client" } }
          : { caldavServerUrl: cleanHost || "https://caldav.icloud.com", username: addr };

      const created = await createConnectorAccount({
        spaceId: targetSpace, kind: connKind, label, accountAddress: addr, config, authMode,
        ...(authMode === "app_password" && pwCopy ? { appPassword: pwCopy } : {}),
      });
      if (authMode === "oauth_pkce") {
        const started = await startConnectorOAuth(created.account.id, {});
        const url = extractAuthUrl(started);
        if (url) { setOauthUrl(url); await onCreated(); onNotify("已创建账号并生成 OAuth 授权链接"); return; }
      }
      await onCreated();
      onNotify(`已连接「${label}」`);
      handleClose();
    } catch (err) {
      onNotify(`连接失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setBusy(false); }
  };

  const handleInstallCatalogMcp = async (entry: McpCatalogEntry) => {
    const targetSpace = spaceId || defaultSpaceId;
    if (!daemonReady || busy) return;
    setBusy(true);
    try {
      const pkg = entry.packages[0];
      await createMcpConnector({
        id: `${entry.suggestedId}-${Date.now().toString(36).slice(-3)}`, registryServerName: entry.name,
        label: entry.title || entry.name, description: entry.description || null, transport: entry.transport,
        ...(entry.transport === "streamable_http" ? { endpointUrl: entry.remotes[0]?.url ?? null } : { command: "npx", args: pkg ? ["-y", pkg.identifier] : [] }),
        allowedSpaceIds: targetSpace ? [targetSpace] : [], trustTier: entry.trustTier, toolPolicy: entry.suggestedToolPolicy,
      });
      await onCreated(); onNotify(`已添加工具「${entry.title || entry.name}」`); handleClose();
    } catch (err) { onNotify(`添加 MCP 工具失败：${err instanceof Error ? err.message : "未知错误"}`); }
    finally { setBusy(false); }
  };

  const handleSaveCustomMcp = async () => {
    const target = customMcpTarget.trim();
    const label = customMcpLabel.trim() || "自定义 MCP 工具";
    if (!daemonReady || !target || busy) return;
    const isHttp = /^https?:\/\//i.test(target);
    const parts = target.split(/\s+/).filter(Boolean);
    setBusy(true);
    try {
      await createMcpConnector({
        id: `mcp-${Date.now().toString(36)}`,
        label,
        transport: isHttp ? "streamable_http" : "stdio",
        ...(isHttp ? { endpointUrl: target } : { command: parts[0], args: parts.slice(1) }),
        allowedSpaceIds: spaceId ? [spaceId] : [],
        trustTier: "third_party",
        toolPolicy: "confirm_writes",
      });
      await onCreated();
      onNotify(`已添加 MCP 工具「${label}」`);
      handleClose();
    } catch (err) {
      onNotify(`添加 MCP 工具失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setBusy(false); }
  };

  const handleIssuePairToken = async () => {
    const targetSpace = spaceId || defaultSpaceId;
    if (!daemonReady || !targetSpace || busy) { onNotify("请先创建至少一个空间后再生成配对码"); return; }
    setBusy(true);
    try {
      if (pairMode === "ime") {
        const grant = await silanClient.createImePairingToken({
          origin: window.location.origin, allowedSpaceIds: [targetSpace], deviceLabel: pairLabel.trim() || "Silan 输入法",
        });
        setQrValue(grant.pairUrl);
        setPairTtlSec(Math.max(1, Math.round((grant.expiresAtMs - Date.now()) / 1000)));
        onNotify("已生成 60 秒一次性输入法配对二维码");
      } else {
        const res = await issueNodePairToken({ allowedSpaceIds: [targetSpace], ttlSeconds: 120 });
        setQrValue(res.pairToken);
        setPairTtlSec(Math.max(1, Math.round((res.expiresAtMs - Date.now()) / 1000)));
        onNotify("已生成一次性执行节点配对令牌");
      }
    } catch (err) {
      onNotify(`生成配对令牌失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setBusy(false); }
  };

  const titleByView: Record<ConnectionAddView, string> = {
    picker: "添加连接或设备", mail: "连接邮箱与日历", mcp: "添加 MCP 工具", pair: "配对新设备",
  };

  return (
    <OverlayModal open={open} forceBackdrop label={titleByView[view]} maxWidthClass="max-w-[480px]" onClose={handleClose}>
      <div className="flex max-h-[82%] flex-col bg-surface p-5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {view !== "picker" && (
              <button type="button" aria-label="返回上一级" onClick={() => setView("picker")} className="flex size-7 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink">
                <ArrowLeft size={14} />
              </button>
            )}
            <h3 className="text-read font-medium text-ink">{titleByView[view]}</h3>
          </div>
          <button type="button" aria-label="关闭弹窗" onClick={handleClose} className="flex size-7 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink"><X size={15} /></button>
        </div>

        {view === "picker" && (
          <div className="divide-y divide-line-soft">
            {([
              ["mail", "邮箱与日历", "通过 OAuth 授权或 IMAP / CalDAV 应用密码安全连接"],
              ["mcp", "MCP 工具", "从目录一键接入或添加本机命令行 / 远程 MCP 端点"],
              ["pair", "配对新设备", "使用一次性二维码配对 Silan 输入法或协同执行节点"],
            ] as const).map(([next, title, desc]) => (
              <button key={next} type="button" onClick={() => setView(next)} className="flex w-full items-center justify-between gap-3 py-3.5 text-left transition-colors hover:bg-hover">
                <div className="min-w-0 flex-1"><div className="text-base text-ink">{title}</div><div className="mt-0.5 text-meta text-ink-3">{desc}</div></div>
                <CaretRight size={14} className="shrink-0 text-ink-4" />
              </button>
            ))}
          </div>
        )}

        {view === "mail" && (
          <div className="flex flex-col gap-3">
            <div className="grid gap-2.5 sm:grid-cols-2">
              <div><label className="mb-1 block text-micro text-ink-3">连接类型</label><select value={connKind} onChange={(e) => setConnKind(e.target.value as ConnectorKind)} className="h-8 w-full rounded-control border border-line bg-field px-2 text-ui text-ink"><option value="email_imap_smtp">邮箱（IMAP / SMTP）</option><option value="calendar_caldav">日历（CalDAV）</option></select></div>
              <div><label className="mb-1 block text-micro text-ink-3">授权方式</label><select value={authMode} onChange={(e) => setAuthMode(e.target.value as ConnectorAuthMode)} className="h-8 w-full rounded-control border border-line bg-field px-2 text-ui text-ink"><option value="oauth_pkce">授权连接（OAuth）</option><option value="app_password">应用密码（IMAP · CalDAV）</option></select></div>
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <div><label className="mb-1 block text-micro text-ink-3">账号名称</label><Input uiSize="sm" tone="field" value={connLabel} onChange={(e) => setConnLabel(e.target.value)} placeholder="例如：工作邮箱" /></div>
              <div><label className="mb-1 block text-micro text-ink-3">归属空间</label><select value={spaceId} onChange={(e) => setSpaceId(e.target.value)} className="h-8 w-full rounded-control border border-line bg-field px-2 text-ui text-ink">{activeSpaces.map((sp) => <option key={sp.id} value={sp.id}>{sp.name}</option>)}</select></div>
            </div>
            <div><label className="mb-1 block text-micro text-ink-3">邮箱或日历账号</label><Input uiSize="sm" tone="field" value={connAddr} onChange={(e) => setConnAddr(e.target.value)} placeholder="name@example.com" /></div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <div><label className="mb-1 block text-micro text-ink-3">{connKind === "email_imap_smtp" ? "IMAP 服务器地址" : "CalDAV 服务器地址"}</label><Input uiSize="sm" tone="field" mono value={serverHost} onChange={(e) => setServerHost(e.target.value)} placeholder={connKind === "email_imap_smtp" ? "imap.example.com" : "https://caldav.icloud.com"} /></div>
              {connKind === "email_imap_smtp" ? (
                <div className="grid grid-cols-2 gap-1.5">
                  <div><label className="mb-1 block text-micro text-ink-3">IMAP 端口</label><Input uiSize="sm" tone="field" mono value={imapPort} onChange={(e) => setImapPort(e.target.value)} placeholder="993" /></div>
                  <div><label className="mb-1 block text-micro text-ink-3">SMTP 端口</label><Input uiSize="sm" tone="field" mono value={smtpPort} onChange={(e) => setSmtpPort(e.target.value)} placeholder="465" /></div>
                </div>
              ) : (
                <div><label className="mb-1 block text-micro text-ink-3">账号显示名</label><Input uiSize="sm" tone="field" value={connLabel} onChange={(e) => setConnLabel(e.target.value)} placeholder="例如：工作日历" /></div>
              )}
            </div>
            {connKind === "email_imap_smtp" && (
              <div><label className="mb-1 block text-micro text-ink-3">SMTP 发件服务器（可选，默认按 IMAP 自动推导）</label><Input uiSize="sm" tone="field" mono value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} placeholder="smtp.example.com" /></div>
            )}
            {authMode === "oauth_pkce" ? (
              <div className="grid gap-2.5 sm:grid-cols-2">
                <div><label className="mb-1 block text-micro text-ink-3">OAuth Issuer（HTTPS）</label><Input uiSize="sm" tone="field" mono value={oauthIssuerUrl} onChange={(e) => setOauthIssuerUrl(e.target.value)} placeholder="https://accounts.google.com" /></div>
                <div><label className="mb-1 block text-micro text-ink-3">OAuth Client ID（可选）</label><Input uiSize="sm" tone="field" mono value={oauthClientId} onChange={(e) => setOauthClientId(e.target.value)} placeholder="silan-local-client" /></div>
              </div>
            ) : (
              <div><label className="mb-1 block text-micro text-ink-3">应用专用密码（仅加密落盘，提交后立即清空）</label><Input uiSize="sm" tone="field" mono type="password" autoComplete="off" value={appPassword} onChange={(e) => setAppPassword(e.target.value)} placeholder="粘贴应用专用密码…" /></div>
            )}
            {oauthUrl && (
              <div className="flex flex-col gap-2 rounded-row border border-line-accent bg-accent-tint p-3 text-meta">
                <div className="text-accent-ink">请前往浏览器完成授权登录：</div>
                <div className="break-all font-mono text-micro text-ink-2">{oauthUrl}</div>
                <div className="flex gap-2">
                  <Button variant="secondary" size="xs" onClick={() => void copyText(oauthUrl).then((ok) => onNotify(ok ? "已复制授权链接" : "复制失败"))}><Copy size={12} /><span>复制链接</span></Button>
                  <a href={oauthUrl} target="_blank" rel="noreferrer" className="inline-flex h-6 items-center rounded-control bg-ink px-2 text-meta font-medium text-surface">打开授权页</a>
                </div>
              </div>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="quiet" size="sm" onClick={handleClose}>取消</Button>
              <Button variant="primary" size="sm" disabled={busy || !connAddr.trim() || !daemonReady} onClick={() => void handleSaveConnector()}>{busy ? "连接中…" : "连接账号"}</Button>
            </div>
          </div>
        )}

        {view === "mcp" && (
          <div className="flex flex-col gap-3">
            <div className="flex gap-2">
              <Input uiSize="sm" tone="field" type="search" value={mcpQuery} onChange={(e) => setMcpQuery(e.target.value)} placeholder="搜索官方或社区 MCP 工具目录…" className="flex-1" />
              <select aria-label="授权空间" value={spaceId} onChange={(e) => setSpaceId(e.target.value)} className="h-8 max-w-[130px] rounded-control border border-line bg-field px-2 text-meta text-ink">{activeSpaces.map((sp) => <option key={sp.id} value={sp.id}>{sp.name}</option>)}</select>
            </div>
            <div className="max-h-56 divide-y divide-line-soft overflow-y-auto border-y border-line-soft">
              {catalogQuery.isLoading ? <div className="py-4 text-meta text-ink-3">正在加载工具目录…</div>
                : (catalogQuery.data ?? []).length === 0 ? <div className="py-4 text-meta text-ink-3">未匹配到目录工具，可在下方手动添加。</div>
                : (catalogQuery.data ?? []).slice(0, 12).map((entry) => (
                  <div key={entry.name} className="flex items-center justify-between gap-2 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-ui font-medium text-ink"><span className="truncate">{entry.title || entry.name}</span><span className="rounded-badge bg-inset px-1.5 py-0.5 text-micro text-ink-3">{entry.trustTier === "builtin_verified" ? "官方认证" : "第三方"}</span></div>
                      <div className="mt-0.5 line-clamp-1 text-micro text-ink-3">{entry.description}</div>
                    </div>
                    <Button variant="secondary" size="xs" disabled={busy} onClick={() => void handleInstallCatalogMcp(entry)}>接入</Button>
                  </div>
                ))}
            </div>
            <button type="button" onClick={() => setCustomMcpOpen((v) => !v)} className="self-start text-meta text-accent-ink hover:underline">{customMcpOpen ? "收起手动接入" : "+ 手动输入本地命令或远程 MCP 地址"}</button>
            {customMcpOpen && (
              <div className="flex flex-col gap-2 border-t border-line-soft pt-2.5">
                <Input uiSize="sm" tone="field" value={customMcpLabel} onChange={(e) => setCustomMcpLabel(e.target.value)} placeholder="工具名称（如：本地文档检索）" />
                <Input uiSize="sm" tone="field" mono value={customMcpTarget} onChange={(e) => setCustomMcpTarget(e.target.value)} placeholder="npx -y @modelcontextprotocol/server-filesystem ~/Docs 或 https://..." />
                <div className="flex justify-end"><Button variant="primary" size="sm" disabled={busy || !customMcpTarget.trim()} onClick={() => void handleSaveCustomMcp()}>验证并添加</Button></div>
              </div>
            )}
          </div>
        )}

        {view === "pair" && (
          <div className="flex flex-col gap-3.5">
            <div className="mat-segmented inline-flex self-start rounded-row p-0.5">
              {([["ime", "Silan 输入法"], ["node", "多机执行节点"]] as const).map(([m, lbl]) => (
                <button key={m} type="button" onClick={() => { setPairMode(m); setQrValue(null); setPairTtlSec(0); }} className={cn("h-7 rounded-control px-3 text-meta transition-colors", pairMode === m ? "bg-surface font-medium text-ink shadow-pill" : "text-ink-3 hover:text-ink")}>{lbl}</button>
              ))}
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {pairMode === "ime" && <div><label className="mb-1 block text-micro text-ink-3">设备名称</label><Input uiSize="sm" tone="field" value={pairLabel} onChange={(e) => setPairLabel(e.target.value)} /></div>}
              <div className={pairMode === "node" ? "sm:col-span-2" : undefined}><label className="mb-1 block text-micro text-ink-3">授权空间</label><select value={spaceId} onChange={(e) => setSpaceId(e.target.value)} className="h-8 w-full rounded-control border border-line bg-field px-2 text-ui text-ink">{activeSpaces.map((sp) => <option key={sp.id} value={sp.id}>{sp.name}</option>)}</select></div>
            </div>
            {qrValue && (
              <div className="flex flex-wrap items-start gap-4 border-t border-line-soft pt-3.5">
                <QrCodeSvg value={qrValue} size={148} label={pairMode === "ime" ? "Silan 输入法配对二维码" : "执行节点配对二维码"} />
                <div className="flex min-w-[170px] flex-1 flex-col gap-2">
                  <div className="flex items-center justify-between text-micro text-amber">
                    <span className="inline-flex items-center gap-1"><Lock size={11.5} />一次性有效 · 端到端绑定</span>
                    <span className="font-mono">{pairTtlSec > 0 ? `剩余 ${pairTtlSec}s` : "已过期"}</span>
                  </div>
                  <div className="max-h-20 overflow-y-auto break-all rounded-control bg-inset p-2 font-mono text-micro text-ink-2">{qrValue}</div>
                  <Button variant="secondary" size="xs" onClick={() => void copyText(qrValue).then((ok) => onNotify(ok ? "已复制一次性配对串" : "当前环境无法写入剪贴板，请手动复制"))}><Copy size={12} /><span>复制配对串</span></Button>
                </div>
              </div>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="quiet" size="sm" onClick={handleClose}>关闭</Button>
              <Button variant="primary" size="sm" disabled={busy || !daemonReady} onClick={() => void handleIssuePairToken()}><ArrowsClockwise size={12.5} className={busy ? "animate-spin" : ""} /><span>{qrValue ? "重新生成" : "生成配对二维码"}</span></Button>
            </div>
          </div>
        )}
      </div>
    </OverlayModal>
  );
}
