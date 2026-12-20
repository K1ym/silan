import { useEffect, useMemo, useRef, useState } from "react";
import { Play, Plus, Stop, X } from "@/ui/icons";
import { cancelCollaboration, createCollaboration, getCollaboration, resumeCollaboration, runCollaboration } from "@/api/executionApi";
import { SilanApiError } from "@/api/silanTransport";
import { useCollaborationsQuery } from "@/hooks/useV04DomainQueries";
import type { CollaborationPosition, CollaborationRound, CollaborationRun, CollaborationRunStatus, CollaborationSummary } from "@/lib/v04Contracts";
import type { BotRecord } from "@/types/domain";
import { AgentTotem } from "@/ui/AgentTotem";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { cn } from "@/lib/cn";

export function isHeterogeneousModelRequiredError(err: unknown): boolean {
  return (err instanceof SilanApiError && err.code === "HeterogeneousModelRequired")
    || (err instanceof Error && err.message.includes("HeterogeneousModelRequired"));
}

const POSITION_LABEL: Record<CollaborationPosition, { label: string; tone: "neutral" | "accent" | "green" | "amber" }> = {
  propose: { label: "提议", tone: "accent" }, verify: { label: "核验", tone: "green" },
  challenge: { label: "质疑", tone: "amber" }, refine: { label: "完善", tone: "neutral" }, synthesize: { label: "综合", tone: "accent" },
};

const RUN_STATUS_COPY: Record<CollaborationRunStatus, { label: string; tone: "neutral" | "accent" | "green" | "amber" | "red" }> = {
  planned: { label: "待启动", tone: "neutral" }, running: { label: "协作进行中", tone: "accent" },
  paused_recoverable: { label: "已暂停可续跑", tone: "amber" }, converged: { label: "已收敛共识", tone: "green" },
  stalled_no_new_evidence: { label: "无新增证据已停", tone: "amber" }, budget_exhausted: { label: "已达预算上限", tone: "amber" },
  revoked_by_epoch: { label: "权限变更已中止", tone: "red" }, cancelled: { label: "已取消", tone: "neutral" }, failed: { label: "执行失败", tone: "red" },
};

export function CollaborationPanel({ spaceId, bots = [], onNotify }: { spaceId: string | null; bots?: BotRecord[]; onNotify: (msg: string) => void }) {
  const collabQuery = useCollaborationsQuery(spaceId, { enabled: Boolean(spaceId) });
  const list = collabQuery.data ?? [];
  const collaborators = useMemo(
    () => bots.filter((b) => !b.isMainBrain && b.lifecycleState !== "archived" && Boolean(spaceId && b.activeSpaceIds.includes(spaceId))),
    [bots, spaceId],
  );

  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const effectiveRunId = selectedRunId && list.some((i) => i.run.id === selectedRunId) ? selectedRunId : (list[0]?.run.id ?? null);
  const [detail, setDetail] = useState<{ run: CollaborationRun; rounds: CollaborationRound[]; summary: CollaborationSummary } | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [goalInput, setGoalInput] = useState(""); const [pickedIds, setPickedIds] = useState<string[]>([]);
  const [allowHomogeneous, setAllowHomogeneous] = useState(false); const [needsHomogeneousConfirm, setNeedsHomogeneousConfirm] = useState(false);
  const [streaming, setStreaming] = useState(false); const [liveStatus, setLiveStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false); const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => { abortRef.current?.abort(); }, []);
  useEffect(() => { setPickedIds([]); setAllowHomogeneous(false); setNeedsHomogeneousConfirm(false); }, [spaceId]);

  useEffect(() => {
    if (!effectiveRunId) { setDetail(null); return; }
    let cancelled = false;
    setLoadingDetail(true);
    void getCollaboration(effectiveRunId)
      .then((res) => { if (!cancelled) setDetail({ run: res.run, rounds: res.rounds, summary: res.summary }); })
      .catch(() => { if (!cancelled) setDetail(null); })
      .finally(() => { if (!cancelled) setLoadingDetail(false); });
    return () => { cancelled = true; };
  }, [effectiveRunId]);

  const toggleParticipant = (id: string) => { setNeedsHomogeneousConfirm(false); setPickedIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id])); };

  const handleCreate = async (overrideHomogeneous = allowHomogeneous) => {
    if (!spaceId || !goalInput.trim() || busy) return;
    const validPicked = pickedIds.filter((id) => collaborators.some((b) => b.id === id));
    const chosen = validPicked.length > 0 ? validPicked : collaborators.slice(0, 2).map((b) => b.id);
    if (chosen.length < 2) return onNotify("多协作者回合至少需要 2 位已挂载到当前空间的协作者");
    setBusy(true);
    try {
      const res = await createCollaboration(spaceId, {
        goal: goalInput.trim(),
        participants: chosen.slice(0, 8).map((botId) => {
          const b = collaborators.find((x) => x.id === botId);
          return { botId, roleLabel: (b?.specialty || b?.name || "").trim().slice(0, 120) || undefined };
        }),
        maxRounds: 4,
        ...(overrideHomogeneous ? { allowHomogeneousOverride: true } : {}),
      });
      setGoalInput(""); setPickedIds([]); setAllowHomogeneous(false); setNeedsHomogeneousConfirm(false); setCreateOpen(false); setSelectedRunId(res.run.id);
      setDetail({ run: res.run, rounds: res.round ? [res.round] : [], summary: res.summary });
      await collabQuery.refetch();
      onNotify("已发起多协作者回合");
    } catch (err) {
      if (isHeterogeneousModelRequiredError(err)) {
        setNeedsHomogeneousConfirm(true);
        onNotify("所选协作者当前共用同一模型，请确认允许同模型参与后再重试");
      } else {
        onNotify(`发起协作失败：${err instanceof Error ? err.message : "未知错误"}`);
      }
    } finally { setBusy(false); }
  };

  const handleRunStream = async (runId: string) => {
    if (streaming) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setStreaming(true); setLiveStatus("正在连接协作执行流…");
    try {
      await runCollaboration(runId, (ev) => {
        if (ev.type === "meta") setLiveStatus("协作者已就绪，开始分轮论证…");
        else if (ev.type === "executor") {
          const d = ev.data as { detail?: string; state?: string; toolName?: string; type?: string };
          const phaseText = d.detail?.trim() || (d.toolName ? `调用 ${d.toolName}` : d.state === "working" ? "正在核验与整理证据" : "正在推进协作回合");
          setLiveStatus(phaseText);
        } else if (ev.type === "round") {
          const d = ev.data as { round?: CollaborationRound; run?: CollaborationRun; summary?: CollaborationSummary };
          if (d.round) {
            setDetail((cur) => {
              if (!cur) return cur;
              const nextRounds = cur.rounds.some((r) => r.id === d.round!.id) ? cur.rounds : [...cur.rounds, d.round!];
              const nextRun = d.run ?? { ...cur.run, currentRound: Math.max(cur.run.currentRound, d.round!.roundIndex), spentUsd: cur.run.spentUsd + (d.round!.costUsd ?? 0) };
              return { run: nextRun, rounds: nextRounds, summary: d.summary ?? { ...cur.summary, currentRound: nextRun.currentRound, spentUsd: nextRun.spentUsd } };
            });
          }
        } else if (ev.type === "done") {
          const d = ev.data as { run?: CollaborationRun; summary?: CollaborationSummary };
          if (d.run && d.summary) setDetail((cur) => (cur ? { ...cur, run: d.run!, summary: d.summary! } : cur));
          setLiveStatus(null);
        }
      }, { signal: ctrl.signal });
      const refreshed = await getCollaboration(runId);
      setDetail({ run: refreshed.run, rounds: refreshed.rounds, summary: refreshed.summary });
      await collabQuery.refetch();
    } catch (err) {
      if (!ctrl.signal.aborted) onNotify(`协作流式运行中断：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setStreaming(false); setLiveStatus(null);
    }
  };

  const handleStateAction = async (runId: string, action: "resume" | "cancel") => {
    if (action === "cancel") abortRef.current?.abort();
    setBusy(true);
    try {
      const res = action === "resume" ? await resumeCollaboration(runId) : await cancelCollaboration(runId);
      setDetail((cur) => (cur ? { ...cur, run: res.run, summary: res.summary } : cur));
      await collabQuery.refetch();
      onNotify(action === "resume" ? "已恢复协作回合" : "已取消本次协作");
    } catch (err) { onNotify(`${action === "resume" ? "恢复" : "取消"}失败：${err instanceof Error ? err.message : "未知错误"}`); }
    finally { setBusy(false); }
  };

  if (!spaceId) return <div className="px-4 py-6 text-meta text-ink-3">进入具体空间后，可组织多位协作者进行有证据约束的回合论证。</div>;

  return (
    <div className="flex flex-col divide-y divide-line-soft">
      <section className="px-4 py-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-meta font-medium text-ink-3">多协作者回合</span>
          <Button size="xs" variant="secondary" onClick={() => setCreateOpen((v) => !v)}><Plus size={12} /><span>{createOpen ? "收起" : "发起协作"}</span></Button>
        </div>
        {createOpen && (
          <div className="mat-card-subtle mt-3 flex flex-col gap-2 rounded-card p-3">
            <Input uiSize="xs" tone="surface" placeholder="输入本次协作讨论目标" value={goalInput} onChange={(e) => setGoalInput(e.target.value)} />
            {collaborators.length >= 2 ? (
              <>
                <div className="flex flex-wrap gap-1.5">
                  {collaborators.map((b) => (
                    <button key={b.id} type="button" onClick={() => toggleParticipant(b.id)} className={cn("inline-flex items-center gap-1.5 rounded-control border px-2 py-1 text-micro transition-colors", pickedIds.includes(b.id) ? "border-line-accent bg-accent-tint text-accent-ink" : "border-line bg-surface text-ink-2 hover:bg-hover")}>
                      <AgentTotem seed={b.id} size={14} /><span>{b.name}</span>
                    </button>
                  ))}
                </div>
                <label className="flex cursor-pointer items-start gap-2 text-micro text-ink-3">
                  <input type="checkbox" className="mt-0.5 accent-accent" checked={allowHomogeneous} onChange={(e) => { setAllowHomogeneous(e.target.checked); if (e.target.checked) setNeedsHomogeneousConfirm(false); }} />
                  <span>允许相同模型的协作者参与（默认要求不同模型交叉核验）</span>
                </label>
                {needsHomogeneousConfirm && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-l-2 border-amber bg-canvas px-2.5 py-2 text-micro text-amber">
                    <span>所选协作者当前共用同一模型，确认后可继续发起。</span>
                    <Button size="xs" variant="secondary" disabled={busy} onClick={() => { setAllowHomogeneous(true); setNeedsHomogeneousConfirm(false); void handleCreate(true); }}>确认同模型参与并重试</Button>
                  </div>
                )}
              </>
            ) : (
              <p className="text-micro text-ink-3">当前空间已挂载的协作者不足 2 位（需至少 2 位），请先在侧栏「协作者」页挂载至本空间。</p>
            )}
            <div className="flex justify-end gap-1.5">
              <Button size="xs" variant="quiet" onClick={() => { setCreateOpen(false); setAllowHomogeneous(false); setNeedsHomogeneousConfirm(false); }}>取消</Button>
              <Button size="xs" variant="primary" disabled={!goalInput.trim() || collaborators.length < 2 || (pickedIds.length > 0 && pickedIds.length < 2) || busy} onClick={() => void handleCreate()}>发起回合</Button>
            </div>
          </div>
        )}
        {list.length > 1 && (
          <div className="mt-2.5 flex items-center gap-1 overflow-x-auto [scrollbar-width:none]">
            {list.map((item) => (
              <button key={item.run.id} type="button" onClick={() => setSelectedRunId(item.run.id)} className={cn("h-6.5 max-w-[170px] shrink-0 truncate rounded-control px-2 text-meta transition-colors", item.run.id === effectiveRunId ? "bg-hover-2 font-medium text-ink" : "text-ink-3 hover:bg-hover")}>{item.run.goal}</button>
            ))}
          </div>
        )}
      </section>
      <section className="px-4 py-3.5">
        {collabQuery.isPending || (loadingDetail && !detail) ? <p className="text-meta text-ink-3">正在加载协作者回合…</p>
          : !detail ? <p className="text-meta text-ink-3">当前空间尚无多协作者回合记录。</p>
          : (
          <div className="flex flex-col gap-3">
            <div>
              <div className="text-ui font-medium text-ink">{detail.run.goal}</div>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-micro text-ink-3">
                <Badge tone={RUN_STATUS_COPY[detail.run.status].tone}>{RUN_STATUS_COPY[detail.run.status].label}</Badge>
                <span>第 {detail.summary.currentRound} / {detail.summary.maxRounds} 轮</span>
                <span>已采纳证据 {detail.summary.acceptedEvidenceCount} 条</span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {!streaming && (detail.run.status === "planned" || detail.run.status === "running") && <Button size="xs" variant="primary" disabled={busy} onClick={() => void handleRunStream(detail.run.id)}><Play size={11.5} />运行协作</Button>}
              {streaming && <Button size="xs" variant="secondary" onClick={() => abortRef.current?.abort()}><Stop size={11.5} />停止流式</Button>}
              {detail.run.status === "paused_recoverable" && <Button size="xs" variant="primary" disabled={busy} onClick={() => void handleStateAction(detail.run.id, "resume")}>继续协作</Button>}
              {(detail.run.status === "planned" || detail.run.status === "running" || detail.run.status === "paused_recoverable") && <Button size="xs" variant="quiet" disabled={busy} onClick={() => void handleStateAction(detail.run.id, "cancel")}><X size={11.5} />取消</Button>}
            </div>
            {liveStatus && <div className="flex items-center gap-2 rounded-row bg-accent-tint px-2.5 py-1.5 text-meta text-accent-ink"><span aria-hidden className="size-1.5 rounded-full bg-accent" /><span>{liveStatus}</span></div>}
            {detail.summary.consensusSummary && <div className="border-l-2 border-green bg-canvas px-2.5 py-2 text-meta text-ink-2"><div className="text-micro font-medium text-green">共识摘要</div><p className="mt-0.5 break-words">{detail.summary.consensusSummary}</p></div>}
            {detail.summary.openDisagreements.length > 0 && (
              <div className="border-l-2 border-amber bg-canvas px-2.5 py-2 text-meta text-ink-2">
                <div className="text-micro font-medium text-amber">未决分歧 ({detail.summary.openDisagreements.length})</div>
                {detail.summary.openDisagreements.map((d, idx) => <div key={`${d.topic}-${idx}`} className="mt-1 text-micro text-ink-3"><span className="text-ink-2">{d.topic}：</span>{d.positions.join(" / ")}</div>)}
              </div>
            )}
            <div className="flex flex-col gap-2.5">
              {detail.rounds.map((round) => {
                const pos = POSITION_LABEL[round.position];
                return (
                  <article key={round.id} className="mat-card-subtle rounded-card p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2"><AgentTotem seed={round.botId} size={24} /><div className="min-w-0"><div className="truncate text-ui font-medium text-ink">{round.speaker.botName || round.botId}</div><div className="text-micro text-ink-4">第 {round.roundIndex} 轮</div></div></div>
                      <div className="flex shrink-0 items-center gap-1.5"><Badge tone={pos.tone}>{pos.label}</Badge>{round.evidenceAccepted && <Badge tone="green">证据 {round.evidenceBundle.length}</Badge>}</div>
                    </div>
                    <p className="mt-2 break-words text-meta leading-relaxed text-ink-2">{round.summary}</p>
                  </article>
                );
              })}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
