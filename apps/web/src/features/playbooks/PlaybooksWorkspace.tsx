import { useMemo, useState } from "react";
import { ArrowClockwise, CaretDown, CaretRight, CheckCircle, Play, Warning } from "@/ui/icons";
import { runDeepReadRecalcPlaybook, runVerificationRecipe } from "@/api/executionApi";
import { usePlaybooksQuery, useRecipeTemplatesQuery } from "@/hooks/useV04DomainQueries";
import type { PlaybookDefinition, RunVerificationRecipeResponse, VerificationRecipe } from "@/lib/v04Contracts";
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
  checklist: "人工核对清单",
  sandbox_command: "隔离校验命令",
  artifact_schema: "成果结构核验",
  external_gate: "外部确认边界",
};

function summarizeDeepReadResult(result: Record<string, unknown>): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [];
  if (typeof result.summary === "string" && result.summary.trim()) rows.push({ label: "核验结论", value: result.summary.trim() });
  if (Array.isArray(result.sources)) rows.push({ label: "已读取资料", value: `${result.sources.length} 份` });
  if (Array.isArray(result.findings)) rows.push({ label: "异常与发现", value: `${result.findings.length} 项` });
  if (Array.isArray(result.recalculations)) {
    const failed = result.recalculations.filter((r) => r && typeof r === "object" && (r as { passed?: boolean }).passed === false).length;
    rows.push({ label: "重算规则", value: `${result.recalculations.length} 项（${failed} 项待核对）` });
  }
  if (Array.isArray(result.flags)) rows.push({ label: "风险标记", value: `${result.flags.length} 项` });
  if (typeof result.passed === "boolean") rows.push({ label: "整体状态", value: result.passed ? "已通过" : "存在待核对项" });
  if (rows.length === 0) {
    for (const k of Object.keys(result).slice(0, 4)) {
      const val = result[k];
      rows.push({
        label: k,
        value: typeof val === "string" || typeof val === "number" || typeof val === "boolean" ? String(val) : Array.isArray(val) ? `${val.length} 项` : "已生成",
      });
    }
  }
  return rows;
}

export function PlaybooksWorkspace({
  daemonReady,
  spaces,
  activeSpaceId,
  notesBySpace,
  onSelectSpace,
  onNotify,
}: PlaybooksWorkspaceProps) {
  const playbooksQuery = usePlaybooksQuery({ enabled: daemonReady });
  const templatesQuery = useRecipeTemplatesQuery({ enabled: daemonReady });

  const [pickedSpaceId, setPickedSpaceId] = useState<string | null>(activeSpaceId);
  const effectiveSpaceId = useMemo(() => {
    if (pickedSpaceId && spaces.some((s) => s.id === pickedSpaceId)) return pickedSpaceId;
    if (activeSpaceId && spaces.some((s) => s.id === activeSpaceId)) return activeSpaceId;
    return spaces[0]?.id ?? null;
  }, [pickedSpaceId, activeSpaceId, spaces]);

  const spaceNotes = useMemo(() => (effectiveSpaceId ? (notesBySpace[effectiveSpaceId] ?? []) : []), [effectiveSpaceId, notesBySpace]);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [selectedNoteIds, setSelectedNoteIds] = useState<string[]>([]);
  const [sourceName, setSourceName] = useState("");
  const [sourceText, setSourceText] = useState("");
  const [runningPbId, setRunningPbId] = useState<string | null>(null);
  const [pbResults, setPbResults] = useState<Record<string, Record<string, unknown>>>({});
  const [pbErrors, setPbErrors] = useState<Record<string, string>>({});
  const [runningRecipeKey, setRunningRecipeKey] = useState<string | null>(null);
  const [recipeResults, setRecipeResults] = useState<Record<string, RunVerificationRecipeResponse>>({});

  const toggleNote = (noteId: string) =>
    setSelectedNoteIds((cur) => (cur.includes(noteId) ? cur.filter((id) => id !== noteId) : [...cur, noteId]));

  const handleRunDeepRead = async (pb: PlaybookDefinition) => {
    if (!effectiveSpaceId) return onNotify("请先选择一个空间后再运行流程");
    const sources = sourceText.trim()
      ? [{ id: `src-${Date.now()}`, name: sourceName.trim() || "临时补充资料", content: sourceText.trim() }]
      : undefined;
    const validNoteIds = selectedNoteIds.filter((id) => spaceNotes.some((n) => n.id === id));
    if (validNoteIds.length === 0 && !sources) return onNotify("请至少勾选一篇空间笔记，或粘贴一段待核验内容");
    setRunningPbId(pb.id);
    setPbErrors((cur) => ({ ...cur, [pb.id]: "" }));
    try {
      const res = await runDeepReadRecalcPlaybook(effectiveSpaceId, {
        noteIds: validNoteIds.length > 0 ? validNoteIds : undefined,
        sources,
      });
      setPbResults((cur) => ({ ...cur, [pb.id]: res.result ?? {} }));
      onNotify(`已完成「${pb.name}」流程运行`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "流程运行失败";
      setPbErrors((cur) => ({ ...cur, [pb.id]: msg }));
      onNotify(`流程运行失败：${msg}`);
    } finally {
      setRunningPbId(null);
    }
  };

  const handleRunRecipe = async (templateId: string, recipe: VerificationRecipe) => {
    if (!effectiveSpaceId) return onNotify("请先选择一个空间后再执行验收配方");
    const key = `${templateId}:${recipe.id}`;
    setRunningRecipeKey(key);
    try {
      const res = await runVerificationRecipe(effectiveSpaceId, recipe.id, { checkedAssertions: recipe.assertions ?? [] });
      setRecipeResults((cur) => ({ ...cur, [key]: res }));
      onNotify(res.passed ? `验收配方「${recipe.label}」已通过` : `验收配方「${recipe.label}」存在待处理项`);
    } catch (err) {
      onNotify(`验收执行失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setRunningRecipeKey(null);
    }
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
              <select
                id="playbook-space-select"
                value={effectiveSpaceId ?? ""}
                onChange={(e) => { setPickedSpaceId(e.target.value || null); setSelectedNoteIds([]); }}
                className="h-7.5 rounded-control border border-line bg-surface px-2.5 text-meta text-ink outline-none transition-colors focus:border-line-strong"
              >
                {spaces.map((sp) => <option key={sp.id} value={sp.id}>{sp.name}</option>)}
              </select>
              {effectiveSpaceId && onSelectSpace && (
                <Button size="xs" variant="quiet" onClick={() => onSelectSpace(effectiveSpaceId)}>进入空间</Button>
              )}
            </div>
          )}
        </header>

        <section aria-labelledby="playbooks-builtin-heading" className="mb-10">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 id="playbooks-builtin-heading" className="text-meta font-medium text-ink-3">内置可复用流程</h2>
            {playbooksQuery.isError && (
              <Button size="xs" variant="quiet" onClick={() => void playbooksQuery.refetch()}><ArrowClockwise size={12} />重试</Button>
            )}
          </div>

          {!daemonReady ? (
            <div className="border-t border-line-soft py-6 text-ui text-ink-3">等待本地服务就绪后加载流程目录…</div>
          ) : playbooksQuery.isPending ? (
            <div className="border-t border-line-soft py-6 text-ui text-ink-3">正在读取内置流程…</div>
          ) : playbooksQuery.isError ? (
            <div className="mat-card-subtle rounded-card px-4 py-3 text-meta text-red">
              无法读取流程目录：{playbooksQuery.error instanceof Error ? playbooksQuery.error.message : "连接异常"}
            </div>
          ) : playbooks.length === 0 ? (
            <div className="border-t border-line-soft py-6 text-ui text-ink-3">当前尚未注册内置流程。</div>
          ) : (
            <div className="divide-y divide-line-soft border-y border-line-soft">
              {playbooks.map((pb) => {
                const isDeepRead = pb.id === "deep-read-recalc";
                const isExpanded = expandedId === pb.id;
                const runRes = pbResults[pb.id];
                const runErr = pbErrors[pb.id];
                const reqInputs = pb.inputs.filter((inp) => inp.required);

                return (
                  <article key={pb.id} className="py-4">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-base font-medium text-ink">{pb.name}</span>
                          <Badge tone="neutral" mono>v{pb.version}</Badge>
                        </div>
                        <p className="mt-1 text-ui leading-ui text-ink-2">{pb.description}</p>
                      </div>
                      {isDeepRead && (
                        <Button size="sm" variant={isExpanded ? "ghost" : "secondary"} onClick={() => setExpandedId(isExpanded ? null : pb.id)} aria-expanded={isExpanded}>
                          {isExpanded ? <CaretDown size={12} /> : <CaretRight size={12} />}
                          <span>{isExpanded ? "收起运行面板" : "配置并运行"}</span>
                        </Button>
                      )}
                    </div>

                    {pb.steps.length > 0 && (
                      <div className="mt-3 flex flex-wrap items-center gap-1.5">
                        {pb.steps.map((step, idx) => (
                          <span key={step.id} title={step.description} className="inline-flex items-center gap-1 rounded-badge bg-inset px-2 py-0.5 text-micro text-ink-2">
                            <span className="font-mono text-ink-4">{idx + 1}</span>
                            <span>{step.title}</span>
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
                            {spaceNotes.map((note) => {
                              const picked = selectedNoteIds.includes(note.id);
                              return (
                                <button key={note.id} type="button" onClick={() => toggleNote(note.id)} className={cn("inline-flex items-center rounded-control border px-2.5 py-1 text-meta transition-colors", picked ? "border-line-accent bg-accent-tint text-accent-ink" : "border-line bg-surface text-ink-2 hover:bg-hover")}>
                                  <span className="max-w-[200px] truncate">{note.title}</span>
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <p className="mt-1 text-meta text-ink-3">当前空间暂无动态笔记，可直接粘贴一段内容核验。</p>
                        )}

                        <div className="mt-3 grid gap-2">
                          <Input uiSize="sm" tone="surface" placeholder="补充资料名称（选填，例如：季度对账摘录）" value={sourceName} onChange={(e) => setSourceName(e.target.value)} />
                          <textarea rows={3} value={sourceText} onChange={(e) => setSourceText(e.target.value)} placeholder="粘贴需要交叉核对与重算的正文或数据片段（选填）" className="w-full rounded-control border border-line bg-surface px-2.5 py-2 text-meta text-ink placeholder:text-ink-3 outline-none transition-colors focus:border-line-strong" />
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
                                <div key={row.label} className="flex items-baseline justify-between gap-3">
                                  <dt className="shrink-0 text-ink-4">{row.label}</dt>
                                  <dd className="min-w-0 break-words text-right text-ink-2">{row.value}</dd>
                                </div>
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

        <section aria-labelledby="playbooks-templates-heading">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 id="playbooks-templates-heading" className="text-meta font-medium text-ink-3">空间起步模板与验收配方</h2>
            {templatesQuery.isError && (
              <Button size="xs" variant="quiet" onClick={() => void templatesQuery.refetch()}><ArrowClockwise size={12} />重试</Button>
            )}
          </div>

          {!daemonReady ? (
            <div className="border-t border-line-soft py-6 text-ui text-ink-3">等待本地服务就绪…</div>
          ) : templatesQuery.isPending ? (
            <div className="border-t border-line-soft py-6 text-ui text-ink-3">正在读取起步模板与验收配方…</div>
          ) : templatesQuery.isError ? (
            <div className="mat-card-subtle rounded-card px-4 py-3 text-meta text-red">
              无法读取空间模板：{templatesQuery.error instanceof Error ? templatesQuery.error.message : "连接异常"}
            </div>
          ) : templates.length === 0 ? (
            <div className="border-t border-line-soft py-6 text-ui text-ink-3">暂无可用的空间起步模板。</div>
          ) : (
            <div className="divide-y divide-line-soft border-y border-line-soft">
              {templates.map((tpl) => (
                <article key={tpl.id} className="py-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-base font-medium text-ink">{tpl.label}</span>
                    {tpl.audience && <Badge tone="neutral">{tpl.audience}</Badge>}
                  </div>
                  <p className="mt-1 text-ui leading-ui text-ink-2">{tpl.summary}</p>
                  {tpl.capabilities.verificationRecipes.length > 0 && (
                    <div className="mt-3 flex flex-col gap-2">
                      {tpl.capabilities.verificationRecipes.map((recipe) => {
                        const key = `${tpl.id}:${recipe.id}`;
                        const result = recipeResults[key];
                        return (
                          <div key={recipe.id} className="flex flex-wrap items-center justify-between gap-2 rounded-row border border-line-soft bg-canvas px-3 py-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-ui font-medium text-ink">{recipe.label}</span>
                                <Badge tone="neutral">{RECIPE_KIND_LABELS[recipe.kind]}</Badge>
                              </div>
                              <p className="mt-0.5 text-meta text-ink-3">
                                {recipe.description || (recipe.assertions?.length ? `包含 ${recipe.assertions.length} 项人工核对标准` : "可在当前空间按需执行验收核对")}
                              </p>
                              {result && (
                                <p className={cn("mt-1 text-micro", result.passed ? "text-green" : "text-amber")}>
                                  {result.passed ? "最近核验：已通过" : "最近核验：存在未满足项"}{result.note ? ` · ${result.note}` : ""}
                                </p>
                              )}
                            </div>
                            <Button size="xs" variant="secondary" disabled={!effectiveSpaceId || runningRecipeKey === key} onClick={() => void handleRunRecipe(tpl.id, recipe)}>
                              {runningRecipeKey === key ? "核验中…" : "在所选空间核验"}
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
