import { useEffect, useState, type FormEvent } from "react";
import type { AuthMethodsResponse, Space } from "@silan/contracts";
import { Button, ErrorBanner, Icon, Input } from "@silan/ui/components";
import { SilanLogo } from "@silan/ui/brand";
import { COVER_WELCOME_VELVET } from "../lib/welcome-cover.ts";
import { SilanApiError, automationApi, silanApi } from "../transport/api.ts";
import type { HostedConnectionController } from "../hooks/useHostedConnection.ts";
import { HostedConnectPanel } from "./HostedConnectPanel.tsx";

export interface WelcomeViewProps {
  readonly onSignedIn: () => Promise<void> | void;
  readonly hosted?: HostedConnectionController;
}

export interface ExtractedBootstrapCredential {
  readonly kind: "desktop" | "cloud";
  readonly credential: string;
}

export function extractBootstrapCredentialFromLocation(): ExtractedBootstrapCredential | null {
  if (typeof window === "undefined") return null;

  const hashRaw = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : "";
  const hashParams = new URLSearchParams(hashRaw);

  const desktopFromHash = hashParams.get("desktopBootstrap")?.trim() ?? "";
  if (desktopFromHash.startsWith("slnd_")) {
    hashParams.delete("desktopBootstrap");
    const nextHash = hashParams.toString();
    const cleanUrl = `${window.location.pathname}${window.location.search}${nextHash ? `#${nextHash}` : ""}`;
    window.history.replaceState(null, "", cleanUrl);
    return { kind: "desktop", credential: desktopFromHash };
  }

  const cloudFromHash = hashParams.get("cloudCredential")?.trim() ?? "";
  if (cloudFromHash.startsWith("slnc_")) {
    hashParams.delete("cloudCredential");
    const nextHash = hashParams.toString();
    const cleanUrl = `${window.location.pathname}${window.location.search}${nextHash ? `#${nextHash}` : ""}`;
    window.history.replaceState(null, "", cleanUrl);
    return { kind: "cloud", credential: cloudFromHash };
  }

  const queryParams = new URLSearchParams(window.location.search);
  const desktopFromQuery = queryParams.get("desktopBootstrap")?.trim() ?? "";
  if (desktopFromQuery.startsWith("slnd_")) {
    queryParams.delete("desktopBootstrap");
    const nextSearch = queryParams.toString();
    const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    window.history.replaceState(null, "", cleanUrl);
    return { kind: "desktop", credential: desktopFromQuery };
  }

  const cloudFromQuery = queryParams.get("cloudCredential")?.trim() ?? "";
  if (cloudFromQuery.startsWith("slnc_")) {
    queryParams.delete("cloudCredential");
    const nextSearch = queryParams.toString();
    const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    window.history.replaceState(null, "", cleanUrl);
    return { kind: "cloud", credential: cloudFromQuery };
  }

  return null;
}

export function extractCloudCredentialFromLocation(): string | null {
  const extracted = extractBootstrapCredentialFromLocation();
  return extracted ? extracted.credential : null;
}

export function WelcomeView({ onSignedIn, hosted }: WelcomeViewProps) {
  const isHostedMode = hosted?.isHosted === true;
  const [initialBootstrap] = useState<ExtractedBootstrapCredential | null>(() =>
    isHostedMode ? null : extractBootstrapCredentialFromLocation(),
  );
  const [token, setToken] = useState("");
  const [entryMode, setEntryMode] = useState<"local" | "cloud">("local");
  const [authMethods, setAuthMethods] = useState<AuthMethodsResponse | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [autoCloudSigningIn, setAutoCloudSigningIn] = useState(
    () => initialBootstrap?.kind === "cloud",
  );
  const [desktopBootstrapping, setDesktopBootstrapping] = useState(
    () => initialBootstrap?.kind === "desktop",
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const hasToken = token.trim().length > 0;

  useEffect(() => {
    if (isHostedMode) return;
    let cancelled = false;

    if (initialBootstrap?.kind !== "desktop") {
      void silanApi
        .getAuthMethods()
        .then((res) => {
          if (
            !cancelled &&
            res &&
            typeof res === "object" &&
            res.cloudConnect &&
            typeof res.cloudConnect.available === "boolean" &&
            typeof res.cloudConnect.cloudAppUrl === "string"
          ) {
            setAuthMethods(res);
          }
        })
        .catch(() => {
          // Gracefully fall back to standard local token entry.
        });
    }

    if (initialBootstrap) {
      const isDesktop = initialBootstrap.kind === "desktop";
      if (isDesktop) setDesktopBootstrapping(true);
      else setAutoCloudSigningIn(true);
      setErrorMessage(null);

      void silanApi
        .loginSession(initialBootstrap.credential)
        .then(async (res) => {
          if (cancelled) return;
          if (res.authenticated) {
            await onSignedIn();
          } else {
            if (isDesktop) setDesktopBootstrapping(false);
            setErrorMessage(
              isDesktop
                ? "桌面端自动连接凭据已失效，请重启桌面客户端或输入本机访问令牌。"
                : "云端一次性连接凭据已失效，请重新通过 Silan Connect 账号发起连接。",
            );
          }
        })
        .catch(() => {
          if (!cancelled) {
            if (isDesktop) setDesktopBootstrapping(false);
            setErrorMessage(
              isDesktop
                ? "桌面端自动连接未完成，请重启桌面客户端或输入本机访问令牌。"
                : "云端一次性连接凭据未通过验证或已过期，请重新发起连接或使用本机令牌。",
            );
          }
        })
        .finally(() => {
          if (!cancelled && !isDesktop) setAutoCloudSigningIn(false);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [initialBootstrap, isHostedMode, onSignedIn]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = token.trim();
    if (!cleaned || submitting) return;

    setSubmitting(true);
    setErrorMessage(null);
    try {
      const res = await silanApi.loginSession(cleaned);
      if (res.authenticated) {
        setToken("");
        await onSignedIn();
      } else {
        setErrorMessage("会话未能建立，请核对访问令牌后重试。");
      }
    } catch (err) {
      if (err instanceof SilanApiError) {
        if (err.status === 401) {
          setErrorMessage("访问令牌未通过验证，请检查令牌是否完整或已更新。");
        } else if (err.status === 429) {
          setErrorMessage("验证尝试过于频繁，请稍候片刻后再试。");
        } else if (err.status === 403) {
          setErrorMessage("当前来源地址未被该实例允许登录，请从受信任域名访问。");
        } else {
          setErrorMessage(`连接未能完成（${err.status}）：${err.message}`);
        }
      } else {
        setErrorMessage("暂时无法连接到 Silan 服务，请确认服务在线后重试。");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      aria-label="欢迎与登录"
      className="silan-welcome-stage h-full w-full overflow-hidden flex flex-col justify-between"
    >
      {/* Velvet Forget-Me-Not Oil Canvas + Asymmetric Directional Atmospheric Veil */}
      <img
        src={COVER_WELCOME_VELVET}
        alt="丝绒勿忘我油画：在深钴蓝天光下洒落的勿忘我花瓣"
        className="silan-welcome-art"
      />
      <div className="silan-welcome-veil" aria-hidden="true" />

      {/* Quiet Top Bar */}
      <header className="relative z-10 flex items-center justify-between px-6 py-6 md:px-16 md:py-8">
        <div className="inline-flex items-center gap-2">
          <SilanLogo variant="mono" size={24} className="silan-welcome-logo" decorative />
          <span className="font-wordmark text-ui font-semibold tracking-[0.16em] pl-[0.16em] select-none">
            SILAN
          </span>
        </div>
        <a
          href="https://silan.io"
          target="_blank"
          rel="noopener noreferrer"
          className="silan-welcome-link inline-flex items-center gap-1 pb-1 text-micro tracking-[0.08em]"
        >
          <span>silan.io</span>
          <Icon name="externalLink" size="sm" />
        </a>
      </header>

      {/* Left-Aligned Editorial Entry Column in Open Velvet Sky (Zero Modal Box, Zero Glass Pill) */}
      <main className="relative z-10 flex-1 flex items-end md:items-center px-6 pb-8 md:px-16 md:pb-12 overflow-y-auto">
        <div className={isHostedMode && hosted?.cloudSignedIn ? "w-full max-w-[460px]" : "w-full max-w-[400px]"}>
          <p className="silan-welcome-kicker">THE AGENTIC OS</p>
          <h1 className="silan-welcome-heading mt-3 text-balance">
            去触碰你本该拥有的一切。
          </h1>

          {desktopBootstrapping ? (
            <div
              data-testid="desktop-bootstrap-loading"
              role="status"
              aria-live="polite"
              className="mt-8 inline-flex items-center gap-3 text-ui silan-welcome-sub"
            >
              <Icon name="loader" size="md" className="animate-spin" />
              <span>正在进入本机工作区…</span>
            </div>
          ) : isHostedMode && hosted ? (
            <HostedConnectPanel hosted={hosted} />
          ) : (
            <form onSubmit={(e) => void handleSubmit(e)} className="mt-8 space-y-6">
              <div>
                <label
                  htmlFor="silan-welcome-token"
                  className="silan-welcome-label block text-micro"
                >
                  {entryMode === "cloud" ? "云端一次性连接凭据" : "工作区访问令牌"}
                </label>
                <div className="mt-1 silan-welcome-input-scope">
                  <Input
                    id="silan-welcome-token"
                    aria-label="访问令牌"
                    variant="underline"
                    size="lg"
                    type="password"
                    revealable
                    value={token}
                    onValueChange={(next) => {
                      setToken(next);
                      if (errorMessage) setErrorMessage(null);
                    }}
                    placeholder={entryMode === "cloud" ? "粘贴 slnc_... 一次性连接凭据" : "粘贴或输入令牌"}
                    hint={
                      entryMode === "cloud"
                        ? "由 Silan Connect 账号中继签发（单次有效、5 分钟过期），或从 app.silan.io 一键跳转免手贴"
                        : "可在启动终端或本机工作区配置中查看访问令牌"
                    }
                    autoComplete="current-password"
                    disabled={submitting || autoCloudSigningIn}
                    inputClassName="silan-welcome-input text-body md:text-ui"
                  />
                </div>
              </div>

              {errorMessage ? (
                <div className="silan-welcome-error-scope">
                  <ErrorBanner message={errorMessage} />
                </div>
              ) : null}

              <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                <button
                  type="submit"
                  disabled={submitting || autoCloudSigningIn || !hasToken}
                  data-idle={hasToken && !submitting && !autoCloudSigningIn ? "false" : "true"}
                  className="silan-welcome-cta h-12 px-6 w-full sm:w-auto text-ui font-medium inline-flex items-center justify-center gap-2 cursor-pointer disabled:cursor-default"
                >
                  {submitting || autoCloudSigningIn ? (
                    <>
                      <Icon name="loader" size="md" className="animate-spin" />
                      {autoCloudSigningIn ? "正在通过 Silan Connect 验证…" : "正在验证…"}
                    </>
                  ) : (
                    <>
                      <span>进入工作区</span>
                      <Icon name="arrowRight" size="md" />
                    </>
                  )}
                </button>
              </div>

              {authMethods?.cloudConnect?.available ? (
                <div className="pt-2 flex flex-wrap items-center gap-x-5 gap-y-2 text-micro">
                  <a
                    href={authMethods.cloudConnect.cloudAppUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="silan-welcome-link inline-flex items-center gap-1 pb-0.5"
                  >
                    <span>通过 Silan Connect 账号登录</span>
                    <Icon name="externalLink" size="sm" />
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      setEntryMode((m) => (m === "local" ? "cloud" : "local"));
                      setErrorMessage(null);
                    }}
                    className="silan-welcome-link inline-flex items-center gap-1 pb-0.5 cursor-pointer bg-transparent border-0 p-0"
                  >
                    <span>{entryMode === "local" ? "使用云端连接凭据" : "切回本机令牌"}</span>
                  </button>
                </div>
              ) : null}
            </form>
          )}
        </div>
      </main>

      {/* Quiet Bottom Colophon (Desktop Left Dark Velvet Zone Only) */}
      <footer className="relative z-10 hidden md:flex items-center px-16 pb-6">
        <span className="silan-welcome-credit text-micro">Silan · 暂且这么叫你</span>
      </footer>
    </div>
  );
}

interface HumanFirstSpacePreset {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly recipeTemplateId?: string;
}

const HUMAN_FIRST_SPACE_PRESETS: readonly HumanFirstSpacePreset[] = [
  {
    id: "personal-notes",
    label: "个人日常与随笔",
    summary: "随手记录灵感、读书摘录与日常备忘",
  },
  {
    id: "research-writing",
    label: "选题研究与写作",
    summary: "收集资料、梳理提纲并沉淀长文稿件",
  },
  {
    id: "travel-life-plan",
    label: "旅行与生活企划",
    summary: "整理行程清单、预算对比与同行安排",
  },
  {
    id: "project-shop-ops",
    label: "项目与小店经营",
    summary: "跟进待办进展、客户记录与复盘笔记",
  },
];

function hasChineseText(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

export interface FirstSpaceOnboardingProps {
  readonly onCreateSpace: (name: string) => Promise<void>;
  readonly onSpaceImported?: (space: Space) => void;
  readonly onToast?: (msg: string) => void;
}

export function FirstSpaceOnboarding({
  onCreateSpace,
  onSpaceImported,
  onToast,
}: FirstSpaceOnboardingProps) {
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [presets, setPresets] = useState<readonly HumanFirstSpacePreset[]>(
    HUMAN_FIRST_SPACE_PRESETS,
  );

  useEffect(() => {
    if (!onSpaceImported) {
      setPresets(HUMAN_FIRST_SPACE_PRESETS);
      return;
    }
    let cancelled = false;
    void automationApi
      .listRecipeTemplates()
      .then((res) => {
        if (cancelled) return;
        const localized = (res.templates ?? []).filter(
          (tpl) => hasChineseText(tpl.label) && hasChineseText(tpl.summary),
        );
        if (localized.length > 0) {
          const mapped: HumanFirstSpacePreset[] = localized.slice(0, 4).map((tpl) => ({
            id: tpl.id,
            label: tpl.label,
            summary: tpl.summary,
            recipeTemplateId: tpl.id,
          }));
          for (const fallback of HUMAN_FIRST_SPACE_PRESETS) {
            if (mapped.length >= 4) break;
            if (!mapped.some((m) => m.label === fallback.label)) {
              mapped.push(fallback);
            }
          }
          setPresets(mapped);
        } else {
          setPresets(HUMAN_FIRST_SPACE_PRESETS);
        }
      })
      .catch(() => {
        if (!cancelled) setPresets(HUMAN_FIRST_SPACE_PRESETS);
      });
    return () => {
      cancelled = true;
    };
  }, [onSpaceImported]);

  const handleSelectPreset = async (preset: HumanFirstSpacePreset) => {
    if (creating || importingId) return;
    setNameError(null);
    setErrorMessage(null);
    if (preset.recipeTemplateId && onSpaceImported) {
      const chosenName = name.trim() || preset.label;
      setImportingId(preset.id);
      try {
        const imported = await automationApi.importSpaceRecipe({
          templateId: preset.recipeTemplateId,
          spaceName: chosenName,
        } as never);
        onSpaceImported(imported.space);
        onToast?.(`已创建空间「${imported.space.name}」`);
        setName("");
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "创建空间失败，请重试");
      } finally {
        setImportingId(null);
      }
      return;
    }
    setName(preset.label);
  };

  return (
    <div className="h-full overflow-y-auto bg-surface flex items-center justify-center p-6">
      <div className="w-full max-w-[520px] rounded-card border border-hairline bg-surface p-7 space-y-5">
        <h1 className="font-editorial text-display font-semibold tracking-tight text-ink">
          创建你的第一个空间
        </h1>

        {errorMessage ? (
          <ErrorBanner message={errorMessage} onDismiss={() => setErrorMessage(null)} />
        ) : null}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (creating || importingId) return;
            const clean = name.trim();
            if (!clean) {
              setNameError("请输入空间名称，或直接点选下方场景起步");
              return;
            }
            setCreating(true);
            setNameError(null);
            setErrorMessage(null);
            void onCreateSpace(clean)
              .then(() => setName(""))
              .catch((err) => {
                setErrorMessage(err instanceof Error ? err.message : "创建空间失败，请重试");
              })
              .finally(() => setCreating(false));
          }}
          className="space-y-2"
        >
          <div className="flex items-center gap-2">
            <div className="flex-1 min-w-0">
              <Input
                aria-label="空间名称"
                size="md"
                variant="surface"
                value={name}
                onValueChange={(next) => {
                  setName(next);
                  if (nameError) setNameError(null);
                }}
                placeholder="给第一个空间起个名字…"
                autoFocus
              />
            </div>
            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={creating || importingId !== null}
              className="shrink-0 whitespace-nowrap"
            >
              {creating ? "正在创建…" : "创建空间"}
            </Button>
          </div>
          {nameError ? <p className="text-micro text-danger">{nameError}</p> : null}
        </form>

        <section aria-label="场景起步模板" className="pt-4 border-t border-hairline space-y-2.5">
          <h2 className="text-micro font-medium text-ink-muted">或从场景起步</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {presets.map((preset) => {
              const busy = importingId === preset.id;
              const selected = name.trim() === preset.label;
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={creating || importingId !== null}
                  onClick={() => void handleSelectPreset(preset)}
                  className={`rounded-control border p-2.5 text-left space-y-1 transition-colors cursor-pointer disabled:opacity-50 ${
                    selected
                      ? "border-accent bg-accent-soft"
                      : "border-hairline bg-surface hover:bg-surface-hover"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-caption font-medium text-ink">{preset.label}</span>
                    <Icon
                      name={busy ? "loader" : "arrowRight"}
                      size="sm"
                      className={busy ? "animate-spin text-accent-text shrink-0" : "text-ink-muted shrink-0"}
                    />
                  </div>
                  <p className="text-micro text-ink-secondary line-clamp-1">{preset.summary}</p>
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
