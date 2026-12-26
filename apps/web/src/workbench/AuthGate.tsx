import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { SilanLogo } from "@silan/ui/brand";
import { Button, Card, CardFooter, CardHeader, CardPanel, Icon, SecretField } from "@silan/ui/components";

export interface AuthGateProps {
  connectionMessage: string | null;
  connectionError: string | null;
  onSubmitToken: (token: string) => Promise<boolean>;
  onEnterOfflinePreview: () => void;
}

/**
 * Full-page Apple / Craft minimalist local unlock portal.
 * Renders directly on `auth_required` against a real isolated Daemon,
 * preserving full Cookie/CSRF/WS-Ticket authentication with honest 401 Chinese error messaging.
 */
export function AuthGate({
  connectionMessage,
  connectionError,
  onSubmitToken,
  onEnterOfflinePreview,
}: AuthGateProps) {
  const [tokenDraft, setTokenDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const secretWrapRef = useRef<HTMLDivElement | null>(null);

  // [m3] Bind `<label htmlFor="silan-auth-token-field">` directly to SecretField's underlying `<input>`
  useLayoutEffect(() => {
    const input = secretWrapRef.current?.querySelector<HTMLInputElement>("input");
    if (input) {
      input.id = "silan-auth-token-field";
    }
  }, []);

  const errorText =
    connectionError ??
    (connectionMessage &&
    (connectionMessage.includes("未通过验证") ||
      connectionMessage.includes("失败") ||
      connectionMessage.includes("失效"))
      ? connectionMessage
      : null);

  const subtitle =
    !errorText && connectionMessage
      ? connectionMessage
      : "输入本机访问口令后，即可与你的本地空间、动态笔记和受控代理实时同步。";

  const handleSubmit = async (event?: FormEvent) => {
    event?.preventDefault();
    const trimmed = tokenDraft.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      const ok = await onSubmitToken(trimmed);
      if (ok) {
        setTokenDraft("");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-auth-gate=""
      className="flex h-full w-full items-center justify-center bg-surface-app px-4 py-8 text-foreground"
    >
      <Card
        variant="elevated"
        data-auth-dialog=""
        aria-label="连接本机工作区"
        className="w-full max-w-[400px] shadow-card-lifted"
      >
        <CardHeader className="items-center text-center pt-7 pb-4">
          <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-xl border border-border/75 bg-surface-subtle shadow-xs">
            <SilanLogo variant="cobalt" size={24} decorative />
          </div>
          <h1 className="m-0 text-[18px] font-semibold tracking-[-0.015em] text-foreground">
            解锁本机 Silan 工作区
          </h1>
          <p className="m-0 mt-1 text-[13px] leading-relaxed text-muted-foreground">
            {subtitle}
          </p>
        </CardHeader>

        <form onSubmit={(e) => void handleSubmit(e)}>
          <CardPanel className="flex flex-col gap-3.5 pb-5">
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="silan-auth-token-field"
                className="text-xs font-medium text-muted-foreground"
              >
                本机访问口令
              </label>
              <div ref={secretWrapRef}>
                <SecretField
                  value={tokenDraft}
                  onValueChange={setTokenDraft}
                  placeholder="输入本机访问口令…"
                  allowCopy={false}
                  aria-label="本机访问口令"
                  className="h-9.5"
                />
              </div>
            </div>

            {errorText ? (
              <div
                role="alert"
                data-auth-message=""
                className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/8 px-3 py-2 text-xs leading-relaxed text-destructive-foreground"
              >
                <Icon name="alert-circle" size="xs" className="mt-0.5 shrink-0" />
                <span>{errorText}</span>
              </div>
            ) : (
              <span className="sr-only" data-auth-message="">
                {subtitle}
              </span>
            )}

            <Button
              type="submit"
              variant="primary"
              loading={submitting}
              disabled={tokenDraft.trim().length === 0}
              className="mt-1 h-9 w-full justify-center"
            >
              连接工作区
            </Button>
          </CardPanel>

          <CardFooter
            surface="tinted"
            className="flex items-center justify-between text-xs text-muted-foreground"
          >
            <span className="inline-flex items-center gap-1.5">
              <Icon name="lock" size="xs" />
              <span>资料仅保存在本机设备</span>
            </span>
            <button
              type="button"
              onClick={onEnterOfflinePreview}
              className="cursor-pointer font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              离线体验
            </button>
          </CardFooter>
        </form>
      </Card>
    </div>
  );
}
