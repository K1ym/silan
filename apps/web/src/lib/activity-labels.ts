import type { SpaceActivityItem } from "../transport/types.ts";

const ACTION_LABELS: Readonly<Record<string, string>> = {
  "space.created": "创建了空间",
  "space.updated": "更新了空间设置",
  "space.archived": "归档了空间",
  "space.woken": "唤醒了空间",
  "space.deleted": "删除了空间",
  "note.created": "新建了笔记",
  "note.updated": "更新了笔记",
  "note.deleted": "删除了笔记",
  "note.restored": "恢复了笔记版本",
  "note.import_md": "导入了 Markdown",
  "canvas.created": "新建了画布",
  "canvas.updated": "调整了画布",
  "canvas.deleted": "删除了画布",
  "commitment.created": "记录了跟进",
  "commitment.updated": "更新了跟进",
  "commitment.fulfilled": "完成了跟进",
  "memory.upserted": "记住了偏好",
  "memory.created": "记住了偏好",
  "memory.updated": "更新了记忆",
  "memory.deleted": "移除了记忆",
  "memory.promoted": "沉淀了长期记忆",
  "mandate.created": "设定了协作原则",
  "mandate.flipped": "调整了协作原则",
  "deliberation.created": "记录了决策推演",
  "deliberation.flipped": "复盘了决策前提",
  "batch_coedit.committed": "应用了批量改稿",
  "batch_coedit.undone": "撤回了批量改稿",
  "s2.fiber_suspended": "发起了一项待确认操作",
  "s2.fiber_resumed": "完成了确认操作",
  "workspace_grant.created": "开启了持续托付",
  "workspace_grant.revoked": "撤销了持续托付",
  "effect.prepared": "准备执行外部操作",
  "effect.committed": "完成了外部操作",
  "margin_note.created": "添加了边注",
  "plan.created": "创建了计划",
  "playbook.ran": "运行了常用流程",
};

const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  space: "空间",
  note: "笔记",
  canvas: "画布",
  commitment: "跟进",
  memory: "记忆",
  decision: "决策",
  approval: "确认",
  authority: "权限",
  file_effect: "文件改动",
  coedit_batch: "批量改稿",
  run: "协作任务",
  annotation: "边注",
  plan_playbook: "流程与计划",
  collaboration: "协作者",
  connector: "连接器",
  compute_node: "设备节点",
};

const VERB_SUFFIX_LABELS: Readonly<Record<string, string>> = {
  created: "新建了",
  updated: "更新了",
  deleted: "删除了",
  upserted: "更新了",
  archived: "归档了",
  woken: "唤醒了",
  revoked: "撤销了",
  committed: "完成了",
  undone: "撤回了",
  flipped: "调整了",
  suspended: "暂停了",
  resumed: "恢复了",
};

export function formatActivityActionLabel(item: Pick<SpaceActivityItem, "category" | "action">): string {
  const exact = ACTION_LABELS[item.action];
  if (exact) return exact;

  const composite = `${item.category}.${item.action}`;
  if (ACTION_LABELS[composite]) return ACTION_LABELS[composite];

  const [prefix, rawVerb] = item.action.includes(".")
    ? item.action.split(".", 2)
    : [item.category, item.action];
  const noun = CATEGORY_LABELS[prefix ?? ""] ?? CATEGORY_LABELS[item.category];
  const verb = rawVerb ? VERB_SUFFIX_LABELS[rawVerb] : undefined;

  if (verb && noun) return `${verb}${noun}`;
  if (noun) return `${noun}有新进展`;
  return "更新了空间进展";
}

const STATUS_VERSION_LABELS: Readonly<Record<string, string>> = {
  active: "进行中",
  proposed: "待确认",
  completed: "已完成",
  fulfilled: "已完成",
  archived: "已归档",
  cancelled: "已取消",
  released: "已取消",
  accepted: "已采纳",
  dismissed: "已忽略",
  suspended: "等待确认",
  open: "待处理",
  resolved: "已解决",
  revoked: "已撤销",
  detached: "已解除挂载",
};

export function formatActivityVersionLabel(observedVersion: string | null | undefined): string | null {
  if (!observedVersion) return null;
  const trimmed = observedVersion.trim();
  if (!trimmed) return null;
  const revMatch = /^(?:rev:|grant_v|rule_v|r|v)(\d+)$/i.exec(trimmed);
  if (revMatch?.[1]) return `第 ${revMatch[1]} 版`;
  const epochMatch = /^epoch:(\d+)$/i.exec(trimmed);
  if (epochMatch?.[1]) return `安全版本 #${epochMatch[1]}`;
  const lower = trimmed.toLowerCase();
  if (STATUS_VERSION_LABELS[lower]) return STATUS_VERSION_LABELS[lower];
  return trimmed;
}
