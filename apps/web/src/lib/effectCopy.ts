import type { DaemonEffectSummary } from "@/api/silanTypes";

export type EffectStatusTone = "neutral" | "accent" | "green" | "amber" | "red";

export type EffectStateCopy = {
  label: string;
  tone: EffectStatusTone;
  actionable: boolean;
  inProgress: boolean;
};

const STATE_COPY: Record<string, EffectStateCopy> = {
  Proposed: { label: "待确认", tone: "amber", actionable: true, inProgress: false },
  Prepared: { label: "已就绪 · 待确认", tone: "amber", actionable: true, inProgress: false },
  Authorized: { label: "已授权 · 执行中", tone: "accent", actionable: false, inProgress: true },
  Dispatched: { label: "已派发 · 等待回执", tone: "accent", actionable: false, inProgress: true },
  Confirmed: { label: "已执行确认", tone: "green", actionable: false, inProgress: false },
  Cancelled: { label: "已取消", tone: "neutral", actionable: false, inProgress: false },
  Failed: { label: "执行未完成", tone: "red", actionable: false, inProgress: false },
  OutcomeUnknown: { label: "结果待核对", tone: "amber", actionable: false, inProgress: false },
  Reconciled: { label: "已收口", tone: "neutral", actionable: false, inProgress: false },
};

const PORT_LABELS: [RegExp, string][] = [
  [/file|fs|write|undo/i, "本地文件变更"],
  [/mail|email|smtp|imap/i, "外部邮件发送"],
  [/cal|calendar|event/i, "日程变更"],
  [/browser|web|page|dom/i, "浏览器操作"],
  [/mcp|tool/i, "外部工具调用"],
  [/node|relay|device/i, "远程设备任务"],
  [/shell|exec|cmd|proc/i, "本机命令执行"],
  [/http|webhook|net/i, "外部网络请求"],
];

const CLASS_LABELS: [RegExp, string][] = [
  [/irreversible|external|egress|high/i, "外部动作 · 需确认"],
  [/reversible|local|file/i, "本地写入 · 可撤回"],
  [/read|inspect/i, "只读读取"],
];

export function describeEffectState(state: string): EffectStateCopy {
  return (
    STATE_COPY[state] ?? {
      label: "状态更新中",
      tone: "neutral",
      actionable: false,
      inProgress: false,
    }
  );
}

export function describeEffectPort(portId: string, sinkId?: string | null): string {
  const probe = `${portId} ${sinkId ?? ""}`;
  for (const [rx, label] of PORT_LABELS) {
    if (rx.test(probe)) return label;
  }
  return "外部动作";
}

export function describeEffectClass(effectiveClass?: string | null): string {
  if (!effectiveClass) return "待确认动作";
  for (const [rx, label] of CLASS_LABELS) {
    if (rx.test(effectiveClass)) return label;
  }
  return "外部影响动作";
}

export function summarizeEffectAction(
  eff: Pick<DaemonEffectSummary, "portId" | "sinkId" | "targetPath" | "effectiveClass" | "outcomeDetail">,
): { title: string; subtitle: string; target: string | null } {
  const title = describeEffectPort(eff.portId, eff.sinkId);
  const risk = describeEffectClass(eff.effectiveClass);
  const target = eff.targetPath || (eff.sinkId && eff.sinkId !== eff.portId ? eff.sinkId : null);
  const subtitle = eff.outcomeDetail ? `${risk} · ${eff.outcomeDetail}` : risk;
  return { title, subtitle, target };
}
