import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Icon, Input } from "@silan/ui";
import {
  CopyField,
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
  SettingsRow,
} from "@silan/ui/components";
import { describeDaemonError } from "../../transport/live-actions.ts";
import type { SilanW5W6Client } from "../../transport/w5w6-client.ts";
import type {
  FederationIdentityCard,
  FederationPeer,
  IncomingClaim,
} from "../../transport/w5w6-types.ts";
import type { ConnectionMode } from "../../workbench/types.ts";

export interface FederationPanelProps {
  connectionMode: ConnectionMode;
  w5w6Client: SilanW5W6Client;
  activeSpaceId: string | null;
  onLocked?: () => void;
  onNotify: (message: string) => void;
}

const DEMO_PEM = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAdGVzdF9mZWRlcmF0aW9uX3B1YmtleV8xMjM0NTY=\n-----END PUBLIC KEY-----";
const DEMO_SHA = "7a4c91e20b3d4f8a1234567890abcdef7a4c91e20b3d4f8a1234567890abcdef";

const DEMO_IDENTITY: FederationIdentityCard = {
  instanceId: "inst_self_7a4c91e2",
  displayName: "我（本机实例）",
  publicKeySpkiPem: DEMO_PEM,
  keyFingerprintSha256: DEMO_SHA,
  protocolVersion: 1,
};

const DEMO_PEERS: readonly FederationPeer[] = [
  {
    peerId: "peer_studio_linxi",
    instanceId: "inst_linxi_01",
    displayName: "林溪的个人 Silan",
    publicKeySpkiPem: DEMO_PEM,
    keyFingerprintSha256: DEMO_SHA,
    endpointUrl: "https://linxi-peer.local.silan",
    allowedSpaceIds: ["sp_travel_kyoto"],
    status: "active",
    createdAtMs: Date.now() - 3 * 86_400_000,
    updatedAtMs: Date.now() - 3 * 86_400_000,
    revokedAtMs: null,
  },
];

const DEMO_INBOX: readonly IncomingClaim[] = [
  {
    claimId: "clm_demo_kyoto_01",
    handoffId: "ho_demo_kyoto_01",
    peerInstanceId: "inst_linxi_01",
    targetSpaceId: "sp_travel_kyoto",
    trustStatus: "peer_asserted",
    status: "pending_review",
    receivedAtMs: Date.now() - 2_400_000,
    reviewedAtMs: null,
    reviewNote: null,
    adoptedNoteId: null,
    envelope: {
      protocolVersion: 1,
      handoffId: "ho_demo_kyoto_01",
      kind: "deliverable",
      senderInstanceId: "inst_linxi_01",
      senderPublicKeyFingerprint: DEMO_SHA,
      recipientInstanceId: "inst_self_7a4c91e2",
      targetSpaceId: "sp_travel_kyoto",
      nonce: "nonce_demo_kyoto_00001",
      sequenceNumber: 1,
      issuedAtMs: Date.now() - 2_400_000,
      expiresAtMs: Date.now() + 86_400_000,
      payload: {
        subject: "四条河原町酒店取消政策确认",
        summary: "酒店前台回复：入住前 48 小时免费取消，含双早房型已保留至本周日 18:00。",
        referenceIds: [],
      },
      payloadDigestSha256: DEMO_SHA,
      signatureBase64: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    },
  },
];

export function FederationPanel({
  connectionMode,
  w5w6Client,
  activeSpaceId,
  onLocked,
  onNotify,
}: FederationPanelProps) {
  const isLive = connectionMode === "live";
  const [identity, setIdentity] = useState<FederationIdentityCard | null>(() =>
    isLive ? null : DEMO_IDENTITY,
  );
  const [peers, setPeers] = useState<readonly FederationPeer[]>(() => (isLive ? [] : DEMO_PEERS));
  const [claims, setClaims] = useState<readonly IncomingClaim[]>(() => (isLive ? [] : DEMO_INBOX));
  const [loading, setLoading] = useState(isLive);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [locking, setLocking] = useState(false);
  const [lockNotice, setLockNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [peerName, setPeerName] = useState("");
  const [peerInstanceId, setPeerInstanceId] = useState("");
  const [peerPublicKey, setPeerPublicKey] = useState("");

  const loadFederation = useCallback(async () => {
    if (!isLive) {
      setIdentity(DEMO_IDENTITY);
      setPeers(DEMO_PEERS);
      setClaims(DEMO_INBOX);
      setErrorMsg(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const [idRes, peersRes, inboxRes] = await Promise.all([
        w5w6Client.getFederationIdentity(),
        w5w6Client.listFederationPeers(),
        w5w6Client.listFederationInbox({ status: "pending_review" }),
      ]);
      setIdentity(idRes.identity);
      setPeers(peersRes.peers);
      setClaims(inboxRes.claims);
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "读取联邦对端与收件箱失败"));
    } finally {
      setLoading(false);
    }
  }, [isLive, w5w6Client]);

  useEffect(() => {
    void loadFederation();
  }, [loadFederation]);

  const handleAddPeer = async () => {
    const cleanName = peerName.trim();
    if (!cleanName) return;
    setBusyId("add_peer");
    setErrorMsg(null);
    try {
      if (!isLive) {
        const now = Date.now();
        const created: FederationPeer = {
          peerId: `peer_demo_${now.toString(36)}`,
          instanceId: peerInstanceId.trim() || `inst_${now.toString(36)}`,
          displayName: cleanName,
          publicKeySpkiPem: peerPublicKey.trim() || DEMO_PEM,
          keyFingerprintSha256: DEMO_SHA,
          endpointUrl: null,
          allowedSpaceIds: activeSpaceId ? [activeSpaceId] : [],
          status: "active",
          createdAtMs: now,
          updatedAtMs: now,
          revokedAtMs: null,
        };
        setPeers((prev) => [created, ...prev]);
        setPeerName("");
        setPeerInstanceId("");
        setPeerPublicKey("");
        onNotify(`已添加联邦对端「${cleanName}」。`);
        return;
      }
      if (!peerInstanceId.trim() || !peerPublicKey.trim()) {
        setErrorMsg("请填写对端实例 ID 与 SPKI PEM 公钥（不含私钥）。");
        return;
      }
      const res = await w5w6Client.registerFederationPeer({
        instanceId: peerInstanceId.trim(),
        displayName: cleanName,
        publicKeySpkiPem: peerPublicKey.trim(),
        allowedSpaceIds: activeSpaceId ? [activeSpaceId] : [],
      });
      setPeers((prev) => [res.peer, ...prev]);
      setPeerName("");
      setPeerInstanceId("");
      setPeerPublicKey("");
      onNotify(`已添加联邦对端「${res.peer.displayName}」。`);
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "添加联邦对端失败"));
    } finally {
      setBusyId(null);
    }
  };

  const handleRevokePeer = async (peer: FederationPeer) => {
    setBusyId(peer.peerId);
    setErrorMsg(null);
    try {
      if (!isLive) {
        setPeers((prev) => prev.filter((p) => p.peerId !== peer.peerId));
        onNotify(`已撤销联邦对端「${peer.displayName}」。`);
        return;
      }
      await w5w6Client.revokeFederationPeer(peer.peerId);
      setPeers((prev) => prev.filter((p) => p.peerId !== peer.peerId));
      onNotify(`已撤销联邦对端「${peer.displayName}」。`);
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "撤销联邦对端失败"));
    } finally {
      setBusyId(null);
    }
  };

  const handleDecideClaim = async (
    claim: IncomingClaim,
    decision: "adopt" | "reject" | "dispute",
  ) => {
    setBusyId(claim.claimId);
    setErrorMsg(null);
    const subject = claim.envelope.payload.subject;
    try {
      if (!isLive) {
        setClaims((prev) => prev.filter((c) => c.claimId !== claim.claimId));
        onNotify(
          decision === "adopt"
            ? `已人工审查并采纳「${subject}」为只读参考笔记。`
            : decision === "reject"
              ? `已驳回来自 ${claim.peerInstanceId} 的来件。`
              : `已标记「${subject}」为待核实争议项。`,
        );
        return;
      }
      await w5w6Client.decideFederationClaim(claim.claimId, {
        decision,
        ...(decision === "adopt" && activeSpaceId ? { targetSpaceId: activeSpaceId } : {}),
      });
      setClaims((prev) => prev.filter((c) => c.claimId !== claim.claimId));
      onNotify(
        decision === "adopt"
          ? `已人工采纳「${subject}」（绝未自动触发任何操作）。`
          : decision === "reject"
            ? `已驳回「${subject}」。`
            : `已将「${subject}」标记为待核实。`,
      );
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "处理联邦来件失败"));
    } finally {
      setBusyId(null);
    }
  };

  const handleLockRamKek = async () => {
    if (locking) return;
    setLocking(true);
    setErrorMsg(null);
    try {
      if (!isLive) {
        setLockNotice("已模拟清空内存 KEK 并锁定本机工作区（离线体验模式）。");
        onNotify("已锁定工作区并清空内存 KEK。");
        return;
      }
      const res = await w5w6Client.lockSystemVault();
      setLockNotice(
        `已清空内存主密钥 KEK（锁代次 #${res.lockEpoch}），当前实例进入安全锁定态。`,
      );
      onNotify("已立即锁定本机密钥保险库并清空内存 KEK。");
      onLocked?.();
    } catch (err) {
      const msg = describeDaemonError(err, "锁定内存 KEK 失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setLocking(false);
    }
  };

  return (
    <div data-federation-panel="" className="flex flex-col gap-5">
      {/* 1. One-Click RAM KEK Lock Card (POST /api/system/lock) */}
      <Frame>
        <FrameHeader>
          <FrameTitle>本机内存密钥锁（RAM KEK）</FrameTitle>
          <FrameDescription>
            离开座位或临时交出设备时，一键清零内存中的解密密钥，已加密数据库立即回到静默密文态。
          </FrameDescription>
        </FrameHeader>
        <FramePanel className="p-0">
          <div className="px-4">
            <SettingsRow
              title="一键锁定并清空内存 KEK"
              description="立即清零 Daemon 进程内存中的 KEK；下次继续工作需重新输入本机口令解锁。"
              control={
                <Button
                  size="sm"
                  variant="danger"
                  loading={locking}
                  leading={<Icon name="lock" size="xs" />}
                  data-system-lock-btn=""
                  onClick={() => void handleLockRamKek()}
                >
                  立即锁定
                </Button>
              }
            />
          </div>
          {lockNotice ? (
            <div
              role="status"
              data-system-lock-receipt=""
              className="border-t border-border-hairline bg-warning-bg px-4 py-2.5 text-xs text-warning-text"
            >
              {lockNotice}
            </div>
          ) : null}
        </FramePanel>
      </Frame>

      {/* 2. Cross-Instance Federation Peers & Read-Only IncomingClaim Inbox */}
      <Frame>
        <FrameHeader className="flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <FrameTitle>跨实例联邦与只读收件箱</FrameTitle>
            <FrameDescription>
              外部 Silan 实例发来的消息一律落入只读收件箱，须由你逐条审查采纳，绝不自动触发任何动作或外发。
            </FrameDescription>
          </div>
          <Badge variant="soft" tone="neutral">
            只读审查 · 零自动执行
          </Badge>
        </FrameHeader>

        <FramePanel className="flex flex-col gap-4 p-4">
          {errorMsg ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded-xl border border-danger-border bg-danger-bg px-3.5 py-2 text-xs text-danger-text"
            >
              <span>{errorMsg}</span>
              <Button size="sm" variant="ghost" onClick={() => void loadFederation()}>
                重试
              </Button>
            </div>
          ) : null}

          {identity ? (
            <SettingsRow
              title={`本机联邦指纹 · ${identity.displayName}`}
              description={`实例 ID：${identity.instanceId} · 仅公开完整 SHA-256 公钥指纹，零私钥外泄。`}
              control={
                <div className="w-full min-w-0 sm:w-64">
                  <CopyField value={identity.keyFingerprintSha256} />
                </div>
              }
            />
          ) : null}

          <div className="grid gap-2 border-t border-border-hairline pt-3 sm:grid-cols-[1fr_1fr_auto]">
            <Input
              size="sm"
              value={peerName}
              onValueChange={setPeerName}
              placeholder="对端称呼（如：伙伴个人实例）"
              aria-label="联邦对端名称"
            />
            <Input
              size="sm"
              value={peerInstanceId}
              onValueChange={setPeerInstanceId}
              placeholder="对端实例 ID（live 必填）"
              aria-label="联邦对端实例 ID"
            />
            <Button
              size="sm"
              variant="secondary"
              loading={busyId === "add_peer"}
              disabled={peerName.trim().length === 0}
              onClick={() => void handleAddPeer()}
            >
              添加对端
            </Button>
          </div>
          {isLive ? (
            <Input
              size="sm"
              value={peerPublicKey}
              onValueChange={setPeerPublicKey}
              placeholder="粘贴对端 SPKI PEM 公钥（-----BEGIN PUBLIC KEY-----...）"
              aria-label="联邦对端公钥"
            />
          ) : null}

          {peers.length > 0 ? (
            <div className="divide-y divide-border-hairline rounded-xl border border-border-hairline px-3.5">
              {peers.map((peer) => (
                <SettingsRow
                  key={peer.peerId}
                  title={peer.displayName}
                  description={peer.endpointUrl || peer.instanceId}
                  control={
                    <div className="flex items-center gap-1.5">
                      <Badge variant="outline">
                        {peer.status === "active" ? "已信任" : "已撤销"}
                      </Badge>
                      {peer.status === "active" ? (
                        <Button
                          size="sm"
                          variant="danger-ghost"
                          disabled={busyId === peer.peerId}
                          onClick={() => void handleRevokePeer(peer)}
                        >
                          撤销
                        </Button>
                      ) : null}
                    </div>
                  }
                />
              ))}
            </div>
          ) : null}

          {/* Read-only IncomingClaim Inbox */}
          <div
            className="flex flex-col gap-2.5 border-t border-border-hairline pt-3"
            data-federation-inbox=""
          >
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-foreground">
                待审查联邦来件（{claims.length}）
              </span>
              <span className="text-muted-foreground">已自动隔离外部指令，仅作只读摘录</span>
            </div>

            {loading ? (
              <p className="m-0 text-xs text-muted-foreground">正在同步联邦收件箱…</p>
            ) : claims.length === 0 ? (
              <p className="m-0 rounded-xl border border-dashed border-border-hairline px-4 py-4 text-center text-xs text-muted-foreground">
                暂无待审查的跨实例来件。
              </p>
            ) : (
              claims.map((claim) => (
                <article
                  key={claim.claimId}
                  data-federation-claim={claim.claimId}
                  className="flex flex-col gap-2 rounded-xl border border-border-hairline bg-muted/35 p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-foreground">
                      {claim.envelope.payload.subject}
                    </span>
                    <Badge variant="outline">来自：{claim.peerInstanceId}</Badge>
                  </div>
                  <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                    {claim.envelope.payload.summary}
                  </p>
                  <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busyId === claim.claimId}
                      onClick={() => void handleDecideClaim(claim, "dispute")}
                    >
                      存疑
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busyId === claim.claimId}
                      onClick={() => void handleDecideClaim(claim, "reject")}
                    >
                      驳回
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      loading={busyId === claim.claimId}
                      data-federation-adopt-btn={claim.claimId}
                      onClick={() => void handleDecideClaim(claim, "adopt")}
                    >
                      审查并采纳
                    </Button>
                  </div>
                </article>
              ))
            )}
          </div>
        </FramePanel>
      </Frame>
    </div>
  );
}
