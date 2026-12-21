import { useEffect, useId, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle, Play, Plus, Trash, Warning } from "@/ui/icons";
import { runPlaybookV2, signoffPlaybookV2Run } from "@/api/playbooksV2Api";
import { queryKeys } from "@/lib/queryKeys";
import type { PlaybookAcceptancePredicate, PlaybookDefinitionV2, PlaybookInlineSource, PlaybookInputSlot, PlaybookRunV2, PlaybookSourceBundle } from "@/lib/v05Contracts";
import type { SpaceNote } from "@/types/domain";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { Switch } from "@/ui/Switch";
import { cn } from "@/lib/cn";
import { PlaybookV2TrendSparkline } from "@/features/playbooks/PlaybookV2TrendSparkline";

export type RecalcRuleOperation = "equals" | "sum" | "diff" | "product" | "ratio";
export interface TableRuleRow {
  id: string; label: string; operation: RecalcRuleOperation;
  operandKeys: string; targetKey: string; expectedValue: string;
}
const RULE_OPS: ReadonlyArray<{ value: RecalcRuleOperation; label: string }> = [
  { value: "equals", label: "等于" }, { value: "sum", label: "求和" },
  { value: "diff", label: "差值" }, { value: "product", label: "乘积" }, { value: "ratio", label: "比值" },
];
export interface PlaybookV2RunnerProps {
  spaceId: string; playbook: PlaybookDefinitionV2; runs: readonly PlaybookRunV2[];
  spaceNotes: SpaceNote[]; onRunUpdated?: (run: PlaybookRunV2) => void; onNotify: (msg: string) => void;
}

const SLOT_LABELS: Record<PlaybookInputSlot["slotType"], string> = {
  source_bundle: "资料集合", folder_glob: "目录匹配", note_ref: "动态笔记", file_list: "文件清单",
  number: "数值", string: "文本", boolean: "开关", table_rules: "规则表", enum: "选项",
};
const PRED_LABELS: Record<PlaybookAcceptancePredicate["kind"], string> = {
  deterministic_assertion: "确定性断言", sandbox_recipe: "沙箱配方",
  isolated_rubric_review: "洁净室盲审", human_signoff: "人工签收",
};
const EXEC_LABELS: Record<string, string> = {
  deterministic: "确定性执行", s2: "S2 执行核", claude: "Claude", codex: "Codex", pi: "Pi", antigravity: "Antigravity",
};

export function buildInitialPlaybookInputs(playbook: PlaybookDefinitionV2, notes: SpaceNote[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const s of playbook.inputs) {
    if (s.slotType === "source_bundle") out[s.name] = { noteIds: notes[0] ? [notes[0].id] : [], inlineSources: [], filePaths: [] } satisfies PlaybookSourceBundle;
    else if (s.slotType === "note_ref") out[s.name] = typeof s.defaultValue === "string" ? s.defaultValue : (notes[0]?.id ?? "");
    else if (s.slotType === "file_list") out[s.name] = Array.isArray(s.defaultValue) ? s.defaultValue.map(String) : [];
    else if (s.slotType === "table_rules") out[s.name] = [] as TableRuleRow[];
    else if (s.slotType === "boolean") out[s.name] = typeof s.defaultValue === "boolean" ? s.defaultValue : true;
    else if (s.slotType === "number") out[s.name] = typeof s.defaultValue === "number" ? s.defaultValue : 0.01;
    else if (s.slotType === "enum") out[s.name] = typeof s.defaultValue === "string" ? s.defaultValue : (s.enumValues?.[0] ?? "");
    else out[s.name] = typeof s.defaultValue === "string" ? s.defaultValue : "";
  }
  return out;
}

export function serializePlaybookInputs(playbook: PlaybookDefinitionV2, draft: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const s of playbook.inputs) {
    const val = draft[s.name];
    if (s.slotType === "table_rules") {
      const valid = ((Array.isArray(val) ? val : []) as TableRuleRow[])
        .filter((r) => r.label.trim())
        .map((r) => {
          const operandKeys = (r.operandKeys ?? "").split(/[,，、]+/).map((x) => x.trim()).filter(Boolean);
          const targetKey = (r.targetKey ?? "").trim();
          const rawExp = (r.expectedValue ?? "").trim();
          const parsedExp = rawExp === "" ? Number.NaN : Number(rawExp);
          return {
            id: r.id, label: r.label.trim(), operation: r.operation || ("equals" as const), operandKeys,
            ...(targetKey ? { targetKey } : {}),
            ...(Number.isFinite(parsedExp) ? { expectedValue: parsedExp } : {}),
          };
        })
        .filter((r) => r.operandKeys.length > 0);
      if (valid.length > 0 || s.required) out[s.name] = valid;
    } else if (s.slotType === "number") {
      if (typeof val === "number" && Number.isFinite(val)) out[s.name] = val;
    } else if (s.slotType === "string" || s.slotType === "folder_glob" || s.slotType === "note_ref") {
      const str = typeof val === "string" ? val.trim() : "";
      if (str || s.required) out[s.name] = str;
    } else if (val !== undefined) out[s.name] = val;
  }
  return out;
}

export function PlaybookV2Runner({ spaceId, playbook, runs, spaceNotes, onRunUpdated, onNotify }: PlaybookV2RunnerProps) {
  const uid = useId();
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Record<string, unknown>>(() => buildInitialPlaybookInputs(playbook, spaceNotes));
  const [customTitle, setCustomTitle] = useState<Record<string, string>>({});
  const [customText, setCustomText] = useState<Record<string, string>>({});
  const [fileDraft, setFileDraft] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);
  const [signingOff, setSigningOff] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [localRun, setLocalRun] = useState<PlaybookRunV2 | null>(null);

  useEffect(() => { setValues(buildInitialPlaybookInputs(playbook, spaceNotes)); setLocalRun(null); setRunError(null); }, [playbook.id, spaceId]);

  const latestRun = useMemo(() => {
    const sorted = [...runs].sort((a, b) => b.createdAtMs - a.createdAtMs);
    return localRun && (!sorted[0] || localRun.createdAtMs >= sorted[0].createdAtMs || localRun.id === sorted[0].id) ? localRun : (sorted[0] ?? null);
  }, [localRun, runs]);

  const effectiveRuns = useMemo(() => {
    if (!localRun) return runs;
    const idx = runs.findIndex((r) => r.id === localRun.id);
    return idx >= 0 ? runs.map((r, i) => (i === idx ? localRun : r)) : [localRun, ...runs];
  }, [localRun, runs]);

  const replanEvents = useMemo(() => (latestRun?.telemetryEvents ?? []).filter((e) => e.frictionKind === "replan_triggered"), [latestRun]);
  const pendingSignoffIds = useMemo(() => {
    if (!latestRun) return [];
    const byId = new Map(latestRun.acceptanceResults.map((r) => [r.predicateId, r]));
    return playbook.acceptancePredicates.filter((p) => p.kind === "human_signoff" && !byId.get(p.id)?.passed).map((p) => p.id);
  }, [latestRun, playbook.acceptancePredicates]);

  const setVal = (name: string, next: unknown) => setValues((c) => ({ ...c, [name]: next }));
  const invalidateRunQueries = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.playbookV2Runs(spaceId, playbook.id) }),
    queryClient.invalidateQueries({ queryKey: queryKeys.playbookV2Detail(spaceId, playbook.id) }),
  ]);

  const handleRun = async () => {
    setRunning(true); setRunError(null);
    try {
      const res = await runPlaybookV2(spaceId, playbook.id, { inputs: serializePlaybookInputs(playbook, values) });
      setLocalRun(res.run); onRunUpdated?.(res.run); await invalidateRunQueries();
      onNotify(res.run.status === "awaiting_signoff" ? "流程已执行至人工签收边界，等待确认" : `已完成「${playbook.name}」流程运行`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "流程运行失败";
      setRunError(msg); onNotify(`流程运行失败：${msg}`);
    } finally { setRunning(false); }
  };

  const handleSignoff = async (predicateIds: string[]) => {
    if (!latestRun || predicateIds.length === 0) return;
    setSigningOff(true); setRunError(null);
    try {
      const res = await signoffPlaybookV2Run(spaceId, playbook.id, latestRun.id, { approvedPredicateIds: predicateIds });
      setLocalRun(res.run); onRunUpdated?.(res.run); await invalidateRunQueries();
      onNotify("已确认签收，流程运行记录已更新");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "签收失败";
      setRunError(msg); onNotify(`签收失败：${msg}`);
    } finally { setSigningOff(false); }
  };

  const runBadge = running ? { label: "处理中", tone: "accent" as const }
    : !latestRun ? { label: "未运行", tone: "neutral" as const }
    : latestRun.status === "completed" ? { label: "已完成", tone: "green" as const }
    : latestRun.status === "awaiting_signoff" ? { label: "等待确认", tone: "amber" as const }
    : latestRun.status === "running" ? { label: "处理中", tone: "accent" as const } : { label: "未完成", tone: "red" as const };

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section aria-label="结构化输入表单" className="rounded-card border border-line bg-surface p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2"><h3 className="text-ui font-medium text-ink">结构化输入</h3><Badge tone="neutral" mono>v{playbook.version}</Badge></div>
          <Button size="sm" variant="primary" disabled={running} onClick={() => void handleRun()}><Play size={12} /><span>{running ? "处理中…" : "运行流程"}</span></Button>
        </div>
        {playbook.inputs.length === 0 ? <p className="text-meta text-ink-3">此流程无需额外输入，可直接点击「运行流程」。</p> : (
          <div className="space-y-3.5">
            {playbook.inputs.map((slot) => {
              const fieldId = `${uid}-slot-${slot.name}`; const val = values[slot.name];
              return (
                <div key={slot.name} className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-meta">
                    <label htmlFor={fieldId} className="font-medium text-ink">{slot.description || slot.name}{slot.required ? " *" : ""}</label>
                    <span className="text-micro text-ink-4">{SLOT_LABELS[slot.slotType]}</span>
                  </div>
                  {slot.slotType === "source_bundle" && (() => {
                    const bundle = (val as PlaybookSourceBundle | undefined) ?? { noteIds: [], inlineSources: [], filePaths: [] };
                    const noteIds = bundle.noteIds ?? []; const inlineSources = bundle.inlineSources ?? [];
                    const addInline = () => {
                      const body = (customText[slot.name] ?? "").trim(); if (!body) return;
                      const item: PlaybookInlineSource = { id: `src_${Date.now().toString(36)}`, name: (customTitle[slot.name] ?? "").trim() || `补充资料 ${inlineSources.length + 1}`, content: body };
                      setVal(slot.name, { ...bundle, inlineSources: [...inlineSources, item] });
                      setCustomTitle((c) => ({ ...c, [slot.name]: "" })); setCustomText((c) => ({ ...c, [slot.name]: "" }));
                    };
                    return (
                      <div className="space-y-2">
                        <div className="flex flex-wrap gap-1.5">
                          {spaceNotes.map((n) => (
                            <button key={n.id} type="button" onClick={() => setVal(slot.name, { ...bundle, noteIds: noteIds.includes(n.id) ? noteIds.filter((x) => x !== n.id) : [...noteIds, n.id] })} className={cn("inline-flex items-center gap-1 rounded-control border px-2 py-1 text-meta transition-colors", noteIds.includes(n.id) ? "border-line-accent bg-accent-tint text-accent-ink" : "border-line bg-canvas text-ink-2 hover:bg-hover")}>
                              <span>{noteIds.includes(n.id) ? "✓" : "+"}</span><span className="max-w-[160px] truncate">{n.title}</span>
                            </button>
                          ))}
                          {inlineSources.map((s) => (
                            <span key={s.id} className="inline-flex items-center gap-1 rounded-control border border-line-accent bg-accent-tint px-2 py-1 text-meta text-accent-ink">
                              <span className="max-w-[140px] truncate">{s.name}</span>
                              <button type="button" aria-label={`移除 ${s.name}`} onClick={() => setVal(slot.name, { ...bundle, inlineSources: inlineSources.filter((x) => x.id !== s.id) })}><Trash size={11} /></button>
                            </span>
                          ))}
                        </div>
                        <div className="grid gap-1.5 sm:grid-cols-[1fr_2fr_auto]">
                          <Input id={fieldId} uiSize="xs" tone="canvas" placeholder="自定义条目名" value={customTitle[slot.name] ?? ""} onChange={(e) => setCustomTitle((c) => ({ ...c, [slot.name]: e.target.value }))} />
                          <Input uiSize="xs" tone="canvas" placeholder="输入待核验内容片段后添加" value={customText[slot.name] ?? ""} onChange={(e) => setCustomText((c) => ({ ...c, [slot.name]: e.target.value }))} />
                          <Button size="xs" variant="secondary" onClick={addInline}><Plus size={11} />添加</Button>
                        </div>
                      </div>
                    );
                  })()}
                  {slot.slotType === "note_ref" && <select id={fieldId} value={String(val ?? "")} onChange={(e) => setVal(slot.name, e.target.value)} className="h-8 w-full rounded-control border border-line bg-canvas px-2.5 text-meta text-ink outline-none focus:border-line-strong"><option value="">请选择一篇动态笔记</option>{spaceNotes.map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}</select>}
                  {slot.slotType === "table_rules" && (() => {
                    const rows = (Array.isArray(val) ? val : []) as TableRuleRow[];
                    const patchRow = (idx: number, patch: Partial<TableRuleRow>) => setVal(slot.name, rows.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
                    return (
                      <div className="space-y-2">
                        {rows.map((row, idx) => (
                          <div key={row.id} className="space-y-1.5 rounded-control border border-line-soft bg-canvas p-2">
                            <div className="grid grid-cols-[1fr_auto_auto] gap-1.5">
                              <Input uiSize="xs" tone="surface" placeholder="规则名称" aria-label={`规则名称 ${idx + 1}`} value={row.label} onChange={(e) => patchRow(idx, { label: e.target.value })} />
                              <select aria-label={`运算方式 ${idx + 1}`} value={row.operation} onChange={(e) => patchRow(idx, { operation: e.target.value as RecalcRuleOperation })} className="h-7 rounded-control border border-line bg-surface px-2 text-meta text-ink outline-none focus:border-line-strong">{RULE_OPS.map((op) => <option key={op.value} value={op.value}>{op.label}</option>)}</select>
                              <Button size="xs" variant="quiet" aria-label="移除规则" onClick={() => setVal(slot.name, rows.filter((_, i) => i !== idx))}><Trash size={12} /></Button>
                            </div>
                            <div className="grid gap-1.5 sm:grid-cols-3">
                              <Input uiSize="xs" tone="surface" placeholder="来源字段，如 rev_q1, rev_q2" aria-label={`来源字段 ${idx + 1}`} value={row.operandKeys} onChange={(e) => patchRow(idx, { operandKeys: e.target.value })} />
                              <Input uiSize="xs" tone="surface" placeholder="目标核对字段，如 rev_total" aria-label={`目标核对字段 ${idx + 1}`} value={row.targetKey} onChange={(e) => patchRow(idx, { targetKey: e.target.value })} />
                              <Input uiSize="xs" tone="surface" type="number" step="any" placeholder="期望数值（选填）" aria-label={`期望数值 ${idx + 1}`} value={row.expectedValue} onChange={(e) => patchRow(idx, { expectedValue: e.target.value })} />
                            </div>
                          </div>
                        ))}
                        <Button id={fieldId} size="xs" variant="quiet" onClick={() => setVal(slot.name, [...rows, { id: `rule_${Date.now().toString(36)}_${rows.length}`, label: "", operation: "equals", operandKeys: "", targetKey: "", expectedValue: "" }])}><Plus size={11} />新增一条规则</Button>
                      </div>
                    );
                  })()}
                  {slot.slotType === "file_list" && (() => {
                    const files = (Array.isArray(val) ? val : []) as string[];
                    const addPath = () => { const next = (fileDraft[slot.name] ?? "").trim(); if (!next || files.includes(next)) return; setVal(slot.name, [...files, next]); setFileDraft((c) => ({ ...c, [slot.name]: "" })); };
                    return (
                      <div className="space-y-1.5">
                        {files.length > 0 && <div className="flex flex-wrap gap-1.5">{files.map((fp) => <span key={fp} className="inline-flex items-center gap-1 rounded-badge bg-inset px-2 py-0.5 font-mono text-micro text-ink-2">{fp}<button type="button" aria-label={`移除 ${fp}`} onClick={() => setVal(slot.name, files.filter((x) => x !== fp))}><Trash size={10} /></button></span>)}</div>}
                        <div className="flex gap-1.5"><Input id={fieldId} uiSize="xs" tone="canvas" placeholder="输入相对文件路径，例如 reports/q4.csv" value={fileDraft[slot.name] ?? ""} onChange={(e) => setFileDraft((c) => ({ ...c, [slot.name]: e.target.value }))} /><Button size="xs" variant="secondary" onClick={addPath}>添加</Button></div>
                      </div>
                    );
                  })()}
                  {slot.slotType === "enum" && <select id={fieldId} value={String(val ?? "")} onChange={(e) => setVal(slot.name, e.target.value)} className="h-8 w-full rounded-control border border-line bg-canvas px-2.5 text-meta text-ink outline-none focus:border-line-strong">{(slot.enumValues ?? []).map((opt) => <option key={opt} value={opt}>{opt}</option>)}</select>}
                  {slot.slotType === "number" && <Input id={fieldId} uiSize="sm" tone="canvas" type="number" step="any" value={typeof val === "number" ? String(val) : ""} onChange={(e) => setVal(slot.name, e.target.value === "" ? undefined : Number(e.target.value))} />}
                  {slot.slotType === "boolean" && <div className="flex items-center justify-between gap-3 rounded-control border border-line-soft bg-canvas px-3 py-2"><span className="text-meta text-ink-2">{slot.description || slot.name}</span><Switch checked={Boolean(val)} onChange={(next) => setVal(slot.name, next)} label={slot.description || slot.name} /></div>}
                  {(slot.slotType === "string" || slot.slotType === "folder_glob") && <Input id={fieldId} uiSize="sm" tone="canvas" placeholder={slot.slotType === "folder_glob" ? "例如 docs/**/*.md" : "输入内容"} value={String(val ?? "")} onChange={(e) => setVal(slot.name, e.target.value)} />}
                </div>
              );
            })}
          </div>
        )}
        {runError && <div className="flex items-center gap-1.5 rounded-control bg-red-tint px-3 py-2 text-meta text-red"><Warning size={13} /><span>{runError}</span></div>}
      </section>

      <section aria-label="步骤执行、验收与趋势" className="rounded-card border border-line bg-surface p-4 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2"><h3 className="text-ui font-medium text-ink">线性步骤执行</h3><Badge tone={runBadge.tone}>{runBadge.label}</Badge></div>
          {latestRun && <span className="text-micro text-ink-4">人工耗时 {Math.round(latestRun.humanActiveMs / 1000)}秒 · 介入 {latestRun.interventionCount}次</span>}
        </div>
        <ol className="ml-1.5 space-y-3 border-l border-line-strong pl-4">
          {playbook.steps.map((step, idx) => {
            const stepReplans = replanEvents.filter((e) => e.stepIndex === idx);
            const dotTone = running ? (idx === 0 ? "bg-accent" : "bg-line-strong") : !latestRun ? "bg-line-strong" : latestRun.status === "completed" ? "bg-green" : latestRun.status === "awaiting_signoff" ? (idx === playbook.steps.length - 1 ? "bg-amber" : "bg-green") : latestRun.status === "failed" ? (idx === playbook.steps.length - 1 ? "bg-red" : "bg-green") : "bg-accent";
            return (
              <li key={step.id} className="relative space-y-1">
                <span className={cn("absolute -left-[20.5px] top-1.5 size-2 rounded-full ring-2 ring-surface", dotTone)} />
                <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-ui font-medium text-ink">{idx + 1}. {step.title}</span><Badge tone="neutral">{EXEC_LABELS[step.executorBinding ?? "s2"] ?? step.executorBinding ?? "S2 执行核"}</Badge></div>
                <p className="text-meta text-ink-3">{step.description}</p>
                {stepReplans.length > 0 && <div role="status" className="rounded-control border border-line-amber bg-amber-tint px-2.5 py-1.5 text-micro text-ink"><strong className="font-medium text-amber">内联换路提示：</strong>{step.replanHint || `步骤 ${idx + 1} 在本次运行中触发了 ${stepReplans.length} 次自动换路处理。`}</div>}
              </li>
            );
          })}
        </ol>
        <div className="space-y-2">
          <h4 className="text-meta font-medium text-ink-3">验收契约（{playbook.acceptancePredicates.length} 项）</h4>
          <div className="grid gap-2 sm:grid-cols-2">
            {playbook.acceptancePredicates.map((pred) => {
              const res = latestRun?.acceptanceResults.find((r) => r.predicateId === pred.id);
              const awaiting = pred.kind === "human_signoff" && latestRun !== null && !res?.passed && latestRun.status === "awaiting_signoff";
              const badge = running ? { label: "处理中", tone: "accent" as const } : !latestRun ? { label: "未运行", tone: "neutral" as const } : awaiting ? { label: "等待确认", tone: "amber" as const } : res?.passed ? { label: "已完成", tone: "green" as const } : res ? { label: "未完成", tone: "red" as const } : { label: "未运行", tone: "neutral" as const };
              return (
                <div key={pred.id} data-predicate-kind={pred.kind} className={cn("rounded-control border p-2.5 space-y-1.5", awaiting ? "border-line-amber bg-amber-tint" : "border-line-soft bg-canvas")}>
                  <div className="flex items-center justify-between gap-2"><span className="text-meta font-medium text-ink">{PRED_LABELS[pred.kind]}</span><Badge tone={badge.tone}>{badge.label}</Badge></div>
                  <p className="text-micro text-ink-3">{res?.detail || pred.label}</p>
                  {awaiting && <Button size="xs" variant="primary" disabled={signingOff} onClick={() => void handleSignoff(pendingSignoffIds.length > 0 ? pendingSignoffIds : [pred.id])}><CheckCircle size={11} /><span>{signingOff ? "处理中…" : "确认签收"}</span></Button>}
                </div>
              );
            })}
          </div>
        </div>
        <PlaybookV2TrendSparkline runs={effectiveRuns} />
      </section>
    </div>
  );
}
