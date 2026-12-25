import { useCallback, useEffect, useRef, useState } from "react";
import { AlertDialog, Badge, Button, Dialog, Icon, Input, Select } from "@silan/ui";
import { describeDaemonError } from "../../transport/live-actions.ts";
import { isShareWithdrawn409, type SilanW3aClient } from "../../transport/w3a-client.ts";
import type {
  SharedSpace,
  SharedSpaceDetailResponseView,
  SharedSpaceForgetReceipt,
  SharedSpaceInviteResponseView,
  SharedSpaceMember,
  SharedSpaceWithdrawalReceipt,
  SpaceCollaborationSummaryItemView,
} from "../../transport/w3a-types.ts";
import type { ConnectionMode } from "../../workbench/types.ts";
import {
  SHARED_ISOLATION_DISCLOSURE,
  createDemoSharedSpacesBundle,
  formatCollabStatus,
  formatExpiryLabel,
  formatSharedMemberRole,
  formatSharedMemberStatus,
  formatSyncRecordKind,
} from "./spaces-helpers.ts";

export interface SharedSpacePanelProps {
  readonly connectionMode: ConnectionMode;
  readonly client: SilanW3aClient;
  readonly activeSpaceId: string;
  readonly onRefreshSpaces: () => Promise<void>;
  readonly onNotify: (message: string) => void;
}

/**
 * 3–5 Person Shared Space Collaboration & Isolation Panel.
 * 1:1 wired to `/api/shared-spaces*`, `POST /:id/withdraw-share` (BE-W3), `POST /:id/forget`,
 * and `/api/spaces/:id/collaborations`.
 */
export function SharedSpacePanel({
  connectionMode,
  client,
  activeSpaceId,
  onRefreshSpaces,
  onNotify,
}: SharedSpacePanelProps) {
  const isLive = connectionMode === "live";
  const [loading, setLoading] = useState(isLive);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [collabError, setCollabError] = useState<string | null>(null);
  const [sharedSpaces, setSharedSpaces] = useState<readonly SharedSpace[]>(() =>
    isLive ? [] : createDemoSharedSpacesBundle().list.sharedSpaces,
  );
  const [selfPubId, setSelfPubId] = useState<string | null>(() =>
    isLive ? null : (createDemoSharedSpacesBundle().list.selfIdentity?.pubId ?? null),
  );
  const [selectedSpaceId, setSelectedSpaceId] = useState<string>(() =>
    isLive ? "" : (createDemoSharedSpacesBundle().list.sharedSpaces[0]?.spaceId ?? ""),
  );
  const selectedSpaceIdRef = useRef<string>(selectedSpaceId);
  selectedSpaceIdRef.current = selectedSpaceId;

  const [detail, setDetail] = useState<SharedSpaceDetailResponseView | null>(() => {
    if (isLive) return null;
    const bundle = createDemoSharedSpacesBundle();
    const firstId = bundle.list.sharedSpaces[0]?.spaceId ?? "";
    return firstId ? (bundle.detailsById[firstId] ?? null) : null;
  });
  const [collaborations, setCollaborations] = useState<readonly SpaceCollaborationSummaryItemView[]>([]);

  // Create shared space modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newMaxMembers, setNewMaxMembers] = useState("5");

  // Invite & honest receipts
  const [latestInvite, setLatestInvite] = useState<SharedSpaceInviteResponseView | null>(null);
  const [evictionDisclosure, setEvictionDisclosure] = useState<string | null>(null);
  const [withdrawReceipt, setWithdrawReceipt] = useState<SharedSpaceWithdrawalReceipt | null>(null);
  const [forgetReceipt, setForgetReceipt] = useState<SharedSpaceForgetReceipt | null>(null);
  const [pendingEvictMember, setPendingEvictMember] = useState<SharedSpaceMember | null>(null);
  const [withdrawShareConfirmOpen, setWithdrawShareConfirmOpen] = useState(false);
  const [forgetLocalConfirmOpen, setForgetLocalConfirmOpen] = useState(false);

  const loadSharedSpaceDetail = useCallback(
    async (spaceId: string) => {
      if (!spaceId) {
        setDetail(null);
        return;
      }
      if (!isLive) {
        const bundle = createDemoSharedSpacesBundle();
        setDetail(bundle.detailsById[spaceId] ?? null);
        return;
      }
      try {
        const res = await client.getSharedSpaceDetail(spaceId);
        setDetail(res);
        if (res.selfIdentity?.pubId) setSelfPubId(res.selfIdentity.pubId);
      } catch (err) {
        setErrorMsg(
          isShareWithdrawn409(err)
            ? "该共享空间已撤回共享，增量同步已永久停止。"
            : describeDaemonError(err, "读取共享空间详情失败"),
        );
      }
    },
    [client, isLive],
  );

  const loadSharedSpaces = useCallback(async () => {
    if (!isLive) {
      const bundle = createDemoSharedSpacesBundle();
      setSharedSpaces(bundle.list.sharedSpaces);
      setSelfPubId(bundle.list.selfIdentity?.pubId ?? null);
      const firstId = bundle.list.sharedSpaces[0]?.spaceId ?? "";
      setSelectedSpaceId(firstId);
      setDetail(firstId ? (bundle.detailsById[firstId] ?? null) : null);
      setCollaborations(bundle.collaborations);
      setErrorMsg(null);
      setCollabError(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    setCollabError(null);
    try {
      const [listRes, collabSettled] = await Promise.all([
        client.listSharedSpacesFull(),
        activeSpaceId
          ? client.listSpaceCollaborations(activeSpaceId).then(
              (value) => ({ ok: true as const, value }),
              (reason: unknown) => ({ ok: false as const, reason }),
            )
          : Promise.resolve({
              ok: true as const,
              value: { collaborations: [] as readonly SpaceCollaborationSummaryItemView[] },
            }),
      ]);
      const activeList = listRes.sharedSpaces.filter((s) => s.status !== "tombstoned");
      setSharedSpaces(activeList);
      setSelfPubId(listRes.selfIdentity?.pubId ?? null);
      if (collabSettled.ok) {
        setCollaborations(collabSettled.value.collaborations);
      } else {
        setCollaborations([]);
        setCollabError(describeDaemonError(collabSettled.reason, "读取当前空间协作记录失败"));
      }
      const prevSelected = selectedSpaceIdRef.current;
      const targetId =
        activeList.find((s) => s.spaceId === prevSelected)?.spaceId ??
        activeList[0]?.spaceId ??
        "";
      setSelectedSpaceId(targetId);
      if (targetId) {
        await loadSharedSpaceDetail(targetId);
      } else {
        setDetail(null);
      }
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "读取共享空间列表失败"));
    } finally {
      setLoading(false);
    }
  }, [activeSpaceId, client, isLive, loadSharedSpaceDetail]);

  useEffect(() => {
    void loadSharedSpaces();
  }, [loadSharedSpaces]);

  const handleSelectSharedSpace = (spaceId: string) => {
    setSelectedSpaceId(spaceId);
    setLatestInvite(null);
    setEvictionDisclosure(null);
    void loadSharedSpaceDetail(spaceId);
  };

  const handleCreateSharedSpace = async () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    setBusy(true);
    setErrorMsg(null);
    const maxMembers = Math.min(5, Math.max(2, Number(newMaxMembers) || 5));

    try {
      if (!isLive) {
        const now = Date.now();
        const created: SharedSpace = {
          spaceId: `sp_shared_demo_${now}`,
          compartmentId: `cmp_shared_demo_${now}`,
          name: trimmed,
          description: newDesc.trim() || "3–5 人共享交付空间",
          hostPubId: selfPubId ?? "peer_demo_owner_01",
          keyEpoch: 1,
          maxMembers,
          maxSourceDisclosureUnits: 64,
          relayUrl: null,
          allowPrivateLan: false,
          localAllowlist: [],
          status: "active",
          members: [
            {
              pubId: selfPubId ?? "peer_demo_owner_01",
              displayName: "我（本机）",
              ed25519PubB64: "ZGVtb19lZDI1NTE5X2hvc3RfcHViX2tleQ==",
              x25519PubB64: "ZGVtb194MjU1MTlfaG9zdF9wdWJfa2V5",
              role: "host",
              status: "active",
              keyEpochAck: 1,
              lastAckedSeq: 0,
              joinedAtMs: now,
              evictedAtMs: null,
            },
          ],
          createdAtMs: now,
          updatedAtMs: now,
        };
        setSharedSpaces((prev) => [created, ...prev]);
        setSelectedSpaceId(created.spaceId);
        setDetail({ sharedSpace: created, records: [], drafts: [], selfIdentity: { pubId: created.hostPubId } });
        setCreateOpen(false);
        setNewName("");
        setNewDesc("");
        onNotify(`已新建共享空间「${trimmed}」（上限 ${maxMembers} 人）。`);
        return;
      }

      const res = await client.createSharedSpace({
        name: trimmed,
        description: newDesc.trim() || undefined,
        maxMembers,
      });
      setCreateOpen(false);
      setNewName("");
      setNewDesc("");
      setSelectedSpaceId(res.sharedSpace.spaceId);
      selectedSpaceIdRef.current = res.sharedSpace.spaceId;
      await onRefreshSpaces();
      await loadSharedSpaces();
      onNotify(`已新建共享空间「${res.sharedSpace.name}」，可随时生成临时邀请口令。`);
    } catch (err) {
      const msg = describeDaemonError(err, "新建共享空间失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateInvite = async () => {
    if (!detail) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      if (!isLive) {
        setLatestInvite({
          inviteId: `inv_demo_${Date.now()}`,
          inviteToken: "silan-invite-demo-9f42a8c1b7e0",
          expiresAtMs: Date.now() + 5 * 60 * 1000,
          spaceId: detail.sharedSpace.spaceId,
        });
        onNotify("已生成 5 分钟有效的共享空间邀请口令（体验预览）。");
        return;
      }
      const res = await client.createSharedSpaceInvite(detail.sharedSpace.spaceId, { ttlSeconds: 300 });
      setLatestInvite(res);
      onNotify("已生成 5 分钟有效的共享空间邀请口令。");
    } catch (err) {
      const msg = isShareWithdrawn409(err)
        ? "该共享空间已撤回共享，不能再生成新的邀请口令。"
        : describeDaemonError(err, "生成邀请口令失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmEvict = async () => {
    if (!detail || !pendingEvictMember) return;
    const member = pendingEvictMember;
    setPendingEvictMember(null);
    setBusy(true);
    setErrorMsg(null);
    try {
      if (!isLive) {
        const updatedSpace: SharedSpace = {
          ...detail.sharedSpace,
          keyEpoch: detail.sharedSpace.keyEpoch + 1,
          members: detail.sharedSpace.members.map((m) =>
            m.pubId === member.pubId ? { ...m, status: "evicted" as const, evictedAtMs: Date.now() } : m,
          ),
        };
        setDetail({ ...detail, sharedSpace: updatedSpace });
        setSharedSpaces((prev) =>
          prev.map((s) => (s.spaceId === updatedSpace.spaceId ? updatedSpace : s)),
        );
        setEvictionDisclosure(
          `已将「${member.displayName}」移出共享空间并轮换新密钥，其无法再接收新交付物；对方设备上已下载的旧副本无法远程删除。`,
        );
        onNotify(`已移出协作者「${member.displayName}」并更新共享密钥。`);
        return;
      }
      const res = await client.evictSharedSpaceMember(detail.sharedSpace.spaceId, {
        pubId: member.pubId,
        reason: "空间所有者主动移出",
      });
      setEvictionDisclosure(res.honestEvictionDisclosure);
      await loadSharedSpaceDetail(detail.sharedSpace.spaceId);
      await onRefreshSpaces();
      onNotify(`已移出协作者「${member.displayName}」，共享密钥已轮换至第 ${res.keyEpoch} 代。`);
    } catch (err) {
      const msg = isShareWithdrawn409(err)
        ? "该共享空间已撤回共享，无需再单独移出成员。"
        : describeDaemonError(err, `移出「${member.displayName}」失败`);
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  /** BE-W3: Withdraw sharing — rotates key & blocks future sync while keeping local copy intact. */
  const handleConfirmWithdrawShare = async () => {
    if (!detail) return;
    const targetSpace = detail.sharedSpace;
    setWithdrawShareConfirmOpen(false);
    setBusy(true);
    setErrorMsg(null);
    try {
      if (!isLive) {
        const now = Date.now();
        setWithdrawReceipt({
          spaceId: targetSpace.spaceId,
          compartmentId: targetSpace.compartmentId,
          shareWithdrawn: true,
          wholeSpaceWithdrawn: true,
          newKeyEpoch: targetSpace.keyEpoch + 1,
          revokedMemberPubIds: targetSpace.members
            .filter((m) => m.status === "active" && m.pubId !== selfPubId)
            .map((m) => m.pubId),
          incrementalSyncBlocked: true,
          revokedMemberOrShareAtMs: now,
          previouslyDisclosedCannotBeRecalled: true,
          honestBoundaryNote:
            "已撤回共享并轮换密钥：后续增量同步与推送已立即阻断，你的本机历史副本仍完好保留；对方此前已接收的历史副本无法远程收回。",
        });
        setSharedSpaces((prev) => prev.filter((s) => s.spaceId !== targetSpace.spaceId));
        setDetail(null);
        setSelectedSpaceId("");
        setLatestInvite(null);
        onNotify(`已撤回「${targetSpace.name}」的共享同步，本机副本已保留。`);
        return;
      }

      const res = await client.withdrawSharedSpace(targetSpace.spaceId, {
        withdrawWholeSpace: true,
        reason: "空间所有者主动撤回共享",
      });
      setWithdrawReceipt(res.receipt);
      setLatestInvite(null);
      await onRefreshSpaces();
      await loadSharedSpaces();
      onNotify(`已撤回「${targetSpace.name}」的共享同步，本机历史副本保持完好。`);
    } catch (err) {
      const msg = isShareWithdrawn409(err)
        ? "该共享空间此前已完成撤回，增量同步已处于阻断状态。"
        : describeDaemonError(err, "撤回共享失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  /** Physical local erasure of shared space compartment & key (`POST /api/shared-spaces/:id/forget`). */
  const handleConfirmForgetLocal = async () => {
    if (!detail) return;
    const targetSpace = detail.sharedSpace;
    setForgetLocalConfirmOpen(false);
    setBusy(true);
    setErrorMsg(null);
    try {
      if (!isLive) {
        setForgetReceipt({
          spaceId: targetSpace.spaceId,
          compartmentId: targetSpace.compartmentId,
          localPurgeStatus: "Shredded",
          acknowledgedPeerPurges: [],
          pendingOfflinePeers: targetSpace.members
            .filter((m) => m.status === "active" && m.pubId !== selfPubId)
            .map((m) => m.displayName),
          evictedWithoutRemoteRecall: [],
          honestForgetDisclosure:
            "已停止同步并物理清理本机共享空间数据与密钥；其他协作者已离线保存的历史副本无法远程删除。",
          tombstonedAtMs: Date.now(),
        });
        setSharedSpaces((prev) => prev.filter((s) => s.spaceId !== targetSpace.spaceId));
        setDetail(null);
        setSelectedSpaceId("");
        onNotify(`已物理清理本机「${targetSpace.name}」副本。`);
        return;
      }

      const res = await client.forgetSharedSpace(targetSpace.spaceId);
      setForgetReceipt(res.receipt);
      setLatestInvite(null);
      if (res.receipt.localPurgeStatus === "Shredded") {
        client.reportShredded410(
          {
            code: "compartment_shredded",
            error: "Shared space locally shredded",
            compartmentId: res.receipt.compartmentId,
            shreddedSpaceId: res.receipt.spaceId,
          },
          { spaceId: res.receipt.spaceId, compartmentId: res.receipt.compartmentId },
        );
      }
      await onRefreshSpaces();
      await loadSharedSpaces();
      onNotify(`已物理清理本机「${targetSpace.name}」副本与共享密钥。`);
    } catch (err) {
      const msg = describeDaemonError(err, "彻底清理本地共享副本失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  const activeMembers = detail?.sharedSpace.members.filter((m) => m.status === "active") ?? [];
  const isHost = Boolean(detail && selfPubId && detail.sharedSpace.hostPubId === selfPubId);

  return (
    <section
      className="wb-section-card"
      aria-label="共享空间协作与隐私边界管理"
      data-shared-space-panel=""
    >
      <div className="w3a-row">
        <div>
          <h2 className="w3a-card-title">3–5 人共享空间与交付物边界</h2>
          <p className="w3a-card-sub">{SHARED_ISOLATION_DISCLOSURE}</p>
        </div>
        <div className="w3a-page-actions">
          <Button
            size="sm"
            variant="secondary"
            data-create-shared-space-btn=""
            onClick={() => setCreateOpen(true)}
          >
            新建共享空间
          </Button>
          <Button size="sm" variant="ghost" disabled={loading || busy} onClick={() => void loadSharedSpaces()}>
            刷新
          </Button>
        </div>
      </div>

      {errorMsg ? (
        <div className="w3a-banner w3a-banner-danger" role="alert" data-shared-space-error="">
          <div className="w3a-banner-left">
            <Icon name="alert-circle" size="xs" />
            <span>{errorMsg}</span>
          </div>
          <Button size="sm" variant="ghost" onClick={() => void loadSharedSpaces()}>
            重试
          </Button>
        </div>
      ) : null}

      {evictionDisclosure ? (
        <div className="w3a-banner w3a-banner-warn" role="status" data-eviction-disclosure="">
          <div className="w3a-banner-left">
            <Icon name="info" size="xs" />
            <span>{evictionDisclosure}</span>
          </div>
        </div>
      ) : null}

      {withdrawReceipt ? (
        <div className="w3a-banner w3a-banner-warn" role="status" data-share-withdraw-receipt="">
          <div className="w3a-banner-left">
            <Icon name="shield" size="xs" />
            <span>
              共享已撤回（新密钥第 {withdrawReceipt.newKeyEpoch} 代 · 增量同步已阻断）：
              {withdrawReceipt.honestBoundaryNote}
            </span>
          </div>
        </div>
      ) : null}

      {forgetReceipt ? (
        <div className="w3a-banner w3a-banner-success" role="status" data-shared-forget-receipt="">
          <div className="w3a-banner-left">
            <Icon name="check-circle" size="xs" />
            <span>{forgetReceipt.honestForgetDisclosure}</span>
          </div>
        </div>
      ) : null}

      {loading && sharedSpaces.length === 0 ? (
        <p className="w3a-muted">正在读取共享空间与成员状态…</p>
      ) : sharedSpaces.length === 0 ? (
        <div className="w3a-empty-box" data-shared-spaces-empty="">
          <Icon name="layers" size="sm" />
          <span>目前还没有建立 3–5 人共享空间。</span>
          <span>需要和伙伴共写交付物时可随时新建，你的个人记忆与私密记录仍保持本机隔离。</span>
        </div>
      ) : (
        <div className="w3a-stack">
          <div className="w3a-chip-list" role="tablist" aria-label="选择要管理的共享空间">
            {sharedSpaces.map((sp) => {
              const selected = sp.spaceId === selectedSpaceId;
              const activeCount = sp.members.filter((m) => m.status === "active").length;
              return (
                <Button
                  key={sp.spaceId}
                  size="sm"
                  variant={selected ? "primary" : "secondary"}
                  role="tab"
                  aria-selected={selected}
                  data-shared-space-tab={sp.spaceId}
                  onClick={() => handleSelectSharedSpace(sp.spaceId)}
                >
                  {sp.name}（{activeCount}/{sp.maxMembers}）
                </Button>
              );
            })}
          </div>

          {detail ? (
            <div className="w3a-stack" data-shared-space-detail={detail.sharedSpace.spaceId}>
              <div className="w3a-banner" data-shared-boundary-note="">
                <div className="w3a-banner-left">
                  <Icon name="shield" size="xs" />
                  <span>
                    隐私边界：{SHARED_ISOLATION_DISCLOSURE}（当前共享密钥第 {detail.sharedSpace.keyEpoch} 代 ·
                    最多 {detail.sharedSpace.maxMembers} 人协作）
                  </span>
                </div>
              </div>

              <div className="w3a-grid-2">
                {/* Member roster */}
                <div className="w3a-stack-sm">
                  <div className="w3a-row">
                    <span className="w3a-field-label">
                      成员名册（{activeMembers.length} / {detail.sharedSpace.maxMembers} 人）
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy || activeMembers.length >= detail.sharedSpace.maxMembers}
                      data-shared-invite-btn=""
                      onClick={() => void handleGenerateInvite()}
                    >
                      生成邀请口令
                    </Button>
                  </div>

                  {detail.sharedSpace.members.map((member) => (
                    <div
                      key={member.pubId}
                      className="w3a-version-row"
                      data-shared-member={member.pubId}
                    >
                      <div className="w3a-row-nowrap">
                        <span className="w3a-body-text">{member.displayName}</span>
                        <Badge variant="soft" tone={member.role === "host" ? "accent" : "neutral"}>
                          {formatSharedMemberRole(member.role)}
                        </Badge>
                        <Badge variant="outline">{formatSharedMemberStatus(member.status)}</Badge>
                      </div>
                      {isHost && member.role !== "host" && member.status === "active" ? (
                        <Button
                          size="sm"
                          variant="danger-ghost"
                          disabled={busy}
                          data-evict-member-btn={member.pubId}
                          onClick={() => setPendingEvictMember(member)}
                        >
                          移出
                        </Button>
                      ) : null}
                    </div>
                  ))}

                  {latestInvite && latestInvite.spaceId === detail.sharedSpace.spaceId ? (
                    <div className="w3a-timeline-item" data-shared-invite-box="">
                      <div className="w3a-row">
                        <span className="w3a-field-label">一次性邀请口令</span>
                        <span className="w3a-muted">{formatExpiryLabel(latestInvite.expiresAtMs)}</span>
                      </div>
                      <span className="w3a-mono-chip">{latestInvite.inviteToken}</span>
                    </div>
                  ) : null}
                </div>

                {/* Shared deliverables vs private drafts */}
                <div className="w3a-stack-sm">
                  <div className="w3a-row">
                    <span className="w3a-field-label">已约定共享的交付物</span>
                    <span className="w3a-muted">
                      {detail.records.length} 份公开 · {detail.drafts.length} 份仅自己可见草稿
                    </span>
                  </div>

                  {detail.records.length === 0 ? (
                    <div className="w3a-empty-box">
                      <span>尚未向此共享空间发布任何交付物摘录。</span>
                      <span>你可以先在本机拟好草稿，再明确确认发布给协作者。</span>
                    </div>
                  ) : (
                    detail.records.slice(0, 4).map((rec) => (
                      <div key={rec.recordId} className="w3a-timeline-item">
                        <div className="w3a-row">
                          <span className="w3a-card-title">{rec.title}</span>
                          <Badge variant="outline">{formatSyncRecordKind(rec.kind)}</Badge>
                        </div>
                        <p className="w3a-muted">{rec.body}</p>
                      </div>
                    ))
                  )}

                  <div className="w3a-divider" />

                  <div className="w3a-row">
                    <span className="w3a-muted">结束共享或物理清理</span>
                    <div className="w3a-page-actions">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        data-withdraw-share-btn=""
                        onClick={() => setWithdrawShareConfirmOpen(true)}
                      >
                        撤回共享（保留本地副本）
                      </Button>
                      <Button
                        size="sm"
                        variant="danger-ghost"
                        disabled={busy}
                        data-forget-shared-local-btn=""
                        onClick={() => setForgetLocalConfirmOpen(true)}
                      >
                        彻底清理本地副本…
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {collabError ? (
        <>
          <div className="w3a-divider" />
          <div className="w3a-banner w3a-banner-danger" role="alert" data-collab-error="">
            <div className="w3a-banner-left">
              <Icon name="alert-circle" size="xs" />
              <span>{collabError}</span>
            </div>
            <Button size="sm" variant="ghost" onClick={() => void loadSharedSpaces()}>
              重试
            </Button>
          </div>
        </>
      ) : collaborations.length > 0 ? (
        <>
          <div className="w3a-divider" />
          <div className="w3a-stack-sm">
            <span className="w3a-field-label">当前空间的近期协作记录</span>
            {collaborations.slice(0, 4).map((item) => (
              <div key={item.run.id} className="w3a-version-row">
                <div className="w3a-stack-sm">
                  <span className="w3a-body-text">{item.run.goal}</span>
                  <span className="w3a-muted">
                    参与角色：{item.participants.map((p) => p.roleLabel).join("、") || "本机助手"} · 第{" "}
                    {item.run.currentRound}/{item.run.maxRounds} 轮
                  </span>
                </div>
                <Badge variant="soft" tone={item.run.status === "completed" ? "success" : "neutral"}>
                  {formatCollabStatus(item.run.status)}
                </Badge>
              </div>
            ))}
          </div>
        </>
      ) : null}

      {/* Create Shared Space Dialog */}
      <Dialog.Root open={createOpen} onOpenChange={setCreateOpen}>
        <Dialog.Portal>
          <Dialog.Content aria-label="新建 3–5 人共享空间" data-create-shared-dialog="">
            <Dialog.Header>
              <div>
                <Dialog.Title>新建共享空间</Dialog.Title>
                <Dialog.Description>{SHARED_ISOLATION_DISCLOSURE}</Dialog.Description>
              </div>
            </Dialog.Header>
            <Dialog.Body>
              <div className="w3a-stack">
                <div className="w3a-field-col">
                  <label className="w3a-field-label" htmlFor="w3a-shared-name">
                    共享空间名称
                  </label>
                  <Input
                    id="w3a-shared-name"
                    size="sm"
                    value={newName}
                    onValueChange={setNewName}
                    placeholder="例如：周末市集筹备组"
                  />
                </div>
                <div className="w3a-field-col">
                  <label className="w3a-field-label" htmlFor="w3a-shared-desc">
                    协作约定说明（选填）
                  </label>
                  <Input
                    id="w3a-shared-desc"
                    size="sm"
                    value={newDesc}
                    onValueChange={setNewDesc}
                    placeholder="说明大家共同维护哪些交付物"
                  />
                </div>
                <div className="w3a-field-col">
                  <span className="w3a-field-label">人数上限（最多 5 人）</span>
                  <Select.Root
                    value={newMaxMembers}
                    onValueChange={setNewMaxMembers}
                    items={[
                      { value: "2", label: "2 人" },
                      { value: "3", label: "3 人" },
                      { value: "4", label: "4 人" },
                      { value: "5", label: "5 人（推荐上限）" },
                    ]}
                  >
                    <Select.Trigger size="sm" aria-label="共享空间人数上限">
                      <Select.Value />
                    </Select.Trigger>
                    <Select.Portal>
                      <Select.Content>
                        <Select.Item value="2">2 人</Select.Item>
                        <Select.Item value="3">3 人</Select.Item>
                        <Select.Item value="4">4 人</Select.Item>
                        <Select.Item value="5">5 人（推荐上限）</Select.Item>
                      </Select.Content>
                    </Select.Portal>
                  </Select.Root>
                </div>
              </div>
            </Dialog.Body>
            <Dialog.Footer split>
              <Button variant="secondary" onClick={() => setCreateOpen(false)}>
                取消
              </Button>
              <Button
                variant="primary"
                loading={busy}
                disabled={newName.trim().length === 0}
                onClick={() => void handleCreateSharedSpace()}
              >
                创建共享空间
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Evict Member Confirmation */}
      <AlertDialog.Root
        open={pendingEvictMember !== null}
        onOpenChange={(open) => {
          if (!open) setPendingEvictMember(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Content data-evict-confirm-dialog="">
            <AlertDialog.Eyebrow tone="warning">成员移出与密钥轮换</AlertDialog.Eyebrow>
            <AlertDialog.Title>
              确认将「{pendingEvictMember?.displayName ?? ""}」移出当前共享空间？
            </AlertDialog.Title>
            <AlertDialog.Description>
              移出后系统会立即轮换新的共享密钥，对方将无法再收到后续更新；但在移出前对方设备上已保存的历史副本无法远程收回。
            </AlertDialog.Description>
            <AlertDialog.Footer split>
              <AlertDialog.Cancel render={<Button variant="secondary" />}>先不移出</AlertDialog.Cancel>
              <AlertDialog.Action
                render={<Button variant="danger" onClick={() => void handleConfirmEvict()} />}
              >
                确认移出
              </AlertDialog.Action>
            </AlertDialog.Footer>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>

      {/* Withdraw Share Confirmation (Stops sync, preserves local copy) */}
      <AlertDialog.Root open={withdrawShareConfirmOpen} onOpenChange={setWithdrawShareConfirmOpen}>
        <AlertDialog.Portal>
          <AlertDialog.Content data-withdraw-share-dialog="">
            <AlertDialog.Eyebrow tone="warning">撤回共享 · 停止后续同步</AlertDialog.Eyebrow>
            <AlertDialog.Title>
              确认撤回「{detail?.sharedSpace.name ?? ""}」的共享同步？
            </AlertDialog.Title>
            <AlertDialog.Description>
              撤回后会立即轮换密钥并阻断后续所有增量同步，你的本机历史副本会完好保留；其他协作者此前已接收的历史副本无法远程收回或删除。
            </AlertDialog.Description>
            <AlertDialog.Footer split>
              <AlertDialog.Cancel render={<Button variant="secondary" />}>取消</AlertDialog.Cancel>
              <AlertDialog.Action
                render={<Button variant="primary" onClick={() => void handleConfirmWithdrawShare()} />}
              >
                确认撤回共享
              </AlertDialog.Action>
            </AlertDialog.Footer>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>

      {/* Forget Local Shared Space Confirmation (Physical local erasure) */}
      <AlertDialog.Root open={forgetLocalConfirmOpen} onOpenChange={setForgetLocalConfirmOpen}>
        <AlertDialog.Portal>
          <AlertDialog.Content data-forget-shared-local-dialog="">
            <AlertDialog.Eyebrow tone="danger">不可逆 · 彻底清理本地副本与密钥</AlertDialog.Eyebrow>
            <AlertDialog.Title>
              确认物理清理「{detail?.sharedSpace.name ?? ""}」的本地副本？
            </AlertDialog.Title>
            <AlertDialog.Description>
              确认后会立即停止共享同步并从你的设备中物理清除此共享空间的全部记录与密钥，重启亦无法找回。其他协作者设备上先前已离线保存的副本无法远程删除。
            </AlertDialog.Description>
            <AlertDialog.Footer split>
              <AlertDialog.Cancel render={<Button variant="secondary" />}>取消</AlertDialog.Cancel>
              <AlertDialog.Action
                render={<Button variant="danger" onClick={() => void handleConfirmForgetLocal()} />}
              >
                确认物理清理
              </AlertDialog.Action>
            </AlertDialog.Footer>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </section>
  );
}
