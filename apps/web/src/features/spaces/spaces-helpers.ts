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
    spaceId: "sp_travel_kyoto",
    compartmentId: "cmp_travel_kyoto",
    name: "京都秋季旅行",
    description: "同行伙伴轻共享交付区：共同维护 5 日慢逛路线、住宿核对与预算清单。",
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
        displayName: "我（本机）",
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
            title: "京都 5 日清晨错峰路线（共享版）",
            body: "第 1–2 天清晨 07:30 抵达岚山竹林与渡月桥，仅含公开路线与集合时刻，不含个人银行卡或证件信息。",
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
            title: "四条河原町酒店含早房型确认",
            body: "确认选择 4 晚含早且支持入住前 48 小时免费取消的安静高楼层房型。",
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
            title: "个人待发布草稿：宇治半日茶室备选",
            excerptText: "整理了 2 家无需排队的宇治茶室与午后休憩路线，核对营业时间后发布到共享区。",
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
