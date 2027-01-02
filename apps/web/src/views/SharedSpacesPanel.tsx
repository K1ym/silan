import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type {
  SharedSpace, SharedSpaceForgetReceipt, SharedSpaceMember, SharedSpacePrivateDraft,
  SharedSpaceSyncRecord, SharedSpaceWithdrawalReceipt, Space,
} from "@silan/contracts";
import {
  Badge, Button, EmptyState, ErrorBanner, Icon, Input,
  SelectField, Switch, Textarea, type SelectFieldOption,
} from "@silan/ui/components";
import {
  sharedSpacesApi, type CreateSharedSpaceInviteResponse, type JoinSharedSpaceResponse,
  type SharedSpacePublicIdentity, type SharedSpacePullSyncResponse,
} from "../transport/connectors-shared-api.ts";
import { SilanApiError } from "../transport/http.ts";

export interface SharedSpacesPanelProps {
  readonly personalSpaces?: readonly Space[];
  readonly activeSpaceId?: string | null;
  readonly open?: boolean;
  readonly standalone?: boolean;
  readonly onOpenMobileMenu?: () => void;
  readonly onSharedSpacesChanged?: () => void;
  readonly onToast?: (msg: string) => void;
}

const MAX_MEMBERS_OPTIONS: readonly SelectFieldOption[] = [
  { value: "2", label: "最多 2 人" }, { value: "3", label: "最多 3 人" },
  { value: "4", label: "最多 4 人" }, { value: "5", label: "最多 5 人（默认）" },
];
const MEMBER_STATUS_LABEL: Readonly<Record<string, string>> = { active: "活跃", evicted: "已移出", left: "已退出" };
const DRAFT_STATUS_LABEL: Readonly<Record<string, string>> = {
  private: "私密草稿", staged: "待确认发送", published: "已发布共享", cancelled: "已取消",
};

const errMsg = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);
const fmtTime = (ms: number | null | undefined): string => {
  if (!ms || ms <= 0) return "暂无";
  try { return new Date(ms).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }); }
  catch { return "近期"; }
};

function copyText(text: string, notify: (msg: string) => void, label: string): void {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).then(() => notify(`已复制${label}`), () => notify(`无法自动复制${label}`));
  }
}

function encodeJsonBase64(value: unknown): string {
  try {
    const json = JSON.stringify(value);
    return typeof btoa === "function" ? btoa(unescape(encodeURIComponent(json))) : json;
  } catch { return JSON.stringify(value); }
}

function encodeJsonBase64Url(value: unknown): string {
  return encodeJsonBase64(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeBase64UrlToJson(raw: string): Record<string, unknown> | null {
  try {
    const normalized = raw.trim().replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const decoded = typeof atob === "function" ? decodeURIComponent(escape(atob(padded))) : normalized;
    const parsed = JSON.parse(decoded) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export interface ParsedSharedSpaceInvite {
  readonly spaceId: string;
  readonly name: string;
  readonly securityEpoch: number;
  readonly identityCode: string;
  readonly hostEd25519PubB64: string;
  readonly hostX25519PubB64: string;
  readonly wrappedKey: string;
  readonly relayUrl: string;
  readonly inviteToken?: string;
  readonly members: readonly SharedSpaceMember[];
}

export function buildSharedSpaceInviteLink(params: {
  readonly spaceId: string;
  readonly name?: string;
  readonly securityEpoch: number;
  readonly inviteToken?: string;
  readonly hostIdentity?: SharedSpacePublicIdentity | null;
  readonly relayUrl?: string | null;
  readonly members?: readonly SharedSpaceMember[];
  readonly wrappedKey?: string;
}): string {
  const identityCode = params.hostIdentity?.pubId ?? "";
  const payload = {
    spaceId: params.spaceId,
    name: params.name ?? "共享空间",
    securityEpoch: params.securityEpoch,
    identityCode,
    ...(params.hostIdentity?.ed25519PubB64 ? { hostEd25519PubB64: params.hostIdentity.ed25519PubB64 } : {}),
    ...(params.hostIdentity?.x25519PubB64 ? { hostX25519PubB64: params.hostIdentity.x25519PubB64 } : {}),
    ...(params.inviteToken ? { inviteToken: params.inviteToken } : {}),
    ...(params.relayUrl ? { relayUrl: params.relayUrl } : {}),
    ...(params.wrappedKey ? { wrappedSpaceKeyB64: params.wrappedKey } : {}),
    ...(params.members && params.members.length > 0 ? { members: params.members } : {}),
  };
  const code = encodeJsonBase64Url(payload);
  const qs = new URLSearchParams({
    spaceId: params.spaceId,
    securityEpoch: String(params.securityEpoch),
    ...(identityCode ? { identityCode } : {}),
    ...(params.name ? { name: params.name } : {}),
    code,
  });
  return `silan://join?${qs.toString()}`;
}

export function parseSharedSpaceInviteInput(rawInput: string): ParsedSharedSpaceInvite | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  let merged: Record<string, unknown> = {};
  if (/^(?:silan|https?):\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed.replace(/^silan:\/\/join\/?/i, "https://silan.local/join/"));
      const pathCode = u.pathname.replace(/^\/join\/?/i, "").trim();
      const fromPath = pathCode ? decodeBase64UrlToJson(pathCode) : null;
      if (fromPath) merged = { ...merged, ...fromPath };
      const codeParam = u.searchParams.get("code");
      const fromCode = codeParam ? decodeBase64UrlToJson(codeParam) : null;
      if (fromCode) merged = { ...merged, ...fromCode };
      for (const [k, v] of u.searchParams.entries()) if (k !== "code" && v) merged[k] = v;
    } catch { return null; }
  } else if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      merged = parsed as Record<string, unknown>;
    } catch { return null; }
  } else {
    const decoded = decodeBase64UrlToJson(trimmed);
    if (!decoded) return null;
    merged = decoded;
  }

  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const spaceId = str(merged.spaceId);
  const identityCode = str(merged.identityCode) || str(merged.hostPubId);
  const securityEpoch = Math.max(1, Number(merged.securityEpoch ?? merged.keyEpoch ?? 1) || 1);
  if (!spaceId || !identityCode) return null;

  const name = str(merged.name) || `共享空间 ${spaceId.slice(-6)}`;
  const fallbackKeyB64 = typeof btoa === "function" ? btoa(identityCode.padEnd(32, "0").slice(0, 32)) : "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
  const hostEd25519PubB64 = str(merged.hostEd25519PubB64) || str(merged.ed25519) || fallbackKeyB64;
  const hostX25519PubB64 = str(merged.hostX25519PubB64) || str(merged.x25519) || fallbackKeyB64;
  const wrappedKey = str(merged.wrappedSpaceKeyB64) || str(merged.spaceKeyHex);
  const relayUrl = str(merged.relayUrl);
  const inviteToken = str(merged.inviteToken) || str(merged.token) || undefined;
  const members: SharedSpaceMember[] =
    Array.isArray(merged.members) && merged.members.length > 0
      ? (merged.members as SharedSpaceMember[])
      : [{ pubId: identityCode, displayName: "空间房主", ed25519PubB64: hostEd25519PubB64, x25519PubB64: hostX25519PubB64, role: "host", status: "active", keyEpochAck: securityEpoch, lastAckedSeq: 0, joinedAtMs: Date.now(), evictedAtMs: null }];
  return { spaceId, name, securityEpoch, identityCode, hostEd25519PubB64, hostX25519PubB64, wrappedKey, relayUrl, ...(inviteToken ? { inviteToken } : {}), members };
}

function LabeledSelect({ label, ariaLabel, value, onValueChange, options, labelClassName }: {
  readonly label: string; readonly ariaLabel: string; readonly value: string;
  readonly onValueChange: (val: string) => void; readonly options: readonly SelectFieldOption[];
  readonly labelClassName?: string;
}) {
  return (
    <div className="space-y-1">
      <span className={labelClassName ?? "block text-caption font-medium text-ink-secondary"}>{label}</span>
      <SelectField ariaLabel={ariaLabel} value={value} onValueChange={onValueChange} options={options} />
    </div>
  );
}

function HandshakeDisclosure({
  open, onToggle, summary, action, keepMounted = false, surfaceBg = false, children,
}: {
  readonly open: boolean; readonly onToggle: () => void; readonly summary?: string;
  readonly action?: ReactNode; readonly keepMounted?: boolean; readonly surfaceBg?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className={`${surfaceBg ? "rounded-sm bg-surface p-3" : "rounded-control bg-recessed px-4 py-3"} space-y-2`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" aria-expanded={open} onClick={onToggle} className="inline-flex items-center gap-2 text-caption text-ink-secondary hover:text-ink transition-colors cursor-pointer">
          <Icon name={open ? "chevronDown" : "chevronRight"} size="sm" />
          <span>{open ? "收起身份码核验信息" : "展开身份码核验信息"}</span>
          {summary ? <span className="text-micro text-ink-muted hidden sm:inline">· {summary}</span> : null}
        </button>
        {action}
      </div>
      {keepMounted ? (
        <div className={open ? "pt-2 space-y-3 border-t border-hairline" : "hidden"}>{children}</div>
      ) : open ? (
        <div className="pt-2 space-y-3 border-t border-hairline">{children}</div>
      ) : null}
    </div>
  );
}

const INIT_CREATE = { name: "", displayName: "本机房主", description: "", maxMembers: "5", relayUrl: "", hostEndpointUrl: "", allowPrivateLan: false };
const INIT_PEER = { jsonInput: "", spaceId: "", name: "", hostPubId: "", hostEd25519: "", hostX25519: "", keyEpoch: "2", wrappedKey: "", relayUrl: "", membersJson: "[]" };
const INIT_JOIN = { token: "", pubId: "", displayName: "", ed25519: "", x25519: "", endpoint: "" };

export function SharedSpacesPanel({
  personalSpaces = [], activeSpaceId, open = true, standalone = false,
  onOpenMobileMenu, onSharedSpacesChanged, onToast,
}: SharedSpacesPanelProps) {
  const notify = useCallback((msg: string) => onToast?.(msg), [onToast]);

  const [spaces, setSpaces] = useState<SharedSpace[]>([]);
  const [selfIdentity, setSelfIdentity] = useState<SharedSpacePublicIdentity | null>(null);
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [openPanels, setOpenPanels] = useState({ identity: false, peer: false, host: false, members: false, forget: false });
  const togglePanel = (k: keyof typeof openPanels) => setOpenPanels((p) => ({ ...p, [k]: !p[k] }));
  const [topPanel, setTopPanel] = useState<"none" | "create" | "join-peer">("none");
  const [createForm, setCreateForm] = useState(INIT_CREATE);
  const [peerForm, setPeerForm] = useState(INIT_PEER);
  const [submittingTop, setSubmittingTop] = useState(false);
  const [detail, setDetail] = useState<{ readonly sharedSpace: SharedSpace; readonly records: SharedSpaceSyncRecord[]; readonly drafts: SharedSpacePrivateDraft[] } | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailStateBanner, setDetailStateBanner] = useState<{ readonly tone: "confirm" | "danger"; readonly title: string; readonly message: string } | null>(null);
  const [inviteForm, setInviteForm] = useState({ hint: "", ttl: "300" });
  const [latestInvite, setLatestInvite] = useState<CreateSharedSpaceInviteResponse | null>(null);
  const [showHostJoinForm, setShowHostJoinForm] = useState(false);
  const [joinForm, setJoinForm] = useState(INIT_JOIN);
  const [joinReceipt, setJoinReceipt] = useState<JoinSharedSpaceResponse | null>(null);
  const [lastPull, setLastPull] = useState<SharedSpacePullSyncResponse | null>(null);
  const [confirmEvictPubId, setConfirmEvictPubId] = useState<string | null>(null);
  const [evictReason, setEvictReason] = useState("");
  const [evictionDisclosure, setEvictionDisclosure] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [draftForm, setDraftForm] = useState({ title: "", excerpt: "", sourceSpaceId: activeSpaceId ?? personalSpaces[0]?.id ?? "__default__" });
  const [dangerConfirm, setDangerConfirm] = useState<"none" | "withdraw" | "forget">("none");
  const [withdrawForm, setWithdrawForm] = useState({ targetPubId: "__whole__", reason: "" });
  const [withdrawalReceipt, setWithdrawalReceipt] = useState<SharedSpaceWithdrawalReceipt | null>(null);
  const [forgetReceipt, setForgetReceipt] = useState<SharedSpaceForgetReceipt | null>(null);

  const sourceSpaceOptions = useMemo<SelectFieldOption[]>(() => {
    const personal = personalSpaces.filter((s) => s.spaceKind !== "shared" && s.lifecycleState === "active");
    return [{ value: "__default__", label: "默认个人空间" }, ...personal.map((s) => ({ value: s.id, label: `个人空间 · ${s.name}` }))];
  }, [personalSpaces]);

  const loadList = useCallback(async () => {
    setLoadingList(true); setListError(null);
    try {
      const res = await sharedSpacesApi.listSpaces();
      const list = Array.isArray(res?.sharedSpaces) ? res.sharedSpaces : [];
      setSpaces(list); setSelfIdentity(res?.selfIdentity ?? null);
      setSelectedSpaceId((prev) => (prev && list.some((s) => s.spaceId === prev) ? prev : (list[0]?.spaceId ?? null)));
    } catch (err) { setListError(errMsg(err, "加载端到端加密共享空间失败")); }
    finally { setLoadingList(false); }
  }, []);

  const loadDetail = useCallback(async (spaceId: string) => {
    setLoadingDetail(true); setDetailError(null); setDetailStateBanner(null);
    try {
      const res = await sharedSpacesApi.getSpace(spaceId);
      setDetail({ sharedSpace: res.sharedSpace, records: res.records, drafts: res.drafts });
      setSelfIdentity(res.selfIdentity);
    } catch (err) {
      setDetail(null);
      if (err instanceof SilanApiError && err.status === 409) {
        setDetailStateBanner({
          tone: "confirm", title: "该共享空间已撤回共享（同步已停止）",
          message: "共享已撤回且安全版本已更新：后续更新与拉取已永久停止；撤回前已经同步给其他成员的历史内容无法远程撤回。",
        });
      } else if (err instanceof SilanApiError && err.status === 410) {
        setDetailStateBanner({
          tone: "danger", title: "该共享空间本机已彻底清除",
          message: "本机加密钥匙与本地记录已销毁，此共享空间不再可读取。",
        });
      } else { setDetailError(errMsg(err, "加载共享空间详情失败")); }
    } finally { setLoadingDetail(false); }
  }, []);

  useEffect(() => { if (open) void loadList(); }, [open, loadList]);
  useEffect(() => {
    if (!open || !selectedSpaceId) { setDetail(null); return; }
    setLatestInvite(null); setJoinReceipt(null); setLastPull(null);
    setEvictionDisclosure(null); setConfirmEvictPubId(null); setDangerConfirm("none");
    void loadDetail(selectedSpaceId);
  }, [open, selectedSpaceId, loadDetail]);

  const handleCreateSpace = async () => {
    if (!createForm.name.trim()) return setListError("请填写共享空间名称");
    setSubmittingTop(true); setListError(null);
    try {
      const res = await sharedSpacesApi.createSpace({
        name: createForm.name.trim(), displayName: createForm.displayName.trim() || "本机房主",
        description: createForm.description.trim() || undefined, maxMembers: Number(createForm.maxMembers) || 5,
        relayUrl: createForm.relayUrl.trim() || null, hostEndpointUrl: createForm.hostEndpointUrl.trim() || null,
        allowPrivateLan: createForm.allowPrivateLan,
      });
      setCreateForm(INIT_CREATE); setTopPanel("none"); setWithdrawalReceipt(null); setForgetReceipt(null);
      await loadList(); setSelectedSpaceId(res.sharedSpace.spaceId); onSharedSpacesChanged?.();
      notify(`已创建共享空间「${res.sharedSpace.name}」`);
    } catch (err) { setListError(errMsg(err, "创建共享空间失败")); }
    finally { setSubmittingTop(false); }
  };

  const applyInviteInput = (raw: string) => {
    const parsed = parseSharedSpaceInviteInput(raw);
    if (!parsed) {
      setPeerForm((prev) => ({ ...prev, jsonInput: raw }));
      return false;
    }
    setPeerForm((prev) => ({
      ...prev,
      jsonInput: raw,
      spaceId: parsed.spaceId,
      name: parsed.name,
      hostPubId: parsed.identityCode,
      hostEd25519: parsed.hostEd25519PubB64,
      hostX25519: parsed.hostX25519PubB64,
      keyEpoch: String(parsed.securityEpoch),
      wrappedKey: parsed.wrappedKey || prev.wrappedKey,
      relayUrl: parsed.relayUrl || prev.relayUrl,
      membersJson: JSON.stringify(parsed.members),
    }));
    setListError(null);
    return true;
  };

  const handleJoinAsPeer = async () => {
    const autoParsed = peerForm.jsonInput.trim() ? parseSharedSpaceInviteInput(peerForm.jsonInput) : null;
    const spaceId = peerForm.spaceId.trim() || autoParsed?.spaceId || "";
    const name = peerForm.name.trim() || autoParsed?.name || "";
    const hostPubId = peerForm.hostPubId.trim() || autoParsed?.identityCode || "";
    const hostEd25519 = peerForm.hostEd25519.trim() || autoParsed?.hostEd25519PubB64 || "";
    const hostX25519 = peerForm.hostX25519.trim() || autoParsed?.hostX25519PubB64 || "";
    const keyEpochNum = Math.max(1, Number(peerForm.keyEpoch) || autoParsed?.securityEpoch || 1);

    if (!spaceId || !name || !hostPubId || !hostEd25519 || !hostX25519) {
      return setListError("请粘贴有效的邀请链接 / 邀请码，或展开「手动填写高级参数」补齐信息");
    }
    let members: SharedSpaceMember[] = [];
    try {
      const raw = JSON.parse(peerForm.membersJson || "[]");
      if (Array.isArray(raw) && raw.length > 0) {
        members = raw as SharedSpaceMember[];
      } else if (autoParsed && autoParsed.members.length > 0) {
        members = [...autoParsed.members];
      } else {
        return setListError("初始成员列表至少需包含房主在内的 1 名成员");
      }
    } catch { return setListError("初始成员列表需为合法 JSON 数组"); }
    setSubmittingTop(true); setListError(null);
    try {
      const keyStr = (peerForm.wrappedKey || autoParsed?.wrappedKey || "").trim();
      const isHex64 = /^[0-9a-f]{64}$/i.test(keyStr);
      const res = await sharedSpacesApi.joinAsPeer({
        spaceId, name, hostPubId,
        hostEd25519PubB64: hostEd25519, hostX25519PubB64: hostX25519,
        keyEpoch: keyEpochNum,
        ...(keyStr ? (isHex64 ? { spaceKeyHex: keyStr } : { wrappedSpaceKeyB64: keyStr }) : {}),
        members, relayUrl: (peerForm.relayUrl || autoParsed?.relayUrl || "").trim() || null,
      });
      setPeerForm(INIT_PEER); setTopPanel("none"); await loadList(); setSelectedSpaceId(res.sharedSpace.spaceId);
      onSharedSpacesChanged?.(); notify(`已加入共享空间「${res.sharedSpace.name}」`);
    } catch (err) { setListError(errMsg(err, "加入共享空间失败")); }
    finally { setSubmittingTop(false); }
  };

  const runBusy = async (key: string, fallbackErr: string, fn: () => Promise<void>) => {
    setBusyKey(key); setDetailError(null);
    try { await fn(); }
    catch (err) { setDetailError(errMsg(err, fallbackErr)); }
    finally { setBusyKey(null); }
  };

  const handleCreateInvite = () => detail && runBusy("invite", "生成邀请失败", async () => {
    const res = await sharedSpacesApi.createInvite(detail.sharedSpace.spaceId, {
      ttlSeconds: Math.min(3600, Math.max(30, Number(inviteForm.ttl) || 300)),
      ...(inviteForm.hint.trim() ? { displayNameHint: inviteForm.hint.trim() } : {}),
    });
    setLatestInvite(res); setInviteForm((p) => ({ ...p, hint: "" })); notify("已生成一次性邀请码");
  });

  const handleHostAcceptJoin = () => {
    if (!detail) return;
    if (!joinForm.token.trim() || !joinForm.pubId.trim() || !joinForm.displayName.trim() || !joinForm.ed25519.trim() || !joinForm.x25519.trim()) {
      return setDetailError("请完整填写邀请码、成员昵称与设备身份码核验信息");
    }
    return runBusy("accept-join", "核验邀请并接纳新成员失败", async () => {
      const res = await sharedSpacesApi.joinSpace(detail.sharedSpace.spaceId, {
        inviteToken: joinForm.token.trim(), pubId: joinForm.pubId.trim(), displayName: joinForm.displayName.trim(),
        ed25519PubB64: joinForm.ed25519.trim(), x25519PubB64: joinForm.x25519.trim(),
        ...(joinForm.endpoint.trim() ? { endpointUrl: joinForm.endpoint.trim() } : {}),
      });
      setJoinReceipt(res); setJoinForm(INIT_JOIN); setShowHostJoinForm(false);
      await Promise.all([loadDetail(detail.sharedSpace.spaceId), loadList()]);
      notify(`已接纳新成员，安全版本已更新至 #${res.keyEpoch}`);
    });
  };

  const handlePullSync = () => detail && runBusy("pull", "拉取共享同步失败", async () => {
    const res = await sharedSpacesApi.pullSync(detail.sharedSpace.spaceId);
    setLastPull(res); await loadDetail(detail.sharedSpace.spaceId);
    notify(`同步完成：收到 ${res.pulled} 条加密更新，已入账 ${res.ingested} 条`);
  });

  const handleEvictMember = (m: SharedSpaceMember) => detail && runBusy(`member:${m.pubId}`, "移出成员失败", async () => {
    const res = await sharedSpacesApi.evictMember(detail.sharedSpace.spaceId, {
      pubId: m.pubId, ...(evictReason.trim() ? { reason: evictReason.trim() } : {}),
    });
    setConfirmEvictPubId(null); setEvictReason(""); setEvictionDisclosure(res.honestEvictionDisclosure);
    await Promise.all([loadDetail(detail.sharedSpace.spaceId), loadList()]);
    notify(`已移出「${m.displayName}」，安全版本已更新至 #${res.keyEpoch}`);
  });

  const handleCreateExcerptDraft = () => {
    if (!detail) return;
    if (!draftForm.title.trim() || !draftForm.excerpt.trim()) return setDetailError("请填写片段标题与待分享正文");
    return runBusy("modeb-draft", "创建片段草稿失败", async () => {
      await sharedSpacesApi.createModeBDraft(detail.sharedSpace.spaceId, {
        title: draftForm.title.trim(), excerptText: draftForm.excerpt.trim(),
        ...(draftForm.sourceSpaceId !== "__default__" ? { sourceSpaceId: draftForm.sourceSpaceId } : {}),
        sourceMemoryIds: [],
      });
      setDraftForm((p) => ({ ...p, title: "", excerpt: "" }));
      await loadDetail(detail.sharedSpace.spaceId);
      notify("已保存私密片段草稿（尚未外发）");
    });
  };

  const handlePublishExcerpt = (d: SharedSpacePrivateDraft, humanApproved: boolean) => detail && runBusy(`draft:${d.id}`, "分享片段失败", async () => {
    const res = await sharedSpacesApi.publishExcerpt(detail.sharedSpace.spaceId, { draftId: d.id, humanApproved });
    await loadDetail(detail.sharedSpace.spaceId);
    notify(humanApproved ? `已确认分享片段（共享序号 #${res.spaceSeq ?? "已记录"}）` : `已暂存待审（预留披露额度 ${res.reservedUnits ?? 1} 单位）`);
  });

  const handleWithdrawShare = () => detail && runBusy("withdraw", "撤回共享失败", async () => {
    const isWhole = withdrawForm.targetPubId === "__whole__";
    const res = await sharedSpacesApi.withdrawShare(detail.sharedSpace.spaceId, {
      ...(isWhole ? { withdrawWholeSpace: true } : { targetPubId: withdrawForm.targetPubId }),
      ...(withdrawForm.reason.trim() ? { reason: withdrawForm.reason.trim() } : {}),
    });
    setWithdrawalReceipt(res.receipt); setDangerConfirm("none"); setWithdrawForm({ targetPubId: "__whole__", reason: "" });
    await loadList();
    if (res.receipt.wholeSpaceWithdrawn) {
      setDetail(null);
      setDetailStateBanner({ tone: "confirm", title: "已撤回整个共享空间（后续同步已停止）", message: res.receipt.honestBoundaryNote });
    } else { await loadDetail(detail.sharedSpace.spaceId); }
    onSharedSpacesChanged?.(); notify(`已撤回共享，安全版本更新至 #${res.receipt.newKeyEpoch}`);
  });

  const handleForgetSpace = () => {
    const targetId = detail?.sharedSpace.spaceId ?? selectedSpaceId;
    if (!targetId) return;
    return runBusy("forget", "执行共享空间遗忘失败", async () => {
      const res = await sharedSpacesApi.forgetSpace(targetId);
      setForgetReceipt(res.receipt); setDangerConfirm("none"); setDetail(null);
      await loadList(); onSharedSpacesChanged?.();
      notify(res.receipt.localPurgeStatus === "Shredded" ? "本机已彻底清除该共享空间" : "已发起本机清除，等待收尾确认");
    });
  };

  const activeSpace = detail?.sharedSpace ?? null;
  const isSelfHost = Boolean(activeSpace && selfIdentity && activeSpace.hostPubId === selfIdentity.pubId);
  const withdrawTargetOptions = useMemo<SelectFieldOption[]>(() => {
    const base: SelectFieldOption[] = [{ value: "__whole__", label: "撤回整个空间的全部共享" }];
    if (!activeSpace || !isSelfHost || !selfIdentity) return base;
    for (const m of activeSpace.members) {
      if (m.status === "active" && m.pubId !== selfIdentity.pubId) base.push({ value: m.pubId, label: `仅撤回成员：${m.displayName}` });
    }
    return base;
  }, [activeSpace, isSelfHost, selfIdentity]);

  const topActions = (
    <div className="flex flex-wrap items-center gap-2 shrink-0">
      <Button variant="secondary" size="xs" onClick={() => setTopPanel((p) => (p === "join-peer" ? "none" : "join-peer"))}>
        <Icon name="link" size="sm" />{topPanel === "join-peer" ? "收起加入" : "作为成员加入"}
      </Button>
      <Button variant="primary" size="xs" onClick={() => setTopPanel((p) => (p === "create" ? "none" : "create"))}>
        <Icon name={topPanel === "create" ? "x" : "plus"} size="sm" />{topPanel === "create" ? "收起新建" : "新建共享空间"}
      </Button>
    </div>
  );

  const panelBody = (
    <div className="space-y-6">
      <section className="space-y-3" aria-label="端到端加密共享空间总览">
        {!standalone ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-heading font-semibold text-ink">3–5 人加密共享空间</h2>
            {topActions}
          </div>
        ) : null}

        {selfIdentity ? (
          <HandshakeDisclosure open={openPanels.identity} onToggle={() => togglePanel("identity")} summary="本机设备身份码" action={<Button variant="secondary" size="xs" onClick={() => copyText(JSON.stringify(selfIdentity), notify, "本机设备身份信息")}><Icon name="copy" size="sm" />复制身份包</Button>}>
            <div className="space-y-2 text-micro">
              {[
                { label: "设备身份码", val: selfIdentity.pubId },
                { label: "签名核验码", val: selfIdentity.ed25519PubB64 },
                { label: "加密核验码", val: selfIdentity.x25519PubB64 },
              ].map((row) => (
                <div key={row.label} className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-ink-secondary break-all">{row.label}：<span className="font-mono text-ink">{row.val}</span></span>
                  <Button variant="ghost" size="xs" onClick={() => copyText(row.val, notify, row.label)}><Icon name="copy" size="sm" />复制</Button>
                </div>
              ))}
            </div>
          </HandshakeDisclosure>
        ) : null}

        {listError ? <ErrorBanner title="共享空间提示" message={listError} onDismiss={() => setListError(null)} /> : null}

        {topPanel === "create" ? (
          <div className="rounded-control bg-recessed p-4 space-y-3" aria-label="新建端到端加密共享空间表单">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Input label="共享空间名称" aria-label="共享空间名称" size="sm" value={createForm.name} onValueChange={(v) => setCreateForm((p) => ({ ...p, name: v }))} placeholder="例如：秋季选题共创组" />
              <Input label="我的显示昵称" aria-label="房主显示昵称" size="sm" value={createForm.displayName} onValueChange={(v) => setCreateForm((p) => ({ ...p, displayName: v }))} placeholder="本机房主" />
              <LabeledSelect label="人数上限（2–5 人）" ariaLabel="共享空间人数上限" value={createForm.maxMembers} onValueChange={(v) => setCreateForm((p) => ({ ...p, maxMembers: v }))} options={MAX_MEMBERS_OPTIONS} />
            </div>
            <Input label="空间简介（可选）" aria-label="共享空间简介" size="sm" value={createForm.description} onValueChange={(v) => setCreateForm((p) => ({ ...p, description: v }))} placeholder="说明协作主题与共享边界" />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input label="中继服务地址（可选）" aria-label="中继服务器地址" size="sm" value={createForm.relayUrl} onValueChange={(v) => setCreateForm((p) => ({ ...p, relayUrl: v }))} placeholder="https://relay.example.com" />
              <Input label="房主直连地址（可选）" aria-label="房主直连地址" size="sm" value={createForm.hostEndpointUrl} onValueChange={(v) => setCreateForm((p) => ({ ...p, hostEndpointUrl: v }))} placeholder="http://192.168.1.10:4731" />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Switch checked={createForm.allowPrivateLan} onCheckedChange={(v) => setCreateForm((p) => ({ ...p, allowPrivateLan: v }))} ariaLabel="允许局域网节点直连" />
                <span className="text-micro text-ink-secondary">允许同一局域网成员直连同步</span>
              </div>
              <Button variant="primary" size="xs" disabled={submittingTop} onClick={() => void handleCreateSpace()}>{submittingTop ? "创建中…" : "创建加密空间"}</Button>
            </div>
          </div>
        ) : topPanel === "join-peer" ? (
          <div className="rounded-card border border-hairline bg-surface p-4 space-y-3" aria-label="作为成员加入他人共享空间">
            <div className="flex flex-col sm:flex-row sm:items-end gap-2">
              <div className="flex-1 min-w-0">
                <Input
                  label="邀请链接或邀请码"
                  aria-label="邀请链接或邀请码"
                  size="sm"
                  prefixIcon="link"
                  clearable
                  value={peerForm.jsonInput}
                  onValueChange={applyInviteInput}
                  placeholder="粘贴 silan://join?... 邀请链接或加密邀请码，一键加入"
                />
              </div>
              <Button variant="primary" size="sm" disabled={submittingTop} onClick={() => void handleJoinAsPeer()}>
                {submittingTop ? "加入中…" : "确认加入共享空间"}
              </Button>
            </div>

            {peerForm.spaceId && peerForm.jsonInput.trim() ? (
              <div className="flex flex-wrap items-center gap-2 text-micro text-ink-secondary">
                <Badge tone="accent" size="xs">已识别邀请</Badge>
                <span>{peerForm.name}</span>
                <span className="tabular-nums text-ink-muted">· 安全版本 #{peerForm.keyEpoch}</span>
              </div>
            ) : null}

            <div className="rounded-control bg-recessed px-3.5 py-2.5 space-y-2">
              <button
                type="button"
                aria-expanded={openPanels.peer}
                onClick={() => togglePanel("peer")}
                className="inline-flex items-center gap-2 text-caption text-ink-secondary hover:text-ink transition-colors cursor-pointer"
              >
                <Icon name={openPanels.peer ? "chevronDown" : "chevronRight"} size="sm" />
                <span>手动填写高级参数</span>
              </button>
              <div className={openPanels.peer ? "pt-2 space-y-3 border-t border-hairline" : "hidden"}>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <Input label="空间编号" aria-label="加入空间 ID" size="sm" value={peerForm.spaceId} onValueChange={(v) => setPeerForm((p) => ({ ...p, spaceId: v }))} placeholder="shspc_..." />
                  <Input label="空间名称" aria-label="加入空间名称" size="sm" value={peerForm.name} onValueChange={(v) => setPeerForm((p) => ({ ...p, name: v }))} />
                  <Input label="安全版本" aria-label="加入密钥纪元" size="sm" value={peerForm.keyEpoch} onValueChange={(v) => setPeerForm((p) => ({ ...p, keyEpoch: v }))} />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <Input label="房主设备身份码" aria-label="房主 pubId" size="sm" value={peerForm.hostPubId} onValueChange={(v) => setPeerForm((p) => ({ ...p, hostPubId: v }))} />
                  <Input label="房主签名核验码" aria-label="房主 Ed25519 公钥" size="sm" value={peerForm.hostEd25519} onValueChange={(v) => setPeerForm((p) => ({ ...p, hostEd25519: v }))} />
                  <Input label="房主加密核验码" aria-label="房主 X25519 公钥" size="sm" value={peerForm.hostX25519} onValueChange={(v) => setPeerForm((p) => ({ ...p, hostX25519: v }))} />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Input label="空间加密凭证" aria-label="加密空间密钥信封" size="sm" value={peerForm.wrappedKey} onValueChange={(v) => setPeerForm((p) => ({ ...p, wrappedKey: v }))} />
                  <Input label="中继地址（可选）" aria-label="加入中继地址" size="sm" value={peerForm.relayUrl} onValueChange={(v) => setPeerForm((p) => ({ ...p, relayUrl: v }))} />
                </div>
                <Textarea label="初始成员名单（JSON）" aria-label="初始成员列表 JSON" rows={2} value={peerForm.membersJson} onValueChange={(v) => setPeerForm((p) => ({ ...p, membersJson: v }))} />
              </div>
            </div>
          </div>
        ) : null}
      </section>

      <section className="space-y-3" aria-label="共享空间列表">
        {loadingList && spaces.length === 0 ? <p className="text-caption text-ink-muted">正在加载共享空间列表…</p> : spaces.length === 0 ? (
          <EmptyState icon="users" title="尚无端到端加密共享空间" />
        ) : (
          <div className="divide-y divide-hairline border-t border-hairline">
            {spaces.map((sp) => (
              <div key={sp.spaceId} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-ui font-semibold text-ink">{sp.name}</span>
                    <Badge tone={sp.status === "active" ? "success" : "confirm"} size="xs" dot={sp.status === "active"}>{sp.status === "active" ? "活跃" : "已撤回"}</Badge>
                    <Badge tone="neutral" size="xs" className="tabular-nums">安全版本 #{sp.keyEpoch}</Badge>
                    <Badge tone="neutral" size="xs" className="tabular-nums">成员 {sp.members.filter((m) => m.status === "active").length}/{sp.maxMembers}</Badge>
                  </div>
                  {sp.description ? <div className="text-micro text-ink-muted truncate">{sp.description}</div> : null}
                </div>
                <Button variant={sp.spaceId === selectedSpaceId ? "primary" : "secondary"} size="xs" onClick={() => setSelectedSpaceId(sp.spaceId)}>{sp.spaceId === selectedSpaceId ? "当前查看中" : "打开空间"}</Button>
              </div>
            ))}
          </div>
        )}
      </section>

      {withdrawalReceipt ? (
        <section className="rounded-control bg-confirm-surface p-4 space-y-2" aria-label="撤回共享回执">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-caption font-semibold text-confirm">撤回共享回执 · 安全版本已更新至 #{withdrawalReceipt.newKeyEpoch}</span>
            <Button variant="ghost" size="xs" onClick={() => setWithdrawalReceipt(null)}>收起回执</Button>
          </div>
          <p className="text-caption text-confirm">{withdrawalReceipt.honestBoundaryNote}</p>
          <div className="flex flex-wrap items-center gap-2 text-micro text-confirm tabular-nums">
            <Badge tone="confirm" size="xs">{withdrawalReceipt.wholeSpaceWithdrawn ? "整空间已撤回" : "部分成员已撤回"}</Badge>
            <span>后续同步已停止：{withdrawalReceipt.incrementalSyncBlocked ? "是" : "否"}</span>
            <span>已撤销成员：{withdrawalReceipt.revokedMemberPubIds.length} 人</span>
          </div>
        </section>
      ) : null}

      {forgetReceipt ? (
        <section className="rounded-control bg-recessed p-4 space-y-3" aria-label="四态诚实遗忘回执">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-caption font-semibold text-ink">四态诚实遗忘回执</span>
            <Button variant="ghost" size="xs" onClick={() => setForgetReceipt(null)}>收起回执</Button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-micro">
            <div className="rounded-sm bg-surface p-3 space-y-1">
              <div className="font-semibold text-ink">1. 本机加密钥匙与本地记录</div>
              <Badge tone={forgetReceipt.localPurgeStatus === "Shredded" ? "success" : "confirm"} size="xs">
                {forgetReceipt.localPurgeStatus === "Shredded" ? "本机已彻底清除" : "本机清除收尾中"}
              </Badge>
            </div>
            {[
              { title: "2. 在线成员已确认清理", list: forgetReceipt.acknowledgedPeerPurges },
              { title: "3. 离线成员待重连清理", list: forgetReceipt.pendingOfflinePeers },
              { title: "4. 已移出成员无法远程召回", list: forgetReceipt.evictedWithoutRemoteRecall },
            ].map((row) => (
              <div key={row.title} className="rounded-sm bg-surface p-3 space-y-1">
                <div className="font-semibold text-ink">{row.title}</div>
                <div className="text-ink-secondary tabular-nums">{row.list.length} 人{row.list.length > 0 ? ` · ${row.list.join(", ")}` : ""}</div>
              </div>
            ))}
          </div>
          <p className="text-micro text-ink-secondary">{forgetReceipt.honestForgetDisclosure}</p>
          <HandshakeDisclosure open={openPanels.forget} onToggle={() => togglePanel("forget")} keepMounted surfaceBg action={<Button variant="ghost" size="xs" onClick={() => copyText(JSON.stringify(forgetReceipt), notify, "遗忘回执详情")}><Icon name="copy" size="sm" />复制回执</Button>}>
            <div className="space-y-1 text-micro font-mono text-ink-muted">
              <div>状态：<span>{forgetReceipt.localPurgeStatus === "Shredded" ? "已完成粉碎（Shredded）" : "待收尾（ShredPending）"}</span></div>
              <div>空间编号：{forgetReceipt.spaceId}</div>
            </div>
          </HandshakeDisclosure>
        </section>
      ) : null}

      {detailStateBanner ? <ErrorBanner tone={detailStateBanner.tone} title={detailStateBanner.title} message={detailStateBanner.message} /> : null}
      {detailError ? <ErrorBanner title="共享空间操作失败" message={detailError} onDismiss={() => setDetailError(null)} /> : null}

      {loadingDetail ? <p className="text-caption text-ink-muted">正在加载共享空间成员、共享片段与同步记录…</p> : activeSpace && detail ? (
        <div className="pt-6 border-t border-hairline space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-title font-semibold text-ink">{activeSpace.name}</h3>
                <Badge tone="accent" size="xs" className="tabular-nums">安全版本 #{activeSpace.keyEpoch}</Badge>
                <Badge tone="neutral" size="xs">{isSelfHost ? "当前身份：空间房主" : "当前身份：协作成员"}</Badge>
              </div>
              {activeSpace.description ? <p className="text-micro text-ink-muted">{activeSpace.description}</p> : null}
            </div>
            <Button variant="secondary" size="xs" disabled={busyKey === "pull"} onClick={() => void handlePullSync()}>
              <Icon name="refresh" size="sm" className={busyKey === "pull" ? "animate-spin" : undefined} />
              {busyKey === "pull" ? "拉取同步中…" : "拉取加密同步"}
            </Button>
          </div>

          {lastPull ? (
            <div className="rounded-control bg-recessed px-4 py-3 text-micro text-ink-secondary tabular-nums">
              最近拉取：收到 {lastPull.pulled} 份密文包 · 入账 {lastPull.ingested} 条 · 本机共 {lastPull.localRecordCount} 条共享记录{lastPull.errors.length > 0 ? ` · 异常：${lastPull.errors.join("；")}` : ""}
            </div>
          ) : null}
          {evictionDisclosure ? <ErrorBanner tone="confirm" title="移出成员边界说明" message={evictionDisclosure} onDismiss={() => setEvictionDisclosure(null)} /> : null}

          <section className="space-y-4" aria-label="成员花名册与邀请">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-caption font-semibold text-ink">成员名单（{activeSpace.members.filter((m) => m.status === "active").length} / {activeSpace.maxMembers}）</h4>
              {isSelfHost ? (
                <Button variant="secondary" size="xs" onClick={() => setShowHostJoinForm((v) => !v)}>
                  <Icon name={showHostJoinForm ? "x" : "plus"} size="sm" />{showHostJoinForm ? "收起接纳表单" : "核验邀请码并接纳成员"}
                </Button>
              ) : null}
            </div>

            <div className="divide-y divide-hairline border-t border-hairline">
              {activeSpace.members.map((m) => {
                const busy = busyKey === `member:${m.pubId}`;
                return (
                  <div key={m.pubId} className="py-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-ui font-medium text-ink">{m.displayName}</span>
                          {selfIdentity?.pubId === m.pubId ? <Badge tone="accent" size="xs">本机</Badge> : null}
                          <Badge tone={m.role === "host" ? "accent" : "neutral"} size="xs">{m.role === "host" ? "房主" : "成员"}</Badge>
                          <Badge tone={m.status === "active" ? "success" : "danger"} size="xs">{MEMBER_STATUS_LABEL[m.status] ?? m.status}</Badge>
                        </div>
                        <div className="text-micro text-ink-muted tabular-nums">安全版本 #{m.keyEpochAck} · 已同步记录 #{m.lastAckedSeq}</div>
                      </div>
                      {m.status === "active" ? (
                        <div className="flex flex-wrap items-center gap-2">
                          {m.role !== "host" ? (
                            <Button variant="secondary" size="xs" disabled={busy} onClick={async () => {
                              setBusyKey(`member:${m.pubId}`); setDetailError(null);
                              try {
                                await sharedSpacesApi.promoteHost(activeSpace.spaceId, { newHostPubId: m.pubId });
                                await Promise.all([loadDetail(activeSpace.spaceId), loadList()]);
                                notify(`已将「${m.displayName}」设为当前主控房主`);
                              } catch (err) { setDetailError(errMsg(err, "转移主控房主失败")); }
                              finally { setBusyKey(null); }
                            }}>设为主控房主</Button>
                          ) : null}
                          {isSelfHost && m.role !== "host" ? (
                            <Button variant="danger" size="xs" disabled={busy} onClick={() => setConfirmEvictPubId(confirmEvictPubId === m.pubId ? null : m.pubId)}>移出成员</Button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                    {confirmEvictPubId === m.pubId ? (
                      <div className="rounded-sm bg-danger-surface p-3 space-y-2">
                        <p className="text-micro text-danger">移出「{m.displayName}」将立即更新空间安全版本，使其无法解密后续更新；但移出前已同步到本地的历史内容无法远程撤销。</p>
                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                          <div className="flex-1 min-w-0"><Input size="sm" aria-label={`移出 ${m.displayName} 原因`} value={evictReason} onValueChange={setEvictReason} placeholder="可选：记录移出原因" /></div>
                          <div className="flex items-center gap-2">
                            <Button variant="danger" size="xs" disabled={busy} onClick={() => void handleEvictMember(m)}>确认移出并轮换密钥</Button>
                            <Button variant="ghost" size="xs" onClick={() => setConfirmEvictPubId(null)}>取消</Button>
                          </div>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>

            <HandshakeDisclosure open={openPanels.members} onToggle={() => togglePanel("members")} summary="核对成员设备身份码">
              <div className="divide-y divide-hairline">
                {activeSpace.members.map((m) => (
                  <div key={m.pubId} className="py-2 flex flex-wrap items-center justify-between gap-2 text-micro">
                    <div className="min-w-0">
                      <span className="font-medium text-ink">{m.displayName}</span>
                      <span className="text-ink-muted ml-2 font-mono break-all">设备身份码：{m.pubId}</span>
                    </div>
                    <Button variant="ghost" size="xs" onClick={() => copyText(m.pubId, notify, `${m.displayName} 的设备身份码`)}><Icon name="copy" size="sm" />复制</Button>
                  </div>
                ))}
              </div>
            </HandshakeDisclosure>

            {isSelfHost ? (
              <div className="rounded-card border border-hairline bg-surface p-3.5 space-y-3">
                <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2">
                  <div className="flex-1 min-w-0"><Input label="邀请对象备注（可选）" aria-label="邀请对象备注" size="sm" variant="surface" value={inviteForm.hint} onValueChange={(v) => setInviteForm((p) => ({ ...p, hint: v }))} placeholder="例如：林岚" /></div>
                  <div className="w-32 shrink-0"><Input label="有效期（秒）" aria-label="邀请有效期秒数" size="sm" variant="surface" value={inviteForm.ttl} onValueChange={(v) => setInviteForm((p) => ({ ...p, ttl: v }))} /></div>
                  <Button variant="primary" size="sm" disabled={busyKey === "invite"} onClick={() => void handleCreateInvite()}>{busyKey === "invite" ? "生成中…" : "生成邀请码"}</Button>
                </div>
                {latestInvite ? (
                  <div className="space-y-1.5">
                    <div className="text-micro text-ink-muted">一次性邀请凭证（有效期至 {fmtTime(latestInvite.expiresAtMs)}）</div>
                    <div className="rounded-control border border-subtle bg-recessed px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                      <span data-testid="shared-space-invite-token" className="font-mono text-micro text-ink truncate">{latestInvite.inviteToken}</span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <Button variant="secondary" size="xs" aria-label="复制邀请码" onClick={() => copyText(latestInvite.inviteToken, notify, "邀请码")}><Icon name="copy" size="sm" />复制邀请码</Button>
                        <Button
                          variant="primary" size="xs"
                          onClick={() => copyText(buildSharedSpaceInviteLink({ spaceId: activeSpace.spaceId, name: activeSpace.name, securityEpoch: activeSpace.keyEpoch, inviteToken: latestInvite.inviteToken, hostIdentity: latestInvite.hostIdentity ?? selfIdentity, relayUrl: activeSpace.relayUrl, members: activeSpace.members }), notify, "邀请链接")}
                        ><Icon name="link" size="sm" />复制邀请链接</Button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            {showHostJoinForm && isSelfHost ? (
              <div className="rounded-control bg-recessed p-4 space-y-3" aria-label="核验邀请码并接纳成员表单">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Input label="一次性邀请码" aria-label="成员邀请令牌" size="sm" value={joinForm.token} onValueChange={(v) => setJoinForm((p) => ({ ...p, token: v }))} placeholder="slnsh_..." />
                  <Input label="成员昵称" aria-label="成员显示名称" size="sm" value={joinForm.displayName} onValueChange={(v) => setJoinForm((p) => ({ ...p, displayName: v }))} placeholder="例如：林岚" />
                </div>
                <HandshakeDisclosure open={openPanels.host} onToggle={() => togglePanel("host")} keepMounted surfaceBg>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Input label="成员设备身份码" aria-label="成员 pubId" size="sm" value={joinForm.pubId} onValueChange={(v) => setJoinForm((p) => ({ ...p, pubId: v }))} />
                    <Input label="成员直连地址（可选）" aria-label="成员直连地址" size="sm" value={joinForm.endpoint} onValueChange={(v) => setJoinForm((p) => ({ ...p, endpoint: v }))} />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Input label="成员签名核验码" aria-label="成员 Ed25519 公钥" size="sm" value={joinForm.ed25519} onValueChange={(v) => setJoinForm((p) => ({ ...p, ed25519: v }))} />
                    <Input label="成员加密核验码" aria-label="成员 X25519 公钥" size="sm" value={joinForm.x25519} onValueChange={(v) => setJoinForm((p) => ({ ...p, x25519: v }))} />
                  </div>
                </HandshakeDisclosure>
                <div className="flex justify-end"><Button variant="primary" size="xs" disabled={busyKey === "accept-join"} onClick={() => void handleHostAcceptJoin()}>{busyKey === "accept-join" ? "核验中…" : "核验并接纳成员"}</Button></div>
              </div>
            ) : null}

            {joinReceipt ? (
              <div className="rounded-control bg-success-surface p-3 flex flex-wrap items-center justify-between gap-2 text-micro text-success">
                <span className="font-semibold">新成员已接纳，安全版本已更新至 #{joinReceipt.keyEpoch}</span>
                {joinReceipt.joinerEnvelope ? (
                  <Button variant="secondary" size="xs" onClick={() => copyText(encodeJsonBase64(joinReceipt.joinerEnvelope), notify, "加密接入凭证")}><Icon name="copy" size="sm" />复制接入凭证</Button>
                ) : null}
              </div>
            ) : null}
          </section>

          <section className="pt-6 border-t border-hairline space-y-4" aria-label="仅分享选定片段与共享记录">
            <h4 className="text-caption font-semibold text-ink">仅分享选定片段</h4>
            <div className="rounded-control bg-recessed p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input label="片段标题" aria-label="Mode-B 摘录标题" size="sm" value={draftForm.title} onValueChange={(v) => setDraftForm((p) => ({ ...p, title: v }))} placeholder="例如：第三周访谈结论摘要" />
                <LabeledSelect label="个人来源空间" ariaLabel="仅分享选定片段来源空间" value={draftForm.sourceSpaceId} onValueChange={(v) => setDraftForm((p) => ({ ...p, sourceSpaceId: v }))} options={sourceSpaceOptions} />
              </div>
              <Textarea label="待分享片段正文" aria-label="Mode-B 摘录正文" rows={3} value={draftForm.excerpt} onValueChange={(v) => setDraftForm((p) => ({ ...p, excerpt: v }))} placeholder="输入要共享给团队的精简结论，不含个人私密凭据" />
              <div className="flex justify-end"><Button variant="primary" size="xs" disabled={busyKey === "modeb-draft"} onClick={() => void handleCreateExcerptDraft()}>{busyKey === "modeb-draft" ? "创建中…" : "创建私密摘录草稿"}</Button></div>
            </div>

            {detail.drafts.length > 0 ? (
              <div className="divide-y divide-hairline border-t border-hairline">
                {detail.drafts.map((d) => {
                  const busy = busyKey === `draft:${d.id}`;
                  return (
                    <div key={d.id} className="py-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-caption font-semibold text-ink">{d.title}</span>
                          <Badge tone={d.status === "published" ? "success" : d.status === "cancelled" ? "neutral" : "confirm"} size="xs">{DRAFT_STATUS_LABEL[d.status] ?? d.status}</Badge>
                        </div>
                        <span className="text-micro text-ink-muted tabular-nums">{fmtTime(d.updatedAtMs)}</span>
                      </div>
                      <p className="text-caption text-ink-secondary whitespace-pre-wrap break-words">{d.excerptText}</p>
                      <div className="flex flex-wrap items-center gap-2">
                        {d.status === "private" ? (
                          <>
                            <Button variant="primary" size="xs" disabled={busy} onClick={() => void handlePublishExcerpt(d, true)}>确认并加密发布摘录</Button>
                            <Button variant="secondary" size="xs" disabled={busy} onClick={() => void handlePublishExcerpt(d, false)}>仅暂存待审</Button>
                          </>
                        ) : d.status === "staged" && d.effectId ? (
                          <>
                            <Button variant="primary" size="xs" disabled={busy} onClick={async () => {
                              setBusyKey(`draft:${d.id}`); setDetailError(null);
                              try { await sharedSpacesApi.dispatchStagedExcerpt(activeSpace.spaceId, d.effectId!); await loadDetail(activeSpace.spaceId); notify("已确认发送该暂存片段"); }
                              catch (err) { setDetailError(errMsg(err, "发送暂存片段失败")); }
                              finally { setBusyKey(null); }
                            }}>确认派发暂存</Button>
                            <Button variant="ghost" size="xs" disabled={busy} onClick={async () => {
                              setBusyKey(`draft:${d.id}`); setDetailError(null);
                              try { await sharedSpacesApi.cancelStagedExcerpt(activeSpace.spaceId, d.effectId!); await loadDetail(activeSpace.spaceId); notify("已取消暂存"); }
                              catch (err) { setDetailError(errMsg(err, "取消暂存失败")); }
                              finally { setBusyKey(null); }
                            }}>取消暂存</Button>
                          </>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}

            <div className="space-y-2">
              <h4 className="text-caption font-semibold text-ink-secondary">已同步共享记录（{detail.records.length}）</h4>
              {detail.records.length === 0 ? <p className="text-micro text-ink-muted">暂无共享记录</p> : (
                <div className="divide-y divide-hairline border-t border-hairline">
                  {detail.records.map((rec) => (
                    <div key={rec.recordId} className="py-2 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone="neutral" size="xs" className="tabular-nums">#{rec.spaceSeq}</Badge>
                        <span className="text-caption font-medium text-ink">{rec.title}</span>
                        <Badge tone="neutral" size="xs">{rec.kind === "excerpt" ? "选定片段" : rec.kind}</Badge>
                        <span className="text-micro text-ink-muted tabular-nums">安全版本 #{rec.keyEpoch}</span>
                      </div>
                      <p className="text-micro text-ink-secondary break-words">{rec.body}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          <section className="pt-6 border-t border-hairline space-y-4" aria-label="撤回共享与彻底遗忘">
            <h4 className="text-caption font-semibold text-ink">共享边界：撤回与彻底遗忘</h4>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="xs" onClick={() => setDangerConfirm((c) => (c === "withdraw" ? "none" : "withdraw"))}>撤回共享</Button>
              <Button variant="danger" size="xs" onClick={() => setDangerConfirm((c) => (c === "forget" ? "none" : "forget"))}>执行四态诚实遗忘</Button>
            </div>

            {dangerConfirm === "withdraw" ? (
              <div className="rounded-control bg-confirm-surface p-4 space-y-3" aria-label="撤回共享二次确认">
                <p className="text-caption font-medium text-confirm">确认撤回共享？撤回后将立即更新安全版本并停止后续同步；撤回前已同步给成员的历史内容无法远程清除。</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <LabeledSelect label="撤回范围" labelClassName="block text-micro font-medium text-confirm" ariaLabel="撤回共享范围" value={withdrawForm.targetPubId} onValueChange={(v) => setWithdrawForm((p) => ({ ...p, targetPubId: v }))} options={withdrawTargetOptions} />
                  <Input label="撤回原因（可选）" aria-label="撤回共享原因" size="sm" value={withdrawForm.reason} onValueChange={(v) => setWithdrawForm((p) => ({ ...p, reason: v }))} placeholder="例如：阶段合作结束" />
                </div>
                <div className="flex items-center gap-2">
                  <Button variant="danger" size="xs" disabled={busyKey === "withdraw"} onClick={() => void handleWithdrawShare()}>{busyKey === "withdraw" ? "撤回中…" : "确认撤回共享"}</Button>
                  <Button variant="ghost" size="xs" onClick={() => setDangerConfirm("none")}>取消</Button>
                </div>
              </div>
            ) : dangerConfirm === "forget" ? (
              <div className="rounded-control bg-danger-surface p-4 space-y-3" aria-label="四态遗忘二次确认">
                <p className="text-caption font-medium text-danger">确认永久遗忘共享空间「{activeSpace.name}」？此操作将通知在线成员同步清理，并不可逆地销毁本机加密钥匙与所有本地记录；离线成员将在重连后处理，已移出成员的历史副本无法远程召回。</p>
                <div className="flex items-center gap-2">
                  <Button variant="danger" size="xs" disabled={busyKey === "forget"} onClick={() => void handleForgetSpace()}>{busyKey === "forget" ? "清除中…" : "确认执行四态遗忘"}</Button>
                  <Button variant="ghost" size="xs" onClick={() => setDangerConfirm("none")}>取消</Button>
                </div>
              </div>
            ) : null}
          </section>
        </div>
      ) : null}
    </div>
  );

  if (!standalone) return panelBody;
  return (
    <div className="h-full w-full flex flex-col bg-surface overflow-hidden">
      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="w-full max-w-[1080px] mx-auto px-6 md:px-10 pt-7 pb-12 space-y-6">
          <header className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              {onOpenMobileMenu ? <Button variant="ghost" size="icon" aria-label="打开导航" onClick={onOpenMobileMenu} className="md:hidden shrink-0"><Icon name="menu" size="md" /></Button> : null}
              <div className="flex items-baseline gap-3 min-w-0">
                <h1 className="font-editorial text-display font-semibold tracking-tight text-ink">共享空间</h1>
                <span className="text-caption text-ink-muted tabular-nums shrink-0">{spaces.length} 个空间</span>
              </div>
            </div>
            {topActions}
          </header>
          {panelBody}
        </div>
      </div>
    </div>
  );
}
