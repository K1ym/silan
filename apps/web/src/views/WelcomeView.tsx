import { useState, type FormEvent } from "react";
import { Button, Icon, SilanLogo } from "@silan/ui";
import { COVER_WELCOME_VELVET } from "../lib/covers.ts";
import { DaemonApiError, silanApi } from "../transport/api.ts";

export interface WelcomeViewProps {
  readonly onSignedIn: () => Promise<void> | void;
}

export function WelcomeView({ onSignedIn }: WelcomeViewProps) {
  const [token, setToken] = useState("");
  const [revealToken, setRevealToken] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const hasToken = token.trim().length > 0;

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
      if (err instanceof DaemonApiError) {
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
      <main className="relative z-10 flex-1 flex items-end md:items-center px-6 pb-8 md:px-16 md:pb-12">
        <div className="w-full max-w-[400px]">
          <p className="silan-welcome-kicker">THE AGENTIC OS</p>
          <h1 className="silan-welcome-heading mt-3 text-balance">
            去触碰你本该拥有的一切。
          </h1>
          <p className="silan-welcome-sub mt-3 text-ui">
            输入当前实例的访问令牌，回到你的工作现场。
          </p>

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-8 space-y-6">
            <div>
              <label
                htmlFor="silan-welcome-token"
                className="silan-welcome-label block text-micro"
              >
                工作区访问令牌
              </label>
              <div className="silan-welcome-field mt-1 flex items-center gap-2 h-12">
                <input
                  id="silan-welcome-token"
                  aria-label="访问令牌"
                  type={revealToken ? "text" : "password"}
                  value={token}
                  onChange={(e) => {
                    setToken(e.target.value);
                    if (errorMessage) setErrorMessage(null);
                  }}
                  placeholder="粘贴或输入令牌"
                  autoComplete="current-password"
                  disabled={submitting}
                  className="silan-welcome-input flex-1 min-w-0 h-full bg-transparent text-body md:text-ui outline-none"
                />
                <button
                  type="button"
                  aria-label={revealToken ? "隐藏访问令牌" : "显示访问令牌"}
                  onClick={() => setRevealToken((v) => !v)}
                  className="silan-welcome-toggle size-8 shrink-0 inline-flex items-center justify-center cursor-pointer"
                >
                  <Icon name={revealToken ? "eyeOff" : "eye"} size="md" />
                </button>
              </div>
            </div>

            {errorMessage ? (
              <div role="alert" className="silan-welcome-error px-4 py-3 text-caption">
                {errorMessage}
              </div>
            ) : null}

            <div className="flex flex-col sm:flex-row sm:items-center gap-4">
              <button
                type="submit"
                disabled={submitting || !hasToken}
                data-idle={hasToken && !submitting ? "false" : "true"}
                className="silan-welcome-cta h-12 px-6 w-full sm:w-auto text-ui font-medium inline-flex items-center justify-center gap-2 cursor-pointer disabled:cursor-default"
              >
                {submitting ? (
                  <>
                    <Icon name="loader" size="md" className="animate-spin" />
                    正在验证…
                  </>
                ) : (
                  <>
                    <span>进入工作区</span>
                    <Icon name="arrowRight" size="md" />
                  </>
                )}
              </button>
            </div>
          </form>

          <p className="silan-welcome-meta mt-6 text-micro">
            本地优先 · 本机访问自动直通 · 会话仅留存当前浏览器
          </p>
        </div>
      </main>

      {/* Quiet Bottom Colophon (Desktop Left Dark Velvet Zone Only) */}
      <footer className="relative z-10 hidden md:flex items-center px-16 pb-6">
        <span className="silan-welcome-credit text-micro">Silan · 暂且这么叫你</span>
      </footer>
    </div>
  );
}

export interface FirstSpaceOnboardingProps {
  readonly onCreateSpace: (name: string) => Promise<void>;
}

export function FirstSpaceOnboarding({ onCreateSpace }: FirstSpaceOnboardingProps) {
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);

  return (
    <div className="h-full overflow-y-auto bg-surface md:bg-studio flex items-center justify-center p-6">
      <div className="w-full max-w-[424px] rounded-card bg-surface p-8 space-y-6 md:shadow-[var(--shadow-paper)]">
        <div className="space-y-2">
          <h1 className="text-title font-semibold tracking-tight text-ink">创建你的第一个空间</h1>
          <p className="text-caption text-ink-muted">
            一个空间用于承接一件持续推进的事情——你可以挂载本机目录、写作动态笔记、搭建无边画布，并随时唤起 Silan 一起推进。
          </p>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const clean = name.trim();
            if (!clean || creating) return;
            setCreating(true);
            void onCreateSpace(clean)
              .then(() => setName(""))
              .finally(() => setCreating(false));
          }}
          className="space-y-3"
        >
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：个人日常、秋季旅行、新书策划"
            autoFocus
            className="w-full h-12 px-4 rounded-control bg-recessed text-ui text-ink placeholder:text-ink-muted outline-none focus:ring-1 focus:ring-accent focus:bg-surface"
          />
          <Button
            type="submit"
            variant="primary"
            size="md"
            disabled={creating || !name.trim()}
            className="w-full"
          >
            {creating ? "正在创建…" : "创建空间"}
          </Button>
        </form>
      </div>
    </div>
  );
}
