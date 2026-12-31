import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CloudConnectEnvironmentSummarySchema,
  type CloudConnectEnvironmentSummary,
} from "@silan/contracts";
import { SilanApiError, defaultHttpClient, silanApi } from "../transport/api.ts";
import {
  createHostedClerkAdapter,
  type HostedClerkAdapter,
  type HostedClerkSnapshot,
} from "../transport/hosted-clerk.ts";
import {
  loadHostedRuntimeConfig,
  resolveHostedRuntimeConfigSync,
  type HostedRuntimeConfig,
} from "../transport/hosted-config.ts";
import { HostedRelayClient, HostedRelayError } from "../transport/hosted-relay.ts";

const ACTIVE_DEVICE_STORAGE_KEY = "silan:hosted-active-device:v1";

export type HostedDeviceAvailability = "checking" | "online" | "offline" | "error";

export interface HostedDeviceEntry {
  readonly environment: CloudConnectEnvironmentSummary;
  readonly availability: HostedDeviceAvailability;
  readonly checkedAt: string | null;
  readonly serverVersion: string | null;
  readonly platformOs: string | null;
  readonly offlineReason: string | null;
  readonly endpointFailure: string | null;
  readonly errorMessage: string | null;
}

export interface HostedConnectFailure {
  readonly message: string;
  readonly deviceId: string;
  readonly directOpenUrl?: string;
}

export interface UseHostedConnectionOptions {
  readonly onConnected?: (device: CloudConnectEnvironmentSummary) => Promise<void> | void;
  readonly onDisconnected?: () => void;
  readonly onToast?: (msg: string) => void;
  readonly relayClientFactory?: (relayUrl: string) => HostedRelayClient;
}

function readPersistedActiveDevice(): CloudConnectEnvironmentSummary | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage?.getItem(ACTIVE_DEVICE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = CloudConnectEnvironmentSummarySchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function persistActiveDevice(device: CloudConnectEnvironmentSummary | null): void {
  if (typeof window === "undefined") return;
  try {
    if (!device) {
      window.sessionStorage?.removeItem(ACTIVE_DEVICE_STORAGE_KEY);
    } else {
      window.sessionStorage?.setItem(ACTIVE_DEVICE_STORAGE_KEY, JSON.stringify(device));
    }
  } catch {
    // Ignore storage restriction in private browsing
  }
}

function formatOfflineSummary(input: {
  readonly offlineReason: string | null;
  readonly endpointFailure: string | null;
  readonly error: string | null;
}): string | null {
  if (input.offlineReason === "tunnel_released" || input.endpointFailure === "tunnel_down") {
    return "远程隧道未开启";
  }
  if (input.endpointFailure === "origin_unreachable" || input.endpointFailure === "refused") {
    return "本机服务未响应";
  }
  if (input.endpointFailure === "timeout") {
    return "连接检测超时";
  }
  return input.error ?? null;
}

export function useHostedConnection(options: UseHostedConnectionOptions = {}) {
  const onConnectedRef = useRef(options.onConnected);
  onConnectedRef.current = options.onConnected;
  const onDisconnectedRef = useRef(options.onDisconnected);
  onDisconnectedRef.current = options.onDisconnected;
  const onToastRef = useRef(options.onToast);
  onToastRef.current = options.onToast;
  const relayClientFactoryRef = useRef(options.relayClientFactory);
  relayClientFactoryRef.current = options.relayClientFactory;

  const [config, setConfig] = useState<HostedRuntimeConfig>(() => resolveHostedRuntimeConfigSync());
  const [activeDevice, setActiveDevice] = useState<CloudConnectEnvironmentSummary | null>(() => {
    const syncCfg = resolveHostedRuntimeConfigSync();
    if (!syncCfg.hosted) return null;
    const saved = readPersistedActiveDevice();
    if (saved) {
      try {
        defaultHttpClient.setBaseUrl(saved.endpoint);
        return saved;
      } catch {
        persistActiveDevice(null);
      }
    }
    return null;
  });

  const [clerkState, setClerkState] = useState<HostedClerkSnapshot>(() => ({
    status: config.hosted ? "loading" : "unconfigured",
    user: null,
    error: null,
  }));
  const [manualClerkToken, setManualClerkToken] = useState<string | null>(null);
  const [devices, setDevices] = useState<HostedDeviceEntry[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [connectingDeviceId, setConnectingDeviceId] = useState<string | null>(null);
  const [connectError, setConnectError] = useState<HostedConnectFailure | null>(null);

  const clerkAdapterRef = useRef<HostedClerkAdapter | null>(null);
  const relayClientRef = useRef<HostedRelayClient | null>(null);
  const refreshEpochRef = useRef(0);

  const isHosted = config.hosted;
  const cloudSignedIn = clerkState.status === "signed_in" || Boolean(manualClerkToken);

  const getRelayClient = useCallback((relayUrl: string): HostedRelayClient => {
    if (relayClientRef.current && relayClientRef.current.relayUrl === relayUrl) {
      return relayClientRef.current;
    }
    const factory = relayClientFactoryRef.current;
    const next = factory ? factory(relayUrl) : new HostedRelayClient({ relayUrl });
    relayClientRef.current = next;
    return next;
  }, []);

  // 1. Load optional /runtime-config.json ONLY when in hosted mode (zero calls in local mode).
  useEffect(() => {
    if (!isHosted) return;
    let cancelled = false;
    void loadHostedRuntimeConfig().then((loaded) => {
      if (cancelled) return;
      setConfig((prev) =>
        prev.hosted === loaded.hosted &&
        prev.environment === loaded.environment &&
        prev.relayUrl === loaded.relayUrl &&
        prev.clerkPublishableKey === loaded.clerkPublishableKey &&
        prev.clerkIssuer === loaded.clerkIssuer &&
        prev.clerkJwtTemplate === loaded.clerkJwtTemplate &&
        prev.appOrigin === loaded.appOrigin
          ? prev
          : loaded,
      );
    });
    return () => {
      cancelled = true;
    };
  }, [isHosted]);

  // 2. Initialize Clerk browser adapter ONLY when in hosted mode.
  const { clerkPublishableKey, clerkIssuer, clerkJwtTemplate, relayUrl, appOrigin, environment } = config;
  useEffect(() => {
    if (!isHosted) return;
    let cancelled = false;
    const adapter = createHostedClerkAdapter({
      hosted: isHosted,
      environment,
      relayUrl,
      clerkPublishableKey,
      clerkIssuer,
      clerkJwtTemplate,
      appOrigin,
    });
    clerkAdapterRef.current = adapter;
    setClerkState(adapter.getSnapshot());
    const unsub = adapter.subscribe((snap) => {
      if (!cancelled) setClerkState(snap);
    });
    void adapter.load().then((snap) => {
      if (!cancelled) setClerkState(snap);
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [isHosted, environment, relayUrl, clerkPublishableKey, clerkIssuer, clerkJwtTemplate, appOrigin]);

  const resolveActiveClerkToken = useCallback(async (): Promise<string | null> => {
    if (manualClerkToken && manualClerkToken.trim().length > 0) {
      return manualClerkToken.trim();
    }
    const adapter = clerkAdapterRef.current;
    if (!adapter) return null;
    return adapter.getRelayToken();
  }, [manualClerkToken]);

  // 3. List bound devices from relay.silan.io and probe live online/offline status in parallel.
  const refreshDevices = useCallback(async () => {
    if (!isHosted) return;
    const epoch = ++refreshEpochRef.current;
    setLoadingDevices(true);
    setDevicesError(null);
    try {
      const token = await resolveActiveClerkToken();
      if (!token) {
        if (epoch === refreshEpochRef.current) {
          setDevices([]);
          setDevicesError("未获取到账号登录凭据，请重新登录 Silan 账号。");
        }
        return;
      }

      const client = getRelayClient(config.relayUrl);
      const envs = await client.listEnvironments(token);
      if (epoch !== refreshEpochRef.current) return;

      const initialEntries: HostedDeviceEntry[] = envs.map((environment) => ({
        environment,
        availability: environment.endpoint.providerKind === "cloudflare_tunnel" ? "checking" : "online",
        checkedAt: null,
        serverVersion: null,
        platformOs: null,
        offlineReason: null,
        endpointFailure: null,
        errorMessage: null,
      }));
      setDevices(initialEntries);
      setLoadingDevices(false);

      await Promise.allSettled(
        envs.map(async (env) => {
          if (env.endpoint.providerKind !== "cloudflare_tunnel") return;
          try {
            const st = await client.getEnvironmentStatus(token, env.environmentId);
            if (epoch !== refreshEpochRef.current) return;
            setDevices((prev) =>
              prev.map((item) =>
                item.environment.environmentId === env.environmentId
                  ? {
                      ...item,
                      availability: st.status === "online" ? "online" : "offline",
                      checkedAt: st.checkedAt,
                      serverVersion: st.serverVersion,
                      platformOs: st.platformOs,
                      offlineReason: st.offlineReason,
                      endpointFailure: st.endpointFailure,
                      errorMessage:
                        st.status === "offline"
                          ? formatOfflineSummary({
                              offlineReason: st.offlineReason,
                              endpointFailure: st.endpointFailure,
                              error: st.error,
                            })
                          : null,
                    }
                  : item,
              ),
            );
          } catch (err) {
            if (epoch !== refreshEpochRef.current) return;
            const relayErr = err instanceof HostedRelayError ? err : null;
            const isOffline =
              relayErr?.code === "device_tunnel_offline" ||
              relayErr?.code === "device_daemon_unreachable" ||
              relayErr?.code === "environment_endpoint_unavailable" ||
              relayErr?.code === "device_timeout";
            setDevices((prev) =>
              prev.map((item) =>
                item.environment.environmentId === env.environmentId
                  ? {
                      ...item,
                      availability: isOffline ? "offline" : "error",
                      checkedAt: new Date().toISOString(),
                      offlineReason: relayErr?.offlineReason ?? null,
                      endpointFailure: relayErr?.endpointFailure ?? null,
                      errorMessage: err instanceof Error ? err.message : "状态检测失败",
                    }
                  : item,
              ),
            );
          }
        }),
      );
    } catch (err) {
      if (epoch !== refreshEpochRef.current) return;
      setDevicesError(err instanceof Error ? err.message : "无法获取已绑定设备列表，请稍后重试。");
    } finally {
      if (epoch === refreshEpochRef.current) {
        setLoadingDevices(false);
      }
    }
  }, [config.relayUrl, getRelayClient, isHosted, resolveActiveClerkToken]);

  useEffect(() => {
    if (!isHosted || !cloudSignedIn) return;
    void refreshDevices();
  }, [cloudSignedIn, isHosted, refreshDevices]);

  const signInWithClerk = useCallback(async () => {
    setConnectError(null);
    const adapter = clerkAdapterRef.current;
    if (!adapter) return;
    await adapter.openSignIn();
  }, []);

  const applyManualClerkToken = useCallback((token: string) => {
    const cleaned = token.trim();
    if (!cleaned) return;
    setConnectError(null);
    setDevicesError(null);
    setManualClerkToken(cleaned);
  }, []);

  // 4. Select a bound device -> Relay DPoP connect -> route transport -> exchange slnc_* for daemon session.
  const connectDevice = useCallback(
    async (environment: CloudConnectEnvironmentSummary) => {
      if (!isHosted || connectingDeviceId) return;
      setConnectingDeviceId(environment.environmentId);
      setConnectError(null);

      try {
        const token = await resolveActiveClerkToken();
        if (!token) {
          setConnectError({
            deviceId: environment.environmentId,
            message: "账号登录状态已失效，请重新登录 Silan 账号。",
          });
          return;
        }

        const client = getRelayClient(config.relayUrl);
        const connected = await client.connectEnvironment(token, environment.environmentId);
        const resolvedEnv: CloudConnectEnvironmentSummary = {
          ...environment,
          endpoint: connected.endpoint,
        };

        defaultHttpClient.setBaseUrl(connected.endpoint);
        try {
          const session = await silanApi.loginSession(connected.credential);
          if (!session.authenticated) {
            defaultHttpClient.setBaseUrl(null);
            setConnectError({
              deviceId: environment.environmentId,
              message: "设备会话未能建立，请重试连接。",
            });
            return;
          }
        } catch (err) {
          defaultHttpClient.setBaseUrl(null);
          if (err instanceof SilanApiError) {
            const msg =
              err.status === 403
                ? "该设备尚未允许当前网页来源登录，请更新设备端 Silan 或直接打开设备专属地址。"
                : err.status === 401
                  ? "一次性连接凭据已过期，请点击重试重新签发。"
                  : `连接设备失败（HTTP ${err.status}）：${err.message}`;
            setConnectError({
              deviceId: environment.environmentId,
              message: msg,
              ...(err.status === 403
                ? {
                    directOpenUrl: `${connected.endpoint.httpBaseUrl.replace(/\/+$/u, "")}/#cloudCredential=${encodeURIComponent(connected.credential)}`,
                  }
                : {}),
            });
            return;
          }
          // Network or browser cross-origin error before daemon consumed credential:
          // preserve direct tunnel URL handoff so user is never trapped.
          setConnectError({
            deviceId: environment.environmentId,
            message: "无法从当前页面直接建立设备连接，请重试或直接打开设备专属地址。",
            directOpenUrl: `${connected.endpoint.httpBaseUrl.replace(/\/+$/u, "")}/#cloudCredential=${encodeURIComponent(connected.credential)}`,
          });
          return;
        }

        setActiveDevice(resolvedEnv);
        persistActiveDevice(resolvedEnv);
        onToastRef.current?.(`已连接到「${resolvedEnv.label}」`);
        await onConnectedRef.current?.(resolvedEnv);
      } catch (err) {
        defaultHttpClient.setBaseUrl(null);
        setConnectError({
          deviceId: environment.environmentId,
          message:
            err instanceof Error
              ? err.message
              : "设备当前离线或暂时不可达，请确认电脑在线后重试。",
        });
      } finally {
        setConnectingDeviceId(null);
      }
    },
    [config.relayUrl, connectingDeviceId, getRelayClient, isHosted, resolveActiveClerkToken],
  );

  const switchDevice = useCallback(() => {
    setActiveDevice(null);
    persistActiveDevice(null);
    defaultHttpClient.setBaseUrl(null);
    setConnectError(null);
    onDisconnectedRef.current?.();
    if (isHosted && cloudSignedIn) {
      void refreshDevices();
    }
  }, [cloudSignedIn, isHosted, refreshDevices]);

  const signOutCloud = useCallback(async () => {
    if (activeDevice) {
      await silanApi.logoutSession().catch(() => undefined);
    }
    setActiveDevice(null);
    persistActiveDevice(null);
    defaultHttpClient.setBaseUrl(null);
    relayClientRef.current?.clearTokenCache();
    setManualClerkToken(null);
    setDevices([]);
    setDevicesError(null);
    setConnectError(null);
    if (clerkAdapterRef.current) {
      await clerkAdapterRef.current.signOut().catch(() => undefined);
    }
    onDisconnectedRef.current?.();
  }, [activeDevice]);

  const activeEndpointKey = useMemo(
    () => (activeDevice ? `${activeDevice.environmentId}@${activeDevice.endpoint.httpBaseUrl}` : null),
    [activeDevice],
  );

  return {
    isHosted,
    config,
    clerkState,
    cloudSignedIn,
    hasManualToken: Boolean(manualClerkToken),
    devices,
    loadingDevices,
    devicesError,
    connectingDeviceId,
    connectError,
    activeDevice,
    activeEndpointKey,
    signInWithClerk,
    applyManualClerkToken,
    refreshDevices,
    connectDevice,
    switchDevice,
    signOutCloud,
    clearConnectError: () => setConnectError(null),
  };
}

export type HostedConnectionController = ReturnType<typeof useHostedConnection>;
