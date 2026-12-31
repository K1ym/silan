import { useCallback, useEffect, useState } from "react";
import type { AuthMethodsResponse, PrivacyDeviceEntry } from "@silan/contracts";
import {
  Badge,
  Button,
  EmptyState,
  ErrorBanner,
  Icon,
} from "@silan/ui/components";
import { silanApi } from "../transport/api.ts";
import { SilanApiError, fetchJson } from "../transport/http.ts";
import { systemApi } from "../transport/system-api.ts";
import { CloudConnectCard } from "./CloudConnectCard.tsx";

export interface AuthConnectionSettingsPanelProps {
  readonly open: boolean;
  readonly connectedDeviceLabel?: string | null;
  readonly onSwitchDevice?: () => void;
  readonly onSignOutCloud?: () => Promise<void>;
  readonly onLogout?: () => Promise<void>;
  readonly onCloseDialog?: () => void;
  readonly onToast: (msg: string) => void;
}

interface LocalAccessKeyStatusView {
  readonly configured: boolean;
  readonly maskedToken: string | null;
  readonly token: string | null;
  readonly rotatedAtMs: number | null;
  readonly supportsRotate: boolean;
}

interface RawLocalTokenPayload {
  readonly configured?: unknown;
  readonly maskedToken?: unknown;
  readonly masked?: unknown;
  readonly token?: unknown;
  readonly rotatedAtMs?: unknown;
  readonly updatedAtMs?: unknown;
}

function parseLocalTokenPayload(raw: unknown): LocalAccessKeyStatusView | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as RawLocalTokenPayload;
  const token = typeof rec.token === "string" && rec.token.trim() ? rec.token.trim() : null;
  const masked =
    typeof rec.maskedToken === "string" && rec.maskedToken.trim()
      ? rec.maskedToken.trim()
      : typeof rec.masked === "string" && rec.masked.trim()
        ? rec.masked.trim()
        : token
          ? `${token.slice(0, 4)}••••••••${token.slice(-4)}`
          : null;
  const rotatedAtMs =
    typeof rec.rotatedAtMs === "number"
      ? rec.rotatedAtMs
      : typeof rec.updatedAtMs === "number"
        ? rec.updatedAtMs
        : null;
  return {
    configured: rec.configured !== false,
    maskedToken: masked ?? "••••••••••••",
    token,
    rotatedAtMs,
    supportsRotate: true,
  };
}

function formatTime(epochMs: number | null | undefined): string {
  if (!epochMs || epochMs <= 0) return "暂无记录";
  try {
    return new Date(epochMs).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "近期";
  }
}

export function AuthConnectionSettingsPanel({
  open,
  connectedDeviceLabel,
  onSwitchDevice,
  onSignOutCloud,
  onLogout,
  onCloseDialog,
  onToast,
}: AuthConnectionSettingsPanelProps) {
  const [authMethods, setAuthMethods] = useState<AuthMethodsResponse | null>(null);
  const [localKey, setLocalKey] = useState<LocalAccessKeyStatusView>({
    configured: true,
    maskedToken: "••••••••••••",
    token: null,
    rotatedAtMs: null,
    supportsRotate: true,
  });
  const [revealLocalKey, setRevealLocalKey] = useState(false);
  const [confirmRotateKey, setConfirmRotateKey] = useState(false);
  const [rotatingKey, setRotatingKey] = useState(false);
  const [localKeyError, setLocalKeyError] = useState<string | null>(null);

  const [boundDevices, setBoundDevices] = useState<PrivacyDeviceEntry[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [revokingKey, setRevokingKey] = useState<string | null>(null);

  const webPairingOrigin =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "http://127.0.0.1:4731";

  const loadPanelState = useCallback(async () => {
    setLoadingDevices(true);
    setDevicesError(null);
    setLocalKeyError(null);

    const [methodsRes, devicesRes, tokenRes] = await Promise.allSettled([
      silanApi.getAuthMethods(),
      systemApi.listPrivacyDevices(false),
      fetchJson<unknown>("/api/system/local-token"),
    ]);

    if (methodsRes.status === "fulfilled") {
      setAuthMethods(methodsRes.value);
    }

    if (devicesRes.status === "fulfilled") {
      setBoundDevices(
        (devicesRes.value.devices ?? []).filter((d) => d.authorizationStatus === "active"),
      );
    } else {
      setDevicesError(
        devicesRes.reason instanceof Error ? devicesRes.reason.message : "读取已绑定设备失败",
      );
    }

    if (tokenRes.status === "fulfilled") {
      const parsed = parseLocalTokenPayload(tokenRes.value);
      if (parsed) setLocalKey(parsed);
    } else if (
      tokenRes.reason instanceof SilanApiError &&
      (tokenRes.reason.status === 404 || tokenRes.reason.status === 405)
    ) {
      setLocalKey((prev) => ({
        configured: true,
        maskedToken: prev.token ? prev.maskedToken : "••••••••••••",
        token: prev.token,
        rotatedAtMs: prev.rotatedAtMs,
        supportsRotate: true,
      }));
    } else if (tokenRes.reason instanceof Error) {
      setLocalKeyError(tokenRes.reason.message);
    }

    setLoadingDevices(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    setConfirmRotateKey(false);
    setRevealLocalKey(false);
    void loadPanelState();
  }, [open, loadPanelState]);

  const handleCopyText = async (value: string, successMsg: string) => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        onToast(successMsg);
      } else {
        onToast("当前环境未开放剪贴板权限");
      }
    } catch {
      onToast("复制未完成，请重试");
    }
  };

  const handleRotateLocalKey = async () => {
    setRotatingKey(true);
    setLocalKeyError(null);
    try {
      const res = await fetchJson<unknown>("/api/system/local-token/rotate", {
        method: "POST",
      });
      const parsed = parseLocalTokenPayload(res);
      if (parsed) {
        setLocalKey(parsed);
        setRevealLocalKey(Boolean(parsed.token));
      }
      setConfirmRotateKey(false);
      onToast("已轮换本机访问密钥");
    } catch (err) {
      const msg =
        err instanceof SilanApiError && err.status === 404
          ? "当前本机服务暂未开放远端轮换接口，请在本机配置目录更新访问密钥。"
          : err instanceof Error
            ? err.message
            : "轮换本机访问密钥失败";
      setLocalKeyError(msg);
      setConfirmRotateKey(false);
      onToast(`轮换未完成：${msg}`);
    } finally {
      setRotatingKey(false);
    }
  };

  const handleToggleRevealLocalKey = async () => {
    if (localKey.token) {
      setRevealLocalKey((v) => !v);
      return;
    }
    try {
      const fresh = parseLocalTokenPayload(await fetchJson<unknown>("/api/system/local-token"));
      if (fresh?.token) {
        setLocalKey(fresh);
        setRevealLocalKey(true);
        return;
      }
    } catch {
      // Fall through to remote mask explanation
    }
    onToast("当前连接已对密钥做安全遮罩，请在本机直连或轮换密钥后查看完整内容");
  };

  const handleCopyLocalAccessKey = async () => {
    if (localKey.token) {
      await handleCopyText(localKey.token, "已复制本机访问密钥");
      return;
    }
    try {
      const fresh = parseLocalTokenPayload(await fetchJson<unknown>("/api/system/local-token"));
      if (fresh?.token) {
        setLocalKey(fresh);
        await handleCopyText(fresh.token, "已复制本机访问密钥");
        return;
      }
    } catch {
      // Fall through to remote mask explanation
    }
    onToast("当前连接已对密钥做安全遮罩，请在本机直连或轮换密钥后复制");
  };

  const handleRevokeBoundDevice = async (entry: PrivacyDeviceEntry) => {
    setRevokingKey(entry.entryKey);
    try {
      if (entry.role === "ime_session") {
        await systemApi.revokeImeDevice(entry.sourceId, { shredCompartment: false });
      } else {
        await systemApi.revokeNode(entry.sourceId);
      }
      await loadPanelState();
      onToast(`已解除设备「${entry.label}」的连接授权`);
    } catch (err) {
      onToast(`解除授权失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setRevokingKey(null);
    }
  };

  const cloudAppUrl = authMethods?.cloudConnect?.cloudAppUrl || "https://app.silan.io";

  return (
    <div className="space-y-6" data-testid="auth-connection-panel">
      {/* 1. Silan Connect Account & Web Remote Pairing */}
      <div className="space-y-3">
        <CloudConnectCard open={open} onToast={onToast} />

        <div className="flex flex-wrap items-center justify-between gap-3 px-1">
          <span className="text-micro text-ink-muted">
            远程网页端地址：<span className="font-mono text-ink-secondary">{cloudAppUrl}</span>
          </span>
          <a
            href={cloudAppUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-micro font-medium text-accent-text hover:underline"
          >
            <span>打开 app.silan.io 远程连接</span>
            <Icon name="externalLink" size="sm" />
          </a>
        </div>

        {connectedDeviceLabel && onSwitchDevice ? (
          <div className="rounded-card border border-hairline bg-surface px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2">
                <span className="text-caption font-medium text-ink">当前远程连接设备</span>
                <Badge tone="success" size="xs" dot>已连接</Badge>
              </div>
              <div className="text-micro text-ink-secondary truncate">{connectedDeviceLabel}</div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button
                variant="secondary"
                size="xs"
                onClick={() => {
                  onCloseDialog?.();
                  onSwitchDevice();
                }}
              >
                切换设备
              </Button>
              {onSignOutCloud ? (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    onCloseDialog?.();
                    void onSignOutCloud();
                  }}
                >
                  退出账号
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {/* 2. Local Access Key (De-Nested Grouped Settings Table + Figma-Style 36px Inline Token Bars) */}
      <section aria-label="本机访问密钥" className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-caption font-medium text-ink-muted">本机访问密钥</h3>
          <Badge tone={localKey.configured ? "success" : "neutral"} size="xs" dot={localKey.configured}>
            {localKey.configured ? "已启用保护" : "未生成"}
          </Badge>
        </div>

        {localKeyError ? (
          <ErrorBanner message={localKeyError} onDismiss={() => setLocalKeyError(null)} />
        ) : null}

        <div className="rounded-card border border-hairline bg-surface divide-y divide-hairline">
          <div className="px-4 py-3 space-y-2">
            <div className="text-caption font-medium text-ink">本机网页访问地址</div>
            <div className="rounded-control border border-subtle bg-recessed px-3 h-9 flex items-center justify-between gap-2">
              <span className="font-mono text-micro text-ink truncate">{webPairingOrigin}</span>
              <Button
                variant="secondary"
                size="xs"
                aria-label="复制网页地址"
                onClick={() => void handleCopyText(webPairingOrigin, "已复制本机网页访问地址")}
              >
                <Icon name="copy" size="sm" />
                复制
              </Button>
            </div>
          </div>

          <div className="px-4 py-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-caption font-medium text-ink">浏览器直连配对密钥</span>
              {localKey.rotatedAtMs ? (
                <span className="text-micro text-ink-muted tabular-nums">
                  最近更新：{formatTime(localKey.rotatedAtMs)}
                </span>
              ) : null}
            </div>

            <div className="rounded-control border border-subtle bg-recessed px-3 h-9 flex items-center justify-between gap-2">
              <span
                data-testid="local-access-key-display"
                className="font-mono text-micro text-ink truncate"
              >
                {revealLocalKey && localKey.token
                  ? localKey.token
                  : (localKey.maskedToken ?? "••••••••••••")}
              </span>

              <div className="flex items-center gap-1 shrink-0">
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => void handleToggleRevealLocalKey()}
                >
                  <Icon name={revealLocalKey && localKey.token ? "eyeOff" : "eye"} size="sm" />
                  {revealLocalKey && localKey.token ? "隐藏" : "查看"}
                </Button>
                <Button
                  variant="secondary"
                  size="xs"
                  aria-label="复制访问密钥"
                  onClick={() => void handleCopyLocalAccessKey()}
                >
                  <Icon name="copy" size="sm" />
                  复制
                </Button>
                {!confirmRotateKey ? (
                  <Button
                    variant="secondary"
                    size="xs"
                    aria-label="轮换密钥"
                    disabled={rotatingKey}
                    onClick={() => setConfirmRotateKey(true)}
                  >
                    <Icon name="refresh" size="sm" />
                    轮换
                  </Button>
                ) : (
                  <>
                    <Button
                      variant="danger"
                      size="xs"
                      disabled={rotatingKey}
                      onClick={() => void handleRotateLocalKey()}
                    >
                      {rotatingKey ? "轮换中…" : "确认轮换"}
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={rotatingKey}
                      onClick={() => setConfirmRotateKey(false)}
                    >
                      取消
                    </Button>
                  </>
                )}
              </div>
            </div>

            {confirmRotateKey ? (
              <p className="text-micro text-confirm">
                轮换后，使用旧密钥登录的浏览器窗口需凭新密钥重新连接。
              </p>
            ) : null}
          </div>
        </div>
      </section>

      {/* 3. Bound & Authorized Devices + Session */}
      <section aria-label="已绑定设备" className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-caption font-medium text-ink-muted">已绑定设备</h3>
            <Badge tone="neutral" size="xs" className="tabular-nums">
              {boundDevices.length} 台在线授权
            </Badge>
          </div>
          <Button
            variant="ghost"
            size="xs"
            disabled={loadingDevices}
            onClick={() => void loadPanelState()}
          >
            <Icon name="refresh" size="sm" className={loadingDevices ? "animate-spin" : undefined} />
            刷新
          </Button>
        </div>

        {devicesError ? (
          <ErrorBanner message={devicesError} onRetry={() => void loadPanelState()} />
        ) : loadingDevices && boundDevices.length === 0 ? (
          <p className="text-caption text-ink-muted py-2">正在加载已绑定设备…</p>
        ) : boundDevices.length === 0 ? (
          <div className="rounded-card border border-hairline bg-surface">
            <EmptyState compact icon="smartphone" title="当前无额外绑定设备" />
          </div>
        ) : (
          <div className="rounded-card border border-hairline bg-surface divide-y divide-hairline">
            {boundDevices.map((dev) => {
              const busy = revokingKey === dev.entryKey;
              const roleLabel = dev.role === "ime_session" ? "输入法设备" : "协作算力节点";
              return (
                <div key={dev.entryKey} className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-caption font-medium text-ink">{dev.label}</span>
                      <Badge tone="neutral" size="xs">{roleLabel}</Badge>
                      <Badge tone="success" size="xs" dot>已授权</Badge>
                    </div>
                    <div className="text-micro text-ink-muted tabular-nums">
                      最近活跃：{formatTime(dev.connectivity.lastActivityAtMs)}
                    </div>
                  </div>
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={busy}
                    onClick={() => void handleRevokeBoundDevice(dev)}
                  >
                    {busy ? "解除中…" : "解除授权"}
                  </Button>
                </div>
              );
            })}
          </div>
        )}

        {onLogout && !onSignOutCloud ? (
          <div className="pt-4 border-t border-hairline flex flex-wrap items-center justify-between gap-3">
            <span className="text-caption font-medium text-ink">当前浏览器登录会话</span>
            <Button variant="secondary" size="xs" onClick={() => void onLogout()}>
              退出登录
            </Button>
          </div>
        ) : null}
      </section>
    </div>
  );
}
