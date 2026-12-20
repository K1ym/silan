import { useEffect, useState } from "react";
import { ShieldWarning, X } from "@/ui/icons";
import { scanSecretText, scrubSecretAccident } from "@/api/governanceApi";
import type { ScanSecretResponse, ScrubAccidentResult } from "@/lib/v04Contracts";
import type { SpaceItem } from "@/types/domain";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { OverlayModal } from "@/ui/OverlayModal";

const STORE_LABELS: Record<string, string> = {
  daemon_chat_turns: "空间对话记录", daemon_bot_chat_turns: "协作者独立对话",
  daemon_events: "本地事件日志", daemon_connectors: "外部连接记录",
  daemon_collaborations: "多协作者回合", daemon_mandates_deliberations: "约束与裁决",
  cognition_memory: "长期记忆条目", cognition_notes: "动态笔记正文",
  cognition_checkpoints: "会话检查点", cognition_batch_items: "整理批次记录",
  cognition_synthesis: "情境综述", cognition_margin_notes: "笔记边注",
  cognition_plans: "执行计划", cognition_commitments_deliberations: "承诺与裁决索引",
  cognition_tensions: "冲突张力记录", preimages: "文件撤回快照", artifacts_swept: "本地附件与导出",
};

export function labelForScrubStore(key: string): string {
  return STORE_LABELS[key] ?? STORE_LABELS[key.toLowerCase()] ?? "其他本地记录";
}

/**
 * Nested `<OverlayModal>` for post-accident local secret scrubbing (`应急清理`).
 * Strictly masks input, clears plaintext on close/unmount/submit, and warns about upstream rotation.
 */
export function EmergencyScrubModal({
  open,
  daemonReady,
  spaces,
  activeSpaceId,
  onClose,
  onNotify,
}: {
  open: boolean;
  daemonReady: boolean;
  spaces: SpaceItem[];
  activeSpaceId?: string | null;
  onClose: () => void;
  onNotify: (msg: string) => void;
}) {
  const activeSpaces = spaces.filter((s) => s.lifecycleState !== "archived");
  const defaultSpaceId = activeSpaceId && activeSpaces.some((s) => s.id === activeSpaceId)
    ? activeSpaceId
    : (activeSpaces[0]?.id ?? "");

  const [spaceId, setSpaceId] = useState(defaultSpaceId);
  const [literalText, setLiteralText] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [scanResult, setScanResult] = useState<ScanSecretResponse | null>(null);
  const [scrubResult, setScrubResult] = useState<ScrubAccidentResult | null>(null);

  useEffect(() => {
    if (open) {
      setSpaceId(defaultSpaceId);
      setLiteralText("");
      setScanResult(null);
      setScrubResult(null);
    } else {
      setLiteralText("");
    }
  }, [defaultSpaceId, open]);

  useEffect(() => () => { setLiteralText(""); }, []);

  const handleClose = () => {
    setLiteralText("");
    onClose();
  };

  const handleScan = async () => {
    const sample = literalText.trim();
    if (!daemonReady || sample.length < 6 || scanning) return;
    setScanning(true);
    setScrubResult(null);
    try {
      const res = await scanSecretText({ text: sample, spaceId: spaceId || null });
      setScanResult(res);
    } catch (err) {
      onNotify(`扫描失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setScanning(false); }
  };

  const handleScrub = async () => {
    const sample = literalText.trim();
    const targetSpace = spaceId || defaultSpaceId;
    if (!daemonReady || !targetSpace || sample.length < 6 || scrubbing) return;
    const detectedKinds = scanResult?.findings.map((f) => f.kind);
    setLiteralText("");
    setScrubbing(true);
    try {
      const res = await scrubSecretAccident({
        spaceId: targetSpace,
        literalText: sample,
        ...(detectedKinds && detectedKinds.length > 0 ? { detectedKinds } : {}),
      });
      setScrubResult(res);
      setScanResult(null);
      onNotify("已完成本地记录脱敏，请立即前往外部服务商轮换对应密钥");
    } catch (err) {
      onNotify(`本地脱敏失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setScrubbing(false); }
  };

  const storeEntries = scrubResult ? Object.entries(scrubResult.scrubbedCountByStore) : [];
  const hitEntries = storeEntries.filter(([, n]) => Number.isFinite(n) && n > 0);
  const totalScrubbed = hitEntries.reduce((sum, [, n]) => sum + n, 0);

  return (
    <OverlayModal open={open} forceBackdrop label="应急清理误贴敏感信息" maxWidthClass="max-w-[460px]" onClose={handleClose}>
      <div className="flex flex-col gap-3.5 bg-surface p-5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-subhead font-medium text-ink">应急清理误贴敏感文本</h3>
          <button type="button" aria-label="关闭应急清理" onClick={handleClose} className="flex size-7 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink"><X size={15} /></button>
        </div>

        <p className="text-ui text-ink-2">
          粘贴曾误发至对话或笔记的密钥原文，Silan 仅在内存中按指纹匹配并批量脱敏本地存储，不会留存本次输入。
        </p>

        {activeSpaces.length > 0 && (
          <div>
            <label htmlFor="scrub-space" className="mb-1 block text-micro text-ink-3">目标空间</label>
            <select id="scrub-space" value={spaceId} onChange={(e) => setSpaceId(e.target.value)} className="h-8 w-full rounded-control border border-line bg-field px-2 text-ui text-ink outline-none focus:border-accent">
              {activeSpaces.map((sp) => <option key={sp.id} value={sp.id}>{sp.name}</option>)}
            </select>
          </div>
        )}

        <div>
          <label htmlFor="scrub-secret-input" className="mb-1 block text-micro text-ink-3">待清理敏感片段（掩码输入）</label>
          <div className="flex gap-2">
            <Input
              id="scrub-secret-input"
              type="password"
              uiSize="sm"
              tone="field"
              mono
              autoComplete="off"
              value={literalText}
              onChange={(e) => { setLiteralText(e.target.value); setScanResult(null); }}
              placeholder="粘贴至少 6 位待清理原文…"
              className="flex-1"
            />
            <Button variant="secondary" size="sm" disabled={!daemonReady || literalText.trim().length < 6 || scanning} onClick={() => void handleScan()}>
              {scanning ? "扫描中…" : "扫描识别"}
            </Button>
          </div>
        </div>

        {scanResult && (
          <div className="rounded-control border border-line bg-inset px-3 py-2 text-meta text-ink-2">
            {scanResult.findings.length > 0 ? (
              <div>已识别 {scanResult.findings.length} 处凭据特征：{scanResult.findings.map((f) => f.maskedPreview).join("、")}</div>
            ) : (
              <div>未命中预置密钥格式，仍可按原文指纹对目标空间执行精确本地脱敏。</div>
            )}
          </div>
        )}

        {scrubResult && (
          <div className="flex flex-col gap-2 rounded-control border border-line-danger bg-red-tint p-3 text-meta">
            <div className="font-medium text-ink">
              本地清理完成：共脱敏 <span className="tabular-nums">{totalScrubbed}</span> 处记录
            </div>
            {hitEntries.length > 0 ? (
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-micro text-ink-2 tabular-nums">
                {hitEntries.map(([store, count]) => (
                  <span key={store}>{labelForScrubStore(store)}：{count}</span>
                ))}
              </div>
            ) : (
              <div className="text-micro text-ink-3">已核查全部本地存储分类（0 处匹配残留）。</div>
            )}
            <div className="flex items-start gap-1.5 border-t border-line-danger pt-2 text-micro text-red">
              <ShieldWarning size={14} className="mt-0.5 shrink-0" />
              <span>{scrubResult.rotationWarning || "本地已清除，但外部服务商侧仍需立即轮换或吊销该密钥。"}</span>
            </div>
          </div>
        )}

        <div className="border-l-2 border-line-strong pl-3 text-micro text-ink-3">
          提示：本地脱敏无法撤回已发往外部模型或第三方接口的历史请求，清理后请务必前往对应服务商后台立即轮换或吊销密钥。
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="quiet" size="sm" onClick={handleClose}>关闭</Button>
          <Button variant="danger" size="sm" disabled={!daemonReady || !spaceId || literalText.trim().length < 6 || scrubbing} onClick={() => void handleScrub()}>
            {scrubbing ? "脱敏中…" : "执行本地脱敏"}
          </Button>
        </div>
      </div>
    </OverlayModal>
  );
}
