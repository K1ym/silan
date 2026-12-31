import { useCallback, useEffect, useState } from "react";
import type {
  CloudConnectDeviceAuthStartResponse,
  CloudConnectProbeResponse,
  CloudConnectStatusResponse,
} from "@silan/contracts";
import { Badge, Button, CollapsibleSection, ErrorBanner, Icon, Input, type BadgeTone } from "@silan/ui/components";
import { cloudConnectApi } from "../transport/cloud-connect-api.ts";

export interface CloudConnectCardProps {
  readonly open: boolean;
  readonly onToast: (msg: string) => void;
}

function tunnelTone(status: CloudConnectStatusResponse["tunnelStatus"]): { label: string; tone: BadgeTone; dot: boolean } {
  if (status === "running") return { label: "隧道在线", tone: "success", dot: true };
  if (status === "starting") return { label: "正在建立隧道", tone: "accent", dot: true };
  if (status === "error") return { label: "隧道异常", tone: "danger", dot: false };
  return { label: "隧道未启动", tone: "neutral", dot: false };
}

/**
 * Optional Ring-2 Silan Connect panel (Cloudflare Relay + Clerk + managed cloudflared tunnel).
 * Local single-owner usage stays 100% functional without signing in.
 */
export function CloudConnectCard({ open, onToast }: CloudConnectCardProps) {
  const [status, setStatus] = useState<CloudConnectStatusResponse | null>(null);
  const [probe, setProbe] = useState<CloudConnectProbeResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [probing, setProbing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [clerkToken, setClerkToken] = useState("");
  const [envLabel, setEnvLabel] = useState("");
  const [deviceFlow, setDeviceFlow] = useState<CloudConnectDeviceAuthStartResponse | null>(null);
  const [devicePollMessage, setDevicePollMessage] = useState<string | null>(null);

  const refreshStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await cloudConnectApi.getStatus();
      setStatus(next);
      setEnvLabel((prev) => prev || next.environmentLabel);
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取 Silan Connect 状态失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void refreshStatus();
  }, [open, refreshStatus]);

  const handleProbe = async () => {
    setProbing(true);
    setError(null);
    try {
      const res = await cloudConnectApi.probe();
      setProbe(res);
      onToast(res.ok ? `云端连通性正常（${res.latencyMs}ms）` : "部分云端检测未通过，请查看详情");
    } catch (err) {
      setError(err instanceof Error ? err.message : "连通性检测失败");
    } finally {
      setProbing(false);
    }
  };

  const handleStartDeviceAuth = async () => {
    setBusy(true);
    setError(null);
    setDevicePollMessage(null);
    try {
      const started = await cloudConnectApi.startDeviceAuth();
      setDeviceFlow(started);
      setDevicePollMessage("请在浏览器完成 Clerk 登录并输入上方设备码，随后点击「确认授权状态」。");
    } catch (err) {
      setError(err instanceof Error ? err.message : "发起 Clerk 设备授权失败");
    } finally {
      setBusy(false);
    }
  };

  const handlePollDeviceAuth = async () => {
    if (!deviceFlow) return;
    setBusy(true);
    setError(null);
    try {
      const polled = await cloudConnectApi.pollDeviceAuth(deviceFlow.flowId);
      if (polled.status === "authorized") {
        setDevicePollMessage("Clerk 账号已授权，现在可直接点击「绑定本机环境」。");
        await refreshStatus();
      } else if (polled.status === "pending" || polled.status === "slow_down") {
        setDevicePollMessage("尚未完成浏览器授权，请完成登录后再试。");
      } else {
        setDeviceFlow(null);
        setError(polled.error ?? "设备授权已过期或被取消，请重新发起。");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "查询设备授权状态失败");
    } finally {
      setBusy(false);
    }
  };

  const handleLink = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await cloudConnectApi.link({
        ...(clerkToken.trim() ? { clerkToken: clerkToken.trim() } : {}),
        ...(deviceFlow ? { deviceAuthFlowId: deviceFlow.flowId } : {}),
        ...(envLabel.trim() ? { environmentLabel: envLabel.trim() } : {}),
        managedTunnelsEnabled: true,
        startTunnel: true,
      });
      setStatus(next);
      setClerkToken("");
      setDeviceFlow(null);
      setDevicePollMessage(null);
      onToast("已接入 Silan Connect 云端中继");
    } catch (err) {
      setError(err instanceof Error ? err.message : "绑定云端中继失败");
    } finally {
      setBusy(false);
    }
  };

  const handleTunnelAction = async (action: "start" | "stop") => {
    setBusy(true);
    setError(null);
    try {
      const next = action === "start" ? await cloudConnectApi.startTunnel() : await cloudConnectApi.stopTunnel();
      setStatus(next);
      onToast(action === "start" ? "Cloudflare 托管隧道已启动" : "Cloudflare 托管隧道已停止");
    } catch (err) {
      setError(err instanceof Error ? err.message : "隧道控制失败");
    } finally {
      setBusy(false);
    }
  };

  const handleUnlink = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await cloudConnectApi.unlink({
        ...(clerkToken.trim() ? { clerkToken: clerkToken.trim() } : {}),
        localOnly: !clerkToken.trim() && !status?.hasAuthorizedDeviceToken,
      });
      setStatus(next);
      setClerkToken("");
      setDeviceFlow(null);
      onToast("已解除 Silan Connect 绑定并清除本地云凭据");
    } catch (err) {
      setError(err instanceof Error ? err.message : "解绑失败");
    } finally {
      setBusy(false);
    }
  };

  const tunnelBadge = status ? tunnelTone(status.tunnelStatus) : null;

  return (
    <section
      aria-label="Silan Connect 账号与远程访问"
      data-testid="cloud-connect-card"
      className="rounded-card bg-surface border border-hairline p-4 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-body font-semibold text-ink">账号登录与远程访问（Silan Connect）</h3>
            {status ? (
              <Badge tone={status.linked ? "success" : "neutral"} size="xs" dot={status.linked}>
                {status.linked ? "已绑定云端" : "仅本机模式"}
              </Badge>
            ) : null}
            {tunnelBadge && status?.linked ? (
              <Badge tone={tunnelBadge.tone} size="xs" dot={tunnelBadge.dot}>
                {tunnelBadge.label}
              </Badge>
            ) : null}
          </div>
          <p className="text-micro text-ink-muted">
            可选连接：不登录账号时，本机与局域网依然 100% 完整可用。绑定后通过 Clerk 与 Cloudflare Tunnel 实现公网跨设备直连。
          </p>
        </div>
        <Button
          variant="secondary"
          size="xs"
          disabled={probing || loading}
          onClick={() => void handleProbe()}
        >
          <Icon name={probing ? "loader" : "refresh"} size="sm" className={probing ? "animate-spin" : undefined} />
          {probing ? "检测中…" : "检测连通性"}
        </Button>
      </div>

      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      {probe ? (
        <div className="rounded-control bg-recessed p-3 space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-micro">
            <Badge tone={probe.relayHealthy ? "success" : "danger"} size="xs">
              Relay {probe.relayHealthy ? "在线" : "不可达"}
            </Badge>
            <Badge tone={probe.clerkJwksReachable && probe.clerkOidcReachable ? "success" : "danger"} size="xs">
              Clerk {probe.clerkJwksReachable ? "在线" : "不可达"}
            </Badge>
            <Badge tone={probe.tunnelBinaryFound ? "success" : "confirm"} size="xs">
              cloudflared {probe.tunnelBinaryFound ? "已就绪" : "未安装"}
            </Badge>
            <span className="text-ink-muted tabular-nums">{probe.latencyMs}ms</span>
          </div>
          {probe.errors.length > 0 ? (
            <p className="text-micro text-danger">{probe.errors.join(" · ")}</p>
          ) : null}
        </div>
      ) : null}

      {status?.linked ? (
        <div className="rounded-control bg-recessed p-3 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-micro">
            <div>
              <span className="text-ink-muted">环境编号：</span>
              <span className="font-mono text-ink">{status.environmentId}</span>
            </div>
            <div>
              <span className="text-ink-muted">云端账号：</span>
              <span className="font-mono text-ink">{status.cloudUserId ?? "-"}</span>
            </div>
            <div className="sm:col-span-2">
              <span className="text-ink-muted">公网访问地址：</span>
              <span className="font-mono text-ink break-all">{status.endpoint?.httpBaseUrl ?? "-"}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {status.tunnelStatus === "running" ? (
              <Button variant="secondary" size="xs" disabled={busy} onClick={() => void handleTunnelAction("stop")}>
                停止隧道
              </Button>
            ) : (
              <Button variant="primary" size="xs" disabled={busy} onClick={() => void handleTunnelAction("start")}>
                启动 Cloudflare 隧道
              </Button>
            )}
            <Button variant="danger" size="xs" disabled={busy} onClick={() => void handleUnlink()}>
              解除云端绑定
            </Button>
          </div>
        </div>
      ) : (
        <CollapsibleSection trigger="连接 Clerk 账号并注册本机到 relay.silan.io" defaultOpen={false}>
          <div className="space-y-3 pt-2">
            <Input
              label="本机显示名称"
              aria-label="本机显示名称"
              size="sm"
              value={envLabel}
              onValueChange={setEnvLabel}
              placeholder="例如：我的主力电脑"
            />

            {status?.clerkClientIdConfigured ? (
              <div className="rounded-control bg-recessed p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-caption font-medium text-ink">方式一：Clerk 浏览器设备授权</span>
                  <Button variant="secondary" size="xs" disabled={busy} onClick={() => void handleStartDeviceAuth()}>
                    获取授权码
                  </Button>
                </div>
                {deviceFlow ? (
                  <div className="space-y-2 text-micro">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-ink-muted">设备码：</span>
                      <span className="font-mono text-body font-semibold text-ink">{deviceFlow.userCode}</span>
                      <a
                        href={deviceFlow.verificationUriComplete ?? deviceFlow.verificationUri}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-accent-text underline"
                      >
                        打开 Clerk 授权页
                      </a>
                    </div>
                    <Button variant="secondary" size="xs" disabled={busy} onClick={() => void handlePollDeviceAuth()}>
                      确认授权状态
                    </Button>
                  </div>
                ) : null}
                {devicePollMessage ? <p className="text-micro text-ink-muted">{devicePollMessage}</p> : null}
              </div>
            ) : null}

            <Input
              label="Clerk 会话令牌（Bearer Token）"
              aria-label="Clerk 会话令牌"
              size="sm"
              type="password"
              revealable
              value={clerkToken}
              onValueChange={setClerkToken}
              placeholder="粘贴 Clerk Bearer Token（仅用于完成本次中继签名绑定，不落明文日志）"
            />

            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                disabled={busy || (!clerkToken.trim() && !status?.hasAuthorizedDeviceToken)}
                onClick={() => void handleLink()}
              >
                {busy ? "正在绑定…" : "绑定本机环境并配置隧道"}
              </Button>
            </div>
          </div>
        </CollapsibleSection>
      )}
    </section>
  );
}
