import { useState } from "react";
import { Eye, EyeSlash, Play, Plus, Trash } from "@/ui/icons";
import { createIsolatedRun, executeIsolatedRun, getIsolatedRun, revealIsolatedRun, shredIsolatedRun } from "@/api/executionApi";
import { useIsolatedRunsQuery } from "@/hooks/useV04DomainQueries";
import type { IsolatedRunManifest, IsolatedRunOutput, IsolatedRunStatus } from "@/lib/v04Contracts";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";

const STATUS_COPY: Record<IsolatedRunStatus, { label: string; tone: "neutral" | "accent" | "green" | "amber" }> = {
  created: { label: "待盲审", tone: "neutral" },
  running: { label: "盲审中", tone: "accent" },
  executed: { label: "已封存结果", tone: "amber" },
  revealed: { label: "已揭盲对照", tone: "green" },
  shred_pending: { label: "待销毁", tone: "amber" },
  shredded: { label: "已销毁", tone: "neutral" },
};

export function CleanRoomPanel({ spaceId, onNotify }: { spaceId: string | null; onNotify: (msg: string) => void }) {
  const runsQuery = useIsolatedRunsQuery({ enabled: true, spaceId });
  const runs = runsQuery.data ?? [];

  const [createOpen, setCreateOpen] = useState(false);
  const [subjectLabel, setSubjectLabel] = useState("");
  const [instruction, setInstruction] = useState("");
  const [artifactSnippet, setArtifactSnippet] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmShredId, setConfirmShredId] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, { output: IsolatedRunOutput | null; manifest?: IsolatedRunManifest }>>({});

  const withBusy = async (id: string, fn: () => Promise<void>, errPrefix: string) => {
    setBusyId(id);
    try {
      await fn();
    } catch (err) {
      onNotify(`${errPrefix}：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleCreate = () => {
    if (!instruction.trim() || !artifactSnippet.trim() || busyId) return;
    void withBusy("create", async () => {
      const res = await createIsolatedRun({
        spaceId: spaceId ?? undefined,
        subjectLabel: subjectLabel.trim() || "盲审样本",
        instruction: instruction.trim(),
        artifacts: [{ label: subjectLabel.trim() || "待审片段", content: artifactSnippet.trim() }],
        mask: { maskPaths: true, maskIdentityHeaders: true, sealBeforeReveal: true },
      });
      setSubjectLabel(""); setInstruction(""); setArtifactSnippet(""); setCreateOpen(false);
      await runsQuery.refetch();
      onNotify(`已创建洁净室盲审任务（${res.run.id.slice(0, 8)}）`);
    }, "创建盲审失败");
  };

  const handleExecute = (runId: string) =>
    void withBusy(runId, async () => {
      const res = await executeIsolatedRun(runId, {});
      setDetails((cur) => ({ ...cur, [runId]: { output: res.output, manifest: res.manifest } }));
      await runsQuery.refetch();
      onNotify("已完成隔离盲审，结果已先封存");
    }, "执行盲审失败");

  const handleReveal = (runId: string) =>
    void withBusy(runId, async () => {
      const res = await revealIsolatedRun(runId);
      setDetails((cur) => ({ ...cur, [runId]: { output: res.output, manifest: res.manifest } }));
      await runsQuery.refetch();
      onNotify("已揭盲并呈现原始标识对照");
    }, "揭盲失败");

  const handleLoadOutput = (runId: string) =>
    void withBusy(runId, async () => {
      const res = await getIsolatedRun(runId);
      setDetails((cur) => ({ ...cur, [runId]: { ...cur[runId], output: res.output } }));
    }, "读取盲审结果失败");

  const handleShred = (runId: string) =>
    void withBusy(runId, async () => {
      await shredIsolatedRun(runId);
      setConfirmShredId(null);
      setDetails((cur) => { const next = { ...cur }; delete next[runId]; return next; });
      await runsQuery.refetch();
      onNotify("已销毁该隔离盲审记录，未写入长期记忆");
    }, "销毁记录失败");

  return (
    <div className="flex flex-col divide-y divide-line-soft">
      <section className="px-4 py-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-meta font-medium text-ink-3"><EyeSlash size={13.5} /><span>洁净室盲审</span></span>
          <Button size="xs" variant="secondary" onClick={() => setCreateOpen((v) => !v)}>
            <Plus size={12} /><span>{createOpen ? "收起" : "新建盲审"}</span>
          </Button>
        </div>
        <p className="mt-1.5 text-meta text-ink-3">在剥离姓名、路径与历史偏见的隔离环境中复核材料，先封存结论再按需揭盲或销毁。</p>

        {createOpen && (
          <div className="mat-card-subtle mt-3 flex flex-col gap-2 rounded-card p-3">
            <Input uiSize="xs" tone="surface" placeholder="样本标识（揭盲前对外隐藏，例如：方案 B 初稿）" value={subjectLabel} onChange={(e) => setSubjectLabel(e.target.value)} />
            <Input uiSize="xs" tone="surface" placeholder="盲审要求（例如：核对逻辑漏洞与未注明的前提）" value={instruction} onChange={(e) => setInstruction(e.target.value)} />
            <textarea rows={3} value={artifactSnippet} onChange={(e) => setArtifactSnippet(e.target.value)} placeholder="粘贴需要盲审的草稿或内容片段" className="w-full rounded-control border border-line bg-surface px-2.5 py-2 text-meta text-ink placeholder:text-ink-3 outline-none focus:border-line-strong" />
            <div className="flex items-center justify-end gap-1.5">
              <Button size="xs" variant="quiet" onClick={() => setCreateOpen(false)}>取消</Button>
              <Button size="xs" variant="primary" disabled={!instruction.trim() || !artifactSnippet.trim() || busyId === "create"} onClick={handleCreate}>
                {busyId === "create" ? "创建中…" : "创建隔离任务"}
              </Button>
            </div>
          </div>
        )}
      </section>

      <section className="px-4 py-3.5">
        {runsQuery.isPending ? (
          <p className="text-meta text-ink-3">正在加载隔离盲审记录…</p>
        ) : runsQuery.isError ? (
          <p className="text-meta text-red">读取盲审记录失败。</p>
        ) : runs.length === 0 ? (
          <p className="text-meta text-ink-3">当前暂无隔离盲审任务。</p>
        ) : (
          <div className="divide-y divide-line-soft">
            {runs.map((run) => {
              const st = STATUS_COPY[run.status];
              const detail = details[run.id];
              const isBusy = busyId === run.id;
              const confirming = confirmShredId === run.id;
              return (
                <div key={run.id} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Badge tone={st.tone}>{st.label}</Badge>
                      <span className="truncate font-mono text-micro text-ink-4">{run.recipeTag || `隔离样本 ${run.id.slice(0, 6)}`}</span>
                    </div>
                    {run.inputShredded && <span className="text-micro text-ink-4">原输入已销毁</span>}
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {run.status === "created" && (
                      <Button size="xs" variant="primary" disabled={isBusy} onClick={() => handleExecute(run.id)}>
                        <Play size={11.5} /><span>{isBusy ? "盲审中…" : "执行盲审"}</span>
                      </Button>
                    )}
                    {run.status === "executed" && (
                      <Button size="xs" variant="secondary" disabled={isBusy} onClick={() => handleReveal(run.id)}>
                        <Eye size={11.5} /><span>{isBusy ? "揭盲中…" : "揭盲对照"}</span>
                      </Button>
                    )}
                    {run.status === "revealed" && !detail && (
                      <Button size="xs" variant="secondary" disabled={isBusy} onClick={() => handleLoadOutput(run.id)}>查看结论</Button>
                    )}
                    {run.status !== "shredded" && !confirming && (
                      <Button size="xs" variant="quiet" disabled={isBusy} onClick={() => setConfirmShredId(run.id)}>
                        <Trash size={11.5} /><span>销毁隔离记录</span>
                      </Button>
                    )}
                    {confirming && (
                      <div className="flex items-center gap-1.5">
                        <Button size="xs" variant="danger" disabled={isBusy} onClick={() => handleShred(run.id)}>{isBusy ? "销毁中…" : "确认永久销毁"}</Button>
                        <Button size="xs" variant="quiet" onClick={() => setConfirmShredId(null)}>取消</Button>
                      </div>
                    )}
                  </div>

                  {detail?.output && (
                    <div className="mat-card-subtle mt-2.5 rounded-card p-2.5 text-meta">
                      <div className="font-medium text-ink">盲审摘要{detail.output.verdict ? ` · ${detail.output.verdict}` : ""}</div>
                      <p className="mt-1 break-words text-ink-2">{detail.output.summary || detail.output.content}</p>
                      {detail.output.items.length > 0 && (
                        <ul className="mt-1.5 flex flex-col gap-1 border-t border-line-soft pt-1.5 text-micro text-ink-3">
                          {detail.output.items.map((it, idx) => (
                            <li key={`${it.label}-${idx}`}><span className="text-ink-2">{it.label}：</span>{it.detail}</li>
                          ))}
                        </ul>
                      )}
                      {detail.manifest && (
                        <div className="mt-1.5 border-t border-line-soft pt-1.5 text-micro text-ink-4">
                          揭盲对应：{detail.manifest.subjectLabel ?? "未命名样本"}
                          {detail.manifest.artifacts.length > 0 && `（${detail.manifest.artifacts.map((a) => a.originalLabel || a.originalPath || a.slot).join("、")}）`}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
