import { makeThreadId } from "../state/index.ts";
import type { WorkbenchState } from "./types.ts";

export const DEMO_SPACE_TRAVEL = "sp_travel_kyoto";
export const DEMO_SPACE_STUDY = "sp_study_notes";
export const DEMO_SPACE_LIFE = "sp_personal_life";

// Backward-compatible aliases for test imports
export const DEMO_SPACE_SHOP = DEMO_SPACE_TRAVEL;
export const DEMO_SPACE_HOME = DEMO_SPACE_STUDY;
export const DEMO_SPACE_HEALTH = DEMO_SPACE_LIFE;

export const DEMO_CONV_MAIN = "conv_main_inbox";
export const DEMO_CONV_KYOTO = "conv_kyoto_trip";
export const DEMO_CONV_BUDGET = "conv_annual_budget";
export const DEMO_CONV_STUDY = "conv_course_notes";

export const DEMO_CONV_RESTOCK = DEMO_CONV_KYOTO;
export const DEMO_CONV_JUNE_ORDER = DEMO_CONV_BUDGET;
export const DEMO_CONV_HOME = DEMO_CONV_STUDY;

export const DEMO_THREAD_MAIN = makeThreadId(DEMO_SPACE_TRAVEL, DEMO_CONV_MAIN);
export const DEMO_THREAD_KYOTO = makeThreadId(DEMO_SPACE_TRAVEL, DEMO_CONV_KYOTO);
export const DEMO_THREAD_BUDGET = makeThreadId(DEMO_SPACE_TRAVEL, DEMO_CONV_BUDGET);
export const DEMO_THREAD_STUDY = makeThreadId(DEMO_SPACE_STUDY, DEMO_CONV_STUDY);

export const DEMO_THREAD_RESTOCK = DEMO_THREAD_KYOTO;
export const DEMO_THREAD_JUNE = DEMO_THREAD_BUDGET;
export const DEMO_THREAD_HOME = DEMO_THREAD_STUDY;

export const DEMO_NOTE_KYOTO = "note_kyoto_01";
export const DEMO_FIBER_GRANT = "fiber_travel_grant_01";

const KYOTO_PLAN_REPLY = `已整合本机 **京都红叶季行程** 与 **12 月家庭预算**，整理出一份步调舒缓的 5 日慢逛方案：

- **第 1–2 天（岚山 + 东山）**：清晨 07:30 走竹林小径与渡月桥，避开 90% 团队客流，午后留给哲学之道与茶室小憩；
- **第 3 天（宇治半日）**：抹茶体验与平等院慢逛，5 天内仅 2 次跨城，直接刷 IC 卡比周游券节省 ¥320；
- **总预算控制**：机酒、交通与餐食合计 **¥8,600**，留有 ¥600 机动余量。`;

export function createInitialWorkbenchState(daemonUrl = ""): WorkbenchState {
  return {
    connectionMode: "offline_demo",
    connectionMessage: null,
    connectionError: null,
    detachedRunsEnabled: false,
    daemonUrl,
    lastBatchId: null,
    sessionPrincipal: "我（本机）",
    theme: "light",
    accent: "obsidian-ink",
    motion: "full",
    activeExecutorId: "s2-local",
    craftInspectorOpen: false,
    activePrimaryTab: "chat",
    leftListOpen: true,
    searchQuery: "",
    channelsExpanded: true,
    activeSpaceId: DEMO_SPACE_TRAVEL,
    activeThreadId: DEMO_THREAD_KYOTO,
    rightWorkbenchOpen: false,
    rightWorkbenchWidthPx: 460,
    rightTabs: [
      { id: "tab_note_kyoto", kind: "note", title: "京都 5 日手册", entityId: DEMO_NOTE_KYOTO, closable: true },
      { id: "tab_context", kind: "context", title: "关联上下文", closable: true },
      { id: "tab_art_matrix", kind: "artifact", title: "预算对比表", entityId: "art_matrix_01", closable: true },
      { id: "tab_files_travel", kind: "files", title: "挂载文件", closable: true },
    ],
    activeRightTabId: "tab_note_kyoto",
    rightTabMruOrder: ["tab_note_kyoto", "tab_context", "tab_art_matrix", "tab_files_travel"],
    liveDockMode: "collapsed",
    liveViewLayer: "visual_steps",
    liveTerminalExpanded: false,
    contextPopoverOpen: false,
    commandPaletteOpen: false,
    settingsOpen: false,
    forgetDialogSpaceId: null,
    authModalOpen: false,
    promptDraft: "",
    promptModeLabel: "标准整理",
    promptRouteLabel: "自动路由",
    toastMessage: null,
    toastSeq: 0,
    spaces: [
      {
        id: DEMO_SPACE_TRAVEL,
        name: "京都秋季旅行",
        description: "5 日慢逛路线、机酒交通预算与同行协作笔记",
        compartmentId: "cmp_travel_kyoto",
        kind: "shared",
        pinned: true,
        mountedFolders: ["/Users/owner/京都秋季旅行"],
        members: [
          { id: "u_owner", displayName: "我（本机）", initial: "我", roleLabel: "空间所有者", online: true },
          { id: "u_linxi", displayName: "林溪", initial: "林", roleLabel: "同行协作者 · 共写", online: true },
        ],
        isolationBoundaryNote: "仅共享约定行程与预算笔记，你的私人日程与个人记忆默认隔离。",
      },
      {
        id: DEMO_SPACE_STUDY,
        name: "公开课学习资料",
        description: "认知科学讲义摘录、阅读卡片与结构化复习笔记",
        compartmentId: "cmp_study_notes",
        kind: "personal",
        pinned: true,
        mountedFolders: ["/Users/owner/公开课学习资料"],
        members: [{ id: "u_owner", displayName: "我（本机）", initial: "我", roleLabel: "仅本机可见", online: true }],
        isolationBoundaryNote: "本机私人空间，不向任何外部协作者同步。",
      },
      {
        id: DEMO_SPACE_LIFE,
        name: "个人日程与健康",
        description: "年度体检记录、日常习惯跟踪与家庭备忘",
        compartmentId: "cmp_personal_life",
        kind: "personal",
        pinned: false,
        mountedFolders: [],
        members: [{ id: "u_owner", displayName: "我（本机）", initial: "我", roleLabel: "仅本机可见", online: true }],
        isolationBoundaryNote: "高度私密空间，默认不跨空间引用。",
      },
    ],
    channels: [
      {
        id: "ch_calendar",
        name: "个人日历",
        statusLabel: "已连接",
        scopeSummary: "读取行程窗口与提醒，写入新日程前逐次确认。",
        sourceIcon: null,
      },
      {
        id: "ch_folder",
        name: "京都秋季旅行目录",
        statusLabel: "7 天内",
        scopeSummary: "允许在挂载目录内整理攻略与预算表，不含外发或付款。",
        sourceIcon: null,
      },
    ],
    grants: [
      {
        grantId: "grant_travel_dir_01",
        spaceId: DEMO_SPACE_TRAVEL,
        scopeName: "京都秋季旅行",
        mountRoot: "/Users/owner/京都秋季旅行",
        termLabel: "7 天内 · 至 1 月 2 日",
        exclusionNote: "仅整理此目录，不含外发或付款",
        status: "active",
      },
    ],
    threads: [
      {
        id: DEMO_THREAD_MAIN,
        spaceId: DEMO_SPACE_TRAVEL,
        conversationId: DEMO_CONV_MAIN,
        title: "主对话",
        kind: "main_inbox",
        status: "done",
        updatedLabel: "刚刚",
        contextUsagePercent: 22,
        contextMemorySummary: "主对话保持轻盈快问快答，长任务可随时分流为独立支线。",
        activeAgents: [{ id: "ag_silan", name: "Silan", roleSummary: "原生主智能体", status: "idle" }],
        recentSourceTouches: [
          { id: "st_m1", label: "读取个人日历 · 11 月出行空闲时段", timeLabel: "15:42", sourceIcon: null },
        ],
        messages: [
          { id: "m_sep_1", kind: "separator", timestampLabel: "下午 3:40" },
          { id: "m_u_1", kind: "user_light", text: "11 月中旬去京都，帮我看下日历哪五天最合适？" },
          {
            id: "m_a_1",
            kind: "assistant_light",
            text: "11 月 14 日（周五）至 11 月 18 日（周二）日历全空，正值岚山与东山红叶见顷期，已为你整理好 5 日慢逛手册草案。",
            embedCard: {
              title: "京都秋季 5 日慢逛手册",
              kind: "plan",
              statusLabel: "第 5 版 · ¥8,600",
              summary: "涵盖岚山清晨步行、东山寺社与宇治半日行程，点击可在右侧纸面直接核对并编辑。",
              metaLabel: "动态笔记 · 已自动留存本机可回滚草稿",
              targetTabId: "tab_note_kyoto",
            },
          },
        ],
      },
      {
        id: DEMO_THREAD_KYOTO,
        spaceId: DEMO_SPACE_TRAVEL,
        conversationId: DEMO_CONV_KYOTO,
        title: "京都秋季 5 日慢逛规划",
        kind: "sidechat",
        status: "waiting",
        updatedLabel: "2 分钟前",
        contextUsagePercent: 34,
        contextMemorySummary: "已引用 3 份京都旅行笔记与家庭预算 · 43k / 128k",
        activeAgents: [
          { id: "ag_silan", name: "Silan", roleSummary: "原生主智能体", status: "idle" },
        ],
        recentSourceTouches: [
          { id: "st_1", label: "京都红叶季行程 · 本机笔记", timeLabel: "刚刚", sourceIcon: null },
          { id: "st_2", label: "12 月家庭预算 · 本机表格", timeLabel: "昨天", sourceIcon: null },
          { id: "st_3", label: "关西交通卡备忘 · 本机文档", timeLabel: "3 天前", sourceIcon: null },
        ],
        messages: [
          {
            id: "r_u_1",
            kind: "user_turn",
            timestampLabel: "14:12",
            text: "把本机 3 份京都攻略整合成一份步调舒缓的 5 日行程与预算摘要。",
          },
          {
            id: "r_a_1",
            kind: "assistant_deep",
            timestampLabel: "14:13",
            thinkingStatus: "done",
            thinkingSummary: "已检索 3 份京都旅行笔记并核对预算",
            thinkingElapsed: "1.6 秒",
            thinkingSteps: [
              {
                id: "ts_1",
                status: "complete",
                title: "已检索 3 份京都旅行笔记并核对预算",
                durationLabel: "1.6 秒",
                inputSummary: "空间：京都秋季旅行 · 引用：京都红叶季行程、12 月家庭预算、关西交通卡备忘",
                outputSummary: "行程节奏：5 日舒缓步行 · 预估总预算：¥8,600（留余 ¥600）",
              },
            ],
            text: KYOTO_PLAN_REPLY,
            embedCard: {
              title: "京都秋季 5 日慢逛手册",
              kind: "plan",
              statusLabel: "v5 草稿 · ¥8,600",
              summary: "涵盖岚山清晨步行、东山寺社与宇治半日行程，点击可在右侧纸面直接核对并编辑。",
              metaLabel: "已自动留存本机可回滚草稿",
              targetTabId: "tab_note_kyoto",
            },
            citations: [
              {
                id: "cit_1",
                label: "1 · 京都红叶季行程",
                sourceTitle: "京都红叶季行程",
                evidenceQuote: "清晨 07:30 前抵达岚山渡月桥与竹林小径，可避开 90% 团队客流。",
                scopeLabel: "本地文档",
                targetTabId: "tab_note_kyoto",
              },
              {
                id: "cit_2",
                label: "2 · 12 月家庭预算",
                sourceTitle: "12 月家庭预算",
                evidenceQuote: "秋季旅行专项预留 ¥9,200，其中核心机酒餐食控制在 ¥8,600 以内。",
                scopeLabel: "本地表格",
                targetTabId: "tab_art_matrix",
              },
            ],
            approval: {
              fiberId: DEMO_FIBER_GRANT,
              entryId: "m_kyoto_a1",
              kind: "grant_or_action",
              horizon: {
                kind: "finite",
                durationMs: 7 * 86_400_000,
                expiresAtMs: Date.UTC(2027, 0, 2, 23, 59, 59, 999),
              },
              allowInPlaceTermOverride: true,
              proposedPreset: "7d",
              selectedPreset: "7d",
              question: "允许 Silan 在 7 天内直接整理「京都秋季旅行」目录里的攻略与行程笔记？",
              boundarySummary: "仅限「京都秋季旅行」本机目录内整理与更新草稿；不含对外发送邮件、预订或付款，可随时收回。",
              detailsLines: [
                "允许范围：/Users/owner/京都秋季旅行（仅限 Markdown、表格与路线备忘）",
                "明确排除：对外发送邮件、机酒预订付款、删除原始参考资料",
                "可撤回性：每次修改均保留本机恢复快照，可随时按批撤回",
              ],
            },
          },
        ],
      },
      {
        id: DEMO_THREAD_BUDGET,
        spaceId: DEMO_SPACE_TRAVEL,
        conversationId: DEMO_CONV_BUDGET,
        title: "机酒预订与费用核对",
        kind: "sidechat",
        status: "done",
        updatedLabel: "昨天",
        contextUsagePercent: 84,
        contextMemorySummary: "上下文已承接 12 轮行程比价与住宿筛选，建议整理后开启新对话保持敏捷。",
        activeAgents: [{ id: "ag_silan", name: "Silan", roleSummary: "原生主智能体", status: "idle" }],
        recentSourceTouches: [
          { id: "st_j1", label: "12 月家庭预算 · 本机笔记", timeLabel: "昨天 19:20", sourceIcon: null },
        ],
        messages: [
          { id: "j_u_1", kind: "user_turn", timestampLabel: "昨天 19:15", text: "对比一下京都站周边与四条河原町两家酒店的含早价格与取消政策。" },
          {
            id: "j_a_1",
            kind: "assistant_deep",
            timestampLabel: "昨天 19:20",
            text: "四条河原町精品酒店步行可达锦市场与鸭川，4 晚含早 ¥3,480 且支持入住前 48 小时免费取消；京都站周边交通更便捷但晚间餐饮选择略少。",
            receipt: {
              receiptKind: "outcome_unknown",
              committedLine: "已整理 2 家候选酒店的价格、取消政策与地铁距离对照",
              remainingLine: "同步确认邮件草稿因网络中断未确认状态，已锁定防重放，请先人工核对",
              replayForbidden: true,
              replayForbiddenReason: "为避免重复发出预订询问邮件，已自动禁用重放；请先核对发件箱。",
              targetTabId: "tab_note_kyoto",
              artifactLabel: "打开手册",
            },
          },
        ],
      },
      {
        id: DEMO_THREAD_STUDY,
        spaceId: DEMO_SPACE_STUDY,
        conversationId: DEMO_CONV_STUDY,
        title: "认知科学第 4 讲摘录整理",
        kind: "space_thread",
        status: "done",
        updatedLabel: "周三",
        contextUsagePercent: 18,
        contextMemorySummary: "仅使用「公开课学习资料」私人空间记录，与旅行空间严格隔离。",
        activeAgents: [{ id: "ag_silan", name: "Silan", roleSummary: "原生主智能体", status: "idle" }],
        recentSourceTouches: [],
        messages: [
          { id: "h_u_1", kind: "user_light", text: "把第 4 讲里关于示能性与心智模型的要点提炼成 3 条复习卡片。" },
          {
            id: "h_a_1",
            kind: "assistant_light",
            text: "已整理 3 条核心卡片：1）示能性决定对象允许哪些自然交互；2）意符为不可见的示能提供清晰线索；3）及时反馈闭环帮助用户建立准确的心智模型。",
          },
        ],
      },
    ],
    notes: {
      [DEMO_NOTE_KYOTO]: {
        id: DEMO_NOTE_KYOTO,
        spaceId: DEMO_SPACE_TRAVEL,
        title: "京都秋季 5 日慢逛手册",
        revision: 5,
        updatedAtLabel: "14:13",
        activeTab: "body",
        syncState: { kind: "synced", updatedLabel: "本机自动保存" },
        blocks: [
          {
            id: "blk_p1",
            kind: "paragraph",
            content:
              "这是一份专注书写本身的 Craft 风格无框纸面动态笔记。顶部没有固定工具栏干扰：划选文字即可浮现轻气泡格式条，输入 / 直接插入标题、待办或引用块。",
          },
          { id: "blk_h1", kind: "heading", headingLevel: 2, content: "出发前核对清单" },
          {
            id: "blk_l1",
            kind: "list",
            content:
              "- [x] 确认往返航班时刻与关西机场快线\n- [x] 整理岚山与东山清晨步行路线\n- [ ] 核对同行朋友的饮食偏好与酒店入住时间",
          },
          {
            id: "blk_surface_01",
            kind: "surface",
            content: "5 日行程预算测算器",
            surfaceMeta: {
              title: "5 日行程预算测算器",
              formulaSummary: "预算总额 = 日均开销 ¥1,600 × 天数 × (1 + 7.5% 机动余量)",
              unitPrice: 1600,
              quantity: 5,
              lossRate: 0.075,
              totalLabel: "¥8,600.00",
              offlineReady: true,
            },
          },
          {
            id: "blk_p2",
            kind: "paragraph",
            content:
              "> 清晨 07:30 前抵达岚山渡月桥与竹林小径，可以避开 90% 的团队客流，留出从容的拍照与早餐时间。",
          },
        ],
        conflict409: null,
        history: [
          { revision: 5, summary: "Silan 整合 3 份京都攻略并更新预算测算模块", atLabel: "今天 14:13", authorLabel: "Silan" },
          { revision: 4, summary: "补充宇治平等院与抹茶体验备选时段", atLabel: "今天 11:05", authorLabel: "我" },
          { revision: 3, summary: "林溪录入四条河原町酒店比价备注", atLabel: "昨天 18:40", authorLabel: "林溪" },
        ],
      },
      note_kyoto_food_01: {
        id: "note_kyoto_food_01",
        spaceId: DEMO_SPACE_TRAVEL,
        title: "岚山与宇治茶室咖啡清单",
        revision: 2,
        updatedAtLabel: "昨天",
        activeTab: "body",
        syncState: { kind: "synced", updatedLabel: "本机自动保存" },
        blocks: [
          { id: "blk_f_h1", kind: "heading", headingLevel: 2, content: "清晨错峰去处" },
          {
            id: "blk_f_p1",
            kind: "paragraph",
            content: "渡月桥西侧烘焙坊 07:45 开门，步行 6 分钟即可进竹林小径；午后宇治桥南侧老茶铺可预约手磨抹茶体验。",
          },
          {
            id: "blk_f_l1",
            kind: "list",
            content: "- [x] 核对周三公休日\n- [ ] 预约宇治茶室 14:30 场次",
          },
        ],
        conflict409: null,
        history: [{ revision: 2, summary: "补充营业时间与步行距离", atLabel: "昨天 20:10", authorLabel: "我" }],
      },
      note_study_cog_01: {
        id: "note_study_cog_01",
        spaceId: DEMO_SPACE_STUDY,
        title: "认知科学第 4 讲 · 示能性与心智模型",
        revision: 3,
        updatedAtLabel: "周三",
        activeTab: "body",
        syncState: { kind: "synced", updatedLabel: "本机自动保存" },
        blocks: [
          { id: "blk_s_h1", kind: "heading", headingLevel: 2, content: "核心概念摘录" },
          {
            id: "blk_s_p1",
            kind: "paragraph",
            content: "示能性描述主体与环境对象之间自然成立的行动可能；意符则把这种可能性清晰呈现出来，降低首次认知负荷。",
          },
          { id: "blk_s_h2", kind: "heading", headingLevel: 2, content: "三道自测复习问" },
          {
            id: "blk_s_l1",
            kind: "list",
            content: "- [x] 示能性与意符在桌面界面设计中如何分工？\n- [ ] 如何通过及时反馈修正错误心智模型？\n- [ ] 举出两个降低记忆负担的约束案例。",
          },
        ],
        conflict409: null,
        history: [{ revision: 3, summary: "提炼 3 道复习卡片问", atLabel: "周三 21:00", authorLabel: "Silan" }],
      },
      note_life_health_01: {
        id: "note_life_health_01",
        spaceId: DEMO_SPACE_LIFE,
        title: "年度体检与日常习惯备忘",
        revision: 2,
        updatedAtLabel: "上周",
        activeTab: "body",
        syncState: { kind: "synced", updatedLabel: "本机自动保存" },
        blocks: [
          { id: "blk_l_h1", kind: "heading", headingLevel: 2, content: "本月关注事项" },
          {
            id: "blk_l_p1",
            kind: "paragraph",
            content: "保持每周三次 30 分钟快走与 23:30 前入睡；下月初复查维生素 D 指标，体检 PDF 仅存本机加密空间。",
          },
        ],
        conflict409: null,
        history: [{ revision: 2, summary: "记录复查时间提醒", atLabel: "上周五", authorLabel: "我" }],
      },
    },
    artifact: {
      id: "art_matrix_01",
      title: "京都 5 日行程与费用对照表",
      subtitle: "基于本机攻略与家庭预算整理 · 离线可核对",
      activeFilter: "全部日程",
      filters: ["全部日程", "清晨错峰", "文化慢逛"],
      columns: [
        { key: "day", label: "日程" },
        { key: "area", label: "片区路线" },
        { key: "budget", label: "预估花费", numeric: true },
        { key: "pace", label: "步行强度" },
      ],
      rows: [
        {
          id: "row_d1",
          filterTags: ["全部日程", "清晨错峰"],
          recommended: true,
          cells: { day: "第 1–2 天", area: "岚山竹林 · 东山寺社", budget: "¥3,400", pace: "舒缓" },
        },
        {
          id: "row_d3",
          filterTags: ["全部日程", "文化慢逛"],
          recommended: true,
          cells: { day: "第 3 天", area: "宇治平等院 · 抹茶茶室", budget: "¥1,650", pace: "轻松" },
        },
        {
          id: "row_d4",
          filterTags: ["全部日程", "文化慢逛"],
          cells: { day: "第 4–5 天", area: "鸭川散步 · 锦市场返程", budget: "¥3,550", pace: "悠闲" },
        },
      ],
      sourceCaption: "出处：京都红叶季行程、12 月家庭预算、关西交通卡备忘",
    },
    files: [
      {
        id: "f_1",
        name: "京都红叶季行程.md",
        path: "/Users/owner/京都秋季旅行/京都红叶季行程.md",
        kind: "file",
        sizeLabel: "24 KB",
        updatedLabel: "刚刚",
        sourceIcon: null,
        previewText: "# 京都红叶季行程\n- 清晨 07:30 岚山竹林与渡月桥\n- 午后东山南禅寺与哲学之道\n- 宇治半日慢逛与抹茶体验",
      },
      {
        id: "f_2",
        name: "12月家庭预算.csv",
        path: "/Users/owner/京都秋季旅行/12月家庭预算.csv",
        kind: "file",
        sizeLabel: "12 KB",
        updatedLabel: "昨天",
        sourceIcon: null,
        previewText: "类目,预算,备注\n往返机票,3200,早班直飞\n酒店住宿,3480,四条河原町 4 晚含早\n餐食与交通,1920,刷 IC 卡更灵活",
      },
      {
        id: "f_3",
        name: "关西交通卡备忘.txt",
        path: "/Users/owner/京都秋季旅行/关西交通卡备忘.txt",
        kind: "file",
        sizeLabel: "6 KB",
        updatedLabel: "3 天前",
        sourceIcon: null,
        previewText: "5 天内跨城仅 2 次（机场往返与宇治半日），直接刷 ICOCA 比买周游券节省 ¥320，且不受线路限制。",
      },
    ],
    selectedFileId: "f_1",
    browser: {
      sessionId: null,
      url: "https://kyoto-travel.example/autumn-foliage",
      title: "京都红叶见顷预报 · 参考页",
      takenOver: false,
      taintNotice: "外部网页内容 · 仅作参考读取，发邮件或改文件前仍会请你确认",
      items: [
        { id: "b_1", title: "岚山渡月桥与天龙寺", price: "免费 / ¥500", note: "11 月中下旬红叶见顷 · 建议 07:30 到达" },
        { id: "b_2", title: "宇治平等院凤凰堂", price: "¥700", note: "08:30 开放 · 避开正午团客" },
      ],
    },
    // Zero phantom LiveActivityBar on initial quiet workbench load
    liveActivity: {
      visible: false,
      spaceId: DEMO_SPACE_TRAVEL,
      conversationId: DEMO_CONV_KYOTO,
      runId: "run_demo_kyoto_01",
      threadId: DEMO_THREAD_KYOTO,
      status: "working",
      paused: false,
      takenOver: false,
      title: "正在整理 3 份京都攻略与家庭预算",
      stepLabel: "处理中 · 核对 3 份京都旅行笔记",
      elapsedLabel: "00:12",
      scopeLabel: "仅限「京都秋季旅行」目录",
      deviceName: "本机工作区",
      steps: [
        { id: "ls_1", label: "读取「京都秋季旅行」内 3 份攻略与预算文档", state: "done" },
        { id: "ls_2", label: "对比 IC 卡与周游券交通成本并计算总预算", state: "active" },
        { id: "ls_3", label: "更新「京都秋季 5 日慢逛手册」草稿（保留预算测算器）", state: "queued" },
      ],
      terminalLines: [
        "[14:12:04] 读取本地目录：京都秋季旅行（3 份文件）",
        "[14:12:09] 核算总预算：机票 ¥3,200 + 酒店 ¥3,480 + 餐食交通 ¥1,920 = ¥8,600",
        "[14:12:12] 校验动态笔记版本（第 5 版）并保持预算测算模块完好",
      ],
      artifactTabId: "tab_note_kyoto",
    },
    fiberDecisions: {
      [DEMO_FIBER_GRANT]: "pending",
    },
    feedReceipts: [
      {
        id: "fr_1",
        threadId: DEMO_THREAD_KYOTO,
        spaceName: "京都秋季旅行",
        title: "京都秋季 5 日慢逛规划",
        summary: "已更新「京都秋季 5 日慢逛手册」第 5 版与预算对照表；1 项 7 天目录整理确认等待处理。",
        timeLabel: "2 分钟前",
        status: "waiting",
        targetTabId: "tab_note_kyoto",
      },
      {
        id: "fr_2",
        threadId: DEMO_THREAD_MAIN,
        spaceName: "京都秋季旅行",
        title: "11 月出行日历窗口核对",
        summary: "已核对 11 月 14 日至 18 日全空时段，并生成行前核对清单。",
        timeLabel: "18 分钟前",
        status: "done",
      },
      {
        id: "fr_3",
        threadId: DEMO_THREAD_BUDGET,
        spaceName: "京都秋季旅行",
        title: "机酒预订与费用核对",
        summary: "2 家候选酒店对比已整理；外部邮件草稿因网络波动已锁定防重放。",
        timeLabel: "昨天",
        status: "partial",
      },
    ],
    memories: [
      {
        id: "mem_1",
        spaceId: DEMO_SPACE_TRAVEL,
        title: "旅行偏好舒缓步行节奏，早晨错峰避开人流",
        detail: "热门景点优先安排在 07:30–09:00，午后保留至少 1.5 小时自由休憩与咖啡茶室时间。",
        basisLabel: "来自「京都秋季 5 日慢逛手册」与历次旅行复盘",
        kind: "preference",
        updatedLabel: "本周更新",
      },
      {
        id: "mem_2",
        spaceId: DEMO_SPACE_TRAVEL,
        title: "前提提醒：5 天内跨城仅 2 次，IC 卡比周游券省 ¥320",
        detail: "结合本次行程路线，单次刷卡更省钱且不限制京阪/JR 车次。",
        basisLabel: "来自「关西交通卡备忘」与行程核算",
        kind: "premise_alert",
        updatedLabel: "今天 14:12",
      },
      {
        id: "mem_3",
        spaceId: DEMO_SPACE_STUDY,
        title: "课程笔记偏好三段式摘要 + 3 条核心自测问",
        detail: "每次整理公开课摘录时，固定输出概念定义、反例辨析与 3 条待复习问题。",
        basisLabel: "公开课学习资料 · 个人学习习惯",
        kind: "convention",
        updatedLabel: "周三",
      },
    ],
    commitments: [
      { id: "cmt_1", spaceId: DEMO_SPACE_TRAVEL, title: "核对同行朋友的饮食偏好与酒店入住时间", owner: "mine", dueLabel: "今天", completed: false },
      { id: "cmt_2", spaceId: DEMO_SPACE_TRAVEL, title: "确认「京都秋季旅行」目录 7 天整理授权", owner: "mine", dueLabel: "今天", completed: false },
      { id: "cmt_3", spaceId: DEMO_SPACE_TRAVEL, title: "林溪周末前确认四条河原町酒店房型偏好", owner: "theirs", dueLabel: "本周日", completed: false },
      { id: "cmt_4", spaceId: DEMO_SPACE_STUDY, title: "完成认知科学第 4 讲 3 条复习卡片自测", owner: "mine", dueLabel: "本周六", completed: false },
    ],
    devices: [
      {
        deviceId: "dev_mac_owner",
        name: "书房主力笔记本",
        kind: "laptop",
        isCurrentDevice: true,
        presence: "online",
        statusDetail: "当前设备 · 本机资料已加密存储",
      },
      {
        deviceId: "dev_iphone_owner",
        name: "随身手机",
        kind: "phone",
        isCurrentDevice: false,
        presence: "online",
        statusDetail: "3 分钟前同步 · 仅接收待确认与离页汇报",
      },
      {
        deviceId: "dev_ipad_shop",
        name: "客厅阅读平板",
        kind: "tablet",
        isCurrentDevice: false,
        presence: "offline",
        statusDetail: "昨天 20:15 同步 · 仅限查看旅行与学习空间",
      },
    ],
    revokedDeviceReceipt: null,
    observerDisconnected: false,
    spendSummaryMonthlyLabel: "本月累计用量记录仅在此设置页查看，日常协作界面不展示费用数字。",
  };
}
