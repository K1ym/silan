import { useEffect, useId, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Trash, Warning, X } from "@/ui/icons";
import { createPlaybookV2 } from "@/api/playbooksV2Api";
import { queryKeys } from "@/lib/queryKeys";
import type { CreatePlaybookV2Input, PlaybookAcceptancePredicate, PlaybookDefinitionV2, PlaybookInputSlot, PlaybookStepV2 } from "@/lib/v05Contracts";
import { Button } from "@/ui/Button";
import { IconButton } from "@/ui/IconButton";
import { Input } from "@/ui/Input";
import { OverlayModal } from "@/ui/OverlayModal";
import { cn } from "@/lib/cn";

export interface PlaybookV2CrystallizeModalProps {
  open: boolean;
  spaceId: string | null;
  onClose: () => void;
  onCreated: (playbook: PlaybookDefinitionV2) => void;
  onNotify: (msg: string) => void;
}

const INPUT_PRESETS: ReadonlyArray<{ key: string; label: string; slot: PlaybookInputSlot }> = [
  { key: "sources", label: "资料集合", slot: { name: "sources", slotType: "source_bundle", description: "参考资料与动态笔记", required: true } },
  { key: "recalcRules", label: "核对规则表", slot: { name: "recalcRules", slotType: "table_rules", description: "核对与容差规则", required: false } },
  { key: "toleranceAbs", label: "容差阈值", slot: { name: "toleranceAbs", slotType: "number", description: "允许偏差上限", required: false, defaultValue: 0.01 } },
  { key: "archiveMode", label: "归档方式", slot: { name: "archiveMode", slotType: "enum", description: "成果归档方式", required: false, enumValues: ["仅更新动态笔记", "生成独立核对单", "双份同步"], defaultValue: "仅更新动态笔记" } },
  { key: "autoReplan", label: "自动换路开关", slot: { name: "autoReplan", slotType: "boolean", description: "缺失字段时自动换路复核", required: false, defaultValue: true } },
];

const PREDICATE_PRESETS: ReadonlyArray<{ kind: PlaybookAcceptancePredicate["kind"]; label: string; build: () => PlaybookAcceptancePredicate }> = [
  { kind: "deterministic_assertion", label: "确定性断言", build: () => ({ id: "pred_det", kind: "deterministic_assertion", label: "全部步骤核验通过且无漏项", required: true, expression: "all_steps_verified" }) },
  { kind: "sandbox_recipe", label: "沙箱配方", build: () => ({ id: "pred_sandbox", kind: "sandbox_recipe", label: "隔离沙箱确定性复算通过", required: true, recipeName: "default-sandbox-check" }) },
  { kind: "isolated_rubric_review", label: "洁净室盲审", build: () => ({ id: "pred_rubric", kind: "isolated_rubric_review", label: "独立视角核查引用与口径一致", required: true, rubric: "核查关键数据、引用来源与结论一致性", minPassScore: 0.75 }) },
  { kind: "human_signoff", label: "人工签收", build: () => ({ id: "pred_signoff", kind: "human_signoff", label: "关键归档前保留最终人工确认边界", required: true, prompt: "请核对核验摘要无误后点击确认签收" }) },
];

const DEFAULT_STEPS = ["读取并对齐选定资料", "隔离核验与复算关键指标", "整理成果并等待人工签收"];

export function normalizePlaybookSlug(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+|-+$/g, "").slice(0, 72);
  return cleaned || `playbook-${Date.now().toString(36)}`;
}

export function PlaybookV2CrystallizeModal({ open, spaceId, onClose, onCreated, onNotify }: PlaybookV2CrystallizeModalProps) {
  const uid = useId();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const [slotKeys, setSlotKeys] = useState<string[]>(["sources", "recalcRules", "autoReplan"]);
  const [stepTitles, setStepTitles] = useState<string[]>(DEFAULT_STEPS);
  const [predKinds, setPredKinds] = useState<PlaybookAcceptancePredicate["kind"][]>(["deterministic_assertion", "human_signoff"]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(""); setSlug(""); setDescription("");
    setSlotKeys(["sources", "recalcRules", "autoReplan"]);
    setStepTitles(DEFAULT_STEPS);
    setPredKinds(["deterministic_assertion", "human_signoff"]);
    setError(null);
  }, [open]);

  const toggleSlot = (key: string) => setSlotKeys((cur) => (cur.includes(key) ? cur.filter((x) => x !== key) : [...cur, key]));
  const togglePred = (kind: PlaybookAcceptancePredicate["kind"]) =>
    setPredKinds((cur) => (cur.includes(kind) ? cur.filter((x) => x !== kind) : [...cur, kind]));

  const handleSubmit = async () => {
    if (!spaceId) return setError("请先选择一个目标空间");
    const cleanName = name.trim();
    const cleanDesc = description.trim() || `${cleanName}的可复用核验与整理流程`;
    const cleanSteps = stepTitles.map((s) => s.trim()).filter(Boolean);
    if (!cleanName) return setError("请填写流程名称");
    if (cleanSteps.length === 0) return setError("请至少保留一个执行步骤");
    if (predKinds.length === 0) return setError("请至少勾选一项验收契约");

    const inputs = INPUT_PRESETS.filter((p) => slotKeys.includes(p.key)).map((p) => p.slot);
    const steps: PlaybookStepV2[] = cleanSteps.map((title, idx) => ({
      id: `step_${idx + 1}`,
      title,
      description: title,
      actionKind: idx === 0 ? "inspect" : idx === cleanSteps.length - 1 ? "draft" : "verify",
      effectClass: "pure_read",
      executorBinding: idx === 1 ? "deterministic" : "s2",
      botId: null,
      requiredInputs: idx === 0 && inputs[0] ? [inputs[0].name] : [],
      dependsOn: idx > 0 ? [`step_${idx}`] : [],
    }));
    const acceptancePredicates = PREDICATE_PRESETS.filter((p) => predKinds.includes(p.kind)).map((p) => p.build());
    const payload: CreatePlaybookV2Input = {
      slug: normalizePlaybookSlug(slug || cleanName),
      name: cleanName,
      description: cleanDesc,
      status: "published",
      inputs,
      steps,
      acceptancePredicates,
      replanHints: [],
      contributorBotIds: [],
    };

    setSubmitting(true); setError(null);
    try {
      const res = await createPlaybookV2(spaceId, payload);
      await queryClient.invalidateQueries({ queryKey: queryKeys.playbooksV2(spaceId) });
      onCreated(res.playbook);
      onNotify(`已保存可复用 V2 流程「${res.playbook.name}」`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存流程失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <OverlayModal open={open} label="新建或沉淀为 V2 流程" onClose={onClose} maxWidthClass="max-w-[560px]">
      <div className="flex items-center justify-between border-b border-line-soft px-5 py-3.5">
        <h2 className="text-subhead font-medium text-ink">新建 / 沉淀为可复用流程</h2>
        <IconButton size="xs" aria-label="关闭弹窗" onClick={onClose}><X size={14} /></IconButton>
      </div>
      <div className="max-h-[520px] space-y-4 overflow-y-auto px-5 py-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor={`${uid}-name`} className="text-meta font-medium text-ink">流程名称 *</label>
            <Input id={`${uid}-name`} uiSize="sm" tone="surface" placeholder="例如：月度资料核对与复算" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${uid}-slug`} className="text-meta font-medium text-ink">流程标识（选填）</label>
            <Input id={`${uid}-slug`} uiSize="sm" tone="surface" mono placeholder="monthly-check" value={slug} onChange={(e) => setSlug(e.target.value)} />
          </div>
        </div>
        <div className="space-y-1">
          <label htmlFor={`${uid}-desc`} className="text-meta font-medium text-ink">一句话用途</label>
          <Input id={`${uid}-desc`} uiSize="sm" tone="surface" placeholder="说明此流程要核对什么资料、产出什么结果" value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <div className="text-meta font-medium text-ink">结构化输入槽位（领域中性）</div>
          <div className="flex flex-wrap gap-1.5">
            {INPUT_PRESETS.map((p) => (
              <button key={p.key} type="button" onClick={() => toggleSlot(p.key)} className={cn("rounded-control border px-2.5 py-1 text-meta transition-colors", slotKeys.includes(p.key) ? "border-line-accent bg-accent-tint text-accent-ink" : "border-line bg-surface text-ink-2 hover:bg-hover")}>
                {slotKeys.includes(p.key) ? "✓ " : "+ "}{p.label}
              </button>
            ))}
          </div>
        </div>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-meta font-medium text-ink">线性执行步骤</span>
            <Button size="xs" variant="quiet" onClick={() => setStepTitles((cur) => [...cur, ""])}><Plus size={11} />添加步骤</Button>
          </div>
          <div className="space-y-1.5">
            {stepTitles.map((st, idx) => (
              <div key={idx} className="flex items-center gap-1.5">
                <span className="w-5 text-center font-mono text-micro text-ink-4">{idx + 1}</span>
                <Input uiSize="xs" tone="surface" aria-label={`步骤 ${idx + 1}`} placeholder="输入步骤目标" value={st} onChange={(e) => setStepTitles((cur) => cur.map((v, i) => (i === idx ? e.target.value : v)))} />
                {stepTitles.length > 1 && <Button size="xs" variant="quiet" aria-label={`移除步骤 ${idx + 1}`} onClick={() => setStepTitles((cur) => cur.filter((_, i) => i !== idx))}><Trash size={12} /></Button>}
              </div>
            ))}
          </div>
        </div>
        <div className="space-y-1.5">
          <div className="text-meta font-medium text-ink">验收契约</div>
          <div className="flex flex-wrap gap-1.5">
            {PREDICATE_PRESETS.map((p) => (
              <button key={p.kind} type="button" onClick={() => togglePred(p.kind)} className={cn("rounded-control border px-2.5 py-1 text-meta transition-colors", predKinds.includes(p.kind) ? "border-line-accent bg-accent-tint text-accent-ink" : "border-line bg-surface text-ink-2 hover:bg-hover")}>
                {predKinds.includes(p.kind) ? "✓ " : "+ "}{p.label}
              </button>
            ))}
          </div>
        </div>
        {error && <div className="flex items-center gap-1.5 rounded-control bg-red-tint px-3 py-2 text-meta text-red"><Warning size={13} /><span>{error}</span></div>}
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-line-soft px-5 py-3">
        <Button size="sm" variant="quiet" onClick={onClose}>取消</Button>
        <Button size="sm" variant="primary" disabled={submitting || !spaceId} onClick={() => void handleSubmit()}>
          {submitting ? "处理中…" : "保存为 V2 流程"}
        </Button>
      </div>
    </OverlayModal>
  );
}
