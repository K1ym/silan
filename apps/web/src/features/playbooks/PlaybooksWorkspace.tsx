import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowClockwise, CaretDown, CaretRight, Plus } from "@/ui/icons";
import { reflectPlaybookV2 } from "@/api/playbooksV2Api";
import { usePlaybooksQuery, useRecipeTemplatesQuery } from "@/hooks/useV04DomainQueries";
import { usePlaybookV2DetailQuery, usePlaybookV2RunsQuery, useSpacePlaybooksV2Query } from "@/hooks/useV05DomainQueries";
import { queryKeys } from "@/lib/queryKeys";
import type { PlaybookDefinitionV2 } from "@/lib/v05Contracts";
import type { SpaceItem, SpaceNote } from "@/types/domain";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import { cn } from "@/lib/cn";
import { PlaybookV1DeepReadCard } from "@/features/playbooks/PlaybookV1DeepReadCard";
import { PlaybookV2CrystallizeModal } from "@/features/playbooks/PlaybookV2CrystallizeModal";
import { PlaybookV2ReflectCard } from "@/features/playbooks/PlaybookV2ReflectCard";
import { PlaybookV2Runner } from "@/features/playbooks/PlaybookV2Runner";

export interface PlaybooksWorkspaceProps {
  daemonReady: boolean;
  spaces: SpaceItem[];
  activeSpaceId: string | null;
  notesBySpace: Record<string, SpaceNote[]>;
  onSelectSpace?: (spaceId: string) => void;
  onEnsureSpaceLoaded?: (spaceId: string) => Promise<void> | void;
  onNotify: (msg: string) => void;
}

export function isDeepReadRecalcPlaybook(playbookId: string): boolean {
  return playbookId === "deep-read-recalc-v1" || playbookId.startsWith("deep-read-recalc");
}

export function summarizeDeepReadResult(result: Record<string, unknown>): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [];
  if (typeof result.status === "string") {
    rows.push({
      label: "核验状态",
      value: result.status === "completed" ? "已通过" : result.status === "needs_replan" ? "存在差异，建议核对" : result.status,
    });
  }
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

export function PlaybooksWorkspace({
  daemonReady, spaces, activeSpaceId, notesBySpace, onSelectSpace, onEnsureSpaceLoaded, onNotify,
}: PlaybooksWorkspaceProps) {
  const uid = useId();
  const queryClient = useQueryClient();
  const [pickedSpaceId, setPickedSpaceId] = useState<string | null>(activeSpaceId);
  const effectiveSpaceId = useMemo(() => {
    if (pickedSpaceId && spaces.some((s) => s.id === pickedSpaceId)) return pickedSpaceId;
    if (activeSpaceId && spaces.some((s) => s.id === activeSpaceId)) return activeSpaceId;
    return spaces[0]?.id ?? null;
  }, [pickedSpaceId, activeSpaceId, spaces]);

  const effectiveSpace = useMemo(() => spaces.find((s) => s.id === effectiveSpaceId) ?? null, [spaces, effectiveSpaceId]);
  const spaceNotes = useMemo(() => (effectiveSpaceId ? (notesBySpace[effectiveSpaceId] ?? []) : []), [effectiveSpaceId, notesBySpace]);

  const playbooksV2Query = useSpacePlaybooksV2Query(effectiveSpaceId, { enabled: daemonReady && Boolean(effectiveSpaceId) });
  const v2Playbooks = playbooksV2Query.data?.playbooks ?? [];

  const [selectedV2Id, setSelectedV2Id] = useState<string | null>(null);
  const [crystallizeOpen, setCrystallizeOpen] = useState(false);
  const [reflecting, setReflecting] = useState(false);
  const [reflectNotice, setReflectNotice] = useState<string | null>(null);
  const [v1Open, setV1Open] = useState<boolean | null>(null);

  const ensureSpaceRef = useRef(onEnsureSpaceLoaded);
  ensureSpaceRef.current = onEnsureSpaceLoaded;

  useEffect(() => {
    if (daemonReady && effectiveSpaceId) void ensureSpaceRef.current?.(effectiveSpaceId);
  }, [daemonReady, effectiveSpaceId]);

  useEffect(() => {
    setSelectedV2Id(null);
    setReflectNotice(null);
  }, [effectiveSpaceId]);

  const activeV2 = useMemo(() => {
    if (selectedV2Id) {
      const found = v2Playbooks.find((p) => p.id === selectedV2Id);
      if (found) return found;
    }
    return v2Playbooks[0] ?? null;
  }, [selectedV2Id, v2Playbooks]);

  const detailQuery = usePlaybookV2DetailQuery(effectiveSpaceId, activeV2?.id ?? null, {
    enabled: daemonReady && Boolean(effectiveSpaceId && activeV2?.id),
  });
  const runsQuery = usePlaybookV2RunsQuery(effectiveSpaceId, activeV2?.id ?? null, {
    enabled: daemonReady && Boolean(effectiveSpaceId && activeV2?.id),
    limit: 30,
  });

  const showV1Section = v1Open ?? (!playbooksV2Query.isPending && v2Playbooks.length === 0);
  const playbooksV1Query = usePlaybooksQuery({ enabled: daemonReady && showV1Section });
  const templatesQuery = useRecipeTemplatesQuery({ enabled: daemonReady && showV1Section });

  const resolvedPlaybook = detailQuery.data?.playbook ?? activeV2;
  const resolvedRuns = runsQuery.data ?? detailQuery.data?.runs ?? [];
  const resolvedProposals = detailQuery.data?.proposals ?? [];

  const handleSelectV2 = (pb: PlaybookDefinitionV2) => {
    setSelectedV2Id(pb.id);
    setReflectNotice(null);
  };

  const handleReflect = async () => {
    if (!effectiveSpaceId || !resolvedPlaybook || reflecting) return;
    setReflecting(true); setReflectNotice(null);
    try {
      const res = await reflectPlaybookV2(effectiveSpaceId, resolvedPlaybook.id, {});
      await queryClient.invalidateQueries({ queryKey: queryKeys.playbookV2Detail(effectiveSpaceId, resolvedPlaybook.id) });
      if (res.proposal) {
        onNotify(`已生成 v${res.proposal.baseVersion + 1} 反思优化提案，请确认差异`);
      } else {
        setReflectNotice("近期运行记录稳定，暂未发现需要演进的摩擦项。");
        onNotify("近期运行记录稳定，暂未生成新的演进提案");
      }
    } catch (err) {
      onNotify(`发起反思优化失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setReflecting(false);
    }
  };

  const handleReloadLatest = async () => {
    if (!effectiveSpaceId) return;
    await queryClient.invalidateQueries({ queryKey: queryKeys.playbooksV2(effectiveSpaceId) });
    await queryClient.invalidateQueries({ queryKey: ["playbookV2Detail", effectiveSpaceId] });
    const latestList = await playbooksV2Query.refetch();
    const list = latestList.data?.playbooks ?? [];
    if (resolvedPlaybook) {
      const newestSameSlug = list.find((p) => p.slug === resolvedPlaybook.slug);
      if (newestSameSlug) setSelectedV2Id(newestSameSlug.id);
    }
    await detailQuery.refetch();
  };

  const spaceSelectId = `${uid}-space-select`;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-page">
      <div className="anim-fade-up mx-auto w-full max-w-[960px] space-y-6 px-5 pt-7 pb-20 md:px-8 md:pt-10">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <SilanUiIcon name="playbook" size={22} active className="text-accent" />
              <h1 className="font-display text-display font-title leading-display tracking-display text-ink md:text-display-lg">流程</h1>
            </div>
            <p className="mt-1.5 text-ui text-ink-3">把常用的核对、复算与整理沉淀为可演进流程；每次运行保留验收证据，并持续减少手工介入。</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {spaces.length > 0 && (
              <div className="flex items-center gap-2">
                <label htmlFor={spaceSelectId} className="text-meta text-ink-3">目标空间</label>
                <select id={spaceSelectId} value={effectiveSpaceId ?? ""} onChange={(e) => setPickedSpaceId(e.target.value || null)} className="h-7.5 rounded-control border border-line bg-surface px-2.5 text-meta text-ink outline-none focus:border-line-strong">
                  {spaces.map((sp) => <option key={sp.id} value={sp.id}>{sp.name}</option>)}
                </select>
                {effectiveSpaceId && onSelectSpace && <Button size="xs" variant="quiet" onClick={() => onSelectSpace(effectiveSpaceId)}>进入空间</Button>}
              </div>
            )}
            <Button size="sm" variant="secondary" disabled={!effectiveSpaceId || !resolvedPlaybook || reflecting} onClick={() => void handleReflect()}>
              {reflecting ? "处理中…" : "发起反思优化"}
            </Button>
            <Button size="sm" variant="primary" disabled={!effectiveSpaceId} onClick={() => setCrystallizeOpen(true)}>
              <Plus size={12} /><span>新建 / 沉淀为流程</span>
            </Button>
          </div>
        </header>

        <section aria-label="可复用 V2 流程列表" className="space-y-3">
          {!daemonReady ? (
            <div className="rounded-card border border-line-soft bg-canvas px-4 py-5 text-ui text-ink-3">等待本地服务就绪后加载流程目录…</div>
          ) : playbooksV2Query.isPending ? (
            <div className="rounded-card border border-line-soft bg-canvas px-4 py-5 text-ui text-ink-3">正在读取空间流程…</div>
          ) : playbooksV2Query.isError ? (
            <div className="flex items-center justify-between gap-2 rounded-card border border-line-danger bg-red-tint px-4 py-3 text-meta text-red">
              <span>无法读取 V2 流程：{playbooksV2Query.error instanceof Error ? playbooksV2Query.error.message : "连接异常"}</span>
              <Button size="xs" variant="quiet" onClick={() => void playbooksV2Query.refetch()}><ArrowClockwise size={12} />重试</Button>
            </div>
          ) : v2Playbooks.length === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-line-soft bg-canvas px-4 py-5">
              <div className="space-y-1">
                <div className="text-ui font-medium text-ink">当前空间尚未创建 V2 可演进流程</div>
                <p className="text-meta text-ink-3">你可以点击右上角「新建 / 沉淀为流程」，或在下方将内置 V1 流程一键升格为 V2。</p>
              </div>
              <Button size="sm" variant="secondary" disabled={!effectiveSpaceId} onClick={() => setCrystallizeOpen(true)}>新建 / 沉淀为流程</Button>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {v2Playbooks.map((pb) => {
                const selected = pb.id === resolvedPlaybook?.id;
                const runCount = selected ? resolvedRuns.length : null;
                return (
                  <div
                    key={pb.id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={selected}
                    onClick={() => handleSelectV2(pb)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        handleSelectV2(pb);
                      }
                    }}
                    className={cn(
                      "cursor-pointer rounded-card border p-3.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring-accent",
                      selected ? "border-line-accent bg-accent-tint" : "border-line bg-surface hover:bg-hover",
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="truncate text-ui font-medium text-ink">{pb.name}</span>
                      <Badge tone="accent" mono>V2 · v{pb.version}</Badge>
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-meta text-ink-3">{pb.description}</p>
                    <div className="mt-3 flex items-center justify-between text-micro text-ink-4">
                      <span>{pb.steps.length} 个步骤 · {pb.acceptancePredicates.length} 项验收</span>
                      <span>{runCount !== null ? `${runCount} 次运行` : pb.slug}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {effectiveSpaceId && resolvedPlaybook && (
          <div className="space-y-4">
            <PlaybookV2ReflectCard
              key={resolvedPlaybook.id}
              spaceId={effectiveSpaceId}
              playbook={resolvedPlaybook}
              proposals={resolvedProposals}
              reflectNotice={reflectNotice}
              onPublished={(nextPb) => { setSelectedV2Id(nextPb.id); setReflectNotice(null); }}
              onReloadLatest={handleReloadLatest}
              onNotify={onNotify}
            />
            <PlaybookV2Runner
              spaceId={effectiveSpaceId}
              playbook={resolvedPlaybook}
              runs={resolvedRuns}
              spaceNotes={spaceNotes}
              onNotify={onNotify}
            />
          </div>
        )}

        <section aria-label="内置 V1 流程与空间起步模板" className="border-t border-line-soft pt-5">
          <button
            type="button"
            aria-expanded={showV1Section}
            onClick={() => setV1Open(!showV1Section)}
            className="flex w-full items-center justify-between gap-2 rounded-control px-1 py-1.5 text-left text-meta font-medium text-ink-3 transition-colors hover:bg-hover hover:text-ink"
          >
            <span className="flex items-center gap-1.5">
              {showV1Section ? <CaretDown size={13} /> : <CaretRight size={13} />}
              <span>内置 V1 流程、空间验收配方与起步模板</span>
            </span>
            <span className="text-micro text-ink-4">{showV1Section ? "收起" : "展开"}</span>
          </button>
          {showV1Section && (
            <div className="mt-4">
              <PlaybookV1DeepReadCard
                daemonReady={daemonReady}
                effectiveSpaceId={effectiveSpaceId}
                effectiveSpace={effectiveSpace}
                spaceNotes={spaceNotes}
                playbooks={playbooksV1Query.data ?? []}
                playbooksPending={playbooksV1Query.isPending}
                playbooksError={playbooksV1Query.error}
                onRetryPlaybooks={() => void playbooksV1Query.refetch()}
                templates={templatesQuery.data ?? []}
                templatesPending={templatesQuery.isPending}
                templatesError={templatesQuery.error}
                onRetryTemplates={() => void templatesQuery.refetch()}
                isDeepReadRecalcPlaybook={isDeepReadRecalcPlaybook}
                summarizeDeepReadResult={summarizeDeepReadResult}
                onUpcasted={(pb) => { setSelectedV2Id(pb.id); setV1Open(false); }}
                onNotify={onNotify}
              />
            </div>
          )}
        </section>
      </div>

      <PlaybookV2CrystallizeModal
        open={crystallizeOpen}
        spaceId={effectiveSpaceId}
        onClose={() => setCrystallizeOpen(false)}
        onCreated={(pb) => { setSelectedV2Id(pb.id); setReflectNotice(null); }}
        onNotify={onNotify}
      />
    </div>
  );
}
