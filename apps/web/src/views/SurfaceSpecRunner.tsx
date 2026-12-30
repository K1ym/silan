import { useCallback, useEffect, useMemo, useState } from "react";
import {
  evaluateSafeSurfaceFormula, validateSafeSurfaceFormula,
  type EvaluateSurfaceBindingResult, type PersonalSoftwareHistoricalRecord,
  type PersonalSoftwareParamMap, type ResolveSurfaceRuleEvolutionResult,
  type SurfaceDataBindingSource, type SurfacePrimitive, type SurfaceRuleEvolutionPreview,
  type SurfaceRuleEvolutionProposal, type SurfaceSpecV1, type SurfaceState,
} from "@silan/contracts";
import {
  Badge, Button, Combobox, DiffView, EmptyState, ErrorBanner, Icon, Input, Switch, Tabs, Textarea,
} from "@silan/ui/components";
import {
  appendCanvasNodeRecord, evaluateSurfaceBinding, listCanvasNodeRecords,
  previewNodeRuleEvolution, resolveNodeRuleEvolution, validateSurfaceSpec,
  type SurfaceValidationIssue,
} from "../transport/surface-today-api.ts";

export interface SurfaceSpecRunnerProps {
  readonly spec: SurfaceSpecV1;
  readonly spaceId?: string | null;
  readonly canvasId?: string;
  readonly nodeId?: string;
  readonly canvasRevision?: number;
  readonly compact?: boolean;
  readonly autoValidate?: boolean;
  readonly onStateChange?: (nextState: SurfaceState) => void;
  readonly onSpecUpdated?: (nextSpec: SurfaceSpecV1, resolution: ResolveSurfaceRuleEvolutionResult) => void;
  readonly onToast?: (message: string) => void;
  readonly className?: string;
}

type RunnerTab = "run" | "records" | "evolve";

const PRIMITIVE_LABELS: Readonly<Record<SurfacePrimitive["kind"], string>> = {
  structured_table: "数据表格",
  comparison_matrix: "方案对比",
  parameter_tuner: "参数测算",
  data_series_chart: "数据趋势",
  checklist_plan: "行动清单",
  decision_choice: "决策选择",
  metric_strip: "关键指标",
  diff_preview: "变更对比",
};

const BINDING_SOURCE_LABELS: Readonly<Record<SurfaceDataBindingSource, string>> = {
  commitments: "跟进清单",
  today_calendar: "今日日历",
  wiki_stats: "知识库统计",
  space_notes: "空间笔记",
  space_memory_summary: "空间记忆摘要",
  note_table: "笔记表格",
};

const formatNum = (v: number, precision?: number): string =>
  !Number.isFinite(v) ? "—" : precision !== undefined ? v.toFixed(precision) : Number.isInteger(v) ? String(v) : String(Number(v.toFixed(4)));

const alignCls = (align: "left" | "center" | "right"): string =>
  align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left";

function formatCell(
  value: string | number | boolean | null | readonly string[] | undefined,
  format: "text" | "number" | "currency" | "percent" | "date" | "badge",
): string {
  if (value === null || value === undefined) return "—";
  if (Array.isArray(value)) return value.join("、") || "—";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value === "number") {
    if (format === "currency") return `¥${value.toLocaleString("zh-CN")}`;
    if (format === "percent") return `${formatNum(value, 1)}%`;
    return formatNum(value);
  }
  return String(value);
}

function formatSavedTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function SurfaceSpecRunner({
  spec, spaceId, canvasId, nodeId, canvasRevision, compact = false,
  autoValidate = false, onStateChange, onSpecUpdated, onToast, className,
}: SurfaceSpecRunnerProps) {
  const [activeSpec, setActiveSpec] = useState<SurfaceSpecV1>(spec);
  const [runnerTab, setRunnerTab] = useState<RunnerTab>("run");
  const [localState, setLocalState] = useState<SurfaceState>(() => ({ ...(spec.state ?? {}) }));

  const [validating, setValidating] = useState(false);
  const [validationState, setValidationState] = useState<
    | { readonly status: "idle" }
    | { readonly status: "valid" }
    | { readonly status: "invalid"; readonly error: string; readonly issues: readonly SurfaceValidationIssue[] }
  >({ status: "idle" });

  const [bindingLoading, setBindingLoading] = useState(false);
  const [bindingResult, setBindingResult] = useState<EvaluateSurfaceBindingResult | null>(null);
  const [bindingError, setBindingError] = useState<string | null>(null);

  const [sort, setSort] = useState<{ key: string | null; dir: "asc" | "desc" }>({ key: null, dir: "asc" });
  const [tableFilter, setTableFilter] = useState("");
  const [decisionFilter, setDecisionFilter] = useState("");

  const hasCanvasPersistence = Boolean(spaceId && canvasId && nodeId);
  const [recordsLoading, setRecordsLoading] = useState(false);
  const [recordsError, setRecordsError] = useState<string | null>(null);
  const [records, setRecords] = useState<PersonalSoftwareHistoricalRecord[]>([]);
  const [ruleVersion, setRuleVersion] = useState(1);
  const [manualOverrides, setManualOverrides] = useState<PersonalSoftwareParamMap>({});
  const [recordDraft, setRecordDraft] = useState({ label: "", note: "", lockOverrides: true });
  const [savingRecord, setSavingRecord] = useState(false);

  const initDerived = activeSpec.primitive.kind === "parameter_tuner" ? activeSpec.primitive.derived[0] : undefined;
  const [evolveForm, setEvolveForm] = useState({
    derivedId: initDerived?.id ?? "", derivedLabel: initDerived?.label ?? "",
    formula: initDerived?.formula ?? "", summary: "", applyToRecord: true, recordLabel: "",
  });
  const [evolvePreview, setEvolvePreview] = useState<SurfaceRuleEvolutionPreview | null>(null);
  const [evolveBusy, setEvolveBusy] = useState(false);
  const [evolveError, setEvolveError] = useState<string | null>(null);

  useEffect(() => {
    setActiveSpec(spec);
    setLocalState({ ...(spec.state ?? {}) });
    setValidationState({ status: "idle" });
    setEvolvePreview(null);
    if (spec.primitive.kind === "parameter_tuner" && spec.primitive.derived[0]) {
      const d0 = spec.primitive.derived[0];
      setEvolveForm((prev) => ({ ...prev, derivedId: d0.id, derivedLabel: d0.label, formula: d0.formula }));
    }
  }, [spec]);

  const updateStateValue = useCallback(
    (key: string, value: string | number | boolean | null | string[]) => {
      setLocalState((prev) => {
        const next: SurfaceState = { ...prev, [key]: value };
        onStateChange?.(next);
        return next;
      });
    },
    [onStateChange],
  );

  const handleValidate = useCallback(async () => {
    setValidating(true);
    try {
      const res = await validateSurfaceSpec(activeSpec);
      setValidationState(res.valid ? { status: "valid" } : { status: "invalid", error: res.error, issues: res.issues });
    } catch (err) {
      setValidationState({ status: "invalid", error: err instanceof Error ? err.message : "校验失败", issues: [] });
    } finally {
      setValidating(false);
    }
  }, [activeSpec]);

  const handleEvaluateBinding = useCallback(async () => {
    if (!spaceId || !activeSpec.binding) return;
    setBindingLoading(true);
    setBindingError(null);
    try {
      setBindingResult((await evaluateSurfaceBinding(spaceId, activeSpec.binding)).evaluation);
    } catch (err) {
      setBindingError(err instanceof Error ? err.message : "数据绑定读取失败");
    } finally {
      setBindingLoading(false);
    }
  }, [spaceId, activeSpec.binding]);

  const loadRecords = useCallback(async () => {
    if (!spaceId || !canvasId || !nodeId) return;
    setRecordsLoading(true);
    setRecordsError(null);
    try {
      const res = await listCanvasNodeRecords(spaceId, canvasId, nodeId);
      setRecords(res.records ?? []);
      setRuleVersion(res.ruleVersion ?? 1);
      setManualOverrides(res.manualOverrides ?? {});
    } catch (err) {
      setRecordsError(err instanceof Error ? err.message : "加载历史记录失败");
    } finally {
      setRecordsLoading(false);
    }
  }, [spaceId, canvasId, nodeId]);

  useEffect(() => { if (autoValidate) void handleValidate(); }, [autoValidate, handleValidate]);
  useEffect(() => { if (spaceId && activeSpec.binding?.refreshMode === "on_open") void handleEvaluateBinding(); }, [spaceId, activeSpec.binding, handleEvaluateBinding]);
  useEffect(() => { if (hasCanvasPersistence) void loadRecords(); }, [hasCanvasPersistence, loadRecords]);

  const tunerVars = useMemo(() => {
    const vars: Record<string, number> = {};
    if (activeSpec.primitive.kind !== "parameter_tuner") return vars;
    for (const inp of activeSpec.primitive.inputs) {
      const sVal = localState[inp.id];
      const oVal = manualOverrides[inp.id];
      const chosen = typeof sVal === "number" && Number.isFinite(sVal) ? sVal : typeof oVal === "number" && Number.isFinite(oVal) ? oVal : inp.value;
      vars[inp.id] = Math.min(inp.max, Math.max(inp.min, chosen));
    }
    return vars;
  }, [activeSpec.primitive, localState, manualOverrides]);

  const handleSaveRecord = async () => {
    const label = recordDraft.label.trim();
    if (!spaceId || !canvasId || !nodeId || !label) return;
    setSavingRecord(true);
    setRecordsError(null);
    try {
      const inputOverrides: PersonalSoftwareParamMap = activeSpec.primitive.kind === "parameter_tuner"
        ? { ...tunerVars }
        : (Object.fromEntries(Object.entries(localState).filter(([, v]) => !Array.isArray(v))) as PersonalSoftwareParamMap);
      const res = await appendCanvasNodeRecord(spaceId, canvasId, nodeId, {
        label, inputOverrides, lockManualOverrides: recordDraft.lockOverrides,
        ...(recordDraft.note.trim() ? { note: recordDraft.note.trim() } : {}),
      });
      setRecords((prev) => [...prev, res.record]);
      if (recordDraft.lockOverrides) setManualOverrides((prev) => ({ ...prev, ...inputOverrides }));
      setRecordDraft((prev) => ({ ...prev, label: "", note: "" }));
      onToast?.(`已保存记录「${res.record.label}」`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "保存记录失败";
      setRecordsError(msg);
      onToast?.(`保存失败：${msg}`);
    } finally {
      setSavingRecord(false);
    }
  };

  const buildEvolutionProposal = (): SurfaceRuleEvolutionProposal | null => {
    if (activeSpec.primitive.kind !== "parameter_tuner") return null;
    const targetId = evolveForm.derivedId.trim();
    const formula = evolveForm.formula.trim();
    if (!targetId || !formula) return null;
    const existing = activeSpec.primitive.derived.find((d) => d.id === targetId);
    const updatedItem = {
      id: targetId, label: evolveForm.derivedLabel.trim() || existing?.label || targetId, formula,
      ...(existing?.unit ? { unit: existing.unit } : {}),
      ...(existing?.precision !== undefined ? { precision: existing.precision } : {}),
    };
    const nextDerived = existing
      ? activeSpec.primitive.derived.map((d) => (d.id === targetId ? updatedItem : d))
      : [...activeSpec.primitive.derived, updatedItem];
    return {
      summary: evolveForm.summary.trim() || `调整公式 ${targetId}`,
      addInputs: [], updateDerived: nextDerived, privilegeDelta: "none", grantedNewCapabilities: [],
      requestsDirectoryAccess: false, requestsExternalEgress: false, requestsScriptExecution: false,
    };
  };

  const handlePreviewEvolution = async () => {
    if (!spaceId || !canvasId || !nodeId) return;
    const proposal = buildEvolutionProposal();
    if (!proposal) { setEvolveError("请填写有效的输出标识和计算公式"); return; }
    const allowedIds = activeSpec.primitive.kind === "parameter_tuner" ? activeSpec.primitive.inputs.map((i) => i.id) : [];
    const check = validateSafeSurfaceFormula(evolveForm.formula.trim(), allowedIds);
    if (!check.ok) { setEvolveError(check.error ?? "公式格式无效"); return; }
    setEvolveBusy(true);
    setEvolveError(null);
    try {
      const res = await previewNodeRuleEvolution(spaceId, canvasId, nodeId, { proposal, activeInputValues: tunerVars });
      setEvolvePreview(res.preview);
    } catch (err) {
      setEvolveError(err instanceof Error ? err.message : "预览规则演进失败");
    } finally {
      setEvolveBusy(false);
    }
  };

  const handleResolveEvolution = async (decision: "adopt" | "reject") => {
    if (!spaceId || !canvasId || !nodeId) return;
    const proposal = buildEvolutionProposal();
    if (!proposal) return;
    setEvolveBusy(true);
    setEvolveError(null);
    try {
      const res = await resolveNodeRuleEvolution(spaceId, canvasId, nodeId, {
        decision, proposal, applyToActiveRecord: evolveForm.applyToRecord,
        ...(evolveForm.applyToRecord && evolveForm.recordLabel.trim() ? { activeRecordLabel: evolveForm.recordLabel.trim() } : {}),
        activeInputValues: tunerVars,
        ...(canvasRevision !== undefined ? { baseRevision: canvasRevision } : {}),
      });
      const resolved = res.result;
      setRuleVersion(resolved.ruleVersion);
      setManualOverrides(resolved.preservedHumanOverrides);
      setEvolvePreview(null);
      if (resolved.applied) {
        setActiveSpec(resolved.updatedSpec);
        if (resolved.savedActiveRecord) setRecords((prev) => [...prev, resolved.savedActiveRecord!]);
        onSpecUpdated?.(resolved.updatedSpec, resolved);
        onToast?.(`已采纳新规则（规则 v${resolved.ruleVersion}）`);
        setRunnerTab("run");
      } else {
        onToast?.("已拒绝规则变更，原规则与历史记录未受影响");
      }
    } catch (err) {
      setEvolveError(err instanceof Error ? err.message : "确认规则演进失败");
    } finally {
      setEvolveBusy(false);
    }
  };

  const tabItems = useMemo(() => {
    const items: Array<{ value: RunnerTab; label: string; count?: number }> = [{ value: "run", label: "交互运行" }];
    if (hasCanvasPersistence) {
      items.push({ value: "records", label: "历史记录", count: records.length });
      if (activeSpec.primitive.kind === "parameter_tuner") items.push({ value: "evolve", label: "规则演进" });
    }
    return items;
  }, [hasCanvasPersistence, records.length, activeSpec.primitive.kind]);

  const renderPrimitive = () => {
    const p = activeSpec.primitive;
    switch (p.kind) {
      case "structured_table": {
        const sourceRows = bindingResult && bindingResult.items.length > 0 ? bindingResult.items : p.rows;
        const q = tableFilter.trim().toLowerCase();
        const filtered = q ? sourceRows.filter((row) => p.columns.some((c) => String(row[c.key] ?? "").toLowerCase().includes(q))) : sourceRows;
        const sorted = sort.key
          ? [...filtered].sort((a, b) => {
              const av = a[sort.key!];
              const bv = b[sort.key!];
              const dir = sort.dir === "asc" ? 1 : -1;
              return typeof av === "number" && typeof bv === "number" ? (av - bv) * dir : String(av ?? "").localeCompare(String(bv ?? ""), "zh-CN") * dir;
            })
          : filtered;
        return (
          <div className="space-y-3">
            {p.caption ? <p className="text-micro text-ink-muted">{p.caption}</p> : null}
            {sourceRows.length > 4 ? <Input aria-label="筛选表格行" size="sm" prefixIcon="search" clearable value={tableFilter} onValueChange={setTableFilter} placeholder="筛选表格内容…" /> : null}
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-caption">
                <thead>
                  <tr className="border-b border-hairline text-ink-muted">
                    {p.columns.map((col) => (
                      <th key={col.key} className={`py-2 px-2 font-medium whitespace-nowrap ${alignCls(col.align)}`}>
                        {col.sortable ? (
                          <button type="button" onClick={() => setSort((cur) => (cur.key === col.key ? { key: col.key, dir: cur.dir === "asc" ? "desc" : "asc" } : { key: col.key, dir: "asc" }))} className="inline-flex items-center gap-1 hover:text-ink cursor-pointer">
                            <span>{col.label}</span>
                            {sort.key === col.key ? <Icon name={sort.dir === "asc" ? "chevronUp" : "chevronDown"} size="sm" /> : null}
                          </button>
                        ) : col.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {sorted.length === 0 ? (
                    <tr><td colSpan={p.columns.length} className="py-4 text-center text-ink-muted">暂无数据行</td></tr>
                  ) : sorted.map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-surface-hover transition-colors">
                      {p.columns.map((col) => {
                        const text = formatCell(row[col.key], col.format);
                        return (
                          <td key={col.key} className={`py-2 px-2 tabular-nums ${alignCls(col.align)}`}>
                            {col.format === "badge" && text !== "—" ? <Badge tone="neutral" size="xs">{text}</Badge> : <span className="text-ink">{text}</span>}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
                {p.summaryRow ? (
                  <tfoot>
                    <tr className="border-t border-subtle font-semibold text-ink">
                      {p.columns.map((col) => <td key={col.key} className={`py-2 px-2 tabular-nums ${alignCls(col.align)}`}>{formatCell(p.summaryRow?.[col.key], col.format)}</td>)}
                    </tr>
                  </tfoot>
                ) : null}
              </table>
            </div>
          </div>
        );
      }

      case "comparison_matrix":
        return (
          <div className="space-y-3">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-caption">
                <thead>
                  <tr className="border-b border-hairline">
                    <th className="py-2 px-2 text-left font-medium text-ink-muted">维度</th>
                    {p.options.map((opt) => (
                      <th key={opt.id} className="py-2 px-2 text-left font-semibold text-ink">
                        <div className="flex items-center gap-2">
                          <span>{opt.label}</span>
                          {opt.recommended ? <Badge tone="accent" size="xs">推荐</Badge> : null}
                        </div>
                        {opt.subtitle ? <div className="text-micro font-normal text-ink-muted mt-1">{opt.subtitle}</div> : null}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {p.criteria.map((crit) => (
                    <tr key={crit.id}>
                      <td className="py-2 px-2 font-medium text-ink-secondary whitespace-nowrap">
                        {crit.label}{crit.weight !== undefined ? <span className="text-micro text-ink-muted ml-1 tabular-nums">({crit.weight}%)</span> : null}
                      </td>
                      {p.options.map((opt) => <td key={opt.id} className="py-2 px-2 text-ink">{crit.values[opt.id] ?? "—"}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {p.verdict ? <div className="p-3 rounded-sm bg-recessed text-caption text-ink-secondary">{p.verdict}</div> : null}
          </div>
        );

      case "parameter_tuner":
        return (
          <div className="space-y-4">
            <div className="space-y-3">
              {p.inputs.map((inp) => {
                const cur = tunerVars[inp.id] ?? inp.value;
                const step = inp.step ?? 1;
                const isLocked = Object.prototype.hasOwnProperty.call(manualOverrides, inp.id);
                return (
                  <div key={inp.id} className="p-3 rounded-sm bg-recessed flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="text-caption font-medium text-ink">{inp.label}</span>
                        {isLocked ? <Badge tone="accent" size="xs" icon="lock">已锁定</Badge> : null}
                      </div>
                      <div className="text-micro text-ink-muted tabular-nums">范围 {formatNum(inp.min)} – {formatNum(inp.max)}{inp.unit ? ` ${inp.unit}` : ""}</div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Button variant="secondary" size="icon" aria-label={`减少 ${inp.label}`} disabled={cur <= inp.min} onClick={() => updateStateValue(inp.id, Math.max(inp.min, Number((cur - step).toFixed(6))))}>
                        <Icon name="minus" size="sm" />
                      </Button>
                      <div className="w-28">
                        <Input
                          aria-label={inp.label} type="number" variant="surface" size="sm" min={inp.min} max={inp.max} step={step} value={String(cur)}
                          onValueChange={(raw) => { const n = Number(raw); if (Number.isFinite(n)) updateStateValue(inp.id, Math.min(inp.max, Math.max(inp.min, n))); }}
                          suffix={inp.unit ? <span className="text-micro">{inp.unit}</span> : undefined}
                        />
                      </div>
                      <Button variant="secondary" size="icon" aria-label={`增加 ${inp.label}`} disabled={cur >= inp.max} onClick={() => updateStateValue(inp.id, Math.min(inp.max, Number((cur + step).toFixed(6))))}>
                        <Icon name="plus" size="sm" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="pt-3 border-t border-hairline space-y-2">
              <div className="text-micro font-medium text-ink-muted">测算结果</div>
              <div className="divide-y divide-hairline">
                {p.derived.map((der) => {
                  const computed = evaluateSafeSurfaceFormula(der.formula, tunerVars);
                  const displayVal = computed === null ? "—" : `${formatNum(computed, der.precision)}${der.unit ? ` ${der.unit}` : ""}`;
                  return (
                    <div key={der.id} className="py-2 flex items-baseline justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-ui font-medium text-ink">{der.label}</div>
                        <div className="text-micro font-mono text-ink-muted truncate">{der.formula}</div>
                      </div>
                      <div className="text-title font-semibold text-accent-text tabular-nums shrink-0">{displayVal}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        );

      case "data_series_chart": {
        const allY = p.series.flatMap((s) => s.points.map((pt) => pt.y));
        const maxY = Math.max(1, ...allY.map((v) => Math.abs(v)));
        const firstSeries = p.series[0];
        const pts = firstSeries?.points ?? [];
        const width = 320;
        const height = 120;
        const padX = 16;
        const padY = 12;
        const coords = pts.map((pt, i) => ({
          x: pts.length <= 1 ? width / 2 : padX + (i / (pts.length - 1)) * (width - padX * 2),
          y: height - padY - (Math.max(0, pt.y) / maxY) * (height - padY * 2),
          pt,
        }));
        return (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-micro text-ink-muted">
              <span>{p.xLabel ?? "横轴"} / {p.yLabel ?? "数值"}</span>
              <div className="flex flex-wrap items-center gap-2">
                {p.series.map((s) => <Badge key={s.id} tone="neutral" size="xs">{s.label}{s.unit ? ` (${s.unit})` : ""}</Badge>)}
              </div>
            </div>
            {coords.length > 0 ? (
              <div className="p-3 rounded-sm bg-recessed">
                <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-32 text-accent overflow-visible" role="img" aria-label={`${activeSpec.title} 图表`}>
                  {p.chartType === "bar" ? coords.map((c, idx) => {
                    const barW = Math.max(12, Math.floor((width - padX * 2) / Math.max(1, coords.length) - 8));
                    return <rect key={idx} x={c.x - barW / 2} y={c.y} width={barW} height={Math.max(2, height - padY - c.y)} rx={4} className="fill-current" />;
                  }) : (
                    <>
                      <polyline fill="none" stroke="currentColor" strokeWidth={2} points={coords.map((c) => `${c.x},${c.y}`).join(" ")} />
                      {coords.map((c, idx) => <circle key={idx} cx={c.x} cy={c.y} r={3.5} className="fill-current" />)}
                    </>
                  )}
                </svg>
              </div>
            ) : null}
            <div className="divide-y divide-hairline">
              {pts.map((pt, idx) => (
                <div key={idx} className="py-1 flex items-center justify-between text-caption">
                  <span className="text-ink-secondary">{pt.label ?? String(pt.x)}</span>
                  <span className="font-medium text-ink tabular-nums">{formatNum(pt.y)}{firstSeries?.unit ? ` ${firstSeries.unit}` : ""}</span>
                </div>
              ))}
            </div>
          </div>
        );
      }

      case "checklist_plan": {
        const doneCount = p.items.filter((it) => (typeof localState[it.id] === "boolean" ? localState[it.id] : it.checked)).length;
        return (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-micro text-ink-muted tabular-nums">
              <span>进度</span><span>已完成 {doneCount} / {p.items.length}</span>
            </div>
            <div className="divide-y divide-hairline">
              {p.items.map((item) => {
                const checked = typeof localState[item.id] === "boolean" ? Boolean(localState[item.id]) : item.checked;
                return (
                  <div key={item.id} className="py-3 flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className={`text-ui ${checked ? "line-through text-ink-muted" : "text-ink"}`}>{item.label}</div>
                      <div className="flex flex-wrap items-center gap-2 text-micro text-ink-muted">
                        {item.ownerDirection ? <Badge tone="neutral" size="xs">{item.ownerDirection === "owed_by_me" ? "我来跟进" : "对方跟进"}</Badge> : null}
                        {item.dueDate ? <span className="tabular-nums">{item.dueDate}</span> : null}
                        {item.note ? <span>{item.note}</span> : null}
                      </div>
                    </div>
                    <Switch checked={checked} onCheckedChange={(next) => updateStateValue(item.id, next)} ariaLabel={`切换 ${item.label}`} />
                  </div>
                );
              })}
            </div>
          </div>
        );
      }

      case "decision_choice": {
        const selectedIds = new Set<string>();
        if (Array.isArray(localState.selectedOptionIds)) localState.selectedOptionIds.forEach((id) => selectedIds.add(id));
        else if (typeof localState.selectedOptionId === "string") selectedIds.add(localState.selectedOptionId);
        else { if (p.selectedOptionId) selectedIds.add(p.selectedOptionId); (p.selectedOptionIds ?? []).forEach((id) => selectedIds.add(id)); }
        const visibleOptions = decisionFilter.trim()
          ? p.options.filter((o) => o.label.toLowerCase().includes(decisionFilter.trim().toLowerCase()))
          : p.options;
        const toggleOption = (optId: string) => {
          if (p.multiSelect) {
            const next = new Set(selectedIds);
            if (next.has(optId)) next.delete(optId); else next.add(optId);
            updateStateValue("selectedOptionIds", [...next]);
          } else updateStateValue("selectedOptionId", optId);
        };
        return (
          <div className="space-y-3">
            <h4 className="text-ui font-semibold text-ink">{p.question}</h4>
            {p.options.length > 4 ? (
              <Combobox ariaLabel="筛选决策选项" size="sm" value={decisionFilter} onValueChange={setDecisionFilter} options={p.options.map((o) => ({ value: o.label, label: o.label }))} placeholder="筛选候选方案…" />
            ) : null}
            <div className="divide-y divide-hairline">
              {visibleOptions.map((opt) => {
                const chosen = selectedIds.has(opt.id);
                return (
                  <div key={opt.id} className="py-3 space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <button type="button" onClick={() => toggleOption(opt.id)} className="flex-1 min-w-0 text-left space-y-1 cursor-pointer">
                        <div className="flex items-center gap-2">
                          <span className="text-ui font-medium text-ink">{opt.label}</span>
                          {chosen ? <Badge tone="accent" size="xs">已选</Badge> : null}
                        </div>
                        {opt.summary ? <p className="text-caption text-ink-secondary">{opt.summary}</p> : null}
                      </button>
                      <Switch checked={chosen} onCheckedChange={() => toggleOption(opt.id)} ariaLabel={`选择 ${opt.label}`} />
                    </div>
                    {opt.pros.length > 0 || opt.cons.length > 0 ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-micro">
                        {opt.pros.length > 0 ? <div className="p-2 rounded-sm bg-recessed space-y-1"><div className="font-medium text-success">优势</div>{opt.pros.map((pro, idx) => <div key={idx} className="text-ink-secondary">{pro}</div>)}</div> : null}
                        {opt.cons.length > 0 ? <div className="p-2 rounded-sm bg-recessed space-y-1"><div className="font-medium text-danger">风险</div>{opt.cons.map((con, idx) => <div key={idx} className="text-ink-secondary">{con}</div>)}</div> : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
            {p.revisitCondition ? <div className="p-3 rounded-sm bg-recessed text-micro text-ink-secondary">复盘条件：{p.revisitCondition}</div> : null}
          </div>
        );
      }

      case "metric_strip":
        return (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {p.metrics.map((m) => (
              <div key={m.id} className="p-3 rounded-sm bg-recessed space-y-1">
                <div className="text-micro text-ink-muted">{m.label}</div>
                <div className="flex items-baseline gap-2">
                  <span className="text-title font-semibold text-ink tabular-nums">{typeof m.value === "number" ? formatNum(m.value) : m.value}{m.unit ? ` ${m.unit}` : ""}</span>
                  {m.delta ? <Badge tone={m.trend === "up" ? "success" : m.trend === "down" ? "danger" : "neutral"} size="xs">{m.delta}</Badge> : null}
                </div>
                {m.note ? <div className="text-micro text-ink-muted">{m.note}</div> : null}
              </div>
            ))}
          </div>
        );

      case "diff_preview":
        return (
          <div className="space-y-2">
            {p.summary ? <p className="text-caption text-ink-secondary">{p.summary}</p> : null}
            <DiffView before={p.beforeText} after={p.afterText} beforeLabel={p.beforeLabel} afterLabel={p.afterLabel} granularity={p.contentType === "prose" ? "word" : "line"} />
          </div>
        );
    }
  };

  return (
    <section aria-label={activeSpec.title} className={`nodrag nowheel nopan rounded-control bg-surface border border-hairline overflow-hidden ${className ?? ""}`}>
      <header className="px-4 py-3 border-b border-hairline flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-heading font-semibold text-ink truncate">{activeSpec.title}</h3>
            <Badge tone="neutral" size="xs">{PRIMITIVE_LABELS[activeSpec.primitive.kind]}</Badge>
            {hasCanvasPersistence ? <Badge tone="accent" size="xs">规则 v{ruleVersion}</Badge> : null}
            {validationState.status === "valid" ? <Badge tone="success" size="xs" icon="check">结构有效</Badge> : null}
          </div>
          {!compact && activeSpec.summary ? <p className="text-micro text-ink-muted">{activeSpec.summary}</p> : null}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {activeSpec.binding && spaceId ? (
            <Button variant="ghost" size="xs" disabled={bindingLoading} onClick={() => void handleEvaluateBinding()}>
              <Icon name="refresh" size="sm" />{bindingLoading ? "读取中…" : "刷新数据"}
            </Button>
          ) : null}
          <Button variant="ghost" size="xs" disabled={validating} onClick={() => void handleValidate()}>{validating ? "校验中…" : "校验结构"}</Button>
        </div>
      </header>

      {validationState.status === "invalid" ? (
        <div className="px-4 pt-3">
          <ErrorBanner title="工具定义校验未通过" message={validationState.issues.length > 0 ? validationState.issues.map((i) => `${i.path || "spec"}: ${i.message}`).join("；") : validationState.error} onDismiss={() => setValidationState({ status: "idle" })} />
        </div>
      ) : null}

      {activeSpec.binding ? (
        <div className="px-4 py-2 border-b border-hairline bg-recessed flex flex-wrap items-center justify-between gap-2 text-micro text-ink-secondary">
          <div className="flex items-center gap-2"><Icon name="link" size="sm" className="text-ink-muted" /><span>数据绑定：{BINDING_SOURCE_LABELS[activeSpec.binding.source]}（只读）</span></div>
          {bindingResult ? <span className="tabular-nums text-ink-muted">已匹配 {bindingResult.totalMatched} 条</span> : null}
        </div>
      ) : null}

      {bindingError ? <div className="px-4 pt-3"><ErrorBanner title="数据绑定读取失败" message={bindingError} onRetry={() => void handleEvaluateBinding()} onDismiss={() => setBindingError(null)} /></div> : null}

      {tabItems.length > 1 ? (
        <div className="px-4 pt-2 border-b border-hairline">
          <Tabs ariaLabel="工具视图切换" variant="underline" size="sm" value={runnerTab} onValueChange={(v) => setRunnerTab(v as RunnerTab)} items={tabItems} />
        </div>
      ) : null}

      <div className={compact ? "p-3 space-y-3" : "p-4 space-y-4"}>
        {runnerTab === "run" ? (
          <>
            {renderPrimitive()}
            {bindingResult && activeSpec.primitive.kind !== "structured_table" ? (
              <div className="pt-3 border-t border-hairline space-y-2">
                <div className="text-micro font-medium text-ink-muted tabular-nums">实时绑定结果（{bindingResult.returnedCount} / {bindingResult.totalMatched}）</div>
                {bindingResult.items.length === 0 ? <p className="text-micro text-ink-muted">当前筛选条件下暂无匹配数据。</p> : (
                  <div className="divide-y divide-hairline">
                    {bindingResult.items.slice(0, 6).map((item, idx) => (
                      <div key={idx} className="py-2 text-caption text-ink-secondary">
                        {Object.entries(item).slice(0, 4).map(([k, v]) => `${k}: ${formatCell(v, "text")}`).join(" · ")}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : null}
          </>
        ) : runnerTab === "records" ? (
          <div className="space-y-4">
            {recordsError ? <ErrorBanner title="记录操作失败" message={recordsError} onRetry={() => void loadRecords()} onDismiss={() => setRecordsError(null)} /> : null}
            {Object.keys(manualOverrides).length > 0 ? (
              <div className="p-3 rounded-sm bg-recessed space-y-2">
                <div className="text-micro font-medium text-ink-secondary">已由你锁定的参数覆盖</div>
                <div className="flex flex-wrap gap-2">
                  {Object.entries(manualOverrides).map(([k, v]) => <Badge key={k} tone="accent" size="xs" icon="lock">{k} = {String(v)}</Badge>)}
                </div>
              </div>
            ) : null}
            <div className="space-y-3">
              <Input label="记录名称" size="sm" value={recordDraft.label} onValueChange={(label) => setRecordDraft((p) => ({ ...p, label }))} placeholder="例如：三月报价方案" />
              <Textarea label="备注（可选）" rows={2} value={recordDraft.note} onValueChange={(note) => setRecordDraft((p) => ({ ...p, note }))} placeholder="记下本次测算的背景或假设…" />
              <div className="flex items-center justify-between gap-3">
                <span className="text-caption text-ink-secondary">锁定当前手动参数（规则升级时不覆盖）</span>
                <Switch checked={recordDraft.lockOverrides} onCheckedChange={(lockOverrides) => setRecordDraft((p) => ({ ...p, lockOverrides }))} ariaLabel="锁定当前手动参数" />
              </div>
              <Button variant="primary" size="sm" disabled={savingRecord || !recordDraft.label.trim()} onClick={() => void handleSaveRecord()}>{savingRecord ? "保存中…" : "保存执行记录"}</Button>
            </div>
            <div className="pt-3 border-t border-hairline space-y-2">
              <div className="text-micro font-medium text-ink-muted">不可变历史记录（{records.length}）</div>
              {recordsLoading && records.length === 0 ? <p className="text-caption text-ink-muted">正在读取历史记录…</p> : records.length === 0 ? (
                <EmptyState compact icon="fileText" title="暂无已保存的执行记录" description="调整参数后可保存为不可变快照，未来规则升级也不会改写历史结果。" />
              ) : (
                <div className="divide-y divide-hairline">
                  {records.map((rec) => (
                    <div key={rec.recordId} className="py-3 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-ui font-medium text-ink">{rec.label}</span>
                        <div className="flex items-center gap-2 shrink-0">
                          <Badge tone="neutral" size="xs">v{rec.ruleVersionUsed}</Badge>
                          <span className="text-micro text-ink-muted tabular-nums">{formatSavedTime(rec.savedAtMs)}</span>
                        </div>
                      </div>
                      <div className="text-micro font-mono text-ink-secondary">{Object.entries(rec.derivedOutputs).map(([k, v]) => `${k}: ${v === null ? "—" : formatNum(v)}`).join(" · ") || "无衍生输出"}</div>
                      {rec.note ? <p className="text-micro text-ink-muted">{rec.note}</p> : null}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {evolveError ? <ErrorBanner title="规则演进提示" message={evolveError} onDismiss={() => setEvolveError(null)} /> : null}
            <div className="space-y-3">
              <Combobox
                label="目标公式项" size="sm" value={evolveForm.derivedId}
                onValueChange={(nextId) => {
                  const hit = activeSpec.primitive.kind === "parameter_tuner" ? activeSpec.primitive.derived.find((d) => d.id === nextId) : undefined;
                  setEvolveForm((p) => ({ ...p, derivedId: nextId, ...(hit ? { derivedLabel: hit.label, formula: hit.formula } : {}) }));
                }}
                options={activeSpec.primitive.kind === "parameter_tuner" ? activeSpec.primitive.derived.map((d) => ({ value: d.id, label: `${d.label} (${d.id})`, description: d.formula })) : []}
                placeholder="选择已有输出或输入新标识"
              />
              <Input label="显示名称" size="sm" value={evolveForm.derivedLabel} onValueChange={(derivedLabel) => setEvolveForm((p) => ({ ...p, derivedLabel }))} placeholder="例如：含税总额" />
              <Input label="安全计算公式" size="sm" value={evolveForm.formula} onValueChange={(formula) => setEvolveForm((p) => ({ ...p, formula }))} placeholder="例如：round(qty * unit_price * 1.06, 2)" inputClassName="font-mono" />
              <Textarea label="变更说明" rows={2} value={evolveForm.summary} onValueChange={(summary) => setEvolveForm((p) => ({ ...p, summary }))} placeholder="简述本次公式升级的原因…" />
              <Button variant="secondary" size="sm" disabled={evolveBusy || !evolveForm.derivedId.trim() || !evolveForm.formula.trim()} onClick={() => void handlePreviewEvolution()}>{evolveBusy ? "生成预览中…" : "预览规则演进"}</Button>
            </div>
            {evolvePreview ? (
              <div className="pt-3 border-t border-hairline space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="success" size="xs" icon="shield">无新增权限 · 纯公式演进</Badge>
                  <Badge tone="accent" size="xs">规则 v{evolvePreview.currentRuleVersion} → v{evolvePreview.proposedRuleVersion}</Badge>
                  <Badge tone="neutral" size="xs">{evolvePreview.untouchedHistoricalRecordIds.length} 条历史记录保持冻结</Badge>
                </div>
                <div className="p-3 rounded-sm bg-recessed space-y-2">
                  <div className="text-micro font-medium text-ink-secondary">当前参数演算前后对比</div>
                  <div className="divide-y divide-hairline">
                    {Object.keys({ ...evolvePreview.activeBeforeOutputs, ...evolvePreview.activeAfterOutputs }).map((key) => (
                      <div key={key} className="py-1 flex items-center justify-between text-caption tabular-nums">
                        <span className="font-mono text-ink-secondary">{key}</span>
                        <span className="text-ink">
                          {evolvePreview.activeBeforeOutputs[key] == null ? "—" : formatNum(evolvePreview.activeBeforeOutputs[key]!)} → <strong className="text-accent-text">{evolvePreview.activeAfterOutputs[key] == null ? "—" : formatNum(evolvePreview.activeAfterOutputs[key]!)}</strong>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-caption text-ink-secondary">采纳后同步保存一条新历史记录</span>
                  <Switch checked={evolveForm.applyToRecord} onCheckedChange={(applyToRecord) => setEvolveForm((p) => ({ ...p, applyToRecord }))} ariaLabel="采纳后同步保存历史记录" />
                </div>
                {evolveForm.applyToRecord ? <Input label="新记录名称（可选）" size="sm" value={evolveForm.recordLabel} onValueChange={(recordLabel) => setEvolveForm((p) => ({ ...p, recordLabel }))} placeholder="例如：规则升级后测算" /> : null}
                <div className="flex items-center gap-2">
                  <Button variant="primary" size="sm" disabled={evolveBusy} onClick={() => void handleResolveEvolution("adopt")}>采纳新规则</Button>
                  <Button variant="ghost" size="sm" disabled={evolveBusy} onClick={() => void handleResolveEvolution("reject")}>拒绝提案</Button>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </section>
  );
}
