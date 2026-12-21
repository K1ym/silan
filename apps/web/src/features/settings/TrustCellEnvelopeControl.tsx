import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { updateTrustCellEnvelope } from "@/api/governanceApi";
import { queryKeys } from "@/lib/queryKeys";
import { Button } from "@/ui/Button";

export const TRUST_CELL_MIN_FILES = 1;
export const TRUST_CELL_MAX_FILES = 10;

export function clampMaxFilesPerAction(value: number): number {
  if (!Number.isFinite(value)) return TRUST_CELL_MIN_FILES;
  return Math.min(TRUST_CELL_MAX_FILES, Math.max(TRUST_CELL_MIN_FILES, Math.round(value)));
}

export function isEnvelopeWidening(draftMaxFiles: number, savedMaxFiles: number): boolean {
  return clampMaxFilesPerAction(draftMaxFiles) > clampMaxFilesPerAction(savedMaxFiles);
}

/**
 * Bounded `maxFilesPerAction` (1..10) stepper + slider + widening-only notice (`<= 115 LOC`).
 * Preserves controlled `<input type="range">` DOM node across drags and only warns when widening.
 */
export function TrustCellEnvelopeControl({
  cellId,
  spaceId,
  savedMaxFiles,
  daemonReady,
  onNotify,
}: {
  cellId: string;
  spaceId: string;
  savedMaxFiles: number;
  daemonReady: boolean;
  onNotify: (msg: string) => void;
}) {
  const saved = clampMaxFilesPerAction(savedMaxFiles);
  const [draftMaxFiles, setDraftMaxFiles] = useState<number>(saved);
  const [saving, setSaving] = useState(false);
  const queryClient = useQueryClient();

  useEffect(() => { setDraftMaxFiles(saved); }, [saved]);

  const changed = draftMaxFiles !== saved;
  const widened = isEnvelopeWidening(draftMaxFiles, saved);
  const disabled = !daemonReady || saving;

  const saveEnvelope = async () => {
    if (!changed || disabled) return;
    setSaving(true);
    try {
      const res = await updateTrustCellEnvelope(cellId, { maxFilesPerAction: draftMaxFiles });
      await queryClient.invalidateQueries({ queryKey: queryKeys.trustCells(spaceId) });
      onNotify(
        res.widened
          ? `已将单次自动处理上限调整为 ${draftMaxFiles} 份文件（仍支持一键撤回并自动降权）`
          : `已收窄单次自动处理上限至 ${draftMaxFiles} 份文件`,
      );
    } catch (err) {
      onNotify(`保存文件上限失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setSaving(false); }
  };

  return (
    <div className="mt-2.5 border-t border-line-soft pt-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-meta text-ink-2">单次最多自动改动文件数（1–10）</span>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="单次文件上限调节" className="inline-flex h-7 items-center overflow-hidden rounded-control border border-line-strong bg-surface">
            <button
              type="button"
              aria-label="减少 1 份"
              disabled={disabled || draftMaxFiles <= TRUST_CELL_MIN_FILES}
              onClick={() => setDraftMaxFiles((v) => clampMaxFilesPerAction(v - 1))}
              className="flex h-full w-6 items-center justify-center text-ui text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-35"
            >−</button>
            <span className="min-w-11 border-x border-line-soft px-1.5 text-center font-mono text-meta text-ink tabular-nums">{draftMaxFiles} 份</span>
            <button
              type="button"
              aria-label="增加 1 份"
              disabled={disabled || draftMaxFiles >= TRUST_CELL_MAX_FILES}
              onClick={() => setDraftMaxFiles((v) => clampMaxFilesPerAction(v + 1))}
              className="flex h-full w-6 items-center justify-center text-ui text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-35"
            >+</button>
          </div>
          <input
            type="range"
            min={TRUST_CELL_MIN_FILES}
            max={TRUST_CELL_MAX_FILES}
            step={1}
            disabled={disabled}
            value={draftMaxFiles}
            onChange={(e) => setDraftMaxFiles(clampMaxFilesPerAction(Number(e.target.value)))}
            aria-label="单次最多自动改动文件数滑块"
            className="silan-range w-24"
          />
          <Button variant={changed ? "primary" : "secondary"} size="xs" disabled={!changed || disabled} onClick={() => void saveEnvelope()}>
            {saving ? "保存中…" : "保存上限"}
          </Button>
        </div>
      </div>
      {widened && (
        <div data-widening-notice={cellId} className="mt-2 rounded-r-control border-l-2 border-amber bg-amber-tint px-2.5 py-2 text-meta text-ink">
          调高后该规则在单次批量改动 &lt;= {draftMaxFiles} 份文件时可免逐份确认；超出或涉及不可逆操作仍停在「待确认」，且支持一键撤回并自动降权。
        </div>
      )}
    </div>
  );
}
