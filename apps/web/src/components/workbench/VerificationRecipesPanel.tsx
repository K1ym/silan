import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowClockwise, Check, CheckCircle, ShieldCheck, Warning } from "@/ui/icons";
import { runVerificationRecipe } from "@/api/executionApi";
import { ackWorkstreamDrift, scanWorkstreamContracts } from "@/api/governanceApi";
import { silanClient } from "@/api/silanClient";
import { useRecipeTemplatesQuery, useWorkstreamDriftQuery } from "@/hooks/useV04DomainQueries";
import { queryKeys } from "@/lib/queryKeys";
import type { ContractDriftAlert, RunVerificationRecipeResponse, SpaceCapabilities, StarterSpaceRecipeTemplate, VerificationRecipe } from "@/lib/v04Contracts";
import type { SpaceItem } from "@/types/domain";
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

function mergeCapabilitiesWithTemplate(cur: SpaceCapabilities | undefined, tpl: StarterSpaceRecipeTemplate): SpaceCapabilities {
  const existing = cur?.verificationRecipes ?? [];
  const existingIds = new Set(existing.map((r) => r.id));
  const added = tpl.capabilities.verificationRecipes.filter((r) => !existingIds.has(r.id));
  return {
    verificationRecipes: [...existing, ...added],
    reviewRecipes: cur?.reviewRecipes ?? tpl.capabilities.reviewRecipes,
    remoteComputeGates: cur?.remoteComputeGates ?? tpl.capabilities.remoteComputeGates,
    ...(cur?.worktreeIsolation ? { worktreeIsolation: cur.worktreeIsolation } : tpl.capabilities.worktreeIsolation ? { worktreeIsolation: tpl.capabilities.worktreeIsolation } : {}),
  };
}

export function VerificationRecipesPanel({ spaceId, space = null, onNotify }: { spaceId: string | null; space?: SpaceItem | null; onNotify: (msg: string) => void }) {
  const queryClient = useQueryClient();
  const templatesQuery = useRecipeTemplatesQuery({ enabled: true });
  const driftQuery = useWorkstreamDriftQuery(spaceId, { enabled: Boolean(spaceId) });
  const [capsOverride, setCapsOverride] = useState<Record<string, SpaceCapabilities>>({});
  const effectiveCaps = spaceId ? (capsOverride[spaceId] ?? space?.capabilities) : undefined;
  const spaceRecipes = useMemo<VerificationRecipe[]>(() => effectiveCaps?.verificationRecipes ?? [], [effectiveCaps]);
  const installedIds = useMemo(() => new Set(spaceRecipes.map((r) => r.id)), [spaceRecipes]);
  const [checkedMap, setCheckedMap] = useState<Record<string, string[]>>({});
  const [runningId, setRunningId] = useState<string | null>(null); const [applyingTplId, setApplyingTplId] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, RunVerificationRecipeResponse>>({});
  const [scanning, setScanning] = useState(false); const [ackingKey, setAckingKey] = useState<string | null>(null);
  const rk = (recipeId: string) => `${spaceId ?? "_"}:${recipeId}`;

  useEffect(() => {
    if (!spaceId || applyingTplId || !capsOverride[spaceId]) return;
    const srvIds = new Set((space?.capabilities?.verificationRecipes ?? []).map((r) => r.id));
    if (capsOverride[spaceId].verificationRecipes.every((r) => srvIds.has(r.id))) setCapsOverride((c) => { const n = { ...c }; delete n[spaceId]; return n; });
  }, [applyingTplId, capsOverride, space?.capabilities, spaceId]);

  const toggleAssertion = (recipeId: string, assertion: string) => setCheckedMap((cur) => {
    const key = rk(recipeId); const list = cur[key] ?? [];
    return { ...cur, [key]: list.includes(assertion) ? list.filter((a) => a !== assertion) : [...list, assertion] };
  });

  const handleApplyTemplate = async (tpl: StarterSpaceRecipeTemplate) => {
    if (!spaceId || applyingTplId) return;
    setApplyingTplId(tpl.id);
    try {
      const nextCaps = mergeCapabilitiesWithTemplate(capsOverride[spaceId] ?? space?.capabilities, tpl);
      const updated = await silanClient.updateSpace(spaceId, { capabilities: nextCaps });
      setCapsOverride((cur) => ({ ...cur, [spaceId]: updated.space.capabilities ?? nextCaps }));
      await queryClient.invalidateQueries({ queryKey: queryKeys.workspaceBootstrap });
      onNotify(`已将「${tpl.label}」的验收配方应用到当前空间`);
    } catch (err) { onNotify(`应用模板失败：${err instanceof Error ? err.message : "未知错误"}`); }
    finally { setApplyingTplId(null); }
  };

  const handleRunRecipe = async (recipe: VerificationRecipe) => {
    if (!spaceId) return onNotify("请先进入某个空间后再运行验收核对");
    const key = rk(recipe.id);
    setRunningId(recipe.id);
    try {
      const res = await runVerificationRecipe(spaceId, recipe.id, { checkedAssertions: checkedMap[key] ?? [] });
      setResults((cur) => ({ ...cur, [key]: res }));
      onNotify(res.passed ? `验收「${recipe.label}」已通过` : `验收「${recipe.label}」仍有待确认项`);
    } catch (err) { onNotify(`验收执行失败：${err instanceof Error ? err.message : "未知错误"}`); }
    finally { setRunningId(null); }
  };

  const handleScanDrift = async () => {
    if (!spaceId || scanning) return;
    setScanning(true);
    try {
      const res = await scanWorkstreamContracts(spaceId, {});
      await driftQuery.refetch();
      onNotify(`已完成目录扫描（匹配 ${res.matchedContracts} 份约定，发现 ${res.driftEvents.length} 项变动）`);
    } catch (err) { onNotify(`扫描目录变动失败：${err instanceof Error ? err.message : "未知错误"}`); }
    finally { setScanning(false); }
  };

  const handleAckDrift = async (alert: ContractDriftAlert) => {
    const bindingId = alert.affectedWorkstreamIds[0] ?? alert.sourceWorkstreamId ?? null;
    if (!spaceId || !bindingId) return;
    const key = `${bindingId}:${alert.eventCursor}`;
    setAckingKey(key);
    try {
      await ackWorkstreamDrift(spaceId, bindingId, { generation: alert.generation, cursor: alert.eventCursor });
      await driftQuery.refetch();
      onNotify(`已确认知晓 ${alert.relPath} 的变动`);
    } catch (err) { onNotify(`确认失败：${err instanceof Error ? err.message : "未知错误"}`); }
    finally { setAckingKey(null); }
  };

  const alerts = driftQuery.data ?? [];
  const templates = templatesQuery.data ?? [];

  return (
    <div className="flex flex-col divide-y divide-line-soft">
      <section className="px-4 py-3.5">
        <div className="mb-2.5 flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-meta font-medium text-ink-3"><ShieldCheck size={13.5} /><span>本空间已启用验收配方</span></span>
          <span className="font-mono text-micro text-ink-4">{spaceRecipes.length} 项</span>
        </div>

        {spaceRecipes.length === 0 ? (
          <p className="text-meta text-ink-3">当前空间尚未配置验收配方，可在下方选择起步模板一键应用。</p>
        ) : (
          <div className="divide-y divide-line-soft">
            {spaceRecipes.map((recipe) => {
              const key = rk(recipe.id);
              const checked = checkedMap[key] ?? [];
              const res = results[key];
              return (
                <div key={recipe.id} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-ui font-medium text-ink">{recipe.label}</div>
                      {recipe.description && <p className="mt-0.5 text-meta text-ink-3">{recipe.description}</p>}
                    </div>
                    <Button size="xs" variant="secondary" disabled={!spaceId || runningId === recipe.id} onClick={() => void handleRunRecipe(recipe)}>
                      {runningId === recipe.id ? "核验中…" : "执行验收"}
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

        {templates.length > 0 && (
          <div className="mt-4 border-t border-line-soft pt-3">
            <div className="mb-2 text-micro font-medium text-ink-4">可选起步模板（应用后即可在本空间核验）</div>
            <div className="flex flex-col gap-1.5">
              {templates.map((tpl) => {
                const allInstalled = tpl.capabilities.verificationRecipes.length > 0 && tpl.capabilities.verificationRecipes.every((r) => installedIds.has(r.id));
                return (
                  <div key={tpl.id} className="flex items-center justify-between gap-2 rounded-row border border-line-soft bg-canvas px-2.5 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-meta font-medium text-ink">{tpl.label}</div>
                      <div className="truncate text-micro text-ink-3">{tpl.capabilities.verificationRecipes.length} 项配方 · {tpl.audience}</div>
                    </div>
                    <Button size="xs" variant="secondary" disabled={!spaceId || allInstalled || applyingTplId === tpl.id} onClick={() => void handleApplyTemplate(tpl)}>
                      {allInstalled ? "已应用" : applyingTplId === tpl.id ? "应用中…" : "应用模板"}
                    </Button>
                  </div>
                );
              })}
            </div>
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

        {!spaceId ? <p className="text-meta text-ink-3">进入具体空间后可检测挂载目录的约定变动。</p>
          : driftQuery.isPending ? <p className="text-meta text-ink-3">正在检查目录约定变动…</p>
          : alerts.length === 0 ? <p className="text-meta text-ink-3">当前无未确认的目录约定变动。</p>
          : (
          <div className="divide-y divide-line-soft">
            {alerts.map((alert) => {
              const bindingId = alert.affectedWorkstreamIds[0] ?? alert.sourceWorkstreamId ?? null;
              const key = `${bindingId ?? "none"}:${alert.eventCursor}`;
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
                    {bindingId && (
                      <Button size="xs" variant="secondary" disabled={ackingKey === key} onClick={() => void handleAckDrift(alert)}>
                        {ackingKey === key ? "处理中…" : "确认知晓"}
                      </Button>
                    )}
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
