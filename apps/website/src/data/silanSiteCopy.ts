import type { SiteLang } from '../lib/analytics';

export interface MemoryDemoItem {
  id: string;
  text: string;
  source: string;
}

export interface SilanSiteCopy {
  pageTitle: string;
  nav: {
    workspace: string;
    craft: string;
    surfaces: string;
    faq: string;
    openWeb: string;
    download: string;
    menuLabel: string;
  };
  hero: {
    wordmark: string;
    category: string;
    headline: string;
    subtitle: string;
    primaryCta: string;
    secondaryCta: string;
    webLink: string;
    artAlt: string;
  };
  workspace: {
    heading: string;
    lead: string;
    urlText: string;
    tabConfirm: string;
    tabKyoto: string;
    sidebarBrandSub: string;
    newNote: string;
    pinnedLabel: string;
    pinnedItems: string[];
    spaceName: string;
    spaceMeta: string;
    userPrompt: string;
    userTime: string;
    statusChip: string;
    agentLead: string;
    confirmTitle: string;
    confirmMeta: string;
    confirmRows: Array<{ title: string; time: string; detail: string }>;
    promptLine: string;
    quickActions: Array<{ num: string; label: string; receipt: string }>;
    kyotoChip: string;
    kyotoTitle: string;
    kyotoMeta: string;
    kyotoEditLabel: string;
    kyotoEditBody: string;
    kyotoAltEditBody: string;
    kyotoToggleLabel: string;
    kyotoToggleResetLabel: string;
    kyotoAltFollowTitle: string;
    kyotoAltFollowMeta: string;
    kyotoRows: Array<{ title: string; meta: string }>;
    stageBeats: Array<{
      id: 'edit' | 'gate' | 'memory';
      tabLabel: string;
      heading: string;
      body: string;
    }>;
  };
  chapters: {
    boundary: {
      heading: string;
      body: string;
      artAlt: string;
      slipStatus: string;
      slipTitle: string;
      slipBody: string;
      recipientLabel: string;
      recipientValue: string;
      approveBtn: string;
      holdBtn: string;
      approvedNote: string;
      heldNote: string;
    };
    memory: {
      heading: string;
      body: string;
      artAlt: string;
      pauseBtn: string;
      resumeBtn: string;
      forgetBtn: string;
      pausedTag: string;
      forgottenEmpty: string;
      restoreBtn: string;
      items: MemoryDemoItem[];
    };
  };
  cobaltBand: {
    heading: string;
    lead: string;
    pillars: Array<{
      title: string;
      body: string;
      actionLabel: string;
      actionHref?: string;
      external?: boolean;
      isCli?: boolean;
      cliCopiedLabel?: string;
      event?: 'download_click' | 'webapp_click' | 'cli_copy';
    }>;
  };
  faq: {
    heading: string;
    lead: string;
    items: Array<{ q: string; a: string }>;
  };
  closing: {
    mottoPrimary: string;
    mottoSecondary: string;
    emailPlaceholder: string;
    submitLabel: string;
    submittingLabel: string;
    statusMessages: {
      success: string;
      alreadyJoined: string;
      invalidEmail: string;
      rateLimited: string;
      error: string;
    };
    links: {
      download: string;
      web: string;
      github: string;
      privacy: string;
    };
    copyright: string;
  };
  downloadPage: {
    pageTitle: string;
    heading: string;
    lead: string;
    metaLine: string;
    releasesLabel: string;
    releasesUrl: string;
    platforms: Array<{
      id: 'windows-x64' | 'macos-source' | 'linux-source';
      title: string;
      status: string;
      availableNow: boolean;
      body: string;
      note: string;
      actionLabel: string;
      actionHref: string;
      external?: boolean;
    }>;
    sourceSection: {
      heading: string;
      lead: string;
      requirements: string;
      commands: string;
      copyLabel: string;
      copiedLabel: string;
      devNote: string;
      licenseNote: string;
    };
  };
}

export const SILAN_COPY: Record<SiteLang, SilanSiteCopy> = {
  zh: {
    pageTitle: 'Silan（思岚）— 智能体操作系统 · 去触碰你本该拥有的一切',
    nav: {
      workspace: '工作现场',
      craft: '记忆与边界',
      surfaces: '本地与多端',
      faq: '常见问题',
      openWeb: '打开网页版',
      download: '下载桌面版',
      menuLabel: '打开菜单',
    },
    hero: {
      wordmark: 'Silan',
      category: 'THE AGENTIC OS',
      headline: '去触碰你本该拥有的一切。',
      subtitle: '本地优先的智能体操作系统与原生智能体。系统守护边界，她带来理解与判断。',
      primaryCta: '预约桌面预览',
      secondaryCta: '下载桌面版',
      webLink: '打开 app.silan.io',
      artAlt: 'Silan 智能体操作系统丝绒钴蓝新古典圣女与勿忘我主视觉',
    },
    workspace: {
      heading: '同一张纸本桌面，\n你改哪行，她接哪行',
      lead: '文稿、行程、报价与资料都在本机同一处生长。你随时直接动手改写任何一句，Silan 读懂你的修改后再接着推进，不覆盖、不抢权。',
      urlText: 'silan.local/app',
      tabConfirm: '今日待确认',
      tabKyoto: '京都五日慢行手册',
      sidebarBrandSub: '~/.silan · 本地优先',
      newNote: '新建动态笔记',
      pinnedLabel: '置顶文稿',
      pinnedItems: ['晨间简报', '京都五日慢行手册', '花店春季报价表'],
      spaceName: '个人空间',
      spaceMeta: '3 份活跃文稿 · 断网可用',
      userPrompt: '帮我整理今天需要确认的事项，把给印厂和花材供应商的草稿先准备好，先别发出。',
      userTime: '今日 08:12',
      statusChip: '已核对 4 份本地文稿与日历 · 0.4s',
      agentLead: '今日有 4 项需要你确认。我已准备好 3 份草稿，并保留了你昨晚手改的打样日期。',
      confirmTitle: '待确认事项',
      confirmMeta: '4 项更新 · 3 份草稿保存在本地',
      confirmRows: [
        { title: '青禾印厂 · 林师傅', time: '08:05', detail: '周一 15:00 打样改期与 240g 棉感纸样，草稿已就绪' },
        { title: '京都行程手册', time: '08:10', detail: '已保留你手改的哲学之道散步，补入天龙寺午餐' },
        { title: '四月婚礼花艺报价', time: '08:11', detail: '手捧花 ¥680 手改单价已锁定 · 合计 ¥6,440' },
        { title: '父母周四复查预约', time: '08:12', detail: '已附去年对比指标 · 等待你亲自确认挂号' },
      ],
      promptLine: '要先逐条核对草稿，还是允许本次写入本地空间？',
      quickActions: [
        {
          num: '1',
          label: '先逐条核对草稿',
          receipt: '已按本地草稿展开逐条差异视图——所有对外发送仍保持暂停，等你亲自确认。',
        },
        {
          num: '2',
          label: '允许本次写入本地空间',
          receipt: '已将 3 份草稿写入本机个人空间（保留可撤销记录），外部邮件与预约均未发出。',
        },
        {
          num: '3',
          label: '每周一早 8 点自动整理',
          receipt: '已建立本地流程：每周一 08:00 自动汇总待确认清单，涉及对外动作前均需你确认。',
        },
      ],
      kyotoChip: '已核对天龙寺周一营业时间 · 0.4s',
      kyotoTitle: '京都秋日五日慢行手册',
      kyotoMeta: '11 月 14 日 – 18 日 · 岚山与东山晨间慢行 · 已保存在本机',
      kyotoEditLabel: '你刚手改 · 已锁定保留',
      kyotoEditBody: '11:30 哲学之道红叶漫步 · 顺路拜访两家独立手作陶器铺',
      kyotoAltEditBody: '11:30 改去银阁寺静坐半小时，中午想吃清淡荞麦面',
      kyotoToggleLabel: '模拟手改这一行',
      kyotoToggleResetLabel: '恢复原行程',
      kyotoAltFollowTitle: '12:40 银阁寺参道「おめん」手作荞麦面',
      kyotoAltFollowMeta: 'Silan 读懂你的修改后重排 · 步行 4 分钟 · 原锁定行未覆盖',
      kyotoRows: [
        { title: '12:30 天龙寺「筛月」精进料理', meta: 'Silan 顺着你的路线补入 · ¥3,800' },
        { title: '15:00 爱宕念佛寺', meta: '青苔石像与古杉 · ¥400' },
      ],
      stageBeats: [
        {
          id: 'edit',
          tabLabel: '手改保留',
          heading: '同一份工作，\n你落笔处，她接着写',
          body: 'Silan 是本地优先的智能体操作系统（Agentic OS），也是原生运行其间的智能体。文稿、行程与报价在同一张纸本桌面持续生长——你随时直接落笔修改，她读懂意图后再续写推进，从不覆盖你的手笔。',
        },
        {
          id: 'gate',
          tabLabel: '越界暂停',
          heading: '托付之内静默推进，\n越过边界停下来等你',
          body: '系统守护状态、权限与外部边界，智能体在界限之内施展理解与判断。查资料、核时间、备草稿都在本机安静完成；触及对外发信、付款或删档时，一切会在闸门前稳稳止步，等待你亲自决定。',
        },
        {
          id: 'memory',
          tabLabel: '溯源遗忘',
          heading: '每段记忆皆有出处，\n想翻篇便彻底遗忘',
          body: '她记得你的取舍与分寸，也把每段记忆的来龙去脉透明呈现在手边。随时检视、暂缓引用，或一键「彻底遗忘」——正文、记忆索引与回执痕迹同步抹除，不留残影。',
        },
      ],
    },
    chapters: {
      boundary: {
        heading: '托付之内静默推进，\n越过边界停下来等你',
        body: '系统守护状态、权限与外部边界，智能体在界限之内施展理解与判断。查资料、对时间、写草稿都在本机安静完成；但凡触及对外发信、付款、删档或扩大共享范围，一切都会在闸门前稳稳止步，把决定权留给你。',
        artAlt: '人机协作与可确认边界的丝绒钴蓝双柔手画作',
        slipStatus: '等待确认 · 外部邮件闸门',
        slipTitle: '发给青禾印厂林师傅的改期说明',
        slipBody: '已按你昨晚手改的周一 15:00 与 240g 棉感纸样起草完毕。未经你的确认，不会发出任何外部邮件。',
        recipientLabel: '收件人',
        recipientValue: 'lin@qinghe-press.example',
        approveBtn: '亲自确认发送',
        holdBtn: '继续留在草稿',
        approvedNote: '回执已记录：本条草稿已标记为由你亲自确认（页面交互演示，未发出真实邮件）。',
        heldNote: '已保持暂停：草稿继续保存在你的本机个人空间中，随时可改。',
      },
      memory: {
        heading: '每段记忆皆有出处，\n想翻篇便彻底遗忘',
        body: '她记得你为何偏爱 240g 哑光棉感纸，也分得清长期习惯与这一次的例外。每段记忆都透明可查、随时可暂缓引用；当你选择「彻底遗忘」，原文、记忆索引与回执痕迹会同步抹除，不留残影。',
        artAlt: '长期记忆与漫落勿忘我的丝绒钴蓝画作',
        pauseBtn: '暂停引用',
        resumeBtn: '恢复引用',
        forgetBtn: '彻底遗忘',
        pausedTag: '已暂停',
        forgottenEmpty: '这 3 条演示记忆已从本页状态中清除。',
        restoreBtn: '恢复演示条目',
        items: [
          {
            id: 'paper',
            text: '印制画册与封面优先选用 240g 哑光棉感纸，不采用亮面覆膜。',
            source: '引用自 · 冬季刊封面打样（12 月 14 日）',
          },
          {
            id: 'travel',
            text: '长途出行偏爱上午留白与步行路线，每天最多安排两处主行程。',
            source: '引用自 · 京都五日慢行手册（11 月 02 日）',
          },
          {
            id: 'clinic',
            text: '替家人预约医院复查前必须先核对去年化验单并由本人亲自确认。',
            source: '引用自 · 个人空间边界设置',
          },
        ],
      },
    },
    cobaltBand: {
      heading: '生于本机，\n归你所有',
      lead: '作为本地优先的 Agentic OS，你的文件、记忆与工作脉络默认长在自己的设备上。免云端账号离线可用，开放格式随时完整带走，云端与本地模型自由切换。',
      pillars: [
        {
          title: 'Silan 桌面端',
          body: '动态笔记、表格与长期记忆默认落盘于本机 ~/.silan。哪怕断网飞行，照常打开、改写与推演，并随时以开放格式完整导出。',
          actionLabel: '下载桌面版',
          actionHref: '/download',
          event: 'download_click',
        },
        {
          title: '网页与移动轻待命',
          body: '离开电脑时从浏览器轻触接回：审阅草稿、批准或暂缓待确认动作、随手记下念头，回到案前无缝续写。',
          actionLabel: '打开 app.silan.io',
          actionHref: 'https://app.silan.io',
          external: true,
          event: 'webapp_click',
        },
        {
          title: '源码运行 & 自由模型',
          body: '云端前沿模型、本地模型与本机已安装的 CLI 智能体按需接入，永不锁死单一厂商。macOS 与 Linux 用户可基于 Node.js 24+ 直接从源码启动完整本地工作台。',
          actionLabel: 'git clone https://github.com/K1ym/silan.git',
          isCli: true,
          cliCopiedLabel: '已复制克隆命令',
          event: 'cli_copy',
        },
      ],
    },
    faq: {
      heading: '常见问题',
      lead: '关于本地存储、手改保护与使用方式。',
      items: [
        {
          q: 'Silan 的文件存放在哪里？断网时还能打开吗？',
          a: '默认保存在你自己的本机设备（~/.silan）上，并支持开放格式一键导出。哪怕暂时离线、在飞机上或未连入云端模型，你依然能直接打开、修改并带走自己的文稿与资料。',
        },
        {
          q: '我亲手修改的内容，会被智能体静默覆盖吗？',
          a: '不会。人和智能体共享同一份动态笔记时，系统会先识别并锁定你刚手改的段落与数值，Silan 读懂你的意图后再在未改动处补齐细节，任何改动都保留可撤销记录。',
        },
        {
          q: '怎么防止她在没问我的情况下发邮件或付款？',
          a: '所有对外发送、真实付款、删除或扩大共享范围的动作都必须经过「待确认」闸门。本地起草与核对安静完成，真正对外生效的那一步永远交给你亲自确认。',
        },
        {
          q: '「彻底遗忘」和普通的删除有什么区别？',
          a: '普通删除往往只是把文件移进回收站，旧线索仍残留在记忆索引里。Silan 的「彻底遗忘」会在底层同步抹除正文、关联记忆引用与回执痕迹，让你真正安心翻篇。',
        },
        {
          q: '现在怎么开始体验 Silan（思岚）？',
          a: 'Windows 10/11 (x64) 用户可直接前往下载页从 GitHub Releases 获取 v2.0.0-alpha 桌面安装包；macOS 与 Linux 用户可使用 Node.js 24+ 直接从源码运行，或加入下方预览名单第一时间获知新安装包发布。',
        },
      ],
    },
    closing: {
      mottoPrimary: '「Silan，暂且这么叫你。」',
      mottoSecondary: 'Silan, as I will call you for now.',
      emailPlaceholder: '输入常用邮箱，加入桌面预览名单',
      submitLabel: '加入预览名单',
      submittingLabel: '正在提交…',
      statusMessages: {
        success: '已加入预览名单，开放新版本时我们会第一时间发信通知你。',
        alreadyJoined: '这个邮箱已在预览名单中，开放时会第一时间通知你。',
        invalidEmail: '请输入有效的邮箱地址，例如 name@example.com。',
        rateLimited: '提交过于频繁，请稍候片刻再试。',
        error: '暂时无法连接预览服务，请稍后重试或直接前往下载页。',
      },
      links: {
        download: '下载桌面版',
        web: 'app.silan.io',
        github: 'GitHub',
        privacy: '隐私政策',
      },
      copyright: '© 2026 Silan（思岚） · 本地优先 · Apache-2.0',
    },
    downloadPage: {
      pageTitle: '下载 Silan（思岚）— v2.0.0-alpha 桌面版与源码运行',
      heading: '下载 Silan（思岚）',
      lead: '本地优先的智能体操作系统。所有笔记、画布、记忆与审计回执默认保存在你的本机 ~/.silan 目录，采用 Apache-2.0 开源许可。',
      metaLine: '当前预发布基线：v2.0.0-alpha · 开源协议：Apache-2.0',
      releasesLabel: '查看 GitHub Releases 全部发行说明',
      releasesUrl: 'https://github.com/K1ym/silan/releases',
      platforms: [
        {
          id: 'windows-x64',
          title: 'Windows 10 / 11 (x64)',
          status: 'Alpha 桌面安装包现已提供',
          availableNow: true,
          body: '基于 Tauri v2 构建的原生 Windows 64 位安装包（Silan_2.0.0-alpha.*_x64-setup.exe），内置本地守护进程与桌面工作台，开箱即用。',
          note: '当前仅发布 x64（Intel / AMD 64 位）安装包。',
          actionLabel: '前往 GitHub Releases 下载 (x64)',
          actionHref: 'https://github.com/K1ym/silan/releases',
          external: true,
        },
        {
          id: 'macos-source',
          title: 'macOS',
          status: '从源码运行 · 桌面安装包即将推出',
          availableNow: false,
          body: '原生 macOS 桌面安装包正在打包与签名调优中。现阶段可在 Apple Silicon 或 Intel Mac 上基于 Node.js 24+ 直接从源码运行完整工作台。',
          note: '数据同样默认落盘于本机 ~/.silan，日后升级桌面安装包可直接沿用。',
          actionLabel: '查看源码运行步骤',
          actionHref: '#source-run',
        },
        {
          id: 'linux-source',
          title: 'Linux',
          status: '从源码运行 · 桌面安装包即将推出',
          availableNow: false,
          body: '原生 Linux 桌面安装包即将推出。现阶段各主流 Linux 发行版均可通过 Node.js 24+ 直接从源码启动本地守护进程与浏览器界面。',
          note: '零云端强制绑定，支持完全离线读写本地空间与文件。',
          actionLabel: '查看源码运行步骤',
          actionHref: '#source-run',
        },
      ],
      sourceSection: {
        heading: '从源码在本地运行',
        lead: '适用于 macOS、Linux 与 Windows 开发者及早期用户。只需本机安装 Node.js 24+，四行命令即可启动完整的本地守护进程与工作台：',
        requirements: '环境要求：Node.js >= 24.0.0 · npm >= 10 · Git',
        commands: 'git clone https://github.com/K1ym/silan.git\ncd silan\nnpm install\nnpm start',
        copyLabel: '复制启动命令',
        copiedLabel: '已复制命令',
        devNote: '若需前端热更新开发模式，可执行 npm run dev（Web 工作台运行于 http://127.0.0.1:5173，本地守护进程运行于 http://127.0.0.1:4317）。',
        licenseNote: 'Silan（思岚）仓库以 Apache-2.0 许可证开源，商标使用规范详见仓库根目录 NOTICE。',
      },
    },
  },
  en: {
    pageTitle: 'Silan — The Agentic OS · Reach Everything Meant for You',
    nav: {
      workspace: 'Workspace',
      craft: 'Memory & Boundaries',
      surfaces: 'Local & Surfaces',
      faq: 'FAQ',
      openWeb: 'Open Web App',
      download: 'Download',
      menuLabel: 'Open menu',
    },
    hero: {
      wordmark: 'Silan',
      category: 'THE AGENTIC OS',
      headline: 'Reach everything meant for you.',
      subtitle: 'A local-first Agentic OS and its native agent. The system governs boundaries; she brings judgment within them.',
      primaryCta: 'Join Desktop Preview',
      secondaryCta: 'Download Desktop',
      webLink: 'Open app.silan.io',
      artAlt: 'Silan Agentic OS velvet cobalt neo-classical Saintess with forget-me-nots',
    },
    workspace: {
      heading: 'One shared desk.\nEdit any line, she follows.',
      lead: 'Dynamic notes, schedules, quotes, and files grow together locally. Edit directly whenever you want; Silan reads what you changed and continues without overwriting your work.',
      urlText: 'silan.local/app',
      tabConfirm: 'Needs Confirmation',
      tabKyoto: 'Kyoto 5-Day Slow Guide',
      sidebarBrandSub: '~/.silan · local-first',
      newNote: 'New Dynamic Note',
      pinnedLabel: 'Pinned Notes',
      pinnedItems: ['Morning Brief', 'Kyoto 5-Day Slow Guide', 'Spring Floral Quote'],
      spaceName: 'Personal Space',
      spaceMeta: '3 active notes · offline ready',
      userPrompt:
        'Organize what needs my confirmation today and prepare drafts for the print shop and florist — keep them local, do not send yet.',
      userTime: 'Today 08:12',
      statusChip: 'Checked 4 local notes & calendar · 0.4s',
      agentLead:
        '4 items are ready for your confirmation. I drafted 3 local replies and kept the proofing date you changed last night.',
      confirmTitle: 'Needs Confirmation',
      confirmMeta: '4 updates · 3 drafts stored locally',
      confirmRows: [
        { title: 'Qinghe Press · Lin', time: '08:05', detail: 'Mon 15:00 proof reschedule & 240g cotton stock — draft ready' },
        { title: 'Kyoto 5-Day Slow Guide', time: '08:10', detail: 'Kept your Philosopher’s Path walk; added Tenryu-ji lunch' },
        { title: 'April Floral Proposal', time: '08:11', detail: 'Locked your manual bouquet price · revised total $890' },
        { title: 'Thursday Clinic Check-in', time: '08:12', detail: 'Attached last year’s notes · waiting for your confirmation' },
      ],
      promptLine: 'Review each draft line by line, or save this batch to your local space?',
      quickActions: [
        {
          num: '1',
          label: 'Review drafts line by line',
          receipt: 'Opened local diff view for all 3 drafts — outbound sending stays paused until you confirm.',
        },
        {
          num: '2',
          label: 'Save updates to local space',
          receipt: 'Saved 3 drafts to your local Personal Space with undo history; zero external messages sent.',
        },
        {
          num: '3',
          label: 'Prepare every Monday at 08:00',
          receipt: 'Created a local Playbook for Mondays at 08:00 — every external action still requires confirmation.',
        },
      ],
      kyotoChip: 'Verified Tenryu-ji Monday hours · 0.4s',
      kyotoTitle: 'Kyoto 5-Day Slow Guide',
      kyotoMeta: 'Nov 14–18 · Arashiyama & Higashiyama · Saved locally',
      kyotoEditLabel: 'Your manual edit · preserved',
      kyotoEditBody: '11:30 Philosopher’s Path autumn walk · stop by two independent ceramic studios',
      kyotoAltEditBody: '11:30 Switch to Ginkaku-ji quiet garden · light soba lunch nearby',
      kyotoToggleLabel: 'Simulate editing this line',
      kyotoToggleResetLabel: 'Restore original line',
      kyotoAltFollowTitle: '12:40 Omen Ginkaku-ji Handmade Soba',
      kyotoAltFollowMeta: 'Silan recalculated from your edit · 4 min walk · manual line untouched',
      kyotoRows: [
        { title: '12:30 Tenryu-ji Shigetsu Shojin Lunch', meta: 'Added along your route · ¥3,800' },
        { title: '15:00 Otagi Nenbutsu-ji Temple', meta: 'Moss statues & cedar grove · ¥400' },
      ],
      stageBeats: [
        {
          id: 'edit',
          tabLabel: 'Co-Editing',
          heading: 'One shared work.\nWhere you edit, she follows.',
          body: 'Silan is a local-first Agentic OS — and the native agent living inside it. Notes, itineraries, and proposals evolve on one shared desk. Rewrite any line yourself; she reads your intent and carries it forward without overwriting your hand.',
        },
        {
          id: 'gate',
          tabLabel: 'Boundary Gate',
          heading: 'Quiet within trust.\nStill at every boundary.',
          body: 'The OS governs state, permissions, and effects; the agent brings understanding and judgment within those bounds. Research and drafts finish quietly locally, while every external send, payment, or deletion pauses cleanly for your call.',
        },
        {
          id: 'memory',
          tabLabel: 'Cited Memory',
          heading: 'Every memory cites its origin.\nForget means truly gone.',
          body: 'See where every standing preference came from right beside your work. Inspect or pause any citation anytime — and when you choose Forget, the text, memory index, and receipts are erased together.',
        },
      ],
    },
    chapters: {
      boundary: {
        heading: 'Quiet within trust.\nStill at every boundary.',
        body: 'The OS governs state, permissions, and effects; the agent brings understanding and judgment within those bounds. Research and drafts finish quietly locally, while every outbound message, payment, or deletion pauses at the gate for your call.',
        artAlt: 'Velvet cobalt painting of two hands meeting across light',
        slipStatus: 'Waiting · Outbound Email Gate',
        slipTitle: 'Reschedule note for Qinghe Press',
        slipBody:
          'Drafted with your Monday 15:00 update and 240g cotton paper choice. Nothing leaves your machine without explicit approval.',
        recipientLabel: 'Recipient',
        recipientValue: 'lin@qinghe-press.example',
        approveBtn: 'Approve & Send',
        holdBtn: 'Keep as Draft',
        approvedNote: 'Receipt recorded: marked approved by you (interactive preview — no real email sent).',
        heldNote: 'Paused: draft stays safely inside your local Personal Space.',
      },
      memory: {
        heading: 'Every memory cites its origin.\nForget means truly gone.',
        body: 'She remembers why you chose matte cotton stock and separates standing habits from one-off exceptions. Inspect or pause any citation anytime — and when you choose Forget, the original text, memory index, and receipts vanish together.',
        artAlt: 'Velvet cobalt painting of a hand releasing forget-me-nots',
        pauseBtn: 'Pause',
        resumeBtn: 'Resume',
        forgetBtn: 'Forget',
        pausedTag: 'Paused',
        forgottenEmpty: 'All 3 sample memories have been cleared from this demo.',
        restoreBtn: 'Restore sample items',
        items: [
          {
            id: 'paper',
            text: 'Prefer 240g matte cotton stock for printed booklets; avoid glossy lamination.',
            source: 'Cited from · Winter Issue Proofing (Dec 14)',
          },
          {
            id: 'travel',
            text: 'Keep travel mornings unhurried on foot, capped at two anchor stops per day.',
            source: 'Cited from · Kyoto 5-Day Slow Guide (Nov 02)',
          },
          {
            id: 'clinic',
            text: 'Always attach prior lab notes and pause for personal confirmation before booking clinics.',
            source: 'Cited from · Personal Space Boundaries',
          },
        ],
      },
    },
    cobaltBand: {
      heading: 'Born local.\nYours for the long term.',
      lead: 'As a local-first Agentic OS, your files, memory, and continuity live on your own device. Works offline without a cloud account, exports in open formats anytime, and routes freely across cloud or local models.',
      pillars: [
        {
          title: 'Silan Desktop',
          body: 'Dynamic notes, tables, and cited memory live locally in ~/.silan. Open, edit, and recalculate freely offline, with one-click open export.',
          actionLabel: 'Download Desktop',
          actionHref: '/en/download',
          event: 'download_click',
        },
        {
          title: 'Web & Mobile Handoff',
          body: 'Check in from your phone or browser while away: inspect drafts, approve or pause actions, capture a thought, and continue seamlessly at your desk.',
          actionLabel: 'Open app.silan.io',
          actionHref: 'https://app.silan.io',
          external: true,
          event: 'webapp_click',
        },
        {
          title: 'Run from Source & Open Models',
          body: 'Route freely across frontier cloud models, local models, and optional local CLI harnesses. On macOS and Linux, run the full local workspace directly from source with Node.js 24+.',
          actionLabel: 'git clone https://github.com/K1ym/silan.git',
          isCli: true,
          cliCopiedLabel: 'Clone command copied',
          event: 'cli_copy',
        },
      ],
    },
    faq: {
      heading: 'Questions',
      lead: 'Local storage, edit protection, and getting started.',
      items: [
        {
          q: 'Where do Silan files live? Do they work offline?',
          a: 'Everything lives locally on your device (~/.silan) by default and exports cleanly in open formats. Even offline or without a cloud model, you can read, edit, and organize freely.',
        },
        {
          q: 'Can Silan silently overwrite edits I made myself?',
          a: 'No. When you edit a Dynamic Note directly, Silan detects and preserves your changes before continuing elsewhere in the note, with full undo history.',
        },
        {
          q: 'How do you stop her from sending emails or spending money unasked?',
          a: 'Every outbound message, payment, deletion, or access change pauses at a Needs Confirmation gate. Quiet local prep runs automatically; real-world effects wait for you.',
        },
        {
          q: 'How is Forget different from regular delete?',
          a: 'Regular delete often leaves residual traces in caches or memory indexes. Silan’s Forget erases the original text, derived citations, and receipts together.',
        },
        {
          q: 'How can I try Silan today?',
          a: 'Windows 10/11 (x64) users can grab the v2.0.0-alpha installer from GitHub Releases on the Download page; macOS and Linux users can run directly from source with Node.js 24+, or join the preview list below.',
        },
      ],
    },
    closing: {
      mottoPrimary: '“Silan, as I will call you for now.”',
      mottoSecondary: '「Silan，暂且这么叫你。」',
      emailPlaceholder: 'Enter your email for the desktop preview',
      submitLabel: 'Join Preview',
      submittingLabel: 'Joining…',
      statusMessages: {
        success: 'You’re on the preview list. We’ll write as soon as the next release opens.',
        alreadyJoined: 'This email is already on the list — we’ll notify you first.',
        invalidEmail: 'Please enter a valid email address, such as name@example.com.',
        rateLimited: 'Too many attempts — please wait a moment and try again.',
        error: 'Could not reach the preview service right now. Please try again or visit Downloads.',
      },
      links: {
        download: 'Downloads',
        web: 'app.silan.io',
        github: 'GitHub',
        privacy: 'Privacy',
      },
      copyright: '© 2026 Silan · Local-First · Apache-2.0',
    },
    downloadPage: {
      pageTitle: 'Download Silan — v2.0.0-alpha Desktop & Source',
      heading: 'Download Silan',
      lead: 'A local-first Agentic OS. Notes, canvases, memory, and receipts live locally under ~/.silan on your own machine, open-sourced under Apache-2.0.',
      metaLine: 'Pre-release baseline: v2.0.0-alpha · License: Apache-2.0',
      releasesLabel: 'View all release notes on GitHub Releases',
      releasesUrl: 'https://github.com/K1ym/silan/releases',
      platforms: [
        {
          id: 'windows-x64',
          title: 'Windows 10 / 11 (x64)',
          status: 'Alpha Installer Available Now',
          availableNow: true,
          body: 'Native Tauri v2 Windows 64-bit desktop installer (Silan_2.0.0-alpha.*_x64-setup.exe) bundling the local daemon and studio workspace.',
          note: 'Published for 64-bit x64 (Intel / AMD) systems.',
          actionLabel: 'Download x64 Installer on GitHub Releases',
          actionHref: 'https://github.com/K1ym/silan/releases',
          external: true,
        },
        {
          id: 'macos-source',
          title: 'macOS',
          status: 'Run from Source · Desktop Installer Upcoming',
          availableNow: false,
          body: 'Signed native macOS desktop installers are in progress. Today on Apple Silicon or Intel Macs, run the complete local daemon and workspace directly from source with Node.js 24+.',
          note: 'Uses the same ~/.silan local directory, ready for future desktop installers.',
          actionLabel: 'See Source Quickstart',
          actionHref: '#source-run',
        },
        {
          id: 'linux-source',
          title: 'Linux',
          status: 'Run from Source · Desktop Installer Upcoming',
          availableNow: false,
          body: 'Native Linux desktop packages are upcoming. Today on mainstream Linux distributions, run the full local daemon and web workspace directly from source with Node.js 24+.',
          note: 'Zero mandatory cloud account; works offline with local spaces and folders.',
          actionLabel: 'See Source Quickstart',
          actionHref: '#source-run',
        },
      ],
      sourceSection: {
        heading: 'Run Locally from Source',
        lead: 'For macOS, Linux, and Windows users running from source. With Node.js 24+ installed, start the local daemon and studio in four commands:',
        requirements: 'Requirements: Node.js >= 24.0.0 · npm >= 10 · Git',
        commands: 'git clone https://github.com/K1ym/silan.git\ncd silan\nnpm install\nnpm start',
        copyLabel: 'Copy Quickstart',
        copiedLabel: 'Commands Copied',
        devNote: 'For live hot-reload development, run npm run dev (Web studio on http://127.0.0.1:5173 paired with local daemon on http://127.0.0.1:4317).',
        licenseNote: 'Open-sourced under the Apache-2.0 License. See NOTICE in the repository root for brand and trademark terms.',
      },
    },
  },
};
