import type {
  BackgroundBudgetResponseView,
  BackgroundCognitionBillingSource,
  BackgroundCognitionPromptState,
  BackgroundCognitionRouteMode,
  PlaybookVersionsResponseView,
  S2PolicySnapshotsResponseView,
} from "../../transport/w3a-types.ts";

export interface OptionItem<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly description: string;
}

export const ROUTE_MODE_OPTIONS: readonly OptionItem<BackgroundCognitionRouteMode>[] = [
  {
    value: "deterministic_only",
    label: "仅本机规则整理",
    description: "不调用外部模型，仅做本机索引、去重与基础归档。",
  },
  {
    value: "direct_model",
    label: "直连个人模型",
    description: "调用你配置的模型做记忆提炼、偏好整理与个人知识摘要。",
  },
  {
    value: "controlled_harness",
    label: "受控外部助手",
    description: "在授权边界内调用外部工具完成长文档编译与深度核对。",
  },
];

export const BILLING_SOURCE_OPTIONS: readonly OptionItem<BackgroundCognitionBillingSource>[] = [
  {
    value: "none",
    label: "暂未绑定计费模型",
    description: "仅运行本机规则整理，不消耗任何模型计费额度。",
  },
  {
    value: "metered_api",
    label: "按量计费账号",
    description: "按实际调用量计费，严格受日度与月度提醒上限约束。",
  },
  {
    value: "subscription_harness",
    label: "已购订阅套餐",
    description: "使用包月订阅或外部助手额度，可选择免受按量比例限制。",
  },
  {
    value: "local_model",
    label: "本机离线模型",
    description: "运行在你的本机设备上，不产生云端按量费用。",
  },
];

export const SCHEDULE_LABELS: Readonly<Record<"idle_auto" | "on_demand_only", string>> = {
  on_demand_only: "按需手动运行",
  idle_auto: "空闲自动整理",
};

export function formatPromptStateLabel(state: BackgroundCognitionPromptState): {
  readonly label: string;
  readonly tone: "neutral" | "success" | "warning";
} {
  switch (state) {
    case "confirmed_active":
      return { label: "已确认开启", tone: "success" };
    case "paused_by_user":
      return { label: "已主动暂停", tone: "neutral" };
    case "awaiting_threshold_decision":
      return { label: "触达提醒上限 · 等待确认", tone: "warning" };
    case "awaiting_first_enable":
      return { label: "等待首次启用确认", tone: "warning" };
    default:
      return { label: "尚未开启确认", tone: "neutral" };
  }
}

export function formatUsdAmount(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return "不设限";
  return `$${amount.toFixed(2)}`;
}

export function formatSnapshotTime(ms: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "时间未知";
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

export function formatPolicySourceLabel(source: "override" | "default" | "fallback"): string {
  if (source === "override") return "自定义策略";
  if (source === "default") return "系统默认策略";
  return "内置保底基线";
}

export function shortFingerprint(hash: string): string {
  const clean = hash.trim();
  if (clean.length <= 12) return clean || "未生成";
  return `${clean.slice(0, 8)}…${clean.slice(-4)}`;
}

/**
 * Offline demo-only governance data. Never mixed into `live` mode!
 */
export function createDemoGovernanceBundle(): {
  readonly budget: BackgroundBudgetResponseView;
  readonly playbooks: readonly PlaybookVersionsResponseView[];
  readonly policySnapshots: S2PolicySnapshotsResponseView;
} {
  const now = Date.now();
  const dayAgo = now - 24 * 60 * 60 * 1000;
  const twoDaysAgo = now - 2 * 24 * 60 * 60 * 1000;
  return {
    budget: {
      policy: {
        enabled: true,
        paused: false,
        runSchedule: "idle_auto",
        routeMode: "direct_model",
        dailyReminderLimitUsd: 1.5,
        monthlyReminderLimitUsd: 15,
        exemptMeteredRatioCapForSubscriptionOrLocal: true,
        billingSource: "metered_api",
        promptState: "confirmed_active",
        lastThresholdInquiryAtMs: null,
        allowSilentOverThresholdSpend: false,
      },
      customized: true,
      spend: {
        dayKey: new Date(now).toISOString().slice(0, 10),
        monthKey: new Date(now).toISOString().slice(0, 7),
        dailySpentUsd: 0.24,
        monthlySpentUsd: 3.18,
        dailyMeteredSpentUsd: 0.24,
        monthlyMeteredSpentUsd: 3.18,
      },
      activeBackgroundTasks: 0,
    },
    playbooks: [
      {
        slug: "weekly-budget-review",
        activeVersion: 2,
        versions: [
          {
            id: "pb_demo_v2",
            slug: "weekly-budget-review",
            version: 2,
            status: "active",
            name: "每周行程与家庭预算核对流程",
            isActive: true,
            createdAtMs: dayAgo,
            updatedAtMs: dayAgo,
            playbook: {
              id: "pb_demo_v2",
              spaceId: "sp_travel_kyoto",
              compartmentId: "cmp_travel_kyoto",
              slug: "weekly-budget-review",
              name: "每周行程与家庭预算核对流程",
              description: "先汇总出行与日常账单明细，再按 7.5% 机动余量生成预算平衡建议。",
              version: 2,
              status: "published",
              inputs: [],
              steps: [
                {
                  id: "s1",
                  title: "汇总本周预算与账单",
                  description: "核对机酒、交通与日常类目支出",
                  actionKind: "inspect",
                  effectClass: "pure_read",
                  executorBinding: "s2",
                  botId: null,
                  requiredInputs: [],
                  dependsOn: [],
                },
                {
                  id: "s2",
                  title: "生成预算平衡建议",
                  description: "标出超支类目与推荐优化方案",
                  actionKind: "draft",
                  effectClass: "reversible",
                  executorBinding: "s2",
                  botId: null,
                  requiredInputs: [],
                  dependsOn: ["s1"],
                },
              ],
              acceptancePredicates: [
                { id: "ap1", kind: "deterministic_assertion", label: "核对无漏项", required: true, expression: "all_steps_verified" },
              ],
              replanHints: ["每周预算复盘"],
              contributorBotIds: [],
              createdAtMs: dayAgo,
              updatedAtMs: dayAgo,
            },
          },
          {
            id: "pb_demo_v1",
            slug: "weekly-budget-review",
            version: 1,
            status: "archived",
            name: "每周行程预算核对流程（初版）",
            isActive: false,
            createdAtMs: twoDaysAgo,
            updatedAtMs: twoDaysAgo,
            playbook: {
              id: "pb_demo_v1",
              spaceId: "sp_travel_kyoto",
              compartmentId: "cmp_travel_kyoto",
              slug: "weekly-budget-review",
              name: "每周行程预算核对流程（初版）",
              description: "仅汇总基础花费明细，不含机动余量测算。",
              version: 1,
              status: "archived",
              inputs: [],
              steps: [
                {
                  id: "s1",
                  title: "汇总本周预算与账单",
                  description: "对比基础花费",
                  actionKind: "inspect",
                  effectClass: "pure_read",
                  executorBinding: "s2",
                  botId: null,
                  requiredInputs: [],
                  dependsOn: [],
                },
              ],
              acceptancePredicates: [
                { id: "ap1", kind: "deterministic_assertion", label: "输出不为空", required: true, expression: "non_empty_output" },
              ],
              replanHints: ["每周核对"],
              contributorBotIds: [],
              createdAtMs: twoDaysAgo,
              updatedAtMs: twoDaysAgo,
            },
          },
        ],
      },
    ],
    policySnapshots: {
      activePolicyHash: "a84c91f2e3b07719c28044e1",
      versionSeq: 3,
      snapshots: [
        {
          snapshotId: "snap_demo_03",
          policyHash: "a84c91f2e3b07719c28044e1",
          savedAtMs: dayAgo,
          byteLength: 1842,
          source: "override",
        },
        {
          snapshotId: "snap_demo_02",
          policyHash: "64d0b291a1c4f018ee9210ab",
          savedAtMs: twoDaysAgo,
          byteLength: 1710,
          source: "default",
        },
      ],
    },
  };
}
