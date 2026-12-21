import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Copy, QrCode, ShieldCheck, UsersThree, X } from "@/ui/icons";
import { createSharedSpace, createSharedSpaceInvite, joinSharedSpace, joinSharedSpaceAsPeer, listSharedSpaces } from "@/api/sharedSpacesApi";
import { copyText } from "@/lib/copyText";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { queryKeys } from "@/lib/queryKeys";
import type { NodePublicIdentity } from "@/lib/v04Contracts";
import type { JoinSharedSpaceAsPeerInput, SharedSpaceInviteResponse } from "@/lib/v05Contracts";
import type { SpaceItem } from "@/types/domain";
import { Button } from "@/ui/Button";
import { IconButton } from "@/ui/IconButton";
import { Input } from "@/ui/Input";
import { OverlayModal } from "@/ui/OverlayModal";
import { QrCodeSvg } from "@/ui/QrCodeSvg";
import { cn } from "@/lib/cn";

export type SharedSpaceModalTab = "create" | "invite" | "join";
export type SharedSpaceCreateJoinModalProps = {
  open: boolean; initialTab?: SharedSpaceModalTab; initialSpaceId?: string | null;
  spaces: SpaceItem[]; onSelectSpace: (spaceId: string) => void;
  onNotify: (msg: string) => void; onClose: () => void;
};

const fmtTimer = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

export function encodeEnvelopeB64(envelope: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(envelope));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function parsePeerPublicCard(
  raw: string, hostPubId: string | null | undefined, fallbackName: string,
): { pubId: string; displayName: string; ed25519PubB64: string; x25519PubB64: string; endpointUrl?: string } {
  let p: Record<string, unknown>;
  try { p = JSON.parse(raw.trim()) as Record<string, unknown>; } catch { throw new Error("请粘贴成员发来的合法公钥名片 JSON"); }
  const pubId = typeof p.pubId === "string" ? p.pubId.trim() : "";
  const ed25519PubB64 = typeof p.ed25519PubB64 === "string" ? p.ed25519PubB64.trim() : "";
  const x25519PubB64 = typeof p.x25519PubB64 === "string" ? p.x25519PubB64.trim() : "";
  if (!pubId || !ed25519PubB64 || !x25519PubB64) throw new Error("成员公钥名片缺少 pubId / ed25519PubB64 / x25519PubB64");
  if (hostPubId && pubId === hostPubId) throw new Error("不能将本机主持者身份作为新成员重复加入");
  const displayName = (typeof p.displayName === "string" && p.displayName.trim()) || fallbackName.trim() || "成员";
  const endpointUrl = typeof p.endpointUrl === "string" && p.endpointUrl.trim() ? p.endpointUrl.trim() : undefined;
  return { pubId, displayName, ed25519PubB64, x25519PubB64, ...(endpointUrl ? { endpointUrl } : {}) };
}

const INVITE_ONLY_HINT =
  "检测到一次性邀请口令。请先复制上方的「本机成员公钥名片」发送给空间主持者，由主持者在「成员公钥核验与签发入群包」中生成加密入群包后，再将入群包 JSON 粘贴至此完成加入。";

export function parsePeerJoinInput(raw: string): { kind: "peer_bundle"; payload: JoinSharedSpaceAsPeerInput } | { kind: "invite_only"; message: string } {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) {
    if (trimmed.startsWith("slnsh_")) return { kind: "invite_only", message: INVITE_ONLY_HINT };
    throw new Error("请粘贴空间主持者签发的加密入群包 JSON");
  }
  let p: Record<string, unknown>;
  try { p = JSON.parse(trimmed) as Record<string, unknown>; } catch { throw new Error("入群包 JSON 格式不正确，请完整复制主持者发来的内容"); }
  if (typeof p.spaceId === "string" && typeof p.name === "string" && typeof p.hostPubId === "string" && typeof p.hostEd25519PubB64 === "string" && typeof p.hostX25519PubB64 === "string" && typeof p.keyEpoch === "number" && Array.isArray(p.members)) {
    return { kind: "peer_bundle", payload: p as unknown as JoinSharedSpaceAsPeerInput };
  }
  if (typeof p.inviteToken === "string") return { kind: "invite_only", message: INVITE_ONLY_HINT };
  throw new Error("入群包缺少 spaceId / hostPubId / members 等必要字段，请联系主持者重新签发");
}

export function SharedSpaceCreateJoinModal(props: SharedSpaceCreateJoinModalProps) {
  if (!props.open) return null;
  return <SharedSpaceCreateJoinDialog {...props} />;
}

function SharedSpaceCreateJoinDialog({
  open, initialTab = "create", initialSpaceId = null, spaces, onSelectSpace, onNotify, onClose,
}: SharedSpaceCreateJoinModalProps) {
  const queryClient = useQueryClient();
  const activeSharedSpaces = useMemo(() => spaces.filter((s) => s.spaceKind === "shared" && s.lifecycleState !== "archived"), [spaces]);
  const [tab, setTab] = useState<SharedSpaceModalTab>(initialTab);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(""); const [desc, setDesc] = useState("");
  const [maxMembers, setMaxMembers] = useState(5); const [relayEnabled, setRelayEnabled] = useState(false); const [relayUrl, setRelayUrl] = useState("");
  const [targetSpaceId, setTargetSpaceId] = useState(() => (initialSpaceId && activeSharedSpaces.some((s) => s.id === initialSpaceId) ? initialSpaceId : activeSharedSpaces[0]?.id ?? ""));
  const [inviteHint, setInviteHint] = useState(""); const [invite, setInvite] = useState<SharedSpaceInviteResponse | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [peerCardRaw, setPeerCardRaw] = useState(""); const [handoffJson, setHandoffJson] = useState(""); const [admitError, setAdmitError] = useState("");
  const [selfIdentity, setSelfIdentity] = useState<NodePublicIdentity | null>(null);
  const [joinRaw, setJoinRaw] = useState(""); const [joinDisplayName, setJoinDisplayName] = useState(""); const [joinGuidance, setJoinGuidance] = useState("");

  useEffect(() => { setTab(initialTab); }, [initialTab]);
  useEffect(() => { if (!targetSpaceId && activeSharedSpaces[0]) setTargetSpaceId(activeSharedSpaces[0].id); }, [activeSharedSpaces, targetSpaceId]);
  useEffect(() => {
    if (!invite) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [invite]);
  useEffect(() => {
    if (tab !== "join" || selfIdentity) return;
    let alive = true;
    void listSharedSpaces().then((res) => { if (alive) setSelfIdentity(res.selfIdentity); }).catch(() => {});
    return () => { alive = false; };
  }, [tab, selfIdentity]);

  const targetSpace = activeSharedSpaces.find((s) => s.id === targetSpaceId) ?? null;
  const bundleJson = useMemo(() => (invite && targetSpace ? JSON.stringify({
    spaceId: invite.spaceId, name: targetSpace.name, inviteToken: invite.inviteToken, expiresAtMs: invite.expiresAtMs, hostIdentity: invite.hostIdentity,
  }) : ""), [invite, targetSpace]);
  const selfCardJson = useMemo(() => (selfIdentity ? JSON.stringify({
    pubId: selfIdentity.pubId, displayName: joinDisplayName.trim() || "成员",
    ed25519PubB64: selfIdentity.ed25519PubB64, x25519PubB64: selfIdentity.x25519PubB64,
  }) : ""), [selfIdentity, joinDisplayName]);

  const invalidateSpaces = (spaceId?: string) => Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.workspaceBootstrap }),
    queryClient.invalidateQueries({ queryKey: queryKeys.sharedSpaces }),
    ...(spaceId ? [queryClient.invalidateQueries({ queryKey: queryKeys.sharedSpaceDetail(spaceId) })] : []),
  ]);

  const handleCreate = async () => {
    const cleanName = name.trim(), cleanDesc = desc.trim();
    if (!cleanName || busy) return;
    if (redactAllSecrets(`${cleanName}\n${cleanDesc}`).redactedCount > 0) { onNotify("检测到疑似凭据密钥，请勿粘贴进共享空间名称或说明"); return; }
    setBusy(true);
    try {
      const res = await createSharedSpace({ name: cleanName, ...(cleanDesc ? { description: cleanDesc } : {}), maxMembers, relayUrl: relayEnabled && relayUrl.trim() ? relayUrl.trim() : null });
      await invalidateSpaces();
      onSelectSpace(res.space.id); onNotify(`已创建共享空间「${res.space.name}」`); onClose();
    } catch (err) { onNotify(err instanceof Error ? err.message : "创建共享空间失败"); } finally { setBusy(false); }
  };

  const handleMintInvite = async () => {
    if (!targetSpaceId || busy) return;
    setBusy(true); setAdmitError(""); setHandoffJson("");
    try {
      const res = await createSharedSpaceInvite(targetSpaceId, { displayNameHint: inviteHint.trim() || undefined, ttlSeconds: 300 });
      setInvite(res); setNowMs(Date.now()); onNotify("已生成一次性邀请码，仅限本次加入使用");
    } catch (err) { onNotify(err instanceof Error ? err.message : "生成邀请码失败"); } finally { setBusy(false); }
  };

  const handleAdmitPeer = async () => {
    if (!invite || !targetSpaceId || !peerCardRaw.trim() || busy) return;
    setAdmitError("");
    let peer: ReturnType<typeof parsePeerPublicCard>;
    try { peer = parsePeerPublicCard(peerCardRaw, invite.hostIdentity.pubId, inviteHint); }
    catch (err) { const msg = err instanceof Error ? err.message : "公钥名片校验失败"; setAdmitError(msg); onNotify(msg); return; }
    setBusy(true);
    try {
      const res = await joinSharedSpace(targetSpaceId, { inviteToken: invite.inviteToken, ...peer });
      const handoff: JoinSharedSpaceAsPeerInput = {
        spaceId: res.sharedSpace.spaceId, name: res.sharedSpace.name,
        ...(res.sharedSpace.description ? { description: res.sharedSpace.description } : {}),
        hostPubId: invite.hostIdentity.pubId, hostEd25519PubB64: invite.hostIdentity.ed25519PubB64, hostX25519PubB64: invite.hostIdentity.x25519PubB64,
        keyEpoch: res.keyEpoch, ...(res.joinerEnvelope ? { wrappedSpaceKeyB64: encodeEnvelopeB64(res.joinerEnvelope) } : {}),
        members: res.sharedSpace.members, ...(res.sharedSpace.relayUrl ? { relayUrl: res.sharedSpace.relayUrl } : {}),
        allowPrivateLan: res.sharedSpace.allowPrivateLan, localAllowlist: res.sharedSpace.localAllowlist,
      };
      setHandoffJson(JSON.stringify(handoff));
      await invalidateSpaces(targetSpaceId);
      onNotify(`已核验成员「${peer.displayName}」并签发第 #${res.keyEpoch} 代加密入群包`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "签发入群包失败";
      setAdmitError(msg); onNotify(msg);
    } finally { setBusy(false); }
  };

  const handleJoin = async () => {
    const raw = joinRaw.trim();
    if (!raw || busy) return;
    setJoinGuidance("");
    let parsed: ReturnType<typeof parsePeerJoinInput>;
    try { parsed = parsePeerJoinInput(raw); }
    catch (err) { onNotify(err instanceof Error ? err.message : "解析入群包失败"); return; }
    if (parsed.kind === "invite_only") { setJoinGuidance(parsed.message); onNotify("请先将本机公钥名片发给主持者以获取加密入群包"); return; }
    setBusy(true);
    try {
      const joined = await joinSharedSpaceAsPeer(parsed.payload);
      await invalidateSpaces();
      onSelectSpace(joined.space.id); onNotify("已加入共享空间，个人空间与记忆继续保持隔离"); onClose();
    } catch (err) { onNotify(err instanceof Error ? err.message : "加入共享空间失败"); } finally { setBusy(false); }
  };

  const tabs: { id: SharedSpaceModalTab; label: string }[] = [
    { id: "create", label: "创建共享空间" }, { id: "invite", label: "生成一次性邀请码" }, { id: "join", label: "加入共享空间" },
  ];

  return (
    <OverlayModal open={open} label="共享空间 · 创建、邀请与加入" maxWidthClass="max-w-[580px]" panelClassName="flex max-h-[86%] flex-col" onClose={onClose}>
      <div className="flex items-center justify-between border-b border-line-soft px-5 py-3.5">
        <div className="flex items-center gap-2"><UsersThree size={16} className="text-accent-ink" /><h2 className="text-subhead font-medium text-ink">共享空间 · 创建、邀请与加入</h2></div>
        <IconButton shape="control" aria-label="关闭弹窗" onClick={onClose}><X size={15} /></IconButton>
      </div>
      <div role="tablist" className="flex items-center gap-1 border-b border-line-soft bg-surface px-5 py-2">
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
            className={cn("h-7.5 rounded-control px-3 text-ui transition-colors", tab === t.id ? "bg-hover-2 font-medium text-ink" : "text-ink-3 hover:bg-hover hover:text-ink")}>{t.label}</button>
        ))}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto bg-page px-5 py-4">
        {tab === "create" && (
          <>
            <div className="flex flex-col gap-1.5">
              <label className="text-meta font-medium text-ink-2" htmlFor="sh-create-name">共享空间名称</label>
              <Input id="sh-create-name" tone="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="例：产品发布小组、春季选品复盘" />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-meta font-medium text-ink-2" htmlFor="sh-create-desc">简短说明（可选）</label>
              <Input id="sh-create-desc" tone="field" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="说明共同维护的动态笔记或协作范围" />
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-meta font-medium text-ink-2">成员人数上限（2–5 人小团队）</span>
              <div className="grid grid-cols-4 gap-2">
                {[2, 3, 4, 5].map((cap) => (
                  <button key={cap} type="button" onClick={() => setMaxMembers(cap)}
                    className={cn("h-8 rounded-control border text-ui transition-colors", maxMembers === cap ? "border-line-accent bg-accent-tint font-medium text-accent-ink" : "border-line bg-surface text-ink-2 hover:bg-hover")}>{cap} 人</button>
                ))}
              </div>
              <p className="text-micro text-ink-3">仅共享本空间内容，所有成员的个人空间与私密记忆始终严格隔离。</p>
            </div>
            <div className="rounded-row border border-line bg-canvas p-3">
              <div className="flex items-center justify-between gap-3">
                <div><div className="text-ui font-medium text-ink">开启盲中继辅助同步（可选）</div><div className="text-micro text-ink-3">跨网络无法直连时协助转发端到端密文，中继节点无法解密内容</div></div>
                <button type="button" role="switch" aria-checked={relayEnabled} aria-label="开启盲中继辅助同步" onClick={() => setRelayEnabled((v) => !v)}
                  className={cn("relative h-5 w-9 shrink-0 rounded-full transition-colors", relayEnabled ? "bg-accent" : "bg-line-strong")}>
                  <span className={cn("block size-3.5 rounded-full bg-surface shadow-thumb transition-transform", relayEnabled ? "translate-x-4.5" : "translate-x-1")} />
                </button>
              </div>
              {relayEnabled && <Input tone="page" mono uiSize="sm" value={relayUrl} onChange={(e) => setRelayUrl(e.target.value)} placeholder="https://relay.example（留空则使用宿主默认配置）" className="mt-2.5" />}
            </div>
          </>
        )}

        {tab === "invite" && (activeSharedSpaces.length === 0 ? (
          <div className="rounded-row border border-line bg-canvas p-4 text-ui text-ink-2">当前还没有活跃的共享空间，请先在「创建共享空间」标签页中创建一个共享空间。</div>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label className="text-meta font-medium text-ink-2" htmlFor="sh-invite-target">目标共享空间</label>
                <select id="sh-invite-target" value={targetSpaceId} onChange={(e) => { setTargetSpaceId(e.target.value); setInvite(null); setHandoffJson(""); setAdmitError(""); }}
                  className="h-8.5 rounded-control border border-line bg-field px-2.5 text-ui text-ink outline-none focus:border-line-strong">
                  {activeSharedSpaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="text-meta font-medium text-ink-2" htmlFor="sh-invite-hint">对方称呼备注（可选）</label>
                <Input id="sh-invite-hint" tone="field" value={inviteHint} onChange={(e) => setInviteHint(e.target.value)} placeholder="例：林溪" />
              </div>
            </div>
            {invite ? (
              <>
                <div className="grid gap-4 rounded-card border border-line bg-canvas p-3.5 sm:grid-cols-[auto_1fr]">
                  <div className="flex flex-col items-center gap-1.5"><QrCodeSvg value={bundleJson} size={128} label="共享空间邀请二维码" /><span className="text-micro text-ink-3">步骤 1：一次性邀请口令</span></div>
                  <div className="flex min-w-0 flex-col justify-between gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-meta font-medium text-ink-2">一次性邀请口令</span>
                      <span className="rounded-badge bg-amber-tint px-2 py-0.5 font-mono text-micro text-amber tabular-nums">剩余 {fmtTimer(invite.expiresAtMs - nowMs)}</span>
                    </div>
                    <div className="rounded-control border border-line bg-page px-2.5 py-1.5 font-mono text-meta break-all text-ink">{invite.inviteToken}</div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button variant="secondary" size="xs" onClick={() => void copyText(bundleJson).then((ok) => onNotify(ok ? "已复制完整邀请串" : "剪贴板写入不可用"))}><Copy size={12} /><span>复制邀请串</span></Button>
                      <Button variant="quiet" size="xs" disabled={busy} onClick={() => void handleMintInvite()}>刷新口令</Button>
                    </div>
                  </div>
                </div>
                <div className="flex flex-col gap-2 rounded-card border border-line bg-surface p-3.5">
                  <div className="text-meta font-medium text-ink">步骤 2：成员公钥核验与签发入群包</div>
                  <p className="text-micro text-ink-3">请对方在「加入共享空间」页复制「本机成员公钥名片」并粘贴至下方，核验后将轮换密钥并生成专属加密入群包。</p>
                  <textarea rows={3} value={peerCardRaw} onChange={(e) => { setPeerCardRaw(e.target.value); setAdmitError(""); }}
                    placeholder='{"pubId":"pub_...","displayName":"林溪","ed25519PubB64":"...","x25519PubB64":"..."}'
                    className="w-full resize-y rounded-control border border-line bg-field p-2 font-mono text-micro text-ink outline-none focus:border-line-strong" />
                  {admitError && <div role="alert" className="rounded-control border border-line-danger bg-red-tint px-2.5 py-1.5 text-meta text-red">{admitError}</div>}
                  <div className="flex justify-end"><Button variant="primary" size="xs" disabled={busy || !peerCardRaw.trim()} onClick={() => void handleAdmitPeer()}>{busy ? "签发中…" : "核验公钥并签发入群包"}</Button></div>
                  {handoffJson && (
                    <div className="mt-1 grid gap-3 rounded-row border border-line-accent bg-canvas p-3 sm:grid-cols-[auto_1fr]">
                      <QrCodeSvg value={handoffJson} size={116} label="加密入群包二维码" />
                      <div className="flex min-w-0 flex-col justify-between gap-2">
                        <div className="text-meta font-medium text-ink">加密入群包已就绪（请发给新成员）</div>
                        <div className="max-h-16 overflow-y-auto rounded-control border border-line bg-page px-2 py-1 font-mono text-micro break-all text-ink-2">{handoffJson}</div>
                        <div><Button variant="secondary" size="xs" onClick={() => void copyText(handoffJson).then((ok) => onNotify(ok ? "已复制加密入群包" : "剪贴板写入不可用"))}><Copy size={12} /><span>复制加密入群包</span></Button></div>
                      </div>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="flex items-center justify-between rounded-card border border-line bg-canvas p-4">
                <div className="flex items-center gap-2.5 text-ui text-ink-2"><QrCode size={18} className="text-accent-ink" /><span>为「{targetSpace?.name ?? ""}」签发 5 分钟有效的一次性邀请码</span></div>
                <Button variant="primary" size="sm" disabled={busy || !targetSpaceId} onClick={() => void handleMintInvite()}>{busy ? "生成中…" : "生成邀请码"}</Button>
              </div>
            )}
          </>
        ))}

        {tab === "join" && (
          <>
            <div className="flex flex-col gap-2 rounded-card border border-line bg-canvas p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-meta font-medium text-ink">步骤 1：发送本机成员公钥名片给主持者</span>
                <Button variant="secondary" size="xs" disabled={!selfCardJson} onClick={() => void copyText(selfCardJson).then((ok) => onNotify(ok ? "已复制本机成员公钥名片" : "剪贴板写入不可用"))}><Copy size={12} /><span>复制公钥名片</span></Button>
              </div>
              <Input id="sh-join-name" tone="field" value={joinDisplayName} onChange={(e) => setJoinDisplayName(e.target.value)} placeholder="你在该空间显示的称呼（例：小安）" />
              <div className="max-h-16 overflow-y-auto rounded-control border border-line bg-page px-2.5 py-1.5 font-mono text-micro break-all text-ink-3">{selfCardJson || "正在读取本机公钥名片…"}</div>
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-meta font-medium text-ink-2" htmlFor="sh-join-raw">步骤 2：粘贴主持者签发的加密入群包（JSON）</label>
              <textarea id="sh-join-raw" rows={4} value={joinRaw} onChange={(e) => { setJoinRaw(e.target.value); setJoinGuidance(""); }}
                placeholder='{"spaceId":"shspc_...","hostPubId":"...","keyEpoch":2,"wrappedSpaceKeyB64":"...","members":[...]}'
                className="w-full resize-y rounded-control border border-line bg-field p-2.5 font-mono text-meta text-ink outline-none focus:border-line-strong" />
            </div>
            {joinGuidance && <div role="status" className="rounded-row border border-line-amber bg-amber-tint px-3 py-2 text-meta leading-relaxed text-ink">{joinGuidance}</div>}
            <div className="flex items-center gap-2 rounded-row border border-line bg-green-tint px-3 py-2 text-meta text-green"><ShieldCheck size={14} className="shrink-0" /><span>加入后你的个人空间与个人记忆依然完全隔离，不会被其他成员读取。</span></div>
          </>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-line-soft bg-surface px-5 py-3">
        <span className="text-meta text-ink-3">{tab === "create" ? "创建后你将担任本空间的「空间主持者」" : tab === "invite" ? "主持者核验成员公钥后签发加密入群包" : "将以「空间成员」身份安全加入共享空间"}</span>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={onClose}>{tab === "invite" ? "完成" : "取消"}</Button>
          {tab === "create" && <Button variant="primary" size="sm" disabled={!name.trim() || busy} onClick={() => void handleCreate()}>{busy ? "创建中…" : "创建共享空间"}</Button>}
          {tab === "join" && <Button variant="primary" size="sm" disabled={!joinRaw.trim() || busy} onClick={() => void handleJoin()}>{busy ? "加入中…" : "加入共享空间"}</Button>}
        </div>
      </div>
    </OverlayModal>
  );
}
