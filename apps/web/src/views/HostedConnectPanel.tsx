import { useState, type FormEvent } from "react";
import type { CloudConnectEnvironmentSummary, CloudConnectProviderKind } from "@silan/contracts";
import { CollapsibleSection, ErrorBanner, Icon, Input } from "@silan/ui/components";
import type { HostedConnectionController, HostedDeviceEntry } from "../hooks/useHostedConnection.ts";

export interface HostedConnectPanelProps {
  readonly hosted: HostedConnectionController;
}

function formatProviderLabel(kind: CloudConnectProviderKind): string {
  if (kind === "cloudflare_tunnel") return "加密隧道";
  if (kind === "t3_relay") return "云端中继";
  return "直连地址";
}

function formatHostDisplay(rawUrl: string): string {
  try {
    return new URL(rawUrl).host;
  } catch {
    return rawUrl;
  }
}

function formatLastSeen(iso: string | null, linkedAt: string): string {
  const source = iso || linkedAt;
  if (!source) return "";
  const ts = Date.parse(source);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (iso) {
    if (diffSec < 60) return "刚刚在线确认";
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前确认`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前确认`;
  }
  const d = new Date(ts);
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hour = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return iso ? `上次确认 ${month}-${day} ${hour}:${min}` : `绑定于 ${month}-${day}`;
}

function statusMeta(entry: HostedDeviceEntry): {
  readonly label: string;
  readonly dotClass: string;
} {
  if (entry.availability === "online") {
    return { label: "在线", dotClass: "bg-success-dot" };
  }
  if (entry.availability === "checking") {
    return { label: "检测中", dotClass: "bg-confirm-dot" };
  }
  if (entry.availability === "offline") {
    return { label: entry.errorMessage ?? "离线", dotClass: "bg-ink-muted" };
  }
  return { label: "暂不可达", dotClass: "bg-danger" };
}

/**
 * Restrained Velvet-stage hosted entry & bound device selector for `app.silan.io`.
 * Composes @silan/ui controls directly in the editorial sky column with zero modal cards.
 */
export function HostedConnectPanel({ hosted }: HostedConnectPanelProps) {
  const [manualTokenDraft, setManualTokenDraft] = useState("");

  const handleManualSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!manualTokenDraft.trim()) return;
    hosted.applyManualClerkToken(manualTokenDraft);
    setManualTokenDraft("");
  };

  if (!hosted.cloudSignedIn) {
    const isLoading = hosted.clerkState.status === "loading";
    const isUnconfigured = hosted.clerkState.status === "unconfigured";
    const clerkError = hosted.clerkState.status === "error" ? hosted.clerkState.error : null;

    return (
      <div className="mt-8 space-y-6" data-testid="hosted-signin-panel">
        {clerkError ? (
          <div className="silan-welcome-error-scope">
            <ErrorBanner message={clerkError} />
          </div>
        ) : null}

        {isUnconfigured ? (
          <p className="silan-welcome-sub text-ui">
            当前托管环境尚未配置账号登录密钥，无法自动拉起账号登录页。
          </p>
        ) : (
          <div className="flex flex-col sm:flex-row sm:items-center gap-4">
            <button
              type="button"
              disabled={isLoading}
              data-idle={isLoading ? "true" : "false"}
              onClick={() => void hosted.signInWithClerk()}
              className="silan-welcome-cta h-12 px-6 w-full sm:w-auto text-ui font-medium inline-flex items-center justify-center gap-2 cursor-pointer disabled:cursor-default"
            >
              {isLoading ? (
                <>
                  <Icon name="loader" size="md" className="animate-spin" />
                  <span>正在准备账号登录…</span>
                </>
              ) : (
                <>
                  <span>登录 Silan 账号</span>
                  <Icon name="arrowRight" size="md" />
                </>
              )}
            </button>
          </div>
        )}

        {isUnconfigured || clerkError ? (
          <CollapsibleSection
            trigger={
              <span className="silan-welcome-link text-micro pb-0.5 inline-flex items-center gap-1">
                <span>使用账号中继令牌连接（开发/预览）</span>
                <Icon name="chevronDown" size="sm" />
              </span>
            }
            defaultOpen={isUnconfigured}
            triggerClassName="bg-transparent border-0 p-0 cursor-pointer"
            panelClassName="pt-4"
          >
            <form onSubmit={handleManualSubmit} className="space-y-4">
              <div className="silan-welcome-input-scope">
                <Input
                  aria-label="Silan 账号会话令牌"
                  variant="underline"
                  size="lg"
                  type="password"
                  revealable
                  value={manualTokenDraft}
                  onValueChange={setManualTokenDraft}
                  placeholder="粘贴 Clerk 会话令牌以查询已绑定设备"
                  inputClassName="silan-welcome-input text-ui"
                />
              </div>
              <button
                type="submit"
                disabled={!manualTokenDraft.trim()}
                data-idle={manualTokenDraft.trim() ? "false" : "true"}
                className="silan-welcome-cta h-12 px-6 w-full sm:w-auto text-ui font-medium inline-flex items-center justify-center gap-2 cursor-pointer disabled:cursor-default"
              >
                <span>查询我的设备</span>
                <Icon name="arrowRight" size="md" />
              </button>
            </form>
          </CollapsibleSection>
        ) : null}
      </div>
    );
  }

  const handleSelect = (env: CloudConnectEnvironmentSummary) => {
    void hosted.connectDevice(env);
  };

  return (
    <div className="mt-8 space-y-6" data-testid="hosted-device-selector">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-heading font-medium silan-welcome-sub">选择要连接的设备</h2>
          {hosted.clerkState.user ? (
            <p className="silan-welcome-meta text-micro mt-1 truncate">
              {hosted.clerkState.user.displayName}
              {hosted.clerkState.user.email && hosted.clerkState.user.email !== hosted.clerkState.user.displayName
                ? ` (${hosted.clerkState.user.email})`
                : ""}
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-4 shrink-0">
          <button
            type="button"
            disabled={hosted.loadingDevices}
            onClick={() => void hosted.refreshDevices()}
            className="silan-welcome-link text-micro inline-flex items-center gap-1 pb-0.5 cursor-pointer bg-transparent border-0 p-0 disabled:opacity-60"
          >
            <Icon name="refresh" size="sm" className={hosted.loadingDevices ? "animate-spin" : undefined} />
            <span>刷新</span>
          </button>
          <button
            type="button"
            onClick={() => void hosted.signOutCloud()}
            className="silan-welcome-link text-micro inline-flex items-center gap-1 pb-0.5 cursor-pointer bg-transparent border-0 p-0"
          >
            <span>退出账号</span>
          </button>
        </div>
      </div>

      {hosted.devicesError ? (
        <div className="silan-welcome-error-scope">
          <ErrorBanner
            message={hosted.devicesError}
            onRetry={() => void hosted.refreshDevices()}
            retryLabel="重新获取"
          />
        </div>
      ) : null}

      {hosted.connectError ? (
        <div className="silan-welcome-error-scope space-y-2">
          <ErrorBanner
            message={hosted.connectError.message}
            onDismiss={hosted.clearConnectError}
          />
          {hosted.connectError.directOpenUrl ? (
            <a
              href={hosted.connectError.directOpenUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="silan-welcome-link text-micro inline-flex items-center gap-1 pb-0.5"
            >
              <span>在设备专属地址直接打开</span>
              <Icon name="externalLink" size="sm" />
            </a>
          ) : null}
        </div>
      ) : null}

      {hosted.loadingDevices && hosted.devices.length === 0 ? (
        <div className="py-4 inline-flex items-center gap-2 text-ui silan-welcome-sub">
          <Icon name="loader" size="md" className="animate-spin" />
          <span>正在发现你的已绑定设备…</span>
        </div>
      ) : hosted.devices.length === 0 ? (
        <div className="silan-welcome-field pb-4 space-y-3" data-testid="hosted-devices-empty">
          <p className="text-ui silan-welcome-sub">还没有检测到已绑定的电脑。</p>
          <p className="text-caption silan-welcome-meta">
            在你的电脑上打开 Silan，进入「设置 → 设备与配对」开启远程访问后点击刷新。
          </p>
        </div>
      ) : (
        <ul aria-label="已绑定设备列表" className="space-y-3">
          {hosted.devices.map((entry) => {
            const { environment } = entry;
            const meta = statusMeta(entry);
            const isConnecting = hosted.connectingDeviceId === environment.environmentId;
            const busyOther =
              hosted.connectingDeviceId !== null && hosted.connectingDeviceId !== environment.environmentId;
            const isOffline = entry.availability === "offline";
            const lastSeenText = formatLastSeen(entry.checkedAt, environment.linkedAt);

            return (
              <li
                key={environment.environmentId}
                data-testid={`hosted-device-row-${environment.environmentId}`}
                className="silan-welcome-field pb-3 flex items-center justify-between gap-4"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`size-2 rounded-pill shrink-0 ${meta.dotClass}`} aria-hidden="true" />
                    <span className="text-ui font-medium truncate">{environment.label}</span>
                  </div>
                  <div className="silan-welcome-meta text-micro flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>{meta.label}</span>
                    <span>{formatProviderLabel(environment.endpoint.providerKind)}</span>
                    <span className="truncate">{formatHostDisplay(environment.endpoint.httpBaseUrl)}</span>
                    {lastSeenText ? <span>{lastSeenText}</span> : null}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={isConnecting || busyOther}
                  data-idle={isOffline || isConnecting ? "true" : "false"}
                  onClick={() => handleSelect(environment)}
                  className="silan-welcome-cta h-9 px-4 shrink-0 text-caption font-medium inline-flex items-center justify-center gap-1 cursor-pointer disabled:cursor-default"
                >
                  {isConnecting ? (
                    <>
                      <Icon name="loader" size="sm" className="animate-spin" />
                      <span>连接中</span>
                    </>
                  ) : isOffline ? (
                    <span>重试连接</span>
                  ) : (
                    <>
                      <span>连接</span>
                      <Icon name="arrowRight" size="sm" />
                    </>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
