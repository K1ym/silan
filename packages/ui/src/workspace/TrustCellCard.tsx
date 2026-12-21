import { useEffect, useMemo, useState } from "react";
import { CaretDown, CaretRight } from "../icons";
import { cn } from "../lib/cn";
import type { SilanTone } from "../lib/types";
import { Badge } from "../primitives/Badge";
import { Button } from "../primitives/Button";
import { SegmentedControl } from "../primitives/SegmentedControl";
import { SelectField } from "../primitives/SelectField";

export const TRUST_CELL_MIN_FILES = 1;
export const TRUST_CELL_MAX_FILES = 10;

export type TrustCellState = "learning" | "amortized" | "revoked" | "frozen_by_user";
export type TrustCellEffectClass = "pure_read" | "reversible";
export type TrustCellEventKind =
  | "human_confirm"
  | "human_reject"
  | "human_undo"
  | "auto_exec"
  | "drift_revoked"
  | "epoch_revoked"
  | "mandate_flip_revoked"
  | "ttl_expired"
  | "user_freeze"
  | "user_unfreeze";

export type TrustCellEnvelope = {
  maxFilesPerAction: number;
  maxOpsPerHour: number;
  maxBytesChanged?: number;
  maxCostUsdPerOp?: number;
};

export type TrustCellEnvelopeOption = {
  value: string;
  label: string;
  maxFilesPerAction: number;
  maxOpsPerHour?: number;
  description?: string;
};

export type TrustCellEventItem = {
  id: string;
  eventKind: TrustCellEventKind | string;
  createdAtLabel?: string;
  createdAtMs?: number;
};

export type TrustCellEventsState = {
  loading?: boolean;
  events: readonly TrustCellEventItem[];
  error?: string | null;
};

export type TrustCellItem = {
  id: string;
  spaceId?: string;
  actionClass: string;
  actionLabel?: string;
  targetScope: string;
  effectClass: TrustCellEffectClass;
  state: TrustCellState;
  consecutiveConfirmations: number;
  requiredConfirmations: number;
  envelope: TrustCellEnvelope;
  envelopePresetValue?: string;
};

export type TrustCellSpaceOption = {
  id: string;
  name: string;
};

export function clampMaxFilesPerAction(value: number): number {
  if (!Number.isFinite(value)) return TRUST_CELL_MIN_FILES;
  return Math.min(TRUST_CELL_MAX_FILES, Math.max(TRUST_CELL_MIN_FILES, Math.round(value)));
}

export function isEnvelopeWidening(draftMaxFiles: number, savedMaxFiles: number): boolean {
  return clampMaxFilesPerAction(draftMaxFiles) > clampMaxFilesPerAction(savedMaxFiles);
}

export function describeTrustCellActionClass(actionClass: string): string {
  const low = actionClass.toLowerCase();
  if (low.includes("file") && low.includes("write")) return "本地文件修改";
  if (low.includes("file") && low.includes("read")) return "本地文件读取";
  if (low.includes("email") || low.includes("mail")) return "邮件自动整理";
  if (low.includes("calendar")) return "日历读取与同步";
  if (low.includes("note")) return "动态笔记修订";
  return actionClass;
}

const EVENT_KIND_LABELS: Record<TrustCellEventKind, string> = {
  human_confirm: "人工确认通过",
  human_reject: "人工拒绝操作",
  human_undo: "人工回退变更",
  auto_exec: "自动规则执行",
  drift_revoked: "因环境变动失效",
  epoch_revoked: "因权限更新失效",
  mandate_flip_revoked: "因授权变更失效",
  ttl_expired: "到达有效期自动过期",
  user_freeze: "已手动冻结",
  user_unfreeze: "已恢复生效",
};

export function describeTrustCellEventKind(kind: TrustCellEventKind | string): string {
  return (EVENT_KIND_LABELS as Record<string, string>)[kind] ?? kind;
}

function formatEventTime(ev: TrustCellEventItem): string {
  if (ev.createdAtLabel) return ev.createdAtLabel;
  if (typeof ev.createdAtMs !== "number" || !Number.isFinite(ev.createdAtMs)) return "";
  try {
    return new Date(ev.createdAtMs).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function describeCellState(cell: TrustCellItem): { label: string; tone: SilanTone } {
  if (cell.state === "amortized") return { label: "生效中", tone: "accent" };
  if (cell.state === "frozen_by_user") return { label: "已冻结", tone: "amber" };
  if (cell.state === "revoked") return { label: "已撤销", tone: "neutral" };
  return {
    label: `学习中 ${cell.consecutiveConfirmations}/${cell.requiredConfirmations}`,
    tone: "neutral",
  };
}

export type TrustCellCardProps = {
  cell: TrustCellItem;
  disabled?: boolean;
  busy?: boolean;
  savingEnvelope?: boolean;
  envelopeOptions?: readonly TrustCellEnvelopeOption[];
  eventsOpen?: boolean;
  eventsState?: TrustCellEventsState;
  onToggleEvents?: (cellId: string, nextOpen: boolean) => void;
  onFreezeToggle?: (cell: TrustCellItem, unfreeze: boolean) => Promise<void> | void;
  onReset?: (cell: TrustCellItem) => Promise<void> | void;
  onRevoke?: (cell: TrustCellItem) => Promise<void> | void;
  onSaveEnvelope?: (
    cell: TrustCellItem,
    nextMaxFiles: number,
    presetValue?: string,
  ) => Promise<void> | void;
  className?: string;
};

/**
 * Pure Props-only trust cell & bounded capability envelope (`1..10` files) card.
 */
export function TrustCellCard({
  cell,
  disabled = false,
  busy = false,
  savingEnvelope = false,
  envelopeOptions,
  eventsOpen: controlledEventsOpen,
  eventsState,
  onToggleEvents,
  onFreezeToggle,
  onReset,
  onRevoke,
  onSaveEnvelope,
  className,
}: TrustCellCardProps) {
  const saved = clampMaxFilesPerAction(cell.envelope.maxFilesPerAction);
  const [draftMaxFiles, setDraftMaxFiles] = useState<number>(saved);
  const [localEventsOpen, setLocalEventsOpen] = useState(false);

  useEffect(() => {
    setDraftMaxFiles(saved);
  }, [saved, cell.id]);

  const openLog = controlledEventsOpen ?? localEventsOpen;
  const st = describeCellState(cell);
  const isFrozen = cell.state === "frozen_by_user";
  const isRevoked = cell.state === "revoked";
  const changed = draftMaxFiles !== saved;
  const widened = isEnvelopeWidening(draftMaxFiles, saved);
  const controlsDisabled = disabled || busy || savingEnvelope;

  const matchedPreset = useMemo(() => {
    if (!envelopeOptions || envelopeOptions.length === 0) return null;
    const byFiles = envelopeOptions.find(
      (o) => clampMaxFilesPerAction(o.maxFilesPerAction) === draftMaxFiles,
    );
    return byFiles ?? envelopeOptions.find((o) => o.value === cell.envelopePresetValue) ?? null;
  }, [cell.envelopePresetValue, draftMaxFiles, envelopeOptions]);

  const presetValues = useMemo(
    () => (envelopeOptions ?? []).map((o) => o.value),
    [envelopeOptions],
  );
  const presetLabels = useMemo(
    () => Object.fromEntries((envelopeOptions ?? []).map((o) => [o.value, o.label])),
    [envelopeOptions],
  );

  const handleSelectPreset = (nextVal: string) => {
    const target = envelopeOptions?.find((o) => o.value === nextVal);
    if (!target) return;
    setDraftMaxFiles(clampMaxFilesPerAction(target.maxFilesPerAction));
  };

  const handleToggleEvents = () => {
    const next = !openLog;
    if (controlledEventsOpen === undefined) {
      setLocalEventsOpen(next);
    }
    onToggleEvents?.(cell.id, next);
  };

  return (
    <div className={cn("py-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-base text-ink">
            <span>{cell.actionLabel ?? describeTrustCellActionClass(cell.actionClass)}</span>
            <Badge tone={st.tone}>{st.label}</Badge>
          </div>
          <div className="mt-0.5 truncate text-meta text-ink-3">
            作用范围：{cell.targetScope} · {cell.effectClass === "pure_read" ? "仅只读" : "可撤销修改"} · 每小时上限{" "}
            {cell.envelope.maxOpsPerHour} 次
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1">
          <button
            type="button"
            aria-expanded={openLog}
            onClick={handleToggleEvents}
            className="inline-flex items-center gap-0.5 rounded-control px-2 py-1 text-meta text-ink-3 hover:bg-hover hover:text-ink"
          >
            {openLog ? <CaretDown size={11.5} /> : <CaretRight size={11.5} />}
            <span>记录</span>
          </button>
          {!isRevoked && (
            <>
              {onFreezeToggle && (
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={busy || disabled}
                  onClick={() => void onFreezeToggle(cell, isFrozen)}
                >
                  {isFrozen ? "恢复" : "冻结"}
                </Button>
              )}
              {onReset && (
                <Button
                  variant="quiet"
                  size="xs"
                  disabled={busy || disabled}
                  onClick={() => void onReset(cell)}
                >
                  重置学习
                </Button>
              )}
              {onRevoke && (
                <Button
                  variant="quiet"
                  size="xs"
                  disabled={busy || disabled}
                  onClick={() => void onRevoke(cell)}
                  className="text-red"
                >
                  撤销
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {!isRevoked && (
        <div className="mt-2.5 border-t border-line-soft pt-2.5">
          {envelopeOptions && envelopeOptions.length > 0 && (
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-meta text-ink-3">能力封套档位</span>
              {envelopeOptions.length <= 4 ? (
                <SegmentedControl
                  options={presetValues}
                  value={matchedPreset?.value ?? presetValues[0] ?? ""}
                  labels={presetLabels}
                  onChange={handleSelectPreset}
                  className="h-7"
                />
              ) : (
                <SelectField
                  ariaLabel="选择能力封套档位"
                  size="sm"
                  disabled={controlsDisabled}
                  value={matchedPreset?.value ?? ""}
                  onValueChange={handleSelectPreset}
                  options={envelopeOptions.map((o) => ({ value: o.value, label: o.label }))}
                />
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-meta text-ink-2">单次最多自动改动文件数（1–10）</span>
            <div className="flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label="单次文件上限调节"
                className="inline-flex h-7 items-center overflow-hidden rounded-control border border-line-strong bg-surface"
              >
                <button
                  type="button"
                  aria-label="减少 1 份"
                  disabled={controlsDisabled || draftMaxFiles <= TRUST_CELL_MIN_FILES}
                  onClick={() => setDraftMaxFiles((v) => clampMaxFilesPerAction(v - 1))}
                  className="flex h-full w-6 items-center justify-center text-ui text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-35"
                >
                  −
                </button>
                <span className="min-w-11 border-x border-line-soft px-1.5 text-center font-mono text-meta text-ink tabular-nums">
                  {draftMaxFiles} 份
                </span>
                <button
                  type="button"
                  aria-label="增加 1 份"
                  disabled={controlsDisabled || draftMaxFiles >= TRUST_CELL_MAX_FILES}
                  onClick={() => setDraftMaxFiles((v) => clampMaxFilesPerAction(v + 1))}
                  className="flex h-full w-6 items-center justify-center text-ui text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-35"
                >
                  +
                </button>
              </div>
              <input
                type="range"
                min={TRUST_CELL_MIN_FILES}
                max={TRUST_CELL_MAX_FILES}
                step={1}
                disabled={controlsDisabled}
                value={draftMaxFiles}
                onChange={(e) => setDraftMaxFiles(clampMaxFilesPerAction(Number(e.target.value)))}
                aria-label="单次最多自动改动文件数滑块"
                className="silan-range w-24"
              />
              <Button
                variant={changed ? "primary" : "secondary"}
                size="xs"
                disabled={!changed || controlsDisabled || !onSaveEnvelope}
                onClick={() => void onSaveEnvelope?.(cell, draftMaxFiles, matchedPreset?.value)}
              >
                {savingEnvelope ? "保存中…" : "保存上限"}
              </Button>
            </div>
          </div>

          {widened && (
            <div
              data-widening-notice={cell.id}
              className="mt-2 rounded-r-control border-l-2 border-amber bg-amber-tint px-2.5 py-2 text-meta text-ink"
            >
              调高后该规则在单次批量改动 &lt;= {draftMaxFiles} 份文件时可免逐份确认；超出或涉及不可逆操作仍停在「待确认」，且支持一键撤回并自动降权。
            </div>
          )}
        </div>
      )}

      {openLog && (
        <div className="mt-2.5 ml-2 border-l border-line-strong pl-3 text-meta">
          {eventsState?.loading ? (
            <div className="py-1 text-ink-3">正在读取运行记录…</div>
          ) : eventsState?.error ? (
            <div className="py-1 text-red">{eventsState.error}</div>
          ) : (eventsState?.events ?? []).length === 0 ? (
            <div className="py-1 text-ink-3">暂无执行记录。</div>
          ) : (
            <div className="divide-y divide-line-soft">
              {(eventsState?.events ?? []).map((ev) => (
                <div key={ev.id} className="flex items-center justify-between gap-2 py-1.5 text-micro">
                  <span className="text-ink-2">{describeTrustCellEventKind(ev.eventKind)}</span>
                  <span className="font-mono text-ink-4">{formatEventTime(ev)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export type TrustCellListViewProps = {
  title?: string;
  spaces?: readonly TrustCellSpaceOption[];
  selectedSpaceId?: string | null;
  onSelectSpace?: (spaceId: string | null) => void;
  cells: readonly TrustCellItem[];
  loading?: boolean;
  disabled?: boolean;
  busyCellId?: string | null;
  savingEnvelopeCellId?: string | null;
  expandedCellId?: string | null;
  eventsByCell?: Readonly<Record<string, TrustCellEventsState>>;
  envelopeOptions?: readonly TrustCellEnvelopeOption[];
  onToggleEvents?: (cellId: string, nextOpen: boolean) => void;
  onFreezeToggle?: (cell: TrustCellItem, unfreeze: boolean) => Promise<void> | void;
  onReset?: (cell: TrustCellItem) => Promise<void> | void;
  onRevoke?: (cell: TrustCellItem) => Promise<void> | void;
  onSaveEnvelope?: (
    cell: TrustCellItem,
    nextMaxFiles: number,
    presetValue?: string,
  ) => Promise<void> | void;
  className?: string;
};

/**
 * Pure Props-only space-scoped list of trust cells with space filter `SelectField`.
 */
export function TrustCellListView({
  title = "生效授权（自动处理规则）",
  spaces,
  selectedSpaceId,
  onSelectSpace,
  cells,
  loading = false,
  disabled = false,
  busyCellId = null,
  savingEnvelopeCellId = null,
  expandedCellId: controlledExpandedId,
  eventsByCell,
  envelopeOptions,
  onToggleEvents,
  onFreezeToggle,
  onReset,
  onRevoke,
  onSaveEnvelope,
  className,
}: TrustCellListViewProps) {
  const [internalExpandedId, setInternalExpandedId] = useState<string | null>(null);
  const effectiveExpandedId =
    controlledExpandedId !== undefined ? controlledExpandedId : internalExpandedId;
  const hasSpacesFilter = spaces !== undefined;
  const noActiveSpace = hasSpacesFilter && (!selectedSpaceId || spaces.length === 0);

  const handleToggle = (cellId: string, nextOpen: boolean) => {
    if (controlledExpandedId === undefined) {
      setInternalExpandedId(nextOpen ? cellId : null);
    }
    onToggleEvents?.(cellId, nextOpen);
  };

  return (
    <div className={className}>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 pb-1.5 text-meta font-medium text-ink-4">
        <span>{title}</span>
        {spaces && spaces.length > 1 && onSelectSpace && (
          <SelectField
            ariaLabel="筛选规则所属空间"
            size="sm"
            className="max-w-44 font-normal"
            value={selectedSpaceId ?? ""}
            onValueChange={(v) => {
              onSelectSpace(v || null);
              if (controlledExpandedId === undefined) setInternalExpandedId(null);
            }}
            options={spaces.map((sp) => ({ value: sp.id, label: sp.name }))}
          />
        )}
      </div>

      {noActiveSpace ? (
        <div className="py-3 text-meta text-ink-3">
          创建空间后，日常重复确认的低风险操作可在此管理自动授权规则。
        </div>
      ) : loading ? (
        <div className="py-3 text-meta text-ink-3">正在读取自动处理规则…</div>
      ) : cells.length === 0 ? (
        <div className="py-3 text-meta text-ink-3">
          当前空间尚无生效中的自动处理规则，所有敏感操作都会先请你确认。
        </div>
      ) : (
        <div className="divide-y divide-line-soft">
          {cells.map((cell) => (
            <TrustCellCard
              key={cell.id}
              cell={cell}
              disabled={disabled}
              busy={busyCellId === cell.id}
              savingEnvelope={savingEnvelopeCellId === cell.id}
              envelopeOptions={envelopeOptions}
              eventsOpen={effectiveExpandedId === cell.id}
              eventsState={eventsByCell?.[cell.id]}
              onToggleEvents={handleToggle}
              onFreezeToggle={onFreezeToggle}
              onReset={onReset}
              onRevoke={onRevoke}
              onSaveEnvelope={onSaveEnvelope}
            />
          ))}
        </div>
      )}
    </div>
  );
}
