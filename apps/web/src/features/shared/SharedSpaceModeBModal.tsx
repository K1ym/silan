import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Lock, ShieldCheck, ShieldWarning, X } from "@/ui/icons";
import { silanClient } from "@/api/silanClient";
import type { DaemonNote } from "@/api/silanTypes";
import {
  cancelSharedSpaceEffect, createSharedSpaceModeBDraft, dispatchSharedSpaceEffect, publishSharedSpaceExcerpt,
} from "@/api/sharedSpacesApi";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { queryKeys } from "@/lib/queryKeys";
import type { SharedSpace, SharedSpacePrivateDraft } from "@/lib/v05Contracts";
import type { SpaceItem } from "@/types/domain";
import { Button } from "@/ui/Button";
import { IconButton } from "@/ui/IconButton";
import { Input } from "@/ui/Input";
import { OverlayModal } from "@/ui/OverlayModal";
import { cn } from "@/lib/cn";

export type SharedSpaceModeBModalProps = {
  open: boolean;
  sharedSpaceId: string;
  sharedSpaceName: string;
  sharedSpace: SharedSpace | null;
  usedDisclosureUnits: number;
  personalSpaces: SpaceItem[];
  onNotify: (msg: string) => void;
  onClose: () => void;
};

const estimateUnits = (text: string) => Math.max(1, Math.ceil(new TextEncoder().encode(text).byteLength / 1024));

export function SharedSpaceModeBModal(props: SharedSpaceModeBModalProps) {
  if (!props.open) return null;
  return <SharedSpaceModeBDialog {...props} />;
}

function SharedSpaceModeBDialog({
  open, sharedSpaceId, sharedSpaceName, sharedSpace, usedDisclosureUnits, personalSpaces, onNotify, onClose,
}: SharedSpaceModeBModalProps) {
  const queryClient = useQueryClient();
  const [step, setStep] = useState<1 | 2>(1);
  const [sourceSpaceId, setSourceSpaceId] = useState(() => personalSpaces[0]?.id ?? "");
  const [sourceNotes, setSourceNotes] = useState<DaemonNote[]>([]);
  const [selectedNoteId, setSelectedNoteId] = useState("");
  const [title, setTitle] = useState("");
  const [excerptText, setExcerptText] = useState("");
  const [draft, setDraft] = useState<SharedSpacePrivateDraft | null>(null);
  const [stagedEffectId, setStagedEffectId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!sourceSpaceId) { setSourceNotes([]); return; }
    let alive = true;
    void silanClient.listNotes(sourceSpaceId).then((r) => { if (alive) setSourceNotes(r.notes ?? []); }).catch(() => { if (alive) setSourceNotes([]); });
    return () => { alive = false; };
  }, [sourceSpaceId]);

  const maxUnits = sharedSpace?.maxSourceDisclosureUnits ?? 64;
  const activeCount = (sharedSpace?.members ?? []).filter((m) => m.status === "active").length;
  const previewTitle = draft?.title ?? title;
  const previewBody = draft?.excerptText ?? excerptText;
  const estUnits = useMemo(() => estimateUnits(previewBody), [previewBody]);
  const afterUnits = Math.min(maxUnits, usedDisclosureUnits + estUnits);
  const titleLeak = useMemo(() => redactAllSecrets(previewTitle), [previewTitle]);
  const bodyLeak = useMemo(() => redactAllSecrets(previewBody), [previewBody]);
  const redactedCount = titleLeak.redactedCount + bodyLeak.redactedCount;
  const leakDetected = redactedCount > 0;

  const handlePickNote = (note: DaemonNote) => {
    setSelectedNoteId(note.id);
    setTitle(note.title);
    setExcerptText(note.blocks.map((b) => b.content.trim()).filter(Boolean).join("\n\n").slice(0, 600));
  };

  const handleNextVerify = async () => {
    const cleanTitle = title.trim(), cleanBody = excerptText.trim();
    if (!cleanTitle || !cleanBody || busy) return;
    setBusy(true);
    try {
      const res = await createSharedSpaceModeBDraft(sharedSpaceId, {
        title: cleanTitle, excerptText: cleanBody, ...(sourceSpaceId ? { sourceSpaceId } : {}),
      });
      setDraft(res.draft); setStagedEffectId(res.draft.effectId); setStep(2);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "生成私密摘录草稿失败");
    } finally { setBusy(false); }
  };

  const handlePublish = async () => {
    if (!draft || leakDetected || busy) return;
    setBusy(true);
    try {
      let res = await publishSharedSpaceExcerpt(sharedSpaceId, { draftId: draft.id, humanApproved: true });
      if (res.status === "Prepared" && res.effectId) {
        setStagedEffectId(res.effectId);
        res = await dispatchSharedSpaceEffect(sharedSpaceId, res.effectId);
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.sharedSpaceDetail(sharedSpaceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.spaceSnapshot(sharedSpaceId) }),
      ]);
      onNotify(`已单向发布摘录至「${sharedSpaceName}」（消耗 ${res.disclosureChargedUnits ?? estUnits} 配额）`);
      onClose();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "发布单向摘录失败");
    } finally { setBusy(false); }
  };

  const handleCancelRelease = async () => {
    if (busy) return;
    if (!stagedEffectId) {
      setDraft(null);
      setStagedEffectId(null);
      onNotify("已取消单向摘录草稿（未占用披露配额）");
      onClose();
      return;
    }
    setBusy(true);
    try {
      await cancelSharedSpaceEffect(sharedSpaceId, stagedEffectId);
      setDraft(null); setStagedEffectId(null);
      onNotify("已取消本次摘录并释放全部披露配额（0 消耗）");
      onClose();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "取消摘录失败");
    } finally { setBusy(false); }
  };

  return (
    <OverlayModal open={open} label="从个人空间摘录分享 · 最低披露边界" maxWidthClass="max-w-[580px]" panelClassName="flex max-h-[86%] flex-col" onClose={onClose}>
      <div className="flex items-center justify-between border-b border-line-soft px-5 py-3.5">
        <div className="flex items-center gap-2">
          <ArrowUp size={15} className="text-accent-ink" />
          <h2 className="text-subhead font-medium text-ink">从个人空间摘录分享 · 最低披露边界</h2>
        </div>
        <IconButton shape="control" aria-label="关闭摘录弹窗" onClick={onClose}><X size={15} /></IconButton>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto bg-page px-5 py-4">
        <div className="flex items-center gap-2 text-meta">
          <span className={cn("rounded-badge px-2 py-0.5", step === 1 ? "bg-accent-tint font-medium text-accent-ink" : "bg-inset text-ink-3")}>1. 本地私密起草</span>
          <span className="text-ink-4">→</span>
          <span className={cn("rounded-badge px-2 py-0.5", step === 2 ? "bg-accent-tint font-medium text-accent-ink" : "bg-inset text-ink-3")}>2. 等待确认 · 单向发布核验</span>
        </div>

        {step === 1 ? (
          <>
            <div className="flex items-center gap-2 rounded-row border border-line bg-green-tint px-3 py-2 text-meta text-green">
              <Lock size={13.5} className="shrink-0" />
              <span>本地私密草稿 · 尚未离开本机 · 不会暴露其余个人记忆</span>
            </div>
            {personalSpaces.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <span className="text-meta font-medium text-ink-2">选择个人来源空间</span>
                <div className="flex flex-wrap gap-1.5">
                  {personalSpaces.map((ps) => (
                    <button
                      key={ps.id} type="button" onClick={() => { setSourceSpaceId(ps.id); setSelectedNoteId(""); }}
                      className={cn("h-7.5 rounded-control border px-2.5 text-meta transition-colors", sourceSpaceId === ps.id ? "border-line-accent bg-accent-tint font-medium text-accent-ink" : "border-line bg-surface text-ink-2 hover:bg-hover")}
                    >
                      {ps.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {sourceNotes.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <span className="text-meta font-medium text-ink-2">从该空间笔记快速摘取（可选）</span>
                <div className="grid max-h-28 gap-1.5 overflow-y-auto sm:grid-cols-2">
                  {sourceNotes.slice(0, 8).map((n) => (
                    <button
                      key={n.id} type="button" onClick={() => handlePickNote(n)}
                      className={cn("rounded-control border px-2.5 py-2 text-left transition-colors", selectedNoteId === n.id ? "border-line-accent bg-accent-tint" : "border-line bg-surface hover:bg-hover")}
                    >
                      <div className="truncate text-meta font-medium text-ink">{n.title}</div>
                      <div className="mt-0.5 truncate text-micro text-ink-3">{n.blocks[0]?.content ?? "空白笔记"}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              <label className="text-meta font-medium text-ink-2" htmlFor="modeb-title">摘录标题</label>
              <Input id="modeb-title" tone="field" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例：第二季度试单预算结论" />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-meta font-medium text-ink-2" htmlFor="modeb-body">最低披露摘录正文（仅发布下方文字）</label>
              <textarea
                id="modeb-body" rows={5} value={excerptText} onChange={(e) => setExcerptText(e.target.value)}
                placeholder="只填写需要分享给共享空间成员的精简结论，原个人空间笔记与私密记忆不会附带。"
                className="w-full resize-y rounded-control border border-line bg-field p-2.5 text-ui leading-relaxed text-ink outline-none focus:border-line-strong"
              />
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 text-meta">
              <span className="rounded-badge bg-amber-tint px-2 py-0.5 font-medium text-amber">等待确认 · 单向跨区发布</span>
              <span className="text-ink-3">目标空间：{sharedSpaceName}（{Math.max(1, activeCount)} 位成员可见）</span>
            </div>
            <div className="rounded-card border border-line bg-canvas p-3.5">
              <div className="text-ui font-medium text-ink">{titleLeak.cleaned}</div>
              <p className="mt-1.5 whitespace-pre-wrap text-meta leading-relaxed text-ink">{bodyLeak.cleaned}</p>
              <div className="mt-2 border-t border-line-soft pt-2 text-micro text-ink-3">来源个人空间已隐藏 · 仅发布以上精确文本</div>
            </div>
            <div className="rounded-row border border-line bg-surface p-3">
              <div className="flex items-center justify-between text-meta">
                <span className="font-medium text-ink">本次预计消耗 {estUnits} 披露配额</span>
                <span className="font-mono text-ink-3 tabular-nums">累计 {afterUnits} / {maxUnits}</span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-inset">
                <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${Math.min(100, Math.round((afterUnits / Math.max(1, maxUnits)) * 100))}%` }} />
              </div>
            </div>
            <div className={cn("flex items-center gap-2 rounded-row border px-3 py-2 text-meta", leakDetected ? "border-line-danger bg-red-tint text-red" : "border-line bg-green-tint text-green")}>
              {leakDetected ? <ShieldWarning size={15} className="shrink-0" /> : <ShieldCheck size={15} className="shrink-0" />}
              <span>{leakDetected ? `检测到 ${redactedCount} 处疑似明文密钥或凭据，已阻止发布，请返回修改后再提交。` : "敏感凭据检查已通过 · 未发现密钥或个人敏感凭据"}</span>
            </div>
          </>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft bg-surface px-5 py-3">
        {step === 1 ? (
          <>
            <span className="text-meta text-ink-3">草稿阶段不消耗披露配额</span>
            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" onClick={onClose}>取消</Button>
              <Button variant="primary" size="sm" disabled={!title.trim() || !excerptText.trim() || busy} onClick={() => void handleNextVerify()}>
                {busy ? "核验中…" : "下一步：核验披露边界"}
              </Button>
            </div>
          </>
        ) : (
          <>
            <Button variant="quiet" size="sm" disabled={busy} onClick={() => setStep(1)}>返回修改草稿</Button>
            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => void handleCancelRelease()}>取消并释放配额</Button>
              <Button variant="primary" size="sm" disabled={leakDetected || busy} onClick={() => void handlePublish()}>
                {busy ? "发布中…" : "确认单向发布"}
              </Button>
            </div>
          </>
        )}
      </div>
    </OverlayModal>
  );
}
