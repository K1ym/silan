import type {
  PaymentApprovalRequestView,
  PaymentBudgetSnapshotView,
  StagedEmailDraftPreviewView,
  UpgradeSnapshotSummaryView,
} from "../../transport/w3b-types.ts";

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatTimestampShort(ms: number): string {
  return new Date(ms).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function createDemoEmailDraftPreviews(spaceId = "sp_flower_shop"): StagedEmailDraftPreviewView[] {
  return [
    {
      draftId: "cdraft_demo_qinghe",
      accountId: "conn_demo_mail",
      spaceId,
      draftKind: "email_send",
      status: "prepared",
      from: "shop@linxi-flowers.example",
      to: ["dispatch@qinghe-flora.example"],
      cc: ["linxi@linxi-flowers.example"],
      bcc: [],
      recipients: ["dispatch@qinghe-flora.example", "linxi@linxi-flowers.example"],
      subject: "确认明早 07:15 白玫瑰冷链补货 12 扎",
      bodyPreview:
        "您好，确认明日早班冷链一号车配送白玫瑰 A 级 12 扎（单价 ¥240/扎），请于 07:15–07:30 抵达门店冷库二号位，感谢配合。",
      attachments: [
        {
          filename: "补货核对单-本周.pdf",
          contentType: "application/pdf",
          byteLength: 48_200,
        },
      ],
      mimeSha256: "a".repeat(64),
      payloadSha256: "b".repeat(64),
      leakFirewall: {
        action: "allow",
        safeToSend: true,
        findings: [],
      },
      effectId: "eff_demo_mail_01",
      effectState: "Prepared",
      requestOut: false,
      authorityEpoch: 1,
      epochMatches: true,
      approvalHorizon: {
        kind: "irreversible_immediate",
        actionKind: "external_send",
        revocable: false,
        recipientOrTarget: "dispatch@qinghe-flora.example",
      },
      canDispatch: false,
    },
  ];
}

export function createDemoPaymentBundle(spaceId = "sp_flower_shop"): {
  readonly payments: PaymentApprovalRequestView[];
  readonly budget: PaymentBudgetSnapshotView;
} {
  const now = Date.now();
  const payments: PaymentApprovalRequestView[] = [
    {
      id: "pay_demo_coldchain",
      spaceId,
      compartmentId: "cmp_flower_shop",
      actionKind: "payment",
      recipientOrTarget: "青禾冷链物流 · 鲜花专配",
      amountUsd: 18.5,
      currency: "USD",
      amountDisplay: "$18.50（约 ¥134）",
      recurrence: "one_time",
      memo: "本周冷链一号车保鲜加冰及早班配送费",
      budgetScope: "space",
      targetDailyLimitUsd: null,
      targetMonthlyLimitUsd: null,
      approvalHorizon: {
        kind: "irreversible_immediate",
        actionKind: "payment",
        revocable: false,
        recipientOrTarget: "青禾冷链物流 · 鲜花专配",
        amountDisplay: "$18.50（约 ¥134）",
        recurrence: "one_time",
      },
      tier: "irreversible_immediate",
      status: "prepared",
      kernelEffectId: "eff_pay_demo_01",
      authorityEpoch: 1,
      proposalSha256: "c".repeat(64),
      proposedBy: "human:local",
      resolvedBy: null,
      resolutionNote: null,
      settlementTxId: null,
      createdAtMs: now - 300_000,
      updatedAtMs: now - 300_000,
      settledAtMs: null,
    },
  ];

  const budget: PaymentBudgetSnapshotView = {
    utcDay: new Date(now).toISOString().slice(0, 10),
    utcMonth: new Date(now).toISOString().slice(0, 7),
    globalDailyLimitUsd: 50,
    globalMonthlyLimitUsd: 1500,
    globalDailySpentUsd: 6.2,
    globalMonthlySpentUsd: 142.8,
    globalRemainingDailyUsd: 43.8,
    globalRemainingMonthlyUsd: 1357.2,
    spaceDailyLimitUsd: 35,
    spaceMonthlyLimitUsd: 600,
    spaceDailySpentUsd: 6.2,
    spaceMonthlySpentUsd: 118.4,
    spaceRemainingDailyUsd: 28.8,
    spaceRemainingMonthlyUsd: 481.6,
    effectiveRemainingUsd: 28.8,
  };

  return { payments, budget };
}

export function createDemoUpgradeSnapshots(): UpgradeSnapshotSummaryView[] {
  const now = Date.now();
  return [
    {
      snapshotId: "pre-upgrade-v0.5.5-to-v0.5.6",
      fromVersion: "0.5.5",
      toVersion: "0.5.6",
      createdAtMs: now - 2 * 86_400_000,
      entriesCount: 7,
      summary: {
        sqliteCount: 4,
        secretCount: 3,
        totalBytes: 3_420_160,
      },
    },
    {
      snapshotId: "pre-upgrade-v0.5.4-to-v0.5.5",
      fromVersion: "0.5.4",
      toVersion: "0.5.5",
      createdAtMs: now - 9 * 86_400_000,
      entriesCount: 6,
      summary: {
        sqliteCount: 4,
        secretCount: 2,
        totalBytes: 2_918_400,
      },
    },
  ];
}
