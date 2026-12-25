import type {
  SharedSpaceDetailResponseView,
  SharedSpacesFullListResponseView,
  SpaceCollaborationSummaryItemView,
} from "../../transport/w3a-types.ts";

export const SHARED_ISOLATION_DISCLOSURE =
  "仅共享明确发布的约定交付物，你的个人记忆、草稿与私密信息默认隔离在本机空间。";

export function formatSharedMemberRole(role: "host" | "member"): string {
  return role === "host" ? "创建者" : "协作者";
}

export function formatSharedMemberStatus(status: "active" | "evicted" | "left"): string {
  if (status === "active") return "协作中";
  if (status === "evicted") return "已移出";
  return "已退出";
}

export function formatSyncRecordKind(kind: "excerpt" | "note_patch" | "memory" | "decision"): string {
  if (kind === "excerpt") return "共享摘录";
  if (kind === "note_patch") return "文档修订";
  if (kind === "decision") return "共识记录";
  return "共享条目";
}

export function formatExpiryLabel(ms: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "临时有效";
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `有效至 ${hh}:${mm}`;
}

export function formatCollabStatus(status: string): string {
  if (status === "completed") return "已完成";
  if (status === "running") return "进行中";
  if (status === "paused") return "已暂停";
  if (status === "failed") return "已中断";
  return status;
}

/**
 * Offline demo-only shared space preview data. Never mixed into `live` mode!
 */
export function createDemoSharedSpacesBundle(): {
  readonly list: SharedSpacesFullListResponseView;
  readonly detailsById: Readonly<Record<string, SharedSpaceDetailResponseView>>;
  readonly collaborations: readonly SpaceCollaborationSummaryItemView[];
} {
  const now = Date.now();
  const selfPubId = "peer_demo_owner_01";
  const sharedSpace = {
    spaceId: "sp_flower_shop",
    compartmentId: "cmp_flower_shop",
    name: "花店经营",
    description: "3 人门店轻共享交付区：共同维护到货排期、门店陈列与活动清单。",
    hostPubId: selfPubId,
    keyEpoch: 2,
    maxMembers: 5,
    maxSourceDisclosureUnits: 64,
    relayUrl: null,
    allowPrivateLan: false,
    localAllowlist: [],
    status: "active" as const,
    members: [
      {
        pubId: selfPubId,
        displayName: "店主（本机）",
        ed25519PubB64: "ZGVtb19lZDI1NTE5X2hvc3RfcHViX2tleQ==",
        x25519PubB64: "ZGVtb194MjU1MTlfaG9zdF9wdWJfa2V5",
        role: "host" as const,
        status: "active" as const,
        keyEpochAck: 2,
        lastAckedSeq: 2,
        joinedAtMs: now - 7 * 24 * 60 * 60 * 1000,
        evictedAtMs: null,
      },
      {
        pubId: "peer_demo_linxi_02",
        displayName: "林溪",
        ed25519PubB64: "ZGVtb19lZDI1NTE5X2xpbnhpX3B1Yl9rZXk=",
        x25519PubB64: "ZGVtb194MjU1MTlfbGlueGlfcHViX2tleQ==",
        role: "member" as const,
        status: "active" as const,
        keyEpochAck: 2,
        lastAckedSeq: 2,
        joinedAtMs: now - 5 * 24 * 60 * 60 * 1000,
        evictedAtMs: null,
      },
    ],
    createdAtMs: now - 7 * 24 * 60 * 60 * 1000,
    updatedAtMs: now - 60 * 60 * 1000,
  };

  return {
    list: {
      sharedSpaces: [sharedSpace],
      selfIdentity: { pubId: selfPubId },
    },
    detailsById: {
      [sharedSpace.spaceId]: {
        sharedSpace,
        selfIdentity: { pubId: selfPubId },
        records: [
          {
            recordId: "rec_demo_deliv_01",
            spaceId: sharedSpace.spaceId,
            compartmentId: sharedSpace.compartmentId,
            spaceSeq: 1,
            authorPubId: selfPubId,
            kind: "excerpt",
            title: "明早冷链到货验收单（公开版）",
            body: "07:15 核对白玫瑰与洋桔梗水桶预冷，仅含到货件数与验收标准，不含供应商结算底价。",
            sha256: "a".repeat(64),
            keyEpoch: 2,
            createdAtMs: now - 4 * 60 * 60 * 1000,
          },
          {
            recordId: "rec_demo_deliv_02",
            spaceId: sharedSpace.spaceId,
            compartmentId: sharedSpace.compartmentId,
            spaceSeq: 2,
            authorPubId: "peer_demo_linxi_02",
            kind: "decision",
            title: "周末橱窗陈列配色确认",
            body: "主色调定为雾白与浅苔绿，周六早 09:00 前完成布置。",
            sha256: "b".repeat(64),
            keyEpoch: 2,
            createdAtMs: now - 2 * 60 * 60 * 1000,
          },
        ],
        drafts: [
          {
            id: "draft_demo_priv_01",
            sharedSpaceId: sharedSpace.spaceId,
            personalCompartmentId: "cmp_personal_owner",
            title: "个人待发布草稿：下周排班建议",
            excerptText: "周二上午补充一名兼职花艺助理，待确认后发布到共享区。",
            sourceCompartments: ["cmp_personal_owner"],
            status: "private",
            effectId: null,
            createdAtMs: now - 90 * 60 * 1000,
            updatedAtMs: now - 90 * 60 * 1000,
          },
        ],
      },
    },
    collaborations: [],
  };
}
