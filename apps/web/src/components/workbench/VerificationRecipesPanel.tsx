import { useMemo, useState } from "react";
import { ArrowClockwise, Check, CheckCircle, ShieldCheck, Warning } from "@/ui/icons";
import { runVerificationRecipe } from "@/api/executionApi";
import { ackWorkstreamDrift, scanWorkstreamContracts } from "@/api/governanceApi";
import { useRecipeTemplatesQuery, useWorkstreamDriftQuery } from "@/hooks/useV04DomainQueries";
import type { ContractDriftAlert, RunVerificationRecipeResponse, VerificationRecipe } from "@/lib/v04Contracts";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { cn } from "@/lib/cn";

function describeDiffstat(alert: ContractDriftAlert): string {
  const ds = alert.diffstat;
  if (ds.kind === "created") return "新增约定文件";
  if (ds.kind === "deleted") return "约定文件已移除";
  if (ds.kind === "exact" && ds.addedLines !== null && ds.removedLines !== null) return `+${ds.addedLines} / -${ds.removedLines} 行变动`;
  if (ds.netLineDelta !== null) return ds.netLineDelta >= 0 ? `净增 ${ds.netLineDelta} 行` : `净减 ${Math.abs(ds.netLineDelta)} 行`;
  return "内容已更新";
}

export function VerificationRecipesPanel({ spaceId, onNotify }: { spaceId: string | null; onNotify: (msg: string) => void }) {
  const templatesQuery = useRecipeTemplatesQuery({ enabled: true });
  const driftQuery = useWorkstreamDriftQuery(spaceId, { enabled: Boolean(spaceId) });

  const recipes = useMemo(() => {
    const out: { templateLabel: string; recipe: VerificationRecipe }[] = [];
    for (const tpl of templatesQuery.data ?? []) {
      for (const recipe of tpl.capabilities.verificationRecipes) out.push({ templateLabel: tpl.label, recipe });
    }
    return out;
  }, [templatesQuery.data]);

  const [checkedMap, setCheckedMap] = useState<Record<string, string[]>>({});
  const [runningId, setRunningId] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, RunVerificationRecipeResponse>>({});
  const [scanning, setScanning] = useState(false);
  const [ackingKey, setAckingKey] = useState<string | null>(null);

  const toggleAssertion = (recipeId: string, assertion: string) => {
    setCheckedMap((cur) => {
      const list = cur[recipeId] ?? [];
      return { ...cur, [recipeId]: list.includes(assertion) ? list.filter((a) => a !== assertion) : [...list, assertion] };
    });
  };

  const handleRunRecipe = async (recipe: VerificationRecipe) => {
    if (!spaceId) return onNotify("请先进入某个空间后再运行验收核对");
    setRunningId(recipe.id);
    try {
      const res = await runVerificationRecipe(spaceId, recipe.id, { checkedAssertions: checkedMap[recipe.id] ?? [] });
      setResults((cur) => ({ ...cur, [recipe.id]: res }));
      onNotify(res.passed ? `验收「${recipe.label}」已通过` : `验收「${recipe.label}」仍有待确认项`);
    } catch (err) {
      onNotify(`验收执行失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setRunningId(null);
    }
  };

  const handleScanDrift = async () => {
    if (!spaceId || scanning) return;
    setScanning(true);
    try {
      const res = await scanWorkstreamContracts(spaceId, {});
      await driftQuery.refetch();
      onNotify(`已完成目录扫描（匹配 ${res.matchedContracts} 份约定，发现 ${res.driftEvents.length} 项变动）`);
    } catch (err) {
      onNotify(`扫描目录变动失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setScanning(false);
    }
  };

  const handleAckDrift = async (alert: ContractDriftAlert) => {
    if (!spaceId) return;
    const bindingId = alert.affectedWorkstreamIds[0] ?? alert.sourceWorkstreamId ?? alert.mountId;
    const key = `${bindingId}:${alert.eventCursor}`;
    setAckingKey(key);
    try {
      await ackWorkstreamDrift(spaceId, bindingId, { generation: alert.generation, cursor: alert.eventCursor });
      await driftQuery.refetch();
      onNotify(`已确认知晓 ${alert.relPath} 的变动`);
    } catch (err) {
      onNotify(`确认失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setAckingKey(null);
    }
  };

  const alerts = driftQuery.data ?? [];

  return (
    <div className="flex flex-col divide-y divide-line-soft">
      <section className="px-4 py-3.5">
        <div className="mb-2.5 flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-meta font-medium text-ink-3"><ShieldCheck size={13.5} /><span>验收清单与配方</span></span>
          <span className="font-mono text-micro text-ink-4">{recipes.length} 项</span>
        </div>

        {templatesQuery.isPending ? (
          <p className="text-meta text-ink-3">正在加载验收配方…</p>
        ) : templatesQuery.isError ? (
          <p className="text-meta text-red">读取验收配方失败。</p>
        ) : recipes.length === 0 ? (
          <p className="text-meta text-ink-3">当前暂无可用的验收清单。</p>
        ) : (
          <div className="divide-y divide-line-soft">
            {recipes.map(({ templateLabel, recipe }) => {
              const checked = checkedMap[recipe.id] ?? [];
              const res = results[recipe.id];
              return (
                <div key={`${templateLabel}:${recipe.id}`} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-ui font-medium text-ink">{recipe.label}</div>
                      <div className="mt-0.5 text-micro text-ink-4">{templateLabel}</div>
                    </div>
                    <Button size="xs" variant="secondary" disabled={!spaceId || runningId === recipe.id} onClick={() => void handleRunRecipe(recipe)}>
                      {runningId === recipe.id ? "核验中…" : "执行验收"}
                    </Button>
                  </div>
                  {recipe.description && <p className="mt-1 text-meta text-ink-3">{recipe.description}</p>}
                  {recipe.assertions && recipe.assertions.length > 0 && (
                    <div className="mt-2 flex flex-col gap-1.5">
                      {recipe.assertions.map((item) => {
                        const done = checked.includes(item);
                        return (
                          <button key={item} type="button" onClick={() => toggleAssertion(recipe.id, item)} className="flex items-start gap-2 rounded-row px-1 py-1 text-left transition-colors hover:bg-hover">
                            <span className={cn("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-badge", done ? "bg-green text-on-danger" : "border border-line-strong")}>
                              {done && <Check size={10} weight="bold" />}
                            </span>
                            <span className={cn("text-meta", done ? "text-ink-4 line-through" : "text-ink-2")}>{item}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {res && (
                    <div className={cn("mt-2 flex items-center gap-1.5 text-micro", res.passed ? "text-green" : "text-amber")}>
                      {res.passed ? <CheckCircle size={12} /> : <Warning size={12} />}
                      <span>{res.passed ? "核验通过" : "存在未满足核对项"}{res.note ? ` · ${res.note}` : ""}</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="px-4 py-3.5">
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-meta font-medium text-ink-3">
            <Warning size={13.5} className={alerts.length > 0 ? "text-amber" : "text-ink-3"} /><span>约定变动提醒</span>
          </span>
          <Button size="xs" variant="quiet" disabled={!spaceId || scanning} onClick={() => void handleScanDrift()}>
            <ArrowClockwise size={12} /><span>{scanning ? "扫描中…" : "扫描变动"}</span>
          </Button>
        </div>

        {!spaceId ? (
          <p className="text-meta text-ink-3">进入具体空间后可检测挂载目录的约定变动。</p>
        ) : driftQuery.isPending ? (
          <p className="text-meta text-ink-3">正在检查目录约定变动…</p>
        ) : alerts.length === 0 ? (
          <p className="text-meta text-ink-3">当前无未确认的目录约定变动。</p>
        ) : (
          <div className="divide-y divide-line-soft">
            {alerts.map((alert) => {
              const bindingId = alert.affectedWorkstreamIds[0] ?? alert.sourceWorkstreamId ?? alert.mountId;
              const key = `${bindingId}:${alert.eventCursor}`;
              return (
                <div key={`${alert.mountId}:${alert.relPath}:${alert.eventCursor}`} className="py-2.5 first:pt-0 last:pb-0">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="break-all font-mono text-meta text-ink">{alert.relPath}</div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <Badge tone="amber">{describeDiffstat(alert)}</Badge>
                        {alert.verifyHint && <span className="text-micro text-ink-3">{alert.verifyHint}</span>}
                      </div>
                    </div>
                    <Button size="xs" variant="secondary" disabled={ackingKey === key} onClick={() => void handleAckDrift(alert)}>
                      {ackingKey === key ? "处理中…" : "确认知晓"}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
