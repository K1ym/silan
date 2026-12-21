import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Key, SignOut, UsersThree, Warning, X } from "@/ui/icons";
import { evictSharedSpaceMember, promoteSharedSpaceHost } from "@/api/sharedSpacesApi";
import { useSharedSpaceDetailQuery } from "@/hooks/useV05DomainQueries";
import { queryKeys } from "@/lib/queryKeys";
import { memberInitial } from "@/features/shared/SharedSpaceHeaderChrome";
import { Button } from "@/ui/Button";
import { IconButton } from "@/ui/IconButton";
import { OverlaySheet } from "@/ui/OverlaySheet";
import { cn } from "@/lib/cn";

export type SharedSpaceMembersDrawerProps = {
  open: boolean;
  spaceId: string;
  spaceName: string;
  onOpenInvite: () => void;
  onOpenForget: () => void;
  onNotify: (msg: string) => void;
  onClose: () => void;
};

export function SharedSpaceMembersDrawer(props: SharedSpaceMembersDrawerProps) {
  if (!props.open) return null;
  return <SharedSpaceMembersSheet {...props} />;
}

function SharedSpaceMembersSheet({
  open, spaceId, spaceName, onOpenInvite, onOpenForget, onNotify, onClose,
}: SharedSpaceMembersDrawerProps) {
  const queryClient = useQueryClient();
  const detailQuery = useSharedSpaceDetailQuery(spaceId, { enabled: open });
  const [confirmEvictPubId, setConfirmEvictPubId] = useState<string | null>(null);
  const [confirmPromote, setConfirmPromote] = useState(false);
  const [evictNotice, setEvictNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const shared = detailQuery.data?.sharedSpace ?? null;
  const selfPubId = detailQuery.data?.selfIdentity.pubId ?? null;
  const activeMembers = (shared?.members ?? []).filter((m) => m.status === "active");
  const evictedMembers = (shared?.members ?? []).filter((m) => m.status === "evicted");
  const selfMember = activeMembers.find((m) => m.pubId === selfPubId) ?? null;
  const selfIsHost = Boolean(shared && selfPubId && shared.hostPubId === selfPubId);

  const handleConfirmEvict = async (pubId: string, displayName: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await evictSharedSpaceMember(spaceId, { pubId, reason: "host_removed_member" });
      setConfirmEvictPubId(null);
      setEvictNotice(
        `已移出「${displayName}」并将密钥轮换至代次 #${res.keyEpoch}。后续增量对方已无法解密；移出前已下载的历史副本无法通过密码学远程召回。`,
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.sharedSpaceDetail(spaceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.sharedSpaces }),
      ]);
      onNotify(`已移出 ${displayName} 并轮换空间密钥至 #${res.keyEpoch}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "移出成员失败");
    } finally {
      setBusy(false);
    }
  };

  const handlePromoteSelf = async () => {
    if (busy || !selfPubId) return;
    setBusy(true);
    try {
      const res = await promoteSharedSpaceHost(spaceId, { newHostPubId: selfPubId, reason: "offline_host_manual_takeover" });
      setConfirmPromote(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.sharedSpaceDetail(spaceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.sharedSpaces }),
        queryClient.invalidateQueries({ queryKey: queryKeys.workspaceBootstrap }),
      ]);
      onNotify(`已将本机接管为新主持者，空间密钥轮换至 #${res.sharedSpace.keyEpoch}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "接管空间主持者失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <OverlaySheet open={open} side="right" label={`${spaceName} 成员与密钥边界`} className="w-[388px] max-w-[92vw]" onClose={onClose}>
      <div className="mat-sheet flex h-full flex-col overflow-hidden rounded-sheet">
        <div className="mat-sheet-header flex h-[52px] shrink-0 items-center justify-between border-b border-line-soft px-4">
          <div className="flex items-center gap-2">
            <UsersThree size={16} className="text-accent-ink" />
            <h2 className="text-ui font-medium text-ink">成员与密钥边界</h2>
          </div>
          <IconButton shape="control" aria-label="关闭成员抽屉" onClick={onClose}><X size={14} /></IconButton>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto bg-page p-4">
          {detailQuery.isLoading ? (
            <div className="py-10 text-center text-meta text-ink-3">正在读取共享空间成员状态…</div>
          ) : !shared ? (
            <div className="rounded-row border border-line bg-canvas p-3 text-meta text-ink-3">
              暂未获取到共享空间详情，请稍后重试。
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between rounded-row border border-line bg-canvas px-3.5 py-2.5">
                <div>
                  <div className="text-micro text-ink-3">成员规模（上限 {shared.maxMembers} 人）</div>
                  <div className="mt-0.5 text-ui font-medium text-ink tabular-nums">{activeMembers.length} / {shared.maxMembers} 位活跃成员</div>
                </div>
                <div className="text-right">
                  <div className="text-micro text-ink-3">当前空间密钥</div>
                  <div className="mt-0.5 inline-flex items-center gap-1 font-mono text-meta text-ink tabular-nums">
                    <Key size={12} className="text-accent-ink" />
                    <span>代次 #{shared.keyEpoch}</span>
                  </div>
                </div>
              </div>

              {evictNotice && (
                <div role="status" className="rounded-row border border-line-amber bg-amber-tint p-3 text-meta leading-relaxed text-ink-2">
                  <div className="font-medium text-ink">密钥已完成轮换</div>
                  <p className="mt-0.5">{evictNotice}</p>
                </div>
              )}

              <div className="flex flex-col gap-2">
                {activeMembers.map((m) => {
                  const isHost = m.role === "host" || m.pubId === shared.hostPubId;
                  const isSelf = m.pubId === selfPubId;
                  const canEvict = selfIsHost && !isSelf;
                  const askingEvict = confirmEvictPubId === m.pubId;
                  return (
                    <div key={m.pubId} className="rounded-row border border-line bg-surface p-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-full text-meta font-medium", isHost ? "bg-accent-tint text-accent-ink" : "bg-inset text-ink-2")}>
                            {memberInitial(m.displayName)}
                          </span>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-ui font-medium text-ink">{m.displayName}{isSelf ? "（本机）" : ""}</span>
                              <span className={cn("rounded-badge px-1.5 py-0.5 text-micro font-medium", isHost ? "bg-accent-tint text-accent-ink" : "bg-inset text-ink-3")}>
                                {isHost ? "空间主持者" : "空间成员"}
                              </span>
                            </div>
                            <div className="mt-0.5 font-mono text-micro text-ink-3 tabular-nums">
                              已确认代次 #{m.keyEpochAck} · 序号 {m.lastAckedSeq}
                            </div>
                          </div>
                        </div>
                        {canEvict && !askingEvict && (
                          <Button variant="quiet" size="xs" onClick={() => setConfirmEvictPubId(m.pubId)}>移出</Button>
                        )}
                      </div>

                      {askingEvict && (
                        <div role="alertdialog" aria-label={`确认移出 ${m.displayName}`} className="mt-2.5 rounded-control border border-line-danger bg-red-tint p-2.5 text-meta leading-relaxed text-ink-2">
                          <p>
                            确认移出 <strong className="text-ink">{m.displayName}</strong>？移出后空间密钥立即轮换至 <strong className="text-ink">代次 #{shared.keyEpoch + 1}</strong>，对方无法解密后续增量；<strong className="text-ink">移出前已下载的历史副本无法远程召回</strong>。
                          </p>
                          <div className="mt-2 flex justify-end gap-1.5">
                            <Button variant="secondary" size="xs" onClick={() => setConfirmEvictPubId(null)}>取消</Button>
                            <Button variant="danger" size="xs" disabled={busy} onClick={() => void handleConfirmEvict(m.pubId, m.displayName)}>
                              {busy ? "轮换中…" : "确认移出并轮换"}
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {evictedMembers.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <span className="text-micro font-medium text-ink-3">历史已移出记录（仅本地留痕）</span>
                  {evictedMembers.map((em) => (
                    <div key={em.pubId} className="rounded-row border border-line-soft bg-canvas p-2.5">
                      <div className="flex items-center justify-between gap-2 text-meta">
                        <span className="text-ink-2">{em.displayName}</span>
                        <span className="rounded-badge bg-inset px-1.5 py-0.5 font-mono text-micro text-ink-3">已移出 · 止于 #{em.keyEpochAck}</span>
                      </div>
                      <p className="mt-1 text-micro text-ink-3">移出前已获取的历史副本无法远程召回，后续增量均不可解密。</p>
                    </div>
                  ))}
                </div>
              )}

              {!selfIsHost && selfMember && (
                <div className="rounded-row border border-line-amber bg-amber-tint p-3">
                  <div className="flex items-start gap-2">
                    <Warning size={15} className="mt-0.5 shrink-0 text-amber" />
                    <div className="min-w-0 flex-1">
                      <div className="text-ui font-medium text-ink">原主持者离线接管逃生舱</div>
                      <p className="mt-0.5 text-meta leading-relaxed text-ink-2">
                        若原空间主持者长期失联，你可以手动将当前设备上的本地副本接管为新主持者，并向其余成员广播新的密钥代次。
                      </p>
                    </div>
                  </div>
                  {!confirmPromote ? (
                    <div className="mt-2.5">
                      <Button variant="primary" size="xs" onClick={() => setConfirmPromote(true)}>
                        将本地副本接管为新主持者
                      </Button>
                    </div>
                  ) : (
                    <div className="mt-2.5 rounded-control border border-line-amber bg-page p-2.5 text-meta text-ink-2">
                      <p>确认接管为 <strong className="text-ink">空间主持者</strong>？本操作将把空间密钥轮换至 <strong className="text-ink">代次 #{shared.keyEpoch + 1}</strong>，并通知在线成员同步。</p>
                      <div className="mt-2 flex justify-end gap-1.5">
                        <Button variant="secondary" size="xs" onClick={() => setConfirmPromote(false)}>取消</Button>
                        <Button variant="primary" size="xs" disabled={busy} onClick={() => void handlePromoteSelf()}>
                          {busy ? "接管中…" : "确认接管并轮换密钥"}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line-soft bg-surface px-4 py-3">
          <Button variant="secondary" size="sm" onClick={() => { onClose(); onOpenInvite(); }}>邀请成员</Button>
          <Button variant="danger" size="sm" onClick={() => { onClose(); onOpenForget(); }}>
            <SignOut size={13} />
            <span>离开 / 彻底遗忘</span>
          </Button>
        </div>
      </div>
    </OverlaySheet>
  );
}
