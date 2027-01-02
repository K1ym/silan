import { useCallback, useEffect, useMemo, useState } from "react";
import {
  PERSONAL_KNOWLEDGE_SPACE_ID, RECOMMENDED_MAX_TODAY_WIDGETS, SurfaceSpecV1Schema,
  type CanvasDocument, type NoteDocument, type Space, type SurfaceDataBinding,
  type SurfaceDataBindingSource, type SurfaceSpecV1, type TodayPinnedWidget,
} from "@silan/contracts";
import {
  Badge, Button, Combobox, EmptyState, ErrorBanner, Icon, Input, SegmentedControl, SelectField,
} from "@silan/ui/components";
import { extractNoteSnippet } from "../lib/note-ops.ts";
import type { TodayWidgetItem } from "../transport/types.ts";
import { createTodayWidget, deleteTodayWidget, listTodayWidgets, updateTodayWidget } from "../transport/surface-today-api.ts";
import { SurfaceSpecRunner } from "./SurfaceSpecRunner.tsx";

export interface TodayWidgetsSectionProps {
  readonly activeSpaceId: string | null;
  readonly initialWidgets?: readonly TodayWidgetItem[];
  readonly spaces?: readonly Space[];
  readonly notesBySpace?: Readonly<Record<string, readonly NoteDocument[]>>;
  readonly canvasesBySpace?: Readonly<Record<string, readonly CanvasDocument[]>>;
  readonly onOpenNoteById: (noteId: string) => void;
  readonly onOpenCanvasById?: (canvasId: string, spaceId: string) => void;
  readonly onToast?: (message: string) => void;
}

type WidgetTemplateKind = "checklist_plan" | "metric_strip" | "structured_table" | "parameter_tuner";
type AddComposerMode = "existing" | "template";

interface PinnableArtifactOption {
  readonly value: string; readonly kind: "note" | "canvas"; readonly id: string;
  readonly spaceId: string; readonly spaceName: string; readonly title: string;
  readonly kindLabel: string; readonly summary: string; readonly nodeId?: string;
  readonly embeddedSpec?: SurfaceSpecV1; readonly note?: NoteDocument; readonly canvas?: CanvasDocument;
}

const TEMPLATE_LABELS: Readonly<Record<WidgetTemplateKind, string>> = {
  checklist_plan: "行动清单", metric_strip: "关键指标", structured_table: "数据表格", parameter_tuner: "参数测算",
};
const PRIMITIVE_BADGE_LABELS: Readonly<Record<SurfaceSpecV1["primitive"]["kind"], string>> = {
  structured_table: "数据表格", comparison_matrix: "方案对比", parameter_tuner: "参数测算",
  data_series_chart: "数据趋势", checklist_plan: "行动清单", decision_choice: "决策选择",
  metric_strip: "关键指标", diff_preview: "变更对比",
};

function alignSpecBindingSpace(spec: SurfaceSpecV1, spaceId: string): SurfaceSpecV1 {
  if (!spec.binding) return { ...spec, pinnedToToday: true };
  return SurfaceSpecV1Schema.parse({ ...spec, pinnedToToday: true, binding: { ...spec.binding, spaceId } });
}

function extractNoteSurfaceSpec(note: NoteDocument): SurfaceSpecV1 | undefined {
  for (const blk of note.blocks) {
    if (blk.kind !== "surface") continue;
    try {
      const parsed = SurfaceSpecV1Schema.safeParse(JSON.parse(blk.content));
      if (parsed.success) return parsed.data;
    } catch { continue; }
  }
  return undefined;
}

function buildSurfaceSpecForArtifact(item: PinnableArtifactOption, resolvedTitle: string): SurfaceSpecV1 {
  if (item.embeddedSpec) return alignSpecBindingSpace({ ...item.embeddedSpec, title: resolvedTitle }, item.spaceId);
  const id = `surf_${Date.now().toString(36)}`;
  if (item.kind === "note" && item.note) {
    const lines = item.note.blocks.map((b) => b.content.trim()).filter((t) => t.length > 0).slice(0, 4);
    const items = lines.length > 0
      ? lines.map((label, idx) => ({ id: `line_${idx + 1}`, label: label.slice(0, 120), checked: false }))
      : [{ id: "step_1", label: `打开「${resolvedTitle}」继续推进`, checked: false }];
    return SurfaceSpecV1Schema.parse({ version: 1, id, title: resolvedTitle, summary: item.summary, pinnedToToday: true, primitive: { kind: "checklist_plan", items } });
  }
  return SurfaceSpecV1Schema.parse({
    version: 1, id, title: resolvedTitle, summary: item.summary, pinnedToToday: true,
    primitive: {
      kind: "metric_strip",
      metrics: [
        { id: "nodes", label: "画布节点", value: item.canvas?.nodes?.length ?? 0, unit: "个" },
        { id: "edges", label: "连线关系", value: item.canvas?.edges?.length ?? 0, unit: "条" },
      ],
    },
  });
}

function buildTemplateSurfaceSpec(kind: WidgetTemplateKind, title: string, summary: string, binding?: SurfaceDataBinding): SurfaceSpecV1 {
  const base = {
    version: 1 as const, id: `surf_${Date.now().toString(36)}`, title,
    ...(summary ? { summary } : {}), ...(binding ? { binding } : {}), pinnedToToday: true,
  };
  const primitive =
    kind === "checklist_plan"
      ? { kind: "checklist_plan", items: [{ id: "step_1", label: "梳理今日首要事项", checked: false }] }
      : kind === "metric_strip"
        ? { kind: "metric_strip", metrics: [{ id: "m_1", label: "当前进度", value: 0, unit: "项" }] }
        : kind === "structured_table"
          ? { kind: "structured_table", columns: [{ key: "title", label: "名称", align: "left", format: "text" }, { key: "status", label: "状态", align: "left", format: "badge" }], rows: [] }
          : {
              kind: "parameter_tuner",
              inputs: [
                { id: "count", label: "数量", value: 1, min: 0, max: 1000, step: 1 },
                { id: "unit_cost", label: "单价", value: 100, min: 0, max: 100000, step: 10 },
              ],
              derived: [{ id: "total", label: "合计", formula: "round(count * unit_cost, 2)", precision: 2 }],
            };
  return SurfaceSpecV1Schema.parse({ ...base, primitive });
}

export function TodayWidgetsSection({
  activeSpaceId, initialWidgets, spaces = [], notesBySpace, canvasesBySpace,
  onOpenNoteById, onOpenCanvasById, onToast,
}: TodayWidgetsSectionProps) {
  const [widgets, setWidgets] = useState<TodayPinnedWidget[]>([]);
  const [recommendedMax, setRecommendedMax] = useState<number>(RECOMMENDED_MAX_TODAY_WIDGETS);
  const [exceedsCap, setExceedsCap] = useState(false);
  const [softCapHint, setSoftCapHint] = useState<string | null>(null);
  const [loadedFromServer, setLoadedFromServer] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pinnableArtifacts = useMemo<PinnableArtifactOption[]>(() => {
    const spaceNameMap = new Map(spaces.map((s) => [s.id, s.name]));
    const seenNotes = new Set<string>();
    const seenCanvases = new Set<string>();
    const out: PinnableArtifactOption[] = [];
    for (const [spaceKey, notes] of Object.entries(notesBySpace ?? {})) {
      for (const note of notes ?? []) {
        if (seenNotes.has(note.id)) continue;
        seenNotes.add(note.id);
        const embeddedSpec = extractNoteSurfaceSpec(note);
        const spaceId = note.spaceId || spaceKey;
        out.push({
          value: `note:${note.id}`, kind: "note", id: note.id, spaceId,
          spaceName: spaceNameMap.get(spaceId) ?? spaceId, title: note.title || "未命名动态笔记",
          kindLabel: embeddedSpec ? "个人工具笔记" : "动态笔记",
          summary: embeddedSpec?.summary || extractNoteSnippet(note), embeddedSpec, note,
        });
      }
    }
    for (const [spaceKey, canvases] of Object.entries(canvasesBySpace ?? {})) {
      for (const canvas of canvases ?? []) {
        if (seenCanvases.has(canvas.id)) continue;
        seenCanvases.add(canvas.id);
        const surfaceNode = (canvas.nodes ?? []).find((n) => Boolean(n.silan?.surfaceSpec));
        const embeddedSpec = surfaceNode?.silan?.surfaceSpec;
        const spaceId = canvas.spaceId || spaceKey;
        out.push({
          value: `canvas:${canvas.id}`, kind: "canvas", id: canvas.id, spaceId,
          spaceName: spaceNameMap.get(spaceId) ?? spaceId, title: canvas.title || "未命名无边画布",
          kindLabel: embeddedSpec ? "个人工具画布" : "无边画布",
          summary: embeddedSpec?.summary || `包含 ${(canvas.nodes ?? []).length} 个画布节点`,
          nodeId: surfaceNode?.id, embeddedSpec, canvas,
        });
      }
    }
    return out;
  }, [canvasesBySpace, notesBySpace, spaces]);

  const [adding, setAdding] = useState(false);
  const [addMode, setAddMode] = useState<AddComposerMode>(() => (pinnableArtifacts.length > 0 ? "existing" : "template"));
  const [selectedArtifactKey, setSelectedArtifactKey] = useState("");
  const [existingTitleOverride, setExistingTitleOverride] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newSummary, setNewSummary] = useState("");
  const [newKind, setNewKind] = useState<WidgetTemplateKind>("checklist_plan");
  const [newBindingSource, setNewBindingSource] = useState<"none" | SurfaceDataBindingSource>("none");
  const [submitting, setSubmitting] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  useEffect(() => { if (pinnableArtifacts.length === 0 && addMode === "existing") setAddMode("template"); }, [addMode, pinnableArtifacts.length]);

  const loadWidgets = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const res = await listTodayWidgets();
      setWidgets(res.widgets ?? []);
      setRecommendedMax(res.recommendedMaxWidgets ?? RECOMMENDED_MAX_TODAY_WIDGETS);
      setExceedsCap(res.exceedsRecommendedCap === true);
      setSoftCapHint(res.softCapHint ?? null);
      setLoadedFromServer(true);
    } catch (err) { setError(err instanceof Error ? err.message : "读取置顶工具失败"); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void loadWidgets(); }, [loadWidgets]);

  const handlePinExisting = async (e: React.FormEvent) => {
    e.preventDefault();
    const chosen = pinnableArtifacts.find((item) => item.value === selectedArtifactKey);
    if (!chosen) return;
    const title = existingTitleOverride.trim() || chosen.title;
    setSubmitting(true); setError(null);
    try {
      const surfaceSpec = buildSurfaceSpecForArtifact(chosen, title);
      const res = await createTodayWidget({
        spaceId: chosen.spaceId, title,
        ...(chosen.kind === "note" ? { noteId: chosen.id } : { canvasId: chosen.id }),
        ...(chosen.nodeId ? { nodeId: chosen.nodeId } : {}),
        surfaceSpec, ...(surfaceSpec.binding ? { binding: surfaceSpec.binding } : {}),
      });
      setWidgets((prev) => [...prev, res.widget]);
      setExceedsCap(res.exceedsRecommendedCap); setSoftCapHint(res.softCapHint);
      setSelectedArtifactKey(""); setExistingTitleOverride(""); setAdding(false);
      onToast?.(`已固定「${res.widget.title}」到今天`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "固定成果失败";
      setError(msg); onToast?.(`固定失败：${msg}`);
    } finally { setSubmitting(false); }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTitle.trim();
    if (!title) return;
    const targetSpaceId = activeSpaceId || PERSONAL_KNOWLEDGE_SPACE_ID;
    setSubmitting(true); setError(null);
    try {
      const binding: SurfaceDataBinding | undefined = newBindingSource === "none" ? undefined : {
        source: newBindingSource, readOnly: true, allowArbitraryJsExpression: false,
        spaceId: targetSpaceId, refreshMode: "on_open", limit: 20,
      };
      const surfaceSpec = buildTemplateSurfaceSpec(newKind, title, newSummary.trim(), binding);
      const res = await createTodayWidget({ spaceId: targetSpaceId, title, surfaceSpec, ...(binding ? { binding } : {}) });
      setWidgets((prev) => [...prev, res.widget]);
      setExceedsCap(res.exceedsRecommendedCap); setSoftCapHint(res.softCapHint);
      setNewTitle(""); setNewSummary(""); setNewBindingSource("none"); setAdding(false);
      onToast?.(`已固定「${res.widget.title}」到今天`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "固定工具失败";
      setError(msg); onToast?.(`固定失败：${msg}`);
    } finally { setSubmitting(false); }
  };

  const handleSaveRename = async (widget: TodayPinnedWidget) => {
    const trimmed = editingTitle.trim();
    if (!trimmed || trimmed === widget.title) return setEditingId(null);
    setMutatingId(widget.id); setError(null);
    try {
      const res = await updateTodayWidget(widget.id, { title: trimmed });
      setWidgets((prev) => prev.map((w) => (w.id === widget.id ? res.widget : w)));
      setEditingId(null); onToast?.("已更新工具名称");
    } catch (err) { setError(err instanceof Error ? err.message : "重命名失败"); }
    finally { setMutatingId(null); }
  };

  const handleMoveEarlier = async (widget: TodayPinnedWidget, index: number) => {
    if (index <= 0) return;
    setMutatingId(widget.id); setError(null);
    try { await updateTodayWidget(widget.id, { position: index - 1 }); await loadWidgets(); }
    catch (err) { setError(err instanceof Error ? err.message : "调整排序失败"); }
    finally { setMutatingId(null); }
  };

  const handleDelete = async (widget: TodayPinnedWidget) => {
    setMutatingId(widget.id); setError(null);
    try {
      await deleteTodayWidget(widget.id);
      setWidgets((prev) => {
        const next = prev.filter((w) => w.id !== widget.id);
        setExceedsCap(next.length > recommendedMax);
        if (next.length <= recommendedMax) setSoftCapHint(null);
        return next;
      });
      if (expandedId === widget.id) setExpandedId(null);
      onToast?.(`已取消固定「${widget.title}」`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "移除工具失败";
      setError(msg); onToast?.(`移除失败：${msg}`);
    } finally { setMutatingId(null); }
  };

  const atSoftCap = widgets.length >= recommendedMax;
  const fallbackVisible = !loadedFromServer && !error && (initialWidgets?.length ?? 0) > 0;
  const artifactComboOptions = useMemo(
    () => pinnableArtifacts.map((item) => ({ value: item.value, label: item.title, description: `${item.kindLabel} · ${item.spaceName}` })),
    [pinnableArtifacts],
  );

  return (
    <section aria-label="置顶工具" className="pt-4 border-t border-hairline space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-caption font-semibold text-ink-muted">置顶工具</h3>
          <Badge tone={exceedsCap ? "confirm" : "neutral"} size="xs" className="tabular-nums">{widgets.length} / {recommendedMax}</Badge>
        </div>
        <Button variant="ghost" size="xs" onClick={() => setAdding((v) => { const next = !v; if (next) setAddMode(pinnableArtifacts.length > 0 ? "existing" : "template"); return next; })}>
          <Icon name={adding ? "x" : "plus"} size="sm" />{adding ? "收起" : "固定工具"}
        </Button>
      </div>

      {error ? <ErrorBanner title="置顶工具同步提示" message={error} onRetry={() => void loadWidgets()} onDismiss={() => setError(null)} /> : null}
      {exceedsCap || softCapHint ? (
        <ErrorBanner tone="confirm" title="保持今日页面克制" message={softCapHint ?? `建议在「今天」保留不超过 ${recommendedMax} 个常驻工具。`} />
      ) : null}

      {adding ? (
        <div className="p-4 rounded-card border border-hairline bg-surface space-y-4">
          {pinnableArtifacts.length > 0 ? (
            <SegmentedControl
              ariaLabel="选择固定方式" value={addMode} onValueChange={(v) => setAddMode(v as AddComposerMode)}
              options={[{ value: "existing", label: "固定已有成果", count: pinnableArtifacts.length }, { value: "template", label: "新建小工具" }]}
            />
          ) : null}

          {addMode === "existing" && pinnableArtifacts.length > 0 ? (
            <form onSubmit={(e) => void handlePinExisting(e)} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Combobox label="选择成果" ariaLabel="选择已有成果" variant="surface" size="sm" allowCustomValue={false} value={selectedArtifactKey} onValueChange={setSelectedArtifactKey} options={artifactComboOptions} placeholder="搜索或选择要固定的成果…" emptyMessage="未找到匹配的成果" />
                <Input label="显示名称（可选）" aria-label="固定显示名称" variant="surface" size="sm" value={existingTitleOverride} onValueChange={setExistingTitleOverride} placeholder="留空则沿用原成果标题" />
              </div>
              <div className="flex items-center justify-between gap-2">
                {atSoftCap ? (
                  <span className="text-micro text-confirm">
                    当前已有 {widgets.length} 个置顶工具（建议不超过 {recommendedMax} 个）
                  </span>
                ) : <span />}
                <div className="flex items-center gap-2 shrink-0">
                  <Button variant="ghost" size="xs" onClick={() => setAdding(false)}>取消</Button>
                  <Button type="submit" variant="primary" size="xs" disabled={submitting || !selectedArtifactKey}>{submitting ? "保存中…" : "固定到今天"}</Button>
                </div>
              </div>
            </form>
          ) : (
            <form onSubmit={(e) => void handleCreate(e)} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input label="工具名称" variant="surface" size="sm" value={newTitle} onValueChange={setNewTitle} placeholder="例如：每日跟进概览" />
                <div className="space-y-2">
                  <div className="text-caption font-medium text-ink-secondary">工具形态</div>
                  <SelectField
                    ariaLabel="工具形态" value={newKind} onValueChange={(v) => setNewKind(v as WidgetTemplateKind)}
                    options={[
                      { value: "checklist_plan", label: TEMPLATE_LABELS.checklist_plan },
                      { value: "metric_strip", label: TEMPLATE_LABELS.metric_strip },
                      { value: "structured_table", label: TEMPLATE_LABELS.structured_table },
                      { value: "parameter_tuner", label: TEMPLATE_LABELS.parameter_tuner },
                    ]}
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-2">
                  <div className="text-caption font-medium text-ink-secondary">绑定数据源（只读）</div>
                  <SelectField
                    ariaLabel="绑定数据源" value={newBindingSource} onValueChange={(v) => setNewBindingSource(v as "none" | SurfaceDataBindingSource)}
                    options={[
                      { value: "none", label: "不绑定外部数据" }, { value: "commitments", label: "跟进清单" },
                      { value: "today_calendar", label: "今日日历" }, { value: "wiki_stats", label: "知识库统计" }, { value: "space_notes", label: "空间笔记" },
                    ]}
                  />
                </div>
                <Input label="简介（可选）" variant="surface" size="sm" value={newSummary} onValueChange={setNewSummary} placeholder="一句说明用途…" />
              </div>
              <div className="flex items-center justify-between gap-2">
                {atSoftCap ? (
                  <span className="text-micro text-confirm">
                    当前已有 {widgets.length} 个置顶工具（建议不超过 {recommendedMax} 个）
                  </span>
                ) : <span />}
                <div className="flex items-center gap-2 shrink-0">
                  <Button variant="ghost" size="xs" onClick={() => setAdding(false)}>取消</Button>
                  <Button type="submit" variant="primary" size="xs" disabled={submitting || !newTitle.trim()}>{submitting ? "保存中…" : "固定到今天"}</Button>
                </div>
              </div>
            </form>
          )}
        </div>
      ) : null}

      {loading && !loadedFromServer && !fallbackVisible ? (
        <div className="py-4 text-caption text-ink-muted">正在加载置顶工具…</div>
      ) : widgets.length === 0 && !fallbackVisible ? (
        <EmptyState
          compact icon="pin" title="尚未固定今日工具"
          action={!adding ? <Button variant="secondary" size="xs" onClick={() => setAdding(true)}>固定一个工具</Button> : undefined}
        />
      ) : fallbackVisible ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {(initialWidgets ?? []).slice(0, recommendedMax).map((w) => (
            <button key={w.id} type="button" onClick={() => { if (w.noteId) onOpenNoteById(w.noteId); else if (w.canvasId && onOpenCanvasById) onOpenCanvasById(w.canvasId, w.spaceId); }} className="p-4 rounded-card border border-hairline bg-surface text-left hover:border-subtle hover:bg-surface-hover transition-colors cursor-pointer flex items-center justify-between gap-2 min-w-0">
              <div className="min-w-0">
                <div className="text-caption font-medium text-ink truncate">{w.title}</div>
                {w.summary ? <div className="text-micro text-ink-muted truncate mt-1">{w.summary}</div> : null}
              </div>
              <Icon name="arrowRight" size="sm" className="text-ink-muted shrink-0" />
            </button>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {widgets.map((widget, idx) => {
            const isEditing = editingId === widget.id;
            const isExpanded = expandedId === widget.id;
            const isBusy = mutatingId === widget.id;
            const hasTarget = Boolean(widget.noteId || (widget.canvasId && onOpenCanvasById));
            return (
              <div key={widget.id} className={`p-4 rounded-card border border-hairline bg-surface space-y-2.5 min-w-0 ${isExpanded ? "sm:col-span-2" : ""}`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    {isEditing ? (
                      <div className="flex items-center gap-1">
                        <Input aria-label="编辑工具名称" variant="surface" size="sm" value={editingTitle} onValueChange={setEditingTitle} />
                        <Button variant="primary" size="xs" disabled={isBusy || !editingTitle.trim()} onClick={() => void handleSaveRename(widget)}>保存</Button>
                        <Button variant="ghost" size="xs" onClick={() => setEditingId(null)}>取消</Button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-caption font-semibold text-ink truncate">{widget.title}</span>
                        <Badge tone="neutral" size="xs">{PRIMITIVE_BADGE_LABELS[widget.surfaceSpec.primitive.kind]}</Badge>
                      </div>
                    )}
                    {!isEditing && widget.surfaceSpec.summary ? <p className="text-micro text-ink-muted line-clamp-2">{widget.surfaceSpec.summary}</p> : null}
                  </div>
                  {!isEditing ? (
                    <div className="flex items-center gap-1 shrink-0">
                      {idx > 0 ? <Button variant="ghost" size="icon" aria-label={`前移 ${widget.title}`} disabled={isBusy} onClick={() => void handleMoveEarlier(widget, idx)}><Icon name="arrowUp" size="sm" /></Button> : null}
                      <Button variant="ghost" size="icon" aria-label={`重命名 ${widget.title}`} disabled={isBusy} onClick={() => { setEditingId(widget.id); setEditingTitle(widget.title); }}><Icon name="pencil" size="sm" /></Button>
                      <Button variant="ghost" size="icon" aria-label={`取消固定 ${widget.title}`} disabled={isBusy} onClick={() => void handleDelete(widget)}><Icon name="trash" size="sm" /></Button>
                    </div>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="ghost" size="xs" onClick={() => setExpandedId((cur) => (cur === widget.id ? null : widget.id))}>{isExpanded ? "收起运行" : "展开运行"}</Button>
                  {hasTarget ? (
                    <Button variant="secondary" size="xs" onClick={() => { if (widget.noteId) onOpenNoteById(widget.noteId); else if (widget.canvasId && onOpenCanvasById) onOpenCanvasById(widget.canvasId, widget.spaceId); }}>
                      <span>{widget.noteId ? "打开关联笔记" : "打开关联画布"}</span><Icon name="arrowRight" size="sm" />
                    </Button>
                  ) : null}
                </div>
                {isExpanded ? <SurfaceSpecRunner spec={widget.surfaceSpec} spaceId={widget.spaceId} canvasId={widget.canvasId ?? undefined} nodeId={widget.nodeId ?? undefined} compact onToast={onToast} /> : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
