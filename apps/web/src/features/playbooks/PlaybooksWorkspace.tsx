import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowClockwise, CaretDown, CaretRight, Check, CheckCircle, Play, Warning } from "@/ui/icons";
import { runDeepReadRecalcPlaybook, runVerificationRecipe } from "@/api/executionApi";
import { silanClient } from "@/api/silanClient";
import { usePlaybooksQuery, useRecipeTemplatesQuery } from "@/hooks/useV04DomainQueries";
import { queryKeys } from "@/lib/queryKeys";
import type { PlaybookDefinition, RunVerificationRecipeResponse, SpaceCapabilities, StarterSpaceRecipeTemplate, VerificationRecipe } from "@/lib/v04Contracts";
import type { SpaceItem, SpaceNote } from "@/types/domain";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import { cn } from "@/lib/cn";

export interface PlaybooksWorkspaceProps {
  daemonReady: boolean;
  spaces: SpaceItem[];
  activeSpaceId: string | null;
  notesBySpace: Record<string, SpaceNote[]>;
  onSelectSpace?: (spaceId: string) => void;
  onNotify: (msg: string) => void;
}

const RECIPE_KIND_LABELS: Record<VerificationRecipe["kind"], string> = {
  checklist: "人工核对清单", sandbox_command: "隔离校验命令", artifact_schema: "成果结构核验", external_gate: "外部确认边界",
};

export function isDeepReadRecalcPlaybook(playbookId: string): boolean {
  return playbookId === "deep-read-recalc-v1" || playbookId.startsWith("deep-read-recalc");
}

export function summarizeDeepReadResult(result: Record<string, unknown>): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [];
  if (typeof result.status === "string") rows.push({ label: "核验状态", value: result.status === "completed" ? "已通过" : result.status === "needs_replan" ? "存在差异，建议核对" : result.status });
  if (typeof result.sourcesIngested === "number") rows.push({ label: "已读取资料", value: `${result.sourcesIngested} 份` });
  if (Array.isArray(result.extractedClaims)) rows.push({ label: "提取数据声明", value: `${result.extractedClaims.length} 项` });
  if (Array.isArray(result.verifications)) {
    const failed = result.verifications.filter((r) => r && typeof r === "object" && (r as { passed?: boolean }).passed === false).length;
    rows.push({ label: "重算规则", value: `${result.verifications.length} 项（${failed} 项未通过）` });
  }
  if (Array.isArray(result.discrepancies)) rows.push({ label: "核对差异", value: `${result.discrepancies.length} 项` });
  if (Array.isArray(result.acceptanceResults)) {
    const passed = result.acceptanceResults.filter((a) => a && typeof a === "object" && (a as { passed?: boolean }).passed === true).length;
    rows.push({ label: "验收清单", value: `${passed} / ${result.acceptanceResults.length} 项满足` });
  }
  if (rows.length === 0) rows.push({ label: "执行结果", value: "流程已完成" });
  return rows;
}

function mergeTemplateCaps(cur: SpaceCapabilities | undefined, tpl: StarterSpaceRecipeTemplate): SpaceCapabilities {
  const existing = cur?.verificationRecipes ?? [];
  const ids = new Set(existing.map((r) => r.id));
  return {
    verificationRecipes: [...existing, ...tpl.capabilities.verificationRecipes.filter((r) => !ids.has(r.id))],
    reviewRecipes: cur?.reviewRecipes ?? tpl.capabilities.reviewRecipes,
    remoteComputeGates: cur?.remoteComputeGates ?? tpl.capabilities.remoteComputeGates,
    ...(cur?.worktreeIsolation ? { worktreeIsolation: cur.worktreeIsolation } : tpl.capabilities.worktreeIsolation ? { worktreeIsolation: tpl.capabilities.worktreeIsolation } : {}),
  };
}

export function PlaybooksWorkspace({ daemonReady, spaces, activeSpaceId, notesBySpace, onSelectSpace, onNotify }: PlaybooksWorkspaceProps) {
  const queryClient = useQueryClient();
  const playbooksQuery = usePlaybooksQuery({ enabled: daemonReady });
  const templatesQuery = useRecipeTemplatesQuery({ enabled: daemonReady });

  const [pickedSpaceId, setPickedSpaceId] = useState<string | null>(activeSpaceId);
  const effectiveSpaceId = useMemo(() => {
    if (pickedSpaceId && spaces.some((s) => s.id === pickedSpaceId)) return pickedSpaceId;
    if (activeSpaceId && spaces.some((s) => s.id === activeSpaceId)) return activeSpaceId;
    return spaces[0]?.id ?? null;
  }, [pickedSpaceId, activeSpaceId, spaces]);

  const effectiveSpace = useMemo(() => spaces.find((s) => s.id === effectiveSpaceId) ?? null, [spaces, effectiveSpaceId]);
  const spaceNotes = useMemo(() => (effectiveSpaceId ? (notesBySpace[effectiveSpaceId] ?? []) : []), [effectiveSpaceId, notesBySpace]);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [selectedNoteIds, setSelectedNoteIds] = useState<string[]>([]);
  const [sourceName, setSourceName] = useState("");
  const [sourceText, setSourceText] = useState("");
  const [runningPbId, setRunningPbId] = useState<string | null>(null);
  const [pbResults, setPbResults] = useState<Record<string, Record<string, unknown>>>({});
  const [pbErrors, setPbErrors] = useState<Record<string, string>>({});
  const [installedCapsBySpace, setInstalledCapsBySpace] = useState<Record<string, SpaceCapabilities>>({});
  const [checkedAssertions, setCheckedAssertions] = useState<Record<string, string[]>>({});
  const [applyingTplId, setApplyingTplId] = useState<string | null>(null);
  const [runningRecipeId, setRunningRecipeId] = useState<string | null>(null);
  const [recipeResults, setRecipeResults] = useState<Record<string, RunVerificationRecipeResponse>>({});

  const effectiveCaps = effectiveSpaceId ? (installedCapsBySpace[effectiveSpaceId] ?? effectiveSpace?.capabilities) : undefined;
  const spaceRecipes = useMemo(() => effectiveCaps?.verificationRecipes ?? [], [effectiveCaps]);
  const installedIds = useMemo(() => new Set(spaceRecipes.map((r) => r.id)), [spaceRecipes]);
  const rk = (recipeId: string) => `${effectiveSpaceId ?? "_"}:${recipeId}`;

  useEffect(() => {
    if (!effectiveSpaceId || applyingTplId || !installedCapsBySpace[effectiveSpaceId]) return;
    const srvIds = new Set((effectiveSpace?.capabilities?.verificationRecipes ?? []).map((r) => r.id));
    if (installedCapsBySpace[effectiveSpaceId].verificationRecipes.every((r) => srvIds.has(r.id))) {
      setInstalledCapsBySpace((c) => { const n = { ...c }; delete n[effectiveSpaceId]; return n; });
    }
  }, [applyingTplId, effectiveSpace?.capabilities, effectiveSpaceId, installedCapsBySpace]);

  const toggleNote = (noteId: string) => setSelectedNoteIds((cur) => (cur.includes(noteId) ? cur.filter((id) => id !== noteId) : [...cur, noteId]));
  const toggleAssertion = (recipeId: string, item: string) => {
    const key = rk(recipeId);
    setCheckedAssertions((cur) => {
      const list = cur[key] ?? [];
      return { ...cur, [key]: list.includes(item) ? list.filter((x) => x !== item) : [...list, item] };
    });
  };

  const handleRunDeepRead = async (pb: PlaybookDefinition) => {
    if (!effectiveSpaceId) return onNotify("请先选择一个空间后再运行流程");
    const sources = sourceText.trim() ? [{ id: `src-${Date.now()}`, name: sourceName.trim() || "临时补充资料", content: sourceText.trim() }] : undefined;
    const validNoteIds = selectedNoteIds.filter((id) => spaceNotes.some((n) => n.id === id));
    if (validNoteIds.length === 0 && !sources) return onNotify("请至少勾选一篇空间笔记，或粘贴一段待核验内容");
    setRunningPbId(pb.id); setPbErrors((cur) => ({ ...cur, [pb.id]: "" }));
    try {
      const res = await runDeepReadRecalcPlaybook(effectiveSpaceId, { noteIds: validNoteIds.length > 0 ? validNoteIds : undefined, sources });
      setPbResults((cur) => ({ ...cur, [pb.id]: res.result ?? {} }));
      onNotify(`已完成「${pb.name}」流程运行`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "流程运行失败";
      setPbErrors((cur) => ({ ...cur, [pb.id]: msg })); onNotify(`流程运行失败：${msg}`);
    } finally { setRunningPbId(null); }
  };

  const handleApplyTemplate = async (tpl: StarterSpaceRecipeTemplate) => {
    if (!effectiveSpaceId || applyingTplId) return;
    setApplyingTplId(tpl.id);
    try {
      const nextCaps = mergeTemplateCaps(installedCapsBySpace[effectiveSpaceId] ?? effectiveSpace?.capabilities, tpl);
      const res = await silanClient.updateSpace(effectiveSpaceId, { capabilities: nextCaps });
      setInstalledCapsBySpace((cur) => ({ ...cur, [effectiveSpaceId]: res.space.capabilities ?? nextCaps }));
      await queryClient.invalidateQueries({ queryKey: queryKeys.workspaceBootstrap });
      onNotify(`已将「${tpl.label}」应用到当前空间，可勾选核验项运行`);
    } catch (err) { onNotify(`应用模板失败：${err instanceof Error ? err.message : "未知错误"}`); }
    finally { setApplyingTplId(null); }
  };

  const handleRunInstalledRecipe = async (recipe: VerificationRecipe) => {
    if (!effectiveSpaceId) return onNotify("请先选择一个空间后再执行验收配方");
    const key = rk(recipe.id);
    setRunningRecipeId(recipe.id);
    try {
      const res = await runVerificationRecipe(effectiveSpaceId, recipe.id, { checkedAssertions: checkedAssertions[key] ?? [] });
      setRecipeResults((cur) => ({ ...cur, [key]: res }));
      onNotify(res.passed ? `验收配方「${recipe.label}」已通过` : `验收配方「${recipe.label}」仍有未勾选核对项`);
    } catch (err) { onNotify(`验收执行失败：${err instanceof Error ? err.message : "未知错误"}`); }
    finally { setRunningRecipeId(null); }
  };

  const playbooks = playbooksQuery.data ?? [];
  const templates = templatesQuery.data ?? [];

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-page">
      <div className="anim-fade-up mx-auto w-full max-w-[760px] px-5 pt-7 pb-20 md:px-8 md:pt-10">
        <header className="mb-7 flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <SilanUiIcon name="playbook" size={22} active className="text-accent" />
              <h1 className="font-display text-display font-title leading-display tracking-display text-ink md:text-display-lg">流程</h1>
            </div>
            <p className="mt-1.5 text-ui text-ink-3">可重复调用的轻量步骤与空间验收配方；涉及外部写入前仍会停在确认边界。</p>
          </div>
          {spaces.length > 0 && (
            <div className="flex items-center gap-2">
              <label htmlFor="playbook-space-select" className="text-meta text-ink-3">目标空间</label>
              <select id="playbook-space-select" value={effectiveSpaceId ?? ""} onChange={(e) => { setPickedSpaceId(e.target.value || null); setSelectedNoteIds([]); }} className="h-7.5 rounded-control border border-line bg-surface px-2.5 text-meta text-ink outline-none focus:border-line-strong">
                {spaces.map((sp) => <option key={sp.id} value={sp.id}>{sp.name}</option>)}
              </select>
              {effectiveSpaceId && onSelectSpace && <Button size="xs" variant="quiet" onClick={() => onSelectSpace(effectiveSpaceId)}>进入空间</Button>}
            </div>
          )}
        </header>

        <section aria-labelledby="playbooks-builtin-heading" className="mb-10">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 id="playbooks-builtin-heading" className="text-meta font-medium text-ink-3">内置可复用流程</h2>
            {playbooksQuery.isError && <Button size="xs" variant="quiet" onClick={() => void playbooksQuery.refetch()}><ArrowClockwise size={12} />重试</Button>}
          </div>
          {!daemonReady ? <div className="border-t border-line-soft py-6 text-ui text-ink-3">等待本地服务就绪后加载流程目录…</div>
            : playbooksQuery.isPending ? <div className="border-t border-line-soft py-6 text-ui text-ink-3">正在读取内置流程…</div>
            : playbooksQuery.isError ? <div className="mat-card-subtle rounded-card px-4 py-3 text-meta text-red">无法读取流程目录：{playbooksQuery.error instanceof Error ? playbooksQuery.error.message : "连接异常"}</div>
            : playbooks.length === 0 ? <div className="border-t border-line-soft py-6 text-ui text-ink-3">当前尚未注册内置流程。</div>
            : (
              <div className="divide-y divide-line-soft border-y border-line-soft">
                {playbooks.map((pb) => {
                  const isDeepRead = isDeepReadRecalcPlaybook(pb.id);
                  const isExpanded = expandedId === pb.id;
                  const runRes = pbResults[pb.id];
                  const runErr = pbErrors[pb.id];
                  const reqInputs = pb.inputs.filter((inp) => inp.required);
                  return (
                    <article key={pb.id} className="py-4">
                      <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2"><span className="text-base font-medium text-ink">{pb.name}</span><Badge tone="neutral" mono>v{pb.version}</Badge></div>
                          <p className="mt-1 text-ui leading-ui text-ink-2">{pb.description}</p>
                        </div>
                        {isDeepRead && (
                          <Button size="sm" variant={isExpanded ? "ghost" : "secondary"} onClick={() => setExpandedId(isExpanded ? null : pb.id)} aria-expanded={isExpanded}>
                            {isExpanded ? <CaretDown size={12} /> : <CaretRight size={12} />}<span>{isExpanded ? "收起运行面板" : "配置并运行"}</span>
                          </Button>
                        )}
                      </div>
                      {pb.steps.length > 0 && (
                        <div className="mt-3 flex flex-wrap items-center gap-1.5">
                          {pb.steps.map((step, idx) => (
                            <span key={step.id} title={step.description} className="inline-flex items-center gap-1 rounded-badge bg-inset px-2 py-0.5 text-micro text-ink-2">
                              <span className="font-mono text-ink-4">{idx + 1}</span><span>{step.title}</span>
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1.5 text-meta text-ink-3">
                        {reqInputs.length > 0 && <div><span className="text-ink-4">所需输入：</span>{reqInputs.map((i) => i.description || i.name).join("、")}</div>}
                        {pb.acceptanceChecklist.length > 0 && <div><span className="text-ink-4">验收项：</span>{pb.acceptanceChecklist.map((c) => c.label).join(" · ")}</div>}
                      </div>
                      {isDeepRead && isExpanded && (
                        <div className="mat-card-subtle mt-4 rounded-card p-3.5">
                          <div className="text-meta font-medium text-ink">选择待核验的资料</div>
                          {spaceNotes.length > 0 ? (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {spaceNotes.map((note) => (
                                <button key={note.id} type="button" onClick={() => toggleNote(note.id)} className={cn("inline-flex items-center rounded-control border px-2.5 py-1 text-meta transition-colors", selectedNoteIds.includes(note.id) ? "border-line-accent bg-accent-tint text-accent-ink" : "border-line bg-surface text-ink-2 hover:bg-hover")}>
                                  <span className="max-w-[200px] truncate">{note.title}</span>
                                </button>
                              ))}
                            </div>
                          ) : <p className="mt-1 text-meta text-ink-3">当前空间暂无动态笔记，可直接粘贴一段内容核验。</p>}
                          <div className="mt-3 grid gap-2">
                            <Input uiSize="sm" tone="surface" placeholder="补充资料名称（选填，例如：季度对账摘录）" value={sourceName} onChange={(e) => setSourceName(e.target.value)} />
                            <textarea rows={3} value={sourceText} onChange={(e) => setSourceText(e.target.value)} placeholder="粘贴需要交叉核对与重算的正文或数据片段（选填）" className="w-full rounded-control border border-line bg-surface px-2.5 py-2 text-meta text-ink placeholder:text-ink-3 outline-none focus:border-line-strong" />
                          </div>
                          <div className="mt-3 flex items-center justify-between gap-3">
                            <span className="text-micro text-ink-4">仅读取选定内容，不修改原文件</span>
                            <Button size="sm" variant="primary" disabled={runningPbId === pb.id || !effectiveSpaceId} onClick={() => void handleRunDeepRead(pb)}>
                              <Play size={12} /><span>{runningPbId === pb.id ? "核验中…" : "运行深读核验"}</span>
                            </Button>
                          </div>
                          {runErr && <div className="mt-3 flex items-center gap-1.5 text-meta text-red"><Warning size={13} /><span>{runErr}</span></div>}
                          {runRes && (
                            <div className="mt-3 border-t border-line-soft pt-3">
                              <div className="mb-1.5 flex items-center gap-1.5 text-meta font-medium text-green"><CheckCircle size={13} /><span>核验输出摘要</span></div>
                              <dl className="grid gap-1 text-meta">
                                {summarizeDeepReadResult(runRes).map((row) => (
                                  <div key={row.label} className="flex items-baseline justify-between gap-3"><dt className="shrink-0 text-ink-4">{row.label}</dt><dd className="min-w-0 break-words text-right text-ink-2">{row.value}</dd></div>
                                ))}
                              </dl>
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
        </section>

        {spaceRecipes.length > 0 && (
          <section aria-label="目标空间已启用验收配方" className="mb-10">
            <h2 className="mb-3 text-meta font-medium text-ink-3">目标空间已启用验收配方 ({spaceRecipes.length})</h2>
            <div className="flex flex-col gap-2.5">
              {spaceRecipes.map((recipe) => {
                const key = rk(recipe.id);
                const checked = checkedAssertions[key] ?? [];
                const res = recipeResults[key];
                return (
                  <div key={recipe.id} className="rounded-row border border-line-soft bg-canvas px-3.5 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2"><span className="text-ui font-medium text-ink">{recipe.label}</span><Badge tone="neutral">{RECIPE_KIND_LABELS[recipe.kind]}</Badge></div>
                      <Button size="xs" variant="secondary" disabled={!effectiveSpaceId || runningRecipeId === recipe.id} onClick={() => void handleRunInstalledRecipe(recipe)}>
                        {runningRecipeId === recipe.id ? "核验中…" : "提交核验"}
                      </Button>
                    </div>
                    {recipe.assertions && recipe.assertions.length > 0 && (
                      <div className="mt-2 flex flex-col gap-1">
                        {recipe.assertions.map((item) => {
                          const done = checked.includes(item);
                          return (
                            <button key={item} type="button" onClick={() => toggleAssertion(recipe.id, item)} className="flex items-start gap-2 rounded-row px-1 py-1 text-left transition-colors hover:bg-hover">
                              <span className={cn("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-badge", done ? "bg-green text-on-danger" : "border border-line-strong")}>{done && <Check size={10} weight="bold" />}</span>
                              <span className={cn("text-meta", done ? "text-ink-4 line-through" : "text-ink-2")}>{item}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {res && <p className={cn("mt-2 text-micro", res.passed ? "text-green" : "text-amber")}>{res.passed ? "最近核验：已通过" : "最近核验：仍有未满足核对项"}{res.note ? ` · ${res.note}` : ""}</p>}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        <section aria-labelledby="playbooks-templates-heading">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 id="playbooks-templates-heading" className="text-meta font-medium text-ink-3">空间起步模板参考</h2>
            {templatesQuery.isError && <Button size="xs" variant="quiet" onClick={() => void templatesQuery.refetch()}><ArrowClockwise size={12} />重试</Button>}
          </div>
          {!daemonReady ? <div className="border-t border-line-soft py-6 text-ui text-ink-3">等待本地服务就绪…</div>
            : templatesQuery.isPending ? <div className="border-t border-line-soft py-6 text-ui text-ink-3">正在读取起步模板…</div>
            : templatesQuery.isError ? <div className="mat-card-subtle rounded-card px-4 py-3 text-meta text-red">无法读取空间模板：{templatesQuery.error instanceof Error ? templatesQuery.error.message : "连接异常"}</div>
            : templates.length === 0 ? <div className="border-t border-line-soft py-6 text-ui text-ink-3">暂无可用的空间起步模板。</div>
            : (
              <div className="divide-y divide-line-soft border-y border-line-soft">
                {templates.map((tpl) => {
                  const allInstalled = tpl.capabilities.verificationRecipes.length > 0 && tpl.capabilities.verificationRecipes.every((r) => installedIds.has(r.id));
                  return (
                    <article key={tpl.id} className="py-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2"><span className="text-base font-medium text-ink">{tpl.label}</span>{tpl.audience && <Badge tone="neutral">{tpl.audience}</Badge>}</div>
                          <p className="mt-1 text-ui leading-ui text-ink-2">{tpl.summary}</p>
                        </div>
                        <Button size="xs" variant="secondary" disabled={!effectiveSpaceId || allInstalled || applyingTplId === tpl.id} onClick={() => void handleApplyTemplate(tpl)}>
                          {allInstalled ? "已应用到本空间" : applyingTplId === tpl.id ? "应用中…" : "应用配方到目标空间"}
                        </Button>
                      </div>
                      {tpl.capabilities.verificationRecipes.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          {tpl.capabilities.verificationRecipes.map((r) => (
                            <span key={r.id} className="inline-flex items-center gap-1 rounded-badge bg-inset px-2 py-0.5 text-micro text-ink-2">{r.label} · {RECIPE_KIND_LABELS[r.kind]}</span>
                          ))}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
        </section>
      </div>
    </div>
  );
}
