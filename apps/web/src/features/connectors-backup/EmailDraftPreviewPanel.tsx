import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Icon } from "@silan/ui";
import {
  Card,
  CardFooter,
  CardHeader,
  CardPanel,
  CardTitle,
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
  PropertyList,
} from "@silan/ui/components";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import {
  createW3bClient,
  type SilanW3bClient,
  type W3bShredded410Handler,
} from "../../transport/w3b-client.ts";
import type { StagedEmailDraftPreviewView } from "../../transport/w3b-types.ts";
import type { ConnectionMode } from "../../workbench/types.ts";
import { createDemoEmailDraftPreviews, formatBytesCompact } from "./connectors-backup-helpers.ts";

export interface EmailDraftPreviewPanelProps {
  readonly connectionMode: ConnectionMode;
  readonly daemonClient?: SilanDaemonClient;
  readonly w3bClient?: SilanW3bClient;
  readonly onShredded410?: W3bShredded410Handler;
  readonly activeSpaceId: string;
  readonly onNotify: (message: string) => void;
}

/**
 * Email Draft Pre-Send Verification & Sovereign Cancel Panel (Demo 06 Frame + Compartmented Card).
 */
export function EmailDraftPreviewPanel({
  connectionMode,
  daemonClient,
  w3bClient: injectedW3bClient,
  onShredded410,
  activeSpaceId,
  onNotify,
}: EmailDraftPreviewPanelProps) {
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
  const [previews, setPreviews] = useState<readonly StagedEmailDraftPreviewView[]>(() =>
    isLive ? [] : createDemoEmailDraftPreviews(activeSpaceId || "sp_travel_kyoto"),
  );
  const [loading, setLoading] = useState(isLive);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [cancelledNotice, setCancelledNotice] = useState<string | null>(null);

  const loadDraftPreviews = useCallback(async () => {
    if (!isLive) {
      setPreviews(createDemoEmailDraftPreviews(activeSpaceId || "sp_travel_kyoto"));
      setErrorMsg(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    try {
      const accRes = await w3bClient.listConnectorAccounts(activeSpaceId || undefined);
      const mailAccounts = accRes.accounts.filter((a) => a.kind === "email_imap_smtp");
      const loaded: StagedEmailDraftPreviewView[] = [];
      for (const account of mailAccounts) {
        const draftRes = await w3bClient.listConnectorDrafts(account.spaceId, account.id);
        for (const draft of draftRes.drafts) {
          if (
            draft.draftKind !== "email_send" ||
            draft.status === "cancelled" ||
            draft.status === "dispatched"
          ) {
            continue;
          }
          const prevRes = await w3bClient.previewEmailDraft(draft.id, undefined, {
            spaceId: account.spaceId,
          });
          loaded.push(prevRes.preview);
        }
      }
      setPreviews(loaded);
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "读取待发邮件草稿失败"));
    } finally {
      setLoading(false);
    }
  }, [activeSpaceId, isLive, w3bClient]);

  useEffect(() => {
    void loadDraftPreviews();
  }, [loadDraftPreviews]);

  const handleCancelDraft = async (preview: StagedEmailDraftPreviewView) => {
    if (cancellingId) return;
    setCancellingId(preview.draftId);
    setErrorMsg(null);
    try {
      if (!isLive) {
        setPreviews((prev) => prev.filter((item) => item.draftId !== preview.draftId));
        setCancelledNotice(
          `已取消邮件草稿「${preview.subject}」：确认零外发，不会向收件人发送任何邮件。`,
        );
        onNotify("已取消邮件草稿，零外发。");
        return;
      }

      const res = await w3bClient.cancelConnectorDraft(preview.draftId, undefined, {
        spaceId: preview.spaceId,
      });
      setPreviews((prev) => prev.filter((item) => item.draftId !== preview.draftId));
      setCancelledNotice(
        `已取消邮件草稿「${preview.subject}」${res.effectReleased ? "并释放待发锁" : ""}，确认零外发。`,
      );
      onNotify("已安全取消邮件草稿，零外发。");
    } catch (err) {
      const msg = describeDaemonError(err, "取消邮件草稿失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setCancellingId(null);
    }
  };

  return (
    <Frame aria-label="邮件草稿发前核对与安全取消" data-email-draft-panel="">
      <FrameHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <div>
          <FrameTitle>邮件草稿发前脱敏核对</FrameTitle>
          <FrameDescription>
            发送前完整核对收件人、密送、正文与防外泄结论；取消草稿立即释放队列并保证零外发。
          </FrameDescription>
        </div>
        {isLive ? (
          <Button size="sm" variant="ghost" disabled={loading} onClick={() => void loadDraftPreviews()}>
            刷新草稿
          </Button>
        ) : null}
      </FrameHeader>

      {errorMsg ? (
        <FramePanel className="bg-danger-bg px-4 py-2.5">
          <div role="alert" data-email-draft-error="" className="flex items-center gap-2 text-xs text-danger-text">
            <Icon name="alert-circle" size="xs" />
            <span>{errorMsg}</span>
          </div>
        </FramePanel>
      ) : null}

      {cancelledNotice ? (
        <FramePanel className="bg-success-bg px-4 py-2.5">
          <div role="status" data-email-draft-cancelled="" className="flex items-center gap-2 text-xs text-success-text">
            <Icon name="check-circle" size="xs" />
            <span>{cancelledNotice}</span>
          </div>
        </FramePanel>
      ) : null}

      <FramePanel className="flex flex-col gap-3 p-4">
        {loading && previews.length === 0 ? (
          <p className="m-0 py-3 text-center text-xs text-muted-foreground">
            正在核对当前空间的待发邮件草稿…
          </p>
        ) : previews.length === 0 ? (
          <div
            data-email-draft-empty=""
            className="flex items-center justify-center gap-2 py-4 text-xs text-muted-foreground"
          >
            <Icon name="inbox" size="xs" />
            <span>当前没有等待核对的外发邮件草稿。</span>
          </div>
        ) : (
          previews.map((draft) => {
            const propsList = [
              { id: "from", label: "发件账号", value: draft.from },
              { id: "to", label: "收件方", value: draft.to.join("、") || "—" },
              ...(draft.cc.length > 0 ? [{ id: "cc", label: "抄送", value: draft.cc.join("、") }] : []),
            ];
            return (
              <Card
                key={draft.draftId}
                data-email-draft-card={draft.draftId}
                className="gap-3 rounded-xl border-border-hairline bg-card py-4 shadow-none"
              >
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 px-4 pb-0">
                  <CardTitle className="text-sm font-semibold text-foreground">
                    {draft.subject || "（无主题邮件）"}
                  </CardTitle>
                  <Badge
                    variant="soft"
                    tone={draft.leakFirewall.safeToSend ? "neutral" : "danger"}
                    data-email-firewall-badge={draft.draftId}
                  >
                    {draft.leakFirewall.safeToSend
                      ? "私密防外泄核验通过"
                      : "检测到敏感信息，已拦截外发"}
                  </Badge>
                </CardHeader>

                <CardPanel className="flex flex-col gap-2.5 px-4 py-0">
                  <PropertyList items={propsList} />
                  {draft.bcc.length > 0 ? (
                    <div
                      data-email-bcc-row={draft.draftId}
                      className="flex items-center justify-between gap-2 border-t border-border-hairline pt-2 text-xs"
                    >
                      <span className="text-muted-foreground">密送</span>
                      <span className="font-medium text-foreground">{draft.bcc.join("、")}</span>
                    </div>
                  ) : null}

                  <div className="rounded-lg border border-border-hairline bg-muted/35 px-3 py-2.5 text-xs leading-relaxed whitespace-pre-wrap text-foreground/90">
                    {draft.bodyPreview || "（空白正文）"}
                  </div>

                  {draft.attachments.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {draft.attachments.map((att) => (
                        <Badge key={att.filename} variant="outline">
                          {att.filename} · {formatBytesCompact(att.byteLength)}
                        </Badge>
                      ))}
                    </div>
                  ) : null}
                </CardPanel>

                <CardFooter className="flex-wrap items-center justify-between gap-2 border-t border-border-hairline px-4 pt-2.5 pb-0">
                  <span className="text-[11px] text-muted-foreground">
                    外部邮件一旦发出无法撤回，确认前可随时安全取消。
                  </span>
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={cancellingId === draft.draftId}
                    data-cancel-email-draft={draft.draftId}
                    onClick={() => void handleCancelDraft(draft)}
                  >
                    取消草稿（零外发）
                  </Button>
                </CardFooter>
              </Card>
            );
          })
        )}
      </FramePanel>
    </Frame>
  );
}

export default EmailDraftPreviewPanel;
