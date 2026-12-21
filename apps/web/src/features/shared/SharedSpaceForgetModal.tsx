import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ShieldSlash, X } from "@/ui/icons";
import { forgetSharedSpace } from "@/api/sharedSpacesApi";
import { queryKeys } from "@/lib/queryKeys";
import type { SharedSpace, SharedSpaceForgetReceipt } from "@/lib/v05Contracts";
import { Button } from "@/ui/Button";
import { IconButton } from "@/ui/IconButton";
import { OverlayModal } from "@/ui/OverlayModal";

export type SharedSpaceForgetReceiptPayload = {
  spaceName: string; receipt: SharedSpaceForgetReceipt; memberNames?: Record<string, string>;
};

export type SharedSpaceForgetModalProps = {
  open: boolean; spaceId: string; spaceName: string; sharedSpace: SharedSpace | null;
  selfPubId?: string | null; initialReceipt?: SharedSpaceForgetReceipt | null;
  onReceiptReady?: (payload: SharedSpaceForgetReceiptPayload) => void;
  onForgotten: () => void; onNotify: (msg: string) => void; onClose: () => void;
};

export type SharedSpaceForgetReceiptModalProps = {
  open: boolean; spaceName: string; receipt: SharedSpaceForgetReceipt | null;
  memberNames?: Record<string, string>; onClose: () => void;
};

export function formatForgetReceiptHeading(spaceName: string, receipt: SharedSpaceForgetReceipt): string {
  return receipt.localPurgeStatus === "Shredded" ? `已完成彻底遗忘 · 「${spaceName}」` : `已提交彻底遗忘申请 · 「${spaceName}」`;
}

function formatPeers(pubIds: readonly string[], names: Map<string, string>, empty: string): string {
  return pubIds.length === 0 ? empty : pubIds.map((id) => names.get(id) ?? id.slice(0, 10)).join("、");
}

export function buildReceiptStateCopy(receipt: SharedSpaceForgetReceipt, names: Map<string, string>) {
  const isShredded = receipt.localPurgeStatus === "Shredded";
  return {
    localTitle: isShredded ? "本地已彻底销毁" : "本地待彻底销毁（存在保留锁）",
    localStatus: isShredded
      ? "本地密钥与投影已彻底销毁（0 字节残留）"
      : "待彻底销毁（存在保留锁）",
    acknowledgedText:
      receipt.acknowledgedPeerPurges.length > 0
        ? `${formatPeers(receipt.acknowledgedPeerPurges, names, "")}（已收到签名销毁回执）`
        : "当前无已回执在线成员",
    pendingOfflineText:
      receipt.pendingOfflinePeers.length > 0
        ? `${formatPeers(receipt.pendingOfflinePeers, names, "")}（离线中，重连后自动执行本地销毁）`
        : "无离线待处理成员",
    evictedText:
      receipt.evictedWithoutRemoteRecall.length > 0
        ? `${formatPeers(receipt.evictedWithoutRemoteRecall, names, "")}（移出前已获取的历史副本无法通过密码学远程召回）`
        : "无历史移出成员；移出前已下载的历史副本无法远程召回。",
  };
}

export function SharedSpaceForgetFourStates({
  phase, localTitle = "本地已彻底销毁", localStatus, acknowledgedText, pendingOfflineText, evictedText,
}: {
  phase: "preview" | "receipt";
  localTitle?: string;
  localStatus: string;
  acknowledgedText: string;
  pendingOfflineText: string;
  evictedText: string;
}) {
  const rows = [
    { key: "shredded", idx: "1", title: localTitle, desc: localStatus, tone: "border-line-danger bg-red-tint" },
    { key: "acknowledged", idx: "2", title: "在线成员已确认回执", desc: acknowledgedText, tone: "border-line bg-surface" },
    { key: "pending", idx: "3", title: "离线成员待重连处理", desc: pendingOfflineText, tone: "border-line bg-surface" },
    { key: "evicted", idx: "4", title: "曾移出成员历史副本无法远程召回", desc: evictedText, tone: "border-line-amber bg-amber-tint" },
  ] as const;

  return (
    <div className="flex flex-col gap-2" data-forget-phase={phase}>
      {rows.map((row) => (
        <div key={row.key} data-outcome={row.key} className={`flex items-start gap-2.5 rounded-row border p-2.5 ${row.tone}`}>
          <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-page font-mono text-micro text-ink-3 shadow-hairline">
            {row.idx}
          </span>
          <div className="min-w-0">
            <div className="text-ui font-medium text-ink">{row.title}</div>
            <p className="mt-0.5 text-meta leading-relaxed text-ink-2">{row.desc}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Standalone hoisted 4-state receipt modal so receipt survives shared-space unmount (`QA B1`). */
export function SharedSpaceForgetReceiptModal({
  open, spaceName, receipt, memberNames, onClose,
}: SharedSpaceForgetReceiptModalProps) {
  if (!open || !receipt) return null;
  const copy = buildReceiptStateCopy(receipt, new Map(Object.entries(memberNames ?? {})));
  const heading = formatForgetReceiptHeading(spaceName, receipt);
  return (
    <OverlayModal open={open} label={heading} maxWidthClass="max-w-[540px]" panelClassName="flex max-h-[84%] flex-col" onClose={onClose}>
      <div className="flex items-center justify-between border-b border-line-soft px-5 py-3.5">
        <div className="flex items-center gap-2">
          <ShieldSlash size={16} className="text-red" />
          <h2 className="text-subhead font-medium text-ink">{heading}</h2>
        </div>
        <IconButton shape="control" aria-label="关闭回执弹窗" onClick={onClose}><X size={15} /></IconButton>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto bg-page px-5 py-4">
        <p className="text-ui leading-relaxed text-ink-2">所有 4 类加密边界状态均已如实记录，你的个人空间与个人长期记忆未受任何影响。</p>
        <SharedSpaceForgetFourStates phase="receipt" {...copy} />
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-line-soft bg-surface px-5 py-3">
        <span className="text-meta text-ink-3">不影响你的任何个人空间</span>
        <Button variant="primary" size="sm" onClick={onClose}>完成并关闭</Button>
      </div>
    </OverlayModal>
  );
}

/** Honest 2-step Leave / Crypto-Shred Forget modal for shared spaces. */
export function SharedSpaceForgetModal(props: SharedSpaceForgetModalProps) {
  if (!props.open) return null;
  return <SharedSpaceForgetDialog {...props} />;
}

function SharedSpaceForgetDialog({
  open, spaceId, spaceName, sharedSpace, selfPubId, initialReceipt = null, onReceiptReady, onForgotten, onNotify, onClose,
}: SharedSpaceForgetModalProps) {
  const queryClient = useQueryClient();
  const [ackChecked, setAckChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<SharedSpaceForgetReceipt | null>(initialReceipt);

  useEffect(() => { setAckChecked(false); setReceipt(initialReceipt); }, [spaceId, initialReceipt]);

  const members = sharedSpace?.members ?? [];
  const nameMap = new Map(members.map((m) => [m.pubId, m.displayName]));
  const otherActive = members.filter((m) => m.status === "active" && m.pubId !== selfPubId).map((m) => m.pubId);
  const evictedPeers = members.filter((m) => m.status === "evicted").map((m) => m.pubId);

  const purgeStaleSpaceQueries = () => {
    queryClient.removeQueries({ queryKey: queryKeys.spaceSnapshot(spaceId) });
    queryClient.removeQueries({ queryKey: queryKeys.sharedSpaceDetail(spaceId) });
  };

  const refreshSpaceLists = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.workspaceBootstrap });
    void queryClient.invalidateQueries({ queryKey: queryKeys.sharedSpaces });
  };

  const handleConfirmForget = async () => {
    if (!ackChecked || busy) return;
    setBusy(true);
    try {
      const res = await forgetSharedSpace(spaceId);
      onReceiptReady?.({ spaceName, receipt: res.receipt, memberNames: Object.fromEntries(nameMap) });
      purgeStaleSpaceQueries();
      if (onReceiptReady) {
        onForgotten();
        onClose();
        refreshSpaceLists();
      } else {
        setReceipt(res.receipt);
      }
      onNotify(
        res.receipt.localPurgeStatus === "Shredded"
          ? `已完成「${spaceName}」的本地彻底遗忘`
          : `已提交「${spaceName}」的彻底遗忘请求（受保留锁约束待销毁）`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "彻底遗忘共享空间失败");
    } finally {
      setBusy(false);
    }
  };

  const handleDone = () => {
    if (receipt) {
      purgeStaleSpaceQueries();
      onForgotten();
      refreshSpaceLists();
    }
    onClose();
  };

  const receiptCopy = receipt ? buildReceiptStateCopy(receipt, nameMap) : null;

  return (
    <OverlayModal open={open} label={`彻底遗忘共享空间 ${spaceName}`} maxWidthClass="max-w-[540px]" panelClassName="flex max-h-[84%] flex-col" onClose={handleDone}>
      <div className="flex items-center justify-between border-b border-line-soft px-5 py-3.5">
        <div className="flex items-center gap-2">
          <ShieldSlash size={16} className="text-red" />
          <h2 className="text-subhead font-medium text-ink">
            {receipt ? formatForgetReceiptHeading(spaceName, receipt) : `离开并彻底遗忘「${spaceName}」`}
          </h2>
        </div>
        <IconButton shape="control" aria-label="关闭弹窗" onClick={handleDone}><X size={15} /></IconButton>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto bg-page px-5 py-4">
        {!receiptCopy ? (
          <>
            <p className="text-ui leading-relaxed text-ink-2">
              执行彻底遗忘将立即销毁本机密钥与本地副本，并向空间内其他成员发出签名销毁指令。以下 4 项结果将按真实加密边界分别生效：
            </p>
            <SharedSpaceForgetFourStates
              phase="preview"
              localStatus="本地密钥与投影将立即彻底销毁（0 字节残留），不影响你的个人空间。"
              acknowledgedText={otherActive.length > 0 ? `${formatPeers(otherActive, nameMap, "")}（在线节点将实时接收并返回签名销毁回执）` : "当前无其他在线成员"}
              pendingOfflineText="若成员当前离线，将在重新连接后自动执行本地销毁。"
              evictedText={evictedPeers.length > 0 ? `${formatPeers(evictedPeers, nameMap, "")}（移出前已获取的历史副本无法通过密码学远程召回）` : "无历史移出成员；任何曾移出成员在移出前已下载的副本均无法远程召回。"}
            />
            <label className="flex cursor-pointer items-start gap-2.5 rounded-row border border-line bg-canvas p-3 text-meta leading-relaxed text-ink-2">
              <input type="checkbox" checked={ackChecked} onChange={(e) => setAckChecked(e.target.checked)} className="mt-0.5 shrink-0 accent-accent" />
              <span>我已了解本机副本将不可恢复，且曾移出成员在移出前已下载的历史副本无法通过密码学远程召回。</span>
            </label>
          </>
        ) : (
          <>
            <p className="text-ui leading-relaxed text-ink-2">所有 4 类加密边界状态均已如实记录，你的个人空间与个人长期记忆未受任何影响。</p>
            <SharedSpaceForgetFourStates phase="receipt" {...receiptCopy} />
          </>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-line-soft bg-surface px-5 py-3">
        <span className="text-meta text-ink-3">不影响你的任何个人空间</span>
        {!receipt ? (
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={onClose}>取消</Button>
            <Button variant="danger" size="sm" disabled={!ackChecked || busy} onClick={() => void handleConfirmForget()}>
              {busy ? "销毁中…" : "确认彻底遗忘"}
            </Button>
          </div>
        ) : (
          <Button variant="primary" size="sm" onClick={handleDone}>完成并关闭</Button>
        )}
      </div>
    </OverlayModal>
  );
}
