import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Icon } from "@silan/ui";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import { createW3bClient, type SilanW3bClient, type W3bShredded410Handler } from "../../transport/w3b-client.ts";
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
 * Email Draft Pre-Send Verification & Sovereign Cancel Panel:
 * 1:1 wired to BE-W3:
 * - GET `/api/connectors/accounts`
 * - GET `/api/spaces/:id/connectors/:accountId/drafts`
 * - GET `/api/connectors/drafts/:draftId/preview`
 * - POST `/api/connectors/drafts/:draftId/cancel`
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
          if (draft.draftKind !== "email_send" || draft.status === "cancelled" || draft.status === "dispatched") {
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
        setCancelledNotice(`已取消邮件草稿「${preview.subject}」：确认零外发，不会向收件人发送任何邮件。`);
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
    <section
      className="wb-section-card"
      aria-label="邮件草稿发前核对与安全取消"
      data-email-draft-panel=""
    >
      <div className="w3a-row">
        <div>
          <h2 className="w3a-card-title">邮件草稿发前核对</h2>
          <p className="w3a-card-sub">
            发送前完整展示收件人、主题、正文与安全扫描结论；取消草稿立即释放待发队列且保证零外发。
          </p>
        </div>
        {isLive ? (
          <Button size="sm" variant="ghost" disabled={loading} onClick={() => void loadDraftPreviews()}>
            刷新草稿
          </Button>
        ) : null}
      </div>

      {errorMsg ? (
        <div className="w3a-banner w3a-banner-danger" role="alert" data-email-draft-error="">
          <div className="w3a-banner-left">
            <Icon name="alert-circle" size="xs" />
            <span>{errorMsg}</span>
          </div>
        </div>
      ) : null}

      {cancelledNotice ? (
        <div className="w3a-banner w3a-banner-success" role="status" data-email-draft-cancelled="">
          <div className="w3a-banner-left">
            <Icon name="check-circle" size="xs" />
            <span>{cancelledNotice}</span>
          </div>
        </div>
      ) : null}

      {loading && previews.length === 0 ? (
        <div className="w3a-empty-box">正在核对当前空间的待发邮件草稿…</div>
      ) : previews.length === 0 ? (
        <div className="w3a-empty-box" data-email-draft-empty="">
          <Icon name="inbox" size="sm" />
          <span>当前没有等待核对的外发邮件草稿。</span>
        </div>
      ) : (
        <div className="w3b-panel-stack">
          {previews.map((draft) => (
            <article key={draft.draftId} className="w3b-elevated-card" data-email-draft-card={draft.draftId}>
              <div className="w3a-row">
                <span className="w3a-card-title">{draft.subject || "（无主题邮件）"}</span>
                <Badge
                  variant="soft"
                  tone={draft.leakFirewall.safeToSend ? "neutral" : "danger"}
                  data-email-firewall-badge={draft.draftId}
                >
                  {draft.leakFirewall.safeToSend ? "私密防外泄核验通过" : "检测到敏感信息，已拦截外发"}
                </Badge>
              </div>

              <div className="w3b-kv-list">
                <div className="w3b-kv-row">
                  <span className="w3b-kv-key">发件账号</span>
                  <span className="w3b-kv-val">{draft.from}</span>
                </div>
                <div className="w3b-kv-row">
                  <span className="w3b-kv-key">收件方</span>
                  <span className="w3b-kv-val">{draft.to.join("、") || "—"}</span>
                </div>
                {draft.cc.length > 0 ? (
                  <div className="w3b-kv-row">
                    <span className="w3b-kv-key">抄送</span>
                    <span className="w3b-kv-val">{draft.cc.join("、")}</span>
                  </div>
                ) : null}
                {draft.bcc.length > 0 ? (
                  <div className="w3b-kv-row" data-email-bcc-row={draft.draftId}>
                    <span className="w3b-kv-key">密送</span>
                    <span className="w3b-kv-val">{draft.bcc.join("、")}</span>
                  </div>
                ) : null}
              </div>

              <div className="w3b-email-body-box">{draft.bodyPreview || "（空白正文）"}</div>

              {draft.attachments.length > 0 ? (
                <div className="w3b-pill-strip">
                  {draft.attachments.map((att) => (
                    <Badge key={att.filename} variant="outline">
                      {att.filename} · {formatBytesCompact(att.byteLength)}
                    </Badge>
                  ))}
                </div>
              ) : null}

              <div className="w3b-action-bar">
                <span className="w3a-muted">外部邮件一旦发出无法撤回，确认前可随时安全取消。</span>
                <Button
                  size="sm"
                  variant="secondary"
                  loading={cancellingId === draft.draftId}
                  data-cancel-email-draft={draft.draftId}
                  onClick={() => void handleCancelDraft(draft)}
                >
                  取消草稿（零外发）
                </Button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

export default EmailDraftPreviewPanel;
