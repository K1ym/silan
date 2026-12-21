import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowClockwise, CheckCircle, Warning } from "@/ui/icons";
import { isPlaybookVersionConflictError, resolvePlaybookV2Proposal } from "@/api/playbooksV2Api";
import { queryKeys } from "@/lib/queryKeys";
import type { PlaybookAcceptancePredicate, PlaybookDefinitionV2, PlaybookEvolutionProposal, PlaybookPatchOp, PlaybookStepV2 } from "@/lib/v05Contracts";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";

export interface PlaybookV2ReflectCardProps {
  spaceId: string; playbook: PlaybookDefinitionV2; proposals: readonly PlaybookEvolutionProposal[];
  reflectNotice?: string | null; initialConflictMessage?: string | null;
  onPublished: (nextPlaybook: PlaybookDefinitionV2) => void;
  onReloadLatest: () => Promise<void>; onNotify: (msg: string) => void;
}

const HINT_LABELS: Record<string, string> = {
  prefer_deterministic_precheck: "在成稿前优先执行确定性预检，减少返工",
  cache_intermediate_bundle: "输入未变时复用已核验的中间提取结果",
  split_heavy_verification: "将复杂多源核验拆分为独立的确定性检查",
  tighten_input_validation: "执行前先收紧必填输入项校验",
  reuse_prior_verified_step: "换路后复用此前已通过核验的步骤产出",
};
const PREDICATE_LABELS: Record<PlaybookAcceptancePredicate["kind"], string> = {
  deterministic_assertion: "确定性断言", sandbox_recipe: "沙箱配方",
  isolated_rubric_review: "洁净室盲审", human_signoff: "人工签收",
};
const BINDING_LABELS: Record<string, string> = {
  deterministic: "确定性执行", s2: "S2 执行核", claude: "Claude", codex: "Codex", pi: "Pi", antigravity: "Antigravity",
};
const FALLBACK_OP_LABELS: Record<string, string> = {
  add_step: "新增步骤", update_step: "更新步骤", remove_step: "移除步骤",
  remove_predicate: "移除验收契约", update_input: "调整结构化输入", set_description: "更新流程说明",
};

export function formatPlaybookPatchOp(
  op: PlaybookPatchOp | Record<string, unknown>,
  steps: readonly PlaybookStepV2[] = [],
): { title: string; tag: string; detail: string } {
  const kind = String((op as { op?: unknown }).op ?? "");
  if (kind === "add_replan_hint") {
    const t = op as Extract<PlaybookPatchOp, { op: "add_replan_hint" }>;
    return {
      title: `补充步骤 ${t.stepIndex + 1} 换路提示`,
      tag: "步骤结构优化",
      detail: `+ 为「${steps[t.stepIndex]?.title ?? `步骤 ${t.stepIndex + 1}`}」添加：${HINT_LABELS[t.hintCode] ?? t.hintCode}`,
    };
  }
  if (kind === "tighten_executor_binding") {
    const t = op as Extract<PlaybookPatchOp, { op: "tighten_executor_binding" }>;
    return {
      title: `收紧步骤 ${t.stepIndex + 1} 执行方式`,
      tag: "减少人工介入",
      detail: `+ 将「${steps[t.stepIndex]?.title ?? `步骤 ${t.stepIndex + 1}`}」执行方式收紧为「${BINDING_LABELS[t.binding] ?? t.binding}」`,
    };
  }
  if (kind === "add_acceptance_predicate") {
    const t = op as Extract<PlaybookPatchOp, { op: "add_acceptance_predicate" }>;
    return {
      title: "补充验收契约",
      tag: PREDICATE_LABELS[t.predicate.kind] ?? "验收契约",
      detail: `+ 新增「${t.predicate.label}」（${PREDICATE_LABELS[t.predicate.kind] ?? t.predicate.kind}）`,
    };
  }
  return { title: FALLBACK_OP_LABELS[kind] ?? "结构调整", tag: "流程优化", detail: `+ 应用「${FALLBACK_OP_LABELS[kind] ?? kind}」变更` };
}

export function PlaybookV2ReflectCard({
  spaceId, playbook, proposals, reflectNotice, initialConflictMessage = null, onPublished, onReloadLatest, onNotify,
}: PlaybookV2ReflectCardProps) {
  const queryClient = useQueryClient();
  const [busyDecision, setBusyDecision] = useState<"approve" | "reject" | null>(null);
  const [conflictMsg, setConflictMsg] = useState<string | null>(initialConflictMessage);
  const [reloading, setReloading] = useState(false);

  useEffect(() => {
    setConflictMsg(initialConflictMessage);
  }, [playbook.id, playbook.version, initialConflictMessage]);

  const pending = proposals.find((p) => p.status === "pending") ?? null;
  const latestApproved = !pending ? proposals.find((p) => p.status === "approved" && p.publishedVersion === playbook.version) : null;

  if (!pending) {
    if (!reflectNotice && !latestApproved && !conflictMsg) return null;
    return (
      <div className={conflictMsg
        ? "flex flex-wrap items-center justify-between gap-2 rounded-card border border-line-amber bg-amber-tint px-4 py-3 text-meta text-ink"
        : "flex flex-wrap items-center justify-between gap-2 rounded-card border border-line bg-canvas px-4 py-3 text-meta text-ink-2"}
      >
        <div className="flex items-center gap-2">
          {conflictMsg ? <Warning size={14} className="shrink-0 text-amber" /> : <CheckCircle size={14} className="shrink-0 text-green" />}
          <span>{conflictMsg || reflectNotice || `已发布流程新版本 v${playbook.version}，后续运行将默认使用最新结构。`}</span>
        </div>
        {!conflictMsg && latestApproved && <Badge tone="green">已完成</Badge>}
      </div>
    );
  }

  const baseVer = pending.baseVersion;
  const nextVer = baseVer + 1;

  const handleResolve = async (decision: "approve" | "reject") => {
    setBusyDecision(decision); setConflictMsg(null);
    try {
      const res = await resolvePlaybookV2Proposal(spaceId, playbook.id, pending.id, { decision });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.playbooksV2(spaceId) }),
        queryClient.invalidateQueries({ queryKey: ["playbookV2Detail", spaceId] }),
        queryClient.invalidateQueries({ queryKey: ["playbookV2Runs", spaceId] }),
      ]);
      if (decision === "approve" && res.publishedPlaybook) {
        onPublished(res.publishedPlaybook);
        onNotify(`已批准反思优化并发布 v${res.publishedPlaybook.version}`);
      } else {
        onNotify(decision === "approve" ? "已批准反思提案" : "已拒绝本次反思优化提案");
      }
    } catch (err) {
      if (isPlaybookVersionConflictError(err)) {
        setConflictMsg(`你在审核期间，该流程已被更新为更新版本（当前基线 v${baseVer} 已过期）。为避免覆盖已有改动，本次提交未写入。`);
      } else {
        onNotify(`处理反思提案失败：${err instanceof Error ? err.message : "未知错误"}`);
      }
    } finally { setBusyDecision(null); }
  };

  const handleReload = async () => {
    setReloading(true);
    try {
      await onReloadLatest();
      setConflictMsg(null);
      onNotify("已加载流程最新版本，请重新核对差异");
    } finally { setReloading(false); }
  };

  return (
    <section aria-label="反思优化确认差异卡" className="overflow-hidden rounded-card border border-line-strong bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft bg-canvas px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="size-2 rounded-full bg-accent" />
          <span className="text-ui font-medium text-ink">反思优化提案 · 升版至 <span className="font-mono">v{nextVer}</span></span>
          <Badge tone="amber">等待确认</Badge>
        </div>
        <span className="text-micro text-ink-4">基于 {pending.evidenceTelemetryIds.length} 条运行摩擦记录</span>
      </div>
      <div className="space-y-2.5 p-4">
        <p className="text-meta text-ink-2">{pending.rationale}</p>
        <div className="space-y-2">
          {pending.patchOps.map((op, idx) => {
            const view = formatPlaybookPatchOp(op, playbook.steps);
            return (
              <div key={`${op.op}-${idx}`} className="rounded-control border border-line-soft bg-canvas p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-meta font-medium text-ink">{idx + 1}. {view.title}</span>
                  <Badge tone="accent">{view.tag}</Badge>
                </div>
                <p className="mt-1 font-mono text-micro text-green">{view.detail}</p>
              </div>
            );
          })}
        </div>
        {conflictMsg && (
          <div role="alert" className="space-y-2 rounded-control border border-line-amber bg-amber-tint p-3">
            <div className="flex items-start gap-2 text-meta text-ink">
              <Warning size={14} className="mt-0.5 shrink-0 text-amber" />
              <span><strong className="font-medium text-amber">版本冲突：</strong>{conflictMsg}</span>
            </div>
            <Button size="xs" variant="secondary" disabled={reloading} onClick={() => void handleReload()}>
              <ArrowClockwise size={12} /><span>{reloading ? "加载中…" : "加载最新版本并重新比对"}</span>
            </Button>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line-soft bg-canvas px-4 py-2.5">
        <span className="text-micro text-ink-4">采用乐观版本锁（基线 <span className="font-mono">v{baseVer}</span>），仅在你批准后发布新版本。</span>
        <div className="flex items-center gap-2">
          <Button size="xs" variant="quiet" disabled={busyDecision !== null} onClick={() => void handleResolve("reject")}>{busyDecision === "reject" ? "处理中…" : "拒绝"}</Button>
          <Button size="xs" variant="primary" disabled={busyDecision !== null || Boolean(conflictMsg)} onClick={() => void handleResolve("approve")}>{busyDecision === "approve" ? "处理中…" : `批准并发布 v${nextVer}`}</Button>
        </div>
      </div>
    </section>
  );
}
