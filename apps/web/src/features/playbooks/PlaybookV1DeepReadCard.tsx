import { useEffect, useId, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowClockwise, CaretDown, CaretRight, Check, CheckCircle, Play, Warning } from "@/ui/icons";
import { runDeepReadRecalcPlaybook, runVerificationRecipe } from "@/api/executionApi";
import { upcastPlaybookV1ToV2 } from "@/api/playbooksV2Api";
import { silanClient } from "@/api/silanClient";
import { queryKeys } from "@/lib/queryKeys";
import type { PlaybookDefinition, RunVerificationRecipeResponse, SpaceCapabilities, StarterSpaceRecipeTemplate, VerificationRecipe } from "@/lib/v04Contracts";
import type { PlaybookDefinitionV2 } from "@/lib/v05Contracts";
import type { SpaceItem, SpaceNote } from "@/types/domain";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { cn } from "@/lib/cn";

export interface PlaybookV1DeepReadCardProps {
  daemonReady: boolean; effectiveSpaceId: string | null; effectiveSpace: SpaceItem | null; spaceNotes: SpaceNote[];
  playbooks: PlaybookDefinition[]; playbooksPending: boolean; playbooksError: unknown; onRetryPlaybooks: () => void;
  templates: StarterSpaceRecipeTemplate[]; templatesPending: boolean; templatesError: unknown; onRetryTemplates: () => void;
  isDeepReadRecalcPlaybook: (id: string) => boolean;
  summarizeDeepReadResult: (result: Record<string, unknown>) => { label: string; value: string }[];
  onUpcasted: (playbook: PlaybookDefinitionV2) => void; onNotify: (msg: string) => void;
}

const RECIPE_KIND_LABELS: Record<VerificationRecipe["kind"], string> = {
  checklist: "人工核对清单", sandbox_command: "隔离校验命令", artifact_schema: "成果结构核验", external_gate: "外部确认边界",
};

export function mergeTemplateCaps(cur: SpaceCapabilities | undefined, tpl: StarterSpaceRecipeTemplate): SpaceCapabilities {
  const existing = cur?.verificationRecipes ?? [];
  const ids = new Set(existing.map((r) => r.id));
  return {
    verificationRecipes: [...existing, ...tpl.capabilities.verificationRecipes.filter((r) => !ids.has(r.id))],
    reviewRecipes: cur?.reviewRecipes ?? tpl.capabilities.reviewRecipes,
    remoteComputeGates: cur?.remoteComputeGates ?? tpl.capabilities.remoteComputeGates,
    allowedFallbackProviders: cur?.allowedFallbackProviders ?? [],
    ...(cur?.worktreeIsolation ? { worktreeIsolation: cur.worktreeIsolation } : tpl.capabilities.worktreeIsolation ? { worktreeIsolation: tpl.capabilities.worktreeIsolation } : {}),
  };
}

export function PlaybookV1DeepReadCard(p: PlaybookV1DeepReadCardProps) {
  const uid = useId();
  const queryClient = useQueryClient();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [selectedNoteIds, setSelectedNoteIds] = useState<string[]>([]);
  const [sourceName, setSourceName] = useState("");
  const [sourceText, setSourceText] = useState("");
  const [busy, setBusy] = useState<{ runPb?: string; upcast?: string; tpl?: string; recipe?: string }>({});
  const [pbResults, setPbResults] = useState<Record<string, Record<string, unknown>>>({});
  const [pbErrors, setPbErrors] = useState<Record<string, string>>({});
  const [installedCapsBySpace, setInstalledCapsBySpace] = useState<Record<string, SpaceCapabilities>>({});
  const [checkedAssertions, setCheckedAssertions] = useState<Record<string, string[]>>({});
  const [recipeResults, setRecipeResults] = useState<Record<string, RunVerificationRecipeResponse>>({});

  useEffect(() => { setSelectedNoteIds([]); }, [p.effectiveSpaceId]);
  const effectiveCaps = p.effectiveSpaceId ? (installedCapsBySpace[p.effectiveSpaceId] ?? p.effectiveSpace?.capabilities) : undefined;
  const spaceRecipes = useMemo(() => effectiveCaps?.verificationRecipes ?? [], [effectiveCaps]);
  const installedIds = useMemo(() => new Set(spaceRecipes.map((r) => r.id)), [spaceRecipes]);
  const rk = (recipeId: string) => `${p.effectiveSpaceId ?? "_"}:${recipeId}`;

  useEffect(() => {
    if (!p.effectiveSpaceId || busy.tpl || !installedCapsBySpace[p.effectiveSpaceId]) return;
    const srvIds = new Set((p.effectiveSpace?.capabilities?.verificationRecipes ?? []).map((r) => r.id));
    if (installedCapsBySpace[p.effectiveSpaceId].verificationRecipes.every((r) => srvIds.has(r.id))) {
      setInstalledCapsBySpace((c) => { const n = { ...c }; delete n[p.effectiveSpaceId!]; return n; });
    }
  }, [busy.tpl, p.effectiveSpace?.capabilities, p.effectiveSpaceId, installedCapsBySpace]);

  const toggleNote = (id: string) => setSelectedNoteIds((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  const toggleAssertion = (recipeId: string, item: string) => {
    const key = rk(recipeId);
    setCheckedAssertions((c) => { const l = c[key] ?? []; return { ...c, [key]: l.includes(item) ? l.filter((x) => x !== item) : [...l, item] }; });
  };
  const handleRunDeepRead = async (pb: PlaybookDefinition) => {
    if (!p.effectiveSpaceId) return p.onNotify("请先选择一个空间后再运行流程");
    const sources = sourceText.trim() ? [{ id: `src-${Date.now()}`, name: sourceName.trim() || "临时补充资料", content: sourceText.trim() }] : undefined;
    const validNoteIds = selectedNoteIds.filter((id) => p.spaceNotes.some((n) => n.id === id));
    if (validNoteIds.length === 0 && !sources) return p.onNotify("请至少勾选一篇空间笔记，或粘贴一段待核验内容");
    setBusy((b) => ({ ...b, runPb: pb.id })); setPbErrors((c) => ({ ...c, [pb.id]: "" }));
    try {
      const res = await runDeepReadRecalcPlaybook(p.effectiveSpaceId, { noteIds: validNoteIds.length > 0 ? validNoteIds : undefined, sources });
      setPbResults((c) => ({ ...c, [pb.id]: res.result ?? {} })); p.onNotify(`已完成「${pb.name}」流程运行`);
    } catch (err) { const msg = err instanceof Error ? err.message : "流程运行失败"; setPbErrors((c) => ({ ...c, [pb.id]: msg })); p.onNotify(`流程运行失败：${msg}`); }
    finally { setBusy((b) => ({ ...b, runPb: undefined })); }
  };
  const handleUpcastV1 = async (pb: PlaybookDefinition) => {
    if (!p.effectiveSpaceId || busy.upcast) return;
    setBusy((b) => ({ ...b, upcast: pb.id }));
    try {
      const res = await upcastPlaybookV1ToV2(p.effectiveSpaceId);
      await queryClient.invalidateQueries({ queryKey: queryKeys.playbooksV2(p.effectiveSpaceId) });
      p.onUpcasted(res.playbook);
      p.onNotify(res.alreadyUpcasted ? `已存在升格后的 V2 流程「${res.playbook.name}」，已为你切换查看` : `已将「${pb.name}」升格为 V2 可演进流程`);
    } catch (err) { p.onNotify(`升格失败：${err instanceof Error ? err.message : "未知错误"}`); }
    finally { setBusy((b) => ({ ...b, upcast: undefined })); }
  };
  const handleApplyTemplate = async (tpl: StarterSpaceRecipeTemplate) => {
    if (!p.effectiveSpaceId || busy.tpl) return;
    setBusy((b) => ({ ...b, tpl: tpl.id }));
    try {
      const nextCaps = mergeTemplateCaps(installedCapsBySpace[p.effectiveSpaceId] ?? p.effectiveSpace?.capabilities, tpl);
      const res = await silanClient.updateSpace(p.effectiveSpaceId, { capabilities: nextCaps });
      setInstalledCapsBySpace((c) => ({ ...c, [p.effectiveSpaceId!]: res.space.capabilities ?? nextCaps }));
      await queryClient.invalidateQueries({ queryKey: queryKeys.workspaceBootstrap });
      p.onNotify(`已将「${tpl.label}」应用到当前空间，可勾选核验项运行`);
    } catch (err) { p.onNotify(`应用模板失败：${err instanceof Error ? err.message : "未知错误"}`); }
    finally { setBusy((b) => ({ ...b, tpl: undefined })); }
  };
  const handleRunInstalledRecipe = async (recipe: VerificationRecipe) => {
    if (!p.effectiveSpaceId) return p.onNotify("请先选择一个空间后再执行验收配方");
    const key = rk(recipe.id); setBusy((b) => ({ ...b, recipe: recipe.id }));
    try {
      const res = await runVerificationRecipe(p.effectiveSpaceId, recipe.id, { checkedAssertions: checkedAssertions[key] ?? [] });
      setRecipeResults((c) => ({ ...c, [key]: res }));
      p.onNotify(res.passed ? `验收配方「${recipe.label}」已完成` : `验收配方「${recipe.label}」仍有未勾选核对项`);
    } catch (err) { p.onNotify(`验收执行失败：${err instanceof Error ? err.message : "未知错误"}`); }
    finally { setBusy((b) => ({ ...b, recipe: undefined })); }
  };
  const statusLine = (pending: boolean, err: unknown, empty: boolean, label: string) =>
    !p.daemonReady ? <div className="border-t border-line-soft py-4 text-ui text-ink-3">等待本地服务就绪…</div>
      : pending ? <div className="border-t border-line-soft py-4 text-ui text-ink-3">正在读取{label}…</div>
      : err ? <div className="mat-card-subtle rounded-card px-4 py-3 text-meta text-red">无法读取{label}：{err instanceof Error ? err.message : "连接异常"}</div>
      : empty ? <div className="border-t border-line-soft py-4 text-ui text-ink-3">暂无可用{label}。</div> : null;

  return (
    <div className="space-y-7">
      <section aria-labelledby={`${uid}-builtin`}>
        <div className="mb-2.5 flex items-center justify-between gap-2"><h2 id={`${uid}-builtin`} className="text-meta font-medium text-ink-3">内置 V1 流程（可一键升格为 V2）</h2>{Boolean(p.playbooksError) && <Button size="xs" variant="quiet" onClick={p.onRetryPlaybooks}><ArrowClockwise size={12} />重试</Button>}</div>
        {statusLine(p.playbooksPending, p.playbooksError, p.playbooks.length === 0, "内置流程") ?? (
          <div className="divide-y divide-line-soft border-y border-line-soft">{p.playbooks.map((pb) => {
            const isDeepRead = p.isDeepReadRecalcPlaybook(pb.id); const isExpanded = expandedId === pb.id;
            const runRes = pbResults[pb.id]; const runErr = pbErrors[pb.id];
            return (
              <article key={pb.id} className="py-3.5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><span className="text-base font-medium text-ink">{pb.name}</span><Badge tone="amber" mono>V1 · v{pb.version}</Badge></div><p className="mt-1 text-ui leading-ui text-ink-2">{pb.description}</p></div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button size="sm" variant="secondary" disabled={!p.effectiveSpaceId || busy.upcast === pb.id} onClick={() => void handleUpcastV1(pb)}>{busy.upcast === pb.id ? "升格中…" : "升格为 V2 流程"}</Button>
                    {isDeepRead && <Button size="sm" variant={isExpanded ? "ghost" : "quiet"} onClick={() => setExpandedId(isExpanded ? null : pb.id)} aria-expanded={isExpanded}>{isExpanded ? <CaretDown size={12} /> : <CaretRight size={12} />}<span>{isExpanded ? "收起 V1 面板" : "直接运行 V1"}</span></Button>}
                  </div>
                </div>
                {isDeepRead && isExpanded && (
                  <div className="mat-card-subtle mt-3 rounded-card p-3.5 space-y-2.5">
                    <div className="text-meta font-medium text-ink">选择待核验的资料</div>
                    {p.spaceNotes.length > 0 ? <div className="flex flex-wrap gap-1.5">{p.spaceNotes.map((n) => <button key={n.id} type="button" onClick={() => toggleNote(n.id)} className={cn("inline-flex items-center rounded-control border px-2.5 py-1 text-meta transition-colors", selectedNoteIds.includes(n.id) ? "border-line-accent bg-accent-tint text-accent-ink" : "border-line bg-surface text-ink-2 hover:bg-hover")}><span className="max-w-[200px] truncate">{n.title}</span></button>)}</div> : <p className="text-meta text-ink-3">当前空间暂无动态笔记，可直接粘贴一段内容核验。</p>}
                    <Input uiSize="sm" tone="surface" placeholder="补充资料名称（选填）" value={sourceName} onChange={(e) => setSourceName(e.target.value)} />
                    <textarea rows={3} value={sourceText} onChange={(e) => setSourceText(e.target.value)} placeholder="粘贴需要交叉核对与重算的正文或数据片段（选填）" className="w-full rounded-control border border-line bg-surface px-2.5 py-2 text-meta text-ink placeholder:text-ink-3 outline-none focus:border-line-strong" />
                    <div className="flex items-center justify-between gap-3"><span className="text-micro text-ink-4">仅读取选定内容，不修改原文件</span><Button size="sm" variant="primary" disabled={busy.runPb === pb.id || !p.effectiveSpaceId} onClick={() => void handleRunDeepRead(pb)}><Play size={12} /><span>{busy.runPb === pb.id ? "处理中…" : "运行深读核验"}</span></Button></div>
                    {runErr && <div className="flex items-center gap-1.5 text-meta text-red"><Warning size={13} /><span>{runErr}</span></div>}
                    {runRes && <div className="border-t border-line-soft pt-2.5"><div className="mb-1 flex items-center gap-1.5 text-meta font-medium text-green"><CheckCircle size={13} /><span>核验输出摘要</span></div><dl className="grid gap-1 text-meta">{p.summarizeDeepReadResult(runRes).map((row) => <div key={row.label} className="flex items-baseline justify-between gap-3"><dt className="shrink-0 text-ink-4">{row.label}</dt><dd className="min-w-0 break-words text-right text-ink-2">{row.value}</dd></div>)}</dl></div>}
                  </div>
                )}
              </article>
            );
          })}</div>
        )}
      </section>
      {spaceRecipes.length > 0 && (
        <section aria-label="目标空间已启用验收配方">
          <h2 className="mb-2.5 text-meta font-medium text-ink-3">目标空间已启用验收配方 ({spaceRecipes.length})</h2>
          <div className="flex flex-col gap-2">{spaceRecipes.map((recipe) => {
            const key = rk(recipe.id); const checked = checkedAssertions[key] ?? []; const res = recipeResults[key];
            return <div key={recipe.id} className="rounded-row border border-line-soft bg-canvas px-3.5 py-2.5"><div className="flex flex-wrap items-center justify-between gap-2"><div className="flex items-center gap-2"><span className="text-ui font-medium text-ink">{recipe.label}</span><Badge tone="neutral">{RECIPE_KIND_LABELS[recipe.kind]}</Badge></div><Button size="xs" variant="secondary" disabled={!p.effectiveSpaceId || busy.recipe === recipe.id} onClick={() => void handleRunInstalledRecipe(recipe)}>{busy.recipe === recipe.id ? "处理中…" : "提交核验"}</Button></div>{recipe.assertions && recipe.assertions.length > 0 && <div className="mt-1.5 flex flex-col gap-1">{recipe.assertions.map((item) => { const done = checked.includes(item); return <button key={item} type="button" onClick={() => toggleAssertion(recipe.id, item)} className="flex items-start gap-2 rounded-row px-1 py-0.5 text-left transition-colors hover:bg-hover"><span className={cn("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-badge", done ? "bg-green text-on-danger" : "border border-line-strong")}>{done && <Check size={10} weight="bold" />}</span><span className={cn("text-meta", done ? "text-ink-4 line-through" : "text-ink-2")}>{item}</span></button>; })}</div>}{res && <p className={cn("mt-1.5 text-micro", res.passed ? "text-green" : "text-amber")}>{res.passed ? "最近核验：已完成" : "最近核验：仍有未满足核对项"}{res.note ? ` · ${res.note}` : ""}</p>}</div>;
          })}</div>
        </section>
      )}
      <section aria-labelledby={`${uid}-templates`}>
        <div className="mb-2.5 flex items-center justify-between gap-2"><h2 id={`${uid}-templates`} className="text-meta font-medium text-ink-3">空间起步模板参考</h2>{Boolean(p.templatesError) && <Button size="xs" variant="quiet" onClick={p.onRetryTemplates}><ArrowClockwise size={12} />重试</Button>}</div>
        {statusLine(p.templatesPending, p.templatesError, p.templates.length === 0, "空间起步模板") ?? (
          <div className="divide-y divide-line-soft border-y border-line-soft">{p.templates.map((tpl) => {
            const allInstalled = tpl.capabilities.verificationRecipes.length > 0 && tpl.capabilities.verificationRecipes.every((r) => installedIds.has(r.id));
            return <article key={tpl.id} className="flex flex-wrap items-start justify-between gap-3 py-3"><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><span className="text-base font-medium text-ink">{tpl.label}</span>{tpl.audience && <Badge tone="neutral">{tpl.audience}</Badge>}</div><p className="mt-0.5 text-ui leading-ui text-ink-2">{tpl.summary}</p></div><Button size="xs" variant="secondary" disabled={!p.effectiveSpaceId || allInstalled || busy.tpl === tpl.id} onClick={() => void handleApplyTemplate(tpl)}>{allInstalled ? "已应用到本空间" : busy.tpl === tpl.id ? "应用中…" : "应用配方到目标空间"}</Button></article>;
          })}</div>
        )}
      </section>
    </div>
  );
}
